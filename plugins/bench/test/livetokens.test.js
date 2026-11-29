'use strict';
// LIVE TOKENS ON A RUNNING PROBLEM (2026-11-29). Kyle 11-29: "token counts should update live on running problems."
// lib/livetokens.js reads a running task's opencode transcripts the way the harness counts a finished one (runners/opencode.py
// StepTracker over the parent stream + harness/subagent_usage.py over the sub-agent stream): a tool part (completed or error) is
// one call, a step-finish part gives tokens_in = input + cache.write and tokens_out = output. The files are read by byte offset
// and parts are kept by (session, part id), so the copies the harness makes between turns count once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LT = require('../lib/livetokens');

const S = 'ses_parent', C = 'ses_child';
const ln = (o) => `${JSON.stringify(o)}\n`;
const tool = (sid, id, status = 'completed', type = 'tool_use') => ln({ type, sessionID: sid, part: { id, sessionID: sid, type: 'tool', tool: 'bash', state: { status, output: 'x'.repeat(50) } } });
const step = (sid, id, input, output, write = 0, read = 0) => ln({ type: 'step_finish', sessionID: sid, part: { id, sessionID: sid, type: 'step-finish', tokens: { input, output, reasoning: 0, cache: { write, read } } } });
const text = (sid, id, t) => ln({ type: 'text', sessionID: sid, part: { id, sessionID: sid, type: 'text', text: t } });

function taskDir() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'livetokens-'));
    fs.mkdirSync(path.join(d, 'subagents'));
    return d;
}

test('live tokens: the harness rule over the parent transcript and the sub-agent stream; copies and other runners\' files never count', () => {
    const d = taskDir();
    try {
        assert.equal(LT.taskTotals(d, { cache: new Map() }), null, 'no transcript yet (setup): nothing to show');
        fs.writeFileSync(path.join(d, 'opencode.jsonl'), text(S, 'p1', 'a "type":"tool" in prose is not a tool') + tool(S, 'p2') + tool(S, 'p3', 'error') + step(S, 'p4', 8027, 82)
            + step(S, 'p5', 406, 364, 0, 8109) + 'not json at all\n');
        // the sub-agents' stream: a call shown running, then completed, counts once; one still running counts nothing yet
        fs.writeFileSync(path.join(d, 'subagents', 'stream.jsonl'), ln({ type: 'subagent_start', sessionID: C, part: { type: 'subagent-start', id: `start-${C}`, sessionID: C } })
            + tool(C, 'c1', 'running', 'tool') + tool(C, 'c1', 'completed', 'tool') + tool(C, 'c2', 'running', 'tool') + step(C, 'c3', 4247, 131, 100, 0));
        // a continuation leg's copy of the leg before it, another runner's transcript, a stray file: none of them count
        fs.writeFileSync(path.join(d, 'previous.opencode.jsonl'), tool(S, 'old1') + step(S, 'old2', 999999, 99999));
        fs.writeFileSync(path.join(d, 'opencode2.jsonl'), tool(S, 'o2') + step(S, 'o3', 5, 5));
        fs.writeFileSync(path.join(d, 'prompt.md'), 'x');
        const want = { tool_calls: 3, tokens_in: 8027 + 406 + 4247 + 100, tokens_out: 82 + 364 + 131 };
        assert.deepEqual(LT.taskTotals(d, { cache: new Map() }), want);
        // a later turn of a fresh leg writes verify.opencode.jsonl; the harness copies the transcript aside first (.pre-<turn>),
        // and after the turn renames the turn's file to <turn>.opencode.jsonl and appends it to the transcript: each part once
        const cache = new Map();
        fs.copyFileSync(path.join(d, 'opencode.jsonl'), path.join(d, 'opencode.jsonl.pre-resend'));
        fs.writeFileSync(path.join(d, 'verify.opencode.jsonl'), tool(S, 'v1') + step(S, 'v2', 50, 5));
        const turn = { tool_calls: 4, tokens_in: want.tokens_in + 50, tokens_out: want.tokens_out + 5 };
        assert.deepEqual(LT.taskTotals(d, { cache }), turn, 'during the turn');
        fs.renameSync(path.join(d, 'verify.opencode.jsonl'), path.join(d, 'resend.opencode.jsonl'));
        fs.appendFileSync(path.join(d, 'opencode.jsonl'), ln({ type: 'resend', prompt_chars: 10 }) + fs.readFileSync(path.join(d, 'resend.opencode.jsonl'), 'utf8'));
        fs.rmSync(path.join(d, 'opencode.jsonl.pre-resend'));
        assert.deepEqual(LT.taskTotals(d, { cache }), turn, 'after it');
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('live tokens: read by byte offset -- a half-written line waits; a file rewritten in place (a continuation leg\'s later turn) is read again', () => {
    const d = taskDir();
    const cache = new Map();
    try {
        const f = path.join(d, 'verify.opencode.jsonl');   // a continuation leg's transcript
        const full = step(S, 'a1', 100, 10);
        fs.writeFileSync(f, tool(S, 'a0') + full.slice(0, 20));
        assert.deepEqual(LT.taskTotals(d, { cache }), { tool_calls: 1, tokens_in: 0, tokens_out: 0 });
        fs.appendFileSync(f, full.slice(20) + step(S, 'a2', 7, 3));
        assert.deepEqual(LT.taskTotals(d, { cache }), { tool_calls: 1, tokens_in: 107, tokens_out: 13 }, 'the line completed, counted once');
        const hit = cache.get(f);
        assert.ok(hit && hit.offset === fs.statSync(f).size, 'the next read starts where this one ended');
        // the harness copies it aside (.pre-<turn>) and the runner truncates it ("w") for the new turn: same inode, new content
        // that has already grown past the old offset by the next read
        fs.copyFileSync(f, `${f}.pre-resend`);
        fs.writeFileSync(f, tool(S, 'b0') + tool(S, 'b1') + step(S, 'b2', 1000, 100) + text(S, 'b3', 'y'.repeat(400)));
        assert.deepEqual(LT.taskTotals(d, { cache }), { tool_calls: 3, tokens_in: 1107, tokens_out: 113 });
        // multi-byte text split across two reads
        fs.appendFileSync(f, text(S, 'b4', 'é'.repeat(10)).slice(0, 30));
        LT.taskTotals(d, { cache });
        fs.appendFileSync(f, text(S, 'b4', 'é'.repeat(10)).slice(30) + step(S, 'b5', 1, 1));
        assert.deepEqual(LT.taskTotals(d, { cache }), { tool_calls: 3, tokens_in: 1108, tokens_out: 114 });
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('live tokens: a running leg\'s box = the earlier legs (as the grid sums a finished chain) + the live leg', () => {
    assert.deepEqual(LT.combine({ legs: 3, tokens_in: 1000, tokens_out: 100, tool_calls: 10 }, { tokens_in: 5, tokens_out: 1, tool_calls: 2 }),
        { legs: 3, tokens_in: 1005, tokens_out: 101, tool_calls: 12 });
    assert.deepEqual(LT.combine({ legs: 1, tokens_in: null, tokens_out: null, tool_calls: null }, { tokens_in: 5, tokens_out: 1, tool_calls: 0 }),
        { legs: 1, tokens_in: 5, tokens_out: 1, tool_calls: 0 });
    assert.deepEqual(LT.combine({ legs: 2, tokens_in: 9, tokens_out: 8, tool_calls: null }, null), { legs: 2, tokens_in: 9, tokens_out: 8, tool_calls: null }, 'the live leg still in setup');
    assert.equal(LT.combine(null, null), null);
    assert.equal(LT.combine({ legs: 1, tokens_in: null, tokens_out: null, tool_calls: null }, null), null, 'nothing known yet');
});

test('live tokens: the cache lets go of files nobody asked about for a while', () => {
    const d = taskDir();
    const cache = new Map();
    try {
        fs.writeFileSync(path.join(d, 'opencode.jsonl'), tool(S, 'x'));
        LT.taskTotals(d, { cache, now: 1000 });
        assert.equal(cache.size, 1);
        LT.sweep(cache, 1000 + LT.IDLE_MS + 1);
        assert.equal(cache.size, 0);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
