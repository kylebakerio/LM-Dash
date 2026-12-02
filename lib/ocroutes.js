'use strict';
// The dashboard's opencode chat routes (Kyle 2026-12-01): /api/oc/... on the LAB dashboard (server4.js) only -- the
// public site is a separate server with its own file list and never serves these (test/ocpublic.test.js).
//
//   GET    /api/oc/config                    what the GUI's settings show: lab defaults, thinking levels, the allowed
//                                            roots, the model the chats would use
//   POST   /api/oc/first {text, settings}    a chat's FIRST message in opencode mode. The owner's passphrase
//                                            (lib/ocgate.js) -> {opencode: true, chat} (the message is consumed). Anything
//                                            else -> {plain: true}, nothing opened, nothing said: the page sends the
//                                            message to the model as a plain chat, as it would have without the mode.
//   POST   /api/oc/chats/status {ids}        the chats this page knows (there is no list of all: a chat's id is its key)
//   GET    /api/oc/chats/:id/events          SSE: {type:'lldash.snapshot', chat, state} first, then opencode's events
//   POST   /api/oc/chats/:id/prompt {text, variant}  /abort  /permission {requestId, reply}  /settings {settings}
//   GET    /api/oc/chats/:id/tasks           the task driver's task list for the chat's session
//   DELETE /api/oc/chats/:id                 forget the chat (opencode keeps the session on disk)
//
// SAME ORIGIN ONLY. server4.js answers every route with Access-Control-Allow-Origin: * (and every preflight with 200), so
// any web page Kyle opens could call localhost:3000. These routes drop that header and refuse a request whose Origin is
// not this host, or whose Sec-Fetch-Site says cross-site -- preflights included.
const C = require('./occonfig');
const { GUI_DEFAULTS, detectBackends } = require('./ocsessions');

const ID_RE = /^\/api\/oc\/chats\/([0-9a-f]{32})(?:\/(events|prompt|abort|permission|settings|tasks))?$/;

// A browser says where a request comes from in Sec-Fetch-Site (a header no page script can set): only same-origin (or
// none: typed / bookmarked) passes, whatever Host a proxy forwards (the tunnel may rewrite it). Without it (an older
// browser, curl, dash-cli): an Origin, when sent, must be this host (Host or X-Forwarded-Host).
function crossOrigin(req) {
    const site = req.headers['sec-fetch-site'];
    if (site) return !(site === 'same-origin' || site === 'none');
    const origin = req.headers.origin;
    if (!origin) return false;
    let host;
    try { host = new URL(origin).host; } catch { return true; }
    return host !== req.headers.host && host !== req.headers['x-forwarded-host'];
}

function send(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
}

function createRoutes({ manager, gate, parseBody, target, maxBody = 1024 * 1024, backends = () => detectBackends() }) {
    async function body(req) {
        try { return JSON.parse((await parseBody(req, maxBody)) || '{}') || {}; } catch { return {}; }
    }

    async function handle(req, res) {
        const url = String(req.url || '').split('?')[0];
        if (!url.startsWith('/api/oc/')) return false;
        for (const h of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Headers']) res.removeHeader(h);
        if (crossOrigin(req)) { send(res, 403, { error: 'forbidden' }); return true; }
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
        try {
            if (url === '/api/oc/config' && req.method === 'GET') {
                let model = null, modelError = null;
                try { const t = await target(); model = { model: t.model, ctx: t.ctx, engine: t.engine, port: t.port }; } catch (e) { modelError = e.message; }
                send(res, 200, { backends: backends(), defaults: C.normalizeSettings({}, GUI_DEFAULTS), thinkLevels: ['default', ...C.THINK_LEVELS], permissions: ['allow', 'ask'], agents: C.AGENTS, roots: manager.roots(), model, modelError, driver: `B2 (${C.DRIVER_VERSION})`, prompt: C.PROMPT_KEY, compactionReserve: C.RESERVED });
                return true;
            }
            if (url === '/api/oc/first' && req.method === 'POST') {
                const b = await body(req);
                if (!(await gate.check(typeof b.text === 'string' ? b.text : ''))) { send(res, 200, { plain: true }); return true; }
                const s = b.settings && typeof b.settings === 'object' ? { ...b.settings } : {};
                const dir = s.dir; delete s.dir;
                const backend = s.backend || 'opencode'; delete s.backend;
                try { send(res, 200, { opencode: true, chat: await manager.open(backend === 'opencode' ? { dir, settings: s } : { dir, settings: s, backend }) }); } catch (e) { send(res, 200, { opencode: true, error: e.message }); }
                return true;
            }
            if (url === '/api/oc/chats/status' && req.method === 'POST') {
                const b = await body(req);
                send(res, 200, { chats: manager.statuses(Array.isArray(b.ids) ? b.ids.slice(0, 200) : []) });
                return true;
            }
            const m = ID_RE.exec(url);
            if (!m) { send(res, 404, { error: 'not found' }); return true; }
            const [, id, action] = m;
            const chat = manager.get(id) || await manager.load(id);
            if (!chat) { send(res, 404, { error: 'not found' }); return true; }
            if (!action && req.method === 'DELETE') { send(res, 200, { ok: await manager.close(id) }); return true; }
            if (action === 'events' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
                const unsub = manager.subscribe(id, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
                const ping = setInterval(() => res.write(': ping\n\n'), 15000);
                req.on('close', () => { clearInterval(ping); unsub(); });
                return true;
            }
            if (action === 'tasks' && req.method === 'GET') { send(res, 200, await manager.tasks(id)); return true; }
            if (req.method !== 'POST') { send(res, 404, { error: 'not found' }); return true; }
            const b = await body(req);
            if (action === 'prompt') {
                if (typeof b.text !== 'string' || !b.text.trim()) { send(res, 400, { error: 'text is required' }); return true; }
                await manager.prompt(id, b.text, typeof b.variant === 'string' && b.variant !== 'default' ? b.variant : null);
                send(res, 200, { ok: true });
            } else if (action === 'abort') { await manager.abort(id); send(res, 200, { ok: true }); }
            else if (action === 'permission') { await manager.reply(id, String(b.requestId || ''), String(b.reply || '')); send(res, 200, { ok: true }); }
            else if (action === 'settings') { send(res, 200, { chat: await manager.update(id, b.settings || {}) }); }
            else send(res, 404, { error: 'not found' });
        } catch (e) {
            if (!res.headersSent) send(res, e.status || 400, { error: e.message });
        }
        return true;
    }

    return { handle, crossOrigin };
}

module.exports = { createRoutes, crossOrigin };
