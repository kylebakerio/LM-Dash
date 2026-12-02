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
//   kit       the 8 GB kit's lldash-serve (2026-12-02): it starts the kit's PolyStrata / EXL3 models as llm-launch does;
//             only with its own flags (KIT_FLAGS), each followed by one value (the file checks those values itself)
//   runtime   a binary a queue lane was running when Chat took its card over (the take-over's /proc snapshot: what
//             already ran on this machine), registered by the bench plugin (ctx.allowLaunchBinary), with its config
// A Strata / Maya launcher runs what its config names, so its config is checked too (configOk below).
// Never a bare name (PATH), never a relative path. The arguments stay the user's, except the flags that make the engine
// write a file where the command says (--log-file: a prompt logged into ~/.bashrc is a shell; --slot-save-path).
// `force` / `allowUnavailable` answer the card and availability guards only; nothing widens this list.
const fs = require('fs');
const path = require('path');

// flags that write a file, serve a directory over the model's port, or let a request read local files, where the command says
const WRITE_FLAGS = ['--log-file', '--slot-save-path', '--path', '--media-path'];
const LOADER_ENV = /^(LD_|DYLD_)|^(PATH|PYTHONPATH|PYTHONSTARTUP|NODE_OPTIONS|BASH_ENV|ENV)$/;
// lldash-serve's flags: those with a value, and the switches (lib/simplelaunch.js kitLaunchArgs writes no other)
const KIT_FLAGS = new Set(['--model', '--ctx', '--port', '--draft', '--thinking']);
const KIT_SWITCHES = new Set(['--small-card']);
function kitArgsWhy(args) {
    for (let i = 0; i < args.length; i++) {
        const a = String(args[i]);
        if (KIT_SWITCHES.has(a)) continue;
        if (KIT_FLAGS.has(a) && i + 1 < args.length && !String(args[i + 1]).startsWith('--')) { i++; continue; }
        return `lldash-serve takes only ${[...KIT_FLAGS, ...KIT_SWITCHES].join(' ')} (not ${a})`;
    }
    return null;
}

function real(p) {
    if (typeof p !== 'string' || !p || !path.isAbsolute(p)) return null;
    try { return fs.realpathSync(p); } catch { return null; }
}

const inside = (p, dirs) => dirs.some((d) => p === d || p.startsWith(d + path.sep));

function createLaunchAllow({ sources }) {
    const runtime = new Set();
    const runtimeConfigs = new Set();

    // A Strata / Maya launcher runs what its config names (exe, env, log): the config must sit in an install's own
    // directory or the dashboard's derived-config dirs (written only from such bases: server4.js strataBaseOk), name an
    // engine inside an install, and set no loader variable. A lane's config registered at take-over passes as it ran.
    function configOk(file) {
        const r = real(file);
        if (!r || !/\.json$/i.test(r)) return 'a Strata / Maya launch needs its config file (.json) as the first argument';
        if (runtimeConfigs.has(r)) return null;
        const s = sources() || {};
        const dirs = (s.configDirs || []).map(real).filter(Boolean);
        if (!dirs.includes(path.dirname(r))) return `${file} is not a config of a Strata / Maya install (nor one the dashboard derived from one)`;
        let cfg;
        try { cfg = JSON.parse(fs.readFileSync(r, 'utf8')); } catch { return `${file} is not a readable config`; }
        const engines = (s.engineDirs || s.configDirs || []).map(real).filter(Boolean);
        const exe = cfg && cfg.exe ? real(String(cfg.exe)) : null;
        if (cfg && cfg.exe && (!exe || !inside(exe, engines))) return `${file} names an engine outside the Strata / Maya installs`;
        const env = cfg && cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [];
        const bad = env.find((k) => LOADER_ENV.test(k));
        if (bad) return `${file} sets ${bad}`;
        return null;
    }

    function allowed() {
        const s = sources() || {};
        const set = new Set();
        for (const k of ['builds', 'strata', 'maya', 'extra', 'kit']) for (const p of s[k] || []) { const r = real(p); if (r) set.add(r); }
        const kits = new Set();
        for (const p of s.kit || []) { const r = real(p); if (r) kits.add(r); }
        const launchers = new Set();
        for (const k of ['strata', 'maya']) for (const p of s[k] || []) { const r = real(p); if (r) launchers.add(r); }
        for (const p of runtime) { const r = real(p); if (r) set.add(r); }
        const shims = new Map();
        for (const h of s.hipfire || []) { const r = real(h && h.shim); if (r) { set.add(r); if (!shims.has(r)) shims.set(r, new Set()); const b = real(h.bin); if (b) shims.get(r).add(b); } }
        return { set, shims, launchers, kits };
    }

    // null when this command may start, else why not
    function check(command, args = []) {
        if (typeof command !== 'string' || !command) return 'no program to start';
        if (!path.isAbsolute(command)) return `"${command}" is not an absolute path: the launcher starts configured engines by their path`;
        const r = real(command);
        const { set, shims, launchers, kits } = allowed();
        if (!r || !set.has(r)) return `${command} is not an engine LL-Dash launches (a configured build, a Strata / Maya install's queue-serve.sh, a hipfire shim, or dashboard.config.json launchBinaries)`;
        if (shims.has(r)) {
            const i = args.lastIndexOf('--bin');
            const bin = i >= 0 ? real(String(args[i + 1] || '')) : null;
            if (!bin || !shims.get(r).has(bin)) return 'the hipfire shim starts only its own install\'s hipfire (--bin)';
        }
        if (launchers.has(r)) { const why = configOk(String(args[0] || '')); if (why) return why; }
        if (kits.has(r)) { const why = kitArgsWhy(args); if (why) return why; }
        for (const a of args) {
            const flag = String(a).split('=')[0];
            if (WRITE_FLAGS.includes(flag)) return `${flag} is not accepted from the launcher (it writes a file where the command says)`;
        }
        return null;
    }

    // a binary (and, for a Strata / Maya launcher, its config) a queue lane was running: the take-over's /proc snapshot.
    // Only the engines a take-over relaunches -- a llama-server or a queue-serve.sh, by name and by what the name really is
    // (realpath): never an interpreter (a lane run as `bash x.sh` or `python3 shim.py` would make bash / python3 startable).
    const RUNTIME_NAMES = new Set(['llama-server', 'queue-serve.sh']);
    function allowRuntime(p, config = null) {
        if (typeof p !== 'string' || !path.isAbsolute(p)) return;
        const r = real(p);
        if (!r || !RUNTIME_NAMES.has(path.basename(p)) || !RUNTIME_NAMES.has(path.basename(r))) return;
        runtime.add(p);
        const c = config && real(String(config));
        if (c) runtimeConfigs.add(c);
    }

    return { check, configOk, allowRuntime };
}

module.exports = { createLaunchAllow, WRITE_FLAGS };
