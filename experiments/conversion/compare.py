"""Build a private, offline comparison from two locally rendered PDFs."""
from base64 import b64encode
from pathlib import Path
import sys

import fitz


def render(page):
    scale = min(2, 1600 / max(page.rect.width, page.rect.height))
    pixels = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return b64encode(pixels.tobytes("png")).decode("ascii")


def compare(source, candidate, output):
    with fitz.open(source) as left, fitz.open(candidate) as right:
        with Path(output).open("x", encoding="utf-8") as html:
            html.write("""<!doctype html><meta charset="utf-8"><title>Private layout comparison</title>
            <style>body{background:#edf2f4;color:#183b48;font:16px system-ui;margin:2%}
            section{display:grid;grid-template-columns:1fr 1fr;gap:1rem}
            img{width:100%}header{position:sticky;top:0;background:#edf2f4;padding:1rem 0}
            </style><header>Private comparison · This file contains both documents.
            <section><strong>Original</strong><strong>Converted</strong></section></header>""")
            for index in range(max(len(left), len(right))):
                html.write(f"<h2>Page {index+1}</h2><section>")
                for doc in (left, right):
                    if index >= len(doc):
                        html.write("<p>Missing page</p>")
                    else:
                        html.write(f'<img alt="Page {index+1}" src="data:image/png;base64,{render(doc[index])}">')
                html.write("</section>")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Usage: python compare.py input.pdf sample.pdf comparison.html")
    compare(*sys.argv[1:])
