'use strict';
// The liveness of the engine Chat attached to (handoff C, 12-10; server4.js attachedEngine). The engine a lane kept
// for a take-over can die under Chat -- the runner stopped it, or it crashed -- and then Chat must let go instead of
// routing to a dead port, holding the lane's cards and refusing a new launch with "another engine is running".
//
// attachedEngineIsDead(attached, killFn): attached is the attachedEngine record (or null); killFn is process.kill.
// ESRCH means the pid is gone. Any other error (EPERM: the pid exists, owned by someone else) or a clean return means
// it is alive or unknown -- never reap on unknown. A record without a pid cannot be probed: not dead.
function attachedEngineIsDead(attached, killFn) {
    if (!attached || !attached.pid) return false;
    try { killFn(Number(attached.pid), 0); return false; }
    catch (err) { return !!(err && err.code === 'ESRCH'); }
}

module.exports = { attachedEngineIsDead };