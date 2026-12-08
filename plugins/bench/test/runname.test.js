'use strict';
// Run names as people read them (plugins/bench/ui/benchmarks/runname.js, 2026-11-29, the redesign: "Run names become
// chips"): the model and a few chips from what the item runs; the experiment's tag from its label.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { need } = require('./dash');
need('ui/shared/ctxlabel.js');   // the page's context-size rule, a global as on the page
const load = () => import(path.join(__dirname, '..', 'ui', 'benchmarks', 'runname.js'));

test('a local llama-server item: the weights name and quant, context, level, the variant and its task', async () => {
    const R = await load();
    const d = R.describeRun({ id: 4878, label: 'official-v1-avalon3f0b-fn-iq3ks-262k-kvq8-rocm1-rocm102-plain-l2-pass3-clubapp-x-202611282311', kind: 'run',
        launch_cmd: '/home/kyle/AI/avalon-3f0b124e1-rocm10.2/build/bin/llama-server -m /data/models/Q/Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf -c 262144 -ctk q8_0',
        env: { CODEBENCH_PROMPT_LEVEL: 'L2', CODEBENCH_SYSPROMPT: 'v1-3', CODEBENCH_TASK_DRIVER: 'v4.3-2' }, tasks: ['clubapp-payatdoor-debt-erased'] });
    assert.equal(d.model, 'Qwen3.8-Flash-Next-Avalon');
    assert.deepEqual(d.chips, ['IQ3KS', '256k', 'L2', 'v1.3 + 4.3-2', 'clubapp-payatdoor-debt-erased']);
    assert.equal(d.tag, 'official-v1');
    assert.match(d.title, /^official-v1-avalon3f0b/, 'the label stays, for the hover');
});

test('the setup chip names the released versions: v1.3b + 4.4, and a B4 item as 4.4 (B4) (Kyle 12-08)', async () => {
    const R = await load();
    const chip = (env) => R.describeRun({ id: 1, label: 'x', kind: 'run', launch_cmd: '/x/llama-server -m /m/M-Q4_K_M.gguf -c 131072', env }).chips.find((c) => /\+/.test(c));
    assert.equal(chip({ CODEBENCH_SYSPROMPT: 'v1-3b', CODEBENCH_TASK_DRIVER: 'v4.4' }), 'v1.3b + 4.4');
    assert.equal(chip({ CODEBENCH_SYSPROMPT: 'cand-1201b2', CODEBENCH_TASK_DRIVER: 'cand-1203b4' }), 'v1.3b + 4.4 (B4)');
    assert.equal(chip({ CODEBENCH_SYSPROMPT: 'v1-3', CODEBENCH_TASK_DRIVER: 'v4.3-2' }), 'v1.3 + 4.3-2');
});

test('weights names split into model and quant; a context in words', async () => {
    const R = await load();
    assert.deepEqual(R.splitWeights('/m/Qwen3.8-27B-UD-Q4_K_XL.gguf'), { model: 'Qwen3.8-27B', quant: 'UD-Q4_K_XL' });
    assert.deepEqual(R.splitWeights('Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf'), { model: 'Ternary-Bonsai-2.5-27B', quant: 'PTQ1_0' });
    assert.deepEqual(R.splitWeights('Inkling-2-Mini-UD-Q3_K_XL.gguf'), { model: 'Inkling-2-Mini', quant: 'UD-Q3_K_XL' });
    assert.deepEqual(R.splitWeights('gemma-4-26B-A4B-it-UD-IQ4_XS.gguf'), { model: 'gemma-4-26B-A4B-it', quant: 'UD-IQ4_XS' });
    assert.deepEqual(R.splitWeights('plain-model.gguf'), { model: 'plain-model', quant: null });
    assert.equal(R.ctxShort(262144), '256k');
    assert.equal(R.ctxShort(97280), '95k');
    assert.equal(R.ctxShort(null), null);
});

test('hipfire, Strata and Maya items name the model their way', async () => {
    const R = await load();
    const hf = R.describeRun({ kind: 'run', launch_cmd: '/c/tools/hipfire_shim.py -m /data/models/hipfire/qwen3.8-27b.mq4-xts -c 131072 --tag qwen3.8:27b-mq4-xts --spec mtp', env: {} });
    assert.equal(hf.model, 'Qwen3.8-27B (hipfire)');
    assert.deepEqual(hf.chips, ['mq4-xts', '128k']);
    const st = R.describeRun({ kind: 'run', launch_cmd: '/home/kyle/AI/Strata-0.2.2/queue-serve.sh /home/kyle/AI/Strata-0.2.2/strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16.json', env: {} });
    assert.equal(st.model, 'Flash-Next GSQ-RCO');
    assert.deepEqual(st.chips, ['IQ3_XXS', 'Strata', '262k']);
    const my = R.describeRun({ kind: 'run', launch_cmd: '/home/kyle/AI/project-maya-v1.1.73/queue-serve.sh /home/kyle/AI/project-maya-v1.1.73/maya-maya-s24-hip-tuned-combo.json', env: {} });
    assert.equal(my.model, 'GLM-5.3-Flash Maya-S24');
    assert.ok(my.chips.includes('Maya'));
});

test('a cloud item: its model id in words, effort and an advisor; tags; wait and shell items', async () => {
    const R = await load();
    const c = R.describeRun({ kind: 'run', label: 'hard25-claude-fable52-high-l2', runner: 'claude', model: 'claude-fable-5-2',
        env: { CODEBENCH_CLAUDE_EFFORT: 'high', CODEBENCH_CLAUDE_SCAFFOLD: 'solo+advisor:claude-sonnet-5-5', CODEBENCH_PROMPT_LEVEL: 'L2' }, tasks: ['a', 'b', 'c'] });
    assert.equal(c.model, 'Claude Fable 5.2');
    assert.deepEqual(c.chips, ['high', '+ advisor Sonnet 5.5', 'L2', '3 tasks']);
    assert.equal(c.tag, 'hard25');
    assert.equal(R.cloudName('gemini-4-carbon'), 'Gemini 4 Carbon');
    assert.equal(R.labelTag('qwen38-27b-udq4kxl-80k'), null, 'a model slug is not a tag');
    assert.equal(R.labelTag('v42pilot-avalon-multi'), 'v42pilot');
    assert.equal(R.labelTag('nolabel'), null);
    assert.equal(R.describeRun({ kind: 'wait' }).model, 'wait');
    assert.equal(R.describeRun({ kind: 'shell', shell_cmd: '/usr/bin/mkdir -p x' }).chips[0], 'mkdir');
    assert.equal(R.describeRun({ id: 7, kind: 'run', env: {} }).model, '#7', 'nothing to read: its id');
    assert.deepEqual(R.describeRun(null).chips, []);
});
