import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { McClient } from '../src/client.js';

function waitFor(cond, ms, what) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(() => {
      if (cond()) { clearInterval(iv); resolve(); }
      else if (Date.now() - start > ms) { clearInterval(iv); reject(new Error(`timeout waiting for ${what}`)); }
    }, 25);
  });
}

test('SSE: parses data frames, ignores heartbeats, reconnects after drop', async (t) => {
  const events = [];
  const connStates = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    if (req.url !== '/api/status') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ state: 'ready', model: `m${seq++}`, log: '' })}\n\n`);
    res.write(': ping\n\n'); // heartbeat comment -- must be ignored
    // a plugin's named event (no `external` in its envelope) -- not a state message, must be ignored
    res.write(`event: bench\ndata: ${JSON.stringify({ state: 'stopped', model: 'named', log: '', bench: { line: 'x' } })}\n\n`);
    res.write(`data: ${JSON.stringify({ state: 'ready', model: `m${seq++}`, log: 'GEN_PROGRESS:21.5:19.2:100' })}\n\n`);
    setTimeout(() => res.end(), 150); // drop the connection -> client must reconnect
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;

  const client = new McClient(url, {
    onEvent: (e) => events.push(e),
    onConnState: (c) => connStates.push(c),
  });
  client.connect();
  t.after(() => { client.close(); server.close(); });

  await waitFor(() => events.length >= 2, 3000, 'first-connection events');
  assert.equal(events[0].model, 'm0');
  assert.equal(events[1].log, 'GEN_PROGRESS:21.5:19.2:100');
  assert.ok(!events.some((e) => e.model === 'named'), 'a named event is not a state message');
  assert.equal(connStates[0], 'connecting');
  assert.ok(connStates.includes('live'), 'reported live');

  // after the drop, the client reconnects (1s backoff) and receives m2/m3
  await waitFor(() => events.length >= 4, 6000, 'reconnected events');
  assert.equal(events[2].model, 'm2');
  assert.equal(events[3].log, 'GEN_PROGRESS:21.5:19.2:100');
  assert.ok(connStates.includes('reconnecting'), 'reported reconnecting');
});

test('SSE: close() stops reconnecting', async (t) => {
  const events = [];
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ state: 'ready', model: 'x', log: '' })}\n\n`);
    setTimeout(() => res.end(), 50);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;

  const client = new McClient(url, { onEvent: (e) => events.push(e) });
  client.connect();
  t.after(() => { client.close(); server.close(); });
  await waitFor(() => events.length >= 1, 3000, 'first event');
  client.close();
  await new Promise((r) => setTimeout(r, 1500)); // > 1s backoff; no reconnect expected
  assert.equal(events.length, 1, 'no events after close');
});

test('REST: getJson/postJson surface errors cleanly', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, echo: req.method }));
    }
    if (req.url === '/err') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'nope' }));
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = new McClient(url);

  assert.deepEqual(await client.getJson('/ok'), { ok: true, echo: 'GET' });
  const posted = await client.postJson('/ok', { a: 1 });
  assert.equal(posted.echo, 'POST');
  await assert.rejects(() => client.postJson('/err', {}), /nope/);
  await assert.rejects(() => client.getJson('/missing'), /HTTP 404/);
});

// 2026-12-07 (the dashboard's agent chats in Chat): a request with its own headers (the chat owner's cookie), the
// status, body and Set-Cookie of the answer -- never thrown for a non-2xx (the caller reads the code); and a stream
// opened with the same headers (a chat's event stream).
test('request: method, extra headers and the bearer token go out; status, data and set-cookie come back without a throw', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie || null, auth: req.headers.authorization || null, body });
      if (req.url === '/api/oc/first') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'oc_owner=abcdefghijklmnopqrstuvwxyz012345; HttpOnly; SameSite=Strict; Path=/api/oc/; Max-Age=43200' });
        return res.end(JSON.stringify({ opencode: true }));
      }
      if (req.url === '/api/oc/busy') { res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '3' }); return res.end(JSON.stringify({ error: 'try again later' })); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'lldash.snapshot' })}\n\n`);
      setTimeout(() => res.end(), 30);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = new McClient(url, { token: 'pw' });

  const r = await client.request('POST', '/api/oc/first', { text: 'x' }, { headers: { Cookie: 'oc_owner=old' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { opencode: true });
  assert.deepEqual(r.setCookies, ['oc_owner=abcdefghijklmnopqrstuvwxyz012345; HttpOnly; SameSite=Strict; Path=/api/oc/; Max-Age=43200']);
  assert.deepEqual(seen[0], { method: 'POST', url: '/api/oc/first', cookie: 'oc_owner=old', auth: 'Bearer pw', body: '{"text":"x"}' });

  const busy = await client.request('POST', '/api/oc/busy', {});
  assert.equal(busy.status, 429);
  assert.equal(busy.data.error, 'try again later');
  assert.equal(busy.retryAfter, 3);

  const g = await client.request('GET', '/api/oc/x');
  assert.equal(seen[2].method, 'GET');
  assert.equal(seen[2].body, '', 'a GET sends no body');
  assert.equal(g.status, 200);

  const res = await client.openStream('/api/oc/chats/abc/events', { headers: { Cookie: 'oc_owner=new' } });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /lldash\.snapshot/);
  assert.equal(seen[3].cookie, 'oc_owner=new');
  assert.equal(seen[3].auth, 'Bearer pw');
});

test('request: a server that does not answer is an error with network: true (the caller keeps the message unsent)', async () => {
  const client = new McClient('http://127.0.0.1:9');
  await assert.rejects(() => client.request('POST', '/api/oc/first', {}, { timeoutMs: 2000 }), (err) => err.network === true);
});
