'use strict';
// The "floor" badge on Lab run rows (Kyle 12-10): the planner's fill-in runs (labels "floor-...") read "fill-in" with a tooltip saying
// what they are. Display text only: describeRun().tag, the label, the notes and the filter's old word are as they were.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { need } = require('./dash');
need('ui/shared/ctxlabel.js');
const TIP = "started automatically so the card isn't idle; real runs take priority";
const mod = (f) => import(path.join(__dirname, '..', 'ui', 'benchmarks', f));

test('runname: the tag stays "floor" as data; its words on the page are "fill-in" and the tooltip', async () => {
    const R = await mod('runname.js');
    assert.equal(R.describeRun({ kind: 'run', label: 'floor-qwen4-35b-iq4xs-laptop4090-12101007-3', launch_cmd: '', env: {} }).tag, 'floor');
    assert.equal(R.tagText('floor'), 'fill-in');
    assert.equal(R.tagTitle('floor'), TIP);
    assert.equal(R.tagText('official-v1'), 'official-v1', 'every other tag reads as it is');
    assert.equal(R.tagTitle('official-v1'), '');
});

test('lane strip: the chip of a fill-in battery says fill-in, with the tooltip; its data chip is still "floor"', async () => {
    const S = await mod('lanestrip.js');
    const [c] = S.stripCards({ batteries: [{ dir: 'floor-qwen4-35b-iq4xs-laptop4090-12101007-3-202612101007', lane: 'laptop-4090', runner: 'opencode', model: 'llama-local/local-128k', started: 1, state: 'running', tasks: 4 }], now: 1e6 });
    assert.ok(c.chips.includes('floor'));
    const html = S.stripHtml([c]);
    assert.match(html, new RegExp(`<span class="lv-chip" title="${TIP.replace("'", '&#39;')}">fill-in</span>`));
    assert.doesNotMatch(html, />floor</);
});
