'use strict';
const seen = [];
exports.seen = seen;
exports.register = (ctx) => {
    ctx.route({ method: 'GET', path: '/api/hello', handle: (req, res) => { res.statusCode = 200; res.end(JSON.stringify({ hi: ctx.name })); } });
    // the page check sends the tab's stream event through this
    ctx.route({ method: 'POST', path: '/api/hello/ping', handle: (req, res) => { ctx.broadcastEvent('hello', { n: 1 }); res.statusCode = 200; res.end('{}'); } });
    ctx.route({ prefix: '/api/hello/', handle: (req, res) => { res.statusCode = 201; res.end('sub'); } });
    ctx.hook('launch.busyCards', (topology) => (topology.cards || []).includes('GPU1') ? [{ cardKey: 'GPU1', reason: 'hello holds it' }] : []);
    ctx.hook('deviceProbe.busy', () => null);
    ctx.hook('deviceProbe.hardBusy', () => (ctx.config().helloBusy ? 'hello is probing' : null));
    ctx.hook('config.loaded', (cfg) => { seen.push(cfg); });
    ctx.onShutdown(() => { seen.push('shutdown'); });
    ctx.onStart(() => { seen.push('start'); });
    exports.topologyHasBuild = typeof ctx.lib('topology').build === 'function';
    ctx.tab({ id: 'hello', label: 'Hello', order: 5, icon: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6"/></svg>',
              html: 'ui/hello/view.html', styles: 'ui/hello/hello.css', early: 'ui/hello/routes.js', scripts: ['ui/hello/tab.js'], modules: 'ui/hello/mod.js' });
    ctx.page({ scripts: 'ui/hello/page.js' });
    ctx.tables('CREATE TABLE IF NOT EXISTS hello_rows (id INTEGER PRIMARY KEY); CREATE INDEX IF NOT EXISTS hello_i ON hello_rows(id)');
    ctx.configKeys(['hello']);
    ctx.timer('tick', 1000, () => {});
};
