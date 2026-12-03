// The bench plugin's route words (2026-11-26, moved from ui/shared/route.js): an `early` script, so they are known
// before script.js reads the URL (ui/shared/route.js addTab; docs/plugins.md "The page"). A classic script: Node's
// require() loads it after route.js in the tests.
//
//   #lab[/<view>[/...]]  #speed[/<view>]                   Lab and Speed (2026-11-29, the redesign: below); #bench/... and
//                                                        #livechat are their old links and still open
//   #results  #results/<key>[/<tab>]  #results/task/<id>  Results overview, a model's page (speed is the default tab), a task's page
//   #results/leaderboard                                 the Leaderboard (2026-11-22 as the "curated board"; renamed 11-23):
//                                                        one row per model, one config each; #results/curated still opens it
//   #results/solve-map                                   the Results overview (the Solve map), spelled out: the public site's
//                                                        Results opens on the Leaderboard (11-23), so the overview needs a name
//   #results/grid/<id>[/<id>...]                         the rows picked in compare mode (one or more Solve map rows), as the official grid
//                                                        shows its (2026-11-30, Kyle: "a button from comparison mode offers to open the
//                                                        selected rows in this view"); ids as in a comparison, a link is shareable.
//                                                        A last segment "~of=60" says there were 60 rows and these are the first
//                                                        of them (gridRoute); #results/grid/official is the official preset,
//                                                        whose own address is #results/official-grid
//   #results/compare/<a>/<b>[/<c>...]                    two Solve map rows head to head (2026-10-11), or more side by side
//                                                        (2026-10-20); each id is a model's key (its pooled row) or a config
//                                                        group's key (one config's row), its own "/" encoded
//   #models...                                           the same pages: the tab was "Models" until 2026-10-22 (Kyle: "the
//                                                        'models' page should be 'results'"). Old links still open, and the
//                                                        address bar is rewritten to the #results spelling (sync).
//                                                        Inside the app the tab is still `models` (route.tab, the #tab-models
//                                                        and #models-view elements): only what a reader sees was renamed.
//   #results/by-config  #results/public-suites  #results/official-grid
//                                                        Results' own pages (2026-11-29); #official (its own tab 11-28) opens the grid.
//                                                        #results/experiments (11-29 to 12-03) opens #lab/experiments
(function (root) {
    'use strict';
    const Route = root.Route;
    if (!Route || typeof Route.addTab !== 'function') return;   // a page without the core's router (the public site)

    const enc = encodeURIComponent;
    const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };   // a hand-typed "%" must not throw
    const MODEL_VIEWS = ['speed', 'quality', 'history', 'tunings', 'sources'];
    const RESULTS = '#results';             // the Results tab's spelling in the URL (`models` inside the app)

    // ---- THE REDESIGN (2026-11-29, Kyle: "overall I like the redesign. let's implement it"; the mockup's board 0): the Bench
    // tab's four speed / quality buttons became two tabs, one per job, and nothing is deeper than two levels.
    //   #lab/experiments[/<id>]       the experiments' summary cards, or one experiment (its log and grid), 2026-12-03
    //   #lab/<view>                   Lab: live | queue | runs | experiments | new (New run: codebench's kick-off and the public
    //                                 suites) | autoqueue (Auto-queue rules); Lab opens on Live. Experiments moved here from Results
    //                                 2026-12-03 (Kyle: "i thought the experiments tab was in the lab...?")
    //   #lab/runs/<battery>           one run's task rows (a battery: "runs", so public suites fit the same list)
    //   #lab/live/<battery>[/<task>]  Live following that battery / showing a finished task
    //   #speed/<view>                 Speed: card-test (llama-bench) | sweep (the launch sweep) | measured (measured in use)
    // Every old link still opens (the router rewrites the address to the new spelling):
    //   #bench/llama-bench -> #speed/card-test   #bench/sweep -> #speed/sweep   #bench/suites -> #lab/new
    //   #bench/codebench/<view>[/...] -> #lab/<view>[/...] (kickoff -> new), except board -> #results/by-config and
    //   experiments -> #lab/experiments (and #results/experiments too, since 12-03); #bench, #bench/codebench -> #lab; #livechat ->
    //   #lab/live with the chat on
    // New run and Auto-queue rules are PANELS (2026-12-02, the mockup's board 2: its two buttons open beside the queue): their
    // addresses stay, and the Lab keeps the view it was showing behind them (labBehind). #lab never opens on a panel.
    const LAB_VIEWS = ['live', 'queue', 'runs', 'experiments', 'new', 'autoqueue'];
    const LAB_BASE = ['live', 'queue', 'runs', 'experiments'];
    const LAB_PANELS = ['new', 'autoqueue'];
    const SPEED_VIEWS = ['card-test', 'sweep', 'measured'];
    const lastLab = () => { try { return root.localStorage.getItem('lab_view'); } catch { return null; } };
    const lastSpeed = () => { try { return root.localStorage.getItem('speed_view'); } catch { return null; } };
    /** codebench's old view words -> a route (dir and task carried) */
    function fromCodebench(view, dir, task) {
        if (view === 'board') return { tab: 'models', page: 'by-config' };
        if (view === 'experiments') return { tab: 'lab', view: 'experiments' };   // the cards (#lab/experiments/<id> is the Lab's own parse)
        const v = view === 'kickoff' ? 'new' : (LAB_VIEWS.includes(view) ? view : null);
        const r = { tab: 'lab', view: v };
        if ((v === 'runs' || v === 'live') && dir) r.dir = dir;
        if (v === 'live' && dir && task) r.task = task;
        return r;
    }
    Route.addTab('lab', {
        words: ['bench', 'livechat'],
        parse(seg) {
            if (seg[0] === 'livechat') return { tab: 'lab', view: 'live', chat: true };
            if (seg[0] === 'bench') {
                const w = seg[1];
                if (w === 'llama-bench' || w === 'hw') return { tab: 'speed', view: 'card-test' };
                if (w === 'sweep' || w === 'server') return { tab: 'speed', view: 'sweep' };
                if (w === 'suites') return { tab: 'lab', view: 'new' };
                if (w === 'codebench') return fromCodebench(seg[2], seg[3] ? dec(seg[3]) : null, seg[4] ? dec(seg.slice(4).join('/')) : null);
                return { tab: 'lab', view: null };
            }
            // #lab/experiments/<id>: one experiment (2026-12-03, Kyle: "summary cards ... clicking in opens the grid"); #lab/experiments: the cards
            if (seg[1] === 'experiments') return seg[2] ? { tab: 'lab', view: 'experiments', exp: dec(seg[2]) } : { tab: 'lab', view: 'experiments' };
            return fromCodebench(seg[1], seg[2] ? dec(seg[2]) : null, seg[3] ? dec(seg.slice(3).join('/')) : null);
        },
        format(r) {
            if (!LAB_VIEWS.includes(r.view)) return '#lab';
            let h = '#lab/' + r.view;
            if ((r.view === 'runs' || r.view === 'live') && r.dir) h += '/' + enc(r.dir) + (r.view === 'live' && r.task ? '/' + enc(r.task) : '');
            if (r.view === 'experiments' && r.exp) h += '/' + enc(r.exp);
            return h;
        },
        // #lab -> the view last used (Live the first time); a panel is never one (a key stored before 12-02 may say so)
        resolve(r, defaults) {
            if (r.view) return r;
            const d = (defaults && defaults.labView) || lastLab();
            return { ...r, view: LAB_BASE.includes(d) ? d : 'live' };
        },
    });
    Route.addTab('speed', {
        parse(seg) { return { tab: 'speed', view: SPEED_VIEWS.includes(seg[1]) ? seg[1] : null }; },
        format(r) { return SPEED_VIEWS.includes(r.view) ? '#speed/' + r.view : '#speed'; },
        resolve(r, defaults) {
            if (r.view) return r;
            const d = (defaults && defaults.speedView) || lastSpeed();
            return { ...r, view: SPEED_VIEWS.includes(d) ? d : 'card-test' };
        },
    });
    Route.LAB_VIEWS = LAB_VIEWS;
    Route.LAB_BASE = LAB_BASE;
    Route.LAB_PANELS = LAB_PANELS;
    Route.SPEED_VIEWS = SPEED_VIEWS;
    // The Lab view a panel opens over: the one this page last showed (the Lab's route handler records it), else the one
    // last used, else Live. One answer for every module that draws behind a panel (the Lab's views, the queue grid).
    let labBehind = null;
    Route.setLabBehind = (r) => { if (r && r.tab === 'lab' && LAB_BASE.includes(r.view)) labBehind = { ...r }; };
    Route.labBehind = () => (labBehind ? { ...labBehind } : { tab: 'lab', view: LAB_BASE.includes(lastLab()) ? lastLab() : 'live' });
    /** the route a Lab module draws for: the view behind when `r` is a panel, else `r` itself */
    Route.labUnder = (r) => (r && r.tab === 'lab' && LAB_PANELS.includes(r.view) ? Route.labBehind() : r);

    // The Results tab
    // Results' own pages beside the Solve map and the Leaderboard (the redesign): Public suites (experimental), the Leaderboard
    // "by config" (codebench's config board) and the official grid (the Official tab, 2026-11-28, folded in). Experiments was one
    // until 2026-12-03: it is a Lab view now, and its old address opens there (the address bar rewritten to #lab/experiments)
    const RESULT_PAGES = ['by-config', 'public-suites', 'official-grid'];
    Route.addTab('models', {
        words: ['results', 'official'],     // and the tab's id, the old spelling; #official was its own tab for a day
        parse(seg) {
            if (seg[0] === 'official') return { tab: 'models', page: 'official-grid' };
            // #results/grid/<id>[/<id>...][/~of=<n>]: one id or more, one per segment, as a comparison's
            if (seg[1] === 'grid') {
                const ids = seg.slice(2).filter((x) => x !== '').map(dec);
                if (ids.length === 1 && ids[0] === 'official') return { tab: 'models', page: 'official-grid' };   // the official preset's other spelling
                const of = /^~of=(\d{1,5})$/.exec(ids[ids.length - 1] || '');
                if (of) ids.pop();
                return ids.length ? { tab: 'models', page: 'grid', rows: ids, ...(of ? { of: Number(of[1]) } : {}) } : { tab: 'models', page: 'grid' };
            }
            if (seg[1] === 'experiments') return { tab: 'lab', view: 'experiments' };   // moved to the Lab (12-03); any deeper old link: the cards
            if (RESULT_PAGES.includes(seg[1]) && seg.slice(2).every((x) => x === '')) return { tab: 'models', page: seg[1] };
            // #results/task/<id> is a task page; any other #results/<key> is a model (a key's own "/" is encoded,
            // and an old link with it unencoded still reads as one key). #models/... reads the same.
            if (seg[1] === 'task' && seg[2]) return { tab: 'models', task: dec(seg.slice(2).join('/')) };
            // #results/curated: the curated board (2026-11-22, Kyle: one row per model + quant, preliminary composites until
            // official runs supersede them; ui/shared/curated.js). No model key is "curated" (keys are local:... / cloud:...).
            if ((seg[1] === 'curated' || seg[1] === 'leaderboard') && seg.slice(2).every((x) => x === '')) return { tab: 'models', curated: true };
            // #results/solve-map: the overview by name (2026-11-23: the public Results opens on the Leaderboard)
            if (seg[1] === 'solve-map' && seg.slice(2).every((x) => x === '')) return { tab: 'models' };
            // #results/compare/<a>/<b>[/<c>...]: two ids or more, one per segment (each one's own "/" is encoded, as format()
            // writes it); anything less is a model key. Since 2026-10-20 (any number of rows) a further segment is a further
            // row: a hand-typed second id with its "/" unencoded no longer reads as one id. Empty segments are skipped.
            if (seg[1] === 'compare' && seg[2] && seg[3]) {
                const ids = seg.slice(2).filter((x) => x !== '').map(dec);
                if (ids.length >= 2) return { tab: 'models', compare: ids };
            }
            const rest = seg.slice(1);
            const view = rest.length > 1 && MODEL_VIEWS.includes(rest[rest.length - 1]) ? rest.pop() : 'speed';
            const model = dec(rest.join('/'));
            return model ? { tab: 'models', model, view } : { tab: 'models' };
        },
        format(r) {
            if (r.page === 'grid') { const ids = Array.isArray(r.rows) ? r.rows.filter(Boolean) : []; return RESULTS + '/grid' + ids.map((x) => '/' + enc(x)).join('') + (ids.length && r.of ? '/~of=' + r.of : ''); }
            if (RESULT_PAGES.includes(r.page)) return RESULTS + '/' + r.page;
            if (r.curated) return RESULTS + '/leaderboard';   // renamed 11-23 (Kyle: "don't call them curated leaderboards"); old links still parse
            if (r.task) return RESULTS + '/task/' + enc(r.task);
            if (Array.isArray(r.compare) && r.compare.filter(Boolean).length >= 2) return RESULTS + '/compare/' + r.compare.filter(Boolean).map(enc).join('/');
            if (!r.model) return RESULTS;
            return RESULTS + '/' + enc(r.model) + (r.view !== 'speed' && MODEL_VIEWS.includes(r.view) ? '/' + r.view : '');
        },
    });
    /** Row ids -> the grid's route: at most GRID_MAX rows (repeats and blanks out), and how many there were (`of`) when that cut any; null: none. */
    const GRID_MAX = 12;   // lib/rowsgrid.js ROWS_MAX
    Route.GRID_MAX = GRID_MAX;
    Route.gridRoute = (list) => {
        const ids = [...new Set((list || []).filter((x) => typeof x === 'string' && x))];
        return ids.length ? { tab: 'models', page: 'grid', rows: ids.slice(0, GRID_MAX), ...(ids.length > GRID_MAX ? { of: ids.length } : {}) } : null;
    };
    Route.MODEL_VIEWS = MODEL_VIEWS;
    Route.RESULT_PAGES = RESULT_PAGES;
})(typeof globalThis !== 'undefined' ? globalThis : this);
