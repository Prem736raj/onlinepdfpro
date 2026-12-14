"""Combined high-throughput FastAPI conversion service for Hugging Face Spaces.

Exposes both document conversion pipelines in one Docker container:
  - POST /convert/word-to-pdf (alias: /docx2pdf)  -> pre-warmed unoserver pool + soffice fallback
  - POST /convert/pdf-to-word (alias: /pdf2docx)  -> pre-warmed persistent pdf2docx worker pool
  - GET  /health              (alias: /)          -> non-blocking readiness & pool status

Accepts raw binary payloads (used by the Cloudflare Worker) and multipart/form-data
uploads, streams files directly to/from disk to bound RAM under concurrent load,
and enforces bearer-token authentication in production.
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import logging
import os
import re
import shutil
import signal
import sys
import tempfile
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from starlette.background import BackgroundTask

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
ENVIRONMENT = os.getenv("ENVIRONMENT", "production").lower()
MAX_FILE_SIZE = int(os.getenv("MAX_FILE_SIZE_MB", "50")) * 1024 * 1024
MAX_OUTPUT_SIZE = int(os.getenv("MAX_OUTPUT_SIZE_MB", "100")) * 1024 * 1024
CONVERT_TIMEOUT = int(os.getenv("CONVERT_TIMEOUT_SECS", "90"))
QUEUE_WAIT_TIMEOUT = int(os.getenv("QUEUE_WAIT_SECS", "20"))

UNO_WORKERS = max(0, int(os.getenv("UNO_WORKERS", "2")))
UNO_BASE_PORT = int(os.getenv("UNO_BASE_PORT", "2003"))
UNO_INTERNAL_BASE_PORT = int(os.getenv("UNO_INTERNAL_BASE_PORT", "2103"))
UNO_WORKER_MAX_JOBS = max(1, int(os.getenv("UNO_WORKER_MAX_JOBS", "100")))

PDF_WORKERS = max(1, int(os.getenv("PDF_WORKERS", "2")))
PDF_WORKER_MAX_JOBS = max(1, int(os.getenv("PDF_WORKER_MAX_JOBS", "25")))
MAX_QUEUED_JOBS = max(1, int(os.getenv("MAX_QUEUED_JOBS", "20")))
# Optional global limit across both engines (set to 1 on 512 MB hosts like Render Free
# so LibreOffice and pdf2docx never spike memory simultaneously).
MAX_ACTIVE_CONVERSIONS = max(0, int(os.getenv("MAX_ACTIVE_CONVERSIONS", "0")))

MAX_ARCHIVE_ENTRIES = 10_000
MAX_ARCHIVE_UNCOMPRESSED_SIZE = 200 * 1024 * 1024
STREAM_CHUNK_BYTES = 256 * 1024

WORD_EXTENSIONS = {".docx", ".doc", ".odt", ".rtf"}
PDF_WORKER_SCRIPT = Path(__file__).with_name("pdf_worker.py")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("onlinepdfpro-converter")


# ---------------------------------------------------------------------------
# Helpers: Auth, Streaming, Validation, Process Management
# ---------------------------------------------------------------------------
def _configured_tokens() -> list[str]:
    """Return configured bearer tokens (supports CONVERSION_API_TOKEN or MODAL_API_TOKEN)."""
    tokens = []
    for var in ("CONVERSION_API_TOKEN", "MODAL_API_TOKEN"):
        value = os.getenv(var, "").strip()
        if value and value not in tokens:
            tokens.append(value)
    return tokens


def _authorize(request: Request) -> None:
    """Enforce bearer token authentication (fail-closed in production)."""
    tokens = _configured_tokens()
    if not tokens:
        if ENVIRONMENT == "production":
            raise HTTPException(
                status_code=503,
                detail="Conversion service authentication is not configured.",
            )
        return

    authorization = request.headers.get("authorization", "")
    provided = authorization[7:].strip() if authorization.lower().startswith("bearer ") else ""
    if not provided or not any(hmac.compare_digest(provided, tok) for tok in tokens):
        raise HTTPException(
            status_code=401,
            detail="Unauthorized",
            headers={"Cache-Control": "no-store"},
        )


def _safe_output_stem(filename: str, fallback: str = "converted") -> str:
    """Sanitize user filenames before placing them in Content-Disposition."""
    stem = Path(os.path.basename(filename or fallback)).stem
    stem = re.sub(r'[\x00-\x1f\x7f"\\/:*?<>|]+', "_", stem)
    stem = re.sub(r"[^A-Za-z0-9._() -]", "_", stem).strip(" .")[:120]
    return stem or fallback


async def _terminate_process_tree(proc: Optional[asyncio.subprocess.Process]) -> None:
    """Terminate a child process and its POSIX process group safely."""
    if not proc or proc.returncode is not None:
        return
    try:
        if os.name != "nt":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except ProcessLookupError:
        pass
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass
    with contextlib.suppress(Exception):
        await asyncio.wait_for(proc.wait(), timeout=5)


def _safe_archive(archive: zipfile.ZipFile) -> bool:
    """Reject ZIP bombs and path traversal before opening with LibreOffice."""
    infos = archive.infolist()
    if len(infos) > MAX_ARCHIVE_ENTRIES:
        return False
    expanded_size = 0
    for info in infos:
        if info.file_size < 0:
            return False
        expanded_size += info.file_size
        if expanded_size > MAX_ARCHIVE_UNCOMPRESSED_SIZE:
            return False
        normalized = info.filename.replace("\\", "/")
        if normalized.startswith("/") or any(part == ".." for part in normalized.split("/")):
            return False
    return True


def _detect_and_validate_word_file(path: Path, content_type: str, filename: str) -> str:
    """Verify container signature on disk and return normalized extension."""
    header = path.read_bytes()[:64] if path.stat().st_size <= 64 else _read_prefix(path, 64)
    ext_hint = Path(filename or "").suffix.lower() if filename else ""
    ct = (content_type or "").lower()

    if "msword" in ct or ext_hint == ".doc" or header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        if header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
            return ".doc"
        if "msword" in ct or ext_hint == ".doc":
            raise HTTPException(status_code=415, detail="The file contents do not match a supported document type.")

    if "rtf" in ct or ext_hint == ".rtf" or re.match(br"^\s*\{\\rtf[0-9]", header, re.IGNORECASE):
        if re.match(br"^\s*\{\\rtf[0-9]", header, re.IGNORECASE):
            return ".rtf"
        raise HTTPException(status_code=415, detail="The file contents do not match a supported document type.")

    # ZIP-based containers (.docx or .odt)
    try:
        with zipfile.ZipFile(path) as archive:
            if not _safe_archive(archive):
                raise HTTPException(status_code=415, detail="Unsafe or oversized document archive.")
            names = set(archive.namelist())
            if "[Content_Types].xml" in names and "word/document.xml" in names:
                if "opendocument" in ct or ext_hint == ".odt":
                    raise HTTPException(status_code=415, detail="The file contents do not match a supported document type.")
                return ".docx"
            if (
                "mimetype" in names
                and "content.xml" in names
                and archive.read("mimetype").startswith(b"application/vnd.oasis.opendocument.text")
            ):
                if ext_hint == ".docx":
                    raise HTTPException(status_code=415, detail="The file contents do not match a supported document type.")
                return ".odt"
    except HTTPException:
        raise
    except (OSError, ValueError, KeyError, RuntimeError, zipfile.BadZipFile):
        pass

    raise HTTPException(
        status_code=415,
        detail="The file contents do not match a supported document type.",
    )


def _read_prefix(path: Path, size: int) -> bytes:
    with path.open("rb") as f:
        return f.read(size)


def _validate_pdf_header(path: Path) -> None:
    """Fast magic-byte check before queueing a PDF worker slot."""
    if _read_prefix(path, 5) != b"%PDF-":
        raise HTTPException(
            status_code=422,
            detail="Not a valid PDF file (missing %PDF- header)",
        )


def _validate_pdf_output(path: Path) -> None:
    if not path.exists():
        raise RuntimeError("Conversion produced no PDF output")
    size = path.stat().st_size
    if size == 0:
        raise RuntimeError("Conversion produced an empty PDF")
    if size > MAX_OUTPUT_SIZE:
        raise RuntimeError("Conversion produced an oversized PDF")
    if _read_prefix(path, 5) != b"%PDF-":
        raise RuntimeError("Conversion did not produce a valid PDF")


async def _save_request_upload(
    request: Request,
    upload_file: Optional[UploadFile],
    dest_path: Path,
) -> int:
    """Stream either multipart UploadFile or raw request body directly to disk."""
    declared_length = request.headers.get("content-length")
    if declared_length:
        try:
            limit = MAX_FILE_SIZE + (1024 * 1024 if upload_file is not None else 0)
            if int(declared_length) > limit:
                raise HTTPException(status_code=413, detail="File is too large.")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length header.") from exc

    total = 0
    with dest_path.open("wb") as out:
        if upload_file is not None:
            while True:
                chunk = await upload_file.read(STREAM_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File too large. Maximum: {MAX_FILE_SIZE // (1024 * 1024)} MB.",
                    )
                out.write(chunk)
        else:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File too large. Maximum: {MAX_FILE_SIZE // (1024 * 1024)} MB.",
                    )
                out.write(chunk)

    if total == 0:
        raise HTTPException(status_code=400, detail="Empty request body.")
    return total


# ---------------------------------------------------------------------------
# Worker Pools: Warm unoserver Pool (Word->PDF) & Pre-warmed pdf2docx Pool
# ---------------------------------------------------------------------------
@dataclass
class UnoSlot:
    index: int
    port: int
    uno_port: int
    proc: Optional[asyncio.subprocess.Process] = None
    jobs_done: int = 0
    ready: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@contextlib.asynccontextmanager
async def _acquire_slot(pool):
    if pool.waiting >= MAX_QUEUED_JOBS:
        raise HTTPException(
            status_code=503,
            detail="Conversion queue is busy. Please retry shortly.",
            headers={"Retry-After": "3"},
        )
    pool.waiting += 1
    try:
        slot = await asyncio.wait_for(pool.queue.get(), timeout=QUEUE_WAIT_TIMEOUT)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Conversion servers are busy. Please retry shortly.",
            headers={"Retry-After": "5"},
        ) from exc
    finally:
        pool.waiting -= 1

    pool.active += 1
    try:
        yield slot
    finally:
        pool.active -= 1
        await pool.queue.put(slot)


class UnoWorkerPool:
    """Manages warm persistent unoserver daemons with soffice fallback."""

    def __init__(self, size: int, base_port: int, internal_base_port: int) -> None:
        self.size = size
        # Keep at least 1 slot for queue/soffice-fallback serialization when UNO_WORKERS=0.
        slot_count = max(1, size)
        self.slots = [
            UnoSlot(index=i, port=base_port + i, uno_port=internal_base_port + i)
            for i in range(slot_count)
        ]
        self.queue: asyncio.Queue[UnoSlot] = asyncio.Queue()
        self.waiting = 0
        self.active = 0
        self._stopped = False
        self._warm_tasks: list[asyncio.Task] = []
        self._unoconvert_bin = shutil.which("unoconvert") or shutil.which("unoconverter")
        self._unoserver_bin = shutil.which("unoserver") if size > 0 else None
        self._soffice_bin = self._find_soffice()

    @staticmethod
    def _find_soffice() -> Optional[str]:
        found = shutil.which("soffice")
        if found:
            return found
        if os.name == "nt":
            win_path = "C:/Program Files/LibreOffice/program/soffice.exe"
            if os.path.exists(win_path):
                return win_path
        return None

    async def start(self) -> None:
        self._stopped = False
        self._warm_tasks = [asyncio.create_task(self._warm_slot(slot)) for slot in self.slots]

    async def _warm_slot(self, slot: UnoSlot) -> None:
        try:
            async with slot.lock:
                if self.size == 0:
                    logger.info("UNO_WORKERS=0 (low-memory mode); word-to-pdf will run soffice on demand")
                elif self._unoserver_bin:
                    await self._start_slot(slot)
                else:
                    logger.warning("unoserver binary not found; word-to-pdf slot %d will use soffice fallback", slot.index)
        finally:
            await self.queue.put(slot)

    async def _start_slot(self, slot: UnoSlot) -> None:
        if self._stopped or not self._unoserver_bin:
            return
        await _terminate_process_tree(slot.proc)
        slot.proc = None
        slot.ready = False
        slot.jobs_done = 0

        cmd = [
            self._unoserver_bin,
            "--interface", "127.0.0.1",
            "--port", str(slot.port),
            "--uno-port", str(slot.uno_port),
        ]
        kwargs = {"stdout": asyncio.subprocess.DEVNULL, "stderr": asyncio.subprocess.PIPE}
        if os.name != "nt":
            kwargs["start_new_session"] = True
        try:
            slot.proc = await asyncio.create_subprocess_exec(*cmd, **kwargs)
            # Poll TCP readiness briefly so startup does not block forever.
            for _ in range(40):
                if self._stopped or slot.proc.returncode is not None:
                    break
                if await self._tcp_open("127.0.0.1", slot.port):
                    slot.ready = True
                    logger.info("unoserver slot %d ready on port %d", slot.index, slot.port)
                    return
                await asyncio.sleep(0.25)
            logger.warning("unoserver slot %d did not open port %d within 10s", slot.index, slot.port)
        except Exception as exc:
            logger.warning("Failed to launch unoserver slot %d: %s", slot.index, exc)

    @staticmethod
    async def _tcp_open(host: str, port: int) -> bool:
        try:
            _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=0.5)
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()
            return True
        except OSError:
            return False

    async def stop(self) -> None:
        self._stopped = True
        for task in self._warm_tasks:
            if not task.done():
                task.cancel()
        if self._warm_tasks:
            await asyncio.gather(*self._warm_tasks, return_exceptions=True)
        await asyncio.gather(*(_terminate_process_tree(slot.proc) for slot in self.slots))

    async def convert(self, input_path: Path, output_path: Path) -> str:
        """Convert Word/ODT/RTF to PDF using a warm unoserver slot or soffice fallback."""
        async with _acquire_slot(self) as slot:
            recycle = False
            try:
                async with slot.lock:
                    if self._unoconvert_bin and self._unoserver_bin:
                        if not slot.ready or not slot.proc or slot.proc.returncode is not None:
                            await self._start_slot(slot)
                        if slot.ready:
                            try:
                                await self._run_unoconvert(slot, input_path, output_path)
                                slot.jobs_done += 1
                                if slot.jobs_done >= UNO_WORKER_MAX_JOBS:
                                    recycle = True
                                return f"unoserver-{slot.index}"
                            except TimeoutError:
                                recycle = True
                                raise
                            except Exception as exc:
                                logger.warning("unoserver slot %d failed (%s); falling back to soffice", slot.index, exc)
                                recycle = True

                    await self._run_soffice_fallback(input_path, output_path)
                    return "soffice"
            finally:
                if recycle and not self._stopped and self._unoserver_bin:
                    await self._start_slot(slot)

    async def _run_unoconvert(self, slot: UnoSlot, input_path: Path, output_path: Path) -> None:
        cmd = [
            self._unoconvert_bin,
            "--host", "127.0.0.1",
            "--port", str(slot.port),
            "--convert-to", "pdf",
            str(input_path),
            str(output_path),
        ]
        kwargs = {"stdout": asyncio.subprocess.PIPE, "stderr": asyncio.subprocess.PIPE}
        if os.name != "nt":
            kwargs["start_new_session"] = True
        proc = await asyncio.create_subprocess_exec(*cmd, **kwargs)
        try:
            _, stderr = await asyncio.wait_for(proc.communicate(), timeout=CONVERT_TIMEOUT)
        except asyncio.TimeoutError as exc:
            await _terminate_process_tree(proc)
            raise TimeoutError(f"Conversion timed out after {CONVERT_TIMEOUT}s") from exc

        if proc.returncode != 0:
            err = stderr.decode(errors="replace").strip() if stderr else ""
            raise RuntimeError(f"unoconvert exited {proc.returncode}: {err[:200]}")

    async def _run_soffice_fallback(self, input_path: Path, output_path: Path) -> None:
        if not self._soffice_bin:
            raise RuntimeError("No LibreOffice / soffice binary available")

        user_dir = Path(tempfile.mkdtemp(prefix="lo_prof_"))
        out_dir = output_path.parent
        cmd = [
            self._soffice_bin,
            "--headless",
            "--norestore",
            "--nofirststartwizard",
            f"-env:UserInstallation={user_dir.as_uri()}",
            "--convert-to", "pdf",
            "--outdir", str(out_dir),
            str(input_path),
        ]
        kwargs = {"stdout": asyncio.subprocess.PIPE, "stderr": asyncio.subprocess.PIPE}
        if os.name != "nt":
            kwargs["start_new_session"] = True
        proc = await asyncio.create_subprocess_exec(*cmd, **kwargs)
        try:
            _, stderr = await asyncio.wait_for(proc.communicate(), timeout=CONVERT_TIMEOUT)
            if proc.returncode != 0:
                err = stderr.decode(errors="replace").strip() if stderr else ""
                raise RuntimeError(f"soffice failed ({proc.returncode}): {err[:200]}")

            expected = out_dir / f"{input_path.stem}.pdf"
            if expected.exists() and expected != output_path:
                expected.replace(output_path)
            elif not output_path.exists():
                pdfs = list(out_dir.glob("*.pdf"))
                if pdfs:
                    pdfs[0].replace(output_path)
        except asyncio.TimeoutError as exc:
            await _terminate_process_tree(proc)
            raise TimeoutError(f"Conversion timed out after {CONVERT_TIMEOUT}s") from exc
        finally:
            shutil.rmtree(user_dir, ignore_errors=True)

    def status(self) -> dict:
        return {
            "mode": "on-demand-soffice" if self.size == 0 else "unoserver",
            "total": len(self.slots),
            "ready": sum(1 for s in self.slots if s.ready),
            "active": self.active,
            "queued": self.waiting,
        }


@dataclass
class PdfSlot:
    index: int
    proc: Optional[asyncio.subprocess.Process] = None
    jobs_done: int = 0
    ready: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class PdfWorkerPool:
    """Manages pre-warmed persistent pdf_worker.py subprocesses."""

    def __init__(self, size: int) -> None:
        self.size = size
        self.slots = [PdfSlot(index=i) for i in range(size)]
        self.queue: asyncio.Queue[PdfSlot] = asyncio.Queue()
        self.waiting = 0
        self.active = 0
        self._stopped = False
        self._warm_tasks: list[asyncio.Task] = []

    async def start(self) -> None:
        self._stopped = False
        self._warm_tasks = [asyncio.create_task(self._warm_slot(slot)) for slot in self.slots]

    async def _warm_slot(self, slot: PdfSlot) -> None:
        try:
            async with slot.lock:
                await self._start_slot(slot)
        finally:
            await self.queue.put(slot)

    async def _start_slot(self, slot: PdfSlot) -> None:
        if self._stopped:
            return
        await _terminate_process_tree(slot.proc)
        slot.proc = None
        slot.ready = False
        slot.jobs_done = 0

        kwargs = {
            "stdin": asyncio.subprocess.PIPE,
            "stdout": asyncio.subprocess.PIPE,
            "stderr": None,  # Inherit container stderr logs
        }
        if os.name != "nt":
            kwargs["start_new_session"] = True
        try:
            slot.proc = await asyncio.create_subprocess_exec(
                sys.executable, "-u", str(PDF_WORKER_SCRIPT),
                **kwargs,
            )
            line = await asyncio.wait_for(slot.proc.stdout.readline(), timeout=120 if os.getenv('OCR_ENABLED') == '1' else 30)
            msg = json.loads(line.decode("utf-8")) if line else {}
            if msg.get("event") == "ready":
                slot.ready = True
                logger.info("pdf_worker slot %d ready (pid=%s)", slot.index, slot.proc.pid)
            else:
                logger.warning("pdf_worker slot %d failed startup: %s", slot.index, msg)
        except Exception as exc:
            logger.warning("Failed to launch pdf_worker slot %d: %s", slot.index, exc)

    async def stop(self) -> None:
        self._stopped = True
        for task in self._warm_tasks:
            if not task.done():
                task.cancel()
        if self._warm_tasks:
            await asyncio.gather(*self._warm_tasks, return_exceptions=True)
        await asyncio.gather(*(_terminate_process_tree(slot.proc) for slot in self.slots))

    async def convert(self, input_path: Path, output_path: Path, cleaned_path: Path) -> str:
        async with _acquire_slot(self) as slot:
            recycle = False
            try:
                async with slot.lock:
                    if not slot.ready or not slot.proc or slot.proc.returncode is not None:
                        await self._start_slot(slot)
                    if not slot.ready or not slot.proc or not slot.proc.stdin or not slot.proc.stdout:
                        raise RuntimeError("PDF conversion worker unavailable")

                    payload = json.dumps({
                        "input": str(input_path),
                        "output": str(output_path),
                        "cleaned": str(cleaned_path),
                        "max_output_size": MAX_OUTPUT_SIZE,
                    }) + "\n"

                    slot.proc.stdin.write(payload.encode("utf-8"))
                    await slot.proc.stdin.drain()

                    try:
                        raw = await asyncio.wait_for(slot.proc.stdout.readline(), timeout=CONVERT_TIMEOUT)
                    except asyncio.TimeoutError as exc:
                        recycle = True
                        raise TimeoutError(f"Conversion timed out after {CONVERT_TIMEOUT}s") from exc

                    if not raw:
                        recycle = True
                        raise RuntimeError("PDF conversion worker exited unexpectedly")

                    resp = json.loads(raw.decode("utf-8"))
                    slot.jobs_done += 1
                    if slot.jobs_done >= PDF_WORKER_MAX_JOBS:
                        recycle = True

                    if not resp.get("ok"):
                        code = int(resp.get("code", 500))
                        detail = resp.get("error") or "Conversion failed."
                        if code == 422:
                            raise HTTPException(status_code=422, detail=detail)
                        raise RuntimeError(detail)

                    return f"pdf-worker-{slot.index}"
            finally:
                if recycle and not self._stopped:
                    await self._start_slot(slot)

    def status(self) -> dict:
        return {
            "mode": "pdf2docx+paddleocr" if os.getenv('OCR_ENABLED') == '1' else "pdf2docx",
            "total": len(self.slots),
            "ready": sum(1 for s in self.slots if s.ready),
            "active": self.active,
            "queued": self.waiting,
        }


# ---------------------------------------------------------------------------
# FastAPI Lifespan & App
# ---------------------------------------------------------------------------
uno_pool = UnoWorkerPool(UNO_WORKERS, UNO_BASE_PORT, UNO_INTERNAL_BASE_PORT)
pdf_pool = PdfWorkerPool(PDF_WORKERS)
START_TIME = time.monotonic()
_conversion_gate: Optional[asyncio.Semaphore] = (
    asyncio.Semaphore(MAX_ACTIVE_CONVERSIONS) if MAX_ACTIVE_CONVERSIONS > 0 else None
)
_gate_waiting = 0


@contextlib.asynccontextmanager
async def _with_memory_gate():
    global _gate_waiting
    if _conversion_gate is None:
        yield
        return
    if _gate_waiting >= MAX_QUEUED_JOBS:
        raise HTTPException(
            status_code=503,
            detail="Conversion queue is busy. Please retry shortly.",
            headers={"Retry-After": "3"},
        )
    _gate_waiting += 1
    try:
        await asyncio.wait_for(_conversion_gate.acquire(), timeout=QUEUE_WAIT_TIMEOUT)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Conversion servers are busy. Please retry shortly.",
            headers={"Retry-After": "5"},
        ) from exc
    finally:
        _gate_waiting -= 1
    try:
        yield
    finally:
        _conversion_gate.release()


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.gather(uno_pool.start(), pdf_pool.start())
    try:
        yield
    finally:
        await asyncio.gather(uno_pool.stop(), pdf_pool.stop())


app = FastAPI(
    title="OnlinePDFPro Document Converter",
    version="2.0.0",
    lifespan=lifespan,
)


def _cors_headers() -> dict[str, str]:
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "*",
    }


@app.options("/{path:path}")
async def options_handler() -> Response:
    return Response(status_code=204, headers=_cors_headers())


@app.get("/")
@app.get("/health")
async def health():
    """Fast, non-blocking health and pool status endpoint."""
    return {
        "status": "healthy",
        "service": "OnlinePDFPro Converter",
        "uptime_secs": round(time.monotonic() - START_TIME, 1),
        "auth_configured": bool(_configured_tokens()),
        "word_to_pdf_pool": uno_pool.status(),
        "pdf_to_word_pool": pdf_pool.status(),
    }


@app.post("/convert/word-to-pdf")
@app.post("/docx2pdf")
async def convert_word_to_pdf(request: Request, file: Optional[UploadFile] = File(default=None)):
    """Convert DOCX/DOC/ODT/RTF (raw binary or multipart upload) to PDF."""
    _authorize(request)

    request_id = uuid.uuid4().hex[:12]
    work_dir = Path(tempfile.mkdtemp(prefix="w2p_"))
    cleanup_on_exit = True
    try:
        filename = (file.filename if file else "") or ""
        ext_hint = Path(filename).suffix.lower() if filename else ""
        if ext_hint and ext_hint not in WORD_EXTENSIONS:
            raise HTTPException(
                status_code=415,
                detail=f"Unsupported file type '{ext_hint}'. Allowed: {', '.join(sorted(WORD_EXTENSIONS))}",
            )

        raw_input = work_dir / "upload.bin"
        await _save_request_upload(request, file, raw_input)

        ext = _detect_and_validate_word_file(
            raw_input,
            request.headers.get("content-type", ""),
            filename,
        )
        input_path = work_dir / f"input{ext}"
        raw_input.replace(input_path)
        output_path = work_dir / "converted.pdf"

        t0 = time.monotonic()
        async with _with_memory_gate():
            engine = await uno_pool.convert(input_path, output_path)
        elapsed = time.monotonic() - t0

        _validate_pdf_output(output_path)
        logger.info("[%s] word->pdf via %s in %.2fs", request_id, engine, elapsed)

        stem = _safe_output_stem(filename, "converted")
        cleanup_on_exit = False
        return FileResponse(
            path=output_path,
            media_type="application/pdf",
            filename=f"{stem}.pdf",
            headers={
                **_cors_headers(),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "X-Request-ID": request_id,
                "X-Convert-Time": f"{elapsed:.2f}",
                "X-Convert-Engine": engine,
            },
            background=BackgroundTask(shutil.rmtree, work_dir, True),
        )
    except HTTPException:
        raise
    except TimeoutError as exc:
        logger.warning("[%s] word->pdf timed out: %s", request_id, exc)
        raise HTTPException(
            status_code=504,
            detail="Conversion timed out. Please verify document complexity and try again.",
        ) from exc
    except Exception:
        logger.exception("[%s] word->pdf failed", request_id)
        raise HTTPException(
            status_code=500,
            detail=f"Conversion failed. Please check the document and try again. (ref: {request_id})",
        )
    finally:
        if cleanup_on_exit:
            shutil.rmtree(work_dir, ignore_errors=True)


@app.post("/convert/pdf-to-word")
@app.post("/pdf2docx")
async def convert_pdf_to_word(request: Request, file: Optional[UploadFile] = File(default=None)):
    """Convert PDF (raw binary or multipart upload) to DOCX."""
    _authorize(request)

    request_id = uuid.uuid4().hex[:12]
    work_dir = Path(tempfile.mkdtemp(prefix="p2w_"))
    cleanup_on_exit = True
    try:
        filename = (file.filename if file else "") or ""
        ext_hint = Path(filename).suffix.lower() if filename else ""
        if ext_hint and ext_hint != ".pdf":
            raise HTTPException(status_code=415, detail=f"Unsupported file type '{ext_hint}'. Expected .pdf")

        input_path = work_dir / "input.pdf"
        cleaned_path = work_dir / "cleaned.pdf"
        output_path = work_dir / "converted.docx"

        await _save_request_upload(request, file, input_path)
        _validate_pdf_header(input_path)

        t0 = time.monotonic()
        async with _with_memory_gate():
            engine = await pdf_pool.convert(input_path, output_path, cleaned_path)
        elapsed = time.monotonic() - t0

        logger.info("[%s] pdf->word via %s in %.2fs", request_id, engine, elapsed)
        stem = _safe_output_stem(filename, "converted")
        cleanup_on_exit = False
        return FileResponse(
            path=output_path,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            filename=f"{stem}.docx",
            headers={
                **_cors_headers(),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "X-Request-ID": request_id,
                "X-Convert-Time": f"{elapsed:.2f}",
                "X-Convert-Engine": engine,
            },
            background=BackgroundTask(shutil.rmtree, work_dir, True),
        )
    except HTTPException:
        raise
    except TimeoutError as exc:
        logger.warning("[%s] pdf->word timed out: %s", request_id, exc)
        raise HTTPException(
            status_code=504,
            detail="Conversion timed out. Please verify document complexity and try again.",
        ) from exc
    except Exception:
        logger.exception("[%s] pdf->word failed", request_id)
        raise HTTPException(
            status_code=500,
            detail=f"Conversion failed. Please check the document and try again. (ref: {request_id})",
        )
    finally:
        if cleanup_on_exit:
            shutil.rmtree(work_dir, ignore_errors=True)
