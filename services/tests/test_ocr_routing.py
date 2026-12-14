"""Route real PDFs without forcing intact native text through OCR."""
import importlib.util
from pathlib import Path
import fitz
import pytest


spec = importlib.util.spec_from_file_location('ocr_routing', Path(__file__).resolve().parents[1] / 'hf-space/ocr_pipeline.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def scan_bytes():
    with fitz.open() as source:
        page = source.new_page(width=400, height=500)
        page.insert_text((30, 80), 'SCANNED CONTENT-4726', fontsize=20)
        return page.get_pixmap().tobytes('png')


@pytest.mark.parametrize('kind,expected', [('native', False), ('blank', False),
    ('scan', True), ('mixed', True), ('rotated', True), ('logo', False)])
def test_page_routing(kind, expected):
    with fitz.open() as source:
        page = source.new_page(width=400, height=500)
        if kind in ('native', 'mixed', 'rotated', 'logo'):
            page.insert_text((30, 40), 'Native text must remain editable and retain its font.')
        if kind in ('scan', 'mixed'):
            page.insert_image(fitz.Rect(0, 70, 400, 500), stream=scan_bytes())
        if kind == 'logo':
            page.insert_image(fitz.Rect(10, 80, 60, 130), stream=scan_bytes())
        if kind == 'rotated':
            page.set_rotation(90)
        assert module.page_needs_ocr(page) is expected


def test_merge_pages_keeps_images_text_and_section_dimensions(tmp_path):
    from docx import Document
    from docx.shared import Inches
    pages = []
    for index in range(3):
        document = Document()
        document.sections[0].page_width = Inches(8 + index)
        document.add_paragraph(f'PAGE-{index}-CONTENT')
        image = tmp_path / 'image.png'
        image.write_bytes(scan_bytes())
        document.add_picture(str(image), width=Inches(1))
        path = tmp_path / f'page-{index}.docx'
        document.save(path)
        pages.append(path)
    output = tmp_path / 'merged.docx'
    module.merge_pages(pages, str(output))
    document = Document(output)
    assert len(document.sections) == 3
    assert [round(s.page_width.inches) for s in document.sections] == [8, 9, 10]
    assert len(document.inline_shapes) == 3
    assert all(f'PAGE-{i}-CONTENT' in ' '.join(document.element.itertext()) for i in range(3))
