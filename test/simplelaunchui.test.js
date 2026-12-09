'use strict';
// ui/simplelaunch/model.js: the GUI's Simple launcher, the parts that decide rather than draw -- which mode a browser
// opens in, which variant a model starts as, the launch's progress from the status stream, the server's URL, the
// opencode command line, the saved-config rows. ui/simplelaunch/index.js draws them and starts a launch through the
// Advanced form (script.js window.LaunchForm), so /api/start and its guards are the only way anything starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('../ui/shared/ctxlabel.js');
const load = async () => require('../ui/simplelaunch/model.js');   // a classic script: require() loads it

test('initialMode: this browser\'s own last choice, else dashboard.config.json launcher.default, else Simple (Kyle 12-02: the lab too)', async () => {
    const M = await load();
    assert.equal(M.initialMode({ stored: 'advanced', configDefault: 'simple' }), 'advanced');
    assert.equal(M.initialMode({ stored: null, configDefault: 'advanced' }), 'advanced');
    assert.equal(M.initialMode({ stored: null, configDefault: null }), 'simple');
    assert.equal(M.initialMode({ stored: null, configDefault: null, usedBefore: true }), 'simple', 'a browser that launched before opens Simple too');
    assert.equal(M.initialMode({ stored: 'garbage', configDefault: null }), 'simple');
});

test('the kit\'s engines: a thinking level that is a start setting goes with the start; savedRows names the engine', async () => {
    const M = await load();
    const ink = { key: 'ink', engine: 'kit', kitEngine: 'polystrata', thinking: { levels: ['low', 'balanced', 'medium', 'high', 'max'], default: 'balanced', start: true,
        labels: { balanced: 'balanced 0.4 (default, as tested)' } } };
    assert.deepEqual(M.startOverrides(ink, { thinking: 'max' }), { thinking: 'max' });
    assert.deepEqual(M.startOverrides(ink, { thinking: 'default' }), { thinking: 'balanced' }, 'the kit\'s default, sent explicitly');
    assert.deepEqual(M.startOverrides({ key: 'q', engine: 'llama', thinking: { levels: ['default', 'high'], default: 'default' } }, { thinking: 'high' }), null, 'a llama.cpp model\'s level goes to the chat and opencode, not the start');
    assert.equal(M.thinkingLabel(ink.thinking, 'balanced'), 'balanced 0.4 (default, as tested)');
    assert.equal(M.thinkingLabel({ levels: ['default', 'high'] }, 'default'), "default (the model's own)");
    assert.equal(M.savedRows([{ name: 'ink', engine: 'kit', kitEngine: 'polystrata', model: 'Inkling-2-Mini-UD-Q3_K_XL', ctx: 131072, runnable: true, tag: 'kit' }], 0)[0].meta,
        'PolyStrata · Inkling-2-Mini-UD-Q3_K_XL · 131,072 tokens · never used · tested on the kit');
});

const CAT = {
    models: [
        { key: 'bonsai2.5-27b', label: 'Ternary-Bonsai-2.5-27B-PTQ1_0', source: 'kit', defaultProfile: 'b-97k', thinking: null,
            variants: [{ profile: 'b-97k', ctx: 97280, label: '97,280 tokens · MTP off · KV q4_0', isDefault: true, runnable: true }, { profile: 'b-mtp-50k', ctx: 50176, label: '50,176 tokens · MTP on · KV q4_0', isDefault: false, runnable: true }] },
        { key: 'ink', label: 'Inkling', source: 'recent', defaultProfile: 'ink', thinking: { levels: ['default', 'low', 'medium', 'high', 'xhigh'], default: 'default' },
            variants: [{ profile: 'ink', ctx: 131072, label: '131,072 tokens', isDefault: true, runnable: false, reason: 'Needs 2x RX 7900 XTX.' }] },
    ],
};

test('selection: a model starts as its default variant; a profile name finds its model and variant (Advanced -> Simple keeps the pick)', async () => {
    const M = await load();
    assert.deepEqual(M.selectionFor(CAT, null), { model: 'bonsai2.5-27b', profile: 'b-97k' });
    assert.deepEqual(M.selectionFor(CAT, { model: 'bonsai2.5-27b', profile: 'b-mtp-50k' }), { model: 'bonsai2.5-27b', profile: 'b-mtp-50k' });
    assert.deepEqual(M.selectionFor(CAT, { model: 'ink' }), { model: 'ink', profile: 'ink' });
    assert.deepEqual(M.selectionFor(CAT, { model: 'gone', profile: 'x' }), { model: 'bonsai2.5-27b', profile: 'b-97k' });
    assert.deepEqual(M.selectionForProfile(CAT, 'b-mtp-50k'), { model: 'bonsai2.5-27b', profile: 'b-mtp-50k' });
    assert.equal(M.selectionForProfile(CAT, 'not in the menu'), null);
    assert.deepEqual(M.selectionFor({ models: [] }, null), { model: null, profile: null });
    // nothing picked yet: the model used most recently (llm-launch remembers the last one too), else the first
    const used = { models: [{ ...CAT.models[0], lastUsed: 5 }, { ...CAT.models[1], lastUsed: 9 }] };
    assert.deepEqual(M.selectionFor(used, null), { model: 'ink', profile: 'ink' });
});

test('progress: the status stream read as idle / starting / loading / ready / failed / stopping, with the time since Start and the failure\'s reason', async () => {
    const M = await load();
    let p = M.progress(null, { state: 'stopped' }, 0);
    assert.equal(p.phase, 'idle');
    p = M.started(p, 'b-97k', 1000);
    assert.equal(p.phase, 'starting');
    p = M.progress(p, { state: 'starting', error: 'LAUNCH CMD: /x/llama-server -m a.gguf' }, 2000);
    assert.equal(p.phase, 'starting');
    assert.equal(p.error, null, 'the launch command banner is not a failure');
    p = M.progress(p, { state: 'loading' }, 5000);
    assert.equal(p.phase, 'loading');
    assert.equal(M.seconds(p, 13000), 12);
    const ready = M.progress(p, { state: 'ready', model: 'a.gguf', launchConfig: { port: 8080 }, launchCommand: '/x/llama-server -m a.gguf --port 8080' }, 20000);
    assert.equal(ready.phase, 'ready');
    assert.equal(ready.url, 'http://127.0.0.1:8080/v1');
    const failed = M.progress(M.progress(p, { state: 'loading', error: 'cudaMalloc failed: out of memory' }, 6000), { state: 'stopped' }, 7000);
    assert.equal(failed.phase, 'failed');
    assert.equal(failed.error, 'cudaMalloc failed: out of memory');
    assert.equal(M.progress(failed, { state: 'stopped' }, 8000).phase, 'failed', 'a failure stays on screen until the next Start');
    // a refusal before anything started (403 from the allowlist, a declined busy card)
    const refused = M.refused(M.started(M.progress(null, { state: 'stopped' }, 0), 'x', 1), 'Not started: /tmp/x is not an engine LM-Dash launches');
    assert.equal(refused.phase, 'failed');
    // a server already running when the page opens: ready, no Start needed
    assert.equal(M.progress(null, { state: 'ready', launchConfig: { port: 8190 } }, 0).url, 'http://127.0.0.1:8190/v1');
    assert.equal(M.progress(ready, { state: 'stopping' }, 21000).phase, 'stopping');
    assert.equal(M.progress(M.progress(ready, { state: 'stopping' }, 21000), { state: 'stopped' }, 22000).phase, 'idle', 'a stop is not a failure');
});

test('serverUrl: the port the dashboard\'s own server listens on (occonfig ownServerPort\'s rule)', async () => {
    const M = await load();
    assert.equal(M.serverUrl({ port: 8181 }, ''), 'http://127.0.0.1:8181/v1');
    assert.equal(M.serverUrl({}, '/x/llama-server --port 8123'), 'http://127.0.0.1:8123/v1');
    assert.equal(M.serverUrl({ engine: 'strata' }, '/s/queue-serve.sh c.json'), 'http://127.0.0.1:8095/v1');
    assert.equal(M.serverUrl(null, '/x/llama-server -m a'), 'http://127.0.0.1:8080/v1');
});

test('opencodeCommand: lmdash-cli opencode in the folder, with only what differs from the defaults', async () => {
    const M = await load();
    const kit = { source: 'kit', fixed: true, sidebar: true, modes: [{ id: 'autonomous' }, { id: 'plan-first' }], modeDefault: 'autonomous' };
    assert.equal(M.opencodeCommand({ dir: '~/code/app', agent: kit, choice: { mode: 'autonomous', sidebar: true, thinking: 'default' } }), 'lmdash-cli opencode ~/code/app');
    assert.equal(M.opencodeCommand({ dir: '/home/u/my app', agent: kit, choice: { mode: 'plan-first', sidebar: false, thinking: 'high' } }),
        "lmdash-cli opencode '/home/u/my app' --mode plan-first --no-sidebar --think high");
    const lab = { source: 'config', fixed: false, defaults: { driver: true, prompt: true, sidebar: true } };
    assert.equal(M.opencodeCommand({ dir: '', agent: lab, choice: { driver: false, prompt: true, sidebar: true } }), 'lmdash-cli opencode --no-driver');
    assert.equal(M.opencodeCommand({ dir: "it's", agent: lab, choice: {} }), "lmdash-cli opencode 'it'\\''s'");
});

test('agentChatSettings: what the agent chat (ui/occhat) gets from the Simple choices', async () => {
    const M = await load();
    const kit = { source: 'kit', fixed: true, sidebar: true, modes: [{ id: 'autonomous' }], modeDefault: 'autonomous' };
    assert.deepEqual(M.agentChatSettings({ prior: { permissions: 'ask', dir: '/old' }, dir: '/home/u/app', agent: kit, choice: { mode: 'plan-first' } }),
        { permissions: 'ask', dir: '/home/u/app', driver: true, prompt: true, mode: 'plan-first' });
    const lab = { source: 'config', fixed: false, defaults: { driver: true, prompt: true, sidebar: false } };
    assert.deepEqual(M.agentChatSettings({ prior: {}, dir: '/w', agent: lab, choice: { driver: false } }), { dir: '/w', driver: false, prompt: true });
});

test('savedRows: every saved config with its model, context, last use and whether it runs here', async () => {
    const M = await load();
    const now = Date.UTC(2026, 11, 2, 12);
    const rows = M.savedRows([
        { name: 'b-97k', model: 'Ternary-Bonsai-2.5-27B-PTQ1_0', ctx: 97280, ctxText: '95k', lastLoadedAt: now - 2 * 86400000, runnable: true, tag: 'kit', engine: 'llama' },
        { name: 'flash', model: 'flash', ctxText: null, lastLoadedAt: null, runnable: false, reason: 'Needs 2x RX 7900 XTX.', engine: 'strata' },
    ], now);
    assert.deepEqual(rows.map((r) => r.meta), ['Ternary-Bonsai-2.5-27B-PTQ1_0 · 97,280 tokens · used 2d ago · tested on the kit', 'Strata · never used']);
    assert.equal(rows[1].note, "can't run here: Needs 2x RX 7900 XTX.");
});

test('the page: index.html loads the Simple launcher; script.js hands it the Advanced form (one start path) and the status stream', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /<script type="module" src="\.\/ui\/simplelaunch\/index\.js"><\/script>/);
    const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    assert.match(js, /window\.LaunchForm = \{/);
    assert.match(js, /document\.getElementById\('btn-start-server'\)\.addEventListener\('click', \(\) => \{ startLaunchFromForm\(\); \}\);/);
    assert.match(js, /new CustomEvent\('lmdash:state', \{ detail: data \}\)/);
    // the stream's first frame can come before the module boots: the panel starts from the page's last one
    assert.match(js, /lastState: \(\) => lastSseFrame,/);
    const ui = fs.readFileSync(path.join(__dirname, '..', 'ui', 'simplelaunch', 'index.js'), 'utf8');
    assert.ok(!/fetch\(['"]\/api\/start/.test(ui), 'the Simple panel never posts /api/start itself: it goes through LaunchForm.start');
    assert.match(ui, /const F = window\.LaunchForm;[\s\S]*await F\.start\(\)/, 'it starts through the Advanced form');
    assert.match(ui, /window\.LaunchForm\.lastState\(\)/, 'it starts from the state the page already has');
    // a kit-engine profile has no Advanced form: it goes through the same start request and confirms, with its config
    assert.match(js, /startProfileAs: async \(name, overrides(?:, \{ fromChat = false \} = \{\})?\) =>/);
    assert.match(js, /function postLaunch\(config, risk(?:, \{ fromChat = false \} = \{\})?\)/);
    assert.match(ui, /F\.startProfileAs\(name, /);
});

// Kyle 12-07: "Simple launcher = preset configs first; model/context/thinking collapsed by default; while a model runs
// only Kill + the running config show, the rest collapsed so chat history/tabs get the space".
test('panelLayout: idle shows the saved configs first (open) and the model picker folded; a running model shows only its status and Kill', async () => {
    const M = await load();
    const idle = M.progress(null, { state: 'stopped' }, 0);
    let L = M.panelLayout({ frame: { state: 'stopped' }, prog: idle });
    assert.equal(L.active, false);
    assert.equal(L.kill, false);
    assert.deepEqual(L.parts, ['status', 'saved', 'picker'], 'the saved configs come before the model picker');
    assert.deepEqual(L.open, { saved: true, picker: false, others: false }, 'the picker is folded unless this browser opened it');
    assert.equal(M.panelLayout({ frame: { state: 'stopped' }, prog: idle, open: { picker: true } }).open.picker, true, 'the browser\'s own choice');
    // nothing heard yet (no frame): idle
    assert.equal(M.panelLayout({ frame: null, prog: idle }).active, false);
    // a server this dashboard did not start (frame stopped, `external` set) is not running here: Kill cannot stop it
    L = M.panelLayout({ frame: { state: 'stopped', external: { port: 8080, model: 'x.gguf' } }, prog: idle });
    assert.equal(L.active, false);
    assert.equal(L.kill, false);
    // the page opened while a model is up: running, though this panel started nothing
    L = M.panelLayout({ frame: { state: 'ready', model: 'x.gguf' }, prog: idle });
    assert.equal(L.active, true);
    assert.equal(L.kill, true);
    assert.deepEqual(L.parts, ['status', 'others'], 'only the status (with Kill); the rest in one fold');
    assert.equal(L.open.others, false, '"Other configs" starts folded');
    // Start just clicked: the stream has not moved yet -- running, but nothing to kill yet
    L = M.panelLayout({ frame: { state: 'stopped' }, prog: M.started(idle, 'b-97k', 1) });
    assert.equal(L.active, true);
    assert.equal(L.kill, false);
    assert.deepEqual(L.parts, ['status', 'others']);
    // starting / loading: Kill shows; stopping: on its way down, no Kill
    for (const s of ['starting', 'loading']) assert.equal(M.panelLayout({ frame: { state: s }, prog: M.progress(idle, { state: s }, 1) }).kill, true, s);
    L = M.panelLayout({ frame: { state: 'stopping' }, prog: M.progress(idle, { state: 'stopping' }, 1) });
    assert.equal(L.active, true);
    assert.equal(L.kill, false);
    // a failed start: idle again, the failure on top, the saved configs open below it
    const failed = M.refused(M.started(idle, 'x', 1), 'Not started');
    L = M.panelLayout({ frame: { state: 'stopped' }, prog: failed });
    assert.equal(L.active, false);
    assert.deepEqual(L.parts, ['status', 'saved', 'picker']);
    // the panel's heading says which it is
    assert.equal(M.panelLayout({ frame: { state: 'stopped' }, prog: idle }).title, 'Start a model');
    assert.equal(M.panelLayout({ frame: { state: 'ready' }, prog: idle }).title, 'Running model');
});

test('panelLayout folds: a start folds "Other configs" shut, redraws while it runs keep what was opened, a stop opens the saved configs again', async () => {
    const M = await load();
    const idle = M.progress(null, { state: 'stopped' }, 0);
    const up = M.progress(idle, { state: 'loading' }, 1);
    const ready = M.progress(up, { state: 'ready' }, 2);
    // idle -> running: "Other configs" shut, whatever it was before
    let L = M.panelLayout({ frame: { state: 'loading' }, prog: up, wasActive: false, open: { saved: true, picker: true, others: true } });
    assert.equal(L.open.others, false);
    assert.equal(L.open.picker, true, 'the picker keeps this browser\'s choice inside the fold');
    // loading -> ready: the same run; the fold stays as the user left it
    L = M.panelLayout({ frame: { state: 'ready' }, prog: ready, wasActive: true, open: { ...L.open, others: true } });
    assert.equal(L.open.others, true);
    // running -> stopped: the saved configs come back open, even when they were folded
    L = M.panelLayout({ frame: { state: 'stopped' }, prog: M.progress(ready, { state: 'stopped' }, 3), wasActive: true, open: { saved: false, picker: false, others: true } });
    assert.equal(L.active, false);
    assert.equal(L.open.saved, true);
    assert.equal(L.open.others, false);
    // idle redraws keep a fold the user shut
    L = M.panelLayout({ frame: { state: 'stopped' }, prog: idle, wasActive: false, open: { saved: false, picker: true } });
    assert.deepEqual(L.open, { saved: false, picker: true, others: false });
});

test('runningNames: the running model\'s file name and the config it was started as (when this panel started it)', async () => {
    const M = await load();
    assert.deepEqual(M.runningNames({ profile: 'b-97k', model: '/w/models/Qwen4-35B.gguf' }, { state: 'ready' }), { model: 'Qwen4-35B.gguf', config: 'b-97k' });
    assert.deepEqual(M.runningNames({ profile: null }, { state: 'loading', model: '/w/a.gguf' }), { model: 'a.gguf', config: null }, 'the frame\'s model when the panel has none');
    assert.deepEqual(M.runningNames(null, null), { model: '', config: null });
});

test('the Simple panel draws the layout: saved configs before the picker fold, Kill beside the running status, the ids other code uses', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'ui', 'simplelaunch', 'index.js'), 'utf8');
    assert.match(ui, /panelLayout\(\{ frame: lastFrame, prog/);
    for (const id of ['sl-start', 'sl-stop', 'sl-status', 'sl-saved', 'sl-model', 'sl-variant', 'sl-thinking', 'sl-pick', 'sl-others']) assert.match(ui, new RegExp(`(id: |fold\\()'${id}'`), id);
    assert.match(ui, /id: 'sl-stop', text: 'Kill'/, 'the same word as Advanced\'s Kill button');
    assert.match(ui, /'launch\.simple\.pickerOpen'/, 'the picker fold is remembered by this browser');
    assert.ok(!/Stop it first/.test(ui), 'disabled Starts say Kill, as the button does');
});

// Kyle: "...the rest collapsed so chat history/tabs get the space" -- the list under the launcher must grow into it, not
// only move up: while a model runs the panel marks the body, and in Simple mode the Chat history list loses its 12rem cap.
test('while a model runs, the Chat history list below the Simple panel takes the room it frees', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'ui', 'simplelaunch', 'index.js'), 'utf8');
    assert.match(ui, /document\.body\.toggleAttribute\('data-launch-running', !!L\.active\)/);
    assert.match(ui, /body\[data-launch-mode="simple"\]\[data-launch-running\] #history-list\{max-height:none/);
});
