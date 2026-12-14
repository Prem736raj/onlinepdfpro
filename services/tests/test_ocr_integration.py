"""Run with REQUIRE_OCR_TESTS=1 inside the OCR image; no mocked predictions."""
import io
import os
from pathlib import Path
import subprocess
import sys
import time

import fitz
from docx import Document
import pytest

pytestmark = pytest.mark.skipif(os.getenv('REQUIRE_OCR_TESTS') != '1', reason='Real PaddleOCR runtime required')
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'hf-space'))


@pytest.fixture(scope='module', autouse=True)
def release_ocr_after_module():
    yield
    import ocr_pipeline
    if ocr_pipeline._ocr is not None:
        ocr_pipeline._ocr.proc.terminate()
        ocr_pipeline._ocr.proc.wait(timeout=15)
        ocr_pipeline._ocr = None


def raster_page():
    with fitz.open() as source:
        page = source.new_page(width=595, height=842)
        page.insert_text((45,60), 'SCANNED DOCUMENT', fontsize=20)
        page.insert_text((45,100), 'Reference: OCR-4726', fontsize=14)
        page.insert_text((45,130), 'Amount: 427.50 EUR', fontsize=14)
        for y in (180,215,250):
            page.draw_line((45,y),(540,y))
        for x in (45,300,540):
            page.draw_line((x,180),(x,250))
        for x,y,text in [(55,202,'PRODUCT'),(310,202,'TOTAL'),(55,237,'Paper'),(310,237,'427.50')]:
            page.insert_text((x,y),text,fontsize=14)
        return page.get_pixmap(matrix=fitz.Matrix(2,2)).tobytes('png')


@pytest.mark.parametrize('kind', ['scan', 'rotated-scan', 'mixed-pages', 'mixed-page'])
def test_real_ocr_preserves_scan_content_table_and_native_pages(kind, tmp_path):
    import pdf_worker
    from pdf2docx import Converter
    source = tmp_path / f'{kind}.pdf'
    with fitz.open() as document:
        if kind == 'mixed-pages':
            document.new_page().insert_text((40,60), 'NATIVE-PAGE-REQUIRED', fontsize=18)
        page = document.new_page()
        if kind == 'mixed-page':
            page.insert_text((40,35), 'NATIVE-HEADER-REQUIRED',fontsize=14)
            rect = fitz.Rect(0,55,page.rect.width,page.rect.height)
        else:
            rect = page.rect
        page.insert_image(rect, stream=raster_page())
        if kind == 'rotated-scan':
            page.set_rotation(90)
        document.save(source)
    output = tmp_path / 'converted.docx'
    started = time.monotonic()
    pdf_worker.convert_one(fitz, Converter, {'input':str(source), 'output':str(output),
        'cleaned':str(tmp_path/'cleaned.pdf'), 'max_output_size':50*1024*1024})
    document = Document(output)
    text = ' '.join(document.element.itertext())
    for marker in ('SCANNED DOCUMENT','OCR-4726','427.50','PRODUCT','TOTAL'):
        assert marker in text, f'Missing OCR text: {marker}'
    assert len(document.tables) >= 1, 'The scanned table must be editable cells'
    if kind == 'mixed-pages':
        assert text.index('NATIVE-PAGE-REQUIRED') < text.index('SCANNED DOCUMENT')
    if kind == 'mixed-page':
        assert 'NATIVE-HEADER-REQUIRED' in text
    print(f'{kind}: {time.monotonic()-started:.1f}s')
    profile = (tmp_path/'lo-profile').as_uri()
    result = subprocess.run(['soffice','--headless',f'-env:UserInstallation={profile}',
        '--convert-to','pdf','--outdir',str(tmp_path),str(output)],capture_output=True,timeout=90)
    assert result.returncode == 0
    with fitz.open(tmp_path/'converted.pdf') as rendered:
        assert len(rendered) == (2 if kind == 'mixed-pages' else 1), 'OCR changed page count'
        assert '427.50' in ' '.join(p.get_text() for p in rendered)
        rendered[-1].get_pixmap().save(tmp_path / 'rendered.png')
