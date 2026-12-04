// OnlinePDFPro Service Worker (__BUILD_ID__)
// The build step replaces __BUILD_ID__ with a content hash of the generated
// site. This invalidates the entire cache whenever a static asset changes.

const CACHE_NAME = 'onlinepdfpro-cache-__BUILD_ID__';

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

const PAGE_ROUTES = /* __PAGE_ROUTES__ */ {};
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
