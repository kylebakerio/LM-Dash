'use strict';
// Dedicated port selection for the dashboard's own model server (2026-12-06).
// Port 127.0.0.1:8080 belongs to the local-gpu benchmark lane's record-proxy.js:
// if the dashboard launches its own model on :8080 (or opens a :8080 loopback
// bridge), taking over XTX #2 while local-gpu runs fails to bind :8080, and
// resuming local-gpu after a dashboard launch collides with the proxy.
//
// Therefore every dashboard-launched model server runs on its own port
// (default 8097, falling back to 8180-8199 if taken), never 8080, and never
// opens a :8080 loopback bridge. Dashboard Chat, /api/slots, opencode chats
// (lib/ocsessions.js ownTarget -> lib/occonfig.js ownServerPort), and dash-cli
// all connect directly to the server's actual port.

const DEFAULT_OWN_PORT = 8097;
const RESERVED_LANE_PORT = 8080;
const FALLBACK_RANGE = Object.freeze([8180, 8199]);

function parsePort(v) {
    if (v == null || v === '') return null;
    const n = Number(String(v).trim());
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

/** Last --port value in an argv array (`--port N` or `--port=N`), or null. */
function extractPortFlag(args) {
    const list = Array.isArray(args) ? args : [];
    let found = null;
    for (let i = 0; i < list.length; i++) {
        const tok = String(list[i]);
        if (tok === '--port' && i + 1 < list.length) {
            found = parsePort(list[i + 1]);
            i++;
        } else if (tok.startsWith('--port=')) {
            found = parsePort(tok.slice('--port='.length));
        }
    }
    return found;
}

/** Remove every `--port N` / `--port=N` from argv and append `--port <port>`. */
function setPortFlag(args, port) {
    const list = Array.isArray(args) ? args : [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
        const tok = String(list[i]);
        if (tok === '--port') { i++; continue; }
        if (tok.startsWith('--port=')) continue;
        out.push(list[i]);
    }
    out.push('--port', String(port));
    return out;
}

/**
 * Pick a free loopback port for the dashboard's own model server, NEVER returning `reserved` (8080).
 * - If `requested` is a valid non-reserved port and is free, keeps it (`moved: false`).
 * - Otherwise tries `preferred` (8097), then `range` (8180-8199).
 * - `alsoFree(p)` lets hipfire require both `p` and `p + 1000` free.
 */
async function chooseOwnPort({ requested = null, isFree, alsoFree = null, preferred = DEFAULT_OWN_PORT, range = FALLBACK_RANGE, reserved = RESERVED_LANE_PORT } = {}) {
    const ok = async (p) => (p !== reserved) && !!(await isFree(p)) && (!alsoFree || !!(await alsoFree(p)));
    const req = parsePort(requested);
    if (req != null && req !== reserved && await ok(req)) {
        return { port: req, moved: false };
    }
    if (preferred != null && preferred !== reserved && await ok(preferred)) {
        return { port: preferred, moved: req !== preferred };
    }
    for (let c = range[0]; c <= range[1]; c++) {
        if (await ok(c)) return { port: c, moved: req !== c };
    }
    return { port: null, moved: false };
}

/**
 * Ensure a dashboard launch never binds port 8080 and never enables the :8080 loopback bridge.
 * Works for all engine kinds: llama-server (including old saved profiles with `--port 8080` in
 * rawCommand), Strata, hipfire, and kit (lldash-serve).
 *
 * Returns `{ ok: true, args, config, port, moved }` or `{ ok: false, error }`.
 */
async function resolveServerPort({ engine, args = [], config = {}, isFree, preferred = DEFAULT_OWN_PORT, range = FALLBACK_RANGE } = {}) {
    const argPort = extractPortFlag(args);
    const cfgPort = parsePort(config && config.port);

    if (engine === 'hipfire') {
        const req = argPort ?? cfgPort;
        // Hipfire shim uses --port and runs hipfire itself on --port + 1000; never 8080.
        const picked = await chooseOwnPort({
            requested: req === RESERVED_LANE_PORT ? null : req,
            isFree,
            alsoFree: (p) => isFree(p + 1000),
            preferred: null,
            range,
        });
        if (picked.port == null) {
            return { ok: false, error: `ports ${range[0]}-${range[1]} (and ${range[0] + 1000}-${range[1] + 1000} for hipfire itself) are all in use: name a --port in the command` };
        }
        const nextArgs = (argPort == null || argPort !== picked.port) ? setPortFlag(args, picked.port) : args;
        return { ok: true, args: nextArgs, config: { ...config, port: picked.port, loopback: false }, port: picked.port, moved: picked.moved || argPort === RESERVED_LANE_PORT };
    }

    if (engine === 'kit') {
        const req = cfgPort;
        const picked = await chooseOwnPort({ requested: req, isFree, preferred, range });
        if (picked.port == null) {
            return { ok: false, error: `port ${preferred} and ${range[0]}-${range[1]} are all in use` };
        }
        return { ok: true, args, config: { ...config, port: picked.port, loopback: false }, port: picked.port, moved: picked.moved || req === RESERVED_LANE_PORT };
    }

    if (engine === 'strata') {
        const req = argPort ?? cfgPort ?? 8095;
        const picked = await chooseOwnPort({ requested: req, isFree, preferred, range });
        if (picked.port == null) {
            return { ok: false, error: `port ${req} is taken and ${preferred}, ${range[0]}-${range[1]} are all in use` };
        }
        const needFlag = argPort === RESERVED_LANE_PORT || (picked.port !== req);
        const nextArgs = needFlag ? setPortFlag(args, picked.port) : args;
        return { ok: true, args: nextArgs, config: { ...config, port: picked.port, loopback: false }, port: picked.port, moved: picked.moved || req === RESERVED_LANE_PORT };
    }

    // llama-server (default): never 8080, even when a saved profile's rawCommand includes `--port 8080`.
    const req = argPort ?? cfgPort;
    const picked = await chooseOwnPort({ requested: req, isFree, preferred, range });
    if (picked.port == null) {
        return { ok: false, error: `port ${preferred} and ${range[0]}-${range[1]} are all in use: name a free --port in the command` };
    }
    const nextArgs = (argPort == null || argPort !== picked.port) ? setPortFlag(args, picked.port) : args;
    return { ok: true, args: nextArgs, config: { ...config, port: picked.port, loopback: false }, port: picked.port, moved: picked.moved || argPort === RESERVED_LANE_PORT || cfgPort === RESERVED_LANE_PORT };
}

module.exports = {
    DEFAULT_OWN_PORT,
    RESERVED_LANE_PORT,
    FALLBACK_RANGE,
    extractPortFlag,
    setPortFlag,
    chooseOwnPort,
    resolveServerPort,
};
