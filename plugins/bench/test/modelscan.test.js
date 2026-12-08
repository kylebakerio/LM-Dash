'use strict';
// This plugin's catalog keys over the core's model scan (lib/modelscan.js): fillDiskBytes by catalog key, and the
// picker's gguf key on the part-1 path the scan lists. Split from test/modelscan.test.js 2026-11-26, which keeps the scan.
const test = require('node:test');
const { need } = require('./dash');   // the LM-Dash checkout under test
const assert = require('node:assert/strict');
const S = need('lib/modelscan');

test('fillDiskBytes: fills only local models with no size, by catalog key, without touching the input', () => {
    const { canonicalModel } = require('../lib/models');
    const keyOf = (p) => canonicalModel(p).key;
    const catalog = { models: [
        { key: 'local:qwen3.8-flash-next:iq1-s', provider: 'local', diskBytes: null },
        { key: 'local:qwen3.8-flash-next:q2-k-xl', provider: 'local', diskBytes: 123 },
        { key: 'local:qwen3.8-27b:q8-0', provider: 'local', diskBytes: null },
        { key: 'cloud:x', provider: 'cloud', diskBytes: null },
    ], other: 1 };
    const scanned = [
        { path: '/ext/Qwen3.8-Flash-Next-UD-IQ1_S-00001-of-00003.gguf', file: 'Qwen3.8-Flash-Next-UD-IQ1_S-00001-of-00003.gguf', bytes: 6011 },
        { path: '/m/Qwen3.8-Flash-Next-UD-Q2_K_XL-00001-of-00003.gguf', file: 'Qwen3.8-Flash-Next-UD-Q2_K_XL-00001-of-00003.gguf', bytes: 999 },
    ];
    const out = S.fillDiskBytes(catalog, scanned, keyOf);
    assert.deepEqual(out.models.map((m) => m.diskBytes), [6011, 123, null, null]);
    assert.equal(out.other, 1);
    assert.equal(catalog.models[0].diskBytes, null, 'input not mutated');
    assert.equal(S.fillDiskBytes(catalog, [], keyOf), catalog, 'nothing to fill: same object');
    assert.equal(S.fillDiskBytes({ error: 'x' }, scanned, keyOf).error, 'x');
});

test('the picker\'s gguf key reads the part-1 path the scan lists, same as the catalog\'s', async () => {
    const { ggufModelKey } = await import('../ui/modelpicker/rank.js');
    const { canonicalModel } = require('../lib/models');
    for (const p of ['/m/Qwen3.8-Flash-Next-UD-Q2_K_XL-00001-of-00003.gguf', '/data/models/Ornith-1.5-35B-A3B/Ornith-1.5-35B-Q4_K_M.gguf']) {
        assert.equal(ggufModelKey(p), canonicalModel(p).key, p);
    }
    assert.equal(ggufModelKey('/data/models/Ornith-1.5-35B-A3B/Ornith-1.5-35B-Q4_K_M.gguf'), 'local:ornith-1.5-35b:q4-k-m');
});
