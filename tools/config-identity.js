#!/usr/bin/env node
'use strict';
// TRANSITIONAL-BENCH (2026-11-26): the config-identity CLI is the bench plugin's, plugins/bench/tools/config-identity.js.
// This path forwards there, the same commands and answers, for the callers that still name it: codebench's
// harness/config_identity.py and tools/tier-list.py, and sweeps/idle-guard.py (their default CLI path).
const m = require('../plugins/bench/tools/config-identity.js');
if (require.main === module) m.cli();
module.exports = m;
