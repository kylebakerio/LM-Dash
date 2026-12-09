'use strict';
// --- HIPFIRE AS A CHAT ENGINE (2026-11-27) ---
// Kyle: "youre telling me we ont have the ability to launch hipfire...? ... why is that, that should be fixed." hipfire
// (the MQ-quantised Qwen engine) came into the lab through the benchmark queue only: codebench's tools/hipfire_shim.py
// puts an OpenAI-compatible front on `hipfire serve` (model ids, max_tokens fitting, reasoning effort, the self-test,
// stopping its daemon), and the launcher never learned it. Now it is the launcher's third engine:
//
//   dashboard.config.json  "hipfireInstalls": [{ "home": "~/AI/hipfire-<commit>-home", "shim": "<path to hipfire_shim.py>",
//                                                "label": "optional" }]
//   home    a hipfire install's home: bin/hipfire, models.toml (its model tags and their weights), install.json (version)
//   shim    the OpenAI shim the queue serves hipfire through (the same file: a chat gets what a benchmark run got)
//
// The launch command is the shim's, as a queue item's: <shim> -m <weights> -c <ctx> --tag <tag> [--spec ..] [--kv-mode ..]
// -dev <card> --bin <home>/bin/hipfire; /api/start adds its own --port (8180-8199). The shim answers /health 200 only once
// hipfire has loaded and its self-test passed, which is how the dashboard knows it is ready (it prints no llama.cpp
// "model loaded" line). One `hipfire serve` per home: its serve.pid is the home's, so a launch from a home already
// serving (a queue lane's) is refused.
//
// installs(config, expand) -> [{ home, label, version, shim, bin, ok, problems, serving, models: [{tag, path, ok}] }]
// parseModels(text) -> [{tag, path}]      command(install, opts) -> {argv} | {error}      servingPid(home) -> pid | null
const fs = require('fs');
const path = require('path');

/** models.toml: each [models."<tag>"] section's path (sub-tables like .overrides.generation are skipped). */
function parseModels(text) {
    const out = [];
    let cur = null;
    for (const raw of String(text || '').split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const sec = /^\[models\."([^"]+)"\]$/.exec(line);
        if (sec) { cur = { tag: sec[1], path: null }; out.push(cur); continue; }
        if (line.startsWith('[')) { cur = null; continue; }   // a sub-table or another table
        const kv = /^path\s*=\s*"([^"]*)"/.exec(line);
        if (kv && cur) cur.path = kv[1];
    }
    return out;
}

/** The pid in a hipfire home's serve.pid while that process is a live hipfire (a stale file reads as none). */
function servingPid(home, { procRoot = '/proc' } = {}) {
    let pid;
    try { pid = Number(String(fs.readFileSync(path.join(home, 'serve.pid'), 'utf8')).trim()); } catch { return null; }
    if (!Number.isInteger(pid) || pid <= 1) return null;
    const raw = require('./procsafe').readCmdline(pid, { procRoot });   // bounded: a wedged server must not freeze the dashboard (2026-12-09)
    if (raw == null) return null;
    return /hipfire/.test(raw.replace(/\0/g, ' ')) ? pid : null;
}

function installs(config, expand = (p) => p, deps = {}) {
    const list = Array.isArray(config && config.hipfireInstalls) ? config.hipfireInstalls : [];
    return list.filter((i) => i && i.home).map((i) => {
        const home = expand(String(i.home));
        const shim = i.shim ? expand(String(i.shim)) : null;
        const bin = path.join(home, 'bin', 'hipfire');
        let version = null;
        try { const j = JSON.parse(fs.readFileSync(path.join(home, 'install.json'), 'utf8')); version = [j.ref, j.commit ? String(j.commit).slice(0, 10) : null].filter(Boolean).join(' '); } catch { /* none */ }
        let models = [];
        try { models = parseModels(fs.readFileSync(path.join(home, 'models.toml'), 'utf8')); } catch { /* none */ }
        models = models.map((m) => ({ ...m, ok: !!(m.path && fs.existsSync(m.path)) }));
        const problems = [];
        if (!fs.existsSync(bin)) problems.push(`no hipfire binary at ${bin}`);
        if (!shim) problems.push('no "shim" set for this install in dashboard.config.json hipfireInstalls');
        else if (!fs.existsSync(shim)) problems.push(`the shim is not at ${shim}`);
        if (!models.length) problems.push(`no models in ${path.join(home, 'models.toml')}`);
        const serving = (deps.servingPid || servingPid)(home);
        return { home, label: i.label || `hipfire ${version || path.basename(home)}`, version, shim, bin, ok: problems.length === 0, problems, serving, models };
    });
}

/** The launch command for one install and model: the shim's, as the queue runs it (minus --port: /api/start's). */
function command(inst, { tag, ctx, device, spec, kv } = {}) {
    if (!inst) return { error: 'no hipfire install picked' };
    if (!inst.ok) return { error: inst.problems.join('; ') };
    const m = (inst.models || []).find((x) => x.tag === tag);
    if (!m) return { error: `no model ${tag || '(none picked)'} in ${inst.home}/models.toml` };
    if (!m.path) return { error: `${tag} has no weights path in models.toml` };
    if (!m.ok) return { error: `${tag}'s weights are not at ${m.path}` };
    const c = Number(ctx);
    if (!Number.isInteger(c) || c < 512) return { error: 'a context of at least 512 tokens is required' };
    if (!/^(ROCm|CUDA|Vulkan)\d+$/.test(String(device || ''))) return { error: 'pick the card to run it on' };
    if (inst.serving) return { error: `this hipfire install is already serving (pid ${inst.serving}, a queue lane?): one hipfire serve per install` };
    const argv = [inst.shim, '-m', m.path, '-c', String(c), '--tag', tag];
    if (spec) argv.push('--spec', String(spec));
    if (kv) argv.push('--kv-mode', String(kv));
    argv.push('-dev', String(device), '--bin', inst.bin);
    return { argv };
}

/** Is this command a hipfire launch (the shim)? -> the home its --bin names, or null */
function homeOf(argv) {
    if (!argv || !argv.length || !/hipfire_shim\.py$/.test(path.basename(String(argv[0])))) return null;
    const i = argv.lastIndexOf('--bin');
    return i >= 0 && argv[i + 1] ? path.dirname(path.dirname(String(argv[i + 1]))) : null;
}

module.exports = { parseModels, servingPid, installs, command, homeOf };
