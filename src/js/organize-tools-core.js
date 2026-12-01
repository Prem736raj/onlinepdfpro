(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OnlinePDFProOrganize = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Computes the baseline-left (x, y) origin for pdf-lib's drawText so that
   * rotated text is visually centered at (cx, cy).
   */
  function computeRotatedCenterOrigin(cx, cy, textWidth, textHeight, angleDeg) {
    const rad = (Number(angleDeg) || 0) * (Math.PI / 180);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfW = (Number(textWidth) || 0) / 2;
    const halfH = (Number(textHeight) || 0) / 2;
    return {
      x: cx - halfW * cos + halfH * sin,
      y: cy - halfW * sin - halfH * cos,
    };
  }

  /**
   * Reorders an array of page items when dragging fromIndex onto toIndex.
   * Removing fromIndex shifts subsequent indices left by 1, so inserting at
   * toIndex places the item directly after the drop target when moving forward
   * and directly before the drop target when moving backward.
   */
  function reorderPagesByDrop(pages, fromIndex, toIndex) {
    if (!Array.isArray(pages)) return [];
    const next = pages.slice();
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      fromIndex >= next.length ||
      toIndex < 0 ||
      toIndex >= next.length ||
      fromIndex === toIndex
    ) {
      return next;
    }
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
  }

  /**
   * Maps a visual page-number placement (top/bottom + left/center/right) into
   * raw PDF user-space coordinates for any page rotation (including non-90°).
   */
  function computePageNumberPosition(box, rawAngle, position, textWidth, fontSize, margin) {
    const safeMargin = Number.isFinite(margin) ? margin : 40;
    const normalized = ((Math.round((Number(rawAngle) || 0) / 90) * 90) % 360 + 360) % 360;
    const width = normalized % 180 ? box.height : box.width;
    const height = normalized % 180 ? box.width : box.height;

    let x;
    let y;
    switch (position) {
      case 'top-left':
        x = safeMargin;
        y = height - safeMargin - fontSize;
        break;
      case 'top-center':
        x = (width - textWidth) / 2;
        y = height - safeMargin - fontSize;
        break;
      case 'top-right':
        x = width - textWidth - safeMargin;
        y = height - safeMargin - fontSize;
        break;
      case 'bottom-left':
        x = safeMargin;
        y = safeMargin;
        break;
      case 'bottom-center':
        x = (width - textWidth) / 2;
        y = safeMargin;
        break;
      case 'bottom-right':
        x = width - textWidth - safeMargin;
        y = safeMargin;
        break;
      default:
        x = (width - textWidth) / 2;
        y = safeMargin;
    }

    const points = {
      0: [box.x + x, box.y + y],
      90: [box.x + box.width - y, box.y + x],
      180: [box.x + box.width - x, box.y + box.height - y],
      270: [box.x + y, box.y + box.height - x],
    };
    const [px, py] = points[normalized] || points[0];
    return { x: px, y: py, rotation: normalized };
  }

  /**
   * Safely extracts comment / sticky-note text from both PDF.js v2 (`contents`)
   * and PDF.js v3/v4 (`contentsObj.str`) annotation objects.
   */
  function extractAnnotationComment(annot) {
    if (!annot || typeof annot !== 'object') return '';
    const raw =
      (annot.contentsObj && typeof annot.contentsObj.str === 'string' && annot.contentsObj.str) ||
      (typeof annot.contents === 'string' && annot.contents) ||
      '';
    return raw.trim();
  }

  /**
   * Extracts normalized comparison words while preserving numbers, hyphens
   * within words, and non-ASCII Unicode letters.
   */
  function tokenizeCompareWords(text, minLength) {
    const threshold = Number.isFinite(minLength) ? minLength : 2;
    const normalized = String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized) return [];
    return normalized
      .split(' ')
      .map(function (w) {
        return w.replace(/^-+|-+$/g, '');
      })
      .filter(function (w) {
        return w.length >= threshold;
      });
  }

  /**
   * Detects PDF files reliably even on Windows/mobile where dropped files may
   * report an empty MIME type.
   */
  function isPdfFile(file) {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return type === 'application/pdf' || name.endsWith('.pdf');
  }

  /**
   * Saves a Blob via OnlinePDFPro.Downloader when loaded, falling back safely
   * to a native anchor download with delayed URL revocation.
   */
  function saveBlobSafe(blob, filename) {
    const safeName = filename || 'output.pdf';
    if (
      typeof window !== 'undefined' &&
      window.OnlinePDFPro &&
      window.OnlinePDFPro.Downloader &&
      typeof window.OnlinePDFPro.Downloader.saveBlob === 'function'
    ) {
      window.OnlinePDFPro.Downloader.saveBlob(blob, safeName);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
  }

  return {
    computeRotatedCenterOrigin: computeRotatedCenterOrigin,
    reorderPagesByDrop: reorderPagesByDrop,
    computePageNumberPosition: computePageNumberPosition,
    extractAnnotationComment: extractAnnotationComment,
    tokenizeCompareWords: tokenizeCompareWords,
    isPdfFile: isPdfFile,
    saveBlobSafe: saveBlobSafe,
  };
});
