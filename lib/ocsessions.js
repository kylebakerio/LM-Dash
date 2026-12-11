'use strict';
// The dashboard's opencode chats (Kyle 2026-12-01: "MULTIPLE CONCURRENT CHATS is a core design requirement"). Each chat
// is one opencode session with its own stream, stop and state; the state lives HERE (a page reloaded, or another tab,
// subscribes and gets it as a snapshot), and the registry (a private file) lets the chats outlive a dashboard restart --
// the sessions themselves are opencode's, on disk.
//
// PROCESSES: one `opencode serve` per (directory, setup, model server) -- the chats that match share it, each with its own
// session. Why not one serve for everything: the setup (driver on/off, prompt, permissions, the model's window) is a
// process-wide config, a stuck or crashed opencode then takes down one project's chats only, and stop/cleanup is per
// project. Why not one per chat: two chats in one project would cost two processes for nothing. A serve with no busy
// chat for `idleMs` (30 min) is stopped (its chats keep their sessions and start one again on their next message); at
// `maxServes` (4) the least recently used idle one makes room, and when all are busy a new one is refused.
//
// SAFETY: directories only under the owner's allowlist (dashboard.config.json "agentDirs", set on the machine, never from
// the browser; none = agent chats off), checked after resolving links. The model is always the
// dashboard's own running server (never a queue lane's, never a port named by the browser). opencode gets a minimal
// environment (not the dashboard's), listens on 127.0.0.1 behind a random password, and is killed with the dashboard.
// Permissions default to "allow" (Kyle 12-01: yolo by default, "ask" a toggle); git + opencode's snapshots are the net.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const C = require('./occonfig');
const { OcServe } = require('./ocserve');
const { parseAgyModels, AGY_DEFAULT_MODELS } = require('./agyserve');
const M = require('../ui/occhat/model.js');
const LG = require('./loopguard');
// the one automatic nudge after a loop (Kyle 12-04)
const LOOP_NUDGE = 'Your last reply repeated the same text; stop, and take the next concrete step.';

const GUI_DEFAULTS = Object.freeze({ permissions: 'allow', docs: false, agent: 'build' });
const ENV_KEEP = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL', 'TMPDIR', 'TERM', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'];

function privateDir(home = os.homedir()) { return path.join(home, '.config', 'ai-dashboard', 'opencode'); }
function registryFile(home = os.homedir()) { return path.join(privateDir(home), 'chats.json'); }
// The folders agent chats may work in: dashboard.config.json "agentDirs" (e.g. ["~/code"]; "~/" is the home folder), set
// on the machine, never from the browser. None configured = agent chats are off (the page says how to turn them on).
function agentDirs(config, home = os.homedir()) {
    const list = config && Array.isArray(config.agentDirs) ? config.agentDirs : [];
    return list.filter((d) => typeof d === 'string' && d.trim()).map((d) => path.resolve(d.trim().replace(/^~(?=\/|$)/, home)));
}

// A chat's name in the sidebar (2026-12-10, Kyle: the chat sessions there "just have dates and times. They should be
// automatically named, as well, so it's easy to re-identify them"). An agent chat's title started as its folder's name,
// which on this box is often a timestamped scratch folder, and it was renamed only when the first message arrived while
// the chat still had no history at all -- so a chat that resumed, or whose first message was a lab wake-up, kept its
// "2026-12-10-1432". chatName makes a short human name out of what the owner actually asked; looksTimed spots the dated
// and id-like names so they get replaced instead of shown.
const NAME_MAX = 48;
const TIMED_NAME_RE = /^[\d\W]*\d[\d\s:.TZ+\-/]*$|^(?:session|chat|tmp|scratch|new|[0-9a-f]{8,})\b/i;
function looksTimed(s) {
    const t = String(s == null ? '' : s).trim();
    if (!t) return true;                                   // nothing to show yet
    if (TIMED_NAME_RE.test(t)) return true;                // "2026-12-10-1432", "session-1a2b", "tmp"
    return (t.match(/\d/g) || []).length >= 6 && !/[A-Za-z]{4}/.test(t);   // "Dec 10 14:32", "12-08 9:28"
}
// A name for the chat from its first human message: one line, no feed tags or markdown, cut at a word.
function chatName(text, dir = '', fallback = 'agent chat') {
    const base = dir ? path.basename(String(dir)) : '';
    const keep = (s) => (s && !looksTimed(s) ? s : (base && !looksTimed(base) ? base : fallback));
    const first = String(text == null ? '' : text).split('\n')[0]
        .replace(/^\s*\[[^\]]{1,80}\]\s*/, '')             // "[lab event, automated]" leads a wake-up; it is not the topic
        .replace(/^\((?:agent|cron|lab|request)[^)]{1,80}\)\s*/i, '')   // nor is "(agent: x, request req-1210)"
        .replace(/^[\s"'`*>#\-]+/, '').replace(/[\s"'`*.,;:!?]+$/, '')
        .replace(/\s+/g, ' ').trim();
    if (first.length < 4 || looksTimed(first)) return keep('');
    if (first.length <= NAME_MAX) return first;
    const cut = first.slice(0, NAME_MAX + 1);
    let words = cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:.!?-]+$/, '');
    words = words.replace(/\s+(?:a|an|the|and|or|but|to|of|in|on|for|with|is|if|as|at)\s*$/i, '');   // not "... polystrata but…"
    return `${words.length >= 10 ? words : cut.trim()}…`;
}

function minimalEnv(env) {
    const out = {};
    for (const k of ENV_KEEP) if (env[k] != null) out[k] = env[k];
    return out;
}

// The dashboard's own running server as a target (server4.js state: {state, model, launchConfig, launchCommand}).
async function ownTarget(st, fetchImpl = globalThis.fetch) {
    if (!st || st.state !== 'ready') throw new Error(`no model is running${st && st.state ? ` (${st.state})` : ''}: launch one first`);
    const port = C.ownServerPort(st.launchConfig, st.launchCommand);
    let ctx = null;
    try {
        const r = await fetchImpl(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(3000) });
        if (r.ok) ctx = C.slotCtx(await r.json());
    } catch { /* the launch's */ }
    // the engine's real served id (12-10: Radiance rejects any other name than its own; llama.cpp ignores it)
    let servedId = null;
    try {
        const r = await fetchImpl(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(3000) });
        if (r.ok) { const d = await r.json(); const id = d && Array.isArray(d.data) && d.data[0] && d.data[0].id; if (typeof id === 'string' && id) servedId = id; }
    } catch { /* unknown: the alias is sent */ }
    ctx = ctx || C.ctxFromLaunch(st.launchConfig, st.launchCommand);
    if (!ctx) throw new Error('the model server\'s context is unknown');
    const lc = st.launchConfig || {};
    const engine = lc.engine ? String(lc.engine) : /queue-serve\.sh/.test(String(st.launchCommand || '')) ? 'strata' : 'llama';
    return { baseURL: `http://127.0.0.1:${port}/v1`, port, ctx, model: st.model || '', engine, servedId };
}

// The task driver's state for one session (the sidebar's rule: its default dir, the session id made file-safe): the
// GUI's task list. {tasks: [{id, title, status}]} or null.
function driverTasksDir(env = process.env, home = os.homedir()) {
    return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'task-driver');
}
function driverTaskFileName(sessionID) {
    return String(sessionID).replace(/[^A-Za-z0-9_-]/g, '_') + '.json';
}
function driverTasks(sessionID, env = process.env, home = os.homedir()) {
    const dir = driverTasksDir(env, home);
    try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, driverTaskFileName(sessionID)), 'utf8'));
        if (!Array.isArray(j.tasks)) return null;
        return { tasks: j.tasks.filter((t) => t && typeof t === 'object').map((t) => ({ id: t.id, title: String(t.title || '').slice(0, 200), status: String(t.status || '') })) };
    } catch { return null; }
}

// AGENT BACKENDS (Kyle 12-01: "launch gemini or claude from there as well"). The chat layer -- this manager's chats, the
// routes, the gate, the allowlist, the page -- is the same for every agent; a backend is what runs one chat's session.
// opencode is the one built. Claude Code (the `claude` CLI: one `claude -p --output-format stream-json --resume <id>`
// process per message, its events mapped onto the same chat state) and Gemini CLI are listed with what this machine
// has, and refused when asked for (docs: /data/tmp/lldash-opencode/DESIGN.md "Backends").
// 2026-12-04: Claude Code is built (lib/ccserve.js: `claude -p` per message with its own token file); a check (`checks`)
// can hold a built backend back with a note (no token yet), which the page shows.
const CLAUDE_MODELS = [
    { id: 'opus', label: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'haiku', label: 'Claude Haiku', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
];

const BACKENDS = [
    { id: 'opencode', name: 'opencode', bin: 'opencode', built: true },
    { id: 'claude', name: 'Claude Code', bin: 'claude', built: true, models: CLAUDE_MODELS },
    { id: 'agy', name: 'Gemini (agy)', bin: 'agy', built: true, models: AGY_DEFAULT_MODELS },
];
// What this machine has, found once in the background (`--version` of each CLI, async): a request never waits on a
// child process. Until it is in, list() answers with the versions unknown.
function createBackendDetector({ env = process.env, home = os.homedir(), execFile = require('child_process').execFile, checks = {} } = {}) {
    let found = null;
    const which = (bin) => {
        const dirs = String(env.PATH || '').split(path.delimiter).concat([path.join(home, '.local', 'bin'), path.join(home, '.opencode', 'bin')]);
        for (const d of dirs) { if (!d) continue; const f = path.join(d, bin); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ } }
        return null;
    };
    const version = (f) => new Promise((resolve) => {
        try {
            execFile(f, ['--version'], { encoding: 'utf8', timeout: 15000 }, (err, out) => resolve(err ? 'unknown' : String(out).trim().split('\n').pop()));
        } catch { resolve('unknown'); }
    });
    const agyModels = (f) => new Promise((resolve) => {
        try {
            execFile(f, ['models'], { encoding: 'utf8', timeout: 15000 }, (err, out) => {
                if (err) return resolve(AGY_DEFAULT_MODELS);
                const parsed = parseAgyModels(out);
                resolve(parsed.length ? parsed : AGY_DEFAULT_MODELS);
            });
        } catch { resolve(AGY_DEFAULT_MODELS); }
    });
    const done = Promise.all(BACKENDS.map(async (b) => {
        const f = which(b.bin);
        const ver = f ? await version(f) : null;
        const models = b.id === 'agy' ? (f ? await agyModels(f) : AGY_DEFAULT_MODELS) : (b.models || null);
        return { id: b.id, name: b.name, installed: !!f, version: ver, available: b.built && !!f, ...(models ? { models } : {}) };
    })).then((list) => { found = list; return list; });
    const withChecks = (b) => {
        const note = checks[b.id] ? checks[b.id]() : null;
        return note ? { ...b, available: false, note } : b;
    };
    return {
        list: () => (found || BACKENDS.map((b) => ({ id: b.id, name: b.name, installed: null, version: null, available: b.built, ...(b.models ? { models: b.models } : {}) }))).map(withChecks),
        ready: () => done,
        which,
    };
}

// a model file as a name: no folder, no .gguf, no shard suffix
const shortModel = (m) => (m ? String(m).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '') || null : null);

function writePrivateJson(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
}

function createManager({ home = os.homedir(), paths = C.agentPaths(home, {}), env = process.env, allowRoots = [], target, ServeImpl = OcServe,
    maxServes = 4, idleMs = 30 * 60 * 1000, sweepMs = 60 * 1000, now = Date.now, defaults: given = null, log = () => {}, expireMs = 0, permissions = null,
    altBackends = {}, pins = new Map(), loopGuard = {}, onLoop = () => {}, onActivity = () => {}, nudgeWaitMs = 30000, abortWaitMs = 2000, staleIdleMs = 3000,
    questions = true, questionTimeoutMs = 30 * 60 * 1000, modeDefault = () => null, limitReset = null, timeZone = () => null } = {}) {
    // USAGE LIMITS (2026-12-08, Kyle: "when a backend hits a usage limit, grey it out in the agent picker with a clock showing
    // when the limit resets ... never start a turn on it while it's greyed"): a turn's error that reads as a usage limit
    // (Claude's 429 text carries the reset; Gemini's comes from limitReset -> `agy usage`) marks its backend limited until
    // then (an hour when nothing says). While limited: no switch to it, no turn on it -- the owner's message waits in the
    // chat's queue (it goes when the limit passes or he switches agent), an automated one (a wake, a cron) is not delivered
    // (its plugin keeps it unread / unfired).
    // modeDefault(): a new chat's interaction mode where an interaction-mode plugin is named (the 8 GB kit, 2026-12-08: the
    // mode its owner last picked in the terminal, else autonomous); the chat keeps it until its settings change it.
    // questions: opencode's question tool is offered (the dashboard's page answers it, 2026-12-07); questionTimeoutMs: with
    // no answer in that long the agent is told to go on on its own judgment (a lab wake waits while a question does)
    // loopGuard: lib/loopguard.js thresholds (dashboard.config.json opencode.loopGuard; {off: true} = none); onLoop(event):
    // each trigger, for the log. LOOP GUARD (2026-12-04): a response that loops is aborted with a note in the chat, ONE
    // automatic nudge follows; a second loop in the same turn stops the turn and is raised (banner + the plugin's alert).
    const loopOff = loopGuard === false || (loopGuard && loopGuard.off === true);
    // altBackends: {id: ({dir, settings, env, options}) => a serve with OcServe's interface} (claude: lib/ccserve.js).
    // pins: key -> definition -- PINNED CHATS (2026-12-04; a plugin's, e.g. the bench plugin's lab manager): one long chat
    // per key in a folder the plugin names (set on the machine, deliberately not under agentDirs). Its HISTORY is the
    // plugin's thread (def.history()), not any one backend's session, so switching its agent (switchBackend) keeps the
    // same chat and the same history: the new backend's session is seeded (def.prelude({fresh: true})) and its turns are
    // appended to the same thread (def.record). Any browser that passes the gate with it ticked attaches (the owner
    // moves); it never expires. Definition: {title, dir() -> folder|null, settings (forced), history() -> messages,
    // record(turn), prelude({automated, fresh, backend}) -> text|null (sent ahead of the message, not shown as the
    // owner's), sent({automated, ok}) (the message, prelude included, reached the backend or not), onStart({backend}),
    // defaultBackend() (a bare tick's agent), refuse({backend, target}) -> reason|null (a model server it will not run on), backendOptions(backend) -> {permission (opencode) | ask, deny, model, permissions
    // (claude)}, controls() -> [{key, type: checkbox|select, label, value, options}], control(key, value)}.
    // yolo by default (Kyle 12-01) unless the owner chose "ask" (opencode.permissions); the task driver, prompt and sidebar
    // on where their files are configured
    const defaults = given || { ...GUI_DEFAULTS, ...C.availableDefaults(paths), ...(permissions === 'ask' || permissions === 'allow' ? { permissions } : {}) };
    const roots = (allowRoots || []).map((r) => { try { return fs.realpathSync(r); } catch { return path.resolve(r); } });
    const limits = new Map();    // backend -> {until, text, estimated, timer}
    const LIMIT_RE = /usage limit|limit reached|hit your (?:usage )?limit|out of (?:extra )?usage|quota (?:exceeded|exhausted|limit|reached)|resource.?exhausted|exhausted your capacity|too many requests|rate.?limit|\b429\b/i;
    const zone = () => { const z = timeZone && timeZone(); if (z) { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch { /* the machine's */ } } return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; };
    function zoneAt(ms, hh, mm, tz) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
        const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(ms / 60000) * 60000;
        return Date.UTC(+p.year, +p.month - 1, +p.day, hh, mm) - off;
    }
    // when the limit a backend's error names resets (ms), or null
    function parseReset(text, t) {
        const s = String(text || '');
        let m = /\|(\d{10})\b/.exec(s);
        if (m) return Number(m[1]) * 1000;
        m = /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2}|\s+[A-Z]{2,5}))\b/.exec(s);
        if (m) {
            const parsed = Date.parse(m[1]);
            if (Number.isFinite(parsed) && parsed > t) return parsed;
        }
        m = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([A-Za-z_]+\/[A-Za-z_+-]+)\))?/i.exec(s);
        if (m) {
            let tz = zone();
            if (m[4]) { try { new Intl.DateTimeFormat('en-US', { timeZone: m[4] }); tz = m[4]; } catch { /* keep */ } }
            let at = zoneAt(t, (Number(m[1]) % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0), Number(m[2] || 0), tz);
            if (at <= t) at += 24 * 3600 * 1000;
            return at;
        }
        m = /(?:try again|resets?|retry)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)[\s,]*)+)/i.exec(s);
        if (m) {
            let add = 0;
            const unitRe = /(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
            let u;
            while ((u = unitRe.exec(m[1])) !== null) {
                const n = Number(u[1]);
                const ch = u[2][0].toLowerCase();
                add += ch === 'd' ? n * 86400000 : ch === 'h' ? n * 3600000 : ch === 'm' ? n * 60000 : n * 1000;
            }
            if (add > 0) return t + add;
        }
        return null;
    }
    const BACKEND_NAMES = { claude: 'Claude Code', agy: 'Gemini (agy)', opencode: 'the local model (opencode)' };
    const limitClock = (l) => `${l.estimated ? 'about ' : ''}${new Date(l.until).toLocaleTimeString('en-US', { timeZone: zone(), hour: 'numeric', minute: '2-digit' })}`;
    const limitWhy = (b, l) => `${BACKEND_NAMES[b] || b} is at its usage limit until ${limitClock(l)}`;
    function limitOf(backend) {
        const l = limits.get(backend);
        if (!l) return null;
        if (l.until <= now()) {
            if (l.timer) clearTimeout(l.timer);
            limits.delete(backend);
            return null;
        }
        return l;
    }
    function limitInfo(backend) {
        const l = limitOf(backend);
        return l ? { backend, name: BACKEND_NAMES[backend] || backend, until: l.until, clock: limitClock(l), estimated: !!l.estimated } : null;
    }
    function notifyBackendLimit(backend) {
        const info = limitInfo(backend);
        for (const c of chats.values()) {
            if ((c.backend || 'opencode') === backend) notify(c, { type: 'lldash.limit', backend, limit: info });
        }
    }
    async function noteLimit(backend, text) {
        if (!backend || backend === 'opencode' || !LIMIT_RE.test(String(text || ''))) return;
        const t = now();
        let until = parseReset(text, t), estimated = false;
        if (!until && typeof limitReset === 'function') { try { until = await limitReset(backend, text); } catch { /* none */ } }
        if (!until || until <= t) { until = t + 60 * 60 * 1000; estimated = true; }
        const prev = limits.get(backend);
        if (prev && prev.timer) clearTimeout(prev.timer);
        const rec = { until, text: String(text).slice(0, 300), estimated, timer: null };
        const delay = until - t;
        if (delay > 0 && delay <= 24 * 3600 * 1000) {
            rec.timer = setTimeout(() => {
                if (now() < until) return;
                if (limits.get(backend) === rec) {
                    limits.delete(backend);
                    notifyBackendLimit(backend);
                    for (const c of chats.values()) {
                        if ((c.backend || 'opencode') === backend && c.queue && c.queue.length && !c.turn && !(c.state && c.state.busy)) {
                            drain(c);
                        }
                    }
                }
            }, Math.max(50, delay));
            if (rec.timer.unref) rec.timer.unref();
        }
        limits.set(backend, rec);
        log(`${backend}: usage limit until ${new Date(until).toISOString()}${estimated ? ' (estimated)' : ''}`);
        notifyBackendLimit(backend);
    }
    const chats = new Map();     // id -> chat
    const loading = new Map();   // id -> Promise<chat|null> (deduplicates concurrent load() calls)
    const serves = new Map();    // key -> entry
    const reg = registryFile(home);
    const base = path.join(privateDir(home), 'launches');

    const readReg = () => { try { return JSON.parse(fs.readFileSync(reg, 'utf8')).chats || {}; } catch { return {}; } };
    const saveChat = (c) => { const all = readReg(); all[c.id] = { dir: c.dir, settings: c.settings, sessionID: c.sessionID, title: c.title, ...(c.customTitle ? { customTitle: true } : {}), owner: c.owner || null, backend: c.backend || 'opencode', pinned: c.pinned || null, fresh: !!c.fresh, createdAt: c.createdAt, updatedAt: c.updatedAt, ...(c.modelKeys && c.modelKeys.size ? { modelKeys: [...c.modelKeys] } : {}), ...(c.questionSync ? { questionSync: c.questionSync } : {}), ...(c.queue && c.queue.length ? { queue: c.queue.map((q) => ({ id: q.id, text: q.text, variant: q.variant || null, ...(q.later ? { later: true } : {}) })) } : {}), ...(c.pendingBackend ? { pendingBackend: c.pendingBackend } : {}), ...(c.activeTurn ? { activeTurn: c.activeTurn } : {}) }; writePrivateJson(reg, { chats: all }); };
    // The opencode model ids this chat's session has used (2026-12-07): the live model is named by its window
    // (lldash-<N>k), and after the served model changes opencode still reads the older messages' ids -- each stays an alias
    // of the live model (lib/occonfig.js buildConfig aliases). From the session's messages and every serve it ran on;
    // kept in the registry, so a dashboard restart remembers them.
    const MODEL_KEY_RE = /^lldash-[0-9]+k?$/;
    function noteModelKeys(c, extra = []) {
        if (!c.modelKeys) c.modelKeys = new Set();
        const before = c.modelKeys.size;
        const add = (k) => { if (typeof k === 'string' && MODEL_KEY_RE.test(k)) c.modelKeys.add(k); };
        for (const msg of (c.state && c.state.messages) || []) {
            const i = msg && msg.info;
            if (!i) continue;
            if (i.providerID === C.PROVIDER) add(i.modelID);
            if (i.model && i.model.providerID === C.PROVIDER) add(i.model.modelID);
        }
        for (const k of extra) add(k);
        if (c.modelKeys.size > 40) c.modelKeys = new Set([...c.modelKeys].slice(-40));
        return c.modelKeys.size !== before;
    }
    // a chat never expires by default (expireMs <= 0); if positive expireMs is configured, idle non-pinned chats expire
    const expired = (c) => expireMs > 0 && Number.isFinite(expireMs) && !c.pinned && now() - (c.updatedAt || c.createdAt || 0) > expireMs;
    const pinDef = (key) => (key && pins.get(key)) || null;
    const pinDir = (key) => { const d = pinDef(key); const dir = d && d.dir(); if (!dir) return null; try { return fs.realpathSync(dir); } catch { return null; } };
    const pinCall = (c, fn, ...a) => { const d = c && pinDef(c.pinned); if (!d || typeof d[fn] !== 'function') return undefined; try { return d[fn](...a); } catch (err) { log(`pinned ${c.pinned} ${fn}: ${err.message}`); return undefined; } };
    const pinState = (key, sid) => {
        const d = pinDef(key);
        let list = [];
        try { list = (d && d.history && d.history()) || []; } catch (err) { log(`pinned ${key} history: ${err.message}`); }
        // the owner's own messages show as "you" (info.from 'owner'), the plugin's automated ones as follow-ups
        const sent = list.filter((m) => m && m.info && m.info.role === 'user' && m.info.from === 'owner').map((m) => (m.parts || []).filter((x) => x.type === 'text').map((x) => x.text || '').join('\n'));
        return M.fromMessages(sid, list, { sent });
    };
    const backendOk = (b) => b === 'opencode' || typeof altBackends[b] === 'function';
    const dropChat = (id) => { const all = readReg(); if (all[id]) { delete all[id]; writePrivateJson(reg, { chats: all }); } };

    function allowedDir(dir) {
        if (!roots.length) throw new Error('agent chats are off on this dashboard: list the folders they may work in as "agentDirs" in dashboard.config.json (e.g. ["~/code"]) and restart it');
        if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('the directory must be an absolute path');
        let real;
        try { real = fs.realpathSync(dir); } catch { throw new Error(`${dir} is not a directory`); }
        if (!fs.statSync(real).isDirectory()) throw new Error(`${dir} is not a directory`);
        // "/" in agentDirs = any folder (Kyle 12-10: "I should be able to pick any directory I damn well please")
        if (!roots.some((r) => r === path.sep || real === r || real.startsWith(r + path.sep))) throw new Error(`${dir} is not under the allowed directories (${roots.join(', ')})`);
        return real;
    }

    const notify = (c, evt) => { for (const fn of [...c.subs]) { try { fn(evt); } catch { /* a gone client */ } } };
    const isBusy = (e) => [...e.chats].some((id) => chats.get(id) && chats.get(id).state && chats.get(id).state.busy);

    // Push task-driver task list changes directly over SSE (2026-12-06: replaces 5s browser polling).
    function pushDriverTasks(c, force = false) {
        if (!c || !(c.settings && c.settings.driver) || !c.sessionID) return;
        const t = driverTasks(c.sessionID, env, home) || { tasks: [] };
        const sig = JSON.stringify(t.tasks);
        if (!force && sig === c._tasksSig) return;
        c._tasksSig = sig;
        notify(c, { type: 'lldash.tasks', tasks: t.tasks });
    }
    let tasksWatcher = null;
    const tasksDebounce = new Map();
    function ensureTasksWatch() {
        if (tasksWatcher) return;
        const dir = driverTasksDir(env, home);
        try {
            if (!fs.existsSync(dir)) return;
            tasksWatcher = fs.watch(dir, { persistent: false }, (_ev, fname) => {
                const key = fname ? String(fname) : '*';
                if (tasksDebounce.has(key)) clearTimeout(tasksDebounce.get(key));
                const t = setTimeout(() => {
                    tasksDebounce.delete(key);
                    for (const c of chats.values()) {
                        if (!c.subs.size || !(c.settings && c.settings.driver) || !c.sessionID) continue;
                        if (key === '*' || driverTaskFileName(c.sessionID) === key) pushDriverTasks(c);
                    }
                }, 50);
                if (t.unref) t.unref();
                tasksDebounce.set(key, t);
            });
            tasksWatcher.on('error', () => { try { tasksWatcher.close(); } catch { /* ignore */ } tasksWatcher = null; });
        } catch { /* dir missing or unwatchable; SSE tool-completion hooks still push */ }
    }
    function closeTasksWatch() {
        for (const t of tasksDebounce.values()) clearTimeout(t);
        tasksDebounce.clear();
        if (tasksWatcher) { try { tasksWatcher.close(); } catch { /* ignore */ } tasksWatcher = null; }
    }

    function dispatch(entry, evt) {
        entry.lastActive = now();
        const sid = M.sidOf(evt.properties);
        for (const id of entry.chats) {
            const c = chats.get(id);
            if (!c || !c.state || (sid && sid !== c.sessionID)) continue;
            const next = M.reduce(c.state, evt);
            if (next && next.error && next.error !== (c.state && c.state.error)) noteLimit(c.backend || 'opencode', next.error).catch(() => {});
            if (next !== c.state) {
                const was = c.state.busy;
                // A STALE IDLE (2026-12-07): opencode ends a turn with two idle signals (session.status idle, session.idle).
                // The first ends it and the queue's next turn starts at once; the second -- the OLD turn's -- then "ended"
                // the new one: the old turn was recorded twice and the one-turn lock let go while the new turn ran. Until the
                // server says busy for the turn we started (c.awaitBusy), an idle is held back; one that is not followed by
                // busy within STALE_IDLE_MS (a turn that failed before it began) ends the turn after all.
                if (was && !next.busy && c.awaitBusy) {
                    c.state = { ...next, busy: true, status: 'busy' };
                    if (!c.staleIdleTimer) {
                        c.staleIdleTimer = setTimeout(() => {
                            c.staleIdleTimer = null;
                            if (!c.awaitBusy || !c.state || !c.state.busy) return;
                            c.awaitBusy = 0;
                            c.state = { ...c.state, busy: false, status: 'idle' };
                            notify(c, { type: 'session.idle', properties: { sessionID: c.sessionID } });
                            if (c.pinned) recordTurn(c);
                            turnEnded(c);
                        }, staleIdleMs);
                        if (c.staleIdleTimer.unref) c.staleIdleTimer.unref();
                    }
                    continue;
                }
                if (next.busy && evt.type === 'session.status') clearAwaitBusy(c);   // the server's own busy: this turn is under way
                c.state = next; c.updatedAt = now(); notify(c, evt);
                if (evt.type === 'question.asked' && evt.properties && evt.properties.id) armQuestion(c, evt.properties);
                else if (evt.type === 'question.replied' || evt.type === 'question.rejected') disarmQuestion(c, evt.properties && (evt.properties.requestID || evt.properties.id));
                try { onActivity(c); } catch { /* ignore */ }
                if (c.pinned && was && !next.busy) recordTurn(c);
                if (was && !next.busy) turnEnded(c);
                if (!loopOff && next.busy && evt.type === 'message.part.updated') watchLoop(c, evt.properties && evt.properties.part);
                const part = evt.type === 'message.part.updated' && evt.properties && evt.properties.part;
                const toolDone = part && part.type === 'tool' && part.state && part.state.status === 'completed';
                if (c.settings && c.settings.driver && (toolDone || evt.type === 'todo.updated' || evt.type === 'session.idle' || (was && !next.busy))) {
                    ensureTasksWatch();
                    pushDriverTasks(c);
                }
            }
        }
    }

    // OPENCODE'S QUESTION TOOL (2026-12-07, Kyle: "support opencode's 'ask a question' in the chat"; 12-04 it froze the
    // Lab manager for 5 h with nothing to answer it). The page shows the question and answers it (answerQuestion /
    // rejectQuestion: opencode's own POST /question/:id/reply | reject); Stop rejects it (OcServe.abort). With no answer
    // in questionTimeoutMs the agent is answered for the owner -- go on with your best judgment and list the question and
    // what you assumed -- or, for a question that takes no typed answer, it is dismissed; said in the chat either way.
    const waitWords = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);
    const questionNote = () => `(no answer within ${waitWords(questionTimeoutMs)}: the user may be away. Go on with your best judgment, and at the end of your reply list this question and what you assumed.)`;
    function armQuestion(c, q) {
        if (!c.qTimers) c.qTimers = new Map();
        if (c.qTimers.has(q.id)) return;
        const expiresAt = now() + questionTimeoutMs;
        const t = setTimeout(() => { timeoutQuestion(c, q.id).catch((err) => log(`question ${q.id}: ${err.message}`)); }, questionTimeoutMs);
        if (t.unref) t.unref();
        c.qTimers.set(q.id, t);
        c.state = { ...c.state, questions: (c.state.questions || []).map((x) => (x.id === q.id ? { ...x, expiresAt } : x)) };
        notify(c, { type: 'lldash.question', id: q.id, expiresAt });
    }
    function disarmQuestion(c, id) { if (c && c.qTimers && c.qTimers.has(id)) { clearTimeout(c.qTimers.get(id)); c.qTimers.delete(id); } }
    function disarmQuestions(c) { if (c && c.qTimers) { for (const t of c.qTimers.values()) clearTimeout(t); c.qTimers.clear(); } }
    async function timeoutQuestion(c, id) {
        if (c.qTimers) c.qTimers.delete(id);
        const q = ((c.state && c.state.questions) || []).find((x) => x.id === id);
        const e = c.serveKey && serves.get(c.serveKey);
        if (!q || !e) return;
        const typed = (q.questions || []).every((x) => x && x.custom !== false);
        const note = `question: no answer in ${waitWords(questionTimeoutMs)} -- ${typed ? 'the agent was told to go on with its best judgment and list what it assumed' : 'it was dismissed'}`;
        if (typed) await e.serve.replyQuestion(id, c.dir, (q.questions.length ? q.questions : [null]).map(() => [questionNote()]));
        else await e.serve.rejectQuestion(id, c.dir);
        if (c.pinned) pinCall(c, 'record', { role: 'note', text: note, backend: c.backend || 'opencode' });
        const nid = `question_${now()}`;
        c.state = { ...c.state, messages: c.state.messages.concat([{ info: { id: nid, role: 'user', time: { created: now() } }, parts: [{ id: `${nid}:0`, type: 'text', text: `[${note}]` }] }]) };
        notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
    }
    const badAnswers = () => { const e = new Error('answers: one list per question, each the labels picked or the text typed'); e.status = 400; return e; };
    async function answerQuestion(id, requestId, answers) {
        if (!Array.isArray(answers) || !answers.length || answers.length > 20 || !answers.every((a) => Array.isArray(a) && a.length <= 50 && a.every((x) => typeof x === 'string' && x.length <= 8000))) throw badAnswers();
        const c = await need(id);
        disarmQuestion(c, requestId);
        const e = await ensureServe(c);
        return e.serve.replyQuestion(String(requestId), c.dir, answers);
    }
    async function rejectQuestion(id, requestId) {
        const c = await need(id);
        disarmQuestion(c, requestId);
        const e = await ensureServe(c);
        return e.serve.rejectQuestion(String(requestId), c.dir);
    }

    function clearAwaitBusy(c) {
        c.awaitBusy = 0;
        if (c.staleIdleTimer) { clearTimeout(c.staleIdleTimer); c.staleIdleTimer = null; }
    }

    async function stopEntry(entry) {
        serves.delete(entry.key);
        if (entry.close) entry.close();
        for (const id of entry.chats) { const c = chats.get(id); if (c && c.serveKey === entry.key) { c.serveKey = null; notify(c, { type: 'lldash.serve', status: 'stopped' }); } }
        try { await entry.serve.stop(); } catch { /* gone */ }
    }

    async function makeRoom(backend = 'opencode') {
        if (backend !== 'opencode') return;
        const ocServes = [...serves.values()].filter((e) => (e.backend || 'opencode') === 'opencode');
        if (ocServes.length < maxServes) return;
        const idle = ocServes.filter((e) => !isBusy(e)).sort((x, y) => x.lastActive - y.lastActive);
        if (!idle.length) throw new Error(`all ${maxServes} opencode processes are busy: stop one first`);
        await stopEntry(idle[0]);
    }

    // The serve this chat's setup needs now (the model server may have changed since the last message).
    async function ensureServe(c) {
        const backend = c.backend || 'opencode';
        let started = false;
        const s = C.normalizeSettings(c.settings, defaults);
        const t = backend === 'opencode' ? await target() : null;
        // a pinned chat's plugin may refuse a model server (the lab manager runs on ONE named model only)
        const why = c.pinned && t ? pinCall(c, 'refuse', { backend, target: t }) : null;
        if (why) { const e = new Error(why); e.needModel = true; throw e; }   // the plugin wants its own model there (waitForModel)
        const opts = (c.pinned && pinCall(c, 'backendOptions', backend)) || {};
        // the model ids the session used, beside the live one (stable once used: the live id is not among them)
        const liveKey = backend === 'opencode' ? C.modelKey(s.window || t.ctx) : null;
        if (backend === 'opencode' && noteModelKeys(c)) saveChat(c);
        const aliases = backend === 'opencode' ? [...(c.modelKeys || [])].filter((k) => k !== liveKey).sort() : [];
        const key = backend === 'opencode' ? JSON.stringify([c.dir, s, t.baseURL, t.ctx, opts, aliases]) : JSON.stringify([backend, c.dir, s, opts]);
        // never move a chat to another serve while its turn runs (12-04: a setting changed mid-turn -- the lab's yolo box, a
        // 30 s wake check -- moved the chat, the running turn's events no longer reached it, its end never came, and the
        // owner's queued messages waited forever): the next turn picks the new setup
        if (c.serveKey && c.serveKey !== key && c.state && c.state.busy && serves.has(c.serveKey)) {
            const cur = serves.get(c.serveKey);
            await cur.ready;
            cur.lastActive = now();
            return cur;
        }
        let entry = serves.get(key);
        if (!entry) {
            await makeRoom(backend);
            entry = serves.get(key);     // another chat may have started it meanwhile
        }
        if (!entry) {
            let launch = null, serve;
            if (backend === 'opencode') {
                launch = C.prepareLaunch({ base, target: t, settings: s, paths, mode: 'serve', env: minimalEnv(env), defaults, extra: { dir: c.dir, runner: 'dashboard' }, permission: opts.permission || null, aliases, questions });
                serve = new ServeImpl({ bin: C.opencodeBin(paths, env, home), cwd: c.dir, env: launch.env });
            } else serve = altBackends[backend]({ dir: c.dir, settings: s, env: minimalEnv(env), options: opts });
            const e = { key, backend, dir: c.dir, serve, launch, chats: new Set(), lastActive: now(), close: null, ready: null };
            entry = e;
            serves.set(key, e);
            serve.onExit = () => { if (serves.get(key) === e) { serves.delete(key); for (const id of e.chats) { const ch = chats.get(id); if (ch) { ch.serveKey = null; notify(ch, { type: 'lldash.serve', status: 'exited' }); turnEnded(ch); } } } };
            // the chats asking for this serve while it starts wait for the same start
            e.ready = (async () => {
                try { await serve.start(); } catch (err) { if (serves.get(key) === e) serves.delete(key); try { await serve.stop(); } catch { /* gone */ } throw err; }
                e.close = serve.subscribe(c.dir, (evt) => dispatch(e, evt));
                log(`${backend} ${backend === 'opencode' ? 'serve ' : ''}started for ${c.dir} (${serves.size} running)`);
            })();
            started = true;
        }
        await entry.ready;
        if (c.serveKey && c.serveKey !== key) { const old = serves.get(c.serveKey); if (old) old.chats.delete(c.id); }
        entry.chats.add(c.id);
        entry.lastActive = now();
        c.serveKey = key;
        // the model this chat's turns run on, for its thread's labels (12-08: "local: Qwen4-35B-A3B-UD-IQ4_XS", Gemini's own)
        c.agentModel = backend === 'opencode' ? shortModel(t.model) : (s.model || opts.model || null);
        c.targetBase = backend === 'opencode' && t ? String(t.baseURL || '').replace(/\/v1\/?$/, '') : null;
        if (liveKey && noteModelKeys(c, [liveKey])) saveChat(c);   // the session's next messages carry the live id
        if (started && c.pinned) pinCall(c, 'onStart', { backend });   // a backend (re)started: the plugin's catch-up
        return entry;
    }

    // The owner's queued messages as the page shows them (2026-12-07: each with its id, so Edit and Delete name one)
    const queuedList = (c) => (c.queue || []).map((q) => ({ id: q.id, text: q.text, ...(q.later ? { later: true } : {}) }));
    function summary(c) {
        const bk = c.backend || 'opencode';
        const lim = limitInfo(bk);
        const out = { id: c.id, dir: c.dir, title: c.title, settings: c.settings, backend: bk, pinned: c.pinned || null, busy: !!(c.state && c.state.busy), running: !!c.serveKey, createdAt: c.createdAt, updatedAt: c.updatedAt,
            queued: queuedList(c), pendingBackend: c.pendingBackend || null,   // always present: a cancel must clear the page's copy (12-09 phone test)
             ...(lim ? { limit: lim } : {}),
             ...(c.agentModel ? { agentModel: c.agentModel } : {}), ...(c.state && c.state.busy && c.turnStartedAt ? { turnStartedAt: c.turnStartedAt, turnBackend: c.turnBackend || c.backend || 'opencode' } : {}) };
        if (c.pinned) out.controls = pinCall(c, 'controls') || [];
        return out;
    }

    async function open({ dir, settings = {}, backend = 'opencode', owner = null, pinned = null }) {
        if (!backendOk(backend)) throw new Error(`the ${backend} agent is not in this version (${['opencode', ...Object.keys(altBackends)].join(', ')} are)`);
        const real = pinned ? pinDir(pinned) : allowedDir(dir);
        if (!real) throw new Error(`the ${pinned} chat's folder is missing`);
        const s = C.normalizeSettings(settings, defaults);
        if (!pinned && s.mode == null && modeNow()) s.mode = modeNow();   // the interaction mode, kept by this chat (2026-12-08)
        const c = { id: crypto.randomBytes(16).toString('hex'), dir: real, settings: s, sessionID: null, state: null, subs: new Set(), serveKey: null, title: pinned ? (pinDef(pinned).title || pinned) : (looksTimed(path.basename(real)) ? 'agent chat' : path.basename(real)), owner, backend, pinned, fresh: !!pinned, createdAt: now(), updatedAt: now() };
        chats.set(c.id, c);
        try {
            const entry = await ensureServe(c);
            const ses = await entry.serve.createSession(real);
            c.sessionID = ses.id;
            c.state = pinned ? pinState(pinned, ses.id) : M.initial(ses.id);
        } catch (err) { chats.delete(c.id); throw err; }
        saveChat(c);
        return summary(c);
    }

    const validId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
    function get(id) {
        if (!validId(id) || loading.has(id)) return null;
        const c = chats.get(id) || null;
        if (c && expired(c) && !(c.state && c.state.busy)) { forget(c); return null; }
        return c;
    }
    function forget(c) {
        chats.delete(c.id);
        dropChat(c.id);
        const entry = c.serveKey && serves.get(c.serveKey);
        if (entry) { entry.chats.delete(c.id); if (!entry.chats.size) stopEntry(entry); }
    }

    // A chat from the registry (after a restart): its serve, and its state from opencode's own record of the session.
    async function load(id) {
        if (!validId(id)) return null;
        if (loading.has(id)) return loading.get(id);
        if (chats.has(id)) return chats.get(id);
        const p = (async () => {
            const r = readReg()[id];
            if (!r) return null;
            if (expired(r)) { dropChat(id); return null; }
            // the allowlist is read again: a directory taken off it since does not come back with its chat
            // (a pinned chat: its plugin must still be loaded and name the same folder)
            let dir;
            try {
                if (r.pinned) { dir = pinDir(r.pinned); if (!dir || dir !== r.dir) throw new Error(`not the ${r.pinned} chat's folder (or its plugin is not loaded)`); } else dir = allowedDir(r.dir);
                if (!backendOk(r.backend || 'opencode')) throw new Error(`the ${r.backend} agent is not available`);
            } catch (err) { log(`chat ${id.slice(0, 8)} not reloaded: ${err.message}`); return null; }
            const loadedSettings = r.pinned ? C.normalizeSettings(pinSettings(r.pinned, r.settings), defaults) : r.settings;
            const c = { id, dir, settings: loadedSettings, sessionID: r.sessionID, state: M.initial(r.sessionID), subs: new Set(), serveKey: null, title: r.title, customTitle: !!r.customTitle, owner: r.owner || null, backend: r.backend || 'opencode', pinned: r.pinned || null, fresh: !!r.fresh, createdAt: r.createdAt, updatedAt: r.updatedAt,
                activeTurn: r.activeTurn || null,
                // messages that were waiting when the dashboard stopped (12-08) and a switch that was waiting for a turn's end
                queue: Array.isArray(r.queue) ? r.queue.filter((q) => q && typeof q.text === 'string').map((q) => ({ id: String(q.id || crypto.randomBytes(6).toString('hex')), text: q.text, variant: q.variant || null, images: null, ...(q.later ? { later: true } : {}) })) : [],
                pendingBackend: r.pendingBackend || null,
                modelKeys: new Set(Array.isArray(r.modelKeys) ? r.modelKeys : []), questionSync: typeof r.questionSync === 'string' ? r.questionSync : null };
            // a pinned chat's history is its plugin's thread (every backend's turns), not this backend's session
            if (c.pinned) {
                if (JSON.stringify(loadedSettings) !== JSON.stringify(r.settings)) saveChat(c);
                c.state = pinState(c.pinned, r.sessionID);
                if (r.activeTurn && typeof altBackends[c.backend] === 'function') {
                    try {
                        const entry = await ensureServe(c);
                        const runInfo = typeof entry.serve.reattach === 'function' ? await entry.serve.reattach(r.sessionID, c.dir) : null;
                        const list = await entry.serve.messages(r.sessionID, c.dir);
                        const lastAsst = [...(list || [])].reverse().find((m) => m && m.info && m.info.role === 'assistant');
                        if (runInfo && runInfo.active) {
                            c.turn = true;
                            c.turnStartedAt = runInfo.startedAt || (r.activeTurn && r.activeTurn.startedAt) || r.updatedAt || now();
                            c.turnBackend = c.backend || 'opencode';
                            c.turnBy = runInfo.turnBy || (r.activeTurn && r.activeTurn.by) || 'you';
                            c.activeTurn = { startedAt: c.turnStartedAt, by: c.turnBy };
                            if (lastAsst && (!runInfo.mid || lastAsst.info.id === runInfo.mid)) {
                                c.state = { ...c.state, messages: c.state.messages.concat([lastAsst]) };
                            }
                            c.state = { ...c.state, busy: true, status: 'busy', turnStartedAt: c.turnStartedAt, turnBackend: c.turnBackend, turnBy: c.turnBy, agentModel: c.agentModel || null };
                        } else {
                            if (lastAsst) {
                                c.state = { ...c.state, ...(runInfo && runInfo.error ? { error: runInfo.error } : {}), messages: c.state.messages.concat([lastAsst]) };
                                recordTurn(c);
                                c.state = pinState(c.pinned, r.sessionID);
                            }
                            if (c.activeTurn) { c.activeTurn = null; saveChat(c); }
                        }
                    } catch (err) { log(`pinned ${c.pinned} reattach: ${err.message}`); }
                }
                chats.set(id, c);
                return c;
            }
            try {
                const entry = await ensureServe(c);
                const runInfo = typeof entry.serve.reattach === 'function' ? await entry.serve.reattach(r.sessionID, c.dir) : null;
                const list = await entry.serve.messages(r.sessionID, c.dir);
                const sent = (list || []).filter((m) => m.info && m.info.role === 'user').map((m) => (m.parts || []).filter((x) => x.type === 'text' && !x.synthetic).map((x) => x.text || '').join('\n'));
                c.state = M.fromMessages(r.sessionID, list, { sent });
                if (runInfo && runInfo.active) {
                    c.turn = true;
                    c.turnStartedAt = runInfo.startedAt || (r.activeTurn && r.activeTurn.startedAt) || r.updatedAt || now();
                    c.turnBackend = c.backend || 'opencode';
                    c.turnBy = runInfo.turnBy || (r.activeTurn && r.activeTurn.by) || 'you';
                    c.activeTurn = { startedAt: c.turnStartedAt, by: c.turnBy };
                    c.state = { ...c.state, busy: true, status: 'busy', turnStartedAt: c.turnStartedAt, turnBackend: c.turnBackend, turnBy: c.turnBy, agentModel: c.agentModel || null };
                    saveChat(c);
                } else {
                    if (runInfo && runInfo.error && !c.state.error) c.state = { ...c.state, error: runInfo.error };
                    if (c.activeTurn) { c.activeTurn = null; saveChat(c); }
                }
            } catch (err) { c.state = { ...c.state, error: err.message }; }
            chats.set(id, c);
            return c;
        })().finally(() => loading.delete(id));
        loading.set(id, p);
        return p;
    }

    async function need(id) {
        const c = get(id) || await load(id);
        if (!c) { const e = new Error('no such chat'); e.status = 404; throw e; }
        return c;
    }

    // automated: a lane-event wake (deliver()), not typed by the owner -- the page shows it as a follow-up, not as "you"
    // ONE TURN AT A TIME (2026-12-04; Kyle typed "hello" while the lab manager's catch-up turn ran, and a second claude started on the
    // same session): c.turn is taken before anything is awaited. The owner's message while a turn runs is QUEUED (lldash.queued; the
    // summary lists it) and sent as the next turn when this one ends (drain); an automated one (lane events) is refused as busy -- its
    // events stay unread for the next tick. details: an automated message's raw lines, for the page's fold only (never sent).
    // A backend that takes input mid-turn (Claude Code: inject) gets the owner's message into the RUNNING turn instead (12-04,
    // Kyle: queued messages waited out a 25-minute turn). images: [{dataUrl}] for a backend that takes them.
    // later (12-08, Kyle: two ways to send): a pinned chat on local with no model up keeps the message for its next
    // between-runs check-in instead of getting a card now
    async function prompt(id, text, variant = null, { automated = false, nudge = false, details = null, images = null, interrupt = false, later = false } = {}) {
        const c = await need(id);
        // "Send now" (12-04, Kyle: interrupt & send): stop the running turn, wait for its end, then this is the next turn
        if (interrupt && !automated && (c.turn || (c.state && c.state.busy))) {
            await abort(id, { owner: true, noDrain: true });
            const t0 = now();
            while ((c.turn || (c.state && c.state.busy)) && now() - t0 < nudgeWaitMs) await new Promise((r) => setTimeout(r, 50));
        }
        const lim = limitOf(c.backend || 'opencode');
        if (lim && !(c.turn || (c.state && c.state.busy))) {
            if (automated) throw new Error(limitWhy(c.backend, lim));
            const qid = crypto.randomBytes(6).toString('hex');
            c.queue = [...(c.queue || []), { id: qid, text: String(text), variant: variant || null, images: Array.isArray(images) && images.length ? images : null }];
            saveChat(c);
            notify(c, { type: 'lldash.queued', id: qid, text: String(text), ahead: c.queue.length });
            const why = `${limitWhy(c.backend, lim)}: your message waits for it (it goes then), or switch agent and it goes to the new one`;
            if (c.pinned && c.waitNote !== why) { c.waitNote = why; pinCall(c, 'record', { role: 'note', text: why, backend: c.backend }); c.state = { ...pinState(c.pinned, c.sessionID), sent: (c.state && c.state.sent) || [] }; notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state }); }
            return { queued: true, ahead: c.queue.length, limited: why };
        }
        if (c.turn || (c.state && c.state.busy)) {
            if (automated) throw new Error('this chat is still working: stop it first');
            const e = c.serveKey ? serves.get(c.serveKey) : null;
            if (e && typeof e.serve.inject === 'function' && !(c.queue && c.queue.length)) {
                let ok = false;
                try { ok = e.serve.inject(c.sessionID, String(text), { images }); } catch (err) { log(`inject: ${err.message}`); }
                if (ok) {
                    // injected: it went into the running turn (a plugin reading its thread sees that turn go on)
                    if (c.pinned) pinCall(c, 'record', { role: 'owner', text: String(text), backend: c.backend || 'opencode', injected: true });
                    c.state = { ...M.noteSent(c.state, text) };
                    c.updatedAt = now();
                    notify(c, { type: 'lldash.sent', text: String(text) });
                    saveChat(c);
                    return { injected: true };
                }
            }
            const qid = crypto.randomBytes(6).toString('hex');
            c.queue = [...(c.queue || []), { id: qid, text: String(text), variant: variant || null, images: Array.isArray(images) && images.length ? images : null }];
            saveChat(c);
            notify(c, { type: 'lldash.queued', id: qid, text: String(text), ahead: c.queue.length });
            return { queued: true, ahead: c.queue.length };
        }
        c.turn = true;
        try { return await runTurn(c, text, variant, { automated, nudge, details, images }); } catch (err) {
            c.turn = false;
            // A PINNED CHAT ON LOCAL WITH NO MODEL UP (12-08, Kyle: switch to a local model "effortlessly"): the plugin gets one
            // (def.needModel: the lab manager borrows its lane) and the message waits in the queue until it is up (readyPinned)
            const w = !automated ? await waitForModel(c, err, 'message', { later }) : null;
            if (w && w.ok) {
                const qid = crypto.randomBytes(6).toString('hex');
                c.queue = [...(c.queue || []), { id: qid, text: String(text), variant: variant || null, images: Array.isArray(images) && images.length ? images : null, ...(later ? { later: true } : {}) }];
                saveChat(c);
                notify(c, { type: 'lldash.queued', id: qid, text: String(text), ahead: c.queue.length, ...(later ? { later: true } : {}) });
                return { queued: true, ahead: c.queue.length, waiting: w.note || '' };
            }
            // the plugin could not get a model now: the message still waits (12-09, Kyle: "my message must never be blocked
            // by this"), with the reason in the chat; it goes when a model is up (a check-in, a lane taken over)
            if (w && w.ok === false && c.pinned) {
                const qid = crypto.randomBytes(6).toString('hex');
                c.queue = [...(c.queue || []), { id: qid, text: String(text), variant: variant || null, images: Array.isArray(images) && images.length ? images : null }];
                saveChat(c);
                notify(c, { type: 'lldash.queued', id: qid, text: String(text), ahead: c.queue.length });
                const why = `your message waits for a model: ${w.reason}`;
                if (c.waitNote !== why) { c.waitNote = why; pinCall(c, 'record', { role: 'note', text: why, backend: c.backend || 'opencode' }); c.state = { ...pinState(c.pinned, c.sessionID), sent: (c.state && c.state.sent) || [] }; notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state }); }
                return { queued: true, ahead: c.queue.length, waiting: why };
            }
            setImmediate(() => drain(c));
            throw w && w.reason ? new Error(`${err.message}: ${w.reason}`) : err;
        }
    }
    // the model a pinned chat on opencode needs is not running: ask its plugin for one (null = not that case / no hook);
    // the plugin's note (what the card waits for) goes into the thread once per wait
    async function waitForModel(c, err, reason, { quiet = false, later = false } = {}) {
        if (!c.pinned || (c.backend || 'opencode') !== 'opencode' || !(err && (err.needModel || /no model is running/.test(String(err.message)))) || !pinDef(c.pinned) || typeof pinDef(c.pinned).needModel !== 'function') return null;
        let w;
        if (later) w = { ok: true, note: 'left for the next check-in: the local model reads it at its next between-runs wake-up, and no test is paused for it ("Chat now" takes a card at once)' };
        else { try { w = await pinDef(c.pinned).needModel({ reason }); } catch (e) { w = { ok: false, reason: e.message }; } }
        if (!quiet && w && w.ok && w.note && w.note !== c.waitNote) {
            c.waitNote = w.note;
            pinCall(c, 'record', { role: 'note', text: w.note, backend: 'opencode' });
            c.state = { ...pinState(c.pinned, c.sessionID), sent: (c.state && c.state.sent) || [] };
            notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
        }
        return w || null;
    }
    // the owner's queued messages, once no turn runs: ALL of them as ONE next turn, in order (a newer turn already running
    // takes them back into the queue: prompt() queues while busy)
    function drain(c) {
        if (!c || c.turn || (c.state && c.state.busy) || !c.queue || !c.queue.length) return;
        const qs = c.queue.splice(0);
        saveChat(c);
        const text = qs.map((q) => q.text).join('\n\n');
        const variant = qs.map((q) => q.variant).filter(Boolean).pop() || null;
        const images = qs.flatMap((q) => q.images || []);
        const sent = prompt(c.id, text, variant, images.length ? { images } : {});
        notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });   // the page drops the queued notes
        // not sent: the messages go back to the front of the queue (12-08: a message is never lost) and the page says why
        sent.catch((err) => {
            log(`queued message not sent: ${err.message}`);
            c.queue = [...qs, ...(c.queue || [])]; saveChat(c);
            notify(c, { type: 'lldash.queue', queued: queuedList(c) });
            notify(c, { type: 'lldash.error', error: `your queued message was not sent yet (${err.message}); it is still queued` });
        });
    }
    // EDIT AND DELETE A QUEUED MESSAGE (2026-12-07, Kyle: "add the edit and delete for queued messages"): before it is
    // delivered, the owner changes its text or takes it out. By its id; a message already gone in (drain() took the queue
    // as the turn ended) answers 409 "already sent" -- the page says so. The page is told the new list (lldash.queue).
    async function editQueued(id, qid, text) {
        const c = await need(id);
        const q = (c.queue || []).find((x) => x.id === qid);
        if (!q) { const e = new Error('that message was already sent (or removed): it is no longer queued'); e.status = 409; throw e; }
        if (typeof text !== 'string' || !text.trim()) { const e = new Error('the text is empty: Delete removes a queued message'); e.status = 400; throw e; }
        q.text = text;
        saveChat(c);
        notify(c, { type: 'lldash.queue', queued: queuedList(c) });
        return queuedList(c);
    }
    async function removeQueued(id, qid) {
        const c = await need(id);
        const before = (c.queue || []).length;
        c.queue = (c.queue || []).filter((x) => x.id !== qid);
        if (c.queue.length === before) { const e = new Error('that message was already sent (or removed): it is no longer queued'); e.status = 409; throw e; }
        saveChat(c);
        notify(c, { type: 'lldash.queue', queued: queuedList(c) });
        return queuedList(c);
    }
    // a turn ended (busy -> idle, or its serve went away): the lock is free, the queue moves
    // WHAT THE MODEL IS DOING, LIVE (Kyle 12-09: "I just need visibility into what is happening"; a check-in sat silent for
    // minutes while the engine read a 176K-token prompt): while an opencode turn runs, the model server's /slots every 2 s
    // -> {state: reading (done / total tokens, t/s) | writing (tokens, t/s) | waiting (the model has no request: a tool
    // runs, or the agent is between steps), since, model, server} on the chat's state and as an lldash.progress event
    function startProgress(c) {
        stopProgress(c);
        if (!c.targetBase || typeof fetch !== 'function') return;
        let phase = null, phaseAt = now(), last = null;
        const poll = async () => {
            if (!(c.turn || (c.state && c.state.busy))) { stopProgress(c); return; }
            let slots = null;
            try { const r = await fetch(`${c.targetBase}/slots`, { signal: AbortSignal.timeout(1500) }); slots = r.ok ? await r.json() : null; } catch { slots = null; }
            if (!Array.isArray(slots)) return;
            const s = slots.find((x) => x && x.is_processing) || null;
            const t = now();
            let p;
            if (!s) p = { state: 'waiting' };
            else {
                const dec = (s.next_token && s.next_token[0] && Number(s.next_token[0].n_decoded)) || 0;
                p = dec > 0 ? { state: 'writing', tokens: dec } : { state: 'reading', done: (Number(s.n_prompt_tokens_cache) || 0) + (Number(s.n_prompt_tokens_processed) || 0), total: Number(s.n_prompt_tokens) || null };
            }
            if (p.state !== phase) { phase = p.state; phaseAt = t; last = null; }
            const n = p.state === 'writing' ? p.tokens : p.state === 'reading' ? p.done : null;
            if (n != null && last && t > last.t && n >= last.n) p.rate = Math.round((n - last.n) / ((t - last.t) / 1000));
            if (n != null) last = { n, t };
            const prog = { ...p, since: phaseAt, model: c.agentModel || null, server: c.targetBase.replace(/^https?:\/\//, '') };
            c.state = { ...c.state, progress: prog };
            notify(c, { type: 'lldash.progress', progress: prog });
        };
        c.progressTimer = setInterval(() => { poll().catch(() => {}); }, 2000);
        if (c.progressTimer.unref) c.progressTimer.unref();
        poll().catch(() => {});
    }
    function stopProgress(c) {
        if (c && c.progressTimer) { clearInterval(c.progressTimer); c.progressTimer = null; }
        if (c && c.state && c.state.progress) c.state = { ...c.state, progress: null };
    }
    function turnEnded(c) {
        if (!c.turn) return;
        c.turn = false;
        if (c.activeTurn) { c.activeTurn = null; saveChat(c); }
        stopProgress(c);
        // a switch asked for during the turn: made now, before the waiting messages go (switchBackend sends them)
        if (c.pendingBackend) {
            const b = c.pendingBackend; c.pendingBackend = null; saveChat(c);
            setImmediate(() => {
                switchBackend(c.id, b).catch((err) => {
                    const note = `the switch to ${BACKEND_NAMES[b] || b} failed (${err.message}); your waiting messages go to ${BACKEND_NAMES[c.backend || 'opencode'] || c.backend}`;
                    if (c.pinned) pinCall(c, 'record', { role: 'note', text: note, backend: c.backend || 'opencode' });
                    notify(c, { type: 'lldash.error', error: note });
                    drain(c);
                });
            });
            return;
        }
        if (!c._noDrain) setImmediate(() => drain(c));
    }
    async function runTurn(c, text, variant, { automated, nudge, details, images = null }) {
        // a new turn: the loop guard starts over (the nudge continues the turn it was sent in)
        if (c.loop) { c.loop.det.reset(); c.loop.seen.clear(); if (!nudge) c.loop.nudged = false; }
        const entry = await ensureServe(c);
        if (!c.sessionID) {   // switched to local while no model ran (waitForModel): its session starts now, seeded
            const ses = await entry.serve.createSession(c.dir);
            c.sessionID = ses.id; c.fresh = true; c.waitNote = null;
            c.state = { ...c.state, sessionID: ses.id };
            saveChat(c);
        }
        if (c.questionSync && c.questionSync !== 'autonomous' && c.sessionID && typeof entry.serve.setQuestionTool === 'function') {
            try { await entry.serve.setQuestionTool(c.sessionID, c.dir, 'allow'); log(`chat ${c.id.slice(0, 8)}: ${c.questionSync}: the question tool is back`); }
            catch (err) { log(`chat ${c.id.slice(0, 8)}: the question tool could not be put back (${err.message})`); }
        }
        if (c.questionSync) { c.questionSync = null; saveChat(c); }
        if (!automated && (!c.title || c.title === path.basename(c.dir) || looksTimed(c.title))) {
            // the sidebar name (12-10): name the chat from what the owner asked whenever it has no real name yet (a
            // dated folder, an id, or nothing), unless the owner explicitly renamed it (customTitle).
            if (!c.customTitle) {
                c.title = chatName(text, c.dir);
                saveChat(c);
            }
        }
        // a pinned chat: the plugin's prelude (a fresh session's seed, unread events) rides ahead of the message
        const preamble = c.pinned ? (pinCall(c, 'prelude', { automated, fresh: !!c.fresh, backend: c.backend || 'opencode' }) || null) : null;
        // nudge: the loop guard's automatic message continues the turn it was sent in (a plugin reading its thread sees that)
        if (c.pinned) pinCall(c, 'record', { role: automated ? 'event' : 'owner', text: String(text), backend: c.backend || 'opencode', ...(nudge ? { nudge: true } : {}) });
        c.turnStartedAt = now(); c.turnBackend = c.backend || 'opencode';
        // who started this turn (12-08: the chat's status says "working on a check-in since 9:09 PM"): the owner, or the
        // plugin's name for its automated message (a check-in, a cron, a Claude request)
        c.turnBy = !automated ? 'you' : nudge ? 'the loop guard\'s nudge' : ((c.pinned && pinCall(c, 'turnLabel', { text: String(text) })) || 'an automated message');
        c.activeTurn = { startedAt: c.turnStartedAt, by: c.turnBy };
        c.state = { ...(automated ? c.state : M.noteSent(c.state, text)), busy: true, status: 'busy', error: null, turnStartedAt: c.turnStartedAt, turnBackend: c.turnBackend, turnBy: c.turnBy, agentModel: c.agentModel || null };
        c.awaitBusy = now();   // busy here is ours until the server says it (a stale idle of the last turn is held back)
        c.turnSeq = (c.turnSeq || 0) + 1;
        if (automated && Array.isArray(details) && details.length) {   // the raw lines behind a compact wake, by its text (the newest 10)
            const keep = Object.entries(c.state.details || {}).filter(([k]) => k !== String(text)).slice(-9);
            c.state.details = Object.fromEntries([...keep, [String(text), details.slice(0, 500).map(String)]]);
        }
        c.updatedAt = now();
        saveChat(c);
        try { onActivity(c); } catch { /* ignore */ }
        // the turn's start, origin and agent ride along (12-09 phone test: the page's own state never got them, so its status
        // said "working on a turn" instead of "working on a check-in since 2:27 AM")
        const turn = { turnStartedAt: c.turnStartedAt, turnBy: c.turnBy, turnBackend: c.turnBackend, agentModel: c.agentModel || null };
        notify(c, automated ? { type: 'lldash.automated', text: String(text), turn, ...(c.state.details && c.state.details[String(text)] ? { details: c.state.details[String(text)] } : {}) } : { type: 'lldash.sent', text: String(text), turn });
        try {
            await entry.serve.prompt(c.sessionID, c.dir, text, { variant: variant || null, ...(preamble ? { preamble } : {}), ...(Array.isArray(images) && images.length ? { images } : {}) });
            if ((c.backend || 'opencode') === 'opencode') startProgress(c);
            if (c.pinned) { c.fresh = false; pinCall(c, 'sent', { automated, ok: true }); }
        } catch (err) {
            if (c.pinned) pinCall(c, 'sent', { automated, ok: false });
            clearAwaitBusy(c);
            c.activeTurn = null;
            c.state = { ...c.state, busy: false, status: 'idle', error: err.message };
            saveChat(c);
            noteLimit(c.backend || 'opencode', err.message).catch(() => {});
            notify(c, { type: 'lldash.error', error: err.message });
            throw err;
        }
        saveChat(c);
    }

    // LOOP GUARD: the growth of each streamed part (text, reasoning; a tool call's arguments once) into the detector
    function watchLoop(c, part) {
        if (!part || !part.messageID || c.loopHandling) return;
        if (!c.loop) c.loop = { det: LG.createDetector(loopGuard || {}), seen: new Map(), nudged: false };
        let add = '';
        if (part.type === 'text' || part.type === 'reasoning') {
            const t = String(part.text || '');
            const had = c.loop.seen.get(part.id) || 0;
            if (t.length > had) { add = t.slice(had); c.loop.seen.set(part.id, t.length); }
        } else if (part.type === 'tool' && part.state && part.state.input && !c.loop.seen.has(`${part.id}:in`)) {
            c.loop.seen.set(`${part.id}:in`, 1);
            add = JSON.stringify(part.state.input);
        }
        const hit = add ? c.loop.det.feed(part.messageID, add) : null;
        if (hit) onLoopHit(c, hit).catch((err) => log(`loop guard ${c.id.slice(0, 8)}: ${err.message}`));
    }
    async function onLoopHit(c, hit) {
        c.loopHandling = true;
        const again = !!(c.loop && c.loop.nudged);
        const what = `a ${hit.period}-byte block ${hit.repeats}x (${Math.round(hit.span / 1024)} KiB)`;
        const ev = { at: new Date(now()).toISOString(), chat: c.id, pinned: c.pinned || null, backend: c.backend || 'opencode', action: again ? 'stopped' : 'nudged', rule: LG.rule(c.loop.det.options), ...hit };
        try { onLoop(ev); } catch { /* the log's own problem */ }
        pinCall(c, 'loop', ev);
        const note = again
            ? `loop guard: it looped again after the nudge (${what}): the turn is stopped -- your call`
            : `loop guard: the reply repeated ${what}: stopped it; one automatic nudge follows`;
        if (c.pinned) pinCall(c, 'record', { role: 'note', text: note, backend: c.backend || 'opencode' });
        try { await abort(c.id); } catch (err) { log(`loop guard abort: ${err.message}`); }
        const t0 = now();
        while (c.state && c.state.busy && now() - t0 < nudgeWaitMs) await new Promise((r) => setTimeout(r, 50));
        // the note stays in the chat as a system line (the banner goes with the next message)
        const nid = `loopguard_${now()}`;
        c.turn = false;   // the stopped turn is over (its idle may not have come): the nudge takes the next one, ahead of a queued message
        clearAwaitBusy(c);
        c.state = { ...c.state, busy: false, status: 'idle', error: note, loopStopped: again || undefined,
            messages: c.state.messages.concat([{ info: { id: nid, role: 'user' }, parts: [{ id: `${nid}:0`, type: 'text', text: `[${note}]` }] }]) };
        notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
        c.loopHandling = false;
        if (again) return;
        c.loop.nudged = true;
        await prompt(c.id, LOOP_NUDGE, null, { automated: true, nudge: true });
    }

    // A pinned chat's finished turn into its thread: the agent's text and one line per tool call since the last message.
    // Never twice (2026-12-07: the same turn was recorded twice, 8 ms apart): each assistant message goes in once (by its
    // id), and a turn with no message (an error before it began) once per error and request.
    function recordTurn(c) {
        const msgs = (c.state && c.state.messages) || [];
        let i = msgs.length - 1;
        while (i >= 0 && msgs[i].info.role !== 'user') i -= 1;
        const texts = [], tools = [];
        if (!c.recorded) c.recorded = new Set();
        const fresh = msgs.slice(i + 1).filter((m) => m.info.role === 'assistant' && !c.recorded.has(m.info.id));
        const errKey = `${c.turnSeq || 0}|${i >= 0 ? msgs[i].info.id : '-'}|${(c.state && c.state.error) || ''}`;
        if (!fresh.length && (!(c.state && c.state.error) || c.recordedErr === errKey)) return;
        for (const m of fresh) c.recorded.add(m.info.id);
        if (c.recorded.size > 2000) c.recorded = new Set([...c.recorded].slice(-1000));
        if (c.state && c.state.error) c.recordedErr = errKey;
        for (const m of fresh) {
            if (m.info.mode === 'compaction' || m.info.summary === true || m.info.agent === 'compaction') continue;
            for (const x of m.parts || []) {
                if (x.type === 'text' && x.text && !x.synthetic) texts.push(x.text);
                else if (x.type === 'tool') { const st = x.state || {}; tools.push(M.toolLine({ tool: x.tool, status: st.status, title: st.title, input: st.input, error: st.error })); }
            }
        }
        // an abort Kyle asked for is not an error: it is recorded as what he did (12-09)
        const err = c.state.error && c.ownerStopped && /abort/i.test(String(c.state.error)) ? null : (c.state.error || null);
        if (c.ownerStopped && c.state.error && !err) c.ownerStopped = null;
        if (texts.length || tools.length || err) pinCall(c, 'record', { role: 'assistant', text: texts.join('\n\n'), tools, error: err, backend: c.backend || 'opencode', ...(c.agentModel ? { model: c.agentModel } : {}) });
    }

    // PINNED CHATS: the one chat of a key, found in memory or in the registry
    function pin(key, def) { pins.set(key, def); }
    async function pinnedChat(key) {
        for (const c of chats.values()) if (c.pinned === key) return c;
        const hit = Object.entries(readReg()).find(([, r]) => r && r.pinned === key);
        return hit ? load(hit[0]) : null;
    }
    const pinSettings = (key, settings) => { const { dir: _ignored, ...rest } = settings || {}; return { ...rest, driver: defaults.driver, prompt: defaults.prompt, docs: false, permissions: 'allow', ...((pinDef(key) || {}).settings || {}) }; };
    // a gate pass with the pinned chat ticked: attach to it (its owner moves to this browser), switching its agent when
    // another one is asked for, or start it
    // backend null (a bare tick of the pinned chat, Kyle 12-04 "auto filled in"): the chat's current agent, else the
    // plugin's default (def.defaultBackend())
    async function openPinned({ key, backend = null, owner = null, settings = {} } = {}) {
        if (!pinDir(key)) throw new Error(`no ${key} chat is set up on this dashboard`);
        const cur = await pinnedChat(key);
        const def = pinDef(key);
        const want = backend || (cur && cur.backend) || (def.defaultBackend && def.defaultBackend()) || 'opencode';
        if (!backendOk(want)) throw new Error(`the ${want} agent is not in this version (${['opencode', ...Object.keys(altBackends)].join(', ')} are)`);
        if (cur) {
            cur.owner = owner; cur.updatedAt = now(); saveChat(cur);
            // a switch that cannot happen never leaves the page without its chat (12-08: the error was shown instead of the
            // chat, and Kyle's next message went to the plain web chat): the chat opens on its agent, the reason in it
            if ((cur.backend || 'opencode') !== want) {
                try { return await switchBackend(cur.id, want); } catch (err) {
                    const note = `could not switch to ${BACKEND_NAMES[want] || want}: ${err.message}. The chat stays on ${BACKEND_NAMES[cur.backend || 'opencode'] || cur.backend}`;
                    pinCall(cur, 'record', { role: 'note', text: note, backend: cur.backend || 'opencode' });
                    if (!(cur.turn || (cur.state && cur.state.busy))) cur.state = { ...pinState(cur.pinned, cur.sessionID), sent: (cur.state && cur.state.sent) || [] };
                    return { ...summary(cur), note };
                }
            }
            return summary(cur);
        }
        return open({ dir: null, settings: pinSettings(key, settings), backend: want, owner, pinned: key });
    }
    // the same chat, the same history, another agent: a new session on the new backend, seeded on its first message
    async function switchBackend(id, backend) {
        const c = await need(id);
        if (!c.pinned) throw new Error('only a pinned chat changes its agent (start a new chat for another one)');
        if (!backendOk(backend)) throw new Error(`the ${backend} agent is not in this version (${['opencode', ...Object.keys(altBackends)].join(', ')} are)`);
        if ((c.backend || 'opencode') === backend) {
            // the current agent picked while a switch waits = the switch is cancelled (the status's Cancel, 12-08)
            if (c.pendingBackend) {
                const was = c.pendingBackend; c.pendingBackend = null; saveChat(c);
                const note = `the switch to ${BACKEND_NAMES[was] || was} is cancelled: ${BACKEND_NAMES[backend] || backend} stays in charge`;
                if (c.pinned) pinCall(c, 'record', { role: 'note', text: note, backend });
                notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
                return { ...summary(c), note };
            }
            return summary(c);
        }
        if (c.turn || (c.state && c.state.busy)) {
            // A SWITCH WHILE A TURN RUNS (12-08: Kyle switched to Gemini during the local check-in, the switch was refused
            // with "it is working", and his next message went to the old agent): the switch waits for the turn's end, and
            // the messages he sends meanwhile go to the new agent then. Stop ends the turn now.
            const lim = limitOf(backend);
            if (lim) throw new Error(`${limitWhy(backend, lim)}: pick another agent`);
            c.pendingBackend = backend;
            saveChat(c);
            notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
            const note = `switching to ${BACKEND_NAMES[backend] || backend} when the current turn ends (${BACKEND_NAMES[c.backend || 'opencode'] || c.backend} is still answering); your messages wait and go to ${BACKEND_NAMES[backend] || backend} then. Stop ends the current turn now.`;
            if (c.pinned) pinCall(c, 'record', { role: 'note', text: note, backend: c.backend || 'opencode' });
            notify(c, { type: 'lldash.note', text: note });
            return { ...summary(c), pendingBackend: backend, note };
        }
        const lim = limitOf(backend);
        if (lim) throw new Error(`${limitWhy(backend, lim)}: pick another agent`);
        const prev = { backend: c.backend, serveKey: c.serveKey, sessionID: c.sessionID };
        const old = c.serveKey && serves.get(c.serveKey);
        c.backend = backend; c.serveKey = null;
        let waiting = null;
        try {
            const entry = await ensureServe(c);
            const ses = await entry.serve.createSession(c.dir);
            c.sessionID = ses.id;
        } catch (err) {
            // to local with no model up: the plugin gets one (the lab manager borrows its lane); the session starts with it
            c.backend = backend;
            const w = await waitForModel(c, err, 'switch', { quiet: true });
            if (!w || !w.ok) { Object.assign(c, prev); throw w && w.reason ? new Error(`${err.message}: ${w.reason}`) : err; }
            c.sessionID = null; c.serveKey = null; waiting = w.note || 'waiting for the model';
        }
        if (old) { old.chats.delete(c.id); if (!old.chats.size) await stopEntry(old); }
        c.fresh = true;
        c.updatedAt = now();
        c.waitNote = waiting;
        saveChat(c);
        const names = { claude: 'Claude Code', agy: 'Gemini (agy)', opencode: 'the local model (opencode)' };
        pinCall(c, 'record', { role: 'note', text: `agent switched to ${names[backend] || backend}${waiting ? `: ${waiting}` : ''}`, backend });
        pinCall(c, 'onSwitch', { from: prev.backend || 'opencode', to: backend });
        // messages that waited (a limit, no model) go to the new agent now, unless it is still waiting for its model
        if (!waiting && c.queue && c.queue.length) setImmediate(() => drain(c));
        c.state = { ...pinState(c.pinned, c.sessionID), sent: (c.state && c.state.sent) || [] };
        notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
        return summary(c);
    }
    // an automated message (a plugin's events) into the pinned chat: only when it exists and is idle
    async function deliverPinned(key, text, { details = null } = {}) {
        const c = await pinnedChat(key);
        if (!c) return { delivered: false, reason: 'no chat' };
        if (c.turn || (c.state && c.state.busy) || (c.queue && c.queue.length)) return { delivered: false, reason: 'busy' };
        const lim = limitOf(c.backend || 'opencode');
        if (lim) return { delivered: false, reason: limitWhy(c.backend, lim) };
        await prompt(c.id, text, null, { automated: true, details });
        return { delivered: true };
    }
    // can the pinned chat take a message now (its backend starts: a model server up for opencode, the token for claude)
    async function livePinned(key) {
        const c = await pinnedChat(key);
        if (!c) return { live: false, reason: 'no chat' };
        const lim = limitOf(c.backend || 'opencode');
        if (lim) return { live: false, reason: limitWhy(c.backend, lim), backend: c.backend, limited: true };
        try { await ensureServe(c); } catch (err) { return { live: false, reason: err.message, backend: c.backend }; }
        // messages that waited for a model (waitForModel) go once it is there
        if (!c.turn && !(c.state && c.state.busy) && c.queue && c.queue.length) setImmediate(() => drain(c));
        return { live: true, backend: c.backend || 'opencode', sessionID: c.sessionID, busy: !!(c.turn || (c.state && c.state.busy) || (c.queue && c.queue.length)), fresh: !!c.fresh };
    }
    // the model the pinned chat waited for is up (the lab manager's borrow): its queued messages go now -> {sent}
    async function readyPinned(key) {
        const c = await pinnedChat(key);
        if (!c) return { delivered: false, reason: 'no chat' };
        if (!c.queue || !c.queue.length) return { delivered: false, reason: 'nothing queued' };
        if (c.turn || (c.state && c.state.busy)) return { delivered: false, reason: 'busy' };
        try { await ensureServe(c); } catch (err) { return { delivered: false, reason: err.message }; }
        drain(c);
        return { delivered: true };
    }
    // the plugin's controls changed (a live status line): the page gets them again
    async function refreshPinned(key) {
        const c = await pinnedChat(key);
        if (!c) return false;
        notify(c, { type: 'lldash.controls', controls: summary(c).controls });
        return true;
    }
    // the pinned chat's agent now (no backend is started for it)
    async function backendPinned(key) { const c = await pinnedChat(key); return c ? (c.backend || 'opencode') : null; }
    // a line from the plugin into the pinned chat (shown at once)
    async function notePinned(key, text) {
        const c = await pinnedChat(key);
        if (!c) return false;
        pinCall(c, 'record', { role: 'note', text: String(text), backend: c.backend || 'opencode' });
        if (!(c.turn || (c.state && c.state.busy))) {
            c.state = { ...pinState(c.pinned, c.sessionID), sent: (c.state && c.state.sent) || [] };
            notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
        }
        return true;
    }
    async function abortPinned(key) {
        const c = await pinnedChat(key);
        if (!c) return { ok: false, reason: 'no chat' };
        await abort(c.id, { owner: false, noDrain: true });
        return { ok: true };
    }
    async function control(id, key, value) {
        const c = await need(id);
        if (!c.pinned) throw new Error('not a pinned chat');
        await pinCall(c, 'control', key, value);
        const s = summary(c);
        notify(c, { type: 'lldash.controls', controls: s.controls });
        return s;
    }
    // A question for the chat's owner from outside the agent (a plugin's: the lab manager's queue tool), shown in the
    // chat like a permission question; resolves with once | always | reject, or 'timeout'.
    const asks = new Map();   // request id -> {chatId, resolve, timer}
    async function askPinned(key, { title, detail = '', timeoutMs = 30 * 60 * 1000 } = {}) {
        const c = await pinnedChat(key);
        if (!c) throw new Error(`no ${key} chat to ask in`);
        const reqId = `ask_${crypto.randomBytes(8).toString('hex')}`;
        const evt = { type: 'permission.asked', properties: { sessionID: c.sessionID, id: reqId, permission: String(title || 'question').slice(0, 300), patterns: detail ? [String(detail).slice(0, 2000)] : [], metadata: {} } };
        return new Promise((resolve) => {
            const timer = setTimeout(() => answerAsk(reqId, 'timeout'), timeoutMs);
            if (timer.unref) timer.unref();
            asks.set(reqId, { chatId: c.id, resolve, timer });
            c.state = M.reduce(c.state, evt); notify(c, evt);
        });
    }
    function answerAsk(reqId, answer) {
        const a = asks.get(reqId);
        if (!a) return false;
        asks.delete(reqId); clearTimeout(a.timer);
        const c = chats.get(a.chatId);
        if (c) { const evt = { type: 'permission.replied', properties: { requestID: reqId } }; c.state = M.reduce(c.state, evt); notify(c, evt); }
        a.resolve(answer);
        return true;
    }

    // owner: Kyle's Stop (12-04: the composer's Stop / Esc): said in the chat and the thread as "stopped by you".
    // Always ends a running turn, even if it is blocked on a tool/question or the backend never emits session.idle.
    async function abort(id, { owner = false, noDrain = false, why = null } = {}) {
        const c = await need(id);
        const was = !!(c.turn || (c.state && c.state.busy));
        // what the chat says about it (12-09: "opencode: Aborted" with no clue what was aborted)
        const stoppedWhat = c.turnBy === 'you' ? 'your earlier turn' : c.turnBy ? `the ${String(c.turnBy).replace(/^an? /, '')}` : 'the current turn';
        if (owner && was) c.ownerStopped = why === 'send-now' ? `stopped ${stoppedWhat} so your message goes first` : `stopped ${stoppedWhat} (you pressed Stop)`;
        for (const [reqId, a] of [...asks]) if (a.chatId === c.id) answerAsk(reqId, 'reject');
        disarmQuestions(c);   // the serve's abort rejects opencode's own pending questions
        let e = (c.serveKey && serves.get(c.serveKey)) || null;
        if (!e) {
            if (was) { try { e = await ensureServe(c); } catch { e = null; } }
            else e = await ensureServe(c);
        }
        let r = null;
        const prevNoDrain = c._noDrain;
        c._noDrain = true;
        try {
            if (e) {
                try { r = await e.serve.abort(c.sessionID, c.dir); } catch (err) {
                    if (!was) throw err;
                    log(`abort ${c.id.slice(0, 8)}: ${err.message}`);
                }
            }
            if (was) {
                const t0 = now();
                while ((c.turn || (c.state && c.state.busy)) && now() - t0 < abortWaitMs) {
                    await new Promise((res) => setTimeout(res, 25));
                }
                // Still stuck after abort (e.g. wedged in a tool call): stop the serve if no other chat uses it, and
                // force the chat idle so later messages never queue forever behind a dead turn.
                if (c.turn || (c.state && c.state.busy)) {
                    if (e && serves.get(e.key) === e) {
                        const otherBusy = [...e.chats].some((cid) => cid !== c.id && chats.get(cid) && chats.get(cid).state && chats.get(cid).state.busy);
                        if (!otherBusy) await stopEntry(e);
                    }
                    clearAwaitBusy(c);
                    c.state = { ...c.state, busy: false, status: 'idle', permissions: [] };
                    if (c.pinned) recordTurn(c);
                    c.turn = false;
                    if (c.activeTurn) { c.activeTurn = null; saveChat(c); }
                }
                if (owner) {
                    const said = c.ownerStopped || 'stopped by you';
                    if (c.pinned) pinCall(c, 'record', { role: 'note', text: said, backend: c.backend || 'opencode' });
                    const nid = `stopped_${now()}`;
                    c.state = { ...c.state, ...(/abort/i.test(String(c.state.error || '')) ? { error: null } : {}), messages: c.state.messages.concat([{ info: { id: nid, role: 'user' }, parts: [{ id: `${nid}:0`, type: 'text', text: `[stopped by you: ${said.replace(/^stopped /, '')}]` }] }]) };
                }
                notify(c, { type: 'lldash.snapshot', chat: summary(c), state: c.state });
            }
        } finally {
            c._noDrain = prevNoDrain;
        }
        if (was && !noDrain && !c.turn && !(c.state && c.state.busy)) setImmediate(() => drain(c));
        return r;
    }
    async function reply(id, requestId, answer) {
        const c = await need(id);
        if (!['once', 'always', 'reject'].includes(answer)) throw new Error('reply: once, always or reject');
        if (asks.has(requestId) && asks.get(requestId).chatId === c.id) return answerAsk(requestId, answer) && null;
        const e = await ensureServe(c);
        return e.serve.replyPermission(requestId, c.dir, answer);
    }
    async function rename(id, title) {
        const c = await need(id);
        const clean = String(title == null ? '' : title).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!clean) { const e = new Error('title is required'); e.status = 400; throw e; }
        c.title = clean;
        c.customTitle = true;
        c.updatedAt = now();
        saveChat(c);
        notify(c, { type: 'lldash.title', title: c.title });
        return summary(c);
    }
    async function update(id, settings) {
        const c = await need(id);
        const before = c.settings && c.settings.mode;
        c.settings = C.normalizeSettings({ ...c.settings, ...settings }, defaults);
        if ((c.backend || 'opencode') !== 'opencode' && 'model' in (settings || {})) c.agentModel = c.settings.model || null;
        // a new mode on a session that already ran (2026-12-08): the next turn starts on a serve with that mode, and a mode
        // that asks gets opencode's question tool back (runTurn: an autonomous start took it out of the session)
        if (paths.modePlugin && c.sessionID && c.settings.mode && c.settings.mode !== before) c.questionSync = c.settings.mode;
        saveChat(c);
        notify(c, { type: 'lldash.settings', settings: c.settings });
        return summary(c);
    }

    // 12-07: a chat not in memory yet (after a dashboard restart) is LOADED here: the page's event stream used to get
    // nothing at all (no snapshot, no events) and its transcript stayed blank while sends -- which load the chat -- worked
    function subscribe(id, fn) {
        let off = false, detach = () => {};
        const attach = (c) => {
            if (off || !c) return;
            c.updatedAt = now();
            c.subs.add(fn);
            detach = () => c.subs.delete(fn);
            fn({ type: 'lldash.snapshot', chat: summary(c), state: c.state });
            if (c.settings && c.settings.driver && c.sessionID) {
                ensureTasksWatch();
                const t = driverTasks(c.sessionID, env, home) || { tasks: [] };
                c._tasksSig = JSON.stringify(t.tasks);
                fn({ type: 'lldash.tasks', tasks: t.tasks });
            }
        };
        const c = get(id);
        if (c) attach(c);
        else {
            Promise.resolve(load(id)).then((lc) => {
                if (lc) attach(lc);
                else if (!off) fn({ type: 'lldash.error', error: 'this chat could not be loaded' });
            }).catch((err) => { if (!off) fn({ type: 'lldash.error', error: String(err && err.message || err) }); });
        }
        return () => { off = true; detach(); };
    }

    // a browser's fresh key (every gate pass mints one): its chats move from the old key's hash to the new one's
    function rebind(from, to) {
        if (!from || !to || from === to) return 0;
        let n = 0;
        for (const c of chats.values()) if (c.owner === from) { c.owner = to; saveChat(c); n += 1; }
        const all = readReg();
        let changed = false;
        for (const r of Object.values(all)) if (r && r.owner === from) { r.owner = to; changed = true; n += 1; }
        if (changed) writePrivateJson(reg, { chats: all });
        return n;
    }

    async function tasks(id) { const c = await need(id); return driverTasks(c.sessionID, env, home) || { tasks: [] }; }

    const SELF_RESTART_RE = /\b(?:pm2\s+(?:restart|reload|stop|delete)\s+(?:dashboard|all|0)\b|systemctl\s+(?:--user\s+)?(?:restart|reload|stop)\s+[^\s;&|]*dashboard)/i;
    // Run a shell command requested by the owner directly from a chat code block (2026-12-10, Kyle).
    // Strictly behind the chat's owner cookie + gate + same-origin in lib/ocroutes.js.
    // Self-restart commands (e.g. `pm2 restart dashboard && prlimit ...`) run detached with a short delay so
    // the HTTP response lands before server4.js exits and the rest of the command (&& prlimit ...) finishes cleanly.
    async function exec(id, command, { timeoutMs = 120000 } = {}) {
        const c = await need(id);
        const cmd = String(command == null ? '' : command).trim();
        if (!cmd) { const e = new Error('command is required'); e.status = 400; throw e; }
        if (cmd.length > 32768) { const e = new Error('command is too long'); e.status = 400; throw e; }
        const cwd = (c.dir && fs.existsSync(c.dir)) ? c.dir : home;
        const execEnv = { ...minimalEnv(env, home), ...(env && env.PM2_HOME ? { PM2_HOME: env.PM2_HOME } : {}) };
        if (SELF_RESTART_RE.test(cmd)) {
            const logFile = path.join(os.tmpdir(), `lmdash-exec-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.log`);
            const fd = fs.openSync(logFile, 'w', 0o600);
            try {
                const child = spawn('bash', ['-lc', `sleep 0.35; ${cmd}`], { cwd, env: execEnv, detached: true, stdio: ['ignore', fd, fd] });
                child.unref();
            } finally {
                try { fs.closeSync(fd); } catch { /* ignore */ }
            }
            return { ok: true, detached: true, code: null, signal: null, timedOut: false, stdout: '', stderr: '', truncated: false, durationMs: 0, cwd, logFile };
        }
        const limit = Math.max(1000, Math.min(300000, Number(timeoutMs) || 120000));
        const MAX_OUT = 256 * 1024;
        const started = Date.now();
        return await new Promise((resolve) => {
            let stdout = '', stderr = '', truncated = false, timedOut = false, settled = false;
            const child = spawn('bash', ['-lc', cmd], { cwd, env: execEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
            const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
            const finish = (code, signal) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve({ ok: !timedOut && code === 0, detached: false, code, signal, timedOut, stdout, stderr, truncated, durationMs: Date.now() - started, cwd });
            };
            const timer = setTimeout(() => {
                timedOut = true;
                killGroup('SIGTERM');
                const hard = setTimeout(() => killGroup('SIGKILL'), 2000);
                if (hard.unref) hard.unref();
            }, limit);
            if (timer.unref) timer.unref();
            child.stdout.on('data', (chunk) => {
                const s = chunk.toString('utf8');
                if (stdout.length + s.length <= MAX_OUT) stdout += s;
                else { stdout += s.slice(0, Math.max(0, MAX_OUT - stdout.length)); truncated = true; }
            });
            child.stderr.on('data', (chunk) => {
                const s = chunk.toString('utf8');
                if (stderr.length + s.length <= MAX_OUT) stderr += s;
                else { stderr += s.slice(0, Math.max(0, MAX_OUT - stderr.length)); truncated = true; }
            });
            child.on('error', (err) => { stderr += (stderr ? '\n' : '') + err.message; finish(-1, null); });
            child.on('close', (code, signal) => finish(code, signal));
        });
    }

    // the chats of `owner` (the sha256 of its browser's cookie) among `ids` (in-memory or registry after a restart)
    function regSummary(id, r) {
        const bk = r.backend || 'opencode';
        const busy = !!(r.activeTurn && bk === 'agy');
        return { id, dir: r.dir, title: r.title, settings: r.settings || {}, backend: bk, pinned: r.pinned || null, busy, running: false, createdAt: r.createdAt, updatedAt: r.updatedAt, queued: [], pendingBackend: r.pendingBackend || null,
            ...(busy && r.activeTurn.startedAt ? { turnStartedAt: r.activeTurn.startedAt, turnBackend: bk } : {}) };
    }
    function statuses(ids, owner) {
        if (!owner) return [];
        let regMap = null;
        const out = [];
        for (const id of (Array.isArray(ids) ? ids : [])) {
            const c = get(id);
            if (c) { if (c.owner === owner) out.push(summary(c)); continue; }
            if (!validId(id)) continue;
            if (!regMap) regMap = readReg();
            const r = regMap[id];
            if (!r || r.owner !== owner) continue;
            if (!r.pinned && now() - (r.updatedAt || r.createdAt || 0) > expireMs) continue;
            out.push(regSummary(id, r));
        }
        return out;
    }
    // All non-expired chats belonging to `owner` (in-memory and registry), newest first (for sidebar restore after reload/PWA kill).
    // Returns [] with no owner cookie so unauthenticated visitors see nothing.
    function ownedStatuses(owner, extraIds = []) {
        if (!owner) return [];
        const byId = new Map();
        for (const c of chats.values()) {
            if (c && c.owner === owner && !expired(c)) byId.set(c.id, summary(c));
        }
        const regMap = readReg();
        for (const [id, r] of Object.entries(regMap)) {
            if (byId.has(id) || !validId(id) || !r || r.owner !== owner) continue;
            if (expired(r)) continue;
            byId.set(id, regSummary(id, r));
        }
        for (const c of statuses(extraIds, owner)) if (!byId.has(c.id)) byId.set(c.id, c);
        return [...byId.values()]
            .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
            .slice(0, 50);
    }

    async function close(id) {
        const c = get(id) || await load(id);
        if (!c) return false;
        if (c.turn || (c.state && c.state.busy)) {
            try { await abort(id, { noDrain: true }); } catch { /* best-effort */ }
        }
        chats.delete(id);
        dropChat(id);
        const entry = c.serveKey && serves.get(c.serveKey);
        if (entry) { entry.chats.delete(id); if (!entry.chats.size) await stopEntry(entry); }
        return true;
    }

    function sweep() {
        for (const c of [...chats.values()]) if (expired(c) && !(c.state && c.state.busy)) forget(c);
        for (const e of [...serves.values()]) if (!isBusy(e) && now() - e.lastActive > idleMs) stopEntry(e);
    }

    async function stopAll() { stopped = true; closeTasksWatch(); for (const l of limits.values()) if (l.timer) clearTimeout(l.timer); for (const e of [...serves.values()]) await stopEntry(e); }
    function killAll() { stopped = true; closeTasksWatch(); for (const l of limits.values()) if (l.timer) clearTimeout(l.timer); for (const e of serves.values()) e.serve.killNow(); }

    let timer = null;
    let stopped = false;
    if (sweepMs > 0) { timer = setInterval(sweep, sweepMs); if (timer.unref) timer.unref(); }

    // On startup, eagerly recover any detached backend turn (e.g. Gemini / agy) that was running before a dashboard restart
    // so live tailing and final persistence resume even before any browser reconnects.
    setImmediate(() => {
        if (stopped) return;
        try {
            const all = readReg();
            for (const [id, r] of Object.entries(all)) {
                if (stopped) return;
                if (r && r.activeTurn && !expired(r) && typeof altBackends[r.backend] === 'function') {
                    load(id).catch((err) => log(`recover ${id.slice(0, 8)}: ${err.message}`));
                }
            }
        } catch { /* ignore */ }
    });

    // what the settings show: the defaults and the configured parts' names (no paths)
    // the modes a chat can be in (the interaction-mode plugin's, in llm-launch's words), and a new chat's
    const modeNow = () => (paths.modePlugin ? (modeDefault() || paths.modeDefault || 'autonomous') : null);
    function info() {
        const m = modeNow();
        return { defaults: { ...C.normalizeSettings({}, defaults), ...(m ? { mode: m } : {}) }, driver: defaults.driver ? C.driverLabel(paths) : null, prompt: defaults.prompt ? C.promptLabel(paths) : null,
            ...(m ? { modes: require('./simplelaunch').MODES.map((x) => ({ id: x.id, label: x.label, untested: !!x.untested, note: x.note })) } : {}) };
    }

    const pinnedList = () => [...pins.entries()].filter(([k]) => pinDir(k)).map(([key, d]) => {
        let launchProfile = null;
        try { launchProfile = d.launchProfile ? d.launchProfile() || null : null; } catch { /* none */ }
        let backend = null;   // its default agent (2026-12-04: the page's composer needs no model server for Claude Code / agy)
        try { backend = d.defaultBackend ? d.defaultBackend() || null : null; } catch { /* none */ }
        // ...but the agent it is on NOW wins (12-09, Kyle: "Why is it on Claude?" -- the page's Effort chip and agent picker named the
        // configured default, Claude, while the manager ran on the local model): the live chat's, else the registry's
        try {
            let live = null;
            for (const c of chats.values()) if (c.pinned === key) { live = c.backend || 'opencode'; break; }
            if (!live) { const r = Object.values(readReg()).find((x) => x && x.pinned === key); if (r) live = r.backend || 'opencode'; }
            if (live) backend = live;
        } catch { /* the default stands */ }
        return { key, title: d.title || key, ...(launchProfile ? { launchProfile } : {}), ...(backend ? { backend } : {}) };
    });
    const hasBusyOpencode = () => [...chats.values()].some((c) => (c.backend || 'opencode') === 'opencode' && (c.turn || (c.state && c.state.busy)));
    return { allowedDir, open, get, load, prompt, abort, reply, answerQuestion, rejectQuestion, update, rename, exec, subscribe, statuses, ownedStatuses, close, tasks, rebind, sweep, stopAll, killAll, editQueued, removeQueued,
        pin, pinnedChat, openPinned, switchBackend, deliverPinned, livePinned, readyPinned, backendPinned, notePinned, refreshPinned, abortPinned, limitOf, limitInfo, noteLimit, limitClock, control, askPinned, pinnedList, hasBusyOpencode,
        // ONE info (2026-12-07): the defaults and labels the page's settings start from, and the counts (a second `info` key
        // with the counts alone shadowed the defaults from 12-02 on: the settings said "Task driver (none configured)")
        roots: () => roots.slice(), info: () => ({ ...info(), serves: serves.size, chats: chats.size }), stopTimer: () => { stopped = true; closeTasksWatch(); if (timer) clearInterval(timer); } };
}

module.exports = { createManager, ownTarget, driverTasks, createBackendDetector, BACKENDS, CLAUDE_MODELS, agentDirs, registryFile, privateDir, minimalEnv, GUI_DEFAULTS, chatName, looksTimed };
