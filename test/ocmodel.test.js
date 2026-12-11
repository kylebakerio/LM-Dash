'use strict';
// The opencode chat's state (ui/occhat/model.js, 2026-12-01): one reducer over opencode serve's event stream, shared by
// dash-cli's chat runner, the dashboard's session manager (a snapshot for a reloaded page) and the browser. The fixture is
// a real opencode 1.18.34 stream (a bash call asked for permission, approved, then an answer), paths scrubbed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const M = require('../ui/occhat/model.js');

const EVENTS = fs.readFileSync(path.join(__dirname, 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;

function run(events, sid = SID, sent = ['please run ls']) {
    let st = M.initial(sid, { sent });
    for (const e of events) st = M.reduce(st, e);
    return st;
}

test('the recorded stream: user line, thinking, a bash call that completed, the answer; idle at the end', () => {
    const st = run(EVENTS);
    assert.strictEqual(st.busy, false);
    const v = M.view(st);
    assert.deepStrictEqual(v.map((e) => e.kind), ['user', 'reasoning', 'tool', 'text']);
    assert.strictEqual(v[0].text, 'please run ls');
    assert.strictEqual(v[0].from, 'you');
    assert.strictEqual(v[1].text, 'I should list files.');
    assert.strictEqual(v[2].tool, 'bash');
    assert.strictEqual(v[2].status, 'completed');
    assert.strictEqual(v[2].title, 'ls');
    assert.strictEqual(v[2].output, 'a.txt\n');
    assert.match(M.toolLine(v[2]), /bash.*ls/);
    assert.strictEqual(v[3].text, 'Done. Here is my answer from the stub.');
    assert.deepStrictEqual(st.permissions, [], 'asked, then replied');
    assert.strictEqual(st.tokens.input, 100);
});

test('mid-stream: busy, the pending permission, and a text part built from its deltas alone', () => {
    const upto = (pred) => EVENTS.slice(0, EVENTS.findIndex(pred) + 1);
    const asked = run(upto((e) => e.type === 'permission.asked'));
    assert.strictEqual(asked.busy, true);
    assert.strictEqual(asked.permissions.length, 1);
    assert.strictEqual(asked.permissions[0].permission, 'bash');
    assert.match(M.permissionLine(asked.permissions[0]), /bash.*ls/);
    const partial = run(upto((e) => e.type === 'message.part.delta' && e.properties.delta === ' my'));
    const last = M.view(partial).pop();
    assert.strictEqual(last.kind, 'text');
    assert.strictEqual(last.text, 'Done. Here is my');
});

test('events of another session are ignored; a message nobody here sent shows as a follow-up (the task driver\'s)', () => {
    const other = EVENTS.map((e) => JSON.parse(JSON.stringify(e).split(SID).join('ses_other')));
    assert.deepStrictEqual(M.view(run(other)), []);
    const st = run(EVENTS, SID, []);
    assert.strictEqual(M.view(st)[0].from, 'followup');
});

test('todo, diff, error and compaction events land on the state', () => {
    let st = M.initial(SID);
    st = M.reduce(st, { type: 'todo.updated', properties: { sessionID: SID, todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } });
    st = M.reduce(st, { type: 'session.diff', properties: { sessionID: SID, diff: [{ file: 'x.js', additions: 3, deletions: 1 }] } });
    st = M.reduce(st, { type: 'session.error', properties: { sessionID: SID, error: { name: 'APIError', data: { message: 'model server unreachable' } } } });
    st = M.reduce(st, { type: 'session.compacted', properties: { sessionID: SID } });
    assert.strictEqual(st.todos.length, 2);
    assert.strictEqual(st.diff[0].file, 'x.js');
    assert.match(st.error, /unreachable/);
    assert.strictEqual(st.compactions, 1);
});

test('fromMessages rebuilds the same view from GET /session/:id/message (a reloaded page)', () => {
    const live = run(EVENTS);
    const msgs = live.messages.map((m) => ({ info: m.info, parts: m.parts }));
    const rebuilt = M.fromMessages(SID, msgs, { sent: ['please run ls'] });
    assert.deepStrictEqual(M.view(rebuilt), M.view(live));
});

test('the state is plain JSON (it travels as the snapshot of a reloaded page)', () => {
    const st = run(EVENTS);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st)), st);
});

test('parseSSE splits frames and keeps the partial tail', () => {
    const r = M.parseSSE('data: {"a":1}\n\ndata: {"b"', []);
    assert.deepStrictEqual(r.events, [{ a: 1 }]);
    assert.strictEqual(r.rest, 'data: {"b"');
    const r2 = M.parseSSE(r.rest + ':2}\n\n: ping\n\n', []);
    assert.deepStrictEqual(r2.events, [{ b: 2 }]);
});

test('compaction is visible immediately during prefill, streams reasoning+summary into one entry, and settles when finished', () => {
    const t0 = 1796611824827;
    let st = M.initial(SID, { sent: ['status?'] });
    st = M.reduce(st, { type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
    // 1. Trigger user compaction message arrives -> visible immediately while prefilling
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'mc_u', sessionID: SID, role: 'user', time: { created: t0 } } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'pc_0', sessionID: SID, messageID: 'mc_u', type: 'compaction', auto: true } } });
    let v = M.view(st);
    assert.strictEqual(v.length, 1);
    assert.strictEqual(v[0].kind, 'compaction');
    assert.strictEqual(v[0].id, 'pc_0');
    assert.strictEqual(v[0].status, 'running');
    assert.strictEqual(M.busyLine(st, t0 + 18000), 'working · compacting 18s');

    // 2. Paired assistant compaction message starts (still 0 parts during prefill) -> keeps the same entry id
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'mc_a', sessionID: SID, role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction', time: { created: t0 + 30 } } } });
    v = M.view(st);
    assert.strictEqual(v.length, 1);
    assert.strictEqual(v[0].id, 'pc_0');
    assert.strictEqual(v[0].status, 'running');

    // 3. Compaction reasoning and summary text stream in
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'pc_r', sessionID: SID, messageID: 'mc_a', type: 'reasoning', text: 'Summarizing...' } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'pc_t', sessionID: SID, messageID: 'mc_a', type: 'text', text: '## Objective\n- Report results' } } });
    v = M.view(st);
    assert.strictEqual(v.length, 1);
    assert.strictEqual(v[0].status, 'running');
    assert.strictEqual(v[0].reasoning, 'Summarizing...');
    assert.strictEqual(v[0].text, '## Objective\n- Report results');

    // 4. Compaction finishes
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'mc_a', sessionID: SID, role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction', finish: 'stop' } } });
    v = M.view(st);
    assert.strictEqual(v[0].status, 'completed');
});

// 12-10 (Kyle: "I still don't see the todolist"): a reopened chat's history carries its last todowrite call, so the plan
// panel has the list again -- before any new todo.updated event -- after a page reload or a dashboard restart.
test('fromMessages restores the todo list from the newest todowrite call', () => {
    const todos = [
        { content: 'read the code', status: 'completed', priority: 'high' },
        { content: 'fix the bug', status: 'in_progress', priority: 'high' },
        { content: 'run the tests', status: 'pending', priority: 'medium' },
    ];
    const list = [
        { info: { id: 'u1', role: 'user', time: { created: 1000 } }, parts: [{ id: 'u1:0', type: 'text', text: 'go' }] },
        { info: { id: 'a1', role: 'assistant', time: { created: 2000 } }, parts: [
            { id: 't1', type: 'tool', tool: 'todowrite', state: { status: 'completed', input: { todos: todos.slice(0, 2) }, output: 'ok' } },
            { id: 't2', type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' } } },
            { id: 't3', type: 'tool', tool: 'todowrite', state: { status: 'completed', input: { todos }, output: 'ok' } },
        ] },
    ];
    const st = M.fromMessages(SID, list, { sent: ['go'] });
    assert.deepStrictEqual(st.todos, todos, 'the newest todowrite is the list opencode holds');
    // an older call only: still restored; no todowrite at all: empty, as before
    const older = M.fromMessages(SID, [{ info: { id: 'a0', role: 'assistant' }, parts: [{ id: 't0', type: 'tool', tool: 'todowrite', state: { status: 'completed', input: { todos: todos.slice(0, 1) } } }] }]);
    assert.deepStrictEqual(older.todos, todos.slice(0, 1));
    assert.deepStrictEqual(M.fromMessages(SID, list.filter((m) => m.info.id !== 'a1')).todos, []);
});
