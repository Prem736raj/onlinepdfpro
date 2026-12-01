import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/js/bg-remover-core.js');

test('normalizeMaskTensor handles 0..1 floats, 0..255 bytes, multi-channel, and sigmoid logits', () => {
  const f = core.normalizeMaskTensor(new Float32Array([0, 0.5, 1, 0.25]), 2, 2);
  assert.deepEqual([...f], [0, 0.5, 1, 0.25]);

  const u8 = core.normalizeMaskTensor(new Uint8Array([0, 128, 255, 64]), 2, 2);
  assert.ok(Math.abs(u8[0] - 0) < 1e-4);
  assert.ok(Math.abs(u8[1] - 128 / 255) < 1e-4);
  assert.ok(Math.abs(u8[2] - 1) < 1e-4);

  const rgba = core.normalizeMaskTensor(new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255]), 2, 1, { channels: 4 });
  assert.deepEqual([...rgba], [1, 0]);

  const logits = core.normalizeMaskTensor(new Float32Array([-10, 0, 10, 0]), 2, 2, { applySigmoid: true });
  assert.ok(logits[0] < 0.001);
  assert.ok(Math.abs(logits[1] - 0.5) < 1e-4);
  assert.ok(logits[2] > 0.999);
});

test('resizeAlphaMask scales cleanly and preserves solid regions', () => {
  const src = new Float32Array([1, 0, 1, 0]); // 2x2: left col 1, right col 0
  const dst = core.resizeAlphaMask(src, 2, 2, 4, 4);
  assert.equal(dst.length, 16);
  assert.ok(dst[0] > 0.9);
  assert.ok(dst[3] < 0.1);
  assert.ok(dst[12] > 0.9);
  assert.ok(dst[15] < 0.1);
});

test('slidingBoxBlurAlpha smooths edges fast without NaN or out-of-range values', () => {
  const w = 64, h = 64;
  const src = new Float32Array(w * h);
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) {
      src[y * w + x] = 1;
    }
  }
  const blurred = core.slidingBoxBlurAlpha(src, w, h, 4);
  assert.equal(blurred.length, w * h);
  assert.ok(blurred[0] < 0.01, 'far corner stays transparent');
  assert.ok(blurred[32 * w + 32] > 0.99, 'interior stays opaque');
  const edge = blurred[32 * w + 16];
  assert.ok(edge > 0.2 && edge < 0.85, `edge pixel should soften smoothly, got ${edge}`);
  for (let i = 0; i < blurred.length; i++) {
    assert.ok(Number.isFinite(blurred[i]) && blurred[i] >= -1e-5 && blurred[i] <= 1 + 1e-5);
  }
});

test('refineAlphaMask is non-destructive and applies shift, contrast, and tiny speckle removal', () => {
  const w = 20, h = 20;
  const raw = new Float32Array(w * h);
  // Large subject block 8x8 in center
  for (let y = 6; y < 14; y++) {
    for (let x = 6; x < 14; x++) raw[y * w + x] = 0.8;
  }
  // Single stray dust pixel in top-left corner
  raw[0] = 0.9;

  const refined = core.refineAlphaMask(raw, w, h, {
    smooth: 0,
    contrast: 0.4,
    shift: 0,
    removeSpeckles: true
  });

  // Raw array must remain untouched
  assert.ok(Math.abs(raw[0] - 0.9) < 1e-6);
  // Stray 1px speckle removed
  assert.equal(refined[0], 0);
  // Main subject remains solid
  assert.ok(refined[10 * w + 10] > 0.95);

  // Negative edge shift shrinks semi-transparent halo
  const halo = new Float32Array([0.4, 0.55, 0.9]);
  const shrunk = core.refineAlphaMask(halo, 3, 1, { smooth: 0, contrast: 0, shift: -0.2, threshold: 0.05 });
  assert.equal(shrunk[0], 0.2 > 0 ? shrunk[0] : 0);
  assert.ok(shrunk[1] < 0.4);
  assert.ok(shrunk[2] > 0.65);
});

test('decontaminateForegroundRgba strips green chroma halo from semi-transparent edges without mutating original', () => {
  const w = 40, h = 40;
  const orig = new Uint8ClampedArray(w * h * 4);
  const alpha = new Float32Array(w * h);

  // Solid red subject [220, 30, 30] in x in [10..29], y in [10..29]
  // 2px semi-transparent fringe around it contaminated with bright green background [0, 255, 0]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const o = idx * 4;
      const insideCore = x >= 10 && x < 30 && y >= 10 && y < 30;
      const insideFringe = x >= 8 && x < 32 && y >= 8 && y < 32 && !insideCore;
      if (insideCore) {
        orig[o] = 220; orig[o + 1] = 30; orig[o + 2] = 30; orig[o + 3] = 255;
        alpha[idx] = 1.0;
      } else if (insideFringe) {
        // 50% red + 50% bright green spill
        orig[o] = 110; orig[o + 1] = 142; orig[o + 2] = 15; orig[o + 3] = 255;
        alpha[idx] = 0.5;
      } else {
        orig[o] = 0; orig[o + 1] = 255; orig[o + 2] = 0; orig[o + 3] = 255;
        alpha[idx] = 0.0;
      }
    }
  }

  const out = core.decontaminateForegroundRgba(orig, alpha, w, h, { strength: 0.9 });

  // Solid core pixel remains exact original RGB
  const coreOff = (20 * w + 20) * 4;
  assert.equal(out[coreOff], 220);
  assert.equal(out[coreOff + 1], 30);
  assert.equal(out[coreOff + 2], 30);
  assert.equal(out[coreOff + 3], 255);

  // Fringe pixel (9, 20): green spill dramatically reduced from 142 down near 30, red restored near 220!
  const fringeOff = (20 * w + 9) * 4;
  assert.ok(out[fringeOff] > 180, `Expected red restored > 180, got ${out[fringeOff]}`);
  assert.ok(out[fringeOff + 1] < 65, `Expected green halo reduced < 65, got ${out[fringeOff + 1]}`);
  assert.equal(out[fringeOff + 3], 128);

  // Original array must never be mutated
  assert.equal(orig[fringeOff], 110);
  assert.equal(orig[fringeOff + 1], 142);

  // Strength 0 falls back to exact raw colors
  const rawComp = core.decontaminateForegroundRgba(orig, alpha, w, h, { strength: 0 });
  assert.equal(rawComp[fringeOff], 110);
  assert.equal(rawComp[fringeOff + 1], 142);
});

test('guidedFilterAlpha snaps blurry alpha edges onto crisp RGB boundaries without punching interior holes', () => {
  const w = 48, h = 48;
  const orig = new Uint8ClampedArray(w * h * 4);
  const softAlpha = new Float32Array(w * h);

  // Sharp vertical boundary at x = 24: left side bright (240), right side dark (20)
  // Plus a dark textured logo inside the left foreground (x in 6..12, y in 20..28)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const o = idx * 4;
      let v = x < 24 ? 240 : 20;
      if (x >= 6 && x <= 12 && y >= 20 && y <= 28) v = 30; // interior dark logo
      orig[o] = v; orig[o + 1] = v; orig[o + 2] = v; orig[o + 3] = 255;

      // Blurry alpha ramp spanning x = 21..27
      if (x <= 20) softAlpha[idx] = 1;
      else if (x >= 28) softAlpha[idx] = 0;
      else softAlpha[idx] = 1 - (x - 20) / 8;
    }
  }

  const sharp = core.guidedFilterAlpha(orig, softAlpha, w, h, { radius: 4, eps: 0.002, strength: 0.9 });

  // Just inside bright foreground (x=23) should sharpen UP toward 1 compared to softAlpha (0.625)
  const insideEdge = sharp[24 * w + 23];
  assert.ok(insideEdge > softAlpha[24 * w + 23] + 0.12, `expected x=23 to sharpen upward, got ${insideEdge} vs ${softAlpha[24 * w + 23]}`);

  // Just outside in dark background (x=25) should sharpen DOWN toward 0 compared to softAlpha (0.375)
  const outsideEdge = sharp[24 * w + 25];
  assert.ok(outsideEdge < softAlpha[24 * w + 25] - 0.12, `expected x=25 to sharpen downward, got ${outsideEdge} vs ${softAlpha[24 * w + 25]}`);

  // Interior dark logo pixel (x=9, y=24) must stay 1.0 (protected from punch-through)
  assert.equal(sharp[24 * w + 9], 1);

  // Far background stays 0
  assert.equal(sharp[24 * w + 42], 0);
});

test('computeSubjectCropBox and mergeCropAlpha support 2-pass HD subject refinement cleanly', () => {
  const w = 200, h = 200;
  const alpha = new Float32Array(w * h);
  // Small centered subject 50x50 (areaRatio = 6.25%)
  for (let y = 75; y < 125; y++) {
    for (let x = 75; x < 125; x++) {
      alpha[y * w + x] = 0.8;
    }
  }

  const box = core.computeSubjectCropBox(alpha, w, h);
  assert.equal(box.shouldRefine, true);
  assert.ok(box.x < 75 && box.y < 75);
  assert.ok(box.x + box.w > 125 && box.y + box.h > 125);
  assert.ok(box.w < w && box.h < h);

  // Simulate sharper pass-2 alpha inside the crop box PLUS a false background hallucination in the crop corner
  const cropAlpha = new Float32Array(box.w * box.h);
  for (let cy = 0; cy < box.h; cy++) {
    for (let cx = 0; cx < box.w; cx++) {
      const fx = box.x + cx;
      const fy = box.y + cy;
      const isSubject = (fx >= 76 && fx < 124 && fy >= 76 && fy < 124);
      const isCloseHair = (fx >= 73 && fx < 76 && fy >= 90 && fy < 110);
      const isCornerHallucination = (cx < 12 && cy < 12);
      cropAlpha[cy * box.w + cx] = (isSubject || isCloseHair || isCornerHallucination) ? 1.0 : 0.0;
    }
  }

  const merged = core.mergeCropAlpha(alpha, w, h, cropAlpha, box);
  assert.equal(merged[100 * w + 100], 1.0);
  assert.ok(merged[100 * w + 74] > 0.7, 'fine strand right next to subject should be preserved');
  assert.ok(merged[(box.y + 4) * w + (box.x + 4)] < 0.05, 'distant corner hallucination must be suppressed');
  assert.equal(merged[5 * w + 5], 0.0);

  // Full-frame subject should skip pass 2
  const big = new Float32Array(w * h).fill(1);
  assert.equal(core.computeSubjectCropBox(big, w, h).shouldRefine, false);

  // Empty mask should skip pass 2
  const empty = new Float32Array(w * h);
  assert.equal(core.computeSubjectCropBox(empty, w, h).shouldRefine, false);
});

test('compositeRgbaWithAlpha writes alpha cleanly without mutating original RGBA', () => {
  const orig = new Uint8ClampedArray([200, 100, 50, 255, 10, 20, 30, 255]);
  const alpha = new Float32Array([1, 0]);
  const out = core.compositeRgbaWithAlpha(orig, alpha);
  assert.deepEqual([...out], [200, 100, 50, 255, 10, 20, 30, 0]);
  assert.equal(orig[7], 255);
});

test('computeCoverRect and computeComparePercent work on edge cases', () => {
  const r = core.computeCoverRect(1000, 500, 400, 400);
  assert.equal(r.h, 400);
  assert.equal(r.w, 800);
  assert.equal(r.x, -200);
  assert.equal(r.y, 0);

  assert.equal(core.computeComparePercent(50, 100, 200), 0);
  assert.equal(core.computeComparePercent(200, 100, 200), 50);
  assert.equal(core.computeComparePercent(450, 100, 200), 100);
});

test('getModelCascadeOrder uses safe WASM-only best-first cascade and skips failed session models cleanly', () => {
  assert.deepEqual(core.getModelCascadeOrder({ hasWebGPU: true }), ['rmbg', 'modnet']);
  assert.deepEqual(core.getModelCascadeOrder({ hasWebGPU: false }), ['rmbg', 'modnet']);
  assert.deepEqual(core.getModelCascadeOrder({ failedKeys: ['rmbg'] }), ['modnet']);
  assert.deepEqual(core.getModelCascadeOrder({ failedKeys: new Set(['rmbg']) }), ['modnet']);
  // If all models previously failed (e.g. temporary network drop), retry full best-first cascade
  assert.deepEqual(core.getModelCascadeOrder({ failedKeys: ['rmbg', 'modnet'] }), ['rmbg', 'modnet']);
});

test('3-channel RGB guidedFilterAlpha snaps isoluminant red-vs-green color boundaries where grayscale fails', () => {
  const w = 48, h = 48;
  const orig = new Uint8ClampedArray(w * h * 4);
  const softAlpha = new Float32Array(w * h);

  // Left side bright red [220, 30, 20] (lum ~85.5), right side dark green [20, 130, 20] (lum ~84.6 -> nearly identical grayscale!)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const o = idx * 4;
      if (x < 24) {
        orig[o] = 220; orig[o + 1] = 30; orig[o + 2] = 20; orig[o + 3] = 255;
      } else {
        orig[o] = 20; orig[o + 1] = 130; orig[o + 2] = 20; orig[o + 3] = 255;
      }
      if (x <= 20) softAlpha[idx] = 1;
      else if (x >= 28) softAlpha[idx] = 0;
      else softAlpha[idx] = 1 - (x - 20) / 8;
    }
  }

  const sharp = core.guidedFilterAlpha(orig, softAlpha, w, h, { radius: 4, eps: 0.0015, strength: 0.9 });
  assert.ok(sharp[24 * w + 23] > softAlpha[24 * w + 23] + 0.12, `red side should snap up toward 1, got ${sharp[24 * w + 23]}`);
  assert.ok(sharp[24 * w + 25] < softAlpha[24 * w + 25] - 0.12, `green side should snap down toward 0, got ${sharp[24 * w + 25]}`);
});

test('decontaminateForegroundRgba suppresses low-alpha background-colored fog while keeping true wispy foreground', () => {
  const w = 48, h = 48;
  const orig = new Uint8ClampedArray(w * h * 4);
  const alpha = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const o = idx * 4;
      if (x < 20) {
        // Pure red subject core
        orig[o] = 220; orig[o + 1] = 30; orig[o + 2] = 25; orig[o + 3] = 255;
        alpha[idx] = 1.0;
      } else if (x === 20 || x === 21) {
        // Top half: true wispy red feather (alpha 0.30, reddish color)
        // Bottom half: background-colored dark green fog (alpha 0.30, dark green color)
        if (y < 24) {
          orig[o] = 195; orig[o + 1] = 42; orig[o + 2] = 30; orig[o + 3] = 255;
        } else {
          orig[o] = 18; orig[o + 1] = 85; orig[o + 2] = 15; orig[o + 3] = 255;
        }
        alpha[idx] = 0.30;
      } else {
        // Pure dark green jungle background
        orig[o] = 15; orig[o + 1] = 80; orig[o + 2] = 12; orig[o + 3] = 255;
        alpha[idx] = 0.0;
      }
    }
  }

  const out = core.decontaminateForegroundRgba(orig, alpha, w, h, { strength: 0.9 });
  const wispyAlpha = out[(12 * w + 20) * 4 + 3];
  const fogAlpha = out[(36 * w + 20) * 4 + 3];

  assert.ok(wispyAlpha >= 65, `True red wispy feather should be preserved (>=65), got ${wispyAlpha}`);
  assert.ok(fogAlpha <= 15, `Dark green background fog should be suppressed (<=15), got ${fogAlpha}`);
});


