# OCR conversion deployment and quality gates

This is implementation work in `codex/ocr-layout`, not an assertion that OCR
has been enabled on the production website. Live activation requires passing
the real OCR suite, inspecting its rendered artifacts and testing authenticated
website uploads on Lightning.

## Engine selection

Native pages continue through pdf2docx 0.5.8. Pages with scanned image content,
broken character encoding or rotated text use PaddleOCR PP-StructureV3.
Mixed PDFs are processed page by page and assembled with docxcompose so images,
relationships, native text and section sizes can survive the merge.

The CPU configuration uses PP-DocLayout-M, PP-OCRv5 text recognition/detection,
orientation models and the wired/wireless table models supplied by PaddleOCR.
PaddlePaddle 3.2.2 and PaddleOCR 3.5.0 run in a separate virtual environment
because their NumPy and OpenCV dependencies differ from the native converter.
The initial 3.3.0 CPU configuration encountered a oneDNN runtime incompatibility;
the large layout model without acceleration exceeded the lab's 8 GB limit.
The smaller model with the pinned runtime completed its isolated probe.

`save_to_word()` in PaddleX 3.5 accepts an output directory. The wrapper now
collects its single DOCX result from a private temporary directory rather than
treating the directory itself as a ZIP document.

## Scope and limits

- Default OCR recognition covers Chinese and English. Other scripts, handwriting,
  equations, charts and low-resolution photographs require separate evaluation.
- Formula, seal and chart recognition are disabled on this free CPU service.
- A request may contain at most five pages routed to OCR. Native pages do not
  count toward this limit. The renderer's 90-second deadline still applies.
- Rasterization is limited to 12 million pixels per page.
- The production container configuration permits 8 GB RAM and 3 CPUs within the
  existing free 16 GB CPU Studio; it does not enable paid machines or bypass sleep.
- Word-to-PDF continues to use LibreOffice, with Microsoft font-name aliases,
  Carlito/Caladea substitutes for Calibri/Cambria and STIX Math installed.
- Editable structure and pixel-identical appearance are separate quality goals.
  Successful content checks do not prove exact iLovePDF equivalence.

## Validation

The `OCR quality` workflow builds both images, downloads official model weights
at build time, runs actual model inference and LibreOffice rendering, and saves
synthetic PDF inputs, DOCX outputs, round-trip PDFs and PNG pages as an artifact.
No personal receipt data is included in that workflow.

The test set includes scanned text and tables, rotated scans, native/scanned
pages in one PDF, native headers over scanned bodies, two-column native PDFs,
landscape pages, multi-page PDFs and vector tables. Word tests cover DOCX, DOC,
ODT, RTF, accented/CJK text, images, table geometry, page breaks, headers,
footers, lists, merged cells and portrait/landscape sections.

At the time this report was written, 28 local routing/content/export checks had
passed. The real OCR and rendered-layout CI run was still pending. The original
23 native-engine checks and two website conversion flows passed during the
earlier Lightning migration; those results do not substitute for the new OCR
checks.
