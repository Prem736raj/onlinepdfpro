# PDF↔Word Conversion Backend

## Current production deployment

The website calls the Cloudflare Worker, which forwards both conversion routes
through Cloudflare Tunnel to the combined Docker service in the owner's
Lightning Free CPU Studio at `converter-origin.onlinepdfpro.com`. See
[`lightning/README.md`](lightning/README.md) and
[`../cf-worker/wrangler.toml`](../cf-worker/wrangler.toml). The container lives
under `hf-space` for historical reasons; it does not require Hugging Face.

PDF-to-Word keeps native pages on `pdf2docx` and uses the locally hosted
PaddleOCR PP-StructureV3 model for scanned regions and rotated pages.
Word-to-PDF uses LibreOffice. Default OCR recognition covers Chinese and
English; this deployment does not establish support for every script,
handwriting, equation or designed layout. Review the output before sharing it.

Lightning uses one warm worker per direction, two active conversions total,
a 10-request queue and an 8 GB container memory limit. OCR runs in an isolated
Python environment, with a maximum of five OCR pages per request and a
90-second conversion deadline. Native pages do not count toward the OCR limit.
Free sessions require a
restart every four hours and may sleep when idle. The external tunnel cannot
wake a sleeping Studio; resume it in Lightning. Startup restores both Docker
images and containers from private persistent archives. This is free testing
capacity with interruptions, not an uninterrupted production hosting guarantee.

The previous Render Free deployment remains described in
[`../render.yaml`](../render.yaml) for rollback. It is configured for one active
conversion across both directions,
10 waiting requests, a 30-second queue wait and 90-second renderer timeout.
It can also spend about a minute starting after inactivity. The Worker allows
210 seconds including startup/queue/output, and the browser waits 240 seconds.
Busy (503), quota (429), document (422) and timeout (504) errors are distinct.
Longer deadlines do not increase the instance's CPU, memory or queue capacity.

Run the local content and worker tests before deployment:

```bash
python -m pip install -r services/hf-space/requirements.txt pytest httpx
python -m pytest services/tests/test_hf_space.py services/tests/test_conversion_content.py -q
node scripts/test-worker.mjs
```

These content checks are required in CI. They are not a rendered-layout score:
receipt fields, dotted rules, tables and page count still need visual/round-trip
comparison. See [the conversion audit](../docs/conversion-audit-2026-12-14.md).

## Optional split Gateway/Modal deployment

The remaining setup documents the separate gateway and Modal services:

| Direction | Service | Stack |
|-----------|---------|-------|
| DOCX → PDF | Service A (`docx2pdf`) | FastAPI + LibreOffice/unoserver (Docker) |
| PDF → DOCX | Service B (`pdf2docx`) | PyMuPDF validation/cleanup + `pdf2docx` on Modal |

## Architecture

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  onlinepdfpro   │────▶│    Gateway       │────▶│  Service A      │
│  (your site)    │     │  (FastAPI)       │     │  docx2pdf       │
│                 │     │  :8080           │     │  LO + unoserver │
└─────────────────┘     │                  │     │  Docker :8001   │
                        │                  │     └─────────────────┘
                        │                  │
                        │                  │     ┌─────────────────┐
                        │                  │────▶│  Service B      │
                        │                  │     │  pdf2docx       │
                        └──────────────────┘     │  pdf2docx + Modal│
                                                 │  (serverless)   │
                                                 └─────────────────┘
```

## Quick Start

### Prerequisites
- Docker Desktop (for Service A + Gateway)
- Python 3.12+ (for tests and fixture generation)
- [Modal](https://modal.com) account + token (for Service B)

### 1. Local Setup (Service A + Gateway)

```bash
# Clone and enter the services directory
cd services

# Copy environment config
cp .env.example .env
# Edit .env with your settings

# Build and start
docker-compose up -d

# Verify
curl http://localhost:8080/health
# → {"status":"healthy","docx2pdf":"up"}
```

### 2. Deploy Service B (Modal)

```bash
# Install Modal CLI and the dependency imported by both deployment files
pip install modal fastapi

# Authenticate
modal token new

# Deploy
cd services/pdf2docx
modal deploy modal_app.py

# Note your endpoint URL (e.g., https://youruser--pdf2docx-convert.modal.run)
# Add it to your .env file as PDF2DOCX_MODAL_URL
```

Before deploying either Modal conversion app, create a Modal Secret named
`onlinepdfpro-conversion` containing `MODAL_API_TOKEN`. Use the same random
value for the Cloudflare Worker `MODAL_API_TOKEN` secret. The conversion
functions reject requests without this bearer token; the public Modal URL is
not intended to be called directly.

### 3. Run Test Suite

```bash
# Install test dependencies
pip install reportlab pillow pypdf pymupdf python-docx httpx pytest

# Generate test fixtures
python tests/generate_fixtures.py

# Run the full suite (requires both services running)
pytest tests/test_quality.py -v --tb=short

# Results are written to tests/report.md
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DOCX2PDF_URL` | `http://docx2pdf:8000` | Internal URL for Service A |
| `DOCX2PDF_API_TOKEN` | _(required in production)_ | Bearer token shared by the gateway and Service A |
| `PDF2DOCX_MODAL_URL` | _(required)_ | Modal endpoint for Service B |
| `MODAL_API_TOKEN` | _(required in production)_ | Bearer token shared with both Modal functions |
| `ENVIRONMENT` | `development` | Set to `production` to require `API_KEY` on the gateway |
| `RATE_LIMIT_PER_MINUTE` | `10` | Max requests per IP per minute |
| `MAX_FILE_SIZE_MB` | `50` | Maximum upload file size |
| `API_KEY` | _(empty)_ | Optional API key for authentication |
| `ALLOWED_ORIGINS` | `https://onlinepdfpro.com,https://www.onlinepdfpro.com` | CORS allowed origins (comma-separated) |

The production Worker additionally requires `TURNSTILE_SECRET_KEY`,
`CONVERSION_SIGNING_SECRET`, and `MODAL_API_TOKEN` as Cloudflare secrets. Keep
all three out of source control and rotate them if they have ever been exposed.

## API Reference

### POST `/api/convert`

Convert a document between formats.

**Request** (multipart/form-data):
- `direction`: `"docx-to-pdf"` or `"pdf-to-docx"`
- `file`: The file to convert

**Response**: Binary file (PDF or DOCX) with headers:
- `Content-Disposition`: Filename
- `X-Request-ID`: Unique request identifier
- `X-Convert-Time`: Conversion duration in seconds

**Error responses** (JSON):
```json
{"error": "rate_limited", "message": "Too many requests. Max 10/minute."}
{"error": "file_too_large", "message": "File is 65.2 MB. Maximum: 50 MB."}
{"error": "unsupported_type", "message": "For docx-to-pdf, accepted types are: ..."}
{"error": "timeout", "message": "Service timed out."}
```

### GET `/health`

Returns gateway + Service A health status.

## Supported Formats

**DOCX → PDF**: `.docx`, `.doc`, `.odt`, `.rtf`, `.txt` (max 50 MB)
**PDF → DOCX**: `.pdf` (max 50 MB)

## Licensing and operating costs

Service B uses the open-source `pdf2docx` and PyMuPDF packages; no Marker
model weights or Datalab service are part of this deployment. Modal billing,
container duration and account limits vary over time, so measure them in the
Modal dashboard instead of relying on estimates in this repository.

## Service Details

### Service A — DOCX → PDF
- LibreOffice runs persistently via unoserver (no cold start per request)
- Supervisor auto-restarts unoserver if it crashes
- 120s Modal function ceiling with a 60s LibreOffice subprocess timeout; returns
  an explicit 504 timeout response and request ID without exposing stderr
- Health endpoint performs a real probe conversion

### Service B — PDF → DOCX
- PyMuPDF validates the PDF and flattens visible annotation/widget appearances
- `pdf2docx==0.5.8` performs the conversion in a 2 vCPU/2 GB Modal container
- Password-protected, corrupt, empty and oversized PDFs are rejected before work
- Temporary files are removed after every request; the container scales down
- Filled form values and visible annotation appearances are baked into a temporary
  PDF rather than deleted; the uploaded original is not modified. Interactive
  fields, attached comment data and signatures do not remain interactive in DOCX.
- Conversion fails if any page cannot be imported, rather than returning a
  successful download with silently missing pages.

### Gateway
- Per-IP rate limiting (sliding window)
- Structured JSON logging with request IDs
- Clear error classification: encrypted, corrupt, unsupported, timeout
- All configuration via environment variables
