'use strict';
// One `opencode serve` process and the part of its HTTP API a chat uses (2026-12-01; opencode 1.18.34, read from its
// GET /doc and checked against a fake model server): dash-cli's chat runner and the dashboard's session manager
// (lib/ocsessions.js) both drive opencode through this.
//
//   start()   opencode serve --port 0 --hostname 127.0.0.1 in the project dir, OPENCODE_SERVER_PASSWORD set to a random
//             password (basic auth, user "opencode"): nothing else on the machine can drive it. The url is read from its
//             "opencode server listening on http://127.0.0.1:N" line.
//   createSession(dir)                POST /session?directory=
//   prompt(sid, dir, text, {variant}) POST /session/:id/prompt_async (204; the answer arrives on the event stream).
//                                     variant: the thinking level (lib/occonfig.js defines one variant per level)
//   subscribe(dir, onEvent)           GET /event?directory= (SSE), reconnected while subscribed
//   abort(sid, dir)                   POST /session/:id/abort
//   replyPermission(id, dir, reply)   POST /permission/:id/reply {reply: once | always | reject}
//   messages(sid, dir)                GET /session/:id/message (a reopened chat's history)
//   stop()                            SIGTERM, SIGKILL after 3 s
const { spawn } = require('child_process');
const crypto = require('crypto');
const Model = require('../ui/occhat/model.js');

function parseListening(text) {
    const m = String(text).match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
    return m ? m[1] : null;
}

function randomPassword() { return crypto.randomBytes(24).toString('base64url'); }

class OcServe {
    constructor({ bin, cwd, env = process.env, spawnImpl = spawn, fetchImpl = globalThis.fetch, password = randomPassword(), startTimeoutMs = 90000 }) {
        Object.assign(this, { bin, cwd, env, spawnImpl, fetchImpl, password, startTimeoutMs });
        this.url = null;
        this.proc = null;
        this.exited = false;
        this.subs = new Set();
        this.onExit = null;
    }

    start() {
        return new Promise((resolve, reject) => {
            let out = '';
            let done = false;
            const finish = (err, url) => { if (done) return; done = true; clearTimeout(timer); if (err) reject(err); else resolve(url); };
            const proc = this.spawnImpl(this.bin, ['serve', '--port', '0', '--hostname', '127.0.0.1'], {
                cwd: this.cwd, env: { ...this.env, OPENCODE_SERVER_PASSWORD: this.password }, stdio: ['ignore', 'pipe', 'pipe'],
            });
            this.proc = proc;
            const take = (chunk) => {
                out += chunk.toString();
                if (out.length > 20000) out = out.slice(-20000);
                const url = parseListening(out);
                if (url && !this.url) { this.url = url; finish(null, url); }
            };
            proc.stdout.on('data', take);
            proc.stderr.on('data', take);
            proc.on('error', (err) => finish(new Error(`opencode did not start: ${err.message}`)));
            proc.on('exit', (code, sig) => {
                this.exited = true;
                for (const s of this.subs) s.close();
                finish(new Error(`opencode serve exited (${sig || code}) before it listened: ${out.trim().split('\n').slice(-3).join(' | ')}`));
                if (this.onExit) this.onExit(code, sig);
            });
            const timer = setTimeout(() => finish(new Error(`opencode serve did not listen within ${Math.round(this.startTimeoutMs / 1000)} s`)), this.startTimeoutMs);
        });
    }

    headers(json = true) {
        const h = { Authorization: 'Basic ' + Buffer.from('opencode:' + this.password).toString('base64') };
        if (json) h['Content-Type'] = 'application/json';
        return h;
    }

    async api(method, p, dir, body) {
        if (!this.url) throw new Error('opencode serve is not running');
        const u = `${this.url}${p}${p.includes('?') ? '&' : '?'}directory=${encodeURIComponent(dir)}`;
        const res = await this.fetchImpl(u, { method, headers: this.headers(body !== undefined), body: body !== undefined ? JSON.stringify(body) : undefined });
        if (!res.ok) {
            let detail = '';
            try { detail = (await res.text()).slice(0, 300); } catch { /* none */ }
            throw new Error(`opencode ${method} ${p.split('?')[0]}: HTTP ${res.status}${detail ? ` ${detail}` : ''}`);
        }
        if (res.status === 204) return null;
        const text = await res.text();
        try { return text ? JSON.parse(text) : null; } catch { return text; }
    }

    createSession(dir, body = {}) { return this.api('POST', '/session', dir, body); }
    // the session's own permission rule for opencode's question tool (2026-12-08): the kit's interaction-mode plugin takes
    // it out of an autonomous session's tool list and puts back only a rule IT added in the same process, so a chat switched
    // from autonomous to interactive on a new serve gets it back here
    setQuestionTool(sessionID, dir, action) {
        return this.api('PATCH', `/session/${encodeURIComponent(sessionID)}`, dir, { permission: [{ permission: 'question', pattern: '*', action }] });
    }

    // Parse the configured default model ("provider/modelID") from OPENCODE_CONFIG_CONTENT so prompt_async always
    // targets the current serve's model instead of inheriting a stale modelID from an earlier session turn.
    configuredModel() {
        try {
            const raw = this.env && this.env.OPENCODE_CONFIG_CONTENT;
            if (!raw) return null;
            const m = JSON.parse(raw).model;
            if (typeof m !== 'string' || !m.includes('/')) return null;
            const i = m.indexOf('/');
            return { providerID: m.slice(0, i), modelID: m.slice(i + 1) };
        } catch { return null; }
    }

    // preamble: a synthetic part ahead of the message (a pinned chat's seed / catch-up): the model reads it, the chat
    // does not show it as the owner's
    prompt(sid, dir, text, { variant = null, agent = null, preamble = null, model = null } = {}) {
        const body = { parts: [...(preamble ? [{ type: 'text', text: String(preamble), synthetic: true }] : []), { type: 'text', text: String(text) }] };
        const m = model || this.configuredModel();
        if (m && m.providerID && m.modelID) body.model = { providerID: String(m.providerID), modelID: String(m.modelID) };
        if (variant && variant !== 'default') body.variant = variant;
        if (agent) body.agent = agent;
        return this.api('POST', `/session/${encodeURIComponent(sid)}/prompt_async`, dir, body);
    }

    async abort(sid, dir) {
        // Unblock any pending question/permission prompts for this session first so a turn waiting on user input ends
        // cleanly (best-effort: older opencode builds or empty queues ignore/404 these).
        try {
            const qs = await this.api('GET', '/question', dir);
            for (const q of Array.isArray(qs) ? qs : []) {
                if (q && q.id && (!q.sessionID || q.sessionID === sid)) {
                    try { await this.api('POST', `/question/${encodeURIComponent(q.id)}/reject`, dir); } catch { /* gone */ }
                }
            }
        } catch { /* no question endpoint or already gone */ }
        try {
            const ps = await this.api('GET', '/permission', dir);
            for (const p of Array.isArray(ps) ? ps : []) {
                if (p && p.id && (!p.sessionID || p.sessionID === sid)) {
                    try { await this.replyPermission(p.id, dir, 'reject'); } catch { /* gone */ }
                }
            }
        } catch { /* no permission endpoint or already gone */ }
        return this.api('POST', `/session/${encodeURIComponent(sid)}/abort`, dir);
    }

    // opencode's question tool (2026-12-07): answers in the order of its questions, each the labels picked (or the text typed)
    replyQuestion(id, dir, answers) { return this.api('POST', `/question/${encodeURIComponent(id)}/reply`, dir, { answers }); }
    rejectQuestion(id, dir) { return this.api('POST', `/question/${encodeURIComponent(id)}/reject`, dir); }

    replyPermission(id, dir, reply) {
        if (!['once', 'always', 'reject'].includes(reply)) throw new Error(`reply: once, always or reject (not ${reply})`);
        return this.api('POST', `/permission/${encodeURIComponent(id)}/reply`, dir, { reply });
    }

    messages(sid, dir) { return this.api('GET', `/session/${encodeURIComponent(sid)}/message`, dir); }

    // The event stream for one directory; reconnects (1 s) while subscribed. Returns close().
    subscribe(dir, onEvent) {
        const sub = { closed: false, ac: null, close: () => { sub.closed = true; if (sub.ac) sub.ac.abort(); this.subs.delete(sub); } };
        this.subs.add(sub);
        const loop = async () => {
            while (!sub.closed && !this.exited) {
                sub.ac = new AbortController();
                try {
                    const res = await this.fetchImpl(`${this.url}/event?directory=${encodeURIComponent(dir)}`, { headers: this.headers(false), signal: sub.ac.signal });
                    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
                    const dec = new TextDecoder();
                    let rest = '';
                    for await (const chunk of res.body) {
                        const r = Model.parseSSE(rest + dec.decode(chunk, { stream: true }));
                        rest = r.rest;
                        for (const e of r.events) { try { onEvent(e); } catch { /* a listener's own problem */ } }
                    }
                } catch { /* dropped or closed */ }
                if (!sub.closed && !this.exited) await new Promise((r) => setTimeout(r, 1000));
            }
        };
        loop();
        return sub.close;
    }

    stop() {
        for (const s of [...this.subs]) s.close();
        const p = this.proc;
        if (!p || this.exited || p.exitCode != null) return Promise.resolve();
        return new Promise((resolve) => {
            const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 3000);
            p.once('exit', () => { clearTimeout(t); resolve(); });
            try { p.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
        });
    }

    // Synchronous last resort (process 'exit' handlers cannot wait).
    killNow() { try { if (this.proc && !this.exited) this.proc.kill('SIGKILL'); } catch { /* gone */ } }
}

module.exports = { OcServe, parseListening, randomPassword };
