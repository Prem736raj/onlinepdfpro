"""Persistent PDF-to-DOCX worker subprocess.

Keeps PyMuPDF (fitz) and pdf2docx imported in memory across conversions so
requests avoid cold Python import overhead while remaining isolated in a
killable child process with bounded lifetime (recycled after N jobs).
"""

from __future__ import annotations

import copy
import json
import os
import re
import sys
import zipfile
from xml.etree import ElementTree
from pathlib import Path

# Relax exact OOXML row/line/frame height rules emitted by pdf2docx so wrapped
# or overlapped form lines expand instead of clipping or disappearing in Word.
_TR_HEIGHT_EXACT_RE = re.compile(
    rb'(<w:trHeight\b[^>]*?\bw:hRule\s*=\s*)(["\'])exact\2'
)
_SPACING_EXACT_RE = re.compile(
    rb'(<w:spacing\b[^>]*?\bw:lineRule\s*=\s*)(["\'])exact\2'
)
_FRAME_EXACT_RE = re.compile(
    rb'(<w:framePr\b[^>]*?\bw:hRule\s*=\s*)(["\'])exact\2'
)

# pdf2docx 0.5.8 defaults to 0.9, which can drop legitimate form text drawn
# directly over dotted placeholders or shaded boxes; 0.99 only drops duplicates.
_LINE_OVERLAP_THRESHOLD = 0.99

# Crystal Reports / ERP receipts often draw full-width "." or "_" template runs
# underneath filled field values; pdf2docx then stacks values onto extra lines.
_FILLER_CHARS = frozenset({".", "_"})
_MIN_FILLER_RUN = 5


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
    """Validate and flatten visible annotations/field values into a temporary PDF."""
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

        # Deleting widgets discards filled-in values; deleting annotations loses
        # visible stamps and markup. Baking preserves their rendered appearance
        # while removing the interactive objects that pdf2docx cannot import.
        doc.bake(annots=True, widgets=True)
        doc.save(cleaned_path, deflate=False, garbage=1)
        return cleaned_path
    finally:
        doc.close()


def _iter_filler_segments(chars: list[dict], min_len: int = _MIN_FILLER_RUN):
    """Yield (is_filler, start_idx, end_idx) segments over a span's char dicts."""
    n = len(chars)
    i = 0
    while i < n:
        ch = chars[i].get("c", "")
        if ch in _FILLER_CHARS:
            j = i + 1
            while j < n and chars[j].get("c", "") == ch:
                j += 1
            if j - i >= min_len:
                yield True, i, j
                i = j
                continue

        chunk_start = i
        i += 1
        while i < n:
            nxt = chars[i].get("c", "")
            if nxt in _FILLER_CHARS:
                k = i + 1
                while k < n and chars[k].get("c", "") == nxt:
                    k += 1
                if k - i >= min_len:
                    break
            i += 1
        yield False, chunk_start, i


def _chars_bbox(chars: list[dict]) -> tuple[float, float, float, float] | None:
    """Compute tight bounding box for a sequence of rawdict character dicts."""
    x0 = float("inf")
    y0 = float("inf")
    x1 = float("-inf")
    y1 = float("-inf")
    found = False
    for ch in chars:
        bbox = ch.get("bbox")
        if not bbox or len(bbox) != 4:
            continue
        bx0, by0, bx1, by1 = bbox
        x0 = min(x0, bx0)
        y0 = min(y0, by0)
        x1 = max(x1, bx1)
        y1 = max(y1, by1)
        found = True
    return (x0, y0, x1, y1) if found else None


def _is_horizontal_line(line: dict) -> bool:
    """Return True when a PDF line runs horizontally left-to-right."""
    direction = line.get("dir")
    if not direction or len(direction) < 2:
        return True
    return abs(float(direction[0])) >= 0.9


def _collect_content_boxes(blocks: list[dict]) -> list[tuple[float, float, float, float, int, int, int]]:
    """Collect tight bounding boxes of non-filler text chunks across a page."""
    boxes: list[tuple[float, float, float, float, int, int, int]] = []
    for bi, block in enumerate(blocks):
        if block.get("type") != 0:
            continue
        for li, line in enumerate(block.get("lines", ())):
            if not _is_horizontal_line(line):
                continue
            for si, span in enumerate(line.get("spans", ())):
                chars = span.get("chars") or []
                for is_filler, start, end in _iter_filler_segments(chars):
                    if is_filler:
                        continue
                    visible = [c for c in chars[start:end] if c.get("c", "").strip()]
                    if not visible:
                        continue
                    bbox = _chars_bbox(visible)
                    if bbox and bbox[2] > bbox[0] and bbox[3] > bbox[1]:
                        boxes.append((*bbox, bi, li, si))
    return boxes


def _overlaps_foreground_text(
    run_bbox: tuple[float, float, float, float],
    origin: tuple[int, int, int],
    content_boxes: list[tuple[float, float, float, float, int, int, int]],
) -> bool:
    """Return True if a horizontal filler run sits underneath distinct text."""
    rx0, ry0, rx1, ry1 = run_bbox
    rh = max(ry1 - ry0, 1.0)
    for fx0, fy0, fx1, fy1, fbi, fli, fsi in content_boxes:
        if (fbi, fli, fsi) == origin:
            continue
        fh = max(fy1 - fy0, 1.0)
        if fh > 2.5 * rh:
            continue
        y_overlap = min(ry1, fy1) - max(ry0, fy0)
        if y_overlap <= 0.20 * min(rh, fh):
            continue
        fw = max(fx1 - fx0, 0.0)
        x_overlap = min(rx1, fx1) - max(rx0, fx0)
        if x_overlap > min(1.5, 0.25 * fw):
            return True
    return False


def _strip_overlapped_fillers(blocks: list[dict]) -> None:
    """Drop dot/underscore template runs overlapped by foreground form values."""
    content_boxes = _collect_content_boxes(blocks)
    if not content_boxes:
        return

    for bi, block in enumerate(blocks):
        if block.get("type") != 0:
            continue
        lines = block.get("lines") or []
        new_lines: list[dict] = []
        block_changed = False

        for li, line in enumerate(lines):
            if not _is_horizontal_line(line):
                new_lines.append(line)
                continue

            line_changed = False
            split_spans: list[dict] = []
            for si, span in enumerate(line.get("spans", ())):
                chars = span.get("chars") or []
                if not chars:
                    split_spans.append(span)
                    continue

                kept_segments: list[list[dict]] = []
                cur: list[dict] = []
                span_changed = False
                for is_filler, start, end in _iter_filler_segments(chars):
                    seg = chars[start:end]
                    if is_filler:
                        run_bbox = _chars_bbox(seg)
                        if run_bbox and _overlaps_foreground_text(run_bbox, (bi, li, si), content_boxes):
                            span_changed = True
                            if cur:
                                kept_segments.append(cur)
                                cur = []
                            continue
                    cur.extend(seg)
                if cur:
                    kept_segments.append(cur)

                if not span_changed:
                    split_spans.append(span)
                    continue

                line_changed = True
                for seg in kept_segments:
                    if not any(ch.get("c", "").strip() for ch in seg):
                        continue
                    bbox = _chars_bbox(seg)
                    if not bbox:
                        continue
                    new_span = copy.copy(span)
                    new_span["chars"] = seg
                    new_span["bbox"] = bbox
                    split_spans.append(new_span)

            if not line_changed:
                new_lines.append(line)
            else:
                block_changed = True
                for ns in split_spans:
                    new_line = copy.copy(line)
                    new_line["spans"] = [ns]
                    new_line["bbox"] = ns["bbox"]
                    new_lines.append(new_line)

        if block_changed:
            block["lines"] = new_lines


def _install_filler_cleanup_hook(converter_cls: object):
    """Wrap pdf2docx's RawPageFitz._preprocess_text for the duration of convert_one."""
    mod_name = getattr(converter_cls, "__module__", "")
    if not mod_name.startswith("pdf2docx"):
        return None
    from pdf2docx.page.RawPageFitz import RawPageFitz

    original = RawPageFitz._preprocess_text

    def _wrapped_preprocess_text(self, **settings):
        blocks = original(self, **settings)
        _strip_overlapped_fillers(blocks)
        return blocks

    RawPageFitz._preprocess_text = _wrapped_preprocess_text
    return RawPageFitz, original


def _should_relax_xml_part(name: str) -> bool:
    """Return True for OOXML document/header/footer/style parts."""
    if name in ("word/document.xml", "word/styles.xml"):
        return True
    return name.startswith(("word/header", "word/footer")) and name.endswith(".xml")


def _relax_exact_heights_xml(xml_bytes: bytes) -> bytes:
    """Convert fixed 'exact' height/line rules to 'atLeast' to stop text clipping."""
    updated = _TR_HEIGHT_EXACT_RE.sub(rb"\1\2atLeast\2", xml_bytes)
    updated = _SPACING_EXACT_RE.sub(rb"\1\2atLeast\2", updated)
    updated = _FRAME_EXACT_RE.sub(rb"\1\2atLeast\2", updated)
    return updated


def _postprocess_docx(output_path: str) -> None:
    """Rewrite table/frame/line 'exact' height constraints in DOCX XML to 'atLeast'."""
    path = Path(output_path)
    tmp_path = path.with_suffix(".post.tmp")
    replacements: dict[str, bytes] = {}

    with zipfile.ZipFile(path, "r") as zin:
        for info in zin.infolist():
            if not _should_relax_xml_part(info.filename):
                continue
            raw = zin.read(info.filename)
            relaxed = _relax_exact_heights_xml(raw)
            if relaxed != raw:
                replacements[info.filename] = relaxed

        if not replacements:
            return

        try:
            with zipfile.ZipFile(tmp_path, "w") as zout:
                for info in zin.infolist():
                    payload = replacements.get(info.filename)
                    if payload is None:
                        payload = zin.read(info.filename)
                    compress = (
                        info.compress_type
                        if info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                        else zipfile.ZIP_DEFLATED
                    )
                    out_info = zipfile.ZipInfo(
                        filename=info.filename,
                        date_time=info.date_time,
                    )
                    out_info.compress_type = compress
                    zout.writestr(out_info, payload)
        except Exception:
            try:
                tmp_path.unlink()
            except OSError:
                pass
            raise

    os.replace(tmp_path, path)


def _ensure_text_not_dropped(fitz_mod: object, source_path: str, output_path: str) -> None:
    """Reject text-bearing inputs that the engine silently turns into blank DOCX."""
    source = fitz_mod.open(source_path)
    try:
        has_text = any(page.get_text().strip() for page in source)
    finally:
        source.close()
    if not has_text:
        return  # Scans may legitimately contain only images; this is not OCR.
    with zipfile.ZipFile(output_path) as archive:
        with archive.open("word/document.xml") as xml:
            for _, element in ElementTree.iterparse(xml, events=("end",)):
                if element.tag == "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t" and (element.text or "").strip():
                    return
                element.clear()
    raise ValidationError("The editable converter could not preserve the text. Check the PDF's page orientation or use a different layout engine.")


def _normalize_column_breaks(output_path: str) -> None:
    """Use column breaks within matching sections, avoiding nextColumn sections.

    pdf2docx emits a section for each column. LibreOffice can paginate those
    section boundaries onto a new page. An explicit column break expresses the
    same flow without changing page size, column widths, fonts or line heights.
    """
    from lxml import etree
    namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    q = lambda local: '{' + namespace + '}' + local
    path = Path(output_path)
    with zipfile.ZipFile(path) as archive:
        raw = archive.read('word/document.xml')
        if b'nextColumn' not in raw:
            return
        root = etree.fromstring(raw, etree.XMLParser(resolve_entities=False, no_network=True))
        sections = root.findall('.//' + q('sectPr'))
        changed = False
        for previous, current in zip(sections, sections[1:]):
            kind = current.find(q('type'))
            columns = previous.find(q('cols'))
            if kind is None or kind.get(q('val')) != 'nextColumn' or columns is None:
                continue
            if int(columns.get(q('num'), '1')) < 2:
                continue
            def geometry(section):
                return [etree.tostring(section.find(q(name))) if section.find(q(name)) is not None else b''
                        for name in ('pgSz', 'pgMar', 'cols')]
            if geometry(previous) != geometry(current):
                continue
            properties = previous.getparent()
            paragraph = properties.getparent()
            if properties.tag != q('pPr') or paragraph.tag != q('p'):
                continue
            previous_kind = previous.find(q('type'))
            if previous_kind is None:
                current.remove(kind)
            else:
                kind.set(q('val'), previous_kind.get(q('val')))
            properties.remove(previous)
            following = paragraph.getnext()
            if following is not None and following.tag == q('p'):
                # Put the break at the start of the next text paragraph. A
                # separate break paragraph consumes a line in the new column.
                run = etree.Element(q('r'))
                etree.SubElement(run, q('br')).set(q('type'), 'column')
                following.insert(1 if following.find(q('pPr')) is not None else 0, run)
                # PDF text boxes are rounded to tenths of a point. A trailing
                # space immediately before a hard line break can wrap onto an
                # empty line in Office, doubling the apparent line spacing.
                sequence = [node for node in following.iter() if node.tag in (q('t'), q('br'))]
                for text, line_break in zip(sequence, sequence[1:]):
                    if text.tag == q('t') and line_break.tag == q('br') and not line_break.get(q('type')):
                        text.text = (text.text or '').rstrip(' ')
                indent = following.find(q('pPr') + '/' + q('ind'))
                if indent is not None and int(indent.get(q('right'), '0')) >= 2:
                    indent.set(q('right'), str(int(indent.get(q('right'))) - 2))
                if not paragraph.findall('.//' + q('t')) and not paragraph.findall('.//' + q('drawing')):
                    paragraph.getparent().remove(paragraph)
            else:
                spacing = properties.find(q('spacing'))
                if spacing is None:
                    spacing = etree.SubElement(properties, q('spacing'))
                for key, value in [('before','0'),('after','0'),('line','1'),('lineRule','exact')]:
                    spacing.set(q(key), value)
                run = etree.SubElement(paragraph, q('r'))
                etree.SubElement(run, q('br')).set(q('type'), 'column')
            changed = True
        if not changed:
            return
        rewritten = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
        temporary = path.with_suffix('.columns.tmp')
        try:
            with zipfile.ZipFile(temporary, 'w') as result:
                for entry in archive.infolist():
                    result.writestr(entry, rewritten if entry.filename == 'word/document.xml' else archive.read(entry.filename))
            archive.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def convert_one(fitz_mod: object, converter_cls: object, job: dict) -> None:
    input_path = job["input"]
    output_path = job["output"]
    cleaned_path = job["cleaned"]
    max_output_size = int(job["max_output_size"])

    source_path = _prepare_source_pdf(fitz_mod, input_path, cleaned_path)
    hook = _install_filler_cleanup_hook(converter_cls)
    try:
        if os.getenv('OCR_ENABLED', '0') == '1':
            from ocr_pipeline import page_needs_ocr, convert_mixed
            with fitz_mod.open(source_path) as source:
                routes = [page_needs_ocr(page) for page in source]
                if sum(routes) > int(os.getenv('OCR_MAX_PAGES', '5')):
                    raise ValidationError('This scanned document exceeds the OCR page limit. Split it into smaller files.')
            if any(routes):
                convert_mixed(fitz_mod, converter_cls, source_path, output_path, routes)
                _validate_docx_file(output_path, max_output_size)
                _ensure_text_not_dropped(fitz_mod, source_path, output_path)
                return
        cv = converter_cls(source_path)
        try:
            cv.convert(output_path, line_overlap_threshold=_LINE_OVERLAP_THRESHOLD,
                       ignore_page_error=False)
        finally:
            cv.close()
        _validate_docx_file(output_path, max_output_size)
        _ensure_text_not_dropped(fitz_mod, source_path, output_path)
        # Exact spacing is part of PDF geometry. Globally relaxing it can push
        # columns or tightly spaced tables onto additional Word pages.
        _normalize_column_breaks(output_path)
        _validate_docx_file(output_path, max_output_size)
    finally:
        if hook is not None:
            raw_page_cls, original = hook
            raw_page_cls._preprocess_text = original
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
        if os.getenv('OCR_ENABLED', '0') == '1':
            from ocr_pipeline import warm_ocr
            warm_ocr()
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
