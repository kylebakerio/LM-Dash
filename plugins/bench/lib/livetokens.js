'use strict';
// LIVE TOKENS AND TOOL CALLS OF A RUNNING TASK (2026-11-29). Kyle 11-29: "token counts should update live on running problems."
// The official grid's running box (lib/officialgrid.js liveGrid, the lab) and the public site's running batteries
// (lib/lanes.js -> logs/public-api/live.json, running.json) show tokens in / out and tool calls so far, under the same
// definitions as a finished box, so the box does not jump when the run ends.
//
// THE RULE IS THE HARNESS'S (codebench runners/opencode.py StepTracker over the parent's stream, harness/subagent_usage.py over
// the sub-agents'): a tool part (completed or error) is one call; a step-finish part gives tokens_in = input + cache.write and
// tokens_out = output (cache reads and reasoning are not added). The parts are kept by (session, part id), a finished copy
// winning over a running one, so a part in two files counts once.
//
// THE FILES, in the task's log dir (<battery>/<task>/), as the harness leaves them while a leg runs:
//   opencode.jsonl              the parent's stream, a fresh leg's first turn (and every later turn appended after it)
//   verify.opencode.jsonl       a later turn's stream while it runs; a continuation leg's own transcript
//   <turn>.opencode.jsonl       a finished later turn's stream, kept beside the transcript it was appended to (a copy)
//   *.opencode.jsonl.pre-<turn> the transcript copied aside while a turn rewrites it (run.py _resume_turn)
//   subagents/stream.jsonl      every sub-agent's parts, written live (attempt1. / attempt2.subagents for best-of)
// NOT read: previous.*.jsonl (a continuation leg's copy of the leg before it: the grid adds that leg from its own row) and any
// other runner's transcript. Checked 2026-11-29 on every finished opencode leg under results/official-v1-* and floor-*: this
// directory rule reproduces run.tokens_in, tokens_out and tool_calls exactly on 1416 of 1417 (the one miss: an 11-22 leg whose
// first turn's transcript an older harness overwrote). The proxy's request recording (requests.jsonl) was the other candidate:
// summed it matched 116 of 120 legs, but a leg killed while its sub-agents ran counts the parent's last request the harness
// never counts (its step-finish never came), and it gives no tool-call count.
//
// COST: each file is read from where the last read ended (a byte offset per file, its first bytes kept to see a rewrite in
// place), only lines that can carry a tool or step-finish part are parsed, and only the counts are kept. A file nobody asked
// about for IDLE_MS is let go (sweep).
const fs = require('fs');
const path = require('path');

const FINAL = new Set(['completed', 'error']);
const COUNTS = /"type"\s*:\s*"(?:tool|step-finish)"/;          // a line that may carry a counted part; the rest are not parsed
const TRANSCRIPT = /(^|\.)opencode\.jsonl(\.pre-[^/]*)?$/;     // opencode.jsonl, verify.opencode.jsonl, <turn>.opencode.jsonl, *.pre-<turn>
const SUB_STREAMS = ['subagents', 'attempt1.subagents', 'attempt2.subagents'].map((d) => path.join(d, 'stream.jsonl'));
const HEAD_BYTES = 256;                                         // a file's first bytes: a rewrite in place changes them
const IDLE_MS = 15 * 60 * 1000;

const isTranscript = (name) => TRANSCRIPT.test(name) && !name.startsWith('previous.');
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

/** One stream line -> [key, { tool, fin, tin, tout }] for a counted part (a tool part, a step-finish), else null. */
function partOf(line) {
    if (!COUNTS.test(line)) return null;
    let o;
    try { o = JSON.parse(line); } catch { return null; }
    const p = o && typeof o === 'object' && o.part && typeof o.part === 'object' ? o.part : null;
    if (!p || typeof p.id !== 'string') return null;
    const sid = typeof p.sessionID === 'string' ? p.sessionID : typeof o.sessionID === 'string' ? o.sessionID : null;
    if (!sid) return null;
    if (p.type === 'tool') return [`${sid}|${p.id}`, { tool: true, fin: FINAL.has(p.state && p.state.status), tin: 0, tout: 0 }];
    if (p.type === 'step-finish') {
        const tk = p.tokens && typeof p.tokens === 'object' ? p.tokens : {};
        const ca = tk.cache && typeof tk.cache === 'object' ? tk.cache : {};
        return [`${sid}|${p.id}`, { tool: false, fin: true, tin: num(tk.input) + num(ca.write), tout: num(tk.output) }];
    }
    return null;
}
/** A part into a map: a finished copy wins over an earlier unfinished one. */
function take(map, key, rec) { const old = map.get(key); if (!old || !old.fin) map.set(key, rec); }

/** Read what was appended to `file` since the last read -> its cache entry { ino, offset, head, rest, parts, used }, or null
 *  when the file is gone. A file that shrank, changed inode or whose first bytes changed is read again from the start. */
function readFile(file, cache, now) {
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch { cache.delete(file); return null; }
    try {
        const st = fs.fstatSync(fd);
        let c = cache.get(file);
        if (c && (c.ino !== st.ino || st.size < c.offset || (c.head.length && !sameHead(fd, c.head)))) c = null;
        if (!c) c = { ino: st.ino, offset: 0, head: Buffer.alloc(0), rest: Buffer.alloc(0), parts: new Map(), used: now };
        c.used = now;
        if (st.size > c.offset) {
            const buf = Buffer.alloc(st.size - c.offset);
            const n = fs.readSync(fd, buf, 0, buf.length, c.offset);
            const got = buf.subarray(0, n);
            if (c.head.length < HEAD_BYTES) c.head = Buffer.concat([c.head, got.subarray(0, HEAD_BYTES - c.head.length)]);
            c.offset += n;
            const all = c.rest.length ? Buffer.concat([c.rest, got]) : got;
            const cut = all.lastIndexOf(0x0a);
            c.rest = cut < 0 ? Buffer.from(all) : Buffer.from(all.subarray(cut + 1));   // a half-written last line waits for its end
            if (cut >= 0) {
                for (const line of all.subarray(0, cut).toString('utf8').split('\n')) {
                    const hit = line && partOf(line);
                    if (hit) take(c.parts, hit[0], hit[1]);
                }
            }
        }
        cache.set(file, c);
        return c;
    } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
}
function sameHead(fd, head) {
    const b = Buffer.alloc(head.length);
    const n = fs.readSync(fd, b, 0, head.length, 0);
    return n === head.length && b.equals(head);
}

const DEFAULT_CACHE = new Map();
let swept = 0;
/** Let go of files not read for IDLE_MS. */
function sweep(cache = DEFAULT_CACHE, now = Date.now()) {
    for (const [f, c] of cache) if (now - c.used > IDLE_MS) cache.delete(f);
}

/**
 * A running task's counts so far: { tool_calls, tokens_in, tokens_out }, from the opencode transcripts in its log dir
 * (`taskDir`: <battery>/<task>) and its sub-agent stream; null when it has no transcript yet (setup, or another runner).
 */
function taskTotals(taskDir, { cache = DEFAULT_CACHE, now = Date.now() } = {}) {
    if (!taskDir) return null;
    let names = [];
    try { names = fs.readdirSync(taskDir); } catch { return null; }
    const files = names.filter(isTranscript).sort().map((n) => path.join(taskDir, n));
    if (!files.length) return null;
    for (const s of SUB_STREAMS) { const f = path.join(taskDir, s); if (fs.existsSync(f)) files.push(f); }
    const union = new Map();
    for (const f of files) {
        const c = readFile(f, cache, now);
        if (c) for (const [k, rec] of c.parts) take(union, k, rec);
    }
    let tool_calls = 0, tokens_in = 0, tokens_out = 0;
    for (const rec of union.values()) {
        if (rec.tool) { if (rec.fin) tool_calls += 1; } else { tokens_in += rec.tin; tokens_out += rec.tout; }
    }
    if (cache === DEFAULT_CACHE && now - swept > 60000) { swept = now; sweep(cache, now); }
    return { tool_calls, tokens_in, tokens_out };
}

/** The earlier legs' totals (lib/officialgrid.js priorLegs: { legs, tokens_in, tokens_out, tool_calls }, null fields where no leg
 *  recorded one) + the live leg's (taskTotals, or null in setup) -> what the running box shows, or null when nothing is known. */
function combine(prior, live) {
    const p = prior || { legs: 1, tokens_in: null, tokens_out: null, tool_calls: null };
    const add = (k) => (p[k] == null && (!live || live[k] == null) ? null : (Number(p[k]) || 0) + (live ? Number(live[k]) || 0 : 0));
    const out = { legs: Number(p.legs) || 1, tokens_in: add('tokens_in'), tokens_out: add('tokens_out'), tool_calls: add('tool_calls') };
    return out.tokens_in == null && out.tokens_out == null && out.tool_calls == null ? null : out;
}

module.exports = { taskTotals, combine, sweep, partOf, isTranscript, IDLE_MS, DEFAULT_CACHE };
