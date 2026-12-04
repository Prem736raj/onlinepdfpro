#!/usr/bin/env node
// Validate the deployable artifact, including dependencies loaded only by tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { parseRedirects, resolveStaticFile } from './server-routing.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, '_site');
const origin = 'https://onlinepdfpro.com';
const redirects = parseRedirects(fs.readFileSync(path.join(site, '_redirects'), 'utf8'));
const files = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
const builtFiles = files(site);

function assertLocalTarget(value, from) {
    if (!value || value.startsWith('#')) return;
    const url = new URL(value, origin + '/' + path.relative(site, from).replaceAll('\\', '/'));
    if (url.origin !== origin) return;
    let pathname = url.pathname;
    const visited = new Set();
    while (redirects.has(pathname)) {
        assert.ok(!visited.has(pathname), `Redirect cycle for ${value} in ${from}`);
        visited.add(pathname);
        pathname = redirects.get(pathname).to;
    }
    assert.ok(resolveStaticFile(site, pathname), `Missing ${value} referenced by ${path.relative(site, from)}`);
}

test('all published HTML scripts, styles, images and manifest links resolve locally', () => {
    for (const file of builtFiles.filter(file => file.endsWith('.html'))) {
        const document = parse(fs.readFileSync(file, 'utf8'));
        const visit = node => {
            const attrs = Object.fromEntries((node.attrs || []).map(attr => [attr.name, attr.value]));
            if (['script', 'img', 'source', 'iframe', 'audio', 'video'].includes(node.tagName)) assertLocalTarget(attrs.src, file);
            if (node.tagName === 'video') assertLocalTarget(attrs.poster, file);
            if (node.tagName === 'link' && /stylesheet|icon|manifest|preload|modulepreload/.test(attrs.rel || '')) assertLocalTarget(attrs.href, file);
            node.childNodes?.forEach(visit);
        };
        visit(document);
    }
});

test('local CSS assets and browser module imports resolve in the built site', () => {
    for (const file of builtFiles.filter(file => /\.(css|js)$/.test(file) && !file.includes(`${path.sep}vendor${path.sep}`))) {
        const source = fs.readFileSync(file, 'utf8');
        const pattern = file.endsWith('.css') ? /url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/g
            : /(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
        for (const match of source.matchAll(pattern)) assertLocalTarget(match[1], file);
    }
});

test('every public page loads the shared runtime once without a second worker registration', () => {
    for (const file of builtFiles.filter(file => file.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(path.basename(file)))) {
        let runtimeCount = 0;
        const visit = node => {
            if (node.tagName === 'script') {
                const src = node.attrs.find(attr => attr.name === 'src')?.value;
                if (src && new URL(src, origin).pathname === '/js/app.js') runtimeCount++;
                if (!src) {
                    const source = node.childNodes.map(child => child.value || '').join('');
                    assert.doesNotMatch(source, /navigator\s*\.\s*serviceWorker\s*\.\s*register\b/,
                        `Duplicate worker registration in ${path.relative(site, file)}`);
                }
            }
            node.childNodes?.forEach(visit);
        };
        visit(parse(fs.readFileSync(file, 'utf8')));
        assert.equal(runtimeCount, 1, `Shared runtime must load once in ${path.relative(site, file)}`);
    }
});

test('PWA icons and shortcut routes exist, and internal build modules stay private', () => {
    const manifestFile = path.join(site, 'site.webmanifest');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    for (const item of [...manifest.icons, ...manifest.shortcuts]) {
        assertLocalTarget(item.src || item.url, manifestFile);
        for (const icon of item.icons || []) assertLocalTarget(icon.src, manifestFile);
    }
    assert.equal(fs.existsSync(path.join(site, '_data')), false, 'Eleventy data modules must not be deployed as browser assets');
});
