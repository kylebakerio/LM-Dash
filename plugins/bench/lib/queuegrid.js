'use strict';
// THE QUEUE AS A GRID (2026-11-30). Kyle 11-30: "And the live lab section, likewise, should have an option to view the queue in this
// format? And gray rectangle fill-in with the number the upcoming runs have in the queue...", then "queue numbers should be card
// (lane, really, as a lane can be multi-card) + number, yes."
//
// ROWS are the configs / arms that are queued or running: an item whose battery starts with an official entry's fresh prefix is that
// entry's row (one row for a config that runs on two lanes), any other item is grouped by what it runs (ui/benchmarks/runname.js
// describeRun, as the Queue page names it, its engine and the arm its env makes). COLUMNS are the problems any row has queued, running or
// done, in the grid's own column order (lib/officialgrid.js). A box: the row's finished runs on the problem (an official entry's
// counted attempts, as on the official grid; any other row's earliest runs of the batteries the queue ran for it, lib/rowsgrid.js),
// the running marker the grid already has, and a gray rectangle per upcoming run: "<lane short name> <n>", n its place in THAT LANE'S
// queue (1 = next to start; a lane can be several cards, so it is named by lane). The place counts every pending item of the lane, a
// stage or a shell item too. A held item (status paused) and a lane that is paused are not upcoming; the page's notes say how many are
// held. An item whose tasks are chosen when it starts (task_source) has no boxes; it is counted in the notes too.
// LAB ONLY: the items, the lanes and the battery names are the lab's own (publicGrid never sees this grid).
const path = require('path');
const OB = require('./officialboard');
const OG = require('./officialgrid');
const RG = require('./rowsgrid');

const QUEUE_ROWS_MAX = 40;

const parse = (s, d) => { try { const v = JSON.parse(s || 'null'); return v == null ? d : v; } catch { return d; } };
/** A lane's short name: "local-gpu" -> "gpu", "laptop-4090" -> "4090", "cloud" -> "cloud". */
const shortOf = (lane) => String(lane).replace(/^(?:local|laptop)-/, '') || String(lane);
/** lane -> its short name; two lanes with the same one keep their full names. */
function laneShorts(lanes) {
    const all = [...new Set(lanes)], n = new Map();
    for (const l of all) n.set(shortOf(l), (n.get(shortOf(l)) || 0) + 1);
    return new Map(all.map((l) => [l, n.get(shortOf(l)) > 1 ? l : shortOf(l)]));
}

let ctxReady = false;
/** The page's one rule for a context size in words (ui/shared/ctxlabel.js, read from globalThis.CtxLabel by runname.js): loaded once, so a config's
 *  name never changes with what else this thread has loaded. */
function loadCtxLabel() {
    if (ctxReady) return;
    ctxReady = true;
    try { require('./core').lib('ctxlabel'); } catch { /* the number is shown as it is */ }
}
// What says where an item runs, on which problem and as whose continuation, not what it runs: not part of a row's identity.
const NOT_CONFIG = /^CODEBENCH_(?:PROMPT_LEVEL|DEVICES|ALLOW_RERUN|RESEND_ON_EARLY_STOP|MATERIALIZE|VERIFY_ON_FAIL|CONTINUE_\w+|REVIEW_\w+|PLAN_FROM_FINAL)$|^HIPFIRE_SHIM_|^QUEUE_/;
const words = (cmd) => (String(cmd || '').match(/'[^']*'|"[^"]*"|\S+/g) || []);
/**
 * The Radiance launcher dir bin-radiance270 (sweeps/radiance-qwen4-1209) ran the 2.8.0 image from 2026-12-10 13:59 MST (20:59Z) on, its header
 * still saying 2.7.0; bin-radiance280 is its copy pinned to the 2.8.0 digest. A command through the old dir that started then, or has not started
 * (it will run 2.8.0), is read as the new dir, so a finished run and a queued item of one engine are one config and the engine says radiance280;
 * one that started before the cutover keeps radiance270. `started` is the item's or run's start (ISO UTC; null = not started).
 */
const RADIANCE_280_FROM = '2026-12-10T20:59:00Z';
function engineAlias(cmd, started) {
    if (!/bin-radiance270\//.test(String(cmd || ''))) return cmd;
    if (started && String(started) < RADIANCE_280_FROM) return cmd;
    return String(cmd).replace(/bin-radiance270\//g, 'bin-radiance280/');
}
/** The launch command's parts ("-c 131072"), the port dropped and the cards named by kind and number, not by index ("-dev ROCm,ROCm"): two
 *  lanes of one machine serve the same config on different cards. */
function commandParts(cmd) {
    const out = [];
    const w = words(cmd);
    for (let i = 0; i < w.length; i++) {
        if (i && /^-{1,2}[A-Za-z]/.test(w[i])) {
            const vals = [];
            while (i + 1 < w.length && !/^-{1,2}[A-Za-z]/.test(w[i + 1])) vals.push(w[++i]);
            const name = w[i - vals.length];
            if (/^--(?:port|host)$/.test(name)) continue;
            out.push([name, ...(/^(?:-dev|--device)$/.test(name) ? vals.map((v) => v.replace(/\d+/g, '')) : vals)].join(' '));
        } else out.push(w[i]);
    }
    return out;
}
/** What an item runs, apart from where and on which problem -> { key, parts, model, detail }: the serving config and the arm exactly (speed is only
 *  ever one exact serving config's), named as the Queue page names it (N: ui/benchmarks/runname.js). */
function configOf(item, N) {
    loadCtxLabel();
    const env = item.env || {};
    const launch = engineAlias(item.launch_cmd, item.started_at);
    const d = N.describeRun({ label: item.label, kind: 'run', runner: item.runner, model: item.model, launch_cmd: launch, env: { ...env, CODEBENCH_PROMPT_LEVEL: null }, tasks: [] });
    // the engine's install dir ("avalon-3f0b124e1-rocm10.2"; behind a lane's wrapper, the dir it is pointed at: "bin-prism-b12232-cuda")
    const bits = String(env.LAPTOP_LANE_BIN || (words(launch)[0] || '')).replace(/['"]/g, '').split('/').filter(Boolean);
    const engine = env.LAPTOP_LANE_BIN ? bits[bits.length - 2] || null : bits[bits.length - 2] === 'bin' ? bits[bits.length - 4] || bits[bits.length - 3] : null;
    const chips = d.chips || [];
    const quant = chips[0] && /\d/.test(chips[0]) && /Q|F16|BPW|IQ/i.test(chips[0]) ? chips[0] : null;
    const more = ['CODEBENCH_ROW_VARIANT', 'CODEBENCH_OC_PLUGINS', 'CODEBENCH_RUNNER'].filter((k) => env[k]).map((k) => `${k.slice('CODEBENCH_'.length).toLowerCase().replace(/_/g, ' ')} ${env[k]}`);
    if (env.CODEBENCH_DOCS === 'off') more.push('docs off');   // on is the rule (Kyle 11-29: docs ON for every run)
    const parts = [...commandParts(launch), ...Object.keys(env).filter((k) => env[k] != null && env[k] !== '' && !NOT_CONFIG.test(k)).sort().map((k) => `${k}=${k === 'HIP_VISIBLE_DEVICES' ? String(env[k]).replace(/\d+/g, '') : env[k]}`)];
    const detail = (quant ? chips.slice(1) : chips).concat(engine && !chips.includes(engine) ? [engine.replace(/^bin-/, '')] : [], more).join(' · ');
    return { key: JSON.stringify([d.model, quant, item.runner || null, launch ? null : item.model || null, parts]), parts, model: [d.model, quant].filter(Boolean).join(' '), detail };
}
/** Rows whose names read alike get what tells them apart, from the parts of their commands and settings. */
function tellApart(rows) {
    const by = new Map();
    for (const r of rows) { const k = JSON.stringify([r.head.model, r.head.detail]); by.set(k, [...(by.get(k) || []), r]); }
    for (const group of by.values()) {
        if (group.length < 2 || group.some((r) => !r.parts)) continue;
        for (const r of group) {
            const own = r.parts.filter((x) => !group.every((o) => o.parts.includes(x))).map((x) => { const t = x.replace(/^CODEBENCH_/, '').replace(/^OPENCODE_CONFIG_CONTENT=/, 'opencode config '); return t.length > 48 ? `${t.slice(0, 47)}…` : t; });
            r.head = { ...r.head, detail: [r.head.detail, ...(own.length ? own.slice(0, 3) : ['without the others\' settings'])].filter(Boolean).join(' · ') };
        }
    }
}

/** The queue's rows of the runs table: run items in the states asked for (`status` IN), oldest place first. */
function items(db, statuses) {
    return db.prepare(`SELECT id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, resolved_tasks_json, task_source_json, started_at, result_dir FROM queue_items
        WHERE status IN (${statuses.map(() => '?').join(', ')}) ORDER BY lane, position, id`).all(...statuses).map((q) => ({ ...q, env: parse(q.env_json, {}), tasks: parse(q.resolved_tasks_json, null) || parse(q.tasks_json, []) || [], source: !!q.task_source_json }));
}
const problemsOf = (item) => {
    const { problemId } = require('./models');
    const level = item.env.CODEBENCH_PROMPT_LEVEL || 'L2';
    return item.tasks.filter((t) => typeof t === 'string').map((t) => [problemId(t, level), t]);
};

/**
 * The queue's run items placed, as every grid of upcoming runs reads them (this file's, lib/experiments.js): { active (running and pending
 * items, lane order), heldItems (paused), pausedLane (Set), allLanes, short (lane -> its short name), place (lane -> its pending items),
 * offLane (lane -> pending items of a paused lane), offItems (those items), unplaced (pending items whose tasks are chosen at start), slots }. A slot is one run item
 * with tasks: { item, n (its place in its lane, 1 = next; 0 running), running: { pid, box } | null (box: since, lane, dir, task, result_dir),
 * pending: [[pid, box]] (box: lane, short, n, item, label) }. A running several-task item's current task is its first with no result file yet
 * (`exists`); a running item with none left has a slot and no box. Nothing of a paused lane is upcoming; a held item is not either.
 */
function placeQueue(db, { exists = null } = {}) {
    const fs = require('fs'), has = exists || ((f) => fs.existsSync(f));
    const active = items(db, ['running', 'pending']);
    let heldItems = [], lanesDb = [];
    try { heldItems = items(db, ['paused']); } catch { heldItems = []; }
    try { lanesDb = db.prepare('SELECT lane, paused FROM queue_lanes').all(); } catch { lanesDb = []; }
    const pausedLane = new Set(lanesDb.filter((l) => l.paused).map((l) => l.lane));
    const allLanes = [...new Set([...lanesDb.map((l) => l.lane), ...active.map((i) => i.lane)])];
    // a name is only as long as the lanes with something to show need it (an idle lane of the same card is no reason)
    // and an idle lane whose short name is a shown one's keeps its full name, so the lanes line and the boxes say the same
    const short = laneShorts(active.filter((i) => i.status === 'running' || !pausedLane.has(i.lane)).map((i) => i.lane)), taken = new Set(short.values());
    for (const l of allLanes) if (!short.has(l)) short.set(l, taken.has(shortOf(l)) ? l : shortOf(l));
    const place = new Map(), offLane = new Map(), slots = [], offItems = [];   // lane -> pending items seen so far
    let unplaced = 0;
    for (const item of active) {
        if (item.status === 'pending') {
            if (pausedLane.has(item.lane)) { offLane.set(item.lane, (offLane.get(item.lane) || 0) + 1); offItems.push(item); continue; }   // nothing of a paused lane is upcoming
            place.set(item.lane, (place.get(item.lane) || 0) + 1);
        }
        if (item.kind !== 'run') continue;
        const n = item.status === 'pending' ? place.get(item.lane) : 0;
        if (!item.tasks.length) { if (item.status === 'pending' && item.source) unplaced++; continue; }
        const slot = { item, n, running: null, pending: [] };
        slots.push(slot);
        if (item.status === 'running') {
            const cur = item.tasks.length > 1 && item.result_dir ? item.tasks.find((t) => !has(path.join(item.result_dir, `${t}.json`))) : item.tasks[0];
            if (cur) slot.running = { pid: problemsOf({ ...item, tasks: [cur] })[0][0], box: { since: item.started_at || null, lane: item.lane, dir: String(item.label), task: cur, result_dir: item.result_dir || null } };
            continue;
        }
        for (const [pid] of problemsOf(item)) slot.pending.push([pid, { lane: item.lane, short: short.get(item.lane) || item.lane, n, item: item.id, label: String(item.label) }]);
    }
    return { active, heldItems, pausedLane, allLanes, short, place, offLane, offItems, unplaced, slots };
}

/**
 * The queue's grid (see above): { v, kind: 'queue', title, set, rows, lanes, notes, generatedAt }. board / cfg: the official board and
 * the official grid's file; N: the run-name module; keepProblem: the corpus' problems; exists: a result file's test (a several-task item);
 * breathe(): between two rows, on the server's own thread.
 */
async function buildQueueGrid({ db, board = null, cfg = null, N, readers = null, catalog = null, keepProblem = null, order = undefined, exists = null, breathe = null, now = Date.now() }) {
    const { active, heldItems, pausedLane, allLanes, short, place, offLane, unplaced, slots } = placeQueue(db, { exists });
    const entries = (board && board.entries) || [];
    const rowsMap = new Map();   // key -> { key, kind, head, entry, batteries: Set, pending, running }
    const cfgRow = new Map(((cfg && cfg.rows) || []).map((r) => [r.entry, r]));
    const rowOf = (item) => {
        const e = entries.find((x) => (x.fresh_prefixes || [x.fresh_prefix]).some((p) => p && String(item.label || '').startsWith(p)));
        let k, head, parts = null;
        if (e) {
            const c = cfgRow.get(e.id);
            k = `e:${e.id}`; head = { model: c ? c.model : e.label, detail: c ? c.detail : null, arm: c ? c.arm : null, armLabel: c ? c.armLabel : null };
        } else {
            const c = configOf(item, N);
            k = `c:${c.key}`; parts = c.parts; head = { model: c.model, detail: c.detail || null, arm: null, armLabel: null };
        }
        if (!rowsMap.has(k)) rowsMap.set(k, { key: k, entry: e || null, head, parts, batteries: new Set(), pending: {}, running: {}, first: Infinity });
        return rowsMap.get(k);
    };
    const notes = [];
    for (const s of slots) {
        const row = rowOf(s.item);
        row.batteries.add(String(s.item.label));
        row.first = Math.min(row.first, s.n);
        if (s.running) row.running[s.running.pid] = s.running.box;
        for (const [pid, box] of s.pending) (row.pending[pid] = row.pending[pid] || []).push(box);
    }
    // what the queue already ran for a row: the batteries of its finished items (an official row counts its entry's own)
    const rd = { ...OB.defaultReaders(), ...(readers || {}) }, cx = RG.rowsContext({ board, cfg, db, readers });
    let done = [];
    try { done = rowsMap.size ? items(db, ['done', 'failed', 'cancelled', 'interrupted', 'skipped']).filter((q) => q.kind === 'run') : []; } catch { done = []; }
    const memo = new Map();
    let seen = 0;
    for (const q of done) {
        if (breathe && ++seen % 200 === 0) await breathe();
        const mk = JSON.stringify([engineAlias(q.launch_cmd, q.started_at), q.env_json, q.runner, q.model]), m = memo.get(mk) || configOf(q, N).key;
        memo.set(mk, m);
        const e = entries.find((x) => (x.fresh_prefixes || [x.fresh_prefix]).some((p) => p && String(q.label || '').startsWith(p)));
        const row = rowsMap.get(e ? `e:${e.id}` : `c:${m}`);
        if (row) row.batteries.add(String(q.label));
    }
    const rows = [...rowsMap.values()].sort((a, b) => a.first - b.first || (a.head.model < b.head.model ? -1 : 1)).slice(0, QUEUE_ROWS_MAX);
    tellApart(rows);
    const counted = [];
    for (const r of rows) {
        if (breathe && counted.length) await breathe();
        counted.push(r.entry ? OB.countEntry(db, board.sets[r.entry.set], r.entry, cx.ql, rd, cx.qe, { detail: true })
        : OB.countEntry(db, { problems: [], attempts: cx.attempts, cap_s: cx.cap }, { id: r.key, fresh_prefixes: [], fresh_prefix: null, filter: { model_path_like: [], battery_like: [], batteries: [...r.batteries], n_ctx: null, kv: null, engine: null, any: true } }, new Map(), rd, cx.qe, { detail: true }));
    }
    const mine = new Set(rows.flatMap((r) => (r.entry && board.sets[r.entry.set] ? board.sets[r.entry.set].problems : [])));
    const want = (pid) => !keepProblem || keepProblem(pid) || mine.has(pid);
    const ids = new Set(), firstDone = new Map();
    rows.forEach((r, i) => {
        for (const pid of [...Object.keys(r.pending), ...Object.keys(r.running)]) ids.add(pid);
        for (const [pid, list] of Object.entries(counted[i]._per)) if (want(pid)) { ids.add(pid); for (const a of list) { const t = Date.parse(a.started_at) + (Number(a.wall_s) || 0) * 1000; if (Number.isFinite(t) && !(firstDone.get(pid) <= t)) firstDone.set(pid, t); } }
    });
    const byLevel = OG.orderProblems([...ids], rd.members), rank = order === undefined ? OG.loadOrder() : order;
    const problems = (rank ? OG.infoOrder(byLevel, rank) : OG.completionOrder(byLevel, firstDone, new Set(rows.flatMap((r) => Object.keys(r.running))), new Map()))
        .map((p) => ({ ...p, firstDone: firstDone.has(p.id) ? new Date(firstDone.get(p.id)).toISOString() : null, points: null, held: false, infoPerMin: rank && rank.has(p.id) ? rank.get(p.id).infoPerMin : null, infoRank: rank && rank.has(p.id) ? rank.get(p.id).rank : null }));
    const out = [];
    for (const [i, r] of rows.entries()) {
        if (breathe && i) await breathe();
        const t = OG.rowCells(counted[i], problems, db, cx.qe, OG.batteryModels(catalog));
        const all = Object.values(t.cells).flat();
        const running = {};
        for (const [pid, run] of Object.entries(r.running)) running[pid] = { ...run, prior: OG.priorLegs(db, run.dir, run.task, cx.qe) };
        for (const list of Object.values(r.pending)) list.sort((a, b) => (a.n - b.n) || (a.lane < b.lane ? -1 : 1));   // the next to start first
        out.push({ entry: r.entry ? r.entry.id : r.key, ...r.head, free: !r.entry, queue: true, modelKey: null, counted: all.length, needed: r.entry ? board.sets[r.entry.set].problems.length * board.sets[r.entry.set].attempts : null,
            passes: t.passes, credit: Math.round(t.credit * 1000) / 1000, problemsRun: t.problemsRun, problemsPassed: t.problemsPassed, strength: null, cells: t.cells, running, pending: r.pending });
    }
    const lanes = allLanes.map((l) => ({ lane: l, short: short.get(l), paused: pausedLane.has(l), pending: place.get(l) || 0, off: offLane.get(l) || 0, held: heldItems.filter((x) => x.lane === l).length, running: active.filter((x) => x.lane === l && x.status === 'running').length })).filter((l) => l.pending || l.running || l.paused || l.held).sort((a, b) => (a.lane < b.lane ? -1 : 1));
    for (const [l, n] of offLane) notes.push(`${l} is paused: its ${n} queued item${n === 1 ? ' is' : 's are'} not shown`);
    if (heldItems.length) notes.push(`${heldItems.length} held item${heldItems.length === 1 ? ' is' : 's are'} not shown`);
    if (unplaced) notes.push(unplaced === 1 ? '1 queued item chooses its problems when it starts and has no box' : `${unplaced} queued items choose their problems when they start and have no boxes`);
    if (rowsMap.size > QUEUE_ROWS_MAX) notes.push(`${rowsMap.size} configs are queued; the first ${QUEUE_ROWS_MAX} by place are shown`);
    return { v: 1, kind: 'queue', title: 'The queue', set: { id: 'queue', attempts: cx.attempts, cap_s: cx.cap, points: null, order: rank ? 'info' : 'completed', problems }, rows: out, lanes, notes,
        generatedAt: now, catalogAt: (catalog && catalog.generatedAt) || null };
}

/** What the grid is a function of, cheaply: the queue, the runs, the lanes, the board, grid and ranking files, the catalog. */
function signature({ db, catalogTag = '' }) {
    let q = '-';
    try {
        // every upcoming item as it is, not the newest updated_at: idle-guard.py and cloud-quota-watch.py write a place or a status and leave it alone
        const r = db.prepare(`SELECT group_concat(id || ':' || lane || ':' || position || ':' || status || ':' || coalesce(updated_at, ''), ',') AS s FROM (SELECT * FROM queue_items WHERE status IN ('pending', 'running') ORDER BY id)`).get();
        const h = db.prepare("SELECT group_concat(lane || n) AS s FROM (SELECT lane, count(*) AS n FROM queue_items WHERE status = 'paused' GROUP BY lane ORDER BY lane)").get();
        const l = db.prepare('SELECT group_concat(lane || paused) AS s FROM (SELECT lane, paused FROM queue_lanes ORDER BY lane)').get();
        q = require('crypto').createHash('sha1').update(`${r.s}|${h.s}|${l.s}`).digest('hex');
    } catch { /* no queue table */ }
    return `${RG.signature({ db, catalogTag })}|${q}`;
}

/** The answer from the worker (ask: queue-grid) -> { code, body, etag: null }. board, cfg: read here; breathe: see buildQueueGrid. */
async function answer({ catalog, L, N, db, breathe = null, now = Date.now() }) {
    const board = OB.load(), cfg = OG.loadConfig();
    const g = await buildQueueGrid({ db, board, cfg, N, catalog, keepProblem: RG.problemFilter(catalog, L), breathe, now });
    return { code: 200, body: JSON.stringify(g), etag: null };
}
module.exports = { buildQueueGrid, placeQueue, configOf, engineAlias, laneShorts, shortOf, signature, answer, QUEUE_ROWS_MAX };
