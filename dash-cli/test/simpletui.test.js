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
const RIGHT = '\x1b[C';
const NOW = Date.now();

const P = (modelPath, ctx, extra = {}) => ({ modelPath, build: 'prism', ctx, ngl: 999, port: 8080, devices: [], fa: true, cacheK: 'q4_0', cacheV: 'q4_0', jinja: true, note: 'llm-launch preset', ...extra });
const PROFILES = {
  'bonsai2.5-27b-97k': { config: P('/m/Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', 97280), savedAt: NOW - 5e8, lastLoadedAt: null },
  'bonsai2.5-27b-mtp-50k': { config: P('/m/Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf', 50176, { specType: 'draft-mtp', specDraftNMax: 3 }), savedAt: NOW - 5e8, lastLoadedAt: null },
  'my qwen': { config: { ...P('/m/Qwen3.8-27B-UD-IQ1_S.gguf', 32768), note: '' }, savedAt: NOW - 1e8, lastLoadedAt: null },
};
const CATALOG = {
  defaultMode: null,
  models: [{ key: 'bonsai2.5-27b', label: 'Ternary-Bonsai-2.5-27B-PTQ1_0', source: 'kit', defaultProfile: 'bonsai2.5-27b-97k', thinking: null, lastUsed: null,
    variants: [
      { profile: 'bonsai2.5-27b-97k', ctx: 97280, label: '97,280 tokens · MTP off · KV q4_0', short: '97,280 tokens · MTP off', kv: 'q4_0', isDefault: true, runnable: true, tested: true },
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

function fakeDashboard({ catalog = CATALOG, profiles = PROFILES } = {}) {
  const posts = [];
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
    postJson: async (p, body) => { posts.push([p, body]); return p === '/api/start' ? { status: 'launching' } : p === '/api/preview-command' ? { command: '/x/llama-server', devices: [], warnings: [] } : {}; },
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
  assert.match(out, /Model +‹ Ternary-Bonsai-2\.5-27B-PTQ1_0 ›/);
  assert.match(out, /Context +‹ 97,280 tokens · MTP off ›/);
  assert.match(out, /Agent +‹ as autonomously as possible ›/);
  assert.match(out, /Saved configs \(2\)/);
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
  // model, context, agent, sidebar, Start, then the first saved config
  for (let i = 0; i < 5; i++) { view.stdin.write(DOWN); await sleep(25); }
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
  view.stdin.write(ENTER);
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
  let out = view.lastFrame();
  assert.match(out, /Model +‹ Inkling-2-Mini-UD-Q3_K_XL ›   tested on 8 GB \(the kit\), PolyStrata/);
  assert.match(out, /Thinking +‹ balanced 0\.4 \(default, as tested\) ›/);
  view.stdin.write(DOWN); await sleep(25); view.stdin.write(DOWN); await sleep(25);
  view.stdin.write(RIGHT); await sleep(40);
  assert.match(view.lastFrame(), /Thinking +‹ medium 0\.7 ›/);
  view.stdin.write(ENTER);
  await sleep(300);
  const starts = client.of('/api/start');
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0], { ...ink, thinking: 'medium' });
});
