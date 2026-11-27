// TEST FIXTURE (2026-11-26): a deep tab's route words for test/route.test.js to drive the router with -- a copy of the
// bench plugin's ui/routes.js as of 2026-11-26, so the router's tests (one history entry per navigation, Back/Forward,
// old spellings, a tab's defaults, last()) run without the plugin. It does not track the plugin: the plugin's own
// grammar is tested in plugins/bench/test/routes.test.js.
// The bench plugin's route words (2026-11-26, moved from ui/shared/route.js): an `early` script, so they are known
// before script.js reads the URL (ui/shared/route.js addTab; docs/plugins.md "The page"). A classic script: Node's
// require() loads it after route.js in the tests.
//
//   #bench                                               Bench, on the sub-tab last used
//   #bench/llama-bench  #bench/sweep  #bench/suites      its speed and public-suite sub-tabs
//   #bench/codebench                                     codebench, on the view last used
//   #bench/codebench/<view>                              runs (the battery list) | board | live | kickoff | queue | autoqueue | experiments
//   #bench/codebench/runs/<battery>                      one battery's task rows
//   #bench/codebench/live/<battery>                      Live following that battery (the lane switcher)
//   #bench/codebench/live/<battery>/<task>               Live showing a finished task
//   #livechat                                            old link (a top-level tab until 2026-09-25): Live with the chat on
//   #results  #results/<key>[/<tab>]  #results/task/<id>  Results overview, a model's page (speed is the default tab), a task's page
//   #results/leaderboard                                 the Leaderboard (2026-11-22 as the "curated board"; renamed 11-23):
//                                                        one row per model, one config each; #results/curated still opens it
//   #results/solve-map                                   the Results overview (the Solve map), spelled out: the public site's
//                                                        Results opens on the Leaderboard (11-23), so the overview needs a name
//   #results/compare/<a>/<b>[/<c>...]                    two Solve map rows head to head (2026-10-11), or more side by side
//                                                        (2026-10-20); each id is a model's key (its pooled row) or a config
//                                                        group's key (one config's row), its own "/" encoded
//   #models...                                           the same pages: the tab was "Models" until 2026-10-22 (Kyle: "the
//                                                        'models' page should be 'results'"). Old links still open, and the
//                                                        address bar is rewritten to the #results spelling (sync).
//                                                        Inside the app the tab is still `models` (route.tab, the #tab-models
//                                                        and #models-view elements): only what a reader sees was renamed.
(function (root) {
    'use strict';
    const Route = root.Route;
    if (!Route || typeof Route.addTab !== 'function') return;   // a page without the core's router (the public site)

    const enc = encodeURIComponent;
    const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };   // a hand-typed "%" must not throw
    const MODEL_VIEWS = ['speed', 'quality', 'history', 'tunings', 'sources'];
    const RESULTS = '#results';             // the Results tab's spelling in the URL (`models` inside the app)

    // The Bench tab. Sub-tab id (bench.js setBenchSubtab, localStorage 'bench_subtab') -> its word in the URL.
    const SUBS = { hw: 'llama-bench', server: 'sweep', suites: 'suites', codebench: 'codebench' };
    const CB_VIEWS = ['runs', 'board', 'live', 'kickoff', 'queue', 'autoqueue', 'experiments'];
    const subId = (word) => Object.keys(SUBS).find((id) => id === word || SUBS[id] === word) || null;
    // the sub-tab and codebench view last used (resolve's defaults when the router passes none: the page's)
    const lastUsed = () => { try { return { sub: root.localStorage.getItem('bench_subtab'), view: root.localStorage.getItem('codebench_view') }; } catch { return {}; } };
    Route.addTab('bench', {
        words: ['livechat'],
        parse(seg) {
            if (seg[0] === 'livechat') return { tab: 'bench', sub: 'codebench', view: 'live', chat: true };
            const r = { tab: 'bench', sub: subId(seg[1]) };
            if (r.sub !== 'codebench') return r;
            r.view = CB_VIEWS.includes(seg[2]) ? seg[2] : null;
            if ((r.view === 'runs' || r.view === 'live') && seg[3]) r.dir = dec(seg[3]);
            if (r.view === 'live' && r.dir && seg[4]) r.task = dec(seg.slice(4).join('/'));
            return r;
        },
        format(r) {
            if (!SUBS[r.sub]) return '#bench';
            let h = '#bench/' + SUBS[r.sub];
            if (r.sub !== 'codebench' || !CB_VIEWS.includes(r.view)) return h;
            h += '/' + r.view;
            if ((r.view === 'runs' || r.view === 'live') && r.dir) h += '/' + enc(r.dir) + (r.view === 'live' && r.task ? '/' + enc(r.task) : '');
            return h;
        },
        // Fill in what a short link leaves out: #bench -> the sub-tab last used, #bench/codebench -> the view last used
        resolve(r, defaults) {
            const d = defaults || lastUsed();
            const out = { ...r };
            if (!out.sub) out.sub = SUBS[d.sub] ? d.sub : 'hw';
            if (out.sub === 'codebench' && !out.view) out.view = CB_VIEWS.includes(d.view) ? d.view : 'runs';   // a stale key must not blank the card
            return out;
        },
    });
    Route.SUBS = SUBS;
    Route.CB_VIEWS = CB_VIEWS;

    // The Results tab
    Route.addTab('models', {
        words: ['results'],                 // and the tab's id, the old spelling
        parse(seg) {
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
            if (r.curated) return RESULTS + '/leaderboard';   // renamed 11-23 (Kyle: "don't call them curated leaderboards"); old links still parse
            if (r.task) return RESULTS + '/task/' + enc(r.task);
            if (Array.isArray(r.compare) && r.compare.filter(Boolean).length >= 2) return RESULTS + '/compare/' + r.compare.filter(Boolean).map(enc).join('/');
            if (!r.model) return RESULTS;
            return RESULTS + '/' + enc(r.model) + (r.view !== 'speed' && MODEL_VIEWS.includes(r.view) ? '/' + r.view : '');
        },
    });
    Route.MODEL_VIEWS = MODEL_VIEWS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
