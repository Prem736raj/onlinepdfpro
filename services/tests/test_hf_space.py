"""Unit and integration tests for the combined Hugging Face Spaces service."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

HF_SPACE_DIR = Path(__file__).resolve().parent.parent / "hf-space"


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _make_valid_docx_bytes(extra_entries: dict[str, bytes] | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types></Types>")
        zf.writestr("word/document.xml", "<w:document>hello</w:document>")
        for k, v in (extra_entries or {}).items():
            zf.writestr(k, v)
    return buf.getvalue()


def test_pdf_worker_fast_path_skips_rewrite_when_no_annots(tmp_path: Path):
    pdf_worker = _load_module("hf_pdf_worker", HF_SPACE_DIR / "pdf_worker.py")
    inp = tmp_path / "in.pdf"
    cleaned = tmp_path / "cleaned.pdf"
    out = tmp_path / "out.docx"
    inp.write_bytes(b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")

    class FakePage:
        first_annot = None
        first_widget = None

        def get_text(self):
            return ""

    class FakeDoc:
        is_encrypted = False

        def __len__(self):
            return 1

        def __iter__(self):
            return iter([FakePage()])

        def save(self, *_args, **_kwargs):
            raise AssertionError("Clean PDF without annots/widgets should skip doc.save()")

        def close(self):
            pass

    seen_sources = []
    seen_kwargs = []

    class FakeConverter:
        def __init__(self, source):
            seen_sources.append(source)

        def convert(self, output_path, **kwargs):
            seen_kwargs.append(kwargs)
            Path(output_path).write_bytes(_make_valid_docx_bytes())

        def close(self):
            pass

    fake_fitz = SimpleNamespace(open=lambda _path: FakeDoc())
    pdf_worker.convert_one(
        fake_fitz,
        FakeConverter,
        {
            "input": str(inp),
            "output": str(out),
            "cleaned": str(cleaned),
            "max_output_size": 10 * 1024 * 1024,
        },
    )
    assert seen_sources == [str(inp)]
    assert seen_kwargs == [{"line_overlap_threshold": 0.99, "ignore_page_error": False}]
    assert not cleaned.exists()
    assert zipfile.is_zipfile(out)


def test_pdf_worker_flattens_annots_and_rejects_encrypted(tmp_path: Path):
    pdf_worker = _load_module("hf_pdf_worker", HF_SPACE_DIR / "pdf_worker.py")
    inp = tmp_path / "in.pdf"
    cleaned = tmp_path / "cleaned.pdf"
    out = tmp_path / "out.docx"
    inp.write_bytes(b"%PDF-1.7\n")

    processed = {"baked": False, "saved": False}

    class FakePage:
        first_annot = object()
        first_widget = object()

        def get_text(self):
            return ""

    class FakeDoc:
        is_encrypted = False

        def __len__(self):
            return 1

        def __iter__(self):
            return iter([FakePage()])

        def bake(self, *, annots, widgets):
            assert annots and widgets
            processed["baked"] = True

        def save(self, target, **_kwargs):
            processed["saved"] = True
            Path(target).write_bytes(b"%PDF-1.7\n")

        def close(self):
            pass

    seen_sources = []

    class FakeConverter:
        def __init__(self, source):
            seen_sources.append(source)

        def convert(self, output_path, **_kwargs):
            Path(output_path).write_bytes(_make_valid_docx_bytes())

        def close(self):
            pass

    pdf_worker.convert_one(
        SimpleNamespace(open=lambda _p: FakeDoc()),
        FakeConverter,
        {"input": str(inp), "output": str(out), "cleaned": str(cleaned), "max_output_size": 10 * 1024 * 1024},
    )
    assert processed == {"baked": True, "saved": True}
    assert seen_sources == [str(cleaned)]
    assert not cleaned.exists()

    class EncryptedDoc:
        is_encrypted = True

        def close(self):
            pass

    with pytest.raises(pdf_worker.ValidationError, match="password-protected"):
        pdf_worker.convert_one(
            SimpleNamespace(open=lambda _p: EncryptedDoc()),
            FakeConverter,
            {"input": str(inp), "output": str(out), "cleaned": str(cleaned), "max_output_size": 10 * 1024 * 1024},
        )


def test_app_auth_validation_and_conversions(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("MODAL_API_TOKEN", "secret-token-123")
    monkeypatch.setenv("UNO_WORKERS", "1")
    monkeypatch.setenv("PDF_WORKERS", "1")

    app_mod = _load_module("hf_app", HF_SPACE_DIR / "app.py")

    # Replace pool startup/conversion with lightweight deterministic stubs for local tests
    async def noop_start():
        return None

    async def noop_stop():
        return None

    async def fake_uno_convert(input_path: Path, output_path: Path) -> str:
        assert input_path.exists()
        output_path.write_bytes(b"%PDF-1.7\n%ok\n")
        return "unoserver-0"

    async def fake_pdf_convert(input_path: Path, output_path: Path, _cleaned: Path) -> str:
        assert input_path.read_bytes().startswith(b"%PDF-")
        output_path.write_bytes(_make_valid_docx_bytes())
        return "pdf-worker-0"

    monkeypatch.setattr(app_mod.uno_pool, "start", noop_start)
    monkeypatch.setattr(app_mod.uno_pool, "stop", noop_stop)
    monkeypatch.setattr(app_mod.uno_pool, "convert", fake_uno_convert)
    monkeypatch.setattr(app_mod.pdf_pool, "start", noop_start)
    monkeypatch.setattr(app_mod.pdf_pool, "stop", noop_stop)
    monkeypatch.setattr(app_mod.pdf_pool, "convert", fake_pdf_convert)

    with TestClient(app_mod.app) as client:
        # Health & CORS preflight
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "healthy"
        assert client.get("/").status_code == 200

        preflight = client.options("/convert/pdf-to-word")
        assert preflight.status_code == 204
        assert preflight.headers["access-control-allow-origin"] == "*"

        # Auth checks
        unauth = client.post("/convert/pdf-to-word", content=b"%PDF-1.7\n")
        assert unauth.status_code == 401
        bad_auth = client.post(
            "/convert/pdf-to-word",
            headers={"Authorization": "Bearer wrong"},
            content=b"%PDF-1.7\n",
        )
        assert bad_auth.status_code == 401

        auth_headers = {"Authorization": "Bearer secret-token-123"}

        # Fail closed if tokens removed in production
        monkeypatch.delenv("MODAL_API_TOKEN", raising=False)
        no_secret = client.post("/convert/pdf-to-word", headers=auth_headers, content=b"%PDF-1.7\n")
        assert no_secret.status_code == 503
        monkeypatch.setenv("MODAL_API_TOKEN", "secret-token-123")

        # Validation failures
        assert client.post("/convert/pdf-to-word", headers=auth_headers, content=b"").status_code == 400
        assert client.post("/convert/pdf-to-word", headers=auth_headers, content=b"not-a-pdf").status_code == 422

        bad_zip = _make_valid_docx_bytes({"../escape.txt": b"evil"})
        assert client.post(
            "/convert/word-to-pdf",
            headers={**auth_headers, "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
            content=bad_zip,
        ).status_code == 415

        # Raw binary Word -> PDF
        w2p = client.post(
            "/convert/word-to-pdf",
            headers={**auth_headers, "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
            content=_make_valid_docx_bytes(),
        )
        assert w2p.status_code == 200
        assert w2p.content.startswith(b"%PDF-")
        assert w2p.headers["x-convert-engine"] == "unoserver-0"

        # Multipart PDF -> Word
        p2w = client.post(
            "/convert/pdf-to-word",
            headers=auth_headers,
            files={"file": ("sample.pdf", b"%PDF-1.7\nhello", "application/pdf")},
        )
        assert p2w.status_code == 200
        assert zipfile.is_zipfile(io.BytesIO(p2w.content))
        assert p2w.headers["x-convert-engine"] == "pdf-worker-0"
        assert 'filename="sample.docx"' in p2w.headers["content-disposition"]


def test_pdf_worker_pool_handles_concurrency_and_timeout_recycle(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("ENVIRONMENT", "development")
    app_mod = _load_module("hf_app", HF_SPACE_DIR / "app.py")

    # Point worker script to a tiny deterministic fake worker script
    fake_worker = tmp_path / "fake_pdf_worker.py"
    fake_worker.write_text(
        """
import json, sys, time, zipfile
from pathlib import Path
print(json.dumps({"event": "ready"}), flush=True)
for line in sys.stdin:
    job = json.loads(line)
    inp = Path(job["input"]).read_bytes()
    if b"SLEEP" in inp:
        time.sleep(5)
    with zipfile.ZipFile(job["output"], "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("word/document.xml", "<w:document/>")
    print(json.dumps({"ok": True}), flush=True)
""".strip(),
        encoding="utf-8",
    )

    monkeypatch.setattr(app_mod, "PDF_WORKER_SCRIPT", fake_worker)
    monkeypatch.setattr(app_mod, "CONVERT_TIMEOUT", 0.5)

    async def exercise():
        pool = app_mod.PdfWorkerPool(size=2)
        await pool.start()
        try:
            async def run_job(idx: int, payload: bytes):
                inp = tmp_path / f"in_{idx}.pdf"
                out = tmp_path / f"out_{idx}.docx"
                cleaned = tmp_path / f"clean_{idx}.pdf"
                inp.write_bytes(payload)
                return await pool.convert(inp, out, cleaned)

            # 4 concurrent jobs across 2 warm workers
            results = await asyncio.gather(*(run_job(i, b"%PDF-1.7\nok") for i in range(4)))
            assert len(results) == 4

            # Timeout triggers worker kill & respawn; next job succeeds cleanly
            with pytest.raises(TimeoutError):
                await run_job(99, b"%PDF-1.7\nSLEEP")

            res_after = await run_job(100, b"%PDF-1.7\nok")
            assert res_after.startswith("pdf-worker-")
        finally:
            await pool.stop()

    asyncio.run(exercise())


def test_low_memory_mode_env_and_memory_gate(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("MODAL_API_TOKEN", "secret-token-123")
    monkeypatch.setenv("UNO_WORKERS", "0")
    monkeypatch.setenv("PDF_WORKERS", "1")
    monkeypatch.setenv("MAX_ACTIVE_CONVERSIONS", "1")
    monkeypatch.setenv("MAX_QUEUED_JOBS", "2")

    app_mod = _load_module("hf_app_lowmem", HF_SPACE_DIR / "app.py")
    assert app_mod.uno_pool.size == 0
    assert app_mod.uno_pool.status()["mode"] == "on-demand-soffice"
    assert app_mod._conversion_gate is not None


def test_pdf_worker_relaxes_exact_row_and_line_heights(tmp_path: Path):
    pdf_worker = _load_module("hf_pdf_worker", HF_SPACE_DIR / "pdf_worker.py")
    inp = tmp_path / "in.pdf"
    cleaned = tmp_path / "cleaned.pdf"
    out = tmp_path / "out.docx"
    inp.write_bytes(b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")

    class FakePage:
        first_annot = None
        first_widget = None

        def get_text(self):
            return ""

    class FakeDoc:
        is_encrypted = False

        def __len__(self):
            return 1

        def __iter__(self):
            return iter([FakePage()])

        def close(self):
            pass

    doc_xml = (
        b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:body><w:tbl><w:tr>'
        b'<w:trPr><w:trHeight w:val="1366" w:hRule="exact"/></w:trPr>'
        b'<w:tc><w:p><w:pPr>'
        b'<w:spacing w:line="200" w:lineRule="exact"/>'
        b'<w:framePr w:hRule=\'exact\' w:h="300"/>'
        b'</w:pPr><w:r><w:t>&lt;w:trHeight w:hRule="exact"/&gt;</w:t></w:r></w:p></w:tc>'
        b'</w:tr></w:tbl>'
        b'<w:other w:hRule="exact"/></w:body></w:document>'
    )
    header_xml = b'<w:hdr><w:tbl><w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="400"/></w:trPr></w:tr></w:tbl></w:hdr>'
    unrelated_xml = b'<Properties><w:trHeight w:hRule="exact"/></Properties>'

    class FakeConverter:
        def __init__(self, _source):
            pass

        def convert(self, output_path, **_kwargs):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("[Content_Types].xml", "<Types></Types>")
                zf.writestr("word/document.xml", doc_xml)
                zf.writestr("word/header1.xml", header_xml)
                zf.writestr("docProps/custom.xml", unrelated_xml)
            Path(output_path).write_bytes(buf.getvalue())

        def close(self):
            pass

    pdf_worker.convert_one(
        SimpleNamespace(open=lambda _p: FakeDoc()),
        FakeConverter,
        {
            "input": str(inp),
            "output": str(out),
            "cleaned": str(cleaned),
            "max_output_size": 10 * 1024 * 1024,
        },
    )

    assert not out.with_suffix(".post.tmp").exists()
    with zipfile.ZipFile(out, "r") as zf:
        assert zf.testzip() is None
        updated_doc = zf.read("word/document.xml")
        updated_hdr = zf.read("word/header1.xml")
        untouched = zf.read("docProps/custom.xml")

    assert b'<w:trHeight w:val="1366" w:hRule="atLeast"/>' in updated_doc
    assert b'<w:spacing w:line="200" w:lineRule="atLeast"/>' in updated_doc
    assert b'<w:framePr w:hRule=\'atLeast\' w:h="300"/>' in updated_doc
    assert b'&lt;w:trHeight w:hRule="exact"/&gt;' in updated_doc
    assert b'<w:other w:hRule="exact"/>' in updated_doc
    assert b'<w:trHeight w:hRule="atLeast" w:val="400"/>' in updated_hdr
    assert untouched == unrelated_xml


def _make_rawdict_span(text: str, x0: float, y0: float, char_w: float = 5.0, h: float = 10.0) -> dict:
    chars = []
    cx = x0
    for ch in text:
        chars.append({"c": ch, "bbox": (cx, y0, cx + char_w, y0 + h)})
        cx += char_w
    return {"bbox": (x0, y0, cx, y0 + h), "chars": chars}


def test_pdf_worker_strips_overlapped_fillers_only():
    pdf_worker = _load_module("hf_pdf_worker", HF_SPACE_DIR / "pdf_worker.py")

    # 1. Receipt template row where Receipt No. dots are filled, Payable At is empty
    tmpl_span = _make_rawdict_span("No. ...... At ......", x0=10.0, y0=20.0)
    val_span = _make_rawdict_span("1234", x0=30.0, y0=17.0)  # overlaps first "......" [30..60]
    # 2. TOC line with dots between title and page number (must stay intact)
    toc_span = _make_rawdict_span("Ch1 ...... 15", x0=10.0, y0=50.0)
    # 3. Blank underscore form overlapped only by tall 48pt watermark (must stay intact)
    form_span = _make_rawdict_span("Note: ______", x0=10.0, y0=90.0, h=10.0)
    watermark_span = _make_rawdict_span("DRAFT", x0=20.0, y0=75.0, h=45.0)
    # 4. Vertical/rotated text line (must stay untouched)
    vert_span = _make_rawdict_span("......", x0=10.0, y0=130.0)

    blocks = [
        {"type": 0, "lines": [{"dir": [1.0, 0.0], "bbox": tmpl_span["bbox"], "spans": [tmpl_span]}]},
        {"type": 0, "lines": [{"dir": [1.0, 0.0], "bbox": val_span["bbox"], "spans": [val_span]}]},
        {"type": 0, "lines": [{"dir": [1.0, 0.0], "bbox": toc_span["bbox"], "spans": [toc_span]}]},
        {"type": 0, "lines": [{"dir": [1.0, 0.0], "bbox": form_span["bbox"], "spans": [form_span]}]},
        {"type": 0, "lines": [{"dir": [1.0, 0.0], "bbox": watermark_span["bbox"], "spans": [watermark_span]}]},
        {"type": 0, "lines": [{"dir": [0.0, -1.0], "bbox": vert_span["bbox"], "spans": [vert_span]}]},
    ]

    pdf_worker._strip_overlapped_fillers(blocks)

    row0_texts = ["".join(c["c"] for c in l["spans"][0]["chars"]) for l in blocks[0]["lines"]]
    assert row0_texts == ["No. ", " At ......"]
    assert "".join(c["c"] for c in blocks[2]["lines"][0]["spans"][0]["chars"]) == "Ch1 ...... 15"
    assert "".join(c["c"] for c in blocks[3]["lines"][0]["spans"][0]["chars"]) == "Note: ______"
    assert "".join(c["c"] for c in blocks[5]["lines"][0]["spans"][0]["chars"]) == "......"


