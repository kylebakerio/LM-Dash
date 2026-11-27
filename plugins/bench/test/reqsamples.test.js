'use strict';
// The core's per-request samples (lib/reqsamples.js) fed from this plugin's lanes (lib/lanes.js): both tap relays feed
// the series, the telemetry tick samples them, and a lane request's completion carries its run id. Split from
// test/reqsamples.test.js 2026-11-26, which keeps the store, the core's tick and the Monitor row's broadcast.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
test('lanes: both tap relays feed the series; the telemetry tick samples them; a lane completion carries the run id', () => {
    const lanes = read('lib/lanes.js');
    assert.match(lanes, /onEvent: \(ev\) => onLaneTapEvent\(lane, port, ev\)/);
    assert.match(lanes, /onEvent: \(ev\) => onLaneTapEvent\(defaultTapLane\(\), defaultTapPort\(\), ev\)/);
    assert.match(lanes, /laneRequests\.tick\(records, \(lane\) => laneDeviceReadings\(lane, st\), now\)/);
    assert.match(lanes, /const rec = laneRequests\.end\(lane, ev, laneRequestCtx\(lane\), Date\.now\(\)\);/);
    assert.match(lanes, /ctx\.broadcastLaneCompletion\(\{\s*runId: rec \? rec\.runId : null,/);
    assert.match(lanes, /if \(kept === 'same' && !rec\.live\) return;/, 'the tap\'s replay of a kept request is not a second row');
    // no new poller: the series read the lane records the lanes answer already builds
    assert.ok(!/setInterval\([^\n]*laneRequests/.test(lanes));
});
