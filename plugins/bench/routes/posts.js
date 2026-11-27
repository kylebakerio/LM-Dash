'use strict';
// The lab blog's editor (2026-10-02), behind the dashboard's gate; the public site only ever reads published posts.
// Moved from server4.js (2026-11-26). GET /posts (the editor page), /api/posts/list, /api/posts/get?slug=,
// POST /api/posts/save, POST /api/posts/preview. The home page's copy (pages/home.md in the same repo) goes through
// the same routes: `home` in the list, /api/posts/get?page=home, and `page: 'home'` in the body of save and preview.
const fs = require('fs/promises');
const path = require('path');
const { json, html, bodyJson } = require('./http');

module.exports = function postsRoutes(ctx) {
    const postsRepo = require('../lib/postsrepo');
    // The preview renders the unsaved post as the public site will show it, with the site's own renderer: its posts.js,
    // in the site's folder (dashboard.config.json `publicSiteDir`, the same setting as public/sitedir.js; the site left
    // this plugin for a repo of its own, 2026-11-27). No site configured: the preview says so.
    const render = () => {
        let dir = ((ctx.config && ctx.config()) || {}).publicSiteDir || process.env.PUBLIC_SITE_DIR;
        if (!dir || typeof dir !== 'string') return null;
        if (dir.startsWith('~/')) dir = path.join(require('os').homedir(), dir.slice(2));
        try { return require(path.join(path.resolve(dir), 'posts.js')); } catch { return null; }
    };
    const noSite = (res) => html(res, 200, '<!doctype html><meta charset="utf-8"><p style="font-family:sans-serif;color:#888">No preview: the public site is not configured (dashboard.config.json "publicSiteDir").</p>');
    const noStore = { 'Cache-Control': 'no-store' };

    const editor = async (req, res) => {
        try { return html(res, 200, await fs.readFile(path.join(__dirname, '..', 'ui', 'posts', 'index.html'), 'utf-8')); }
        catch { res.writeHead(404); return res.end('editor missing'); }
    };
    ctx.route({ method: 'GET', path: '/posts', handle: editor });
    ctx.route({ method: 'GET', path: '/posts/', handle: editor });

    ctx.route({ method: 'GET', path: '/api/posts/list', handle: async (req, res) => {
        const home = await postsRepo.getHome();
        return json(res, 200, { repo: postsRepo.REPO, posts: await postsRepo.listAll(), home: { title: home.title, updatedAt: home.updatedAt, exists: home.exists, builtin: home.builtin } }, noStore);
    } });
    ctx.route({ method: 'GET', path: '/api/posts/get', handle: async (req, res) => {
        const q = new URLSearchParams(String(req.url).split('?')[1] || '');
        const post = q.get('page') === 'home' ? await postsRepo.getHome() : await postsRepo.get(q.get('slug'));
        return json(res, post ? 200 : 404, post || { error: 'no such post' }, noStore);
    } });
    ctx.route({ method: 'POST', path: '/api/posts/save', handle: async (req, res) => {
        const body = await bodyJson(ctx, req);
        try {
            if (!body) throw new Error('bad JSON');
            return json(res, 200, await postsRepo.save(body));
        } catch (e) { return json(res, 400, { error: e.message }); }
    } });
    // unsaved editor content, rendered as the public site will show it
    ctx.route({ method: 'POST', path: '/api/posts/preview', handle: async (req, res) => {
        const body = await bodyJson(ctx, req, { fallback: {} }) || {};
        const site = render();
        if (!site) return noSite(res);
        if (body.page === 'home') return html(res, 200, site.homePreviewHtml({ title: body.title, kicker: typeof body.kicker === 'string' ? body.kicker : '', body: body.body }));
        const tags = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(',').map((x) => x.trim()).filter(Boolean);
        return html(res, 200, site.previewHtml({ slug: String(body.slug || ''), title: body.title || '(untitled)', date: body.date || '', tags, body: body.body || '', draft: body.draft !== false }));
    } });
};
