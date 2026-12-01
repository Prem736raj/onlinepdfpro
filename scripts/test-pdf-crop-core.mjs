import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cropCore = require('../src/js/pdf-crop-core.js');

test('rectFromDragPoints supports dragging in all 4 directions and clamps to bounds', () => {
  const bounds = { width: 500, height: 700 };

  // Top-left to bottom-right
  assert.deepEqual(
    cropCore.rectFromDragPoints({ x: 50, y: 80 }, { x: 350, y: 480 }, bounds),
    { left: 50, top: 80, width: 300, height: 400 }
  );

  // Bottom-right to top-left (reverse snip)
  assert.deepEqual(
    cropCore.rectFromDragPoints({ x: 350, y: 480 }, { x: 50, y: 80 }, bounds),
    { left: 50, top: 80, width: 300, height: 400 }
  );

  // Out-of-bounds pointer clamped cleanly
  assert.deepEqual(
    cropCore.rectFromDragPoints({ x: 100, y: 100 }, { x: -40, y: 900 }, bounds),
    { left: 0, top: 100, width: 100, height: 600 }
  );
});

test('resizeCropRect handles all 8 directions without shrinking past minSize or escaping bounds', () => {
  const bounds = { width: 400, height: 600 };
  const start = { left: 100, top: 100, width: 200, height: 300 };

  // Expand SE
  assert.deepEqual(
    cropCore.resizeCropRect(start, 'se', 50, 80, bounds, 24),
    { left: 100, top: 100, width: 250, height: 380 }
  );

  // Pull NW past origin clamps at 0
  assert.deepEqual(
    cropCore.resizeCropRect(start, 'nw', -150, -140, bounds, 24),
    { left: 0, top: 0, width: 300, height: 400 }
  );

  // Push W edge past E edge stops at minSize
  const collapsedW = cropCore.resizeCropRect(start, 'w', 250, 0, bounds, 24);
  assert.equal(collapsedW.width, 24);
  assert.equal(collapsedW.left, 276);
});

test('moveCropRect keeps box size constant and clamps inside page bounds', () => {
  const bounds = { width: 400, height: 600 };
  const start = { left: 100, top: 100, width: 200, height: 300 };
  assert.deepEqual(cropCore.moveCropRect(start, 300, -200, bounds), {
    left: 200,
    top: 0,
    width: 200,
    height: 300
  });
});

test('rectToRatio and ratioToRect round-trip accurately across scaled viewports', () => {
  const srcBounds = { width: 500, height: 800 };
  const rect = { left: 50, top: 160, width: 350, height: 400 };
  const ratio = cropCore.rectToRatio(rect, srcBounds);
  assert.deepEqual(ratio, { rLeft: 0.1, rTop: 0.2, rWidth: 0.7, rHeight: 0.5 });

  const dstRect = cropCore.ratioToRect(ratio, { width: 1000, height: 1600 });
  assert.deepEqual(dstRect, { left: 100, top: 320, width: 700, height: 800 });
});

test('computePdfCropBox maps normalized ratios accurately for 0, 90, 180, and 270 degree rotations', () => {
  const box = { x: 0, y: 0, width: 600, height: 800 };
  const ratio = { rLeft: 0.1, rTop: 0.2, rWidth: 0.5, rHeight: 0.4 };

  const c0 = cropCore.computePdfCropBox(box, ratio, 0);
  assert.deepEqual(c0.map(Math.round), [60, 320, 300, 320]);

  const c90 = cropCore.computePdfCropBox(box, ratio, 90);
  assert.deepEqual(c90.map(Math.round), [120, 80, 240, 400]);

  const c180 = cropCore.computePdfCropBox(box, ratio, 180);
  assert.deepEqual(c180.map(Math.round), [240, 160, 300, 320]);

  const c270 = cropCore.computePdfCropBox(box, ratio, 270);
  assert.deepEqual(c270.map(Math.round), [240, 320, 240, 400]);
});
