'use strict';
// LIVE RATES STRAIGHT FROM A SERVER'S ENGINE (2026-10-01; its own module 2026-11-26, so the dashboard's own server and
// a plugin's lanes share one implementation). Strata's /metrics carries {engine, live}; llama-server's /slots is turned
// into rates by lib/slots.js. Exact rates are preferred over a tap's text-based estimate (which measured 20-35% off).
// ~1 Hz, only while `wanted()`, straight to each target's port (no proxy hop).
//   engineAt(port)                        what answers on a port: 'Strata', a llama build (lib/lanetps.js engineOf), or null
//   createEngineSampler({wanted, onPhase}) -> { setTargets([{lane, itemId, port, engine}]), sample(lane), forget(lane),
//                                             poll(), start(), stop() }
// onPhase(): a target's phase changed (generating / reading the prompt / idle): pushed at once, like a tap edge.
const slotsModel = require('./slots');
const laneTps = require('./lanetps');

async function engineAt(port) {
    try {
        const m = await (await fetch(`http://127.0.0.1:${port}/metrics`, { signal: AbortSignal.timeout(1200) })).json();
        if (m && m.engine && 'live' in m) return 'Strata';
    } catch { /* not JSON metrics: llama's are Prometheus text, or nothing listens */ }
    try {
        const p = await (await fetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(1200) })).json();
        return laneTps.engineOf(p);
    } catch { return null; }
}

function createEngineSampler({ wanted = () => true, onPhase = () => {}, pollMs = 1000 } = {}) {
    let targets = [];
    const samples = new Map();      // lane -> engine sample {at, src, phase, gen, prefill, progress}
    const slotStates = new Map();   // lane -> { itemId, st } (lib/slots.js reducer state, llama targets)
    function setSample(lane, smp) {
        const prev = samples.get(lane);
        samples.set(lane, smp);
        if (smp && (!prev || prev.phase !== smp.phase)) onPhase();
    }
    async function poll() {
        if (!wanted() || targets.length < 1) return;
        await Promise.all(targets.map(async (t) => {
            if (!t.port || !t.engine) return;   // engine unknown yet: the tap meter carries the lane
            // A sample is stamped when its poll was SENT (2026-10-22): the engine may have answered from the moment before a
            // tap edge that landed while the answer travelled, and laneRates trusts a sample only when it is newer than the edge.
            const sentAt = Date.now();
            try {
                if (t.engine === 'Strata') {
                    const j = await (await fetch(`http://127.0.0.1:${t.port}/metrics`, { signal: AbortSignal.timeout(1500) })).json();
                    const smp = laneTps.parseStrataLive(j, sentAt);
                    if (smp) setSample(t.lane, smp);
                } else {
                    const slots = await (await fetch(`http://127.0.0.1:${t.port}/slots`, { signal: AbortSignal.timeout(1500) })).json();
                    if (!Array.isArray(slots) || !slots.length) return;
                    let ss = slotStates.get(t.lane);
                    if (!ss || ss.itemId !== t.itemId) { ss = { itemId: t.itemId, st: null }; slotStates.set(t.lane, ss); }
                    const out = slotsModel.stepSlots(ss.st, slots, Date.now());
                    ss.st = out.state;
                    setSample(t.lane, laneTps.slotsSample(out, sentAt));
                }
            } catch { /* loading / restarting / gone: the sample goes stale and the tap meter takes over */ }
        }));
    }
    let timer = null, running = false;
    function start() {
        if (running) return;
        running = true;
        (function tick() {
            poll().catch(() => {}).finally(() => { if (running) { timer = setTimeout(tick, pollMs); if (timer.unref) timer.unref(); } });
        })();
    }
    function stop() { running = false; if (timer) clearTimeout(timer); timer = null; }
    return { setTargets: (list) => { targets = Array.isArray(list) ? list : []; }, sample: (lane) => samples.get(lane), forget: (lane) => samples.delete(lane), poll, start, stop };
}

module.exports = { engineAt, createEngineSampler };
