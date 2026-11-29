'use strict';
// Speed › Measured in use (plugins/bench/ui/speed/inuse.js, 2026-11-29, the redesign): per model one serving config's
// logged-request speed at about 8k and 64k of context, never pooled, its other configs beneath.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const load = () => import(path.join(__dirname, '..', 'ui', 'speed', 'inuse.js'));

const band = (p, g, n) => ({ source: 'logged requests', prefillTps: p, genTps: g, n });
const catalog = { models: [
    { key: 'local:flash-next:iq3-xxs', display: 'Qwen3.8-Flash-Next IQ3_XXS', speedConfigs: [
        { id: 'a', configKey: 'Strata 0.2.2 · 256k', requests: 900, at8k: band(826.3, 117.1, 300), at64k: band(590.1, 89.8, 500) },
        { id: 'b', configKey: 'Strata fork · 2 XTX · 256k', requests: 40, at8k: band(948.3, 153.3, 5), at64k: band(907.6, 129.3, 30) },
        { id: 'c', configKey: 'Strata 0.1.32 · 128k', requests: 12, at64k: band(700, 140, 4) },   // fastest at 64k, but 4 requests
    ] },
    { key: 'local:27b:q8', display: 'Qwen3.8-27B Q8_K_XL', speedConfigs: [{ id: 'd', configKey: 'b11815 · 128k', requests: 6, at8k: band(1200, 48.6, 6) }] },
    { key: 'cloud|opus', display: 'Claude Opus 5.5', speedConfigs: [] },
] };

test('one config per model: the fastest at 64k with enough requests; its other configs kept, never pooled', async () => {
    const S = await load();
    const rows = S.inUseRows(catalog);
    assert.equal(rows.length, 2, 'a model with no logged speed has no row');
    const fn = rows.find((r) => r.modelKey === 'local:flash-next:iq3-xxs');
    assert.equal(fn.best.id, 'b', '129.3 at 64k over 30 requests beats 89.8; 140 over 4 requests is too thin to lead');
    assert.deepEqual(fn.others.map((c) => c.id).sort(), ['a', 'c']);
    assert.equal(fn.best.kept.toFixed(3), (129.3 / 153.3).toFixed(3), 'gen kept at 64k: the same config\'s 64k over its 8k');
    assert.equal(fn.thin, false);
    const q8 = rows.find((r) => r.modelKey === 'local:27b:q8');
    assert.equal(q8.best.id, 'd');
    assert.equal(q8.best.g64, null);
    assert.equal(q8.best.kept, null, 'no 64k band: nothing kept to say');
    assert.equal(q8.thin, true, 'six requests: shown, marked');
});

test('sorting: by gen at 64k by default, missing numbers last; the table marks thin bands and opens other configs', async () => {
    const S = await load();
    const rows = S.inUseRows(catalog);
    assert.deepEqual(S.sortRows(rows, 'g64').map((r) => r.modelKey), ['local:flash-next:iq3-xxs', 'local:27b:q8']);
    assert.deepEqual(S.sortRows(rows, 'p8').map((r) => r.modelKey), ['local:27b:q8', 'local:flash-next:iq3-xxs']);
    const shut = S.inUseHtml(rows, {});
    assert.match(shut, /data-inuse-more="local:flash-next:iq3-xxs" aria-expanded="false">2 other configs ▾/);
    assert.doesNotMatch(shut, /iu-other/, 'other configs wait for a click');
    assert.match(shut, /<td class="n iu-thin" title="only 5 requests in this band">948</, 'a band with few requests is marked (one class attribute)');
    assert.doesNotMatch(shut, /class="[^"]*"\s+class=/, 'never two class attributes on one cell');
    assert.match(shut, /few requests/);
    const open = S.inUseHtml(rows, { open: new Set(['local:flash-next:iq3-xxs']) });
    assert.equal((open.match(/class="iu-other"/g) || []).length, 2);
    assert.match(open, />84%</, 'gen kept at 64k as a percent');
    assert.match(S.inUseHtml([], {}), /No logged requests yet/);
});
