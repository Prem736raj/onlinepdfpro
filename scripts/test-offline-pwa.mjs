#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siteDir = path.join(root, '_site');
const read = (rel) => fs.readFileSync(path.join(siteDir, rel), 'utf8');

const htmlFiles = fs.readdirSync(siteDir, { recursive: true })
    .filter((f) => f.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(f));

test('skip-link is completely removed from all generated HTML and CSS', () => {
    for (const file of htmlFiles) {
        const html = read(file);
        assert.equal(html.includes('Skip to main content'), false, `Found skip-link text in ${file}`);
        assert.equal(html.includes('class="skip-link"'), false, `Found .skip-link class in ${file}`);
    }
    const css = read('css/style.css');
    assert.equal(css.includes('.skip-link'), false, 'Found .skip-link in css/style.css');
});

test('install app and offline app UI, desktop packaging, and server download routes are completely removed', () => {
    const appJs = read('js/app.js');
    for (const forbidden of [
        'PwaInstallManager',
        'OfflineIndicator',
        'pwaHeaderInstallBtn',
        'pwaNavInstall',
        'pwaOfflineModal',
        'pwaInstallBanner',
        'offlineStatusPill',
        'offlineCloudNotice',
        'Install App',
        'downloadDesktopApp',
        '/download/desktop-app',
        'triggerPwaInstall',
    ]) {
        assert.equal(appJs.includes(forbidden), false, `Found removed install/offline symbol "${forbidden}" in js/app.js`);
    }

    const editorJs = read('js/pdf-editor/editor.js');
    assert.equal(editorJs.includes('PwaInstallManager'), false, 'editor.js should not reference PwaInstallManager');

    const styleCss = read('css/style.css');
    assert.equal(styleCss.includes('.pwa-install-link'), false, 'style.css should not contain .pwa-install-link');

    const mobileCss = read('css/mobile-fix-v2.css');
    assert.equal(mobileCss.includes('.pwa-header-btn'), false, 'mobile-fix-v2.css should not contain .pwa-header-btn');
    assert.equal(mobileCss.includes('.pwa-install-link'), false, 'mobile-fix-v2.css should not contain .pwa-install-link');

    const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    assert.equal(serverJs.includes('/download/desktop-app'), false, 'server.js should not expose /download/desktop-app');
    assert.equal(serverJs.includes('/api/desktop-app-info'), false, 'server.js should not expose /api/desktop-app-info');
    assert.equal(serverJs.includes('build-desktop-bundle.py'), false, 'server.js should not invoke build-desktop-bundle.py');

    const sw = read('sw.js');
    assert.equal(sw.includes('OFFLINE_CORE_ASSETS'), false, 'sw.js should not precache heavy offline-app packs');
    assert.equal(sw.includes('CACHE_ALL_OFFLINE'), false, 'sw.js should not expose CACHE_ALL_OFFLINE');
    assert.equal(sw.includes('GET_OFFLINE_STATUS'), false, 'sw.js should not expose GET_OFFLINE_STATUS');
    assert.equal(sw.includes('__BUILD_ID__'), false, 'SW still contains unreplaced __BUILD_ID__');

    assert.equal(fs.existsSync(path.join(root, 'desktop')), false, 'desktop/ directory should be removed');
    assert.equal(fs.existsSync(path.join(root, 'scripts', 'build-desktop-bundle.py')), false, 'build-desktop-bundle.py should be removed');
    assert.equal(fs.existsSync(path.join(root, '.github', 'workflows', 'build-desktop.yml')), false, 'build-desktop.yml should be removed');
});

test('merged footer combines Support and Legal into one 5-item Info & Legal column', () => {
    const home = read('index.html');
    assert.ok(home.includes('Info &amp; Legal'), 'Footer missing Info & Legal column');
    assert.ok(home.includes('Terms &amp; Privacy'), 'Footer missing Terms & Privacy link');
    assert.ok(home.includes('Disclaimer &amp; DMCA'), 'Footer missing Disclaimer & DMCA link');
    assert.ok(home.includes('id="footerCookiePreferences"'), 'Footer missing Cookie Preferences button');
    assert.equal(home.includes('>Support<'), false, 'Separate Support column should be merged into Info & Legal');
});

test('dead code is removed from shared app.js and mobile CSS', () => {
    const appJs = read('js/app.js');
    assert.equal(appJs.includes('const LanguageSelector'), false);
    assert.equal(appJs.includes('const FeedbackHandler'), false);
    assert.equal(appJs.includes('function smartEmail'), false);

    const mobileCss = read('css/mobile-fix-v2.css');
    assert.equal(mobileCss.includes('.hp-reviews-container'), false);
    assert.equal(mobileCss.includes('.why-story-section'), false);
    assert.equal(mobileCss.includes('.goog-te-banner-frame'), false);
    assert.equal(mobileCss.includes('.hp-trust-row'), false);
});
