import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/js/organize-tools-core.js');

test('computeRotatedCenterOrigin centers 0-degree text at page midpoint', () => {
  const origin = core.computeRotatedCenterOrigin(300, 400, 100, 40, 0);
  assert.ok(Math.abs(origin.x - 250) < 1e-6);
  assert.ok(Math.abs(origin.y - 380) < 1e-6);
});

test('computeRotatedCenterOrigin keeps -45-degree rotated text centered at page midpoint', () => {
  const cx = 300;
  const cy = 400;
  const w = 160;
  const h = 40;
  const angle = -45;
  const rad = (angle * Math.PI) / 180;
  const origin = core.computeRotatedCenterOrigin(cx, cy, w, h, angle);
  // Verify the rotated center point lands back on (cx, cy)
  const midX = origin.x + (w / 2) * Math.cos(rad) - (h / 2) * Math.sin(rad);
  const midY = origin.y + (w / 2) * Math.sin(rad) + (h / 2) * Math.cos(rad);
  assert.ok(Math.abs(midX - cx) < 1e-6);
  assert.ok(Math.abs(midY - cy) < 1e-6);
});

test('reorderPagesByDrop moves a page forward by 1 slot instead of no-op', () => {
  const pages = [1, 2, 3, 4];
  assert.deepEqual(core.reorderPagesByDrop(pages, 0, 1), [2, 1, 3, 4]);
  assert.deepEqual(core.reorderPagesByDrop(pages, 0, 3), [2, 3, 4, 1]);
  assert.deepEqual(core.reorderPagesByDrop(pages, 3, 0), [4, 1, 2, 3]);
  assert.deepEqual(core.reorderPagesByDrop(pages, 2, 1), [1, 3, 2, 4]);
  assert.deepEqual(core.reorderPagesByDrop(pages, 1, 1), [1, 2, 3, 4]);
});

test('computePageNumberPosition handles standard and non-standard page rotations safely', () => {
  const box = { x: 0, y: 0, width: 600, height: 800 };
  const p0 = core.computePageNumberPosition(box, 0, 'bottom-center', 40, 12, 36);
  assert.equal(p0.rotation, 0);
  assert.equal(p0.x, 280);
  assert.equal(p0.y, 36);

  const p90 = core.computePageNumberPosition(box, 90, 'bottom-left', 40, 12, 36);
  assert.equal(p90.rotation, 90);
  assert.equal(p90.x, 564);
  assert.equal(p90.y, 36);

  // Non-multiple-of-90 rotation should snap safely without crashing
  const p45 = core.computePageNumberPosition(box, 45, 'top-right', 40, 12, 36);
  assert.ok(Number.isFinite(p45.x) && Number.isFinite(p45.y));
});

test('extractAnnotationComment reads both PDF.js v3/v4 contentsObj.str and legacy contents', () => {
  assert.equal(core.extractAnnotationComment({ contentsObj: { str: '  Sticky note v4  ' } }), 'Sticky note v4');
  assert.equal(core.extractAnnotationComment({ contents: 'Legacy note' }), 'Legacy note');
  assert.equal(core.extractAnnotationComment({}), '');
});

test('tokenizeCompareWords preserves numbers, hyphens, and Unicode letters', () => {
  const words = core.tokenizeCompareWords('Section 2026: हिंदी co-op, a!', 2);
  assert.deepEqual(words, ['section', '2026', 'हिंदी', 'co-op']);
});

test('isPdfFile accepts PDF files even when browser MIME type is empty', () => {
  assert.equal(core.isPdfFile({ name: 'report.PDF', type: '' }), true);
  assert.equal(core.isPdfFile({ name: 'blob', type: 'application/pdf' }), true);
  assert.equal(core.isPdfFile({ name: 'notes.txt', type: 'text/plain' }), false);
});
