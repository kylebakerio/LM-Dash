'use strict';
// The core's ui/shared/modelname.js (the one model display-name helper) in the bench plugin: its page modules get it
// through ui/benchmarks/util.js, and its Bench tab draws no model name from a file name itself. Split from
// test/modelname.test.js 2026-11-26, which keeps the helper and the core's pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { need } = require('./dash');   // the LL-Dash checkout under test
const MN = need('ui/shared/modelname.js');

const SPLIT = '/data/models/Qwen3.8-Flash-Next/UD-Q2_K_XL/Qwen3.8-Flash-Next-UD-Q2_K_XL-00001-of-00003.gguf';

test('one helper everywhere: util.js re-exports the core\'s modelName and stripSplitIn', async () => {
    const U = await import('../ui/benchmarks/util.js');
    assert.equal(U.modelName, MN.modelName);
    assert.equal(U.stripSplitIn, MN.stripSplitIn);
});

test('Bench config line shows a split model without its suffix (the Live view uses it too)', async () => {
    const U = await import('../ui/benchmarks/util.js');
    const html = U.configLine({}, { model_path: SPLIT });
    assert.ok(html.includes('>Qwen3.8-Flash-Next-UD-Q2_K_XL.gguf<'), html);
    assert.ok(html.includes(`title="${SPLIT}"`), 'the full path stays in the tooltip');
});

test('the Bench tab routes its model names through the helper too: none taken straight from a path basename', () => {
    const bench = fs.readFileSync(path.join(__dirname, '..', 'ui', 'bench', 'bench.js'), 'utf-8');
    assert.ok(!/modelPath \|\| ''\)\.split\('\/'\)\.pop\(\)/.test(bench), 'no model name taken straight from a path basename (Bench tab)');
});
