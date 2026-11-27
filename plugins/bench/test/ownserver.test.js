'use strict';
// The dashboard's own server in this plugin's lanes (split from test/ownserver.test.js 2026-11-26, which keeps the
// core's lanes answer, the Monitor card and dash-cli's line): the public file is written from the plugin's own lane
// records, which never hold the dashboard's server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('source: the public file is written from the lane records, which leave the dashboard\'s own server out', () => {
    const lanes = fs.readFileSync(path.join(__dirname, '..', 'lib', 'lanes.js'), 'utf8');
    assert.match(lanes, /const recs = lanes\(\);[^\n]*\n\s*const pub = recs\.map\(/);
});
