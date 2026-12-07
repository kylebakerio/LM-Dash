// Launch guard (2026-10-10; topology-driven since 2026-10-12). The dashboard's own launch (/api/start: web UI and
// dash-cli) and the codebench queue share this machine's GPUs, and nothing told a launch that a queue item was already
// on its card: starting the daily model in the middle of a 12-hour battery would take its VRAM (or just fail to bind
// its port). This module answers one question, with no I/O: which RUNNING queue items sit on a card this launch needs?
// (Since 2026-11-28 also: which engines a lane take-over kept loaded -- keptCards.)
// /api/preview-command reports them (`busy`) and /api/start refuses with 409 CARD_BUSY unless `force` is set.
//
// Cards are PHYSICAL cards from lib/topology.js, not device ids and not card models: the same card is ROCm1 in one
// backend and Vulkan1 in another, and two identical cards are two cards (until 2026-10-12 this file keyed on the model
// name, so a second RX 7900 XTX looked like the first). No topology (the device probe failed) = ids compared as text.

const topo = require('./topology');
const { gpuKey } = require('./devices');

function flagValues(tokens, names) {
    const out = [];
    for (let i = 0; i < tokens.length - 1; i++) if (names.includes(tokens[i])) out.push(tokens[i + 1]);
    return out;
}
const tokensOf = (cmd) => String(cmd || '').match(/'[^']*'|"[^"]*"|\S+/g) || [];
const splitIds = (list) => list.join(',').split(',').map((s) => s.replace(/['"]/g, '').trim()).filter(Boolean);
const allCards = (topology) => ((topology && topology.cards) || []).map((c) => c.key);
const cardLabel = (topology, key) => { const c = ((topology && topology.cards) || []).find((x) => x.key === key); return c ? c.label : key.replace(/^id:/, ''); };

/**
 * Card keys a launch needs. `devices` is the planned device list ({id, name} / {worker}) when the caller has one;
 * otherwise the command's -dev / --device list. A llama-server command with no device list uses every card
 * (llama.cpp's default). An engine with its own launcher (Strata) takes the cards its `--gpu` list names, by position,
 * else the first card. RPC devices are another machine: no local card.
 */
function neededCards({ command = '', args = [], devices = null, topology = null } = {}) {
    const argv = args.map(String);
    // A planned device list wins: the server reads a Strata config's own `gpu` list into it (strataPlanDevices).
    const planned = Array.isArray(devices) && devices.some((d) => d && (typeof d === 'string' || d.id));
    if (!planned && /queue-serve\.sh|strata/i.test(String(command))) {
        const cards = (topology && topology.cards) || [];
        const gpus = splitIds(flagValues(argv, ['--gpu'])).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
        if (!cards.length) return (gpus.length ? gpus : [0]).map((n) => `index:${n}`);
        return [...new Set((gpus.length ? gpus : [0]).map((n) => (cards[n] ? cards[n].key : `index:${n}`)))];
    }
    let ids;
    if (Array.isArray(devices) && devices.length) {
        ids = devices.filter((d) => !(d && (d.worker || d.rpc || d.rpcEndpoint))).map((d) => (typeof d === 'string' ? d : (d && d.id) || '')).filter(Boolean);
        if (!ids.length) return [];
    } else {
        ids = splitIds(flagValues(argv, ['-dev', '--device']));
        if (ids.includes('none')) return [];
        if (!ids.length) return allCards(topology);
    }
    return [...topo.cardKeysOf(topology, ids)];
}

/**
 * Running queue items -> [{lane, device, card, cardKey, itemId, label}], one entry per card an item holds.
 * item: {id, lane, label, launch_cmd, env_json}; runtimes: queue_lanes.runtime_json by lane (its `devices`).
 * An item's devices: env CODEBENCH_DEVICES, else its own -dev list, else its lane's device list. A local lane's item
 * that names no device at all holds every card (the queue runner gates it the same way). Another machine's lane
 * holds none of this machine's cards: its device names are not ids here.
 */
function busyCards(items, runtimes = {}, topology = null) {
    const out = [];
    for (const it of items || []) {
        if (!it || !it.lane) continue;
        let env = {};
        try { env = JSON.parse(it.env_json || '{}') || {}; } catch { env = {}; }
        let ids = String(env.CODEBENCH_DEVICES || '').split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) ids = splitIds(flagValues(tokensOf(it.launch_cmd), ['-dev', '--device']));
        if (!ids.length) ids = ((runtimes[it.lane] && runtimes[it.lane].devices) || []).map(String);
        let pairs;
        if (ids.length) pairs = ids.filter((id) => id !== 'none').map((id) => [id, [...topo.cardKeysOf(topology, [id])][0]]).filter(([, k]) => k);
        else pairs = /^local\b/.test(it.lane) ? allCards(topology).map((k) => [null, k]) : [];
        const seen = new Set();
        for (const [id, k] of pairs) {
            if (seen.has(k)) continue; seen.add(k);
            const c = ((topology && topology.cards) || []).find((x) => x.key === k);
            out.push({ lane: it.lane, device: id || (c ? c.preferredId : null), card: cardLabel(topology, k), cardKey: k, itemId: it.id, label: it.label || null });
        }
    }
    return out;
}

/** The busy entries that collide with what a launch needs. */
function conflicts(needed, busy) {
    const want = new Set(needed || []);
    return (busy || []).filter((b) => want.has(b.cardKey));
}

/**
 * Engines a take-over kept running -> busy entries like busyCards' (2026-11-28). Taking a lane over stops its queue item
 * but leaves its ENGINE loaded for Chat (the bench plugin's lib/takeover.js), so the item is no longer "running" and
 * busyCards does not see the card -- yet the model is still in its memory: a launch there loads a second model on top
 * of it. kept: [{lane, devices: ['ROCm1'], pid, port, model}], only live engines (the caller checks the pid).
 * Each entry carries `kept: {pid, port, model}` and no itemId.
 */
function keptCards(kept, topology = null) {
    const out = [];
    for (const k of kept || []) {
        if (!k || !k.lane) continue;
        const ids = (Array.isArray(k.devices) ? k.devices : []).map(String).filter((id) => id && id !== 'none');
        const seen = new Set();
        for (const id of ids) {
            const key = [...topo.cardKeysOf(topology, [id])][0];
            if (!key || seen.has(key)) continue; seen.add(key);
            out.push({ lane: k.lane, device: id, card: cardLabel(topology, key), cardKey: key, itemId: null, label: null,
                kept: { pid: Number(k.pid) || null, port: Number(k.port) || null, model: k.model ? String(k.model) : null } });
        }
    }
    return out;
}

/** One sentence per item or kept engine, the same one's cards joined. */
function sentences(list) {
    const groups = new Map();
    for (const b of list || []) {
        if (!b) continue;
        const k = b.kept ? `kept|${b.lane}` : `item|${b.itemId}`;
        if (!groups.has(k)) groups.set(k, { b, cards: [] });
        groups.get(k).cards.push(b.card);
    }
    return [...groups.values()].map(({ b, cards }) => {
        const the = `the ${cards.join(' and ')} ${cards.length > 1 ? 'are' : 'is'}`;
        if (b.kept) return `${the} still running ${b.lane}'s engine${b.kept.model ? ` (${b.kept.model})` : ''}, kept from the take-over`;
        return `${the} running queue item ${b.itemId}${b.label ? ` (${b.label})` : ''}`;
    });
}

/** One sentence for the 409. */
function describe(list) { return sentences(list).join('; '); }

/** What to do about them, for the 409's tail. */
function remedy(list) {
    const kept = (list || []).some((b) => b && b.kept), items = (list || []).some((b) => b && !b.kept);
    const parts = [];
    if (items) parts.push('stop that item or pause its lane');
    if (kept) parts.push("stop the kept engine (Chat, Running on your cards: Stop its engine)");
    return `${parts.join(', and ')} first, or launch anyway`.replace(/^./, (c) => c.toUpperCase());
}

/** Rewrite device ids in llama-server argv (`-dev`/`--device`, draft device flags, and `=<id>` inside `-ot`). */
function rewriteDeviceArgs(args, idMap) {
    const map = idMap && typeof idMap === 'object' ? idMap : {};
    const keys = Object.keys(map);
    if (!keys.length) return (args || []).slice();
    const mapId = (id) => (Object.prototype.hasOwnProperty.call(map, id) ? map[id] : id);
    const mapList = (val) => String(val).split(',').map((s) => mapId(s.trim())).join(',');
    const mapOt = (val) => String(val).replace(/=((?:ROCm|CUDA|Vulkan|SYCL|Metal)\d+)(?=$|,)/g, (_, id) => `=${mapId(id)}`);
    const devFlags = new Set(['-dev', '--device', '--spec-draft-device', '-devd', '--device-draft']);
    const otFlags = new Set(['-ot', '--override-tensor']);
    const out = (args || []).slice();
    for (let i = 0; i < out.length; i++) {
        const tok = String(out[i]);
        if (devFlags.has(tok) && i + 1 < out.length) {
            out[i + 1] = mapList(out[i + 1]);
            i++;
        } else if (otFlags.has(tok) && i + 1 < out.length) {
            out[i + 1] = mapOt(out[i + 1]);
            i++;
        } else {
            const eq = tok.indexOf('=');
            if (eq > 0) {
                const k = tok.slice(0, eq), v = tok.slice(eq + 1);
                if (devFlags.has(k)) out[i] = `${k}=${mapList(v)}`;
                else if (otFlags.has(k)) out[i] = `${k}=${mapOt(v)}`;
            }
        }
    }
    return out;
}

/**
 * Identical cards (e.g. two RX 7900 XTX) are interchangeable for a single/subset-card llama-server launch (2026-12-06).
 * When a requested card is busy (running a queue item or holding a kept engine) -- or belongs to an active unpaused
 * lane while an identical card is paused/taken over for Chat -- move that slot onto the best free identical card:
 *   1. explicitly taken over for Chat (hints.takenOverKeys)
 *   2. paused lane (hints.pausedKeys)
 *   3. idle card not owned by an active unpaused lane
 * Refuses to move onto any busy card or onto an active unpaused lane's card. Never touches Strata, multi-card launches
 * that already claim every identical card, CPU-only, or RPC-only launches.
 *
 * Returns null (keep launch as-is), { moved: false, noFreeIdentical: true } (requested card is busy and no identical
 * card is free), or { moved: true, args, devices, idMap, swaps, note }.
 */
function pickIdleCards({ command = '', args = [], devices = null, topology = null, busy = [], hints = null } = {}) {
    if (/queue-serve\.sh|strata/i.test(String(command || ''))) return null;
    const cards = (topology && Array.isArray(topology.cards) && topology.cards) || [];
    if (cards.length < 2) return null;

    const argv = (args || []).map(String);
    const hasPlanned = Array.isArray(devices) && devices.some((d) => d && (typeof d === 'string' || d.id));
    let requestedIds;
    if (hasPlanned) {
        requestedIds = devices
            .filter((d) => !(d && (d.worker || d.rpc || d.rpcEndpoint)))
            .map((d) => (typeof d === 'string' ? d : (d && d.id) || ''))
            .filter((id) => id && id !== 'none' && !/^RPC\d*$/i.test(id));
    } else {
        const rawIds = splitIds(flagValues(argv, ['-dev', '--device']));
        if (!rawIds.length || rawIds.includes('none')) return null;
        requestedIds = rawIds.filter((id) => !/^RPC\d*$/i.test(id));
    }
    if (!requestedIds.length) return null;

    const reqEntries = requestedIds.map((id) => ({ id, card: topo.cardOfId(topology, id) }));
    if (reqEntries.some((e) => !e.card)) return null;

    const busyKeys = new Set((busy || []).map((b) => b && b.cardKey).filter(Boolean));
    const takenOverKeys = new Set((hints && hints.takenOverKeys) || []);
    const pausedKeys = new Set((hints && hints.pausedKeys) || []);
    const activeKeys = new Set((hints && hints.activeKeys) || []);

    const idOnCard = (card, likeId) => {
        const b = topo.backendOf(likeId);
        return (card.ids || []).find((x) => topo.backendOf(x) === b) || card.preferredId;
    };
    const isFreeCandidate = (alt, chosenKeys, why) => !chosenKeys.has(alt.key) && !busyKeys.has(alt.key)
        && (why === 'busy' || !activeKeys.has(alt.key) || takenOverKeys.has(alt.key) || pausedKeys.has(alt.key));
    const rankCandidate = (alt) => (takenOverKeys.has(alt.key) ? 0 : pausedKeys.has(alt.key) ? 1 : !activeKeys.has(alt.key) ? 2 : 3);

    const needsMove = reqEntries.map((e) => {
        if (busyKeys.has(e.card.key)) return 'busy';
        if (activeKeys.has(e.card.key) && !takenOverKeys.has(e.card.key) && !pausedKeys.has(e.card.key)) {
            const hasBetter = cards.some((alt) => alt.key !== e.card.key && gpuKey(alt.name) === gpuKey(e.card.name)
                && !busyKeys.has(alt.key) && (takenOverKeys.has(alt.key) || pausedKeys.has(alt.key) || !activeKeys.has(alt.key)));
            if (hasBetter) return 'active';
        }
        return null;
    });
    if (!needsMove.some(Boolean)) return null;

    const chosenKeys = new Set();
    reqEntries.forEach((e, i) => { if (!needsMove[i]) chosenKeys.add(e.card.key); });

    const idMap = {};
    const swaps = [];
    for (let i = 0; i < reqEntries.length; i++) {
        const why = needsMove[i];
        if (!why) continue;
        const { id, card } = reqEntries[i];
        const cands = cards
            .filter((alt) => alt.key !== card.key && gpuKey(alt.name) === gpuKey(card.name) && isFreeCandidate(alt, chosenKeys, why))
            .map((alt) => ({ alt, newId: idOnCard(alt, id), rank: rankCandidate(alt) }))
            .filter((x) => !!x.newId)
            .sort((a, b) => a.rank - b.rank || (a.alt.ordinal || 0) - (b.alt.ordinal || 0));
        if (!cands.length) {
            if (why === 'busy') return { moved: false, noFreeIdentical: true };
            chosenKeys.add(card.key);
            continue;
        }
        const pick = cands[0];
        chosenKeys.add(pick.alt.key);
        idMap[id] = pick.newId;
        swaps.push({ fromId: id, fromLabel: card.label, toId: pick.newId, toLabel: pick.alt.label, reason: why });
    }
    if (!swaps.length) return null;

    const nextArgs = rewriteDeviceArgs(argv, idMap);
    const nextDevices = Array.isArray(devices)
        ? devices.map((d) => {
            if (typeof d === 'string') return idMap[d] || d;
            if (d && d.id && idMap[d.id]) return { ...d, id: idMap[d.id] };
            return d;
        })
        : devices;
    const note = swaps
        .map((s) => `${s.fromLabel} (${s.fromId}) is ${s.reason === 'busy' ? 'busy' : 'in an active lane'}; running on idle ${s.toLabel} (${s.toId})`)
        .join('; ');
    return { moved: true, args: nextArgs, devices: nextDevices, idMap, swaps, note };
}

module.exports = { neededCards, busyCards, keptCards, conflicts, describe, remedy, rewriteDeviceArgs, pickIdleCards };
