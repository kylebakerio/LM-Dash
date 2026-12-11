'use strict';
// opencode on a model server LM-Dash runs (2026-12-01, Kyle: "We need to have the 'opencode launcher' functionality built
// into our ll-dash cli tool ... why don't we have the ability to use opencode as a 'runner' behind the scenes for our chat
// interface in both the cli and the gui"). ONE place builds the opencode config for the three users of it:
//   - dash-cli `llama-cli opencode [dir]`: opencode's own window (TUI) on the running model server (mode 'tui');
//   - dash-cli Chat's opencode runner: a local `opencode serve` the chat talks to (mode 'serve');
//   - the dashboard's session manager (lib/ocsessions.js) for the GUI's opencode chats (mode 'serve').
//
// THE LAB'S RULES (codebench harness: agent_window.py, runners/opencode.py, task_driver.py, sysprompt.py; the 8 GB kit's
// llm-launch.py does the same for its sessions):
//   - the window is the server's per-slot context (/props default_generation_settings.n_ctx), and limit.input =
//     limit.output = limit.context: a response is never capped (Kyle 2026-09-29); opencode's own 32,000 ceiling is
//     lifted with OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX (checked 12-01: without it max_tokens was 32000);
//   - compaction.reserved 22,528 (Kyle 2026-11-21): opencode compacts at window - 22,528 (131,072 -> 108,544);
//   - the provider waits an hour for response headers (headerTimeout): a long prompt is read before the first token;
//   - driver B2 = opencode-task-driver 0.4.4-cb2 (codebench CODEBENCH_TASK_DRIVER=cand-1201b2), mode "focus", with
//     opencode's subagent tool off (tools.task false + permission.task "deny", last); its prompt is sysprompts/
//     cand-1201b2.md given to system-prompt.js with the BOM and surrounding whitespace stripped (the plugin uses the file
//     byte for byte); the sidecar's continue line goes in only WITHOUT the driver (the driver owns that line);
//   - plugin order: system prompt, task driver, offline docs.
// Not the lab's: the driver's and the plugins' state dirs are their defaults (~/.local/share/opencode/...), as in the
// kit: a session resumed in a later launch finds its task list, and the sidebar (which needs the driver's dir) needs no
// option. The model key is neutral (lldash-<N>k): an id with gpt / claude / o3 / gemini- / kimi in it makes opencode
// 1.18.34 pick another of its own prompts (sysprompt.PROMPT_SWITCH).
//
// The config goes to opencode as OPENCODE_CONFIG_CONTENT (it outranks a project's own opencode.json, which would
// otherwise win over OPENCODE_CONFIG) and is also written to a per-launch dir for the record; the user's global
// ~/.config/opencode/opencode.json is never edited here. model AND small_model are ours: the global config names a lab
// alias on 127.0.0.1:8080, and the title / summary requests would otherwise go there.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ctxLabel } = require('../ui/shared/ctxlabel.js');   // the one context-label rule

// The provider id and the model ids (lldash-<N>k) keep the name from before LM-Dash (2026-12-08): every opencode session
// stores them in its messages, and a resumed chat is looked up by them (only the provider's display name changed).
const PROVIDER = 'lldash';
const RESERVED = 22528;
const OUTPUT_TOKEN_MAX = '1048576';
const HEADER_TIMEOUT_MS = 3600000;
const TESTED_OPENCODE = '1.18.34';
const THINK_LEVELS = ['xhigh', 'high', 'medium', 'low', 'off'];
const VARIANT_ORDER = ['off', 'low', 'medium', 'high', 'xhigh'];
const PROMPT_SWITCH = ['muse', 'gpt', 'o1', 'o3', 'gemini-', 'claude', 'trinity', 'kimi'];
const PERMISSIONS = ['config', 'ask', 'allow'];
const AGENTS = ['build', 'plan'];
// edgeCheck (2026-12-08, task driver 0.4.4b): the driver's closing edge-check turn, on unless a setting turns it off (the Lab manager's own turns do)
// improveCheck (2026-12-08, task driver 0.4.4c): the closing improvements line after it, the same way
const DEFAULTS = Object.freeze({ thinking: 'default', driver: true, prompt: true, sidebar: true, docs: false, permissions: 'config', reserved: RESERVED, window: null, agent: 'build', mode: null, edgeCheck: true, improveCheck: true });
// The 8 GB kit's interaction modes (2026-12-02, the Simple launcher; llm-launch.py MODES): its interaction-mode.js plugin is
// started in one of them ('default' option). Only where a mode plugin is named ("opencode": {"modePlugin"}, or the kit's
// own, lib/simplelaunch.js agentPaths); the lab names none, and nothing changes there.
const MODES = ['autonomous', 'plan-first', 'interactive'];

// The agent's optional files, as the owner names them (dashboard.config.json "opencode", dash-cli's
// ~/.llama-cli/config.json "opencode"; "~/" is the home folder): the task driver plugin (and the version it must be, if
// given), a system-prompt plugin with its prompt file, the sidebar, the offline-docs plugin, the opencode binary. Nothing
// is assumed: what is not named is not used, and opencode runs as it comes. (The lab names its task driver B2 and its
// prompt here; see docs/REMOTE-ACCESS-AND-AGENTS.md.)
const PATH_KEYS = ['driver', 'systemPromptPlugin', 'prompt', 'sidebar', 'docsPlugin', 'bin', 'modePlugin'];
function agentPaths(home = os.homedir(), over = {}) {
    const p = { driverVersion: null };
    for (const k of PATH_KEYS) p[k] = null;
    for (const k of PATH_KEYS) if (over && typeof over[k] === 'string' && over[k].trim()) p[k] = over[k].trim().replace(/^~(?=\/|$)/, home);
    if (over && typeof over.driverVersion === 'string' && over.driverVersion.trim()) p.driverVersion = over.driverVersion.trim();
    return p;
}

const fileThere = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };

// What is on by default: the parts whose files are configured (and there).
function availableDefaults(paths) {
    const p = paths || {};
    return { driver: fileThere(p.driver), prompt: fileThere(p.prompt) && fileThere(p.systemPromptPlugin), sidebar: fileThere(p.sidebar) };
}

function promptLabel(paths) { return paths && paths.prompt ? path.basename(paths.prompt).replace(/\.md$/i, '') : null; }
function driverLabel(paths) { const v = paths && paths.driver ? driverVersion(paths.driver) : null; return v ? `task driver ${v}` : 'task driver'; }

// opencode on PATH, else where its installer puts it.
function opencodeBin(paths, env = process.env, home = os.homedir()) {
    if (paths && paths.bin) return paths.bin;
    for (const d of String(env.PATH || '').split(path.delimiter)) {
        if (!d) continue;
        const f = path.join(d, 'opencode');
        try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
    }
    return path.join(home, '.opencode', 'bin', 'opencode');
}

// The dashboard's own server's port: server4.js portFromLaunchCommand, step for step.
function ownServerPort(launchConfig, launchCommand) {
    const n = Number(launchConfig && launchConfig.port);
    if (launchConfig && launchConfig.port != null && Number.isFinite(n)) return n;
    const m = String(launchCommand || '').match(/--port[ =](\d+)/);
    if (m) return parseInt(m[1], 10);
    if (/queue-serve\.sh/.test(String(launchCommand || '')) || (launchConfig && launchConfig.engine === 'strata')) return 8095;
    return 8080;
}

function ctxFromLaunch(launchConfig, launchCommand) {
    const n = Number(launchConfig && launchConfig.ctx);
    if (Number.isFinite(n) && n > 0) return n;
    const m = String(launchCommand || '').match(/(?:^|\s)(?:-c|--ctx-size)[ =](\d+)/);
    return m ? parseInt(m[1], 10) : null;
}

// One slot's context from a /props body (codebench agent_window.slot_ctx).
function slotCtx(props) {
    if (!props || typeof props !== 'object') return null;
    const g = props.default_generation_settings || {};
    const n = parseInt(g.n_ctx || props.n_ctx || 0, 10);
    return n > 0 ? n : null;
}

function modelKey(window) { return `${PROVIDER}-${ctxLabel(window)}`; }

function thinkingKwargs(level) {
    if (level == null || level === 'default') return null;
    // reasoning_effort 'off' too (12-04): a server started with --reasoning-effort (the lab manager's Qwen4 at high) passes
    // its effort to the template, and Qwen4's raises "Conflicting thinking settings: enable_thinking=false with
    // reasoning_effort=high" -- opencode's title request (the "off" variant) failed 3x and held the turn ~1.5 min
    if (level === 'off') return { enable_thinking: false, reasoning_effort: 'off' };
    if (!THINK_LEVELS.includes(level)) throw new Error(`thinking: "${level}" is not one of default, ${THINK_LEVELS.join(', ')}`);
    return { enable_thinking: true, reasoning_effort: level };
}

function normalizeSettings(input = {}, defaults = {}) {
    const s = { ...DEFAULTS, ...defaults };
    for (const k of Object.keys(DEFAULTS)) if (input[k] !== undefined && input[k] !== null && input[k] !== '') s[k] = input[k];
    if (input.window === null) s.window = null;
    for (const k of ['driver', 'prompt', 'sidebar', 'docs', 'edgeCheck', 'improveCheck']) s[k] = s[k] === true || s[k] === 'on' || s[k] === 'true' || s[k] === 1;
    if (s.thinking !== 'default') thinkingKwargs(s.thinking);
    if (!PERMISSIONS.includes(s.permissions)) throw new Error(`permissions: "${s.permissions}" is not one of ${PERMISSIONS.join(', ')}`);
    if (!AGENTS.includes(s.agent)) throw new Error(`agent: "${s.agent}" is not one of ${AGENTS.join(', ')}`);
    if (s.mode != null && !MODES.includes(s.mode)) throw new Error(`mode: "${s.mode}" is not one of ${MODES.join(', ')}`);
    const rawModel = input.model !== undefined ? input.model : defaults.model;
    if (rawModel != null && rawModel !== '') {
        const m = String(rawModel).trim();
        if (m) {
            if (!/^[A-Za-z0-9._:@/-]{1,120}$/.test(m)) throw new Error(`model: invalid model id "${m.slice(0, 40)}"`);
            s.model = m;
        }
    } else if ('model' in s) delete s.model;
    s.reserved = Number(s.reserved);
    if (!Number.isInteger(s.reserved) || s.reserved < 0) throw new Error('reserved: a whole number of tokens, 0 or more');
    if (s.window != null) {
        s.window = Number(s.window);
        if (!Number.isInteger(s.window) || s.window < 1024) throw new Error('window: a whole number of tokens (1024 or more)');
    }
    return s;
}

function permissionBlock(mode) {
    if (mode === 'config') return null;
    if (mode === 'allow') return { '*': 'allow' };
    if (mode === 'ask') return { edit: 'ask', bash: 'ask', external_directory: 'ask' };
    throw new Error(`permissions: "${mode}" is not one of ${PERMISSIONS.join(', ')}`);
}

function modelLabel(target) {
    const file = String(target.model || 'model').split('/').pop().replace(/\.gguf$/i, '');
    return `${file} (${target.engine || 'llama'} :${target.port})`;
}

// The opencode config object. The chosen thinking level is the model's base options, and every level is also a variant:
// opencode's window cycles them, and a chat names one per message (prompt_async `variant`). A variant's options are merged
// over the base (checked 12-01: "off" over a base "medium" sent enable_thinking false + effort medium, which a template
// ignores with thinking off); every other level sets both keys. The base matters on its own: the task driver's follow-up
// turns name no variant (checked 12-01: they went out with the base options only).
// permission: an explicit opencode permission object that replaces the settings' block (a pinned chat's ask list, 2026-12-04)
// aliases (2026-12-07): the model ids this chat's session used before (any window: lldash-103k, lldash-224k, ...) --
// opencode reads its older messages' ids, and an id the config lacks fails the turn ("Model not found:
// lldash/lldash-128k. Did you mean: lldash-256k?", 12-07 03:40Z). Each becomes the live model too.
const ALIAS_RE = /^lldash-[0-9]+k?$/;
// questions: the caller answers opencode's question tool itself (the dashboard's agent chats, 2026-12-07; dash-cli's Chat
// runner too since 12-07); without it serve mode denies the tool (a serve with no UI for it)
function buildConfig({ target, settings = {}, paths, promptFile = null, continueText = null, mode = 'tui', defaults = {}, permission = null, aliases = [], questions = false }) {
    const s = normalizeSettings(settings, defaults);
    const ctx = Number(target.ctx);
    if (!Number.isInteger(ctx) || ctx <= 0) throw new Error('the model server\'s context is unknown (pass --ctx)');
    const window = s.window || ctx;
    if (window > ctx) throw new Error(`window ${window} is larger than the server's context ${ctx}`);
    const key = modelKey(window);
    const entry = { name: modelLabel(target), limit: { context: window, input: window, output: window } };
    if (target.servedId) entry.id = String(target.servedId);   // opencode sends this as the request's model name
    const base = thinkingKwargs(s.thinking);
    if (base) entry.options = { chat_template_kwargs: base };
    // "off" first: with no base level, opencode 1.18.34 sends its title request (the small model) with the FIRST
    // variant's options (checked 12-01) -- a title should not think at xhigh.
    entry.variants = {};
    for (const lv of VARIANT_ORDER) entry.variants[lv] = { chat_template_kwargs: thinkingKwargs(lv) };
    const models = { [key]: entry };
    // Alias other standard context keys onto the live model entry so resuming an existing opencode session after
    // switching to a model with a different context window (e.g. 128k Qwen4 -> 262k Avalon) never throws
    // ProviderModelNotFoundError when opencode reads older messages' stored modelID.
    for (const k of ['lldash-32k', 'lldash-64k', 'lldash-128k', 'lldash-192k', 'lldash-256k', 'lldash-512k', ...(Array.isArray(aliases) ? aliases : [])]) {
        if (typeof k === 'string' && ALIAS_RE.test(k) && !models[k]) models[k] = entry;
    }
    const cfg = {
        $schema: 'https://opencode.ai/config.json',
        model: `${PROVIDER}/${key}`,
        small_model: `${PROVIDER}/${key}`,
        provider: { [PROVIDER]: {
            npm: '@ai-sdk/openai-compatible', name: 'LM-Dash',
            options: { baseURL: target.baseURL, apiKey: 'sk-local', headerTimeout: HEADER_TIMEOUT_MS },
            models,
        } },
        compaction: { reserved: s.reserved },
    };
    if (s.agent !== 'build') cfg.default_agent = s.agent;
    const plugin = [];
    if (s.prompt) {
        const opts = { file: promptFile || paths.prompt };
        if (!s.driver && continueText) opts.continueText = continueText;
        plugin.push(['file://' + paths.systemPromptPlugin, opts]);
    }
    // 0.4.4b's edge check: the driver's default (on) unless the settings turn it off; an older build ignores the option
    if (s.driver) plugin.push(['file://' + paths.driver, { mode: 'focus', ...(s.edgeCheck === false ? { edgeCheck: false } : {}), ...(s.improveCheck === false ? { improveCheck: false } : {}) }]);
    // the kit's order: system prompt, task driver, interaction modes (kit.json); it rides along whenever it is named
    if (paths.modePlugin) plugin.push(['file://' + paths.modePlugin, { default: s.mode || 'autonomous' }]);
    if (s.docs) plugin.push(['file://' + paths.docsPlugin, {}]);
    if (plugin.length) cfg.plugin = plugin;
    const perm = permission && typeof permission === 'object' ? { ...permission } : permissionBlock(s.permissions);
    if (perm) cfg.permission = perm;
    if (s.driver || mode === 'serve') {
        cfg.tools = { ...(cfg.tools || {}), task: false };
        const p = { ...(cfg.permission || {}) };
        delete p.task;
        p.task = 'deny';
        cfg.permission = p;
    }
    // serve mode without a UI for opencode's built-in `question` tool: a model calling it stalls the session until killed
    // (2026-12-04). Keep it last in permission so it beats '*': 'allow'. The dashboard's chats answer it (questions: true,
    // 2026-12-07: ui/occhat, lib/ocsessions.js with its timeout), and so does dash-cli's Chat runner (src/ocrunner.js).
    if (mode === 'serve' && !questions) {
        cfg.tools = { ...(cfg.tools || {}), question: false };
        const p = { ...(cfg.permission || {}) };
        delete p.question;
        p.question = 'deny';
        cfg.permission = p;
    }
    return cfg;
}

function compactsAt(cfg) {
    const prov = cfg.provider[PROVIDER];
    const m = prov.models[Object.keys(prov.models)[0]];
    return m.limit.context - (cfg.compaction ? cfg.compaction.reserved : 0);
}

// The sidebar (opencode's window only; the model never sees it): kit.json "sidebar" -- opencode's Todo panel is hidden
// only on the opencode it was tested with.
function buildTuiConfig({ paths, ocVersion }) {
    const cfg = { $schema: 'https://opencode.ai/tui.json', plugin: [['file://' + paths.sidebar, {}]] };
    if (ocVersion === TESTED_OPENCODE) cfg.plugin_enabled = { 'internal:sidebar-todo': false };
    return cfg;
}

function promptText(mdPath) {
    const text = fs.readFileSync(mdPath, 'utf8').replace(/^﻿/, '').trim();
    if (!text) throw new Error(`${mdPath} is empty`);
    let continueText = null;
    const side = mdPath.replace(/\.md$/, '.json');
    try { const j = JSON.parse(fs.readFileSync(side, 'utf8')); if (j && typeof j.continue_text === 'string' && j.continue_text.trim()) continueText = j.continue_text; } catch { /* no sidecar */ }
    return { text, continueText };
}

function driverVersion(file) {
    try {
        const head = fs.readFileSync(file, 'utf8').split('\n', 1)[0];
        const m = head.match(/opencode-task-driver (\S+)/);
        return m ? m[1] : null;
    } catch { return null; }
}

// What is missing for these settings ([] = ready). Nothing starts when this is not empty: a session without the driver
// it asked for would silently be another setup.
function checkPaths(settings, paths) {
    const out = [];
    const has = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
    const where = (f, key) => (f ? f : `(none: set "opencode": {"${key}": ...} in the config)`);
    if (settings.driver) {
        if (!has(paths.driver)) out.push(`task driver not found: ${where(paths.driver, 'driver')}`);
        else if (paths.driverVersion && driverVersion(paths.driver) !== paths.driverVersion) out.push(`task driver at ${paths.driver} is ${driverVersion(paths.driver) || 'an unknown build'}, not ${paths.driverVersion}`);
    }
    if (settings.prompt) {
        if (!has(paths.systemPromptPlugin)) out.push(`system-prompt plugin not found: ${where(paths.systemPromptPlugin, 'systemPromptPlugin')}`);
        if (!has(paths.prompt)) out.push(`prompt file not found: ${where(paths.prompt, 'prompt')}`);
    }
    if (settings.mode && !paths.modePlugin) out.push('interaction mode asked for, but no interaction-mode plugin is configured');
    else if (paths.modePlugin && !has(paths.modePlugin)) out.push(`interaction-mode plugin not found: ${paths.modePlugin}`);
    if (settings.docs && !has(paths.docsPlugin)) out.push(`offline-docs plugin not found: ${where(paths.docsPlugin, 'docsPlugin')}`);
    if (settings.sidebar && settings.driver && paths.sidebar && !has(paths.sidebar)) out.push(`sidebar not found: ${paths.sidebar}`);
    return out;
}

function writePrivate(file, text) {
    fs.writeFileSync(file + '.tmp', text, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}

function prune(base, keep) {
    let names = [];
    try { names = fs.readdirSync(base).filter((n) => /^\d{8}-\d{6}-/.test(n)).sort(); } catch { return; }
    for (const n of names.slice(0, Math.max(0, names.length - keep))) fs.rmSync(path.join(base, n), { recursive: true, force: true });
}

function stamp(d = new Date()) {
    const z = (n, w = 2) => String(n).padStart(w, '0');
    return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

// The environment opencode starts with: our config (the only config source we add), no response cap, the sidebar.
function opencodeEnv(env, { configJson, tuiPath = null, driver = false }) {
    const out = { ...env };
    delete out.OPENCODE_CONFIG;
    out.OPENCODE_CONFIG_CONTENT = configJson;
    out.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX = OUTPUT_TOKEN_MAX;
    if (driver) delete out.OPENCODE_TASK_DRIVER;
    if (tuiPath && !env.OPENCODE_TUI_CONFIG) out.OPENCODE_TUI_CONFIG = tuiPath;
    return out;
}

// Write <base>/<stamp>-<key>[-n]/ {opencode.json, system-prompt.md, tui.json, launch.json} and return
// { dir, config, env, settings, compactsAt }. Old launch dirs beyond `keep` are removed.
function prepareLaunch({ base, target, settings = {}, paths, mode = 'tui', ocVersion = null, env = process.env, keep = 20, extra = {}, defaults = null, permission = null, aliases = [], questions = false }) {
    const s = normalizeSettings(settings, defaults || availableDefaults(paths));
    const problems = checkPaths({ ...s, sidebar: mode === 'tui' && s.sidebar }, paths);
    if (problems.length) throw new Error(problems.join('; '));
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const window = s.window || Number(target.ctx);
    let dir = path.join(base, `${stamp()}-${modelKey(window)}`);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(base, `${stamp()}-${modelKey(window)}-${i}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let promptFile = null, continueText = null;
    if (s.prompt) {
        const pr = promptText(paths.prompt);
        promptFile = path.join(dir, 'system-prompt.md');
        writePrivate(promptFile, pr.text);
        continueText = pr.continueText;
    }
    const config = buildConfig({ target, settings: s, paths, promptFile, continueText, mode, defaults: s, permission, aliases, questions });
    const configJson = JSON.stringify(config, null, 2);
    writePrivate(path.join(dir, 'opencode.json'), configJson);
    let tuiPath = null;
    if (mode === 'tui' && s.sidebar && s.driver && paths.sidebar) {
        tuiPath = path.join(dir, 'tui.json');
        writePrivate(tuiPath, JSON.stringify(buildTuiConfig({ paths, ocVersion }), null, 2));
    }
    const record = { at: new Date().toISOString(), mode, target, settings: s, compactsAt: compactsAt(config), driverVersion: s.driver ? driverVersion(paths.driver) : null, prompt: s.prompt ? promptLabel(paths) : null, ...extra };
    writePrivate(path.join(dir, 'launch.json'), JSON.stringify(record, null, 2));
    prune(base, keep);
    return { dir, config, configJson, settings: s, compactsAt: record.compactsAt, env: opencodeEnv(env, { configJson, tuiPath, driver: s.driver }) };
}

function isLoopbackUrl(u) {
    try {
        const h = new URL(u).hostname.replace(/^\[|\]$/g, '');
        return h === 'localhost' || h === '::1' || /^127\./.test(h);
    } catch { return false; }
}

// Recent directories (newest first), kept in a small JSON state file.
function readState(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } }
function recentDirs(file) { const s = readState(file); return Array.isArray(s.recentDirs) ? s.recentDirs.filter((d) => typeof d === 'string') : []; }
function rememberDir(file, dir, max = 10) {
    const s = readState(file);
    s.recentDirs = [dir, ...recentDirs(file).filter((d) => d !== dir)].slice(0, max);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writePrivate(file, JSON.stringify(s, null, 2));
    return s.recentDirs;
}

module.exports = {
    PROVIDER, RESERVED, OUTPUT_TOKEN_MAX, HEADER_TIMEOUT_MS, TESTED_OPENCODE, THINK_LEVELS,
    PROMPT_SWITCH, PERMISSIONS, AGENTS, DEFAULTS, MODES,
    agentPaths, availableDefaults, promptLabel, driverLabel, opencodeBin, ownServerPort, ctxFromLaunch, slotCtx, modelKey, thinkingKwargs, normalizeSettings, buildConfig,
    compactsAt, buildTuiConfig, promptText, driverVersion, checkPaths, opencodeEnv, prepareLaunch, isLoopbackUrl,
    recentDirs, rememberDir, readState, modelLabel,
};
