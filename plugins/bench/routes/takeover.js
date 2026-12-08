'use strict';
// Taking a lane's card for Chat (lib/takeover.js, 2026-11-27). The Chat tab reaches these through the actions on the
// lane records it lists (the core's launch.lanes hook; docs/plugins.md "Lane actions"):
//   GET  /api/lanes/takeover/plan?lane=L[&force=1]   what a take-over would do, in words (read-only)
//   POST /api/lanes/takeover      {lane, force}       pause + hold its cards, stop its item; the continuation is queued
//                                                      once it has stopped
//   POST /api/lanes/takeover/attach {lane}            Chat uses the engine the lane's item left running (no reload)
//   POST /api/lanes/takeover/free   {lane}            stop that engine, so the card takes a model of one's own
//   GET  /api/lanes/takeover/launch?lane=L            (a runner that keeps no engine) the command and env "Load in
//                                                      Chat" sends /api/start
//   POST /api/lanes/giveback      {lane}              unpause it and let its cards go (only a lane still held for Chat)
//   POST /api/lanes/takeover/presence {}              Kyle is on the Chat page (sent only after a real interaction there,
//                                                      at most once a minute): counts as use of every card held for Chat
//                                                      -> {ok, lanes: [{lane, giveBackAt}]}
//   POST /api/lanes/takeover/keep {lane}              "Keep 30 more min": the give-back 30 minutes later, at most 3 h
//                                                      ahead -> {ok, lane, giveBackAt, capped} | 409 {ok: false, reason}
//   GET  /api/lanes/takeover                          the take-overs as kept (state file)
// The two that move the give-back are POST only: nothing that merely follows a link may hold a card.
const { json, bodyJson } = require('./http');

module.exports = function takeoverRoutes(ctx, takeover) {
    const noStore = { 'Cache-Control': 'no-store' };
    const q = (req) => new URL(req.url, 'http://x').searchParams;
    const fail = (res, err) => json(res, 500, { ok: false, error: err.message }, noStore);
    ctx.route({ method: 'GET', path: '/api/lanes/takeover', handle: (req, res) => json(res, 200, takeover.state(), noStore) });
    ctx.route({ method: 'GET', path: '/api/lanes/takeover/plan', handle: async (req, res) => {
        try { const s = q(req); return json(res, 200, await takeover.plan(s.get('lane'), { force: s.get('force') === '1' }), noStore); } catch (err) { return fail(res, err); }
    } });
    ctx.route({ method: 'POST', path: '/api/lanes/takeover', handle: async (req, res) => {
        const b = await bodyJson(ctx, req, { fallback: {} }) || {};
        if (!b.lane) return json(res, 400, { ok: false, error: 'lane is required' }, noStore);
        try { const r = await takeover.start(String(b.lane), { force: !!b.force }); return json(res, r.ok ? 200 : 409, r, noStore); } catch (err) { return fail(res, err); }
    } });
    ctx.route({ method: 'GET', path: '/api/lanes/takeover/launch', handle: async (req, res) => {
        try { const r = await takeover.launch(q(req).get('lane')); return json(res, r.ok ? 200 : 409, r, noStore); } catch (err) { return fail(res, err); }
    } });
    // Chat on the engine the lane left running (no reload); stopping that engine to load one's own
    for (const [p, fn] of [['/api/lanes/takeover/attach', (lane) => takeover.attach(lane)], ['/api/lanes/takeover/free', (lane) => takeover.free(lane)]]) {
        ctx.route({ method: 'POST', path: p, handle: async (req, res) => {
            const b = await bodyJson(ctx, req, { fallback: {} }) || {};
            if (!b.lane) return json(res, 400, { ok: false, error: 'lane is required' }, noStore);
            try { const r = await fn(String(b.lane)); return json(res, r.ok ? 200 : 409, r, noStore); } catch (err) { return fail(res, err); }
        } });
    }
    ctx.route({ method: 'POST', path: '/api/lanes/takeover/presence', handle: async (req, res) => {
        await bodyJson(ctx, req, { fallback: {} });   // nothing in it is read: the time is the server's own
        try { return json(res, 200, takeover.presence(), noStore); } catch (err) { return fail(res, err); }
    } });
    ctx.route({ method: 'POST', path: '/api/lanes/takeover/keep', handle: async (req, res) => {
        const b = await bodyJson(ctx, req, { fallback: {} }) || {};
        if (!b.lane) return json(res, 400, { ok: false, error: 'lane is required' }, noStore);
        try { const r = takeover.keep(String(b.lane)); return json(res, r.ok ? 200 : 409, r, noStore); } catch (err) { return fail(res, err); }
    } });
    ctx.route({ method: 'POST', path: '/api/lanes/giveback', handle: async (req, res) => {
        const b = await bodyJson(ctx, req, { fallback: {} }) || {};
        if (!b.lane) return json(res, 400, { ok: false, error: 'lane is required' }, noStore);
        try { const r = await takeover.handBack(String(b.lane), { stopModel: b.stopModel !== false }); return json(res, r.ok ? 200 : 409, r, noStore); } catch (err) { return fail(res, err); }
    } });
};
