'use strict';
// READING ANOTHER PROCESS'S COMMAND LINE WITHOUT LETTING IT FREEZE THE DASHBOARD (2026-12-09, Kyle's passphrase "swallowed
// with no response": the dashboard had not answered anything since 1:27 AM). A read of /proc/<pid>/cmdline waits for that
// process's memory-map lock. A busy llama-server with tens of GB mapped (26 GB resident, a thread in the kernel for over an
// hour) can hold it that long, and the read then simply does not return. Done in the dashboard's own thread (lib/laneprocs.js
// scanned every process every 15 s, readFileSync) it stopped the whole server: no page, no chat, no gate, until the process let go.
//
// So a read that could meet such a process runs in a child `cat` under a deadline (the kernel's wait is killable: SIGKILL ends it),
// and a pid that missed the deadline is not read again for `skipMs`. The dashboard's loop is held at most `timeoutMs`, once per
// stuck pid. Small processes cannot hold it for long and are read directly (a scan of the whole table stays cheap): `bigBytes`
// of resident memory is the line, from /proc/<pid>/stat (which takes no such lock).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PAGE = 4096;
const BIG_BYTES = 1 * 1024 * 1024 * 1024;
const stuck = new Map();   // pid -> time until which it is not read again

/** resident bytes from /proc/<pid>/stat (field 24, in pages), or null */
function rssBytes(pid, procRoot = '/proc') {
    try {
        const s = fs.readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf8');
        const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
        const pages = Number(f[21]);
        return Number.isFinite(pages) ? pages * PAGE : null;
    } catch { return null; }
}

/**
 * /proc/<pid>/cmdline as the raw text (NUL-separated), or null: gone, unreadable, or one that is not answering (then it is
 * skipped for skipMs without another try). opts: { procRoot, rss (bytes, when the caller has them), bigBytes, timeoutMs,
 * skipMs, now, spawn (tests) }.
 */
function readCmdline(pid, opts = {}) {
    const { procRoot = '/proc', bigBytes = BIG_BYTES, timeoutMs = 600, skipMs = 5 * 60 * 1000, now = Date.now, spawn = spawnSync } = opts;
    const file = path.join(procRoot, String(pid), 'cmdline');
    const t = now();
    const until = stuck.get(pid);
    if (until != null) { if (t < until) return null; stuck.delete(pid); }
    const rss = opts.rss != null ? opts.rss : rssBytes(pid, procRoot);
    // small, or no stat to judge by (a gone process, a test's fake /proc): the plain read
    if (rss == null || rss < bigBytes) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
    const r = spawn('cat', [file], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8' });
    if (r.error || r.signal) { stuck.set(pid, t + skipMs); return null; }   // missed the deadline (ETIMEDOUT / killed)
    return r.status === 0 ? String(r.stdout || '') : null;
}

function _reset() { stuck.clear(); }

module.exports = { readCmdline, rssBytes, BIG_BYTES, _reset, _stuck: stuck };
