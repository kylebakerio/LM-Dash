'use strict';
// lib/simplelaunch.js (2026-12-02, Kyle: "the engine launching interface should be updated to have the simple equivalent
// of the current launch script she has been using, and an 'advanced' mode that switches to the full launch gui ... the
// simple mode should allow selecting existing configs"). What the Simple launcher shows, from what is on this machine:
//   - the 8 GB kit (llm-launch.py's folder): found by dashboard.config.json launcher.kit, LMDASH_KIT_DIR, or the
//     llm-launch wrapper install-lmdash.sh writes; read for the agent setup only (kit.json: plugins checked by sha256,
//     the sidebar, the interaction modes) -- the tested MODELS are the profiles make-profiles.py wrote ("llm-launch preset")
//   - the model menu: those kit presets, profiles marked tested, then the most recently used, grouped by model; a model's
//     variants (its sibling profiles) are the context choice, never a changed ctx
//   - the saved configs: every profile, most recently used first
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../lib/simplelaunch');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'simplelaunch-')); }

// A kit folder like the 8 GB kit's: kit.json + plugins/ + prompts/, the files' checksums in kit.json.
function makeKit(dir, { tamper = null, noMode = false, sidebar = true } = {}) {
    const files = {
        'plugins/system-prompt.js': '// system prompt plugin\n',
        'plugins/opencode-task-driver-0.4.4-cb2.js': '// opencode-task-driver 0.4.4-cb2\n',
        'plugins/interaction-mode.js': '// interaction modes\n',
        'plugins/driver-tui-0.2.0.tsx': '// sidebar\n',
        'prompts/v1-3-b2.md': 'You are a careful coding agent.',
    };
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    const plugins = [
        { name: 'system prompt v1.3-B2', file: 'plugins/system-prompt.js', sha256: sha(files['plugins/system-prompt.js']), prompt_sha256: sha(files['prompts/v1-3-b2.md']), options: { file: '{kit}/prompts/v1-3-b2.md' } },
        { name: 'task driver 0.4.4-cb2 (B2)', file: 'plugins/opencode-task-driver-0.4.4-cb2.js', sha256: sha(files['plugins/opencode-task-driver-0.4.4-cb2.js']), options: { mode: 'focus' } },
    ];
    if (!noMode) plugins.push({ name: 'interaction modes', file: 'plugins/interaction-mode.js', sha256: sha(files['plugins/interaction-mode.js']), untested: true, options: { default: 'autonomous' } });
    const kit = { setup: 'task driver 0.4.4-cb2 (B2)', setup_version: 4, opencode: '1.18.34', setups: [{ id: 'task-driver', default: true, name: 'task driver 0.4.4-cb2 (B2)', plugins }],
        opencode_config: { compaction: { reserved: 22528 } } };
    if (sidebar) kit.sidebar = { name: 'task driver sidebar 0.2.0', file: 'plugins/driver-tui-0.2.0.tsx', sha256: sha(files['plugins/driver-tui-0.2.0.tsx']), options: {}, hides: ['internal:sidebar-todo'] };
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit, null, 2));
    if (tamper) fs.appendFileSync(path.join(dir, tamper), '// changed\n');
    return dir;
}

// ---------------------------------------------------------------- finding the kit
test('findKit: dashboard.config.json launcher.kit first, then LMDASH_KIT_DIR (or the older LLDASH_KIT_DIR), then the llm-launch wrapper; each must hold a kit.json', () => {
    const home = tmp();
    const a = makeKit(path.join(home, 'kit-a')), b = makeKit(path.join(home, 'kit-b')), c = makeKit(path.join(home, 'kit-c'));
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    // install-lmdash.sh's wrapper, as it writes it
    fs.writeFileSync(path.join(home, '.local', 'bin', 'llm-launch'), `#!/usr/bin/env bash\nexec python3 "${c}/llm-launch.py" "$@"\n`);
    assert.equal(S.findKit({ config: { launcher: { kit: '~/kit-a' } }, env: { LLDASH_KIT_DIR: b }, home }), a);
    assert.equal(S.findKit({ config: {}, env: { LMDASH_KIT_DIR: b }, home }), b);
    assert.equal(S.findKit({ config: {}, env: { LLDASH_KIT_DIR: b }, home }), b, 'the name before LM-Dash (an llm-launch from before 12-08 sets it)');
    assert.equal(S.findKit({ config: {}, env: { LMDASH_KIT_DIR: a, LLDASH_KIT_DIR: b }, home }), a, 'the new name wins');
    assert.equal(S.findKit({ config: {}, env: {}, home }), c, 'the wrapper names the kit folder');
    // a named folder without kit.json is no kit (and nothing further down is guessed instead)
    assert.equal(S.findKit({ config: { launcher: { kit: path.join(home, 'nothing') } }, env: {}, home }), null);
    // launcher.kit false: never look
    assert.equal(S.findKit({ config: { launcher: { kit: false } }, env: { LLDASH_KIT_DIR: b }, home }), null);
    // no wrapper, nothing named: none (the lab)
    assert.equal(S.findKit({ config: {}, env: {}, home: tmp() }), null);
});

// ---------------------------------------------------------------- reading it
test('readKit: the setup, its plugins by role with each file checked against kit.json, the sidebar, the interaction modes', () => {
    const dir = makeKit(tmp());
    const k = S.readKit(dir, { home: tmp() });
    assert.equal(k.setup, 'task driver 0.4.4-cb2 (B2)');
    assert.equal(k.opencode, '1.18.34');
    assert.equal(k.reserved, 22528);
    assert.deepEqual(k.problems, []);
    assert.equal(k.paths.driver, path.join(dir, 'plugins/opencode-task-driver-0.4.4-cb2.js'));
    assert.equal(k.paths.systemPromptPlugin, path.join(dir, 'plugins/system-prompt.js'));
    assert.equal(k.paths.prompt, path.join(dir, 'prompts/v1-3-b2.md'), '{kit} in the option is the kit folder');
    assert.equal(k.paths.modePlugin, path.join(dir, 'plugins/interaction-mode.js'));
    assert.equal(k.paths.sidebar, path.join(dir, 'plugins/driver-tui-0.2.0.tsx'));
    assert.deepEqual(k.modes.map((m) => m.id), ['autonomous', 'plan-first', 'interactive']);
    assert.equal(k.modeDefault, 'autonomous');
    assert.deepEqual(k.modes.map((m) => m.untested), [false, true, true], 'plan-first and interactive are untested (the kit says so)');
});

test('readKit: a changed file is not used and is named (llm-launch\'s plugin_path rule); a kit without the mode plugin has no modes', () => {
    const k = S.readKit(makeKit(tmp(), { tamper: 'plugins/opencode-task-driver-0.4.4-cb2.js' }), { home: tmp() });
    assert.equal(k.paths.driver, null);
    assert.match(k.problems.join(' '), /task driver 0\.4\.4-cb2 \(B2\).*changed/);
    const p = S.readKit(makeKit(tmp(), { tamper: 'prompts/v1-3-b2.md' }), { home: tmp() });
    assert.equal(p.paths.prompt, null, 'the prompt is pinned by prompt_sha256');
    assert.equal(p.paths.systemPromptPlugin, null, 'no plugin without its prompt');
    const n = S.readKit(makeKit(tmp(), { noMode: true }), { home: tmp() });
    assert.equal(n.modes, null);
    assert.equal(n.paths.modePlugin, null);
});

test('readKit: a url plugin is looked for where llm-launch saves its downloads, never fetched', () => {
    const dir = makeKit(tmp());
    const home = tmp();
    const kit = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'));
    const body = '// downloaded driver\n';
    kit.setups[0].plugins[1] = { name: 'task driver (download)', url: 'https://example.invalid/x/opencode-task-driver.js', sha256: sha(body), options: { mode: 'focus' } };
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit));
    assert.equal(S.readKit(dir, { home }).paths.driver, null, 'not downloaded yet: none');
    fs.mkdirSync(path.join(home, '.config', 'llm-launch', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'llm-launch', 'plugins', 'opencode-task-driver.js'), body);
    assert.equal(S.readKit(dir, { home }).paths.driver, path.join(home, '.config', 'llm-launch', 'plugins', 'opencode-task-driver.js'));
});

test('agentPaths: configured "opencode" paths always win; the kit\'s only where the config names none', () => {
    const kit = S.readKit(makeKit(tmp()), { home: tmp() });
    const configured = { driver: '/lab/driver.js', prompt: '/lab/p.md', systemPromptPlugin: '/lab/sp.js', sidebar: null, docsPlugin: null, bin: null, driverVersion: null, modePlugin: null };
    assert.equal(S.agentPaths(configured, kit).driver, '/lab/driver.js');
    assert.equal(S.agentPaths(configured, kit).source, 'config');
    const none = { driver: null, prompt: null, systemPromptPlugin: null, sidebar: null, docsPlugin: null, bin: '/usr/bin/opencode', driverVersion: null, modePlugin: null };
    const p = S.agentPaths(none, kit);
    assert.equal(p.source, 'kit');
    assert.equal(p.driver, kit.paths.driver);
    assert.equal(p.modePlugin, kit.paths.modePlugin);
    assert.equal(p.bin, '/usr/bin/opencode', 'a configured opencode binary stays');
    assert.equal(S.agentPaths(none, null).source, 'none');
});

// ---------------------------------------------------------------- the model menu
const NOW = Date.UTC(2026, 11, 2, 12);
const DAY = 86400000;
// make-profiles.py's profiles (note "llm-launch preset"), as it names them: <model>[-mtp]-<ctx>k
const KIT_PROFILES = {
    'bonsai2.5-27b-97k': { config: { modelPath: '/home/u/models/Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', build: 'prism', ctx: 97280, cacheK: 'q4_0', cacheV: 'q4_0', note: 'llm-launch preset' }, savedAt: NOW - 9 * DAY, lastLoadedAt: null },
    'bonsai2.5-27b-mtp-50k': { config: { modelPath: '/home/u/models/Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf', build: 'prism', ctx: 50176, cacheK: 'q4_0', cacheV: 'q4_0', specType: 'draft-mtp', specDraftNMax: 3, note: 'llm-launch preset' }, savedAt: NOW - 9 * DAY, lastLoadedAt: null },
    'bonsai2-9b-262k': { config: { modelPath: '/home/u/models/Ternary-Bonsai-2-9B-PTQ1_0.gguf', build: 'prism', ctx: 262144, cacheK: 'q8_0', cacheV: 'q8_0', note: 'llm-launch preset' }, savedAt: NOW - 9 * DAY, lastLoadedAt: NOW - 2 * DAY },
    'my own': { config: { modelPath: '/home/u/models/Other-7B-Q4_K_M.gguf', build: 'prism', ctx: 32768 }, savedAt: NOW - 3 * DAY, lastLoadedAt: NOW - DAY },
    'never used': { config: { modelPath: '/home/u/models/Old-7B-Q4_K_M.gguf', build: 'prism', ctx: 8192 }, savedAt: NOW - 30 * DAY, lastLoadedAt: null },
};

test('catalog on the kit: its presets grouped by model (MTP siblings are the context choice), then recently used profiles; saved = every profile', () => {
    const c = S.buildCatalog({ profiles: KIT_PROFILES, availability: {}, now: NOW });
    assert.deepEqual(c.models.map((m) => [m.key, m.source]), [
        ['bonsai2-9b', 'kit'], ['bonsai2.5-27b', 'kit'], ['other-7b-q4_k_m.gguf', 'recent'],
    ], 'kit presets first (the most recently used first), then the recent ones; a never-used own profile is only under Saved');
    const b = c.models.find((m) => m.key === 'bonsai2.5-27b');
    assert.equal(b.label, 'Ternary-Bonsai-2.5-27B-PTQ1_0');
    assert.deepEqual(b.variants.map((v) => [v.profile, v.ctx, v.mtp]), [['bonsai2.5-27b-97k', 97280, false], ['bonsai2.5-27b-mtp-50k', 50176, true]], 'largest context first');
    assert.equal(b.defaultProfile, 'bonsai2.5-27b-97k', 'never used: MTP off at the full context (Kyle 11-28) is the default');
    assert.equal(b.variants[0].label, '97,280 tokens · MTP off · KV q4_0');
    assert.equal(b.variants[1].label, '50,176 tokens · MTP on · KV q4_0');
    assert.equal(b.variants[1].short, '50,176 tokens · MTP on', 'what fits the sidebar\'s select');
    assert.deepEqual(c.saved.map((s) => s.name), ['my own', 'bonsai2-9b-262k', 'bonsai2.5-27b-97k', 'bonsai2.5-27b-mtp-50k', 'never used'], 'most recently used first, then by name');
    assert.equal(c.saved[1].tag, 'kit');
});

test('catalog: a model\'s default variant is the one used last; none is ever made up from a changed ctx', () => {
    const p = JSON.parse(JSON.stringify(KIT_PROFILES));
    p['bonsai2.5-27b-mtp-50k'].lastLoadedAt = NOW - 3600000;
    const c = S.buildCatalog({ profiles: p, availability: {}, now: NOW });
    const b = c.models.find((m) => m.key === 'bonsai2.5-27b');
    assert.equal(b.defaultProfile, 'bonsai2.5-27b-mtp-50k');
    assert.equal(c.models[0].key, 'bonsai2.5-27b', 'and it moves up: used most recently');
    for (const m of c.models) for (const v of m.variants) assert.equal(v.ctx, p[v.profile].config.ctx);
});

test('catalog in the lab: no kit presets -> tested profiles, then the most recently used (grouped by model file); strata/hipfire profiles stand alone', () => {
    const Q4 = '/models/Qwen3.8-27B-UD-Q4_K_XL.gguf';
    const profiles = {
        'daily · Qwen3.8-27B UD-Q4_K_XL': { config: { modelPath: Q4, build: 'b', ctx: 131072, cacheK: 'q8_0', cacheV: 'q8_0' }, lastLoadedAt: NOW - 5 * DAY },
        'bench · Qwen3.8-27B UD-Q4_K_XL · 128k': { config: { modelPath: Q4, build: 'b', ctx: 131072, cacheK: 'q8_0', cacheV: 'q8_0', specType: 'draft-mtp' }, lastLoadedAt: NOW - 2 * DAY },
        'opt · 262k': { config: { modelPath: Q4, build: 'b', ctx: 262144, cacheK: 'q8_0', cacheV: 'q8_0', tested: true }, lastLoadedAt: null },
        'opt · Strata Flash-Next': { config: { engine: 'strata', strataBase: '/s/strata-iq3.json' }, lastLoadedAt: NOW - DAY },
        'opt · hipfire 27B': { config: { engine: 'hipfire', hipfire: { model: 'qwen3.8-27b-mq4', ctx: 131072 }, rawCommand: '/h/shim --bin /h/hipfire' }, lastLoadedAt: null },
    };
    const c = S.buildCatalog({ profiles, availability: { 'opt · Strata Flash-Next': { status: 'unavailable', reason: 'Needs 2x RX 7900 XTX.' } }, now: NOW });
    assert.deepEqual(c.models.map((m) => [m.label, m.source]), [['Qwen3.8-27B-UD-Q4_K_XL', 'tested'], ['opt · Strata Flash-Next', 'recent']]);
    const q = c.models[0];
    assert.deepEqual(q.variants.map((v) => v.profile), ['opt · 262k', 'bench · Qwen3.8-27B UD-Q4_K_XL · 128k', 'daily · Qwen3.8-27B UD-Q4_K_XL'],
        'a tested model brings its other (recent) variants along; largest context first, then most recently used');
    assert.equal(q.defaultProfile, 'bench · Qwen3.8-27B UD-Q4_K_XL · 128k');
    assert.equal(c.models[1].variants[0].runnable, false);
    assert.equal(c.models[1].variants[0].reason, 'Needs 2x RX 7900 XTX.');
    assert.equal(c.saved.find((s) => s.name === 'opt · hipfire 27B').engine, 'hipfire');
    assert.equal(c.saved.find((s) => s.name === 'opt · hipfire 27B').ctx, 131072);
});

test('catalog: at most `recent` recently used models; profiles with no config are skipped', () => {
    const profiles = {};
    for (let i = 0; i < 9; i++) profiles[`p${i}`] = { config: { modelPath: `/m/M${i}.gguf`, ctx: 4096 }, lastLoadedAt: NOW - i * DAY };
    profiles.broken = { config: null };
    const c = S.buildCatalog({ profiles, availability: {}, now: NOW, recent: 4 });
    assert.deepEqual(c.models.map((m) => m.label), ['M0', 'M1', 'M2', 'M3']);
    assert.equal(c.saved.length, 9);
});

test('thinking: a template that takes reasoning_effort offers the levels; enable_thinking alone (on/off) or none offers no level', () => {
    assert.deepEqual(S.thinkingFromTemplate('{% if reasoning_effort is defined %}x{% endif %}'), { levels: ['default', 'low', 'medium', 'high', 'xhigh'], default: 'default' });
    assert.equal(S.thinkingFromTemplate('{% if enable_thinking %}<think>{% endif %}'), null);
    assert.equal(S.thinkingFromTemplate(''), null);
    assert.equal(S.thinkingFromTemplate(null), null);
    const c = S.buildCatalog({ profiles: KIT_PROFILES, availability: {}, now: NOW, thinkingOf: (cfg) => (/9B/.test(cfg.modelPath) ? S.thinkingFromTemplate('reasoning_effort') : null) });
    assert.ok(c.models.find((m) => m.key === 'bonsai2-9b').thinking);
    assert.equal(c.models.find((m) => m.key === 'bonsai2.5-27b').thinking, null);
});

test('agentSummary: the kit\'s setup is fixed (driver and prompt always on), sidebar and mode offered; the lab\'s parts are switches; no paths', () => {
    const kit = S.readKit(makeKit(tmp()), { home: tmp() });
    const a = S.agentSummary({ paths: S.agentPaths(null, kit), kit });
    assert.equal(a.source, 'kit');
    assert.equal(a.fixed, true);
    assert.equal(a.setup, 'task driver 0.4.4-cb2 (B2)');
    assert.equal(a.sidebar, true);
    assert.deepEqual(a.modes.map((m) => m.id), ['autonomous', 'plan-first', 'interactive']);
    assert.ok(!JSON.stringify(a).includes(kit.dir), 'labels only, never a path');
    const lab = S.agentSummary({ paths: { driver: __filename, systemPromptPlugin: __filename, prompt: __filename, sidebar: null, source: 'config' }, kit: null });
    assert.equal(lab.fixed, false);
    assert.deepEqual(lab.defaults, { driver: true, prompt: true, sidebar: false });
    assert.equal(lab.modes, null);
    assert.equal(S.agentSummary({ paths: { source: 'none' }, kit: null }).source, 'none');
});

test('defaultMode: dashboard.config.json launcher.default when it says simple or advanced, else null (the client decides)', () => {
    assert.equal(S.defaultMode({ launcher: { default: 'advanced' } }), 'advanced');
    assert.equal(S.defaultMode({ launcher: { default: 'simple' } }), 'simple');
    assert.equal(S.defaultMode({ launcher: { default: 'weird' } }), null);
    assert.equal(S.defaultMode({}), null);
});

// The kit since 12-03 (its plugins from the task driver's own release): the prompt is a download too, named
// "{plugins}/v1-3.md" -- llm-launch's _subst reads {plugins} as ~/.config/llm-launch/plugins. Until 12-07 the dashboard
// read only {kit} and {state}, so its agent chats ran the driver WITHOUT the v1.3 prompt ("its prompt is missing").
test('readKit: {plugins} in a prompt option is the downloads folder (~/.config/llm-launch/plugins), as llm-launch reads it', () => {
    const dir = makeKit(tmp());
    const home = tmp();
    const kit = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'));
    const text = 'You are a careful coding agent (downloaded).';
    const plug = '// downloaded system prompt plugin\n';
    const dl = path.join(home, '.config', 'llm-launch', 'plugins');
    fs.mkdirSync(dl, { recursive: true });
    fs.writeFileSync(path.join(dl, 'system-prompt-0.4.3-2.js'), plug);
    fs.writeFileSync(path.join(dl, 'v1-3.md'), text);
    const i = kit.setups[0].plugins.findIndex((p) => p.prompt_sha256);
    kit.setups[0].plugins[i] = { name: 'system prompt v1.3', url: 'https://example.invalid/x/system-prompt.js', save_as: 'system-prompt-0.4.3-2.js', sha256: sha(plug),
        prompt_sha256: sha(text), with: [{ url: 'https://example.invalid/x/v1-3.md', save_as: 'v1-3.md', sha256: sha(text) }], options: { file: '{plugins}/v1-3.md' } };
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit));
    const k = S.readKit(dir, { home });
    assert.deepEqual(k.problems, []);
    assert.equal(k.paths.prompt, path.join(dl, 'v1-3.md'));
    assert.equal(k.paths.systemPromptPlugin, path.join(dl, 'system-prompt-0.4.3-2.js'));
    assert.equal(S.subst('{kit}|{state}|{plugins}', '/k', '/s'), '/k|/s|/s/plugins');
});

// The real kit, opt-in (LMDASH_TEST_KIT=<its checkout>, or the older LLDASH_TEST_KIT; another repo's working tree never decides this suite): every file
// it names matches, and the prompt opencode gets from lib/occonfig.js (trimmed, written into the launch dir) is byte for
// byte the one kit.json pins. Checked 2026-12-02 against the kit at 0.4.4-cb2 / v1-3-b2.
test('the real 8 GB kit (LMDASH_TEST_KIT): every file matches kit.json, and occonfig\'s prompt copy hashes to prompt_sha256', (t) => {
    const dir = process.env.LMDASH_TEST_KIT || process.env.LLDASH_TEST_KIT;
    if (!dir) { t.skip('set LMDASH_TEST_KIT to a kit checkout to run this'); return; }
    if (!fs.existsSync(path.join(dir, 'kit.json'))) { t.skip(`no kit.json at ${dir}`); return; }
    const k = S.readKit(dir, { home: tmp() });
    assert.deepEqual(k.problems, []);
    const C = require('../lib/occonfig');
    const want = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8')).setups[0].plugins.find((p) => p.prompt_sha256).prompt_sha256;
    assert.equal(sha(C.promptText(k.paths.prompt).text), want);
});

// GET /api/launch/simple's answer (server4.js wires it; nothing here starts anything)
test('answer: the menu, the saved configs, the kit (labels, no paths), the agent summary and the configured default mode', () => {
    const home = tmp();
    const kitDir = makeKit(path.join(home, 'kit'));
    const a = S.answer({ profiles: KIT_PROFILES, availability: {}, fileConfig: { launcher: { kit: kitDir, default: 'simple' } }, env: {}, home, configured: {}, now: NOW });
    assert.equal(a.defaultMode, 'simple');
    assert.equal(a.kit.setup, 'task driver 0.4.4-cb2 (B2)');
    assert.deepEqual(a.kit.problems, []);
    assert.equal(a.agent.source, 'kit');
    assert.equal(a.models.length, 3);
    assert.equal(a.saved.length, 5);
    assert.ok(!JSON.stringify(a).includes(kitDir), 'no kit path leaves the server');
    // the lab: no kit, its configured agent
    const lab = S.answer({ profiles: KIT_PROFILES, availability: {}, fileConfig: {}, env: {}, home: tmp(), configured: { driver: __filename, systemPromptPlugin: __filename, prompt: __filename }, now: NOW });
    assert.equal(lab.kit, null);
    assert.equal(lab.agent.source, 'config');
    assert.equal(lab.defaultMode, null);
});

test('server4.js: GET /api/launch/simple only answers (S.answer); the agent chats take the kit\'s files only where "opencode" names none', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const at = src.indexOf("req.url === '/api/launch/simple'");
    assert.ok(at > 0, 'the route exists');
    const body = src.slice(at, src.indexOf('else if (req.url', at + 10));
    assert.match(body, /simpleLaunch\.answer\(/);
    assert.ok(!/spawn|\/api\/start|launchAllow/.test(body), 'it starts nothing');
    const oc = src.slice(src.indexOf('function ocRoutes() {'), src.indexOf('function ocRoutes() {') + 1500);
    assert.match(oc, /simpleLaunch\.agentPaths\(ocConfig\.agentPaths\(os\.homedir\(\), o\), simpleKit\(\)\)/);
});

test('catalog: a profile of her own for a kit model joins that model\'s entry (named, after the kit\'s); same-context variants are told apart by name', () => {
    const p = JSON.parse(JSON.stringify(KIT_PROFILES));
    p['bonsai 64k mine'] = { config: { modelPath: '/home/u/models/Ternary-Bonsai-2.5-27B-PTQ1_0.gguf', build: 'prism', ctx: 65536, cacheK: 'q8_0', cacheV: 'q8_0' }, savedAt: NOW - DAY, lastLoadedAt: NOW - 3 * DAY };
    const c = S.buildCatalog({ profiles: p, availability: {}, now: NOW });
    assert.equal(c.models.filter((m) => /Bonsai-2\.5/.test(m.label)).length, 1, 'one entry for the model');
    const b = c.models.find((m) => m.key === 'bonsai2.5-27b');
    assert.deepEqual(b.variants.map((v) => v.profile), ['bonsai2.5-27b-97k', 'bonsai2.5-27b-mtp-50k', 'bonsai 64k mine'], 'the kit\'s tested ones first');
    assert.equal(b.variants[2].label, '65,536 tokens · MTP off · KV q8_0 · bonsai 64k mine');
    assert.equal(b.variants[2].short, '65,536 tokens · bonsai 64k mine');
    assert.equal(b.variants[2].tested, false);
    assert.equal(b.variants[0].tested, true);
    assert.equal(b.defaultProfile, 'bonsai 64k mine', 'used last: proposed again, as llm-launch proposes "You used ... last time"');
});

// ---------------------------------------------------------------- the kit's engines (2026-12-02, second part)
// Her main model is Inkling 2 Mini on PolyStrata: make-profiles.py writes its profiles with engine "kit", and LM-Dash
// starts them through the kit's own lmdash-serve (llm-launch's start, no questions), allowed by its exact path.
const INK = '/home/u/models/Inkling-2-Mini-UD-Q3_K_XL.gguf';
const KIT_ENGINE = {
    'inkling-2-mini-ud-q3-k-xl-131k': { config: { engine: 'kit', kitEngine: 'polystrata', modelPath: INK, ctx: 131072, draft: false, port: 8080, kv: 'q8_0', note: 'llm-launch preset', kitDefault: true, thinking: 'balanced' }, savedAt: NOW - 5 * DAY, lastLoadedAt: null },
    'inkling-2-mini-ud-q3-k-xl-262k': { config: { engine: 'kit', kitEngine: 'polystrata', modelPath: INK, ctx: 262144, draft: false, port: 8080, kv: 'q8_0', note: 'llm-launch preset', kitDefault: false, thinking: 'balanced' }, savedAt: NOW - 5 * DAY, lastLoadedAt: null },
};

test('readKit: the kit\'s lmdash-serve when it is there and executable', () => {
    const dir = makeKit(tmp());
    assert.equal(S.readKit(dir, { home: tmp() }).serve, null);
    fs.writeFileSync(path.join(dir, 'lmdash-serve'), '#!/usr/bin/env python3\n');
    assert.equal(S.readKit(dir, { home: tmp() }).serve, null, 'not executable: not offered');
    fs.chmodSync(path.join(dir, 'lmdash-serve'), 0o755);
    assert.equal(S.readKit(dir, { home: tmp() }).serve, path.join(dir, 'lmdash-serve'));
});

test('catalog: a PolyStrata model is one entry; its default context is the kit\'s (kitDefault), the larger one the other choice; the thinking level is a start setting with the kit\'s five', () => {
    const c = S.buildCatalog({ profiles: { ...KIT_PROFILES, ...KIT_ENGINE }, availability: {}, now: NOW });
    const m = c.models.find((x) => x.key === 'inkling-2-mini-ud-q3-k-xl');
    assert.ok(m);
    assert.equal(m.label, 'Inkling-2-Mini-UD-Q3_K_XL');
    assert.equal(m.engine, 'kit');
    assert.equal(m.kitEngine, 'polystrata');
    assert.deepEqual(m.variants.map((v) => [v.profile, v.label, v.short]), [
        ['inkling-2-mini-ud-q3-k-xl-262k', '262,144 tokens · drafting off · KV q8_0', '262,144 tokens'],
        ['inkling-2-mini-ud-q3-k-xl-131k', '131,072 tokens · drafting off · KV q8_0', '131,072 tokens'],
    ]);
    assert.equal(m.defaultProfile, 'inkling-2-mini-ud-q3-k-xl-131k', 'never used: the kit\'s default (131,072, Kyle 11-28), not the largest');
    assert.deepEqual(m.thinking.levels, ['low', 'balanced', 'medium', 'high', 'max']);
    assert.equal(m.thinking.default, 'balanced');
    assert.equal(m.thinking.start, true, 'sent with the start (PolyStrata applies it to every request)');
    assert.equal(m.thinking.labels.balanced, 'balanced 0.4 (default, as tested)');
    assert.equal(m.thinking.labels.max, 'max 0.99 (slowest, most tokens)');
    assert.equal(c.saved.find((s) => s.name === 'inkling-2-mini-ud-q3-k-xl-131k').kitEngine, 'polystrata');
    // the llama.cpp presets: kitDefault decides too where nothing was used
    const p = JSON.parse(JSON.stringify(KIT_PROFILES));
    p['bonsai2.5-27b-mtp-50k'].config.kitDefault = true; p['bonsai2.5-27b-97k'].config.kitDefault = false;
    assert.equal(S.buildCatalog({ profiles: p, availability: {}, now: NOW }).models.find((x) => x.key === 'bonsai2.5-27b').defaultProfile, 'bonsai2.5-27b-mtp-50k');
});

test('catalog: a kit engine that is not installed (or a kit without lmdash-serve) cannot run, and says how to get it', () => {
    const c = S.buildCatalog({ profiles: KIT_ENGINE, availability: {}, now: NOW, kitEngineProblem: (e) => (e === 'polystrata' ? 'PolyStrata is not installed (bash install-polystrata.sh in the kit)' : null) });
    const v = c.models[0].variants[0];
    assert.equal(v.runnable, false);
    assert.match(v.reason, /install-polystrata\.sh/);
});

test('kitLaunchArgs: lmdash-serve\'s arguments from a kit-engine config; nothing else gets through', () => {
    assert.deepEqual(S.kitLaunchArgs({ engine: 'kit', modelPath: INK, ctx: 131072, port: 8190, draft: false, thinking: 'high' }),
        ['--model', INK, '--ctx', '131072', '--port', '8190', '--draft', 'off', '--thinking', 'high']);
    assert.deepEqual(S.kitLaunchArgs({ engine: 'kit', modelPath: INK, ctx: 65536 }), ['--model', INK, '--ctx', '65536', '--port', '8080']);
    assert.throws(() => S.kitLaunchArgs({ engine: 'kit', modelPath: INK, ctx: 131072, thinking: '--log-file=/x' }), /thinking/);
    assert.throws(() => S.kitLaunchArgs({ engine: 'kit', modelPath: 'rel.gguf', ctx: 131072 }), /absolute/);
    assert.throws(() => S.kitLaunchArgs({ engine: 'kit', modelPath: INK, ctx: 'x' }), /ctx/);
    assert.throws(() => S.kitLaunchArgs({ engine: 'kit', modelPath: INK, ctx: 131072, port: 70000 }), /port/);
});

// "tested" in the lab (Kyle 12-02): a profile whose launch config matches a catalog row with at least 10 scored runs. The
// bench plugin answers the launch.testedProfiles hook (its config identity: the folded row + context); core counts here.
test('catalog: tested = 10 or more scored runs on the profile\'s catalog row (the bench plugin\'s count); fewer is not', () => {
    const Q4 = '/models/Qwen3.8-27B-UD-Q4_K_XL.gguf';
    const profiles = {
        'opt · 262k': { config: { modelPath: Q4, ctx: 262144 }, lastLoadedAt: null },
        'opt · 229k': { config: { modelPath: Q4, ctx: 229376 }, lastLoadedAt: null },
    };
    const c = S.buildCatalog({ profiles, availability: {}, now: NOW, scoredRuns: { 'opt · 262k': 12, 'opt · 229k': 9 } });
    assert.deepEqual(c.models.map((m) => [m.label, m.source, m.variants.map((v) => v.profile)]), [['Qwen3.8-27B-UD-Q4_K_XL', 'tested', ['opt · 262k']]]);
    assert.equal(c.models[0].variants[0].runs, 12);
    assert.equal(c.saved.find((s) => s.name === 'opt · 262k').tag, 'tested');
    assert.equal(c.saved.find((s) => s.name === 'opt · 229k').tag, null);
});

// 2026-12-07: the Avalon model proposed its "experimental" two-card profile (alphabetically first, same context) over its
// "opt" one-card one; a never-used model now proposes an opt setup, and each variant names its build
test('catalog: a never-used model proposes its "opt" profile before an "experimental" one at the same context; each variant names its build', () => {
    const F = '/models/Flash-Fork-IQ3KS-00001-of-00033.gguf';
    const profiles = {
        'experimental · Fork · 262k · 2 XTX': { config: { modelPath: F, build: 'fork-2xtx', ctx: 262144, specType: 'draft-mtp', tested: true }, lastLoadedAt: null },
        'opt · Fork · 262k · 1 XTX': { config: { modelPath: F, build: 'fork-1xtx', ctx: 262144, specType: 'draft-mtp', tested: true }, lastLoadedAt: null },
    };
    const m = S.buildCatalog({ profiles, availability: {}, now: NOW }).models[0];
    assert.equal(m.defaultProfile, 'opt · Fork · 262k · 1 XTX');
    assert.deepEqual(m.variants.map((v) => [v.profile, v.build]), [['opt · Fork · 262k · 1 XTX', 'fork-1xtx'], ['experimental · Fork · 262k · 2 XTX', 'fork-2xtx']]);
    // used once, the experimental one is proposed again (what was used last wins, as before)
    profiles['experimental · Fork · 262k · 2 XTX'].lastLoadedAt = NOW - DAY;
    assert.equal(S.buildCatalog({ profiles, availability: {}, now: NOW }).models[0].defaultProfile, 'experimental · Fork · 262k · 2 XTX');
});
