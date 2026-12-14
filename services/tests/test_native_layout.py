"""Content and geometry gates on non-receipt native document layouts."""
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys

import fitz
from docx import Document
from pdf2docx import Converter
import pytest

service = Path(__file__).resolve().parents[1] / 'hf-space'
sys.path.insert(0, str(service))
spec = importlib.util.spec_from_file_location('native_worker', service/'pdf_worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


@pytest.mark.parametrize('kind',['columns','landscape','multipage','vector-table'])
def test_native_layout_content_and_pagination(kind, tmp_path):
    source = tmp_path/'source.pdf'
    with fitz.open() as document:
        page = document.new_page(width=842 if kind=='landscape' else 595,
                                 height=595 if kind=='landscape' else 842)
        page.insert_text((40,50),'NATIVE DOCUMENT REQUIRED',fontsize=18)
        markers = ['NATIVE DOCUMENT REQUIRED']
        if kind == 'columns':
            for x,label in [(40,'LEFT'),(325,'RIGHT')]:
                for row in range(8):
                    marker=f'{label} COLUMN LINE {row}'
                    markers.append(marker)
                    page.insert_text((x,100+row*25),marker,fontsize=11)
        if kind == 'vector-table':
            for y in [100,140,180]:
                page.draw_line((40,y),(550,y))
            for x in [40,290,550]:
                page.draw_line((x,100),(x,180))
            for x,y,text in [(50,125,'REFERENCE'),(300,125,'VALUE-4726'),(50,165,'TOTAL'),(300,165,'427.50 EUR')]:
                markers.append(text)
                page.insert_text((x,y),text,fontsize=12)
        if kind=='multipage':
            document.new_page().insert_text((40,60),'SECOND PAGE REQUIRED',fontsize=18)
            markers.append('SECOND PAGE REQUIRED')
        document.save(source)
    output = tmp_path/'converted.docx'
    worker.convert_one(fitz,Converter,{'input':str(source),'output':str(output),
        'cleaned':str(tmp_path/'cleaned.pdf'),'max_output_size':50*1024*1024})
    word = Document(output)
    text=' '.join(word.element.itertext())
    assert all(marker in text for marker in markers)
    if kind=='vector-table':
        assert word.tables, 'Vector table cells were lost'
    if not shutil.which('soffice'):
        pytest.skip('LibreOffice required for rendered layout checks')
    subprocess.run(['soffice','--headless',f'-env:UserInstallation={(tmp_path/"profile").as_uri()}',
        '--convert-to','pdf','--outdir',str(tmp_path),str(output)],check=True,capture_output=True,timeout=90)
    with fitz.open(tmp_path/'converted.pdf') as pdf:
        assert len(pdf)==(2 if kind=='multipage' else 1)
        assert all(marker in ' '.join(p.get_text() for p in pdf) for marker in markers)
        if kind=='landscape':
            assert pdf[0].rect.width>pdf[0].rect.height
        if kind=='columns':
            for row in range(8):
                left=pdf[0].search_for(f'LEFT COLUMN LINE {row}')[0]
                right=pdf[0].search_for(f'RIGHT COLUMN LINE {row}')[0]
                assert right.x0>left.x1 and abs(right.y0-left.y0)<5
        for index,page in enumerate(pdf):
            page.get_pixmap().save(tmp_path/f'rendered-{index}.png')
