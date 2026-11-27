// lib/strata.js launchFacts: what a Strata config file sets, which the Solve map's "Configs rolled up" card shows on a
// Strata row (2026-10-20). The card and the row names are the bench plugin's: plugins/bench/test/stratalaunch.test.js.

const test = require('node:test');
const assert = require('node:assert');
const strata = require('../lib/strata');

// the shape of Strata 0.1.44.1's strata-ud-q4_k_xl-262k-int8-2xtx-pw2-kcopy-spec3-rb30-pdirect-iopf.json
const Q4KXL = {
    exe: '/x/engine/strata',
    args: ['--pack', '/x/packs/ud-q4_k_xl', '--native', '/data/models/Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf', '--resident-budget-gib', '30',
        '--expert-cache', 'auto', '--spec', '3', '--spec-min-p', '0.7', '--max-context', '262144', '--kv', 'int8', '--pipeline-windows', '2'],
    backend: 'hip', sampling: { temperature: 1.0, top_p: 0.95, top_k: 20 },
    env: { STRATA_STAGE_TRIM: '1', STRATA_HIP_ADAPT_KERNEL_COPY: '1', STRATA_PROMPT_DIRECT: '1', STRATA_IO_PREFETCH: '1', STRATA_IO_STATS: '1' },
    gpu: [0, 1], layer_split: 'auto',
};

test('strata launchFacts: what a config file sets, no paths', () => {
    const f = strata.launchFacts(Q4KXL);
    assert.deepStrictEqual(f, {
        ctx: 262144, kv: 'int8', kvResident: null, gpus: [0, 1], layerSplit: 'auto', spec: 3, specMinP: 0.7, pipelineWindows: 2,
        residentBudgetGib: 30, rope: null, switches: ['stage trim', 'kernel copy', 'prompt direct', 'IO prefetch'],
        sampling: { temperature: 1, top_p: 0.95, top_k: 20 }, backend: 'hip' });
    assert.ok(!JSON.stringify(f).includes('/'), 'no path survives');
    const nopin = strata.launchFacts({ ...Q4KXL, env: { STRATA_RESIDENT_PIN: '0', STRATA_STAGE_TRIM: '0' }, gpu: 0 });
    assert.deepStrictEqual(nopin.switches, ['pageable RAM (no pin)'], 'a switch set to 0 is off');
    assert.deepStrictEqual([nopin.gpus, nopin.layerSplit], [[0], null]);
    const yarn = strata.launchFacts({ args: ['--rope-scaling', 'yarn', '--rope-scale', '2', '--kv-resident', '32768'] });
    assert.deepStrictEqual([yarn.rope, yarn.kvResident, yarn.sampling, yarn.gpus], ['yarn ×2', 32768, null, null]);
    assert.strictEqual(strata.launchFacts({}), null);
});
