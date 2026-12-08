import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from 'ink-testing-library';
import App from '../src/app.js';
import { createAppStore } from '../src/state.js';

// The TUI's Launch tab in its two forms (2026-12-02): Simple (src/modes/simplelaunch.js) and Advanced (the Launch screens
// as they were). a switches either way and the choice goes to onLaunchMode (cli.js keeps it in ~/.llama-cli/config.json);
// an App given no launchMode is Advanced, as before. A fake dashboard; nothing real starts.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ENTER = '\r';
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const NOW = Date.now();

const P = (modelPath, ctx, extra = {}) => ({ modelPath, build: 'prism', ctx, ngl: 999, port: 8097, devices: [], fa: true, cacheK: 'q4_0', cacheV: 'q4_0', jinja: true, note: 'llm-launch preset', ...extra });
const PROFILES = {
  'bonsai2.5-27b-97k': { config: P('/m/Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', 97280), savedAt: NOW - 5e8, lastLoadedAt: null },
  'bonsai2.5-27b-mtp-50k': { config: P('/m/Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf', 50176, { specType: 'draft-mtp', specDraftNMax: 3 }), savedAt: NOW - 5e8, lastLoadedAt: null },
  'my qwen': { config: { ...P('/m/Qwen3.8-27B-UD-IQ1_S.gguf', 32768), note: '' }, savedAt: NOW - 1e8, lastLoadedAt: null },
};
const CATALOG = {
  defaultMode: null,
  models: [{ key: 'bonsai2.5-27b', label: 'Ternary-Bonsai-2.5-27B-PTQ1_0', source: 'kit', defaultProfile: 'bonsai2.5-27b-97k', thinking: null, lastUsed: null,
    variants: [
      { profile: 'bonsai2.5-27b-97k', ctx: 97280, label: '97,280 tokens · MTP off · KV q4_0', short: '97,280 tokens · MTP off', kv: 'q4_0', build: 'prism', isDefault: true, runnable: true, tested: true },
      { profile: 'bonsai2.5-27b-mtp-50k', ctx: 50176, label: '50,176 tokens · MTP on · KV q4_0', short: '50,176 tokens · MTP on', kv: 'q4_0', isDefault: false, runnable: true, tested: true },
    ] }],
  saved: [
    { name: 'my qwen', engine: 'llama', model: 'Qwen3.8-27B-UD-IQ1_S', ctx: 32768, lastLoadedAt: null, runnable: true, tag: null },
    { name: 'bonsai2.5-27b-97k', engine: 'llama', model: 'Ternary-Bonsai-2.5-27B-PTQ1_0', ctx: 97280, lastLoadedAt: null, runnable: true, tag: 'kit' },
  ],
  agent: { source: 'kit', fixed: true, setup: 'task driver 0.4.4-cb2 (B2)', prompt: true, sidebar: true, modeDefault: 'autonomous', problems: [], modes: [
    { id: 'autonomous', label: 'as autonomously as possible', untested: false, note: 'good for long or overnight sessions' },
    { id: 'plan-first', label: 'plan first', untested: true, note: 'it asks its questions up front, then works on its own' },
    { id: 'interactive', label: 'interactive', untested: true, note: 'it asks its questions up front and as they come up' }] },
};

function fakeDashboard({ catalog = CATALOG, profiles = PROFILES, start = [] } = {}) {
  const posts = [];
  const startQueue = [...start];
  return {
    baseUrl: 'http://fake', posts,
    of: (p) => posts.filter(([x]) => x === p).map(([, b]) => b),
    getJson: async (p) => {
      if (p === '/api/launch/simple') return catalog;
      if (p === '/api/profiles') return { version: 3, profiles };
      if (p === '/api/models') return [];
      if (p === '/api/builds') return { builds: [{ id: 'prism', label: 'PrismML', path: '/x/llama-server' }] };
      if (p === '/api/strata/configs') return { configs: [] };
      if (p.startsWith('/api/devices')) return { devices: [], cards: [], workers: [] };
      return {};
    },
    postJson: async (p, body) => {
      posts.push([p, body]);
      if (p === '/api/start') {
        const next = startQueue.shift();
        if (next instanceof Error) throw next;
        return next || { status: 'launching' };
      }
      return p === '/api/preview-command' ? { command: '/x/llama-server', devices: [], warnings: [] } : {};
    },
    deleteJson: async () => ({ ok: true }),
    connect() {}, close() {},
  };
}

function stopped() {
  const s = createAppStore();
  s.onConnState('live');
  s.onSSEEvent({ state: 'stopped', model: '', log: '', launchConfig: null });
  return s;
}

// The picker fold: ↓ past the saved configs to its header, → opens it (never Enter on a saved config: that starts it).
async function openPicker(view) {
  for (let i = 0; i < 12 && !/▸ \[\+\] Pick a model/.test(view.lastFrame()); i++) { view.stdin.write(DOWN); await sleep(25); }
  assert.match(view.lastFrame(), /▸ \[\+\] Pick a model/);
  view.stdin.write(RIGHT); await sleep(40);
  assert.match(view.lastFrame(), /\[-\] Pick a model/);
}

async function mount(t, props) {
  const view = render(React.createElement(App, { serverUrl: 'http://localhost:3000', ...props }));
  t.after(view.unmount);
  await sleep(80);   // Ink wires its input after the first render
  return view;
}

test('App with launchMode simple: the Launch tab is the Simple screen; a goes to Advanced and back, and each choice is kept', async (t) => {
  const kept = [];
  const client = fakeDashboard();
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple', onLaunchMode: (m) => kept.push(m) });
  view.stdin.write('2');
  await sleep(150);
  let out = view.lastFrame();
  assert.match(out, /Simple launch/);
  assert.match(out, /Saved configs \(2\)/);
  assert.match(out, /\[\+\] Pick a model \(context, thinking, agent\)/, 'the picker: folded');
  assert.match(out, /Advanced: the full launch screens \(a\)/);
  view.stdin.write('a');
  await sleep(400);
  out = view.lastFrame();
  assert.doesNotMatch(out, /Simple launch/);
  assert.match(out, /a: simple/, 'Advanced\'s profile list shows the way back');
  assert.deepEqual(kept, ['advanced']);
  view.stdin.write('a');
  await sleep(150);
  assert.match(view.lastFrame(), /Simple launch/);
  assert.deepEqual(kept, ['advanced', 'simple']);
});

test('an App given no launchMode is Advanced (the Launch screens as before)', async (t) => {
  const view = await mount(t, { client: fakeDashboard(), appStore: stopped() });
  view.stdin.write('2');
  await sleep(300);
  assert.doesNotMatch(view.lastFrame(), /Simple launch/);
});

test('Simple: → on Context picks the MTP setup, → on Agent picks plan first; Enter starts that profile through /api/start', async (t) => {
  const client = fakeDashboard();
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  await openPicker(view);
  view.stdin.write(DOWN); await sleep(30);
  view.stdin.write(DOWN); await sleep(30);
  view.stdin.write(RIGHT); await sleep(30);
  assert.match(view.lastFrame(), /Context +‹ 50,176 tokens · MTP on ›/);
  view.stdin.write(DOWN); await sleep(30);
  view.stdin.write(RIGHT); await sleep(30);
  assert.match(view.lastFrame(), /Agent +‹ plan first \(untested\) ›/);
  view.stdin.write(ENTER);
  await sleep(300);
  const starts = client.of('/api/start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].modelPath, '/m/Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf');
  assert.equal(starts[0].ctx, 50176, 'the profile\'s own context: never changed');
});

test('Simple: a saved config starts as saved with one Enter', async (t) => {
  const client = fakeDashboard();
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  // the saved configs come first: the first one has the focus
  assert.match(view.lastFrame(), /▸ my qwen/);
  view.stdin.write(ENTER);
  await sleep(300);
  const starts = client.of('/api/start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].modelPath, '/m/Qwen3.8-27B-UD-IQ1_S.gguf');
});

test('Simple: a ready model shows its URL; o hands opencode to cli.js (after the TUI closes) with the agent\'s choices', async (t) => {
  const client = fakeDashboard();
  const appStore = stopped();
  const postExit = { current: null };
  const view = await mount(t, { client, appStore, launchMode: 'simple', postExit });
  view.stdin.write('2');
  await sleep(150);
  appStore.onSSEEvent({ state: 'loading', model: 'Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', log: '', launchConfig: { port: 8080 } });
  await sleep(50);
  assert.match(view.lastFrame(), /loading the model/);
  appStore.onSSEEvent({ state: 'ready', model: 'Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', log: '', launchCommand: '/x/llama-server --port 8080', launchConfig: { port: 8080 } });
  await sleep(100);
  assert.match(view.lastFrame(), /ready +Ternary-Bonsai-2\.5-27B-PTQ1_0\.gguf +http:\/\/127\.0\.0\.1:8080\/v1/);
  view.stdin.write('o');
  await sleep(50);
  assert.deepEqual(postExit.current, { action: 'opencode', opts: { mode: 'autonomous', sidebar: true } });
});

test('Simple: a launch that fails says why', async (t) => {
  const client = fakeDashboard();
  const appStore = stopped();
  const view = await mount(t, { client, appStore, launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  view.stdin.write(ENTER);   // the first saved config
  await sleep(200);
  appStore.onSSEEvent({ state: 'loading', model: 'x.gguf', log: '' });
  appStore.onSSEEvent({ state: 'loading', model: 'x.gguf', error: 'cudaMalloc failed: out of memory', log: '' });
  appStore.onSSEEvent({ state: 'stopped', model: '', log: '' });
  await sleep(100);
  assert.match(view.lastFrame(), /did not start: cudaMalloc failed: out of memory/);
});


// Her main model (2026-12-02): Inkling 2 Mini on PolyStrata, a kit-engine profile; its thinking level is the kit's and goes
// with the start (the server's lldash-serve writes it into PolyStrata's run config).
test('Simple: Inkling on PolyStrata -- the kit\'s thinking levels with their numbers; the picked one goes with the start, the profile as saved', async (t) => {
  const ink = { engine: 'kit', kitEngine: 'polystrata', modelPath: '/m/Inkling-2-Mini-UD-Q3_K_XL.gguf', ctx: 131072, draft: false, port: 8080, kv: 'q8_0', thinking: 'balanced', note: 'llm-launch preset', kitDefault: true };
  const catalog = { ...CATALOG, models: [{ key: 'ink', label: 'Inkling-2-Mini-UD-Q3_K_XL', source: 'kit', engine: 'kit', kitEngine: 'polystrata', defaultProfile: 'ink-131k', lastUsed: 5,
    thinking: { levels: ['low', 'balanced', 'medium', 'high', 'max'], default: 'balanced', start: true, labels: { low: 'low 0.2', balanced: 'balanced 0.4 (default, as tested)', medium: 'medium 0.7', high: 'high 0.9 (the model\'s own default)', max: 'max 0.99 (slowest, most tokens)' } },
    variants: [{ profile: 'ink-131k', ctx: 131072, label: '131,072 tokens · drafting off · KV q8_0', short: '131,072 tokens', kv: 'q8_0', isDefault: true, runnable: true, engine: 'kit' }] }, ...CATALOG.models] };
  const client = fakeDashboard({ catalog, profiles: { ...PROFILES, 'ink-131k': { config: ink, savedAt: 1, lastLoadedAt: 5 } } });
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  await openPicker(view);
  let out = view.lastFrame();
  assert.match(out, /Model +‹ Inkling-2-Mini-UD-Q3_K_XL ›   tested on 8 GB \(the kit\), PolyStrata/);
  assert.match(out, /Thinking +‹ balanced 0\.4 \(default, as tested\) ›/);
  for (let i = 0; i < 3; i++) { view.stdin.write(DOWN); await sleep(25); }
  view.stdin.write(RIGHT); await sleep(40);
  assert.match(view.lastFrame(), /Thinking +‹ medium 0\.7 ›/);
  view.stdin.write(ENTER);
  await sleep(300);
  const starts = client.of('/api/start');
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0], { ...ink, thinking: 'medium' });
});


// ---- preset-first (2026-12-07, Kyle: "Simple launcher = preset configs first; model/context/thinking collapsed by
// default; while a model runs only Kill + the running config show, the rest collapsed"; the GUI's
// SimpleLaunchModel.panelLayout decides for both) ----

const lineOf = (out, re) => out.split('\n').findIndex((l) => re.test(l));

test('Simple idle: the saved configs first, then the folded picker; → / Enter on its header opens it, ← or Enter folds it', async (t) => {
  const view = await mount(t, { client: fakeDashboard(), appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  let out = view.lastFrame();
  assert.ok(lineOf(out, /Saved configs \(2\)/) < lineOf(out, /Pick a model/), 'saved configs above the picker');
  assert.ok(lineOf(out, /my qwen/) < lineOf(out, /Pick a model/));
  assert.doesNotMatch(out, /Model +‹/, 'model / context / thinking: folded');
  assert.doesNotMatch(out, /\[ Start \]/);
  assert.doesNotMatch(out, /no model running/, 'idle with nothing to say: no status line');
  await openPicker(view);
  out = view.lastFrame();
  assert.match(out, /Model +‹ Ternary-Bonsai-2\.5-27B-PTQ1_0 ›/);
  assert.match(out, /Context +‹ 97,280 tokens · MTP off ›/);
  assert.match(out, /Agent +‹ as autonomously as possible ›/);
  assert.match(out, /\[ Start \]/);
  view.stdin.write(LEFT); await sleep(40);
  assert.doesNotMatch(view.lastFrame(), /Model +‹/, '← on the header folds it');
  view.stdin.write(ENTER); await sleep(40);
  assert.match(view.lastFrame(), /Model +‹/, 'Enter on the header opens it');
  view.stdin.write(ENTER); await sleep(40);
  assert.doesNotMatch(view.lastFrame(), /Model +‹/, 'and folds it');
});

test('Simple: each variant names its build ("build prism")', async (t) => {
  const view = await mount(t, { client: fakeDashboard(), appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  await openPicker(view);
  assert.match(view.lastFrame(), /Context +‹ 97,280 tokens · MTP off ›\s+KV q4_0 · build prism · suggested/);
});

test('Simple running: only the status (model, config, ready + URL, o, x) and a folded "Other configs"; x not while stopping; stopped -> the saved configs come back', async (t) => {
  const client = fakeDashboard({ start: [{ status: 'launching', note: 'runs on RX 7900 XTX #1 (ROCm0)', cards: 'RX 7900 XTX #1 (ROCm0)' }] });
  const appStore = stopped();
  const view = await mount(t, { client, appStore, launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  view.stdin.write(ENTER);   // my qwen, as saved
  await sleep(200);
  appStore.onSSEEvent({ state: 'loading', model: 'Qwen3.8-27B-UD-IQ1_S.gguf', log: '', launchConfig: { port: 8097 } });
  await sleep(60);
  let out = view.lastFrame();
  assert.match(out, /loading the model… \d+ s {2}Qwen3\.8-27B-UD-IQ1_S\.gguf/);
  assert.match(out, /config: my qwen/, 'the config, started here');
  assert.match(out, /runs on RX 7900 XTX #1 \(ROCm0\)/, 'the start\'s note: the card it runs on');
  assert.match(out, /x: stop it/);
  assert.match(out, /\[\+\] Other configs \(2 saved, model picker\)/);
  assert.doesNotMatch(out, /Saved configs \(2\)|my qwen +Qwen|Pick a model/, 'everything else folded');
  appStore.onSSEEvent({ state: 'ready', model: 'Qwen3.8-27B-UD-IQ1_S.gguf', log: '', launchCommand: '/x/llama-server --port 8097', launchConfig: { port: 8097 } });
  await sleep(80);
  out = view.lastFrame();
  assert.match(out, /ready +Qwen3\.8-27B-UD-IQ1_S\.gguf +http:\/\/127\.0\.0\.1:8097\/v1/);
  assert.match(out, /config: my qwen/);
  assert.match(out, /o: open it in opencode/);
  // the fold opens with →: the saved configs (which cannot start while this runs) and the picker's header
  assert.match(out, /▸ \[\+\] Other configs/, 'the fold has the focus');
  view.stdin.write(RIGHT); await sleep(40);
  out = view.lastFrame();
  assert.match(out, /\[-\] Other configs/);
  assert.match(out, /A model is running: x stops it first/);
  assert.match(out, /Saved configs \(2\)/);
  assert.match(out, /\[\+\] Pick a model/);
  view.stdin.write(DOWN); await sleep(25);
  view.stdin.write(ENTER); await sleep(60);
  assert.equal(client.of('/api/start').length, 1, 'no second start while one runs');
  // stopping: no x
  appStore.onSSEEvent({ state: 'stopping', model: 'Qwen3.8-27B-UD-IQ1_S.gguf', log: '', launchConfig: { port: 8097 } });
  await sleep(60);
  out = view.lastFrame();
  assert.match(out, /stopping Qwen3\.8-27B-UD-IQ1_S\.gguf…/);
  assert.doesNotMatch(out, /x: stop it/);
  view.stdin.write('x'); await sleep(40);
  assert.doesNotMatch(view.lastFrame(), /Stop the model server\?/, 'x does nothing while it stops');
  appStore.onSSEEvent({ state: 'stopped', model: '', log: '', launchConfig: null });
  await sleep(80);
  out = view.lastFrame();
  assert.match(out, /Saved configs \(2\)/, 'stopped: the saved configs are back, open');
  assert.doesNotMatch(out, /Other configs/);
});

test('Simple: x asks before stopping a running model (Kill)', async (t) => {
  const client = fakeDashboard();
  const appStore = stopped();
  appStore.onSSEEvent({ state: 'ready', model: 'm.gguf', log: '', launchCommand: '/x/llama-server --port 8097', launchConfig: { port: 8097 } });
  const view = await mount(t, { client, appStore, launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  assert.match(view.lastFrame(), /ready +m\.gguf/);
  view.stdin.write('x'); await sleep(40);
  assert.match(view.lastFrame(), /Stop the model server\? \(y\/n\)/);
  view.stdin.write('y'); await sleep(60);
  assert.equal(client.of('/api/stop').length, 1);
});

const MISMATCH = () => Object.assign(new Error('Not started: Qwen3.8-27B-UD-IQ1_S does not load in prism: its experts are packed the Avalon way (GGUF keys avalon.*), so only an Avalon build loads it. Use the build avalon-1xtx (it loaded there last), or start its saved profile "opt · Avalon".'),
  { status: 409, data: { code: 'MODEL_BUILD_MISMATCH', compat: { verdict: 'bad', suggest: { build: 'avalon-1xtx' }, profile: 'opt · Avalon' } } });

test('Simple: a build that cannot load the model keeps its reason on screen with what to do; "Start anyway?" n leaves it there', async (t) => {
  const client = fakeDashboard({ start: [MISMATCH()] });
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  view.stdin.write(ENTER);   // my qwen
  await sleep(250);
  let flat = view.lastFrame().replace(/\s+/g, ' ');
  assert.match(flat, /did not start: Qwen3\.8-27B-UD-IQ1_S does not load in prism/);
  assert.match(flat, /Start anyway\? It will most likely fail to load\. \(y\/n\)/);
  view.stdin.write('n'); await sleep(60);
  flat = view.lastFrame().replace(/\s+/g, ' ');
  assert.match(flat, /did not start: Qwen3\.8-27B-UD-IQ1_S does not load in prism/, 'the reason stays');
  assert.match(flat, /Start the model's own saved profile \(named above\), or pick its build in Advanced \(a\)\./);
  assert.doesNotMatch(flat, /smaller context/);
  assert.equal(client.of('/api/start').length, 1);
});

test('Simple: "Start anyway?" y resends the same profile with allowBuildMismatch only', async (t) => {
  const client = fakeDashboard({ start: [MISMATCH()] });
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  view.stdin.write(ENTER);
  await sleep(250);
  view.stdin.write('y'); await sleep(250);
  const starts = client.of('/api/start');
  assert.equal(starts.length, 2);
  assert.equal('allowBuildMismatch' in starts[0], false);
  assert.equal(starts[1].allowBuildMismatch, true);
  assert.equal('force' in starts[1], false);
  assert.deepEqual({ ...starts[1], allowBuildMismatch: undefined }, { ...starts[0], allowBuildMismatch: undefined });
});

test('Simple: a start the dashboard did not answer says to read the list again (failHint)', async (t) => {
  const { failHint } = await import('../src/simplelaunch.js');
  const client = fakeDashboard({ start: [Object.assign(new Error('fetch failed'), {})] });
  const view = await mount(t, { client, appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  view.stdin.write(ENTER);
  await sleep(250);
  const flat = view.lastFrame().replace(/\s+/g, ' ');
  assert.match(flat, /did not start: fetch failed/);
  assert.ok(flat.includes(failHint('fetch failed', { tui: true })), flat);
});

// 60 columns (a narrow terminal, a split pane): no row wider than the terminal, no wrapped row.
import { EventEmitter } from 'node:events';
import { render as inkRender } from 'ink';
function sized(el, { columns, rows }) {
  const stdout = Object.assign(new EventEmitter(), { columns, rows, isTTY: true });
  let last = '';
  stdout.write = (f) => { last = f; return true; };
  const stdin = Object.assign(new EventEmitter(), { isTTY: true, q: [], setRawMode() {}, setEncoding() {}, resume() {}, pause() {}, ref() {}, unref() {} });
  stdin.read = () => (stdin.q.length ? stdin.q.shift() : null);
  const inst = inkRender(el, { stdout, stdin, stderr: new EventEmitter(), debug: true, exitOnCtrlC: false, patchConsole: false });
  return { inst, stdout, frame: () => last, write: (k) => { stdin.q.push(k); stdin.emit('readable'); stdin.emit('data', k); } };
}

test('Simple at 60x24: every row fits (no wrap), idle with the picker open and while a model runs', async (t) => {
  const long = { ...CATALOG, saved: [...CATALOG.saved,
    { name: 'opt · Avalon 3f0b124e1 Flash-Next IQ3_KS · 262k · KV q8_0 · MTP · 1 XTX (ROCm 10.2)', engine: 'llama', model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS', ctx: 262144, lastLoadedAt: null, runnable: true, tag: 'tested' }] };
  const appStore = stopped();
  const v = sized(React.createElement(App, { client: fakeDashboard({ catalog: long }), appStore, serverUrl: 'http://localhost:3000', launchMode: 'simple' }), { columns: 60, rows: 24 });
  t.after(() => v.inst.unmount());
  await sleep(80);
  v.write('2');
  await sleep(150);
  const check = (what) => {
    const lines = v.frame().split('\n');
    for (const l of lines) assert.ok(l.length <= 60, `${what}: a ${l.length}-column row: "${l}"`);
    assert.ok(lines.length <= 23, `${what}: ${lines.length} rows on a 24-row terminal`);
    return lines;
  };
  const idle = check('idle');
  assert.ok(idle.some((l) => /^ Simple launch {2}the tested/.test(l)), 'the title is one row');
  for (let i = 0; i < 12 && !/▸ \[\+\] Pick a model/.test(v.frame()); i++) { v.write(DOWN); await sleep(25); }
  v.write(RIGHT); await sleep(60);
  assert.match(v.frame(), /Model +‹/);
  check('picker open');
  appStore.onSSEEvent({ state: 'ready', model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf', log: '', launchCommand: '/x/llama-server --port 8097', launchConfig: { port: 8097 } });
  await sleep(80);
  const lines = check('running');
  assert.ok(lines.some((l) => /Other configs/.test(l)));
});

test('Simple: a saved list longer than the screen says which rows it shows, and scrolls with the focus', async (t) => {
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `cfg ${String(i + 1).padStart(2, '0')}`, engine: 'llama', model: 'm', ctx: 4096, lastLoadedAt: null, runnable: true, tag: null }));
  const view = await mount(t, { client: fakeDashboard({ catalog: { ...CATALOG, saved: many } }), appStore: stopped(), launchMode: 'simple' });
  view.stdin.write('2');
  await sleep(150);
  let out = view.lastFrame();
  const m = /Saved configs \(30, 1–(\d+) shown\)/.exec(out);
  assert.ok(m, out);
  const n = Number(m[1]);
  assert.ok(n >= 3 && n < 30);
  assert.ok(out.includes(`cfg ${String(n).padStart(2, '0')}`) && !out.includes(`cfg ${String(n + 1).padStart(2, '0')}`));
  for (let i = 0; i < n + 2; i++) { view.stdin.write(DOWN); await sleep(15); }
  await sleep(40);
  out = view.lastFrame();
  assert.match(out, new RegExp(`▸ cfg ${String(n + 3).padStart(2, '0')}`), 'the focus stays in view');
  assert.doesNotMatch(out, /Saved configs \(30, 1–/);
});

test('Simple: a terminal made narrower is drawn again at its new width (no row wraps)', async (t) => {
  const appStore = stopped();
  const v = sized(React.createElement(App, { client: fakeDashboard(), appStore, serverUrl: 'http://localhost:3000', launchMode: 'simple' }), { columns: 100, rows: 24 });
  t.after(() => v.inst.unmount());
  await sleep(80);
  v.write('2');
  await sleep(150);
  assert.match(v.frame(), /\[\+\] Pick a model \(context, thinking, agent\) {2}Ternary/);
  v.stdout.columns = 60;
  v.stdout.emit('resize');
  await sleep(120);
  for (const l of v.frame().split('\n')) assert.ok(l.length <= 60, `a ${l.length}-column row: "${l}"`);
  assert.ok(v.frame().split('\n').some((l) => /^ {3}\[\+\] Pick a model \(context, thinking, agent\)/.test(l)), 'the fold row is one row');
  assert.ok(!v.frame().split('\n').some((l) => /^ +thinking, agent\)/.test(l)), 'not wrapped');
});
