// Who wrote the posts (2026-11-20, Kyle: "make the 'writings' sections clear that it's summaries I've commissioned you
// to write"). The posts are written by Claude on Kyle's commission, so every post page carries that byline, and the two
// post lists (the home page's latest posts, the Writing page) say so above the list. A post Kyle wrote himself is named
// in public/site.config.json `postsWrittenByKyle` (a slug list outside the posts repo: the editor's save writes only
// its own front-matter fields, so a per-post key would be dropped on the next save); its page says so instead, and the
// lists mark it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byline-'));
process.env.POSTS_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const post = (title) => `---\ntitle: "${title}"\ndate: "2026-10-01"\ntags: ["a"]\nsummary: "s"\ndraft: false\n---\n\nbody\n`;
fs.writeFileSync(path.join(dir, 'live-post.md'), post('Live one'));
fs.writeFileSync(path.join(dir, 'what-this-is.md'), post('Why?'));
const posts = require('../public/posts');
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CLAUDE = /<div class="post-byline">Written by Claude \(Anthropic(?:'|&#39;)s AI model\), commissioned by Kyle\.<\/div>/;
const KYLE = /<div class="post-byline">Written by Kyle\.<\/div>/;

test('byline: a post is credited to Claude on Kyle\'s commission unless the site config names it as Kyle\'s own', () => {
    const cfg = { postsWrittenByKyle: ['his-own'] };
    assert.strictEqual(posts.postByline('live-post', cfg), 'Written by Claude (Anthropic\'s AI model), commissioned by Kyle.');
    assert.strictEqual(posts.postByline('his-own', cfg), 'Written by Kyle.');
    assert.strictEqual(posts.postByline('his-own', {}), posts.postByline('live-post', cfg), 'no list: every post is Claude\'s');
    assert.strictEqual(posts.postByline('his-own', { postsWrittenByKyle: 'his-own' }), posts.postByline('live-post', cfg), 'a list that is not a list is ignored');
    assert.strictEqual(posts.postByline(undefined, cfg), posts.postByline('live-post', cfg), 'no slug (a new post in the editor): the default');
});

test('byline: the site config names the post Kyle wrote himself ("Why? A bug in the system.")', () => {
    const cfg = JSON.parse(read('public/site.config.json'));
    assert.ok(Array.isArray(cfg.postsWrittenByKyle) && cfg.postsWrittenByKyle.includes('what-this-is'));
});

test('byline: every post page carries it under the date line; Kyle\'s own post says it is his', async () => {
    const page = await posts.postPage('live-post');
    assert.match(page, CLAUDE);
    assert.ok(page.indexOf('class="post-meta"') < page.indexOf('class="post-byline"') && page.indexOf('class="post-byline"') < page.indexOf('class="prose post-body"'), 'between the date line and the body');
    const own = await posts.postPage('what-this-is');
    assert.match(own, KYLE);
    assert.doesNotMatch(own, /Written by Claude/);
});

test('byline: the editor preview shows the same line (by the slug it sends; a new post gets the default)', () => {
    assert.match(posts.previewHtml({ slug: 'live-post', title: 't', date: '2026-10-01', tags: [], body: 'b', draft: true }), CLAUDE);
    assert.match(posts.previewHtml({ slug: 'what-this-is', title: 't', date: '2026-10-01', tags: [], body: 'b', draft: true }), KYLE);
    assert.match(posts.previewHtml({ title: 't', date: '', tags: [], body: 'b', draft: true }), CLAUDE);
    assert.match(read('plugins/bench/routes/posts.js') /* TRANSITIONAL-BENCH */, /previewHtml\(\{ slug: String\(body\.slug \|\| ''\),/, 'the editor passes its slug to the preview');
});

test('byline: the post list marks Kyle\'s own post (byKyle), and only that one', async () => {
    posts.invalidate();
    const idx = await posts.index();
    assert.deepStrictEqual(idx.map((p) => [p.slug, p.byKyle === true]).sort(), [['live-post', false], ['what-this-is', true]]);
    assert.ok(!('byKyle' in idx.find((p) => p.slug === 'live-post')), 'no key on the others');
});

test('writing note: the home page\'s writing list and the Writing page say who writes the posts; the lists mark Kyle\'s own', () => {
    const src = read('public/assets/site.js');
    const m = /const WRITING_NOTE = `([^`]*)`;/.exec(src);
    assert.ok(m, 'one note, shared by both lists');
    assert.match(m[1], /Summaries Kyle commissioned Claude \(Anthropic's AI model\) to write from the lab's results\./);
    assert.match(m[1], /Posts Kyle wrote himself are marked\./);
    // home page: right under the "writing" heading, before the list
    assert.match(src, /<h2 class="site-h2">writing <a href="\/writing" data-nav>all posts →<\/a><\/h2>\$\{WRITING_NOTE_HTML\}<div id="ov-posts" class="posts"><\/div>/);
    // Writing page: after the lede, before the list
    const wr = src.slice(src.indexOf('function renderWriting'), src.indexOf('// ------------------------------------------------------------------ about'));
    assert.ok(wr.indexOf('site-lede') >= 0 && wr.indexOf('site-lede') < wr.indexOf('${WRITING_NOTE_HTML}') && wr.indexOf('${WRITING_NOTE_HTML}') < wr.indexOf('id="wr-posts"'));
    assert.match(src, /const WRITING_NOTE_HTML = `<p class="writing-note">\$\{WRITING_NOTE\}<\/p>`;/);
    // a row of Kyle's own post says so
    assert.match(src, /p\.byKyle \? '<span class="post-by">written by Kyle<\/span>' : ''/);
    const css = read('public/assets/site.css');
    for (const cls of ['.writing-note', '.post-byline', '.post-by']) assert.ok(css.includes(`${cls} {`), `site.css styles ${cls}`);
});
