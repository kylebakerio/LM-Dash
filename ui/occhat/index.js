// opencode chats in the dashboard's chat (2026-12-01, Kyle: "use opencode as a 'runner' behind the scenes for our chat
// interface ... specify the directory we want it to launch in ... upgrade the gui there to allow specifying the various
// opencode settings"). LAB DASHBOARD ONLY: the public site never serves this folder (test/ocpublic.test.js).
//
// - The composer gets an "agent" chip: opencode mode on/off and its settings (directory, permissions, task driver,
//   its prompt, offline docs, agent mode, compaction reserve, window). The thinking level is the composer's own select,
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

const M = globalThis.OcChatModel;
const LS_MODE = 'occhat.mode';
const LS_SETTINGS = 'occhat.settings';
const LS_DIRS = 'occhat.dirs';

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };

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

// THINKING PER AGENT (2026-12-04, Kyle: "it shows 'thinking on xhigh', but this need to vary per model"): the composer's
// select lists what the chat's agent takes. Claude Code: its --effort levels (lib/ccserve.js EFFORTS); opencode: the
// levels the dashboard's opencode config defines (GET /api/oc/chats/:id/config thinkLevels, lib/occonfig.js); another
// agent: its own default only. null = a plain chat (the page's own list stays). The choice is kept per agent.
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const OC_LEVELS = ['xhigh', 'high', 'medium', 'low', 'off'];
export function thinkingChoices(backend, levels = null) {
    if (!backend) return null;
    if (backend === 'claude') {
        return { label: 'Effort', def: 'xhigh', title: 'Claude Code --effort, sent with each message (Claude default = no --effort flag)',
            options: [{ value: '', label: 'Claude default' }, ...CLAUDE_EFFORTS.map((l) => ({ value: l, label: l }))] };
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

export function ctxLine(state, window) {
    const t = state && state.tokens;
    if (!t || !window) return '';
    const used = (t.input || 0) + (t.output || 0) + ((t.cache && t.cache.read) || 0);
    return `context ${(used / 1000).toFixed(1)}k / ${Math.round(window / 1000)}k`;
}

const CSS = `
.oc-view{display:flex;flex-direction:column;gap:10px;max-width:56rem;margin:0 auto;width:100%;font-size:13.5px;color:var(--text-1)}
.oc-bar{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 8px;background:var(--surface-1);border:1px solid var(--border);border-radius:var(--radius)}
.oc-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border:1px solid var(--border-strong);border-radius:999px;font-size:11.5px;color:var(--text-2);white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.oc-chip.oc-busy{border-color:var(--accent-line);color:var(--accent)}
.oc-btn{font-size:11.5px;padding:2px 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface-2);color:var(--text-1);cursor:pointer}
.oc-btn:hover{border-color:var(--accent-line)}
.oc-btn.oc-danger{color:var(--bad)}
.oc-msgs{display:flex;flex-direction:column;gap:8px}
.oc-user{align-self:flex-end;max-width:85%;background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:8px 12px;white-space:pre-wrap;word-break:break-word}
.oc-user.oc-followup{align-self:stretch;max-width:100%;background:transparent;border-style:dashed;color:var(--text-3);font-size:12px}
.oc-text{line-height:1.55;word-break:break-word}
.oc-pre{background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:8px;overflow-x:auto;font-family:var(--font-mono);font-size:12px;white-space:pre}
.oc-code{font-family:var(--font-mono);font-size:12px;background:var(--surface-2);padding:0 3px;border-radius:3px}
.oc-table-wrap{overflow-x:auto;margin:6px 0}
.oc-table{border-collapse:collapse;font-size:12.5px}
.oc-table th,.oc-table td{border:1px solid var(--border);padding:3px 8px;vertical-align:top;text-align:left}
.oc-table th{background:var(--surface-2);font-weight:600}
.oc-table tbody tr:nth-child(even){background:var(--surface-1)}
.oc-table .oc-ar{text-align:right}.oc-table .oc-ac{text-align:center}
.oc-fold{border:1px solid var(--border);border-radius:6px;background:var(--surface-1)}
.oc-fold>summary{cursor:pointer;padding:4px 8px;font-size:12px;color:var(--text-3);font-family:var(--font-mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oc-fold[data-status=error]>summary{color:var(--bad)}
.oc-fold[data-status=running]>summary,.oc-fold[data-status=pending]>summary{color:var(--accent)}
.oc-fold .oc-pre{margin:0 8px 8px;max-height:360px;overflow:auto}
.oc-think{white-space:pre-wrap;color:var(--text-muted);font-size:12px;padding:0 8px 8px}
.oc-perm{border:1px solid var(--warn);border-radius:var(--radius);padding:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.oc-err{color:var(--bad);font-size:12px}
.oc-side{display:flex;flex-direction:column;gap:6px}
.oc-list{margin:0;padding:0 8px 8px 22px;font-size:12px;color:var(--text-2)}
.oc-add{color:var(--good)} .oc-del{color:var(--bad)}
.oc-pop{position:absolute;bottom:100%;left:0;margin-bottom:6px;z-index:30;width:min(26rem,92vw);background:var(--surface-1);border:1px solid var(--border-strong);border-radius:var(--radius);padding:10px;display:none;flex-direction:column;gap:8px;font-size:12px;color:var(--text-2);box-shadow:0 8px 24px rgba(0,0,0,.35)}
.oc-pop.oc-open{display:flex}
.oc-pop label{display:flex;align-items:center;gap:8px;justify-content:space-between}
.oc-pop input[type=text],.oc-pop input[type=number],.oc-pop select{background:var(--surface-2);border:1px solid var(--border);border-radius:5px;color:var(--text-1);padding:2px 6px;font-size:12px;min-width:0;flex:1;max-width:16rem}
.oc-note{color:var(--text-muted);font-size:11px}
.oc-greet{align-self:flex-start;background:var(--surface-2,#1f2937);color:var(--text-1);border-radius:.6rem;padding:.35rem .7rem;margin:.25rem 0;font-size:13px}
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

// One entry of M.view -> its node (built fresh; the caller keeps <details> open state by key).
function entryNode(doc, e, waitId = null) {
    if (e.kind === 'user' && e.details && e.details.length) {
        // a compact lab wake (2026-12-04): its digest, the raw lines folded (they never went to the agent)
        const d = el(doc, 'div', 'oc-user oc-followup', e.text);
        d.appendChild(foldNode(doc, `ev:${e.id}`, `show events (${e.details.length})`, (b) => b.appendChild(preNode(doc, e.details.join('\n')))));
        return d;
    }
    if (e.kind === 'user') return el(doc, 'div', `oc-user${e.from === 'followup' ? ' oc-followup' : ''}`, e.from === 'followup' ? `task driver: ${e.text}` : e.text);
    if (e.kind === 'text') { const d = el(doc, 'div', 'oc-text'); d.innerHTML = miniMarkdown(e.text); return d; }
    if (e.kind === 'reasoning') return foldNode(doc, e.id, `thinking · ${e.text.length.toLocaleString()} chars`, (d) => d.appendChild(el(doc, 'div', 'oc-think', e.text)));
    if (e.kind === 'tool') {
        // its state in words first (12-04, e-ink: colour alone was unreadable); a running one's time ticks (tickTimes)
        const base = M.toolLine({ ...e, status: 'x' }).replace(/ -> x$/, '');
        const f = foldNode(doc, e.id, `⚙ [${M.toolState(e, Date.now(), e.id === waitId)}] ${base}`, (d) => {
            d.appendChild(preNode(doc, JSON.stringify(e.input, null, 2)));
            if (e.metadata && e.metadata.diff) d.appendChild(patchNode(doc, e.metadata.diff));
            if (e.output) d.appendChild(preNode(doc, String(e.output).slice(0, 20000)));
            if (e.error) d.appendChild(el(doc, 'div', 'oc-err', String(e.error)));
        });
        f.dataset.status = e.status;
        const t0 = e.time && Number(e.time.start);
        if (t0 && e.status !== 'completed' && e.status !== 'error' && e.id !== waitId) { const sm = f.querySelector('summary'); sm.dataset.ocStart = String(t0); sm.dataset.ocBase = base; }
        return f;
    }
    if (e.kind === 'error') return el(doc, 'div', 'oc-err', e.text);
    return el(doc, 'div', null, '');
}

// The whole chat view into `root` (a container element). opts: {chat, model, tasks, onStop, onReply, onSettings,
// onClose}. <details> left open stay open across renders (by key).
// WHO is answering, in plain words (12-04, Kyle: "I am genuinely not sure if it's claude that responded or qwen")
const AGENT_NAMES = { claude: 'Claude Code', opencode: 'opencode' };
export function whoOf(chat, model) {
    const b = (chat && chat.backend) || 'opencode';
    if (b !== 'opencode') return AGENT_NAMES[b] || b;
    const m = model ? String(model).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '') : '';
    return `opencode${m ? ` · ${m}` : ''}`;
}

// the running times tick without a redraw (every second): a running tool's line and the busy chip
export function tickTimes(root, now = Date.now()) {
    for (const sm of root.querySelectorAll('summary[data-oc-start]')) sm.textContent = `⚙ [running · ${M.elapsed(now - Number(sm.dataset.ocStart))}] ${sm.dataset.ocBase || ''}`;
    for (const c of root.querySelectorAll('[data-oc-busy][data-oc-start]')) c.textContent = `working · running ${c.dataset.ocTool || ''} ${M.elapsed(now - Number(c.dataset.ocStart))}`;
}

export function renderView(root, state, opts = {}) {
    const doc = root.ownerDocument;
    const openKeys = new Set([...root.querySelectorAll('details[data-key]')].filter((d) => d.open).map((d) => d.dataset.key));
    const atBottom = !root.scrollHeight || root.scrollHeight - root.scrollTop - root.clientHeight < 40;
    root.textContent = '';
    const view = el(doc, 'div', 'oc-view');
    const chat = opts.chat || {};
    // ONE line by default (12-04, Kyle on the tablet: the strip ate the screen; "two places to select claude"): who is
    // answering, what it is doing, Stop; everything else (agent, model, controls, folder, context) folds under "settings"
    const bar = el(doc, 'div', 'oc-bar');
    const who = whoOf(chat, opts.model);
    const whoChip = el(doc, 'span', 'oc-chip', `answering: ${who}`);
    whoChip.setAttribute('data-oc-who', '');
    const more = el(doc, 'details', 'oc-more');
    more.dataset.key = 'oc-settings';
    more.appendChild(el(doc, 'summary', null, 'settings'));
    const row = el(doc, 'div', 'oc-bar');
    more.appendChild(row);
    {
    const bar = row;
    bar.appendChild(el(doc, 'span', 'oc-chip', `📁 ${chat.dir || ''}`));
    if (opts.model) bar.appendChild(el(doc, 'span', 'oc-chip', String(opts.model).split('/').pop()));
    const s = chat.settings || {};
    if (chat.pinned) {
        // a pinned chat (a plugin's, 2026-12-04: the lab manager): one thread whatever agent runs it -- its agent picker
        // and the plugin's own controls (checkboxes, selects), saved on the dashboard
        const bks = (opts.backends || []).filter((b) => b.available || b.id === chat.backend);
        if (bks.length) {
            const lab = el(doc, 'label', 'oc-chip', 'agent ');
            const sel = el(doc, 'select', null);
            for (const b of bks) { const o = el(doc, 'option', null, b.name); o.value = b.id; if (b.id === (chat.backend || 'opencode')) o.selected = true; sel.appendChild(o); }
            sel.setAttribute('data-oc-backend', '');
            sel.onchange = () => opts.onBackend && opts.onBackend(sel.value);
            lab.appendChild(sel); bar.appendChild(lab);
        }
        for (const c of chat.controls || []) {
            const lab = el(doc, 'label', 'oc-chip', '');
            let input;
            if (c.type === 'info') { lab.textContent = `${c.label}: ${c.value}`; lab.setAttribute('data-oc-control', c.key); bar.appendChild(lab); continue; }
            if (c.type === 'checkbox') { input = el(doc, 'input', null); input.type = 'checkbox'; input.checked = !!c.value; input.onchange = () => opts.onControl && opts.onControl(c.key, input.checked); lab.appendChild(input); lab.appendChild(doc.createTextNode(` ${c.label}`)); }
            else { input = el(doc, 'select', null); for (const [v, t] of c.options || []) { const o = el(doc, 'option', null, t); o.value = v; if (String(v) === String(c.value)) o.selected = true; input.appendChild(o); } input.onchange = () => opts.onControl && opts.onControl(c.key, input.value); lab.appendChild(doc.createTextNode(`${c.label} `)); lab.appendChild(input); }
            input.setAttribute('data-oc-control', c.key);
            bar.appendChild(lab);
        }
    } else bar.appendChild(el(doc, 'span', 'oc-chip', `${s.driver ? 'task driver' : 'no task driver'} · ${s.permissions === 'ask' ? 'asks first' : 'allow all'}`));
    const ctx = ctxLine(state, opts.window);
    if (ctx) bar.appendChild(el(doc, 'span', 'oc-chip', ctx));
    }
    bar.appendChild(whoChip);
    const busy = !!(state && state.busy);
    const chip = el(doc, 'span', `oc-chip${busy ? ' oc-busy' : ''}`, M.busyLine(state));
    chip.setAttribute('data-oc-busy', '');
    const runTool = busy && !((state && state.permissions) || []).length ? [...M.view(state)].reverse().find((x) => x.kind === 'tool' && x.status !== 'completed' && x.status !== 'error' && x.time && x.time.start) : null;
    if (runTool && /^working · running /.test(chip.textContent)) { chip.dataset.ocStart = String(runTool.time.start); chip.dataset.ocTool = runTool.tool; }
    bar.appendChild(chip);
    if (busy && opts.onStop) { const b = el(doc, 'button', 'oc-btn oc-danger', 'Stop'); b.type = 'button'; b.onclick = opts.onStop; bar.appendChild(b); }
    bar.appendChild(more);
    if (opts.onClose && !chat.pinned) { const b = el(doc, 'button', 'oc-btn', 'Forget'); b.type = 'button'; b.title = 'Remove this chat from the list (opencode keeps the session)'; b.onclick = opts.onClose; bar.appendChild(b); }
    view.appendChild(bar);

    const side = el(doc, 'div', 'oc-side');
    const tasks = (opts.tasks && opts.tasks.tasks) || [];
    if (tasks.length) side.appendChild(foldNode(doc, 'tasks', `task driver · ${tasks.filter((t) => t.status === 'done').length}/${tasks.length} tasks done`, (d) => {
        const ul = el(doc, 'ol', 'oc-list');
        for (const t of tasks) ul.appendChild(el(doc, 'li', null, `${t.status === 'done' ? '✓' : t.status === 'open' ? '•' : '–'} ${t.title}`));
        d.appendChild(ul);
    }));
    const todos = (state && state.todos) || [];
    if (todos.length) side.appendChild(foldNode(doc, 'todos', `todo · ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`, (d) => {
        const ul = el(doc, 'ul', 'oc-list');
        for (const t of todos) ul.appendChild(el(doc, 'li', null, `${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '•' : '·'} ${t.content}`));
        d.appendChild(ul);
    }));
    const diff = (state && state.diff) || [];
    if (diff.length) side.appendChild(foldNode(doc, 'diff', `files changed · ${diff.length}`, (d) => {
        for (const f of diff) {
            const name = f.file || f.path || '?';
            d.appendChild(foldNode(doc, `diff:${name}`, `${name}  +${f.additions || 0} -${f.deletions || 0}`, (dd) => { if (f.patch) dd.appendChild(patchNode(doc, f.patch)); }));
        }
    }));
    if (side.childNodes.length) view.appendChild(side);

    const msgs = el(doc, 'div', 'oc-msgs');
    // the dashboard's own reply to a gate match (2026-12-04, Kyle: "hi admin." -- no model asked), first in the chat it opened
    if (opts.greeting) { const g = el(doc, 'div', 'oc-greet', String(opts.greeting)); g.setAttribute('data-oc-greeting', ''); msgs.appendChild(g); }
    const entries = state ? M.view(state) : [];
    if (!entries.length) msgs.appendChild(el(doc, 'div', 'oc-note', 'Type a request: the agent works in this directory (reads, edits, runs commands).'));
    // the tool a question is about: the last one still running while a permission question is open
    const waitId = ((state && state.permissions) || []).length ? ([...entries].reverse().find((x) => x.kind === 'tool' && x.status !== 'completed' && x.status !== 'error') || {}).id || null : null;
    // each answer says which agent wrote it (the thread's records name it; the live turn is the one answering now)
    let lastAgent = null;
    for (const e of entries) {
        if (e.kind === 'user') lastAgent = null;
        else if (['text', 'tool', 'reasoning'].includes(e.kind)) {
            const a = e.agent ? (AGENT_NAMES[e.agent] || e.agent) : who;
            if (a !== lastAgent) { const n = el(doc, 'div', 'oc-note', `— ${a} —`); n.setAttribute('data-oc-agent', ''); msgs.appendChild(n); lastAgent = a; }
        }
        msgs.appendChild(entryNode(doc, e, waitId));
    }
    // the owner's messages waiting for the running turn to end (2026-12-04: one turn at a time; never a second agent on the session)
    for (const q of chat.queued || []) { const n = el(doc, 'div', 'oc-note', `queued -- delivered when the current turn ends: ${q}`); n.setAttribute('data-oc-queued', ''); msgs.appendChild(n); }
    view.appendChild(msgs);

    for (const p of (state && state.permissions) || []) {
        const box = el(doc, 'div', 'oc-perm');
        box.appendChild(el(doc, 'span', null, `Allow ${M.permissionLine(p)}?`));
        for (const [label, reply] of [['Allow once', 'once'], ['Always', 'always'], ['Deny', 'reject']]) {
            const b = el(doc, 'button', `oc-btn${reply === 'reject' ? ' oc-danger' : ''}`, label);
            b.type = 'button';
            b.onclick = () => opts.onReply && opts.onReply(p.id, reply);
            box.appendChild(b);
        }
        view.appendChild(box);
    }
    if (state && state.error) view.appendChild(el(doc, 'div', 'oc-err', `opencode: ${state.error}`));
    if (opts.error) view.appendChild(el(doc, 'div', 'oc-err', opts.error));
    root.appendChild(view);
    for (const d of root.querySelectorAll('details[data-key]')) if (openKeys.has(d.dataset.key)) d.open = true;
    if (atBottom) root.scrollTop = root.scrollHeight;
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
        if (bk === 'opencode' && !model) return null;
        const pin = active.chat.pinned && pins.find((p) => p.key === active.chat.pinned);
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
    let active = null;   // { chat, state, es, tasks, error }
    let pending = false;
    const container = () => doc.getElementById('chat-container');
    const settings = () => ({ dir: '', ...lsGet(LS_SETTINGS, {}) });
    const thinking = () => { const v = (doc.getElementById('chat-thinking') || {}).value; return v || 'default'; };
    // the page's composer follows composerAgent (script.js ChatHost.syncComposer): after the status, a Save, a chat opened or left
    // the composer's thinking select follows the agent the next message goes to (thinkingChoices / agentBackend, 2026-12-04)
    const LS_THINK = 'occhat.thinking.';
    let pageThinking = null;   // the page's own list, for a plain chat: { html, value, label, title }
    let thinkingShown = null;  // what the select shows now: 'plain' | backend|levels
    let thinkingFor = 'plain'; // whose choice a change is saved as
    function syncThinking() {
        const sel = doc.getElementById('chat-thinking');
        if (!sel) return;
        const lab = sel.closest('label');
        const span = lab && lab.querySelector('span');
        if (!pageThinking) {
            pageThinking = { html: sel.innerHTML, value: sel.value, label: span ? span.textContent : 'Thinking', title: lab ? lab.title : '' };
            sel.addEventListener('change', () => lsSet(LS_THINK + thinkingFor, sel.value));
        }
        let bk = null;
        try {
            bk = agentBackend({ mode: !!lsGet(LS_MODE, false), settings: settings(), setup, active,
                newChat: !!(window.ChatHost && window.ChatHost.isNewChat && window.ChatHost.isNewChat()) });
        } catch { bk = null; }
        const levels = bk === 'opencode' && cfg && Array.isArray(cfg.thinkLevels) ? cfg.thinkLevels : null;
        const key = bk ? `${bk}|${(levels || []).join(',')}` : 'plain';
        if (key === thinkingShown) return;
        thinkingShown = key;
        thinkingFor = bk || 'plain';
        const ch = thinkingChoices(bk, levels);
        if (!ch) {
            sel.innerHTML = pageThinking.html;
            if (span) span.textContent = pageThinking.label;
            if (lab) lab.title = pageThinking.title;
        } else {
            sel.replaceChildren(...ch.options.map((o) => { const op = doc.createElement('option'); op.value = o.value; op.textContent = o.label; return op; }));
            if (span) span.textContent = ch.label;
            if (lab) lab.title = ch.title;
        }
        const saved = lsGet(LS_THINK + thinkingFor, null);
        const def = ch ? ch.def : pageThinking.value;
        sel.value = saved != null && [...sel.options].some((o) => o.value === saved) ? saved : def;
    }
    let chipLabel = null;
    const syncComposer = () => {
        try { if (chipLabel) chipLabel(); } catch { /* the chip's own */ }
        try { if (window.ChatHost && typeof window.ChatHost.syncComposer === 'function') window.ChatHost.syncComposer(); } catch { /* the page's */ }
        try { syncThinking(); } catch { /* the select keeps what it shows */ }
    };

    async function api(method, url, body) {
        const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        return j;
    }

    function draw() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            if (!active) return;
            const c = container();
            if (!c) return;
            renderView(c, active.state, {
                chat: active.chat, model: cfg && cfg.model && cfg.model.model, window: (active.chat.settings && active.chat.settings.window) || (cfg && cfg.model && cfg.model.ctx),
                tasks: active.tasks, error: active.error, greeting: active.greeting || null,
                onStop: () => api('POST', `/api/oc/chats/${active.chat.id}/abort`).catch((e) => { active.error = e.message; draw(); }),
                onReply: (id, reply) => api('POST', `/api/oc/chats/${active.chat.id}/permission`, { requestId: id, reply }).catch((e) => { active.error = e.message; draw(); }),
                backends: (cfg && cfg.backends) || setup.backends || [],
                onControl: (key, value) => api('POST', `/api/oc/chats/${active.chat.id}/control`, { key, value }).then((r) => { active.chat = { ...active.chat, ...r.chat }; active.error = null; draw(); }).catch((e) => { active.error = e.message; draw(); }),
                onBackend: (backend) => api('POST', `/api/oc/chats/${active.chat.id}/backend`, { backend }).then((r) => { active.chat = { ...active.chat, ...r.chat }; active.error = null; draw(); }).catch((e) => { active.error = e.message; draw(); }),
                onClose: () => { const id = active.chat.id; api('DELETE', `/api/oc/chats/${id}`).catch(() => {}); if (window.ChatHost) window.ChatHost.forgetOc(id); OcChat.leave(); if (window.ChatHost) window.ChatHost.newChat(); },
            });
            syncComposer();
        });
    }

    let tasksTimer = null;
    async function refreshTasks() {
        if (!active || !(active.chat.settings && active.chat.settings.driver)) return;
        try { active.tasks = await api('GET', `/api/oc/chats/${active.chat.id}/tasks`); draw(); } catch { /* none yet */ }
    }

    function open(chat) {
        OcChat.leave();
        active = { chat, state: null, es: null, tasks: null, error: null };
        loadConfig(chat.id).then(draw);
        const es = new EventSource(`/api/oc/chats/${chat.id}/events`);
        active.es = es;
        es.onmessage = (m) => {
            if (!active || active.es !== es) return;
            let e;
            try { e = JSON.parse(m.data); } catch { return; }
            if (e.type === 'lldash.snapshot') { active.state = e.state; active.chat = { ...active.chat, ...e.chat }; if (window.ChatHost) window.ChatHost.updateOc(chat.id, { title: e.chat.title, dir: e.chat.dir }); }
            else if (e.type === 'lldash.sent') {
                active.state = { ...M.noteSent(active.state, e.text), busy: true };
                const q = [...(active.chat.queued || [])], i = q.indexOf(e.text);   // a queued message went in
                if (i >= 0) { q.splice(i, 1); active.chat = { ...active.chat, queued: q }; }
            } else if (e.type === 'lldash.automated') {
                if (active.state && Array.isArray(e.details)) active.state = { ...active.state, details: { ...(active.state.details || {}), [e.text]: e.details } };
            } else if (e.type === 'lldash.queued') active.chat = { ...active.chat, queued: [...(active.chat.queued || []), e.text] };
            else if (e.type === 'lldash.error') active.error = e.error;
            else if (e.type === 'lldash.settings') active.chat = { ...active.chat, settings: e.settings };
            else if (e.type === 'lldash.controls') active.chat = { ...active.chat, controls: e.controls };
            else if (active.state) active.state = M.reduce(active.state, e);
            if (e.type === 'session.idle' || e.type === 'todo.updated') refreshTasks();
            draw();
        };
        es.onerror = () => {
            if (!active || active.es !== es || es.readyState !== EventSource.CLOSED) return;
            active.error = 'this opencode chat is not on the dashboard any more (Forget removes it from the list)';
            draw();
        };
        clearInterval(tasksTimer);
        tasksTimer = setInterval(() => { if (active && active.state && active.state.busy) refreshTasks(); }, 5000);
        if (tasksTimer && tasksTimer.unref) tasksTimer.unref();
        refreshTasks();
        draw();
    }

    // The settings' data (defaults, allowed roots, the model, the agents) is an open chat's (GET /api/oc/chats/:id/config,
    // behind its cookie): nothing outside a chat says whether agent chats exist here. Before one, the page's own defaults.
    async function loadConfig(chatId) {
        if (!chatId) return cfg;
        try { cfg = await api('GET', `/api/oc/chats/${chatId}/config`); } catch { /* keep what we had */ }
        return cfg;
    }

    // ---- the composer's chip + settings
    function chip() {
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
            if (active && active.chat && active.chat.id) { b.textContent = `agent · ${whoOf(active.chat, cfg && cfg.model && cfg.model.model)}`; return; }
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
            pop.classList.add('oc-open');
        };
        doc.addEventListener('click', (ev) => { if (!wrap.contains(ev.target)) pop.classList.remove('oc-open'); });
    }

    function fillPop(pop, label) {
        pop.textContent = '';
        const d = { ...(((cfg || setup) && (cfg || setup).defaults) || {}), ...settings() };
        const row = (text, input) => { const l = el(doc, 'label', null); l.appendChild(el(doc, 'span', null, text)); l.appendChild(input); pop.appendChild(l); return input; };
        const sel = (opts, v) => { const s = el(doc, 'select', null); for (const [val, t] of opts) { const o = el(doc, 'option', null, t); o.value = val; if (String(v) === String(val)) o.selected = true; s.appendChild(o); } return s; };
        const chk = (v) => { const i = el(doc, 'input', null); i.type = 'checkbox'; i.checked = !!v; return i; };
        const mode = row('Agent mode for new chats', chk(lsGet(LS_MODE, false)));
        // pinned chats (2026-12-04, a plugin's: the lab manager): one long chat with its own folder and history, offered
        // where the server has one (GET /api/oc/status pinned); ticked = the next chat attaches to it (its history opens)
        let labBox = null, pinKey = null;
        const pins = setup.pinned || (setup.labManager ? [{ key: 'lab', title: 'Lab manager' }] : []);
        if (pins.length) {
            pinKey = pins[0].key;
            labBox = row(`${pins[0].title} (one long chat, its history kept whatever agent runs it; folder set on the machine)`, chk(d.pinned === pinKey || (d.labManager && pinKey === 'lab')));
            labBox.setAttribute('data-oc-lab', '');
        }
        const bks = (cfg && cfg.backends) || setup.backends || [{ id: 'opencode', name: 'opencode', available: true }];
        const bkLabel = (b) => `${b.name}${b.available ? (b.id === 'opencode' ? ' (local model)' : '') : b.note ? ' (needs set-up)' : b.installed ? ` ${b.version || ''} (not in this version)` : ' (not installed)'}`;
        // a pinned chat's agent is its own ("auto": the one it runs, else the plugin's default) unless one is picked here
        const bkOpts = [...(labBox ? [['auto', 'auto (the lab manager keeps its own agent)']] : []), ...bks.map((b) => [b.id, bkLabel(b)])];
        const bkNow = d.backend === 'auto' || (labBox && labBox.checked && !d.backend) ? 'auto' : d.backend && (bks.find((b) => b.id === d.backend) || {}).available ? d.backend : 'opencode';
        const backend = row('Agent', sel(bkOpts, bkNow));
        backend.setAttribute('data-oc-backend', '');
        for (const o of backend.options) o.disabled = o.value !== 'auto' && !(bks.find((b) => b.id === o.value) || {}).available;
        for (const b of bks) if (b.note) pop.appendChild(el(doc, 'div', 'oc-note', `${b.name}: ${b.note}`));
        const dir = el(doc, 'input', null); dir.type = 'text'; dir.value = d.dir || ''; dir.placeholder = (cfg && cfg.roots && cfg.roots[0]) ? `${cfg.roots[0]}/…` : '/path/to/project';
        const dl = el(doc, 'datalist', null); dl.id = 'oc-dirs';
        for (const x of lsGet(LS_DIRS, [])) { const o = el(doc, 'option', null); o.value = x; dl.appendChild(o); }
        dir.setAttribute('list', 'oc-dirs');
        row('Directory', dir); pop.appendChild(dl);
        const perms = row('Permissions', sel([['allow', 'allow everything'], ['ask', 'ask before edits / commands']], d.permissions || 'allow'));
        const info = cfg || setup;   // an open chat's config, else the dashboard's set-up answer (its defaults and labels)
        const driver = row(info.driver ? `Task driver (${info.driver})` : 'Task driver (none configured)', chk(d.driver === true));
        const prompt = row(info.prompt ? `System prompt (${info.prompt})` : 'System prompt (none configured)', chk(d.prompt === true));
        if (!info.driver) driver.disabled = true;
        if (!info.prompt) prompt.disabled = true;
        const docs = row('Offline docs (webfetch says offline)', chk(!!d.docs));
        const agent = row('opencode agent', sel([['build', 'build'], ['plan', 'plan (read-only)']], d.agent || 'build'));
        const reserved = el(doc, 'input', null); reserved.type = 'number'; reserved.min = '0'; reserved.value = d.reserved || 22528; row('Compaction reserve', reserved);
        const win = el(doc, 'input', null); win.type = 'number'; win.min = '1024'; win.placeholder = cfg && cfg.model ? `server: ${cfg.model.ctx}` : 'server context'; win.value = d.window || ''; row('Window (blank = server)', win);
        // Lab manager ticked = everything is filled in by the dashboard (Kyle 12-04: "let's have this auto filled in"):
        // its folder, permissions (its own prompt list + yolo box), no task driver / prompt / docs, agent mode on
        if (labBox) {
            const own = [dir, perms, driver, prompt, docs, agent, reserved, win];
            const was = own.map((x) => x.disabled);
            // ticking it picks "auto" (a saved choice made with it ticked stays when the box is reopened)
            const sync = (ticked) => {
                own.forEach((x, i) => { x.disabled = labBox.checked || was[i]; });
                if (labBox.checked) { mode.checked = true; if (ticked) { const a = [...backend.options].find((o) => o.value === 'auto'); if (a) a.selected = true; } }
            };
            labBox.onchange = () => { sync(true); if (typeof drawOffer === 'function') drawOffer(); }; sync(!(d.pinned && d.backend));
        }
        pop.appendChild(el(doc, 'div', 'oc-note', cfg && cfg.model ? `Model: ${String(cfg.model.model).split('/').pop()} · ${cfg.model.ctx.toLocaleString()} tokens · compacts at window − reserve. Thinking: the composer's select, per message.` : `No model running${cfg && cfg.modelError ? ` (${cfg.modelError})` : ''}.`));
        if (cfg && cfg.roots) pop.appendChild(el(doc, 'div', 'oc-note', `Directories under: ${cfg.roots.join(', ')}`));
        // The model a local-model agent runs on (Kyle 12-04: "offer to let me steal a lane for this, OR to launch a model of
        // choice, with a default offered"): take over a lane (the Chat tab's lane cards: plan, confirm, Use in Chat), or
        // start a saved profile through the launcher (its own card-busy and memory checks). Default: the lab manager's
        // profile (labManager.launchProfile) / the agent chats' (opencode.launchProfile); the pick is remembered here.
        const offer = el(doc, 'div', 'oc-offer');
        pop.appendChild(offer);
        const drawOffer = () => {
            offer.textContent = '';
            const lab = !!(labBox && labBox.checked);
            if (backend.value !== 'opencode') return;
            offer.setAttribute('data-oc-offer', lab ? 'lab' : 'agent');
            const running = cfg && cfg.model ? String(cfg.model.model).split('/').pop() : null;
            offer.appendChild(el(doc, 'div', 'oc-note', running ? `Model running: ${running}. Or:` : `No model is running: ${lab ? 'the lab manager' : 'the agent'} needs one.`));
            const take = el(doc, 'button', 'oc-btn', 'Take over a lane…');
            take.type = 'button'; take.setAttribute('data-oc-takeover', '');
            take.title = 'The lanes and what each runs are listed above the chat: take one over (its item stops for continuance), then Use in Chat';
            take.onclick = () => { pop.classList.remove('oc-open'); const le = doc.getElementById('lane-engines'); if (le && le.scrollIntoView) le.scrollIntoView({ block: 'start' }); };
            offer.appendChild(take);
            const pickKey = `${LS_SETTINGS}.launch.${lab ? 'lab' : 'agent'}`;
            const def = lab ? ((setup.pinned || []).find((x) => x.key === pinKey) || {}).launchProfile : setup.launch && setup.launch.profile;
            const pick = el(doc, 'select', null); pick.setAttribute('data-oc-launch', '');
            const go = el(doc, 'button', 'oc-btn', 'Launch'); go.type = 'button';
            const note = el(doc, 'div', 'oc-note', '');
            const lbl = el(doc, 'label', null); lbl.appendChild(el(doc, 'span', null, 'or launch')); lbl.appendChild(pick); offer.appendChild(lbl); offer.appendChild(go); offer.appendChild(note);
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
                if (!name || !window.LaunchForm) { note.textContent = 'the launcher is not on this page'; return; }
                lsSet(pickKey, name);
                note.textContent = `starting ${name}…`;
                try { const r = await window.LaunchForm.startProfileAs(name); note.textContent = r && r.ok === false ? `not started: ${r.error || r.status}` : `started ${name}: it loads in the background`; }
                catch (e) { note.textContent = `not started: ${e.message}`; }
            };
        };
        backend.addEventListener('change', drawOffer);
        drawOffer();
        const save = el(doc, 'button', 'oc-btn', active ? 'Save (this chat: from its next message)' : 'Save');
        save.type = 'button'; save.setAttribute('data-oc-save', '');
        save.onclick = async () => {
            const s = { dir: dir.value.trim(), permissions: perms.value, driver: driver.checked, prompt: prompt.checked, docs: docs.checked, agent: agent.value, reserved: parseInt(reserved.value, 10) || 22528, window: win.value ? parseInt(win.value, 10) : null, backend: backend.value, pinned: labBox && labBox.checked ? pinKey : null };
            lsSet(LS_SETTINGS, s);
            lsSet(LS_MODE, mode.checked || !!s.pinned);
            if (s.dir) lsSet(LS_DIRS, [s.dir, ...lsGet(LS_DIRS, []).filter((x) => x !== s.dir)].slice(0, 10));
            if (active) {
                const { dir: _d, ...rest } = s;
                try { const r = await api('POST', `/api/oc/chats/${active.chat.id}/settings`, { settings: rest }); active.chat = { ...active.chat, ...r.chat }; draw(); } catch (e) { active.error = e.message; draw(); }
            }
            label();
            syncComposer();
            pop.classList.remove('oc-open');
        };
        pop.appendChild(save);
    }

    // History rows of opencode chats: busy ones get a mark (one status call for all of them, every 5 s while visible).
    // A pinned chat (the lab manager) sits at the top of the chat history (Kyle 12-04). This browser has not opened it
    // yet: a stand-in entry; a click starts a new chat with it ticked, and the right first message opens it
    // with its whole history.
    function pinnedEntry() {
        const list = doc.getElementById('history-list');
        const pins = setup.pinned || [];
        if (!list || !pins.length) return;
        const p = pins[0];
        if (list.querySelector(`[data-oc-pinned="${p.key}"]`)) return;
        const wrap = el(doc, 'div', 'border border-indigo-700/60 rounded-md bg-gray-850 overflow-hidden');
        const head = el(doc, 'div', 'p-2 cursor-pointer hover:bg-gray-800 text-indigo-300 font-medium flex justify-between items-center');
        head.setAttribute('data-oc-pinned', p.key);
        head.appendChild(el(doc, 'span', 'truncate min-w-0', `${p.title} · pinned`));
                head.onclick = () => {
            lsSet(LS_SETTINGS, { ...settings(), pinned: p.key, backend: settings().backend === 'opencode' ? 'opencode' : 'auto' });
            lsSet(LS_MODE, true);
            OcChat.leave();
            if (window.ChatHost) window.ChatHost.newChat();
            syncComposer();
            const c = container();
            if (c) { c.textContent = ''; c.appendChild(el(doc, 'div', 'oc-note', `${p.title}`)); }
            const b = doc.getElementById('oc-chip'); if (b && b.onclick) { /* the label follows the settings */ }
        };
        wrap.appendChild(head);
        list.insertBefore(wrap, list.firstChild);
    }

    async function decorate() {
        pinnedEntry();
        const heads = [...doc.querySelectorAll('[data-oc-id]')];
        if (!heads.length || doc.hidden) return;
        let st;
        try { st = await api('POST', '/api/oc/chats/status', { ids: heads.map((h) => h.dataset.ocId) }); } catch { return; }
        const by = new Map((st.chats || []).map((c) => [c.id, c]));
        for (const h of heads) {
            const c = by.get(h.dataset.ocId);
            const s = h.querySelector('[data-oc-status]');
            if (s) s.textContent = !c ? 'gone' : c.busy ? '● working' : 'agent';
        }
    }
    const tickTimer = setInterval(() => { const c = container(); if (c && active) tickTimes(c); }, 1000);
    if (tickTimer && tickTimer.unref) tickTimer.unref();
    const decorateTimer = setInterval(decorate, 5000);
    if (decorateTimer && decorateTimer.unref) decorateTimer.unref();

    const OcChat = {
        // the composer's Stop (12-04, Kyle: "I need a stop/interrupt functionality here"): Send turns into Stop while the
        // open agent chat works, Esc stops too; interrupt = "Send now": the running turn is stopped first
        busy: () => !!(active && active.state && active.state.busy),
        stop() { if (active) api('POST', `/api/oc/chats/${active.chat.id}/abort`).catch((e) => { active.error = e.message; draw(); }); },
        async beforeSend(text, { images = null, interrupt = false } = {}) {
            if (active) {
                active.error = null;
                // the composer's attached pictures go along (12-04: a Claude chat reads them)
                try { await api('POST', `/api/oc/chats/${active.chat.id}/prompt`, { text, variant: thinking(), ...(Array.isArray(images) && images.length ? { images } : {}), ...(interrupt ? { interrupt: true } : {}) }); } catch (e) { active.error = e.message; draw(); }
                return true;
            }
            const host = window.ChatHost;
            if (!setup.enabled || !lsGet(LS_MODE, false) || !host || !host.isNewChat()) return false;
            const { dir: dir0, labManager, pinned, ...rest0 } = settings();
            const pinKey = pinned || (labManager ? 'lab' : null);
            const lab = !!(pinKey && (setup.pinned || []).some((p) => p.key === pinKey));
            const { backend: bk, ...rest } = rest0;
            const dir = lab ? undefined : dir0;
            if (lab) rest.pinned = pinKey;
            if (bk && bk !== 'opencode' && bk !== 'auto') rest.backend = bk;
            else if (lab && bk === 'opencode') rest.backend = 'opencode';
            let r;
            try { r = await api('POST', '/api/oc/first', { text, settings: { dir, ...rest } }); } catch { r = null; }
            if (r && r.plain === true) return false;
            if (!r || !r.opencode) {
                // the route did not answer: keep the message here, unsent -- it may be the gate phrase, which must never
                // go on to the model as a plain first message
                const i = doc.getElementById('user-prompt');
                if (i) i.value = text;
                return true;
            }
            if (r.error) {
                active = null;
                const c = container();
                if (c) renderView(c, null, { chat: { dir, settings: rest }, error: r.error, greeting: r.greeting || null });
                return true;
            }
            host.adoptOc({ id: r.chat.id, dir: r.chat.dir, title: r.chat.title, ...(r.chat.pinned ? { pinned: r.chat.pinned } : {}) });
            open(r.chat);
            if (active && r.greeting) { active.greeting = String(r.greeting); draw(); }
            return true;
        },
        show(oc) { open({ id: oc.id, dir: oc.dir, title: oc.title, settings: {} }); },
        leave() {
            if (active && active.es) active.es.close();
            active = null;
            clearInterval(tasksTimer);
            syncComposer();
        },
        decorateHistory() { decorate(); },
        isActive: () => !!active,
        // does agent mode take the next message without the dashboard's model server (composerAgent)? -> { backend, placeholder } | null
        composerAgent: () => composerAgent({ mode: !!lsGet(LS_MODE, false), settings: settings(), setup, active,
            newChat: !!(window.ChatHost && window.ChatHost.isNewChat && window.ChatHost.isNewChat()), model: !!(cfg && cfg.model) }),
    };
    window.OcChat = OcChat;
    // The same page for everyone (2026-12-02): the chip is always there; whether a phrase opens anything is the server's
    // alone, and its answer to a miss and to "no gate here" is the same. Whether agent chats are SET UP here (folders +
    // opencode: GET /api/oc/status, nothing about the gate) decides between the settings and the set-up steps.
    api('GET', '/api/oc/status').then((st) => { setup = st && typeof st === 'object' ? st : setup; }).catch(() => {}).finally(() => { chip(); pinnedEntry(); syncComposer(); });
    decorate();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__OC_NO_BOOT) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
