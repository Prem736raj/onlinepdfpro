# Lightning AI converter deployment

This runs the shared `services/hf-space` Docker image in the owner's Lightning
CPU Studio. Both conversion routes stay behind bearer authentication. It does
not install a new OCR model or change conversion quality merely by moving hosts.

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

The container uses at most 2 CPUs and 4 GB RAM. One warm PDF worker and one warm
LibreOffice worker allow up to two active conversions. Studio port 7860 is bound
to loopback; expose that port through Lightning's authenticated routing or the
API Builder. The application itself continues to require its bearer token.

## Resume after sleep

Add this command to the Studio's existing `.lightning_studio/on_start.sh`,
preserving any existing content:

```bash
nohup bash /teamspace/studios/this_studio/onlinepdfpro/services/lightning/start.sh > /teamspace/studios/this_studio/onlinepdfpro/.audit/lightning/startup.log 2>&1 &
```

An on-start action starts the service when the Studio is allowed to resume. It
does not guarantee that the free plan can serve traffic continuously.

## Verification and cutover

Run the service's real-engine tests inside the built image, then check both
conversion routes through the public Lightning URL. Verify unauthenticated
conversion requests return 401, health reports configured authentication and
ready worker pools, and synthetic content survives PDF-to-Word and Word-to-PDF.
Also test Studio sleep/resume and public endpoint auto-start.

Only after those checks, change the Worker's `PDF_TO_WORD_URL` and
`WORD_TO_PDF_URL` to the observed Lightning endpoint. Preserve the Render URLs
as rollback values; pause Render only after a successful live-site test.

Provider documentation:
[Docker](https://lightning.ai/docs/platform/build/ai-studio/custom-docker-images),
[on-start actions](https://lightning.ai/docs/platform/build/ai-studio/on-start-actions),
[public ports](https://lightning.ai/docs/platform/build/ai-studio/deploy-on-public-ports).
