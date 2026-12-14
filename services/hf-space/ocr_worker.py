"""PaddleOCR runs in its own Python environment and killable process group."""
import json
import os
from pathlib import Path
import sys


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
            results[0].save_to_word(job['output'])
            from docx import Document
            text = ' '.join(Document(job['output']).element.itertext())
            if not text.strip():
                raise ValueError('OCR could not recover readable text; use a clearer scan')
            print(json.dumps({'ok': True}), file=control, flush=True)
        except Exception as exc:
            print(json.dumps({'ok': False, 'error': str(exc)[:300]}), file=control, flush=True)


if __name__ == '__main__':
    main()
