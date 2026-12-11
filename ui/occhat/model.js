// An opencode chat's state, from opencode serve's event stream (2026-12-01). ONE reducer for every client: dash-cli's
// chat runner, the dashboard's session manager (lib/ocsessions.js keeps a state per chat and sends it as the snapshot a
// reloaded page starts from) and the browser's opencode chat (ui/occhat/index.js).
//
// A classic script, not an ES module, for the same reason as ui/shared/modelname.js: Node 20's require() cannot load ESM.
// It sets `globalThis.OcChatModel` and, under Node's CommonJS loader, `module.exports`.
//
// opencode 1.18.34's stream (GET /event; checked against a recorded run, test/fixtures/opencode-events-1.18.34.jsonl):
//   message.updated {info}                     a message's role, tokens, finish, error, time
//   message.part.updated {part}                a part: text / reasoning (text), tool (tool, callID, state {status,
//                                              input, output, title, error}), step-start / step-finish (tokens)
//   message.part.delta {messageID, partID, field, delta}   streamed text of a part
//   session.status {status:{type}}             busy / idle / retry;  session.idle: the turn is over
//   permission.asked {id, permission, patterns, metadata}; permission.replied {requestID}
//   todo.updated {todos}; session.diff {diff}; session.error {error}; session.compacted
// Every one carries a sessionID (properties.sessionID, or in info / part); other sessions' events are ignored.
(function (root) {
    'use strict';

    function initial(sessionID, { sent = [] } = {}) {
        return { sessionID, busy: false, status: 'idle', messages: [], permissions: [], questions: [], todos: [], diff: [], error: null, compactions: 0, tokens: null, sent: sent.slice(-50) };
    }

    function sidOf(p) {
        if (!p) return null;
        return p.sessionID || (p.info && p.info.sessionID) || (p.part && p.part.sessionID) || null;
    }

    function msgIndex(st, id) { return st.messages.findIndex((m) => m.info.id === id); }

    function ensureMsg(st, id, role) {
        let i = msgIndex(st, id);
        if (i < 0) { st.messages.push({ info: { id, role: role || 'assistant' }, parts: [] }); i = st.messages.length - 1; }
        return st.messages[i];
    }

    function errText(err) {
        if (!err) return null;
        if (typeof err === 'string') return err;
        const d = err.data || {};
        return d.message || err.message || err.name || JSON.stringify(err).slice(0, 300);
    }

    // Copy-on-write enough for React / the browser to see a change; the state stays plain JSON.
    function reduce(prev, evt) {
        if (!evt || !evt.type) return prev;
        const p = evt.properties || {};
        const sid = sidOf(p);
        if (sid && sid !== prev.sessionID) return prev;
        if (!sid && evt.type !== 'permission.replied') return prev;
        // opencode's question tool (2026-12-07): question.asked {id, sessionID, questions: [{question, header, options:
        // [{label, description}], multiple, custom}], tool}; question.replied / question.rejected {sessionID, requestID}
        const st = { ...prev, messages: prev.messages.slice() };
        switch (evt.type) {
            case 'message.updated': {
                const info = p.info || {};
                const i = msgIndex(st, info.id);
                if (i < 0) st.messages.push({ info: { ...info }, parts: [] });
                else st.messages[i] = { ...st.messages[i], info: { ...st.messages[i].info, ...info } };
                if (info.role === 'assistant' && info.tokens && info.tokens.input && !isCompactionAssistant(st.messages[msgIndex(st, info.id)].info)) st.tokens = info.tokens;
                if (info.error) st.error = errText(info.error);
                return st;
            }
            case 'message.part.updated': {
                const part = p.part || {};
                const m0 = ensureMsg(st, part.messageID);
                const mi = msgIndex(st, part.messageID);
                const parts = m0.parts.slice();
                const j = parts.findIndex((x) => x.id === part.id);
                if (j < 0) parts.push({ ...part }); else parts[j] = { ...part };
                st.messages[mi] = { ...m0, parts };
                if (part.type === 'step-finish' && part.tokens && part.tokens.input && !isCompactionAssistant(m0.info)) st.tokens = part.tokens;
                return st;
            }
            case 'message.part.delta': {
                const mi = msgIndex(st, p.messageID);
                if (mi < 0) return prev;
                const m0 = st.messages[mi];
                const j = m0.parts.findIndex((x) => x.id === p.partID);
                if (j < 0) return prev;
                const parts = m0.parts.slice();
                const field = p.field || 'text';
                parts[j] = { ...parts[j], [field]: String(parts[j][field] || '') + String(p.delta || '') };
                st.messages[mi] = { ...m0, parts };
                return st;
            }
            case 'message.removed': {
                st.messages = st.messages.filter((m) => m.info.id !== p.messageID);
                return st;
            }
            case 'message.part.removed': {
                const mi = msgIndex(st, p.messageID);
                if (mi >= 0) st.messages[mi] = { ...st.messages[mi], parts: st.messages[mi].parts.filter((x) => x.id !== p.partID) };
                return st;
            }
            case 'session.status': {
                const t = (p.status && p.status.type) || 'idle';
                st.status = t;
                st.busy = t !== 'idle';
                if (st.busy) st.error = null;
                return st;
            }
            case 'session.idle':
                st.status = 'idle'; st.busy = false;
                return st;
            case 'session.error':
                st.error = errText(p.error) || 'error';
                return st;
            case 'session.compacted':
                st.compactions = (st.compactions || 0) + 1;
                return st;
            case 'permission.asked':
                st.permissions = prev.permissions.filter((x) => x.id !== p.id).concat([{ id: p.id, permission: p.permission, patterns: p.patterns || [], metadata: p.metadata || {}, always: p.always || [] }]);
                return st;
            case 'permission.replied':
                st.permissions = prev.permissions.filter((x) => x.id !== (p.requestID || p.permissionID || p.id));
                return st;
            case 'question.asked':
                st.questions = (prev.questions || []).filter((x) => x.id !== p.id).concat([{ id: p.id, questions: Array.isArray(p.questions) ? p.questions : [], tool: p.tool || null }]);
                return st;
            case 'question.replied':
            case 'question.rejected':
                st.questions = (prev.questions || []).filter((x) => x.id !== (p.requestID || p.id));
                return st;
            case 'todo.updated':
                st.todos = Array.isArray(p.todos) ? p.todos : [];
                return st;
            case 'session.diff':
                st.diff = Array.isArray(p.diff) ? p.diff : [];
                return st;
            default:
                return prev;
        }
    }

    // GET /session/:id/message -> the same state (a page reloaded, or a chat reopened).
    function fromMessages(sessionID, list, { sent = [] } = {}) {
        const st = initial(sessionID, { sent });
        for (const m of list || []) {
            st.messages.push({ info: { ...(m.info || {}) }, parts: (m.parts || []).map((x) => ({ ...x })) });
            const t = m.info && m.info.tokens;
            if (m.info && m.info.role === 'assistant' && t && t.input && !isCompactionAssistant(m.info)) st.tokens = t;
        }
        // the todo list survives the reload (12-10, Kyle: "I still don't see the todolist"): the newest todowrite call in
        // the history is the list opencode holds, until the next todo.updated event says otherwise.
        for (let i = st.messages.length - 1; i >= 0 && !st.todos.length; i -= 1) {
            const parts = st.messages[i].parts || [];
            for (let j = parts.length - 1; j >= 0; j -= 1) {
                const x = parts[j];
                if (!x || x.type !== 'tool' || !/^todo/i.test(x.tool || '')) continue;
                const s = x.state || {};
                const todos = (s.input && s.input.todos) || (Array.isArray(s.output) ? s.output : null) || (s.metadata && s.metadata.todos) || null;
                if (Array.isArray(todos) && todos.length) { st.todos = todos; break; }
            }
        }
        return st;
    }

    function noteSent(st, text) { return { ...st, sent: (st.sent || []).concat([String(text)]).slice(-50) }; }

    function isCompactionAssistant(info) {
        return !!(info && (info.mode === 'compaction' || info.summary === true || info.agent === 'compaction'));
    }

    // THE CONTEXT OPENCODE COUNTS (2026-12-08, Kyle: "why is it compacting context while I see 50k out of 131k?"): opencode
    // compares ONE step's tokens -- its prompt + cached + completion (the step's `total`) -- with the compaction point
    // (limit.input - compaction.reserved), never the model server's window. The meter had shown the newest assistant
    // message's tokens, which after a compaction is the summary call's own (42.7k in + 8.1k out = 50.8k) while the real
    // context was 120.7k going in and 59-78k coming out.
    function stepTokens(m) {
        const t = m && m.info && m.info.tokens;
        if (t && (Number(t.total) || Number(t.input))) return t;
        const sf = [...((m && m.parts) || [])].reverse().find((x) => x.type === 'step-finish' && x.tokens && (Number(x.tokens.total) || Number(x.tokens.input)));
        return sf ? sf.tokens : null;
    }
    function stepUsed(t) {
        const c = (t && t.cache) || {};
        return Number(t && t.total) || ((t.input || 0) + (t.output || 0) + (c.read || 0) + (c.write || 0));
    }
    // the last real (non-compaction) step before message index `before` -> its token count, or null
    function lastStepUsed(msgs, before) {
        for (let i = Math.min(before, msgs.length) - 1; i >= 0; i -= 1) {
            const m = msgs[i];
            if (!m || !m.info || m.info.role !== 'assistant' || isCompactionAssistant(m.info)) continue;
            const t = stepTokens(m);
            if (t) return stepUsed(t);
        }
        return null;
    }
    // { used, compacted } for the chat's meter: the last real step's count, and whether a compaction came after it (the next
    // step then shows the new size); null when no step has finished
    function contextUse(st) {
        const msgs = (st && st.messages) || [];
        let compacted = false;
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
            const m = msgs[i];
            if (!m || !m.info) continue;
            if (m.info.role === 'user') { if ((m.parts || []).some((x) => x.type === 'compaction')) compacted = true; continue; }
            if (m.info.role !== 'assistant') continue;
            if (isCompactionAssistant(m.info)) { compacted = true; continue; }
            const t = stepTokens(m);
            if (t) return { used: stepUsed(t), compacted };
        }
        return null;
    }

    function msgCreatedMs(m) {
        const t = m && m.info && m.info.time && Number(m.info.time.created);
        return Number.isFinite(t) && t > 0 ? t : null;
    }

    // A flat list for renderers: {kind: user|reasoning|text|tool|compaction|error, ...}. A user message whose text this
    // client did not send is the task driver's (or opencode's own) follow-up: from 'followup'. Compaction trigger +
    // assistant summary pair into ONE `compaction` entry from the moment compaction starts (including prefill).
    function view(st) {
        const out = [];
        const sent = new Set(st.sent || []);
        const msgs = st.messages || [];
        const pushCompaction = (id, compPart, asstMsg, lastIdx, firstIdx) => {
            const parts = (asstMsg && asstMsg.parts) || [];
            const info = (asstMsg && asstMsg.info) || {};
            const reasoning = parts.filter((x) => x.type === 'reasoning' && x.text).map((x) => x.text).join('\n');
            const text = parts.filter((x) => x.type === 'text' && x.text && !x.synthetic).map((x) => x.text).join('\n');
            const finished = Boolean(info.finish || info.error || parts.some((x) => x.type === 'step-finish') || lastIdx < msgs.length - 1 || !st.busy);
            const startedAt = (compPart && compPart.time && Number(compPart.time.start)) || msgCreatedMs(asstMsg) || null;
            const before = lastStepUsed(msgs, firstIdx);   // the step the compaction followed: what opencode compared
            out.push({
                kind: 'compaction',
                id,
                status: finished ? 'completed' : 'running',
                auto: !!(compPart && compPart.auto),
                ...(before != null ? { stepUsed: before } : {}),
                reasoning,
                text,
                ...(startedAt ? { startedAt } : {}),
            });
            if (info.error) out.push({ kind: 'error', id: info.id + ':err', text: errText(info.error) });
        };
        for (let mi = 0; mi < msgs.length; mi += 1) {
            const m = msgs[mi];
            if (m.info.role === 'user') {
                const compPart = (m.parts || []).find((x) => x.type === 'compaction');
                const text = (m.parts || []).filter((x) => x.type === 'text' && !x.synthetic).map((x) => x.text || '').join('\n');
                if (compPart && !text) {
                    const next = msgs[mi + 1];
                    if (next && next.info && next.info.role === 'assistant' && isCompactionAssistant(next.info)) {
                        const created = msgCreatedMs(m);
                        const cp = created && !(compPart.time && compPart.time.start) ? { ...compPart, time: { start: created } } : compPart;
                        pushCompaction(compPart.id || m.info.id, cp, next, mi + 1, mi);
                        mi += 1;
                    } else {
                        const created = msgCreatedMs(m);
                        const cp = created && !(compPart.time && compPart.time.start) ? { ...compPart, time: { start: created } } : compPart;
                        pushCompaction(compPart.id || m.info.id, cp, null, mi, mi);
                    }
                    continue;
                }
                if (!text) continue;
                const det = st.details && Array.isArray(st.details[text]) ? st.details[text] : null;   // a lab wake's raw lines (2026-12-04)
                const uAt = msgCreatedMs(m);
                out.push({ kind: 'user', id: m.info.id, text, from: sent.has(text) ? 'you' : 'followup', ...(det ? { details: det } : {}), ...(uAt ? { at: uAt } : {}) });
                continue;
            }
            if (isCompactionAssistant(m.info)) {
                pushCompaction(m.info.id, null, m, mi, mi);
                continue;
            }
            const agent = m.info.agent || null;   // a pinned thread's record names its agent (12-04)
            const n0 = out.length;
            // each entry's time (2026-12-07, "timestamps on every message"): the part's start, else its message's creation
            const mAt = msgCreatedMs(m);
            const atOf = (t) => { const v = t && Number(t.start); return Number.isFinite(v) && v > 0 ? v : mAt; };
            for (const x of m.parts || []) {
                let e = null;
                if (x.type === 'reasoning' && x.text) e = { kind: 'reasoning', id: x.id, text: x.text, ...(x.time && x.time.end ? { ended: true } : {}), at: atOf(x.time) };
                else if (x.type === 'text' && x.text && !x.synthetic) e = { kind: 'text', id: x.id, text: x.text, at: atOf(x.time) };
                else if (x.type === 'tool') {
                    const s = x.state || {};
                    e = { kind: 'tool', id: x.id, tool: x.tool, status: s.status || 'pending', title: s.title || '', input: s.input || {}, output: s.output != null ? s.output : ((s.metadata && s.metadata.output) || ''), error: s.error || null, metadata: s.metadata || {}, time: s.time || null, at: atOf(s.time) };
                }
                if (e) { if (e.at == null) delete e.at; out.push(e); }
            }
            if (agent) for (let i = n0; i < out.length; i += 1) out[i].agent = agent;
            if (m.info.error) out.push({ kind: 'error', id: m.info.id + ':err', text: errText(m.info.error) });
        }
        return out;
    }

    function argOf(input) {
        if (!input || typeof input !== 'object') return '';
        const v = input.command || input.filePath || input.file_path || input.path || input.pattern || input.url || input.query || input.description;
        return typeof v === 'string' ? v.split('\n')[0] : JSON.stringify(input).slice(0, 120);
    }

    // `bash: ls -> completed` (one line per tool call).
    function toolLine(e) {
        const arg = e.title || argOf(e.input);
        const st = e.status === 'completed' ? 'done' : e.status === 'error' ? `error: ${String(e.error || '').split('\n')[0]}` : e.status;
        return `${e.tool}${arg ? `: ${arg}` : ''} -> ${st}`;
    }

    // A tool call's state in WORDS (12-04, Kyle on an e-ink tablet: "the colors are not clear, I didn't see any green
    // pytest line"): "running · 4m 12s" / "waiting for your approval" / "done" / "failed" -- never only a colour.
    function elapsed(ms) {
        const sec = Math.max(0, Math.floor(Number(ms) / 1000) || 0), m = Math.floor(sec / 60), h = Math.floor(m / 60);
        return h ? `${h}h ${m % 60}m` : m ? `${m}m ${sec % 60}s` : `${sec}s`;
    }
    function toolState(e, now = Date.now(), waiting = false) {
        if (e.status === 'completed') return 'done';
        if (e.status === 'error') return 'failed';
        if (waiting) return 'waiting for your approval';
        const t0 = e.time && Number(e.time.start);
        return t0 ? `running · ${elapsed(now - t0)}` : 'running';
    }
    // the chat's busy chip in words: what it is doing now
    function busyLine(st, now = Date.now()) {
        if (!st || !st.busy) return 'idle';
        if ((st.permissions || []).length) return 'working · waiting for your approval';
        if ((st.questions || []).length) return 'working · waiting for your answer';
        const v = view(st);
        for (let i = v.length - 1; i >= 0; i -= 1) {
            const e = v[i];
            if (e.kind === 'user') break;
            if (e.kind === 'tool' && e.status !== 'completed' && e.status !== 'error') {
                const t0 = e.time && Number(e.time.start);
                return `working · running ${e.tool}${t0 ? ` ${elapsed(now - t0)}` : ''}`;
            }
        }
        const last = v[v.length - 1];
        if (last && last.kind === 'compaction' && last.status === 'running') {
            return last.startedAt ? `working · compacting ${elapsed(now - last.startedAt)}` : 'working · compacting';
        }
        return last && last.kind === 'reasoning' ? 'working · thinking' : last && last.kind === 'text' ? 'working · writing' : 'working';
    }

    function permissionLine(p) {
        const what = (p.metadata && (p.metadata.command || p.metadata.filepath || p.metadata.filePath)) || (p.patterns || []).join(' ');
        return `${p.permission}${what ? `: ${what}` : ''}`;
    }

    // One SSE chunk -> parsed `data:` JSON payloads, and the unfinished tail to prepend to the next chunk.
    function parseSSE(text, into) {
        const events = into || [];
        let rest = String(text);
        let i;
        while ((i = rest.indexOf('\n\n')) !== -1) {
            const frame = rest.slice(0, i);
            rest = rest.slice(i + 2);
            const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
            if (!data) continue;
            try { events.push(JSON.parse(data)); } catch { /* a broken frame */ }
        }
        return { events, rest };
    }

    const api = { initial, reduce, fromMessages, noteSent, view, contextUse, stepUsed, toolLine, toolState, busyLine, elapsed, permissionLine, parseSSE, sidOf };
    root.OcChatModel = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
