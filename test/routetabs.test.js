// ui/shared/route.js addTab (2026-11-26): a plugin's tab is a word of the URL, with or without a grammar of its own.
// Its own file: addTab changes the module's TABS for the rest of the process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Route = require('../ui/shared/route.js');

test('a tab with no grammar: the rest of the hash is its path, encoded both ways', () => {
    Route.addTab('plain');
    assert.ok(Route.TABS.includes('plain'));
    assert.deepEqual(Route.parse('#plain'), { tab: 'plain', path: [] });
    assert.deepEqual(Route.parse('#plain/a%2Fb//c'), { tab: 'plain', path: ['a/b', 'c'] });
    assert.equal(Route.format({ tab: 'plain', path: ['a/b', 'c'] }), '#plain/a%2Fb/c');
    assert.equal(Route.format({ tab: 'plain' }), '#plain');
    assert.deepEqual(Route.resolve({ tab: 'plain', path: [] }), { tab: 'plain', path: [] });
});

test('a grammar reads, writes and fills its own routes, and answers to its other words', () => {
    Route.addTab('fancy', {
        words: ['old-fancy'],
        parse: (seg) => ({ tab: 'fancy', page: seg[1] ? decodeURIComponent(seg[1]) : null }),
        format: (r) => '#fancy' + (r.page ? '/' + encodeURIComponent(r.page) : ''),
        resolve: (r, d) => ({ ...r, page: r.page || (d && d.fancyPage) || 'home' }),
    });
    assert.deepEqual(Route.parse('#old-fancy/x%20y'), { tab: 'fancy', page: 'x y' });
    assert.equal(Route.format(Route.resolve(Route.parse('#fancy'))), '#fancy/home');
    assert.equal(Route.format(Route.resolve(Route.parse('#fancy'), { fancyPage: 'last' })), '#fancy/last');
});

test('a grammar that throws or answers nonsense gives the plain route; core routes are untouched', () => {
    Route.addTab('broken', { parse: () => { throw new Error('x'); }, format: () => 'no-hash', resolve: () => { throw new Error('y'); } });
    assert.deepEqual(Route.parse('#broken/q'), { tab: 'broken', path: ['q'] });
    assert.equal(Route.format({ tab: 'broken', path: ['q'] }), '#broken/q');
    assert.deepEqual(Route.resolve({ tab: 'broken', path: [] }), { tab: 'broken', path: [] });
    Route.addTab('liar', { parse: () => ({ tab: 'not-a-tab' }) });
    assert.deepEqual(Route.parse('#liar'), { tab: 'liar', path: [] });
    assert.deepEqual(Route.parse('#monitor'), { tab: 'monitor' });
    assert.deepEqual(Route.parse('#nosuch/x'), { tab: 'interactive' });
    assert.throws(() => Route.addTab('Bad Id'), /lowercase slug/);
});
