'use strict';
// What /api/start may run (lib/launchallow.js, 2026-12-02 security review): rawCommand ran ANY program as given, and
// force / allowUnavailable skipped both launch guards -- a shell for anyone past the tunnel password. Now only the
// engines LM-Dash launches: the configured llama-server builds and wrappers, the Strata and Maya installs' queue-serve.sh,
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
    for (const c of [m.build, m.wrapper, m.extra, path.join(m.root, 'link-to-build')]) assert.strictEqual(m.allow.check(c, ['-m', '/m/x.gguf']), null, c);
    // the Strata / Maya launchers are on the list too; what their config may be is the next tests'
    assert.match(String(m.allow.check(m.strata, ['/m/x.gguf'])), /config/);
    assert.strictEqual(m.allow.check(m.shim, ['-m', '/w', '--bin', m.hipBin]), null);
});

test('anything else is refused: a shell, a bare name on PATH, a relative path, an unknown file named llama-server', () => {
    const m = machine();
    for (const c of ['/bin/bash', 'bash', 'sh', './llama-server', 'llama-server', m.evil, path.join(m.root, 'nope/llama-server'), '', null]) {
        assert.match(String(m.allow.check(c, ['-c', 'id'])), /not an engine LM-Dash launches|absolute path|no program/, String(c));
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
    assert.match(m.allow.check(m.build, ['--path', '/home/u/.ssh']), /--path/, 'serves a directory over the model port');
    assert.match(m.allow.check(m.build, ['--media-path', '/home/u']), /--media-path/, 'lets a request read local files');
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
    assert.match(src, /allowLaunchBinary: \(binary, config\) => launchAllow\.allowRuntime\(binary, config\)/, 'the take-over registers the lane\'s binary (and config)');
    // a Strata / Maya base must be an install's own, wherever it is resolved (the start's structured path, the preview)
    assert.strictEqual((src.match(/const baseWhy = strataBaseOk\(/g) || []).length, 2);
    assert.strictEqual((src.match(/strataModel\.resolveLaunch\(/g) || []).length, 2);
});

// A Strata / Maya launcher runs whatever its config names (`exe`, `env`, `log`): the config is a second way to pick the
// program. Its config must sit in an install's own directory or the dashboard's derived-config dirs (written only from
// such bases), name an engine inside an install, and set no loader variable.
function strataWorld() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchallow-strata-'));
    const inst = path.join(root, 'Strata-1'); const derived = path.join(root, 'derived'); const elsewhere = path.join(root, 'elsewhere');
    for (const d of [inst, derived, elsewhere, path.join(inst, 'terminal', 'engine')]) fs.mkdirSync(d, { recursive: true });
    const script = path.join(inst, 'queue-serve.sh'); fs.writeFileSync(script, '#!/bin/sh\n', { mode: 0o755 });
    const exe = path.join(inst, 'terminal', 'engine', 'strata'); fs.writeFileSync(exe, '', { mode: 0o755 });
    const cfg = (dir, name, o) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify({ exe, args: [], cwd: path.join(inst, 'terminal'), ...o })); return f; };
    const allow = A.createLaunchAllow({ sources: () => ({ strata: [script], configDirs: [inst, derived], engineDirs: [inst] }) });
    return { root, inst, derived, elsewhere, script, exe, cfg, allow };
}

test('a Strata launch: its config in the install or the derived dir, naming the install\'s engine', () => {
    const w = strataWorld();
    assert.strictEqual(w.allow.check(w.script, [w.cfg(w.inst, 'strata-a.json'), '--port', '8095']), null);
    assert.strictEqual(w.allow.check(w.script, [w.cfg(w.derived, 'strata-a.derived.json')]), null);
    assert.match(String(w.allow.check(w.script, [w.cfg(w.elsewhere, 'strata-x.json')])), /config/);
    assert.match(String(w.allow.check(w.script, [w.cfg(w.inst, 'strata-evil.json', { exe: '/bin/sh' })])), /engine/);
    assert.match(String(w.allow.check(w.script, [w.cfg(w.derived, 'strata-env.json', { env: { LD_PRELOAD: '/tmp/x.so' } })])), /LD_PRELOAD/);
    assert.match(String(w.allow.check(w.script, [])), /config/);
    assert.strictEqual(w.allow.configOk(path.join(w.inst, 'strata-a.json')), null);
    assert.match(String(w.allow.configOk(w.cfg(w.elsewhere, 'strata-y.json'))), /config/);
});

test('a lane\'s Strata config registered at take-over is allowed with its launcher', () => {
    const w = strataWorld();
    const lane = w.cfg(w.elsewhere, 'strata-lane.json');
    assert.match(String(w.allow.check(w.script, [lane])), /config/);
    w.allow.allowRuntime(w.script, lane);
    assert.strictEqual(w.allow.check(w.script, [lane, '--port', '8190']), null);
});

test('a take-over registers only an engine: never an interpreter (bash, python ...) even if a lane ran one, nor a link to one', () => {
    const m = machine();
    const root = m.root;
    const mk = (rel, target) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); if (target) fs.symlinkSync(target, f); else fs.writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 }); return f; };
    for (const b of ['/bin/bash', '/usr/bin/python3', mk('lane/bin/node'), mk('lane2/llama-server', '/bin/sh')]) {
        m.allow.allowRuntime(b);
        assert.match(String(m.allow.check(b, ['-c', 'id'])), /not an engine/, b);
    }
    const ok = mk('lane3/build/bin/llama-server');
    m.allow.allowRuntime(ok);
    assert.strictEqual(m.allow.check(ok, ['-m', '/m/x.gguf']), null);
});

// The 8 GB kit's lmdash-serve (2026-12-02): LM-Dash's Simple launcher starts her PolyStrata / EXL3 models through it. That
// file is allowed by its exact path (the kit server4.js finds: launcher.kit, LMDASH_KIT_DIR, the llm-launch wrapper) --
// never the python it runs on, never another file of the kit, and only with lmdash-serve's own flags.
test('the kit\'s lmdash-serve starts, by its exact path and with its own flags only; its interpreter and the kit\'s other files do not', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchallow-kit-'));
    const mk = (rel) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '#!/usr/bin/env python3\n', { mode: 0o755 }); return f; };
    const serve = mk('kit/lmdash-serve');
    const other = mk('kit/llm-tune.py');
    const allow = A.createLaunchAllow({ sources: () => ({ kit: [serve] }) });
    assert.strictEqual(allow.check(serve, ['--model', '/m/Inkling.gguf', '--ctx', '131072', '--port', '8190', '--thinking', 'balanced']), null);
    assert.match(String(allow.check(serve, ['--model', '/m/x.gguf', '--ctx', '131072', '--port', '8190', '--exec', 'sh'])), /lmdash-serve takes/);
    assert.match(String(allow.check(serve, ['-c', 'import os'])), /lmdash-serve takes/);
    assert.match(String(allow.check(other, [])), /not an engine LM-Dash launches/);
    assert.match(String(allow.check('/usr/bin/python3', [serve, '--model', '/m/x.gguf'])), /not an engine LM-Dash launches/);
});
