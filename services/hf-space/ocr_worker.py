"""PaddleOCR runs in its own Python environment and killable process group."""
import json
import os
from pathlib import Path
import sys
import tempfile
import shutil


def export_word(result, output):
    # PaddleX 3.5 treats save_path as a directory, even if it ends in .docx.
    # Keep assets and intermediate output inside the request's private directory.
    with tempfile.TemporaryDirectory(prefix='word_export_', dir=Path(output).parent) as directory:
        result.save_to_word(directory)
        documents = list(Path(directory).glob('*.docx'))
        if len(documents) != 1:
            raise ValueError('OCR did not export exactly one Word document')
        shutil.copyfile(documents[0], output)


def create_pipeline():
    from paddleocr import PPStructureV3
    return PPStructureV3(device='cpu', cpu_threads=2, enable_mkldnn=True,
        use_doc_unwarping=False, use_formula_recognition=False,
        use_seal_recognition=False, use_chart_recognition=False,
        layout_detection_model_name='PP-DocLayout-M')


def main():
    # Third-party progress messages must not corrupt the parent's JSON channel.
    control = os.fdopen(os.dup(1), 'w', buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    pipeline = create_pipeline()
    print(json.dumps({'event': 'ready'}), file=control, flush=True)
    for line in sys.stdin:
        try:
            job = json.loads(line)
            results = list(pipeline.predict(job['input']))
            if len(results) != 1:
                raise ValueError('Expected one OCR page')
            export_word(results[0], job['output'])
            from docx import Document
            text = ' '.join(Document(job['output']).element.itertext())
            if not text.strip() and not Document(job['output']).element.xpath('//w:drawing'):
                raise ValueError('OCR could not recover readable text; use a clearer scan')
            print(json.dumps({'ok': True}), file=control, flush=True)
        except Exception as exc:
            print(json.dumps({'ok': False, 'error': str(exc)[:300]}), file=control, flush=True)


if __name__ == '__main__':
    main()
