// The dashboard's own port and bind address, and llama-server's "model loaded" line (2026-11-24: installs on other
// machines, and newer llama.cpp builds).
//
// PORT / HOST: env LMDASH_PORT / LMDASH_HOST (or the older LLDASH_PORT / LLDASH_HOST), else dashboard.config.json `port` / `listenHost`, else 3000 on every
// interface (the original behaviour). An install on a laptop should set listenHost "127.0.0.1": the API starts
// processes and has no login of its own unless remoteAccess is configured.
//
// MODEL LOADED: llama-server's ready line was `llama_server: model loaded`; newer builds (e.g. the PrismML fork's
// prism-b12178, 2026-11) print `server_run_i: model loaded`. Either one moves a launch from loading to ready.
'use strict';

function validPort(v) {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

function listenSettings(env, config) {
    const e = env || {}, c = config || {};
    const port = validPort(e.LMDASH_PORT) || validPort(e.LLDASH_PORT) || validPort(c.port) || 3000;
    const host = (e.LMDASH_HOST && String(e.LMDASH_HOST).trim()) || (e.LLDASH_HOST && String(e.LLDASH_HOST).trim()) || (c.listenHost && String(c.listenHost).trim()) || undefined;
    return { port, host };
}

const LOADED = /\b(?:llama_server|server_run_i): model loaded\b/;
function isModelLoadedLine(line) {
    return LOADED.test(String(line || ''));
}

module.exports = { listenSettings, isModelLoadedLine };
