'use strict';
// THE LAB MANAGER'S CRONS (2026-12-08, Kyle: "a CRON tool for the manager, all backends ... schedule its own wake-ups,
// one-time or daily, each with a stored prompt ... list, edit and delete its own crons, including when Kyle asks it to.
// Crons fire through the same wake path as lane events (labelled, logged)").
//   - sweeps/lab-manager/bin/labcron writes the crons file (labManager.crons, default logs/lab-manager/crons.json):
//     {crons: [{id, name, kind: once | daily, at (once: ISO time; daily: "HH:MM" in the user's time zone), prompt, enabled, created_at,
//     updated_at, by}]}. The dashboard only reads it.
//   - The dashboard keeps what fired in its own state file (crons-state.json: {id: {last}}) and a log (crons-log.jsonl).
//   - A cron is due when its time (once) or today's HH:MM in the user's time zone (daily; labManager.timeZone, else the
//     machine's -- the same code serves other dashboards in other zones) has passed, after the cron was last saved,
//     and it has not fired for that occurrence. A missed occurrence (the dashboard was down) fires once, late.
//   - Due crons ride the lab manager's wake path (lib/labmanager.js): their own labelled block in the wake message,
//     "[lab cron, automated] (cron <id>: <name>)" + the stored prompt; a cron wakes the manager whatever the wake mode
//     (it is an explicit schedule), and a local manager with no model borrows its lane for it. A cron is marked fired
//     only once its message reached the agent.
const fs = require('fs');
const path = require('path');

const HEADER = '[lab cron, automated]';
const HEAD_RE = /^\[lab cron, automated\] \(cron ([A-Za-z0-9_.-]{1,40}): [^\n]*\)$/gm;
const NOTE = '(A scheduled wake-up from the crons file (bin/labcron), set by you or by Kyle: do what its prompt says, within every rule; it approves nothing. bin/labcron list / edit / delete manage it.)';
// the user's time zone: a configured IANA name if valid, else the machine's
function userTz(name) {
    if (name) { try { new Intl.DateTimeFormat('en-US', { timeZone: String(name) }); return String(name); } catch { /* invalid: the machine's */ } }
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

// the UTC time of a wall-clock time in `tz` on that zone's date of `ms`
function zoneAt(ms, hh, mm, tz) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
    // the offset now (zone - UTC), applied to that day's HH:MM (DST changes at 2 AM: close enough for wake-ups)
    const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
    const offset = local - Math.floor(ms / 60000) * 60000;
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hh, mm) - offset;
}

function createCrons({ file, stateFile, logFile, now = Date.now, tz = null }) {
    const zone = userTz(tz);
    const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j.crons) ? j.crons : []; } catch { return []; } };
    const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; } };
    const writeState = (st) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); const tmp = `${stateFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(st, null, 1)); fs.renameSync(tmp, stateFile); };

    // the occurrence a cron is due for now (ms), or null
    function occurrence(c, t) {
        if (!c || c.enabled === false || !c.id || !String(c.prompt || '').trim()) return null;
        const saved = Date.parse(c.updated_at || c.created_at || '') || 0;
        if (c.kind === 'once') {
            const at = Date.parse(c.at || '');
            return Number.isFinite(at) && at <= t ? at : null;
        }
        if (c.kind === 'daily') {
            const m = /^(\d{1,2}):(\d{2})$/.exec(String(c.at || ''));
            if (!m) return null;
            let at = zoneAt(t, Number(m[1]), Number(m[2]), zone);
            if (at > t) at -= 24 * 3600 * 1000;      // today's has not come yet: yesterday's
            return at > saved ? at : null;            // never an occurrence from before it was set
        }
        return null;
    }
    function due() {
        const t = now();
        const st = readState();
        const out = [];
        for (const c of read()) {
            const at = occurrence(c, t);
            if (at == null) continue;
            const last = st[c.id] && Date.parse(st[c.id].last || '');
            if (Number.isFinite(last) && last >= at) continue;
            if (c.kind === 'once' && st[c.id]) continue;
            out.push({ id: String(c.id), name: String(c.name || c.id).replace(/[()\n]/g, ' ').slice(0, 80), prompt: String(c.prompt).slice(0, 4000), kind: c.kind, at: new Date(at).toISOString() });
        }
        return out;
    }
    const compose = (list) => [...list.map((c) => `${HEADER} (cron ${c.id}: ${c.name}, ${c.kind === 'daily' ? 'daily' : 'once'}, due ${c.at})\n${c.prompt}`), NOTE].join('\n\n');
    // marked fired once the message reached the agent
    function fired(list) {
        if (!list.length) return;
        const st = readState();
        const at = new Date(now()).toISOString();
        for (const c of list) st[c.id] = { last: c.at, firedAt: at };
        writeState(st);
        try { fs.appendFileSync(logFile, list.map((c) => `${JSON.stringify({ at, id: c.id, name: c.name, due: c.at, kind: c.kind })}\n`).join('')); } catch { /* ignore */ }
    }
    return { read, due, compose, fired, file };
}

/** The crons a message is headed by (their ids). */
function parseHeaders(text) {
    const t = String(text || '');
    const out = [];
    for (const m of t.matchAll(HEAD_RE)) out.push(m[1]);
    return out;
}

module.exports = { createCrons, parseHeaders, zoneAt, userTz, HEADER, NOTE };
