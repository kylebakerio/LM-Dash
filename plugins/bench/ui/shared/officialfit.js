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
// THE RANGE: the fit's exact 95% posterior (lo / hi), and beside it the same range widened x1.7 about the strength (loW /
// hiW, clamped to 0..100). The lab's 10-25 calibration found the dashboard's posterior ranges about x1.7 too narrow; the
// Leaderboard has since widened its rows' ranges with a cluster bootstrap (lib/strengthboot.js), which no draw covers for an
// entry still filling, so the grid shows the flat x1.7 and says so.
//
// A separate file from curated.js / leaderboard.js on purpose: the strength bootstrap fingerprints those two files' code
// (lib/strengthboot.js codeHash), and a change to them would rerun its refits. The server imports this (lib/officialgrid.js
// callers); a page never needs it.
import { curatedPrepare } from './curated.js';
import { difficultyAdjusted } from './leaderboard.js';

export const GRID_WIDEN = 1.7;
export const GRID_WIDEN_NOTE = 'widened x1.7 (the lab\'s calibration: the fit\'s own 95% ranges run about 1.7 times too narrow)';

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
    return { key, m: { key }, c: {}, tasks: Object.fromEntries(cells.map(([id, p]) => [id, { attempts: 1, credit: officialCredit(p), excluded: false }])) };
}

/** A strength record with its widened range: { strength, lo, hi (the posterior), loW, hiW (x widen), coverage, n }. */
export function widened(a, widen = GRID_WIDEN) {
    if (!a || a.strength == null) return null;
    const s = a.strength, lo = a.lo != null ? a.lo * 100 : null, hi = a.hi != null ? a.hi * 100 : null;
    const clamp = (x) => Math.max(0, Math.min(100, x));
    return { strength: s, lo, hi, loW: lo != null ? clamp(s - widen * (s - lo)) : null, hiW: hi != null ? clamp(s + widen * (hi - s)) : null,
        widen, coverage: a.coverage ?? null, n: a.n ?? null };
}

/**
 * catalog (with officialBoard, as /api/models/catalog serves it) + the grid's entry ids -> { <entry id>: widened() record |
 * null (no attempt yet, or not on the board) }. One fit; the caller caches it.
 */
export function gridStrengths(catalog, ids, { widen = GRID_WIDEN } = {}) {
    const P = curatedPrepare(catalog);
    const out = Object.fromEntries((ids || []).map((id) => [id, null]));
    if (!P.set) return out;
    const entries = ((P.board && P.board.entries) || []).filter((e) => e.set === P.set.id && !e.error && e.row);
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
    if (!keyOf.size) return out;
    const groups = [...P.groups.filter((g) => !replaced.has(g.key)), ...P.officialGroups, ...mine];
    const adj = difficultyAdjusted(groups);
    for (const [id, key] of keyOf) out[id] = widened(adj.get(key) || null, widen);
    return out;
}

