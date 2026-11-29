/** @type {import('tailwindcss').Config} */
// vendor/tailwind.css is a STATIC build of this config: run `npm run build:css` after adding a
// class that has never been used before, or it silently does nothing. ui/ is scanned too -- it
// used to be left out, which is why index.html once carried a hand-written block of missing rules.
//
// `gray` and `indigo` are remapped rather than renamed: ~2,000 class uses across index.html,
// script.js and ui/ already speak gray-500 (muted) / gray-800 (borders) / gray-900 (cards) /
// indigo-400 (accent), so restyling the palette restyles the whole app with no markup churn.
// Keep the step roles intact: 950 page, 900 card, 850 raised, 800 border/input, 700 strong
// border, 600 disabled, 500 muted text, 400 secondary, 300-100 primary.
//
// LIGHT THEME (2026-11-28, Kyle: "the site needs a light-mode. the dark mode looks terrible on e-ink"). The same lever
// again: every palette colour is a CSS variable (`rgb(var(--c-gray-900) / <alpha-value>)`, so `bg-yellow-900/40` still
// works), set for the dark theme on :root and swapped under :root[data-theme="light"] (ui/shared/themepref.js sets the
// attribute before the first paint). No markup changes and no `dark:` variants:
//   gray     the light scale below, by ROLE: 950 page -> near-white, 100 primary text -> near-black. Tuned for e-ink:
//            the muted text (500) stays dark enough to read on a grayscale panel, the borders (800 / 700) stay visible.
//   colours  shades used as TEXT on the dark theme (200-500) take the dark palette's 700-800 (red-400 text -> red-700),
//            (a 500, often faded further with /80, takes 800), the tinted panel shades (800-950) take the light ones (bg-yellow-900/40 -> yellow-100/40), and the solid
//            button shades (600 / 700) stay as they are.
//   white    `text-white` is the dark theme's brightest ink (headings, titles): on light it is the darkest. A solid
//            coloured background (bg-indigo-600, bg-red-500 ...) puts white back for its own text (tailwind.src.css).
// A colour family not listed in THEMED keeps Tailwind's fixed palette (the same on both themes): add it here first.
const defaults = require('tailwindcss/colors');
const plugin = require('tailwindcss/plugin');

const GRAY = {
  50: '#f6f7f9', 100: '#eceef3', 200: '#d9dce4', 300: '#b9bec9', 400: '#959cab', 500: '#747b8c',
  600: '#525867', 700: '#363a47', 800: '#252832', 850: '#1b1e26', 900: '#14161c', 950: '#0c0d11',
};
// light: by role (see above). 900 cards are white on a 950 page a step off white; e-ink panels show both as paper.
const GRAY_LIGHT = {
  50: '#000000', 100: '#0b0c0e', 200: '#131417', 300: '#1c1e22', 400: '#2e3137', 500: '#474b53',
  600: '#5d626c', 700: '#9ea2ab', 800: '#d4d6db', 850: '#eceef1', 900: '#ffffff', 950: '#f5f6f8',
};
const INDIGO = {
  50: '#eef0ff', 100: '#e0e3ff', 200: '#c7cbff', 300: '#a6acff', 400: '#8c91fd', 500: '#7275f4',
  600: '#5f5de6', 700: '#4e4ac9', 800: '#3e3ba1', 900: '#33327f', 950: '#1d1c48',
};
const THEMED = ['slate', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'violet', 'purple', 'fuchsia', 'pink', 'rose'];
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
// light theme: shade -> the dark palette's shade whose colour it takes
const LIGHT_FROM = { 50: 950, 100: 900, 200: 800, 300: 800, 400: 700, 500: 800, 600: 600, 700: 700, 800: 300, 900: 100, 950: 50 };

const triplet = (hex) => { const h = hex.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(' '); };
const varColor = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

const families = { gray: GRAY, indigo: INDIGO, ...Object.fromEntries(THEMED.map((f) => [f, defaults[f]])) };
const colors = { white: varColor('white') };
const dark = { '--c-white': '255 255 255' };
const light = { '--c-white': triplet(GRAY_LIGHT[100]) };
for (const [fam, pal] of Object.entries(families)) {
  colors[fam] = {};
  for (const shade of Object.keys(pal)) {
    colors[fam][shade] = varColor(`${fam}-${shade}`);
    dark[`--c-${fam}-${shade}`] = triplet(pal[shade]);
    light[`--c-${fam}-${shade}`] = triplet(fam === 'gray' ? GRAY_LIGHT[shade] : pal[LIGHT_FROM[shade]]);
  }
}
// Solid coloured backgrounds keep white text on the light theme (bg-indigo-600 text-white, a bg-red-500 badge ...)
const SOLID = [];
for (const fam of ['indigo', ...THEMED]) for (const s of [500, 600, 700]) SOLID.push(`[class~="bg-${fam}-${s}"]`, `[class*="bg-${fam}-${s}/"]`);

module.exports = {
  darkMode: 'class',
  // the core's page and the plugins' (the bench plugin's page modules use this build: TRANSITIONAL-BENCH, until it
  // ships its own stylesheet; the public site's pages, now in ai-lab-public, use it too)
  content: ['./index.html', './script.js', './ui/**/*.{js,html}', './plugins/*/ui/**/*.{js,html}', './plugins/*/public/**/*.{js,html}'],
  theme: {
    extend: {
      colors,
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => {
      addBase({
        ':root': dark,
        ':root[data-theme="light"]': light,
        [SOLID.map((s) => `:root[data-theme="light"] ${s}`).join(',\n')]: { '--c-white': '255 255 255' },
      });
    }),
  ],
};
// for tests and tools (test/theme.test.js): the palettes and the mapping, not a Tailwind key
module.exports.lldashTheme = { GRAY, GRAY_LIGHT, INDIGO, THEMED, LIGHT_FROM, SHADES };
