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
