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
//   times     (Kyle 11-29: "median and average solve times across the whole map (weighted for problems attempted) in the card for
//             each row") under the strength: the median and average wall time over the problems the row solved, and over every
//             problem it tried (rowTimes): a problem's time is the mean of its counted attempts, so each problem counts once
//             A column likewise ("likewise median/min/max solve times in the column card"): under its share, the median over the rows
//             that solved it (colTimes: a row counts once, at the mean of its solves), the fastest and the slowest single solve
//   colour    (Kyle 11-29: "I'd like its strength score to have color in it") the score, orange (30 and under) to lime (80 and
//             over), one fixed scale for every row (strengthHue) -- no red or emerald, which the boxes use for fail and pass
//   a column  one problem of the set, most information per minute first (Kyle 11-29: "the columns order should switch
//             dynamically when their calculated information density updates": the live ranking the queues follow,
//             lib/officialgrid.js infoOrder; its info/min under the name), the ones it lacks last by name; with no ranking, in
//             the order first completed (completionOrder). An L3 prompt's column is violet; a composite (several bugs in one
//             task) is marked ◆ and its box counts bugs fixed
//   running   (Kyle 11-29: "the currently running tasks should also be indicated") a box whose problem is running on that
//             row now carries a striped "running · 23 min" block: the lab's rows say so (row.running, from the queue); the
//             public page matches the live API's running batteries to the rows' battery prefixes (liveRunningOf). Under it
//             (Kyle 11-29: "token counts should update live on running problems") tokens in / out so far, as a finished
//             line shows them (a continued attempt: its earlier legs + the live one; lib/livetokens.js), and in the panel the
//             tool calls too; refreshed with every poll (each minute)
//   worth     (Kyle 11-29: "The problem columns should show what percent of the strength score they are worth.") under each
//             problem's name its points of the strength's 100 (lib/officialgrid.js problems[].points, ui/shared/officialfit.js
//             gridFit): the fit's difficulty weight, the same for every row. The strength is over the whole corpus, so the set's
//             columns add up to less than 100 (the legend says how much); a held level problem is worth 0%, one the fit never
//             saw shows nothing
//   a box     its counted attempts in order (up to 3): the result and the hidden tests' assertion count (a composite: bugs
//             fixed), wall time, tokens in / out (a continued attempt: summed over its legs; its wall time is the chain's). Green pass, red fail, amber TIMEOUT, olive a composite's partial fix
//   (i)       (Kyle 11-29: the gray setup text takes "a lot of vertical space in these rows; let's hide that behind an (i) icon that
//             is clickable/hoverable that shares all the details of the run") by each row's name: hover shows, click or tap pins
//             the row's setup, harness, strength and its range, counts, times (and the whole set's, estimated: wholeSetTimes),
//             dates and, in the lab, its board entry and batteries (infoHtml); Escape or a click elsewhere closes it
//   non-local (Kyle 11-29: "add a toggle, off by default, to inject non-local rows into this for comparison") a switch above the
//             grid, off on every load; on: the cloud models' rows (lib/officialgrid.js buildCompare, read only then) under the
//             grid's own, strongest first. Off is exactly the grid without them. The column times count the rows shown; the rows'
//             own numbers, the totals and the whole-set estimates never use them. Only where the page gives `compare`
//   any rows  (Kyle 11-30: "Perhaps a few rows can be selected from the solve map to generate this view with whatever rows are desired")
//             the same page over Solve map rows (data.kind 'rows', lib/rowsgrid.js, GET /api/rows-grid, ui/official/rows.js mounts it): a row
//             is `free` (no arm, no board entry, no attempts needed: "pass 5/6 · ran 4/46 · 6 attempts"), its config under its name; a switch,
//             off on every load, shows the official set's columns only (data.officialSet). Where the page gives `officialSwitch` (load({ officialOnly }))
//   queue     (Kyle 11-30: "gray rectangle fill-in with the number the upcoming runs have in the queue"; "queue numbers should be card (lane, really, as a
//             lane can be multi-card) + number") data.kind 'queue' (lib/queuegrid.js, GET /api/queue-grid, Lab › Live's switch, ui/official/queue.js): a box
//             also holds its upcoming runs, "<lane short name> <n>" in a gray rectangle, n the place in that lane's queue (1 = next), the
//             next three and how many more; a row's count of upcoming runs under its tallies; the lanes and what is held over the grid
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
    // one decimal (2026-12-01, Kyle: "the live token counts on the grids: they should have a decimal point value"): 845, 12.3K, 1.2M. A
    // running box and the finished ones beside it read the same way
    if (v >= 999950) return `${(v / 1e6).toFixed(1)}M`;
    if (Math.round(v) >= 1000) return `${(v / 1000).toFixed(1)}K`;
    return String(Math.round(v));
}
const fmtNum = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US'));
const fmtWhen = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'; };

/** Minutes since an ISO time -> "running · 23 min" ("running now" without one). */
export function runningText(run, now = Date.now()) {
    const t = run && Date.parse(run.since);
    if (!Number.isFinite(t)) return 'running now';
    const m = Math.max(0, Math.round((now - t) / 60000));
    return m >= 90 ? `running · ${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `running · ${m} min`;
}
/** The live counts a running box may carry (lib/livetokens.js via the lab's row.running or the live API's batteries). */
const LIVE_COUNTS = ['tokens_in', 'tokens_out', 'tool_calls', 'legs'];
const liveCounts = (b) => Object.fromEntries(LIVE_COUNTS.filter((k) => b && b[k] != null && Number.isFinite(Number(b[k]))).map((k) => [k, Number(b[k])]));
/**
 * The public page's running boxes (no queue there): the live API's running batteries ([{ dir, task, tokens_in?, ... }]) matched
 * to the rows by their battery prefixes (row.prefixes): the part after the prefix starts "l3-" for the L3 prompt (official-fill's
 * and the floor's names), else L2. -> [ { <problem id>: { since: null, live: true, ...its tokens / tool calls / legs so far } } per row ].
 */
export function liveRunningOf(rows, live, problems) {
    const want = new Set((problems || []).map((p) => p.id));
    return (rows || []).map((r) => {
        const out = {};
        for (const b of live || []) {
            const dir = String((b && b.dir) || ''), task = b && b.task;
            if (!task) continue;
            const pre = (r.prefixes || []).find((p) => p && dir.startsWith(p));
            if (!pre) continue;
            const m = /^l(\d+)-/i.exec(dir.slice(pre.length));
            const pid = m && m[1] !== '2' ? `${task}@L${m[1]}` : task;
            if (want.has(pid)) out[pid] = { since: null, live: true, ...liveCounts(b) };
        }
        return out;
    });
}

/** A running box's block: "running · 23 min", and under it the tokens in / out so far in a finished line's format. */
export function runNowHtml(run, now = Date.now()) {
    const has = run && (run.tokens_in != null || run.tokens_out != null);
    const legs = run && run.legs > 1 ? `, summed over its ${run.legs} legs` : '';
    const title = has ? ` title="${esc(`tokens in / out so far${legs}, counted as a finished box counts them; live while it runs`)}"` : '';
    return `<div class="og-runnow"${title}>${esc(runningText(run, now))}${has ? `<br><span class="og-runtok">${esc(fmtTok(run.tokens_in))}/${esc(fmtTok(run.tokens_out))}</span>` : ''}</div>`;
}

/** A problem's points of the strength's 100 -> "2.0%" ("0%" held, "<0.1%" a sliver), or null when the fit never saw it. */
export function fmtPts(p) {
    const v = p && p.points;
    if (v == null || !Number.isFinite(Number(v))) return null;
    if (Number(v) === 0) return '0%';
    return Number(v) < 0.05 ? '<0.1%' : `${Number(v).toFixed(1)}%`;
}
/** The legend's line on the column order. */
export function orderNote(set) {
    return set && set.order === 'info'
        ? 'columns: most information per minute first (live; re-sorts as results land), its value as "/min" under each name; problems not ranked yet last, by name'
        : 'columns: in the order first completed, left to right; not run yet after them, next to run first';
}
/** The legend's line on the columns' shares, or null when the grid has none (no fit). */
export function worthNote(set) {
    const probs = (set && set.problems) || [];
    if (!probs.some((p) => p.points != null) || set.points == null) return null;
    const tot = Number(set.points);
    const who = set.id === 'rows' ? `the ${probs.length} problem${probs.length === 1 ? '' : 's'} shown carry` : `the set's ${probs.length} problems carry`;
    return `% under each problem: its share of the strength score's 100 points, the fit's difficulty weight (the same for every row; it moves a little with each refit). `
        + `The strength is over the whole corpus: ${who} ${tot.toFixed(1)} of the 100, the other problems the rest. `
        + 'A row earns a problem\'s share × its fitted chance of solving it, not the full share for a pass.';
}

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
        + (s.source === 'leaderboard-row' ? ', the Leaderboard\'s row for it: the config it shows, fitted on that config\'s whole record. '
            : s.source === 'row' ? ', this row as the Solve map has it (it is fitted on the row\'s whole record; its boxes here are its earliest runs per problem). '
            : s.source === 'compare' ? ', from this row\'s boxes here alone (its Leaderboard row also counts its runs on other problems). ' : s.source === 'leaderboard' ? ', this entry\'s official row there. '
            : s.source === 'arm' ? ', this arm\'s attempts on the grid\'s problems as a group of its own beside the official rows (its runs also sit in their own configs there). '
            : ', with this entry\'s counted attempts as a group of its own (it has no Leaderboard row until complete). ')
        + 'It is the expected difficulty-weighted score over the whole corpus, so a row with few attempts sits near the typical config\'s value and its range is wide. '
        + `95% range ${range}, as on the Leaderboard: ${from}.`
        + (s.widen && s.widen !== 1 ? ` (Widened x${s.widen}; the fit's own range is ${r1(s.lo)}–${r1(s.hi)}.)` : '')
        + (s.n != null ? ` Fitted on ${s.n} problem${s.n === 1 ? '' : 's'}${problems ? ` of ${problems}` : ''}.` : '');
    return { big: s.strength.toFixed(1), range, title };
}

/** A strength's hue on the fixed scale: 18 (orange) at 30 and under to 84 (lime) at 80 and over. null: no estimate. */
export function strengthHue(v) {
    if (v == null || !Number.isFinite(Number(v))) return null;
    return Math.round(18 + 66 * Math.min(1, Math.max(0, (Number(v) - 30) / 50)));
}

/**
 * A strength cell on E-ink: its hue's fill and the ink that reads on it (2026-12-01, Kyle: "the strength values also produce some dark numbers
 * on e.g. darker red colors that aren't super legible (though the black on yellow looks good there at that font size"). By the cell's own
 * luminance: a light one (the yellows and limes) keeps black; a mid one (the oranges and reds, where black could not be read) is taken darker in
 * its own hue, and white. -> { fill, ink } (hex)
 */
export function einkStrength(h) {
    const rgb = (l) => { const k = (n) => (n + h / 30) % 12, a = Math.min(l, 1 - l); return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))); };
    const lum = (c) => c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const hex = (c) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
    if (lum(rgb(0.5)) >= 0.5) return { fill: hex(rgb(0.5)), ink: '#000000' };
    let l = 0.5;
    while (l > 0.1 && lum(rgb(l)) > 0.155) l -= 0.005;
    return { fill: hex(rgb(l)), ink: '#ffffff' };
}

const mean = (xs) => xs.reduce((t, x) => t + x, 0) / xs.length;
function median(xs) {
    const s = xs.slice().sort((a, b) => a - b), k = Math.floor(s.length / 2);
    return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
/**
 * A row's wall times over the whole map -> { solved, tried }, each { n, median, mean } (seconds; n: problems) or null with none.
 * Every problem counts once, however many attempts it has: its time is the mean of its counted attempts (`tried`), or of the
 * ones that solved it (`solved`). A continued attempt's time is its whole chain's; a running box is not counted yet.
 */
export function rowTimes(r, set) {
    const solved = [], tried = [];
    for (const p of (set && set.problems) || []) {
        const list = ((r && r.cells && r.cells[p.id]) || []).filter((a) => a && a.wall_s != null && Number.isFinite(Number(a.wall_s)));
        if (!list.length) continue;
        tried.push(mean(list.map((a) => Number(a.wall_s))));
        const ok = list.filter((a) => a.solved);
        if (ok.length) solved.push(mean(ok.map((a) => Number(a.wall_s))));
    }
    const of = (xs) => (xs.length ? { n: xs.length, median: median(xs), mean: mean(xs) } : null);
    return { solved: of(solved), tried: of(tried) };
}
/**
 * A problem's times over the grid's rows -> { solved, tried }, each { n (rows), median, min: { s, row }, max: { s, row } } or null.
 * The median counts each row once (the mean of its solving / counted attempts); min and max are single attempts, with their row.
 */
export function colTimes(rows, pid) {
    const make = (want) => {
        const per = [], all = [];
        for (const r of rows || []) {
            const list = ((r && r.cells && r.cells[pid]) || []).filter((a) => a && want(a) && a.wall_s != null && Number.isFinite(Number(a.wall_s)));
            if (!list.length) continue;
            per.push(mean(list.map((a) => Number(a.wall_s))));
            for (const a of list) all.push({ s: Number(a.wall_s), row: `${r.model}${r.arm ? ` (${r.arm})` : ''}` });
        }
        if (!per.length) return null;
        all.sort((a, b) => a.s - b.s);
        return { n: per.length, median: median(per), min: all[0], max: all[all.length - 1] };
    };
    return { solved: make((a) => a.solved), tried: make(() => true) };
}
/** A column header's three time lines ('' before any row has tried it; dashes while no row has solved it). */
export function colTimesHtml(rows, pid) {
    const t = colTimes(rows, pid);
    if (!t.tried) return '';
    const x = t.solved;
    const title = (x ? `Solve time, solved by ${x.n} of the ${t.tried.n} row${t.tried.n === 1 ? '' : 's'} that tried it: median ${fmtWall(x.median)} (each row once), fastest ${fmtWall(x.min.s)} on ${x.min.row}, slowest ${fmtWall(x.max.s)} on ${x.max.row}.`
        : `Not solved by any of the ${t.tried.n} row${t.tried.n === 1 ? '' : 's'} that tried it.`)
        + ` All tries, fails and TIMEOUTs included: median ${fmtWall(t.tried.median)}, ${fmtWall(t.tried.min.s)} to ${fmtWall(t.tried.max.s)}.`;
    const line = (word, v) => `<span><i>${word}</i> <b>${esc(v)}</b></span>`;
    return `<span class="og-ct" title="${esc(title)}">${line('med', x ? fmtWall(x.median) : '—')}${line('min', x ? fmtWall(x.min.s) : '—')}${line('max', x ? fmtWall(x.max.s) : '—')}</span>`;
}
const ESTIMATE_MIN = 5;   // problems a row needs before its whole-set times are estimated
/**
 * A row's times over the WHOLE set -> { median, mean, estimated (how many problems are estimates) }, or null with fewer than
 * ESTIMATE_MIN problems. Rows have tried different problems, so their own medians are not over the same ones. A problem the row tried
 * keeps its own time; one it has not is the rows' usual time for it x the row's pace (log-additive: time = problem x row,
 * fitted on `rows`; a problem no row has tried is taken as a typical one). The average of the estimates is corrected for the spread
 * of the row's own times about that fit (Duan's smearing factor), as the exponential of a mean log is not a mean.
 */
export function wholeSetTimes(r, set, rows) {
    const ids = ((set && set.problems) || []).map((p) => p.id);
    const logs = (x) => {
        const out = new Map();
        for (const id of ids) {
            const w = ((x && x.cells && x.cells[id]) || []).filter((a) => a && a.wall_s != null && Number(a.wall_s) > 0).map((a) => Number(a.wall_s));
            if (w.length) out.set(id, Math.log(mean(w)));
        }
        return out;
    };
    const own = logs(r);
    if (own.size < ESTIMATE_MIN) return null;
    const fit = (rows || []).map(logs).filter((m) => m.size >= ESTIMATE_MIN);
    if (!fit.length) return null;
    const pace = fit.map(() => 0), q = new Map();
    for (let k = 0; k < 100; k++) {
        for (const id of ids) {
            const v = fit.flatMap((m, i) => (m.has(id) ? [m.get(id) - pace[i]] : []));
            if (v.length) q.set(id, mean(v));
        }
        fit.forEach((m, i) => { pace[i] = mean([...m].map(([id, t]) => t - q.get(id))); });
    }
    const typical = mean([...q.values()]);
    const qOf = (id) => (q.has(id) ? q.get(id) : typical);
    const mine = mean([...own].map(([id, t]) => t - qOf(id)));
    const smear = mean([...own].map(([id, t]) => Math.exp(t - qOf(id) - mine)));
    const full = ids.map((id) => (own.has(id) ? Math.exp(own.get(id)) : Math.exp(qOf(id) + mine) * smear));
    return { median: median(full), mean: mean(full), estimated: ids.length - own.size };
}
const armChip = (r) => (r.compare ? ` <span class="og-arm is-cloud">cloud${r.effort ? ` · ${esc(r.effort)}` : ''}</span>`
    : r.arm ? ` <span class="og-arm${r.arm === 'upgraded' ? ' is-up' : ''}">${esc(ARM_WORD[r.arm] || r.arm)}</span>` : '');
/** Everything about a row, for its (i): [[label, text]] pairs (text only; the caller escapes). */
export function infoItems(r, set, { publicSite = false, rows = [] } = {}) {
    const nProb = ((set && set.problems) || []).length;
    const st = strengthText(r.strength, { problems: nProb });
    const t = rowTimes(r, set), whole = t.tried && t.tried.n < nProb ? wholeSetTimes(r, set, rows) : null;
    const line = (x) => `median ${fmtWall(x.median)}, average ${fmtWall(x.mean)}`;
    const all = Object.values(r.cells || {}).flat();
    const fresh = all.filter((a) => a && a.fresh).length;
    const run = Object.keys(r.running || {});
    const need = r.compare || r.free ? null : r.needed ?? nProb * ((set && set.attempts) || 0);
    return [
        ['setup', r.detail],
        ['arm', r.armLabel && r.arm && r.armLabel.startsWith(r.arm) ? r.armLabel : [ARM_WORD[r.arm] || r.arm, r.armLabel].filter(Boolean).join(': ')],
        ['error', r.error],
        ['strength', r.error || r.queue ? null : r.strength && r.strength.strength != null ? `${st.big} of 100 (95% range ${st.range})` : 'no counted attempt yet'],
        ['attempts', r.error ? null : `${fmtNum(r.counted)}${need == null ? '' : ` of ${fmtNum(need)}`} counted, ${fmtNum(r.passes)} passed`],
        ['problems', r.error ? null : `${fmtNum(r.problemsRun)} of ${nProb} run${r.problemsPassed != null ? `, ${fmtNum(r.problemsPassed)} solved` : ''}`],
        ['time, solved', t.solved && `${line(t.solved)} (${t.solved.n} problems)`],
        ['time, tried', t.tried && `${line(t.tried)} (${t.tried.n} problems, fails included)`],
        ['time, whole set', whole && `about ${line(whole)} (${whole.estimated} of ${nProb} problems estimated: this row's pace on the rows' usual times)`],
        ['runs from', all.length && (r.from || r.to) ? `${fmtWhen(r.from)} to ${fmtWhen(r.to)}` : null],
        ['counted as', r.countedAs ? r.countedAs : r.compare ? 'not official runs: the earliest runs of this model and effort on these problems, counted by the board\'s rules' : r.free && r.official ? (all.length ? `official attempts of "${r.official.label}" on ${r.official.set}: ${fresh} fresh, ${all.length - fresh} leveraged (earlier runs of the same config)` : null)
            : r.free ? (all.length ? `this row's earliest ${(set && set.attempts) || 3} scored runs per problem, at whatever prompt setup, harness and cap it ran them (bonus tests, and INVALID batteries, left out)` : null)
            : all.length ? `${fresh} fresh, ${all.length - fresh} leveraged (earlier runs of the same config)` : null],
        ...(publicSite ? [] : [
            ['running now', run.length ? run.join(', ') : null],
            ['board entry', r.label ? `${r.label} (${r.entry})` : null],
            ['configs', r.free && r.configs > 1 ? `${r.configs} pooled` : null],
            ['queued', queuedCount(r) ? `${queuedCount(r)} upcoming runs: ${Object.entries(r.pending).slice(0, 12).map(([pid, l]) => `${pid} (${l.slice(0, 2).map((x) => `${x.short} ${x.n}`).join(', ')})`).join('; ')}` : null],
            ['batteries', (r.prefixes || []).filter(Boolean).map((p) => `${p}…`).join('\n')],
        ]),
    ].filter(([, v]) => v);
}
/** The (i) popover's HTML. */
export function infoHtml(r, set, { publicSite = false, rows = [], modelHref = null } = {}) {
    const key = r.modelKey || Object.values(r.cells || {}).flat().map((a) => a && a.modelKey).find(Boolean);
    return `<h3>${esc(r.model)}${armChip(r)}</h3><dl>${infoItems(r, set, { publicSite, rows }).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
        + (modelHref && key ? `<a href="${esc(modelHref(key))}">the model's results page →</a>` : '');
}
/** The row header's two time lines ('' before the first counted attempt). */
export function timesHtml(r, set) {
    const t = rowTimes(r, set);
    if (!t.tried) return '';
    const total = ((set && set.problems) || []).length;
    const line = (word, x) => `<span>${word} ${x ? fmtNum(x.n) : 0}</span><span><b>${esc(x ? fmtWall(x.median) : '—')}</b> med</span><span><b>${esc(x ? fmtWall(x.mean) : '—')}</b> avg</span>`;
    const title = `Wall time per problem, median and average. solved: the ${t.solved ? t.solved.n : 0} problems with a passing attempt, the passing attempts' time. `
        + `tried: all ${t.tried.n} problems with a counted attempt, fails and TIMEOUTs included. `
        + `Each problem counts once, at the mean of its counted attempts.`
        + (t.tried.n < total ? ` ${total - t.tried.n} of the set's ${total} problems have no counted attempt here yet, so a row that has run other problems is not timed on the same ones.` : '');
    return `<div class="og-times" title="${esc(title)}">${line('solved', t.solved)}${line('tried', t.tried)}</div>`;
}

const ARM_WORD = { upgraded: 'upgraded', plain: 'plain' };

const E = 'html[data-theme="light"][data-motion="off"]';   // E-ink
// the legend's ramp there: the cells' own fills, a hard step where the ink changes
const EINK_RAMP = Array.from({ length: 67 }, (_, i) => einkStrength(18 + i).fill).map((c, i) => `${c} ${Math.round(i / 67 * 1000) / 10}% ${Math.round((i + 1) / 67 * 1000) / 10}%`).join(', ');
const CSS = `
.og { --og-bg: #0c0d11; --og-s1: #15171d; --og-s2: #1c1f27; --og-b: #2a2e39; --og-t1: #e6e8ee; --og-t2: #a3a9b7; --og-t3: #6f7686;
  --og-pass: #10b981; --og-fail: #ef4444; --og-time: #f59e0b; --og-part: #a3a635; --og-up: #818cf8; color: var(--og-t1); font-size: 12px; }
.og-top { display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; align-items: baseline; margin: 0 0 .6rem; }
.og-title { font-size: 15px; font-weight: 600; }
.og-note { color: var(--og-t2); font-size: 11.5px; line-height: 1.45; max-width: 70rem; margin: 0 0 .6rem; }
.og-legend { display: flex; flex-wrap: wrap; gap: .35rem 1rem; color: var(--og-t2); font-size: 11.5px; margin: 0 0 .6rem; padding: .45rem .65rem;
  border: 1px solid var(--og-b); border-radius: 8px; background: var(--og-s1); }
.og-help { margin: 0 0 .6rem; } .og-help > summary { cursor: pointer; color: var(--og-t2); font-size: 11.5px; padding: .15rem 0; }
.og-help[open] > summary { margin-bottom: .35rem; }
.og-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: .3rem; vertical-align: -1px; }
.og-wrap { overflow-x: auto; overflow-y: hidden; border: 1px solid var(--og-b); border-radius: 10px; background: var(--og-bg); }
.og-t { border-collapse: separate; border-spacing: 0; }
.og-t th, .og-t td { border-right: 1px solid var(--og-b); border-bottom: 1px solid var(--og-b); padding: 0; vertical-align: top; }
.og-t thead th { background: var(--og-s1); }   /* Kyle 11-29: the column names scroll away with the page (a sticky header in an inner scroll box froze half the screen) */
.og-t thead th.og-corner { position: sticky; left: 0; z-index: 4; text-align: left; padding: .5rem .6rem; font-weight: 500; color: var(--og-t2); min-width: 15.5rem; }
.og-ph { width: 4.9rem; min-width: 4.9rem; }
.og-ph > div { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; font: 500 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--og-t2); padding: .45rem .2rem; height: 17rem; box-sizing: border-box; text-align: left; margin: 0 auto; }
.og-ph.og-l3 > div { color: #c4b5fd; }
.og-ph .og-pts { display: block; text-align: center; font: 500 10px/1.2rem ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--og-t2); border-top: 1px solid var(--og-b); padding: .1rem 0; }
.og-ph .og-pts > span { display: block; } .og-ph .og-pts .og-ipm { color: var(--og-t3); }
.og-ph .og-ct { display: block; padding: .15rem .45rem .2rem; border-top: 1px solid var(--og-b); font: 10px/1.2rem ui-monospace, SFMono-Regular, Menlo, monospace; cursor: help; }
.og-ph .og-ct > span { display: flex; justify-content: space-between; gap: .3rem; max-width: 5rem; margin: 0 auto; }
.og-ph .og-ct i { font-style: normal; font-weight: 400; color: var(--og-t3); } .og-ph .og-ct b { font-weight: 600; color: var(--og-t1); }
.og-ph .og-comp { color: var(--og-time); }
.og-ph .og-pts .og-diff { font-weight: 600; cursor: help; }
.og-exp { margin: 1px 2px 2px; text-align: center; color: var(--og-t3); font: 9.5px/1.25 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; cursor: help; }
.og-c.is-empty .og-exp { margin-top: 4px; }
.og-t tbody th { position: sticky; left: 0; z-index: 1; background: var(--og-s1); text-align: left; font-weight: 400; padding: .5rem .6rem; min-width: 15.5rem; max-width: 17rem; }
.og-t tbody tr.og-up th { box-shadow: inset 3px 0 0 var(--og-up); }
.og-t tbody tr.og-pair td, .og-t tbody tr.og-pair th { border-bottom: 2px solid #3a3f4d; }
.og-model { font-weight: 600; font-size: 12.5px; }
.og-arm { display: inline-block; font-size: 10px; padding: 0 .35rem; border-radius: 4px; margin-left: .3rem; vertical-align: 1px; background: var(--og-s2); color: var(--og-t2); }
.og-arm.is-up { color: #c7d2fe; background: rgba(129,140,248,.18); }
.og-tags { white-space: nowrap; }
.og-q { display: block; margin: 2px; padding: 2px 5px 3px; text-align: center; border-radius: 3px; background: rgba(148,163,184,.22); border: 1px solid rgba(148,163,184,.35); color: var(--og-t1); font: 600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
.og-qmore { opacity: .75; } .og-legend .og-qswatch { display: inline-block; width: 18px; height: 9px; border-radius: 2px; margin-right: .3rem; vertical-align: -1px; background: rgba(148,163,184,.35); border: 1px solid rgba(148,163,184,.5); }
html[data-theme="light"] .og-q { background: rgba(100,116,139,.18); border-color: rgba(100,116,139,.4); }
.og-detail2 { color: var(--og-t2); font-size: 10.5px; line-height: 1.35; margin-top: .1rem; overflow-wrap: anywhere; }
.og-arm.is-cloud { color: #7dd3fc; background: rgba(56,189,248,.14); }
.og-t tbody tr.og-cmp th { box-shadow: inset 3px 0 0 #38bdf8; }
.og-t tbody tr.og-sep th { position: static; max-width: none; padding: .3rem .6rem; font-size: 11px; color: var(--og-t2); background: var(--og-s2); border-bottom: 2px solid #3a3f4d; }
.og-t tbody tr.og-sep th > span { position: sticky; left: .6rem; display: inline-block; max-width: calc(100vw - 4rem); }
.og-t tbody tr.og-grp th { font-weight: 600; color: var(--og-t1, inherit); border-top: 2px solid #3a3f4d; }
/* a reference row: muted by its text colour on a solid tint (the header cell is sticky: cells scrolled under it must never show through) */
.og-t tbody tr.og-ref > th { background: var(--og-s2); color: var(--og-t2); } .og-t tbody tr.og-ref > th .og-model { color: var(--og-t2); }
.og-arm.og-reftag { color: var(--og-t2); background: var(--og-s1); }
/* the label column at its full width (a wrapping title and details line no longer push it there themselves: 12-04) */
.og-t.og-compact tbody th { padding: .2rem .5rem; vertical-align: middle; min-width: 17rem; }
.og-cline { display: block; min-width: 0; cursor: pointer; }
/* a row title is never cut (2026-12-04, Kyle: "row titles cut." -- effort 0.4 / 0.99 rows read the same): it wraps in the column */
.og-cl1 { display: flex; align-items: flex-start; gap: .25rem; min-width: 0; }
.og-cl1 .og-model { white-space: normal; overflow-wrap: anywhere; line-height: 1.25; min-width: 0; flex: 1 1 auto; }
.og-cl1 .og-chev { line-height: 15.6px; }
/* the details line wraps between its pieces too (each piece whole): on a phone "pass 39/46" was clipped off its end */
.og-cl2 { display: flex; flex-wrap: wrap; align-items: center; column-gap: .45rem; row-gap: .1rem; white-space: nowrap; min-width: 0; padding-left: 1.05rem; margin-top: .1rem; color: var(--og-t2); font-size: 10.5px; }
.og-cl2 .og-tags { flex: none; display: inline-flex; gap: .2rem; align-items: center; } .og-cl2 .og-arm { margin-left: 0; }
.og-chev { flex: none; background: none; border: 0; padding: 0 .1rem; color: var(--og-t3); font-size: 10px; cursor: pointer; }
.og-sc { flex: none; font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; cursor: help; }
@media (max-width: 640px) { .og-t.og-compact tbody th { min-width: 13rem; max-width: 13rem; } }
.og-sc span { color: var(--og-t2); font-weight: 400; font-size: 10.5px; } .og-sc b.og-hue { color: hsl(var(--og-h) 88% 60%); }
.og-pk { flex: none; color: var(--og-t3); font: 10.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.og-toggle { display: inline-flex; align-items: center; gap: .45rem; margin-left: auto; padding: .15rem 0; background: none; border: 0; color: var(--og-t2); font: inherit; font-size: 12px; cursor: pointer; }
.og-toggle i { position: relative; flex: none; width: 28px; height: 16px; border-radius: 999px; background: var(--og-b); transition: background .15s; }
.og-toggle i::after { content: ''; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 999px; background: var(--og-t2); transition: transform .15s; }
.og-toggle[aria-checked="true"] { color: var(--og-t1); } .og-toggle[aria-checked="true"] i { background: #0284c7; }
.og-toggle[aria-checked="true"] i::after { transform: translateX(12px); background: #fff; }
.og-toggle:focus-visible { outline: 2px solid #38bdf8; outline-offset: 3px; border-radius: 4px; }
.og-i { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; margin-left: .35rem; padding: 0; vertical-align: 1px; position: relative;
  border: 1px solid var(--og-t3); border-radius: 999px; background: none; color: var(--og-t2); font: italic 600 10px/1 Georgia, 'Times New Roman', serif; cursor: pointer; }
.og-i::after { content: ''; position: absolute; inset: -9px; }   /* a finger-sized target */
.og-i:hover, .og-i:focus-visible, .og-i[aria-expanded="true"] { color: var(--og-bg); background: var(--og-t1); border-color: var(--og-t1); }
.og-pop { position: fixed; z-index: 70; width: min(27rem, calc(100vw - 1rem)); max-height: min(34rem, calc(100vh - 1rem)); overflow: auto; background: var(--og-s1);
  border: 1px solid var(--og-b); border-radius: 10px; box-shadow: 0 12px 40px rgba(0,0,0,.55); padding: .7rem .85rem .8rem; }
.og-pop h3 { font-size: 13px; font-weight: 600; margin: 0 0 .4rem; }
.og-pop dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .2rem .8rem; margin: 0; font-size: 11.5px; line-height: 1.4; }
.og-pop dt { color: var(--og-t3); } .og-pop dd { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.og-pop a { display: inline-block; margin-top: .5rem; font-size: 11.5px; color: #a5b4fc; }
.og-str { display: flex; align-items: baseline; gap: .45rem; margin-top: .35rem; cursor: help; }
.og-str b { font: 600 17px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.og-str span { color: var(--og-t2); font-size: 10.5px; }
.og-str b.og-hue { color: hsl(var(--og-h) 88% 60%); }
.og-legend i.og-ramp { width: 46px; background: linear-gradient(90deg, hsl(18 88% 60%), hsl(51 88% 60%), hsl(84 88% 60%)); }
.og-times { display: grid; grid-template-columns: max-content max-content max-content; gap: 0 .7rem; margin-top: .35rem; cursor: help; color: var(--og-t3);
  font: 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
.og-times b { font-weight: 600; color: var(--og-t1); }
.og-times span:nth-child(3n+1) { color: var(--og-t2); }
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
.og-runnow { margin: 2px; padding: 1px 4px 2px; border-radius: 3px; border-left: 3px solid #38bdf8; font: 600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #7dd3fc; white-space: nowrap; background: repeating-linear-gradient(135deg, rgba(56,189,248,.20) 0 6px, rgba(56,189,248,.06) 6px 12px);
  background-size: 17px 17px; animation: og-stripes 1.2s linear infinite; }
@keyframes og-stripes { from { background-position: 0 0; } to { background-position: 17px 0; } }
.og-runnow .og-runtok { font-weight: 400; color: var(--og-t2); }
.og-legend .og-runswatch { display: inline-block; width: 18px; height: 9px; border-radius: 2px; margin-right: .3rem; vertical-align: -1px; border-left: 3px solid #38bdf8;
  background: repeating-linear-gradient(135deg, rgba(56,189,248,.35) 0 3px, rgba(56,189,248,.08) 3px 6px); }
.og-legend .og-key { display: inline-flex; align-items: center; gap: .25rem; }
.og-legend b { color: var(--og-t1); font-weight: 600; }
@media (prefers-reduced-motion: reduce) { .og-runnow { animation: none; } .og-toggle i, .og-toggle i::after { transition: none; } }
html[data-motion="off"] .og-runnow { animation: none; }
/* the lab dashboard's light / e-ink theme (ui/shared/themepref.js sets html[data-theme]); the public site is dark only */
html[data-theme="light"] .og { --og-bg: #ffffff; --og-s1: #f3f4f6; --og-s2: #e7e9ee; --og-b: #c7ccd6; --og-t1: #111318; --og-t2: #3b4150; --og-t3: #5c6372; --og-up: #4f46e5; }
/* on white a legible hue is brown or olive: the hue goes behind dark digits instead */
html[data-theme="light"] .og-str b.og-hue, html[data-theme="light"] .og-sc b.og-hue { color: #111318; background: hsl(var(--og-h) 92% 68%); padding: .1rem .3rem; border-radius: 4px; }
html[data-theme="light"] .og-legend i.og-ramp { background: linear-gradient(90deg, hsl(18 92% 68%), hsl(51 92% 68%), hsl(84 92% 68%)); }
html[data-theme="light"] .og-a.k-pass .r { color: #047857; } html[data-theme="light"] .og-a.k-fail .r { color: #b91c1c; }
html[data-theme="light"] .og-a.k-timeout .r { color: #b45309; } html[data-theme="light"] .og-a.k-partial .r { color: #5b5d12; }
html[data-theme="light"] .og-ph.og-l3 > div, html[data-theme="light"] .og-l3t { color: #6d28d9; } html[data-theme="light"] .og-ph .og-comp { color: #b45309; }
html[data-theme="light"] .og-arm.is-up { color: #3730a3; background: rgba(79,70,229,.12); }
html[data-theme="light"] .og-t tbody tr.og-pair td, html[data-theme="light"] .og-t tbody tr.og-pair th { border-bottom-color: #8f96a3; }
html[data-theme="light"] .og-run a { color: #4338ca; } html[data-theme="light"] .og-err { color: #b91c1c; }
html[data-theme="light"] .og-arm.is-cloud { color: #075985; background: rgba(2,132,199,.14); }
html[data-theme="light"] .og-t tbody tr.og-sep th { border-bottom-color: #8f96a3; }
html[data-theme="light"] .og-pop a { color: #4338ca; }
html[data-theme="light"] .og-panel, html[data-theme="light"] .og-pop { box-shadow: 0 12px 40px rgba(0,0,0,.18); }
html[data-theme="light"] .og-runnow { color: #075985; border-left-color: #0284c7; background: repeating-linear-gradient(135deg, rgba(2,132,199,.22) 0 6px, rgba(2,132,199,.06) 6px 12px); background-size: 17px 17px; }
html[data-theme="light"] .og-legend .og-runswatch { border-left-color: #0284c7; }
/* E-INK (2026-11-30, Kyle: "e-ink color should have vibrant colors where it uses it so that green or red are clear and don't look like a bunch of
   gray/black on white for the 'official grid', et al."): solid saturated boxes with a black edge, white ink on the dark fills (12-01: black on a mid fill could not be read), dark greys for text; the palette
   (--eink-*) and the rule are the dashboard's ui/shared/themecss.js; the public site has no theme switch */
${E} .og { --og-s1: #ffffff; --og-s2: #e6e6e6; --og-b: #8a8a8a; --og-t1: #000000; --og-t2: #1f1f1f; --og-t3: #333333; --og-up: var(--eink-purple); }
${E} .og-t tbody th, ${E} .og-model { color: #000; }
${E} .og-a { border: 1px solid #000; border-left-width: 3px; font-weight: 600; }
${E} .og-a.k-pass { background: var(--eink-pass); color: var(--eink-pass-ink); } ${E} .og-a.k-fail { background: var(--eink-fail); color: var(--eink-fail-ink); }
${E} .og-a.k-timeout { background: var(--eink-timeout); color: var(--eink-timeout-ink); } ${E} .og-a.k-partial { background: var(--eink-partial); color: var(--eink-partial-ink); }
${E} .og-a .r, ${E} .og-a .m, ${E} .og-a.k-pass .r, ${E} .og-a.k-fail .r, ${E} .og-a.k-timeout .r, ${E} .og-a.k-partial .r, ${E} .og-runnow .og-runtok { color: inherit; }
${E} .og-runnow .og-runtok { font-weight: 600; }
${E} .og-runnow { color: var(--eink-running-ink); background: var(--eink-running); border: 1px solid #000; border-left-width: 3px; }
${E} .og-legend .og-runswatch { background: var(--eink-running); border: 1px solid #000; }
${E} .og-q { color: var(--eink-queued-ink); background: var(--eink-queued); border: 1.5px solid #000; } ${E} .og-qmore { opacity: 1; }
${E} .og-legend .og-qswatch { background: var(--eink-queued); border: 1px solid #000; } ${E} .og-legend i { outline: 1px solid #000; }
${E} .og-arm { color: #000; background: #fff; box-shadow: inset 0 0 0 1px #000; } ${E} .og-arm.is-up { color: var(--eink-purple-ink); background: var(--eink-purple); }
${E} .og-arm.is-cloud { color: var(--eink-running-ink); background: var(--eink-running); } ${E} .og-t tbody tr.og-cmp th { box-shadow: inset 3px 0 0 var(--eink-running); }
/* each strength value: its own fill and ink (einkStrength) */
${E} .og-str b.og-hue, ${E} .og-sc b.og-hue { color: var(--og-ei); background: var(--og-ef); outline: 1px solid #000; }
${E} .og-legend i.og-ramp { background: linear-gradient(90deg, ${EINK_RAMP}); }
${E} .og-c.is-empty, ${E} .og-c.is-empty:hover { background: var(--og-bg); } ${E} .og-err { color: var(--eink-fail); }
${E} .og-panel, ${E} .og-pop { box-shadow: none; border: 2px solid #000; }
${E} .og-toggle[aria-checked="true"] i { background: var(--eink-running); }
@media (max-width: 640px) { .og-t thead th.og-corner, .og-t tbody th { min-width: 11rem; max-width: 12rem; } .og-wrap { max-height: none; }
  .og-times { font-size: 9.5px; column-gap: .4rem; } }
`;
function ensureStyle(doc) {
    if (!doc || doc.getElementById('og-style')) return;
    const st = doc.createElement('style');
    st.id = 'og-style';
    st.textContent = CSS;
    doc.head.appendChild(st);
}

/** A row's header cell (the left column). i: the row's place, for its (i). */
export function rowHeaderHtml(r, set, i = 0, { compact = false, open = false } = {}) {
    const nProb = (set && set.problems && set.problems.length) || 0;
    const need = r.needed ?? nProb * ((set && set.attempts) || 0);
    const st = strengthText(r.strength, { problems: nProb });
    const hue = strengthHue(r.strength && r.strength.strength);
    const hueAttr = hue == null ? '' : ` class="og-hue" style="--og-h:${hue};--og-ef:${einkStrength(hue).fill};--og-ei:${einkStrength(hue).ink}"`;
    const arm = r.compare ? `<span class="og-arm is-cloud" title="a cloud model, for comparison: not an official run">cloud${r.effort ? ` · ${esc(r.effort)}` : ''}</span>` : r.arm ? `<span class="og-arm${r.arm === 'upgraded' ? ' is-up' : ''}" title="${esc(r.armLabel || '')}">${esc(ARM_WORD[r.arm] || r.arm)}</span>` : '';
    const info = `<button type="button" class="og-i" data-info="${i}" aria-label="${esc(`details of ${r.model}`)}" aria-expanded="false">i</button>`;
    // a reference row (2026-12-03, an experiment's comparison arm, lib/experiments.js `reference`): tagged, its header muted
    const ref = r.reference ? '<span class="og-arm og-reftag" title="a reference arm: shown for comparison; not counted in the experiment\'s progress or time">ref</span>' : '';
    const detail2 = r.free && r.detail ? `<div class="og-detail2">${esc(r.detail)}</div>` : '';
    const body = `${(r.queue || r.noFit) && !r.strength ? '' : `<div class="og-str" title="${esc(st.title)}"><b${hueAttr}>${esc(st.big)}</b><span>${esc(st.range)} ${r.strength && r.strength.strength != null ? `<span class="og-dim">95%${r.strength.widen && r.strength.widen !== 1 ? `, ×${esc(String(r.strength.widen))} widened` : ''}</span>` : ''}</span></div>`}
        ${timesHtml(r, set)}
        <div class="og-counts" title="attempts passed / attempts counted so far · problems with a counted attempt / problems in the ${r.free ? 'grid' : 'set'}${r.compare ? '' : r.queue ? ' · upcoming runs of this row' : r.free ? ' · attempts shown' : ' · attempts counted / attempts the set needs'}">pass ${fmtNum(r.passes)}/${fmtNum(r.counted)} · ran ${fmtNum(r.problemsRun)}${r.queue ? '' : `/${nProb}`}${r.queue ? ` · queued ${fmtNum(queuedCount(r))}` : r.compare ? '' : r.free ? ` · ${fmtNum(r.counted)} attempt${r.counted === 1 ? '' : 's'}` : ` · ${fmtNum(r.counted)}/${fmtNum(need)}`}${!r.queue && queuedCount(r) ? ` · queued ${fmtNum(queuedCount(r))}` : ''}</div>`;
    // COMPACT (2026-12-03, an experiment's grid: data.compact; Kyle 12-03: "The labels with all the detail should be collapsed or hidden by
    // default, the rows are too tall. But they should have strength score ranges indicated."): one line -- the chevron, the name and its
    // tags, the strength with its 95% range ("61 [52–70]", or why there is none), pass k/n -- and the details above under it only when open
    if (compact) {
        const s = r.strength && r.strength.strength != null ? r.strength : null;
        const lo = s ? (s.loW ?? s.lo) : null, hi = s ? (s.hiW ?? s.hi) : null;
        const sc = s ? `<b${hueAttr}>${esc(String(Math.round(s.strength)))}</b> <span>[${esc(lo == null ? '?' : String(Math.round(lo)))}–${esc(hi == null ? '?' : String(Math.round(hi)))}]</span>` : `<span>${esc(r.strengthNote || '—')}</span>`;
        const why = s ? st.title : r.strengthNote === 'n too small' ? 'Too few problems with attempts for a strength and its range.' : 'No strength for this row.';
        // two lines (Kyle 12-03: "The row title should be one line, those details should be the second line"): the name alone, full width
        // -- never cut: a title longer than the column wraps inside it (12-04, Kyle: "row titles cut.": the ellipsis hid the part that told
        // rows apart, "(reasoning effort 0.4)" vs "0.99") --; under it, small and muted, ref / arm / (i), strength [range], pass k/n
        const line = `<div class="og-cline" data-line="${i}"><div class="og-cl1"><button type="button" class="og-chev" data-expand="${i}" aria-expanded="${open}" aria-label="${open ? 'hide' : 'show'} this row's details">${open ? '▾' : '▸'}</button><span class="og-model" title="${esc(r.model)}">${esc(r.model)}</span></div>`
            + `<div class="og-cl2"><span class="og-tags">${ref}${arm}${info}</span><span class="og-sc" title="${esc(why)}">${sc}</span><span class="og-pk" title="attempts passed / attempts shown">pass ${fmtNum(r.passes)}/${fmtNum(r.counted)}</span></div></div>`;
        if (r.error) return `${line}<div class="og-err">${esc(r.error)}</div>`;
        return open ? `${line}${detail2}${body}` : line;
    }
    const name = `<div class="og-model">${esc(r.model)} <span class="og-tags">${ref}${arm}${info}</span></div>${detail2}`;
    if (r.error) return `${name}<div class="og-err">${esc(r.error)}</div>`;
    return `${name}
        ${body}`;
}

const queuedCount = (r) => Object.values((r && r.pending) || {}).reduce((n, l) => n + l.length, 0);
const QUEUE_SHOWN = 3;   // rectangles a box shows
/** A box's upcoming runs, in the order they start (lib/queuegrid.js): "gpu 3" in a gray rectangle, and how many more. */
export function queueHtml(list) {
    if (!list || !list.length) return '';
    const chip = (x) => `<span class="og-q" title="${esc(`place ${x.n} in the queue of ${x.lane}${x.n === 1 ? ' (next to start)' : ''}: ${x.label}`)}">${esc(`${x.short} ${x.n}`)}</span>`;
    return list.slice(0, QUEUE_SHOWN).map(chip).join('') + (list.length > QUEUE_SHOWN ? `<span class="og-q og-qmore" title="${esc(`${list.length - QUEUE_SHOWN} more upcoming runs: ${list.slice(QUEUE_SHOWN).map((x) => `${x.short} ${x.n}`).join(', ')}`)}">+${list.length - QUEUE_SHOWN}</span>` : '');
}
/** One attempt's line in a box. */
export function attemptHtml(a) {
    const k = attemptKind(a);
    const legs = a.legs > 1 ? ` title="${esc(`continued: ${a.legs} legs; tokens summed over all of them, the time is the whole chain's`)}"` : '';
    return `<div class="og-a k-${k}"${legs}><span class="r">${esc(resultText(a))}</span> <span class="m">${esc(fmtWall(a.wall_s))}</span><br><span class="m">${esc(fmtTok(a.tokens_in))}/${esc(fmtTok(a.tokens_out))}</span></div>`;
}

/** The whole table's HTML (no event wiring): rows in the grid's order, columns in the set's. */
/** A column header's hover: the problem, its prompt, when it was first completed; a composite says what its ◆ and box mean. */
export function headTitle(p, set = null) {
    const n = (set && set.problems && set.problems.length) || 0;
    const tot = set && set.points != null ? Number(set.points) : null;
    const worth = p.held ? ' · worth 0 points: held (the fit scores a level problem only once enough configs have run it)'
        : p.points != null ? ` · worth ${Number(p.points).toFixed(2)} of the strength's 100 points`
            + (tot ? ` (${((100 * Number(p.points)) / tot).toFixed(1)}% of the ${tot.toFixed(2)} ${set.id === 'rows' ? `the ${n} problem${n === 1 ? '' : 's'} shown carry` : `the set's ${n} problems carry`})` : '') : '';
    const info = p.infoPerMin != null ? ` · information per minute ${Number(p.infoPerMin).toPrecision(3)}${p.infoRank != null ? ` (rank ${p.infoRank} of ${n}: the ranking the queues follow)` : ''}` : '';
    return `${p.id} (the ${p.level} prompt)`
        + (p.firstDone ? ` · first completed ${fmtWhen(p.firstDone)}` : ' · not completed on any row yet')
        + (p.composite ? ` · ◆ composite: ${p.composite} bugs in one session; the cell shows bugs fixed/${p.composite}` : '')
        + worth + info;
}
// EXPECTATIONS (2026-12-04; Kyle: "the grid column labels should include the difficulty score of the given problem. the grid intersections
// should include the expected odds of passing and the expected time to complete."): an experiment grid's problems carry their /100
// difficulty and its band colour, its rows `expect` per problem { p, min, basis } (lib/experiments.js expectations: the Models page's fit
// and the queue's own time estimate). A box shows its result first and the expectation under it, muted; an empty box the expectation alone.
const BASIS_WORDS = { measured: 'this config\'s mean on the task', scaled: 'the task\'s mean over local runs, times this config\'s speed', config: 'this config\'s mean over its tasks', guess: 'a hand estimate' };
export function fmtExpMin(min) {
    const m = Number(min);
    if (!Number.isFinite(m) || m < 0) return null;
    if (m < 59.5) return `${Math.max(1, Math.round(m))}m`;
    const h = Math.floor(Math.round(m) / 60), mm = Math.round(m) % 60;
    return `${h}h${String(mm).padStart(2, '0')}`;
}
export function expHtml(r, p) {
    const x = r && r.expect && r.expect[p.id];
    if (!x) return '';
    const odds = x.p != null && Number.isFinite(Number(x.p)) ? `~${Math.round(Number(x.p) * 100)}%` : null, t = fmtExpMin(x.min);
    if (!odds && !t) return '';
    const from = r.expectFrom || {};
    const title = [odds ? `expected odds of passing ${odds.slice(1)}: ${from.odds ? `the ability of the Models-page row "${from.odds.label}"${from.odds.strength != null ? ` (strength ${from.odds.strength})` : ''}` : 'its Models-page row'} against this problem's difficulty${p.difficulty != null ? ` ${Math.round(p.difficulty)}` : ''} (the Live tasks table's odds)` : 'no odds: no Models-page row has a scored run of this config yet',
        t ? `expected time ~${t}: the queue's estimate, ${BASIS_WORDS[x.basis] || x.basis || 'history'}${from.time ? '' : ' (this config has no runs of its own: the local mean)'}` : 'no time estimate'].join('\n');
    return `<div class="og-exp" title="${esc(title)}">${esc([odds, t ? `~${t}` : null].filter(Boolean).join(' · '))}</div>`;
}

/** The whole table's HTML (no event wiring): rows in the grid's order, columns in the set's (completion order). running: per row
 *  { <problem id>: { since } } (the rows' own `running` when not given); now: the clock for "running · N min". */
export function gridHtml(data, { running = null, now = Date.now(), open = null } = {}) {
    // open (a compact grid): true -- every row's details; a Set of row entries -- those rows'
    const compact = !!data.compact;
    const isOpen = (r) => open === true || (open instanceof Set && open.has(r.entry));
    const set = data.set || { problems: [] };
    const head = set.problems.map((p) => {
        const pts = fmtPts(p), ipm = p.infoPerMin != null && Number.isFinite(Number(p.infoPerMin)) ? `${Number(p.infoPerMin).toFixed(3)}/min` : null;
        const diff = p.difficulty != null && Number.isFinite(Number(p.difficulty))
            ? `<span class="og-diff"${p.bandText ? ` style="color:${esc(p.bandText)}"` : ''} title="${esc(`difficulty ${Number(p.difficulty).toFixed(1)} / 100${p.band ? ` (${p.band})` : ''}: the strength at which a config has a 50/50 chance on it (the Models page's fit, as the Live tasks table shows it)`)}">d ${Math.round(Number(p.difficulty))}</span>` : '';
        const under = pts || ipm || diff ? `<span class="og-pts">${diff}${pts ? `<span>${esc(pts)}</span>` : ''}${ipm ? `<span class="og-ipm">${esc(ipm)}</span>` : ''}</span>` : '';
        return `<th class="og-ph${p.level !== 'L2' ? ' og-l3' : ''}" title="${esc(headTitle(p, set))}"><div>${p.composite ? `<span class="og-comp" title="${esc(`composite: ${p.composite} bugs in one session; the cell shows bugs fixed/${p.composite}`)}">◆ </span>` : ''}${esc(p.level !== 'L2' ? p.task : p.id)}${p.level !== 'L2' ? ` <span class="og-dim">${esc(p.level)}</span>` : ''}</div>${under}${colTimesHtml(data.rows, p.id)}</th>`;
    }).join('');
    // GROUPS (2026-12-03, an experiment's arms by model, lib/experiments.js `group`): a header row where a group starts, and the stronger
    // border at a group's end instead of at each model's; a grid without groups (the official grid's own page) is drawn as before
    const grouped = (data.rows || []).some((r) => r && r.group);
    const rows = (data.rows || []).map((r, i) => {
        const next = data.rows[i + 1], prev = data.rows[i - 1];
        const pairEnd = !next || (grouped ? next.group !== r.group : next.model !== r.model);
        const grp = grouped && r.group && (!prev || prev.group !== r.group) ? `<tr class="og-sep og-grp"><th colspan="${set.problems.length + 1}"><span>${esc(r.group)}</span></th></tr>` : '';
        const run = (running && running[i]) || r.running || {};
        const cells = set.problems.map((p) => {
            const list = (r.cells && r.cells[p.id]) || [];
            const now_ = run[p.id] ? runNowHtml(run[p.id], now) : '';
            const next = r.pending ? queueHtml(r.pending[p.id]) : '';
            const exp = expHtml(r, p);
            if (!list.length && !now_ && !next) return `<td class="og-c is-empty" title="${esc(`${r.model} (${r.arm || ''}) · ${p.id}: no counted attempt yet`)}">${exp}</td>`;
            return `<td class="og-c" data-row="${i}" data-pid="${esc(p.id)}" title="${esc(`${r.model} (${r.arm || ''}) · ${p.id}${now_ ? ': running now' : ''}${next ? ': queued' : ''}: click for the run details`)}">${list.map(attemptHtml).join('')}${now_}${next}${exp}</td>`;
        }).join('');
        const sep = r.compare && !(data.rows[i - 1] && data.rows[i - 1].compare) ? `<tr class="og-sep"><th colspan="${set.problems.length + 1}"><span>${esc(data.compareNote || 'Non-local, for comparison')}</span></th></tr>` : '';
        return `${sep}${grp}<tr class="${r.compare ? 'og-cmp' : r.arm === 'upgraded' ? 'og-up' : ''}${pairEnd ? ' og-pair' : ''}${r.reference ? ' og-ref' : ''}"><th>${rowHeaderHtml(r, set, i, { compact, open: compact && isOpen(r) })}</th>${cells}</tr>`;
    }).join('');
    return `<div class="og-wrap"><table class="og-t${compact ? ' og-compact' : ''}"><thead><tr><th class="og-corner">${data.kind === 'queue' ? 'row · time per problem · counts' : 'row · strength /100 (95%) · time per problem · counts'}</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The detail panel's HTML for one box: every counted attempt of row `r` on problem `p`. opts: { publicSite, modelHref, runHref }. */
export function panelHtml(r, p, list, set, { publicSite = false, modelHref = null, runHref = null, running = null, now = Date.now(), liveHref = null, pending = null } = {}) {
    const runs = list.map((a) => {
        const k = attemptKind(a);
        const res = a.bugs && a.bugs.of ? `${a.bugs.fixed ?? '?'} of ${a.bugs.of} bugs fixed` : a.assertions && a.assertions.total ? `${a.assertions.passed} of ${a.assertions.total} hidden-test assertions passed` : '—';
        const items = [
            ['status', `${a.status}${a.at_cap ? ' (past the 2 h cap under a longer one: a fail at the cap)' : ''}`],
            [a.bugs && a.bugs.of ? 'bugs' : 'assertions', res],
            ['wall time', `${fmtWall(a.wall_s)}${a.wall_s != null ? ` (${fmtNum(Math.round(a.wall_s))} s)` : ''}`],
            ['tokens in / out', `${fmtNum(a.tokens_in)} / ${fmtNum(a.tokens_out)}${a.legs > 1 ? ` (summed over its ${a.legs} legs)` : ''}`],
            ...(a.tool_calls != null ? [['tool calls', `${fmtNum(a.tool_calls)}${a.legs > 1 ? ` (summed over its ${a.legs} legs)` : ''}`]] : []),
            ...(a.legs > 1 ? [['legs', `${a.legs}: stopped and continued ${a.legs - 1}× in the same session; the wall time runs over the whole chain`]] : []),
            ['started', fmtWhen(a.started_at)],
            ['counted as', r.compare ? 'a cloud model\'s run, for comparison (not official)' : r.free && !r.official ? 'one of this row\'s earliest runs on the problem (not an official count)' : a.fresh ? 'fresh (an official run of this entry)' : 'leveraged (an earlier run of the same config)'],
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
    const legsNote = running && running.legs > 1 ? ` (summed over its ${running.legs} legs)` : '';
    const liveItems = running ? [
        ...(running.tokens_in != null || running.tokens_out != null ? [['tokens in / out', `${fmtNum(running.tokens_in)} / ${fmtNum(running.tokens_out)} so far${legsNote}`]] : []),
        ...(running.tool_calls != null ? [['tool calls', `${fmtNum(running.tool_calls)} so far${legsNote}`]] : []),
    ] : [];
    const nowRun = running ? `<div class="og-run"><div class="og-runnow" style="display:inline-block">${esc(runningText(running, now))}</div>
            <dl><dt>attempt</dt><dd>${list.length + 1} of ${set.attempts || 3}, running now</dd>${running.since ? `<dt>started</dt><dd>${esc(fmtWhen(running.since))}</dd>` : ''}${liveItems.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}${running.lane && !publicSite ? `<dt>lane</dt><dd>${esc(running.lane)}</dd>` : ''}</dl>
            ${liveHref ? `<div style="margin-top:.4rem;font-size:11.5px"><a href="${esc(liveHref)}">follow it in Live →</a></div>` : ''}</div>` : '';
    const queued = pending && pending.length && !publicSite ? `<div class="og-run"><div class="og-q" style="display:inline-block">in the queue</div><dl>${pending.map((x) => `<dt>${esc(x.short)} ${esc(x.n)}</dt><dd>${esc(`${x.lane}: place ${x.n}${x.n === 1 ? ' (next to start)' : ''} · ${x.label}`)}</dd>`).join('')}</dl></div>` : '';
    const prob = `${p.id} · the ${p.level} prompt${p.composite ? ` · ◆ composite: ${p.composite} bugs in one session, counted by bugs fixed/${p.composite}` : ''}`;
    return `<button type="button" class="og-x" aria-label="close">×</button><h3>${esc(r.model)}${armChip(r)}</h3>
        <div class="og-sub">${esc(prob)}</div>
        <div class="og-sub">${esc([r.armLabel, r.detail].filter(Boolean).join(' · '))}</div>
        ${runs}${nowRun}${queued}
        <div class="og-foot">${list.length} of ${set.attempts || 3} attempts counted on this problem so far. Test names and task text are not shown.</div>`;
}

/** The separator's words over the comparison rows: how many, what they needed, how many are not shown. */
export function compareNote(cmp, set) {
    const n = (cmp && cmp.rows && cmp.rows.length) || 0, total = ((set && set.problems) || []).length;
    const need = cmp && cmp.min ? `at least ${cmp.min} of the set's ${total} problems` : `runs on the set's ${total} problems`;
    const more = cmp && cmp.hidden ? `; ${cmp.hidden} more with fewer ${cmp.hidden === 1 ? 'is' : 'are'} not shown` : '';
    return n ? `Non-local, for comparison: ${n} cloud row${n === 1 ? '' : 's'} (a model at one effort) with ${need}${more}. Not official runs.` : `Non-local: no cloud model has ${need}${more}.`;
}
/** The grid with the comparison rows under its own (a copy; the same object when there are none). */
export function withCompare(data, cmp) {
    if (!data || !cmp || !Array.isArray(cmp.rows) || !cmp.rows.length) return data;
    return { ...data, rows: [...data.rows, ...cmp.rows.map((r) => ({ ...r, compare: true }))], compareNote: compareNote(cmp, data.set) };
}

/**
 * Draw the grid into `el` and keep it current. opts:
 *   load()              -> Promise of the grid (GET /api/official-grid)
 *   intervalMs          poll period (0: never; default 60 s); polls only while the page is visible
 *   publicSite          the public page (no battery, no driver choice)
 *   modelHref(key)      a model's Results page, or null;   runHref(attempt)  a run's page (the lab: Live), or null
 *   liveRunning()       -> Promise of the live API's running batteries [{ dir, task }] (the public page; polled each minute)
 *   liveHref(row, pid)  where to follow a running box (the lab: Live on its battery), or null
 *   compare()           -> Promise of the comparison rows ({ rows, min, hidden }), asked while the toggle is on; null: no toggle
 *   officialSwitch      (a grid of any rows) the switch "Official set only" while the grid names an official set: load({ officialOnly }) is
 *                       asked again when it is turned (off on every load); false: no switch, load() without arguments' meaning
 * -> { refresh(), stop() }
 */
export function mountGrid(el, { load, intervalMs = 60000, publicSite = false, modelHref = null, runHref = null, liveRunning = null, liveHref = null, compare = null, officialSwitch = false } = {}) {
    const doc = el.ownerDocument;
    ensureStyle(doc);
    el.classList.add('og');
    let data = null, timer = null, stopped = false, panel = null, open = null, live = null;
    // the (i) popover: { i (the row), pinned (by a click: stays until closed; a hover's goes with the pointer) }
    let pop = null, popAt = null, popTimer = null;
    let officialOnly = false;   // a grid of any rows: the official set's columns only, off on every load
    let cmpOn = false, cmp = null, cmpError = null;   // the comparison rows: off on every load, read only while on
    const view = () => (cmpOn ? withCompare(data, cmp) : data);   // what is drawn: the grid's own rows first, so their places never move
    let helpOpen = false;   // the 'How to read this grid' fold, kept across repaints
    // a compact grid's details (2026-12-03): every row's (the page toggle, remembered in this browser) or the rows opened one by one
    const DKEY = 'og_exp_details';
    let detailsAll = false;
    try { detailsAll = globalThis.localStorage.getItem(DKEY) === '1'; } catch { detailsAll = false; }
    const openRows = new Set();
    function toggleRow(i) {
        const r = data && view().rows[i];
        if (!r) return;
        if (detailsAll) { detailsAll = false; for (const x of view().rows) if (x !== r) openRows.add(x.entry); saveDetails(); }   // all open: close only this one
        else if (openRows.has(r.entry)) openRows.delete(r.entry); else openRows.add(r.entry);
        paint();
    }
    const saveDetails = () => { try { globalThis.localStorage.setItem(DKEY, detailsAll ? '1' : '0'); } catch { /* private mode */ } };
    const runningRows = () => (data ? (live ? liveRunningOf(data.rows, live, data.set.problems).map((x, i) => ({ ...((data.rows[i] && data.rows[i].running) || {}), ...x })) : data.rows.map((r) => r.running || {})) : []);
    const closePanel = () => { if (panel) { panel.remove(); panel = null; open = null; } };
    function showPanel(ri, pid) {
        const r = data && view().rows[ri];
        const p = data && data.set.problems.find((x) => x.id === pid);
        const list = (r && r.cells && r.cells[pid]) || [];
        const run = (runningRows()[ri] || {})[pid] || null;
        const pending = (r && r.pending && r.pending[pid]) || null;
        if (!r || !p || (!list.length && !run && !(pending && pending.length))) return closePanel();
        if (!panel) {
            panel = doc.createElement('div');
            panel.className = 'og og-panel';
            panel.setAttribute('role', 'dialog');
            doc.body.appendChild(panel);
            panel.addEventListener('click', (e) => { if (e.target.closest('.og-x')) closePanel(); });
        }
        open = { ri, pid };
        panel.innerHTML = panelHtml(r, p, list, data.set, { publicSite, modelHref, runHref, running: run, liveHref: run && liveHref ? liveHref(r, pid, run) : null, pending });
    }
    const infoBtn = (i) => el.querySelector(`.og-i[data-info="${i}"]`);
    function closeInfo() {
        clearTimeout(popTimer);
        if (!pop) return;
        const b = infoBtn(popAt.i); if (b) b.setAttribute('aria-expanded', 'false');
        pop.remove(); pop = null; popAt = null;
    }
    const closeSoon = () => { clearTimeout(popTimer); popTimer = setTimeout(() => { if (popAt && !popAt.pinned) closeInfo(); }, 200); };
    function showInfo(i, pinned) {
        clearTimeout(popTimer);
        const r = data && view().rows[i], b = infoBtn(i);
        if (!r || !b) return closeInfo();
        if (popAt && popAt.i !== i) closeInfo();
        if (!pop) {
            pop = doc.createElement('div');
            pop.className = 'og og-pop';
            pop.setAttribute('role', 'dialog');
            pop.addEventListener('pointerenter', () => clearTimeout(popTimer));
            pop.addEventListener('pointerleave', closeSoon);
            doc.body.appendChild(pop);
        }
        popAt = { i, pinned };
        pop.setAttribute('aria-label', `details of ${r.model}`);
        pop.innerHTML = infoHtml(r, data.set, { publicSite, rows: data.rows, modelHref });
        b.setAttribute('aria-expanded', 'true');
        placeInfo();
    }
    // beside the icon, or under it where there is no room (a phone); always inside the window
    function placeInfo() {
        const b = popAt && infoBtn(popAt.i), win = doc.defaultView;
        if (!b || !pop || !win) return;
        const a = b.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
        const beside = a.right + 10 + w <= win.innerWidth - 8;
        pop.style.left = `${Math.max(8, beside ? a.right + 10 : Math.min(a.left, win.innerWidth - w - 8))}px`;
        pop.style.top = `${Math.max(8, Math.min(beside ? a.top - 10 : a.bottom + 10, win.innerHeight - h - 8))}px`;
    }
    const onInfo = (e) => (e.target && e.target.closest ? e.target.closest('.og-i') : null);
    el.addEventListener('click', (e) => {
        const b = onInfo(e);
        if (!b) return;
        const i = Number(b.dataset.info);
        if (popAt && popAt.i === i && popAt.pinned) closeInfo(); else showInfo(i, true);
    });
    el.addEventListener('pointerover', (e) => { const b = e.pointerType === 'mouse' && onInfo(e); if (b && !(popAt && popAt.pinned)) showInfo(Number(b.dataset.info), false); });
    el.addEventListener('pointerout', (e) => { if (e.pointerType === 'mouse' && onInfo(e)) closeSoon(); });
    const onDown = (e) => { if (pop && !pop.contains(e.target) && !onInfo(e)) closeInfo(); };
    const onKey = (e) => { if (e.key === 'Escape') { closePanel(); closeInfo(); } };
    // the grid scrolls inside its box and with the page: a pinned one follows its icon, a hovered one closes
    const onScroll = (e) => { if (!popAt || (pop && e.target === pop)) return; if (popAt.pinned) placeInfo(); else closeInfo(); };
    function paint() {
        if (!data) return;
        const stamp = data.generatedAt ? new Date(data.generatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
        const totalAttempts = (data.rows || []).reduce((s, r) => s + (r.counted || 0), 0);
        const totalNeeded = (data.rows || []).reduce((s, r) => s + (r.needed || 0), 0);
        const x = el.querySelector('.og-wrap');
        const keep = x ? { left: x.scrollLeft, top: x.scrollTop } : null;
        const shown = view();
        const free = data.kind === 'rows';   // a grid of any rows (lib/rowsgrid.js)
        const queue = data.kind === 'queue';   // the queue (lib/queuegrid.js)
        const toggle = free ? (officialSwitch && data.officialSet ? `<button type="button" class="og-toggle" role="switch" aria-checked="${officialOnly}" title="only the ${data.officialSet.problems} problems of the official set ${esc(data.officialSet.id)}; off: every problem any of the rows has run"><i></i>Official set only</button>` : '')
            : compare ? `<button type="button" class="og-toggle" role="switch" aria-checked="${cmpOn}" title="cloud models' runs on these problems, under the grid's own rows, for comparison"><i></i>Non-local rows${cmpOn && !cmp && !cmpError ? ' (loading…)' : cmpOn && cmp && !cmp.rows.length ? ' (none)' : ''}</button>` : '';
        const head = free ? `${data.rows.length} row${data.rows.length === 1 ? '' : 's'} · ${data.set.problems.length} problem${data.set.problems.length === 1 ? '' : 's'}${data.scope === 'official' ? ` of the official set ${esc(data.officialSet.id)}` : ''} · up to ${data.set.attempts} earliest runs per problem · ${fmtNum(totalAttempts)} runs shown · updated ${esc(stamp)}`
            : queue ? `${fmtNum(data.rows.reduce((n, r) => n + queuedCount(r), 0))} upcoming runs · ${data.lanes.filter((l) => l.pending || l.running).length} lane${data.lanes.filter((l) => l.pending || l.running).length === 1 ? '' : 's'} · ${fmtNum(data.rows.reduce((n, r) => n + Object.keys(r.running || {}).length, 0))} running now · ${data.rows.length} configs · ${data.set.problems.length} problems · updated ${esc(stamp)}`
            : `set ${esc(data.set.id)}: ${data.set.problems.length} problems × ${data.set.attempts} attempts · ${fmtNum(totalAttempts)}/${fmtNum(totalNeeded)} attempts counted so far · updated ${esc(stamp)}`;
        el.innerHTML = `<div class="og-top"><span class="og-title">${esc(data.title || 'Official runs')}</span>
              <span class="og-note" style="margin:0">${head}</span>${toggle}${data.compact ? `<button type="button" class="og-toggle" role="switch" aria-checked="${detailsAll}" data-details title="each row's setup, strength, times and counts under its name; off: one line per row (a row's ▸ opens just that one)"><i></i>Show details</button>` : ''}</div>${queue ? `<div class="og-note">${data.lanes.map((l) => `${esc(l.short)}: ${[l.paused ? 'paused' : `${fmtNum(l.pending)} queued`, l.off ? `${fmtNum(l.off)} waiting` : '', l.running ? `${fmtNum(l.running)} running` : '', l.held ? `${fmtNum(l.held)} held` : ''].filter(Boolean).join(', ')}`).join(' · ')}${(data.notes || []).map((n) => `<br>${esc(n)}`).join('')}</div>` : ''}${cmpOn && cmpError ? `<div class="og-err">The non-local rows could not be loaded (${esc(cmpError)}).</div>` : ''}
            <details class="og-help"${helpOpen ? ' open' : ''}><summary>How to read this grid</summary>
            ${data.note ? `<p class="og-note">${esc(data.note)}</p>` : ''}
            <div class="og-legend" role="note"><span class="og-key"><i style="background:#10b981"></i>pass</span><span class="og-key"><i style="background:#ef4444"></i>fail</span>
              <span class="og-key"><i style="background:#f59e0b"></i>TIMEOUT</span><span class="og-key"><span class="og-runswatch"></span>running now (tokens in/out so far)</span>${queue || (data.rows || []).some((r) => queuedCount(r)) ? '<span class="og-key"><span class="og-qswatch"></span>upcoming run: its lane and its place in that lane\'s queue (1 = next to start)</span>' : ''}
              <span class="og-key"><b class="og-comp">◆</b> composite: several bugs in one session; its box shows bugs fixed / bugs</span>
              <span class="og-key"><i style="background:#a3a635"></i>composite, some bugs fixed</span>
              <span class="og-key"><i class="og-ramp"></i>strength's colour: orange 30 and under, lime 80 and over, the same scale for every row</span>
              <span class="og-key">solved / tried: median and average wall time per problem, over the problems the row solved and all it tried (fails included); each problem counts once</span>
              <span class="og-key">under each problem: the median, fastest and slowest solve over the rows (hover for which rows, and for all tries)</span>
              <span class="og-key">ⓘ by a row's name: its setup and every detail of its runs</span>
              ${compare ? '<span class="og-key">Non-local rows: cloud models\' runs on these problems, for comparison (not official runs); the times under each problem count them while they are shown, the rows\' own numbers never do</span>' : ''}
              <span class="og-key">each line: result (hidden-test assertions passed/total) · wall time · tokens in/out</span>
              <span class="og-key">${esc(orderNote(data.set))} · <span class="og-l3t">violet</span> = the L3 prompt</span>
              ${worthNote(data.set) ? `<span class="og-key">${esc(worthNote(data.set))}</span>` : ''}</div></details>
            ${gridHtml(shown, { running: runningRows(), open: detailsAll ? true : openRows })}
            <div class="og-foot">${data.foot ? esc(data.foot) : queue ? `Upcoming runs are numbered by their place in their own lane's queue (1 = next to start); held items and paused lanes are not shown as upcoming. An official row's boxes are its entry's counted attempts; any other row's are the earliest runs the queue made for it, per problem.`
                : free ? `Strength /100 is the row's own in the Solve map's fit, with its 95% range as on the map (hover a row for where it comes from): it counts the row's whole record. A box is the row's earliest ${data.set.attempts} scored runs on the problem at whatever prompt setup, harness and cap they ran (a single-bug problem's cap is judged at 2 h); an official entry's row is its counted attempts.`
                : `Strength /100 is an estimate from the Leaderboard's fit, with its 95% range as on the Leaderboard (hover a row for where it comes from). Attempts are the ones the official board counts: the earliest ${data.set.attempts} scored runs of each row's exact config per problem.`}</div>`;
        const tg = el.querySelector('.og-toggle:not([data-details])'); if (tg) tg.addEventListener('click', free ? setOfficial : setCompare);
        const dt = el.querySelector('[data-details]');
        if (dt) dt.addEventListener('click', () => { detailsAll = !detailsAll; openRows.clear(); saveDetails(); paint(); const t = el.querySelector('[data-details]'); if (t) t.focus({ preventScroll: true }); });
        el.querySelectorAll('.og-chev[data-expand]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggleRow(Number(b.dataset.expand)); }));
        el.querySelectorAll('.og-cline[data-line]').forEach((x) => x.addEventListener('click', (e) => { if (e.target.closest('.og-i, a, .og-chev')) return; toggleRow(Number(x.dataset.line)); }));
        const hp = el.querySelector('.og-help'); if (hp) hp.addEventListener('toggle', () => { helpOpen = hp.open; });
        const w = el.querySelector('.og-wrap');
        if (w && keep) { w.scrollLeft = keep.left; w.scrollTop = keep.top; }
        el.querySelectorAll('td.og-c[data-row]').forEach((td) => td.addEventListener('click', () => showPanel(Number(td.dataset.row), td.dataset.pid)));
        if (open) showPanel(open.ri, open.pid);
        if (popAt) showInfo(popAt.i, popAt.pinned);   // the repaint replaced its icon
    }
    async function readLive() {
        if (!liveRunning) return;
        try { const l = await liveRunning(); live = Array.isArray(l) ? l : []; } catch { live = live || []; }
    }
    async function readCompare() {
        if (!compare || !cmpOn) return;
        try { const c = await compare(); if (!c || !Array.isArray(c.rows)) throw new Error((c && c.error) || 'no rows'); cmp = c; cmpError = null; }
        catch (e) { cmpError = cmp ? null : (e && e.message) || 'failed'; }
    }
    async function setOfficial() {
        officialOnly = !officialOnly;
        closePanel(); closeInfo();   // either may be on a column that goes
        await refresh();
        const t = el.querySelector('.og-toggle'); if (t) t.focus({ preventScroll: true });
    }
    async function setCompare() {
        cmpOn = !cmpOn;
        closePanel(); closeInfo();   // either may be on a row that goes
        paint();
        const t = el.querySelector('.og-toggle'); if (t) t.focus({ preventScroll: true });
        if (cmpOn) { await readCompare(); if (cmpOn) paint(); }
    }
    let asked = 0;   // a grid of any rows: the switch may ask again before the last answer is in; only the newest answer is drawn
    async function refresh() {
        const my = ++asked;
        try { const [d] = await Promise.all([load({ officialOnly }), readLive(), readCompare()]); if (my !== asked) return; data = d; paint(); }
        catch (e) { if (!data) el.innerHTML = `<div class="og-err">The grid could not be loaded (${esc(e && e.message)}). It retries every minute.</div>`; }
    }
    // each minute, only while it can be seen (the page in front, the grid not inside a hidden tab / section): the grid again
    // (intervalMs), the live running batteries, and a repaint for the "running · N min" clocks
    const visible = () => !stopped && !doc.hidden && el.isConnected && el.offsetParent !== null;
    let last = Date.now();
    const tick = async () => {
        if (!visible()) return;
        if (intervalMs > 0 && Date.now() - last >= intervalMs - 1000) { last = Date.now(); return refresh(); }
        await readLive(); paint();
    };
    refresh();
    timer = setInterval(tick, Math.min(60000, intervalMs > 0 ? intervalMs : 60000));
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('scroll', onScroll, true);
    return { refresh, stop() {
        stopped = true; if (timer) clearInterval(timer); closePanel(); closeInfo();
        doc.removeEventListener('keydown', onKey); doc.removeEventListener('pointerdown', onDown); doc.removeEventListener('scroll', onScroll, true);
    } };
}
