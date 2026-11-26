'use strict';
// What may touch this machine's cards while the queue has work on them (moved from lib/gpusafety.js, 2026-11-26; the
// history is there). The dashboard asks before every --list-devices probe (deviceProbe.busy / hardBusy) and before
// every launch (launch.busyCards).
//   localQueueWork(procs)    the local lanes whose queue runner has processes under it (an idle runner has none)
//   hardBusyReason({...})    why NO probe may run, an explicit "probe now" included, or null
//   lockHeld()               a codebench battery holds /tmp/codebench-lldash.lock (it serves the model on 8080)
const { spawnSync } = require('child_process');
const core = require('./core');

const LOCAL_LANE = /^local\b/;
const BATTERY_LOCK = '/tmp/codebench-lldash.lock';

function localQueueWork(procs) {
    const trees = core.lib('procs').laneTrees(procs || []);
    const out = [];
    for (const [lane, pids] of trees) {
        if (!LOCAL_LANE.test(lane)) continue;
        const work = pids.slice(1);   // laneTrees lists the runner itself first
        if (work.length) out.push({ lane, pids: work });
    }
    return out.sort((a, b) => a.lane.localeCompare(b.lane));
}

// The hard signals, any one enough: a running item on a local lane, a local runner with work under it (also a lane
// still loading its engine, before it marks the item running), the battery lock, a queue database that could not be
// read (not knowing is not "free").
function hardBusyReason({ runningItems = [], queueWork = [], lockHeld = false, queueUnread = false } = {}) {
    const local = (runningItems || []).filter((it) => it && LOCAL_LANE.test(String(it.lane || '')));
    if (local.length) return `queue item ${local.map((it) => it.id).join(', ')} is running on ${local.length > 1 ? 'local lanes' : 'lane ' + local[0].lane}`;
    const work = (queueWork || []).filter((w) => w && LOCAL_LANE.test(String(w.lane || '')));
    if (work.length) return `the ${work.map((w) => w.lane).join(', ')} queue runner${work.length > 1 ? 's have' : ' has'} work running`;
    if (lockHeld) return 'a benchmark battery holds the model server';
    if (queueUnread) return 'the queue state could not be read';
    return null;
}

function lockHeld() {
    try { return spawnSync('flock', ['-n', BATTERY_LOCK, 'true'], { timeout: 2000 }).status === 1; } catch { return false; }
}

module.exports = { localQueueWork, hardBusyReason, lockHeld, LOCAL_LANE, BATTERY_LOCK };
