// OnlinePDFPro Service Worker (12995c0ea64954b9)
// The build step replaces 12995c0ea64954b9 with a content hash of the generated
// site. This invalidates the entire cache whenever a static asset changes.

const CACHE_NAME = 'onlinepdfpro-cache-12995c0ea64954b9';

const STATIC_ASSETS = [
    // Core pages
    '/',
    '/404',
    '/about',
    '/contact',
    '/disclaimer',
    '/dmca',
    '/history',
    '/privacy',
    '/terms',
    '/tools',

    // CSS
    'css/style.css',
    'css/mobile-fix-v2.css',
    'css/tools-v2.css',
    'css/analytics.css',

    // JS core
    'counter.js',
    'js/app.js',
    'js/analytics.js',
    'release.json',
    'tool-registry.json',

    // Images & manifest
    'apple-touch-icon.png',
    'favicon-16x16.png',
    'favicon-32x32.png',
    'icon-192.png',
    'icon-512.png',
    'logo.png',
    'logo.svg',
    'og-image.jpg',
    'site.webmanifest'
];

const PAGE_ROUTES = {"/404.html":"/404","/404":"/404","/about.html":"/about","/about":"/about","/compare-pdf.html":"/compare-pdf","/compare-pdf":"/compare-pdf","/contact.html":"/contact","/contact":"/contact","/disclaimer.html":"/disclaimer","/disclaimer":"/disclaimer","/dmca.html":"/dmca","/dmca":"/dmca","/flatten-pdf.html":"/flatten-pdf","/flatten-pdf":"/flatten-pdf","/google6ec5c9097526273f.html":"/google6ec5c9097526273f","/google6ec5c9097526273f":"/google6ec5c9097526273f","/history.html":"/history","/history":"/history","/index.html":"/","/":"/","/invoice-generator.html":"/invoice-generator","/invoice-generator":"/invoice-generator","/pdf-bookmark.html":"/pdf-bookmark","/pdf-bookmark":"/pdf-bookmark","/pdf-highlighter-extractor.html":"/pdf-highlighter-extractor","/pdf-highlighter-extractor":"/pdf-highlighter-extractor","/pdf-page-reorder.html":"/pdf-page-reorder","/pdf-page-reorder":"/pdf-page-reorder","/pdf-presentation-mode.html":"/pdf-presentation-mode","/pdf-presentation-mode":"/pdf-presentation-mode","/pdf-reader.html":"/pdf-reader","/pdf-reader":"/pdf-reader","/pdf-to-jpg.html":"/pdf-to-jpg","/pdf-to-jpg":"/pdf-to-jpg","/pdf-to-text-extractor.html":"/pdf-to-text-extractor","/pdf-to-text-extractor":"/pdf-to-text-extractor","/presentation-maker.html":"/presentation-maker","/presentation-maker":"/presentation-maker","/privacy.html":"/privacy","/privacy":"/privacy","/remove-background.html":"/remove-background","/remove-background":"/remove-background","/resume-cv-builder.html":"/resume-cv-builder","/resume-cv-builder":"/resume-cv-builder","/speech-to-text.html":"/speech-to-text","/speech-to-text":"/speech-to-text","/terms.html":"/terms","/terms":"/terms","/text-to-speech.html":"/text-to-speech","/text-to-speech":"/text-to-speech","/tools/add-page-numbers-to-pdf.html":"/tools/add-page-numbers-to-pdf","/tools/add-page-numbers-to-pdf":"/tools/add-page-numbers-to-pdf","/tools/chat-with-pdf.html":"/tools/chat-with-pdf","/tools/chat-with-pdf":"/tools/chat-with-pdf","/tools/compress-pdf.html":"/tools/compress-pdf","/tools/compress-pdf":"/tools/compress-pdf","/tools/crop-pdf.html":"/tools/crop-pdf","/tools/crop-pdf":"/tools/crop-pdf","/tools/delete-pdf-pages.html":"/tools/delete-pdf-pages","/tools/delete-pdf-pages":"/tools/delete-pdf-pages","/tools/heic-to-jpg.html":"/tools/heic-to-jpg","/tools/heic-to-jpg":"/tools/heic-to-jpg","/tools/html-to-pdf.html":"/tools/html-to-pdf","/tools/html-to-pdf":"/tools/html-to-pdf","/tools/image-compressor.html":"/tools/image-compressor","/tools/image-compressor":"/tools/image-compressor","/tools/image-crop.html":"/tools/image-crop","/tools/image-crop":"/tools/image-crop","/tools/image-format-converter.html":"/tools/image-format-converter","/tools/image-format-converter":"/tools/image-format-converter","/tools/image-resize.html":"/tools/image-resize","/tools/image-resize":"/tools/image-resize","/tools/image-to-text.html":"/tools/image-to-text","/tools/image-to-text":"/tools/image-to-text","/tools/jpg-to-pdf.html":"/tools/jpg-to-pdf","/tools/jpg-to-pdf":"/tools/jpg-to-pdf","/tools/merge-pdf.html":"/tools/merge-pdf","/tools/merge-pdf":"/tools/merge-pdf","/tools/passport-photo-maker.html":"/tools/passport-photo-maker","/tools/passport-photo-maker":"/tools/passport-photo-maker","/tools/password-protect-pdf.html":"/tools/password-protect-pdf","/tools/password-protect-pdf":"/tools/password-protect-pdf","/tools/pdf-editor.html":"/tools/pdf-editor","/tools/pdf-editor":"/tools/pdf-editor","/tools/pdf-summarizer.html":"/tools/pdf-summarizer","/tools/pdf-summarizer":"/tools/pdf-summarizer","/tools/pdf-to-flashcards.html":"/tools/pdf-to-flashcards","/tools/pdf-to-flashcards":"/tools/pdf-to-flashcards","/tools/pdf-to-word.html":"/tools/pdf-to-word","/tools/pdf-to-word":"/tools/pdf-to-word","/tools/pdf-unlock.html":"/tools/pdf-unlock","/tools/pdf-unlock":"/tools/pdf-unlock","/tools/pdf-watermark.html":"/tools/pdf-watermark","/tools/pdf-watermark":"/tools/pdf-watermark","/tools/qr-code-generator.html":"/tools/qr-code-generator","/tools/qr-code-generator":"/tools/qr-code-generator","/tools/redact-pdf.html":"/tools/redact-pdf","/tools/redact-pdf":"/tools/redact-pdf","/tools/rotate-pdf.html":"/tools/rotate-pdf","/tools/rotate-pdf":"/tools/rotate-pdf","/tools/sign-pdf.html":"/tools/sign-pdf","/tools/sign-pdf":"/tools/sign-pdf","/tools/split-pdf.html":"/tools/split-pdf","/tools/split-pdf":"/tools/split-pdf","/tools/webp-to-jpg.html":"/tools/webp-to-jpg","/tools/webp-to-jpg":"/tools/webp-to-jpg","/tools/word-to-pdf.html":"/tools/word-to-pdf","/tools/word-to-pdf":"/tools/word-to-pdf","/tools.html":"/tools","/tools":"/tools","/about/":"/about","/about-us":"/about","/about-us.html":"/about","/tools/add-page-numbers":"/tools/add-page-numbers-to-pdf","/tools/add-page-numbers.html":"/tools/add-page-numbers-to-pdf","/tools/csv-to-xlsx":"/tools","/tools/csv-to-xlsx.html":"/tools","/tools/delete-pages":"/tools/delete-pdf-pages","/tools/delete-pages.html":"/tools/delete-pdf-pages","/tools/image-compress":"/tools/image-compressor","/tools/image-compress.html":"/tools/image-compressor","/tools/ocr":"/tools/image-to-text","/tools/ocr.html":"/tools/image-to-text","/tools/qr-generator":"/tools/qr-code-generator","/tools/qr-generator.html":"/tools/qr-code-generator","/tools/xlsx-to-csv":"/tools","/tools/xlsx-to-csv.html":"/tools","/text-to-audio":"/text-to-speech","/text-to-audio.html":"/text-to-speech","/support":"/about","/support.html":"/about","/support/":"/about","/help":"/about","/help.html":"/about","/help/":"/about","/changelog":"/about","/changelog.html":"/about","/changelog/":"/about","/pdf-scratchpad":"/tools","/pdf-scratchpad.html":"/tools","/tools/pdf-page-counter":"/tools","/tools/pdf-page-counter.html":"/tools"};
function pageCacheKey(url) {
    const pathname = PAGE_ROUTES[url.pathname] || url.pathname;
    return new Request(new URL(pathname, self.location.origin).href);
}

const STATIC_ASSET_PATHS = new Set(
    STATIC_ASSETS.map((asset) => {
        const pathname = new URL(asset, self.location.origin).pathname;
        return PAGE_ROUTES[pathname] || pathname;
    })
);
const STATIC_ASSET_PREFIXES = ['/assets/', '/css/', '/fonts/', '/icons/', '/js/vendor/'];
const STATIC_ASSET_EXTENSIONS = /\.(?:avif|bmp|gif|gz|ico|jpe?g|json|otf|png|svg|ttf|wasm|webmanifest|webp|woff2?)$/i;

function isKnownStaticAsset(url) {
    if (url.origin !== self.location.origin) {
        return false;
    }
    if (STATIC_ASSET_PATHS.has(url.pathname)) return true;
    return STATIC_ASSET_EXTENSIONS.test(url.pathname) &&
        STATIC_ASSET_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

function cacheSuccessfulResponse(cacheKey, response) {
    if (response.status !== 200) return Promise.resolve();
    const clone = response.clone();
    return caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
            Promise.allSettled(
                Array.from(STATIC_ASSET_PATHS).map((asset) =>
                    cache.add(asset).catch((err) => {
                        console.warn('[SW] Failed to cache:', asset, err);
                    })
                )
            )
        )
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) =>
            Promise.all(
                cacheNames.map((cacheName) => {
                    if (cacheName.startsWith('onlinepdfpro-cache-') && cacheName !== CACHE_NAME) {
                        return caches.delete(cacheName);
                    }
                })
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // Only manage our own origin. Re-fetching third-party styles/fonts here
    // subjects them to the worker's connect-src policy, even when the page's
    // style-src/font-src allows them. Leave them to the browser so normal
    // navigation loads the same resources as a hard refresh.
    if (!/^https?:$/.test(url.protocol) || url.origin !== self.location.origin) return;

    // Ignore non-GET requests
    if (request.method !== 'GET') return;

    const cacheKey = request;

    // --- Strategy 1: Network-first for HTML pages ---
    if (url.origin === self.location.origin && (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html'))) {
        const htmlKey = pageCacheKey(url);
        event.respondWith(
            fetch(request)
                .then((response) => {
                    event.waitUntil(cacheSuccessfulResponse(htmlKey, response));
                    return response;
                })
                .catch(async () => (await caches.match(htmlKey, { ignoreSearch: true })) || (await caches.match('/404', { ignoreSearch: true })) || Response.error())
        );
        return;
    }

    // --- Strategy 2: Network-first for same-origin JavaScript ---
    if (url.origin === self.location.origin && url.pathname.endsWith('.js')) {
        event.respondWith(
            fetch(request)
                .then((response) => {
                    event.waitUntil(cacheSuccessfulResponse(cacheKey, response));
                    return response;
                })
                .catch(() => caches.match(cacheKey, { ignoreSearch: true }))
        );
        return;
    }

    // --- Strategy 3: Network-first for same-origin CSS ---
    if (url.origin === self.location.origin && url.pathname.endsWith('.css')) {
        event.respondWith(
            fetch(request, { cache: 'no-cache' })
                .then((response) => {
                    event.waitUntil(cacheSuccessfulResponse(cacheKey, response));
                    return response;
                })
                .catch(() => caches.match(cacheKey, { ignoreSearch: true }))
        );
        return;
    }

    // --- Strategy 4: Cache-first for known same-origin static assets ---
    // Never turn arbitrary same-origin GET responses (API payloads, user
    // documents, error pages, or future dynamic routes) into long-lived cache
    // entries. Only the known static asset set and static asset directories
    // use the cache-first strategy below.
    if (!isKnownStaticAsset(url)) {
        event.respondWith(fetch(request));
        return;
    }

    event.respondWith(
        caches.match(cacheKey, { ignoreSearch: true }).then((cached) => {
            return cached || fetch(request).then((response) => {
                event.waitUntil(cacheSuccessfulResponse(request, response));
                return response;
            });
        })
    );
});
