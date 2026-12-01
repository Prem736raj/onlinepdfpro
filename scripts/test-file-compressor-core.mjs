import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/js/file-compressor-core.js');

test('classifyFile identifies PDF, Office, Image, SVG, Text, ZIP, and Other formats', () => {
  assert.equal(core.classifyFile('report.pdf', 'application/pdf').kind, 'pdf');
  assert.equal(core.classifyFile('deck.PPTX', '').kind, 'office');
  assert.equal(core.classifyFile('proposal.docx', '').kind, 'office');
  assert.equal(core.classifyFile('budget.xlsx', '').kind, 'office');
  assert.equal(core.classifyFile('slides.odp', '').kind, 'office');
  assert.equal(core.classifyFile('photo.jpg', 'image/jpeg').kind, 'image');
  assert.equal(core.classifyFile('screenshot.png', 'image/png').kind, 'image');
  assert.equal(core.classifyFile('logo.svg', 'image/svg+xml').kind, 'svg');
  assert.equal(core.classifyFile('data.json', 'application/json').kind, 'text');
  assert.equal(core.classifyFile('archive.zip', 'application/zip').kind, 'zip');
  assert.equal(core.classifyFile('legacy.ppt', '').kind, 'other');
});

test('buildOutputFilename handles multi-dot filenames and format changes', () => {
  assert.equal(core.buildOutputFilename('Q4.report.pdf', 'pdf'), 'Q4.report-compressed.pdf');
  assert.equal(core.buildOutputFilename('deck.pptx', 'pptx'), 'deck-compressed.pptx');
  assert.equal(core.buildOutputFilename('photo.png', 'jpg'), 'photo-compressed.jpg');
  assert.equal(core.buildOutputFilename('notes.csv', 'zip'), 'notes-compressed.zip');
});

test('compression curves are strictly monotonic across [0, 1]', () => {
  let prevPdf = core.getPdfCompressionLevel(0);
  let prevImg = core.getImageCompressionLevel(0);
  let prevOffice = core.getOfficeImageLevel(0);

  for (let i = 1; i <= 100; i++) {
    const t = i / 100;
    const pdf = core.getPdfCompressionLevel(t);
    const img = core.getImageCompressionLevel(t);
    const office = core.getOfficeImageLevel(t);

    assert.ok(pdf.renderScale >= prevPdf.renderScale, `PDF scale monotonic at ${t}`);
    assert.ok(pdf.jpegQuality >= prevPdf.jpegQuality, `PDF quality monotonic at ${t}`);
    assert.ok(img.scale >= prevImg.scale, `Image scale monotonic at ${t}`);
    assert.ok(img.quality >= prevImg.quality, `Image quality monotonic at ${t}`);
    assert.ok(office.scale >= prevOffice.scale, `Office scale monotonic at ${t}`);
    assert.ok(office.quality >= prevOffice.quality, `Office quality monotonic at ${t}`);

    prevPdf = pdf;
    prevImg = img;
    prevOffice = office;
  }
  assert.equal(core.getPdfCompressionLevel(0).grayscale, true);
  assert.equal(core.getPdfCompressionLevel(0.5).grayscale, false);
});

test('searchBestUnderTarget always selects the highest quality index <= targetBytes', async () => {
  // Simulate monotonic byte sizes: idx=0 -> 50 KB, idx=100 -> 800 KB
  const sizeAt = (idx) => 50_000 + idx * 7_500;
  const target = 200_000; // 200 KB -> idx 20 gives exact 200,000; idx 21 gives 207,500 (over!)

  const result = await core.searchBestUnderTarget({
    minIndex: 0,
    maxIndex: 100,
    targetBytes: target,
    maxIterations: 8,
    evaluate: async (idx) => ({ bytes: sizeAt(idx), payload: `p-${idx}` })
  });

  assert.equal(result.metTarget, true);
  assert.ok(result.bytes <= target, `Expected ${result.bytes} <= ${target}`);
  assert.equal(result.index, 20);
  assert.equal(result.payload, 'p-20');
});

test('searchBestUnderTarget falls back to smallest index when target is below minimum', async () => {
  const result = await core.searchBestUnderTarget({
    minIndex: 0,
    maxIndex: 100,
    targetBytes: 10_000,
    maxIterations: 8,
    evaluate: async (idx) => ({ bytes: 45_000 + idx * 5_000, payload: idx })
  });

  assert.equal(result.metTarget, false);
  assert.equal(result.index, 0);
  assert.equal(result.bytes, 45_000);
});

test('computeTighterIndex converges downward when actual output overshoots target', () => {
  const next = core.computeTighterIndex(40, 260_000, 200_000, 0);
  assert.ok(next < 40 && next >= 0);
  assert.equal(core.computeTighterIndex(2, 260_000, 200_000, 0), 0);
});

test('pickSamplePageIndices returns representative evenly spaced pages', () => {
  assert.deepEqual(core.pickSamplePageIndices(1, 4), [1]);
  assert.deepEqual(core.pickSamplePageIndices(3, 4), [1, 2, 3]);
  assert.deepEqual(core.pickSamplePageIndices(10, 4), [1, 4, 7, 10]);
});

test('rewriteOoxmlImageRefs enforces ECMA-376 OPC ordering, exact extension matching, Override updates, and External safety', () => {
  const files = {
    'ppt/slides/_rels/slide1.xml.rels':
      '<Relationships>' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/media/image1.png" TargetMode="External"/>' +
      '<Relationship Id="rId2" Target="../media/image1.png"/>' +
      '</Relationships>',
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/media/image1.png" ContentType="image/png"/>' +
      '</Types>'
  };
  const updated = core.rewriteOoxmlImageRefs(files, 'ppt/media/image1.png', 'ppt/media/image1.jpg');
  // Internal target updated; external hyperlink target untouched!
  assert.match(updated['ppt/slides/_rels/slide1.xml.rels'], /Target="\.\.\/media\/image1\.jpg"/);
  assert.match(updated['ppt/slides/_rels/slide1.xml.rels'], /Target="https:\/\/example\.com\/media\/image1\.png"/);
  // Exact Extension="jpg" added even though Extension="jpeg" already existed, AND placed BEFORE first <Override>!
  const ct = updated['[Content_Types].xml'];
  const defaultJpgPos = ct.indexOf('<Default Extension="jpg" ContentType="image/jpeg"/>');
  const firstOverridePos = ct.indexOf('<Override');
  assert.ok(defaultJpgPos > 0 && defaultJpgPos < firstOverridePos, `Default must precede Override: ${ct}`);
  assert.match(ct, /<Override PartName="\/ppt\/media\/image1\.jpg" ContentType="image\/jpeg"\/>/);
});

test('minifyTextAsset shrinks JSON and SVG cleanly', () => {
  const rawJson = '{\n  "a": 1,\n  "b": [ 2, 3 ]\n}';
  assert.equal(core.minifyTextAsset(rawJson, 'json'), '{"a":1,"b":[2,3]}');

  const rawSvg = '<svg><!-- comment --><metadata>foo</metadata><path inkscape:label="x" d="M 1.23456 2.98765"/></svg>';
  const minSvg = core.minifyTextAsset(rawSvg, 'svg');
  assert.ok(!minSvg.includes('comment'));
  assert.ok(!minSvg.includes('metadata'));
  assert.ok(!minSvg.includes('inkscape:label'));
  assert.ok(minSvg.includes('1.23 2.98'));
});

test('getEmbeddedPdfImageLevel is strictly monotonic across [0, 1]', () => {
  let prev = core.getEmbeddedPdfImageLevel(0);
  for (let i = 1; i <= 100; i++) {
    const cur = core.getEmbeddedPdfImageLevel(i / 100);
    assert.ok(cur.scale >= prev.scale);
    assert.ok(cur.quality >= prev.quality);
    assert.ok(cur.maxDim >= prev.maxDim);
    prev = cur;
  }
});

test('decodeFlateImageToRgba decodes PNG Sub/Up predictors and raw RGB accurately', () => {
  // 2x2 RGB image with PNG Sub (1) on row 0 and PNG Up (2) on row 1
  // Row 0 pixels: (10,20,30), (25,45,65) -> Sub deltas: (10,20,30), (15,25,35)
  // Row 1 pixels: (15,25,35), (30,50,70) -> Up deltas: (5,5,5), (5,5,5)
  const predicted = new Uint8Array([
    1, 10, 20, 30, 15, 25, 35,
    2, 5, 5, 5, 5, 5, 5
  ]);
  const rgba = core.decodeFlateImageToRgba(predicted, 2, 2, 3, 15);
  assert.ok(rgba);
  assert.deepEqual(Array.from(rgba), [
    10, 20, 30, 255, 25, 45, 65, 255,
    15, 25, 35, 255, 30, 50, 70, 255
  ]);
});

test('padJpegToExactBytes produces exact byte sizes for tiny, medium, and >64KB deltas', () => {
  const minimalJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
  for (const target of [10, 11, 12, 256, 70_000, 204_800]) {
    const padded = core.padJpegToExactBytes(minimalJpeg, target);
    assert.equal(padded.length, target, `JPEG exact size ${target}`);
    assert.equal(padded[0], 0xff);
    assert.equal(padded[1], 0xd8);
    assert.equal(padded[padded.length - 2], 0xff);
    assert.equal(padded[padded.length - 1], 0xd9);
  }
});

test('padPngToExactBytes inserts valid tEXt chunk before IEND at exact byte size', () => {
  // Minimal valid PNG framing (signature + dummy IHDR + IEND)
  const dummyPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0, 0, 0, 0,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
  ]);
  const padded = core.padPngToExactBytes(dummyPng, 102_400);
  assert.equal(padded.length, 102_400);
  // IEND must remain the final 12 bytes
  assert.deepEqual(
    Array.from(padded.slice(padded.length - 12)),
    [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
  );
});

test('padZipToExactBytes keeps ZIP/OOXML 100% readable in JSZip for both small and >64KB deltas', async () => {
  const JSZip = require('../_site/js/vendor/jszip/jszip.min.js');
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types/>');
  z.file('ppt/slides/slide1.xml', '<slide>Hello PPTX</slide>');
  z.file('ppt/media/note.txt', 'preserved payload');
  const baseBytes = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

  for (const target of [baseBytes.length + 500, baseBytes.length + 25_000, baseBytes.length + 95_000]) {
    const padded = core.padZipToExactBytes(baseBytes, target);
    assert.equal(padded.length, target, `ZIP exact size ${target}`);
    const reloaded = await JSZip.loadAsync(padded);
    assert.equal(await reloaded.file('ppt/slides/slide1.xml').async('string'), '<slide>Hello PPTX</slide>');
    assert.equal(await reloaded.file('ppt/media/note.txt').async('string'), 'preserved payload');
  }
});

test('padTextToExactBytes preserves valid JSON and SVG at exact target size', () => {
  const jsonBytes = new TextEncoder().encode('{"ok":true}');
  const paddedJson = core.padTextToExactBytes(jsonBytes, 4096, 'json');
  assert.equal(paddedJson.length, 4096);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(paddedJson)), { ok: true });

  const svgBytes = new TextEncoder().encode('<svg></svg>');
  const paddedSvg = core.padTextToExactBytes(svgBytes, 2048, 'svg');
  assert.equal(paddedSvg.length, 2048);
  assert.ok(new TextDecoder().decode(paddedSvg).endsWith('-->'));
});

test('compactPdfContentStream trims verbose coordinates while preserving strings, hex, comments, tiny scales, and inline images', () => {
  const sample = [
    '.23999999 0 0 -.23999999 0 842.88 cm',
    '0.0012345 0 0 0.0012345 0 0 cm',
    'BT /F4 22 Tf 16.796875 0 Td <0107> Tj (Price 12.3456789 \\(USD\\)) Tj ET',
    '% comment 99.1234567'
  ].join('\n');
  const bytes = new TextEncoder().encode(sample);
  const compacted = core.compactPdfContentStream(bytes, 3);
  assert.ok(compacted, 'Expected compacted output');
  const out = new TextDecoder().decode(compacted);
  assert.ok(out.includes('.24 0 0 -.24 0 842.88 cm'), `Rounded matrix: ${out}`);
  assert.ok(out.includes('0.0012345 0 0 0.0012345'), 'Preserved tiny scale < 0.05');
  assert.ok(out.includes('16.797 0 Td'), 'Rounded glyph advance');
  assert.ok(out.includes('(Price 12.3456789 \\(USD\\))'), 'Preserved literal string untouched');
  assert.ok(out.includes('% comment 99.1234567'), 'Preserved comment untouched');

  // Must bail out safely when an inline image operator (BI ... ID ... EI) is present
  const withInlineImage = new TextEncoder().encode('q BI /W 2 /H 2 ID \x01\x02 EI 14.1018982 0 Td Q');
  assert.equal(core.compactPdfContentStream(withInlineImage, 3), null);
});

test('compactPdfContentStream strips orphaned /MCID marked content while preserving /Artifact and strings', () => {
  const sample = [
    '/NonStruct <</MCID 0>>BDC',
    'BT /F1 12 Tf 14.123456 0 Td (Keep /MCID text) Tj ET',
    'EMC',
    '/Artifact BMC',
    '0 0 100 20 re f',
    'EMC',
    '/P << /MCID 42 >> BDC',
    '10.98765 20.12345 Td',
    'EMC'
  ].join('\n');
  const bytes = new TextEncoder().encode(sample);
  const compacted = core.compactPdfContentStream(bytes, 2, true);
  assert.ok(compacted);
  const out = new TextDecoder().decode(compacted);
  assert.ok(!out.includes('/NonStruct'), `Stripped NonStruct BDC: ${out}`);
  assert.ok(!out.includes('/MCID 42'), `Stripped P MCID BDC: ${out}`);
  assert.ok(out.includes('(Keep /MCID text)'), 'Preserved literal string untouched');
  assert.ok(out.includes('/Artifact BMC'), 'Preserved /Artifact BMC');
  assert.ok(out.includes('EMC'), 'Preserved matching /Artifact EMC');
  assert.ok(out.includes('14.12 0 Td'), 'Compacted to 2 decimals');
  assert.ok(out.includes('10.99 20.12 Td'), 'Rounded coordinates to 2 decimals');
});

test('decodeIndexedFlateImageToRgba expands RGB and Grayscale palettes including PNG predictors', () => {
  // 2x1 RGB palette image: index 0 -> (10,20,30), index 1 -> (200,150,100)
  const paletteRgb = new Uint8Array([10, 20, 30, 200, 150, 100]);
  const rawIndices = new Uint8Array([0, 1]);
  const rgbaRgb = core.decodeIndexedFlateImageToRgba(rawIndices, 2, 1, paletteRgb, 3, 1, 1);
  assert.ok(rgbaRgb);
  assert.deepEqual(Array.from(rgbaRgb), [10, 20, 30, 255, 200, 150, 100, 255]);

  // 2x1 Grayscale palette with PNG Sub filter (filter byte 1, indices [0, 1] -> deltas [0, 1])
  const paletteGray = new Uint8Array([40, 220]);
  const predIndices = new Uint8Array([1, 0, 1]);
  const rgbaGray = core.decodeIndexedFlateImageToRgba(predIndices, 2, 1, paletteGray, 1, 1, 15);
  assert.ok(rgbaGray);
  assert.deepEqual(Array.from(rgbaGray), [40, 40, 40, 255, 220, 220, 220, 255]);
});

test('quality-first image curves preserve 100% original resolution (scale === 1) across upper half and crisp Office floor', () => {
  for (const t of [0.55, 0.7, 0.85, 1.0]) {
    assert.equal(core.getImageCompressionLevel(t).scale, 1, `Image scale at ${t}`);
    assert.equal(core.getOfficeImageLevel(t).scale, 1, `Office scale at ${t}`);
    assert.equal(core.getEmbeddedPdfImageLevel(t).scale, 1, `Embedded PDF image scale at ${t}`);
  }
  // Office floor never destroys logos down to 20% resolution
  const floor = core.getOfficeImageLevel(0);
  assert.ok(floor.scale >= 0.6, `Expected Office floor scale >= 0.6, got ${floor.scale}`);
  assert.ok(floor.quality >= 0.55, `Expected Office floor quality >= 0.55, got ${floor.quality}`);
});

test('quantizeRgbaToIndexed + assembleIndexedPng builds valid W3C PNG-8 with alpha tRNS chunk', () => {
  const zlib = require('node:zlib');
  const w = 16, h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (x < 4) {
        // Fully transparent border
        rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
      } else if (x < 10) {
        // Semi-transparent watermark gear pixel
        rgba[i] = 200; rgba[i + 1] = 80; rgba[i + 2] = 90; rgba[i + 3] = 128;
      } else {
        // Crisp opaque logo red
        rgba[i] = 185; rgba[i + 1] = 20; rgba[i + 2] = 25; rgba[i + 3] = 255;
      }
    }
  }
  const q = core.quantizeRgbaToIndexed(rgba, w, h, 64);
  assert.ok(q);
  assert.ok(q.colorCount >= 3 && q.colorCount <= 64);
  assert.ok(q.paletteAlpha && q.paletteAlpha.length >= 2, 'Must preserve transparent + semi-transparent alpha in tRNS');
  const idat = new Uint8Array(zlib.deflateSync(Buffer.from(q.rawScanlines)));
  const png = core.assembleIndexedPng(w, h, q.paletteRgb, q.paletteAlpha, idat);
  assert.ok(png && png.length > 50);
  // Signature check
  assert.deepEqual(Array.from(png.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Contains IHDR, PLTE, tRNS, IDAT, IEND
  const ascii = Buffer.from(png).toString('latin1');
  for (const tag of ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']) {
    assert.ok(ascii.includes(tag), `PNG-8 missing ${tag} chunk`);
  }
});

test('padWebpToExactBytes handles both even and odd-length WebP inputs up to 200 KB', () => {
  const makeWebp = (len) => {
    const b = new Uint8Array(len);
    b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    new DataView(b.buffer).setUint32(4, len - 8, true);
    return b;
  };
  for (const baseLen of [10_240, 10_241]) {
    const padded = core.padWebpToExactBytes(makeWebp(baseLen), 204_800);
    assert.equal(padded.length, 204_800, `WebP from ${baseLen} to 204800`);
    const dv = new DataView(padded.buffer);
    assert.equal(dv.getUint32(4, true), 204_800 - 8, 'RIFF chunk size updated');
    const junkPos = baseLen + (baseLen % 2);
    assert.equal(Buffer.from(padded.slice(junkPos, junkPos + 4)).toString('ascii'), 'JUNK');
    assert.equal(dv.getUint32(junkPos + 4, true), 204_800 - junkPos - 8);
  }
});

test('padGifToExactBytes pads 10 KB GIF cleanly to exact 200 KB with valid Comment Extension', () => {
  const base = new Uint8Array(10_240);
  base.set([0x47, 0x49, 0x46, 0x38, 0x37, 0x61], 0); // GIF87a
  base[base.length - 1] = 0x3b; // Trailer
  for (const target of [10_243, 10_245, 10_500, 204_800]) {
    const padded = core.padGifToExactBytes(base, target);
    assert.equal(padded.length, target, `GIF exact size ${target}`);
    assert.equal(Buffer.from(padded.slice(0, 6)).toString('ascii'), 'GIF89a');
    assert.equal(padded[padded.length - 1], 0x3b);
    let pos = base.length - 1;
    assert.equal(padded[pos], 0x21);
    assert.equal(padded[pos + 1], 0xfe);
    pos += 2;
    while (padded[pos] !== 0x00) {
      pos += 1 + padded[pos];
    }
    assert.equal(pos, padded.length - 2, 'Sub-block chain terminates cleanly right before trailer');
  }
});




