---
title: OnlinePDFPro Converter
emoji: 📄
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---

# OnlinePDFPro Document Converter

Combined FastAPI conversion service for `onlinepdfpro.com`. Production runs
this Docker image in the owner's Lightning CPU Studio through Cloudflare
Tunnel; see [`../lightning/README.md`](../lightning/README.md). The prior Render
deployment is retained in `render.yaml` for rollback. The
`hf-space` directory and optional Hugging Face metadata are historical.

The Render Free blueprint intentionally serializes both engines to fit the
instance. Its queue can return 503 after 30 seconds; raising concurrency on this
instance can exhaust memory. Changing providers alone does not improve layout.
The service preserves visible form/annotation appearances before PDF import and
fails rather than silently skipping a broken page. See
[`../README.md`](../README.md) for production routing and content tests.

## Endpoints

- `GET /` and `GET /health` — Non-blocking health and worker pool status.
- `POST /convert/word-to-pdf` (alias `POST /docx2pdf`) — Converts `.docx`, `.doc`, `.odt`, `.rtf` to `.pdf` using a pre-warmed `unoserver` pool with isolated `soffice` fallback.
- `POST /convert/pdf-to-word` (alias `POST /pdf2docx`) — Converts `.pdf` to `.docx` using a pre-warmed multi-process `pdf2docx` + PyMuPDF worker pool.

Both conversion endpoints accept either raw binary request bodies (used by the Cloudflare Worker) or `multipart/form-data` (`file` field).

## Required Hugging Face Space Secret

In your Space **Settings → Variables and secrets**, add a **New secret**:

- `MODAL_API_TOKEN` (or `CONVERSION_API_TOKEN`): Set this to the exact same bearer token configured in your Cloudflare Worker (`MODAL_API_TOKEN`).

Optional Space Variables:

- `UNO_WORKERS` (default `2`): Warm persistent `unoserver` daemons for parallel Word→PDF conversions.
- `PDF_WORKERS` (default `2`): Pre-warmed `pdf2docx` worker processes for parallel PDF→DOCX conversions.
- `CONVERT_TIMEOUT_SECS` (default `90`): Per-conversion timeout before killing and recycling a stuck worker.
- `QUEUE_WAIT_SECS` (default `20`): Max time a request waits in queue when all workers are busy.

## Cloudflare Worker Configuration

Once the Space is running at `https://<your-hf-username>-<your-space-name>.hf.space`, update `cf-worker/wrangler.toml`:

```toml
PDF_TO_WORD_URL = "https://<your-hf-username>-<your-space-name>.hf.space/convert/pdf-to-word"
WORD_TO_PDF_URL = "https://<your-hf-username>-<your-space-name>.hf.space/convert/word-to-pdf"
```

Then deploy the Worker (`npx wrangler deploy` from `cf-worker/`).
