// The Simple launcher (2026-12-02, Kyle: "the engine launching interface should be updated to have the simple equivalent
// of the current launch script she has been using [the 8 GB kit's llm-launch.py], and an 'advanced' mode that switches to
// the full launch gui we currently have -- though, of course, the simple mode should allow selecting existing configs").
//
// A switch at the top of the launch sidebar: Simple | Advanced, remembered by this browser (localStorage 'launch.mode';
// first visit: dashboard.config.json launcher.default, else Simple for a new user and Advanced for a browser that has
// launched here before). Advanced is the launch sidebar as it was. Simple hides it and shows one short panel, in
// llm-launch's order: the model (the tested setups: GET /api/launch/simple, lib/simplelaunch.js), its context (the
// model's tested variants -- sibling profiles, never a changed context), its thinking level where its template takes one,
// the agent's options (the kit's tested setup, or this dashboard's configured parts), Start; then the launch's progress,
// ready with its URL or failed with its reason, Open in opencode and Stop; and every saved config, each one click from
// starting.
//
// The order since 2026-12-07 (Kyle: "Simple launcher = preset configs first; model/context/thinking collapsed by
// default; while a model runs only Kill + the running config show, the rest collapsed so chat history/tabs get the
// space"; SimpleLaunchModel.panelLayout decides): idle, the saved configs come first, open, and the model / context /
// thinking / agent picker sits below them in a fold (this browser remembers it open or shut); while a model starts,
// loads, runs or stops, only its status shows (name, Ready or Loading with seconds, URL, Open in opencode, Kill) and
// everything else is in one shut fold, "Other configs", so the sidebar's Chat history below gets the room.
//
// Nothing here posts /api/start: a Simple start loads the profile into the Advanced form and presses its Load Model
// (script.js window.LaunchForm), so /api/start's allowlist and its card / availability confirms are the same, and
// switching to Advanced shows that launch filled in. The status comes from the page's own stream ('lmdash:state').
// LAB DASHBOARD ONLY: the public site serves none of this (test/ocpublic.test.js).
import './model.js';

const { initialMode, startOverrides, thinkingLabel, selectionFor, selectionForProfile, modelOf, started, refused, progress, seconds, panelLayout, runningNames, opencodeCommand, agentChatSettings, savedRows } = globalThis.SimpleLaunchModel;

const LS_MODE = 'launch.mode';
const LS_CHOICE = 'launch.simple';
const LS_PICKER = 'launch.simple.pickerOpen';   // the model / context / thinking fold, open or shut (default shut)
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };

const CSS = `
body[data-launch-mode="simple"] #launch-sidebar > section:not(#simple-launch),
body[data-launch-mode="simple"] #launch-sidebar > details.side-group:not([data-key="logs"]):not([data-key="chats"]),
body[data-launch-mode="simple"] #launch-sidebar > div.sticky.bottom-0 { display: none !important; }
body:not([data-launch-mode="simple"]) #simple-launch { display: none !important; }
body[data-launch-mode="simple"][data-launch-running] #history-list{max-height:none!important}
.sl-switch{display:flex;margin-top:10px;border:1px solid var(--border-strong);border-radius:8px;overflow:hidden}
.sl-switch button{flex:1;padding:5px 0;font-size:12px;font-weight:600;color:var(--text-3);background:transparent;cursor:pointer}
.sl-switch button[aria-pressed="true"]{background:var(--accent-soft);color:var(--accent)}
.sl{padding:14px 20px 18px;display:flex;flex-direction:column;gap:11px}
.sl-note{font-size:11px;line-height:1.4;color:var(--text-3)}
.sl-note.sl-bad{color:var(--bad)} .sl-note.sl-warn{color:var(--warn)}
.sl-box{border:1px solid var(--border);border-radius:var(--radius);padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--surface-2)}
.sl-status{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--text-1)}
.sl-status > span:last-child{min-width:0;overflow-wrap:anywhere}
.sl-fold-body{display:flex;flex-direction:column;gap:11px;margin-top:8px}
.sl-fold .sl-fold{margin-top:4px}
.sl-dot{width:8px;height:8px;border-radius:50%;background:var(--text-muted);flex:none}
.sl-dot.sl-ok{background:var(--good)} .sl-dot.sl-busy{background:var(--warn);animation:sl-pulse 1.2s infinite} .sl-dot.sl-err{background:var(--bad)}
@keyframes sl-pulse{50%{opacity:.35}}
.sl-url{font-family:var(--font-mono);font-size:11.5px;color:var(--text-2);word-break:break-all}
.sl-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.sl-code{font-family:var(--font-mono);font-size:11px;background:var(--surface-1);border:1px solid var(--border);border-radius:6px;padding:6px 8px;color:var(--text-1);word-break:break-all;flex:1;min-width:0}
.sl-saved summary{cursor:pointer;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted);padding:2px 0}
.sl-fold > summary{display:flex;align-items:center;justify-content:space-between;gap:8px}
/* the side groups' chevron (tailwind.src.css .side-group > summary::after): a shape, so it reads on e-ink too */
.sl-fold > summary::after{content:"";width:14px;height:14px;flex-shrink:0;background-color:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath fill-rule='evenodd' d='M7.21 14.77a.75.75 0 01.02-1.06L11.17 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z' clip-rule='evenodd'/%3E%3C/svg%3E") center / contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath fill-rule='evenodd' d='M7.21 14.77a.75.75 0 01.02-1.06L11.17 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z' clip-rule='evenodd'/%3E%3C/svg%3E") center / contain no-repeat;transition:transform .15s ease}
.sl-fold[open] > summary::after{transform:rotate(90deg)}
.sl-list{display:flex;flex-direction:column;gap:6px;margin-top:8px;max-height:22rem;overflow-y:auto}
.sl-item{display:flex;gap:8px;align-items:center;border:1px solid var(--border);border-radius:8px;padding:6px 8px;background:var(--surface-1)}
.sl-item.sl-off{opacity:.6}
.sl-item .sl-name{font-size:12px;font-weight:600;color:var(--text-1);word-break:break-word}
.sl-item .sl-meta{font-size:10.5px;color:var(--text-3);word-break:break-word}
.sl-grow{flex:1;min-width:0}
`;

function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return n;
}
const option = (value, text, selected) => { const o = el('option', { value, text }); if (selected) o.selected = true; return o; };

function boot() {
    const aside = document.getElementById('launch-sidebar');
    if (!aside || document.getElementById('simple-launch')) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    let catalog = null, loadError = null;
    let choice = { model: null, profile: null, thinking: 'default', mode: null, sidebar: true, driver: undefined, prompt: undefined, dir: '', ...lsGet(LS_CHOICE, {}) };
    let prog = progress(null, null, Date.now());
    let lastFrame = null;
    let busy = false;          // a start request in flight
    let openBox = false;       // the Open in opencode box
    let ocStatus = null;       // GET /api/oc/status: are agent chats set up here
    let copied = false;
    const save = () => lsSet(LS_CHOICE, choice);

    // ---- the switch
    const header = aside.firstElementChild;
    const sw = el('div', { class: 'sl-switch', role: 'group', 'aria-label': 'Launcher mode' });
    const bSimple = el('button', { type: 'button', 'data-mode': 'simple', text: 'Simple', title: 'The tested setups: pick a model, Start, open it in opencode' });
    const bAdv = el('button', { type: 'button', 'data-mode': 'advanced', text: 'Advanced', title: 'The full launcher: every engine, build, device and flag' });
    sw.append(bSimple, bAdv);
    header.appendChild(sw);
    const panel = el('section', { id: 'simple-launch', class: 'sl' });
    header.after(panel);

    function setMode(m, { remember = true } = {}) {
        document.body.dataset.launchMode = m;
        bSimple.setAttribute('aria-pressed', String(m === 'simple'));
        bAdv.setAttribute('aria-pressed', String(m === 'advanced'));
        if (remember) lsSet(LS_MODE, m);
    }
    bSimple.onclick = () => {
        // Advanced -> Simple: the profile the form holds, when it is in the menu
        const loaded = window.LaunchForm && window.LaunchForm.loadedProfile();
        const s = loaded && catalog ? selectionForProfile(catalog, loaded) : null;
        if (s) { choice = { ...choice, ...s }; save(); }
        setMode('simple');
        refresh();
    };
    bAdv.onclick = async () => {
        setMode('advanced');
        // Simple -> Advanced: the form shows the pick (unless a model runs: then it shows the running launch)
        const F = window.LaunchForm;
        const m = modelOf(catalog, choice.model);
        // a kit-engine pick (PolyStrata / EXL3) has no form there: Advanced keeps what it had
        if (m && m.engine === 'kit') return;
        if (F && choice.profile && F.loadedProfile() !== choice.profile && (!lastFrame || lastFrame.state === 'stopped')) await F.loadProfile(choice.profile);
    };

    // ---- data
    async function refresh() {
        try {
            const r = await fetch('/api/launch/simple', { credentials: 'same-origin' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            catalog = await r.json();
            loadError = null;
        } catch (e) { loadError = e.message; }
        if (catalog) {
            const s = selectionFor(catalog, choice);
            choice = { ...choice, ...s };
            if (!choice.mode && catalog.agent && catalog.agent.modeDefault) choice.mode = catalog.agent.modeDefault;
        }
        draw();
    }

    // ---- starting
    // the thinking level goes to this page's chat too -- only for a model that offers levels (the chat's own choice stays
    // otherwise)
    function applyThinking() {
        const sel = document.getElementById('chat-thinking');
        const m = modelOf(catalog, choice.model);
        if (!sel || !choice.thinking || !m || !m.thinking || m.thinking.start) return;   // a kit engine's level went with its start
        const want = choice.thinking === 'default' ? '' : choice.thinking;
        if ([...sel.options].some((o) => o.value === want)) { sel.value = want; sel.dispatchEvent(new Event('change')); }
    }
    // the model entry a profile belongs to (its engine and thinking), or null for one only under Saved configs
    const modelOfProfile = (name) => ((catalog && catalog.models) || []).find((x) => x.variants.some((v) => v.profile === name)) || null;
    const engineOfProfile = (name) => {
        const v = ((catalog && catalog.models) || []).flatMap((x) => x.variants).find((x) => x.profile === name);
        const sv = ((catalog && catalog.saved) || []).find((x) => x.name === name);
        return (v && v.engine) || (sv && sv.engine) || 'llama';
    };
    async function startProfile(name) {
        const F = window.LaunchForm;
        if (!F || busy) return;
        busy = true;
        prog = started(prog, name, Date.now());
        draw();
        try {
            let r;
            if (engineOfProfile(name) === 'kit') {
                // the kit's PolyStrata / EXL3 models: no form; the profile as saved, with the thinking level picked here
                const m = modelOfProfile(name);
                r = await F.startProfileAs(name, startOverrides(m, m && m.key === choice.model ? choice : {}));
            } else {
                if (!(await F.loadProfile(name))) { prog = { ...prog, phase: 'idle' }; return; }   // declined at "cannot run here as saved"
                r = await F.start();
            }
            // a declined "launch anyway" goes back to idle -- but a build that cannot load the model keeps its reason on screen
            if (r && !r.ok) prog = r.declined && r.code !== 'MODEL_BUILD_MISMATCH' ? { ...prog, phase: 'idle' } : refused(prog, /^running$/i.test(String(r.error)) ? 'A model is already running: Kill it first.' : r.error);
            else { if (r && r.note) prog = { ...prog, note: r.note }; applyThinking(); }
        } finally { busy = false; draw(); }
    }

    // Every frame of the stream comes here (log lines too): only a change of phase or server state redraws, so typing in
    // the folder field is never interrupted.
    window.addEventListener('lmdash:state', (ev) => {
        const d = ev.detail || {};
        const prevState = lastFrame && lastFrame.state;
        if (d.state) lastFrame = d;
        const before = prog.phase, beforeErr = prog.error;
        prog = progress(prog, d, Date.now());
        if (before !== prog.phase) { if (prog.phase === 'ready' || prog.phase === 'idle') refresh(); else draw(); }   // "recently used" moved
        else if (prevState !== (lastFrame && lastFrame.state)) draw();
        else if (prog.phase === 'failed' && beforeErr !== prog.error) drawStatus();
    });
    setInterval(() => { if (prog.phase === 'starting' || prog.phase === 'loading') drawStatus(); }, 1000);

    // ---- drawing
    let statusHost = null;
    // The folds (panelLayout): the saved configs open, the picker as this browser left it, "Other configs" shut. They
    // live here, not in the elements, because every draw rebuilds the panel.
    let folds = { saved: true, picker: lsGet(LS_PICKER, false) === true, others: false };
    let wasActive = null;
    let killable = false;      // a server to stop (starting, loading, ready): the status box shows Kill
    function fold(id, key, summary, kids) {
        const det = el('details', { class: 'sl-saved sl-fold', id });
        det.open = !!folds[key];
        det.addEventListener('toggle', () => {
            if (!det.isConnected) return;   // a redraw replaced it: its late toggle event must not write old state back
            folds = { ...folds, [key]: det.open };
            if (key === 'picker') lsSet(LS_PICKER, det.open);
        });
        det.append(el('summary', { text: summary }), kids);
        return det;
    }

    function draw() {
        panel.textContent = '';
        const L = panelLayout({ frame: lastFrame, prog, open: folds, wasActive });
        folds = L.open;
        wasActive = L.active;
        killable = L.kill;
        // a model runs: the Chat history list below takes the room the folded launcher frees (CSS above, Simple mode only)
        document.body.toggleAttribute('data-launch-running', !!L.active);
        panel.appendChild(el('div', { class: 'side-title', text: L.title }));
        statusHost = el('div', { id: 'sl-status-host' });
        if (!catalog) {
            // no launch list (yet): a running model's status and Kill still show
            panel.append(statusHost, el('div', { class: 'sl-note' + (loadError ? ' sl-bad' : ''), text: loadError ? `Could not read the launch list (${loadError}).` : 'Loading…' }));
            drawStatus();
            return;
        }
        const saved = savedBlock(L.active);
        const picker = pickerBlock(L.active);
        for (const part of L.parts) {
            if (part === 'status') panel.appendChild(statusHost);
            else if (part === 'saved') panel.appendChild(saved);
            else if (part === 'picker') panel.appendChild(picker);
            else if (part === 'others') {
                const n = ((catalog && catalog.saved) || []).length;
                panel.appendChild(fold('sl-others', 'others', `Other configs (${n} saved, model picker)`,
                    el('div', { class: 'sl-fold-body' }, el('div', { class: 'sl-note', text: 'A model is running: Kill it (above) to start another.' }), saved, picker)));
            }
        }
        drawStatus();
    }

    // the model / context / thinking / agent picker and its Start, in a fold below the saved configs
    function pickerBlock(running) {
        const body = el('div', { class: 'sl-fold-body' });
        const models = catalog.models || [];
        const m = modelOf(catalog, choice.model);
        if (!models.length) {
            body.appendChild(el('div', { class: 'sl-note', text: 'No tested setups here yet. Start one of the saved configs above, or set one up in Advanced and save it as a profile.' }));
        } else {
            // model
            const ms = el('select', { class: 'field', id: 'sl-model', 'aria-label': 'Model' });
            for (const x of models) ms.appendChild(option(x.key, x.label, x.key === choice.model));
            ms.onchange = () => { choice = { ...choice, ...selectionFor(catalog, { model: ms.value }) }; save(); draw(); };
            body.appendChild(el('label', {}, el('span', { class: 'field-label', text: 'Model' }), ms));
            if (m) {
                const src = m.source === 'kit' ? 'tested on an 8 GB card by the kit' : m.source === 'tested' ? 'marked tested' : 'used recently';
                const eng = m.engine === 'kit' ? ` · runs on ${m.kitEngine === 'exl3' ? 'EXL3' : 'PolyStrata'} (experimental), as llm-launch runs it` : '';
                body.appendChild(el('div', { class: 'sl-note', text: `${src} · ${m.variants.length} setup${m.variants.length === 1 ? '' : 's'}${eng}` }));
                // context: the model's variants
                const vs = el('select', { class: 'field', id: 'sl-variant', 'aria-label': 'Context' });
                for (const v of m.variants) vs.appendChild(option(v.profile, v.short || v.label, v.profile === choice.profile));
                vs.onchange = () => { choice.profile = vs.value; save(); draw(); };
                body.appendChild(el('label', {}, el('span', { class: 'field-label', text: 'Context (how many tokens it keeps in view)' }), vs));
                const v = m.variants.find((x) => x.profile === choice.profile) || m.variants[0];
                // the build goes with the model (2026-12-07): a profile is a tested model + build pair, the card is picked at Start
                const facts = v ? [v.kv ? `KV ${v.kv}` : null, v.build ? `build ${v.build}` : null, v.isDefault ? 'suggested' : null, v.tested && m.source === 'kit' ? 'tested' : null, `profile ${v.profile}`].filter(Boolean).join(' · ') : '';
                body.appendChild(el('div', { class: 'sl-note' + (v && !v.runnable ? ' sl-bad' : ''), text: v && !v.runnable ? `Can't run here: ${v.reason || 'unavailable'}` : facts }));
                // thinking, where the template takes a level
                if (m.thinking) {
                    const ts = el('select', { class: 'field', id: 'sl-thinking', 'aria-label': 'Thinking' });
                    const cur = m.thinking.levels.includes(choice.thinking) ? choice.thinking : m.thinking.default;
                    for (const lv of m.thinking.levels) ts.appendChild(option(lv, thinkingLabel(m.thinking, lv), lv === cur));
                    ts.onchange = () => { choice.thinking = ts.value; save(); };
                    body.appendChild(el('label', {}, el('span', { class: 'field-label', text: 'Thinking (higher levels write more tokens, so answers take longer)' }), ts));
                }
            }
        }
        body.appendChild(agentBlock());
        const v = m && m.variants.find((x) => x.profile === choice.profile);
        const start = el('button', { type: 'button', id: 'sl-start', class: 'btn btn-go', text: busy ? 'Starting…' : 'Start', disabled: busy || running || !v ? true : null,
            title: running ? 'A model is running: Kill it first' : 'Start this setup (the same launch as Advanced\'s Load model)', onclick: () => v && startProfile(v.profile) });
        start.style.width = '100%';
        if (models.length) body.appendChild(start);
        return fold('sl-pick', 'picker', 'Pick a model (context, thinking, agent)', body);
    }

    function agentBlock() {
        const a = (catalog && catalog.agent) || { source: 'none' };
        const box = el('div', { class: 'sl-box' });
        box.appendChild(el('div', { class: 'field-label', text: 'Agent (opencode)' }));
        if (a.source === 'kit') {
            box.appendChild(el('div', { class: 'sl-note', text: `${a.setup}${a.prompt ? ', with its system prompt' : ''}: the kit's tested setup (kit.json)` }));
            if (a.modes) {
                const ms = el('select', { class: 'field', id: 'sl-mode', 'aria-label': 'How the agent works' });
                for (const x of a.modes) ms.appendChild(option(x.id, `${x.label}${x.untested ? ' (untested)' : ''}`, x.id === (choice.mode || a.modeDefault)));
                ms.onchange = () => { choice.mode = ms.value; save(); draw(); };
                box.appendChild(el('label', {}, el('span', { class: 'field-label', text: 'How should the agent work?' }), ms));
                const cur = a.modes.find((x) => x.id === (choice.mode || a.modeDefault));
                if (cur) box.appendChild(el('div', { class: 'sl-note', text: cur.note }));
            }
            if (a.sidebar) box.appendChild(check('sl-sidebar', 'Task list in opencode\'s sidebar', choice.sidebar !== false, (on) => { choice.sidebar = on; save(); draw(); }));
            for (const p of a.problems || []) box.appendChild(el('div', { class: 'sl-note sl-bad', text: p }));
        } else if (a.source === 'config') {
            const d = a.defaults || {};
            if (a.driverLabel) box.appendChild(check('sl-driver', a.driverLabel, choice.driver !== undefined ? choice.driver : d.driver, (on) => { choice.driver = on; save(); draw(); }));
            if (a.promptLabel) box.appendChild(check('sl-prompt', `system prompt ${a.promptLabel}`, choice.prompt !== undefined ? choice.prompt : d.prompt, (on) => { choice.prompt = on; save(); draw(); }));
            if (d.sidebar) box.appendChild(check('sl-sidebar', 'Task list in opencode\'s sidebar', choice.sidebar !== false, (on) => { choice.sidebar = on; save(); draw(); }));
            if (!a.driverLabel && !a.promptLabel) box.appendChild(el('div', { class: 'sl-note', text: 'opencode as it comes (no task driver or prompt is configured).' }));
        } else {
            box.appendChild(el('div', { class: 'sl-note', text: 'opencode as it comes: no task driver or prompt is configured here (dashboard.config.json "opencode", or the 8 GB kit).' }));
        }
        return box;
    }

    function check(id, text, on, set) {
        const i = el('input', { type: 'checkbox', id, class: 'accent-indigo-500 rounded' });
        i.checked = !!on;
        i.onchange = () => set(i.checked);
        return el('label', { class: 'check-row', for: id }, i, el('span', { text }));
    }

    function drawStatus() {
        if (!statusHost) return;
        statusHost.textContent = '';
        const p = prog;
        if (p.phase === 'idle' && !(lastFrame && lastFrame.state === 'ready')) return;
        const box = el('div', { class: 'sl-box', id: 'sl-status' });
        const line = (dot, text) => el('div', { class: 'sl-status' }, el('span', { class: `sl-dot ${dot}` }), el('span', { text }));
        const names = runningNames(p, lastFrame);
        // Kill: Advanced's Kill button (script.js), so the same dialog asks first -- stop after the current turn, or kill now
        const kill = () => el('button', { type: 'button', class: 'btn btn-sm btn-danger', id: 'sl-stop', text: 'Kill', title: 'Stop the model server (it asks first: stop after the current turn, or kill now)',
            onclick: () => window.LaunchForm && window.LaunchForm.stop() });
        if (p.phase === 'starting' || p.phase === 'loading') {
            box.appendChild(line('sl-busy', `${p.phase === 'loading' ? 'Loading the model' : 'Starting'}${p.profile ? ` (${p.profile})` : ''}… ${seconds(p, Date.now())} s`));
            if (names.model && !p.profile) box.appendChild(el('div', { class: 'sl-url', text: names.model }));
            if (p.note) box.appendChild(el('div', { class: 'sl-note', text: p.note }));
            box.appendChild(el('div', { class: 'sl-note', text: 'A large model can take a few minutes. The Server logs below show what it is doing.' }));
            if (killable) box.appendChild(el('div', { class: 'sl-row' }, kill()));
        } else if (p.phase === 'stopping') {
            box.appendChild(line('sl-busy', `Stopping${names.model ? ` ${names.model}` : ''}…`));
        } else if (p.phase === 'failed') {
            box.appendChild(line('sl-err', 'Did not start'));
            box.appendChild(el('div', { class: 'sl-note sl-bad', text: p.error || 'see the Server logs below' }));
            const netErr = /failed to fetch|networkerror|did not answer|load failed/i.test(String(p.error || ''));
            box.appendChild(el('div', { class: 'sl-note', text: netErr
                ? 'Could not reach the dashboard (dropped connection or expired login) — reload the page and try again.'
                : /does not load in|cannot load|wrapper/i.test(String(p.error || '')) ? 'Start the model\'s own saved profile (named above), or pick its build in Advanced.'
                : /busy/i.test(String(p.error || '')) ? 'Both cards are in use: pause a lane (or take it over in Chat), then Start again.'
                : 'Pick another context (a smaller one needs less memory), or open Advanced to change the setup.' }));
            if (killable) box.appendChild(el('div', { class: 'sl-row' }, kill()));   // refused while a model runs: that one can still be killed
        } else if (p.phase === 'ready') {
            box.appendChild(line('sl-ok', `Ready${names.model ? `: ${names.model}` : ''}`));
            if (names.config) box.appendChild(el('div', { class: 'sl-note', text: `config: ${names.config}` }));
            if (p.note) box.appendChild(el('div', { class: 'sl-note', text: p.note }));
            box.appendChild(el('div', { class: 'sl-url', text: p.url || '' }));
            box.appendChild(el('div', { class: 'sl-row' },
                el('button', { type: 'button', class: 'btn btn-go btn-sm', id: 'sl-open-btn', text: openBox ? 'Hide' : 'Open in opencode', onclick: () => { openBox = !openBox; if (openBox) loadOcStatus(); drawStatus(); } }),
                killable ? kill() : null));
            if (openBox) box.appendChild(openBlock());
        }
        statusHost.appendChild(box);
    }

    async function loadOcStatus() {
        if (ocStatus) return;
        try { const r = await fetch('/api/oc/status', { credentials: 'same-origin' }); ocStatus = r.ok ? await r.json() : { enabled: false }; } catch { ocStatus = { enabled: false }; }
        drawStatus();
    }

    // Open in opencode: a browser cannot open a terminal, so two ways -- the command for a terminal on this machine
    // (lmdash-cli opencode, set up as above), and this dashboard's agent chat in that folder (ui/occhat; its gate
    // as always).
    function openBlock() {
        const a = (catalog && catalog.agent) || {};
        const wrap = el('div', { class: 'sl-box', id: 'sl-open' });
        const dirs = lsGet('occhat.dirs', []);
        const dl = el('datalist', { id: 'sl-dirs' });
        for (const d of dirs) dl.appendChild(el('option', { value: d }));
        const dir = el('input', { type: 'text', class: 'field', id: 'sl-dir', list: 'sl-dirs', placeholder: '~/code/my-project', value: choice.dir || '' });
        dir.oninput = () => { choice.dir = dir.value; save(); cmd.textContent = opencodeCommand({ dir: dir.value, agent: a, choice: ocChoice }); };
        wrap.append(el('label', {}, el('span', { class: 'field-label', text: 'Project folder' }), dir), dl);
        const m = modelOf(catalog, choice.model);
        const ocChoice = m && m.thinking && m.thinking.start ? { ...choice, thinking: 'default' } : choice;   // a kit engine's level is the server's
        const cmd = el('code', { class: 'sl-code', id: 'sl-cmd', text: opencodeCommand({ dir: choice.dir, agent: a, choice: ocChoice }) });
        const copy = el('button', { type: 'button', class: 'btn btn-sm', text: copied ? 'Copied' : 'Copy', onclick: async () => {
            try { await navigator.clipboard.writeText(cmd.textContent); copied = true; } catch { copied = false; }
            copy.textContent = copied ? 'Copied' : 'Select and copy';
        } });
        wrap.append(el('div', { class: 'sl-note', text: 'In a terminal on this machine (opens opencode\'s own window on this model):' }), el('div', { class: 'sl-row' }, cmd, copy));
        if (ocStatus && ocStatus.enabled) {
            wrap.appendChild(el('button', { type: 'button', class: 'btn btn-sm', id: 'sl-agent-chat', text: 'Open an agent chat here, in that folder', onclick: () => openAgentChat(dir.value) }));
        } else if (ocStatus) {
            wrap.appendChild(el('div', { class: 'sl-note', text: 'Agent chats in this page are not set up here:' }));
            for (const l of ocStatus.hint || []) wrap.appendChild(el('div', { class: 'sl-note', text: l }));
        }
        return wrap;
    }

    function openAgentChat(dir) {
        const a = (catalog && catalog.agent) || {};
        lsSet('occhat.settings', agentChatSettings({ prior: lsGet('occhat.settings', {}), dir, agent: a, choice }));
        lsSet('occhat.mode', true);
        if (dir && dir.trim()) lsSet('occhat.dirs', [dir.trim(), ...lsGet('occhat.dirs', []).filter((x) => x !== dir.trim())].slice(0, 10));
        applyThinking();
        const tab = document.getElementById('tab-interactive');
        if (tab) tab.click();
        const fresh = document.getElementById('btn-new-chat');
        if (fresh) fresh.click();
        const input = document.getElementById('user-prompt');
        if (input) { input.focus(); input.placeholder = 'Your request for the agent'; }
    }

    // the saved configs, each one click from Start: first in the panel, open whenever no model runs
    function savedBlock(running) {
        const rows = savedRows((catalog && catalog.saved) || [], Date.now());
        const list = el('div', { class: 'sl-list' });
        const det = fold('sl-saved', 'saved', `Saved configs (${rows.length})`, list);
        if (!rows.length) list.appendChild(el('div', { class: 'sl-note', text: 'None saved yet (Advanced: Save profile).' }));
        for (const r of rows) {
            list.appendChild(el('div', { class: `sl-item${r.runnable ? '' : ' sl-off'}` },
                el('div', { class: 'sl-grow' }, el('div', { class: 'sl-name', text: r.name }), el('div', { class: 'sl-meta', text: r.meta }), r.note ? el('div', { class: 'sl-meta', text: r.note }) : null),
                el('button', { type: 'button', class: 'btn btn-sm', text: 'Start', disabled: running || busy ? true : null,
                    title: running ? 'A model is running: Kill it first' : `Start ${r.name} as saved`, onclick: () => startProfile(r.name) })));
        }
        return det;
    }

    // ---- go
    // the stream may have spoken before this module booted: start from the page's last frame
    try {
        const first = window.LaunchForm && window.LaunchForm.lastState ? window.LaunchForm.lastState() : null;
        if (first) { lastFrame = first; prog = progress(prog, first, Date.now()); }
    } catch { /* none yet */ }
    setMode(initialMode({ stored: lsGet(LS_MODE, null), configDefault: null }), { remember: false });
    refresh().then(() => {
        // the dashboard's configured default counts only for a browser that has not chosen yet
        if (lsGet(LS_MODE, null) == null && catalog) setMode(initialMode({ stored: null, configDefault: catalog.defaultMode }), { remember: false });
    });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}
