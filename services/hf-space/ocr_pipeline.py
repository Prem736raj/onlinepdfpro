"""Page routing and isolated PaddleOCR integration for PDF-to-Word.

Native PDFs retain their original text/layout engine. OCR runs only where a
page has raster content without usable text, broken encoding, or rotated text.
No cloud document API is called.
"""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile

from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.shared import Pt


def page_needs_ocr(page) -> bool:
    text = page.get_text()
    visible = [c for c in text if not c.isspace()]
    if page.rotation and visible:
        return True
    if visible and sum(c == '\ufffd' for c in visible) / len(visible) > 0.1:
        return True
    blocks = page.get_text('dict')['blocks']
    images = [b for b in blocks if b.get('type') == 1]
    if not visible:
        return bool(images or page.get_drawings())
    # A native header over a scanned body must not hide the scanned content.
    # Ignore small logos, and existing hidden OCR text inside the image area.
    for image in images:
        import fitz
        rectangle = fitz.Rect(image['bbox']) & page.rect
        if rectangle.get_area() > page.rect.get_area() * 0.20:
            if len(page.get_textbox(rectangle).strip()) < 20:
                return True
    return False


class OCRProcess:
    """One warm OCR runtime per killable PDF worker; shares its process group."""
    def __init__(self):
        interpreter = os.getenv('OCR_PYTHON', '/opt/ocr/bin/python')
        self.proc = subprocess.Popen(
            [interpreter, '-u', str(Path(__file__).with_name('ocr_worker.py'))],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None,
            text=True, bufsize=1,
        )
        ready = json.loads(self.proc.stdout.readline())
        if ready.get('event') != 'ready':
            raise RuntimeError('OCR model did not initialize')

    def convert(self, source: Path, output: Path):
        if self.proc.poll() is not None:
            raise RuntimeError('OCR worker exited; please retry')
        self.proc.stdin.write(json.dumps({'input': str(source), 'output': str(output)}) + '\n')
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        result = json.loads(line) if line else {}
        if not result.get('ok'):
            raise RuntimeError(result.get('error', 'OCR failed'))


_ocr = None


def warm_ocr():
    global _ocr
    if _ocr is None:
        _ocr = OCRProcess()
    return _ocr


def scan_region_and_native_lines(page):
    """Separate a scanned body from native headers/footers where unambiguous."""
    import fitz
    blocks = page.get_text('dict')['blocks']
    images = [block for block in blocks if block.get('type') == 1
              and fitz.Rect(block['bbox']).get_area() > page.rect.get_area() * 0.2]
    text = [block for block in blocks if block.get('type') == 0]
    if page.rotation or len(images) != 1 or not text:
        return None, []
    image = images[0]
    rectangle = fitz.Rect(image['bbox'])
    lines = [line for block in text for line in block.get('lines', [])]
    if not all(line['bbox'][3] <= rectangle.y0 or line['bbox'][1] >= rectangle.y1 for line in lines):
        return None, []
    return image, lines


def restore_native_lines(output, lines, image_bbox):
    """Keep native header/footer spelling and font runs out of recognition."""
    document = Document(output)
    insert_at = 0
    for line in sorted(lines, key=lambda line: (line['bbox'][1], line['bbox'][0])):
        paragraph = document.add_paragraph()
        paragraph.paragraph_format.space_before = Pt(0)
        paragraph.paragraph_format.space_after = Pt(4)
        for span in line.get('spans', []):
            run = paragraph.add_run(span.get('text', ''))
            run.font.name = span.get('font', 'Arial')
            run.font.size = Pt(span.get('size', 11))
            run.bold = bool(span.get('flags', 0) & 16)
            run.italic = bool(span.get('flags', 0) & 2)
        if line['bbox'][3] <= image_bbox[1]:
            document.element.body.insert(insert_at, paragraph._p)
            insert_at += 1
    document.save(output)


def merge_pages(paths: list[Path], output: str):
    """Merge page documents, retaining relationships, images and page sizes."""
    from docxcompose.composer import Composer
    first = Document(paths[0])
    composer = Composer(first)
    for path in paths[1:]:
        incoming = Document(path)
        # Move the preceding page's section settings to a section break.
        # Composer remaps style, numbering and image IDs during the append.
        previous = first.sections[-1]
        old_settings = copy.deepcopy(previous._sectPr)
        new_section = first.add_section(WD_SECTION_START.NEW_PAGE)
        previous._sectPr.clear()
        for child in old_settings:
            previous._sectPr.append(copy.deepcopy(child))
        new_section._sectPr.clear()
        for child in incoming.sections[-1]._sectPr:
            new_section._sectPr.append(copy.deepcopy(child))
        composer.append(incoming)
    composer.save(output)


def convert_mixed(fitz_mod, converter_cls, source: str, output: str, ocr_pages: list[bool]):
    """Render only OCR pages; native pages keep selectable source typography."""
    with tempfile.TemporaryDirectory(prefix='ocr_pages_', dir=Path(output).parent) as directory:
        root = Path(directory)
        pages = []
        with fitz_mod.open(source) as document:
            for index, use_ocr in enumerate(ocr_pages):
                page = document[index]
                target = root / f'page-{index}.docx'
                if use_ocr:
                    # Bound rasterization before allocation, including giant drawings.
                    if page.rect.width <= 0 or page.rect.height <= 0:
                        raise ValueError('Invalid PDF page dimensions')
                    scale = min(2.0, (12_000_000 / (page.rect.width * page.rect.height)) ** 0.5)
                    image_path = root / f'page-{index}.png'
                    image, native_lines = scan_region_and_native_lines(page)
                    if image and image['width'] * image['height'] <= 12_000_000:
                        # Avoid resampling a scan merely because a PDF adds a
                        # native letterhead above it. Small table labels suffer.
                        image_path.write_bytes(image['image'])
                    else:
                        native_lines = []
                        page.get_pixmap(matrix=fitz_mod.Matrix(scale, scale), alpha=False).save(image_path)
                    warm_ocr().convert(image_path, target)
                    if native_lines:
                        restore_native_lines(target, native_lines, image['bbox'])
                elif not page.get_text().strip() and not page.get_images() and not page.get_drawings():
                    blank = Document()
                    blank.sections[0].page_width = Pt(page.rect.width)
                    blank.sections[0].page_height = Pt(page.rect.height)
                    blank.save(target)
                else:
                    single = root / f'page-{index}.pdf'
                    with fitz_mod.open() as extract:
                        extract.insert_pdf(document, from_page=index, to_page=index)
                        extract.save(single)
                    converter = converter_cls(str(single))
                    try:
                        converter.convert(str(target), line_overlap_threshold=0.99, ignore_page_error=False)
                    finally:
                        converter.close()
                pages.append(target)
        merge_pages(pages, output)
