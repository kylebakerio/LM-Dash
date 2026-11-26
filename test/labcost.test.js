// The home page's "what this would have cost" panel (lib/labcost.js, 2026-11-19, Kyle: "how much would running all
// the tests we've run on rented cloud GPUs have cost ... would be cool to keep tracking that and have that on the lab
// website"). GPU-hours are the UNION of each physical card's busy time over finished queue items (a two-card item that
// holds one card while the other lane still runs must not count that card twice), priced per card class at a low / mid
// / high marketplace rate; electricity is board power x those hours (an upper bound); agent totals come from the runs.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../plugins/bench/lib/labcost') /* TRANSITIONAL-BENCH */;

const CFG = {
    asOf: '2026-11-19', currency: 'USD', electricityPerKwh: 0.15,
    classes: {
        big: { label: '24 GB', comparable: 'big rentals', rent: { low: 0.2, mid: 0.3, high: 0.4 }, sources: [{ label: 'a', url: 'https://example.com/a' }] },
        small: { label: '12 GB', comparable: 'small rentals', rent: { low: 0.05, mid: 0.08, high: 0.1 }, sources: [] },
    },
    cards: {
        a0: { label: 'card A0', class: 'big', boardWatts: 300 },
        a1: { label: 'card A1', class: 'big', boardWatts: 300 },
        s: { label: 'card S', class: 'small', boardWatts: 100 },
    },
    devices: { GA0: 'a0', GA1: 'a1', GS: 's', REMOTE_S: 's' },
    laneDefaults: { main: ['GA0'], second: ['GA1'], tiny: ['GS'] },
    noGpuLanes: ['api'],
};
const H = 3600 * 1000;
const T0 = Date.parse('2026-10-01T00:00:00Z');
const iso = (h) => new Date(T0 + h * H).toISOString().replace(/\.\d{3}Z$/, 'Z');
const item = (lane, devices, from, to, extra = {}) => ({ lane, env_json: devices === undefined ? '{}' : JSON.stringify({ CODEBENCH_DEVICES: devices }),
    started_at: iso(from), finished_at: to == null ? null : iso(to), status: 'done', ...extra });

test('labcost: cards of an item -- CODEBENCH_DEVICES, the lane default when blank, none for "none" and for API lanes', () => {
    assert.deepEqual(L.cardsOf(item('main', 'GA0,GA1', 0, 1), CFG), { cards: ['a0', 'a1'], assumed: false });
    assert.deepEqual(L.cardsOf(item('main', 'GA0,GS', 0, 1), CFG), { cards: ['a0', 's'], assumed: false });   // two classes
    assert.deepEqual(L.cardsOf(item('main', undefined, 0, 1), CFG), { cards: ['a0'], assumed: true });       // blank: the lane's card
    assert.deepEqual(L.cardsOf(item('main', '', 0, 1), CFG), { cards: ['a0'], assumed: true });
    assert.deepEqual(L.cardsOf(item('main', 'none', 0, 1), CFG), { cards: [], assumed: false });
    assert.deepEqual(L.cardsOf(item('api', undefined, 0, 1), CFG), { cards: [], assumed: false });
    assert.deepEqual(L.cardsOf(item('tiny', 'REMOTE_S', 0, 1), CFG), { cards: ['s'], assumed: false });    // one physical card, two names
    assert.deepEqual(L.cardsOf(item('main', 'GA0,GA0', 0, 1), CFG), { cards: ['a0'], assumed: false });
    assert.deepEqual(L.cardsOf(item('main', 'WHO', 0, 1), CFG), { cards: [], assumed: false, unknown: ['WHO'] });
    assert.deepEqual(L.cardsOf({ lane: 'main', env_json: 'not json', started_at: iso(0), finished_at: iso(1) }, CFG), { cards: ['a0'], assumed: true });
});

test('labcost: busy hours are the union per physical card -- overlapping items on one card count once', () => {
    const items = [
        item('main', 'GA0,GA1', 0, 4),     // both cards 0-4
        item('second', 'GA1', 2, 6),      // A1 overlaps 2-4: A1 busy 0-6 = 6 h, not 4 + 4
        item('main', 'GA0', 10, 11),
        item('tiny', 'GS', 0, 2), item('tiny', 'REMOTE_S', 1, 3),   // the same card under two names: 0-3
    ];
    const r = L.busyHours(items, CFG);
    assert.equal(r.cards.a0, 5);
    assert.equal(r.cards.a1, 6);
    assert.equal(r.cards.s, 3);
    // no card is busier than the calendar since it was first used
    for (const [card, h] of Object.entries(r.cards)) assert.ok(h <= (r.lastEnd - r.firstUse[card]) / H + 1e-9, card);
});

test('labcost: only finished items count (a running item would change every build); a bad interval counts nothing', () => {
    const r = L.busyHours([item('main', 'GA0', 0, 2), item('main', 'GA0', 5, null), item('main', 'GA0', 8, 7), { lane: 'main', env_json: '{}', started_at: null, finished_at: iso(3) }], CFG);
    assert.equal(r.cards.a0, 2);
    assert.equal(r.items, 1);
});

test('labcost: the summary -- hours per class, cost at low / mid / high, electricity as an upper bound, all rounded', () => {
    const items = [item('main', 'GA0,GA1', 0, 10), item('tiny', 'GS', 0, 20), item('main', undefined, 30, 31), item('api', undefined, 0, 50)];
    const runs = [
        { provider: 'local', n: 100, wall_s: 36000, tokens_in: 1000, tokens_cached: 9000, tokens_out: 500, first: '2026-09-17T03:00:00Z' },
        { provider: 'cloud', n: 7, wall_s: 3600, tokens_in: 10, tokens_cached: 90, tokens_out: 5, first: '2026-09-18T03:00:00Z' },
    ];
    const s = L.summarize(items, runs, CFG);
    const big = s.classes.find((c) => c.id === 'big'), small = s.classes.find((c) => c.id === 'small');
    assert.equal(big.hours, 21);          // A0 10 + 1 (blank -> lane default), A1 10
    assert.equal(small.hours, 20);
    assert.deepEqual(big.cost, { low: 4, mid: 6, high: 8 });     // 21 x 0.2 / 0.3 / 0.4 = 4.2 / 6.3 / 8.4
    assert.deepEqual(small.cost, { low: 1, mid: 2, high: 2 });   // 20 x 0.05 / 0.08 / 0.1 = 1 / 1.6 / 2
    assert.deepEqual(s.total, { hours: 41, cost: { low: 5, mid: 8, high: 10 } });   // from the unrounded sums
    // electricity: (21 x 300 + 20 x 100) W h = 8.3 kWh x 0.15 = 1.245
    assert.equal(s.electricity.kwh, 8);
    assert.equal(s.electricity.cost, 1);
    assert.equal(s.electricity.rate, 0.15);
    assert.equal(s.notes.assumedItems, 1);
    assert.equal(s.notes.apiItems, 1);
    assert.equal(s.since, '2026-10-01');
    assert.equal(s.through, '2026-10-02');
    assert.deepEqual(s.cards.map((c) => [c.label, c.hours]), [['card A0', 11], ['card A1', 10], ['card S', 20]]);
    assert.deepEqual(s.agent.local, { runs: 100, hours: 10, promptTokens: 10000, cachedTokens: 9000, outputTokens: 500, since: '2026-09-17' });
    assert.deepEqual(s.agent.cloud, { runs: 7, hours: 1, promptTokens: 100, cachedTokens: 90, outputTokens: 5, since: '2026-09-18' });
    assert.equal(big.sources, undefined, 'the payload scrub would drop it and cut the URLs: the page shell carries the sources');
    assert.deepEqual(L.rateSources({ classes: { x: { sources: [{ label: 'a', url: 'https://example.com/a' }, { label: 'b', url: 'http://plain.example' }] },
        y: { sources: [{ label: 'a', url: 'https://example.com/a' }] } } }), [{ label: 'a', url: 'https://example.com/a' }]);
    // stable: the same inputs give byte-identical output (a deploy follows only a real change)
    assert.equal(JSON.stringify(L.summarize(items, runs, CFG)), JSON.stringify(s));
    // nothing about lanes or items leaks into what the page gets
    assert.ok(!/"main"|"tiny"|"api"|GA0|REMOTE_S|env_json|started_at/.test(JSON.stringify(s)));
});

test('labcost: an electricity rate override; a class with no hours is still listed (zero), a class nobody maps is not', () => {
    const s = L.summarize([item('main', 'GA0', 0, 2)], [], CFG, { electricityPerKwh: 0.3 });
    assert.equal(s.electricity.rate, 0.3);
    assert.deepEqual(s.classes.map((c) => [c.id, c.hours]), [['big', 2], ['small', 0]]);
    assert.deepEqual(s.agent.local, { runs: 0, hours: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, since: null });
});

test('labcost: the shipped config is complete -- every device names a card, every card a class, every class a rate range with sources', () => {
    const cfg = L.loadConfig();
    assert.ok(cfg.asOf && cfg.electricityPerKwh > 0);
    for (const [d, card] of Object.entries(cfg.devices)) assert.ok(cfg.cards[card], d);
    for (const [id, c] of Object.entries(cfg.cards)) { assert.ok(cfg.classes[c.class], id); assert.ok(c.boardWatts > 0, id); }
    for (const [id, c] of Object.entries(cfg.classes)) {
        assert.ok(c.rent.low > 0 && c.rent.low <= c.rent.mid && c.rent.mid <= c.rent.high, id);
        assert.ok(Array.isArray(c.sources) && c.sources.length && c.sources.every((s) => /^https:\/\//.test(s.url)), id);
    }
    for (const [lane, devs] of Object.entries(cfg.laneDefaults)) for (const d of devs) assert.ok(cfg.devices[d], `${lane} ${d}`);
});
