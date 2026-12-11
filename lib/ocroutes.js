'use strict';
// The dashboard's opencode chat routes (Kyle 2026-12-01): /api/oc/... on the LAB dashboard (server4.js) only -- the
// public site is a separate server with its own file list and never serves these (test/ocpublic.test.js).
//
//   GET    /api/oc/chats/:id/config          what the GUI's settings show: lab defaults, thinking levels, the allowed
//                                            roots, the model -- a chat's, behind its cookie (no /api/oc/config: 404
//                                            like any route, gate file or not)
//   GET    /api/oc/status                    are agent chats set up here (agentDirs + opencode), and the steps if not;
//                                            pinned: the pinned chats a plugin offers here, [{key, title}] (2026-12-04)
//   POST   /api/oc/first {text, settings}    a chat's FIRST message in opencode mode. The owner's passphrase
//                                            (lib/ocgate.js) -> {opencode: true, chat} (the message is consumed). Anything
//                                            else -> {plain: true}, nothing opened, nothing said: the page sends the
//                                            message to the model as a plain chat, as it would have without the mode.
//   POST   /api/oc/chats/status {ids}        the chats this page knows (there is no list of all: a chat's id is its key)
//   GET    /api/oc/chats/:id/events          SSE: {type:'lldash.snapshot', chat, state} first, then opencode's events
//                                            (the dashboard's own types keep the lldash. prefix: a wire name, left as it was
//                                            when the project became LM-Dash, 2026-12-08, so older pages and clients still work)
//   POST   /api/oc/chats/:id/prompt {text, variant}  /abort  /permission {requestId, reply}  /settings {settings}
//          /question {requestId, answers: [[...]]} | {requestId, reject: true} (opencode's question tool, 2026-12-07)
//          /queue {id, text} | {id, delete: true}  (a queued message, before it is sent: 409 once it went in)
//          /control {key, value} (a pinned chat's plugin controls)  /backend {backend} (a pinned chat's agent; 2026-12-04)
//   GET    /api/oc/chats/:id/tasks           the task driver's task list for the chat's session
//   DELETE /api/oc/chats/:id                 forget the chat (opencode keeps the session on disk)
//
// OWNER: each chat belongs to the browser that passed the gate (an oc_owner cookie, below); without it a chat is 404.
// NO GATE FILE: every route 404 (open chats too), and a first message is a plain {plain: true} -- as for a miss.
// SAME ORIGIN ONLY. server4.js answers every route with Access-Control-Allow-Origin: * (and every preflight with 200), so
// any web page Kyle opens could call localhost:3000. These routes drop that header and refuse a request whose Origin is
// not this host, or whose Sec-Fetch-Site says cross-site -- preflights included.
const C = require('./occonfig');
const GREETING = 'hi admin.';   // a passphrase match's reply, from the dashboard itself, never a model (Kyle 12-04)
const { GUI_DEFAULTS, createBackendDetector } = require('./ocsessions');
let detector = null;
const backendDetector = () => (detector || (detector = createBackendDetector()));

const ID_RE = /^\/api\/oc\/chats\/([0-9a-f]{32})(?:\/(events|prompt|abort|permission|question|settings|tasks|config|control|backend|queue|rename|exec))?$/;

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

// The client a first-message miss counts against (lib/ocgate.js): the tunnel's visitor when the request came through
// cloudflared on loopback (it sets CF-Connecting-IP), else the socket's address. The header is trusted only from loopback.
function clientOf(req) {
    const raw = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    const loop = raw === '127.0.0.1' || raw === '::1';
    const cf = req.headers && req.headers['cf-connecting-ip'];
    return loop && cf ? String(cf).trim().slice(0, 64) : raw || 'unknown';
}

// THE CHAT'S OWNER (2026-12-02 security review). The browser that passed the gate gets an HttpOnly, SameSite=Strict cookie
// (oc_owner, 32 random bytes; Secure over https); the chat keeps only its sha256. Every call on a chat needs it, a second chat in the same browser reuses it,
// and each use starts its 12 hours again (the manager forgets a chat idle that long). Without it a chat is "not found".
const COOKIE = 'oc_owner';
const COOKIE_MAX_AGE_S = 12 * 60 * 60;
const crypto = require('crypto');
function cookieValue(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,128})`).exec(String((req.headers && req.headers.cookie) || ''));
    return m ? m[1] : null;
}
const ownerHash = (token) => (token ? crypto.createHash('sha256').update(token).digest('hex') : null);
function sameOwner(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
// Secure only over https (the tunnel: cloudflared sets X-Forwarded-Proto and CF-Visitor): on plain http, even localhost,
// a browser may drop a Secure cookie, and the chat it was minted for would 404 at once.
function secureRequest(req) {
    const h = req.headers || {};
    return String(h['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || /"scheme"\s*:\s*"https"/.test(String(h['cf-visitor'] || ''))
        || !!(req.socket && req.socket.encrypted);
}
function ownerCookie(req, token) {
    return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/api/oc/; Max-Age=${COOKIE_MAX_AGE_S}${secureRequest(req) ? '; Secure' : ''}`;
}

// The agent chip's "how to enable" note (lab dashboard only): what is missing, as steps.
function setupStatus(roots, backends) {
    const oc = (backends || []).find((b) => b.id === 'opencode') || {};
    const haveDirs = Array.isArray(roots) && roots.length > 0;
    const haveOc = oc.available !== false;
    if (haveDirs && haveOc) return { enabled: true, hint: null, backends };
    const hint = ['Agent chats are off on this dashboard. To turn them on, on this machine:'];
    if (!haveOc) hint.push('- install opencode (https://opencode.ai), then restart the dashboard');
    if (!haveDirs) hint.push('- add the folders agents may work in to dashboard.config.json, e.g. "agentDirs": ["~/code"], and restart the dashboard');
    hint.push('- set the agent passphrase: lmdash-cli agent-passphrase (or node tools/oc-passphrase.js)');
    hint.push('Steps and what it means for safety: docs/REMOTE-ACCESS-AND-AGENTS.md');
    return { enabled: false, hint, backends };
}

const ODV = require('./ocdevices');
// a remembered device's label: the browser and its system, roughly (never the token)
function deviceLabel(req) {
    const ua = String((req.headers && req.headers['user-agent']) || '');
    const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device';
    const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
    return `${os} ${br}`;
}

function send(res, status, obj, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(obj));
}

// launchInfo: () => {profile, ramGiB: {profile: GiB}, ramFreeGiB}: the default model for agent chats (2026-12-04, Kyle: offer to
// take over a lane or launch a model of choice, with a default) -- saved profile NAMES only, nothing about the passphrase
// devices: lib/ocdevices.js (remembered devices, 2026-12-09); null = none (every reopen asks again, as before)
function createRoutes({ manager, gate, parseBody, target, maxBody = 32 * 1024 * 1024, backends = () => backendDetector().list(), launchInfo = () => null, devices = null }) {
    async function body(req) {
        try { return JSON.parse((await parseBody(req, maxBody)) || '{}') || {}; } catch { return {}; }
    }

    backends();   // find the agent CLIs now, in the background (lib/ocsessions.js createBackendDetector)

    async function handle(req, res) {
        const url = String(req.url || '').split('?')[0];
        if (!url.startsWith('/api/oc/')) return false;
        for (const h of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Headers']) res.removeHeader(h);
        if (crossOrigin(req)) { send(res, 403, { error: 'forbidden' }); return true; }
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
        const token = cookieValue(req);
        const browserOwner = ownerHash(token);
        const devToken = devices && gate.configured() ? ODV.cookieValue(req) : null;
        const dev = devToken ? devices.valid(devToken) : null;
        const sharedOwner = dev && typeof devices.ownerKey === 'function' ? devices.ownerKey() : null;
        const owner = sharedOwner || browserOwner;
        // Whether agent chats are set up here (folders + opencode) and, if not, the steps -- for the page's agent chip. It says
        // nothing about the passphrase, so it answers the same with or without one (2026-12-02).
        if (url === '/api/oc/status' && req.method === 'GET') { send(res, 200, { ...setupStatus(manager.roots(), backends()), ...(manager.info ? manager.info() : {}), pinned: manager.pinnedList ? manager.pinnedList() : [], launch: launchInfo() }); return true; }
        // The gate file is the switch (2026-12-02): without it nothing here answers -- open chats included -- but the first
        // message, which gets the same {plain:true} as any miss.
        if (url !== '/api/oc/first' && !gate.configured()) { send(res, 404, { error: 'not found' }); return true; }
        try {
            if (url === '/api/oc/first' && req.method === 'POST') {
                const b = await body(req);
                const text = typeof b.text === 'string' ? b.text : '';
                // A REMEMBERED DEVICE (lib/ocdevices.js, 2026-12-09, Kyle approved): its first message is a message -- unless it
                // is the phrase anyway (checked without counting a miss; then it is consumed as always, never sent on)
                const devToken = devices && gate.configured() ? ODV.cookieValue(req) : null;
                const dev = devToken ? devices.valid(devToken) : null;
                let remembered = false;
                if (dev) remembered = !(await gate.verify(text));
                else {
                    const r = await gate.attempt(text, clientOf(req));
                    if (r.result === 'busy') { send(res, 503, { error: 'busy, try again' }); return true; }
                    if (r.result === 'later') { send(res, 429, { error: 'try again later' }, { 'Retry-After': String(Math.ceil((r.retryAfterMs || 1000) / 1000)) }); return true; }
                    if (r.result !== 'match') { send(res, 200, { plain: true }); return true; }   // a miss, and no gate file: the same answer
                }
                const s = b.settings && typeof b.settings === 'object' ? { ...b.settings } : {};
                const dir = s.dir; delete s.dir;
                const backend = s.backend || null; delete s.backend;   // a pinned chat with none: its own agent
                // a pinned chat (2026-12-04, a plugin's: the lab manager): its folder is the plugin's, never the browser's
                // (labManager: true = the page before 12-04's pinned chats)
                const pinned = typeof s.pinned === 'string' && s.pinned ? s.pinned : s.labManager === true ? 'lab' : null;
                delete s.pinned; delete s.labManager;
                // a fresh browser cookie on every pass (or shared device ownerKey when remembered devices are enabled)
                const tok = crypto.randomBytes(32).toString('base64url');
                const nextOwner = devices && typeof devices.ownerKey === 'function' ? devices.ownerKey() : ownerHash(tok);
                if (browserOwner && browserOwner !== nextOwner && typeof manager.rebind === 'function') manager.rebind(browserOwner, nextOwner);
                const cookies = [ownerCookie(req, tok)];
                // the phrase matched: this browser is remembered (a fresh device token; an old one of its own is dropped)
                if (devices && !remembered) {
                    if (devToken) devices.revoke(devToken);
                    cookies.push(ODV.cookie(devices.mint(deviceLabel(req)), secureRequest(req)));
                }
                const headers = { 'Set-Cookie': cookies };
                try {
                    const chat = pinned ? await manager.openPinned({ key: pinned, backend, settings: s, owner: nextOwner })
                        : await manager.open({ dir, settings: s, ...(backend && backend !== 'opencode' ? { backend } : {}), owner: nextOwner });
                    if (remembered) {   // the message goes to the chat as its own (no greeting: nothing was entered)
                        const variant = typeof b.variant === 'string' && b.variant && b.variant !== 'default' ? b.variant : null;
                        await manager.prompt(chat.id, text, variant);
                        send(res, 200, { opencode: true, chat }, headers);
                    } else send(res, 200, { opencode: true, greeting: GREETING, chat }, headers);   // Kyle 12-04: "hi admin."
                } catch (e) { send(res, 200, { opencode: true, ...(remembered ? {} : { greeting: GREETING }), error: e.message }, headers); }
                return true;
            }
            // "Forget this device" (the chat's settings menu): this browser is no longer remembered
            if (url === '/api/oc/device/forget' && req.method === 'POST') {
                const t = devices ? ODV.cookieValue(req) : null;
                if (t) devices.revoke(t);
                send(res, 200, { ok: true }, { 'Set-Cookie': ODV.cookie(null, secureRequest(req)) });
                return true;
            }
            if (url === '/api/oc/chats/status' && req.method === 'POST') {
                const b = await body(req);
                const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200) : [];
                const wantOwned = b.owned === true && typeof manager.ownedStatuses === 'function';
                if (wantOwned && sharedOwner && browserOwner && browserOwner !== sharedOwner && typeof manager.rebind === 'function') manager.rebind(browserOwner, sharedOwner);
                const list = !owner ? [] : (wantOwned ? manager.ownedStatuses(owner, ids) : manager.statuses(ids, owner));
                const hdrs = wantOwned && list.length && token ? { 'Set-Cookie': ownerCookie(req, token) } : {};
                send(res, 200, { chats: list }, hdrs);
                return true;
            }
            const m = ID_RE.exec(url);
            if (!m) { send(res, 404, { error: 'not found' }); return true; }
            const [, id, action] = m;
            const chat = owner ? (manager.get(id) || await manager.load(id)) : null;
            if (chat && sharedOwner && !sameOwner(chat.owner, sharedOwner) && browserOwner && sameOwner(chat.owner, browserOwner) && typeof manager.rebind === 'function') manager.rebind(browserOwner, sharedOwner);
            if (!chat || !sameOwner(chat.owner, owner)) { send(res, 404, { error: 'not found' }); return true; }
            const refresh = token ? { 'Set-Cookie': ownerCookie(req, token) } : {};
            if (!action && req.method === 'DELETE') { send(res, 200, { ok: await manager.close(id) }, refresh); return true; }
            if (action === 'events' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...refresh });
                const unsub = manager.subscribe(id, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
                const ping = setInterval(() => res.write(': ping\n\n'), 15000);
                req.on('close', () => { clearInterval(ping); unsub(); });
                return true;
            }
            if (action === 'tasks' && req.method === 'GET') { send(res, 200, await manager.tasks(id), refresh); return true; }
            // what the settings show (defaults, roots, the model, the agents): a chat's, behind its cookie -- there is no
            // /api/oc/config, so nothing outside a chat says whether agent chats exist here
            if (action === 'config' && req.method === 'GET') {
                let model = null, modelError = null;
                try { const t = await target(); model = { model: t.model, ctx: t.ctx, engine: t.engine, port: t.port }; } catch (e) { modelError = e.message; }
                const info = manager.info ? manager.info() : {};
                send(res, 200, { backends: backends(), defaults: info.defaults || C.normalizeSettings({}, GUI_DEFAULTS), ...(info.modes ? { modes: info.modes } : {}), thinkLevels: ['default', ...C.THINK_LEVELS], permissions: ['allow', 'ask'], agents: C.AGENTS, roots: manager.roots(), model, modelError, driver: info.driver || null, prompt: info.prompt || null, compactionReserve: C.RESERVED }, refresh);
                return true;
            }
            if (req.method !== 'POST') { send(res, 404, { error: 'not found' }); return true; }
            const b = await body(req);
            if (action === 'prompt') {
                if (typeof b.text !== 'string' || !b.text.trim()) { send(res, 400, { error: 'text is required' }); return true; }
                // images (12-04): the composer's attached pictures [{dataUrl}], for a backend that takes them (Claude Code)
                const images = Array.isArray(b.images) ? b.images.filter((x) => x && typeof x.dataUrl === 'string' && x.dataUrl.startsWith('data:image/')).slice(0, 10).map((x) => ({ dataUrl: x.dataUrl })) : [];
                const o = { ...(images.length ? { images } : {}), ...(b.interrupt === true ? { interrupt: true } : {}), ...(b.later === true ? { later: true } : {}) };   // later: "Leave for check-in" (12-08)   // interrupt: "Send now" stops the running turn first
                const pr = await manager.prompt(id, b.text, typeof b.variant === 'string' && b.variant !== 'default' ? b.variant : null, o);
                send(res, 200, { ok: true, ...(pr && typeof pr === 'object' ? pr : {}) }, refresh);
            } else if (action === 'abort') { await manager.abort(id, { owner: true, why: b.sendNow === true ? 'send-now' : null }); send(res, 200, { ok: true }, refresh); }   // sendNow: a queued message's Send now (12-09)
            else if (action === 'permission') { await manager.reply(id, String(b.requestId || ''), String(b.reply || '')); send(res, 200, { ok: true }, refresh); }
            // opencode's question tool (2026-12-07): {requestId, answers: [[label or typed text], ...]} or {requestId, reject: true}
            else if (action === 'question') {
                const rq = typeof b.requestId === 'string' ? b.requestId : '';
                if (!/^[\w-]{1,80}$/.test(rq)) { send(res, 400, { error: 'which question?' }); return true; }
                if (b.reject === true) await manager.rejectQuestion(id, rq);
                else await manager.answerQuestion(id, rq, b.answers);
                send(res, 200, { ok: true }, refresh);
            }
            else if (action === 'settings') { send(res, 200, { chat: await manager.update(id, b.settings || {}) }, refresh); }
            else if (action === 'rename') { send(res, 200, { chat: await manager.rename(id, b.title) }, refresh); }
            else if (action === 'exec') {
                if (typeof manager.exec !== 'function') { send(res, 404, { error: 'not found' }); return true; }
                const r = await manager.exec(id, b.command, { timeoutMs: b.timeoutMs });
                send(res, 200, r, refresh);
            }
            // a pinned chat's own controls (the plugin's) and its agent (the same chat and history on another backend)
            else if (action === 'control') { send(res, 200, { chat: await manager.control(id, String(b.key || ''), b.value) }, refresh); }
            else if (action === 'backend') { send(res, 200, { chat: await manager.switchBackend(id, String(b.backend || '')) }, refresh); }
            // a queued message (2026-12-07): {id, text} changes its text, {id, delete: true} takes it out -- before it is sent
            else if (action === 'queue') {
                const qid = typeof b.id === 'string' ? b.id : '';
                if (!/^[0-9a-f]{12}$/.test(qid)) { send(res, 400, { error: 'which queued message?' }); return true; }
                const queued = b.delete === true ? await manager.removeQueued(id, qid) : await manager.editQueued(id, qid, typeof b.text === 'string' ? b.text : '');
                send(res, 200, { queued }, refresh);
            }
            else send(res, 404, { error: 'not found' });
        } catch (e) {
            if (!res.headersSent) send(res, e.status || 400, { error: e.message });
        }
        return true;
    }

    return { handle, crossOrigin };
}

module.exports = { createRoutes, crossOrigin, clientOf, ownerHash, setupStatus };
