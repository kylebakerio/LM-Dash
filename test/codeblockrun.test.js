'use strict';
// 2026-12-10 Kyle: "I need the ability to have a 'run' button next to code that I am requested to run in this interface."
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { parseHTML } = require('linkedom');

const S = require('../lib/ocsessions');
const R = require('../lib/ocroutes');
const { createGate, setPassphrase } = require('../lib/ocgate');

let ocMod = null;
async function loadOc() {
    if (ocMod) return ocMod;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    globalThis.window = { __OC_NO_BOOT: true };
    globalThis.document = parseHTML('<!doctype html><html><body></body></html>').document;
    ocMod = await import(pathToFileURL(path.join(__dirname, '..', 'ui', 'occhat', 'index.js')).href);
    return ocMod;
}

function fakeAltServe() {
    let n = 0;
    return () => ({
        async start() { return 'ok'; },
        async stop() {},
        killNow() {},
        async createSession() { return { id: `alt-${++n}` }; },
        subscribe() { return () => {}; },
        async messages() { return []; },
        async abort() {},
        async prompt() {},
    });
}

test('isRunnableShell and normalizeShellCommand identify shell blocks and skip URLs/JSON/non-shell langs', async () => {
    const { isRunnableShell, normalizeShellCommand } = await loadOc();
    assert.strictEqual(isRunnableShell('bash', 'pm2 restart dashboard'), true);
    assert.strictEqual(isRunnableShell('sh', 'ls -la'), true);
    assert.strictEqual(isRunnableShell('console', '$ echo hi\n$ pwd'), true);
    assert.strictEqual(normalizeShellCommand('console', '$ echo hi\n$ pwd'), 'echo hi\npwd');
    assert.strictEqual(isRunnableShell('', 'pm2 restart dashboard && echo ok'), true);
    assert.strictEqual(isRunnableShell('', 'https://ai.kylebaker.io/?oc=abc'), false);
    assert.strictEqual(isRunnableShell('', '{"ok": true}'), false);
    assert.strictEqual(isRunnableShell('json', '{"ok": true}'), false);
    assert.strictEqual(isRunnableShell('python', 'print(1)'), false);
    assert.strictEqual(isRunnableShell('bash', '   '), false);
});

test('POST /api/oc/chats/:id/exec runs in chat.dir behind owner cookie, captures stdout/stderr/exit code, and blocks non-owners', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-exec-'));
    const dir = path.join(tmp, 'proj');
    fs.mkdirSync(dir, { recursive: true });
    const gateFile = path.join(tmp, 'gate.json');
    setPassphrase(gateFile, 'run button test phrase');
    const gate = createGate({ file: gateFile });
    const mgr = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: fakeAltServe() } });
    const parseBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => res(b)); });
    const routes = R.createRoutes({ manager: mgr, gate, parseBody, target: async () => { throw new Error('none'); } });
    const srv = http.createServer((req, res) => { routes.handle(req, res); });
    await new Promise((res) => srv.listen(0, '127.0.0.1', res));
    const port = srv.address().port;
    const reqJson = (method, p, body, cookie = '') => new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : '';
        const r = http.request({
            host: '127.0.0.1', port, path: p, method,
            headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
        }, (resp) => {
            let out = ''; resp.on('data', (c) => { out += c; }); resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: JSON.parse(out || '{}') }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });

    try {
        const first = await reqJson('POST', '/api/oc/first', { text: 'run button test phrase', settings: { dir, backend: 'agy' } });
        assert.strictEqual(first.status, 200);
        const cookie = (first.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
        const cid = first.body.chat.id;

        // Without cookie or with wrong cookie -> 404
        assert.strictEqual((await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: 'echo no' })).status, 404);
        assert.strictEqual((await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: 'echo no' }, 'oc_owner=wrong')).status, 404);

        // Empty command -> 400
        assert.strictEqual((await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: '   ' }, cookie)).status, 400);

        // Success in chat.dir
        const ok = await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: 'pwd && echo hello' }, cookie);
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.body.ok, true);
        assert.strictEqual(ok.body.code, 0);
        assert.strictEqual(ok.body.cwd, dir);
        assert.ok(ok.body.stdout.includes(dir));
        assert.ok(ok.body.stdout.includes('hello'));

        // Non-zero exit + stderr
        const fail = await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: 'echo oops >&2; exit 7' }, cookie);
        assert.strictEqual(fail.status, 200);
        assert.strictEqual(fail.body.ok, false);
        assert.strictEqual(fail.body.code, 7);
        assert.ok(fail.body.stderr.includes('oops'));

        // Timeout kills process group cleanly
        const to = await reqJson('POST', `/api/oc/chats/${cid}/exec`, { command: 'sleep 10', timeoutMs: 1000 }, cookie);
        assert.strictEqual(to.status, 200);
        assert.strictEqual(to.body.ok, false);
        assert.strictEqual(to.body.timedOut, true);
    } finally {
        srv.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('renderView decorates shell blocks with two-tap Run confirm + output box and omits Run on JSON blocks', async () => {
    const { renderView } = await loadOc();
    const { document } = parseHTML('<!doctype html><html><body><div id="c"></div></body></html>');
    const c = document.getElementById('c');
    const st = {
        ...globalThis.OcChatModel.initial('s1'),
        messages: [{
            info: { id: 'm1', role: 'assistant', time: { created: Date.now() } },
            parts: [{
                id: 'p1', messageID: 'm1', type: 'text',
                text: 'Run this:\n```bash\necho hello-world\n```\nAnd config:\n```json\n{"a":1}\n```',
            }],
        }],
    };
    const ran = [];
    const sent = [];
    const runResults = new Map();
    const opts = {
        chat: { id: 'a'.repeat(32), dir: '/home', backend: 'agy', settings: {} },
        runResults,
        onRun: (cmd, key) => ran.push([cmd, key]),
        onRunDismiss: (key) => runResults.delete(key),
        onSendOutput: (txt) => sent.push(txt),
    };
    renderView(c, st, opts);

    const wraps = [...c.querySelectorAll('.oc-code-wrap')];
    assert.strictEqual(wraps.length, 2, 'both code blocks wrapped with toolbar');
    const bashWrap = wraps[0];
    const jsonWrap = wraps[1];

    const runBtn = bashWrap.querySelector('[data-oc-run]');
    const confirmBtn = bashWrap.querySelector('[data-oc-run-confirm]');
    const cancelBtn = bashWrap.querySelector('[data-oc-run-cancel]');
    assert.ok(runBtn && confirmBtn && cancelBtn, 'bash block has Run + Confirm + Cancel');
    assert.strictEqual(jsonWrap.querySelector('[data-oc-run]'), null, 'JSON block has Copy only, no Run');
    assert.ok(jsonWrap.querySelector('[data-oc-copy]'), 'JSON block still has Copy');

    // First tap enters inline confirm without running yet
    runBtn.onclick();
    assert.strictEqual(ran.length, 0);
    assert.strictEqual(confirmBtn.hidden, false);
    assert.strictEqual(cancelBtn.hidden, false);

    // Cancel reverts cleanly
    cancelBtn.onclick();
    assert.strictEqual(ran.length, 0);
    assert.strictEqual(runBtn.hidden, false);
    assert.strictEqual(confirmBtn.hidden, true);

    // Second deliberate tap confirms and invokes onRun
    runBtn.onclick();
    confirmBtn.onclick();
    assert.strictEqual(ran.length, 1);
    assert.strictEqual(ran[0][0], 'echo hello-world');

    // Re-rendering with result displays output panel + Send output button
    const runKey = ran[0][1];
    runResults.set(runKey, {
        status: 'done',
        command: 'echo hello-world',
        result: { ok: true, code: 0, stdout: 'hello-world\n', stderr: '', durationMs: 120 },
    });
    renderView(c, st, opts);
    const outBox = bashWrap.querySelector('.oc-run-out');
    assert.strictEqual(outBox.hidden, false);
    assert.ok(outBox.textContent.includes('✓ exit 0'));
    assert.ok(outBox.textContent.includes('hello-world'));

    const sendBtn = [...outBox.querySelectorAll('button')].find((b) => b.textContent === 'Send output');
    assert.ok(sendBtn);
    sendBtn.onclick();
    assert.strictEqual(sent.length, 1);
    assert.ok(sent[0].includes('echo hello-world') && sent[0].includes('hello-world'));
});
