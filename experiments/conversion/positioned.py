"""Local one-page experiment for unrotated native Latin PDFs. Never embed the source PDF."""
from pathlib import Path
import sys,io
import fitz
from docx import Document
from docx.shared import Pt
from docx.oxml import parse_xml
from xml.sax.saxutils import escape
def positioned(src,output):
    if Path(output).exists() or Path(output).suffix.lower() != ".docx":
        raise ValueError("Choose a new .docx output path")
    with fitz.open(src) as pdf:
        if len(pdf)!=1 or pdf[0].rotation: raise ValueError("Only one upright page")
        page=pdf[0]
        W,H=page.rect.width,page.rect.height
        if W*H*9>12_000_000 or max(W,H)>1584 or page.first_widget or page.first_annot:
            raise ValueError("Unsupported page size, widget or annotation")
        if any(t['type'] != 0 or t['dir'] != (1,0) or t.get('opacity',1)<1 for t in page.get_texttrace()):
            raise ValueError("Nonstandard or hidden text needs separate handling")
        spans=[s for b in page.get_text("dict",flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"] for l in b.get("lines",[]) for s in l["spans"] if s["text"].strip()]
        if not spans or any(ord(c)>0x024f for s in spans for c in s['text']): raise ValueError("Needs script review")
        page.add_redact_annot(page.rect,fill=False)
        page.apply_redactions(images=0,graphics=0,text=0)
        if page.get_text().strip():raise ValueError('Unexpected background text')
        bg=page.get_pixmap(matrix=fitz.Matrix(3,3),alpha=False).tobytes("png")
    d=Document()
    sec=d.sections[0]
    sec.page_width=Pt(W);sec.page_height=Pt(H)
    sec.top_margin=sec.bottom_margin=sec.left_margin=sec.right_margin=Pt(0)
    p=d.add_paragraph()
    p.paragraph_format.space_after=Pt(0)
    p.paragraph_format.line_spacing=Pt(1)
    rid,_=p.part.get_or_add_image(io.BytesIO(bg))
    ns='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    def style(x,y,w,h,z):
        return f'position:absolute;margin-left:{x:.2f}pt;margin-top:{y:.2f}pt;width:{w:.2f}pt;height:{h:.2f}pt;z-index:{z};mso-position-horizontal-relative:page;mso-position-vertical-relative:page;mso-wrap-style:none'
    def shape(xml):p._p.append(parse_xml(f'<w:r {ns}><w:pict>{xml}</w:pict></w:r>'))
    shape(f'<v:rect id="pageArt" style="{style(0,0,W,H,-1000)}" stroked="f"><v:imagedata r:id="{rid}"/></v:rect>')
    for i,s in enumerate(sorted(spans,key=lambda s:(round(s['origin'][1]),s['origin'][0]))):
        x,y=s['origin']; size=round(s['size']*2)/2
        font='Times New Roman' if 'Times' in s['font'] else 'Calibri' if 'Calibri' in s['font'] else 'Arial'
        marks=('<w:b/>' if s['flags']&16 else '')+('<w:i/>' if s['flags']&2 else '')
        text=escape(s['text'].rstrip())
        leading=round(1.25*size*20)
        w=min(W-x,max(20,s['bbox'][2]-x+10))
        layout=style(x,y-size,w,1.8*size,i+1)
        shape(f'''<v:rect id="line{i}" style="{layout}" stroked="f" filled="f"><v:textbox inset="0,0,0,0" style="mso-fit-shape-to-text:f"><w:txbxContent><w:p>
        <w:pPr><w:spacing w:before="0" w:after="0" w:line="{leading}" w:lineRule="exact"/><w:jc w:val="left"/></w:pPr>
        <w:r><w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}"/>{marks}<w:color w:val="{s['color']:06X}"/><w:sz w:val="{int(2*size)}"/></w:rPr><w:t xml:space="preserve">{text}</w:t></w:r>
        </w:p></w:txbxContent></v:textbox></v:rect>''')
    with open(output,'xb') as stream:
        d.save(stream)
if __name__=='__main__':positioned(*sys.argv[1:])
