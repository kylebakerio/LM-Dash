'use strict';
// THE EXPERIMENT OF EACH RUNNING ITEM, ON THE PAGE (Kyle 12-10): the Chat tab's lane cards (ui/laneengines), the Monitor's lane cards
// (script.js) and Lab > Live's lane strip (ui/benchmarks/lanestrip.js) each show the item's experiment -- its title linking to its Experiments
// entry (#lab/experiments/<id>) -- "fill-in" (with the experiment its row belongs to) for the floor's items, "no experiment" otherwise.
// The record's `experiment` is { id, title, kind, for? } (lib/itemexperiment.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { need } = require('./dash');
need('ui/shared/ctxlabel.js');
const TIP = "started automatically so the card isn&#39;t idle; real runs take priority";
const EXP = { id: 'radiance-qwen4', title: 'Radiance 2.7.0 on one XTX', kind: 'experiment' };
const FILL = { id: null, title: 'fill-in', kind: 'fill-in', for: { id: 'her-qwen4-ctx-arms', title: 'Her Qwen4 context arms' } };
const NONE = { id: null, title: 'no experiment', kind: 'none' };

test('Chat tab lane card: the experiment title links to its entry; a fill-in says so and for what; none says none', async () => {
    globalThis.document = { getElementById: () => null };
    globalThis.LMDash = { hasPlugin: () => true };
    const { card } = await import(path.join(__dirname, '..', '..', '..', 'ui', 'laneengines', 'index.js'));
    const rec = (experiment) => ({ lane: 'local-gpu', state: 'running', engine: 'llama.cpp', item: { id: 8176, label: 'x' }, task: { name: 't', index: 1, total: 4, startedAt: Date.now() - 37 * 60000, capS: 7200 }, experiment, actions: [] });
    const a = card(rec(EXP));
    assert.match(a, /<a [^>]*href="#lab\/experiments\/radiance-qwen4"[^>]*>Radiance 2\.7\.0 on one XTX<\/a>/);
    const f = card(rec(FILL));
    assert.ok(f.includes(`title="${TIP}">fill-in</span>`), 'the badge words and tooltip');
    assert.match(f, /for <a [^>]*href="#lab\/experiments\/her-qwen4-ctx-arms"[^>]*>Her Qwen4 context arms<\/a>/);
    assert.match(card(rec(NONE)), />no experiment</);
    assert.doesNotMatch(card(rec(null)), /data-experiment/, 'an older server sends none: nothing drawn');
    // the every-lane records (lib/lanelist.js): shown on a running lane only
    const lane = (state, experiment) => card({ kind: 'lane', lane: 'laptop-4090', title: 'RTX 4090 Laptop (laptop-4090)', state, status: 'running x · 37 min in', experiment, actions: [] });
    assert.match(lane('running', FILL), /data-experiment/);
    assert.doesNotMatch(lane('idle', null), /data-experiment/);
});

test('Lab > Live lane strip: the card carries the item\'s experiment from the lanes record, linked by data-exp (a card is a button: no <a> inside)', async () => {
    const S = await import(path.join(__dirname, '..', 'ui', 'benchmarks', 'lanestrip.js'));
    const DIR = 'radiance-qwen4-iq4r-depth3-1-202612101200';
    const [c] = S.stripCards({ batteries: [{ dir: DIR, lane: 'local-gpu', runner: 'opencode', model: 'llama-local/local-128k', started: 1, state: 'running', tasks: 4 }], lanes: [{ lane: 'local-gpu', item: DIR, experiment: EXP }], now: 1e6 });
    assert.deepEqual(c.experiment, EXP);
    const html = S.stripHtml([c]);
    assert.match(html, /<span class="lv-lane-exp" data-exp="radiance-qwen4" role="link" tabindex="0" title="open this experiment">Radiance 2\.7\.0 on one XTX<\/span>/);
    const [n] = S.stripCards({ batteries: [{ dir: 'zzz-1', lane: 'local-gpu', state: 'running', tasks: 1 }], lanes: [], now: 1e6 });
    assert.equal(n.experiment, null);
    assert.doesNotMatch(S.stripHtml([n]), /lv-lane-exp/, 'no lanes record yet: nothing drawn');
    const [f] = S.stripCards({ batteries: [{ dir: DIR, lane: 'local-gpu', state: 'running', tasks: 1 }], lanes: [{ lane: 'local-gpu', item: DIR, experiment: FILL }], now: 1e6 });
    assert.match(S.stripHtml([f]), /lv-lane-exp[^>]*>fill-in<\/span>/);
    assert.match(S.stripHtml([f]), /for Her Qwen4 context arms/);
});

test('Monitor lane card (script.js): an experiment line above the item, filled from the lane record', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'script.js'), 'utf8');
    assert.match(src, /data-f="exp"/, 'the card template has the line');
    assert.match(src, /f\('exp'\)/, 'the lane update fills it');
    assert.match(src, /#lab\/experiments\//, 'linked to the Experiments entry');
});
