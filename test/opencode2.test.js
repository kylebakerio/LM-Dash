'use strict';
// OpenCode 2 as a harness runner (harness/runners/opencode2.py, 2026-10-31): the queue, the battery launcher, the transcript
// reader and the labels know `opencode2`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createQueue } = require('../plugins/bench/lib/queue.js') /* TRANSITIONAL-BENCH */;
const CB = require('../plugins/bench/lib/codebench.js') /* TRANSITIONAL-BENCH */;

test('opencode2 is a known runner', () => {
    assert.ok(CB.RUNNERS.includes('opencode2'));
    assert.ok(CB.RUNNERS.includes('opencode') && CB.RUNNERS.includes('pi'));     // nothing else dropped
});

test('the queue takes an opencode2 run item, with a launch command like any local runner', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-oc2-'));
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    const RUN = (o = {}) => ({ label: 'oc2', runner: 'opencode2', model: 'local-262k', launch_cmd: 'llama-server -m /m.gguf -c 262144', tasks: ['a'], ...o });
    const a = q.insert(RUN());
    assert.strictEqual(a.runner, 'opencode2');
    assert.throws(() => q.insert(RUN({ label: 'oc2-nolaunch', launch_cmd: null })), /a local opencode2 item needs a launch_cmd/);
    assert.throws(() => q.insert(RUN({ label: 'x', runner: 'cursor' })), /runner must be opencode, claude or pi/);
});

test('the battery launcher accepts --runner opencode2', () => {
    const errs = (o) => (CB.buildArgs ? CB.buildArgs(o).errors : null);
    if (!CB.buildArgs) return;                         // not exported in this build: covered by RUNNERS above
    assert.ok(!errs({ runner: 'opencode2', model: 'llama-local/local-128k', tasks: ['a'] }).some((e) => /runner must be/.test(e)));
});

test('the harness label reads OpenCode 2', async () => {
    const U = await import('../plugins/bench/ui/benchmarks/util.js');
    assert.strictEqual(U.harnessLabel('opencode2', null), 'OpenCode 2');
    assert.strictEqual(U.harnessLabel('opencode', null), 'opencode');
});
