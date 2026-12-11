// opencode chats in the dashboard's chat (2026-12-01, Kyle: "use opencode as a 'runner' behind the scenes for our chat
// interface ... specify the directory we want it to launch in ... upgrade the gui there to allow specifying the various
// opencode settings"). LAB DASHBOARD ONLY: the public site never serves this folder (test/ocpublic.test.js).
//
// - The composer gets an "agent" chip: opencode mode on/off and its settings (directory, permissions, task driver,
//   its prompt, offline docs, agent mode, compaction reserve, window). The thinking level is the cog menu's own select,
//   sent with each message.
// - In opencode mode a NEW chat's first message goes to POST /api/oc/first; the server decides (lib/ocgate.js). An
//   opencode chat comes back -> it is shown here and kept in the chat history (id, directory, title); anything else ->
//   script.js sends the message as the plain chat it is, and nothing here says a word.
// - An opencode chat on screen: the conversation from the dashboard's state for it (GET /api/oc/chats/:id/events: a
//   snapshot, then opencode's events, reduced by ui/occhat/model.js), tool calls collapsible, thinking collapsible,
//   permission questions with Allow / Always / Deny, the files changed (with their patches), the driver's task list and
//   opencode's todo list, the context in use, Stop. Several chats run at once; switching or reloading reconnects.
// Agent text is never put into the page as HTML: it is escaped, then a few markdown forms are drawn (fences, inline code,
// bold) -- an agent reads untrusted files, and this page can drive a shell.
import './model.js';
import '../shared/chatlive.js';
import '../shared/pagediet.js';

const M = globalThis.OcChatModel;
const L = globalThis.ChatLive;
const D = globalThis.PageDiet;
// A chat's sidebar name should be a name, not a stamp (2026-12-10, Kyle). The server names a chat from its first human
// message (lib/ocsessions.js chatName -- the same rule, kept in step by test/chatnames.test.js); this catches the chats
// that predate it: a timestamped scratch folder, a session id, or an empty title.
const TIMED_NAME_RE = /^[\d\W]*\d[\d\s:.TZ+\-/]*$|^(?:session|chat|tmp|scratch|new|[0-9a-f]{8,})\b/i;
function timedName(s) {
    const t = String(s == null ? '' : s).trim();
    if (!t) return true;
    if (TIMED_NAME_RE.test(t)) return true;
    return (t.match(/\d/g) || []).length >= 6 && !/[A-Za-z]{4}/.test(t);
}
// The sidebar label for one chat: a name, never a stamp. Pinned chats keep the name their plugin gives them.
export function chatLabel(chat = {}) {
    const word = (s) => { const v = String(s == null ? '' : s).trim(); return v && !timedName(v) ? v : ''; };
    if (chat.pinned) return chat.title || 'Lab manager';
    const dir = word(chat.dir ? String(chat.dir).split(/[\\/]/).filter(Boolean).pop() : '');   // a dated folder never shows
    const name = word(chat.title) || dir || 'agent chat';
    return dir && dir !== name ? `${name} · ${dir}` : name;
}
// A long transcript (the Lab manager's thread: ~1,500 entries) draws its newest TRANSCRIPT_WINDOW entries; "show earlier"
// adds TRANSCRIPT_MORE at a time (2026-12-07, the tablet's memory: most of the page's DOM was the transcript).
export const TRANSCRIPT_WINDOW = 150, TRANSCRIPT_MORE = 200;
const LS_MODE = 'occhat.mode';
const LS_SETTINGS = 'occhat.settings';
const LS_DIRS = 'occhat.dirs';
const SS_ACTIVE = 'occhat.active';

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };
const ssGetActive = () => { try { const v = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SS_ACTIVE) : null; return v && /^[0-9a-f]{32}$/.test(v) ? v : null; } catch { return null; } };
const ssSetActive = (id) => { try { if (typeof sessionStorage === 'undefined') return; if (id && /^[0-9a-f]{32}$/.test(id)) sessionStorage.setItem(SS_ACTIVE, id); else sessionStorage.removeItem(SS_ACTIVE); } catch { /* private window */ } };

export function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Escaped first, then fences / inline code / bold / pipe tables: the result can hold no tag the text did not get from here.
const inlineMd = (s) => escapeHtml(s)
    .replace(/`([^`\n]+)`/g, '<code class="oc-code">$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
// GFM pipe tables (2026-12-04, Kyle: "markdown tables aren't rendering correctly here"): a header row, a |---|:--:| rule
// with as many cells, then body rows until a line without a pipe. Cells split on | (not \|); each is escaped like any text.
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
function tableCells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}
function tableHtml(head, rule, rows) {
    const aligns = tableCells(rule).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'oc-ac' : c.endsWith(':') ? 'oc-ar' : null));
    const cell = (tag, c, i) => `<${tag}${aligns[i] ? ` class="${aligns[i]}"` : ''}>${inlineMd(c)}</${tag}>`;
    const n = head.length;
    const fit = (r) => (r.length >= n ? r.slice(0, n) : [...r, ...Array(n - r.length).fill('')]);
    return `<div class="oc-table-wrap"><table class="oc-table"><thead><tr>${head.map((c, i) => cell('th', c, i)).join('')}</tr></thead>`
        + `<tbody>${rows.map((r) => `<tr>${fit(r).map((c, i) => cell('td', c, i)).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function proseMd(p) {
    const lines = p.split('\n');
    const out = [];
    let buf = [];
    const flush = () => { if (buf.length) out.push(inlineMd(buf.join('\n')).replace(/\n/g, '<br>')); buf = []; };
    for (let i = 0; i < lines.length; i++) {
        const head = lines[i];
        const rule = lines[i + 1];
        if (head.includes('|') && rule !== undefined && TABLE_RULE.test(rule) && tableCells(head).length === tableCells(rule).length) {
            const rows = [];
            let j = i + 2;
            while (j < lines.length && lines[j].includes('|') && lines[j].trim()) rows.push(tableCells(lines[j++]));
            if (buf.length && buf[buf.length - 1] === '') buf.pop();   // the blank line before a table is the table's margin
            flush();
            out.push(tableHtml(tableCells(head), rule, rows));
            i = j - 1;
            if (lines[i + 1] === '') i++;   // and so is the blank line after it
            continue;
        }
        buf.push(head);
    }
    flush();
    return out.join('');
}
export function miniMarkdown(text) {
    const parts = String(text).split(/```/);
    return parts.map((p, i) => {
        if (i % 2) { const body = p.replace(/^[\w+-]*\n/, ''); return `<pre class="oc-pre"><code>${escapeHtml(body)}</code></pre>`; }
        return proseMd(p);
    }).join('');
}

// Shell code-block detection for the chat's inline Run button (2026-12-10, Kyle).
const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console']);
export function isRunnableShell(lang, code) {
    const text = String(code || '').trim();
    if (!text) return false;
    const l = String(lang || '').toLowerCase();
    if (SHELL_LANGS.has(l)) return true;
    if (l) return false;
    // Unlabeled fenced block: allow shell-looking commands, skip URLs, JSON, markup, diffs, headings, tables
    if (/^(?:https?:\/\/|[\[{<]|---|^\+\+\+|@@ |diff --git|#{1,6}\s|\|)/m.test(text)) return false;
    const first = text.split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('#')) || '';
    if (!first) return false;
    return /^(?:\$\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=|[./~]?[a-zA-Z0-9_./-]+\b)/.test(first);
}
export function normalizeShellCommand(lang, code) {
    const text = String(code || '').trim();
    const l = String(lang || '').toLowerCase();
    if (!text) return '';
    if (l === 'console' || !l) {
        const lines = text.split('\n');
        const nonEmpty = lines.filter((x) => x.trim());
        if (nonEmpty.length && nonEmpty.every((x) => /^\s*\$\s+/.test(x))) {
            return lines.map((x) => x.replace(/^\s*\$\s+/, '')).join('\n').trim();
        }
    }
    return text;
}

// Full safe markdown (marked + allowlist + DOMPurify via ui/shared/safemd.js) when loaded in the browser; falls back to
// miniMarkdown in bare environments/tests. Tables are wrapped so wide tables scroll inside the answer instead of widening the page.
export function renderMarkdown(text) {
    const sm = globalThis.SafeMarkdown;
    const mk = globalThis.marked;
    if (sm && typeof sm.render === 'function' && mk && typeof mk.parse === 'function') {
        const html = sm.render(text);
        return html.replace(/<table\b/g, '<div class="oc-table-wrap"><table class="oc-table"').replace(/<\/table>/g, '</table></div>');
    }
    return miniMarkdown(text);
}

// Live single-line tail for a collapsed thinking or compaction row: collapses whitespace to spaces so it never wraps.
export function liveTail(text, maxChars = 240) {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    return flat.length > maxChars ? flat.slice(-maxChars) : flat;
}

// THINKING PER AGENT (2026-12-04, Kyle: "it shows 'thinking on xhigh', but this need to vary per model"): the composer's
// select lists what the chat's agent takes. Claude Code: its --effort levels (lib/ccserve.js EFFORTS); opencode: the
// levels the dashboard's opencode config defines (GET /api/oc/chats/:id/config thinkLevels, lib/occonfig.js); another
// agent: its own default only. null = a plain chat (the page's own list stays). The choice is kept per agent.
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const AGY_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const OC_LEVELS = ['xhigh', 'high', 'medium', 'low', 'off'];
export const DEFAULT_CLAUDE_MODELS = [
    { id: 'opus', label: 'Claude Opus', efforts: CLAUDE_EFFORTS },
    { id: 'sonnet', label: 'Claude Sonnet', efforts: CLAUDE_EFFORTS },
    { id: 'haiku', label: 'Claude Haiku', efforts: CLAUDE_EFFORTS },
];
export const DEFAULT_AGY_MODELS = [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: [] },
];
export function modelsForBackend(backend, backends = []) {
    if (backend !== 'claude' && backend !== 'agy') return [];
    const hit = (Array.isArray(backends) ? backends : []).find((b) => b && b.id === backend);
    if (hit && Array.isArray(hit.models) && hit.models.length) return hit.models;
    return backend === 'claude' ? DEFAULT_CLAUDE_MODELS : DEFAULT_AGY_MODELS;
}
export function thinkingChoices(backend, levels = null, modelSpec = null) {
    if (!backend) return null;
    if (backend === 'claude') {
        const effs = modelSpec && Array.isArray(modelSpec.efforts) ? modelSpec.efforts : CLAUDE_EFFORTS;
        return { label: 'Effort', def: effs.includes('xhigh') ? 'xhigh' : (effs.includes('high') ? 'high' : ''), title: 'Claude Code --effort, sent with each message (Claude default = no --effort flag)',
            options: [{ value: '', label: 'Claude default' }, ...effs.map((l) => ({ value: l, label: l }))] };
    }
    if (backend === 'agy') {
        const hasModelEffs = modelSpec && Array.isArray(modelSpec.efforts);
        const effs = hasModelEffs ? modelSpec.efforts : AGY_EFFORTS;
        if (hasModelEffs && !effs.length) {
            return { label: 'Thinking', def: '', title: `${modelSpec.label || modelSpec.id}: uses its own default (no separate thinking level)`,
                options: [{ value: '', label: 'model default' }] };
        }
        return { label: 'Thinking', def: effs.includes('high') ? 'high' : '', title: 'Gemini (agy) thinking / reasoning effort, sent with each message',
            options: [{ value: '', label: 'Gemini default' }, ...effs.map((l) => ({ value: l, label: l }))] };
    }
    if (backend === 'opencode') {
        const lv = (Array.isArray(levels) && levels.length ? levels : OC_LEVELS).filter((l) => l && l !== 'default');
        return { label: 'Thinking', def: lv.includes('xhigh') ? 'xhigh' : '', title: 'Sent with each message as chat_template_kwargs (enable_thinking + reasoning_effort) for the served model\'s template',
            options: [{ value: '', label: 'template default' }, ...lv.map((l) => ({ value: l, label: l === 'off' ? 'off' : `on · ${l}` }))] };
    }
    return { label: 'Thinking', def: '', title: `${backend}: its own default (no per-message level)`, options: [{ value: '', label: `${backend} default` }] };
}
// The agent the composer's next message goes to, for the thinking select: the open chat's, else agent mode's on a new
// chat (composerAgent's choice, with or without a model server), else null (a plain chat).
export function agentBackend({ mode = false, settings = {}, setup = {}, active = null, newChat = true } = {}) {
    if (active && active.chat) return active.chat.backend || 'opencode';
    if (!setup || setup.enabled === false || !mode || !newChat) return null;
    const st = settings || {};
    const pins = (setup && setup.pinned) || [];
    const pinKey = st.pinned || (st.labManager ? 'lab' : null);
    const pin = pinKey ? pins.find((p) => p.key === pinKey) : null;
    return st.backend && st.backend !== 'auto' ? st.backend : pin ? (pin.backend || 'claude') : 'opencode';
}

// THE CONTEXT METER (2026-12-08, Kyle: "why is it compacting context while I see 50k out of 131k?"): opencode compacts when
// ONE step's tokens (its prompt + cached + completion) reach the compaction point, window - compaction.reserved (131,072 -
// 22,528 = 108,544; lib/occonfig.js compactsAt), not the window. So the meter shows that step's count against that point, the
// window only as a second figure. The step is the last real one: a compaction's own summary call is not the context.
export const RESERVED_DEFAULT = 22528;
export function compactionPoint(chat, window) {
    const w = Number(window);
    if (!(w > 0)) return null;
    const r = Number(chat && chat.settings && chat.settings.reserved);
    return Math.max(0, w - (Number.isFinite(r) && r >= 0 ? r : RESERVED_DEFAULT));
}
const kTok = (n) => `${(n / 1000).toFixed(1)}K`;
export function ctxInfo(state, window, chat = null) {
    const u = state && M.contextUse(state);
    const point = compactionPoint(chat, window);
    if (!u || !point) return { text: '', title: '' };
    const win = `window ${Math.round(Number(window) / 1000)}K`;
    const title = `opencode compacts when one step's prompt + cached + completion tokens reach the window minus the reserve (${Number(window).toLocaleString('en-US')} - ${(Number(window) - point).toLocaleString('en-US')} = ${point.toLocaleString('en-US')}). This is the last step's count (${u.used.toLocaleString('en-US')}), not the model server's slot fill.`;
    if (u.compacted) return { text: `context: compacted (the last step was ${kTok(u.used)}), the next step shows the new size · compaction point ${kTok(point)} · ${win}`, title };
    if (u.used >= point) return { text: `context ${kTok(u.used)}, past the ${kTok(point)} compaction point · ${win}`, title };
    return { text: `context ${kTok(u.used)} / ${kTok(point)} compaction point · ${win}`, title };
}
export function ctxLine(state, window, chat = null) { return ctxInfo(state, window, chat).text; }

// The note on a compaction entry: what the step it followed had reached, against the compaction point.
export function compactNote(e, point) {
    if (!e || e.stepUsed == null || !point) return '';
    return e.stepUsed >= point
        ? `compacted: the last step reached ${kTok(e.stepUsed)} of the ${kTok(point)} compaction point`
        : `compacted${e.auto ? '' : ' on request'}: the last step was at ${kTok(e.stepUsed)} (compaction point ${kTok(point)})`;
}

const CSS = `
.oc-view{display:flex;flex-direction:column;gap:10px;max-width:56rem;margin:0 auto;width:100%;min-width:0;box-sizing:border-box;font-size:13.5px;color:var(--text-1)}
.oc-bar{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 8px;background:var(--surface-1);border:1px solid var(--border);border-radius:var(--radius);max-width:100%;min-width:0;box-sizing:border-box}
.oc-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border:1px solid var(--border-strong);border-radius:999px;font-size:11.5px;color:var(--text-2);white-space:nowrap;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box}
.oc-chip.oc-busy{border-color:var(--accent-line);color:var(--accent)}
.oc-whoq{position:relative;overflow:visible;padding:0}
.oc-whoq[hidden]{display:none}
.oc-whoq>summary{list-style:none;cursor:pointer;padding:1px 7px;font-weight:700;color:var(--text-2);user-select:none}
.oc-whoq>summary::-webkit-details-marker{display:none}
.oc-whoq>summary:hover{color:var(--text-1)}
.oc-whoq-body{position:absolute;top:calc(100% + 6px);left:0;z-index:6;display:flex;flex-direction:column;gap:3px;background:var(--surface-1);border:1px solid var(--border-strong);border-radius:var(--radius);box-shadow:0 2px 10px rgba(0,0,0,.14);padding:6px 10px;font-size:12px;line-height:1.45;min-width:220px;max-width:min(80vw,460px);white-space:normal;overflow-wrap:anywhere}
#composer-status-slot .oc-whoq-body{top:auto;bottom:calc(100% + 6px)}
.oc-more{max-width:100%;min-width:0}
.oc-more>summary{cursor:pointer;font-size:11.5px;color:var(--text-2);padding:2px 6px;user-select:none}
.oc-more[open]{flex-basis:100%;width:100%}
.oc-more>.oc-bar{position:static;margin-top:6px;width:100%;max-width:100%;min-width:0;box-sizing:border-box}
.oc-more .oc-chip{white-space:normal;overflow-wrap:anywhere;border-radius:8px;padding:4px 8px;flex-wrap:wrap;max-width:100%;min-width:0;overflow:visible}
.oc-more .oc-chip select,.oc-more .oc-chip input{max-width:100%;min-width:0}
.oc-btn{font-size:11.5px;padding:2px 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface-2);color:var(--text-1);cursor:pointer}
.oc-btn:hover{border-color:var(--accent-line)}
@media (pointer:coarse){.composer-drawer-foot .oc-btn{min-height:44px;padding:4px 20px;font-size:14px}}
.oc-btn.oc-danger{color:var(--bad)}
.oc-msgs{display:flex;flex-direction:column;gap:8px;min-width:0;max-width:100%}
.oc-user{align-self:flex-end;max-width:85%;background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:8px 12px;white-space:pre-wrap;word-break:break-word;box-sizing:border-box}
.oc-user.oc-followup{align-self:stretch;max-width:100%;background:transparent;border-style:dashed;color:var(--text-3);font-size:12px}
.oc-text{line-height:1.55;word-break:break-word;overflow-wrap:anywhere;min-width:0;max-width:100%}
.oc-text.prose{font-size:13.5px;line-height:1.6}
.oc-text.prose pre{background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:8px;overflow-x:auto;font-family:var(--font-mono);font-size:12px}
.oc-text.prose table{width:auto;min-width:0}
.oc-pre{background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:8px;overflow-x:auto;font-family:var(--font-mono);font-size:12px;white-space:pre;max-width:100%;box-sizing:border-box}
.oc-code-wrap{border:1px solid var(--border);border-radius:8px;background:var(--surface-2);margin:8px 0;overflow:hidden;max-width:100%}
.oc-code-wrap>pre,.oc-text.prose .oc-code-wrap>pre{margin:0;border:0;border-radius:0;background:transparent}
.oc-code-bar{display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--border);background:var(--surface-1);font-size:11.5px;color:var(--text-3)}
.oc-code-lang{font-family:var(--font-mono);margin-right:auto;opacity:.85}
.oc-code-btn{padding:2px 9px;border:1px solid var(--border);border-radius:5px;background:var(--surface-2);color:var(--text-2);font-size:11.5px;line-height:1.45;cursor:pointer;font-family:inherit}
.oc-code-btn:hover{border-color:var(--accent-line);color:var(--text-1)}
.oc-code-btn:disabled{opacity:.5;cursor:default}
.oc-code-btn.oc-run{border-color:var(--accent-line);color:var(--accent);font-weight:600}
.oc-code-btn.oc-run-confirm{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.oc-run-out{border-top:1px solid var(--border);background:var(--surface-1);padding:6px 8px;font-size:12px}
.oc-run-out[hidden]{display:none}
.oc-run-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;font-size:11.5px;color:var(--text-3)}
.oc-run-status{font-family:var(--font-mono);margin-right:auto}
.oc-run-status.ok{color:var(--ok,#4ade80)}
.oc-run-status.err{color:var(--bad)}
.oc-run-status.busy{color:var(--accent)}
.oc-run-pre{margin:0;padding:6px 8px;border-radius:5px;background:var(--surface-2);border:1px solid var(--border);font-family:var(--font-mono);font-size:11.5px;line-height:1.45;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto;color:var(--text-1)}
.oc-run-err{color:var(--bad)}
@media (pointer:coarse){.oc-code-btn{min-height:36px;padding:4px 12px;font-size:12.5px}}
.oc-code{font-family:var(--font-mono);font-size:12px;background:var(--surface-2);padding:0 3px;border-radius:3px}
.oc-table-wrap{overflow-x:auto;margin:6px 0;max-width:100%}
.oc-table{border-collapse:collapse;font-size:12.5px}
.oc-table th,.oc-table td{border:1px solid var(--border);padding:3px 8px;vertical-align:top;text-align:left}
.oc-table th{background:var(--surface-2);font-weight:600}
.oc-table tbody tr:nth-child(even){background:var(--surface-1)}
.oc-table .oc-ar{text-align:right}.oc-table .oc-ac{text-align:center}
.oc-fold{border:1px solid var(--border);border-radius:6px;background:var(--surface-1);min-width:0;max-width:100%;box-sizing:border-box}
.oc-fold>summary{cursor:pointer;padding:4px 8px;font-size:12px;color:var(--text-3);font-family:var(--font-mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:none}
.oc-fold-think>summary{display:flex;align-items:baseline;gap:8px;overflow:hidden;white-space:nowrap;text-overflow:clip}
.oc-think-meta{flex:0 0 auto;white-space:nowrap}
.oc-think-tail{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;display:flex;justify-content:flex-end;color:var(--text-muted);opacity:.82;font-size:11.5px}
.oc-think-tail>span{flex:0 0 auto;margin-right:auto;white-space:pre}
.oc-fold-think[open]>summary .oc-think-tail{display:none}
.oc-fold-compact{border-left:3px solid var(--accent-line)}
.oc-compact-note{font-size:11.5px;color:var(--text-3);padding:2px 0 6px}
.oc-fold-compact[data-status=running]{border-color:var(--accent-line)}
.oc-compact-body{padding:4px 10px 10px;font-size:12.5px;color:var(--text-2);line-height:1.5;min-width:0;max-width:100%;overflow-wrap:anywhere}
.oc-fold[data-status=error]>summary{color:var(--bad)}
.oc-fold[data-status=running]>summary,.oc-fold[data-status=pending]>summary{color:var(--accent)}
.oc-fold .oc-pre{margin:0 8px 8px;max-height:360px;overflow:auto}
.oc-think{white-space:pre-wrap;color:var(--text-muted);font-size:12px;padding:0 8px 8px;overflow-wrap:anywhere}
.oc-perm{border:1px solid var(--warn);border-radius:var(--radius);padding:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;max-width:100%;box-sizing:border-box}
.oc-err{color:var(--bad);font-size:12px;overflow-wrap:anywhere}
.oc-err-limit{display:flex;flex-direction:column;gap:2px;padding:6px 9px;border:1px solid var(--warn);border-radius:7px;background:var(--surface-1);color:var(--warn);font-size:12px;line-height:1.4}
.oc-err-limit-main{font-weight:600}
.oc-err-limit-raw{font-size:11px;color:var(--text-3);overflow-wrap:anywhere}
.oc-side{display:flex;flex-direction:column;gap:6px;min-width:0;max-width:100%}
.oc-list{margin:0;padding:0 8px 8px 22px;font-size:12px;color:var(--text-2)}
.oc-add{color:var(--good)} .oc-del{color:var(--bad)}
.oc-pop{position:absolute;bottom:100%;left:0;margin-bottom:6px;z-index:30;width:min(26rem,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:min(75vh,36rem);overflow-y:auto;overflow-x:hidden;box-sizing:border-box;background:var(--surface-1);border:1px solid var(--border-strong);border-radius:var(--radius);padding:10px;display:none;flex-direction:column;gap:8px;font-size:12px;color:var(--text-2);box-shadow:0 8px 24px rgba(0,0,0,.35)}
.oc-pop.oc-open{display:flex}
.oc-pop label{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap;min-width:0}
.oc-pop label>span{min-width:0;overflow-wrap:anywhere;flex:1 1 8rem}
.oc-pop input[type=text],.oc-pop input[type=number],.oc-pop select{background:var(--surface-2);border:1px solid var(--border);border-radius:5px;color:var(--text-1);padding:2px 6px;font-size:12px;min-width:0;flex:1 1 9rem;max-width:100%;box-sizing:border-box}
.oc-note{color:var(--text-muted);font-size:11px;overflow-wrap:anywhere}
.oc-greet{align-self:flex-start;background:var(--surface-2,#1f2937);color:var(--text-1);border-radius:.6rem;padding:.35rem .7rem;margin:.25rem 0;font-size:13px}
.oc-loading{display:flex;align-items:center;gap:8px;color:var(--text-2);font-size:12.5px;margin:.25rem 0}
.oc-spin{width:12px;height:12px;flex:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:oc-spin .9s linear infinite}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-queued{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.oc-queued>span{min-width:0;overflow-wrap:anywhere;flex:1 1 12rem}
.oc-queued textarea{flex:1 1 100%;min-width:0;max-width:100%;box-sizing:border-box;min-height:3.2em;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:6px;color:var(--text-1);font:inherit;font-size:12.5px;padding:4px 6px}
.oc-resume{display:flex;flex-wrap:wrap;align-items:center;gap:8px;border:1px solid var(--warn);border-radius:var(--radius);padding:6px 8px;font-size:12px;color:var(--text-1)}
.oc-resume>span{flex:1 1 14rem;min-width:0;overflow-wrap:anywhere}
.oc-seg{display:inline-flex;align-items:center;padding:2px;border-radius:8px;background:var(--surface-2);border:1px solid var(--border);gap:2px;max-width:100%;box-sizing:border-box}
.oc-seg-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;padding:2px 8px;border-radius:6px;font-size:11.5px;font-weight:500;color:var(--text-3);cursor:pointer;white-space:nowrap;user-select:none;border:1px solid transparent;background:transparent}
.oc-seg-btn:hover{color:var(--text-1)}
.oc-seg-btn.is-on{color:var(--text-1);background:var(--surface-1);border-color:var(--border-strong);font-weight:600}
.oc-seg-btn input[type=radio]{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
.oc-drawer-form{display:flex;flex-direction:column;gap:7px;font-size:12px;color:var(--text-2);min-width:0;max-width:100%}
.oc-drawer-form label{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap;min-width:0}
.oc-drawer-form label>span{min-width:0;overflow-wrap:anywhere;flex:1 1 8rem}
.oc-drawer-form input[type=text],.oc-drawer-form input[type=number],.oc-drawer-form select{background:var(--surface-1);border:1px solid var(--border);border-radius:5px;color:var(--text-1);padding:3px 6px;font-size:12px;min-width:0;flex:1 1 9rem;max-width:100%;box-sizing:border-box}
.oc-drawer-active{display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-width:0;max-width:100%}
.oc-drawer-active .oc-chip{white-space:normal;overflow-wrap:anywhere;border-radius:8px;padding:4px 8px;flex-wrap:wrap;max-width:100%;min-width:0;overflow:visible}
.oc-drawer-active .oc-chip select,.oc-drawer-active .oc-chip input{max-width:100%;min-width:0}
@media (max-width:767px){.oc-seg-btn{padding:2px 6px;font-size:11px}}
@media (max-width:480px){.oc-btn{min-height:40px;padding:0 12px;font-size:13.5px}.oc-seg-btn{min-height:36px;padding:0 9px;font-size:12.5px}.oc-seg{padding:2px}.oc-chip{font-size:13px}.oc-drawer-form{font-size:14px}.oc-drawer-form input[type=text],.oc-drawer-form input[type=number],.oc-drawer-form select,.oc-drawer-active select{min-height:44px;font-size:16px;padding:6px 10px}.oc-drawer-form label>span{flex-basis:100%}.oc-drawer-form input[type=checkbox]{width:24px;height:24px}.oc-note{font-size:13px}.composer-drawer-foot .oc-btn{width:100%}}
.oc-user[data-oc-time]::after,.oc-text[data-oc-time]::after{content:attr(data-oc-time);display:block;margin-top:3px;font-family:var(--font-mono);font-size:10.5px;line-height:1.2;font-style:normal;color:var(--text-muted)}
.oc-user[data-oc-time]::after{text-align:right}
.oc-tools{display:flex;flex-wrap:wrap;gap:4px;align-items:flex-start;min-width:0;max-width:100%}
.oc-tool{display:inline-block;max-width:100%;min-width:0}
.oc-tool>summary{list-style:none;display:block;max-width:min(100%,24rem);padding:1px 9px;border:1px solid var(--border);border-radius:999px;background:var(--surface-1);font-family:var(--font-mono);font-size:11.5px;line-height:1.6;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;user-select:none;box-sizing:border-box}
.oc-tool>summary::-webkit-details-marker{display:none}
.oc-tool[open]{flex-basis:100%;width:100%}
.oc-tool[open]>summary{max-width:100%;border-color:var(--border-strong);color:var(--text-1)}
.oc-tool[data-status=error]>summary{color:var(--bad);border-color:var(--bad);border-style:dashed}
.oc-tool[data-status=running]>summary,.oc-tool[data-status=pending]>summary{color:var(--accent);border-color:var(--accent-line);font-weight:600;background-image:linear-gradient(90deg,transparent 0%,var(--accent-soft) 45%,var(--accent-line) 50%,var(--accent-soft) 55%,transparent 100%);background-size:250% 100%;background-repeat:no-repeat;animation:oc-chip-run 1.4s linear infinite}
.oc-tool[data-waiting]>summary{color:var(--warn);border-color:var(--warn);border-width:2px;font-weight:600;animation:none;background-image:none}
@keyframes oc-chip-run{from{background-position:150% 0}to{background-position:-50% 0}}
.oc-tool-body{padding:2px 0 4px}
.oc-tool-body .oc-pre{margin:4px 0;max-height:320px;overflow:auto}
.oc-tool-more{padding:1px 9px;border:1px dashed var(--border-strong);border-radius:999px;background:transparent;font-family:var(--font-mono);font-size:11.5px;line-height:1.6;color:var(--text-3);cursor:pointer}
.oc-fold-reason>summary{display:block;white-space:normal;overflow:hidden}
.oc-switch{display:flex;flex-wrap:wrap;gap:6px;align-items:stretch;flex:0 0 auto;padding:6px 12px;border-bottom:1px solid var(--border);background:var(--surface-1);max-width:100%;box-sizing:border-box}
.oc-switch[hidden]{display:none}
.oc-tab{flex:0 0 13.75rem;width:13.75rem;max-width:100%;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text-2);font-size:12px;line-height:1.4;cursor:pointer;white-space:nowrap;overflow:hidden}
.oc-tab-new{flex:0 0 auto;width:auto;min-width:4.5rem;border-style:dashed;color:var(--text-3);font-weight:600;justify-content:center}
.oc-tab-new:hover{border-color:var(--accent-line);color:var(--text-1)}
.oc-tab-pinned{border-color:var(--accent-line)}
.oc-tab.is-on{border-color:var(--text-1);color:var(--text-1);font-weight:600;box-shadow:inset 0 -2px 0 var(--text-1)}
.oc-tab-kind{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:4px;border:1px solid var(--border-strong);background:var(--surface-1);font-family:var(--font-mono);font-size:10.5px;font-weight:700;line-height:1;color:var(--text-2)}
.oc-tab-title{flex:1 1 0;overflow:hidden;text-overflow:ellipsis;min-width:0;text-align:left}
.oc-tab-edit{flex:none;font-size:10.5px;opacity:.6;line-height:1}
.oc-tab.is-on:hover .oc-tab-edit{opacity:1}
.oc-tab-rename{flex:1 1 0;min-width:3rem;padding:0 5px;border:1px solid var(--accent-line);border-radius:5px;background:var(--surface-1);color:var(--text-1);font:inherit;font-size:12px;font-weight:500;line-height:1.4;outline:none}
.oc-tab-words{flex:none;width:4.4rem;text-align:right;font-family:var(--font-mono);font-size:11px;font-weight:600;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oc-tab-mode{flex:none;font-size:10.5px;padding:0 4px;border:1px solid var(--border-strong);border-radius:5px;color:var(--text-2)}
.oc-tab-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--text-muted);opacity:.45}
.oc-tab.is-busy .oc-tab-dot{background:#3b82f6;opacity:1;box-shadow:0 0 0 2px rgba(59,130,246,.22);animation:oc-dot 1.1s ease-in-out infinite}
.oc-tab.is-busy .oc-tab-words{color:#3b82f6}
.oc-tab.is-done .oc-tab-dot{background:#22c55e;opacity:1;animation:none}
.oc-tab.is-done .oc-tab-words{color:#22c55e}
.oc-tab.is-asking{border-color:#eab308}
.oc-tab.is-asking .oc-tab-dot{background:#eab308;opacity:1;box-shadow:0 0 0 2px rgba(234,179,8,.22);animation:none}
.oc-tab.is-asking .oc-tab-words{color:#eab308}
@media (max-width:480px){.oc-tab{flex:1 1 calc(50% - 3px);width:calc(50% - 3px);min-width:9.5rem;min-height:40px;padding:4px 8px;font-size:13px}.oc-tab-new{flex:0 0 auto;width:auto;min-width:4.5rem}}
@keyframes oc-dot{50%{opacity:.3}}
.oc-ask{border:2px solid var(--warn);border-radius:var(--radius);padding:8px 10px;display:flex;flex-direction:column;gap:7px;background:var(--surface-1);max-width:100%;box-sizing:border-box}
.oc-ask-head{font-size:12px;font-weight:700;color:var(--text-1)}.oc-ask-head span{font-weight:400;color:var(--text-3)}
.oc-ask-q{font-size:13.5px;line-height:1.45;overflow-wrap:anywhere}
.oc-ask-opts{display:flex;flex-wrap:wrap;gap:6px}
.oc-opt{display:inline-flex;flex-direction:column;align-items:flex-start;gap:1px;max-width:100%;padding:5px 10px;border:1px solid var(--border-strong);border-radius:8px;background:var(--surface-2);color:var(--text-1);font-size:12.5px;text-align:left;cursor:pointer;overflow-wrap:anywhere}
.oc-opt.is-picked{border:2px solid var(--text-1);font-weight:600}
.oc-opt-desc{font-size:11px;font-weight:400;color:var(--text-3)}
.oc-ask input[type=text]{width:100%;box-sizing:border-box;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:6px;color:var(--text-1);font:inherit;font-size:13px;padding:5px 8px}
.oc-ask-actions{display:flex;gap:6px;flex-wrap:wrap}
.oc-earlier{align-self:center;margin:4px 0}
.oc-plan{position:sticky;top:0;z-index:3;border:1px solid var(--border-strong);border-radius:var(--radius);background:var(--surface-1);box-shadow:0 2px 10px rgba(0,0,0,.14);min-width:0;max-width:100%;box-sizing:border-box}
.oc-plan[hidden]{display:none}
.oc-plan>summary{cursor:pointer;padding:5px 10px;font-size:12px;font-weight:600;color:var(--text-1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:none}
.oc-plan-body{max-height:min(40vh,22rem);overflow:auto;padding:0 4px 6px}
.oc-plan-head{margin:6px 8px 2px;font-size:10.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)}
.oc-think-line{display:block;margin-top:2px;min-width:0;font-size:12px;line-height:1.45;color:var(--text-muted)}
.oc-think-line .oc-think-tail{display:flex}
.oc-think-line [data-oc-frozen],.oc-think-line [data-oc-flash]{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;overflow-wrap:anywhere;font-family:var(--font-sans);font-style:italic}
.oc-fold-reason[open] .oc-think-line{display:none}
.oc-who-btn{cursor:pointer;background:var(--surface-2);border-color:var(--border-strong);font-weight:500;color:var(--text-1)}
.oc-who-btn:hover,.oc-who-btn[aria-expanded="true"]{border-color:var(--accent-line);background:var(--surface-1)}
.oc-who-btn::after{content:"\\25BE";font-size:10px;opacity:.7;margin-left:3px}
.oc-model-pop{border-bottom:1px solid var(--border);background:var(--surface-2);padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:min(60vh,30rem);max-height:min(60dvh,30rem);overflow-y:auto;overflow-x:hidden;box-sizing:border-box}
.oc-model-pop[hidden]{display:none!important}
.oc-model-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:var(--text-1)}
.oc-model-pop-body{display:flex;flex-direction:column;gap:8px;min-width:0}
@media (prefers-reduced-motion: reduce){.oc-tool>summary{animation:none!important}}
`;

// ---------------------------------------------------------------- rendering (DOM-generic: tests use linkedom)
function el(doc, tag, cls, text) {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

function foldNode(doc, key, summary, bodyFn, open = false) {
    const d = el(doc, 'details', 'oc-fold');
    d.dataset.key = key;
    if (open) d.open = true;
    d.appendChild(el(doc, 'summary', null, summary));
    bodyFn(d);
    return d;
}

function preNode(doc, text) {
    const p = el(doc, 'pre', 'oc-pre');
    p.appendChild(el(doc, 'code', null, text));
    return p;
}

function patchNode(doc, patch) {
    const p = el(doc, 'pre', 'oc-pre');
    for (const line of String(patch || '').split('\n')) {
        const cls = line.startsWith('+') && !line.startsWith('+++') ? 'oc-add' : line.startsWith('-') && !line.startsWith('---') ? 'oc-del' : null;
        p.appendChild(el(doc, 'span', cls, line + '\n'));
    }
    return p;
}

// System/automated bracketed lines ([stopped by you], [loop guard: ...], [agent switched to ...], [lab event...]) are
// never labeled "task driver:".
// 12-09: and the Lab manager's own notes (the card, a switch, a wait, a limit), which a phone showed as "task driver: [card: ...]"
const NON_DRIVER_RE = /^\[(?:stopped by you|loop guard:|question:|agent switched to |lab events?|card: |switching to |the switch to |could not switch|left for the next check-in|waiting for the card|pausing |taking |you switched|the local model|the take-over|the wait for|[^\]]{0,40} is at its usage limit|could not take |your message waits|using your take-over)/i;

function followupText(e, chat) {
    if (e.from !== 'followup') return e.text;
    const hasDriver = !!(chat && chat.settings && chat.settings.driver);
    if (!hasDriver && NON_DRIVER_RE.test(String(e.text || ''))) return e.text;
    if (NON_DRIVER_RE.test(String(e.text || ''))) return e.text;
    return `task driver: ${e.text}`;
}

function setTail(doc, summary, tailText) {
    let wrap = summary.querySelector('.oc-think-tail');
    if (!tailText) {
        if (wrap) wrap.remove();
        return;
    }
    if (!wrap) {
        wrap = el(doc, 'span', 'oc-think-tail');
        wrap.setAttribute('data-oc-tail', '');
        wrap.appendChild(el(doc, 'span', null, tailText));
        summary.appendChild(wrap);
    } else {
        const inner = wrap.firstChild || wrap.appendChild(el(doc, 'span', null, ''));
        if (inner.textContent !== tailText) inner.textContent = tailText;
    }
}

// A thinking block (2026-12-07, Kyle): folded, its line under "thinking · N chars" says what it is doing --
//   tail    live, at a readable speed: the newest words, one line
//   flash   live, faster than anyone reads (ChatLive.rateMeter): whole sentences from it, one at a time (chatlive.js
//           flashController: fades, or a plain swap with reduced motion / on e-ink)
//   frozen  finished: its last two sentences stay on the folded line
// The full text is in the body only while it is open (a long block is not rewritten on every token while folded).
function thinkLine(doc, d, mode, e) {
    const line = d.querySelector('.oc-think-line');
    const want = mode === 'tail' ? 'data-oc-tail' : mode === 'flash' ? 'data-oc-flash' : 'data-oc-frozen';
    let cur = line.firstElementChild;
    if (!cur || !cur.hasAttribute(want)) {
        line.textContent = '';
        if (mode === 'tail') { cur = el(doc, 'span', 'oc-think-tail'); cur.appendChild(el(doc, 'span', null, '')); }
        else cur = el(doc, 'span', null, '');
        cur.setAttribute(want, '');
        line.appendChild(cur);
    }
    if (mode !== 'flash' && d._ocFlash) { d._ocFlash.stop(); d._ocFlash = null; }
    if (mode === 'tail') { const t = liveTail(e.text); if (cur.firstChild.textContent !== t) cur.firstChild.textContent = t; }
    else if (mode === 'frozen') { const t = L.lastSentences(e.text); if (cur.textContent !== t) { cur.textContent = t; cur.title = t; } }
    else {
        if (!d._ocFlash) d._ocFlash = L.flashController(cur);
        d._ocFlash.update(e.text);
        d._ocFlash.start();
    }
}
function fillThinkBody(d) {
    const body = d.querySelector('.oc-think');
    const want = d.open ? (d._ocText || '') : '';
    if (body._ocRaw !== want) { body.textContent = want; body._ocRaw = want; }
}
function patchReasoningNode(doc, d, e, mode = 'frozen', rate = 0) {
    const metaText = `thinking · ${e.text.length.toLocaleString()} chars${mode === 'flash' ? ` · skimming: whole sentences (${Math.round(rate).toLocaleString()} chars/s)` : ''}`;
    const sm = d.querySelector('summary');
    const meta = sm.querySelector('.oc-think-meta');
    if (meta.textContent !== metaText) meta.textContent = metaText;
    if (e.at) sm.title = `thinking · ${L.fullTime(e.at)}`;
    d._ocText = e.text;
    thinkLine(doc, d, mode, e);
    fillThinkBody(d);
}

function patchCompactionNode(doc, d, e, now, opts) {
    const running = e.status === 'running';
    d.dataset.status = running ? 'running' : 'completed';
    if (!d._ocCompactStart) d._ocCompactStart = e.startedAt || now;
    const startMs = e.startedAt || d._ocCompactStart;
    const totalChars = (e.text ? e.text.length : 0) + (e.reasoning ? e.reasoning.length : 0);
    const sm = d.querySelector('summary');
    const meta = sm.querySelector('.oc-think-meta');
    if (running && totalChars === 0) {
        meta.textContent = `compacting context · ${M.elapsed(now - startMs)}`;
        meta.dataset.ocCompactStart = String(startMs);
    } else {
        delete meta.dataset.ocCompactStart;
        meta.textContent = running
            ? `compacting context · ${totalChars.toLocaleString()} chars`
            : totalChars ? `compacted context · ${totalChars.toLocaleString()} chars` : 'compacted context';
    }
    const streamSource = e.text || e.reasoning || '';
    const note = compactNote(e, opts && opts.compactAt);
    // THE SUMMARY BEING WRITTEN FLASHES LIKE THINKING (Kyle 12-09, 2:45 AM): while it runs, its newest words at a readable
    // speed, whole sentences one at a time past it (the same rate meter and flash controller as a thinking block); done,
    // the note says what was compacted
    let line = sm.querySelector('.oc-think-line');
    if (running && streamSource) {
        if (!line) { line = el(doc, 'span', 'oc-think-line', ''); sm.appendChild(line); }
        if (!d._ocMeter) d._ocMeter = L.rateMeter();
        d._ocMeter.push(streamSource.length, now);
        setTail(doc, sm, '');
        thinkLine(doc, d, d._ocMeter.fast() ? 'flash' : 'tail', { text: streamSource });
    } else {
        if (d._ocFlash) { d._ocFlash.stop(); d._ocFlash = null; }
        if (line) line.remove();
        d._ocMeter = null;
        setTail(doc, sm, note);
    }
    const sig = `${running ? 1 : 0}|${note}|${e.reasoning || ''}|${e.text || ''}`;
    if (d._ocSig !== sig) {
        d._ocSig = sig;
        const body = d.querySelector('.oc-compact-wrap');
        body.textContent = '';
        if (note) { const nn = el(doc, 'div', 'oc-compact-note', note); nn.setAttribute('data-oc-compact-note', ''); body.appendChild(nn); }
        if (e.reasoning) body.appendChild(el(doc, 'div', 'oc-think', e.reasoning));
        if (e.text) {
            const md = el(doc, 'div', 'oc-compact-body prose');
            md.innerHTML = renderMarkdown(e.text);
            body.appendChild(md);
        }
        if (!e.reasoning && !e.text) {
            body.appendChild(el(doc, 'div', 'oc-think', running ? 'Compacting conversation history so the session can continue within the context window…' : 'Context compacted.'));
        }
    }
}

// A tool call is a chip (2026-12-07, Kyle: "tool reads more collapsed yet more visually interesting while they
// happen"): "$ [running · 4s] bash: pytest -q" -- its kind as a glyph, its state in words (e-ink), a running one marked
// and moving; a click opens its input and output under the row. That body is built only while it is open (a long
// transcript keeps one line per call, not its outputs).
const TOOL_ICONS = [[/^(bash|shell|exec|run)/i, '$'], [/^read/i, '📄'], [/^(edit|write|patch|multiedit|apply)/i, '✎'], [/^(grep|glob|list|ls|find|search|codesearch)$/i, '🔍'],
    [/^(webfetch|websearch|web_?fetch|web_?search|fetch)$/i, '🌐'], [/^todo/i, '☑'], [/^question$/i, '?'], [/^task$/i, '⧉']];
export function toolIcon(name) { for (const [re, ic] of TOOL_ICONS) if (re.test(String(name || ''))) return ic; return '⚙'; }
function toolSig(e, waiting) {
    return `${e.status}|${waiting ? 1 : 0}|${(e.input && JSON.stringify(e.input).length) || 0}|${String(e.output || '').length}|${String((e.metadata && e.metadata.diff) || '').length}|${e.error || ''}`;
}
function fillToolBody(doc, f) {
    const body = f.querySelector('.oc-tool-body');
    const e = f._ocEntry;
    if (!f.open || !e) { if (f._ocSig) { body.textContent = ''; f._ocSig = null; } return; }
    const sig = toolSig(e, f._ocWaiting);
    if (f._ocSig === sig) return;
    f._ocSig = sig;
    body.textContent = '';
    body.appendChild(preNode(doc, JSON.stringify(e.input, null, 2)));
    const diffStr = (e.metadata && e.metadata.diff) ? String(e.metadata.diff) : '';
    const outStr = e.output ? String(e.output).slice(0, 20000) : '';
    if (diffStr) body.appendChild(patchNode(doc, diffStr));
    if (outStr) body.appendChild(preNode(doc, outStr));
    if (e.error) body.appendChild(el(doc, 'div', 'oc-err', String(e.error)));
}
function patchToolNode(doc, f, e, waitId, now) {
    const waiting = e.id === waitId;
    const base = M.toolLine({ ...e, status: 'x' }).replace(/ -> x$/, '');
    const t0 = e.time && Number(e.time.start);
    const running = t0 && e.status !== 'completed' && e.status !== 'error' && !waiting;
    const icon = toolIcon(e.tool);
    f.dataset.status = e.status;
    if (waiting) f.setAttribute('data-waiting', ''); else f.removeAttribute('data-waiting');
    const sm = f.querySelector('summary');
    if (running) { sm.dataset.ocStart = String(t0); sm.dataset.ocBase = base; sm.dataset.ocIcon = icon; }
    else { delete sm.dataset.ocStart; delete sm.dataset.ocBase; delete sm.dataset.ocIcon; }
    const sumText = `${icon} [${M.toolState(e, now, waiting)}] ${base}`;
    if (sm.textContent !== sumText) sm.textContent = sumText;
    const title = `${base}${e.at ? ` · ${L.fullTime(e.at)}` : ''}`;
    if (sm.title !== title) sm.title = title;
    f._ocEntry = e;
    f._ocWaiting = waiting;
    fillToolBody(doc, f);
}
function createToolChip(doc, e, waitId, now) {
    const f = el(doc, 'details', 'oc-tool');
    f.dataset.key = e.id;
    f.appendChild(el(doc, 'summary', null, ''));
    f.appendChild(el(doc, 'div', 'oc-tool-body'));
    if (typeof f.addEventListener === 'function') f.addEventListener('toggle', () => fillToolBody(doc, f));
    patchToolNode(doc, f, e, waitId, now);
    return f;
}
// One run of tool calls (no text or thinking between them): one row of chips. A finished run longer than FOLD_AT shows
// its last KEEP calls and a "+N earlier" chip that shows the rest.
const FOLD_AT = 8, KEEP = 5;
function patchTools(doc, g, run, waitId, now) {
    g._ocRun = run; g._ocWait = waitId;
    const active = run.some((t) => t.status !== 'completed' && t.status !== 'error');
    const hide = !g._ocShowAll && !active && run.length > FOLD_AT ? run.length - KEEP : 0;
    const specs = [];
    if (hide) {
        const label = `+${hide} earlier step${hide === 1 ? '' : 's'}`;
        specs.push({
            key: 'more', kind: 'more',
            create: () => {
                const b = el(doc, 'button', 'oc-tool-more', label);
                b.type = 'button'; b.setAttribute('data-oc-more', ''); b.title = `show all ${run.length} calls`;
                b.addEventListener('click', () => { g._ocShowAll = true; patchTools(doc, g, g._ocRun, g._ocWait, Date.now()); });
                return b;
            },
            patch: (b) => { if (b.textContent !== label) b.textContent = label; },
        });
    }
    for (const t of run.slice(hide)) specs.push({ key: `e:${t.id}`, kind: 'tool', create: () => createToolChip(doc, t, waitId, now), patch: (n) => patchToolNode(doc, n, t, waitId, now) });
    reconcileList(g, specs);
}

// A message's time (2026-12-07, Kyle: "timestamps on chat messages"): compact local time drawn after the text (CSS
// ::after from data-oc-time: the text itself stays what was said), the full time on hover.
function stampTime(node, e) {
    const t = e && e.at ? L.fmtTime(e.at) : '';
    if ((node.getAttribute('data-oc-time') || '') === t) return;
    if (t) { node.setAttribute('data-oc-time', t); node.title = L.fullTime(e.at); }
    else { node.removeAttribute('data-oc-time'); node.removeAttribute('title'); }
}

// Create or patch one entry of M.view. Reusing the existing node keeps <details> open/closed state and prevents click loss
// while streaming tokens at high speed.
function fenceLangs(md) {
    const out = [];
    const parts = String(md || '').split(/```/);
    for (let i = 1; i < parts.length; i += 2) {
        const m = /^([\w+#.-]*)\n/.exec(parts[i]);
        out.push(m && m[1] ? m[1].toLowerCase() : '');
    }
    return out;
}

// Decorate fenced code blocks inside an agent chat text bubble with Copy + inline-confirmed Run (2026-12-10, Kyle).
// Idempotent across redraws; run output lives in opts.runResults (per conversation) so SSE updates never wipe it.
function decorateCodeBlocks(doc, textNode, entryId, opts, rawMd = '') {
    if (!textNode || !opts || typeof opts.onRun !== 'function') return;
    const pres = [...textNode.querySelectorAll('pre')].filter((p) => !p.closest('.oc-run-out'));
    let langs = null;
    let idx = 0;
    for (const pre of pres) {
        const blockIdx = idx++;
        const runKey = `${entryId || 'm'}:${blockIdx}`;
        let wrap = pre.parentNode && pre.parentNode.classList && pre.parentNode.classList.contains('oc-code-wrap') ? pre.parentNode : null;
        if (!wrap) {
            const codeEl = pre.querySelector('code');
            const rawText = codeEl ? codeEl.textContent : pre.textContent;
            const cls = codeEl ? String(codeEl.getAttribute('class') || '') : '';
            const lm = /\blanguage-([a-z0-9+#._-]+)/i.exec(cls);
            if (!lm && !langs && rawMd) langs = fenceLangs(rawMd);
            const lang = lm ? lm[1].toLowerCase() : ((langs && langs[blockIdx]) || '');
            const runnable = isRunnableShell(lang, rawText);
            const cmd = runnable ? normalizeShellCommand(lang, rawText) : '';

            wrap = el(doc, 'div', 'oc-code-wrap');
            wrap.setAttribute('data-oc-code-key', runKey);
            const bar = el(doc, 'div', 'oc-code-bar');
            bar.appendChild(el(doc, 'span', 'oc-code-lang', lang || (runnable ? 'shell' : 'code')));

            const copyBtn = el(doc, 'button', 'oc-code-btn', 'Copy');
            copyBtn.type = 'button';
            copyBtn.setAttribute('data-oc-copy', '');
            copyBtn.onclick = () => {
                const txt = String(rawText || '').replace(/\n$/, '');
                const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400); };
                if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(txt).then(done).catch(() => {});
                } else { done(); }
            };
            bar.appendChild(copyBtn);

            if (runnable) {
                let confirmTimer = null;
                const runBtn = el(doc, 'button', 'oc-code-btn oc-run', 'Run');
                runBtn.type = 'button';
                runBtn.setAttribute('data-oc-run', '');
                runBtn.title = `Run in ${(opts.chat && opts.chat.dir) || 'chat folder'}`;
                const confirmBtn = el(doc, 'button', 'oc-code-btn oc-run-confirm', 'Confirm run');
                confirmBtn.type = 'button';
                confirmBtn.setAttribute('data-oc-run-confirm', '');
                confirmBtn.hidden = true;
                const cancelBtn = el(doc, 'button', 'oc-code-btn', 'Cancel');
                cancelBtn.type = 'button';
                cancelBtn.setAttribute('data-oc-run-cancel', '');
                cancelBtn.hidden = true;

                const resetConfirm = () => {
                    clearTimeout(confirmTimer); confirmTimer = null;
                    runBtn.hidden = false; confirmBtn.hidden = true; cancelBtn.hidden = true;
                };
                runBtn.onclick = () => {
                    runBtn.hidden = true; confirmBtn.hidden = false; cancelBtn.hidden = false;
                    clearTimeout(confirmTimer);
                    confirmTimer = setTimeout(resetConfirm, 6000);
                };
                cancelBtn.onclick = resetConfirm;
                confirmBtn.onclick = () => {
                    resetConfirm();
                    opts.onRun(cmd, runKey);
                };
                wrap._ocRunBtn = runBtn;
                bar.append(runBtn, confirmBtn, cancelBtn);
            }

            const outBox = el(doc, 'div', 'oc-run-out');
            outBox.hidden = true;
            wrap._ocOutBox = outBox;
            wrap._ocCmd = cmd;

            pre.parentNode.insertBefore(wrap, pre);
            wrap.append(bar, pre, outBox);
        }

        // Sync run status/output panel from conversation state
        const rec = opts.runResults && typeof opts.runResults.get === 'function' ? opts.runResults.get(runKey) : null;
        const sig = rec ? `${rec.status}|${rec.note || ''}|${rec.error || ''}|${rec.result ? `${rec.result.ok}:${rec.result.code}:${rec.result.durationMs}:${(rec.result.stdout || '').length}:${(rec.result.stderr || '').length}` : ''}` : '';
        if (wrap._ocRunSig === sig) continue;
        wrap._ocRunSig = sig;
        const outBox = wrap._ocOutBox;
        const runBtn = wrap._ocRunBtn;
        if (runBtn) {
            const busy = !!(rec && (rec.status === 'running' || rec.status === 'detached'));
            runBtn.disabled = busy;
            runBtn.textContent = rec && rec.status === 'running' ? 'Running…' : 'Run';
        }
        if (!outBox) continue;
        if (!rec) { outBox.hidden = true; outBox.textContent = ''; continue; }
        outBox.hidden = false;
        outBox.textContent = '';

        const head = el(doc, 'div', 'oc-run-head');
        const st = el(doc, 'span', 'oc-run-status');
        if (rec.status === 'running') {
            st.className = 'oc-run-status busy';
            st.textContent = `Running in ${(opts.chat && opts.chat.dir) || 'chat folder'}…`;
        } else if (rec.status === 'detached') {
            st.className = 'oc-run-status busy';
            st.textContent = rec.note || '↻ Running detached (restarting dashboard)…';
        } else if (rec.status === 'error') {
            st.className = 'oc-run-status err';
            st.textContent = `✕ ${rec.error || 'failed to run'}`;
        } else if (rec.result) {
            const r = rec.result;
            const dur = r.durationMs != null ? ` · ${(r.durationMs / 1000).toFixed(r.durationMs < 10000 ? 1 : 0)}s` : '';
            st.className = `oc-run-status ${r.ok ? 'ok' : 'err'}`;
            st.textContent = r.timedOut ? `✕ timed out${dur}` : `${r.ok ? '✓' : '✕'} exit ${r.code ?? '?'}${dur}`;
        }
        head.appendChild(st);

        if (rec.status === 'done' && rec.result && typeof opts.onSendOutput === 'function') {
            const sendBtn = el(doc, 'button', 'oc-code-btn', 'Send output');
            sendBtn.type = 'button';
            sendBtn.onclick = () => {
                const r = rec.result;
                const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
                const snippet = combined.length > 4000 ? `${combined.slice(0, 4000)}\n...(truncated)` : (combined || '(no output)');
                opts.onSendOutput(`Ran \`${String(rec.command || wrap._ocCmd || '').split('\n')[0]}\` (exit ${r.code ?? '?'}):\n\`\`\`\n${snippet}\n\`\`\``);
            };
            head.appendChild(sendBtn);
        }
        if (rec.status !== 'running' && typeof opts.onRunDismiss === 'function') {
            const hideBtn = el(doc, 'button', 'oc-code-btn', 'Hide');
            hideBtn.type = 'button';
            hideBtn.onclick = () => opts.onRunDismiss(runKey);
            head.appendChild(hideBtn);
        }
        outBox.appendChild(head);

        if (rec.status === 'done' && rec.result) {
            const r = rec.result;
            const outPre = el(doc, 'pre', 'oc-run-pre');
            if (r.stdout) outPre.appendChild(doc.createTextNode(r.stdout));
            if (r.stderr) outPre.appendChild(el(doc, 'span', 'oc-run-err', (r.stdout && !r.stdout.endsWith('\n') ? '\n' : '') + r.stderr));
            if (!r.stdout && !r.stderr) outPre.textContent = '(no output)';
            if (r.truncated) outPre.appendChild(el(doc, 'span', 'oc-run-err', '\n[output truncated]'));
            outBox.appendChild(outPre);
        }
    }
}

function createEntryNode(doc, e, waitId, opts, live, now) {
    if (e.kind === 'user' && e.details && e.details.length) {
        const d = el(doc, 'div', 'oc-user oc-followup');
        d.appendChild(el(doc, 'div', 'oc-wake-text', e.text));
        d.appendChild(foldNode(doc, `ev:${e.id}`, `show events (${e.details.length})`, (b) => b.appendChild(preNode(doc, e.details.join('\n')))));
        d._ocRaw = `${e.text}|${e.details.length}`;
        stampTime(d, e);
        return d;
    }
    if (e.kind === 'user') {
        const txt = followupText(e, opts && opts.chat);
        const d = el(doc, 'div', `oc-user${e.from === 'followup' ? ' oc-followup' : ''}`, txt);
        d._ocRaw = txt;
        stampTime(d, e);
        return d;
    }
    if (e.kind === 'text') {
        const d = el(doc, 'div', 'oc-text prose');
        d.innerHTML = renderMarkdown(e.text);
        d._ocRaw = e.text;
        decorateCodeBlocks(doc, d, e.id, opts, e.text);
        stampTime(d, e);
        return d;
    }
    if (e.kind === 'reasoning') {
        const d = el(doc, 'details', 'oc-fold oc-fold-think oc-fold-reason');
        d.dataset.key = e.id;
        const sm = el(doc, 'summary', null);
        sm.appendChild(el(doc, 'span', 'oc-think-meta', ''));
        sm.appendChild(el(doc, 'span', 'oc-think-line', ''));
        d.appendChild(sm);
        d.appendChild(el(doc, 'div', 'oc-think', ''));
        if (typeof d.addEventListener === 'function') d.addEventListener('toggle', () => fillThinkBody(d));
        patchReasoningNode(doc, d, e, live, opts && opts.rate);
        return d;
    }
    if (e.kind === 'compaction') {
        const d = el(doc, 'details', 'oc-fold oc-fold-think oc-fold-compact');
        d.dataset.key = `compact:${e.id}`;
        const sm = el(doc, 'summary', null);
        sm.appendChild(el(doc, 'span', 'oc-think-meta', ''));
        d.appendChild(sm);
        d.appendChild(el(doc, 'div', 'oc-compact-wrap'));
        patchCompactionNode(doc, d, e, now, opts);
        return d;
    }
    if (e.kind === 'tool') return createToolChip(doc, e, waitId, now);
    if (e.kind === 'error') {
        const d = el(doc, 'div', 'oc-err', '');
        renderLimitOrText(doc, d, e.text, opts && opts.chat, now);
        d._ocRaw = `${e.text}|${(opts && opts.chat && opts.chat.limit && opts.chat.limit.until) || ''}`;
        return d;
    }
    return el(doc, 'div', null, '');
}

function patchEntryNode(doc, node, e, waitId, opts, live, now) {
    if (e.kind === 'reasoning') { patchReasoningNode(doc, node, e, live, opts && opts.rate); return; }
    if (e.kind === 'compaction') { patchCompactionNode(doc, node, e, now, opts); return; }
    if (e.kind === 'tool') { patchToolNode(doc, node, e, waitId, now); return; }
    if (e.kind === 'text') {
        if (node._ocRaw !== e.text) { node.innerHTML = renderMarkdown(e.text); node._ocRaw = e.text; }
        decorateCodeBlocks(doc, node, e.id, opts, e.text);
        stampTime(node, e);
        return;
    }
    if (e.kind === 'user' && !(e.details && e.details.length)) {
        const txt = followupText(e, opts && opts.chat);
        if (node._ocRaw !== txt) { node.textContent = txt; node._ocRaw = txt; }
        stampTime(node, e);
        return;
    }
    if (e.kind === 'error') {
        const key = `${e.text}|${(opts && opts.chat && opts.chat.limit && opts.chat.limit.until) || ''}`;
        if (node._ocRaw !== key) {
            renderLimitOrText(doc, node, e.text, opts && opts.chat, now);
            node._ocRaw = key;
        }
    }
}

// OPENCODE'S QUESTION TOOL (2026-12-07, Kyle: "support opencode's 'ask a question' in the chat"): the agent's question(s)
// with their options. One question, one pick: a click answers it. Several picks (multiple) or a typed answer: Send.
// Dismiss rejects it (as Stop does). The picks and the typed text are kept through redraws (drafts, by question id). When
// it goes on without an answer (the dashboard's timeout) is said in words. Every state in words: "✓ " marks a pick.
function questionBox(doc, q, opts, drafts) {
    const qs = Array.isArray(q.questions) && q.questions.length ? q.questions : [{ question: '(no question text)', options: [] }];
    if (!drafts.has(q.id)) drafts.set(q.id, { picks: qs.map(() => new Set()), text: qs.map(() => ''), sent: false });
    const d = drafts.get(q.id);
    const box = el(doc, 'div', 'oc-ask');
    box.setAttribute('data-oc-question', q.id);
    box.setAttribute('role', 'group');
    const head = el(doc, 'div', 'oc-ask-head', 'The agent asks');
    if (q.expiresAt) head.appendChild(el(doc, 'span', null, ` · it goes on without an answer at ${L.fmtTime(q.expiresAt)}`));
    box.appendChild(head);
    const answers = () => qs.map((x, i) => {
        const typed = String(d.text[i] || '').trim();
        const picked = [...d.picks[i]];
        if (!typed) return picked;
        return x.multiple ? [...picked, typed] : [typed];
    });
    // sent once (the box goes when opencode says it was answered); a send that failed opens it again
    const lock = (on) => { d.sent = on; for (const b of box.querySelectorAll('button')) b.disabled = on; };
    const send = (a) => {
        if (d.sent || !opts.onAnswer) return;
        lock(true);
        Promise.resolve(opts.onAnswer(q.id, a)).then((ok) => { if (ok === false) lock(false); }, () => lock(false));
    };
    qs.forEach((x, i) => {
        const qd = el(doc, 'div', 'oc-ask-q');
        if (x.header) { qd.appendChild(el(doc, 'strong', null, x.header)); qd.appendChild(doc.createTextNode(' ')); }
        qd.appendChild(doc.createTextNode(String(x.question || '')));
        box.appendChild(qd);
        const row = el(doc, 'div', 'oc-ask-opts');
        for (const o of Array.isArray(x.options) ? x.options : []) {
            const label = String(o && o.label != null ? o.label : o);
            const b = el(doc, 'button', 'oc-opt');
            b.type = 'button';
            b.setAttribute('data-oc-option', label);
            const paint = () => {
                const on = d.picks[i].has(label);
                b.className = `oc-opt${on ? ' is-picked' : ''}`;
                b.setAttribute('aria-pressed', on ? 'true' : 'false');
                b.textContent = '';
                b.appendChild(el(doc, 'span', 'oc-opt-label', `${on ? '✓ ' : ''}${label}`));
                if (o && o.description) b.appendChild(el(doc, 'span', 'oc-opt-desc', String(o.description)));
            };
            paint();
            b.addEventListener('click', () => {
                if (!x.multiple) { d.picks[i] = new Set([label]); for (const sib of row.querySelectorAll('[data-oc-option]')) if (sib !== b && sib._ocPaint) sib._ocPaint(); }
                else if (d.picks[i].has(label)) d.picks[i].delete(label); else d.picks[i].add(label);
                paint();
                if (qs.length === 1 && !x.multiple) send([[label]]);
            });
            b._ocPaint = paint;
            row.appendChild(b);
        }
        box.appendChild(row);
        if (x.custom !== false) {
            const inp = el(doc, 'input', null);
            inp.type = 'text';
            inp.setAttribute('data-oc-answer-text', '');
            inp.setAttribute('aria-label', 'Your answer');
            inp.placeholder = x.options && x.options.length ? 'or type your own answer' : 'type your answer';
            inp.value = d.text[i] || '';
            inp.addEventListener('input', () => { d.text[i] = inp.value; });
            inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); d.text[i] = inp.value; send(answers()); } });
            box.appendChild(inp);
        }
    });
    const acts = el(doc, 'div', 'oc-ask-actions');
    const sendB = el(doc, 'button', 'oc-btn', 'Send answer'); sendB.type = 'button'; sendB.setAttribute('data-oc-answer-send', '');
    sendB.addEventListener('click', () => {
        for (const [i, inp] of [...box.querySelectorAll('[data-oc-answer-text]')].entries()) d.text[i] = inp.value;   // the typed text, as it is now
        const a = answers();
        if (a.every((x) => !x.length)) return;   // nothing picked or typed yet
        send(a);
    });
    const dis = el(doc, 'button', 'oc-btn oc-danger', 'Dismiss'); dis.type = 'button'; dis.setAttribute('data-oc-answer-dismiss', '');
    dis.title = 'Reject the question (as Stop does)';
    dis.addEventListener('click', () => { if (opts.onDismiss) opts.onDismiss(q.id); });
    acts.append(sendB, dis);
    box.appendChild(acts);
    return box;
}

// Reconcile children of `parent` against `specs` ([{key, kind, create, patch}]): preserves existing DOM nodes by key so
// open/closed <details> and live user clicks never get wiped out on token updates.
function reconcileList(parent, specs) {
    const byKey = new Map();
    for (const ch of [...parent.children]) {
        const k = ch.dataset && ch.dataset.entryKey;
        if (k) byKey.set(k, ch);
    }
    const want = new Set(specs.map((s) => s.key));
    for (const ch of [...parent.children]) {
        const k = ch.dataset && ch.dataset.entryKey;
        if (!k || !want.has(k)) ch.remove();
    }
    for (let i = 0; i < specs.length; i += 1) {
        const sp = specs[i];
        let node = byKey.get(sp.key);
        if (node && node.dataset.entryKind === sp.kind) {
            if (sp.patch) sp.patch(node);
        } else {
            if (node) node.remove();
            node = sp.create();
            node.dataset.entryKey = sp.key;
            node.dataset.entryKind = sp.kind;
        }
        const cur = parent.children[i] || null;
        if (cur !== node) parent.insertBefore(node, cur);
    }
}

// The whole chat view into `root` (a container element). opts: {chat, model, tasks, onStop, onReply, onSettings,
// onClose}. Existing DOM nodes are patched in place so <details> stay interactive while streaming.
// WHO is answering, in plain words (12-04, Kyle: "I am genuinely not sure if it's claude that responded or qwen")
const AGENT_NAMES = { claude: 'Claude Code', agy: 'Gemini', opencode: 'opencode' };
const INTERNAL_MODES = new Set(['build', 'plan', 'compaction']);
// the weights stem behind a path or a name (12-10, Kyle: "I'd like to see what model is actually running", not "opencode")
const modelStem = (s) => (s ? String(s).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '') : '');
// the lane manager's own status names the model its card is held for: "local model <stem> up on <lane> (devices) since ..."
const cardModel = (card) => { const m = /local model (\S+) up on/.exec(String(card || '')); return m ? modelStem(m[1]) : ''; };
const cardHasModel = (card) => /local model (?:\S+ )?up on/.test(String(card || ''));
export function modelDisplayLabel(backend, modelId, backends = []) {
    if (!modelId) return '';
    const spec = modelsForBackend(backend, backends).find((m) => m && m.id === modelId);
    let raw = String((spec && spec.label) || modelId).trim();
    if (backend === 'agy') {
        raw = raw.replace(/^Gemini(?:\s+\d+)?\s+/i, '').trim();
        const om = /^Orchestrator\s+\(([^)]+)\)$/i.exec(raw);
        if (om) raw = `Orchestrator · ${om[1]}`;
        return `${AGENT_NAMES.agy} (${raw || modelId})`;
    }
    if (backend === 'claude') {
        raw = raw.replace(/^Claude\s+/i, '').trim();
        return `${AGENT_NAMES.claude} (${raw || modelId})`;
    }
    const base = AGENT_NAMES[backend] || backend;
    return `${base} (${raw})`;
}
export function whoOf(chat, model, backends = []) {
    const b = (chat && chat.backend) || 'opencode';
    if (b !== 'opencode') {
        const mId = (chat && chat.settings && chat.settings.model) || (chat && chat.agentModel) || '';
        return mId ? modelDisplayLabel(b, mId, backends) : (AGENT_NAMES[b] || b);
    }
    const card = ((chat && chat.controls) || []).find((c) => c.key === 'card');
    // just the model's name (12-10, Kyle: "'opencode' removed from 'answering: opencode...', just the model name is enough")
    const m = modelStem(model) || cardModel(card && card.value);
    return m || 'local model';
}

// The agent in plain words (2026-12-09, Kyle: "what does auto mean? ... how can I tell whether a local model is active"): Claude
// Code, Gemini, or the local model by its name (the lab manager's launch profile, "opt · Qwen4-35B-A3B UD-IQ4_XS · 128k · ..."
// -> "Qwen4-35B-A3B UD-IQ4_XS")
export function profileModel(profile) {
    const parts = String(profile || '').split(' · ').map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return '';
    return parts.length > 1 && parts[0].length <= 4 ? parts[1] : parts[0];
}
export function agentWords(id, profile = null) {
    if (id === 'claude') return 'Claude Code';
    if (id === 'agy') return 'Gemini';
    const m = profileModel(profile);
    return m ? `Local model (${m})` : 'Local model';
}

// Usage-limit / quota reached formatting: live countdown + end time (2026-12-10, Kyle).
const UI_LIMIT_RE = /usage limit|limit reached|hit your (?:usage )?limit|out of (?:extra )?usage|quota (?:exceeded|exhausted|limit|reached)|resource.?exhausted|exhausted your capacity|too many requests|rate.?limit|\b429\b/i;
export function isLimitError(text) { return UI_LIMIT_RE.test(String(text || '')); }
export function formatCountdown(ms) {
    const s = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (d > 0) return `${d}d ${h}h ${pad(m)}m ${pad(sec)}s`;
    if (h > 0) return `${h}h ${pad(m)}m ${pad(sec)}s`;
    if (m > 0) return `${m}m ${pad(sec)}s`;
    return `${sec}s`;
}
export function formatEndTime(untilMs, estimated = false, nowMs = Date.now()) {
    const dt = new Date(Number(untilMs));
    const cur = new Date(Number(nowMs));
    const sameDay = dt.getFullYear() === cur.getFullYear() && dt.getMonth() === cur.getMonth() && dt.getDate() === cur.getDate();
    const tStr = dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const full = sameDay ? tStr : `${dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${tStr}`;
    return `${estimated ? 'about ' : ''}${full}`;
}
export function parseLimitResetMs(text, nowMs = Date.now()) {
    const s = String(text || '');
    let m = /\|(\d{10})\b/.exec(s);
    if (m) return Number(m[1]) * 1000;
    m = /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2}|\s+[A-Z]{2,5}))\b/.exec(s);
    if (m) { const p = Date.parse(m[1]); if (Number.isFinite(p) && p > nowMs) return p; }
    m = /(?:try again|resets?|retry)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)[\s,]*)+)/i.exec(s);
    if (m) {
        let add = 0;
        const unitRe = /(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
        let u;
        while ((u = unitRe.exec(m[1])) !== null) {
            const n = Number(u[1]);
            const ch = u[2][0].toLowerCase();
            add += ch === 'd' ? n * 86400000 : ch === 'h' ? n * 3600000 : ch === 'm' ? n * 60000 : n * 1000;
        }
        if (add > 0) return nowMs + add;
    }
    return null;
}
export function limitStatusText(untilMs, estimated = false, nowMs = Date.now()) {
    const until = Number(untilMs);
    if (!Number.isFinite(until)) return '';
    const endStr = formatEndTime(until, estimated, nowMs);
    if (until > nowMs) return `resets in ${formatCountdown(until - nowMs)} · ends ${endStr}`;
    return `limit window ended (${endStr}) — ready to retry`;
}
function limitDetailsOf(rawText, chat, nowMs) {
    const lim = chat && chat.limit && Number.isFinite(Number(chat.limit.until)) ? chat.limit : null;
    const isLim = isLimitError(rawText);
    if (!lim && !isLim) return null;
    const until = lim ? Number(lim.until) : parseLimitResetMs(rawText, nowMs);
    if (!Number.isFinite(until)) return null;
    const bk = (chat && chat.backend) || 'opencode';
    const label = `${(lim && lim.name) || AGENT_NAMES[bk] || bk} quota reached`;
    return { label, until, estimated: !!(lim && lim.estimated), detail: rawText ? String(rawText) : '' };
}
function buildLimitBanner(doc, info, nowMs) {
    const box = el(doc, 'div', 'oc-err-limit');
    box.dataset.ocLimitUntil = String(info.until);
    box.dataset.ocLimitEst = info.estimated ? '1' : '0';
    box.dataset.ocLimitLabel = info.label;
    const live = el(doc, 'div', 'oc-err-limit-main', `${info.label} — ${limitStatusText(info.until, info.estimated, nowMs)}`);
    live.setAttribute('data-oc-limit-live', '');
    box.appendChild(live);
    if (info.detail) box.appendChild(el(doc, 'div', 'oc-err-limit-raw', info.detail));
    return box;
}
function renderLimitOrText(doc, node, text, chat, nowMs) {
    node.textContent = '';
    const info = limitDetailsOf(text, chat, nowMs);
    if (info) {
        node.className = '';
        node.appendChild(buildLimitBanner(doc, info, nowMs));
    } else {
        node.className = 'oc-err';
        node.textContent = text;
    }
}

// the running times tick without a redraw (every second): a running tool's line, compaction's, and any live quota countdown.
export function tickTimes(root, now = Date.now()) {
    for (const sm of root.querySelectorAll('summary[data-oc-start]')) sm.textContent = `${sm.dataset.ocIcon || '⚙'} [running · ${M.elapsed(now - Number(sm.dataset.ocStart))}] ${sm.dataset.ocBase || ''}`;
    for (const m of root.querySelectorAll('summary [data-oc-compact-start]')) m.textContent = `compacting context · ${M.elapsed(now - Number(m.dataset.ocCompactStart))}`;
    for (const lim of root.querySelectorAll('[data-oc-limit-until]')) {
        const until = Number(lim.dataset.ocLimitUntil);
        if (!Number.isFinite(until)) continue;
        const est = lim.dataset.ocLimitEst === '1';
        const lbl = lim.dataset.ocLimitLabel || 'Usage limit reached';
        const live = lim.querySelector('[data-oc-limit-live]') || lim;
        live.textContent = `${lbl} — ${limitStatusText(until, est, now)}`;
    }
}

function wireScroll(root) {
    if (root._ocScrollWired || typeof root.addEventListener !== 'function') return;
    root._ocScrollWired = true;
    root._ocStickBottom = true;
    root.addEventListener('scroll', () => {
        if (root._ocProgScroll) return;
        const gap = root.scrollHeight - root.scrollTop - root.clientHeight;
        root._ocStickBottom = gap < 48;
    }, { passive: true });
}

// The "?" beside "answering:" (12-10, Kyle: the "In charge" message "just wastes vertical space ... hidden behind a
// question mark next to the 'answering:'"): the pinned chat's status -- who holds the lane, what runs, what waits --
// opens here instead of a panel sticky over the transcript.
function whoQ(doc) {
    const q = el(doc, 'details', 'oc-chip oc-whoq');
    q.setAttribute('data-oc-whoq', '');
    q.hidden = true;
    q.title = 'Who is in charge, what is running, what waits';
    q.appendChild(el(doc, 'summary', null, '?'));
    q.appendChild(el(doc, 'div', 'oc-whoq-body'));
    return q;
}

function ensureSkeleton(root, doc) {
    let view = [...(root.children || [])].find((c) => c.dataset && c.dataset.ocRoot === '1');
    if (view) return view;
    root.textContent = '';
    view = el(doc, 'div', 'oc-view');
    view.dataset.ocRoot = '1';
    const bar = el(doc, 'div', 'oc-bar');
    bar.dataset.ocPart = 'bar';
    const whoChip = el(doc, 'button', 'oc-chip oc-who-btn', '');
    whoChip.type = 'button';
    whoChip.setAttribute('data-oc-who', '');
    const whoq = whoQ(doc);
    const busyChip = el(doc, 'span', 'oc-chip', '');
    busyChip.setAttribute('data-oc-busy', '');
    const stopBtn = el(doc, 'button', 'oc-btn oc-danger', 'Stop');
    stopBtn.type = 'button'; stopBtn.dataset.ocStopBtn = '1';
    const more = el(doc, 'details', 'oc-more');
    more.dataset.key = 'oc-settings';
    more.appendChild(el(doc, 'summary', null, 'settings'));
    const moreRow = el(doc, 'div', 'oc-bar');
    moreRow.dataset.ocSettingsRow = '1';
    more.appendChild(moreRow);
    const forgetBtn = el(doc, 'button', 'oc-btn', 'Forget');
    forgetBtn.type = 'button'; forgetBtn.dataset.ocForgetBtn = '1';
    forgetBtn.title = 'Remove this chat from the list (opencode keeps the session)';
    bar.append(whoChip, whoq, busyChip, stopBtn, more, forgetBtn);

    const side = el(doc, 'div', 'oc-side');
    side.dataset.ocPart = 'side';
    const msgs = el(doc, 'div', 'oc-msgs');
    msgs.dataset.ocPart = 'msgs';
    const perms = el(doc, 'div', 'oc-perms');
    perms.dataset.ocPart = 'perms';
    const errs = el(doc, 'div', 'oc-errs');
    errs.dataset.ocPart = 'errs';
    // the plan (2026-12-07): the driver's tasks and opencode's todos, sticky at the top of the chat column
    const plan = el(doc, 'details', 'oc-plan');
    plan.dataset.ocPart = 'plan';
    plan.dataset.key = 'plan';
    plan.hidden = true;
    plan.appendChild(el(doc, 'summary', null, ''));
    plan.appendChild(el(doc, 'div', 'oc-plan-body'));
    view.append(plan, bar, side, msgs, perms, errs);
    root.appendChild(view);
    return view;
}

// THE PINNED CHAT'S STATUS, always on top (2026-12-08, Kyle: "the state -- whether a local model is currently connected as
// lab manager or not -- should be a lot clearer ... nothing visible, no thinking, no transcript"): which agent is in charge
// (the local model by name), the card it holds, whether a turn runs (who started it, since when, what it is doing now),
// a switch waiting for the turn's end (with Cancel) and the messages waiting. -> {lines: [text], pending: backend | null}
// what the model server is doing (lib/ocsessions.js startProgress: /slots), in words: "reading the prompt 34,000 / 61,000
// tokens (1,400 t/s) · 25s", "writing 120 tokens (40 t/s) · 3s"; null when it has no request (a tool, between steps)
export function progressText(state, now = Date.now()) {
    const p = state && state.busy && state.progress;
    if (!p) return null;
    const f = (n) => Number(n || 0).toLocaleString('en-US');
    const el = M.elapsed(Math.max(0, now - (p.since || now)));
    if (p.state === 'reading') return `reading the prompt ${f(p.done)}${p.total ? ` / ${f(p.total)}` : ''} tokens${p.rate ? ` (${f(p.rate)} t/s)` : ''} · ${el}`;
    if (p.state === 'writing') return `writing ${f(p.tokens)} tokens${p.rate ? ` (${f(p.rate)} t/s)` : ''} · ${el}`;
    return null;
}
const nowLine = (state, now) => { const b = M.busyLine(state, now); const pt = progressText(state, now); return pt && !/^working · (running|compacting|waiting)/.test(b) ? `working · ${pt}` : b; };

export function pinnedStatus(chat = {}, state = null, { model = null, backends = [], now = Date.now() } = {}) {
    const nm = (b) => ({ claude: 'Claude Code', agy: 'Gemini', opencode: 'the local model' })[b] || b || '?';
    const bk = chat.backend || 'opencode';
    const short = modelStem;
    const card = ((chat.controls || []).find((c) => c.key === 'card') || {}).value || '';
    const lines = [];
    if (bk === 'opencode') {
        const m = short(model) || chat.agentModel || (state && state.agentModel) || cardModel(card);
        const srv = state && state.progress && state.progress.server ? ` (server ${state.progress.server})` : '';
        // ONE answer, not two (12-10, Kyle): the card is the lane manager's own account of the model and the hold, so
        // when it says the model is up it IS up -- never "NOT loaded now" above a card that says it is working on your
        // message. With no model in hand the card's own sentence is the answer (it names the weights and the card).
        if (!model && cardHasModel(card)) lines.push(`In charge: ${card}`);
        else if (model || cardHasModel(card) || (state && state.busy)) {
            lines.push(`In charge: local model ${m || 'the local model'}, loaded${srv}${card ? ` · ${card}` : ''}`);
        } else lines.push(`In charge: the local model, NOT loaded now${card ? ` · ${card}` : ''}`);
    } else lines.push(`In charge: ${whoOf(chat, model, backends)}`);
    if (state && state.busy) {
        const t = state.turnStartedAt ? new Date(state.turnStartedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
        const by = state.turnBy === 'you' ? 'your message' : state.turnBy || 'a turn';
        lines.push(`Now: working on ${by}${t ? ` since ${t}` : ''} (${nm(state.turnBackend || bk)}) · ${nowLine(state, now).replace(/^working · ?/, '') || 'working'}`);
    } else lines.push('Now: idle, nothing running');
    if (chat.pendingBackend) lines.push(`Switching to ${nm(chat.pendingBackend)} when this turn ends`);
    const q = (chat.queued || []).length;
    if (q) lines.push(`${q} message${q > 1 ? 's' : ''} of yours waiting (below: edit or delete before they go)`);
    return { lines, pending: chat.pendingBackend || null };
}

export function renderView(root, state, opts = {}) {
    const doc = root.ownerDocument;
    const now = Date.now();
    wireScroll(root);
    const hadView = !![...(root.children || [])].find((c) => c.dataset && c.dataset.ocRoot === '1');
    const gapBefore = root.scrollHeight ? (root.scrollHeight - root.scrollTop - root.clientHeight) : 0;
    const shouldStick = !hadView || !root.scrollHeight || (typeof root._ocStickBottom === 'boolean' ? (root._ocStickBottom || gapBefore < 48) : gapBefore < 48);

    const view = ensureSkeleton(root, doc);
    const chat = opts.chat || {};
    const bar = [...view.children].find((c) => c.dataset.ocPart === 'bar');
    const side = [...view.children].find((c) => c.dataset.ocPart === 'side');
    const msgs = [...view.children].find((c) => c.dataset.ocPart === 'msgs');
    const permsBox = [...view.children].find((c) => c.dataset.ocPart === 'perms');
    const errsBox = [...view.children].find((c) => c.dataset.ocPart === 'errs');
    const planBox = [...view.children].find((c) => c.dataset.ocPart === 'plan');

    // When statusHost (#composer-status-slot) is provided, the answering/status/Stop/error strip lives integrated at the
    // bottom inside the composer card instead of sticky at the top of the transcript.
    const statusHost = opts.statusHost || null;
    let statusTarget = bar;
    if (statusHost) {
        bar.style.display = 'none';
        statusHost.hidden = false;
        if (!statusHost._ocWired) {
            statusHost._ocWired = true;
            statusHost._ocNewWired = false;
            statusHost.textContent = '';
            const wc = el(doc, 'button', 'oc-chip oc-who-btn', ''); wc.type = 'button'; wc.setAttribute('data-oc-who', '');
            const wq = whoQ(doc);
            const bc = el(doc, 'span', 'oc-chip', ''); bc.setAttribute('data-oc-busy', '');
            const sb = el(doc, 'button', 'oc-btn oc-danger', 'Stop'); sb.type = 'button'; sb.dataset.ocStopBtn = '1';
            const fb = el(doc, 'button', 'oc-btn', 'Forget'); fb.type = 'button'; fb.dataset.ocForgetBtn = '1';
            fb.title = 'Remove this chat from the list (opencode keeps the session)';
            const eb = el(doc, 'div', 'oc-err', ''); eb.dataset.ocStatusErr = '1'; eb.style.flexBasis = '100%'; eb.style.display = 'none';
            statusHost.append(wc, wq, bc, sb, fb, eb);
            statusHost._ocStopBtn = sb;
            statusHost._ocForgetBtn = fb;
        }
        statusTarget = statusHost;
    } else {
        bar.style.display = '';
    }
    // ---- status strip + settings fold (patched in place so controls stay interactive while streaming)
    const who = whoOf(chat, opts.model, opts.backends);
    const whoChip = statusTarget.querySelector('[data-oc-who]');
    const whoText = `answering: ${who}`;
    if (whoChip.textContent !== whoText) whoChip.textContent = whoText;
    if (opts.onWhoClick) {
        whoChip.title = 'Choose model, agent backend, thinking effort, or cards';
        whoChip.setAttribute('aria-expanded', opts.modelOpen ? 'true' : 'false');
        whoChip.onclick = opts.onWhoClick;
    } else {
        whoChip.onclick = null;
    }

    // The pinned chat's status -- who is in charge, what runs, what waits -- behind the "?" beside "answering:"
    // (12-10, Kyle: the "In charge" message "just wastes vertical space"). It was a panel sticky over the transcript.
    const whoq = statusTarget.querySelector('[data-oc-whoq]');
    if (whoq) {
        if (chat.pinned) {
            const ps = pinnedStatus(chat, state, { model: opts.model, backends: opts.backends, now });
            const sig = JSON.stringify(ps);
            whoq.hidden = false;
            const body = whoq.querySelector('.oc-whoq-body');
            if (body && body._sig !== sig) {
                body._sig = sig;
                body.textContent = '';
                ps.lines.forEach((t, i) => {
                    const d = el(doc, 'div', null, t);
                    if (i === 0) d.style.fontWeight = '600';
                    if (ps.pending && /^Switching to /.test(t)) {
                        const b = el(doc, 'button', 'oc-btn', 'Cancel'); b.type = 'button'; b.dataset.ocCancelSwitch = '1';
                        b.style.marginLeft = '8px';
                        b.onclick = () => opts.onBackend && opts.onBackend(chat.backend || 'opencode');
                        d.appendChild(b);
                    }
                    body.appendChild(d);
                });
            }
        } else whoq.hidden = true;
    }

    const entries = state ? M.view(state) : [];
    const busy = !!(state && state.busy);
    const busyChip = statusTarget.querySelector('[data-oc-busy]');
    const busyClass = `oc-chip${busy ? ' oc-busy' : ''}`;
    if (busyChip.className !== busyClass) busyChip.className = busyClass;
    // just "working" (12-10, Kyle: "'working' is enough"): what followed it -- the running tool and its time, the
    // tokens/s, when the turn started -- repeated the transcript; a switch waiting for the turn's end says so in the
    // "?" and the agent picker.
    const busyText = busy ? 'working' : 'idle';
    if (busyChip.textContent !== busyText) busyChip.textContent = busyText;
    delete busyChip.dataset.ocSuffix;
    delete busyChip.dataset.ocStart;
    delete busyChip.dataset.ocTool;
    delete busyChip.dataset.ocCompactStart;
    busyChip._ocCompactStart = null;

    const stopBtn = statusTarget.querySelector('[data-oc-stop-btn]') || statusTarget._ocStopBtn;
    const showStop = !!(busy && opts.onStop);
    if (stopBtn) {
        stopBtn.onclick = showStop ? opts.onStop : null;
        const anchor = statusHost ? statusTarget.querySelector('[data-oc-status-err]') : statusTarget.querySelector('details.oc-more');
        if (showStop && !stopBtn.parentNode) statusTarget.insertBefore(stopBtn, anchor);
        else if (!showStop && stopBtn.parentNode) stopBtn.remove();
        statusTarget._ocStopBtn = stopBtn;
    }

    const forgetBtn = statusTarget.querySelector('[data-oc-forget-btn]') || statusTarget._ocForgetBtn;
    const showForget = !!(opts.onClose && !chat.pinned);
    if (forgetBtn) {
        forgetBtn.onclick = showForget ? opts.onClose : null;
        const anchor = statusHost ? statusTarget.querySelector('[data-oc-status-err]') : null;
        if (showForget && !forgetBtn.parentNode) statusTarget.insertBefore(forgetBtn, anchor);
        else if (!showForget && forgetBtn.parentNode) forgetBtn.remove();
        statusTarget._ocForgetBtn = forgetBtn;
    }

    const more = bar.querySelector('details.oc-more');
    const hostRow = opts.settingsHost || null;
    const modelHost = opts.modelHost || null;
    if (hostRow) { const foot = doc.getElementById('composer-drawer-foot'); if (foot && foot.firstChild) foot.textContent = ''; }   // a new chat's Save has no place beside an open chat
    const moreRow = hostRow || more.querySelector('[data-oc-settings-row]');
    more.style.display = hostRow ? 'none' : '';
    const ocBackend = (chat.backend || 'opencode') === 'opencode';
    const curBackend = chat.backend || 'opencode';
    const ctxI = ocBackend ? ctxInfo(state, opts.window, chat) : { text: '', title: '' };
    const ctx = ctxI.text;
    opts = { ...opts, compactAt: ocBackend ? compactionPoint(chat, opts.window) : null };
    const bks = (opts.backends || []).filter((b) => b.available || b.id === chat.backend);
    const bksAll = (opts.backends || []).filter((b) => b.available || b.id === chat.backend || b.limitText);
    const bkModels = modelsForBackend(curBackend, opts.backends);
    const modes = ocBackend && !chat.pinned && Array.isArray(opts.modes) && opts.modes.length && chat.settings && chat.settings.mode ? opts.modes : null;
    const LOCAL_LAB_CONTROLS = new Set(['localModel', 'card', 'onBusy', 'laneBorrow']);
    const settingsSig = JSON.stringify([chat.id, chat.dir, chat.pinned, chat.backend, chat.pendingBackend || null, ocBackend ? opts.model : null, ctx, chat.settings, chat.controls, bksAll.map((b) => [b.id, b.name, b.limitText || '']), bkModels.map((m) => m.id), !!hostRow, !!modelHost, !!opts.onTakeover, modes && modes.map((m) => m.id)]);
    if (moreRow._ocSig !== settingsSig || (modelHost && modelHost._ocSig !== settingsSig)) {
        moreRow._ocSig = settingsSig;
        moreRow.textContent = '';
        const target = hostRow ? el(doc, 'div', 'oc-drawer-active') : moreRow;
        if (hostRow) moreRow.appendChild(target);
        if (modelHost) { modelHost._ocSig = settingsSig; modelHost.textContent = ''; }
        const modelTarget = modelHost ? el(doc, 'div', 'oc-drawer-active') : target;
        if (modelHost) modelHost.appendChild(modelTarget);
        target.appendChild(el(doc, 'span', 'oc-chip', `📁 ${chat.dir || ''}`));
        if (ocBackend && opts.model) modelTarget.appendChild(el(doc, 'span', 'oc-chip', String(opts.model).split('/').pop()));
        const s = chat.settings || {};
        if (chat.pinned) {
            if (bksAll.length) {
                const lab = el(doc, 'label', 'oc-chip', 'agent ');
                const sel = el(doc, 'select', null);
                // 12-08: the pinned chat's agents by what they are (opencode = the local model; it starts one if none is up)
                // a backend at its usage limit shows greyed with the time it resets (12-08); it cannot be picked
                const nm = (b) => `${b.id === 'opencode' ? 'Local model (opencode)' : b.id === 'agy' ? 'Gemini (agy)' : b.id === 'claude' ? 'Claude Code' : b.name}${b.limitText ? ` (\u23F1 limit until ${b.limitText})` : ''}`;
                // a switch waiting for the turn's end shows as the pick, marked (picking the current agent cancels it)
                const shown = chat.pendingBackend || chat.backend || 'opencode';
                for (const b of bksAll) { const o = el(doc, 'option', null, `${nm(b)}${chat.pendingBackend && b.id === chat.pendingBackend ? ' (after this turn)' : ''}`); o.value = b.id; if (b.limitText && b.id !== (chat.backend || 'opencode')) o.disabled = true; if (b.id === shown) o.selected = true; sel.appendChild(o); }
                sel.setAttribute('data-oc-backend', '');
                sel.onchange = () => opts.onBackend && opts.onBackend(sel.value);
                lab.appendChild(sel); modelTarget.appendChild(lab);
            }
            for (const c of chat.controls || []) {
                const isLocalCtrl = LOCAL_LAB_CONTROLS.has(c.key);
                if (isLocalCtrl && !ocBackend) continue;   // never show local-model/card controls when Gemini or Claude is selected
                const dest = isLocalCtrl ? modelTarget : target;
                const lab = el(doc, 'label', 'oc-chip', '');
                let input;
                if (c.type === 'info') { lab.textContent = `${c.label}: ${c.value}`; lab.setAttribute('data-oc-control', c.key); dest.appendChild(lab); continue; }
                if (c.type === 'checkbox') { input = el(doc, 'input', null); input.type = 'checkbox'; input.checked = !!c.value; input.onchange = () => opts.onControl && opts.onControl(c.key, input.checked); lab.appendChild(input); lab.appendChild(doc.createTextNode(` ${c.label}`)); }
                else { input = el(doc, 'select', null); for (const [v, t] of c.options || []) { const o = el(doc, 'option', null, t); o.value = v; if (String(v) === String(c.value)) o.selected = true; input.appendChild(o); } input.onchange = () => opts.onControl && opts.onControl(c.key, input.value); lab.appendChild(doc.createTextNode(`${c.label} `)); lab.appendChild(input); }
                input.setAttribute('data-oc-control', c.key);
                dest.appendChild(lab);
            }
        } else if (ocBackend) {
            target.appendChild(el(doc, 'span', 'oc-chip', `${s.driver ? 'task driver' : 'no task driver'} · ${s.permissions === 'ask' ? 'asks first' : 'allow all'}`));
        } else {
            target.appendChild(el(doc, 'span', 'oc-chip', s.permissions === 'ask' ? 'asks first' : 'allow all'));
        }
        // Backend-specific model picker for Claude Code and Gemini (agy), live from next message
        if (!ocBackend && bkModels.length && opts.onModel) {
            const lab = el(doc, 'label', 'oc-chip', 'model ');
            const sel = el(doc, 'select', null);
            const defName = curBackend === 'claude' ? 'Claude default' : 'Gemini default';
            const defOpt = el(doc, 'option', null, defName); defOpt.value = ''; if (!s.model) defOpt.selected = true; sel.appendChild(defOpt);
            let matched = !s.model;
            for (const m of bkModels) {
                const o = el(doc, 'option', null, m.label || m.id);
                o.value = m.id;
                if (s.model && s.model === m.id) { o.selected = true; matched = true; }
                sel.appendChild(o);
            }
            if (s.model && !matched) { const o = el(doc, 'option', null, s.model); o.value = s.model; o.selected = true; sel.appendChild(o); }
            sel.setAttribute('data-oc-model', '');
            sel.title = 'Model for this chat, applied from the next message';
            sel.onchange = () => opts.onModel(sel.value || null);
            lab.appendChild(sel); modelTarget.appendChild(lab);
        }
        if (ocBackend && opts.onTakeover && modelHost) {
            const tb = el(doc, 'button', 'oc-btn', 'Choose card(s) / lanes…');
            tb.type = 'button'; tb.setAttribute('data-oc-takeover', '');
            tb.onclick = opts.onTakeover;
            modelTarget.appendChild(tb);
        }
        // this browser is remembered for agent chats (12-09): forgetting it is one tap
        if (opts.onForgetDevice) {
            const fb = el(doc, 'button', 'oc-btn', 'Forget this device'); fb.type = 'button'; fb.setAttribute('data-oc-forget-device', '');
            fb.onclick = () => opts.onForgetDevice(fb);
            target.appendChild(fb);
        }
        // how the agent works in this chat (2026-12-08, the kit's interaction modes): a change applies from its next message
        if (modes) {
            const lab = el(doc, 'label', 'oc-chip', 'how it works ');
            const sel = el(doc, 'select', null);
            for (const m of modes) { const o = el(doc, 'option', null, `${m.label}${m.untested ? ' (untested)' : ''}`); o.value = m.id; if (m.id === s.mode) o.selected = true; sel.appendChild(o); }
            sel.setAttribute('data-oc-chat-mode', '');
            sel.title = 'from this chat\'s next message; plan first and interactive ask their questions in the chat';
            sel.onchange = () => opts.onMode && opts.onMode(sel.value);
            lab.appendChild(sel); target.appendChild(lab);
        }
        if (hostRow && (chat.pinned || modes || (!modelHost && !ocBackend && bkModels.length))) target.appendChild(el(doc, 'div', 'oc-note', 'Changes here apply at once, from the chat\'s next message: there is nothing to save.'));
        if (ctx) { const cc = el(doc, 'span', 'oc-chip', ctx); cc.title = ctxI.title; cc.setAttribute('data-oc-ctx', ''); modelTarget.appendChild(cc); }
    }

    // ---- the plan (2026-12-07, Kyle: "Todo list + task list in a fixed element that never scrolls out of view"): ONE
    // panel, sticky at the top of the chat column, for the task driver's tasks and opencode's todos. Folded it is one line:
    // the counts and the step under way; open, both lists (its own scroll when long). Open/closed is the reader's: kept
    // across redraws, told to opts.onPlanToggle (the page remembers it), opts.planOpen when it is first drawn.
    const tasks = (opts.tasks && opts.tasks.tasks) || [];
    const todos = (state && state.todos) || [];
    const diff = (state && state.diff) || [];
    if (planBox) {
        if (!planBox._ocInit) {
            planBox._ocInit = true;
            if (opts.planOpen) planBox.open = true;
            if (typeof planBox.addEventListener === 'function') planBox.addEventListener('toggle', () => { if (planBox._ocToggle) planBox._ocToggle(!!planBox.open); });
        }
        planBox._ocToggle = opts.onPlanToggle || null;
        const sig = JSON.stringify([tasks.map((t) => [t.title, t.status]), todos.map((t) => [t.content, t.status])]);
        if (planBox._ocSig !== sig) {
            planBox._ocSig = sig;
            planBox.hidden = !tasks.length && !todos.length;
            const now = (todos.find((t) => t.status === 'in_progress') || {}).content || (tasks.find((t) => t.status === 'open') || {}).title || '';
            const bits = ['plan'];
            if (tasks.length) bits.push(`tasks ${tasks.filter((t) => t.status === 'done').length}/${tasks.length}`);
            if (todos.length) bits.push(`todo ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`);
            if (now) bits.push(`now: ${now}`);
            const sm = planBox.querySelector('summary');
            sm.textContent = bits.join(' · ');
            sm.title = sm.textContent;
            const b = planBox.querySelector('.oc-plan-body');
            b.textContent = '';
            if (tasks.length) {
                b.appendChild(el(doc, 'div', 'oc-plan-head', 'task driver'));
                const ol = el(doc, 'ol', 'oc-list');
                for (const t of tasks) ol.appendChild(el(doc, 'li', null, `${t.status === 'done' ? '✓' : t.status === 'open' ? '•' : '–'} ${t.title}`));
                b.appendChild(ol);
            }
            if (todos.length) {
                b.appendChild(el(doc, 'div', 'oc-plan-head', 'todo'));
                const ul = el(doc, 'ul', 'oc-list');
                for (const t of todos) ul.appendChild(el(doc, 'li', null, `${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '•' : '·'} ${t.content}`));
                b.appendChild(ul);
            }
        }
    }
    // ---- side panels (files changed), reconciled by key so open folds stay open
    const sideSpecs = [];
    if (diff.length) {
        const sig = JSON.stringify(diff);
        const patch = (f) => {
            if (f._ocSig === sig) return;
            f._ocSig = sig;
            f.querySelector('summary').textContent = `files changed · ${diff.length}`;
            const b = f.querySelector('.oc-side-body');
            const openSub = new Set([...b.querySelectorAll('details[data-key]')].filter((d) => d.open).map((d) => d.dataset.key));
            b.textContent = '';
            for (const fi of diff) {
                const name = fi.file || fi.path || '?';
                b.appendChild(foldNode(doc, `diff:${name}`, `${name}  +${fi.additions || 0} -${fi.deletions || 0}`, (dd) => { if (fi.patch) dd.appendChild(patchNode(doc, fi.patch)); }, openSub.has(`diff:${name}`)));
            }
        };
        sideSpecs.push({
            key: 'diff', kind: 'side', patch,
            create: () => { const f = foldNode(doc, 'diff', '', () => {}); f.appendChild(el(doc, 'div', 'oc-side-body')); patch(f); return f; },
        });
    }
    reconcileList(side, sideSpecs);
    side.style.display = sideSpecs.length ? '' : 'none';

    // ---- transcript entries, reconciled in place
    const msgSpecs = [];
    if (opts.greeting) {
        const gText = String(opts.greeting);
        msgSpecs.push({
            key: 'greet', kind: 'greet',
            create: () => { const g = el(doc, 'div', 'oc-greet', gText); g.setAttribute('data-oc-greeting', ''); return g; },
            patch: (n) => { if (n.textContent !== gText) n.textContent = gText; },
        });
    }
    // THE HISTORY LOADING (2026-12-07, Kyle: after "hi admin." the chat looked stalled while the Lab manager's thread and
    // its event stream loaded): a line with a spinner until the first snapshot, the seconds after 3 s, an error line when
    // the stream fails or nothing arrives in 20 s (OcChat open() keeps opts.loading). In words for e-ink.
    const ld = opts.loading || null;
    if (ld) {
        const whose = chat.pinned ? `the ${chat.title || 'pinned chat'}'s history` : "this chat's history";
        const secs = Math.max(0, Math.floor((now - (ld.since || now)) / 1000));
        const text = ld.failed ? `could not load ${whose}: ${ld.failed}. Reload the page to try again.` : `loading ${whose}…${secs > 3 ? ` ${secs} s` : ''}`;
        const sig = `${ld.failed ? 'f' : 'l'}|${text}`;
        const build = (n) => {
            n.textContent = '';
            n.className = ld.failed ? 'oc-err' : 'oc-loading';
            if (!ld.failed) { const sp = el(doc, 'span', 'oc-spin'); sp.setAttribute('aria-hidden', 'true'); n.appendChild(sp); }
            n.appendChild(el(doc, 'span', null, text));
            n._ocSig = sig;
        };
        msgSpecs.push({
            key: 'loading', kind: 'loading',
            create: () => { const n = el(doc, 'div', 'oc-loading'); n.setAttribute('data-oc-loading', ''); n.setAttribute('role', 'status'); build(n); return n; },
            patch: (n) => { if (n._ocSig !== sig) build(n); },
        });
    }
    // THE MODEL AFTER A DASHBOARD RESTART (2026-12-07): the engine it ran is launched again; when that is under way or
    // could not happen, the chat says so -- with a one-click relaunch (POST /api/launch/resume, OcChat's opts.onRelaunch)
    const rs = opts.resume || null;
    if (rs && (rs.state === 'pending' || rs.state === 'starting' || rs.state === 'failed')) {
        const what = rs.model ? String(rs.model).split('/').pop() : 'the model';
        const text = rs.state === 'failed'
            ? `The model server (${what}) stopped when the dashboard restarted and could not be started again: ${rs.error || 'no reason given'}`
            : `The dashboard restarted: starting ${what} again${rs.cards ? ` on ${rs.cards}` : ''}…`;
        const canRelaunch = rs.state === 'failed' && rs.canRelaunch && opts.onRelaunch;
        const sig = `${rs.state}|${text}|${canRelaunch ? 1 : 0}`;
        const build = (n) => {
            n.textContent = '';
            if (rs.state !== 'failed') { const sp = el(doc, 'span', 'oc-spin'); sp.setAttribute('aria-hidden', 'true'); n.appendChild(sp); }
            n.appendChild(el(doc, 'span', null, text));
            if (canRelaunch) {
                const b = el(doc, 'button', 'oc-btn', 'Relaunch it'); b.type = 'button'; b.setAttribute('data-oc-relaunch', '');
                b.title = 'Start the same model again, on the same card, with the same settings';
                b.onclick = () => { b.disabled = true; b.textContent = 'Relaunching…'; opts.onRelaunch(); };
                n.appendChild(b);
            }
            n._ocSig = sig;
        };
        msgSpecs.push({
            key: 'resume', kind: 'resume',
            create: () => { const n = el(doc, 'div', 'oc-resume'); n.setAttribute('data-oc-resume', ''); n.setAttribute('role', 'status'); build(n); return n; },
            patch: (n) => { if (n._ocSig !== sig) build(n); },
        });
    }
    if (!entries.length && !ld) {
        msgSpecs.push({
            key: 'empty', kind: 'empty',
            create: () => el(doc, 'div', 'oc-note', 'Type a request: the agent works in this directory (reads, edits, runs commands).'),
        });
    }
    const waitId = ((state && state.permissions) || []).length ? ([...entries].reverse().find((x) => x.kind === 'tool' && x.status !== 'completed' && x.status !== 'error') || {}).id || null : null;
    // the newest entries only (a window per chat; "show earlier" grows it, keeping the reader's place)
    if (root._ocWinChat !== (chat.id || null)) { root._ocWinChat = chat.id || null; root._ocWin = TRANSCRIPT_WINDOW; }
    const win = D.transcriptWindow(entries, root._ocWin || TRANSCRIPT_WINDOW);
    if (win.hidden) {
        const label = `show ${Math.min(TRANSCRIPT_MORE, win.hidden)} earlier (${win.hidden.toLocaleString()} not shown)`;
        msgSpecs.push({
            key: 'earlier', kind: 'earlier',
            create: () => {
                const b = el(doc, 'button', 'oc-btn oc-earlier', label);
                b.type = 'button'; b.setAttribute('data-oc-earlier', '');
                b.addEventListener('click', () => {
                    root._ocWin = (root._ocWin || TRANSCRIPT_WINDOW) + TRANSCRIPT_MORE;
                    root._ocKeepBottom = (root.scrollHeight || 0) - (root.scrollTop || 0);   // the reader's place, from the bottom
                    if (opts.redraw) opts.redraw();
                });
                return b;
            },
            patch: (b) => { if (b.textContent !== label) b.textContent = label; },
        });
    }
    let lastAgent = null;
    const agentOf = (e) => (e.agent && !INTERNAL_MODES.has(e.agent) ? (AGENT_NAMES[e.agent] || e.agent) : who);
    // the live thinking block's speed (chars/s), per block, across renders: past reading speed it shows sentences
    if (!root._ocMeters) root._ocMeters = new Map();
    const meters = root._ocMeters;
    const liveIds = new Set();
    const first = entries.length - win.shown.length;
    for (let idx = first; idx < entries.length; idx += 1) {
        const e = entries[idx];
        if (e.kind === 'user') lastAgent = null;
        else if (['text', 'tool', 'reasoning'].includes(e.kind)) {
            const a = agentOf(e);
            if (a !== lastAgent) {
                const label = `— ${a} —`;
                msgSpecs.push({
                    key: `agent:${e.id}`, kind: 'agent',
                    create: () => { const n = el(doc, 'div', 'oc-note', label); n.setAttribute('data-oc-agent', ''); return n; },
                    patch: (n) => { if (n.textContent !== label) n.textContent = label; },
                });
                lastAgent = a;
            }
        }
        if (e.kind === 'tool') {
            // a run of calls by the same agent: one row of chips, keyed by its first call (it grows in place)
            const run = [];
            let j = idx;
            while (j < entries.length && entries[j].kind === 'tool' && agentOf(entries[j]) === agentOf(e)) run.push(entries[j++]);
            msgSpecs.push({
                key: `g:${e.id}`, kind: 'tools',
                create: () => { const g = el(doc, 'div', 'oc-tools'); g.setAttribute('data-oc-tools', ''); patchTools(doc, g, run, waitId, now); return g; },
                patch: (g) => patchTools(doc, g, run, waitId, now),
            });
            idx = j - 1;
            continue;
        }
        const live = busy && e.kind === 'reasoning' && !e.ended && idx === entries.length - 1;
        let mode = null, rate = 0;
        if (e.kind === 'reasoning') {
            if (live) {
                liveIds.add(e.id);
                if (!meters.has(e.id)) meters.set(e.id, L.rateMeter());
                const m = meters.get(e.id);
                m.push(e.text.length, now);
                rate = m.rate();
                mode = m.fast() ? 'flash' : 'tail';
            } else mode = 'frozen';
        }
        const eo = mode ? { ...opts, rate } : opts;
        const entryKind = e.kind === 'user' && e.details && e.details.length ? 'user-wake' : e.kind;
        msgSpecs.push({
            key: `e:${e.id}`, kind: entryKind,
            create: () => createEntryNode(doc, e, waitId, eo, mode || live, now),
            patch: (n) => patchEntryNode(doc, n, e, waitId, eo, mode || live, now),
        });
    }
    for (const id of [...meters.keys()]) if (!liveIds.has(id)) meters.delete(id);
    // the prompt being read (2026-12-07, Kyle: "prompt-processing progress shown like the transcript viewer"): the
    // caller's reading of the model server's progress lines (opts.prefill), as a bar with its words, last in the chat
    if (opts.prefill) {
        const pf = opts.prefill;
        msgSpecs.push({
            key: 'prefill', kind: 'prefill',
            create: () => { const n = L.prefillStrip(doc); L.paintPrefill(n, pf, pf.eta); return n; },
            patch: (n) => L.paintPrefill(n, pf, pf.eta),
        });
    }
    // Queued messages (2026-12-07, Kyle: "add the edit and delete for queued messages"): each with Edit (its text, before
    // it is delivered) and Delete (out of the queue), in words. opts.queueEdits (the caller's Map: id -> draft) keeps an
    // open edit through the redraws a running turn makes; the server answers 409 once the message went in.
    const edits = opts.queueEdits || null;
    for (let qi = 0; qi < (chat.queued || []).length; qi += 1) {
        const raw = chat.queued[qi];
        const q = typeof raw === 'string' ? { id: null, text: raw } : (raw || { id: null, text: '' });
        const qText = raw && raw.later ? `left for the next check-in (no test is paused for it): ${q.text}` : `queued: ${q.text}`;
        const canSendNow = !!(busy && opts.onStop);
        const canEdit = !!(q.id && edits && opts.onQueueEdit && opts.onQueueDelete);
        const editing = canEdit && edits.has(q.id);
        // an open edit is never rebuilt by a redraw (the turn ending, a token arriving): the text being typed keeps its caret
        const sig = editing ? `${q.id}|editing` : `${q.id}|${qText}|${canSendNow ? 1 : 0}|${canEdit ? 1 : 0}`;
        const button = (label, attr, title, onclick, cls = 'oc-btn') => { const b = el(doc, 'button', cls, label); b.type = 'button'; b.setAttribute(attr, ''); b.title = title; b.onclick = onclick; return b; };
        const buildQueued = (n) => {
            n.textContent = '';
            if (editing) {
                n.appendChild(el(doc, 'span', null, 'queued -- edit it before it is delivered:'));
                const ta = el(doc, 'textarea', null);
                ta.value = edits.get(q.id); ta.setAttribute('data-oc-queued-text', ''); ta.setAttribute('aria-label', 'Queued message');
                ta.oninput = () => edits.set(q.id, ta.value);
                n.appendChild(ta);
                n.appendChild(button('Save', 'data-oc-queued-save', 'Keep this text: it is what the agent gets', () => opts.onQueueEdit(q.id, ta.value)));
                n.appendChild(button('Cancel', 'data-oc-queued-cancel', 'Leave the message as it was', () => { edits.delete(q.id); if (opts.redraw) opts.redraw(); }));
            } else {
                n.appendChild(el(doc, 'span', null, qText));
                if (canEdit) {
                    n.appendChild(button('Edit', 'data-oc-queued-edit', 'Change this message before it is delivered', () => { edits.set(q.id, q.text); if (opts.redraw) opts.redraw(); }));
                    n.appendChild(button('Delete', 'data-oc-queued-delete', 'Take this message out of the queue: it is never sent', () => opts.onQueueDelete(q.id), 'oc-btn oc-danger'));
                }
                if (canSendNow) n.insertBefore(button('Send now', 'data-oc-send-now', 'Stop the current turn and send queued message(s) now', opts.onSendNow || opts.onStop, 'oc-btn oc-danger'), n.querySelector('button'));   // first, apart from Edit (12-09: a tap meant for it opened Edit)
            }
            n._ocSig = sig;
        };
        msgSpecs.push({
            key: `q:${q.id || `${qi}:${q.text}`}`, kind: 'queued',
            create: () => { const n = el(doc, 'div', 'oc-note oc-queued'); n.setAttribute('data-oc-queued', ''); buildQueued(n); return n; },
            patch: (n) => { if (n._ocSig !== sig) buildQueued(n); },
        });
    }
    reconcileList(msgs, msgSpecs);

    // ---- permissions, questions & errors
    const perms = (state && state.permissions) || [];
    const asks = (state && state.questions) || [];
    const permSig = JSON.stringify([perms.map((p) => [p.id, p.permission, p.patterns, p.metadata]), asks.map((q) => [q.id, q.expiresAt || 0, q.questions])]);
    if (permsBox._ocSig !== permSig) {
        permsBox._ocSig = permSig;
        permsBox.textContent = '';
        if (!permsBox._ocDrafts) permsBox._ocDrafts = new Map();
        for (const id of [...permsBox._ocDrafts.keys()]) if (!asks.some((q) => q.id === id)) permsBox._ocDrafts.delete(id);
        for (const q of asks) permsBox.appendChild(questionBox(doc, q, opts, permsBox._ocDrafts));
        for (const p of perms) {
            const box = el(doc, 'div', 'oc-perm');
            box.appendChild(el(doc, 'span', null, `Allow ${M.permissionLine(p)}?`));
            for (const [label, reply] of [['Allow once', 'once'], ['Always', 'always'], ['Deny', 'reject']]) {
                const b = el(doc, 'button', `oc-btn${reply === 'reject' ? ' oc-danger' : ''}`, label);
                b.type = 'button';
                b.onclick = () => opts.onReply && opts.onReply(p.id, reply);
                box.appendChild(b);
            }
            permsBox.appendChild(box);
        }
    }
    permsBox.style.display = perms.length || asks.length ? '' : 'none';

    const errLines = [];
    const errBk = AGENT_NAMES[(chat && chat.backend) || 'opencode'] || (chat && chat.backend) || 'opencode';
    if (state && state.error) errLines.push({ text: `${errBk}: ${state.error}`, raw: state.error });
    if (opts.error) errLines.push({ text: opts.error, raw: opts.error });
    const activeLim = chat && chat.limit && Number(chat.limit.until) > now ? chat.limit : null;
    const hasLimitErr = errLines.some((x) => isLimitError(x.raw));
    if (activeLim && !hasLimitErr) errLines.push({ text: '', raw: '', forceLimit: true });
    const errSig = JSON.stringify([errLines, activeLim ? [activeLim.until, activeLim.estimated] : null]);
    const renderErrInto = (box) => {
        box.textContent = '';
        for (const item of errLines) {
            const info = limitDetailsOf(item.raw, chat, now);
            if (info) box.appendChild(buildLimitBanner(doc, info, now));
            else box.appendChild(el(doc, 'div', 'oc-err', item.text));
        }
    };
    if (statusHost) {
        const eb = statusHost.querySelector('[data-oc-status-err]');
        if (eb) {
            if (eb._ocSig !== errSig) {
                eb._ocSig = errSig;
                if (errLines.length === 1 && !limitDetailsOf(errLines[0].raw, chat, now)) {
                    eb.className = 'oc-err';
                    eb.textContent = errLines[0].text;
                } else {
                    eb.className = '';
                    renderErrInto(eb);
                }
            }
            eb.style.display = errLines.length ? '' : 'none';
        }
        errsBox.style.display = 'none';
    } else {
        if (errsBox._ocSig !== errSig) {
            errsBox._ocSig = errSig;
            renderErrInto(errsBox);
        }
        errsBox.style.display = errLines.length ? '' : 'none';
    }

    if (root._ocKeepBottom != null && !shouldStick) {   // "show earlier": the same place on screen, earlier entries above it
        root.scrollTop = Math.max(0, (root.scrollHeight || 0) - root._ocKeepBottom);
        root._ocKeepBottom = null;
    } else if (shouldStick) {
        root._ocKeepBottom = null;
        root._ocProgScroll = true;
        if (typeof root.scrollTo === 'function') {
            try { root.scrollTo({ top: root.scrollHeight, behavior: 'instant' }); }
            catch { root.scrollTop = root.scrollHeight; }
        } else {
            root.scrollTop = root.scrollHeight;
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { root._ocProgScroll = false; });
        else root._ocProgScroll = false;
    }
}

// ---------------------------------------------------------------- the page (browser only)
/**
 * THE COMPOSER WITHOUT A MODEL SERVER (2026-12-04; Kyle was blocked: the Lab manager on Claude Code ticked, every card benchmarking, and the
 * chat said "Waiting for server..." -- he could not even type his first message). The composer waits for the dashboard's own model server only
 * when the message needs it. -> { backend, placeholder } when agent mode takes the next message on an agent that does not need it (Claude
 * Code, agy; opencode only with a model served: `model`), else null (script.js keeps today's behaviour). active: the open agent chat (its own
 * agent); else agent mode (`mode`), a new chat (`newChat`), set up here, the settings' agent ("auto"/none on a pinned chat: the pinned
 * chat's agent, GET /api/oc/status pinned[].backend, else Claude Code -- the lab manager's default).
 */
export function composerAgent({ mode = false, settings = {}, setup = {}, active = null, newChat = true, model = false } = {}) {
    const pins = (setup && setup.pinned) || [];
    if (active && active.chat) {
        const bk = active.chat.backend || 'opencode';
        // a pinned chat on local takes the message with no model up (12-08): it waits there while the lab borrows a card
        if (bk === 'opencode' && !model && !active.chat.pinned) return null;
        const pin = active.chat.pinned && pins.find((p) => p.key === active.chat.pinned);
        // TWO WAYS TO SEND (12-08, Kyle): on local with no model up, "Chat now" (Enter) takes a test's card at once; "Leave
        // for check-in" keeps the message for the next between-runs wake-up, pausing nothing
        if (bk === 'opencode' && !model) return { backend: bk, twoWay: true, placeholder: `Message the ${pin ? pin.title : 'agent'}: Enter = Chat now (takes a test's card at once); or Leave for check-in` };
        return { backend: bk, placeholder: `Message the ${pin ? pin.title : 'agent'}` };
    }
    if (!setup || setup.enabled === false || !mode || !newChat) return null;
    const st = settings || {};
    const pinKey = st.pinned || (st.labManager ? 'lab' : null);
    const pin = pinKey ? pins.find((p) => p.key === pinKey) : null;
    const bk = st.backend && st.backend !== 'auto' ? st.backend : pin ? (pin.backend || 'claude') : 'opencode';
    if (bk === 'opencode' && !model) return null;
    return { backend: bk, placeholder: `Message the ${pin ? pin.title : 'agent'}` };
}

function boot() {
    const doc = document;
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.appendChild(style);

    let cfg = null;
    let setup = { enabled: true, hint: null };   // GET /api/oc/status
    // SEVERAL CONVERSATIONS (2026-12-07, Kyle: "several concurrent conversations to switch between in the chat"): every agent
    // chat opened in this page session is a conversation kept here -- its state, its stream, its unread replies -- and the
    // switcher above the chat (#chat-switcher) moves between them and the web chat at once. The one on screen is `active`;
    // a busy one off screen keeps its stream (it goes on streaming), an idle one off screen closes it (a browser has few
    // connections per site) and is followed by the 5 s status poll, which reopens its stream when it starts working.
    const convs = new Map();   // chat id -> { chat, state, es, tasks, error, loading, greeting, unread, polledBusy }
    let active = null;         // the conversation on screen, or null (the web chat / a new chat)
    const MAX_BG_STREAMS = 2;
    let pending = false;
    const queueEdits = new Map();   // queued message id -> the text being edited (renderView opts.queueEdits)
    let resume = null;              // GET /api/launch/resume: the model the dashboard is bringing back after a restart
    let resumeTimer = null;
    const LOAD_GIVE_UP_MS = 20000;  // no first snapshot in this long: the loading line becomes an error line
    const unlockedPins = new Set();   // pinned chats unlocked in THIS page session via /api/oc/first
    const unlockedIds = new Set();    // agent chat ids unlocked in THIS page session via /api/oc/first
    const container = () => doc.getElementById('chat-container');
    const settings = () => ({ dir: '', ...lsGet(LS_SETTINGS, {}) });
    const thinking = () => { const v = (doc.getElementById('chat-thinking') || {}).value; return v || 'default'; };
    // the page's composer follows composerAgent (script.js ChatHost.syncComposer): after the status, a Save, a chat opened or left
    // the composer's thinking select follows the agent the next message goes to (thinkingChoices / agentBackend, 2026-12-04)
    const LS_THINK = 'occhat.thinking.';
    let pageThinking = null;   // the page's own list, for a plain chat: { html, value, label, title }
    let thinkingShown = null;  // what the select shows now: 'plain' | backend|levels
    let thinkingFor = 'plain'; // whose choice a change is saved as
    function syncThinking(override = null) {
        const sel = doc.getElementById('chat-thinking');
        if (!sel) return;
        const lab = sel.closest('label');
        const span = lab && lab.querySelector('span');
        if (!pageThinking) {
            pageThinking = { html: sel.innerHTML, value: sel.value, label: span ? span.textContent : 'Thinking', title: lab ? lab.title : '' };
            sel.addEventListener('change', () => lsSet(LS_THINK + thinkingFor, sel.value));
        }
        let bk = override && 'backend' in override ? override.backend : null;
        if (!(override && 'backend' in override)) {
            try {
                bk = agentBackend({ mode: !!lsGet(LS_MODE, false), settings: settings(), setup, active,
                    newChat: !!(window.ChatHost && window.ChatHost.isNewChat && window.ChatHost.isNewChat()) });
            } catch { bk = null; }
        }
        // Web-chat-only drawer fields (System prompt, Extra kwargs JSON) only apply to plain Web chat, not Agent/Lab modes
        for (const fid of ['system-prompt', 'chat-kwargs']) {
            const inp = doc.getElementById(fid);
            const fld = inp && inp.closest('.composer-drawer-field');
            if (fld) fld.hidden = !!bk;
        }
        const bks = (cfg && cfg.backends) || setup.backends || [];
        const modelId = override && 'model' in override ? override.model : (active && active.chat ? (active.chat.settings && active.chat.settings.model) || null : (settings().model || null));
        const bkModels = modelsForBackend(bk, bks);
        const modelSpec = modelId ? bkModels.find((m) => m.id === modelId) || null : null;
        const levels = bk === 'opencode' && cfg && Array.isArray(cfg.thinkLevels) ? cfg.thinkLevels : null;
        const effKey = modelSpec && Array.isArray(modelSpec.efforts) ? modelSpec.efforts.join(',') : '';
        const key = bk ? `${bk}|${(levels || []).join(',')}|${modelId || ''}|${effKey}` : 'plain';
        if (key === thinkingShown) return;
        thinkingShown = key;
        thinkingFor = bk ? `${bk}${modelId ? `.${modelId}` : ''}` : 'plain';
        const ch = thinkingChoices(bk, levels, modelSpec);
        if (!ch) {
            sel.innerHTML = pageThinking.html;
            if (span) span.textContent = pageThinking.label;
            if (lab) lab.title = pageThinking.title;
        } else {
            sel.replaceChildren(...ch.options.map((o) => { const op = doc.createElement('option'); op.value = o.value; op.textContent = o.label; return op; }));
            if (span) span.textContent = ch.label;
            if (lab) lab.title = ch.title;
        }
        const saved = lsGet(LS_THINK + thinkingFor, bk ? lsGet(LS_THINK + bk, null) : null);
        const def = ch ? ch.def : pageThinking.value;
        sel.value = saved != null && [...sel.options].some((o) => o.value === saved) ? saved : def;
    }
    let chipLabel = null;
    const isModelPopOpen = () => { const p = doc.getElementById('oc-model-pop'); return !!(p && !p.hidden); };
    function setModelPopOpen(open) {
        const p = open ? ensureModelPop().pop : doc.getElementById('oc-model-pop');
        if (!p) return;
        const want = !!open;
        if (want && window.ChatHost && typeof window.ChatHost.setDrawerOpen === 'function') {
            try { window.ChatHost.setDrawerOpen(false); } catch { /* ignore */ }
        }
        p.hidden = !want;
        const whoBtn = doc.querySelector('#composer-status-slot [data-oc-who]');
        if (whoBtn) whoBtn.setAttribute('aria-expanded', want ? 'true' : 'false');
        if (want) {
            if (active && active.chat) {
                renderActiveThinkingExtra();
            } else {
                fillNewModelPop();
            }
        }
    }
    function openLanesModal() {
        setModelPopOpen(false);
        const popEl = doc.getElementById('oc-pop'); if (popEl) popEl.classList.remove('oc-open');
        if (window.ChatHost && window.ChatHost.setDrawerOpen) window.ChatHost.setDrawerOpen(false);
        if (window.LaneEngines && typeof window.LaneEngines.openModal === 'function') window.LaneEngines.openModal();
        else { const le = doc.getElementById('lane-engines'); if (le && le.scrollIntoView) le.scrollIntoView({ block: 'start' }); }
    }
    function ensureModelPop() {
        let pop = doc.getElementById('oc-model-pop');
        if (pop) return { pop, host: doc.getElementById('oc-model-host'), extra: doc.getElementById('oc-model-extra') };
        const card = doc.getElementById('composer-card');
        if (!card) return { pop: null, host: null, extra: null };
        pop = el(doc, 'div', 'oc-model-pop');
        pop.id = 'oc-model-pop';
        pop.hidden = true;
        const head = el(doc, 'div', 'oc-model-pop-head');
        head.appendChild(el(doc, 'span', null, 'Model & cards'));
        const doneBtn = el(doc, 'button', 'oc-btn', 'Done');
        doneBtn.type = 'button';
        doneBtn.onclick = () => setModelPopOpen(false);
        head.appendChild(doneBtn);
        const host = el(doc, 'div', 'oc-model-pop-body');
        host.id = 'oc-model-host';
        const extra = el(doc, 'div', 'oc-model-pop-body');
        extra.id = 'oc-model-extra';
        pop.append(head, host, extra);
        const anchor = doc.getElementById('composer-status-slot');
        if (anchor && anchor.parentNode === card) card.insertBefore(pop, anchor);
        else card.appendChild(pop);
        if (!doc._ocModelPopWired && typeof doc.addEventListener === 'function') {
            doc._ocModelPopWired = true;
            doc.addEventListener('pointerdown', (ev) => {
                const p = doc.getElementById('oc-model-pop');
                if (!p || p.hidden) return;
                if (p.contains(ev.target)) return;
                if (ev.target && typeof ev.target.closest === 'function' && ev.target.closest('[data-oc-who]')) return;
                setModelPopOpen(false);
            });
            doc.addEventListener('keydown', (ev) => {
                if (ev.key !== 'Escape') return;
                const p = doc.getElementById('oc-model-pop');
                if (p && !p.hidden) { ev.preventDefault(); setModelPopOpen(false); }
            });
        }
        return { pop, host, extra };
    }
    function mountThinkingSelect(parent, bk, modelId) {
        if (!parent || !bk) return;
        const bks = (cfg && cfg.backends) || setup.backends || [];
        const bkModels = modelsForBackend(bk, bks);
        const modelSpec = modelId ? bkModels.find((m) => m.id === modelId) || null : null;
        const levels = bk === 'opencode' && cfg && Array.isArray(cfg.thinkLevels) ? cfg.thinkLevels : null;
        const ch = thinkingChoices(bk, levels, modelSpec);
        if (!ch) return;
        const key = `${bk}${modelId ? `.${modelId}` : ''}`;
        const saved = lsGet(LS_THINK + key, lsGet(LS_THINK + bk, null));
        const curVal = saved != null && ch.options.some((o) => o.value === saved) ? saved : ch.def;
        const lab = el(doc, 'label', 'oc-chip', `${ch.label} `);
        lab.title = ch.title || '';
        const sel = el(doc, 'select', null);
        sel.setAttribute('data-oc-model-thinking', '');
        for (const o of ch.options) {
            const op = doc.createElement('option');
            op.value = o.value; op.textContent = o.label;
            if (o.value === curVal) op.selected = true;
            sel.appendChild(op);
        }
        sel.onchange = () => {
            lsSet(LS_THINK + key, sel.value);
            const mainSel = doc.getElementById('chat-thinking');
            if (mainSel && [...mainSel.options].some((o) => o.value === sel.value)) mainSel.value = sel.value;
        };
        lab.appendChild(sel);
        parent.appendChild(lab);
    }
    function renderActiveThinkingExtra() {
        const extra = doc.getElementById('oc-model-extra');
        if (!extra) return;
        extra.textContent = '';
        if (!active || !active.chat) return;
        mountThinkingSelect(extra, active.chat.backend || 'opencode', (active.chat.settings && active.chat.settings.model) || null);
    }
    function buildOfferSection(offer, { bkId, lab, pinInfo, pinKey }) {
        offer.textContent = '';
        if (bkId !== 'opencode') return;
        offer.setAttribute('data-oc-offer', lab ? 'lab' : 'agent');
        const running = cfg && cfg.model ? String(cfg.model.model).split('/').pop() : null;
        offer.appendChild(el(doc, 'div', 'oc-note', lab ? 'Or, now:' : running ? `Model running: ${running}. Or:` : 'No model is running: the agent needs one.'));
        const lanesHere = !(window.LMDash && typeof window.LMDash.hasPlugin === 'function') || window.LMDash.hasPlugin('bench');
        if (lanesHere) {
            const take = el(doc, 'button', 'oc-btn', 'Choose card(s) / lanes…');
            take.type = 'button'; take.setAttribute('data-oc-takeover', '');
            take.title = 'Open the GPU cards & lanes modal: choose what card(s) to run on or take over a busy lane, then Use in Chat';
            take.onclick = openLanesModal;
            offer.appendChild(take);
        }
        const pickKey = `${LS_SETTINGS}.launch.${lab ? 'lab' : 'agent'}`;
        const def = lab ? (pinInfo && pinInfo.launchProfile) : setup.launch && setup.launch.profile;
        const pick = el(doc, 'select', null); pick.setAttribute('data-oc-launch', '');
        const go = el(doc, 'button', 'oc-btn', 'Launch'); go.type = 'button';
        const note = el(doc, 'div', 'oc-note', '');
        const lbl = el(doc, 'label', null); lbl.appendChild(el(doc, 'span', null, 'or launch')); lbl.appendChild(pick);
        offer.appendChild(lbl); offer.appendChild(go); offer.appendChild(note);
        if (lab) { lbl.style.display = 'none'; go.textContent = 'Load it now (pauses a running test for later)'; }
        const ramNote = () => {
            const need = setup.launch && setup.launch.ramGiB ? Number(setup.launch.ramGiB[pick.value]) : NaN;
            const free = setup.launch ? setup.launch.ramFreeGiB : null;
            note.textContent = Number.isFinite(need) && free != null ? `needs ~${need} GiB of RAM; ${free} GiB free now${need > free ? ': does NOT fit (stop something first)' : ''}` : '';
        };
        pick.onchange = ramNote;
        api('GET', '/api/launch/simple').then((j) => {
            const saved = (j && j.saved) || [];
            const want = lsGet(pickKey, null) || def;
            for (const x of saved) {
                const o = el(doc, 'option', null, `${x.name === def ? '(default) ' : ''}${x.name}${x.runnable ? '' : ` (${x.status}${x.reason ? `: ${x.reason}` : ''})`}`);
                o.value = x.name; o.disabled = !x.runnable; if (x.name === want) o.selected = true;
                pick.appendChild(o);
            }
            if (!saved.length) note.textContent = 'No saved launch profiles.';
            else ramNote();
        }).catch((e) => { note.textContent = `launch profiles: ${e.message}`; });
        go.onclick = async () => {
            const name = pick.value;
            if (lab) {
                lsSet(pickKey, name);
                note.textContent = 'asking for a card…';
                try { const r = await api('POST', '/api/lab-manager/local', {}); note.textContent = r && r.ok ? (r.note || 'the local model is starting') : `not started: ${(r && r.reason) || 'no answer'}`; }
                catch (e) { note.textContent = `not started: ${e.message}`; }
                return;
            }
            if (!name || !window.LaunchForm) { note.textContent = 'the launcher is not on this page'; return; }
            lsSet(pickKey, name);
            note.textContent = `starting ${name}…`;
            try { const r = await window.LaunchForm.startProfileAs(name, null, { fromChat: true }); note.textContent = r && r.ok === false ? `not started: ${r.error || r.status}` : `started ${name}: it loads in the background`; }
            catch (e) { note.textContent = `not started: ${e.message}`; }
        };
    }
    const newBackendOf = () => {
        const st = settings();
        const pins = pinsList();
        const pinKey = pins.length ? pins[0].key : null;
        const pinInfo = pinKey ? pins.find((x) => x.key === pinKey) || null : null;
        const labNow = currentMode() === 'lab';
        const bks = (cfg && cfg.backends) || setup.backends || [{ id: 'opencode', name: 'opencode', available: true }];
        const okAgent = (id) => !!id && id !== 'auto' && !!(bks.find((b) => b.id === id) || {}).available;
        const liveAgent = (pinInfo && pinInfo.backend) || 'opencode';
        return labNow ? (okAgent(st.backend) ? st.backend : okAgent(liveAgent) ? liveAgent : 'opencode') : (okAgent(st.backend) ? st.backend : 'opencode');
    };
    const newWhoText = () => {
        const st = settings();
        const bk = newBackendOf();
        const bks = (cfg && cfg.backends) || setup.backends || [];
        const savedModels = (st.modelsByBackend && typeof st.modelsByBackend === 'object') ? st.modelsByBackend : {};
        const modelId = bk !== 'opencode' ? (savedModels[bk] || st.model || null) : (cfg && cfg.model && cfg.model.model) || null;
        return whoOf({ backend: bk, settings: { model: modelId } }, bk === 'opencode' ? (cfg && cfg.model && cfg.model.model) : null, bks);
    };
    function fillNewModelPop() {
        const { host, extra } = ensureModelPop();
        if (!host) return;
        host._ocSig = null;
        host.textContent = '';
        if (extra) extra.textContent = '';
        if (active && active.chat) return;
        const m = currentMode();
        if (m === 'chat' || !setup.enabled) return;
        const d = { ...(((cfg || setup) && (cfg || setup).defaults) || {}), ...settings() };
        const labNow = m === 'lab';
        const pins = pinsList();
        const pinKey = pins.length ? pins[0].key : null;
        const pinInfo = pinKey ? pins.find((x) => x.key === pinKey) || null : null;
        const liveAgent = (pinInfo && pinInfo.backend) || 'opencode';
        const bks = (cfg && cfg.backends) || setup.backends || [{ id: 'opencode', name: 'opencode', available: true }];
        const bkNow = newBackendOf();
        const form = el(doc, 'div', 'oc-drawer-form');
        const row = (text, input, parent = form) => { const l = el(doc, 'label', null); l.appendChild(el(doc, 'span', null, text)); l.appendChild(input); parent.appendChild(l); return input; };
        const selEl = (opts, v) => { const s = el(doc, 'select', null); for (const [val, t] of opts) { const o = el(doc, 'option', null, t); o.value = val; if (String(v) === String(val)) o.selected = true; s.appendChild(o); } return s; };
        const bkLabel = (b) => {
            const what = labNow ? agentWords(b.id, pinInfo && pinInfo.launchProfile) : `${b.name}${b.id === 'opencode' ? ' (local model)' : ''}`;
            return `${what}${b.available ? '' : b.note ? ' (needs set-up)' : b.installed ? ` ${b.version || ''} (not in this version)` : ' (not installed)'}`;
        };
        const backend = row('Agent', selEl(bks.map((b) => [b.id, bkLabel(b)]), bkNow));
        backend.setAttribute('data-oc-backend', '');
        for (const o of backend.options) o.disabled = !(bks.find((b) => b.id === o.value) || {}).available;
        const modelSel = el(doc, 'select', null);
        modelSel.setAttribute('data-oc-model', '');
        const modelRow = el(doc, 'label', null);
        modelRow.append(el(doc, 'span', null, 'Model'), modelSel);
        form.appendChild(modelRow);
        const savedModels = (d.modelsByBackend && typeof d.modelsByBackend === 'object') ? { ...d.modelsByBackend } : {};
        if (d.model && d.backend && d.backend !== 'opencode' && !savedModels[d.backend]) savedModels[d.backend] = d.model;
        const localWrap = el(doc, 'div', 'oc-drawer-form');
        const localModelNote = el(doc, 'div', 'oc-note', cfg && cfg.model ? `Model: ${String(cfg.model.model).split('/').pop()} · ${cfg.model.ctx.toLocaleString()} tokens · compacts at window − reserve.` : `No model running${cfg && cfg.modelError ? ` (${cfg.modelError})` : ''}.`);
        const reserved = el(doc, 'input', null); reserved.type = 'number'; reserved.min = '0'; reserved.value = d.reserved || 22528;
        const win = el(doc, 'input', null); win.type = 'number'; win.min = '1024'; win.placeholder = cfg && cfg.model ? `server: ${cfg.model.ctx}` : 'server context'; win.value = d.window || '';
        const winRow = el(doc, 'label', null); winRow.append(el(doc, 'span', null, 'Window (blank = server)'), win);
        const resRow = el(doc, 'label', null); resRow.append(el(doc, 'span', null, 'Compaction reserve'), reserved);
        const offer = el(doc, 'div', 'oc-offer');
        localWrap.append(localModelNote);
        if (!labNow) localWrap.append(winRow, resRow);
        localWrap.append(offer);
        form.appendChild(localWrap);
        host.appendChild(form);
        const persistFromPop = () => {
            const isOc = backend.value === 'opencode';
            const pickedModel = !isOc ? (modelSel.value || null) : null;
            if (!isOc) savedModels[backend.value] = pickedModel || '';
            const cur = settings();
            lsSet(LS_SETTINGS, {
                ...cur,
                backend: labNow && backend.value === liveAgent ? 'auto' : backend.value,
                model: pickedModel,
                modelsByBackend: savedModels,
                pinned: labNow ? pinKey : null,
                reserved: parseInt(reserved.value, 10) || 22528,
                window: win.value ? parseInt(win.value, 10) : null,
            });
            syncComposer();
            syncDrawerPanel();
        };
        const syncPopFields = () => {
            const bkId = backend.value;
            const isOc = bkId === 'opencode';
            const list = modelsForBackend(bkId, bks);
            modelRow.style.display = list.length ? '' : 'none';
            modelSel.disabled = !list.length;
            modelSel.textContent = '';
            if (list.length) {
                const want = savedModels[bkId] || '';
                const defOpt = el(doc, 'option', null, bkId === 'claude' ? 'Claude default' : 'Gemini default');
                defOpt.value = ''; if (!want) defOpt.selected = true; modelSel.appendChild(defOpt);
                let matched = !want;
                for (const mo of list) {
                    const o = el(doc, 'option', null, mo.label || mo.id);
                    o.value = mo.id; if (want && want === mo.id) { o.selected = true; matched = true; }
                    modelSel.appendChild(o);
                }
                if (want && !matched) { const o = el(doc, 'option', null, want); o.value = want; o.selected = true; modelSel.appendChild(o); }
            }
            localWrap.style.display = isOc ? '' : 'none';
            if (isOc) buildOfferSection(offer, { bkId, lab: labNow, pinInfo, pinKey });
            else offer.textContent = '';
            if (extra) { extra.textContent = ''; mountThinkingSelect(extra, bkId, isOc ? null : (modelSel.value || null)); }
        };
        backend.onchange = () => { syncPopFields(); persistFromPop(); };
        modelSel.onchange = () => { if (extra) { extra.textContent = ''; mountThinkingSelect(extra, backend.value, modelSel.value || null); } persistFromPop(); };
        win.onchange = persistFromPop;
        reserved.onchange = persistFromPop;
        syncPopFields();
    }
    function syncNewChatStatus() {
        if (active && active.chat) return;
        const statusSlot = doc.getElementById('composer-status-slot');
        const modeSlot = doc.getElementById('composer-mode-slot');
        if (!statusSlot || !modeSlot) return;
        const m = currentMode();
        if (m === 'chat' || !setup.enabled) {
            statusSlot.hidden = true;
            statusSlot._ocNewWired = false;
            setModelPopOpen(false);
            return;
        }
        statusSlot._ocWired = false;
        if (!statusSlot._ocNewWired) {
            statusSlot._ocNewWired = true;
            statusSlot.textContent = '';
            const wc = el(doc, 'button', 'oc-chip oc-who-btn', '');
            wc.type = 'button'; wc.setAttribute('data-oc-who', '');
            wc.title = 'Choose model, agent backend, thinking effort, or cards';
            wc.onclick = () => setModelPopOpen(!isModelPopOpen());
            statusSlot.appendChild(wc);
        }
        statusSlot.hidden = false;
        const wc = statusSlot.querySelector('[data-oc-who]');
        if (wc) {
            const wantText = `answering: ${newWhoText()}`;
            if (wc.textContent !== wantText) wc.textContent = wantText;
            wc.setAttribute('aria-expanded', isModelPopOpen() ? 'true' : 'false');
        }
    }
    const syncComposer = () => {
        try { if (chipLabel) chipLabel(); } catch { /* the chip's own */ }
        try { syncNewChatStatus(); } catch { /* status keeps what it shows */ }
        try {
            const modeSlot = doc.getElementById('composer-mode-slot');
            const extras = doc.querySelector('.composer-drawer-extras');
            if (extras && modeSlot) extras.hidden = !!(active && active.chat) || currentMode() !== 'chat';
        } catch { /* ignore */ }
        try { if (window.ChatHost && typeof window.ChatHost.syncComposer === 'function') window.ChatHost.syncComposer(); } catch { /* the page's */ }
        try { syncThinking(); } catch { /* the select keeps what it shows */ }
    };

    async function api(method, url, body, { timeoutMs = 0 } = {}) {
        const ctl = timeoutMs && typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
        let r;
        try { r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', ...(ctl ? { signal: ctl.signal } : {}) }); }
        finally { if (timer) clearTimeout(timer); }
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        return j;
    }

    // The prompt being read (2026-12-07): the page's progress events (script.js, from the model server's log) while the open
    // chat's turn runs on the local model -- a bar with its words, like the transcript viewer's. Gone at the first token
    // (the 'gen' phase), when the reading is done, or when nothing came for 15 s.
    let lastProg = null, prefEta = null;
    if (window.LMDash && typeof window.LMDash.on === 'function') {
        window.LMDash.on('progress', (p) => {
            lastProg = p ? { ...p, at: Date.now() } : null;
            if (lastProg && lastProg.phase === 'prefill') prefEta = L.prefillEta(prefEta && prefEta.state, Number(lastProg.progress), lastProg.at);
            if (active && active.state && active.state.busy) draw();
        });
    }
    function prefillNow() {
        if (!active || !active.state || !active.state.busy || (active.chat.backend || 'opencode') !== 'opencode') return null;
        const p = lastProg;
        if (!p || p.phase !== 'prefill' || Date.now() - p.at > 15000 || !(Number(p.progress) < 1)) return null;
        return { progress: Number(p.progress), nTokens: Number(p.nTokens), tps: Number(p.tps), eta: prefEta ? prefEta.secs : null };
    }

    function draw() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            if (!active) return;
            const c = container();
            if (!c) return;
            const agentSlot = doc.getElementById('composer-agent-slot');
            const statusSlot = doc.getElementById('composer-status-slot');
            const hasModeSlot = !!doc.getElementById('composer-mode-slot');
            const mPop = hasModeSlot ? ensureModelPop() : { pop: null, host: null };
            const lanesHere = !(window.LMDash && typeof window.LMDash.hasPlugin === 'function') || window.LMDash.hasPlugin('bench');
            const conv = active;
            const cid = conv.chat.id;
            if (isModelPopOpen()) renderActiveThinkingExtra();
            renderView(c, conv.state, {
                chat: conv.chat, model: cfg && cfg.model && cfg.model.model, window: (conv.chat.settings && conv.chat.settings.window) || (cfg && cfg.model && cfg.model.ctx),
                tasks: conv.tasks, error: conv.error, greeting: conv.greeting || null, loading: conv.loading || null, prefill: prefillNow(),
                planOpen: !!lsGet('occhat.planOpen', false), onPlanToggle: (o) => lsSet('occhat.planOpen', !!o),
                resume, onRelaunch: relaunchModel,
                queueEdits, redraw: draw,
                runResults: conv.runs,
                onRun: (command, runKey) => runCodeBlock(conv, command, runKey),
                onRunDismiss: (runKey) => { conv.runs.delete(runKey); if (conv === active) draw(); },
                onSendOutput: (text) => {
                    const inp = doc.getElementById('user-prompt');
                    if (!inp) return;
                    inp.value = inp.value ? `${inp.value}\n\n${text}` : text;
                    if (window.ChatHost && typeof window.ChatHost.flushDraft === 'function') window.ChatHost.flushDraft();
                    try { inp.focus(); } catch { /* ignore */ }
                    syncComposer();
                },
                onQueueEdit: (qid, text) => queueOp({ id: qid, text }),
                onQueueDelete: (qid) => queueOp({ id: qid, delete: true }),
                settingsHost: agentSlot || null,
                statusHost: statusSlot || null,
                modelHost: mPop.host || null,
                modelOpen: isModelPopOpen(),
                onWhoClick: mPop.host ? () => setModelPopOpen(!isModelPopOpen()) : null,
                onTakeover: lanesHere ? openLanesModal : null,
                onStop: () => api('POST', `/api/oc/chats/${cid}/abort`).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                // a queued message's Send now (12-09): stop the running turn, saying why; the queued message(s) go next
                onSendNow: () => api('POST', `/api/oc/chats/${cid}/abort`, { sendNow: true }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onReply: (id, reply) => api('POST', `/api/oc/chats/${cid}/permission`, { requestId: id, reply }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onAnswer: (rq, answers) => api('POST', `/api/oc/chats/${cid}/question`, { requestId: rq, answers }).then(() => true, (e) => { conv.error = e.message; if (conv === active) draw(); return false; }),
                onDismiss: (rq) => api('POST', `/api/oc/chats/${cid}/question`, { requestId: rq, reject: true }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                backends: (cfg && cfg.backends) || setup.backends || [],
                onControl: (key, value) => api('POST', `/api/oc/chats/${cid}/control`, { key, value }).then((r) => { conv.chat = { ...conv.chat, ...r.chat }; conv.error = null; if (conv === active) draw(); }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                modes: (cfg && cfg.modes) || setup.modes || null,
                onMode: (mode) => api('POST', `/api/oc/chats/${cid}/settings`, { settings: { mode } }).then((r) => { conv.chat = { ...conv.chat, ...r.chat }; conv.error = null; if (conv === active) draw(); drawSwitcher(); }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onModel: (model) => api('POST', `/api/oc/chats/${cid}/settings`, { settings: { model: model || null } }).then((r) => { conv.chat = { ...conv.chat, ...r.chat }; conv.error = null; if (conv === active) { draw(); syncThinking(); chipLabel && chipLabel(); } }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onForgetDevice: (b) => api('POST', '/api/oc/device/forget', {}).then(() => { b.textContent = 'This device is forgotten'; b.disabled = true; }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onBackend: (backend) => api('POST', `/api/oc/chats/${cid}/backend`, { backend }).then((r) => { conv.chat = { ...conv.chat, ...r.chat }; conv.error = null; if (conv === active) { draw(); syncThinking(); chipLabel && chipLabel(); } }).catch((e) => { conv.error = e.message; if (conv === active) draw(); }),
                onClose: () => { api('DELETE', `/api/oc/chats/${cid}`).catch(() => {}); if (window.ChatHost) window.ChatHost.forgetOc(cid); drop(cid); if (conv === active) { OcChat.leave(); if (window.ChatHost) window.ChatHost.newChat(); } },
            });
            syncComposer();
        });
    }

    // A queued message's Edit / Delete (2026-12-07): the server's list comes back (and on the stream, lldash.queue); a message
    // that already went in answers 409 -- said in the chat, and its edit box closes.
    async function queueOp(body) {
        if (!active) return;
        const chatId = active.chat.id;
        try {
            const r = await api('POST', `/api/oc/chats/${chatId}/queue`, body);
            queueEdits.delete(body.id);
            if (active && active.chat.id === chatId) { active.chat = { ...active.chat, queued: r.queued || [] }; active.error = null; }
        } catch (e) {
            queueEdits.delete(body.id);
            if (active && active.chat.id === chatId) active.error = e.message;
        }
        draw();
    }

    // The model after a dashboard restart (2026-12-07): asked when a chat opens; followed every 3 s while it is coming back.
    async function loadResume() {
        try { resume = await api('GET', '/api/launch/resume'); } catch { resume = null; }
        clearTimeout(resumeTimer);
        if (resume && (resume.state === 'pending' || resume.state === 'starting')) resumeTimer = setTimeout(loadResume, 3000);
        else if (resume && resume.state === 'done' && active) loadConfig(active.chat.id).then(draw);
        draw();
    }
    async function relaunchModel() {
        try { await api('POST', '/api/launch/resume'); } catch (e) { if (active) active.error = `relaunch: ${e.message}`; }
        loadResume();
    }

    async function runCodeBlock(conv, command, runKey) {
        if (!conv || !conv.chat || !conv.chat.id || !command) return;
        const chatId = conv.chat.id;
        conv.runs.set(runKey, { status: 'running', command, startedAt: Date.now() });
        if (conv === active) draw();
        try {
            const r = await api('POST', `/api/oc/chats/${chatId}/exec`, { command });
            if (r && r.detached) {
                conv.runs.set(runKey, { status: 'detached', command, result: r, note: '↻ Restarting dashboard in background — waiting for server…' });
                if (conv === active) draw();
                waitForDashboardReload(conv, runKey);
                return;
            }
            conv.runs.set(runKey, { status: 'done', command, result: r });
        } catch (e) {
            conv.runs.set(runKey, { status: 'error', command, error: (e && e.message) || 'command failed' });
        }
        if (conv === active) draw();
    }
    function waitForDashboardReload(conv, runKey) {
        const started = Date.now();
        let sawDown = false;
        const poll = async () => {
            if (Date.now() - started > 30000) {
                const cur = conv.runs.get(runKey);
                if (cur && cur.status === 'detached') {
                    conv.runs.set(runKey, { ...cur, status: 'error', error: 'Timed out waiting for dashboard — refresh manually.' });
                    if (conv === active) draw();
                }
                return;
            }
            try {
                const r = await fetch('/api/oc/status', { cache: 'no-store', credentials: 'same-origin' });
                if (r.ok && (sawDown || Date.now() - started >= 2800)) {
                    const cur = conv.runs.get(runKey);
                    if (cur) conv.runs.set(runKey, { ...cur, note: '✓ Dashboard is back — reloading…' });
                    if (conv === active) draw();
                    setTimeout(() => { try { window.location.reload(); } catch { /* ignore */ } }, 400);
                    return;
                }
            } catch {
                sawDown = true;
            }
            setTimeout(poll, 1200);
        };
        setTimeout(poll, 1200);
    }

    // ---- conversations
    const chatTabShown = () => { const c = container(); return !!c && !(c.classList && c.classList.contains('hidden')); };
    const onScreen = (conv) => conv === active && chatTabShown() && !doc.hidden;
    function convOf(chat) {
        let conv = convs.get(chat.id);
        if (!conv) { conv = { chat: { ...chat }, state: null, es: null, tasks: null, error: null, loading: null, greeting: null, unread: 0, polledBusy: false, hasDone: false, runs: new Map() }; convs.set(chat.id, conv); }
        else if (chat.backend && !conv.chat.backend) conv.chat = { ...conv.chat, backend: chat.backend };
        return conv;
    }
    function drop(id) {
        const conv = convs.get(id);
        if (!conv) return;
        if (ssGetActive() === id) ssSetActive(null);
        disconnect(conv);
        convs.delete(id);
        drawSwitcher();
    }
    // a reply came while this conversation was off screen: one unread (the switcher's count; the Chat tab's badge -- E)
    function replied(conv) {
        if (onScreen(conv)) return;
        conv.unread += 1;
        try { window.dispatchEvent(new CustomEvent('lmdash:chat-reply', { detail: { id: conv.chat.id, title: conv.chat.title || '' } })); } catch { /* old browser */ }
    }
    function handleEvent(conv, e) {
        const wasBusy = !!(conv.state && conv.state.busy);
        if (e.type === 'lldash.snapshot') { conv.loading = null; conv.error = null; conv._streamLost = false; conv.state = e.state; conv.chat = { ...conv.chat, ...e.chat }; conv.polledBusy = false; if (window.ChatHost) window.ChatHost.updateOc(conv.chat.id, { title: e.chat.title, dir: e.chat.dir }); }
        else if (e.type === 'lldash.tasks') conv.tasks = { tasks: Array.isArray(e.tasks) ? e.tasks : [] };
        else if (e.type === 'lldash.sent') {
            conv.state = { ...M.noteSent(conv.state || M.initial(null), e.text), busy: true, ...(e.turn || {}) };
            const q = [...(conv.chat.queued || [])], i = q.findIndex((x) => (x && typeof x === 'object' ? x.text : x) === e.text);   // a queued message went in
            if (i >= 0) { q.splice(i, 1); conv.chat = { ...conv.chat, queued: q }; }
        } else if (e.type === 'lldash.automated') {
            if (conv.state && Array.isArray(e.details)) conv.state = { ...conv.state, details: { ...(conv.state.details || {}), [e.text]: e.details } };
            if (conv.state && e.turn) conv.state = { ...conv.state, ...e.turn };
        } else if (e.type === 'lldash.queued') conv.chat = { ...conv.chat, queued: [...(conv.chat.queued || []), e.id ? { id: e.id, text: e.text, ...(e.later ? { later: true } : {}) } : e.text] };
        else if (e.type === 'lldash.queue') {
            conv.chat = { ...conv.chat, queued: Array.isArray(e.queued) ? e.queued : [] };
            if (conv === active) for (const id of [...queueEdits.keys()]) if (!conv.chat.queued.some((x) => x && x.id === id)) queueEdits.delete(id);   // sent or removed meanwhile
        }
        else if (e.type === 'lldash.error') conv.error = e.error;
        else if (e.type === 'lldash.question') { if (conv.state) conv.state = { ...conv.state, questions: (conv.state.questions || []).map((q) => (q.id === e.id ? { ...q, expiresAt: e.expiresAt } : q)) }; }
        else if (e.type === 'lldash.settings') { conv.chat = { ...conv.chat, settings: e.settings }; drawSwitcher(); if (conv === active) syncThinking(); }   // its mode word / model
        else if (e.type === 'lldash.title') { conv.chat = { ...conv.chat, title: e.title }; if (window.ChatHost) window.ChatHost.updateOc(conv.chat.id, { title: e.title }); drawSwitcher(); }
        else if (e.type === 'lldash.controls') conv.chat = { ...conv.chat, controls: e.controls };
        else if (e.type === 'lldash.limit') {
            conv.chat = { ...conv.chat, limit: e.limit || null };
            if (conv === active) loadConfig(conv.chat.id).then(draw);
        }
        else if (e.type === 'lldash.progress') { if (conv.state) conv.state = { ...conv.state, progress: e.progress }; }
        else if (conv.state) conv.state = M.reduce(conv.state, e);
        const prevWord = conv._swWord;
        const nowBusy = !!(conv.state && conv.state.busy);
        const asks = !!(conv.state && (((conv.state.permissions || []).length) || ((conv.state.questions || []).length)));
        if (nowBusy) conv.hasDone = false;
        else if (wasBusy) conv.hasDone = true;
        else if (e.type === 'lldash.snapshot' && conv.state && (conv.state.messages || []).some((m) => m && m.info && m.info.role === 'assistant')) conv.hasDone = true;
        if (e.type !== 'lldash.snapshot' && wasBusy && !nowBusy) replied(conv);
        if (e.type === 'question.asked') replied(conv);   // it waits for Kyle: counted like a reply when he is elsewhere
        const nextWord = convWords(conv);
        conv._swWord = nextWord;
        if (wasBusy !== nowBusy || asks !== !!conv._asks || nextWord !== prevWord || e.type === 'lldash.snapshot' || e.type === 'lldash.progress') { conv._asks = asks; drawSwitcher(); if (!nowBusy) manageStreams(); }
        if (conv === active) draw();
    }
    function connect(conv) {
        if (conv.es) return;
        const es = new EventSource(`/api/oc/chats/${conv.chat.id}/events`);
        conv.es = es;
        es.onmessage = (m) => {
            if (conv.es !== es) return;
            let e;
            try { e = JSON.parse(m.data); } catch { return; }
            handleEvent(conv, e);
        };
        es.onerror = () => {
            if (conv.es !== es || es.readyState !== EventSource.CLOSED) return;
            conv.es = null;
            conv._streamLost = true;
            if (conv.loading) conv.loading = { ...conv.loading, failed: 'the dashboard closed the event stream' };
            conv.error = 'this opencode chat is not on the dashboard any more (Forget removes it from the list)';
            if (conv === active) {
                draw();
                const retryT = setTimeout(() => { if (conv === active && !conv.es) decorate(); }, 2000);
                if (retryT && retryT.unref) retryT.unref();
            }
            drawSwitcher();
        };
    }
    function disconnect(conv) { if (conv.es) { try { conv.es.close(); } catch { /* gone */ } conv.es = null; } }
    // which conversations keep a stream: the one on screen, and up to MAX_BG_STREAMS working ones
    function manageStreams() {
        let bg = 0;
        for (const conv of convs.values()) {
            const working = !!((conv.state && conv.state.busy) || conv.polledBusy);
            let want = conv === active;
            if (!want && working && bg < MAX_BG_STREAMS) { want = true; bg += 1; }
            if (want) connect(conv); else disconnect(conv);
        }
    }
    // the history loads (2026-12-07): a visible line until the first snapshot, an error line after 20 s or a closed stream
    function watchLoading(conv) {
        const tick = setInterval(() => {
            if (!conv.loading || conv.loading.failed || !convs.has(conv.chat.id)) { clearInterval(tick); return; }
            if (Date.now() - conv.loading.since >= LOAD_GIVE_UP_MS) conv.loading = { ...conv.loading, failed: `nothing arrived in ${LOAD_GIVE_UP_MS / 1000} s (the dashboard may be busy or restarting)` };
            if (conv === active) draw();
        }, 1000);
        if (tick && tick.unref) tick.unref();
    }
    function open(chat) {
        const conv = convOf(chat);
        if (active === conv) { draw(); return; }
        // the web chat's page is kept while an agent chat shows (a web reply still streaming goes on into it: ChatHost)
        if (!active && window.ChatHost && typeof window.ChatHost.parkWeb === 'function') { try { window.ChatHost.parkWeb(); } catch { /* the page's */ } }
        queueEdits.clear();
        active = conv;
        setModelPopOpen(false);
        ssSetActive(conv.chat.id);
        if (window.ChatHost && typeof window.ChatHost.syncDraft === 'function') window.ChatHost.syncDraft();
        conv.unread = 0;
        if (!conv.state && !conv.loading) { conv.loading = { since: Date.now(), failed: null }; watchLoading(conv); }
        const c = container();
        if (c) c._ocStickBottom = true;
        loadConfig(chat.id).then(draw);
        loadResume();
        manageStreams();
        drawSwitcher();
        draw();
    }

    // ---- the switcher (2026-12-07): above the chat, one tab per conversation -- the web chat and each agent chat of this page
    // session -- with its state in words (working, waiting for you, N new). Shown once there are two to switch between.
    let switcherEl = null;
    function ensureSwitcher() {
        if (switcherEl && switcherEl.isConnected !== false) return switcherEl;
        const c = container();
        if (!c || !c.parentNode) return null;
        switcherEl = doc.getElementById('chat-switcher');
        if (!switcherEl) {
            switcherEl = el(doc, 'nav', 'oc-switch');
            switcherEl.id = 'chat-switcher';
            switcherEl.setAttribute('aria-label', 'Conversations');
            switcherEl.setAttribute('role', 'tablist');
            c.parentNode.insertBefore(switcherEl, c);
            // it goes with the chat: shown and hidden with #chat-container (script.js's tabs)
            if (typeof MutationObserver === 'function') new MutationObserver(() => drawSwitcher()).observe(c, { attributes: true, attributeFilter: ['class'] });
        }
        return switcherEl;
    }
    const READ_TOOL_RE = /^(?:read|glob|grep|list|find|webfetch|websearch|view_file|find_by_name|grep_search)$/i;
    function convPhase(conv) {
        const st = conv.state;
        if (!st) return 'working';
        if (st.progress && st.progress.state === 'reading') return 'reading';
        const v = typeof M.view === 'function' ? M.view(st) : [];
        for (let i = v.length - 1; i >= 0; i -= 1) {
            const e = v[i];
            if (e.kind === 'user') break;
            if (e.kind === 'tool' && e.status !== 'completed' && e.status !== 'error') {
                return READ_TOOL_RE.test(e.tool || '') ? 'reading' : 'working';
            }
        }
        const last = v[v.length - 1];
        if (last && last.kind === 'compaction' && last.status === 'running') return 'reading';
        if (last && last.kind === 'reasoning' && !last.ended) return 'thinking';
        return 'working';
    }
    function backendBadge(chat) {
        const b = String((chat && (chat.backend || (chat.settings && chat.settings.backend))) || 'opencode').toLowerCase();
        if (b === 'agy' || b === 'gemini') return { ch: 'G', label: 'Gemini' };
        if (b === 'claude') return { ch: 'C', label: 'Claude' };
        return { ch: 'L', label: 'Local model' };
    }
    function convStatus(conv) {
        const st = conv.state || {};
        if ((st.permissions || []).length || (st.questions || []).length) return { status: 'asking', words: 'waiting', tip: 'waiting on you' };
        if (st.busy || conv.polledBusy) { const p = convPhase(conv); return { status: 'busy', words: p, tip: p }; }
        if (conv.unread) return { status: 'done', words: `${conv.unread} new`, tip: 'completed turn' };
        if (conv.hasDone || (st.messages || []).some((m) => m && m.info && m.info.role === 'assistant')) return { status: 'done', words: 'done', tip: 'completed turn' };
        return { status: 'idle', words: '', tip: '' };
    }
    function convWords(conv) { return convStatus(conv).words; }
    let switcherSig = null;
    let renamingId = null;   // chat id currently showing an inline rename input in the switcher
    // a chat's interaction mode in a word (2026-12-08): only where the kit's mode plugin gave it one
    const MODE_WORDS = { autonomous: 'autonomous', 'plan-first': 'plan first', interactive: 'interactive' };
    const modeWord = (chat) => (chat && chat.settings && MODE_WORDS[chat.settings.mode]) || null;
    async function commitRename(conv, raw) {
        renamingId = null;
        const next = String(raw || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
        const prev = String(conv.chat.title || '').trim();
        if (!next || next === prev) { drawSwitcher(); return; }
        conv.chat = { ...conv.chat, title: next };
        if (window.ChatHost) window.ChatHost.updateOc(conv.chat.id, { title: next });
        drawSwitcher();
        try {
            const r = await api('POST', `/api/oc/chats/${conv.chat.id}/rename`, { title: next });
            if (r && r.chat) {
                conv.chat = { ...conv.chat, ...r.chat };
                if (window.ChatHost) window.ChatHost.updateOc(conv.chat.id, { title: conv.chat.title });
            }
        } catch (e) {
            conv.chat = { ...conv.chat, title: prev };
            if (window.ChatHost) window.ChatHost.updateOc(conv.chat.id, { title: prev });
            conv.error = `rename: ${e.message}`;
            if (conv === active) draw();
        }
        drawSwitcher();
    }
    function drawSwitcher() {
        const sw = ensureSwitcher();
        if (!sw) return;
        const web = (window.ChatHost && typeof window.ChatHost.webState === 'function' && window.ChatHost.webState()) || { title: 'Chatbot', busy: false, unread: 0 };
        const webStatus = web.busy ? 'busy' : (web.unread || web.done) ? 'done' : 'idle';
        const webWords = web.busy ? (web.phase || 'working') : web.unread ? `${web.unread} new` : web.done ? 'done' : '';
        const webTab = { key: 'web', title: web.title || 'Chatbot', kind: 'L', kindTitle: 'Local model', status: webStatus, words: webWords, tip: web.busy ? webWords : webStatus === 'done' ? 'completed turn' : '', on: !active, busy: !!web.busy, done: webStatus === 'done', asks: false, pinned: false };
        const pinnedTabs = [];
        const otherTabs = [];
        for (const conv of convs.values()) {
            const t = chatLabel(conv.chat);   // a name, never a date (12-10)
            const st = convStatus(conv);
            const bk = backendBadge(conv.chat);
            const tab = { key: conv.chat.id, title: t, rawTitle: conv.chat.title || '', kind: bk.ch, kindTitle: bk.label, status: st.status, words: st.words, tip: st.tip, mode: conv.chat.pinned ? null : modeWord(conv.chat), on: conv === active, busy: st.status === 'busy', done: st.status === 'done', asks: st.status === 'asking', pinned: conv.chat.pinned || false };
            if (conv.chat.pinned) pinnedTabs.push(tab); else otherTabs.push(tab);
        }
        pinnedTabs.sort((a, b) => (a.pinned === 'lab' ? -1 : b.pinned === 'lab' ? 1 : 0));
        const showWeb = !active || !!(web.busy || web.unread || web.done || web.active !== false);
        const tabs = showWeb ? [...pinnedTabs, webTab, ...otherTabs] : [...pinnedTabs, ...otherTabs];
        const show = convs.size > 0 && chatTabShown();
        const sig = JSON.stringify([show, renamingId, tabs]);
        if (sig === switcherSig) return;
        switcherSig = sig;
        sw.hidden = !show;
        sw.textContent = '';
        if (!show) return;
        for (const t of tabs) {
            const canRename = !!(t.on && t.key !== 'web' && !t.pinned);
            if (canRename && renamingId === t.key) {
                const conv = convs.get(t.key);
                const box = el(doc, 'div', `oc-tab${t.pinned ? ' oc-tab-pinned' : ''} is-on${t.busy ? ' is-busy' : ''}${t.done ? ' is-done' : ''}${t.asks ? ' is-asking' : ''}`);
                box.setAttribute('data-conv', t.key);
                const d = el(doc, 'span', 'oc-tab-dot'); d.setAttribute('aria-hidden', 'true'); box.appendChild(d);
                if (t.kind) { const k = el(doc, 'span', 'oc-tab-kind', t.kind); k.title = t.kindTitle; box.appendChild(k); }
                const inp = el(doc, 'input', 'oc-tab-rename');
                inp.type = 'text';
                inp.maxLength = 80;
                inp.value = t.rawTitle || t.title;
                inp.setAttribute('data-oc-rename-input', '');
                inp.setAttribute('aria-label', 'Rename chat session');
                let done = false;
                const finish = (save) => {
                    if (done) return;
                    done = true;
                    if (save && conv) commitRename(conv, inp.value);
                    else { renamingId = null; drawSwitcher(); }
                };
                inp.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
                    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
                });
                inp.addEventListener('blur', () => finish(true));
                box.appendChild(inp);
                box.appendChild(el(doc, 'span', 'oc-tab-words', t.words || ''));
                sw.appendChild(box);
                setTimeout(() => { try { inp.focus(); inp.select(); } catch { /* ignore */ } }, 0);
                continue;
            }
            const b = el(doc, 'button', `oc-tab${t.pinned ? ' oc-tab-pinned' : ''}${t.on ? ' is-on' : ''}${t.busy ? ' is-busy' : ''}${t.done ? ' is-done' : ''}${t.asks ? ' is-asking' : ''}`);
            b.type = 'button';
            b.setAttribute('role', 'tab');
            b.setAttribute('aria-selected', t.on ? 'true' : 'false');
            b.setAttribute('data-conv', t.key);
            b.title = `${t.title} [${t.kindTitle}]${t.tip ? ` (${t.tip})` : ''}${canRename ? ' — click to rename' : ''}`;
            const d = el(doc, 'span', 'oc-tab-dot'); d.setAttribute('aria-hidden', 'true'); b.appendChild(d);
            if (t.kind) { const k = el(doc, 'span', 'oc-tab-kind', t.kind); k.setAttribute('aria-hidden', 'true'); b.appendChild(k); }
            b.appendChild(el(doc, 'span', 'oc-tab-title', t.title));
            if (canRename) { const ed = el(doc, 'span', 'oc-tab-edit', '✎'); ed.setAttribute('aria-hidden', 'true'); b.appendChild(ed); }
            b.appendChild(el(doc, 'span', 'oc-tab-words', t.words || ''));
            b.onclick = () => {
                if (t.key === 'web') { renamingId = null; if (active && window.ChatHost && typeof window.ChatHost.showWeb === 'function') window.ChatHost.showWeb(); return; }
                const conv = convs.get(t.key);
                if (!conv) return;
                if (canRename) { renamingId = t.key; drawSwitcher(); return; }
                renamingId = null;
                open(conv.chat);
            };
            sw.appendChild(b);
        }
        if (window.ChatHost && typeof window.ChatHost.newChat === 'function') {
            const addBtn = el(doc, 'button', 'oc-tab oc-tab-new', '+ New');
            addBtn.type = 'button';
            addBtn.setAttribute('data-oc-new-tab', '1');
            addBtn.title = 'Start a new chat tab';
            addBtn.onclick = () => {
                renamingId = null;
                if (active) OcChat.leave();
                window.ChatHost.newChat();
                const inp = doc.getElementById('user-prompt');
                if (inp && typeof inp.focus === 'function') try { inp.focus(); } catch { /* ignore */ }
            };
            sw.appendChild(addBtn);
        }
    }

    // The settings' data (defaults, allowed roots, the model, the agents) is an open chat's (GET /api/oc/chats/:id/config,
    // behind its cookie): nothing outside a chat says whether agent chats exist here. Before one, the page's own defaults.
    async function loadConfig(chatId) {
        if (!chatId) return cfg;
        try { cfg = await api('GET', `/api/oc/chats/${chatId}/config`); } catch { /* keep what we had */ }
        return cfg;
    }

    const pinsList = () => setup.pinned || (setup.labManager ? [{ key: 'lab', title: 'Lab manager' }] : []);
    function currentMode() {
        if (active && active.chat) return active.chat.pinned ? 'lab' : 'agent';
        if (!lsGet(LS_MODE, false)) return 'chat';
        const st = settings();
        return (st.pinned || st.labManager) ? 'lab' : 'agent';
    }
    function syncDrawerPanel() {
        const slot = doc.getElementById('composer-agent-slot');
        const drawer = doc.getElementById('composer-drawer');
        if (!slot) return;
        const foot = doc.getElementById('composer-drawer-foot');
        if (active && active.chat) {
            if (foot) foot.textContent = '';
            if (drawer && !drawer.hidden) draw();
            return;
        }
        slot._ocSig = null;
        if (!drawer || drawer.hidden) return;
        slot.textContent = '';
        if (foot) foot.textContent = '';
        if (!setup.enabled) {
            for (const line of setup.hint || ['Agent chats are not set up on this dashboard.']) slot.appendChild(el(doc, 'div', /^Steps|docs\//.test(line) ? 'oc-note' : null, line));
            return;
        }
        const form = el(doc, 'div', 'oc-drawer-form');
        fillPop(form, () => { if (chipLabel) chipLabel(); }, { inline: true });
        slot.appendChild(form);
    }

    // ---- the composer's mode toggle + settings (ternary toggle Chat | Agent | Lab manager on the real page;
    // falls back to #oc-chip + #oc-pop in minimal/test DOMs without #composer-mode-slot)
    function chip() {
        const modeSlot = doc.getElementById('composer-mode-slot');
        if (modeSlot) {
            // Always start a fresh page load on "Web chat" (Kyle 2026-12-06: default ternary toggle position),
            // even if a previous visit left occhat.mode=true / pinned=lab in localStorage.
            if (!modeSlot._ocInitDone) {
                modeSlot._ocInitDone = true;
                lsSet(LS_MODE, false);
            }
            const renderModeSeg = () => {
                const pins = pinsList();
                const pinKey = pins.length ? pins[0].key : 'lab';
                const hasLab = pins.length > 0 || currentMode() === 'lab';
                const cur = currentMode();
                modeSlot.textContent = '';
                const grp = el(doc, 'div', 'oc-seg');
                grp.setAttribute('role', 'radiogroup');
                grp.setAttribute('aria-label', 'Chat mode');
                grp.setAttribute('data-oc-mode-toggle', '');
                const choices = [['chat', 'Chatbot'], ['agent', 'Agent'], ...(hasLab ? [['lab', 'Lab']] : [])];
                for (const [val, txt] of choices) {
                    const btn = el(doc, 'button', `oc-seg-btn${cur === val ? ' is-on' : ''}`, txt);
                    btn.type = 'button';
                    btn.setAttribute('role', 'radio');
                    btn.setAttribute('aria-checked', cur === val ? 'true' : 'false');
                    btn.setAttribute('data-oc-mode', val);
                    if (val === 'lab') btn.title = 'Lab manager (one persistent thread)';
                    btn.onclick = () => {
                        const st = settings();
                        if (val === 'chat') {
                            lsSet(LS_MODE, false);
                            lsSet(LS_SETTINGS, { ...st, pinned: null, labManager: false });
                            if (active) { OcChat.leave(); if (window.ChatHost) window.ChatHost.newChat(); }
                        } else if (val === 'agent') {
                            lsSet(LS_MODE, true);
                            lsSet(LS_SETTINGS, { ...st, pinned: null, labManager: false, backend: st.backend === 'auto' ? 'opencode' : (st.backend || 'opencode') });
                            if (active && active.chat.pinned) { OcChat.leave(); if (window.ChatHost) window.ChatHost.newChat(); }
                        } else {
                            lsSet(LS_MODE, true);
                            lsSet(LS_SETTINGS, { ...st, pinned: pinKey, labManager: true, backend: st.backend === 'opencode' ? 'opencode' : 'auto' });
                            if (active && !active.chat.pinned) { OcChat.leave(); if (window.ChatHost) window.ChatHost.newChat(); }
                        }
                        renderModeSeg();
                        syncComposer();
                        syncDrawerPanel();
                    };
                    grp.appendChild(btn);
                }
                modeSlot.appendChild(grp);
            };
            renderModeSeg();
            chipLabel = renderModeSeg;
            return;
        }
        const thinkingLabel = doc.getElementById('chat-thinking') && doc.getElementById('chat-thinking').closest('label');
        if (!thinkingLabel || doc.getElementById('oc-chip')) return;
        const wrap = el(doc, 'span', null);
        wrap.style.position = 'relative';
        const b = el(doc, 'button', 'composer-chip', '');
        b.type = 'button'; b.id = 'oc-chip';
        b.title = 'Agent mode: new chats run as an opencode agent in a directory (settings here)';
        const pop = el(doc, 'div', 'oc-pop');
        pop.id = 'oc-pop';
        wrap.appendChild(b); wrap.appendChild(pop);
        thinkingLabel.parentNode.insertBefore(wrap, thinkingLabel);
        const label = () => {
            if (!setup.enabled) { b.textContent = 'agent · set up'; return; }
            // an agent chat open: the chip shows THAT chat (the server's state), and its settings live in the chat's strip
            // -- never a second agent picker that can disagree with it (12-04)
            if (active && active.chat && active.chat.id) { b.textContent = `agent · ${whoOf(active.chat, cfg && cfg.model && cfg.model.model, (cfg && cfg.backends) || setup.backends || [])}`; return; }
            const st = settings();
            const pin = st.pinned && (setup.pinned || []).find((p) => p.key === st.pinned);
            b.textContent = !lsGet(LS_MODE, false) ? 'agent · off' : pin ? `agent · ${pin.title.toLowerCase()} · ${st.backend || 'opencode'}` : `agent · ${st.backend || 'opencode'}${st.dir ? ` · ${st.dir.split('/').pop()}` : ''}`;
        };
        label();
        chipLabel = label;
        b.onclick = async () => {
            if (pop.classList.contains('oc-open')) { pop.classList.remove('oc-open'); return; }
            if (active && active.chat && active.chat.id) {   // the open chat's settings: the strip's fold
                const c = container(), d = c && c.querySelector('details[data-key="oc-settings"]');
                if (d) { d.open = !d.open; if (d.open) d.scrollIntoView({ block: 'nearest' }); }
                return;
            }
            if (!setup.enabled) {   // not set up on this machine: the steps, nothing else
                pop.textContent = '';
                for (const line of setup.hint || ['Agent chats are not set up on this dashboard.']) pop.appendChild(el(doc, 'div', /^Steps|docs\//.test(line) ? 'oc-note' : null, line));
                pop.classList.add('oc-open');
                return;
            }
            if (!cfg && active) await loadConfig(active.chat.id);
            fillPop(pop, label);
            pop.style.left = '0';
            pop.classList.add('oc-open');
            // Keep the settings popover inside the viewport horizontally (phones / narrow windows)
            if (typeof pop.getBoundingClientRect === 'function' && typeof window !== 'undefined' && window.innerWidth) {
                const r = pop.getBoundingClientRect();
                const pad = 12;
                if (r.right > window.innerWidth - pad) pop.style.left = `${Math.max(-r.left + pad, window.innerWidth - pad - r.right)}px`;
                else if (r.left < pad) pop.style.left = `${pad - r.left}px`;
            }
        };
        doc.addEventListener('click', (ev) => { if (!wrap.contains(ev.target)) pop.classList.remove('oc-open'); });
    }

    function fillPop(pop, label, { inline = false } = {}) {
        pop.textContent = '';
        const d = { ...(((cfg || setup) && (cfg || setup).defaults) || {}), ...settings() };
        const row = (text, input, parent = pop) => { const l = el(doc, 'label', null); l.appendChild(el(doc, 'span', null, text)); l.appendChild(input); parent.appendChild(l); return input; };
        const sel = (opts, v) => { const s = el(doc, 'select', null); for (const [val, t] of opts) { const o = el(doc, 'option', null, t); o.value = val; if (String(v) === String(val)) o.selected = true; s.appendChild(o); } return s; };
        const chk = (v) => { const i = el(doc, 'input', null); i.type = 'checkbox'; i.checked = !!v; return i; };
        // Ternary mode toggle: Chat | Agent | Lab manager (replaces the two separate checkboxes)
        const pins = pinsList();
        const pinKey = pins.length ? pins[0].key : null;
        const initMode = !lsGet(LS_MODE, false) ? 'chat' : (pinKey && (d.pinned === pinKey || (d.labManager && pinKey === 'lab'))) ? 'lab' : 'agent';
        const seg = el(doc, 'div', 'oc-seg');
        seg.setAttribute('role', 'radiogroup');
        seg.setAttribute('aria-label', 'Mode');
        const radioName = `oc-mode-${Math.random().toString(36).slice(2, 7)}`;
        const radios = {};
        const modeOpts = [['chat', 'Chatbot'], ['agent', 'Agent'], ...(pinKey ? [['lab', pins[0].title]] : [])];
        for (const [val, txt] of modeOpts) {
            const lb = el(doc, 'label', `oc-seg-btn${initMode === val ? ' is-on' : ''}`);
            const r = el(doc, 'input', null);
            r.type = 'radio'; r.name = radioName; r.value = val; r.checked = initMode === val;
            r.setAttribute('data-oc-mode', val);
            if (val === 'lab') r.setAttribute('data-oc-lab', '');
            lb.appendChild(r);
            lb.appendChild(doc.createTextNode(txt));
            seg.appendChild(lb);
            radios[val] = { input: r, label: lb };
        }
        const modeRow = el(doc, 'div', null);
        modeRow.style.display = 'flex'; modeRow.style.alignItems = 'center'; modeRow.style.justifyContent = 'space-between'; modeRow.style.gap = '8px'; modeRow.style.flexWrap = 'wrap';
        modeRow.appendChild(el(doc, 'span', null, 'Mode'));
        modeRow.appendChild(seg);
        if (!inline) pop.appendChild(modeRow);
        const labBox = radios.lab ? radios.lab.input : null;
        const selectedMode = () => (labBox && labBox.checked ? 'lab' : radios.agent.input.checked ? 'agent' : 'chat');
        const agentFields = el(doc, 'div', 'oc-drawer-form');
        pop.appendChild(agentFields);
        // in the cog menu the Save sits in the menu's own footer (sticky, always in view: 12-08, Kyle: "the save button isn't
        // visible" on a tablet); the popover fallback keeps it at the end of the form
        const footEl = inline ? doc.getElementById('composer-drawer-foot') : null;

        const bks = (cfg && cfg.backends) || setup.backends || [{ id: 'opencode', name: 'opencode', available: true }];
        // The lab manager's own agent is the one it is on NOW (the dashboard's status names it): the picker lists the real agents and
        // starts on that one -- no "auto" row (12-09, Kyle: "what does auto mean?"). Not picking another leaves the manager where it
        // is (kept as the old stored "auto", not sent); a pick that differs is sent and switches it. Saved values from before still work.
        const labNow = !!(labBox && labBox.checked);
        const pinInfo = pinKey ? pins.find((x) => x.key === pinKey) || null : null;
        const liveAgent = (pinInfo && pinInfo.backend) || 'opencode';
        if (footEl && inline) {
            const mNow = currentMode();
            if (mNow === 'lab') {
                agentFields.appendChild(el(doc, 'div', 'oc-note', 'Lab settings (yolo, Wake, schedule) appear here once Lab manager opens. Click answering above to switch model or agent.'));
                footEl.textContent = '';
                footEl.hidden = true;
                return;
            }
        }
        const bkLabel = (b) => {
            const what = labNow ? agentWords(b.id, pinInfo && pinInfo.launchProfile) : `${b.name}${b.id === 'opencode' ? ' (local model)' : ''}`;
            return `${what}${b.available ? '' : b.note ? ' (needs set-up)' : b.installed ? ` ${b.version || ''} (not in this version)` : ' (not installed)'}`;
        };
        const bkOpts = bks.map((b) => [b.id, bkLabel(b)]);
        const okAgent = (id) => !!id && id !== 'auto' && !!(bks.find((b) => b.id === id) || {}).available;
        const bkNow = labNow ? (okAgent(d.backend) ? d.backend : okAgent(liveAgent) ? liveAgent : 'opencode') : okAgent(d.backend) ? d.backend : 'opencode';
        const backend = row('Agent', sel(bkOpts, bkNow), agentFields);
        backend.setAttribute('data-oc-backend', '');
        for (const o of backend.options) o.disabled = !(bks.find((b) => b.id === o.value) || {}).available;
        if (!inline) for (const b of bks) if (b.note) agentFields.appendChild(el(doc, 'div', 'oc-note', `${b.name}: ${b.note}`));
        if (inline) { backend.closest('label').style.display = 'none'; }
        // Backend-specific model picker for Claude Code / Gemini (agy) — shown only in legacy #oc-pop fallback; inline uses answering popup
        const modelSel = el(doc, 'select', null);
        modelSel.setAttribute('data-oc-model', '');
        const modelRow = el(doc, 'label', null);
        modelRow.appendChild(el(doc, 'span', null, 'Model'));
        modelRow.appendChild(modelSel);
        agentFields.appendChild(modelRow);
        const savedModels = (d.modelsByBackend && typeof d.modelsByBackend === 'object') ? { ...d.modelsByBackend } : {};
        if (d.model && d.backend && d.backend !== 'opencode' && !savedModels[d.backend]) savedModels[d.backend] = d.model;
        const fillModelOptions = () => {
            if (inline) { modelRow.style.display = 'none'; modelSel.disabled = true; return; }
            const bkId = backend.value;
            const list = modelsForBackend(bkId, bks);
            modelRow.style.display = list.length ? '' : 'none';
            modelSel.disabled = !list.length;
            modelSel.textContent = '';
            if (!list.length) return;
            const defName = bkId === 'claude' ? 'Claude default' : 'Gemini default';
            const want = savedModels[bkId] || '';
            const defOpt = el(doc, 'option', null, defName); defOpt.value = ''; if (!want) defOpt.selected = true; modelSel.appendChild(defOpt);
            let matched = !want;
            for (const m of list) {
                const o = el(doc, 'option', null, m.label || m.id);
                o.value = m.id;
                if (want && want === m.id) { o.selected = true; matched = true; }
                modelSel.appendChild(o);
            }
            if (want && !matched) { const o = el(doc, 'option', null, want); o.value = want; o.selected = true; modelSel.appendChild(o); }
        };
        const dir = el(doc, 'input', null); dir.type = 'text'; dir.value = d.dir || ''; dir.placeholder = (cfg && cfg.roots && cfg.roots[0]) ? `${cfg.roots[0]}/…` : '/path/to/project';
        const dl = el(doc, 'datalist', null); dl.id = 'oc-dirs';
        for (const x of lsGet(LS_DIRS, [])) { const o = el(doc, 'option', null); o.value = x; dl.appendChild(o); }
        dir.setAttribute('list', 'oc-dirs');
        const dirWrap = el(doc, 'div', 'oc-drawer-form');
        agentFields.appendChild(dirWrap);
        row('Directory', dir, dirWrap); dirWrap.appendChild(dl);
        const perms = row('Permissions', sel([['allow', 'allow everything'], ['ask', 'ask before edits / commands']], d.permissions || 'allow'), dirWrap);
        // opencode-only settings container: hidden whenever Claude Code or Gemini (agy) is selected
        const ocOnlyWrap = el(doc, 'div', 'oc-drawer-form');
        ocOnlyWrap.setAttribute('data-oc-only', '');
        dirWrap.appendChild(ocOnlyWrap);
        const info = cfg || setup;   // an open chat's config, else the dashboard's set-up answer (its defaults and labels)
        const driver = row(info.driver ? `Task driver (${info.driver})` : 'Task driver (none configured)', chk(d.driver === true), ocOnlyWrap);
        const prompt = row(info.prompt ? `System prompt (${info.prompt})` : 'System prompt (none configured)', chk(d.prompt === true), ocOnlyWrap);
        if (!info.driver) driver.disabled = true;
        if (!info.prompt) prompt.disabled = true;
        const docs = row('Offline docs (webfetch says offline)', chk(!!d.docs), ocOnlyWrap);
        const agent = row('opencode agent', sel([['build', 'build'], ['plan', 'plan (read-only)']], d.agent || 'build'), ocOnlyWrap);
        // the interaction modes (2026-12-08, the 8 GB kit's plugin; the server lists them only where it is named): how the
        // agent works with you -- interactive and plan first ask their questions in the chat, autonomous never does
        const modes = Array.isArray(info.modes) && info.modes.length ? info.modes : null;
        let modeSel = null;
        if (modes) {
            modeSel = row('How the agent works', sel(modes.map((x) => [x.id, `${x.label}${x.untested ? ' (untested)' : ''}`]), d.mode || (info.defaults && info.defaults.mode) || 'autonomous'), ocOnlyWrap);
            modeSel.setAttribute('data-oc-imode', '');
            const modeNote = el(doc, 'div', 'oc-note', '');
            const sayMode = () => { const x = modes.find((y) => y.id === modeSel.value); modeNote.textContent = x ? `${x.note}${x.id === 'autonomous' ? '' : '; its questions come up in the chat'}` : ''; };
            modeSel.addEventListener('change', sayMode);
            sayMode();
            ocOnlyWrap.appendChild(modeNote);
        }
        const reserved = el(doc, 'input', null); reserved.type = 'number'; reserved.min = '0'; reserved.value = d.reserved || 22528;
        const win = el(doc, 'input', null); win.type = 'number'; win.min = '1024'; win.placeholder = cfg && cfg.model ? `server: ${cfg.model.ctx}` : 'server context'; win.value = d.window || '';
        if (!inline) { row('Compaction reserve', reserved, ocOnlyWrap); row('Window (blank = server)', win, ocOnlyWrap); }
        const own = [dir, perms, driver, prompt, docs, agent, reserved, win, ...(modeSel ? [modeSel] : [])];
        const was = own.map((x) => x.disabled);
        const localModelNote = el(doc, 'div', 'oc-note', cfg && cfg.model ? `Model: ${String(cfg.model.model).split('/').pop()} · ${cfg.model.ctx.toLocaleString()} tokens · compacts at window − reserve. Thinking: the Thinking select in this menu, per message.` : labNow ? 'Thinking: the Thinking select in this menu, per message.' : `No model running${cfg && cfg.modelError ? ` (${cfg.modelError})` : ''}.`);
        const syncBackendFields = () => {
            const m = selectedMode();
            const curBk = inline ? newBackendOf() : backend.value;
            const isOc = curBk === 'opencode';
            fillModelOptions();
            ocOnlyWrap.style.display = isOc ? '' : 'none';
            localModelNote.style.display = !inline && isOc ? '' : 'none';
            if (inline) {
                const effBk = m === 'chat' ? null : curBk;
                syncThinking({ backend: effBk, model: isOc ? null : (settings().model || null) });
            }
        };
        const syncModeUI = (changedByUser) => {
            const m = selectedMode();
            for (const [k, obj] of Object.entries(radios)) obj.label.classList.toggle('is-on', k === m);
            const isLab = m === 'lab';
            own.forEach((x, i) => { x.disabled = isLab || was[i]; });
            if (inline) {
                agentFields.style.display = m === 'chat' ? 'none' : '';
                dirWrap.style.display = isLab ? 'none' : '';
                if (footEl) footEl.hidden = m === 'chat';   // nothing to save in a plain web chat
            }
            if (isLab && changedByUser) {
                const a = [...backend.options].find((o) => o.value === liveAgent && !o.disabled);   // the agent in charge now
                if (a) a.selected = true;
            }
            syncBackendFields();
            if (typeof drawOffer === 'function') drawOffer();
        };
        for (const obj of Object.values(radios)) obj.input.onchange = () => syncModeUI(true);
        modelSel.addEventListener('change', () => {
            savedModels[backend.value] = modelSel.value || '';
            if (inline) syncThinking({ backend: selectedMode() === 'chat' ? null : backend.value, model: modelSel.value || null });
        });
        const modelUp = !!(cfg && cfg.model) || !!(window.ChatHost && typeof window.ChatHost.isModelLoaded === 'function' && window.ChatHost.isModelLoaded());
        const lmName = agentWords('opencode', pinInfo && pinInfo.launchProfile);
        const labNote = () => (liveAgent === 'opencode'
            ? (modelUp ? `${lmName} is loaded and in charge.` : `${lmName} not loaded: it loads at the next check-in, or when you press Chat now.`)
            : `${agentWords(liveAgent)} is in charge: no local model is needed.`);
        if (!inline) {
            if (labNow) agentFields.appendChild(el(doc, 'div', 'oc-note', labNote()));
            agentFields.appendChild(localModelNote);
        }
        if (cfg && cfg.roots) agentFields.appendChild(el(doc, 'div', 'oc-note', `Directories under: ${cfg.roots.join(', ')}`));
        const offer = el(doc, 'div', 'oc-offer');
        if (!inline) agentFields.appendChild(offer);
        const drawOffer = () => {
            if (inline) return;
            buildOfferSection(offer, { bkId: backend.value, lab: selectedMode() === 'lab', pinInfo, pinKey });
        };
        backend.addEventListener('change', () => { syncBackendFields(); drawOffer(); });
        syncModeUI(!(d.pinned && d.backend));
        const save = el(doc, 'button', 'oc-btn', active ? 'Save (this chat: from its next message)' : 'Save');
        save.type = 'button'; save.setAttribute('data-oc-save', '');
        save.onclick = async () => {
            const m = selectedMode();
            const cur = settings();
            const isOc = inline ? newBackendOf() === 'opencode' : backend.value === 'opencode';
            const pickedModel = inline ? (cur.model || null) : (!isOc ? (modelSel.value || null) : null);
            if (!inline && !isOc) savedModels[backend.value] = pickedModel || '';
            const s = inline
                ? { ...cur, dir: dir.value.trim(), permissions: perms.value, driver: driver.checked, prompt: prompt.checked, docs: docs.checked, agent: agent.value, pinned: m === 'lab' ? pinKey : null, ...(modeSel ? { mode: modeSel.value } : {}) }
                : { dir: dir.value.trim(), permissions: perms.value, driver: driver.checked, prompt: prompt.checked, docs: docs.checked, agent: agent.value, reserved: parseInt(reserved.value, 10) || 22528, window: win.value ? parseInt(win.value, 10) : null, backend: m === 'lab' && backend.value === liveAgent ? 'auto' : backend.value, model: pickedModel, modelsByBackend: savedModels, pinned: m === 'lab' ? pinKey : null, ...(modeSel ? { mode: modeSel.value } : {}) };
            lsSet(LS_SETTINGS, s);
            lsSet(LS_MODE, m !== 'chat');
            if (s.dir) lsSet(LS_DIRS, [s.dir, ...lsGet(LS_DIRS, []).filter((x) => x !== s.dir)].slice(0, 10));
            if (active) {
                const { dir: _d, modelsByBackend: _mb, ...rest } = s;
                try { const r = await api('POST', `/api/oc/chats/${active.chat.id}/settings`, { settings: rest }); active.chat = { ...active.chat, ...r.chat }; draw(); } catch (e) { active.error = e.message; draw(); }
            }
            label();
            syncComposer();
            pop.classList.remove('oc-open');
            if (inline && window.ChatHost && window.ChatHost.setDrawerOpen) window.ChatHost.setDrawerOpen(false);
        };
        if (footEl) { footEl.textContent = ''; footEl.appendChild(save); footEl.hidden = selectedMode() === 'chat'; }
        else agentFields.appendChild(save);
    }

    // Pinned chats (the lab manager) must NOT appear in chat history before passing the gate in this page session
    // (Kyle 2026-12-06): only after entering the passphrase in a new chat does the current chat turn into the Lab manager.
    function pinnedEntry() {
        const list = doc.getElementById('history-list');
        if (!list) return;
        for (const elNode of [...list.querySelectorAll('[data-oc-pinned]')]) {
            const key = elNode.getAttribute('data-oc-pinned');
            if (!unlockedPins.has(key)) (elNode.parentNode || elNode).remove();
        }
    }

    async function decorate() {
        pinnedEntry();
        const heads = [...doc.querySelectorAll('[data-oc-id]')];
        // the conversations without a stream (idle, off screen): does one work now? then its stream opens (2026-12-07)
        const quiet = [...convs.values()].filter((c) => !c.es).map((c) => c.chat.id);
        const ids = [...new Set([...heads.map((h) => h.dataset.ocId), ...quiet])];
        if (!ids.length || doc.hidden) return;
        let st;
        try { st = await api('POST', '/api/oc/chats/status', { ids }); } catch { return; }
        const by = new Map((st.chats || []).map((c) => [c.id, c]));
        let moved = false;
        for (const id of quiet) {
            const conv = convs.get(id), c = by.get(id);
            if (!conv || !c || conv.es) continue;
            if (conv === active && conv._streamLost) {
                conv._streamLost = false;
                conv.error = null;
                if (conv.loading) conv.loading = { since: Date.now(), failed: null };
                conv.polledBusy = !!c.busy;
                moved = true;
                continue;
            }
            if (conv.polledBusy === !!c.busy) continue;
            conv.polledBusy = !!c.busy;
            moved = true;
        }
        for (const h of heads) {
            const id = h.dataset.ocId;
            const c = by.get(id);
            if (c && c.busy && unlockedIds.has(id) && !convs.has(id)) {
                const conv = convOf({ id: c.id, dir: c.dir, title: c.title, ...(c.backend ? { backend: c.backend } : {}), settings: c.settings || {}, ...(c.pinned ? { pinned: c.pinned } : {}) });
                conv.polledBusy = true;
                moved = true;
            }
            const s = h.querySelector('[data-oc-status]');
            const hasDraft = !!(globalThis.ComposerDraft && globalThis.ComposerDraft.has(`oc:${id}`));
            if (s) s.textContent = `${!c ? 'gone' : c.busy ? '● working' : 'agent'}${hasDraft ? ' · draft' : ''}`;
        }
        if (moved) { manageStreams(); drawSwitcher(); }
    }
    const tickTimer = setInterval(() => {
        if (!active || doc.hidden) return;
        const c = container(); if (c) tickTimes(c);
        const s = doc.getElementById('composer-status-slot'); if (s && !s.hidden) tickTimes(s);
    }, 1000);
    if (tickTimer && tickTimer.unref) tickTimer.unref();
    if (tickTimer && tickTimer.unref) tickTimer.unref();
    const decorateTimer = setInterval(decorate, 5000);
    if (decorateTimer && decorateTimer.unref) decorateTimer.unref();

    const OcChat = {
        // the composer's Stop (12-04, Kyle: "I need a stop/interrupt functionality here"): Send turns into Stop while the
        // open agent chat works, Esc stops too; interrupt = "Send now": the running turn is stopped first
        busy: () => !!(active && active.state && active.state.busy),
        stop() { if (active) api('POST', `/api/oc/chats/${active.chat.id}/abort`).catch((e) => { active.error = e.message; draw(); }); },
        async beforeSend(text, { images = null, interrupt = false, later = false } = {}) {
            if (active) {
                active.error = null;
                // the composer's attached pictures go along (12-04: a Claude chat reads them); later: "Leave for check-in"
                try { await api('POST', `/api/oc/chats/${active.chat.id}/prompt`, { text, variant: thinking(), ...(Array.isArray(images) && images.length ? { images } : {}), ...(interrupt ? { interrupt: true } : {}), ...(later ? { later: true } : {}) }); }
                catch (e) {
                    active.error = e.message;
                    const inp = doc.getElementById('user-prompt');
                    if (inp && !inp.value) {
                        inp.value = text;
                        if (window.ChatHost && typeof window.ChatHost.flushDraft === 'function') window.ChatHost.flushDraft();
                    }
                    draw();
                }
                return true;
            }
            const host = window.ChatHost;
            if (!setup.enabled || !lsGet(LS_MODE, false) || !host || !host.isNewChat()) return false;
            const { dir: dir0, labManager, pinned, modelsByBackend, ...rest0 } = settings();
            const pinKey = pinned || (labManager ? 'lab' : null);
            const lab = !!(pinKey && (setup.pinned || []).some((p) => p.key === pinKey));
            const { backend: bk, ...rest } = rest0;
            const dir = lab ? undefined : dir0;
            if (lab) rest.pinned = pinKey;
            if (bk && bk !== 'opencode' && bk !== 'auto') rest.backend = bk;
            else if (lab && bk === 'opencode') rest.backend = 'opencode';
            const effBk = bk && bk !== 'auto' ? bk : (lab ? (((setup.pinned || []).find((p) => p.key === pinKey) || {}).backend || 'opencode') : 'opencode');
            if (effBk === 'opencode') delete rest.model;
            else if (!rest.model && modelsByBackend && modelsByBackend[effBk]) rest.model = modelsByBackend[effBk];
            let r, noAnswer = false;
            // a dashboard that does not answer at all (12-09: it was frozen for 20 minutes and the message simply vanished) says
            // so after 25 s -- the same words for any first message, so they tell nothing about what the message was
            const firstVariant = thinking();
            try { r = await api('POST', '/api/oc/first', { text, ...(firstVariant && firstVariant !== 'default' ? { variant: firstVariant } : {}), settings: { dir, ...rest } }, { timeoutMs: 25000 }); } catch (e) { r = null; noAnswer = !!(e && e.name === 'AbortError'); }
            if (r && r.plain === true) return false;
            if (!r || !r.opencode) {
                if (noAnswer) { const c = container(); if (c) renderView(c, null, { chat: { dir, settings: rest }, error: 'The dashboard is not answering. Your message is back in the box: send it again when the page loads.' }); }
                // the route did not answer: keep the message here, unsent -- it may be the gate phrase, which must never
                // go on to the model as a plain first message
                const i = doc.getElementById('user-prompt');
                if (i) {
                    i.value = text;
                    if (window.ChatHost && typeof window.ChatHost.flushDraft === 'function') window.ChatHost.flushDraft();
                }
                return true;
            }
            if (r.error) {
                active = null;
                const c = container();
                if (c) renderView(c, null, { chat: { dir, settings: rest }, error: r.error, greeting: r.greeting || null });
                return true;
            }
            if (r.chat && r.chat.id) unlockedIds.add(r.chat.id);
            if (r.chat && r.chat.pinned) unlockedPins.add(r.chat.pinned);
            host.adoptOc({ id: r.chat.id, dir: r.chat.dir, title: r.chat.title, ...(r.chat.pinned ? { pinned: r.chat.pinned } : {}) });
            open(r.chat);
            if (active && r.greeting) { active.greeting = String(r.greeting); draw(); }
            restoreOwnedChats({ openUrl: false });
            return true;
        },
        show(oc) { open({ id: oc.id, dir: oc.dir, title: oc.title, ...(oc.backend ? { backend: oc.backend } : {}), settings: {}, ...(oc.pinned ? { pinned: oc.pinned } : {}) }); },
        // the agent chat goes off screen; it stays a conversation (its stream kept while it works)
        leave() {
            active = null;
            ssSetActive(null);
            setModelPopOpen(false);
            if (window.ChatHost && typeof window.ChatHost.syncDraft === 'function') window.ChatHost.syncDraft();
            manageStreams();
            drawSwitcher();
            const slot = doc.getElementById('composer-agent-slot');
            if (slot) { slot._ocSig = null; slot.textContent = ''; }
            const statusSlot = doc.getElementById('composer-status-slot');
            if (statusSlot) { statusSlot.hidden = true; statusSlot._ocWired = false; statusSlot._ocNewWired = false; statusSlot.textContent = ''; }
            syncComposer();
            syncDrawerPanel();
        },
        onDrawerToggle(open) { if (open) { setModelPopOpen(false); syncDrawerPanel(); } },
        decorateHistory() { decorate(); },
        isPinnedUnlocked: (key) => unlockedPins.has(key),
        isOcUnlocked: (oc) => !!(oc && ((oc.pinned && unlockedPins.has(oc.pinned)) || (oc.id && unlockedIds.has(oc.id)))),
        isActive: () => !!active,
        activeId: () => (active && active.chat && active.chat.id) || null,
        selectedBackend: () => (active && active.chat ? (active.chat.backend || 'opencode') : (currentMode() === 'chat' ? null : newBackendOf())),
        // the switcher again (script.js: the web chat started or finished a reply, or another web chat shows)
        refreshSwitcher: () => drawSwitcher(),
        conversations: () => [...convs.values()].map((c) => ({ id: c.chat.id, title: c.chat.title || '', pinned: c.chat.pinned || null, busy: !!(c.state && c.state.busy), unread: c.unread, streaming: !!c.es, onScreen: c === active })),
        // does agent mode take the next message without the dashboard's model server (composerAgent)? -> { backend, placeholder } | null
        composerAgent: () => composerAgent({ mode: !!lsGet(LS_MODE, false), settings: settings(), setup, active,
            newChat: !!(window.ChatHost && window.ChatHost.isNewChat && window.ChatHost.isNewChat()),
            model: !!((cfg && cfg.model) || (window.ChatHost && window.ChatHost.isModelLoaded && window.ChatHost.isModelLoaded())) }),
    };
    window.OcChat = OcChat;
    // Mount mode toggle / chip immediately so the user never waits on /api/oc/status to switch modes or open settings.
    chip();
    syncComposer();
    function urlOcId() {
        try {
            const loc = window.location;
            if (!loc) return null;
            const fromSearch = new URLSearchParams(loc.search || '').get('oc');
            if (fromSearch && /^[0-9a-f]{32}$/.test(fromSearch)) return fromSearch;
            const hash = String(loc.hash || '');
            const qi = hash.indexOf('?');
            if (qi >= 0) {
                const fromHash = new URLSearchParams(hash.slice(qi + 1)).get('oc');
                if (fromHash && /^[0-9a-f]{32}$/.test(fromHash)) return fromHash;
            }
        } catch { /* ignore */ }
        return null;
    }
    // Re-unlock & restore chats owned by this browser's HttpOnly oc_owner cookie across page reloads / PWA kills
    // (and dashboard restarts). localStorage never stores agent chats; unauthenticated visitors get chats=[] so
    // nothing is revealed without the cookie. Also honors ?oc=<32-hex-id> (verified via the same cookie) to reconnect directly.
    async function restoreOwnedChats({ openUrl = true } = {}) {
        if (!setup.enabled) return;
        const host = window.ChatHost;
        const urlWant = urlOcId();
        const ssWant = !urlWant ? ssGetActive() : null;
        const wantId = urlWant || ssWant;
        const canRestore = !!(host && (typeof host.restoreOc === 'function' || typeof host.ocIds === 'function'));
        if (!canRestore && !wantId) return;
        const knownIds = host && typeof host.ocIds === 'function' ? host.ocIds() : [];
        const ids = wantId && !knownIds.includes(wantId) ? [...knownIds, wantId] : knownIds;
        let st = null;
        try { st = await api('POST', '/api/oc/chats/status', { ids, owned: true }); } catch { st = null; }
        const chats = Array.isArray(st && st.chats) ? st.chats.filter((c) => c && c.id) : [];
        // Fallback for ?oc=<id> when the running server hasn't restarted yet and the chat is only on disk:
        // /config checks the HttpOnly oc_owner cookie and loads the chat from chats.json.
        if (wantId && !chats.some((c) => c.id === wantId)) {
            try {
                await api('GET', `/api/oc/chats/${wantId}/config`);
                chats.push({ id: wantId, dir: '', title: 'agent', settings: {} });
            } catch { if (ssWant && wantId === ssWant) ssSetActive(null); }
        }
        if (!chats.length) { if (ssWant) ssSetActive(null); return; }
        for (const c of chats) {
            unlockedIds.add(c.id);
            if (c.pinned) unlockedPins.add(c.pinned);
            if (c.busy || c.pinned) {
                const conv = convOf({ id: c.id, dir: c.dir, title: c.title, ...(c.backend ? { backend: c.backend } : {}), settings: c.settings || {}, ...(c.pinned ? { pinned: c.pinned } : {}) });
                if (c.busy) conv.polledBusy = true;
            }
        }
        if (host && typeof host.restoreOc === 'function') {
            host.restoreOc(chats);
        } else {
            for (const c of chats) if (host && typeof host.updateOc === 'function') host.updateOc(c.id, { title: c.title, dir: c.dir });
            if (host && typeof host.refreshHistory === 'function') host.refreshHistory();
        }
        manageStreams();
        drawSwitcher();
        decorate();
        if (openUrl && wantId) {
            const target = chats.find((c) => c.id === wantId);
            if (target) open(target);
            else if (ssWant) ssSetActive(null);
        }
    }
    if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', () => { if (!doc.hidden) restoreOwnedChats({ openUrl: false }); });
    }
    const restoreTimer = setInterval(() => { if (!doc.hidden) restoreOwnedChats({ openUrl: false }); }, 10000);
    if (restoreTimer && restoreTimer.unref) restoreTimer.unref();
    const refreshStatus = (retry = true) => api('GET', '/api/oc/status')
        .then((st) => { setup = st && typeof st === 'object' ? st : setup; })
        .catch(() => { if (retry) setTimeout(() => refreshStatus(false), 2000); })
        .finally(() => { chip(); if (chipLabel) chipLabel(); pinnedEntry(); syncComposer(); syncDrawerPanel(); restoreOwnedChats(); });
    refreshStatus(true);
    decorate();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__OC_NO_BOOT) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
