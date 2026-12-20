# OnlinePDFPro conversion study

**Decision.** Keep the small CPU service. Add an optional layout-preserving DOCX writer for designed pages and forms. Retain flowing paragraphs and real table cells for editable reports. Use OCR selectively. Treat arbitrary Word uploads as a separate rendering problem.

The two directions need different engines. [iLovePDF credits Solid Documents for PDF import](https://www.ilovepdf.com/pdf_to_word). [Its Word export page](https://www.ilovepdf.com/word_to_pdf) does not identify a renderer. The supplied comparison DOCX was used locally. No new documents were submitted to iLovePDF. Matching all its behavior is unproven. [Microsoft explains why PDF structure must often be inferred](https://support.microsoft.com/en-us/word/opening-pdfs-in-word).

## What runs on the site

The production release matched [GitHub main at 23b5c40](https://github.com/Prem736raj/onlinepdfpro/tree/23b5c40aeee8dc75d279d05172a96f959eb1c7a9). The local audit used the OCR worktree, which has an identical tree. The Downloads checkout is older. The repository was searched across frontend, service, proxy, deployment scripts, test suites, and history for both conversion paths.

- [PDF upload](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/src/tools/pdf-to-word.html#L355) and [Word upload](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/src/tools/word-to-pdf.html#L404) send file bytes. The [Worker](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/cf-worker/pdf-api-proxy.js#L465) checks authorization and file signatures, then forwards the bytes. The other AI endpoints have no role in these conversions. Existing tunnel and upload controls still use credentials. No third-party conversion credential is needed.
- The [October PDF service](https://github.com/Prem736raj/onlinepdfpro/blob/0cc70ef834e547f233673c257240667a266f0ac7/services/pdf2docx/modal_app.py#L38) used pdf2docx 0.5.8. The [Word service](https://github.com/Prem736raj/onlinepdfpro/blob/0cc70ef834e547f233673c257240667a266f0ac7/services/docx2pdf/modal_app.py#L128) used LibreOffice. The old Marker path was replaced in [July](https://github.com/Prem736raj/onlinepdfpro/commit/843cbdb). Public Git history alone cannot identify every package inside the stopped Modal image.
- [Lightning](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/lightning/start.sh) limits the container to 3 CPUs and 8 GB with one worker per direction. The Studio was asleep during this audit. The public origin returned 530. After resuming, the existing on-start job restored both workers, and health returned ready. A visitor's request through the tunnel does not wake the Studio. The current browser message implying a 30–50 second automatic wake is misleading. Probe service availability before upload and offer an offline option or a clear retry message.
- The proxy caps output at 50 MiB while the Python service allows 100 MiB. Agree on one cap before adding per-page graphics. Use bounded raster sizes, deduplicate identical artwork and count the final ZIP bytes before returning success.

## Experiments

Private source files, renders and receipt identifiers are deliberately excluded. The prototype and all experimental dependencies are separate from production.

| Receipt test | Current implementation | Positioned prototype |
|---|---:|---:|
| Period characters in Word's rendered PDF | 90 | 1,215 |
| Full searchable dates out of two | 1 | 2 |
| Alphanumeric characters extracted, source 1,919 | 1,912 | 1,919 |
| Median word position error | 1.57 pt | 0.41 pt |
| 95th percentile word position error | 6.39 pt | 0.53 pt |

The source PDF was converted with the current worker and its pinned native stack. The prototype used the same source independently. Microsoft Word 16 exported each DOCX locally. For each of the same 67 distinct alphabetic tokens of four or more letters with exactly one search hit in each file, I compared the left edge and vertical center of the matched rectangles to the source in PDF points. The distance is Euclidean. The percentile uses the sorted element at floor(0.95 × count), zero-based. These metrics omit missing words and numbers, so the date and character checks matter. They are not an accuracy percentage. Rendered pages were inspected using Poppler.

**PDF to Word.** The receipt routed to native text. [The cleanup hook](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/pdf_worker.py#L208) strips whole overlapping sequences of dots or underscores. The plain pdf2docx baseline kept the dots but pushed values onto separate lines. The experimental writer makes a single background image of the graphics after stripping text in memory. It adds 61 editable text boxes positioned from the original PDF spans. Both Word and local LibreOffice WebAssembly retained both dates, the logo and guides. A separate two-column test kept all eight rows aligned. A grid example kept its visual layout but lost native Word cell semantics. Use flowing conversion for real tables that users need to edit.

**Word to PDF.** The supplied PDF-derived DOCX has 1,048 runs with 819 explicit spacing values, including 699 negative values. Dots and raised letters alternate. The terms heading started about 217 pt down the page in Word, 413 pt in the earlier LibreOffice 7.4 file and 372 pt in the local LibreOffice WebAssembly 24.8 export. The latter two files retained the alphanumeric count despite the visible damage. This isolates a renderer compatibility problem. Fonts and build differences can also contribute. The [production fallback](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/app.py#L440) runs the same LibreOffice engine as the primary worker. It cannot independently resolve import differences.

[dxpdf](https://github.com/nerdy-pro/dxpdf) 0.8.1 lost the reference logo and borders and rejected the current generated DOCX during color parsing. It produced two pages on the ordinary and mixed-section samples. Do not switch all traffic to this engine. [ONLYOFFICE Core](https://github.com/ONLYOFFICE/core) is a candidate for a separate benchmark, subject to its AGPL requirements. Its performance on these inputs is unknown. Treat local Word exports as a reference. [Microsoft advises against unattended server-side automation](https://learn.microsoft.com/en-us/office/client-developer/integration/considerations-unattended-automation-office-microsoft-365-for-unattended-rpa).

## Changes to prioritize

1. Add a layout mode for native forms, certificates and designed pages. Preserve separate graphic and text layers. Keep ordinary prose in paragraphs. Group spans by baseline and typography before creating boxes. Prefer modern DrawingML page anchors, with explicit wrap rules and tested fallback markup. Respect page crop, rotation, drawing order, masks and text visibility. Never reveal hidden, covered or redacted text. Never store the original PDF as an invisible copy. Reject pages with ambiguous content until safe reconstruction is available.
2. Make per-page decisions. [The OCR router](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/ocr_pipeline.py#L23) routed a solid illustration covering 29% of an otherwise digital page to OCR, while an image covering 16% did not trigger it. A rotated digital page triggered OCR, while vertical native text with no page rotation did not. Six illustrated pages could therefore hit the five-page OCR limit. Check image regions for actual text, normalize rotation where possible and preserve usable digital text. Apply the same column normalization to native pages inside mixed jobs before merging. The [mixed path](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/pdf_worker.py#L475) currently returns before the normalizer.
3. For OCR, preserve bounding boxes and source page dimensions when layout is requested. The earlier CI scan had its table headings at x=55 and 310 pt. Its round trip placed them near 90 and 278 pt despite passing the editable table check. Review confidence for amounts, names and identifiers. Keep the current Chinese/English limit and bounded page budget explicit.
4. Keep LibreOffice for general Word files. Pin and record the actual Office build and font matches in CI. Flag interleaved placeholder runs, extreme tracking, raised letters, floating shapes and missing fonts for preview. Never strip all spacing. Benchmark newer native LibreOffice and one independent renderer on the same fonts and source files before routing difficult uploads. The 26.8 native Windows comparison did not run. WebAssembly used an older build with substitute fonts.
5. Replace the [one-text-node guard](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/pdf_worker.py#L359). It accepted a one-word unrelated DOCX for a two-page text PDF in isolation. The [PDF validator](https://github.com/Prem736raj/onlinepdfpro/blob/23b5c40aeee8dc75d279d05172a96f959eb1c7a9/services/hf-space/app.py#L212) checks size and signature. Add document and page-level checks for text, repeated values, images, clipping and page geometry. For scans, distinguish image-only fallback from editable text. Run render comparisons offline in CI to keep per-request costs low.
6. Use synthetic documents in public CI. Include multipage statements, dense invoices, CVs, RTL and Indic scripts, columns next to charts, merged tables, floating logos, scans and DOCX files reconstructed from PDFs. Verify page count, missing or duplicated identifiers, reading order and native cells separately. Use Word reference PDFs when available and preview differences manually. Require no lost critical values, no extra blank pages and no regressions on ordinary documents before rollout.

## Local reproduction and limits

The sample code is a research tool for trusted, single-page upright native Latin documents. It uses a limited font mapping and legacy VML text boxes, rasterizes graphics, does not preserve semantic table cells or reading order, and has no robust handling for hidden or covered content. Do not expose it directly to arbitrary uploads. Use new file names. Keep these files private.

~~~text
python -m pip install pymupdf==1.28.0 python-docx==1.2.0
python positioned.py input.pdf sample.docx
npm install --ignore-scripts @matbee/libreoffice-converter@2.7.2
node word-to-pdf.mjs sample.docx sample.pdf
~~~

It ran under Node 24. The [WebAssembly package](https://github.com/matbeedotcom/libreoffice-document-converter) can also run in a browser worker, which would avoid a conversion server for supported devices. The installed WASM and data files total about 247 MB before web compression. Test memory and download size on real phones. Isolate the optional converter page because the package requires cross-origin isolation, which can affect external embeds. The scripts here do not implement that browser integration.

The DOCX was created without calling Word or an external API. The round-trip PDF was generated by LibreOffice WebAssembly locally. A separate reference PDF was exported by the installed copy of Microsoft Word from the supplied DOCX. Comparing the prototype and source on this one form does not establish parity on unseen files.
Run `python compare.py input.pdf sample.pdf comparison.html` to compare two rendered PDFs offline. Keep the resulting HTML private because both documents are embedded.
