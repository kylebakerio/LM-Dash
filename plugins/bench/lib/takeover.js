'use strict';
// TAKING A LANE'S CARD FOR YOUR OWN USE (2026-11-27). Kyle: "It's now been months and I don't see this stopping any time
// soon, there are never a shortage of experiments to run, and so I never end up _using_ the damn thing. Let's have
// interactive show all the live lanes that are running and give us the ability to pause any of them and take the engine
// over for my own use. It should show what that lane is: what engine, what model, what context, etc."
//
// The Chat tab lists the engines the queue's lanes are running (the core's launch.lanes hook: records(), below), each
// with what it is (card, engine and build, model, context, KV, the task it is on) and what can be done with it:
//
//   take over   Kyle's standing rule for pre-empting a lane (2026-11-22: "default to pausing such tasks for continuance
//               later, not waiting on them"):
//                 1. the lane is paused AND its cards held (queue_lanes.held_devices, lib/queue.js holdLane), in one
//                    transaction, before anything is stopped: every runner treats held cards as busy (codebench
//                    queue_runner launch gating, probe_busy, card-handoff), so neither this lane nor local-gpu's two-card
//                    items start on them;
//                 2. the running item is told stop-now (the harness saves the in-flight task's session and patch) and
//                    waited for;
//                 3. codebench says what to queue (tools/pause_for_continuance.py --continuation: `<label>-cont`, the
//                    in-flight task continued from its saved session on the time it had left, and `<label>-rest`, the
//                    tasks it never started) and this queues them ahead of the lane's first pending item. The cap
//                    arithmetic is codebench's alone (ai-31, 11-27): the dashboard never re-derives it.
//               Before any of that, `plan` asks the same tool (--plan) for the in-flight task's time against its cap; a
//               task within 10 minutes of its cap is refused unless forced (2173 was stopped 4.5 min short and lost).
//   use in Chat THE DEFAULT (2026-11-27, Kyle: "i just dont understand why the original design wasnt to reuse the existing
//               server, restarting it just sounds pointless"). A runner that sees its item stopped for a take-over (its
//               lane held by 'takeover') stops the harness and the record-proxy but leaves the ENGINE running, and
//               publishes it in queue_lanes.handover_json ({pid, port, model, ctx, engine, launch_cmd}; codebench
//               queue_runner.py). Chat attaches to that port (ctx.attachEngine): no reload, any engine the lane ran --
//               llama-server, the hipfire shim, a laptop's (its port on this machine is the ssh forward) -- exactly as
//               the lane ran it (its context, KV, caps). Stop in Chat lets go of it; the runner stops it at give-back.
//   free        stop the kept engine (its pid, after checking its command line is the lane's) so the card takes a model
//               of Kyle's own from the launcher; the handover is forgotten.
//   load        (a runner that keeps no engine) relaunch what the lane was running, under the dashboard, on the held card: the server's own command line
//               (/proc/<pid>/cmdline, read at step 1, since the item's launch_cmd is not what ran: #3081's says
//               `-dev ROCm0` and runs on ROCm1 through HIP_VISIBLE_DEVICES=1) with the card named physically and the
//               visibility variables dropped, so the dashboard's busy-card guard reads the right card; the engine's
//               GGML_* / LLAMA_ARG_* variables go along as the launch's env; its own port (never 8080: local-gpu's
//               record-proxy). llama-server and Strata on this machine only: hipfire and the laptops' engines can be
//               paused, not relaunched here.
//   give back   unpause the lane and let its cards go -- only a lane this module still holds (paused_by 'takeover').
//               Also on its own after 30 minutes without Chat using its engine (Kyle, 11-27: "we need an auto give back if
//               30 minutes of inactivity pass"; dashboard.config.json bench.takeoverIdleMinutes): idle counts from the
//               later of the card being freed, the dashboard's engine starting, and Chat's last request or answer
//               (ctx.launchState().lastChatAt). The dashboard's own engine is stopped first when it is on the held card
//               (its -dev names one of them, or names none), so the lane never starts on top of it.
//               2026-12-07 (Kyle: the give-back "felt early" -- the clock ran from the model's last answer, 15:49 -> 16:19,
//               not from his reading and typing): Kyle on the Chat page counts too. The page pings presence() at most once
//               a minute, only after a real interaction there (typing, a tap, a scroll by hand; never for the page merely
//               being visible: an e-ink tablet left on Chat would hold the card for good), and "Keep 30 more min" (keep())
//               moves the give-back 30 minutes later, at most KEEP_MAX_MS (3 h) ahead of now. Both are kept on the take-over
//               (takeover.json), so they survive a restart like the rest of the idle clock.
//
// What a take-over is doing survives a dashboard restart (stateFile): a lane left "stopping" is waited for again.
//
// createTakeover(deps) -> { records(), plan(lane, {force}), start(lane, {force}), giveBack(lane), launch(lane), presence(),
//                            keep(lane), state() }
//   deps.queue        lib/queue.js createQueue() (holdLane, releaseLane, control, insert, freeLabel, open)
//   deps.readQueue    lib/queuestate.js read(): { running: {lane: item}, runtimes: {lane: runtime} }
//   deps.laneRecords  () -> the lanes module's last records (lib/lanes.js last()): card, engine, task, index, total
//   deps.runTool      async (args) -> codebench tools/pause_for_continuance.py's JSON
//   deps.stateFile    where the take-overs are kept
//   deps.procRead     (pid) -> {argv, env} | null (readProc below; tests stub it)
//   deps.allowLaunch  (binary) lets /api/start run the binary a lane was running (the core's ctx.allowLaunchBinary)
//   deps.freePort     async () -> a free port for the relaunch
//   deps.launchState  () -> the core's {ownServer, lastChatAt, startedAt, command, attached}; deps.stopEngine () stops
//                     our engine; deps.attachEngine (info) / deps.detachEngine (owner): Chat on an engine we did not start
//   deps.kill         (pid, signal) (process.kill; tests stub it)
//   deps.idleMs       () -> how long a taken-over card may sit unused before it is given back (default 30 min)
//   deps.keepMs, deps.keepMaxMs  what one "Keep N more min" adds (30 min) and how far ahead of now it may reach (3 h)
//   deps.pollMs, deps.waitMs, deps.idleCheckMs, deps.now, deps.log
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ACTOR = 'takeover';
const VIS = { HIP_VISIBLE_DEVICES: 'ROCm', ROCR_VISIBLE_DEVICES: 'ROCm', CUDA_VISIBLE_DEVICES: 'CUDA' };
const VIS_EXTRA = new Set(['GPU_DEVICE_ORDINAL']);
const PASS_ENV = /^(GGML_[A-Z0-9_]+|LLAMA_ARG_[A-Z0-9_]+)$/;
const DROP_ENV = new Set(['LLAMA_ARG_PORT', 'LLAMA_ARG_HOST']);
const PORT_RANGE = [8180, 8199];
const KEEP_MS = 30 * 60 * 1000;
const KEEP_MAX_MS = 3 * 60 * 60 * 1000;

// ------------------------------------------------------------------ reading what a lane runs
const lastFlag = (argv, names) => { let v = null; for (let i = 0; i < argv.length - 1; i++) if (names.includes(argv[i])) v = argv[i + 1]; return v; };

/** The model's name from its weights path: the file's name, without .gguf and a split's -00001-of-00033. */
function modelName(p) {
    if (!p) return null;
    return path.basename(String(p)).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '') || null;
}

/** The program a command line runs: past an interpreter (`/usr/bin/python3 tools/hipfire_shim.py ...` as /proc shows a
 *  script started through its #! line; the queue's launch_cmd names the script itself). */
const KNOWN_ENGINES = new Set(['llama.cpp', 'Strata', 'hipfire']);
const INTERPRETER = /(^|\/)(python3?(\.\d+)?|node|bash|sh)$/;
const programOf = (argv) => (argv && argv.length > 1 && INTERPRETER.test(String(argv[0])) ? argv[1] : (argv || [])[0]);

/** A llama.cpp fork a llama-server binary was built from (2026-11-27, Kyle: "Why does Avalon show as llama.cpp?"):
 *  the git origin of the source folder it sits in -- freriadoc/Avalon -> "Avalon"; ggml-org/llama.cpp (or no repo) ->
 *  null. The server itself does not say (its /props build_info is llama.cpp's: b12359-762a3dae8). Cached per folder. */
const forkCache = new Map();
/** A folder's git config: .git/config, or -- a worktree, whose .git is a file `gitdir: <repo>/.git/worktrees/<name>` --
 *  the main repository's (the worktree's commondir). Throws when the folder is not in a repository. */
function gitConfigOf(dir) {
    const dotgit = path.join(dir, '.git');
    if (fs.statSync(dotgit).isDirectory()) return path.join(dotgit, 'config');
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    if (!m) throw new Error('not a repository');
    const gitdir = path.resolve(dir, m[1].trim());
    let common = gitdir;
    try { common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
    return path.join(common, 'config');
}
function forkOf(binary) {
    let d = path.dirname(String(binary || ''));
    for (let i = 0; i < 6 && d && d !== path.dirname(d); i++, d = path.dirname(d)) {
        if (forkCache.has(d)) return forkCache.get(d);
        let cfg = null;
        try { cfg = fs.readFileSync(gitConfigOf(d), 'utf8'); } catch { continue; }
        const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg);
        const repo = m ? path.basename(m[1]).replace(/\.git$/, '') : null;
        const name = repo && !/^llama\.cpp$/i.test(repo) ? repo : null;
        forkCache.set(d, name);
        return name;
    }
    return null;
}

/** What an engine binary is, and whether Chat can relaunch it. */
function engineOf(binary) {
    const b = path.basename(String(binary || ''));
    const build = () => {
        let d = path.dirname(String(binary));
        while (['bin', 'build', 'Release', 'build-hip', 'build-cuda', 'build-vulkan'].includes(path.basename(d)) && d !== path.dirname(d)) d = path.dirname(d);
        return path.basename(d) || null;
    };
    if (b === 'llama-server') { const fork = forkOf(binary); return { engine: fork || 'llama.cpp', family: fork ? 'llama.cpp' : null, build: build(), where: 'here', launchable: true }; }
    if (b === 'queue-serve.sh') return { engine: 'Strata', build: path.basename(path.dirname(String(binary))) || null, where: 'here', launchable: true };
    if (/hipfire/i.test(b)) return { engine: 'hipfire', build: null, where: 'here', launchable: false, why: 'a hipfire engine: Chat launches llama-server and Strata' };
    if (/^laptop.*llama-server\.py$/.test(b)) return { engine: 'llama.cpp', build: null, where: 'remote', launchable: false, why: 'it runs on the laptop; Chat launches on this machine' };
    return { engine: b || 'unknown', build: null, where: 'here', launchable: false, why: `${b || 'this engine'} is not one Chat can launch` };
}

/** A process's command line and the environment that picks its card and tunes its engine (nothing else of it is read:
 *  an environment can hold keys). */
function readProc(pid, procRoot = '/proc') {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return null;
    try {
        // bounded: a model server (or a driver tearing it down) can hold the lock these two reads wait on (lib/procsafe.js, 12-09)
        const PS = require('../../../lib/procsafe');
        const cmdRaw = PS.readProcFile(Number(pid), 'cmdline', { procRoot }), envRaw = PS.readProcFile(Number(pid), 'environ', { procRoot });
        if (cmdRaw == null || envRaw == null) return null;
        const argv = cmdRaw.split('\0').filter((x, i, a) => x !== '' || i < a.length - 1);
        const env = {};
        for (const kv of envRaw.split('\0')) {
            const i = kv.indexOf('='); if (i <= 0) continue;
            const k = kv.slice(0, i);
            if (k in VIS || VIS_EXTRA.has(k) || PASS_ENV.test(k)) env[k] = kv.slice(i + 1);
        }
        return argv.length ? { argv, env } : null;
    } catch { return null; }
}

/** The command with its card named physically: `-dev ROCm0` under HIP_VISIBLE_DEVICES=1 is ROCm1. No -dev but a
 *  visibility variable: the cards it allows, as -dev. -> {argv} | {error} */
function physicalArgs(argv, env = {}) {
    const vis = {};
    for (const [k, kind] of Object.entries(VIS)) {
        const v = env[k];
        if (v == null || String(v).trim() === '' || vis[kind]) continue;
        const ids = String(v).split(',').map((s) => s.trim());
        if (!ids.every((x) => /^\d+$/.test(x))) return { error: `${k}=${v} names cards by something other than their number` };
        vis[kind] = ids;
    }
    if (env.GPU_DEVICE_ORDINAL != null && String(env.GPU_DEVICE_ORDINAL).trim() !== '') return { error: 'GPU_DEVICE_ORDINAL picks its card in a way the dashboard does not translate' };
    const out = argv.slice();
    let at = -1;
    for (let i = 0; i < out.length - 1; i++) if (out[i] === '-dev' || out[i] === '--device') at = i;
    if (at >= 0) {
        const mapped = [];
        for (const d of String(out[at + 1]).split(',')) {
            const m = /^(ROCm|CUDA)(\d+)$/.exec(d.trim());
            if (!m || !vis[m[1]]) { mapped.push(d.trim()); continue; }
            const phys = vis[m[1]][Number(m[2])];
            if (phys == null) return { error: `${d} is not one of the cards ${m[1] === 'ROCm' ? 'HIP_VISIBLE_DEVICES' : 'CUDA_VISIBLE_DEVICES'} allows` };
            mapped.push(m[1] + phys);
        }
        out[at + 1] = mapped.join(',');
    } else {
        const kinds = Object.keys(vis);
        if (kinds.length > 1) return { error: 'both ROCm and CUDA visibility variables are set' };
        if (kinds.length === 1) out.push('-dev', vis[kinds[0]].map((n) => kinds[0] + n).join(','));
    }
    return { argv: out };
}

/** One token as lib/cmdline.js tokenizeCommand reads it back (quotes group, no escapes). */
function quote(t) {
    const s = String(t);
    if (s !== '' && /^[\w@%+=:,./-]+$/.test(s)) return s;
    if (!s.includes("'")) return `'${s}'`;
    if (!s.includes('"')) return `"${s}"`;
    return null;   // both kinds of quote: not expressible
}

/** What "Load in Chat" sends /api/start: { ok, rawCommand, env, devices } | { ok: false, why } */
function relaunchCommand(argv, env = {}, { port } = {}) {
    if (!argv || !argv.length) return { ok: false, why: 'the lane\'s command line was not captured' };
    const e = engineOf(programOf(argv));
    if (!e.launchable) return { ok: false, why: e.why };
    let args;
    if (e.engine === 'Strata') {
        if (Object.keys(VIS).some((k) => env[k] != null && String(env[k]).trim() !== '')) return { ok: false, why: 'its card is picked by an environment variable the dashboard does not pass to Strata' };
        args = argv.slice();
    } else {
        const p = physicalArgs(argv, env);
        if (p.error) return { ok: false, why: p.error };
        args = p.argv;
    }
    // its own port: the lane's was the runner's (the record-proxy sits in front of it)
    const cleaned = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--port') { i++; continue; }
        if (/^--port=/.test(args[i])) continue;
        cleaned.push(args[i]);
    }
    if (!port) return { ok: false, why: 'no free port to start it on' };
    if (e.engine !== 'Strata') cleaned.push('--port', String(port));
    const toks = cleaned.map(quote);
    if (toks.some((t) => t == null)) return { ok: false, why: 'an argument holds both kinds of quote' };
    const passEnv = {};
    for (const [k, v] of Object.entries(env)) if (PASS_ENV.test(k) && !DROP_ENV.has(k)) passEnv[k] = String(v);
    return { ok: true, rawCommand: toks.join(' '), env: passEnv, engine: e.engine, port: e.engine === 'Strata' ? null : port };
}

/** A free TCP port on loopback in PORT_RANGE (8180-8199), skipping `avoid`. */
function freePort({ range = PORT_RANGE, avoid = [] } = {}) {
    const tryPort = (p) => new Promise((resolve) => {
        const s = net.createServer();
        s.once('error', () => resolve(false));
        s.listen({ port: p, host: '127.0.0.1' }, () => s.close(() => resolve(true)));
    });
    return (async () => {
        for (let p = range[0]; p <= range[1]; p++) if (!avoid.includes(p) && await tryPort(p)) return p;
        return null;
    })();
}

/** codebench tools/pause_for_continuance.py, read-only modes (--plan, --continuation), its JSON answer. */
function toolRunner({ codebenchRoot, python = 'python3', timeoutMs = 60000 } = {}) {
    return (args) => new Promise((resolve, reject) => {
        const root = typeof codebenchRoot === 'function' ? codebenchRoot() : codebenchRoot;
        const tool = path.join(root, 'tools', 'pause_for_continuance.py');
        if (!fs.existsSync(tool)) return reject(new Error(`codebench's tools/pause_for_continuance.py is not there yet (${tool})`));
        const p = spawn(python, [tool, ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`pause_for_continuance.py ${args.join(' ')} took over ${timeoutMs / 1000} s`)); }, timeoutMs);
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { err += d; });
        p.on('error', (e) => { clearTimeout(timer); reject(e); });
        p.on('close', (code) => {
            clearTimeout(timer);
            try { resolve(JSON.parse(out)); }
            catch { reject(new Error(`pause_for_continuance.py ${args.join(' ')} exited ${code}: ${(err || out).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`)); }
        });
    });
}

// ------------------------------------------------------------------ the take-overs
function createTakeover(deps) {
    const { queue, readQueue, laneRecords = () => [], runTool, stateFile } = deps;
    const experimentOf = deps.experimentOf || ((r) => require('./itemexperiment').experimentOf(r));   // the experiment of a running item (2026-12-10)
    const procRead = deps.procRead || ((pid) => readProc(pid));
    const getPort = deps.freePort || (() => freePort());
    const now = deps.now || (() => Date.now());
    const pollMs = deps.pollMs ?? 5000;
    const waitMs = deps.waitMs ?? 6 * 60 * 1000;
    const log = deps.log || (() => {});
    const launchState = deps.launchState || (() => ({}));
    const stopEngine = deps.stopEngine || (() => {});
    const attachEngine = deps.attachEngine || (() => { throw new Error('this dashboard cannot attach to an engine'); });
    const detachEngine = deps.detachEngine || (() => false);
    const kill = deps.kill || ((pid, sig) => process.kill(pid, sig));
    const owner = (lane) => `takeover:${lane}`;
    const inChat = (lane) => { const a = (launchState() || {}).attached; return !!(a && a.owner === owner(lane)); };
    /** The engine the lane's stopped item left running (queue_lanes.handover_json), while its process is alive. */
    const handoverOf = (lane) => {
        const l = queue.lanes().find((x) => x.lane === lane) || {};
        const h = l.handover;
        if (!h || !Number(h.port) || !Number(h.pid)) return null;
        try { kill(Number(h.pid), 0); } catch (err) { if (err && err.code === 'ESRCH') return null; }
        return h;
    };
    /** A pair/proxy server is not a model Chat can use (12-10 handoff C): the runner's dualdriver pair server, a
     *  record-proxy. Never attach to one -- the lane's action is to stop it (free()). */
    const pairEngine = (h) => /dualdriver|pair-server|record-proxy/i.test(`${(h && h.launch_cmd) || ''} ${(h && h.engine) || ''}`);
    const idleMs = () => { const v = typeof deps.idleMs === 'function' ? deps.idleMs() : deps.idleMs; return Number(v) > 0 ? Number(v) : 30 * 60 * 1000; };
    const keepMs = Number(deps.keepMs) > 0 ? Number(deps.keepMs) : KEEP_MS;
    const keepMaxMs = Number(deps.keepMaxMs) > 0 ? Number(deps.keepMaxMs) : KEEP_MAX_MS;
    const tokenize = deps.tokenize || ((str) => require('./core').lib('cmdline').tokenizeCommand(str));
    const iso = (t) => new Date(t).toISOString();

    let st = { lanes: {} };
    try { const j = stateFile ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null; if (j && j.lanes && typeof j.lanes === 'object') st = j; } catch { /* none yet */ }
    const save = () => {
        if (!stateFile) return;   // kept in memory only (no logs folder)
        try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile + '.tmp', JSON.stringify(st, null, 1)); fs.renameSync(stateFile + '.tmp', stateFile); }
        catch (err) { log(`[takeover] could not save ${stateFile}: ${err.message}`); }
    };

    const row = (id) => queue.open().prepare('SELECT * FROM queue_items WHERE id=?').get(Number(id));
    const jparse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
    /** The physical cards an item runs on: its CODEBENCH_DEVICES (what the runner gates on), else its lane's. */
    const itemDevices = (r, runtime) => {
        const env = jparse(r && r.env_json);
        if (env.CODEBENCH_DEVICES) return String(env.CODEBENCH_DEVICES).split(',').map((s) => s.trim()).filter(Boolean);
        return Array.isArray(runtime && runtime.devices) ? runtime.devices.map(String) : [];
    };
    /** What a lane's engine is, from what actually runs (else the item's launch command). */
    function describe(r, runtime, rec, snap) {
        const proc = snap || (r && r.server_pid ? procRead(r.server_pid) : null);
        const argv = proc ? proc.argv : tokenize(String((r && r.launch_cmd) || ''));
        const e = engineOf(programOf(argv));
        const ctxN = Number(lastFlag(argv, ['-c', '--ctx-size']));
        return {
            card: (rec && rec.gpu) || (runtime && runtime.gpu) || null,
            // what the binary is, when it is one we know (hipfire's shim answers the lanes module's probe as llama.cpp
            // would: Kyle's screenshot 11-27 showed local-gpu's hipfire as "llama"); else what the probe found
            where: e.where, engine: KNOWN_ENGINES.has(e.engine) || e.family ? e.engine : ((rec && rec.engine) || e.engine), family: e.family || null, build: e.build,
            model: modelName(lastFlag(argv, ['-m', '--model'])) || (r && r.model) || null,
            ctx: Number.isFinite(ctxN) && ctxN > 0 ? ctxN : null,
            kv: lastFlag(argv, ['-ctk', '--cache-type-k']) || null,
            launchable: e.launchable, why: e.why || null,
        };
    }

    function actionsFor(lane, state, d) {
        if (state === 'running') return [{ id: 'takeover', label: 'Pause & take over', style: 'primary', plan: `/api/lanes/takeover/plan?lane=${encodeURIComponent(lane)}`, post: '/api/lanes/takeover', body: { lane } }];
        if (state === 'stopping') return [];
        const out = [];
        const q = encodeURIComponent(lane);
        const kept = state === 'yours' ? handoverOf(lane) : null;
        if (kept && !inChat(lane)) {
            // a pair/proxy engine is not usable in Chat (12-10 handoff C): lead with stopping it, not "Use in Chat"
            if (pairEngine(kept)) {
                out.push({ id: 'free', label: `Stop the leftover ${kept.label || 'pair'} engine`, style: 'primary', post: '/api/lanes/takeover/free', body: { lane },
                    confirm: `Stop the leftover pair/proxy engine from ${kept.label || `item ${kept.item_id}`} on ${(d.devices || []).join(', ') || 'its card'}? It is not a model Chat can use.` });
            } else {
                out.push({ id: 'use', label: 'Use in Chat', style: 'primary', post: '/api/lanes/takeover/attach', body: { lane } });
                out.push({ id: 'free', label: 'Stop its engine (to load my own)', post: '/api/lanes/takeover/free', body: { lane },
                    confirm: `Stop the ${d.model || 'lane\'s'} engine on ${(d.devices || []).join(', ') || 'its card'}? The card stays yours, empty, for a model you load yourself.` });
            }
        } else if (state === 'yours' && !kept && d.launchable) {
            out.push({ id: 'load', label: 'Load in Chat', style: 'primary', launch: `/api/lanes/takeover/launch?lane=${q}` });
        }
        // single "Give card back" action: stops the dashboard's model (and releases :8080) BEFORE resuming the lane
        out.push({ id: 'giveback', label: 'Give card back', post: '/api/lanes/giveback', body: { lane }, stopOwn: !inChat(lane) });
        return out;
    }

    /** The Chat tab's list (the launch.lanes hook): one record per lane running an engine, and per lane taken over. */
    function records() {
        const q = readQueue() || {};
        const recs = new Map((laneRecords() || []).map((l) => [l.lane, l]));
        const out = [];
        const seen = new Set();
        for (const [lane, item] of Object.entries(q.running || {})) {
            if (st.lanes[lane]) continue;   // listed below, as the take-over it is
            const runtime = (q.runtimes || {})[lane] || {};
            const r = row(item.id);
            if (!r || r.kind !== 'run') continue;
            if (!r.server_pid && !runtime.server_port) continue;   // no engine of its own (the cloud lane)
            const rec = recs.get(lane);
            const d = describe(r, runtime, rec);
            seen.add(lane);
            out.push({
                id: lane, lane, ...d, devices: itemDevices(r, runtime), item: { id: r.id, label: r.label }, experiment: experimentOf(r),
                task: rec && rec.task ? { name: rec.task, index: rec.index ?? null, total: rec.total ?? null, startedAt: rec.taskStartedAt || null, capS: rec.capS || null } : null,
                phase: (rec && rec.phase) || null, state: 'running', since: r.started_at || null,
                actions: actionsFor(lane, 'running', d),
            });
        }
        for (const t of Object.values(st.lanes)) {
            if (seen.has(t.lane)) continue;
            seen.add(t.lane);
            const kept = t.phase === 'free' ? handoverOf(t.lane) : null;
            const d = { ...(t.describe || {}), devices: t.devices || [] };
            out.push({
                id: t.lane, lane: t.lane, ...d, item: { id: t.itemId, label: t.label },
                kept: kept ? { port: Number(kept.port), engine: kept.engine || d.engine || null, pair: pairEngine(kept) } : null, inChat: inChat(t.lane),
                task: null, state: t.phase === 'free' ? 'yours' : t.phase, since: t.at, error: t.error || null,
                giveBackAt: t.phase === 'free' ? iso(dueAt(t)) : null, idleMinutes: Math.round(idleMs() / 60000),
                queued: t.queued || [], actions: actionsFor(t.lane, t.phase === 'free' ? 'yours' : t.phase, d),
                // the Chat page's give-back line (the core's ui/takeoverclock/): its "Keep 30 more min", and where it says
                // Kyle is there (docs/plugins.md "Lane actions")
                ...(t.phase === 'free' ? {
                    keep: { post: '/api/lanes/takeover/keep', body: { lane: t.lane }, minutes: Math.round(keepMs / 60000), maxAheadMinutes: Math.round(keepMaxMs / 60000) },
                    presence: { post: '/api/lanes/takeover/presence' },
                } : {}),
            });
        }
        // A paused lane whose card or :8080 proxy is held by the dashboard's own running model (e.g. local-gpu paused
        // for the Lab manager without going through take-over): offer the same single "Give card back" action.
        const ls = launchState() || {};
        if (ls.ownServer) {
            const ownArgv = tokenize(String(ls.command || ''));
            const ownModel = modelName(lastFlag(ownArgv, ['-m', '--model'])) || null;
            const ownDev = lastFlag(ownArgv, ['-dev', '--device']);
            const ownDevices = ownDev ? String(ownDev).split(',').map((s) => s.trim()).filter(Boolean) : [];
            for (const l of queue.lanes()) {
                if (seen.has(l.lane)) continue;
                const rt = (q.runtimes || {})[l.lane] || jparse(l.runtime_json) || {};
                if (!ownModelBlocks(l, rt)) continue;
                seen.add(l.lane);
                const rec = recs.get(l.lane);
                const devs = Array.isArray(rt.devices) && rt.devices.length ? rt.devices.map(String) : ownDevices;
                out.push({
                    id: l.lane, lane: l.lane, card: (rec && rec.gpu) || rt.gpu || null, where: 'here',
                    engine: engineOf(programOf(ownArgv)).engine, model: ownModel || 'Chat model',
                    devices: devs, item: null, kept: null, inChat: false, task: null, state: 'yours',
                    since: l.paused_at || (ls.startedAt ? iso(ls.startedAt) : null), error: null,
                    giveBackAt: null, queued: [],
                    actions: [{ id: 'giveback', label: 'Give card back', style: 'primary', post: '/api/lanes/giveback', body: { lane: l.lane }, stopOwn: true }],
                });
            }
        }
        return out.sort((a, b) => String(a.lane).localeCompare(String(b.lane)));
    }

    const runningRow = (lane) => {
        const item = ((readQueue() || {}).running || {})[lane];
        const r = item ? row(item.id) : null;
        return r && r.status === 'running' && r.kind === 'run' ? r : null;
    };

    /** What a take-over would do, in words for the confirm step. Read-only. */
    async function plan(lane, { force = false } = {}) {
        if (st.lanes[lane]) return { ok: false, refused: `${lane} is already taken over`, lines: [] };
        const r = runningRow(lane);
        if (!r) return { ok: false, refused: `nothing is running on ${lane}`, lines: [] };
        const q = readQueue() || {};
        const runtime = (q.runtimes || {})[lane] || {};
        let p;
        try { p = await runTool(['--item', String(r.id), '--json', '--plan', ...(force ? ['--force'] : [])]); }
        catch (err) { return { ok: false, refused: err.message, lines: [] }; }
        // the cards to hold: the item's CODEBENCH_DEVICES, else its lane's runtime devices, else the tool's `devices` --
        // the runner's own gating set (ai-31, 11-27: a local-gpu item without the variable has neither of the first two)
        let devices = itemDevices(r, runtime);
        if (!devices.length && Array.isArray(p.devices)) devices = p.devices.map(String).filter(Boolean);
        const d = describe(r, runtime, (laneRecords() || []).find((l) => l.lane === lane));
        const mins = (s) => `${Math.round(Number(s) / 60)} min`;
        const lines = [];
        // session_basis (codebench): saved = a session is on disk; expected = the harness will save one at the stop; none
        if (p.task) lines.push(`${p.task.name} has run ${mins(p.task.elapsed_s)} of its ${mins(p.task.cap_s)}; it is stopped now and ${p.session_saved === false || p.session_basis === 'none' ? 'starts over later (it has no saved session to continue from)' : 'continues later from where it was'}.`);
        if (Array.isArray(p.untouched) && p.untouched.length) lines.push(`${p.untouched.length} task${p.untouched.length === 1 ? '' : 's'} not started yet go back in the queue.`);
        lines.push(`Both are queued at the front of ${lane}, which stays paused until you give it back.`);
        lines.push(devices.length ? `${devices.join(', ')} stays reserved for you: no lane starts on ${devices.length === 1 ? 'it' : 'them'}.` : 'Which card it uses is not known: nothing can be reserved.');
        lines.push(`Its engine stays loaded: "Use in Chat" talks to ${d.model || 'it'} as the lane ran it, with no reload.`);
        const refused = p.refused || (p.ok === false ? (p.error || 'codebench could not plan it') : null) || (devices.length ? null : 'which card it uses is not known');
        return { ok: !refused, refused: refused || null, canForce: !!p.refused && /cap/i.test(String(p.refused)), lines, lane, item: { id: r.id, label: r.label }, devices, plan: p };
    }

    /** Pause, hold its cards, stop its item; the continuation is queued once it has stopped (in the background). */
    async function start(lane, { force = false } = {}) {
        const pl = await plan(lane, { force });
        if (!pl.ok) return { ok: false, refused: pl.refused, canForce: pl.canForce };
        const r = runningRow(lane);
        if (!r || r.id !== pl.item.id) return { ok: false, refused: 'the running item changed meanwhile: look again' };
        const runtime = ((readQueue() || {}).runtimes || {})[lane] || {};
        const snap = r.server_pid ? procRead(r.server_pid) : null;   // what actually runs, before it is stopped
        const d = describe(r, runtime, (laneRecords() || []).find((l) => l.lane === lane), snap);
        queue.holdLane(lane, pl.devices, { actor: ACTOR, note: `taken over for Chat at ${iso(now())} (#${r.id} paused for continuance)` });
        st.lanes[lane] = { lane, itemId: r.id, label: r.label, at: iso(now()), phase: 'stopping', devices: pl.devices, describe: d, snapshot: snap, queued: [] };
        save();
        try { queue.control(r.id, 'stop-now', { actor: ACTOR }); }
        catch (err) { st.lanes[lane] = { ...st.lanes[lane], phase: 'error', error: `stop-now: ${err.message}` }; save(); return { ok: false, refused: err.message }; }
        follow(lane);
        return { ok: true, phase: 'stopping', lane };
    }

    /** Hold a lane whose card runs nothing right now, for Kyle (12-09: one kind of hold, for any chat -- the Lab manager's
     *  "Chat now" on an idle lane): paused and its cards held at once, nothing to stop, nothing queued; a take-over like
     *  any other from then on (its idle give-back, Keep 30 more min, Give card back). */
    function holdIdle(lane, devices) {
        if (st.lanes[lane]) return { ok: true, already: true };
        if (runningRow(lane)) return { ok: false, refused: `${lane} is running an item: take it over instead` };
        const devs = (Array.isArray(devices) ? devices : []).map(String).filter(Boolean);
        if (!devs.length) return { ok: false, refused: `no cards known for ${lane}` };
        queue.holdLane(lane, devs, { actor: ACTOR, note: `held for Kyle at ${iso(now())} (nothing was running)` });
        st.lanes[lane] = { lane, itemId: null, label: null, at: iso(now()), phase: 'free', devices: devs, describe: { devices: devs }, snapshot: null, queued: [], freedAt: iso(now()) };
        save();
        return { ok: true };
    }

    const following = new Set();
    /** Wait for the stopped item to end, then queue what codebench says it left. */
    function follow(lane) {
        if (following.has(lane)) return;
        following.add(lane);
        const t0 = now();
        const tick = async () => {
            const t = st.lanes[lane];
            if (!t || t.phase !== 'stopping') { following.delete(lane); return; }
            const r = row(t.itemId);
            if (r && r.status === 'running') {
                if (now() - t0 < waitMs) { setTimeout(tick, pollMs).unref?.(); return; }
                st.lanes[lane] = { ...t, phase: 'error', error: `#${t.itemId} is still running ${Math.round(waitMs / 60000)} min after stop-now: look at it by hand` };
                save(); following.delete(lane); return;
            }
            try {
                const c = await runTool(['--item', String(t.itemId), '--json', '--continuation']);
                if (!c || c.ok === false) throw new Error((c && c.error) || 'no continuation');
                const before = (queue.open().prepare("SELECT id FROM queue_items WHERE lane=? AND status='pending' ORDER BY position, id LIMIT 1").get(lane) || {}).id;
                const queued = [];
                const src = row(t.itemId) || {};
                for (const it of c.items || []) {
                    // the tool's `kind` says which half it is (cont | rest); the queue row's kind is a run, like its source
                    const { kind: half, ...rest } = it;
                    const fields = { ...rest, kind: 'run', label: queue.freeLabel(it.label) };
                    for (const f of ['lane', 'runner', 'model', 'launch_cmd', 'record', 'created_by']) if (fields[f] == null && src[f] != null) fields[f] = src[f];
                    const ins = queue.insert(fields, { actor: ACTOR, createdBy: fields.created_by, before });
                    queued.push({ id: ins.id, label: ins.label, half: half || null, tasks: ins.tasks || it.tasks || [] });
                }
                st.lanes[lane] = { ...st.lanes[lane], phase: 'free', queued, freedAt: iso(now()) };
            } catch (err) {
                // card-handoff stands down for a pause-for-continuance stop, so nothing else queues this: say so
                st.lanes[lane] = { ...st.lanes[lane], phase: 'error', error: `queueing the continuation: ${err.message}. The rest of #${t.itemId}'s work is NOT queued; codebench's tools/pause_for_continuance.py --item ${t.itemId} can queue it by hand. The card stays reserved until you give it back.` };
            }
            save();
            following.delete(lane);
        };
        setTimeout(tick, Math.min(pollMs, 1000)).unref?.();
    }

    /** "Load in Chat": the command and env to start, on a free port -- only while the lane is still held for Kyle and no
     *  queue item is on its cards. */
    async function launch(lane) {
        const t = st.lanes[lane];
        if (!t || t.phase !== 'free') return { ok: false, why: t ? `the take-over is ${t.phase}` : `${lane} is not taken over` };
        const held = (queue.lanes().find((l) => l.lane === lane) || {});
        if (!held.paused || held.paused_by !== ACTOR) return { ok: false, why: `${lane} was resumed since: its cards are the queue's again` };
        const q = readQueue() || {};
        const clash = Object.entries(q.running || {}).find(([l, it]) => l !== lane && itemDevices(row(it.id), (q.runtimes || {})[l]).some((d) => (t.devices || []).includes(d)));
        if (clash) return { ok: false, why: `queue item #${clash[1].id} on ${clash[0]} is using ${t.devices.join(', ')}` };
        const port = await getPort();
        const snap = t.snapshot || null;
        if (!snap) return { ok: false, why: 'the lane\'s command line was not captured when it was stopped' };
        // loopback: false -- the dashboard's 8080 bridge must not take 8080 from local-gpu's record-proxy between its items
        const r = relaunchCommand(snap.argv, snap.env, { port });
        // /api/start runs only the engines LM-Dash launches (lib/launchallow.js): the binary this lane was running, read
        // from /proc when it was stopped, is one -- whether or not it is a configured build
        if (r.ok && deps.allowLaunch) deps.allowLaunch(String(snap.argv[0]), r.engine === 'Strata' ? String(snap.argv[1] || '') || null : null);
        return { ...r, loopback: false, devices: t.devices, model: (t.describe || {}).model || null };
    }

    /** Chat uses the engine the lane's item left running: no reload. */
    function attach(lane) {
        const t = st.lanes[lane];
        if (!t || t.phase !== 'free') return { ok: false, reason: t ? `the take-over is ${t.phase}` : `${lane} is not taken over` };
        const h = handoverOf(lane);
        if (!h) return { ok: false, reason: 'the lane left no engine running (its runner stopped it, or it has exited)' };
        if (pairEngine(h)) {
            return { ok: false, reason: `leftover pair/proxy engine from ${h.label || `item ${h.item_id}`} -- not a model Chat can use; stop it instead` };
        }
        const d = t.describe || {};
        try {
            attachEngine({ port: Number(h.port), pid: Number(h.pid), model: h.model || d.model || null, modelPath: null, ctx: Number(h.ctx) || d.ctx || null,
                engine: h.engine || d.engine || null, command: h.launch_cmd || null, owner: owner(lane), label: `${lane} · ${d.card || (t.devices || []).join(', ')}` });
        } catch (err) { return { ok: false, reason: err.message }; }
        return { ok: true, port: Number(h.port) };
    }

    /** Stop the kept engine so the card is empty for Kyle's own model: its pid, only if its command line is still the
     *  lane's (a pid can be reused). The take-over stays: the card is still held. */
    async function free(lane) {
        const t = st.lanes[lane];
        if (!t || t.phase !== 'free') return { ok: false, reason: t ? `the take-over is ${t.phase}` : `${lane} is not taken over` };
        const h = handoverOf(lane);
        if (!h) { queue.clearHandover(lane, null, { actor: ACTOR }); return { ok: true, note: 'no engine was running' }; }
        const proc = procRead(Number(h.pid));
        const want = tokenize(String(h.launch_cmd || ''));
        const argv = proc ? proc.argv : [];
        const same = want.length > 1 && want.every((tok, i) => tok === argv[i] || (i === 0 && path.basename(tok) === path.basename(argv[0] || '')))
            || (want.length && argv.slice(1).join(' ').includes(want.slice(1).join(' ')));
        if (!same) return { ok: false, reason: `process ${h.pid} is not the lane's engine any more: not stopped` };
        if (inChat(lane)) detachEngine(owner(lane));
        try { kill(Number(h.pid), 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return { ok: false, reason: err.message }; }
        for (let i = 0; i < 40; i++) {   // up to 20 s (hipfire's shim stops its daemon first)
            try { kill(Number(h.pid), 0); } catch { break; }
            await new Promise((r) => setTimeout(r, deps.freePollMs ?? 500));
            if (i === 30) { try { kill(Number(h.pid), 'SIGKILL'); } catch { /* gone */ } }
        }
        queue.clearHandover(lane, h.pid, { actor: ACTOR });
        return { ok: true };
    }

    function giveBack(lane) {
        const t = st.lanes[lane];
        if (t && t.phase === 'stopping') return { ok: false, reason: 'it is still stopping: wait for the continuation to be queued' };
        if (inChat(lane)) detachEngine(owner(lane));
        const r = queue.releaseLane(lane, { actor: ACTOR });
        if (t) { delete st.lanes[lane]; save(); }
        if (r.ok) return { ok: true };
        // resumed (or paused) by someone else since: there is nothing left to give back; the take-over is forgotten
        return t ? { ok: true, note: `${r.reason}; the lane was left as it is` } : { ok: false, reason: r.reason };
    }

    /** Whether the dashboard's own running model blocks this paused lane (same card, or actually on :8080). */
    function ownModelBlocks(l, runtime = null) {
        const ls = launchState() || {};
        if (!ls.ownServer) return false;
        if (!l || !l.paused || l.lane === CHAT_LANE || l.lane === 'cloud' || l.runner_state === 'stopped') return false;
        const rt = runtime || ((readQueue() || {}).runtimes || {})[l.lane] || jparse(l.runtime_json) || {};
        const pm = String(ls.command || '').match(/--port[ =](\d+)/);
        const ownPort = pm ? Number(pm[1]) : null;
        if (Number(rt.proxy_port) === 8080 && ownPort === 8080) return true;
        const devs = Array.isArray(rt.devices) && rt.devices.length ? rt.devices.map(String).filter(Boolean)
            : (l.lane === 'local-gpu' ? ['ROCm0'] : []);
        return devs.length > 0 && ownOn(devs);
    }

    /** Single "Give card back" action: ALWAYS stops the dashboard's own model (and waits for it + :8080 to close)
     *  BEFORE resuming `lane`. Works for both taken-over lanes and lanes paused manually while Chat runs a model. */
    async function handBack(lane, { stopModel = true } = {}) {
        const t = st.lanes[lane];
        if (t && t.phase === 'stopping') return { ok: false, reason: 'it is still stopping: wait for the continuation to be queued' };
        let stoppedModel = false;
        if (inChat(lane)) {
            detachEngine(owner(lane));
            stoppedModel = true;
        } else if (stopModel && (launchState() || {}).ownServer) {
            await stopEngine();
            stoppedModel = true;
        }
        const note = stoppedModel ? 'card given back after stopping Chat model' : 'card given back';
        if (t) {
            const r = queue.releaseLane(lane, { actor: ACTOR, note });
            delete st.lanes[lane];
            save();
            if (r.ok) return { ok: true, lane, stoppedModel, resumed: true };
            const cur = queue.lanes().find((l) => l.lane === lane);
            if (cur && cur.paused) {
                queue.pauseLane(lane, false, { actor: 'dashboard', note });
                return { ok: true, lane, stoppedModel, resumed: true };
            }
            return { ok: true, lane, stoppedModel, resumed: false, note: `${r.reason}; the lane was left as it is` };
        }
        const cur = queue.lanes().find((l) => l.lane === lane);
        if (!cur) return { ok: false, reason: `no lane ${lane}` };
        if (!cur.paused) return { ok: true, lane, stoppedModel, resumed: false, note: 'the lane is already running' };
        if (cur.paused_by === ACTOR) queue.releaseLane(lane, { actor: ACTOR, note });
        else queue.pauseLane(lane, false, { actor: 'dashboard', note });
        return { ok: true, lane, stoppedModel, resumed: true };
    }

    // ---- the idle give-back
    const at = (x) => { const v = typeof x === 'number' ? x : Date.parse(x || ''); return Number.isFinite(v) ? v : 0; };
    /** When this taken-over card was last in use: freed, our engine started, Chat's last request or answer -- or the last
     *  use seen before a dashboard restart (t.activeAt: lastChatAt lives in memory only, so after a restart every
     *  take-over older than the idle limit went back on the first tick, its engine still loading). */
    function idleSince(t) {
        const ls = launchState() || {};
        return Math.max(at(t.freedAt || t.at), at(ls.lastChatAt), at(t.activeAt), (ls.ownServer || ls.attached) ? at(ls.startedAt) : 0);
    }
    /** When it goes back: idle for idleMs since its last use, and not before a "Keep N more min" (t.keepUntil). The one
     *  rule for both the time the page shows (records().giveBackAt) and the give-back itself (checkIdle). */
    const dueAt = (t) => Math.max(idleSince(t) + idleMs(), at(t.keepUntil));
    /** Kyle is on the Chat page (2026-12-07): its presence ping, sent only after a real interaction there. Counts as use
     *  of every card taken over for Chat (t.activeAt, kept in takeover.json). -> {ok, lanes: [{lane, giveBackAt}]} */
    function presence() {
        const out = [];
        for (const t of Object.values(st.lanes)) {
            if (t.phase !== 'free') continue;
            t.activeAt = Math.max(at(t.activeAt), now());
            out.push({ lane: t.lane, giveBackAt: iso(dueAt(t)) });
        }
        if (out.length) save();
        return { ok: true, lanes: out };
    }
    /** "Keep 30 more min": the give-back moves keepMs later than the time shown (or than now, when that has gone by),
     *  never more than keepMaxMs ahead of now. -> {ok, lane, giveBackAt, capped} | {ok: false, reason} */
    function keep(lane) {
        const t = st.lanes[lane];
        if (!t || t.phase !== 'free') return { ok: false, reason: t ? `the take-over is ${t.phase}` : `${lane} is not taken over` };
        const want = Math.max(dueAt(t), now()) + keepMs;
        const cap = now() + keepMaxMs;
        t.keepUntil = Math.max(at(t.keepUntil), Math.min(want, cap));
        save();
        return { ok: true, lane, giveBackAt: iso(dueAt(t)), capped: want > cap };
    }
    /** Is our engine on any of these cards? Its -dev names one of them, or it names none (it may use every card). */
    function ownOn(devices) {
        const ls = launchState() || {};
        if (!ls.ownServer) return false;
        const dev = lastFlag(tokenize(String(ls.command || '')), ['-dev', '--device']);
        return !dev || String(dev).split(',').some((d) => (devices || []).includes(d.trim()));
    }
    function checkIdle() {
        const ls = launchState() || {};
        // the dashboard is bringing its own engine back after a restart: idleness is judged once it is up (2026-12-07)
        if (ls.relaunch) return;
        // the idle clock survives a restart (2026-12-07): each tick keeps the latest use seen on the take-over itself
        const seen = Math.max(at(ls.lastChatAt), (ls.ownServer || ls.attached) ? at(ls.startedAt) : 0);
        let dirty = false;
        for (const t of Object.values(st.lanes)) if (t.phase === 'free' && seen > at(t.activeAt)) { t.activeAt = seen; dirty = true; }
        if (dirty) save();
        for (const t of Object.values(st.lanes)) {
            if (t.phase !== 'free' || now() < dueAt(t)) continue;
            const mins = Math.round(idleMs() / 60000);
            if (inChat(t.lane)) { log(`[takeover] ${t.lane}: ${mins} min idle -- Chat lets go of its engine`); detachEngine(owner(t.lane)); }
            else if (ownOn(t.devices)) { log(`[takeover] ${t.lane}: ${mins} min idle -- stopping the dashboard's engine on ${t.devices.join(', ')}`); try { stopEngine(); } catch (err) { log(`[takeover] stop: ${err.message}`); } }
            const r = queue.releaseLane(t.lane, { actor: ACTOR, note: `given back after ${mins} min without Chat using it` });
            log(`[takeover] ${t.lane}: given back after ${mins} idle minutes${r.ok ? '' : ` (${r.reason})`}`);
            delete st.lanes[t.lane];
            save();
        }
    }
    const idleTimer = setInterval(checkIdle, deps.idleCheckMs ?? 60 * 1000);
    idleTimer.unref?.();

    /** On dashboard start (2026-12-06): auto-reattach Chat to any live kept takeover engine so restarts don't orphan it. */
    function reattach() {
        const ls = launchState() || {};
        if (ls.ownServer || ls.attached || ls.pending) return { ok: false, reason: 'already running' };
        if (ls.relaunch) return { ok: false, reason: 'the dashboard is bringing its own engine back' };
        const candidates = [];
        for (const l of queue.lanes() || []) {
            if (!l || !l.paused || l.paused_by !== ACTOR) continue;
            const h = handoverOf(l.lane);
            if (!h) continue;
            const t = st.lanes[l.lane];
            if (t && t.phase !== 'free') continue;
            const keptAt = Date.parse(h.kept_at || l.paused_at || '') || 0;
            candidates.push({ lane: l.lane, row: l, h, t, keptAt });
        }
        if (!candidates.length) return { ok: false, reason: 'none' };
        candidates.sort((a, b) => b.keptAt - a.keptAt);
        const pick = candidates[0];
        if (!pick.t) {
            const rt = ((readQueue() || {}).runtimes || {})[pick.lane] || jparse(pick.row.runtime_json) || {};
            const devs = Array.isArray(pick.row.held) && pick.row.held.length ? pick.row.held.map(String)
                : (Array.isArray(pick.h.devices) ? pick.h.devices.map(String) : []);
            st.lanes[pick.lane] = {
                lane: pick.lane, itemId: pick.h.item_id || null, label: pick.h.label || null,
                at: pick.h.kept_at || pick.row.paused_at || iso(now()), freedAt: pick.h.kept_at || iso(now()),
                phase: 'free', devices: devs,
                describe: { card: rt.gpu || null, where: 'here', engine: pick.h.engine || null, model: modelName(pick.h.model) || pick.h.model || null, ctx: Number(pick.h.ctx) || null, launchable: true },
                snapshot: null, queued: [],
            };
            save();
        }
        const r = attach(pick.lane);
        if (r.ok) log(`[takeover] auto-reattached ${pick.lane} (${pick.h.model || 'engine'}) on :${r.port}`);
        return r.ok ? { ...r, lane: pick.lane } : r;
    }

    // a take-over left stopping by a restart is followed again
    for (const t of Object.values(st.lanes)) if (t.phase === 'stopping') follow(t.lane);

    return { records, plan, start, holdIdle, launch, attach, reattach, free, giveBack, handBack, ownModelBlocks, checkIdle, presence, keep, stop: () => clearInterval(idleTimer), state: () => JSON.parse(JSON.stringify(st)) };
}

// ------------------------------------------------------------------ the dashboard's own engine holds its cards too
// (2026-11-27, ai-31: "a NON-takeover dashboard launch on a card a lane may use later is not covered by the runner's
// held_devices gating"). While the dashboard's own engine runs, queue_lanes row `chat` is paused and holds its cards
// (the core's launch.started: physical ids, ROCm<n> / CUDA<n>), so no lane starts an item on them; launch.stopped lets
// them go. clearStale() at start: a hold left by a dashboard that died with its engine.
// 2026-12-07: the engine itself is published on the row too (queue_lanes.handover_json {pid, port, model, devices}): the
// runners' RAM gate counts every row's handover (codebench queue_runner ram_conflict) and nothing else counts the
// dashboard's engine -- so a Flash-Next item on the other card started beside Chat's Flash-Next (56 GB + 54-68 GB of the
// desktop's 94). Published, it is a RAM-heavy holder: such an item waits ("held by ... chat"), a light one never does. The
// runners never stop a handover's pid, and its cards are busy for every lane (as the hold already makes them).
// A pending relaunch after a dashboard restart (the core's launchState().relaunch) keeps the hold: the engine is coming
// back on those cards, and a lane must not start an item there in between.
const CHAT_LANE = 'chat';
function createChatHold(queue, { log = () => {} } = {}) {
    return {
        started({ devices, pid, port, model, engine } = {}) {
            const ids = (Array.isArray(devices) ? devices : []).map(String).filter((d) => /^[\w.:-]{1,64}$/.test(d));
            if (!ids.length) return false;
            try { queue.holdLane(CHAT_LANE, ids, { actor: CHAT_LANE, note: "the dashboard's own engine (Chat)" }); }
            catch (err) { log(`[chat-hold] ${err.message}`); return false; }
            if (Number(pid) > 0 && typeof queue.setHandover === 'function') {
                try { queue.setHandover(CHAT_LANE, { pid: Number(pid), port: Number(port) || null, model: model || null, engine: engine || null, devices: ids, kept_at: new Date().toISOString(), chat: true }, { actor: CHAT_LANE }); }
                catch (err) { log(`[chat-hold] handover: ${err.message}`); }
            }
            return true;
        },
        stopped() {
            try { if (typeof queue.clearHandover === 'function') queue.clearHandover(CHAT_LANE, null, { actor: CHAT_LANE }); } catch (err) { log(`[chat-hold] ${err.message}`); }
            try { return queue.releaseLane(CHAT_LANE, { actor: CHAT_LANE }).ok; } catch (err) { log(`[chat-hold] ${err.message}`); return false; }
        },
        clearStale(ownServer, { relaunch = false } = {}) { return ownServer || relaunch ? false : this.stopped(); },
    };
}

// ------------------------------------------------------------------ the kept engines, for the launcher's card guard
// (2026-11-28, Kyle: "when I've 'taken over' a lane for chat: can I switch to different engines? Is it as simple as taking
// it over, and then selecting a new config and launching on the left?" -- it is, after "Stop its engine"; but nothing
// said so: a taken-over lane's item is stopped, so the core's busy-card guard, which reads running items, saw an empty
// card while the lane's engine still had its model loaded.) Every lane whose handover names a live engine:
// [{lane, devices, pid, port, model}] for the core's launchguard.keptCards. Its devices: the take-over's held cards,
// else the lane's runtime devices.
function keptEngines(queue, { runtimes = {}, alive = () => true } = {}) {
    const out = [];
    let lanes = [];
    try { lanes = queue.lanes(); } catch { return out; }
    for (const l of lanes || []) {
        const h = l && l.handover;
        if (!h || !h.pid || !alive(Number(h.pid))) continue;
        const devices = (l.held && l.held.length ? l.held : ((runtimes[l.lane] || {}).devices || [])).map(String);
        if (!devices.length) continue;
        out.push({ lane: l.lane, devices, pid: Number(h.pid), port: Number(h.port) || null, model: modelName(h.model) || null });
    }
    return out;
}

module.exports = { keptEngines, createChatHold, CHAT_LANE, programOf, forkOf, createTakeover, readProc, physicalArgs, relaunchCommand, engineOf, modelName, freePort, toolRunner, quote, PORT_RANGE, KEEP_MS, KEEP_MAX_MS };
