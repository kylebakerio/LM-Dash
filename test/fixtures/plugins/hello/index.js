'use strict';
exports.register = (ctx) => {
    ctx.route({ method: 'GET', path: '/api/hello', handle: (req, res) => { res.statusCode = 200; res.end(JSON.stringify({ hi: ctx.name })); } });
    ctx.route({ prefix: '/api/hello/', handle: (req, res) => { res.statusCode = 201; res.end('sub'); } });
    ctx.hook('launch.busyCards', (cards) => cards.includes('GPU1') ? [{ card: 'GPU1', reason: 'hello holds it' }] : []);
    ctx.hook('deviceProbe.locked', () => false);
    ctx.tab({ id: 'hello', label: 'Hello', script: 'tab.js', order: 5 });
    ctx.tables('CREATE TABLE IF NOT EXISTS hello_rows (id INTEGER PRIMARY KEY); CREATE INDEX IF NOT EXISTS hello_i ON hello_rows(id)');
    ctx.configKeys(['hello']);
    ctx.timer('tick', 1000, () => {});
};
