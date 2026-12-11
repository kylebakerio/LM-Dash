// The engines other work is running on this machine's cards, in the Chat tab (2026-11-27). Kyle: "It's now been months
// and I don't see this stopping any time soon, there are never a shortage of experiments to run, and so I never end up
// _using_ the damn thing. Let's have interactive show all the live lanes that are running and give us the ability to
// pause any of them and take the engine over for my own use. It should show what that lane is: what engine, what model,
// what context, etc."
//
// The list is GET /api/launch/lanes (the core's launch.lanes hook: one record per engine a plugin knows of -- the bench
// plugin's queue lanes). Each record carries its own actions; this module follows them without knowing what they do
// (docs/plugins.md "Lane actions"):
//   {plan, post, body}  look first (GET plan -> {ok, refused, canForce, lines}), show the lines, then POST post+body
//   {post, body}        POST at once; with stopOwn, the dashboard's own engine is stopped first when one is running
//                       (asked, never silently)
//   {launch}            GET launch -> {ok, rawCommand, env, why}, then start it as the dashboard's engine (/api/start)
//   confirm: '<text>'   on any of them: the text is asked first, in the card
// Nothing here uses a browser dialog: every question is asked inside the card.
const LIST = '/api/launch/lanes';
const POLL_MS = 4000;
// The lanes are the bench plugin's (its queue lanes): without it this shows nothing and asks nothing (2026-12-07, Kyle:
// "Tools that are lab only should just go but not be visible in the UI unless the bench plugin is active").
// (A page whose ui/shared/lmdash.js predates hasPlugin -- a browser cache across an update -- keeps showing them.)
const LAB = !(globalThis.LMDash && typeof globalThis.LMDash.hasPlugin === 'function') || globalThis.LMDash.hasPlugin('bench');
const section = document.getElementById('lane-engines');
if (section && !LAB) { section.hidden = true; section.style.display = 'none'; }
const root = LAB ? section : null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// the one context-size rule (ui/shared/ctxlabel.js, loaded before any module); without it, the plain number
const ctxWords = (n) => (globalThis.CtxLabel && globalThis.CtxLabel.ctxLabel ? globalThis.CtxLabel.ctxLabel(n) : String(n));
const shortCard = (s) => String(s || '').replace(/\b(?:NVIDIA |AMD )?(?:GeForce |Radeon )?/g, '');
const since = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''; };

let last = { lanes: [], ownServer: false, state: 'stopped' };
const ui = new Map();   // lane -> { mode: 'confirm' | 'busy' | 'ask-stop' | 'error', plan, msg, force }
let modalOpen = false;
let loadedOnce = false;

async function getJson(url, opts) {
    const res = await fetch(url, { cache: 'no-store', ...(opts || {}) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    return { status: res.status, ok: res.ok, body: j || {} };
}
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

const STATE = {
    running: ['bg-emerald-400', 'running'],
    stopping: ['bg-amber-400 animate-pulse', 'stopping…'],
    yours: ['bg-indigo-400', 'held for you (dashboard)'],
    error: ['bg-red-400', 'needs a look'],
};

// The experiment a running item belongs to (2026-12-10, Kyle; lib/itemexperiment.js): its title linking to its Experiments entry; a fill-in the
// floor started so the card is not idle (with the experiment its row belongs to); "no experiment" for anything else.
const FILL_TIP = "started automatically so the card isn't idle; real runs take priority";
const expHref = (id) => `#lab/experiments/${encodeURIComponent(id)}`;
function expHtml(e) {
    if (!e) return '';
    const link = (x) => `<a class="underline decoration-dotted hover:text-gray-100" href="${esc(expHref(x.id))}" title="open this experiment">${esc(x.title)}</a>`;
    const what = e.kind === 'experiment' && e.id ? link(e)
        : e.kind === 'fill-in' ? `<span title="${esc(FILL_TIP)}">fill-in</span>${e.for ? ` · for ${link(e.for)}` : ''}`
            : '<span class="text-gray-600">no experiment</span>';
    return `<div class="mt-1 text-xs text-gray-400" data-experiment>${what}</div>`;
}
function card(l) {
    const u = ui.get(l.lane) || {};
    const [dot, word] = l.inChat ? ['bg-indigo-400 animate-pulse', 'in Chat'] : (STATE[l.state] || ['bg-gray-500', l.state || '']);
    const chips = [
        l.engine ? `${l.engine}${l.family && l.family !== l.engine ? ` (${l.family} fork)` : ''}${l.build ? ' · ' + l.build : ''}` : null,
        l.ctx ? `${ctxWords(l.ctx)} ctx` : null,
        l.kv ? `KV ${l.kv}` : null,
        (l.devices || []).length ? l.devices.join(', ') : null,
        l.lane,
        l.item && l.item.id ? `#${l.item.id}` : null,
    ].filter(Boolean).map((c) => `<span class="px-1.5 py-0.5 rounded bg-gray-800 border border-gray-700 text-gray-300 font-mono text-xs">${esc(c)}</span>`).join(' ');
    // which task, how far into it, which item (12-09, Kyle: he picks the lane to interrupt by it); index is 1-based
    const tn = l.task && l.task.index != null && l.task.total ? (Number(l.task.index) >= 1 ? Number(l.task.index) : Number(l.task.index) + 1) : null;
    const t0 = l.task && l.task.startedAt ? (typeof l.task.startedAt === 'number' ? l.task.startedAt : Date.parse(l.task.startedAt)) : NaN;   // epoch ms (the live record) or ISO
    const tmin = Number.isFinite(t0) ? Math.max(0, Math.round((Date.now() - t0) / 60000)) : null;
    const task = l.task && l.task.name
        ? `<span class="font-mono">${esc(l.task.name)}</span>${tmin != null ? ` · ${tmin}${l.task.capS ? ` of ${Math.round(l.task.capS / 60)}` : ''} min in` : ''}${tn ? ` · task ${tn} of ${l.task.total}` : ''}${l.item && l.item.id ? ` (item ${esc(l.item.id)})` : ''}`
        : (l.state === 'yours' ? `${l.kept ? (l.inChat ? `Chat is using its engine (:${esc(l.kept.port)}) · ` : `its engine is still loaded (:${esc(l.kept.port)}): use it in Chat, no reload · `) : ''}reserved for you since ${esc(since(l.since))}${l.giveBackAt ? ` · goes back to ${esc(l.lane)} at ${esc(since(l.giveBackAt))} unless Chat uses it (${esc(l.idleMinutes)} min idle)` : ''}${(l.queued || []).length ? ` · its work is queued: ${l.queued.map((q) => '#' + esc(q.id)).join(', ')}` : ''}`
        : (l.state === 'stopping' ? `stopping #${esc(l.item && l.item.id)} and queueing the rest of its work…` : (l.since ? `since ${esc(since(l.since))}` : '')));
    let body = '';
    if (u.mode === 'confirm' && u.plan) {
        body = `<div class="mt-3 border-t border-gray-800 pt-3 space-y-2 text-sm text-gray-300">
            ${(u.plan.lines || []).map((x) => `<p>${esc(x)}</p>`).join('')}
            ${u.plan.refused ? `<p class="text-amber-300">${esc(u.plan.refused)}</p>` : ''}
            <div class="flex flex-wrap gap-2 pt-1">
                ${u.plan.ok ? `<button type="button" class="btn btn-primary" data-do="go" data-lane="${esc(l.lane)}">Pause now, continue later</button>` : ''}
                ${!u.plan.ok && u.plan.canForce ? `<button type="button" class="btn btn-danger" data-do="go-force" data-lane="${esc(l.lane)}">Stop it anyway</button>` : ''}
                <button type="button" class="btn" data-do="cancel" data-lane="${esc(l.lane)}">Cancel</button>
            </div></div>`;
    } else if (u.mode === 'ask') {
        body = `<div class="mt-3 border-t border-gray-800 pt-3 space-y-2 text-sm text-gray-300">
            <p>${esc(u.text)}</p>
            <div class="flex flex-wrap gap-2"><button type="button" class="btn btn-primary" data-do="ask-yes" data-lane="${esc(l.lane)}">Yes</button>
            <button type="button" class="btn" data-do="cancel" data-lane="${esc(l.lane)}">Cancel</button></div></div>`;
    } else if (u.mode === 'ask-stop') {
        body = `<div class="mt-3 border-t border-gray-800 pt-3 space-y-2 text-sm text-gray-300">
            <p>Your model is still running. Stop it and give ${esc((l.devices || []).join(', ') || 'the card')} back to ${esc(l.lane)}?</p>
            <div class="flex flex-wrap gap-2"><button type="button" class="btn btn-primary" data-do="stop-giveback" data-lane="${esc(l.lane)}">Stop it and give back</button>
            <button type="button" class="btn" data-do="giveback-only" data-lane="${esc(l.lane)}">Give back; my model is on another card</button>
            <button type="button" class="btn" data-do="cancel" data-lane="${esc(l.lane)}">Cancel</button></div></div>`;
    } else if (u.mode === 'busy') {
        body = `<p class="mt-3 text-sm text-gray-400">${esc(u.msg || 'working…')}</p>`;
    } else if (u.msg) {
        body = `<p class="mt-3 text-sm ${u.mode === 'error' ? 'text-red-300' : 'text-gray-400'}">${esc(u.msg)}</p>`;
    }
    if (l.error) body += `<p class="mt-2 text-sm text-red-300">${esc(l.error)}</p>`;
    if (l.state === 'yours' && !l.launchable && l.why) body += `<p class="mt-2 text-xs text-gray-500">Can't be relaunched from Chat: ${esc(l.why)}.</p>`;
    const buttons = u.mode ? '' : (l.actions || []).map((a, i) =>
        `<button type="button" class="btn ${a.style === 'primary' ? 'btn-primary' : a.style === 'danger' ? 'btn-danger' : ''}" data-do="action" data-i="${i}" data-lane="${esc(l.lane)}">${esc(a.label)}</button>`).join('');
    // every other lane (12-09, lib/lanelist.js): its plain name, its state in words since when, its actions
    if (l.kind === 'lane') {
        const ldot = { running: 'bg-emerald-400', idle: 'bg-gray-500', paused: 'bg-amber-400', lent: 'bg-indigo-400 animate-pulse' }[l.state] || 'bg-gray-500';
        return `<div class="bg-gray-900 border ${l.state === 'lent' ? 'border-indigo-500' : 'border-gray-800'} rounded-xl p-3 break-words min-w-0" data-lane-row="${esc(l.lane)}">
        <div class="flex flex-wrap items-center gap-2">
            <span class="h-2 w-2 rounded-full ${ldot}"></span>
            <span class="text-sm font-semibold text-gray-100">${esc(l.title || l.lane)}</span>
        </div>
        <div class="mt-1 text-xs text-gray-300">${esc(l.status || l.state)}${l.since ? ` · since ${esc(since(l.since))}` : ''}</div>
        ${l.state === 'running' ? expHtml(l.experiment) : ''}
        ${buttons ? `<div class="mt-2.5 flex flex-wrap gap-2">${buttons}</div>` : ''}
        ${body}
    </div>`;
    }
    return `<div class="bg-gray-900 border ${l.state === 'yours' ? 'border-indigo-500' : 'border-gray-800'} rounded-xl p-3 break-words min-w-0">
        <div class="flex flex-wrap items-center gap-2">
            <span class="h-2 w-2 rounded-full ${dot}"></span>
            <span class="text-sm font-semibold text-gray-100">${esc(shortCard(l.card) || l.lane)}</span>
            ${l.where === 'remote' ? '<span class="text-xs text-gray-500">remote</span>' : ''}
            <span class="text-xs text-gray-400">${esc(word)}</span>
        </div>
        <div class="mt-1 text-sm font-semibold text-gray-100 break-words">${esc(l.model || 'unknown model')}</div>
        ${expHtml(l.experiment)}
        <div class="mt-1.5 flex flex-wrap gap-1">${chips}</div>
        <div class="mt-1.5 text-xs text-gray-400">${task}</div>
        ${buttons ? `<div class="mt-2.5 flex flex-wrap gap-2">${buttons}</div>` : ''}
        ${body}
    </div>`;
}

function syncTriggers() {
    if (typeof document.querySelectorAll !== 'function') return;
    for (const el of document.querySelectorAll('#btn-choose-lanes, [data-open-lanes]')) {
        el.hidden = !LAB;
        if (el.classList) el.classList.toggle('hidden', !LAB);
    }
}

function render() {
    syncTriggers();
    if (!root) return;
    if (!modalOpen) { root.innerHTML = ''; return; }
    const lanes = last.lanes || [];
    const yours = lanes.filter((l) => l.state === 'yours').length;
    const busyN = lanes.filter((l) => l.state === 'running' || l.state === 'stopping').length;
    const lent = lanes.filter((l) => l.state === 'lent').length;
    const summary = `${lanes.length} local lane${lanes.length === 1 ? '' : 's'} · ${busyN} running${lent ? ` · ${lent} lent` : ''}${yours ? ` · ${yours} reserved` : ''}`;
    const body = lanes.length
        ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-3">${lanes.map(card).join('')}</div>`
        : '<div class="text-sm text-gray-400 py-6 text-center">No local GPU lanes reported yet.</div>';
    root.innerHTML = `<div class="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 md:p-6" data-do="backdrop" role="dialog" aria-modal="true" aria-label="Choose GPU card(s) and lanes">
        <div class="bg-gray-950 border border-gray-800 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden" data-lanes-dialog>
            <div class="px-4 py-3 border-b border-gray-800 flex items-center justify-between gap-3 shrink-0">
                <div class="min-w-0">
                    <div class="text-sm font-semibold text-gray-100">Choose card(s) &amp; lanes</div>
                    <div class="text-xs text-gray-400">${esc(summary)}</div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button type="button" class="btn btn-sm" data-do="refresh">Refresh</button>
                    <button type="button" class="btn btn-sm" data-do="close" aria-label="Close modal">Close</button>
                </div>
            </div>
            <div class="p-4 overflow-y-auto">${body}</div>
        </div>
    </div>`;
}

async function refresh(force = false) {
    if (!root || root.classList.contains('hidden') || document.hidden) return;   // nothing to draw while hidden (2026-12-07)
    if (!force && loadedOnce && !modalOpen) return;
    try {
        const r = await getJson(LIST);
        if (r.ok) { loadedOnce = true; last = r.body; render(); }
    } catch { /* the next run tries again */ }
}

function openModal() {
    if (!root) return false;
    modalOpen = true;
    render();
    refresh(true);
    return true;
}
function closeModal() {
    if (!modalOpen) return;
    modalOpen = false;
    render();
}

const laneOf = (lane) => (last.lanes || []).find((l) => l.lane === lane);
const setUi = (lane, v) => { if (v) ui.set(lane, v); else ui.delete(lane); render(); };

async function launch(lane, a) {
    setUi(lane, { mode: 'busy', msg: 'getting its command…' });
    const r = await getJson(a.launch);
    if (!r.body.ok) return setUi(lane, { mode: 'error', msg: r.body.why || r.body.error || 'it cannot be launched' });
    const start = (flags) => post('/api/start', { rawCommand: r.body.rawCommand, env: r.body.env || {}, ...(r.body.loopback === false ? { loopback: false } : {}), ...flags });
    let s = await start({});
    if (s.status === 409 && s.body.code === 'CARD_BUSY') return setUi(lane, { mode: 'error', msg: `${s.body.error} -- not started.` });
    if (s.status === 409 && s.body.code === 'UNAVAILABLE_HERE') return setUi(lane, { mode: 'error', msg: `${s.body.error} -- not started.` });
    if (!s.ok) return setUi(lane, { mode: 'error', msg: s.body.error === 'Running' ? 'a model is already running in Chat: stop it first' : (s.body.error || `the start was refused (${s.status})`) });
    setUi(lane, { msg: `starting ${r.body.model || 'it'} on ${(r.body.devices || []).join(', ')}, port ${r.body.port}` });
}

async function giveBack(lane, a) {
    setUi(lane, { mode: 'busy', msg: last.ownServer && a.stopOwn ? 'stopping your model, then resuming the lane…' : 'giving card back…' });
    const r = await post(a.post, { ...(a.body || {}), ...(a.stopOwn ? { stopModel: true } : {}) });
    setUi(lane, r.body.ok ? null : { mode: 'error', msg: r.body.reason || r.body.error || 'it could not be given back' });
    refresh(true);
}

async function runAction(lane, a) {
    if (a.launch) return launch(lane, a);
    if (a.plan) {
        setUi(lane, { mode: 'busy', msg: 'looking at what it is doing…' });
        const p = await getJson(a.plan);
        return setUi(lane, { mode: 'confirm', plan: p.body, action: a });
    }
    if (a.id === 'giveback' || a.stopOwn) return giveBack(lane, a);
    setUi(lane, { mode: 'busy', msg: 'working…' });
    const r = await post(a.post, a.body);
    setUi(lane, r.body.ok === false ? { mode: 'error', msg: r.body.refused || r.body.reason || r.body.error } : (r.body.note ? { msg: r.body.note } : null));
    return refresh(true);
}

root?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-do]');
    if (!b) return;
    if (b.dataset.do === 'backdrop') { if (ev.target === b) closeModal(); return; }
    const lane = b.dataset.lane;
    const l = lane ? laneOf(lane) : null;
    const what = b.dataset.do;
    try {
        if (what === 'close') return closeModal();
        if (what === 'refresh') return refresh(true);
        if (what === 'cancel') return setUi(lane, null);
        if (!l) return;
        if (what === 'action') {
            const a = (l.actions || [])[Number(b.dataset.i)];
            if (!a) return;
            if (a.confirm) return setUi(lane, { mode: 'ask', text: a.confirm, action: a });
            return runAction(lane, a);
        }
        const u = ui.get(lane) || {};
        if (what === 'ask-yes') return runAction(lane, { ...u.action, confirm: null });
        if (what === 'go' || what === 'go-force') {
            setUi(lane, { mode: 'busy', msg: 'pausing the lane and stopping its task…' });
            const r = await post(u.action.post, { ...u.action.body, force: what === 'go-force' });
            setUi(lane, r.body.ok ? null : { mode: 'error', msg: r.body.refused || r.body.error || 'refused' });
            return refresh(true);
        }
        if (what === 'stop-giveback' || what === 'giveback-only') return giveBack(lane, u.action);
    } catch (err) {
        setUi(lane, { mode: 'error', msg: err.message });
    }
});

globalThis.LaneEngines = { enabled: LAB, openModal, closeModal, isOpen: () => modalOpen, syncTriggers, render, card };
syncTriggers();
if (root && typeof document.addEventListener === 'function') {
    document.addEventListener('click', (ev) => {
        if (ev.target && typeof ev.target.closest === 'function' && ev.target.closest('#btn-choose-lanes, [data-open-lanes]')) openModal();
    });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && modalOpen) closeModal(); });
}
if (root && globalThis.Poll) globalThis.Poll.every(refresh, POLL_MS, { now: true });
// shown again (the Chat tab opened): sync triggers / close if hidden
if (root) new MutationObserver(() => { if (root.classList.contains('hidden')) closeModal(); else if (modalOpen) refresh(true); }).observe(root, { attributes: true, attributeFilter: ['class'] });

export { render, card, openModal, closeModal };
