// --- ONE VERSION OF THE SHARED CODE (2026-10-09, Kyle: "ai and lab should not be able to get out of sync") ---
// The lab dashboard (server4.js) and the public site (a public site's server.js, built on the bench plugin) are two Node processes that
// each `require` the same lib/ modules ONCE, at their own start. Restarting only the dashboard after a change to lib/models.js left
// the public site building its catalog with the old row rules for as long as it stayed up (thinking-off, advisor,
// effort and helper rows, 10-08/09).
// The dashboard is the source of truth: at start it writes the stamp of the lib/ code it loaded to
// logs/lib-stamp.json. The public server follows ON USE, with no timer and no restart: whenever its API is asked
// for data it compares that stamp with its own (the public site's server.js ensureFresh); when they differ and the files on
// disk are the dashboard's code, it loads those modules again in place and rebuilds its data. If the disk has moved
// on but the dashboard has not been restarted yet, nothing happens: the public site never runs code the lab is not
// running.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIB = __dirname;
const STAMP_FILE = path.join(LIB, '..', 'logs', 'lib-stamp.json');

/** sha1 over every lib/*.js file's name and bytes (backups excluded). */
function diskStamp(dir = LIB) {
    const h = crypto.createHash('sha1');
    for (const f of fs.readdirSync(dir).filter((n) => /\.js$/.test(n)).sort()) {
        h.update(f + '\0'); h.update(fs.readFileSync(path.join(dir, f))); h.update('\0');
    }
    return h.digest('hex').slice(0, 16);
}

const LOADED = diskStamp();   // what THIS process is running: taken when the module is first required

// A plugin's lib/ is shared code too (2026-11-26: the bench modules -- lib/models.js's row rules among them -- moved to
// plugins/bench/lib, where lib/'s stamp never saw a change). The dashboard stamps each loaded plugin's lib/ folder beside
// its own (`dirs`, by real path), and a follower compares every folder it loaded (shouldFollowDirs).
const realDir = (d) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };

function writeStamp(file = STAMP_FILE, { dirs = [] } = {}) {
    const rec = { stamp: LOADED, pid: process.pid, at: new Date().toISOString() };
    if (dirs.length) rec.dirs = Object.fromEntries(dirs.map((d) => [realDir(d), diskStamp(d)]));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(rec)); fs.renameSync(file + '.tmp', file);
    return rec;
}

function readStamp(file = STAMP_FILE) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).stamp || null; } catch { return null; }
}

/** The dashboard's stamps by folder: {<real path of lib/>: stamp, <a plugin's lib/>: stamp, ...}, or null. */
function readStamps(file = STAMP_FILE) {
    try {
        const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
        return rec.stamp ? { [realDir(LIB)]: rec.stamp, ...(rec.dirs || {}) } : null;
    } catch { return null; }
}

/** For a follower process: true when it should load the dashboard's code. */
function shouldFollow({ loaded = LOADED, source = readStamp(), disk = null } = {}) {
    if (!source || source === loaded) return false;
    return (disk || diskStamp()) === source;
}

/** The same for a follower that loaded several folders' code. `loaded` and `source`: {dir: stamp} (readStamps). True when
 *  the dashboard runs other code in at least one of them and the disk holds exactly the dashboard's in each one that
 *  differs. A folder the dashboard did not stamp is left out: a dashboard from before 2026-11-26 stamps lib/ only. */
function shouldFollowDirs({ loaded, source = readStamps(), disk = (d) => diskStamp(d) } = {}) {
    if (!loaded || !source) return false;
    const differ = Object.keys(loaded).filter((d) => source[d] && source[d] !== loaded[d]);
    return differ.length > 0 && differ.every((d) => disk(d) === source[d]);
}

/** A follower's own stamps for the folders it loads: {<real path>: stamp}. */
function stampsOf(dirs) { return Object.fromEntries(dirs.map((d) => [realDir(d), diskStamp(d)])); }

module.exports = { diskStamp, writeStamp, readStamp, readStamps, shouldFollow, shouldFollowDirs, stampsOf, LOADED, STAMP_FILE, LIB };
