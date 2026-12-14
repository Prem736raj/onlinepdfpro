"""The actual PaddleX directory export contract must yield a valid DOCX file."""
import importlib.util
from pathlib import Path
from docx import Document
import pytest

spec = importlib.util.spec_from_file_location('ocr_export', Path(__file__).resolve().parents[1] / 'hf-space/ocr_worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def test_export_collects_directory_output_and_embedded_assets(tmp_path):
    class Result:
        def save_to_word(self, directory):
            directory = Path(directory)
            assert directory.is_dir()
            document = Document()
            document.add_paragraph('REQUIRED OCR CONTENT')
            document.save(directory / 'page-0.docx')
    output = tmp_path / 'converted.docx'
    worker.export_word(Result(), output)
    assert 'REQUIRED OCR CONTENT' in Document(output).paragraphs[0].text
    assert list(tmp_path.iterdir()) == [output]


def test_export_rejects_absent_output(tmp_path):
    class Result:
        def save_to_word(self, directory):
            pass
    with pytest.raises(ValueError, match='exactly one'):
        worker.export_word(Result(), tmp_path/'converted.docx')
