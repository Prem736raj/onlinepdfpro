# Self-hosted PDF and Word conversion research

Researched on 14 December 2026. Scope: conversion inside OnlinePDFPro's own
backend, with control of processing and no dependency on another company's
per-file conversion API.

This is a research recommendation, not a completed engine benchmark. No new
candidate engine was installed, deployed, or tested against the user's files
during this research. The earlier service tests establish specific correctness
properties; they do not establish visual equivalence to iLovePDF.

## Recommendation

Build a hybrid conversion service. Keep native PDF text and geometry when they
are available; use OCR and document-layout models for scanned regions; use an
Office renderer for Word-to-PDF. A single OCR or language model does not supply
all three capabilities.

The most relevant open-source AI candidate is **PaddleOCR PP-StructureV3**. It
combines layout analysis, OCR, table recognition and other optional modules, and
its current documentation includes `save_to_word()` for DOCX export. CPU
inference is supported. This makes it a concrete candidate for scanned and
mixed documents, rather than merely a text-to-Markdown tool. Layout and OCR
accuracy still need independent testing against the site's document mix.
[Pipeline documentation](https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/PP-StructureV3.html),
[official release history](https://github.com/PaddlePaddle/PaddleOCR/releases).

For Word-to-PDF, retain LibreOffice as the baseline and benchmark
**ONLYOFFICE Docs Community's Conversion API** as an alternative renderer.
ONLYOFFICE's documented conversion table supports both DOCX-to-PDF and
PDF-to-DOCX. That is format support, not evidence that its output is more
accurate on this site's files.
[Conversion API](https://api.onlyoffice.com/docs/docs-api/additional-api/conversion-api/),
[supported conversions](https://api.onlyoffice.com/docs/docs-api/additional-api/conversion-api/conversion-tables).

The application-specific code to build and maintain is the routing,
page/region classification, layout reconstruction, DOCX generation, font
handling and quality evaluation. Upstream libraries and model weights retain
their own licenses; self-hosting gives control over execution and data, rather
than ownership of the upstream technology.

## Candidates and practical limits

| Candidate | Suitable role | Findings and limits |
| --- | --- | --- |
| PaddleOCR PP-StructureV3 | OCR and layout reconstruction for scanned/mixed PDFs | Actual DOCX export exists. OCR recognition, reading order, table structure and visual fidelity are different evaluation targets. Font and page fidelity remain to be measured. |
| PaddleOCR-VL | Additional candidate for difficult document recognition | Current documentation supports local CPU and GPU inference. It parses document content; using a VLM does not by itself establish faithful Word pagination. |
| ONLYOFFICE Docs Community | Alternative Office renderer; native PDF-to-DOCX candidate | Self-hosted conversion API; AGPL community distribution. Full Docs server has a documented minimum of 2 GB RAM. |
| LibreOffice, optionally through Gotenberg | Word-to-PDF baseline | Gotenberg drives LibreOffice for Office files. Replacing the HTTP wrapper alone does not replace the layout engine. |
| pdf2docx | Existing native-PDF baseline and possible fork | Artifex says active maintenance has ended and the current repository is MIT-licensed. Existing pinned releases and dependencies must be checked separately. |
| exactdoc | Experimental candidate for native PDFs with flowing text | Beta project. Its own published limitations include designed layouts, equations, scans and fillable forms. Its reported measurements are author-provided, not reproduced here. |
| Apryse with Structured Output | Licensed self-hosted PDF-to-Office engine | Closest documented technology lineage to iLovePDF's PDF-to-Word engine. Commercial licensing and the required module apply. |
| Aspose.Words | Licensed self-hosted Word renderer candidate | Do not assume its PDF importer handles every PDF: current Python documentation still lists OCR, multicolumn text and math among future features. |

Sources for the table:
[PaddleOCR-VL deployment](https://www.paddleocr.ai/latest/en/version3.x/pipeline_usage/PaddleOCR-VL.html),
[ONLYOFFICE hardware requirements](https://helpcenter.onlyoffice.com/docs/installation/community/linux/sys-reqs),
[ONLYOFFICE licensing FAQ](https://helpcenter.onlyoffice.com/docs/installation/community/faq),
[Gotenberg Office conversion](https://gotenberg.dev/docs/libreoffice/convert),
[pdf2docx project status](https://github.com/ArtifexSoftware/pdf2docx),
[exactdoc status and limitations](https://github.com/ebt55/exactdoc),
[Apryse PDF-to-Office module](https://docs.apryse.com/core/guides/features/office/convert-to-office/php),
[Aspose PDF importer limitations](https://docs.aspose.com/words/python-net/convert-pdf-to-other-document-formats/).

## Important ONLYOFFICE product distinction

The standalone **Document Builder** looks attractive because it can run without
the full editing server. However, its current installation documentation says
the free version watermarks generated documents and a commercial license is
required to remove that limit. Do not describe the current prebuilt SDK as an
unrestricted free production renderer. Older blog posts about free Builder
versions are insufficient evidence for today's binary distribution.
[Current Builder installation documentation](https://api.onlyoffice.com/docs/document-builder/get-started/installing).

**Docs Community** is a different distribution. Its open-source license and
branding/source obligations must fit the integration. The vendor's current FAQ
describes those obligations and the commercial alternative. This research does
not conclude that a separate process automatically removes those obligations.
[Community licensing FAQ](https://helpcenter.onlyoffice.com/docs/installation/community/faq).

## What iLovePDF actually uses

iLovePDF's own PDF-to-Word page explicitly credits **Solid Documents**. Apryse
states that Solid Framework is now available in its SDK and that Solid
technology has been incorporated into the platform. This establishes a useful
technical lineage. It does not establish identical engine versions, settings,
fonts, OCR configuration or output.
[iLovePDF PDF-to-Word](https://www.ilovepdf.com/pdf_to_word),
[Solid Documents at Apryse](https://apryse.com/brands/soliddocuments).

If the priority is licensing an established engine while keeping processing on
the site's server, Apryse belongs in the benchmark. If the priority is a
customizable open-source implementation with no commercial engine license,
the hybrid approach requires more reconstruction work. No reviewed source
establishes universal perfect editable conversion for the open-source options.

## Proposed processing pipeline

1. Inspect each PDF page and region for usable text, images, rotation, drawings,
   tables, form values and annotations. A document can mix native and scanned
   pages, so a single whole-file OCR decision is insufficient.
2. For usable native text, retain text, coordinates, font information and
   graphics. Compare the existing pdf2docx baseline with ONLYOFFICE's native
   importer before choosing an engine. OCR should be reserved for regions where
   the native text is absent or unusable.
3. For scans, run PP-StructureV3 with the appropriate languages and modules.
   Measure its built-in DOCX export first. Add a custom DOCX writer where the
   exported structure does not preserve the required layout.
4. Reconstruct paragraphs, tables, page sections, images and anchored objects.
   Offer a clear choice between preserving page placement with positioned
   objects and producing flowing paragraphs that are easier to edit. Those
   objectives can conflict on receipts, brochures and other designed pages.
5. For Word inputs, render the original document with an Office engine and the
   required fonts. Keep field, revision and print options explicit. Avoid
   globally rewriting character spacing or row heights to fix one sample.
6. Validate content and appearance separately. A valid DOCX with all sampled
   words present can still have the wrong line breaks, tables or page count.

This is a proposed design. It is not a claim that the current repository
already implements these steps.

## Why extraction models alone are insufficient

Marker documents Markdown, JSON, chunks and HTML as output formats. Docling
documents structured exports including Markdown, HTML and JSON. MinerU describes
its main target as LLM-ready Markdown/JSON. These can assist content analysis,
but their parsing benchmarks do not establish a faithful PDF-to-Word-to-PDF
round trip. Recreating Word pages from those outputs is additional engineering.
[Marker](https://github.com/datalab-to/marker/blob/master/README.md),
[Docling](https://github.com/docling-project/docling),
[MinerU](https://github.com/opendatalab/MinerU).

Similarly, OCR accuracy is not a percentage of pages that will retain their
original layout. OCR can read every word correctly while column grouping,
fonts, text-box placement and pagination remain wrong.

## Hosting and the no-credit-card constraint

Render is a host; the chosen software determines conversion behavior. Its Free
web-service plan provides **0.1 CPU and 512 MB RAM**. That is a poor target for a
combined layout/OCR/Office-rendering service. For comparison, the full ONLYOFFICE
Docs Community server documents at least 2 GB RAM, with larger production
configurations depending on load.
[Render compute plans](https://render.com/docs/compute-plans),
[ONLYOFFICE requirements](https://helpcenter.onlyoffice.com/docs/installation/community/linux/sys-reqs).

Render Free also sleeps after 15 minutes without inbound traffic and takes
about a minute to wake. These availability constraints are separate from layout
quality, and can contribute to request timeouts and busy responses.
[Render Free limitations](https://render.com/docs/free).

For an initial combined prototype, my engineering estimate is a CPU machine
with **4–8 GB RAM**, one active conversion at a time, and measured page/file
limits; 8 GB provides more room for OCR plus an Office renderer. This is a
starting estimate, not a vendor minimum or a proven sizing result. Complex
documents and concurrent processing can need substantially more.

A computer the owner already controls can run the prototype without opening a
paid cloud account. Cloudflare Tunnel can connect a local HTTP service through
outbound connections. Keeping the computer powered on and maintaining its
network connection then become availability requirements. The tunnel provides
connectivity, not extra CPU or RAM.
[Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/).

## Benchmark required before changing the site's engine

Use a representative corpus, including native reports, resumes, invoices and
receipts, two-column papers, complex tables, brochures, scanned documents,
mixed scanned/native pages, rotated pages, long documents, diagrams, form
values, custom fonts, Hindi, CJK and right-to-left text. Include ordinary Word
documents as well as Word files reconstructed from PDFs.

Measure separately:

- Missing, duplicated or changed text, including amounts and identifiers.
- Page size, orientation, page count and placement of content on pages.
- Line wrapping, font substitution, character spacing and table geometry.
- Images, vector decorations, form appearances and annotations.
- Actual editability: paragraphs, table cells and text objects.
- Memory peaks, conversion time, queue behavior and clear failure handling.

Render candidate DOCX outputs with a fixed renderer for repeatable visual
comparison, and also inspect representative outputs in Microsoft Word. For
Word-to-PDF, compare against a reference export from the source document in
Word. A pixel-difference score must be interpreted alongside text and structure
checks because antialiasing and rendering differences can affect it.

The next concrete engineering step is a local comparative benchmark of the
existing engines, PP-StructureV3 and the applicable ONLYOFFICE distribution,
followed by selecting routes based on measured document classes. The result
should determine the implementation and hardware, rather than assuming one
model is best for every input.
