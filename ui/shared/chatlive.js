// The chat's live pieces, shared by the web chat (script.js) and the agent chats (ui/occhat) -- 2026-12-07, Kyle:
//   - "timestamps on chat messages": fmtTime, the local time alone today, the day and time before today
//   - "prompt-processing progress shown like the transcript viewer": prefillText / prefillEta / prefillStrip / paintPrefill,
//     a thin bar (the engine's own fraction; moving stripes when it gives none) over one line of words
//   - "a finished thinking block keeps its last two sentences visible (frozen)": lastSentences
//   - "when generation is too fast to read, show random sentences from the live thinking block fading in and out":
//     rateMeter (chars per second, with a gap between going fast and coming back), sentences + pickSentence (whole
//     sentences, the newest most often, never the same twice in a row) and flashController (the timer and the fades;
//     no fades with reduced motion, and on e-ink -- data-motion="off" -- a plain swap every few seconds)
// Words carry every state (e-ink has no colour to lean on). A classic script (the page loads it before script.js; the
// agent chat's module imports it too): it sets globalThis.ChatLive and, under Node, module.exports.
(function (root) {
    'use strict';
    if (root.ChatLive) { if (typeof module === 'object' && module && module.exports) module.exports = root.ChatLive; return; }

    const finite = (v) => typeof v === 'number' && Number.isFinite(v);

    // ---------------------------------------------------------------- time
    function toMs(v) {
        if (v == null || v === '') return null;
        if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
        const n = typeof v === 'number' ? v : Date.parse(String(v));
        return Number.isFinite(n) && n > 0 ? n : null;
    }
    /** A message's time, compact: "4:19 PM" today, "Dec 6 4:19 PM" before. {now, timeZone, locale} for tests. */
    function fmtTime(v, { now = Date.now(), timeZone, locale } = {}) {
        const ms = toMs(v);
        if (ms == null) return '';
        const d = new Date(ms);
        const tz = timeZone ? { timeZone } : {};
        let time, day, today;
        try {
            time = d.toLocaleTimeString(locale, { ...tz, hour: 'numeric', minute: '2-digit' });
            day = d.toLocaleDateString(locale, { ...tz, year: 'numeric', month: 'numeric', day: 'numeric' });
            today = new Date(now).toLocaleDateString(locale, { ...tz, year: 'numeric', month: 'numeric', day: 'numeric' });
        } catch { return ''; }
        if (day === today) return time;
        let short;
        try { short = d.toLocaleDateString(locale, { ...tz, day: 'numeric', month: 'short' }); } catch { short = day; }
        return `${short} ${time}`;
    }
    /** The same, with seconds, for a tooltip. */
    function fullTime(v) { const ms = toMs(v); return ms == null ? '' : new Date(ms).toLocaleString(); }

    function fmtDur(secs) {
        const s = Math.max(0, Math.round(Number(secs) || 0)), m = Math.floor(s / 60), h = Math.floor(m / 60);
        return h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
    }

    // ---------------------------------------------------------------- sentences
    const ENDED = /[.!?…]["'”’)\]]*$/;
    /** The whole sentences of a text: ends at . ! ? followed by a space, or at a line break. The unfinished tail is left
     *  out while the text still grows (final: true counts it). */
    function sentences(text, { final = false } = {}) {
        const t = String(text || '');
        if (!t.trim()) return [];
        const out = [];
        const lines = t.split(/\n+/);
        lines.forEach((line, li) => {
            const parts = line.split(/(?<=[.!?…]["'”’)\]]*)\s+/);
            parts.forEach((p, pi) => {
                const s = p.trim();
                if (!s) return;
                if (li === lines.length - 1 && pi === parts.length - 1 && !ENDED.test(s) && !final) return;
                out.push(s);
            });
        });
        return out;
    }
    /** A finished block's last n sentences (its final fragment counts), the front cut when longer than maxChars. */
    function lastSentences(text, n = 2, maxChars = 320) {
        const s = sentences(text, { final: true }).slice(-n).join(' ');
        return s.length > maxChars ? `…${s.slice(-maxChars)}` : s;
    }
    /** The index of the next sentence to show: one of the newest `recent`, never `prev` again (when there is a choice). */
    function pickSentence(list, prev = -1, rand = Math.random, recent = 12) {
        const n = (list && list.length) || 0;
        if (!n) return -1;
        if (n === 1) return 0;
        const lo = Math.max(0, n - recent), span = n - lo;
        let j = lo + Math.min(span - 1, Math.floor(rand() * span));
        if (j === prev) j = lo + ((j - lo + 1) % span);
        return j;
    }

    // ---------------------------------------------------------------- speed
    /** Chars per second of a growing text over the last windowMs; fast() goes on above `enter` and off only under
     *  `exit` (no flicker at the edge). push(length, timeMs). */
    // minSpanMs: a rate needs readings at least this far apart (two tokens a millisecond apart are no speed)
    function rateMeter({ enter = 45, exit = 25, windowMs = 2500, minSpanMs = 400 } = {}) {
        let samples = [];
        let fast = false;
        const span = () => (samples.length < 2 ? 0 : samples[samples.length - 1].t - samples[0].t);
        const rate = () => {
            if (span() < minSpanMs) return 0;
            const a = samples[0], b = samples[samples.length - 1];
            return Math.max(0, (b.len - a.len) / ((b.t - a.t) / 1000));
        };
        return {
            push(len, t) {
                samples.push({ len: Number(len) || 0, t: Number(t) || 0 });
                const from = samples[samples.length - 1].t - windowMs;
                samples = samples.filter((s) => s.t >= from);
                if (span() < minSpanMs) return fast;   // too soon to say: the mode stays
                const r = rate();
                if (!fast && r > enter) fast = true;
                else if (fast && r < exit) fast = false;
                return fast;
            },
            rate,
            fast: () => fast,
        };
    }

    // ---------------------------------------------------------------- prompt reading
    /** The words under the bar: "reading the prompt · 52% · 9,000 new tokens · 950 t/s · ~10s left". From the dashboard's
     *  PREFILL_PROGRESS line: progress is llama.cpp's fraction of the whole prompt (cached part included), nTokens the
     *  tokens read so far (new ones), tps the reading speed. */
    function prefillText({ progress, nTokens, tps } = {}, etaSecs = null) {
        const bits = ['reading the prompt'];
        if (finite(progress)) bits.push(`${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`);
        if (finite(nTokens) && nTokens > 0) bits.push(`${Math.round(nTokens).toLocaleString('en-US')} new tokens`);
        if (finite(tps) && tps > 0) bits.push(`${Math.round(tps).toLocaleString('en-US')} t/s`);
        if (finite(etaSecs) && etaSecs >= 0) bits.push(`~${fmtDur(etaSecs)} left`);
        return bits.join(' · ');
    }
    /** The time left from the rate of PROGRESS over wall time (not token counts: the cached prefix is in the fraction,
     *  not in the count). -> {state, secs | null}; a lower progress than the last one is a new request. */
    function prefillEta(state, progress, now) {
        if (!finite(progress)) return { state, secs: null };
        if (!state || progress < state.lastP) return { state: { p0: progress, t0: now, lastP: progress }, secs: null };
        const st = { ...state, lastP: progress };
        const dp = progress - st.p0;
        return { state: st, secs: dp > 0.005 && progress < 1 ? ((1 - progress) * (now - st.t0)) / dp / 1000 : null };
    }

    const CSS = `
.cl-prefill{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:var(--surface-1);min-width:0;max-width:100%;box-sizing:border-box}
.cl-prefill[hidden]{display:none}
.cl-track{position:relative;height:4px;border-radius:999px;background:var(--accent-soft, rgba(99,102,241,.16));overflow:hidden}
.cl-fill{position:absolute;inset:0 auto 0 0;width:0;border-radius:999px;background:linear-gradient(90deg,var(--accent),var(--accent-line, var(--accent)),var(--accent));background-size:200% 100%;animation:cl-sheen 1.1s linear infinite;transition:width .6s ease-out}
.cl-prefill.is-indet .cl-fill{width:100%;transition:none;opacity:.7;background-image:linear-gradient(45deg,rgba(255,255,255,.35) 25%,transparent 25%,transparent 50%,rgba(255,255,255,.35) 50%,rgba(255,255,255,.35) 75%,transparent 75%,transparent);background-color:var(--accent);background-size:12px 12px;animation:cl-stripes .6s linear infinite}
.cl-words{display:flex;align-items:center;gap:6px;font:500 11px/1.35 var(--font-mono, ui-monospace, monospace);color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cl-words>span:last-child{overflow:hidden;text-overflow:ellipsis}
.cl-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--accent);animation:cl-pulse 1s ease-in-out infinite}
.cl-flash{transition:opacity .3s ease}
.chat-unread{margin-left:4px;min-width:18px;padding:0 5px;border-radius:999px;background:var(--accent);color:var(--surface-1, #fff);font:700 10.5px/17px var(--font-mono, ui-monospace, monospace);text-align:center}
.chat-unread[hidden]{display:none}
.reasoning-line{padding:6px 12px 8px;font-size:12px;line-height:1.45;font-style:italic;color:var(--text-muted);cursor:pointer}
.reasoning-line>span{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.reasoning-line[hidden],.reasoning-body[hidden]{display:none}
.cl-flash.is-out{opacity:0}
@keyframes cl-sheen{from{background-position:200% 0}to{background-position:0 0}}
@keyframes cl-stripes{from{background-position:12px 0}to{background-position:0 0}}
@keyframes cl-pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.15)}}
@media (prefers-reduced-motion: reduce){.cl-fill,.cl-dot{animation:none!important}.cl-flash{transition:none!important}}
`;
    function ensureStyle(doc) {
        if (!doc || !doc.head || doc.getElementById('chatlive-style')) return;
        const st = doc.createElement('style');
        st.id = 'chatlive-style';
        st.textContent = CSS;
        doc.head.appendChild(st);
    }
    /** The bar and its words (role=status: a screen reader hears the words). */
    function prefillStrip(doc) {
        ensureStyle(doc);
        const box = doc.createElement('div');
        box.className = 'cl-prefill';
        box.setAttribute('role', 'status');
        box.setAttribute('data-cl-prefill', '');
        const track = doc.createElement('div'); track.className = 'cl-track';
        const fill = doc.createElement('div'); fill.className = 'cl-fill';
        track.appendChild(fill);
        const words = doc.createElement('div'); words.className = 'cl-words';
        const dot = doc.createElement('span'); dot.className = 'cl-dot'; dot.setAttribute('aria-hidden', 'true');
        const txt = doc.createElement('span');
        words.append(dot, txt);
        box.append(track, words);
        return box;
    }
    function paintPrefill(box, data, etaSecs = null) {
        if (!box) return;
        const p = data && finite(data.progress) ? Math.max(0, Math.min(1, data.progress)) : null;
        box.classList.toggle('is-indet', p == null);
        const fill = box.querySelector('.cl-fill');
        if (fill) fill.style.width = p == null ? '' : `${(p * 100).toFixed(1)}%`;
        const txt = box.querySelector('.cl-words > span:last-child');
        const text = prefillText(data || {}, etaSecs);
        if (txt && txt.textContent !== text) txt.textContent = text;
        box.title = text;
    }

    // ---------------------------------------------------------------- the fast-thinking line
    /** How things may move here: 'off' (e-ink: data-motion="off" on <html>), 'reduced' (the OS asks for less motion), 'full'. */
    function motion(doc) {
        const de = doc && doc.documentElement;
        if (de && de.getAttribute && de.getAttribute('data-motion') === 'off') return 'off';
        try { if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'reduced'; } catch { /* none */ }
        return 'full';
    }
    const PERIOD = { full: 2600, reduced: 3500, off: 4500 };
    /** Whole sentences from a growing text, one at a time, in `line`: a fade out and in (full motion) or a plain swap
     *  (reduced motion, e-ink). update(text) as it grows; start() / stop(). It stops itself once `line` leaves the page. */
    function flashController(line, { rand = Math.random } = {}) {
        const doc = line.ownerDocument;
        let list = [], prev = -1, timer = null, fadeT = null;
        line.classList.add('cl-flash');
        // the first sentence comes at once; each next one fades out and in (full motion) or is swapped
        function show(first = false) {
            if (line.isConnected === false) { stop(); return; }
            if (doc && doc.hidden && !first) return;   // nobody reads it while the page is hidden
            const j = pickSentence(list, prev, rand);
            if (j < 0) return;
            prev = j;
            const text = list[j];
            if (!first && motion(doc) === 'full') {
                line.classList.add('is-out');
                clearTimeout(fadeT);
                fadeT = setTimeout(() => { line.textContent = text; line.title = text; line.classList.remove('is-out'); }, 300);
                if (fadeT && fadeT.unref) fadeT.unref();
            } else { line.textContent = text; line.title = text; }
        }
        function start() {
            if (timer) return;
            show(true);
            timer = setInterval(show, PERIOD[motion(doc)]);
            if (timer && timer.unref) timer.unref();
        }
        function stop() {
            if (timer) clearInterval(timer);
            clearTimeout(fadeT);
            timer = null; fadeT = null;
            line.classList.remove('is-out');
        }
        return {
            update(text) { list = sentences(text); if (timer && !line.textContent) show(true); },
            start, stop,
            running: () => !!timer,
        };
    }

    // ---------------------------------------------------------------- the Chat tab's badge
    /** Replies that came while the Chat tab was not in front (another tab, or the app in the background): a count on the
     *  tab, in words for e-ink and screen readers, and on the installed app's icon where the browser badges one. reply()
     *  when one finishes, viewed() when the chat is in front again. appBadge: {set(n), clear()} (navigator's by default). */
    function unreadBadge({ tab, isShown = () => false, appBadge = null } = {}) {
        let n = 0;
        const nav = typeof navigator === 'object' && navigator ? navigator : null;
        const app = appBadge || {
            set: (k) => { try { if (nav && nav.setAppBadge) nav.setAppBadge(k).catch(() => {}); } catch { /* none */ } },
            clear: () => { try { if (nav && nav.clearAppBadge) nav.clearAppBadge().catch(() => {}); } catch { /* none */ } },
        };
        const label = tab ? (tab.textContent || 'Chat').trim() : 'Chat';
        function paint() {
            if (!tab) return;
            ensureStyle(tab.ownerDocument);
            let pill = tab.querySelector('[data-chat-unread]');
            if (!pill) {
                pill = tab.ownerDocument.createElement('span');
                pill.setAttribute('data-chat-unread', '');
                pill.className = 'chat-unread';
                pill.setAttribute('aria-hidden', 'true');
                tab.appendChild(pill);
            }
            pill.textContent = n ? String(n) : '';
            pill.hidden = !n;
            const words = `${n} new repl${n === 1 ? 'y' : 'ies'}`;
            tab.setAttribute('aria-label', n ? `${label}, ${words}` : label);
            if (n) tab.title = `${words} in the chat`; else tab.removeAttribute('title');
        }
        return {
            reply() { if (isShown()) return; n += 1; paint(); app.set(n); },
            viewed() { if (!n) return; n = 0; paint(); app.clear(); },
            count: () => n,
        };
    }

    const api = { unreadBadge, fmtTime, fullTime, fmtDur, sentences, lastSentences, pickSentence, rateMeter, prefillText, prefillEta, ensureStyle, prefillStrip, paintPrefill, motion, flashController };
    root.ChatLive = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
