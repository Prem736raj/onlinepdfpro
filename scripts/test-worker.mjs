#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { smokeWorker } from './smoke-worker.mjs';
import { waitForSiteRelease } from './wait-for-site-release.mjs';

// Load the real ES-module handler without changing the site's CommonJS setup.
const source = await fs.readFile(new URL('../cf-worker/pdf-api-proxy.js', import.meta.url), 'utf8');
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(source + '\n//# sourceURL=worker-handler-test.mjs').toString('base64')}`);
const internal = await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport { readBoundedBytes, readJsonRequest, handleConversion };\n//# sourceURL=worker-internals-test.mjs').toString('base64')}`);
const limiter = { async limit() { return { success: true }; } };

test('frontend readiness requires the exact release after stale or unavailable responses', async () => {
    let calls = 0, waits = 0;
    const urls = [];
    const result = await waitForSiteRelease({ origin: 'https://site.example', release: 'new-release',
        pause: async ms => { assert.equal(ms, 5000); waits++; }, report: () => {}, get: async url => {
            urls.push(url); calls++;
            if (calls === 1) return new Response('Not ready', { status: 404 });
            return Response.json({ release: calls === 2 ? 'old-release' : 'new-release' });
        } });
    assert.equal(result.release, 'new-release');
    assert.equal(waits, 2);
    assert.equal(new Set(urls).size, 3, 'Readiness probes must not reuse stale cache keys');
});

test('frontend readiness fails with useful diagnostics when the wrong release persists', async () => {
    let waits = 0;
    await assert.rejects(waitForSiteRelease({ origin: 'https://site.example', release: 'new-release',
        attempts: 2, pause: async () => { waits++; }, report: () => {},
        get: async () => Response.json({ release: 'old-release' })
    }), /failed after 2 attempts: Observed frontend release: old-release/);
    assert.equal(waits, 1);
});

test('frontend readiness preserves network failure diagnostics', async () => {
    await assert.rejects(waitForSiteRelease({ origin: 'https://site.example', release: 'new-release',
        attempts: 1, report: () => {}, get: async () => {
            throw new TypeError('fetch failed', { cause: Object.assign(new Error('network unreachable'), { code: 'ENETUNREACH' }) });
        }
    }), /fetch failed; ENETUNREACH; network unreachable/);
});
const env = {
    ENVIRONMENT: 'production', RELEASE_ID: 'test-release',
    API_RATE_LIMITER: limiter, AI_CHAT_LIMITER: limiter,
    AI_VISION_LIMITER: limiter, CONVERSION_LIMITER: limiter,
    CONVERSION_SIGNING_SECRET: 'test-only-ticket-signing-secret',
    MODAL_API_TOKEN: 'test-only-modal-token',
    PDF_TO_WORD_URL: 'https://conversion.example/pdf-to-word',
    WORD_TO_PDF_URL: 'https://conversion.example/word-to-pdf'
};
const request = (route, options = {}, bindings = env) => worker.fetch(new Request(`https://worker.example${route}`, {
    ...options, headers: { Origin: 'https://onlinepdfpro.com', 'cf-connecting-ip': '192.0.2.1', ...options.headers }
}), bindings);

test('streamed byte limits stop and cancel on the first oversized chunk', async () => {
    let pulls = 0, cancelled = false;
    const body = new ReadableStream({
        pull(controller) { pulls++; controller.enqueue(new Uint8Array(8)); },
        cancel() { cancelled = true; }
    }, { highWaterMark: 0 });
    await assert.rejects(internal.readBoundedBytes(new Response(body), 12), { name: 'BodyTooLargeError' });
    assert.equal(pulls, 2, 'Do not drain the remaining attacker-controlled stream');
    assert.equal(cancelled, true);
});

test('bounded reads accept the exact limit, reject declared oversize, and count UTF-8 bytes', async () => {
    assert.equal((await internal.readBoundedBytes(new Response('12345678'), 8)).byteLength, 8);
    const rejected = await internal.readJsonRequest(new Request('https://example.test', { method: 'POST', body: '"éé"' }), 5);
    assert.equal(rejected.error, 'Request is too large.');
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 });
    await assert.rejects(internal.readBoundedBytes(new Response(body, { headers: { 'content-length': '100' } }), 8), { name: 'BodyTooLargeError' });
    assert.equal(cancelled, true);
});

test('stalled response bodies respect aborts and deadlines after headers', async () => {
    let cancelled = 0;
    const stalled = () => new Response(new ReadableStream({ cancel() { cancelled++; } }));
    const controller = new AbortController();
    const reading = internal.readBoundedBytes(stalled(), 1024, { signal: controller.signal });
    controller.abort();
    await assert.rejects(reading, { name: 'AbortError' });
    await assert.rejects(internal.readBoundedBytes(stalled(), 1024, { timeoutMs: 5 }), { name: 'AbortError' });
    assert.equal(cancelled, 2);
});

test('conversion deadlines stay active during response-body consumption', async () => {
    const realFetch = globalThis.fetch, realSetTimeout = globalThis.setTimeout;
    const signals = [];
    globalThis.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, ms >= 15000 ? 5 : ms, ...args);
    globalThis.fetch = async (_url, options) => {
        signals.push(options.signal);
        return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(new TextEncoder().encode('%PDF-1.7\n'));
        } }));
    };
    try {
        const result = await internal.handleConversion(new Request('https://example.test', { method: 'POST', body: '%PDF-1.7\n',
            headers: { 'content-type': 'application/pdf' } }), env, '/convert/pdf-to-word', {});
        assert.equal(result.status, 504);
        assert.equal(signals.length, 1);
        assert.ok(signals.every(signal => signal?.aborted));
    } finally { globalThis.fetch = realFetch; globalThis.setTimeout = realSetTimeout; }
});

test('release gate accepts the real handler without calling external services', async () => {
    const originalFetch = globalThis.fetch;
    let upstreamCalls = 0;
    globalThis.fetch = async () => { upstreamCalls++; throw new Error('Unexpected external request'); };
    try {
        await smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
            request: (url, options) => worker.fetch(new Request(url, options), env) });
        assert.equal(upstreamCalls, 0);
    } finally { globalThis.fetch = originalFetch; }
});

test('release gate rejects the stale live-style health response', async () => {
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release', request: async () =>
        Response.json({ status: 'ok', routes: ['/ai/chat', '/ai/vision'] }) }), /release must match/);
});

test('Worker release readiness waits for activation before checking protected routes', async () => {
    let waits = 0, healthCalls = 0;
    const healthUrls = [];
    await smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        pause: async ms => { assert.equal(ms, 5000); waits++; },
        request: (url, options) => {
            if (new URL(url).pathname === '/health') {
                healthUrls.push(String(url));
                return worker.fetch(new Request(url, options), ++healthCalls === 1 ? { ...env, RELEASE_ID: 'previous-release' } : env);
            }
            assert.equal(healthCalls, 2, 'Protected routes must wait for the expected Worker release');
            return worker.fetch(new Request(url, options), env);
        }
    });
    assert.equal(waits, 1);
    assert.equal(new Set(healthUrls).size, 2);
});

test('Worker release readiness fails boundedly if a previous release persists', async () => {
    let waits = 0, healthCalls = 0;
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        releaseAttempts: 2, pause: async () => { waits++; },
        request: (url, options) => {
            assert.equal(new URL(url).pathname, '/health');
            healthCalls++;
            return worker.fetch(new Request(url, options), { ...env, RELEASE_ID: 'previous-release' });
        }
    }), /Worker release must match/);
    assert.equal(waits, 1);
    assert.equal(healthCalls, 2);
});

test('Worker release readiness rejects unhealthy responses immediately', async () => {
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        pause: async () => assert.fail('Unhealthy responses must not be retried'),
        request: async () => Response.json({ status: 'error', release: 'previous-release' })
    }), /Health must report ok/);
});

test('release gate waits for temporary protection readiness and then enforces the complete contract', async () => {
    let calls = 0, waits = 0;
    await smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        pause: async ms => { assert.equal(ms, 10000); waits++; },
        request: (url, options) => {
            const unavailable = new URL(url).pathname === '/ai/chat' && ++calls === 1;
            return worker.fetch(new Request(url, options), unavailable ? { ...env, AI_CHAT_LIMITER: undefined } : env);
        } });
    assert.equal(waits, 1);
});

test('release gate still fails when protection remains unavailable after bounded retries', async () => {
    let waits = 0;
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        protectionAttempts: 2, pause: async () => { waits++; },
        request: (url, options) => worker.fetch(new Request(url, options), { ...env, AI_CHAT_LIMITER: undefined })
    }), /503 !== 403/);
    assert.equal(waits, 1);
});

test('release gate immediately rejects an authentication bypass without retrying', async () => {
    let waits = 0;
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release',
        pause: async () => { waits++; },
        request: (url, options) => new URL(url).pathname === '/ai/chat' ? Response.json({ result: 'unsafe success' }) :
            worker.fetch(new Request(url, options), env)
    }), /200 !== 403/);
    assert.equal(waits, 0);
});

test('release gate refuses local attribution and redirects', async () => {
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'local' }), /explicit production/);
    await assert.rejects(smokeWorker({ baseUrl: 'https://worker.example', release: 'test-release', request: async () =>
        new Response('Old API', { headers: { 'Content-Type': 'text/plain' } }) }), /expected JSON/);
});

for (const [route, binding] of [['/ai/chat', 'AI_CHAT_LIMITER'], ['/ai/vision', 'AI_VISION_LIMITER'], ['/convert/token', 'CONVERSION_LIMITER']]) {
    test(`${route} fails closed when its production rate limiter is missing`, async () => {
        const response = await request(route, { method: 'POST', body: '{}' }, { ...env, [binding]: undefined });
        assert.equal(response.status, 503);
    });
    test(`${route} rejects requests when the distributed quota is exhausted`, async () => {
        const response = await request(route, { method: 'POST', body: '{}' }, {
            ...env, [binding]: { async limit() { return { success: false }; } }
        });
        assert.equal(response.status, 429);
    });
}

test('conversion tickets are signed and bound to route and client IP', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => assert.fail('Ticket issuance must not call external verification');
    try {
        const response = await request('/convert/token', { method: 'POST', headers: {
            'Content-Type': 'application/json'
        }, body: JSON.stringify({ target: '/convert/pdf-to-word' }) });
        assert.equal(response.status, 200);
        const { token, target } = await response.json();
        assert.equal(target, '/convert/pdf-to-word');
        for (const [route, headers] of [
            ['/convert/word-to-pdf', {}],
            ['/convert/pdf-to-word', { 'cf-connecting-ip': '192.0.2.2' }]
        ]) {
            const rejected = await request(route, { method: 'POST', headers: { 'X-Conversion-Token': token, ...headers } });
            assert.equal(rejected.status, 403);
        }
        const accepted = await request('/convert/pdf-to-word', { method: 'POST', headers: {
            'X-Conversion-Token': token, 'Content-Type': 'application/pdf'
        }, body: 'invalid PDF bytes' });
        assert.equal(accepted.status, 415, 'Authorization cannot bypass document-format validation');
    } finally { globalThis.fetch = originalFetch; }
});

for (const route of ['/ai/chat', '/ai/vision', '/convert/token', '/convert/pdf-to-word', '/convert/word-to-pdf']) {
    test(route + ' rejects absent and untrusted origins', async () => {
        for (const Origin of ['', 'https://attacker.example']) {
            const result = await request(route, { method: 'POST', headers: { Origin, 'Content-Type': 'application/json' },
                body: JSON.stringify({ target: '/convert/pdf-to-word' }) });
            assert.equal(result.status, 403);
        }
    });
}

test('a disconnected conversion tunnel reports an outage instead of blaming the document', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('error code: 1033', { status: 530 });
    try {
        const result = await internal.handleConversion(new Request('https://example.test', {
            method: 'POST', body: '%PDF-1.7\n', headers: { 'content-type': 'application/pdf' }
        }), env, '/convert/pdf-to-word', {});
        assert.equal(result.status, 503);
        assert.match((await result.json()).error, /offline or unreachable/);
        assert.equal(result.headers.get('retry-after'), '5');
    } finally { globalThis.fetch = originalFetch; }
});

test('conversion fails over across comma-separated upstream URLs on 503', async () => {
    const originalFetch = globalThis.fetch;
    const called = [];
    globalThis.fetch = async url => {
        called.push(String(url));
        if (called.length === 1) return new Response('busy', { status: 503 });
        return new Response('%PDF-1.7\nok', { status: 200, headers: { 'content-type': 'application/pdf' } });
    };
    try {
        // Minimal valid OLE header passes isOleBytes for /convert/word-to-pdf
        const ole = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0x00]);
        const result = await internal.handleConversion(
            new Request('https://example.test', { method: 'POST', body: ole, headers: { 'content-type': 'application/msword' } }),
            { ...env, WORD_TO_PDF_URL: 'https://space-1.hf.space/convert/word-to-pdf,https://space-2.hf.space/convert/word-to-pdf' },
            '/convert/word-to-pdf',
            {}
        );
        assert.equal(result.status, 200);
        assert.equal(called.length, 2);
        assert.notEqual(called[0], called[1]);
    } finally { globalThis.fetch = originalFetch; }
});

for (const [status, message] of [[413, /size limit/], [415, /not supported/],
    [422, /could not be read/], [429, /Too many/], [503, /busy or starting/], [504, /timed out/]]) {
    test(`conversion preserves actionable upstream ${status} without exposing its body`, async () => {
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response('Traceback: /tmp/private-document secret-token', {
            status, headers: { 'retry-after': '7' }
        });
        try {
            const result = await internal.handleConversion(new Request('https://example.test', {
                method: 'POST', body: '%PDF-1.7\n', headers: { 'content-type': 'application/pdf' }
            }), env, '/convert/pdf-to-word', {});
            assert.equal(result.status, status);
            const body = await result.text();
            assert.match(body, message);
            assert.doesNotMatch(body, /Traceback|private-document|secret-token/);
            if (status === 429 || status === 503) assert.equal(result.headers.get('retry-after'), '7');
        } finally { globalThis.fetch = originalFetch; }
    });
}

test('conversion reports an aborted upstream as a timeout', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new DOMException('internal abort detail', 'AbortError'); };
    try {
        const result = await internal.handleConversion(new Request('https://example.test', {
            method: 'POST', body: '%PDF-1.7\n', headers: { 'content-type': 'application/pdf' }
        }), env, '/convert/pdf-to-word', {});
        assert.equal(result.status, 504);
        assert.match((await result.json()).error, /timed out/);
    } finally { globalThis.fetch = originalFetch; }
});
