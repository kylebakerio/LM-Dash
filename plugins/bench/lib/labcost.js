// What the lab's GPU time would have cost to rent (2026-11-19, Kyle: "how much would running all the tests we've run on
// rented cloud GPUs have cost ... would be cool to keep tracking that and have that on the lab website").
//
// GPU-HOURS. The queue's finished items (queue_items with started_at and finished_at), each holding the cards its
// CODEBENCH_DEVICES names (a lane's own card when the item names none: the early items, counted and disclosed). A card's
// busy time is the UNION of its items' intervals, never their sum: a two-card item can hold the first card while the
// second card's own lane still runs, and the same physical card can have two names (the RTX 3060 was the desktop's
// CUDA0, then the laptop's LAPTOP3060). Only finished items count, so a build in the middle of a run shows what the last
// one did -- the same inputs give the same page, and the static site deploys only on a real change.
// PRICE. Each card belongs to a class (24 GB / 16 GB / 12 GB) priced at a low / mid / high marketplace rate per
// GPU-hour (the public site's labcost.config.json, with its sources and the date they were read; the page shell carries the
// sources, rateSources()). Rental bills wall time, so
// loading, waiting and idle time inside an item count, as they would on a rented card.
// ELECTRICITY. Board power at full load x those hours x $/kWh: an upper bound (an agent run is idle between requests),
// and the host (CPU, RAM, fans) is not in it.
// AGENT TOTALS. From the runs table: every attempt, local and cloud apart -- runs, agent wall hours, prompt tokens (new
// + served from the prompt cache) and output tokens.
// The payload names card classes and cards only: no lane, item, battery or task.
'use strict';
const fs = require('fs');
const path = require('path');

// the config is the site's (its labcost.config.json, since the site left this plugin 2026-11-27): its path is passed in,
// or $LABCOST_CONFIG
const CONFIG_FILE = process.env.LABCOST_CONFIG || null;
const HOUR_MS = 3600 * 1000;

function loadConfig(file = CONFIG_FILE) {
    if (!file) throw new Error('labcost: no config file (pass its path, or set LABCOST_CONFIG)');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const devicesField = (it) => {
    try { const env = JSON.parse(it.env_json || '{}'); return env && typeof env.CODEBENCH_DEVICES === 'string' ? env.CODEBENCH_DEVICES.trim() : ''; } catch { return ''; }
};

/** The physical cards one queue item held. -> { cards: [card id], assumed (the lane's own card, the item named none), unknown? } */
function cardsOf(it, cfg) {
    const lane = String(it.lane || '');
    if ((cfg.noGpuLanes || []).includes(lane)) return { cards: [], assumed: false };
    const field = devicesField(it);
    if (field.toLowerCase() === 'none') return { cards: [], assumed: false };
    const assumed = !field;
    const names = assumed ? ((cfg.laneDefaults || {})[lane] || []) : field.split(',').map((s) => s.trim()).filter(Boolean);
    const cards = [], unknown = [];
    for (const n of names) {
        const c = (cfg.devices || {})[n];
        if (!c) unknown.push(n);
        else if (!cards.includes(c)) cards.push(c);
    }
    return unknown.length ? { cards, assumed, unknown } : { cards, assumed };
}

const ms = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; };

/** Busy hours per card: the union of the finished items' intervals. -> { cards: {id: hours}, firstUse: {id: ms}, lastEnd, items, assumedItems, apiItems, unknown } */
function busyHours(items, cfg) {
    const spans = new Map();   // card -> [[from, to]]
    let n = 0, assumedItems = 0, apiItems = 0, lastEnd = null, firstStart = null;
    const unknown = new Set();
    for (const it of items || []) {
        const a = ms(it.started_at), b = ms(it.finished_at);
        if (a == null || b == null || b < a) continue;
        if ((cfg.noGpuLanes || []).includes(String(it.lane || ''))) { apiItems++; continue; }
        const { cards, assumed, unknown: u } = cardsOf(it, cfg);
        for (const x of u || []) unknown.add(x);
        if (!cards.length) continue;
        n++;
        if (assumed) assumedItems++;
        for (const c of cards) { if (!spans.has(c)) spans.set(c, []); spans.get(c).push([a, b]); }
        lastEnd = lastEnd == null ? b : Math.max(lastEnd, b);
        firstStart = firstStart == null ? a : Math.min(firstStart, a);
    }
    const cards = {}, firstUse = {};
    for (const [c, list] of spans) {
        list.sort((x, y) => x[0] - y[0]);
        let total = 0, [s, e] = list[0];
        for (const [a, b] of list.slice(1)) {
            if (a <= e) e = Math.max(e, b);
            else { total += e - s; s = a; e = b; }
        }
        total += e - s;
        cards[c] = total / HOUR_MS;
        firstUse[c] = list[0][0];
    }
    return { cards, firstUse, lastEnd, firstStart, items: n, assumedItems, apiItems, unknown: [...unknown].sort() };
}

const day = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 10));
const whole = (x) => Math.round(x);

/** One runs row per provider ({ provider, n, wall_s, tokens_in, tokens_cached, tokens_out, first }) -> the page's totals. */
function agentTotals(rows, provider) {
    const r = (rows || []).find((x) => x && x.provider === provider) || {};
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return { runs: num(r.n), hours: whole(num(r.wall_s) / 3600), promptTokens: num(r.tokens_in) + num(r.tokens_cached), cachedTokens: num(r.tokens_cached),
        outputTokens: num(r.tokens_out), since: r.first ? String(r.first).slice(0, 10) : null };
}

/**
 * The panel's data. items: queue_items rows { lane, env_json, started_at, finished_at }; runs: agentTotals rows;
 * opts.electricityPerKwh overrides the config's rate. Every number is rounded to what the page prints (whole hours,
 * dollars, kWh), the costs from the unrounded hours.
 */
function summarize(items, runs, cfg, opts = {}) {
    const busy = busyHours(items, cfg);
    const rate = Number.isFinite(Number(opts.electricityPerKwh)) && Number(opts.electricityPerKwh) > 0 ? Number(opts.electricityPerKwh) : cfg.electricityPerKwh;
    const classHours = new Map(Object.keys(cfg.classes).map((k) => [k, 0]));
    let wh = 0;
    for (const [c, h] of Object.entries(busy.cards)) {
        const card = cfg.cards[c];
        classHours.set(card.class, (classHours.get(card.class) || 0) + h);
        wh += h * card.boardWatts;
    }
    const total = { hours: 0, cost: { low: 0, mid: 0, high: 0 } };
    const classes = Object.entries(cfg.classes).map(([id, k]) => {
        const h = classHours.get(id) || 0;
        total.hours += h;
        for (const p of ['low', 'mid', 'high']) total.cost[p] += h * k.rent[p];
        return { id, label: k.label, comparable: k.comparable, hours: whole(h), rent: { ...k.rent },
            cost: { low: whole(h * k.rent.low), mid: whole(h * k.rent.mid), high: whole(h * k.rent.high) } };
    });
    const cards = Object.keys(cfg.cards).filter((c) => busy.cards[c] != null)
        .map((c) => ({ label: cfg.cards[c].label, class: cfg.cards[c].class, boardWatts: cfg.cards[c].boardWatts, hours: whole(busy.cards[c]) }));
    return {
        v: 1, ratesAsOf: cfg.asOf, currency: cfg.currency || 'USD',
        since: day(busy.firstStart), through: day(busy.lastEnd),
        cards, classes,
        total: { hours: whole(total.hours), cost: { low: whole(total.cost.low), mid: whole(total.cost.mid), high: whole(total.cost.high) } },
        electricity: { rate, kwh: whole(wh / 1000), cost: whole((wh / 1000) * rate) },
        notes: { items: busy.items, assumedItems: busy.assumedItems, apiItems: busy.apiItems },
        agent: { local: agentTotals(runs, 'local'), cloud: agentTotals(runs, 'cloud') },
    };
}

/** The rate sources, each once: [{ label, url }]. Not in summarize()'s payload: the public payload scrub (lib/publicdata.js)
 *  drops every `sources` key and cuts URL paths, so the page shell carries these (the public site's posts.js #site-config). */
function rateSources(cfg) {
    const out = [], seen = new Set();
    for (const k of Object.values(cfg.classes || {})) for (const s of k.sources || []) {
        if (!s || typeof s.url !== 'string' || !/^https:\/\//.test(s.url) || seen.has(s.url + '\0' + s.label)) continue;
        seen.add(s.url + '\0' + s.label);
        out.push({ label: String(s.label || s.url), url: s.url });
    }
    return out;
}

/** From the benchmark database (a better-sqlite3 handle, read-only): the rows summarize() takes. */
function readInputs(db) {
    const items = db.prepare(`SELECT lane, env_json, started_at, finished_at FROM queue_items
        WHERE started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY started_at`).all();
    const runs = db.prepare(`SELECT provider, COUNT(*) AS n, SUM(wall_s) AS wall_s, SUM(tokens_in) AS tokens_in, SUM(tokens_cached) AS tokens_cached,
        SUM(tokens_out) AS tokens_out, MIN(started_at) AS first FROM runs GROUP BY provider`).all();
    return { items, runs };
}

module.exports = { CONFIG_FILE, loadConfig, cardsOf, busyHours, agentTotals, summarize, rateSources, readInputs };
