'use strict';
// E-INK COLOURS (2026-11-30). Kyle 11-30: "my e-ink screen does show basic colors, and e-ink color should have vibrant colors where it uses
// it so that green or red are clear and don't look like a bunch of gray/black on white for the 'official grid', et al."
// A STANDING RULE for everything drawn on E-ink: a colour that means something is a saturated solid fill (a colour panel is weak: a pale tint
// or a dark shade prints as grey), its ink is black or white, and a mark, number or pattern says the same without the colour.
// What is tested is what is shown: the grid's own stylesheet cascaded under E-ink's attributes, and the canvas path of ui/shared/theme.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const core = path.resolve(process.env.LLDASH_DIR || path.join(__dirname, '..', '..', '..'));
const T = require(path.join(core, 'ui/shared/themecss.js'));
const cfg = require(path.join(core, 'tailwind.config.js'));

const INK_MIN = 4.5;        // a box's text on its fill
const LUM_RATIO = 1.4;      // two outcomes' fills apart without any colour
const CHROMA_MIN = 0.12;    // OKLab chroma of a fill that means something (the light theme's tints have 0.02)
const WEAK = 0.35;          // what a colour panel leaves of a chroma, roughly (a model, not a measurement)
const RED_MIN = 0.14;       // the red's luminance: darker, a weak panel prints it maroon to black
const WEAK_DE = 0.08;       // two fills apart on such a panel (the light theme's pass and fail: 0.015)
const PAPER_MIN = 3;        // a fill against white paper, unless the box has a black border

const lum = (c) => T.lum(T.parse(c).slice(0, 3));
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function oklab(c) {
    const [r, g, b] = T.parse(c).slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const chroma = (c) => Math.hypot(...oklab(c).slice(1));
const dE = (a, b, k = 1) => { const x = oklab(a), y = oklab(b); return Math.hypot(x[0] - y[0], k * (x[1] - y[1]), k * (x[2] - y[2])); };
const over = (c, bg = '#ffffff') => { const [r, g, b, a] = T.parse(c), q = T.parse(bg); return `rgb(${[r, g, b].map((v, i) => Math.round(v * a + q[i] * (1 - a))).join(',')})`; };

// ---- the cascade, for one element: the rules whose last compound matches it and whose root part matches the theme
let uiDir = null, gridCss = null, G = null;
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });
async function css() {
    if (gridCss) return gridCss;
    uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-eink-'));
    require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
    fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
    G = await import(`file://${path.join(uiDir, 'ui', 'official', 'grid.js')}`);
    const { parseHTML } = require('linkedom');
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="h"></div></body></html>');
    const m = G.mountGrid(document.getElementById('h'), { load: async () => ({ rows: [], set: { problems: [] } }), intervalMs: 0 });
    m.stop();
    return (gridCss = document.getElementById('og-style').textContent);
}
/** A stylesheet -> [{ sel, decls }] (top level and @keyframes skipped, @media left out: none is the e-ink theme's). */
function rules(text) {
    const out = [], s = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(?:media|keyframes)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    for (const m of s.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const sel of m[1].split(',')) out.push({ sel: sel.trim(), decls: Object.fromEntries(m[2].split(';').map((d) => d.split(/:(.*)/s).slice(0, 2).map((x) => (x || '').trim())).filter(([k, v]) => k && v)) });
    return out;
}
const ROOTS = { dark: { 'data-theme': 'dark' }, light: { 'data-theme': 'light' }, eink: { 'data-theme': 'light', 'data-motion': 'off' } };
/** Does selector `sel` match an element whose ancestors (outermost first, itself last) are `chain` ([tag, classes, attrs])? */
function matches(sel, chain, theme) {
    const parts = sel.replace(/\s*>\s*/g, ' ').split(/\s+/);
    const one = (p, [tag, classes, attrs]) => {
        const a = [...p.matchAll(/\[([\w-]+)(~?=)?"?([^"\]]*)"?\]/g)], bare = p.replace(/\[[^\]]*\]/g, '');
        if (/:(?!root)/.test(bare)) return false;
        const t = /^[a-z]+/i.exec(bare), cl = [...bare.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        if (t && t[0] !== tag) return false;
        if (/:root/.test(bare) && tag !== 'html') return false;
        return cl.every((c) => classes.includes(c)) && a.every((m) => (m[1] === 'class' ? classes.includes(m[3]) : m[2] ? attrs[m[1]] === m[3] : m[1] in attrs));
    };
    const els = [['html', [], ROOTS[theme]], ...chain];
    if (!one(parts[parts.length - 1], els[els.length - 1])) return false;
    let i = els.length - 2;
    for (let k = parts.length - 2; k >= 0; k--) { while (i >= 0 && !one(parts[k], els[i])) i--; if (i < 0) return false; i--; }
    return true;
}
const spec = (sel) => (sel.match(/\.[\w-]+|\[[^\]]*\]|:root/g) || []).length * 100 + (sel.match(/(?:^|\s)[a-z]+/gi) || []).length;
const decl = (rs, chain, theme, props) => { let best = null; rs.forEach((r, i) => { for (const p of props) if (r.decls[p] && matches(r.sel, chain, theme)) { const s = spec(r.sel); if (!best || s > best.s || (s === best.s && i >= best.i)) best = { s, i, v: r.decls[p] }; } }); return best && best.v; };
/** A property's value with its var()s read: through the rules, on this element's chain. */
function resolve(rs, chain, theme, props, depth = 0) {
    let v = null;
    for (let n = chain.length; n > 0 && v == null; n--) { v = decl(rs, chain.slice(0, n), theme, props); if (v === 'inherit') v = null; if (!props.includes('color') && n === chain.length) break; }   // only the colour is inherited
    if (v == null) return null;
    return v.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_, name, fb) => {
        for (let n = chain.length; n >= 0; n--) { const x = decl(rs, chain.slice(0, n).length ? chain.slice(0, n) : [['html', [], ROOTS[theme]]], theme, [name]) || decl(rs, [], theme, [name]); if (x) return depth < 4 ? x.replace(/var\((--[\w-]+)\)/g, (m, nn) => decl(rs, [], theme, [nn]) || m) : x; }
        return fb || `var(${name})`;
    });
}
/** The box as shown: { fill, ink (result), small (the second line), border }. */
async function box(theme, cls) {
    const rs = [...rules(T.einkCss || ''), ...rules(await css())];
    const chain = [['div', ['og'], {}], ['td', ['og-c'], {}], ['div', cls, {}]];
    const bg = resolve(rs, chain, theme, ['background', 'background-color']);
    const fill = over(bg && (bg.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i) || [])[0] || '#ffffff');
    const ink = (c) => over(resolve(rs, [...chain, ['span', [c], {}]], theme, ['color']), fill);
    return { bg, fill, ink: cls[0] === 'og-a' ? ink('r') : over(resolve(rs, chain, theme, ['color']), fill), small: cls[0] === 'og-a' ? ink('m') : null, border: resolve(rs, chain, theme, ['border']) };
}
const inkOf = (fill) => (contrast(fill, '#ffffff') >= contrast(fill, '#000000') ? '#ffffff' : '#000000');
function check(name, b) {
    assert.ok(contrast(b.ink, b.fill) >= INK_MIN, `${name}: ink ${b.ink} on ${b.fill} is ${contrast(b.ink, b.fill).toFixed(2)}`);
    assert.ok(Math.abs(contrast(b.ink, b.fill) - contrast(inkOf(b.fill), b.fill)) < 0.8, `${name}: white ${contrast(b.fill, '#ffffff').toFixed(2)}, black ${contrast(b.fill, '#000000').toFixed(2)}: the better one is used, not ${b.ink}`);
    if (b.small) assert.ok(contrast(b.small, b.fill) >= INK_MIN, `${name}: its second line ${b.small} on ${b.fill}`);
    assert.ok(contrast(b.fill, '#ffffff') >= PAPER_MIN || /#000/.test(b.border || ''), `${name}: ${b.fill} on white paper needs a border`);
}
function apart(fills, { ratio = LUM_RATIO, skip = [] } = {}) {
    const k = Object.keys(fills);
    for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) {
        const a = fills[k[i]], b = fills[k[j]], at = `${k[i]} ${a} / ${k[j]} ${b}`;
        if (skip.includes(`${k[i]}/${k[j]}`)) continue;
        assert.ok(contrast(a, b) >= ratio, `${at}: without colour ${contrast(a, b).toFixed(2)}:1`);
        assert.ok(dE(a, b, WEAK) >= WEAK_DE, `${at}: on a weak panel dE ${dE(a, b, WEAK).toFixed(3)}`);
    }
}

test('the grids (official, rows, queue): pass, fail, timeout and part-fixed boxes are vivid solid fills on E-ink, readable, and apart with and without colour', async () => {
    const fills = {};
    for (const k of ['pass', 'fail', 'timeout', 'partial']) {
        const b = await box('eink', ['og-a', `k-${k}`]);
        fills[k] = b.fill;
        assert.ok(chroma(b.fill) >= CHROMA_MIN, `${k}: ${b.fill} has chroma ${chroma(b.fill).toFixed(3)}`);
        check(k, b);
    }
    apart(fills);
    assert.ok(lum(fills.fail) >= RED_MIN, `fail ${fills.fail}: ${lum(fills.fail).toFixed(3)}`);
});

test('the grids: a running box is a vivid solid blue and an upcoming one a grey box with a black edge and black text, neither like an outcome', async () => {
    const run = await box('eink', ['og-runnow']), q = await box('eink', ['og-q']);
    check('running', run); check('upcoming', q);
    assert.ok(chroma(run.fill) >= CHROMA_MIN, `running ${run.fill}`);
    assert.ok(!/repeating/.test(run.bg), `solid, no stripes: ${run.bg}`);
    for (const k of ['pass', 'fail', 'timeout', 'partial']) { const b = await box('eink', ['og-a', `k-${k}`]); assert.ok(dE(run.fill, b.fill, WEAK) >= WEAK_DE && dE(q.fill, b.fill, WEAK) >= WEAK_DE, k); }
    // a row's name is black, whatever the app's own table rules say (its th is grey)
    const name = resolve(rules(await css()), [['div', ['og'], {}], ['table', ['og-t'], {}], ['tbody', [], {}], ['tr', [], {}], ['th', [], {}], ['div', ['og-model'], {}]], 'eink', ['color']);
    assert.equal(over(name), 'rgb(0,0,0)'); assert.ok(decl(rules(await css()), [['div', ['og'], {}], ['table', ['og-t'], {}], ['tbody', [], {}], ['tr', [], {}], ['th', [], {}]], 'eink', ['color']), 'said on the th itself');
    // and the arm / cloud tags
    for (const c of ['is-up', 'is-cloud']) { const b = await box('eink', ['og-arm', c]); assert.ok(chroma(b.fill) >= CHROMA_MIN, `${c} ${b.fill}`); assert.ok(contrast(b.ink, b.fill) >= INK_MIN, c); }
});

test('the grids: a mark says each outcome without colour', async () => {
    await css();
    const at = (o) => G.resultText({ status: 'fail', assertions: { passed: 1, total: 2 }, ...o });
    assert.equal(new Set([at({ solved: true }), at({}), at({ status: 'TIMEOUT' }), at({ bugs: { fixed: 1, of: 3 } })].map((x) => x[0])).size, 4);
});

test('Light and Dark are as they were', async () => {
    const L = async (c) => { const b = await box('light', c); return [b.fill, b.ink]; };
    assert.deepEqual(await L(['og-a', 'k-pass']), [over('rgba(16,185,129,.12)'), over('#047857')]);
    assert.deepEqual(await L(['og-a', 'k-fail']), [over('rgba(239,68,68,.10)'), over('#b91c1c')]);
    assert.deepEqual(await L(['og-a', 'k-timeout']), [over('rgba(245,158,11,.12)'), over('#b45309')]);
    assert.deepEqual((await box('light', ['og-runnow'])).bg.slice(0, 25), 'repeating-linear-gradient');
    assert.equal((await box('dark', ['og-a', 'k-pass'])).bg, 'rgba(16,185,129,.12)');
    assert.equal((await box('dark', ['og-a', 'k-fail'])).ink, over('#fca5a5'));
});

// ---- the Solve map: a canvas, every colour through ui/shared/theme.js
function canvas(theme) {
    const state = { eff: theme };
    const Chart = { defaults: { font: {}, elements: { line: {}, point: {} }, plugins: { legend: { labels: {} }, tooltip: {} } }, register() {}, instances: {} };
    const LLTheme = { isLight: () => state.eff !== 'dark', effective: () => state.eff, onChange() {} };
    const ctx = vm.createContext({ Chart, ThemeCss: T, LLTheme, console });
    vm.runInContext('globalThis.globalThis = globalThis;' + fs.readFileSync(path.join(core, 'ui/shared/theme.js'), 'utf8'), ctx);
    const was = globalThis.LLTheme;
    return { color: (c) => { globalThis.LLTheme = LLTheme; try { return ctx.ChartTheme.canvasColor(c); } finally { globalThis.LLTheme = was; } }, set: (e) => { state.eff = e; } };
}
async function mapColors() {
    await css();
    const L = await import(`file://${path.join(uiDir, 'ui', 'shared', 'leaderboard.js')}`), U = await import(`file://${path.join(uiDir, 'ui', 'benchmarks', 'util.js')}`);
    const src = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'charts.js'), 'utf8');
    const lit = (name) => new RegExp(`const ${name} = \\{ c: '([^']+)'`).exec(src)[1];
    return { pass: L.STATUS_COLOR.pass, fail: L.STATUS_COLOR.fail, timeout: L.STATUS_COLOR.TIMEOUT, special: U.SPECIAL_PASS_FILL, unfinished: U.UNFINISHED_FILL, excluded: lit('EXCLUDED'), missing: lit('MISSING'), hatch: U.UNFINISHED_HATCH, edge: U.SPECIAL_PASS_EDGE };
}

test('the Solve map: its colours reach the E-ink canvas vivid and apart (the translation of the light theme darkens every one of them to the same luminance)', async () => {
    const c = canvas('eink'), M = await mapColors(), e = Object.fromEntries(Object.entries(M).map(([k, v]) => [k, over(c.color(v))]));
    for (const k of ['pass', 'fail', 'timeout', 'special']) assert.ok(chroma(e[k]) >= CHROMA_MIN, `${k} ${M[k]} -> ${e[k]}: chroma ${chroma(e[k]).toFixed(3)}`);
    apart({ pass: e.pass, fail: e.fail, timeout: e.timeout });
    // the greens' difference, the neutral boxes' ladder, and the dark green against the red (apart by hue)
    apart({ pass: e.pass, special: e.special }); apart({ special: e.special, excluded: e.excluded }); apart({ excluded: e.excluded, unfinished: e.unfinished });
    apart({ unfinished: e.unfinished, missing: e.missing }, { ratio: 1.3 });
    for (const k of ['fail', 'timeout', 'pass']) for (const n of ['special', 'excluded', 'unfinished', 'missing']) assert.ok(dE(e[k], e[n], WEAK) >= WEAK_DE, `${k} ${e[k]} / ${n} ${e[n]}: ${dE(e[k], e[n], WEAK).toFixed(3)}`);
    assert.ok(contrast(over(c.color(M.hatch), e.unfinished), e.unfinished) >= 3, 'the hatching shows');
    for (const k of ['#60a5fa', '#93c5fd']) assert.ok(chroma(c.color(k)) >= CHROMA_MIN && contrast(c.color(k), '#ffffff') >= INK_MIN, 'running and queued marks');
});

test('the Solve map: light is translated as before, and switching themes is not answered from the other one\'s cache', async () => {
    const M = await mapColors(), c = canvas('light');
    for (const v of Object.values(M)) assert.equal(c.color(v), T.canvas(v));
    c.set('eink'); assert.notEqual(c.color(M.pass), T.canvas(M.pass));
    c.set('light'); assert.equal(c.color(M.pass), T.canvas(M.pass));
    c.set('dark'); assert.equal(c.color(M.pass), M.pass);
});

test('the same meaning is one colour: the map, its legend (inline styles), the grid boxes and their legend', async () => {
    const c = canvas('eink'), M = await mapColors();
    for (const [k, v] of [['pass', M.pass], ['fail', M.fail], ['timeout', M.timeout]]) assert.equal(over(c.color(v)), (await box('eink', ['og-a', `k-${k}`])).fill, k);
    const el = (style) => ({ style: { length: Object.keys(style).length, ...style }, namespaceURI: 'http://www.w3.org/1999/xhtml' });
    const was = globalThis.LLTheme;
    let eff = 'eink';
    globalThis.LLTheme = { isLight: () => true, effective: () => eff };
    try {
        for (const [own, k] of [[M.pass, 'pass'], [M.fail, 'fail'], [M.timeout, 'timeout'], ['rgb(16, 185, 129)', 'pass'], ['rgb(239, 68, 68)', 'fail'], ['rgb(245, 158, 11)', 'timeout'], ['rgb(163, 166, 53)', 'partial']]) {
            const x = el({ backgroundColor: own }); T.themeElement(x, true);
            assert.equal(over(x.style.backgroundColor), (await box('eink', ['og-a', `k-${k}`])).fill, `${own} -> ${k}`);
        }
        const half = el({ backgroundImage: `linear-gradient(${M.pass} 50%, ${M.fail} 50%)` }); T.themeElement(half, true);
        assert.ok(!half.style.backgroundImage.includes(M.pass) && !half.style.backgroundImage.includes(M.fail), half.style.backgroundImage);
        const back = el({ backgroundColor: M.pass }); T.themeElement(back, true); eff = 'light'; T.themeElement(back, true);
        assert.equal(back.style.backgroundColor, M.pass, 'Light again: its own');
        eff = 'eink'; T.themeElement(half, true); eff = 'light'; T.themeElement(half, true); assert.ok(half.style.backgroundImage.includes(M.pass), 'the gradient too');
    } finally { globalThis.LLTheme = was; }
});

// ---- the badges: Tailwind chips
test('badges: OFFICIAL (and tentative), SUPERSEDED and the status chips are vivid solid fills on E-ink, the tentative one marked by its edge; a warning panel keeps its quiet tint', async () => {
    let base = null; cfg.plugins[0].handler({ addBase: (o) => { base = o; } });
    const light = base[':root[data-theme="light"]'], rs = rules(T.einkCss || '');
    const chip = (classes, tag = 'span', attrs = {}) => {
        const chain = [[tag, classes, attrs]], bg = resolve(rs, chain, 'eink', ['background', 'background-color']);
        const tw = classes.map((x) => /^bg-([a-z]+-\d+)(?:\/(\d+))?$/.exec(x)).find(Boolean), tx = classes.map((x) => /^text-([a-z]+-\d+)$/.exec(x)).find(Boolean);
        const fill = over(bg || `rgba(${light[`--c-${tw[1]}`].split(' ').join(',')},${(tw[2] || 100) / 100})`);
        return { bg, fill, ink: over(resolve(rs, chain, 'eink', ['color']) || `rgb(${light[`--c-${tx[1]}`].split(' ').join(',')})`), outline: resolve(rs, chain, 'eink', ['outline']) };
    };
    const U = fs.readFileSync(path.join(__dirname, '..', 'ui', 'benchmarks', 'util.js'), 'utf8');
    const cls = (s) => new RegExp(`'${s}': '([^']+)'`).exec(U)[1].split(' ');
    const of = { pass: chip(cls('pass')), fail: chip(cls('fail')), TIMEOUT: chip(cls('TIMEOUT')), OVERFLOW: chip(cls('OVERFLOW')), PROVIDER_ERROR: chip(cls('PROVIDER_ERROR')), running: chip(cls('running')),
        official: chip(['bg-green-900/60', 'text-green-200']), superseded: chip(['bg-amber-900/60', 'text-amber-200']) };
    for (const [k, b] of Object.entries(of)) {
        assert.ok(chroma(b.fill) >= CHROMA_MIN, `${k}: ${b.fill} chroma ${chroma(b.fill).toFixed(3)}`);
        assert.ok(contrast(b.ink, b.fill) >= INK_MIN, `${k}: ${b.ink} on ${b.fill}`);
    }
    assert.equal(of.pass.fill, (await box('eink', ['og-a', 'k-pass'])).fill, 'one green');
    const tent = chip(['bg-green-900/60', 'text-green-200'], 'span', { 'data-tentative': '' });
    assert.match(tent.outline || '', /dashed/, 'a tentative mark is told by its edge too'); assert.equal(of.official.outline, null);
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8'), /data-tentative/);
    assert.equal(chip(['bg-amber-900/20', 'text-amber-200'], 'div').bg, null, 'a panel');
    assert.equal(chip(['bg-red-900/60', 'text-red-200'], 'div').bg, null, 'only a badge (a span) is filled');
    // and the Leaderboard's bars: official filled green, preliminary another fill with a dashed black edge
    assert.match(T.einkCss, /#cu-board \.cu-bar-off\{fill:var\(--eink-pass\)/); assert.match(T.einkCss, /#cu-board \.cu-bar-pre\{fill:var\(--eink-partial\);stroke:#000/);
});

test('every e-ink rule is under E-ink\'s attributes alone (the public site has no theme switch, Light and Dark are untouched)', async () => {
    const rs = rules(T.einkCss || '').concat(rules(await css()).filter((r) => Object.values(r.decls).some((v) => /--eink-/.test(v))));
    assert.ok(rs.length > 10, 'there are some');
    for (const r of rs) assert.ok(/^(?::root|html)\[data-theme="light"\]\[data-motion="off"\]/.test(r.sel), r.sel);
});
