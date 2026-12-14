"""Exercise every advertised Word input type through the actual LibreOffice API.

CI installs LibreOffice and sets REQUIRE_LIBREOFFICE_TESTS=1. Local machines
without it skip these tests explicitly; mocked endpoint tests are not a substitute.
"""

from __future__ import annotations

import importlib.util
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys

import fitz
import pytest
from docx import Document
from docx.shared import Inches
from fastapi.testclient import TestClient


SOFFICE = shutil.which("soffice")
if not SOFFICE and os.getenv("REQUIRE_LIBREOFFICE_TESTS") == "1":
    raise RuntimeError("LibreOffice rendering tests are required but soffice is missing")
pytestmark = pytest.mark.skipif(not SOFFICE, reason="LibreOffice is not installed locally")


@pytest.fixture(scope="module")
def conversion_client():
    from unittest.mock import patch

    service = Path(__file__).resolve().parent.parent / "hf-space/app.py"
    spec = importlib.util.spec_from_file_location("real_word_service", service)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    with patch.dict(os.environ, {"ENVIRONMENT": "production", "MODAL_API_TOKEN": "fixture-only-token",
                                "UNO_WORKERS": "0", "PDF_WORKERS": "1", "MAX_ACTIVE_CONVERSIONS": "1"}):
        spec.loader.exec_module(module)
        with TestClient(module.app) as client:
            yield client


@pytest.mark.parametrize("extension,export_filter", [
    ("docx", None), ("doc", "doc:MS Word 97"),
    ("odt", "odt:writer8"), ("rtf", "rtf:Rich Text Format"),
])
def test_word_formats_keep_pages_tables_images_and_text(extension, export_filter, tmp_path, conversion_client):
    document = Document()
    document.styles["Normal"].font.name = "Liberation Sans"
    document.sections[0].header.paragraphs[0].text = "HEADER-MARKER"
    document.add_heading("SYNTHETIC DOCUMENT", 0)
    document.add_paragraph("Accented text: café. Amount: 427.50 EUR.")
    paragraph = document.add_paragraph()
    paragraph.add_run("测试文件").font.name = "Noto Sans CJK SC"
    table = document.add_table(rows=2, cols=2)
    table.style = "Table Grid"
    for row, entries in zip(table.rows, [("REFERENCE", "VALUE-4726"), ("TOTAL", "427.50")]):
        for cell, text in zip(row.cells, entries):
            cell.text = text
    with fitz.open() as image_document:
        page = image_document.new_page(width=80, height=40)
        page.draw_rect(page.rect, color=(1, 0, 0), fill=(1, 0, 0))
        raster = page.get_pixmap().tobytes("png")
    document.add_picture(io.BytesIO(raster), width=Inches(1))
    document.add_page_break()
    document.add_paragraph("REQUIRED-SECOND-PAGE")
    original = tmp_path / "source.docx"
    document.save(original)
    source = original
    if export_filter:
        export_dir = tmp_path / "export"
        export_dir.mkdir()
        profile = (tmp_path / "export-profile").as_uri()
        result = subprocess.run([
            SOFFICE, "--headless", "--norestore", "--nofirststartwizard",
            f"-env:UserInstallation={profile}", "--convert-to", export_filter,
            "--outdir", str(export_dir), str(original),
        ], capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, result.stderr
        source = export_dir / f"source.{extension}"
        assert source.exists(), result.stdout + result.stderr

    response = conversion_client.post(
        "/convert/word-to-pdf", headers={"Authorization": "Bearer fixture-only-token"},
        files={"file": (source.name, source.read_bytes(), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text if response.status_code != 200 else ""
    assert response.headers["x-convert-engine"] == "soffice"
    with fitz.open(stream=response.content, filetype="pdf") as pdf:
        assert len(pdf) == 2
        assert "REQUIRED-SECOND-PAGE" in pdf[1].get_text()
        first = pdf[0]
        for text in ("HEADER-MARKER", "SYNTHETIC DOCUMENT", "café", "测试文件", "REFERENCE", "VALUE-4726", "427.50"):
            assert text in first.get_text(), f"Missing {text} from {extension}"
        label, value = first.search_for("REFERENCE")[0], first.search_for("VALUE-4726")[0]
        assert abs(label.y0 - value.y0) < 2, "Table values must stay on the same row"
        assert value.x0 > label.x1, "Table values must stay in the next column"
        assert first.get_images(), "Embedded image was lost"


def test_word_sections_lists_merged_cells_and_office_fonts(tmp_path, conversion_client):
    from docx.enum.section import WD_SECTION_START, WD_ORIENT
    from docx.shared import Pt
    document = Document()
    document.styles['Normal'].font.name = 'Calibri'
    document.styles['Normal'].font.size = Pt(11)
    document.sections[0].footer.paragraphs[0].text = 'FOOTER REQUIRED'
    document.add_paragraph('REPORT TITLE REQUIRED', style='Title')
    document.add_paragraph('LIST ONE REQUIRED', style='List Number')
    document.add_paragraph('LIST TWO REQUIRED', style='List Number')
    table = document.add_table(rows=3, cols=3)
    table.style = 'Table Grid'
    table.cell(0,0).merge(table.cell(0,2)).text = 'MERGED HEADING REQUIRED'
    table.cell(1,0).text = 'ROW VALUE REQUIRED'
    document.add_section(WD_SECTION_START.NEW_PAGE)
    landscape = document.sections[-1]
    landscape.orientation = WD_ORIENT.LANDSCAPE
    landscape.page_width, landscape.page_height = Inches(11.7), Inches(8.3)
    run = document.add_paragraph().add_run('LANDSCAPE REQUIRED')
    run.font.name = 'Cambria'
    source = tmp_path/'sections.docx'
    document.save(source)
    response = conversion_client.post('/convert/word-to-pdf',
        headers={'Authorization':'Bearer fixture-only-token'},
        files={'file':(source.name,source.read_bytes(),'application/octet-stream')})
    assert response.status_code == 200
    output = tmp_path/'sections.pdf'
    output.write_bytes(response.content)
    with fitz.open(output) as pdf:
        assert len(pdf) == 2
        assert pdf[0].rect.width < pdf[0].rect.height
        assert pdf[1].rect.width > pdf[1].rect.height
        text = ' '.join(page.get_text() for page in pdf)
        for marker in ['REPORT TITLE REQUIRED','LIST ONE REQUIRED','LIST TWO REQUIRED',
                       'MERGED HEADING REQUIRED','ROW VALUE REQUIRED','LANDSCAPE REQUIRED','FOOTER REQUIRED']:
            assert marker in text
        for index,page in enumerate(pdf):
            page.get_pixmap().save(tmp_path/f'word-rendered-{index}.png')
