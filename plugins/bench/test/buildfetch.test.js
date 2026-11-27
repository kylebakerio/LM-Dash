// public/build-static.js getText (2026-11-19): a dropped connection is retried. The source (public/server.js, or the
// private copy publish-static.js spawns) resets a pooled keep-alive socket now and then as the build reuses it; undici
// then throws TypeError 'fetch failed' (cause ECONNRESET), and before this fix the whole build failed: 212 of 1158 cron
// publishes in logs/public-publish.log. Only a dropped connection is retried -- an HTTP error or a timeout is not.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { getText } = require('../public/build-static.js');

/** A loopback server that destroys the first `drops` connections' requests, then answers 200 'ok' (or `status`). */
function server({ drops = 0, status = 200 } = {}) {
    let seen = 0;
    const s = http.createServer((req, res) => {
        seen++;
        if (seen <= drops) { req.socket.destroy(); return; }
        res.writeHead(status, { 'content-type': 'text/plain' });
        res.end(status === 200 ? 'ok' : 'nope');
    });
    return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve({ s, url: `http://127.0.0.1:${s.address().port}/x`, seen: () => seen })));
}

test('getText: a connection dropped mid-request is retried, and the build reads the answer', async () => {
    const { s, url, seen } = await server({ drops: 2 });
    try {
        assert.equal(await getText(url), 'ok');
        assert.equal(seen(), 3);
    } finally { s.close(); }
});

test('getText: it gives up after its tries; an HTTP error is not retried', async () => {
    const a = await server({ drops: 10 });
    try { await assert.rejects(getText(a.url), /fetch failed/); assert.equal(a.seen(), 3); } finally { a.s.close(); }
    const b = await server({ status: 503 });
    try { await assert.rejects(getText(b.url), /HTTP 503/); assert.equal(b.seen(), 1); } finally { b.s.close(); }
});
