// Chat's rows (src/chatview.js, 2026-12-07): the web chat's 12-07 pieces in terminal form, every row already wrapped
// to the width so the transcript is windowed by what it draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import stringWidth from 'string-width';
import {
  wrapRow, fitRow, stamp, thinkingRows, liveThinking, toolChip, toolRunRows, agentRows, rawRows, windowRows, prefillRow,
  planRows, questionRows, parseAnswer, queuedRows, switcherRow, convWords, resumeRow, THINKING_MODES, thinkingNote, M,
} from '../src/chatview.js';

const EVENTS = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'test', 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const widest = (rows) => Math.max(0, ...rows.map((r) => stringWidth(r)));

test('rows never run past the width; fitRow cuts with an ellipsis', () => {
  const long = 'word '.repeat(60);
  for (const w of [20, 60, 80]) assert.ok(widest(wrapRow(long, w)) <= w, `width ${w}`);
  assert.equal(fitRow('abcdefghij', 6), 'abcde…');
  assert.equal(fitRow('abc', 6), 'abc');
});

test('an indented line keeps its indent on the rows it wraps onto; the question tool\'s chip says its question', () => {
  const rows = wrapRow('  thinking · 62 chars · I will use a tool. That is the plan and more words to wrap.', 40);
  assert.ok(rows.length > 1);
  for (const r of rows.slice(1)) assert.match(r, /^ {2}\S/);
  assert.ok(widest(rows) <= 40);
  assert.deepEqual(wrapRow('You: not indented at all, so it wraps back to the edge here', 30).slice(1).map((r) => /^\S/.test(r)), [true]);
  assert.equal(toolChip({ tool: 'question', status: 'running', input: { questions: [{ question: 'Which file?' }] } }).text, '? [running] question: Which file?');
});

test('a time on every message: compact, after its text (today: the time alone)', () => {
  const at = new Date(2026, 11, 7, 16, 19).getTime();
  assert.match(stamp(at, at + 60000), /^4:19\s?PM$/);
  assert.match(stamp(at, at + 3 * 86400000), /Dec 7/, 'before today: the day too');
  const rows = rawRows([{ kind: 'user', text: 'what is this?', media: [], at }, { kind: 'assistant', text: 'an answer', reasoning: '', at }], { width: 80, now: at + 60000 });
  assert.match(rows[0], /^You: what is this\?\s+4:19\s?PM$/);
  assert.match(rows[1], /^Model: an answer\s+4:19\s?PM$/);
});

test('thinking folded to one line: a finished block keeps its last two sentences; a live one its newest words', () => {
  const done = thinkingRows('First I look. Then I read the file. Then I decide to answer.', { mode: 'line', width: 120 });
  assert.equal(done.length, 1);
  assert.match(done[0], /thinking · 60 chars · Then I read the file\. Then I decide to answer\.$/);
  const live = thinkingRows(`${'x '.repeat(200)}the newest words`, { mode: 'line', width: 60, live: true });
  assert.equal(live.length, 1);
  assert.ok(stringWidth(live[0]) <= 60);
  assert.match(live[0], /the newest words$/);
  assert.equal(thinkingRows('abc', { mode: 'hidden' }).length, 0);
  const tail = thinkingRows(Array.from({ length: 30 }, (_, i) => `step ${i + 1}`).join('\n'), { mode: 'tail', width: 80 });
  assert.match(tail[1], /…22 more lines…/);
  assert.match(tail.at(-1), /step 30$/);
  assert.deepEqual(THINKING_MODES, ['line', 'tail', 'full', 'hidden']);
  assert.equal(new Set(THINKING_MODES.map(thinkingNote)).size, 4);
});

test('thinking that streams faster than anyone reads shows whole sentences, one at a time, a few seconds each', () => {
  const store = new Map();
  let text = '';
  let t = 1000;
  let r;
  for (let i = 0; i < 20; i += 1) { text += 'This is a whole sentence number ' + i + '. '; t += 100; r = liveThinking(store, 'b1', text, t, { rand: () => 0.99 }); }
  assert.equal(r.mode, 'flash');
  assert.match(r.text, /^This is a whole sentence number \d+\.$/);
  const first = r.text;
  const again = liveThinking(store, 'b1', text + 'More. ', t + 500, { rand: () => 0.99 });
  assert.equal(again.text, first, 'the same sentence until its time is up');
  let later;
  for (let i = 0; i < 30; i += 1) { text += 'And another sentence ' + i + '. '; later = liveThinking(store, 'b1', text, t + 500 + i * 100, { rand: () => 0.0 }); }
  assert.equal(later.mode, 'flash', 'still streaming fast');
  assert.notEqual(later.text, first, 'a few seconds on: another sentence');
  const row = thinkingRows(text, { mode: 'line', width: 100, live: true, flash: later });
  assert.match(row[0], /skimming \(\d[\d,]* chars\/s\): /);
  const slow = liveThinking(new Map(), 'b2', 'slow.', 1000);
  assert.equal(slow.mode, 'tail');
});

test('tool calls as chips, the state in words; a long finished run keeps its last 5', () => {
  const now = Date.now();
  const c = toolChip({ tool: 'bash', status: 'running', input: { command: 'pytest -q' }, time: { start: now - 4000 } }, { now });
  assert.equal(c.text, '$ [running · 4s] bash: pytest -q');
  assert.equal(toolChip({ tool: 'edit', status: 'completed', input: { filePath: 'a.js' } }).text, '✎ [done] edit: a.js');
  assert.equal(toolChip({ tool: 'bash', status: 'error', input: { command: 'false' }, error: 'exit 1' }).text, '$ [failed] bash: false');
  assert.equal(toolChip({ tool: 'bash', status: 'running', input: { command: 'rm x' } }, { waiting: true }).text, '$ [waiting for your approval] bash: rm x');
  const run = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, tool: 'read', status: 'completed', input: { filePath: `f${i}.js` } }));
  const rows = toolRunRows(run, { width: 80 });
  assert.match(rows[0], /^ {2}\+5 earlier steps {2}< \[done\] read: f5\.js/);
  assert.ok(widest(rows) <= 80);
  assert.ok(rows.join(' ').includes('f9.js'));
  assert.ok(!rows.join(' ').includes('f4.js'));
  const narrow = toolRunRows(run.slice(0, 3), { width: 30 });
  assert.ok(widest(narrow) <= 30, 'a chip is never wider than the row');
});

test('an agent chat\'s state: You, the tool chips, the agent\'s answer under its name, thinking on one line', () => {
  let st = M.initial(SID, { sent: ['please run ls'] });
  for (const e of EVENTS) st = M.reduce(st, e);
  const rows = agentRows(st, { width: 80, backend: 'opencode' });
  const text = rows.join('\n');
  assert.match(text, /You: please run ls/);
  assert.match(text, /thinking · \d+ chars · I should list files\./);
  assert.match(text, /\$ \[done\] bash: ls/);
  assert.match(text, /opencode: Done\. Here is my answer from the stub\./);
  assert.ok(widest(rows) <= 80);
  const claude = agentRows(st, { width: 80, backend: 'claude' }).join('\n');
  assert.match(claude, /Claude Code: Done\./);
});

test('agent chat entries: the driver\'s follow-ups are labelled, the dashboard\'s own bracketed lines are not; compaction in words', () => {
  const st = { ...M.initial('s', { sent: ['go'] }), messages: [
    { info: { id: 'u1', role: 'user' }, parts: [{ id: 'p1', type: 'text', text: 'go' }] },
    { info: { id: 'u2', role: 'user' }, parts: [{ id: 'p2', type: 'text', text: 'continue with task 2' }] },
    { info: { id: 'u3', role: 'user' }, parts: [{ id: 'p3', type: 'text', text: '[stopped by you]' }] },
    { info: { id: 'u4', role: 'user', time: { created: 1 } }, parts: [{ id: 'p4', type: 'compaction', auto: true }] },
    { info: { id: 'a4', role: 'assistant', mode: 'compaction', finish: 'stop' }, parts: [{ id: 'p5', type: 'text', text: 'summary' }] },
  ] };
  const text = agentRows(st, { width: 80 }).join('\n');
  assert.match(text, /Driver: continue with task 2/);
  assert.match(text, /^\[stopped by you\]$/m);
  assert.doesNotMatch(text, /Driver: \[stopped/);
  assert.match(text, /⇣ compacted context · 7 chars/);
});

test('the raw chat: the reply streaming now is the last entry (its thinking live, then its text)', () => {
  const rows = rawRows([{ kind: 'user', text: 'q', media: [] }], { width: 80, liveEntry: { reasoning: 'pondering deeply', text: '' } });
  assert.match(rows.join('\n'), /thinking · 16 chars · pondering deeply/);
  const rows2 = rawRows([{ kind: 'user', text: 'q', media: [] }], { width: 80, liveEntry: { reasoning: 'x', text: 'the answer is 42' } });
  assert.match(rows2.at(-1), /^Model: the answer is 42$/);
  const withStats = rawRows([{ kind: 'assistant', text: 'a', reasoning: '', stats: { wall: 1.2, pin: 100, pout: 50, ptps: 900, tps: 30, calls: 1 } }], { width: 120 });
  assert.match(withStats.join('\n'), /⏱ 1\.2s · 100 in · 50 out · 900\.0 t\/s prefill · 30\.0 t\/s gen · ctx 150/);
});

test('windowRows: the newest rows, and how many earlier ones are cut', () => {
  const rows = Array.from({ length: 30 }, (_, i) => `r${i}`);
  const w = windowRows(rows, 10);
  assert.equal(w.length, 10);
  assert.match(w[0], /… 21 earlier lines/);
  assert.equal(w.at(-1), 'r29');
  assert.deepEqual(windowRows(['a', 'b'], 10), ['a', 'b']);
});

test('the prompt being read: a bar and its words; gone when read or stale', () => {
  const now = Date.now();
  const r = prefillRow({ progress: 0.52, nTokens: 9000, tps: 950, at: now, eta: 10 }, 100, now);
  assert.match(r, /▕█████░░░░░▏ reading the prompt · 52% · 9,000 new tokens · 950 t\/s · ~10s left/);
  assert.equal(prefillRow({ progress: 1, at: now }, 80, now), null);
  assert.equal(prefillRow({ progress: 0.2, at: now - 20000 }, 80, now), null);
  assert.equal(prefillRow(null), null);
  assert.ok(stringWidth(prefillRow({ progress: 0.5, nTokens: 123456, tps: 950, at: now }, 50, now)) <= 50);
});

test('the plan panel: folded one row (counts and the step under way), open both lists', () => {
  const tasks = [{ title: 'read', status: 'done' }, { title: 'fix', status: 'open' }, { title: 'test', status: 'todo' }];
  const todos = [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }];
  const f = planRows({ tasks, todos }, { width: 100 });
  assert.equal(f.length, 1);
  assert.match(f[0], /▸ plan · tasks 1\/3 · todo 1\/2 · now: b {2}\(\^p opens\)/);
  const o = planRows({ tasks, todos }, { open: true, width: 100 });
  assert.match(o.join('\n'), /task driver\n {3}✓ read\n {3}• fix\n {3}– test\n {2}todo\n {3}✓ a\n {3}• b/);
  assert.equal(planRows({}, {}).length, 0);
  const capped = planRows({ todos: Array.from({ length: 20 }, (_, i) => ({ content: `t${i}`, status: 'pending' })) }, { open: true, maxRows: 6 });
  assert.equal(capped.length, 6);
  assert.match(capped.at(-1), /… 17 more/);
});

test('the agent\'s question: its options numbered, when it goes on by itself, what to type; answers parsed', () => {
  const q = { id: 'que_1', expiresAt: new Date(2026, 11, 7, 16, 49).getTime(), questions: [{ header: 'Pilot lane', question: 'Which lane?', options: [{ label: 'laptop-3060', description: '12 GB, idle' }, { label: 'local-rocm1' }] }] };
  const rows = questionRows(q, { width: 100, now: new Date(2026, 11, 7, 16, 20).getTime() }).join('\n');
  assert.match(rows, /\? The agent asks · it goes on without an answer at 4:49\s?PM/);
  assert.match(rows, /Pilot lane: Which lane\?/);
  assert.match(rows, /1\) laptop-3060 — 12 GB, idle/);
  assert.match(rows, /2\) local-rocm1/);
  assert.match(rows, /a number \(1-2\), or type your own answer, then Enter · \/dismiss rejects it/);
  const x = q.questions[0];
  assert.deepEqual(parseAnswer(x, '2'), { answer: ['local-rocm1'] });
  assert.deepEqual(parseAnswer(x, 'the laptop one'), { answer: ['the laptop one'] });
  assert.match(parseAnswer(x, '3').error, /1-2/);
  assert.match(parseAnswer(x, '1,2').error, /one pick/);
  assert.deepEqual(parseAnswer({ ...x, multiple: true }, '1, 2'), { answer: ['laptop-3060', 'local-rocm1'] });
  assert.match(parseAnswer({ ...x, custom: false }, 'words').error, /pick 1-2/);
});

test('queued messages: numbered, with how to change them', () => {
  const rows = queuedRows([{ id: 'aaaaaaaaaaaa', text: 'also check the docs' }, { id: 'bbbbbbbbbbbb', text: 'and the tests' }], { width: 120, busy: true });
  assert.match(rows[0], /queued 1 -- delivered when the current turn ends: also check the docs/);
  assert.match(rows[1], /queued 2/);
  assert.match(rows[2], /\/edit n changes it · \/del n takes it out · \/now stops the turn so it goes in now/);
  assert.match(queuedRows([{ id: 'aaaaaaaaaaaa', text: 'x' }], { editing: 'aaaaaaaaaaaa' })[0], /queued 1 \(editing\)/);
  assert.deepEqual(queuedRows([]), []);
});

test('the switcher: one row, the conversation on screen marked, each state in words', () => {
  const row = switcherRow([{ title: 'chat', on: true }, { title: 'Lab manager', words: 'working' }, { title: 'agent · proj', words: '2 new' }], 100);
  assert.match(row, /^ 1 chat {2}2 Lab manager · working {2}3 agent · proj · 2 new {2}Tab ⇄$/);
  assert.equal(switcherRow([{ title: 'chat', on: true }]), null, 'one conversation: no switcher');
  assert.equal(convWords({ state: { questions: [{}] } }), 'waiting for you');
  assert.equal(convWords({ state: { busy: true } }), 'working');
  assert.equal(convWords({ unread: 2 }), '2 new');
  assert.equal(convWords({}), '');
});

test('the dashboard brought the model back after a restart, or says why not', () => {
  assert.match(resumeRow({ state: 'starting', model: '/m/Qwen4.gguf', cards: 'RX 7900 XTX #2' }).join(''), /The dashboard restarted: starting Qwen4\.gguf again on RX 7900 XTX #2…/);
  assert.match(resumeRow({ state: 'failed', model: '/m/a.gguf', error: 'out of memory', canRelaunch: true }, 200).join(''), /could not be started again: out of memory · \/relaunch starts it again/);
  assert.equal(resumeRow({ state: 'done' }), null);
  assert.equal(resumeRow(null), null);
});
