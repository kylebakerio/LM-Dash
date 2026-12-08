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
// --input-format stream-json (12-04): one JSON user message per stdin line; stdin stays open while the turn runs
const textOf = (m) => { const c = m && m.message && m.message.content; return typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n'); };
const later = [];   // messages that came in after the first (injected mid-turn)
let buf = '', first = null, stdinEnded = false;
process.stdin.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!l.trim()) continue;
        const m = JSON.parse(l);
        if (!first) { first = m; main(m); } else later.push(m);
    }
});
process.stdin.on('end', () => { stdinEnded = true; if (!first) process.exit(0); });
function main(msg) {
    const input = textOf(msg);
    const content = msg.message.content;
    const argv = process.argv.slice(2);
    fs.appendFileSync(rec, JSON.stringify({ argv, env: { token: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, api: process.env.ANTHROPIC_API_KEY || null, home: process.env.HOME || null, mcpTimeout: process.env.MCP_TOOL_TIMEOUT || null }, input, blocks: Array.isArray(content) ? content.map((b) => b.type + (b.source ? ':' + b.source.media_type : '')) : null, cwd: process.cwd() }) + '\\n');
    const sid = argv[argv.indexOf(argv.includes('--resume') ? '--resume' : '--session-id') + 1];
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-test' });
    if (input.includes('hang')) { setInterval(() => {}, 1000); process.on('SIGINT', () => process.exit(130)); return; }
    if (input.includes('git push')) {
        // as claude does with --permission-prompt-tool: start the --mcp-config server, call its tool, obey the answer
        const cfg = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers.lmdash;
        const cp = require('child_process').spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] });
        let buf = '';
        cp.stdout.on('data', (c) => {
            buf += c;
            let i;
            while ((i = buf.indexOf('\\n')) >= 0) {
                const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
                if (m.id === 1) cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'git push origin main' }, tool_use_id: 'toolu_9' } } }) + '\\n');
                if (m.id === 2) {
                    const r = JSON.parse(m.result.content[0].text);
                    out({ type: 'assistant', message: { id: 'msg_P', role: 'assistant', content: [{ type: 'text', text: 'permission: ' + r.behavior + (r.message ? ' (' + r.message + ')' : '') }] }, session_id: sid });
                    out({ type: 'result', subtype: 'success', is_error: false, result: 'x', session_id: sid, usage: {} });
                    cp.kill(); process.exit(0);
                }
            }
        });
        cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } } }) + '\\n');
        return;
    }
    if (input.includes('slow')) {
        // a long turn: the owner's later messages arrive while it runs; it answers them in the same turn, then waits for EOF
        out({ type: 'assistant', message: { id: 'msg_S', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s', name: 'Bash', input: { command: 'sleep 1' } }] }, session_id: sid });
        setTimeout(() => {
            out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s', content: 'ok' }] }, session_id: sid });
            out({ type: 'assistant', message: { id: 'msg_T', role: 'assistant', content: [{ type: 'text', text: 'seen: ' + later.map(textOf).join(' + ') }] }, session_id: sid });
            out({ type: 'result', subtype: 'success', is_error: false, result: 'x', session_id: sid, usage: {} });
            const done = () => { fs.appendFileSync(rec, JSON.stringify({ later: later.map(textOf), eof: true }) + '\\n'); process.exit(0); };
            if (stdinEnded) done(); else process.stdin.on('end', done);
        }, 600);
        return;
    }
    out({ type: 'assistant', message: { id: 'msg_A', role: 'assistant', content: [{ type: 'thinking', thinking: 'let me look' }] }, session_id: sid });
    out({ type: 'assistant', message: { id: 'msg_A', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] }, session_id: sid });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt\\nb.txt' }] }, session_id: sid });
    out({ type: 'assistant', message: { id: 'msg_B', role: 'assistant', content: [{ type: 'text', text: 'Two files.' }] }, session_id: sid });
    if (input.includes('fail')) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: sid }); process.exit(1); }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Two files.', session_id: sid, usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 20 } });
    if (stdinEnded) process.exit(0); else process.stdin.on('end', () => process.exit(0));   // claude exits once its input ends
}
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

// 2026-12-04 (Kyle: risky commands are a PROMPT list, not a block list): claude runs in its asking mode with the
// dashboard's permission bridge (lib/ccpermit-mcp.js); what needs approval shows in the chat as Allow / Deny.
test('permissions: asking mode + allow list + ask rules + the bridge; never --dangerously-skip-permissions; ask = no allow list', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'list the files');
    await until(() => c.state().status === 'idle' && calls().length === 1);
    const a = calls()[0].argv;
    assert.ok(!a.includes('--dangerously-skip-permissions'), 'ask rules must reach the owner: no bypass mode');
    assert.strictEqual(a[a.indexOf('--permission-mode') + 1], 'default');
    assert.ok(a.slice(a.indexOf('--allowedTools') + 1).includes('Bash'), 'allow: the built-in tools are allowed');
    const settings = JSON.parse(a[a.indexOf('--settings') + 1]);
    for (const r of ['Bash(git push:*)', 'Bash(pkill:*)', 'Bash(killall:*)']) assert.ok(settings.permissions.ask.includes(r), `${r} asks`);
    assert.strictEqual(a[a.indexOf('--permission-prompt-tool') + 1], 'mcp__lmdash__approve');
    assert.ok(a.includes('--strict-mcp-config'));
    const mcp = JSON.parse(a[a.indexOf('--mcp-config') + 1]).mcpServers.lmdash;
    assert.match(mcp.args[0], /ccpermit-mcp\.js$/);
    assert.strictEqual(mcp.env.LMDASH_PERMIT_SID, id);
    const { tokenFile, store, bin } = setup();
    const askOnly = new CcServe({ bin, cwd: dir, tokenFile, store, env: {}, permissions: 'ask', ask: ['Bash(gh:*)'] });
    await askOnly.start();
    const b = askOnly.args('x');
    assert.ok(!b.includes('--allowedTools'), 'ask: nothing pre-allowed, every non-read-only use asks');
    assert.ok(JSON.parse(b[b.indexOf('--settings') + 1]).permissions.ask.includes('Bash(gh:*)'), 'a chat\'s own ask rules join the base ones');
    await askOnly.stop(); await s.stop();
});

test('the bridge: a git push asks in the chat; Allow once lets it run, Deny refuses it; the question leaves the chat', async () => {
    const { mk, dir } = setup();
    const s = mk();
    await s.start();
    for (const [reply, want] of [['once', /permission: allow/], ['reject', /permission: deny \(the owner denied this in the dashboard\)/]]) {
        const { id } = await s.createSession(dir);
        const c = collect(s, dir, id);
        await s.prompt(id, dir, 'please git push');
        await until(() => c.state().permissions.length === 1, 8000);
        const p = c.state().permissions[0];
        assert.strictEqual(p.permission, 'Bash');
        assert.match(M.permissionLine(p), /git push origin main/);
        await s.replyPermission(p.id, dir, reply);
        await until(() => c.state().status === 'idle' && c.seen.some((e) => e.type === 'session.idle'), 8000);
        assert.strictEqual(c.state().permissions.length, 0, 'answered: the box goes');
        assert.match(M.view(c.state()).filter((x) => x.kind === 'text').map((x) => x.text).join('\n'), want);
    }
    const logged = fs.readFileSync(path.join(s.store, 'permit-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(logged[0].keys, ['tool_name', 'input', 'tool_use_id'], 'the argument names claude sent (values never logged)');
    await assert.rejects(() => s.replyPermission('ccperm_nope', dir, 'once'), /already answered|expired/);
    await s.stop();
});

test('the bridge: an unanswered question is denied after the timeout, with a note the agent sees', async () => {
    const { bin, tokenFile, store, dir, home, rec } = setup();
    const s = new CcServe({ bin, cwd: dir, tokenFile, store, env: { PATH: process.env.PATH, HOME: home, FAKE_REC: rec }, askTimeoutMs: 300 });
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'please git push');
    await until(() => c.state().status === 'idle' && c.seen.some((e) => e.type === 'session.idle'), 8000);
    assert.match(M.view(c.state()).filter((x) => x.kind === 'text').map((x) => x.text).join('\n'), /permission: deny \(no answer/);
    assert.strictEqual(c.state().permissions.length, 0);
    await s.stop();
});

test('a preamble (a pinned chat\'s seed) goes ahead of the message on stdin; the chat shows only the message', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    await s.prompt(id, dir, 'list the files', { preamble: '[context] STATE.md says hi' });
    await until(() => c.state().status === 'idle' && calls().length === 1);
    assert.match(calls()[0].input, /^\[context\] STATE\.md says hi[\s\S]*list the files$/);
    assert.strictEqual(M.view(c.state())[0].text, 'list the files');
    await s.stop();
});

// 2026-12-04 (Kyle: "Error: Session ID ... is already in use"): two turns on one session must never run. Two prompts at once -- the
// first still waiting for the permission bridge -- or two serves of the same chat: the second is refused, ONE claude process runs.
test('one turn per session: a second prompt while the first starts (or from a second serve) is refused; one process', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    const { id } = await s.createSession(dir);
    const p1 = s.prompt(id, dir, 'hang here');   // not started yet: it awaits start() first
    await assert.rejects(() => s.prompt(id, dir, 'second'), /still working/);
    await p1;
    const s2 = mk();
    await assert.rejects(() => s2.prompt(id, dir, 'from another serve'), /still working/);
    await until(() => { try { return calls().length >= 1; } catch { return false; } });
    await new Promise((r) => setTimeout(r, 150));
    assert.strictEqual(calls().length, 1, 'one claude process');
    await s.abort(id, dir);
    await s.stop(); await s2.stop();
});

// 12-04: a turn killed before the store recorded `started` (dashboard restart) left every later turn on --session-id,
// which claude refuses ("Session ID ... is already in use"): resume whenever claude has the session file.
test('claudeHasSession finds an existing claude session file under ~/.claude/projects/*/', () => {
    const fs = require('fs'), os = require('os'), path = require('path');
    const { claudeHasSession } = require('../lib/ccserve.js');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cchome-'));
    const sid = '11111111-2222-3333-4444-555555555555';
    assert.strictEqual(claudeHasSession(sid, home), false);
    fs.mkdirSync(path.join(home, '.claude', 'projects', '-x-y'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'projects', '-x-y', `${sid}.jsonl`), '{}\n');
    assert.strictEqual(claudeHasSession(sid, home), true);
});

test('the session claim is released when a turn fails to start (its arguments throw): the next prompt runs', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const args = s.args.bind(s);
    s.args = () => { s.args = args; throw new Error('args broke'); };
    await assert.rejects(() => s.prompt(id, dir, 'first'), /args broke/);
    await s.prompt(id, dir, 'second');
    await until(() => { try { return calls().length === 1; } catch { return false; } });
    assert.strictEqual(calls()[0].input, 'second');
    await s.stop();
});

// 12-04: stream-json input. A message typed while the turn runs goes into the SAME process (claude takes it at its next step);
// stdin closes on the result line, then claude exits; images ride as image blocks.
test('inject: a message during the turn reaches the running claude; stdin ends after the result; images are image blocks', async () => {
    const { mk, dir, calls } = setup();
    const s = mk();
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    assert.strictEqual(s.inject(id, 'nothing runs'), false, 'no turn: the caller queues');
    await s.prompt(id, dir, 'slow work', { images: [{ dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }, { dataUrl: 'data:text/html;base64,PGI+' }] });
    await until(() => { try { return calls().length >= 1; } catch { return false; } });
    assert.strictEqual(s.inject(id, 'and also this'), true);
    await until(() => c.state().status === 'idle' && c.seen.some((e) => e.type === 'session.idle'), 8000);
    const all = calls();
    assert.ok(all[0].argv.includes('--input-format') && all[0].argv[all[0].argv.indexOf('--input-format') + 1] === 'stream-json');
    assert.deepStrictEqual(all[0].blocks, ['text', 'image:image/png'], 'the png as an image block; a non-image dropped');
    assert.deepStrictEqual(all[1], { later: ['and also this'], eof: true }, 'the injected message reached the same process; stdin ended after the result');
    const v = M.view(c.state());
    assert.ok(v.some((x) => x.kind === 'user' && x.text === 'and also this'), 'shown in the chat');
    assert.ok(v.some((x) => x.kind === 'text' && /seen: and also this/.test(x.text)));
    assert.strictEqual(s.inject(id, 'too late'), false);
    await s.stop();
});

// 12-04 (Kyle: "why did I just get asked ... while yolo mode is checked"): bypass = nothing asks; allow = only the ask rules ask,
// anything else claude asks about (a path outside its folder, an rm -rf safety check) is answered yes; --add-dir for the lab's trees;
// claude's MCP tool timeout past the bridge's wait.
test('tiers: bypass mode (nothing asks), allow (only the ask rules reach the owner), --add-dir, MCP_TOOL_TIMEOUT', async () => {
    const { bin, tokenFile, store, dir, home, rec, calls } = setup();
    const env = { PATH: process.env.PATH, HOME: home, FAKE_REC: rec };
    const by = new CcServe({ bin, cwd: dir, tokenFile, store, env, permissions: 'bypass', addDirs: ['/data', '/home/x/AI'] });
    await by.start();
    const a = by.args('x');
    assert.strictEqual(a[a.indexOf('--permission-mode') + 1], 'bypassPermissions');
    assert.ok(!a.includes('--settings'), 'no ask rules in bypass');
    assert.deepStrictEqual(a.slice(a.indexOf('--add-dir') + 1, a.indexOf('--add-dir') + 3), ['/data', '/home/x/AI']);
    by.running.set('x', {});
    assert.strictEqual((await by.askOwner('x', 'Bash', { command: 'git push origin main' })).behavior, 'allow', 'bypass: even a prompt-list command runs');
    by.running.delete('x');
    const al = new CcServe({ bin, cwd: dir, tokenFile, store, env, permissions: 'allow', ask: ['Bash(gh:*)', 'Edit(//data/tasks/**)'], askTimeoutMs: 60000 });
    await al.start();
    al.running.set('y', {});
    const seen = [];
    al.subscribe(dir, (e) => seen.push(e));
    assert.strictEqual((await al.askOwner('y', 'Bash', { command: 'set -e; rm -rf /data/tmp/chatui-1204; cp -a ~/AI/x /data/tmp' })).behavior, 'allow', 'allow: claude\'s own ask (safety check, outside dir) is answered yes');
    assert.strictEqual((await al.askOwner('y', 'Read', { file_path: '/etc/hosts' })).behavior, 'allow');
    assert.strictEqual(seen.filter((e) => e.type === 'permission.asked').length, 0, 'nothing shown');
    const q = al.askOwner('y', 'Bash', { command: 'cd /x && gh pr create' });
    const q2 = al.askOwner('y', 'Edit', { file_path: '/data/tasks/t1/a.py' });
    await until(() => seen.filter((e) => e.type === 'permission.asked').length === 2);
    for (const e of seen.filter((x) => x.type === 'permission.asked')) await al.replyPermission(e.properties.id, dir, 'reject');
    assert.strictEqual((await q).behavior, 'deny'); assert.strictEqual((await q2).behavior, 'deny');
    al.running.delete('y');
    const { id } = await al.createSession(dir);
    const c = collect(al, dir, id);
    await al.prompt(id, dir, 'list the files');
    await until(() => c.state().status === 'idle' && calls().length >= 1);
    assert.ok(Number(calls()[0].env.mcpTimeout) > 60000, 'MCP_TOOL_TIMEOUT past the bridge\'s own wait');
    await by.stop(); await al.stop();
});

// 12-04 (Kyle: the prompt stayed on screen while the turn went on as if answered): a question that ends without the owner's
// answer -- claude went on (its tool result came), the bridge call closed, the timeout, the turn ended -- leaves the chat with a note.
test('a question that ends without an answer leaves the chat, with a visible note (moot / timeout)', async () => {
    const { bin, tokenFile, store, dir, home, rec } = setup();
    const s = new CcServe({ bin, cwd: dir, tokenFile, store, env: { PATH: process.env.PATH, HOME: home, FAKE_REC: rec }, askTimeoutMs: 200 });
    await s.start();
    const { id } = await s.createSession(dir);
    const c = collect(s, dir, id);
    s.running.set(id, {});
    const keep = setInterval(() => {}, 50);   // the question's timer is unref'd
    const p = s.askOwner(id, 'Bash', { command: 'git push' }, { toolUseId: 'toolu_x' });
    await until(() => c.state().permissions.length === 1);
    const r = await p;   // the 200 ms timeout
    assert.strictEqual(r.behavior, 'deny');
    assert.strictEqual(c.state().permissions.length, 0);
    assert.match(M.view(c.state()).map((x) => x.text || '').join('\n'), /permission request \(Bash: git push\) timed out/);
    clearInterval(keep);
    s.running.delete(id);
    await s.stop();
});
