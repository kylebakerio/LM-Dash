'use strict';
// The live chat (lib/livechat.js): the agent <-> model conversation from a lane's record-proxy tap. GET /api/livechat
// streams it (?battery=<dir>: that battery's lane; without, the default tap), /api/livechat/status says whether the
// relay is connected. Moved from server4.js 2026-11-26.
const { json } = require('./http');

module.exports = function laneRoutes(ctx, lanes) {
    const battery = (req) => new URL(req.url, 'http://x').searchParams.get('battery');
    ctx.route({ method: 'GET', path: '/api/livechat', handle: (req, res) => { lanes.relayForBattery(battery(req)).attach(req, res); } });
    ctx.route({ method: 'GET', path: '/api/livechat/status', handle: (req, res) => json(res, 200, lanes.relayForBattery(battery(req)).status(), { 'Cache-Control': 'no-store' }) });
};
