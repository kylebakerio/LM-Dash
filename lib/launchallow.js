'use strict';
// What /api/start may run (2026-12-02, security review of the opencode branch). The launcher's raw command box is "the
// source of truth for what runs", and /api/start spawned its first word as given -- any program, `bash -c ...` too --
// with `force` and `allowUnavailable` skipping both launch guards: a shell for anyone past the tunnel's password.
//
// Now the program must be an engine LL-Dash launches, by exact match after realpath against a list built from the
// server's own config each time (sources()):
//   builds    dashboard.config.json llamaServerBuilds (llama-server binaries and the wrappers named llama-server)
//   strata    each Strata install's queue-serve.sh          maya   each Maya install's queue-serve.sh
//   hipfire   each hipfire install's shim -- and its --bin must be that install's hipfire (the shim runs --bin)
//   extra     dashboard.config.json launchBinaries (anything else Kyle wants the launcher to start)
//   runtime   a binary a queue lane was running when Chat took its card over (the take-over's /proc snapshot: what
//             already ran on this machine), registered by the bench plugin (ctx.allowLaunchBinary)
// Never a bare name (PATH), never a relative path. The arguments stay the user's, except the flags that make the engine
// write a file where the command says (--log-file: a prompt logged into ~/.bashrc is a shell; --slot-save-path).
// `force` / `allowUnavailable` answer the card and availability guards only; nothing widens this list.
const fs = require('fs');
const path = require('path');

const WRITE_FLAGS = ['--log-file', '--slot-save-path'];

function real(p) {
    if (typeof p !== 'string' || !p || !path.isAbsolute(p)) return null;
    try { return fs.realpathSync(p); } catch { return null; }
}

function createLaunchAllow({ sources }) {
    const runtime = new Set();

    function allowed() {
        const s = sources() || {};
        const set = new Set();
        for (const k of ['builds', 'strata', 'maya', 'extra']) for (const p of s[k] || []) { const r = real(p); if (r) set.add(r); }
        for (const p of runtime) { const r = real(p); if (r) set.add(r); }
        const shims = new Map();
        for (const h of s.hipfire || []) { const r = real(h && h.shim); if (r) { set.add(r); if (!shims.has(r)) shims.set(r, new Set()); const b = real(h.bin); if (b) shims.get(r).add(b); } }
        return { set, shims };
    }

    // null when this command may start, else why not
    function check(command, args = []) {
        if (typeof command !== 'string' || !command) return 'no program to start';
        if (!path.isAbsolute(command)) return `"${command}" is not an absolute path: the launcher starts configured engines by their path`;
        const r = real(command);
        const { set, shims } = allowed();
        if (!r || !set.has(r)) return `${command} is not an engine LL-Dash launches (a configured build, a Strata / Maya install's queue-serve.sh, a hipfire shim, or dashboard.config.json launchBinaries)`;
        if (shims.has(r)) {
            const i = args.lastIndexOf('--bin');
            const bin = i >= 0 ? real(String(args[i + 1] || '')) : null;
            if (!bin || !shims.get(r).has(bin)) return 'the hipfire shim starts only its own install\'s hipfire (--bin)';
        }
        for (const a of args) {
            const flag = String(a).split('=')[0];
            if (WRITE_FLAGS.includes(flag)) return `${flag} is not accepted from the launcher (it writes a file where the command says)`;
        }
        return null;
    }

    function allowRuntime(p) { if (typeof p === 'string' && path.isAbsolute(p)) runtime.add(p); }

    return { check, allowRuntime };
}

module.exports = { createLaunchAllow, WRITE_FLAGS };
