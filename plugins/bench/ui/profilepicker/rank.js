// The bench plugin's ranking for the core's profile picker (ui/profilepicker, 2026-11-26; until then the picker was this
// plugin's): its models best quality first, as the model picker ranks them (the Models page's Quality ladder, strength
// /100), each model's numbers in its group header, and "thin" where a model's place could move a lot. Registered with
// LMDash.provide('profilepicker.rank'); the picker asks for it each time it opens.

import { catalogStore } from '../benchmarks/util.js';
import { fitFor, ladderPoints, overviewView, overviewCatalog, overviewRowKey } from '../shared/leaderboard.js';
import { pickerRows, speedAt32k, ggufModelKey, THIN_TASKS, THIN_WIDTH } from '../modelpicker/rank.js';

// The same catalog and fit the model picker ranks with (its facet chips and ladder rate).
// The page's one catalog (ui/benchmarks/util.js catalogStore, 2026-10-06): shared with the Models tab, so opening the
// picker after it costs no request inside the minute, and one "still current?" request (a 304) after that.
const CATALOG_TTL = 60 * 1000;
function loadCatalog() {
    return catalogStore.load({ maxAgeMs: CATALOG_TTL }).then((r) => (r.error ? { error: r.error } : r.catalog));
}
// One quality measure everywhere (2026-09-29): strength /100 -- the fit's rate (ui/shared/leaderboard.js).
const ladderHow = () => 'adjusted';
// One picker option per distinct model path the profiles use, ranked like the model picker ranks.
export function rankModels(paths, catalog) {
    const options = [...new Set(paths.filter(Boolean))].map((p) => ({ value: p, text: p }));
    if (!catalog || catalog.error) return { ...pickerRows(options, [], []), how: ladderHow(), error: catalog && catalog.error };
    // The Models page's own fit object: the catalog as that page shows it (tensor-split rows and f32ssm copies folded, by
    // its switches) on its chart chips (leaderboard.js overviewView, 2026-10-14). The raw catalog was another fit: a
    // folded model's number differed from the page's (IQ2_XS-mtp 37 here, 59 there) and its copies were rows of their own.
    const v = overviewView(), shown = overviewCatalog(catalog, v);
    const fit = fitFor(shown.models, v.keepQ, v.keepT);
    return { ...pickerRows(options, ladderPoints(fit, fit.qAll, { how: ladderHow(), cost: 'time' }), shown.models, { rowKeyOf: (k) => overviewRowKey(shown, k) }), how: ladderHow() };
}

/** rankModels' rows -> the picker's ranking models: Map(catalog key -> {display, rank, order, row}). A rank is a ladder
 *  place (rows on one point share it); `order` sorts those places, a shared one by the higher rate first. */
export function rankingModels(ranked) {
    const models = new Map();
    const rated = (ranked && ranked.rated) || [], unrated = (ranked && ranked.unrated) || [];
    const rankOf = new Map();
    for (const r of rated) {
        if (!rankOf.has(r.point.key)) rankOf.set(r.point.key, rankOf.size + 1);
        if (!models.has(r.key)) models.set(r.key, { display: r.model ? r.model.display : null, rank: rankOf.get(r.point.key), row: r });
    }
    [...models.values()].sort((a, b) => a.rank - b.rank || ((b.row.point.rate ?? -1) - (a.row.point.rate ?? -1))).forEach((m, i) => { m.order = i; });
    for (const r of unrated) if (!models.has(r.key)) models.set(r.key, { display: r.model ? r.model.display : null, rank: null, row: r });
    return models;
}

const tps = (v) => (v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1));
const fmtRel = (v) => `${v < 1 ? v.toFixed(2) : v.toFixed(1)}×`;
/** A model group's header line in the picker: strength, interval, time and speed; a "thin" badge. */
export function head(g) {
    const r = g.info && g.info.row, p = r && r.point;
    const bits = [];
    if (p) {
        const sc = (v) => (v == null ? '—' : String(Math.round(v * 100)));
        bits.push(`<span class="font-mono text-gray-100" title="strength /100: difficulty-weighted points over the whole corpus, the expected score at the ability its results give it">${sc(p.y)}<span class="text-gray-500">/100</span></span>`);
        bits.push(`<span class="${r.thin ? 'text-amber-300' : ''}">95% ${sc(p.lo)}–${sc(p.hi)}${p.coverage != null ? ` · ${Math.round(p.coverage * 100)}% tested` : ''} · ${p.n} tasks</span>`);
        if (p.relTime != null) bits.push(`<span title="relative solve time (the Models page's time index): 2× = twice as long as a typical config on the same task">${fmtRel(p.relTime)} time</span>`);
    } else if (g.key) bits.push('<span class="text-gray-600">not benchmarked</span>');
    const s = r && r.model ? speedAt32k(r.model) : null;
    if (s) bits.push(`<span class="text-gray-500" title="median t/s at ~32k context depth, fastest launch config for each (at least 3 samples)">pp ${s.prefill ? tps(s.prefill.tps) : '—'} · tg ${s.gen ? tps(s.gen.tps) : '—'} t/s @32k</span>`);
    const badge = r && r.thin ? `<span class="px-1 rounded text-[9px] shrink-0 " style="background:rgba(120,53,15,0.6);color:#fde68a" title="thin record: under ${THIN_TASKS} tasks or an interval wider than ${Math.round(THIN_WIDTH * 100)} points, so its place could move a lot with more runs">thin</span>` : '';
    return { badge, bits };
}

export const provider = {
    subtitle: 'best quality first',
    note: "Models ordered as the Models page's Quality ladder is set (by strength /100), unbenchmarked models after; inside a model, most recently used first.",
    keyOf: (modelPath) => ggufModelKey(modelPath),   // the catalog's key: the same weights through two paths are one model
    load: () => loadCatalog().then((catalog) => (paths) => {
        const ranked = rankModels(paths, catalog);
        return { models: rankingModels(ranked), error: ranked.error || null };
    }),
    head,
};
if (globalThis.LMDash && typeof globalThis.LMDash.provide === 'function') globalThis.LMDash.provide('profilepicker.rank', provider);
