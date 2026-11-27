'use strict';
// TRANSITIONAL (2026-11-27): the public site's server is the site repo's own server.js (public/sitedir.js says where).
// This path forwards there for pm2's `public` as it was registered. It goes once pm2 runs the site's file.
const path = require('path');
require(path.join(require('./sitedir')('public/server.js'), 'server.js'));
