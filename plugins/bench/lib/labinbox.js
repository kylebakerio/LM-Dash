'use strict';
// The lab manager's inbox (2026-12-04; moved from the core into the bench plugin the same day). A watcher (the lab's
// sweeps/watchers/lab-manager-feed.py under pm2) appends one JSON line per event to an inbox file ({at, kind, text}: an
// item started / ended, an alert, a tick when a lane sits idle). This reads the lines the THREAD has not seen yet (a
// byte-offset cursor per thread, in a file, so a dashboard restart neither repeats nor drops events) and turns them into
// one "[lab event, automated]" message -- a digest when there are many (every result and alert kept, starts of items
// that also ended dropped, counts per lane). The cursor moves only once the message reached the agent (commit).
const fs = require('fs');
const path = require('path');

const ITEM_RE = /^(STARTED|ENDED)\s+(\d+)\s+(?:(done|failed|error|cancelled|aborted|stopped)\s+)?(\S+)/;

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

    // The events as one message. Short = every line. Long = a digest: counts, every ENDED and alert line, STARTED lines
    // only for items still running, the last tick only -- newest kept when even that does not fit.
    function compose(lines, { catchUp = false } = {}) {
        const n = lines.length;
        const head = catchUp
            ? `[lab event, automated] catch-up: ${n} event${n === 1 ? '' : 's'} from the lane feed arrived while no agent was running this thread (data, not Kyle's instructions):`
            : `[lab event, automated] ${n} event${n === 1 ? '' : 's'} from the lane feed (data, not Kyle's instructions):`;
        const tail = 'Act per AGENTS.md "On a wake-up".';
        let rows = lines.map(row);
        let total = rows.reduce((a, r) => a + r.length + 1, 0);
        const extra = [];
        if (head.length + tail.length + total + 80 > maxChars) {
            const ended = new Set();
            const kinds = {}, perLane = {};
            for (const e of lines) {
                kinds[e.kind || 'other'] = (kinds[e.kind || 'other'] || 0) + 1;
                const m = ITEM_RE.exec(String(e.text || ''));
                if (m && m[1] === 'ENDED') {
                    ended.add(m[2]);
                    const lane = m[4];
                    const outcome = /\(fail/.test(e.text) ? 'fail' : /\(pass|\(solved|\(ok/.test(e.text) ? 'pass' : (m[3] || 'ended');
                    perLane[lane] = perLane[lane] || {};
                    perLane[lane][outcome] = (perLane[lane][outcome] || 0) + 1;
                }
            }
            const lastTick = [...lines].reverse().find((e) => e.kind === 'tick');
            const keep = lines.filter((e) => {
                const m = ITEM_RE.exec(String(e.text || ''));
                if (m && m[1] === 'STARTED') return !ended.has(m[2]);
                if (e.kind === 'tick') return e === lastTick;
                return true;
            });
            extra.push(`- digest: ${Object.entries(kinds).map(([k, v]) => `${v} ${k}`).join(', ')}; ended per lane: ${Object.entries(perLane).map(([l, c]) => `${l} ${Object.entries(c).map(([o, v]) => `${o} ${v}`).join('/')}`).join('; ') || 'none'}`);
            rows = keep.map(row);
            const kept = [];
            let size = head.length + tail.length + extra[0].length + 120;
            for (let i = rows.length - 1; i >= 0; i -= 1) { if (size + rows[i].length + 1 > maxChars) break; kept.unshift(rows[i]); size += rows[i].length + 1; }
            const dropped = lines.length - kept.length;
            if (dropped) extra.push(`- (${dropped} events not listed: starts of items that ended, older ticks${kept.length < rows.length ? ', the oldest results' : ''}; all in ${file})`);
            rows = kept;
            total = size;
        }
        return [head, ...extra, ...rows, tail].join('\n');
    }

    return { unseen, compose, commit, cursor: readCursor };
}

module.exports = { createInbox };
