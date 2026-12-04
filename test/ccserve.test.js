'use strict';
// Claude Code as an agent-chat backend (lib/ccserve.js, 2026-12-04): `claude -p --output-format stream-json` per message,
// its lines mapped onto the opencode-shaped events the chat page already reduces (ui/occhat/model.js). A fake `claude`
// script here: the real CLI (and any sign-in or token) is never touched by a test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CcServe } = require('../lib/ccserve.js');
const M = require('../ui/occhat/model.js');

// A fake `claude`: records argv / env / stdin, then prints a synthetic stream (the shapes of a recorded 2.1.x stream).
const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const rec = process.env.FAKE_REC;
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
    const argv = process.argv.slice(2);
    fs.appendFileSync(rec, JSON.stringify({ argv, env: { token: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, api: process.env.ANTHROPIC_API_KEY || null, home: process.env.HOME || null }, input, cwd: process.cwd() }) + '\\n');
    const sid = argv[argv.indexOf(argv.includes('--resume') ? '--resume' : '--session-id') + 1];
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-test' });
    if (input.includes('hang')) { setInterval(() => {}, 1000); process.on('SIGINT', () => process.exit(130)); return; }
    out({ type: 'assistant', message: { id: 'msg_A', role: 'assistant', content: [{ type: 'thinking', thinking: 'let me look' }] }, session_id: sid });
    out({ type: 'assistant', message: { id: 'msg_A', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] }, session_id: sid });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt\\nb.txt' }] }, session_id: sid });
    out({ type: 'assistant', message: { id: 'msg_B', role: 'assistant', content: [{ type: 'text', text: 'Two files.' }] }, session_id: sid });
    if (input.includes('fail')) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: sid }); process.exit(1); }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Two files.', session_id: sid, usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 20 } });
});
`;

function setup({ token = true } = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccserve-'));
    const bin = path.join(home, 'claude');
    fs.writeFileSync(bin, FAKE, { mode: 0o755 });
    const tokenFile = path.join(home, 'token');
    if (token) fs.writeFileSync(tokenFile, 'tok-123\n', { mode: 0o600 });
    const rec = path.join(home, 'rec.jsonl');
    const dir = path.join(home, 'proj'); fs.mkdirSync(dir);
    const store = path.join(home, 'store');
    const mk = () => new CcServe({ bin, cwd: dir, tokenFile, store, env: { PATH: process.env.PATH, HOME: home, FAKE_REC: rec, ANTHROPIC_API_KEY: 'leak' }, deny: ['Bash(git push:*)', 'Bash(pkill:*)'] });
    return { home, bin, tokenFile, rec, dir, store, mk, calls: () => fs.readFileSync(rec, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

function collect(serve, dir, sid) {
    let st = M.initial(sid);
    const seen = [];
    serve.subscribe(dir, (e) => { seen.push(e); st = M.reduce(st, e); });
    return { state: () => st, seen };
}
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); } };

test('no token file: start() refuses and says what to run (never falls back to the sign-in)', async () => {
    const { mk, tokenFile } = setup({ token: false });
    await assert.rejects(() => mk().start(), (e) => e.message.includes(tokenFile) && /claude setup-token/.test(e.message));
});

test('a turn: --session-id first, --resume after; the prompt on stdin; its own token, not the env\'s API key; deny rules passed', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const ses = await s.createSession(dir);
    assert.match(ses.id, /^[0-9a-f-]{36}$/);
    const c = collect(s, dir, ses.id);
    await s.prompt(ses.id, dir, 'list the files', { variant: 'high' });
    await until(() => c.state().status === 'idle' && c.state().messages.length >= 2);
    await s.prompt(ses.id, dir, 'again');
    await until(() => calls().length === 2 && c.state().status === 'idle');
    const [a, b] = calls();
    assert.ok(a.argv.includes('--session-id') && !a.argv.includes('--resume'), 'first turn names the new session');
    assert.ok(b.argv.includes('--resume') && b.argv[b.argv.indexOf('--resume') + 1] === ses.id, 'then resumes it');
    assert.ok(a.argv.includes('-p') && a.argv.includes('stream-json'));
    assert.strictEqual(a.argv[a.argv.indexOf('--effort') + 1], 'high', 'the composer\'s thinking level -> --effort');
    assert.ok(!b.argv.includes('--effort'), 'no level: the CLI default');
    const deny = a.argv.indexOf('--disallowedTools');
    assert.ok(deny > 0 && a.argv.slice(deny + 1).includes('Bash(git push:*)'));
    assert.strictEqual(a.input, 'list the files', 'prompt over stdin, never argv');
    assert.strictEqual(a.env.token, 'tok-123', 'the token file, trimmed');
    assert.strictEqual(a.env.api, null, 'an API key in the dashboard env is not passed on');
    assert.strictEqual(fs.realpathSync(a.cwd), fs.realpathSync(dir));
});

test('the stream lands in the chat state: user text, reasoning, the tool call with its output, the answer, tokens, idle', async () => {
    const { mk, dir } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'list the files');
    await until(() => c.state().status === 'idle' && c.seen.some((e) => e.type === 'session.idle'));
    const v = M.view(c.state());
    assert.deepStrictEqual(v.map((x) => x.kind), ['user', 'reasoning', 'tool', 'text']);
    assert.strictEqual(v[0].text, 'list the files');
    const tool = v.find((x) => x.kind === 'tool');
    assert.strictEqual(tool.tool, 'Bash'); assert.strictEqual(tool.status, 'completed'); assert.deepStrictEqual(tool.input, { command: 'ls' });
    assert.match(tool.output, /a\.txt/);
    assert.strictEqual(v[3].text, 'Two files.');
    assert.strictEqual(c.state().tokens.input, 1000, 'input + cache read + cache write: the context in use');
    assert.strictEqual(c.state().busy, false);
    assert.strictEqual(c.state().error, null);
});

test('history survives a restart: messages() from the store, a new instance resumes', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'list the files');
    await until(() => c.state().status === 'idle' && c.state().messages.length >= 3);
    await new Promise((r) => setTimeout(r, 50));
    const s2 = mk();
    await s2.start();
    const st = M.fromMessages(id, await s2.messages(id, dir));
    assert.deepStrictEqual(M.view(st).map((x) => x.kind), ['user', 'reasoning', 'tool', 'text']);
    const c2 = collect(s2, dir, id);
    await s2.prompt(id, dir, 'more');
    await until(() => calls().length === 2 && c2.state().status === 'idle');
    assert.ok(calls()[1].argv.includes('--resume'), 'a session with a history is resumed, not created again');
});

test('an error result is the chat\'s error; abort stops the running turn (SIGINT) and the chat goes idle', async () => {
    const { mk, dir } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'please fail');
    await until(() => c.seen.some((e) => e.type === 'session.idle'));
    assert.match(c.state().error || '', /boom/);
    const { id: id2 } = await s.createSession(dir);
    const c2 = collect(s, dir, id2);
    await s.prompt(id2, dir, 'hang here');
    await until(() => c2.state().busy);
    await assert.rejects(() => s.prompt(id2, dir, 'second'), /still working/);
    await s.abort(id2, dir);
    await until(() => !c2.state().busy);
    await s.stop();
});
