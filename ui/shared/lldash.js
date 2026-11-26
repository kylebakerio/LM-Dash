// The page's plugin API (2026-11-26; docs/plugins.md "The page"): what a plugin's page scripts use instead of reaching
// into script.js. Loaded after the core's shared scripts (Route) and before the plugins' early scripts and script.js.
//
//   LLDash.tabs                  the plugin tabs on this page, in nav order (the server put their buttons in: lib/pluginpage.js)
//   LLDash.onTab(id, {show, hide})  the tab opens: show(route, {prev, again}) -- for its first route and every one after
//                                   while it is open; another tab opens: hide()
//   LLDash.onStream(name, fn)    a named event on the status stream (`event: <name>`, a plugin's own): fn(value, data),
//                                value = data[name]. Kept across the page's reconnects.
//   LLDash.lanes()               the latest lanes answer (GET /api/lanes/live's body, as the stream's lanes tick and the
//                                server's phase edges bring it) with `at` (when the page got it), or null
//   LLDash.onLanes(fn)           fn(answer) on each one, as it arrives
//
// Each plugin tab is a route word (#<id>, #<id>/a/b -> {tab: id, path: ['a', 'b']}) unless its early script gives it its
// own grammar first: Route.addTab(id, {parse, format, resolve, words}) (ui/shared/route.js).
(function (root) {
    const doc = root.document;
    const tabs = doc ? [...doc.querySelectorAll('[data-plugin-tab]')].map((b) => b.getAttribute('data-plugin-tab')) : [];
    if (root.Route) for (const id of tabs) if (!root.Route.TABS.includes(id)) root.Route.addTab(id);

    const streamFns = new Map();   // event name -> [listener]
    const lanesFns = [];
    let lanes = null;
    const tabFns = new Map();      // tab id -> {show, hide}
    let source = null;
    let onAny = null;

    function onStream(name, fn) {
        if (!/^[a-z][a-z0-9-]*$/.test(String(name)) || typeof fn !== 'function') throw new Error('LLDash.onStream(name, fn): a slug and a function');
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

    root.LLDash = {
        tabs,
        onStream,
        onTab,
        lanes: () => lanes,
        onLanes(fn) { if (typeof fn === 'function') lanesFns.push(fn); },
        // the core's side (script.js): a lanes answer arrived
        _setLanes(answer) {
            lanes = answer || null;
            for (const fn of lanesFns) { try { fn(lanes); } catch (err) { if (root.console) root.console.error('lanes handler failed', err); } }
        },
        // the core's side (script.js): a new status stream gets every listener; a plugin tab's handlers
        _bindStream(es, any) { source = es; onAny = any || null; for (const [name, ls] of streamFns) for (const l of ls) es.addEventListener(name, l); },
        _tab(id) { return tabFns.get(id) || null; },
    };
})(typeof globalThis !== 'undefined' ? globalThis : this);
