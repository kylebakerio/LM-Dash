'use strict';
// This plugin's ranking for the core's profile picker (ui/profilepicker/rank.js, 2026-11-26): the catalog key names a
// profile's model (the same weights through two paths are one), the models run best quality first in the Quality
// ladder's order, and each group's header carries the model's numbers. The picker's own grouping, fit and modal are
// the core's tests (test/profilepicker.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('url');
const { need, dash } = require('./dash');   // the LL-Dash checkout under test

// the page's globals the core's rows.js and this plugin's modules read (classic scripts the page loads first)
need('ui/topology/view.js'); need('ui/shared/modelname.js'); need('ui/shared/ctxlabel.js');
const core = () => import(pathToFileURL(dash('ui', 'profilepicker', 'rows.js')).href);
const plugin = () => import('../ui/profilepicker/rank.js');

const Q4 = '/home/kyle/.cache/huggingface/hub/models--unsloth--Qwen3.8-27B-GGUF/snapshots/abc/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const Q4_LOCAL = '/home/kyle/AI/experiment-1/models/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const Q6 = '/home/kyle/.cache/huggingface/hub/models--unsloth--Qwen3.8-27B-GGUF/snapshots/abc/Qwen3.8-27B-UD-Q6_K_XL.gguf';
const FLASH = '/home/kyle/AI/experiment-1/models/Qwen3.8-Flash-Next-UD-Q2_K_XL-00001-of-00003.gguf';
const SWIFT = '/data/models/Swift-Qwen3.8-27B/Swift-Qwen3.8-27B-Q4_K_L.gguf';
const row = (key, display, y, rate, extra = {}) => ({ key, option: { value: key }, model: { key, display }, point: y == null ? null : { key, y, rate, n: 40, lo: y - 0.05, hi: y + 0.05 }, ...extra });

test('the ranking in the core\'s picker: grouped by catalog model, models best quality first, most recent first inside', async () => {
    const R = await core(), P = await plugin();
    const store = {
        'q4-a': { config: { modelPath: Q4 }, savedAt: 10, lastLoadedAt: 100 },
        'q4-b': { config: { modelPath: Q4_LOCAL }, savedAt: 200 },            // never loaded: its save time
        'q6': { config: { modelPath: Q6 }, savedAt: 50 },
        'swift': { config: { modelPath: SWIFT }, savedAt: 60 },
        'flash': { config: { modelPath: FLASH }, savedAt: 70 },
        'old-q4': { config: { modelPath: Q4, archived: true }, savedAt: 1 },
        'old-flash': { config: { modelPath: FLASH }, savedAt: 2, obsolete: true },
        'nomodel': { config: {} },
    };
    const names = ['q4-a', 'q4-b', 'q6', 'swift', 'flash', 'old-q4', 'old-flash', 'nomodel', 'not-in-store'];
    // ranked as pickerRows() gives it: Q6 above Q4; Swift and Flash not benchmarked
    const ranked = {
        rated: [row('local:qwen3.8-27b:q6-k-xl', 'Qwen3.8-27B Q6_K_XL', 0.8, 0.85), row('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B Q4_K_XL', 0.7, 0.75)],
        unrated: [row('local:swift-qwen3.8-27b:q4-k-l', 'Swift-Qwen3.8-27B Q4_K_L', null)],
    };
    const ranking = { keyOf: P.provider.keyOf, models: P.rankingModels(ranked) };
    const { groups, archived } = R.profileGroups(names, store, ranking);
    assert.deepEqual(groups.map((g) => g.display), ['Qwen3.8-27B Q6_K_XL', 'Qwen3.8-27B Q4_K_XL', 'Qwen3.8-Flash-Next-UD-Q2_K_XL', 'Swift-Qwen3.8-27B Q4_K_L', 'No model set']);
    assert.deepEqual(groups.map((g) => g.rank), [1, 2, null, null, null]);
    assert.deepEqual(groups[1].profiles.map((f) => f.name), ['q4-b', 'q4-a']);   // 200 (saved) beats 100 (loaded)
    assert.deepEqual(groups[4].profiles.map((f) => f.name), ['nomodel', 'not-in-store']);
    // archived / obsolete: pulled out whatever their model, still carrying the model's name
    assert.deepEqual(archived.map((f) => f.name), ['old-flash', 'old-q4']);
    assert.equal(archived[1].display, 'Qwen3.8-27B Q4_K_XL');
    // the catalog key names the model
    assert.equal(R.profileFacts('daily-27b', { config: { modelPath: Q4 } }, null, P.provider.keyOf).modelKey, 'local:qwen3.8-27b:q4-k-xl');
});

test('rankingModels: rows on one ladder point share a place; the higher rate sorts first; unrated rows carry their catalog name', async () => {
    const P = await plugin();
    const a = row('a', 'A', 0.7, 0.70), b = row('b', 'B', 0.7, 0.72), c = row('c', 'C', 0.9, 0.9);
    b.point.key = a.point.key;   // two configs folded onto one ladder point
    const m = P.rankingModels({ rated: [c, a, b], unrated: [row('u', 'U', null)] });
    assert.deepEqual([...m.entries()].map(([k, v]) => [k, v.display, v.rank, v.order]), [['c', 'C', 1, 0], ['a', 'A', 2, 2], ['b', 'B', 2, 1], ['u', 'U', null, undefined]]);
});

test('head: strength, interval, coverage and tasks; "not benchmarked"; the thin badge', async () => {
    const P = await plugin();
    const r = row('k', 'K', 0.62, 0.6, { thin: true });
    r.point.coverage = 0.5; r.point.relTime = 1.25;
    const h = P.head({ key: 'k', info: { row: r } });
    assert.match(h.bits.join(' '), /62<span class="text-gray-500">\/100<\/span>/);
    assert.match(h.bits.join(' '), /95% 57–67 · 50% tested · 40 tasks/);
    assert.match(h.bits.join(' '), /1\.3× time/);
    assert.match(h.badge, />thin<\/span>$/);
    assert.deepEqual(P.head({ key: 'k', info: null }), { badge: '', bits: ['<span class="text-gray-600">not benchmarked</span>'] });
    assert.deepEqual(P.head({ key: '', info: null }), { badge: '', bits: [] }, 'no model: nothing to say');
});

test('the module registers its ranking with the page API when the page has one', async () => {
    need('ui/shared/lldash.js');
    await import('../ui/profilepicker/rank.js?with-lldash');
    const p = globalThis.LLDash.provider('profilepicker.rank');
    assert.ok(p && typeof p.load === 'function' && typeof p.keyOf === 'function' && typeof p.head === 'function');
    assert.equal(p.subtitle, 'best quality first');
});
