'use strict';
// Server-backed storage and HTTP routes for non-private Chatbot sessions (2026-12-10).
// Regular Chatbot sessions sync to ~/.config/ai-dashboard/chatbot/sessions.json so they carry
// across devices (phone, tablet, desktop) and survive browser storage clears.
// Sessions marked `private: true` are never accepted or stored here — they stay strictly in localStorage.
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultFile(home = os.homedir()) {
    return path.join(home, '.config', 'ai-dashboard', 'chatbot', 'sessions.json');
}

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);

function sanitizeMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const out = { ...msg };
    delete out.media;
    delete out.images;
    return out;
}

function sanitizeMessages(messages) {
    if (!Array.isArray(messages)) return [];
    const clean = [];
    for (const m of messages) {
        const s = sanitizeMessage(m);
        if (s) clean.push(s);
    }
    return clean;
}

function sortSessions(list) {
    return [...list].sort((a, b) => {
        const tb = Number(b.updatedAt || b.createdAt || b.id || 0) || 0;
        const ta = Number(a.updatedAt || a.createdAt || a.id || 0) || 0;
        if (tb !== ta) return tb - ta;
        return String(b.id).localeCompare(String(a.id));
    });
}

function createChatbotStore({ file = null, home = os.homedir(), now = Date.now, maxSessions = 200 } = {}) {
    const f = file ? String(file).replace(/^~(?=\/|$)/, home) : defaultFile(home);

    function readAll() {
        try {
            const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
            const list = Array.isArray(raw && raw.sessions) ? raw.sessions : [];
            return list.filter((s) => s && validId(String(s.id || '')) && !s.private && !s.oc)
                .map((s) => ({
                    id: String(s.id),
                    ...(s.title ? { title: String(s.title).slice(0, 200) } : {}),
                    createdAt: Number(s.createdAt) || Number(s.id) || 0,
                    updatedAt: Number(s.updatedAt) || Number(s.createdAt) || Number(s.id) || 0,
                    messages: sanitizeMessages(s.messages),
                }));
        } catch {
            return [];
        }
    }

    function writeAll(list) {
        fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
        const trimmed = sortSessions(list).slice(0, Math.max(1, maxSessions));
        const tmp = `${f}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify({ sessions: trimmed }, null, 1)}\n`, { mode: 0o600 });
        fs.renameSync(tmp, f);
        try { fs.chmodSync(f, 0o600); } catch { /* best effort */ }
        return trimmed;
    }

    function list() {
        return sortSessions(readAll());
    }

    function get(id) {
        if (!validId(String(id || ''))) return null;
        return readAll().find((s) => s.id === id) || null;
    }

    function put(input) {
        if (!input || typeof input !== 'object') {
            const e = new Error('session object required'); e.status = 400; throw e;
        }
        const id = String(input.id || '');
        if (!validId(id)) {
            const e = new Error('invalid session id'); e.status = 400; throw e;
        }
        if (input.private === true) {
            const e = new Error('private sessions cannot be stored on server'); e.status = 400; throw e;
        }
        if (input.oc) {
            const e = new Error('agent sessions use /api/oc/'); e.status = 400; throw e;
        }
        if (!Array.isArray(input.messages)) {
            const e = new Error('messages array required'); e.status = 400; throw e;
        }
        const current = readAll();
        const idx = current.findIndex((s) => s.id === id);
        const existing = idx > -1 ? current[idx] : null;
        const ts = now();
        const createdAt = Number(input.createdAt) || (existing && existing.createdAt) || (Number(id) > 1e11 ? Number(id) : ts);
        const rawUpdated = Number(input.updatedAt);
        const updatedAt = Number.isFinite(rawUpdated) && rawUpdated > 0 ? rawUpdated : ts;
        const entry = {
            id,
            ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim().slice(0, 200) } : {}),
            createdAt,
            updatedAt,
            messages: sanitizeMessages(input.messages),
        };
        if (idx > -1) current[idx] = entry;
        else current.push(entry);
        writeAll(current);
        return entry;
    }

    function remove(id) {
        if (!validId(String(id || ''))) return false;
        const current = readAll();
        const next = current.filter((s) => s.id !== id);
        if (next.length === current.length) return false;
        writeAll(next);
        return true;
    }

    function clear() {
        writeAll([]);
        return true;
    }

    return { list, get, put, remove, clear, file: f };
}

const SESSION_ID_RE = /^\/api\/chatbot\/sessions\/([A-Za-z0-9_-]{1,64})$/;

function createChatbotRoutes({ store, parseBody, crossOrigin = () => false, maxBody = 8 * 1024 * 1024 }) {
    function send(res, status, obj) {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(obj));
    }

    async function handle(req, res) {
        const url = String(req.url || '').split('?')[0];
        if (!url.startsWith('/api/chatbot/')) return false;
        for (const h of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Headers']) {
            res.removeHeader(h);
        }
        if (crossOrigin(req)) { send(res, 403, { error: 'forbidden' }); return true; }
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }

        try {
            if (url === '/api/chatbot/sessions' && req.method === 'GET') {
                send(res, 200, { sessions: store.list() });
                return true;
            }
            if (url === '/api/chatbot/sessions' && req.method === 'DELETE') {
                send(res, 200, { ok: store.clear() });
                return true;
            }
            const m = SESSION_ID_RE.exec(url);
            if (!m) { send(res, 404, { error: 'not found' }); return true; }
            const id = m[1];
            if (req.method === 'GET') {
                const session = store.get(id);
                if (!session) { send(res, 404, { error: 'not found' }); return true; }
                send(res, 200, { session });
                return true;
            }
            if (req.method === 'PUT' || req.method === 'POST') {
                let b = {};
                try { b = JSON.parse((await parseBody(req, maxBody)) || '{}') || {}; } catch {
                    send(res, 400, { error: 'invalid json' });
                    return true;
                }
                const session = store.put({ ...b, id });
                send(res, 200, { session });
                return true;
            }
            if (req.method === 'DELETE') {
                send(res, 200, { ok: store.remove(id) });
                return true;
            }
            send(res, 404, { error: 'not found' });
            return true;
        } catch (e) {
            if (!res.headersSent) send(res, e.status || 400, { error: e.message });
            return true;
        }
    }

    return { handle };
}

module.exports = { createChatbotStore, createChatbotRoutes, defaultFile, validId, sanitizeMessages };
