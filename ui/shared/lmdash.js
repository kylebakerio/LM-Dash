// The page's plugin API (2026-11-26; docs/plugins.md "The page"): what a plugin's page scripts use instead of reaching
// into script.js. Loaded after the core's shared scripts (Route) and before the plugins' early scripts and script.js.
//
//   LMDash.tabs                  the plugin tabs on this page, in nav order (the server put their buttons in: lib/pluginpage.js)
//   LMDash.plugins               the plugins on this page (each one's nav buttons carry data-plugin), no request needed
//   LMDash.hasPlugin(name)       is it loaded? The core's lab-only pieces (the lanes above the chat, the take-over's
//                                give-back clock, "Take over a lane", push alerts) show only with 'bench' (2026-12-07)
//   LMDash.onTab(id, {show, hide})  the tab opens: show(route, {prev, again}) -- for its first route and every one after
//                                   while it is open; another tab opens: hide()
//   LMDash.onStream(name, fn)    a named event on the status stream (`event: <name>`, a plugin's own): fn(value, data),
//                                value = data[name]. Kept across the page's reconnects.
//   LMDash.lanes()               the latest lanes answer (GET /api/lanes/live's body, as the stream's lanes tick and the
//                                server's phase edges bring it) with `at` (when the page got it), or null
//   LMDash.onLanes(fn)           fn(answer) on each one, as it arrives
//   LMDash.on(event, fn)         the page's own events (PAGE_EVENTS below)
//   LMDash.provide(name, value)  what a plugin adds to a core feature, by the feature's name (PROVIDED below); the core
//   LMDash.provider(name)        asks for it when it needs it, so the plugin's script may load after the core's
//
// Each plugin tab is a route word (#<id>, #<id>/a/b -> {tab: id, path: ['a', 'b']}) unless its early script gives it its
// own grammar first: Route.addTab(id, {parse, format, resolve, words}) (ui/shared/route.js).
(function (root) {
    const doc = root.document;
    const tabs = doc ? [...doc.querySelectorAll('[data-plugin-tab]')].map((b) => b.getAttribute('data-plugin-tab')) : [];
    // Kyle 2026-12-07: "Tools that are lab only should just go but not be visible in the UI unless the bench plugin is
    // active." The page knows its plugins from the nav buttons the server put in (no plugin, no button, no request).
    const plugins = doc ? [...new Set([...doc.querySelectorAll('[data-plugin]')].map((b) => b.getAttribute('data-plugin')).filter(Boolean))] : [];
    if (root.Route) for (const id of tabs) if (!root.Route.TABS.includes(id)) root.Route.addTab(id);

    // The page's own events a plugin may follow (LMDash.on), told by script.js:
    //   progress        {phase: 'prefill' | 'gen', text, ...numbers}: the dashboard's own server's request, in the words of
    //                   the top strip; prefill also {progress (0..1), tps, nTokens}, gen {tps, nDecoded} (2026-12-07)
    //   completion      the Monitor row of a finished request (the status stream's COMPLETION payload)
    //   telemetry-rate  ms: the recording rate changed (the sidebar's rate switch)
    //   omni-smoothing  on: the telemetry charts' smoothing switch changed
    const PAGE_EVENTS = ['progress', 'completion', 'telemetry-rate', 'omni-smoothing'];
    // The core features a plugin can add to (2026-11-26):
    //   profilepicker.rank   the launcher's profile picker ranks its models (ui/profilepicker/index.js says what it takes)
    //   monitor.transcript   Monitor's server cards open a lane's live conversation (2026-11-29): {mount(host, lane) ->
    //                        {unmount()}, liveHref(lane) -> a link or null}; host has a height, lane is a lanes answer's
    //                        record (script.js syncMonitorTranscript)
    const PROVIDED = ['profilepicker.rank', 'monitor.transcript'];
    const providers = new Map();
    const pageFns = new Map(PAGE_EVENTS.map((e) => [e, []]));
    const streamFns = new Map();   // event name -> [listener]
    const lanesFns = [];
    let lanes = null;
    const tabFns = new Map();      // tab id -> {show, hide}
    let source = null;
    let onAny = null;

    function onStream(name, fn) {
        if (!/^[a-z][a-z0-9-]*$/.test(String(name)) || typeof fn !== 'function') throw new Error('LMDash.onStream(name, fn): a slug and a function');
        const listener = (e) => {
            if (onAny) onAny();
            let data;
            try { data = JSON.parse(e.data); } catch (err) { return; }
            try { fn(data ? data[name] : undefined, data); } catch (err) { if (root.console) root.console.error(`stream event ${name} handler failed`, err); }
        };
        if (!streamFns.has(name)) streamFns.set(name, []);
        streamFns.get(name).push(listener);
        if (source) source.addEventListener(name, listener);
    }

    function onTab(id, fns) {
        if (!tabs.includes(id)) return;   // not this page's (its plugin is not loaded)
        tabFns.set(id, { show: (fns && fns.show) || (() => {}), hide: (fns && fns.hide) || (() => {}) });
    }

    root.LMDash = {
        tabs,
        plugins,
        hasPlugin: (name) => plugins.includes(String(name)),
        onStream,
        onTab,
        lanes: () => lanes,
        on(event, fn) {
            if (!pageFns.has(event) || typeof fn !== 'function') throw new Error(`LMDash.on(event, fn): event is one of ${PAGE_EVENTS.join(', ')}`);
            pageFns.get(event).push(fn);
        },
        // the core's side (script.js): one of PAGE_EVENTS happened
        _emit(event, value) {
            for (const fn of pageFns.get(event) || []) { try { fn(value); } catch (err) { if (root.console) root.console.error(`page event ${event} handler failed`, err); } }
        },
        onLanes(fn) { if (typeof fn === 'function') lanesFns.push(fn); },
        provide(name, value) {
            if (!PROVIDED.includes(name)) throw new Error(`LMDash.provide(name, value): name is one of ${PROVIDED.join(', ')}`);
            providers.set(name, value);
        },
        provider(name) { return providers.get(name) || null; },
        // the core's side (script.js): a lanes answer arrived
        _setLanes(answer) {
            lanes = answer || null;
            for (const fn of lanesFns) { try { fn(lanes); } catch (err) { if (root.console) root.console.error('lanes handler failed', err); } }
        },
        // the core's side (script.js): a new status stream gets every listener; a plugin tab's handlers
        _bindStream(es, any) { source = es; onAny = any || null; for (const [name, ls] of streamFns) for (const l of ls) es.addEventListener(name, l); },
        _tab(id) { return tabFns.get(id) || null; },
    };
    // LLDash: the API's name before the project became LM-Dash (2026-12-08). The same object, so a plugin written for it
    // (LLDash.hasPlugin, LLDash.onTab, ...) keeps working.
    root.LLDash = root.LMDash;
})(typeof globalThis !== 'undefined' ? globalThis : this);
