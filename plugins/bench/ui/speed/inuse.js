// Speed › Measured in use (2026-11-29, the redesign: "Measured in use: speed from every logged request, by context depth").
// What a model actually ran at, from the requests the dashboard logged, at about 8k and about 64k of context -- the
// catalog's per-serving-config depth bands (lib/models.js: at8k = requests with 4k-12k in context, at64k = 32k-96k).
// Speed is never pooled: every number is ONE serving config's own requests (engine install, config file, cards,
// context). A model's row shows one of its configs -- the fastest at 64k among those with enough requests there, else
// at 8k -- and its other configs open under it. "Gen kept at 64k" = generation at 64k / generation at 8k, same config.
//
// inUseRows(catalog, { minN }) -> [{ key, model, modelKey, best: cfg, others: [cfg], thin }]   pure: plugins/bench/test/speedinuse.test.js
//   cfg: { id, config, serving, cards, spec, p8, g8, n8, p64, g64, n64, kept, requests }
// inUseHtml(rows, { sort, esc, open }) -> html          [data-inuse-sort] headers, [data-inuse-more=<key>] a row's other configs
export const MIN_N = 10;   // requests in a band before its number leads a row (fewer: shown, marked thin)

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

function cfgOf(c) {
    const a8 = c.at8k || null, a64 = c.at64k || null;
    const g8 = a8 ? num(a8.genTps) : null, g64 = a64 ? num(a64.genTps) : null;
    return {
        id: c.id || c.configKey, config: c.configKey || c.id || '?', serving: c.serving || null, cards: c.cards ?? null, spec: c.specType || null,
        p8: a8 ? num(a8.prefillTps) : null, g8, n8: a8 ? num(a8.n) || 0 : 0,
        p64: a64 ? num(a64.prefillTps) : null, g64, n64: a64 ? num(a64.n) || 0 : 0,
        kept: g8 && g64 ? g64 / g8 : null, requests: num(c.requests) || 0,
    };
}

/** The config a model's row shows: fastest gen at 64k with enough requests there, else at 8k, else the most requests. */
export function pickConfig(cfgs, minN = MIN_N) {
    const by = (list, k) => list.slice().sort((a, b) => b[k] - a[k] || b.requests - a.requests)[0] || null;
    return by(cfgs.filter((c) => c.g64 != null && c.n64 >= minN), 'g64')
        || by(cfgs.filter((c) => c.g8 != null && c.n8 >= minN), 'g8')
        || cfgs.slice().sort((a, b) => (b.n64 + b.n8) - (a.n64 + a.n8) || b.requests - a.requests)[0] || null;
}

export function inUseRows(catalog, { minN = MIN_N } = {}) {
    const out = [];
    for (const m of (catalog && catalog.models) || []) {
        const cfgs = (Array.isArray(m.speedConfigs) ? m.speedConfigs : []).map(cfgOf).filter((c) => c.g8 != null || c.g64 != null);
        if (!cfgs.length) continue;
        const best = pickConfig(cfgs, minN);
        out.push({ key: m.key, model: m.display || m.weightsDisplay || m.key, modelKey: m.key, best, others: cfgs.filter((c) => c !== best),
            thin: !((best.g64 != null && best.n64 >= minN) || (best.g8 != null && best.n8 >= minN)) });
    }
    return out;
}

export const SORTS = {
    g64: (r) => r.best.g64, p64: (r) => r.best.p64, g8: (r) => r.best.g8, p8: (r) => r.best.p8, kept: (r) => r.best.kept,
    model: null,   // by name
};
export function sortRows(rows, sort = 'g64') {
    const list = rows.slice();
    if (sort === 'model' || !SORTS[sort]) return list.sort((a, b) => a.model.localeCompare(b.model));
    const f = SORTS[sort];
    // missing numbers last, whichever column
    return list.sort((a, b) => ((f(b) ?? -1) - (f(a) ?? -1)) || a.model.localeCompare(b.model));
}

const P = (v) => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));
const G = (v) => (v == null ? '—' : v.toFixed(1));

function cells(c, esc, minN) {
    const thin8 = c.g8 != null && c.n8 < minN, thin64 = c.g64 != null && c.n64 < minN;
    const t = (thin, n) => (thin ? ` class="n iu-thin" title="only ${n} request${n === 1 ? '' : 's'} in this band"` : ` class="n" title="${n} requests"`);
    const kept = c.kept == null ? '<span class="text-gray-600">—</span>'
        : `<span class="iu-kept"><span class="iu-kept-bar"><i style="width:${Math.max(2, Math.min(100, Math.round(c.kept * 100)))}%"></i></span><span class="font-mono">${Math.round(c.kept * 100)}%</span></span>`;
    return `<td${t(thin8, c.n8)}>${P(c.p8)}</td><td${t(thin8, c.n8)}>${G(c.g8)}</td>`
        + `<td${t(thin64, c.n64)}>${P(c.p64)}</td><td${t(thin64, c.n64)}>${G(c.g64)}</td>`
        + `<td>${kept}</td><td class="n text-gray-500">${(c.n8 || 0).toLocaleString('en-US')} / ${(c.n64 || 0).toLocaleString('en-US')}</td>`;
}

export function inUseHtml(rows, { sort = 'g64', esc = (s) => String(s), minN = MIN_N, open = new Set() } = {}) {
    if (!rows.length) return '<div class="text-xs text-gray-500">No logged requests yet: speed shows here once a model has served some at about 8k or 64k of context.</div>';
    const th = (k, w, title) => `<th scope="col" class="${k === 'model' ? '' : 'n'}"><button type="button" class="iu-sort${sort === k ? ' is-on' : ''}" data-inuse-sort="${k}" title="${esc(title)}" aria-pressed="${sort === k}">${w}${sort === k ? ' ↓' : ''}</button></th>`;
    const body = sortRows(rows, sort).map((r) => {
        const c = r.best, isOpen = open.has(r.key);
        const more = r.others.length ? `<button type="button" class="iu-more" data-inuse-more="${esc(r.key)}" aria-expanded="${isOpen}">${r.others.length} other config${r.others.length === 1 ? '' : 's'} ${isOpen ? '▴' : '▾'}</button>` : '';
        const others = isOpen ? sortRows(r.others.map((o) => ({ model: o.config, best: o })), sort)
            .map((o) => `<tr class="iu-other"><td class="iu-cfg iu-indent" title="${esc(o.best.config)}">${esc(o.best.config)}</td>${cells(o.best, esc, minN)}</tr>`).join('') : '';
        return `<tr data-inuse-row="${esc(r.key)}">
            <td class="iu-model"><div class="text-gray-100 font-medium">${esc(r.model)}${r.thin ? ` <span class="iu-thin-chip" title="fewer than ${minN} requests in either band">few requests</span>` : ''}</div><div class="iu-cfg" title="${esc(c.config)}">${esc(c.config)}</div>${more}</td>
            ${cells(c, esc, minN)}</tr>${others}`;
    }).join('');
    return `<div class="overflow-x-auto"><table class="iu-table">
        <thead><tr>${th('model', 'Model · config', 'by name')}${th('p8', 'Prefill 8k', 'prompt tokens/s with about 8k of context (4k-12k)')}${th('g8', 'Gen 8k', 'generated tokens/s with about 8k of context')}${th('p64', 'Prefill 64k', 'prompt tokens/s with about 64k of context (32k-96k)')}${th('g64', 'Gen 64k', 'generated tokens/s with about 64k of context')}${th('kept', 'Gen kept at 64k', 'generation at 64k as a share of generation at 8k, same config')}<th scope="col" class="n" title="logged requests in the 8k band / the 64k band">Requests</th></tr></thead>
        <tbody>${body}</tbody></table></div>`;
}

export const INUSE_CSS = `
#bench-card-inuse .iu-table{width:100%;border-collapse:collapse;font-size:12px}
#bench-card-inuse .iu-table th{font-weight:600;color:rgb(var(--c-gray-400));text-align:left;padding:.4rem .5rem;border-bottom:1px solid rgb(var(--c-gray-800));white-space:nowrap}
#bench-card-inuse .iu-table td{padding:.45rem .5rem;border-bottom:1px solid rgb(var(--c-gray-800) / .6);vertical-align:top;color:rgb(var(--c-gray-200))}
#bench-card-inuse .n{text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}
#bench-card-inuse th.n{text-align:right}
#bench-card-inuse .iu-sort{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
#bench-card-inuse .iu-sort.is-on{color:rgb(var(--c-gray-100))}
#bench-card-inuse .iu-model{min-width:16rem;max-width:30rem}
#bench-card-inuse .iu-cfg{font-size:10.5px;color:rgb(var(--c-gray-500));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:28rem}
#bench-card-inuse .iu-thin{color:rgb(var(--c-gray-500));font-style:italic}
#bench-card-inuse .iu-thin-chip{font-size:9.5px;font-weight:600;padding:0 .3rem;border-radius:4px;background:rgb(var(--c-amber-500) / .15);color:rgb(var(--c-amber-300))}
#bench-card-inuse .iu-kept{display:inline-flex;align-items:center;gap:.4rem}
#bench-card-inuse .iu-kept-bar{display:inline-block;width:4.5rem;height:5px;border-radius:999px;background:rgb(var(--c-gray-800));overflow:hidden}
#bench-card-inuse .iu-kept-bar>i{display:block;height:100%;background:rgb(var(--c-indigo-400))}
#bench-card-inuse .iu-more{font:inherit;font-size:10.5px;color:rgb(var(--c-gray-400));background:none;border:0;padding:0;cursor:pointer;margin-top:.15rem}
#bench-card-inuse .iu-more:hover{color:rgb(var(--c-gray-200))}
#bench-card-inuse tr.iu-other td{font-size:11px;padding-top:.2rem;padding-bottom:.2rem;background:rgb(var(--c-gray-900) / .5)}
#bench-card-inuse .iu-indent{padding-left:1.25rem}
`;
