# PDF and Word conversion audit — 14 December 2026

The conversion failures combine engine limitations, dependency drift, destructive
preprocessing and free-instance capacity limits. Moving to another host alone
does not restore layout fidelity. The fixes in this branch improve the shared
service; they do not establish perfect conversion of every PDF or Word layout.

## What is actually deployed

The website calls the Cloudflare Worker, which forwards both routes to the
combined Render Docker service. Cloudflare and Render were both running
`ff02c67b4f9931a7bb9f0ea02b207925bc412191` during inspection. The two relevant
Modal applications still exist and were stopped by the owner; they were not
deleted. Their deployed source and package details were inspected directly.

| Component | Stopped Modal deployment | Render deployment before this patch |
| --- | --- | --- |
| PDF-to-Word engine | pdf2docx 0.5.8 | pdf2docx 0.5.8 |
| PDF parsing dependency | PyMuPDF 1.28.0 | PyMuPDF 2.2 |
| OpenCV | opencv-python-headless 5.0.0.93 | 5.1.0.95 |
| FontTools | 4.63.0 | 4.69.1 |
| python-docx | 1.2.0 | 1.2.0 |
| Word-to-PDF engine | LibreOffice headless | LibreOffice headless; downloaded output identifies version 7.4 |
| Resources | PDF: 2 CPU cores, 2048 MiB; Word: 1 CPU core, 2048 MiB | One combined Free instance: 0.1 CPU, 512 MB |
| Scaling | Each conversion function allows up to 4 containers | One instance, one active conversion across both directions |

The installed PyMuPDF 2.2 stack on Render includes `pymupdf-layout`,
`pymupdf4llm` and ONNX Runtime. The old Modal package table does not contain
those packages. Open-ended requirements allowed this drift. This is a confirmed
environment mismatch, not proof that every visual defect comes from PyMuPDF.

The exact old LibreOffice binary version has not been recovered. Its deployed
source installs Writer and Microsoft/core substitute fonts without pinning the
system package versions. Both deployments use the same engine family, but their
complete binary environments cannot be called identical.

The original repository did contain Marker AI 1.9.3 with Pandoc and CPU/GPU
conversion paths. Commit `843cbdb` replaced that with pdf2docx on 31 July 2026.
The stopped PDF application inspected today uses pdf2docx, not Marker. Render is
not running the original Marker model, and restoring the stopped app would not
restore Marker either.

## Receipt evidence

The original PDF is a Microsoft Reporting Services receipt with independently
positioned field text over long dotted template runs. It has no annotations or
interactive widgets, so annotation removal cannot explain this specific receipt.

The current worker was reproduced locally against the original receipt. Compared
with the baseline pdf2docx call, its DOCX contains 90 periods instead of 1,215.
Both contain four tables and retain the sampled receipt fields. The reduction is
caused by the added filler cleanup, which deliberately deletes entire overlapping
dot/underscore runs. Retaining field text is insufficient to establish fidelity:
the screenshot shows misplaced wrapping and missing guides.

The separate Word input contains 1,048 runs and 819 character-spacing settings;
699 spacing values are negative, including 244 at or below -2 points. Letters and
dots are interleaved to reproduce the PDF's overlapping template. The downloaded
LibreOffice PDF reproduces the reported excessive letter spacing and broken rows.
Its fonts include embedded Arial and Times New Roman; Carlito substitutes for
Calibri. A claim that the whole sample failure is simply missing Arial would be
incorrect. This is also a Word-import/layout compatibility case.

Images 2 and 4 use a dark Word viewing theme. That background is distinct from
the real layout damage. The downloaded PDF was rendered locally and visually
checked against the supplied screenshots.

No baseline/current DOCX visual score has been established. The generated DOCX
packages were inspected for content; opening a ZIP or retaining text is not a
visual comparison. Source receipts and generated private audit files remain local
under ignored `.audit/conversion`; they are not included in this branch.

## Why a server can be busy

The Render blueprint sets `MAX_ACTIVE_CONVERSIONS=1`, `MAX_QUEUED_JOBS=10`,
`QUEUE_WAIT_SECS=30`, `CONVERT_TIMEOUT_SECS=90`, `UNO_WORKERS=0`, and
`PDF_WORKERS=1`. The single active slot is shared by PDF-to-Word and Word-to-PDF.
A waiting request can receive 503 after 30 seconds even if the queue has not
filled. A full queue also returns 503. This serialization protects a 512 MB host;
raising worker counts without measuring memory risks process termination.

Render Free sleeps after 15 idle minutes and can take about one minute to wake.
Startup, queueing and conversion together can exceed the old 120-second browser
and Worker deadlines. Separate Cloudflare rate limits can return 429. The quota
is five requests per minute per client IP and route; token issuance has its own
route bucket. This is distinct from the backend's shared queue.

The old Worker discarded upstream error bodies and collapsed most 4xx/5xx
responses into generic 400/502 errors. It also discarded `Retry-After`. That hid
whether the request encountered queue pressure, a timeout, or an invalid file.
Observed conversion logs include successful HTTP 200 requests; no particular
reported busy request has been correlated to an exact request ID. Capacity and
deadline problems are confirmed mechanisms, not a claim of proven OOM or high
traffic at the moment of the user's failure.

## Shared fixes prepared in this branch

1. Pin the PDF conversion stack to the stopped Modal versions, including
   PyMuPDF 1.28.0, OpenCV 5.0.0.93 and FontTools 4.63.0. Check that the Render
   requirements, Modal requirements and Modal image declaration stay aligned.
2. Preserve visible form-field and annotation appearances in a temporary PDF
   with `Document.bake()` instead of deleting filled values and visible stamps.
   Originals remain unchanged; interactivity and comment metadata do not survive.
3. Set `ignore_page_error=False` so a page-import exception fails the request
   instead of returning a partial document as a successful conversion.
4. Reject text-bearing inputs that produce a DOCX with no text. The broader
   corpus exposed this failure for a rotated PDF. This is explicit rejection,
   not a claim that arbitrary rotated text is now supported.
5. Preserve distinct 413, 415, 422, 429, 503 and 504 statuses with bounded public
   messages; preserve a validated `Retry-After` for busy/quota responses. Do not
   expose provider stack traces or internal file paths.
6. Give the Worker 210 seconds and the browser 240 seconds, leaving time for a
   cold start plus the existing queue and renderer budgets. This does not create
   more compute capacity or eliminate genuine queue-full responses.
7. Fail the Docker build if the intended Arial fonts are unavailable rather
   than silently accepting a failed core-font installation. Add Noto CJK fonts
   to cover more Word inputs.
8. Include nested table text in the quality validator. Previously it considered
   only top-level paragraphs and could miss almost all receipt content.
9. Run real PDF content tests in CI and require real LibreOffice tests for all
   four advertised Word formats: DOCX, DOC, ODT and RTF. Tests cover page count,
   text, tables, embedded images and multilingual content. These checks do not
   replace rendered visual comparisons.

## Current capability limits and remaining work

The PDF engine has no OCR. A scanned page can survive as an image in Word while
having no editable text. The interface now states this. Simple text, landscape,
multiple pages, grid tables, two columns, CJK text, fields and stamps have local
content checks. Complex forms, arbitrary text rotation, overlapping drawing/text,
equations and unusual font metrics still need a stronger reconstruction engine
or a documented fallback policy.

The existing global dotted-filler removal and global exact-height relaxation
remain fidelity risks. They are not expanded or presented as a universal fix.
Replacing them needs rendered comparisons showing both original guides and field
values stay positioned, without making ordinary documents worse.

For Word-to-PDF, matching installed fonts and testing import/export versions are
necessary. A PDF-derived DOCX with extreme negative tracking can be displayed
correctly by Microsoft Word and imported differently by LibreOffice. Altering all
character spacing indiscriminately would corrupt legitimate typography and is
not a sound general fix.

Render is a workable no-card host for this small CPU service under the user's
current constraints. Its Free tier is a limited demonstration/low-traffic option,
not equivalent to the former Modal allocation. Moving the same code to another
free provider cannot by itself fix document layout. The original Marker CPU
configuration requested 8 GB RAM, so moving that model to this 512 MB instance is
not a practical replacement. Marker also produces reconstructed/flowing content,
not a guarantee of matching every original form layout.

For production reliability, measure representative documents and peak resident
memory, then select an always-on instance with adequate memory or a queued worker
architecture. For editable fidelity comparable to the supplied reference,
benchmark an alternative layout engine on a public, anonymized corpus before
changing the production engine. No paid plan, external conversion provider,
restarted Modal deployment or production publication is part of this branch.

## Validation

The local PDF/service suite passes 19 checks. The four real LibreOffice tests
are explicitly skipped on the local Windows environment, where the binary is
unavailable. All 23 checks passed on the initial Linux CI run. The final workflow
builds the actual Debian production image and runs the same suite with a 512 MB
memory limit; CPU throughput is not simulated by that memory limit.

The npm regression suite and static performance budget pass. The existing
watcher test passes on Linux CI but times out on a nested-template assertion on
the local Windows environment. That platform issue is outside the converter fix.

Both unmodified production routes were also exercised through the normal website
verification/upload/download flow using synthetic files. The PDF-to-Word download
retains its reference and amount. The Word-to-PDF download is a single page with
its table, reference and amount intact and identifies LibreOffice 7.4. Its rendered
page was inspected. Those live smoke checks test the existing production release,
not this unmerged branch.

## References

- [Stopped PDF converter](https://modal.com/apps/prem736raj/main/ap-iwCNmVohnOUwoX8QWHsDSh)
- [Stopped Word converter](https://modal.com/apps/prem736raj/main/ap-7evANARZoD3ACCIVl2LcRy)
- [Render deployment](https://dashboard.render.com/web/srv-dcfelmg473hc73advie0)
- [Marker replacement commit](https://github.com/Prem736raj/onlinepdfpro/commit/843cbdb)
- [Render compute allocations](https://render.com/docs/compute-plans)
- [Render Free behavior](https://render.com/docs/free)
- [pdf2docx project status and documentation](https://github.com/ArtifexSoftware/pdf2docx)
