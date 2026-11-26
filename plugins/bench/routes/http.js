'use strict';
// Small answers shared by the plugin's routes.
const json = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); return res.end(JSON.stringify(obj)); };
const html = (res, code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(text); };
// The request body as JSON; `fallback` when it is not JSON (null by default)
async function bodyJson(ctx, req, { max, fallback = null } = {}) {
    try { return JSON.parse(await ctx.parseBody(req, max)); } catch { return fallback; }
}
module.exports = { json, html, bodyJson };
