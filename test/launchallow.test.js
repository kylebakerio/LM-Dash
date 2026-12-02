'use strict';
// What /api/start may run (lib/launchallow.js, 2026-12-02 security review): rawCommand ran ANY program as given, and
// force / allowUnavailable skipped both launch guards -- a shell for anyone past the tunnel password. Now only the
// engines LL-Dash launches: the configured llama-server builds and wrappers, the Strata and Maya installs' queue-serve.sh,
// the hipfire installs' shim (with its own --bin), dashboard.config.json launchBinaries, and a binary a queue lane was
// running when Chat took it over. Exact match after realpath; nothing on PATH, nothing relative; no file-writing flags.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../lib/launchallow.js');

function machine() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchallow-'));
    const mk = (rel) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 }); return f; };
    const build = mk('llama.cpp/build/bin/llama-server');
    const wrapper = mk('sweeps/wrap/x/llama-server');
    const strata = mk('Strata-1/queue-serve.sh');
    const maya = mk('maya-1/queue-serve.sh');
    const shim = mk('codebench/tools/hipfire_shim.py');
    const hipBin = mk('hipfire-home/bin/hipfire');
    const extra = mk('custom/engine');
    const lane = mk('avalon/build/bin/llama-server');
    const evil = mk('tmp/llama-server');
    fs.symlinkSync(build, path.join(root, 'link-to-build'));
    const allow = A.createLaunchAllow({ sources: () => ({ builds: [build, wrapper], strata: [strata], maya: [maya], hipfire: [{ shim, bin: hipBin }], extra: [extra] }) });
    return { root, build, wrapper, strata, maya, shim, hipBin, extra, lane, evil, allow };
}

test('the configured engines start; the same file through a link too (realpath)', () => {
    const m = machine();
    for (const c of [m.build, m.wrapper, m.strata, m.maya, m.extra, path.join(m.root, 'link-to-build')]) assert.strictEqual(m.allow.check(c, ['-m', '/m/x.gguf']), null, c);
    assert.strictEqual(m.allow.check(m.shim, ['-m', '/w', '--bin', m.hipBin]), null);
});

test('anything else is refused: a shell, a bare name on PATH, a relative path, an unknown file named llama-server', () => {
    const m = machine();
    for (const c of ['/bin/bash', 'bash', 'sh', './llama-server', 'llama-server', m.evil, path.join(m.root, 'nope/llama-server'), '', null]) {
        assert.match(String(m.allow.check(c, ['-c', 'id'])), /not an engine LL-Dash launches|absolute path|no program/, String(c));
    }
});

test('the hipfire shim runs only its own install\'s hipfire (--bin)', () => {
    const m = machine();
    assert.match(m.allow.check(m.shim, ['-m', '/w', '--bin', '/bin/sh']), /--bin/);
    assert.match(m.allow.check(m.shim, ['-m', '/w']), /--bin/);
});

test('flags that write files where the command says are refused (--log-file ~/.bashrc and a logged prompt is a shell)', () => {
    const m = machine();
    assert.match(m.allow.check(m.build, ['-m', '/m/x.gguf', '--log-file', '/home/u/.bashrc']), /--log-file/);
    assert.match(m.allow.check(m.build, ['--log-file=/x']), /--log-file/);
    assert.match(m.allow.check(m.build, ['--slot-save-path', '/home/u']), /--slot-save-path/);
    assert.strictEqual(m.allow.check(m.build, ['-m', '/m/x.gguf', '--port', '8123', '-c', '4096']), null);
});

test('a binary a queue lane was running (the take-over\'s snapshot) is allowed once it is registered', () => {
    const m = machine();
    assert.match(String(m.allow.check(m.lane, [])), /not an engine/);
    m.allow.allowRuntime(m.lane);
    assert.strictEqual(m.allow.check(m.lane, []), null);
    m.allow.allowRuntime('relative/llama-server');
    assert.match(String(m.allow.check('relative/llama-server', [])), /absolute path/);
});

test('the list follows the config: a build removed from it no longer starts', () => {
    const m = machine();
    let builds = [m.build];
    const allow = A.createLaunchAllow({ sources: () => ({ builds }) });
    assert.strictEqual(allow.check(m.build, []), null);
    builds = [];
    assert.match(String(allow.check(m.build, [])), /not an engine/);
});

test('server4.js /api/start: the check runs on the final command (after every port it adds), before the guards force / allowUnavailable skip, before the spawn', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const start = src.indexOf("req.url === '/api/start' && req.method === 'POST'");
    const seg = src.slice(start, src.indexOf('--- STOP SERVER ---', start));
    const iCheck = seg.indexOf('launchAllow.check(command, args)');
    assert.ok(iCheck > 0, 'checked');
    assert.ok(iCheck > seg.lastIndexOf("args = [...args, '--port'"), 'after the last change to the command');
    for (const later of ['if (!body.allowUnavailable)', 'if (!body.force)', 'spawnLlamaProcess(']) assert.ok(iCheck < seg.indexOf(later), later);
    assert.match(seg.slice(iCheck, iCheck + 400), /writeHead\(403/);
    assert.match(src, /allowLaunchBinary: \(binary\) => launchAllow\.allowRuntime\(binary\)/, 'the take-over registers the lane\'s binary');
});
