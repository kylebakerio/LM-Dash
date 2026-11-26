'use strict';
// The core modules this plugin's files use, by name (docs/plugins.md, ctx.lib). index.js hands over ctx.lib before it
// loads anything else; tests and scripts run outside a dashboard fall back to the LL-Dash checkout this plugin sits in
// (plugins/<name>/ inside it) or LLDASH_DIR.
const path = require('path');

let libFn = null;
function init(fn) { libFn = fn; }
// The LL-Dash checkout's own resolver (tests, scripts): LLDASH_DIR, else the dashboard this plugin's folder is in.
function checkout(name) {
    const dir = process.env.LLDASH_DIR || path.resolve(__dirname, '..', '..', '..');
    return require(path.join(dir, 'lib', 'plugins.js')).coreLib(name);
}
function lib(name) { return (libFn || checkout)(name); }
module.exports = { init, lib, checkout };
