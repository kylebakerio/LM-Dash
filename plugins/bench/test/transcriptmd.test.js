'use strict';
// Transcript and task-prompt markdown (ui/benchmarks/transcript.js md, 2026-12-02): through the dashboard's sanitizer
// (ui/shared/safemd.js, then DOMPurify) on the lab page AND the public site -- coreglobals.js loads both there from
// /ui/shared/ and /vendor/ -- so the public view keeps its formatting (it showed escaped text for a day) and an XSS in a
// task's text stays text. A page as the public site builds it: linkedom, marked, the sanitizer as globals.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML, DOMParser } = require('linkedom');

const DASH = path.join(__dirname, '..', '..', '..');

async function page() {
    const { window } = parseHTML('<!doctype html><html><body></body></html>');
    globalThis.window = window;
    globalThis.DOMParser = DOMParser;
    globalThis.marked = require(path.join(DASH, 'vendor', 'marked.min.js'));
    require(path.join(DASH, 'ui', 'shared', 'safemd.js'));   // sets globalThis.SafeMarkdown (window.SafeMarkdown below)
    window.SafeMarkdown = globalThis.SafeMarkdown;
    return import('../ui/benchmarks/transcript.js');
}

test('the public view renders a task prompt\'s markdown: headings, lists, code, tables, links', async () => {
    const { md } = await page();
    const out = md('# Task\n\nDo **this**:\n\n1. one\n2. two\n\n- a\n- b\n\n```py\nprint("x")\n```\n\n| k | v |\n|---|---|\n| a | 1 |\n\nSee [docs](https://example.com/docs).');
    for (const t of ['<h1>Task</h1>', '<strong>this</strong>', '<ol>', '<li>one</li>', '<ul>', '<code class="language-py">print("x")', '<table>', '<th>k</th>', '<td>1</td>'])
        assert.ok(out.includes(t), `${t} in ${out}`);
    assert.match(out, /<a href="https:\/\/example\.com\/docs" rel="noopener noreferrer" target="_blank">docs<\/a>/);
    assert.doesNotMatch(out, /<pre class="whitespace-pre-wrap">/, 'formatted, not the escaped fallback');
});

test('an XSS in a task\'s text stays text on the public view too', async () => {
    const { md } = await page();
    const out = md('x <img src=x onerror="alert(1)"> [j](javascript:alert(1)) <svg onload="alert(1)"></svg> <script>alert(1)</script> <a href="data:text/html,x">d</a>');
    assert.ok(!/<img|<svg|<script|onerror|onload|javascript:|data:/i.test(out), out);
});

test('coreglobals.js loads the sanitizer and DOMPurify on a page without them (the public site), optional either way', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'ui', 'benchmarks', 'coreglobals.js'), 'utf8');
    assert.match(src, /try \{ await import\('\.\.\/\.\.\/vendor\/purify\.min\.js'\); \} catch/);
    assert.match(src, /try \{ await import\('\.\.\/shared\/safemd\.js'\); \} catch/);
    assert.ok(src.indexOf("vendor/purify.min.js") < src.indexOf("shared/safemd.js"), 'DOMPurify first, so safemd finds it');
});
