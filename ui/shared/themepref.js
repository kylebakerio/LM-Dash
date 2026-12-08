// The page's theme (2026-11-28, Kyle: "the site needs a light-mode. the dark mode looks terrible on e-ink").
// Loaded in <head>, before the stylesheets paint anything: it sets <html data-theme="dark|light"> (and, for E-ink,
// data-motion="off": no animations or fades, each of which is a full refresh on an e-ink panel). tailwind.config.js and
// tailwind.src.css do the rest -- every colour in the app is a variable the attribute swaps.
//
//   Auto    what the device asks for: an e-ink screen (CSS `update: slow`) -> E-ink, `prefers-color-scheme: light`
//           -> Light, else Dark. E-ink readers do not all say what they are, hence the explicit choices.
//   Dark    the theme the app always had
//   Light   paper-white, near-black ink, for daylight and e-ink
//   E-ink   Light with nothing moving and firmer borders, and its own vivid colours (2026-11-30, Kyle: "e-ink color should have vibrant
//           colors where it uses it so that green or red are clear and don't look like a bunch of gray/black on white"): the rule and
//           the palette are in ui/shared/themecss.js (EINK), under data-theme="light" + data-motion="off", which only E-ink sets together
//
// The choice is this device's (localStorage `lmdash.theme`, else `lldash.theme` from before LM-Dash; a private window or blocked storage falls back to Auto
// every load). `?theme=light` (or dark / eink / auto) in the address picks it and keeps it -- for a reader's bookmark or
// an installed app's start page. Any element with `data-theme-toggle` becomes the switch: a click steps to the next
// choice, and its `[data-theme-label]` child (or the element itself) shows the current one.
//
// window.LLTheme = { CHOICES, LABEL, choice(), effective(), isLight(), set(choice), next(), onChange(fn) }
// (ui/shared/theme.js re-inks the charts on a change; ui/shared/relcolor.js reads isLight()).
(function (root) {
    'use strict';
    if (!root || !root.document) return;
    const KEY = 'lmdash.theme';
    const OLD_KEY = 'lldash.theme';   // the key before the project became LM-Dash (2026-12-08): read when the new one is unset
    const CHOICES = ['auto', 'dark', 'light', 'eink'];
    const LABEL = { auto: 'Auto', dark: 'Dark', light: 'Light', eink: 'E-ink' };
    const doc = root.document;
    const mq = (q) => { try { return root.matchMedia ? root.matchMedia(q) : null; } catch { return null; } };
    const valid = (v) => (CHOICES.includes(v) ? v : null);
    function stored() { try { return valid(root.localStorage.getItem(KEY)) || valid(root.localStorage.getItem(OLD_KEY)); } catch { return null; } }
    function store(v) { try { root.localStorage.setItem(KEY, v); } catch { /* storage blocked: this load only */ } }
    function fromUrl() { try { return valid(new URLSearchParams(root.location.search).get('theme')); } catch { return null; } }

    /** A choice -> the theme it shows on this device: 'dark' | 'light' | 'eink'. */
    function resolve(choice) {
        if (choice !== 'auto') return choice;
        const slow = mq('(update: slow)');
        if (slow && slow.matches) return 'eink';
        const light = mq('(prefers-color-scheme: light)');
        return light && light.matches ? 'light' : 'dark';
    }

    const asked = fromUrl();
    let choice = asked || stored() || 'auto';
    if (asked) store(asked);
    const listeners = [];

    function label(el) {
        const eff = resolve(choice);
        const text = choice === 'auto' ? `Auto (${LABEL[eff]})` : LABEL[choice];
        const slot = el.querySelector('[data-theme-label]') || el;
        slot.textContent = choice === 'auto' ? 'Auto' : LABEL[choice];
        const next = CHOICES[(CHOICES.indexOf(choice) + 1) % CHOICES.length];
        el.title = `Theme: ${text}. Click for ${LABEL[next]}.`;
        el.setAttribute('aria-label', `Theme: ${text}`);
    }
    function apply() {
        const eff = resolve(choice);
        const el = doc.documentElement;
        el.setAttribute('data-theme', eff === 'dark' ? 'dark' : 'light');
        if (eff === 'eink') el.setAttribute('data-motion', 'off'); else el.removeAttribute('data-motion');
        el.classList.toggle('dark', eff === 'dark');
        const meta = doc.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', eff === 'dark' ? '#0a0a0a' : '#ffffff');
        for (const b of doc.querySelectorAll('[data-theme-toggle]')) label(b);
        const st = api.state();
        for (const fn of listeners) { try { fn(st); } catch (err) { console.warn('[theme]', err && err.message); } }
    }

    const api = {
        CHOICES, LABEL,
        choice: () => choice,
        effective: () => resolve(choice),
        isLight: () => resolve(choice) !== 'dark',
        state: () => ({ choice, effective: resolve(choice), light: resolve(choice) !== 'dark' }),
        set(v) { if (!valid(v)) return; choice = v; store(v); apply(); },
        next() { api.set(CHOICES[(CHOICES.indexOf(choice) + 1) % CHOICES.length]); },
        onChange(fn) { if (typeof fn === 'function') listeners.push(fn); },
    };
    root.LLTheme = api;
    apply();
    // Auto follows the device when it changes (a laptop's sunset switch)
    for (const q of ['(prefers-color-scheme: light)', '(update: slow)']) {
        const m = mq(q);
        if (m && m.addEventListener) m.addEventListener('change', () => { if (choice === 'auto') apply(); });
    }
    // the switches: bound once the page's markup exists
    function bind() {
        for (const b of doc.querySelectorAll('[data-theme-toggle]')) {
            if (b.dataset.themeBound) continue;
            b.dataset.themeBound = '1';
            b.addEventListener('click', () => api.next());
            label(b);
        }
    }
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind); else bind();
    api.bind = bind;   // markup added later (a plugin's page) can call it
})(typeof window !== 'undefined' ? window : null);
