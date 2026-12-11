'use strict';
// EVERY LANE IN THE CHAT TAB (2026-12-09, Kyle: "when I only see three cards on the 'running now', I lack the ability to
// return a lane I can't see. Rather than cards those should be lanes and all lanes should always be visible there").
// The take-over's records (lib/takeover.js: lanes running an engine here, lanes taken over) come first; this adds a record
// for every other lane of the queue -- idle, paused (by whom, since when, why), running without an engine of its own
// here (the cloud lane, the laptops' remote engines), lent to the Lab manager (its between-runs check-in, or Kyle's local
// session) and the dashboard's own engine (the `chat` row) -- each with the actions that give it back or hold it:
//   lent to the Lab manager   Return to the tests (POST /api/lab-manager/return: a wait dropped, a session ended now)
//   chat's engine             Stop Chat's engine (POST /api/lanes/chat/stop)
//   paused by someone         Resume (POST /api/queue/lane {paused: false}), asked first in the card
//   running / idle            Pause (after its current item; POST /api/queue/lane {paused: true}), asked first
// Plain names: the card and the lane, "RX 7900 XTX #2 (local-rocm1)".
const NAMES = {
    'local-gpu': 'RX 7900 XTX #1', 'local-rocm1': 'RX 7900 XTX #2', 'local-xtx': 'Both XTXs (two-card runs: #1 + #2)',
    'laptop-4090': 'RTX 4090 Laptop', 'laptop-3060': 'RTX 3060 (laptop eGPU)', 'local-3060': 'RTX 3060 (desktop slot)',
    cloud: 'Cloud (API models)', chat: "Chat's own engine",
};
const jparse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

function plainName(l, runtime = {}) {
    const card = NAMES[l.lane] || runtime.gpu || null;
    return card ? `${card} (${l.lane})` : l.lane;
}

/**
 * @param {object} o
 * @param {Array} o.shown         records already listed (the take-over's), by lane
 * @param {Array} o.lanes         queue.lanes() rows
 * @param {object} o.q            queuestate read(): {running: {lane: item}, runtimes: {lane: runtime}}
 * @param {object|null} o.lab     the lane manager's state() ({phase, lane, sticky}) or null
 * @param {object} o.launch       the core's launchState() ({ownServer, ...})
 * @param {object} o.pending      lane -> pending item count
 * @param {Function|null} o.experimentOf  (running item) -> { id, title, kind } (lib/itemexperiment.js); a running lane's record carries it
 */
function laneRecords({ shown = [], lanes = [], q = {}, lab = null, launch = {}, pending = {}, experimentOf = null } = {}) {
    const seen = new Set(shown.map((r) => r.lane));
    const out = [];
    // what keeps the two-card lane (local-xtx: XTX #1 + #2 together) from starting: the single-card lanes busy or held
    const byName = Object.fromEntries(lanes.filter(Boolean).map((l) => [l.lane, l]));
    const blockers = ['local-gpu', 'local-rocm1'].filter((n) => (q.running || {})[n] || (byName[n] && byName[n].paused));
    for (const l of lanes) {
        if (!l || !l.lane || seen.has(l.lane)) continue;
        // a retired lane (local-3060: its runner stopped, the 3060 runs as laptop-3060) shows only while it has work
        if (l.lane === 'local-3060' && !(q.running || {})[l.lane] && !(pending[l.lane] > 0)) continue;
        // cloud runs API models, not local hardware that can be taken over for local chat
        if (l.lane === 'cloud') continue;
        const runtime = (q.runtimes || {})[l.lane] || jparse(l.runtime_json);
        const item = (q.running || {})[l.lane] || null;
        const held = Array.isArray(l.held) ? l.held : [];
        const base = { id: l.lane, lane: l.lane, kind: 'lane', title: plainName(l, runtime), devices: held.length ? held : (runtime.devices || []), since: null, actions: [], pending: pending[l.lane] || 0,
            experiment: item && experimentOf ? experimentOf(item) : null };
        if (l.lane === 'chat') {
            if (!l.paused && !launch.ownServer) continue;   // no engine of the dashboard's own: nothing to show
            const labs = lab && lab.phase && lab.phase !== 'idle';
            out.push({ ...base, state: 'lent', status: `the dashboard's own engine${labs ? ' (the Lab manager\'s local model)' : ''} holds ${held.join(', ') || 'a card'}`, since: l.paused_at || null,
                actions: labs ? [{ id: 'lab-return', label: 'Return to the tests', style: 'primary', post: '/api/lab-manager/return', body: { lane: lab.lane } }]
                    : [{ id: 'chat-stop', label: "Stop Chat's engine", style: 'primary', post: '/api/lanes/chat/stop', body: {}, confirm: "Stop the model the Chat tab is running? Its card goes back to the tests." }] });
            continue;
        }
        if (l.paused && l.paused_by === 'lab-manager') {
            const mine = lab && lab.lane === l.lane ? lab : null;
            const what = !mine ? 'held by the Lab manager' : mine.phase === 'waiting' ? `held for the Lab manager${mine.sticky ? "'s chat with you" : "'s check-in"}: waiting for ${item && item.label ? item.label : 'its item'} to end`
                : mine.phase === 'running' ? `lent to the Lab manager${mine.sticky ? ' (your local chat)' : ' (a check-in)'}: its local model is up`
                    : `lent to the Lab manager: ${mine.phase}`;
            out.push({ ...base, state: 'lent', status: what, since: l.paused_at || null,
                actions: [{ id: 'lab-return', label: 'Return to the tests', style: 'primary', post: '/api/lab-manager/return', body: { lane: l.lane } }] });
            continue;
        }
        if (l.paused) {
            const retired = l.lane === 'local-3060' ? 'retired lane (the 3060 now runs as laptop-3060) · ' : '';
            out.push({ ...base, state: 'paused', status: `${retired}paused by ${l.paused_by || 'someone'}${l.note ? `: ${String(l.note).slice(0, 160)}` : ''}${pending[l.lane] ? ` · ${pending[l.lane]} waiting` : ''}`, since: l.paused_at || null,
                actions: [{ id: 'resume', label: 'Resume', style: 'primary', post: '/api/queue/lane', body: { lane: l.lane, paused: false, note: 'resumed from the Chat tab' }, confirm: `Resume ${plainName(l, runtime)}? Its next item starts.` }] });
            continue;
        }
        const both = l.lane === 'local-xtx';
        const t0 = item && item.started_at ? Date.parse(String(item.started_at).replace(' ', 'T').replace(/(\d)$/, '$1Z')) : NaN;
        const mins = Number.isFinite(t0) ? ` · ${Math.max(0, Math.round((Date.now() - t0) / 60000))} min in` : '';
        const running = item ? `running ${item.label || `item ${item.id}`}${both ? ' on both cards' : ''}${mins}${item.id != null ? ` (item ${item.id})` : ''}` : both ? `idle (uses both cards)${blockers.length ? ` · blocked by ${blockers.join(' and ')}` : ''}` : 'idle';
        out.push({ ...base, state: item ? 'running' : 'idle', status: `${running}${base.pending ? ` · ${base.pending} waiting` : ''}`, since: item ? (item.started_at || null) : null,
            ...(item ? { item: { id: item.id, label: item.label } } : {}),
            actions: [{ id: 'pause', label: item ? 'Pause after this item' : 'Pause', post: '/api/queue/lane', body: { lane: l.lane, paused: true, note: 'paused from the Chat tab' }, confirm: `Pause ${plainName(l, runtime)}?${item ? ' Its running item finishes first; nothing new starts.' : ' Nothing new starts on it.'}` }] });
    }
    return out;
}

module.exports = { laneRecords, plainName, NAMES };
