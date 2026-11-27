'use strict';
// TRANSITIONAL-BENCH (2026-11-26): the public site is the bench plugin's, plugins/bench/public/server.js. This path
// forwards there for pm2's `public` as it was registered before the move (script public/server.js; ecosystem.config.js
// names the new path). It goes once pm2 runs the new one.
require('../plugins/bench/public/server.js');
