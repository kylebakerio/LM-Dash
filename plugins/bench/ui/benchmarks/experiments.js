// Experiments view (Lab › Experiments, #lab/experiments): the lab's registry of experiments as summary cards, each opening its own page
// with its log and grid (2026-12-03; see "the registry" below). verify-on-fail, the first side experiment, keeps its own view on its page:
//
// verify-on-fail (codebench harness/run.py verify_followup, from 2026-09-25): when a run scores
// `fail`, the harness resumes the agent's own session with one more user turn ("Can you verify your
// work and make sure you didn't miss anything?", 30 min cap), re-scores, and records the outcome in
// the result JSON under `verify` only. The run's mainline status and score never change, and nothing
// on the leaderboards, ladder or grid reads `verify` (test/experiments.test.js pins that).
//
// Data: GET /api/codebench/experiments/verify -> {rows: lib/codebench.js listVerifyRuns()}.
// Pure at load (no DOM access until createExperimentsView is called), so node tests can import it.
import { esc, fmtDur, fmtDate, fmtN, xy, xyClass, statusChip, api, btn, th, td, setHtml, harnessLabel, scaffoldBit } from './util.js';
import { wilson } from '../shared/leaderboard.js';
import { describeRun, tagText, tagTitle } from './runname.js';

const PAGE = 20;

// "+1 of 6 new" beside the raw counts: progress beyond what the untouched base passes (baseline.json),
// before -> after the follow-up turn, with regressions (base passes now failing). '' without a baseline.
export function progressCell(before, after) {
    const one = (p) => (p && p.of > 0
        ? `<span class="${p.count > 0 ? 'text-green-300' : 'text-gray-400'}">${p.exact === false ? '≈' : ''}+${p.count}/${p.of}</span>${p.regressions ? `<span class="text-amber-300" title="base passes now failing">↓${p.regressions}</span>` : ''}`
        : '<span class="text-gray-600">—</span>');
    if (!(before && before.of > 0) && !(after && after.of > 0)) return '';
    return `<div class="text-[10px] text-gray-500" title="hidden-test cases that fail on the untouched base and pass here, before → after the verify turn (≈ approximate: from totals); ↓ = regressions">new beyond base ${one(before)} <span class="text-gray-600">→</span> ${one(after)}</div>`;
}

export const median = (xs) => {
    const v = xs.filter((x) => x != null && Number.isFinite(Number(x))).map(Number).sort((a, b) => a - b);
    if (!v.length) return null;
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
// One configuration = runner + model + effort + scaffold (the same axes the battery config line shows).
export function modelKey(r) { return [r.runner || '?', r.model || '?', r.effort || '', r.scaffold || ''].join('|'); }
export function modelLabel(r) { return [r.model || '(no model)', r.effort, scaffoldBit(r.runner, r.scaffold)].filter(Boolean).join(' · ') + (r.runner ? ` (${harnessLabel(r.runner, r.scaffold)})` : ''); }

// Per-configuration summary of verify-on-fail rows (plus an `all` total). A row is one mainline
// fail the harness tried to follow up: `attempt` (the extra turn ran), `skipped` (e.g. no session
// id) or `error` (the follow-up itself crashed). Rates are over attempts; the cost per rescue is
// every attempt's extra wall time divided by the rescues it bought.
export function summarizeVerify(rows) {
    const groups = new Map();
    const blank = (key, label) => ({ key, label, tried: 0, attempts: 0, rescued: 0, still_failing: 0, timeout: 0, skipped: 0, errored: 0,
        patch_changed: 0, patch_known: 0, walls: [], tokens: [], wall_sum: 0 });
    const all = blank('all', 'all configurations');
    const add = (g, r) => {
        const v = r.verify || {};
        g.tried++;
        if (v.kind === 'skipped') { g.skipped++; return; }
        if (v.kind === 'error' || v.kind !== 'attempt') { g.errored++; return; }
        g.attempts++;
        if (v.status === 'pass' || v.status === 'pass*') g.rescued++;
        else if (v.status === 'TIMEOUT') g.timeout++;
        else g.still_failing++;
        if (typeof v.patch_changed === 'boolean') { g.patch_known++; if (v.patch_changed) g.patch_changed++; }
        if (v.wall_s != null) { g.walls.push(v.wall_s); g.wall_sum += v.wall_s; }
        if (v.tokens_out != null) g.tokens.push(v.tokens_out);
    };
    for (const r of rows || []) {
        const k = modelKey(r);
        if (!groups.has(k)) groups.set(k, blank(k, modelLabel(r)));
        add(groups.get(k), r); add(all, r);
    }
    const fin = (g) => ({
        key: g.key, label: g.label, tried: g.tried, attempts: g.attempts, rescued: g.rescued, still_failing: g.still_failing,
        timeout: g.timeout, skipped: g.skipped, errored: g.errored,
        rate: g.attempts ? g.rescued / g.attempts : null,
        ci: wilson(g.rescued, g.attempts),
        median_wall_s: median(g.walls), median_tokens_out: median(g.tokens),
        wall_per_rescue_s: g.rescued ? g.wall_sum / g.rescued : null,
        patch_changed: g.patch_changed, patch_known: g.patch_known,
    });
    const models = [...groups.values()].map(fin).sort((a, b) => b.tried - a.tried || a.label.localeCompare(b.label));
    return { models, all: fin(all) };
}

const pct = (p) => (p == null ? '—' : `${Math.round(p * 100)}%`);
// "+12 min" for the side notes; the tables use fmtDur.
export function plusTime(s) {
    if (s == null || !Number.isFinite(Number(s))) return '';
    const n = Number(s);
    return n >= 90 ? `+${Math.round(n / 60)} min` : `+${Math.round(n)} s`;
}
// The one-line side note for a run's result page: "after verify: pass (5/7), +12 min".
export function verifyNoteText(v) {
    if (!v) return '';
    if (v.kind === 'skipped') return `verify follow-up skipped: ${v.reason}`;
    if (v.kind === 'error') return `verify follow-up errored: ${v.reason}`;
    const a = v.assertions ? ` (${xy(v.assertions)})` : '';
    const t = plusTime(v.wall_s);
    return `after verify: ${v.status || '?'}${a}${t ? `, ${t}` : ''}`;
}

// ---------- the registry (2026-12-03) ----------
// Kyle 12-03: "there are various experiments we are running here. we should be registering them in the experiments page, with grids
// i can look at as they fill in. the 'official grid' should also have been one such experiment. they should include the question
// they attempt to answer, and method." Then: "the experiment grids all being expanded on one giant page is unwieldy. summary cards with
// percent complete and estimated time remaining are necessary, clicking in opens the grid."
//   #lab/experiments        SUMMARY CARDS (GET /api/experiments, lib/experiments.js): a responsive grid of compact cards, running first,
//                           then queued, done, stopped; each its title, status, question (two lines), percent complete with a bar (in
//                           problem attempts: finished / finished + queued and running), time remaining (the queue's own lane clocks:
//                           "~5 h 20 m (lane-bound: local-gpu)"), runs done / total and passes, what is held, its start, its latest log
//                           line. No grid here. Above them every experiment's update log together, the newest five until "show all".
//   #lab/experiments/<id>   ONE EXPERIMENT: back to the cards; question, method, findings, links, its arms' counts, its whole log, and
//                           its grid (ui/official/grid.js over GET /api/experiments/grid?id=, polled each minute while seen; a click on a
//                           box: the run's details). verify-on-fail keeps its own view there. #lab/experiments/other: log lines whose
//                           id the registry lacks.
// Logs, counts and times are asked again each minute while the page can be seen (a grid is never remounted for it).
export const STATUS_ORDER = ['running', 'queued', 'done', 'stopped', 'candidate'];
const STATUS_CHIP = { running: 'bg-indigo-600/20 text-indigo-300', queued: 'bg-amber-900/40 text-amber-300', done: 'bg-emerald-900/40 text-emerald-300', stopped: 'bg-gray-800 text-gray-400', candidate: 'bg-gray-800 text-gray-400' };
/** Experiments in the page's order: running, queued, done, stopped; the registry's order within each. */
export function orderExperiments(list) {
    const rank = (e) => { const i = STATUS_ORDER.indexOf(e && e.status); return i < 0 ? STATUS_ORDER.length : i; };
    return (list || []).map((e, i) => [e, i]).sort((a, b) => (rank(a[0]) - rank(b[0])) || (a[1] - b[1])).map(([e]) => e);
}
/** A link the page may draw: http(s) or a #route (the server checks the same; a javascript: link never gets here). */
export const safeUrl = (u) => (typeof u === 'string' && /^(?:https?:\/\/|#)/i.test(u) ? u : null);
/** One arm's counts: "A: pass 2/3 · ran 2 · queued 1". */
export function armCountsText(a) {
    if (!a) return '';
    if (a.error) return `${a.label}: ${a.error}`;
    return `${a.label}: pass ${a.passed}/${a.done} · ran ${a.problems}${a.upcoming ? ` · queued ${a.upcoming}` : ''}${a.running ? ` · running ${a.running}` : ''}`;
}
const VERIFY_CARD = { id: 'verify-on-fail', title: 'verify-on-fail', status: 'running', started: '2026-09-25', question: '', method: '', findings: '', links: [], errors: [], grid: null, view: 'verify-on-fail', counts: null };
const OTHER = 'other';
const expHref = (id) => `#lab/experiments/${encodeURIComponent(id)}`;

// ---------- the update log (2026-12-03) ----------
// Kyle 12-03: "your stream of updates on experiments--you should write them there in a scrollable log with timestamps." (GET
// /api/experiments: `log` { count, entries newest first }; lib/experiments.js, the lab's experiments-log.jsonl, written with
// tools/experiments-log.js.) Each entry: its local time, its age, who wrote it, the text as plain text.
/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ageText(ms) {
    const s = Math.max(0, Number(ms) || 0) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
}
const localTime = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : String(iso || ''); };
/** One entry's line: when (local time, age), who, then the text (plain, wrapped). tag: { id, title } of its experiment (the combined log). */
function entryHtml(x, now, tag = null) {
    const when = `<span class="text-gray-400" title="${esc(x.at)}">${esc(localTime(x.at))}</span> <span class="text-gray-500">· ${esc(ageText(now - Date.parse(x.at)))}</span>${x.by ? ` <span class="text-gray-500">· ${esc(x.by)}</span>` : ''}`;
    const goto = tag ? ` <a class="text-indigo-300 hover:underline" href="${esc(expHref(tag.id))}" data-goto="${esc(tag.id)}" title="open this experiment">${esc(tag.title)}</a>` : '';
    // a summary (2026-12-03): its one line in bold first, then the text
    return `<li class="py-1"><div class="text-[10px]">${when}${goto}</div>${x.summary ? `<b data-entry-summary class="block text-xs text-gray-100 break-words">${esc(x.summary)}</b>` : ''}${x.text ? `<div class="text-xs text-gray-200 whitespace-pre-wrap break-words">${esc(x.text)}</div>` : ''}</li>`;
}
/** A scrolling log panel (14rem): newest first, a line under it when only the newest are shown. */
export function logPanelHtml(log, now = Date.now(), { tags = null, empty = 'No updates logged yet.', limit = null } = {}) {
    const all = (log && log.entries) || [], count = (log && log.count) || all.length;
    const entries = limit ? all.slice(0, limit) : all;
    if (!entries.length) return `<div class="text-[11px] text-gray-500">${esc(empty)}</div>`;
    return `<ul class="divide-y divide-gray-800 overflow-y-auto pr-1" style="max-height:14rem">${entries.map((x) => entryHtml(x, now, tags ? tags(x) : null)).join('')}</ul>`
        + (!limit && count > entries.length ? `<div class="text-[10px] text-gray-500 mt-0.5">${entries.length} of ${count} shown (the newest)</div>` : '');
}
/** Every experiment's log in one list, newest first, each entry with its experiment's title (the ids the registry lacks: other). */
function combinedLog(list, other) {
    const all = [];
    for (const e of list) for (const x of (e.log && e.log.entries) || []) all.push({ x, tag: { id: e.id, title: e.title } });
    for (const x of (other && other.entries) || []) all.push({ x, tag: { id: OTHER, title: `other: ${x.id}` } });
    all.sort((a, b) => (a.x.at < b.x.at ? 1 : a.x.at > b.x.at ? -1 : 0));
    return { entries: all.map((a) => a.x), tags: new Map(all.map((a) => [a.x, a.tag])), count: all.length };
}

// ---------- percent complete and time remaining (2026-12-03) ----------
/** Seconds -> "5 h 20 m", "40 m", "<1 m". */
export function durText(sec) {
    const s = Math.max(0, Number(sec) || 0);
    if (s < 60) return '<1 m';
    const mins = Math.round(s / 60), h = Math.floor(mins / 60), m = mins % 60;
    return h ? `${h} h ${m} m` : `${m} m`;
}
/** An experiment's time remaining (lib/experiments.js etaFor) as of `now`: "~5 h 20 m (lane-bound: local-gpu)", "no queued runs". */
export function etaText(eta, now = Date.now()) {
    const unk = eta && eta.unknown ? `${eta.unknown} run${eta.unknown === 1 ? '' : 's'} without an estimate` : '';
    if (!eta || !eta.at) return unk ? `queued, ${unk}` : 'no queued runs';
    return `${eta.lower ? 'at least ' : ''}~${durText((Date.parse(eta.at) - now) / 1000)} (lane-bound: ${eta.lane})${unk ? `, ${unk}` : ''}`;
}
const chipHtml = (status) => `<span class="text-[10px] px-1.5 py-0.5 rounded ${STATUS_CHIP[status] || STATUS_CHIP.stopped}">${esc(status)}</span>`;
/** The percent, its bar and the line under it (runs, passes, time remaining, held), for a card and for the experiment's page. */
function progressHtml(e, now) {
    const p = e.progress;
    if (!p) return e.view === 'verify-on-fail' ? '<div class="text-[11px] text-gray-500">a side experiment on failed runs (no grid)</div>' : '';
    const done = e.status === 'done', stopped = e.status === 'stopped';
    const pctNum = done ? 100 : p.pct;
    const label = stopped ? 'stopped' : pctNum == null ? '—' : `${pctNum}%`;
    const width = Math.max(0, Math.min(100, pctNum == null ? 0 : pctNum));
    const when = done ? 'done' : stopped ? 'stopped' : etaText(e.eta, now);
    const bits = [`${p.done} of ${p.total} runs${p.refs ? ' (excl. references)' : ''}`, `${p.passed} passed`, ...(p.running ? [`${p.running} running`] : []), ...(p.held ? [`${p.held} held (not in the estimate)`] : [])];
    return `<div class="mt-1.5"><div class="flex items-baseline gap-2"><span class="text-sm font-semibold ${stopped ? 'text-gray-400' : 'text-gray-100'}">${esc(label)}</span>
            <span class="text-[11px] text-gray-400 truncate" title="time remaining: the queue's own estimates, lane by lane">${esc(when)}</span></div>
        <div class="rounded bg-gray-800 overflow-hidden mt-0.5" style="height:6px"><div data-bar class="h-full ${stopped ? 'bg-gray-500' : done ? 'bg-emerald-500' : 'bg-indigo-500'}" style="width:${width}%"></div></div>
        <div class="text-[11px] text-gray-400 mt-0.5" title="problem attempts, as the grid counts them: finished / finished + queued and running">${esc(bits.join(' · '))}</div></div>`;
}
// THE CARD'S STATE (2026-12-03; Kyle 12-03: "experiments that are active should be obviously visibly different than ones that are waiting,
// with an estimated wait time before start"): from the queue (lib/experiments.js stateOf, sent as `state`): active (one of its runs is running
// now: an accent, a live dot, what is running where), waiting (muted, when its first queued run should start: the queue's own estimates),
// held (only held runs left), and as registered (done, stopped; a running one with nothing queued says so). Sections in that order; waiting
// ones soonest start first.
export const SECTIONS = [['active', 'Active'], ['waiting', 'Waiting'], ['held', 'Held'], ['rest', 'Done, stopped and not queued'], ['candidate', 'Candidates (not queued)']];
/** The state a card shows: the server's, else the same rules over what the card carries. */
export function cardState(e) {
    if (e && (e.status === 'candidate' || e.status === 'planned')) return 'candidate';   // a sketch (2026-12-03; "planned" was its first name): never active or waiting
    if (e && e.state) return e.state;
    if (e.status === 'done' || e.status === 'stopped') return e.status;
    if (!e.grid) return 'side';
    const p = e.progress;
    return p && p.running > 0 ? 'active' : p && p.upcoming > 0 ? 'waiting' : p && p.held > 0 ? 'held' : 'idle';
}
const sectionOf = (st) => (st === 'active' || st === 'waiting' || st === 'held' || st === 'candidate' ? st : 'rest');
const STATE_CHIP = { active: ['active', 'bg-indigo-600/30 text-indigo-200'], waiting: ['waiting', 'bg-gray-800 text-gray-400'], held: ['held', 'bg-amber-900/40 text-amber-300'],
    idle: ['nothing queued', 'bg-gray-800 text-gray-400'], side: ['not on the queue', 'bg-gray-800 text-gray-400'], candidate: ['candidate', 'bg-gray-800 text-gray-400'] };
const stateChip = (st, e) => (STATE_CHIP[st] ? `<span class="text-[10px] px-1.5 py-0.5 rounded ${STATE_CHIP[st][1]}">${esc(st === 'side' ? (e.status === 'running' ? 'ongoing, not queued' : e.status) : STATE_CHIP[st][0])}</span>` : chipHtml(st));
/** "starts in ~1 h 30 m (next on local-gpu after 2 items)". */
export function startText(start, now = Date.now()) {
    if (!start || !start.at) return '';
    const secs = (Date.parse(start.at) - now) / 1000;
    return `starts ${secs < 60 ? 'next' : `in ${start.lower ? 'at least ' : ''}~${durText(secs)}`} (next on ${start.lane} after ${start.ahead} item${start.ahead === 1 ? '' : 's'})`;
}
/** The cards in the page's order: active, waiting (soonest start first), held, then done / stopped / not queued; registry order within. */
export function orderCards(list) {
    const rank = (e) => SECTIONS.findIndex(([k]) => k === sectionOf(cardState(e)));
    const REST = ['idle', 'done', 'stopped', 'side'];   // in the last section: nothing queued yet, then done, stopped, and those not on the queue
    const sub = (e) => Math.max(0, REST.indexOf(cardState(e)));
    const startAt = (e) => (cardState(e) === 'waiting' && e.eta && e.eta.start && e.eta.start.at ? Date.parse(e.eta.start.at) : Infinity);
    return (list || []).map((e, i) => [e, i]).sort((a, b) => (rank(a[0]) - rank(b[0])) || (sub(a[0]) - sub(b[0])) || (startAt(a[0]) - startAt(b[0])) || (a[1] - b[1])).map(([e]) => e);
}
/** The experiment's current summary (2026-12-03, Kyle: "a one-line human readable summary ... should be bolded"): bold, under the title. */
const summaryHtml = (e) => (e && e.summary ? `<div data-summary class="text-xs font-semibold text-gray-100 mt-1 break-words" title="${esc(e.summary_at ? `as of ${localTime(e.summary_at)}` : '')}">${esc(e.summary)}</div>` : '');
/** Its place in the auto-queue's hierarchy (2026-12-04, Kyle: "a hierarchy of experiment priorities to run ... which lanes they can be run on"):
 *  P<priority> (1 = highest) and its lanes; "not ready" when an empty lane would not take it. '' outside the hierarchy. */
export function queueBadgeHtml(q) {
    if (!q || q.priority == null) return '';
    const tip = `auto-queue priority ${q.priority} (1 = highest) on ${(q.lanes || []).join(', ') || 'no lane'}: ${q.ready ? 'ready -- an empty lane takes its next items before any fill-in' : 'not ready -- never auto-queued'}${q.feeder ? ` (feeder: ${q.feeder})` : ''}`;
    return `<span data-queue class="text-[10px] px-1.5 py-0.5 rounded ${q.ready ? 'bg-indigo-950 text-indigo-200' : 'bg-gray-800 text-gray-400'} whitespace-nowrap" title="${esc(tip)}">P${esc(q.priority)} · ${esc((q.lanes || []).join(', '))}${q.ready ? '' : ' · not ready'}</span>`;
}
const queueLineHtml = (e) => (e && e.queue ? `<div class="mt-1 flex flex-wrap gap-1">${queueBadgeHtml(e.queue)}</div>` : '');
/** A summary card (#lab/experiments): the whole card opens the experiment. */
function summaryCardHtml(e, now) {
    const last = e.log && e.log.entries && e.log.entries[0];
    const st = cardState(e);
    const clamp = 'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden';
    if (st === 'candidate') {   // a sketch: its question and method, nothing counted (Kyle 12-03: "just as pending/paused/unqueued or something")
        return `<a href="${esc(expHref(e.id))}" data-exp="${esc(e.id)}" data-state="candidate" class="block border border-dashed border-gray-800 hover:border-indigo-500 rounded-xl p-3 min-w-0" style="text-decoration:none;opacity:.72">
            <div class="flex items-center gap-2 min-w-0"><span class="text-sm font-semibold text-gray-200 truncate">${esc(e.title)}</span>${stateChip(st, e)}</div>
            ${queueLineHtml(e)}${summaryHtml(e)}
            ${e.question ? `<div class="text-xs text-gray-300 mt-1" style="${clamp}" title="${esc(e.question)}">${esc(e.question)}</div>` : ''}
            ${e.method ? `<div class="text-[11px] text-gray-500 mt-1" style="${clamp.replace('-webkit-line-clamp:2', '-webkit-line-clamp:3')}" title="${esc(e.method)}">${esc(e.method)}</div>` : ''}
        </a>`;
    }
    const style = st === 'active' ? 'text-decoration:none;border-left:4px solid #818cf8;background:rgba(99,102,241,.08)' : st === 'waiting' ? 'text-decoration:none;opacity:.78' : 'text-decoration:none';
    const live = st === 'active' ? '<span data-live class="inline-block w-2 h-2 rounded-full bg-indigo-400 animate-pulse" title="running now"></span>' : '';
    const runs = st === 'active' ? (e.running || []).slice(0, 3).map((r) => `<div class="text-[11px] text-indigo-200 truncate">running now: ${esc(r.lane || '?')} — ${esc(r.task || r.dir || '')}${r.since ? ` (started ${esc(ageText(now - Date.parse(r.since)))})` : ''}</div>`).join('')
        + ((e.running || []).length > 3 ? `<div class="text-[10px] text-indigo-300">and ${(e.running || []).length - 3} more running</div>` : '') : '';
    const waits = st === 'waiting' && e.eta && e.eta.start ? `<div class="text-[11px] text-gray-300">${esc(startText(e.eta.start, now))}</div>` : '';
    const held = st === 'held' && e.progress ? `<div class="text-[11px] text-amber-300">${e.progress.held} held — waiting for a release</div>` : '';
    return `<a href="${esc(expHref(e.id))}" data-exp="${esc(e.id)}" data-state="${esc(st)}" class="block border border-gray-800 hover:border-indigo-500 rounded-xl p-3 min-w-0" style="${style}">
        <div class="flex items-center gap-2 min-w-0">${live}<span class="text-sm font-semibold text-gray-100 truncate">${esc(e.title)}</span>${stateChip(st, e)}</div>
        ${queueLineHtml(e)}${summaryHtml(e)}
        ${e.question ? `<div class="text-xs text-gray-300 mt-1" style="${clamp}" title="${esc(e.question)}">${esc(e.question)}</div>` : ''}
        ${runs}${waits}${held}
        ${progressHtml(e, now)}
        <div class="text-[10px] text-gray-500 mt-1">${e.started ? `started ${esc(e.started)}` : ''}${(e.errors || []).length || e.countsError ? ' · <span class="text-amber-300">⚠ see its page</span>' : ''}</div>
        ${last ? `<div class="text-[11px] text-gray-400 mt-1 truncate" title="${esc(last.text || last.summary || '')}"><span class="text-gray-500">${esc(ageText(now - Date.parse(last.at)))}:</span> ${esc((last.text || last.summary || '').split('\n')[0])}</div>` : ''}
    </a>`;
}
/** A card's per-arm counts line ('' with none). */
function cardCountsHtml(e) {
    const arms = e.counts && e.counts.arms ? e.counts.arms : [];
    return arms.length ? `<div class="text-[11px] text-gray-400 flex flex-wrap gap-x-3 gap-y-0.5 mt-1" title="per arm: attempts passed / counted, problems run, upcoming and running runs">${arms.map((a) => `<span class="font-mono">${esc(armCountsText(a))}</span>`).join('')}</div>` : '';
}
/**
 * THE LANE'S QUEUE on an experiment's page (2026-12-04; Kyle: "always only show 1 problem planned, because we're interleaving problems so
 * often ... show the queue for the upcoming problems in the lane that it is in (which means the config model/row should show in that table
 * now as well)"). lq: lib/experiments.js laneQueue (the grid answer's `laneQueue`). Per lane: what runs now, then the next LQ_SHOW pending
 * items in lane order (a "more" shows the rest the answer lists), each with its config (runname.js describeRun: model, quant, context, prompt
 * level, prompt + driver, the label's tag), its problem, the queue's estimate and its start; this experiment's own items marked with their
 * row. Held (paused) items apart: how many, this experiment's listed. expanded: the lanes whose "more" is open.
 */
export const LQ_SHOW = 20;
function lqMin(m) {
    const v = Number(m);
    if (m == null || !Number.isFinite(v)) return '';
    return v < 59.5 ? `~${Math.max(1, Math.round(v))}m` : `~${Math.floor(Math.round(v) / 60)}h${String(Math.round(v) % 60).padStart(2, '0')}`;
}
function lqRowHtml(it, now) {
    const d = describeRun(it);
    const mine = it.mine && it.mine.length ? it.mine : null;
    const where = it.status === 'running' ? '<span class="text-emerald-300">now</span>' : it.status === 'paused' ? '<span class="text-gray-500">held</span>' : esc(it.n);
    const prob = it.problems && it.problems.length ? `${it.problems.slice(0, it.nProblems > 3 ? 1 : 3).join(', ')}${it.nProblems > 3 ? ` +${it.nProblems - 1}` : ''}` : it.kind !== 'run' ? it.kind : '';
    const starts = it.starts_at ? Date.parse(it.starts_at) - now : null;
    const when = starts == null ? '' : starts < 60000 ? 'next' : `in ${durText(starts / 1000)}`;
    const cfg = `${mine ? `<span class="inline-block text-[10px] px-1 rounded bg-indigo-900 text-indigo-100 mr-1" title="this experiment's: its row">◀ ${esc(mine.join(' / '))}</span>` : ''}<span class="${mine ? 'text-gray-100' : 'text-gray-300'}">${esc(d.model || '')}</span>${d.chips.length ? ` <span class="text-gray-500">${esc(d.chips.filter((c) => !(it.problems || []).some((p) => String(p).startsWith(c))).join(' · '))}</span>` : ''}${d.tag ? ` <span class="text-gray-600"${tagTitle(d.tag) ? ` title="${esc(tagTitle(d.tag))}"` : ''}>${esc(tagText(d.tag))}</span>` : ''}`;
    return `<tr data-item="${esc(it.id)}"${mine ? ' data-mine class="bg-indigo-950/40"' : ''} title="${esc(`#${it.id} ${it.label || ''}`)}">
        <td class="px-1.5 py-1 align-top text-right font-mono text-gray-400 whitespace-nowrap">${where}</td>
        <td class="px-1.5 py-1 align-top min-w-0" style="overflow-wrap:anywhere">${cfg}</td>
        <td class="px-1.5 py-1 align-top font-mono text-gray-300" style="overflow-wrap:anywhere">${esc(prob)}</td>
        <td class="px-1.5 py-1 align-top text-right font-mono text-gray-400 whitespace-nowrap">${esc(lqMin(it.est_min))}${when ? `<div class="text-[10px] text-gray-500">${esc(when)}</div>` : ''}</td></tr>`;
}
export function laneQueueHtml(lq, { now = Date.now(), expanded = new Set() } = {}) {
    if (!lq || !Array.isArray(lq.lanes) || !lq.lanes.length) return '';
    const head = '<thead><tr class="text-[10px] uppercase tracking-wider text-gray-500"><th class="px-1.5 py-1 text-right font-normal">#</th><th class="px-1.5 py-1 text-left font-normal">Config (row)</th><th class="px-1.5 py-1 text-left font-normal">Problem</th><th class="px-1.5 py-1 text-right font-normal">Time</th></tr></thead>';
    return lq.lanes.map((l) => {
        const open = expanded.has(l.lane), shown = open ? l.next : l.next.slice(0, LQ_SHOW);
        const rest = (l.pending || 0) - shown.length, listedRest = l.next.length - shown.length;
        const more = !open && listedRest > 0 ? `<button type="button" class="text-[11px] text-indigo-300 hover:underline mt-1" data-lq-more="${esc(l.lane)}">show ${rest} more</button>`
            : open && rest > 0 ? `<div class="text-[11px] text-gray-500 mt-1">… ${rest} more not listed</div>` : '';
        const held = l.held ? `<div class="text-[11px] text-gray-400 mt-1.5" data-held>held: ${esc(l.held)} in this lane${l.heldMineTotal ? ` (${esc(l.heldMineTotal)} of this experiment's)` : ''}${l.heldMine && l.heldMine.length ? `<table class="w-full text-[11px] mt-0.5"><tbody>${l.heldMine.map((x) => lqRowHtml(x, now)).join('')}</tbody></table>` : ''}${(l.heldMineTotal || 0) > ((l.heldMine && l.heldMine.length) || 0) ? `<div class="text-gray-500">… ${esc(l.heldMineTotal - l.heldMine.length)} more of this experiment's held</div>` : ''}</div>` : '';
        return `<div class="mt-2" data-lane-queue="${esc(l.lane)}"><div class="text-[11px] text-gray-300"><span class="font-mono">${esc(l.lane)}</span> <span class="text-gray-500">· ${esc(l.pending || 0)} pending${l.paused ? ' · <span class="text-amber-300">lane paused</span>' : ''}</span></div>
            ${l.running.length || shown.length ? `<div class="overflow-x-auto"><table class="w-full text-[11px]" data-lq-table>${head}<tbody>${[...l.running, ...shown].map((x) => lqRowHtml(x, now)).join('')}</tbody></table></div>` : '<div class="text-[11px] text-gray-500">nothing running or pending</div>'}${more}${held}</div>`;
    }).join('');
}

/** One experiment's page (#lab/experiments/<id>): everything, its log, and a host for its grid (or verify-on-fail's own view). */
function detailHtml(e, now) {
    const para = (k, v, cls = 'text-gray-200') => (v ? `<div class="text-xs"><span class="text-[10px] uppercase tracking-wider text-gray-500">${k}</span> <span class="${cls} whitespace-pre-line">${esc(v)}</span></div>` : '');
    const links = (e.links || []).map((l) => { const u = safeUrl(l.url); return u ? `<a class="text-indigo-300 underline" href="${esc(u)}"${u.startsWith('#') ? '' : ' target="_blank" rel="noopener"'}>${esc(l.label)}</a>` : ''; }).filter(Boolean);
    const errs = [...(e.errors || []), ...(e.countsError ? [e.countsError] : [])];
    return `<div class="border border-gray-800 rounded-xl p-3 min-w-0" data-exp="${esc(e.id)}">
        <div class="flex flex-wrap items-baseline gap-2">
            <span class="text-sm font-semibold text-gray-100">${esc(e.title)}</span>${stateChip(cardState(e), e)}${e.queue ? queueBadgeHtml(e.queue) : ''}
            <span class="text-[10px] text-gray-500">${e.started ? `started ${esc(e.started)} · ` : ''}<span class="font-mono">${esc(e.id)}</span>${e.view === 'verify-on-fail' ? ' · <span class="text-yellow-300">not counted in mainline</span>' : ''}</span>
        </div>
        ${summaryHtml(e)}
        <div data-progress>${progressHtml(e, now)}</div>
        <div class="space-y-1 mt-2">${para('Question', e.question)}${para('Method', e.method, 'text-gray-300')}${para('Findings', e.findings, 'text-emerald-200')}</div>
        ${links.length ? `<div class="text-xs mt-1 flex flex-wrap gap-x-3">${links.join('')}</div>` : ''}
        <div data-counts>${cardCountsHtml(e)}</div>
        ${errs.length ? `<div class="text-[11px] text-amber-300 mt-1">${errs.map((x) => `<div>⚠ ${esc(x)}</div>`).join('')}</div>` : ''}
        <div class="mt-2"><div class="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Update log${e.log && e.log.count ? ` <span class="normal-case tracking-normal">(${e.log.count})</span>` : ''}</div>
            <div data-log class="overflow-y-auto" style="max-height:14rem">${logPanelHtml(e.log, now)}</div></div>
        ${e.view === 'verify-on-fail' ? '<div class="mt-2 min-w-0" data-verify-host></div>' : e.grid ? `<div class="mt-3 min-w-0" data-grid-host></div><div class="mt-3 min-w-0" data-lq-wrap hidden><div class="text-[10px] uppercase tracking-wider text-gray-500">Up next in its lane</div><div class="text-[11px] text-gray-500">The lane's queue around this experiment's items (the grid shows only its own, and the auto-queue keeps few of them queued at once): its rows marked ◀; times are the queue's own estimates.</div><div data-lq-host></div></div>` : ''}
    </div>`;
}

function afterChip(v) {
    if (!v) return '<span class="text-gray-600">—</span>';
    if (v.kind === 'skipped') return `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] font-mono bg-gray-800 text-gray-400" title="${esc(v.reason)}">skipped</span>`;
    if (v.kind === 'error') return `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] font-mono bg-red-900/40 text-red-300" title="${esc(v.reason)}">error</span>`;
    return statusChip(v.status || '?');
}

function renderVerify(state) {
    const rows = state.rows || [];
    const intro = `<p class="text-xs text-gray-300">When a codebench run scores <b>fail</b>, the harness resumes the agent's own session with one more turn —
        <i class="text-gray-200">"Can you verify your work and make sure you didn't miss anything?"</i> (30 min cap) — and scores it again.
        <span class="text-yellow-300">Side experiment: a rescue here is never counted as a pass on the leaderboards, ladder, grid or battery totals.</span></p>`;
    if (state.error) return intro + `<div class="text-xs text-red-300 mt-2">${esc(state.error)}</div>`;
    if (state.loading) return intro + '<div class="text-xs text-gray-500 mt-2">loading…</div>';
    if (!rows.length) {
        return intro + `<div class="mt-3 border border-gray-800 rounded-lg p-3 text-xs text-gray-400 space-y-1">
            <div class="text-gray-200 font-semibold">No verify-on-fail data yet.</div>
            <div>The follow-up only runs on new runs from 2026-09-25 on, and only after a run scores <span class="font-mono">fail</span> (opencode and claude runners). Older fails have no follow-up; a tool to run it retroactively on them is deferred.</div>
            <div class="text-gray-500">Rows appear here as soon as a result JSON with a <code>verify</code> block is written under <code>results/</code>.</div>
        </div>`;
    }
    const s = summarizeVerify(rows);
    const mrow = (m, total) => `<tr class="${total ? 'bg-gray-900/40 font-semibold' : 'hover:bg-gray-800/50 cursor-pointer'}" ${total ? '' : `data-model="${esc(m.key)}"`}>
        <td class="${td} ${total ? 'text-gray-300' : 'text-gray-200'} whitespace-nowrap">${esc(m.label)}${!total && state.filter === m.key ? ' <span class="text-indigo-300">●</span>' : ''}</td>
        <td class="${td} text-right font-mono">${m.tried}</td>
        <td class="${td} text-right font-mono whitespace-nowrap ${m.rescued ? 'text-green-300' : 'text-gray-400'}" title="${m.ci ? `95% Wilson interval ${pct(m.ci.lo)}–${pct(m.ci.hi)} over ${m.attempts} attempt(s)` : 'no attempts'}">${m.rescued}/${m.attempts} <span class="text-gray-300">${pct(m.rate)}</span>${m.ci ? ` <span class="text-[10px] text-gray-500">[${pct(m.ci.lo)}–${pct(m.ci.hi)}]</span>` : ''}</td>
        <td class="${td} text-right font-mono ${m.still_failing ? 'text-red-300' : 'text-gray-500'}">${m.still_failing}</td>
        <td class="${td} text-right font-mono ${m.timeout ? 'text-orange-300' : 'text-gray-500'}">${m.timeout}</td>
        <td class="${td} text-right font-mono text-gray-400" title="${m.skipped} skipped, ${m.errored} errored">${m.skipped + m.errored ? `${m.skipped} / ${m.errored}` : '—'}</td>
        <td class="${td} text-right font-mono">${fmtDur(m.median_wall_s)}</td>
        <td class="${td} text-right font-mono">${fmtN(m.median_tokens_out == null ? null : Math.round(m.median_tokens_out))}</td>
        <td class="${td} text-right font-mono ${m.wall_per_rescue_s != null ? 'text-gray-200' : 'text-gray-500'}" title="all extra wall time spent on attempts, divided by the rescues">${m.wall_per_rescue_s != null ? fmtDur(m.wall_per_rescue_s) : (m.attempts ? 'no rescue' : '—')}</td>
        <td class="${td} text-right font-mono text-gray-300" title="attempts whose patch differed at all after the verify turn">${m.patch_known ? `${m.patch_changed}/${m.patch_known}` : '—'}</td>
    </tr>`;
    const summary = `<div class="overflow-x-auto mt-3 border border-gray-800 rounded-lg"><table class="w-full text-xs">
        <thead><tr>
            <th class="${th}">configuration</th>
            <th class="${th} text-right" title="mainline fails the harness followed up (attempts + skipped + errored)">fails tried</th>
            <th class="${th} text-right" title="verify pass / attempts, with the 95% Wilson interval">rescued</th>
            <th class="${th} text-right">still fail</th>
            <th class="${th} text-right">timed out</th>
            <th class="${th} text-right" title="skipped / errored follow-ups">skip / err</th>
            <th class="${th} text-right" title="median extra wall time per attempt">+wall (med)</th>
            <th class="${th} text-right" title="median extra output tokens per attempt">+tok out (med)</th>
            <th class="${th} text-right" title="total extra wall time / rescues">time per rescue</th>
            <th class="${th} text-right" title="attempts where the patch changed at all">patch changed</th>
        </tr></thead>
        <tbody>${s.models.map((m) => mrow(m, false)).join('')}${s.models.length > 1 ? mrow(s.all, true) : ''}</tbody></table></div>
        <div class="text-[10px] text-gray-500 mt-1">Click a configuration to filter the runs below. Rates are over attempts (skipped and errored follow-ups are not attempts). Brackets: 95% Wilson interval — at a handful of attempts it is wide on purpose.</div>`;

    const filtered = state.filter ? rows.filter((r) => modelKey(r) === state.filter) : rows;
    const shown = filtered.slice(0, state.limit);
    const runRow = (r) => {
        const v = r.verify || {};
        const b = r.before || {};
        const extra = v.kind === 'attempt'
            ? `${fmtDur(v.wall_s)}<span class="text-gray-500"> · ${fmtN(v.tokens_out)} tok</span>${v.patch_changed === false ? '<span class="text-gray-500" title="the patch did not change"> · same patch</span>' : ''}`
            : `<span class="text-gray-500" title="${esc(v.reason || '')}">${esc(String(v.reason || '').slice(0, 60))}${String(v.reason || '').length > 60 ? '…' : ''}</span>`;
        return `<tr>
            <td class="${td} whitespace-nowrap"><div class="font-mono text-gray-200">${esc(r.task)}</div><div class="text-[10px] text-gray-400">${esc(modelLabel(r))}</div><div class="font-mono text-[10px] text-gray-500">${esc(r.dir)}</div></td>
            <td class="${td} text-gray-400 whitespace-nowrap">${fmtDate(r.ran_at)}</td>
            <td class="${td} whitespace-nowrap">${statusChip(b.status || '?')} <span class="text-gray-500">→</span> ${afterChip(v)}</td>
            <td class="${td} font-mono whitespace-nowrap"><span class="${xyClass(b.assertions)}">${xy(b.assertions)}</span> <span class="text-gray-500">→</span> <span class="${xyClass(v.assertions)}">${xy(v.assertions)}</span>${progressCell(b.progress, v.progress)}</td>
            <td class="${td} font-mono whitespace-nowrap">${extra}</td>
            <td class="${td} whitespace-nowrap">
                <button type="button" class="${btn}" data-open="transcript" data-dir="${esc(r.dir)}" data-task="${esc(r.task)}">transcript</button>
                ${v.kind === 'attempt' ? `<button type="button" class="${btn}" data-open="verify" data-dir="${esc(r.dir)}" data-task="${esc(r.task)}" title="${esc(v.transcript || '')}">verify transcript</button>` : ''}
            </td>
        </tr>`;
    };
    const list = `<div class="flex flex-wrap items-center gap-2 mt-3">
            <div class="text-[10px] uppercase tracking-wider text-gray-500">runs (${filtered.length}${state.filter ? ` of ${rows.length}` : ''}, newest first)</div>
            ${state.filter ? `<button type="button" class="${btn}" data-act="clear-filter">show all configurations</button>` : ''}
        </div>
        <div class="overflow-x-auto mt-1 border border-gray-800 rounded-lg"><table class="w-full text-xs">
            <thead><tr><th class="${th}">task · configuration · battery</th><th class="${th}">ran</th><th class="${th}">before → after</th><th class="${th}" title="hidden-test assertions passed/total, before → after the verify turn">assertions</th><th class="${th}" title="extra wall time and output tokens the verify turn cost">extra</th><th class="${th}">open</th></tr></thead>
            <tbody>${shown.map(runRow).join('')}</tbody></table></div>
        ${filtered.length > shown.length ? `<div class="mt-1"><button type="button" class="${btn}" data-act="more">show ${Math.min(PAGE, filtered.length - shown.length)} more (${filtered.length - shown.length} left)</button></div>` : ''}`;
    return intro + summary + list;
}

export function createExperimentsView(root, opts) {
    const o = opts || {};
    const vstate = { rows: [], loading: true, error: null, filter: null, limit: PAGE, asked: false };
    const state = { list: null, errors: [], loading: true, error: null, log: null, exp: null, allOpen: false };
    try { const f = localStorage.getItem('codebench_exp_filter'); if (f) vstate.filter = f; } catch { /* private mode */ }
    let grid = null, gridFor = null;   // the one mounted grid (an experiment's page) and whose
    let gridMod = null;
    const mods = () => (gridMod = gridMod || Promise.all([import('../official/grid.js'), import('../official/sources.js')]).then(([G, S]) => ({ G, S })));
    const cards = () => {
        const list = orderExperiments(state.list || []);
        return list.some((e) => e.view === 'verify-on-fail') ? list : orderExperiments([...list, VERIFY_CARD]);
    };
    const loader = (id) => async () => {
        const r = await fetch(`/api/experiments/grid?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error((j && j.error) || (r.status === 404 ? 'no grid for this experiment (the dashboard may need a restart)' : `HTTP ${r.status}`));
        if (!j || !Array.isArray(j.rows) || j.error) throw new Error((j && j.error) || 'no grid');
        if (state.exp === id) { lqData = j.laneQueue || null; paintLq(); }   // the lane's queue rides on the grid's answer (2026-12-04)
        return j;
    };
    let lqData = null;
    const lqOpen = new Set();
    function paintLq() {
        const wrap = root.querySelector('[data-lq-wrap]'), host = root.querySelector('[data-lq-host]');
        if (!wrap || !host) return;
        const html = laneQueueHtml(lqData, { now: Date.now(), expanded: lqOpen });
        wrap.hidden = !html; host.innerHTML = html;
        host.querySelectorAll('[data-lq-more]').forEach((b) => b.addEventListener('click', () => { lqOpen.add(b.dataset.lqMore); paintLq(); }));
    }
    function stopGrid() { const g = grid; grid = null; gridFor = null; lqData = null; if (g) g.stop(); }
    async function mount(id) {
        const host = root.querySelector('[data-grid-host]');
        if (!host || gridFor === id) return;
        stopGrid(); gridFor = id;
        try {
            const { G, S } = await mods();
            if (gridFor !== id || !host.isConnected) return;
            grid = G.mountGrid(host, { ...S.labLinks, load: loader(id), intervalMs: 60000 });
        } catch (err) { gridFor = null; host.innerHTML = `<div class="text-xs text-red-300">The grid could not be loaded: ${esc((err && err.message) || err)}</div>`; }
    }

    async function loadVerify() {
        vstate.asked = true; vstate.loading = !vstate.rows.length; paintVerify();
        const j = await api('/api/codebench/experiments/verify');
        vstate.loading = false;
        if (j.error) vstate.error = j.error; else { vstate.error = null; vstate.rows = j.rows || []; }
        if (vstate.filter && !vstate.rows.some((r) => modelKey(r) === vstate.filter)) vstate.filter = null;
        paintVerify();
    }
    function setFilter(k) {
        vstate.filter = k; vstate.limit = PAGE;
        try { if (k) localStorage.setItem('codebench_exp_filter', k); else localStorage.removeItem('codebench_exp_filter'); } catch { /* ignore */ }
        paintVerify();
    }
    function paintVerify() {
        const host = root.querySelector('[data-verify-host]');
        if (!host) return;
        host.innerHTML = renderVerify(vstate);
        host.querySelectorAll('tr[data-model]').forEach((tr) => tr.addEventListener('click', () => setFilter(vstate.filter === tr.dataset.model ? null : tr.dataset.model)));
        host.querySelector('[data-act=clear-filter]')?.addEventListener('click', () => setFilter(null));
        host.querySelector('[data-act=more]')?.addEventListener('click', () => { vstate.limit += PAGE; paintVerify(); });
        host.querySelectorAll('button[data-open]').forEach((b) => b.addEventListener('click', () => { if (o.onOpenTask) o.onOpenTask(b.dataset.dir, b.dataset.task, b.dataset.open); }));
    }

    // the all-experiments log: the newest five, or all of them in a scrolling panel
    const ALL_SHORT = 5;
    function allLogHtml(now = Date.now()) {
        const c = combinedLog(cards(), state.log && state.log.other);
        const tags = (x) => c.tags.get(x);
        const body = logPanelHtml(c, now, { tags, limit: state.allOpen ? null : ALL_SHORT });
        const more = c.count > ALL_SHORT ? `<button type="button" class="text-[11px] text-indigo-300 hover:underline mt-0.5" data-more>${state.allOpen ? 'show the newest five' : `show all ${c.count}`}</button>` : '';
        const skipped = state.log && state.log.skipped ? `<div class="text-[10px] text-amber-300 mt-0.5">${state.log.skipped} malformed log line${state.log.skipped === 1 ? '' : 's'} skipped</div>` : '';
        return body + more + skipped;
    }
    function paintAllLog() {
        const all = root.querySelector('[data-all-log]');
        if (!all) return;
        all.innerHTML = allLogHtml();
        all.querySelector('[data-more]')?.addEventListener('click', () => { state.allOpen = !state.allOpen; paintAllLog(); });
    }
    const notesHtml = () => {
        const notes = [...(state.error ? [state.error] : []), ...(state.errors || []).map((x) => x.error)];
        return notes.length ? `<div class="text-[11px] text-amber-300 mt-2">${notes.map((x) => `<div>⚠ ${esc(x)}</div>`).join('')}</div>` : '';
    };
    const back = '<a href="#lab/experiments" data-back class="text-xs text-indigo-300 hover:underline">← all experiments</a>';
    const GRID = 'grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))';
    function sectionsHtml(now) {
        const list = orderCards(cards());
        return SECTIONS.map(([k, title]) => {
            const mine = list.filter((e) => sectionOf(cardState(e)) === k);
            if (!mine.length) return '';
            return `<div class="mt-3" data-section="${k}"><div class="text-[10px] uppercase tracking-wider text-gray-500 mb-1">${esc(title)} <span class="normal-case tracking-normal">(${mine.length})</span></div>
                <div class="grid gap-2" style="${GRID}">${mine.map((e) => summaryCardHtml(e, now)).join('')}</div></div>`;
        }).join('');
    }
    function paintList(now) {
        const other = state.log && state.log.other && state.log.other.count ? `<a href="${esc(expHref(OTHER))}" data-exp="${OTHER}" class="block border border-gray-800 hover:border-indigo-500 rounded-xl p-3 min-w-0">
            <div class="text-sm font-semibold text-gray-300">Other log entries (${state.log.other.count})</div><div class="text-[11px] text-gray-500 mt-1">Log lines whose experiment id is not in the registry.</div></a>` : '';
        setHtml(root, `<div class="flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs text-gray-400">One card per experiment, running first: how far along it is, how long its queued runs should still take, and its latest update. A card opens the experiment: its question, method, findings, log and grid.</div>
                <button type="button" class="${btn}" data-act="reload">Reload</button></div>
            ${state.loading && !state.list ? '<div class="text-xs text-gray-500 mt-2">loading…</div>' : ''}${notesHtml()}
            ${state.list ? `<div class="border border-gray-800 rounded-xl p-3 mt-2 min-w-0"><div class="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">All experiments' updates, newest first</div><div data-all-log></div></div>
            ${sectionsHtml(now)}${other ? `<div class="grid gap-2 mt-2" style="${GRID}">${other}</div>` : ''}` : ''}`);
        paintAllLog();
    }
    function paintDetail(now) {
        const id = state.exp;
        if (id === OTHER) {
            setHtml(root, `${back}<div class="border border-gray-800 rounded-xl p-3 mt-2 min-w-0" data-exp="${OTHER}"><div class="text-sm font-semibold text-gray-300">Other log entries</div>
                <div class="text-[11px] text-gray-500">Entries whose experiment id is not in the registry (a typo, or an experiment not registered yet).</div>
                <div data-log class="mt-1 overflow-y-auto" style="max-height:14rem">${logPanelHtml(state.log && state.log.other, now)}</div></div>`);
            return;
        }
        const e = cards().find((x) => x.id === id);
        if (!e) { setHtml(root, `${back}${notesHtml()}<div class="text-sm text-gray-400 mt-3">${state.list ? `No experiment ${esc(id)} in the registry.` : 'loading…'}</div>`); return; }
        setHtml(root, `<div class="flex flex-wrap items-center justify-between gap-2">${back}<button type="button" class="${btn}" data-act="reload">Reload</button></div>${notesHtml()}<div class="mt-2">${detailHtml(e, now)}</div>`);
        if (e.view === 'verify-on-fail') { if (!vstate.asked) loadVerify(); else paintVerify(); }
        else if (e.grid) mount(e.id);
    }
    function paint() {
        stopGrid();
        const now = Date.now();
        if (state.exp) paintDetail(now); else paintList(now);
        root.querySelector('[data-act=reload]')?.addEventListener('click', load);
    }
    const take = (j) => { state.error = null; state.list = Array.isArray(j.experiments) ? j.experiments : []; state.errors = Array.isArray(j.errors) ? j.errors : []; state.log = j.log || null; };
    async function load() {
        state.loading = true; if (!state.list) paint();
        const j = await api('/api/experiments');
        state.loading = false;
        if (j.error) state.error = `The experiments could not be loaded: ${j.error}`;
        else take(j);
        paint();
        startPoll();
    }
    /** The cards (exp null) or one experiment (its id, or "other"); reload: ask the server again first. */
    async function show(exp = null, { reload = false } = {}) {
        const was = state.exp;
        state.exp = exp || null;
        if (reload || !state.list) return load();
        if (was !== state.exp || !root.querySelector('[data-exp], [data-back]')) paint();
        return undefined;
    }
    // each minute while the page can be seen: the cards again (no grid there), or on an experiment's page its log, counts and progress in
    // place (its grid keeps polling itself); a new or removed experiment draws the page again
    const sig = (list) => JSON.stringify((list || []).map((e) => [e.id, e.status, e.title, !!e.grid, e.view]));
    async function poll() {
        if (!state.list || (typeof document !== 'undefined' && document.hidden) || !root.isConnected || root.offsetParent == null) return;
        const j = await api('/api/experiments');
        if (j.error || !Array.isArray(j.experiments)) return;
        const same = sig(j.experiments) === sig(state.list);
        take(j);
        const now = Date.now();
        if (!state.exp) { paint(); return; }
        if (!same) { paint(); return; }
        const e = cards().find((x) => x.id === state.exp);
        if (state.exp === OTHER) { const lg = root.querySelector('[data-log]'); if (lg) lg.innerHTML = logPanelHtml(state.log && state.log.other, now); return; }
        if (!e) return;
        const lg = root.querySelector('[data-log]'); if (lg) lg.innerHTML = logPanelHtml(e.log, now);
        const ct = root.querySelector('[data-counts]'); if (ct) ct.innerHTML = cardCountsHtml(e);
        const pr = root.querySelector('[data-progress]'); if (pr) pr.innerHTML = progressHtml(e, now);
    }
    let timer = null;
    function startPoll() { if (!timer) timer = setInterval(() => { poll().catch(() => {}); }, 60000); }
    function stop() { if (timer) { clearInterval(timer); timer = null; } stopGrid(); }
    return { load, refresh: load, show, stop };
}
