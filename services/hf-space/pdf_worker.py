"""Persistent PDF-to-DOCX worker subprocess.

Keeps PyMuPDF (fitz) and pdf2docx imported in memory across conversions so
requests avoid cold Python import overhead while remaining isolated in a
killable child process with bounded lifetime (recycled after N jobs).
"""

from __future__ import annotations

import json
import os
import sys
import zipfile
from pathlib import Path


class ValidationError(Exception):
    """Raised when an input PDF is encrypted, empty, or unreadable."""


def _redirect_stdout_to_stderr() -> object:
    """Reserve the original stdout FD for JSON protocol messages only."""
    control_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(control_fd, "w", encoding="utf-8", buffering=1)


def _validate_docx_file(output_path: str, max_output_size: int) -> None:
    path = Path(output_path)
    if not path.exists():
        raise RuntimeError("Conversion produced no output file")
    size = path.stat().st_size
    if size == 0:
        raise RuntimeError("Conversion produced an empty output")
    if size > max_output_size:
        raise RuntimeError("Conversion produced an oversized DOCX")
    try:
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
            if "[Content_Types].xml" not in names or "word/document.xml" not in names:
                raise RuntimeError("Conversion produced an invalid DOCX")
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        raise RuntimeError("Conversion produced an invalid DOCX") from exc


def _prepare_source_pdf(fitz_mod: object, input_path: str, cleaned_path: str) -> str:
    """Validate the PDF and strip annotations/widgets only if present."""
    try:
        doc = fitz_mod.open(input_path)
    except Exception as exc:
        msg = str(exc).lower()
        if "encrypt" in msg or "password" in msg:
            raise ValidationError("PDF is password-protected — please remove the password first") from exc
        raise ValidationError(f"Corrupt or unreadable PDF: {exc}") from exc

    try:
        if doc.is_encrypted:
            raise ValidationError("PDF is password-protected — please remove the password first")
        if len(doc) == 0:
            raise ValidationError("PDF has zero pages")

        needs_clean = any(
            page.first_annot is not None or page.first_widget is not None
            for page in doc
        )
        if not needs_clean:
            return input_path

        for page in doc:
            for annot in list(page.annots() or ()):
                page.delete_annot(annot)
            for widget in list(page.widgets() or ()):
                page.delete_widget(widget)

        doc.save(cleaned_path, deflate=False, garbage=1)
        return cleaned_path
    finally:
        doc.close()


def convert_one(fitz_mod: object, converter_cls: object, job: dict) -> None:
    input_path = job["input"]
    output_path = job["output"]
    cleaned_path = job["cleaned"]
    max_output_size = int(job["max_output_size"])

    source_path = _prepare_source_pdf(fitz_mod, input_path, cleaned_path)
    try:
        cv = converter_cls(source_path)
        try:
            cv.convert(output_path)
        finally:
            cv.close()
        _validate_docx_file(output_path, max_output_size)
    finally:
        if source_path == cleaned_path:
            try:
                os.unlink(cleaned_path)
            except OSError:
                pass


def main() -> int:
    control_out = _redirect_stdout_to_stderr()
    try:
        import fitz  # PyMuPDF
        from pdf2docx import Converter
    except Exception as exc:
        control_out.write(json.dumps({"event": "error", "error": str(exc)}) + "\n")
        control_out.flush()
        return 1

    control_out.write(json.dumps({"event": "ready"}) + "\n")
    control_out.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            job = json.loads(line)
        except json.JSONDecodeError as exc:
            control_out.write(json.dumps({"ok": False, "code": 400, "error": f"Invalid job payload: {exc}"}) + "\n")
            control_out.flush()
            continue

        if job.get("cmd") == "shutdown":
            control_out.write(json.dumps({"ok": True}) + "\n")
            control_out.flush()
            return 0

        try:
            convert_one(fitz, Converter, job)
            control_out.write(json.dumps({"ok": True}) + "\n")
        except ValidationError as exc:
            control_out.write(json.dumps({"ok": False, "code": 422, "error": str(exc)}) + "\n")
        except Exception as exc:
            control_out.write(json.dumps({"ok": False, "code": 500, "error": str(exc)}) + "\n")
        control_out.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
