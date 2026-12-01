(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ImageResizerCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_DIMENSION = 16384;
  const MAX_PIXELS = 32000000;

  const PRESETS = [
    {
      id: 'photo-2.5x3.5',
      label: '2.5 × 3.50 CM',
      width: 500,
      height: 610,
      dpi: 200,
      targetKB: 50
    },
    {
      id: 'sign-4.5x2',
      label: '4.5 × 2 CM',
      width: 354,
      height: 157,
      dpi: 200,
      targetKB: 50
    }
  ];

  const PERCENT_PRESETS = [25, 50, 75, 100, 150, 200];

  const FORMAT_OPTIONS = {
    'image/jpeg': { mime: 'image/jpeg', ext: 'jpg', label: 'JPG', supportsQuality: true, supportsTargetKB: true },
    'image/png': { mime: 'image/png', ext: 'png', label: 'PNG', supportsQuality: false, supportsTargetKB: false },
    'image/webp': { mime: 'image/webp', ext: 'webp', label: 'WEBP', supportsQuality: true, supportsTargetKB: true },
    'image/bmp': { mime: 'image/bmp', ext: 'bmp', label: 'BMP', supportsQuality: false, supportsTargetKB: false }
  };

  function clampDimension(value, fallback) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num) || num < 1) {
      return Math.max(1, Math.min(MAX_DIMENSION, Math.round(Number(fallback) || 1)));
    }
    return Math.min(MAX_DIMENSION, num);
  }

  function validateDimensions(width, height) {
    const w = Number(width);
    const h = Number(height);
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
      return { valid: false, error: 'Width and height must be positive whole numbers.' };
    }
    if (w > MAX_DIMENSION || h > MAX_DIMENSION) {
      return { valid: false, error: `Dimensions cannot exceed ${MAX_DIMENSION} px.` };
    }
    if (w * h > MAX_PIXELS) {
      return { valid: false, error: 'Total pixel count exceeds 32 million pixels. Choose smaller dimensions.' };
    }
    return { valid: true, width: w, height: h };
  }

  function computeDimensionsFromWidth(width, naturalWidth, naturalHeight, lockAspect) {
    const w = clampDimension(width, naturalWidth || 1);
    if (!lockAspect || !naturalWidth || !naturalHeight) {
      return { width: w, height: null };
    }
    const h = Math.max(1, Math.min(MAX_DIMENSION, Math.round((w / naturalWidth) * naturalHeight)));
    return { width: w, height: h };
  }

  function computeDimensionsFromHeight(height, naturalWidth, naturalHeight, lockAspect) {
    const h = clampDimension(height, naturalHeight || 1);
    if (!lockAspect || !naturalWidth || !naturalHeight) {
      return { width: null, height: h };
    }
    const w = Math.max(1, Math.min(MAX_DIMENSION, Math.round((h / naturalHeight) * naturalWidth)));
    return { width: w, height: h };
  }

  function computeDimensionsFromPercent(percent, naturalWidth, naturalHeight) {
    const pct = Math.max(1, Math.min(500, Number(percent) || 100)) / 100;
    const width = Math.max(1, Math.min(MAX_DIMENSION, Math.round(naturalWidth * pct)));
    const height = Math.max(1, Math.min(MAX_DIMENSION, Math.round(naturalHeight * pct)));
    return { width, height };
  }

  function computeDrawGeometry(opts) {
    const naturalWidth = Math.max(1, Math.round(Number(opts.naturalWidth) || 1));
    const naturalHeight = Math.max(1, Math.round(Number(opts.naturalHeight) || 1));
    const targetWidth = clampDimension(opts.targetWidth, naturalWidth);
    const targetHeight = clampDimension(opts.targetHeight, naturalHeight);
    const cropSquare = Boolean(opts.cropSquare);
    const rotate90 = Boolean(opts.rotate90);

    let sx = 0;
    let sy = 0;
    let sw = naturalWidth;
    let sh = naturalHeight;
    let canvasWidth = targetWidth;
    let canvasHeight = targetHeight;

    if (cropSquare) {
      const side = Math.min(targetWidth, targetHeight);
      canvasWidth = side;
      canvasHeight = side;
      const srcSide = Math.min(naturalWidth, naturalHeight);
      sx = Math.floor((naturalWidth - srcSide) / 2);
      sy = Math.floor((naturalHeight - srcSide) / 2);
      sw = srcSide;
      sh = srcSide;
    }

    const drawWidth = rotate90 ? canvasHeight : canvasWidth;
    const drawHeight = rotate90 ? canvasWidth : canvasHeight;

    return {
      canvasWidth,
      canvasHeight,
      sx,
      sy,
      sw,
      sh,
      drawWidth,
      drawHeight
    };
  }

  // CRC32 table for PNG chunk checksums
  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes, start, length) {
    let crc = 0xFFFFFFFF;
    const end = start + length;
    for (let i = start; i < end; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dpiToPixelsPerMeter(dpi) {
    const cleanDpi = Math.max(1, Math.min(65535, Math.round(Number(dpi) || 200)));
    return Math.round(cleanDpi / 0.0254);
  }

  function patchJpegDpi(inputBytes, dpi) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const cleanDpi = Math.max(1, Math.min(65535, Math.round(Number(dpi) || 200)));
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) {
      return bytes;
    }

    // Walk JPEG segments looking for JFIF APP0 before SOS (0xDA)
    let offset = 2;
    while (offset + 4 < bytes.length && bytes[offset] === 0xFF) {
      const marker = bytes[offset + 1];
      if (marker === 0xDA || marker === 0xD9) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
        offset += 2;
        continue;
      }
      const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

      if (
        marker === 0xE0 &&
        segLen >= 16 &&
        bytes[offset + 4] === 0x4A && // J
        bytes[offset + 5] === 0x46 && // F
        bytes[offset + 6] === 0x49 && // I
        bytes[offset + 7] === 0x46 && // F
        bytes[offset + 8] === 0x00
      ) {
        const out = new Uint8Array(bytes);
        out[offset + 11] = 1; // units = pixels per inch
        out[offset + 12] = (cleanDpi >> 8) & 0xFF;
        out[offset + 13] = cleanDpi & 0xFF;
        out[offset + 14] = (cleanDpi >> 8) & 0xFF;
        out[offset + 15] = cleanDpi & 0xFF;
        return out;
      }
      offset += 2 + segLen;
    }

    // No JFIF APP0 header present: insert one immediately after SOI (FF D8)
    const app0 = new Uint8Array([
      0xFF, 0xE0, 0x00, 0x10,
      0x4A, 0x46, 0x49, 0x46, 0x00, // JFIF\0
      0x01, 0x01, // v1.01
      0x01, // units = DPI
      (cleanDpi >> 8) & 0xFF, cleanDpi & 0xFF,
      (cleanDpi >> 8) & 0xFF, cleanDpi & 0xFF,
      0x00, 0x00 // thumbnail 0x0
    ]);
    const out = new Uint8Array(bytes.length + app0.length);
    out.set(bytes.subarray(0, 2), 0);
    out.set(app0, 2);
    out.set(bytes.subarray(2), 2 + app0.length);
    return out;
  }

  function patchPngDpi(inputBytes, dpi) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (bytes.length < 33) return bytes;
    for (let i = 0; i < sig.length; i++) {
      if (bytes[i] !== sig[i]) return bytes;
    }

    const ppm = dpiToPixelsPerMeter(dpi);
    const physChunk = new Uint8Array(21);
    const physView = new DataView(physChunk.buffer);
    physView.setUint32(0, 9, false); // chunk data length
    physChunk[4] = 0x70; // p
    physChunk[5] = 0x48; // H
    physChunk[6] = 0x59; // Y
    physChunk[7] = 0x73; // s
    physView.setUint32(8, ppm, false);
    physView.setUint32(12, ppm, false);
    physChunk[16] = 1; // meter
    physView.setUint32(17, crc32(physChunk, 4, 13), false);

    // Find IHDR end and check if pHYs already exists
    let offset = 8;
    let ihdrEnd = -1;
    let existingPhysStart = -1;
    let existingPhysEnd = -1;

    while (offset + 12 <= bytes.length) {
      const len = (
        (bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]
      ) >>> 0;
      const type = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7]
      );
      const chunkEnd = offset + 12 + len;
      if (chunkEnd > bytes.length) break;

      if (type === 'IHDR' && ihdrEnd === -1) {
        ihdrEnd = chunkEnd;
      } else if (type === 'pHYs') {
        existingPhysStart = offset;
        existingPhysEnd = chunkEnd;
        break;
      } else if (type === 'IDAT' || type === 'IEND') {
        break;
      }
      offset = chunkEnd;
    }

    if (existingPhysStart !== -1) {
      const out = new Uint8Array(bytes.length - (existingPhysEnd - existingPhysStart) + physChunk.length);
      out.set(bytes.subarray(0, existingPhysStart), 0);
      out.set(physChunk, existingPhysStart);
      out.set(bytes.subarray(existingPhysEnd), existingPhysStart + physChunk.length);
      return out;
    }

    if (ihdrEnd === -1) return bytes;

    const out = new Uint8Array(bytes.length + physChunk.length);
    out.set(bytes.subarray(0, ihdrEnd), 0);
    out.set(physChunk, ihdrEnd);
    out.set(bytes.subarray(ihdrEnd), ihdrEnd + physChunk.length);
    return out;
  }

  function encodeRgbaToBmp(rgba, width, height, dpi) {
    const w = Math.max(1, Math.round(Number(width) || 1));
    const h = Math.max(1, Math.round(Number(height) || 1));
    const rowStride = Math.ceil((w * 3) / 4) * 4;
    const pixelDataSize = rowStride * h;
    const fileSize = 54 + pixelDataSize;
    const ppm = dpiToPixelsPerMeter(dpi || 200);

    const buffer = new ArrayBuffer(fileSize);
    const view = new DataView(buffer);
    const out = new Uint8Array(buffer);

    // BITMAPFILEHEADER (14 bytes)
    out[0] = 0x42; // 'B'
    out[1] = 0x4D; // 'M'
    view.setUint32(2, fileSize, true);
    view.setUint16(6, 0, true);
    view.setUint16(8, 0, true);
    view.setUint32(10, 54, true); // pixel data offset

    // BITMAPINFOHEADER (40 bytes)
    view.setUint32(14, 40, true); // header size
    view.setInt32(18, w, true);
    view.setInt32(22, h, true); // positive height = bottom-up
    view.setUint16(26, 1, true); // planes
    view.setUint16(28, 24, true); // 24-bit BGR
    view.setUint32(30, 0, true); // BI_RGB uncompressed
    view.setUint32(34, pixelDataSize, true);
    view.setInt32(38, ppm, true); // X pixels per meter
    view.setInt32(42, ppm, true); // Y pixels per meter
    view.setUint32(46, 0, true);
    view.setUint32(50, 0, true);

    // Pixel data (bottom-up rows, composite alpha over white)
    for (let y = 0; y < h; y++) {
      const srcY = h - 1 - y;
      const dstRow = 54 + y * rowStride;
      const srcRow = srcY * w * 4;
      for (let x = 0; x < w; x++) {
        const s = srcRow + x * 4;
        const a = rgba[s + 3] / 255;
        const inv = 1 - a;
        const r = Math.round(rgba[s] * a + 255 * inv);
        const g = Math.round(rgba[s + 1] * a + 255 * inv);
        const b = Math.round(rgba[s + 2] * a + 255 * inv);
        const d = dstRow + x * 3;
        out[d] = b;
        out[d + 1] = g;
        out[d + 2] = r;
      }
    }

    return out;
  }

  async function searchQualityForTargetBytes(encodeAtQuality, maxQuality, targetBytes, options) {
    const opts = options || {};
    const minQ = typeof opts.minQuality === 'number' ? opts.minQuality : 0.05;
    const maxQ = Math.max(minQ, Math.min(1, Number(maxQuality) || 0.85));
    const steps = typeof opts.steps === 'number' ? opts.steps : 9;

    const initialBlob = await encodeAtQuality(maxQ);
    if (!initialBlob) {
      throw new Error('Image encoding failed.');
    }
    if (initialBlob.size <= targetBytes) {
      return { blob: initialBlob, quality: maxQ, reachedTarget: true };
    }

    const lowestBlob = await encodeAtQuality(minQ);
    if (!lowestBlob) {
      return { blob: initialBlob, quality: maxQ, reachedTarget: false };
    }
    if (lowestBlob.size > targetBytes) {
      return { blob: lowestBlob, quality: minQ, reachedTarget: false };
    }

    let low = minQ;
    let high = maxQ;
    let bestBlob = lowestBlob;
    let bestQuality = minQ;

    for (let i = 0; i < steps; i++) {
      const mid = (low + high) / 2;
      const candidate = await encodeAtQuality(mid);
      if (!candidate) break;
      if (candidate.size <= targetBytes) {
        bestBlob = candidate;
        bestQuality = mid;
        low = mid;
      } else {
        high = mid;
      }
      if (high - low < 0.01) break;
    }

    return { blob: bestBlob, quality: bestQuality, reachedTarget: true };
  }

  function buildOutputFilename(originalName, extension) {
    const cleanExt = String(extension || 'jpg').replace(/^\./, '').toLowerCase();
    const base = String(originalName || 'resized-image')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'resized-image';
    return `${base}-resized.${cleanExt}`;
  }

  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / Math.pow(1024, i)).toFixed(i ? 2 : 0)} ${units[i]}`;
  }

  function computePreviewDisplaySizes(opts) {
    const origW = Math.max(1, Number(opts.originalWidth) || 1);
    const origH = Math.max(1, Number(opts.originalHeight) || 1);
    const outW = Math.max(1, Number(opts.outputWidth) || origW);
    const outH = Math.max(1, Number(opts.outputHeight) || origH);
    const boxW = Math.max(60, Number(opts.boxWidth) || 260);
    const boxH = Math.max(60, Number(opts.boxHeight) || 220);

    const maxW = Math.max(origW, outW);
    const maxH = Math.max(origH, outH);
    const commonScale = Math.min(boxW / maxW, boxH / maxH);

    // Original displayed at commonScale, clamped so extreme upscales keep original legible (>= 28% of fit)
    const origFitScale = Math.min(boxW / origW, boxH / origH);
    const effOrigScale = Math.max(commonScale, origFitScale * 0.3);

    // Output displayed at commonScale, clamped so extreme downscales (e.g. 12MP -> 354x157) stay inspectable (>= 32% of fit)
    const outFitScale = Math.min(boxW / outW, boxH / outH);
    const effOutScale = Math.max(commonScale, outFitScale * 0.32);

    return {
      original: {
        width: Math.max(18, Math.round(origW * effOrigScale)),
        height: Math.max(18, Math.round(origH * effOrigScale))
      },
      output: {
        width: Math.max(18, Math.round(outW * effOutScale)),
        height: Math.max(18, Math.round(outH * effOutScale))
      },
      percentOfOriginal: Math.round(Math.sqrt((outW * outH) / (origW * origH)) * 100)
    };
  }

  return {
    MAX_DIMENSION,
    MAX_PIXELS,
    PRESETS,
    PERCENT_PRESETS,
    FORMAT_OPTIONS,
    clampDimension,
    validateDimensions,
    computeDimensionsFromWidth,
    computeDimensionsFromHeight,
    computeDimensionsFromPercent,
    computeDrawGeometry,
    computePreviewDisplaySizes,
    dpiToPixelsPerMeter,
    patchJpegDpi,
    patchPngDpi,
    encodeRgbaToBmp,
    searchQualityForTargetBytes,
    buildOutputFilename,
    formatFileSize
  };
});
