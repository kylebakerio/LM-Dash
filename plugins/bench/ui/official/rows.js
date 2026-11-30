// The grid of any rows (2026-11-30; Kyle 11-30: "I am thinking this might be the best way to look at the leaderboard and solve map
// in a 'detailed' view? Perhaps a few rows can be selected from the solve map to generate this view with whatever rows are desired,
// like our 'comparison' mode?"): #results/grid/<id>[/<id>...], the Solve map rows ticked in compare mode (its "Open in grid"
// button), or those on screen there or on the Leaderboard ("Detailed"), drawn by the official grid's own page (ui/official/grid.js; GET
// /api/rows-grid, lib/rowsgrid.js). The ids are the compare page's (or `lb:<fit key>` for a Leaderboard row) and resolve, as a
// comparison's do, in the VIEWER's row settings: the facets and the two row switches this browser has (leaderboard.js overviewView)
// go with the question (sources.js). The official grid is this view's preset "official": #results/official-grid (index.js).
import { mountGrid } from './grid.js';
import { ROWS_MAX, rowsUrl, rowsLoader, labLinks } from './sources.js';

export { ROWS_MAX, rowsUrl, rowsLoader };
const enc = encodeURIComponent;

/** The line over the grid: how many rows there were (`of`: more than are shown), the way to the comparison and back. */
export function barHtml(ids, esc, { of = null } = {}) {
    const n = Math.min(ids.length, ROWS_MAX), total = Math.max(of || 0, ids.length);
    const more = total > n ? `<span class="text-amber-300">${of && of >= ids.length ? `${total} rows on screen` : `The link names ${total} rows`}; the first ${n} are shown (in the order they were listed).</span>` : '';
    const lb = ids.some((id) => String(id).startsWith('lb:'));
    return `<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-gray-400">${more}`
        + `<a class="hover:text-gray-100" href="${lb ? '#results/leaderboard' : '#results/solve-map'}">${lb ? 'Leaderboard' : 'Solve map'}</a>`
        + (n >= 2 && !lb ? `<a class="hover:text-gray-100" href="${esc(`#results/compare/${ids.slice(0, ROWS_MAX).map(enc).join('/')}`)}">Compare these rows head to head</a>` : '') + '</div>';
}

const host = () => (typeof document !== 'undefined' ? document.getElementById('rows-grid') : null);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let grid = null, shownKey = null;
function show(ids, of = null) {
    const el = host();
    if (!el) return;
    const key = JSON.stringify([ids, of]);
    if (grid && key === shownKey) { grid.refresh(); return; }
    if (grid) { grid.stop(); grid = null; }
    shownKey = key;
    el.className = '';
    if (!ids.length) {
        el.innerHTML = '<div class="text-sm text-gray-400 py-8 text-center">Pick rows on the <a class="underline" href="#results/solve-map">Solve map</a>: its Compare mode, tick rows, then "Open in grid".</div>';
        return;
    }
    el.innerHTML = `${barHtml(ids, escHtml, { of })}<div data-rows-grid></div>`;
    grid = mountGrid(el.querySelector('[data-rows-grid]'), { ...labLinks, load: rowsLoader(ids), officialSwitch: true, intervalMs: 60000 });
}
let shown = false;
if (typeof window !== 'undefined') window.Nav?.on((r, info) => {
    const on = r.tab === 'models' && r.page === 'grid';
    if (on && (!shown || info.again || JSON.stringify([r.rows || [], r.of || null]) !== shownKey)) show(r.rows || [], r.of || null);
    shown = on;
});
