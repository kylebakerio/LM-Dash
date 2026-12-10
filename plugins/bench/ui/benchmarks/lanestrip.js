// Lab › Live's lane strip (2026-11-29, the redesign: "Lab › Live: a lane strip, the selected run's tasks table and
// transcript"). One card per running battery: its lane and card, what the lane is doing this second, the model, a few
// chips, and how far through its tasks it is. A click watches that battery. It replaces the "running now:" chips,
// which showed only with two or more batteries and named each by its directory.
//
// Three sources, all already on the page or cheap: the live snapshot's `batteries` (lib/codebench.js runningBatteries),
// GET /api/models/running (the catalog's name for each running battery, its level and the tasks still to come: the
// Models grid polls it too) and the lanes answer (LMDash.lanes(): each lane's card, phase, rates and context, 1 Hz).
// /api/queue would name the runs as well, but it is the whole queue (megabytes) and Live redraws every second.
//
// stripCards({ batteries, running, lanes, selected, now }) -> [card]      pure: plugins/bench/test/lanestrip.test.js
// stripHtml(cards, { laneName }) -> html                                  [data-battery] on each card
import { labelTag, cloudName, ctxShort, tagText, tagTitle } from './runname.js';
import { fmtTok } from '../official/grid.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// tokens in the context right now (a token count, not a context size: ctxlabel.js's rule is for sizes only)
const tok = fmtTok;   // the live counts of the grids and this strip read the same way (2026-12-01): 845, 12.3K, 1.2M
const f1 = (v) => (Number(v) >= 100 ? Math.round(Number(v)).toLocaleString('en-US') : Number(v).toFixed(1));

/** "3h 05m", "12m", "40s" from seconds */
export function since(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** what a lane is doing, in a few words: "gen 39.8 t/s", "reading 1,204 t/s", "idle" (null: no lane record) */
export function rateText(c) {
    if (c.phase === 'gen' && Number(c.gen) > 0) return `gen ${f1(c.gen)} t/s`;
    if (c.phase === 'prefill' && Number(c.prefill) > 0) return `reading ${f1(c.prefill)} t/s`;
    if (c.phase && c.phase !== 'idle') return c.phase;
    return c.phase ? 'idle' : null;
}

export function stripCards({ batteries = [], running = [], lanes = [], selected = null, now = Date.now() } = {}) {
    const byDir = new Map((running || []).map((r) => [r.dir, r]));
    return (batteries || []).map((b) => {
        const r = byDir.get(b.dir) || {};
        const l = (lanes || []).find((x) => x && x.item === b.dir) || null;
        const total = Number.isFinite(Number(r.tasks)) && r.tasks != null ? Number(r.tasks) : (b.tasks != null ? Number(b.tasks) : null);
        // a battery runs its list in order: what is left is its current task and the planned ones after it
        const left = Array.isArray(r.planned) ? r.planned.length + (r.task ? 1 : 0) : null;
        const done = total != null && left != null ? Math.max(0, total - left) : null;
        const chips = [];
        if (r.level) chips.push(r.level);
        const tag = labelTag(b.dir);
        if (tag) chips.push(tag);
        if (b.lane === 'cloud' && b.runner) chips.push(b.runner);
        if (l && Number(l.ctx) > 0 && Number(l.ctxMax) > 0) chips.push(`${tok(l.ctx)} / ${ctxShort(l.ctxMax)} ctx`);
        const model = r.modelDisplay || (b.lane === 'cloud' && b.model ? cloudName(b.model) : null) || b.dir;
        return {
            dir: b.dir, lane: b.lane || null, card: l ? (l.gpu || l.label || null) : null, engine: l ? l.engine || null : null,
            phase: l ? l.phase || 'idle' : null, gen: l ? l.gen || 0 : 0, prefill: l ? l.prefill || 0 : 0,
            model, chips, done, total, task: r.task || null, experiment: l ? l.experiment || null : null,
            elapsed: b.started ? now / 1000 - Number(b.started) : null, cap: Number(b.cap_s) > 0 ? Number(b.cap_s) : null,
            paused: b.state === 'paused', selected: !!selected && b.dir === selected,
        };
    });
}

// The experiment this battery's queue item belongs to (the lanes record's `experiment`: lib/itemexperiment.js): its title, which opens its
// Experiments entry (live.js: a card is a button, so the link is a span that live.js routes); a fill-in with what its row is for; none says none.
const FILL_TIP = "started automatically so the card isn't idle; real runs take priority";
function expHtml(e) {
    if (!e) return '';
    const go = (x, text) => `<span class="lv-lane-exp" data-exp="${esc(x.id)}" role="link" tabindex="0" title="open this experiment">${esc(text)}</span>`;
    if (e.kind === 'experiment' && e.id) return `<span class="lv-lane-exps">${go(e, e.title)}</span>`;
    if (e.kind === 'fill-in') return `<span class="lv-lane-exps"><span class="lv-lane-exp" title="${esc(FILL_TIP)}">fill-in</span>${e.for && e.for.id ? ` ${go(e.for, `for ${e.for.title}`)}` : ''}</span>`;
    return '<span class="lv-lane-exps"><span class="lv-lane-exp is-none">no experiment</span></span>';
}

function cardHtml(c, laneName) {
    // a one-task run (every official item) is 0 of 1 until it ends: its bar is the time used of the run's cap instead (Kyle 11-30)
    const timed = (c.total == null || c.total <= 1) && c.elapsed != null && c.cap ? Math.max(1, Math.min(100, Math.round(100 * c.elapsed / c.cap))) : null;
    const pct = timed != null ? timed : c.total ? Math.max(3, Math.min(100, Math.round(100 * (c.done || 0) / c.total))) : 4;
    const barTitle = timed != null ? `time: ${since(c.elapsed)} of the ${since(c.cap)} cap` : c.total ? `tasks finished: ${c.done || 0} of ${c.total}` : '';
    const rate = c.paused ? 'paused' : rateText(c);
    const name = laneName(c.lane);
    const where = [c.card && c.card !== name ? c.card : null, c.engine].filter(Boolean).join(' · ');   // a lane named after its card says it once
    const step = c.total ? `task ${Math.min(c.total, (c.done || 0) + 1)} of ${c.total}` : '';
    return `<button type="button" class="lv-lane${c.selected ? ' is-on' : ''}" data-battery="${esc(c.dir)}" aria-pressed="${c.selected}" title="${esc(c.dir)}">
        <span class="lv-lane-top"><span class="lv-dot ph-${esc(c.paused ? 'paused' : c.phase || 'none')}" aria-hidden="true"></span><span class="lv-lane-name">${esc(name)}</span>${where ? `<span class="lv-lane-card">${esc(where)}</span>` : ''}<span class="lv-lane-rate">${esc(rate || '')}</span></span>
        <span class="lv-lane-model">${esc(c.model)}</span>
        ${expHtml(c.experiment)}
        ${c.chips.length ? `<span class="lv-lane-chips">${c.chips.map((x) => `<span class="lv-chip"${tagTitle(x) ? ` title="${esc(tagTitle(x))}"` : ''}>${esc(tagText(x))}</span>`).join('')}</span>` : ''}
        <span class="lv-pbar${timed != null ? ' is-time' : ''}" title="${esc(barTitle)}"><i style="width:${pct}%"></i></span>
        <span class="lv-lane-foot"><span class="lv-lane-task">${esc([step, c.task].filter(Boolean).join(' · '))}</span><span>${c.elapsed != null ? esc(timed != null ? `${since(c.elapsed)} / ${since(c.cap)}` : since(c.elapsed)) : ''}</span></span>
    </button>`;
}

export function stripHtml(cards, { laneName = (l) => l || '?' } = {}) {
    if (!cards || !cards.length) return '';
    return `<div class="lv-strip" role="group" aria-label="Running now">${cards.map((c) => cardHtml(c, laneName)).join('')}</div>`;
}

export const STRIP_CSS = `
.lv-strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.5rem}
.lv-lane{display:flex;flex-direction:column;gap:.35rem;text-align:left;padding:.6rem .7rem;border-radius:8px;border:1px solid rgb(var(--c-gray-800));background:rgb(var(--c-gray-900));color:rgb(var(--c-gray-200));cursor:pointer;min-width:0}
.lv-lane:hover{border-color:rgb(var(--c-gray-700));background:rgb(var(--c-gray-800) / .55)}
.lv-lane.is-on{border-color:rgb(var(--c-indigo-400));box-shadow:inset 0 0 0 1px rgb(var(--c-indigo-400) / .5)}
.lv-lane:focus-visible{outline:2px solid rgb(var(--c-indigo-400));outline-offset:2px}
.lv-lane-top{display:flex;align-items:center;gap:.4rem;font-size:11.5px;min-width:0}
.lv-lane-exps{display:flex;flex-wrap:wrap;gap:.15rem .4rem;font-size:11px;color:rgb(var(--c-gray-400));min-width:0}
.lv-lane-exp{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv-lane-exp[data-exp]{text-decoration:underline dotted;cursor:pointer}
.lv-lane-exp[data-exp]:hover{color:rgb(var(--c-gray-100))}
.lv-lane-exp.is-none{color:rgb(var(--c-gray-600))}
.lv-lane-name{font-weight:600;color:rgb(var(--c-gray-100));white-space:nowrap}
.lv-lane-card{color:rgb(var(--c-gray-400));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.lv-lane-rate{margin-left:auto;font:500 11px ui-monospace,SFMono-Regular,Menlo,monospace;color:rgb(var(--c-gray-400));white-space:nowrap}
.lv-dot{width:7px;height:7px;border-radius:50%;flex:none;background:rgb(var(--c-gray-600))}
.lv-dot.ph-gen{background:rgb(var(--c-emerald-400))}
.lv-dot.ph-prefill,.lv-dot.ph-busy{background:rgb(var(--c-amber-400))}
.lv-dot.ph-paused{background:rgb(var(--c-amber-500))}
.lv-dot.ph-none{background:rgb(var(--c-blue-400))}
.lv-lane-model{font-size:13px;font-weight:600;color:rgb(var(--c-gray-100));line-height:1.3;overflow-wrap:anywhere}
.lv-lane-chips{display:flex;flex-wrap:wrap;gap:.25rem}
.lv-chip{display:inline-block;padding:0 .35rem;border-radius:4px;font:500 10.5px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;background:rgb(var(--c-gray-800));color:rgb(var(--c-gray-300));border:1px solid rgb(var(--c-gray-700));white-space:nowrap}
.lv-pbar{display:block;height:4px;border-radius:999px;background:rgb(var(--c-gray-800));overflow:hidden}
.lv-pbar>i{display:block;height:100%;background:rgb(var(--c-emerald-400));border-radius:999px}
.lv-pbar.is-time>i{background:rgb(var(--c-sky-400, 56 189 248))}
.lv-lane-foot{display:flex;justify-content:space-between;gap:.5rem;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:rgb(var(--c-gray-400));min-width:0}
.lv-lane-task{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.lv-lane-foot>span:last-child{flex:none;white-space:nowrap}
`;
