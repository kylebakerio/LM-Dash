'use strict';
// Claude Code as an agent-chat backend (2026-12-04, Kyle: run the lab manager chat on Claude now, a local model or Gemini
// later). Same interface as lib/ocserve.js (OcServe), so the session manager, routes, reducer and page stay as they are:
//
//   start()                           checks the token file; no long-lived process (one `claude -p` per message)
//   createSession(dir)                a fresh session id (uuid); the first message passes --session-id, later ones --resume
//   prompt(sid, dir, text, {variant}) spawns `claude -p --output-format stream-json --verbose`, the text on stdin, and
//                                     maps its lines onto opencode-shaped events for subscribe()'s listeners;
//                                     variant (the composer's thinking level) -> --effort
//   subscribe(dir, fn) / abort(sid) (SIGINT) / messages(sid) (the store's copy) / stop() / killNow()
//
// CREDENTIALS: its OWN token file (`claude setup-token`, passed as CLAUDE_CODE_OAUTH_TOKEN). Never Kyle's sign-in copied,
// never an API key from the dashboard's environment (the env is the minimal one the manager hands in). No token file =
// start() refuses with the command to run.
//
// PERMISSIONS (2026-12-04, Kyle: a "prompt list", not a block list; three modes, the Lab manager uses the first two):
//   bypass  nothing ever asks (--permission-mode bypassPermissions; the bridge answers yes to anything claude still asks:
//           its own safety checks, e.g. an `rm -rf`)
//   allow   everything runs except the `ask` rules (git push, pkill, killall + the chat's own list), which ask in the chat
//           as Allow / Deny through the bridge (lib/ccpermit-mcp.js, --permission-prompt-tool); anything else claude asks
//           about (a path outside its folder, a safety check) is answered yes by the bridge, never shown
//   ask     nothing pre-allowed: every tool use that is not read-only asks
// `deny` rules are refused outright; `addDirs` (--add-dir) are folders claude works in besides its own. An unanswered
// question is denied after askTimeoutMs (30 min); claude's MCP tool timeout (MCP_TOOL_TIMEOUT) is set past that. A
// question that ends without an answer (timeout, the turn stopped, the bridge call cancelled, claude went on without
// it) leaves the chat with a visible note.
//
// INPUT (12-04): --input-format stream-json, stdin kept open for the turn: a message typed while the turn runs goes into
// the SAME process (inject(): claude takes it at its next step, like its own UI) instead of waiting for the turn to end;
// stdin closes on the turn's result line. Images ride as image blocks.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { spawn } = require('child_process');
const M = require('../ui/occhat/model.js');

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// the built-in tools an "allow" chat may use without asking (claude 2.1.333's -p tool list); anything else asks
const ALLOW_ALL = ['Task', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Skill', 'TaskStop', 'ToolSearch', 'Monitor', 'TodoWrite', 'ListAgents', 'SendMessage', 'ReportFindings'];
// asked in every Claude chat (Kyle 12-04: these were a block list; now he is asked)
const BASE_ASK = ['Bash(git push:*)', 'Bash(pkill:*)', 'Bash(killall:*)'];
const PERMIT_TOOL = 'mcp__lmdash__approve';
const PERMIT_SCRIPT = path.join(__dirname, 'ccpermit-mcp.js');
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

// The chat's images ([{dataUrl} | {media_type, data}]) as claude's image blocks: png/jpeg/gif/webp, at most 10, 10 MB each
function imageBlocks(images) {
    const out = [];
    for (const im of Array.isArray(images) ? images : []) {
        if (!im || typeof im !== 'object' || out.length >= 10) continue;
        let type = im.media_type, data = im.data;
        const m = typeof im.dataUrl === 'string' ? /^data:([\w/+.-]+);base64,(.*)$/s.exec(im.dataUrl) : null;
        if (m) { type = m[1]; data = m[2]; }
        if (!IMAGE_TYPES.has(String(type)) || typeof data !== 'string' || !data || data.length > 14e6) continue;
        out.push({ type: 'image', source: { type: 'base64', media_type: type, data } });
    }
    return out;
}

// One stream-json input line: the text, then the images
function userLine(text, images) {
    const imgs = imageBlocks(images);
    const content = imgs.length ? [{ type: 'text', text: String(text) }, ...imgs] : String(text);
    return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

// Does a tool use match an ask rule ("Bash(git push:*)", "Edit(//abs/path/**)")? Bash: the prefix as a command anywhere in
// the line (after a separator or the start: "cd x && git push" asks; a false ask is cheap, a missed one is not).
function matchesAsk(rules, tool, input) {
    const inp = input && typeof input === 'object' ? input : {};
    for (const r of rules || []) {
        const m = /^(\w+)\((.*)\)$/.exec(String(r));
        if (!m || m[1] !== tool) continue;
        if (tool === 'Bash') {
            const prefix = m[2].replace(/:\*$/, '').trim();
            if (!prefix) continue;
            const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+');
            if (new RegExp(`(^|[\\s;&|(\`])${esc}(?=$|[\\s;&|)\`])`).test(String(inp.command || ''))) return true;
        } else {
            const dir = m[2].replace(/^\/\//, '/').replace(/\/?\*\*$/, '').replace(/\/+$/, '');
            const f = inp.file_path || inp.notebook_path || inp.filePath || inp.path;
            if (dir && typeof f === 'string' && (path.resolve(f) === dir || path.resolve(f).startsWith(`${dir}/`))) return true;
        }
    }
    return false;
}

// the one-line "what" of a tool use, for the Allow / Deny box
function useLine(input) {
    if (!input || typeof input !== 'object') return '';
    const v = input.command || input.file_path || input.filePath || input.notebook_path || input.path || input.url || input.pattern || input.description;
    return typeof v === 'string' ? v.split('\n')[0].slice(0, 300) : JSON.stringify(input).slice(0, 200);
}

function readToken(file) {
    try { const t = fs.readFileSync(file, 'utf8').trim(); return t || null; } catch { return null; }
}

function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n');
    return content == null ? '' : JSON.stringify(content);
}

const LIVE = new Set();   // session ids with a turn running in this process (any serve): one turn per session

class CcServe {
    constructor({ bin = 'claude', cwd, env = {}, tokenFile, store, deny = [], ask = [], addDirs = [], model = null, permissions = 'allow', spawnImpl = spawn,
        node = process.execPath, permitScript = PERMIT_SCRIPT, askTimeoutMs = 30 * 60 * 1000 }) {
        Object.assign(this, { bin, cwd, env, tokenFile, store, deny, ask: [...BASE_ASK, ...ask.filter((r) => !BASE_ASK.includes(r))], addDirs: addDirs.map(String).filter(Boolean), model, permissions, spawnImpl, node, permitScript, askTimeoutMs });
        this.open = new Map();      // sid -> the running turn's stdin, while it takes more messages (until its result line)
        this.pending = new Map();   // permission request id -> {sid, resolve, timer, key}
        this.always = new Set();    // "tool\u0000what" the owner answered Always to (this serve's life)
        this.permit = null;         // {server, sock, key}
        this.subs = new Set();
        this.running = new Map();   // sid -> child process
        this.states = new Map();    // sid -> reduced state (for the store)
        this.started = new Set();   // sessions claude has created (its init line seen): resumed, never created again
        this.exited = false;
        this.onExit = null;
        this.n = 0;
    }

    async start() {
        if (!readToken(this.tokenFile)) {
            throw new Error(`the Claude backend needs its own token: on this machine run \`claude setup-token\` and save the token it prints to ${this.tokenFile} (chmod 600)`);
        }
        await this.openPermit();
        return 'claude';
    }

    // The bridge's socket: a unix socket in the private store folder (0700), a random key per serve.
    openPermit() {
        if (this.permit) return Promise.resolve(this.permit);
        fs.mkdirSync(this.store, { recursive: true, mode: 0o700 });
        const sock = path.join(this.store, `permit-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`);
        const key = crypto.randomBytes(24).toString('hex');
        const server = net.createServer((c) => {
            let buf = '';
            c.on('error', () => { /* the asker went away */ });
            c.on('data', (d) => {
                buf += d.toString();
                const i = buf.indexOf('\n');
                if (i < 0 || buf.length > 1 << 20) return;
                let q;
                try { q = JSON.parse(buf.slice(0, i)); } catch { q = null; }
                buf = '';
                if (!q || q.key !== key) { c.end(`${JSON.stringify({ behavior: 'deny', message: 'not this dashboard\'s question' })}\n`); return; }
                let qid = null;
                c.on('close', () => { if (qid) this.settle(qid, 'cancelled'); });   // the bridge call ended without our answer
                this.askOwner(String(q.sid || ''), String(q.tool_name || ''), q.input || {}, { toolUseId: q.tool_use_id || null, onId: (x) => { qid = x; } })
                    .then((r) => { qid = null; try { c.end(`${JSON.stringify(r)}\n`); } catch { /* gone */ } });
            });
        });
        return new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(sock, () => { try { fs.chmodSync(sock, 0o600); } catch { /* best effort */ } server.unref(); this.permit = { server, sock, key }; resolve(this.permit); });
        });
    }

    closePermit() {
        if (!this.permit) return;
        try { this.permit.server.close(); } catch { /* closed */ }
        try { fs.unlinkSync(this.permit.sock); } catch { /* gone */ }
        this.permit = null;
    }

    // A tool use claude wants approved: shown in the chat; the answer (replyPermission) or the timeout settles it.
    askOwner(sid, tool, input, { toolUseId = null, onId = () => {} } = {}) {
        const what = useLine(input);
        if (this.always.has(`${tool}\u0000${what}`)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
        if (!this.running.has(sid)) return Promise.resolve({ behavior: 'deny', message: 'no running turn of this chat asked: denied' });
        // bypass: nothing asks; allow: only the ask rules reach the owner (claude's own asks -- a path outside its folder,
        // a safety check -- are answered yes)
        if (this.permissions === 'bypass' || (this.permissions !== 'ask' && !matchesAsk(this.ask, tool, input))) return Promise.resolve({ behavior: 'allow', updatedInput: input });
        const id = `ccperm_${crypto.randomBytes(8).toString('hex')}`;
        onId(id);
        return new Promise((resolve) => {
            const timer = setTimeout(() => this.settle(id, 'timeout'), this.askTimeoutMs);
            if (timer.unref) timer.unref();
            this.pending.set(id, { sid, resolve, timer, key: `${tool}\u0000${what}`, input, toolUseId, line: `${tool}${what ? `: ${what}` : ''}` });
            this.emit(sid, 'permission.asked', { id, permission: tool, patterns: what ? [what] : [], metadata: tool === 'Bash' ? { command: what } : { filepath: what }, always: [] });
        });
    }

    settle(id, reply) {
        const p = this.pending.get(id);
        if (!p) return false;
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (reply === 'always') this.always.add(p.key);
        const mins = Math.max(1, Math.round(this.askTimeoutMs / 60000));
        p.resolve(reply === 'once' || reply === 'always' ? { behavior: 'allow', updatedInput: p.input }
            : { behavior: 'deny', message: reply === 'timeout' ? `no answer from the dashboard's owner in ${mins} min: denied (ask again in your reply)` : reply === 'gone' ? 'the turn ended: denied' : reply === 'reject' ? 'the owner denied this in the dashboard' : 'the question was cancelled: denied' });
        this.emit(p.sid, 'permission.replied', { requestID: id });
        // a question that ended without the owner's answer: said in the chat (12-04: a prompt stayed on screen after
        // claude had gone on without it)
        const why = { timeout: `timed out after ${mins} min with no answer: denied`, gone: 'was cancelled: the turn ended first', cancelled: 'was cancelled: claude stopped waiting for the answer', moot: 'was closed: claude went on without the answer' }[reply];
        if (why) this.note(p.sid, `permission request (${p.line}) ${why}`);
        return true;
    }

    // a dashboard note in the chat (a user-side line in brackets, like the loop guard's)
    note(sid, text) {
        const nid = `note_${Date.now()}_${++this.n}`;
        this.emit(sid, 'message.updated', { info: { id: nid, sessionID: sid, role: 'user', time: { created: Date.now() } } });
        this.emit(sid, 'message.part.updated', { part: { id: `${nid}:0`, sessionID: sid, messageID: nid, type: 'text', text: `[${text}]` } });
    }

    // the owner's message while a turn runs: into the running process (claude takes it at its next step); false = no
    // turn takes input now (the caller queues it for the next turn)
    inject(sid, text, { images = null } = {}) {
        const w = this.open.get(sid);
        if (!w || !this.running.has(sid) || w.destroyed || w.writableEnded) return false;
        try { w.write(userLine(text, images)); } catch { return false; }
        this.userMessage(sid, text);
        return true;
    }

    userMessage(sid, text) {
        const uid = `user_${Date.now()}_${++this.n}`;
        this.emit(sid, 'message.updated', { info: { id: uid, sessionID: sid, role: 'user', time: { created: Date.now() } } });
        this.emit(sid, 'message.part.updated', { part: { id: `${uid}:0`, sessionID: sid, messageID: uid, type: 'text', text: String(text) } });
    }

    storeFile(sid) { return path.join(this.store, `${String(sid).replace(/[^A-Za-z0-9_-]/g, '_')}.json`); }
    readStore(sid) { try { return JSON.parse(fs.readFileSync(this.storeFile(sid), 'utf8')); } catch { return null; } }
    save(sid) {
        const st = this.states.get(sid);
        if (!st) return;
        fs.mkdirSync(this.store, { recursive: true, mode: 0o700 });
        const tmp = `${this.storeFile(sid)}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ sessionID: sid, started: this.started.has(sid), messages: st.messages }), { mode: 0o600 });
        fs.renameSync(tmp, this.storeFile(sid));
    }

    async createSession() { return { id: crypto.randomUUID() }; }

    subscribe(dir, onEvent) {
        const sub = { fn: onEvent };
        this.subs.add(sub);
        return () => this.subs.delete(sub);
    }

    emit(sid, type, properties) {
        const evt = { type, properties: { sessionID: sid, ...properties } };
        if (!this.states.has(sid)) {
            const old = this.readStore(sid);
            this.states.set(sid, old ? M.fromMessages(sid, old.messages) : M.initial(sid));
        }
        this.states.set(sid, M.reduce(this.states.get(sid), evt));
        for (const s of [...this.subs]) { try { s.fn(evt); } catch { /* a listener's own problem */ } }
    }

    args(sid, variant) {
        const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
        const old = this.readStore(sid);
        // resume whenever claude already has the session on disk (12-04: a turn killed before the store recorded
        // `started` -- e.g. by a dashboard restart -- made every later turn pass --session-id: "already in use")
        const onDisk = this.started.has(sid) || (old && old.started) || claudeHasSession(sid);
        if (onDisk) this.started.add(sid);
        a.push(...(onDisk ? ['--resume', sid] : ['--session-id', sid]));
        // bypass: claude's bypass mode (nothing asks); allow / ask: its asking mode + the ask rules, through the bridge
        if (this.permissions === 'bypass') a.push('--permission-mode', 'bypassPermissions');
        else {
            a.push('--permission-mode', 'default');
            if (this.permissions !== 'ask') a.push('--allowedTools', ...ALLOW_ALL);
            a.push('--settings', JSON.stringify({ permissions: { ask: this.ask } }));
        }
        if (this.addDirs.length) a.push('--add-dir', ...this.addDirs);
        if (this.permit) {
            const server = { command: this.node, args: [this.permitScript], env: { LMDASH_PERMIT_SOCK: this.permit.sock, LMDASH_PERMIT_KEY: this.permit.key, LMDASH_PERMIT_SID: sid, LMDASH_PERMIT_LOG: path.join(this.store, 'permit-calls.jsonl') } };
            a.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { lmdash: server } }), '--permission-prompt-tool', PERMIT_TOOL);
        } else a.push('--permission-prompts', 'none');   // no bridge: anything that would ask is denied, visibly in the tool result
        if (this.model) a.push('--model', this.model);
        if (variant && EFFORTS.has(variant)) a.push('--effort', variant);
        if (this.deny.length) a.push('--disallowedTools', ...this.deny);
        return a;
    }

    // preamble: text sent ahead of the message but not shown as the owner's (a pinned chat's seed / catch-up)
    // ONE TURN PER SESSION, process-wide (2026-12-04; Kyle: "Session ID ... is already in use"): the session is claimed before anything
    // is awaited, so a second prompt -- the same serve while the first waits for its start, or another serve of the same chat -- is refused
    async prompt(sid, dir, text, { variant = null, preamble = null, images = null } = {}) {
        if (this.running.has(sid) || LIVE.has(sid)) throw new Error('this chat is still working: stop it first');
        LIVE.add(sid);
        let token;
        try {
            token = readToken(this.tokenFile);
            if (!token || !this.permit) await this.start();
        } catch (err) { LIVE.delete(sid); throw err; }
        let args, n, proc;
        try {
            args = this.args(sid, variant);
            n = ++this.n;
            this.userMessage(sid, text);
            this.emit(sid, 'session.status', { status: { type: 'busy' } });
            // claude's own MCP tool timeout past the bridge's wait (12-04: a question left on screen was answered without Kyle)
            const env = { ...this.env, CLAUDE_CODE_OAUTH_TOKEN: token, MCP_TOOL_TIMEOUT: String(this.askTimeoutMs + 5 * 60 * 1000) };
            delete env.ANTHROPIC_API_KEY;
            proc = this.spawnImpl(this.bin, args, { cwd: dir || this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (err) { LIVE.delete(sid); throw err; }   // the claim never outlives a turn that did not start
        this.running.set(sid, proc);
        const tools = new Map();   // tool_use id -> {messageID, tool, input}
        const blocks = new Map();  // assistant message id -> blocks seen
        let lastAssistant = null, gotResult = false, rest = '', errTail = '';
        const line = (l) => {
            let j;
            try { j = JSON.parse(l); } catch { return; }
            if (j.type === 'system' && j.subtype === 'init' && j.session_id === sid) this.started.add(sid);
            else if (j.type === 'assistant' && j.message) {
                const mid = j.message.id || `msg_${n}_${blocks.size}`;
                lastAssistant = mid;
                if (!blocks.has(mid)) { blocks.set(mid, 0); this.emit(sid, 'message.updated', { info: { id: mid, sessionID: sid, role: 'assistant', time: { created: Date.now() } } }); }
                for (const b of j.message.content || []) {
                    const k = blocks.get(mid); blocks.set(mid, k + 1);
                    const base = { sessionID: sid, messageID: mid };
                    if (b.type === 'text') this.emit(sid, 'message.part.updated', { part: { ...base, id: `${mid}:${k}`, type: 'text', text: b.text || '' } });
                    else if (b.type === 'thinking' && b.thinking) this.emit(sid, 'message.part.updated', { part: { ...base, id: `${mid}:${k}`, type: 'reasoning', text: b.thinking } });
                    else if (b.type === 'tool_use') {
                        tools.set(b.id, { messageID: mid, tool: b.name, input: b.input || {}, start: Date.now() });
                        this.emit(sid, 'message.part.updated', { part: { ...base, id: b.id, type: 'tool', callID: b.id, tool: b.name, state: { status: 'running', input: b.input || {}, time: { start: Date.now() } } } });
                    }
                }
            } else if (j.type === 'user' && j.message && Array.isArray(j.message.content)) {
                for (const b of j.message.content) {
                    if (!b || b.type !== 'tool_result') continue;
                    // a question still on screen for this tool use: claude went on without the answer
                    for (const [id, p] of [...this.pending]) if (p.sid === sid && p.toolUseId && p.toolUseId === b.tool_use_id) this.settle(id, 'moot');
                    if (!tools.has(b.tool_use_id)) continue;
                    const t = tools.get(b.tool_use_id);
                    const out = resultText(b.content);
                    this.emit(sid, 'message.part.updated', { part: { sessionID: sid, messageID: t.messageID, id: b.tool_use_id, type: 'tool', callID: b.tool_use_id, tool: t.tool,
                        state: { ...(b.is_error ? { status: 'error', input: t.input, error: out, output: out } : { status: 'completed', input: t.input, output: out }), time: { start: t.start, end: Date.now() } } } });
                }
            } else if (j.type === 'result') {
                gotResult = true;
                // the turn answered everything it was given: no more input (a message after this waits for the next turn)
                this.open.delete(sid);
                try { proc.stdin.end(); } catch { /* gone */ }
                const u = j.usage || {};
                const input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
                if (lastAssistant && input) this.emit(sid, 'message.updated', { info: { id: lastAssistant, sessionID: sid, role: 'assistant', tokens: { input, output: u.output_tokens || 0, reasoning: 0, cache: { read: u.cache_read_input_tokens || 0, write: u.cache_creation_input_tokens || 0 } } } });
                if (j.is_error) this.emit(sid, 'session.error', { error: String(j.result || j.subtype || 'error') });
            }
        };
        proc.stdout.on('data', (c) => { rest += c.toString(); const ls = rest.split('\n'); rest = ls.pop(); for (const l of ls) if (l.trim()) line(l); });
        proc.stderr.on('data', (c) => { errTail = (errTail + c.toString()).slice(-2000); });
        const finish = (code, sig) => {
            if (this.running.get(sid) !== proc) return;
            if (rest.trim()) line(rest);
            this.running.delete(sid);
            this.open.delete(sid);
            LIVE.delete(sid);
            for (const [id, p] of [...this.pending]) if (p.sid === sid) this.settle(id, 'gone');
            if (!gotResult && sig !== 'SIGINT' && code !== 130) this.emit(sid, 'session.error', { error: `claude exited (${sig || code})${errTail.trim() ? `: ${errTail.trim().split('\n').slice(-3).join(' | ')}` : ''}` });
            this.emit(sid, 'session.status', { status: { type: 'idle' } });
            this.emit(sid, 'session.idle', {});
            try { this.save(sid); } catch { /* the store is a convenience */ }
        };
        proc.on('error', (e) => { errTail += e.message; finish(1, null); });
        proc.on('exit', finish);
        proc.stdin.on('error', () => { /* gone early */ });
        proc.stdin.write(userLine(preamble ? `${preamble}\n\n---\n\n${String(text)}` : String(text), images));
        this.open.set(sid, proc.stdin);
        return null;
    }

    async abort(sid) {
        for (const [id, pe] of [...this.pending]) if (pe.sid === sid) this.settle(id, 'gone');
        const p = this.running.get(sid);
        this.open.delete(sid);
        if (p) { try { p.stdin.end(); } catch { /* gone */ } try { p.kill('SIGINT'); } catch { /* gone */ } }
        return null;
    }

    async replyPermission(id, _dir, reply) {
        if (!['once', 'always', 'reject'].includes(reply)) throw new Error(`reply: once, always or reject (not ${reply})`);
        if (!this.settle(id, reply)) throw new Error('that question was already answered or has expired');
        return null;
    }

    async messages(sid) {
        const st = this.states.get(sid);
        if (st) return st.messages;
        const old = this.readStore(sid);
        return old ? old.messages : [];
    }

    stop() {
        const all = [...this.running.values()];
        for (const id of [...this.pending.keys()]) this.settle(id, 'gone');
        this.closePermit();
        return Promise.all(all.map((p) => new Promise((resolve) => {
            if (p.exitCode != null) return resolve();
            const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 3000);
            p.once('exit', () => { clearTimeout(t); resolve(); });
            try { p.kill('SIGINT'); } catch { clearTimeout(t); resolve(); }
        }))).then(() => undefined);
    }

    killNow() { for (const p of this.running.values()) { try { p.kill('SIGKILL'); } catch { /* gone */ } } this.closePermit(); }
}


// claude keeps each session as ~/.claude/projects/<cwd slug>/<session id>.jsonl (12-04)
function claudeHasSession(sid, home = require('os').homedir()) {
    const fs = require('fs'), path = require('path');
    const root = path.join(home, '.claude', 'projects');
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch { return false; }
    return dirs.some((d) => { try { return fs.existsSync(path.join(root, d, `${sid}.jsonl`)); } catch { return false; } });
}

module.exports = { claudeHasSession, CcServe, readToken, ALLOW_ALL, BASE_ASK, PERMIT_TOOL, useLine, matchesAsk, imageBlocks, userLine };
