'use strict';
// TRANSITIONAL (2026-11-27): the static publish is the site repo's own publish-static.js (public/sitedir.js says where).
// This path forwards there (same arguments) for the crontab line that names it (`node public/publish-static.js --quiet`,
// every 30 min). It goes once the crontab names the site's file.
const path = require('path');
require(path.join(require('./sitedir')('public/publish-static.js'), 'publish-static.js'));
