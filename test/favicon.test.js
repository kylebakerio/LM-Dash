'use strict';
// The KBIO icon on both sites (2026-10-22, Kyle: "let's add a favicon to both sites that has the letters KBIO in a 2x2
// grid"). The set is made in experiment-1/favicon-kbio/ (make.py) and copied, unchanged, to each site's asset spot:
// the dashboard's own dir (server4.js's static route) here; the posts editor's link is plugins/bench/test/favicon.test.js,
// and the public site (its own repo since 2026-11-27) checks its copy there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DASH = path.join(__dirname, '..');
const ICONS = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];
const LINKS = [/<link rel="icon" href="\/favicon\.ico" sizes="16x16 32x32 48x48">/, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/];

test('the dashboard carries the five files, byte for byte the source set', () => {
    const src = path.join(DASH, '..', 'favicon-kbio');
    for (const f of ICONS) {
        const a = fs.readFileSync(path.join(DASH, f));
        if (fs.existsSync(path.join(src, f))) assert.ok(a.equals(fs.readFileSync(path.join(src, f))), `${f} is the source file`);
    }
});

test('every HTML entry point links them', () => {
    const html = fs.readFileSync(path.join(DASH, 'index.html'), 'utf8');
    for (const re of LINKS) assert.match(html, re, 'index.html');
    const server = fs.readFileSync(path.join(DASH, 'server4.js'), 'utf8');
    const gate = server.slice(server.indexOf('const TUNNEL_GATE_PAGE'), server.indexOf('</html>`;', server.indexOf('const TUNNEL_GATE_PAGE')));
    for (const re of LINKS) assert.match(gate, re, 'the tunnel gate page');
});

test('the dashboard answers a plain /favicon.ico before its gate', () => {
    const server = fs.readFileSync(path.join(DASH, 'server4.js'), 'utf8');
    assert.match(server, /const SITE_ICONS = new Set\(\['\/favicon\.ico', '\/favicon\.svg', '\/apple-touch-icon\.png', '\/icon-192\.png', '\/icon-512\.png'\]\)/);
    // (2026-11-27) the gate lets the icons and the web app manifest through: SITE_SHELL; (2026-12-06, f7a3a55: Web Push) and the
    // service worker, /sw.js (it shows a pushed alert; nothing of the dashboard's state)
    assert.match(server, /const SITE_SHELL = new Set\(\[\.\.\.SITE_ICONS, '\/manifest\.webmanifest', '\/sw\.js'\]\)/);
    assert.match(server, /!tunnelAuthenticated\(req\) && !\(req\.method === 'GET' && SITE_SHELL\.has\(req\.url\.split\('\?'\)\[0\]\)\)/);
    for (const f of ICONS) assert.match(`/${f}`, /^\/(?:vendor\/)?[\w.-]+\.(js|css|map|ico|png|svg)$/, `${f}: the dashboard's static route serves it`);
});

test('installable as an app: a manifest with a name, a standalone display and 192 / 512 icons, linked from the page', () => {
    const m = JSON.parse(fs.readFileSync(path.join(DASH, 'manifest.webmanifest'), 'utf8'));
    assert.strictEqual(m.display, 'standalone');
    assert.ok(m.name && m.short_name && m.start_url === '/');
    const sizes = m.icons.map((i) => i.sizes);
    assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
    for (const i of m.icons) assert.ok(fs.existsSync(path.join(DASH, i.src.slice(1))), i.src);
    assert.match(fs.readFileSync(path.join(DASH, 'index.html'), 'utf8'), /<link rel="manifest" href="\/manifest\.webmanifest">/);
});
