'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { AgyServe } = require('../lib/agyserve');

function fakeSpawn(handler) {
    return (bin, args, opts) => {
        const proc = new EventEmitter();
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.exitCode = null;
        proc.killed = [];
        proc.kill = (sig) => { proc.killed.push(sig); proc.exitCode = 130; proc.emit('exit', 130, sig); };
        let input = '';
        proc.stdin.on('data', (d) => { input += d.toString(); });
        proc.stdin.on('end', () => handler({ bin, args, opts, input, proc }));
        return proc;
    };
}

test('AgyServe streams tool calls, text deltas, usage, and resumes by captured conversation_id', async () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-agy-'));
    const calls = [];
    const srv = new AgyServe({
        bin: 'agy',
        cwd: '/lab',
        store,
        addDirs: ['/home/kyle/AI', '/data'],
        model: 'gemini-4-hydrogen-medium',
        permissions: 'bypass',
        spawnImpl: fakeSpawn(({ args, input, proc }) => {
            calls.push({ args, input: JSON.parse(input.trim()) });
            const cid = 'conv-1111-2222';
            const emit = (obj) => proc.stdout.write(`${JSON.stringify(obj)}\n`);
            emit({ event: 'init', conversation_id: cid, init: { model: 'gemini-4-hydrogen-medium' } });
            emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } } } });
            emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' }, output: 'STATE.md' } } });
            emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'All ' } });
            emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'clear.' } });
            emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 100, output_tokens: 12, thinking_tokens: 40, cache_read_tokens: 500 } } });
            emit({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'All clear.' } });
            proc.stdout.end();
            proc.exitCode = 0;
            proc.emit('exit', 0, null);
        }),
    });

    const events = [];
    srv.subscribe('/lab', (e) => events.push(e));
    const ses = await srv.createSession('/lab');
    await srv.prompt(ses.id, '/lab', 'check lanes', { variant: 'high', preamble: 'SEED' });
    await new Promise((r) => setTimeout(r, 30));

    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].args.includes('--dangerously-skip-permissions'));
    assert.ok(calls[0].args.includes('--model') && calls[0].args.includes('gemini-4-hydrogen-medium'));
    assert.ok(calls[0].args.includes('--effort') && calls[0].args.includes('high'));
    assert.ok(!calls[0].args.includes('--conversation'), 'first turn passes no --conversation');
    assert.strictEqual(calls[0].input.message.content, 'SEED\n\n---\n\ncheck lanes');

    const msgs = await srv.messages(ses.id);
    const asst = msgs.find((m) => m.info.role === 'assistant');
    assert.ok(asst);
    const toolPart = asst.parts.find((p) => p.type === 'tool');
    assert.strictEqual(toolPart.tool, 'run_command');
    assert.strictEqual(toolPart.state.status, 'completed');
    assert.strictEqual(toolPart.state.output, 'STATE.md');
    const textPart = asst.parts.find((p) => p.type === 'text');
    assert.strictEqual(textPart.text, 'All clear.');
    assert.strictEqual(asst.info.tokens.input, 600);
    assert.strictEqual(asst.info.tokens.reasoning, 40);

    // Second turn resumes the captured agy conversation_id (even from a fresh AgyServe instance reading store!)
    const srv2 = new AgyServe({
        bin: 'agy', cwd: '/lab', store, permissions: 'allow',
        spawnImpl: fakeSpawn(({ args, proc }) => {
            calls.push({ args });
            proc.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'conv-1111-2222', status: 'ERROR', error: 'quota reached' } })}\n`);
            proc.stdout.end();
            proc.exitCode = 0;
            proc.emit('exit', 0, null);
        }),
    });
    const ev2 = [];
    srv2.subscribe('/lab', (e) => ev2.push(e));
    await srv2.prompt(ses.id, '/lab', 'follow up');
    await new Promise((r) => setTimeout(r, 30));
    const idx = calls[1].args.indexOf('--conversation');
    assert.ok(idx >= 0 && calls[1].args[idx + 1] === 'conv-1111-2222', 'second turn resumes agy conversation_id');
    assert.ok(ev2.some((e) => e.type === 'session.error' && /quota reached/.test(e.properties.error)));

    fs.rmSync(store, { recursive: true, force: true });
});

const S = require('../lib/ocsessions');

function writeFakeAgyBin(dir, scriptBody) {
    const bin = path.join(dir, 'fake-agy');
    fs.writeFileSync(bin, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
    return bin;
}

async function waitFor(fn, { timeoutMs = 5000, stepMs = 25 } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        const v = await fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, stepMs));
    }
    throw new Error('waitFor timed out');
}

test('detached AgyServe turn saves user message immediately, survives manager killAll(), and reattaches live or after completion', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-agy-detach-'));
    const work = path.join(tmp, 'work');
    const store = path.join(tmp, 'agy-store');
    fs.mkdirSync(work, { recursive: true });
    const flag1 = path.join(tmp, 'go1.flag');
    const started1 = path.join(tmp, 'started1.json');
    const bin = writeFakeAgyBin(tmp, `
const fs = require('fs');
let stdin = '';
process.stdin.on('data', (c) => { stdin += c.toString(); });
process.stdin.on('end', () => {
    const msg = JSON.parse(stdin.trim()).message.content;
    const cid = 'conv-detached-1';
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    out({ event: 'init', conversation_id: cid, init: { model: 'gemini-4-hydrogen-high' } });
    out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'sleep 1' } } } });
    fs.writeFileSync(${JSON.stringify(started1)}, JSON.stringify({ pid: process.pid, msg }));
    process.on('SIGINT', () => { process.exit(130); });
    const t = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(flag1)})) {
            clearInterval(t);
            out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'sleep 1' }, output: 'ok' } } });
            out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Background work finished: ' + msg } });
            out({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Background work finished: ' + msg } });
            process.exit(0);
        }
    }, 30);
});
`);

    const makeAgy = ({ dir }) => new AgyServe({ bin, cwd: dir, env: { PATH: process.env.PATH }, store });
    const mgr1 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const chat = await mgr1.open({ dir: work, backend: 'agy', owner: 'owner1' });
    await mgr1.prompt(chat.id, 'keep working across restart');

    // User message is persisted immediately before turn finishes
    await waitFor(() => fs.existsSync(started1));
    const { pid } = JSON.parse(fs.readFileSync(started1, 'utf8'));
    const savedEarly = JSON.parse(fs.readFileSync(path.join(store, `${mgr1.get(chat.id).sessionID}.json`), 'utf8'));
    assert.ok(savedEarly.messages.some((m) => m.info.role === 'user' && m.parts.some((p) => p.text === 'keep working across restart')), 'last user message saved immediately on prompt');

    // Simulate dashboard exit/restart: killAll() detaches without killing the background agy process
    mgr1.killAll();
    process.kill(pid, 0); // throws if dead

    // Restarted manager immediately sees the activeTurn as busy and reattaches live on subscribe
    const mgr2 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const owned = mgr2.ownedStatuses('owner1');
    assert.strictEqual(owned.length, 1);
    assert.strictEqual(owned[0].busy, true, 'ownedStatuses reports busy across restart');

    const evts = [];
    const unsub = mgr2.subscribe(chat.id, (e) => evts.push(e));
    const snap = await waitFor(() => evts.find((e) => e.type === 'lldash.snapshot'));
    assert.strictEqual(snap.state.busy, true, 'reattached snapshot stays busy while agy runs');
    assert.ok(snap.state.messages.some((m) => m.info.role === 'user' && m.parts.some((p) => p.text === 'keep working across restart')), 'reattached snapshot includes last user message');
    assert.ok(snap.state.messages.some((m) => m.info.role === 'assistant' && m.parts.some((p) => p.type === 'tool' && p.state.status === 'running')), 'reattached snapshot includes running tool');

    // Let background agy finish after reattach
    fs.writeFileSync(flag1, '1');
    await waitFor(() => !mgr2.get(chat.id).state.busy);
    const finalMsgs = await mgr2.get(chat.id).state.messages;
    const asst = finalMsgs.find((m) => m.info.role === 'assistant');
    assert.ok(asst && asst.parts.some((p) => p.type === 'text' && p.text.includes('Background work finished: keep working across restart')));
    unsub();

    // Case 2: Turn finishes WHILE dashboard is down before mgr3 boots
    fs.unlinkSync(started1);
    fs.unlinkSync(flag1);
    await mgr2.prompt(chat.id, 'second turn finishes offline');
    await waitFor(() => fs.existsSync(started1));
    mgr2.killAll();
    fs.writeFileSync(flag1, '1');
    // Wait for background agy to exit while no manager is attached
    await waitFor(() => {
        try { process.kill(JSON.parse(fs.readFileSync(started1, 'utf8')).pid, 0); return false; }
        catch { return true; }
    });

    const mgr3 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const ev3 = [];
    const unsub3 = mgr3.subscribe(chat.id, (e) => ev3.push(e));
    const snap3 = await waitFor(() => ev3.find((e) => e.type === 'lldash.snapshot'));
    assert.strictEqual(snap3.state.busy, false, 'finished offline turn is idle after replay');
    assert.ok(snap3.state.messages.some((m) => m.info.role === 'user' && m.parts.some((p) => p.text === 'second turn finishes offline')));
    assert.ok(snap3.state.messages.some((m) => m.info.role === 'assistant' && m.parts.some((p) => p.type === 'text' && p.text.includes('Background work finished: second turn finishes offline'))));
    unsub3();
    await mgr3.stopAll();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('reattached detached AgyServe turn can be aborted and unexpected background kill reports error', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-agy-abort-'));
    const work = path.join(tmp, 'work');
    const store = path.join(tmp, 'agy-store');
    fs.mkdirSync(work, { recursive: true });
    const started = path.join(tmp, 'started.json');
    const bin = writeFakeAgyBin(tmp, `
const fs = require('fs');
process.stdin.resume();
process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-abort-1' }) + '\\n');
    fs.writeFileSync(${JSON.stringify(started)}, JSON.stringify({ pid: process.pid }));
    process.on('SIGINT', () => process.exit(130));
    setInterval(() => {}, 1000);
});
`);

    const makeAgy = ({ dir }) => new AgyServe({ bin, cwd: dir, env: { PATH: process.env.PATH }, store });
    const mgr1 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const chat = await mgr1.open({ dir: work, backend: 'agy', owner: 'owner1' });
    await mgr1.prompt(chat.id, 'hang until aborted');
    await waitFor(() => fs.existsSync(started));
    const { pid } = JSON.parse(fs.readFileSync(started, 'utf8'));
    mgr1.killAll();

    const mgr2 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const c2 = await mgr2.load(chat.id);
    assert.strictEqual(c2.state.busy, true);
    await mgr2.abort(chat.id, { owner: true });
    await waitFor(() => !mgr2.get(chat.id).state.busy);
    assert.ok(mgr2.get(chat.id).state.messages.some((m) => m.parts.some((p) => /stopped by you/.test(p.text || ''))));
    await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } });

    // Unexpected external SIGKILL while disconnected preserves user message and flags error
    fs.unlinkSync(started);
    await mgr2.prompt(chat.id, 'killed externally');
    await waitFor(() => fs.existsSync(started));
    const { pid: pid2 } = JSON.parse(fs.readFileSync(started, 'utf8'));
    mgr2.killAll();
    process.kill(pid2, 'SIGKILL');
    await waitFor(() => { try { process.kill(pid2, 0); return false; } catch { return true; } });

    const mgr3 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: makeAgy } });
    const c3 = await mgr3.load(chat.id);
    assert.strictEqual(c3.state.busy, false);
    assert.ok(c3.state.messages.some((m) => m.info.role === 'user' && m.parts.some((p) => p.text === 'killed externally')));
    assert.ok(c3.state.error, 'unexpected kill surfaces error rather than silently looking done');
    await mgr3.stopAll();
    fs.rmSync(tmp, { recursive: true, force: true });
});
