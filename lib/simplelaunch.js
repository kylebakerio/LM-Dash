'use strict';
// --- THE SIMPLE LAUNCHER (2026-12-02) ---
// Kyle: "the engine launching interface should be updated to have the simple equivalent of the current launch script she
// has been using [the 8 GB kit's llm-launch.py], and an 'advanced' mode that switches to the full launch gui we currently
// have -- though, of course, the simple mode should allow selecting existing configs." Then: "likewise the cli tool
// should have simple vs advanced mode."
//
// What the Simple launcher shows comes from here, for the GUI (GET /api/launch/simple, ui/simplelaunch/) and for dash-cli
// (`lmdash-cli launch`, the TUI's Simple launch). Nothing here starts anything: a launch is a saved profile started
// through /api/start (its allowlist, lib/launchallow.js, and its card / availability guards), exactly as Advanced does.
//
// THE KIT. On a machine set up from the 8 GB kit, LM-Dash was installed by its install-lmdash.sh, and make-profiles.py
// wrote one launch profile per tested model file (config.note "llm-launch preset"; MTP on and off as two profiles, each
// at the context the kit tested for it, with the K/V cache that context takes). Those profiles ARE the kit's tested
// setups: the model menu shows them, grouped by model, and a model's sibling profiles are its context choice. A profile's
// ctx is never changed here -- the kit picks q8_0 or q4_0 from the context, so another ctx would silently be another,
// untested setup. kit.json itself is read for the AGENT only (what opencode gets: its system prompt, task driver,
// interaction modes, the sidebar), each file checked against kit.json's sha256 as llm-launch's plugin_path does; the
// tested models' numbers live in llm-launch.py and are never parsed here.
// Where the kit is: dashboard.config.json launcher.kit (false: never look), else LMDASH_KIT_DIR (or the older LLDASH_KIT_DIR), else the
// ~/.local/bin/llm-launch wrapper install-lmdash.sh writes (`exec python3 "<kit>/llm-launch.py"`). Read, never run.
//
// ELSEWHERE (the lab): no presets, so the menu is the profiles marked tested (config.tested: true) and the most recently
// used ones, grouped by model file; "Saved configs" lists every profile either way.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const ModelName = require('../ui/shared/modelname.js');
const { ctxLabel } = require('../ui/shared/ctxlabel.js');

const KIT_TAG = 'llm-launch preset';           // make-profiles.py's mark on the profiles it owns
const RECENT = 6;                              // recently used models in the menu (besides the tested ones)
const TESTED_RUNS = 10;                        // "tested" in the lab: this many scored runs on the profile's catalog row
// The thinking levels of the kit's PolyStrata models (llm-launch.py THINKING, Kyle 12-01): the number is what lmdash-serve
// writes into the run config as reasoning_effort, for every request (balanced is sent too, never left to the engine).
const KIT_THINKING = Object.freeze({ levels: ['low', 'balanced', 'medium', 'high', 'max'], default: 'balanced', start: true,
    labels: { low: 'low 0.2', balanced: 'balanced 0.4 (default, as tested)', medium: 'medium 0.7', high: 'high 0.9 (the model\'s own default)', max: 'max 0.99 (slowest, most tokens)' } });
const KIT_ENGINES = { polystrata: 'PolyStrata', exl3: 'EXL3' };

// The interaction modes, in llm-launch.py's words (MODE_ASK): offered only when the kit's setup has the
// interaction-mode plugin. autonomous is the tested mode and the default.
const MODES = [
    { id: 'autonomous', label: 'as autonomously as possible', untested: false,
        note: 'good for long or overnight sessions; it makes sensible assumptions, gets all the work done, and lists its assumptions and any blocking questions at the end' },
    { id: 'plan-first', label: 'plan first', untested: true, note: 'it asks its questions up front, then works on its own' },
    { id: 'interactive', label: 'interactive', untested: true, note: 'it asks its questions up front and as they come up' },
];
const MODE_IDS = MODES.map((m) => m.id);

// The mode the owner last picked in the terminal (llm-launch's choose_mode keeps it as "mode" in
// ~/.config/llm-launch/state.json, its next default), or null. The dashboard's agent chats start from it too (2026-12-08).
function lastMode(home = os.homedir()) {
    try {
        const m = JSON.parse(fs.readFileSync(path.join(home, '.config', 'llm-launch', 'state.json'), 'utf8')).mode;
        return MODE_IDS.includes(m) ? m : null;
    } catch { return null; }
}
// A new agent chat's mode on a kit machine: the terminal's last pick, else kit.json's default (autonomous); null without
// the interaction-mode plugin.
function chatModeDefault(kit, home = os.homedir()) {
    if (!kit || !kit.modes) return null;
    return lastMode(home) || kit.modeDefault || 'autonomous';
}

const expandHome = (p, home) => String(p).replace(/^~(?=\/|$)/, home);
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
function hasKitJson(dir) { try { JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8')); return true; } catch { return false; } }
function fileSha(f) { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } }

// ---------------------------------------------------------------- the kit
function findKit({ config = {}, env = process.env, home = os.homedir() } = {}) {
    const named = config && config.launcher && Object.prototype.hasOwnProperty.call(config.launcher, 'kit') ? config.launcher.kit : undefined;
    if (named === false) return null;
    if (typeof named === 'string' && named.trim()) { const d = path.resolve(expandHome(named.trim(), home)); return hasKitJson(d) ? d : null; }
    const envKit = env ? [env.LMDASH_KIT_DIR, env.LLDASH_KIT_DIR].find((v) => typeof v === 'string' && v.trim()) : null;   // LLDASH_: the name before LM-Dash
    if (envKit) { const d = path.resolve(expandHome(envKit.trim(), home)); return hasKitJson(d) ? d : null; }
    try {
        const w = fs.readFileSync(path.join(home, '.local', 'bin', 'llm-launch'), 'utf8');
        const m = w.match(/python3?\s+"([^"]+)\/llm-launch\.py"/);
        if (m && path.isAbsolute(m[1]) && hasKitJson(m[1])) return m[1];
    } catch { /* no wrapper */ }
    return null;
}

const roleOf = (p) => {
    const f = path.basename(String(p.file || p.url || '')).toLowerCase();
    if (f.startsWith('system-prompt')) return 'prompt';
    if (f.includes('task-driver')) return 'driver';
    if (f.startsWith('interaction-mode')) return 'mode';
    return 'other';
};

// {kit}, {state} and {plugins} in kit.json option values (llm-launch's _subst): the kit's folder, ~/.config/llm-launch and
// its downloads folder (~/.config/llm-launch/plugins: since 12-03 the v1.3 prompt is a download, "{plugins}/v1-3.md")
function subst(v, kitDir, stateDir) {
    if (typeof v === 'string') return v.split('{kit}').join(kitDir).split('{plugins}').join(path.join(stateDir, 'plugins')).split('{state}').join(stateDir);
    if (Array.isArray(v)) return v.map((x) => subst(x, kitDir, stateDir));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(x, kitDir, stateDir)]));
    return v;
}

// One kit.json plugin's local file, or why not: a file in the kit, or a download llm-launch already saved (never
// fetched from here); either must match its sha256.
function pluginFile(p, kitDir, home) {
    let f;
    if (p.file) f = path.join(kitDir, p.file);
    else if (p.url) f = path.join(home, '.config', 'llm-launch', 'plugins', p.save_as || path.basename(String(p.url)));
    else return { file: null, why: `${p.name || 'a plugin'}: kit.json names no file` };
    if (!isFile(f)) return { file: null, why: `${p.name}: ${p.file ? 'missing' : 'not downloaded yet (run llm-launch once)'}` };
    if (p.sha256 && fileSha(f) !== p.sha256) return { file: null, why: `${p.name}: the file is changed (llm-launch --update restores the kit's files)` };
    return { file: f, why: null };
}

function readKit(dir, { home = os.homedir() } = {}) {
    const kit = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'));
    const stateDir = path.join(home, '.config', 'llm-launch');
    const sets = Array.isArray(kit.setups) && kit.setups.length ? kit.setups : [{ id: 'standard', name: kit.setup || '', default: true, plugins: kit.plugins || [] }];
    const setup = sets.find((s) => s && s.default) || sets[0];
    const problems = [];
    const paths = { driver: null, systemPromptPlugin: null, prompt: null, modePlugin: null, sidebar: null };
    let modeDefault = null, hasMode = false;
    for (const p of setup.plugins || []) {
        const role = roleOf(p);
        const got = pluginFile(p, dir, home);
        if (got.why) problems.push(got.why);
        if (role === 'driver') paths.driver = got.file;
        else if (role === 'mode') {
            hasMode = true;
            paths.modePlugin = got.file;
            const d = p.options && p.options.default;
            modeDefault = MODE_IDS.includes(d) ? d : 'autonomous';
        } else if (role === 'prompt') {
            const opt = subst((p.options || {}).file, dir, stateDir);
            const promptOk = typeof opt === 'string' && isFile(opt) && (!p.prompt_sha256 || fileSha(opt) === p.prompt_sha256);
            if (typeof opt === 'string' && !promptOk) problems.push(`${p.name}: its prompt ${isFile(opt) ? 'is changed' : 'is missing'}`);
            // the plugin and its prompt go together: one without the other is not the tested setup
            paths.systemPromptPlugin = got.file && promptOk ? got.file : null;
            paths.prompt = got.file && promptOk ? opt : null;
        }
    }
    let sidebar = null;
    if (kit.sidebar) {
        const got = pluginFile(kit.sidebar, dir, home);
        if (got.why) problems.push(got.why);
        paths.sidebar = got.file;
        sidebar = { name: kit.sidebar.name || 'sidebar', ok: !!got.file };
    }
    const reserved = Number(kit.opencode_config && kit.opencode_config.compaction && kit.opencode_config.compaction.reserved);
    // the kit's start for its PolyStrata / EXL3 models (LM-Dash's /api/start allows exactly this file: server4.js):
    // lmdash-serve, else lldash-serve (its name before LM-Dash, 2026-12-08: a kit from before then)
    let serve = null;
    for (const name of ['lmdash-serve', 'lldash-serve']) {
        const serveFile = path.join(dir, name);
        try { fs.accessSync(serveFile, fs.constants.X_OK); if (isFile(serveFile)) { serve = serveFile; break; } } catch { /* not this one */ }
    }
    return {
        dir, serve, setup: setup.name || kit.setup || setup.id, setupVersion: kit.setup_version || null, opencode: kit.opencode || null,
        reserved: Number.isInteger(reserved) ? reserved : null, paths, sidebar,
        modes: hasMode ? MODES.map((m) => ({ ...m })) : null, modeDefault: hasMode ? modeDefault : null, problems,
    };
}

// The agent's files for an opencode session: the configured ones ("opencode" in dashboard.config.json, or dash-cli's
// ~/.llama-cli/config.json) whenever they name any part; the kit's only where they name none. `source` says which.
function agentPaths(configured, kit) {
    const c = configured || {};
    const names = ['driver', 'systemPromptPlugin', 'prompt', 'sidebar', 'docsPlugin', 'modePlugin'].some((k) => c[k]);
    if (names) return { ...c, source: 'config' };
    if (kit && kit.paths) return { driverVersion: null, docsPlugin: null, bin: c.bin || null, ...kit.paths, modeDefault: kit.modeDefault, source: 'kit' };
    return { ...c, source: 'none' };
}

// What the Simple launcher says about the agent (labels and switches only: no paths leave the server).
function agentSummary({ paths, kit }) {
    const p = paths || {};
    if (p.source === 'kit' && kit) {
        return { source: 'kit', fixed: true, setup: kit.setup, driver: !!p.driver, prompt: !!p.prompt, sidebar: !!p.sidebar,
            sidebarName: kit.sidebar ? kit.sidebar.name : null, modes: p.modePlugin ? kit.modes : null, modeDefault: p.modePlugin ? kit.modeDefault : null,
            problems: kit.problems || [] };
    }
    if (p.source === 'config') {
        const C = require('./occonfig');
        const d = C.availableDefaults(p);
        return { source: 'config', fixed: false, setup: null, driverLabel: d.driver ? C.driverLabel(p) : null, promptLabel: d.prompt ? C.promptLabel(p) : null,
            defaults: { driver: d.driver, prompt: d.prompt, sidebar: d.sidebar && d.driver }, modes: null, modeDefault: null, problems: [] };
    }
    return { source: 'none', fixed: false, setup: null, modes: null, modeDefault: null, problems: [] };
}

// ---------------------------------------------------------------- thinking
// A level only where the model's chat template takes one (reasoning_effort): llm-launch asks it only for Inkling 2 Mini.
// A template with enable_thinking alone is on/off, which the Simple launcher does not ask (the model's default stays).
// The levels are the opencode launcher's (lib/occonfig.js), sent with each request.
function thinkingFromTemplate(text) {
    if (typeof text !== 'string' || !/reasoning_effort/.test(text)) return null;
    return { levels: ['default', 'low', 'medium', 'high', 'xhigh'], default: 'default' };
}

// ---------------------------------------------------------------- the menu
const engineOf = (cfg) => (cfg.engine === 'strata' || cfg.engine === 'hipfire' || cfg.engine === 'kit' ? cfg.engine : 'llama');
const fileEngine = (cfg) => engineOf(cfg) === 'llama' || engineOf(cfg) === 'kit';   // named by its model file
const fileOf = (cfg) => ModelName.stripSplit(path.basename(String(cfg.modelPath || '')));
const ctxOf = (cfg) => {
    const n = Number(cfg.engine === 'hipfire' ? cfg.hipfire && cfg.hipfire.ctx : cfg.engine === 'strata' ? cfg.maxContext : cfg.ctx);
    return Number.isFinite(n) && n > 0 ? n : null;
};
const mtpOf = (cfg) => (engineOf(cfg) === 'llama' ? /draft-mtp/.test(String(cfg.specType || '')) : engineOf(cfg) === 'kit' ? cfg.draft === true : null);
const kvOf = (cfg) => {
    if (engineOf(cfg) === 'kit') return cfg.kv || null;
    if (engineOf(cfg) !== 'llama' || !cfg.cacheK) return null;
    return cfg.cacheV && cfg.cacheV !== cfg.cacheK ? `${cfg.cacheK}/${cfg.cacheV}` : cfg.cacheK;
};
const isKit = (cfg) => cfg.note === KIT_TAG;

// The model a profile belongs to: a kit preset by its name less make-profiles.py's "-mtp" / "-<N>k" (two files of one
// model, the MTP repack and the plain one, are one model); a llama-server profile by its model file; a Strata or hipfire
// profile is its own.
function groupKey(name, cfg) {
    if (isKit(cfg)) return name.replace(/(-mtp)?-\d+k$/i, '');
    const e = engineOf(cfg);
    if (fileEngine(cfg) && cfg.modelPath) return fileOf(cfg).toLowerCase();
    return `${e}:${name}`;
}
// "drafting" for the kit's engines (their draft model or block), "MTP" for llama.cpp, as llm-launch says it
const draftWord = (cfg) => (engineOf(cfg) === 'kit' && cfg.kitEngine !== 'exl3' ? 'drafting' : 'MTP');

function variantLabel(cfg) {
    const ctx = ctxOf(cfg);
    const mtp = mtpOf(cfg);
    const kv = kvOf(cfg);
    return [ctx ? `${ctx.toLocaleString('en-US')} tokens` : 'context as saved', mtp == null ? null : `${draftWord(cfg)} ${mtp ? 'on' : 'off'}`, kv ? `KV ${kv}` : null].filter(Boolean).join(' · ');
}

// What fits a narrow select: the context and MTP for a kit preset, the context and the name for any other profile.
function shortLabel(name, cfg) {
    const ctx = ctxOf(cfg);
    const head = ctx ? `${ctx.toLocaleString('en-US')} tokens` : 'context as saved';
    if (!isKit(cfg)) return `${head} · ${name}`;
    const mtp = mtpOf(cfg);
    if (engineOf(cfg) === 'kit') return mtp ? `${head} · ${draftWord(cfg)} on` : head;   // a PolyStrata model's contexts differ by size alone
    return mtp == null ? head : `${head} · MTP ${mtp ? 'on' : 'off'}`;
}

// lmdash-serve's arguments for a kit-engine config (server4.js resolveLaunchCommand); anything else is refused here.
function kitLaunchArgs(cfg) {
    const c = cfg || {};
    if (typeof c.modelPath !== 'string' || !path.isAbsolute(c.modelPath)) throw new Error('a kit-engine profile needs its model\'s absolute path');
    const ctx = Number(c.ctx);
    if (!Number.isInteger(ctx) || ctx < 2048) throw new Error('a kit-engine profile needs its ctx (2048 or more)');
    const port = c.port == null ? 8080 : Number(c.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`port ${c.port}: 1024 to 65535`);
    const args = ['--model', c.modelPath, '--ctx', String(ctx), '--port', String(port)];
    if (c.draft === true || c.draft === false) args.push('--draft', c.draft ? 'on' : 'off');
    if (c.thinking != null) {
        if (!KIT_THINKING.levels.includes(c.thinking)) throw new Error(`thinking "${c.thinking}": ${KIT_THINKING.levels.join(', ')}`);
        args.push('--thinking', c.thinking);
    }
    if (c.smallCard === true) args.push('--small-card');
    return args;
}

function entriesOf(profiles) {
    return Object.entries(profiles || {})
        .filter(([, e]) => e && e.config && typeof e.config === 'object')
        .map(([name, e]) => ({ name, config: e.config, savedAt: e.savedAt || 0, lastLoadedAt: e.lastLoadedAt || 0 }));
}

function availOf(availability, name, cfg = null, kitEngineProblem = null) {
    const a = (availability && availability[name]) || {};
    // a kit-engine profile: the kit's lmdash-serve and its engine must be there (the topology knows nothing of them)
    const kitWhy = cfg && engineOf(cfg) === 'kit' && kitEngineProblem ? kitEngineProblem(cfg.kitEngine || 'polystrata') : null;
    if (kitWhy) return { status: 'unavailable', runnable: false, reason: kitWhy, placement: null };
    const status = a.status || 'ready';
    return { status, runnable: status !== 'unavailable', reason: a.reason || '', placement: a.placement || null };
}

// { models, saved, defaultMode } -- see the header. `thinkingOf(config)` -> thinkingFromTemplate(...) for a model's file.
// `scoredRuns`: { profile name: scored runs on its catalog row } (the bench plugin's launch.testedProfiles; the lab);
// `kitEngineProblem(engine)`: why the kit's engine cannot start here, or null.
function buildCatalog({ profiles, availability = {}, now = Date.now(), recent = RECENT, thinkingOf = null, config = {}, scoredRuns = {}, kitEngineProblem = null } = {}) {
    const runsOf = (name) => { const n = Number(scoredRuns && scoredRuns[name]); return Number.isFinite(n) && n > 0 ? n : 0; };
    const tested = (e) => e.config.tested === true || runsOf(e.name) >= TESTED_RUNS;
    const entries = entriesOf(profiles);
    const saved = entries
        .slice()
        .sort((a, b) => (b.lastLoadedAt || b.savedAt) - (a.lastLoadedAt || a.savedAt) || a.name.localeCompare(b.name))
        .map((e) => ({ name: e.name, engine: engineOf(e.config), kitEngine: engineOf(e.config) === 'kit' ? e.config.kitEngine || 'polystrata' : null,
            model: fileEngine(e.config) && e.config.modelPath ? fileOf(e.config).replace(/\.gguf$/i, '') : e.name,
            ctx: ctxOf(e.config), ctxText: ctxOf(e.config) ? ctxLabel(ctxOf(e.config)) : null, label: variantLabel(e.config), lastLoadedAt: e.lastLoadedAt || null,
            tag: isKit(e.config) ? 'kit' : tested(e) ? 'tested' : null, runs: runsOf(e.name) || null, ...availOf(availability, e.name, e.config, kitEngineProblem) }));

    // a model file of a kit preset belongs to that preset's model: a profile of her own for it joins the same entry
    const kitFiles = new Map();
    for (const e of entries) if (isKit(e.config) && e.config.modelPath) kitFiles.set(fileOf(e.config).toLowerCase(), groupKey(e.name, e.config));
    const groups = new Map();
    for (const e of entries) {
        const k = (!isKit(e.config) && fileEngine(e.config) && e.config.modelPath && kitFiles.get(fileOf(e.config).toLowerCase())) || groupKey(e.name, e.config);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(e);
    }
    const rank = { kit: 0, tested: 1, recent: 2 };
    const models = [];
    for (const [key, list] of groups) {
        const kitOnes = list.filter((e) => isKit(e.config));
        const source = kitOnes.length ? 'kit' : list.some(tested) ? 'tested' : list.some((e) => e.lastLoadedAt) ? 'recent' : null;
        if (!source) continue;
        // the variants: the kit's own presets first, then the tested and the used ones (a never-used, untested profile of
        // the same model is under Saved configs only)
        // the lab's names say what a profile is (Kyle 11-29: "opt" = the model's optimal config): at one context an
        // "experimental" setup comes after the others (2026-12-07: the Avalon model proposed its experimental two-card
        // profile, alphabetically first, over its "opt" one-card one)
        const kind = (e) => (/^experimental\b/i.test(e.name) ? 2 : /^opt\b/i.test(e.name) ? 0 : 1);
        const byCtx = (a, b) => (ctxOf(b.config) || 0) - (ctxOf(a.config) || 0) || kind(a) - kind(b) || (b.lastLoadedAt - a.lastLoadedAt) || a.name.localeCompare(b.name);
        const vs = [...kitOnes.sort(byCtx), ...list.filter((e) => !isKit(e.config) && (tested(e) || e.lastLoadedAt)).sort(byCtx)];
        const used = vs.filter((e) => e.lastLoadedAt).sort((a, b) => b.lastLoadedAt - a.lastLoadedAt)[0];
        // never used: the one llm-launch proposes (make-profiles.py's kitDefault), else the largest context with MTP off
        // (Kyle 11-28: MTP off at the full context for the kit's models), never an experimental one while another exists
        const plain = vs.filter((e) => kind(e) < 2);
        const def = used || vs.find((e) => e.config.kitDefault === true) || plain.find((e) => mtpOf(e.config) !== true) || plain[0] || vs[0];
        const first = vs[0];
        const e0 = engineOf(first.config);
        const label = fileEngine(first.config) && first.config.modelPath ? fileOf(first.config).replace(/\.gguf$/i, '').replace(/-mtp$/i, '') : first.name;
        let thinking = null;
        if (e0 === 'kit') thinking = vs.some((e) => e.config.thinking) ? { ...KIT_THINKING, labels: { ...KIT_THINKING.labels } } : null;
        else if (thinkingOf && e0 === 'llama') { try { thinking = thinkingOf(def.config) || null; } catch { thinking = null; } }
        models.push({
            key, label, source, engine: e0, kitEngine: e0 === 'kit' ? first.config.kitEngine || 'polystrata' : null, thinking,
            defaultProfile: def.name, lastUsed: Math.max(...vs.map((e) => e.lastLoadedAt || 0)) || null,
            // a kit preset is named by what it is; any other profile by its name too (two can share a context)
            variants: vs.map((e) => ({ profile: e.name, ctx: ctxOf(e.config), ctxText: ctxOf(e.config) ? ctxLabel(ctxOf(e.config)) : null, mtp: mtpOf(e.config), kv: kvOf(e.config),
                build: engineOf(e.config) === 'llama' ? e.config.build || null : null,
                label: isKit(e.config) ? variantLabel(e.config) : `${variantLabel(e.config)} · ${e.name}`, short: shortLabel(e.name, e.config), tested: isKit(e.config) || tested(e),
                runs: runsOf(e.name) || null, engine: engineOf(e.config), isDefault: e.name === def.name, lastLoadedAt: e.lastLoadedAt || null,
                ...availOf(availability, e.name, e.config, kitEngineProblem) })),
        });
    }
    models.sort((a, b) => rank[a.source] - rank[b.source] || (b.lastUsed || 0) - (a.lastUsed || 0) || a.label.localeCompare(b.label));
    let n = 0;
    const shown = models.filter((m) => m.source !== 'recent' || n++ < recent);
    return { models: shown, saved, defaultMode: defaultMode(config), now };
}

// GET /api/launch/simple's whole answer. `configured`: the dashboard's own "opencode" paths (lib/occonfig.js agentPaths);
// `thinkingOf(config)`: the model's thinking levels (server4.js reads its GGUF chat template). The kit is described by
// labels only: no path leaves the server.
function answer({ profiles, availability = {}, fileConfig = {}, env = process.env, home = os.homedir(), configured = {}, thinkingOf = null, now = Date.now(), scoredRuns = {} } = {}) {
    let kit = null;
    try { const dir = findKit({ config: fileConfig, env, home }); kit = dir ? readKit(dir, { home }) : null; } catch { kit = null; }
    const paths = agentPaths(configured, kit);
    const catalog = buildCatalog({ profiles, availability, now, thinkingOf, config: fileConfig, scoredRuns, kitEngineProblem: (e) => kitEngineProblem(e, { kit, env, home }) });
    return {
        ...catalog,
        kit: kit ? { setup: kit.setup, setupVersion: kit.setupVersion, opencode: kit.opencode, sidebar: kit.sidebar, problems: kit.problems } : null,
        agent: agentSummary({ paths, kit }),
    };
}

// Why a kit-engine profile cannot start here, or null: no kit (or one without lmdash-serve), or its engine not installed
// (install-polystrata.sh / install-exl3.sh leave an INSTALLED stamp in ~/polystrata, ~/exl3; POLYSTRATA_HOME / EXL3_HOME).
// lmdash-serve checks the stamp's version itself; this is only what the menu says first.
function kitEngineProblem(engine, { kit, env = process.env, home = os.homedir() } = {}) {
    if (!kit) return 'it starts through the 8 GB kit (lmdash-serve), and no kit was found here (dashboard.config.json launcher.kit)';
    if (!kit.serve) return 'this kit has no lmdash-serve yet: update it (llm-launch --update)';
    const e = engine === 'exl3' ? 'exl3' : 'polystrata';
    const dir = e === 'exl3' ? (env.EXL3_HOME || path.join(home, 'exl3')) : (env.POLYSTRATA_HOME || path.join(home, 'polystrata'));
    if (!isFile(path.join(dir, 'INSTALLED'))) return `${KIT_ENGINES[e]} is not installed (bash install-${e === 'exl3' ? 'exl3' : 'polystrata'}.sh in the kit)`;
    return null;
}

function defaultMode(config) {
    const d = config && config.launcher && config.launcher.default;
    return d === 'simple' || d === 'advanced' ? d : null;
}

module.exports = { KIT_TAG, MODES, MODE_IDS, TESTED_RUNS, KIT_THINKING, findKit, readKit, subst, lastMode, chatModeDefault, agentPaths, agentSummary, thinkingFromTemplate, buildCatalog, answer, defaultMode,
    groupKey, variantLabel, kitLaunchArgs, kitEngineProblem };
