'use strict';
// opencode on a model server LM-Dash runs (lib/occonfig.js, 2026-12-01): the config the CLI launcher, the CLI chat runner
// and the dashboard's session manager write for opencode. The lab's rules: the window is the server's per-slot context,
// output = context (no per-response cap, plus OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX), compaction.reserved 22528, the
// driver B2 (0.4.4-cb2, focus mode, subagent tool off) and its prompt (cand-1201b2, stripped as the harness strips it).
// Temp files only; nothing is started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../lib/occonfig.js');

function labHome() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occonfig-home-'));
    // what an owner names in dashboard.config.json "opencode" (nothing is assumed about where these live)
    const p = C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/b2-prompt.md',
        sidebar: '~/plug/driver-tui.tsx', docsPlugin: '~/plug/offline-webfetch.js', driverVersion: '0.4.4-cb2' });
    const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    put(p.driver, '// opencode-task-driver 0.4.4-cb2 -- built from src/core.js (source sha256 abc). Do not edit.\nexport default {}\n');
    put(p.systemPromptPlugin, '// system prompt plugin\n');
    put(p.prompt, '﻿\n  You are a coding agent.\n\nWork well.\n\n');
    put(p.prompt.replace(/\.md$/, '.json'), JSON.stringify({ continue_text: 'Continue with the task.' }));
    put(p.sidebar, '/** sidebar */\n');
    put(p.docsPlugin, 'const VERSION = "1.0";\n');
    return { home, p };
}
const TARGET = { baseURL: 'http://127.0.0.1:8095/v1', port: 8095, ctx: 131072, model: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', engine: 'llama' };

test('ownServerPort follows server4.js portFromLaunchCommand: launchConfig.port, --port, 8095 for Strata, else 8080', () => {
    assert.strictEqual(C.ownServerPort({ port: 9001 }, 'x --port 8080'), 9001);
    assert.strictEqual(C.ownServerPort({}, '/x/llama-server -m a.gguf --port 8123 -c 4096'), 8123);
    assert.strictEqual(C.ownServerPort({}, '/x/llama-server --port=8124'), 8124);
    assert.strictEqual(C.ownServerPort({ engine: 'strata' }, 'bash queue-serve.sh cfg.json'), 8095);
    assert.strictEqual(C.ownServerPort(null, '/s/queue-serve.sh x'), 8095);
    assert.strictEqual(C.ownServerPort(null, '/x/llama-server -m a.gguf'), 8080);
});

test('ctxFromLaunch: launchConfig.ctx, else -c / --ctx-size in the command; null when unknown', () => {
    assert.strictEqual(C.ctxFromLaunch({ ctx: 65536 }, '-c 4096'), 65536);
    assert.strictEqual(C.ctxFromLaunch({}, 'llama-server -m a.gguf -c 32768 --port 1'), 32768);
    assert.strictEqual(C.ctxFromLaunch({}, 'llama-server --ctx-size 262144'), 262144);
    assert.strictEqual(C.ctxFromLaunch({}, 'llama-server'), null);
});

test('slotCtx reads a /props body the way the harness does (default_generation_settings.n_ctx, then n_ctx)', () => {
    assert.strictEqual(C.slotCtx({ default_generation_settings: { n_ctx: 131072 }, n_ctx: 262144 }), 131072);
    assert.strictEqual(C.slotCtx({ n_ctx: 8192 }), 8192);
    assert.strictEqual(C.slotCtx(null), null);
    assert.strictEqual(C.slotCtx({}), null);
});

test('modelKey is neutral (no gpt/claude/o3/gemini-/kimi: opencode would switch to another built-in prompt)', () => {
    assert.strictEqual(C.modelKey(131072), 'lldash-128k');
    assert.strictEqual(C.modelKey(32768), 'lldash-32k');
    for (const s of C.PROMPT_SWITCH) assert.ok(!C.modelKey(131072).includes(s));
});

test('thinkingKwargs: the same chat_template_kwargs the raw chat sends; default sends nothing', () => {
    assert.deepStrictEqual(C.thinkingKwargs('off'), { enable_thinking: false, reasoning_effort: 'off' }, 'never a conflict with a server-side --reasoning-effort (Qwen4\'s template raises)');
    assert.deepStrictEqual(C.thinkingKwargs('xhigh'), { enable_thinking: true, reasoning_effort: 'xhigh' });
    assert.strictEqual(C.thinkingKwargs('default'), null);
    assert.throws(() => C.thinkingKwargs('max'), /thinking/);
});

test('buildConfig: window = server context, output = context, reserve 22528, model + small_model on our provider', () => {
    const { p } = labHome();
    const cfg = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false }, paths: p });
    assert.strictEqual(cfg.model, 'lldash/lldash-128k');
    assert.strictEqual(cfg.small_model, 'lldash/lldash-128k', 'title/summary requests never fall back to the global model (the lab port 8080)');
    const prov = cfg.provider.lldash;
    assert.strictEqual(prov.npm, '@ai-sdk/openai-compatible');
    assert.strictEqual(prov.options.baseURL, 'http://127.0.0.1:8095/v1');
    assert.strictEqual(prov.options.headerTimeout, 3600000);
    const m = prov.models['lldash-128k'];
    assert.deepStrictEqual(m.limit, { context: 131072, input: 131072, output: 131072 });
    assert.match(m.name, /Qwen3\.8-27B-UD-Q4_K_XL/);
    assert.deepStrictEqual(cfg.compaction, { reserved: 22528 });
    assert.strictEqual(C.compactsAt(cfg), 131072 - 22528);
    assert.ok(!('plugin' in cfg) || cfg.plugin.length === 0);
    assert.ok(!('permission' in cfg), 'permissions "config": inherit the user\'s opencode config');
    assert.ok(!('tools' in cfg));
});

test('buildConfig: a window override, a reserve override and the agent mode', () => {
    const { p } = labHome();
    const cfg = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, window: 100000, reserved: 16384, agent: 'plan' }, paths: p });
    assert.deepStrictEqual(cfg.provider.lldash.models['lldash-100k'].limit, { context: 100000, input: 100000, output: 100000 });
    assert.strictEqual(cfg.compaction.reserved, 16384);
    assert.strictEqual(cfg.default_agent, 'plan');
    assert.throws(() => C.buildConfig({ target: TARGET, settings: { window: 200000 }, paths: p }), /larger than the server/);
});

test('buildConfig aliases standard lldash-*k keys onto the live model entry so switching 128k <-> 256k sessions never throws ProviderModelNotFoundError', () => {
    const { p } = labHome();
    const cfg = C.buildConfig({ target: { ...TARGET, ctx: 262144 }, settings: { driver: false, prompt: false }, paths: p });
    assert.strictEqual(cfg.model, 'lldash/lldash-256k');
    assert.strictEqual(Object.keys(cfg.provider.lldash.models)[0], 'lldash-256k');
    assert.deepStrictEqual(cfg.provider.lldash.models['lldash-128k'].limit, { context: 262144, input: 262144, output: 262144 });
    assert.strictEqual(C.compactsAt(cfg), 262144 - 22528);
});

test('buildConfig: thinking -- every level is a variant, and the chosen level is the base options', () => {
    const { p } = labHome();
    const tui = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, thinking: 'low' }, paths: p, mode: 'tui' });
    const m = tui.provider.lldash.models['lldash-128k'];
    assert.deepStrictEqual(m.options, { chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'low' } });
    assert.deepStrictEqual(Object.keys(m.variants), ['off', 'low', 'medium', 'high', 'xhigh'], 'off first: opencode gives the title request the first variant when there is no base level');
    assert.deepStrictEqual(m.variants.off, { chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' } });
    assert.ok(!('reasoningEffort' in m.options), 'one knob only: chat_template_kwargs');
    const serve = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, thinking: 'low' }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(serve.provider.lldash.models['lldash-128k'].options, { chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'low' } },
        'serve too: the task driver\'s follow-up turns name no variant and go out with the base options');
    const dflt = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false }, paths: p, mode: 'tui' });
    assert.ok(!dflt.provider.lldash.models['lldash-128k'].options, 'default: the server template decides');
});

test('buildConfig: driver B2 + prompt -- plugin order prompt, driver, docs; subagent tool off; no continueText beside the driver', () => {
    const { p } = labHome();
    const cfg = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: true, docs: true }, paths: p, promptFile: '/run/x/system-prompt.md' });
    assert.deepStrictEqual(cfg.plugin, [
        ['file://' + p.systemPromptPlugin, { file: '/run/x/system-prompt.md' }],
        ['file://' + p.driver, { mode: 'focus' }],
        ['file://' + p.docsPlugin, {}],
    ]);
    assert.deepStrictEqual(cfg.tools, { task: false });
    assert.strictEqual(cfg.permission.task, 'deny');
    assert.strictEqual(Object.keys(cfg.permission).pop(), 'task', 'task last: opencode takes the last matching rule');

    // In serve mode (dashboard chats), subagent `task` tool is ALWAYS denied even if driver is off
    const srv = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, permissions: 'allow' }, paths: p, mode: 'serve' });
    assert.strictEqual(srv.tools.task, false);
    assert.strictEqual(srv.tools.question, false);
    assert.strictEqual(srv.permission.task, 'deny');
    assert.strictEqual(srv.permission.question, 'deny');
});

test('buildConfig: prompt without the driver carries the sidecar continue text', () => {
    const { p } = labHome();
    const cfg = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: true }, paths: p, promptFile: '/run/x/p.md', continueText: 'Continue with the task.' });
    assert.deepStrictEqual(cfg.plugin, [['file://' + p.systemPromptPlugin, { file: '/run/x/p.md', continueText: 'Continue with the task.' }]]);
    assert.ok(!('tools' in cfg));
});

test('buildConfig: permissions allow (yolo) and ask', () => {
    const { p } = labHome();
    const yolo = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false, permissions: 'allow' }, paths: p });
    assert.deepStrictEqual(yolo.permission, { '*': 'allow', task: 'deny' });
    const ask = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, permissions: 'ask' }, paths: p });
    assert.deepStrictEqual(ask.permission, { edit: 'ask', bash: 'ask', external_directory: 'ask' });
    assert.ok(!Object.keys(ask.permission).includes('*'), 'no catch-all after the asks: the last matching rule wins');
    assert.throws(() => C.buildConfig({ target: TARGET, settings: { permissions: 'maybe' }, paths: p }), /permissions/);
});

test('buildTuiConfig: the sidebar, with opencode\'s Todo panel hidden only on the tested opencode', () => {
    const { p } = labHome();
    const same = C.buildTuiConfig({ paths: p, ocVersion: C.TESTED_OPENCODE });
    assert.deepStrictEqual(same.plugin, [['file://' + p.sidebar, {}]]);
    assert.deepStrictEqual(same.plugin_enabled, { 'internal:sidebar-todo': false });
    const newer = C.buildTuiConfig({ paths: p, ocVersion: '1.19.0' });
    assert.ok(!('plugin_enabled' in newer));
});

test('promptText strips a BOM and the surrounding whitespace, as the harness does; the sidecar gives the continue text', () => {
    const { p } = labHome();
    const pr = C.promptText(p.prompt);
    assert.strictEqual(pr.text, 'You are a coding agent.\n\nWork well.');
    assert.strictEqual(pr.continueText, 'Continue with the task.');
});

test('driverVersion reads the build header; checkPaths refuses a missing or wrong driver before anything starts', () => {
    const { p } = labHome();
    assert.strictEqual(C.driverVersion(p.driver), '0.4.4-cb2');
    assert.deepStrictEqual(C.checkPaths({ driver: true, prompt: true, docs: true, sidebar: true }, p), []);
    fs.writeFileSync(p.driver, '// opencode-task-driver 0.4.3-2 -- built\n');
    assert.match(C.checkPaths({ driver: true }, p).join('\n'), /0\.4\.3-2.*0\.4\.4-cb2/);
    fs.rmSync(p.prompt);
    assert.match(C.checkPaths({ driver: false, prompt: true }, p).join('\n'), /prompt/);
    assert.deepStrictEqual(C.checkPaths({ driver: false, prompt: false }, p), []);
});

test('prepareLaunch writes a per-launch dir (config, prompt copy, tui) and returns the env opencode needs', () => {
    const { home, p } = labHome();
    const base = path.join(home, 'launches');
    const r = C.prepareLaunch({ base, target: TARGET, settings: { driver: true, prompt: true, sidebar: true, thinking: 'medium' }, paths: p, mode: 'tui', ocVersion: C.TESTED_OPENCODE, env: { PATH: '/bin', OPENCODE_TASK_DRIVER: 'off', OPENCODE_CONFIG: '/old.json' } });
    assert.ok(r.dir.startsWith(base));
    const cfg = JSON.parse(fs.readFileSync(path.join(r.dir, 'opencode.json'), 'utf8'));
    assert.deepStrictEqual(cfg, r.config);
    assert.strictEqual(fs.readFileSync(path.join(r.dir, 'system-prompt.md'), 'utf8'), 'You are a coding agent.\n\nWork well.');
    assert.strictEqual(cfg.plugin[0][1].file, path.join(r.dir, 'system-prompt.md'));
    assert.deepStrictEqual(JSON.parse(r.env.OPENCODE_CONFIG_CONTENT), cfg, 'the config goes in as OPENCODE_CONFIG_CONTENT: it outranks a project opencode.json');
    assert.strictEqual(r.env.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX, '1048576', 'opencode caps a response at 32000 without it');
    assert.strictEqual(r.env.OPENCODE_TUI_CONFIG, path.join(r.dir, 'tui.json'));
    assert.ok(!('OPENCODE_TASK_DRIVER' in r.env), 'the plugin\'s own env override: the option decides');
    assert.ok(!('OPENCODE_CONFIG' in r.env), 'one config source only (a second copy would load the plugins twice)');
    assert.strictEqual(r.env.PATH, '/bin');
    assert.ok(fs.statSync(path.join(r.dir, 'opencode.json')).mode & 0o600);
});

test('prepareLaunch: no sidebar when the driver is off, or when the user set OPENCODE_TUI_CONFIG; old launch dirs are pruned', () => {
    const { home, p } = labHome();
    const base = path.join(home, 'launches');
    const off = C.prepareLaunch({ base, target: TARGET, settings: { driver: false, prompt: false, sidebar: true }, paths: p, mode: 'tui', env: {} });
    assert.ok(!('OPENCODE_TUI_CONFIG' in off.env));
    const own = C.prepareLaunch({ base, target: TARGET, settings: { driver: true, prompt: false, sidebar: true }, paths: p, mode: 'tui', env: { OPENCODE_TUI_CONFIG: '/mine.json' } });
    assert.strictEqual(own.env.OPENCODE_TUI_CONFIG, '/mine.json');
    for (let i = 0; i < 25; i++) C.prepareLaunch({ base, target: TARGET, settings: { driver: false, prompt: false }, paths: p, mode: 'tui', env: {}, keep: 20 });
    assert.ok(fs.readdirSync(base).length <= 20);
});

test('settings: normalizeSettings fills the lab defaults and rejects what opencode would not take', () => {
    const s = C.normalizeSettings({});
    assert.deepStrictEqual(s, { thinking: 'default', driver: true, prompt: true, sidebar: true, docs: false, permissions: 'config', reserved: 22528, window: null, agent: 'build', mode: null, edgeCheck: true, improveCheck: true });
    assert.strictEqual(C.normalizeSettings({ permissions: 'allow' }, { permissions: 'ask' }).permissions, 'allow');
    assert.strictEqual(C.normalizeSettings({}, { permissions: 'allow' }).permissions, 'allow');
    assert.throws(() => C.normalizeSettings({ reserved: -1 }), /reserved/);
    assert.throws(() => C.normalizeSettings({ agent: 'rm' }), /agent/);
    assert.throws(() => C.normalizeSettings({ thinking: 'max' }), /thinking/);
});

test('isLoopbackUrl: opencode must reach the model on this machine', () => {
    assert.ok(C.isLoopbackUrl('http://localhost:3000'));
    assert.ok(C.isLoopbackUrl('http://127.0.0.1:3000/'));
    assert.ok(C.isLoopbackUrl('http://[::1]:3000'));
    assert.ok(!C.isLoopbackUrl('https://ai.example.dev'));
    assert.ok(!C.isLoopbackUrl('nonsense'));
});

test('recent dirs: newest first, unique, capped', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occonfig-recent-'));
    const f = path.join(home, 'state.json');
    C.rememberDir(f, '/a'); C.rememberDir(f, '/b'); C.rememberDir(f, '/a');
    assert.deepStrictEqual(C.recentDirs(f), ['/a', '/b']);
    for (let i = 0; i < 15; i++) C.rememberDir(f, `/d${i}`);
    assert.strictEqual(C.recentDirs(f).length, 10);
    assert.deepStrictEqual(C.recentDirs(path.join(home, 'none.json')), []);
});

test('agentPaths: nothing assumed -- no plugin, prompt or sidebar unless the config names it; ~ is the home folder', () => {
    const p = C.agentPaths('/home/u', {});
    for (const k of ['driver', 'systemPromptPlugin', 'prompt', 'sidebar', 'docsPlugin', 'driverVersion', 'bin']) assert.strictEqual(p[k], null, k);
    assert.strictEqual(C.agentPaths('/home/u', { driver: '~/x/d.js' }).driver, '/home/u/x/d.js');
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'occonfig.js'), 'utf8');
    assert.ok(!/['"]code['"]|codebench|cand1201|\/home\//.test(src.replace(/^\s*\/\/.*$/gm, '')), 'no lab path in the code');
});

test('availableDefaults: driver / prompt / sidebar on only where their files are configured; a plain opencode otherwise', () => {
    const { home, p } = labHome();
    assert.deepStrictEqual(C.availableDefaults(p), { driver: true, prompt: true, sidebar: true });
    assert.deepStrictEqual(C.availableDefaults(C.agentPaths(home, {})), { driver: false, prompt: false, sidebar: false });
    const plain = C.prepareLaunch({ base: path.join(home, 'l'), target: TARGET, paths: C.agentPaths(home, {}), mode: 'tui', env: {} });
    assert.ok(!plain.config.plugin, 'no plugins configured: plain opencode, and nothing refused');
});

test('the driver version is checked only when the config names one; labels come from the files, not from lab names', () => {
    const { p } = labHome();
    fs.writeFileSync(p.driver, '// opencode-task-driver 0.5.0 -- built\n');
    assert.match(C.checkPaths({ driver: true }, p).join(''), /0\.5\.0.*0\.4\.4-cb2/);
    assert.deepStrictEqual(C.checkPaths({ driver: true }, { ...p, driverVersion: null }), []);
    assert.strictEqual(C.promptLabel(p), 'b2-prompt');
    assert.strictEqual(C.driverLabel(p), 'task driver 0.5.0');
});

test('server4.js reads the agent settings from the config file itself (dashboardConfig keeps only the keys it knows)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const fn = src.slice(src.indexOf('function ocRoutes() {'), src.indexOf('function ocRoutes() {') + 1500);
    assert.match(fn, /const o = \(dashboardFile && dashboardFile\.opencode\) \|\| \{\};/);
    assert.match(fn, /allowRoots: ocSessions\.agentDirs\(dashboardFile\)/);
});

// The 8 GB kit's interaction modes (2026-12-02, the Simple launcher): kit.json's setup carries interaction-mode.js after
// the system prompt and the task driver, its 'default' option the mode llm-launch asked for. Only where a mode plugin is
// named (the kit's, or "opencode": {"modePlugin": ...}); nothing changes without one.
test('buildConfig: the interaction-mode plugin after the driver, started in the chosen mode (autonomous by default); none without the plugin', () => {
    const { p } = labHome();
    const withMode = { ...p, modePlugin: path.join(path.dirname(p.driver), 'interaction-mode.js') };
    fs.writeFileSync(withMode.modePlugin, '// interaction modes\n');
    const plain = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: true }, paths: withMode, promptFile: '/x/p.md' });
    assert.deepStrictEqual(plain.plugin.map((x) => path.basename(x[0])), ['system-prompt.js', 'opencode-task-driver.js', 'interaction-mode.js']);
    assert.deepStrictEqual(plain.plugin[2][1], { default: 'autonomous' });
    const plan = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: true, docs: true, mode: 'plan-first' }, paths: withMode, promptFile: '/x/p.md' });
    assert.deepStrictEqual(plan.plugin.map((x) => path.basename(x[0])), ['system-prompt.js', 'opencode-task-driver.js', 'interaction-mode.js', 'offline-webfetch.js']);
    assert.deepStrictEqual(plan.plugin[2][1], { default: 'plan-first' });
    const lab = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: true }, paths: p, promptFile: '/x/p.md' });
    assert.ok(!lab.plugin.some((x) => /interaction-mode/.test(x[0])), 'the lab names no mode plugin: unchanged');
    assert.throws(() => C.normalizeSettings({ mode: 'yolo' }), /mode/);
    assert.strictEqual(C.normalizeSettings({}).mode, null);
    assert.deepStrictEqual(C.checkPaths({ ...C.normalizeSettings({ mode: 'interactive' }), driver: false, prompt: false }, p), ['interaction mode asked for, but no interaction-mode plugin is configured']);
    assert.strictEqual(C.agentPaths('/h', { modePlugin: '~/m.js' }).modePlugin, '/h/m.js', 'a config can name one too');
});

test('buildConfig: serve mode disables subagent task and question tools (deny last); tui keeps them when driver is off', () => {
    const { p } = labHome();
    const serveYolo = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, permissions: 'allow' }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(serveYolo.tools, { task: false, question: false });
    assert.deepStrictEqual(serveYolo.permission, { '*': 'allow', task: 'deny', question: 'deny' });
    assert.strictEqual(Object.keys(serveYolo.permission).pop(), 'question', 'question last: beats "*": "allow"');
    const serveDriver = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false, permissions: 'allow' }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(serveDriver.tools, { task: false, question: false });
    assert.deepStrictEqual(serveDriver.permission, { '*': 'allow', task: 'deny', question: 'deny' });
    const serveCustom = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false }, paths: p, mode: 'serve', permission: { '*': 'allow', task: 'allow', question: 'allow' } });
    assert.strictEqual(serveCustom.permission.task, 'deny', 'serve mode overrides even an explicit task allow');
    assert.strictEqual(serveCustom.permission.question, 'deny', 'serve mode overrides even an explicit question allow');
    assert.strictEqual(Object.keys(serveCustom.permission).pop(), 'question');
    const tui = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false, permissions: 'allow' }, paths: p, mode: 'tui' });
    assert.ok(!tui.tools && !('question' in tui.permission), 'tui handles question interactively');
});

// 2026-12-07: the model ids a chat's session used (any window) are aliases of the live model; only lldash-<N>k ids
test('buildConfig aliases: the ids a session used become the live model too (lldash-<N>k only); the model stays the live one', () => {
    const p = C.agentPaths(os.tmpdir(), {});
    const cfg = C.buildConfig({ target: { ...TARGET, ctx: 262144 }, settings: { driver: false, prompt: false }, paths: p, aliases: ['lldash-103k', 'lldash-224k', 'gpt-4o', 'lldash-../x', null] });
    const models = cfg.provider.lldash.models;
    assert.strictEqual(cfg.model, 'lldash/lldash-256k');
    assert.strictEqual(Object.keys(models)[0], 'lldash-256k', 'the live one first (compactsAt reads the first)');
    assert.ok(models['lldash-103k'] && models['lldash-224k']);
    assert.strictEqual(models['lldash-103k'].limit.context, 262144);
    assert.ok(!models['gpt-4o'] && !models['lldash-../x'], 'nothing else');
});

test('buildConfig: the driver\'s edge check (0.4.4b) is on unless the settings turn it off; off passes edgeCheck: false (the Lab manager\'s own turns)', () => {
    const { p } = labHome();
    assert.strictEqual(C.DEFAULTS.edgeCheck, true);
    const on = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(on.plugin, [['file://' + p.driver, { mode: 'focus' }]], 'default: the driver\'s own default (on in 0.4.4b)');
    for (const v of [false, 'off', 'false', 0]) {
        const off = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false, edgeCheck: v }, paths: p, mode: 'serve' });
        assert.deepStrictEqual(off.plugin, [['file://' + p.driver, { mode: 'focus', edgeCheck: false }]], String(v));
    }
    assert.strictEqual(C.normalizeSettings({ edgeCheck: 'off' }).edgeCheck, false);
    assert.strictEqual(C.normalizeSettings({}).edgeCheck, true);
});
test('buildConfig: the driver\'s improvements line (0.4.4c) is on unless the settings turn it off; off passes improveCheck: false', () => {
    const { p } = labHome();
    assert.strictEqual(C.DEFAULTS.improveCheck, true);
    const off = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false, improveCheck: 'off' }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(off.plugin, [['file://' + p.driver, { mode: 'focus', improveCheck: false }]]);
    const both = C.buildConfig({ target: TARGET, settings: { driver: true, prompt: false, edgeCheck: false, improveCheck: false }, paths: p, mode: 'serve' });
    assert.deepStrictEqual(both.plugin, [['file://' + p.driver, { mode: 'focus', edgeCheck: false, improveCheck: false }]]);
    assert.strictEqual(C.normalizeSettings({ improveCheck: 'false' }).improveCheck, false);
});
