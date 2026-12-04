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
const C = require('./occonfig');
const { OcServe } = require('./ocserve');
const M = require('../ui/occhat/model.js');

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
    ctx = ctx || C.ctxFromLaunch(st.launchConfig, st.launchCommand);
    if (!ctx) throw new Error('the model server\'s context is unknown');
    const lc = st.launchConfig || {};
    const engine = lc.engine ? String(lc.engine) : /queue-serve\.sh/.test(String(st.launchCommand || '')) ? 'strata' : 'llama';
    return { baseURL: `http://127.0.0.1:${port}/v1`, port, ctx, model: st.model || '', engine };
}

// The task driver's state for one session (the sidebar's rule: its default dir, the session id made file-safe): the
// GUI's task list. {tasks: [{id, title, status}]} or null.
function driverTasks(sessionID, env = process.env, home = os.homedir()) {
    const dir = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'task-driver');
    try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, String(sessionID).replace(/[^A-Za-z0-9_-]/g, '_') + '.json'), 'utf8'));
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
const BACKENDS = [
    { id: 'opencode', name: 'opencode', bin: 'opencode', built: true },
    { id: 'claude', name: 'Claude Code', bin: 'claude', built: true },
    { id: 'agy', name: 'Antigravity (agy)', bin: 'agy', built: false },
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
    const done = Promise.all(BACKENDS.map(async (b) => {
        const f = which(b.bin);
        return { id: b.id, name: b.name, installed: !!f, version: f ? await version(f) : null, available: b.built && !!f };
    })).then((list) => { found = list; return list; });
    const withChecks = (b) => {
        const note = checks[b.id] ? checks[b.id]() : null;
        return note ? { ...b, available: false, note } : b;
    };
    return {
        list: () => (found || BACKENDS.map((b) => ({ id: b.id, name: b.name, installed: null, version: null, available: b.built }))).map(withChecks),
        ready: () => done,
        which,
    };
}

function writePrivateJson(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
}

function createManager({ home = os.homedir(), paths = C.agentPaths(home, {}), env = process.env, allowRoots = [], target, ServeImpl = OcServe,
    maxServes = 4, idleMs = 30 * 60 * 1000, sweepMs = 60 * 1000, now = Date.now, defaults: given = null, log = () => {}, expireMs = 12 * 60 * 60 * 1000, permissions = null,
    altBackends = {}, lab = null } = {}) {
    // altBackends: {id: ({dir, settings, env}) => a serve with OcServe's interface} (claude: lib/ccserve.js).
    // lab: {dir} -- THE LAB MANAGER (2026-12-04): one pinned chat in a folder set on the machine (dashboard.config.json
    // labManager.dir), deliberately NOT under agentDirs (no other agent chat gets that folder). Any browser that passes the
    // gate with "Lab manager" attaches to it (the owner moves); it never expires; its backend is chosen per session
    // (another backend = a new session, the old one closed); deliver() posts lane events into it when it is idle.
    // yolo by default (Kyle 12-01) unless the owner chose "ask" (opencode.permissions); the task driver, prompt and sidebar
    // on where their files are configured
    const defaults = given || { ...GUI_DEFAULTS, ...C.availableDefaults(paths), ...(permissions === 'ask' || permissions === 'allow' ? { permissions } : {}) };
    const roots = (allowRoots || []).map((r) => { try { return fs.realpathSync(r); } catch { return path.resolve(r); } });
    const chats = new Map();     // id -> chat
    const serves = new Map();    // key -> entry
    const reg = registryFile(home);
    const base = path.join(privateDir(home), 'launches');

    const readReg = () => { try { return JSON.parse(fs.readFileSync(reg, 'utf8')).chats || {}; } catch { return {}; } };
    const saveChat = (c) => { const all = readReg(); all[c.id] = { dir: c.dir, settings: c.settings, sessionID: c.sessionID, title: c.title, owner: c.owner || null, backend: c.backend || 'opencode', lab: !!c.lab, createdAt: c.createdAt, updatedAt: c.updatedAt }; writePrivateJson(reg, { chats: all }); };
    // a chat nobody used for expireMs (12 h: no message, no event, nobody watching) is forgotten (2026-12-02); the lab
    // manager never is
    const expired = (c) => !c.lab && now() - (c.updatedAt || c.createdAt || 0) > expireMs;
    const labDir = () => { if (!lab || !lab.dir) return null; try { return fs.realpathSync(lab.dir); } catch { return null; } };
    const backendOk = (b) => b === 'opencode' || typeof altBackends[b] === 'function';
    const dropChat = (id) => { const all = readReg(); if (all[id]) { delete all[id]; writePrivateJson(reg, { chats: all }); } };

    function allowedDir(dir) {
        if (!roots.length) throw new Error('agent chats are off on this dashboard: list the folders they may work in as "agentDirs" in dashboard.config.json (e.g. ["~/code"]) and restart it');
        if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('the directory must be an absolute path');
        let real;
        try { real = fs.realpathSync(dir); } catch { throw new Error(`${dir} is not a directory`); }
        if (!fs.statSync(real).isDirectory()) throw new Error(`${dir} is not a directory`);
        if (!roots.some((r) => real === r || real.startsWith(r + path.sep))) throw new Error(`${dir} is not under the allowed directories (${roots.join(', ')})`);
        return real;
    }

    const notify = (c, evt) => { for (const fn of [...c.subs]) { try { fn(evt); } catch { /* a gone client */ } } };
    const isBusy = (e) => [...e.chats].some((id) => chats.get(id) && chats.get(id).state && chats.get(id).state.busy);

    function dispatch(entry, evt) {
        entry.lastActive = now();
        const sid = M.sidOf(evt.properties);
        for (const id of entry.chats) {
            const c = chats.get(id);
            if (!c || !c.state || (sid && sid !== c.sessionID)) continue;
            const next = M.reduce(c.state, evt);
            if (next !== c.state) { c.state = next; c.updatedAt = now(); notify(c, evt); }
        }
    }

    async function stopEntry(entry) {
        serves.delete(entry.key);
        if (entry.close) entry.close();
        for (const id of entry.chats) { const c = chats.get(id); if (c && c.serveKey === entry.key) { c.serveKey = null; notify(c, { type: 'lldash.serve', status: 'stopped' }); } }
        try { await entry.serve.stop(); } catch { /* gone */ }
    }

    async function makeRoom() {
        if (serves.size < maxServes) return;
        const idle = [...serves.values()].filter((e) => !isBusy(e)).sort((x, y) => x.lastActive - y.lastActive);
        if (!idle.length) throw new Error(`all ${maxServes} opencode processes are busy: stop one first`);
        await stopEntry(idle[0]);
    }

    // The serve this chat's setup needs now (the model server may have changed since the last message).
    async function ensureServe(c) {
        const backend = c.backend || 'opencode';
        const s = C.normalizeSettings(c.settings, defaults);
        const t = backend === 'opencode' ? await target() : null;
        const key = backend === 'opencode' ? JSON.stringify([c.dir, s, t.baseURL, t.ctx]) : JSON.stringify([backend, c.dir, s]);
        let entry = serves.get(key);
        if (!entry) {
            await makeRoom();
            entry = serves.get(key);     // another chat may have started it meanwhile
        }
        if (!entry) {
            let launch = null, serve;
            if (backend === 'opencode') {
                launch = C.prepareLaunch({ base, target: t, settings: s, paths, mode: 'serve', env: minimalEnv(env), defaults, extra: { dir: c.dir, runner: 'dashboard' } });
                serve = new ServeImpl({ bin: C.opencodeBin(paths, env, home), cwd: c.dir, env: launch.env });
            } else serve = altBackends[backend]({ dir: c.dir, settings: s, env: minimalEnv(env) });
            const e = { key, dir: c.dir, serve, launch, chats: new Set(), lastActive: now(), close: null, ready: null };
            entry = e;
            serves.set(key, e);
            serve.onExit = () => { if (serves.get(key) === e) { serves.delete(key); for (const id of e.chats) { const ch = chats.get(id); if (ch) { ch.serveKey = null; notify(ch, { type: 'lldash.serve', status: 'exited' }); } } } };
            // the chats asking for this serve while it starts wait for the same start
            e.ready = (async () => {
                try { await serve.start(); } catch (err) { if (serves.get(key) === e) serves.delete(key); try { await serve.stop(); } catch { /* gone */ } throw err; }
                e.close = serve.subscribe(c.dir, (evt) => dispatch(e, evt));
                log(`${backend} ${backend === 'opencode' ? 'serve ' : ''}started for ${c.dir} (${serves.size} running)`);
            })();
        }
        await entry.ready;
        if (c.serveKey && c.serveKey !== key) { const old = serves.get(c.serveKey); if (old) old.chats.delete(c.id); }
        entry.chats.add(c.id);
        entry.lastActive = now();
        c.serveKey = key;
        return entry;
    }

    function summary(c) { return { id: c.id, dir: c.dir, title: c.title, settings: c.settings, backend: c.backend || 'opencode', lab: !!c.lab, busy: !!(c.state && c.state.busy), running: !!c.serveKey, createdAt: c.createdAt, updatedAt: c.updatedAt }; }

    async function open({ dir, settings = {}, backend = 'opencode', owner = null, labChat = false }) {
        if (!backendOk(backend)) throw new Error(`the ${backend} agent is not in this version (${['opencode', ...Object.keys(altBackends)].join(', ')} are)`);
        const real = labChat ? labDir() : allowedDir(dir);
        if (!real) throw new Error('the lab manager\'s folder (labManager.dir) is missing');
        const s = C.normalizeSettings(settings, defaults);
        const c = { id: crypto.randomBytes(16).toString('hex'), dir: real, settings: s, sessionID: null, state: null, subs: new Set(), serveKey: null, title: labChat ? 'Lab manager' : path.basename(real), owner, backend, lab: !!labChat, createdAt: now(), updatedAt: now() };
        chats.set(c.id, c);
        try {
            const entry = await ensureServe(c);
            const ses = await entry.serve.createSession(real);
            c.sessionID = ses.id;
            c.state = M.initial(ses.id);
        } catch (err) { chats.delete(c.id); throw err; }
        saveChat(c);
        return summary(c);
    }

    const validId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
    function get(id) {
        const c = validId(id) ? chats.get(id) || null : null;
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
        if (chats.has(id)) return chats.get(id);
        const r = readReg()[id];
        if (!r) return null;
        if (!r.lab && now() - (r.updatedAt || r.createdAt || 0) > expireMs) { dropChat(id); return null; }
        // the allowlist is read again: a directory taken off it since does not come back with its chat
        // (the lab manager: its folder must still be the configured labManager.dir)
        let dir;
        try {
            if (r.lab) { dir = labDir(); if (!dir || dir !== r.dir) throw new Error('not the configured lab manager folder'); } else dir = allowedDir(r.dir);
            if (!backendOk(r.backend || 'opencode')) throw new Error(`the ${r.backend} agent is not available`);
        } catch (err) { log(`chat ${id.slice(0, 8)} not reloaded: ${err.message}`); return null; }
        const c = { id, dir, settings: r.settings, sessionID: r.sessionID, state: M.initial(r.sessionID), subs: new Set(), serveKey: null, title: r.title, owner: r.owner || null, backend: r.backend || 'opencode', lab: !!r.lab, createdAt: r.createdAt, updatedAt: r.updatedAt };
        chats.set(id, c);
        try {
            const entry = await ensureServe(c);
            const list = await entry.serve.messages(r.sessionID, c.dir);
            const sent = (list || []).filter((m) => m.info && m.info.role === 'user').map((m) => (m.parts || []).filter((x) => x.type === 'text' && !x.synthetic).map((x) => x.text || '').join('\n'));
            c.state = M.fromMessages(r.sessionID, list, { sent });
        } catch (err) { c.state = { ...c.state, error: err.message }; }
        return c;
    }

    async function need(id) {
        const c = get(id) || await load(id);
        if (!c) { const e = new Error('no such chat'); e.status = 404; throw e; }
        return c;
    }

    // automated: a lane-event wake (deliver()), not typed by the owner -- the page shows it as a follow-up, not as "you"
    async function prompt(id, text, variant = null, { automated = false } = {}) {
        const c = await need(id);
        if (c.state && c.state.busy) throw new Error('this chat is still working: stop it first');
        const entry = await ensureServe(c);
        if (!c.state.messages.length && c.title === path.basename(c.dir)) c.title = String(text).split('\n')[0].slice(0, 60);
        c.state = { ...(automated ? c.state : M.noteSent(c.state, text)), busy: true, status: 'busy', error: null };
        c.updatedAt = now();
        notify(c, automated ? { type: 'lldash.automated', text: String(text) } : { type: 'lldash.sent', text: String(text) });
        try {
            await entry.serve.prompt(c.sessionID, c.dir, text, { variant: variant || null });
        } catch (err) {
            c.state = { ...c.state, busy: false, status: 'idle', error: err.message };
            notify(c, { type: 'lldash.error', error: err.message });
            throw err;
        }
        saveChat(c);
    }

    // THE LAB MANAGER: the pinned chat, found in memory or in the registry
    async function labChat() {
        for (const c of chats.values()) if (c.lab) return c;
        const hit = Object.entries(readReg()).find(([, r]) => r && r.lab);
        return hit ? load(hit[0]) : null;
    }
    // a gate pass with "Lab manager": attach to the one manager chat (its owner moves to this browser), or start it.
    // The lab's own setup: no benchmark task driver / system prompt (its folder's AGENTS.md is the instructions), allow.
    async function openLab({ backend = 'opencode', owner = null, settings = {} } = {}) {
        if (!labDir()) throw new Error('no lab manager is set up on this dashboard (dashboard.config.json labManager.dir)');
        if (!backendOk(backend)) throw new Error(`the ${backend} agent is not in this version (${['opencode', ...Object.keys(altBackends)].join(', ')} are)`);
        const cur = await labChat();
        if (cur && (cur.backend || 'opencode') === backend) {
            cur.owner = owner; cur.updatedAt = now(); saveChat(cur);
            return summary(cur);
        }
        if (cur) { if (cur.state && cur.state.busy) throw new Error('the lab manager is working: stop it before switching its agent'); await close(cur.id); }
        const { dir: _ignored, ...rest } = settings || {};
        return open({ dir: null, settings: { ...rest, driver: false, prompt: false, docs: false, permissions: 'allow' }, backend, owner, labChat: true });
    }
    // lane events into the manager (lib/labinbox.js): only when it is idle; otherwise the inbox keeps them
    async function deliver(text) {
        const c = await labChat();
        if (!c) return { delivered: false, reason: 'no lab manager chat' };
        if (c.state && c.state.busy) return { delivered: false, reason: 'busy' };
        await prompt(c.id, text, null, { automated: true });
        return { delivered: true };
    }

    async function abort(id) { const c = await need(id); const e = await ensureServe(c); return e.serve.abort(c.sessionID, c.dir); }
    async function reply(id, requestId, answer) {
        const c = await need(id);
        if (!['once', 'always', 'reject'].includes(answer)) throw new Error('reply: once, always or reject');
        const e = await ensureServe(c);
        return e.serve.replyPermission(requestId, c.dir, answer);
    }
    async function update(id, settings) {
        const c = await need(id);
        c.settings = C.normalizeSettings({ ...c.settings, ...settings }, defaults);
        saveChat(c);
        notify(c, { type: 'lldash.settings', settings: c.settings });
        return summary(c);
    }

    function subscribe(id, fn) {
        const c = get(id);
        if (!c) return () => {};
        c.updatedAt = now();
        c.subs.add(fn);
        fn({ type: 'lldash.snapshot', chat: summary(c), state: c.state });
        return () => c.subs.delete(fn);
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

    // the chats of `owner` (the sha256 of its browser's cookie) among `ids`
    function statuses(ids, owner) { return owner ? (Array.isArray(ids) ? ids : []).map(get).filter((c) => c && c.owner === owner).map(summary) : []; }

    async function close(id) {
        const c = get(id) || await load(id);
        if (!c) return false;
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

    async function stopAll() { for (const e of [...serves.values()]) await stopEntry(e); }
    function killAll() { for (const e of serves.values()) e.serve.killNow(); }

    let timer = null;
    if (sweepMs > 0) { timer = setInterval(sweep, sweepMs); if (timer.unref) timer.unref(); }

    // what the settings show: the defaults and the configured parts' names (no paths)
    function info() { return { defaults: C.normalizeSettings({}, defaults), driver: defaults.driver ? C.driverLabel(paths) : null, prompt: defaults.prompt ? C.promptLabel(paths) : null }; }

    return { allowedDir, open, get, load, prompt, abort, reply, update, subscribe, statuses, close, tasks, rebind, info, sweep, stopAll, killAll, openLab, deliver, labChat, labEnabled: () => !!labDir(),
        roots: () => roots.slice(), info: () => ({ serves: serves.size, chats: chats.size }), stopTimer: () => timer && clearInterval(timer) };
}

module.exports = { createManager, ownTarget, driverTasks, createBackendDetector, BACKENDS, agentDirs, registryFile, privateDir, minimalEnv, GUI_DEFAULTS };
