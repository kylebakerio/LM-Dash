// Chart.js defaults that match the app's design tokens (tailwind.src.css :root). Loaded right
// after vendor/chart.js, before any chart is built, so every chart inherits the font, ink,
// gridlines and tooltip skin unless it sets its own. Charts that pass explicit colors keep them.
//
// LIGHT THEME (2026-11-28; ui/shared/themepref.js). Every chart in the app -- and the hand-drawn ones (the Results
// page's solve map, labels, halos, bands) -- is written in dark-theme colours, much of it straight onto the canvas.
// So the colours are translated in ONE place, as they are drawn: each chart's 2D context gets fillStyle / strokeStyle
// / shadowColor setters (and gradient stops) that pass every colour through ThemeCss.canvas (ui/shared/themecss.js)
// while the light theme is on: light greys and whites (text, gridlines) become dark ink, dark panels (a tooltip, a
// label's back) become light, and light saturated series (a #60a5fa line) darken in their own hue -- on an e-ink
// panel a pale line is no line. On dark they pass through untouched. The chart options and these defaults stay
// dark-theme values on both themes: converting them too would convert twice (a background made light by the options
// would read as text to the canvas and come out dark). A theme change redraws the charts on screen.
(function chartTheme() {
    if (typeof Chart === 'undefined') return;
    const d = Chart.defaults;
    const isLight = () => !!(globalThis.LLTheme && globalThis.LLTheme.isLight());
    const TC = globalThis.ThemeCss || null;
    const isEink = () => !!(globalThis.LLTheme && typeof globalThis.LLTheme.effective === 'function' && globalThis.LLTheme.effective() === 'eink');

    // the dark theme's tokens (tailwind.src.css :root), as constants: on light the canvas translates them
    d.font.family = '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif';   // tailwind.src.css --font-sans
    d.font.size = 11;
    d.color = '#a1a1a1';
    d.borderColor = 'rgba(255,255,255,0.06)';

    // Lines: 2px with round joins; hovered points grow a little.
    d.elements.line.borderWidth = 2;
    d.elements.line.borderCapStyle = 'round';
    d.elements.line.borderJoinStyle = 'round';
    d.elements.point.hoverRadius = 4;
    d.elements.point.hoverBorderWidth = 2;

    // Legends: small round swatches instead of 40px boxes.
    const legend = d.plugins.legend.labels;
    legend.usePointStyle = true;
    legend.pointStyle = 'circle';
    legend.boxWidth = 7;
    legend.boxHeight = 7;
    legend.padding = 12;

    const tt = d.plugins.tooltip;
    tt.backgroundColor = 'rgba(19,19,19,0.96)';
    tt.borderColor = '#383838';
    tt.borderWidth = 1;
    tt.titleColor = '#ededed';
    tt.bodyColor = '#bdbdbd';
    tt.footerColor = '#808080';
    tt.padding = 10;
    tt.cornerRadius = 8;
    tt.caretSize = 5;
    tt.boxPadding = 4;
    tt.usePointStyle = true;
    tt.titleFont = { weight: '600', size: 11.5 };
    tt.bodyFont = { size: 11 };
    tt.bodySpacing = 4;

    // ---- the canvas translation
    const CACHE = new Map();
    function canvasColor(v) {
        if (typeof v !== 'string' || !TC || !isLight()) return v;
        const eink = isEink(), k = eink ? `e|${v}` : v;   // E-ink has its own colours (2026-11-30): a theme's answer is not the other's
        let out = CACHE.get(k);
        if (out === undefined) { out = (eink && TC.einkFill(v)) || TC.canvas(v); if (CACHE.size > 4000) CACHE.clear(); CACHE.set(k, out); }
        return out;
    }
    const PROTO = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null;
    /** Theme a 2D context in place (a Chart.js chart's, or a hand-drawn canvas's: call it once); returns it. */
    function themeCanvas(ctx) {
        if (!ctx || !PROTO || ctx.$lldashThemed) return ctx;
        for (const k of ['fillStyle', 'strokeStyle', 'shadowColor']) {
            const desc = Object.getOwnPropertyDescriptor(PROTO, k);
            if (!desc || !desc.set) continue;
            Object.defineProperty(ctx, k, { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, canvasColor(v)); } });
        }
        for (const k of ['createLinearGradient', 'createRadialGradient', 'createConicGradient']) {
            const make = ctx[k];
            if (typeof make !== 'function') continue;
            ctx[k] = function themedGradient(...args) {
                const g = make.apply(this, args);
                const add = g.addColorStop;
                g.addColorStop = (offset, color) => add.call(g, offset, canvasColor(color));
                return g;
            };
        }
        Object.defineProperty(ctx, '$lldashThemed', { value: true });
        return ctx;
    }
    Chart.register({ id: 'lldashTheme', beforeInit: (chart) => { themeCanvas(chart.ctx); } });

    // a theme change: the charts on screen draw again (hand-drawn canvases redraw on their next paint)
    if (globalThis.LLTheme) {
        globalThis.LLTheme.onChange(() => {
            for (const chart of Object.values(Chart.instances || {})) {
                try { chart.update('none'); } catch { /* a chart mid-teardown */ }
            }
        });
    }
    globalThis.ChartTheme = { isLight, themeCanvas, canvasColor };
})();
