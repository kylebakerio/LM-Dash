// THE OFFICIAL GRID'S STRENGTHS (2026-11-28; lib/officialgrid.js). Kyle 11-28: "Have estimated strength numbers and confidence
// numbers by the row header on the left."
//
// THE SAME FIT AS THE LEADERBOARD'S (ui/shared/curated.js curatedBoard, its fit B): every config of every Leaderboard row a group
// of its own, each COMPLETE official entry in place of the config it stands for -- and here each grid entry a group of its own
// too, complete or still filling (the Leaderboard fits an entry only once complete). An entry's group is its counted attempts,
// one cell per problem at its credit per attempt (a composite: bugs fixed / bugs), exactly curatedPrepare's official groups.
// So that no run counts twice, an entry's group also replaces the configs of its model row that hold the same runs (the row's
// configs on the entry's engine whose context / KV match its filter, as curatedPrepare matches an entry to its config). Its
// strength is the fit's difficulty-weighted expected score out of 100; with few attempts it sits near the fit's prior for a
// group of its own (the typical config), and the range says how little is known yet.
//
// THE RANGE IS THE LEADERBOARD'S (2026-11-29; it was the posterior widened x1.7 for a day, from an outdated note: the flat
// x1.7 was retired 11-24). A COMPLETE entry the Leaderboard shows as an official row reads exactly as there -- its strength
// and its shown range, each end the wider of the fit's posterior and the refits' spread (curatedBoard,
// curatedApplyBootRanges). An entry still filling is on no Leaderboard row and has no refits: its range is the fit's own
// posterior, which is what the Leaderboard shows for a row without refits. loW / hiW (what the page draws) are that range.
//
// WHAT A PROBLEM IS WORTH (2026-11-29, Kyle: "The problem columns should show what percent of the strength score they are
// worth."): the strength is S(theta) = sum over EVERY problem the fit scores (the whole corpus, not only the set) of points_j x
// P(theta, j), and the points sum to 100 over them (leaderboard.js difficultyAdjusted taskPoints: the chance a typical config
// -- the median ability -- fails it, scaled). So a problem's points ARE its percent of the 100: the same for every row of one
// fit (they move a little with every refit), and a row earns points_j x its fitted chance of solving it, not the points for a
// pass. gridFit returns them for the set's problems beside the strengths, from the same fit; a level problem the fit holds
// (fewer than its minimum of configs scored it) is worth 0, one no group ran is absent.
//
// A separate file from curated.js / leaderboard.js on purpose: the strength bootstrap fingerprints those two files' code
// (lib/strengthboot.js codeHash), and a change to them would rerun its refits. The server imports this (lib/officialgrid.js
// callers); a page never needs it.
import { curatedPrepare, curatedBoard } from './curated.js';
import { difficultyAdjusted, bugShares } from './leaderboard.js';

export const GRID_WIDEN = 1;   // the Leaderboard's own range (no widening); kept as a knob, widened() applies it

// an entry's row key "local|family|quant|engine" (cloud: "cloud|model|effort:x") -> its model part and its engine part
const modelOfEntry = (e) => { const s = String(e.row).split('|'); return s[0] === 'local' ? s.slice(0, 3).join('|') : s.slice(0, 2).join('|'); };
const engineOfEntry = (e) => { const s = String(e.row).split('|'); return s[0] === 'local' ? s.slice(3).join('|') || null : null; };
// as curated.js entryMatches: does config x (curatedConfigOf) fit the entry's context / KV filter?
function entryMatches(e, x) {
    const f = (e && e.filter) || {};
    const n = f.n_ctx;
    if (n != null && x.ctx != null && (Array.isArray(n) ? !(x.ctx >= n[0] && x.ctx <= n[n.length - 1]) : Number(n) !== x.ctx)) return false;
    if (f.kv && x.kv && f.kv !== x.kv) return false;
    return true;
}
const officialCredit = (p) => (p.credit != null ? p.credit : p.passes) / p.attempts;

/** An entry's problems -> its fit group (curatedPrepare's official groups' shape), or null with no attempt yet. */
export function entryGroup(key, e) {
    const cells = Object.entries((e && e.problems) || {}).filter(([, p]) => p && p.attempts > 0);
    if (!cells.length) return null;
    return { key, m: { key }, c: {}, tasks: Object.fromEntries(cells.map(([id, p]) => { const b = bugShares(p.bugItems); return [id, { attempts: 1, credit: officialCredit(p), excluded: false, ...(b ? { bugItems: b } : {}) }]; })) };
}

/** A fit record (difficultyAdjusted: lo / hi on 0..1) -> { strength, lo, hi (the posterior, /100), loW, hiW (the range shown:
 *  x widen about the strength, clamped to 0..100; at 1 the posterior itself), widen, rangeFrom, coverage, n, source: 'fit' }. */
export function widened(a, widen = GRID_WIDEN) {
    if (!a || a.strength == null) return null;
    const s = a.strength, lo = a.lo != null ? a.lo * 100 : null, hi = a.hi != null ? a.hi * 100 : null;
    const clamp = (x) => Math.max(0, Math.min(100, x));
    return { strength: s, lo, hi, loW: lo != null ? clamp(s - widen * (s - lo)) : null, hiW: hi != null ? clamp(s + widen * (hi - s)) : null,
        widen, rangeFrom: { lo: 'fit', hi: 'fit' }, coverage: a.coverage ?? null, n: a.n ?? null, source: 'fit' };
}
/** A Leaderboard official row -> the same record shape, its numbers as the Leaderboard shows them. */
function fromLeaderboard(row) {
    return { strength: row.strength, lo: row.postLo ?? row.lo, hi: row.postHi ?? row.hi, loW: row.lo, hiW: row.hi, widen: 1,
        rangeFrom: row.rangeFrom || { lo: 'fit', hi: 'fit' }, coverage: row.coverage ?? null, n: row.problems ?? null, source: 'leaderboard' };
}

/**
 * SEVERAL OFFICIAL SETS (2026-11-29): a grid entry is fitted whatever official set it is on (each entry's counts are its own set's);
 * the column points and held problems are over the GRID's set -- `setId` (lib/officialgrid.js gridSetId), else the set the ids'
 * entries are on (when they share one), else the board's current set.
 *
 * catalog (with officialBoard, as /api/models/catalog serves it) + the grid's entry ids -> { strengths: { <entry id>: widened()
 * record | null (no attempt yet, or not on the board) }, points: { <set problem>: its points of the strength's 100 | 0 (held) }
 * (a problem no group ran: absent) | null (no fit), held: [problem ids the fit holds] }. One fit; the caller caches it.
 *
 * `extra` (2026-11-29, the grid's comparison rows: lib/officialgrid.js buildCompare): [{ id, modelKey, problems }] fitted as groups of
 * their own beside the entries, each in place of its cloud model's configs (and of its complete official entry), so no run counts
 * twice; strengths carries them by id. A fit with extras is for THEIR strengths only -- the grid's own rows keep the fit without
 * them, so the toggle never moves a local row's number.
 */
export function gridFit(catalog, ids, { widen = GRID_WIDEN, setId = null, extra = [] } = {}) {
    const P = curatedPrepare(catalog);
    const out = Object.fromEntries((ids || []).map((id) => [id, null]));
    const none = { strengths: out, points: null, held: [] };
    const entries = ((P.board && P.board.entries) || []).filter((e) => P.sets[e.set] && !e.error && e.row);
    const onIds = [...new Set(entries.filter((e) => (ids || []).includes(e.id)).map((e) => e.set))];
    const gset = (setId && P.sets[setId]) || (onIds.length === 1 ? P.sets[onIds[0]] : null) || P.set;
    if (!gset) return none;
    const replaced = new Set(P.replaced);
    const mine = [];
    const keyOf = new Map();
    for (const id of ids || []) {
        const e = entries.find((x) => x.id === id);
        if (!e) continue;
        const r = P.rows.get(modelOfEntry(e));
        // a complete entry the Leaderboard already fits as its row's official group: the same group, not a second copy
        if (r && r.entry === e && e.complete && P.officialGroups.some((g) => g.key === `official|${r.id.key}`)) { keyOf.set(id, `official|${r.id.key}`); continue; }
        const g = entryGroup(`grid|${id}`, e);
        if (!g) continue;
        mine.push(g); keyOf.set(id, g.key);
        if (r) {
            const eng = engineOfEntry(e);
            for (const cg of r.configs.values()) if (cg.cells && cg.cells.length && (!eng || (cg.x.engine && cg.x.engine.key === eng)) && entryMatches(e, cg.x)) replaced.add(cg.fitKey);
        }
    }
    const gone = new Set();   // complete official groups an extra row stands for
    for (const x of extra || []) {
        out[x.id] = null;
        const g = entryGroup(`grid|${x.id}`, x);
        if (!g) continue;
        mine.push(g); keyOf.set(x.id, g.key);
        for (const r of P.rows.values()) for (const cg of r.configs.values()) {
            if (![...cg.models].some((m) => m && m.key === x.modelKey)) continue;
            replaced.add(cg.fitKey);
            if (r.entry && r.entry.complete && r.chosen === cg) gone.add(`official|${r.id.key}`);
        }
    }
    if (!keyOf.size) return none;
    const groups = [...P.groups.filter((g) => !replaced.has(g.key)), ...P.officialGroups.filter((g) => !gone.has(g.key)), ...mine];
    const adj = difficultyAdjusted(groups);
    for (const [id, key] of keyOf) out[id] = widened(adj.get(key) || null, widen);
    const points = {};
    for (const pid of gset.problems || []) if (adj.taskPoints && adj.taskPoints.has(pid)) points[pid] = adj.taskPoints.get(pid);
    const held = (gset.problems || []).filter((pid) => adj.levelUnscored && adj.levelUnscored.has(pid));
    // a complete entry the Leaderboard shows: its row there, exactly (strength and the shown range with the refits)
    if ([...keyOf.values()].some((k) => k.startsWith('official|'))) {
        const lb = curatedBoard(catalog).rows.filter((r) => r.kind === 'official' && r.official);
        for (const [id, key] of keyOf) {
            const row = key.startsWith('official|') ? lb.find((r) => r.official.id === id) : null;
            if (row && Number.isFinite(row.strength)) out[id] = fromLeaderboard(row);
        }
    }
    return { strengths: out, points, held };
}

/** gridFit's strengths alone (its callers before 2026-11-29). */
export function gridStrengths(catalog, ids, opts) { return gridFit(catalog, ids, opts).strengths; }

