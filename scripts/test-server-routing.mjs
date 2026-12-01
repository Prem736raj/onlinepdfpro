import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  parseRedirects,
  resolveRedirect,
  resolveStaticFile,
} = require('./server-routing.js');

test('parseRedirects ignores comments and blank lines and parses status codes', () => {
  const sample = `
    # Comment line
    /about.html /about 301
    /tools/ocr /tools/image-to-text 302
    /tools/qr-generator /tools/qr-code-generator
  `;
  const rules = parseRedirects(sample);
  assert.equal(rules.size, 3);
  assert.deepEqual(rules.get('/about.html'), { to: '/about', status: 301 });
  assert.deepEqual(rules.get('/tools/ocr'), { to: '/tools/image-to-text', status: 302 });
  assert.deepEqual(rules.get('/tools/qr-generator'), { to: '/tools/qr-code-generator', status: 301 });
});

test('resolveRedirect matches exact paths and preserves query strings', () => {
  const rules = parseRedirects('/tools/qr-generator /tools/qr-code-generator 301\n');
  assert.deepEqual(
    resolveRedirect('/tools/qr-generator', '?text=hello', rules),
    { location: '/tools/qr-code-generator?text=hello', status: 301 }
  );
  assert.equal(resolveRedirect('/tools/qr-code-generator', '', rules), null);
});

test('resolveStaticFile resolves clean URLs, handles /tools vs tools/ collision, and blocks path traversal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onlinepdfpro-routing-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Home</h1>');
    fs.writeFileSync(path.join(tmpDir, 'tools.html'), '<h1>Tools</h1>');
    fs.mkdirSync(path.join(tmpDir, 'tools'));
    fs.writeFileSync(path.join(tmpDir, 'tools', 'merge-pdf.html'), '<h1>Merge</h1>');

    assert.equal(resolveStaticFile(tmpDir, '/'), path.join(tmpDir, 'index.html'));
    assert.equal(resolveStaticFile(tmpDir, '/tools'), path.join(tmpDir, 'tools.html'));
    assert.equal(resolveStaticFile(tmpDir, '/tools/'), path.join(tmpDir, 'tools.html'));
    assert.equal(resolveStaticFile(tmpDir, '/tools/merge-pdf'), path.join(tmpDir, 'tools', 'merge-pdf.html'));
    assert.equal(resolveStaticFile(tmpDir, '/does-not-exist'), null);
    assert.equal(resolveStaticFile(tmpDir, '/../package.json'), null);
    assert.equal(resolveStaticFile(tmpDir, '/%2e%2e/package.json'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
