'use strict';
// The light theme (2026-11-28, Kyle: "the site needs a light-mode. the dark mode looks terrible on e-ink"):
// tailwind.config.js's palette variables, ui/shared/themecss.js's colour translation, ui/shared/relcolor.js on light.
const test = require('node:test');
const assert = require('node:assert');
const colors = require('tailwindcss/colors');
const cfg = require('../tailwind.config.js');
const T = require('../ui/shared/themecss.js');

const { GRAY, GRAY_LIGHT, THEMED, LIGHT_FROM, ACCENT_PAL, ACCENT_INK } = cfg.lldashTheme;
const contrast = (a, b) => { const x = T.lum(T.parse(a)), y = T.lum(T.parse(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex = (trip) => `rgb(${trip.split(' ').join(',')})`;

// the variables as the build emits them: the plugin's addBase
function baseVars() {
    let out = null;
    cfg.plugins[0].handler({ addBase: (o) => { out = o; } });
    return { dark: out[':root'], light: out[':root[data-theme="light"]'],
        solid: Object.entries(out).find(([k]) => k.includes('[class~="bg-red-600"]')), accentSolid: Object.entries(out).find(([k]) => k.includes('[class~="bg-indigo-600"]')) };
}

test('dark: every variable carries its palette colour (greys, the accent in the indigo slot, Tailwind\'s families)', () => {
    const { dark } = baseVars();
    for (const [shade, v] of Object.entries(GRAY)) assert.strictEqual(hex(dark[`--c-gray-${shade}`]), `rgb(${T.parse(v).slice(0, 3).join(',')})`, `gray-${shade}`);
    for (const [shade, v] of Object.entries(ACCENT_PAL)) assert.strictEqual(hex(dark[`--c-indigo-${shade}`]), `rgb(${T.parse(v).slice(0, 3).join(',')})`, `accent (indigo slot) ${shade}`);
    // neutral greys (2026-11-29, Kyle: "not a fan of the dark blue color"): no blue cast
    for (const v of Object.values(GRAY)) { const [r, g, b] = T.parse(v); assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 2, `${v} is neutral`); }
    for (const fam of THEMED) for (const [shade, v] of Object.entries(colors[fam])) assert.strictEqual(hex(dark[`--c-${fam}-${shade}`]), `rgb(${T.parse(v).slice(0, 3).join(',')})`, `${fam}-${shade}`);
    assert.strictEqual(dark['--c-white'], '255 255 255');
    // and the classes read them, with the opacity modifier still working
    assert.strictEqual(cfg.theme.extend.colors.gray[900], 'rgb(var(--c-gray-900) / <alpha-value>)');
});

test('light: text greys readable on the page and on cards (e-ink: muted text too); colour text deep; tints pale', () => {
    const { light, solid, accentSolid } = baseVars();
    for (const shade of [50, 100, 200, 300, 400, 500, 600]) {
        assert.ok(contrast(hex(light[`--c-gray-${shade}`]), '#ffffff') >= 5, `gray-${shade} on a card`);
        assert.ok(contrast(hex(light[`--c-gray-${shade}`]), GRAY_LIGHT[950]) >= 4.5, `gray-${shade} on the page`);
    }
    assert.strictEqual(hex(light['--c-gray-900']), 'rgb(255,255,255)', 'cards are paper');
    // text shades take the deep end of their own hue; tint shades the pale end; solid button shades stay
    for (const fam of THEMED) {
        for (const shade of [200, 300, 400, 500]) assert.ok(contrast(hex(light[`--c-${fam}-${shade}`]), '#ffffff') >= 3.4, `${fam}-${shade} as text on white`);
        assert.ok(T.lum(T.parse(hex(light[`--c-${fam}-900`]))) > 0.7, `${fam}-900 tint is pale`);
        assert.strictEqual(light[`--c-${fam}-600`], baseVars().dark[`--c-${fam}-600`], `${fam}-600 (buttons) unchanged`);
    }
    for (const [s, from] of Object.entries(LIGHT_FROM)) assert.ok(colors.red[from], `light ${s} <- ${from}`);
    // white text: ink on light, but white again on a solid coloured background
    assert.ok(T.lum(T.parse(hex(light['--c-white']))) < 0.01);
    assert.ok(solid && solid[1]['--c-white'] === '255 255 255');
    // a solid accent fill takes the accent's own ink on both themes (a lime button: dark text)
    assert.ok(accentSolid && accentSolid[1]['--c-white'] === 'var(--accent-ink)');
    assert.ok(contrast(ACCENT_INK, ACCENT_PAL[500]) >= 4.5, 'the ink reads on the accent');
});

test('ink: dark-theme text colours come out readable on white, and a second pass changes nothing', () => {
    for (const c of ['#959cab', '#b9bec9', '#eceef3', '#fff', '#fca5a5', '#fcd34d', '#6ee7b7', '#7dd3fc', '#c7d2fe', '#a6acff', '#fde68a', 'rgb(156, 163, 175)']) {
        const v = T.ink(c);
        assert.ok(contrast(v, '#ffffff') >= 4.5, `${c} -> ${v}`);
        assert.strictEqual(T.ink(v), v, `idempotent ${c}`);
    }
    assert.strictEqual(T.ink('#1c1e22'), '#1c1e22', 'already dark: untouched');
    assert.strictEqual(T.ink('rgba(255,255,255,0.05)'), 'rgba(0,0,0,0.08)', 'a white hairline becomes a black one');
    assert.strictEqual(T.ink('currentColor'), 'currentColor');
});

test('surface: dark panels and dark tints turn pale; solid colours (buttons, bars) and washes stay', () => {
    for (const c of ['#0b0f19', '#14161c', '#252832', 'rgba(20,22,28,0.85)', 'rgba(20,83,45,.6)', 'rgba(127,29,29,.6)', 'rgba(49,46,129,.7)']) {
        const v = T.surface(c);
        assert.ok(T.lum(T.parse(v)) > 0.6, `${c} -> ${v}`);
        assert.strictEqual(T.surface(v), v, `idempotent ${c}`);
    }
    for (const c of ['#15803d', '#4f46e5', '#dc2626', 'rgba(0,0,0,0.08)', 'rgba(20,22,28,0.45)', 'rgba(251,191,36,0.10)']) assert.strictEqual(T.surface(c), c, c);
});

test('series and canvas: pale lines darken in their own hue; one pass only, as the canvas draws', () => {
    for (const c of ['#60a5fa', '#4ade80', '#eab308', '#f87171', '#a78bfa']) {
        const v = T.series(c);
        assert.ok(T.lum(T.parse(v)) <= 0.22, `${c} -> ${v}`);
        assert.strictEqual(T.series(v), v);
        const [h0] = [T.parse(c)], [h1] = [T.parse(v)];
        assert.ok(h0 && h1);
    }
    assert.strictEqual(T.series('#2563eb'), '#2563eb', 'dark enough already');
    // a canvas cannot say text from fill: chosen by the colour
    assert.ok(T.lum(T.parse(T.canvas('#d9dce4'))) < 0.05, 'a light label -> ink');
    assert.ok(T.lum(T.parse(T.canvas('rgba(20,22,28,0.96)'))) > 0.7, 'a dark tooltip -> light');
    assert.strictEqual(T.canvas('rgba(0,0,0,0.08)'), 'rgba(0,0,0,0.08)', 'a dark wash stays (gridlines after a pass)');
    assert.strictEqual(T.canvas(T.canvas('rgba(255,255,255,0.05)')), T.canvas('rgba(255,255,255,0.05)'));
});

test('lightRules: only the changed colour declarations, under the light theme, inside the same @media', () => {
    const css = `#v .chip{padding:1px;background:#252832;color:#959cab}
#v .go{background:#15803d;color:#fff;font-weight:600}
#v .plain{margin:0}
@media (max-width:700px){#v .a,#v .b{color:#fca5a5}}
@keyframes spin{to{transform:rotate(1turn)}}`;
    const out = T.lightRules(css);
    const lines = out.split('\n');
    assert.ok(lines[0].startsWith(':root[data-theme="light"] #v .chip{background:'), lines[0]);
    assert.ok(!/padding/.test(out), 'non-colour declarations are not repeated');
    assert.ok(!/\.go/.test(out), "a solid button's white label and its own colour stay");
    assert.ok(!/\.plain/.test(out));
    assert.ok(/^@media \(max-width:700px\)\{:root\[data-theme="light"\] #v \.a,:root\[data-theme="light"\] #v \.b\{color:rgb/.test(lines[1]), lines[1]);
    assert.ok(!/keyframes/.test(out));
    assert.ok(T.withLight(css).startsWith(css));
    assert.strictEqual(T.withLight('#x{margin:0}'), '#x{margin:0}');
});

test('relcolor on light: the ramp darkens toward good and stays readable; neutral follows the theme', () => {
    const R = require('../ui/shared/relcolor.js');
    const dark = R.colorForScore(0.5);
    globalThis.LLTheme = { isLight: () => true };
    try {
        const Ls = [0, 0.25, 0.5, 0.75, 1].map((t) => Number(/oklch\(([\d.]+)/.exec(R.colorForScore(t))[1]));
        for (let i = 1; i < Ls.length; i++) assert.ok(Ls[i] < Ls[i - 1], 'darker toward good');
        assert.ok(Ls[0] <= 0.56 && Ls[4] >= 0.36);
        assert.strictEqual(R.NEUTRAL, 'color: rgb(71,75,83)');
        assert.notStrictEqual(R.colorForScore(0.5), dark);
    } finally { delete globalThis.LLTheme; }
    assert.strictEqual(R.NEUTRAL, 'color: rgb(156,163,175)');
    assert.strictEqual(R.colorForScore(0.5), dark);
});

test('inline colours: translated on light and put back on dark; a solid chip keeps its white label', () => {
    const el = (style) => ({ style: { length: Object.keys(style).length, ...style }, namespaceURI: 'http://www.w3.org/1999/xhtml' });
    const chip = el({ backgroundColor: 'rgb(21, 128, 61)', color: 'rgb(255, 255, 255)' });   // util.js chip(): green-700, white
    T.themeElement(chip, true);
    assert.strictEqual(chip.style.color, 'rgb(255, 255, 255)', 'the label on a solid green stays white');
    assert.strictEqual(chip.style.backgroundColor, 'rgb(21, 128, 61)');
    const tag = el({ color: '#fca5a5', borderTopColor: 'rgba(248,113,113,.3)' });   // a pale-red word on the page
    T.themeElement(tag, true);
    assert.ok(contrast(tag.style.color, '#ffffff') >= 4.5, tag.style.color);
    T.themeElement(tag, true);   // its own write comes back through the observer: nothing more happens
    const once = tag.style.color;
    T.themeElement(tag, true);
    assert.strictEqual(tag.style.color, once);
    T.themeElement(tag, false);
    assert.strictEqual(tag.style.color, '#fca5a5', 'dark again: its own colour back');
    assert.strictEqual(tag.style.borderTopColor, 'rgba(248,113,113,.3)');
    // the page sets a new colour while light: that is its own colour from then on
    T.themeElement(tag, true);
    tag.style.color = '#86efac';
    T.themeElement(tag, true);
    T.themeElement(tag, false);
    assert.strictEqual(tag.style.color, '#86efac');
    assert.strictEqual(T.solidBg('rgba(20,83,45,.6)'), false, 'a dark tint is no solid');
});
