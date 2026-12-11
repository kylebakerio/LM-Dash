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
//
// KYLE'S OWN SWITCH TO LOCAL (2026-12-08, Kyle: "effortlessly switch over to a local model ... when we hit your limits"):
// forOwner() = the same borrow, asked for by Kyle (the chat switched to local, or his message to it with no model up), not
// by a wake: no wake conditions, no retry cooldown, and the session is STICKY -- after the model is ready it sends his
// queued messages (onReady) and the card stays with the chat while he uses it; it goes back to the tests when the chat
// moves to another agent (chatBackend() is no longer opencode) or after idleMinutes (laneManager.idleMinutes, default 15)
// with no turn and no message of his. touch() (his message, a switch to local) makes a running wake session sticky too,
// so a wake that ends never stops the engine under him. waitNote() says what the card is waiting for.
//
// TAKE OVER NOW (Kyle 12-08 evening: "I don't see any reason to wait by default"): when his borrow finds an item running,
// the lane is taken over (lib/takeover.js: stop-now, the item's -cont / -rest queued ahead, its kept engine freed) and the
// local model loads on the card at once; laneManager.onBusy "wait" keeps the old wait for the item's end, and a take-over
// the tool refuses (an item within 10 min of its cap, a shell item) falls back to it. The card goes back through the
// take-over's give-back.
// LEGIBLE (same evening): status() says in words what the borrow is doing (waiting / taking over / loading / working on
// <what> / idle N min / card returned at <time>), onStatus() is called on every change (the chat shows it live), and every
// borrow is one line in borrows.jsonl (borrowLog) and a note in the chat: start, end, minutes, how, what it did.

const fs = require('fs');
const path = require('path');

const ACTOR = 'lab-manager';
const DEFAULT_DEVICES = { 'local-gpu': ['ROCm0'], 'local-rocm1': ['ROCm1'], 'local-3060': ['CUDA0'] };
const LANE_OPTIONS = [
    ['off', 'off (only while a model is already running)'],
    ['local-rocm1', 'local-rocm1 · XTX #2 (borrow between runs)'],
    ['local-gpu', 'local-gpu · XTX #1 (borrow between runs)'],
];

// the model a saved profile runs, for the chat's notes: "Qwen4-35B-A3B UD-IQ4_XS" out of "manager · llama.cpp b12973 Qwen4-35B-A3B UD-IQ4_XS · 262k"
function modelOfProfile(p) {
    const m = /((?:Qwen|Inkling|GLM|Gemma)[\w.-]*\d[\w.-]*(?:\s+(?:UD-)?[A-Z]*Q\d\w*)?|Flash-Next[\w .-]*?(?=\s·|$))/i.exec(String(p || ''));
    return m ? m[1].trim() : 'the local model';
}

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
        onReady = null,                              // Kyle's borrow: the model is up -> send his queued messages
        chatBackend = async () => null,              // the Lab manager chat's agent now (opencode = still on local)
        note = () => {},                             // a line in the chat (the card waits, the card went back)
        takeover = null,                             // lib/takeover.js: Kyle's borrow takes a busy lane over (onBusy takeover)
        onStatus = () => {},                         // status() changed (the chat's live line)
        borrowLog = () => {},                        // one record per borrow, at its end
        wantModel = () => null,                      // the Lab manager's profile's model file stem (its own model, 12-09)
        summarize = () => null,                      // (startIso) -> what the manager did meanwhile, in a line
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
    let sticky = false;      // Kyle's session: the card stays while he uses the local model (forOwner / touch)
    let ownerAt = 0;         // his last message or switch to local
    let how = 'between';     // this borrow: between (at an item's end) | takeover (an item paused for continuance)
    let pausedItem = null;   // {id, label} the take-over paused
    let doing = '';          // what the manager is working on (setDoing: the wake's events, Kyle's message)
    let lastBorrow = null;   // {lane, endedAt, minutes} of the last one, for the status line
    let statusSig = '';
    let forceEnd = false;    // "Return to the tests" from the Lanes list (12-09): the session ends now, a running turn stopped
    const tellStatus = () => { const t = status(); if (t !== statusSig) { statusSig = t; try { onStatus(t); } catch { /* ignore */ } } };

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
        // Kyle's session: the card goes back after this long with no turn and no message of his (12-08 default 15)
        const idl = Number(lm.idleMinutes);
        const idleMinutes = Number.isFinite(idl) && idl > 0 ? Math.min(idl, 24 * 60) : 15;
        // Kyle's borrow when the lane's item still runs: take it over now (default) or wait for its end
        const onBusy = lm.onBusy === 'wait' ? 'wait' : 'takeover';
        // the user's time zone for every time it says (labManager.timeZone, else the machine's)
        const timeZone = require('./labcron').userTz(cfg.timeZone || lm.timeZone);
        return { lane, profile, maxMinutes, readyMinutes, idleMinutes, onBusy, timeZone };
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

    async function runBorrowedSession(lane, devices, profile, maxMinutes, readyMinutes = 15, { release = null } = {}) {
        let startedOwn = false;
        let errMsg = null;
        const wasSticky = sticky;
        try {
            phase = 'launching';
            startedAt = startedAt || now();
            tellStatus();
            log(`[lab-lane] ${lane} is between items; launching "${profile}" on ${devices.join(', ')} (${maxMinutes ? `cap ${maxMinutes} min` : 'no wall cap'}; ready within ${readyMinutes} min)`);
            const sr = await startProfile(profile, devices);
            if (!sr || !sr.ok) throw new Error((sr && sr.error) || 'profile launch failed');
            startedOwn = true;

            // the load has its own timeout: a load that never finishes still fails (and the card goes back)
            const readyBy = now() + readyMinutes * 60 * 1000;
            while (!stopped && now() < readyBy) {
                if (forceEnd) throw new Error('given back from the Lanes list');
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
            tellStatus();
            // Kyle's borrow: his queued messages go first (their prelude carries the unread events); a wake: the events
            const dr = sticky && onReady ? await onReady() : await deliver();
            // the borrow, said at once in the chat (the settings' card line says it live; the end note sums it up)
            note(`card: ${lane} held from ${clock(startedAt)} ${sticky ? 'for your chat' : `for ${doing || 'a wake-up'}`}${how === 'takeover' && pausedItem ? ` (took it over: ${pausedItem.label} paused for continuance)` : ''}; the local model is up on ${devices.join(', ')}${sticky ? ` and stays until you switch agent or ${settings().idleMinutes} min pass with nothing to do` : ''}`);
            if (sticky) {
                log(`[lab-lane] ${lane}: Kyle's session is up (${(dr && (dr.delivered ? 'sent' : dr.reason)) || 'ready'})`);
                errMsg = await stickyWait(lane);
            } else if (!dr || !dr.delivered) {
                log(`[lab-lane] ${lane}: delivery skipped (${(dr && dr.reason) || 'unknown'})`);
            } else {
                // Wait for the wake-up turn to finish: no wall cap unless one is set (maxMinutes); an engine that went
                // away mid-turn ends the wait (its turn can never finish on its own)
                const deadline = maxMinutes ? now() + maxMinutes * 60 * 1000 : Infinity;
                let gone = null;
                while (!stopped && now() < deadline) {
                    if (forceEnd) break;
                    if (!(await isBusy())) break;
                    const ls = launchState() || {};
                    if (ls.state === 'stopped' || ls.state === 'error' || !ls.ownServer) { gone = ls.state || 'gone'; break; }
                    await sleep(pollMs);
                }
                const capped = !stopped && await isBusy();
                if (capped) {
                    log(gone ? `[lab-lane] ${lane}: the engine stopped during the turn (${gone}); aborting turn`
                        : `[lab-lane] ${lane}: wall cap (${maxMinutes} min) hit; aborting turn`);
                    try { await abortTurn(); } catch (err) { log(`[lab-lane] abort: ${err.message}`); }
                    const settleEnd = now() + 5000;
                    while (now() < settleEnd && await isBusy()) await sleep(200);
                }
                if (gone) throw new Error(`engine stopped during the turn (${gone})`);
                // the rest of this check-in: Kyle's messages left for it, requests or crons that came meanwhile (2 turns more)
                for (let round = 0; round < 2 && !stopped && !sticky && !capped && !forceEnd && now() < deadline; round += 1) {
                    const more = await deliver();
                    if (!more || !more.delivered) break;
                    while (!stopped && await isBusy()) { const l2 = launchState() || {}; if (l2.state === 'stopped' || l2.state === 'error' || !l2.ownServer) break; await sleep(pollMs); }
                }
                // Kyle wrote to it (or switched to it) during the wake: the card stays with him
                if (sticky && !stopped) errMsg = await stickyWait(lane);
            }
            if (errMsg) throw new Error(errMsg);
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
            const kyles = sticky || wasSticky;
            sticky = false;
            try {
                const r = release ? await release() : queue.releaseLane(lane, { actor: ACTOR, note: errMsg ? `Lab manager failed (${errMsg.slice(0, 120)}); card returned` : 'Lab manager check-in complete; card returned' });
                log(`[lab-lane] ${lane} returned to tests${r && r.ok ? '' : ` (${(r && r.reason) || 'not held'})`}`);
            } catch (err) {
                log(`[lab-lane] releaseLane ${lane}: ${err.message}`);
            }
            // the borrow, logged: one line in the chat and one record (start, end, minutes, how, what it did)
            const t0 = startedAt || now();
            const minutes = Math.round((now() - t0) / 60000);
            let did = null;
            try { did = summarize(new Date(t0).toISOString()); } catch { /* none */ }
            const rec = { at: new Date(now()).toISOString(), lane, devices, start: new Date(t0).toISOString(), end: new Date(now()).toISOString(), minutes, for: kyles ? 'Kyle' : 'wake', how, pausedItem, doing: doing || null, did, error: errMsg || null };
            try { borrowLog(rec); } catch { /* ignore */ }
            note(`card: ${lane} held ${clock(t0)}-${clock(now())} (${minutes} min) ${kyles ? 'for your chat' : 'for a wake-up'}${how === 'takeover' && pausedItem ? ` (took it over: ${pausedItem.label} paused for continuance)` : ''}${did ? `; ${did}` : ''}${errMsg ? `; ended: ${errMsg.slice(0, 120)}` : ''}; returned to the tests${kyles ? '. Your next message to the local agent borrows it again' : ''}`);
            lastBorrow = { lane, endedAt: now(), minutes };
            how = 'between'; pausedItem = null; doing = ''; forceEnd = false;
            phase = 'idle';
            activeLane = null;
            activeDevices = [];
            activeProfile = null;
            startedAt = 0;
            lastDoneAt = now();
            tellStatus();
        }
    }
    // the model file stem the dashboard's engine runs now (its own launch's -m, or an attached engine's model)
    function loadedModel(ls) {
        const stem = (m) => (m ? String(m).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '') : null);
        const m = /(?:^|\s)(?:-m|--model)\s+(\S+)/.exec(String(ls.command || ''));
        return stem(m ? m[1] : (ls.attached && (ls.attached.model || ls.attached.modelPath)) || null);
    }
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: settings().timeZone, hour: 'numeric', minute: '2-digit' });

    // the borrow in words, for the chat's live status line
    function status() {
        const lane = activeLane;
        if (phase === 'waiting') {
            const it = ((readQueue() || {}).running || {})[lane];
            return `waiting for the boundary: ${lane} finishes ${it && it.label ? it.label : 'its item'} first`;
        }
        if (phase === 'taking') return `holding ${lane} for you${pausedItem ? `: pausing ${pausedItem.label} for continuance` : ''}`;
        if (phase === 'loading') return `loading the local model on ${activeDevices.join(', ')} (your hold of ${lane})`;
        if (phase === 'launching') return `loading the local model on ${activeDevices.join(', ')} (${lane})`;
        if (phase === 'running') {
            // name the weights actually running (12-10, Kyle: "I'd like to see what model is actually running")
            const m = loadedModel(launchState() || {});
            const dev = (activeDevices || []).length ? ` (${activeDevices.join(', ')})` : '';
            return `local model ${m ? `${m} ` : ''}up on ${lane}${dev} since ${clock(startedAt)}${doing ? `: working on ${doing}` : ''}${sticky ? ` (gives the card back after ${settings().idleMinutes} min idle or a switch)` : ''}`;
        }
        if (phase === 'releasing') return `giving ${lane} back to the tests`;
        // the dashboard's holds for Kyle (take-overs, from any page) are what is held when the Lab manager borrows nothing
        // (12-09: the panel said "no card held" while Flash-Next ran on his hold of ROCm1)
        let holds = [];
        try { holds = Object.values(((takeover && takeover.state && takeover.state()) || {}).lanes || {}).filter((t) => t && (t.phase === 'free' || t.phase === 'stopping')); } catch { holds = []; }
        if (holds.length) return holds.map((t) => `${t.lane} held for you (dashboard) since ${clock(Date.parse(t.at))}`).join('; ');
        return lastBorrow ? `no card held; ${lastBorrow.lane} returned at ${clock(lastBorrow.endedAt)} after ${lastBorrow.minutes} min` : 'no card held';
    }
    function setDoing(text) { doing = String(text || '').slice(0, 160); tellStatus(); }

    // Kyle's session: hold the card while the chat is on local and in use; '' = ended normally, else why it ended badly
    async function stickyWait(lane) {
        let lastActive = now();
        while (!stopped) {
            if (forceEnd) {
                if (await isBusy()) { try { await abortTurn(); } catch (err) { log(`[lab-lane] abort: ${err.message}`); } }
                log(`[lab-lane] ${lane}: given back from the Lanes list`);
                return '';
            }
            const ls = launchState() || {};
            if (ls.state === 'stopped' || ls.state === 'error' || !ls.ownServer) return `engine ${ls.state || 'gone'}`;
            // the chat's agent first, busy or not: a Claude Code / Gemini turn after a switch keeps the chat busy, never the card
            let b = null;
            try { b = await chatBackend(); } catch { /* unknown: keep */ }
            if (b && b !== 'opencode') { log(`[lab-lane] ${lane}: the chat moved to ${b}; giving the card back`); return ''; }
            if (await isBusy()) lastActive = now();
            else if (now() - Math.max(lastActive, ownerAt) >= settings().idleMinutes * 60 * 1000) { log(`[lab-lane] ${lane}: idle ${settings().idleMinutes} min; giving the card back`); return ''; }
            await sleep(pollMs);
        }
        return 'dashboard shutting down';
    }

    // Kyle wrote to the local agent or switched to it: a running session stays with him
    function touch() { ownerAt = now(); if (phase === 'launching' || phase === 'running' || phase === 'waiting') sticky = true; }

    // what Kyle's borrow waits for, in words (the lane's running item by its label, since when)
    function waitNote() {
        if (phase === 'launching' || phase === 'taking' || phase === 'loading') return `the local model is loading on ${activeDevices.join(', ')}; your message goes when it is ready`;
        if (phase === 'running') return 'the local model is up';
        if (phase !== 'waiting' || !activeLane) return '';
        const q = readQueue() || {};
        const it = (q.running || {})[activeLane];
        const label = it && (it.label || it.name) ? String(it.label || it.name) : null;
        const since = it && (it.started_at || it.startedAt) ? new Date(String(it.started_at || it.startedAt).replace(' ', 'T').replace(/(\d)$/, '$1Z')) : null;
        const t = since && !Number.isNaN(since.getTime()) ? clock(since.getTime()) : null;
        const what = label ? `${activeLane} is running ${label}${it.id != null ? ` (item ${it.id})` : ''}${t ? `, started ${t}` : ''}` : `${activeLane}'s card is still busy`;
        return `waiting for the card: ${what}. The local model starts when it finishes (the lane takes no new item meanwhile) and your message goes then. Meanwhile: switch to Claude Code or Gemini, or take the lane over now (its item pauses for continuance).`;
    }

    /** Kyle's switch to local / message to it with no model up: borrow the lane now (sticky), whatever the wake rules. */
    // KYLE'S CARD = ONE KIND OF HOLD (Kyle 12-09, 3:25 PM: "the card should be taken over by the dashboard for any use --
    // chat, agent, or lab (just a special agent)"). Whatever page asks -- the Lanes list, the Lab chat's "Chat now" / "Load
    // it now", any chat -- the card is held by the dashboard for Kyle (lib/takeover.js: actor 'takeover'): a running item
    // is paused for continuance, an idle lane is simply held. On that hold the Lab manager's model is loaded (a model the
    // paused item left loaded is swapped out, said in one line), and it then serves whichever chat Kyle uses: switching
    // agents never gives the card back nor takes it again. Give-back is the hold's own (its idle timer, "Keep 30 more min",
    // Give card back in the Lanes list). Only the between-runs wake borrows are the Lab manager's own (actor lab-manager).
    async function forOwner({ takeover: mayTake = true } = {}) {
        if (stopped) return { ok: false, reason: 'the dashboard is shutting down' };
        touch();
        if (phase === 'waiting') { sticky = true; await advance(); tellStatus(); return { ok: true, phase, note: waitNote() }; }
        if (phase !== 'idle') { sticky = true; tellStatus(); return { ok: true, phase, note: phase === 'taking' || phase === 'loading' ? status() : waitNote() }; }
        const s = settings();
        if (!s.lane) return { ok: false, reason: 'no lane is set for the local model ("Between-runs GPU borrow" in the chat settings): pick one, or take a lane over from the Lanes list' };
        if (!s.profile) return { ok: false, reason: 'no launch profile is set for the local model (labManager.launchProfile)' };
        const ls = launchState() || {};
        if (ls.pending) return { ok: true, phase, note: 'a model is starting in Chat: your message goes when it is up' };
        const l = laneRow(s.lane);
        if (!l) return { ok: false, reason: `unknown lane ${s.lane}` };
        const model = modelOfProfile(s.profile);
        const tk = takeover ? ((takeover.state() || {}).lanes || {})[s.lane] : null;
        // the card is already held for Kyle (from any page): use that hold
        if (tk && l.paused && l.paused_by === 'takeover' && (tk.phase === 'free' || tk.phase === 'stopping')) {
            const devs = (tk.devices && tk.devices.length ? tk.devices : devicesFor(s.lane)).map(String);
            begin(s.lane, devs, s.profile, tk.itemId != null ? { id: tk.itemId, label: tk.label || String(tk.itemId) } : null);
            followTakeover(s.lane);
            return { ok: true, phase, note: `using your hold of ${s.lane}${pausedItem ? ` (${pausedItem.label} is already paused for later)` : ''}: loading ${model} on ${devs.join(', ')}…` };
        }
        if (l.paused) return { ok: false, reason: `${s.lane} is paused (${l.paused_by || 'manual'}): resume it from the Lanes list, or take it over there and the Lab manager uses it` };
        const devs = devicesFor(s.lane);
        if (!devs.length) return { ok: false, reason: `no devices known for ${s.lane}` };
        const it = ((readQueue() || {}).running || {})[s.lane] || null;
        if (devicesBusy(devs)) {
            // a switch only: nothing is paused yet -- the first message takes the card
            if (!mayTake && s.onBusy === 'takeover' && takeover) return { ok: true, phase, note: `${s.lane} is running ${it && it.label ? it.label : 'an item'}${it && it.id != null ? ` (item ${it.id})` : ''}: your first message takes the card (the item pauses for continuance, its rest runs next) and the local model loads then` };
            if (s.onBusy === 'takeover' && takeover) {
                let r;
                try { r = await takeover.start(s.lane); } catch (err) { r = { ok: false, refused: err.message }; }
                if (r && r.ok) {
                    begin(s.lane, devs, s.profile, it ? { id: it.id, label: it.label || String(it.id) } : null);
                    log(`[lab-lane] took ${s.lane} over for Kyle (${pausedItem ? pausedItem.label : 'its item'} paused for continuance)`);
                    followTakeover(s.lane);
                    return { ok: true, phase, note: `pausing ${pausedItem ? `${pausedItem.label}${pausedItem.id != null ? ` (item ${pausedItem.id})` : ''}` : `${s.lane}'s running test`} for later (it continues from where it stopped, its rest queued next); loading ${model} on ${devs.join(', ')}… (a few minutes; your message goes when it is up)` };
                }
                // refused (an item within 10 min of its cap, a shell item): wait for its end
                queue.holdLane(s.lane, devs, { actor: ACTOR, note: 'Lab manager: waiting for the current item to finish for Kyle' });
                phase = 'waiting'; sticky = true; activeLane = s.lane; activeDevices = devs; activeProfile = s.profile; lastError = null;
                await advance(); tellStatus();
                return { ok: true, phase, note: `could not take ${s.lane} over (${(r && r.refused) || 'refused'}): ${waitNote()}` };
            }
            queue.holdLane(s.lane, devs, { actor: ACTOR, note: 'Lab manager: waiting for the current item to finish for Kyle' });
            phase = 'waiting'; sticky = true; activeLane = s.lane; activeDevices = devs; activeProfile = s.profile; lastError = null;
            await advance(); tellStatus();
            return { ok: true, phase, note: waitNote() };
        }
        // nothing runs there: the dashboard holds it for Kyle at once
        if (takeover && typeof takeover.holdIdle === 'function') {
            const h = takeover.holdIdle(s.lane, devs);
            if (h && h.ok) {
                begin(s.lane, devs, s.profile, null);
                followTakeover(s.lane);
                return { ok: true, phase, note: `holding ${s.lane} for you (nothing was running there); loading ${model} on ${devs.join(', ')}…` };
            }
        }
        queue.holdLane(s.lane, devs, { actor: ACTOR, note: 'Lab manager: Kyle switched the chat to the local model' });
        phase = 'waiting'; sticky = true; activeLane = s.lane; activeDevices = devs; activeProfile = s.profile; lastError = null;
        await advance(); tellStatus();
        return { ok: true, phase, note: waitNote() };
    }
    function begin(lane, devs, profile, item) {
        phase = 'taking'; sticky = false; how = 'takeover'; startedAt = now(); pausedItem = item;
        activeLane = lane; activeDevices = devs.slice(); activeProfile = profile; lastError = null;
        tellStatus();
    }

    // Kyle's hold: when its item has stopped (continuation queued), swap out a model the item left loaded, load the Lab
    // manager's there, send his waiting messages -- and leave the hold his (no give-back from here)
    function followTakeover(lane) {
        const tick = async () => {
            if (stopped || phase !== 'taking') return;
            const t = ((takeover.state() || {}).lanes || {})[lane];
            const end = () => { phase = 'idle'; activeLane = null; activeDevices = []; sticky = false; how = 'between'; pausedItem = null; startedAt = 0; tellStatus(); };
            if (!t) { note(`your hold of ${lane} ended before the local model loaded (given back elsewhere)`); return end(); }
            if (t.phase === 'stopping') { setTimeout(tick, Math.max(pollMs, 1000)).unref?.(); return; }
            if (t.phase === 'error') { note(`the take-over of ${lane} failed: ${String(t.error || '').slice(0, 200)}`); return end(); }
            const s = settings();
            const model = modelOfProfile(activeProfile || s.profile);
            // a model Kyle chose for Chat (his own launch, or the paused item's engine he took with "Use in Chat") runs the Lab
            // manager as it is (12-09: never swapped for him); only an engine nobody chose is replaced by the manager's own
            const ls = launchState() || {};
            const have = loadedModel(ls);
            if (ls.ownServer || ls.attached) {
                note(`${have || 'the model'} is loaded for Chat on your hold of ${lane} (your choice): the Lab manager uses it`);
                try { if (onReady) await onReady(); } catch { /* the messages stay queued */ }
                return end();
            }
            phase = 'loading'; tellStatus();
            try {
                const f = await takeover.free(lane);   // an engine the paused item left loaded, unused (its RAM back first)
                if (f && f.ok && !f.note) note(`the engine the paused item left on ${lane} (unused) is stopped; loading the Lab manager's ${model}`);
                const sr = await startProfile(activeProfile || s.profile, activeDevices);
                if (!sr || !sr.ok) throw new Error((sr && sr.error) || 'profile launch failed');
                const readyBy = now() + s.readyMinutes * 60 * 1000;
                while (!stopped && now() < readyBy) {
                    const l2 = launchState() || {};
                    if (l2.state === 'ready') break;
                    if (l2.state === 'stopped' || l2.state === 'error' || (!l2.ownServer && !l2.pending)) throw new Error(`engine stopped during launch (${l2.state || 'unknown'})`);
                    await sleep(pollMs);
                }
                if ((launchState() || {}).state !== 'ready') throw new Error(`model did not become ready within ${s.readyMinutes} min`);
                note(`card: ${lane} held for you (dashboard); ${model} is up on ${activeDevices.join(', ')} and serves whichever chat you use -- it goes back with the hold (Lanes list: Give card back, or its idle timer)`);
                try { if (onReady) await onReady(); } catch { /* the messages stay queued */ }
            } catch (err) {
                lastError = err.message; lastFailedAt = now();
                note(`could not load ${model} on your hold of ${lane}: ${err.message}. The hold stays yours (Lanes list)`);
                log(`[lab-lane] load on ${lane} failed: ${err.message}`);
            }
            return end();
        };
        setTimeout(tick, Math.min(pollMs, 1000)).unref?.();
    }

    async function advance() {
        if (stopped || phase !== 'waiting' || !activeLane) return { phase };
        const l = laneRow(activeLane);
        if (!l || !l.paused || l.paused_by !== ACTOR) {
            log(`[lab-lane] ${activeLane} hold is no longer ours; standing down`);
            if (sticky) note(`the wait for ${activeLane}'s card was dropped (the lane was resumed or taken by someone else); your next message to the local agent asks again, or switch to Claude Code / Gemini`);
            clearWaitTimer();
            phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null; sticky = false;
            return { phase };
        }
        const ls = launchState() || {};
        if (ls.ownServer || ls.attached || ls.pending) {
            log(`[lab-lane] Chat engine became active while waiting; releasing ${activeLane}`);
            clearWaitTimer();
            try { queue.releaseLane(activeLane, { actor: ACTOR, note: 'Chat engine active; cancelled lab-manager wait' }); } catch { /* ignore */ }
            phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null; sticky = false;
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
        tellStatus();
        return { borrowed: true, phase, lane: s.lane };
    }

    /** Release a waiting hold if the user turns laneManager off while waiting. */
    function cancelWait() {
        if (phase !== 'waiting' || !activeLane) return false;
        clearWaitTimer();
        try { queue.releaseLane(activeLane, { actor: ACTOR, note: 'Lab manager lane-borrow disabled' }); } catch { /* ignore */ }
        log(`[lab-lane] cancelled wait on ${activeLane}`);
        phase = 'idle'; activeLane = null; activeDevices = []; activeProfile = null; sticky = false;
        tellStatus();
        return true;
    }

    function stop() {
        stopped = true;
        clearWaitTimer();
        if (phase === 'waiting' && activeLane) cancelWait();
    }

    function state() {
        return { phase, lane: activeLane, devices: activeDevices.slice(), profile: activeProfile, startedAt, lastError, lastDoneAt, sticky, settings: settings() };
    }

    /** "Return to the tests" (the Lanes list, 12-09): a wait is dropped, a session ends now (its turn stopped), the card goes back. */
    function returnNow() {
        if (phase === 'idle') return { ok: false, reason: 'the Lab manager holds no lane' };
        if (phase === 'waiting') { cancelWait(); return { ok: true, note: 'the wait is dropped: the lane takes its next item' }; }
        forceEnd = true;
        if (phase === 'taking' || phase === 'loading') {
            try { takeover.giveBack(activeLane); } catch { /* it may still be stopping */ }
            note(`your hold of ${activeLane} is given back from the Lanes list`);
            phase = 'idle'; activeLane = null; sticky = false; how = 'between'; pausedItem = null; startedAt = 0; forceEnd = false; tellStatus();
            return { ok: true, note: 'given back' };
        }
        return { ok: true, note: 'the local model stops and the lane goes back to the tests' };
    }

    return { maybeBorrow, forOwner, touch, waitNote, status, setDoing, advance, recover, cancelWait, returnNow, stop, state, settings, phase: () => phase };
}

module.exports = { createLaneManager, createLoopbackStarter, adaptProfileConfig, ACTOR, LANE_OPTIONS };
