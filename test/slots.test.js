'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepSlots, pickSlot } = require('../lib/slots');

// A /slots entry shaped like llama-server's (only the fields stepSlots reads).
const slot = (over = {}) => ({
    id: 0, n_ctx: 65536, is_processing: true, id_task: 2,
    n_prompt_tokens: 18334, n_prompt_tokens_processed: 0, n_prompt_tokens_cache: 14238,
    next_token: [{ n_decoded: 0, n_remain: 16384 }],
    ...over,
});
const dec = (n) => ({ next_token: [{ n_decoded: n }] });

// Feeds [tMs, slotOverrides] pairs through stepSlots, returning every step.
function run(steps) {
    let state = null;
    return steps.map(([t, over]) => {
        const out = stepSlots(state, over === null ? [] : [slot(over)], t);
        state = out.state;
        return out;
    });
}

test('prefill rate comes from the last two CHANGES of the ubatch-stepped counter, held in between', () => {
    const out = run([
        [0, { n_prompt_tokens_processed: 0 }],
        [1000, { n_prompt_tokens_processed: 0 }],
        [2000, { n_prompt_tokens_processed: 2048 }],  // 2048 tokens over 2s
        [3000, { n_prompt_tokens_processed: 2048 }],  // flat tick: rate held, not 0
        [3000 + 1024, { n_prompt_tokens_processed: 4096 }], // 2048 over 2.024s
    ]);
    assert.equal(out[0].prefill, null); // first sight: no delta yet
    assert.equal(out[1].prefill, null); // nothing has moved
    assert.equal(out[2].prefill.instTps, 1024);
    assert.equal(out[2].prefill.nTokens, 2048);
    // one counter step with n_prompt_tokens still: not yet proof that it is the prompt length (2026-10-29)
    assert.equal(out[2].prefill.total, null);
    assert.equal(out[2].prefill.progress, null);
    assert.equal(out[3].prefill.instTps, 1024);
    assert.ok(Math.abs(out[4].prefill.instTps - 2048 / 2.024) < 1e-9);
    assert.equal(out[4].prefill.cumTps, 4096 / 4.024);
    // a second step with n_prompt_tokens unchanged: an older build's fixed prompt length, so a real total
    assert.equal(out[4].prefill.total, 18334 - 14238, 'what this request has to read: the prompt less the cached part (2026-10-22)');
    assert.equal(out[4].prefill.progress, 1);
});

// 2026-10-29 (Kyle, laptop lane: "it yoyos to 100% and then down ... the % complete number just showing up as a ratio of
// how many tokens have been read out of how many are on the next chunk"). Current builds report n_prompt_tokens as the
// tokens held so far, one ubatch ahead of the processed counter -- these are the laptop's real /slots samples.
test('a positional n_prompt_tokens (current builds) gives no total and no fraction, and the lane remembers it', () => {
    const P = (n, p) => ({ id_task: 71227, n_prompt_tokens: n, n_prompt_tokens_processed: p, n_prompt_tokens_cache: 83744 });
    const out = run([[0, P(84486, 0)], [500, P(84486, 742)], [1000, P(84998, 742)], [2000, P(84998, 1254)], [2500, P(85002, 1254)]]);
    for (const o of out) if (o.prefill) { assert.equal(o.prefill.total, null); assert.equal(o.prefill.progress, null); }
    assert.equal(out[3].prefill.nTokens, 1254, 'what it has read is still reported');
    assert.equal(out[4].state.sem, 'positional');
    // the next request on that lane: no fraction from its first step on, even before it shows the change itself
    let st = out[4].state;
    const n1 = stepSlots(st, [slot({ id_task: 71300, n_prompt_tokens: 86000, n_prompt_tokens_processed: 0, n_prompt_tokens_cache: 85500 })], 3000); st = n1.state;
    const n2 = stepSlots(st, [slot({ id_task: 71300, n_prompt_tokens: 86000, n_prompt_tokens_processed: 500, n_prompt_tokens_cache: 85500 })], 4000);
    assert.equal(n2.prefill.total, null);
    assert.equal(n2.prefill.progress, null);
});

test('gen rate is the per-tick n_decoded delta; the average anchors at the first decoding sample', () => {
    const out = run([
        [0, { n_prompt_tokens_processed: 4096, ...dec(10) }],
        [1000, { n_prompt_tokens_processed: 4096, ...dec(40) }],
        [2000, { n_prompt_tokens_processed: 4096, ...dec(60) }],
    ]);
    assert.equal(out[0].gen, null);
    assert.deepEqual(out[1].gen, { avgTps: 30, instTps: 30, nDecoded: 40 });
    assert.deepEqual(out[2].gen, { avgTps: 25, instTps: 20, nDecoded: 60 });
    assert.equal(out[2].prefill, null); // decoding: no prefill emission
});

test('a new id_task resets the deltas and finalizes the previous request', () => {
    const out = run([
        [0, { id_task: 5, ...dec(0) }],
        [1000, { id_task: 5, ...dec(50) }],
        [2000, { id_task: 5, ...dec(100) }],
        [3000, { id_task: 6, n_prompt_tokens_processed: 512, ...dec(0) }],
        [4000, { id_task: 6, n_prompt_tokens_processed: 1024, ...dec(0) }],
    ]);
    assert.deepEqual(out[3].finished, { taskId: 5, promptTps: null, promptTokens: null, genTps: 50, genTokens: 100 });
    assert.equal(out[3].prefill, null);       // new task's first sight: no cross-task delta
    assert.equal(out[3].gen, null);
    assert.equal(out[4].prefill.instTps, 512); // measured within task 6 only
    assert.equal(out[4].state.last.taskId, 5); // kept for the avg fields
});

test('is_processing false ends the request; idle steps report context but no rates', () => {
    const out = run([
        [0, { ...dec(0) }],
        [1000, { ...dec(20) }],
        [2000, { ...dec(40) }],
        [3000, { is_processing: false, ...dec(41) }],
        [4000, { is_processing: false, ...dec(41) }],
    ]);
    assert.equal(out[3].finished.genTps, 20);
    assert.equal(out[3].gen, null);
    assert.equal(out[4].finished, null); // only on the step that ended it
    assert.equal(out[4].state.last.genTps, 20);
    assert.equal(out[4].ctx.busy, false);
});

test('context used covers both n_prompt_tokens semantics', () => {
    // Current builds: n_prompt_tokens is the live position (cache + processed + decoded).
    let [o] = run([[0, { n_prompt_tokens: 33115, n_prompt_tokens_processed: 7126, n_prompt_tokens_cache: 24838, ...dec(1149) }]]);
    assert.deepEqual(o.ctx, { used: 33115, limit: 65536, busy: true });
    // Older builds: n_prompt_tokens stays at the prompt length.
    [o] = run([[0, { n_prompt_tokens: 2048, n_prompt_tokens_processed: 2048, n_prompt_tokens_cache: 0, ...dec(300) }]]);
    assert.equal(o.ctx.used, 2348);
});

test('no slots (server gone) finalizes the in-flight request', () => {
    const out = run([[0, { ...dec(0) }], [1000, { ...dec(30) }], [2000, null]]);
    assert.equal(out[2].finished.genTps, 30);
    assert.equal(out[2].ctx, null);
});

test('pickSlot follows the busy slot, preferring the one already tracked', () => {
    const slots = [{ id: 0, is_processing: false }, { id: 1, is_processing: true }, { id: 2, is_processing: true }];
    assert.equal(pickSlot(slots, null).id, 1);
    assert.equal(pickSlot(slots, 2).id, 2);
    assert.equal(pickSlot([{ id: 0, is_processing: false }, { id: 1, is_processing: false }], 1).id, 1);
    assert.equal(pickSlot([], null), null);
});

// ---------------------------------------------------------------- the lines a poll step broadcasts (2026-11-24)
// An "[external-slots]" TypeError (toFixed of null), ~32,600 times in dashboard-error.log since the
// 10-29 change above made a positional server's prefill fraction null: server4.js pollExternalSlots formatted it anyway,
// threw on every prefill step of every unmanaged server, and so also dropped that step's CTX_LIVE line.
const fs = require('fs');
const path = require('path');
const POSITIONAL = (n, p) => ({ id_task: 71227, n_prompt_tokens: n, n_prompt_tokens_processed: p, n_prompt_tokens_cache: 83744 });
const POSITIONAL_STEPS = [[0, POSITIONAL(84486, 0)], [500, POSITIONAL(84486, 742)], [1000, POSITIONAL(84998, 742)], [2000, POSITIONAL(84998, 1254)], [2500, POSITIONAL(85002, 1254)]];

test('progressLines: a prefill with no known fraction sends no PREFILL_PROGRESS line but still its CTX_LIVE; a known one is unchanged', () => {
    const slots = require('../lib/slots');
    assert.equal(typeof slots.progressLines, 'function');
    const out = run(POSITIONAL_STEPS);
    const withPrefill = out.filter((o) => o.prefill);
    assert.ok(withPrefill.length >= 2 && withPrefill.every((o) => o.prefill.progress === null));
    for (const o of withPrefill) {
        const lines = slots.progressLines(o, { busy: true, wasBusy: true });
        assert.deepEqual(lines.map((l) => l.split(':')[0]), ['CTX_LIVE'], lines.join(' | '));
        assert.match(lines[0], /^CTX_LIVE:\d+:65536:1$/);
    }
    // a server that reports the prompt length: the line as it always was
    const fixed = run([[0, { n_prompt_tokens_processed: 0 }], [1000, { n_prompt_tokens_processed: 2048 }], [2000, { n_prompt_tokens_processed: 4096 }]]);
    assert.equal(fixed[2].prefill.progress, 1);
    assert.deepEqual(slots.progressLines(fixed[2], { busy: true, wasBusy: true }), ['PREFILL_PROGRESS:1.00:2048.00:4096:2048.00', `CTX_LIVE:${fixed[2].ctx.used}:65536:1`]);
    // generation, and the context line's edges (idle: only on adoption or right after busy)
    const gen = run([[0, { n_prompt_tokens_processed: 4096, ...dec(10) }], [1000, { n_prompt_tokens_processed: 4096, ...dec(40) }]]);
    assert.deepEqual(slots.progressLines(gen[1], { busy: true, wasBusy: true }).map((l) => l.split(':')[0]), ['GEN_PROGRESS', 'CTX_LIVE']);
    assert.match(slots.progressLines(gen[1], { busy: true })[0], /^GEN_PROGRESS:30\.00:30\.00:40$/);
    const idle = run([[0, { is_processing: false }]])[0];
    assert.deepEqual(slots.progressLines(idle, {}), []);
    assert.equal(slots.progressLines(idle, { adopted: true }).length, 1);
    assert.equal(slots.progressLines(idle, { wasBusy: true })[0].endsWith(':0'), true);
    assert.deepEqual(slots.progressLines(null), []);
});

// server4.js's own poll, cut out of the file and run on the laptop's real positional samples
function sliceFn(src, name) {
    let start = src.indexOf(`\nasync function ${name}(`);
    if (start < 0) start = src.indexOf(`\nfunction ${name}(`);
    assert.ok(start >= 0, `the file has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
    return src.slice(start + 1, i + 1);
}
test('server4.js pollExternalSlots: a positional server\'s prefill never throws, and every busy step still broadcasts the context', async () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const src = sliceFn(server, 'pollExternalSlots');
    let now = 0, step = 0;
    const sent = [];
    const env = {
        externalSource: null, externalSlotState: null,
        EXTERNAL_SLOTS_PORT: 8080, EXTERNAL_SLOTS_POLL_MS: 1000, EXTERNAL_SLOTS_IDLE_POLL_MS: 5000,
        externalSlotsEligible: () => true,
        dropExternalSource: () => { env.externalSource = null; env.externalSlotState = null; return false; },
        modelNameFromPath: () => 'some-model',
        slotsModel: require('../lib/slots'),
        liveChat: { connected: () => false, setWanted() {} },
        taskTps: { addRates() {} }, runningTaskKey: () => null,
        broadcastState: (line) => { sent.push(line === undefined ? null : line); },
        AbortSignal: { timeout: () => undefined },
        Date: { now: () => now },
        fetch: async (url) => (String(url).endsWith('/props')
            ? { ok: true, json: async () => ({ model_path: '/m/some-model.gguf' }) }
            : { ok: true, json: async () => [slot(POSITIONAL_STEPS[step][1])] }),
    };
    const poll = new Function('env', `with (env) { ${src}\n return pollExternalSlots; }`)(env);
    for (step = 0; step < POSITIONAL_STEPS.length; step++) {
        now = POSITIONAL_STEPS[step][0];
        const before = sent.length;
        assert.equal(await poll(), 1000, `step ${step}`);   // the live code threw here (toFixed of the null fraction)
        assert.ok(sent.slice(before).some((l) => /^CTX_LIVE:\d+:65536:1$/.test(l || '')), `step ${step} sent its context line: ${sent.slice(before).join(' | ')}`);
    }
    assert.ok(!sent.some((l) => /^PREFILL_PROGRESS:(?:null|NaN)?:/.test(l || '')), 'no prefill line without a fraction');
    assert.ok(env.externalSource.prefillTps > 0, 'the rate still reaches the pages in the state frame');
});

// 2026-12-04: codebench's hipfire shim answers /slots in llama's shape from what it receives from hipfire (tools/
// hipfire_shim.py header): is_processing, next_token[0].n_decoded, and the prompt counters only once hipfire's
// `: prefill done/total` comments arrive (after 15 s of a committed stream; uncached tokens, cache 0), no n_ctx.
const shimSlot = (o = {}) => ({ id: 0, id_task: 7, is_processing: true, next_token: [{ n_decoded: 0 }], ...o });
const shimCounts = (done, total) => ({ n_prompt_tokens: total, n_prompt_tokens_processed: done, n_prompt_tokens_cache: 0 });
test('a slot without prompt counters (the hipfire shim before its first prefill comment) reads with no counts; counts arriving later are no positional change', () => {
    let st = null;
    const step = (t, o) => { const out = stepSlots(st, [shimSlot(o)], t); st = out.state; return out; };
    const a = step(0, {}), b = step(1000, {});
    for (const o of [a, b]) {
        assert.ok(o.read, 'a read in progress');
        assert.deepEqual([o.read.nTokens, o.read.cached, o.read.total], [null, null, null], 'unknown, not "0 read"');
        assert.equal(o.gen, null);
    }
    const c = step(15000, shimCounts(2048, 5000));
    assert.equal(c.read.nTokens, 2048);
    assert.notEqual(c.state.sem, 'positional', 'counters appearing is not n_prompt_tokens moving');
    const d = step(16000, shimCounts(4096, 5000));
    assert.equal(d.state.sem, 'fixed');
    assert.deepEqual([d.read.nTokens, d.read.total, d.read.cached], [4096, 5000, 0]);
    assert.ok(Math.abs(d.read.progress - 4096 / 5000) < 1e-9);
    const g = step(17000, { ...shimCounts(4096, 5000), next_token: [{ n_decoded: 12 }] });
    assert.equal(g.read, null); assert.equal(g.ctx, null, 'no n_ctx: no context claimed');
    const g2 = step(18000, { ...shimCounts(4096, 5000), next_token: [{ n_decoded: 80 }] });
    assert.equal(g2.gen.nDecoded, 80);
});

test('server4.js pollExternalSlots: a server whose /slots has no n_ctx (the hipfire shim) is busy while a request is in flight', async () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const src = sliceFn(server, 'pollExternalSlots');
    const steps = [[0, [shimSlot()]], [1000, [shimSlot({ next_token: [{ n_decoded: 30 }] })]], [2000, [shimSlot({ next_token: [{ n_decoded: 90 }] })]], [3000, [{ id: 0, id_task: 7, is_processing: false }]]];
    let now = 0, k = 0;
    const env = {
        externalSource: null, externalSlotState: null,
        EXTERNAL_SLOTS_PORT: 8080, EXTERNAL_SLOTS_POLL_MS: 1000, EXTERNAL_SLOTS_IDLE_POLL_MS: 5000,
        externalSlotsEligible: () => true,
        dropExternalSource: () => { env.externalSource = null; env.externalSlotState = null; return false; },
        modelNameFromPath: () => 'qwen3.8-27b.mq4-xts', slotsModel: require('../lib/slots'),
        plugins: { call() {} }, broadcastState() {},
        AbortSignal: { timeout: () => undefined }, Date: { now: () => now },
        fetch: async (url) => (String(url).endsWith('/props') ? { ok: true, json: async () => ({ model_path: '/m/q' }) } : { ok: true, json: async () => steps[k][1] }),
    };
    const poll = new Function('env', `with (env) { ${src}\n return pollExternalSlots; }`)(env);
    const busy = [];
    for (k = 0; k < steps.length; k++) { now = steps[k][0]; await poll(); busy.push(env.externalSource.busy); }
    assert.deepEqual(busy, [true, true, true, false]);
    assert.equal(env.externalSource.nCtx, null, 'no context size claimed');
});
