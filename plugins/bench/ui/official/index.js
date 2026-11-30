// The official grid (2026-11-28; Results › Official grid since 2026-11-29): the official grid in the lab (ui/official/grid.js draws it, GET /api/official-grid feeds it:
// lib/officialgrid.js). Mounted when the tab first opens, polled every minute while it is open; a click on a box shows its
// attempts and opens one in Lab › Live (#lab/live/<battery>/<result file>); a running box follows its battery in Live.
import { mountGrid } from './grid.js';

const enc = encodeURIComponent;
let grid = null;
async function load() {
    const r = await fetch('/api/official-grid', { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!j || !j.rows) throw new Error((j && j.error) || 'no grid (logs/official-grid.json missing?)');
    return j;
}
// the comparison rows (cloud models; asked only while the grid's toggle is on)
async function loadCompare() {
    const r = await fetch('/api/official-grid/compare', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'the dashboard needs a restart for this' : `HTTP ${r.status}`);
    return r.json();
}
const host = () => document.getElementById('official-grid');
// Results › Official grid (2026-11-29, the redesign: the Official tab of 11-28 is a Results page, #results/official-grid;
// #official still opens it): mounted when the page first opens, refreshed when it is opened again.
function show() {
    const el = host();
    if (!el) return;
    if (!grid) { el.className = ''; grid = mountGrid(el, { load, compare: loadCompare, intervalMs: 60000, runHref: (a) => `#lab/live/${enc(a.dir)}/${enc(a.file || '')}`,
        modelHref: (key) => `#results/${enc(key)}`, liveHref: (r, pid, run) => (run && run.dir ? `#lab/live/${enc(run.dir)}` : null) }); }
    else grid.refresh();
}
let shown = false;
window.Nav?.on((r, info) => {
    const on = r.tab === 'models' && r.page === 'official-grid';
    if (on && (!shown || info.again)) show();
    shown = on;
});
