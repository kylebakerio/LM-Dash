'use strict';
// The lab manager's questions for Kyle (2026-12-04, lib/labmanager.js): its queue tool (sweeps/lab-manager/bin/labq)
// asks here for what the lab's rules hold back (a cloud run, a pass 2-3 release, a BACKBURNER release, any queue change
// with yolo off). The question is shown in the lab manager chat as Allow / Deny; only the chat's owner answers it, through
// the chat's own route (behind its cookie): nothing reachable here can answer one.
//   POST /api/lab-manager/ask {title, detail, timeoutMin}   -> {id}
//   GET  /api/lab-manager/ask?id=<id>                        -> {state: pending | once | always | reject | timeout | error}
//   GET  /api/lab-manager/mode                               -> {enabled, yolo}
const { json, bodyJson } = require('./http');

module.exports = function labManagerRoutes(ctx, lm) {
    const noStore = { 'Cache-Control': 'no-store' };
    ctx.route({ method: 'POST', path: '/api/lab-manager/ask', handle: async (req, res) => {
        const b = await bodyJson(ctx, req, { fallback: {} }) || {};
        if (typeof b.title !== 'string' || !b.title.trim()) return json(res, 400, { error: 'title is required' }, noStore);
        const mins = Math.min(Math.max(Number(b.timeoutMin) || 30, 1), 240);
        return json(res, 200, { id: lm.ask({ title: b.title.slice(0, 300), detail: String(b.detail || '').slice(0, 2000), timeoutMs: mins * 60000 }) }, noStore);
    } });
    ctx.route({ method: 'GET', path: '/api/lab-manager/ask', handle: (req, res) => {
        const a = lm.answer(new URL(req.url, 'http://x').searchParams.get('id') || '');
        return a ? json(res, 200, { state: a.state, error: a.error || null }, noStore) : json(res, 404, { error: 'no such question' }, noStore);
    } });
    ctx.route({ method: 'GET', path: '/api/lab-manager/mode', handle: (req, res) => json(res, 200, { enabled: lm.enabled(), yolo: lm.yolo() }, noStore) });
    // the Lab manager's local model now (12-09): through the take-over -- a running test pauses for continuance, never a
    // forced card. -> {ok, note} | {ok: false, reason}
    ctx.route({ method: 'POST', path: '/api/lab-manager/local', handle: async (req, res) => json(res, 200, await lm.startLocal(), noStore) });
    // the Lanes list's "Return to the tests" (12-09): the Lab manager's hold on a lane ends now -> {ok, note} | {ok: false, reason}
    ctx.route({ method: 'POST', path: '/api/lab-manager/return', handle: async (req, res) => json(res, 200, lm.returnLane(), noStore) });
    ctx.route({ method: 'POST', path: '/api/lab-manager/notify', handle: async (req, res) => {
        const b = await bodyJson(ctx, req, { fallback: {} }) || {};
        if (typeof b.title !== 'string' || !b.title.trim()) return json(res, 400, { error: 'title is required' }, noStore);
        const r = await lm.notify({
            title: b.title.trim().slice(0, 160),
            body: String(b.body || '').trim().slice(0, 1000),
            urgency: ['very-low', 'low', 'normal', 'high'].includes(b.urgency) ? b.urgency : 'normal',
            tag: typeof b.tag === 'string' && b.tag.trim() ? b.tag.trim().slice(0, 80) : 'lmdash-lab',
            url: typeof b.url === 'string' && b.url.startsWith('/') ? b.url.slice(0, 300) : '/#chat',
            requireInteraction: !!b.requireInteraction || b.urgency === 'high',
        });
        return json(res, 200, r, noStore);
    } });
};
