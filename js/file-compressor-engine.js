/* global PDFLib, pdfjsLib, JSZip, FileCompressorCore, window */
(function (root) {
  'use strict';

  const core = root.FileCompressorCore;

  function dataUrlToUint8Array(dataUrl) {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function applyGrayscale(ctx, width, height) {
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  function decodeImageBytes(uint8Array, mimeType) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([uint8Array], { type: mimeType || 'image/png' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not decode image data'));
      };
      img.src = url;
    });
  }

  function detectImageAlpha(img) {
    const sampleW = Math.min(256, Math.max(1, img.naturalWidth || img.width || 1));
    const sampleH = Math.min(256, Math.max(1, img.naturalHeight || img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, sampleW, sampleH);
    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
    let hasAlpha = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 254) {
        hasAlpha = true;
        break;
      }
    }
    canvas.width = 0;
    canvas.height = 0;
    return hasAlpha;
  }

  function encodeImageOnCanvas(img, { scale, quality, mimeType, fillWhite }) {
    const srcW = Math.max(1, img.naturalWidth || img.width || 1);
    const srcH = Math.max(1, img.naturalHeight || img.height || 1);
    const dstW = Math.max(16, Math.round(srcW * scale));
    const dstH = Math.max(16, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (fillWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dstW, dstH);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, dstW, dstH);
    const dataUrl = mimeType === 'image/png'
      ? canvas.toDataURL('image/png')
      : canvas.toDataURL(mimeType, quality);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrlToUint8Array(dataUrl);
  }

  async function encodeQuantizedPngOnCanvas(img, { scale, maxColors }) {
    if (typeof CompressionStream !== 'function' || !maxColors || maxColors <= 0) return null;
    const srcW = Math.max(1, img.naturalWidth || img.width || 1);
    const srcH = Math.max(1, img.naturalHeight || img.height || 1);
    const dstW = Math.max(16, Math.round(srcW * scale));
    const dstH = Math.max(16, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, dstW, dstH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, dstW, dstH);
    const rgba = ctx.getImageData(0, 0, dstW, dstH).data;
    canvas.width = 0;
    canvas.height = 0;

    const quant = core.quantizeRgbaToIndexed(rgba, dstW, dstH, maxColors);
    if (!quant) return null;
    const deflated = await deflateZlibBytes(quant.rawScanlines);
    return core.assembleIndexedPng(dstW, dstH, quant.paletteRgb, quant.paletteAlpha, deflated);
  }

  async function inflateZlibBytes(compressedBytes) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('DecompressionStream unavailable');
    }
    const attempts = [compressedBytes];
    // Some PDF writers append trailing CR/LF inside FlateDecode streams
    let trimEnd = compressedBytes.length;
    while (trimEnd > 2 && (compressedBytes[trimEnd - 1] === 0x0a || compressedBytes[trimEnd - 1] === 0x0d)) {
      trimEnd--;
    }
    if (trimEnd < compressedBytes.length) {
      attempts.push(compressedBytes.subarray(0, trimEnd));
    }

    let lastErr = null;
    for (const chunk of attempts) {
      try {
        const ds = new DecompressionStream('deflate');
        const writer = ds.writable.getWriter();
        writer.write(chunk);
        writer.close();
        const res = new Response(ds.readable);
        return new Uint8Array(await res.arrayBuffer());
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Could not inflate FlateDecode stream');
  }

  async function deflateZlibBytes(rawBytes) {
    if (typeof CompressionStream !== 'function') {
      throw new Error('CompressionStream unavailable');
    }
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    writer.write(rawBytes);
    writer.close();
    const res = new Response(cs.readable);
    return new Uint8Array(await res.arrayBuffer());
  }

  function encodeCanvasSourceToJpeg(source, dstW, dstH, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(16, Math.round(dstW));
    canvas.height = Math.max(16, Math.round(dstH));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrlToUint8Array(dataUrl);
  }

  function hashBytesFast(bytes) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const step = bytes.length > 4096 ? Math.floor(bytes.length / 1024) : 1;
    for (let i = 0; i < bytes.length; i += step) {
      const b = bytes[i];
      h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ b, 0x85ebca6b) >>> 0;
    }
    return `${bytes.length}:${h1}:${h2}`;
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  /**
   * Losslessly deduplicate identical embedded streams in a pdf-lib PDFDocument
   * (repeated logos/images, duplicate embedded fonts, ToUnicode CMaps, ICC profiles, Form XObjects)
   * without altering a single pixel or vector glyph.
   */
  function deduplicatePdfStreams(pdfDoc) {
    const { PDFName, PDFDict, PDFArray, PDFRef } = PDFLib;
    const ctx = pdfDoc.context;
    const typeKey = PDFName.of('Type');
    const lengthKey = PDFName.of('Length');
    const parentKey = PDFName.of('Parent');
    const objStmName = PDFName.of('ObjStm');
    const xrefName = PDFName.of('XRef');

    const buckets = new Map();
    const replacements = new Map(); // dupRefTag -> canonicalRef

    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!obj || !obj.contents || !obj.dict || obj.contents.length < 128) continue;
      const objType = obj.dict.get(typeKey);
      if (objType === objStmName || objType === xrefName) continue;
      if (obj.dict.has(parentKey)) continue;

      const entries = [];
      for (const [k, v] of obj.dict.entries()) {
        if (k === lengthKey) continue;
        entries.push(`${k.toString()}=${v ? v.toString() : ''}`);
      }
      entries.sort();
      const key = `${hashBytesFast(obj.contents)}|${entries.join('|')}`;
      const list = buckets.get(key) || [];
      let matched = null;
      for (const candidate of list) {
        if (bytesEqual(candidate.contents, obj.contents)) {
          matched = candidate;
          break;
        }
      }
      if (matched) {
        replacements.set(ref.toString(), matched.ref);
      } else {
        list.push({ ref, contents: obj.contents });
        buckets.set(key, list);
      }
    }

    if (replacements.size === 0) return 0;

    function rewriteRefs(node) {
      if (!node) return;
      if (node instanceof PDFDict) {
        for (const [k, v] of node.entries()) {
          if (v instanceof PDFRef) {
            const target = replacements.get(v.toString());
            if (target) node.set(k, target);
          } else {
            rewriteRefs(v);
          }
        }
      } else if (node instanceof PDFArray) {
        const size = node.size();
        for (let i = 0; i < size; i++) {
          const v = node.get(i);
          if (v instanceof PDFRef) {
            const target = replacements.get(v.toString());
            if (target) node.set(i, target);
          } else {
            rewriteRefs(v);
          }
        }
      } else if (node.dict instanceof PDFDict) {
        rewriteRefs(node.dict);
      }
    }

    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (replacements.has(ref.toString())) continue;
      rewriteRefs(obj);
    }

    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (replacements.has(ref.toString())) {
        ctx.delete(ref);
      }
    }

    return replacements.size;
  }

  /**
   * Deep lossless vector PDF rebuild: copies all pages into a clean PDFDocument after removing
   * non-rendering structural bloat (/StructTreeRoot, /ParentTree, /StructElem trees, /Thumb,
   * /PieceInfo, /Metadata, orphaned objects, and incremental revisions) while preserving 100%
   * of vector text, embedded fonts, vector paths, links/annotations, and embedded images.
   */
  async function rebuildCleanVectorPdf(srcDoc) {
    if (!srcDoc || srcDoc.isEncrypted) return null;
    const { PDFDocument, PDFName } = PDFLib;
    const stripPageKeys = ['StructParents', 'Thumb', 'PieceInfo', 'Metadata', 'B', 'AA', 'Trans'].map((k) => PDFName.of(k));
    const srcPages = srcDoc.getPages();
    for (const page of srcPages) {
      for (const k of stripPageKeys) {
        if (page.node.has(k)) page.node.delete(k);
      }
    }
    const cleanDoc = await PDFDocument.create();
    const indices = srcDoc.getPageIndices();
    const copiedPages = await cleanDoc.copyPages(srcDoc, indices);
    for (const page of copiedPages) {
      cleanDoc.addPage(page);
    }
    deduplicatePdfStreams(cleanDoc);
    return cleanDoc;
  }

  /**
   * Losslessly compress uncompressed streams (content streams, fonts, CMaps) with /FlateDecode
   * and re-deflate suboptimal /FlateDecode streams when strictly smaller.
   */
  async function recompressPdfStreamsLossless(pdfDoc, isCancelled) {
    if (!pdfDoc || pdfDoc.isEncrypted || typeof CompressionStream !== 'function') return 0;
    const { PDFName, PDFRawStream } = PDFLib;
    const ctx = pdfDoc.context;
    const filterKey = PDFName.of('Filter');
    const lengthKey = PDFName.of('Length');
    const typeKey = PDFName.of('Type');
    const subtypeKey = PDFName.of('Subtype');
    const decodeParmsKey = PDFName.of('DecodeParms');
    const flateName = PDFName.of('FlateDecode');
    const objStmName = PDFName.of('ObjStm');
    const xrefName = PDFName.of('XRef');
    const imageName = PDFName.of('Image');

    let bytesSaved = 0;
    const indirects = Array.from(ctx.enumerateIndirectObjects());
    for (const [ref, obj] of indirects) {
      if (isCancelled && isCancelled()) break;
      if (!obj || !obj.contents || !obj.dict) continue;
      const objType = obj.dict.get(typeKey);
      if (objType === objStmName || objType === xrefName) continue;

      const filter = obj.dict.get(filterKey);
      const raw = obj.contents;

      // Case 1: Uncompressed stream (non-image or general stream >= 128 bytes)
      if (!filter && raw.length >= 128 && obj.dict.get(subtypeKey) !== imageName) {
        try {
          const deflated = await deflateZlibBytes(raw);
          if (deflated.length + 24 < raw.length) {
            obj.dict.set(filterKey, flateName);
            obj.dict.set(lengthKey, ctx.obj(deflated.length));
            ctx.assign(ref, PDFRawStream.of(obj.dict, deflated));
            bytesSaved += raw.length - deflated.length;
          }
        } catch {
          // Leave untouched
        }
        continue;
      }

      // Case 2: Single /FlateDecode stream without /DecodeParms (>= 512 bytes)
      if (filter === flateName && !obj.dict.has(decodeParmsKey) && raw.length >= 512) {
        try {
          const inflated = await inflateZlibBytes(raw);
          const redeflated = await deflateZlibBytes(inflated);
          if (redeflated.length < raw.length) {
            obj.dict.set(lengthKey, ctx.obj(redeflated.length));
            ctx.assign(ref, PDFRawStream.of(obj.dict, redeflated));
            bytesSaved += raw.length - redeflated.length;
          }
        } catch {
          // Leave untouched
        }
      }
    }
    return bytesSaved;
  }

  /**
   * Compact verbose floating-point coordinates (e.g. 7-decimal Skia/Chrome glyph advances)
   * inside page /Contents streams to 3 decimal places while preserving 100% vector text,
   * fonts, strings, and indistinguishable visual layout.
   */
  async function compactPageContentStreams(pdfDoc, isCancelled, maxDecimals = 3, stripMcid = true) {
    if (!pdfDoc || pdfDoc.isEncrypted || typeof CompressionStream !== 'function') return 0;
    const { PDFName, PDFArray, PDFRef, PDFRawStream } = PDFLib;
    const ctx = pdfDoc.context;
    const contentsKey = PDFName.of('Contents');
    const filterKey = PDFName.of('Filter');
    const lengthKey = PDFName.of('Length');
    const decodeParmsKey = PDFName.of('DecodeParms');
    const flateName = PDFName.of('FlateDecode');

    const visitedRefs = new Set();
    const contentRefs = [];

    for (const page of pdfDoc.getPages()) {
      const entry = page.node.get(contentsKey);
      if (entry instanceof PDFRef) {
        const tag = entry.toString();
        if (!visitedRefs.has(tag)) {
          visitedRefs.add(tag);
          contentRefs.push(entry);
        }
      } else {
        const resolved = ctx.lookup(entry);
        if (resolved instanceof PDFArray) {
          for (let i = 0; i < resolved.size(); i++) {
            const item = resolved.get(i);
            if (item instanceof PDFRef) {
              const tag = item.toString();
              if (!visitedRefs.has(tag)) {
                visitedRefs.add(tag);
                contentRefs.push(item);
              }
            }
          }
        }
      }
    }

    let bytesSaved = 0;
    for (const ref of contentRefs) {
      if (isCancelled && isCancelled()) break;
      const obj = ctx.lookup(ref);
      if (!obj || !obj.contents || !obj.dict) continue;
      if (obj.dict.has(decodeParmsKey)) continue;

      const filter = obj.dict.get(filterKey);
      let uncompressed = null;
      if (!filter) {
        uncompressed = obj.contents;
      } else if (filter === flateName) {
        try {
          uncompressed = await inflateZlibBytes(obj.contents);
        } catch {
          continue;
        }
      } else {
        continue;
      }

      const compacted = core.compactPdfContentStream(uncompressed, maxDecimals, stripMcid);
      if (!compacted) continue;

      try {
        const deflated = await deflateZlibBytes(compacted);
        if (deflated.length < obj.contents.length) {
          obj.dict.set(filterKey, flateName);
          obj.dict.set(lengthKey, ctx.obj(deflated.length));
          ctx.assign(ref, PDFRawStream.of(obj.dict, deflated));
          bytesSaved += obj.contents.length - deflated.length;
        }
      } catch {
        // Keep original stream intact
      }
    }
    return bytesSaved;
  }

  /**
   * Append a tiny spec-compliant PDF comment after %%EOF (strictly <= 500 bytes, well inside PDF 1.7's
   * 1024-byte tail scan window) so the byte length matches targetBytes down to the exact byte.
   */
  function appendPdfTailComment(pdfBytes, delta) {
    if (delta <= 0) return pdfBytes;
    const out = new Uint8Array(pdfBytes.length + delta);
    out.set(pdfBytes, 0);
    let pos = pdfBytes.length;
    if (delta === 1) {
      out[pos] = 0x0a;
    } else if (delta === 2) {
      out[pos] = 0x0a;
      out[pos + 1] = 0x25; // '%'
    } else {
      out[pos] = 0x0a;
      out[pos + 1] = 0x25; // '%'
      out.fill(0x20, pos + 2, out.length - 1);
      out[out.length - 1] = 0x0a;
    }
    return out;
  }

  /**
   * Pad a valid PDF byte array to exact targetBytes while keeping %%EOF at the end
   * and maintaining 100% valid PDF xref offsets (using an unreferenced uncompressed PDFRawStream).
   */
  async function padPdfToExactBytes(pdfBytes, targetBytes) {
    if (!pdfBytes || pdfBytes.length >= targetBytes) return pdfBytes;
    const initialDelta = targetBytes - pdfBytes.length;
    if (initialDelta <= 500) {
      return appendPdfTailComment(pdfBytes, initialDelta);
    }

    const { PDFDocument, PDFRawStream } = PDFLib;
    try {
      const pdfDoc = await PDFDocument.load(pdfBytes.slice(0), { updateMetadata: false, ignoreEncryption: true });
      const ctx = pdfDoc.context;
      const padRef = ctx.nextRef();
      let padLen = Math.max(16, initialDelta - 80);

      for (let attempt = 0; attempt < 5; attempt++) {
        const padData = new Uint8Array(padLen);
        padData.fill(0x20);
        const padDict = ctx.obj({ Length: padLen });
        ctx.assign(padRef, PDFRawStream.of(padDict, padData));
        const saved = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
        const diff = targetBytes - saved.length;
        if (diff === 0) {
          return saved;
        }
        if (diff > 0 && diff <= 500) {
          return appendPdfTailComment(saved, diff);
        }
        const nextPadLen = padLen + diff;
        if (nextPadLen < 0) {
          break;
        }
        padLen = nextPadLen;
      }
    } catch {
      // Fall through safely if PDF cannot be re-opened
    }
    return pdfBytes;
  }

  // ─────────────────────────────────────────────────────────────
  // 1. PDF Compression:
  //    Tier 1a: Gentle lossless stream deduplication + metadata cleanup + object streams
  //    Tier 1b: Deep lossless vector rebuild (strips /StructTreeRoot, /Thumb, /PieceInfo,
  //             orphaned objects + lossless stream re-deflation — 100% vector text preserved!)
  //    Tier 1c: Lossless-visual content stream coordinate compacting (3-decimal precision)
  //    Tier 2:  In-place embedded /Image XObject optimization (100% vector text preserved!)
  //    Tier 3:  High-sharpness page fallback ONLY if Tier 1 + Tier 2 still exceed target
  //    Tier 4:  Exact target-size matching
  // ─────────────────────────────────────────────────────────────
  function resolvePdfColorSpaceInfo(csObj, ctx) {
    const { PDFName, PDFArray } = PDFLib;
    if (!csObj) return null;
    const csStr = csObj.toString();
    if (csStr === '/DeviceRGB') return { kind: 'direct', components: 3 };
    if (csStr === '/DeviceGray') return { kind: 'direct', components: 1 };
    if (csStr.includes('CMYK')) return null;

    if (csObj instanceof PDFArray && csObj.size() >= 2) {
      const tag = ctx.lookup(csObj.get(0));
      const tagStr = tag ? tag.toString() : '';
      if (tagStr === '/ICCBased') {
        const iccStream = ctx.lookup(csObj.get(1));
        if (iccStream && iccStream.dict) {
          const nObj = ctx.lookup(iccStream.dict.get(PDFName.of('N')));
          const n = nObj && typeof nObj.asNumber === 'function' ? nObj.asNumber() : 0;
          if (n === 3 || n === 1) {
            return { kind: 'direct', components: n };
          }
        }
        return null;
      }
      if (tagStr === '/Indexed' && csObj.size() >= 4) {
        const baseObj = ctx.lookup(csObj.get(1));
        const baseInfo = resolvePdfColorSpaceInfo(baseObj, ctx);
        if (!baseInfo || baseInfo.kind !== 'direct') return null;
        const hivalObj = ctx.lookup(csObj.get(2));
        const hival = hivalObj && typeof hivalObj.asNumber === 'function' ? hivalObj.asNumber() : -1;
        if (hival < 0 || hival > 255) return null;
        const lookupObj = ctx.lookup(csObj.get(3));
        if (!lookupObj) return null;
        return {
          kind: 'indexed',
          baseComponents: baseInfo.components,
          hival,
          lookupObj
        };
      }
    }
    return null;
  }

  async function extractPdfLookupBytes(lookupObj, ctx) {
    const { PDFName } = PDFLib;
    if (!lookupObj) return null;
    if (lookupObj.contents && lookupObj.dict) {
      const filter = ctx.lookup(lookupObj.dict.get(PDFName.of('Filter')));
      if (!filter) return lookupObj.contents;
      if (filter === PDFName.of('FlateDecode')) {
        return await inflateZlibBytes(lookupObj.contents);
      }
      return null;
    }
    if (typeof lookupObj.asBytes === 'function') {
      return lookupObj.asBytes();
    }
    if (typeof lookupObj.decodeText === 'function') {
      const str = lookupObj.asString ? lookupObj.asString() : lookupObj.decodeText();
      const out = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
      return out;
    }
    return null;
  }

  async function compressPdfFile(file, arrayBuffer, options) {
    const { PDFDocument, PDFName, PDFArray, PDFRef, PDFRawStream } = PDFLib;
    const {
      targetBytes,
      strictTarget,
      exactTarget,
      allowPageRasterization,
      onProgress,
      isCancelled
    } = options;
    const optimizeMedia = strictTarget !== false;
    const canRasterizePages = allowPageRasterization === true;
    const originalSize = arrayBuffer.byteLength;

    onProgress('Optimizing PDF structure & deduplicating assets...', 8);
    let workingDoc = null;
    let losslessBytes;
    let dedupCount = 0;
    try {
      workingDoc = await PDFDocument.load(arrayBuffer.slice(0), { updateMetadata: false, ignoreEncryption: true });
      dedupCount = deduplicatePdfStreams(workingDoc);
      // Strip bulky XMP metadata stream if present on catalog
      const metaKey = PDFName.of('Metadata');
      if (workingDoc.catalog && workingDoc.catalog.has(metaKey)) {
        workingDoc.catalog.delete(metaKey);
      }
      losslessBytes = await workingDoc.save({ useObjectStreams: true, addDefaultPage: false });
    } catch {
      workingDoc = null;
      losslessBytes = new Uint8Array(arrayBuffer);
    }

    let bestBytes = losslessBytes.length < originalSize ? losslessBytes : new Uint8Array(arrayBuffer);
    let outputMode = dedupCount > 0
      ? `Lossless vector PDF optimization (${dedupCount} duplicate asset${dedupCount > 1 ? 's' : ''} merged)`
      : (losslessBytes.length < originalSize
        ? 'Lossless vector PDF structure optimization'
        : 'Original file (already compact)');

    // ── Tier 1b: Deep Lossless Vector Rebuild (removes /StructTreeRoot bloat & orphaned objects) ──
    if (bestBytes.length > targetBytes && workingDoc && !workingDoc.isEncrypted && !isCancelled()) {
      onProgress('Removing hidden PDF structure bloat (preserving 100% vector text)...', 14);
      try {
        const cleanDoc = await rebuildCleanVectorPdf(workingDoc);
        if (cleanDoc && !isCancelled()) {
          await recompressPdfStreamsLossless(cleanDoc, isCancelled);
          const cleanBytes = await cleanDoc.save({ useObjectStreams: true, addDefaultPage: false });
          if (cleanBytes.length < bestBytes.length) {
            bestBytes = cleanBytes;
            workingDoc = cleanDoc;
            outputMode = 'Lossless vector PDF rebuild (100% sharp text & fonts preserved)';
          }
        }
      } catch {
        // Keep Tier 1a result safely if document uses unsupported features
      }
    }

    // ── Tier 1c: Lossless-visual content stream compaction (orphaned /MCID strip + 3-decimal -> 2-decimal) ──
    if (bestBytes.length > targetBytes && optimizeMedia && workingDoc && !workingDoc.isEncrypted && !isCancelled()) {
      onProgress('Compacting vector text streams losslessly...', 18);
      try {
        const saved3 = await compactPageContentStreams(workingDoc, isCancelled, 3, true);
        if (saved3 > 0 && !isCancelled()) {
          const compactBytes = await workingDoc.save({ useObjectStreams: true, addDefaultPage: false });
          if (compactBytes.length < bestBytes.length) {
            bestBytes = compactBytes;
            outputMode = 'Lossless vector PDF optimization (100% sharp text preserved)';
          }
        }
        if (bestBytes.length > targetBytes && !isCancelled()) {
          const saved2 = await compactPageContentStreams(workingDoc, isCancelled, 2, true);
          if (saved2 > 0 && !isCancelled()) {
            const compactBytes2 = await workingDoc.save({ useObjectStreams: true, addDefaultPage: false });
            if (compactBytes2.length < bestBytes.length) {
              bestBytes = compactBytes2;
              outputMode = 'Lossless vector PDF optimization (100% sharp text preserved)';
            }
          }
        }
      } catch {
        // Keep prior bestBytes safely
      }
    }

    if (bestBytes.length <= targetBytes || !optimizeMedia || isCancelled()) {
      if (exactTarget && bestBytes.length < targetBytes && originalSize > targetBytes && !isCancelled()) {
        onProgress('Matching exact target file size...', 94);
        bestBytes = await padPdfToExactBytes(bestBytes, targetBytes);
      }
      return {
        bytes: bestBytes,
        outputExt: 'pdf',
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    // ── Tier 2: In-place embedded /Image XObject optimization (ZERO vector text loss!) ──
    if (workingDoc && !workingDoc.isEncrypted && !isCancelled()) {
      onProgress('Analyzing embedded images (preserving crisp vector text)...', 20);
      const ctx = workingDoc.context;
      const subtypeKey = PDFName.of('Subtype');
      const imageName = PDFName.of('Image');
      const filterKey = PDFName.of('Filter');
      const widthKey = PDFName.of('Width');
      const heightKey = PDFName.of('Height');
      const colorSpaceKey = PDFName.of('ColorSpace');
      const bpcKey = PDFName.of('BitsPerComponent');
      const decodeParmsKey = PDFName.of('DecodeParms');
      const imageMaskKey = PDFName.of('ImageMask');
      const maskKey = PDFName.of('Mask');
      const smaskKey = PDFName.of('SMask');
      const interpolateKey = PDFName.of('Interpolate');
      const dctName = PDFName.of('DCTDecode');
      const flateName = PDFName.of('FlateDecode');

      const allIndirects = Array.from(ctx.enumerateIndirectObjects());
      // Never rewrite an alpha /SMask stream to /DeviceRGB — preserve alpha masks intact
      const smaskRefSet = new Set();
      for (const [, obj] of allIndirects) {
        if (!obj || !obj.dict) continue;
        if (obj.dict.get(subtypeKey) !== imageName) continue;
        const smaskVal = obj.dict.get(smaskKey);
        if (smaskVal instanceof PDFRef) {
          smaskRefSet.add(smaskVal.toString());
        }
      }

      const candidates = [];
      for (const [ref, obj] of allIndirects) {
        if (isCancelled()) return null;
        if (!obj || !obj.contents || !obj.dict) continue;
        if (obj.dict.get(subtypeKey) !== imageName) continue;
        if (smaskRefSet.has(ref.toString())) continue;
        if (obj.contents.length < 1536) continue; // Skip tiny icons/QR codes
        if (obj.dict.get(imageMaskKey)?.toString() === 'true') continue;
        if (obj.dict.has(maskKey)) continue; // Preserve color-key masks

        const rawFilter = ctx.lookup(obj.dict.get(filterKey));
        let singleFilter = null;
        let isRawUncompressed = false;
        if (!rawFilter) {
          isRawUncompressed = true;
        } else if (rawFilter === dctName || rawFilter === flateName) {
          singleFilter = rawFilter;
        } else if (rawFilter instanceof PDFArray && rawFilter.size() === 1) {
          const first = ctx.lookup(rawFilter.get(0));
          if (first === dctName || first === flateName) singleFilter = first;
        }
        if (!singleFilter && !isRawUncompressed) continue; // Keep CCITTFaxDecode (QR codes) / JBIG2Decode untouched

        const wObj = ctx.lookup(obj.dict.get(widthKey));
        const hObj = ctx.lookup(obj.dict.get(heightKey));
        const width = wObj && typeof wObj.asNumber === 'function' ? wObj.asNumber() : 0;
        const height = hObj && typeof hObj.asNumber === 'function' ? hObj.asNumber() : 0;
        if (width < 32 || height < 32) continue;

        const csObj = ctx.lookup(obj.dict.get(colorSpaceKey));
        const csStr = csObj ? csObj.toString() : '';
        if (csStr.includes('CMYK')) continue; // Avoid CMYK color inversion in browser canvas

        try {
          if (singleFilter === dctName) {
            const img = await decodeImageBytes(obj.contents, 'image/jpeg');
            candidates.push({
              ref,
              originalObj: obj,
              raw: obj.contents,
              width: img.naturalWidth || width,
              height: img.naturalHeight || height,
              source: img,
              smask: obj.dict.get(smaskKey) || null,
              interpolate: obj.dict.get(interpolateKey) || null
            });
          } else if (singleFilter === flateName || isRawUncompressed) {
            const bpcObj = ctx.lookup(obj.dict.get(bpcKey));
            const bpc = bpcObj && typeof bpcObj.asNumber === 'function' ? bpcObj.asNumber() : 8;
            if (bpc !== 8) continue;

            const csInfo = resolvePdfColorSpaceInfo(csObj, ctx);
            if (!csInfo) continue;

            let predictor = 1;
            if (singleFilter === flateName) {
              const dpObj = ctx.lookup(obj.dict.get(decodeParmsKey));
              if (dpObj && typeof dpObj.get === 'function') {
                const predVal = ctx.lookup(dpObj.get(PDFName.of('Predictor')));
                if (predVal && typeof predVal.asNumber === 'function') {
                  predictor = predVal.asNumber();
                }
              }
            }

            const pixelStream = isRawUncompressed ? obj.contents : await inflateZlibBytes(obj.contents);
            let rgba = null;
            if (csInfo.kind === 'direct') {
              rgba = core.decodeFlateImageToRgba(pixelStream, width, height, csInfo.components, predictor);
            } else if (csInfo.kind === 'indexed') {
              const paletteBytes = await extractPdfLookupBytes(csInfo.lookupObj, ctx);
              if (paletteBytes) {
                rgba = core.decodeIndexedFlateImageToRgba(
                  pixelStream,
                  width,
                  height,
                  paletteBytes,
                  csInfo.baseComponents,
                  csInfo.hival,
                  predictor
                );
              }
            }
            if (!rgba) continue;

            const srcCanvas = document.createElement('canvas');
            srcCanvas.width = width;
            srcCanvas.height = height;
            const srcCtx = srcCanvas.getContext('2d');
            srcCtx.putImageData(new ImageData(rgba, width, height), 0, 0);

            candidates.push({
              ref,
              originalObj: obj,
              raw: obj.contents,
              width,
              height,
              source: srcCanvas,
              isCanvas: true,
              smask: obj.dict.get(smaskKey) || null,
              interpolate: obj.dict.get(interpolateKey) || null
            });
          }
        } catch {
          // Leave unreadable/exotic image streams intact
        }
      }

      if (candidates.length > 0 && !isCancelled()) {
        try {
          const buildVectorPdfAtIndex = async (idx) => {
            const level = core.getEmbeddedPdfImageLevel(idx / 100);
            for (const item of candidates) {
              const maxSide = Math.max(item.width, item.height);
              const dimCapScale = maxSide > level.maxDim ? (level.maxDim / maxSide) : 1;
              const effectiveScale = Math.min(level.scale, dimCapScale);
              const dstW = Math.max(24, Math.round(item.width * effectiveScale));
              const dstH = Math.max(24, Math.round(item.height * effectiveScale));

              const encodedJpg = encodeCanvasSourceToJpeg(item.source, dstW, dstH, level.quality);
              if (encodedJpg.length < item.raw.length) {
                const newDict = ctx.obj({
                  Type: 'XObject',
                  Subtype: 'Image',
                  Width: dstW,
                  Height: dstH,
                  BitsPerComponent: 8,
                  ColorSpace: 'DeviceRGB',
                  Filter: 'DCTDecode',
                  Length: encodedJpg.length
                });
                if (item.smask) newDict.set(smaskKey, item.smask);
                if (item.interpolate) newDict.set(interpolateKey, item.interpolate);
                ctx.assign(item.ref, PDFRawStream.of(newDict, encodedJpg));
              } else {
                ctx.assign(item.ref, item.originalObj);
              }
            }
            return await workingDoc.save({ useObjectStreams: true, addDefaultPage: false });
          };

          const embeddedSearch = await core.searchBestUnderTarget({
            minIndex: 0,
            maxIndex: 100,
            targetBytes,
            maxIterations: 8,
            isCancelled,
            evaluate: async (idx, iter, totalIters) => {
              onProgress(
                `Optimizing embedded images while keeping crisp text (${iter}/${totalIters})...`,
                22 + Math.round((iter / totalIters) * 58)
              );
              const bytes = await buildVectorPdfAtIndex(idx);
              return { bytes: bytes.length, payload: bytes };
            }
          });

          if (embeddedSearch.payload && embeddedSearch.payload.length < bestBytes.length) {
            bestBytes = embeddedSearch.payload;
            outputMode = 'Lossless vector text preserved · Embedded images optimized';
          }
        } finally {
          for (const item of candidates) {
            if (item.isCanvas && item.source) {
              item.source.width = 0;
              item.source.height = 0;
            }
          }
        }
      }

      if (bestBytes.length <= targetBytes || !canRasterizePages || isCancelled()) {
        if (exactTarget && bestBytes.length < targetBytes && originalSize > targetBytes && !isCancelled()) {
          onProgress('Matching exact target file size...', 92);
          bestBytes = await padPdfToExactBytes(bestBytes, targetBytes);
        } else if (!canRasterizePages && bestBytes.length > targetBytes) {
          outputMode = 'Quality-safe minimum reached (100% crisp vector text preserved)';
        }
        return {
          bytes: bestBytes,
          outputExt: 'pdf',
          outputMode,
          targetMet: bestBytes.length <= targetBytes
        };
      }
    }

    // If page rasterization is NOT opted-in (default quality protection), stop here without blurring text
    if (!canRasterizePages || isCancelled()) {
      return {
        bytes: bestBytes,
        outputExt: 'pdf',
        outputMode: bestBytes.length > targetBytes
          ? 'Quality-safe minimum reached (100% crisp vector text preserved)'
          : outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    // ── Tier 3: Opt-in full-page re-encoding ONLY when user explicitly enables extreme PDF target ──
    const loadingTask = pdfjsLib.getDocument({ isEvalSupported: false, data: arrayBuffer.slice(0) });
    try {
      const pdfDocJs = await loadingTask.promise;
      const numPages = pdfDocJs.numPages;
      const sampleIndices = core.pickSamplePageIndices(numPages, 4);
      const samplePages = [];
      for (const pageNum of sampleIndices) {
        if (isCancelled()) return null;
        samplePages.push(await pdfDocJs.getPage(pageNum));
      }

      const estimateCanvas = document.createElement('canvas');
      const estimateCtx = estimateCanvas.getContext('2d', { willReadFrequently: true });

      async function renderPageToJpegBytes(page, level, canvas, ctx2d) {
        const viewport = page.getViewport({ scale: level.renderScale });
        canvas.width = Math.max(16, Math.round(viewport.width));
        canvas.height = Math.max(16, Math.round(viewport.height));
        ctx2d.fillStyle = '#ffffff';
        ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx2d, viewport }).promise;
        if (level.grayscale) {
          applyGrayscale(ctx2d, canvas.width, canvas.height);
        }
        const dataUrl = canvas.toDataURL('image/jpeg', level.jpegQuality);
        return dataUrlToUint8Array(dataUrl);
      }

      onProgress('Calibrating high-sharpness page compression...', 55);
      const estimationBudget = Math.max(1024, Math.floor(targetBytes * 0.94));
      const searchResult = await core.searchBestUnderTarget({
        minIndex: 0,
        maxIndex: 100,
        targetBytes: estimationBudget,
        maxIterations: 8,
        isCancelled,
        evaluate: async (idx, iter, totalIters) => {
          onProgress(`Calibrating target size (${iter}/${totalIters})...`, 55 + Math.round((iter / totalIters) * 18));
          const level = core.getPdfCompressionLevel(idx / 100);
          const sampledSizes = [];
          for (const sp of samplePages) {
            if (isCancelled()) break;
            const jpgBytes = await renderPageToJpegBytes(sp, level, estimateCanvas, estimateCtx);
            sampledSizes.push(jpgBytes.length);
          }
          return core.estimatePdfTotalBytes(sampledSizes, numPages);
        }
      });

      estimateCanvas.width = 0;
      estimateCanvas.height = 0;
      if (isCancelled()) return null;

      async function buildFullPdfAtIndex(idx, passLabel, progressBase, progressSpan) {
        const level = core.getPdfCompressionLevel(idx / 100);
        const newPdfDoc = await PDFDocument.create();
        const canvas = document.createElement('canvas');
        const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
        try {
          for (let p = 1; p <= numPages; p++) {
            if (isCancelled()) return null;
            onProgress(
              `${passLabel} page ${p} of ${numPages}...`,
              progressBase + Math.round((p / numPages) * progressSpan)
            );
            const page = await pdfDocJs.getPage(p);
            const unscaled = page.getViewport({ scale: 1.0 });
            const jpgBytes = await renderPageToJpegBytes(page, level, canvas, ctx2d);
            const embedded = await newPdfDoc.embedJpg(jpgBytes);
            const newPage = newPdfDoc.addPage([unscaled.width, unscaled.height]);
            newPage.drawImage(embedded, {
              x: 0,
              y: 0,
              width: unscaled.width,
              height: unscaled.height
            });
          }
          return {
            bytes: await newPdfDoc.save({ useObjectStreams: true }),
            level
          };
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }

      let currentIdx = searchResult.index;
      const maxPasses = 3;

      for (let pass = 0; pass < maxPasses; pass++) {
        if (isCancelled()) return null;
        const passLabel = pass === 0 ? 'Compressing' : `Fine-tuning to target (pass ${pass + 1})`;
        const progressBase = pass === 0 ? 73 : 82 + pass * 4;
        const progressSpan = pass === 0 ? 12 : 4;
        const built = await buildFullPdfAtIndex(currentIdx, passLabel, progressBase, progressSpan);
        if (!built) return null;

        if (built.bytes.length < bestBytes.length) {
          bestBytes = built.bytes;
          outputMode = built.level.grayscale
            ? 'Exact-target visual PDF optimization (compact grayscale)'
            : 'Exact-target visual PDF optimization';
        }

        if (bestBytes.length <= targetBytes || currentIdx === 0) {
          break;
        }

        const nextIdx = core.computeTighterIndex(currentIdx, built.bytes.length, targetBytes, 0);
        if (nextIdx === currentIdx) break;
        currentIdx = nextIdx;
      }

      if (exactTarget && bestBytes.length < targetBytes && originalSize > targetBytes && !isCancelled()) {
        onProgress('Matching exact target file size...', 95);
        bestBytes = await padPdfToExactBytes(bestBytes, targetBytes);
      }

      return {
        bytes: bestBytes,
        outputExt: 'pdf',
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    } finally {
      await loadingTask.destroy().catch(() => {});
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 2. Office Document Compression (.pptx, .docx, .xlsx, .odp, .odt, .ods, .epub)
  // ─────────────────────────────────────────────────────────────
  function isAlreadyCompressedOfficeEntry(path) {
    return /\.(?:jpe?g|png|webp|gif|mp4|m4a|mp3|mov|avi|wmv|zip|gz|woff2?)$/i.test(path);
  }

  function addOfficeEntryToZip(outZip, path, data, isEpub) {
    if (isEpub && path === 'mimetype') {
      outZip.file(path, data, { compression: 'STORE', createFolders: false });
      return;
    }
    if (isAlreadyCompressedOfficeEntry(path)) {
      outZip.file(path, data, { compression: 'STORE', createFolders: false });
      return;
    }
    outZip.file(path, data, {
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
      createFolders: false
    });
  }

  async function compressOfficeFile(file, arrayBuffer, fileInfo, options) {
    const { targetBytes, strictTarget, onProgress, isCancelled } = options;
    const originalSize = arrayBuffer.byteLength;
    const isOoxml = fileInfo.ext === 'pptx' || fileInfo.ext === 'docx' || fileInfo.ext === 'xlsx';
    const isEpub = fileInfo.ext === 'epub';

    onProgress(`Opening ${fileInfo.label} package...`, 10);
    const zip = await JSZip.loadAsync(arrayBuffer.slice(0));

    // Collect all real entries (NEVER delete docProps/thumbnail.*!)
    const mediaRe = /\.(?:jpe?g|png|webp|bmp)$/i;
    let allPaths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    // Keep EPUB mimetype strictly first per EPUB OCF specification
    if (isEpub) {
      const mIdx = allPaths.indexOf('mimetype');
      if (mIdx > 0) {
        allPaths.splice(mIdx, 1);
        allPaths.unshift('mimetype');
      }
    }

    // Load raw bytes + text snapshots for .rels and [Content_Types].xml once
    const entryBytes = new Map();
    const textFilesMap = {};
    const xmlSearchCorpus = [];
    for (const p of allPaths) {
      const raw = await zip.files[p].async('uint8array');
      entryBytes.set(p, raw);
      if (p.endsWith('.rels') || p === '[Content_Types].xml') {
        const str = await zip.files[p].async('string');
        textFilesMap[p] = str;
        xmlSearchCorpus.push(str.toLowerCase());
      } else if (p.endsWith('.xml')) {
        xmlSearchCorpus.push((await zip.files[p].async('string')).toLowerCase());
      }
    }
    const combinedXmlLower = xmlSearchCorpus.join('\n');

    // Step 0: Lossless OOXML cleanup (ZERO quality loss!):
    //   a) Deduplicate byte-for-byte identical media files in (ppt|word|xl)/media/
    //   b) Prune genuinely orphaned unreferenced media files left behind after deleted slides
    //   c) Optimize oversized docProps/thumbnail.jpeg in-place (preserving exact path & rels!)
    const droppedPaths = new Set();
    const baseModifiedTexts = new Set();
    let dedupMediaCount = 0;
    let orphanMediaCount = 0;

    if (isOoxml) {
      const ooxmlMedia = allPaths.filter((p) => /^(?:ppt|word|xl)\/media\/.+$/i.test(p));
      // 0a) Deduplicate identical media files
      const hashBuckets = new Map();
      for (const p of ooxmlMedia) {
        const raw = entryBytes.get(p);
        if (!raw || raw.length < 256) continue;
        const h = hashBytesFast(raw);
        const list = hashBuckets.get(h) || [];
        let canonical = null;
        for (const item of list) {
          if (bytesEqual(item.raw, raw) && core.getExtension(item.path) === core.getExtension(p)) {
            canonical = item.path;
            break;
          }
        }
        if (canonical) {
          const patched = core.rewriteOoxmlImageRefs(textFilesMap, p, canonical);
          if (Object.keys(patched).some((k) => k.endsWith('.rels'))) {
            Object.keys(patched).forEach((k) => {
              textFilesMap[k] = patched[k];
              baseModifiedTexts.add(k);
            });
            droppedPaths.add(p);
            dedupMediaCount++;
          }
        } else {
          list.push({ path: p, raw });
          hashBuckets.set(h, list);
        }
      }

      // 0b) Prune genuinely orphaned media files referenced by ZERO .rels and ZERO .xml files
      for (const p of ooxmlMedia) {
        if (droppedPaths.has(p)) continue;
        const fname = (p.split('/').pop() || '').toLowerCase();
        const encodedFname = encodeURI(fname).toLowerCase();
        if (!fname) continue;
        if (!combinedXmlLower.includes(fname) && !combinedXmlLower.includes(encodedFname)) {
          droppedPaths.add(p);
          orphanMediaCount++;
        }
      }

      // 0c) Shrink oversized docProps/thumbnail.jpeg IN-PLACE (keeps _rels/.rels 100% intact!)
      const thumbPath = allPaths.find((p) => /^docProps\/thumbnail\.jpe?g$/i.test(p));
      if (thumbPath) {
        const thumbRaw = entryBytes.get(thumbPath);
        if (thumbRaw && thumbRaw.length > 12288) {
          try {
            const tImg = await decodeImageBytes(thumbRaw, 'image/jpeg');
            const maxSide = Math.max(tImg.naturalWidth || 1, tImg.naturalHeight || 1);
            const tScale = maxSide > 360 ? (360 / maxSide) : 1;
            const optThumb = encodeImageOnCanvas(tImg, {
              scale: tScale,
              quality: 0.78,
              mimeType: 'image/jpeg',
              fillWhite: true
            });
            if (optThumb.length < thumbRaw.length) {
              entryBytes.set(thumbPath, optThumb);
            }
          } catch {
            // Leave original thumbnail intact
          }
        }
      }
    }

    allPaths = allPaths.filter((p) => !droppedPaths.has(p));

    // Step 1: Maximum lossless OPC-compliant re-packing (preserves every active part & relationship 100%)
    onProgress(`Re-packing ${fileInfo.label} losslessly...`, 22);
    const losslessZip = new JSZip();
    for (const p of allPaths) {
      if (baseModifiedTexts.has(p)) {
        addOfficeEntryToZip(losslessZip, p, textFilesMap[p], isEpub);
      } else {
        addOfficeEntryToZip(losslessZip, p, entryBytes.get(p), isEpub);
      }
    }
    const losslessBytes = await losslessZip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }
    });

    let bestBytes = losslessBytes.length < originalSize ? losslessBytes : new Uint8Array(arrayBuffer);
    const losslessExtras = [];
    if (dedupMediaCount > 0) losslessExtras.push(`${dedupMediaCount} duplicate image${dedupMediaCount > 1 ? 's' : ''} merged`);
    if (orphanMediaCount > 0) losslessExtras.push(`${orphanMediaCount} unused asset${orphanMediaCount > 1 ? 's' : ''} removed`);
    let outputMode = losslessBytes.length < originalSize
      ? (losslessExtras.length > 0
        ? `Lossless ${fileInfo.label} optimization (${losslessExtras.join(', ')})`
        : `Lossless ${fileInfo.label} DEFLATE compression`)
      : `Original ${fileInfo.label} (already compact)`;

    const imagePaths = allPaths.filter((p) => {
      if (!mediaRe.test(p)) return false;
      if (/^docProps\/thumbnail\./i.test(p)) return false;
      return true;
    });

    if (bestBytes.length <= targetBytes || !strictTarget || imagePaths.length === 0 || isCancelled()) {
      return {
        bytes: bestBytes,
        outputExt: fileInfo.ext,
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    // Step 2: Decode embedded media once and binary-search crisp, quality-protected image optimization
    onProgress(`Analyzing ${imagePaths.length} embedded media asset(s)...`, 30);
    const decodedMedia = [];
    for (const p of imagePaths) {
      if (isCancelled()) return null;
      try {
        const raw = entryBytes.get(p);
        const ext = core.getExtension(p);
        const img = await decodeImageBytes(raw, core.getMimeTypeForExtension(ext));
        const srcW = Math.max(1, img.naturalWidth || img.width || 1);
        const srcH = Math.max(1, img.naturalHeight || img.height || 1);
        const hasAlpha = (ext === 'png' || ext === 'webp') ? detectImageAlpha(img) : false;
        // Small logos/icons (<= 440px) keep 100% pixel resolution so logos never get blurry
        const isSmallLogo = Math.max(srcW, srcH) <= 440;
        decodedMedia.push({ path: p, ext, raw, img, srcW, srcH, hasAlpha, isSmallLogo });
      } catch {
        // Keep unreadable/exotic media untouched
      }
    }

    if (decodedMedia.length === 0) {
      return {
        bytes: bestBytes,
        outputExt: fileInfo.ext,
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    const mediaPathSet = new Set(decodedMedia.map((m) => m.path));
    const allPathsLowerSet = new Set(allPaths.map((p) => p.toLowerCase()));
    const staticBinaryFiles = new Map();
    const textFilesRaw = new Map();
    for (const p of allPaths) {
      if (mediaPathSet.has(p)) continue;
      if (p.endsWith('.rels') || p === '[Content_Types].xml') {
        textFilesRaw.set(p, entryBytes.get(p));
      } else {
        staticBinaryFiles.set(p, entryBytes.get(p));
      }
    }

    // Prefer .jpeg if [Content_Types].xml already declares Extension="jpeg" (PowerPoint standard)
    const ctXml = textFilesMap['[Content_Types].xml'] || '';
    const preferredJpegExt = /<Default\b[^>]*\bExtension="jpeg"/i.test(ctXml) && !/<Default\b[^>]*\bExtension="jpg"/i.test(ctXml)
      ? 'jpeg'
      : 'jpg';

    // Pre-check which OOXML media paths are cleanly referenced in .rels so we never orphan a file
    const relsReferencedPaths = new Set();
    if (isOoxml) {
      for (const media of decodedMedia) {
        if (!/^(?:ppt|word|xl)\/media\//i.test(media.path)) continue;
        const probePath = media.path.replace(/\.(?:png|bmp)$/i, `.${preferredJpegExt}`);
        if (probePath === media.path) continue;
        const probeChanges = core.rewriteOoxmlImageRefs(textFilesMap, media.path, probePath);
        const touchedAnyRels = Object.keys(probeChanges).some((k) => k.endsWith('.rels'));
        if (touchedAnyRels) {
          relsReferencedPaths.add(media.path);
        }
      }
    }

    async function buildOfficeArchiveAtIndex(idx) {
      const level = core.getOfficeImageLevel(idx / 100);
      const outZip = new JSZip();
      const workingTexts = { ...textFilesMap };
      const modifiedTextPaths = new Set(baseModifiedTexts);
      const usedPathsLower = new Set(allPathsLowerSet);

      if (isEpub && staticBinaryFiles.has('mimetype')) {
        addOfficeEntryToZip(outZip, 'mimetype', staticBinaryFiles.get('mimetype'), true);
      }

      staticBinaryFiles.forEach((data, p) => {
        if (isEpub && p === 'mimetype') return;
        addOfficeEntryToZip(outZip, p, data, isEpub);
      });

      for (const media of decodedMedia) {
        // Protect small logos/icons at 100% original pixel resolution; keep large images sharp (>= 360px floor)
        let effectiveScale = media.isSmallLogo ? 1 : level.scale;
        if (!media.isSmallLogo && effectiveScale < 1) {
          const maxSide = Math.max(media.srcW, media.srcH);
          const minAllowedScale = Math.min(1, 360 / maxSide);
          effectiveScale = Math.max(effectiveScale, minAllowedScale);
        }
        const effectiveQuality = media.isSmallLogo
          ? Math.max(level.quality, 0.78)
          : level.quality;

        const canConvertPngToJpg =
          isOoxml &&
          (media.ext === 'png' || media.ext === 'bmp') &&
          !media.hasAlpha &&
          level.convertOpaquePng &&
          relsReferencedPaths.has(media.path);

        let encodedBytes = media.raw;
        let outPath = media.path;

        if (media.ext === 'jpg' || media.ext === 'jpeg') {
          const jpgOut = encodeImageOnCanvas(media.img, {
            scale: effectiveScale,
            quality: effectiveQuality,
            mimeType: 'image/jpeg',
            fillWhite: true
          });
          if (jpgOut.length < encodedBytes.length) {
            encodedBytes = jpgOut;
          }
        } else if (media.ext === 'webp') {
          const webpOut = encodeImageOnCanvas(media.img, {
            scale: effectiveScale,
            quality: effectiveQuality,
            mimeType: 'image/webp',
            fillWhite: false
          });
          if (webpOut.length < encodedBytes.length) {
            encodedBytes = webpOut;
          }
        } else {
          // PNG / BMP: try crisp palette-quantized PNG-8 (preserves full resolution + 8-bit alpha!)
          const pngColors = media.isSmallLogo ? Math.max(128, level.pngColors || 256) : (level.pngColors || 256);
          const qPng = await encodeQuantizedPngOnCanvas(media.img, {
            scale: effectiveScale,
            maxColors: pngColors
          });
          if (qPng && qPng.length < encodedBytes.length) {
            encodedBytes = qPng;
          }
          // Also try regular canvas PNG if downscaled and smaller
          if (effectiveScale < 1) {
            const plainPng = encodeImageOnCanvas(media.img, {
              scale: effectiveScale,
              quality: effectiveQuality,
              mimeType: 'image/png',
              fillWhite: false
            });
            if (plainPng.length < encodedBytes.length) {
              encodedBytes = plainPng;
            }
          }
          // For opaque photos/PNGs in OOXML, compare with crisp JPEG and only convert if meaningfully smaller
          if (canConvertPngToJpg) {
            const jpgOut = encodeImageOnCanvas(media.img, {
              scale: effectiveScale,
              quality: effectiveQuality,
              mimeType: 'image/jpeg',
              fillWhite: true
            });
            if (jpgOut.length + 512 < encodedBytes.length) {
              let candidatePath = media.path.replace(/\.(?:png|bmp)$/i, `.${preferredJpegExt}`);
              if (usedPathsLower.has(candidatePath.toLowerCase())) {
                const stem = media.path.replace(/\.(?:png|bmp)$/i, '');
                let suffix = 1;
                while (usedPathsLower.has(`${stem}_opt${suffix}.${preferredJpegExt}`.toLowerCase())) {
                  suffix++;
                }
                candidatePath = `${stem}_opt${suffix}.${preferredJpegExt}`;
              }
              encodedBytes = jpgOut;
              outPath = candidatePath;
            }
          }
        }

        if (encodedBytes.length < media.raw.length) {
          if (outPath !== media.path) {
            const patched = core.rewriteOoxmlImageRefs(workingTexts, media.path, outPath);
            const patchedAnyRels = Object.keys(patched).some((k) => k.endsWith('.rels'));
            if (patchedAnyRels) {
              usedPathsLower.add(outPath.toLowerCase());
              Object.keys(patched).forEach((k) => {
                workingTexts[k] = patched[k];
                modifiedTextPaths.add(k);
              });
              addOfficeEntryToZip(outZip, outPath, encodedBytes, isEpub);
            } else {
              addOfficeEntryToZip(outZip, media.path, media.raw, isEpub);
            }
          } else {
            addOfficeEntryToZip(outZip, media.path, encodedBytes, isEpub);
          }
        } else {
          addOfficeEntryToZip(outZip, media.path, media.raw, isEpub);
        }
      }

      Object.keys(workingTexts).forEach((p) => {
        if (modifiedTextPaths.has(p)) {
          addOfficeEntryToZip(outZip, p, workingTexts[p], isEpub);
        } else {
          addOfficeEntryToZip(outZip, p, textFilesRaw.get(p), isEpub);
        }
      });

      return await outZip.generateAsync({
        type: 'uint8array',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 }
      });
    }

    const searchRes = await core.searchBestUnderTarget({
      minIndex: 0,
      maxIndex: 100,
      targetBytes,
      maxIterations: 7,
      isCancelled,
      evaluate: async (idx, iter, totalIters) => {
        onProgress(
          `Optimizing ${fileInfo.label} media while preserving clarity (${iter}/${totalIters})...`,
          35 + Math.round((iter / totalIters) * 58)
        );
        const bytes = await buildOfficeArchiveAtIndex(idx);
        return { bytes: bytes.length, payload: bytes };
      }
    });

    if (searchRes.payload && searchRes.payload.length < bestBytes.length) {
      bestBytes = searchRes.payload;
      outputMode = searchRes.metTarget
        ? `Sharp media + DEFLATE optimization (${fileInfo.label} preserved)`
        : `Quality-safe minimum reached (crisp text & clear images preserved)`;
    } else if (bestBytes.length > targetBytes) {
      outputMode = 'Quality-safe minimum reached (crisp text & clear images preserved)';
    }

    return {
      bytes: bestBytes,
      outputExt: fileInfo.ext,
      outputMode,
      targetMet: bestBytes.length <= targetBytes
    };
  }

  /**
   * Pad an Office package (.pptx, .docx, .xlsx, .odp, .odt, .ods, .epub) to exact targetBytes
   * using 100% OPC-native in-part padding (STORE-compressed JPEG COM segment, PNG tEXt chunk,
   * or trailing XML comment) with ZERO ZIP comments and ZERO synthetic/mismatched extra fields,
   * so Microsoft PowerPoint, Word, and Excel open the file cleanly with zero repair prompts.
   */
  async function padOfficePackageToExactBytes(officeBytes, targetBytes, ext) {
    if (!officeBytes || officeBytes.length >= targetBytes) return officeBytes;
    const isEpub = ext === 'epub';
    try {
      const srcZip = await JSZip.loadAsync(officeBytes.slice(0));
      const allPaths = Object.keys(srcZip.files).filter((p) => !srcZip.files[p].dir);
      if (isEpub) {
        const mIdx = allPaths.indexOf('mimetype');
        if (mIdx > 0) {
          allPaths.splice(mIdx, 1);
          allPaths.unshift('mimetype');
        }
      }

      // Pick the cleanest native pad carrier:
      // 1) Embedded JPEG in media/Pictures  2) Embedded PNG  3) docProps/thumbnail.jpeg  4) [Content_Types].xml
      const jpgCandidates = allPaths.filter((p) => /\.(?:jpe?g)$/i.test(p) && !/^docProps\/thumbnail\./i.test(p));
      const pngCandidates = allPaths.filter((p) => /\.png$/i.test(p) && !/^docProps\/thumbnail\./i.test(p));
      const thumbJpg = allPaths.find((p) => /^docProps\/thumbnail\.jpe?g$/i.test(p));
      const xmlFallback = allPaths.find((p) => p === '[Content_Types].xml' || p === 'META-INF/manifest.xml');

      let carrierPath = null;
      let carrierKind = null;
      if (jpgCandidates.length > 0) {
        carrierPath = jpgCandidates[0];
        carrierKind = 'jpg';
      } else if (pngCandidates.length > 0) {
        carrierPath = pngCandidates[0];
        carrierKind = 'png';
      } else if (thumbJpg) {
        carrierPath = thumbJpg;
        carrierKind = 'jpg';
      } else if (xmlFallback) {
        carrierPath = xmlFallback;
        carrierKind = 'xml';
      }
      if (!carrierPath) return officeBytes;

      const entries = new Map();
      for (const p of allPaths) {
        entries.set(p, await srcZip.files[p].async('uint8array'));
      }
      const origCarrier = entries.get(carrierPath);

      const rebuildWithCarrier = async (carrierBytes) => {
        const outZip = new JSZip();
        for (const p of allPaths) {
          if (p === carrierPath) {
            outZip.file(p, carrierBytes, { compression: 'STORE', createFolders: false });
          } else {
            addOfficeEntryToZip(outZip, p, entries.get(p), isEpub);
          }
        }
        return await outZip.generateAsync({
          type: 'uint8array',
          compression: 'DEFLATE',
          compressionOptions: { level: 9 }
        });
      };

      // Probe base size with carrier stored uncompressed
      const baseBytes = await rebuildWithCarrier(origCarrier);
      const needed = targetBytes - baseBytes.length;
      if (needed === 0) return baseBytes;
      if (needed < 0) return officeBytes;

      let paddedCarrier = null;
      const desiredCarrierLen = origCarrier.length + needed;
      if (carrierKind === 'jpg') {
        paddedCarrier = core.padJpegToExactBytes(origCarrier, desiredCarrierLen);
      } else if (carrierKind === 'png') {
        paddedCarrier = core.padPngToExactBytes(origCarrier, desiredCarrierLen);
      } else if (carrierKind === 'xml') {
        paddedCarrier = core.padTextToExactBytes(origCarrier, desiredCarrierLen, 'xml');
      }

      if (!paddedCarrier || paddedCarrier.length !== desiredCarrierLen) {
        return officeBytes;
      }

      const finalBytes = await rebuildWithCarrier(paddedCarrier);
      if (finalBytes.length === targetBytes) {
        return finalBytes;
      }
    } catch {
      // Never return a corrupted Office archive — fall back safely to clean compressed bytes
    }
    return officeBytes;
  }

  // ─────────────────────────────────────────────────────────────
  // 3. Image Compression (.jpg, .jpeg, .png, .webp, .bmp, .gif, .avif)
  // ─────────────────────────────────────────────────────────────
  async function compressImageFile(file, arrayBuffer, fileInfo, options) {
    const {
      targetBytes,
      strictTarget,
      outputFormat = 'auto',
      allowSizeIncrease = false,
      onProgress,
      isCancelled
    } = options;
    const originalBytes = new Uint8Array(arrayBuffer);

    onProgress(`Decoding ${fileInfo.label} image...`, 15);
    const img = await decodeImageBytes(originalBytes, file.type || core.getMimeTypeForExtension(fileInfo.ext));
    const hasAlpha = (fileInfo.ext === 'png' || fileInfo.ext === 'webp' || fileInfo.ext === 'gif' || fileInfo.ext === 'avif')
      ? detectImageAlpha(img)
      : false;

    const nativeMime = fileInfo.ext === 'webp'
      ? 'image/webp'
      : (fileInfo.ext === 'jpg' || fileInfo.ext === 'jpeg')
        ? 'image/jpeg'
        : 'image/png';
    const nativeExt = nativeMime === 'image/webp' ? 'webp' : nativeMime === 'image/jpeg' ? 'jpg' : 'png';

    const requestedFormat = String(outputFormat || 'auto').toLowerCase();
    const forcedMime = requestedFormat === 'jpg' || requestedFormat === 'jpeg'
      ? 'image/jpeg'
      : requestedFormat === 'webp'
        ? 'image/webp'
        : requestedFormat === 'png'
          ? 'image/png'
          : null;
    const primaryMime = forcedMime || nativeMime;
    const primaryExt = primaryMime === 'image/webp' ? 'webp' : primaryMime === 'image/jpeg' ? 'jpg' : 'png';

    // When original is already <= targetBytes and no format conversion was explicitly requested,
    // keep the crisp original untouched (no unnecessary re-encoding or bloat).
    if (!forcedMime && originalBytes.length <= targetBytes) {
      if (allowSizeIncrease && originalBytes.length < targetBytes) {
        const ext = String(fileInfo.ext || nativeExt).toLowerCase();
        const canPadNative = ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp' || ext === 'gif';
        if (canPadNative) {
          return {
            bytes: originalBytes,
            outputExt: ext,
            outputMode: 'Original quality preserved (size increased to target)',
            targetMet: true
          };
        }
        // For formats without native metadata padding (e.g. BMP, AVIF) in 'auto' mode,
        // encode losslessly at full resolution to PNG so exact target padding succeeds cleanly.
        if (requestedFormat === 'auto') {
          onProgress('Encoding at full quality to match target size...', 55);
          const losslessPng = encodeImageOnCanvas(img, {
            scale: 1,
            quality: 1,
            mimeType: 'image/png',
            fillWhite: false
          });
          if (losslessPng && losslessPng.length <= targetBytes) {
            return {
              bytes: losslessPng,
              outputExt: 'png',
              outputMode: 'Full-resolution PNG (size increased to target)',
              targetMet: true
            };
          }
        }
      }
      return {
        bytes: originalBytes,
        outputExt: fileInfo.ext || nativeExt,
        outputMode: 'Original image (already within target size)',
        targetMet: true
      };
    }

    // When increasing size with an explicit format conversion, preserve 100% resolution & max quality
    // without running lossy compression search unless the full-quality conversion itself exceeds targetBytes.
    if (allowSizeIncrease && forcedMime && originalBytes.length < targetBytes) {
      onProgress(`Encoding full-quality ${primaryExt.toUpperCase()} for target size...`, 55);
      const maxQualityBytes = encodeImageOnCanvas(img, {
        scale: 1,
        quality: 0.96,
        mimeType: primaryMime,
        fillWhite: primaryMime === 'image/jpeg'
      });
      if (maxQualityBytes && maxQualityBytes.length <= targetBytes) {
        return {
          bytes: maxQualityBytes,
          outputExt: primaryExt,
          outputMode: `Full-quality ${primaryExt.toUpperCase()} (size increased to target)`,
          targetMet: true
        };
      }
    }

    let bestBytes = originalBytes;
    let bestExt = fileInfo.ext || nativeExt;
    let outputMode = 'Original image (already compact)';

    // In 'auto' mode for PNGs, only search high-resolution PNG-8 (idx >= 38 => scale >= 0.80)
    // so crisp logos/screenshots stay sharp .png, while full-color photographic PNGs (e.g. 2.4 MB -> 200 KB)
    // seamlessly fall through to crisp full-resolution JPEG/WebP instead of getting crushed down to 18% scale!
    const allowAutoFallback = requestedFormat === 'auto' && primaryMime === 'image/png';
    const primaryMinIndex = allowAutoFallback ? 38 : 0;

    const primaryRes = await core.searchBestUnderTarget({
      minIndex: primaryMinIndex,
      maxIndex: 100,
      targetBytes,
      maxIterations: 9,
      isCancelled,
      evaluate: async (idx, iter, totalIters) => {
        onProgress(
          `Compressing as ${primaryExt.toUpperCase()} (${iter}/${totalIters})...`,
          20 + Math.round((iter / totalIters) * 48)
        );
        const level = core.getImageCompressionLevel(idx / 100);
        if (primaryMime === 'image/png') {
          const maxColors = idx >= 78 ? 256 : idx >= 52 ? 160 : idx >= 26 ? 96 : 64;
          const qPng = await encodeQuantizedPngOnCanvas(img, { scale: level.scale, maxColors });
          const plainPng = encodeImageOnCanvas(img, {
            scale: level.scale,
            quality: level.quality,
            mimeType: 'image/png',
            fillWhite: false
          });
          const best = (qPng && qPng.length < plainPng.length) ? qPng : plainPng;
          return { bytes: best.length, payload: best };
        }
        const out = encodeImageOnCanvas(img, {
          scale: level.scale,
          quality: level.quality,
          mimeType: primaryMime,
          fillWhite: primaryMime === 'image/jpeg'
        });
        return { bytes: out.length, payload: out };
      }
    });

    if (primaryRes.payload && (forcedMime || primaryRes.payload.length < bestBytes.length)) {
      bestBytes = primaryRes.payload;
      bestExt = primaryExt;
      outputMode = primaryMime === 'image/png'
        ? 'Smart PNG-8 high-resolution compression (transparency preserved)'
        : `Smart ${primaryExt.toUpperCase()} target-size compression`;
    }

    // If PNG/BMP/GIF in 'auto' mode couldn't meet targetBytes at high-res PNG-8,
    // use crisp full-resolution WebP (if transparent and browser supports WebP encoding) or JPEG to hit exact target cleanly!
    if (strictTarget && allowAutoFallback && bestBytes.length > targetBytes && !isCancelled()) {
      let supportsWebpEncode = false;
      if (hasAlpha) {
        try {
          const probe = document.createElement('canvas');
          probe.width = 1;
          probe.height = 1;
          supportsWebpEncode = probe.toDataURL('image/webp').startsWith('data:image/webp');
          probe.width = 0;
          probe.height = 0;
        } catch {
          supportsWebpEncode = false;
        }
      }
      const fallbackMime = (hasAlpha && supportsWebpEncode) ? 'image/webp' : 'image/jpeg';
      const fallbackExt = fallbackMime === 'image/webp' ? 'webp' : 'jpg';
      const fallbackRes = await core.searchBestUnderTarget({
        minIndex: 0,
        maxIndex: 100,
        targetBytes,
        maxIterations: 9,
        isCancelled,
        evaluate: async (idx, iter, totalIters) => {
          onProgress(
            `Optimizing as high-res ${fallbackExt.toUpperCase()} (${iter}/${totalIters})...`,
            70 + Math.round((iter / totalIters) * 26)
          );
          const level = core.getImageCompressionLevel(idx / 100);
          const out = encodeImageOnCanvas(img, {
            scale: level.scale,
            quality: level.quality,
            mimeType: fallbackMime,
            fillWhite: fallbackMime === 'image/jpeg'
          });
          return { bytes: out.length, payload: out };
        }
      });

      if (fallbackRes.payload && fallbackRes.payload.length < bestBytes.length) {
        bestBytes = fallbackRes.payload;
        bestExt = fallbackExt;
        outputMode = fallbackMime === 'image/webp'
          ? 'Auto-converted to crisp WebP to reach target size (transparency preserved)'
          : 'Auto-converted to crisp JPEG to reach target size at high resolution';
      }
    }

    return {
      bytes: bestBytes,
      outputExt: bestExt,
      outputMode,
      targetMet: bestBytes.length <= targetBytes
    };
  }

  // ─────────────────────────────────────────────────────────────
  // 4. SVG & Text/Data/Code Compression
  // ─────────────────────────────────────────────────────────────
  async function compressTextOrSvgFile(file, arrayBuffer, fileInfo, options) {
    const { targetBytes, strictTarget, onProgress } = options;
    const originalBytes = new Uint8Array(arrayBuffer);

    onProgress(`Optimizing ${fileInfo.label} text structure...`, 35);
    const decoded = new TextDecoder('utf-8').decode(originalBytes);
    const minified = core.minifyTextAsset(decoded, fileInfo.ext);
    const minBytes = new TextEncoder().encode(minified);

    let bestBytes = minBytes.length < originalBytes.length ? minBytes : originalBytes;
    let bestExt = fileInfo.ext;
    let outputMode = minBytes.length < originalBytes.length
      ? `${fileInfo.label} minification`
      : 'Original file (already compact)';

    if (bestBytes.length <= targetBytes || !strictTarget) {
      return {
        bytes: bestBytes,
        outputExt: bestExt,
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    // High-ratio DEFLATE archive for large text/JSON/CSV/SVG files
    onProgress('Applying high-ratio DEFLATE archive compression...', 75);
    const zip = new JSZip();
    zip.file(file.name, bestBytes);
    const zipped = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }
    });

    if (zipped.length < bestBytes.length) {
      bestBytes = zipped;
      bestExt = 'zip';
      outputMode = 'Minified + DEFLATE level-9 archive (.zip)';
    }

    return {
      bytes: bestBytes,
      outputExt: bestExt,
      outputMode,
      targetMet: bestBytes.length <= targetBytes
    };
  }

  // ─────────────────────────────────────────────────────────────
  // 5. ZIP & Any Other File Compression
  // ─────────────────────────────────────────────────────────────
  async function compressZipOrOtherFile(file, arrayBuffer, fileInfo, options) {
    const { targetBytes, strictTarget, onProgress, isCancelled } = options;
    const originalBytes = new Uint8Array(arrayBuffer);

    if (fileInfo.kind === 'zip') {
      onProgress('Re-compressing ZIP archive at maximum DEFLATE...', 30);
      const srcZip = await JSZip.loadAsync(arrayBuffer.slice(0));
      const allPaths = Object.keys(srcZip.files).filter((p) => !srcZip.files[p].dir);
      const repackedZip = new JSZip();
      for (const p of allPaths) {
        if (isCancelled()) return null;
        repackedZip.file(p, await srcZip.files[p].async('uint8array'));
      }
      const repacked = await repackedZip.generateAsync({
        type: 'uint8array',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 }
      });

      let bestBytes = repacked.length < originalBytes.length ? repacked : originalBytes;
      let outputMode = repacked.length < originalBytes.length
        ? 'Maximum DEFLATE level-9 ZIP re-compression'
        : 'Original ZIP (already maximally compressed)';

      // If still over target and strictTarget, optimize any raster images inside the ZIP
      const imagePaths = allPaths.filter((p) => /\.(?:jpe?g|png|webp|bmp)$/i.test(p));
      if (strictTarget && bestBytes.length > targetBytes && imagePaths.length > 0 && !isCancelled()) {
        const decodedImages = [];
        for (const p of imagePaths) {
          try {
            const raw = await srcZip.files[p].async('uint8array');
            const ext = core.getExtension(p);
            const img = await decodeImageBytes(raw, core.getMimeTypeForExtension(ext));
            decodedImages.push({ path: p, ext, raw, img });
          } catch {
            // Skip unreadable image
          }
        }

        if (decodedImages.length > 0) {
          const imgPathSet = new Set(decodedImages.map((d) => d.path));
          const otherEntries = new Map();
          for (const p of allPaths) {
            if (!imgPathSet.has(p)) {
              otherEntries.set(p, await srcZip.files[p].async('uint8array'));
            }
          }

          const res = await core.searchBestUnderTarget({
            minIndex: 0,
            maxIndex: 100,
            targetBytes,
            maxIterations: 6,
            isCancelled,
            evaluate: async (idx, iter, totalIters) => {
              onProgress(`Optimizing images inside ZIP (${iter}/${totalIters})...`, 40 + Math.round((iter / totalIters) * 52));
              const level = core.getImageCompressionLevel(idx / 100);
              const outZip = new JSZip();
              otherEntries.forEach((data, p) => outZip.file(p, data));
              for (const item of decodedImages) {
                const mime = item.ext === 'png' ? 'image/png' : item.ext === 'webp' ? 'image/webp' : 'image/jpeg';
                const encoded = encodeImageOnCanvas(item.img, {
                  scale: level.scale,
                  quality: level.quality,
                  mimeType: mime,
                  fillWhite: mime === 'image/jpeg'
                });
                outZip.file(item.path, encoded.length < item.raw.length ? encoded : item.raw);
              }
              const bytes = await outZip.generateAsync({
                type: 'uint8array',
                compression: 'DEFLATE',
                compressionOptions: { level: 9 }
              });
              return { bytes: bytes.length, payload: bytes };
            }
          });

          if (res.payload && res.payload.length < bestBytes.length) {
            bestBytes = res.payload;
            outputMode = 'ZIP DEFLATE-9 + embedded image optimization';
          }
        }
      }

      return {
        bytes: bestBytes,
        outputExt: 'zip',
        outputMode,
        targetMet: bestBytes.length <= targetBytes
      };
    }

    // Arbitrary file (legacy .doc, .ppt, .xls, binary, etc.): pack at maximum DEFLATE level 9
    onProgress(`Compressing ${fileInfo.label} into high-ratio archive...`, 50);
    const zip = new JSZip();
    zip.file(file.name, originalBytes);
    const zipped = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }
    });

    if (zipped.length < originalBytes.length) {
      return {
        bytes: zipped,
        outputExt: 'zip',
        outputMode: 'Lossless DEFLATE level-9 archive (.zip)',
        targetMet: zipped.length <= targetBytes
      };
    }

    return {
      bytes: originalBytes,
      outputExt: fileInfo.ext,
      outputMode: 'Original file (format already uses built-in compression)',
      targetMet: originalBytes.length <= targetBytes
    };
  }

  async function applyExactTargetSize(outcome, originalSize, options) {
    if (!outcome || !outcome.bytes) return outcome;
    const { targetBytes, exactTarget, allowSizeIncrease = false, onProgress, isCancelled } = options;
    if (!exactTarget || !targetBytes || isCancelled()) return outcome;
    if (outcome.bytes.length >= targetBytes || (!allowSizeIncrease && originalSize <= targetBytes)) return outcome;

    const ext = String(outcome.outputExt || '').toLowerCase();
    onProgress('Matching exact target file size...', 96);

    let padded = outcome.bytes;
    if (ext === 'pdf') {
      padded = await padPdfToExactBytes(outcome.bytes, targetBytes);
    } else if (
      ext === 'pptx' || ext === 'docx' || ext === 'xlsx' ||
      ext === 'odp' || ext === 'odt' || ext === 'ods' || ext === 'epub'
    ) {
      padded = await padOfficePackageToExactBytes(outcome.bytes, targetBytes, ext);
    } else if (ext === 'zip') {
      padded = core.padZipToExactBytes(outcome.bytes, targetBytes);
    } else if (ext === 'jpg' || ext === 'jpeg') {
      padded = core.padJpegToExactBytes(outcome.bytes, targetBytes);
    } else if (ext === 'png') {
      padded = core.padPngToExactBytes(outcome.bytes, targetBytes);
    } else if (ext === 'webp') {
      padded = core.padWebpToExactBytes(outcome.bytes, targetBytes);
    } else if (ext === 'gif') {
      padded = core.padGifToExactBytes(outcome.bytes, targetBytes);
    } else if (
      ext === 'svg' || ext === 'json' || ext === 'xml' || ext === 'html' ||
      ext === 'htm' || ext === 'css' || ext === 'js' || ext === 'txt' ||
      ext === 'csv' || ext === 'md' || ext === 'log'
    ) {
      padded = core.padTextToExactBytes(outcome.bytes, targetBytes, ext);
    }

    return {
      ...outcome,
      bytes: padded,
      exactMatched: padded.length === targetBytes,
      targetMet: padded.length <= targetBytes
    };
  }

  async function compressAnyFile(file, arrayBuffer, options) {
    const fileInfo = core.classifyFile(file.name, file.type);
    const originalSize = arrayBuffer.byteLength;
    let outcome;
    if (fileInfo.kind === 'pdf') {
      outcome = await compressPdfFile(file, arrayBuffer, options);
    } else if (fileInfo.kind === 'office') {
      outcome = await compressOfficeFile(file, arrayBuffer, fileInfo, options);
    } else if (fileInfo.kind === 'image') {
      outcome = await compressImageFile(file, arrayBuffer, fileInfo, options);
    } else if (fileInfo.kind === 'svg' || fileInfo.kind === 'text') {
      outcome = await compressTextOrSvgFile(file, arrayBuffer, fileInfo, options);
    } else {
      outcome = await compressZipOrOtherFile(file, arrayBuffer, fileInfo, options);
    }
    if (!outcome) return null;
    if (outcome.outputExt === 'pdf') {
      return {
        ...outcome,
        exactMatched: outcome.bytes.length === options.targetBytes
      };
    }
    return await applyExactTargetSize(outcome, originalSize, options);
  }

  root.FileCompressorEngine = {
    compressAnyFile,
    padPdfToExactBytes
  };
})(typeof window !== 'undefined' ? window : globalThis);
