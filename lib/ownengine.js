'use strict';
// THE DASHBOARD'S OWN ENGINE ACROSS A RESTART (2026-12-07). Kyle: after `pm2 restart dashboard` "the dashboard-launched
// model dies and is not brought back" -- the Lab manager's local model was gone and nothing said so. The engine is the
// dashboard's child (its log is read from the child's stdout), so it cannot outlive the dashboard; it is LAUNCHED AGAIN
// instead, exactly as it ran: /api/start writes the record below with the final command line (the card it picked, its port,
// its engine variables), and the next dashboard start replays it through /api/start -- the same allowlist, memory gate,
// model/build check and card guard as any start. The record goes when the engine ends for any other reason (Stop, a crash,
// a failed load): only a restart brings an engine back, and only once. A start the lane manager made (its borrow between
// two queue items) is never replayed: its lane is given back at start.
//
// The record: { at, pid, origin, model, cards, body: {/api/start body: rawCommand, env, needs, ...} }.
const fs = require('fs');
const path = require('path');

function createOwnEngine({ file, now = () => Date.now(), log = () => {}, pidAlive = defaultAlive, readCmdline = defaultCmdline, kill = (pid, sig) => process.kill(pid, sig), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    let state = { state: null, error: null, model: null, cards: null, at: null };   // the last restart's relaunch, for the chat

    function read() {
        try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && j.body && typeof j.body.rawCommand === 'string' ? j : null; } catch { return null; }
    }
    function write(rec) {
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(`${file}.tmp`, JSON.stringify({ at: new Date(now()).toISOString(), ...rec }, null, 1));
            fs.renameSync(`${file}.tmp`, file);
            return true;
        } catch (err) { log(`[own-engine] could not save ${file}: ${err.message}`); return false; }
    }
    function clear(why) {
        let had = false;
        try { fs.rmSync(file); had = true; } catch { /* none */ }
        if (had && why) log(`[own-engine] record cleared: ${why}`);
        return had;
    }

    /** Clear the record only if it is still this engine's (a newer start may have written its own meanwhile). */
    function clearIf(pid, why) {
        const rec = read();
        if (!rec || Number(rec.pid) !== Number(pid)) return false;
        return clear(why);
    }
    /** At start: is there an engine to bring back? {rec} | {rec: null, why} */
    function pending() {
        const rec = read();
        if (!rec) return { rec: null, why: 'none' };
        if (rec.origin === 'lane-manager') { clear('a lane-manager borrow is not brought back (its lane is given back at start)'); return { rec: null, why: 'lane-manager' }; }
        return { rec };
    }

    /** The recorded engine still running (a dashboard that died without stopping it: its log pipe is gone, so it is no use
     *  to us and holds the card and the port): stop it -- its own pid, only while its command line is still the recorded
     *  launch's program and model. -> 'none' | 'stopped' | 'foreign' */
    async function stopOrphan(rec, { waitMs = 15000 } = {}) {
        const pid = Number(rec && rec.pid);
        if (!(pid > 0) || !pidAlive(pid)) return 'none';
        const argv = readCmdline(pid) || [];
        const cmd = String((rec.body && rec.body.rawCommand) || '');
        const model = (/(?:^|\s)(?:-m|--model)\s+(\S+)/.exec(cmd) || [])[1] || null;
        const prog = (/^\s*(\S+)/.exec(cmd) || [])[1] || null;
        const same = argv.length && model && argv.includes(model) && (argv.some((a) => a === prog) || path.basename(String(argv[0] || '')) === path.basename(String(prog || '')));
        if (!same) return 'foreign';
        log(`[own-engine] the engine from before the restart still runs (pid ${pid}): stopping it to launch it again`);
        try { kill(pid, 'SIGTERM'); } catch { return 'none'; }
        const t0 = now();
        while (pidAlive(pid) && now() - t0 < waitMs) await sleep(250);
        if (pidAlive(pid)) { try { kill(pid, 'SIGKILL'); } catch { /* gone */ } await sleep(500); }
        return 'stopped';
    }

    return {
        read, write, clear, clearIf, pending, stopOrphan,
        status: () => ({ ...state }),
        setStatus: (s) => { state = { ...state, ...s }; return { ...state }; },
    };
}

function defaultAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); } }
function defaultCmdline(pid) { const raw = require('./procsafe').readCmdline(pid); return raw == null ? null : raw.split('\0').filter(Boolean); }   // procsafe: a wedged model server must not freeze the dashboard (2026-12-09)

module.exports = { createOwnEngine };
