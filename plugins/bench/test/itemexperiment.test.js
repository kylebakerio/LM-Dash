'use strict';
// WHICH EXPERIMENT A QUEUE ITEM BELONGS TO (Kyle 12-10: "the Live view, the Monitor view and the Lanes list should show, for each running
// item, the EXPERIMENT it belongs to, not just the task"). lib/itemexperiment.js: the registry's own words -- a feeder's label prefixes
// (queueing.feeder.match), a grid arm's battery patterns or official entry, the official-fill feeder's entries -- no new tag on the items.
// An item that none of them claims is a "fill-in" when the floor made it (label floor-...), else "no experiment".
const test = require('node:test');
const assert = require('node:assert/strict');
const { createResolver } = require('../lib/itemexperiment');

const registry = { experiments: [
    { id: 'official-v1.1', title: 'Official board v1.1', queueing: { priority: 1, feeder: { type: 'official-fill', entries: { 'local-gpu': ['qwen4-plain'] }, match: ['official-v1-qwen4-'] } },
        grid: { arms: [{ label: 'Gemini', official_entry: 'gemini4-medium' }] } },
    { id: 'radiance-qwen4', title: 'Radiance 2.7.0 on one XTX', queueing: { priority: 2, feeder: { type: 'command', match: ['radiance-qwen4-'] } }, grid: { arms: [{ label: 'r', battery_like: ['radiance-qwen4-%'] }] } },
    { id: 'old-study', title: 'An old study', queueing: null, grid: { arms: [{ label: 'x', battery_like: ['oldstudy-%'], exclude_like: ['oldstudy-skip-%'] }] } },
    { id: 'broad', title: 'Broad', queueing: { priority: 1, feeder: { type: 'command', match: ['radiance-'] } }, grid: null },
] };
const board = { entries: [{ id: 'qwen4-plain', fresh_prefixes: ['official-v1-qwen4-plain-', 'floor-qwen4-plain-'] }, { id: 'gemini4-medium', fresh_prefix: 'official-v1-gemini4-medium-' }] };

test('an item resolves by a feeder prefix, a grid arm pattern or an official entry; the most specific claim (a prefix) first', () => {
    const { experimentOf } = createResolver(() => registry, () => board);
    assert.deepEqual(experimentOf({ label: 'radiance-qwen4-iq4r-depth3-1' }), { id: 'radiance-qwen4', title: 'Radiance 2.7.0 on one XTX', kind: 'experiment' }, 'its own, longer prefix beats the broader "radiance-" even though that experiment has the higher priority');
    assert.equal(experimentOf({ label: 'radiance-2.8.0-other-1' }).id, 'broad', 'a prefix of the broad one only');
    assert.equal(experimentOf({ label: 'official-v1-qwen4-35b-xyz' }).id, 'official-v1.1');
    assert.equal(experimentOf({ label: 'official-v1-gemini4-medium-1' }).id, 'official-v1.1', 'an arm\'s official entry');
    assert.equal(experimentOf({ label: 'oldstudy-a-1' }).id, 'old-study', 'a battery pattern, on an experiment with no queueing');
    assert.equal(experimentOf({ label: 'oldstudy-skip-a-1' }).kind, 'none', 'the arm\'s exclude pattern holds');
});

test('a floor item is a fill-in (even where an official entry also lists its prefix); anything else unclaimed is "no experiment"', () => {
    const { experimentOf } = createResolver(() => registry, () => board);
    const f = experimentOf({ label: 'floor-qwen4-plain-rocm0-v44c-l2-12101237-2' });
    assert.equal(f.kind, 'fill-in'); assert.equal(f.title, 'fill-in'); assert.equal(f.id, null);
    assert.deepEqual(f.for, { id: 'official-v1.1', title: 'Official board v1.1' }, 'the experiment its row belongs to, kept as data');
    assert.deepEqual(experimentOf({ label: 'floor-unknown-config-1' }), { id: null, title: 'fill-in', kind: 'fill-in' });
    assert.deepEqual(experimentOf({ label: 'avalon-qwen4-release-build-load-check-1' }), { id: null, title: 'no experiment', kind: 'none' });
    assert.deepEqual(experimentOf(null), { id: null, title: 'no experiment', kind: 'none' });
});

test('a missing registry or board never throws: every item is "no experiment" / "fill-in"', () => {
    const { experimentOf } = createResolver(() => { throw new Error('unreadable'); }, () => null);
    assert.equal(experimentOf({ label: 'radiance-qwen4-1' }).kind, 'none');
    assert.equal(experimentOf({ label: 'floor-x-1' }).kind, 'fill-in');
});
