'use strict';
// TRANSITIONAL (2026-11-27): where the public site is, for the forwarders beside this file. The site left LL-Dash for a
// repo of its own, built on the bench plugin; its folder is dashboard.config.json `publicSiteDir` (a local setting, "~/"
// = the home folder), or $PUBLIC_SITE_DIR. These forwarders go once pm2 and the crontab name the site's own files.
const fs = require('fs');
const os = require('os');
const path = require('path');
module.exports = function siteDir(caller) {
    let dir = process.env.PUBLIC_SITE_DIR;
    if (!dir) { try { dir = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dashboard.config.json'), 'utf8')).publicSiteDir; } catch { dir = null; } }
    if (!dir || typeof dir !== 'string') {
        console.error(`${caller}: no public site configured: set dashboard.config.json "publicSiteDir" (or PUBLIC_SITE_DIR) to its folder`);
        process.exit(1);
    }
    return path.resolve(dir === '~' ? os.homedir() : dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(2)) : dir);
};
