'use strict';
// The core's Strata derived copies as this plugin's rows (lib/models.js). Split from test/strata.test.js 2026-11-26.
const test = require('node:test');
const assert = require('node:assert/strict');

test('strata derived copies: the per-install name (<base>.<version>.dash.json) keys the same row variant as the base file', () => {
    const M = require('../lib/models');
    const run = { server: { model_path: '/x/Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf' } };
    const v = (cmd) => JSON.stringify(M.strataVariant(run, cmd));
    const base = v('/h/Strata-0.1.43.1/queue-serve.sh /h/Strata-0.1.43.1/strata-iq3_xxs-2gpu-split27-trim-pw2.json');
    assert.equal(v('/h/Strata-0.1.44.1/queue-serve.sh /l/strata-dashboard/strata-iq3_xxs-2gpu-split27-trim-pw2.0.1.44.1.dash.json --port 18080'), base);
    assert.equal(v('/h/Strata-0.1.43.1/queue-serve.sh /l/strata-dashboard/strata-iq3_xxs-2gpu-split27-trim-pw2.dash.json'), base);
    assert.equal(M.strataVariant(run, '/h/Strata-0.1.44.1/queue-serve.sh /l/strata-iq3_xxs.0.1.44.1.dash.json'), null, 'no version digits as variant keys');
});
