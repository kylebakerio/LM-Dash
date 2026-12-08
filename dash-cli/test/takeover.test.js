// The take-over's give-back clock in Chat (src/takeover.js, 2026-12-07; the web's ui/takeoverclock). Lab only: the
// records' own presence / keep actions, the web module's helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TakeoverClock, clockHelpers, LIST } from '../src/takeover.js';

const GIVE = new Date(2026, 11, 7, 16, 19).toISOString();
const REC = { lane: 'local-rocm1', state: 'yours', card: 'AMD Radeon RX 7900 XTX #2', giveBackAt: GIVE,
  keep: { post: '/api/lanes/takeover/keep', body: { lane: 'local-rocm1' }, minutes: 30, maxAheadMinutes: 180 }, presence: { post: '/api/lanes/takeover/presence' } };

function fakeClient(answers = {}) {
  const calls = [];
  return {
    calls,
    getJson: async (u) => { calls.push(['GET', u]); return { lanes: [REC, { lane: 'laptop-3060', state: 'running' }] }; },
    postJson: async (u, b) => { calls.push(['POST', u, b]); return answers[u] || { ok: true }; },
  };
}

test('the line: the card by its name, when it goes back, and /keep', async () => {
  const H = await clockHelpers();
  const client = fakeClient();
  const c = new TakeoverClock({ client, helpers: H, now: () => new Date(2026, 11, 7, 15, 49).getTime() });
  await c.refresh();
  assert.deepEqual(client.calls, [['GET', LIST]]);
  assert.equal(c.held().length, 1);
  assert.deepEqual(c.rows(100), ['  RX 7900 XTX #2 goes back to tests at 16:19 · /keep: 30 more min']);
});

test('presence: only after a key in Chat, at most once a minute, to the record\'s own route; the new time is taken', async () => {
  const H = await clockHelpers();
  let now = new Date(2026, 11, 7, 15, 49).getTime();
  const later = new Date(2026, 11, 7, 16, 40).toISOString();
  const client = fakeClient({ '/api/lanes/takeover/presence': { ok: true, lanes: [{ lane: 'local-rocm1', giveBackAt: later }] } });
  const c = new TakeoverClock({ client, helpers: H, now: () => now });
  await c.refresh();
  assert.equal(await c.ping(), false, 'no key pressed yet: no presence');
  assert.equal(await c.interaction(), true);
  assert.deepEqual(client.calls.at(-1), ['POST', '/api/lanes/takeover/presence', {}]);
  assert.match(c.rows(100)[0], /at 16:40/);
  now += 20000;
  assert.equal(await c.interaction(), false, 'not again within the minute');
  now += 60000;
  assert.equal(await c.ping({ shown: false }), false, 'Chat not on screen: no presence');
  now += 4 * 60000;
  assert.equal(await c.ping(), false, 'no key in the last 3 min: no presence');
});

test('/keep: the record\'s keep route; a capped answer says how far it can go; a refusal in its words', async () => {
  const H = await clockHelpers();
  const client = fakeClient({ '/api/lanes/takeover/keep': { ok: true, giveBackAt: new Date(2026, 11, 7, 16, 49).toISOString(), capped: true } });
  const c = new TakeoverClock({ client, helpers: H, now: () => new Date(2026, 11, 7, 15, 49).getTime() });
  await c.refresh();
  const words = await c.keep();
  assert.deepEqual(client.calls.at(-1), ['POST', '/api/lanes/takeover/keep', { lane: 'local-rocm1' }]);
  assert.match(words, /at most 3 h ahead/);
  assert.match(c.rows(120)[0], /at 16:49/);
  const c2 = new TakeoverClock({ client: fakeClient({ '/api/lanes/takeover/keep': { ok: false, reason: 'the lane is back already' } }), helpers: H });
  await c2.refresh();
  assert.equal(await c2.keep(), 'the lane is back already');
  const none = new TakeoverClock({ client: { getJson: async () => ({ lanes: [] }) }, helpers: H });
  await none.refresh();
  assert.equal(await none.keep(), 'no card is held for Chat');
  assert.deepEqual(none.rows(), []);
});

// The web module is an ES module in a folder whose package.json names no type: Node warns on stderr when it loads it,
// and a warning on stderr lands on the TUI's screen (12-07, seen opening Chat with the bench plugin). Loaded quietly.
test('loading the clock\'s helpers prints nothing on stderr', async () => {
  const { spawnSync } = await import('node:child_process');
  const url = new URL('../src/takeover.js', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); const H = await m.clockHelpers(); if (typeof H.heldRecords !== 'function') process.exit(3);`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});
