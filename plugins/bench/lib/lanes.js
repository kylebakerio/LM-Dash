'use strict';
// THE QUEUE'S LANES, LIVE (moved from server4.js 2026-11-26; each piece's history is in its comments). Every GPU queue
// lane (codebench tools/queue_runner.py: local-gpu plus one lane per card or remote machine) runs its own record-proxy
// with its own tap port, published in queue_lanes.runtime_json. From those taps and each lane's engine this keeps:
//   - each lane's live record for the core's Monitor, sidebar and Live strip (the monitor.lanes hook): its card, engine,
//     phase and rates (tap meter + engine sample, lib/lanetps.js laneRates) and the task its battery is on
//   - the live chat (lib/livechat.js relays: the default one on liveChatTapPort for the local-gpu lane, one per other
//     lane's tap; dialled only while a client watches or the lanes are being read)
//   - a Monitor row per finished lane request (LANE_COMPLETION) and that request's telemetry series (lib/reqsamples.js,
//     appended once per telemetry tick: the telemetry.tick hook)
//   - per-task prefill / gen t/s for the Live view (lib/tps.js: the tap's exact timings, else the /slots poll's, else
//     the request log over the task's window)
//   - the public live snapshot (logs/public-live.json and logs/public-api/, every 3 s)
// createLanes(ctx, state) -> { lanes(args), telemetryTick(args), slotsFinished(args), codebenchTps(l), relayForBattery(dir),
//                              start(), stop() }
const fs = require('fs');
const path = require('path');
const core = require('./core');

function createLanes(ctx, state) {
    const tpsModel = core.lib('tps');
    const laneTps = core.lib('lanetps');
    const laneProcs = core.lib('procs');
    const topologyModel = core.lib('topology');
    const reqSamples = core.lib('reqsamples');
    const { isRealThermal } = core.lib('telemetry');
    const { createEngineSampler, engineAt } = core.lib('enginesampler');
    const benchDb = () => core.lib('db');
    const codebenchModel = require('./codebench');
    const livechatModel = require('./livechat');
    const publicData = require('./publicdata');
    const publicLive = require('./publiclive');
    const liveTokens = require('./livetokens');
    const queue = require('./queuestate').createQueueState({ dbPath: () => benchDb().DB_PATH });
    const laneInfo = () => queue.read();
    const { experimentOf } = require('./itemexperiment');   // the experiment of a running item (the registry's feeder prefixes / arms): shown by the Monitor, the Live strip and the Lanes list
    const external = () => ctx.externalServer();
    const stats = () => { const t = ctx.telemetry(); return t && t.stats; };

    // The lanes are wanted while the core reads them (each telemetry tick, the lanes tick, GET /api/lanes/live) or the
    // public snapshot does: relays and the engine sampler let go LANES_WANT_MS after the last read.
    const LANES_WANT_MS = 30000;
    let askedAt = 0;

    // --- PER-TASK T/S (lib/tps.js) ---
    // Every finished request's prefill/gen numbers go to the accumulator of the task running when it ended: exact
    // llama-server timings from the tap while the live-chat relay has it dialled, else the /slots poll's `finished`
    // request (slotsFinished) -- one source per request, never both. In memory, so a page reload keeps it and a
    // dashboard restart does not; tasks with nothing here fall back to the request log over their time window
    // (dbTaskTps), cached TPS_DB_TTL_MS because queue-launched servers' rows only arrive when codebench's
    // db-import-llama-logs.py runs.
    const taskTps = tpsModel.createBook();
    const TPS_DB_TTL_MS = 60000;
    const tpsDbCache = new Map();   // task key -> { at, val }
    // Only a battery whose agent talks to the local server (`llama-local/...`) owns its requests: a cloud battery
    // (claude/haiku) can run beside it, and adoption shows the NEWEST battery, which may be the cloud one -- then the
    // local battery is looked up on its own (scan cached 10 s).
    const isLocalBattery = (l) => !!(l && l.battery && l.battery.config && /^llama-local\//.test(l.battery.config.model || ''));
    let localLiveCache = { at: 0, l: null };
    function localBatteryLive() {
        const l = codebenchModel.live({ maxAgeMs: Infinity });   // the cached transcript tail is fine: only the labels are needed
        if (isLocalBattery(l)) return l;
        if (Date.now() - localLiveCache.at < 10000) return localLiveCache.l;
        let other = null;
        try {
            const rec = codebenchModel.scanBatteries().find((r) => r.adoptable && /^llama-local\//.test((r.battery && r.battery.model) || ''));
            other = rec ? codebenchModel.adoptedLive(rec) : null;
        } catch { other = null; }
        localLiveCache = { at: Date.now(), l: other };
        return other;
    }
    function runningTaskKey() {
        if (laneInfo().running['local-gpu']) return laneTaskKey('local-gpu');   // the default tap / external server is the local-gpu lane's
        const l = localBatteryLive();
        const c = l && l.running ? l.current : null;
        return c && l.battery && l.battery.name ? tpsModel.taskKey(l.battery.name, c.task, c.run) : null;
    }
    const isoSec = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');   // `completed_at` is stored without ms
    function dbTaskTps(key, windowFn) {
        const hit = tpsDbCache.get(key);
        if (hit && Date.now() - hit.at < TPS_DB_TTL_MS) return hit.val;
        let val = null;
        const w = windowFn();
        if (w && w.from && w.to >= w.from) {
            const rows = benchDb().requestsBetween(isoSec(w.from - 1000), isoSec(w.to + 5000));
            val = rows ? tpsModel.fromRows(tpsModel.rowsForModel(rows, w.modelPath)) : null;
        }
        tpsDbCache.set(key, { at: Date.now(), val });
        if (tpsDbCache.size > 500) tpsDbCache.delete(tpsDbCache.keys().next().value);
        return val;
    }
    // A finished task's window and server, from its result JSON: manifest.started_at + run.wall_s.
    function resultWindow(outDir, task, run) {
        if (!outDir) return null;
        const f = path.join(outDir, run > 1 ? `${task}__r${run}.json` : `${task}.json`);
        try {
            const d = JSON.parse(fs.readFileSync(f, 'utf-8'));
            const wall = Number(d.run && d.run.wall_s) || 0;
            const from = Date.parse((d.manifest || {}).started_at) || (fs.statSync(f).mtimeMs - wall * 1000);
            return { from, to: from + wall * 1000, modelPath: (d.server || {}).model_path || null };
        } catch { return null; }
    }
    // {"task#run": {pp, gen, n, src, ...} | null} for the battery in `l` (codebenchModel.live()).
    function codebenchTps(l) {
        if (!l || !l.battery || !l.battery.name || !isLocalBattery(l)) return null;   // a cloud battery's requests never reach this server
        const name = l.battery.name, out = {};
        const one = (task, run, windowFn) => {
            const key = tpsModel.taskKey(name, task, run);
            out[`${task}#${run || 1}`] = taskTps.get(key) || dbTaskTps(key, windowFn);
        };
        const c = l.running ? l.current : null;
        for (const t of l.tasks || []) {
            if (t.status === 'running' || (c && t.task === c.task && (t.run || 1) === (c.run || 1))) continue;
            one(t.task, t.run, () => resultWindow(l.outDir || l.battery.out, t.task, t.run || 1));
        }
        if (c) one(c.task, c.run, () => {
            if (!c.startedAt) return null;
            // The running task's server: the external one only for the local-gpu lane; another lane's from a finished
            // task of the same battery. Unknown -> no window (a null model filter would mix in every lane's requests).
            const lane = laneOfBattery(name);
            let modelPath = null;
            const ext = external();
            if (!lane || lane === 'local-gpu') modelPath = ext && ext.modelPath;
            else for (const t of l.tasks || []) {
                if (t.status === 'running') continue;
                const w = resultWindow(l.outDir || l.battery.out, t.task, t.run || 1);
                if (w && w.modelPath) { modelPath = w.modelPath; break; }
            }
            return modelPath ? { from: c.startedAt, to: Date.now(), modelPath } : null;
        });
        return out;
    }

    // --- LIVE CHAT per GPU lane (2026-09-30) ---
    // /api/livechat?battery=<dir> dials the tap of that battery's lane; without ?battery= (or for local-gpu) it is the
    // default relay below.
    function laneOfBattery(dir) {
        if (!dir) return null;
        for (const [lane, r] of Object.entries(laneInfo().running)) if (r.label === dir) return lane;
        try {
            const Database = require('better-sqlite3');
            const ro = new Database(benchDb().DB_PATH, { readonly: true, fileMustExist: true });
            try { const r = ro.prepare('SELECT lane FROM queue_items WHERE label=? ORDER BY id DESC LIMIT 1').get(dir); return r ? r.lane : null; } finally { ro.close(); }
        } catch { return null; }
    }
    // The task key of the battery a lane is running now (2026-10-01: with two GPU lanes the NEWEST local battery is not
    // necessarily the one a tap's request came from).
    function laneTaskKey(lane) {
        const l = laneBatteryLive(lane);
        const c = l && l.running ? l.current : null;
        return c && l.battery && l.battery.name ? tpsModel.taskKey(l.battery.name, c.task, c.run) : null;
    }
    // The battery a lane is running now, as lib/codebench.js's live state (null: fall back to the old guess).
    function laneBatteryLive(lane) {
        const r = laneInfo().running[lane];
        if (!r || !r.label) return null;
        try { const rec = codebenchModel.scanBatteries().find((x) => x.dir === r.label); return rec ? codebenchModel.adoptedLive(rec) : null; } catch { return null; }
    }
    function chatCtx(l) {
        const c = l && l.current;
        const cfg = l && l.battery && l.battery.config ? l.battery.config : {};
        return {
            battery: l && l.running && l.battery ? l.battery.name : null,
            runner: cfg.runner || null, scaffold: cfg.scaffold || null, agentModel: cfg.model || null,
            task: c ? c.task : null, run: c ? c.run : null, of: c ? c.of : null, index: c ? c.index : null, total: c ? c.total : null,
            taskStartedAt: c ? c.startedAt || null : null, capS: c ? c.cap_s || null : null,   // how far into its task (12-09)
            done: l ? l.done : null, planned: l ? l.total : null,
        };
    }
    const laneRelays = new Map();   // tap port -> relay, for lanes other than the default tap
    // --- PER-REQUEST SAMPLES FOR EVERY LANE (lib/reqsamples.js, 2026-10-22) ---
    // Each lane request gets a series: its tap frames open and close it, every telemetry tick appends the lane's live
    // record (telemetryTick), and the core's store keeps them in the database (ctx.requestSamples).
    const laneRequests = reqSamples.createRecorder();
    const defaultTapPort = () => { const p = (ctx.config() || {}).liveChatTapPort; return Number.isInteger(p) && p > 0 ? p : livechatModel.DEFAULT_TAP_PORT; };
    // The queue lane the default tap belongs to: the one running an item with that tap port, or null.
    function defaultTapLane() {
        const info = laneInfo();
        return Object.keys(info.running).find((l) => info.taps[l] === defaultTapPort()) || null;
    }
    // What a lane request's series is labelled with when it starts or ends: its queue item and engine, and its cards' readings.
    function laneRequestCtx(lane) {
        const item = laneInfo().running[lane] || {};
        const eng = laneEngine.get(lane);
        return { itemId: item.id ?? null, label: item.label || null, engine: (eng && eng.engine) || null, devices: laneDeviceReadings(lane, stats()) };
    }
    // One frame from a lane's record-proxy tap, either relay kind: the lane's meter, its request series, and on an edge
    // (a request sent, its first token, its end: lib/lanetps.js feed) the core's lanes push, not on the next 1 s tick.
    function onLaneTapEvent(lane, port, ev) {
        const now = Date.now();
        const edge = laneMeter(port).feed(ev, now);
        if (lane && ev && ev.type === 'request') laneRequests.begin(lane, ev, laneRequestCtx(lane), now);
        if (edge) ctx.lanesChanged();
    }
    // One lib/lanetps.js meter per tap port, fed by that port's relay (onEvent) -- the same single tap connection the
    // live chat uses, so watching the chat and the combined t/s never dial a tap twice.
    const laneMeters = new Map();
    function laneMeter(port) {
        if (!laneMeters.has(port)) laneMeters.set(port, laneTps.createLaneMeter());
        return laneMeters.get(port);
    }
    function relayForLane(lane) {
        const port = lane ? laneInfo().taps[lane] : null;
        if (!port || port === defaultTapPort()) return liveChat;
        if (!laneRelays.has(port)) {
            laneRelays.set(port, livechatModel.createRelay({
                port, log: (m) => console.log(`[${lane}] ${m}`),
                onEvent: (ev) => onLaneTapEvent(lane, port, ev),
                onEnd: (ev) => { taskTps.addTimings(laneTaskKey(lane), ev.timings, 'tap'); broadcastLaneCompletion(lane, ev); },
                getCtx: () => { const l = laneBatteryLive(lane); return { model: null, lane, ...chatCtx(l) }; },
            }));
        }
        return laneRelays.get(port);
    }
    function relayForBattery(dir) {
        const lane = laneOfBattery(dir);
        return lane && lane !== 'local-gpu' ? relayForLane(lane) : liveChat;
    }
    // --- LIVE CHAT (lib/livechat.js), the default relay: the local-gpu lane's tap ---
    // Labels for the chat header: which battery/task is running (lib/codebench.js's live state, throttled there) and
    // which model the external server has loaded.
    const liveChat = livechatModel.createRelay({
        port: () => defaultTapPort(),   // dashboard.config.json `liveChatTapPort`, read per dial
        log: (m) => console.log(m),
        onEvent: (ev) => onLaneTapEvent(defaultTapLane(), defaultTapPort(), ev),   // the local-gpu lane's meter (lib/lanetps.js) and request series
        onEnd: (ev) => {
            taskTps.addTimings(runningTaskKey(), ev.timings, 'tap');
            // Monitor row for the default tap's lane (the queue's local-gpu lane), when a queue item is what is running there.
            { const dl = defaultTapLane(); if (dl) broadcastLaneCompletion(dl, ev); }
            // The live prefill card for an external server: each finished request's exact prefill rate.
            ctx.externalPrefill(ev.timings || {});
        },
        getCtx: () => {
            const l = laneBatteryLive('local-gpu') || localBatteryLive();   // this tap carries the local-gpu lane's server
            const c = l && l.current;
            const ext = external();
            return {
                model: (ext && ext.model) || null,
                battery: l && l.running && l.battery ? l.battery.name : null,
                runner: l && l.battery && l.battery.config ? l.battery.config.runner || null : null,
                scaffold: l && l.battery && l.battery.config ? l.battery.config.scaffold || null : null,   // pi: none | sol-pi
                agentModel: l && l.battery && l.battery.config ? l.battery.config.model || null : null,
                task: c ? c.task : null, run: c ? c.run : null, of: c ? c.of : null, index: c ? c.index : null, total: c ? c.total : null,
                done: l ? l.done : null, planned: l ? l.total : null,
            };
        },
    });

    // --- EACH LANE'S LIVE RECORD (2026-10-01; the core combines them with its own server's, 2026-11-26) ---
    // A local lane = one whose runtime_json publishes a tap_port and that has a queue item running. Taps are dialled
    // only while the lanes are read (askedAt within LANES_WANT_MS); the non-default relays are released after that
    // (setWanted(false) -> they linger livechat's LINGER_MS, then hang up unless a chat viewer holds them). The default
    // relay is kept wanted whenever an external server is up (the 1 s timer below).
    const lanesWanted = new Set();            // non-default relays this feature wanted
    const laneItemSeen = new Map();           // lane -> running item id its meter was last reset for
    const laneEngine = new Map();             // lane -> { itemId, engine, port, at } from /props (async, once per item)
    // Ports each lane's process tree listens on (lib/laneprocs.js), refreshed in the background every 15 s while lanes
    // are being read: a `shell` item serves wherever its script says, not on the lane's runtime server_port. Same
    // snapshot: the PCI buses each lane holds VRAM on, which names the card for a lane whose runtime_json has no `gpu`.
    let lanePortsMap = new Map(), laneGpusMap = new Map(), lanePortsAt = 0, lanePortsBusy = false;
    function refreshLanePorts() {
        if (lanePortsBusy || Date.now() - lanePortsAt < 15000) return;
        lanePortsBusy = true;
        laneProcs.laneSnapshot().then((r) => { lanePortsMap = r.ports; laneGpusMap = r.gpus; lanePortsAt = Date.now(); })
            .catch(() => {}).finally(() => { lanePortsBusy = false; });
    }
    // The telemetry readings of the cards a lane's processes hold VRAM on; [] for a lane on another machine or before
    // the first process snapshot.
    function laneGpus(lane, st) {
        const buses = laneGpusMap.get(lane) || [];
        const gpus = (st && st.gpus) || [];
        const norm = (b) => String(b || '').toLowerCase().replace(/^[0-9a-f]{4,8}:(?=[0-9a-f]{2}:)/, '');
        return buses.map((b) => gpus.find((x) => (x.host || 'local') === 'local' && norm(x.pci) === b)).filter(Boolean);
    }
    // The same, as a chart sample's `devices` (lib/telemetry.js sampleFromRecord's shape; VRAM in GB).
    function laneDeviceReadings(lane, st) {
        return laneGpus(lane, st).map((g) => ({ id: g.card || g.pci || null, label: g.label || topologyModel.shortName(g.gpu_name), host: 'local',
            util: g.gpu_util ?? null, pwr: g.gpu_pwr ?? null, temp: g.gpu_temp ?? null,
            vram: g.vram_used != null ? +(g.vram_used / 1024).toFixed(2) : null, thermal: isRealThermal(g) }));
    }
    // The card(s) a lane is on, in words; null if unknown. Where its processes hold VRAM wins (a lane can be pointed at
    // another card); before the first process snapshot, and for a lane on another machine, it is what the lane's device
    // list resolves to on this machine, or the card name its runner published (lib/topology.js laneCards).
    function laneCardName(lane, runtime) {
        const names = laneGpus(lane, stats()).map((g) => g.label || topologyModel.shortName(g.gpu_name)).filter(Boolean);
        if (names.length) return laneTps.joinCardLabels(names);
        try { return topologyModel.laneCards(lane, runtime, ctx.topology()).label; } catch { return null; }
    }
    function probeLaneEngine(lane, itemId, runtime) {
        refreshLanePorts();
        const hit = laneEngine.get(lane);
        if (hit && hit.itemId === itemId && (hit.engine || Date.now() - hit.at < 30000)) return hit;
        laneEngine.set(lane, { itemId, engine: hit && hit.itemId === itemId ? hit.engine : null, port: hit && hit.itemId === itemId ? hit.port : null, at: Date.now() });
        // The lane's own server_port first; then every port its process tree holds (minus the tap and proxy).
        const own = Number(runtime.server_port) || Number(runtime.proxy_port) || null;
        const skip = new Set([Number(runtime.tap_port), Number(runtime.proxy_port)].filter(Boolean));
        const candidates = [own, ...(lanePortsMap.get(lane) || []).filter((p) => !skip.has(p) && p !== own)].filter(Boolean);
        const mapReady = lanePortsAt > 0;
        (async () => {
            for (const port of candidates) {
                const e = await engineAt(port);
                if (e) { laneEngine.set(lane, { itemId, engine: e, port, at: Date.now() }); return; }
            }
            // Nothing yet. If the process-port map hadn't loaded (first read after a restart), retry on the next read
            // instead of waiting out the 30 s back-off.
            const cur = laneEngine.get(lane);
            if (!mapReady && cur && cur.itemId === itemId && !cur.engine) cur.at = 0;
        })().catch(() => { /* loading / gone: label without engine, retried in 30 s */ });
        return laneEngine.get(lane);
    }
    // Exact live rates from each lane's engine (lib/enginesampler.js), while the lanes are wanted.
    const sampler = createEngineSampler({ wanted: () => Date.now() - askedAt <= LANES_WANT_MS, onPhase: () => ctx.lanesChanged() });
    // The task a lane's battery is on (a results scan; 5 s is plenty).
    const laneTaskCache = new Map();   // lane -> { at, itemId, ctx }
    function laneTaskCtx(lane, itemId) {
        const hit = laneTaskCache.get(lane);
        if (hit && hit.itemId === itemId && Date.now() - hit.at < 5000) return hit.ctx;
        let c = null;
        try { c = chatCtx(laneBatteryLive(lane)); } catch { c = null; }
        laneTaskCache.set(lane, { at: Date.now(), itemId, ctx: c });
        return c;
    }
    let lastLanes = [];
    // The monitor.lanes answer: one record per busy local lane. Reading them keeps their relays and sampler going.
    function lanes() {
        const now = Date.now();
        askedAt = now;
        // One snapshot for the whole answer (12-10: "Cannot read properties of undefined (reading 'id')"): laneInfo() is the state's
        // cache object, and any laneInfo() call below (relayForLane, laneBatteryLive...) replaces its running / taps in place once
        // its 5 s are up -- or empties them when the database is busy -- so a lane listed busy above could read as idle below.
        const info = { ...laneInfo() };
        const local = laneTps.busyLocalLanes(info).filter((lane) => info.running[lane]);
        const keep = new Set();
        const release = () => { for (const r of lanesWanted) if (!keep.has(r)) { r.setWanted(false); lanesWanted.delete(r); } };
        const targets = [];
        const out = local.map((lane) => {
            const item = info.running[lane], runtime = info.runtimes[lane] || {};
            const relay = relayForLane(lane);
            relay.setWanted(true);
            if (relay !== liveChat) { lanesWanted.add(relay); keep.add(relay); }
            const meter = laneMeter(info.taps[lane]);
            if (laneItemSeen.has(lane) && laneItemSeen.get(lane) !== item.id) { meter.reset(); sampler.forget(lane); }
            laneItemSeen.set(lane, item.id);
            // Where the lane's VRAM actually is wins over the lane's declared gpu; the declared one / the item label are
            // the fallback before the first process snapshot.
            const gpu = laneCardName(lane, runtime) || laneTps.gpuShort(runtime, item.label, lane);
            const probed = probeLaneEngine(lane, item.id, runtime) || {};
            const engine = probed.engine || null;
            targets.push({ lane, itemId: item.id, port: probed.port || Number(runtime.server_port) || null, engine });
            const c = laneTaskCtx(lane, item.id) || {};
            return { lane, label: engine ? `${gpu} ${engine}` : gpu, gpu, engine, item: item.label || null, experiment: experimentOf(item), model: item.model || null,
                enginePort: probed.port || null, ports: lanePortsMap.get(lane) || [],
                tap: info.taps[lane], connected: relay.connected(), ...laneTps.laneRates(meter.rates(now), sampler.sample(lane), now),
                runner: c.runner || null, task: c.task || null, index: c.index ?? null, total: c.total ?? null, taskStartedAt: c.taskStartedAt || null, capS: c.capS || null };
        });
        sampler.setTargets(targets);
        release();   // a lane that finished its item since the last read
        lastLanes = out;
        return out;
    }

    // One finished response on a lane's server -> a Monitor row. The queue's servers are not the dashboard's child, so
    // its own request log never sees them; the tap's `end` event carries the engine's own timings. The row carries
    // `runId` (rec:<item label>:<tap id>, lib/reqsamples.js), under which its sample series is kept for
    // GET /api/logs/samples, and a small `detail` for the expand modal. The end the tap replays on (re)connect -- every
    // dashboard restart -- is not a second row: one already kept is not broadcast again.
    function broadcastLaneCompletion(lane, ev) {
        try {
            const t = ev && ev.timings;
            const store = ctx.requestSamples;
            const rec = laneRequests.end(lane, ev, laneRequestCtx(lane), Date.now());   // closes its series either way
            if (!t || !(Number(t.predicted_n) > 0 || Number(t.prompt_n) > 0)) return;
            if (rec) {
                const kept = store.identity(rec.runId, rec.tStart, rec.itemId);
                if (kept === 'same' && !rec.live) return;
                if (kept === 'other') rec.runId = `${rec.runId}@${rec.itemId ?? rec.tStart}`;   // a queue label run again: its seq restarted
                store.put(rec);
            }
            const item = laneInfo().running[lane] || {};
            const label = (lastLanes.find((l) => l.lane === lane) || {}).label || lane;
            const n = (v) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);
            ctx.broadcastLaneCompletion({
                runId: rec ? rec.runId : null,
                timestamp: rec ? rec.completedAt : Date.now(), lane, server: label, model: item.label || lane, side: !!ev.side,
                promptTokens: n(t.prompt_n), promptTps: n(t.prompt_per_second), genTokens: n(t.predicted_n), genTps: n(t.predicted_per_second),
                wallTime: ((n(t.prompt_ms) || 0) + (n(t.predicted_ms) || 0)) / 1000 || null,
                draftAccepted: n(t.draft_n_accepted), draftGenerated: n(t.draft_n),
                draftAcceptRate: Number(t.draft_n) > 0 ? Number(t.draft_n_accepted || 0) / Number(t.draft_n) : null,
                detail: { lane, server: label, item: item.label || null, itemId: item.id ?? null, engine: rec ? rec.engine : null,
                    cacheTokens: n(t.cache_n), promptMs: n(t.prompt_ms), genMs: n(t.predicted_ms) },
            });
        } catch (e) { /* a Monitor row is best-effort */ }
    }

    // The telemetry.tick hook: every open lane request's series takes this tick's record of its lane.
    function telemetryTick({ lanes: records = [], stats: st = null, now = Date.now() } = {}) {
        try { laneRequests.tick(records, (lane) => laneDeviceReadings(lane, st), now); } catch { /* best-effort */ }
    }
    // The slots.finished hook: a request the /slots poll saw finish on the external server goes to the task running
    // there -- unless the default relay has the tap, whose exact timings already counted it.
    function slotsFinished({ finished } = {}) {
        if (finished && !liveChat.connected()) taskTps.addRates(runningTaskKey(), { genTokens: finished.genTokens, genTps: finished.genTps }, 'slots');
    }

    // --- PUBLIC LIVE SNAPSHOT (the public site's server.js and the public site's live_server.py read it; 2026-10-02) ---
    // The public site never calls the dashboard. This writes logs/public-live.json every 3 s: each busy lane's card,
    // engine, phase and live rates, and each running battery's label, current task NAME and progress. Nothing else: no
    // ports, paths, commands, prompts or transcripts (and the public side scrubs it again through lib/publicdata.js).
    // 2026-10-22, the static site (the public site's STATIC-ARCHITECTURE.md): the same tick also writes the public API's answers
    // into logs/public-api/ (lib/publiclive.js: live.json, running.json, stats.json), which the public site's live_server.py serves
    // as they are. 2026-10-07: `items` -- battery -> the running queue item's QUESTION and its tally (passed / failed /
    // excluded / remaining); the item's notes, launch command and paths are never read into this file.
    const PUBLIC_LIVE_FILE = path.join(core.ROOT_DIR, 'logs', 'public-live.json');
    const PUBLIC_API_DIR = path.join(core.ROOT_DIR, 'logs', 'public-api');                  // the public site's live_server.py's LIVE_DIR
    // the public site's deployed-state file (its publish-static.js writes it): dashboard.config.json bench.publicDeployedFile
    // (since the site left this plugin, 2026-11-27; "~/" = the home folder), or $PUBLIC_DEPLOYED_FILE; none = never deployed
    const publicDeployedPath = () => {
        const f = ((ctx.config && ctx.config()) || {}).bench?.publicDeployedFile || process.env.PUBLIC_DEPLOYED_FILE || null;
        if (!f || typeof f !== 'string') return null;
        return f.startsWith('~/') ? path.join(require('os').homedir(), f.slice(2)) : f;
    };
    // battery dir -> model display name, from the Models catalog's prebuilt answer: peek() never starts a build.
    let publicNames = { etag: null, map: {} };
    function publicBatteryNames() {
        const e = state.catalog().peek();
        if (e && e.etag !== publicNames.etag) {
            try { publicNames = { etag: e.etag, map: publicLive.batteryModels(JSON.parse(e.body.toString('utf-8'))) }; } catch { /* keep the last map */ }
        }
        return publicNames.map;
    }
    let publicDeployed = { mtimeMs: -1, value: null };
    function publicDeployedRecord() {
        let st = null;
        const PUBLIC_DEPLOYED = publicDeployedPath();
        if (!PUBLIC_DEPLOYED) return null;   // no public site configured
        try { st = fs.statSync(PUBLIC_DEPLOYED); } catch { return null; }   // never deployed
        if (st.mtimeMs !== publicDeployed.mtimeMs) {
            let value = null;
            try { value = JSON.parse(fs.readFileSync(PUBLIC_DEPLOYED, 'utf8')); } catch { /* unreadable: keep the last, look again next tick */ }
            publicDeployed = value ? { mtimeMs: st.mtimeMs, value } : { mtimeMs: -1, value: publicDeployed.value };
        }
        return publicDeployed.value;
    }
    const publicResultCache = new Map();   // result file -> { mtimeMs, status }
    function publicBatteryProgress(r) {
        const tasks = Array.isArray(r.battery && r.battery.tasks) ? r.battery.tasks : [];
        let done = 0, solved = 0, current = null;
        const statuses = [];   // of the finished tasks, for the tally (null: the result file is mid-write)
        for (const t of tasks) {
            const f = path.join(r.path, `${t}.json`);
            let st = null;
            try { st = fs.statSync(f); } catch { if (!current) current = t; continue; }
            done++;
            let hit = publicResultCache.get(f);
            if (!hit || hit.mtimeMs !== st.mtimeMs) {
                let status = null;
                try { status = JSON.parse(fs.readFileSync(f, 'utf8')).status || null; } catch { /* mid-write */ }
                hit = { mtimeMs: st.mtimeMs, status };
                publicResultCache.set(f, hit);
            }
            if (/^pass/.test(hit.status || '')) solved++;
            statuses.push(hit.status);
        }
        return { progress: { task: current, tasks: tasks.length, done, solved }, statuses };
    }
    // LIVE TOKENS (2026-11-29, Kyle: "token counts should update live on running problems"): each running battery's current task
    // also carries its tokens in / out, tool calls and legs so far, as the official grid's running box (lib/officialgrid.js
    // liveGrid) counts them: the earlier legs of a continued attempt (priorLegs over the runs table, as a finished chain is
    // summed; asked again at most once a minute per battery) + the live leg (lib/livetokens.js, only what its transcripts gained
    // since the last tick). Numbers only: lib/publicdata.js liveRunning whitelists them.
    const PRIOR_TTL_MS = 60000;
    const publicPrior = new Map();   // `${dir}|${task}` -> { at, v }
    function publicPriorLegs(dir, task) {
        const k = `${dir}|${task}`, hit = publicPrior.get(k), now = Date.now();
        if (hit && now - hit.at < PRIOR_TTL_MS) return hit.v;
        let v = hit ? hit.v : null;
        try {
            const Database = require('better-sqlite3');
            const ro = new Database(benchDb().DB_PATH, { readonly: true, fileMustExist: true });
            try {
                const envQ = ro.prepare('SELECT env_json FROM queue_items WHERE label = ? ORDER BY id DESC LIMIT 1');
                const envOf = { get: (label) => { try { const row = envQ.get(label); return row ? JSON.parse(row.env_json || '{}') || {} : undefined; } catch { return undefined; } } };
                v = require('./officialgrid').priorLegs(ro, dir, task, envOf);
            } finally { ro.close(); }
        } catch { /* no database: keep the last answer */ }
        publicPrior.set(k, { at: now, v });
        for (const [kk, x] of publicPrior) if (now - x.at > 10 * PRIOR_TTL_MS) publicPrior.delete(kk);   // finished batteries
        return v;
    }
    function publicLiveCounts(r, task) {
        if (!task || !r || !r.path) return null;
        let live = null;
        try { live = liveTokens.taskTotals(path.join(r.path, task)); } catch { live = null; }
        return liveTokens.combine(publicPriorLegs(r.dir, task), live);
    }
    function writePublicSnapshot() {
        try {
            const recs = lanes();   // keeps the lane engine sampler going (the telemetry loop does too)
            const pub = recs.map((l) => ({ lane: l.lane, card: l.gpu, engine: l.engine || null,
                phase: l.phase || 'idle', gen: l.gen || 0, prefill: l.prefill || 0, progress: l.progress ?? null, battery: l.item || null,
                read: l.lastReadTps || 0, readN: l.lastReadN || 0 }));   // the last sizeable prefill, for a card that is generating
            const running = [], items = {};
            for (const r of codebenchModel.scanBatteries()) {
                if (!r.adoptable) continue;
                const b = r.battery || {};
                const { progress, statuses } = publicBatteryProgress(r);
                running.push({ dir: r.dir, runner: b.runner || null, state: r.state, lane: laneOfBattery(r.dir), ...progress, ...(publicLiveCounts(r, progress.task) || {}) });
                let item = null;
                try { item = state.queue().runningFor(r.dir); } catch { item = null; }   // a battery no queue item started: counts only
                items[r.dir] = publicData.liveItem(item, publicData.liveTally(statuses, progress.tasks, { solved: codebenchModel.SOLVED, excluded: codebenchModel.EXCLUDED }));
            }
            const raw = { at: Date.now(), lanes: pub, running, items };
            publicLive.writeAtomic(path.dirname(PUBLIC_LIVE_FILE), { [path.basename(PUBLIC_LIVE_FILE)]: raw });
            publicLive.writeAtomic(PUBLIC_API_DIR, publicLive.apiFiles(raw, { names: publicBatteryNames(), deployed: publicDeployedRecord(), now: raw.at }));
        } catch (e) { /* best-effort: the files age, and the public side reads them as stale / offline */ }
    }

    // --- timers (started when the server listens, stopped on shutdown) ---
    const timers = [];
    function every(ms, fn) { const h = setInterval(() => { try { fn(); } catch { /* best-effort */ } }, ms); if (h.unref) h.unref(); timers.push(h); }
    function start() {
        sampler.start();
        every(3000, writePublicSnapshot);
        // lanes nobody read for LANES_WANT_MS: their relays let go
        every(10000, () => {
            if (!lanesWanted.size || Date.now() - askedAt < LANES_WANT_MS) return;
            for (const r of lanesWanted) r.setWanted(false);
            lanesWanted.clear();
        });
        // the default relay stays wanted while the external server is up (the core's /slots poll sees it)
        every(1000, () => { if (external()) liveChat.setWanted(true); });
        // keepalives for the relays' own SSE watchers (the core pings its status stream on the same 15 s)
        every(15000, () => { liveChat.ping(); for (const r of laneRelays.values()) r.ping(); });
    }
    function stop() { sampler.stop(); for (const h of timers.splice(0)) clearInterval(h); }

    // last(): the records the last lanes() read made, as they are (the Chat tab's take-over list reads them without
    // keeping relays wanted)
    return { lanes, last: () => lastLanes, telemetryTick, slotsFinished, codebenchTps, relayForBattery, start, stop, _laneInfo: laneInfo };
}

module.exports = { createLanes };
