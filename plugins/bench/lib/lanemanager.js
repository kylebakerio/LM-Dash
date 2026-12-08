'use strict';
// LANE MANAGER MODE (2026-12-06; sweeps/lab-manager/DESIGN.md (f)):
// Borrows a designated benchmark GPU lane BETWEEN items (never interrupting a running test) so a local-model Lab
// manager can wake up, run its survey turn, stop its engine cleanly, and return the card before the next benchmark
// item starts.
//
// NO WALL CAP (2026-12-08, Kyle: "No reason to put a ten minute limit on the wake. Let it run as long as it needs
// to."): laneManager.maxMinutes 0 / null = the turn runs to its end (a positive value is still a cap; a missing key
// keeps the old 10-minute default). The model's load has its own timeout (laneManager.readyMinutes, default 15), and a
// turn whose engine went away (stopped / crashed) is aborted, so neither a stuck load nor a dead server holds the card.
//
// Lifecycle:
//   idle -> waiting (queue.holdLane paused_by='lab-manager', stops NEXT item only)
//        -> launching (card free; launches saved profile via dashboard /api/start; ready within readyMinutes)
//        -> running (delivers unseen inbox events and Claude requests, waits for the turn to finish [or a set cap])
//        -> releasing (stops own engine FIRST, then queue.releaseLane) -> idle
//
// Crash safety: recover() runs on dashboard startup and immediately releases any stale paused_by='lab-manager' hold.

const fs = require('fs');
const path = require('path');

const ACTOR = 'lab-manager';
const DEFAULT_DEVICES = { 'local-gpu': ['ROCm0'], 'local-rocm1': ['ROCm1'], 'local-3060': ['CUDA0'] };
const LANE_OPTIONS = [
    ['off', 'off (only while a model is already running)'],
    ['local-rocm1', 'local-rocm1 · XTX #2 (borrow between runs)'],
    ['local-gpu', 'local-gpu · XTX #1 (borrow between runs)'],
];

function jparse(s) {
    try { return JSON.parse(s || '{}') || {}; } catch { return {}; }
}

/** Rewrite a saved profile's config so it targets `devices` on a non-8080 port. */
function adaptProfileConfig(rawCfg, devices) {
    const cfg = { ...(rawCfg || {}) };
    const devs = (Array.isArray(devices) ? devices : []).map(String).filter(Boolean);
    if (devs.length) {
        const share = Math.floor(100 / devs.length);
        cfg.devices = devs.map((id) => ({ id, share }));
        if (typeof cfg.rawCommand === 'string' && cfg.rawCommand.trim()) {
            const devArg = devs.join(',');
            if (/(?:^|\s)(?:-dev|--device)\s+\S+/.test(cfg.rawCommand)) {
                cfg.rawCommand = cfg.rawCommand.replace(/((?:^|\s)(?:-dev|--device)\s+)\S+/, `$1${devArg}`);
            } else {
                cfg.rawCommand = `${cfg.rawCommand.trim()} -dev ${devArg}`;
            }
            if (/--port\s+8080\b/.test(cfg.rawCommand)) {
                cfg.rawCommand = cfg.rawCommand.replace(/--port\s+8080\b/, '--port 8097');
            }
        }
    }
    return cfg;
}

/** Load a named profile from logs/profiles.json and start it via loopback POST /api/start. */
function createLoopbackStarter({ logsDir, loopback, fetchImpl = globalThis.fetch } = {}) {
    return async function startProfile(profileName, devices) {
        const file = path.join(logsDir, 'profiles.json');
        let all;
        try { all = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (err) { return { ok: false, error: `could not read profiles.json: ${err.message}` }; }
        const map = (all && all.profiles && typeof all.profiles === 'object') ? all.profiles : all;
        const entry = map && map[profileName];
        if (!entry) return { ok: false, error: `saved profile not found: ${profileName}` };
        const body = adaptProfileConfig(entry.config || entry, devices);
        const lb = typeof loopback === 'function' ? loopback() : loopback;
        const headers = { 'Content-Type': 'application/json' };
        if (lb && lb.session) headers.Cookie = `mc_session=${lb.session}`;
        const resp = await fetchImpl(`http://127.0.0.1:${lb.port}/api/start`, {
            // origin: a borrow between two queue items is never brought back by a dashboard restart (lib/ownengine.js)
            method: 'POST', headers, body: JSON.stringify({ ...body, origin: 'lane-manager' }), signal: AbortSignal.timeout(30000),
        });
        const text = await resp.text().catch(() => '');
        let j = null;
        try { j = JSON.parse(text); } catch { /* plain text */ }
        if (resp.status >= 200 && resp.status < 300) return { ok: true, response: j };
        return { ok: false, error: (j && (j.error || j.message)) || text.slice(0, 240) || `HTTP ${resp.status}` };
    };
}

function createLaneManager(deps = {}) {
    const {
        config = () => ({}),
        queue,
        readQueue = () => ({ running: {}, runtimes: {} }),
        launchState = () => ({}),
        startProfile,
        stopEngine = async () => {},
        deliver = async () => ({ delivered: false, reason: 'no deliver' }),
        isBusy = async () => false,
        abortTurn = async () => {},
        pidAlive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e && e.code !== 'ESRCH'; } },
        now = () => Date.now(),
        pollMs = 2000,
        waitPollMs = 5000,
        retryCooldownMs = 5 * 60 * 1000,
        log = () => {},
    } = deps;

    let phase = 'idle';   // idle | waiting | launching | running | releasing
    let activeLane = null;
    let activeDevices = [];
    let activeProfile = null;
    let startedAt = 0;
    let lastFailedAt = 0;
    let lastError = null;
    let lastDoneAt = 0;
    let waitTimer = null;
    let stopped = false;

    function settings() {
        const cfg = (typeof config === 'function' ? config() : config) || {};
        const lm = (cfg.laneManager && typeof cfg.laneManager === 'object') ? cfg.laneManager : {};
        const rawLane = typeof lm.lane === 'string' ? lm.lane.trim() : '';
        const lane = rawLane && rawLane !== 'off' ? rawLane : null;
        const profile = (typeof lm.profile === 'string' && lm.profile.trim())
            || (typeof cfg.launchProfile === 'string' && cfg.launchProfile.trim()) || null;
        // maxMinutes: 0 / null = no wall cap on the turn (Kyle 12-08); a missing key = the old 10-minute default
        let maxMinutes = 10;
        if (lm.maxMinutes === null || lm.maxMinutes === 0 || lm.maxMinutes === '0' || lm.maxMinutes === 'none') maxMinutes = null;
        else if (Number.isFinite(Number(lm.maxMinutes)) && Number(lm.maxMinutes) > 0) maxMinutes = Math.max(2, Number(lm.maxMinutes));
        const rdy = Number(lm.readyMinutes);
        const readyMinutes = Number.isFinite(rdy) && rdy > 0 ? Math.min(Math.max(rdy, 2), 60) : 15;
        return { lane, profile, maxMinutes, readyMinutes };
    }

    function clearWaitTimer() {
        if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
    }

    function laneRow(lane) {
        try { return (queue.lanes() || []).find((l) => l && l.lane === lane) || null; }
        catch { return null; }
    }

    function devicesFor(lane) {
        const q = readQueue() || {};
        const rt = (q.runtimes && q.runtimes[lane]) || {};
        if (Array.isArray(rt.devices) && rt.devices.length) return rt.devices.map(String).filter(Boolean);
        const l = laneRow(lane);
        const lrt = jparse(l && l.runtime_json);
        if (Array.isArray(lrt.devices) && lrt.devices.length) return lrt.devices.map(String).filter(Boolean);
        return (DEFAULT_DEVICES[lane] || []).slice();
    }

    function itemDevices(it, runtime) {
        const env = (it && it.env && typeof it.env === 'object') ? it.env : jparse(it && it.env_json);
        if (env && env.CODEBENCH_DEVICES) return String(env.CODEBENCH_DEVICES).split(',').map((s) => s.trim()).filter(Boolean);
        return Array.isArray(runtime && runtime.devices) ? runtime.devices.map(String).filter(Boolean) : [];
    }

    function devicesBusy(devices) {
        const want = new Set(devices);
        const q = readQueue() || {};
        for (const [lane, it] of Object.entries(q.running || {})) {
            const rt = (q.runtimes && q.runtimes[lane]) || {};
            let row = it;
            if (it && it.id != null && !it.env && !it.env_json && queue && typeof queue.open === 'function') {
                try { row = queue.open().prepare('SELECT * FROM queue_items WHERE id=?').get(Number(it.id)) || it; } catch { /* ignore */ }
            }
            const devs = itemDevices(row, rt);
            if (!devs.length && lane === activeLane) return true;
            if (devs.some((d) => want.has(d))) return true;
        }
        for (const l of (queue.lanes() || [])) {
            const h = l && l.handover;
            if (!h || !h.pid || !pidAlive(h.pid)) continue;
            const hdevs = (Array.isArray(l.held) && l.held.length ? l.held : (Array.isArray(h.devices) ? h.devices : [])).map(String);
            if (hdevs.some((d) => want.has(d))) return true;
        }
        return false;
    }

    const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

    /** Startup recovery: never leave a GPU lane parked if the dashboard restarted mid-borrow. */
    function recover() {
        const released = [];
        try {
            for (const l of (queue.lanes() || [])) {
                if (l && l.paused && l.paused_by === ACTOR) {
                    const r = queue.releaseLane(l.lane, { actor: ACTOR, note: 'released stale lab-manager hold on dashboard restart' });
                    if (r && r.ok) {
                        released.push(l.lane);
                        log(`[lab-lane] startup recovery: released stale hold on ${l.lane}`);
                    }
                }
            }
        } catch (err) {
            log(`[lab-lane] recover error: ${err.message}`);
        }
        return released;
    }

    function scheduleWaitCheck() {
        clearWaitTimer();
        if (stopped || phase !== 'waiting') return;
        waitTimer = setTimeout(() => { waitTimer = null; advance().catch(() => {}); }, waitPollMs);
        waitTimer.unref?.();
    }

    async function runBorrowedSession(lane, devices, profile, maxMinutes, readyMinutes = 15) {
        let startedOwn = false;
        let errMsg = null;
        try {
            phase = 'launching';
            startedAt = now();
            log(`[lab-lane] ${lane} is between items; launching "${profile}" on ${devices.join(', ')} (${maxMinutes ? `cap ${maxMinutes} min` : 'no wall cap'}; ready within ${readyMinutes} min)`);
            const sr = await startProfile(profile, devices);
            if (!sr || !sr.ok) throw new Error((sr && sr.error) || 'profile launch failed');
            startedOwn = true;

            // the load has its own timeout: a load that never finishes still fails (and the card goes back)
            const readyBy = now() + readyMinutes * 60 * 1000;
            while (!stopped && now() < readyBy) {
                const ls = launchState() || {};
                if (ls.state === 'ready') break;
                if (ls.state === 'stopped' || ls.state === 'error' || (!ls.ownServer && !ls.pending)) {
                    throw new Error(`engine stopped during launch (${ls.state || 'unknown'})`);
                }
                await sleep(pollMs);
            }
            if (stopped) throw new Error('dashboard shutting down');
            if ((launchState() || {}).state !== 'ready') throw new Error(`model did not become ready within ${readyMinutes} min`);

            phase = 'running';
            const dr = await deliver();
            if (!dr || !dr.delivered) {
                log(`[lab-lane] ${lane}: delivery skipped (${(dr && dr.reason) || 'unknown'})`);
            } else {
                // Wait for the wake-up turn to finish: no wall cap unless one is set (maxMinutes); an engine that went
                // away mid-turn ends the wait (its turn can never finish on its own)
                const deadline = maxMinutes ? now() + maxMinutes * 60 * 1000 : Infinity;
                let gone = null;
                while (!stopped && now() < deadline) {
                    if (!(await isBusy())) break;
                    const ls = launchState() || {};
                    if (ls.state === 'stopped' || ls.state === 'error' || !ls.ownServer) { gone = ls.state || 'gone'; break; }
                    await sleep(pollMs);
                }
                if (!stopped && await isBusy()) {
                    log(gone ? `[lab-lane] ${lane}: the engine stopped during the turn (${gone}); aborting turn`
                        : `[lab-lane] ${lane}: wall cap (${maxMinutes} min) hit; aborting turn`);
                    try { await abortTurn(); } catch (err) { log(`[lab-lane] abort: ${err.message}`); }
                    const settleEnd = now() + 5000;
                    while (now() < settleEnd && await isBusy()) await sleep(200);
                }
                if (gone) throw new Error(`engine stopped during the turn (${gone})`);
            }
        } catch (err) {
            errMsg = err && err.message ? err.message : String(err);
            lastError = errMsg;
            lastFailedAt = now();
            log(`[lab-lane] ${lane} failed: ${errMsg}`);
        } finally {
            phase = 'releasing';
            if (startedOwn) {
                try { await stopEngine(); } catch (err) { log(`[lab-lane] stopEngine: ${err.message}`); }
                const stopEnd = now() + 15000;
                while (now() < stopEnd && (launchState() || {}).ownServer) await sleep(200);
            }
            try {
                const r = queue.releaseLane(lane, { actor: ACTOR, note: errMsg ? `Lab manager failed (${errMsg.slice(0, 120)}); card returned` : 'Lab manager check-in complete; card returned' });
                log(`[lab-lane] ${lane} returned to tests${r && r.ok ? '' : ` (${(r && r.reason) || 'not held'})`}`);
            } catch (err) {
                log(`[lab-lane] releaseLane ${lane}: ${err.message}`);
            }
            phase = 'idle';
            activeLane = null;
            activeDevices = [];
            activeProfile = null;
            startedAt = 0;
            lastDoneAt = now();
        }
    }

    async function advance() {
        if (stopped || phase !== 'waiting' || !activeLane) return { phase };
        const l = laneRow(activeLane);
        if (!l || !l.paused || l.paused_by !== ACTOR) {
            log(`[lab-lane] ${activeLane} hold is no longer ours; standing down`);
            clearWaitTimer();
            phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null;
            return { phase };
        }
        const ls = launchState() || {};
        if (ls.ownServer || ls.attached || ls.pending) {
            log(`[lab-lane] Chat engine became active while waiting; releasing ${activeLane}`);
            clearWaitTimer();
            try { queue.releaseLane(activeLane, { actor: ACTOR, note: 'Chat engine active; cancelled lab-manager wait' }); } catch { /* ignore */ }
            phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null;
            return { phase };
        }
        if (devicesBusy(activeDevices)) {
            scheduleWaitCheck();
            return { phase: 'waiting', lane: activeLane };
        }
        clearWaitTimer();
        const s = settings();
        const lane = activeLane;
        const devs = activeDevices.slice();
        const prof = activeProfile || s.profile;
        runBorrowedSession(lane, devs, prof, s.maxMinutes, s.readyMinutes).catch(() => {});
        return { phase: 'launching', lane };
    }

    /** Called by labmanager.tick() when opencode has no running model and a wake is due. */
    async function maybeBorrow() {
        if (stopped) return { borrowed: false, reason: 'stopped' };
        if (phase === 'waiting') { await advance(); return { borrowed: true, phase }; }
        if (phase !== 'idle') return { borrowed: true, phase };

        const s = settings();
        if (!s.lane) return { borrowed: false, reason: 'lane manager off' };
        if (!s.profile) return { borrowed: false, reason: 'no launchProfile configured' };
        if (lastFailedAt && now() - lastFailedAt < retryCooldownMs) return { borrowed: false, reason: 'retry cooldown' };

        const ls = launchState() || {};
        if (ls.ownServer || ls.attached || ls.pending) return { borrowed: false, reason: 'chat engine active' };

        const l = laneRow(s.lane);
        if (!l) return { borrowed: false, reason: `unknown lane ${s.lane}` };
        if (l.paused) return { borrowed: false, reason: `${s.lane} is already paused (${l.paused_by || 'manual'})` };

        const devs = devicesFor(s.lane);
        if (!devs.length) return { borrowed: false, reason: `no devices known for ${s.lane}` };

        queue.holdLane(s.lane, devs, { actor: ACTOR, note: 'Lab manager: waiting for current item to finish before between-runs check-in' });
        phase = 'waiting';
        activeLane = s.lane;
        activeDevices = devs;
        activeProfile = s.profile;
        lastError = null;
        log(`[lab-lane] armed ${s.lane} (${devs.join(', ')}) for between-runs wake`);
        await advance();
        return { borrowed: true, phase, lane: s.lane };
    }

    /** Release a waiting hold if the user turns laneManager off while waiting. */
    function cancelWait() {
        if (phase !== 'waiting' || !activeLane) return false;
        clearWaitTimer();
        try { queue.releaseLane(activeLane, { actor: ACTOR, note: 'Lab manager lane-borrow disabled' }); } catch { /* ignore */ }
        log(`[lab-lane] cancelled wait on ${activeLane}`);
        phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null;
        return true;
    }

    function stop() {
        stopped = true;
        clearWaitTimer();
        if (phase === 'waiting' && activeLane) cancelWait();
    }

    function state() {
        return { phase, lane: activeLane, devices: activeDevices.slice(), profile: activeProfile, startedAt, lastError, lastDoneAt, settings: settings() };
    }

    return { maybeBorrow, advance, recover, cancelWait, stop, state, settings, phase: () => phase };
}

module.exports = { createLaneManager, createLoopbackStarter, adaptProfileConfig, ACTOR, LANE_OPTIONS };
