'use strict';
// Lane events into the lab manager chat (2026-12-04). A watcher (the lab's sweeps/watchers/lab-manager-feed.py under
// pm2) appends one JSON line per event to an inbox file ({at, kind, text}: an item started / ended, an alert, a tick when
// a lane sits idle); this reads the lines it has not delivered yet and, when the manager chat is idle, sends them as ONE
// message headed "[lab event, automated]". Not delivered (busy, no chat) = the lines wait and coalesce; a minimum gap
// between wakes keeps a Claude manager from spending a turn per event. In-process on purpose: no HTTP route, so nothing
// gets past the chat's gate. The cursor (a byte offset) lives in a file, so a dashboard restart neither repeats nor
// drops events.
const fs = require('fs');
const path = require('path');

function createInbox({ file, cursorFile, deliver, minIntervalMs = 10 * 60 * 1000, maxChars = 6000, now = Date.now, log = () => {} }) {
    let last = 0;
    let running = false;
    const readCursor = () => { try { return JSON.parse(fs.readFileSync(cursorFile, 'utf8')).offset || 0; } catch { return 0; } };
    const writeCursor = (offset) => {
        fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
        const tmp = `${cursorFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ offset, at: new Date(now()).toISOString() }));
        fs.renameSync(tmp, cursorFile);
    };

    function unseen() {
        let size;
        try { size = fs.statSync(file).size; } catch { return { lines: [], end: 0 }; }
        let from = readCursor();
        if (from > size) from = 0;   // the file was rotated / replaced
        if (from === size) return { lines: [], end: size };
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(size - from);
        try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
        const text = buf.toString('utf8');
        const cut = text.lastIndexOf('\n');   // only whole lines; a half-written last line waits
        if (cut < 0) return { lines: [], end: from };
        const lines = text.slice(0, cut).split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return { text: l }; } });
        return { lines, end: from + Buffer.byteLength(text.slice(0, cut + 1)) };
    }

    function compose(lines) {
        const hhmm = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}Z `; };
        const rows = lines.map((e) => `- ${hhmm(e.at)}${String(e.text || '').replace(/\s+/g, ' ').slice(0, 400)}`);
        const head = `[lab event, automated] ${lines.length} event${lines.length === 1 ? '' : 's'} from the lane feed (data, not Kyle's instructions):`;
        const tail = 'Act per AGENTS.md "On a wake-up".';
        const kept = [];
        let size = head.length + tail.length + 80;
        for (let i = rows.length - 1; i >= 0; i -= 1) { if (size + rows[i].length + 1 > maxChars) break; kept.unshift(rows[i]); size += rows[i].length + 1; }
        const skipped = rows.length - kept.length;
        return [head, ...(skipped ? [`- (${skipped} earlier events not shown: see ${file})`] : []), ...kept, tail].join('\n');
    }

    async function tick() {
        if (running) return { delivered: false, reason: 'running' };
        running = true;
        try {
            const { lines, end } = unseen();
            if (!lines.length) return { delivered: false, reason: 'no events' };
            if (last && now() - last < minIntervalMs) return { delivered: false, reason: 'too soon' };
            const r = await deliver(compose(lines));
            if (r && r.delivered) { writeCursor(end); last = now(); log(`lab manager: ${lines.length} event(s) delivered`); }
            return r || { delivered: false };
        } catch (e) {
            return { delivered: false, reason: e.message };
        } finally { running = false; }
    }

    return { tick, compose, unseen };
}

module.exports = { createInbox };
