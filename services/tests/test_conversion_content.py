"""Real-engine content regressions; fixtures are generated without personal data.

These tests check content preservation and failure handling, not rendered Word
layout. A matching screenshot/round-trip render remains a separate quality gate.
"""

from __future__ import annotations

import importlib.util
import ast
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree

import fitz
import pytest
from pdf2docx import Converter


SERVICES = Path(__file__).resolve().parent.parent


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def docx_text(path):
    with ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    return " ".join(root.itertext())


def test_flattening_keeps_field_value_stamp_and_source(tmp_path):
    worker = load_module("content_worker", SERVICES / "hf-space/pdf_worker.py")
    source = tmp_path / "form.pdf"
    cleaned = tmp_path / "flattened.pdf"
    with fitz.open() as document:
        page = document.new_page()
        page.insert_text((30, 40), "SYNTHETIC RECEIPT")
        widget = fitz.Widget()
        widget.field_name = "receipt_reference"
        widget.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        widget.field_value = "REFERENCE-4726"
        widget.rect = fitz.Rect(30, 60, 230, 90)
        widget.text_fontsize = 12
        page.add_widget(widget)
        annotation = page.add_freetext_annot(
            fitz.Rect(30, 110, 230, 140), "APPROVED STAMP", fontsize=12
        )
        annotation.update()
        document.save(source)
    original = source.read_bytes()
    with fitz.open(source) as document:
        before = document[0].get_pixmap().samples

    assert worker._prepare_source_pdf(fitz, str(source), str(cleaned)) == str(cleaned)
    assert source.read_bytes() == original
    with fitz.open(cleaned) as document:
        page = document[0]
        assert page.first_annot is None and page.first_widget is None
        assert "REFERENCE-4726" in page.get_text()
        assert "APPROVED STAMP" in page.get_text()
        after = page.get_pixmap().samples
        assert len(before) == len(after)
        # Rasterizations should remain equivalent after appearances are baked.
        assert sum(abs(a - b) for a, b in zip(before, after)) / len(before) < 0.5

    output = tmp_path / "form.docx"
    worker.convert_one(fitz, Converter, {
        "input": str(source), "cleaned": str(cleaned), "output": str(output),
        "max_output_size": 10 * 1024 * 1024,
    })
    text = docx_text(output)
    assert "REFERENCE-4726" in text
    assert "APPROVED STAMP" in text
    assert source.read_bytes() == original


def test_page_failure_cannot_succeed_as_partial_docx(tmp_path, monkeypatch):
    from pdf2docx.page.Page import Page

    worker = load_module("strict_worker", SERVICES / "hf-space/pdf_worker.py")
    source = tmp_path / "two-pages.pdf"
    with fitz.open() as document:
        for index in range(2):
            page = document.new_page()
            page.insert_text((30, 40), f"Required content on page {index + 1}")
        document.save(source)

    original = Page.make_docx

    def fail_second_page(self, *args, **kwargs):
        if self.id == 1:
            raise ValueError("synthetic page import failure")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Page, "make_docx", fail_second_page)
    with pytest.raises(Exception, match="synthetic page import failure"):
        worker.convert_one(fitz, Converter, {
            "input": str(source), "cleaned": str(tmp_path / "cleaned.pdf"),
            "output": str(tmp_path / "partial.docx"), "max_output_size": 1024 * 1024,
        })


def test_quality_validator_reads_nested_table_content(tmp_path):
    from docx import Document
    from io import BytesIO

    quality = load_module("quality_helpers", SERVICES / "tests/test_quality.py")
    document = Document()
    table = document.add_table(rows=1, cols=1)
    table.cell(0, 0).text = "Required receipt value"
    table.cell(0, 0).add_table(rows=1, cols=1).cell(0, 0).text = "Nested reference"
    stream = BytesIO()
    document.save(stream)
    info = quality._validate_docx(stream.getvalue())
    assert "Required receipt value" in info["text"]
    assert "Nested reference" in info["text"]


def test_modal_and_render_use_the_same_pinned_pdf_dependencies():
    packages = ("pdf2docx", "pymupdf", "python-docx", "numpy", "fonttools",
                "lxml", "fire", "opencv-python-headless")
    render = (SERVICES / "hf-space/requirements.txt").read_text().splitlines()
    modal = (SERVICES / "pdf2docx/requirements.txt").read_text().splitlines()
    tree = ast.parse((SERVICES / "pdf2docx/modal_app.py").read_text(encoding="utf-8"))
    image = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant)
             and isinstance(node.value, str)]
    for package in packages:
        spec = next(line for line in render if line.startswith(package + "=="))
        assert spec in modal
        assert spec in image


@pytest.mark.parametrize("layout", ["paragraphs", "landscape", "multipage", "table", "columns", "cjk"])
def test_real_pdf_content_across_layouts(layout, tmp_path):
    worker = load_module("layout_worker", SERVICES / "hf-space/pdf_worker.py")
    source = tmp_path / f"{layout}.pdf"
    expected = ["DOCUMENT-4726"]
    with fitz.open() as document:
        page = document.new_page(width=842 if layout == "landscape" else 595,
                                 height=595 if layout == "landscape" else 842)
        page.insert_text((40, 40), expected[0], fontsize=12)
        if layout == "table":
            for y in (80, 110, 140):
                page.draw_line((40, y), (340, y))
            for x in (40, 190, 340):
                page.draw_line((x, 80), (x, 140))
            for text, position in [("ITEM", (45, 100)), ("AMOUNT", (195, 100)),
                                   ("SERVICE", (45, 130)), ("427.50", (195, 130))]:
                page.insert_text(position, text)
                expected.append(text)
        elif layout == "columns":
            for column, x in enumerate((40, 320)):
                for row in range(4):
                    token = f"COLUMN-{column}-ROW-{row}"
                    page.insert_text((x, 90 + row * 24), token)
                    expected.append(token)
        elif layout == "multipage":
            for index in range(1, 4):
                token = f"REQUIRED-PAGE-{index + 1}"
                document.new_page().insert_text((40, 40), token)
                expected.append(token)
        elif layout == "cjk":
            page.insert_text((40, 90), "测试文件", fontname="china-s", fontsize=12)
            expected.append("测试文件")
        else:
            page.insert_text((40, 90), "Ordinary document body, total 427.50.")
            expected.append("427.50")
        document.save(source)
    output = tmp_path / "converted.docx"
    worker.convert_one(fitz, Converter, {
        "input": str(source), "cleaned": str(tmp_path / "cleaned.pdf"),
        "output": str(output), "max_output_size": 10 * 1024 * 1024,
    })
    text = docx_text(output)
    for token in expected:
        assert token in text, f"Missing {token} in {layout} output"


def test_scanned_page_keeps_image_without_claiming_ocr(tmp_path):
    worker = load_module("scan_worker", SERVICES / "hf-space/pdf_worker.py")
    source = tmp_path / "scan.pdf"
    with fitz.open() as original:
        original.new_page().insert_text((40, 40), "RASTER CONTENT")
        raster = original[0].get_pixmap().tobytes("png")
    with fitz.open() as document:
        page = document.new_page()
        page.insert_image(page.rect, stream=raster)
        document.save(source)
    output = tmp_path / "scan.docx"
    worker.convert_one(fitz, Converter, {
        "input": str(source), "cleaned": str(tmp_path / "cleaned.pdf"),
        "output": str(output), "max_output_size": 10 * 1024 * 1024,
    })
    with ZipFile(output) as archive:
        assert any(name.startswith("word/media/") for name in archive.namelist())
    # The engine has no OCR. An image-preserving conversion is not editable text.
    assert "RASTER CONTENT" not in docx_text(output)


def test_rotated_text_cannot_be_reported_as_a_successful_blank_docx(tmp_path):
    worker = load_module("rotated_worker", SERVICES / "hf-space/pdf_worker.py")
    source = tmp_path / "rotated.pdf"
    with fitz.open() as document:
        page = document.new_page()
        page.insert_text((40, 40), "REQUIRED ROTATED CONTENT")
        page.set_rotation(90)
        document.save(source)
    with pytest.raises(worker.ValidationError, match="could not preserve the text"):
        worker.convert_one(fitz, Converter, {
            "input": str(source), "cleaned": str(tmp_path / "cleaned.pdf"),
            "output": str(tmp_path / "rotated.docx"), "max_output_size": 1024 * 1024,
        })
