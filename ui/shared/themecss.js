// Light-theme counterparts of colours written for the dark theme (2026-11-28; ui/shared/themepref.js).
// The app's Tailwind classes and tokens switch with <html data-theme> on their own (tailwind.config.js). What does not
// is colour written straight into JS: the small stylesheets some views inject (the queue's chips, the Live strip ...)
// and chart options. Rather than a hand-kept light copy of each, this derives one from the dark original:
//
//   ink      (color, borders, outlines, fills, strokes) a light grey -> its dark mirror (never paler than ~40% grey);
//            a light saturated colour -> the same hue, dark enough to read on white (red-300 text -> a deep red).
//            Text on a solid coloured background in the same rule (a green button's white label) is left alone.
//   surface  (backgrounds) a dark grey -> its light mirror; a dark tint -> the same hue as a pale tint; mid and light
//            colours (buttons, progress fills) unchanged.
//   series   (chart lines and bars) a light saturated colour -> the same hue, darker (so an e-ink panel shows it).
//   canvas   whatever a canvas is told to draw with: the three above, chosen by the colour (ui/shared/theme.js).
//
// lightRules(css) -> ':root[data-theme="light"] <selector>{<only the changed declarations>}' for each rule (inside
// the same @media; @keyframes skipped). withLight(css) = css + lightRules(css): what an injector puts in its <style>.
// A classic script (globalThis.ThemeCss) that node tests can require().
(function (root) {
    'use strict';
    const PREFIX = ':root[data-theme="light"]';

    /** '#rgb' | '#rrggbb' | '#rrggbbaa' | 'rgb(a)(...)' -> [r, g, b, a] or null */
    function parse(c) {
        if (typeof c !== 'string') return null;
        const s = c.trim();
        let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
        if (m) {
            let h = m[1];
            if (h.length <= 4) h = h.split('').map((x) => x + x).join('');
            const v = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
            return v.concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
        }
        m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(s);
        if (!m) return null;
        let a = m[4] == null ? 1 : parseFloat(m[4]);
        if (m[4] && m[4].endsWith('%')) a /= 100;
        return [Number(m[1]), Number(m[2]), Number(m[3]), a];
    }
    function hsl([r, g, b]) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
        if (max === min) return [0, 0, l];
        const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return [h * 60, s, l];
    }
    function rgbOf(h, s, l) {
        const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
        const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
        return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
    }
    const fmt = ([r, g, b], a) => (a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`);
    const NEUTRAL = 0.2;   // saturation below this reads as grey
    /** WCAG relative luminance (0 black .. 1 white) */
    function lum([r, g, b]) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
    /** The same hue and saturation, darkened until its luminance is at most `target` (a yellow ends browner than a blue). */
    function darken(h, s, l, target) {
        for (let L = l; L > 0.1; L -= 0.02) { const c = rgbOf(h, s, L); if (lum(c) <= target) return c; }
        return rgbOf(h, s, 0.1);
    }

    /** A text / border colour written for dark -> its light-theme counterpart (unchanged when already fine on white). */
    function ink(c) {
        const p = parse(c); if (!p) return c;
        const [h, s, l] = hsl(p);
        if (lum(p) <= 0.16) return c;                                           // already readable on white (>= 5:1)
        if (s < NEUTRAL) {
            if (p[3] < 1) return fmt([0, 0, 0], Math.min(0.16, Math.max(0.06, p[3] * 1.6)));   // a white wash / hairline
            const v = Math.round(255 * Math.max(0.07, Math.min(0.40, 1 - l)));
            return fmt([v, v + 2, v + 6], 1);
        }
        return fmt(darken(h, Math.min(0.9, s), Math.min(l, 0.6), 0.11), p[3]);   // same hue, deep enough for ~6:1
    }
    /** A background written for dark -> its light-theme counterpart. */
    function surface(c) {
        const p = parse(c); if (!p) return c;
        const [h, s, l] = hsl(p);
        const a = p[3];
        if (s < NEUTRAL) {
            if (l >= 0.32) return c;                                            // a mid grey: a fill, a track
            if (a < 0.6) return c;                                              // a dark wash (a shade, a dimmer): one on white too
            const v = Math.round(255 * Math.min(0.97, Math.max(0.88, 1 - l)));   // a dark grey panel -> a light one
            return fmt([v, v + 1, v + 4], a);
        }
        if (a >= 0.8 && l >= 0.2) return c;                                     // a solid colour: a button, a bar, a fill
        if (a < 0.8 && l >= 0.5) return c;                                      // a light wash (already pale over white)
        return fmt(rgbOf(h, Math.min(0.9, s), 0.9), Math.min(1, a + 0.1));       // a dark tint -> the same hue, pale
    }
    /** A chart series colour -> darker for white paper (and an e-ink panel); greys and dark colours unchanged. */
    function series(c) {
        const p = parse(c); if (!p) return c;
        const [h, s, l] = hsl(p);
        if (s < NEUTRAL || lum(p) <= 0.22) return c;
        return fmt(darken(h, s, l, 0.2), p[3]);
    }
    /** Any colour a canvas draws with (text, lines, fills; one call cannot tell them apart): light greys and whites
     *  as ink, dark greys and dark tints as surfaces, light saturated colours as series; mid and solid colours kept. */
    function canvas(c) {
        const p = parse(c); if (!p) return c;
        const [, s, l] = hsl(p);
        if (s < NEUTRAL) return l >= 0.5 ? ink(c) : l < 0.32 ? surface(c) : c;
        if (lum(p) > 0.22) return series(c);
        return surface(c);
    }
    /** Every colour inside a CSS value through `fn` (hex and rgb()/rgba(); named colours and var() left alone). */
    const COLOR_RE = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;
    const mapValue = (v, fn) => String(v).replace(COLOR_RE, (m) => fn(m));

    const INK_PROPS = /^(color|border(-(top|right|bottom|left))?(-color)?|outline(-color)?|fill|stroke|caret-color|text-decoration(-color)?|column-rule(-color)?)$/;
    const SURFACE_PROPS = /^(background(-color)?)$/;
    /** Is this background value a solid coloured fill (a button, a chip) whose text keeps its own colour? */
    function solidBg(v) {
        for (const m of String(v || '').match(COLOR_RE) || []) {
            const p = parse(m);
            if (p && p[3] >= 0.8) { const [, s, l] = hsl(p); if (s >= NEUTRAL && l >= 0.2 && l <= 0.6) return true; }
        }
        return false;
    }
    /** One rule's declarations -> the changed ones for light, or '' */
    function lightDecls(body) {
        const decls = body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return i < 0 ? null : [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; }).filter(Boolean);
        // a solid coloured background in this rule keeps its text as it is (a button's white label)
        const bg = decls.find(([k]) => SURFACE_PROPS.test(k));
        const solid = !!bg && solidBg(bg[1]);
        const out = [];
        for (const [k, v] of decls) {
            let nv = v;
            if (SURFACE_PROPS.test(k)) nv = mapValue(v, surface);
            else if (k === 'color' && solid) continue;
            else if (INK_PROPS.test(k)) nv = mapValue(v, ink);
            else if (k === 'box-shadow') nv = mapValue(v, (m) => { const p = parse(m); return p && hsl(p)[2] >= 0.5 && hsl(p)[1] < NEUTRAL ? 'rgba(0,0,0,0)' : m; });
            if (nv !== v) out.push(`${k}:${nv}`);
        }
        return out.join(';');
    }
    /** Split a stylesheet's top level into [prelude, body] blocks (strings; comments dropped). */
    function blocks(css) {
        const s = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
        const out = [];
        let depth = 0, start = 0, open = -1;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '{') { if (depth === 0) open = i; depth++; }
            else if (s[i] === '}') { depth--; if (depth === 0) { out.push([s.slice(start, open).trim(), s.slice(open + 1, i)]); start = i + 1; } }
        }
        return out;
    }
    function lightRules(css) {
        const out = [];
        for (const [pre, body] of blocks(css)) {
            if (!pre) continue;
            if (/^@(-webkit-)?keyframes/i.test(pre) || /^@font-face/i.test(pre)) continue;
            if (pre.startsWith('@')) { const inner = lightRules(body); if (inner) out.push(`${pre}{${inner}}`); continue; }
            const d = lightDecls(body);
            if (!d) continue;
            const sel = pre.split(',').map((x) => x.trim()).filter(Boolean).map((x) => `${PREFIX} ${x}`).join(',');
            out.push(`${sel}{${d}}`);
        }
        return out.join('\n');
    }
    const withLight = (css) => { const l = lightRules(css); return l ? `${css}\n/* light theme (ui/shared/themecss.js) */\n${l}` : css; };
    const isLight = () => !!(root.LLTheme && typeof root.LLTheme.isLight === 'function' && root.LLTheme.isLight());
    const isEink = () => !!(root.LLTheme && typeof root.LLTheme.effective === 'function' && root.LLTheme.effective() === 'eink');

    // ---- E-INK'S OWN COLOURS (2026-11-30, Kyle: "my e-ink screen does show basic colors, and e-ink color should have vibrant colors
    // where it uses it so that green or red are clear and don't look like a bunch of gray/black on white for the 'official grid', et al.").
    // THE RULE for everything drawn on E-ink: a colour that means something is a SATURATED SOLID FILL, never a pale tint or a thin
    // coloured edge (a colour panel is weak: those print as grey); outcomes also differ in lightness; and a mark, number or pattern says the
    // same without the colour. ITS INK (2026-12-01, Kyle on the panel: "on the e-ink, black on green isn't very readable, should be white on
    // dark green. the black on yellow also isn't super readable, darker yellow and a white as well perhaps?"): at these sizes
    // white on dark fills reads better than black on mid fills; black only on a light yellow, at larger text. Two light fills keep black at box size: the timeout's orange (a dark orange with white ink reads as a fail on a weak panel) and the upcoming run's grey.
    // Choose an ink by APCA, not by the WCAG ratio (it ranked black on that green, 6.7:1, over white, 3.1:1). Areas with no text on them (the Solve
    // map's cells, the Leaderboard's bars) keep the brighter green and yellow. Light and Dark are not touched. plugins/bench/test/eink.test.js measures it. One palette, as variables for the stylesheets (--eink-<name>,
    // --eink-<name>-ink) and by value for the canvases and inline styles (einkFill): the translation to light above would darken
    // every one of these to the same luminance (the Solve map's pass and fail came out 1.02:1).
    const EINK = {
        pass: ['#004e1e', '#ffffff'], fail: ['#e00000', '#ffffff'], timeout: ['#ff9a00', '#000000'], partial: ['#705400', '#ffffff'],
        running: ['#0050e6', '#ffffff'], special: ['#006428', '#ffffff'], purple: ['#6a1fd0', '#ffffff'], pink: ['#c2007a', '#ffffff'],
        queued: ['#cfcfcf', '#000000'], passArea: ['#00a84a', '#000000'], partialArea: ['#ffe600', '#000000'], excluded: ['#757575', '#000000'], unfinished: ['#c8c8c8', '#000000'], missing: ['#e6e6e6', '#000000'],
    };
    const key = (c) => { const p = parse(c); return p && p.join(','); };
    // the dark theme's value -> the name above: the status palette (ui/shared/leaderboard.js STATUS_COLOR, the bench plugin's), the special
    // pass and unfinished looks (ui/benchmarks/util.js), the grid's legend, the Solve map's excluded / not attempted / queued and running marks
    const EINK_OF = new Map(Object.entries({
        '#34c98a': 'passArea', '#10b981': 'pass', '#d9434b': 'fail', '#ef4444': 'fail', '#f2a03d': 'timeout', '#f59e0b': 'timeout', '#a3a635': 'partial',
        '#166534': 'special', '#8a909b': 'unfinished', '#4a4f5c': 'excluded', 'rgba(148,163,184,0.14)': 'missing', '#60a5fa': 'running', '#93c5fd': 'running',
    }).map(([c, n]) => [key(c), EINK[n][0]]).concat([[key('rgba(17,24,39,0.5)'), '#000000']]));   // the unfinished look's hatching
    /** A colour written for dark that means something -> its E-ink fill, or null (the light theme's counterpart then). */
    const einkFill = (c) => (typeof c === 'string' && EINK_OF.get(key(c))) || null;
    const EINK_PREFIX = ':root[data-theme="light"][data-motion="off"]';   // E-ink, as ui/shared/themepref.js sets it
    const CHIPS = { green: 'pass', emerald: 'pass', lime: 'pass', teal: 'pass', red: 'fail', rose: 'fail', amber: 'partial', orange: 'timeout', yellow: 'partial',
        sky: 'running', blue: 'running', cyan: 'running', indigo: 'running', purple: 'purple', violet: 'purple', fuchsia: 'purple', pink: 'pink' };
    /** E-ink's rules for the app's pages: the palette's variables; the badges (a <span> on a -900 tint: status chips, OFFICIAL, SUPERSEDED;
     *  a panel's tint stays quiet), a tentative one with a dashed edge; the Leaderboard's bars. */
    const einkCss = [
        `${EINK_PREFIX}{${Object.entries(EINK).map(([n, [fill, ink]]) => `--eink-${n}:${fill};--eink-${n}-ink:${ink}`).join(';')}}`,
        ...Object.entries(CHIPS).map(([fam, n]) => `${[40, 50, 60, 70].map((a) => `${EINK_PREFIX} span[class~="bg-${fam}-900/${a}"]`).join(',')}{background-color:var(--eink-${n});color:var(--eink-${n}-ink)}`),
        `${EINK_PREFIX} span[data-tentative]{outline:2px dashed #000;outline-offset:1px}`,
        `${EINK_PREFIX} #cu-board .cu-bar-off{fill:var(--eink-passArea)}`,
        `${EINK_PREFIX} #cu-board .cu-bar-pre{fill:var(--eink-partialArea);stroke:#000}`,
    ].join('\n');
    if (root.document && root.document.head && !root.document.getElementById('eink-style')) {
        const st = root.document.createElement('style');
        st.id = 'eink-style';
        st.textContent = einkCss;
        root.document.head.appendChild(st);
    }
    /** For colours set from JS at draw time: the colour for the theme on screen now. */
    const now = { ink: (c) => (isLight() ? ink(c) : c), surface: (c) => (isLight() ? surface(c) : c), series: (c) => (isLight() ? series(c) : c) };

    // ---- inline colours in the page (2026-11-28): views build HTML with colours in style="" (a transcript's sub-agent
    // badge, a compare pick's colour, the difficulty number, the chips util.js draws) and SVG fill / stroke. While the
    // light theme is on, every element's inline colours go through the same translation -- once when the page is
    // ready, then for each element added or restyled (a MutationObserver). Each element keeps its own colours
    // (ORIG), so going back to dark puts them back. Idempotent, so its own writes end there.
    const STYLE_PROPS = [['color', ink], ['backgroundColor', surface], ['borderTopColor', ink], ['borderRightColor', ink],
        ['borderBottomColor', ink], ['borderLeftColor', ink], ['outlineColor', ink], ['fill', series], ['stroke', series]];
    // E-ink only: the colours that mean something go to its palette first; a gradient or ring of them too (a legend's swatch)
    const eink1 = (fn) => (c) => (isEink() && einkFill(c)) || fn(c);
    const EINK_PROPS = [['backgroundImage', (v) => (isEink() ? mapValue(v, (c) => einkFill(c) || c) : v)], ['boxShadow', (v) => (isEink() ? mapValue(v, (c) => einkFill(c) || c) : v)]];
    const ORIG = new WeakMap();   // element -> { prop: [its own (dark) value, the value put there] }
    function themeElement(el, light) {
        const st = el && el.style;
        if (!st) return;
        let rec = ORIG.get(el);
        const put = (key, cur, want, write, read) => {
            const r = rec && rec[key];
            const own = r && cur === r[1] ? r[0] : cur;               // a value this did not put there is the page's own
            const next = light ? want(own) : own;
            if (next !== cur) { write(next); }
            if (!rec) { rec = {}; ORIG.set(el, rec); }
            rec[key] = [own, read()];
        };
        if (st.length) {
            // a solid coloured background of its own keeps its label as it is (util.js's chips: a green with white
            // text) -- the same rule as lightRules' for a stylesheet
            const solid = solidBg(st.backgroundColor);
            for (const [k, fn] of STYLE_PROPS) {
                const cur = st[k];
                if (!cur || !/#|rgb/i.test(cur)) continue;
                put(k, cur, k === 'color' && solid ? (c) => c : k === 'backgroundColor' || fn === series ? eink1(fn) : fn, (v) => { st[k] = v; }, () => st[k]);
            }
            for (const [k, fn] of EINK_PROPS) {
                const cur = st[k];
                if (!cur || !/#|rgb/i.test(cur) || (!isEink() && !(rec && rec[k]))) continue;   // Light and Dark never had these
                put(k, cur, fn, (v) => { st[k] = v; }, () => st[k]);
            }
        }
        if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
            for (const a of ['fill', 'stroke']) {
                const cur = el.getAttribute(a);
                if (!cur || !/#|rgb/i.test(cur)) continue;
                put(`@${a}`, cur, eink1(series), (v) => el.setAttribute(a, v), () => el.getAttribute(a));
            }
        }
    }
    const SEL = '[style],svg [fill],svg [stroke]';
    function themeTree(node, light) {
        if (!node || node.nodeType !== 1) return;
        themeElement(node, light);
        for (const el of node.querySelectorAll(SEL)) themeElement(el, light);
    }
    let observer = null, everLight = false;
    function syncDom() {
        const doc = root.document;
        if (!doc || !doc.body || typeof root.MutationObserver === 'undefined') return;
        if (isLight()) {
            everLight = true;
            themeTree(doc.body, true);
            if (!observer) {
                observer = new root.MutationObserver((list) => {
                    for (const m of list) {
                        if (m.type === 'attributes') themeElement(m.target, true);
                        else for (const n of m.addedNodes) themeTree(n, true);
                    }
                });
                observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke'] });
            }
        } else {
            if (observer) { observer.disconnect(); observer = null; }
            if (everLight) themeTree(doc.body, false);   // each element's own colours back (elements never translated are left as they are)
        }
    }
    if (root.document && root.LLTheme) {
        root.LLTheme.onChange(syncDom);
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', syncDom); else syncDom();
    }

    const api = { parse, lum, ink, surface, series, canvas, solidBg, themeElement, themeTree, syncDom, lightRules, withLight, isLight, isEink, now, PREFIX, EINK, einkFill, einkCss, EINK_PREFIX };
    root.ThemeCss = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
