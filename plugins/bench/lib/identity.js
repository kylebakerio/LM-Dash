'use strict';
// The machine and build a request row ran on, from codebench's own implementation (harness/run.py machine_identity /
// build_identity), so the request log and codebench's runs can never disagree on what "the same machine" or "the
// same build" means. Moved from lib/db.js (2026-11-26). Cached: the machine once, a build per binary mtime.
const fs = require('fs');
const { execFileSync } = require('child_process');

function createIdentity({ harnessDir, warn = (m) => console.error(m) } = {}) {
    let machineCache;              // undefined = not asked yet, null = unavailable
    const buildCache = new Map();  // binary -> { key: "<mtime>", value }
    let warned = false;
    const warnOnce = (msg, err) => { if (!warned) { warned = true; warn(`[bench identity] ${msg}: ${err && err.message ? err.message : err}`); } };
    function py(expr) {
        const code = `import sys, json; sys.path.insert(0, ${JSON.stringify(harnessDir())}); import run as R; print(json.dumps(${expr}))`;
        return JSON.parse(execFileSync('python3', ['-c', code], { timeout: 20000, encoding: 'utf-8' }).trim() || 'null');
    }
    function machine() {
        if (machineCache !== undefined) return machineCache;
        try { machineCache = py('R.machine_identity()'); } catch (err) { warnOnce('machine_identity failed', err); machineCache = null; }
        return machineCache;
    }
    function build(binary) {
        if (!binary) return null;
        let key = '';
        try { key = String(fs.statSync(binary).mtimeMs); } catch { return null; }
        const hit = buildCache.get(binary);
        if (hit && hit.key === key) return hit.value;
        let value = null;
        try { value = py(`R.build_identity(${JSON.stringify(binary)})`); } catch (err) { warnOnce('build_identity failed', err); }
        buildCache.set(binary, { key, value });
        return value;
    }
    return { machine, build, forBinary: (binary) => ({ machine: machine(), build: build(binary) }) };
}
module.exports = { createIdentity };
