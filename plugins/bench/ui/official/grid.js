// THE OFFICIAL GRID'S PAGE (2026-11-28; the data: lib/officialgrid.js, GET /api/official-grid). Kyle 11-28: "a table with
// these eight rows as rows and the tests as columns, with each box holding time tokens, result, with a click bringing up
// details on the run ... estimated strength numbers and confidence numbers by the row header on the left."
//
// One module for both places it shows: the lab dashboard's Official tab (ui/official/index.js: a click also opens the run in
// Live) and the public site's /official page (the site's assets/site.js: a click also links the model's Results page). It
// imports nothing, so the public page loads only this file and one small JSON. Its own styles are scoped to `.og` and
// injected once (neither page's vendored Tailwind build has every class a grid needs).
//
//   a row     the entry's model, its arm (upgraded / plain) and config; its estimated strength /100 with its 95% range as on the
//             Leaderboard (the hover says where each end comes from); attempts passed / counted, problems run / in the set
//   a column  one problem of the set: L2 first, then L3; a composite (several bugs in one task) is marked and counts bugs fixed
//   a box     its counted attempts in order (up to 3): the result and the hidden tests' assertion count (a composite: bugs
//             fixed), wall time, tokens in / out. Green pass, red fail, amber TIMEOUT, olive a composite's partial fix
//   a click   the box's attempts in full in a panel: status, assertions, time, tokens, started, fresh / leveraged, and
//             (the lab) the task driver's start choice, the battery and a link into Live

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Seconds -> "42s", "7m", "1h05". */
export function fmtWall(s) {
    const v = Number(s);
    if (s == null || !Number.isFinite(v) || v < 0) return '—';
    if (v < 60) return `${Math.round(v)}s`;
    if (v < 3600) return `${Math.round(v / 60)}m`;
    const h = Math.floor(v / 3600), m = Math.round((v - h * 3600) / 60);
    return m === 60 ? `${h + 1}h00` : `${h}h${String(m).padStart(2, '0')}`;
}
/** A token count -> "850", "35k", "1.2M". */
export function fmtTok(n) {
    const v = Number(n);
    if (n == null || !Number.isFinite(v)) return '—';
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1000) return `${Math.round(v / 1000)}k`;
    return String(Math.round(v));
}
const fmtNum = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US'));
const fmtWhen = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'; };

/** One attempt -> its kind: 'pass' | 'partial' (a composite with some bugs fixed) | 'timeout' | 'fail'. */
export function attemptKind(a) {
    if (!a) return 'none';
    if (a.solved) return 'pass';
    if (a.bugs && a.bugs.of && a.bugs.fixed > 0) return 'partial';
    return a.status === 'TIMEOUT' ? 'timeout' : 'fail';
}
/** One attempt's result in a few characters: "✓ 1/1", "✗ 0/3", "◐ 5/9 bugs", "⏱ 0/1". The count is the hidden tests' assertions
 *  passed / total (a composite: bugs fixed / bugs); never a test's name. */
export function resultText(a) {
    const k = attemptKind(a);
    const mark = { pass: '✓', partial: '◐', timeout: '⏱', fail: '✗' }[k] || '·';
    if (a.bugs && a.bugs.of) return `${mark} ${a.bugs.fixed ?? '?'}/${a.bugs.of}`;
    if (a.assertions && a.assertions.total) return `${mark} ${a.assertions.passed}/${a.assertions.total}`;
    return `${mark} ${k === 'pass' ? 'pass' : a.status === 'TIMEOUT' ? 'cap' : 'fail'}`;
}

/** A row's strength cell text and its hover: { big, range, title } (null strength: no attempt yet). */
export function strengthText(s, { problems = null } = {}) {
    if (!s || s.strength == null) return { big: '—', range: 'no attempt yet', title: 'No counted attempt yet: no estimate.' };
    const r1 = (x) => (x == null ? '?' : x.toFixed(0));
    const range = s.loW != null && s.hiW != null ? `${r1(s.loW)}–${r1(s.hiW)}` : '—';
    const f = s.rangeFrom || { lo: 'fit', hi: 'fit' };
    const w = (x) => (x === 'refits' ? 'how far the row moves when the table is refitted on redrawn problems' : 'the fit\'s own range');
    const from = f.lo === f.hi ? `both ends from ${w(f.lo)}` : `the low end from ${w(f.lo)}, the high end from ${w(f.hi)}`;
    const title = `Estimated strength ${s.strength.toFixed(1)} / 100: the Leaderboard's difficulty-adjusted fit (the same 2PL model and groups)`
        + (s.source === 'leaderboard' ? ', this entry\'s official row there. '
            : ', with this entry\'s counted attempts as a group of its own (it has no Leaderboard row until complete). ')
        + 'It is the expected difficulty-weighted score over the whole corpus, so a row with few attempts sits near the typical config\'s value and its range is wide. '
        + `95% range ${range}, as on the Leaderboard: ${from}.`
        + (s.widen && s.widen !== 1 ? ` (Widened x${s.widen}; the fit's own range is ${r1(s.lo)}–${r1(s.hi)}.)` : '')
        + (s.n != null ? ` Fitted on ${s.n} problem${s.n === 1 ? '' : 's'}${problems ? ` of ${problems}` : ''}.` : '');
    return { big: s.strength.toFixed(1), range, title };
}

const CSS = `
.og { --og-bg: #0c0d11; --og-s1: #15171d; --og-s2: #1c1f27; --og-b: #2a2e39; --og-t1: #e6e8ee; --og-t2: #a3a9b7; --og-t3: #6f7686;
  --og-pass: #10b981; --og-fail: #ef4444; --og-time: #f59e0b; --og-part: #a3a635; --og-up: #818cf8; color: var(--og-t1); font-size: 12px; }
.og-top { display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; align-items: baseline; margin: 0 0 .6rem; }
.og-title { font-size: 15px; font-weight: 600; }
.og-note { color: var(--og-t2); font-size: 11.5px; line-height: 1.45; max-width: 70rem; margin: 0 0 .6rem; }
.og-legend { display: flex; flex-wrap: wrap; gap: .3rem .9rem; color: var(--og-t2); font-size: 11px; margin: 0 0 .6rem; }
.og-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: .3rem; vertical-align: -1px; }
.og-wrap { overflow: auto; max-height: 78vh; border: 1px solid var(--og-b); border-radius: 10px; background: var(--og-bg); }
.og-t { border-collapse: separate; border-spacing: 0; }
.og-t th, .og-t td { border-right: 1px solid var(--og-b); border-bottom: 1px solid var(--og-b); padding: 0; vertical-align: top; }
.og-t thead th { position: sticky; top: 0; z-index: 2; background: var(--og-s1); }
.og-t thead th.og-corner { left: 0; z-index: 4; text-align: left; padding: .5rem .6rem; font-weight: 500; color: var(--og-t2); min-width: 15.5rem; }
.og-ph { height: 17rem; width: 4.9rem; min-width: 4.9rem; }
.og-ph.og-first-l3, .og-t td.og-first-l3 { border-left: 2px solid #6d5bd0; }
.og-ph > div { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; font: 500 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--og-t2); padding: .45rem .2rem; height: 100%; box-sizing: border-box; text-align: left; margin: 0 auto; }
.og-ph.og-l3 > div { color: #c4b5fd; }
.og-ph .og-comp { color: var(--og-time); }
.og-t tbody th { position: sticky; left: 0; z-index: 1; background: var(--og-s1); text-align: left; font-weight: 400; padding: .5rem .6rem; min-width: 15.5rem; max-width: 17rem; }
.og-t tbody tr.og-up th { box-shadow: inset 3px 0 0 var(--og-up); }
.og-t tbody tr.og-pair td, .og-t tbody tr.og-pair th { border-bottom: 2px solid #3a3f4d; }
.og-model { font-weight: 600; font-size: 12.5px; }
.og-arm { display: inline-block; font-size: 10px; padding: 0 .35rem; border-radius: 4px; margin-left: .3rem; vertical-align: 1px; background: var(--og-s2); color: var(--og-t2); }
.og-arm.is-up { color: #c7d2fe; background: rgba(129,140,248,.18); }
.og-detail { color: var(--og-t3); font-size: 10.5px; margin-top: .15rem; line-height: 1.35; }
.og-str { display: flex; align-items: baseline; gap: .45rem; margin-top: .35rem; cursor: help; }
.og-str b { font: 600 17px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.og-str span { color: var(--og-t2); font-size: 10.5px; }
.og-counts { color: var(--og-t2); font: 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: .25rem; }
.og-c { background: var(--og-bg); cursor: pointer; }
.og-c:hover { background: var(--og-s2); }
.og-c.is-empty { cursor: default; background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(255,255,255,.018) 6px 12px); }
.og-c.is-empty:hover { background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(255,255,255,.018) 6px 12px); }
.og-a { margin: 2px; padding: 1px 4px 2px; border-radius: 3px; border-left: 3px solid var(--og-t3); background: var(--og-s1); font: 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
.og-a.k-pass { border-left-color: var(--og-pass); background: rgba(16,185,129,.12); }
.og-a.k-fail { border-left-color: var(--og-fail); background: rgba(239,68,68,.10); }
.og-a.k-timeout { border-left-color: var(--og-time); background: rgba(245,158,11,.12); }
.og-a.k-partial { border-left-color: var(--og-part); background: rgba(163,166,53,.14); }
.og-a .r { font-weight: 600; }
.og-a .k-pass, .og-a.k-pass .r { color: #6ee7b7; } .og-a.k-fail .r { color: #fca5a5; } .og-a.k-timeout .r { color: #fcd34d; } .og-a.k-partial .r { color: #e2e47a; }
.og-a .m { color: var(--og-t2); }
.og-foot { color: var(--og-t3); font-size: 10.5px; margin-top: .5rem; }
.og-panel { position: fixed; z-index: 60; right: 1rem; top: 5rem; width: min(30rem, calc(100vw - 2rem)); max-height: calc(100vh - 6rem); overflow: auto;
  background: var(--og-s1); border: 1px solid var(--og-b); border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.55); padding: .9rem 1rem 1rem; }
.og-panel h3 { font-size: 13.5px; font-weight: 600; margin: 0 1.5rem .15rem 0; }
.og-panel .og-x { position: absolute; right: .6rem; top: .45rem; background: none; border: 0; color: var(--og-t2); font-size: 18px; cursor: pointer; }
.og-panel .og-sub { color: var(--og-t2); font-size: 11px; margin-bottom: .6rem; }
.og-run { border: 1px solid var(--og-b); border-radius: 8px; padding: .5rem .65rem; margin-top: .5rem; background: var(--og-bg); }
.og-run dl { display: grid; grid-template-columns: max-content 1fr; gap: .15rem .8rem; margin: .35rem 0 0; font-size: 11.5px; }
.og-run dt { color: var(--og-t3); } .og-run dd { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.og-run a { color: #a5b4fc; }
.og-err { color: #fca5a5; font-size: 11px; }
.og-dim { color: var(--og-t3); } .og-l3t { color: #c4b5fd; }
/* the lab dashboard's light / e-ink theme (ui/shared/themepref.js sets html[data-theme]); the public site is dark only */
html[data-theme="light"] .og { --og-bg: #ffffff; --og-s1: #f3f4f6; --og-s2: #e7e9ee; --og-b: #c7ccd6; --og-t1: #111318; --og-t2: #3b4150; --og-t3: #5c6372; --og-up: #4f46e5; }
html[data-theme="light"] .og-a.k-pass .r { color: #047857; } html[data-theme="light"] .og-a.k-fail .r { color: #b91c1c; }
html[data-theme="light"] .og-a.k-timeout .r { color: #b45309; } html[data-theme="light"] .og-a.k-partial .r { color: #5b5d12; }
html[data-theme="light"] .og-ph.og-l3 > div, html[data-theme="light"] .og-l3t { color: #6d28d9; } html[data-theme="light"] .og-ph .og-comp { color: #b45309; }
html[data-theme="light"] .og-arm.is-up { color: #3730a3; background: rgba(79,70,229,.12); }
html[data-theme="light"] .og-t tbody tr.og-pair td, html[data-theme="light"] .og-t tbody tr.og-pair th { border-bottom-color: #8f96a3; }
html[data-theme="light"] .og-run a { color: #4338ca; } html[data-theme="light"] .og-err { color: #b91c1c; }
html[data-theme="light"] .og-panel { box-shadow: 0 12px 40px rgba(0,0,0,.18); }
@media (max-width: 640px) { .og-t thead th.og-corner, .og-t tbody th { min-width: 11rem; max-width: 12rem; } .og-wrap { max-height: none; } }
`;
function ensureStyle(doc) {
    if (!doc || doc.getElementById('og-style')) return;
    const st = doc.createElement('style');
    st.id = 'og-style';
    st.textContent = CSS;
    doc.head.appendChild(st);
}

const ARM_WORD = { upgraded: 'upgraded', plain: 'plain' };

/** A row's header cell (the left column). */
export function rowHeaderHtml(r, set) {
    const nProb = (set && set.problems && set.problems.length) || 0;
    const need = r.needed ?? nProb * ((set && set.attempts) || 0);
    const st = strengthText(r.strength, { problems: nProb });
    const arm = r.arm ? `<span class="og-arm${r.arm === 'upgraded' ? ' is-up' : ''}" title="${esc(r.armLabel || '')}">${esc(ARM_WORD[r.arm] || r.arm)}</span>` : '';
    if (r.error) return `<div class="og-model">${esc(r.model)}${arm}</div><div class="og-err">${esc(r.error)}</div>`;
    return `<div class="og-model">${esc(r.model)}${arm}</div>
        ${r.detail ? `<div class="og-detail">${esc(r.detail)}</div>` : ''}
        <div class="og-str" title="${esc(st.title)}"><b>${esc(st.big)}</b><span>${esc(st.range)} <span class="og-dim">95%${r.strength && r.strength.widen && r.strength.widen !== 1 ? `, ×${esc(String(r.strength.widen))} widened` : ''}</span></span></div>
        <div class="og-counts" title="attempts passed / attempts counted so far · problems with a counted attempt / problems in the set · attempts counted / attempts the set needs">pass ${fmtNum(r.passes)}/${fmtNum(r.counted)} · ran ${fmtNum(r.problemsRun)}/${nProb} · ${fmtNum(r.counted)}/${fmtNum(need)}</div>`;
}

/** One attempt's line in a box. */
export function attemptHtml(a) {
    const k = attemptKind(a);
    return `<div class="og-a k-${k}"><span class="r">${esc(resultText(a))}</span> <span class="m">${esc(fmtWall(a.wall_s))}</span><br><span class="m">${esc(fmtTok(a.tokens_in))}/${esc(fmtTok(a.tokens_out))}</span></div>`;
}

/** The whole table's HTML (no event wiring): rows in the grid's order, columns in the set's. */
export function gridHtml(data) {
    const set = data.set || { problems: [] };
    const firstL3 = (set.problems.find((p) => p.level !== 'L2') || {}).id;
    const head = set.problems.map((p) => `<th class="og-ph${p.level !== 'L2' ? ' og-l3' : ''}${p.id === firstL3 ? ' og-first-l3' : ''}" title="${esc(`${p.id}${p.level !== 'L2' ? ` (the ${p.level} prompt)` : ' (the L2 prompt)'}${p.composite ? ` · a composite: ${p.composite} bugs in one task, counted by bugs fixed` : ''}`)}"><div>${p.composite ? '<span class="og-comp">◆ </span>' : ''}${esc(p.level !== 'L2' ? p.task : p.id)}${p.level !== 'L2' ? ` <span class="og-dim">${esc(p.level)}</span>` : ''}</div></th>`).join('');
    const rows = (data.rows || []).map((r, i) => {
        const next = data.rows[i + 1];
        const pairEnd = !next || next.model !== r.model;
        const cells = set.problems.map((p) => {
            const list = (r.cells && r.cells[p.id]) || [];
            const l3 = p.id === firstL3 ? ' og-first-l3' : '';
            if (!list.length) return `<td class="og-c is-empty${l3}" title="${esc(`${r.model} (${r.arm || ''}) · ${p.id}: no counted attempt yet`)}"></td>`;
            return `<td class="og-c${l3}" data-row="${i}" data-pid="${esc(p.id)}" title="${esc(`${r.model} (${r.arm || ''}) · ${p.id}: click for the run details`)}">${list.map(attemptHtml).join('')}</td>`;
        }).join('');
        return `<tr class="${r.arm === 'upgraded' ? 'og-up' : ''}${pairEnd ? ' og-pair' : ''}"><th>${rowHeaderHtml(r, set)}</th>${cells}</tr>`;
    }).join('');
    return `<div class="og-wrap"><table class="og-t"><thead><tr><th class="og-corner">row · strength /100 (95%) · counts</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The detail panel's HTML for one box: every counted attempt of row `r` on problem `p`. opts: { publicSite, modelHref, runHref }. */
export function panelHtml(r, p, list, set, { publicSite = false, modelHref = null, runHref = null } = {}) {
    const runs = list.map((a) => {
        const k = attemptKind(a);
        const res = a.bugs && a.bugs.of ? `${a.bugs.fixed ?? '?'} of ${a.bugs.of} bugs fixed` : a.assertions && a.assertions.total ? `${a.assertions.passed} of ${a.assertions.total} hidden-test assertions passed` : '—';
        const items = [
            ['status', `${a.status}${a.at_cap ? ' (past the 2 h cap under a longer one: a fail at the cap)' : ''}`],
            [a.bugs && a.bugs.of ? 'bugs' : 'assertions', res],
            ['wall time', `${fmtWall(a.wall_s)}${a.wall_s != null ? ` (${fmtNum(Math.round(a.wall_s))} s)` : ''}`],
            ['tokens in / out', `${fmtNum(a.tokens_in)} / ${fmtNum(a.tokens_out)}`],
            ['started', fmtWhen(a.started_at)],
            ['counted as', a.fresh ? 'fresh (an official run of this entry)' : 'leveraged (an earlier run of the same config)'],
            ...(!publicSite && a.choice ? [['driver chose', a.choice === 'single' ? 'single task (start_single_task)' : a.choice === 'multi' ? 'several tasks' : a.choice]] : []),
            ...(!publicSite && a.dir ? [['battery', a.dir]] : []),
        ];
        const links = [
            ...(runHref && a.dir ? [`<a href="${esc(runHref(a))}">open this run in Live →</a>`] : []),
            ...(modelHref && a.modelKey ? [`<a href="${esc(modelHref(a.modelKey))}">the model's results page →</a>`] : []),
        ];
        return `<div class="og-run"><div class="og-a k-${k}" style="display:inline-block"><span class="r">attempt ${a.n} of ${set.attempts || 3}: ${esc(resultText(a))}</span></div>
            <dl>${items.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>${links.length ? `<div style="margin-top:.4rem;font-size:11.5px">${links.join(' · ')}</div>` : ''}</div>`;
    }).join('');
    const prob = `${p.id} · the ${p.level} prompt${p.composite ? ` · a composite of ${p.composite} bugs` : ''}`;
    return `<button type="button" class="og-x" aria-label="close">×</button><h3>${esc(r.model)} <span class="og-arm${r.arm === 'upgraded' ? ' is-up' : ''}">${esc(ARM_WORD[r.arm] || r.arm || '')}</span></h3>
        <div class="og-sub">${esc(prob)}</div>
        <div class="og-sub">${esc([r.armLabel, r.detail].filter(Boolean).join(' · '))}</div>
        ${runs}
        <div class="og-foot">${list.length} of ${set.attempts || 3} attempts counted on this problem so far. Test names and task text are not shown.</div>`;
}

/**
 * Draw the grid into `el` and keep it current. opts:
 *   load()              -> Promise of the grid (GET /api/official-grid)
 *   intervalMs          poll period (0: never; default 60 s); polls only while the page is visible
 *   publicSite          the public page (no battery, no driver choice)
 *   modelHref(key)      a model's Results page, or null;   runHref(attempt)  a run's page (the lab: Live), or null
 * -> { refresh(), stop() }
 */
export function mountGrid(el, { load, intervalMs = 60000, publicSite = false, modelHref = null, runHref = null } = {}) {
    const doc = el.ownerDocument;
    ensureStyle(doc);
    el.classList.add('og');
    let data = null, timer = null, stopped = false, panel = null, open = null;
    const closePanel = () => { if (panel) { panel.remove(); panel = null; open = null; } };
    function showPanel(ri, pid) {
        const r = data && data.rows[ri];
        const p = data && data.set.problems.find((x) => x.id === pid);
        const list = r && r.cells && r.cells[pid];
        if (!r || !p || !list || !list.length) return closePanel();
        if (!panel) {
            panel = doc.createElement('div');
            panel.className = 'og og-panel';
            panel.setAttribute('role', 'dialog');
            doc.body.appendChild(panel);
            panel.addEventListener('click', (e) => { if (e.target.closest('.og-x')) closePanel(); });
        }
        open = { ri, pid };
        panel.innerHTML = panelHtml(r, p, list, data.set, { publicSite, modelHref, runHref });
    }
    function paint() {
        if (!data) return;
        const stamp = data.generatedAt ? new Date(data.generatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
        const totalAttempts = (data.rows || []).reduce((s, r) => s + (r.counted || 0), 0);
        const totalNeeded = (data.rows || []).reduce((s, r) => s + (r.needed || 0), 0);
        const x = el.querySelector('.og-wrap');
        const keep = x ? { left: x.scrollLeft, top: x.scrollTop } : null;
        el.innerHTML = `<div class="og-top"><span class="og-title">${esc(data.title || 'Official runs')}</span>
              <span class="og-note" style="margin:0">set ${esc(data.set.id)}: ${data.set.problems.length} problems × ${data.set.attempts} attempts · ${fmtNum(totalAttempts)}/${fmtNum(totalNeeded)} attempts counted so far · updated ${esc(stamp)}</span></div>
            ${data.note ? `<p class="og-note">${esc(data.note)}</p>` : ''}
            <div class="og-legend"><span><i style="background:#10b981"></i>pass</span><span><i style="background:#ef4444"></i>fail</span><span><i style="background:#f59e0b"></i>TIMEOUT</span><span><i style="background:#a3a635"></i>composite, some bugs fixed</span>
              <span>each line: result and hidden-test assertions passed/total (◆ composite: bugs fixed/bugs) · wall time · tokens in/out</span><span>columns: L2 prompt, then <span class="og-l3t">L3</span></span></div>
            ${gridHtml(data)}
            <div class="og-foot">Strength /100 is an estimate from the Leaderboard's fit, with its 95% range as on the Leaderboard (hover a row for where it comes from). Attempts are the ones the official board counts: the earliest ${data.set.attempts} scored runs of each row's exact config per problem.</div>`;
        const w = el.querySelector('.og-wrap');
        if (w && keep) { w.scrollLeft = keep.left; w.scrollTop = keep.top; }
        el.querySelectorAll('td.og-c[data-row]').forEach((td) => td.addEventListener('click', () => showPanel(Number(td.dataset.row), td.dataset.pid)));
        if (open) showPanel(open.ri, open.pid);
    }
    async function refresh() {
        try { data = await load(); paint(); }
        catch (e) { if (!data) el.innerHTML = `<div class="og-err">The grid could not be loaded (${esc(e && e.message)}). It retries every minute.</div>`; }
    }
    // only while it can be seen: the page in front, and the grid not inside a hidden tab / section
    const tick = () => { if (!stopped && !doc.hidden && el.isConnected && el.offsetParent !== null) refresh(); };
    refresh();
    if (intervalMs > 0) timer = setInterval(tick, intervalMs);
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
    return { refresh, stop() { stopped = true; if (timer) clearInterval(timer); closePanel(); } };
}
