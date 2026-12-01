(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.PdfCropCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  /**
   * Ensure a crop rectangle stays within [0, bounds.width] x [0, bounds.height]
   * and respects the minimum width/height.
   */
  function clampCropRect(rect, bounds, minSize = 20) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);
    const effMinW = Math.min(minSize, maxW);
    const effMinH = Math.min(minSize, maxH);

    let left = Number(rect && rect.left) || 0;
    let top = Number(rect && rect.top) || 0;
    let width = Number(rect && rect.width) || effMinW;
    let height = Number(rect && rect.height) || effMinH;

    width = clamp(width, effMinW, maxW);
    height = clamp(height, effMinH, maxH);
    left = clamp(left, 0, Math.max(0, maxW - width));
    top = clamp(top, 0, Math.max(0, maxH - height));

    return { left, top, width, height };
  }

  /**
   * Build a crop rectangle from two pointer coordinates (Windows Snipping Tool style).
   * Supports dragging in any direction (NW, NE, SW, SE).
   */
  function rectFromDragPoints(startPt, currentPt, bounds) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);

    const x1 = clamp(Number(startPt && startPt.x) || 0, 0, maxW);
    const y1 = clamp(Number(startPt && startPt.y) || 0, 0, maxH);
    const x2 = clamp(Number(currentPt && currentPt.x) || 0, 0, maxW);
    const y2 = clamp(Number(currentPt && currentPt.y) || 0, 0, maxH);

    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);

    return { left, top, width, height };
  }

  /**
   * Move an existing crop rectangle by (dx, dy) while staying inside page bounds.
   */
  function moveCropRect(startRect, dx, dy, bounds) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);
    const width = clamp(Number(startRect.width) || 0, 1, maxW);
    const height = clamp(Number(startRect.height) || 0, 1, maxH);
    const left = clamp((Number(startRect.left) || 0) + (Number(dx) || 0), 0, Math.max(0, maxW - width));
    const top = clamp((Number(startRect.top) || 0) + (Number(dy) || 0), 0, Math.max(0, maxH - height));
    return { left, top, width, height };
  }

  /**
   * Resize a crop rectangle from one of the 8 handle directions (nw, n, ne, w, e, sw, s, se).
   */
  function resizeCropRect(startRect, dir, dx, dy, bounds, minSize = 20) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);
    const effMinW = Math.min(minSize, maxW);
    const effMinH = Math.min(minSize, maxH);
    const d = String(dir || '');

    let left = Number(startRect.left) || 0;
    let top = Number(startRect.top) || 0;
    let right = left + (Number(startRect.width) || effMinW);
    let bottom = top + (Number(startRect.height) || effMinH);

    if (d.includes('w')) {
      left = clamp(left + (Number(dx) || 0), 0, right - effMinW);
    }
    if (d.includes('e')) {
      right = clamp(right + (Number(dx) || 0), left + effMinW, maxW);
    }
    if (d.includes('n')) {
      top = clamp(top + (Number(dy) || 0), 0, bottom - effMinH);
    }
    if (d.includes('s')) {
      bottom = clamp(bottom + (Number(dy) || 0), top + effMinH, maxH);
    }

    return {
      left,
      top,
      width: right - left,
      height: bottom - top
    };
  }

  function rectToRatio(rect, bounds) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);
    const rLeft = clamp((Number(rect.left) || 0) / maxW, 0, 1);
    const rTop = clamp((Number(rect.top) || 0) / maxH, 0, 1);
    const rWidth = clamp((Number(rect.width) || 0) / maxW, 0.01, 1 - rLeft);
    const rHeight = clamp((Number(rect.height) || 0) / maxH, 0.01, 1 - rTop);
    return { rLeft, rTop, rWidth, rHeight };
  }

  function ratioToRect(ratio, bounds) {
    const maxW = Math.max(1, Number(bounds && bounds.width) || 1);
    const maxH = Math.max(1, Number(bounds && bounds.height) || 1);
    return clampCropRect({
      left: maxW * (Number(ratio && ratio.rLeft) || 0),
      top: maxH * (Number(ratio && ratio.rTop) || 0),
      width: maxW * (Number(ratio && ratio.rWidth) || 1),
      height: maxH * (Number(ratio && ratio.rHeight) || 1)
    }, { width: maxW, height: maxH }, 10);
  }

  /**
   * Compute the PDF-lib [x, y, width, height] CropBox tuple for a page with optional rotation.
   */
  function computePdfCropBox(box, ratio, rotationDeg = 0) {
    const angle = ((Number(rotationDeg) % 360) + 360) % 360;
    const left = clamp(Number(ratio.rLeft) || 0, 0, 1);
    const top = clamp(Number(ratio.rTop) || 0, 0, 1);
    const rw = clamp(Number(ratio.rWidth) || 1, 0.01, 1 - left);
    const rh = clamp(Number(ratio.rHeight) || 1, 0.01, 1 - top);

    if (angle === 90) {
      return [box.x + box.width * top, box.y + box.height * left, box.width * rh, box.height * rw];
    }
    if (angle === 180) {
      return [box.x + box.width * (1 - left - rw), box.y + box.height * top, box.width * rw, box.height * rh];
    }
    if (angle === 270) {
      return [box.x + box.width * (1 - top - rh), box.y + box.height * (1 - left - rw), box.width * rh, box.height * rw];
    }
    return [box.x + box.width * left, box.y + box.height * (1 - top - rh), box.width * rw, box.height * rh];
  }

  return {
    clampCropRect,
    rectFromDragPoints,
    moveCropRect,
    resizeCropRect,
    rectToRatio,
    ratioToRect,
    computePdfCropBox
  };
});
