"""Non-personal OCR deployment probe; run in the isolated OCR runtime."""
import json
import sys
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from paddleocr import PPStructureV3

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
image = Image.new('RGB', (1240, 1754), 'white')
draw = ImageDraw.Draw(image)
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 28)
for y, text in [(100, 'SCANNED DOCUMENT TEST'), (160, 'Reference: OCR-4726'),
                (220, 'Amount: 427.50 EUR'), (300, 'Printed text must become editable in Word.')]:
    draw.text((100, y), text, font=font, fill='black')
for y in (420, 480, 540):
    draw.line((100,y,1100,y), fill='black', width=2)
for x in (100,600,1100):
    draw.line((x,420,x,540), fill='black', width=2)
draw.text((120,435), 'PRODUCT', font=font, fill='black')
draw.text((620,435), 'TOTAL', font=font, fill='black')
draw.text((120,495), 'Testing paper', font=font, fill='black')
draw.text((620,495), '427.50 EUR', font=font, fill='black')
source = out / 'scanned.png'
image.save(source)
started = time.monotonic()
pipeline = PPStructureV3(device='cpu', cpu_threads=2, enable_mkldnn=False,
    use_doc_unwarping=False, use_formula_recognition=False,
    use_seal_recognition=False, use_chart_recognition=False,
    layout_detection_model_name='PP-DocLayout_plus-L')
print('MODEL_READY', round(time.monotonic()-started,2), flush=True)
for result in pipeline.predict(str(source)):
    print('RESULT_KEYS', list(result.keys()), flush=True)
    print('WORD_EXPORT', hasattr(result,'save_to_word'), flush=True)
    result.save_to_json(str(out / 'result.json'))
    result.save_to_word(str(out / 'result.docx'))
print('PROBE_PASSED', round(time.monotonic()-started,2), flush=True)
