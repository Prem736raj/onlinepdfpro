#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { createRequire } from 'node:module';
import { attribute, walk, prepareHtml, cleanPath } from './prepare-site.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, '_site');
const files = fs.readdirSync(site, { recursive: true }).filter(file => file.endsWith('.html')).map(file => file.replaceAll('\\', '/'));
const redirectLines = fs.readFileSync(path.join(root, 'src/_redirects'), 'utf8').split(/\r?\n/)
    .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
const redirects = new Map(redirectLines.map(line => line.split(/\s+/).slice(0, 2)));

test('every page applies its theme before styling or loading app.js', () => {
    let script;
    for (const file of files) {
        if (/^google[0-9a-f]+\.html$/.test(file)) continue;
        const html = fs.readFileSync(path.join(site, file), 'utf8');
        const first = html.match(/<head\b[^>]*>\s*<script id="initial-theme"[^>]*>([\s\S]*?)<\/script>/i);
        assert.ok(first, file);
        assert.equal(html.split('doctools-theme').length, 2, file);
        script ??= first[1];
        assert.equal(first[1], script, file);
    }
    for (const [saved, dark, expected] of [
        ['dark', false, 'dark'], ['light', true, 'light'], [null, true, 'dark'],
        [null, false, 'light'], ['invalid', true, 'dark'], ['blocked', true, 'dark']
    ]) {
        let applied;
        vm.runInNewContext(script, {
            localStorage: { getItem() { if (saved === 'blocked') throw Error(); return saved; } },
            window: { matchMedia: () => ({ matches: dark }) },
            document: { documentElement: { setAttribute(name, value) { applied = [name, value]; } } }
        });
        assert.deepEqual(applied, ['data-theme', expected]);
    }
});

test('the homepage focuses on six featured workflows while the directory preserves every tool', () => {
    const registry = createRequire(import.meta.url)('../src/_data/tools.js').tools;
    assert.equal(registry.length, 44);
    assert.deepEqual(registry.filter(tool => tool.featured).map(tool => tool.name).sort(), ['Compress Files', 'Image Resize', 'JPG to PDF', 'PDF Editor', 'PDF to Word', 'Remove Background']);
});

test('Cloudflare redirects use supported syntax and have no cycles or intermediate .html targets', () => {
    for (const line of redirectLines) {
        const [from, to, status] = line.split(/\s+/);
        assert.ok(from.startsWith('/'), `Relative source required: ${line}`);
        assert.match(status, /^(301|302|303|307|308)$/);
        assert.ok(!to.endsWith('.html'), `Final target required: ${line}`);
        const visited = new Set([from]);
        let target = to;
        while (redirects.has(target)) {
            assert.ok(!visited.has(target), `Redirect cycle at ${from}`);
            visited.add(target); target = redirects.get(target);
        }
        const file = target.endsWith('/') ? `${target}index.html` : `${target}.html`;
        assert.ok(fs.existsSync(path.join(site, file.slice(1))), `Missing redirect destination ${target}`);
    }
    assert.ok(!redirects.has('/about'), 'The final About route must serve its content');
});

test('every generated page has one canonical and analytics loader, with a consistent enforcing CSP', () => {
    const policy = fs.readFileSync(path.join(site, '_headers'), 'utf8').match(/^\s+Content-Security-Policy:\s*(.+)$/m)[1]
        .replace(/frame-ancestors[^;]*;\s*/g, '');
    for (const file of files) {
        const html = fs.readFileSync(path.join(site, file), 'utf8');
        if (/^google[0-9a-f]+\.html$/.test(file)) {
            assert.equal(html, fs.readFileSync(path.join(root, 'src', file), 'utf8'), 'Search Console verification must remain unchanged');
            continue;
        }
        const canonicals = [], loaders = [], policies = [], links = [], publishers = [];
        let noindex = false;
        walk(parse(html), node => {
            if (node.tagName === 'link' && attribute(node, 'rel') === 'canonical') canonicals.push(attribute(node, 'href'));
            if (node.tagName === 'script' && attribute(node, 'src') === '/js/analytics.js') loaders.push(node);
            if (node.tagName === 'meta' && attribute(node, 'http-equiv')?.toLowerCase() === 'content-security-policy') policies.push(attribute(node, 'content'));
            if (node.tagName === 'a') links.push(attribute(node, 'href'));
            if (node.tagName === 'meta' && attribute(node, 'name') === 'robots' && /noindex/.test(attribute(node, 'content') || '')) noindex = true;
            if (node.tagName === 'meta' && attribute(node, 'name') === 'google-adsense-account') publishers.push(attribute(node, 'content'));
        });
        const expected = redirects.get(cleanPath(file)) || cleanPath(file);
        if (!noindex || canonicals.length) {
            assert.equal(canonicals.length, 1, `${file}: one canonical`);
            assert.equal(canonicals[0], `https://onlinepdfpro.com${expected}`, file);
        }
        assert.equal(loaders.length, 1, `${file}: one analytics loader`);
        assert.deepEqual(publishers, ['ca-pub-3541372477756449'], `${file}: publisher ownership`);
        assert.deepEqual(policies, [policy], `${file}: shared CSP`);
        for (const link of links) if (link?.startsWith('/') || link?.startsWith('https://onlinepdfpro.com/')) {
            assert.ok(!/\.html(?:[?#]|$)/.test(link), `${file}: navigation still points to ${link}`);
        }
    }
});

test('Cloudflare analytics beacon and collection endpoint are permitted by both CSP modes', () => {
    for (const filename of ['src/_headers', '_headers', '_site/_headers']) {
        const lines = fs.readFileSync(path.join(root, filename), 'utf8').split(/\r?\n/);
        const policies = lines.filter(line => /^\s+Content-Security-Policy(?:-Report-Only)?:/.test(line));
        assert.equal(policies.length, 2, filename);
        for (const line of policies) {
            const directives = Object.fromEntries(line.slice(line.indexOf(':') + 1).split(';')
                .map(part => part.trim().split(/\s+/)).filter(parts => parts[0]).map(parts => [parts[0], parts.slice(1)]));
            assert.ok(new Set(directives['script-src']).has('https://static.cloudflareinsights.com'), filename + ': beacon');
            assert.ok(new Set(directives['connect-src']).has('https://cloudflareinsights.com'), filename + ': collection');
        }
    }
});
test('HTML preparation removes empty ad gaps while preserving populated containers', () => {
    const html = '<html><head></head><body><div class="banner-ad-spacer"> \n<!-- reserved --></div><div class="banner-ad-spacer"><p>Useful content</p></div></body></html>';
    const result = prepareHtml(html, { canonicalPath: '/', routes: new Map(), csp: "default-src 'self'" });
    assert.ok(!result.includes('reserved'));
    assert.ok(result.includes('<div class="banner-ad-spacer"><p>Useful content</p></div>'));
    assert.equal(prepareHtml(result, { canonicalPath: '/', routes: new Map(), csp: "default-src 'self'" }), result);
});

test('conversion and AI pages work without a human verification widget', () => {
    for (const tool of ['chat-with-pdf', 'pdf-summarizer', 'pdf-to-flashcards', 'word-to-pdf', 'pdf-to-word']) {
        const html = fs.readFileSync(path.join(site, 'tools', tool + '.html'), 'utf8');
        assert.doesNotMatch(html, /turnstile|verify you are human|complete the security check/i, tool);
    }
});

test('the clean sitemap contains real canonical pages without removed study materials', () => {
    const urls = [...fs.readFileSync(path.join(site, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
    assert.equal(new Set(urls).size, urls.length);
    assert.ok(!urls.some(url => url.includes('.html') || /study-materials|dbms-notes|viewstudymaterials/.test(url)));
    for (const url of urls) {
        const pathname = new URL(url).pathname;
        const file = pathname.endsWith('/') ? `${pathname}index.html` : `${pathname}.html`;
        assert.ok(fs.existsSync(path.join(site, file.slice(1))), `Sitemap target missing: ${url}`);
    }
});

test('deleted study material routes and assets are absent so requests fall through to 404', () => {
    for (const removed of ['study-materials.html', 'products/dbms-notes.html', 'viewstudymaterials.html', 'assets/study-materials', 'js/store.js', 'css/product-detail.css']) {
        assert.equal(fs.existsSync(path.join(site, removed)), false, `Removed study material artifact still generated: ${removed}`);
    }
    const redirectsContent = fs.readFileSync(path.join(root, 'src/_redirects'), 'utf8');
    assert.ok(!/study-materials|dbms-notes|viewstudymaterials/.test(redirectsContent), 'No redirects should point to deleted study material routes');
    const swContent = fs.readFileSync(path.join(site, 'sw.js'), 'utf8');
    assert.ok(!/study-materials|store\.js/.test(swContent), 'Service Worker must not reference deleted study material routes or store.js');
});

test('HTML preparation preserves executable scripts and user-facing content while fixing URLs', () => {
    const script = '<script>const sample = "<a href=\"/tools.html\">";\nconst prices = [1, 2];</script>';
    const html = `<!doctype html><html><head><link rel="canonical" href="https://onlinepdfpro.com/about.html">${script}</head><body><a href="/tools.html?q=pdf&amp;type=image#results">Tools</a><p>A &amp; B</p></body></html>`;
    const result = prepareHtml(html, { canonicalPath: '/about', routes: new Map([['/tools.html', '/tools']]), csp: "default-src 'self'" });
    assert.ok(result.includes(script), 'Inline application code must remain byte-identical');
    assert.ok(result.includes('/tools?q=pdf&amp;type=image#results'));
    assert.ok(result.includes('<p>A &amp; B</p>'));
    assert.equal(prepareHtml(result, { canonicalPath: '/about', routes: new Map([['/tools.html', '/tools']]), csp: "default-src 'self'" }), result, 'Preparation must be idempotent');
});
