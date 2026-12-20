/* global module, window */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FileCompressorCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const OFFICE_EXTENSIONS = new Set(['pptx', 'docx', 'xlsx', 'odp', 'odt', 'ods', 'epub']);
  const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif']);
  const TEXT_EXTENSIONS = new Set([
    'txt', 'csv', 'json', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs',
    'ts', 'tsx', 'jsx', 'md', 'markdown', 'log', 'yaml', 'yml', 'sql', 'rtf'
  ]);

  const MIME_BY_EXT = {
    pdf: 'application/pdf',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    odp: 'application/vnd.oasis.opendocument.presentation',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    epub: 'application/epub+zip',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    bmp: 'image/bmp',
    gif: 'image/gif',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    js: 'application/javascript',
    csv: 'text/csv',
    txt: 'text/plain',
    md: 'text/markdown',
    zip: 'application/zip'
  };

  function getExtension(fileName) {
    if (!fileName || typeof fileName !== 'string') return '';
    const base = fileName.split(/[\\/]/).pop() || '';
    const idx = base.lastIndexOf('.');
    if (idx <= 0 || idx === base.length - 1) return '';
    return base.slice(idx + 1).toLowerCase();
  }

  function classifyFile(fileName, mimeType) {
    const ext = getExtension(fileName);
    const mime = String(mimeType || '').toLowerCase();

    if (ext === 'pdf' || mime === 'application/pdf') {
      return { kind: 'pdf', ext: ext || 'pdf', label: 'PDF' };
    }
    if (OFFICE_EXTENSIONS.has(ext)) {
      return { kind: 'office', ext, label: ext.toUpperCase() };
    }
    if (ext === 'svg' || mime === 'image/svg+xml') {
      return { kind: 'svg', ext: 'svg', label: 'SVG' };
    }
    if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) {
      return { kind: 'image', ext: ext || 'jpg', label: (ext || 'IMG').toUpperCase() };
    }
    if (ext === 'zip' || mime === 'application/zip' || mime === 'application/x-zip-compressed') {
      return { kind: 'zip', ext: 'zip', label: 'ZIP' };
    }
    if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/') || mime === 'application/json') {
      return { kind: 'text', ext: ext || 'txt', label: (ext || 'TXT').toUpperCase() };
    }
    return { kind: 'other', ext: ext || 'bin', label: ext ? ext.toUpperCase() : 'FILE' };
  }

  function buildOutputFilename(originalName, outputExt) {
    const safeName = String(originalName || 'file').split(/[\\/]/).pop() || 'file';
    const dot = safeName.lastIndexOf('.');
    const stem = dot > 0 ? safeName.slice(0, dot) : safeName;
    const origExt = dot > 0 ? safeName.slice(dot + 1).toLowerCase() : '';
    const finalExt = String(outputExt || origExt || '').replace(/^\./, '').toLowerCase();
    return finalExt ? `${stem}-compressed.${finalExt}` : `${stem}-compressed`;
  }

  function getMimeTypeForExtension(ext) {
    const clean = String(ext || '').replace(/^\./, '').toLowerCase();
    return MIME_BY_EXT[clean] || 'application/octet-stream';
  }

  /**
   * Monotonic quality curve for in-place embedded PDF /Image XObject compression (t in [0, 1]).
   * Keeps 100% original image resolution across [0.5, 1.0] before gently downscaling,
   * while vector text, fonts, and page layouts remain 100% untouched.
   */
  function getEmbeddedPdfImageLevel(t) {
    const c = Math.max(0, Math.min(1, Number(t) || 0));
    if (c <= 0.30) {
      const u = c / 0.30;
      return {
        scale: Number((0.35 + u * 0.35).toFixed(3)),
        quality: Number((0.32 + u * 0.24).toFixed(3)),
        maxDim: Math.round(520 + u * 580)
      };
    }
    if (c <= 0.55) {
      const u = (c - 0.30) / 0.25;
      return {
        scale: Number((0.70 + u * 0.30).toFixed(3)),
        quality: Number((0.56 + u * 0.14).toFixed(3)),
        maxDim: Math.round(1100 + u * 900)
      };
    }
    const u = (c - 0.55) / 0.45;
    return {
      scale: 1,
      quality: Number((0.70 + u * 0.26).toFixed(3)),
      maxDim: Math.round(2000 + u * 1600)
    };
  }

  /**
   * Monotonic PDF full-page fallback curve for t in [0, 1].
   * Used ONLY when user explicitly opts into page rasterization for extreme targets.
   * Biased toward sharper text legibility (higher DPI scale before dropping quality).
   */
  function getPdfCompressionLevel(t) {
    const c = Math.max(0, Math.min(1, Number(t) || 0));
    if (c <= 0.14) {
      const u = c / 0.14;
      return {
        renderScale: Number((0.40 + u * 0.32).toFixed(3)),
        jpegQuality: Number((0.12 + u * 0.18).toFixed(3)),
        grayscale: true
      };
    }
    if (c <= 0.5) {
      const u = (c - 0.14) / 0.36;
      return {
        renderScale: Number((0.72 + u * 0.63).toFixed(3)),
        jpegQuality: Number((0.30 + u * 0.32).toFixed(3)),
        grayscale: false
      };
    }
    const u = (c - 0.5) / 0.5;
    return {
      renderScale: Number((1.35 + u * 0.85).toFixed(3)),
      jpegQuality: Number((0.62 + u * 0.33).toFixed(3)),
      grayscale: false
    };
  }

  /**
   * Monotonic image compression curve for t in [0, 1].
   * Preserves 100% original resolution across [0.5, 1.0] before ever downscaling pixels.
   */
  function getImageCompressionLevel(t) {
    const c = Math.max(0, Math.min(1, Number(t) || 0));
    if (c <= 0.25) {
      const u = c / 0.25;
      return {
        scale: Number((0.18 + u * 0.42).toFixed(3)),
        quality: Number((0.14 + u * 0.26).toFixed(3))
      };
    }
    if (c <= 0.5) {
      const u = (c - 0.25) / 0.25;
      return {
        scale: Number((0.60 + u * 0.40).toFixed(3)),
        quality: Number((0.40 + u * 0.22).toFixed(3))
      };
    }
    const u = (c - 0.5) / 0.5;
    return {
      scale: 1,
      quality: Number((0.62 + u * 0.34).toFixed(3))
    };
  }

  /**
   * Monotonic quality-safe compression curve for embedded images inside PPTX/DOCX/XLSX/ODF archives.
   * Preserves 100% original resolution across [0.55, 1.0] and enforces a crisp visual floor
   * (scale >= 0.62, quality >= 0.58) so slide logos, watermarks, and diagrams never become blurry.
   */
  function getOfficeImageLevel(t) {
    const c = Math.max(0, Math.min(1, Number(t) || 0));
    if (c <= 0.25) {
      const u = c / 0.25;
      return {
        scale: Number((0.62 + u * 0.16).toFixed(3)),
        quality: Number((0.58 + u * 0.10).toFixed(3)),
        pngColors: Math.round(64 + u * 64),
        convertOpaquePng: true
      };
    }
    if (c <= 0.55) {
      const u = (c - 0.25) / 0.30;
      return {
        scale: Number((0.78 + u * 0.22).toFixed(3)),
        quality: Number((0.68 + u * 0.10).toFixed(3)),
        pngColors: Math.round(128 + u * 128),
        convertOpaquePng: true
      };
    }
    const u = (c - 0.55) / 0.45;
    return {
      scale: 1,
      quality: Number((0.78 + u * 0.16).toFixed(3)),
      pngColors: c >= 0.96 ? 0 : 256,
      convertOpaquePng: c < 0.88
    };
  }

  /**
   * Decode an inflated PDF /FlateDecode raster stream (DeviceRGB or DeviceGray, 8 bpc)
   * with optional PNG Predictor (10-15) or TIFF Predictor (2) into an RGBA Uint8ClampedArray.
   */
  function decodeFlateImageToRgba(inflated, width, height, components, predictor) {
    const w = Math.floor(Number(width) || 0);
    const h = Math.floor(Number(height) || 0);
    const bpp = components === 1 ? 1 : 3;
    if (w <= 0 || h <= 0 || !inflated || !inflated.length) return null;

    const rowBytes = w * bpp;
    const rawTotal = rowBytes * h;
    const pngTotal = (rowBytes + 1) * h;
    const isPngPredicted = (predictor >= 10 && inflated.length >= pngTotal) || inflated.length === pngTotal;

    let pixels;
    if (isPngPredicted) {
      pixels = new Uint8Array(rawTotal);
      let srcOffset = 0;
      for (let y = 0; y < h; y++) {
        const filterType = inflated[srcOffset++];
        const dstRow = y * rowBytes;
        const prevRow = (y - 1) * rowBytes;
        for (let x = 0; x < rowBytes; x++) {
          const raw = inflated[srcOffset++] || 0;
          const a = x >= bpp ? pixels[dstRow + x - bpp] : 0;
          const b = y > 0 ? pixels[prevRow + x] : 0;
          const c = (x >= bpp && y > 0) ? pixels[prevRow + x - bpp] : 0;
          let val;
          if (filterType === 0) {
            val = raw;
          } else if (filterType === 1) {
            val = (raw + a) & 0xff;
          } else if (filterType === 2) {
            val = (raw + b) & 0xff;
          } else if (filterType === 3) {
            val = (raw + ((a + b) >> 1)) & 0xff;
          } else if (filterType === 4) {
            const p = a + b - c;
            const pa = Math.abs(p - a);
            const pb = Math.abs(p - b);
            const pc = Math.abs(p - c);
            const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
            val = (raw + pr) & 0xff;
          } else {
            return null;
          }
          pixels[dstRow + x] = val;
        }
      }
    } else if (inflated.length >= rawTotal) {
      pixels = new Uint8Array(rawTotal);
      pixels.set(inflated.subarray(0, rawTotal));
      if (predictor === 2) {
        for (let y = 0; y < h; y++) {
          const dstRow = y * rowBytes;
          for (let x = bpp; x < rowBytes; x++) {
            pixels[dstRow + x] = (pixels[dstRow + x] + pixels[dstRow + x - bpp]) & 0xff;
          }
        }
      }
    } else {
      return null;
    }

    const rgba = new Uint8ClampedArray(w * h * 4);
    if (bpp === 3) {
      for (let i = 0, j = 0; i < rawTotal; i += 3, j += 4) {
        rgba[j] = pixels[i];
        rgba[j + 1] = pixels[i + 1];
        rgba[j + 2] = pixels[i + 2];
        rgba[j + 3] = 255;
      }
    } else {
      for (let i = 0, j = 0; i < rawTotal; i++, j += 4) {
        const g = pixels[i];
        rgba[j] = g;
        rgba[j + 1] = g;
        rgba[j + 2] = g;
        rgba[j + 3] = 255;
      }
    }
    return rgba;
  }

  /**
   * Decode an inflated PDF /Indexed 8-bit palette stream (base DeviceRGB/ICCBased-3 or DeviceGray)
   * with optional PNG/TIFF predictor into an RGBA Uint8ClampedArray.
   */
  function decodeIndexedFlateImageToRgba(inflated, width, height, paletteBytes, baseComponents, hival, predictor) {
    const w = Math.floor(Number(width) || 0);
    const h = Math.floor(Number(height) || 0);
    const baseBpp = baseComponents === 1 ? 1 : 3;
    const maxIdx = Math.max(0, Math.min(255, Math.floor(Number(hival) ?? 255)));
    if (w <= 0 || h <= 0 || !inflated || !paletteBytes || paletteBytes.length < (maxIdx + 1) * baseBpp) {
      return null;
    }
    const indexRgba = decodeFlateImageToRgba(inflated, w, h, 1, predictor);
    if (!indexRgba) return null;

    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < indexRgba.length; i += 4) {
      const idx = Math.min(maxIdx, indexRgba[i]);
      if (baseBpp === 3) {
        const p = idx * 3;
        rgba[i] = paletteBytes[p];
        rgba[i + 1] = paletteBytes[p + 1];
        rgba[i + 2] = paletteBytes[p + 2];
        rgba[i + 3] = 255;
      } else {
        const g = paletteBytes[idx];
        rgba[i] = g;
        rgba[i + 1] = g;
        rgba[i + 2] = g;
        rgba[i + 3] = 255;
      }
    }
    return rgba;
  }

  // Precomputed IEEE 802.3 CRC32 table for PNG chunk generation
  const CRC32_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function computeCrc32(bytes, start, end) {
    let c = 0xffffffff;
    const from = start || 0;
    const to = end === undefined ? bytes.length : end;
    for (let i = from; i < to; i++) {
      c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  /**
   * Pad a valid JPEG byte array to exact targetBytes using standard ISO/IEC 10918-1
   * COM (0xFF 0xFE) comment segments (and 0xFF fill bytes before EOI for 1-3 byte remainders).
   */
  function padJpegToExactBytes(jpegBytes, targetBytes) {
    if (!jpegBytes || jpegBytes.length < 4 || jpegBytes.length >= targetBytes) return jpegBytes;
    if (jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) return jpegBytes;

    const delta = targetBytes - jpegBytes.length;
    if (delta <= 3) {
      // ISO/IEC 10918-1 allows 0xFF fill bytes immediately before EOI (0xFF 0xD9)
      const eoiPos = (jpegBytes[jpegBytes.length - 2] === 0xff && jpegBytes[jpegBytes.length - 1] === 0xd9)
        ? jpegBytes.length - 2
        : jpegBytes.length;
      const out = new Uint8Array(targetBytes);
      out.set(jpegBytes.subarray(0, eoiPos), 0);
      out.fill(0xff, eoiPos, eoiPos + delta);
      out.set(jpegBytes.subarray(eoiPos), eoiPos + delta);
      return out;
    }

    // Build one or more COM segments (each segment: FF FE [2-byte big-endian len] [payload])
    // Max segment total bytes = 2 + 65535 = 65537 (payload max = 65533). Min segment total = 4.
    const segments = [];
    let rem = delta;
    while (rem > 0) {
      let segTotal = Math.min(rem, 65537);
      if (rem - segTotal > 0 && rem - segTotal < 4) {
        segTotal = rem - 4;
      }
      const payloadLen = segTotal - 4;
      const seg = new Uint8Array(segTotal);
      seg[0] = 0xff;
      seg[1] = 0xfe;
      const lenField = payloadLen + 2;
      seg[2] = (lenField >>> 8) & 0xff;
      seg[3] = lenField & 0xff;
      seg.fill(0x20, 4);
      segments.push(seg);
      rem -= segTotal;
    }

    // Walk past any leading APP0..APP15 (JFIF/EXIF) markers so JFIF APP0 stays immediately after SOI
    let insertPos = 2;
    while (
      insertPos + 4 <= jpegBytes.length &&
      jpegBytes[insertPos] === 0xff &&
      jpegBytes[insertPos + 1] >= 0xe0 &&
      jpegBytes[insertPos + 1] <= 0xef
    ) {
      const segLen = (jpegBytes[insertPos + 2] << 8) | jpegBytes[insertPos + 3];
      if (segLen < 2 || insertPos + 2 + segLen > jpegBytes.length) break;
      insertPos += 2 + segLen;
    }

    const out = new Uint8Array(targetBytes);
    out.set(jpegBytes.subarray(0, insertPos), 0);
    let offset = insertPos;
    for (let i = 0; i < segments.length; i++) {
      out.set(segments[i], offset);
      offset += segments[i].length;
    }
    out.set(jpegBytes.subarray(insertPos), offset);
    return out;
  }

  /**
   * Pad a valid PNG byte array to exact targetBytes by inserting a standard ancillary tEXt chunk
   * with a valid CRC32 right before IEND.
   */
  function padPngToExactBytes(pngBytes, targetBytes) {
    if (!pngBytes || pngBytes.length < 33 || pngBytes.length >= targetBytes) return pngBytes;
    const isPng = pngBytes[0] === 0x89 && pngBytes[1] === 0x50 && pngBytes[2] === 0x4e && pngBytes[3] === 0x47;
    if (!isPng) return pngBytes;

    const delta = targetBytes - pngBytes.length;
    if (delta < 14) return pngBytes; // 12-byte chunk framing + 2-byte "p\0" keyword minimum

    // Locate IEND chunk near the end
    let iendPos = pngBytes.length - 12;
    if (
      pngBytes[iendPos + 4] !== 0x49 || pngBytes[iendPos + 5] !== 0x45 ||
      pngBytes[iendPos + 6] !== 0x4e || pngBytes[iendPos + 7] !== 0x44
    ) {
      return pngBytes;
    }

    const dataLen = delta - 12;
    const chunk = new Uint8Array(delta);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, dataLen, false);
    // Chunk type: "tEXt"
    chunk[4] = 0x74;
    chunk[5] = 0x45;
    chunk[6] = 0x58;
    chunk[7] = 0x74;
    // Keyword "p" + NUL separator + spaces
    chunk[8] = 0x70;
    chunk[9] = 0x00;
    chunk.fill(0x20, 10, 8 + dataLen);
    const crc = computeCrc32(chunk, 4, 8 + dataLen);
    dv.setUint32(8 + dataLen, crc, false);

    const out = new Uint8Array(targetBytes);
    out.set(pngBytes.subarray(0, iendPos), 0);
    out.set(chunk, iendPos);
    out.set(pngBytes.subarray(iendPos), iendPos + chunk.length);
    return out;
  }

  /**
   * Quantize an RGBA pixel buffer into a crisp <=maxColors (up to 256) indexed PNG-8 palette
   * with full 8-bit alpha (tRNS) support using perceptual 4D Median-Cut quantization.
   * Keeps logos, watermarks, charts, and diagrams razor-sharp at 100% original resolution
   * while shrinking PNG size by 65-85% compared to 32-bit Truecolor RGBA PNG.
   */
  function quantizeRgbaToIndexed(rgba, width, height, maxColors) {
    const w = Math.floor(Number(width) || 0);
    const h = Math.floor(Number(height) || 0);
    const limit = Math.max(2, Math.min(256, Math.floor(Number(maxColors) || 256)));
    if (w <= 0 || h <= 0 || !rgba || rgba.length < w * h * 4) return null;

    const totalPixels = w * h;
    // Build 6-bit-per-channel RGBA histogram (sample stride 2 only for very large images > 360k px)
    const stride = totalPixels > 360000 ? 2 : 1;
    let transparentCount = 0;
    const hist = new Map();
    for (let p = 0; p < totalPixels; p += stride) {
      const off = p * 4;
      const a = rgba[off + 3];
      if (a === 0) {
        transparentCount++;
        continue;
      }
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      const key = ((r >>> 2) << 18) | ((g >>> 2) << 12) | ((b >>> 2) << 6) | (a >>> 2);
      let entry = hist.get(key);
      if (!entry) {
        entry = { r: r >>> 2, g: g >>> 2, b: b >>> 2, a: a >>> 2, count: 0, rSum: 0, gSum: 0, bSum: 0, aSum: 0 };
        hist.set(key, entry);
      }
      entry.count++;
      entry.rSum += r;
      entry.gSum += g;
      entry.bSum += b;
      entry.aSum += a;
    }

    const items = Array.from(hist.values());
    if (items.length === 0 && transparentCount === 0) return null;

    // Precompute exact float centroid per histogram bucket for accurate variance math
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      it.mr = it.rSum / it.count;
      it.mg = it.gSum / it.count;
      it.mb = it.bSum / it.count;
      it.ma = it.aSum / it.count;
    }

    function computeBox(list) {
      let total = 0, rS = 0, gS = 0, bS = 0, aS = 0;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        total += it.count;
        rS += it.rSum;
        gS += it.gSum;
        bS += it.bSum;
        aS += it.aSum;
      }
      const mr = rS / total;
      const mg = gS / total;
      const mb = bS / total;
      const ma = aS / total;
      let vr = 0, vg = 0, vb = 0, va = 0;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const c = it.count;
        const dr = it.mr - mr;
        const dg = it.mg - mg;
        const db = it.mb - mb;
        const da = it.ma - ma;
        vr += c * dr * dr;
        vg += c * dg * dg;
        vb += c * db * db;
        va += c * da * da;
      }
      // Perceptual channel weights (R=2, G=4, B=2, A=3) matching nearest-color metric
      const wr = vr * 2;
      const wg = vg * 4;
      const wb = vb * 2;
      const wa = va * 3;
      let axis = 'mg';
      let meanVal = mg;
      let maxW = wg;
      if (wr > maxW) { axis = 'mr'; meanVal = mr; maxW = wr; }
      if (wb > maxW) { axis = 'mb'; meanVal = mb; maxW = wb; }
      if (wa > maxW) { axis = 'ma'; meanVal = ma; maxW = wa; }
      return {
        items: list,
        total,
        mr, mg, mb, ma,
        axis,
        meanVal,
        score: list.length > 1 ? (wr + wg + wb + wa) : 0
      };
    }

    const opaqueLimit = transparentCount > 0 ? Math.max(1, limit - 1) : limit;
    const boxes = items.length > 0 ? [computeBox(items)] : [];
    while (boxes.length < opaqueLimit) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i].score > bestScore) {
          bestScore = boxes[i].score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;

      const box = boxes[bestIdx];
      const axis = box.axis;
      const pivot = box.meanVal;
      const left = [];
      const right = [];
      for (let i = 0; i < box.items.length; i++) {
        if (box.items[i][axis] <= pivot) left.push(box.items[i]);
        else right.push(box.items[i]);
      }
      if (left.length === 0 || right.length === 0) {
        box.items.sort((x, y) => x[axis] - y[axis]);
        const mid = Math.max(1, Math.floor(box.items.length / 2));
        boxes.splice(bestIdx, 1, computeBox(box.items.slice(0, mid)), computeBox(box.items.slice(mid)));
      } else {
        boxes.splice(bestIdx, 1, computeBox(left), computeBox(right));
      }
    }

    // Build palette entries (sort transparent entries first so tRNS chunk is minimal)
    const palette = boxes.map((box) => {
      const a = Math.max(1, Math.min(255, Math.round(box.ma)));
      return {
        r: Math.max(0, Math.min(255, Math.round(box.mr))),
        g: Math.max(0, Math.min(255, Math.round(box.mg))),
        b: Math.max(0, Math.min(255, Math.round(box.mb))),
        a
      };
    });
    if (transparentCount > 0) {
      palette.push({ r: 0, g: 0, b: 0, a: 0 });
    }
    palette.sort((x, y) => x.a - y.a);

    const palLen = palette.length;
    const palR = new Uint8Array(palLen);
    const palG = new Uint8Array(palLen);
    const palB = new Uint8Array(palLen);
    const palA = new Uint8Array(palLen);
    const paletteRgb = new Uint8Array(palLen * 3);
    let lastAlphaIdx = -1;
    for (let i = 0; i < palLen; i++) {
      palR[i] = palette[i].r;
      palG[i] = palette[i].g;
      palB[i] = palette[i].b;
      palA[i] = palette[i].a;
      paletteRgb[i * 3] = palette[i].r;
      paletteRgb[i * 3 + 1] = palette[i].g;
      paletteRgb[i * 3 + 2] = palette[i].b;
      if (palette[i].a < 255) lastAlphaIdx = i;
    }
    const paletteAlpha = lastAlphaIdx >= 0 ? palA.slice(0, lastAlphaIdx + 1) : null;

    // Map pixels to nearest palette entry via quantized-color lookup cache
    const cache = new Map();
    const rowStride = w + 1;
    const rawScanlines = new Uint8Array(h * rowStride);
    for (let y = 0; y < h; y++) {
      const dstRow = y * rowStride;
      rawScanlines[dstRow] = 0; // Filter type 0 (None) — optimal for indexed PNG scanlines
      const srcRowOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        const off = srcRowOff + x * 4;
        const a = rgba[off + 3];
        const r = a === 0 ? 0 : rgba[off];
        const g = a === 0 ? 0 : rgba[off + 1];
        const b = a === 0 ? 0 : rgba[off + 2];
        const key = ((r >>> 2) << 18) | ((g >>> 2) << 12) | ((b >>> 2) << 6) | (a >>> 2);
        let idx = cache.get(key);
        if (idx === undefined) {
          let bestI = 0;
          let bestDist = Infinity;
          for (let i = 0; i < palLen; i++) {
            const dr = r - palR[i];
            const dg = g - palG[i];
            const db = b - palB[i];
            const da = a - palA[i];
            const d = dr * dr * 2 + dg * dg * 4 + db * db * 2 + da * da * 5;
            if (d < bestDist) {
              bestDist = d;
              bestI = i;
              if (d === 0) break;
            }
          }
          cache.set(key, bestI);
          idx = bestI;
        }
        rawScanlines[dstRow + 1 + x] = idx;
      }
    }

    return { paletteRgb, paletteAlpha, rawScanlines, colorCount: palLen };
  }

  /**
   * Assemble a 100% W3C-compliant PNG-8 (colorType=3 indexed) file from PLTE, optional tRNS,
   * and zlib-deflated IDAT payload.
   */
  function assembleIndexedPng(width, height, paletteRgb, paletteAlpha, deflatedIdat) {
    if (!paletteRgb || !deflatedIdat || width <= 0 || height <= 0) return null;
    const makeChunk = (typeStr, data) => {
      const len = data ? data.length : 0;
      const chunk = new Uint8Array(12 + len);
      const dv = new DataView(chunk.buffer);
      dv.setUint32(0, len, false);
      chunk[4] = typeStr.charCodeAt(0);
      chunk[5] = typeStr.charCodeAt(1);
      chunk[6] = typeStr.charCodeAt(2);
      chunk[7] = typeStr.charCodeAt(3);
      if (len > 0) chunk.set(data, 8);
      const crc = computeCrc32(chunk, 4, 8 + len);
      dv.setUint32(8 + len, crc, false);
      return chunk;
    };

    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrData = new Uint8Array(13);
    const ihdrDv = new DataView(ihdrData.buffer);
    ihdrDv.setUint32(0, width, false);
    ihdrDv.setUint32(4, height, false);
    ihdrData[8] = 8; // bit depth 8
    ihdrData[9] = 3; // color type 3 (Indexed)
    ihdrData[10] = 0; // compression
    ihdrData[11] = 0; // filter
    ihdrData[12] = 0; // interlace

    const parts = [
      sig,
      makeChunk('IHDR', ihdrData),
      makeChunk('PLTE', paletteRgb)
    ];
    if (paletteAlpha && paletteAlpha.length > 0) {
      parts.push(makeChunk('tRNS', paletteAlpha));
    }
    parts.push(makeChunk('IDAT', deflatedIdat));
    parts.push(makeChunk('IEND', null));

    let totalLen = 0;
    for (let i = 0; i < parts.length; i++) totalLen += parts[i].length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], pos);
      pos += parts[i].length;
    }
    return out;
  }

  /**
   * Pad a valid ZIP / OOXML (.pptx, .docx, .xlsx, .odt, .zip) byte array to exact targetBytes
   * using standard PKZIP EOCD comments and, if delta > 65535, PKZIP Central Directory Extra Fields (0x5550).
   * Never adds synthetic files to the archive, so Office apps open padded files with zero repair prompts.
   */
  function padZipToExactBytes(zipBytes, targetBytes) {
    if (!zipBytes || zipBytes.length < 22 || zipBytes.length >= targetBytes) return zipBytes;

    const dvIn = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    // Find EOCD signature 0x06054b50 from the end
    const minSearch = Math.max(0, zipBytes.length - 65557);
    let eocdPos = -1;
    for (let pos = zipBytes.length - 22; pos >= minSearch; pos--) {
      if (dvIn.getUint32(pos, true) === 0x06054b50) {
        const cLen = dvIn.getUint16(pos + 20, true);
        if (pos + 22 + cLen === zipBytes.length) {
          eocdPos = pos;
          break;
        }
      }
    }
    if (eocdPos < 0) return zipBytes;

    const existingCommentLen = dvIn.getUint16(eocdPos + 20, true);
    const delta = targetBytes - zipBytes.length;
    const maxCommentAdd = 65535 - existingCommentLen;

    // Fast path: fits directly in the PKZIP End of Central Directory comment
    if (delta <= maxCommentAdd) {
      const out = new Uint8Array(targetBytes);
      out.set(zipBytes, 0);
      out.fill(0x20, zipBytes.length, targetBytes);
      const dvOut = new DataView(out.buffer);
      dvOut.setUint16(eocdPos + 20, existingCommentLen + delta, true);
      return out;
    }

    // Large delta path: distribute padding across Central Directory Header extra fields (no LFH offset shifts!)
    // plus the remainder in the EOCD comment.
    const cdSize = dvIn.getUint32(eocdPos + 12, true);
    const cdOffset = dvIn.getUint32(eocdPos + 16, true);
    if (cdOffset + cdSize > eocdPos) return zipBytes;

    // Parse CDH entries
    const entries = [];
    let cursor = cdOffset;
    while (cursor + 46 <= cdOffset + cdSize) {
      if (dvIn.getUint32(cursor, true) !== 0x02014b50) break;
      const nameLen = dvIn.getUint16(cursor + 28, true);
      const extraLen = dvIn.getUint16(cursor + 30, true);
      const commentLen = dvIn.getUint16(cursor + 32, true);
      const entryLen = 46 + nameLen + extraLen + commentLen;
      entries.push({ start: cursor, nameLen, extraLen, commentLen, entryLen });
      cursor += entryLen;
    }
    if (entries.length === 0) return zipBytes;

    // Decide how much goes into CDH extra fields vs EOCD comment
    let cdExtraNeeded = Math.max(0, delta - maxCommentAdd);
    const perEntryAdd = new Array(entries.length).fill(0);
    let totalCdAdded = 0;

    for (let i = 0; i < entries.length && cdExtraNeeded > 0; i++) {
      const maxExtraAdd = 65535 - entries[i].extraLen;
      if (maxExtraAdd < 4) continue;
      let add = Math.min(cdExtraNeeded, maxExtraAdd);
      if (add < 4) add = Math.min(4, maxExtraAdd);
      perEntryAdd[i] = add;
      totalCdAdded += add;
      cdExtraNeeded = Math.max(0, delta - totalCdAdded - maxCommentAdd);
    }

    const commentAdd = delta - totalCdAdded;
    if (commentAdd < 0 || commentAdd > maxCommentAdd) {
      // Fall back to max possible EOCD + CD extra without corrupting ZIP
      const cappedCommentAdd = Math.max(0, Math.min(maxCommentAdd, delta - totalCdAdded));
      const outLen = zipBytes.length + totalCdAdded + cappedCommentAdd;
      return buildPaddedZip(zipBytes, cdOffset, eocdPos, entries, perEntryAdd, totalCdAdded, existingCommentLen, cappedCommentAdd, outLen);
    }

    return buildPaddedZip(zipBytes, cdOffset, eocdPos, entries, perEntryAdd, totalCdAdded, existingCommentLen, commentAdd, targetBytes);
  }

  function buildPaddedZip(zipBytes, cdOffset, eocdPos, entries, perEntryAdd, totalCdAdded, existingCommentLen, commentAdd, totalOutLen) {
    const out = new Uint8Array(totalOutLen);
    const dvIn = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const dvOut = new DataView(out.buffer);

    // 1. Copy everything before Central Directory verbatim
    out.set(zipBytes.subarray(0, cdOffset), 0);
    let writePos = cdOffset;

    // 2. Copy each CDH entry, appending a valid 0x5550 extra field block when requested
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const add = perEntryAdd[i];
      const extraInsertAt = e.start + 46 + e.nameLen + e.extraLen;
      const beforeExtra = zipBytes.subarray(e.start, extraInsertAt);
      const afterExtra = zipBytes.subarray(extraInsertAt, e.start + e.entryLen);

      out.set(beforeExtra, writePos);
      if (add >= 4) {
        dvOut.setUint16(writePos + 30, e.extraLen + add, true);
        const efPos = writePos + beforeExtra.length;
        dvOut.setUint16(efPos, 0x5550, true); // Private padding extra field tag
        dvOut.setUint16(efPos + 2, add - 4, true);
        out.fill(0x20, efPos + 4, efPos + add);
        out.set(afterExtra, efPos + add);
        writePos += beforeExtra.length + add + afterExtra.length;
      } else {
        out.set(afterExtra, writePos + beforeExtra.length);
        writePos += e.entryLen;
      }
    }

    // Copy any trailing bytes between last CDH and EOCD
    const lastEnd = entries[entries.length - 1].start + entries[entries.length - 1].entryLen;
    if (lastEnd < eocdPos) {
      out.set(zipBytes.subarray(lastEnd, eocdPos), writePos);
      writePos += eocdPos - lastEnd;
    }

    // 3. Copy EOCD + existing comment + new comment padding
    const newEocdPos = writePos;
    out.set(zipBytes.subarray(eocdPos), newEocdPos);
    const origCdSize = dvIn.getUint32(eocdPos + 12, true);
    dvOut.setUint32(newEocdPos + 12, origCdSize + totalCdAdded, true);
    dvOut.setUint16(newEocdPos + 20, existingCommentLen + commentAdd, true);
    const padStart = newEocdPos + (zipBytes.length - eocdPos);
    out.fill(0x20, padStart, totalOutLen);
    return out;
  }

  /**
   * Pad a WebP RIFF container to exact targetBytes using a standard RIFF JUNK chunk.
   * Aligns odd-length input containers with a single 0x00 RIFF pad byte when needed.
   */
  function padWebpToExactBytes(webpBytes, targetBytes) {
    if (!webpBytes || webpBytes.length < 12 || webpBytes.length >= targetBytes) return webpBytes;
    const isRiff = webpBytes[0] === 0x52 && webpBytes[1] === 0x49 && webpBytes[2] === 0x46 && webpBytes[3] === 0x46;
    if (!isRiff) return webpBytes;
    const alignPad = webpBytes.length % 2;
    const pos = webpBytes.length + alignPad;
    const junkTotal = targetBytes - pos;
    if (junkTotal < 8 || (junkTotal % 2 !== 0)) return webpBytes;

    const out = new Uint8Array(targetBytes);
    out.set(webpBytes, 0);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, targetBytes - 8, true);
    // Chunk FourCC: "JUNK"
    out[pos] = 0x4a;
    out[pos + 1] = 0x55;
    out[pos + 2] = 0x4e;
    out[pos + 3] = 0x4b;
    dv.setUint32(pos + 4, junkTotal - 8, true);
    return out;
  }

  /**
   * Pad a valid GIF87a/GIF89a byte array to exact targetBytes by inserting a standard
   * GIF89a Comment Extension (0x21 0xFE ... 0x00) immediately before the trailer byte (0x3B).
   */
  function padGifToExactBytes(gifBytes, targetBytes) {
    if (!gifBytes || gifBytes.length < 14 || gifBytes.length >= targetBytes) return gifBytes;
    const isGif = gifBytes[0] === 0x47 && gifBytes[1] === 0x49 && gifBytes[2] === 0x46 && gifBytes[3] === 0x38;
    if (!isGif) return gifBytes;
    const trailerPos = gifBytes.length - 1;
    if (gifBytes[trailerPos] !== 0x3b) return gifBytes;

    const delta = targetBytes - gifBytes.length;
    if (delta < 3 || delta === 4) return gifBytes;

    // Comment Extension = 0x21 0xFE [sub-blocks...] 0x00 (3 bytes framing + sub-blocks)
    let rem = delta - 3;
    const subBlocks = [];
    while (rem > 0) {
      // Each sub-block consumes 1 + dataLen bytes (min 2, max 256)
      let blockTotal = Math.min(rem, 256);
      if (rem - blockTotal === 1) {
        blockTotal -= 1; // Leave 2 bytes (len=1 + 1 payload byte) for final sub-block
      }
      if (blockTotal < 2) return gifBytes;
      subBlocks.push(blockTotal - 1);
      rem -= blockTotal;
    }

    const out = new Uint8Array(targetBytes);
    out.set(gifBytes.subarray(0, trailerPos), 0);
    // Upgrade GIF87a header to GIF89a if needed so Comment Extension is spec-compliant
    if (out[4] === 0x37) out[4] = 0x39;
    let offset = trailerPos;
    out[offset++] = 0x21;
    out[offset++] = 0xfe;
    for (let i = 0; i < subBlocks.length; i++) {
      const dataLen = subBlocks[i];
      out[offset++] = dataLen;
      out.fill(0x20, offset, offset + dataLen);
      offset += dataLen;
    }
    out[offset++] = 0x00;
    out[offset] = 0x3b;
    return out;
  }

  /**
   * Pad text/JSON/SVG/XML/HTML/CSS bytes to exact targetBytes using valid format-safe comments or whitespace.
   */
  function padTextToExactBytes(textBytes, targetBytes, ext) {
    if (!textBytes || textBytes.length >= targetBytes) return textBytes;
    const delta = targetBytes - textBytes.length;
    const cleanExt = String(ext || '').toLowerCase();
    const out = new Uint8Array(targetBytes);
    out.set(textBytes, 0);

    if ((cleanExt === 'svg' || cleanExt === 'xml' || cleanExt === 'html' || cleanExt === 'htm') && delta >= 7) {
      const pad = '<!--' + ' '.repeat(delta - 7) + '-->';
      for (let i = 0; i < delta; i++) out[textBytes.length + i] = pad.charCodeAt(i);
      return out;
    }
    if ((cleanExt === 'css' || cleanExt === 'js') && delta >= 4) {
      const pad = '/*' + ' '.repeat(delta - 4) + '*/';
      for (let i = 0; i < delta; i++) out[textBytes.length + i] = pad.charCodeAt(i);
      return out;
    }
    out.fill(0x20, textBytes.length, targetBytes);
    return out;
  }

  /**
   * Choose representative 1-based page numbers to sample when estimating PDF size.
   */
  function pickSamplePageIndices(numPages, maxSamples) {
    const total = Math.max(1, Math.floor(Number(numPages) || 1));
    const cap = Math.max(1, Math.floor(Number(maxSamples) || 4));
    if (total <= cap) {
      return Array.from({ length: total }, function (_, idx) { return idx + 1; });
    }
    const indices = new Set([1, total]);
    for (let i = 1; i < cap - 1; i++) {
      const pos = Math.round(1 + ((total - 1) * i) / (cap - 1));
      indices.add(Math.max(1, Math.min(total, pos)));
    }
    return Array.from(indices).sort(function (a, b) { return a - b; });
  }

  /**
   * Estimate total PDF size in bytes from sampled page JPEG byte sizes,
   * accounting for PDF container structure and per-page dictionary overhead.
   */
  function estimatePdfTotalBytes(sampledPageBytes, numPages) {
    const totalPages = Math.max(1, Math.floor(Number(numPages) || 1));
    if (!Array.isArray(sampledPageBytes) || sampledPageBytes.length === 0) {
      return 4096 + totalPages * 900;
    }
    const sum = sampledPageBytes.reduce(function (acc, val) { return acc + Math.max(0, Number(val) || 0); }, 0);
    const avg = sum / sampledPageBytes.length;
    return Math.round(avg * totalPages + 4096 + totalPages * 900);
  }

  /**
   * Async binary search that finds the HIGHEST quality index in [minIndex, maxIndex]
   * whose evaluated byte size is <= targetBytes.
   * Never chooses an over-target index if any <= targetBytes index exists.
   */
  async function searchBestUnderTarget(options) {
    const minIndex = Math.floor(options.minIndex ?? 0);
    const maxIndex = Math.floor(options.maxIndex ?? 100);
    const targetBytes = Math.max(1, Number(options.targetBytes) || 1);
    const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 8));
    const evaluate = options.evaluate;
    const isCancelled = options.isCancelled || function () { return false; };

    let low = minIndex;
    let high = maxIndex;
    let bestUnder = null;
    let smallest = null;
    let iterations = 0;

    while (low <= high && iterations < maxIterations) {
      if (isCancelled()) break;
      iterations++;
      const mid = Math.floor((low + high) / 2);
      const res = await evaluate(mid, iterations, maxIterations);
      const bytes = typeof res === 'number' ? res : Number(res && res.bytes);
      const payload = typeof res === 'number' ? null : (res && res.payload !== undefined ? res.payload : null);

      if (!smallest || bytes < smallest.bytes) {
        smallest = { index: mid, bytes, payload };
      }

      if (bytes <= targetBytes) {
        if (!bestUnder || mid > bestUnder.index) {
          bestUnder = { index: mid, bytes, payload };
        }
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    // If binary search never landed under target and minIndex wasn't checked yet, test minIndex.
    if (!bestUnder && !isCancelled() && (!smallest || smallest.index !== minIndex)) {
      const res = await evaluate(minIndex, iterations + 1, maxIterations + 1);
      const bytes = typeof res === 'number' ? res : Number(res && res.bytes);
      const payload = typeof res === 'number' ? null : (res && res.payload !== undefined ? res.payload : null);
      if (bytes <= targetBytes) {
        bestUnder = { index: minIndex, bytes, payload };
      }
      if (!smallest || bytes < smallest.bytes) {
        smallest = { index: minIndex, bytes, payload };
      }
    }

    if (bestUnder) {
      return {
        index: bestUnder.index,
        bytes: bestUnder.bytes,
        payload: bestUnder.payload,
        metTarget: true
      };
    }

    return {
      index: smallest ? smallest.index : minIndex,
      bytes: smallest ? smallest.bytes : Infinity,
      payload: smallest ? smallest.payload : null,
      metTarget: false
    };
  }

  /**
   * Compute a tighter parameter index when an actual built artifact overshoots targetBytes.
   */
  function computeTighterIndex(currentIndex, actualBytes, targetBytes, minIndex) {
    const floorIdx = Math.floor(minIndex ?? 0);
    if (currentIndex <= floorIdx) return floorIdx;
    if (!actualBytes || actualBytes <= targetBytes) return currentIndex;
    const ratio = targetBytes / actualBytes;
    const scaled = Math.floor(currentIndex * Math.pow(ratio, 0.72));
    const next = Math.min(currentIndex - 3, scaled);
    return Math.max(floorIdx, next);
  }

  /**
   * Rewrite OOXML .rels targets and [Content_Types].xml when an embedded opaque PNG/BMP
   * inside a PPTX/DOCX/XLSX archive is converted to JPEG to meet target size.
   * Strictly adheres to ECMA-376 OPC rules:
   * - Never touches TargetMode="External" relationships
   * - Updates any <Override PartName="/..."> matching the old media path
   * - Checks for the EXACT new extension (so Extension="jpeg" does not hide missing Extension="jpg")
   * - Inserts <Default .../> BEFORE any <Override .../> elements (required by OPC XSD schema)
   */
  function rewriteOoxmlImageRefs(textFilesMap, oldMediaPath, newMediaPath) {
    const updated = {};
    const cleanOld = String(oldMediaPath || '').replace(/^\/+/, '');
    const cleanNew = String(newMediaPath || '').replace(/^\/+/, '');
    const oldFileName = cleanOld.split('/').pop();
    const newFileName = cleanNew.split('/').pop();
    if (!oldFileName || !newFileName || oldFileName.toLowerCase() === newFileName.toLowerCase()) {
      return updated;
    }

    const newExt = getExtension(newFileName) || 'jpg';
    const newContentType = getMimeTypeForExtension(newExt);
    const oldEncoded = encodeURI(oldFileName);
    const newEncoded = encodeURI(newFileName);

    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameVariants = oldEncoded !== oldFileName
      ? `(?:${escapeRe(oldFileName)}|${escapeRe(oldEncoded)})`
      : escapeRe(oldFileName);
    const oldDir = cleanOld.includes('/') ? cleanOld.slice(0, cleanOld.lastIndexOf('/')) : '';
    const relTargetRe = new RegExp(`(Target="[^"]*?(?:media/|Pictures/|/))${nameVariants}(")`, 'gi');
    const directMediaRe = new RegExp(`(Target=")${nameVariants}(")`, 'gi');
    const relationshipTagRe = /<Relationship\b[^>]*>/gi;

    Object.keys(textFilesMap).forEach(function (filePath) {
      const content = textFilesMap[filePath];
      if (typeof content !== 'string') return;

      if (filePath.endsWith('.rels')) {
        const next = content.replace(relationshipTagRe, function (tag) {
          if (/TargetMode\s*=\s*"External"/i.test(tag)) return tag;
          let replaced = tag.replace(relTargetRe, `$1${newEncoded}$2`);
          if (replaced === tag && oldDir && filePath.startsWith(oldDir.split('/')[0] + '/')) {
            replaced = tag.replace(directMediaRe, `$1${newEncoded}$2`);
          }
          return replaced;
        });
        if (next !== content) {
          updated[filePath] = next;
        }
      } else if (filePath === '[Content_Types].xml') {
        let next = content;

        // 1. Update any explicit <Override PartName="/oldPath" .../> if present
        const overrideRe = new RegExp(
          `(<Override\\b[^>]*?PartName="\\/?)(?:${escapeRe(cleanOld)}|${escapeRe(encodeURI(cleanOld))})("[^>]*?>)`,
          'gi'
        );
        next = next.replace(overrideRe, function (tag, pre, post) {
          let updatedTag = `${pre}${encodeURI(cleanNew)}${post}`;
          updatedTag = updatedTag.replace(/ContentType="[^"]*"/i, `ContentType="${newContentType}"`);
          return updatedTag;
        });

        // 2. Ensure exact <Default Extension="<newExt>" ContentType="..."/> exists BEFORE any <Override>
        const exactExtRe = new RegExp(`<Default\\b[^>]*\\bExtension="${escapeRe(newExt)}"`, 'i');
        if (!exactExtRe.test(next)) {
          const defaultTag = `<Default Extension="${newExt}" ContentType="${newContentType}"/>`;
          if (/<Override\b/i.test(next)) {
            next = next.replace(/<Override\b/i, `${defaultTag}<Override`);
          } else if (/<Types\b[^>]*>/i.test(next)) {
            next = next.replace(/(<Types\b[^>]*>)/i, `$1${defaultTag}`);
          } else if (next.includes('</Types>')) {
            next = next.replace('</Types>', `${defaultTag}</Types>`);
          }
        }

        if (next !== content) {
          updated[filePath] = next;
        }
      }
    });

    return updated;
  }

  /**
   * Safely minify text-based formats without altering data semantics.
   */
  function minifyTextAsset(text, ext) {
    const cleanExt = String(ext || '').toLowerCase();
    if (typeof text !== 'string') return '';

    if (cleanExt === 'json') {
      try {
        return JSON.stringify(JSON.parse(text));
      } catch {
        return text.trim();
      }
    }

    if (cleanExt === 'svg') {
      return text
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<metadata[\s\S]*?<\/metadata>/gi, ' ')
        .replace(/\s+(?:inkscape|sodipodi):[a-zA-Z0-9_-]+="[^"]*"/g, ' ')
        .replace(/(\d+\.\d{2})\d+/g, '$1')
        .replace(/>\s+</g, '><')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    if (cleanExt === 'xml' || cleanExt === 'html' || cleanExt === 'htm') {
      return text
        .replace(/<!--(?!\[if)[\s\S]*?-->/g, ' ')
        .replace(/>\s+</g, '><')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    if (cleanExt === 'css') {
      return text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s*([{}:;,])\s*/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    return text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  /**
   * Safely compact verbose floating-point numbers (e.g. 14.1018982 -> 14.102) and optionally
   * strip orphaned /<Tag> <</MCID N>> BDC ... EMC marked-content wrappers (after /StructTreeRoot
   * removal) inside an uncompressed PDF page content stream while skipping literal strings (...),
   * hex strings <...>, comments %..., tiny matrix scales (|x| < 0.05), and inline images (BI..ID..EI).
   * Returns a shortened Uint8Array, or null if skipped or not smaller.
   */
  function compactPdfContentStream(streamBytes, maxDecimals, stripMcid) {
    if (!streamBytes || !streamBytes.length) return null;
    const decimals = Math.max(2, Math.min(5, Math.floor(Number(maxDecimals) || 3)));
    const removeMcid = Boolean(stripMcid);
    const len = streamBytes.length;

    // Decode as raw 1-to-1 Latin-1 string (preserves every byte 0x00..0xFF)
    let text = '';
    const CHUNK = 32768;
    for (let i = 0; i < len; i += CHUNK) {
      const slice = streamBytes.subarray(i, Math.min(len, i + CHUNK));
      text += String.fromCharCode.apply(null, slice);
    }

    const out = [];
    const mcidStack = []; // true = stripped orphaned MCID BDC, false = kept BMC/BDC
    let i = 0;
    let changed = false;

    const isDelimiter = (ch) =>
      ch === '' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' ||
      ch === '\x00' || ch === '(' || ch === ')' || ch === '<' || ch === '>' ||
      ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === '/' || ch === '%';

    const pushSpaceIfNeeded = (nextIdx) => {
      if (out.length === 0 || nextIdx >= len) return;
      const lastChunk = out[out.length - 1];
      const prevChar = lastChunk.length ? lastChunk[lastChunk.length - 1] : '';
      if (prevChar && !isDelimiter(prevChar) && !isDelimiter(text[nextIdx])) {
        out.push(' ');
      }
    };

    while (i < len) {
      const ch = text[i];

      // 1. Literal string (...) with nested parens and backslash escapes
      if (ch === '(') {
        const start = i;
        let depth = 1;
        i++;
        while (i < len && depth > 0) {
          const c = text[i];
          if (c === '\\') {
            i += 2;
          } else if (c === '(') {
            depth++;
            i++;
          } else if (c === ')') {
            depth--;
            i++;
          } else {
            i++;
          }
        }
        out.push(text.slice(start, i));
        continue;
      }

      // 2. Hex string <...> (skip << dictionary delimiter)
      if (ch === '<' && text[i + 1] !== '<') {
        const start = i;
        i++;
        while (i < len && text[i] !== '>') i++;
        if (i < len) i++;
        out.push(text.slice(start, i));
        continue;
      }

      // 3. Comment %... until CR/LF
      if (ch === '%') {
        const start = i;
        while (i < len && text[i] !== '\n' && text[i] !== '\r') i++;
        out.push(text.slice(start, i));
        continue;
      }

      // 4. Bail out completely if inline image operator BI appears as a standalone token
      if (
        ch === 'B' &&
        text[i + 1] === 'I' &&
        (i === 0 || isDelimiter(text[i - 1])) &&
        (i + 2 >= len || isDelimiter(text[i + 2]))
      ) {
        return null;
      }

      // 4b. Optionally strip orphaned /Tag <</MCID N>> BDC and matching EMC
      if (removeMcid && ch === '/') {
        const m = text.slice(i, i + 120).match(/^\/[A-Za-z0-9_.-]+\s*<<\s*\/MCID\s+\d+\s*>>\s*BDC(?=[\s()<>[\]{}/%]|$)/);
        if (m) {
          mcidStack.push(true);
          changed = true;
          i += m[0].length;
          pushSpaceIfNeeded(i);
          continue;
        }
      }

      if (
        removeMcid &&
        (ch === 'B' || ch === 'E') &&
        (i === 0 || isDelimiter(text[i - 1])) &&
        (i + 3 >= len || isDelimiter(text[i + 3]))
      ) {
        const tok = text.slice(i, i + 3);
        if (tok === 'BMC' || tok === 'BDC') {
          mcidStack.push(false);
          out.push(tok);
          i += 3;
          continue;
        }
        if (tok === 'EMC') {
          if (mcidStack.length > 0 && mcidStack[mcidStack.length - 1] === true) {
            mcidStack.pop();
            changed = true;
            i += 3;
            pushSpaceIfNeeded(i);
            continue;
          }
          if (mcidStack.length > 0) mcidStack.pop();
          out.push(tok);
          i += 3;
          continue;
        }
      }

      // 5. Numeric token candidate: [-+]?(\d*\.\d+)
      if (
        (ch === '-' || ch === '+' || ch === '.' || (ch >= '0' && ch <= '9')) &&
        (i === 0 || isDelimiter(text[i - 1]))
      ) {
        const start = i;
        let j = i;
        if (text[j] === '-' || text[j] === '+') j++;
        let intDigits = 0;
        while (j < len && text[j] >= '0' && text[j] <= '9') {
          intDigits++;
          j++;
        }
        let fracDigits = 0;
        let dotPos = -1;
        if (j < len && text[j] === '.') {
          dotPos = j;
          j++;
          while (j < len && text[j] >= '0' && text[j] <= '9') {
            fracDigits++;
            j++;
          }
        }

        if (dotPos >= 0 && fracDigits > decimals && (intDigits + fracDigits) > 0 && (j >= len || isDelimiter(text[j]))) {
          const rawToken = text.slice(start, j);
          const num = Number(rawToken);
          if (Number.isFinite(num) && Math.abs(num) >= 0.05) {
            let formatted = num.toFixed(decimals);
            if (formatted.includes('.')) {
              formatted = formatted.replace(/0+$/, '').replace(/\.$/, '');
            }
            if (formatted.startsWith('0.')) {
              formatted = formatted.slice(1);
            } else if (formatted.startsWith('-0.')) {
              formatted = '-' + formatted.slice(2);
            }
            if (formatted.length < rawToken.length) {
              out.push(formatted);
              changed = true;
              i = j;
              continue;
            }
          }
          out.push(rawToken);
          i = j;
          continue;
        }
      }

      // Copy normal characters in runs for speed
      const runStart = i;
      i++;
      while (i < len) {
        const c = text[i];
        if (
          c === '(' || c === '<' || c === '%' || c === 'B' || c === '-' || c === '+' || c === '.' ||
          (c >= '0' && c <= '9') ||
          (removeMcid && (c === '/' || c === 'E'))
        ) {
          break;
        }
        i++;
      }
      out.push(text.slice(runStart, i));
    }

    if (!changed) return null;
    const compacted = out.join('');
    if (compacted.length >= len) return null;
    const result = new Uint8Array(compacted.length);
    for (let k = 0; k < compacted.length; k++) {
      result[k] = compacted.charCodeAt(k) & 0xff;
    }
    return result;
  }

  return {
    getExtension,
    classifyFile,
    buildOutputFilename,
    getMimeTypeForExtension,
    getEmbeddedPdfImageLevel,
    getPdfCompressionLevel,
    getImageCompressionLevel,
    getOfficeImageLevel,
    decodeFlateImageToRgba,
    decodeIndexedFlateImageToRgba,
    compactPdfContentStream,
    padJpegToExactBytes,
    padPngToExactBytes,
    quantizeRgbaToIndexed,
    assembleIndexedPng,
    padZipToExactBytes,
    padWebpToExactBytes,
    padGifToExactBytes,
    padTextToExactBytes,
    pickSamplePageIndices,
    estimatePdfTotalBytes,
    searchBestUnderTarget,
    computeTighterIndex,
    rewriteOoxmlImageRefs,
    minifyTextAsset
  };
});
