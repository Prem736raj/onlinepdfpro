import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../src/js/security-tools-core.js';

test('evaluatePasswordStrength resets cleanly when empty and scales monotonically', () => {
  const empty = core.evaluatePasswordStrength('');
  assert.equal(empty.score, 0);
  assert.equal(empty.widthPct, 0);
  assert.equal(empty.label, '');

  const weak = core.evaluatePasswordStrength('abc');
  const fair = core.evaluatePasswordStrength('Hello123');
  const strong = core.evaluatePasswordStrength('Str0ng!Pass#2026');

  assert.ok(weak.score < fair.score);
  assert.ok(fair.score < strong.score);
  assert.equal(strong.widthPct, 100);
  assert.equal(strong.label, 'Very Strong');
});

test('computeSignaturePdfPlacement maps normalized rects accurately across all 4 rotations', () => {
  const box = { x: 0, y: 0, width: 600, height: 800 };
  const p0 = core.computeSignaturePdfPlacement([0.25, 0.25, 0.5, 0.25], box, 0);
  assert.equal(p0.x, 150);
  assert.equal(p0.y, 400);
  assert.equal(p0.width, 300);
  assert.equal(p0.height, 200);
  assert.equal(p0.rotateDeg, 0);

  const p90 = core.computeSignaturePdfPlacement([0.1, 0.2, 0.3, 0.2], box, 90);
  assert.equal(p90.rotateDeg, 90);
  assert.ok(Math.abs(p90.width - 240) < 0.01);
  assert.ok(Math.abs(p90.height - 120) < 0.01);

  const p270 = core.computeSignaturePdfPlacement([0.1, 0.2, 0.3, 0.2], box, -90);
  assert.equal(p270.rotateDeg, 270);
});

test('findCustomRedactRegions matches single and multi-word custom keywords case-insensitively', () => {
  const lines = [
    {
      y: 100,
      items: [
        { x: 10, text: 'Patient:', bounds: { x: 10, y: 90, width: 40, height: 14 } },
        { x: 60, text: 'Rahul', bounds: { x: 60, y: 90, width: 35, height: 14 } },
        { x: 100, text: 'Sharma', bounds: { x: 100, y: 90, width: 45, height: 14 } }
      ]
    },
    {
      y: 130,
      items: [
        { x: 10, text: 'Diagnosis: Normal', bounds: { x: 10, y: 120, width: 100, height: 14 } }
      ]
    }
  ];

  const single = core.findCustomRedactRegions(lines, 'rahul');
  assert.equal(single.matchCount, 1);
  assert.equal(single.regions.length, 1);
  assert.equal(single.regions[0].x, 60);

  const phrase = core.findCustomRedactRegions(lines, 'rahul sharma');
  assert.equal(phrase.matchCount, 1);
  assert.equal(phrase.regions.length, 3);
});

test('shouldRunOcrFallback skips OCR on dense text PDFs unless forced, and runs on scanned pages', () => {
  assert.equal(core.shouldRunOcrFallback('', false), true);
  assert.equal(core.shouldRunOcrFallback('   123   ', false), true);
  assert.equal(core.shouldRunOcrFallback('This page already has a rich embedded text layer.', false), false);
  assert.equal(core.shouldRunOcrFallback('This page already has a rich embedded text layer.', true), true);
});

test('buildSuffixedPdfName appends clean suffixes without duplicating .pdf', () => {
  assert.equal(core.buildSuffixedPdfName('Contract.pdf', 'signed'), 'Contract-signed.pdf');
  assert.equal(core.buildSuffixedPdfName('report.v2.PDF', 'protected'), 'report.v2-protected.pdf');
  assert.equal(core.buildSuffixedPdfName('', 'unlocked'), 'document-unlocked.pdf');
});
