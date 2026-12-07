'use strict';
// One `opencode serve` process and its HTTP API (lib/ocserve.js, 2026-12-01): started on a port it picks, behind a random
// password (basic auth), and the calls a chat needs -- a session in a directory, a message (prompt_async, with the
// thinking variant), the event stream, abort, a permission answer, the messages of a session. A fake opencode here: a
// child that prints the listening line, and a small HTTP server that answers like opencode 1.18.34.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const S = require('../lib/ocserve.js');

function fakeOpencode() {
    const calls = [];
    let sse = null;
    const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            calls.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body: body ? JSON.parse(body) : null });
            if (req.headers.authorization !== 'Basic ' + Buffer.from('opencode:pw-1').toString('base64')) { res.writeHead(401); return res.end(); }
            const u = new URL(req.url, 'http://x');
            if (u.pathname === '/event') {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.write('data: {"type":"server.connected","properties":{}}\n\n');
                sse = res;
                return;
            }
            if (u.pathname === '/session' && req.method === 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id: 'ses_1', directory: u.searchParams.get('directory') })); }
            if (/\/prompt_async$/.test(u.pathname)) { res.writeHead(204); return res.end(); }
            if (/\/abort$/.test(u.pathname)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('true'); }
            if (/^\/permission\/.*\/reply$/.test(u.pathname)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('true'); }
            if (/\/message$/.test(u.pathname)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('[]'); }
            res.writeHead(404); res.end();
        });
    });
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, calls, port: srv.address().port, push: (o) => sse && sse.write(`data: ${JSON.stringify(o)}\n\n`), endSse: () => sse && sse.end() })));
}

function fakeSpawn(port, record) {
    return (bin, args, opts) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.pid = 4242; child.exitCode = null;
        child.kill = (sig) => { record.killed.push(sig); child.exitCode = 0; setImmediate(() => child.emit('exit', 0, sig)); return true; };
        record.spawned.push({ bin, args, opts });
        setTimeout(() => child.stdout.write(`Warning: something\nopencode server listening on http://127.0.0.1:${port}\n`), 10);
        return child;
    };
}

test('parseListening reads the url from opencode serve\'s first line', () => {
    assert.strictEqual(S.parseListening('opencode server listening on http://127.0.0.1:4096\n'), 'http://127.0.0.1:4096');
    assert.strictEqual(S.parseListening('Warning: x\n'), null);
});

test('start: opencode serve on 127.0.0.1, port 0, in the directory, with a random password in its env only', async (t) => {
    const fo = await fakeOpencode(); t.after(() => fo.srv.close());
    const rec = { spawned: [], killed: [] };
    const sv = new S.OcServe({ bin: '/x/opencode', cwd: '/work', env: { PATH: '/bin', OPENCODE_CONFIG_CONTENT: '{}' }, spawnImpl: fakeSpawn(fo.port, rec), password: 'pw-1' });
    const url = await sv.start();
    assert.strictEqual(url, `http://127.0.0.1:${fo.port}`);
    const sp = rec.spawned[0];
    assert.deepStrictEqual(sp.args, ['serve', '--port', '0', '--hostname', '127.0.0.1']);
    assert.strictEqual(sp.opts.cwd, '/work');
    assert.strictEqual(sp.opts.env.OPENCODE_SERVER_PASSWORD, 'pw-1');
    assert.strictEqual(sp.opts.env.OPENCODE_CONFIG_CONTENT, '{}');
    assert.ok(S.randomPassword().length >= 32);
    await sv.stop();
    assert.deepStrictEqual(rec.killed, ['SIGTERM']);
});

test('the calls a chat needs, each with basic auth and the directory', async (t) => {
    const fo = await fakeOpencode(); t.after(() => fo.srv.close());
    const rec = { spawned: [], killed: [] };
    const sv = new S.OcServe({ bin: 'opencode', cwd: '/work', env: {}, spawnImpl: fakeSpawn(fo.port, rec), password: 'pw-1' });
    await sv.start();
    const got = [];
    const close = sv.subscribe('/work', (e) => got.push(e));
    const ses = await sv.createSession('/work');
    assert.strictEqual(ses.id, 'ses_1');
    await sv.prompt('ses_1', '/work', 'hello', { variant: 'low' });
    await sv.prompt('ses_1', '/work', 'again', {});
    await sv.abort('ses_1', '/work');
    await sv.replyPermission('per_1', '/work', 'once');
    assert.deepStrictEqual(await sv.messages('ses_1', '/work'), []);
    await new Promise((r) => setTimeout(r, 50));
    fo.push({ type: 'session.idle', properties: { sessionID: 'ses_1' } });
    await new Promise((r) => setTimeout(r, 50));
    close();
    const byPath = (re) => fo.calls.filter((c) => re.test(c.url));
    assert.ok(fo.calls.every((c) => c.auth === 'Basic ' + Buffer.from('opencode:pw-1').toString('base64')));
    assert.ok(fo.calls.every((c) => c.url.includes('directory=%2Fwork')));
    const prompts = byPath(/prompt_async/);
    assert.deepStrictEqual(prompts[0].body, { parts: [{ type: 'text', text: 'hello' }], variant: 'low' });
    assert.deepStrictEqual(prompts[1].body, { parts: [{ type: 'text', text: 'again' }] });
    assert.strictEqual(byPath(/\/abort/)[0].method, 'POST');
    assert.deepStrictEqual(byPath(/permission\/per_1\/reply/)[0].body, { reply: 'once' });
    assert.deepStrictEqual(got.map((e) => e.type), ['server.connected', 'session.idle']);
    await sv.stop();
});

test('prompt_async sends configured model {providerID, modelID} from OPENCODE_CONFIG_CONTENT so switching context sizes works on existing sessions', async (t) => {
    const fo = await fakeOpencode(); t.after(() => fo.srv.close());
    const sv = new S.OcServe({
        bin: 'opencode', cwd: '/work',
        env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'lldash/lldash-256k' }) },
        spawnImpl: fakeSpawn(fo.port, { spawned: [], killed: [] }), password: 'pw-1',
    });
    await sv.start();
    await sv.prompt('ses_1', '/work', 'hi', { variant: 'high' });
    const req = fo.calls.find((c) => /prompt_async/.test(c.url));
    assert.deepStrictEqual(req.body.model, { providerID: 'lldash', modelID: 'lldash-256k' });
    assert.strictEqual(req.body.variant, 'high');
    await sv.stop();
});

test('a refused reply is an error that says so (a wrong password, a gone session)', async (t) => {
    const fo = await fakeOpencode(); t.after(() => fo.srv.close());
    const sv = new S.OcServe({ bin: 'opencode', cwd: '/work', env: {}, spawnImpl: fakeSpawn(fo.port, { spawned: [], killed: [] }), password: 'wrong' });
    await sv.start();
    await assert.rejects(sv.createSession('/work'), /401/);
    await sv.stop();
});

test('start fails clearly when opencode exits before it listens', async () => {
    const spawnImpl = () => {
        const child = new EventEmitter();
        child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
        setTimeout(() => { child.stderr.write('Error: bad config\n'); child.emit('exit', 1, null); }, 10);
        return child;
    };
    const sv = new S.OcServe({ bin: 'opencode', cwd: '/work', env: {}, spawnImpl, password: 'p' });
    await assert.rejects(sv.start(), /exited.*bad config/s);
});

test('abort rejects pending question and permission requests for the session before aborting the session', async (t) => {
    const calls = [];
    const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            const u = new URL(req.url, 'http://x');
            calls.push([req.method, u.pathname, body ? JSON.parse(body) : null]);
            res.writeHead(200, { 'content-type': 'application/json' });
            if (u.pathname === '/question' && req.method === 'GET') return res.end(JSON.stringify([{ id: 'q_1', sessionID: 'ses_1' }, { id: 'q_other', sessionID: 'ses_2' }]));
            if (u.pathname === '/permission' && req.method === 'GET') return res.end(JSON.stringify([{ id: 'p_1', sessionID: 'ses_1' }, { id: 'p_other', sessionID: 'ses_2' }]));
            res.end('true');
        });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const sv = new S.OcServe({ bin: 'opencode', cwd: '/work', env: {}, spawnImpl: fakeSpawn(srv.address().port, { spawned: [], killed: [] }), password: 'pw-1' });
    await sv.start();
    await sv.abort('ses_1', '/work');
    assert.deepStrictEqual(calls.filter(([m]) => m === 'POST'), [
        ['POST', '/question/q_1/reject', null],
        ['POST', '/permission/p_1/reply', { reply: 'reject' }],
        ['POST', '/session/ses_1/abort', null],
    ]);
    await sv.stop();
});
