// The grid of any rows (2026-11-30; Kyle 11-30: "I am thinking this might be the best way to look at the leaderboard and solve map
// in a 'detailed' view? Perhaps a few rows can be selected from the solve map to generate this view with whatever rows are desired,
// like our 'comparison' mode?"): #results/grid/<id>[/<id>...], the Solve map rows ticked in compare mode (its "Open in grid"
// button) drawn by the official grid's own page (ui/official/grid.js; GET /api/rows-grid, lib/rowsgrid.js). The ids are the compare
// page's and resolve, as a comparison's do, in the VIEWER's row settings: the facets and the two row switches this browser has
// (leaderboard.js overviewView) go with the question.
import { mountGrid } from './grid.js';
import { overviewView } from '../shared/leaderboard.js';

export const ROWS_MAX = 12;   // lib/rowsgrid.js ROWS_MAX
const enc = encodeURIComponent;

/** The question for these ids in this browser's settings -> "/api/rows-grid?...". */
export function rowsUrl(ids, { officialOnly = false, view = overviewView() } = {}) {
    const q = ids.slice(0, ROWS_MAX).map((id) => `rows=${enc(id)}`);
    q.push(`keep=${enc(view.keepQ.join(','))}`);
    if (view.tensorRows === 'separate') q.push('tensor=separate');
    if (view.fileRows && view.fileRows.quality === 'separate') q.push('file=separate');
    if (officialOnly) q.push('scope=official');
    return `/api/rows-grid?${q.join('&')}`;
}
/** A loader for mountGrid: an unchanged grid (the server's 304, its ETag) is not read again. */
export function rowsLoader(ids, { fetcher = (...a) => fetch(...a) } = {}) {
    let last = { url: null, etag: null, data: null };
    return async ({ officialOnly = false } = {}) => {
        const url = rowsUrl(ids, { officialOnly });
        const r = await fetcher(url, { cache: 'no-store', headers: last.url === url && last.etag ? { 'If-None-Match': last.etag } : {} });
        if (r.status === 304 && last.url === url && last.data) return last.data;
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error((j && j.error) || (r.status === 404 ? 'the dashboard needs a restart for this' : `HTTP ${r.status}`));
        if (!j || !Array.isArray(j.rows)) throw new Error((j && j.error) || 'no rows');
        last = { url, etag: r.headers && r.headers.get ? r.headers.get('ETag') : null, data: j };
        return j;
    };
}
/** The line over the grid: how many rows, what is not shown, the way to the comparison and back. */
export function barHtml(ids, esc) {
    const n = Math.min(ids.length, ROWS_MAX);
    const more = ids.length > ROWS_MAX ? `<span class="text-amber-300">The link names ${ids.length} rows; the first ${ROWS_MAX} are shown.</span>` : '';
    return `<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-gray-400">${more}`
        + `<a class="hover:text-gray-100" href="#results/solve-map">Solve map</a>`
        + (n >= 2 ? `<a class="hover:text-gray-100" href="${esc(`#results/compare/${ids.slice(0, ROWS_MAX).map(enc).join('/')}`)}">Compare these rows head to head</a>` : '') + '</div>';
}

const host = () => (typeof document !== 'undefined' ? document.getElementById('rows-grid') : null);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let grid = null, shownKey = null;
function show(ids) {
    const el = host();
    if (!el) return;
    const key = JSON.stringify(ids);
    if (grid && key === shownKey) { grid.refresh(); return; }
    if (grid) { grid.stop(); grid = null; }
    shownKey = key;
    el.className = '';
    if (!ids.length) {
        el.innerHTML = '<div class="text-sm text-gray-400 py-8 text-center">Pick rows on the <a class="underline" href="#results/solve-map">Solve map</a>: its Compare mode, tick rows, then "Open in grid".</div>';
        return;
    }
    el.innerHTML = `${barHtml(ids, escHtml)}<div data-rows-grid></div>`;
    grid = mountGrid(el.querySelector('[data-rows-grid]'), { load: rowsLoader(ids), officialSwitch: true, intervalMs: 60000,
        runHref: (a) => `#lab/live/${enc(a.dir)}/${enc(a.file || '')}`, modelHref: (k) => `#results/${enc(k)}` });
}
let shown = false;
if (typeof window !== 'undefined') window.Nav?.on((r, info) => {
    const on = r.tab === 'models' && r.page === 'grid';
    if (on && (!shown || info.again || JSON.stringify(r.rows || []) !== shownKey)) show(r.rows || []);
    shown = on;
});
