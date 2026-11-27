'use strict';
// TRANSITIONAL-BENCH (2026-11-26): the static publish is the bench plugin's, plugins/bench/public/publish-static.js.
// This path forwards there (same arguments) for the crontab line that names it (`node public/publish-static.js
// --quiet`, every 30 min). It goes once the crontab names the new path.
require('../plugins/bench/public/publish-static.js');
