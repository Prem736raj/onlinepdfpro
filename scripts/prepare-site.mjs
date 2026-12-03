#!/usr/bin/env node
// Eleventy copies standalone tools as well as rendering Nunjucks templates.
// Apply shared production metadata to BOTH kinds of page, using parsed HTML
// locations so document scripts, styles, and tool markup remain byte-identical.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'parse5';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const origin = 'https://onlinepdfpro.com';
export const cleanPath = relative => {
    const url = `/${relative.replaceAll('\\', '/')}`;
    if (url === '/index.html') return '/';
    return url.endsWith('/index.html') ? url.slice(0, -10) : url.replace(/\.html$/, '');
};
export function walk(node, visit) {
    visit(node);
    for (const child of node.childNodes || []) walk(child, visit);
    if (node.content) walk(node.content, visit);
}
export const attribute = (node, name) => node.attrs?.find(attr => attr.name === name)?.value;
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

export function prepareHtml(html, { canonicalPath, routes, aliases = new Map(), csp }) {
    const document = parse(html, { sourceCodeLocationInfo: true });
    const edits = [];
    const change = (node, name, value) => {
        const location = node.sourceCodeLocation?.attrs?.[name];
        if (location && attribute(node, name) !== value) edits.push({ start: location.startOffset, end: location.endOffset,
            text: `${name}="${escapeAttribute(value)}"` });
    };
    const normalizeUrl = value => {
        if (!value || value.startsWith('#')) return value;
        let parsed;
        try { parsed = new URL(value, `${origin}${canonicalPath}`); } catch { return value; }
        if (parsed.origin !== origin) return value;
        const target = aliases.get(parsed.pathname) || routes.get(parsed.pathname);
        if (!target) return value;
        const suffix = parsed.search + parsed.hash;
        return value.startsWith('https://') ? `${origin}${target}${suffix}` : `${target}${suffix}`;
    };
    let hasCsp = false;
    let hasAnalytics = false;
    let hasCanonical = false;
    let hasPublisher = false;
    let hasAdSenseScript = false;
    let hasCookieBanner = false;
    let hasMobileWebApp = false;
    let hasAppleWebApp = false;
    let hasAppleStatusBar = false;
    let hasAppleTitle = false;
    let head;
    let body;
    walk(document, node => {
        if (node.tagName === 'head') head = node;
        if (node.tagName === 'body') body = node;
        if (attribute(node, 'id') === 'cookieConsentBanner') hasCookieBanner = true;
        if (node.tagName === 'img') {
            const alt = attribute(node, 'alt');
            if (alt === undefined || alt === null || alt.trim() === '') {
                const src = attribute(node, 'src') || '';
                const desc = src.includes('logo') ? 'OnlinePDFPro logo' : 'OnlinePDFPro Document Tool';
                if (node.sourceCodeLocation?.attrs?.alt) {
                    change(node, 'alt', desc);
                } else if (node.sourceCodeLocation?.startTag) {
                    const at = node.sourceCodeLocation.startTag.endOffset - 1;
                    edits.push({ start: at, end: at, text: ` alt="${desc}"` });
                }
            }
        }
        if (node.tagName === 'div' && (attribute(node, 'class') || '').split(/\s+/).includes('banner-ad-spacer')
            && (node.childNodes || []).every(child => child.nodeName === '#comment' || (child.nodeName === '#text' && !child.value.trim()))) {
            const location = node.sourceCodeLocation;
            if (location) edits.push({ start: location.startOffset, end: location.endOffset, text: '' });
        }
        if (node.tagName === 'script' && attribute(node, 'src')?.startsWith('/js/analytics.js')) hasAnalytics = true;
        if (node.tagName === 'script' && (attribute(node, 'src') || '').includes('pagead2.googlesyndication.com')) hasAdSenseScript = true;
        if (node.tagName === 'script') {
            const source = attribute(node, 'src') || '';
            const isSupabase = /^https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2(?:\.|$)/.test(source);
            if (isSupabase) change(node, 'src', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1');
            if ((isSupabase || /^\/js\/auth\.js(?:\?|$)/.test(source)) && attribute(node, 'defer') === undefined) {
                const location = node.sourceCodeLocation?.startTag;
                if (location) edits.push({ start: location.endOffset - 1, end: location.endOffset - 1, text: ' defer' });
            }
        }
        if (node.tagName === 'a' || node.tagName === 'link') {
            const href = attribute(node, 'href');
            if (href) change(node, 'href', normalizeUrl(href));
        }
        if (node.tagName === 'meta') {
            const key = attribute(node, 'property') || attribute(node, 'name');
            if (key === 'mobile-web-app-capable') hasMobileWebApp = true;
            if (key === 'apple-mobile-web-app-capable') hasAppleWebApp = true;
            if (key === 'apple-mobile-web-app-status-bar-style') hasAppleStatusBar = true;
            if (key === 'apple-mobile-web-app-title') hasAppleTitle = true;
            if (key === 'google-adsense-account') {
                hasPublisher = true;
                change(node, 'content', 'ca-pub-3541372477756449');
            }
            if (key === 'robots' && canonicalPath === '/history') change(node, 'content', 'noindex, follow');
            if (key === 'og:url' || key === 'twitter:url') change(node, 'content', `${origin}${canonicalPath}`);
            if ((attribute(node, 'http-equiv') || '').toLowerCase() === 'refresh') {
                const content = attribute(node, 'content') || '';
                change(node, 'content', content.replace(/(url=)(.+)$/i, (_, prefix, url) => prefix + normalizeUrl(url.trim())));
            }
            if ((attribute(node, 'http-equiv') || '').toLowerCase() === 'content-security-policy') {
                hasCsp = true;
                if (csp) change(node, 'content', csp);
            }
        }
        if (node.tagName === 'link' && attribute(node, 'rel') === 'canonical') {
            hasCanonical = true;
            // Legacy alias pages identify their replacement, not themselves.
            change(node, 'href', `${origin}${aliases.get(canonicalPath) || canonicalPath}`);
        }
        if (node.tagName === 'script' && attribute(node, 'type') === 'application/ld+json') {
            const textNode = node.childNodes?.[0];
            if (!textNode?.value) return;
            let data;
            try { data = JSON.parse(textNode.value); } catch { throw new Error(`Invalid JSON-LD on ${canonicalPath}`); }
            const normalizeData = value => {
                if (typeof value === 'string') return value.startsWith(origin) ? normalizeUrl(value) : value;
                if (Array.isArray(value)) return value.map(normalizeData);
                if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeData(item)]));
                return value;
            };
            const normalized = normalizeData(data);
            // Standalone legacy pages carry a copy of the old site description.
            // Keep their shared structured metadata consistent with the product.
            const updateSiteDescription = value => {
                if (Array.isArray(value)) value.forEach(updateSiteDescription);
                else if (value && typeof value === 'object') {
                    if (value['@type'] === 'WebSite' && value.url === `${origin}/`) {
                        value.description = 'Free browser PDF tools to merge, split, compress, edit, sign, and convert documents privately.';
                    }
                    Object.values(value).forEach(updateSiteDescription);
                }
            };
            updateSiteDescription(normalized);
            if (JSON.stringify(normalized) !== JSON.stringify(data)) {
                const location = textNode.sourceCodeLocation;
                edits.push({ start: location.startOffset, end: location.endOffset,
                    text: JSON.stringify(normalized).replaceAll('<', '\\u003c') });
            }
        }
    });
    if (!hasCanonical && head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        edits.push({ start: at, end: at, text: `<link rel="canonical" href="${origin}${aliases.get(canonicalPath) || canonicalPath}">` });
    }
    if (!hasPublisher && head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        // Ownership metadata makes no advertising or tracking request.
        edits.push({ start: at, end: at, text: '<meta name="google-adsense-account" content="ca-pub-3541372477756449">' });
    }
    if (!hasAdSenseScript && head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        const existing = edits.find(edit => edit.start === at && edit.end === at);
        const tag = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3541372477756449" crossorigin="anonymous"></script>';
        if (existing) existing.text += tag;
        else edits.push({ start: at, end: at, text: tag });
    }
    if (!hasCsp && csp && head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        edits.push({ start: at, end: at, text: `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">` });
    }
    if (head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        let pwaMeta = '';
        if (!hasMobileWebApp) pwaMeta += '<meta name="mobile-web-app-capable" content="yes">';
        if (!hasAppleWebApp) pwaMeta += '<meta name="apple-mobile-web-app-capable" content="yes">';
        if (!hasAppleStatusBar) pwaMeta += '<meta name="apple-mobile-web-app-status-bar-style" content="default">';
        if (!hasAppleTitle) pwaMeta += '<meta name="apple-mobile-web-app-title" content="OnlinePDFPro">';
        if (pwaMeta) {
            const existing = edits.find(edit => edit.start === at && edit.end === at);
            if (existing) existing.text += pwaMeta;
            else edits.push({ start: at, end: at, text: pwaMeta });
        }
    }
    if (!hasAnalytics && head?.sourceCodeLocation?.endTag) {
        const at = head.sourceCodeLocation.endTag.startOffset;
        const markup = '<link rel="stylesheet" href="/css/analytics.css"><script defer src="/js/analytics.js"></script>';
        const existing = edits.find(edit => edit.start === at && edit.end === at);
        if (existing) existing.text += markup;
        else edits.push({ start: at, end: at, text: markup });
    }
    if (!hasCookieBanner && body?.sourceCodeLocation?.endTag) {
        const at = body.sourceCodeLocation.endTag.startOffset;
        const bannerHtml = '<aside id="cookieConsentBanner" class="cookie-consent-banner" role="region" aria-label="Cookie Consent &amp; Privacy Choices" style="display:none;"><div class="cookie-consent-container"><div class="cookie-consent-text"><p><strong>Cookie &amp; Privacy Notice:</strong> OnlinePDFPro uses cookies to analyze site traffic, personalize content, and serve relevant advertisements via Google AdSense. Learn more in our <a href="/privacy">Privacy &amp; Cookie Policy</a>.</p></div><div class="cookie-consent-actions"><button type="button" id="cookieConsentAccept" class="cookie-btn cookie-btn-accept">Accept All Cookies</button><button type="button" id="cookieConsentDecline" class="cookie-btn cookie-btn-decline">Essential Only</button></div></div></aside>';
        edits.push({ start: at, end: at, text: bannerHtml });
    }
    // One attribute may be touched first as a URL and then as its canonical.
    const unique = new Map();
    for (const edit of edits) {
        const key = `${edit.start}:${edit.end}`;
        const previous = unique.get(key);
        // Distinct additions at one position must all survive. Replacements
        // still use the last value when an attribute is normalized twice.
        if (previous && edit.start === edit.end) previous.text += edit.text;
        else unique.set(key, { ...edit });
    }
    for (const edit of [...unique.values()].sort((a, b) => b.start - a.start)) html = html.slice(0, edit.start) + edit.text + html.slice(edit.end);
    return html;
}

export async function prepareSite() {
    const site = path.join(root, '_site');
    const files = [];
    const collect = async (directory, prefix = '') => {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
            const relative = path.posix.join(prefix, entry.name);
            if (entry.isDirectory()) await collect(path.join(directory, entry.name), relative);
            else if (entry.name.endsWith('.html')) files.push(relative);
        }
    };
    await collect(site);
    const routes = new Map();
    for (const file of files) {
        const target = cleanPath(file);
        routes.set(`/${file}`, target);
        routes.set(target, target);
    }
    const aliases = new Map();
    for (const line of (await fs.readFile(path.join(site, '_redirects'), 'utf8')).split(/\r?\n/)) {
        const [from, to, status] = line.trim().split(/\s+/);
        if (from?.startsWith('/') && to?.startsWith('/') && /^301!?$/.test(status || '')) aliases.set(from, to);
    }
    const headers = await fs.readFile(path.join(site, '_headers'), 'utf8');
    const policy = headers.match(/^\s+Content-Security-Policy:\s*(.+)$/m)?.[1];
    if (!policy) throw new Error('A shared enforcing CSP is required in src/_headers');
    // frame-ancestors is header-only; browsers ignore it in a meta policy.
    const csp = policy.replace(/frame-ancestors[^;]*;\s*/g, '');
    for (const file of files) {
        if (/^google[0-9a-f]+\.html$/.test(file)) continue;
        const full = path.join(site, file);
        const before = await fs.readFile(full, 'utf8');
        const after = prepareHtml(before, { canonicalPath: cleanPath(file), routes, aliases, csp });
        await fs.writeFile(full, after);
    }
    const worker = path.join(site, 'sw.js');
    const pageRoutes = Object.fromEntries([...routes, ...aliases]);
    const workerSource = (await fs.readFile(worker, 'utf8')).replace(
        /^const PAGE_ROUTES = .*;$/m,
        `const PAGE_ROUTES = ${JSON.stringify(pageRoutes)};`
    );
    await fs.writeFile(worker, workerSource);
    console.log(`Prepared canonical navigation, shared CSP, and opt-in analytics for ${files.length} HTML pages.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await prepareSite();
