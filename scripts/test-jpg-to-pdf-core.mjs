#!/usr/bin/env node
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';

const require = createRequire(import.meta.url);
const core = require('../src/js/jpg-to-pdf-core.js');

// Minimal valid 1x1 baseline JPEG (gray/YCbCr)
const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

// Minimal valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeExifApp1(orientation, littleEndian = true, extraPaddingBytes = 0) {
  // Exif\0\0 (6) + TIFF header (8) + IFD count (2) + 1 entry (12) + next IFD (4) = 32 bytes payload
  const payloadLen = 32 + extraPaddingBytes;
  const segLen = payloadLen + 2;
  const buf = new Uint8Array(2 + segLen);
  buf[0] = 0xff;
  buf[1] = 0xe1;
  buf[2] = (segLen >> 8) & 0xff;
  buf[3] = segLen & 0xff;
  // "Exif\0\0"
  buf[4] = 0x45; buf[5] = 0x78; buf[6] = 0x69; buf[7] = 0x66; buf[8] = 0x00; buf[9] = 0x00;
  const t = 10;
  if (littleEndian) {
    buf[t] = 0x49; buf[t + 1] = 0x49; // II
    buf[t + 2] = 0x2a; buf[t + 3] = 0x00;
    buf[t + 4] = 0x08; buf[t + 5] = 0x00; buf[t + 6] = 0x00; buf[t + 7] = 0x00; // IFD offset 8
    buf[t + 8] = 0x01; buf[t + 9] = 0x00; // 1 entry
    buf[t + 10] = 0x12; buf[t + 11] = 0x01; // tag 0x0112
    buf[t + 12] = 0x03; buf[t + 13] = 0x00; // SHORT
    buf[t + 14] = 0x01; buf[t + 15] = 0x00; buf[t + 16] = 0x00; buf[t + 17] = 0x00; // count 1
    buf[t + 18] = orientation & 0xff; buf[t + 19] = 0x00;
  } else {
    buf[t] = 0x4d; buf[t + 1] = 0x4d; // MM
    buf[t + 2] = 0x00; buf[t + 3] = 0x2a;
    buf[t + 4] = 0x00; buf[t + 5] = 0x00; buf[t + 6] = 0x00; buf[t + 7] = 0x08;
    buf[t + 8] = 0x00; buf[t + 9] = 0x01;
    buf[t + 10] = 0x01; buf[t + 11] = 0x12;
    buf[t + 12] = 0x00; buf[t + 13] = 0x03;
    buf[t + 14] = 0x00; buf[t + 15] = 0x00; buf[t + 16] = 0x00; buf[t + 17] = 0x01;
    buf[t + 18] = 0x00; buf[t + 19] = orientation & 0xff;
  }
  return buf;
}

function makeCommentSegment(size) {
  const segLen = size + 2;
  const buf = new Uint8Array(2 + segLen);
  buf[0] = 0xff;
  buf[1] = 0xfe;
  buf[2] = (segLen >> 8) & 0xff;
  buf[3] = segLen & 0xff;
  buf.fill(0x41, 4);
  return buf;
}

function injectJpegSegments(baseJpeg, segments) {
  const parts = [baseJpeg.subarray(0, 2), ...segments, baseJpeg.subarray(2)];
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function injectPngTextChunk(basePng, keyword, payloadLength) {
  const typeBytes = Buffer.from('tEXt', 'ascii');
  const data = Buffer.alloc(keyword.length + 1 + payloadLength, 0x58);
  data.write(keyword, 0, 'ascii');
  data[keyword.length] = 0;
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  // Insert right after IHDR (8 signature + 25 IHDR = 33)
  return new Uint8Array(Buffer.concat([Buffer.from(basePng.subarray(0, 33)), chunk, Buffer.from(basePng.subarray(33))]));
}

test('detectImageFormat distinguishes JPEG, PNG, WebP, and unknown bytes', () => {
  const jpg = new Uint8Array(Buffer.from(TINY_JPEG_BASE64, 'base64'));
  const png = new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64'));
  const webp = new Uint8Array(Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'binary'));
  assert.equal(core.detectImageFormat(jpg), 'jpeg');
  assert.equal(core.detectImageFormat(png), 'png');
  assert.equal(core.detectImageFormat(webp), 'webp');
  assert.equal(core.detectImageFormat(new Uint8Array([1, 2, 3])), 'unknown');
});

test('optimizeJpegLosslessly reads EXIF orientation (LE & BE), strips metadata bloat, and embeds cleanly in pdf-lib', async () => {
  const baseJpg = new Uint8Array(Buffer.from(TINY_JPEG_BASE64, 'base64'));
  const bloatedLE = injectJpegSegments(baseJpg, [makeExifApp1(6, true, 4096), makeCommentSegment(1024)]);
  const resLE = core.optimizeJpegLosslessly(bloatedLE);

  assert.equal(resLE.orientation, 6);
  assert.equal(resLE.rotationCW, 90);
  assert.equal(resLE.mirrored, false);
  assert.equal(resLE.canDirectEmbed, true);
  assert.equal(resLE.stripped, true);
  assert.ok(resLE.savedBytes > 5000, `Expected >5000 bytes saved, got ${resLE.savedBytes}`);
  assert.ok(resLE.optimizedSize <= baseJpg.length, 'Stripped JPEG should be no larger than clean base JPEG');

  // Verify big-endian EXIF orientation 8 (270 CW)
  const bloatedBE = injectJpegSegments(baseJpg, [makeExifApp1(8, false, 200)]);
  const resBE = core.optimizeJpegLosslessly(bloatedBE);
  assert.equal(resBE.orientation, 8);
  assert.equal(resBE.rotationCW, 270);
  assert.equal(resBE.canDirectEmbed, true);

  // Verify mirrored orientation (5) forces canvas fallback
  const mirrored = injectJpegSegments(baseJpg, [makeExifApp1(5, true, 0)]);
  const resMirrored = core.optimizeJpegLosslessly(mirrored);
  assert.equal(resMirrored.mirrored, true);
  assert.equal(resMirrored.canDirectEmbed, false);

  // Verify stripped JPEG embeds losslessly in pdf-lib with smaller PDF size than bloated original
  const pdfDoc = await PDFDocument.create();
  const embedded = await pdfDoc.embedJpg(resLE.bytes);
  assert.equal(embedded.width, 1);
  assert.equal(embedded.height, 1);
  const page = pdfDoc.addPage([595.28, 841.89]);
  page.drawImage(embedded, { x: 0, y: 0, width: 100, height: 100 });
  const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
  assert.ok(pdfBytes.length < bloatedLE.length, `PDF (${pdfBytes.length}B) should be smaller than metadata-heavy JPEG (${bloatedLE.length}B)`);
});

test('optimizePngLosslessly strips ancillary tEXt bloat while keeping PNG lossless and pdf-lib embeddable', async () => {
  const basePng = new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64'));
  const bloatedPng = injectPngTextChunk(basePng, 'Software', 4096);
  const res = core.optimizePngLosslessly(bloatedPng);

  assert.equal(res.width, 1);
  assert.equal(res.height, 1);
  assert.equal(res.canDirectEmbed, true);
  assert.equal(res.stripped, true);
  assert.ok(res.savedBytes >= 4096);
  assert.equal(res.optimizedSize, basePng.length);

  const pdfDoc = await PDFDocument.create();
  const embedded = await pdfDoc.embedPng(res.bytes);
  assert.equal(embedded.width, 1);
  assert.equal(embedded.height, 1);
});

test('chooseBestImagePayload enforces never-bloat selection', () => {
  const small = { format: 'jpeg', bytes: new Uint8Array(1000) };
  const large = { format: 'jpeg', bytes: new Uint8Array(3500) };
  assert.equal(core.chooseBestImagePayload(small, large), small);
  assert.equal(core.chooseBestImagePayload(large, small), small);
});

test('computePageDimensions handles A4 default, auto orientation, and fit-to-image', () => {
  const a4Portrait = core.computePageDimensions({ pageSize: 'a4', orientation: 'portrait', imageWidth: 1600, imageHeight: 900 });
  assert.ok(Math.abs(a4Portrait.width - 595.28) < 0.01);
  assert.ok(Math.abs(a4Portrait.height - 841.89) < 0.01);

  const a4AutoLandscape = core.computePageDimensions({ pageSize: 'a4', orientation: 'auto', imageWidth: 1600, imageHeight: 900 });
  assert.ok(Math.abs(a4AutoLandscape.width - 841.89) < 0.01);
  assert.ok(Math.abs(a4AutoLandscape.height - 595.28) < 0.01);

  const fit = core.computePageDimensions({ pageSize: 'fit', orientation: 'auto', imageWidth: 800, imageHeight: 600, margin: 10 });
  assert.equal(fit.width, 620);
  assert.equal(fit.height, 470);
});

test('computeImagePlacement maps 0, 90, 180, and 270 clockwise rotations cleanly into centered page bounds', () => {
  // Raw image 200x100 placed on 400x400 page with 20pt margin (avail 360x360)
  const p0 = core.computeImagePlacement({ pageWidth: 400, pageHeight: 400, rawWidth: 200, rawHeight: 100, rotationCW: 0, margin: 20 });
  assert.equal(p0.rotateDegreesCCW, 0);
  assert.equal(p0.boxW, 360);
  assert.equal(p0.boxH, 180);
  assert.equal(p0.x, 20);
  assert.equal(p0.y, 110);

  // 90 CW: visible becomes 100x200 -> scaled to 180x360 centered at x=110, y=20
  const p90 = core.computeImagePlacement({ pageWidth: 400, pageHeight: 400, rawWidth: 200, rawHeight: 100, rotationCW: 90, margin: 20 });
  assert.equal(p90.rotateDegreesCCW, -90);
  assert.equal(p90.boxX, 110);
  assert.equal(p90.boxY, 20);
  assert.equal(p90.boxW, 180);
  assert.equal(p90.boxH, 360);
  assert.equal(p90.x, 110);
  assert.equal(p90.y, 380); // boxY + boxH

  // 180 CW: visible 200x100 -> x = boxX + boxW, y = boxY + boxH
  const p180 = core.computeImagePlacement({ pageWidth: 400, pageHeight: 400, rawWidth: 200, rawHeight: 100, rotationCW: 180, margin: 20 });
  assert.equal(p180.rotateDegreesCCW, 180);
  assert.equal(p180.x, 380);
  assert.equal(p180.y, 290);

  // 270 CW: visible 100x200 -> x = boxX + boxW, y = boxY
  const p270 = core.computeImagePlacement({ pageWidth: 400, pageHeight: 400, rawWidth: 200, rawHeight: 100, rotationCW: 270, margin: 20 });
  assert.equal(p270.rotateDegreesCCW, 90);
  assert.equal(p270.x, 290);
  assert.equal(p270.y, 20);
});

test('computePreviewSheetLayout reflects orientation, page size, rotation, and margins live', () => {
  // A4 portrait vs landscape flips sheet dimensions
  const a4Port = core.computePreviewSheetLayout({ pageSize: 'a4', orientation: 'portrait', margin: 0, imageWidth: 1600, imageHeight: 900 });
  const a4Land = core.computePreviewSheetLayout({ pageSize: 'a4', orientation: 'landscape', margin: 0, imageWidth: 1600, imageHeight: 900 });
  assert.ok(a4Port.sheetHeight > a4Port.sheetWidth, 'A4 portrait preview sheet must be taller than wide');
  assert.ok(a4Land.sheetWidth > a4Land.sheetHeight, 'A4 landscape preview sheet must be wider than tall');
  assert.equal(a4Port.paddingPx, 0);

  // Fit mode follows image aspect ratio and updates when rotated 90 degrees
  const fitWide = core.computePreviewSheetLayout({ pageSize: 'fit', orientation: 'portrait', margin: 0, imageWidth: 1920, imageHeight: 1080, rotationCW: 0 });
  const fitRotated = core.computePreviewSheetLayout({ pageSize: 'fit', orientation: 'portrait', margin: 0, imageWidth: 1920, imageHeight: 1080, rotationCW: 90 });
  assert.ok(fitWide.sheetWidth > fitWide.sheetHeight, 'Fit preview for 16:9 image must be landscape');
  assert.ok(fitRotated.sheetHeight > fitRotated.sheetWidth, 'Fit preview for 90° rotated 16:9 image must become portrait');

  // Margins visibly increase padding from none -> small -> big
  const mNone = core.computePreviewSheetLayout({ pageSize: 'a4', orientation: 'portrait', margin: core.MARGIN_PRESETS.none, imageWidth: 1000, imageHeight: 1000 });
  const mSmall = core.computePreviewSheetLayout({ pageSize: 'a4', orientation: 'portrait', margin: core.MARGIN_PRESETS.small, imageWidth: 1000, imageHeight: 1000 });
  const mBig = core.computePreviewSheetLayout({ pageSize: 'a4', orientation: 'portrait', margin: core.MARGIN_PRESETS.big, imageWidth: 1000, imageHeight: 1000 });
  assert.equal(mNone.paddingPx, 0);
  assert.ok(mSmall.paddingPx > 0 && mBig.paddingPx > mSmall.paddingPx, `Expected 0 < small(${mSmall.paddingPx}) < big(${mBig.paddingPx})`);
});

test('smart sizing avoids pdf-lib PNG FlateDecode bloat while keeping compact JPEGs lossless', () => {
  // Normal 1920x1080 JPEG at 220 KB (0.11 bpp) stays 100% lossless direct-embed
  assert.equal(core.shouldReencodeJpeg({ width: 1920, height: 1080, byteLength: 220 * 1024 }), false);
  // Huge 4000x3000 camera JPEG or heavy 1.0 bpp JPEG qualifies for compact re-encode check
  assert.equal(core.shouldReencodeJpeg({ width: 4000, height: 3000, byteLength: 900 * 1024 }), true);
  assert.equal(core.shouldReencodeJpeg({ width: 1000, height: 1000, byteLength: 700 * 1024 }), true);

  // RGBA PNG screenshot (450 KB raw PNG -> ~990 KB in pdf-lib) vs 65 KB JPEG -> strongly prefers JPEG
  assert.equal(core.shouldPreferJpegOverPng({ pngByteLength: 450 * 1024, jpegByteLength: 65 * 1024, hasAlphaHeader: true }), true);
  // Tiny 4 KB monochrome PNG vs 22 KB JPEG -> keeps lossless PNG
  assert.equal(core.shouldPreferJpegOverPng({ pngByteLength: 4 * 1024, jpegByteLength: 22 * 1024, hasAlphaHeader: false }), false);
});

