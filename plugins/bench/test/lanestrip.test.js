'use strict';
// Lab › Live's lane strip (plugins/bench/ui/benchmarks/lanestrip.js, 2026-11-29, the redesign): one card per running
// battery, from the live snapshot's batteries, GET /api/models/running and the lanes answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { need } = require('./dash');
need('ui/shared/ctxlabel.js');   // the page's context-size rule, a global as on the page
const load = () => import(path.join(__dirname, '..', 'ui', 'benchmarks', 'lanestrip.js'));

const DIR = 'official-v1-avalon3f0b-fn-iq3ks-262k-kvq8-rocm1-rocm102-v13-td432-l3-pass1-202611282311';
const NOW = 1795944797292;

test('a local battery: the catalog name, its level and tag, context in use, how far through its tasks', async () => {
    const S = await load();
    const [c] = S.stripCards({
        batteries: [{ dir: DIR, lane: 'local-gpu', runner: 'opencode', model: 'llama-local/local-262k', started: NOW / 1000 - 4380, state: 'running', tasks: 8 }],
        running: [{ dir: DIR, task: 'clubapp-renews-vs-expires', tasks: 8, planned: ['a', 'b', 'c', 'd'], modelDisplay: 'Qwen3.8 Flash-Next Avalon IQ3_KS', level: 'L3' }],
        lanes: [{ lane: 'local-gpu', gpu: 'RX 7900 XTX', engine: 'llama', item: DIR, phase: 'gen', gen: 39.84, prefill: 0, ctx: 41230, ctxMax: 262144 }],
        selected: DIR, now: NOW,
    });
    assert.equal(c.model, 'Qwen3.8 Flash-Next Avalon IQ3_KS');
    assert.deepEqual(c.chips, ['L3', 'official-v1', '41.2K / 256k ctx'], 'a token count in use, the window by the context rule');
    assert.equal(c.done, 3, '8 tasks, the current one and 4 planned left');
    assert.equal(c.total, 8);
    assert.equal(c.card, 'RX 7900 XTX');
    assert.equal(c.selected, true);
    assert.equal(S.rateText(c), 'gen 39.8 t/s');
    assert.equal(S.since(c.elapsed), '1h 13m');
    const html = S.stripHtml([c], { laneName: () => 'XTX' });
    assert.match(html, /data-battery="official-v1-avalon3f0b/);
    assert.match(html, /aria-pressed="true"/);
    assert.match(html, /task 4 of 8 · clubapp-renews-vs-expires/);
    assert.match(html, /RX 7900 XTX · llama/);
});

test('a cloud battery: no lane record, the model id in words, the runner as a chip', async () => {
    const S = await load();
    const [c] = S.stripCards({ batteries: [{ dir: 'v42pilot-fable-x-202611290100', lane: 'cloud', runner: 'claude', model: 'claude-fable-5-2', started: null, tasks: 3 }], now: NOW });
    assert.equal(c.model, 'Claude Fable 5.2');
    assert.deepEqual(c.chips, ['v42pilot', 'claude']);
    assert.equal(c.phase, null);
    assert.equal(S.rateText(c), null);
    assert.equal(c.done, null, 'no running row yet: progress unknown, not zero');
    assert.match(S.stripHtml([c]), /ph-none/);
});

test('reading the prompt, paused, and nothing running', async () => {
    const S = await load();
    assert.equal(S.rateText({ phase: 'prefill', prefill: 1204.4 }), 'reading 1,204 t/s');
    assert.equal(S.rateText({ phase: 'idle' }), 'idle');
    const [p] = S.stripCards({ batteries: [{ dir: 'd', lane: 'local-3060', state: 'paused' }], now: NOW });
    assert.match(S.stripHtml([p]), /ph-paused[\s\S]*>paused</);
    assert.equal(S.stripHtml([]), '', 'no batteries: no strip');
    assert.equal(S.since(40), '40s');
    assert.equal(S.since(12 * 60), '12m');
});

test('a one-task run: the bar is the time used of its cap, not 0 of 1 task', async () => {
    const S = await load();
    const mk = (over) => S.stripCards({ batteries: [{ dir: 'd1', lane: 'laptop-3060', started: NOW / 1000 - 31 * 60, state: 'running', tasks: 1, cap_s: 7200, ...over }], running: [{ dir: 'd1', tasks: 1, task: 't', planned: [] }], now: NOW })[0];
    const c = mk({});
    assert.equal(c.done, 0);
    assert.equal(c.cap, 7200);
    const html = S.stripHtml([c]);
    assert.match(html, /class="lv-pbar is-time" title="time: 31m of the 2h 00m cap"><i style="width:26%">/);
    assert.match(html, />31m \/ 2h 00m</);
    const many = S.stripHtml([S.stripCards({ batteries: [{ dir: 'd2', lane: 'local-gpu', started: NOW / 1000 - 60, tasks: 8, cap_s: 7200 }], running: [{ dir: 'd2', tasks: 8, task: 'x', planned: ['a'] }], now: NOW })[0]]);
    assert.match(many, /class="lv-pbar" title="tasks finished: 6 of 8"><i style="width:75%">/, 'a run of several tasks keeps its task bar');
    assert.match(S.stripHtml([mk({ cap_s: null })]), /class="lv-pbar" title="tasks finished: 0 of 1"><i style="width:3%">/, 'no cap known: the task bar');
    assert.match(S.stripHtml([mk({ started: NOW / 1000 - 9000 })]), /width:100%/, 'past the cap: full, not over');
});
