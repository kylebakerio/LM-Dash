import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  localKit, cliAgentPaths, defaultLaunchMode, modelMenuLines, savedMenuLines, launchOptions, runLaunchCommand,
} from '../src/simplelaunch.js';
import { launcherSettings } from '../src/opencode.js';

// `lldash-cli launch` and the TUI's Simple launch (2026-12-02): the 8 GB kit's llm-launch flow -- a tested setup, its
// context, its thinking level, how the agent works, start, opencode, stop -- over the dashboard's saved profiles
// (GET /api/launch/simple). Nothing here talks to a real server or starts opencode.

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cli-simple-'));

function makeKit(dir) {
  const files = { 'plugins/system-prompt.js': '// sp\n', 'plugins/opencode-task-driver-0.4.4-cb2.js': '// opencode-task-driver 0.4.4-cb2\n', 'plugins/interaction-mode.js': '// modes\n', 'prompts/p.md': 'Prompt.' };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ setup: 'task driver 0.4.4-cb2 (B2)', setups: [{ id: 'td', default: true, name: 'task driver 0.4.4-cb2 (B2)', plugins: [
    { name: 'prompt', file: 'plugins/system-prompt.js', sha256: sha(files['plugins/system-prompt.js']), options: { file: '{kit}/prompts/p.md' } },
    { name: 'driver', file: 'plugins/opencode-task-driver-0.4.4-cb2.js', sha256: sha(files['plugins/opencode-task-driver-0.4.4-cb2.js']), options: { mode: 'focus' } },
    { name: 'modes', file: 'plugins/interaction-mode.js', sha256: sha(files['plugins/interaction-mode.js']), options: { default: 'autonomous' } },
  ] }] }));
  return dir;
}

test('localKit: the dashboard\'s own config names the kit (launcher.kit); the configured "opencode" paths win, the kit\'s fill in where none are named', () => {
  const home = tmp();
  const dash = tmp();
  const kitDir = makeKit(path.join(home, 'kit'));
  fs.writeFileSync(path.join(dash, 'dashboard.config.json'), JSON.stringify({ launcher: { kit: kitDir } }));
  const kit = localKit({ dashDir: dash, env: {}, home });
  assert.equal(kit.setup, 'task driver 0.4.4-cb2 (B2)');
  const fromKit = cliAgentPaths({}, { kit, home });
  assert.equal(fromKit.source, 'kit');
  assert.equal(fromKit.modePlugin, path.join(kitDir, 'plugins', 'interaction-mode.js'));
  const lab = cliAgentPaths({ opencode: { driver: '~/d.js' } }, { kit, home });
  assert.equal(lab.source, 'config');
  assert.equal(lab.driver, path.join(home, 'd.js'));
  assert.equal(localKit({ dashDir: tmp(), env: {}, home: tmp() }), null);
});

test('launcherSettings carries the interaction mode to occonfig', () => {
  assert.equal(launcherSettings({ mode: 'plan-first' }).mode, 'plan-first');
  assert.equal(launcherSettings({}).mode, undefined);
});

test('defaultLaunchMode: ~/.llama-cli/config.json launchMode (the last choice), else the dashboard\'s launcher.default, else Simple (the lab too)', () => {
  assert.equal(defaultLaunchMode({ cfg: { launchMode: 'advanced', fromFile: true }, catalog: { defaultMode: 'simple' } }), 'advanced');
  assert.equal(defaultLaunchMode({ cfg: { fromFile: true }, catalog: { defaultMode: 'advanced' } }), 'advanced');
  assert.equal(defaultLaunchMode({ cfg: { fromFile: true }, catalog: null }), 'simple');
  assert.equal(defaultLaunchMode({ cfg: { fromFile: false }, catalog: null }), 'simple');
});

// Her main model (2026-12-02): Inkling 2 Mini on PolyStrata, a kit-engine profile started by the kit's lldash-serve; its
// thinking level is the kit's (balanced 0.4 by default) and goes with the start.
const INK_MODEL = { key: 'ink', label: 'Inkling-2-Mini-UD-Q3_K_XL', source: 'kit', engine: 'kit', kitEngine: 'polystrata', defaultProfile: 'ink-131k', lastUsed: null,
  thinking: { levels: ['low', 'balanced', 'medium', 'high', 'max'], default: 'balanced', start: true,
    labels: { low: 'low 0.2', balanced: 'balanced 0.4 (default, as tested)', medium: 'medium 0.7', high: 'high 0.9 (the model\'s own default)', max: 'max 0.99 (slowest, most tokens)' } },
  variants: [
    { profile: 'ink-262k', ctx: 262144, label: '262,144 tokens · drafting off · KV q8_0', short: '262,144 tokens', isDefault: false, runnable: true, engine: 'kit' },
    { profile: 'ink-131k', ctx: 131072, label: '131,072 tokens · drafting off · KV q8_0', short: '131,072 tokens', isDefault: true, runnable: true, engine: 'kit' }] };

test('lldash-cli launch, Inkling: the kit\'s thinking levels with their numbers; the level goes with the start (Enter: balanced), not to opencode', async () => {
  const cat = { ...CATALOG, models: [INK_MODEL, ...CATALOG.models] };
  for (const [answer, want] of [['', 'balanced'], ['5', 'max']]) {
    const r = fakeRun({ catalog: cat, answers: ['1', '', answer, '', ''] });
    await r.run();
    assert.deepEqual(r.did.started.map((s) => [s.name, s.overrides]), [['ink-131k', { thinking: want }]]);
    assert.deepEqual(r.did.opened, [{ mode: 'autonomous', sidebar: true }], 'no --think for opencode: PolyStrata applies the level itself');
    const text = r.out.join('\n');
    assert.match(text, /2\) balanced 0\.4 \(default, as tested\)/);
    assert.match(text, /5\) max 0\.99 \(slowest, most tokens\)/);
    assert.match(text, /Inkling-2-Mini-UD-Q3_K_XL +131,072 tokens \(\+1 more\) +tested on 8 GB \(the kit\), PolyStrata/);
  }
});

const NOW = Date.UTC(2026, 11, 2, 12);
const CATALOG = {
  defaultMode: null,
  models: [
    { key: 'b9', label: 'Ternary-Bonsai-2-9B-PTQ1_0', source: 'kit', defaultProfile: 'bonsai2-9b-262k', thinking: null, lastUsed: NOW - 86400000,
      variants: [{ profile: 'bonsai2-9b-262k', ctx: 262144, label: '262,144 tokens · MTP off · KV q8_0', short: '262,144 tokens · MTP off', isDefault: true, runnable: true, tested: true }] },
    { key: 'b25', label: 'Ternary-Bonsai-2.5-27B-PTQ1_0', source: 'kit', defaultProfile: 'bonsai2.5-27b-97k', thinking: null,
      variants: [
        { profile: 'bonsai2.5-27b-97k', ctx: 97280, label: '97,280 tokens · MTP off · KV q4_0', short: '97,280 tokens · MTP off', isDefault: true, runnable: true, tested: true },
        { profile: 'bonsai2.5-27b-mtp-50k', ctx: 50176, label: '50,176 tokens · MTP on · KV q4_0', short: '50,176 tokens · MTP on', isDefault: false, runnable: true, tested: true },
      ] },
    { key: 'ink', label: 'Inkling-2-Mini-UD-Q3_K_XL', source: 'recent', defaultProfile: 'ink-131k', thinking: { levels: ['default', 'low', 'medium', 'high', 'xhigh'], default: 'default' },
      variants: [{ profile: 'ink-131k', ctx: 131072, label: '131,072 tokens · KV q8_0 · ink-131k', short: '131,072 tokens · ink-131k', isDefault: true, runnable: false, reason: 'Needs 16 GB of VRAM.' }] },
  ],
  saved: [
    { name: 'bonsai2-9b-262k', engine: 'llama', model: 'Ternary-Bonsai-2-9B-PTQ1_0', ctx: 262144, lastLoadedAt: NOW - 86400000, runnable: true, tag: 'kit' },
    { name: 'my qwen', engine: 'llama', model: 'Qwen3.8-27B-UD-IQ1_S', ctx: 32768, lastLoadedAt: null, runnable: true, tag: null },
  ],
  kit: { setup: 'task driver 0.4.4-cb2 (B2)' },
  agent: { source: 'kit', fixed: true, setup: 'task driver 0.4.4-cb2 (B2)', sidebar: true, modes: [
    { id: 'autonomous', label: 'as autonomously as possible', untested: false, note: 'good for long or overnight sessions' },
    { id: 'plan-first', label: 'plan first', untested: true, note: 'it asks its questions up front, then works on its own' },
    { id: 'interactive', label: 'interactive', untested: true, note: 'it asks its questions up front and as they come up' }], modeDefault: 'autonomous', problems: [] },
};

test('the menus: each model with its suggested setup and where it was tested; a model this machine cannot run says why; saved configs with their last use', () => {
  const lines = modelMenuLines(CATALOG).join('\n');
  assert.match(lines, /1\) Ternary-Bonsai-2-9B-PTQ1_0 +262,144 tokens · MTP off +tested on 8 GB \(the kit\)/);
  assert.match(lines, /2\) Ternary-Bonsai-2\.5-27B-PTQ1_0 +97,280 tokens · MTP off \(\+1 more\)/);
  assert.match(lines, /3\) Inkling-2-Mini-UD-Q3_K_XL .*used recently.*can't run here: Needs 16 GB of VRAM\./);
  const saved = savedMenuLines(CATALOG.saved, NOW).join('\n');
  assert.match(saved, /1\) bonsai2-9b-262k +Ternary-Bonsai-2-9B-PTQ1_0 · 262,144 tokens · used 24h ago · tested on the kit/);
  assert.match(saved, /2\) my qwen +Qwen3\.8-27B-UD-IQ1_S · 32,768 tokens · never used/);
});

test('launchOptions: the kit\'s mode and sidebar, the thinking level, the lab\'s switches', () => {
  assert.deepEqual(launchOptions({ mode: 'plan-first', sidebar: false, thinking: 'high' }, CATALOG.agent), { mode: 'plan-first', sidebar: false, think: 'high' });
  assert.deepEqual(launchOptions({ mode: 'autonomous', sidebar: true, thinking: 'default' }, CATALOG.agent), { mode: 'autonomous', sidebar: true });
  const lab = { source: 'config', fixed: false, defaults: { driver: true, prompt: true, sidebar: true } };
  assert.deepEqual(launchOptions({ driver: false }, lab), { driver: false, prompt: true, sidebar: true });
});

// A fake dashboard + terminal: answers typed in order, lines written, what was started / stopped / opened.
function fakeRun({ answers, catalog = CATALOG, startError = null, afterState = 'ready', running = null, startNote = null } = {}) {
  const out = [];
  const q = [...answers];
  const did = { started: [], stopped: 0, opened: [], asked: [] };
  const deps = {
    catalog: async () => catalog,
    status: async () => (running ? { state: 'ready', model: running, launchConfig: { port: 8080 } } : did.started.length ? { state: did.opened.length ? afterState : 'ready', model: 'm.gguf', launchConfig: { port: 8080 } } : { state: 'stopped' }),
    start: async (name, flags = {}, overrides = null, hooks = {}) => {
      did.started.push({ name, ...flags, ...(overrides ? { overrides } : {}) });
      if (startError && did.started.length === 1) throw startError;
      if (startNote && hooks && hooks.onStarted) hooks.onStarted({ name, note: startNote });
      return { name, note: startNote, ready: { state: 'ready' } };
    },
    openOpencode: async (opts) => { did.opened.push(opts); return { code: 0 }; },
    stop: async () => { did.stopped++; },
  };
  const ask = async (question) => { did.asked.push(question); return q.length ? q.shift() : ''; };
  return { out, did, run: () => runLaunchCommand({ ask, out: (l) => out.push(l), deps, now: NOW }) };
}

test('lldash-cli launch: model, context, how the agent works, start, opencode, then "Stop the model server?" -- llm-launch\'s order', async () => {
  const r = fakeRun({ answers: ['2', '2', 'p', '', ''] });
  const res = await r.run();
  assert.equal(res.code, 0);
  assert.deepEqual(r.did.started.map((s) => s.name), ['bonsai2.5-27b-mtp-50k']);
  assert.deepEqual(r.did.opened, [{ mode: 'plan-first', sidebar: true }]);
  assert.equal(r.did.stopped, 1, 'Enter at "Stop the model server? [Y/n]" stops it');
  const text = r.out.join('\n');
  assert.match(text, /How should the agent work\?/);
  assert.match(text, /\(p\) plan first: it asks its questions up front, then works on its own \(untested\)/);
  assert.match(text, /Starting bonsai2\.5-27b-mtp-50k: Ternary-Bonsai-2\.5-27B-PTQ1_0, 50,176 tokens · MTP on · KV q4_0/);
  assert.match(text, /ready\./);
  assert.ok(r.did.asked.some((a) => /Stop the model server\? \[Y\/n\]/.test(a)));
});

test('lldash-cli launch: one setup asks no context question; the thinking level only where the model takes one; n keeps the server running', async () => {
  const r = fakeRun({ answers: ['1', '', 'n'] });
  await r.run();
  assert.deepEqual(r.did.started.map((s) => s.name), ['bonsai2-9b-262k']);
  assert.ok(!r.did.asked.some((a) => /Context/.test(a)));
  assert.ok(!r.did.asked.some((a) => /Thinking/.test(a)));
  assert.equal(r.did.stopped, 0);
  assert.match(r.out.join('\n'), /keeps running .*lldash-cli stop/);
});

test('lldash-cli launch: s lists the saved configs, a number starts that one as saved', async () => {
  const r = fakeRun({ answers: ['s', '2', '', ''] });
  await r.run();
  assert.deepEqual(r.did.started.map((s) => s.name), ['my qwen']);
  assert.match(r.out.join('\n'), /Saved configs/);
});

test('lldash-cli launch: a failed start says why and asks nothing more; a card held by the queue is asked about, then forced', async () => {
  const fail = fakeRun({ answers: ['1', ''], startError: new Error('the model server stopped before it was ready: cudaMalloc failed: out of memory') });
  const res = await fail.run();
  assert.equal(res.code, 1);
  assert.match(fail.out.join('\n'), /Did not start: the model server stopped before it was ready: cudaMalloc failed: out of memory/);
  assert.equal(fail.did.opened.length, 0);
  const busy = fakeRun({ answers: ['1', '', 'y', '', ''], startError: new Error('Card busy: RTX 3060 runs queue item 879. Stop the lane first. (--force to start anyway)') });
  await busy.run();
  assert.deepEqual(busy.did.started.map((s) => [s.name, !!s.force]), [['bonsai2-9b-262k', false], ['bonsai2-9b-262k', true]]);
});

test('lldash-cli launch: a model already running -> opencode on it, no menu; --no-opencode stops after ready', async () => {
  const r = fakeRun({ answers: ['', ''], running: 'Ternary-Bonsai-2-9B-PTQ1_0.gguf' });
  await r.run();
  assert.equal(r.did.started.length, 0);
  assert.equal(r.did.opened.length, 1);
  const n = fakeRun({ answers: ['1', ''] });
  await runLaunchCommand({ ask: async () => '1', out: (l) => n.out.push(l), deps: { ...{ catalog: async () => CATALOG, status: async () => ({ state: 'stopped' }), start: async (name) => { n.did.started.push({ name }); return {}; }, openOpencode: async () => { throw new Error('not asked'); }, stop: async () => {} } }, opts: { opencode: false }, now: NOW });
  assert.deepEqual(n.did.started.map((s) => s.name), ['bonsai2-9b-262k']);
  assert.match(n.out.join('\n'), /lldash-cli opencode/);
});


// 2026-12-07: a build that cannot load the model (409 MODEL_BUILD_MISMATCH through startProfile) is said in the server's
// words and asked about ("Start anyway? It will most likely fail to load."): y resends with allowBuildMismatch, n leaves the
// reason and what to do instead. Every start names the card it runs on.
test('lldash-cli launch: a build that cannot load the model is said in words and asked about; y starts anyway, n says what to do instead', async () => {
  const why = 'Not started: Ternary-Bonsai-2-9B-PTQ1_0 does not load in b12973: its experts are packed the Avalon way (GGUF keys avalon.*), so only an Avalon build loads it. Use the build avalon-1xtx (it loaded there last), or start its saved profile "opt · Avalon".';
  const mismatch = () => Object.assign(new Error(`${why} (--allow-build-mismatch to start anyway)`), { code: 'MODEL_BUILD_MISMATCH' });
  const yes = fakeRun({ answers: ['1', '', 'y', '', ''], startError: mismatch() });
  await yes.run();
  assert.deepEqual(yes.did.started.map((s) => [s.name, !!s.allowBuildMismatch, !!s.force]), [['bonsai2-9b-262k', false, false], ['bonsai2-9b-262k', true, false]]);
  assert.ok(yes.did.asked.some((a) => /Start anyway\? It will most likely fail to load\. \[y\/N\]/.test(a)));
  assert.ok(yes.out.includes(why), 'the server\'s words, without the command-line hint');
  const no = fakeRun({ answers: ['1', '', 'n'], startError: mismatch() });
  const res = await no.run();
  assert.equal(res.code, 1);
  assert.equal(no.did.started.length, 1);
  assert.equal(no.did.opened.length, 0);
  const text = no.out.join('\n');
  assert.match(text, /Start the model's own saved profile \(named above\), or pick its build in lldash-cli's Launch screen \(Advanced\)\./);
  assert.doesNotMatch(text, /smaller context/, 'not a memory problem');
});

test('lldash-cli launch: the card the model runs on is said as soon as the start is accepted', async () => {
  const r = fakeRun({ answers: ['1', '', 'n'], startNote: 'runs on RX 7900 XTX #1 (ROCm0)' });
  await r.run();
  const i = r.out.indexOf('   runs on RX 7900 XTX #1 (ROCm0)');
  assert.ok(i > 0, r.out.join('\n'));
  assert.ok(i < r.out.indexOf('   ready.'), 'before ready');
});

test('failHint: what to do after a failed start, by why it failed (the web Simple launcher\'s hints)', async () => {
  const { failHint } = await import('../src/simplelaunch.js');
  assert.match(failHint('Not started: x does not load in b12973: ...', { tui: true }), /own saved profile \(named above\), or pick its build in Advanced \(a\)/);
  assert.match(failHint('b12973 is a 2-card wrapper (it sets the visible cards to 2); this launch names 1', { tui: true }), /own saved profile/);
  assert.match(failHint('Card busy: RX 7900 XTX #2 runs queue item 879', { tui: true }), /pause a lane \(or take it over in Chat\), then Start again/);
  assert.match(failHint('fetch failed', { tui: true }), /Could not reach the dashboard .* r reads the list again/);
  assert.match(failHint('The operation was aborted due to timeout'), /Could not reach the dashboard/);
  assert.match(failHint('cudaMalloc failed: out of memory', { tui: true }), /smaller context needs less memory; Advanced \(a\) changes the setup/);
  assert.match(failHint('cudaMalloc failed: out of memory'), /lldash-cli \(Launch, Advanced\) changes the setup/);
});
