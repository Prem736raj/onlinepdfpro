"""Check both real conversion routes using generated, non-personal documents.

Run inside the converter image with CONVERSION_API_TOKEN in the environment:
    python smoke.py https://converter-origin.onlinepdfpro.com
Never prints authentication values or document contents.
"""

from __future__ import annotations

import io
import json
import os
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import fitz
from docx import Document


def check_service(base_url: str, require_ocr: bool = False) -> dict:
    token = os.getenv("CONVERSION_API_TOKEN") or os.getenv("MODAL_API_TOKEN")
    if not token:
        raise RuntimeError("A converter token is required")
    base_url = base_url.rstrip("/")
    if not base_url.startswith("https://"):
        raise ValueError("Use the public HTTPS origin")

    def call(path: str, payload=None, content_type=None, authorized=True):
        headers = {"User-Agent": "OnlinePDFPro-Deployment-Check/1.0"}
        if authorized:
            headers["Authorization"] = "Bearer " + token
        if content_type:
            headers["Content-Type"] = content_type
        with urlopen(Request(base_url + path, data=payload, headers=headers), timeout=150) as response:
            return response.read()

    health = json.loads(call("/health", authorized=False))
    assert health["auth_configured"], "Authentication is not configured"
    assert health["pdf_to_word_pool"]["ready"] >= 1, "PDF worker is not ready"
    assert health["word_to_pdf_pool"]["ready"] >= 1, "Word worker is not ready"

    for path in ("/convert/pdf-to-word", "/convert/word-to-pdf"):
        try:
            call(path, b"unauthorized-probe", "application/octet-stream", authorized=False)
        except HTTPError as error:
            assert error.code == 401, f"Expected authentication rejection, got {error.code}"
        else:
            raise AssertionError("Unauthenticated conversion was allowed")

    with fitz.open() as original:
        for marker in ("PDF-CHECK-4726", "PDF-SECOND-PAGE"):
            page = original.new_page()
            page.insert_text((40, 50), marker)
            page.insert_text((40, 80), "Amount: 427.50 EUR")
        pdf_source = original.tobytes()
    started = time.monotonic()
    converted_word = call("/convert/pdf-to-word", pdf_source, "application/pdf")
    word = Document(io.BytesIO(converted_word))
    # Tables are where pdf2docx places many reconstructed PDF lines.
    word_text = " ".join(word.element.itertext())
    assert all(marker in word_text for marker in ("PDF-CHECK-4726", "PDF-SECOND-PAGE", "427.50"))
    pdf_to_word_secs = round(time.monotonic() - started, 2)

    document = Document()
    document.add_heading("WORD-CHECK-4726", 0)
    document.add_paragraph("Amount: 427.50 EUR")
    table = document.add_table(rows=2, cols=2)
    for row, values in zip(table.rows, [("REFERENCE", "TABLE-VALUE"), ("TOTAL", "427.50")]):
        for cell, value in zip(row.cells, values):
            cell.text = value
    document.add_page_break()
    document.add_paragraph("WORD-SECOND-PAGE")
    stream = io.BytesIO()
    document.save(stream)
    started = time.monotonic()
    converted_pdf = call("/convert/word-to-pdf", stream.getvalue(),
                         "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    with fitz.open(stream=converted_pdf, filetype="pdf") as output:
        assert len(output) == 2, "Word page break was lost"
        output_text = " ".join(page.get_text() for page in output)
        assert all(marker in output_text for marker in ("WORD-CHECK-4726", "WORD-SECOND-PAGE", "TABLE-VALUE", "427.50"))
    word_to_pdf_secs = round(time.monotonic() - started, 2)
    result = {"origin": base_url, "authentication": "passed", "pdf_to_word": "passed",
            "word_to_pdf": "passed", "pdf_to_word_secs": pdf_to_word_secs,
            "word_to_pdf_secs": word_to_pdf_secs, "visual_equivalence_tested": False}
    if require_ocr:
        assert 'paddleocr' in health['pdf_to_word_pool']['mode'], 'OCR is not enabled'
        with fitz.open() as printable:
            page = printable.new_page()
            page.insert_text((45,80), 'SCANNED DOCUMENT', fontsize=24)
            page.insert_text((45,130), 'Amount: 427.50 EUR', fontsize=18)
            raster = page.get_pixmap(matrix=fitz.Matrix(2,2)).tobytes('png')
        with fitz.open() as scanned:
            scanned.new_page().insert_image(fitz.Rect(0,0,595,842), stream=raster)
            payload = scanned.tobytes()
        started = time.monotonic()
        editable = Document(io.BytesIO(call('/convert/pdf-to-word',payload,'application/pdf')))
        text = ' '.join(editable.element.itertext())
        assert 'SCANNED DOCUMENT' in text and '427.50' in text, 'Scanned content is not editable'
        result.update(ocr='passed', ocr_secs=round(time.monotonic()-started,2))
    return result


if __name__ == "__main__":
    print(json.dumps(check_service(sys.argv[1], require_ocr='--ocr' in sys.argv[2:]), indent=2))
