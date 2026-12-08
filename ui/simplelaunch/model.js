// The Simple launcher (2026-12-02): what decides rather than draws -- for the GUI (ui/simplelaunch/index.js draws it) and
// the TUI's Simple launch (dash-cli src/modes/simplelaunch.js: the same progress reading). Pure functions only.
//
// A classic script, not an ES module, for the same reason as ui/occhat/model.js: Node 20's require() cannot load ESM (and
// dash-cli importing an ES module from here printed Node's module-type warning). It sets `globalThis.SimpleLaunchModel`
// and, under Node's CommonJS loader, `module.exports`.
(function (root) {
'use strict';

const MODES = ['simple', 'advanced'];

// The mode a browser opens in: its own last choice; else dashboard.config.json launcher.default; else Simple (Kyle 12-02:
// the lab too -- each browser remembers its last choice).
function initialMode({ stored = null, configDefault = null } = {}) {
    if (MODES.includes(stored)) return stored;
    if (MODES.includes(configDefault)) return configDefault;
    return 'simple';
}

// What a start sends beside its profile: the thinking level of a kit-engine model (lldash-serve writes it into the run
// config: a start setting, the kit's default when none was picked); null for any other model (its level goes to the
// chat and to opencode).
function startOverrides(model, choice) {
    const t = model && model.thinking;
    if (!t || !t.start) return null;
    const lv = choice && t.levels.includes(choice.thinking) ? choice.thinking : t.default;
    return { thinking: lv };
}

function thinkingLabel(thinking, level) {
    if (thinking && thinking.labels && thinking.labels[level]) return thinking.labels[level];
    return level === 'default' ? "default (the model's own)" : level;
}

// { model, profile }: the menu's pick, kept where it still exists, else the model used most recently (else the first) at
// its default variant.
function selectionFor(catalog, prev) {
    const models = (catalog && catalog.models) || [];
    const recent = models.reduce((best, x) => ((x.lastUsed || 0) > ((best && best.lastUsed) || 0) ? x : best), null);
    const m = (prev && models.find((x) => x.key === prev.model)) || recent || models[0];
    if (!m) return { model: null, profile: null };
    const v = (prev && prev.model === m.key && m.variants.find((x) => x.profile === prev.profile)) || m.variants.find((x) => x.profile === m.defaultProfile) || m.variants[0];
    return { model: m.key, profile: v ? v.profile : null };
}

// The menu entry a profile belongs to (the profile Advanced has loaded, when switching back), or null.
function selectionForProfile(catalog, name) {
    for (const m of (catalog && catalog.models) || []) if (m.variants.some((v) => v.profile === name)) return { model: m.key, profile: name };
    return null;
}

function modelOf(catalog, key) { return ((catalog && catalog.models) || []).find((m) => m.key === key) || null; }

// ---------------------------------------------------------------- progress
// The status stream (/api/status frames: state, error, model, launchConfig, launchCommand) as the launch's progress.
// phase: idle | starting | loading | ready | failed | stopping.
const BANNER = /^(LAUNCH CMD|LOAD WARNING|CARD):/;

function serverUrl(launchConfig, launchCommand) {
    const n = Number(launchConfig && launchConfig.port);
    let port = launchConfig && launchConfig.port != null && Number.isFinite(n) ? n : null;
    if (port == null) { const m = String(launchCommand || '').match(/--port[ =](\d+)/); if (m) port = parseInt(m[1], 10); }
    if (port == null) port = /queue-serve\.sh/.test(String(launchCommand || '')) || (launchConfig && launchConfig.engine === 'strata') ? 8095 : 8080;
    return `http://127.0.0.1:${port}/v1`;
}

function started(p, profile, now) {
    return { ...(p || {}), phase: 'starting', profile, since: now, error: null, note: null, sawActive: false, url: null };
}

function refused(p, error) { return { ...(p || {}), phase: 'failed', error: String(error || 'not started') }; }

function progress(p, data, now) {
    const prev = p || { phase: 'idle', profile: null, since: null, error: null, sawActive: false, url: null, model: null };
    const d = data || {};
    const s = d.state;
    const out = { ...prev };
    if (d.error && !BANNER.test(String(d.error))) out.error = String(d.error);
    if (d.model) out.model = d.model;
    if (s === 'ready') return { ...out, phase: 'ready', url: serverUrl(d.launchConfig, d.launchCommand), error: null, sawActive: true };
    if (s === 'starting' || s === 'loading') {
        return { ...out, phase: s, since: prev.phase === 'starting' || prev.phase === 'loading' ? prev.since : (prev.since || now), sawActive: true };
    }
    if (s === 'stopping') return { ...out, phase: 'stopping' };
    if (s === 'stopped') {
        if (prev.phase === 'failed') return out;
        // stopped while starting or loading: the launch failed (with the reason it gave, when it gave one)
        if ((prev.phase === 'starting' || prev.phase === 'loading') && prev.sawActive) return { ...out, phase: 'failed', error: out.error || 'the model server stopped before it was ready (see Server logs)' };
        if (prev.phase === 'starting') return out;   // Start was just clicked: the stream has not moved yet
        return { ...out, phase: 'idle', url: null, error: null, note: null };
    }
    return out;
}

function seconds(p, now) { return p && p.since ? Math.max(0, Math.round((now - p.since) / 1000)) : 0; }

// ---------------------------------------------------------------- layout
// Kyle 12-07: "Simple launcher = preset configs first; model/context/thinking collapsed by default; while a model runs
// only Kill + the running config show, the rest collapsed so chat history/tabs get the space".
//
// Is a model up, or on its way up or down: the server's own state, or this panel's (Start was just clicked and the
// stream has not moved yet). A server this dashboard did not start (a stopped frame with `external` set) is not.
const ACTIVE_PHASES = ['starting', 'loading', 'ready', 'stopping'];
function isActive(frame, prog) {
    const s = frame && frame.state;
    if (s && s !== 'stopped') return true;
    return ACTIVE_PHASES.includes(prog && prog.phase);
}

// The panel's parts, top to bottom, and which folds are open. Idle: the launch's status when it has something to say (a
// failure), the saved configs (open: each one click from Start), then the model / context / thinking / agent picker
// (folded unless this browser opened it). Running: only the status, with Kill while there is a server to stop
// (starting, loading, ready -- not while it is already stopping), and one fold "Other configs" holding the rest.
// `open`: the folds as they are now ({ saved, picker, others }); `wasActive`: the last draw's `active` (null: first
// draw). A start folds "Other configs" shut; a stop opens the saved configs again; any other redraw keeps them.
function panelLayout({ frame = null, prog = null, open = {}, wasActive = null } = {}) {
    const active = isActive(frame, prog);
    const s = frame && frame.state;
    const o = open || {};
    const changed = wasActive != null && wasActive !== active;
    return {
        active,
        kill: s === 'starting' || s === 'loading' || s === 'ready',
        title: active ? 'Running model' : 'Start a model',
        parts: active ? ['status', 'others'] : ['status', 'saved', 'picker'],
        open: {
            saved: changed && !active ? true : o.saved !== false,
            picker: !!o.picker,
            others: changed ? false : !!o.others,
        },
    };
}

// The running model's file name and the saved config it was started as (known when this panel started it).
function runningNames(prog, frame) {
    const p = prog || {};
    return { model: String(p.model || (frame && frame.model) || '').split('/').pop(), config: p.profile || null };
}

// ---------------------------------------------------------------- opencode
// A shell word: as it is when it is plain, else in single quotes ('it'\''s'). ~ at the start stays unquoted.
function shWord(s) {
    if (/^[\w@%+=:,./~-]+$/.test(s)) return s;
    return `'${s.replace(/'/g, "'\\''")}'`;
}

// The terminal line for opencode on this server (dash-cli `lldash-cli opencode`, lib/occonfig.js), with only the
// choices that differ from what it does anyway.
function opencodeCommand({ dir = '', agent = {}, choice = {} } = {}) {
    const parts = ['lldash-cli', 'opencode'];
    if (dir && String(dir).trim()) parts.push(shWord(String(dir).trim()));
    const a = agent || {};
    if (a.fixed) {
        if (a.modes && choice.mode && choice.mode !== (a.modeDefault || 'autonomous')) parts.push('--mode', choice.mode);
        if (a.sidebar && choice.sidebar === false) parts.push('--no-sidebar');
    } else if (a.source === 'config') {
        const d = a.defaults || {};
        for (const k of ['driver', 'prompt', 'sidebar']) if (choice[k] !== undefined && !!choice[k] !== !!d[k]) parts.push(choice[k] ? `--${k}` : `--no-${k}`);
    }
    if (choice.thinking && choice.thinking !== 'default') parts.push('--think', choice.thinking);
    return parts.join(' ');
}

// The agent chat's settings (ui/occhat's localStorage 'occhat.settings') from the Simple choices: the folder, and the
// kit's setup (its driver and prompt always on, the interaction mode) or the lab's switches. Other settings stay.
function agentChatSettings({ prior = {}, dir = '', agent = {}, choice = {} } = {}) {
    const s = { ...(prior || {}), dir: String(dir || '').trim() };
    const a = agent || {};
    if (a.fixed) { s.driver = true; s.prompt = true; if (a.modes) s.mode = choice.mode || a.modeDefault || 'autonomous'; }
    else if (a.source === 'config') {
        const d = a.defaults || {};
        s.driver = choice.driver !== undefined ? !!choice.driver : !!d.driver;
        s.prompt = choice.prompt !== undefined ? !!choice.prompt : !!d.prompt;
    }
    return s;
}

// ---------------------------------------------------------------- saved configs
function ago(ms) {
    if (!Number.isFinite(ms) || ms < 0) return 'just now';
    const m = Math.floor(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
}

const ENGINE = { strata: 'Strata', hipfire: 'hipfire' };
const KIT_ENGINE = { polystrata: 'PolyStrata', exl3: 'EXL3' };

function savedRows(saved, now = Date.now()) {
    return (saved || []).map((s) => {
        const bits = [s.engine === 'kit' ? KIT_ENGINE[s.kitEngine] || 'kit' : null, s.engine && s.engine !== 'llama' && s.engine !== 'kit' ? ENGINE[s.engine] || s.engine : s.model,
            s.ctx ? `${Number(s.ctx).toLocaleString('en-US')} tokens` : null,
            s.lastLoadedAt ? `used ${ago(now - s.lastLoadedAt)}` : 'never used', s.tag === 'kit' ? 'tested on the kit' : s.tag === 'tested' ? 'tested' : null].filter(Boolean);
        return { name: s.name, meta: bits.join(' · '), runnable: s.runnable !== false, note: s.runnable === false ? `can't run here: ${s.reason || 'unavailable'}` : '' };
    });
}

const api = { initialMode, startOverrides, thinkingLabel, selectionFor, selectionForProfile, modelOf, serverUrl, started, refused, progress, seconds, isActive, panelLayout, runningNames, opencodeCommand, agentChatSettings, ago, savedRows };
root.SimpleLaunchModel = api;
if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
