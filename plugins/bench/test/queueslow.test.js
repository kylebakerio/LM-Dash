'use strict';
// THE QUEUE TAB LOADED SLOWLY (12-10, Kyle's phone: 804 held + 27 queued items, blank card for a long time). Two server
// facts pinned here (the page's loading state and its lazy lists are in queueload.test.js):
//   - GET /api/queue was 3 MB of JSON sent as is (the held items' notes alone were 1 MB): it goes out compressed
//     (ctx.sendJsonCompressed: brotli / gzip), ~25x smaller
//   - the Lab header's "paused: ..." list named local-3060, the desktop lane retired since 10-12 (its runner is stopped, the
//     3060 runs as laptop-3060): a retired lane is named only while it has work
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createQueue } = require('../lib/queue');

function mk() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qslow-'));
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [path.join(dir, 'vars.env')] });
    return { q, dir };
}
const run = (lane, label, extra = {}) => ({ lane, kind: 'run', label, runner: 'opencode', model: 'local-128k', launch_cmd: '$STOCK -m /m/a.gguf -c 131072', tasks: ['t1'], ...extra });

test('counts(): a retired lane (local-3060) is not listed as paused while it has no work; a lane someone paused still is', () => {
    const { q, dir } = mk(); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    q.pauseLane('local-3060', true, { actor: 'dashboard', note: 'PAUSED: no RTX 3060 in this desktop since 10-12' });
    q.pauseLane('local-rocm1', true, { actor: 'lab-manager' });
    assert.deepEqual(q.counts().pausedLanes, ['local-rocm1']);
    // work on it (an item queued there) brings it back into the list: somebody queued something that cannot start
    q.insert(run('local-3060', 'stuck-on-retired-lane'));
    assert.deepEqual(q.counts().pausedLanes, ['local-3060', 'local-rocm1']);
});

test('GET /api/queue: sent compressed (ctx.sendJsonCompressed), not as plain JSON', async () => {
    const { q, dir } = mk(); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    q.insert(run('local-gpu', 'one', { notes: 'x'.repeat(2000) }));
    const routes = [];
    const ctx = { route: (r) => routes.push(r), parseBody: async () => '', topology: () => ({ signature: 'sig', gpus: [] }),
        sendJsonCompressed: (req, res, obj, headers) => { res.sent = { obj, headers }; } };
    require('../routes/queue')(ctx, { queue: () => q, refillTimer: () => ({}), aqCatalog: () => null });
    const route = routes.find((r) => r.path === '/api/queue');
    const res = { writeHead() { assert.fail('plain writeHead: the queue went out uncompressed'); }, end() { assert.fail('plain end'); } };
    await route.handle({ method: 'GET', url: '/api/queue?history=5', headers: {} }, res);
    assert.ok(res.sent, 'went through sendJsonCompressed');
    assert.equal(res.sent.obj.pending.length, 1);
    assert.equal(res.sent.headers['Cache-Control'], 'no-store');
});
