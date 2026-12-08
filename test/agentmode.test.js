'use strict';
// The interaction mode of the dashboard's agent chats (2026-12-08, Kyle: "Mode picker in dash yes"). On the 8 GB kit the
// interaction-mode plugin starts each opencode session in a mode -- autonomous (it takes opencode's question tool out),
// plan first or interactive (they ask). A new chat starts in the mode its owner last picked in the terminal (llm-launch
// keeps it in ~/.config/llm-launch/state.json), else autonomous; the chat keeps it until its settings change it, and a
// change to a mode that asks puts the question tool back on the session before the next turn. Without the plugin (the
// lab) chats have no mode, as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');
const SL = require('../lib/simplelaunch.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentmode-'));
const writeState = (home, st) => { fs.mkdirSync(path.join(home, '.config', 'llm-launch'), { recursive: true }); fs.writeFileSync(path.join(home, '.config', 'llm-launch', 'state.json'), JSON.stringify(st)); };

test('the terminal\'s last pick: state.json "mode", else nothing; a kit chat starts from it, else kit.json\'s default', () => {
    const home = tmp();
    assert.strictEqual(SL.lastMode(home), null, 'no state file');
    writeState(home, { mode: 'interactive', thinking: 'balanced' });
    assert.strictEqual(SL.lastMode(home), 'interactive');
    writeState(home, { mode: 'loud' });
    assert.strictEqual(SL.lastMode(home), null, 'not one of the modes');
    const kit = { modes: SL.MODES, modeDefault: 'autonomous' };
    assert.strictEqual(SL.chatModeDefault(kit, home), 'autonomous');
    writeState(home, { mode: 'plan-first' });
    assert.strictEqual(SL.chatModeDefault(kit, home), 'plan-first');
    assert.strictEqual(SL.chatModeDefault({ modes: null }, home), null, 'no interaction-mode plugin: no mode');
    assert.strictEqual(SL.chatModeDefault(null, home), null);
});

class FakeServe {
    constructor() { this.calls = []; FakeServe.all.push(this); }
    async start() { return 'http://127.0.0.1:1'; }
    subscribe() { return () => {}; }
    async createSession(dir) { this.calls.push(['session', dir]); return { id: `ses_mode${FakeServe.all.length}` }; }
    async prompt(sid, dir, text) { this.calls.push(['prompt', sid, text]); }
    async setQuestionTool(sid, dir, action) { this.calls.push(['question-tool', sid, action]); }
    async messages() { return []; }
    async abort() {}
    async stop() { this.stopped = true; }
    killNow() {}
}
FakeServe.all = [];

function setup({ modePlugin = true, mode = () => 'interactive' } = {}) {
    const home = tmp();
    const p = C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/p.md', ...(modePlugin ? { modePlugin: '~/plug/interaction-mode.js' } : {}) });
    for (const f of [p.driver, p.systemPromptPlugin, p.prompt, p.modePlugin].filter(Boolean)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '// x\n'); }
    const code = path.join(home, 'code', 'proj');
    fs.mkdirSync(code, { recursive: true });
    const m = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, sweepMs: 0, env: { PATH: '/bin', HOME: home },
        target: async () => ({ baseURL: 'http://127.0.0.1:8097/v1', port: 8097, ctx: 65536, model: '/m/q.gguf', engine: 'llama' }), modeDefault: mode });
    return { home, code, m };
}

test('info(): the modes offered and a new chat\'s mode (the terminal\'s pick) where the interaction-mode plugin is named', () => {
    const { m } = setup({ mode: () => 'plan-first' });
    const i = m.info();
    assert.deepStrictEqual(i.modes.map((x) => x.id), ['autonomous', 'plan-first', 'interactive']);
    assert.ok(i.modes.every((x) => x.label && typeof x.note === 'string'), 'each with its words');
    assert.strictEqual(i.defaults.mode, 'plan-first');
    const lab = setup({ modePlugin: false }).m.info();
    assert.strictEqual(lab.modes, undefined, 'the lab: no modes');
    assert.strictEqual(lab.defaults.mode, null);
});

test('a new chat keeps the mode it started in; one asked for is honoured; the lab\'s chats have none', async () => {
    let pick = 'interactive';
    const { m, code } = setup({ mode: () => pick });
    const a = await m.open({ dir: code, settings: {} });
    assert.strictEqual(a.settings.mode, 'interactive', 'the terminal\'s last pick');
    pick = 'autonomous';
    assert.strictEqual(m.get(a.id).settings.mode, 'interactive', 'kept when the terminal\'s pick changes later');
    const b = await m.open({ dir: code, settings: { mode: 'plan-first' } });
    assert.strictEqual(b.settings.mode, 'plan-first');
    const lab = setup({ modePlugin: false });
    assert.strictEqual((await lab.m.open({ dir: lab.code, settings: {} })).settings.mode, null);
});

test('the plugin starts with the chat\'s mode (its default option)', () => {
    const home = tmp();
    const p = C.agentPaths(home, { modePlugin: '~/plug/interaction-mode.js' });
    for (const mode of ['autonomous', 'interactive']) {
        const cfg = C.buildConfig({ target: { baseURL: 'http://x/v1', ctx: 65536, model: 'm' }, settings: { mode, driver: false, prompt: false }, paths: p, mode: 'serve', questions: true });
        const entry = cfg.plugin.find((x) => /interaction-mode\.js$/.test(x[0]));
        assert.deepStrictEqual(entry[1], { default: mode });
        assert.notStrictEqual(cfg.permission && cfg.permission.question, 'deny', 'the dashboard never denies it: the plugin decides by mode');
    }
});

test('switched to a mode that asks: the session gets the question tool back before its next turn (once); to autonomous: left to the plugin', async () => {
    FakeServe.all = [];
    const { m, code } = setup({ mode: () => 'autonomous' });
    const c = await m.open({ dir: code, settings: {} });
    await m.prompt(c.id, 'first');
    const calls = () => FakeServe.all.flatMap((s) => s.calls);
    assert.ok(!calls().some((x) => x[0] === 'question-tool'), 'autonomous from the start: nothing to put back');
    m.get(c.id).turn = false; m.get(c.id).state.busy = false;
    await m.update(c.id, { mode: 'interactive' });
    await m.prompt(c.id, 'second');
    const qt = calls().filter((x) => x[0] === 'question-tool');
    assert.deepStrictEqual(qt, [['question-tool', m.get(c.id).sessionID, 'allow']]);
    const promptIdx = calls().findIndex((x) => x[0] === 'prompt' && x[2] === 'second');
    assert.ok(calls().findIndex((x) => x[0] === 'question-tool') < promptIdx, 'before the turn');
    m.get(c.id).turn = false; m.get(c.id).state.busy = false;
    await m.prompt(c.id, 'third');
    assert.strictEqual(calls().filter((x) => x[0] === 'question-tool').length, 1, 'once');
    m.get(c.id).turn = false; m.get(c.id).state.busy = false;
    await m.update(c.id, { mode: 'autonomous' });
    await m.prompt(c.id, 'fourth');
    assert.strictEqual(calls().filter((x) => x[0] === 'question-tool').length, 1, 'autonomous: the plugin takes it out itself');
});
