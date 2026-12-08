// Chat's transcript as terminal rows (2026-12-07, the web chat's 12-07 pieces brought to the terminal). Every
// conversation Chat shows -- the raw chat (/api/chat), the local opencode runner (/oc) and the dashboard's agent chats
// -- is drawn from here as ANSI strings ALREADY WRAPPED to the width, so the transcript is windowed by the very rows it
// draws (ink clips a fixed-height Box badly: a soft-wrapped line it did not count pushed the box over its height).
//
// What the web chat gained on 12-07, in terminal form (ui/occhat/index.js, ui/shared/chatlive.js):
//   - a time on every message (ChatLive.fmtTime: "4:19 PM" today, "Dec 6 4:19 PM" before), dim, after its text;
//   - the prompt being read: one row, "▕████░░░░░░▏ reading the prompt · 52% · 9,000 new tokens · 950 t/s · ~10s left";
//   - tool calls as chips: a run of calls is one or two rows of "$ [running · 4s] bash: pytest -q", the state in words;
//     a finished run longer than 8 keeps its last 5 and "+N earlier steps";
//   - thinking folded to one line: a finished block keeps its last two sentences, a live one its newest words, and when
//     it streams faster than anyone reads (ChatLive.rateMeter) whole sentences from it, one at a time;
//   - compaction in words ("compacting context · 1m 2s"), the task driver's tasks and the todos in one panel at the top,
//     the agent's question with its options, queued messages, the switcher between conversations.
// Nothing here talks to a server or holds state beyond what is passed in.
import chalk from 'chalk';
import wrapAnsi from 'wrap-ansi';
import stringWidth from 'string-width';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const M = require('../../ui/occhat/model.js');
export const L = require('../../ui/shared/chatlive.js');

// ---------------------------------------------------------------- wrapping
const ANSI_RE = /\x1b\[[0-9;]*m/g;
/**
 * One logical line (ANSI allowed) -> the rows it takes at this width (hard-wrapped, never wider). A line that starts
 * indented keeps its indent on the rows it wraps onto (a hanging indent), so an indented note never runs back to the
 * left edge.
 */
export function wrapRow(s, width) {
  const w = Math.max(4, width | 0);
  const str = String(s);
  const hang = Math.min(8, (/^ */.exec(str.replace(ANSI_RE, '')) || [''])[0].length);
  if (!hang || stringWidth(str) <= w) return wrapAnsi(str, w, { hard: true, trim: false, wordWrap: true }).split('\n');
  const rows = wrapAnsi(str, w - hang, { hard: true, trim: false, wordWrap: true }).split('\n');
  return rows.map((r, i) => (i ? ' '.repeat(hang) + r.replace(/^((?:\x1b\[[0-9;]*m)*) +/, '$1') : r));
}
export function wrapRows(lines, width) { return lines.flatMap((l) => wrapRow(l, width)); }
/** Cut to one row: the end replaced by … when it does not fit. */
export function fitRow(s, width) {
  const w = Math.max(4, width | 0);
  if (stringWidth(s) <= w) return s;
  return wrapAnsi(String(s), w - 1, { hard: true, trim: false, wordWrap: false }).split('\n')[0] + '…';
}
/** The last `n` columns of a plain string (a live line keeps its newest words). */
function tailFit(s, n) {
  const t = String(s);
  if (stringWidth(t) <= n) return t;
  let out = t.slice(-n);
  while (stringWidth(out) > n - 1) out = out.slice(1);
  return `…${out}`;
}

// ---------------------------------------------------------------- times
/** A message's time, compact (the web chat's own format). '' for none. */
export function stamp(at, now = Date.now()) { return at ? L.fmtTime(at, { now }) : ''; }
const withTime = (rows, at, now) => {
  const t = stamp(at, now);
  if (!t || !rows.length) return rows;
  const out = rows.slice();
  out[out.length - 1] = `${out[out.length - 1]}  ${chalk.dim(t)}`;
  return out;
};

// ---------------------------------------------------------------- markdown (deliberately small: bold, code, headings)
const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^#{1,6}\s+(.*)$/;
const INLINE_RE = /\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** { type: fence|code|heading|quote|plain, text, inFence } for one line given the fence state. */
export function mdClassify(line, inFence) {
  if (FENCE_RE.test(line)) return { type: 'fence', text: line, inFence: !inFence };
  if (inFence) return { type: 'code', text: line, inFence: true };
  const hm = HEADING_RE.exec(line);
  if (hm) return { type: 'heading', text: hm[1], inFence: false };
  if (/^\s*>/.test(line)) return { type: 'quote', text: line, inFence: false };
  return { type: 'plain', text: line, inFence: false };
}

/** Inline segments [{ text, bold?, dim?, color? }]; code spans are carved out first and never formatted further. */
export function mdInline(line) {
  const segs = [];
  const parts = String(line).split(/`([^`]+)`/);
  for (let i = 0; i < parts.length; i += 2) {
    const plain = parts[i];
    let last = 0;
    let m;
    INLINE_RE.lastIndex = 0;
    while ((m = INLINE_RE.exec(plain)) !== null) {
      if (m.index > last) segs.push({ text: plain.slice(last, m.index) });
      last = m.index + m[0].length;
      if (m[1] != null || m[2] != null) segs.push({ text: m[1] != null ? m[1] : m[2], bold: true });
      else if (m[3] != null) segs.push({ text: m[3], dim: true });
      else if (m[4] != null) segs.push({ text: m[4], dim: true });
      else if (m[5] != null) {
        segs.push({ text: m[5], color: 'cyan' });
        segs.push({ text: ` (${m[6]})`, dim: true });
      }
    }
    if (last < plain.length) segs.push({ text: plain.slice(last) });
    if (i + 1 < parts.length) segs.push({ text: parts[i + 1], color: 'cyan' });
  }
  return segs;
}

function segAnsi(sg) {
  let f = chalk;
  if (sg.bold) f = f.bold;
  if (sg.dim) f = f.dim;
  if (sg.color) f = f[sg.color];
  return f(sg.text);
}

/** Markdown text -> styled logical lines; `label` (already styled) goes in front of the first. */
export function mdLines(text, label = '') {
  let inFence = false;
  return String(text).split('\n').map((line, i) => {
    const cls = mdClassify(line, inFence);
    inFence = cls.inFence;
    let body;
    if (cls.type === 'code') body = chalk.cyan(line);
    else if (cls.type === 'fence') body = chalk.dim(line);
    else if (cls.type === 'heading') body = chalk.bold.underline(cls.text);
    else if (cls.type === 'quote') body = chalk.dim(mdInline(line).map((sg) => sg.text).join(''));
    else body = mdInline(line).map(segAnsi).join('');
    return i === 0 && label ? label + body : body;
  });
}

// ---------------------------------------------------------------- thinking
// ^o cycles the display: one line (the web's folded block, the default), the last 8 lines, every line, hidden.
export const THINKING_MODES = ['line', 'tail', 'full', 'hidden'];
export function thinkingNote(mode) {
  return mode === 'full' ? 'thinking: full (every line)'
    : mode === 'hidden' ? 'thinking: hidden'
      : mode === 'tail' ? 'thinking: last 8 lines'
        : 'thinking: one line (finished: its last two sentences)';
}
function hardLines(text, width) {
  const out = [];
  for (const line of String(text).split('\n')) {
    let l = line;
    while (l.length > Math.max(1, width)) { out.push(l.slice(0, width)); l = l.slice(width); }
    out.push(l);
  }
  return out;
}
/** A reasoning blob's rows in 'tail' (last 8 + a "…N more lines…" marker) or 'full' mode. */
export function thinkingLines(reasoning, wrapW, mode) {
  const lines = hardLines(reasoning, wrapW);
  const tail = mode === 'full' ? Infinity : 8;
  const dropped = lines.length - tail;
  if (dropped <= 0) return lines;
  return [`…${dropped} more line${dropped === 1 ? '' : 's'}…`, ...lines.slice(lines.length - tail)];
}

/**
 * The live thinking line's state across renders (one per block): its speed (ChatLive.rateMeter) and, while it streams
 * faster than anyone reads, the sentence on show and since when. -> { mode: 'tail'|'flash', text, rate }.
 */
export function liveThinking(store, id, text, now = Date.now(), { period = 2600, rand = Math.random } = {}) {
  let s = store.get(id);
  if (!s) { s = { meter: L.rateMeter(), idx: -1, at: 0 }; store.set(id, s); }
  const fast = s.meter.push(String(text).length, now);
  if (!fast) return { mode: 'tail', text, rate: s.meter.rate() };
  const list = L.sentences(text);
  if (!list.length) return { mode: 'tail', text, rate: s.meter.rate() };
  if (s.idx < 0 || now - s.at >= period || s.idx >= list.length) { s.idx = L.pickSentence(list, s.idx, rand); s.at = now; }
  return { mode: 'flash', text: list[s.idx], rate: s.meter.rate() };
}

/**
 * One thinking block's rows. o: { mode, width, live (a block still streaming), flash ({mode, text, rate} from
 * liveThinking), label (a heading for the tail/full box) }.
 */
export function thinkingRows(text, { mode = 'line', width = 80, live = false, flash = null } = {}) {
  const t = String(text || '');
  if (!t || mode === 'hidden') return [];
  const chars = `${t.length.toLocaleString('en-US')} chars`;
  if (mode === 'line') {
    if (live) {
      const f = flash && flash.mode === 'flash' ? flash : null;
      const head = f ? `thinking · ${chars} · skimming (${Math.round(f.rate).toLocaleString('en-US')} chars/s): ` : `thinking · ${chars} · `;
      const room = Math.max(8, width - stringWidth(head) - 2);
      const body = f ? f.text : t.replace(/\s+/g, ' ').trim();
      return [chalk.dim(`  ${head}${f ? fitRow(body, room) : tailFit(body, room)}`)];
    }
    const last = L.lastSentences(t);
    const rows = wrapRow(chalk.dim(`  thinking · ${chars} · ${last}`), width);
    return rows.length > 2 ? [rows[0], fitRow(`${rows[1]}…`, width)] : rows;
  }
  const inner = Math.max(10, width - 4);
  const lines = thinkingLines(t, inner, mode);
  return [chalk.dim(`  ╭ ${live ? 'thinking…' : mode === 'full' ? 'thinking (full)' : 'thinking'} · ${chars}`), ...lines.map((l) => chalk.dim(`  │ ${l}`))];
}

// ---------------------------------------------------------------- tool calls
const TOOL_ICONS = [[/^(bash|shell|exec|run)/i, '$'], [/^read/i, '<'], [/^(edit|write|patch|multiedit|apply)/i, '✎'], [/^(grep|glob|list|ls|find|search|codesearch)$/i, '⌕'],
  [/^(webfetch|websearch|web_?fetch|web_?search|fetch)$/i, '@'], [/^todo/i, '☑'], [/^question$/i, '?'], [/^task$/i, '⧉']];
/** One terminal column per kind (the web's emoji are two columns wide in many terminals). */
export function toolIcon(name) { for (const [re, ic] of TOOL_ICONS) if (re.test(String(name || ''))) return ic; return '⚙'; }

/** "$ [running · 4s] bash: pytest -q": a call as a chip, its state in words (M.toolState). */
export function toolChip(e, { now = Date.now(), waiting = false, max = 56 } = {}) {
  // the question tool's input is its questions: the first one's words, not its JSON
  const q = e.tool === 'question' && e.input && Array.isArray(e.input.questions) && e.input.questions[0] ? e.input.questions[0].question : null;
  const base = q && e.status !== 'completed' ? `question: ${q}` : M.toolLine({ ...e, status: 'x' }).replace(/ -> x$/, '');
  const state = M.toolState(e, now, waiting);
  const short = base.length > max ? `${base.slice(0, max - 1)}…` : base;
  const text = `${toolIcon(e.tool)} [${state}] ${short}`;
  const color = waiting ? chalk.yellow.bold : e.status === 'error' ? chalk.red : e.status === 'completed' ? chalk.dim : chalk.yellow;
  return { text, ansi: color(text) };
}

const FOLD_AT = 8, KEEP = 5;
/** A run of tool calls as rows of chips (a chip is never split; one wider than the row is cut). */
export function toolRunRows(run, { width = 80, now = Date.now(), waitId = null } = {}) {
  const active = run.some((t) => t.status !== 'completed' && t.status !== 'error');
  const hide = !active && run.length > FOLD_AT ? run.length - KEEP : 0;
  const chips = [];
  if (hide) chips.push({ text: `+${hide} earlier step${hide === 1 ? '' : 's'}`, ansi: chalk.dim(`+${hide} earlier step${hide === 1 ? '' : 's'}`) });
  for (const t of run.slice(hide)) chips.push(toolChip(t, { now, waiting: t.id === waitId, max: Math.max(16, width - 20) }));
  const rows = [];
  let cur = '', curW = 0;
  const indent = '  ';
  for (const c of chips) {
    const w = stringWidth(c.text);
    if (curW && curW + 2 + w > width - indent.length) { rows.push(indent + cur); cur = ''; curW = 0; }
    if (!curW && w > width - indent.length) { rows.push(indent + fitRow(c.ansi, width - indent.length)); continue; }
    cur += (curW ? '  ' : '') + c.ansi;
    curW += (curW ? 2 : 0) + w;
  }
  if (curW) rows.push(indent + cur);
  return rows;
}

// ---------------------------------------------------------------- an agent chat's entries (M.view)
// Bracketed lines from the dashboard itself ([stopped by you], [loop guard: ...], [question: ...], [agent switched to
// ...], [lab event ...]) are never labelled the task driver's (ui/occhat followupText).
const NON_DRIVER_RE = /^\[(?:stopped by you|loop guard:|question:|agent switched to |lab events?)/i;
const AGENT_NAMES = { claude: 'Claude Code', opencode: 'opencode', agy: 'Gemini (agy)' };
const INTERNAL_MODES = new Set(['build', 'plan', 'compaction']);
/** The label in front of an agent's answer: its name ("opencode", "Claude Code"). */
export function agentLabel(e, backend) {
  const a = e && e.agent && !INTERNAL_MODES.has(e.agent) ? e.agent : backend || 'opencode';
  return AGENT_NAMES[a] || a;
}

function userRows(e, width, now, chat) {
  if (e.from === 'followup') {
    const text = String(e.text || '');
    const sys = NON_DRIVER_RE.test(text);
    const det = e.details && e.details.length ? chalk.dim(`  (${e.details.length} event${e.details.length === 1 ? '' : 's'})`) : '';
    const first = sys ? chalk.yellow.dim(text.split('\n')[0]) : chalk.yellow.bold('Driver: ') + text.split('\n')[0];
    const lines = [first + (text.includes('\n') ? '' : det), ...text.split('\n').slice(1).map((l) => (sys ? chalk.yellow.dim(l) : l))];
    if (text.includes('\n') && det) lines[lines.length - 1] += det;
    return wrapRows(withTime(lines, e.at, now), width);
  }
  const lines = String(e.text || '').split('\n');
  lines[0] = chalk.cyan.bold('You: ') + lines[0];
  const media = e.media && e.media.length ? [chalk.dim(`  (${e.media.map((it) => `[${it.kind} ${it.n}] ${it.name} ${fmtBytes(it.size)}`).join(' · ')})`)] : [];
  return wrapRows([...withTime(lines, e.at, now), ...media], width);
}

/**
 * An agent chat's state (the local runner's or a dashboard chat's) -> transcript rows. o: { width, now, thinking (a
 * THINKING_MODES entry), backend (who answers), live (Map for liveThinking), chat (its settings) }.
 */
export function agentRows(state, { width = 80, now = Date.now(), thinking = 'line', backend = 'opencode', live = new Map(), chat = null } = {}) {
  if (!state) return [];
  const entries = M.view(state);
  const busy = !!state.busy;
  const waitId = (state.permissions || []).length
    ? ([...entries].reverse().find((x) => x.kind === 'tool' && x.status !== 'completed' && x.status !== 'error') || {}).id || null : null;
  const rows = [];
  const liveIds = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (e.kind === 'user') { rows.push(...userRows(e, width, now, chat)); continue; }
    if (e.kind === 'tool') {
      const run = [];
      let j = i;
      while (j < entries.length && entries[j].kind === 'tool') run.push(entries[j++]);
      rows.push(...toolRunRows(run, { width, now, waitId }));
      i = j - 1;
      continue;
    }
    if (e.kind === 'reasoning') {
      const isLive = busy && !e.ended && i === entries.length - 1;
      let flash = null;
      if (isLive) { liveIds.add(e.id); flash = liveThinking(live, e.id, e.text, now); }
      rows.push(...thinkingRows(e.text, { mode: thinking, width, live: isLive, flash }));
      continue;
    }
    if (e.kind === 'text') {
      rows.push(...wrapRows(withTime(mdLines(e.text, chalk.magenta.bold(`${agentLabel(e, backend)}: `)), e.at, now), width));
      continue;
    }
    if (e.kind === 'compaction') {
      const running = e.status === 'running';
      const chars = (e.text ? e.text.length : 0) + (e.reasoning ? e.reasoning.length : 0);
      const head = running ? (chars ? `compacting context · ${chars.toLocaleString('en-US')} chars` : `compacting context${e.startedAt ? ` · ${M.elapsed(now - e.startedAt)}` : ''}`)
        : chars ? `compacted context · ${chars.toLocaleString('en-US')} chars` : 'compacted context';
      rows.push(fitRow(chalk.dim(`  ⇣ ${head}`), width));
      continue;
    }
    if (e.kind === 'error') rows.push(...wrapRow(chalk.red(`  ✖ ${e.text}`), width));
  }
  for (const id of [...live.keys()]) if (!liveIds.has(id)) live.delete(id);
  return rows;
}

// ---------------------------------------------------------------- the raw chat's entries
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
export function statsText(st) {
  if (!st) return '';
  const hasIn = st.pin != null && st.pin !== '';
  const hasOut = st.pout != null && st.pout !== '';
  const ctx = hasIn || hasOut ? (Number(st.pin) || 0) + (Number(st.pout) || 0) : null;
  return `  ⏱ ${st.wall.toFixed(1)}s`
    + (hasIn ? ` · ${st.pin} in` : '')
    + (hasOut ? ` · ${st.pout} out` : '')
    + (st.ptps != null ? ` · ${Number(st.ptps).toFixed(1)} t/s prefill` : '')
    + (st.tps != null ? ` · ${Number(st.tps).toFixed(1)} t/s gen` : '')
    + (ctx != null ? ` · ctx ${ctx}` : '')
    + (st.calls > 1 ? ` · ${st.calls} calls` : '');
}

/** The raw chat's transcript (+ the reply streaming now, `liveEntry`) -> rows. */
export function rawRows(transcript, { width = 80, now = Date.now(), thinking = 'line', liveEntry = null, live = new Map() } = {}) {
  const rows = [];
  const all = liveEntry ? [...transcript, { ...liveEntry, kind: 'assistant', streaming: true }] : transcript;
  for (const e of all) {
    if (e.kind === 'tool') { rows.push(...wrapRow(chalk.dim(`  ${e.icon || '@'} ${e.label}`), width)); continue; }
    if (e.kind === 'user') { rows.push(...userRows(e, width, now)); continue; }
    if (e.reasoning) {
      const flash = e.streaming && !e.text ? liveThinking(live, 'raw-live', e.reasoning, now) : null;
      rows.push(...thinkingRows(e.reasoning, { mode: thinking, width, live: !!e.streaming && !e.text, flash }));
    }
    if (e.text) rows.push(...wrapRows(withTime(mdLines(e.text, chalk.magenta.bold('Model: ')), e.streaming ? null : e.at, now), width));
    else if (e.streaming && !e.reasoning) rows.push(chalk.magenta.bold('Model:'));
    if (e.stats) rows.push(...wrapRow(chalk.dim(statsText(e.stats)), width));
  }
  if (!liveEntry) live.delete('raw-live');
  return rows;
}

// ---------------------------------------------------------------- the window
/** The last `height` rows; when some are cut, the first row says how many. */
export function windowRows(rows, height) {
  const h = Math.max(1, height | 0);
  if (rows.length <= h) return rows;
  const keep = rows.slice(rows.length - (h - 1));
  return [chalk.dim(`  … ${rows.length - keep.length} earlier line${rows.length - keep.length === 1 ? '' : 's'}`), ...keep];
}

// ---------------------------------------------------------------- the panels around it
/** The prompt being read, one row: a bar and its words (ChatLive.prefillText). null when nothing is being read. */
export function prefillRow(p, width = 80, now = Date.now()) {
  if (!p || !(Number(p.progress) < 1) || (p.at && now - p.at > 15000)) return null;
  const frac = Number.isFinite(Number(p.progress)) ? Math.max(0, Math.min(1, Number(p.progress))) : null;
  const n = 10;
  const bar = frac == null ? '·'.repeat(n) : '█'.repeat(Math.round(frac * n)) + '░'.repeat(n - Math.round(frac * n));
  return fitRow(`  ${chalk.cyan(`▕${bar}▏`)} ${chalk.dim(L.prefillText({ progress: frac == null ? undefined : frac, nTokens: Number(p.nTokens), tps: Number(p.tps) }, p.eta))}`, width);
}

/** The task driver's tasks and the todos (the web's plan panel): folded one row, open both lists up to maxRows. */
export function planRows({ tasks = [], todos = [] } = {}, { open = false, width = 80, maxRows = 8 } = {}) {
  if (!tasks.length && !todos.length) return [];
  const cur = (todos.find((t) => t.status === 'in_progress') || {}).content || (tasks.find((t) => t.status === 'open') || {}).title || '';
  const bits = ['plan'];
  if (tasks.length) bits.push(`tasks ${tasks.filter((t) => t.status === 'done').length}/${tasks.length}`);
  if (todos.length) bits.push(`todo ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`);
  if (!open && cur) bits.push(`now: ${cur}`);
  const head = fitRow(chalk.bold(`${open ? '▾' : '▸'} ${bits.join(' · ')}`) + chalk.dim(open ? '  (^p folds)' : '  (^p opens)'), width);
  if (!open) return [head];
  const body = [];
  if (tasks.length) {
    body.push(chalk.dim('  task driver'));
    for (const t of tasks) body.push(`   ${t.status === 'done' ? '✓' : t.status === 'open' ? '•' : '–'} ${t.title}`);
  }
  if (todos.length) {
    body.push(chalk.dim('  todo'));
    for (const t of todos) body.push(`   ${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '•' : '·'} ${t.content}`);
  }
  const fitted = body.map((r) => fitRow(r, width));
  const room = Math.max(1, maxRows - 1);
  if (fitted.length <= room) return [head, ...fitted];
  return [head, ...fitted.slice(0, room - 1), chalk.dim(`  … ${fitted.length - (room - 1)} more`)];
}

/**
 * The agent's question(s) (opencode's question tool): the header, each question with its numbered options, and what to
 * type. draft: { index (the question being answered), answers: [[...]] }; expiresAt: when it goes on without an answer.
 */
export function questionRows(q, { width = 80, index = 0, now = Date.now() } = {}) {
  if (!q) return [];
  const qs = Array.isArray(q.questions) && q.questions.length ? q.questions : [{ question: '(no question text)', options: [] }];
  const x = qs[Math.min(index, qs.length - 1)] || {};
  const rows = [];
  rows.push(chalk.yellow.bold('? The agent asks') + chalk.dim(`${qs.length > 1 ? ` · question ${index + 1} of ${qs.length}` : ''}${q.expiresAt ? ` · it goes on without an answer at ${stamp(q.expiresAt, now)}` : ''}`));
  rows.push(`  ${x.header ? chalk.bold(`${x.header}: `) : ''}${String(x.question || '')}`);
  const opts = Array.isArray(x.options) ? x.options : [];
  opts.forEach((o, i) => {
    const label = String(o && o.label != null ? o.label : o);
    rows.push(`    ${chalk.cyan(`${i + 1})`)} ${label}${o && o.description ? chalk.dim(` — ${o.description}`) : ''}`);
  });
  const typed = x.custom !== false;
  const how = opts.length
    ? `${x.multiple ? `numbers for your picks (e.g. 1,3)` : `a number (1-${opts.length})`}${typed ? ', or type your own answer' : ''}, then Enter`
    : 'type your answer, then Enter';
  rows.push(chalk.dim(`  ${how} · /dismiss rejects it`));
  return wrapRows(rows, width);
}

/**
 * What was typed, as the answer to question `x`: a number (or numbers for multiple) pick its options, anything else is
 * a typed answer (when the question takes one). -> { answer: [...] } | { error }.
 */
export function parseAnswer(x, text) {
  const t = String(text || '').trim();
  const opts = Array.isArray(x && x.options) ? x.options.map((o) => String(o && o.label != null ? o.label : o)) : [];
  if (!t) return { error: 'type an answer (or /dismiss)' };
  if (opts.length && /^\d+(\s*[, ]\s*\d+)*$/.test(t)) {
    const nums = t.split(/[,\s]+/).filter(Boolean).map((n) => parseInt(n, 10));
    if (nums.some((n) => n < 1 || n > opts.length)) return { error: `pick 1-${opts.length}` };
    if (!(x && x.multiple) && nums.length > 1) return { error: 'one pick only' };
    return { answer: [...new Set(nums)].map((n) => opts[n - 1]) };
  }
  if (x && x.custom === false) return { error: opts.length ? `pick 1-${opts.length}` : 'this question takes no typed answer' };
  return { answer: [t] };
}

/** A permission the agent asks for, one row. */
export function permissionRow(p, width = 80) {
  return fitRow(chalk.yellow(`  ? allow ${M.permissionLine(p)}?  y once · a always · n deny`), width);
}

/** Queued messages (delivered when the turn ends): numbered, with what to type to change them. */
export function queuedRows(queued, { width = 80, editing = null, busy = false } = {}) {
  const list = (queued || []).map((q) => (typeof q === 'string' ? { id: null, text: q } : q || { id: null, text: '' }));
  if (!list.length) return [];
  const rows = list.map((q, i) => fitRow(chalk.dim(`  queued ${i + 1}${editing != null && editing === q.id ? ' (editing)' : ''} -- delivered when the current turn ends: `) + q.text.replace(/\s+/g, ' '), width));
  rows.push(chalk.dim(fitRow(`  /edit ${list.length > 1 ? 'n' : '1'} changes it · /del ${list.length > 1 ? 'n' : '1'} takes it out${busy ? ' · /now stops the turn so it goes in now' : ''}`, width)));
  return rows;
}

/** The conversations, one row: the one on screen inverse, each with its state in words; Tab moves between them. */
export function switcherRow(tabs, width = 80) {
  if (!tabs || tabs.length < 2) return null;
  const parts = tabs.map((t, i) => {
    const words = t.words ? ` · ${t.words}` : '';
    const text = ` ${i + 1} ${t.title}${words} `;
    return t.on ? chalk.inverse(text) : t.words && t.words !== 'working' ? chalk.yellow(text) : chalk.dim(text);
  });
  return fitRow(`${parts.join('')} ${chalk.dim('Tab ⇄')}`, width);
}

/** A conversation's state in words for the switcher (the web's convWords). */
export function convWords({ state = null, busy = false, unread = 0 } = {}) {
  const st = state || {};
  if ((st.permissions || []).length || (st.questions || []).length) return 'waiting for you';
  if (st.busy || busy) return 'working';
  if (unread) return `${unread} new`;
  return '';
}

/** "The dashboard restarted: ..." while it brings the model back, or why it could not (GET /api/launch/resume). */
export function resumeRow(rs, width = 80) {
  if (!rs || !['pending', 'starting', 'failed'].includes(rs.state)) return null;
  const what = rs.model ? String(rs.model).split('/').pop() : 'the model';
  const text = rs.state === 'failed'
    ? `The model server (${what}) stopped when the dashboard restarted and could not be started again: ${rs.error || 'no reason given'}${rs.canRelaunch ? ' · /relaunch starts it again' : ''}`
    : `The dashboard restarted: starting ${what} again${rs.cards ? ` on ${rs.cards}` : ''}…`;
  return wrapRow(rs.state === 'failed' ? chalk.red(`  ${text}`) : chalk.yellow(`  ${text}`), width);
}
