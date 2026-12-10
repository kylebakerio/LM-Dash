'use strict';
// WHICH EXPERIMENT A QUEUE ITEM BELONGS TO (2026-12-10, Kyle: the Live view, the Monitor view and the Lanes list should show, for each
// running item, the experiment it belongs to, not just the task). Items carry no experiment field; the registry (logs/experiments.json) already
// says what is theirs, and this reads it the way the Experiments page does (lib/experiments.js rowMatchers):
//   1. a feeder's label prefixes (queueing.feeder.match) -- the most specific claim: the longest matching prefix wins, then the higher priority
//   2. a grid arm's battery patterns (battery_like / battery_regex / exclude_like), an arm's official entry, and the official-fill feeder's
//      entries (the official board's fresh prefixes)
// The floor's own items (label floor-...) are FILL-INS, whatever else lists their prefix (the experiment is kept as `for`); anything unclaimed
// is "no experiment". -> experimentOf({ label }) = { id, title, kind: 'experiment' | 'fill-in' | 'none', for? }
const FILL_IN = 'fill-in';
const NONE = 'no experiment';

function createResolver(loadRegistry, loadBoard) {
    const E = require('./experiments');
    let key = null, matchers = null;
    const byPriority = (a, b) => ((a.queueing && a.queueing.priority) || 1e9) - ((b.queueing && b.queueing.priority) || 1e9);
    function build(reg, board) {
        const entries = new Map(((board && board.entries) || []).map((e) => [e.id, e]));
        const exps = [...((reg && reg.experiments) || [])].sort(byPriority);
        const prefixed = [], patterned = [];
        for (const e of exps) {
            const f = e.queueing && e.queueing.feeder;
            const prefixes = ((f && f.match) || []).filter((p) => typeof p === 'string' && p);
            if (prefixes.length) prefixed.push({ e, longest: (label) => prefixes.reduce((n, p) => (label.startsWith(p) ? Math.max(n, p.length) : n), 0) });
            const tests = [];
            for (const arm of (e.grid && e.grid.arms) || []) {
                try {
                    if (arm.official_entry) { const be = entries.get(arm.official_entry); if (be) tests.push(E.entryMatcher(be)); }
                    else if (arm.battery_like || arm.battery_regex) tests.push(E.armMatcher(arm));
                } catch { /* a bad pattern: this arm claims nothing */ }
            }
            if (f && f.entries) for (const names of Object.values(f.entries)) for (const n of names || []) { const be = entries.get(n); if (be) tests.push(E.entryMatcher(be)); }
            if (tests.length) patterned.push({ e, test: (label) => tests.some((t) => t(label)) });
        }
        return { prefixed, patterned };
    }
    function list() {
        let reg = null, board = null;
        try { reg = loadRegistry(); } catch { reg = null; }
        try { board = loadBoard(); } catch { board = null; }
        const k = [reg, board];
        if (!matchers || key[0] !== k[0] || key[1] !== k[1]) { matchers = build(reg, board); key = k; }   // load() keeps the same object until its file changes
        return matchers;
    }
    function experimentOf(item) {
        const label = String((item && item.label) || '');
        let hit = null;
        if (label) {
            try {
                const { prefixed, patterned } = list();
                let best = 0;   // a feeder's longest matching prefix wins (the most specific claim); ties go to the higher priority (the list's order)
                for (const m of prefixed) { const n = m.longest(label); if (n > best) { best = n; hit = m; } }
                if (!hit) hit = patterned.find((m) => m.test(label)) || null;
            } catch { hit = null; }
        }
        const of = hit ? { id: hit.e.id, title: hit.e.title } : null;
        if (/^floor-/.test(label)) return { id: null, title: FILL_IN, kind: 'fill-in', ...(of ? { for: of } : {}) };
        return of ? { ...of, kind: 'experiment' } : { id: null, title: NONE, kind: 'none' };
    }
    return { experimentOf };
}

/** The live one: logs/experiments.json and the official board, each re-read only when its file changes. */
let shared = null;
function experimentOf(item) {
    if (!shared) shared = createResolver(() => require('./experiments').load(), () => require('./officialboard').load());
    return shared.experimentOf(item);
}

module.exports = { createResolver, experimentOf, FILL_IN, NONE };
