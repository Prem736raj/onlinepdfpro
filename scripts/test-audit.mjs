#!/usr/bin/env node
// Regression coverage for authentication visibility and clean-URL offline use.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { walk, attribute, prepareHtml } from './prepare-site.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const pages = fs.readdirSync(path.join(root, '_site'), { recursive: true })
    .filter(file => file.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(file));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('every served HTML document has a canonical; any legacy Sign Out button is directly hidden', () => {
    for (const file of pages) {
        let canonicals = 0;
        walk(parse(read(`_site/${file}`)), node => {
            if (node.tagName === 'link' && attribute(node, 'rel') === 'canonical') canonicals++;
            if (attribute(node, 'id') !== 'logoutBtn') return;
            assert.notEqual(attribute(node, 'hidden'), undefined, file);
            assert.match(attribute(node, 'style'), /display\s*:\s*none\s*;/, file);
        });
        assert.equal(canonicals, 1, file);
    }
});

test('all internal anchor destinations exist and avoid support aliases', () => {
    for (const file of pages) {
        walk(parse(read(`_site/${file}`)), node => {
            if (node.tagName !== 'a') return;
            const href = attribute(node, 'href');
            if (!href || href.startsWith('#')) return;
            const url = new URL(href, `https://onlinepdfpro.com/${file.replaceAll('\\', '/')}`);
            if (url.origin !== 'https://onlinepdfpro.com') return;
            assert.ok(!/^\/support(?:\.html|\/)?$/.test(url.pathname), `${file}: ${href}`);
            const target = url.pathname.endsWith('/') ? `${url.pathname}index.html` : `${url.pathname}.html`;
            assert.ok(fs.existsSync(path.join(root, '_site', target.slice(1))) ||
                fs.existsSync(path.join(root, '_site', url.pathname.slice(1))), `${file}: ${href}`);
        });
    }
});

test('preparation adds missing canonicals idempotently and cleans redirect fallbacks', () => {
    const input = '<!doctype html><html><head><meta http-equiv="refresh" content="0; url=/help.html"></head><body></body></html>';
    const options = { canonicalPath: '/login', routes: new Map([['/help.html', '/help']]), csp: "default-src 'self'" };
    const result = prepareHtml(input, options);
    assert.match(result, /rel="canonical" href="https:\/\/onlinepdfpro.com\/login"/);
    assert.match(result, /content="0; url=\/help"/);
    assert.match(result, /Content-Security-Policy/);
    assert.match(result, /\/js\/analytics.js/);
    assert.equal(prepareHtml(result, options), result);
});

test('compression placeholders are excluded from snippets while upload instructions remain eligible', () => {
    const document = parse(read('_site/tools/compress-pdf.html'));
    const ids = new Map();
    walk(document, node => { if (attribute(node, 'id')) ids.set(attribute(node, 'id'), node); });
    for (const id of ['processingSection', 'resultsSection', 'processingList', 'resultsList', 'autoClear']) {
        assert.notEqual(attribute(ids.get(id), 'data-nosnippet'), undefined, id);
    }
    assert.equal(attribute(ids.get('uploadZone'), 'data-nosnippet'), undefined);
    assert.match(read('_site/tools/compress-pdf.html'), /up to 100 MB per file/);
    assert.match(read('_site/tools/compress-pdf.html'), /approach your requested size as closely as possible without destroying readability/);
});

function workerFixture() {
    const origin = 'https://onlinepdfpro.com', handlers = {}, entries = new Map();
    let offline = false;
    const key = input => new URL(typeof input === 'string' ? input : input.url, origin).pathname;
    const cache = {
        async add(input) { entries.set(key(input), new Response(`cached:${key(input)}`)); },
        async put(input, response) { entries.set(key(input), response); }
    };
    const WorkerRequest = class extends Request { constructor(input, options) { super(typeof input === "string" ? new URL(input, origin) : input, options); } };
    const context = vm.createContext({ URL, Request: WorkerRequest, Response, console, Promise,
        self: { location: { origin }, clients: { claim() {} }, skipWaiting() {}, addEventListener: (event, handler) => { handlers[event] = handler; } },
        caches: { async open() { return cache; }, async match(input) { return entries.get(key(input))?.clone(); }, async keys() { return []; }, async delete() {} },
        async fetch(request) { if (offline) throw new Error('offline'); return new Response(`network:${key(request)}`); }
    });
    vm.runInContext(read('_site/sw.js'), context);
    return { entries, context, handlers, setOffline: () => { offline = true; }, async install() { let pending; handlers.install({ waitUntil: value => { pending = value; } }); await pending; },
        async navigate(pathname) { let result; const pending = []; handlers.fetch({ request: new Request(origin + pathname, { headers: { accept: 'text/html' } }), respondWith: value => { result = value; }, waitUntil: value => pending.push(value) }); const response = await result; await Promise.all(pending); return response; } };
}

test('the worker leaves third-party resources to the browser without requiring worker connect-src permission', () => {
    const fixture = workerFixture();
    for (const url of [
        'https://fonts.googleapis.com/css2?family=Playfair+Display&display=swap',
        'https://fonts.gstatic.com/example.woff2',
        'https://cdn.jsdelivr.net/example.js',
        'https://example.com/image.png',
        'https://example.com/api',
        'blob:https://onlinepdfpro.com/example'
    ]) {
        let intercepted = false;
        fixture.handlers.fetch({ request: new Request(url), respondWith: () => { intercepted = true; }, waitUntil() {} });
        assert.equal(intercepted, false, `Worker unexpectedly intercepted ${url}`);
    }
});

test('offline core pages share cache entries across clean, .html, query, and support aliases', async () => {
    const fixture = workerFixture(); await fixture.install(); fixture.setOffline();
    for (const pathname of ['/', '/index.html', '/about', '/about.html', '/tools', '/tools.html', '/help', '/help.html', '/support', '/support.html']) {
        const response = await fixture.navigate(pathname + '?offline=1');
        assert.equal(response.status, 200, pathname);
        assert.match(await response.text(), /^cached:/, pathname);
    }
    assert.ok(![...fixture.entries.keys()].some(key => key.endsWith('.html')));
});

test('visited tool pages are available offline through canonical and legacy URLs', async () => {
    const fixture = workerFixture(); await fixture.install();
    await fixture.navigate('/tools/compress-pdf.html?quality=80');
    await fixture.navigate('/tools/add-page-numbers.html');
    fixture.setOffline();
    for (const pathname of ['/tools/compress-pdf', '/tools/compress-pdf.html', '/tools/add-page-numbers', '/tools/add-page-numbers-to-pdf']) {
        assert.match(await (await fixture.navigate(pathname)).text(), /^network:/, pathname);
    }
    assert.equal(await (await fixture.navigate('/never-visited')).text(), 'cached:/404');
});

test('every explicit redirect has the same offline destination', () => {
    const fixture = workerFixture();
    for (const line of read('src/_redirects').split(/\r?\n/).filter(line => line.startsWith('/'))) {
        const [from, to] = line.split(/\s+/);
        const request = vm.runInContext(`pageCacheKey(new URL(${JSON.stringify(`https://onlinepdfpro.com${from}`)}))`, fixture.context);
        assert.equal(new URL(request.url).pathname, to, from);
    }
});

test('external fonts and styles load on cold, worker-controlled navigations under production CSP', async (t) => {
    let puppeteer;
    try { ({ default: puppeteer } = await import('puppeteer')); }
    catch { t.skip('Puppeteer unavailable'); return; }

    // Two real origins reproduce the Google Fonts loading path without an
    // internet dependency: styles/fonts are allowed, worker fetch() is not.
    const font = fs.readFileSync(path.join(root, '_site/fonts/pdf-editor/Tinos-Italic.ttf'));
    const fontServer = http.createServer((request, response) => {
        response.setHeader('Access-Control-Allow-Origin', '*');
        response.setHeader('Cache-Control', 'no-store');
        if (request.url === '/font.ttf') {
            response.writeHead(200, { 'Content-Type': 'font/ttf' }); response.end(font);
        } else {
            const family = request.url === '/imported.css' ? 'ImportedFont' : 'LinkedFont';
            response.writeHead(200, { 'Content-Type': 'text/css' });
            response.end(`@font-face{font-family:${family};src:url('/font.ttf');font-style:italic;font-weight:400}`);
        }
    });
    await new Promise(resolve => fontServer.listen(0, '127.0.0.1', resolve));
    const fontOrigin = `http://127.0.0.1:${fontServer.address().port}`;
    const csp = read('src/_headers').match(/^\s+Content-Security-Policy: (.+)$/m)[1]
        .replaceAll('https://fonts.googleapis.com', fontOrigin).replaceAll('https://fonts.gstatic.com', fontOrigin);
    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        response.setHeader('Content-Security-Policy', csp);
        response.setHeader('Cache-Control', 'no-store');
        if (url.pathname === '/font-test.css') {
            response.writeHead(200, { 'Content-Type': 'text/css' });
            response.end(`@import url('${fontOrigin}/imported.css');`); return;
        }
        if (url.pathname.startsWith('/font-test/')) {
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end(`<!doctype html><html><head><link rel="stylesheet" href="/font-test.css"><link rel="stylesheet" href="${fontOrigin}/linked.css"></head><body>
                <h1 style="font-family:ImportedFont,serif;font-style:italic">Free PDF Tools</h1>
                <p style="font-family:LinkedFont,serif;font-style:italic">Simple Document Tasks</p>
                <script>navigator.serviceWorker.register('/sw.js')</script></body></html>`); return;
        }
        // Serve the actual built worker and its precache assets.
        let file = path.resolve(root, '_site', '.' + url.pathname);
        const site = path.join(root, '_site');
        if (!file.startsWith(site + path.sep) && file !== site) { response.writeHead(403); response.end(); return; }
        if (fs.existsSync(file + '.html')) file += '.html';
        else if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
        const type = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' }[path.extname(file)] || 'application/octet-stream';
        response.writeHead(200, { 'Content-Type': type }); response.end(fs.readFileSync(file));
    });
    let browser;
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = `http://127.0.0.1:${server.address().port}`;
        browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage();
        const session = await page.createCDPSession();
        await session.send('DOM.enable'); await session.send('CSS.enable');
        const checkFonts = async label => {
            await page.evaluate(() => document.fonts.ready);
            for (const selector of ['h1', 'p']) {
                const { root: document } = await session.send('DOM.getDocument');
                const { nodeId } = await session.send('DOM.querySelector', { nodeId: document.nodeId, selector });
                const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
                assert.ok(fonts.length && fonts.every(font => font.isCustomFont), `${label}: ${selector} fell back to a system font`);
            }
        };
        await page.goto(origin + '/font-test/first', { waitUntil: 'load' });
        await checkFonts('first visit');
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        // Native font loading must work with a cold HTTP cache on every page,
        // including CSS @imports, after the worker has taken control.
        for (const route of ['second', 'third']) {
            await session.send('Network.clearBrowserCache');
            await page.goto(origin + '/font-test/' + route, { waitUntil: 'load' });
            assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
            await checkFonts(route);
        }
        await session.send('Network.clearBrowserCache');
        await page.reload({ waitUntil: 'load' }); await checkFonts('normal reload');
        await page.setBypassServiceWorker(true);
        await session.send('Network.clearBrowserCache');
        await page.reload({ waitUntil: 'load' }); await checkFonts('hard reload');
    } finally {
        if (browser) await browser.close();
        server.closeAllConnections(); fontServer.closeAllConnections();
        await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => fontServer.close(resolve))]);
    }
});

test('Chromium renders accessible navigation and uses the actual Service Worker offline', async (t) => {
    let puppeteer;
    try {
        ({ default: puppeteer } = await import('puppeteer'));
    } catch {
        t.skip('Puppeteer unavailable');
        return;
    }
    const redirects = new Map(read('src/_redirects').split(/\r?\n/).filter(line => line.startsWith('/'))
        .map(line => line.split(/\s+/).slice(0, 2)));
    const site = path.join(root, '_site');
    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        if (redirects.has(url.pathname)) {
            response.writeHead(301, { Location: redirects.get(url.pathname) + url.search }); response.end(); return;
        }
        let file = path.resolve(site, '.' + url.pathname);
        if (!file.startsWith(site + path.sep) && file !== site) { response.writeHead(403); response.end(); return; }
        if (fs.existsSync(file + '.html')) file += '.html';
        else if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
        const type = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
            '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
        response.writeHead(200, { 'Content-Type': type }); response.end(fs.readFileSync(file));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage();
        const origin = `http://127.0.0.1:${server.address().port}`;
        await page.setRequestInterception(true);
        page.on('request', request => request.url().startsWith(origin) || request.url().startsWith('data:') || request.url().startsWith('blob:')
            ? request.continue() : request.respond({ status: 200, contentType: 'application/javascript', body: '' }));
        await page.evaluateOnNewDocument(() => {
            localStorage.setItem('onlinepdfpro-analytics-consent-v1', 'denied');
            const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
            window.__workerRegistrations = [];
            navigator.serviceWorker.register = (...args) => {
                window.__workerRegistrations.push(args[0]);
                return register(...args);
            };
        });
        await page.goto(origin, { waitUntil: 'load' });
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        assert.deepEqual(await page.evaluate(() => window.__workerRegistrations), ['/sw.js'],
            'A page should register its worker once');
        const sizes = await page.evaluate(() => [0, 1, 1024, 1536, 1048576].map(bytes => [
            OnlinePDFPro.FileUploader.formatSize(bytes), OnlinePDFPro.Utils.formatFileSize(bytes)
        ]));
        assert.deepEqual(sizes, ['0 Bytes', '1 Bytes', '1 KB', '1.5 KB', '1 MB'].map(size => [size, size]));
        assert.deepEqual(await page.evaluate(async () => {
            const file = new File([new Uint8Array([0, 127, 128, 255])], 'binary.pdf');
            return Array.from(new Uint8Array(await OnlinePDFPro.Utils.readFileAsArrayBuffer(file)));
        }), [0, 127, 128, 255], 'Shared file reads must preserve binary bytes');
        assert.equal(await page.evaluate(async () => {
            try { await OnlinePDFPro.Utils.readFileAsArrayBuffer({}); return false; }
            catch (error) { return error instanceof TypeError; }
        }), true, 'An invalid file must reject instead of leaving processing pending');
        assert.equal(await page.$('#logoutBtn'), null);
        for (const removed of ['.hp-hero-ctas', '.hp-search-wrap', '#security-architecture', '#capabilities', '#how-it-works', '#faq']) {
            assert.equal(await page.$(removed), null, `Removed homepage element still present: ${removed}`);
        }
        const footerStyles = await page.evaluate(() => {
            const pick = el => {
                const style = getComputedStyle(el);
                return { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight, color: style.color };
            };
            return {
                link: pick(document.querySelector('.hp-footer a[href="/dmca"]')),
                cookie: pick(document.querySelector('#footerCookiePreferences'))
            };
        });
        assert.deepEqual(footerStyles.cookie, footerStyles.link, 'Cookie Preferences button must match legal footer links');
        assert.equal(await page.$eval('svg[aria-label="PRIVACY FREEDOM SIMPLICITY SECURITY TRUST"]', el =>
            [...el.querySelectorAll('text')].map(text => text.textContent).join(' ')), 'PRIVACY FREEDOM SIMPLICITY SECURITY TRUST');
        for (const width of [390, 1280]) {
            await page.setViewport({ width, height: 900 });
            await page.goto(origin + '/tools', { waitUntil: 'load' });
            assert.equal(await page.$$eval('.tp-card', cards => cards.length), 44);
            assert.equal(await page.$$eval('.tp-card', cards => cards.every(card => !!card.querySelector('h3.tp-card-name'))), true);
            assert.equal(await page.$eval('#menuToggle span', span => span.getAttribute('aria-hidden')), 'true');
            if (width === 390) {
                await page.click('#menuToggle');
                assert.equal(await page.$eval('#menuToggle', button => button.getAttribute('aria-expanded')), 'true');
                assert.equal(await page.$eval('#menuToggle span', span => span.getAttribute('aria-hidden')), 'true');
                await page.click('#menuToggle');
                assert.equal(await page.$eval('#menuToggle', button => button.getAttribute('aria-expanded')), 'false');
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        }
        await page.goto(origin + '/tools/compress-pdf', { waitUntil: 'load' });
        await page.waitForFunction(async () => !!(await caches.match('/tools/compress-pdf')));
        await page.setOfflineMode(true);
        for (const route of ['/', '/index.html', '/tools', '/tools.html', '/about', '/about.html', '/tools/compress-pdf.html', '/tools/compress-pdf']) {
            await page.goto(origin + route, { waitUntil: 'load' });
            assert.ok(await page.$('h1'), `Offline page missing heading: ${route}`);
        }
    } finally {
        if (browser) await browser.close();
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
});
