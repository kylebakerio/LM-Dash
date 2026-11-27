'use strict';
// The KBIO icon on the posts editor (2026-10-22, Kyle: "let's add a favicon to both sites that has the letters KBIO in a
// 2x2 grid"). The dashboard's side is test/favicon.test.js (split 2026-11-26); the public site, its own repo since
// 2026-11-27, checks its page shell, its editor preview and its copy of the five files there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PLUGIN = path.join(__dirname, '..');
const LINKS = [/<link rel="icon" href="\/favicon\.ico" sizes="16x16 32x32 48x48">/, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/];

test('every HTML entry point of the plugin links them: the posts editor', () => {
    const editor = fs.readFileSync(path.join(PLUGIN, 'ui', 'posts', 'index.html'), 'utf8');
    for (const re of LINKS) assert.match(editor, re, 'ui/posts/index.html');
});
