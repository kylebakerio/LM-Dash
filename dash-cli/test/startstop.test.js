// src/startstop.js (2026-11-24): `llama-cli start <profile>` / `llama-cli stop`, the non-interactive launch path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findProfile, startProfile, stopServer, waitForServer } from '../src/startstop.js';

const PROFILES = {
  version: 3,
  profiles: {
    'Bonsai-2.5-27B 90k': { config: { modelPath: '/m/bonsai25.gguf', ctx: 90112, ngl: 999, fa: true, cacheK: 'q4_0', cacheV: 'q4_0', jinja: true, devices: [], argString: '-np 1 -fit off' }, savedAt: 2 },
    'Ornith-1.5-9B 249k': { config: { modelPath: '/m/ornith.gguf', ctx: 254976, ngl: 999, devices: [] }, savedAt: 1 },
    'Ornith-1.5-9B old': { config: { modelPath: '/m/ornith.gguf', ctx: 65536, ngl: 999, devices: [] }, savedAt: 0 },
  },
};

function fakeClient({ availability = null, startError = null, startAnswer = { ok: true } } = {}) {
  const calls = [];
  const errors = Array.isArray(startError) ? [...startError] : startError ? [startError] : [];
  return {
    baseUrl: 'http://127.0.0.1:3000', calls,
    async getJson(p) { calls.push(['GET', p]); return { ...PROFILES, availability }; },
    async postJson(p, body) {
      calls.push(['POST', p, body]);
      if (p === '/api/start' && errors.length) throw errors.shift();
      return p === '/api/start' ? startAnswer : { ok: true };
    },
  };
}

test('findProfile: exact, then case-insensitive, then a unique prefix; an ambiguous or unknown name lists the choices', () => {
  const entries = Object.entries(PROFILES.profiles).map(([name, e]) => ({ name, config: e.config }));
  assert.equal(findProfile(entries, 'Bonsai-2.5-27B 90k').name, 'Bonsai-2.5-27B 90k');
  assert.equal(findProfile(entries, 'bonsai-2.5-27b 90K').name, 'Bonsai-2.5-27B 90k');
  assert.equal(findProfile(entries, 'bonsai').name, 'Bonsai-2.5-27B 90k');
  assert.throws(() => findProfile(entries, 'ornith'), /2 profiles match "ornith": Ornith-1\.5-9B 249k, Ornith-1\.5-9B old/);
  assert.throws(() => findProfile(entries, 'qwen'), /no profile "qwen"\. Saved: /);
});

test('startProfile posts the same /api/start body Launch mode would (structured config, no rawCommand)', async () => {
  const c = fakeClient();
  const r = await startProfile(c, 'bonsai', { wait: false });
  assert.equal(r.name, 'Bonsai-2.5-27B 90k');
  const post = c.calls.find((x) => x[0] === 'POST' && x[1] === '/api/start');
  assert.ok(post, 'POSTed /api/start');
  assert.equal(post[2].modelPath, '/m/bonsai25.gguf');
  assert.equal(post[2].ctx, 90112);
  assert.equal(post[2].argString, '-np 1 -fit off');
  assert.equal(post[2].rawCommand, undefined);
  assert.equal(post[2].force, undefined);
  assert.equal(post[2].allowUnavailable, undefined);
});

test('a profile this machine cannot run is refused unless --anyway; --force / --anyway reach the request only', async () => {
  const c = fakeClient({ availability: { 'Bonsai-2.5-27B 90k': { status: 'unavailable', reason: 'no such card' } } });
  await assert.rejects(startProfile(c, 'bonsai', { wait: false }), /cannot run on this machine: no such card \(--anyway to try\)/);
  assert.equal(c.calls.filter((x) => x[1] === '/api/start').length, 0);
  await startProfile(c, 'bonsai', { wait: false, anyway: true, force: true });
  const post = c.calls.find((x) => x[1] === '/api/start');
  assert.equal(post[2].allowUnavailable, true);
  assert.equal(post[2].force, true);
});

test('a running server is reported, not silently replaced', async () => {
  const err = Object.assign(new Error('running'), { status: 400 });
  await assert.rejects(startProfile(fakeClient({ startError: err }), 'bonsai', { wait: false }), /a model server is already running: llama-cli stop first/);
});

test('waitForServer: ready resolves; stopped after starting rejects with the server error', async () => {
  const run = (states, opts) => waitForServer((onEvent) => {
    setImmediate(() => states.forEach((s) => onEvent(s)));
    return () => {};
  }, { timeoutMs: 2000, ...opts });
  assert.equal((await run([{ state: 'starting' }, { state: 'loading' }, { state: 'ready', model: 'bonsai25.gguf' }])).state, 'ready');
  await assert.rejects(run([{ state: 'starting' }, { state: 'stopped', error: 'cudaMalloc failed: out of memory' }]), /stopped before it was ready: cudaMalloc failed: out of memory/);
  await assert.rejects(run([{ state: 'loading' }], { timeoutMs: 50 }), /not ready after/);
});

test('stopServer posts /api/stop', async () => {
  const c = fakeClient();
  await stopServer(c);
  assert.deepEqual(c.calls.at(-1).slice(0, 2), ['POST', '/api/stop']);
});


// a kit-engine profile (the 8 GB kit's PolyStrata / EXL3 models, 2026-12-02): sent as saved -- the server resolves it to
// the kit's lldash-serve -- with only the thinking level the Simple launcher picked on top
test('startProfile: a kit-engine profile goes as saved (no llama form), with its thinking override', async () => {
  const { startProfile } = await import('../src/startstop.js');
  const posts = [];
  const cfg = { engine: 'kit', kitEngine: 'polystrata', modelPath: '/m/Inkling-2-Mini-UD-Q3_K_XL.gguf', ctx: 131072, draft: false, port: 8080, thinking: 'balanced', note: 'llm-launch preset' };
  const client = { getJson: async () => ({ version: 3, profiles: { ink: { config: cfg } } }), postJson: async (p, b) => { posts.push([p, b]); return {}; } };
  await startProfile(client, 'ink', { wait: false, overrides: { thinking: 'max', modelPath: '/etc/passwd' } });
  assert.deepEqual(posts[0][1], { ...cfg, thinking: 'max' }, 'the thinking level only: nothing else is overridden');
});


// 2026-12-07 (the dashboard's lib/buildcompat.js): a build that cannot load the model file is refused in words (409
// MODEL_BUILD_MISMATCH, naming the build and the saved profile that work); --allow-build-mismatch is the explicit "start
// anyway". Every start names the card it runs on (`note`), moved to an idle identical card or not.
const MISMATCH = () => Object.assign(new Error('Not started: bonsai25 does not load in b12973: its experts are packed the Avalon way (GGUF keys avalon.*), so only an Avalon build loads it. Use the build avalon-1xtx (it loaded there last), or start its saved profile "opt · Avalon".'),
  { status: 409, data: { code: 'MODEL_BUILD_MISMATCH', compat: { verdict: 'bad', suggest: { build: 'avalon-1xtx', why: 'it loaded there last' }, profile: 'opt · Avalon' } } });

test('startProfile: a build refusal keeps the server\'s words, says how to start anyway, and carries its code and compat', async () => {
  const c = fakeClient({ startError: MISMATCH() });
  const err = await startProfile(c, 'bonsai', { wait: false }).then(() => null, (e) => e);
  assert.ok(err, 'rejected');
  assert.match(err.message, /^Not started: bonsai25 does not load in b12973: .* Use the build avalon-1xtx \(it loaded there last\), or start its saved profile "opt · Avalon"\. \(--allow-build-mismatch to start anyway\)$/);
  assert.equal(err.code, 'MODEL_BUILD_MISMATCH');
  assert.equal(err.compat.suggest.build, 'avalon-1xtx');
  assert.equal(c.calls.filter((x) => x[1] === '/api/start').length, 1, 'nothing resent by itself');
});

test('startProfile: allowBuildMismatch reaches the request only (one-off, never in the profile)', async () => {
  const c = fakeClient();
  await startProfile(c, 'bonsai', { wait: false, allowBuildMismatch: true });
  const post = c.calls.find((x) => x[1] === '/api/start');
  assert.equal(post[2].allowBuildMismatch, true);
  assert.equal(post[2].force, undefined);
  const plain = fakeClient();
  await startProfile(plain, 'bonsai', { wait: false });
  assert.equal('allowBuildMismatch' in plain.calls.find((x) => x[1] === '/api/start')[2], false);
});

test('startProfile: the start\'s note (the card it runs on, or the idle card it moved to) comes back, and onStarted hears it as soon as the start is accepted', async () => {
  const note = 'RX 7900 XTX #1 (ROCm0) is busy; running on idle RX 7900 XTX #2 (ROCm1)';
  const c = fakeClient({ startAnswer: { status: 'launching', note, cards: 'RX 7900 XTX #2 (ROCm1)', build: 'b12973' } });
  const heard = [];
  let closed = false;
  const subscribe = (onEvent) => { setImmediate(() => { heard.push('state'); onEvent({ state: 'loading' }); onEvent({ state: 'ready' }); }); return () => { closed = true; }; };
  const r = await startProfile(c, 'bonsai', { subscribe, onStarted: (s) => heard.push(s.note) });
  assert.equal(r.note, note);
  assert.equal(r.cards, 'RX 7900 XTX #2 (ROCm1)');
  assert.equal(r.build, 'b12973');
  assert.deepEqual(heard, [note, 'state'], 'onStarted first, before the wait for ready');
  assert.equal(closed, true);
  const old = await startProfile(fakeClient({ startAnswer: { status: 'launching' } }), 'bonsai', { wait: false });
  assert.equal(old.note, null, 'an older server says nothing: no note');
});
