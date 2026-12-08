'use strict';
// The LM-Dash checkout these tests run against: $LMDASH_DIR (or $LLDASH_DIR), else the one this plugin sits in (plugins/bench inside it),
// the same rule as lib/core.js. The plugin's own files are reached by plain relative paths ('../lib/...', '../ui/...');
// the core's go through here. Not a test file itself.
const path = require('path');
const DASH = (process.env.LMDASH_DIR || process.env.LLDASH_DIR) ? path.resolve(process.env.LMDASH_DIR || process.env.LLDASH_DIR) : path.resolve(__dirname, '..', '..', '..');
const dash = (...parts) => path.join(DASH, ...parts);
module.exports = { DASH, dash, need: (rel) => require(dash(rel)) };
