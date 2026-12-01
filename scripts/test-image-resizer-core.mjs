import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../src/js/image-resizer-core.js';

test('presets include 2.5 x 3.50 CM and 4.5 x 2 CM at 200 DPI and 50 KB target', () => {
  assert.equal(core.PRESETS.length, 2);
  assert.equal(core.PRESETS[0].width, 500);
  assert.equal(core.PRESETS[0].height, 610);
  assert.equal(core.PRESETS[0].dpi, 200);
  assert.equal(core.PRESETS[0].targetKB, 50);

  assert.equal(core.PRESETS[1].width, 354);
  assert.equal(core.PRESETS[1].height, 157);
  assert.equal(core.PRESETS[1].dpi, 200);
  assert.equal(core.PRESETS[1].targetKB, 50);
});

test('dimension calculation respects aspect ratio lock and unlock', () => {
  const locked = core.computeDimensionsFromWidth(500, 1000, 800, true);
  assert.deepEqual(locked, { width: 500, height: 400 });

  const unlocked = core.computeDimensionsFromWidth(500, 1000, 800, false);
  assert.deepEqual(unlocked, { width: 500, height: null });

  const fromH = core.computeDimensionsFromHeight(400, 1000, 800, true);
  assert.deepEqual(fromH, { width: 500, height: 400 });
});

test('percentage scaling scales dimensions cleanly and clamps bounds', () => {
  assert.deepEqual(core.computeDimensionsFromPercent(50, 1000, 600), { width: 500, height: 300 });
  assert.deepEqual(core.computeDimensionsFromPercent(200, 500, 400), { width: 1000, height: 800 });
  assert.deepEqual(core.computeDimensionsFromPercent(25, 100, 80), { width: 25, height: 20 });
});

test('computeDrawGeometry center-crops for square and swaps draw dimensions on rotate90', () => {
  const sq = core.computeDrawGeometry({
    naturalWidth: 1200,
    naturalHeight: 800,
    targetWidth: 500,
    targetHeight: 610,
    cropSquare: true,
    rotate90: false
  });
  assert.equal(sq.canvasWidth, 500);
  assert.equal(sq.canvasHeight, 500);
  assert.equal(sq.sx, 200);
  assert.equal(sq.sy, 0);
  assert.equal(sq.sw, 800);
  assert.equal(sq.sh, 800);

  const rot = core.computeDrawGeometry({
    naturalWidth: 1000,
    naturalHeight: 600,
    targetWidth: 500,
    targetHeight: 610,
    cropSquare: false,
    rotate90: true
  });
  assert.equal(rot.canvasWidth, 500);
  assert.equal(rot.canvasHeight, 610);
  assert.equal(rot.drawWidth, 610);
  assert.equal(rot.drawHeight, 500);
});

test('patchJpegDpi updates existing JFIF APP0 header and inserts one when missing', () => {
  // Minimal JPEG with JFIF APP0
  const withJfif = new Uint8Array([
    0xFF, 0xD8,
    0xFF, 0xE0, 0x00, 0x10,
    0x4A, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01,
    0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
    0xFF, 0xD9
  ]);
  const patched = core.patchJpegDpi(withJfif, 200);
  assert.equal(patched.length, withJfif.length);
  assert.equal(patched[13], 1); // units = DPI
  assert.equal((patched[14] << 8) | patched[15], 200);
  assert.equal((patched[16] << 8) | patched[17], 200);

  // Minimal JPEG without JFIF APP0 (e.g. starts with DQT FF DB)
  const noJfif = new Uint8Array([0xFF, 0xD8, 0xFF, 0xDB, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xD9]);
  const inserted = core.patchJpegDpi(noJfif, 200);
  assert.equal(inserted.length, noJfif.length + 18);
  assert.equal(inserted[2], 0xFF);
  assert.equal(inserted[3], 0xE0);
  assert.equal((inserted[14] << 8) | inserted[15], 200);
  assert.equal((inserted[16] << 8) | inserted[17], 200);
});

test('patchPngDpi inserts valid pHYs chunk with 200 DPI pixels-per-meter', () => {
  // Minimal PNG header + IHDR (13 bytes) + IEND
  const png = new Uint8Array([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
    0x00, 0x00, 0x00, 0x0D, // IHDR length 13
    0x49, 0x48, 0x44, 0x52, // IHDR
    0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0,
    0x90, 0x77, 0x53, 0xDE, // CRC
    0x00, 0x00, 0x00, 0x00,
    0x49, 0x45, 0x4E, 0x44, // IEND
    0xAE, 0x42, 0x60, 0x82
  ]);

  const out = core.patchPngDpi(png, 200);
  assert.equal(out.length, png.length + 21);
  // pHYs chunk immediately after IHDR (offset 33)
  assert.equal(String.fromCharCode(out[37], out[38], out[39], out[40]), 'pHYs');
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const expectedPpm = core.dpiToPixelsPerMeter(200);
  assert.equal(expectedPpm, 7874);
  assert.equal(view.getUint32(41, false), 7874);
  assert.equal(view.getUint32(45, false), 7874);
  assert.equal(out[49], 1);

  // Re-patching replaces existing pHYs without duplicating
  const repatched = core.patchPngDpi(out, 300);
  assert.equal(repatched.length, out.length);
  const view2 = new DataView(repatched.buffer, repatched.byteOffset, repatched.byteLength);
  assert.equal(view2.getUint32(41, false), core.dpiToPixelsPerMeter(300));
});

test('encodeRgbaToBmp generates valid 24-bit BMP with embedded DPI and alpha compositing', () => {
  // 2x2 image: top-left red, top-right green, bottom-left blue, bottom-right transparent (should composite to white)
  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255,    0, 255, 0, 255,
    0, 0, 255, 255,    0, 0, 0, 0
  ]);
  const bmp = core.encodeRgbaToBmp(rgba, 2, 2, 200);
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);

  // Magic 'BM'
  assert.equal(bmp[0], 0x42);
  assert.equal(bmp[1], 0x4D);
  // 2 pixels * 3 bytes = 6 bytes padded to 8 bytes per row -> 16 bytes pixel data + 54 header = 70
  assert.equal(bmp.length, 70);
  assert.equal(view.getUint32(2, true), 70);
  assert.equal(view.getInt32(18, true), 2);
  assert.equal(view.getInt32(22, true), 2);
  assert.equal(view.getUint16(28, true), 24);
  assert.equal(view.getInt32(38, true), 7874);
  assert.equal(view.getInt32(42, true), 7874);

  // Bottom row first (srcY=1): pixel(0,1)=blue -> BGR(255,0,0), pixel(1,1)=transparent -> white(255,255,255)
  assert.deepEqual(Array.from(bmp.subarray(54, 60)), [255, 0, 0, 255, 255, 255]);
  // Top row second (srcY=0): pixel(0,0)=red -> BGR(0,0,255), pixel(1,0)=green -> BGR(0,255,0)
  assert.deepEqual(Array.from(bmp.subarray(62, 68)), [0, 0, 255, 0, 255, 0]);
});

test('searchQualityForTargetBytes finds highest quality under byte budget', async () => {
  const targetBytes = 50 * 1024;
  // Synthetic monotone encoder: size = Math.round(q * 100 * 1024)
  const mockEncode = async (q) => ({ size: Math.round(q * 100 * 1024), quality: q });

  const hit = await core.searchQualityForTargetBytes(mockEncode, 0.85, targetBytes);
  assert.equal(hit.reachedTarget, true);
  assert.ok(hit.blob.size <= targetBytes);
  assert.ok(hit.quality >= 0.48 && hit.quality <= 0.501);

  // Already fits at initial quality
  const smallEncode = async (q) => ({ size: 12000, quality: q });
  const instant = await core.searchQualityForTargetBytes(smallEncode, 0.85, targetBytes);
  assert.equal(instant.reachedTarget, true);
  assert.equal(instant.quality, 0.85);

  // Cannot fit even at minimum quality
  const hugeEncode = async (q) => ({ size: Math.round(60000 + q * 40000), quality: q });
  const miss = await core.searchQualityForTargetBytes(hugeEncode, 0.85, targetBytes);
  assert.equal(miss.reachedTarget, false);
  assert.equal(miss.quality, 0.05);
});

test('buildOutputFilename and validateDimensions handle edge cases', () => {
  assert.equal(core.buildOutputFilename('passport photo (1).png', 'jpg'), 'passport-photo-1-resized.jpg');
  assert.equal(core.buildOutputFilename('doc.jpeg', 'bmp'), 'doc-resized.bmp');
  assert.equal(core.validateDimensions(500, 610).valid, true);
  assert.equal(core.validateDimensions(0, 610).valid, false);
  assert.equal(core.validateDimensions(20000, 100).valid, false);
  assert.equal(core.validateDimensions(8000, 8000).valid, false);
});

test('computePreviewDisplaySizes reflects relative scaling and keeps tiny presets legible', () => {
  const same = core.computePreviewDisplaySizes({
    originalWidth: 1200, originalHeight: 900,
    outputWidth: 1200, outputHeight: 900,
    boxWidth: 260, boxHeight: 220
  });
  assert.deepEqual(same.original, same.output);
  assert.equal(same.percentOfOriginal, 100);

  const half = core.computePreviewDisplaySizes({
    originalWidth: 1200, originalHeight: 900,
    outputWidth: 600, outputHeight: 450,
    boxWidth: 260, boxHeight: 220
  });
  assert.equal(half.original.width, 260);
  assert.equal(half.output.width, 130);
  assert.equal(half.percentOfOriginal, 50);

  const doubled = core.computePreviewDisplaySizes({
    originalWidth: 1200, originalHeight: 900,
    outputWidth: 2400, outputHeight: 1800,
    boxWidth: 260, boxHeight: 220
  });
  assert.equal(doubled.output.width, 260);
  assert.equal(doubled.original.width, 130);
  assert.equal(doubled.percentOfOriginal, 200);

  // 12MP photo resized to 354x157 signature stays legible and preserves ~2.25:1 aspect ratio
  const tinyPreset = core.computePreviewDisplaySizes({
    originalWidth: 4000, originalHeight: 3000,
    outputWidth: 354, outputHeight: 157,
    boxWidth: 260, boxHeight: 220
  });
  assert.ok(tinyPreset.output.width >= 80, 'output stays legible even on 12MP downscale');
  const ratio = tinyPreset.output.width / tinyPreset.output.height;
  assert.ok(Math.abs(ratio - (354 / 157)) < 0.12, 'output preserves exact preset aspect ratio');
});

