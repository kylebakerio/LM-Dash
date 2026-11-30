// What the grid's page (ui/official/grid.js mountGrid) is fed from (2026-11-30; Kyle 11-30: "this might be the best way to look at the leaderboard
// and solve map in a 'detailed' view"): two sources of the one view.
//   officialSource()   the official grid, a PRESET of the view: GET /api/rows-grid?preset=official, the very answer of
//                      /api/official-grid (an older server has no preset: its own address), with its comparison rows
//   rowsSource(ids)    the rows picked: GET /api/rows-grid?rows=<id>...&keep=... (lib/rowsgrid.js), in the viewer's own facets and row switches
import { overviewView } from '../shared/leaderboard.js';

export const ROWS_MAX = 12;   // lib/rowsgrid.js ROWS_MAX
const enc = encodeURIComponent;

/** The official grid's loaders. fetcher(url, opts): fetch. */
export function officialSource({ fetcher = (...a) => fetch(...a) } = {}) {
    const grid = async (u) => {
        const r = await fetcher(u, { cache: 'no-store' });
        if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
        const j = await r.json();
        if (!j || !j.rows) throw new Error((j && j.error) || 'no grid (logs/official-grid.json missing?)');
        return j;
    };
    return {
        // an older server knows no preset (404, or a 400 that asks for rows): the grid's own address says the same
        load: () => grid('/api/rows-grid?preset=official').catch((e) => (e.status === 404 || e.status === 400 ? grid('/api/official-grid') : Promise.reject(e))),
        // the comparison rows (cloud models; asked only while the grid's toggle is on)
        compare: async () => {
            const r = await fetcher('/api/official-grid/compare', { cache: 'no-store' });
            if (!r.ok) throw new Error(r.status === 404 ? 'the dashboard needs a restart for this' : `HTTP ${r.status}`);
            return r.json();
        },
    };
}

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
/** Where a box, a row's details and a running box lead in the lab: mountGrid's links. */
export const labLinks = {
    runHref: (a) => `#lab/live/${enc(a.dir)}/${enc(a.file || '')}`,
    modelHref: (key) => `#results/${enc(key)}`,
    liveHref: (r, pid, run) => (run && run.dir ? `#lab/live/${enc(run.dir)}` : null),
};
