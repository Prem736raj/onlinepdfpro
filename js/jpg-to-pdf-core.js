/**
 * Core lossless JPEG/PNG inspection, metadata stripping, EXIF orientation parsing,
 * never-bloat payload selection, and PDF page placement math for JPG to PDF.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.JpgToPdfCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PAGE_SIZES = {
    a4: { width: 595.28, height: 841.89, label: 'A4 (297x210 mm)' },
    letter: { width: 612, height: 792, label: 'US Letter (215x279.4 mm)' },
    legal: { width: 612, height: 1008, label: 'Legal' }
  };

  const MARGIN_PRESETS = {
    none: 0,
    small: 20,
    big: 48
  };

  const MAX_KEEP_ICC_BYTES = 16 * 1024;

  function readUint16BE(bytes, offset) {
    return (bytes[offset] << 8) | bytes[offset + 1];
  }

  function readUint16LE(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }

  function readUint32BE(bytes, offset) {
    return (
      ((bytes[offset] << 24) >>> 0) +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3]
    );
  }

  function readUint32LE(bytes, offset) {
    return (
      bytes[offset] +
      (bytes[offset + 1] << 8) +
      (bytes[offset + 2] << 16) +
      ((bytes[offset + 3] << 24) >>> 0)
    );
  }

  function bytesStartsWithAscii(bytes, offset, text) {
    if (offset + text.length > bytes.length) return false;
    for (let i = 0; i < text.length; i++) {
      if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
  }

  function concatUint8Arrays(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    return out;
  }

  function detectImageFormat(bytes) {
    if (!bytes || bytes.length < 12) return 'unknown';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'jpeg';
    }
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'png';
    }
    if (
      bytesStartsWithAscii(bytes, 0, 'RIFF') &&
      bytesStartsWithAscii(bytes, 8, 'WEBP')
    ) {
      return 'webp';
    }
    return 'unknown';
  }

  /**
   * Parse TIFF EXIF orientation tag (0x0112) from an APP1 payload starting at `payloadStart`.
   * Returns 1..8 (defaults to 1 if absent or malformed).
   */
  function parseExifOrientationFromApp1(bytes, payloadStart, payloadLength) {
    if (payloadLength < 14) return 1;
    // Must start with "Exif\0\0"
    if (
      !bytesStartsWithAscii(bytes, payloadStart, 'Exif') ||
      bytes[payloadStart + 4] !== 0 ||
      bytes[payloadStart + 5] !== 0
    ) {
      return 1;
    }
    const tiffStart = payloadStart + 6;
    const end = payloadStart + payloadLength;
    if (tiffStart + 8 > end) return 1;

    const littleEndian = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
    const bigEndian = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
    if (!littleEndian && !bigEndian) return 1;

    const read16 = littleEndian ? readUint16LE : readUint16BE;
    const read32 = littleEndian ? readUint32LE : readUint32BE;

    if (read16(bytes, tiffStart + 2) !== 0x002a) return 1;
    const ifdOffset = read32(bytes, tiffStart + 4);
    const ifdStart = tiffStart + ifdOffset;
    if (ifdStart < tiffStart || ifdStart + 2 > end) return 1;

    const entryCount = read16(bytes, ifdStart);
    for (let i = 0; i < entryCount; i++) {
      const entryOffset = ifdStart + 2 + i * 12;
      if (entryOffset + 12 > end) break;
      const tag = read16(bytes, entryOffset);
      if (tag === 0x0112) {
        const value = read16(bytes, entryOffset + 8);
        if (value >= 1 && value <= 8) return value;
        return 1;
      }
    }
    return 1;
  }

  /**
   * Convert EXIF orientation 1..8 into clockwise rotation degrees & mirror flag.
   */
  function exifOrientationToTransform(orientation) {
    switch (orientation) {
      case 2: return { rotationCW: 0, mirrored: true };
      case 3: return { rotationCW: 180, mirrored: false };
      case 4: return { rotationCW: 180, mirrored: true };
      case 5: return { rotationCW: 90, mirrored: true };
      case 6: return { rotationCW: 90, mirrored: false };
      case 7: return { rotationCW: 270, mirrored: true };
      case 8: return { rotationCW: 270, mirrored: false };
      case 1:
      default: return { rotationCW: 0, mirrored: false };
    }
  }

  /**
   * Losslessly inspect a JPEG and strip non-pixel metadata (EXIF, XMP, thumbnails,
   * Photoshop IRB, comments, MPF multi-picture blobs) without re-encoding a single
   * DCT pixel. Preserves DQT, DHT, SOF, DRI, SOS, EOI, Adobe APP14, and small ICC profiles.
   */
  function optimizeJpegLosslessly(inputBytes) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const fallback = {
      bytes,
      originalSize: bytes.length,
      optimizedSize: bytes.length,
      savedBytes: 0,
      width: 0,
      height: 0,
      numComponents: 0,
      isProgressive: false,
      orientation: 1,
      rotationCW: 0,
      mirrored: false,
      canDirectEmbed: false,
      stripped: false
    };

    if (detectImageFormat(bytes) !== 'jpeg') return fallback;

    const keptChunks = [bytes.subarray(0, 2)]; // SOI 0xFF 0xD8
    let offset = 2;
    let width = 0;
    let height = 0;
    let numComponents = 0;
    let isProgressive = false;
    let unsupportedSof = false;
    let orientation = 1;
    let sawSos = false;
    let sawEoi = false;

    while (offset < bytes.length) {
      // Find next 0xFF marker prefix
      if (bytes[offset] !== 0xff) {
        return fallback;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset++;
      }
      if (offset >= bytes.length) break;

      const marker = bytes[offset++];

      // EOI
      if (marker === 0xd9) {
        keptChunks.push(new Uint8Array([0xff, 0xd9]));
        sawEoi = true;
        break;
      }

      // Standalone markers without length
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        keptChunks.push(new Uint8Array([0xff, marker]));
        continue;
      }

      if (offset + 2 > bytes.length) return fallback;
      const segLen = readUint16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.length) return fallback;

      const segStart = offset - 2;
      const payloadStart = offset + 2;
      const payloadLen = segLen - 2;
      const segEnd = offset + segLen;

      if (marker === 0xda) {
        // Start of Scan: keep header + entropy-coded data up to next real marker
        sawSos = true;
        let scanPos = segEnd;
        while (scanPos < bytes.length) {
          if (bytes[scanPos] === 0xff) {
            let nextIdx = scanPos + 1;
            while (nextIdx < bytes.length && bytes[nextIdx] === 0xff) {
              nextIdx++;
            }
            if (nextIdx >= bytes.length) {
              scanPos = bytes.length;
              break;
            }
            const nextMarker = bytes[nextIdx];
            // 0x00 is byte-stuffing; 0xD0..0xD7 are restart markers inside scan
            if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
              scanPos = nextIdx + 1;
              continue;
            }
            // Real marker found after scan
            break;
          }
          scanPos++;
        }
        keptChunks.push(bytes.subarray(segStart, scanPos));
        offset = scanPos;
        continue;
      }

      // SOF markers (frame header)
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (payloadLen >= 6) {
          height = readUint16BE(bytes, payloadStart + 1);
          width = readUint16BE(bytes, payloadStart + 3);
          numComponents = bytes[payloadStart + 5];
          if (marker === 0xc2) isProgressive = true;
        }
        keptChunks.push(bytes.subarray(segStart, segEnd));
      } else if (
        (marker >= 0xc3 && marker <= 0xcf) &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        unsupportedSof = true;
        keptChunks.push(bytes.subarray(segStart, segEnd));
      } else if (marker === 0xe0) {
        // APP0: keep clean 14-byte JFIF header without embedded thumbnail
        if (payloadLen >= 14 && bytesStartsWithAscii(bytes, payloadStart, 'JFIF\0')) {
          if (payloadLen > 14) {
            const cleanApp0 = new Uint8Array(18);
            cleanApp0[0] = 0xff;
            cleanApp0[1] = 0xe0;
            cleanApp0[2] = 0x00;
            cleanApp0[3] = 0x10; // length 16 (2 len bytes + 14 payload bytes)
            cleanApp0.set(bytes.subarray(payloadStart, payloadStart + 12), 4);
            cleanApp0[16] = 0; // Xthumbnail = 0
            cleanApp0[17] = 0; // Ythumbnail = 0
            keptChunks.push(cleanApp0);
          } else {
            keptChunks.push(bytes.subarray(segStart, segEnd));
          }
        }
        // Strip JFXX thumbnails or non-JFIF APP0
      } else if (marker === 0xe1) {
        // APP1: read EXIF orientation, then strip EXIF/XMP/thumbnails
        if (orientation === 1) {
          orientation = parseExifOrientationFromApp1(bytes, payloadStart, payloadLen);
        }
      } else if (marker === 0xe2) {
        // APP2: keep small ICC profiles for color fidelity, strip MPF / giant blobs
        if (
          payloadLen <= MAX_KEEP_ICC_BYTES &&
          bytesStartsWithAscii(bytes, payloadStart, 'ICC_PROFILE\0')
        ) {
          keptChunks.push(bytes.subarray(segStart, segEnd));
        }
      } else if (marker === 0xee) {
        // APP14 Adobe color transform marker: always keep
        keptChunks.push(bytes.subarray(segStart, segEnd));
      } else if ((marker >= 0xe3 && marker <= 0xef) || marker === 0xfe) {
        // Strip APP3..APP13, APP15, COM comments
      } else {
        // Essential tables: DQT (0xDB), DHT (0xC4), DRI (0xDD), DAC (0xCC), DNL (0xDC), etc.
        keptChunks.push(bytes.subarray(segStart, segEnd));
      }

      offset = segEnd;
    }

    if (!sawSos || width === 0 || height === 0) {
      return fallback;
    }
    if (!sawEoi) {
      keptChunks.push(new Uint8Array([0xff, 0xd9]));
    }

    const optimized = concatUint8Arrays(keptChunks);
    const transform = exifOrientationToTransform(orientation);
    const canDirectEmbed =
      !unsupportedSof &&
      !transform.mirrored &&
      (numComponents === 1 || numComponents === 3);

    const finalBytes = optimized.length <= bytes.length ? optimized : bytes;

    return {
      bytes: finalBytes,
      originalSize: bytes.length,
      optimizedSize: finalBytes.length,
      savedBytes: Math.max(0, bytes.length - finalBytes.length),
      width,
      height,
      numComponents,
      isProgressive,
      orientation,
      rotationCW: transform.rotationCW,
      mirrored: transform.mirrored,
      canDirectEmbed,
      stripped: finalBytes.length < bytes.length
    };
  }

  /**
   * Losslessly strip ancillary metadata chunks (tEXt, zTXt, iTXt, eXIf, tIME, pHYs, etc.)
   * from a PNG stream without altering a single pixel or IDAT byte.
   */
  function optimizePngLosslessly(inputBytes) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    const fallback = {
      bytes,
      originalSize: bytes.length,
      optimizedSize: bytes.length,
      savedBytes: 0,
      width: 0,
      height: 0,
      bitDepth: 0,
      colorType: 0,
      interlace: 0,
      hasAlpha: false,
      canDirectEmbed: false,
      stripped: false
    };

    if (detectImageFormat(bytes) !== 'png') return fallback;

    const KEEP_CHUNKS = new Set([
      'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM'
    ]);

    const kept = [bytes.subarray(0, 8)];
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let hasTrns = false;
    let sawIhdr = false;
    let sawIend = false;

    while (offset + 12 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const chunkTotal = 12 + length;
      if (offset + chunkTotal > bytes.length) return fallback;

      const type = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7]
      );

      if (type === 'IHDR' && length >= 13) {
        sawIhdr = true;
        width = readUint32BE(bytes, offset + 8);
        height = readUint32BE(bytes, offset + 12);
        bitDepth = bytes[offset + 16];
        colorType = bytes[offset + 17];
        interlace = bytes[offset + 20];
      }

      if (type === 'tRNS') hasTrns = true;

      if (KEEP_CHUNKS.has(type) || (type === 'iCCP' && length <= MAX_KEEP_ICC_BYTES)) {
        kept.push(bytes.subarray(offset, offset + chunkTotal));
      }

      offset += chunkTotal;
      if (type === 'IEND') {
        sawIend = true;
        break;
      }
    }

    if (!sawIhdr || !sawIend || width === 0 || height === 0) {
      return fallback;
    }

    const optimized = concatUint8Arrays(kept);
    const finalBytes = optimized.length <= bytes.length ? optimized : bytes;
    const hasAlpha = colorType === 4 || colorType === 6 || hasTrns;
    // pdf-lib embedPng handles standard non-interlaced 8-bit/palette/grayscale PNGs cleanly
    const canDirectEmbed = interlace === 0 && bitDepth <= 8;

    return {
      bytes: finalBytes,
      originalSize: bytes.length,
      optimizedSize: finalBytes.length,
      savedBytes: Math.max(0, bytes.length - finalBytes.length),
      width,
      height,
      bitDepth,
      colorType,
      interlace,
      hasAlpha,
      canDirectEmbed,
      stripped: finalBytes.length < bytes.length
    };
  }

  /**
   * Pick the best candidate payload with a strict never-bloat guarantee.
   * Each candidate is { format: 'jpeg' | 'png', bytes: Uint8Array, rotationCW?: number, lossless?: boolean }.
   */
  function chooseBestImagePayload(primaryCandidate, alternateCandidate) {
    if (!primaryCandidate || !primaryCandidate.bytes) return alternateCandidate || null;
    if (!alternateCandidate || !alternateCandidate.bytes) return primaryCandidate;
    if (alternateCandidate.bytes.length < primaryCandidate.bytes.length) {
      return alternateCandidate;
    }
    return primaryCandidate;
  }

  /**
   * Normalize rotation to 0, 90, 180, or 270 clockwise.
   */
  function normalizeRotationCW(deg) {
    const mod = ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
    if (mod === 90 || mod === 180 || mod === 270) return mod;
    return 0;
  }

  /**
   * Compute PDF page dimensions in points given pageSize ('a4' | 'letter' | 'legal' | 'fit'),
   * orientation ('portrait' | 'landscape' | 'auto'), image display dimensions, and margin in points.
   */
  function computePageDimensions({ pageSize = 'a4', orientation = 'portrait', imageWidth, imageHeight, margin = 0 }) {
    const safeW = Math.max(1, Number(imageWidth) || 595.28);
    const safeH = Math.max(1, Number(imageHeight) || 841.89);
    const safeMargin = Math.max(0, Number(margin) || 0);

    if (pageSize === 'fit') {
      // Scale image pixels to reasonable PDF points (72 pt/in, capped at A4-like physical scale if huge,
      // or exact 72 DPI / 96 DPI proportional fit while preserving exact aspect ratio)
      const ptW = safeW * 0.75; // 96 CSS px -> 72 PDF pt
      const ptH = safeH * 0.75;
      return {
        width: ptW + safeMargin * 2,
        height: ptH + safeMargin * 2
      };
    }

    const preset = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
    let width = preset.width;
    let height = preset.height;

    const isLandscapeImage = safeW > safeH;
    const useLandscape =
      orientation === 'landscape' || (orientation === 'auto' && isLandscapeImage);

    if (useLandscape && width < height) {
      const tmp = width;
      width = height;
      height = tmp;
    }

    return { width, height };
  }

  /**
   * Compute exact pdf-lib drawImage parameters { x, y, width, height, rotateDegreesCCW }
   * so an embedded image of raw size (rawWidth, rawHeight), rotated clockwise by rotationCW,
   * fits centered inside a page of (pageWidth, pageHeight) with margin.
   */
  function computeImagePlacement({
    pageWidth,
    pageHeight,
    rawWidth,
    rawHeight,
    rotationCW = 0,
    margin = 0
  }) {
    const rot = normalizeRotationCW(rotationCW);
    const safeMargin = Math.max(0, Number(margin) || 0);
    const availW = Math.max(1, pageWidth - safeMargin * 2);
    const availH = Math.max(1, pageHeight - safeMargin * 2);

    const swapped = rot === 90 || rot === 270;
    const visW = swapped ? rawHeight : rawWidth;
    const visH = swapped ? rawWidth : rawHeight;

    const scale = Math.min(availW / visW, availH / visH);
    const boxW = visW * scale;
    const boxH = visH * scale;
    const boxX = safeMargin + (availW - boxW) / 2;
    const boxY = safeMargin + (availH - boxH) / 2;

    const drawW = rawWidth * scale;
    const drawH = rawHeight * scale;

    if (rot === 90) {
      return { x: boxX, y: boxY + boxH, width: drawW, height: drawH, rotateDegreesCCW: -90, boxX, boxY, boxW, boxH };
    }
    if (rot === 180) {
      return { x: boxX + boxW, y: boxY + boxH, width: drawW, height: drawH, rotateDegreesCCW: 180, boxX, boxY, boxW, boxH };
    }
    if (rot === 270) {
      return { x: boxX + boxW, y: boxY, width: drawW, height: drawH, rotateDegreesCCW: 90, boxX, boxY, boxW, boxH };
    }
    return { x: boxX, y: boxY, width: drawW, height: drawH, rotateDegreesCCW: 0, boxX, boxY, boxW, boxH };
  }

  /**
   * Compute live preview white-paper sheet dimensions & margin padding in CSS pixels
   * so preview cards match the exact aspect ratio and margins of the output PDF.
   */
  function computePreviewSheetLayout({
    pageSize = 'fit',
    orientation = 'portrait',
    margin = 0,
    imageWidth = 800,
    imageHeight = 600,
    rotationCW = 0,
    maxStageWidth = 176,
    maxStageHeight = 176
  }) {
    const rot = normalizeRotationCW(rotationCW);
    const swapped = rot === 90 || rot === 270;
    const visW = Math.max(1, swapped ? Number(imageHeight) || 600 : Number(imageWidth) || 800);
    const visH = Math.max(1, swapped ? Number(imageWidth) || 800 : Number(imageHeight) || 600);
    const safeMargin = Math.max(0, Number(margin) || 0);

    const pageDims = computePageDimensions({
      pageSize,
      orientation,
      imageWidth: visW,
      imageHeight: visH,
      margin: safeMargin
    });

    const scale = Math.min(maxStageWidth / pageDims.width, maxStageHeight / pageDims.height);
    const sheetWidth = Math.max(44, Math.round(pageDims.width * scale));
    const sheetHeight = Math.max(44, Math.round(pageDims.height * scale));

    let paddingPx = 0;
    if (safeMargin > 0) {
      const scaledPad = Math.round(safeMargin * scale);
      const minVisualPad = safeMargin >= 40 ? 14 : 7;
      const maxVisualPad = Math.floor(Math.min(sheetWidth, sheetHeight) * 0.28);
      paddingPx = Math.min(maxVisualPad, Math.max(minVisualPad, scaledPad));
    }

    return {
      sheetWidth,
      sheetHeight,
      paddingPx,
      pageWidth: pageDims.width,
      pageHeight: pageDims.height
    };
  }

  /**
   * Decide whether a JPEG benefits from high-quality re-encoding (oversized camera photo
   * or very high bytes-per-pixel) vs direct lossless stream embedding.
   */
  function shouldReencodeJpeg({ width, height, byteLength, maxDim = 2400, maxBytesPerPixel = 0.45 }) {
    const w = Math.max(1, Number(width) || 0);
    const h = Math.max(1, Number(height) || 0);
    if (!w || !h) return false;
    if (Math.max(w, h) > maxDim) return true;
    const bpp = (Number(byteLength) || 0) / (w * h);
    return bpp > maxBytesPerPixel;
  }

  /**
   * pdf-lib embedPng() decodes PNG row filters into plain FlateDecode RGB (+ optional SMask),
   * typically inflating PNG screenshots 1.5x-2.5x inside the PDF. Prefer compact high-quality
   * JPEG unless the PNG is a tiny flat graphic whose estimated PDF stream is genuinely smaller.
   */
  function shouldPreferJpegOverPng({ pngByteLength, jpegByteLength, hasAlphaHeader = false, canDirectEmbedPng = true }) {
    if (!canDirectEmbedPng) return true;
    if (!jpegByteLength || jpegByteLength <= 0) return false;
    const inflationFactor = hasAlphaHeader ? 2.2 : 1.5;
    const estimatedPdfPngBytes = (Number(pngByteLength) || 0) * inflationFactor;
    return jpegByteLength <= estimatedPdfPngBytes;
  }

  /**
   * Format byte sizes cleanly for UI reporting.
   */
  function formatBytes(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  return {
    PAGE_SIZES,
    MARGIN_PRESETS,
    detectImageFormat,
    parseExifOrientationFromApp1,
    exifOrientationToTransform,
    optimizeJpegLosslessly,
    optimizePngLosslessly,
    chooseBestImagePayload,
    normalizeRotationCW,
    computePageDimensions,
    computeImagePlacement,
    computePreviewSheetLayout,
    shouldReencodeJpeg,
    shouldPreferJpegOverPng,
    formatBytes
  };
});
