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

// DOMPurify (Kyle 12-02: vendored, strict) runs after the allowlist, wherever it is loaded (lab and public pages); never
// instead of it: under a DOM it does not support it hands its input back unchanged.
test('DOMPurify is the second stage, with a strict config; an unsupported one is skipped (the allowlist already ran)', () => {
    const seen = [];
    const fake = { isSupported: true, sanitize: (html, cfg) => { seen.push({ html, cfg }); return `[purified]${html}`; } };
    const out = S.render('**b** <img src=x onerror=1>', { parse, marked, purify: fake });
    assert.ok(out.startsWith('[purified]'));
    assert.ok(!/onerror|<img/.test(seen[0].html), 'the allowlist ran first');
    const cfg = seen[0].cfg;
    for (const t of ['script', 'style', 'iframe', 'form', 'svg', 'math', 'object', 'embed']) assert.ok(cfg.FORBID_TAGS.includes(t), t);
    assert.ok(!cfg.ALLOWED_TAGS.includes('img') && !cfg.ALLOWED_TAGS.includes('style'));
    assert.ok(cfg.ALLOWED_ATTR.every((a) => !/^on/.test(a) && a !== 'style' && a !== 'src'));
    assert.strictEqual(cfg.ALLOW_DATA_ATTR, false);
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd']) assert.ok(!cfg.ALLOWED_URI_REGEXP.test(u), u);
    for (const u of ['https://e.x/a', 'http://e.x', 'mailto:a@b.c', '/api/x', '#h', 'rel/path']) assert.ok(cfg.ALLOWED_URI_REGEXP.test(u), u);
    const unsupported = { isSupported: false, sanitize: () => '<script>x</script>' };
    assert.strictEqual(S.render('**b**', { parse, marked, purify: unsupported }), '<p><strong>b</strong></p>\n');
});

test('the vendored DOMPurify is the recorded one (vendor/VENDOR.md: version + sha256), and the lab page loads it before safemd.js', () => {
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');
    const root = path.join(__dirname, '..');
    const note = fs.readFileSync(path.join(root, 'vendor', 'VENDOR.md'), 'utf8');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'vendor', 'purify.min.js'))).digest('hex');
    assert.match(note, /DOMPurify[ |]+3\.4\.18/);
    assert.ok(note.includes(sha), 'the sha256 in the note is the file\'s');
    assert.match(fs.readFileSync(path.join(root, 'vendor', 'purify.min.js'), 'utf8').slice(0, 200), /DOMPurify 3\.4\.18/);
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const iP = html.indexOf('vendor/purify.min.js'), iS = html.indexOf('ui/shared/safemd.js');
    assert.ok(iP > 0 && iP < iS, 'purify before safemd');
});

// Kyle 2026-12-11: GFM single-tilde strikethrough (~foo~) turns prose like "~88-90 t/s and ~49 GiB" or "~/AI and ~/code"
// into erroneous <del> strikeouts. Only double-tilde ~~strikethrough~~ should render <del>.
test('single tildes stay literal prose while double tildes still render strikethrough', () => {
    const out1 = render('~88-90 t/s and ~49 GiB');
    assert.strictEqual(out1, '<p>~88-90 t/s and ~49 GiB</p>\n');
    const out2 = render('~88-90 t/s and ~49 GiB and ~~real strike~~ and `~code~` and https://a.com/~u');
    assert.strictEqual(
        out2,
        '<p>~88-90 t/s and ~49 GiB and <del>real strike</del> and <code>~code~</code> and <a href="https://a.com/~u" rel="noopener noreferrer" target="_blank">https://a.com/~u</a></p>\n'
    );
    const out3 = render('~/AI/foo and ~/code/bar\n\n| a | b |\n|---|---|\n| ~10 | ~20 |\n\n~~x~~ and ~~a ~b~ c~~');
    assert.ok(!out3.includes('<del>/AI/foo'), out3);
    assert.ok(out3.includes('<td>~10</td>') && out3.includes('<td>~20</td>'), out3);
    assert.ok(out3.includes('<del>x</del>') && out3.includes('<del>a ~b~ c</del>'), out3);
});
