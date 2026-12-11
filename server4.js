const http = require('http');
const net = require('net');
const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
// Big JSON answers, compressed when the browser accepts it (2026-10-06, Kyle: "the models page is a relatively heavy
// load"): the Models catalog is 1.7 MB as text and ~150 KB as brotli, for ~15 ms of CPU. Small bodies go out as is.
function sendJsonCompressed(req, res, obj, headers = {}) {
    return sendCompressed(req, res, Buffer.from(JSON.stringify(obj)), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }, 4096);
}
// The same for any text body (the page's HTML, a JS or CSS file): brotli or gzip per Accept-Encoding, as is under
// `min` bytes. `ready`: { br, gzip } functions returning a Promise of the already-compressed body (lib/assets.js
// keeps one per file version), so a cached file is not compressed again per request. Never used for the SSE
// streams (text/event-stream must not be buffered).
function sendCompressed(req, res, body, headers = {}, min = 1024, ready = null) {
    const accept = String(req.headers['accept-encoding'] || '');
    const base = { Vary: 'Accept-Encoding', ...headers };
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    if (body.length < min || !enc) { res.writeHead(200, base); return res.end(body); }
    const done = (err, out) => {
        if (err) { res.writeHead(200, base); return res.end(body); }
        res.writeHead(200, { ...base, 'Content-Encoding': enc });
        res.end(out);
    };
    if (ready) return ready[enc]().then((out) => done(null, out), done);
    if (enc === 'br') zlib.brotliCompress(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }, done);
    else zlib.gzip(body, { level: 6 }, done);
}
const os = require('os');
const { spawn, exec, execFile } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const ROOT_DIR = path.join(__dirname, '..');
// Port and bind address (lib/listen.js, 2026-11-24): env LMDASH_PORT / LMDASH_HOST (or LLDASH_), else dashboard.config.json `port` /
// `listenHost`, else 3000 on every interface. Read here, before the config loader runs, because PORT is used at load time.
const { listenSettings, isModelLoadedLine } = require('./lib/listen');
const { tokenizeCommand } = require('./lib/cmdline');
const { attachedEngineIsDead } = require('./lib/attachliveness');
const LISTEN = listenSettings(process.env, (() => { try { return JSON.parse(require('fs').readFileSync(path.join(__dirname, 'dashboard.config.json'), 'utf8')); } catch { return {}; } })());
// 2026-12-08 (Kyle): the launcher's Images switch starts on wherever the launch can read pictures, unless dashboard.config.json
// says "imagesDefault": false (the 8 GB kit writes that); read at each preview (the preview's images.defaultOn)
const imagesDefaultOn = () => { try { return JSON.parse(require('fs').readFileSync(path.join(__dirname, 'dashboard.config.json'), 'utf8')).imagesDefault !== false; } catch { return true; } };
const PORT = LISTEN.port;
const MAX_BODY_SIZE = 10 * 1024 * 1024; // 10MB payload limit to prevent OOM
// /api/chat alone gets a much higher ceiling: llama.cpp's native input_video/
// input_audio content types (see the CHAT PROXY handler) carry a whole media
// file as raw base64 (~1.33x its original size) inside the same JSON body as
// the rest of the conversation. Every other route stays at the 10MB default.
const MAX_CHAT_BODY_SIZE = 100 * 1024 * 1024; // 100MB

// --- STATE ---
let llamaProcess = null;
let pythonProcess = null;
let serverState = 'stopped';
let currentModel = '';
let isRpc = false;
let launchPending = false; // /api/start is awaiting the RPC worker
let clients = [];
let loadStartTime = 0;
let serverStartedAt = 0;   // ms epoch of the current launch; kept after load (loadStartTime is zeroed at ready) so clients can show uptime
let finalLoadTime = 0;
let currentLaunchCommand = '';
// Full structured config passed to the most recent /api/start (Item 22: lets a
// freshly-connected/refreshed client repopulate the launch-config UI from the
// server's authoritative state instead of staying blank). Cleared once the
// server actually stops so a dead run's config isn't offered as "current".
let currentLaunchConfig = null;
// Whether the running engine reads images (lib/vision.js, 2026-11-27): from the launch's args, then the engine's own
// GET /props once it is up. null = unknown. Sent on every status frame (`vision`) for the Chat tab's attach button.
let currentVision = null;
// When Chat last sent the engine a request, or its answer ended (0: never). A plugin reads it (ctx.launchState).
let lastChatAt = 0;
// An engine Chat uses that this dashboard did not start (2026-11-27, ctx.attachEngine: a queue lane's engine kept running
// for a Chat take-over -- Kyle: "why the original design wasn't to reuse the existing server, restarting it just sounds
// pointless"). { port, owner, label, pid, engine } while attached; Chat, /slots and /props go to its port. Stop only
// lets go of it: its owner (the queue runner) stops it.
let attachedEngine = null;
// The running launch's program and the configured build it is (2026-12-07): what "model loaded" / a load failure is
// recorded against (lib/buildcompat.js recordOutcome).
let currentLaunchBinary = null;
let currentLaunchBuild = null;
// Set by the shutdown handler: the engine dies WITH the dashboard then, and its record stays for the next start to bring
// it back (lib/ownengine.js); any other end of the engine clears it.
let shuttingDown = false;
const ownEngine = require('./lib/ownengine').createOwnEngine({ file: path.join(__dirname, 'logs', 'own-engine.json'), log: (m) => console.log(m) });

// Live phase state of the in-flight request, parsed from llama-server's
// progress lines -- stamped onto each telemetry sample as it's taken so the
// per-request/monitor charts get REAL per-tick rates and prefill progress,
// not just a flat completion-time average painted across the whole phase.
let liveProgress = {};
// Previous prompt-processing progress point, for deriving an instantaneous
// prefill rate (llama.cpp only reports a cumulative one). Reset per request.
let lastPrefillPoint = null;
// net-throughput delta state for server-recorded samples
let lastSampleNetBytes = null;
let lastSampleNetTime = null;

// The llama-bench runner (the Bench tab's hardware benchmarks, /api/bench/*) is the bench plugin's
// (plugins/bench/lib/llamabench.js). While it runs it holds the telemetry sampler on (ctx.recordSamples).

// --- LOCAL (NON-DOCKER) LAUNCH CONFIG ---
// dashboard.config.json is user-editable and gitignored (see dashboard.config.example.json);
// missing/invalid file silently falls back to this default. llamaServerBuilds
// is a list (not a single path) so the GUI can offer a "Build" selector for
// local-multi-gpu mode -- e.g. a Vulkan-only build vs. a combined CUDA+Vulkan
// build of the same repo, which expose different devices for the same
// physical GPUs (a CUDA-capable NVIDIA card only shows up as a native CUDA
// device when launched from a binary actually compiled with GGML_CUDA=ON).
const DEFAULT_LLAMA_SERVER_BUILDS = [
    { id: 'default', label: 'Default', path: path.join(os.homedir(), 'llama.cpp', 'build', 'bin', 'llama-server') }
];
// Launch devices (an ordered list: local GPUs and RPC workers) and RPC worker
// settings -- see lib/devices.js. Workers come from dashboard.config.json's
// `rpcWorkers` map (or the older single `rpcWorker` block).
const devicesModel = require('./lib/devices');
const telemetryModel = require('./lib/telemetry');
const benchDb = require('./lib/db');
const historyMerge = require('./lib/history'); // History's CSV + bench.sqlite merge (2026-09-30, Kyle)
const mmprojModel = require('./lib/mmproj');
const imagesModel = require('./lib/images');   // 2026-11-13: the launcher's per-launch Images switch (projector / Strata picture reader)
const projfitModel = require('./lib/projfit');   // 2026-11-13: does the projector fit on the card for this launch (a VRAM estimate)
const projectionModel = require('./lib/projection');   // 2026-11-21: the launcher's Projection switch (the refusal-direction control vector)
const ModelName = require('./ui/shared/modelname.js'); // model display names (split suffix dropped), shared with the browser and dash-cli
const modelScan = require('./lib/modelscan');     // GET /api/models: the gguf files under the model roots (split models once, at their total size)
const webFetch = require('./lib/webfetch');
const webPushModel = require('./lib/webpush');
const webPush = webPushModel.createStore({ log: (m) => console.warn(m) });
// The Models catalog's prebuilt answer and the strength bootstrap it carries: plugins/bench/lib/state.js (2026-11-26).
// The page's own JS/CSS under /v/<hash>/..., immutable and never stale (lib/assets.js, 2026-10-06).
const appAssets = require('./lib/assets').createAssets(__dirname);
const pluginPage = require('./lib/pluginpage');   // the page with its plugins' parts (2026-11-26)
const ASSET_IMMUTABLE = require('./lib/assets').IMMUTABLE;
const slotsModel = require('./lib/slots');        // live rates for a llama-server we did NOT launch, from its GET /slots
const telemetryHistory = require('./lib/telemetryhistory').createTelemetryHistory();   // every telemetry tick since start (GET /api/telemetry/range)
const laneTps = require('./lib/lanetps');
const gpuSafety = require('./lib/gpusafety');   // 2026-10-17: what may touch the cards while the queue has work on them (no boot probe, guarded port cleanup)
const ownPortModel = require('./lib/ownport');   // 2026-12-06: dashboard model server's own port (8097 / 8180-8199; never 8080)
const topologyModel = require('./lib/topology');   // this machine's cards (identical ones told apart), profile availability
const pathsModel = require('./lib/paths');         // ~ / ${ROOT} / modelsRoot in dashboard.config.json and profile paths
const deviceProbe = require('./lib/deviceprobe');  // when a --list-devices probe may run, and what is served when it may not
const launchGuard = require('./lib/launchguard');   // which running queue items sit on a card a launch needs
const buildCompat = require('./lib/buildcompat');   // 2026-12-07: which builds can load a model file (a known-bad pair is refused in words)
const profileFiles = require('./lib/profilefiles');   // 2026-11-11: a saved profile whose model / Strata weights are gone reads unavailable
const visionModel = require('./lib/vision');
const hipfireModel = require('./lib/hipfire');   // 2026-11-27: hipfire as a Chat engine (through its OpenAI shim)
const launchEnvModel = require('./lib/launchenv');   // 2026-11-11: a dashboard launch's environment defaults (the queue's LLAMA_ARG_CTX_CHECKPOINTS=4)
const reqTally = require('./lib/reqtally').createTally();   // what asks this server for what (GET /api/debug/requests, 2026-10-22)
const reqSamples = require('./lib/reqsamples');   // every request's telemetry series, the queue lanes' too, kept in bench.sqlite (2026-10-22)
const pluginsModel = require('./lib/plugins');   // 2026-11-25: optional plugins (docs/plugins.md); loaded in initServer
let plugins = pluginsModel.createRegistry();     // empty until initServer has read dashboard.config.json `plugins`
const gateModel = require('./lib/gate');          // the tunnel gate's login: a wrong password's answer (remoteAccess.failRedirect), the page's script
const strataModel = require('./lib/strata'); // Strata engine (Qwen3.8-Flash-Next IQ3_XXS / coder IQ1_M): base configs + GUI-override merge, launched via queue-serve.sh
const mayaModel = require('./lib/maya');
// 2026-12-01: opencode chats in the GUI (lib/ocsessions.js: one opencode session per chat, serves per directory + setup;
// lib/ocroutes.js: /api/oc/..., same origin only; lib/ocgate.js: a chat's first message must be the owner's passphrase).
// The lab dashboard only: the public site is another server with its own file list (test/ocpublic.test.js).
const ocConfig = require('./lib/occonfig');
const simpleLaunch = require('./lib/simplelaunch');   // the Simple launcher's menu and the 8 GB kit's agent setup (2026-12-02)
const ocSessions = require('./lib/ocsessions');
const ocGate = require('./lib/ocgate');
const ocRoutesModel = require('./lib/ocroutes');
const chatbotSessionsModel = require('./lib/chatbotsessions');
const { CcServe, readToken: ccToken } = require('./lib/ccserve');
const { AgyServe } = require('./lib/agyserve');   // 2026-12-04: Claude Code as an agent-chat backend
// 2026-12-02: the first-run setup page (GET /setup, /api/setup/*: this machine only -- lib/setup/routes.js localOnly)
const setupRoutesModel = require('./lib/setup/routes');
let setupRoutesInst = null;
function setupRoutes() {
    if (setupRoutesInst) return setupRoutesInst;
    setupRoutesInst = setupRoutesModel.createSetupRoutes({ dashDir: __dirname, port: PORT, parseBody,
        // a password set on the page: the gate armed at once, and the browser that set it logged in
        onPasswordSet: async () => { await loadDashboardConfig(); armAlwaysGate(); return { 'Set-Cookie': `mc_session=${mintSession()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_S}` }; },
        onConfigChanged: async () => { await loadDashboardConfig(); } });
    return setupRoutesInst;
}
// 2026-12-02: the names this dashboard answers to (DNS rebinding); dashboard.config.json allowedHosts adds names
const hostAllowModel = require('./lib/hostallow');
let tunnelHostsCache = { sig: null, hosts: [] };
function tunnelConfigHosts() {   // every hostname the named tunnel's own config routes to this port (re-read when the file changes)
    const f = dashboardFile && dashboardFile.remoteAccess && dashboardFile.remoteAccess.tunnelConfig ? expandPath(String(dashboardFile.remoteAccess.tunnelConfig)) : null;
    if (!f) return [];
    try {
        const st = require('fs').statSync(f);
        const sig = `${f}:${st.mtimeMs}:${PORT}`;
        if (tunnelHostsCache.sig !== sig) tunnelHostsCache = { sig, hosts: hostAllowModel.tunnelHostnames(require('fs').readFileSync(f, 'utf8'), PORT) };
    } catch { return tunnelHostsCache.hosts; }
    return tunnelHostsCache.hosts;
}
const hostAllow = hostAllowModel.createHostAllow({ config: () => dashboardFile, tunnelHosts: tunnelConfigHosts, tunnelUrl: () => (typeof tunnelUrl === 'string' && /^https?:/.test(tunnelUrl) ? tunnelUrl : null) });
// 2026-12-02 (security review): what /api/start may run -- the engines LM-Dash launches, by exact path (lib/launchallow.js)
const launchAllow = require('./lib/launchallow').createLaunchAllow({ sources: () => ({
    builds: (dashboardConfig.llamaServerBuilds || []).map((b) => b && b.path),
    strata: (() => { try { return strataModel.installs().map((i) => i.serveScript); } catch { return []; } })(),
    maya: (() => { try { return mayaModel.installs().map((i) => path.join(i.dir, 'queue-serve.sh')); } catch { return []; } })(),
    hipfire: (() => { try { return hipfireModel.installs(dashboardFile, expandPath).map((i) => ({ shim: i.shim, bin: i.bin })); } catch { return []; } })(),
    extra: Array.isArray(dashboardFile && dashboardFile.launchBinaries) ? dashboardFile.launchBinaries.map((p) => expandPath(String(p))) : [],
    // the 8 GB kit's lmdash-serve (2026-12-02): the kit's PolyStrata / EXL3 models, started as llm-launch starts them
    kit: (() => { const k = simpleKit(); return k && k.serve ? [k.serve] : []; })(),
    // a Strata / Maya launcher runs what its config names: configs from the installs and the dashboard's derived dirs only
    configDirs: [...engineInstallDirs(), strataModel.DERIVED_DIR, mayaModel.DERIVED_DIR],
    engineDirs: engineInstallDirs(),
}) });
function engineInstallDirs() {
    const out = [];
    try { for (const i of strataModel.installs()) out.push(i.dir); } catch { /* none */ }
    try { for (const i of mayaModel.installs()) out.push(i.dir); } catch { /* none */ }
    return out;
}
// A Strata / Maya base config the launcher may start from or derive a config from: one of an install's own (2026-12-02).
// The derived config is written from the base, so an outside base would put its `exe` / `env` / `log` in the derived dir.
function strataBaseOk(base) {
    let r;
    try { r = require('fs').realpathSync(String(base || '')); } catch { return `${base || '(no base)'} is not a config file`; }
    const dirs = engineInstallDirs().map((d) => { try { return require('fs').realpathSync(d); } catch { return null; } }).filter(Boolean);
    return dirs.includes(path.dirname(r)) ? null : `${base} is not a config of a Strata / Maya install`;
}     // 2026-11-21: Project Maya configs (dashboard.config.json mayaInstalls), launched on the Strata engine path
const DASHBOARD_CONFIG_FILE = path.join(__dirname, 'dashboard.config.json');
let dashboardConfig = { llamaServerBuilds: DEFAULT_LLAMA_SERVER_BUILDS, rpcWorkers: {} };
// The file as written (2026-11-26): `plugins` and each plugin's own keys are read from it, not from dashboardConfig,
// which keeps only the core's keys, checked.
let dashboardFile = {};
// The path roots of dashboard.config.json (lib/paths.js): `~`, `${NAME}` from `pathRoots` or the environment, and
// `modelsRoot`. Every path the config or a profile gives THIS machine goes through expandPath; a path that starts
// with "/" comes back as it went in. (rpcWorkers `binary` / `logFile` do not: they are paths on the worker.)
let pathCtx = pathsModel.context({});
const expandPath = (p) => pathsModel.expand(p, pathCtx);

// A build entry is usable only if it carries a non-empty binary path --
// dashboard.config.json is user-editable, and a half-deleted entry must not
// corrupt the build list (see getLlamaServerBinary below).
function isValidBuild(b) {
    return b && typeof b.path === 'string' && b.path.trim().length > 0;
}

async function loadDashboardConfig() {
    try {
        const parsed = JSON.parse(await fs.readFile(DASHBOARD_CONFIG_FILE, 'utf-8'));
        dashboardFile = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        pathCtx = pathsModel.context(parsed);
        let builds = null;
        if (Array.isArray(parsed.llamaServerBuilds)) {
            builds = parsed.llamaServerBuilds.filter(isValidBuild).map((b) => ({ ...b, path: expandPath(b.path.trim()) }));
        } else if (typeof parsed.llamaServerBinary === 'string' && parsed.llamaServerBinary.trim() !== '') {
            // Old single-path config format, from before builds existed --
            // wrap it as a one-item build list rather than requiring every
            // existing dashboard.config.json to be hand-migrated.
            builds = [{ id: 'default', label: 'Default', path: expandPath(parsed.llamaServerBinary.trim()) }];
        }
        if (builds && builds.length > 0) {
            dashboardConfig.llamaServerBuilds = builds;
        }
        dashboardConfig.rpcWorkers = devicesModel.workersFromConfig(parsed);
        if (typeof parsed.llamaHost === 'string') {
            dashboardConfig.llamaHost = parsed.llamaHost;
        }
        if (parsed.remoteAccess && typeof parsed.remoteAccess === 'object') {
            dashboardConfig.remoteAccess = parsed.remoteAccess;
        }
        if (Number.isInteger(parsed.liveChatTapPort) && parsed.liveChatTapPort > 0) {
            dashboardConfig.liveChatTapPort = parsed.liveChatTapPort;
        }
        // Extra model roots for GET /api/models, scanned after the built-in ones (see modelRoots).
        if (Array.isArray(parsed.modelDirs)) {
            dashboardConfig.modelDirs = parsed.modelDirs.filter((d) => typeof d === 'string' && d.trim()).map((d) => expandPath(d.trim()));
        }
        // `modelsRoot`: where this machine keeps its models. Scanned like a modelDirs entry, and what a relative or
        // `${MODELS}/...` model path in a profile is under.
        if (pathCtx.modelsRoot) dashboardConfig.modelsRoot = pathCtx.modelsRoot;
        // Names for device ids that recorded runs use but this machine can no longer name (a card that has since
        // been taken out): { "CUDA": "NVIDIA GeForce RTX 3060" }, keyed by id or by backend. Display only.
        if (parsed.deviceNames && typeof parsed.deviceNames === 'object' && !Array.isArray(parsed.deviceNames)) {
            dashboardConfig.deviceNames = Object.fromEntries(Object.entries(parsed.deviceNames).filter(([k, v]) => /^[A-Za-z]+\d*$/.test(k) && typeof v === 'string' && v.trim()));
        }
    } catch {
        // missing/invalid config file -- keep the default
    }
    plugins.call('config.loaded', dashboardFile);
}

// llama-server's listen address. Loopback by default: other machines reach it
// through Tailscale (`tailscale serve --tcp 8080`), not the LAN. Set
// dashboard.config.json `llamaHost` (e.g. "0.0.0.0") to expose it directly.
function getLlamaHost() {
    const h = dashboardConfig.llamaHost;
    return typeof h === 'string' && h.trim() !== '' ? h.trim() : '127.0.0.1';
}

function getLlamaServerBuilds() {
    return dashboardConfig.llamaServerBuilds;
}

// --- RPC WORKERS ---
// A worker is referenced by its rpcWorkers name (profiles, `devices` entries)
// or by an ssh target (the web/CLI worker field, old rpcTarget values).
function resolveWorker(ref) {
    const w = devicesModel.findWorker(dashboardConfig.rpcWorkers, String(ref || '').trim());
    if (!w) throw new Error(`Unknown RPC worker "${ref}"`);
    return w;
}

// Configured workers for the clients' pickers; an invalid entry is listed
// with its error rather than hidden.
function listRpcWorkers() {
    return Object.keys(dashboardConfig.rpcWorkers).map((name) => {
        try {
            const w = resolveWorker(name);
            return { name, ssh: w.ssh, port: w.port, devices: w.devices, deviceCount: w.deviceCount, cache: w.cache, link: w.link };
        } catch (err) {
            return { name, error: err.message };
        }
    });
}

// What --rpc dials for a worker: this machine's end of its ssh forward, or the
// worker itself.
function rpcEndpointFor(w) {
    return w.link === 'ssh' ? `127.0.0.1:${w.localPort}` : `${hostFromRpcTarget(w.ssh)}:${w.port}`;
}

// /api/worker/* bodies name the worker as `worker` (an rpcWorkers name) or
// `worker_ssh` (an ssh target, as the web and CLI worker fields send). Throws
// with a message fit for the response.
function workerFromBody(body) {
    const ref = (body && (body.worker || body.worker_ssh)) || '';
    if (!String(ref).trim()) throw new Error('Missing worker (or worker_ssh)');
    return resolveWorker(ref);
}

// --- RPC WORKER CONTROL (over SSH) ---
// Shared by the /api/worker/* endpoints and /api/start's auto-start. Each
// takes a validated worker (resolveWorker, or a planDevices worker entry).
async function startRpcWorker(w) {
    // setsid+nohup with every fd redirected detaches the server so the SSH
    // session can return. The `&` must background ONLY that command:
    // `mkdir && setsid ... &` backgrounds the whole list in a subshell that
    // keeps SSH's stdout open, and SSH never exits. The short wait catches a
    // binary that dies on startup (bad -d device, port in use) and reports its
    // log tail as the error.
    const devArg = w.devices ? ` -d ${w.devices}` : '';
    const cacheArg = w.cache ? ' -c' : '';
    // A worker already listening on the wrong address (link mode changed) is
    // restarted rather than reported as running.
    const cmd = `pgrep -a -x ${w.procName} | grep -q -- "-H ${w.bindHost} " && { echo "already running"; exit 0; }; ` +
        `pkill -x ${w.procName} && sleep 1; ` +
        `mkdir -p "$(dirname ${w.logFile})" || exit 1; ` +
        `setsid nohup ${w.binary} -H ${w.bindHost} -p ${w.port}${devArg}${cacheArg} </dev/null >${w.logFile} 2>&1 & ` +
        `sleep 3; pgrep -x ${w.procName} >/dev/null || { echo "rpc-server exited on startup:" >&2; tail -n 20 ${w.logFile} >&2; exit 1; }`;
    return runSSHCommand(w.ssh, cmd);
}

async function stopRpcWorker(w) {
    const cmd = `pkill -x ${w.procName}; for i in 1 2 3 4 5 6; do pgrep -x ${w.procName} >/dev/null || exit 0; sleep 0.5; done; ` +
        `pkill -9 -x ${w.procName}; exit 0`;
    return runSSHCommand(w.ssh, cmd);
}

// 'offline' means SSH itself failed (host down, off the network, bad key).
async function getRpcWorkerStatus(w) {
    try {
        const { stdout } = await runSSHCommand(w.ssh, `pgrep -x ${w.procName} >/dev/null && echo running || echo stopped`);
        return { status: stdout.trim() === 'running' ? 'running' : 'stopped' };
    } catch (err) {
        return { status: 'offline', error: err.message };
    }
}

async function getRpcWorkerLogs(w) {
    const { stdout, stderr } = await runSSHCommand(w.ssh, `tail -n 50 ${w.logFile} 2>/dev/null || echo "no rpc-server log yet (${w.logFile})"`);
    return stdout || stderr || 'No logs available.';
}

function probeTcp(host, port, timeoutMs) {
    return new Promise((resolve) => {
        const sock = require('net').connect({ host, port });
        const done = (ok) => { sock.destroy(); resolve(ok); };
        sock.setTimeout(timeoutMs, () => done(false));
        sock.once('connect', () => done(true));
        sock.once('error', () => done(false));
    });
}

// The `ssh -L` forwards for link 'ssh', one per worker, owned by the dashboard.
const rpcTunnels = new Map(); // worker name -> { proc, key }

function closeRpcTunnel(name) {
    const t = rpcTunnels.get(name);
    if (!t) return;
    try { t.proc.kill('SIGTERM'); } catch { /* already gone */ }
    rpcTunnels.delete(name);
}

function closeAllRpcTunnels() {
    for (const name of [...rpcTunnels.keys()]) closeRpcTunnel(name);
}
process.on('exit', closeAllRpcTunnels);

async function ensureRpcTunnel(w) {
    // Reused only while it still forwards to the same place.
    const key = `${w.ssh}|${w.localPort}|${w.port}`;
    const existing = rpcTunnels.get(w.name);
    if (existing && existing.key === key && existing.proc.exitCode === null) return;
    closeRpcTunnel(w.name);
    const sshTarget = w.ssh;
    // ExitOnForwardFailure: a local port that's already taken must fail the
    // tunnel, not leave llama-server dialing whatever else holds it.
    const proc = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
        '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3',
        '-L', `127.0.0.1:${w.localPort}:127.0.0.1:${w.port}`, sshTarget], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.on('error', () => { /* surfaced through exitCode below */ });
    proc.on('exit', (code) => {
        const cur = rpcTunnels.get(w.name);
        if (cur && cur.proc === proc) rpcTunnels.delete(w.name);
        console.log(`RPC ssh tunnel to ${w.name} (${sshTarget}) closed (code ${code})${stderr.trim() ? ': ' + stderr.trim() : ''}`);
    });
    rpcTunnels.set(w.name, { proc, key });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
        if (proc.exitCode !== null) break;
        if (await probeTcp('127.0.0.1', w.localPort, 1000)) {
            // Give ExitOnForwardFailure a moment to fire on a taken port.
            await new Promise((r) => setTimeout(r, 300));
            if (proc.exitCode === null) return;
            break;
        }
        await new Promise((r) => setTimeout(r, 300));
    }
    closeRpcTunnel(w.name);
    throw new Error(`ssh tunnel to ${sshTarget} failed${stderr.trim() ? ': ' + stderr.trim() : ' (timed out)'}`);
}

// Make sure a worker is serving before llama-server dials it, so booting a
// config (or profile) with workers is one click. For link 'direct',
// reachability is probed (over Wi-Fi the process can be up while the port
// isn't reachable); for link 'ssh', a live forward plus a running worker is
// the check.
async function ensureRpcWorker(w, onStatus) {
    if (w.link === 'ssh') {
        onStatus(`RPC worker ${w.name}: checking ggml-rpc-server on ${w.ssh}`);
        await startRpcWorker(w);
        await ensureRpcTunnel(w);
        return;
    }
    const host = hostFromRpcTarget(w.ssh);
    if (await probeTcp(host, w.port, 3000)) return;
    onStatus(`RPC worker ${w.name}: starting ggml-rpc-server on ${w.ssh}`);
    await startRpcWorker(w);
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
        if (await probeTcp(host, w.port, 3000)) return;
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`RPC worker ${w.name} started on ${w.ssh}, but ${host}:${w.port} is not reachable from this machine`);
}

// Resolves a build id to its binary path, falling back to the first
// configured build if the id is missing/unknown -- e.g. a saved profile or
// restored launch config from before builds existed (no `build` field at
// all), or a stale id left over after dashboard.config.json was edited to
// remove a build.
function getLlamaServerBinary(buildId) {
    const builds = getLlamaServerBuilds();
    if (!builds || builds.length === 0) {
        throw new Error('No valid llama-server builds configured');
    }
    const found = buildId ? builds.find(b => b.id === buildId) : null;
    return (found || builds[0]).path;
}

// The llama-server binary a launch ACTUALLY runs. A raw-command launch (every launch sweep, every
// script-style line) names its binary in the command and carries no `build` field, and falling back
// to builds[0] meant looking up the WRONG build's --list-devices (build-next: CUDA + Vulkan, no
// ROCm0) -- so ROCm0 never got a card name, never matched the XTX reading, and the CLI drew it
// "offline" for every such launch. The command wins; `build` is the fallback.
function launchBinaryOf(config, command) {
    const cmd = command || (config && config.rawCommand) || '';
    const m = /(^|\s)(\/\S*llama-server)(?=\s|$)/.exec(String(cmd));
    if (m) return m[2];
    return getLlamaServerBinary(config && config.build);
}
// --list-devices per build binary, and the one rule for when that probe may run (lib/deviceprobe.js): at boot, on an
// explicit refresh, or while nothing is on a local card. A probe initialises every backend on every card, and one
// that landed mid-decode stalled a two-card engine three times on 2026-10-12 -- so everything that wants a device
// list goes through this cache, and a reader that meets a binary it has no listing of (`detectedFor`: a build first
// seen in a raw command, a build whose boot probe timed out) gets a probe only when the cards are free.
// The good listings are kept in the dashboard's own logs/ (beside lib-stamp.json), so a restart can serve them too.
const DEVICE_CACHE_FILE = path.join(__dirname, 'logs', 'device-cache.json');
const deviceCache = deviceProbe.createDeviceCache({ probe: (binary) => probeDevices(binary), busy: () => localCardsBusy(), hardBusy: () => queueHardBusy(),
    onChange: (snap) => { fs.mkdir(path.dirname(DEVICE_CACHE_FILE), { recursive: true }).then(() => fs.writeFile(DEVICE_CACHE_FILE, JSON.stringify(snap))).catch(() => {}); } });
function detectedFor(binary) {
    const hit = deviceCache.get(binary);
    if (!hit && binary) deviceCache.touch(binary);
    return hit || null;
}
// Why a probe should not run now (null = the local cards are free): this dashboard's own server or benchmark, work a
// plugin holds the cards for (deviceProbe.busy: the bench plugin's running queue items), another server on the managed
// port, or a card that is visibly loaded -- the last is what sees a sweep script or any other tool the dashboard did
// not start.
function localCardsBusy() {
    // 2026-10-17: right after a start there are no readings yet, and the readings are what see work nothing here started
    if (!lastServerTelemetry) return 'no telemetry reading yet';
    // the last telemetry tick's readings of THIS machine's cards (already labelled; a worker's cards are not ours)
    const gpus = ((lastServerTelemetry && lastServerTelemetry.stats && lastServerTelemetry.stats.gpus) || []).filter((g) => g && (g.host || 'local') === 'local');
    return deviceProbe.busyReason({ ownServer: !!(llamaProcess || attachedEngine), pending: !!launchPending })
        || plugins.call('deviceProbe.busy')
        || deviceProbe.busyReason({ external: externalSource, gpus });
}

// The hard rule: a plugin says work it runs is on this machine's cards (deviceProbe.hardBusy; the bench plugin's queue
// signals). No probe runs then, "probe now" included.
function queueHardBusy() {
    return plugins.call('deviceProbe.hardBusy');
}


// Cards this launch needs that another workload holds (launch.busyCards: the bench plugin's running queue items;
// lib/launchguard.js). [] when free.
function launchConflicts(command, args, devices) {
    const topology = currentTopology(/(^|\/)llama-server$/.test(String(command || '')) ? command : null);
    return launchGuard.conflicts(launchGuard.neededCards({ command, args, devices, topology }), plugins.call('launch.busyCards', topology));
}
function launchBusy(command, args, devices) {
    try { return launchConflicts(command, args, devices).map(({ cardKey, ...b }) => b); } catch { return []; }
}

// MODEL x BUILD (2026-12-07, lib/buildcompat.js): can this build load this model file? The file's own demands (an Avalon
// IQ3_KS file loads only in an Avalon build), what loaded it before (logs/model-builds.json, written below at "model loaded"
// and at a load that failed on the file's format) and the saved profiles that pair the two. null for an engine with its
// own launcher (Strata, hipfire, the kit) or a launch that names no model.
const MODEL_BUILDS_FILE = path.join(__dirname, 'logs', 'model-builds.json');
function profilesSync() {
    try { const d = JSON.parse(fsSync.readFileSync(PROFILES_FILE, 'utf8')); return (d && d.profiles && typeof d.profiles === 'object') ? d.profiles : {}; } catch { return {}; }
}
function launchCardCount(args, devices) {
    const dev = extractLastFlagValue(args, '-dev') ?? extractLastFlagValue(args, '--device');
    const ids = String(dev || '').split(',').map((s) => s.trim()).filter((s) => s && s !== 'none' && !/^RPC/i.test(s));
    if (ids.length) return ids.length;
    const local = (Array.isArray(devices) ? devices : []).filter((d) => d && !d.worker && !d.rpc && d.id && d.id !== 'none');
    return local.length || null;
}
function launchCompat(command, args, config, devices) {
    if (!config || ['strata', 'kit', 'hipfire'].includes(config.engine)) return null;
    const modelPath = config.modelPath || extractLastFlagValue(args, '-m') || extractLastFlagValue(args, '--model');
    if (!modelPath || !command) return null;
    try {
        return buildCompat.check({ modelPath, binary: command, cards: launchCardCount(args, devices), builds: dashboardConfig.llamaServerBuilds || [],
            profiles: profilesSync(), history: buildCompat.readHistory(MODEL_BUILDS_FILE), readHeader: (f) => require('./lib/gguf').readFile(f) });
    } catch (err) { console.warn(`[compat] ${err.message}`); return null; }
}
// "RX 7900 XTX #1 (ROCm0)": the cards a launch runs on, by their names on this machine (every start says which).
function launchCardsLabel(command, args, devices) {
    try {
        const topo = currentTopology(/(^|\/)llama-server$/.test(String(command || '')) ? command : null);
        const keys = launchGuard.neededCards({ command, args, devices, topology: topo });
        return keys.map((k) => {
            const c = (topo.cards || []).find((x) => x.key === k);
            return c ? `${c.label} (${c.ids.find((i) => /^(ROCm|CUDA)\d+$/.test(i)) || c.ids[0]})` : k;
        }).join(' + ');
    } catch { return ''; }
}

// The cached --list-devices of a build, else the fullest cached listing (ids mean the same card in every build of
// one machine; a build just sees more or fewer backends). Never probes. null before the first probe has answered.
function cachedDetected(binary) {
    const own = binary ? deviceCache.get(binary) : null;
    if (own && own.length) return own;
    return deviceCache.fullest();
}

// This machine as lib/topology.js sees it: the cards of the given build's --list-devices (cached), or, with no build,
// of the richest cached listing (the build that sees the most devices sees every card through some backend).
function currentTopology(binary) {
    let detected = binary ? detectedFor(binary) : null;
    if (!detected || !detected.length) detected = deviceCache.fullest();
    let workers = [];
    try { workers = listRpcWorkers().filter((w) => !w.error); } catch { workers = []; }
    return topologyModel.build({ detected: detected || [], hostRamMib: os.totalmem() / 1048576, workers });
}
// A Strata config that lists GPU 1 needs two cards, whatever the profile's own `needs` says (or does not say): the
// engine counts GPUs by position, and strataPlanDevices would otherwise map an index this machine lacks onto card 0.
// -> the config with `needs.minCards` raised to what its `gpu` list (or `--gpu`) asks for; untouched for any other engine.
function withStrataNeeds(cfg, args) {
    if (!cfg || cfg.engine !== 'strata') return cfg;
    let idx = [];
    try { idx = strataModel.gpuIndexes(args); } catch { idx = []; }
    if (!idx.length) return cfg;
    const want = Math.max(...idx) + 1;
    const needs = cfg.needs && typeof cfg.needs === 'object' ? cfg.needs : {};
    return (Number(needs.minCards) || 1) >= want ? cfg : { ...cfg, needs: { ...needs, minCards: want } };
}
// PROJECT MAYA (2026-11-21, lib/maya.js). A Maya config rides the Strata engine path, so its launch claims the cards its
// config's "gpu" names (both XTX for Maya-M: strataPlanDevices and withStrataNeeds read the same list, and a queue item on
// either card is CARD_BUSY) -- and, unlike a Strata config, a FIXED RAM tier (MAYA_GLM_RAM_GB) the engine pins whatever is
// free. withMayaNeeds adds what must be free now to the launch gate's needs (lib/topology.js needs.memAvailableMib, judged
// against memAvailableMib() at /api/start): an UNAVAILABLE_HERE with the numbers, which only an explicit "launch anyway"
// (allowUnavailable) lifts.
// The Maya config a launch's arguments name: { cfgPath, cfg, install }, or null for any other launch.
function mayaLaunchOf(args) {
    const cfgPath = (args || []).map(String).find((x) => /\.json$/.test(x));
    if (!cfgPath) return null;
    let cfg = null;
    try { cfg = mayaModel.readConfig(cfgPath); } catch { return null; }
    const install = mayaModel.installOf(cfgPath, cfg);
    return install ? { cfgPath, cfg, install } : null;
}
// `needs` with the free memory a Maya launch must find (its tier + headroom + margin); untouched for any other launch.
function withMayaNeeds(needs, args) {
    const m = mayaLaunchOf(args);
    const need = m ? mayaModel.ramNeed(m.cfg, m.install) : null;
    if (!need) return needs;
    const base = needs && typeof needs === 'object' ? needs : {};
    return { ...base, memAvailableMib: Math.max(Number(base.memAvailableMib) || 0, need.needMib),
        memWhy: `Maya's RAM tier MAYA_GLM_RAM_GB ${need.ramGib} + headroom MAYA_GLM_RAM_HEADROOM_GB ${need.headroomGib} + margin ${need.marginGib} GiB` };
}
// MemAvailable now, in MiB (/proc/meminfo); null when it cannot be read (the gate then judges no free memory).
function memAvailableMib(read = () => fsSync.readFileSync('/proc/meminfo', 'utf8')) {
    try { const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(String(read())); return m ? Number(m[1]) / 1024 : null; } catch { return null; }
}
// Every saved profile's fit on this machine: { <name>: { status, reason, placement } } (lib/topology.js availability).
function profileAvailability(doc) {
    const out = {};
    for (const [name, p] of Object.entries((doc && doc.profiles) || {})) {
        try {
            const cfg = (p && p.config) || {};
            let binary = null;
            try { binary = cfg.engine && cfg.engine !== 'llama' ? null : launchBinaryOf(cfg); } catch { binary = null; }
            // a Strata profile's cards: its base file's "gpu", or its own `gpu` override (lib/strata.js availabilityArgs)
            const strataArgs = cfg.engine === 'strata' ? strataModel.availabilityArgs(cfg) : [];
            const { status, reason, placement, devices } = topologyModel.availability(withStrataNeeds(cfg, strataArgs), currentTopology(binary), { reference: currentTopology() });
            out[name] = { status, reason, placement };
            if (cfg.engine === 'strata' && status !== 'unavailable' && cfg.strataBase) {
                const sd = strataPlanDevices(strataArgs);
                if (sd.length) out[name].placement = topologyModel.placementLabel(sd, currentTopology());
            }
            // the device list re-pointed at this machine, for a client to load instead of the saved one
            if (devices && (status === 'moved' || status === 'substitute')) out[name].devices = devices;
            // its model file or Strata weights are not here (deleted, or moved to cold storage with no link): it cannot
            // start whatever the cards say (lib/profilefiles.js, 2026-11-11)
            const missing = profileFiles.missingProfileFiles(cfg);
            if (missing.length) out[name] = profileFiles.unavailableFor(out[name], missing);
        } catch (err) { out[name] = { status: 'ready', reason: '', placement: null }; }
    }
    return out;
}

// One `--list-devices` run. Only lib/deviceprobe.js calls this (deviceCache): it decides when, and keeps the result.
async function probeDevices(binary) {
    // Hard timeout: device enumeration talks to the Vulkan/CUDA loader, which
    // can hang (e.g. a TB4 eGPU in a bad power/link state).
    //
    // NO DISPLAY FOR THE PROBE. Vulkan enumeration blocks when it can REACH an
    // X display -- not when it cannot. This server runs from pm2 with DISPLAY
    // inherited from whatever session saved the dump, so for as long as nobody
    // was logged in graphically the probe connected to nothing, failed
    // instantly and listed every card. The moment `systemctl start gdm3` put a
    // real :1 up (19 Sep 2026, 14:40), every Vulkan-carrying build started
    // timing out here and /api/devices went empty -- which reads in the UI as
    // "the desktop card is gone", leaving only the RPC workers. Listing
    // devices never needs a display, so it does not get one.
    const probeEnv = { ...process.env };
    delete probeEnv.DISPLAY;
    delete probeEnv.WAYLAND_DISPLAY;
    const { stdout } = await execFileAsync(binary, ['--list-devices'], { timeout: 8000, maxBuffer: 1024 * 1024, env: probeEnv });
    const devices = [];
    const lineRe = /^(\S+):\s*(.+?)\s*\((\d+) MiB, (\d+) MiB free\)$/;
    for (const rawLine of stdout.split('\n')) {
        const m = rawLine.trim().match(lineRe);
        if (m) devices.push({ id: m[1], description: m[2], totalMib: parseInt(m[3], 10), freeMib: parseInt(m[4], 10) });
    }
    return devices;
}

// In-memory ring buffer for master logs (last 500 lines) — sidesteps the
// docker compose run --rm one-off container issue (see dashboard-bugs1-analysis.md item 5)
let masterLogBuffer = [];
const MASTER_LOG_BUFFER_SIZE = 500;

// --- PATH HELPERS ---
const HF_CACHE_DIR = process.env.HF_HOME || process.env.HUGGINGFACE_HUB_CACHE || path.join(os.homedir(), '.cache', 'huggingface', 'hub');

// --- SAFE SSE BROADCAST ---
function broadcastState(logLine = '', errorMessage = '') {
    if (typeof ensureLoopbackBridge === 'function') {
        if (serverState === 'ready') ensureLoopbackBridge();
        else closeLoopbackBridge();
    }
    // `external` is non-null only while an unmanaged llama-server on :8080 is
    // being polled (see pollExternalSlots) -- serverState stays 'stopped' then,
    // so clients use it to tell "nothing running" from "someone else's server".
    const payload = JSON.stringify({ state: serverState, model: currentModel, isRpc, log: logLine, error: errorMessage, loadStartTime, startedAt: serverStartedAt, finalLoadTime, launchCommand: currentLaunchCommand, launchConfig: currentLaunchConfig, vision: (serverState === 'ready' || serverState === 'starting') ? currentVision : null, external: externalSlotsEligible() ? externalSource : null });
    const deadClients = [];
    for (const client of clients) {
        try {
            client.write(`data: ${payload}\n\n`);
        } catch (err) {
            deadClients.push(client);
        }
    }
    clients = clients.filter(c => !deadClients.includes(c));
}

// --- LANES: EVERY SERVER AT ONCE (2026-10-01 / 10-06; split 2026-11-26) ---
// The Monitor, the sidebar's combined rates and the Live view's strip read one list of servers: work other code runs
// (a plugin's lanes, monitor.lanes: the bench plugin's queue lanes) plus the server this dashboard launched. With 2+
// busy, the browser sums their rates (lib/lanetps.js combine); with 0-1 it gets {combined:false} and the cards stay on
// the single-server path. Not a broadcastState tick: script.js's 'stopped' branch zeroes the cards and refetches history
// on every /api/status frame without `external`, and dash-cli takes every frame as a state envelope.
const fsSync = require('fs');
const engineSampler = require('./lib/enginesampler');
// Every request's telemetry series (lib/reqsamples.js, 2026-10-22), kept in the database, flushed every FLUSH_MS,
// bounded by count and age: the dashboard's own requests' and those a plugin records (ctx.requestSamples).
const requestSamplesStore = reqSamples.createStore({ db: () => benchDb.open(), warn: (m) => console.error(m) });
setInterval(() => { if (requestSamplesStore.pendingCount()) requestSamplesStore.flush(); }, reqSamples.FLUSH_MS).unref();
// The lanes are wanted while something reads them (the telemetry loop, a browser's lanes tick, GET /api/lanes/live):
// the own server's engine sampler lets go LANES_WANT_MS after the last read.
const LANES_WANT_MS = 30000;
let lanesPolledAt = 0;
const ownSampler = engineSampler.createEngineSampler({ wanted: () => Date.now() - lanesPolledAt <= LANES_WANT_MS, onPhase: () => lanesEdge() });
ownSampler.start();
// The dashboard's own server as one more record on the lanes answer (2026-11-02, lib/lanetps.js ownServerLane): while
// a model this dashboard launched is up, its port and engine (a guess from the launch, then what answers on the port).
let ownEngineProbe = { key: null, engine: null, at: 0 };
function ownServerTarget() {
    if (serverState !== 'ready' || !(llamaProcess || attachedEngine)) return null;
    const port = portFromLaunchCommand();
    const key = `own:${llamaProcess ? llamaProcess.pid : 'attached-' + (attachedEngine.pid || '')}:${port}`;
    const guess = (currentLaunchConfig && currentLaunchConfig.engine === 'strata') || /queue-serve\.sh/.test(currentLaunchCommand) ? 'Strata' : 'llama';
    if (ownEngineProbe.key !== key || (!ownEngineProbe.engine && Date.now() - ownEngineProbe.at > 30000)) {
        const probe = { key, engine: null, at: Date.now() };
        ownEngineProbe = probe;
        engineSampler.engineAt(port).then((e) => { if (ownEngineProbe === probe) probe.engine = e; }).catch(() => {});
    }
    return { lane: laneTps.OWN_LANE, itemId: key, port, engine: ownEngineProbe.engine || guess };
}
function ownServerRecord(own, now) {
    const devs = (lastServerTelemetry && lastServerTelemetry.stats && lastServerTelemetry.stats.devices) || [];
    const gpu = laneTps.joinCardLabels(devs.filter((d) => (d.host || 'local') === 'local').map((d) => d.label));
    const model = modelNameFromPath(currentModel) || (currentModel ? path.basename(String(currentModel)) : null);
    return laneTps.ownServerLane({ engine: own.engine, port: own.port, gpu, model, sample: ownSampler.sample(own.lane), stdout: liveProgress, now });
}
function lanesLive() {
    const now = Date.now();
    let lanes = [];
    try { lanes = plugins.call('monitor.lanes', { now, stats: lastServerTelemetry && lastServerTelemetry.stats }) || []; } catch { lanes = []; }
    const own = ownServerTarget();
    ownSampler.setTargets(own ? [own] : []);
    // The dashboard's own server (2026-11-02), unless a lane's engine IS that server (then it is shown once, as the lane).
    if (own && !lanes.some((l) => l.enginePort && l.enginePort === own.port)) lanes = [...lanes, ownServerRecord(own, now)];
    if (!lanes.length) return { combined: false, at: now, lanes: [], totals: laneTps.totalsOf([]) };
    return { at: now, ...laneTps.combine(lanes) };
}
// The telemetry loop takes ONE snapshot per tick -- every GPU plus every busy server's phase and rates -- and the
// sidebar, the telemetry charts (history) and Monitor all read that same tick (GET /api/telemetry/latest: {t, stats,
// lanes, live}).
let lanesLiveFull = [];   // the last lanesForMonitor()'s whole lane records (lanesLive): what a request series samples
function lanesForMonitor() {
    lanesPolledAt = Date.now();        // keeps the engine samplers going with no browser open: history records lanes too
    const L = lanesLive();
    lanesLiveFull = L.lanes || [];
    return lanesLiveFull.map((l) => ({ lane: l.lane, label: l.label, gpu: l.gpu || null, engine: l.engine || null, item: l.item || null, model: l.model || null,
        ...(l.own ? { own: true } : {}),   // the dashboard's own server (2026-11-02)
        phase: l.phase || 'idle', gen: l.gen || 0, prefill: l.prefill || 0, progress: l.progress ?? null, connected: !!l.connected,
        // `shown` (2026-10-29): what every view shows for this lane (lib/lanetps.js shownRates) -- the telemetry tick's
        // `totals` and dash-cli's TOKENS rows are its sum, as the sidebar's are on the lanes answer
        shown: l.shown || laneTps.shownRates(l),
        runner: l.runner || null, task: l.task || null, index: l.index ?? null, total: l.total ?? null }));
}
let lanesForMonitorLast = [];
// A finished request on a lane (a plugin's): one Monitor row (ctx.broadcastLaneCompletion)
function broadcastLaneCompletion(row) {
    try { broadcastState(`LANE_COMPLETION:${JSON.stringify(row)}`); } catch { /* a Monitor row is best-effort */ }
}
// A plugin's named event on the status stream (ctx.broadcastEvent): `event: <name>`, which the browser's onmessage never
// sees, wrapped in the normal state envelope so dash-cli, which reads every data: line as state, is not blanked by it
// (lib/sweep.js skips non-`data:` frames). The bench plugin's `codebench` live updates.
function broadcastNamedEvent(name, value) {
    if (!/^[a-z][a-z0-9-]*$/.test(String(name))) return;
    const data = JSON.stringify({ state: serverState, model: currentModel, isRpc, log: '', error: '', loadStartTime, startedAt: serverStartedAt, finalLoadTime, launchCommand: currentLaunchCommand, launchConfig: currentLaunchConfig, [name]: value });
    for (const c of clients) { try { c.write(`event: ${name}\ndata: ${data}\n\n`); } catch { /* reaped by the heartbeat */ } }
}
// An external server's exact prefill rate, from a plugin's tap (ctx.externalPrefill): the live prefill card.
function externalPrefill(t) {
    if (externalSource && Number(t.prompt_n) >= 32 && Number(t.prompt_per_second) > 0) {
        externalSource.prefillTps = +Number(t.prompt_per_second).toFixed(2);
        broadcastState(`PREFILL_PROGRESS:1.00:${Number(t.prompt_per_second).toFixed(2)}:${Number(t.prompt_n)}:${Number(t.prompt_per_second).toFixed(2)}`);
    }
}

// --- LIVE TICKS ON THE STATUS STREAM (2026-10-22) ---
// Kyle: "cloudflare says lab.kylebaker.io got 65.1k requests in the last 24 hours ... that's an internal site ... sounds
// like some terrible inefficiency" (lab.* was this dashboard until the swap that night). The page polled
// GET /api/telemetry/latest every second, hidden tabs included, and GET /api/lanes/live every second while a lane was
// busy: 99-154 requests a minute from one open tab, each a Cloudflare request on the tunnel. A client that opens the
// stream as /api/status?ticks=1 gets both pushed instead, as NAMED events: `telemetry` with every reading the telemetry
// loop takes (the GET's body), `lanes` every LANES_TICK_MS (the GET's body). Named, and only to clients that ask:
// dash-cli and lib/sweep.js read every data: line of this stream as a state envelope, and script.js's 'stopped' branch
// redraws on every plain frame (see the note above lanesLive). The GET routes stay, for a stream that has gone quiet.
const LANES_TICK_MS = 1000;
const tickClients = new Set();
const tickFrame = (event, body) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
function sendTick(event, body) {
    if (!tickClients.size) return;
    const frame = tickFrame(event, body);
    for (const c of tickClients) { try { c.write(frame); } catch { /* gone: its 'close' removes it */ } }
}
/** GET /api/lanes/live's answer, and the `lanes` tick's: a browser is watching, so the lane engine sampler keeps going. */
function lanesLiveAnswer() {
    lanesPolledAt = Date.now();
    try { return lanesLive(); } catch (e) { return { combined: false, error: e.message }; }
}
setInterval(() => { if (tickClients.size) sendTick('lanes', lanesLiveAnswer()); }, LANES_TICK_MS).unref();
// EDGES (2026-10-22, Kyle: the Live view's "generating / reading the prompt" strip "seems ... a second or two late"). Measured
// that day on local-gpu: the tap's first token reached the strip 2.1 s later at the median (the engine poll ~1 s, this
// 1 s tick, then the page's own 1 s redraw). A lane's edge -- its tap's request / first token / end, or its engine's
// phase changing -- now sends the lanes answer within LANES_EDGE_MS, marked `edge: true` (the page redraws the strip on
// it, and leaves the sidebar's 1 s series alone). Coalesced: one frame for a burst (an end and the next request).
const LANES_EDGE_MS = 25;
let lanesEdgeTimer = null;
function lanesEdge() {
    if (!tickClients.size || lanesEdgeTimer) return;
    lanesEdgeTimer = setTimeout(() => { lanesEdgeTimer = null; sendTick('lanes', { ...lanesLiveAnswer(), edge: true }); }, LANES_EDGE_MS);
}

// --- SSE HEARTBEAT ---
// Comment-line keepalives on /api/status so idle SSE connections don't get
// reaped by proxies, terminals, or idle timeouts. SSE spec: lines starting
// with ':' are comments -- the browser EventSource and the llama-cli TUI both
// ignore them (the CLI uses them to detect a healthy but quiet stream).
// .unref(): a test harness that closes the server should not be held open by
// this timer.
setInterval(() => {
    const deadClients = [];
    for (const client of clients) {
        try {
            client.write(': ping\n\n');
        } catch (err) {
            deadClients.push(client);
        }
    }
    if (deadClients.length > 0) clients = clients.filter(c => !deadClients.includes(c));
}, 15000).unref();

// --- ATTACHED-ENGINE LIVENESS (handoff C, 12-10) ---
// The engine Chat attached to (a lane's kept engine) can die under it -- the runner stopped it, or it crashed -- and
// then attachedEngine stays set: Chat routes to a dead port, the lane's cards stay held, /api/start refuses with
// "another engine is running". Reap on a quiet interval: when the pid probe says ESRCH, let go (the take-over side
// already forgets the handover on its own liveness check; this frees Chat and the cards).
setInterval(() => {
    if (attachedEngineIsDead(attachedEngine, (pid, sig) => process.kill(pid, sig))) {
        console.log(`[attach] the engine on :${attachedEngine.port} (pid ${attachedEngine.pid}) is gone: letting go`);
        detachEngine();
    }
}, 15000).unref();

// --- REMOTE ACCESS: Cloudflare tunnel + hard password gate ---
// `cloudflared tunnel --url http://127.0.0.1:PORT` (trycloudflare, no
// account) publishes this dashboard to a random https://xxx.trycloudflare.com.
// With dashboard.config.json `remoteAccess.tunnelConfig` set, a NAMED tunnel
// (`cloudflared tunnel --config <file> run`) publishes it at a fixed hostname
// instead (`remoteAccess.url`: https://ai.kylebaker.io; lab.kylebaker.io is the public site, the public site's server.js -- the two
// names were the other way round until 2026-10-22) -- same gate.
// Because cloudflared forwards from localhost, tunnel traffic and local
// traffic are indistinguishable by IP -- so the gate is GLOBAL while the
// tunnel is up: EVERY request (static files, REST, SSE) must authenticate
// before any dashboard bytes are served. The only unauthenticated response is
// the gate page itself (it has to be, in order to collect the password).
// Stopping the tunnel drops the gate; local use is exactly as before.
//
// Credentials: the password is PBKDF2-HMAC-SHA256 (200k iters) against a
// random per-boot salt (never persisted -- a restart revokes everything).
// Two auth paths, both checked per request:
//   - Authorization: Bearer <password>  (CLI on another machine; TLS via the
//     tunnel edge, and the gate means the password only ever crosses a link
//     the operator just unlocked)
//   - mc_session=<random token> cookie  (browsers, after /api/tunnel/login;
//     tokens live in memory and die with the process)
const crypto = require('crypto');
let tunnelProcess = null;
let tunnelUrl = null;
let tunnelSalt = null;
let tunnelPasswordHash = null;
// Stable password fingerprint for signing browser sessions: HMAC of the password under the on-disk
// session secret. tunnelPasswordHash can't be used for that -- its salt is random PER BOOT, so signing
// with it invalidated every browser's cookie on every restart (fixed 2026-10-01).
let tunnelPasswordTag = null;
let tunnelStarting = false;
const tunnelSessions = new Set();

function tunnelGateActive() {
    return tunnelProcess !== null || tunnelStarting;
}

// THE ALWAYS-ON GATE (Kyle 2026-12-02, lib/gate.js alwaysGatePassword): with remoteAccess.passwordFile set, the password
// is required on every interface whether or not the tunnel runs -- armed before the server listens, and again whenever
// the tunnel stops (stopTunnel drops the tunnel's own copy). Local scripts send it as a Bearer (they read the same file).
let alwaysGate = false;
function armAlwaysGate() {
    const ra = { ...(dashboardConfig.remoteAccess || {}), passwordFile: getRemoteAccessConfig().passwordFile };
    const r = gateModel.alwaysGatePassword(ra, (f) => fsSync.readFileSync(f, 'utf-8'));
    if (!r.password) {
        if (ra.passwordFile) console.error(`[gate] NOT armed: ${r.why}`);
        alwaysGate = false;
        return false;
    }
    tunnelSalt = crypto.randomBytes(32);
    tunnelPasswordHash = hashTunnelPassword(r.password, tunnelSalt);
    tunnelPasswordTag = crypto.createHmac('sha256', sessionSecret().key).update('tunnel-password:' + String(r.password)).digest('hex');
    alwaysGate = true;
    return true;
}
function gateActive() {
    return tunnelGateActive() || alwaysGate;
}

function hashTunnelPassword(password, salt) {
    return crypto.pbkdf2Sync(String(password), salt, 200000, 64, 'sha256');
}

// Browser sessions are SIGNED tokens, not entries in a Set: the Set lived in this process's memory,
// so every `pm2 restart dashboard` logged every open page out, and a page that had loaded before the
// restart got 401s on its next fetch -- shown as misleading "no scored result" errors (Kyle,
// 2026-09-25). A token is `s1.<epoch>.<expiry>.<hmac>`, keyed by a secret kept on disk (0600) plus
// the current password hash, so it survives restarts but not a password change. stopTunnel() bumps
// the epoch, which still logs everyone out when the tunnel is cycled, as the Set.clear() did.
const SESSION_SECRET_FILE = path.join(os.homedir(), '.config', 'ai-dashboard', 'session-secret.json');
let _sessionSecret = null;   // read once; bumpSessionEpoch() updates it in place
function sessionSecret() {
    if (_sessionSecret) return _sessionSecret;
    try { const j = JSON.parse(fsSync.readFileSync(SESSION_SECRET_FILE, 'utf-8')); if (j && j.key) return (_sessionSecret = j); } catch { /* first use */ }
    const j = _sessionSecret = { key: crypto.randomBytes(32).toString('hex'), epoch: 1 };
    try { fsSync.mkdirSync(path.dirname(SESSION_SECRET_FILE), { recursive: true }); fsSync.writeFileSync(SESSION_SECRET_FILE, JSON.stringify(j), { mode: 0o600 }); } catch { /* sessions then last only this process */ }
    return j;
}
function sessionSig(epoch, exp) {
    const s = sessionSecret();
    return crypto.createHmac('sha256', s.key + ':' + (tunnelPasswordTag || '')).update(`${epoch}.${exp}`).digest('hex');
}
const SESSION_MAX_AGE_S = 30 * 86400;   // 30 days; cycling the tunnel (epoch bump) or changing the password still logs everyone out
function mintSession(maxAgeS = SESSION_MAX_AGE_S) {
    const epoch = sessionSecret().epoch, exp = Math.floor(Date.now() / 1000) + maxAgeS;
    return `s1.${epoch}.${exp}.${sessionSig(epoch, exp)}`;
}
function validSignedSession(v) {
    const m = /^s1\.(\d+)\.(\d+)\.([0-9a-f]{64})$/.exec(String(v || ''));
    if (!m || !tunnelPasswordTag) return false;
    if (Number(m[1]) !== sessionSecret().epoch || Number(m[2]) < Date.now() / 1000) return false;
    const want = Buffer.from(sessionSig(Number(m[1]), Number(m[2])), 'hex'), got = Buffer.from(m[3], 'hex');
    return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function bumpSessionEpoch() {
    const s = sessionSecret(); s.epoch = (s.epoch || 1) + 1;
    try { fsSync.writeFileSync(SESSION_SECRET_FILE, JSON.stringify(s), { mode: 0o600 }); } catch { /* ignore */ }
}

function verifyTunnelPassword(password) {
    if (!tunnelPasswordHash || !tunnelSalt) return false;
    const candidate = hashTunnelPassword(password, tunnelSalt);
    return crypto.timingSafeEqual(candidate, tunnelPasswordHash);
}

// A Bearer password is checked on EVERY request that carries it, and the check is a PBKDF2 of 200k iterations: ~110 ms
// of this one thread each time (2026-10-22). Browsers never pay it (signed session cookies, an HMAC); scripts that send
// the password as a Bearer did (dash-cli, the laptop thermal guards, the harness). So the last Bearer that matched is
// remembered as a SHA-256 digest, for the current password hash only: the tunnel's next start (new salt, maybe a new
// password) forgets it. A wrong password still costs the full PBKDF2, as before.
let bearerOk = { hash: null, digest: null };
function bearerMatches(token) {
    if (!tunnelPasswordHash) return false;
    const digest = crypto.createHash('sha256').update(String(token)).digest();
    if (bearerOk.hash === tunnelPasswordHash && bearerOk.digest && crypto.timingSafeEqual(digest, bearerOk.digest)) return true;
    if (!verifyTunnelPassword(token)) return false;
    bearerOk = { hash: tunnelPasswordHash, digest };
    return true;
}

// A single random token minted at startup for lib/sweep.js's loopback calls.
// The headless sweep runner drives this server's own /api/start|chat|stop over
// 127.0.0.1, which the tunnel gate would otherwise 401. Checked separately from
// `tunnelSessions` on purpose: stopTunnel() clears that Set, and a sweep must
// not lose its authorization just because the tunnel was cycled mid-run. The
// token is never written to disk, logged, or sent anywhere off-process, so it
// grants nothing to anyone who couldn't already read this process's memory.
const INTERNAL_SESSION = crypto.randomBytes(32).toString('hex');

// remoteAccess.allowIps: peers trusted without the password, matched on the
// SOCKET's remote address (never a header -- X-Forwarded-For/CF-Connecting-IP
// are client-controlled). Meant for Tailscale peers hitting :3000 directly.
// Loopback entries are dropped: cloudflared forwards tunnel traffic from
// 127.0.0.1, so allowing loopback would open the public tunnel to everyone.
function gateAllowedIp(req) {
    const list = (dashboardConfig.remoteAccess || {}).allowIps;
    if (!Array.isArray(list) || !list.length) return false;
    const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    if (!ip || ip === '::1' || ip.startsWith('127.')) return false;
    return list.some(a => String(a).trim() === ip);
}

function tunnelAuthenticated(req) {
    if (gateAllowedIp(req)) return true;
    const bearer = req.headers['authorization'];
    if (typeof bearer === 'string' && bearer.startsWith('Bearer ') && bearer.trim().length > 7) {
        if (bearerMatches(bearer.slice(7).trim())) return true;
    }
    const cookie = req.headers['cookie'];
    if (typeof cookie === 'string') {
        for (const part of cookie.split(';')) {
            const eq = part.indexOf('=');
            if (eq === -1) continue;
            const name = part.slice(0, eq).trim();
            const value = part.slice(eq + 1).trim();
            if (name === 'mc_session' && (value === INTERNAL_SESSION || tunnelSessions.has(value) || validSignedSession(value))) return true;
        }
    }
    return false;
}

const TUNNEL_GATE_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LM-Dash — locked</title>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
  body { background: #0a0a0f; color: #d4d4d8; font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  .card { background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 2.5rem 2rem; width: min(22rem, 90vw); text-align: center; }
  h1 { font-size: 1.1rem; margin: 0 0 .25rem; color: #818cf8; }
  p.sub { font-size: .8rem; color: #71717a; margin: 0 0 1.5rem; }
  input { width: 100%; box-sizing: border-box; background: #09090b; border: 1px solid #3f3f46; border-radius: 8px; color: #e4e4e7; padding: .6rem .75rem; font-size: .9rem; }
  button { width: 100%; box-sizing: border-box; margin-top: .75rem; background: #4f46e5; border: 0; border-radius: 8px; color: #fff; padding: .6rem; font-size: .9rem; font-weight: 600; cursor: pointer; }
  button:disabled { background: #3f3f46; cursor: default; }
  .err { color: #f87171; font-size: .8rem; min-height: 1.2em; margin: .75rem 0 0; }
</style>
</head>
<body>
<div class="card">
  <h1>LM-Dash</h1>
  <p class="sub">This dashboard is password-protected.</p>
  <form id="f" autocomplete="off">
    <input type="password" id="pw" placeholder="password" autofocus>
    <button id="go" type="submit">Unlock</button>
  </form>
  <p class="err" id="err"></p>
</div>
<script>
${gateModel.GATE_PAGE_SCRIPT}
</script>
</body>
</html>`;

// The KBIO favicon set (experiment-1/favicon-kbio/, copied into this dir): served by the static route below, and
// reachable before the gate's password.
const SITE_ICONS = new Set(['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png']);
// What a locked browser may also fetch (2026-11-27): the web app manifest, so the dashboard installs as an app (a PWA)
// from its tunnel address. It names the app and its icons; nothing of the dashboard's state.
const SITE_SHELL = new Set([...SITE_ICONS, '/manifest.webmanifest', '/sw.js']);
function tunnelGateResponse(req, res) {
    // Browsers hitting a page get the gate form; API/SSE clients get 401 JSON
    // (the CLI turns it into a password prompt). No dashboard bytes either way.
    const wantsHtml = req.method === 'GET' && /html/i.test(String(req.headers['accept'] || ''));
    if (wantsHtml) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(TUNNEL_GATE_PAGE);
    }
    res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'authentication required (the dashboard password)' }));
}

function getRemoteAccessConfig() {
    const r = dashboardConfig.remoteAccess || {};
    const tunnelConfig = toNonEmptyString(r.tunnelConfig);
    return {
        binary: toNonEmptyString(r.cloudflared) || 'cloudflared',
        tunnelConfig: tunnelConfig ? expandPath(tunnelConfig) : null,
        url: toNonEmptyString(r.url) || null,
        autoStart: r.autoStart === true,
        passwordFile: toNonEmptyString(r.passwordFile)
            ? expandPath(toNonEmptyString(r.passwordFile))
            : null,
    };
}

function stopTunnel() {
    if (tunnelProcess) {
        try { tunnelProcess.kill('SIGTERM'); } catch { /* already gone */ }
        tunnelProcess = null;
    }
    tunnelUrl = null;
    tunnelSalt = null;
    tunnelPasswordHash = null;
    tunnelPasswordTag = null;
    tunnelSessions.clear();
    bumpSessionEpoch();   // signed sessions too: cycling the tunnel still logs everyone out
    tunnelStarting = false;
    if (alwaysGate) armAlwaysGate();   // the always-on gate stays (2026-12-02): stopping the tunnel never opens the dashboard
}

// Start a trycloudflare quick tunnel to this dashboard and wait (up to 30 s)
// for the URL to appear in cloudflared's logs. The PASSWORD is required up
// front -- the gate arms as soon as this returns, so there is no window where
// the tunnel is public but unguarded.
function startTunnel(password) {
    return new Promise((resolve, reject) => {
        if (tunnelGateActive()) return reject(new Error('tunnel already running'));
        if (typeof password !== 'string' || password.length < 4) {
            return reject(new Error('password required (min 4 characters)'));
        }
        // Known as soon as the gate arms (tunnelStarting), so a valid cookie works through the startup window
        // instead of bouncing to the login page until cloudflared reports up.
        tunnelPasswordTag = crypto.createHmac('sha256', sessionSecret().key).update('tunnel-password:' + String(password)).digest('hex');
        const ra = getRemoteAccessConfig();
        const args = ra.tunnelConfig
            ? ['tunnel', '--no-autoupdate', '--config', ra.tunnelConfig, 'run']
            : ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'];
        let proc;
        try {
            proc = spawn(ra.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (err) {
            return reject(new Error('failed to start cloudflared: ' + err.message));
        }
        let settled = false;
        const fail = (msg) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { proc.kill('SIGTERM'); } catch { /* ignore */ }
            // A failed start must NOT leave the gate armed with no usable
            // password -- that would lock the operator out of their own
            // dashboard. Clear every bit of tunnel state.
            if (tunnelProcess === proc) tunnelProcess = null;
            tunnelStarting = false;
            tunnelUrl = null;
            tunnelSalt = null;
            tunnelPasswordHash = null;
            tunnelPasswordTag = null;
            if (alwaysGate) armAlwaysGate();   // the always-on gate is the file's: a failed tunnel never disarms it
            reject(new Error(msg));
        };
        // A quick tunnel is up once it prints its random URL; a named tunnel
        // once it registers an edge connection (its URL is fixed, from config).
        const upRe = ra.tunnelConfig ? /Registered tunnel connection/i : /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
        const onOutput = (data) => {
            const m = String(data).match(upRe);
            if (m && !settled) {
                settled = true;
                clearTimeout(timer);
                tunnelUrl = ra.tunnelConfig ? (ra.url || 'named tunnel') : m[0];
                tunnelStarting = false; // success: no longer "starting" (the status endpoint and the UI badge depend on this flipping)
                tunnelSalt = crypto.randomBytes(32);
                tunnelPasswordHash = hashTunnelPassword(password, tunnelSalt);
                resolve(tunnelUrl);
            }
        };
        proc.stdout.on('data', onOutput);
        proc.stderr.on('data', onOutput);
        proc.on('error', (err) => fail(err.code === 'ENOENT' ? 'cloudflared not found on this host' : 'cloudflared error: ' + err.message));
        proc.on('exit', (code) => {
            if (!settled) return fail(`cloudflared exited before the tunnel came up (code ${code})`);
            // Unexpected death after a successful start -- clear state so the
            // UI/CLI don't believe a dead tunnel is still public. A deliberate
            // stop has already cleared tunnelProcess, so it is not restarted.
            if (tunnelProcess !== proc) return;
            stopTunnel();
            scheduleTunnelAutoStart('tunnel exited unexpectedly');
        });
        tunnelStarting = true;
        tunnelProcess = proc;
        const timer = setTimeout(() => fail('cloudflared tunnel did not come up within 30 s'), 30000);
    });
}

// --- TUNNEL AUTOSTART ---
// With remoteAccess.autoStart and remoteAccess.passwordFile set, the tunnel
// comes up when the dashboard starts (e.g. at boot, with no one there to use
// the toggle), gated by the password in that file. Retries every 60 s while
// the network or cloudflared is not ready, and after an unexpected exit.
let tunnelAutoStartTimer = null;
async function autoStartTunnel() {
    tunnelAutoStartTimer = null;
    const ra = getRemoteAccessConfig();
    if (!ra.autoStart || tunnelGateActive()) return;
    if (!ra.passwordFile) {
        console.error('tunnel autostart: remoteAccess.passwordFile is not set; not starting');
        return;
    }
    let password;
    try {
        password = (await fs.readFile(ra.passwordFile, 'utf-8')).trim();
    } catch (err) {
        console.error(`tunnel autostart: cannot read ${ra.passwordFile}: ${err.message}; not starting`);
        return;
    }
    try {
        const url = await startTunnel(password);
        console.log(`tunnel autostart: up at ${url}`);
        broadcastState('', `tunnel up: ${url}`);
    } catch (err) {
        scheduleTunnelAutoStart(err.message);
    }
}
function scheduleTunnelAutoStart(reason) {
    if (!getRemoteAccessConfig().autoStart || tunnelAutoStartTimer) return;
    console.error(`tunnel autostart: ${reason}; retrying in 60 s`);
    tunnelAutoStartTimer = setTimeout(autoStartTunnel, 60000);
}

// --- SAFE REQUEST BODY PARSER ---
function parseBody(req, maxSize = MAX_BODY_SIZE) {
    return new Promise((resolve, reject) => {
        let body = '';
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > maxSize) {
                req.destroy();
                return reject(new Error('Payload too large'));
            }
            body += chunk;
        });
        req.on('end', () => resolve(body));
        req.on('error', reject);
    });
}

// --- GGUF MODEL ROOTS ---
// Scanned in this order by lib/modelscan.js, and the first path a file is reached by wins:
// ROOT/models first (it holds symlinks into /data/models, and saved profiles store those paths),
// then /data/models (where downloads land; a model there with no symlink used to be invisible),
// then the HF hub cache, then dashboard.config.json `modelDirs` (e.g. an external drive).
function modelRoots() {
    return [
        { dir: path.join(ROOT_DIR, 'models'), source: 'local' },
        { dir: '/data/models', source: 'local' },
        { dir: HF_CACHE_DIR, source: 'huggingface' },
        ...(dashboardConfig.modelsRoot ? [{ dir: dashboardConfig.modelsRoot, source: 'local' }] : []),
        ...(dashboardConfig.modelDirs || []).map((dir) => ({ dir, source: 'local' })),
    ];
}

// --- SSH EXECUTION (SECURE & CORRECTED) ---
// "user@host" or a bare ~/.ssh/config alias ("laptop"). No leading '-', so a
// target can never be read by ssh as an option.
function isValidSSHHost(host) {
    return /^([a-zA-Z0-9._-]+@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(String(host || ''));
}

async function runSSHCommand(host, command) {
    if (!isValidSSHHost(host)) throw new Error('Invalid SSH host format');
    return new Promise((resolve, reject) => {
        // Pass command as a single trailing argument so SSH sends it verbatim to the remote shell
        const ssh = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, command]);
        // A remote command that never closes its output (e.g. a badly detached
        // background process) would otherwise hang the HTTP request forever.
        const timer = setTimeout(() => ssh.kill('SIGKILL'), 30000);
        ssh.on('exit', () => clearTimeout(timer));
        let stdout = '', stderr = '';
        ssh.stdout.on('data', d => stdout += d);
        ssh.stderr.on('data', d => stderr += d);
        ssh.on('close', code => {
            if (code === 0) resolve({ stdout, stderr });
            else reject(new Error(stderr || `SSH exited with code ${code}`));
        });
        ssh.on('error', reject);
    });
}

// --- PORT CLEANUP --- (2026-10-17: lib/gpusafety.js cleanupPortSafely, at startup only; `fuser -k` is gone)

// --- SHARED ARG BUILDER ---
// Flags common to both launch modes (Docker+RPC and local-multi-gpu). `mapModelPath`
// remaps host paths to container paths in Docker mode, or is the identity function
// for a directly-spawned local process. `deviceArgs` is the mode-specific device/split
// selection (--rpc+--split-mode for Docker RPC, or -dev+--split-mode for local Vulkan),
// injected at the same position the old RPC-only block used to occupy.
// --- FLAG REFERENCE (searchable popover in the UI) ---
// Parses `llama-server --help`'s output into {flags, description, section,
// insertText, primaryFlag} entries. Description text is column-aligned at a
// fixed indent (verified against real output: 40 chars) rather than "first
// big gap after the flag names", which breaks on short/long alias pairs like
// "-c,    --ctx-size N" (the gap between "-c," and "--ctx-size" would
// otherwise look like the flags/description boundary). A flag-name group that
// overflows past that column with no room for a trailing padding gap (e.g.
// "--prefill-assistant, --no-prefill-assistant") has no description on its
// own line -- the actual description is the following indented line(s),
// handled by the continuation-line branch below.
const HELP_DESC_COLUMN = 40;
// Help text is static per binary, not globally -- different builds (e.g.
// CUDA+Vulkan vs Vulkan-only) can expose different flags, so this is keyed by
// build id rather than a single cached value.
const cachedFlagReferenceByBuild = new Map();
function parseHelpFlags(helpText) {
    const lines = helpText.split('\n');
    const entries = [];
    let currentSection = 'general';
    for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (/^-{3,}.*-{3,}$/.test(line.trim())) {
            currentSection = line.trim().replace(/^-+\s*/, '').replace(/\s*-+$/, '');
            continue;
        }
        if (!line.trim()) continue;
        if (!/^\s/.test(line)) {
            const candidateFlagPart = line.slice(0, HELP_DESC_COLUMN);
            let flagPart, descPart;
            if (candidateFlagPart.trimEnd().length < HELP_DESC_COLUMN) {
                flagPart = candidateFlagPart.trim();
                descPart = line.slice(HELP_DESC_COLUMN).trim();
            } else {
                flagPart = line.trim();
                descPart = '';
            }
            entries.push({ flags: flagPart, description: descPart, section: currentSection });
        } else if (entries.length > 0) {
            const last = entries[entries.length - 1];
            last.description = (last.description ? last.description + ' ' : '') + line.trim();
        }
    }
    for (const e of entries) {
        const flagTokens = e.flags.match(/--?[\w-]+/g) || [];
        const longForm = [...flagTokens].reverse().find(t => t.startsWith('--')) || flagTokens[flagTokens.length - 1] || '';
        const withoutFlags = e.flags.replace(/^(-{1,2}[\w-]+,?\s*)+/, '').trim();
        e.insertText = withoutFlags ? `${longForm} ` : longForm;
        e.primaryFlag = longForm;
    }
    return entries;
}

// True when the build's parsed --help reference lists the flag. The cache is
// warmed at boot (initServer) and lazily filled by /api/flags; a build with
// NO cached reference yet is assumed modern (every current build has had
// these flags for a long time, and a genuinely old build would reject an
// unknown flag loudly at launch -- visible in the log, not a silent misfire).
function buildSupportsFlag(buildId, flag) {
    const flags = cachedFlagReferenceByBuild.get(buildId);
    if (!flags || flags.length === 0) return true;
    return flags.some((f) => (f.flags || '').includes(flag));
}

// Coerce a UI/API value to a finite number, or undefined when it's missing,
// empty, or not numeric. Number.isNaN() alone is NOT sufficient: it doesn't
// coerce, so '' and 'abc' sail through it, and an empty string would emit a
// flag with no value (e.g. `--top-k` "").
function toFiniteNumber(v) {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'boolean') return undefined;
    if (typeof v === 'string' && v.trim() === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
}

// Coerce to a non-empty trimmed string, or undefined. Preserves "0" (unlike
// `v || undefined`, which would drop a legitimate zero).
function toNonEmptyString(v) {
    if (v === null || v === undefined) return undefined;
    const s = String(v).trim();
    return s.length > 0 ? s : undefined;
}

function buildLlamaArgs(config, { mapModelPath, deviceArgs }) {
    // Validate the required knobs up front so a malformed config fails with a
    // clear message instead of spawning `llama-server -m undefined -c NaN`
    // (a blank ctx/ngl field reaches us as NaN -> JSON null).
    const modelPath = toNonEmptyString(config.modelPath);
    if (!modelPath) throw new Error('modelPath is required');

    const ctx = toFiniteNumber(config.ctx);
    const ngl = toFiniteNumber(config.ngl);
    if (ctx === undefined || ngl === undefined) {
        throw new Error('ctx and ngl must be numbers');
    }

    // Port: the dashboard's own model server defaults to 8097 (never 8080, which
    // belongs to the local-gpu benchmark lane's record-proxy).
    const port = toFiniteNumber(toNonEmptyString(config.port) || '8097');
    if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('port must be an integer between 1 and 65535');
    }

    const args = ['-m', mapModelPath(modelPath),
        '-c', String(ctx), '-ngl', String(ngl),
        '--host', getLlamaHost(), '--port', String(port), '--metrics'];

    if (config.fa) args.push('-fa', 'on');
    const cacheK = toNonEmptyString(config.cacheK);
    if (cacheK) args.push('--cache-type-k', cacheK);
    const cacheV = toNonEmptyString(config.cacheV);
    if (cacheV) args.push('--cache-type-v', cacheV);
    // specType is a comma-separated list of strategies (llama-server accepts
    // e.g. `--spec-type draft-mtp,ngram-simple`); older configs stored a
    // single value, which is just a one-item list.
    const specType = toNonEmptyString(config.specType);
    if (specType) {
        args.push('--spec-type', specType);
        const specDraftNMax = toFiniteNumber(config.specDraftNMax);
        args.push('--spec-draft-n-max', String(specDraftNMax !== undefined ? specDraftNMax : 2));
        const specDraftNMin = toFiniteNumber(config.specDraftNMin);
        if (specDraftNMin !== undefined) {
            args.push('--spec-draft-n-min', String(specDraftNMin));
        }
        const specDraftModel = toNonEmptyString(config.specDraftModel);
        if (specDraftModel) args.push('--spec-draft-model', specDraftModel);
        // Shared ngram knobs: llama-server namespaces them per strategy
        // (--spec-ngram-map-k4v-size-n etc.), so emit the same value for each
        // checked strategy that takes them. Blank fields omit the flags
        // (llama defaults: size-n 12, size-m 48, min-hits 1).
        const ngramFlagStems = { 'ngram-simple': 'ngram-simple', 'ngram-map-k': 'ngram-map-k', 'ngram-map-k4v': 'ngram-map-k4v' };
        for (const type of specType.split(',').map(s => s.trim())) {
            const stem = ngramFlagStems[type];
            if (!stem) continue;
            const sizeN = toFiniteNumber(config.specNgramSizeN);
            if (sizeN !== undefined) args.push(`--spec-${stem}-size-n`, String(sizeN));
            const sizeM = toFiniteNumber(config.specNgramSizeM);
            if (sizeM !== undefined) args.push(`--spec-${stem}-size-m`, String(sizeM));
            const minHits = toFiniteNumber(config.specNgramMinHits);
            if (minHits !== undefined) args.push(`--spec-${stem}-min-hits`, String(minHits));
        }
        args.push('-np', '1');
    }
    const specDraftNgl = toFiniteNumber(config.specDraftNgl);
    if (specDraftNgl !== undefined) args.push('--spec-draft-ngl', String(specDraftNgl));
    // Where the draft/MTP model runs: a LOCAL device id only (same id shape
    // as lib/devices.js, RPC<n> excluded) -- drafting on an RPC worker would
    // put a network round trip in every draft step.
    const specDraftDevice = toNonEmptyString(config.specDraftDevice);
    if (specDraftDevice) {
        if (!/^(?!RPC\d)[A-Za-z]+\d+$/.test(specDraftDevice)) {
            throw new Error('specDraftDevice must be a local device id (e.g. Vulkan1)');
        }
        args.push('--spec-draft-device', specDraftDevice);
    }
    // preserveThinking is a legacy field (older saved profiles) that implies
    // reasoningPreserve -- dedupe so the flag is only emitted once.
    const preserveThinking = !!config.preserveThinking;
    const reasoningPreserve = !!config.reasoningPreserve;
    if (preserveThinking) {
        args.push('--chat-template-kwargs', JSON.stringify({ preserve_thinking: true }));
    }
    if (preserveThinking || reasoningPreserve) {
        args.push('--reasoning-preserve');
    }
    args.push(...deviceArgs);
    const temp = toFiniteNumber(config.temp);
    if (temp !== undefined) args.push('--temp', String(temp));
    const topK = toFiniteNumber(config.topK);
    if (topK !== undefined) args.push('--top-k', String(topK));
    const topP = toFiniteNumber(config.topP);
    if (topP !== undefined) args.push('--top-p', String(topP));
    const minP = toFiniteNumber(config.minP);
    if (minP !== undefined) args.push('--min-p', String(minP));
    const presencePenalty = toFiniteNumber(config.presencePenalty);
    if (presencePenalty !== undefined) args.push('--presence-penalty', String(presencePenalty));
    const repeatPenalty = toFiniteNumber(config.repeatPenalty);
    if (repeatPenalty !== undefined) args.push('--repeat-penalty', String(repeatPenalty));
    const nCpuMoe = toFiniteNumber(config.nCpuMoe);
    // --n-cpu-moe is emitted LAST (below, after argString): llama.cpp applies tensor overrides
    // first-match-wins in command-line order, and -ncmoe appends CPU patterns for layers 0..N-1
    // where it appears. Emitted here, before the argString's `-ot ...=CUDA0` rules, it silently
    // disabled them -- every Flash-Next profile since 2026-09-22 kept its "3060" experts on the CPU.
    // --jinja must precede --chat-template-file -- llama.cpp only accepts a
    // custom (non-built-in) template file when --jinja was already set by the
    // time it processes this flag (see arg.cpp's --chat-template-file help text).
    // So a custom template file forces --jinja even if the checkbox is off.
    const chatTemplateFile = toNonEmptyString(config.chatTemplateFile);
    if (config.jinja || chatTemplateFile) args.push('--jinja');
    if (chatTemplateFile) args.push('--chat-template-file', chatTemplateFile);
    const mmprojPath = toNonEmptyString(config.mmprojPath);
    if (config.mmprojEnabled && mmprojPath) {
        args.push('--mmproj', mmprojPath);
        // Keep the projector in system RAM instead of VRAM (frees ~0.9 GB for
        // the F16 Qwen3.8 mmproj; the vision encoder only runs when an image
        // is actually embedded). That's the dashboard's default: the flag is
        // emitted unless the config explicitly asks for GPU placement
        // (mmprojOffload: true, llama.cpp's own default) -- and only for
        // builds that know the flag (older llama.cpp dies on unknown options).
        if (config.mmprojOffload !== true && buildSupportsFlag(config.build, '--mmproj-offload')) {
            args.push('--no-mmproj-offload');
        }
    }
    // PROJECTION (2026-11-21, lib/projection.js): the refusal-direction control vector, on a build that has
    // --control-vector-mode only; this launch is refused with the reason anywhere else. Off (the default): nothing added.
    if (projectionModel.wanted(config.projection)) args.push(...launchProjectionArgs(config));
    const loadMode = toNonEmptyString(config.loadMode);
    if (loadMode) args.push('-lm', loadMode);
    const verbosity = toFiniteNumber(config.verbosity);
    if (verbosity !== undefined) args.push('-lv', String(verbosity));
    // Item 6: pass-through raw arg string (takes priority when provided).
    // tokenizeCommand (not a plain whitespace split) so quoted spans like
    // `--chat-template-kwargs '{"preserve_thinking": true}'` survive as ONE
    // argument instead of quote-laden fragments.
    const argString = toNonEmptyString(config.argString);
    if (argString) {
        const rawTokens = tokenizeCommand(argString.trim());
        for (let i = 0; i < rawTokens.length; i++) {
            const t = rawTokens[i];
            if (t === '-m' && i + 1 < rawTokens.length) {
                args.push('-m', mapModelPath(rawTokens[++i]));
            } else {
                args.push(t);
            }
        }
    }
    if (nCpuMoe !== undefined) args.push('--n-cpu-moe', String(nCpuMoe));
    return args;
}

// --- LAUNCH COMMAND RESOLUTION (structured config -> command + args) ---
// Shared by /api/preview-command (which only needs the resolved command/args
// to show the user, never spawns anything) and /api/start's fallback path
// (used when the raw-command box is empty). This is the "convenience
// generator" for the box's starting content -- once a user has edited the
// box, THIS function is no longer consulted for that launch; see the
// rawCommand branch in /api/start.
//
// The master always launches natively (no Docker) on an ordered device list
// -- any mix of local GPUs and RPC workers (lib/devices.js). Configs from
// clients that still send deviceA/deviceB/rpcTarget/tensorSplit are converted.
function resolveLaunchCommand(config) {
    // a kit-engine profile (make-profiles.py: the kit's PolyStrata / EXL3 models): the kit's own lmdash-serve starts it,
    // with llm-launch's run config (lib/simplelaunch.js kitLaunchArgs; /api/start's allowlist knows that file by its path)
    if (config.engine === 'kit') {
        const kit = simpleKit();
        if (!kit || !kit.serve) throw new Error('this profile starts through the 8 GB kit\'s lmdash-serve, and no kit with one was found here (dashboard.config.json launcher.kit)');
        return { command: kit.serve, args: simpleLaunch.kitLaunchArgs(config), plan: { devices: [], workers: [], warnings: [] } };
    }
    if (config.engine === 'strata') {
        // `images: true` (the launcher's Images switch) is passed as the option, never read from the overrides (lib/strata.js)
        const baseWhy = strataBaseOk(config.strataBase);
        if (baseWhy) throw new Error(baseWhy);
        const r = strataModel.resolveLaunch(config.strataBase, config, { images: config.images === true });
        const tokens = tokenizeCommand(r.command);
        const command = tokens[0];
        const args = tokens.slice(1);
        const plan = { devices: strataPlanDevices(args), workers: [], warnings: [] };
        return { command, args, plan };
    }
    const command = getLlamaServerBinary(config.build);
    const mapModelPath = (p) => p; // raw host path, no container mount to remap into
    const plan = planLaunchDevices(config);
    // How a launch on several devices is divided (lib/devices.js splitModeOf). `row` in the field is refused here;
    // in the extra arguments it is the user's own text, so it is only warned about.
    const split = devicesModel.splitModeOf(config);
    if (split.problem && split.source === 'field') throw new Error(split.problem);
    if (split.problem) plan.warnings.push(split.problem);
    if (split.overridden) plan.warnings.push(`Extra arguments set the split mode to ${split.mode}; that is what llama-server uses`);
    plan.splitMode = plan.devices.length > 1 ? split.mode : null;
    const deviceArgs = devicesModel.deviceArgs(plan, rpcEndpointFor, { splitMode: config.splitMode });
    // the draft model follows its card when that card's id was re-pointed
    const draft = config.specDraftDevice && plan.idMap[config.specDraftDevice];
    const args = buildLlamaArgs(draft ? { ...config, specDraftDevice: draft } : config, { mapModelPath, deviceArgs });
    return { command, args, plan };
}

// Whether a launch config can read pictures here (the launcher's Images switch, 2026-11-13, lib/images.js): a Strata
// config by its base file, a llama-server launch by its projector path and its build. null without a base file.
function launchImages(config) {
    const c = config || {};
    if (c.engine === 'strata') {
        if (!c.strataBase) return null;
        // a Maya config (2026-11-21): the launcher offers no pictures for it (lib/maya.js resolveLaunch refuses images)
        if (mayaModel.isMayaConfig(c.strataBase)) {
            return { engine: 'maya', supported: false, available: false, projector: null, bytes: null, reader: null, model: null, missing: [], expected: null,
                reason: 'the launcher offers no pictures for Maya configs', cost: '', costLine: '' };
        }
        return imagesModel.strataSupport(strataModel.readConfig(c.strataBase), { basePath: c.strataBase });
    }
    return imagesModel.llamaSupport(c, { buildKnows: (flag) => buildSupportsFlag(c.build, flag) });
}

// IMAGES ON BY DEFAULT FOR A STARTED PROFILE (2026-12-08, Kyle via the coordinator: "it should [be on by default] in
// general"): the Simple launcher and lmdash-cli start send a saved profile's structured config (a profile is saved with
// Images off: LaunchImages.forSave), so here, unless the request is the Advanced launcher's own choice (imagesChosen) or a
// raw command, the profile says "imagesOff": true, or dashboard.config.json "imagesDefault": false (her laptop): where this
// launch can read pictures (launchImages: a projector paired or given, a build that knows --mmproj; Strata's reader), it
// starts with them -- the projector in system RAM (no VRAM). Queue items never come through /api/start.
function withImagesDefault(config, body) {
    if (!config || (body && body.imagesChosen === true) || (config.rawCommand && String(config.rawCommand).trim())) return config;
    if (config.engine === 'kit' || config.imagesOff === true || config.mmprojEnabled === true || config.images === true || !imagesDefaultOn()) return config;
    let probe = config, info = null;
    // a profile without a projector path (the Advanced form fills it from the model scan): the one lib/mmproj.js pairs
    if (config.engine !== 'strata' && !config.mmprojPath && config.modelPath) {
        const p = pairedProjector(String(config.modelPath));
        if (p) probe = { ...config, mmprojPath: p };
    }
    try { info = launchImages(probe); } catch { info = null; }
    if (!info || !info.supported || !info.available) return config;
    if (config.engine === 'strata') return { ...config, images: true };
    return { ...config, mmprojEnabled: true, mmprojPath: info.projector || probe.mmprojPath, mmprojOffload: false };
}
// The projector lib/mmproj.js pairs with a model file: any snapshot of its HF cache repo, else its own folder
function pairedProjector(modelPath) {
    const root = mmprojModel.hfRepoRoot ? mmprojModel.hfRepoRoot(modelPath) : null;
    const dirs = [];
    if (root) { try { for (const s of fsSync.readdirSync(path.join(root, 'snapshots'))) dirs.push(path.join(root, 'snapshots', s)); } catch { /* none */ } } else dirs.push(path.dirname(modelPath));
    const cands = [];
    for (const d of dirs) {
        try { for (const f of fsSync.readdirSync(d)) if (mmprojModel.isMmproj(f)) { const p = path.join(d, f); cands.push({ path: p, mtimeMs: fsSync.statSync(p).mtimeMs }); } } catch { /* none */ }
    }
    try { return mmprojModel.pickMmproj(modelPath, cands); } catch { return null; }
}

// Whether a launch config can take the projection here (the launcher's Projection switch, 2026-11-21, lib/projection.js):
// a Strata config by its base file and engine, a llama-server launch by its build (the option's text in the binary, never
// --help), the vector (dashboard.config.json `projection`) and the model it serves. Never throws: null without a base
// file, else an answer whose `reason` says why not. `wanted` echoes the config's own switch.
function launchProjection(config) {
    const c = config || {};
    try {
        if (c.engine === 'strata') return c.strataBase ? strataModel.projectionSupport(c.strataBase, { wanted: projectionModel.wanted(c.projection) }) : null;
        let binary = null;
        try { binary = getLlamaServerBinary(c.build); } catch { binary = null; }
        const build = getLlamaServerBuilds().find((b) => b && b.id === c.build) || null;
        return projectionModel.llamaSupport(c, { binary, buildId: (build && build.id) || c.build || null, note: build && build.projectionNote });
    } catch (err) {
        return { engine: c.engine === 'strata' ? 'strata' : 'llama-server', supported: false, available: false, wanted: projectionModel.wanted(c.projection), reason: `could not be checked (${err.message})` };
    }
}
// The flags buildLlamaArgs adds for a launch with the switch on; throws the reason when this launch cannot take them.
function launchProjectionArgs(config) {
    const info = launchProjection(config);
    if (!info || !info.available) throw new Error(`Projection: ${(info && info.reason) || 'not available for this launch'}`);
    return info.flags;
}

// "Projector on the card" for a llama-server launch the preview resolved (2026-11-13, Kyle: "grey out the 'projector on
// the card' image option when it doesn't fit, with a tooltip on hover explaining why"; lib/projfit.js). Adds `onCard` to
// the `images` answer when this launch can read pictures. The card's size is the build's cached --list-devices (never a
// probe; totalMib, not freeMib, so a queue item on the card when the probe ran does not count). Never throws: a failed
// estimate is an `onCard` that greys the card out. The command is not touched.
function withOnCard(images, command, args) {
    if (!images || images.engine !== 'llama-server' || !images.available) return images;
    let onCard;
    try {
        const binary = /(^|\/)llama-server$/.test(String(command || '')) ? command : null;
        const detected = cachedDetected(binary) || [];
        const topology = currentTopology(binary);
        onCard = projfitModel.llamaOnCard({
            args, projectorBytes: images.bytes,
            cardMib: (id) => { const d = detected.find((x) => x && x.id === id); return d && d.totalMib > 0 ? d.totalMib : null; },
            cardLabel: (id) => { const c = topologyModel.cardOfId(topology, id); return c ? c.label : null; },
        });
    } catch (err) {
        onCard = { fits: false, estimated: false, reason: `the estimate failed (${err.message})`, title: `On the card is not offered: the VRAM estimate failed (${err.message}). Keep the projector in system RAM.` };
    }
    return { ...images, onCard };
}

// The card(s) an engine with its own launcher (Strata) runs on: the cards its `--gpu` list names by position, else the
// first card -- the rule lib/launchguard.js applies. As launch devices ({ id, name }), so telemetry and the device
// table read it like any other launch. [] while no card is known (the device probe has not answered).
function strataPlanDevices(args) {
    const cards = currentTopology().cards;
    if (!cards.length) return [];
    let list = String(extractLastFlagValue(args || [], '--gpu') || '').split(',');
    // Strata's own configs keep the list in the JSON file (`"gpu": 0` or `"gpu": [0, 1]`), not on the command line.
    const cfgPath = (args || []).find((x) => /\.json$/.test(String(x)));
    if (!extractLastFlagValue(args || [], '--gpu') && cfgPath) {
        try { const g = JSON.parse(fsSync.readFileSync(cfgPath, 'utf8')).gpu; if (g !== undefined && g !== null) list = [].concat(g).map(String); } catch { /* unreadable: first card */ }
    }
    const gpus = list.map((x) => Number(String(x).trim())).filter((n) => String(n) !== 'NaN' && Number.isInteger(n) && n >= 0 && cards[n]);
    return [...new Set(gpus.length ? gpus : [0])].map((n) => ({ id: cards[n].preferredId, name: cards[n].name }));
}

// The device plan for a config: local devices re-pointed at THIS machine's
// cards (lib/topology.js launchDevices, against this build's cached
// --list-devices: an id that moved follows its card, two identical cards stay
// two cards, a card this machine lacks is replaced by one at least as big
// when the profile recorded its size), RPC ids assigned, workers validated.
// `warnings` says what was re-pointed or doesn't match; `idMap` which saved
// ids became which (so --spec-draft-device can follow). While the build's
// device list is unknown nothing is re-pointed, as before.
function planLaunchDevices(config) {
    const binary = launchBinaryOf(config);
    const detected = detectedFor(binary);
    const saved = devicesModel.configDevices(config);
    let devices = saved, warnings = [], idMap = {}, status = 'ready';
    if (detected && detected.length) {
        ({ devices, warnings, idMap, status } = topologyModel.launchDevices(saved, currentTopology(binary), { reference: currentTopology() }));
    }
    const plan = devicesModel.planDevices({ devices }, dashboardConfig.rpcWorkers);
    plan.warnings = warnings;
    plan.idMap = idMap;
    plan.status = status;
    return plan;
}

// The host --rpc dials for an SSH target ("laptop", "user@laptop",
// "user@192.168.1.125"). `ssh -G` applies ~/.ssh/config, so a Host alias's
// HostName -- the LAN IP at home, a Tailscale address away -- is the single
// place to repoint the worker. Falls back to the literal host, minus any
// user@ and :port (the RPC port, rpcWorker.port, is appended separately).
function hostFromRpcTarget(target) {
    const s = String(target || '').trim();
    const literal = (s.split('@').pop() || s).split(':')[0];
    if (!isValidSSHHost(s)) return literal;
    try {
        const out = require('child_process').execFileSync('ssh', ['-G', s],
            { encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
        const m = out.match(/^hostname\s+(\S+)$/m);
        // An IPv6 HostName can't be written as host:port for --rpc.
        return m && !m[1].includes(':') ? m[1] : literal;
    } catch {
        return literal;
    }
}

// Shell-safe quoting for the displayed/copied launch command. JSON.stringify
// is not shell-safe: inside its double quotes, $, backtick, and ! can still
// expand in an interactive shell. Single quotes are inert (except for the
// '\'' escape), so anything not plain-safe gets wrapped in those.
function shellQuoteArg(arg) {
    const s = String(arg);
    if (s.length === 0) return "''";
    // No quoting needed for simple values -- keeps the command readable.
    if (/^[A-Za-z0-9._\/:-]+$/.test(s)) return s;
    return "'" + s.replace(/'/g, "'\\''") + "'";
}

// The displayed/broadcast command stays copy-pasteable and unambiguous about
// argument boundaries (see shellQuoteArg).
function formatCommand(command, args) {
    return [shellQuoteArg(command), ...args.map(shellQuoteArg)].join(' ');
}

// Last occurrence of `flag`'s value (the FOLLOWING token) in a token array --
// later flags override earlier ones, same as the shell / llama-server do.
function extractLastFlagValue(tokens, flag) {
    for (let i = tokens.length - 1; i >= 0; i--) {
        if (tokens[i] === flag && i + 1 < tokens.length) return tokens[i + 1];
    }
    return undefined;
}

// tokenizeCommand: lib/cmdline.js (the raw-command box's shell-lite split; the bench plugin's llama-bench shares it).

// --- SHARED PROCESS SPAWN + LIFECYCLE ---
// Lines that mean the process is actually dying or unusable. Deliberately NOT
// "any line containing 'error:' or 'abort'" -- llama-server logs non-fatal
// client aborts and per-request errors all the time, and the old substring
// check would have SIGTERM'd a healthy model server over any of them. A
// process that exits on its own is handled by the 'close' handler below.
// "failed to fit params to free device memory" was here too, but it's not
// actually fatal: llama.cpp's own common_init_result ctor calls
// common_fit_params(), ignores its return value, and proceeds to
// llama_model_load_from_file() regardless. It fires whenever -ngl/-ts are
// pinned and the config is close to the edge (which ours always is), and the
// real allocator frequently succeeds anyway -- killing on sight of this line
// was aborting launches that would have come up fine. Genuine failures still
// surface via the 'ready' timeout or a real exit/crash (see 'close' handler).
const FATAL_LINE_RE = /llama_server: fatal error|segfault|out of memory/i;

// An allocator out-of-memory line while the model is still loading (e.g.
// `ggml_backend_cuda_buffer_type_alloc_buffer: ... cudaMalloc failed: out of
// memory` during compute-buffer reservation). llama.cpp can still recover from
// these, so they aren't fatal until the model is up.
function isRecoverableLoadOom(line) {
    return (serverState === 'starting' || serverState === 'loading')
        && /out of memory/i.test(line)
        && !/llama_server: fatal error|segfault/i.test(line);
}
// The master is always a directly-spawned llama-server binary now (no Docker
// invocation). `onErrorCleanup`, if given, is called (in addition to
// `proc.kill()`) when handleLogs detects an abort/OOM/error line -- currently
// always omitted, since a direct spawn has nothing extra to tear down; kept
// as a hook for whatever future launch path might need one.
function spawnLlamaProcess(command, args, { cwd, onErrorCleanup, env } = {}) {
    // the queue's environment defaults (lib/launchenv.js: 4 context checkpoints, as every queue item runs), then the
    // launch's own engine variables (/api/start `env`, already filtered by launchEnvModel.launchExtra)
    const proc = spawn(command, args, { cwd: cwd || ROOT_DIR, env: launchEnvModel.launchEnv(process.env, env), stdio: ['ignore', 'pipe', 'pipe'] });

    // Line-buffering to prevent regex misses when stdout chunks split a single
    // log line across multiple 'data' events (item 7)
    let logLineBuffer = '';

    const handleLogs = (d) => {
        const text = d.toString();
        process.stdout.write(text);

        // Buffer partial lines to handle chunk boundaries (item 7). \r counts
        // as a line terminator -- otherwise a \r-only output phase grows this
        // buffer (and re-splits all of it per chunk) for as long as the phase
        // lasts. The cap is a last-resort bound for a process that emits
        // unbounded output with no line breaks at all.
        logLineBuffer += text;
        const bufferedLines = logLineBuffer.split(/\r\n|\r|\n/);
        logLineBuffer = bufferedLines.pop() || '';
        if (logLineBuffer.length > 1_000_000) logLineBuffer = logLineBuffer.slice(-4096);

        for (const line of bufferedLines) {
            // Ring buffer for /api/master/logs (item 5) gets the SAME
            // reconstructed whole lines as the parser below -- pushing raw
            // chunk fragments used to split one physical line across two
            // entries whenever a chunk boundary landed mid-line.
            if (line.length > 0) {
                masterLogBuffer.push(line);
                if (masterLogBuffer.length > MASTER_LOG_BUFFER_SIZE) {
                    masterLogBuffer.shift();
                }
            }
            if (line.includes('load_model: loading model')) {
                serverState = 'loading';
                broadcastState();
            }
            else if (isModelLoadedLine(line) || line.startsWith('ready: http://')) {   // lib/listen.js: also newer builds' `server_run_i: model loaded`
                // 'ready: http://' is the Strata engine's serve/server.py up-line -- same state
                // transition as llama-server's model-loaded line, since a strata launch goes
                // through /api/start's rawCommand branch too.
                const m = line.match(/ready:\s*http:\/\/[^:]+:(\d+)/);
                if (m && currentLaunchConfig) {
                    currentLaunchConfig.port = parseInt(m[1], 10);
                }
                console.log("MODEL LOADED! READY!");
                becomeReady();
            }
            else if (line.includes('launch_slot_:') && line.includes('processing task')) {
                // Unconditional per-request start signal -- unlike the progress
                // lines below (llama.cpp only prints those once n_decoded >= 100
                // or t_prompt_processing >= 3000ms internally), this always fires,
                // so it's the only reliable way to start Monitor Mode's telemetry
                // sampling for short/fast requests that never cross those thresholds.
                liveProgress = {}; // new request -- drop the previous one's phase state
                lastPrefillPoint = null;
                markRequestActivity();
            }
            else if (line.includes('prompt processing, n_tokens =')) {
                // llama.cpp's progress line reports a CUMULATIVE rate
                // (n_tokens / elapsed), not an instantaneous one. On a long
                // prefill that decays steadily as the rate drops with depth --
                // e.g. 664 -> 332 t/s over a 104k prompt -- so plotting it looks
                // like a rate curve but is actually a running average, and its
                // final value equals the summary line's average. Generation
                // doesn't have this problem because llama.cpp prints tg_3s
                // alongside tg; prefill has no equivalent, so derive it here
                // from the delta between consecutive progress lines.
                const nTokensMatch = line.match(/n_tokens =\s*(\d+)/);
                const progressMatch = line.match(/progress = (0\.\d+|1\.00)/);
                const tpsMatch = line.match(/(\d+\.?\d*)\s*tokens per second/);
                const elapsedMatch = line.match(/t =\s*([\d.]+)\s*s/);
                if (progressMatch) {
                    const nTokens = nTokensMatch ? nTokensMatch[1] : '0';
                    const tps = tpsMatch ? tpsMatch[1] : '0';
                    const nTok = parseInt(nTokens, 10) || 0;
                    const elapsed = elapsedMatch ? parseFloat(elapsedMatch[1]) : null;
                    let instTps = null;
                    if (elapsed != null && lastPrefillPoint) {
                        const dTok = nTok - lastPrefillPoint.nTok;
                        const dT = elapsed - lastPrefillPoint.t;
                        if (dTok > 0 && dT > 0.01) instTps = dTok / dT;
                    }
                    if (elapsed != null) lastPrefillPoint = { nTok, t: elapsed };
                    // First point of a prefill has no previous delta -- the
                    // cumulative value IS the instantaneous one there.
                    const shownTps = instTps != null ? instTps : (parseFloat(tps) || null);
                    liveProgress = {
                        prefillTps: shownTps,               // instantaneous: what charts/samples want
                        prefillTpsAvg: parseFloat(tps) || null, // cumulative, as llama.cpp reports it
                        prefillProgress: parseFloat(progressMatch[1]),
                        prefillTokens: nTok || null,
                    };
                    // 4th field appended; older clients read only 1-3 and are unaffected.
                    broadcastState(`PREFILL_PROGRESS:${progressMatch[1]}:${tps}:${nTokens}:${shownTps != null ? shownTps.toFixed(2) : ''}`);
                    markRequestActivity();
                }
            }
            else if (line.includes('print_timing:')) {
                // Live per-slot gen progress (print_timings_tg() in
                // tools/server/server-context.cpp -- at most one line per 3s,
                // and only once n_gen >= 100). The SLT_INF macro truncates
                // __func__ to 12 chars, so this line, the prefill-progress
                // line, and the final summary ALL share the "slot print_timing:
                // id N | task N | " prefix. The live line's actual format:
                //   n_gen =  100, tg = 27.00 t/s, tg_3s = 26.50 t/s
                //
                // It used to match "n_decoded =" -- a field that only exists in
                // the /slots HTTP JSON, never in stdout -- so this half of the
                // branch never fired. Consequences: no GEN_PROGRESS broadcasts
                // (sidebar's Gen card pegged on the last request's final value
                // for as long as no NEW dashboard request reset it), no genTps
                // in recorded samples (no gen line in the Monitor/History omni
                // graphs), and -- most damaging -- no markRequestActivity()
                // during generation, so the 3s activity-timeout sampler stopped
                // recording ~3s after prefill ended. That's why omni graphs
                // spanned only the prefill plus a tail (25s) while the CSV row
                // honestly said the request took 100+s.
                const nGenMatch = line.match(/n_gen\s*=\s*(\d+)/) || line.match(/n_decoded\s*=\s*(\d+)/);
                const tg3sMatch = line.match(/tg_3s\s*=\s*(\d+\.?\d*)\s*t\/s/);
                const tgMatch = line.match(/tg\s*=\s*(\d+\.?\d*)\s*t\/s/);
                if (nGenMatch && (tg3sMatch || tgMatch)) {
                    // tg_3s is the last-3-second window -- the actual current
                    // speed. tg is the average since generation started.
                    // Broadcast BOTH: the live Monitor row wants the average
                    // (tg), the sidebar card wants the instantaneous (tg_3s).
                    const avgTps = tgMatch ? tgMatch[1] : (tg3sMatch ? tg3sMatch[1] : '0');
                    const instTps = tg3sMatch ? tg3sMatch[1] : (tgMatch ? tgMatch[1] : '0');
                    // Generation phase -- clear any prefill-phase state so
                    // telemetry samples taken from here on carry the gen rate,
                    // not a stale prefill stamp. Use tg_3s for the server-side
                    // sample (instantaneous = better for a live chart line).
                    liveProgress = { genTps: parseFloat(instTps) || null, genTokens: parseInt(nGenMatch[1], 10) || null };
                    broadcastState(`GEN_PROGRESS:${avgTps}:${instTps}:${nGenMatch[1]}`);
                    markRequestActivity();
                }

                // Per-request completion summary (Monitor Mode / Item 12): three
                // lines per request, tagged by task id, arriving in this order --
                // "prompt eval time", "eval time", "total time" (the last of which
                // triggers the actual log+broadcast). The segment after the LAST
                // '|' distinguishes them; "prompt eval time" would otherwise also
                // match a plain /eval time/ substring check.
                const idTaskMatch = line.match(/id\s+(\d+)\s*\|\s*task\s+(\d+)/);
                if (idTaskMatch) {
                    const taskId = idTaskMatch[2];
                    const segments = line.split('|');
                    const lastSegment = segments[segments.length - 1].trim();
                    if (lastSegment.startsWith('prompt eval time')) {
                        const m = lastSegment.match(/=\s*([\d.]+)\s*ms\s*\/\s*(\d+)\s*tokens[^)]*?([\d.]+)\s*tokens per second/);
                        if (m) {
                            const existing = taskTimingsByTaskId.get(taskId) || {};
                            taskTimingsByTaskId.set(taskId, { ...existing, promptMs: parseFloat(m[1]), promptTokens: parseInt(m[2], 10), promptTps: parseFloat(m[3]) });
                        }
                    } else if (lastSegment.startsWith('eval time')) {
                        const m = lastSegment.match(/=\s*([\d.]+)\s*ms\s*\/\s*(\d+)\s*tokens[^)]*?([\d.]+)\s*tokens per second/);
                        if (m) {
                            const existing = taskTimingsByTaskId.get(taskId) || {};
                            taskTimingsByTaskId.set(taskId, { ...existing, genMs: parseFloat(m[1]), genTokens: parseInt(m[2], 10), genTps: parseFloat(m[3]) });
                        }
                    } else if (lastSegment.startsWith('total time')) {
                        const m = lastSegment.match(/=\s*([\d.]+)\s*ms/);
                        const timing = taskTimingsByTaskId.get(taskId) || {};
                        taskTimingsByTaskId.delete(taskId);
                        if (m) {
                            // Capture samples, the completion timestamp, AND
                            // the launch config/command NOW -- the sample
                            // buffer is shared, so waiting out the flush delay
                            // would let the next request's samples bleed into
                            // this one's series, and the prefill/gen split in
                            // logCompletedRequest counts genMs back from this
                            // moment, not from whenever we flush. The config is
                            // captured here too because a server stop within
                            // the flush window nulls currentLaunchConfig, which
                            // would leave the CSV row without a model/config.
                            const pending = {
                                timing: { ...timing, wallTimeS: (parseFloat(m[1]) / 1000).toFixed(2) },
                                samples: takeRequestSamples(),
                                completedAt: Date.now(),
                                config: currentLaunchConfig,
                                launchCommand: currentLaunchCommand,
                                timer: null,
                            };
                            pending.timer = setTimeout(() => {
                                pendingCompletionsByTaskId.delete(taskId);
                                logCompletedRequest(pending.timing, pending.samples, pending.completedAt, {
                                    config: pending.config,
                                    launchCommand: pending.launchCommand,
                                }).catch(() => { });
                            }, COMPLETION_FLUSH_DELAY_MS);
                            pendingCompletionsByTaskId.set(taskId, pending);
                            rememberCompletedTaskId(taskId);
                        }
                    } else if (lastSegment.startsWith('draft acceptance')) {
                        // `draft acceptance = 0.76471 (   13 accepted /    17 generated), mean len =  1.76`
                        // -- only printed when the request actually drafted tokens.
                        const dm = lastSegment.match(/=\s*([\d.]+)\s*\(\s*(\d+)\s*accepted\s*\/\s*(\d+)\s*generated\s*\)(?:\s*,\s*mean len\s*=\s*([\d.]+))?/);
                        const pending = pendingCompletionsByTaskId.get(taskId);
                        if (dm && pending) {
                            // No early flush any more: the slot-release line that carries the
                            // context depth ("stop processing: n_tokens = N") comes right after
                            // this one, and the pending timer (COMPLETION_FLUSH_DELAY_MS) waits for it.
                            Object.assign(pending.timing, {
                                draftAcceptRate: parseFloat(dm[1]),
                                draftAccepted: parseInt(dm[2], 10),
                                draftGenerated: parseInt(dm[3], 10),
                                draftMeanLen: dm[4] != null ? parseFloat(dm[4]) : null,
                            });
                        }
                    }
                }
            }
            else if (line.includes('stop processing: n_tokens =')) {
                // Slot release line -- fires on BOTH natural completion and
                // client-side cancel (opencode/agents abort streams constantly;
                // llama.cpp prints NO timing lines for those, so canceled
                // requests -- often the longest thinking runs -- silently
                // produced no row at all). After a grace delay, if no natural
                // completion was seen for this task, synthesize a row from the
                // live progress state.
                const relTaskMatch = line.match(/task\s+(\d+)/);
                // How many tokens the slot held when this request ended -- the context DEPTH the
                // request ran at. The per-request log never recorded it before 2026-09-24, so every
                // "prefill t/s at N tokens" figure could only mean N NEW tokens.
                const depthMatch = line.match(/stop processing: n_tokens\s*=\s*(\d+)/);
                const depthEnd = depthMatch ? parseInt(depthMatch[1], 10) : null;
                if (relTaskMatch && depthEnd != null) {
                    const pendingDone = pendingCompletionsByTaskId.get(relTaskMatch[1]);
                    if (pendingDone) pendingDone.timing.depthEnd = depthEnd;
                }
                if (relTaskMatch) {
                    const taskId = relTaskMatch[1];
                    const live = { ...liveProgress };
                    // Same config-capture rationale as the "total time" branch:
                    // the 400ms delay below can outlive a server stop.
                    const launchConfig = currentLaunchConfig;
                    const launchCommand = currentLaunchCommand;
                    setTimeout(() => {
                        if (pendingCompletionsByTaskId.has(taskId) || recentlyCompletedTaskIds.has(taskId)) return;
                        if (!live.genTokens && !live.prefillTokens) return; // nothing observed -- not worth a row
                        rememberCompletedTaskId(taskId); // guard against double-fire
                        const timing = {
                            promptTokens: live.prefillTokens ?? null,
                            promptTps: live.prefillTps ?? null,
                            genTokens: live.genTokens ?? null,
                            genTps: live.genTps ?? null,
                            aborted: true,
                            depthEnd,
                        };
                        logCompletedRequest(timing, takeRequestSamples(), Date.now(), {
                            config: launchConfig,
                            launchCommand,
                        }).catch(() => { });
                    }, 400);
                }
            }
            else if (line.includes('failed to fit params to free device memory')) {
                // llama.cpp's pre-load memory estimate, ~2 s in. Not fatal (see
                // FATAL_LINE_RE), but it's the early sign that the load will
                // probably run out of VRAM at the very end, after the weights
                // are uploaded -- say so now instead of a minute later.
                broadcastState('', 'LOAD WARNING: llama.cpp estimates this config does not fit in free VRAM. '
                    + 'n_gpu_layers is pinned, so it loads anyway; expect an out-of-memory failure when loading finishes '
                    + 'unless you lower context/shares or free VRAM (other GPU processes count against the estimate).');
            }
            else if (isRecoverableLoadOom(line)) {
                // Not the end of the load: llama.cpp retries the compute-buffer
                // allocation without pipeline parallelism (llama-context.cpp
                // sched_reserve), and if that fails too it throws and exits on
                // its own, which the 'close' handler reports. Killing here
                // aborted loads that could still come up.
                broadcastState('', 'LOAD WARNING: compute buffer allocation failed (' + line.trim().slice(-120)
                    + '); llama.cpp retries once without pipeline parallelism, which needs less VRAM.');
            }
            else if (FATAL_LINE_RE.test(line)) {
                serverState = 'stopped';
                proc.kill();
                if (onErrorCleanup) onErrorCleanup().catch(() => { });
                broadcastState('', 'Process error: ' + line.trim().slice(-200));
            }
        }
    };

    proc.stdout.on('data', handleLogs);
    proc.stderr.on('data', handleLogs);

    // Single source of truth for tearing down shared state: fires exactly once
    // per spawned process, after it has actually closed.
    proc.on('close', (code, signal) => {
        // Flush any final partial line (output without a trailing newline)
        // into the ring buffer before tearing down the listeners.
        if (logLineBuffer.length > 0) {
            masterLogBuffer.push(logLineBuffer);
            if (masterLogBuffer.length > MASTER_LOG_BUFFER_SIZE) {
                masterLogBuffer.shift();
            }
            logLineBuffer = '';
        }
        // FATAL_LINE_RE (correctly) no longer matches every 'error:' line, so
        // failures where llama-server exits ON ITS OWN before becoming ready
        // (failed to load model/draft, context creation, Vulkan OOM) would
        // otherwise die silently -- surface their last error lines. Must be
        // computed BEFORE the state reset below and sent in the SAME
        // broadcastState call as the 'stopped' transition -- the client only
        // renders a visible error bubble when state and error co-arrive in one
        // SSE message (see handleSseMessage's 'stopped' branch); splitting
        // them into two broadcasts (error-while-'starting', then
        // stopped-with-no-error) makes the failure die silently in the UI.
        let launchFailureMsg = '';
        if (llamaProcess === proc && serverState !== 'ready' && serverState !== 'stopped') {
            // the line that says WHY first (2026-12-07): "error loading model: check_tensor_dims: ..." comes three lines
            // before the "failed to load model" / "exiting due to model loading error" ones the last two would show
            const why = [...masterLogBuffer].reverse().find((l) => buildCompat.FORMAT_ERROR.test(l) || /error loading model|out of memory|failed to allocate/i.test(l));
            const errLines = masterLogBuffer.filter(l => /\sE\s|error|failed/i.test(l)).slice(-2);
            if (why && !errLines.includes(why)) errLines.unshift(why);
            if (errLines.length > 0) {
                launchFailureMsg = 'Launch failed: ' + errLines.join(' | ').slice(0, 300);
            }
            // a build that cannot read this file: remembered, so the launcher refuses the pair next time (never for memory)
            try {
                const fmt = masterLogBuffer.find((l) => buildCompat.FORMAT_ERROR.test(l));
                if (fmt && currentLaunchConfig && currentLaunchConfig.modelPath && (currentLaunchBuild || currentLaunchBinary)) {
                    buildCompat.recordOutcome(MODEL_BUILDS_FILE, { modelPath: currentLaunchConfig.modelPath, build: currentLaunchBuild || currentLaunchBinary, ok: false, error: fmt });
                }
            } catch { /* best effort */ }
        }
        proc.stdout.removeAllListeners('data');
        proc.stderr.removeAllListeners('data');
        if (llamaProcess === proc) {
            // the engine ended on its own or was stopped: nothing to bring back after a restart (2026-12-07); a relaunch that
            // died loading says why in the chat (GET /api/launch/resume)
            // (deferred: pm2's restart signals the whole process tree, so the engine can end a moment BEFORE our own SIGINT
            // handler sets shuttingDown -- a restart must keep the record; process.exit() then never runs this)
            const deadPid = proc.pid;
            const endMsg = launchFailureMsg || `the model server exited (${signal || code})`;
            const t = setTimeout(() => {
                if (shuttingDown) return;
                ownEngine.clearIf(deadPid, 'the engine ended');
                if (ownEngine.status().state === 'starting') ownEngine.setStatus({ state: 'failed', error: endMsg });
            }, 1500);
            if (t.unref) t.unref();
            llamaProcess = null;
            serverState = 'stopped';
            currentModel = '';
            isRpc = false;
            currentLaunchConfig = null;
            currentLaunchBinary = null;
            currentLaunchBuild = null;
            broadcastState('', launchFailureMsg);
            launchStopped();
        }
    });

    proc.on('error', (err) => {
        console.error('Llama process error:', err);
        if (llamaProcess === proc) {
            llamaProcess = null;
            serverState = 'stopped';
            currentLaunchConfig = null;
            broadcastState('', 'Failed to start process: ' + err.message);
            launchStopped();
        }
    });

    return proc;
}

// --- CSV LOG INIT ---
// Schema v2 (Item #24): Removed Category, Metric, Quant (never populated by client).
// Added run_id (auto-generated), model_name (short), prompt_tokens, arg_string.
// All string fields are quoted in output to handle commas in paths/args.
// Schema v4: added config_json (col 32) -- the full structured launch config
// (buildConfigFromUI() shape + rawCommand) that actually booted the server for
// this row, as JSON. Lets a later model-select/launch-mode change look up
// "what did I run last time for this exact combo" and restore it exactly,
// rather than reconstructing a guess from the scattered individual columns.
const CSV_HEADERS = "Timestamp,run_id,model_name,Model_Path,Ctx,NGL,RPC,Transport,arg_string,launch_command,Prompt Tok/s,Gen Tok/s,Prompt Latency (s),prompt_tokens,Master GPU Util (%),Master GPU Pwr (W),Master GPU Temp (C),Master CPU Util (%),Master CPU Temp (C),Master VRAM (MB),Master RAM (MB),Worker GPU Util (%),Worker GPU Pwr (W),Worker GPU Temp (C),Worker CPU Temp (C),Worker VRAM (MB),Worker RAM (MB),Net Throughput (MB/s),Gen Tokens,Reasoning Tokens,Wall Time (s),Load Time,config_json,Draft Accept Rate,Draft Accepted,Draft Generated,Draft Mean Len,Aborted,Prefill Tps Min,Prefill Tps Max,Gen Tps Min,Gen Tps Max,devices_json\n";
const LOGS_DIR = path.join(ROOT_DIR, 'logs');
const CSV_FILE = path.join(LOGS_DIR, 'benchmarks.csv');

// History chart's parsed-once CSV index (2026-10-01, Kyle) -- lib/history.js createCsvPointIndex:
// /api/logs/range is hit after every pan/zoom, so the 20 MB CSV is split once and only appended bytes
// are read after that. Sync reads on purpose: the tail read is a few KB, and an async read racing a
// second refresh() would double-append. Created lazily (splitCsvLine / parseNumOrNull are below).
let _historyCsvIndex = null;
const historyCsvIndex = {
    refresh() {
        if (!_historyCsvIndex) {
            const fsS = require('fs');
            _historyCsvIndex = historyMerge.createCsvPointIndex(CSV_FILE, {
                io: {
                    statSize: (f) => { try { return fsS.statSync(f).size; } catch { return null; } },
                    readRange: (f, start, end) => {
                        const fd = fsS.openSync(f, 'r');
                        try { const b = Buffer.alloc(end - start); const n = fsS.readSync(fd, b, 0, b.length, start); return b.subarray(0, n); }
                        finally { fsS.closeSync(fd); }
                    },
                },
                split: splitCsvLine, num: parseNumOrNull,
            });
        }
        return _historyCsvIndex.refresh();
    },
};

// Generate a short run_id: timestamp + 4 random hex chars
function generateRunId() {
    const ts = Date.now().toString(36);
    const rand = Math.random().toString(16).slice(2, 6);
    return `${ts}_${rand}`;
}

// Convert any CSV cell to a safe single-line string. Newlines inside a quoted
// field would break the line-based readers in /api/logs/recent and
// /api/logs/summary -- argString in particular comes from a UI textarea, so
// it can carry them. NaN/Infinity become '' (they can't be parsed back).
function csvValue(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' && !Number.isFinite(v)) return '';
    return String(v).replace(/\r\n|\r|\n/g, ' ');
}

// Parse a CSV cell to a number or null -- unlike `parseFloat(x) || null`, a
// genuine 0 reading survives instead of collapsing to null.
function parseNumOrNull(s) {
    if (s === null || s === undefined) return null;
    const t = String(s).trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

// Safely quote a CSV field — wraps in double-quotes, escaping internal quotes
function csvQuote(val) {
    if (val === null || val === undefined) return '""';
    const s = String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

// Minimal CSV parser that respects double-quoted fields with embedded commas
// -- shared by /api/logs/summary and /api/logs/recent.
// Single forward character scan -- the previous indexOf-based version could
// send its cursor BACKWARDS on a `""""` sequence (an escaped empty string
// inside a quoted field, e.g. configJson's `""argString"":""""`), re-parsing
// the same line in an infinite loop and OOMing the whole server on the first
// /api/logs/summary call after such a row existed in the CSV.
function splitCsvLine(line) {
    if (!line) return [];
    const cols = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQuotes) {
            if (c === '"') {
                if (line[i + 1] === '"') { field += '"'; i++; } // escaped quote
                else inQuotes = false; // closing quote
            } else field += c;
        } else if (c === '"' && field.length === 0) {
            inQuotes = true; // opening quote of a quoted field
        } else if (c === ',') {
            cols.push(field);
            field = '';
        } else field += c;
    }
    cols.push(field);
    return cols;
}

// Shared by the /api/log HTTP route and logCompletedRequest() (server-side,
// client-agnostic completion capture -- see that function). `data` uses the
// same key names the old frontend-only /api/log payload used, so both
// callers can share this without a translation layer.
async function appendBenchmarkRow(data) {
    await fs.mkdir(LOGS_DIR, { recursive: true }); // self-healing: ensure dir exists even if lost mid-run
    const timestamp = new Date().toISOString();
    const runId = generateRunId();
    const modelPath = data.model || '';
    const modelName = modelPath.split('/').pop();
    // csvValue (not `x || ''`) for every field -- `||` treats a genuine 0
    // (idle GPU util, 0% CPU, a card with no throttle, etc.) as falsy and
    // silently substitutes '', making a real "zero" reading indistinguishable
    // from "field never populated" in the CSV. It also strips newlines so a
    // row always occupies exactly one physical line (see csvValue's comment).
    const fields = [
        timestamp,
        runId,
        csvQuote(csvValue(modelName)),
        csvQuote(csvValue(modelPath)),
        csvValue(data.ctx),
        csvValue(data.ngl),
        csvValue(data.rpc),
        csvQuote(csvValue(data.transport)),
        csvQuote(csvValue(data.argString)),
        csvQuote(csvValue(data.launchCommand)),
        csvValue(data.promptTps),
        csvValue(data.genTps),
        csvValue(data.promptLatency),
        csvValue(data.promptTokens),
        csvValue(data.gpuUtil),
        csvValue(data.gpuPwr),
        csvValue(data.masterGpuTemp),
        csvValue(data.cpuUtil),
        csvValue(data.masterCpuTemp),
        csvValue(data.gpuMem),
        csvValue(data.ramUsage),
        csvValue(data.workerGpuUtil),
        csvValue(data.workerGpuPwr),
        csvValue(data.workerGpuTemp),
        csvValue(data.workerCpuTemp),
        csvValue(data.workerVram),
        csvValue(data.workerRam),
        csvValue(data.netThroughput),
        csvValue(data.genTokens),
        csvValue(data.reasonTokens),
        csvValue(data.wallTime),
        csvValue(data.loadTime),
        csvQuote(csvValue(data.configJson)),
        // Speculative-decoding stats (blank when the run had no draft line).
        // Strictly appended after config_json -- consumers index it as col 32.
        csvValue(data.draftAcceptRate),
        csvValue(data.draftAccepted),
        csvValue(data.draftGenerated),
        csvValue(data.draftMeanLen),
        data.aborted ? '1' : '',
        // Per-request peak/low, appended like the draft columns before them.
        csvValue(data.prefillTpsMin), csvValue(data.prefillTpsMax),
        csvValue(data.genTpsMin), csvValue(data.genTpsMax),
        // Every launch device's reading at completion, as JSON (col 42). The
        // Master/Worker columns above only hold the first two devices.
        csvQuote(csvValue(data.devicesJson))
    ];
    await fs.appendFile(CSV_FILE, fields.join(',') + '\n');
    return runId;
}

// --- CLIENT-AGNOSTIC REQUEST COMPLETION CAPTURE (Monitor Mode) ---
// llama-server logs a `slot print_timing:` block for EVERY completed request
// regardless of which client sent it (this dashboard's chat, opencode, Cline,
// curl, anything hitting the OpenAI-compatible endpoint directly) -- three
// lines per request: "prompt eval time", "eval time", "total time", each
// tagged with `id <slot> | task <id>`. Since the server runs multiple slots
// concurrently (n_slots = 4 by default), several requests' lines can
// interleave in the stdout stream, so *timing* accumulation is keyed by task
// id, not a single shared buffer.
const taskTimingsByTaskId = new Map();

// Completions whose "total time" line has arrived but whose CSV write /
// COMPLETION broadcast is briefly deferred: llama-server prints the
// per-request `draft acceptance = ...` summary a few lines AFTER "total time"
// (see print_timings() in tools/server/server-context.cpp -- prompt eval /
// eval / total time / graphs reused, THEN the draft stats, and only when
// speculative decoding actually drafted something). Holding the completion
// for a beat lets that line join the same record; non-speculative runs (no
// acceptance line ever) flush on the timer with the draft fields absent.
const pendingCompletionsByTaskId = new Map(); // taskId -> { timing, samples, completedAt, timer }
const COMPLETION_FLUSH_DELAY_MS = 500;
// Task ids that reached a natural "total time" completion recently -- used by
// the abort detector (the "stop processing" release line fires for BOTH
// natural and canceled ends, and by the time its grace delay runs, a natural
// completion's pending entry may already have flushed and been deleted).
const recentlyCompletedTaskIds = new Set();
function rememberCompletedTaskId(taskId) {
    recentlyCompletedTaskIds.add(taskId);
    setTimeout(() => recentlyCompletedTaskIds.delete(taskId), 30000);
}

// Per-request telemetry sampling for Monitor Mode's "omni graph" (GPU
// power/temp/util over the course of a request, not just the final tps
// summary). Deliberately a SINGLE shared sample buffer, not per-task like the
// timing map above -- properly isolating samples per concurrent task would
// mean tagging each monitor.py poll to whichever task(s) were active at that
// instant, which is real complexity for a case (multiple truly-simultaneous
// requests from different clients) that's rare in this dashboard's actual
// usage (one interactive user, occasional external tool calls). Overlapping
// requests share the same sample series rather than each getting a perfectly
// isolated one -- an acceptable simplification, not a correctness issue for
// the timing/CSV data itself (only for how the graph looks under overlap).
// Activity-timeout heuristic rather than precise increment/decrement pairing:
// the prefill progress log line doesn't reliably carry a task id the way the
// print_timing lines do, so there's no clean per-task "this request just
// started" signal to count against later. Instead, any progress line (prefill
// or gen) just bumps lastActivityTimestamp; the sampling loop keeps running
// as long as something was seen recently, and stops itself after a quiet
// period. Simpler and self-healing (never gets stuck "active" forever from a
// missed decrement) at the cost of the same overlapping-requests imprecision
// already noted above.
let activeRequestSamples = [];
let lastActivityTimestamp = 0;
// Holds on the sampler (ctx.recordSamples, 2026-11-26: the bench plugin's llama-bench runs, whose output goes quiet for
// minutes during deep prefills, so the activity timeout would stop it mid-test): while one is held every telemetry tick
// is recorded into activeRequestSamples, and stop() hands the series back (and resets it, so it cannot bleed into the
// next real request's).
const sampleHolds = new Set();
function recordSamples() {
    const hold = {};
    sampleHolds.add(hold);
    return {
        samples: () => activeRequestSamples,
        stop: () => (sampleHolds.delete(hold) ? takeRequestSamples() : []),
    };
}
let telemetrySamplingTimer = null;
const SAMPLE_INTERVAL_MS = 1000;
const ACTIVITY_TIMEOUT_MS = 3000;
const MAX_SAMPLES_PER_REQUEST = 300; // ~5 min at 1s/sample; caps memory for a pathologically long request

// Guards against overlapping calls piling up -- fetchCurrentTelemetry can now
// take up to 10s (see its own comment), but the sampling interval below still
// ticks every 1s regardless of whether the previous call finished. Without
// this, a slow monitor.py would accumulate multiple concurrent in-flight
// requests to it, adding more load to the exact thing that's already slow.
let telemetrySampleInFlight = false;
async function takeOneTelemetrySample(statsArg) {
    if (telemetrySampleInFlight) return;
    telemetrySampleInFlight = true;
    try {
        const stats = statsArg || await fetchCurrentTelemetry();
        if (!stats) return;
        // Live context position from llama-server's /slots endpoint -- the only
        // client-agnostic source of real context usage (n_prompt_tokens tracks
        // the slot's absolute context position, growing during generation).
        try {
            // Validated: config.port only ever comes from the launch config or
            // a raw command's --port (see /api/start's sync) -- anything else
            // falls back to the default 8080.
            const port = portFromLaunchCommand();
            const slotsRes = await fetch(`http://localhost:${port}/slots`, { signal: AbortSignal.timeout(1500) });
            const slots = await slotsRes.json();
            const slot = Array.isArray(slots) ? slots[0] : null;
            if (slot && slot.n_ctx) {
                broadcastState(`CTX_LIVE:${slot.n_prompt_tokens ?? 0}:${slot.n_ctx}:${slot.is_processing ? 1 : 0}`);
            }
        } catch { /* endpoint disabled/unreachable -- context card just stays client-driven */ }
        // Net MB/s from the byte-counter delta -- used to be a client-only
        // computation, leaving the omni Net line permanently empty for
        // server-recorded samples.
        let netMbps = null;
        const nb = stats.master?.net_bytes;
        if (typeof nb === 'number' && lastSampleNetBytes != null && nb >= lastSampleNetBytes && lastSampleNetTime) {
            const dt = (Date.now() - lastSampleNetTime) / 1000;
            if (dt > 0.05) netMbps = +(((nb - lastSampleNetBytes) / 1048576) / dt).toFixed(2);
        }
        if (typeof nb === 'number') { lastSampleNetBytes = nb; lastSampleNetTime = Date.now(); }
        activeRequestSamples.push({
            t: Date.now(),
            netMbps,
            masterPwr: stats.master?.gpu_pwr ?? 0, masterTemp: stats.master?.gpu_temp ?? 0,
            // Per-sample thermal-throttle state, so the charts can mark the
            // exact stretch where a card was heat-limited. Deliberately only
            // /thermal/ reasons: sw_power_cap is permanently active on this rig
            // (80W firmware cap) and would mark every single sample.
            masterThermal: isRealThermal(stats.master),
            workerThermal: isRealThermal(stats.worker),
            masterGpuUtil: stats.master?.gpu_util ?? 0, masterCpuUtil: stats.master?.cpu_util ?? 0,
            workerPwr: stats.worker?.gpu_pwr ?? 0, workerTemp: stats.worker?.gpu_temp ?? 0,
            workerGpuUtil: stats.worker?.gpu_util ?? 0,
            // VRAM in GB (monitor.py reports MiB) -- lets the charts show KV
            // cache growth during long prefills.
            masterVram: stats.master?.vram_used != null ? +(stats.master.vram_used / 1024).toFixed(2) : null,
            workerVram: stats.worker?.vram_used != null ? +(stats.worker.vram_used / 1024).toFixed(2) : null,
            // Every launch device, in launch order (null with no launch) --
            // the master*/worker* fields above cover only the first two.
            devices: stats.devices ? stats.devices.map(telemetryModel.sampleFromRecord) : null,
            // Real per-tick phase data from llama-server's own progress lines
            // (see liveProgress). Null in whichever phase doesn't apply.
            prefillTps: liveProgress.prefillTps ?? null,
            // Cumulative rate as llama.cpp reports it -- charted alongside the
            // instantaneous one so the running average stays visible (it is what
            // the per-request summary row shows) without being mistaken for the
            // live rate.
            prefillTpsAvg: liveProgress.prefillTpsAvg ?? null,
            prefillProgress: liveProgress.prefillProgress ?? null,
            prefillPos: liveProgress.prefillTokens ?? null,
            genTps: liveProgress.genTps ?? null,
        });
        if (activeRequestSamples.length > MAX_SAMPLES_PER_REQUEST) activeRequestSamples.shift();
    } finally {
        telemetrySampleInFlight = false;
    }
}

// A REAL thermal limit, not just nvidia-smi's reason flags -- see
// lib/telemetry.js for why sw_thermal_slowdown alone doesn't count.
const { isRealThermal } = telemetryModel;

function markRequestActivity() {
    lastActivityTimestamp = Date.now();
    // Immediate first sample -- short requests can finish before the shared
    // 1s loop ever ticks. Cadence afterwards comes from the single unified
    // telemetry loop below (no per-request interval anymore).
    if (activeRequestSamples.length === 0) takeOneTelemetrySample();
}

// --- UNIFIED TELEMETRY LOOP ---
// One poller for everything: polls monitor.py at the user-selected rate
// (POST /api/telemetry/rate), caches the latest reading for the sidebar
// (GET /api/telemetry/latest -- no nvidia-smi shellout per sidebar tick
// anymore), and, while a request or bench run is active, records samples
// into activeRequestSamples for the omni charts. Replaces three separate
// pollers that all shelled out to nvidia-smi/amdgpu_top independently.
let telemetryPollMs = 1000;
let telemetryLoopTimer = null;
let lastServerTelemetry = null;
function startTelemetryLoop() {
    if (telemetryLoopTimer) clearInterval(telemetryLoopTimer);
    telemetryLoopTimer = setInterval(async () => {
        if (telemetrySampleInFlight) return;
        const stats = await fetchCurrentTelemetry();
        if (!stats) return;
        // The same tick for everyone: GPUs + every busy server's live rates (lanesForMonitor), and the single-server
        // path's rates (`live`) for a model this dashboard launched itself.
        let lanes = [];
        try { lanes = lanesForMonitor(); } catch { lanes = []; }
        lanesForMonitorLast = lanes;
        // Once per tick, after the lanes were read: a plugin's per-tick series (the bench plugin's lane request series).
        plugins.call('telemetry.tick', { stats, lanes: lanesLiveFull, now: Date.now() });
        const genTpsNow = liveProgress.genTps ?? (externalSource && externalSource.busy ? externalSource.genTps : null);
        // `totals` (2026-10-29): the sidebar's numbers for THESE lanes (lib/lanetps.js totalsOf, the sum of each lane's
        // `shown`) -- dash-cli's TOKENS rows print them while a lane is busy, next to its line of the same lanes.
        lastServerTelemetry = { t: Date.now(), stats, lanes, totals: laneTps.totalsOf(lanes),
            live: { genTps: genTpsNow ?? null, prefillTps: liveProgress.prefillTps ?? null, prefillProgress: liveProgress.prefillProgress ?? null } };
        sendTick('telemetry', lastServerTelemetry);   // the browsers' sidebars (LIVE TICKS): the same body GET /api/telemetry/latest returns
        // Full-screen telemetry charts read this (lib/telemetryhistory.js). Gen t/s: the managed server's
        // live rate while a request runs, else an external (queue) server's while it is busy.
        try {
            // the own server's record (2026-11-02) carries its stdout prefill already: not a second reading of the same read
            const ownListed = lanes.some((l) => l.own);
            telemetryHistory.push(stats, { genTps: genTpsNow, prefillTps: ownListed ? null : (liveProgress.prefillTps ?? null), lanes }, lastServerTelemetry.t);
        } catch { /* history is best-effort; never break the sampler */ }
        // Also record while a model is loading: on a VRAM-tight rig the load
        // window (VRAM climbing, power/temp ramp) is real signal, and skipping
        // it left a minutes-long hole at the head of every run's chart.
        const loading = serverState === 'starting' || serverState === 'loading';
        const recording = sampleHolds.size > 0 || loading || (Date.now() - lastActivityTimestamp < ACTIVITY_TIMEOUT_MS);
        if (recording) await takeOneTelemetrySample(stats);
    }, telemetryPollMs);
}

// --- EXTERNAL SERVER TELEMETRY (/slots poll) ---
// Benchmark queues and codebench batteries launch llama-server on :8080
// themselves (sometimes behind a recording proxy on 8080 -> 18080), so none of
// the stdout parsing above ever sees their requests and the live cards sat at
// 0.0 t/s. While LM-Dash has no server of its own, poll that port's GET /slots
// at ~1 Hz (lib/slots.js turns the counters into rates) and broadcast the SAME
// PREFILL_PROGRESS / GEN_PROGRESS / CTX_LIVE lines the managed path emits, so
// the browser and the CLI render them unchanged. Only GET /slots and GET
// /props are ever sent. Deliberately display-only: no markRequestActivity(),
// no liveProgress, no logCompletedRequest() -- the benchmark's own log
// importer records these requests, and a second row per request would skew
// every stat built on the request log.
const EXTERNAL_SLOTS_PORT = 8080;
const EXTERNAL_SLOTS_POLL_MS = 1000;
const EXTERNAL_SLOTS_IDLE_POLL_MS = 5000; // nothing listening -- check back less often
let externalSource = null;      // { port, model, modelPath, nCtx, idTask, busy, prefillTps, genTps, last } while polling
let externalSlotState = null;   // lib/slots.js reducer state
let externalSlotsTimer = null;

// Only when LM-Dash itself has nothing running or starting: a managed server
// owns the port and gets the exact numbers from its own log lines.
function externalSlotsEligible() {
    return serverState === 'stopped' && !llamaProcess && !launchPending;
}

function dropExternalSource() {
    const had = externalSource !== null;
    externalSource = null;
    externalSlotState = null;
    return had;
}

// "Qwen3.8-Flash-Next-UD-Q3_K_XL" from ".../Qwen3.8-Flash-Next-UD-Q3_K_XL-00001-of-00003.gguf"
function modelNameFromPath(p) {
    return ModelName.modelName(p, { ext: false }) || null;
}

async function pollExternalSlots() {
    if (!externalSlotsEligible()) { dropExternalSource(); return EXTERNAL_SLOTS_POLL_MS; }
    let slots;
    try {
        const res = await fetch(`http://127.0.0.1:${EXTERNAL_SLOTS_PORT}/slots`, { signal: AbortSignal.timeout(1500) });
        slots = res.ok ? await res.json() : null;
    } catch { slots = null; } // refused / timed out / not JSON (a proxy's error page)
    if (!externalSlotsEligible()) { dropExternalSource(); return EXTERNAL_SLOTS_POLL_MS; } // a launch began mid-fetch
    if (!Array.isArray(slots) || slots.length === 0) {
        // Gone (or never there): one last broadcast so clients drop the label.
        if (dropExternalSource()) broadcastState();
        return EXTERNAL_SLOTS_IDLE_POLL_MS;
    }

    const adopted = externalSource === null;
    if (adopted) {
        externalSource = { port: EXTERNAL_SLOTS_PORT, model: null, modelPath: null, nCtx: null, idTask: null, busy: false, prefillTps: null, genTps: null, last: null };
        // Once per adoption: which model this is (label only; failure is fine).
        try {
            const props = await (await fetch(`http://127.0.0.1:${EXTERNAL_SLOTS_PORT}/props`, { signal: AbortSignal.timeout(1500) })).json();
            externalSource.modelPath = props?.model_path || null;
            externalSource.model = modelNameFromPath(props?.model_path);
        } catch { /* older build / proxy without /props -- stays unlabeled */ }
    }

    const out = slotsModel.stepSlots(externalSlotState, slots, Date.now());
    externalSlotState = out.state;
    // Gen only: a 1 Hz poll cannot time a prefill that takes 1-4 s (it read ~150 t/s where the tap's
    // timings said 220-420), while its per-token gen rate lands within ~5-10%. The tap, when dialled, reports both exactly.
    if (out.finished) plugins.call('slots.finished', { finished: out.finished });   // the bench plugin's per-task t/s
    const wasBusy = externalSource.busy;
    // busy from the slot's context line, or -- a /slots with no n_ctx (codebench's hipfire shim, 2026-12-04) -- from the
    // request the reducer is following
    externalSource.busy = out.ctx ? !!out.ctx.busy : !!(out.state && out.state.req);
    externalSource.nCtx = out.ctx?.limit ?? externalSource.nCtx;
    externalSource.idTask = out.state.req ? out.state.req.taskId : externalSource.idTask;
    if (out.prefill && Number.isFinite(out.prefill.instTps)) externalSource.prefillTps = +out.prefill.instTps.toFixed(2);   // else keep the tap's last exact rate
    externalSource.genTps = out.gen ? +out.gen.instTps.toFixed(2) : null;
    if (out.state.last) externalSource.last = out.state.last;

    // Same line shapes as the stdout parser's broadcasts above (lib/slots.js progressLines: a prefill whose fraction is
    // unknown sends no PREFILL_PROGRESS line -- formatting its null fraction here threw on every such step until 2026-11-24).
    for (const line of slotsModel.progressLines(out, { busy: externalSource.busy, wasBusy, adopted })) broadcastState(line);
    return EXTERNAL_SLOTS_POLL_MS;
}

function startExternalSlotsPoll() {
    const tick = async () => {
        let nextMs = EXTERNAL_SLOTS_POLL_MS;
        try { nextMs = await pollExternalSlots(); } catch (err) { console.error('[external-slots]', err.message); }
        externalSlotsTimer = setTimeout(tick, nextMs);
        externalSlotsTimer.unref();
    };
    tick();
}

// Called on a request's "total time" line -- hands back whatever samples have
// accumulated since the last call and resets for whatever comes next.
function takeRequestSamples() {
    const samples = activeRequestSamples;
    activeRequestSamples = [];
    liveProgress = {}; // request over -- don't let its last rates bleed into trailing samples
    lastPrefillPoint = null;
    return samples;
}

// Bounded ring buffer of the last N requests' full sample series, keyed by
// run_id -- lets Monitor Mode's request table show the omni graph for a
// recently-completed request even if that specific client wasn't connected
// (missed the COMPLETION broadcast) when it finished. Since 2026-10-22 each
// series is also kept in bench.sqlite (lib/reqsamples.js, with the queue
// lanes' requests), so a dashboard restart no longer loses them; this ring
// stays as the fast path for the newest ones.
const recentRequestSamples = new Map(); // run_id -> samples[]
const MAX_RECENT_REQUEST_SAMPLES = 30;
function rememberRequestSamples(runId, samples) {
    if (!samples || samples.length === 0) return;
    requestSamplesStore.put({ runId, source: 'lldash', completedAt: Date.now(), samples,
        reason: samples.length < 2 ? 'only one sample was taken while this request ran (it finished within one telemetry tick)' : null });
    recentRequestSamples.set(runId, samples);
    if (recentRequestSamples.size > MAX_RECENT_REQUEST_SAMPLES) {
        const oldestKey = recentRequestSamples.keys().next().value;
        recentRequestSamples.delete(oldestKey);
    }
}

// The running launch's device plan, or null (no launch, or a config that
// can't be planned any more, e.g. a worker removed from dashboard.config.json).
function currentLaunchPlan() {
    if (!currentLaunchConfig) return null;
    try {
        return devicesModel.planDevices(currentLaunchConfig, dashboardConfig.rpcWorkers);
    } catch {
        return null;
    }
}

async function fetchCurrentTelemetry() {
    try {
        // monitor.py always reports every local GPU; RPC workers are polled
        // over ssh only while the running launch uses them (an offline laptop
        // would otherwise stall every sample).
        const plan = currentLaunchPlan();
        const body = { workers: plan ? plan.workers.map((w) => ({ name: w.name, ssh: w.ssh })) : [] };
        const res = await fetch('http://localhost:8081/stats', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            // monitor.py shells out to nvidia-smi/amdgpu_top per call, which
            // can genuinely take several seconds under heavy GPU/CPU load --
            // confirmed live at 5.5s+ while a model was actively generating.
            // This used to time out at 3s, meaning every sample attempt
            // during a real generation silently failed and Monitor's
            // per-request telemetry graphs were empty for every single
            // request. 3s was tuned for an idle system, not a busy one.
            signal: AbortSignal.timeout(10000)
        });
        const stats = await res.json();
        if (!stats || !Array.isArray(stats.gpus)) return stats;
        // `devices`: one reading per launch device, in launch order. `master`/
        // `worker`: the legacy pair (first two launch devices, or the two
        // largest local GPUs with no launch) that the CSV columns, History,
        // the current charts and the CLI still read.
        // Each reading is labelled with its card ("RX 7900 XTX #2"; lib/telemetry.js labelGpus) and a launch device
        // takes the reading of the card its id reaches, so two identical cards are never swapped or merged.
        // A launch that names no device (llama-server picks; Strata before the device probe) reads like no launch.
        // The fullest topology: it knows every id of every backend (card keys and labels are the same in every
        // build), so a launch whose own build is not known here -- an engine with its own launcher -- still maps.
        let binary = null;
        try { binary = plan && plan.devices.length ? launchBinaryOf(currentLaunchConfig, currentLaunchCommand) : null; } catch { binary = null; }
        const topology = currentTopology();
        const detected = binary ? detectedFor(binary) : null;
        const mapping = plan && plan.devices.length ? telemetryModel.mapDevicesToGpus(plan, stats, detected, topology) : null;
        return {
            ...stats,
            gpus: telemetryModel.labelGpus(stats, topology).map((x) => ({ ...x.gpu, label: x.label, card: x.card ? x.card.key : null })),
            ...telemetryModel.legacyNodes(stats, mapping),
            devices: mapping ? mapping.map(telemetryModel.deviceRecord) : null,
        };
    } catch {
        return null; // best-effort -- a slow/unreachable monitor.py shouldn't block logging
    }
}

// Peak/low for one request, from its own phase-tagged sample series. Computed
// HERE rather than in the browser because the client-side version was gated on
// the dashboard's own chat controller -- a request from opencode, curl or the
// bench sweep silently got no range at all. Persisting it also lets History
// show ranges, which it never could: the CSV carried no sample data and the
// in-memory series is a bounded ring buffer.
function tpsRange(samples, key) {
    const vals = (samples || []).map(x => x && x[key])
        .filter(v => typeof v === 'number' && isFinite(v) && v > 0);
    if (vals.length < 2) return { min: null, max: null };
    return { min: Math.min(...vals), max: Math.max(...vals) };
}

// Fires once per completed request (on that task's "total time" line). Logs a
// CSV row and broadcasts a COMPLETION SSE event so any connected client
// (Monitor Mode) can update live -- independent of whether this dashboard's
// own chat UI happened to be the one that sent the request.
async function logCompletedRequest(timing, samples, completedAt, { config: cfgParam, launchCommand: launchCmdParam } = {}) {
    try {
        // `samples`, `completedAt`, and (when provided) the launch
        // config/command were all captured on the completion log line (see the
        // pendingCompletionsByTaskId machinery in handleLogs) -- the actual
        // write/broadcast may run up to COMPLETION_FLUSH_DELAY_MS later,
        // waiting for a possible draft-acceptance line, and a server stop in
        // that window would null the globals out from under us.
        samples = samples || [];
        completedAt = completedAt || Date.now();
        const cfgSource = cfgParam || currentLaunchConfig;
        const cfg = cfgSource || {};
        const launchCmd = launchCmdParam !== undefined ? launchCmdParam : currentLaunchCommand;
        // Split the sample series into a prefill-phase line and a gen-phase
        // line using the real, completion-time-computed durations (not a live
        // per-sample estimate, which we have no way to get server-side --
        // llama.cpp's own progress lines are rate-limited, see markRequestActivity's
        // comment). genMs is the actual generation-phase duration, so counting
        // back from the total-time log line's timestamp gives a real
        // prefill/gen boundary timestamp to split the samples on.
        // Samples already carry real per-tick rates when llama printed progress
        // lines while they were taken (see liveProgress stamping) -- the flat
        // completion-time average is only a FALLBACK for samples that have
        // nothing (short requests below llama's progress-print thresholds).
        if (samples.length > 0 && timing.genMs != null) {
            const prefillEndTime = completedAt - timing.genMs;
            for (const s of samples) {
                if (s.t < prefillEndTime) {
                    s.prefillTps = s.prefillTps ?? timing.promptTps ?? null;
                    s.genTps = null;
                } else {
                    s.prefillTps = null;
                    s.genTps = s.genTps ?? timing.genTps ?? null;
                }
            }
        }
        const stats = await fetchCurrentTelemetry();
        const master = stats?.master || {};
        const worker = stats?.worker || {};
        const pRange = tpsRange(samples, 'prefillTps');
        const gRange = tpsRange(samples, 'genTps');
        const benchRow = {
            prefillTpsMin: pRange.min, prefillTpsMax: pRange.max,
            genTpsMin: gRange.min, genTpsMax: gRange.max,
            model: cfg.modelPath || '',
            ctx: cfg.ctx || '',
            ngl: cfg.ngl || '',
            rpc: cfg.rpcTarget ? 'yes' : 'no',
            transport: cfg.rpcTarget ? (cfg.transport || '') : 'Local',
            argString: cfg.argString || '',
            launchCommand: launchCmd,
            promptTps: timing.promptTps ?? '',
            genTps: timing.genTps ?? '',
            promptLatency: timing.promptMs != null ? (timing.promptMs / 1000).toFixed(2) : '',
            promptTokens: timing.promptTokens ?? '',
            gpuUtil: master.gpu_util, gpuPwr: master.gpu_pwr, masterGpuTemp: master.gpu_temp,
            cpuUtil: master.cpu_util, masterCpuTemp: master.cpu_temp,
            gpuMem: master.vram_used, ramUsage: master.process_ram ?? master.ram_used,
            workerGpuUtil: worker.gpu_util, workerGpuPwr: worker.gpu_pwr, workerGpuTemp: worker.gpu_temp,
            workerCpuTemp: worker.cpu_temp, workerVram: worker.vram_used, workerRam: worker.process_ram ?? worker.ram_used,
            devicesJson: stats?.devices ? JSON.stringify(stats.devices) : '',
            genTokens: timing.genTokens ?? '',
            wallTime: timing.wallTimeS ?? '',
            loadTime: finalLoadTime || '',
            configJson: cfgSource ? JSON.stringify(cfgSource) : '',
            // netThroughput/reasonTokens are frontend-only concepts (a client-side
            // delta calc, and reasoning-token counting from rendered content) --
            // left blank here, same as any other row missing optional fields.
            draftAcceptRate: timing.draftAcceptRate,
            draftAccepted: timing.draftAccepted,
            draftGenerated: timing.draftGenerated,
            draftMeanLen: timing.draftMeanLen,
            aborted: !!timing.aborted,
        };
        const runId = await appendBenchmarkRow(benchRow);
        // SQLite is the record from 2026-09-24 on (lib/db.js); the CSV row stays for old readers.
        benchDb.insertRequest({ ...benchRow, runId, completedAt, depthEnd: timing.depthEnd ?? null });
        rememberRequestSamples(runId, samples);
        broadcastState(`COMPLETION:${JSON.stringify({
            runId,
            timestamp: Date.now(),
            model: (cfg.modelPath || '').split('/').pop(),
            promptTps: timing.promptTps, genTps: timing.genTps,
            promptTokens: timing.promptTokens, genTokens: timing.genTokens,
            // the slot's tokens when it finished (llama's "stop processing: n_tokens"; 2026-11-24): Monitor's tooltip shows it as
            // "context at end" -- promptTokens counts only the NEW tokens, so new + generated is not the context
            depthEnd: timing.depthEnd ?? null,
            wallTime: timing.wallTimeS,
            draftAcceptRate: timing.draftAcceptRate ?? null,
            draftAccepted: timing.draftAccepted ?? null,
            draftGenerated: timing.draftGenerated ?? null,
            draftMeanLen: timing.draftMeanLen ?? null,
            aborted: !!timing.aborted,
            prefillTpsMin: pRange.min, prefillTpsMax: pRange.max,
            genTpsMin: gRange.min, genTpsMax: gRange.max,
            metrics: samples,
            detail: {
                modelPath: cfg.modelPath,
                ctx: cfg.ctx,
                ngl: cfg.ngl,
                rpc: cfg.rpcTarget ?? 'no',
                transport: cfg.rpcTarget ? (cfg.transport || '') : 'Local',
                devices: cfg.devices ?? null,
                deviceStats: stats?.devices ?? null,
                launchCommand: launchCmd,
                promptLatency: timing.promptLatency || null,
                gpuUtil: master.gpu_util ?? null,
                gpuMemory: master.gpu_mem_used ?? null,
                gpuPower: master.gpu_power ?? null,
                gpuTemp: master.gpu_temp ?? null,
                cpuMemUsed: master.mem_used ?? null,
                cpuMemAvail: master.mem_avail ?? null,
            }
        })}`);
    } catch (err) {
        console.error('Failed to log completed request:', err);
    }
}

async function initLogsDir() {
    try {
        await fs.mkdir(LOGS_DIR, { recursive: true });
        try {
            await fs.access(CSV_FILE);
            await migrateCsvHeader();
        } catch {
            await fs.writeFile(CSV_FILE, CSV_HEADERS);
        }
    } catch (err) {
        console.warn('Failed to init logs directory:', err.message);
    }
}

// The header is written ONCE, at file creation. Every column added since then
// (draft stats, then the tps ranges) was appended to the ROWS without updating
// it, so the on-disk header drifted out of sync -- 32 names against 38-value
// rows. Positional readers (/api/logs/recent, /api/logs/summary) were fine, but
// anything name-based -- pandas, Excel, csv.DictReader -- silently mislabels
// every column past the truncation point and reads draft acceptance as empty.
// Rewrite the header in place whenever it doesn't match. Columns are only ever
// APPENDED, so old short rows stay valid: readers already guard with
// `cols.length > N`.
async function migrateCsvHeader() {
    try {
        const content = await fs.readFile(CSV_FILE, 'utf-8');
        const nl = content.indexOf('\n');
        if (nl === -1) return;
        const current = content.slice(0, nl + 1);
        if (current === CSV_HEADERS) return;
        const oldCols = current.trim().split(',').length;
        const newCols = CSV_HEADERS.trim().split(',').length;
        if (newCols < oldCols) {
            console.warn(`CSV header has MORE columns (${oldCols}) than the code expects (${newCols}) -- refusing to truncate; leaving as is.`);
            return;
        }
        await fs.writeFile(CSV_FILE + '.bak', content);
        await fs.writeFile(CSV_FILE, CSV_HEADERS + content.slice(nl + 1));
        console.log(`CSV header migrated ${oldCols} -> ${newCols} columns (backup at ${CSV_FILE}.bak)`);
    } catch (err) {
        console.warn('CSV header migration skipped:', err.message);
    }
}

// --- SHARED LAUNCH PROFILES ---
// The single source of truth for saved launch configs, shared by the browser
// UI (which kept them in per-browser localStorage) and llama-cli (which kept
// them in ~/.llama-cli/profiles.json) -- a profile saved in either shows up
// in both. Lives in LOGS_DIR next to the benchmark CSV: user data, not code.
//
// Schema (v3):
//   { "version": 3, "profiles": { "<name>": {
//       "config": { ...launchConfig fields... },
//       "savedAt": <ms>, "lastLoadedAt": <ms|null> } } }
// `config` holds the SAME keys the dashboard launch form / buildLlamaArgs
// understand (modelPath, ctx, ngl, fa, cacheK/V, spec*, sampling, jinja,
// argString, ...) so both clients apply it without translation.
const PROFILES_FILE = path.join(LOGS_DIR, 'profiles.json');
// Pre-shared-store location of the CLI's profiles -- imported once at
// bootstrap so nothing the user saved is lost.
const CLI_PROFILES_FILE = path.join(os.homedir(), '.llama-cli', 'profiles.json');

function normalizeProfileConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return {};
    // A client may send a whole entry ({name, config, savedAt, ...}) instead
    // of the bare config object -- unwrap it either way.
    const unwrapped = (cfg.config && typeof cfg.config === 'object') ? cfg.config : cfg;
    const { name, savedAt, lastLoadedAt, config: _c, ...rest } = unwrapped;
    // Profiles always carry `devices`. The legacy deviceA/deviceB/rpcTarget/
    // tensorSplit fields stay alongside until every client reads the list
    // (HETERO-DEVICES-PLAN.md phases 3-4).
    if (Array.isArray(rest.devices)) {
        rest.devices = devicesModel.sanitizeDevices(rest.devices);
    } else {
        const devices = devicesModel.legacyToDevices(rest);
        if (devices.length > 0) rest.devices = devices;
    }
    return rest;
}

async function initProfilesStore() {
    try {
        const exists = await fs.access(PROFILES_FILE).then(() => true, () => false);
        if (exists) return; // already bootstrapped -- never clobber
        const doc = { version: 3, profiles: {} };
        let importedFrom = null;
        try {
            const raw = JSON.parse(await fs.readFile(CLI_PROFILES_FILE, 'utf-8'));
            if (raw && raw.version === 2 && raw.profiles && typeof raw.profiles === 'object') {
                for (const [name, cfg] of Object.entries(raw.profiles)) {
                    doc.profiles[name] = { config: normalizeProfileConfig(cfg), savedAt: Date.now(), lastLoadedAt: null };
                }
                importedFrom = CLI_PROFILES_FILE;
            } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                // Legacy llama-cli v1: { "<name>": { model, args } }
                for (const [name, p] of Object.entries(raw)) {
                    if (p && typeof p === 'object' && !Array.isArray(p)) {
                        doc.profiles[name] = {
                            config: { modelPath: p.model || '', argString: p.args || '' },
                            savedAt: Date.now(), lastLoadedAt: null,
                        };
                    }
                }
                importedFrom = CLI_PROFILES_FILE;
            }
        } catch { /* no CLI profiles to import */ }
        await fs.writeFile(PROFILES_FILE, JSON.stringify(doc, null, 2));
        const n = Object.keys(doc.profiles).length;
        console.log(`Profiles store ready at ${PROFILES_FILE} (${n} profile(s)${importedFrom ? ` imported from ${importedFrom}` : ''})`);
    } catch (err) {
        console.warn('Profiles store init failed:', err.message);
    }
}

async function loadProfilesDoc() {
    try {
        const doc = JSON.parse(await fs.readFile(PROFILES_FILE, 'utf-8'));
        if (doc && typeof doc.profiles === 'object' && doc.profiles) return doc;
    } catch { /* missing/corrupt -> empty */ }
    return { version: 3, profiles: {} };
}

async function saveProfilesDoc(doc) {
    await fs.mkdir(LOGS_DIR, { recursive: true });
    await fs.writeFile(PROFILES_FILE, JSON.stringify(doc, null, 2));
}

// --- HTTP SERVER ---
// Model-server port from the live launch command (--port N), defaulting to
// the documented 8080. Used by the /api/chat and /api/slots proxies so a
// custom-port launch is followed by the proxies automatically.
function portFromLaunchCommand() {
    const fromCfg = toFiniteNumber(currentLaunchConfig?.port);
    if (fromCfg !== undefined) return fromCfg;
    const m = String(currentLaunchCommand || '').match(/--port[ =](\d+)/);
    if (m) return parseInt(m[1], 10);
    if (/queue-serve\.sh/.test(currentLaunchCommand) || (currentLaunchConfig && currentLaunchConfig.engine === 'strata')) {
        return 8095;
    }
    return 8080;
}

// The GUI's opencode chats (2026-12-01): created on first use, so a dashboard that never sees /api/oc/ starts nothing.
// Their model is always this dashboard's own running server (ocSessions.ownTarget), never a queue lane's.
let ocManager = null, ocRoutesInst = null;
function ocTarget() {
    return ocSessions.ownTarget({ state: serverState, model: currentModel, launchConfig: currentLaunchConfig, launchCommand: currentLaunchCommand });
}
// Claude Code as an agent-chat backend (2026-12-04, lib/ccserve.js): its own token file (opencode.claudeTokenFile, default
// ~/.config/ai-dashboard/claude-agent-token, made with `claude setup-token`); none = listed with that step, never the sign-in.
// Its risky commands (git push, pkill, killall) ASK the owner in the chat (lib/ccpermit-mcp.js); a pinned chat's plugin
// adds its own ask / deny rules and model (backendOptions).
function agentBackends(o) {
    const home = os.homedir();
    const tilde = (f) => String(f).replace(/^~(?=\/|$)/, home);
    const tokenFile = tilde(o.claudeTokenFile || '~/.config/ai-dashboard/claude-agent-token');
    const claudeBin = tilde(o.claudeBin || (fsSync.existsSync(path.join(home, '.local', 'bin', 'claude')) ? '~/.local/bin/claude' : 'claude'));
    const agyBin = tilde(o.agyBin || (fsSync.existsSync(path.join(home, '.local', 'bin', 'agy')) ? '~/.local/bin/agy' : 'agy'));
    const detector = ocSessions.createBackendDetector({ checks: { claude: () => (ccToken(tokenFile) ? null : `needs its own token: on this machine run "claude setup-token" and save the token to ${tokenFile} (chmod 600)`) } });
    const strs = (a) => (Array.isArray(a) ? a.map(String) : []);
    const altBackends = {
        claude: ({ dir, settings, env, options = {} }) => new CcServe({ bin: claudeBin, cwd: dir, env, tokenFile, store: path.join(ocSessions.privateDir(home), 'claude-sessions'),
            ask: strs(options.ask), deny: strs(options.deny), addDirs: strs(options.addDirs), model: (settings && settings.model) || options.model || null, permissions: options.permissions || settings.permissions }),
        agy: ({ dir, settings, env, options = {} }) => new AgyServe({ bin: agyBin, cwd: dir, env, store: path.join(ocSessions.privateDir(home), 'agy-sessions'),
            addDirs: strs(options.addDirs), model: (settings && settings.model) || options.model || o.agyModel || null,
            modelCatalog: () => ((detector.list().find((b) => b.id === 'agy') || {}).models || []),
            permissions: options.permissions || settings.permissions, deny: strs(options.deny), pathPrepend: strs(options.pathPrepend) }),
    };
    return { altBackends, detector, agyBin };
}
// PINNED CHATS (2026-12-04): a plugin's one long chat (the bench plugin's lab manager), registered through
// ctx.agentChats().pin before or after the chats' manager exists (docs/plugins.md)
const agentPins = new Map();
function agentChatsService() {
    const m = () => { ocRoutes(); return ocManager; };
    return {
        pin: (key, def) => { agentPins.set(key, def); if (ocManager) ocManager.pin(key, def); },
        deliver: (key, text, o) => m().deliverPinned(key, text, o),
        live: (key) => m().livePinned(key),
        ask: (key, q) => m().askPinned(key, q),
        abort: (key) => m().abortPinned(key),
        // 12-08: the model a pinned chat on local waited for is up (its queued messages go), its agent now, a line into it
        ready: (key) => m().readyPinned(key),
        backend: (key) => m().backendPinned(key),
        note: (key, text) => m().notePinned(key, text),
        refresh: (key) => m().refreshPinned(key),
    };
}
// A plugin's own dashboard.config.json key, written back (2026-12-04: the lab manager's GUI controls): the file is read
// again, only that key replaced, written to a temporary file and renamed over it.
async function updateConfigKey(key, value) {
    if (typeof key !== 'string' || !key || ['plugins', 'llamaServerBuilds', 'remoteAccess', 'agentDirs', 'opencode'].includes(key)) throw new Error(`config key ${key} cannot be written by a plugin`);
    const cur = JSON.parse(await fs.readFile(DASHBOARD_CONFIG_FILE, 'utf-8'));
    cur[key] = value;
    const tmp = `${DASHBOARD_CONFIG_FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(cur, null, 2)}\n`);
    await fs.rename(tmp, DASHBOARD_CONFIG_FILE);
    dashboardFile = { ...dashboardFile, [key]: value };
    return value;
}
// USAGE LIMITS (12-08): Gemini's reset time from `agy usage` (the latest reset among its rows at 0%); the times the agent
// chats show are in the user's zone (dashboard.config.json labManager.timeZone, else the machine's)
const userZone = () => ((dashboardFile && dashboardFile.labManager) || {}).timeZone || null;
function agyUsageReset(bin) {
    return (backend) => new Promise((resolve) => {
        if (backend !== 'agy') return resolve(null);
        try {
            require('child_process').execFile(bin, ['usage'], { encoding: 'utf8', timeout: 20000 }, (err, out) => {
                if (err) return resolve(null);
                const at = String(out).split('\n')
                    .map((l) => (l.includes('\t') ? l.split('\t') : l.trim().split(/\s{2,}/)))
                    .filter((c) => c.length >= 4 && /^0(?:\.0+)?%$/.test(c[2].trim()))
                    .map((c) => Date.parse(c[3].trim()))
                    .filter(Number.isFinite);
                resolve(at.length ? Math.max(...at) : null);
            });
        } catch { resolve(null); }
    });
}
function ocRoutes() {
    if (ocRoutesInst) return ocRoutesInst;
    const o = (dashboardFile && dashboardFile.opencode) || {};   // the file's own key: dashboardConfig keeps only the keys it knows
    // the folders agents may work in (dashboard.config.json agentDirs; none = agent chats off) and the agent's optional
    // files (dashboard.config.json "opencode": driver, systemPromptPlugin, prompt, sidebar, docsPlugin, driverVersion, bin)
    // a machine set up from the 8 GB kit names no "opencode": its agent chats get the kit's tested setup (lib/simplelaunch.js)
    const ag = agentBackends(o);   // Claude Code (2026-12-04)
    // the loop guard (2026-12-04): opencode.loopGuard overrides lib/loopguard.js's defaults ({off: true} = none); every
    // trigger is logged to logs/agent-loop-guard.jsonl
    const loopLog = (ev) => { console.log(`[opencode] loop guard ${ev.action} chat ${String(ev.chat).slice(0, 8)}: ${ev.period}-byte block x${ev.repeats}`); fsSync.appendFile(path.join(LOGS_DIR, 'agent-loop-guard.jsonl'), `${JSON.stringify({ ...ev, unit: String(ev.unit || '').slice(0, 200) })}\n`, () => {}); };
    ocManager = ocSessions.createManager({ limitReset: agyUsageReset(ag.agyBin), timeZone: userZone, paths: simpleLaunch.agentPaths(ocConfig.agentPaths(os.homedir(), o), simpleKit()), allowRoots: ocSessions.agentDirs(dashboardFile), permissions: o.permissions || null, target: ocTarget, log: (m) => console.log(`[opencode] ${m}`), pins: agentPins, altBackends: ag.altBackends,
        loopGuard: o.loopGuard && typeof o.loopGuard === 'object' ? o.loopGuard : {}, onLoop: loopLog,
        // the 8 GB kit (2026-12-08): a new agent chat's interaction mode is the one its owner last picked in the terminal
        modeDefault: () => simpleLaunch.chatModeDefault(simpleKit(), os.homedir()),
        onActivity: (c) => { if (!c || (c.backend || 'opencode') === 'opencode') lastChatAt = Date.now(); } });
    // the agent chats' default model (dashboard.config.json opencode.launchProfile, a saved profile; launchRamGiB: {profile: GiB}
    // the RAM it holds) and the free memory now: the page offers it, or a lane to take over, when no model runs (2026-12-04)
    const launchInfo = () => { const f = (dashboardFile && dashboardFile.opencode) || {}; const free = memAvailableMib(); return { profile: f.launchProfile || null, ramGiB: f.launchRamGiB && typeof f.launchRamGiB === 'object' ? f.launchRamGiB : {}, ramFreeGiB: free == null ? null : Math.round(free / 102.4) / 10 }; };
    ocRoutesInst = ocRoutesModel.createRoutes({ manager: ocManager, gate: ocGate.createGate({ file: o.gateFile || ocGate.defaultFile(), log: (m) => console.log(m) }), parseBody, target: ocTarget,
        devices: require('./lib/ocdevices').createDevices({ file: o.devicesFile || null }),   // remembered devices (12-09)
        // a backend at its usage limit: not available, with the time it resets (the picker greys it with a clock, 12-08)
        backends: () => ag.detector.list().map((b) => { const l = ocManager.limitOf(b.id); return l ? { ...b, available: false, limitedUntil: l.until, limitText: ocManager.limitClock(l), note: `usage limit until ${ocManager.limitClock(l)}` } : b; }), launchInfo });
    return ocRoutesInst;
}
let chatbotRoutesInst = null;
function chatbotRoutes() {
    if (chatbotRoutesInst) return chatbotRoutesInst;
    const o = (dashboardFile && dashboardFile.opencode) || {};
    const store = chatbotSessionsModel.createChatbotStore({ file: o.chatbotSessionsFile || null });
    chatbotRoutesInst = chatbotSessionsModel.createChatbotRoutes({ store, parseBody, crossOrigin: ocRoutesModel.crossOrigin });
    return chatbotRoutesInst;
}

// The 8 GB kit on this machine (lib/simplelaunch.js: dashboard.config.json launcher.kit, LMDASH_KIT_DIR, or the llm-launch
// wrapper its install-lmdash.sh writes), read for its agent setup; null without one (the lab) or when it cannot be read.
function simpleKit() {
    try { const dir = simpleLaunch.findKit({ config: dashboardFile, env: process.env, home: os.homedir() }); return dir ? simpleLaunch.readKit(dir) : null; } catch { return null; }
}

// A model's thinking levels for the Simple launcher: only where its chat template takes reasoning_effort (the profile's own
// template file, else the GGUF's). Read through lib/gguf.js's cache.
function simpleThinkingOf(cfg) {
    if (cfg.chatTemplateFile) { try { return simpleLaunch.thinkingFromTemplate(fsSync.readFileSync(cfg.chatTemplateFile, 'utf8')); } catch { return null; } }
    if (!cfg.modelPath) return null;
    try { return simpleLaunch.thinkingFromTemplate(require('./lib/gguf').readFile(cfg.modelPath).kv['tokenizer.chat_template']); } catch { return null; }
}

// Stop the dashboard's own engine (POST /api/stop, and a plugin's ctx.stopEngine(): the Chat take-over gives a lane its
// card back after 30 idle minutes, 2026-11-27). Returns a Promise that resolves once BOTH the :8080 loopback bridge is
// closed and the model process has exited (so resuming a lane afterwards never collides on :8080 or VRAM).
// Launch the recorded engine again through /api/start on the loopback (2026-12-07): every guard a start has (allowlist,
// memory gate, model/build check, busy cards -- never forced). A refusal or a failed load leaves the reason for the chat
// (GET /api/launch/resume) and lets the Chat hold go; POST /api/launch/resume tries again.
async function relaunchOwnEngine(rec, { manual = false } = {}) {
    ownEngine.setStatus({ state: 'pending', error: null, model: rec.model || null, cards: rec.cards || null, at: Date.now(), rec });
    const fail = (error) => {
        ownEngine.setStatus({ state: 'failed', error });
        console.warn(`[own-engine] not brought back: ${error}`);
        if (!llamaProcess && !attachedEngine) launchStopped();   // the cards held for it go back to the queue
        return { ok: false, error };
    };
    const orphan = await ownEngine.stopOrphan(rec);
    if (orphan === 'foreign') return fail(`pid ${rec.pid} is another program now; nothing was stopped`);
    if (orphan === 'stopped') await new Promise((r) => setTimeout(r, 3000));   // its card memory goes back
    if (llamaProcess || attachedEngine || launchPending) return fail('another engine is running');
    let r;
    try {
        const resp = await fetch(`http://127.0.0.1:${PORT}/api/start`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `mc_session=${INTERNAL_SESSION}` },
            body: JSON.stringify({ ...rec.body, origin: manual ? 'relaunch' : 'restart' }), signal: AbortSignal.timeout(60000) });
        const j = await resp.json().catch(() => ({}));
        r = resp.ok ? { ok: true, note: j.note || null } : { ok: false, error: j.error || `HTTP ${resp.status}` };
    } catch (err) { r = { ok: false, error: err.message }; }
    if (!r.ok) return fail(r.error);
    ownEngine.setStatus({ state: 'starting', error: null });
    console.log(`[own-engine] ${manual ? 'relaunched' : 'brought back after the restart'}: ${rec.model || 'the engine'}${r.note ? ` (${r.note})` : ''}`);
    return { ok: true, note: r.note };
}

function stopOwnEngine() {
    if (attachedEngine) { detachEngine(); return Promise.resolve(); }   // an engine we did not start: let go of it, never kill it
    ownEngine.clear('stopped');   // a stop is meant: a restart does not bring it back
    if (['pending', 'failed'].includes(ownEngine.status().state)) ownEngine.setStatus({ state: null, error: null });
    const bridgeClosed = closeLoopbackBridge();
    serverState = 'stopping';
    broadcastState();
    // The master always runs as a directly-spawned process now -- no
    // compose container to bring down.
    // Request the kill but don't null `llamaProcess` here -- the process's own
    // 'close' handler (registered at spawn time) is now the single place that
    // clears shared state, once the process has actually exited. Nulling it here
    // first was the other half of the race that used to crash the whole process
    // (see dashboard-bugs1-analysis.md item 13).
    let exited = Promise.resolve();
    if (llamaProcess) {
        const proc = llamaProcess;
        exited = new Promise((resolve) => {
            if (proc.exitCode != null || proc.signalCode != null) return resolve();
            const done = () => { clearTimeout(guard); resolve(); };
            const guard = setTimeout(done, 5000);
            if (guard.unref) guard.unref();
            proc.once('close', done);
            proc.once('exit', done);
        });
        try {
            proc.kill('SIGTERM');
        } catch { /* process may already be gone */ }
        // Escalate to SIGKILL if it ignores SIGTERM (e.g. stuck in a
        // long syscall) -- the 'close' handler is the only place that
        // clears state, so a kill that lands after close is a no-op.
        setTimeout(() => {
            try { proc.kill('SIGKILL'); } catch { /* already gone */ }
        }, 3000).unref();
    }
    serverState = 'stopped';
    currentModel = '';
    isRpc = false;
    currentLaunchConfig = null;
    broadcastState();
    // Drop the RPC forward once llama-server is gone -- unless a new
    // boot has claimed it in the meantime.
    setTimeout(() => { if (!llamaProcess && !launchPending) closeAllRpcTunnels(); }, 4000).unref();
    return Promise.all([bridgeClosed, exited]).then(() => undefined);
}

// Use an engine this dashboard did not start (ctx.attachEngine). info: { port, model, modelPath, ctx, engine, command,
// owner, label, pid }. Refused while our own engine runs or starts, or another is attached.
function attachEngine(info = {}) {
    const port = Number(info.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('attach: a port is required');
    if (llamaProcess || launchPending) throw new Error('a model is already running in Chat: stop it first');
    if (attachedEngine) throw new Error(`Chat is already using ${attachedEngine.label || 'an engine'} (:${attachedEngine.port}): stop it first`);
    attachedEngine = { port, owner: String(info.owner || ''), label: info.label || null, pid: Number(info.pid) || null, engine: info.engine || null };
    currentModel = info.model || `:${port}`;
    isRpc = false;
    currentLaunchConfig = { port, model: info.model || null, modelPath: info.modelPath || null, engine: info.engine || null, ctx: Number(info.ctx) || null, loopback: false, attached: { owner: attachedEngine.owner, label: attachedEngine.label } };
    currentLaunchCommand = info.command || `(attached to 127.0.0.1:${port})`;
    serverState = 'ready';
    serverStartedAt = Date.now();
    loadStartTime = 0;
    finalLoadTime = 0;
    currentVision = null;
    console.log(`[attach] Chat uses ${attachedEngine.label || 'an engine'} on :${port} (${attachedEngine.owner})`);
    broadcastState();
    refreshVisionFromProps();
    return { ok: true, port };
}
/** Let go of an attached engine (`owner`: only its own). -> whether one was let go */
function detachEngine(owner) {
    if (!attachedEngine || (owner && attachedEngine.owner !== owner)) return false;
    console.log(`[attach] Chat lets go of :${attachedEngine.port} (${attachedEngine.owner})`);
    attachedEngine = null;
    serverState = 'stopped';
    currentModel = '';
    isRpc = false;
    currentLaunchConfig = null;
    currentVision = null;
    broadcastState();
    return true;
}

// The cards our own engine holds, told to the plugins (2026-11-27, ai-31: a Chat launch on a card a queue lane may use
// next was invisible to the queue's runners, which gate only on queue items and held cards). launch.started gets
// the physical ids of the cards it runs on (topology: a Vulkan id is the same card as its ROCm id; the runners name
// cards ROCm<n> / CUDA<n>); launch.stopped when it has exited. The bench plugin holds them for its runners.
function launchCardIds(command, args, devices) {
    try {
        const topo = currentTopology(/(^|\/)llama-server$/.test(String(command || '')) ? command : null);
        const keys = launchGuard.neededCards({ command, args, devices, topology: topo });
        const ids = keys.map((k) => {
            const c = (topo.cards || []).find((x) => x.key === k);
            return c ? (c.ids.find((i) => /^(ROCm|CUDA)\d+$/.test(i)) || c.ids[0]) : null;
        }).filter(Boolean);
        return [...new Set(ids)];
    } catch { return []; }
}
function launchStarted(command, args, devices, config) {
    try { plugins.call('launch.started', { devices: launchCardIds(command, args, devices), port: portFromLaunchCommand(), engine: (config && config.engine) || null, command: formatCommand(command, args),
        pid: llamaProcess && llamaProcess.pid ? llamaProcess.pid : null, model: (config && (config.model || config.modelPath)) || null }); }
    catch (err) { console.warn(`launch.started: ${err.message}`); }
}
function launchStopped() {
    try { plugins.call('launch.stopped', {}); } catch (err) { console.warn(`launch.stopped: ${err.message}`); }
}

// starting -> ready: the engine's "model loaded" line, or (an engine that prints none: hipfire's shim) its /health
function becomeReady() {
    // from 'starting', or 'loading': a llama-server logs `load_model: loading model` before its "model loaded" line (only
    // 'starting' was accepted from 11-27 to 12-02, and a real llama-server launch then never became ready)
    if (serverState !== 'starting' && serverState !== 'loading') return;
    serverState = 'ready';
    if (loadStartTime > 0) {
        finalLoadTime = ((Date.now() - loadStartTime) / 1000).toFixed(1);
        loadStartTime = 0;
    }
    broadcastState();
    refreshVisionFromProps();
    try { noteReady(); } catch { /* best effort: never in the way of ready */ }
}
// Ready (2026-12-07): this build loads this model -- the model's known-good build, for the launcher's next pick; and a
// relaunch after a restart is done.
function noteReady() {
    if (currentLaunchConfig && currentLaunchConfig.modelPath && (currentLaunchBuild || currentLaunchBinary)) buildCompat.recordOutcome(MODEL_BUILDS_FILE, { modelPath: currentLaunchConfig.modelPath, build: currentLaunchBuild || currentLaunchBinary, ok: true });
    if (ownEngine.status().state === 'starting') ownEngine.setStatus({ state: 'done', error: null });
}
// Ready by GET /health = 200 on the launch's own port (2026-11-27): for an engine whose log has no "model loaded" line.
// Only for such a launch -- another server answering on the port must not make ours look ready -- and only while this
// launch (its generation) is the one starting.
let llamaProcessGeneration = 0;
function watchHealthUntilReady(generation) {
    const tick = () => {
        if (generation !== llamaProcessGeneration || (serverState !== 'starting' && serverState !== 'loading') || !llamaProcess) return;
        const req = http.get({ host: '127.0.0.1', port: portFromLaunchCommand(), path: '/health', timeout: 1500 }, (res) => {
            res.resume();
            if (res.statusCode === 200 && generation === llamaProcessGeneration) { console.log('[start] /health 200: ready'); becomeReady(); }
            else setTimeout(tick, 2000).unref();
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => setTimeout(tick, 2000).unref());
    };
    setTimeout(tick, 2000).unref();
}

// Whether a TCP port on loopback can be bound right now (the launch's port choice above)
function tcpPortFree(port) {
    return new Promise((resolve) => {
        const t = net.createServer();
        t.once('error', () => resolve(false));
        t.listen({ port, host: '127.0.0.1' }, () => t.close(() => resolve(true)));
    });
}

// The engine's own word on images, once it is up (lib/vision.js): llama-server's GET /props `modalities.vision`. An
// engine that does not answer (Strata, an older build) keeps what its launch args said.
function refreshVisionFromProps() {
    const port = portFromLaunchCommand();
    const req = http.get({ host: '127.0.0.1', port, path: '/props', timeout: 3000 }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { if (body.length < 1e6) body += c; });
        res.on('end', () => {
            let v = null; try { v = visionModel.fromProps(JSON.parse(body)); } catch { v = null; }
            if (v !== null && serverState === 'ready' && v !== currentVision) { currentVision = v; broadcastState(); }
        });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
}

// Loopback bridge on 127.0.0.1:8080: when the active model server is running on a
// custom port (such as Strata on 8095), local clients hardcoded to 8080 (like
// OpenCode's llama-local provider or Tailscale port forwarding) still connect cleanly.
let loopbackBridge = null;

function ensureLoopbackBridge() {
    // Disabled (2026-12-06): 127.0.0.1:8080 belongs to the local-gpu lane's record-proxy.js.
    // Forwarding :8080 collides with local-gpu while it runs or resumes. Dashboard Chat, /api/slots,
    // opencode chats (lib/ocsessions.js ownTarget), and dash-cli all connect directly to the model
    // server's own port (default 8097).
    closeLoopbackBridge();
}

function closeLoopbackBridge() {
    if (loopbackBridge) {
        const b = loopbackBridge;
        loopbackBridge = null;
        return new Promise((resolve) => {
            try { b.close(() => resolve()); } catch { resolve(); }
        });
    }
    return Promise.resolve();
}

const server = http.createServer(async (req, res) => {
    reqTally.count(req, res);   // every request, before OPTIONS and the gate: the gate's 401s are requests too
    // Only this machine's own names (2026-12-02, lib/hostallow.js): a DNS-rebinding page arrives with its own name in Host
    if (!hostAllow.ok(req.headers.host)) {
        res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('This dashboard does not answer to that name. Add it to dashboard.config.json "allowedHosts" on the machine.\n');
    }
    // A state-changing request from another site is refused (2026-12-02): every route answers any origin (below), so
    // a page Kyle opens could otherwise POST here -- launch an engine, stop one, drive a chat. Same-origin pages, the CLI
    // and scripts (no Origin, no Sec-Fetch-Site) are unaffected (lib/ocroutes.js crossOrigin).
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && ocRoutesModel.crossOrigin(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'cross-site request refused' }));
    }
    // opencode and chatbot session routes are same-origin only: no any-origin header, and no preflight ever passes
    if (req.method === 'OPTIONS' && (String(req.url || '').startsWith('/api/oc/') || String(req.url || '').startsWith('/api/chatbot/'))) { res.writeHead(403); return res.end(); }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') { res.writeHead(200); return res.end(); }

    // --- THE GATE (a tunnel up, or always with remoteAccess.passwordFile since 2026-12-02: nothing else is reachable) ---
    // Login is the single unauthenticated entry point; everything else must
    // already carry a valid Bearer password or session cookie.
    if (gateActive()) {
        if (req.url === '/api/tunnel/login' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch { body = {}; }
            if (verifyTunnelPassword(body.password)) {
                const token = mintSession();   // signed: survives a dashboard restart
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Set-Cookie': `mc_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_S}`,
                });
                return res.end(JSON.stringify({ ok: true }));
            }
            // a wrong password: the same 401, plus where the gate page should send the browser (lib/gate.js)
            const fail = gateModel.loginFailure(dashboardConfig.remoteAccess);
            res.writeHead(fail.status, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(fail.body));
        }
        // The site's icons (2026-10-22) are the one other thing a locked browser may fetch: the gate page names them,
        // and a browser asks for /favicon.ico on its own. The same five images the public site serves; nothing else.
        if (!tunnelAuthenticated(req) && !(req.method === 'GET' && SITE_SHELL.has(req.url.split('?')[0]))) return tunnelGateResponse(req, res);
    }

    try {
        // --- FIRST-RUN SETUP (this machine only, behind the gate when a password is set; lib/setup/routes.js) ---
        if (req.url === '/setup' || String(req.url || '').startsWith('/setup?') || String(req.url || '').startsWith('/api/setup/')) { if (await setupRoutes().handle(req, res)) return; }

        // --- OPENCODE & CHATBOT SESSIONS (behind the tunnel gate above) ---
        if (String(req.url || '').startsWith('/api/oc/')) { if (await ocRoutes().handle(req, res)) return; }
        if (String(req.url || '').startsWith('/api/chatbot/')) { if (await chatbotRoutes().handle(req, res)) return; }

        // --- VERSIONED ASSETS: /v/<hash>/script.js, /v/<hash>/ui/models/index.js, ... (lib/assets.js, 2026-10-06) ---
        // Immutable only while <hash> is the current one, and then from the very bytes that were hashed. Under an old
        // hash (a page opened before an edit, importing a module late) or for a file outside the set, the prefix is
        // dropped and the request is answered by the plain handlers below, uncached, as it always was.
        const vm = req.method === 'GET' ? /^\/v\/([0-9a-f]{6,40})(\/[^?#]*)/.exec(req.url) : null;
        if (vm) {
            const file = appAssets.versioned(vm[1], vm[2]);
            if (file) {
                return sendCompressed(req, res, file.body, { 'Content-Type': file.type, 'Cache-Control': ASSET_IMMUTABLE }, 1024,
                    { br: () => appAssets.encoded(file, 'br'), gzip: () => appAssets.encoded(file, 'gzip') });
            }
            if (/^\/(?:(?:vendor\/)?[\w.-]+|ui\/[\w-]+\/[\w.-]+)\.(?:js|css|map|ico|png|svg)$/.test(vm[2])) req.url = vm[2];   // only ever a static file
        }
        // --- PLUGINS (lib/plugins.js, docs/plugins.md, 2026-11-25): a plugin's own files, what is loaded, its routes.
        // Plugin routes are tried before the core's, so a plugin answers the URLs it registered.
        if (req.method === 'GET' && req.url.startsWith('/plugins/')) {
            // a page file under its content hash (/plugins/<name>/v/<hash>/ui/...): immutable while the hash is current,
            // from the bytes that were hashed; under an old hash, the plain file, uncached
            const v = plugins.versionedFile(req.url);
            if (v && v.entry) {
                return sendCompressed(req, res, v.entry.body, { 'Content-Type': v.entry.type, 'Cache-Control': ASSET_IMMUTABLE }, 1024,
                    { br: () => v.assets.encoded(v.entry, 'br'), gzip: () => v.assets.encoded(v.entry, 'gzip') });
            }
            const file = plugins.staticFile(v && v.plain ? v.plain : req.url);
            if (!file) { res.writeHead(404); return res.end('Not found'); }
            return servePluginFile(req, res, file);
        }
        if (req.method === 'GET' && (req.url === '/api/plugins' || req.url.startsWith('/api/plugins?'))) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify(plugins.describe()));
        }
        if (plugins.routes.length && await plugins.route(req, res)) return;

        // --- UI ---
        // (a query string is the page's own: ?theme=light, 2026-11-28 -- ui/shared/themepref.js reads it)
        if (/^\/(index\.html)?(\?|$)/.test(req.url)) {
            let content = await fs.readFile(path.join(__dirname, 'index.html'), 'utf-8');
            // Cache-busting: no-store alone proved insufficient -- browsers
            // still served a stale script.js (silently running old code against
            // a fresh index.html, which is exactly the mismatch the header was
            // meant to prevent). So every local asset URL carries a version: a
            // changed file is a different URL and CANNOT be served from cache,
            // while an unchanged one still caches normally.
            // Since 2026-10-06 the version is a path prefix, /v/<hash>/..., over the
            // bytes of ALL the app's JS and CSS (lib/assets.js), not ?v=<mtime> on the
            // tags in this file: the ES modules those tags import were never stamped
            // (relative imports drop a query string, but keep a directory), so 28
            // modules were re-downloaded on every load, `no-store`. Now they are
            // immutable under their hash and this page, still never cached, names it.
            content = appAssets.versionHtml(content);
            // anything local left outside that set keeps the old per-file mtime stamp
            const stamp = async (relPath) => {
                try {
                    const st = await fs.stat(path.join(__dirname, relPath));
                    return String(Math.floor(st.mtimeMs));
                } catch { return String(Date.now()); }
            };
            const assetRe = /(src|href)="(\.\/[^"?]+\.(?:js|css))"/g;
            const matches = [...content.matchAll(assetRe)];
            const versions = await Promise.all(matches.map(m => stamp(m[2])));
            let i = 0;
            content = content.replace(assetRe, (full, attr, url) => `${attr}="${url}?v=${versions[i++]}"`);
            // the plugins' tabs, views, styles and scripts in place of index.html's plugin markers (lib/pluginpage.js)
            content = pluginPage.compose(content, plugins.pageParts(), { readView: (f) => fsSync.readFileSync(f, 'utf-8'), warn: (m) => console.warn(m) });
            return sendCompressed(req, res, Buffer.from(content), { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' });   // CDN-Cache-Control: an edge (Cloudflare) is told too, whatever its cache rules say (12-09)
        }

        // --- SSE STATUS ---
        else if (req.url === '/api/status' || req.url.startsWith('/api/status?')) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
            clients.push(res);
            broadcastState();
            // ?ticks=1: the browser's stream also carries the 1 Hz telemetry and lanes (LIVE TICKS above), the newest
            // of each at once so a fresh page has its sidebar numbers without a poll
            if (/[?&]ticks=1(?:&|$)/.test(req.url)) {
                tickClients.add(res);
                if (lastServerTelemetry) res.write(tickFrame('telemetry', lastServerTelemetry));
                res.write(tickFrame('lanes', lanesLiveAnswer()));
            }
            req.on('close', () => { clients = clients.filter(c => c !== res); tickClients.delete(res); });
            return;
        }

        // The live chat (/api/livechat, /api/livechat/status) is the bench plugin's (plugins/bench/routes/lanes.js).
        // The lab blog's editor (GET /posts, /api/posts/*) is the bench plugin's (plugins/bench/routes/posts.js).
        // Combined live t/s across local GPU lanes (lanesLive above). 2026-10-01. Since 2026-10-22 the browser gets it
        // on its status stream (`event: lanes`) and asks here only while that stream is quiet.
        // hipfire as a Chat engine (lib/hipfire.js, 2026-11-27): its installs (dashboard.config.json hipfireInstalls) with
        // their models and whether one already serves, the cards it can run on, and the launch command for a pick
        else if (req.url === '/api/hipfire/installs' && req.method === 'GET') {
            const devices = (cachedDetected(null) || []).map((d) => d.id).filter((id) => /^(ROCm|CUDA)\d+$/.test(id));
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({ installs: hipfireModel.installs(dashboardFile, expandPath), devices }));
        }
        else if (req.url === '/api/hipfire/preview' && req.method === 'POST') {
            let b; try { b = JSON.parse(await parseBody(req)); } catch { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            const inst = hipfireModel.installs(dashboardFile, expandPath).find((i) => i.home === expandPath(String(b.home || '')));
            const c = hipfireModel.command(inst, b);
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            // the card guard's answer too (2026-11-28): a queue item, or an engine a take-over kept, on the picked card
            let busy = [];
            if (c.argv) { try { busy = launchBusy(c.argv[0], c.argv.slice(1), null); } catch { busy = []; } }
            return res.end(JSON.stringify(c.argv ? { command: formatCommand(c.argv[0], c.argv.slice(1)), busy } : { error: c.error }));
        }
        // The engines other work is running that Chat could take over (the launch.lanes hook, 2026-11-27): the Chat tab's
        // list (ui/laneengines/). Each record's actions are the plugin's to answer.
        else if (req.url === '/api/launch/lanes' && req.method === 'GET') {
            let lanes = [];
            try { lanes = plugins.call('launch.lanes') || []; } catch (err) { console.warn(`launch.lanes: ${err.message}`); }
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({ lanes, ownServer: !!(llamaProcess || attachedEngine), attached: attachedEngine ? { owner: attachedEngine.owner, port: attachedEngine.port } : null, state: serverState }));
        }
        else if (req.url === '/api/lanes/live' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify(lanesLiveAnswer()));
        }

        // The Models tab and the boards (/api/models/catalog|running|leaderboards|tasks, /api/model) are the bench plugin's
        // (plugins/bench/routes/models.js).

        // --- MODELS ---
        else if (req.url === '/api/models') {
            // One entry per model file: split models once (part 1's path, the name without
            // "-00001-of-0000N", the size of all parts), a file reached by two paths once (the
            // other path in `aliases`). See lib/modelscan.js.
            let uniqueModels = [];
            try { uniqueModels = await modelScan.scanModelDirs(modelRoots()); }
            catch (err) { console.warn('Model scan failed:', err.message); }

            // Each model's matching multimodal projector (lib/mmproj.js), so
            // clients can fill the mmproj path in. The scan already lists the
            // mmproj*.gguf files; mtimes break ties between candidates.
            const mmprojCandidates = await Promise.all(uniqueModels
                .filter((m) => mmprojModel.isMmproj(m.path))
                .map(async (m) => ({ path: m.path, mtimeMs: (await fs.stat(m.path).catch(() => null))?.mtimeMs || 0 })));
            for (const m of uniqueModels) m.mmproj = mmprojModel.pickMmproj(m.path, mmprojCandidates);

            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(uniqueModels));
        }

        // The web app manifest (2026-11-27): the dashboard installs as an app from a browser (Chrome / Edge "Install",
        // Safari "Add to Dock" / "Add to Home Screen")
        else if (req.url.split('?')[0] === '/manifest.webmanifest' && req.method === 'GET') {
            try {
                const body = await fs.readFile(path.join(__dirname, 'manifest.webmanifest'));
                res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' });
                return res.end(body);
            } catch { res.writeHead(404); return res.end('Not found'); }
        }
        // PWA service worker for Web Push notifications (2026-12-06)
        else if (req.url.split('?')[0] === '/sw.js' && req.method === 'GET') {
            try {
                const body = await fs.readFile(path.join(__dirname, 'sw.js'));
                res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
                return res.end(body);
            } catch { res.writeHead(404); return res.end('Not found'); }
        }
        else if (req.url.split('?')[0] === '/api/push/vapid-key' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({ publicKey: webPush.publicKey(), count: webPush.count() }));
        }
        else if (req.url.split('?')[0] === '/api/push/subscribe' && req.method === 'POST') {
            try {
                const b = JSON.parse(await parseBody(req, 64 * 1024) || '{}');
                const r = webPush.subscribe(b.subscription || b, { label: b.label || null });
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify(r));
            } catch (err) {
                res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ error: err.message }));
            }
        }
        else if (req.url.split('?')[0] === '/api/push/unsubscribe' && req.method === 'POST') {
            try {
                const b = JSON.parse(await parseBody(req, 64 * 1024) || '{}');
                const r = webPush.unsubscribe(String(b.endpoint || ''));
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify(r));
            } catch (err) {
                res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ error: err.message }));
            }
        }
        else if (req.url.split('?')[0] === '/api/push/test' && req.method === 'POST') {
            try {
                const b = JSON.parse(await parseBody(req, 64 * 1024) || '{}');
                const r = await webPush.sendAll({
                    title: String(b.title || 'LM-Dash').slice(0, 120),
                    body: String(b.body || 'Push alerts are active for the Lab manager.').slice(0, 400),
                    url: '/#chat', tag: 'lmdash-test', urgency: 'normal',
                });
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify(r));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ error: err.message }));
            }
        }

        // Strip the ?v=<mtime> cache-busting stamp the html handler adds before
        // matching/resolving -- the pattern is $-anchored and the query is not
        // part of the filename.
        else if (req.url.split('?')[0].match(/^\/(?:vendor\/)?[\w.-]+\.(js|css|map|ico|png|svg)$/)) {
            const urlPath = req.url.split('?')[0];
            const filePath = path.join(__dirname, urlPath);
            // Prevent path traversal — ensure resolved path stays in __dirname
            if (!filePath.startsWith(__dirname)) {
                res.writeHead(403);
                return res.end('Forbidden');
            }
            const types = {
                '.js': 'application/javascript',
                '.css': 'text/css',
                '.map': 'application/json',
                '.ico': 'image/x-icon',
                '.png': 'image/png',
                '.svg': 'image/svg+xml'
            };
            try {
                const content = await fs.readFile(filePath);
                const headers = { 'Content-Type': types[path.extname(filePath)] || 'application/octet-stream' };
                // vendor/ assets are stable; the app's own js/css must never be
                // cached against a mismatched index.html (see the html handler).
                if (!urlPath.startsWith('/vendor/')) headers['Cache-Control'] = SITE_ICONS.has(urlPath) ? 'public, max-age=86400' : 'no-store';   // icons: the same bytes for days
                if (/\.(js|css|map|svg)$/.test(urlPath)) return sendCompressed(req, res, content, headers);   // text: compressed (2026-10-06)
                res.writeHead(200, headers);
                return res.end(content);
            } catch (err) {
                res.writeHead(404);
                return res.end('Not found');
            }
        }

        // --- BENCHMARK LOG (manual/external logging; the dashboard's own chat no
        // longer calls this automatically -- see logCompletedRequest() for the
        // client-agnostic capture that replaced it, Item 12/Monitor Mode) ---
        else if (req.url === '/api/log' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            const runId = await appendBenchmarkRow(body);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true, run_id: runId }));
        }

        // --- CSV DOWNLOAD ---
        else if (req.url === '/api/logs/csv' && req.method === 'GET') {
            try {
                const csv = await fs.readFile(CSV_FILE, 'utf-8');
                res.writeHead(200, { 'Content-Type': 'text/csv' });
                return res.end(csv);
            } catch {
                res.writeHead(404);
                return res.end();
            }
        }

        // --- PER-REQUEST OMNI GRAPH SAMPLES (Monitor Mode) ---
        // Backs the "expand" view on a Monitor / History table row -- returns the
        // sample series collected while that specific request was in flight:
        // the in-memory ring (recentRequestSamples) for LM-Dash's own newest
        // requests, else bench.sqlite's request_samples (lib/reqsamples.js: every
        // queue lane's requests and LM-Dash's own, kept by count and age).
        // With fewer than 2 samples the answer carries `reason` (one sentence:
        // why), from the stored record or from the run id and the row's time
        // (`at`, ms, optional): older than the store, imported from a log, ...
        else if (req.url.startsWith('/api/logs/samples') && req.method === 'GET') {
            const queryParams = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
            const runId = queryParams.get('runId') || '';
            let out = null;
            const ring = runId ? recentRequestSamples.get(runId) : null;
            if (ring && ring.length >= 2) out = { samples: ring };
            else {
                const kept = runId ? requestSamplesStore.get(runId) : null;
                if (kept && kept.samples.length >= 2) out = { samples: kept.samples, note: kept.note || null, lane: kept.lane || null };
                else out = { samples: (kept && kept.samples) || ring || [], reason: (kept && kept.reason) || reqSamples.missingReason(runId, Number(queryParams.get('at')) || null, requestSamplesStore.bounds()) };
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(out));
        }

        // --- IN-PROGRESS REQUEST SAMPLES (Monitor's live rolling graph) ---
        // A read-only peek at activeRequestSamples -- NOT takeRequestSamples(),
        // which would drain the buffer that logCompletedRequest still needs at
        // completion time. Lets Monitor's "last 2 minutes" graph show something
        // while a request is still streaming, rather than only ever updating
        // once a request finishes (which could be minutes away for a long
        // generation, making the graph look dead despite real activity).
        else if (req.url === '/api/logs/active-samples' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ samples: activeRequestSamples }));
        }

        // --- HISTORY CHART WINDOW (2026-10-01, Kyle) ---
        // GET /api/logs/range?from=<ms>&to=<ms>&max=<n>[&view_from&view_to | &window=default]: the chart's points for requests completed in
        // [from, to], CSV + DB-only rows (same dedupe as /api/logs/recent), downsampled server-side to
        // <= max (default 1500, capped 100..4000) real points -- see lib/history.js for why min/max per
        // bucket. No from/to = the whole extent ("all"). Also returns the overall extent (how far the
        // chart can pan) and the default window (24 h to the newest request, widened if sparse).
        // The table still pages /api/logs/recent by runs; it no longer drives the chart.
        else if (req.url.startsWith('/api/logs/range') && req.method === 'GET') {
            try {
                const q = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
                const max = Math.max(100, Math.min(parseInt(q.get('max'), 10) || 1500, 4000));
                const csvAll = historyCsvIndex.refresh();
                const dbExt = benchDb.nonCsvExtent();
                const firsts = [csvAll.length ? csvAll[0].t : NaN, dbExt ? Date.parse(dbExt.first) : NaN].filter(Number.isFinite);
                const lasts = [csvAll.length ? csvAll[csvAll.length - 1].t : NaN, dbExt ? Date.parse(dbExt.last) : NaN].filter(Number.isFinite);
                const extent = firsts.length ? { first: Math.min(...firsts), last: Math.max(...lasts) } : null;
                // Default window: needs the newest ~300 timestamps across both sources (CSV tail + DB index walk).
                const DEFAULT_MIN = 300;
                const newestTs = historyMerge.mergeNewestFirst(
                    csvAll.slice(-DEFAULT_MIN).reverse().map(p => ({ t: p.t })),
                    (benchDb.newestNonCsvRequestKeys(DEFAULT_MIN) || []).map(r => ({ t: Date.parse(r.completed_at) })), 0, DEFAULT_MIN)
                    .reverse().map(e => e.t);
                const defaultWin = historyMerge.defaultWindow(extent, newestTs, DEFAULT_MIN);
                // window=default: the chart's first open -- the server picks the window and returns its points in one round trip.
                const useDefault = q.get('window') === 'default' && defaultWin;
                // q.has(), not Number(q.get()): Number(null) is 0, which made a bare /api/logs/range ask for 1970.
                const qNum = (k) => (q.has(k) && q.get(k) !== '' ? Number(q.get(k)) : NaN);
                let from = useDefault ? defaultWin.from : qNum('from'), to = useDefault ? defaultWin.to : qNum('to');
                if (!Number.isFinite(from)) from = extent ? extent.first : 0;
                if (!Number.isFinite(to)) to = extent ? extent.last : 0;
                if (to < from) [from, to] = [to, from];
                const vf = qNum('view_from'), vt = qNum('view_to');
                const view = !useDefault && Number.isFinite(vf) && Number.isFinite(vt) ? { from: vf, to: vt } : null;
                // DB bounds at second granularity (completed_at has no ms -- see lib/db.js), exact filter after.
                const isoSec = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
                const dbRows = extent ? (benchDb.nonCsvPointsBetween(isoSec(Math.floor(from / 1000) * 1000), isoSec(Math.ceil(to / 1000) * 1000)) || []) : [];
                const dbPoints = [];
                for (const r of dbRows) {
                    const t = Date.parse(r.completed_at);
                    if (!(t >= from && t <= to)) continue;
                    dbPoints.push(historyMerge.chartPoint(t, r.model_path ? r.model_path.split('/').pop() : null,
                        r.prefill_tps, r.gen_tps, r.prompt_tokens, r.gen_tokens, { depthStart: r.depth_start, depthEnd: r.depth_end, dbId: r.id }));
                }
                const body = historyMerge.buildRangeResponse({
                    csvPoints: historyMerge.sliceRange(csvAll, from, to), dbPoints, from, to, max, extent, defaultWin, view,
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(body));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: String(err && err.message || err) }));
            }
        }

        // GET /api/logs/request?db=<requests.id> | ?run=<benchmarks.csv run_id> (2026-11-24): ONE request as a
        // /api/logs/recent row. The History chart -> table link (Kyle: "a link to scroll down to the corresponding entry
        // below") opens a point's details with it when its row is not loaded in Recent Requests (that table pages the
        // newest runs). A CSV request is read from its bench.sqlite copy (live / csv-import rows keep the CSV run_id).
        else if (req.url.startsWith('/api/logs/request?') && req.method === 'GET') {
            const q = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
            const id = /^\d+$/.test(q.get('db') || '') ? Number(q.get('db')) : null;
            const run = q.get('run') || '';
            let r = null;
            try { r = id != null ? ((benchDb.requestsByIds([id]) || [])[0] || null) : (run ? benchDb.requestByCsvRunId(run) : null); }
            catch { r = null; }
            if (!r) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no such request' })); }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ row: historyMerge.dbRowToRecentRow(r) }));
        }

        // --- RECENT COMPLETED REQUESTS (Monitor Mode backfill) ---
        // Structured (not raw CSV text) so the frontend doesn't need its own
        // CSV parser just to backfill the Monitor Mode chart/table on load --
        // the live stream after that comes from COMPLETION SSE events (see
        // logCompletedRequest's broadcastState call).
        else if (req.url.startsWith('/api/logs/recent') && req.method === 'GET') {
            try {
                const queryParams = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
                const limit = Math.max(1, Math.min(parseInt(queryParams.get('limit'), 10) || 50, 500));
                // offset counts back from the newest row -- offset=0 is the most
                // recent `limit` rows (unchanged default), offset=200 skips those
                // and returns the next `limit` older ones. Lets History page
                // backward through the full CSV instead of only ever seeing the
                // newest window of it.
                const offset = Math.max(0, parseInt(queryParams.get('offset'), 10) || 0);

                // A missing CSV is no longer fatal (2026-09-30, Kyle): the DB-only rows below can
                // still fill History on their own.
                const csv = await fs.readFile(CSV_FILE, 'utf-8').catch(() => '');
                const lines = csv.trim().split('\n').slice(1).filter(l => l.trim());

                // Merged CSV + bench.sqlite stream (2026-09-30, Kyle). Codebench-queue legs launch
                // their own servers, so their requests reach only the DB, never the CSV -- History
                // read the CSV alone and showed nothing past the last dashboard-launched request.
                // limit/offset now page newest-first over BOTH sources by completion time: take
                // the newest offset+limit of each (CSV is append-only, so its tail; the DB via the
                // completed_at index, light keys only), merge, slice, then fetch just this page's
                // full DB rows. Only the timestamp (col 0, never quoted) is read from the CSV keys,
                // so no 10k-line splitCsvLine per poll. `total` still counts every CSV data line
                // (including pre-v3 rows that are skipped below) so paging arithmetic is unchanged.
                const want = offset + limit;
                const csvKeys = [];
                for (let k = lines.length - 1; k >= 0 && csvKeys.length < want; k--) {
                    csvKeys.push({ t: Date.parse(lines[k].slice(0, lines[k].indexOf(','))), line: lines[k] });
                }
                const dbCount = benchDb.countNonCsvRequests() || 0;   // null (DB unavailable) -> CSV only, as before
                const dbKeys = dbCount ? (benchDb.newestNonCsvRequestKeys(want) || []).map(r => ({ t: Date.parse(r.completed_at), id: r.id })) : [];
                const page = historyMerge.mergeNewestFirst(csvKeys, dbKeys, offset, limit);
                const dbRowsById = new Map(benchDb.requestsByIds(page.filter(e => e.from === 'db').map(e => e.id)).map(r => [r.id, r]));
                const total = lines.length + dbCount;

                const rows = [];
                for (const entry of page) {
                    if (entry.from === 'db') {
                        const dbRow = dbRowsById.get(entry.id);
                        if (dbRow) rows.push(historyMerge.dbRowToRecentRow(dbRow));
                        continue;
                    }
                    const line = entry.line;
                    const cols = splitCsvLine(line);
                    if (cols.length < 32) continue; // only schema v3+ rows have model_name/transport at known offsets
                    rows.push({
                        timestamp: cols[0],
                        runId: cols[1],
                        model: cols[2],
                        transport: cols[7],
                        // parseNumOrNull (not `parseFloat() || null`) so a
                        // genuine 0 reading is reported as 0, not null.
                        promptTps: parseNumOrNull(cols[10]),
                        genTps: parseNumOrNull(cols[11]),
                        promptTokens: parseNumOrNull(cols[13]),
                        genTokens: parseNumOrNull(cols[28]),
                        wallTime: parseNumOrNull(cols[30]),
                        // Draft stats (cols 33+) only exist on rows logged since
                        // speculative-decoding capture was added; null elsewhere.
                        draftAcceptRate: cols.length > 33 ? parseNumOrNull(cols[33]) : null,
                        draftAccepted: cols.length > 34 ? parseNumOrNull(cols[34]) : null,
                        draftGenerated: cols.length > 35 ? parseNumOrNull(cols[35]) : null,
                        draftMeanLen: cols.length > 36 ? parseNumOrNull(cols[36]) : null,
                        aborted: cols.length > 37 ? cols[37] === '1' : false,
                        // Range columns (38+) exist only on rows logged since
                        // ranges were persisted; null on older rows.
                        prefillTpsMin: cols.length > 38 ? parseNumOrNull(cols[38]) : null,
                        prefillTpsMax: cols.length > 39 ? parseNumOrNull(cols[39]) : null,
                        genTpsMin: cols.length > 40 ? parseNumOrNull(cols[40]) : null,
                        genTpsMax: cols.length > 41 ? parseNumOrNull(cols[41]) : null,
                        // Full row detail for the expanded row view. Indices match
                        // CSV_HEADERS exactly -- this drifted out of sync with the
                        // header (every field from promptLatency on was reading
                        // 2-4 columns to the right of its real value, e.g. gpuTemp
                        // was actually reading Master VRAM) until this fix.
                        detail: {
                            modelPath: cols[3] || null,
                            ctx: parseNumOrNull(cols[4]),
                            ngl: parseNumOrNull(cols[5]),
                            rpc: cols[6] || null,
                            argString: cols[8] || null,
                            launchCommand: cols[9] || null,
                            promptLatency: parseNumOrNull(cols[12]),
                            reasonTokens: parseNumOrNull(cols[29]),
                            loadTime: parseNumOrNull(cols[31]),
                            // Hardware stats at completion (master)
                            gpuUtil: parseNumOrNull(cols[14]),
                            gpuPwr: parseNumOrNull(cols[15]),
                            gpuTemp: parseNumOrNull(cols[16]),
                            cpuUtil: parseNumOrNull(cols[17]),
                            cpuTemp: parseNumOrNull(cols[18]),
                            vram: parseNumOrNull(cols[19]),
                            ram: parseNumOrNull(cols[20]),
                            // Hardware stats at completion (worker) -- no
                            // "Worker CPU Util" column exists in the CSV, only GPU
                            // util/pwr/temp + CPU temp + VRAM/RAM.
                            wGpuUtil: cols.length > 21 ? parseNumOrNull(cols[21]) : null,
                            wGpuPwr: cols.length > 22 ? parseNumOrNull(cols[22]) : null,
                            wGpuTemp: cols.length > 23 ? parseNumOrNull(cols[23]) : null,
                            wCpuTemp: cols.length > 24 ? parseNumOrNull(cols[24]) : null,
                            wVram: cols.length > 25 ? parseNumOrNull(cols[25]) : null,
                            wRam: cols.length > 26 ? parseNumOrNull(cols[26]) : null,
                            netThroughput: cols.length > 27 ? parseNumOrNull(cols[27]) : null,
                            // Parsed launch config (structured JSON, if available)
                            config: cols.length > 32 && cols[32] ? (() => { try { return JSON.parse(cols[32]); } catch (e) { return null; } })() : null,
                            // Every launch device's reading at completion (col 42
                            // devices_json); null on rows logged before it existed.
                            deviceStats: cols.length > 42 && cols[42] ? (() => { try { return JSON.parse(cols[42]); } catch (e) { return null; } })() : null,
                        }
                    });
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ rows, total, hasMore: want < total }));
            } catch {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ rows: [], total: 0, hasMore: false }));
            }
        }

        // --- LOGS SUMMARY (Item 15b + Item #24 Schema v2) ---
        // Returns aggregate stats from the benchmarks CSV so the UI can
        // display "Best Gen Speed", "Avg Prefill", etc. without parsing
        // CSV on the client side.
        else if (req.url.startsWith('/api/logs/summary') && req.method === 'GET') {
            try {
                // Optional ?model=<basename>&transport=<Local|WiFi|TB4> filters --
                // "historical performance of THIS model + card(s) + connection
                // mode", not one global blended average across every run ever
                // logged (which is nearly meaningless once you've tried more than
                // one model/config).
                const queryString = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
                const queryParams = new URLSearchParams(queryString);
                const filterModel = queryParams.get('model') || '';
                const filterTransport = queryParams.get('transport') || '';

                const csv = await fs.readFile(CSV_FILE, 'utf-8');
                const lines = csv.trim().split('\n').slice(1); // skip header
                if (lines.length === 0) {
                    // header-only (or empty) -- a CSV with exactly ONE data row
                    // is valid and must be aggregated, not discarded.
                    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ count: 0 }));
                }
                // Schema v3 columns (0-indexed, 32 cols with launch_command):
                //  10=promptTps, 11=genTps, 12=promptLatency, 13=promptTokens,
                //  30=wallTime, 31=loadTime
                // Schema v2 (31 cols, no launch_command): 9=promptTps, 10=genTps, 11=promptLatency, 29=wallTime, 30=loadTime
                // Old schema (30 cols): 8=promptTps, 9=genTps, 10=promptLatency, 28=wallTime, 29=loadTime
                let n = 0, sumPromptTps = 0, sumGenTps = 0, sumPromptLat = 0, sumWallTime = 0, sumLoadTime = 0;
                let bestPromptTps = 0, bestGenTps = 0, bestPromptLat = Infinity, bestWallTime = Infinity, bestLoadTime = Infinity;
                // Rows are chronological (append-only CSV), so the last matching row
                // processed is the most recent run -- track its own actual values
                // (timestamp + its own prompt/gen tps + load time), not an average.
                // "Runs: N" still reports how many historical rows matched, but the
                // headline numbers are "what happened last time", not a blend.
                let lastModel = null, lastTimestamp = null, lastPromptTps = null, lastGenTps = null, lastLoadTime = null, lastConfig = null;
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const cols = splitCsvLine(line);
                    // Need at least 25 cols to have the core metrics; auto-detect schema
                    if (cols.length < 25) continue;

                    // model_name (col 2) / Transport (col 7) only exist from schema v3
                    // onward (32+ cols) -- older rows have neither, so filters simply
                    // never match them (correctly excluded: we can't know what config
                    // produced them).
                    if (cols.length >= 32) {
                        const rowModel = cols[2];
                        const rowTransport = cols[7];
                        if (filterModel && rowModel !== filterModel) continue;
                        if (filterTransport && rowTransport !== filterTransport) continue;
                        lastModel = rowModel;
                        lastTimestamp = cols[0];
                        // config_json (col 32) only exists from schema v4 onward
                        // (33 cols). Reset per row: a newer row without
                        // config_json must not inherit the previous row's config.
                        lastConfig = null;
                        if (cols.length >= 33 && cols[32]) {
                            try { lastConfig = JSON.parse(cols[32]); } catch { /* older/malformed row -- skip */ }
                        }
                    } else if (filterModel || filterTransport) {
                        continue; // can't match a filter against a schema that has no model/transport columns
                    }

                    let pTps, gTps, pLat, wTime, lTime;
                    if (cols.length >= 32) {
                        // v3: 32 cols with launch_command
                        pTps = parseFloat(cols[10]);
                        gTps = parseFloat(cols[11]);
                        pLat = parseFloat(cols[12]);
                        wTime = parseFloat(cols[30]);
                        lTime = parseFloat(cols[31]);
                    } else if (cols.length >= 31) {
                        // v2: 31 cols without launch_command
                        pTps = parseFloat(cols[9]);
                        gTps = parseFloat(cols[10]);
                        pLat = parseFloat(cols[11]);
                        wTime = parseFloat(cols[29]);
                        lTime = parseFloat(cols[30]);
                    } else {
                        // old: 30 cols
                        pTps = parseFloat(cols[8]);
                        gTps = parseFloat(cols[9]);
                        pLat = parseFloat(cols[10]);
                        wTime = parseFloat(cols[28]);
                        lTime = parseFloat(cols[29]);
                    }
                    // "last*" tracks the most recent row's OWN values -- set
                    // unconditionally so a row missing a field reports null
                    // instead of silently falling back to an older row's number.
                    lastPromptTps = Number.isFinite(pTps) ? pTps : null;
                    lastGenTps = Number.isFinite(gTps) ? gTps : null;
                    lastLoadTime = Number.isFinite(lTime) ? lTime : null;
                    if (Number.isFinite(pTps))  { sumPromptTps += pTps;  if (pTps > bestPromptTps)  bestPromptTps = pTps; }
                    if (Number.isFinite(gTps))  { sumGenTps += gTps;   if (gTps > bestGenTps)     bestGenTps = gTps; }
                    if (Number.isFinite(pLat))  { sumPromptLat += pLat; if (pLat < bestPromptLat)   bestPromptLat = pLat; }
                    if (Number.isFinite(wTime)) { sumWallTime += wTime; if (wTime < bestWallTime)   bestWallTime = wTime; }
                    if (Number.isFinite(lTime)) { sumLoadTime += lTime; if (lTime < bestLoadTime)   bestLoadTime = lTime; }
                    n++;
                }
                // Round to 1 decimal -- raw division produces long floats like
                // 22.101066666666674 which is noise, not information, at this precision.
                const avg = (v, c) => c > 0 ? Math.round((v / c) * 10) / 10 : 0;
                const round1 = (v) => Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (n === 0) {
                    // Item 15 Step 3: no matching history for this exact
                    // model/transport combo -- say so rather than showing a
                    // misleading zero.
                    return res.end(JSON.stringify({ count: 0, filtered: !!(filterModel || filterTransport) }));
                }
                return res.end(JSON.stringify({
                    count: n,
                    lastModel,
                    lastConfig,
                    lastTimestamp,
                    lastPromptTps: round1(lastPromptTps),
                    lastGenTps: round1(lastGenTps),
                    lastLoadTime: round1(lastLoadTime),
                    filtered: !!(filterModel || filterTransport),
                    avgPromptTps: avg(sumPromptTps, n),
                    avgGenTps: avg(sumGenTps, n),
                    avgPromptLatency: avg(sumPromptLat, n),
                    avgWallTime: avg(sumWallTime, n),
                    avgLoadTime: avg(sumLoadTime, n),
                    bestPromptTps: round1(bestPromptTps),
                    bestGenTps: round1(bestGenTps),
                    bestPromptLatency: isFinite(bestPromptLat) ? round1(bestPromptLat) : 0,
                    bestWallTime: isFinite(bestWallTime) ? round1(bestWallTime) : 0,
                    bestLoadTime: isFinite(bestLoadTime) ? round1(bestLoadTime) : 0,
                }));
            } catch {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ count: 0 }));
            }
        }

        // --- LIST CONFIGURED BUILDS (local-multi-gpu mode's "Build" selector) ---
        else if (req.url === '/api/builds' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ builds: getLlamaServerBuilds() }));
        }

        else if (req.url === '/api/worker/config' && req.method === 'GET') {
            // Top-level fields describe the first valid worker, for clients
            // that only know one (the web worker field, the CLI); `workers`
            // lists them all.
            const workers = listRpcWorkers();
            const first = workers.find((w) => !w.error) || {};
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
                ssh: first.ssh || '', port: first.port, devices: first.devices, cache: first.cache, link: first.link, workers,
            }));
        }

        // --- REMOTE ACCESS TUNNEL (Cloudflare quick tunnel + password gate) ---
        // GET: status (url only while running). POST: {action:'start', password}
        // arms the gate and starts cloudflared, or {action:'stop'} tears it
        // down and drops the gate. Both clients (web sidebar, remote CLI) use
        // these; the CLI's `tunnel stop` subcommand is how you unlock a
        // dashboard you can no longer reach locally.
        else if (req.url === '/api/tunnel' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
                active: tunnelProcess !== null && !tunnelStarting,
                starting: tunnelStarting,
                url: tunnelUrl || null,
            }));
        }
        else if (req.url === '/api/tunnel' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch { body = {}; }
            if (body.action === 'stop') {
                const was = tunnelGateActive();
                stopTunnel();
                broadcastState('', was ? 'tunnel stopped' : '');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ active: false }));
            }
            if (body.action !== 'start') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: "action must be 'start' or 'stop'" }));
            }
            try {
                const url = await startTunnel(body.password);
                broadcastState('', `tunnel up: ${url}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ active: true, url }));
            } catch (err) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: err.message }));
            }
        }

        // --- CHAT PROXY (streaming pass-through to the model server) ---
        // Remote clients (CLI behind the tunnel, browser on the tunnel URL)
        // reach the model through the SAME tunnel as the dashboard: the body
        // (messages/tools/chat_template_kwargs/images) passes through verbatim
        // and the SSE stream is piped straight back. The server's client-
        // agnostic capture still records every request to CSV + COMPLETION
        // from llama-server's own stdout, so chat stats work for any client.
        else if (req.url === '/api/chat' && req.method === 'POST') {
            if (serverState !== 'ready') {
                res.writeHead(409, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'no model running' }));
            }
            lastChatAt = Date.now();   // the Chat engine's last use (ctx.launchState: the take-over's idle give-back)
            const port = portFromLaunchCommand() || 8080;
            const body = await parseBody(req, MAX_CHAT_BODY_SIZE);
            const upstream = http.request({
                host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            }, (up) => {
                const headers = { 'Content-Type': up.headers['content-type'] || 'application/json' };
                if (up.headers['content-type'] && /event-stream/.test(up.headers['content-type'])) {
                    headers['Cache-Control'] = 'no-cache';
                    headers['Connection'] = 'keep-alive';
                }
                res.writeHead(up.statusCode || 502, headers);
                up.on('end', () => { lastChatAt = Date.now(); });
                up.pipe(res);
            });
            upstream.on('error', (err) => {
                if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'model server unreachable: ' + err.message }));
            });
            req.on('close', () => { try { upstream.destroy(); } catch { /* already gone */ } });
            upstream.end(body);
            return;
        }

        // --- SLOTS PROXY (prefill-progress poll; remote-safe twin of :8080/slots) ---
        else if (req.url === '/api/slots' && req.method === 'GET') {
            const port = portFromLaunchCommand() || 8080;
            const req2 = http.request({ host: '127.0.0.1', port, path: '/slots', method: 'GET' }, (up) => {
                res.writeHead(up.statusCode || 502, { 'Content-Type': up.headers['content-type'] || 'application/json' });
                up.pipe(res);
            });
            req2.on('error', () => {
                if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify([]));
            });
            req2.end();
            return;
        }

        // --- KEYLESS WEB SEARCH (harness backing for the web_search tool) ---
        // DuckDuckGo's HTML endpoint: no API key, no account. Both clients
        // (CLI chat, web Interactive tab) call this when the model emits a
        // web_search tool call, so the search implementation lives in one
        // place. Results are title/url/snippet triples the model can cite.
        else if (req.url === '/api/web-search' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch { body = {}; }
            const query = String(body.query || '').trim();
            const num = Math.max(1, Math.min(8, parseInt(body.num || 5, 10) || 5));
            if (!query) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'query is required' }));
            }
            try {
                const upstream = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0' },
                    signal: AbortSignal.timeout(15000),
                });
                if (!upstream.ok) throw new Error(`search endpoint HTTP ${upstream.status}`);
                const html = await upstream.text();
                const clean = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
                // Title and snippet are pulled as two separate flat passes and
                // zipped by index, rather than one regex spanning both --
                // DDG puts other markup between a result's title and its
                // snippet anchor, and a single pattern with a lazy `[\s\S]*?`
                // gap followed by an OPTIONAL snippet group never backtracks
                // to find it: the engine satisfies the (?:...)? by matching
                // it empty at the first position it tries (right after the
                // title), so the snippet capture was silently empty on every
                // result. Title and snippet anchors appear once per result in
                // the same order, so a straight zip lines them up correctly.
                const titleRe = /<a rel="nofollow" class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
                const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
                const titles = [...html.matchAll(titleRe)];
                const snippets = [...html.matchAll(snippetRe)].map((s) => clean(s[1]));
                const results = [];
                for (const t of titles) {
                    if (results.length >= num) break;
                    let url = t[1];
                    const uddg = url.match(/[?&]uddg=([^&]+)/);
                    if (uddg) url = decodeURIComponent(uddg[1]);
                    results.push({ title: clean(t[2]), url, snippet: snippets[results.length] || '' });
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ query, count: results.length, results }));
            } catch (err) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'web search failed: ' + err.message }));
            }
        }

        // --- WEB FETCH (harness backing for the web_fetch tool) ---
        // Reads one page for the model and returns its readable text as
        // markdown (lib/webfetch.js: public addresses only, redirects
        // re-checked, download/time/text capped). Both chat clients call this.
        else if (req.url === '/api/web-fetch' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch { body = {}; }
            const url = String(body.url || '').trim();
            if (!url) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'url is required' }));
            }
            const maxChars = Math.max(1000, Math.min(50000, parseInt(body.maxChars, 10) || webFetch.DEFAULT_MAX_CHARS));
            try {
                const page = await webFetch.fetchPage(url, { maxChars });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ url, ...page }));
            } catch (err) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'web fetch failed: ' + err.message }));
            }
        }

        // llama-bench (/api/bench/*: start, note, clear, restore, dequeue, stop, status) is the bench plugin's
        // (plugins/bench/routes/llamabench.js).
        // GET /api/telemetry/range?from=<ms>&to=<ms>&max=<n>&field=<temp|pwr|util|vram|cpu|cpuTemp|net|tps>
        // (tps = two series: generation, id 'tps', and prefill readings, id 'prefill'):
        // recorded telemetry since this process started, for the full-screen telemetry charts' pannable window
        // (lib/telemetryhistory.js; bucket means past `max`). No from/to = the last 30 min.
        else if (req.url.startsWith('/api/telemetry/range') && req.method === 'GET') {
            const q = new URL(req.url, 'http://x').searchParams;
            const n = (k) => (q.has(k) && q.get(k) !== '' && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : undefined);
            const out = telemetryHistory.range({ from: n('from'), to: n('to'), max: Math.min(5000, Math.max(50, n('max') || 1500)), field: q.get('field') || null });
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify(out));
        }
        // The request tally (lib/reqtally.js, 2026-10-22): read-only, behind the gate like every route below it.
        else if (req.url === '/api/debug/requests' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify(reqTally.snapshot()));
        }
        else if (req.url === '/api/telemetry/latest' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(lastServerTelemetry || { t: 0, stats: null }));
        }
        else if (req.url === '/api/telemetry/rate' && req.method === 'POST') {
            let rateBody;
            try { rateBody = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            telemetryPollMs = Math.max(250, Math.min(5000, parseInt(rateBody.ms) || 1000));
            startTelemetryLoop();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: true, ms: telemetryPollMs }));
        }

        // --- SHARED LAUNCH PROFILES (see initProfilesStore) ---
        else if (req.url === '/api/profiles' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            // `availability` and `topology` are computed per request for THIS machine and are never saved.
            const doc = await loadProfilesDoc();
            // Path fields are served as THIS machine's paths (lib/paths.js expandProfile), so every client keeps
            // comparing them with /api/models and the Strata list as it always did; a profile stored with absolute
            // paths is served byte for byte as stored.
            const served = { ...doc, profiles: Object.fromEntries(Object.entries(doc.profiles).map(([n, p]) => [n, p && p.config ? { ...p, config: pathsModel.expandProfile(p.config, pathCtx) } : p])) };
            return res.end(JSON.stringify({ ...served, availability: profileAvailability(served), topology: currentTopology() }));
        }
        // The Simple launcher's menu (2026-12-02, lib/simplelaunch.js): the tested / recently used profiles grouped by model,
        // every saved profile, the 8 GB kit's agent setup (labels only), the configured default mode. It starts nothing: a
        // Simple launch is a saved profile started through /api/start, as in Advanced.
        // The engine the dashboard brought back (or could not) after a restart (2026-12-07): for the chat's line and its
        // one-click relaunch. Model name and cards only -- no command line leaves here.
        else if (req.url === '/api/launch/resume' && req.method === 'GET') {
            const st = ownEngine.status();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ state: st.state, error: st.error, model: st.model, cards: st.cards, at: st.at,
                canRelaunch: st.state === 'failed' && !!(st.rec || ownEngine.read()) && !llamaProcess && !attachedEngine }));
        }
        else if (req.url === '/api/launch/resume' && req.method === 'POST') {
            const st = ownEngine.status();
            const rec = st.rec || ownEngine.read();
            if (!rec) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'nothing to relaunch' })); }
            if (llamaProcess || attachedEngine || launchPending) { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'a model is already running' })); }
            const r = await relaunchOwnEngine(rec, { manual: true });
            res.writeHead(r.ok ? 200 : 409, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(r));
        }
        // Can this build load this model (2026-12-07, lib/buildcompat.js), for the launch form when its model or build
        // changes: the verdict, the model's own build when this one cannot (or is not known to), its saved profile, its MTP
        // heads, and whether the form's draft head is another model's. ?model=<path>&build=<id>&cards=<n>&draft=<path>
        else if (req.url.startsWith('/api/launch/compat') && req.method === 'GET') {
            const q = new URL(req.url, 'http://x').searchParams;
            const modelPath = expandPath(q.get('model') || '');
            const profiles = profilesSync();
            let out;
            try {
                out = buildCompat.check({ modelPath, build: q.get('build') || null, cards: Number(q.get('cards')) || null, builds: dashboardConfig.llamaServerBuilds || [],
                    profiles, history: buildCompat.readHistory(MODEL_BUILDS_FILE), readHeader: (f) => require('./lib/gguf').readFile(f) });
                out.foreignDraft = buildCompat.foreignDraft(profiles, modelPath, q.get('draft') || null);
            } catch (err) { out = { verdict: 'unknown', reason: null, error: err.message }; }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(out));
        }
        else if (req.url === '/api/launch/simple' && req.method === 'GET') {
            const doc = await loadProfilesDoc();
            const served = { ...doc, profiles: Object.fromEntries(Object.entries(doc.profiles).map(([n, p]) => [n, p && p.config ? { ...p, config: pathsModel.expandProfile(p.config, pathCtx) } : p])) };
            // "tested" in the lab: scored runs on each profile's catalog row (a plugin answers: the bench plugin), from the
            // command a start of it would run (a llama-server or kit profile resolved here -- nothing runs; another its saved command)
            const scoredRuns = {};
            if (plugins.has('launch.testedProfiles')) {
                try {
                    const list = Object.entries(served.profiles).filter(([, p]) => p && p.config).map(([name, p]) => {
                        let command = null;
                        try {
                            const c = p.config;
                            if (!c.engine || c.engine === 'llama' || c.engine === 'kit') { const r = resolveLaunchCommand(c); command = formatCommand(r.command, r.args); }
                            else if (c.rawCommand) command = String(c.rawCommand);
                        } catch { command = null; }
                        return { name, command, config: p.config };
                    });
                    for (const a of plugins.call('launch.testedProfiles', list) || []) if (a && a.name) scoredRuns[a.name] = Number(a.runs) || 0;
                } catch (e) { console.warn(`[simple launch] tested profiles: ${e.message}`); }
            }
            const answer = simpleLaunch.answer({ profiles: served.profiles, availability: profileAvailability(served), fileConfig: dashboardFile || {},
                configured: ocConfig.agentPaths(os.homedir(), (dashboardFile && dashboardFile.opencode) || {}), thinkingOf: simpleThinkingOf, scoredRuns });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(answer));
        }
        else if (req.url === '/api/topology' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(currentTopology()));
        }
        else if (req.url === '/api/profiles' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            const name = String(body.name || '').trim();
            if (!name || name.length > 80) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Profile name must be 1-80 characters' })); }
            const doc = await loadProfilesDoc();
            const existing = doc.profiles[name];
            // a client saves what it loaded: a path field that is just the expansion of the stored one keeps the
            // stored (portable) spelling; a profile stored with absolute paths is never rewritten into another form
            const config = pathsModel.keepPortable(existing && existing.config, normalizeProfileConfig(body.config ?? body.profile), pathCtx);
            const lastLoadedAt = toFiniteNumber(body.lastLoadedAt) ?? toFiniteNumber(body.profile && body.profile.lastLoadedAt);
            if (Object.keys(config).length === 0) {
                // Load-mark only ({name, lastLoadedAt}): touch the usage
                // timestamp without resaving the config -- and without
                // re-validating a model path that may since have moved.
                if (!existing) { res.writeHead(404); return res.end(JSON.stringify({ error: `Profile "${name}" not found` })); }
                doc.profiles[name] = {
                    ...existing,
                    lastLoadedAt: lastLoadedAt ?? existing.lastLoadedAt ?? null,
                };
            } else {
                // The model path is only meaningful on the machine that runs
                // llama-server -- validate it here, where the file actually
                // lives (a remote CLI client cannot check it locally).
                if (config.modelPath) {
                    const real = pathsModel.expandModel(config.modelPath, pathCtx);
                    try { await fs.access(real); }
                    catch { res.writeHead(400); return res.end(JSON.stringify({ error: `Model path not found: ${real}${real !== config.modelPath ? ` (written ${config.modelPath})` : ''}` })); }
                }
                doc.profiles[name] = {
                    config,
                    savedAt: Date.now(),
                    lastLoadedAt: lastLoadedAt ?? existing?.lastLoadedAt ?? null,
                };
            }
            await saveProfilesDoc(doc);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: true, name }));
        }
        else if (req.url === '/api/opencode/anchor' && req.method === 'GET') {
            // state of the opencode-compaction-anchor switch (lib/anchor.js; the Launch
            // page's checkbox and the benchmark sandbox both treat it as the single source)
            const anchor = require('./lib/anchor');
            let st; try { st = anchor.state(); } catch (e) { st = { installed: false, problem: String(e && e.message || e) }; }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(st));
        }
        else if (req.url === '/api/opencode/anchor' && req.method === 'POST') {
            const anchor = require('./lib/anchor');
            let body; try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            try {
                const st = anchor.apply(!!body.enabled);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(st));
            } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: String(e && e.message || e) })); }
        }
        else if (req.url.startsWith('/api/profiles/') && req.method === 'DELETE') {
            const name = decodeURIComponent(req.url.slice('/api/profiles/'.length).split('?')[0]);
            const doc = await loadProfilesDoc();
            if (!name || !doc.profiles[name]) { res.writeHead(404); return res.end(JSON.stringify({ error: `Profile "${name}" not found` })); }
            delete doc.profiles[name];
            await saveProfilesDoc(doc);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: true, name }));
        }

        // --- HEADLESS LAUNCH SWEEP ---
        // The same runner the browser's Launch Sweep tab drives, but started
        // and polled over http so a sweep can be queued from a headless box or
        // over ssh and survives having no browser tab open at all. See
        // lib/sweep.js. Only one sweep at a time, and it refuses to start on
        // top of a running model so it can't fight an interactive session.
        // Sweeps and the external suites (/api/sweep/*, /api/suite/*) are the bench plugin's (plugins/bench/routes/sweeps.js).

        // codebench (/api/codebench/*) is the bench plugin's (plugins/bench/routes/codebench.js).
        // The queue (/api/queue*) and the Auto queue (/api/autoqueue/*) are the bench plugin's (plugins/bench/routes/queue.js).
        // ui/<module>/<file>.js|css -- ES modules under ui/ (the static handler above only serves root-level and vendor/ files)
        else if (req.method === 'GET' && /^\/ui\/[\w-]+\/[\w.-]+\.(js|css)$/.test(req.url.split('?')[0])) {
            const uiPath = req.url.split('?')[0]; const uiFile = path.join(__dirname, uiPath);
            if (!uiFile.startsWith(path.join(__dirname, 'ui') + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
            try { const content = await fs.readFile(uiFile); return sendCompressed(req, res, content, { 'Content-Type': uiPath.endsWith('.css') ? 'text/css' : 'application/javascript', 'Cache-Control': 'no-store' }); }
            catch { res.writeHead(404); return res.end('Not found'); }
        }

        // --- FLAG REFERENCE (searchable popover) ---
        else if (req.url.startsWith('/api/flags') && req.method === 'GET') {
            const queryParams = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
            const buildId = queryParams.get('build') || '';
            if (cachedFlagReferenceByBuild.has(buildId)) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ flags: cachedFlagReferenceByBuild.get(buildId) }));
            }
            // `--help` is a probe as well (llama.cpp loads every backend before printing usage): the same rule as the
            // device list -- not while something is on a local card, unless asked with ?refresh=1.
            // refresh skips the soft rule only: never while the queue has work on the cards (lib/gpusafety.js)
            const flagsBusy = queueHardBusy() || (/^(1|true|yes)$/i.test(queryParams.get('refresh') || '') ? null : localCardsBusy());
            if (flagsBusy) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ flags: [], error: `not read while the cards are busy (${flagsBusy})`, deferred: true }));
            }
            try {
                const { stdout } = await execFileAsync(getLlamaServerBinary(buildId), ['--help'], { timeout: 8000, maxBuffer: 1024 * 1024 });
                const flags = parseHelpFlags(stdout);
                cachedFlagReferenceByBuild.set(buildId, flags);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ flags }));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ flags: [], error: err.message }));
            }
        }

        // --- LIST VULKAN/CUDA DEVICES (local-multi-gpu mode) ---
        else if (req.url.startsWith('/api/devices') && req.method === 'GET') {
            const queryParams = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
            let binary;
            try {
                const wantBuild = queryParams.get('build') || '';
                // With no explicit build, prefer the binary that is ACTUALLY RUNNING. The fallback
                // below is builds[0], which is a CUDA+Vulkan tree with no ROCm -- so a server
                // launched on ROCm0 had its device id resolve to nothing and telemetry rendered a
                // perfectly healthy 7900 XTX as "Offline". Reported twice by Kyle (2026-09-20/21).
                const runningBin = (currentLaunchCommand || '').trim().split(/\s+/)[0];
                if (!wantBuild && runningBin && runningBin.includes('llama-server')) {
                    binary = runningBin;
                } else {
                    binary = getLlamaServerBinary(wantBuild);
                }
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ devices: [], error: err.message }));
            }
            // A probe runs only on `?refresh=1` or while nothing is on a local card (lib/deviceprobe.js; the boot
            // probe is initServer's). Otherwise, and whenever the probe fails or times out, the answer is the last
            // good listing with its age (`cached`, `cachedAt`, `ageMs`, `note`) -- a failed probe never empties the
            // device table again. A build with no listing of its own is shown the fullest listing another build
            // has (`borrowed`, `from`): the same cards, but possibly ids this build lacks, and it says so.
            // `devices` is the raw llama.cpp listing; `cards` groups it per physical GPU (one NVIDIA card is both
            // CUDA0 and Vulkan0); `workers` are the configured RPC workers.
            try {
                const refresh = /^(1|true|yes)$/i.test(queryParams.get('refresh') || '');
                const r = await deviceCache.request(binary, { refresh });
                const fromBuild = r.borrowed ? (getLlamaServerBuilds().find((b) => b.path === r.from) || {}).id || null : null;
                const topology = r.borrowed
                    ? topologyModel.build({ detected: r.devices, hostRamMib: os.totalmem() / 1048576, workers: listRpcWorkers().filter((w) => !w.error) })
                    : currentTopology(binary);
                const body = { devices: r.devices, cards: devicesModel.physicalCards(r.devices), workers: listRpcWorkers(), topology,
                    cached: r.cached, cachedAt: r.cachedAt, ageMs: r.ageMs, probed: r.probed, borrowed: r.borrowed, from: fromBuild,
                    note: r.note && fromBuild ? r.note.replace('as another build lists them', `as build "${fromBuild}" lists them`) : r.note };
                // `error` only when there is something wrong to say: with a listing to show it rides beside it
                if (r.error) body.error = r.error;
                // a "probe now" turned down because the queue has work on the cards (lib/gpusafety.js); `note` says why
                if (r.refused) body.refused = true;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(body));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ devices: [], error: err.message || 'failed' }));
            }
        }

        // --- PREVIEW LAUNCH COMMAND (raw-command-as-source-of-truth UI) ---
        // Same structured-config -> command resolution /api/start uses, minus
        // actually spawning anything. The frontend calls this on every GUI field
        // change to keep the editable raw-command textarea in sync; whatever text
        // sits in that box at Boot time is what actually gets tokenized and run
        // (see the rawCommand branch in /api/start below) -- this endpoint only
        // generates the *starting point* for editing, it is not itself the source
        // of truth once the user starts typing in the box.
        else if (req.url === '/api/preview-command' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            // `images` (2026-11-13, lib/images.js): whether this launch can read pictures, with what, and why not. Additive.
            let cfg = null, images = null, projection = null;
            try { cfg = pathsModel.expandProfile(body, pathCtx); images = launchImages(cfg); } catch { images = null; }
            // `projection` (2026-11-21, lib/projection.js): whether this launch can take the projection, and why not. Additive.
            try { projection = launchProjection(cfg || pathsModel.expandProfile(body, pathCtx)); } catch { projection = null; }
            try {
                const { command, args, plan } = resolveLaunchCommand(cfg || pathsModel.expandProfile(body, pathCtx));
                // `images.onCard` (2026-11-13, lib/projfit.js): whether the projector fits on the card for THIS command. Additive.
                images = withOnCard(images, command, args);
                if (images) images.defaultOn = imagesDefaultOn();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                // placement / splitMode / status (2026-10-12): the launch in words for this machine ("2x RX 7900 XTX, 1:1"),
                // how it is split, and whether its devices were re-pointed (lib/topology.js). Additive.
                const topology = currentTopology(/(^|\/)llama-server$/.test(String(command || '')) ? command : null);
                return res.end(JSON.stringify({ command: formatCommand(command, args), devices: plan.devices, warnings: plan.warnings, busy: launchBusy(command, args, plan.devices),
                    placement: topologyModel.placementLabel(plan.devices, topology), splitMode: plan.splitMode || null, status: plan.status || 'ready', signature: topology.signature, images, projection }));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ command: '', error: err.message, images, projection }));
            }
        }

        // --- STRATA ENGINE (Qwen3.8-Flash-Next) ---
        // The Strata engine takes everything from its JSON config file (no CLI overrides), so
        // the GUI works in two steps: list the base configs, then merge the GUI's overrides
        // into a copy (lib/strata.js) and get back the queue-serve.sh command for it. No
        // overrides -> the base file itself is launched, nothing rewritten.
        else if (req.url === '/api/strata/configs' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            // Every configured install (dashboard.config.json `strataInstalls`, STRATA_DIR first): each config carries
            // its `install` and `version`. `dir` / `serveScript` are the first install's, as before (null without one);
            // `installs` is always an array -- [] on a machine without Strata.
            // `thpOff`: the install's launcher runs the server with transparent huge pages off (0.1.44.1's nothp wrapper);
            // each config's `settings` = what the file sets for every override field (lib/strata.js describe); `kvTypes` =
            // what --kv takes; `overrideKeys` = the override fields this server merges (2026-10-17: + pipeline windows,
            // resident budget, gpu, layer split, stage trim, kernel copy).
            const installs = strataModel.installs().map((i) => ({ dir: i.dir, version: i.version, label: i.label, serveScript: i.serveScript, thpOff: i.thpOff, configs: strataModel.listConfigs(i.dir).length }));
            // Project Maya (2026-11-21, lib/maya.js): its installs (dashboard.config.json `mayaInstalls`) after Strata's, with
            // `kind: 'maya'`; each of its configs carries `kind`, `model`, `ablation`, `ram` (what must be free to launch it),
            // `problems` (a launcher that cannot run) and `overrideKeys` (the only fields it takes: `mayaOverrideKeys`)
            const mayaInstalls = mayaModel.installs().map((i) => ({ kind: 'maya', dir: i.dir, version: i.version, label: i.label, serveScript: i.serveScript, thpOff: i.thpOff,
                launcherProblem: i.launcherProblem || null, ramMarginGib: i.ramMarginGib, configs: mayaModel.listConfigs(i.dir).length }));
            return res.end(JSON.stringify({ dir: strataModel.STRATA_DIR, serveScript: strataModel.SERVE_SCRIPT, configs: [...strataModel.listConfigs(), ...mayaModel.listConfigs()],
                installs: [...installs, ...mayaInstalls], kvTypes: strataModel.KV_TYPES, overrideKeys: strataModel.OVERRIDE_KEYS, mayaOverrideKeys: mayaModel.OVERRIDE_KEYS }));
        }

        else if (req.url === '/api/strata/preview' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            // `images: true` = the launcher's Images switch (lib/images.js); `images` in the answer says whether this config
            // can read pictures here, with what, and why not (2026-11-13). Both additive.
            let images = null, projection = null;
            try { images = launchImages({ engine: 'strata', strataBase: body && body.base }); } catch { images = null; }
            // `projection` (2026-11-21): whether this config can take the projection here; it is asked for with the
            // override `projection: true` (saved with a profile, unlike images). Additive.
            projection = launchProjection({ engine: 'strata', strataBase: body && body.base, projection: body && body.overrides && body.overrides.projection });
            // `maya` (2026-11-21): for a Maya base, what the launch gate will judge -- the free memory it needs and what is free
            // now (lib/maya.js ramNeed; null when the config pins no fixed tier) -- and a launcher that cannot run. Additive.
            let maya = null;
            try {
                const ml = body && body.base ? mayaLaunchOf([body.base]) : null;
                if (ml) {
                    const need = mayaModel.ramNeed(ml.cfg, ml.install), free = memAvailableMib();
                    maya = { kind: 'maya', model: mayaModel.modelOf(ml.cfg), launcherProblem: ml.install.launcherProblem || null,
                        ram: need ? { ...need, availableMib: free, enough: free == null ? null : free >= need.needMib } : null };
                }
            } catch { maya = null; }
            try {
                const baseWhy = strataBaseOk(body && body.base);
                if (baseWhy) throw new Error(baseWhy);
                const r = strataModel.resolveLaunch(body && body.base, (body && body.overrides) || {}, { images: !!body && body.images === true });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (images) images.defaultOn = imagesDefaultOn();
                return res.end(JSON.stringify(Object.assign({ command: r.command, configPath: r.path, base: body.base, changed: r.path !== body.base, maxContext: r.maxContext, images, projection }, maya ? { maya } : {})));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(Object.assign({ command: '', error: err.message, images, projection }, maya ? { maya } : {})));
            }
        }

        // --- START SERVER ---
        else if (req.url === '/api/start' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }

            // dryRun (2026-12-07): everything a start decides -- the command, its build, the card it picks, the refusals --
            // answered without starting anything, also while an engine runs (whose cards then count as busy: the chat row's
            // handover, lib/takeover.js createChatHold)
            const dryRun = body && body.dryRun === true;
            if (!dryRun && (llamaProcess || launchPending || attachedEngine)) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Running' })); }

            // paths written ~/... or ${ROOT}/... (a profile from another machine, a hand-written config) are this
            // machine's paths from here on; an absolute path is untouched (lib/paths.js)
            let config = pathsModel.expandProfile(body, pathCtx);
            config = withImagesDefault(config, body);
            let command, args, plan;
            // The launch's own engine variables (2026-11-27; lib/launchenv.js launchExtra): GGML_* / LLAMA_ARG_* only. A
            // card-picking one is refused: the busy-card guard below reads the cards from the command's -dev.
            const extraEnv = launchEnvModel.launchExtra(config.env);
            const cardVar = extraEnv.dropped.find((k) => /VISIBLE_DEVICES|GPU_DEVICE_ORDINAL/.test(k));
            if (cardVar) { res.writeHead(400); return res.end(JSON.stringify({ error: `${cardVar} is not accepted: name the card with -dev in the command` })); }
            if (extraEnv.dropped.length) console.warn(`[start] env ignored: ${extraEnv.dropped.join(', ')}`);
            const launchExtraEnv = extraEnv.env;
            // A kit-engine launch (lmdash-serve) names its own port: never 8080 (local-gpu's record-proxy),
            // preferring 8097 then 8180-8199; and its model's name for the status line.
            if (config.engine === 'kit' && !(config.rawCommand && config.rawCommand.trim())) {
                const rp = await ownPortModel.resolveServerPort({ engine: 'kit', config, isFree: tcpPortFree });
                if (!rp.ok) { res.writeHead(409); return res.end(JSON.stringify({ error: rp.error })); }
                config = { ...rp.config, model: path.basename(String(config.modelPath || '')) };
            }

            // The raw command box is the actual source of truth for what runs --
            // structured `config` fields are used for display/CSV/Item-22-restore
            // purposes and to seed the box's initial content (via /api/preview-command
            // above), but everything actually executed comes from tokenizing
            // whatever text the user left in that box. Only fall back to
            // reconstructing from structured fields if it's empty (e.g. a client
            // that hasn't loaded the new UI, or the box genuinely wasn't touched).
            // A failure here (bad build config, missing model/ctx/ngl, empty
            // box) must return a clean 400 -- NOT an unhandled rejection that
            // leaves the dashboard stuck in 'starting' with stale launch state.
            try {
                if (config.rawCommand && config.rawCommand.trim().length > 0) {
                    const tokens = tokenizeCommand(config.rawCommand.trim());
                    command = tokens[0];
                    args = tokens.slice(1);
                    if (!command) throw new Error('Invalid raw command');

                    const isStrata = config.engine === 'strata' || /queue-serve\.sh/.test(command);
                    if (isStrata) {
                        const cfgPath = args[0];
                        let sc = {};
                        if (cfgPath) {
                            try { sc = JSON.parse(fsSync.readFileSync(cfgPath, 'utf8')); } catch { /* ignore */ }
                        }
                        const mName = sc.model_name || (cfgPath ? path.basename(cfgPath, '.json') : 'strata');
                        const strataPort = toFiniteNumber(extractLastFlagValue(args, '--port')) || 8095;
                        config = { ...config, engine: 'strata', model: mName, modelPath: cfgPath || '', port: strataPort, devices: strataPlanDevices(args) };
                        plan = { devices: config.devices, workers: [] };
                    } else {
                        // The raw command is what actually runs, so sync the
                        // structured config from it -- otherwise the CSV row, the
                        // /slots poll, and worker telemetry would all use stale UI
                        // values for model/port/rpc.
                        const modelVal = extractLastFlagValue(args, '-m') ?? extractLastFlagValue(args, '--model');
                        // model = display name (basename), modelPath = the real path
                        if (modelVal) config = { ...config, model: String(modelVal).split('/').pop(), modelPath: modelVal };
                        const portVal = toFiniteNumber(extractLastFlagValue(args, '--port'));
                        if (portVal !== undefined) config = { ...config, port: portVal };
                        // -dev/-ts/--rpc: record the devices that actually run, and
                        // plan them to learn which workers need starting. The
                        // command runs verbatim regardless -- a device list that
                        // can't be planned (e.g. an --rpc endpoint no configured
                        // worker owns) just means nothing to auto-start.
                        const rawDevices = devicesModel.devicesFromArgs(args, dashboardConfig.rpcWorkers, rpcEndpointFor);
                        if (rawDevices) config = { ...config, devices: rawDevices };
                        try {
                            plan = devicesModel.planDevices(config, dashboardConfig.rpcWorkers);
                        } catch {
                            plan = { devices: [], workers: [] };
                        }
                    }
                } else {
                    ({ command, args, plan } = resolveLaunchCommand(config));
                    if (config.engine === 'strata') {
                        const cfgPath = args[0];
                        let sc = {};
                        if (cfgPath) {
                            try { sc = JSON.parse(fsSync.readFileSync(cfgPath, 'utf8')); } catch { /* ignore */ }
                        }
                        const mName = sc.model_name || (cfgPath ? path.basename(cfgPath, '.json') : 'strata');
                        const strataPort = toFiniteNumber(extractLastFlagValue(args, '--port')) || 8095;
                        config = { ...config, engine: 'strata', model: mName, modelPath: cfgPath || '', port: strataPort, devices: plan.devices };
                    }
                }
            } catch (err) {
                return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message }));
            }
            // hipfire (lib/hipfire.js): never from a home already serving (its serve.pid is the home's: a queue lane's
            // hipfire would lose it), always on a port of its own (the shim requires one; never 8080), no 8080 bridge, and
            // ready when the shim's /health says so (it prints no llama.cpp "model loaded" line)
            const hipHome = hipfireModel.homeOf([command, ...args]);
            if (hipHome) {
                const busyPid = hipfireModel.servingPid(hipHome);
                if (busyPid) return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `this hipfire install is already serving (pid ${busyPid}, a queue lane?): one hipfire serve per install` }));
                const rp = await ownPortModel.resolveServerPort({ engine: 'hipfire', args, config, isFree: tcpPortFree });
                if (!rp.ok) return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: rp.error }));
                args = rp.args;
                // its name is the hipfire tag (the weights path is a hipfire directory, not a model's name)
                config = { ...rp.config, engine: 'hipfire', model: extractLastFlagValue(args, '--tag') || config.model, readyBy: 'health' };
            } else if (config.engine === 'strata') {
                const rp = await ownPortModel.resolveServerPort({ engine: 'strata', args, config, isFree: tcpPortFree });
                if (!rp.ok) return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: rp.error }));
                args = rp.args;
                config = rp.config;
                if (rp.moved) console.log(`[start] Strata serves on :${rp.port} (leaving :8080 free)`);
            } else if (config.engine !== 'kit') {
                // Never 8080 (2026-12-06): 127.0.0.1:8080 belongs to local-gpu's record-proxy. Even when a saved profile's
                // rawCommand carries `--port 8080` (or omits `--port`), serve on our dedicated port (8097, else 8180-8199)
                // with loopback: false so taking over XTX #2 works while local-gpu runs.
                const rp = await ownPortModel.resolveServerPort({ engine: 'llama', args, config, isFree: tcpPortFree });
                if (!rp.ok) return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: rp.error }));
                args = rp.args;
                config = rp.config;
                if (rp.moved) console.log(`[start] launch serves on :${rp.port} (leaving :8080 free)`);
            }
            // A control vector where it would do nothing (2026-11-21, lib/projection.js rawLaunchProblem): a build without
            // --control-vector-mode given that option, or given --control-vector on a Flash-Next model (stock Avalon ignores it
            // without a word, so the run would be stock). Whatever wrote the command -- the form, a profile, a hand edit.
            if (config.engine !== 'strata') {
                const cvecProblem = projectionModel.rawLaunchProblem(command, args);
                if (cvecProblem) return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `Control vector: ${cvecProblem}` }));
            }
            // A Maya launch whose launcher cannot run (2026-11-21, lib/maya.js launcherProblem: missing, or not executable):
            // refused with the reason instead of a spawn that dies with EACCES. Whatever wrote the command.
            if (config.engine === 'strata' && mayaLaunchOf(args)) {
                const lp = mayaModel.launcherProblem(command);
                if (lp) return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `Maya launcher: ${lp}` }));
            }

            // Only an engine LM-Dash launches (2026-12-02, lib/launchallow.js): the program by exact path, whichever way the
            // command was written (the raw box, a profile, a sweep, a take-over). No flag below widens it.
            {
                const notAllowed = launchAllow.check(command, args);
                if (notAllowed) {
                    console.warn(`[start] refused: ${notAllowed}`);
                    return res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `Not started: ${notAllowed}`, code: 'LAUNCH_NOT_ALLOWED' }));
                }
            }
            // A build that cannot load this model file (2026-12-07, lib/buildcompat.js): the Avalon IQ3_KS model on mainline
            // b12973 died in check_tensor_dims; the two-card Avalon wrapper with one card ran out of memory. Refused in words,
            // naming the build that can, before anything starts. `allowBuildMismatch: true` is the explicit "launch anyway"
            // (a build the check does not know yet), never stored with the config.
            const compat = launchCompat(command, args, config, plan && plan.devices);
            if (compat && compat.verdict === 'bad' && !body.allowBuildMismatch) {
                const fix = compat.suggest ? ` Use the build ${compat.suggest.build} (${compat.suggest.why})${compat.profile ? `, or start its saved profile "${compat.profile}"` : ''}.` : compat.profile ? ` Start its saved profile "${compat.profile}".` : '';
                return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({
                    error: `Not started: ${compat.reason}.${fix}`, code: 'MODEL_BUILD_MISMATCH', compat, command: formatCommand(command, args) }));
            }
            // This machine cannot run it (2026-10-13): a card it does not have, a device id its build does not list,
            // less memory than the profile says it needs (lib/topology.js launchGate). Until now only the clients
            // asked; a launch sent straight here started and failed in llama-server, or ran somewhere unintended.
            // `allowUnavailable: true` is the caller's explicit "launch it anyway" -- its own flag, not `force`,
            // which stays the busy-card answer -- and like `force` it is never stored with the config.
            if (!body.allowUnavailable) {
                let gate = null;
                try {
                    let gateBinary = null;
                    try { gateBinary = config.engine === 'strata' || config.engine === 'kit' ? null : launchBinaryOf(config, formatCommand(command, args)); } catch { gateBinary = null; }
                    // an engine with its own launcher names no device id: what it needs is the request's `needs`
                    // (a client sends the loaded profile's) and the card count its own `gpu` list asks for
                    // + a Maya config's fixed RAM tier: the free memory it must find now (withMayaNeeds, 2026-11-21)
                    const gateNeeds = config.engine === 'strata' ? withMayaNeeds(withStrataNeeds({ engine: 'strata', needs: body.needs }, args).needs, args) : body.needs;
                    gate = topologyModel.launchGate(
                        config.rawCommand && config.rawCommand.trim() ? { rawCommand: config.rawCommand, needs: gateNeeds } : { devices: devicesModel.configDevices(body), argString: body.argString, needs: gateNeeds },
                        currentTopology(gateBinary), { reference: currentTopology(), memAvailableMib: memAvailableMib() });
                } catch { gate = null; }   // the gate never turns a launch into a 500
                if (gate) {
                    return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({
                        error: `This machine cannot run this launch as it is. ${gate.reason} Change its devices, or launch anyway.`,
                        code: 'UNAVAILABLE_HERE', availability: gate }));
                }
            }
            // Identical cards (e.g. two RX 7900 XTX) are interchangeable (2026-12-06): when a non-forced llama-server
            // launch names a busy card (or one owned by an active unpaused lane) and an identical card is idle/taken over,
            // run on the idle card instead and say which. If no identical card is free, fall through to 409 CARD_BUSY.
            let pickedCardNote = null;
            if (!body.force && config.engine !== 'strata' && config.engine !== 'kit') {
                try {
                    const pickTopo = currentTopology(/(^|\/)llama-server$/.test(String(command || '')) ? command : null);
                    const allBusy = plugins.call('launch.busyCards', pickTopo);
                    const hints = plugins.call('launch.cardHints', pickTopo);
                    const picked = launchGuard.pickIdleCards({ command, args, devices: plan && plan.devices, topology: pickTopo, busy: allBusy, hints });
                    if (picked && picked.moved) {
                        args = picked.args;
                        if (plan && Array.isArray(plan.devices)) plan = { ...plan, devices: picked.devices };
                        if (Array.isArray(config.devices)) config = { ...config, devices: picked.devices };
                        if (config.specDraftDevice && picked.idMap[config.specDraftDevice]) {
                            config = { ...config, specDraftDevice: picked.idMap[config.specDraftDevice] };
                        }
                        pickedCardNote = picked.note;
                        console.log(`[start] ${pickedCardNote}`);
                    }
                } catch (err) { console.warn(`[start] idle-card pick skipped: ${err.message}`); }
            }
            // A queue item is on a card this launch needs: say so instead of taking its VRAM (2026-10-10). The
            // caller confirms and repeats the request with force: true.
            if (!body.force) {
                const busy = launchBusy(command, args, plan && plan.devices);
                if (busy.length) {
                    return res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({
                        error: (() => { const hit = launchConflicts(command, args, plan && plan.devices); return `Card busy: ${launchGuard.describe(hit)}. ${launchGuard.remedy(hit)}.`; })(),
                        code: 'CARD_BUSY', busy, ...(dryRun ? { command: formatCommand(command, args), compat } : {}) }));
                }
            }
            // every start says where it runs (2026-12-07): the card(s) by name, moved or not
            const cardsLabel = launchCardsLabel(command, args, plan && plan.devices);
            const startNote = pickedCardNote || (cardsLabel ? `runs on ${cardsLabel}` : null);
            if (dryRun) {
                return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
                    dryRun: true, command: formatCommand(command, args), cards: cardsLabel || null, note: startNote, compat }));
            }
            const launchOrigin = typeof body.origin === 'string' ? body.origin.slice(0, 40) : null;   // who asked (the lane manager's borrow, a restart's relaunch)
            if (config && ['force', 'allowUnavailable', 'allowBuildMismatch', 'dryRun', 'origin'].some((k) => k in config)) {   // one-off answers, not launch settings
                config = { ...config }; for (const k of ['force', 'allowUnavailable', 'allowBuildMismatch', 'dryRun', 'origin']) delete config[k];
            }

            // Keep the legacy fields in step with the device list for readers
            // that haven't moved to it yet (telemetry routing, CSV, old UI).
            if (plan.devices.length > 0) {
                config = { ...config, devices: devicesModel.sanitizeDevices(plan.devices), ...devicesModel.devicesToLegacy(plan) };
            }

            // RPC: start every worker the launch uses (and its ssh forward) if
            // it isn't serving yet, so a config or profile with workers boots in
            // one click. launchPending blocks a second /api/start meanwhile.
            if (plan.workers.length > 0) {
                launchPending = true;
                try {
                    for (const w of plan.workers) {
                        await ensureRpcWorker(w, (msg) => { console.log(msg); broadcastState(msg); });
                    }
                } catch (err) {
                    return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `RPC worker: ${err.message}` }));
                } finally {
                    launchPending = false;
                }
            }

            currentModel = config.model || config.modelPath || '';
            isRpc = plan.workers.length > 0 || !!config.rpcTarget;
            currentLaunchConfig = config;
            serverState = 'starting';
            loadStartTime = Date.now();
            serverStartedAt = loadStartTime;
            finalLoadTime = 0;
            // Clear log buffer for fresh run (see dashboard-bugs1-analysis.md item 5)
            masterLogBuffer = [];
            broadcastState();

            currentLaunchCommand = formatCommand(command, args);
            currentVision = visionModel.fromArgs(command, args, config);
            console.log('LAUNCHING:', currentLaunchCommand);
            broadcastState('', 'LAUNCH CMD: ' + currentLaunchCommand);   // shows in chat as an "error"-style banner
            if (startNote) broadcastState('', 'CARD: ' + startNote);
            currentLaunchBinary = command;
            currentLaunchBuild = compat ? compat.build : null;

            if (config.readyBy === 'health') watchHealthUntilReady(llamaProcessGeneration + 1);
            try {
                llamaProcess = spawnLlamaProcess(command, args, { cwd: ROOT_DIR, env: launchExtraEnv });
                llamaProcessGeneration++;
                launchStarted(command, args, (plan && plan.devices) || config.devices || null, config);
                // what comes back after a dashboard restart (2026-12-07): this exact launch, as it runs now
                ownEngine.write({ pid: llamaProcess.pid, origin: launchOrigin, model: config.model || null, cards: cardsLabel || null,
                    body: { ...config, rawCommand: formatCommand(command, args), env: launchExtraEnv, ...(body.needs ? { needs: body.needs } : {}) } });
            } catch (err) {
                // Synchronous spawn failure (e.g. non-string command) -- reset
                // the state just set above so the dashboard doesn't sit in
                // 'starting' forever with a dead launch config.
                llamaProcess = null;
                serverState = 'stopped';
                currentModel = '';
                isRpc = false;
                currentLaunchConfig = null;
                broadcastState('', 'Failed to start process: ' + err.message);
                return res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message }));
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ status: 'launching', ...(startNote ? { note: startNote } : {}), ...(cardsLabel ? { cards: cardsLabel } : {}), ...(compat && compat.build ? { build: compat.build } : {}) }));
        }

        // --- STOP SERVER ---
        else if (req.url === '/api/stop' && req.method === 'POST') {
            await stopOwnEngine();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ status: 'stopped' }));
        }

        // --- WORKER START ---
        else if (req.url === '/api/worker/start' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            try {
                const { stdout, stderr } = await startRpcWorker(workerFromBody(body));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true, stdout, stderr }));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: err.message }));
            }
        }

        // --- WORKER STOP ---
        else if (req.url === '/api/worker/stop' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            try {
                const w = workerFromBody(body);
                closeRpcTunnel(w.name);
                const { stdout, stderr } = await stopRpcWorker(w);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true, stdout, stderr }));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: err.message }));
            }
        }

        // --- WORKER STATUS ---
        else if (req.url === '/api/worker/status' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            let w;
            try { w = workerFromBody(body); } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ status: 'offline', error: err.message }));
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(await getRpcWorkerStatus(w)));
        }

        // --- WORKER LOGS ---
        else if (req.url === '/api/worker/logs' && req.method === 'POST') {
            let body;
            try { body = JSON.parse(await parseBody(req)); } catch (e) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            try {
                const logs = await getRpcWorkerLogs(workerFromBody(body));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ logs }));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ logs: `Failed to fetch logs: ${err.message}` }));
            }
        }

        // --- MASTER LOGS ---
        else if (req.url === '/api/master/logs' && req.method === 'GET') {
            // Serve from in-memory ring buffer instead of shelling out to docker compose logs,
            // which cannot see one-off run --rm containers (see dashboard-bugs1-analysis.md item 5)
            res.writeHead(200, { 'Content-Type': 'application/json' });
            const logs = masterLogBuffer.length > 0
                ? masterLogBuffer.join('\n')
                : 'No logs available. Start the server first.';
            return res.end(JSON.stringify({ logs }));
        }

        // --- 404 ---
        else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Not found' }));
        }

    } catch (err) {
        console.error('Unhandled route error:', err);
        if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Internal server error' }));
        }
    }
});

// A plugin's file (lib/plugins.js staticFile has already kept it inside the plugin's folder).
const PLUGIN_FILE_TYPES = { '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json',
                            '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html' };
async function servePluginFile(req, res, file) {
    let content;
    try { content = await fs.readFile(file); } catch { res.writeHead(404); return res.end('Not found'); }
    const headers = { 'Content-Type': PLUGIN_FILE_TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (/\.(m?js|css|json|map|svg|html)$/.test(file)) return sendCompressed(req, res, content, headers);
    res.writeHead(200, headers);
    return res.end(content);
}

// The plugins' tables (ctx.tables: CREATE ... IF NOT EXISTS only), in the shared database. Best-effort, like lib/db.js.
function applyPluginTables() {
    if (!plugins.tables.length) return;
    const db = benchDb.open();
    if (!db) return;
    for (const t of plugins.tables) {
        for (const stmt of t.statements) {
            try { db.exec(stmt); } catch (err) { console.warn(`[${t.plugin}] table statement failed: ${err.message}`); }
        }
    }
}

// --- SERVER INITIALIZATION ---
async function initServer() {
    await loadDashboardConfig();
    // PLUGINS (2026-11-25): dashboard.config.json `plugins` and LMDASH_PLUGINS; one that fails is skipped (docs/plugins.md)
    plugins = pluginsModel.loadPlugins({
        dirs: pluginsModel.pluginDirs({ config: dashboardFile, baseDir: __dirname }),
        services: {
            config: () => dashboardFile, db: () => benchDb.open(), logsDir: LOGS_DIR, port: PORT,
            parseBody: (req, max) => parseBody(req, max),
            topology: (binary) => currentTopology(binary || null), modelRoots: () => modelRoots(),
            sendJsonCompressed: (req, res, obj, headers) => sendJsonCompressed(req, res, obj, headers),
            // the live lanes (a plugin's monitor.lanes records): their edge pushes, Monitor rows and request series
            lanesChanged: () => lanesEdge(),
            broadcastLaneCompletion: (row) => broadcastLaneCompletion(row),
            requestSamples: requestSamplesStore,
            telemetry: () => lastServerTelemetry,
            // the server on the external port the dashboard did not launch (its /slots poll), and its exact prefill rate
            externalServer: () => (externalSource ? { port: externalSource.port, model: externalSource.model, modelPath: externalSource.modelPath, busy: !!externalSource.busy } : null),
            externalPrefill: (timings) => externalPrefill(timings || {}),
            // a plugin's own named stream event (the page's status stream: `event: <name>`, the state envelope + {<name>: value})
            broadcastEvent: (name, value) => broadcastNamedEvent(name, value),
            // the cached --list-devices of a build (never a probe), and dashboard.config.json deviceNames (checked)
            cachedDevices: (binary) => cachedDetected(binary), deviceNames: () => dashboardConfig.deviceNames || null,
            // calls back to this server over loopback (port + the internal session a request carries as mc_session)
            loopback: () => ({ port: PORT, session: INTERNAL_SESSION }),
            // what the dashboard is running: its own server's state, a launch starting
            // (2026-11-27) + when Chat last used it, when it was started, and its command (the take-over's idle give-back)
            launchState: () => ({ state: serverState, ownServer: !!llamaProcess, pending: !!launchPending, relaunch: ownEngine.status().state === 'pending',
                lastChatAt: (ocManager && ocManager.hasBusyOpencode && ocManager.hasBusyOpencode()) ? Date.now() : (lastChatAt || null),
                startedAt: (llamaProcess || attachedEngine) ? (serverStartedAt || null) : null, command: llamaProcess ? (currentLaunchCommand || null) : null,
                attached: attachedEngine ? { ...attachedEngine } : null }),
            // Chat on an engine the dashboard did not start, and letting go of it (only its owner's)
            attachEngine: (info) => attachEngine(info), detachEngine: (owner) => detachEngine(owner),
            // stop the dashboard's own engine, as POST /api/stop does
            stopEngine: () => stopOwnEngine(),
            // a configured build's llama-server binary (dashboard.config.json llamaServerBuilds; the first when `build`
            // is unknown; throws with none configured)
            serverBinary: (build) => getLlamaServerBinary(build),
            // a binary a queue lane was running (read from /proc when its card was taken over) may be started by /api/start
            allowLaunchBinary: (binary, config) => launchAllow.allowRuntime(binary, config),
            // the telemetry sampler held on until stop(): {samples() (the series so far), stop() (the series, once)}
            recordSamples: () => recordSamples(),
            // agent chats (2026-12-04): a plugin's pinned chat ({pin, deliver, live, ask, abort}) and its own config key written back
            agentChats: () => agentChatsService(),
            pushNotify: (payload) => webPush.sendAll(payload),
            updateConfig: (key, value) => updateConfigKey(key, value),
        },
    });
    applyPluginTables();
    benchDb.setIdentitySource((binary) => plugins.call('requests.identity', binary));   // a request row's machine / build
    plugins.call('config.loaded', dashboardFile);
    // NO PROBE AT STARTUP (2026-10-17, lib/gpusafety.js). The listings of the last run come back from
    // logs/device-cache.json; a build without one is probed on demand (a device table, a launch), under the one rule
    // of lib/deviceprobe.js: never while the queue has work on the cards, and otherwise only when nothing is on them.
    // Until 2026-10-17 every start probed each build it had no listing of -- and every build, when the queue database
    // read as idle -- and then ran `--help` per build; both initialise every backend on every card. The `--help` flag
    // cache now fills on the first /api/flags call that may read (buildSupportsFlag assumes a modern build meanwhile).
    try { deviceCache.seed(JSON.parse(await fs.readFile(DEVICE_CACHE_FILE, 'utf-8'))); } catch { /* first run, or unreadable: probed on demand */ }
    {
        const known = getLlamaServerBuilds().filter((b) => deviceCache.get(b.path)).length;
        console.log(`[startup] no device probe: ${known} of ${getLlamaServerBuilds().length} builds have a kept device list; the rest are probed on demand when the cards are free`);
    }
    await initLogsDir();
    // Bootstrap the shared profiles store from the CLI's legacy file (if the
    // store doesn't exist yet) BEFORE any client can read it.
    await initProfilesStore();
    // Ports 8080 (model server) and 8081 (monitor.py): an orphan of a previous dashboard would keep them and make the
    // next launch / monitor fail with EADDRINUSE. Only such an orphan is killed (lib/gpusafety.js portCleanupTargets):
    // a llama-server / Strata server on 8080, monitor.py on 8081, never anything in a queue runner's tree or a codebench
    // run. Until 2026-10-17 this was `fuser -k 8080/tcp`, spared only while /tmp/codebench-lldash.lock was held -- the
    // local-gpu lane's agent proxy listens on 127.0.0.1:8080 and was killed in the moments the lock was not held.
    for (const [port, allow] of [[8080, gpuSafety.MODEL_SERVER], [ownPortModel.DEFAULT_OWN_PORT, gpuSafety.MODEL_SERVER], [8081, gpuSafety.MONITOR]]) {
        try {
            // the monitor's port: only this install's own stale monitor (its working directory is ours; 2026-12-03, a second install killed the lab's)
            const plan = await gpuSafety.cleanupPortSafely(port, allow, port === 8081 ? { ownDir: __dirname } : {});
            for (const pid of plan.kill) console.log(`[startup] port ${port}: stopped orphaned pid ${pid}`);
            for (const sp of plan.spare) console.log(`[startup] port ${port}: left pid ${sp.pid} alone (${sp.why})`);
        } catch (err) { console.warn(`[startup] port ${port} cleanup skipped: ${err.message}`); }
    }

    // No more startup recovery scan for a leftover `master-node` Docker
    // container here -- the master never launches in Docker anymore, so the
    // only thing that scan could ever find post-refactor is a stale container
    // from before this change. If you have one of those hanging around after
    // updating, tear it down manually: `docker compose -f
    // docker-compose.master.yml down`.

    // stdio must be 'ignore': the default pipes are never read here, so once
    // monitor.py printed 64KB (e.g. a stream of warnings) it would block on
    // write and its /stats endpoint would silently stall.
    pythonProcess = spawn('python3', ['monitor.py'], { cwd: __dirname, stdio: 'ignore' });
    // An unhandled 'error' event (python3 missing, spawn failure, ...) would
    // become an uncaughtException and take the whole dashboard down over a
    // missing monitor -- telemetry is best-effort, so log and move on.
    pythonProcess.on('error', (err) => {
        console.error('monitor.py spawn error:', err.message);
        pythonProcess = null;
    });
    pythonProcess.on('exit', () => {
        pythonProcess = null;
    });
    startTelemetryLoop();
    startExternalSlotsPoll();

    const shutdownHandler = async () => {
        shuttingDown = true;   // the engine dies with us; its record stays for the next start (lib/ownengine.js)
        // Directly-spawned processes -- must be killed explicitly or they're
        // orphaned on shutdown (no compose container to bring down instead).
        // Timers first, so nothing fires while the processes die.
        try { if (telemetryLoopTimer) clearInterval(telemetryLoopTimer); } catch { }
        try { if (externalSlotsTimer) clearTimeout(externalSlotsTimer); } catch { }
        try { plugins.stopTimers(); plugins.runShutdown(); } catch { }
        try { requestSamplesStore.flush(); } catch { }   // the last FLUSH_MS of request series (a restart must not lose them)
        if (llamaProcess) {
            try { llamaProcess.kill(); } catch { }
        }
        if (pythonProcess) {
            try { pythonProcess.kill(); } catch { }
        }
        if (tunnelProcess) {
            try { tunnelProcess.kill(); } catch { }
        }
        closeLoopbackBridge();
        process.exit(0);
    };

process.on('exit', () => {
    try { plugins.runShutdown(); } catch { }   // once: a plugin's children (llama-bench) die with the dashboard
    try { if (ocManager) ocManager.killAll(); } catch { }   // the opencode chats' serves die with the dashboard
    if (pythonProcess) { try { pythonProcess.kill(); } catch { } }
});
process.on('SIGINT', shutdownHandler);
process.on('SIGTERM', shutdownHandler);

// Safety net for uncaught exceptions (Item 13, Step 5) — prevents silent
// crashes from taking down SSE, the models API, and Docker orchestration.
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err?.stack || err);
    // Broadcast error state to connected SSE clients before shutting down
    try {
        serverState = 'stopped';
        broadcastState('', 'Server crash: ' + (err?.message || String(err)));
    } catch { /* broadcast may fail if clients array is corrupted */ }
    // Attempt graceful shutdown
    shutdownHandler();
});

// Catch rejected promises that bubble up (async handlers without try/catch)
process.on('unhandledRejection', (reason) => {
    console.error('Unhandled rejection:', reason);
});

    // the public site follows this stamp: it reloads onto the lib/ code this process loaded, and each loaded plugin's
    // lib/ (lib/codestamp.js)
    try {
        const pluginLibs = plugins.plugins.map((p) => path.join(p.dir, 'lib')).filter((d) => fsSync.existsSync(d));
        const rec = require('./lib/codestamp').writeStamp(undefined, { dirs: pluginLibs });
        console.log(`[codestamp] lib ${rec.stamp}` + (rec.dirs ? `, plugins ${Object.values(rec.dirs).join(' ')}` : ''));
    } catch (e) { console.error('[codestamp] could not write the stamp:', e.message); }
    armAlwaysGate();   // before the first request (2026-12-02): no unguarded minute before the tunnel's autostart
    try { ocRoutes(); } catch (e) { console.error('[opencode] not set up:', e.message); }   // agent chats' manager + the agent CLIs' detection, at start
    if (alwaysGate) console.log('[gate] the password is required on every interface (remoteAccess.passwordFile)');
    // The engine this dashboard ran when it went down (2026-12-07, lib/ownengine.js): marked pending BEFORE the plugins
    // start, so the Chat hold on its cards is kept (no lane starts there meanwhile) and no take-over re-attaches instead.
    const toRelaunch = ownEngine.pending().rec;
    if (toRelaunch) ownEngine.setStatus({ state: 'pending', error: null, model: toRelaunch.model || null, cards: toRelaunch.cards || null, at: Date.now(), rec: toRelaunch });
    server.listen(PORT, LISTEN.host, () => {
        console.log(`\n🚀 LM-Dash running at: http://localhost:${PORT}` + (LISTEN.host ? ` (listening on ${LISTEN.host} only)` : ''));
        plugins.startTimers();
        if (toRelaunch) relaunchOwnEngine(toRelaunch).catch((err) => console.warn(`[own-engine] relaunch: ${err.message}`));
        autoStartTunnel();
        // Pre-parse benchmarks.csv for the History chart (2026-10-01, Kyle): the one full parse is
        // ~220 ms of sync splitCsvLine on the 20 MB file; done here, off any request, the first
        // History open only reads the appended tail.
        setTimeout(() => { try { historyCsvIndex.refresh(); } catch { /* the route retries */ } }, 3000).unref();
        // The Models catalog's warm-up and upkeep and the strength bootstrap's timer are the bench plugin's (its onStart
        // and catalog-tick timer, started by plugins.startTimers above).
    });
}

initServer().catch(err => {
    console.error('Failed to start server:', err);
    process.exit(1);
});
