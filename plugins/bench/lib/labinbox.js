'use strict';
// The lab manager's inbox (2026-12-04; moved from the core into the bench plugin the same day). A watcher (the lab's
// sweeps/watchers/lab-manager-feed.py under pm2) appends one JSON line per event to an inbox file ({at, kind, text}: an
// item started / ended, an alert, a tick when a lane sits idle). This reads the lines the THREAD has not seen yet (a
// byte-offset cursor per thread, in a file, so a dashboard restart neither repeats nor drops events) and turns them into
// one short "[lab event, automated]" message -- a line per lane, the alerts, the last tick (compose, 12-04: never every raw line; starts of items
// that also ended dropped, counts per lane). The cursor moves only once the message reached the agent (commit).
const fs = require('fs');
const path = require('path');

const ITEM_RE = /^(STARTED|ENDED)\s+(\d+)\s+(?:(done|failed|error|cancelled|aborted|stopped|interrupted|skipped)\s+)?(\S+)(?:\s+(\S+))?/;

function createInbox({ file, cursorFile, maxChars = 6000 }) {
    const readCursor = () => { try { return Number(JSON.parse(fs.readFileSync(cursorFile, 'utf8')).offset) || 0; } catch { return 0; } };
    function commit(offset) {
        fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
        const tmp = `${cursorFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ offset, at: new Date().toISOString() }));
        fs.renameSync(tmp, cursorFile);
    }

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

    const stamp = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}Z `; };
    const row = (e) => `- ${stamp(e.at)}${String(e.text || '').replace(/\s+/g, ' ').slice(0, 400)}`;

    // THE EVENTS AS ONE SHORT MESSAGE (2026-12-04; Kyle: "a giant scrolling wall of text"): never every raw line. A line per lane --
    // what ended with each outcome counted (the items listed when few), what started and still runs -- then the alerts (newest 3), the
    // last tick, and where the raw lines are; the per-item DIGEST lines (newest 6) under the lanes. details(): the raw lines themselves, for the page's "show events (N)" fold only.
    const clip = (t, n) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };
    function compose(lines, { catchUp = false } = {}) {
        const n = lines.length;
        const head = catchUp
            ? `[lab event, automated] catch-up: ${n} event${n === 1 ? '' : 's'} from the lane feed arrived while no agent was running this thread (data, not Kyle's instructions):`
            : `[lab event, automated] ${n} event${n === 1 ? '' : 's'} from the lane feed (data, not Kyle's instructions):`;
        const lanes = new Map(), ended = new Set(), alerts = [], other = [], digests = [];
        const lane = (l) => { if (!lanes.has(l)) lanes.set(l, { ended: [], started: [] }); return lanes.get(l); };
        let lastTick = null;
        for (const e of lines) {
            const t = String(e.text || ''), m = ITEM_RE.exec(t);
            if (m && m[1] === 'ENDED') {
                ended.add(m[2]);
                const r = /\(((?:pass|fail|solved|ok|error|timeout)[^)]*)\)\s*$/i.exec(t);
                const outcome = r ? r[1].split(/\s+/)[0].toLowerCase().replace(/^solved$|^ok$/, 'pass') : (m[3] || 'ended');
                lane(m[4]).ended.push({ id: m[2], outcome, detail: r ? r[1] : (m[3] || '') });
            } else if (m && m[1] === 'STARTED') lane(m[4]).started.push({ id: m[2], label: m[5] || '' });
            else if (e.kind === 'digest' || /^DIGEST\b/.test(t)) digests.push(e);   // one per finished item (sweeps/watchers/lab_item_digest.py)
            else if (e.kind === 'alert' || /^ALERT\b/.test(t)) alerts.push(e);
            else if (e.kind === 'tick') lastTick = e;
            else other.push(e);
        }
        const rows = [];
        for (const [l, x] of lanes) {
            const bits = [];
            if (x.ended.length) {
                const by = {};
                for (const it of x.ended) by[it.outcome] = (by[it.outcome] || 0) + 1;
                const counts = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([o, v]) => `${o} ${v}`).join(', ');
                const few = x.ended.length <= 4 ? `: ${x.ended.map((it) => `${it.id} ${it.detail}`.trim()).join(', ')}` : '';
                bits.push(`${x.ended.length} ended (${counts})${few}`);
            }
            const running = x.started.filter((it) => !ended.has(it.id));
            if (running.length) bits.push(`running ${running.slice(-2).map((it) => `${it.id} ${clip(it.label, 70)}`).join(', ')}${running.length > 2 ? ` (+${running.length - 2})` : ''}`);
            else if (x.started.length) bits.push(`${x.started.length} started and ended`);
            rows.push(`- ${l}: ${bits.join('; ')}`);
        }
        for (const e of digests.slice(-6)) rows.push(`- ${clip(e.text, 360)}`);
        if (digests.length > 6) rows.push(`- (+${digests.length - 6} more digests in the raw lines)`);
        if (alerts.length) rows.push(`- alert${alerts.length === 1 ? '' : 's'} ${alerts.length}: ${alerts.slice(-3).map((e) => `${stamp(e.at)}${clip(e.text, 220)}`).join(' | ')}${alerts.length > 3 ? ` (+${alerts.length - 3} older)` : ''}`);
        if (lastTick) rows.push(`- last tick: ${stamp(lastTick.at)}${clip(lastTick.text, 160)}`);
        if (other.length) rows.push(`- ${other.length} other: ${clip(other[other.length - 1].text, 160)}`);
        const tail = `Raw lines: ${file} (${n} line${n === 1 ? '' : 's'} at its end). Act per AGENTS.md "On a wake-up".`;
        let text = [head, ...rows, tail].join('\n');
        if (text.length > maxChars) text = [head, ...rows.map((r) => clip(r, Math.max(80, Math.floor((maxChars - head.length - tail.length) / Math.max(1, rows.length)) - 2))), tail].join('\n');
        return text;
    }
    const details = (lines) => lines.map(row);

    return { unseen, compose, details, commit, cursor: readCursor };
}

module.exports = { createInbox };
