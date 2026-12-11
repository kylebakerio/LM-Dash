'use strict';
// Antigravity CLI (agy / Gemini) as an agent-chat backend (2026-12-06, sweeps/lab-manager/DESIGN.md (b)).
// Same interface as lib/ocserve.js and lib/ccserve.js so the session manager, routes, reducer, pinned threads
// (Lab manager), and UI work identically:
//
//   start()                     checks that the `agy` binary is reachable
//   createSession(dir)          a fresh session id (uuid); agy's real conversation_id is captured from its `init`
//                               event on the first turn and passed back via `--conversation <cid>` on later turns
//   prompt(sid, dir, text, o)   spawns `agy --input-format stream-json --output-format stream-json ... --print=`,
//                               writes one NDJSON user message to stdin, and maps `step_update` / `result` / `error`
//                               lines onto opencode-shaped events for subscribe()'s listeners
//   reattach(sid)               recovers / reattaches to an in-flight or recently-finished detached turn on disk
//   subscribe / abort / messages / stop / killNow
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const M = require('../ui/occhat/model.js');

const RUNNER_SCRIPT = path.join(__dirname, 'agyrunner.js');
const EFFORTS = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const LIVE = new Set();

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (e) { return !!(e && e.code === 'EPERM'); }
}

// Parse `agy models` output into grouped model families with their supported thinking levels.
// Example lines:
//   gemini-4-neon-high             Gemini 4 Neon (High)
//   gemini-pro-orchestrator-neon   Orchestrator (Neon)
function parseAgyModels(output) {
    const clean = String(output || '')
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
        .replace(/\r/g, '\n');
    const byId = new Map();
    const order = [];
    for (const raw of clean.split('\n')) {
        const line = raw.replace(/^[^\x20-\x7e]+/, '').trim();
        const m = /^([a-z0-9][a-z0-9._-]{2,80})\s{2,}(.+)$/.exec(line);
        if (!m) continue;
        const id = m[1], label = m[2].trim();
        const em = /^(.*)-(none|low|medium|high|xhigh|max)$/.exec(id);
        const lm = em ? /^(.*)\s+\((None|Low|Medium|High|XHigh|Max)\)$/i.exec(label) : null;
        if (em && lm) {
            const base = em[1], eff = em[2].toLowerCase(), baseLabel = lm[1].trim();
            let rec = byId.get(base);
            if (!rec) { rec = { id: base, label: baseLabel, efforts: [], variants: {} }; byId.set(base, rec); order.push(rec); }
            if (!rec.efforts.includes(eff)) rec.efforts.push(eff);
            rec.variants[eff] = id;
        } else if (!byId.has(id)) {
            const rec = { id, label, efforts: [], variants: {} };
            byId.set(id, rec); order.push(rec);
        }
    }
    for (const r of order) r.efforts.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    return order;
}

const AGY_DEFAULT_MODELS = [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], variants: { low: 'gemini-4-neon-low', medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high', xhigh: 'gemini-4-neon-xhigh' } },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], variants: { low: 'gemini-4-carbon-low', medium: 'gemini-4-carbon-medium', high: 'gemini-4-carbon-high' } },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'], variants: { low: 'gemini-4-hydrogen-low', medium: 'gemini-4-hydrogen-medium', high: 'gemini-4-hydrogen-high', xhigh: 'gemini-4-hydrogen-xhigh' } },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [], variants: {} },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [], variants: {} },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: [], variants: {} },
];

function resolveAgyModel(model, variant, catalog = AGY_DEFAULT_MODELS) {
    if (!model) return null;
    const list = Array.isArray(catalog) && catalog.length ? catalog : AGY_DEFAULT_MODELS;
    const rec = list.find((x) => x && x.id === model);
    if (!rec || !rec.variants || !Object.keys(rec.variants).length) return model;
    if (variant && rec.variants[variant]) return rec.variants[variant];
    for (const pref of ['high', 'medium', 'xhigh', 'low']) if (rec.variants[pref]) return rec.variants[pref];
    return Object.values(rec.variants)[0] || model;
}

function toolOutput(info) {
    if (!info || typeof info !== 'object') return '';
    const v = info.output ?? info.result ?? info.response ?? '';
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch { return String(v); }
}

function errorText(obj) {
    if (!obj) return 'agy error';
    if (typeof obj === 'string') return obj;
    if (typeof obj.message === 'string' && obj.message) return obj.message;
    if (typeof obj.error === 'string' && obj.error) return obj.error;
    if (obj.error && typeof obj.error.message === 'string') return obj.error.message;
    try { return JSON.stringify(obj).slice(0, 400); } catch { return String(obj); }
}

class AgyServe {
    constructor({ bin = 'agy', cwd, env = {}, store, addDirs = [], model = null, modelCatalog = null, permissions = 'allow', deny = [], pathPrepend = [], spawnImpl = spawn, detach = undefined } = {}) {
        Object.assign(this, {
            bin, cwd, env, store,
            // deny rules (agy's settings: command(<prefix>), write_file(<path>)): refused even with
            // --dangerously-skip-permissions (12-08 check); the Lab manager's prompt list with yolo off (print mode cannot ask)
            deny: (Array.isArray(deny) ? deny : []).map(String).filter(Boolean),
            // folders put first on its PATH (12-08: the Lab manager's ask shims -- its prompt list ASKS Kyle, print mode can't)
            pathPrepend: (Array.isArray(pathPrepend) ? pathPrepend : []).map(String).filter(Boolean),
            addDirs: (Array.isArray(addDirs) ? addDirs : []).map(String).filter(Boolean),
            model: model || null,
            modelCatalog: modelCatalog || null,
            permissions: permissions || 'allow',
            spawnImpl,
            // Detached double-forked runs survive dashboard restarts when using real child processes + store dir.
            detach: detach !== undefined ? !!detach : (spawnImpl === spawn && !!store),
        });
        this.subs = new Set();
        this.running = new Map();       // sid -> child process OR detached handle
        this.states = new Map();        // sid -> reduced state
        this.conversations = new Map(); // sid -> agy conversation_id
        this.saveTimers = new Map();    // sid -> debounce timer
        this.onExit = null;
        this.n = 0;
    }

    async start() {
        if (this.bin.includes(path.sep)) {
            try { fs.accessSync(this.bin, fs.constants.X_OK); }
            catch { throw new Error(`agy binary not executable: ${this.bin}`); }
        }
        return 'agy';
    }

    safeSid(sid) { return String(sid).replace(/[^A-Za-z0-9_-]/g, '_'); }
    storeFile(sid) { return path.join(this.store, `${this.safeSid(sid)}.json`); }
    runFiles(sid) {
        const base = path.join(this.store, this.safeSid(sid));
        return {
            runJson: `${base}.run.json`,
            runJsonl: `${base}.run.jsonl`,
            runErr: `${base}.run.err`,
            runIn: `${base}.run.in`,
        };
    }
    readStore(sid) {
        if (!this.store) return null;
        try { return JSON.parse(fs.readFileSync(this.storeFile(sid), 'utf8')); } catch { return null; }
    }
    readRunMeta(sid) {
        if (!this.store) return null;
        try { return JSON.parse(fs.readFileSync(this.runFiles(sid).runJson, 'utf8')); } catch { return null; }
    }
    cleanupRunFiles(sid) {
        if (!this.store) return;
        for (const f of Object.values(this.runFiles(sid))) {
            try { fs.unlinkSync(f); } catch { /* gone */ }
        }
    }
    hasActiveRun(sid) {
        if (this.running.has(sid)) return true;
        const meta = this.readRunMeta(sid);
        if (!meta) return false;
        if (meta.status === 'running') return isPidAlive(meta.pid) || isPidAlive(meta.runnerPid);
        if (meta.status === 'starting') return isPidAlive(meta.runnerPid) || (Date.now() - Number(meta.startedAt || 0) < 10000);
        return false;
    }

    save(sid) {
        if (!this.store) return;
        const t = this.saveTimers.get(sid);
        if (t) { clearTimeout(t); this.saveTimers.delete(sid); }
        const st = this.states.get(sid);
        const cid = this.conversations.get(sid) || null;
        if (!st && !cid) return;
        fs.mkdirSync(this.store, { recursive: true, mode: 0o700 });
        const tmp = `${this.storeFile(sid)}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ sessionID: sid, conversationId: cid, messages: st ? st.messages : [] }), { mode: 0o600 });
        fs.renameSync(tmp, this.storeFile(sid));
    }

    scheduleSave(sid) {
        if (!this.store || this.saveTimers.has(sid)) return;
        const t = setTimeout(() => {
            this.saveTimers.delete(sid);
            try { this.save(sid); } catch { /* store is best-effort */ }
        }, 400);
        if (t.unref) t.unref();
        this.saveTimers.set(sid, t);
    }

    ensureLoaded(sid) {
        if (!this.states.has(sid)) {
            const old = this.readStore(sid);
            if (old && typeof old.conversationId === 'string' && old.conversationId && !this.conversations.has(sid)) {
                this.conversations.set(sid, old.conversationId);
            }
            this.states.set(sid, old && Array.isArray(old.messages) ? M.fromMessages(sid, old.messages) : M.initial(sid));
        }
        return this.states.get(sid);
    }

    conversationOf(sid) {
        if (this.conversations.has(sid)) return this.conversations.get(sid);
        const old = this.readStore(sid);
        if (old && typeof old.conversationId === 'string' && old.conversationId) {
            this.conversations.set(sid, old.conversationId);
            return old.conversationId;
        }
        return null;
    }

    async createSession() { return { id: crypto.randomUUID() }; }

    subscribe(_dir, onEvent) {
        const sub = { fn: onEvent };
        this.subs.add(sub);
        return () => this.subs.delete(sub);
    }

    emit(sid, type, properties, { silent = false } = {}) {
        const evt = { type, properties: { sessionID: sid, ...properties } };
        this.ensureLoaded(sid);
        this.states.set(sid, M.reduce(this.states.get(sid), evt));
        if (!silent) {
            for (const s of [...this.subs]) { try { s.fn(evt); } catch { /* listener's own problem */ } }
        }
    }

    userMessage(sid, text) {
        const uid = `user_${Date.now()}_${++this.n}`;
        this.emit(sid, 'message.updated', { info: { id: uid, sessionID: sid, role: 'user', time: { created: Date.now() } } });
        this.emit(sid, 'message.part.updated', { part: { id: `${uid}:0`, sessionID: sid, messageID: uid, type: 'text', text: String(text) } });
        try { this.save(sid); } catch { /* store is best-effort */ }
    }

    args(sid, dir, variant, extraAddDirs = []) {
        const a = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', '0s'];
        // Non-interactive print mode cannot show a TTY approval prompt; bypass/allow skip prompts (labq still enforces
        // Kyle's dashboard Allow/Deny prompts for guarded queue actions).
        if (this.permissions === 'bypass' || this.permissions === 'allow') a.push('--dangerously-skip-permissions');
        else a.push('--mode', 'auto');
        if (this.deny.length) a.push('--settings', JSON.stringify({ permissions: { deny: this.deny } }));
        const dirs = [];
        const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
        add(dir || this.cwd);
        for (const d of this.addDirs) add(d);
        for (const d of Array.isArray(extraAddDirs) ? extraAddDirs : []) add(d);
        for (const d of dirs) a.push('--add-dir', d);
        const cat = typeof this.modelCatalog === 'function' ? this.modelCatalog() : this.modelCatalog;
        const resolvedModel = resolveAgyModel(this.model, variant, cat);
        if (resolvedModel) a.push('--model', resolvedModel);
        if (variant && EFFORTS.has(variant)) a.push('--effort', variant);
        const cid = this.conversationOf(sid);
        if (cid) a.push('--conversation', cid);
        a.push('--print=');
        return a;
    }

    createTurnParser(sid, mid, { silent = false } = {}) {
        const st0 = this.ensureLoaded(sid);
        const existingAsst = (st0.messages || []).find((m) => m && m.info && m.info.id === mid) || null;
        let assistantCreated = !!existingAsst;
        const existingTools = new Map();
        if (existingAsst) {
            for (const p of existingAsst.parts || []) {
                if (p && p.type === 'tool' && p.id && p.state && p.state.time && p.state.time.start) {
                    existingTools.set(p.id, p.state.time.start);
                }
            }
        }
        const tools = new Map();       // step_index -> { id, tool, input, start }
        const textByStep = new Map();  // step_index -> accumulated text
        const thinkByStep = new Map(); // step_index -> accumulated reasoning
        let streamedAnyText = false;
        let gotResult = false;
        let errTail = '';
        let isSilent = !!silent;

        const out = (type, props) => this.emit(sid, type, props, { silent: isSilent });
        const persistSoon = () => { if (!isSilent) this.scheduleSave(sid); };

        const ensureAssistant = () => {
            if (assistantCreated) return;
            assistantCreated = true;
            out('message.updated', { info: { id: mid, sessionID: sid, role: 'assistant', time: { created: Date.now() } } });
            persistSoon();
        };

        const emitTokens = (u) => {
            if (!u || typeof u !== 'object') return;
            const input = Number(u.input_tokens || 0) + Number(u.cache_read_tokens || 0);
            const output = Number(u.output_tokens || 0);
            const reasoning = Number(u.thinking_tokens || 0);
            if (!input && !output && !reasoning) return;
            ensureAssistant();
            out('message.updated', {
                info: {
                    id: mid, sessionID: sid, role: 'assistant',
                    tokens: { input, output, reasoning, cache: { read: Number(u.cache_read_tokens || 0), write: 0 } },
                },
            });
            persistSoon();
        };

        const handleLine = (l) => {
            if (!l.startsWith('{')) {
                if (/^(error:|AGY_ERROR:)/i.test(l)) errTail = `${errTail}\n${l}`.slice(-2000);
                return;
            }
            let j;
            try { j = JSON.parse(l); } catch { return; }
            const cid = j.conversation_id || (j.step_update && j.step_update.conversation_id) || (j.result && j.result.conversation_id);
            if (typeof cid === 'string' && cid) {
                const prevCid = this.conversations.get(sid);
                this.conversations.set(sid, cid);
                if (cid !== prevCid && !isSilent) {
                    try { this.save(sid); } catch { /* best-effort */ }
                }
            }

            if (j.event === 'step_update' && j.step_update && typeof j.step_update === 'object') {
                const su = j.step_update;
                const idx = su.step_index ?? 0;
                const stype = su.step_type;
                const state = su.state;

                if (stype === 'tool') {
                    ensureAssistant();
                    const ti = (su.tool_info && typeof su.tool_info === 'object') ? su.tool_info : {};
                    const tool = su.tool_name || ti.name || 'tool';
                    const input = (ti.parameters && typeof ti.parameters === 'object') ? ti.parameters : {};
                    const pid = `${mid}:t${idx}`;
                    let rec = tools.get(idx);
                    if (!rec) {
                        rec = { id: pid, tool, input, start: existingTools.get(pid) || Date.now() };
                        tools.set(idx, rec);
                        out('message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'running', input: rec.input, time: { start: rec.start } } },
                        });
                        persistSoon();
                    }
                    if (state === 'DONE') {
                        const outText = toolOutput(ti);
                        out('message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'completed', input: rec.input, output: outText, time: { start: rec.start, end: Date.now() } } },
                        });
                        persistSoon();
                    } else if (state === 'ERROR') {
                        const msg = errorText(ti.error || su.error || ti);
                        out('message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'error', input: rec.input, error: msg, output: msg, time: { start: rec.start, end: Date.now() } } },
                        });
                        persistSoon();
                    }
                } else if (stype === 'agent_response') {
                    const tdelta = su.thinking_delta ?? su.thought_delta;
                    if (typeof tdelta === 'string' && tdelta) {
                        ensureAssistant();
                        const next = (thinkByStep.get(idx) || '') + tdelta;
                        thinkByStep.set(idx, next);
                        out('message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: `${mid}:r${idx}`, type: 'reasoning', text: next },
                        });
                        persistSoon();
                    }
                    if (typeof su.text_delta === 'string' && su.text_delta) {
                        ensureAssistant();
                        streamedAnyText = true;
                        const next = (textByStep.get(idx) || '') + su.text_delta;
                        textByStep.set(idx, next);
                        out('message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: `${mid}:p${idx}`, type: 'text', text: next },
                        });
                        persistSoon();
                    }
                    if (state === 'DONE' && su.usage) emitTokens(su.usage);
                    if (state === 'ERROR') out('session.error', { error: errorText(su.error || 'agent_response ERROR') });
                } else if (stype === 'error_message' && su.error) {
                    out('session.error', { error: errorText(su.error) });
                }
            } else if (j.event === 'result' && j.result && typeof j.result === 'object') {
                gotResult = true;
                const r = j.result;
                if (r.usage) emitTokens(r.usage);
                if (!streamedAnyText && typeof r.response === 'string' && r.response.trim()) {
                    ensureAssistant();
                    out('message.part.updated', {
                        part: { sessionID: sid, messageID: mid, id: `${mid}:final`, type: 'text', text: r.response },
                    });
                }
                if (String(r.status || '').toUpperCase() === 'ERROR') {
                    out('session.error', { error: errorText(r.error || r.finished_reason || 'agy error') });
                }
                persistSoon();
            } else if (j.event === 'error') {
                out('session.error', { error: errorText(j.error || j) });
            }
        };

        return {
            handleLine,
            setSilent: (b) => { isSilent = !!b; },
            gotResult: () => gotResult,
            appendErr: (s) => { errTail = (errTail + String(s || '')).slice(-2000); },
            errTail: () => errTail,
        };
    }

    startDetachedTailer(sid, { mid, runJson, runJsonl, runErr, parser, offset = 0, rest = '', pid = null, runnerPid = null }) {
        let curOffset = offset;
        let curRest = rest;
        let curPid = pid;
        let curRunnerPid = runnerPid;
        let decoder = new StringDecoder('utf8');
        let finished = false;
        let reading = false;
        let watcher = null;
        let pollTimer = null;
        let abortKillTimer = null;

        const handle = {
            detached: true,
            get pid() { return curPid; },
            get runnerPid() { return curRunnerPid; },
            abort: () => {
                const meta = this.readRunMeta(sid);
                const p = (meta && meta.pid) || curPid;
                if (isPidAlive(p)) {
                    try { process.kill(p, 'SIGINT'); } catch { /* gone */ }
                }
                if (!abortKillTimer) {
                    abortKillTimer = setTimeout(() => {
                        abortKillTimer = null;
                        if (this.running.get(sid) !== handle) return;
                        const m2 = this.readRunMeta(sid);
                        const p2 = (m2 && m2.pid) || curPid;
                        if (isPidAlive(p2)) {
                            try { process.kill(p2, 'SIGKILL'); } catch { /* gone */ }
                        }
                    }, 1500);
                    if (abortKillTimer.unref) abortKillTimer.unref();
                }
            },
            detach: () => {
                finished = true;
                if (watcher) { try { watcher.close(); } catch { /* ignore */ } watcher = null; }
                if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
                if (abortKillTimer) { clearTimeout(abortKillTimer); abortKillTimer = null; }
                if (this.running.get(sid) === handle) this.running.delete(sid);
                LIVE.delete(sid);
            },
        };
        this.running.set(sid, handle);

        const readAvailable = () => {
            let st;
            try { st = fs.statSync(runJsonl); } catch { return; }
            if (st.size <= curOffset) return;
            const len = st.size - curOffset;
            const buf = Buffer.allocUnsafe(Math.min(len, 256 * 1024));
            let fd = null;
            try {
                fd = fs.openSync(runJsonl, 'r');
                while (curOffset < st.size) {
                    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - curOffset), curOffset);
                    if (n <= 0) break;
                    curOffset += n;
                    curRest += decoder.write(buf.subarray(0, n));
                    const ls = curRest.split('\n');
                    curRest = ls.pop();
                    for (const l of ls) if (l.trim()) parser.handleLine(l.trim());
                }
            } catch { /* ignore transient read errors */ }
            finally { if (fd != null) try { fs.closeSync(fd); } catch { /* ignore */ } }
        };

        const finish = (code, sig, metaErr = null) => {
            if (finished || this.running.get(sid) !== handle) return;
            readAvailable();
            const tail = curRest + decoder.end();
            if (tail.trim()) parser.handleLine(tail.trim());
            try {
                const errRaw = fs.readFileSync(runErr, 'utf8');
                if (errRaw) parser.appendErr(errRaw.slice(-2000));
            } catch { /* no err file */ }
            if (metaErr && !parser.errTail().includes(metaErr)) parser.appendErr(`\n${metaErr}`);
            handle.detach();
            if (!parser.gotResult() && sig !== 'SIGINT' && code !== 130) {
                const tailStr = parser.errTail().trim();
                this.emit(sid, 'session.error', {
                    error: `agy exited (${sig || code})${tailStr ? `: ${tailStr.split('\n').slice(-3).join(' | ')}` : ''}`,
                });
            }
            this.emit(sid, 'session.status', { status: { type: 'idle' } });
            this.emit(sid, 'session.idle', {});
            try { this.save(sid); } catch { /* store is best-effort */ }
            this.cleanupRunFiles(sid);
        };

        const tick = () => {
            if (finished || reading || this.running.get(sid) !== handle) return;
            reading = true;
            try {
                readAvailable();
                const meta = this.readRunMeta(sid);
                if (meta) {
                    if (meta.pid) curPid = meta.pid;
                    if (meta.runnerPid) curRunnerPid = meta.runnerPid;
                    if (meta.status === 'exited') {
                        finish(meta.code ?? 0, meta.signal || null, meta.error || null);
                        return;
                    }
                    const age = Date.now() - Number(meta.startedAt || 0);
                    if (meta.status === 'running' && !isPidAlive(curPid) && !isPidAlive(curRunnerPid)) {
                        finish(1, null, 'agy exited unexpectedly');
                        return;
                    }
                    if (meta.status === 'starting' && age > 15000 && !isPidAlive(curRunnerPid)) {
                        finish(1, null, 'agy failed to start');
                        return;
                    }
                } else if (!isPidAlive(curPid) && !isPidAlive(curRunnerPid)) {
                    finish(1, null, 'agy run metadata disappeared');
                }
            } finally {
                reading = false;
            }
        };

        try {
            const prefix = `${this.safeSid(sid)}.run.`;
            watcher = fs.watch(this.store, { persistent: false }, (_ev, fname) => {
                if (!fname || String(fname).startsWith(prefix)) tick();
            });
            watcher.on('error', () => { try { watcher.close(); } catch { /* ignore */ } watcher = null; });
        } catch { /* fall back to poll interval */ }

        pollTimer = setInterval(tick, 150);
        if (pollTimer.unref) pollTimer.unref();
        tick();
        return handle;
    }

    async reattach(sid) {
        if (this.running.has(sid)) {
            const meta = this.readRunMeta(sid);
            return { active: true, mid: meta && meta.mid, startedAt: meta && meta.startedAt, turnBy: (meta && meta.turnBy) || 'you' };
        }
        if (!this.store) return { active: false };
        const meta = this.readRunMeta(sid);
        if (!meta) return { active: false };

        this.ensureLoaded(sid);
        const { runJson, runJsonl, runErr } = this.runFiles(sid);
        const mid = meta.mid || `agy_${meta.startedAt || Date.now()}_0`;
        const parser = this.createTurnParser(sid, mid, { silent: true });

        let offset = 0;
        let rest = '';
        const decoder = new StringDecoder('utf8');
        try {
            const buf = fs.readFileSync(runJsonl);
            const lastNl = buf.lastIndexOf(0x0a);
            const completeLen = lastNl >= 0 ? lastNl + 1 : 0;
            offset = completeLen;
            if (completeLen > 0) {
                const text = buf.subarray(0, completeLen).toString('utf8');
                for (const l of text.split('\n')) if (l.trim()) parser.handleLine(l.trim());
            }
            if (lastNl + 1 < buf.length) {
                rest = decoder.write(buf.subarray(lastNl + 1));
            }
        } catch { /* runJsonl may not exist yet */ }

        const alive = (meta.status === 'running' && (isPidAlive(meta.pid) || isPidAlive(meta.runnerPid)))
            || (meta.status === 'starting' && (isPidAlive(meta.runnerPid) || Date.now() - Number(meta.startedAt || 0) < 10000));

        if (alive) {
            LIVE.add(sid);
            parser.setSilent(false);
            try { this.save(sid); } catch { /* best-effort */ }
            this.startDetachedTailer(sid, { mid, runJson, runJsonl, runErr, parser, offset, rest, pid: meta.pid || null, runnerPid: meta.runnerPid || null });
            return { active: true, mid, startedAt: meta.startedAt || null, turnBy: meta.turnBy || 'you' };
        }

        const tail = rest + decoder.end();
        if (tail.trim()) parser.handleLine(tail.trim());
        try {
            const errRaw = fs.readFileSync(runErr, 'utf8');
            if (errRaw) parser.appendErr(errRaw.slice(-2000));
        } catch { /* ignore */ }

        let errMsg = null;
        if (!parser.gotResult()) {
            const sig = meta.signal || null;
            const code = meta.code ?? null;
            if (meta.status === 'exited' && (sig === 'SIGINT' || code === 130)) {
                errMsg = null;
            } else if (meta.status === 'exited') {
                const tailStr = parser.errTail().trim();
                errMsg = meta.error || `agy exited (${sig || code})${tailStr ? `: ${tailStr.split('\n').slice(-3).join(' | ')}` : ''}`;
            } else {
                errMsg = 'agy exited unexpectedly while disconnected';
            }
        }
        try { this.save(sid); } catch { /* best-effort */ }
        this.cleanupRunFiles(sid);
        return { active: false, error: errMsg };
    }

    async prompt(sid, dir, text, { variant = null, preamble = null, turnBy = null, images = null } = {}) {
        if (this.running.has(sid) || LIVE.has(sid) || this.hasActiveRun(sid)) throw new Error('this chat is still working: stop it first');
        LIVE.add(sid);
        let args, n, env, fullText;
        const mid = `agy_${Date.now()}_${this.n + 1}`;
        try {
            await this.start();
            const savedImgs = savePromptImages(this.store || path.join(os.tmpdir(), 'lmdash-agy'), mid, images);
            const imgDirs = savedImgs.dir ? [savedImgs.dir] : [];
            args = this.args(sid, dir, variant, imgDirs);
            n = ++this.n;
            this.userMessage(sid, text);
            this.emit(sid, 'session.status', { status: { type: 'busy' } });
            env = { ...this.env, LAB_MANAGER_BACKEND: 'agy' };
            if (this.pathPrepend.length) Object.assign(env, { PATH: [...this.pathPrepend, env.PATH || '/usr/bin:/bin'].join(':'), ASKSHIM_AGENT: 'Gemini' });
            const baseText = preamble ? `${preamble}\n\n---\n\n${String(text)}` : String(text);
            fullText = savedImgs.paths.length
                ? `[Attached image(s) saved on disk — inspect with view_file: ${savedImgs.paths.join(', ')}]\n\n${baseText}`
                : baseText;
        } catch (err) { LIVE.delete(sid); throw err; }

        const parser = this.createTurnParser(sid, mid, { silent: false });

        if (this.detach) {
            const { runJson, runJsonl, runErr, runIn } = this.runFiles(sid);
            this.cleanupRunFiles(sid);
            fs.mkdirSync(this.store, { recursive: true, mode: 0o700 });
            fs.writeFileSync(runIn, `${JSON.stringify({ event: 'user', message: { content: fullText } })}\n`, { mode: 0o600 });
            fs.writeFileSync(runJsonl, '', { mode: 0o600 });
            fs.writeFileSync(runErr, '', { mode: 0o600 });
            const startedAt = Date.now();
            const tmp = `${runJson}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ version: 1, sid, mid, startedAt, turnBy: turnBy || 'you', pid: null, runnerPid: null, status: 'starting' }), { mode: 0o600 });
            fs.renameSync(tmp, runJson);

            let ack;
            try {
                const spec = { bin: this.bin, args, cwd: dir || this.cwd, env, runJson, runJsonl, runErr, runIn, sid, mid, startedAt, turnBy: turnBy || 'you' };
                ack = await new Promise((resolve, reject) => {
                    const launcher = spawn(process.execPath, [RUNNER_SCRIPT, '--detach'], { cwd: dir || this.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
                    let out = '', err = '';
                    launcher.stdout.on('data', (c) => { out += c.toString(); });
                    launcher.stderr.on('data', (c) => { err += c.toString(); });
                    launcher.on('error', reject);
                    launcher.on('close', (code) => {
                        const line = out.trim().split('\n').pop() || '';
                        try {
                            const j = JSON.parse(line);
                            if (j && j.ok) return resolve(j);
                            return reject(new Error((j && j.error) || err.trim() || `agyrunner exited (${code})`));
                        } catch {
                            return reject(new Error(err.trim() || `agyrunner exited (${code})`));
                        }
                    });
                    launcher.stdin.on('error', () => { /* gone */ });
                    launcher.stdin.write(JSON.stringify(spec));
                    launcher.stdin.end();
                });
            } catch (err) {
                LIVE.delete(sid);
                this.cleanupRunFiles(sid);
                this.emit(sid, 'session.status', { status: { type: 'idle' } });
                this.emit(sid, 'session.idle', {});
                throw err;
            }
            this.startDetachedTailer(sid, { mid, runJson, runJsonl, runErr, parser, offset: 0, rest: '', pid: ack.pid || null, runnerPid: ack.runnerPid || null });
            return null;
        }

        let proc;
        try {
            proc = this.spawnImpl(this.bin, args, { cwd: dir || this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (err) { LIVE.delete(sid); throw err; }
        this.running.set(sid, proc);

        let rest = '';
        proc.stdout.on('data', (c) => {
            rest += c.toString();
            const ls = rest.split('\n');
            rest = ls.pop();
            for (const l of ls) if (l.trim()) parser.handleLine(l.trim());
        });
        proc.stderr.on('data', (c) => parser.appendErr(c.toString()));

        const finish = (code, sig) => {
            if (this.running.get(sid) !== proc) return;
            if (rest.trim()) parser.handleLine(rest.trim());
            this.running.delete(sid);
            LIVE.delete(sid);
            if (!parser.gotResult() && sig !== 'SIGINT' && code !== 130) {
                const tailStr = parser.errTail().trim();
                this.emit(sid, 'session.error', {
                    error: `agy exited (${sig || code})${tailStr ? `: ${tailStr.split('\n').slice(-3).join(' | ')}` : ''}`,
                });
            }
            this.emit(sid, 'session.status', { status: { type: 'idle' } });
            this.emit(sid, 'session.idle', {});
            try { this.save(sid); } catch { /* store is best-effort */ }
        };

        proc.on('error', (e) => { parser.appendErr(e.message); finish(1, null); });
        proc.on('exit', finish);
        proc.stdin.on('error', () => { /* gone early */ });
        proc.stdin.write(`${JSON.stringify({ event: 'user', message: { content: fullText } })}\n`);
        proc.stdin.end();
        return null;
    }

    async abort(sid) {
        const p = this.running.get(sid);
        if (p) {
            if (p.detached) { p.abort(); return null; }
            try { p.stdin.end(); } catch { /* gone */ }
            try { p.kill('SIGINT'); } catch { /* gone */ }
        } else if (this.store) {
            const meta = this.readRunMeta(sid);
            if (meta && isPidAlive(meta.pid)) {
                try { process.kill(meta.pid, 'SIGINT'); } catch { /* gone */ }
            }
        }
        return null;
    }

    async replyPermission() { throw new Error('agy does not use interactive permission replies'); }

    async messages(sid) {
        const st = this.states.get(sid);
        if (st) return st.messages;
        const old = this.readStore(sid);
        return old && Array.isArray(old.messages) ? old.messages : [];
    }

    stop() {
        const all = [...this.running.values()];
        return Promise.all(all.map((p) => {
            if (p && p.detached) { p.detach(); return Promise.resolve(); }
            return new Promise((resolve) => {
                if (p.exitCode != null) return resolve();
                const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 3000);
                p.once('exit', () => { clearTimeout(t); resolve(); });
                try { p.kill('SIGINT'); } catch { clearTimeout(t); resolve(); }
            });
        })).then(() => undefined);
    }

    killNow() {
        for (const t of this.saveTimers.values()) clearTimeout(t);
        this.saveTimers.clear();
        for (const p of [...this.running.values()]) {
            if (p && p.detached) p.detach();
            else { try { p.kill('SIGKILL'); } catch { /* gone */ } }
        }
    }
}

const IMAGE_EXT_BY_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

function savePromptImages(baseDir, mid, images) {
    const list = Array.isArray(images) ? images : [];
    const saved = [];
    let dir = null;
    for (const im of list) {
        if (!im || typeof im !== 'object' || saved.length >= 10) continue;
        const m = typeof im.dataUrl === 'string' ? /^data:([\w/+.-]+);base64,(.*)$/s.exec(im.dataUrl) : null;
        if (!m) continue;
        const ext = IMAGE_EXT_BY_MIME[String(m[1]).toLowerCase()];
        const data = m[2];
        if (!ext || !data || data.length > 14e6) continue;
        if (!dir) {
            dir = path.join(baseDir, 'attachments', mid);
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        const f = path.join(dir, `image-${saved.length + 1}.${ext}`);
        fs.writeFileSync(f, Buffer.from(data, 'base64'), { mode: 0o600 });
        saved.push(f);
    }
    return { dir, paths: saved };
}

function parseAgyUsage(output, nowMs = Date.now()) {
    const raw = String(output || '').trim();
    if (!raw) return null;
    const normBucket = (b) => {
        if (!b || typeof b !== 'object') return null;
        const frac = Number(b.remaining_fraction);
        const pct = Number.isFinite(frac) ? Math.max(0, Math.min(100, Math.round(frac * 100))) : null;
        const resetTime = b.reset_time ? String(b.reset_time) : null;
        const parsedReset = resetTime ? Date.parse(resetTime) : NaN;
        return {
            id: b.id ? String(b.id) : null,
            name: b.name ? String(b.name) : '',
            window: b.window ? String(b.window) : null,
            percent: pct,
            remainingFraction: Number.isFinite(frac) ? frac : null,
            resetTime,
            resetMs: Number.isFinite(parsedReset) ? parsedReset : null,
            description: b.description ? String(b.description) : '',
        };
    };
    try {
        const j = JSON.parse(raw);
        const groups = j && j.command && j.command.data && Array.isArray(j.command.data.groups) ? j.command.data.groups : [];
        const gemGroup = groups.find((g) => g && /gemini/i.test(String(g.name || '')));
        if (gemGroup && Array.isArray(gemGroup.buckets)) {
            const buckets = gemGroup.buckets.map(normBucket).filter(Boolean);
            const weekly = buckets.find((b) => b.window === 'weekly' || /weekly/i.test(b.name)) || null;
            const fiveHour = buckets.find((b) => b.window === '5h' || /five\s*hour|5.?h/i.test(b.name)) || null;
            if (weekly || fiveHour) return { backend: 'agy', fetchedAt: nowMs, weekly, fiveHour };
        }
    } catch { /* fall back to text table */ }

    let weekly = null, fiveHour = null;
    for (const line of raw.split('\n')) {
        const cols = line.includes('\t') ? line.split('\t') : line.trim().split(/\s{2,}/);
        if (cols.length < 3 || !/gemini/i.test(cols[0])) continue;
        const label = String(cols[1] || '');
        const pm = /^(\d+(?:\.\d+)?)%$/.exec(String(cols[2] || '').trim());
        const pct = pm ? Math.max(0, Math.min(100, Math.round(Number(pm[1])))) : null;
        const resetTime = cols[3] ? String(cols[3]).trim() : null;
        const parsedReset = resetTime ? Date.parse(resetTime) : NaN;
        const rec = { name: label, percent: pct, remainingFraction: pct != null ? pct / 100 : null, resetTime: resetTime || null, resetMs: Number.isFinite(parsedReset) ? parsedReset : null };
        if (/weekly/i.test(label)) weekly = { ...rec, window: 'weekly' };
        else if (/five\s*hour|5.?h/i.test(label)) fiveHour = { ...rec, window: '5h' };
    }
    return (weekly || fiveHour) ? { backend: 'agy', fetchedAt: nowMs, weekly, fiveHour } : null;
}

function createAgyUsageFetcher({ bin = 'agy', execFileImpl = execFile, now = Date.now, ttlMs = 60000 } = {}) {
    let cached = null;
    let inFlight = null;
    return async (backend = 'agy', { fresh = false } = {}) => {
        if (backend && backend !== 'agy') return null;
        const t = now();
        if (cached && (!fresh ? (t - cached.fetchedAt < ttlMs) : (t - cached.fetchedAt < 5000))) return cached;
        if (inFlight) return inFlight;
        inFlight = new Promise((resolve) => {
            try {
                execFileImpl(bin, ['usage', '--json'], { encoding: 'utf8', timeout: 20000 }, (err, out) => {
                    if (!err && out) {
                        const parsed = parseAgyUsage(out, now());
                        if (parsed) cached = parsed;
                    }
                    resolve(cached);
                });
            } catch {
                resolve(cached);
            }
        }).finally(() => { inFlight = null; });
        return inFlight;
    };
}

module.exports = { AgyServe, parseAgyModels, resolveAgyModel, parseAgyUsage, createAgyUsageFetcher, AGY_DEFAULT_MODELS, EFFORTS };
