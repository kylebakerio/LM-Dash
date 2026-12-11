'use strict';
// THE EXPERIMENTS REGISTRY (2026-12-03). Kyle 12-03: "there are various experiments we are running here. we should be registering
// them in the experiments page, with grids i can look at as they fill in. the 'official grid' should also have been one such
// experiment. they should include the question they attempt to answer, and method."
//
// THE REGISTRY is a lab file beside the official board, logs/experiments.json (EXPERIMENTS_FILE overrides; never in the repo: its
// text names the lab's batteries and experiments). The lab session writes it; this file only reads it:
//   { "experiments": [ { "id": "<lowercase, - _ .>", "title", "status": "running" | "queued" | "done" | "stopped" | "candidate", "started": "<date>",
//       "question", "method", "findings" (short, may be ""), "links": [ { "label", "url": "https://..." | "#<lab route>" } ],
//       "view": "verify-on-fail" (a card that keeps its own view; optional),
//       THE QUEUEING HIERARCHY (2026-12-04; optional, all or none -- see normaliseQueueing): "priority": 1 (highest) ..., "lanes": [ "<queue lane>" ],
//       "ready": true | false, "lookahead": { "<lane>": <items of it that may wait on that lane> }, "feeder": { "type": "official-fill" | "command" |
//       "queued", "entries": { "<lane>": [ "<official-fill entry>" ] } | "argv": { "<lane>": [ "python3" | "node", "/abs/script", ... "{n}" ] },
//       "match": [ "<label prefix of its items>" ], "note" },
//       "grid": null | { "columns": "set:<official set>" | [ "task", "task@L3", ... ] | "from-arms", "attempts": <boxes per problem, default the
//                 set's or 3>, "official_grid_rows": true (the official grid's own rows first: logs/official-grid.json, read, never written),
//                 "arms": [ { "label", "note", "official_entry": "<board entry id>" | "battery_like": [ "<SQL LIKE>", ... ],
//                             "battery_regex": "<JS regex>", "exclude_like": [ ... ], "attempt": <only the n-th>, "attempts": <the earliest n> } ] } } ] }
// normalise() checks every field and says what is wrong PER EXPERIMENT (`errors`): a bad arm or link is left out, a bad experiment
// (no id, a repeated id, no title) is left out with a registry-level error; one bad entry never blanks the page. Links are http(s)
// or a #route only (a javascript: link is dropped). An L2 problem id is the bare task ("task@L2" is read as "task").
//
// AN ARM is either
//   an OFFICIAL ENTRY: exactly its counted attempts as the official grid counts them (lib/officialboard.js countEntry, `detail`), queued
//     items by its fresh prefixes (as lib/queuegrid.js). `attempt: 2` keeps only each problem's second counted attempt (an official
//     row's pass 2), `attempts: 1` its first. A whole entry carries the official grid's strength (ui/shared/officialfit.js gridFit, the
//     grid's own fit; an entry not on the grid: a second fit with it added, for its row only); a restricted one none (the fit counts
//     every attempt).
//   a SET OF BATTERIES by name: battery_like (SQL LIKE as SQLite reads it: % and _, ASCII case-insensitive), AND battery_regex, minus
//     exclude_like -- matched by ONE matcher over the runs' batteries and the queue's labels together, so its counted runs and its gray
//     boxes can never disagree. Its runs are counted as the grid of any rows counts a row (countEntry `any`: the earliest `attempts`
//     scored runs per problem at whatever prompt setup, bonus tests out, a TIMEOUT a later -cont run continues counted once). An
//     INVALID- battery (a follow-up, a probe) is never an attempt of its own -- a conditional pass stamped on its source shows as the
//     source's pass, as on the official grid -- UNLESS a battery_like pattern of the arm itself starts with "INVALID-": then the
//     batteries it names are this experiment's own attempts (a last-step test's runs).
// THE QUEUE: pending items (not held, not on a paused lane) whose label the arm matches are its gray "<lane> <n>" boxes, n the
// place in that lane's queue, and a running one its running box (lib/queuegrid.js placeQueue, the queue grid's own placement). An
// arm that shows only attempt n (or the first n) gets only the queued runs that would become those attempts: a pass-2 item is a box
// on the "attempt 2" row, not on the "attempt 1" row.
// COLUMNS: a board set's problems (run or not), an explicit list in its order, or every problem an arm has a run, a queued or a
// running item on (the corpus' active problems only, as the grid of any rows).
//
// THE GRID is the grid of any rows' shape (lib/rowsgrid.js, kind 'rows'; ui/official/grid.js draws it, a click on a box the run's
// details): one row per arm, `free`, `noFit` when it has no strength. An experiment with `official_grid_rows` is the official grid's
// own (lib/officialgrid.js buildGrid over its rows + the experiment's extra entries, in memory), so its headers, strengths and column
// points are exactly the official grid's. LAB ONLY: battery names, lanes and patterns never reach the public site (publicGrid is not
// used here), and the list answer carries no pattern.
const fs = require('fs');
const path = require('path');
const OB = require('./officialboard');
const OG = require('./officialgrid');
const RG = require('./rowsgrid');
const QG = require('./queuegrid');

const FILE = process.env.EXPERIMENTS_FILE || path.join(require('./core').ROOT_DIR, 'logs', 'experiments.json');
// candidate (2026-12-03; Kyle: "Maybe instead of planned, it should just say 'candidate'? planned implies queued to me"): sketched, not queued,
// never active or waiting. "planned" (its first name) is read as candidate, so nothing disappears while the registry is switched
const STATUSES = ['running', 'queued', 'done', 'stopped', 'candidate'];
const STATUS_ALIAS = { planned: 'candidate' };
const VIEWS = new Set(['verify-on-fail']);
const ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const ARMS_MAX = 24, PATTERNS_MAX = 16, COLUMNS_MAX = 400, ATTEMPTS_MAX = 10;
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const LINK = /^(?:https?:\/\/[^\s"'<>]+|#[A-Za-z0-9/_.~%:=&?-]*)$/i;

/** A list of strings (or one) -> { list } or { error }: each non-empty, at most `max` characters, no control characters. */
function strList(v, what, max = 200) {
    const raw = v == null ? [] : Array.isArray(v) ? v : [v];
    const list = [];
    for (const x of raw) {
        if (typeof x !== 'string' || !x.trim() || x.length > max || CTRL.test(x)) return { error: `${what} must be strings of 1 to ${max} characters` };
        if (!list.includes(x.trim())) list.push(x.trim());
    }
    if (list.length > PATTERNS_MAX) return { error: `at most ${PATTERNS_MAX} ${what}` };
    return { list };
}
const count = (v) => (v == null ? null : Number.isInteger(v) && v >= 1 && v <= ATTEMPTS_MAX ? v : NaN);

/** One arm -> the arm, or null (what is wrong pushed onto `errors`). officialRows: the experiment is the official grid's own. */
function normaliseArm(a, errors, officialRows) {
    if (!isObj(a)) { errors.push('an arm that is not an object was left out'); return null; }
    const label = text(a.label, 120);
    if (!label) { errors.push('an arm without a label was left out'); return null; }
    const bad = (why) => { errors.push(`arm "${label}": ${why}; left out`); return null; };
    const entry = a.official_entry == null ? null : text(a.official_entry, 80);
    if (a.official_entry != null && !entry) return bad('official_entry must be a board entry id');
    const likes = strList(a.battery_like, 'battery_like patterns'), excl = strList(a.exclude_like, 'exclude_like patterns');
    if (likes.error) return bad(likes.error);
    if (excl.error) return bad(excl.error);
    let regex = null;
    if (a.battery_regex != null) {
        if (typeof a.battery_regex !== 'string' || !a.battery_regex || a.battery_regex.length > 300) return bad('battery_regex must be a string of 1 to 300 characters');
        try { new RegExp(a.battery_regex); } catch { return bad('battery_regex does not compile'); }
        regex = a.battery_regex;
    }
    const pattern = likes.list.length > 0 || !!regex;
    if (entry && pattern) return bad('an arm is an official entry or a set of batteries, not both');
    if (!entry && !pattern) return bad('neither an official_entry nor battery_like / battery_regex');
    if (entry && excl.list.length) return bad('exclude_like is for battery patterns, not an official entry');
    const attempt = count(a.attempt), attempts = count(a.attempts);
    if (Number.isNaN(attempt) || Number.isNaN(attempts)) return bad(`attempt and attempts are whole numbers from 1 to ${ATTEMPTS_MAX}`);
    if (attempt && attempts) return bad('attempt (only the n-th) or attempts (the earliest n), not both');
    if (officialRows && (!entry || attempt || attempts)) return bad('an official-grid experiment takes only whole official entries');
    // `group` (2026-12-03, Kyle: "all the same model rows should be clustered"): the model the arm belongs to; consecutive arms with the same
    // group get one header in the grid. Optional; never reorders the arms (the registry's order is the grid's)
    let group = null;
    if (a.group != null) { group = typeof a.group === 'string' && a.group.trim() && a.group.length <= 80 && !CTRL.test(a.group) ? a.group.trim() : null; if (!group) errors.push(`arm "${label}": group must be a short text; ignored`); }
    // `reference` (2026-12-03): an arm shown for comparison (finished official or earlier-candidate runs): drawn in the grid, marked, but not
    // counted in the experiment's progress, held runs, time remaining or state -- unless every arm is one
    let reference = false;
    if (a.reference != null) { if (typeof a.reference === 'boolean') reference = a.reference; else errors.push(`arm "${label}": reference must be true or false; ignored`); }
    return { label, note: text(a.note, 600), ...(group ? { group } : {}), ...(reference ? { reference: true } : {}), ...(entry ? { official_entry: entry } : {}), ...(likes.list.length ? { battery_like: likes.list } : {}),
        ...(regex ? { battery_regex: regex } : {}), ...(excl.list.length ? { exclude_like: excl.list } : {}), ...(attempt ? { attempt } : {}), ...(attempts ? { attempts } : {}) };
}

/** An experiment's grid -> the grid, or null (what is wrong pushed onto `errors`). */
function normaliseGrid(g, errors) {
    if (!isObj(g)) { errors.push('grid must be an object or null; no grid'); return null; }
    const officialRows = g.official_grid_rows === true;
    let columns = 'from-arms';
    if (g.columns === 'from-arms' || g.columns == null) columns = 'from-arms';
    else if (typeof g.columns === 'string' && /^set:[a-z0-9][a-z0-9_.-]{0,31}$/i.test(g.columns)) columns = g.columns;
    else if (Array.isArray(g.columns)) {
        const ids = [];
        for (const c of g.columns) {
            const s = typeof c === 'string' ? c.trim() : '';
            if (!s || s.length > 200 || CTRL.test(s)) { errors.push(`column ${JSON.stringify(c)} is not a problem id; left out`); continue; }
            const id = s.replace(/@L2$/, '');   // an L2 problem is its bare task (lib/models.js problemId)
            if (!ids.includes(id)) ids.push(id);
        }
        if (ids.length > COLUMNS_MAX) { errors.push(`at most ${COLUMNS_MAX} columns: the rest were left out`); ids.length = COLUMNS_MAX; }
        if (ids.length) columns = ids; else errors.push('the column list is empty; shown from the arms');
    } else errors.push('columns must be "set:<official set>", a list of problems or "from-arms"; shown from the arms');
    const attempts = count(g.attempts);
    if (Number.isNaN(attempts)) errors.push(`attempts must be a whole number from 1 to ${ATTEMPTS_MAX}; the default is used`);
    const arms = [];
    for (const a of Array.isArray(g.arms) ? g.arms : []) {
        if (arms.length >= ARMS_MAX) { errors.push(`at most ${ARMS_MAX} arms: the rest were left out`); break; }
        const arm = normaliseArm(a, errors, officialRows);
        if (arm) arms.push(arm);
    }
    if (!arms.length && !officialRows) errors.push('the grid has no arm');
    return { columns, attempts: Number.isNaN(attempts) ? null : attempts, official_grid_rows: officialRows, arms };
}

// THE QUEUEING HIERARCHY (2026-12-04). Kyle 12-04: "make sure the queue is kept full and that we have a hierarchy of experiment priorities to run,
// and that the auto-queue continues running experiments if it runs out of things to run. Experiments should perhaps include which lanes they can be
// run on, and so when a lane goes empty, it first asks if there are any experiments that are ready, what is the highest priority one that it can
// fit, and if not, then continues on doing fill ins." lib/autoqueue.js planFloor (the lane floor) reads `queueing`: an experiment is fed only when
// it is running or queued, ready, has a priority, a lane and a usable feeder. Feeders:
//   official-fill  entries per lane: official-fill.py --queue <entry> --next <n> --json (pass 1 only, never a held item)
//   command        argv per lane: python3 | node + an absolute script path, "{n}" replaced by the count; it prints {"items": [queue items]}
//   queued         its items are in the queue already: nothing to make (its place in the hierarchy still counts)
// match: label prefixes of its items (its look-ahead on a lane = its PENDING items there). Anything wrong is said and made safe: never fed.
const QUEUE_LANES = ['local-gpu', 'local-rocm1', 'laptop-4090', 'laptop-3060'];   // = lib/autoqueue.js QUEUE_LANES (tested); never 'cloud'
const FEEDERS = ['official-fill', 'command', 'queued'];
const PRIORITY_MAX = 99, LOOKAHEAD_MAX = 20;
const ENTRY_NAME = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
function normaliseQueueing(x, status, errors) {
    const keys = ['priority', 'lanes', 'ready', 'lookahead', 'feeder'];
    if (keys.every((k) => x[k] == null)) return null;
    if (!(Number.isInteger(x.priority) && x.priority >= 1 && x.priority <= PRIORITY_MAX)) {
        errors.push(`priority must be an integer from 1 (highest) to ${PRIORITY_MAX} (it is ${JSON.stringify(x.priority ?? null)}): not in the queueing hierarchy`);
        return null;
    }
    const lanes = [];
    for (const l of Array.isArray(x.lanes) ? x.lanes : []) {
        if (l === 'cloud') { errors.push('lane cloud: the auto-queue never feeds the cloud lane (cloud items are held for Kyle)'); continue; }
        if (!QUEUE_LANES.includes(l)) { errors.push(`lane ${JSON.stringify(l)} is not a queue lane (${QUEUE_LANES.join(', ')}); left out`); continue; }
        if (!lanes.includes(l)) lanes.push(l);
    }
    if (!lanes.length) errors.push('no lanes: never fed');
    let ready = x.ready == null ? false : x.ready;
    if (typeof ready !== 'boolean') { errors.push(`ready must be true or false (it is ${JSON.stringify(ready)}): not ready`); ready = false; }
    if (ready && status === 'candidate') { errors.push('a candidate is never ready (Kyle approves it first; then its status changes): not ready'); ready = false; }
    if (status === 'done' || status === 'stopped') ready = false;
    const lookahead = {};
    for (const [l, n] of Object.entries(isObj(x.lookahead) ? x.lookahead : {})) {
        if (!lanes.includes(l)) { errors.push(`lookahead for ${l}: not one of its lanes; left out`); continue; }
        if (!(Number.isInteger(n) && n >= 0 && n <= LOOKAHEAD_MAX)) { errors.push(`lookahead for ${l} must be an integer from 0 to ${LOOKAHEAD_MAX} (it is ${JSON.stringify(n)}); left out`); continue; }
        lookahead[l] = n;
    }
    if (x.lookahead != null && !isObj(x.lookahead)) errors.push('lookahead must be an object { lane: count }; left out');
    let feeder = null;
    const f = x.feeder;
    if (!isObj(f) || !FEEDERS.includes(f.type)) errors.push(`feeder must be an object with a type of ${FEEDERS.join(', ')} (it is ${JSON.stringify(isObj(f) ? f.type : f ?? null)}): not ready`);
    else {
        feeder = { type: f.type, entries: null, argv: null, match: [], note: text(f.note, 400) };
        for (const m of Array.isArray(f.match) ? f.match.slice(0, PATTERNS_MAX) : []) {
            if (typeof m === 'string' && m.length >= 3 && m.length <= 200 && !CTRL.test(m)) feeder.match.push(m);
            else errors.push(`feeder match ${JSON.stringify(m)}: a label prefix of 3 to 200 characters; left out`);
        }
        const perLane = (obj, what, ok) => {
            const out = {};
            for (const [l, v] of Object.entries(isObj(obj) ? obj : {})) {
                if (!lanes.includes(l)) { errors.push(`feeder ${what} for ${l}: not one of its lanes; left out`); continue; }
                const why = ok(v);
                if (why) { errors.push(`feeder ${what} for ${l}: ${why}; left out`); continue; }
                out[l] = v.slice();
            }
            return Object.keys(out).length ? out : null;
        };
        if (f.type === 'official-fill') feeder.entries = perLane(f.entries, 'entries', (v) => (Array.isArray(v) && v.length && v.length <= 8 && v.every((n) => typeof n === 'string' && ENTRY_NAME.test(n)) ? null : 'a list of 1 to 8 official-fill entry names'));
        if (f.type === 'command') feeder.argv = perLane(f.argv, 'argv', (v) => (Array.isArray(v) && v.length >= 2 && v.length <= 32 && ['python3', 'node'].includes(v[0]) && typeof v[1] === 'string' && v[1].startsWith('/')
            && v.every((a) => typeof a === 'string' && a.length <= 500 && !CTRL.test(a)) ? null : 'argv must be python3 or node, an absolute script path, then plain arguments ("{n}" = the count)'));
        if ((f.type === 'official-fill' && !feeder.entries) || (f.type === 'command' && !feeder.argv)) { errors.push(`feeder ${f.type} has nothing to run on any of its lanes: not ready`); ready = false; }
    }
    if (!feeder || !lanes.length) ready = false;
    return { priority: x.priority, lanes, ready, lookahead, feeder };
}

/** A parsed registry -> { experiments: [...], errors: [{ id, error }] } (see above). */
function normalise(raw) {
    const out = { experiments: [], errors: [] };
    const list = isObj(raw) && Array.isArray(raw.experiments) ? raw.experiments : null;
    if (!list) { if (raw != null) out.errors.push({ id: null, error: 'the registry has no "experiments" list' }); return out; }
    const seen = new Set();
    list.forEach((x, i) => {
        if (!isObj(x)) return out.errors.push({ id: null, error: `entry ${i + 1} is not an object; left out` });
        const id = typeof x.id === 'string' ? x.id.trim() : '';
        if (!ID.test(id)) return out.errors.push({ id: null, error: `entry ${i + 1}: its id must be 1 to 64 lowercase letters, digits, "-", "_" or "."; left out` });
        if (seen.has(id)) return out.errors.push({ id, error: `duplicate id ${id}: only the first is shown` });
        const title = text(x.title, 200);
        if (!title) return out.errors.push({ id, error: `${id} has no title; left out` });
        seen.add(id);
        const errors = [];
        let status = STATUS_ALIAS[x.status] || x.status;
        if (!STATUSES.includes(status)) { errors.push(`status must be one of ${STATUSES.join(', ')} (it is ${JSON.stringify(x.status ?? null)}); shown as stopped`); status = 'stopped'; }
        const links = [];
        for (const l of Array.isArray(x.links) ? x.links : []) {
            const label = isObj(l) ? text(l.label, 120) : null, url = isObj(l) ? text(l.url, 1000) : null;
            if (!label) { errors.push('a link without a label was left out'); continue; }
            if (!url || !LINK.test(url)) { errors.push(`link "${label}": only http(s) addresses and #routes (it is ${JSON.stringify(String(url ?? '').slice(0, 60))}); left out`); continue; }
            links.push({ label, url });
        }
        const view = VIEWS.has(x.view) ? x.view : null;
        if (x.view != null && !view) errors.push(`view ${JSON.stringify(x.view)} is not one this page has`);
        const grid = x.grid == null ? null : normaliseGrid(x.grid, errors);
        // the current takeaway (2026-12-03): one bold line under the title, set by tools/experiments-log.js --summary (summary_at: when)
        const summary = typeof x.summary === 'string' && x.summary.trim() ? x.summary.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX) : null;
        const queueing = normaliseQueueing(x, status, errors);
        out.experiments.push({ id, title, status, started: text(x.started, 40), question: text(x.question, 4000) || '', method: text(x.method, 8000) || '',
            findings: text(x.findings, 4000) || '', summary, summary_at: summary ? text(x.summary_at, 40) : null, links, view, grid, queueing, errors });
    });
    return out;
}

let memo = { key: null, value: null };
/** The registry file, normalised (kept until its mtime / size change); a missing or unreadable file is an empty registry that says why. */
function load(file = FILE) {
    let st;
    try { st = fs.statSync(file); } catch { return { experiments: [], errors: [{ id: null, error: `no registry yet (${path.basename(file)} is missing)` }] }; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (memo.key === key) return memo.value;
    let value;
    try { value = normalise(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch (err) { value = { experiments: [], errors: [{ id: null, error: `the registry is unreadable (${String((err && err.message) || err).slice(0, 160)})` }] }; }
    memo = { key, value };
    return value;
}

/** The registry with every arm whose official entry the board lacks left out, and said (a copy: the kept registry is unchanged). */
function checkEntries(reg, board) {
    const has = (id) => !!(board && board.entries.some((e) => e.id === id));
    return { ...reg, experiments: reg.experiments.map((e) => {
        if (!e.grid) return e;
        const errors = [...e.errors];
        const arms = e.grid.arms.filter((a) => { if (!a.official_entry || has(a.official_entry)) return true; errors.push(`arm "${a.label}": no board entry ${a.official_entry}; left out`); return false; });
        return arms.length === e.grid.arms.length ? e : { ...e, errors, grid: { ...e.grid, arms } };
    }) };
}

/** Experiments in the page's order: running, queued, done, stopped; the registry's order within each. */
const ordered = (list) => list.map((e, i) => [e, i]).sort((a, b) => (STATUSES.indexOf(a[0].status) - STATUSES.indexOf(b[0].status)) || (a[1] - b[1])).map(([e]) => e);

/** SQL LIKE as SQLite reads it (no ESCAPE): % any run, _ one character, ASCII case-insensitive; every other character itself. */
function likeRe(p) {
    let s = '';
    for (const ch of String(p)) s += ch === '%' ? '[\\s\\S]*' : ch === '_' ? '[\\s\\S]' : ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return new RegExp(`^${s}$`, 'i');
}
const INVALID = /^INVALID-/i;
// v4.4b / v4.4c (2026-12-10): <label>-preedge and <label>-preimprove are the SAME run graded before its closing turn(s), never an attempt of their own:
// a wide pattern ("%-v44c-%") counted one run as 3 attempts. Like INVALID-, they count only when a pattern (or the regex) of the arm itself ends with them.
const TWIN = /-pre(?:edge|improve)$/;
/** A battery-set arm -> (battery or label) => does it belong to the arm (see above: INVALID- only through an INVALID- pattern, a -preedge / -preimprove twin only through one that ends with it). */
function armMatcher(arm) {
    const likes = (arm.battery_like || []).map((p) => ({ re: likeRe(p), inv: INVALID.test(p), twin: TWIN.test(p) }));
    const rx = arm.battery_regex ? new RegExp(arm.battery_regex) : null;
    const rxTwin = !!(arm.battery_regex && /pre(?:edge|improve)/.test(arm.battery_regex));
    const ex = (arm.exclude_like || []).map(likeRe);
    return (name) => {
        const b = String(name ?? ''), inv = INVALID.test(b), twin = TWIN.test(b);
        if (likes.length) {
            const hit = likes.filter((l) => l.re.test(b));
            if (!hit.length || (inv && !hit.some((l) => l.inv)) || (twin && !hit.some((l) => l.twin) && !rxTwin)) return false;
        } else if (inv || (twin && !rxTwin)) return false;
        if (rx && !rx.test(b)) return false;
        return !ex.some((r) => r.test(b));
    };
}
/** An official entry -> (queue label) => is it one of the entry's own items (its fresh prefixes, as lib/queuegrid.js). */
const entryMatcher = (e) => (label) => (e.fresh_prefixes || [e.fresh_prefix]).some((p) => p && String(label ?? '').startsWith(p));

/** Every name an arm may match: the runs' batteries and the queue's labels. */
function universe(db) {
    const out = new Set();
    try { for (const r of db.prepare('SELECT DISTINCT battery AS b FROM runs').all()) if (r.b) out.add(r.b); } catch { /* no table */ }
    try { for (const r of db.prepare('SELECT DISTINCT label AS b FROM queue_items WHERE label IS NOT NULL').all()) out.add(r.b); } catch { /* no table */ }
    return [...out];
}

/**
 * What every grid of one answer reads once: { board, cfg, rd (readers), ql, qe (lib/officialboard.js), queue (QG.placeQueue), names (the
 * universe, read when first needed), modelOf (battery -> its catalog model key) }.
 */
function context({ db, board = null, cfg = null, readers = null, catalog = null, exists = null }) {
    let names = null;
    return { db, board, cfg, rd: { ...OB.defaultReaders(), ...(readers || {}) }, ql: OB.queueLaunches(db), qe: OB.queueEnvs(db), queue: QG.placeQueue(db, { exists }),
        names: () => (names = names || universe(db)), modelOf: OG.batteryModels(catalog) };
}

/** The queue's boxes of the slots `match` takes -> { pending: { pid: [box] }, running: { pid: box } } (next to start first). */
function queueBoxes(cx, match, want = null) {
    const pending = {}, running = {};
    for (const s of cx.queue.slots) {
        if (!match(s.item.label)) continue;
        if (s.running && (!want || want(s.running.pid))) running[s.running.pid] = { ...s.running.box, prior: OG.priorLegs(cx.db, s.running.box.dir, s.running.box.task, cx.qe) };
        for (const [pid, box] of s.pending) if (!want || want(pid)) (pending[pid] = pending[pid] || []).push(box);
    }
    for (const list of Object.values(pending)) list.sort((a, b) => (a.n - b.n) || (a.lane < b.lane ? -1 : 1));
    return { pending, running };
}

/** Keep only each problem's n-th counted attempt (an `attempt` arm). */
function onlyAttempt(c, n) {
    const per = {};
    for (const [pid, list] of Object.entries(c._per || {})) per[pid] = list.length >= n ? [list[n - 1]] : [];
    return { ...c, _per: per };
}

/** A restricted arm's queued boxes: only the runs that would become the attempts it shows. have: pid -> counted attempts so far
 *  (up to the arm's n); a running run is the next attempt, the pending ones follow it in queue order. */
function boxesFor(boxes, have, arm) {
    if (!arm.attempt && !arm.attempts) return boxes;
    const ok = (k) => (arm.attempt ? k === arm.attempt : k <= arm.attempts);   // k: the attempt the box would be
    const running = {}, pending = {};
    for (const [pid, box] of Object.entries(boxes.running)) if (ok((have[pid] || 0) + 1)) running[pid] = box;
    for (const [pid, list] of Object.entries(boxes.pending)) {
        const base = (have[pid] || 0) + (boxes.running[pid] ? 1 : 0);
        const kept = list.filter((_, i) => ok(base + 1 + i));
        if (kept.length) pending[pid] = kept;
    }
    return { running, pending };
}
const haveOf = (c) => Object.fromEntries(Object.entries(c._per || {}).map(([pid, l]) => [pid, l.length]));

/** Problem attempts the queue holds back for the items `match` takes: held items (paused) and those waiting on a paused lane; each item's
 *  tasks within the columns (`want`). A set of item ids already counted (`seen`) is shared between an experiment's arms. */
function heldCount(cx, match, want, seen) {
    const { problemId } = require('./models');
    let n = 0;
    for (const it of [...(cx.queue.heldItems || []), ...(cx.queue.offItems || [])]) {
        if (it.kind !== 'run' || seen.has(it.id) || !match(it.label)) continue;
        seen.add(it.id);
        const lvl = (it.env && it.env.CODEBENCH_PROMPT_LEVEL) || 'L2';
        n += (it.tasks || []).filter((t) => typeof t === 'string' && (!want || want(problemId(t, lvl)))).length;
    }
    return n;
}

/** The strengths an answer reads: fit(ids, setId) -> { strengths, points, held } | null, kept per question inside one build. */
function fitKeeper(fit) {
    const kept = new Map();
    return (ids, setId, extra = null) => {
        if (!fit || (!ids.length && !(extra && extra.length))) return null;
        const k = `${setId}|${ids.join(',')}|${extra ? JSON.stringify(extra.map((x) => [x.id, x.problems])) : ''}`;
        if (!kept.has(k)) { let v = null; try { v = extra ? fit(ids, setId, extra) : fit(ids, setId); } catch { v = null; } kept.set(k, v); }
        return kept.get(k);
    };
}
/** STRENGTH FOR EVERY ARM (2026-12-03; Kyle 12-03: "they should have strength score ranges indicated"): an arm's counted attempts on the grid's
 *  problems as a fit group (ui/shared/officialfit.js entryGroup's shape: per problem attempts, passes, credit, and a composite's bugs by position),
 *  fitted beside the official grid's rows (gridFit `extra`) -- the same fit, the same difficulties. An attempt-n arm: that attempt only. */
const FIT_MIN = 5;   // problems an arm needs before its strength and range are shown ("n too small" below)
function fitProblems(c, shown) {
    const composites = require('./composites');
    const out = {};
    for (const [pid, list] of Object.entries((c && c._per) || {})) {
        if (!list.length || (shown && !shown.has(pid))) continue;
        const p = { attempts: list.length, passes: list.filter((a) => a.solved).length, credit: Math.round(list.reduce((s, a) => s + (a.credit || 0), 0) * 1e6) / 1e6 };
        const bi = list.some((a) => a.items) ? composites.sumItems(list.map((a) => a.items)) : null;
        if (bi) p.bugItems = bi;
        out[pid] = p;
    }
    return out;
}

const roundTo = (x, d) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10 ** d) / 10 ** d);

/** The official grid as an experiment (official_grid_rows): its own builder over its rows + the experiment's extra entries, queued boxes added. */
function officialRowsGrid(exp, cx, { catalog, fit, order, now }) {
    const g = exp.grid, { board, cfg } = cx;
    const setId = typeof g.columns === 'string' && g.columns.startsWith('set:') ? g.columns.slice(4) : OG.gridSetId(board, cfg);
    if (!board || !setId || !board.sets[setId]) return { v: 1, error: `no official set ${setId || '(none)'} on the board`, rows: [] };
    const baseRows = cfg ? cfg.rows : [], baseIds = baseRows.map((r) => r.entry);
    const extras = g.arms.filter((a) => !baseIds.includes(a.official_entry));
    const cfg2 = { set: setId, title: exp.title, note: (cfg && cfg.note) || null,
        rows: [...baseRows, ...extras.map((a) => ({ entry: a.official_entry, model: a.label, detail: a.note || null, arm: null, armLabel: null }))] };
    const refs = new Set(extras.filter((a) => a.reference).map((a) => a.official_entry));
    const base = fit(baseIds, setId);                                                  // the official grid's own fit: its numbers exactly
    const more = extras.length ? fit([...baseIds, ...extras.map((a) => a.official_entry)], setId) : null;   // for the extra rows only
    const strengths = { ...((base && base.strengths) || {}) };
    for (const a of extras) strengths[a.official_entry] = (more && more.strengths && more.strengths[a.official_entry]) || null;
    const grid = OG.buildGrid({ board, db: cx.db, cfg: cfg2, readers: cx.rd, catalog, strengths, points: base && base.points, held: base && base.held, order, now });
    if (!grid) return { v: 1, error: 'the official grid could not be built', rows: [] };
    // the rows clustered by model (2026-12-03): each row's group is its model + quant (its board row key's family and base quant), headed
    // by its first row's name; groups in the order they first appear, rows within one in the grid file's order. An extra entry's own
    // `group` names it. The official grid page itself is not changed.
    const armGroup = new Map(extras.map((a) => [a.official_entry, a.group || a.label]));
    const keyOf = (r) => {
        const e = board.entries.find((x) => x.id === r.entry);
        const parts = String((e && e.row) || r.entry).split('|');
        const quant = /^(?:UD-)?[A-Za-z0-9_]+/.exec(String(parts[2] || '').split('~')[0]);
        return `${parts[0]}|${parts[1] || ''}|${quant ? quant[0] : ''}`;
    };
    const label = new Map();
    for (const r of grid.rows) { const k = keyOf(r); if (!label.has(k)) label.set(k, armGroup.get(r.entry) || String(r.model || r.entry).replace(/\s*\(reasoning effort[^)]*\)\s*$/, '')); }
    const groupOrder = [...label.keys()];
    grid.rows = grid.rows.map((r, i) => ({ r, i, k: keyOf(r) })).sort((a, b) => (groupOrder.indexOf(a.k) - groupOrder.indexOf(b.k)) || (a.i - b.i)).map(({ r, k }) => ({ ...r, group: label.get(k) }));
    const want = new Set(board.sets[setId].problems), seen = new Set(), anyOwn = grid.rows.some((r) => !refs.has(r.entry));
    let held = 0;
    for (const r of grid.rows) {
        const e = board.entries.find((x) => x.id === r.entry);
        if (refs.has(r.entry)) r.reference = true;
        r.pending = e ? queueBoxes(cx, entryMatcher(e), (pid) => want.has(pid)).pending : {};
        if (e && (!anyOwn || !r.reference)) held += heldCount(cx, entryMatcher(e), (pid) => want.has(pid), seen);
    }
    return { ...grid, experiment: exp.id, held };
}

/** The engine's install dir from a launch command: the first word that is a llama-server (not a wrapper before it); <root>/build-X/bin/llama-server gives root, <root>/bin-<name>/llama-server gives name. null when none. */
function engineOf(cmd) {
    const w = (String(cmd || '').match(/'[^']*'|"[^"]*"|\S+/g) || []).map((x) => x.replace(/['"]/g, '')).find((x) => /\/llama-server$/.test(x));
    if (!w) return null;
    const bits = w.split('/').filter(Boolean), up = bits[bits.length - 2] || '';
    if (up === 'bin') return bits[bits.length - 4] || bits[bits.length - 3] || null;
    if (/^bin-/.test(up)) return up.slice(4) || null;
    return up || null;
}
/**
 * THE SERVING CONFIG OF A BATTERY OR A QUEUE LABEL (2026-12-10; Kyle's rule: rows are single configs, never pooled). A battery-set arm pools every
 * run its patterns take, and those can be several configs (the same arm run on a laptop's PolyStrata, the XTX's llama.cpp, Avalon, Radiance...):
 * its "earliest 3 runs" were then 3 configs' first runs, and the next config's first queued run looked like a 4th attempt of the problem. So a
 * battery arm is cut into one row per config. The config is what the queue's own rows call a config for a run item (lib/queuegrid.js configOf:
 * model + quant, context, harness and driver, engine build, declared row variant), WITHOUT the launch command's every flag and the card: the same
 * weights + engine + context + variant on the 4090 and the 3060 is one row (Kyle: quality rows are never split by card). A run's config is its
 * queue item's (a -preedge / -preimprove twin the item's), else the run record's own launch command.
 * -> (label) => { key, model, detail } | null; null when N (ui/benchmarks/runname.js) is not given.
 */
function configIndex(cx, N) {
    if (!N) return null;
    if (cx.configs) return cx.configs;
    const memo = new Map(), by = new Map();
    const of = (q) => {
        // a command through bin-radiance270 that started after the 2.8.0 cutover is bin-radiance280's (QG.engineAlias): the memo and the engine see that
        const cmd = QG.engineAlias(q.launch_cmd, q.started_at);
        const mk = JSON.stringify([cmd, q.env_json, q.runner, q.model]);
        let c = memo.get(mk);
        if (!c) {
            let env = {}; try { env = JSON.parse(q.env_json || '{}') || {}; } catch { env = {}; }
            const k = QG.configOf({ label: q.label, runner: q.runner, model: q.model, launch_cmd: q.launch_cmd, started_at: q.started_at, env }, N);
            // the engine behind a wrapper word ("xtx-capped /x/llama.cpp-b12973/build-hip/bin/llama-server") or in a bin-<name> dir, which configOf does not read
            const eng = engineOf(cmd);
            const detail = [k.detail, eng && !String(k.detail || '').includes(eng) ? eng : null].filter(Boolean).join(' · ') || null;
            c = { key: JSON.stringify([k.model, detail]), model: k.model, detail };
            memo.set(mk, c);
        }
        return c;
    };
    try { for (const q of cx.db.prepare("SELECT label, runner, model, launch_cmd, env_json, started_at FROM queue_items WHERE kind = 'run' AND label IS NOT NULL ORDER BY id").all()) by.set(q.label, of(q)); } catch { /* no queue table */ }
    require('./models').addPreedgeTwins(by);
    const lookup = (label) => {
        if (by.has(label)) return by.get(label);
        let c = null;
        let r = null;
        try { r = cx.db.prepare('SELECT runner, runner_model AS model, launch_command AS launch_cmd, started_at FROM runs WHERE battery = ? LIMIT 1').get(label); }
        catch { try { r = cx.db.prepare('SELECT launch_command AS launch_cmd, started_at FROM runs WHERE battery = ? LIMIT 1').get(label); } catch { r = null; } }   // an older table
        if (r) c = of({ ...r, label, env_json: null });
        by.set(label, c);
        return c;
    };
    return (cx.configs = lookup);
}

/**
 * One experiment's grid (see above). cx: context(); fit(ids, setId): ui/shared/officialfit.js gridFit over the catalog (null: no
 * strengths); keepProblem: the corpus' problems (from-arms columns); order: the live ranking (undefined: read it; null: none).
 */
function buildGrid(exp, { cx = null, db = null, board = null, cfg = null, readers = null, catalog = null, fit = null, keepProblem = null, order = undefined, exists = null, armFits = false, N = null, now = Date.now() } = {}) {
    const g = exp && exp.grid;
    if (!g) return null;
    cx = cx || context({ db, board, cfg, readers, catalog, exists });
    const fitOf = typeof fit === 'function' && fit.kept ? fit : fitKeeper(fit);
    if (g.official_grid_rows) return { ...officialRowsGrid(exp, cx, { catalog, fit: fitOf, order, now }), compact: true };
    board = cx.board;
    const setCol = typeof g.columns === 'string' && g.columns.startsWith('set:') ? g.columns.slice(4) : null;
    if (setCol && !(board && board.sets[setCol])) return { v: 1, kind: 'rows', experiment: exp.id, title: exp.title, error: `the columns name set ${setCol}, which the board does not have`, rows: [] };
    const set = setCol ? board.sets[setCol] : null;
    const attempts = g.attempts || (set && set.attempts) || RG.ATTEMPTS, cap = (set && set.cap_s) || 7200;
    const list = Array.isArray(g.columns) ? g.columns : null, fixed = set ? new Set(set.problems) : list ? new Set(list) : null;
    const want = fixed ? (pid) => fixed.has(pid) : null;
    const gridSet = OG.gridSetId(board, cx.cfg), baseIds = OG.entryIds(cx.cfg);
    // the arms: their counted attempts, their boxes in the queue
    const whole = g.arms.filter((a) => a.official_entry && !a.attempt && !a.attempts).map((a) => a.official_entry);
    const extraIds = whole.filter((id) => !baseIds.includes(id));
    const base = whole.length || setCol ? fitOf(baseIds, setCol || gridSet) : null;
    const more = extraIds.length ? fitOf([...baseIds, ...extraIds], setCol || gridSet) : null;
    const cfgOf = configIndex(cx, N);
    const arms = g.arms.flatMap((arm, i) => {
        const head = { entry: `${exp.id}:${i}`, model: arm.label, detail: arm.note || null, arm: null, armLabel: null, free: true, modelKey: null, configs: 0, group: arm.group || null, ...(arm.reference ? { reference: true } : {}) };
        if (arm.official_entry) {
            const e = board && board.entries.find((x) => x.id === arm.official_entry);
            if (!e || !board.sets[e.set]) return [{ head, error: `no board entry ${arm.official_entry}` }];
            const es = board.sets[e.set], n = arm.attempt || arm.attempts || es.attempts;
            let c = OB.countEntry(cx.db, { ...es, attempts: Math.min(n, es.attempts) }, e, cx.ql, cx.rd, cx.qe, { detail: true });
            const have = haveOf(c);
            if (arm.attempt) c = onlyAttempt(c, arm.attempt);
            const fitted = arm.attempt || arm.attempts ? null : baseIds.includes(e.id) ? base : more;
            const strength = (fitted && fitted.strengths && fitted.strengths[e.id]) || null;
            return [{ head: { ...head, kind: 'official', official: { label: e.label, set: e.set }, prefixes: (e.fresh_prefixes || [e.fresh_prefix]).slice(),
                countedAs: arm.attempt ? `attempt ${arm.attempt} of the official entry "${e.label}" on ${e.set} (its counted attempts, as the official grid counts them)`
                    : arm.attempts ? `the first ${arm.attempts} counted attempt${arm.attempts === 1 ? '' : 's'} of the official entry "${e.label}" on ${e.set}` : null },
            c, strength, nth: arm.attempt || null, boxes: boxesFor(queueBoxes(cx, entryMatcher(e), want), have, arm), match: entryMatcher(e) }];
        }
        const match = armMatcher(arm), dirs = cx.names().filter(match);
        const n = arm.attempt || arm.attempts || attempts;
        // one row per serving config (configIndex): a config's runs, and the queued runs of that config alone, are its row's
        const groups = new Map();
        if (cfgOf) for (const d of dirs) { const c = cfgOf(d), k = c ? c.key : '?'; if (!groups.has(k)) groups.set(k, { cfg: c, dirs: [] }); groups.get(k).dirs.push(d); }
        const split = groups.size > 0;
        const parts = split ? [...groups.entries()] : [['', { cfg: null, dirs }]];
        const own = (arm.battery_like || []).some((p) => INVALID.test(p));
        const out = parts.map(([key, grp], j) => {
            const gm = split ? (name) => match(name) && (((cfgOf(name) || {}).key || '?') === key) : match;
            let c = OB.countEntry(cx.db, { problems: [], attempts: n, cap_s: cap },
                { id: `${exp.id}:${i}`, fresh_prefixes: [], fresh_prefix: null, filter: { model_path_like: [], battery_like: [], batteries: grp.dirs, n_ctx: null, kv: null, engine: null, any: true, invalid_ok: grp.dirs.some((d) => INVALID.test(d)) } },
                new Map(), cx.rd, cx.qe, { detail: true });
            const have = haveOf(c);
            if (arm.attempt) c = onlyAttempt(c, arm.attempt);
            const h = { ...head };
            if (split) {
                const named = [grp.cfg.model, grp.cfg.detail].filter(Boolean).join(' · ');
                Object.assign(h, { model: arm.group ? `${arm.label} · ${named}` : named, group: arm.group || arm.label, armName: arm.label, detail: arm.note || null });
            }
            const first = Math.min(Infinity, ...Object.values(c._per || {}).flat().map((x) => Date.parse(x.started_at)).filter(Number.isFinite));
            return { first, head: { ...h, kind: 'arm', prefixes: [...(arm.battery_like || []).map((p) => p.replace(/%$/, '')), ...(arm.battery_regex ? [`/${arm.battery_regex}/`] : [])],
                countedAs: `${arm.attempt ? `attempt ${arm.attempt}` : `the earliest ${n}`} scored run${n === 1 || arm.attempt ? '' : 's'} per problem of the batteries this arm names${split ? ' that ran this serving config' : ''}, at whatever prompt setup they ran (bonus tests out${own ? '; its INVALID- batteries are this experiment\'s own attempts' : ', INVALID- follow-ups out'})` },
            c, strength: null, nth: arm.attempt || null, boxes: boxesFor(queueBoxes(cx, gm, want), have, arm), batteries: grp.dirs.length, match: gm };
        });
        // the earliest-run config first; one with nothing run yet after them, by its place in the queue
        out.sort((a, b) => (a.first === b.first ? 0 : a.first < b.first ? -1 : 1));
        // a config that only appears as a cancelled / failed item has nothing to show: no row (the arm keeps at least its first)
        const shows = (a) => Object.values(a.c._per || {}).some((l) => l.length) || Object.keys(a.boxes.pending).length || Object.keys(a.boxes.running).length;
        if (split && out.some(shows)) out.splice(0, out.length, ...out.filter(shows));
        return out.map(({ first: _f, ...a }, j) => (j ? { ...a, head: { ...a.head, entry: `${exp.id}:${i}#${j}` } } : a));   // the arm's own id is its first row's; the others #1, #2...
    });
    // the columns
    const ids = new Set(fixed ? [...fixed] : []), firstDone = new Map();
    for (const a of arms) {
        if (a.error) continue;
        for (const [pid, l] of Object.entries(a.c._per || {})) {
            if (!l.length || (want && !want(pid))) continue;
            if (!fixed && keepProblem && !keepProblem(pid)) continue;
            ids.add(pid);
            for (const x of l) { const t = Date.parse(x.started_at) + (Number(x.wall_s) || 0) * 1000; if (Number.isFinite(t) && !(firstDone.get(pid) <= t)) firstDone.set(pid, t); }
        }
        if (!fixed) for (const pid of [...Object.keys(a.boxes.pending), ...Object.keys(a.boxes.running)]) if (!keepProblem || keepProblem(pid)) ids.add(pid);
    }
    const byLevel = OG.orderProblems([...ids], cx.rd.members);
    let problemsOrdered;
    if (list) { const at = new Map(byLevel.map((p) => [p.id, p])); problemsOrdered = list.map((pid) => at.get(pid)).filter(Boolean); }
    else {
        const rank = order === undefined ? OG.loadOrder() : order;
        problemsOrdered = rank ? OG.infoOrder(byLevel, rank) : OG.completionOrder(byLevel, firstDone, new Set(arms.flatMap((a) => (a.boxes ? Object.keys(a.boxes.running) : []))), new Map());
    }
    const rank = list ? null : order === undefined ? OG.loadOrder() : order;
    const pts = setCol && base && base.points ? base.points : null, held = new Set((setCol && base && base.held) || []);
    const problems = problemsOrdered.map((p) => ({ ...p, firstDone: firstDone.has(p.id) ? new Date(firstDone.get(p.id)).toISOString() : null,
        points: pts && Number.isFinite(Number(pts[p.id])) ? roundTo(pts[p.id], 3) : null, held: held.has(p.id),
        infoPerMin: rank && rank.has(p.id) && rank.get(p.id).infoPerMin != null ? roundTo(rank.get(p.id).infoPerMin, 6) : null, infoRank: rank && rank.has(p.id) ? rank.get(p.id).rank : null }));
    const shown = new Set(problems.map((p) => p.id));
    const rows = arms.map((a) => {
        if (a.error) return { ...a.head, error: a.error, strength: null, noFit: true, cells: {}, running: {}, pending: {} };
        const t = OG.rowCells(a.c, problems, cx.db, cx.qe, cx.modelOf);
        if (a.nth) for (const l of Object.values(t.cells)) for (const x of l) x.n = a.nth;
        const all = Object.values(t.cells).flat(), times = all.map((x) => x.started_at).filter(Boolean).sort();
        const keep = (o) => Object.fromEntries(Object.entries(o).filter(([pid]) => shown.has(pid)));
        return { ...a.head, counted: all.length, needed: null, passes: t.passes, credit: roundTo(t.credit, 3), problemsRun: t.problemsRun, problemsPassed: t.problemsPassed,
            from: times[0] || null, to: times[times.length - 1] || null, strength: a.strength, noFit: !a.strength, cells: t.cells, running: keep(a.boxes.running), pending: keep(a.boxes.pending),
            ...(a.batteries != null ? { batteries: a.batteries } : {}) };
    });
    // the arms without a strength yet (battery arms, restricted official ones): one fit with each as a group of its own; only when asked
    // (the grid endpoint: armFits), never for the cards' counts
    if (armFits) {
        const extra = [];
        arms.forEach((a, i) => {
            if (a.error || a.strength) return;
            const probs = fitProblems(a.c, shown);
            const n = Object.keys(probs).length;
            if (n >= FIT_MIN) extra.push({ id: a.head.entry, modelKey: null, problems: probs, i });
            else rows[i].strengthNote = n ? 'n too small' : 'no runs yet';
        });
        const f = extra.length ? fitOf(baseIds, setCol || gridSet, extra.map(({ i: _i, ...x }) => x)) : null;
        for (const x of extra) {
            const st = f && f.strengths && f.strengths[x.id];
            if (st && st.strength != null) { rows[x.i].strength = { ...st, source: 'arm' }; rows[x.i].noFit = false; }
            else rows[x.i].strengthNote = f ? 'no fit' : null;
        }
    }
    const setPoints = pts ? roundTo(problems.reduce((s, p) => s + (p.points || 0), 0), 2) : null;
    // held runs: the experiment's own arms' (references left out, unless every arm is one)
    const own = arms.some((a) => !a.head.reference), seen = new Set();
    const heldRuns = arms.reduce((n, a) => n + (a.match && (!own || !a.head.reference) ? heldCount(cx, a.match, want, seen) : 0), 0);
    return { v: 1, kind: 'rows', compact: true, experiment: exp.id, title: exp.title, note: null, held: heldRuns,
        foot: `One row per arm and serving config of this experiment (an arm that ran several configs is cut into one row each, under the arm's header: model + quant, context, engine, declared row variant; never pooled). A box is the arm's earliest ${attempts} scored runs on the problem (an official entry's row: its counted attempts, as the official grid counts them; an arm marked with one attempt shows only that one). Gray boxes: its upcoming runs, by lane and place in that lane's queue. Strength /100 with its 95% range: the official grid's own fit, every arm a group of its own (an official entry's whole record; any other arm's attempts on these problems); "n too small" under ${FIT_MIN} problems.`,
        set: { id: 'rows', attempts, cap_s: cap, points: setPoints, order: list ? 'list' : rank ? 'info' : 'completed', problems }, rows, officialSet: null, scope: 'all', generatedAt: now, catalogAt: (catalog && catalog.generatedAt) || null };
}

/**
 * EXPECTATIONS (2026-12-04; Kyle: "the grid column labels should include the difficulty score of the given problem. the grid intersections
 * should include the expected odds of passing and the expected time to complete."). Nothing new is fitted or timed here:
 *   difficulty  each column's /100 difficulty, band word and colour: the Models page's fit (lib/liveodds.js fitOf, the Live tasks table's
 *               "difficulty" column): taskDifficulty100, the strength at which a config has a 50/50 chance on the problem
 *   p           a box's odds: its row's ability in that same fit -- the Models-page row its batteries are filed under (autoqueue
 *               floorGroup, as the Live table finds a battery's row) -- through leaderboard.js pSolve (the Live table's "odds"); null
 *               for a row none of whose batteries has a scored run there yet
 *   min         its expected minutes: the queue's own estimate (lib/queue.js estimateItem over buildHistory, what the lane clocks and
 *               an item's ETA use): this config's mean on the task (measured), else the task's mean over local runs times this
 *               config's speed (scaled), else this config's mean (config); capped at the set's cap. The config is the history key of
 *               the row's runs (model file + context + thinking off), else of its queued items' launch commands
 * deps: { fit (the Models-page fit), L (leaderboard.js: pSolve, difficultyBand), hist (buildHistory's map), keyOf(row, dirs) -> key }.
 * -> the grid with problems[].difficulty / band / bandText and rows[].expect { pid: { p, min, basis } } + expectFrom { odds, time }.
 */
function expectations(grid, { fit = null, L = null, hist = null, keyOf = null } = {}) {
    if (!grid || !grid.set || !Array.isArray(grid.set.problems) || !Array.isArray(grid.rows)) return grid;
    const Q = require('./queue'), AQ = require('./autoqueue');
    const A = fit && fit.adj ? fit.adj : null;
    if (A && A.taskDifficulty100 && L && L.difficultyBand) for (const p of grid.set.problems) {
        const d = A.taskDifficulty100.get(p.id);
        if (d == null || !Number.isFinite(Number(d))) continue;
        const b = L.difficultyBand(d) || {};
        Object.assign(p, { difficulty: roundTo(d, 1), band: b.word || null, bandText: b.text || null });
    }
    if (!(A && L && L.pSolve) && !hist) return grid;
    const local = hist ? hist.get(Q.LOCAL_ALL) || null : null, cap = Number(grid.set.cap_s) || 7200;
    for (const r of grid.rows) {
        if (!r || r.error) continue;
        const dirs = new Set();
        for (const l of Object.values(r.cells || {})) for (const a of l || []) if (a && a.dir) dirs.add(a.dir);
        for (const x of Object.values(r.running || {})) if (x && x.dir) dirs.add(x.dir);
        const g = A && dirs.size ? AQ.floorGroup(fit, dirs) : null;
        const a = g ? A.get(g.key) : null, theta = a && a.theta != null ? a.theta : null;
        let key = null;
        try { key = keyOf ? keyOf(r, dirs) : null; } catch { key = null; }
        const h = key && hist ? hist.get(key) || null : null;
        r.expect = {};
        for (const p of grid.set.problems) {
            let pr = null;
            try { pr = theta != null && L && L.pSolve ? L.pSolve(A, theta, p.id) : null; } catch { pr = null; }
            let est = null;
            if (hist) { try { est = Q.estimateItem({ tasks: [String(p.task || p.id).replace(/@.*$/, '')], total: 1, timeout_s: cap, hist: h, local }); } catch { est = null; } }
            const min = est && Number.isFinite(est.hours) ? Math.round(est.hours * 600) / 10 : null;
            const basis = !est ? null : est.measured_tasks ? 'measured' : est.scaled_tasks ? 'scaled' : est.config_tasks ? 'config' : est.basis;
            if (pr == null && min == null) continue;
            r.expect[p.id] = { p: pr == null ? null : roundTo(pr, 3), min, basis };
        }
        r.expectFrom = { odds: a ? { label: g.label || (g.m && g.m.display) || g.key, strength: a.strength != null ? roundTo(a.strength, 1) : null } : null, time: h ? key : null };
    }
    return grid;
}
/** The history key of a row (expectations' keyOf, over the lab's database): the most common one among its batteries' runs, else the first
 *  its queued items' launch commands give (lib/queue.js historyKeys; $VARs unexpanded, so such an item gives none). */
function rowHistoryKey(db, r, dirs) {
    const Q = require('./queue');
    if (dirs && dirs.size) {
        const list = [...dirs].slice(0, 200);
        const rows = db.prepare(`SELECT model_path, n_ctx, coalesce(launch_command LIKE '%--reasoning off%', 0) AS nothink, runner_model, effort, count(*) AS n FROM runs
                                 WHERE battery IN (${list.map(() => '?').join(',')}) GROUP BY model_path, n_ctx, nothink, runner_model, effort ORDER BY n DESC`).all(...list);
        for (const x of rows) {
            if (x.model_path) return Q.localKey(x.model_path, x.n_ctx, x.nothink);
            if (x.runner_model) return x.effort ? `c:${x.runner_model}|${x.effort}` : `c:${x.runner_model}`;
        }
    }
    const ids = [...new Set(Object.values(r.pending || {}).flat().map((b) => b && b.item).filter((x) => Number.isInteger(x)))].slice(0, 20);
    for (const id of ids) {
        const it = db.prepare('SELECT id, lane, runner, model, launch_cmd, env_json FROM queue_items WHERE id = ?').get(id);
        const keys = it ? Q.historyKeys(it, {}) : [];
        if (keys.length) return keys[0];
    }
    return null;
}

/** A grid's counts per arm, for the list: { problems, arms: [{ label, done, passed, problems, solved, upcoming, running }] }. */
function summary(g) {
    if (!g || !Array.isArray(g.rows)) return null;
    const n = (o) => Object.values(o || {}).reduce((s, l) => s + (Array.isArray(l) ? l.length : 1), 0);
    return { problems: (g.set && g.set.problems.length) || 0, arms: g.rows.map((r) => ({ label: g.kind === 'rows' ? (r.armName && !String(r.model).startsWith(r.armName) ? `${r.armName} · ${r.model}` : r.model) : `${r.model}${r.arm ? ` (${r.arm})` : ''}`, done: r.counted || 0, passed: r.passes || 0,
        problems: r.problemsRun || 0, solved: r.problemsPassed || 0, upcoming: n(r.pending), running: Object.keys(r.running || {}).length, ...(r.error ? { error: r.error } : {}) })) };
}

/**
 * PERCENT COMPLETE (2026-12-03; Kyle 12-03: "summary cards with percent complete and estimated time remaining are necessary"): over the
 * experiment's OWN arms (a `reference` arm, shown for comparison, is left out unless every arm is one; `refs` says how many were), in the grid's
 * own units, problem attempts -- finished = every row's counted attempts, upcoming = its gray boxes and running boxes (pending + running
 * items, never a held one or one on a paused lane: those are `held`). -> { done, passed, upcoming, running, held, total, pct (0-100, null
 * with nothing done or queued) }. An attempt two arms both show counts for both, as the grid draws it twice.
 */
/** The rows an experiment's progress, time and state count: its own (reference rows left out), or all of them when every row is a reference. */
function ownRows(g) {
    const rows = (g && g.rows) || [];
    const own = rows.filter((r) => !r.reference);
    return own.length ? own : rows;
}
function progressOf(g) {
    const all = (g && g.rows) || [], rows = ownRows(g);
    const n = (o) => Object.values(o || {}).reduce((s, l) => s + (Array.isArray(l) ? l.length : 1), 0);
    const done = rows.reduce((s, r) => s + (r.counted || 0), 0), passed = rows.reduce((s, r) => s + (r.passes || 0), 0);
    const running = rows.reduce((s, r) => s + n(r.running), 0), upcoming = rows.reduce((s, r) => s + n(r.pending), 0) + running;
    const total = done + upcoming;
    return { done, passed, upcoming, running, held: (g && g.held) || 0, total, pct: total ? Math.round((100 * done) / total) : null, refs: all.length - rows.length };
}
const isoS = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
/**
 * TIME REMAINING: the queue's own clock (lib/queue.js laneClocks over list()'s estimates: estimateItem's measured / scaled / config / guess
 * tiers, a running item's remaining time first). Per lane, the experiment's last upcoming item is done after everything ahead of it on
 * that lane and its own items; the lanes run in parallel, so the experiment's time is the latest lane's. Held items and a paused lane's
 * pending ones get no clock (they are the card's "held"). rows: the active items (running first, then pending in lane order) with `est`;
 * mine(row): is it one of the experiment's items. -> { at (ISO), seconds, lane (the one that bounds it), lanes: { lane: ISO }, items (ours
 * with a clock or none), unknown (ours with no estimate), lower (something ahead of ours had no estimate: no earlier than) }.
 */
function etaFor(rows, mine, { now = Date.now(), pausedLanes = new Set() } = {}) {
    const Q = require('./queue');
    const live = (rows || []).filter((r) => r && (r.status === 'running' || (r.status === 'pending' && !pausedLanes.has(r.lane))));
    const ordered = [...live.filter((r) => r.status === 'running'), ...live.filter((r) => r.status !== 'running')];
    const { clocks } = Q.laneClocks(ordered, now);
    const lanes = {}, firsts = {}, seen = {};
    let items = 0, unknown = 0, lower = false;
    for (const r of ordered) {
        const ahead = seen[r.lane] || 0;
        seen[r.lane] = ahead + 1;
        if (!mine(r)) continue;
        items++;
        const c = clocks.get(r.id);
        // its start: our first waiting item on each lane starts when what is ahead of it there is done
        if (r.status === 'pending' && !firsts[r.lane] && c && c.starts_at) firsts[r.lane] = { t: Date.parse(c.starts_at), ahead, lower: !!c.after_unknown };
        if (!c || !c.done_at) { unknown++; continue; }
        if (c.after_unknown) lower = true;
        const t = Date.parse(c.done_at);
        if (!(lanes[r.lane] >= t)) lanes[r.lane] = t;
    }
    const top = Object.entries(lanes).sort((a, b) => b[1] - a[1])[0];
    const first = Object.entries(firsts).sort((a, b) => a[1].t - b[1].t)[0];
    return { at: top ? isoS(top[1]) : null, seconds: top ? Math.max(0, Math.round((top[1] - now) / 1000)) : null, lane: top ? top[0] : null,
        lanes: Object.fromEntries(Object.entries(lanes).map(([l, t]) => [l, isoS(t)])), items, unknown, lower,
        start: first ? { at: isoS(first[1].t), seconds: Math.max(0, Math.round((first[1].t - now) / 1000)), lane: first[0], ahead: first[1].ahead, lower: first[1].lower } : null };
}
/**
 * AN EXPERIMENT'S STATE, from the queue (2026-12-03; Kyle 12-03: "experiments that are active should be obviously visibly different than ones
 * that are waiting, with an estimated wait time before start"): the registry's done and stopped stand; otherwise active (one of its runs is
 * running now), waiting (runs queued, none running), held (only held runs left), idle (nothing queued); side: no grid, not on the queue.
 */
function stateOf(e, p) {
    if (e.status === 'candidate' || e.status === 'planned') return 'candidate';   // whatever the queue holds (Kyle 12-03: "sketch out the other experiments ... just as pending/paused/unqueued")
    if (e.status === 'done' || e.status === 'stopped') return e.status;
    if (!e.grid) return 'side';
    if (p && p.running > 0) return 'active';
    if (p && p.upcoming > 0) return 'waiting';
    if (p && p.held > 0) return 'held';
    return 'idle';
}
/** A grid's running boxes as the card's "running now" lines: [{ lane, task, since, dir }], one per battery and task. */
function runningOf(g) {
    const out = new Map();
    for (const r of ownRows(g)) for (const b of Object.values(r.running || {})) if (b && b.dir) out.set(`${b.dir}\u0000${b.task || ''}`, { lane: b.lane || null, task: b.task || null, since: b.since || null, dir: b.dir });
    return [...out.values()];
}
/** The items of a grid's boxes: its pending boxes' item ids and its running boxes' batteries -> mine(row). */
function itemsOf(g) {
    const ids = new Set(), dirs = new Set();
    for (const r of ownRows(g)) {
        for (const l of Object.values(r.pending || {})) for (const b of l) if (b && b.item != null) ids.add(b.item);
        for (const b of Object.values(r.running || {})) if (b && b.dir) dirs.add(b.dir);
    }
    return (r) => ids.has(r.id) || (r.status === 'running' && dirs.has(r.label));
}
/**
 * THE LANE'S QUEUE (2026-12-04; Kyle: "always only show 1 problem planned, because we're interleaving problems so often ... show the queue for
 * the upcoming problems in the lane that it is in (which means the config model/row should show in that table now as well)"). The grid's gray
 * boxes show only this experiment's own queued runs, and the auto-queue keeps one of them queued at a time; this is the lane around them.
 * Lanes: those this experiment's items (running, pending or held) are in, then its queueing lanes. Per lane: what runs now, the pending items
 * in lane order (n = place, up to `max`; `pending` = how many in all), and the held (paused) ones apart -- how many, this experiment's listed.
 * Each item: what ui/benchmarks/runname.js describeRun reads to name its config (launch command, runner, model, the env it reads), its
 * problems (task + prompt level, models.js problemId), the queue's estimate (est_min) and start (lib/queue.js laneClocks: none on a paused
 * lane), and `mine`: the grid rows whose arm takes its label (model · arm), else null. rows: lib/queue.js list()'s running + pending.
 */
const NAME_ENV = ['CODEBENCH_PROMPT_LEVEL', 'CODEBENCH_SYSPROMPT', 'CODEBENCH_TASK_DRIVER', 'CODEBENCH_CLAUDE_EFFORT', 'CODEBENCH_CLAUDE_SCAFFOLD', 'CODEBENCH_ROW_VARIANT'];
function rowMatchers(e, g, board) {
    const out = [], arms = (e && e.grid && e.grid.arms) || [];
    const entryOf = (id) => (board && Array.isArray(board.entries) ? board.entries.find((x) => x.id === id) : null);
    const armsDone = new Set();   // a battery arm cut into config rows (armName) is still one arm: one matcher, named by the arm
    for (const r of (g && g.rows) || []) {
        if (!r || r.compare) continue;
        let m = null;
        const be = entryOf(r.entry);
        if (be) m = entryMatcher(be);
        else {
            const k = /:(\d+)(?:#\d+)?$/.exec(String(r.entry || '')), arm = k && String(r.entry).slice(0, -k[0].length) === String(e.id) ? arms[Number(k[1])] : null;
            if (arm && arm.official_entry) { const oe = entryOf(arm.official_entry); m = oe ? entryMatcher(oe) : null; }
            else if (arm) { try { m = armMatcher(arm); } catch { m = null; } }
        }
        if (r.armName) { if (armsDone.has(r.armName)) continue; armsDone.add(r.armName); }
        if (m) out.push({ label: r.armName || [r.model, r.armLabel || r.arm].filter(Boolean).join(' · '), match: m });
    }
    return out;
}
/** A launch command cut to what describeRun reads (the program when it is a shim or queue-serve.sh + its config, -m/--model/--tag/-c and
 *  their values): the page polls this answer every minute on a phone, and a whole command is ~600 bytes an item. */
function slimCmd(cmd) {
    const argv = String(cmd || '').match(/'[^']*'|"[^"]*"|\S+/g) || [];
    const keep = [];
    for (let i = 0; i < argv.length; i++) {
        const t = argv[i];
        if (/hipfire_shim\.py|queue-serve\.sh/.test(t)) { keep.push(t); if (argv[i + 1] != null) keep.push(argv[i + 1]); i++; continue; }
        if (['-m', '--model', '--tag', '-c', '--ctx-size', '--max-context'].includes(t) && argv[i + 1] != null) { keep.push(t, argv[i + 1]); i++; }
    }
    return keep.join(' ') || null;
}
function laneQueue(e, g, { rows = [], pausedLanes = new Set(), board = null, now = Date.now(), max = 50, heldMax = 10 } = {}) {
    const Q = require('./queue'), { problemId } = require('./models');
    const ms = rowMatchers(e, g, board);
    const mineOf = (it) => { const l = [...new Set(ms.filter((m) => m.match(it.label)).map((m) => m.label))]; return l.length ? l : null; };
    const items = (rows || []).filter((r) => r && r.lane && (r.status === 'running' || r.status === 'pending' || r.status === 'paused'));
    const live = items.filter((r) => r.status === 'running' || (r.status === 'pending' && !pausedLanes.has(r.lane)));
    const byPos = (a, b) => (Number(a.position) - Number(b.position)) || (a.id - b.id);
    const { clocks } = Q.laneClocks([...live.filter((r) => r.status === 'running'), ...live.filter((r) => r.status === 'pending').sort(byPos)], now);
    const view = (it, n) => {
        const env = it.env || {}, lvl = env.CODEBENCH_PROMPT_LEVEL || 'L2', tasks = (it.resolved_tasks && it.resolved_tasks.length ? it.resolved_tasks : it.tasks) || [];
        const c = clocks.get(it.id), h = it.est && Number.isFinite(Number(it.est.hours)) ? Number(it.est.hours) : null;
        return { id: it.id, n, status: it.status, kind: it.kind || 'run', label: it.label || null, runner: it.runner || null, model: it.model || null, launch_cmd: slimCmd(it.launch_cmd),
            shell_cmd: it.kind === 'shell' ? String(it.shell_cmd || '').split(/\s+/)[0] : null, env: Object.fromEntries(NAME_ENV.filter((k) => env[k] != null).map((k) => [k, env[k]])),
            problems: tasks.slice(0, 3).map((t) => (typeof t === 'string' ? problemId(t, lvl) : String(t))), nProblems: tasks.length,
            est_min: h == null ? null : Math.round(h * 600) / 10, starts_at: it.status === 'pending' && c && !pausedLanes.has(it.lane) ? c.starts_at : null, mine: mineOf(it) };
    };
    const mineLanes = new Set(), heldLanes = new Set();
    for (const it of items) if (mineOf(it)) (it.status === 'paused' ? heldLanes : mineLanes).add(it.lane);
    const order = [...mineLanes, ...heldLanes, ...((e && e.queueing && e.queueing.lanes) || [])].filter((l, i, a) => l && a.indexOf(l) === i);
    return { lanes: order.map((lane) => {
        const here = items.filter((r) => r.lane === lane);
        const pend = here.filter((r) => r.status === 'pending').sort(byPos), held = here.filter((r) => r.status === 'paused').sort(byPos);
        const heldMine = held.filter((r) => mineOf(r));
        return { lane, paused: pausedLanes.has(lane), running: here.filter((r) => r.status === 'running').map((r) => view(r, 0)),
            next: pend.slice(0, max).map((r, i) => view(r, i + 1)), pending: pend.length, held: held.length, heldMine: heldMine.slice(0, heldMax).map((r) => view(r, null)), heldMineTotal: heldMine.length };
    }) };
}
let roQueue = null;
/** The queue's active items with their estimates, read-only (lib/queue.js list(); its history read is kept a minute). */
function queueEtaRows() {
    roQueue = roQueue || require('./queue').createQueue({ readonly: true });
    const l = roQueue.list({ history: 1 });
    return { rows: [...(l.running || []), ...(l.pending || [])], pausedLanes: new Set((l.lanes || []).filter((x) => x.paused).map((x) => x.lane)) };
}

/** An experiment as the list shows it: no pattern, no path. */
function listed(e) {
    const cols = !e.grid ? null : Array.isArray(e.grid.columns) ? `${e.grid.columns.length} listed problems` : e.grid.columns === 'from-arms' ? 'the arms\' problems' : `set ${e.grid.columns.slice(4)}`;
    return { id: e.id, title: e.title, status: e.status, started: e.started, question: e.question, method: e.method, findings: e.findings, summary: e.summary || null, summary_at: e.summary_at || null, links: e.links, view: e.view, errors: e.errors,
        grid: e.grid ? { columns: cols, official: !!e.grid.official_grid_rows, arms: e.grid.arms.map((a) => ({ label: a.label, note: a.note || null })) } : null,
        // its place in the queueing hierarchy (2026-12-04): never its feeder's commands or label patterns
        queue: e.queueing ? { priority: e.queueing.priority, lanes: e.queueing.lanes, ready: e.queueing.ready, lookahead: e.queueing.lookahead, feeder: e.queueing.feeder ? e.queueing.feeder.type : null } : null };
}

/** What an answer is a function of, cheaply: the queue grid's signature (runs, queue, lanes, board, grid and ranking files, catalog) + the registry file. */
function signature({ db, catalogTag = '', file = FILE }) {
    let reg = '-';
    try { const s = fs.statSync(file); reg = `${s.mtimeMs}:${s.size}`; } catch { /* none */ }
    return `${QG.signature({ db, catalogTag })}|${reg}`;
}

let fitMod = null;
const fitModule = () => {
    if (!fitMod) fitMod = import(require('url').pathToFileURL(path.join(__dirname, '..', 'ui', 'shared', 'officialfit.js')).href).catch((err) => { fitMod = null; throw err; });
    return fitMod;
};
const fitsKept = new Map();   // `${catalog tag}|${set}|${ids}` -> gridFit's answer (one catalog's; at most FITS_KEPT)
const FITS_KEPT = 24;
/** The catalog's fit, as the official grid's route asks it (gridFit(catalog, ids, { setId })), kept per catalog. */
async function fitFor(catalog, tag) {
    if (!catalog) return null;
    let mod;
    try { mod = await fitModule(); } catch { return null; }
    const f = (ids, setId, extra = null) => {
        const k = `${tag}|${setId}|${ids.join(',')}|${extra ? require('crypto').createHash('sha1').update(JSON.stringify(extra)).digest('hex') : ''}`;
        if (!fitsKept.has(k)) {
            let v = null;
            try { v = mod.gridFit(catalog, ids, extra ? { setId, extra } : { setId }); } catch { v = null; }
            fitsKept.set(k, v);
            if (fitsKept.size > FITS_KEPT) fitsKept.delete(fitsKept.keys().next().value);
        }
        return fitsKept.get(k);
    };
    return f;
}

let kept = { sig: null, grids: new Map() };   // the last signature's grids: the list builds them all, a grid then is free
/**
 * A question -> { code, body (JSON text) }. query: { id } (one grid) or {} (the list with every arm's counts); `sig` (the route's
 * signature) keeps the built grids until it moves, `tag` names the catalog for the fit. L: ui/shared/leaderboard.js (the corpus' problems).
 */
async function answer(query, { catalog = null, L = null, N = undefined, db, board = OB.load(), cfg = OG.loadConfig(), readers = null, order = undefined, exists = null, fit = undefined, etaRows = null, now = Date.now() } = {}) {
    const q = query || {};
    const reg = checkEntries(load(), board);
    if (!(q.sig && kept.sig === q.sig)) kept = { sig: q.sig || null, grids: new Map() };
    const fitFn = fit === undefined ? await fitFor(catalog, q.tag || (catalog && catalog.generatedAt) || '') : fit;
    const keepProblem = catalog && L ? RG.problemFilter(catalog, L) : null;
    if (N === undefined) { try { N = (await RG.uiModules()).N; } catch { N = null; } }   // the runname module: a battery arm's runs are cut by serving config
    let cx = null;
    const gridOf = (e, armFits = false) => {
        const k = `${e.id}|${armFits ? 'fits' : ''}`;
        if (kept.sig && kept.grids.has(k)) return kept.grids.get(k);
        cx = cx || context({ db, board, cfg, readers, catalog, exists });
        let g = buildGrid(e, { cx, catalog, fit: fitFn, keepProblem, order, now, armFits, N });
        // the grid's page (armFits): each column's difficulty, each box's expected odds and time (expectations, 2026-12-04)
        if (armFits && g && !g.error) {
            let mfit = null, hist = null;
            try { mfit = catalog && L ? require('./liveodds').fitOf(catalog, q.tag || (catalog && catalog.generatedAt) || null, L) : null; } catch { mfit = null; }
            try { hist = db ? require('./queue').buildHistory(db.prepare(require('./queue').HISTORY_SQL).all()) : null; } catch { hist = null; }
            try { g = expectations(g, { fit: mfit, L, hist, keyOf: db ? (r, dirs) => rowHistoryKey(db, r, dirs) : null }); } catch (err) { console.error('experiments: expectations failed:', err.message); }
        }
        if (kept.sig) kept.grids.set(k, g);
        return g;
    };
    if (q.id) {
        const e = reg.experiments.find((x) => x.id === q.id);
        if (!e || !e.grid) return { code: 404, body: JSON.stringify({ error: e ? 'this experiment has no grid' : 'no such experiment' }) };
        const g = gridOf(e, true);
        // the lanes' queue around its own items (laneQueue, 2026-12-04): read fresh each time (the clocks move), never kept with the grid
        let lq = null;
        if (!g.error) { try { const er = etaRows ? etaRows() : queueEtaRows(); lq = laneQueue(e, g, { rows: er.rows, pausedLanes: er.pausedLanes, board, now }); } catch (err) { lq = { lanes: [], error: String((err && err.message) || err) }; } }
        return { code: 200, body: JSON.stringify(lq ? { ...g, laneQueue: lq } : g) };   // the grid's page: every arm's strength
    }
    let er = null;   // the queue's items with their estimates, once per answer (none readable: no time remaining)
    try { er = etaRows ? etaRows() : queueEtaRows(); } catch { er = null; }
    const experiments = ordered(reg.experiments).map((e) => {
        if (!e.grid || e.status === 'candidate') return { ...listed(e), counts: null, progress: null, eta: null, running: [], state: stateOf(e, null) };   // a plan: nothing counted
        try {
            const g = gridOf(e);
            if (g.error) return { ...listed(e), counts: null, countsError: g.error, progress: null, eta: null, running: [], state: stateOf(e, null) };
            let eta = null;
            try { eta = er ? etaFor(er.rows, itemsOf(g), { now, pausedLanes: er.pausedLanes }) : null; } catch { eta = null; }
            const progress = progressOf(g);
            return { ...listed(e), counts: summary(g), countsError: null, progress, eta, running: runningOf(g), state: stateOf(e, progress) };
        } catch (err) { return { ...listed(e), counts: null, countsError: String((err && err.message) || err), progress: null, eta: null, running: [], state: stateOf(e, null) }; }
    });
    return { code: 200, body: JSON.stringify({ v: 1, generatedAt: now, errors: reg.errors, experiments }) };
}

// ---- THE UPDATE LOG (2026-12-03; Kyle 12-03: "your stream of updates on experiments--you should write them there in a scrollable log with
// timestamps"). An append-only lab file beside the registry, logs/experiments-log.jsonl (EXPERIMENTS_LOG_FILE overrides), one JSON object per
// line: { "at": "<ISO UTC>", "id": "<experiment id>", "text": "<plain text, line breaks allowed>", "by": "claude" | "kyle" | "<helper>" }.
// Written only by appendLog (tools/experiments-log.js: one O_APPEND write per line, safe beside other writers) or by hand; read here, never
// rewritten. A malformed line is skipped and counted; an id the registry lacks is kept apart ("other"), never dropped. Newest first (a tie:
// the later line first). GET /api/experiments carries each experiment's newest LOG_CAP entries and its count (routes/experiments.js, on the
// server's thread: a log line never makes the worker count the arms again).
const LOG_FILE = process.env.EXPERIMENTS_LOG_FILE || path.join(require('./core').ROOT_DIR, 'logs', 'experiments-log.jsonl');
const LOG_CAP = 200, TEXT_MAX = 20000, SUMMARY_MAX = 400;
const BY = /^[A-Za-z0-9][A-Za-z0-9 _.@+-]{0,63}$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/;

/** The log's text -> { entries: [{ at (ISO), id, text, by }] newest first, skipped (malformed lines) }. */
function parseLog(text) {
    const out = [];
    let skipped = 0, n = 0;
    for (const raw of String(text || '').split('\n')) {
        const l = raw.trim();
        if (!l) continue;
        n++;
        let o;
        try { o = JSON.parse(l); } catch { skipped++; continue; }
        if (!isObj(o)) { skipped++; continue; }
        const t = typeof o.at === 'string' && ISO.test(o.at.trim()) ? Date.parse(o.at.trim()) : NaN;
        const id = typeof o.id === 'string' ? o.id.trim() : '';
        const body = typeof o.text === 'string' ? o.text.replace(/\r\n?/g, '\n').trim() : '';
        // summary (2026-12-03, Kyle: "a one-line human readable summary that shares the current suggestion from the experiment data"): one line
        const sum = typeof o.summary === 'string' ? o.summary.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX) : '';
        if (!Number.isFinite(t) || !id || id.length > 64 || CTRL.test(id) || (!body && !sum) || (o.by != null && typeof o.by !== 'string') || (o.summary != null && typeof o.summary !== 'string')) { skipped++; continue; }
        out.push({ at: new Date(t).toISOString(), id, text: body.slice(0, TEXT_MAX), by: o.by && o.by.trim() ? o.by.trim().slice(0, 64) : null, ...(sum ? { summary: sum } : {}), n });
    }
    out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.n - a.n));
    return { entries: out.map(({ n: _n, ...e }) => e), skipped };
}
let logMemo = { key: null, value: null };
/** The log file, parsed (kept until its mtime / size change); none yet: empty. */
function loadLog(file = LOG_FILE) {
    let st;
    try { st = fs.statSync(file); } catch { return { entries: [], skipped: 0, missing: true }; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (logMemo.key === key) return logMemo.value;
    let value;
    try { value = parseLog(fs.readFileSync(file, 'utf8')); } catch { value = { entries: [], skipped: 0, unreadable: true }; }
    logMemo = { key, value };
    return value;
}
/** What changes the log's answer: the file's mtime and size. */
function logKey(file = LOG_FILE) { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }
/** The log by experiment: { byId: { <id>: { count, entries (newest `cap`) } } (every registered id), other: { count, entries } (ids the
 *  registry lacks), skipped, count (every well-formed entry) }. */
function logView(L, reg, { cap = LOG_CAP } = {}) {
    const ids = new Set(reg.experiments.map((e) => e.id));
    const byId = Object.fromEntries([...ids].map((id) => [id, { count: 0, entries: [] }])), other = { count: 0, entries: [] };
    for (const e of L.entries) {
        const box = ids.has(e.id) ? byId[e.id] : other;
        box.count++;
        if (box.entries.length < cap) box.entries.push(e);
    }
    return { byId, other, skipped: L.skipped || 0, count: L.entries.length };
}
/**
 * Append one entry -> the entry written. The id must be in the registry; text: plain text (line breaks kept); by: a short name; at: an ISO
 * time (default now, to the second, UTC). One write on a file opened O_APPEND, so lines from writers at the same time never interleave;
 * a last line someone left without its newline gets one first. Throws (nothing written) when anything is wrong.
 */
function appendLog({ id, text = '', summary = null, by = 'claude', at = null, file = LOG_FILE, registryFile = FILE, now = Date.now(), registry = null } = {}) {
    const reg = registry || load(registryFile);
    const known = reg.experiments.map((e) => e.id);
    if (typeof id !== 'string' || !known.includes(id)) throw new Error(`no experiment ${id} in the registry (known: ${known.join(', ') || 'none'})`);
    const body = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
    if (summary != null && typeof summary !== 'string') throw new Error('the summary must be text');
    const sum = typeof summary === 'string' ? summary.replace(/\s+/g, ' ').trim() : '';
    if (!body && !sum) throw new Error('an entry needs text or a summary');
    if (body.length > TEXT_MAX) throw new Error(`the text is longer than ${TEXT_MAX} characters`);
    if (sum.length > SUMMARY_MAX) throw new Error(`the summary is longer than ${SUMMARY_MAX} characters (one line)`);
    if (typeof by !== 'string' || !BY.test(by)) throw new Error('by must be a short name (letters, digits, space, _ . @ + -)');
    let when;
    if (at != null) {
        if (typeof at !== 'string' || !ISO.test(at.trim()) || !Number.isFinite(Date.parse(at.trim()))) throw new Error('at must be an ISO time, e.g. 2026-12-03T09:40:00Z');
        when = new Date(Date.parse(at.trim())).toISOString().replace(/\.000Z$/, 'Z');
    } else when = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const entry = { at: when, id, text: body, by, ...(sum ? { summary: sum } : {}) };
    let lead = '';
    try {
        const st = fs.statSync(file);
        if (st.size > 0) {
            const r = fs.openSync(file, 'r'), b = Buffer.alloc(1);
            try { fs.readSync(r, b, 0, 1, st.size - 1); } finally { fs.closeSync(r); }
            if (b[0] !== 0x0a) lead = '\n';
        }
    } catch { /* no file yet */ }
    const fd = fs.openSync(file, 'a');
    try { fs.writeSync(fd, `${lead}${JSON.stringify(entry)}\n`); } finally { fs.closeSync(fd); }
    if (sum) {
        try { setSummary(registryFile, id, sum, when); }
        catch (err) { throw new Error(`the log line was written, but the registry's current summary was not set: ${err.message}`); }
    }
    return entry;
}
/** The registry's current summary of one experiment (summary, summary_at), every other byte of meaning kept: read, set, written to a temporary
 *  file beside it and renamed over it (an atomic replace), 2-space JSON. */
function setSummary(file, id, summary, at) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const e = raw && Array.isArray(raw.experiments) ? raw.experiments.find((x) => x && x.id === id) : null;
    if (!e) throw new Error(`no experiment ${id} in ${path.basename(file)}`);
    e.summary = summary; e.summary_at = at;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try { fs.writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`); fs.renameSync(tmp, file); }
    catch (err) { try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ } throw err; }
}

module.exports = { FILE, LOG_FILE, LOG_CAP, STATUSES, ARMS_MAX, QUEUE_LANES, FEEDERS, normalise, load, checkEntries, ordered, likeRe, armMatcher, entryMatcher, universe, context, buildGrid, expectations, rowHistoryKey, laneQueue, queueEtaRows, summary, listed, signature, answer,
    parseLog, loadLog, logKey, logView, appendLog, progressOf, etaFor, itemsOf, stateOf, runningOf };
