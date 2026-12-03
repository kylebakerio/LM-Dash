'use strict';
// This plugin's route words (ui/routes.js: the Lab and Speed tabs -- the Bench tab's halves since the redesign of
// 2026-11-29 -- and the Results tab's pages) over
// the core's router (ui/shared/route.js addTab). The router's own tests -- one history entry per navigation,
// Back/Forward, a tab's last page -- are the core's (test/route.test.js, on a copy of these words); these five are
// theirs, run on the real file (split 2026-11-26).
const test = require('node:test');
const assert = require('node:assert/strict');
const { need } = require('./dash');   // the LL-Dash checkout under test
const R = need('ui/shared/route.js');
require('../ui/routes.js');

test('every route survives format -> parse -> format, including names that need encoding', () => {
    const routes = [
        { tab: 'interactive' }, { tab: 'monitor' }, { tab: 'history' }, { tab: 'models' },
        ...R.LAB_VIEWS.map((view) => ({ tab: 'lab', view })),
        ...R.SPEED_VIEWS.map((view) => ({ tab: 'speed', view })),
        ...R.RESULT_PAGES.map((page) => ({ tab: 'models', page })),
        { tab: 'lab', view: 'runs', dir: 'qwen3.8-27b-udq4kxl-80k' },
        { tab: 'lab', view: 'live', dir: 'a battery/with 100% odd#name' },
        { tab: 'lab', view: 'live', dir: 'bat-1', task: 'demo-widget-off-by-one__r2' },
        { tab: 'models', model: 'unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL', view: 'speed' },
        { tab: 'models', model: 'claude-opus-5 (xhigh)', view: 'quality' },
        { tab: 'models', task: 'demo-pager-skips-rows' },
        // the Solve map's compare page (2026-10-11): two row ids -- a model key, or a config group's key (JSON)
        { tab: 'models', compare: ['local:qwen3.8-27b:q4-k-xl', 'cloud:anthropic:claude-haiku-5-5@medium/solo+advisor:claude-sonnet-5-5'] },
        { tab: 'models', compare: ['[["weights","local:swift-qwen3.8-27b:q4-k-l"],["context",32768],["other",null]]', 'local:a b#c%d'] },
        // any number of rows (2026-10-20): one id per segment, in the order ticked
        { tab: 'models', compare: ['local:a', 'org/b:Q4', '[["weights","local:c"]]', 'cloud:d@low/solo', 'e'] },
    ];
    for (const r of routes) {
        const hash = R.format(r);
        assert.deepEqual(R.parse(hash), r, hash);
        assert.equal(R.format(R.parse(hash)), hash);
        assert.equal(hash.split('#').length, 2, `${hash}: a name's own # is encoded`);
    }
});

test('the route formats are the documented ones', () => {
    assert.equal(R.format({ tab: 'lab', view: 'queue' }), '#lab/queue');
    assert.equal(R.format({ tab: 'lab', view: 'new' }), '#lab/new');
    assert.equal(R.format({ tab: 'lab', view: 'live', dir: 'b', task: 't' }), '#lab/live/b/t');
    assert.equal(R.format({ tab: 'lab', view: 'runs', dir: 'b', task: 't' }), '#lab/runs/b', 'a task only exists under live');
    assert.equal(R.format({ tab: 'lab', view: 'queue', dir: 'b' }), '#lab/queue', 'a run only under runs and live');
    assert.equal(R.format({ tab: 'lab' }), '#lab');
    assert.equal(R.format({ tab: 'speed', view: 'card-test' }), '#speed/card-test');
    assert.equal(R.format({ tab: 'speed', view: 'measured' }), '#speed/measured');
    assert.equal(R.format({ tab: 'speed', view: 'nope' }), '#speed');
    assert.equal(R.format({ tab: 'models', page: 'by-config' }), '#results/by-config');
    assert.equal(R.format({ tab: 'models', page: 'official-grid' }), '#results/official-grid');
    // the Results tab (called Models until 2026-10-22: `models` inside the app, #results in the URL)
    assert.equal(R.format({ tab: 'models' }), '#results');
    assert.equal(R.format({ tab: 'models', model: 'm', view: 'speed' }), '#results/m', 'speed is the default tab');
    assert.equal(R.format({ tab: 'models', model: 'm', view: 'quality' }), '#results/m/quality');
    assert.equal(R.format({ tab: 'models', task: 'a/b' }), '#results/task/a%2Fb');
    assert.equal(R.format({ tab: 'models', compare: ['a/b', 'c'] }), '#results/compare/a%2Fb/c');
    assert.equal(R.format({ tab: 'models', compare: ['a'] }), '#results', 'a comparison needs two rows');
    assert.equal(R.format({ tab: 'models', compare: ['a', 'b/c', 'd'] }), '#results/compare/a/b%2Fc/d', 'three rows: one encoded id per segment');
    assert.equal(R.format({ tab: 'models', compare: ['a', ''] }), '#results', 'an empty id is not a row');
    assert.notEqual(R.format({ tab: 'models', compare: ['a', 'b'] }), R.format({ tab: 'models', compare: ['b', 'a'] }), 'the sides are ordered: swapped is another view');
    assert.equal(R.format(null), '#interactive');
    assert.equal(R.format({ tab: 'nope' }), '#interactive');
});

test('links that already exist keep opening the same view', () => {
    assert.deepEqual(R.parse(''), { tab: 'interactive' });
    assert.deepEqual(R.parse('#'), { tab: 'interactive' });
    assert.deepEqual(R.parse('#no-such-tab'), { tab: 'interactive' });
    for (const tab of R.TABS) assert.equal(R.parse('#' + tab).tab, tab);
    // the Models pages: ui/models/index.js wrote these two formats before the router existed
    assert.deepEqual(R.parse('#models/' + encodeURIComponent('org/model:Q4_K_M')), { tab: 'models', model: 'org/model:Q4_K_M', view: 'speed' });
    assert.deepEqual(R.parse('#models/task/' + encodeURIComponent('some task')), { tab: 'models', task: 'some task' });
    assert.deepEqual(R.parse('#models/org/model'), { tab: 'models', model: 'org/model', view: 'speed' }, 'a key typed with its slash unencoded is still one key');
    assert.deepEqual(R.parse('#models/org/model/quality'), { tab: 'models', model: 'org/model', view: 'quality' });
    assert.deepEqual(R.parse('#models/quality'), { tab: 'models', model: 'quality', view: 'speed' }, 'a lone segment is a key, never a tab name');
    assert.deepEqual(R.parse('#models/task'), { tab: 'models', model: 'task', view: 'speed' }, 'task/ needs an id to be a task page');
    // the compare page: two ids, or it is a model key as before
    assert.deepEqual(R.parse('#models/compare/' + encodeURIComponent('org/a:Q4') + '/' + encodeURIComponent('b@low/solo')), { tab: 'models', compare: ['org/a:Q4', 'b@low/solo'] });
    // 2026-10-20: a further segment is a further row (any number of rows); the app has always encoded an id's own "/"
    assert.deepEqual(R.parse('#models/compare/a/b/c'), { tab: 'models', compare: ['a', 'b', 'c'] }, 'three segments are three rows');
    assert.deepEqual(R.parse('#models/compare/a/b/'), { tab: 'models', compare: ['a', 'b'] }, 'a trailing slash adds no row');
    assert.deepEqual(R.parse('#models/compare/a/b'), { tab: 'models', compare: ['a', 'b'] }, 'a two-row link opens as before');
    assert.deepEqual(R.parse('#models/compare'), { tab: 'models', model: 'compare', view: 'speed' }, 'compare/ needs two ids to be a comparison');
    assert.deepEqual(R.parse('#models/compare/a'), { tab: 'models', model: 'compare/a', view: 'speed' });
    // Models -> Results (2026-10-22): every #models link is the same page under #results
    for (const h of ['', '/m', '/m/quality', '/task/t', '/compare/a/b', '/compare/a/b/c', '/org/model']) assert.deepEqual(R.parse('#models' + h), R.parse('#results' + h), '#models' + h);
    assert.equal(R.format(R.parse('#models/compare/a/b')), '#results/compare/a/b');
    // the live chat was a top-level tab until 2026-09-25
    assert.deepEqual(R.parse('#livechat'), { tab: 'lab', view: 'live', chat: true });
    assert.equal(R.format(R.parse('#livechat')), '#lab/live');
});

// THE REDESIGN (2026-11-29): every Bench link of the mockup's mapping table (board 0) opens its new home, and the router
// rewrites the address to it (one canonical spelling: format(parse(old))).
test('the Bench tab\'s old links open their new homes in Lab, Speed and Results', () => {
    const home = (h) => R.format(R.resolve(R.parse(h), null));
    const cases = {
        '#bench/codebench/live': '#lab/live',                                  // codebench › Live -> Lab › Live
        '#bench/codebench/live/b1': '#lab/live/b1',
        ['#bench/codebench/live/b1/' + encodeURIComponent('t/2')]: '#lab/live/b1/t%2F2',
        '#bench/codebench/queue': '#lab/queue',                                // codebench › Queue -> Lab › Queue
        '#bench/codebench/kickoff': '#lab/new',                                // codebench › Kick off -> Lab › New run
        '#bench/codebench/autoqueue': '#lab/autoqueue',                        // codebench › Auto queue -> Lab › Auto-queue rules
        '#bench/codebench/runs': '#lab/runs',                                  // codebench › batteries -> Lab › Runs
        ['#bench/codebench/runs/' + encodeURIComponent('a b')]: '#lab/runs/a%20b',
        '#bench/codebench/board': '#results/by-config',                        // codebench › Leaderboard -> Results › Leaderboard, by config
        '#bench/codebench/experiments': '#lab/experiments',                    // codebench › Experiments -> Lab › Experiments (2026-12-03)
        '#results/experiments': '#lab/experiments',                            // Results › Experiments (11-29 to 12-03) -> Lab › Experiments
        '#bench/suites': '#lab/new',                                           // quality · public suites -> Lab › New run
        '#bench/llama-bench': '#speed/card-test',                              // speed · llama-bench -> Speed › Card test
        '#bench/hw': '#speed/card-test',
        '#bench/sweep': '#speed/sweep',                                        // speed · spec sweep -> Speed › Server sweep
        '#bench/server': '#speed/sweep',
        '#official': '#results/official-grid',                                 // the Official tab (11-28) -> Results › Official grid
        '#livechat': '#lab/live',
    };
    for (const [old, want] of Object.entries(cases)) assert.equal(home(old), want, old);
    // Results' own links are unchanged
    for (const h of ['#results', '#results/leaderboard', '#results/solve-map', '#results/m', '#results/compare/a/b', '#results/task/t']) assert.equal(home(h), R.format(R.parse(h)), h);
});

test('parse never throws and never invents a view', () => {
    assert.deepEqual(R.parse('#lab/nonsense'), { tab: 'lab', view: null });
    assert.deepEqual(R.parse('#bench/nonsense'), { tab: 'lab', view: null });
    assert.deepEqual(R.parse('#bench/codebench/nonsense/x'), { tab: 'lab', view: null });
    assert.deepEqual(R.parse('#lab/queue/x'), { tab: 'lab', view: 'queue' });
    assert.deepEqual(R.parse('#lab/live/50%/t'), { tab: 'lab', view: 'live', dir: '50%', task: 't' }, 'a bad escape reads as itself');
    assert.deepEqual(R.parse('#lab/live/a%20b'), { tab: 'lab', view: 'live', dir: 'a b' });
    assert.deepEqual(R.parse('#speed/x'), { tab: 'speed', view: null });
    assert.deepEqual(R.parse('#results/by-config/x'), { tab: 'models', model: 'by-config/x', view: 'speed' }, 'a page takes no more words: a model key');
    assert.deepEqual(R.parse(undefined), { tab: 'interactive' });
});

test('resolve fills a short link from what was last used, and falls back when that is stale', () => {
    assert.equal(R.format(R.resolve(R.parse('#lab'), { labView: 'queue' })), '#lab/queue');
    assert.equal(R.format(R.resolve(R.parse('#lab'), null)), '#lab/live', 'Lab opens on Live');
    assert.equal(R.format(R.resolve(R.parse('#lab'), { labView: 'gone' })), '#lab/live', 'a stale key must not blank the view');
    assert.equal(R.format(R.resolve(R.parse('#bench/codebench'), { labView: 'runs' })), '#lab/runs');
    assert.equal(R.format(R.resolve(R.parse('#lab/queue'), { labView: 'runs' })), '#lab/queue', 'what the link says wins');
    assert.equal(R.format(R.resolve(R.parse('#speed'), { speedView: 'measured' })), '#speed/measured');
    assert.equal(R.format(R.resolve(R.parse('#speed'), null)), '#speed/card-test');
    const models = R.parse('#models/m');
    assert.equal(R.resolve(models, { labView: 'queue' }), models);
    // New run and Auto-queue rules are panels (2026-12-02): a key stored before then may name one; #lab never opens on it
    assert.equal(R.format(R.resolve(R.parse('#lab'), { labView: 'new' })), '#lab/live', 'a panel is not a view to open on');
    assert.equal(R.format(R.resolve(R.parse('#lab'), { labView: 'autoqueue' })), '#lab/live');
    assert.equal(R.format(R.resolve(R.parse('#lab/new'), { labView: 'queue' })), '#lab/new', 'a link to a panel still opens it');
});

test('a panel opens over the view behind it: the one last shown, else Live', () => {
    const route = R;   // ui/routes.js adds its words to the core's Route
    assert.deepEqual(R.LAB_BASE, ['live', 'queue', 'runs', 'experiments']);   // Experiments: a Lab view since 2026-12-03
    assert.deepEqual(R.LAB_PANELS, ['new', 'autoqueue']);
    assert.ok(R.LAB_PANELS.every((v) => R.LAB_VIEWS.includes(v)) && R.LAB_BASE.every((v) => R.LAB_VIEWS.includes(v)));
    assert.equal(route.labBehind().view, 'live', 'nothing shown yet, nothing stored: Live');
    route.setLabBehind({ tab: 'lab', view: 'new' });
    assert.equal(route.labBehind().view, 'live', 'a panel is never the view behind');
    route.setLabBehind({ tab: 'lab', view: 'live', dir: 'bat-1', task: 't' });
    assert.deepEqual(route.labUnder(R.parse('#lab/new')), { tab: 'lab', view: 'live', dir: 'bat-1', task: 't' }, 'with its run and task');
    route.setLabBehind({ tab: 'lab', view: 'queue' });
    assert.deepEqual(route.labUnder(R.parse('#lab/autoqueue')), { tab: 'lab', view: 'queue' });
    assert.deepEqual(route.labUnder(R.parse('#lab/runs')), R.parse('#lab/runs'), 'a view is its own');
    assert.deepEqual(route.labUnder(R.parse('#speed/sweep')), R.parse('#speed/sweep'));
    const b = route.labBehind(); b.view = 'runs';
    assert.equal(route.labBehind().view, 'queue', 'a copy: a caller cannot change it');
});
