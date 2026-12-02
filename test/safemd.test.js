'use strict';
// Model answers as markdown, safely (ui/shared/safemd.js, 2026-12-02 security review). The chat put marked.parse output
// straight into innerHTML: an answer (or a page the model fetched and quoted) holding <img onerror>, a javascript: link
// or an <svg onload> ran script in the dashboard's origin -- which can drive the agent chats. marked's HTML is now parsed
// in an inert document and rebuilt from an explicit tag + attribute allowlist.
const test = require('node:test');
const assert = require('node:assert');
const { DOMParser } = require('linkedom');
const S = require('../ui/shared/safemd.js');
const marked = require('../vendor/marked.min.js');

const parse = (html) => new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html');
const clean = (html) => S.sanitize(html, { parse });
const render = (md) => S.render(md, { parse, marked });

test('script-bearing HTML in an answer comes out inert', () => {
    const cases = [
        '<img src=x onerror="alert(1)">',
        '<svg onload="alert(1)"><circle/></svg>',
        '<script>alert(1)</script>',
        '<iframe src="https://evil.example"></iframe>',
        '<style>body{display:none}</style>',
        '<a href="javascript:alert(1)">x</a>',
        '<a href="JaVaScRiPt:alert(1)">x</a>',
        '<a href=" java\tscript:alert(1)">x</a>',
        '<a href="data:text/html,<script>alert(1)</script>">x</a>',
        '<a href="vbscript:msgbox(1)">x</a>',
        '<p onclick="alert(1)" style="x">p</p>',
        '<math><mi xlink:href="javascript:alert(1)">m</mi></math>',
        '<form action="/api/stop"><button>go</button></form>',
        '<object data="x.swf"></object><embed src="x">',
        '<details open ontoggle="alert(1)">d</details>',
    ];
    for (const c of cases) {
        const out = clean(c);
        assert.ok(!/<(script|svg|iframe|style|img|math|form|button|object|embed|details)\b/i.test(out), `${c} -> ${out}`);
        assert.ok(!/\son\w+\s*=/i.test(out), `${c} -> ${out}`);
        assert.ok(!/javascript:|vbscript:|data:/i.test(out.replace(/>[^<]*</g, '><')), `${c} -> ${out}`);
        assert.ok(!/\sstyle=/i.test(out), `${c} -> ${out}`);
    }
});

test('ordinary markdown keeps its shape: headings, emphasis, code with its language, lists, tables, safe links, quotes', () => {
    const out = render('# Title\n\nsome **bold** and *it* and `code`\n\n```js\nconst a = "<b>";\n```\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quoted\n\n[site](https://example.com/x?a=1&b=2) [rel](/api/x) [mail](mailto:a@b.c)');
    for (const t of ['<h1>Title</h1>', '<strong>bold</strong>', '<em>it</em>', '<code>code</code>', '<code class="language-js">const a = "&lt;b&gt;";', '<li>one</li>', '<table>', '<td>1</td>', '<blockquote>']) assert.ok(out.includes(t), `${t} in ${out}`);
    assert.match(out, /<a href="https:\/\/example\.com\/x\?a=1&amp;b=2" rel="noopener noreferrer" target="_blank">site<\/a>/);
    assert.match(out, /<a href="\/api\/x"[^>]*>rel<\/a>/);
    assert.match(out, /<a href="mailto:a@b\.c"[^>]*>mail<\/a>/);
});

test('an image becomes its alt text (no request leaves for an answer\'s image), and text is escaped', () => {
    assert.strictEqual(clean('<p>see <img src="https://t.example/p.png" alt="a chart"></p>'), '<p>see a chart</p>');
    assert.strictEqual(clean('a &lt;b&gt; &amp; "q"'), 'a &lt;b&gt; &amp; "q"');
});

test('script.js and the bench transcripts never hand marked output to innerHTML raw', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    for (const f of ['script.js', 'plugins/bench/ui/benchmarks/transcript.js']) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        const raw = src.split('\n').filter((l) => /marked\.parse\(/.test(l) && !/SafeMarkdown/.test(l));
        assert.deepStrictEqual(raw, [], f);
    }
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.ok(html.indexOf('ui/shared/safemd.js') > 0 && html.indexOf('ui/shared/safemd.js') < html.indexOf('src="./script.js"'), 'loaded before script.js');
});
