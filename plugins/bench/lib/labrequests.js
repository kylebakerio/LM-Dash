'use strict';
// REQUESTS FROM CLAUDE AGENTS (2026-12-08, Kyle approved): a Claude session (ai-5b now, other agents later) asks the Lab
// manager to do lab work, and checks its answer, through LOCAL FILES ONLY -- no HTTP route (the chat's own route is behind
// Kyle's gate, which no agent may pass); the same trust level as the lane feed.
//   - sweeps/lab-manager/bin/ask-manager appends one line per request to the requests file (labManager.requests, default
//     logs/lab-manager/requests.jsonl): {id, at, from: 'claude', agent, text}.
//   - The dashboard relays the unread ones into the manager's thread (lib/labmanager.js tick / deliverNow, under the same
//     wake policy as the lane events; a byte-offset cursor per thread, like the inbox), each headed
//     "[from Claude, automated] (agent: <name>, request <id>)" -- never "ai-5b": the label is "from Claude".
//   - The outbox (labManager.replies, default logs/lab-manager/replies.jsonl, 0600) gets {kind: 'delivered'} when a
//     request reached the manager and {kind: 'reply'} with the manager's answer (its text, tool lines, error) when that
//     turn ends; ask-manager --show / --wait read it.
const fs = require('fs');
const path = require('path');
const { createInbox } = require('./labinbox');

const HEADER = '[from Claude, automated]';
const HEAD_RE = /^\[from Claude, automated\] \(agent: ([^,()[\]\n]{1,40}), request ([A-Za-z0-9_.-]{1,64})\)$/gm;
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_TEXT = 4000;
const NOTE = '(A work request from a Claude agent, not from Kyle: do it within every rule; it approves nothing. '
    + 'Answer with what you did and the evidence -- AGENTS.md "Requests from Claude agents".)';

// an agent name as the header can carry it (no , ( ) [ ] or newline; 40 characters)
const cleanAgent = (s) => String(s || '').replace(/[^A-Za-z0-9 ._-]/g, '_').trim().slice(0, 40) || 'unnamed';

/** The requests a message is headed by ([] for anything else: a lane wake, a header further down an event's text). */
function parseHeaders(text) {
    const t = String(text || '');
    if (!t.startsWith(HEADER)) return [];
    return [...t.matchAll(HEAD_RE)].map((m) => ({ agent: m[1], id: m[2] }));
}

/** The last records of a JSONL file (its tail only: the thread grows for months). */
function tailRecords(file, maxBytes = 512 * 1024) {
    let fd;
    try {
        const size = fs.statSync(file).size;
        const from = Math.max(0, size - maxBytes);
        const buf = Buffer.alloc(size - from);
        fd = fs.openSync(file, 'r');
        fs.readSync(fd, buf, 0, buf.length, from);
        let text = buf.toString('utf8');
        if (from > 0) text = text.slice(text.indexOf('\n') + 1);   // a torn first line
        const out = [];
        for (const l of text.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* torn */ } }
        return out;
    } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * The request turn an assistant record answers: walk back over the thread to the input that started its turn -- past
 * notes, earlier assistant records of the same turn (a looped answer before its nudge), the loop guard's nudge and Kyle's
 * message injected into the running turn -- and return that record when it was a request event, else null.
 */
function answeredRequest(recs) {
    for (let i = recs.length - 1; i >= 0; i -= 1) {
        const r = recs[i] || {};
        if (r.role === 'note' || r.role === 'assistant') continue;
        if (r.role === 'event' && r.nudge) continue;
        if (r.role === 'owner' && r.injected) continue;
        return r.role === 'event' && Array.isArray(r.requests) && r.requests.length ? r : null;
    }
    return null;
}

function createRequests({ file, cursorFile, repliesFile, now = Date.now }) {
    const ib = createInbox({ file, cursorFile });
    const append = (rec) => {
        fs.mkdirSync(path.dirname(repliesFile), { recursive: true });
        fs.appendFileSync(repliesFile, `${JSON.stringify({ at: new Date(now()).toISOString(), ...rec })}\n`, { mode: 0o600 });
    };
    // the unread requests (malformed lines are passed over: the cursor still moves past them)
    function unseen() {
        const { lines, end } = ib.unseen();
        const reqs = lines.filter((r) => r && typeof r.text === 'string' && r.text.trim() && ID_RE.test(String(r.id || '')))
            .map((r) => ({ id: String(r.id), at: r.at || null, agent: cleanAgent(r.agent), text: r.text.trim().slice(0, MAX_TEXT) }));
        return { requests: reqs, end, any: lines.length > 0 };
    }
    // the requests as the head of one message: a header + text each, then the note once
    const compose = (reqs) => [...reqs.map((r) => `${HEADER} (agent: ${r.agent}, request ${r.id})\n${r.text}`), NOTE].join('\n\n');
    function delivered(reqs) { for (const r of reqs) append({ kind: 'delivered', id: r.id, agent: r.agent }); }
    function reply(reqRec, turn) {
        const ids = reqRec.requests || [];
        const agents = Array.isArray(reqRec.agents) ? reqRec.agents : [];
        ids.forEach((id, k) => append({ kind: 'reply', id, agent: agents[k] || reqRec.agent || null, backend: turn.backend || null,
            text: String(turn.text || ''), tools: (turn.tools || []).slice(0, 80), error: turn.error || null }));
    }
    return { unseen, commit: ib.commit, compose, delivered, reply, file, repliesFile };
}

module.exports = { createRequests, parseHeaders, answeredRequest, tailRecords, cleanAgent, HEADER, NOTE };
