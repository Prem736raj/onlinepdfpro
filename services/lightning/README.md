# Lightning AI converter deployment

This runs the shared `services/hf-space` Docker image in the owner's Lightning
CPU Studio. Both conversion routes stay behind bearer authentication. It does
installs a separate PaddleOCR PP-StructureV3 CPU runtime for scanned and mixed
PDFs. Native pages keep pdf2docx; Word rendering uses LibreOffice. Model and
native dependencies live in separate virtual environments.

Use the Free Default CPU machine only. Free sessions have a four-hour limit;
this script does not bypass that limit or enable paid compute. A working public
endpoint and a successful restart test are required before switching traffic.

## Initial deployment

Clone this repository into `/teamspace/studios/this_studio/onlinepdfpro` and check
out the reviewed revision. Docker is supplied by Lightning. The first run builds
the image and stores an image archive under `.audit/lightning`, because
Lightning's Docker cache is lost when its machine restarts.

Create `.audit/lightning/converter.env` with mode `600` and the existing
`CONVERSION_API_TOKEN` (or `MODAL_API_TOKEN`) shared with the Cloudflare Worker.
Keep it outside source control. Run:

```bash
bash services/lightning/start.sh
```

The container uses at most 3 CPUs and 8 GB RAM. One warm PDF/OCR worker and one warm
LibreOffice worker allow up to two active conversions. Studio port 7860 is bound
to loopback. The approved Cloudflare Tunnel `onlinepdfpro-lightning` exposes
`https://converter-origin.onlinepdfpro.com` to that port. Store its connector
token in `.audit/lightning/tunnel.env` as `TUNNEL_TOKEN=...` with mode `600`.
The application continues to require its separate bearer token. Lightning's
current dashboard does not offer API Builder or Port Viewer for this account.

The default OCR configuration recognizes Chinese and English and allows at
most five OCR pages per request within the 90-second processing deadline. OCR
does not guarantee exact typography or recognition of every script, equation
or handwriting. Set `CONVERTER_OCR_ENABLED=0` only when deliberately restoring
the native-only image. Stop any temporary `onlinepdfpro-ocr-lab` container before
running the production OCR image to keep the free Studio within its RAM budget.

## Resume after sleep

Add this command to the Studio's existing `.lightning_studio/on_start.sh`,
preserving any existing content:

```bash
nohup bash /teamspace/studios/this_studio/onlinepdfpro/services/lightning/start.sh > /teamspace/studios/this_studio/onlinepdfpro/.audit/lightning/startup.log 2>&1 &
```

An on-start action starts the service when the Studio is allowed to resume. It
does not guarantee that the free plan can serve traffic continuously. The
external Cloudflare connector cannot wake a sleeping Studio. Open the Studio
and resume its Free Default CPU machine after a session ends. Docker archives
restore both the converter and the pinned Cloudflare connector on restart.

## Verification and cutover

Run the service's real-engine tests inside the built image, then check both
conversion routes through the public Lightning URL. Verify unauthenticated
conversion requests return 401, health reports configured authentication and
ready worker pools, and synthetic content survives PDF-to-Word and Word-to-PDF.
Also test Studio sleep/resume and recovery of the public endpoint. Do not claim
automatic wake on public requests: the external tunnel is offline during sleep.

Only after those checks, change the Worker's `PDF_TO_WORD_URL` and
`WORD_TO_PDF_URL` to the observed Lightning endpoint. Preserve the Render URLs
as rollback values; pause Render only after a successful live-site test.

Provider documentation:
[Docker](https://lightning.ai/docs/platform/build/ai-studio/custom-docker-images),
[on-start actions](https://lightning.ai/docs/platform/build/ai-studio/on-start-actions),
[public ports](https://lightning.ai/docs/platform/build/ai-studio/deploy-on-public-ports).
