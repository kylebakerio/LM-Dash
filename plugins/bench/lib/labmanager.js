'use strict';
// THE LAB MANAGER (2026-12-04; Kyle: "lab manager functionality should be related to the lab ... its own separate
// plugin"): the lab session's role as ONE long agent chat in the dashboard, whatever agent runs it.
//
// - THREAD: the canonical history lives here, in a JSONL file (labManager.thread, default
//   logs/lab-manager/thread.jsonl; 0600, outside every repository): Kyle's messages, the event batches, each agent turn's
//   text and one line per tool call, and agent switches. The chat shows it whatever backend runs now (the core's pinned
//   chat: history()); a backend's own session is only its working copy.
// - SEED: a fresh backend session (a switch from Claude Code to opencode on a local model, a restart) gets, ahead of its
//   first message: STATE.md (the manager's running summary), one line per older message, the last turns in full -- at
//   least Kyle's last few messages and the replies to them, lane events shortened (12-08: 13 event batches had pushed his
//   message out of the window and cut his decision at "Thu") -- what of his went unanswered, and the unread lane events.
//   Every record carries its #N (its line in the thread file); `bin/lablog` (sweeps/lab-manager) searches the whole thread
//   by text, date, agent and item and prints any #N in full: THE LAB LOG is this one file, no second copy (Kyle 12-08).
//   Every later message of Kyle's carries the events that arrived since (prelude).
// - LOCAL IN ONE ACTION (12-08): the chat switched to local, or Kyle's message to it, with no model up -> needModel(): the
//   lane manager borrows its lane for him (forOwner: at the running item's end, then sticky while he uses it) and says
//   what the card waits for; his messages wait in the chat's queue and go when the model is up.
// - INBOX + CATCH-UP (lib/labinbox.js): the lane feed's events wait in the inbox; while an agent is live they go in by
//   the WAKE mode (Kyle 12-04): "between tests" (default: after a lane finishes an item, or an alert, at most once per
//   wakeMinutes, default 30), "scheduled" (every wakeMinutes), or off; when a backend starts (a Claude chat opened, a
//   model launched or a lane taken over for opencode) everything unread goes in at once, a digest when long. The
//   cursor is the thread's and moves only once the agent got the events.
// - CONTROLS in the chat (saved to dashboard.config.json labManager): "yolo" -- TWO tiers (Kyle 12-04: "a slightly more
//   reasonable second tier, that allows everything except a handful of specific higher risk commands"): on = nothing
//   asks (Claude Code's bypass mode; opencode all allowed); off = everything runs except the PROMPT LIST, which asks in
//   the chat. Both: the lab's trees (labManager.addDirs, default ~/AI ~/code /data) are working folders, so a path
//   outside the manager's own folder never asks by itself. The wake mode and its minutes; the local model shown (labManager.localModel: ONE named model Kyle
//   picks, unset = the lab manager does not run on a local model at all).
// - PROMPT LIST: the risky commands ASK Kyle in the chat (Claude Code: ask rules + the dashboard's permission bridge;
//   opencode: its "ask" permission). The lab's own queue tool (sweeps/lab-manager/bin/labq) asks through
//   POST /api/lab-manager/ask for what the lab's rules hold back (cloud runs, passes 2-3, BACKBURNER releases).
// - REQUESTS FROM CLAUDE AGENTS (2026-12-08, lib/labrequests.js): a local requests file (bin/ask-manager) relayed into
//   the thread like the lane events and under the same wake policy, each headed "[from Claude, automated] (agent, request
//   id)", in a turn of its own (never riding on Kyle's message); the answer is recorded against the request id in the
//   outbox (replies.jsonl). Files only: no HTTP route.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createInbox } = require('./labinbox');
const R = require('./labrequests');
const CR = require('./labcron');
const { LANE_OPTIONS } = require('./lanemanager');

const KEY = 'lab';
const WAKES = [['between', 'between tests: after a lane finishes an item (or an alert)'], ['scheduled', 'scheduled: every N minutes'], ['off', 'off: only when an agent starts, or with my messages']];
// Kyle's local session when the lane's item still runs (12-08 evening: take it over by default)
const ON_BUSY = [['takeover', 'take it over now (the item pauses for continuance)'], ['wait', 'wait for its item to end']];
const WAKE_MINUTES = [['10', '10 min'], ['30', '30 min'], ['60', '1 h'], ['120', '2 h'], ['240', '4 h'], ['480', '8 h']];
// what asks Kyle instead of running (Kyle 12-04: a prompt list, not a block list); labManager.promptList replaces it
const PROMPT_LIST = Object.freeze({
    bash: ['git push', 'pkill', 'killall', 'gh', 'hf upload'],
    paths: ['~/code/codebench/tasks', '~/code/codebench/harness/sysprompts'],
});

const home = (p) => String(p).replace(/^~(?=\/|$)/, os.homedir());
// the folders the manager works in besides its own (claude --add-dir)
const ADD_DIRS = Object.freeze(['~/AI', '~/code', '/data']);

// {mode: between | scheduled | off, minutes}: between = at most once per `minutes`, scheduled = every `minutes`
function wakeOf(cfg) {
    const mode = cfg.wake === false ? 'off' : WAKES.some(([k]) => k === cfg.wake) ? cfg.wake : 'between';
    const n = Number(cfg.wakeMinutes);
    return { mode, minutes: Number.isFinite(n) && n > 0 ? n : 30 };
}

// The prompt list as each backend's rules
function promptRules(cfg) {
    const pl = cfg.promptList && typeof cfg.promptList === 'object' ? cfg.promptList : PROMPT_LIST;
    const bash = (Array.isArray(pl.bash) ? pl.bash : []).map(String).filter(Boolean);
    const paths = (Array.isArray(pl.paths) ? pl.paths : []).map((p) => home(String(p)).replace(/\/+$/, '')).filter(Boolean);
    const claude = [...bash.map((c) => `Bash(${c}:*)`), ...paths.flatMap((p) => ['Edit', 'Write', 'NotebookEdit'].map((t) => `${t}(/${p}/**)`))];
    // opencode 1.18: the last matching pattern wins, '*' first; '*' in a pattern matches '/' too, and an edit outside
    // the folder is named by a relative path, so a path is matched by its last two parts
    const bashRules = { '*': 'allow' };
    for (const c of bash) { bashRules[c] = 'ask'; bashRules[`${c} *`] = 'ask'; }
    const editRules = { '*': 'allow' };
    for (const p of paths) editRules[`*${p.split('/').slice(-2).join('/')}/*`] = 'ask';
    // NO top-level '*' here (12-04, live check): opencode merges this over the global ~/.config/opencode/opencode.json, whose
    // own keys (read, edit, webfetch, bash) keep their places and a new '*' lands LAST -- and the last matching rule wins,
    // so '*': 'allow' overrode every ask (gh ran unasked). The permissions that ask by default are allowed by name instead.
    // Gemini (agy): deny rules (it cannot ask in print mode): command(<prefix>), write_file(<folder>) (12-08 probes: both
    // refused under --dangerously-skip-permissions; write_file(<folder>/**) was NOT honoured)
    const agy = [...bash.map((c) => `command(${c})`), ...paths.flatMap((p) => [`write_file(${p})`, `write_file(${p}/*)`])];
    return { claude, opencode: { external_directory: 'allow', doom_loop: 'allow', bash: bashRules, edit: editRules }, agy };
}

// the yolo box says what each tier does (from the prompt list in force)
function yoloLabel(cfg) {
    const pl = cfg && cfg.promptList && typeof cfg.promptList === 'object' ? cfg.promptList : PROMPT_LIST;
    const bash = (Array.isArray(pl.bash) ? pl.bash : []).map(String);
    const paths = (Array.isArray(pl.paths) ? pl.paths : []).map((p) => `${String(p).replace(/\/+$/, '').split('/').slice(-2).join('/')}/`);
    return `yolo: nothing asks (off: everything runs except ${[...bash, ...paths.map((p) => `edits under ${p}`)].join(', ')}, which ask me first)`;
}

function createThread(file) {
    // each record with _n: its line in the file (1-based, blank lines counted) = bin/lablog's #N
    const read = (max = 400) => {
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
        const out = [];
        text.split('\n').forEach((l, i) => { if (!l.trim()) return; try { out.push({ ...JSON.parse(l), _n: i + 1 }); } catch { /* a torn line */ } });
        return out.slice(-max);
    };
    const append = (rec) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    };
    return { read, append, file };
}

const when = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}Z`; };
// which agent: Claude Code, Gemini, or the local model by name (12-08: "a clear label of which backend answered each turn")
const AGENT_LABELS = { claude: 'Claude Code', agy: 'Gemini', opencode: 'local' };
function agentLabel(backend, model) {
    const b = AGENT_LABELS[backend] || backend || '?';
    if (backend === 'opencode') return model ? `local: ${model}` : 'local model';
    return model ? `${b} (${model})` : b;
}
const who = (r) => (r.role === 'owner' ? 'Kyle' : r.role === 'event' ? (r.source === 'claude' ? `Claude (agent ${r.agent || '?'})` : r.source === 'cron' ? `cron (${(r.crons || []).join(', ')})` : 'lane feed') : r.role === 'note' ? 'note' : `manager (${agentLabel(r.backend, r.model)})`);
const clip = (s, n, n0 = null) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n)} [... cut${n0 != null ? `: bin/lablog show ${n0}` : ''}]` : t; };

// The thread as chat messages (the core's view of them)
function toMessages(recs) {
    const out = [];
    recs.forEach((r, i) => {
        const id = `thread_${i}_${Date.parse(r.at) || i}`;
        const at = Date.parse(r.at || '');
        const time = Number.isFinite(at) ? { time: { created: at } } : {};   // the chat shows each message's time (12-07)
        if (r.role === 'owner' || r.role === 'event' || r.role === 'note') {
            const text = r.role === 'note' ? `[${r.text}]` : String(r.text || '');
            out.push({ info: { id, role: 'user', ...time, ...(r.role === 'owner' ? { from: 'owner' } : {}) }, parts: [{ id: `${id}:0`, type: 'text', text }] });
            return;
        }
        const parts = [];
        (r.tools || []).forEach((t, k) => {
            const m = /^(.*?)(?::\s(.*?))?\s->\s(.*)$/.exec(String(t)) || [];
            parts.push({ id: `${id}:t${k}`, type: 'tool', tool: m[1] || String(t), state: { status: /^error/.test(m[3] || '') ? 'error' : 'completed', title: m[2] || '', input: {}, error: /^error/.test(m[3] || '') ? m[3] : undefined } });
        });
        if (r.text) parts.push({ id: `${id}:x`, type: 'text', text: String(r.text) });
        out.push({ info: { id, role: 'assistant', ...time, ...(r.backend ? { agent: r.backend === 'claude' && !r.model ? 'claude' : agentLabel(r.backend, r.model) } : {}), ...(r.error ? { error: r.error } : {}) }, parts });
    });
    return out;
}

// What a fresh backend session reads before its first message. The window: the last `turns` records, reaching back far
// enough to hold Kyle's last `ownerTurns` messages (lane events no longer push him out); his messages and the replies in
// full up to a cap, events and requests shortened; every record with its #N for `bin/lablog show N`.
const CLIPS = { owner: 6000, assistant: 3000, request: 1500, event: 500 };
const kindOf = (r) => (r.role === 'event' && (r.source === 'claude' || r.source === 'cron') ? 'request' : r.role);
function seedText({ recs, stateText, threadFile, turns = 12, ownerTurns = 4, maxDigest = 4000, maxWindow = 36000, backend, lablog = 'bin/lablog' }) {
    const conv = recs.filter((r) => r.role !== 'note');
    let start = Math.max(0, conv.length - turns);
    let owners = conv.slice(start).filter((r) => r.role === 'owner').length;
    while (start > 0 && owners < ownerTurns && conv.length - start < 60) { start -= 1; if (conv[start].role === 'owner') owners += 1; }
    const tag = (r) => (r._n ? `#${r._n} ` : '');
    const block = (r) => {
        const k = kindOf(r);
        const lines = [`### ${tag(r)}${who(r)}, ${when(r.at)}${r.injected ? ' (sent into the running turn)' : ''}`, clip(r.text, CLIPS[k] || 1500, r._n || null)];
        if (r.tools && r.tools.length) lines.push(`tools: ${clip(r.tools.join('; '), 600)}`);
        if (r.error) lines.push(`(this turn ended with an error: ${clip(r.error, 300)})`);
        return lines.join('\n');
    };
    // over the cap: the oldest records of the window move to the one-line digest (Kyle's last message always stays)
    let blocks = conv.slice(start).map((r) => ({ r, text: block(r) }));
    const lastOwner = conv.map((r) => r.role).lastIndexOf('owner');
    let size = blocks.reduce((n, b) => n + b.text.length + 2, 0);
    while (blocks.length > 1 && size > maxWindow && start < lastOwner) { size -= blocks[0].text.length + 2; blocks = blocks.slice(1); start += 1; }
    const older = conv.slice(0, start);
    const lines = [
        `[Lab manager thread, automated context] You (${agentLabel(backend)}) are taking over the ONE long-running lab manager thread. Earlier turns were run by the agents named in them. This block is context, not a message from Kyle. Follow AGENTS.md as usual.`,
        `THE LAB LOG: the whole thread (every message of Kyle's, every reply, the lane events) is ${threadFile}; only its tail is below. For anything older or cut, run \`${lablog} <words>\` in your folder (filters: --since 12-07, --who kyle, --backend claude|gemini|local, --item <id or name>); \`${lablog} show N\` prints record #N in full. Never read the file whole.`,
    ];
    if (stateText) lines.push('', '## STATE.md (your running summary: keep it current)', clip(stateText, 6000));
    if (older.length) {
        const dig = [];
        let used = 0;
        let events = 0, evFrom = null, evTo = null;
        const flushEvents = () => { if (events) { dig.unshift(`- (${events} lane-event batch${events > 1 ? 'es' : ''}${evFrom ? ` #${evFrom}${evTo && evTo !== evFrom ? `-#${evTo}` : ''}` : ''})`); used += 40; } events = 0; evFrom = evTo = null; };
        for (let i = older.length - 1; i >= 0; i -= 1) {
            const r = older[i];
            if (kindOf(r) === 'event') { events += 1; evFrom = r._n || evFrom; if (!evTo) evTo = r._n || null; continue; }
            flushEvents();
            const l = `- ${tag(r)}${when(r.at)} ${who(r)}: ${clip(String(r.text || (r.tools || []).join('; ')).replace(/\s+/g, ' '), 200)}`;
            if (used + l.length > maxDigest) { dig.unshift(`- (${i + 1} older records: \`${lablog}\` finds them)`); events = 0; break; }
            dig.unshift(l); used += l.length + 1;
        }
        flushEvents();
        lines.push('', `## Earlier records (one line each, ${older.length}; lane events counted)`, ...dig);
    }
    // Kyle's last message without a full answer (an agent hit its limit or failed mid-turn): the next agent answers it first
    if (lastOwner >= 0) {
        const after = conv.slice(lastOwner + 1).filter((r) => r.role === 'assistant');
        const done = after.some((r) => !r.error && String(r.text || '').trim());
        if (!done) {
            const o = conv[lastOwner];
            const failed = after.filter((r) => r.error).pop();
            lines.push('', `## UNANSWERED: Kyle's last message (${tag(o).trim() || 'below'}, ${when(o.at)}) has no full answer${failed ? ` -- the ${agentLabel(failed.backend, failed.model)} turn ended with: ${clip(failed.error, 200)}` : ''}. Answer it first (with the message below, if he sent a new one), without asking him to repeat it.`);
        }
    }
    if (blocks.length) lines.push('', `## The last ${blocks.length} records in full`, ...blocks.flatMap((b) => ['', b.text]));
    return lines.join('\n');
}

function createLabManager({ config, saveConfig, chats, logsDir, profilesFile = null, pushNotify = null, laneManager = null, now = Date.now, log = () => {} }) {
    const cfg = () => ((config && config()) || {}).labManager || {};
    const dir = () => (cfg().dir ? home(cfg().dir) : null);
    const thread = () => createThread(home(cfg().thread || path.join(logsDir, 'lab-manager', 'thread.jsonl')));
    const inbox = () => {
        const c = cfg();
        if (!c.inbox) return null;
        const t = thread().file;
        return createInbox({ file: home(c.inbox), cursorFile: t.replace(/\.jsonl$/, '') + '.inbox-cursor.json' });
    };
    // Claude agents' requests (files beside the thread unless labManager.requests / .replies say otherwise)
    const requests = () => {
        const t = thread().file;
        return R.createRequests({ file: home(cfg().requests || path.join(path.dirname(t), 'requests.jsonl')),
            cursorFile: `${t.replace(/\.jsonl$/, '')}.requests-cursor.json`, repliesFile: home(cfg().replies || path.join(path.dirname(t), 'replies.jsonl')), now });
    };
    // its crons (bin/labcron; files beside the thread unless labManager.crons says otherwise)
    const crons = () => {
        const d = path.dirname(thread().file);
        return CR.createCrons({ file: home(cfg().crons || path.join(d, 'crons.json')), stateFile: path.join(d, 'crons-state.json'), logFile: path.join(d, 'crons-log.jsonl'), now, tz: cfg().timeZone || null });
    };
    // one wake message: the crons due, the requests (headed by theirs), then the lane events block
    // (requests first: their reply is matched by the header the message STARTS with -- lib/labrequests.js parseHeaders)
    const wakeText = (ib, lines, reqs, rq, catchUpNow, due = [], cr = null) => [reqs.length ? rq.compose(reqs) : null, due.length && cr ? cr.compose(due) : null, lines.length ? ib.compose(lines, { catchUp: catchUpNow }) : null].filter(Boolean).join('\n\n');
    // a thread record: a request event is labelled (source claude, its agents and ids); an answer to one goes to the outbox
    function recordTurn(turn) {
        let rec = { at: new Date(now()).toISOString(), ...turn };
        if (turn.role === 'event') {
            const hs = R.parseHeaders(turn.text);
            const cs = CR.parseHeaders(turn.text);
            if (hs.length) rec = { ...rec, source: 'claude', agent: [...new Set(hs.map((h) => h.agent))].join(', '), agents: hs.map((h) => h.agent), requests: hs.map((h) => h.id), ...(cs.length ? { crons: cs } : {}) };
            else if (cs.length) rec = { ...rec, source: 'cron', crons: cs };
        } else if (turn.role === 'assistant') {
            try {
                const q = R.answeredRequest(R.tailRecords(thread().file));
                if (q) requests().reply(q, turn);
            } catch (err) { log(`request reply: ${err.message}`); }
        }
        thread().append(rec);
    }
    const yolo = () => cfg().yolo !== false;
    const auditFile = () => home(cfg().audit || path.join(path.dirname(thread().file), 'audit.jsonl'));
    const alertsFile = () => home(cfg().alerts || path.join(path.dirname(path.dirname(thread().file)), 'lanewatch.alerts'));
    // the model file a saved launch profile runs (the dashboard's logs/profiles.json), as a name stem: shards and .gguf off
    const profileModel = (name) => {
        if (!name) return null;
        try {
            const doc = JSON.parse(fs.readFileSync(profilesFile || path.join(logsDir, 'profiles.json'), 'utf8'));
            const p = (doc.profiles || doc)[name];
            const m = p && p.config && p.config.modelPath;
            return m ? String(m).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '') : null;
        } catch { return null; }
    };
    let pending = null;          // {end, text}: unread events riding on a message that has not reached the agent yet
    let catchUp = true;          // a backend (re)started: deliver everything unread at once (also after a restart)
    let lastWake = 0;

    function lastEventAt() {
        if (lastWake) return lastWake;
        try {
            const recs = thread().read(80);
            for (let i = recs.length - 1; i >= 0; i--) {
                if (recs[i] && recs[i].role === 'event' && recs[i].at) {
                    const ms = Date.parse(recs[i].at);
                    if (Number.isFinite(ms)) return ms;
                }
            }
        } catch { /* ignore */ }
        return 0;
    }

    async function notify({ title, body = '', urgency = 'normal', tag = 'lmdash-lab', url = '/#chat', requireInteraction = false } = {}) {
        const payload = { title: String(title || 'Lab manager').slice(0, 160), body: String(body || '').slice(0, 1000), urgency, tag, url, requireInteraction };
        let res = { ok: false, sent: 0, failed: 0, removed: 0, total: 0, errors: ['push not configured'] };
        if (typeof pushNotify === 'function') {
            try { res = await pushNotify(payload); }
            catch (err) { res = { ok: false, sent: 0, failed: 1, removed: 0, total: 0, errors: [err.message] }; }
        }
        try {
            fs.mkdirSync(path.dirname(auditFile()), { recursive: true });
            fs.appendFileSync(auditFile(), `${JSON.stringify({ at: new Date(now()).toISOString(), kind: 'push-notify', ...payload, sent: res.sent, failed: res.failed })}\n`);
        } catch { /* ignore */ }
        return res;
    }

    const def = {
        title: 'Lab manager',
        dir,
        // Inherit configured task driver and custom master prompt (defaults); subagent `task` tool is always denied in serve mode.
        // edgeCheck off (2026-12-08): the driver's closing edge-case turn is for coding work, never the Lab manager's own turns
        settings: { docs: false, permissions: 'allow', edgeCheck: false, improveCheck: false },   // 0.4.4c: nor the improvements line
        history: () => toMessages(thread().read()),
        record: (turn) => { recordTurn(turn); if (turn.role === 'owner' && turn.backend === 'opencode' && laneManager && laneManager.touch) laneManager.touch(); },
        prelude: ({ automated, fresh, backend }) => {
            const parts = [];
            if (fresh) {
                let stateText = '';
                try { stateText = fs.readFileSync(path.join(dir(), 'STATE.md'), 'utf8'); } catch { /* none yet */ }
                // the seed shows the turns before this one (this message was not recorded yet)
                parts.push(seedText({ recs: thread().read(), stateText, threadFile: thread().file, turns: Number(cfg().seedTurns) || 12, backend }));
            }
            pending = null;
            if (!automated) {
                const ib = inbox();
                const u = ib ? ib.unseen() : { lines: [] };
                if (u.lines.length) {
                    const text = ib.compose(u.lines, { catchUp: fresh }).replace('[lab event, automated]', '[lab events since the last turn, automated]');
                    parts.push(text);
                    pending = { end: u.end, text };
                }
            }
            return parts.length ? parts.join('\n\n') : null;
        },
        sent: ({ ok }) => {
            if (ok && pending != null) {
                const ib = inbox();
                if (ib) ib.commit(pending.end);
                thread().append({ at: new Date(now()).toISOString(), role: 'event', text: pending.text });
                catchUp = false;
            }
            pending = null;
        },
        onStart: () => { catchUp = true; },
        // what started an automated turn, in words (the chat's status line)
        turnLabel: ({ text }) => (/^\[from Claude, automated\]/.test(text) ? 'a Claude agent\'s request' : /^\[lab cron, automated\]/.test(text) ? 'a cron' : /^\[lab event/.test(text) ? 'a check-in (lane events)' : 'an automated message'),
        // the chat moved to another agent: a local session keeps its card only while the chat is on local
        // (away from local while the lane still waits for its item: the wait is dropped, the lane takes its next item)
        onSwitch: ({ from, to }) => {
            if (!laneManager) return;
            if (to === 'opencode') laneManager.touch();
            else if (from === 'opencode' && laneManager.phase() === 'waiting') laneManager.cancelWait();
        },
        // the chat is on local and no model is up (a switch, or Kyle's message): the lane manager borrows its lane for him
        needModel: async ({ reason } = {}) => {
            if (!laneManager || typeof laneManager.forOwner !== 'function') return { ok: false, reason: 'no lane manager here: launch a model or take a lane over' };
            // a bare switch never preempts a running item (Kyle: take over "when Kyle chats"): his first message does
            const r = await laneManager.forOwner({ takeover: reason !== 'switch' });
            if (r && r.ok && reason !== 'switch' && laneManager.setDoing) laneManager.setDoing('your message');
            return r && r.ok ? { ok: true, note: r.note || 'the local model is starting' } : { ok: false, reason: (r && r.reason) || 'the lane could not be borrowed' };
        },
        backendOptions: (backend) => {
            const rules = promptRules(cfg());
            if (backend === 'opencode') return { permission: yolo() ? { '*': 'allow' } : rules.opencode };
            const addDirs = (Array.isArray(cfg().addDirs) ? cfg().addDirs : ADD_DIRS).map((d) => home(String(d)));
            // Gemini with yolo off (Kyle 12-08 evening: "must ASK, not deny"): its print mode cannot ask, so the prompt list's
            // commands go through the ask shims first on its PATH (sweeps/lab-manager/shims -> bin/askshim: asks in this chat,
            // blocks until Kyle answers). Its file tool has no such path: edits under the prompt list's folders stay agy deny
            // rules (they hold even with --dangerously-skip-permissions, checked 12-08), as are the commands when the shims
            // are missing
            if (backend === 'agy') {
                if (yolo()) return { model: cfg().agyModel || null, permissions: 'bypass', addDirs };
                const shims = path.join(dir() || '', 'shims');
                const ok = (() => { try { return fs.statSync(path.join(shims, 'git')).isFile(); } catch { return false; } })();
                return { model: cfg().agyModel || null, permissions: 'allow', addDirs, ...(ok ? { pathPrepend: [shims], deny: rules.agy.filter((r) => r.startsWith('write_file(')) } : { deny: rules.agy }) };
            }
            return { ask: rules.claude, deny: Array.isArray(cfg().deny) ? cfg().deny : [], model: cfg().claudeModel || null, permissions: yolo() ? 'bypass' : 'allow', addDirs };
        },
        controls: () => {
            const w = wakeOf(cfg());
            const list = [
                { key: 'yolo', type: 'checkbox', label: yoloLabel(cfg()), value: yolo() },
                { key: 'wake', type: 'select', label: 'Wake', value: w.mode, options: WAKES },
                { key: 'wakeMinutes', type: 'select', label: w.mode === 'scheduled' ? 'every' : 'at most every', value: String(w.minutes), options: WAKE_MINUTES },
                { key: 'localModel', type: 'info', label: 'local model', value: cfg().localModel || cfg().launchProfile || 'not chosen (Claude only)' },
            ];
            // the card the local model borrows, in words, live (12-08 evening: "this mode has felt a bit odd/nebulous")
            if (laneManager && laneManager.status) list.push({ key: 'card', type: 'info', label: 'card', value: laneManager.status() });
            if (laneManager) list.push({ key: 'onBusy', type: 'select', label: 'When the card is busy', value: (cfg().laneManager || {}).onBusy === 'wait' ? 'wait' : 'takeover', options: ON_BUSY });
            if (laneManager) {
                const lmCfg = (cfg().laneManager && typeof cfg().laneManager === 'object') ? cfg().laneManager : {};
                const curLane = typeof lmCfg.lane === 'string' && lmCfg.lane.trim() ? lmCfg.lane.trim() : 'off';
                list.push({ key: 'laneBorrow', type: 'select', label: 'Between-runs GPU borrow', value: curLane, options: LANE_OPTIONS });
            }
            return list;
        },
        control: async (key, value) => {
            const c = { ...cfg() };
            const v = String(value);
            if (key === 'yolo') c.yolo = value === true || value === 'true';
            else if (key === 'wake') {
                if (!WAKES.some(([k]) => k === v)) throw new Error(`wake: one of ${WAKES.map(([k]) => k).join(', ')}`);
                c.wake = v;
            } else if (key === 'wakeMinutes') {
                if (!WAKE_MINUTES.some(([k]) => k === v)) throw new Error(`wake minutes: one of ${WAKE_MINUTES.map(([k]) => k).join(', ')}`);
                c.wakeMinutes = Number(v);
            } else if (key === 'onBusy' && laneManager) {
                if (!ON_BUSY.some(([k]) => k === v)) throw new Error(`onBusy: one of ${ON_BUSY.map(([k]) => k).join(', ')}`);
                c.laneManager = { ...(c.laneManager && typeof c.laneManager === 'object' ? c.laneManager : {}), onBusy: v };
            } else if (key === 'laneBorrow' && laneManager) {
                if (!LANE_OPTIONS.some(([k]) => k === v)) throw new Error(`laneBorrow: one of ${LANE_OPTIONS.map(([k]) => k).join(', ')}`);
                c.laneManager = { ...(c.laneManager && typeof c.laneManager === 'object' ? c.laneManager : {}), lane: v };
                if (v === 'off' && typeof laneManager.cancelWait === 'function') laneManager.cancelWait();
            } else throw new Error(`no control ${key}`);
            delete c.checkIn; delete c.minWakeMinutes;
            await saveConfig(c);
        },
        // the loop guard fired (core): audited; a second loop in a turn (stopped) is raised as an alert line too
        loop: (ev) => {
            const line = { at: ev.at, backend: ev.backend, kind: 'loop-guard', action: ev.action, rule: ev.rule, span: ev.span, period: ev.period, repeats: ev.repeats, unit: String(ev.unit || '').slice(0, 200) };
            try { fs.mkdirSync(path.dirname(auditFile()), { recursive: true }); fs.appendFileSync(auditFile(), `${JSON.stringify(line)}\n`); } catch (err) { log(`audit: ${err.message}`); }
            if (ev.action === 'stopped') {
                const d = new Date(ev.at);
                const tz = (new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName') || {}).value || '';
                const stamp = `${d.toLocaleString('sv-SE').replace('T', ' ')}${tz ? ` ${tz}` : ''}`;   // the alerts file's own form
                try { fs.appendFileSync(alertsFile(), `${stamp} LAB-MANAGER LOOP: the lab manager (${ev.backend}) looped again after the automatic nudge (a ${ev.period}-byte block ${ev.repeats}x); its turn is stopped -- Kyle's call\n`); } catch (err) { log(`alert: ${err.message}`); }
                notify({ title: 'Lab manager stopped (loop)', body: `${ev.backend} looped again after nudge (${ev.period}B x${ev.repeats}); turn stopped.`, urgency: 'high', tag: 'lab-loop', requireInteraction: true }).catch(() => {});
            }
        },
        // a bare tick of "Lab manager": its own agent (labManager.backend, default Claude Code)
        defaultBackend: () => cfg().backend || 'claude',
        // its local model's saved launch profile (Kyle 12-04: offered with "take over a lane" when it runs on opencode)
        launchProfile: () => cfg().launchProfile || null,
        // Any local model Kyle launches or attaches for Chat runs the Lab manager (12-06; 12-09 confirmed: he chose the
        // Flash-Next server on purpose -- the dashboard never swaps a model he chose)
        refuse: () => null,
    };

    // what is unread: the lane feed's events and the Claude agents' requests
    function unread() {
        const ib = inbox();
        const ev = ib ? ib.unseen() : { lines: [], end: 0 };
        const rq = requests();
        const rs = rq.unseen();
        const cr = crons();
        let due = [];
        try { due = cr.due(); } catch (err) { log(`crons: ${err.message}`); }
        return { ib, lines: ev.lines, end: ev.end, rq, reqs: rs.requests, reqEnd: rs.end, reqAny: rs.any, cr, due };
    }
    // the cursors move (and the outbox says delivered) only once the message reached the agent
    function delivered(u, how) {
        if (u.ib && u.lines.length) u.ib.commit(u.end);
        if (u.reqAny) { u.rq.commit(u.reqEnd); u.rq.delivered(u.reqs); }
        if (u.due && u.due.length) u.cr.fired(u.due);
        lastWake = now(); catchUp = false;
        log(`${u.lines.length} event(s)${u.reqs.length ? ` + ${u.reqs.length} Claude request(s)` : ''}${u.due && u.due.length ? ` + ${u.due.length} cron(s)` : ''} delivered${how}`);
    }

    /** Deliver all unread inbox events and requests right now (used by laneManager once it has loaded a local model). */
    async function deliverNow() {
        const u = unread();
        if (laneManager && laneManager.setDoing && (u.lines.length || u.reqs.length || u.due.length)) laneManager.setDoing(`a wake-up: ${[u.due.length ? `cron ${u.due.map((c) => c.name).join(', ')}` : '', u.lines.length ? `${u.lines.length} lane event${u.lines.length > 1 ? 's' : ''}` : '', u.reqs.length ? `${u.reqs.length} Claude request${u.reqs.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' + ')}`);
        if (!u.ib && !u.reqAny && !u.due.length) return { delivered: false, reason: 'no inbox' };
        if (!u.lines.length && !u.reqs.length && !u.due.length) {
            if (u.reqAny) u.rq.commit(u.reqEnd);   // malformed request lines only: passed over
            return { delivered: false, reason: 'no events' };
        }
        const r = await chats.deliver(KEY, wakeText(u.ib, u.lines, u.reqs, u.rq, true, u.due, u.cr), { details: u.ib && u.ib.details && u.lines.length ? u.ib.details(u.lines) : null });
        if (r && r.delivered) delivered(u, ' (between-runs borrow)');
        return r || { delivered: false };
    }

    // Every 30 s: unread events into the chat when an agent is live (at the check-in interval; all at once on a start)
    let ticking = false;
    let lastCard = null;
    async function tick() {
        // the chat's card line follows holds made elsewhere too (a take-over from the Lanes list): refreshed when it changes
        try { const st = laneManager && laneManager.status ? laneManager.status() : null; if (st !== lastCard) { lastCard = st; if (chats.refresh) chats.refresh(KEY).catch(() => {}); } } catch { /* ignore */ }
        if (ticking || !dir() || cfg().wake === false) return { delivered: false, reason: 'off' };
        ticking = true;
        try {
            const u = unread();
            const { ib, lines } = u;
            if (!ib && !u.reqAny && !u.due.length) return { delivered: false, reason: 'no inbox' };
            if (!lines.length && !u.reqs.length && !u.due.length) {
                if (u.reqAny) u.rq.commit(u.reqEnd);   // malformed request lines only: passed over
                if (laneManager && laneManager.phase() === 'waiting') await laneManager.advance();
                return { delivered: false, reason: 'no events' };
            }
            // what wakes "between tests": an item ended, an alert, or a Claude agent's request (the rest ride along)
            const trigger = u.reqs.length > 0 || u.due.length > 0 || lines.some((e) => e.kind === 'ended' || e.kind === 'alert');
            const cronDue = u.due.length > 0;   // a cron is an explicit schedule: it wakes whatever the wake mode says
            const w = wakeOf(cfg());
            const live = await chats.live(KEY);
            if (!live.live) {
                catchUp = true;
                // Lane manager mode: when opencode has no running model, borrow the configured lane between items.
                if (laneManager && (!live.backend || live.backend === 'opencode')) {
                    if (laneManager.phase() !== 'idle') {
                        const b = await laneManager.maybeBorrow();
                        return { delivered: false, reason: `lane-borrow:${b.phase || b.reason || 'active'}` };
                    }
                    if (w.mode !== 'off' || cronDue) {
                        const wantBetween = w.mode !== 'between' || trigger;
                        const prev = lastEventAt();
                        const intervalOk = cronDue || !prev || now() - prev >= w.minutes * 60 * 1000;
                        if (wantBetween && intervalOk) {
                            const b = await laneManager.maybeBorrow();
                            return { delivered: false, reason: b.borrowed ? `lane-borrow:${b.phase}` : (b.reason || live.reason || 'not live') };
                        }
                    }
                }
                return { delivered: false, reason: live.reason || 'not live' };
            }
            if (live.busy) return { delivered: false, reason: 'busy' };
            const due = catchUp || live.fresh || cronDue;
            if (!due) {
                if (w.mode === 'off') return { delivered: false, reason: 'wake off' };
                // between tests: an item finished (or an alert); starts and idle ticks ride along with the next one
                if (w.mode === 'between' && !trigger) return { delivered: false, reason: 'no item finished' };
                if (lastWake && now() - lastWake < w.minutes * 60 * 1000) return { delivered: false, reason: 'too soon' };
            }
            const r = await chats.deliver(KEY, wakeText(ib, lines, u.reqs, u.rq, catchUp || live.fresh, u.due, u.cr), { details: ib && ib.details && lines.length ? ib.details(lines) : null });
            if (r && r.delivered) delivered(u, due ? ' (catch-up)' : '');
            return r || { delivered: false };
        } catch (err) {
            return { delivered: false, reason: err.message };
        } finally { ticking = false; }
    }

    // labq's questions for Kyle (POST /api/lab-manager/ask): shown in the chat as Allow / Deny
    const asks = new Map();   // id -> {state, title, at}
    function ask({ title, detail, timeoutMs }) {
        const id = `${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        asks.set(id, { state: 'pending', title, at: now() });
        for (const [k, v] of asks) if (asks.size > 200 && v.state !== 'pending') asks.delete(k);
        chats.ask(KEY, { title, detail, timeoutMs }).then((a) => { asks.get(id).state = a; }, (err) => { Object.assign(asks.get(id), { state: 'error', error: err.message }); });
        notify({ title: 'Lab manager needs approval', body: title, urgency: 'high', tag: `lab-ask-${id}`, requireInteraction: true }).catch(() => {});
        return id;
    }
    const answer = (id) => asks.get(id) || null;

    // every borrow of a card: one record (start, end, minutes, how, what it did) beside the thread
    function logBorrow(rec) {
        try { const f = path.join(path.dirname(thread().file), 'borrows.jsonl'); fs.appendFileSync(f, `${JSON.stringify(rec)}\n`); } catch (err) { log(`borrows: ${err.message}`); }
    }
    // what the manager did since a time, in a line: its replies (and Kyle's messages), the last reply's first line
    function summarize(since) {
        const t0 = Date.parse(since);
        const recs = thread().read(200).filter((r) => Date.parse(r.at) >= t0);
        const replies = recs.filter((r) => r.role === 'assistant');
        const kyle = recs.filter((r) => r.role === 'owner').length;
        if (!replies.length) return kyle ? `${kyle} message${kyle > 1 ? 's' : ''} of yours, no reply` : 'no reply';
        const first = String(replies[replies.length - 1].text || '').split('\n').map((l) => l.replace(/[*#>`_]/g, '').trim()).find((l) => l.length > 3) || '';
        return `${replies.length} repl${replies.length > 1 ? 'ies' : 'y'}${kyle ? ` to ${kyle} message${kyle > 1 ? 's' : ''} of yours` : ''}; last: "${clip(first, 140)}"`;
    }

    // the local model now, for Kyle (the chat's "Load it now"): the take-over path, like his "Chat now" message
    async function startLocal() {
        if (!laneManager || typeof laneManager.forOwner !== 'function') return { ok: false, reason: 'no lane manager on this dashboard' };
        const r = await laneManager.forOwner({ takeover: true });
        return r && r.ok ? { ok: true, note: r.note || 'the local model is starting' } : { ok: false, reason: (r && r.reason) || 'no card could be taken' };
    }

    // the Lanes list's "Return to the tests": the lane manager gives its lane back now
    function returnLane() {
        if (!laneManager || typeof laneManager.returnNow !== 'function') return { ok: false, reason: 'no lane manager on this dashboard' };
        return laneManager.returnNow();
    }

    return { KEY, def, tick, deliverNow, ask, answer, notify, logBorrow, summarize, startLocal, returnLane, wantModel: () => profileModel(cfg().launchProfile), laneState: () => (laneManager ? laneManager.state() : null), enabled: () => !!dir(), yolo };
}

module.exports = { createLabManager, createThread, promptRules, seedText, toMessages, agentLabel, wakeOf, yoloLabel, PROMPT_LIST, WAKES, WAKE_MINUTES, ADD_DIRS };
