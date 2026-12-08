'use strict';
// The core this plugin plugs into: its modules by name (docs/plugins.md, ctx.lib) and, until the bench files that still
// read the dashboard's folders have their own data folders, where that dashboard is. index.js calls init() before it
// loads anything else; files loaded outside a dashboard (tests, a worker thread, a child process, the public site)
// fall back to LMDASH_DIR (or the older LLDASH_DIR), else the LM-Dash checkout this plugin sits in (plugins/<name>/ inside it).
const path = require('path');

let libFn = null;
let coreDir = null;
function fallbackDir() { return process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.resolve(__dirname, '..', '..', '..'); }
function init(fn, dir) {
    libFn = fn || null;
    coreDir = dir || null;
    // worker threads and child processes started from this plugin find the same core
    // (both names: a child from before the rename reads LLDASH_DIR)
    if (dir && !process.env.LMDASH_DIR && !process.env.LLDASH_DIR) { process.env.LMDASH_DIR = dir; process.env.LLDASH_DIR = dir; }
}
// The LM-Dash checkout's own resolver (tests, scripts).
function checkout(name) { return require(path.join(fallbackDir(), 'lib', 'plugins.js')).coreLib(name); }
function lib(name) { return (libFn || checkout)(name); }
module.exports = {
    init, lib, checkout,
    // TRANSITIONAL-BENCH: the dashboard folder (dashboard.config.json, ui/, vendor/) and the folder above it (logs/,
    // models/), as the moved files read them before 2026-11-26 (path.join(__dirname, '..') was lib/'s parent), until
    // this plugin has data folders of its own
    get DASH_DIR() { return coreDir || fallbackDir(); },
    get ROOT_DIR() { return path.join(coreDir || fallbackDir(), '..'); },
};
