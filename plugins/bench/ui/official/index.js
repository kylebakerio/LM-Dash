// The official grid (2026-11-28; Results › Official grid since 2026-11-29): the rows view (ui/official/grid.js) over its preset, the official
// rows (2026-11-30, Kyle: "the best way to look at the leaderboard and solve map in a 'detailed' view"): GET /api/rows-grid?preset=official, fed by
// lib/officialgrid.js. Mounted when the tab first opens, polled every minute while it is open; a click on a box shows its
// attempts and opens one in Lab › Live (#lab/live/<battery>/<result file>); a running box follows its battery in Live.
import { mountGrid } from './grid.js';
import { officialSource, labLinks } from './sources.js';

let grid = null;
const host = () => document.getElementById('official-grid');
// Results › Official grid (2026-11-29, the redesign: the Official tab of 11-28 is a Results page, #results/official-grid;
// #official and #results/grid/official still open it): mounted when the page first opens, refreshed when it is opened again.
function show() {
    const el = host();
    if (!el) return;
    if (!grid) { el.className = ''; grid = mountGrid(el, { ...labLinks, ...officialSource(), intervalMs: 60000 }); }
    else grid.refresh();
}
let shown = false;
window.Nav?.on((r, info) => {
    const on = r.tab === 'models' && r.page === 'official-grid';
    if (on && (!shown || info.again)) show();
    shown = on;
});
