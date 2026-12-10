// The Lab tab's codebench views (2026-11-29, the redesign; until then the "quality · codebench" sub-tab of the Bench tab).
// ui/lab/view.html carries the card #bench-card-codebench and the Lab's nav (Live · Queue · Runs · Experiments, Auto-queue rules,
// New run: data-lab-view buttons); this module draws Live, Queue, Runs and Experiments (#lab/experiments: back in the Lab 2026-12-03,
// Kyle: "i thought the experiments tab was in the lab...?") into the card, New run's kick-off and Auto-queue rules into the panel
// #lab-panel (2026-12-02, the mockup's board 2: they open beside the view they were opened from, which keeps running behind them),
// and the config board into a Results page (ui/models/view.html: #results/by-config, "Leaderboard, by config"). The view last used
// (Live, Queue, Runs or Experiments; never a panel) is localStorage 'lab_view'.
// The card IS the battery list: there is no "Runs" button to click, because the run list is
// not somewhere you navigate to. Clicking a battery drills into its task rows; the breadcrumb comes
// back. Leaderboard, Live and Kick off are alternate views of the same card, reached by their own buttons.
// A TASK, from anywhere (2026-09-30, Kyle: "when I click a completed task, I don't want to jump to this
// transcript page"), opens Live showing that finished task (live.viewTask): the battery list's rows,
// Live's own TASKS table, a battery cell on a model's page and the Experiments list. The
// separate Transcript/Result page is no longer reachable; its tabs are accordions in Live.
// NAVIGATION (2026-10-06, Kyle: "all clicks to navigate anywhere in the app should use navigation properly such
// that the browser 'back' functionality correctly works as expected"): every view, battery and task here is a
// route under #bench/codebench (ui/shared/route.js lists them). A click only asks the router to go to one (go);
// the route handler at the end of init() draws what the route names -- for a click, Back/Forward, a link from
// the Models tab and a reload alike. Nothing below switches a view any other way.
import { createRunsView } from './runs.js';
import { createBoardView } from './board.js';
import { createLiveView } from './live.js';
import { createKickoffView } from './kickoff.js';
import { api, pollEvery, loadingHtml } from './util.js';

// THE PANEL (#lab-panel, 2026-12-02): New run and Auto-queue rules beside the view they were opened from, as the
// Leaderboard's row drawer sits beside its table (curated.js .cu-drawer): fixed to the right, below the header, scrolling on
// its own. Auto-queue's settings and proposal are two columns on a wide screen, so its panel is wider. Where the screen has
// room (1400 px and up) New run sits BESIDE the view: the Lab makes room for it, so the Lab's own nav and buttons and the
// queue's filters stay in reach; narrower, and for Auto-queue's wide panel, it lies over the view. On a phone it is the
// whole screen. On E-ink its edge is a black line, not a shadow (a grey shadow barely shows there). Kept here, not in
// tailwind.src.css, so the panel needs no CSS rebuild.
export const LAB_PANEL_CSS = `#lab-panel { position: fixed; z-index: 40; top: 4.5rem; right: 1rem; bottom: 1rem; margin: 0; width: min(46rem, calc(100vw - 2rem));
  overflow-y: auto; overscroll-behavior: contain; padding: 0 1.1rem 1.1rem; box-shadow: 0 12px 40px rgba(0, 0, 0, .45); outline: none; }
#lab-panel[data-panel="autoqueue"] { width: min(66rem, calc(100vw - 2rem)); }
#lab-panel .lab-panel-head { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: .5rem; margin: 0 -1.1rem .9rem;
  padding: .7rem .6rem .7rem 1.1rem; background: var(--surface-1); border-bottom: 1px solid var(--border); }
#lab-panel .lab-panel-head .btn { min-width: 2.25rem; min-height: 2.25rem; display: inline-flex; align-items: center; justify-content: center; }
@media (min-width: 1400px) { #lab-view[data-panel="kickoff"] { padding-right: calc(46rem + 2rem); } }
#lab-panel label, #lab-panel select, #lab-panel input { max-width: 100%; }
:root[data-theme="light"][data-motion="off"] #lab-panel { box-shadow: none; border: 2px solid #000; }
:root[data-theme="light"][data-motion="off"] #lab-panel .lab-panel-head { border-bottom: 2px solid #000; }
@media (max-width: 639.98px) { #lab-panel, #lab-panel[data-panel], :root[data-theme="light"][data-motion="off"] #lab-panel { top: 0; right: 0; bottom: 0; left: 0; width: auto; z-index: 55; border-radius: 0; border: 0; box-shadow: none; } }`;
function injectPanelCss() {
    if (document.getElementById('lab-panel-css')) return;
    const st = document.createElement('style');
    st.id = 'lab-panel-css';
    st.textContent = LAB_PANEL_CSS;
    document.head.appendChild(st);
}

const card = document.getElementById('bench-card-codebench');
if (card) init();
watchQueueCounts();

// HOW MUCH IS RUNNING AND WAITING (2026-11-29, the redesign's "4 running · 270 queued"): GET /api/queue/counts (one grouped
// count, not the queue) every 20 s while the page is visible, on every tab: the Lab tab's button says how many items are
// running, the Queue button how many wait, the Lab header all of it. A server older than the route (404) is not asked again.
function watchQueueCounts() {
    const tab = document.getElementById('tab-lab');
    let poller = null;
    const paint = (c) => {
        const run = c.running || 0, wait = c.pending || 0, held = c.held || 0;
        const words = `${run} running · ${wait} queued${held ? ` · ${held} held` : ''}${c.pausedLanes && c.pausedLanes.length ? ` · paused: ${c.pausedLanes.join(', ')}` : ''}`;
        if (tab) {
            let b = tab.querySelector('[data-lab-count]');
            if (!b) { b = document.createElement('span'); b.dataset.labCount = ''; b.className = 'ml-0.5 px-1.5 rounded-full text-[10px] leading-4 font-mono bg-indigo-400/15 text-indigo-300'; tab.appendChild(b); }
            b.textContent = run ? String(run) : '';
            b.classList.toggle('hidden', !run);
            tab.title = `Lab: ${words}`;
        }
        const q = document.getElementById('lab-queue-count');
        if (q) q.textContent = wait ? String(wait) : '';
        const h = document.getElementById('lab-counts');
        if (h) h.textContent = words;
    };
    poller = pollEvery(async () => {
        const c = await api('/api/queue/counts');
        if (c && !c.error) paint(c);
        else if (c && /unknown queue route|404/.test(String(c.error))) poller.stop();   // a server from before the route
    }, 20000, { now: true });
}

function init() {
    const ON = 'seg-btn is-on';   // .seg-btn: tailwind.src.css
    const OFF = 'seg-btn';
    // the Lab's own views, in the card; New run's kick-off is 'new' in the URL ('kickoff' inside, as its module is named)
    const VIEWS = ['runs', 'live', 'queue', 'experiments'];
    // the panels, beside the card's view (#lab-panel): New run and Auto-queue rules
    const PANELS = ['kickoff', 'autoqueue'];
    const toView = (v) => (v === 'new' ? 'kickoff' : v);
    const toRoute = (v) => (v === 'kickoff' ? 'new' : v);

    card.innerHTML = `
        <div class="flex items-center justify-between">
            <h3 id="cb-view-title" class="text-xs font-bold text-gray-400 uppercase tracking-wider"></h3>
            <span id="cb-live-badge" class="text-[10px] text-gray-500"></span>
        </div>
        <div id="cb-view-runs" class="space-y-2"></div>
        <div id="cb-view-live" class="hidden space-y-2"></div>
        <div id="cb-view-queue" class="hidden space-y-2"></div>
        <div id="cb-view-experiments" class="hidden space-y-2"></div>`;
    const TITLE = { runs: 'Runs <span class="text-gray-600 normal-case font-normal">— every codebench run (~/code/codebench)</span>',
        live: 'Live', queue: 'Queue', experiments: 'Experiments <span class="text-gray-600 normal-case font-normal">— what each asks, how, what it found, its update log and its runs</span>' };
    const PANEL_TITLE = { kickoff: 'New run <span class="text-gray-500 font-normal text-[12px]">· codebench</span>', autoqueue: 'Auto-queue rules' };
    const labNav = [...document.querySelectorAll('[data-lab-view]')];
    const suitesEl = document.getElementById('lab-suites');
    // The panel (ui/lab/view.html). A page without it (an older view.html) still gets both views: in the card, as before.
    const panelEl = document.getElementById('lab-panel');
    const panelBody = panelEl ? panelEl.querySelector('#lab-panel-body') : card;
    panelBody.insertAdjacentHTML('beforeend', `
        <div id="cb-view-kickoff" class="hidden space-y-2"></div>
        <div id="cb-view-autoqueue" class="hidden space-y-2"></div>`);
    if (panelEl) injectPanelCss();
    // the config board moved to Results (its container is a Results page); Experiments is the card's own view (12-03)
    const boardEl = document.getElementById('cb-view-board');
    const expEl = card.querySelector('#cb-view-experiments');

    const nav = window.Nav;
    const here = (o) => window.Route.format({ tab: 'lab', ...o, view: toRoute(o.view) });
    const go = (o) => nav.go(here(o));
    const onLive = (r) => r.tab === 'lab' && r.view === 'live' && !r.task;
    // Every "open this task" lands here: Live, viewing it (`view` 'verify' opens its Verify accordion).
    let openAcc = null;   // which accordion the task being opened should show; not part of the route
    const openTaskInLive = (dir, task, view) => { openAcc = view === 'verify' ? 'verify' : null; go({ view: 'live', dir, task }); };
    const runs = createRunsView(card.querySelector('#cb-view-runs'), {
        onOpenTask: (dir, task, view) => openTaskInLive(dir, task, view),
        onOpenRun: (dir) => go({ view: 'runs', dir }),
        onBack: () => nav.up(here({ view: 'runs' })),
    });
    const live = createLiveView(card.querySelector('#cb-view-live'), {
        onTask: (dir, task) => openTaskInLive(dir, task),      // Live's own TASKS table: a finished task, in place
        onBack: () => nav.up(here({ view: 'live' }), onLive),  // "← back to the running task"
        // The lane switcher. The entry being left may only say "live" (whichever battery is newest): record the
        // battery it was showing first, so Back returns to that one and not to the one chosen here.
        onBattery: (dir) => {
            const c = nav.current(), b = live.snapshot && live.snapshot.battery;
            if (c && onLive(c) && !c.dir && b && b.name) nav.note(here({ view: 'live', dir: b.name }));
            go({ view: 'live', dir });
        },
    });
    const kickoff = createKickoffView(panelBody.querySelector('#cb-view-kickoff'), { onStarted: () => go({ view: 'live' }) });
    // The quality master list (Results › Leaderboard, by config). Clicking a row lands on that config's run in Lab › Runs.
    const board = boardEl ? createBoardView(boardEl, { onOpenRun: (dir) => go({ view: 'runs', dir }) }) : { load() {}, refresh() {} };
    // Auto queue (ui/autoqueue/): loaded on first use, so a problem there can never blank the other views.
    let autoQueue = null;
    function loadAutoQueue() {
        const el = panelBody.querySelector('#cb-view-autoqueue');
        (autoQueue ? Promise.resolve(autoQueue) : import('../autoqueue/index.js').then((m) => (autoQueue = m.createAutoQueueView(el))))
            .then((v) => v.load())
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Auto queue failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    // Queue (ui/benchmarks/queue.js): the benchmark queue's rows (bench.sqlite, run by codebench/tools/queue_runner.py). Lazy, like Auto queue.
    let queueView = null;
    function loadQueue() {
        const el = card.querySelector('#cb-view-queue');
        if (!queueView && !el.firstChild) el.innerHTML = loadingHtml('Loading the queue…');   // at once: queue.js (a large module) is fetched before the view can draw anything
        (queueView ? Promise.resolve(queueView) : import('./queue.js').then((m) => (queueView = m.createQueueView(el, {
            onOpenLive: (dir) => go(dir ? { view: 'live', dir } : { view: 'live' }), onOpenRun: (dir) => go({ view: 'runs', dir }) }))))
            .then((v) => v.load())
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Queue failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    // Experiments (ui/benchmarks/experiments.js): side experiments kept out of mainline results. Lazy, like Auto queue.
    let experiments = null;
    // exp: one experiment's id (#lab/experiments/<id>), or null for the summary cards; reload: ask the server again (a fresh visit, the nav again)
    function loadExperiments(exp = null, reload = false) {
        const el = expEl;
        if (!el) return;
        (experiments ? Promise.resolve(experiments) : import('./experiments.js').then((m) => (experiments = m.createExperimentsView(el, { onOpenTask: (dir, task, v) => openTaskInLive(dir, task, v) }))))
            .then((v) => v.show(exp, { reload }))
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Experiments failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    const badge = card.querySelector('#cb-live-badge');
    let view = null; let active = false; let es = null; let pollTimer = null;   // view: null until the first route is drawn
    let panel = null;            // the panel on show beside the view: 'kickoff' | 'autoqueue' | null
    let behindHash = null;       // the address of the view behind it, where closing the panel returns
    let opener = null;           // what had focus when the panel opened (focus goes back there when it closes)

    // the card's view: Live, Queue or Runs. A panel never changes it, so Live keeps following its run behind one.
    function setView(v) {
        view = v;
        for (const b of labNav) if (b.classList.contains('seg-btn')) b.className = toView(b.dataset.labView) === v ? ON : OFF;
        for (const k of VIEWS) card.querySelector('#cb-view-' + k).classList.toggle('hidden', k !== v);
        const t = card.querySelector('#cb-view-title'); if (t) t.innerHTML = TITLE[v] || '';
        badge.classList.toggle('hidden', v === 'live');   // Live's own lane strip says it
        if (v === 'runs') runs.refresh();
        if (v === 'live') live.show(); else live.hide();
        if (v === 'queue') loadQueue(); else if (queueView) queueView.hide();
        try { localStorage.setItem('lab_view', toRoute(v)); } catch { /* private mode */ }
    }
    // the panel: New run, Auto-queue rules, or none
    function setPanel(p) {
        const was = panel;
        panel = p;
        for (const b of labNav) if (!b.classList.contains('seg-btn')) { const on = toView(b.dataset.labView) === p; b.classList.toggle('is-active', on); b.setAttribute('aria-expanded', String(on)); }
        for (const k of PANELS) panelBody.querySelector('#cb-view-' + k).classList.toggle('hidden', k !== p);
        if (suitesEl) suitesEl.classList.toggle('hidden', p !== 'kickoff');   // New run: the public suites too
        if (p === 'kickoff') kickoff.load();
        if (p === 'autoqueue') loadAutoQueue();
        if (!panelEl) return;
        panelEl.dataset.panel = p || '';
        const labEl = document.getElementById('lab-view');
        if (labEl) labEl.dataset.panel = p || '';
        panelEl.querySelector('#lab-panel-title').innerHTML = p ? PANEL_TITLE[p] : '';
        panelEl.classList.toggle('hidden', !p);
        if (p && p !== was) {
            if (!was) opener = document.activeElement;
            panelEl.scrollTop = 0;
            try { panelEl.focus({ preventScroll: true }); } catch { /* old browser */ }
        }
        if (!p && was) {
            if (opener && opener.isConnected && (!document.activeElement || document.activeElement === document.body || panelEl.contains(document.activeElement))) {
                try { opener.focus({ preventScroll: true }); } catch { /* gone */ }
            }
            opener = null;
        }
    }
    // Closing returns to the view behind: Back when that is the entry before (so Back never reopens the panel), else a step.
    const closePanel = () => nav.up(behindHash || here(window.Route.labBehind()), (r) => r.tab === 'lab' && VIEWS.includes(toView(r.view)));
    if (panelEl) {
        panelEl.querySelector('#lab-panel-close').addEventListener('click', closePanel);
        panelEl.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); closePanel(); } });
    }
    // A nav button returns to that view as you left it (a run still open in the list), and refreshes it when it is
    // already the one on show.
    // From one panel to the other: the same history entry, so closing (or Back) still lands on the view behind.
    labNav.forEach((b) => b.addEventListener('click', () => {
        const hash = here({ view: b.dataset.labView });
        const swap = panel && PANELS.includes(toView(b.dataset.labView)) && toView(b.dataset.labView) !== panel;
        nav.go(nav.last(hash) || hash, swap ? { replace: true } : { again: 'view' });
    }));

    function updateBadge(s) {
        if (!s) return;
        badge.textContent = s.running ? `live: ${s.battery ? s.battery.name : ''} ${s.current ? '· ' + s.current.task : ''} · ${s.done}/${s.total || '?'}` : (s.startedAt ? 'last battery finished' : '');
        // the Lab nav's "Live 3": how many batteries are running (SSE snapshots carry no list: keep the last one's count)
        const liveCount = document.getElementById('lab-live-count');
        if (liveCount && Array.isArray(s.batteries)) liveCount.textContent = s.batteries.length ? String(s.batteries.length) : '';
        else if (liveCount && !s.running) liveCount.textContent = '';
    }
    let pollingLive = false;
    async function pollLive() {
        if (pollingLive) return;
        pollingLive = true;
        const s = await api('/api/codebench/live').finally(() => { pollingLive = false; });
        if (!s.error) { live.update(s); updateBadge(s); return; }
        live.setError(s);
        // nothing drawn yet: ask again soon, not at the next 15 s tick (a signed-out page stays as it is)
        if (!live.snapshot && s.errorKind !== 'auth') setTimeout(pollLive, 2000);
    }
    function openSse() {
        if (es) return;
        try {
            es = new EventSource('/api/status');   // own connection: script.js's watchdog recreates its EventSource and would drop a listener
            es.addEventListener('codebench', (e) => {
                let m; try { m = JSON.parse(e.data).codebench || {}; } catch { return; }   // server4.js wraps {event, live} in the normal state envelope under `codebench`
                if (m.live) { live.update(m.live); updateBadge(m.live); }
                const ev = m.event && m.event.ev;
                if (ev === 'task_done' || ev === 'battery_done' || ev === 'process_exit') { if (view === 'runs') runs.refresh(); if (shownPage === 'by-config') board.refresh(); }
            });
            // Plain state frames: `external` carries the unmanaged server's live rates (server4.js pollExternalSlots).
            es.onmessage = (e) => { let j; try { j = JSON.parse(e.data); } catch { return; } live.setLiveTps(j && j.external); };
            es.onerror = () => { /* EventSource reconnects on its own; the poll below covers the gap */ };
        } catch { es = null; }
    }

    function activate() {
        if (!active) { active = true; openSse(); pollTimer = pollEvery(pollLive, 15000, { now: true }); }   // (Runs asks for its 8 MB list when it is on show)
    }

    // Leaving the Lab only hides #lab-view (script.js), which never reaches setView: watch it, so the Live view stops
    // polling and its live chat closes its stream while not on screen.
    const labView = document.getElementById('lab-view');
    if (labView) new MutationObserver(() => {
        if (labView.classList.contains('hidden')) live.hide();
        else if (active && view === 'live') live.show();
    }).observe(labView, { attributes: true, attributeFilter: ['class'] });
    // The route handler: the one place a view, run or task comes on show (the Lab's nav asks the router; the view the
    // Lab opens on when the route names none -- the last used, localStorage 'lab_view' -- is filled in by the router).
    // Results › by config: drawn when its page opens.
    let shownPage = null;
    nav.on((r, info) => {
        if (r.tab === 'models') {
            if (r.page !== shownPage || info.again) {
                if (r.page === 'by-config') board.load();
            }
            shownPage = r.page || null;
            return;
        }
        shownPage = null;
        if (r.tab !== 'lab') return;        // the Lab going out of sight: the observer above
        const fresh = !info.prev || info.prev.tab !== 'lab';   // coming to the Lab from another tab
        activate();
        // A panel: beside the view it was opened from. Opened by a link (nothing drawn yet, or from another tab), that is
        // the view last used (Route.labBehind, which the queue grid asks too).
        if (PANELS.includes(toView(r.view))) {
            const under = window.Route.labBehind();
            if (view == null || fresh) { behindHash = behindHash || here(under); showView({ ...under, view: toView(under.view) }, info, fresh); }
            setPanel(toView(r.view));
            return;
        }
        window.Route.setLabBehind(r);
        behindHash = here(r);
        if (panel) setPanel(null);
        showView({ ...r, view: toView(r.view) }, info, fresh);
        openAcc = null;
    });
    // the card's view for a route (Live, Queue or Runs), with its run or task
    function showView(r, info, fresh) {
        if (r.chat) live.setTextMode('chat');   // an old /#livechat link (the live chat was a top-level tab until 2026-09-25): Live, with the chat on
        const again = r.view !== view || fresh || info.again;
        if (again) setView(r.view);
        if (r.view === 'runs') runs.show(r.dir || null);
        if (r.view === 'experiments') loadExperiments(r.exp || null, again);   // the cards, or one experiment
        if (r.view === 'live') {
            if (r.task) { if (!(live.viewing && live.viewing.dir === r.dir && live.viewing.task === r.task)) live.viewTask(r.dir, r.task, { open: openAcc }); }
            else {
                if (live.viewing) live.backToLive();   // the running task, not a finished one left on screen
                const b = live.snapshot && live.snapshot.battery;
                if (r.dir && (r.dir !== live.chosen || !b || b.name !== r.dir)) live.choose(r.dir);   // also when it is the chosen one but not (yet) the one drawn
            }
        }
    }
    // Modest background badge so a running battery is visible from the other Bench sub-tabs
    // once this one has been opened; nothing is fetched until then (no cost when unused).
    window.addEventListener('beforeunload', () => { if (pollTimer) pollTimer.stop(); if (es) es.close(); });
}
