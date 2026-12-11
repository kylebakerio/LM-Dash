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
//   subscribe / abort / messages / stop / killNow
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const M = require('../ui/occhat/model.js');

const EFFORTS = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const LIVE = new Set();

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
    constructor({ bin = 'agy', cwd, env = {}, store, addDirs = [], model = null, modelCatalog = null, permissions = 'allow', deny = [], pathPrepend = [], spawnImpl = spawn } = {}) {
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
        });
        this.subs = new Set();
        this.running = new Map();       // sid -> child process
        this.states = new Map();        // sid -> reduced state
        this.conversations = new Map(); // sid -> agy conversation_id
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

    storeFile(sid) { return path.join(this.store, `${String(sid).replace(/[^A-Za-z0-9_-]/g, '_')}.json`); }
    readStore(sid) { try { return JSON.parse(fs.readFileSync(this.storeFile(sid), 'utf8')); } catch { return null; } }
    save(sid) {
        if (!this.store) return;
        const st = this.states.get(sid);
        const cid = this.conversations.get(sid) || null;
        if (!st && !cid) return;
        fs.mkdirSync(this.store, { recursive: true, mode: 0o700 });
        const tmp = `${this.storeFile(sid)}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ sessionID: sid, conversationId: cid, messages: st ? st.messages : [] }), { mode: 0o600 });
        fs.renameSync(tmp, this.storeFile(sid));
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

    emit(sid, type, properties) {
        const evt = { type, properties: { sessionID: sid, ...properties } };
        if (!this.states.has(sid)) {
            const old = this.readStore(sid);
            this.states.set(sid, old && Array.isArray(old.messages) ? M.fromMessages(sid, old.messages) : M.initial(sid));
        }
        this.states.set(sid, M.reduce(this.states.get(sid), evt));
        for (const s of [...this.subs]) { try { s.fn(evt); } catch { /* listener's own problem */ } }
    }

    userMessage(sid, text) {
        const uid = `user_${Date.now()}_${++this.n}`;
        this.emit(sid, 'message.updated', { info: { id: uid, sessionID: sid, role: 'user', time: { created: Date.now() } } });
        this.emit(sid, 'message.part.updated', { part: { id: `${uid}:0`, sessionID: sid, messageID: uid, type: 'text', text: String(text) } });
    }

    args(sid, dir, variant) {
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

    async prompt(sid, dir, text, { variant = null, preamble = null } = {}) {
        if (this.running.has(sid) || LIVE.has(sid)) throw new Error('this chat is still working: stop it first');
        LIVE.add(sid);
        let args, n, proc;
        try {
            await this.start();
            args = this.args(sid, dir, variant);
            n = ++this.n;
            this.userMessage(sid, text);
            this.emit(sid, 'session.status', { status: { type: 'busy' } });
            const env = { ...this.env, LAB_MANAGER_BACKEND: 'agy' };
            if (this.pathPrepend.length) Object.assign(env, { PATH: [...this.pathPrepend, env.PATH || '/usr/bin:/bin'].join(':'), ASKSHIM_AGENT: 'Gemini' });
            proc = this.spawnImpl(this.bin, args, { cwd: dir || this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (err) { LIVE.delete(sid); throw err; }
        this.running.set(sid, proc);

        const mid = `agy_${Date.now()}_${n}`;
        let assistantCreated = false;
        const ensureAssistant = () => {
            if (assistantCreated) return;
            assistantCreated = true;
            this.emit(sid, 'message.updated', { info: { id: mid, sessionID: sid, role: 'assistant', time: { created: Date.now() } } });
        };

        const tools = new Map();       // step_index -> { id, tool, input, start }
        const textByStep = new Map();  // step_index -> accumulated text
        const thinkByStep = new Map(); // step_index -> accumulated reasoning
        let streamedAnyText = false;
        let gotResult = false;
        let rest = '';
        let errTail = '';

        const emitTokens = (u) => {
            if (!u || typeof u !== 'object') return;
            const input = Number(u.input_tokens || 0) + Number(u.cache_read_tokens || 0);
            const output = Number(u.output_tokens || 0);
            const reasoning = Number(u.thinking_tokens || 0);
            if (!input && !output && !reasoning) return;
            ensureAssistant();
            this.emit(sid, 'message.updated', {
                info: {
                    id: mid, sessionID: sid, role: 'assistant',
                    tokens: { input, output, reasoning, cache: { read: Number(u.cache_read_tokens || 0), write: 0 } },
                },
            });
        };

        const handleLine = (l) => {
            if (!l.startsWith('{')) {
                if (/^(error:|AGY_ERROR:)/i.test(l)) errTail = `${errTail}\n${l}`.slice(-2000);
                return;
            }
            let j;
            try { j = JSON.parse(l); } catch { return; }
            const cid = j.conversation_id || (j.step_update && j.step_update.conversation_id) || (j.result && j.result.conversation_id);
            if (typeof cid === 'string' && cid) this.conversations.set(sid, cid);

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
                    let rec = tools.get(idx);
                    if (!rec) {
                        rec = { id: `${mid}:t${idx}`, tool, input, start: Date.now() };
                        tools.set(idx, rec);
                        this.emit(sid, 'message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'running', input: rec.input, time: { start: rec.start } } },
                        });
                    }
                    if (state === 'DONE') {
                        const out = toolOutput(ti);
                        this.emit(sid, 'message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'completed', input: rec.input, output: out, time: { start: rec.start, end: Date.now() } } },
                        });
                    } else if (state === 'ERROR') {
                        const msg = errorText(ti.error || su.error || ti);
                        this.emit(sid, 'message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: rec.id, type: 'tool', callID: rec.id, tool: rec.tool,
                                state: { status: 'error', input: rec.input, error: msg, output: msg, time: { start: rec.start, end: Date.now() } } },
                        });
                    }
                } else if (stype === 'agent_response') {
                    const tdelta = su.thinking_delta ?? su.thought_delta;
                    if (typeof tdelta === 'string' && tdelta) {
                        ensureAssistant();
                        const next = (thinkByStep.get(idx) || '') + tdelta;
                        thinkByStep.set(idx, next);
                        this.emit(sid, 'message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: `${mid}:r${idx}`, type: 'reasoning', text: next },
                        });
                    }
                    if (typeof su.text_delta === 'string' && su.text_delta) {
                        ensureAssistant();
                        streamedAnyText = true;
                        const next = (textByStep.get(idx) || '') + su.text_delta;
                        textByStep.set(idx, next);
                        this.emit(sid, 'message.part.updated', {
                            part: { sessionID: sid, messageID: mid, id: `${mid}:p${idx}`, type: 'text', text: next },
                        });
                    }
                    if (state === 'DONE' && su.usage) emitTokens(su.usage);
                    if (state === 'ERROR') this.emit(sid, 'session.error', { error: errorText(su.error || 'agent_response ERROR') });
                } else if (stype === 'error_message' && su.error) {
                    this.emit(sid, 'session.error', { error: errorText(su.error) });
                }
            } else if (j.event === 'result' && j.result && typeof j.result === 'object') {
                gotResult = true;
                const r = j.result;
                if (r.usage) emitTokens(r.usage);
                if (!streamedAnyText && typeof r.response === 'string' && r.response.trim()) {
                    ensureAssistant();
                    this.emit(sid, 'message.part.updated', {
                        part: { sessionID: sid, messageID: mid, id: `${mid}:final`, type: 'text', text: r.response },
                    });
                }
                if (String(r.status || '').toUpperCase() === 'ERROR') {
                    this.emit(sid, 'session.error', { error: errorText(r.error || r.finished_reason || 'agy error') });
                }
            } else if (j.event === 'error') {
                this.emit(sid, 'session.error', { error: errorText(j.error || j) });
            }
        };

        proc.stdout.on('data', (c) => {
            rest += c.toString();
            const ls = rest.split('\n');
            rest = ls.pop();
            for (const l of ls) if (l.trim()) handleLine(l.trim());
        });
        proc.stderr.on('data', (c) => { errTail = (errTail + c.toString()).slice(-2000); });

        const finish = (code, sig) => {
            if (this.running.get(sid) !== proc) return;
            if (rest.trim()) handleLine(rest.trim());
            this.running.delete(sid);
            LIVE.delete(sid);
            if (!gotResult && sig !== 'SIGINT' && code !== 130) {
                this.emit(sid, 'session.error', {
                    error: `agy exited (${sig || code})${errTail.trim() ? `: ${errTail.trim().split('\n').slice(-3).join(' | ')}` : ''}`,
                });
            }
            this.emit(sid, 'session.status', { status: { type: 'idle' } });
            this.emit(sid, 'session.idle', {});
            try { this.save(sid); } catch { /* store is best-effort */ }
        };

        proc.on('error', (e) => { errTail += e.message; finish(1, null); });
        proc.on('exit', finish);
        proc.stdin.on('error', () => { /* gone early */ });
        const fullText = preamble ? `${preamble}\n\n---\n\n${String(text)}` : String(text);
        proc.stdin.write(`${JSON.stringify({ event: 'user', message: { content: fullText } })}\n`);
        proc.stdin.end();
        return null;
    }

    async abort(sid) {
        const p = this.running.get(sid);
        if (p) {
            try { p.stdin.end(); } catch { /* gone */ }
            try { p.kill('SIGINT'); } catch { /* gone */ }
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
        return Promise.all(all.map((p) => new Promise((resolve) => {
            if (p.exitCode != null) return resolve();
            const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 3000);
            p.once('exit', () => { clearTimeout(t); resolve(); });
            try { p.kill('SIGINT'); } catch { clearTimeout(t); resolve(); }
        }))).then(() => undefined);
    }

    killNow() { for (const p of this.running.values()) { try { p.kill('SIGKILL'); } catch { /* gone */ } } }
}

module.exports = { AgyServe, parseAgyModels, resolveAgyModel, AGY_DEFAULT_MODELS, EFFORTS };
