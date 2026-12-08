// The page's memory diet (2026-12-07, Kyle: his 4 GB tablet kills the installed app in the background when he switches
// apps; phones are fine). Measured first (headless Chrome, tablet width, the Lab manager's long thread, 10 min, the live
// telemetry stream): the JS heap was small (13-30 MiB), the weight was the DOM (~35k nodes, most of them the transcript)
// and a page that kept working while hidden (~2.3 s of CPU a minute: the 1 Hz stream parsed and its log lines handled).
// And one slow leak: every telemetry tick kept for 5.5 h (~34 MiB of heap at the old cap of 20,000).
//   thinSamples(samples, cap)      over the cap: the newest half kept whole, the older part thinned (every other one,
//                                  the first always kept) -- a long session stays bounded and still spans from its start
//   streamWhileShown({doc, ...})   the page hidden past graceMs: close() (the status stream); shown again: open()
//   transcriptWindow(entries, n)   the newest n entries of a transcript and how many are not drawn ("show earlier")
// A classic script (loaded before script.js; ui/occhat imports it too): globalThis.PageDiet and, under Node, module.exports.
(function (root) {
    'use strict';
    if (root.PageDiet) { if (typeof module === 'object' && module && module.exports) module.exports = root.PageDiet; return; }

    function thinSamples(samples, cap) {
        if (!Array.isArray(samples) || samples.length <= cap) return samples;
        const keepNew = Math.floor(cap / 2);
        const newer = samples.slice(samples.length - keepNew);
        let older = samples.slice(0, samples.length - keepNew);
        do older = older.filter((_, i) => i % 2 === 0);
        while (older.length + newer.length > cap && older.length > 1);
        return older.concat(newer);
    }

    function streamWhileShown({ doc = root.document, graceMs = 20000, close, open, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
        let timer = null, closed = false;
        const onVis = () => {
            if (doc.hidden) {
                if (timer || closed) return;
                timer = setTimer(() => { timer = null; if (doc.hidden && !closed) { closed = true; try { close(); } catch { /* the caller's */ } } }, graceMs);
                return;
            }
            if (timer) { clearTimer(timer); timer = null; }
            if (closed) { closed = false; try { open(); } catch { /* the caller's */ } }
        };
        if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', onVis);
        return { closed: () => closed, dispose: () => { if (doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', onVis); if (timer) clearTimer(timer); } };
    }

    function transcriptWindow(entries, size) {
        const list = Array.isArray(entries) ? entries : [];
        if (!(size > 0) || list.length <= size) return { shown: list, hidden: 0 };
        return { shown: list.slice(list.length - size), hidden: list.length - size };
    }

    const api = { thinSamples, streamWhileShown, transcriptWindow };
    root.PageDiet = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
