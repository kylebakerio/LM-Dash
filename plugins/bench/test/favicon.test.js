'use strict';
// The KBIO icon on the public site and the posts editor (2026-10-22, Kyle: "let's add a favicon to both sites that has
// the letters KBIO in a 2x2 grid"): public/assets/ holds the same five files as the dashboard's own dir, served from
// public/server.js's allowlist at the root. The dashboard's side is test/favicon.test.js (split 2026-11-26).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dash } = require('./dash');   // the LL-Dash checkout under test

const PLUGIN = path.join(__dirname, '..');
const ICONS = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];
const LINKS = [/<link rel="icon" href="\/favicon\.ico" sizes="16x16 32x32 48x48">/, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/];

test('the public site carries the same five files as the dashboard, byte for byte', () => {
    for (const f of ICONS) assert.ok(fs.readFileSync(dash(f)).equals(fs.readFileSync(path.join(PLUGIN, 'public', 'assets', f))), f);
});

test('every HTML entry point of the plugin links them: the posts editor, the public page shell, the editor preview', async () => {
    const editor = fs.readFileSync(path.join(PLUGIN, 'ui', 'posts', 'index.html'), 'utf8');
    for (const re of LINKS) assert.match(editor, re, 'ui/posts/index.html');
    const posts = require('../public/posts');
    const shell = await posts.shell({ path: '/' });
    for (const re of LINKS) assert.match(shell, re, 'the public page shell (every section, post and the 404)');
    for (const re of LINKS) assert.match(posts.previewHtml({ title: 't', date: '', tags: [], body: 'x', draft: true }), re, 'the editor preview');
});

test('the public site answers a plain /favicon.ico from its allowlist', () => {
    const pub = fs.readFileSync(path.join(PLUGIN, 'public', 'server.js'), 'utf8');
    assert.match(pub, /const SITE_ICONS = \['favicon\.ico', 'favicon\.svg', 'apple-touch-icon\.png', 'icon-192\.png', 'icon-512\.png'\]/);
    assert.match(pub, /\.\.\.SITE_ICONS\.map\(\(f\) => \['\/' \+ f, path\.join\(SITE, 'assets', f\)\]\)/);
    assert.match(pub, /'\.ico': 'image\/x-icon', '\.png': 'image\/png', '\.svg': 'image\/svg\+xml'/);
    assert.deepEqual(require('../public/staticsite').ICON_FILES.map(([n]) => n), ICONS, 'the static build writes them at its root');
});
