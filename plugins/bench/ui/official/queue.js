// The queue as a grid, on Lab › Live (2026-11-30, Kyle: "the live lab section, likewise, should have an option to view the queue in this
// format? And gray rectangle fill-in with the number the upcoming runs have in the queue..."). A switch, off on every load: on, the grid
// page (ui/official/grid.js) over GET /api/queue-grid (lib/queuegrid.js), asked every 20 s while it can be seen. Off, nothing is asked.
import { mountGrid } from './grid.js';
import { labLinks } from './sources.js';

/** The loader of the queue's grid. */
export async function loadQueue(fetcher = (...a) => fetch(...a)) {
    const r = await fetcher('/api/queue-grid', { cache: 'no-store' });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.error) || (r.status === 404 ? 'the dashboard needs a restart for this' : `HTTP ${r.status}`));
    if (!j || !Array.isArray(j.rows)) throw new Error((j && j.error) || 'no queue');
    return j;
}
/**
 * The switch and the grid under it in `el` -> { setVisible(on), stop() }. setVisible: whether this page is on (Lab › Live); hidden, the
 * grid is not polled.
 */
export function queueSwitch(el, { load = () => loadQueue() } = {}) {   // the grid hands its loader options; loadQueue's argument is a fetcher
    el.innerHTML = '<div class="flex items-center gap-3"><button type="button" class="og-qswitch btn btn-sm" role="switch" aria-checked="false" title="What is queued on each lane, box by box: the number is its place in that lane\'s queue (1 = next to start)">Queue as a grid</button></div><div data-queue-grid class="hidden mt-2"></div>';
    const btn = el.querySelector('.og-qswitch'), box = el.querySelector('[data-queue-grid]');
    let on = false, visible = true, grid = null;
    const paint = () => {
        btn.setAttribute('aria-checked', String(on)); btn.classList.toggle('btn-primary', on);
        box.classList.toggle('hidden', !on || !visible);
        if (on && visible && !grid) grid = mountGrid(box, { ...labLinks, load, intervalMs: 20000 });
        if (grid && (!on || !visible)) { grid.stop(); grid = null; box.innerHTML = ''; }
    };
    btn.addEventListener('click', () => { on = !on; paint(); });
    return { setVisible(v) { if (visible !== v) { visible = v; paint(); } }, stop() { on = false; paint(); } };
}

let sw = null;
const start = () => {
    const el = typeof document !== 'undefined' && document.getElementById('lab-queue-grid');
    if (el && !sw) sw = queueSwitch(el);
};
if (typeof window !== 'undefined' && window.Nav) window.Nav.on((r) => {
    // a panel (New run, Auto-queue rules) opened over Live keeps the grid up: the view behind it decides
    const u = (window.Route && window.Route.labUnder) ? window.Route.labUnder(r) : r;
    const on = u.tab === 'lab' && u.view === 'live' && !u.task;
    if (on) start();
    if (sw) sw.setVisible(on);
    const el = typeof document !== 'undefined' && document.getElementById('lab-queue-grid');
    if (el) el.classList.toggle('hidden', !on);
});
