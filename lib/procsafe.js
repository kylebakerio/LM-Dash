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

/** { state, rss (bytes) } from /proc/<pid>/stat (it takes no memory-map lock), or null */
function statOf(pid, procRoot = '/proc') {
    try {
        const s = fs.readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf8');
        const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
        const pages = Number(f[21]);
        return { state: f[0], rss: Number.isFinite(pages) ? pages * PAGE : null };
    } catch { return null; }
}
/** resident bytes from /proc/<pid>/stat, or null */
function rssBytes(pid, procRoot = '/proc') { const st = statOf(pid, procRoot); return st ? st.rss : null; }

/** Could a read of this process's /proc files wait on a lock? A big one (a model server maps tens of GB) or one in uninterruptible
 *  sleep (D: e.g. a server being torn down by the GPU driver, stuck in exit_mm: 12-09 2 AM, a RSS already under the big line froze
 *  the dashboard a second time). -> { skip: true } for a zombie (nothing to read), { risky }, or null (no stat: gone / a test's fake). */
function judge(pid, opts) {
    const { procRoot = '/proc', bigBytes = BIG_BYTES } = opts;
    const st = opts.rss != null ? { state: opts.state || 'S', rss: opts.rss } : statOf(pid, procRoot);
    if (!st) return { risky: false, skip: false };
    if (st.state === 'Z' || st.state === 'X' || st.state === 'x') return { risky: false, skip: true };
    return { risky: (st.rss != null && st.rss >= bigBytes) || st.state === 'D', skip: false };
}
function stuckNow(pid, t) {
    const until = stuck.get(pid);
    if (until == null) return false;
    if (t < until) return true;
    stuck.delete(pid);
    return false;
}

/**
 * /proc/<pid>/<name> (cmdline, environ, status, ...) as raw text, or null: gone, unreadable, or one that is not answering (then the
 * pid is skipped for skipMs without another try). A risky process (see judge) is read through a child `cat` under a deadline;
 * the rest directly. opts: { procRoot, rss, state (when the caller has them), bigBytes, timeoutMs, skipMs, now, spawn (tests) }.
 */
function readProcFile(pid, name, opts = {}) {
    const { procRoot = '/proc', timeoutMs = 600, skipMs = 5 * 60 * 1000, now = Date.now, spawn = spawnSync } = opts;
    if (!/^[a-z_]+$/.test(String(name))) return null;
    const file = path.join(procRoot, String(pid), name);
    const t = now();
    if (stuckNow(pid, t)) return null;
    const j = judge(pid, opts);
    if (j.skip) return '';
    if (!j.risky) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
    const r = spawn('cat', [file], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' });
    if (r.error || r.signal) { stuck.set(pid, t + skipMs); return null; }   // missed the deadline (ETIMEDOUT / killed)
    return r.status === 0 ? String(r.stdout || '') : null;
}
const readCmdline = (pid, opts = {}) => readProcFile(pid, 'cmdline', opts);

/** The texts of /proc/<pid>/fdinfo/* (the GPU memory an AMD process holds is in them; the driver answers them, and a driver tearing
 *  a process down can hold them): directly for a quiet process, for a risky one in one child under a deadline. -> string[] */
function readFdinfos(pid, opts = {}) {
    const { procRoot = '/proc', timeoutMs = 800, skipMs = 5 * 60 * 1000, now = Date.now, spawn = spawnSync } = opts;
    const dir = path.join(procRoot, String(pid), 'fdinfo');
    const t = now();
    if (stuckNow(pid, t)) return [];
    const j = judge(pid, opts);
    if (j.skip) return [];
    if (!j.risky) {
        let fds = [];
        try { fds = fs.readdirSync(dir); } catch { return []; }
        const out = [];
        for (const fd of fds) { try { out.push(fs.readFileSync(path.join(dir, fd), 'utf8')); } catch { /* closed meanwhile */ } }
        return out;
    }
    const r = spawn('sh', ['-c', 'for f in "$1"/*; do printf "\\n@@FD@@\\n"; cat "$f" 2>/dev/null; done', 'sh', dir], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
    if (r.error || r.signal) { stuck.set(pid, t + skipMs); return []; }
    return String(r.stdout || '').split('\n@@FD@@\n').slice(1);
}

/** Every process as { pid, ppid, state, rss, cmd } (cmd '' when it would not answer): the table the lane and safety code reads. */
function scanProcs(opts = {}) {
    const { procRoot = '/proc' } = opts;
    const procs = [];
    let names = [];
    try { names = fs.readdirSync(procRoot); } catch { return procs; }
    for (const d of names) {
        if (!/^\d+$/.test(d)) continue;
        try {
            const stat = fs.readFileSync(path.join(procRoot, d, 'stat'), 'utf8');
            const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
            const rss = Number(f[21]) * PAGE;
            const raw = readCmdline(Number(d), { ...opts, rss, state: f[0] });
            // one that did not answer stays in the table (its parent, its ports and its VRAM still belong to its lane), with no command
            procs.push({ pid: Number(d), ppid: Number(f[1]), state: f[0], rss, cmd: raw == null ? '' : raw.replace(/\0/g, ' ') });
        } catch { /* exited meanwhile */ }
    }
    return procs;
}
/** `ps -eo args` without ps: one line per process (ps reads every command line in the dashboard's thread of control and waits with the first that will not answer) */
function processArgs(opts = {}) { return scanProcs(opts).map((p) => p.cmd.trim()).filter(Boolean); }
/** `pgrep -af <regex>` without pgrep (-f reads every command line too): "pid cmdline" lines for those that match */
function pgrepLines(re, opts = {}) { const rx = re instanceof RegExp ? re : new RegExp(re); return scanProcs(opts).filter((p) => rx.test(p.cmd)).map((p) => `${p.pid} ${p.cmd.trim()}`); }

function _reset() { stuck.clear(); }

module.exports = { readCmdline, readProcFile, readFdinfos, scanProcs, processArgs, pgrepLines, rssBytes, statOf, BIG_BYTES, _reset, _stuck: stuck };
