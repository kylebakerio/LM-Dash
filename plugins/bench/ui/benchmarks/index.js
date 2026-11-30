// The Lab tab's codebench views (2026-11-29, the redesign; until then the "quality · codebench" sub-tab of the Bench tab).
// ui/lab/view.html carries the card #bench-card-codebench and the Lab's nav (Live · Queue · Runs, Auto-queue rules, New
// run: data-lab-view buttons); this module draws Live, Queue, Runs, New run's kick-off and Auto-queue rules into the card,
// and two views that moved to Results into Results' own pages (ui/models/view.html): the config board
// (#results/by-config, "Leaderboard, by config") and Experiments (#results/experiments). The view last used is
// localStorage 'lab_view'.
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
import { api, pollEvery } from './util.js';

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
    const VIEWS = ['runs', 'live', 'kickoff', 'autoqueue', 'queue'];
    const toView = (v) => (v === 'new' ? 'kickoff' : v);
    const toRoute = (v) => (v === 'kickoff' ? 'new' : v);

    card.innerHTML = `
        <div class="flex items-center justify-between">
            <h3 id="cb-view-title" class="text-xs font-bold text-gray-400 uppercase tracking-wider"></h3>
            <span id="cb-live-badge" class="text-[10px] text-gray-500"></span>
        </div>
        <div id="cb-view-runs" class="space-y-2"></div>
        <div id="cb-view-live" class="hidden space-y-2"></div>
        <div id="cb-view-kickoff" class="hidden space-y-2"></div>
        <div id="cb-view-autoqueue" class="hidden space-y-2"></div>
        <div id="cb-view-queue" class="hidden space-y-2"></div>`;
    const TITLE = { runs: 'Runs <span class="text-gray-600 normal-case font-normal">— every codebench run (~/code/codebench)</span>',
        live: 'Live', kickoff: 'New run <span class="text-gray-600 normal-case font-normal">— codebench</span>', autoqueue: 'Auto-queue rules', queue: 'Queue' };
    const labNav = [...document.querySelectorAll('[data-lab-view]')];
    const suitesEl = document.getElementById('lab-suites');
    // the two views that moved to Results (their containers are Results' pages)
    const boardEl = document.getElementById('cb-view-board');
    const expEl = document.getElementById('cb-view-experiments');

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
    const kickoff = createKickoffView(card.querySelector('#cb-view-kickoff'), { onStarted: () => go({ view: 'live' }) });
    // The quality master list (Results › Leaderboard, by config). Clicking a row lands on that config's run in Lab › Runs.
    const board = boardEl ? createBoardView(boardEl, { onOpenRun: (dir) => go({ view: 'runs', dir }) }) : { load() {}, refresh() {} };
    // Auto queue (ui/autoqueue/): loaded on first use, so a problem there can never blank the other views.
    let autoQueue = null;
    function loadAutoQueue() {
        const el = card.querySelector('#cb-view-autoqueue');
        (autoQueue ? Promise.resolve(autoQueue) : import('../autoqueue/index.js').then((m) => (autoQueue = m.createAutoQueueView(el))))
            .then((v) => v.load())
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Auto queue failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    // Queue (ui/benchmarks/queue.js): the benchmark queue's rows (bench.sqlite, run by codebench/tools/queue_runner.py). Lazy, like Auto queue.
    let queueView = null;
    function loadQueue() {
        const el = card.querySelector('#cb-view-queue');
        (queueView ? Promise.resolve(queueView) : import('./queue.js').then((m) => (queueView = m.createQueueView(el, {
            onOpenLive: (dir) => go(dir ? { view: 'live', dir } : { view: 'live' }), onOpenRun: (dir) => go({ view: 'runs', dir }) }))))
            .then((v) => v.load())
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Queue failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    // Experiments (ui/benchmarks/experiments.js): side experiments kept out of mainline results. Lazy, like Auto queue.
    let experiments = null;
    function loadExperiments() {
        const el = expEl;
        if (!el) return;
        (experiments ? Promise.resolve(experiments) : import('./experiments.js').then((m) => (experiments = m.createExperimentsView(el, { onOpenTask: (dir, task, v) => openTaskInLive(dir, task, v) }))))
            .then((v) => v.load())
            .catch((e) => { el.innerHTML = `<div class="text-xs text-red-300">Experiments failed to load: ${String(e && e.message).replace(/</g, '&lt;')}</div>`; });
    }
    const badge = card.querySelector('#cb-live-badge');
    let view = null; let active = false; let es = null; let pollTimer = null;   // view: null until the first route is drawn

    function setView(v) {
        view = v;
        for (const b of labNav) {
            const on = toView(b.dataset.labView) === v;
            if (b.classList.contains('seg-btn')) b.className = on ? ON : OFF;
            else b.classList.toggle('is-active', on);
        }
        for (const k of VIEWS) card.querySelector('#cb-view-' + k).classList.toggle('hidden', k !== v);
        const t = card.querySelector('#cb-view-title'); if (t) t.innerHTML = TITLE[v] || '';
        badge.classList.toggle('hidden', v === 'live');   // Live's own lane strip says it
        if (suitesEl) suitesEl.classList.toggle('hidden', v !== 'kickoff');   // New run: the public suites too
        if (v === 'runs') runs.refresh();
        if (v === 'live') live.show(); else live.hide();
        if (v === 'kickoff') kickoff.load();
        if (v === 'autoqueue') loadAutoQueue();
        if (v === 'queue') loadQueue(); else if (queueView) queueView.hide();
        try { localStorage.setItem('lab_view', toRoute(v)); } catch { /* private mode */ }
    }
    // A nav button returns to that view as you left it (a run still open in the list), and refreshes it when it is
    // already the one on show.
    labNav.forEach((b) => b.addEventListener('click', () => {
        const hash = here({ view: b.dataset.labView });
        nav.go(nav.last(hash) || hash, { again: 'view' });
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
    // Results › by config and Experiments: drawn when their page opens.
    let shownPage = null;
    nav.on((r, info) => {
        if (r.tab === 'models') {
            if (r.page !== shownPage || info.again) {
                if (r.page === 'by-config') board.load();
                if (r.page === 'experiments') loadExperiments();
            }
            shownPage = r.page || null;
            return;
        }
        shownPage = null;
        if (r.tab !== 'lab') return;        // the Lab going out of sight: the observer above
        const fresh = !info.prev || info.prev.tab !== 'lab';   // coming to the Lab from another tab
        activate();
        r = { ...r, view: toView(r.view) };
        if (r.chat) live.setTextMode('chat');   // an old /#livechat link (the live chat was a top-level tab until 2026-09-25): Live, with the chat on
        if (r.view !== view || fresh || info.again) setView(r.view);
        if (r.view === 'runs') runs.show(r.dir || null);
        if (r.view === 'live') {
            if (r.task) { if (!(live.viewing && live.viewing.dir === r.dir && live.viewing.task === r.task)) live.viewTask(r.dir, r.task, { open: openAcc }); }
            else {
                if (live.viewing) live.backToLive();   // the running task, not a finished one left on screen
                const b = live.snapshot && live.snapshot.battery;
                if (r.dir && (r.dir !== live.chosen || !b || b.name !== r.dir)) live.choose(r.dir);   // also when it is the chosen one but not (yet) the one drawn
            }
        }
        openAcc = null;
    });
    // Modest background badge so a running battery is visible from the other Bench sub-tabs
    // once this one has been opened; nothing is fetched until then (no cost when unused).
    window.addEventListener('beforeunload', () => { if (pollTimer) pollTimer.stop(); if (es) es.close(); });
}
