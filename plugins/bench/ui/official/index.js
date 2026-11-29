// The Official tab (2026-11-28): the official grid in the lab (ui/official/grid.js draws it, GET /api/official-grid feeds it:
// lib/officialgrid.js). Mounted when the tab first opens, polled every minute while it is open; a click on a box shows its
// attempts and opens one in Live (#bench/codebench/live/<battery>/<result file>); a running box follows its battery in Live.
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
const host = () => document.getElementById('official-grid');
if (window.LLDash && typeof window.LLDash.onTab === 'function') {
    window.LLDash.onTab('official', {
        show() {
            const el = host();
            if (!el) return;
            if (!grid) { el.className = ''; grid = mountGrid(el, { load, intervalMs: 60000, runHref: (a) => `#bench/codebench/live/${enc(a.dir)}/${enc(a.file || '')}`,
                modelHref: (key) => `#results/${enc(key)}`, liveHref: (r, pid, run) => (run && run.dir ? `#bench/codebench/live/${enc(run.dir)}` : null) }); }
            else grid.refresh();
        },
        hide() { /* the poll skips hidden pages; the tab's view is simply hidden */ },
    });
}
