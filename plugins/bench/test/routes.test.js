'use strict';
// This plugin's route words (ui/routes.js: the Bench tab's sub-tabs and codebench views, the Results tab's pages) over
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
        { tab: 'bench', sub: 'hw' }, { tab: 'bench', sub: 'server' }, { tab: 'bench', sub: 'suites' },
        ...R.CB_VIEWS.map((view) => ({ tab: 'bench', sub: 'codebench', view })),
        { tab: 'bench', sub: 'codebench', view: 'runs', dir: 'qwen3.8-27b-udq4kxl-80k' },
        { tab: 'bench', sub: 'codebench', view: 'live', dir: 'a battery/with 100% odd#name' },
        { tab: 'bench', sub: 'codebench', view: 'live', dir: 'bat-1', task: 'demo-widget-off-by-one__r2' },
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
    assert.equal(R.format({ tab: 'bench', sub: 'hw' }), '#bench/llama-bench');
    assert.equal(R.format({ tab: 'bench', sub: 'server' }), '#bench/sweep');
    assert.equal(R.format({ tab: 'bench', sub: 'codebench', view: 'live', dir: 'b', task: 't' }), '#bench/codebench/live/b/t');
    assert.equal(R.format({ tab: 'bench', sub: 'codebench', view: 'runs', dir: 'b', task: 't' }), '#bench/codebench/runs/b', 'a task only exists under live');
    assert.equal(R.format({ tab: 'bench', sub: 'codebench', view: 'board', dir: 'b' }), '#bench/codebench/board', 'a battery only under runs and live');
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
    assert.deepEqual(R.parse('#livechat'), { tab: 'bench', sub: 'codebench', view: 'live', chat: true });
    assert.equal(R.format(R.parse('#livechat')), '#bench/codebench/live');
    // the sub-tab's internal id works as well as its word
    assert.equal(R.parse('#bench/hw').sub, 'hw');
    assert.equal(R.parse('#bench/server').sub, 'server');
});

test('parse never throws and never invents a view', () => {
    assert.deepEqual(R.parse('#bench/nonsense'), { tab: 'bench', sub: null });
    assert.deepEqual(R.parse('#bench/codebench/nonsense/x'), { tab: 'bench', sub: 'codebench', view: null });
    assert.deepEqual(R.parse('#bench/codebench/board/x'), { tab: 'bench', sub: 'codebench', view: 'board' });
    assert.deepEqual(R.parse('#bench/codebench/live/50%/t'), { tab: 'bench', sub: 'codebench', view: 'live', dir: '50%', task: 't' }, 'a bad escape reads as itself');
    assert.deepEqual(R.parse('#bench/codebench/live/a%20b'), { tab: 'bench', sub: 'codebench', view: 'live', dir: 'a b' });
    assert.deepEqual(R.parse(undefined), { tab: 'interactive' });
});

test('resolve fills a short link from what was last used, and falls back when that is stale', () => {
    assert.equal(R.format(R.resolve(R.parse('#bench'), { sub: 'server' })), '#bench/sweep');
    assert.equal(R.format(R.resolve(R.parse('#bench'), { sub: 'codebench', view: 'queue' })), '#bench/codebench/queue');
    assert.equal(R.format(R.resolve(R.parse('#bench/codebench'), { sub: 'hw', view: 'live' })), '#bench/codebench/live');
    assert.equal(R.format(R.resolve(R.parse('#bench'), null)), '#bench/llama-bench');
    assert.equal(R.format(R.resolve(R.parse('#bench'), { sub: 'gone', view: 'gone' })), '#bench/llama-bench');
    assert.equal(R.format(R.resolve(R.parse('#bench/codebench'), { view: 'transcript' })), '#bench/codebench/runs', 'a stale key must not blank the card');
    assert.equal(R.format(R.resolve(R.parse('#bench/sweep'), { sub: 'codebench', view: 'live' })), '#bench/sweep', 'what the link says wins');
    const models = R.parse('#models/m');
    assert.equal(R.resolve(models, { sub: 'hw' }), models);
});
