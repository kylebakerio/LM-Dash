'use strict';
// dash-bench: the benchmark side of LM-Dash, as a plugin (docs/plugins.md in LM-Dash). Being moved out of the core a
// piece at a time (2026-11-26); what is here so far:
//   - the queue's hold on this machine's cards: device probes wait or are refused while queue work is on a local
//     card (deviceProbe.busy / hardBusy), and a launch that needs a card a running item holds is refused
//     (launch.busyCards)
//   - the machine / build fingerprints of each request row, from codebench's harness (requests.identity)
//   - the lab blog's editor (/posts, /api/posts/*), launch sweeps (/api/sweep/*) and the external suites (/api/suite/*)
//   - the queue (/api/queue*) and the Auto queue (/api/autoqueue/*, its refill / floor timer)
//   - the Models tab and the boards (/api/models/catalog|running|leaderboards|tasks, /api/model): the catalog's
//     prebuilt answer, kept current, and the strength bootstrap that it carries
//   - codebench (/api/codebench/*): runs, the Live view, transcripts, task pages, battery controls
//   - the queue's lanes, live: Monitor / sidebar records (monitor.lanes), the live chat (/api/livechat*), per-task t/s,
//     lane request series (telemetry.tick, slots.finished) and the public live snapshot
//   - the lab manager (2026-12-04): the lab's one long agent chat, its thread, inbox and questions (/api/lab-manager/*)
//   - llama-bench (/api/bench/*): the Bench tab's hardware benchmarks, a run or a matrix, its transcript (the `bench`
//     event) and the telemetry recorded while it runs (ctx.recordSamples)
// Config (dashboard.config.json): bench.codebenchRoot (default $CODEBENCH_ROOT, else ~/code/codebench).
const path = require('path');
const os = require('os');
const core = require('./lib/core');

const HARD_BUSY_TTL_MS = 3000;

exports.register = (ctx) => {
    core.init(ctx.lib, ctx.coreDir);
    const { createQueueState } = require('./lib/queuestate');
    const cards = require('./lib/cardguard');
    const { createIdentity } = require('./lib/identity');
    const launchGuard = ctx.lib('launchguard');
    const deviceProbe = ctx.lib('deviceprobe');
    const procs = ctx.lib('procs');

    const settings = () => ((ctx.config && ctx.config()) || {}).bench || {};
    const home = (p) => (p === '~' ? os.homedir() : String(p).startsWith('~/') ? path.join(os.homedir(), String(p).slice(2)) : p);
    const codebenchRoot = () => (settings().codebenchRoot ? home(settings().codebenchRoot) : process.env.CODEBENCH_ROOT || path.join(os.homedir(), 'code', 'codebench'));
    ctx.configKeys(['bench', 'labManager']);

    const queue = createQueueState({ dbPath: () => ctx.lib('db').DB_PATH });
    const runningItems = () => Object.values(queue.read().running || {});

    // llama-bench (lib/llamabench.js): the Bench tab's hardware benchmarks, with the dashboard's telemetry sampler held on
    // while a run is in flight; its child dies with the dashboard
    const llamaBench = require('./lib/llamabench').createLlamaBench({
        logsDir: ctx.logsDir, serverBinary: (build) => ctx.serverBinary(build), recordSamples: () => ctx.recordSamples(),
        broadcast: (value) => ctx.broadcastEvent('bench', value), ownServer: () => !!ctx.launchState().ownServer,
        tokenize: ctx.lib('cmdline').tokenizeCommand,
    });
    ctx.onStart(() => { llamaBench.reload().catch(() => {}); });
    ctx.onShutdown(() => llamaBench.kill());

    // A probe waits while a llama-bench run is in flight, or a queue item runs on a local lane (an explicit refresh
    // probes anyway)
    ctx.hook('deviceProbe.busy', () => deviceProbe.busyReason({ bench: llamaBench.running(), runningItems: runningItems() }));

    // No probe at all, "probe now" included: any of the queue's hard signals (lib/cardguard.js)
    let hard = { at: 0, why: null };
    ctx.hook('deviceProbe.hardBusy', () => {
        if (Date.now() - hard.at < HARD_BUSY_TTL_MS) return hard.why;
        let why;
        try {
            const q = queue.read();
            why = cards.hardBusyReason({ runningItems: Object.values(q.running || {}), queueWork: cards.localQueueWork(procs.readProcs()),
                lockHeld: cards.lockHeld(), queueUnread: q.ok === false });
        } catch (err) {
            why = `the queue state could not be read (${err.message})`;
        }
        hard = { at: Date.now(), why };
        return why;
    });

    // The cards running queue items hold (lib/launchguard.js busyCards: a lane's own card, or the ones its item names)
    // ... and the cards a take-over kept an engine loaded on (lib/takeover.js keptEngines, 2026-11-28): its item is stopped,
    // its model is not -- a launch there must stop that engine first ("Stop its engine")
    ctx.hook('launch.busyCards', (topology) => {
        const q = queue.read();
        const busy = launchGuard.busyCards(Object.values(q.running || {}), q.runtimes || {}, topology);
        if (!launchGuard.keptCards) return busy;
        let kept = [];
        try {
            kept = require('./lib/takeover').keptEngines(require('./lib/state').queue(), { runtimes: q.runtimes || {}, alive: require('./lib/queue').pidAlive });
        } catch (err) { console.warn(`[takeover] kept engines: ${err.message}`); }
        return busy.concat(launchGuard.keptCards(kept, topology));
    });

    // Which local cards are reserved for Chat (taken over), paused, or owned by an active unpaused lane with work
    // (lib/launchguard.js pickIdleCards, 2026-12-06): lets single-card launches pick the idle XTX automatically.
    ctx.hook('launch.cardHints', (topology) => {
        const out = { takenOverKeys: [], pausedKeys: [], activeKeys: [] };
        try {
            const topo = core.lib('topology');
            const qStore = require('./lib/state').queue();
            const q = queue.read();
            const c = qStore.counts();
            const takenOver = new Set(), paused = new Set(), active = new Set();
            for (const l of qStore.lanes() || []) {
                if (!l || !/^local\b/.test(String(l.lane || ''))) continue;
                const rt = (q.runtimes && q.runtimes[l.lane]) || {};
                let ids = Array.isArray(l.held) && l.held.length ? l.held.map(String)
                    : (Array.isArray(rt.devices) && rt.devices.length ? rt.devices.map(String) : []);
                if (!ids.length && l.lane === 'local-gpu') ids = ['ROCm0'];
                const keys = [...topo.cardKeysOf(topology, ids)];
                if (!keys.length) continue;
                const lc = (c.lanes && c.lanes[l.lane]) || {};
                if (l.paused) {
                    const target = l.paused_by === 'takeover' ? takenOver : paused;
                    for (const k of keys) target.add(k);
                } else if (l.alive && (lc.running > 0 || lc.pending > 0)) {
                    for (const k of keys) active.add(k);
                }
            }
            out.takenOverKeys = [...takenOver];
            out.pausedKeys = [...paused];
            out.activeKeys = [...active];
        } catch { /* best-effort hints */ }
        return out;
    });

    // What the bench modules are told about this dashboard (moved from server4.js, 2026-11-26):
    //  - lib/codebench.js's live updates go out as the status stream's named `codebench` event, and the Live view names
    //    device ids after the card they are on in THIS machine (the cached device listings: never a probe)
    //  - lib/runlabel.js names no card itself: ids are named from each record's machine, this machine's device list,
    //    then dashboard.config.json `deviceNames` for cards that have left the machine; set again after a config read
    //  - lib/sweep.js talks to this server over loopback, as the internal session
    const codebenchModel = require('./lib/codebench');
    codebenchModel.broadcast = (payload) => ctx.broadcastEvent('codebench', JSON.parse(payload));
    codebenchModel.setDeviceResolver((binary) => ctx.cachedDevices(binary));
    const runLabelNames = () => require('./lib/runlabel').configure({ detected: (binary) => ctx.cachedDevices(binary), cardNames: ctx.deviceNames() });
    runLabelNames();
    ctx.hook('config.loaded', () => runLabelNames());
    const sweepModel = require('./lib/sweep');
    const lb = ctx.loopback();
    sweepModel.port = lb.port;
    sweepModel.authToken = lb.session;

    // The long-lived objects (the queue, the Models catalog, the strength bootstrap, the Auto queue's timer)
    const state = require('./lib/state');
    state.configure({ topology: () => ctx.topology(), modelRoots: () => ctx.modelRoots() });
    ctx.onStart(() => {
        state.refillTimer();   // the Auto queue's refill / floor (off unless logs/autoqueue.json enables them)
        // the Models catalog's first build reads the request log and every battery (~2 s after a restart): done here, the
        // first open of the Models tab answers from the buffer
        setTimeout(() => { state.catalog().rebuild().catch((err) => ctx.log.warn('catalog warm-up failed:', err.message)); }, 5000).unref();
        // the strength bootstrap's timer: first look 3 min after the start, then every minute (a run at most every 30)
        state.strengthBoot().start();
    });
    // kept current without anyone asking (2026-10-21): every 10 s, a background rebuild when a result landed (or the
    // request log moved over a minute ago), so an open of the Models tab is served the newest buffer at once
    ctx.timer('catalog-tick', 10000, () => state.catalog().tick());
    ctx.onShutdown(() => state.stop());

    // The queue's lanes, live (lib/lanes.js): their records for the Monitor and sidebar, the live chat, per-task t/s,
    // the lane request series and the public live snapshot
    const lanes = require('./lib/lanes').createLanes(ctx, state);
    ctx.hook('monitor.lanes', () => lanes.lanes());

    // Taking a lane's card for Chat (lib/takeover.js, 2026-11-27): the Chat tab's list of the lanes' engines and what can
    // be done with each (launch.lanes), from what the plugin already holds; the steps are its routes (routes/takeover.js)
    const takeoverModel = require('./lib/takeover');
    const takeover = takeoverModel.createTakeover({
        queue: state.queue(), readQueue: () => queue.read(), laneRecords: () => lanes.last(),
        runTool: takeoverModel.toolRunner({ codebenchRoot }), tokenize: ctx.lib('cmdline').tokenizeCommand,
        stateFile: ctx.logsDir ? path.join(ctx.logsDir, 'takeover.json') : null, log: (m) => console.warn(m),
        launchState: () => (ctx.launchState ? ctx.launchState() : {}), stopEngine: () => ctx.stopEngine && ctx.stopEngine(),
        attachEngine: (info) => ctx.attachEngine(info), detachEngine: (o) => (ctx.detachEngine ? ctx.detachEngine(o) : false),
        allowLaunch: (binary, config) => { if (ctx.allowLaunchBinary) ctx.allowLaunchBinary(binary, config); },
        idleMs: () => (Number(settings().takeoverIdleMinutes) > 0 ? Number(settings().takeoverIdleMinutes) : 30) * 60 * 1000,
    });
    ctx.onShutdown(() => takeover.stop());
    // the dashboard's own engine holds its cards for the runners (queue_lanes row `chat`, lib/takeover.js createChatHold)
    const chatHold = takeoverModel.createChatHold(state.queue(), { log: (m) => console.warn(m) });
    ctx.hook('launch.started', (info) => chatHold.started(info));
    ctx.hook('launch.stopped', () => chatHold.stopped());
    ctx.onStart(() => {
        const ls0 = (ctx.launchState && ctx.launchState()) || {};
        chatHold.clearStale(!!ls0.ownServer, { relaunch: !!ls0.relaunch });
        try { takeover.reattach(); } catch (err) { console.warn(`[takeover] reattach: ${err.message}`); }
    });
    // EVERY LANE (12-09, Kyle: "all lanes should always be visible there"): the take-over's records, then every other lane of
    // the queue with its state and the actions that give it back or hold it (lib/lanelist.js)
    let labLaneManager = null;   // set below once the Lab manager's lane manager exists
    ctx.hook('launch.lanes', () => {
        let recs = [];
        try { recs = takeover.records(); } catch (err) { console.warn(`[takeover] ${err.message}`); }
        try {
            const qs = state.queue();
            const pending = {};
            try { for (const r of qs.open().prepare("SELECT lane, count(*) n FROM queue_items WHERE status='pending' GROUP BY lane").all()) pending[r.lane] = r.n; } catch { /* none */ }
            recs = recs.concat(require('./lib/lanelist').laneRecords({ shown: recs, lanes: qs.lanes(), q: queue.read(), lab: labLaneManager ? labLaneManager.state() : null, launch: (ctx.launchState && ctx.launchState()) || {}, pending, experimentOf: require('./lib/itemexperiment').experimentOf }));
        } catch (err) { console.warn(`[lanes] ${err.message}`); }
        return recs;
    });
    // the Lanes list's "Stop Chat's engine" (the dashboard's own model; its card goes back to the tests)
    ctx.route({ method: 'POST', path: '/api/lanes/chat/stop', handle: async (req, res) => {
        try { if (ctx.stopEngine) await ctx.stopEngine(); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true })); }
        catch (err) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, reason: err.message })); }
    } });
    ctx.hook('telemetry.tick', (args) => lanes.telemetryTick(args));
    ctx.hook('slots.finished', (args) => lanes.slotsFinished(args));
    // the core's Simple launcher (2026-12-02): scored runs on each profile's catalog row, by this plugin's config identity
    // (lib/testedprofiles.js); answered from a cache built in the background
    const testedProfiles = require('./lib/testedprofiles').createTestedProfiles({
        identityOf: (command) => require('./lib/configid').identityOfSpec({ launch: command }),
        index: () => require('./lib/configid').scoredIndex(),
        log: (m) => console.warn(`[bench] ${m}`),
    });
    ctx.hook('launch.testedProfiles', (profiles) => testedProfiles.answer(profiles));
    ctx.onStart(() => lanes.start());
    ctx.onShutdown(() => lanes.stop());

    // The page (plugins/bench/ui, moved from the core's ui/ and index.html 2026-11-26):
    //  - the Results tab (`models` inside the app, #results in the URL): its button, its view, its route words
    //    (ui/routes.js, read before script.js reads the URL) and ui/models/index.js, which draws it
    //  - the live chat's reducer (window.LiveChatModel, shared with lib/livechat.js), the lab blog editor's link in
    //    the top bar, and the launcher's model and profile pickers (ranked by the Results catalog; without this plugin
    //    the launcher keeps its plain selects)
    //  - the Bench tab: its button, its view, ui/bench/bench.js (llama-bench, the launch sweep, manual run lines, the
    //    public suites, the sub-tabs), codebench's card (ui/benchmarks/index.js) and the suites' board
    //    (ui/leaderboards/index.js); its route words are in ui/routes.js too
    const ui = (rel) => require('fs').readFileSync(path.join(__dirname, rel), 'utf-8').trim();
    // THE REDESIGN (2026-11-29): the Bench tab's two jobs are two tabs -- Lab (quality runs: codebench's Live / Queue / Runs,
    // New run, Auto-queue rules) and Speed (llama-bench, the launch sweep, their results) -- and Results gains Experiments,
    // Public suites, the Leaderboard by config and the official grid (the Official tab, 11-28, folded in). Old #bench/...
    // and #official links redirect (ui/routes.js).
    ctx.tab({ id: 'lab', label: 'Lab', order: 10, icon: ui('ui/lab/icon.svg'), html: 'ui/lab/view.html',
              early: 'ui/routes.js', modules: ['ui/benchmarks/index.js', 'ui/official/queue.js'] });
    ctx.tab({ id: 'models', label: 'Results', order: 20, icon: ui('ui/models/icon.svg'), html: 'ui/models/view.html',
              modules: ['ui/models/index.js', 'ui/results/pages.js', 'ui/official/index.js', 'ui/official/rows.js'] });
    ctx.tab({ id: 'speed', label: 'Speed', order: 30, icon: ui('ui/speed/icon.svg'), html: 'ui/speed/view.html',
              scripts: 'ui/bench/bench.js', modules: ['ui/leaderboards/index.js'] });
    ctx.page({ scripts: ['ui/livechat/model.js', 'ui/bench/postslink.js'], modules: ['ui/modelpicker/index.js', 'ui/profilepicker/rank.js', 'ui/livechat/monitor.js'] });

    // Routes (moved from server4.js a cluster at a time)
    require('./routes/posts')(ctx);
    require('./routes/sweeps')(ctx, llamaBench);
    require('./routes/llamabench')(ctx, llamaBench);
    require('./routes/queue')(ctx, state, takeover);
    require('./routes/models')(ctx, state);
    require('./routes/official')(ctx, state);
    require('./routes/experiments')(ctx, state);   // the Experiments page's registry and grids (2026-12-03)
    require('./routes/codebench')(ctx, state, lanes);
    require('./routes/lanes')(ctx, lanes);
    // THE LAB MANAGER (2026-12-04, lib/labmanager.js): the lab's one long agent chat (a pinned chat of the core's agent
    // chats), its thread, the lane feed's inbox + catch-up, its controls (yolo, check-in) and its questions for Kyle.
    // Off unless dashboard.config.json labManager.dir names its folder (and the core offers agent chats).
    if (typeof ctx.agentChats === 'function') {
        const chats = ctx.agentChats();
        const laneMgrLib = require('./lib/lanemanager');
        let lm = null;
        const laneManager = laneMgrLib.createLaneManager({
            config: () => (ctx.config() || {}).labManager || {},
            queue: state.queue(),
            readQueue: () => queue.read(),
            launchState: () => (ctx.launchState ? ctx.launchState() : {}),
            startProfile: laneMgrLib.createLoopbackStarter({ logsDir: ctx.logsDir, loopback: () => ctx.loopback() }),
            stopEngine: () => (ctx.stopEngine ? ctx.stopEngine() : Promise.resolve()),
            // a check-in: Kyle's messages left for it first (their prelude carries the lane events), else the wake-up
            deliver: async () => { const r = chats.ready ? await chats.ready('lab') : null; return r && r.delivered ? r : (lm ? lm.deliverNow() : { delivered: false, reason: 'not ready' }); },
            isBusy: async () => { const st = await chats.live('lab'); return !!(st && st.busy); },
            abortTurn: () => (chats.abort ? chats.abort('lab') : Promise.resolve()),
            // Kyle's own switch to local (12-08): his queued messages go once the model is up (else the unread events), the
            // chat's agent (the card stays only while it is on local), a line in the chat when the card waits or goes back
            onReady: async () => { const r = chats.ready ? await chats.ready('lab') : { delivered: false }; return r && r.delivered ? r : (lm ? lm.deliverNow() : r); },
            chatBackend: () => (chats.backend ? chats.backend('lab') : Promise.resolve(null)),
            note: (text) => { if (chats.note) chats.note('lab', text).catch(() => {}); },
            // take over now (Kyle 12-08 evening), the chat's live status line, one record per borrow, what it did
            takeover,
            onStatus: () => { if (chats.refresh) chats.refresh('lab').catch(() => {}); },
            borrowLog: (rec) => { if (lm) lm.logBorrow(rec); },
            summarize: (since) => (lm ? lm.summarize(since) : null),
            wantModel: () => (lm ? lm.wantModel() : null),
            log: (m) => console.log(m),
        });
        lm = require('./lib/labmanager').createLabManager({
            config: ctx.config, saveConfig: (c) => ctx.updateConfig('labManager', c), chats,
            logsDir: ctx.logsDir, pushNotify: ctx.pushNotify, laneManager, log: (m) => console.log(`[lab] ${m}`),
        });
        chats.pin(lm.KEY, lm.def);
        labLaneManager = laneManager;
        ctx.onStart(() => laneManager.recover());
        ctx.onShutdown(() => laneManager.stop());
        ctx.timer('lab-manager-inbox', 30000, () => lm.tick());
        require('./routes/labmanager')(ctx, lm);
    }
    require('./routes/takeover')(ctx, takeover);

    const identity = createIdentity({ harnessDir: () => process.env.CODEBENCH_HARNESS || path.join(codebenchRoot(), 'harness'), warn: ctx.log.warn });
    ctx.hook('requests.identity', (binary) => identity.forBinary(binary));
};
