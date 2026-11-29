// Results' sub-nav and its own pages (2026-11-29, the redesign: "Results: Leaderboard · Solve map · Compare · Experiments ·
// Public suites", and the official grid of 11-28). ui/models/view.html holds them: #results-nav, one #results-page-<page> per
// page (#results/<page>, ui/routes.js RESULT_PAGES) and #models-app, where ui/models/index.js draws the Solve map, the
// Leaderboard and the model / task / compare pages. A route with a page shows that page and hides the app; any other
// Results route shows the app. Each page's content is its own module's: the config board and Experiments
// (ui/benchmarks/index.js), the suites' board (ui/leaderboards/index.js), the official grid (ui/official/index.js).
const app = document.getElementById('models-app');
const pages = [...document.querySelectorAll('[data-results-page]')];
const items = [...document.querySelectorAll('[data-results-nav]')];

/** Which nav item a Results route belongs to (a model or task page: none). */
export function navKey(r) {
    if (r.page) return r.page === 'by-config' ? 'leaderboard' : r.page;
    if (r.curated) return 'leaderboard';
    if (r.compare) return 'compare';
    if (!r.model && !r.task) return 'solve-map';
    return null;
}

if (app && window.Nav) {
    window.Nav.on((r) => {
        if (r.tab !== 'models') return;
        for (const p of pages) p.classList.toggle('hidden', p.dataset.resultsPage !== r.page);
        app.classList.toggle('hidden', !!r.page);
        const key = navKey(r);
        for (const a of items) {
            a.classList.toggle('is-on', a.dataset.resultsNav === key);
            if (a.dataset.resultsNav === 'compare') a.classList.toggle('hidden', key !== 'compare');
        }
        // the Leaderboard's rows: one per model (the Leaderboard) or one per config (codebench's config board)
        const sw = document.getElementById('results-lb-switch');
        if (sw) {
            sw.classList.toggle('hidden', key !== 'leaderboard');
            for (const c of sw.querySelectorAll('[data-lb-rows]')) c.classList.toggle('is-on', (c.dataset.lbRows === 'config') === (r.page === 'by-config'));
        }
        // the public suites' board is kept in this browser: repaint it when its page opens
        if (r.page === 'public-suites') window.dispatchEvent(new Event('leaderboards:refresh'));
    });
}
