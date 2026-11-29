// lib/pluginpage.js (2026-11-26): the page with its plugins' parts in place of index.html's markers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compose, viewMarkup } = require('../lib/pluginpage');

const PAGE = '<head><!-- plugin:styles --></head><nav><button id="tab-monitor"></button><!-- plugin:nav --></nav>'
    + '<main><!-- plugin:views --></main><script src="r.js"></script><!-- plugin:early --><script src="script.js"></script>'
    + '<!-- plugin:scripts --><script type="module" src="m.js"></script><!-- plugin:modules -->';

test('no plugin: every marker goes, nothing else changes', () => {
    assert.equal(compose(PAGE, null), PAGE.replace(/<!-- plugin:\w+ -->/g, ''));
});

test('each part lands at its marker, in order; a view keeps its own root or gets one', () => {
    const parts = {
        nav: [{ plugin: 'p', id: 'one', label: 'One & <b>', icon: '<svg></svg>' }, { plugin: 'p', id: 'two', label: 'Two', icon: null }],
        views: [{ plugin: 'p', id: 'one', file: 'one.html' }, { plugin: 'p', id: 'two', file: 'two.html' }, { plugin: 'p', id: 'gone', file: 'gone.html' }],
        styles: ['/plugins/p/v/abc/ui/a.css'], early: ['/plugins/p/e.js'], scripts: ['/plugins/p/s1.js', '/plugins/p/s2.js'], modules: ['/plugins/p/v/abc/ui/m.js'],
    };
    const warns = [];
    const files = { 'one.html': '<div id="one-view" class="hidden x">1</div>', 'two.html': '<p>2</p>' };
    const out = compose(PAGE, parts, { readView: (f) => { if (!files[f]) throw new Error('ENOENT'); return files[f]; }, warn: (m) => warns.push(m) });
    assert.match(out, /<head><link rel="stylesheet" href="\/plugins\/p\/v\/abc\/ui\/a.css"><\/head>/);
    assert.match(out, /<button id="tab-monitor"><\/button><button type="button" id="tab-one" class="nav-tab" data-plugin-tab="one" data-plugin="p"><svg><\/svg>One &amp; &lt;b&gt;<\/button>\n<button type="button" id="tab-two"/);
    assert.match(out, /<div id="one-view" class="hidden x">1<\/div>/);
    assert.match(out, /<div id="two-view" class="hidden flex-1 flex-col overflow-y-auto p-3 md:p-6"><p>2<\/p><\/div>/);
    assert.ok(!/gone-view/.test(out));
    assert.match(warns[0], /\[p\] view gone: ENOENT/);
    const order = ['r.js', '/plugins/p/e.js', 'script.js', '/plugins/p/s1.js', '/plugins/p/s2.js', 'm.js', '/plugins/p/v/abc/ui/m.js'].map((u) => out.indexOf(`src="${u}"`));
    assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), JSON.stringify(order));
    assert.match(out, /<script type="module" src="\/plugins\/p\/v\/abc\/ui\/m.js"><\/script>/);
});

test('index.html carries each marker once, in the order the page needs', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');
    const at = (k) => { const m = html.split(`<!-- plugin:${k} -->`); assert.equal(m.length, 2, `${k} once`); return html.indexOf(`<!-- plugin:${k} -->`); };
    const styles = at('styles'), nav = at('nav'), views = at('views'), early = at('early'), scripts = at('scripts'), modules = at('modules');
    assert.ok(styles < html.indexOf('</head>'));
    assert.ok(nav < html.indexOf('</nav>') && nav > html.indexOf('id="tab-monitor"') && nav < html.indexOf('id="tab-history"'));   // the plugins' tabs, then History (the redesign, 2026-11-29)
    assert.ok(html.indexOf('ui/shared/route.js') < html.indexOf('ui/shared/lldash.js') && html.indexOf('ui/shared/lldash.js') < early);
    assert.ok(early < html.indexOf('src="./script.js"') && html.indexOf('src="./script.js"') < scripts && scripts < modules);
    assert.ok(views > nav && views < early);
});

test('viewMarkup: a root of the right id is kept as written', () => {
    assert.equal(viewMarkup('x', "<section id='x-view'>a</section>"), "<section id='x-view'>a</section>");
    assert.match(viewMarkup('x', '<div id="other-view">a</div>'), /^<div id="x-view" class="hidden/);
});
