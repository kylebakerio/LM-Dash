'use strict';
// --- EXTERNAL SERVER: live rates from llama-server's GET /slots ---
// A llama-server LM-Dash did not spawn (benchmark queues, codebench batteries)
// never reaches the stdout parser in server4.js, so the telemetry cards sat at
// 0.0 t/s for the whole run. /slots works on every server (/metrics is off by
// default), so server4.js polls it at ~1 Hz and feeds each response through
// stepSlots() below, which turns counter snapshots into the same numbers the
// managed path derives from progress lines:
//
//   prefill: n_prompt_tokens_processed -- steps once per ubatch (2048 tokens
//            at a time), so between steps it reads flat. The instantaneous
//            rate is the delta between the last two CHANGES, held until the
//            next one (same as differencing consecutive progress lines);
//            differencing every 1s tick would read 2048 t/s, 0, 0, 0...
//   gen:     next_token[0].n_decoded -- per token, plain per-tick delta.
//   context: n_prompt_tokens is the slot's absolute position on current
//            builds (it grows during generation, matching cache + processed +
//            decoded); older builds kept it at the prompt length. max() of the
//            two reads right on both.
//   total:   a request's prompt LENGTH is not on current builds' /slots at all
//            (n_prompt_tokens = prompt.tokens.size(), the tokens held so far, one
//            ubatch ahead of n_prompt_tokens_processed), so "processed / (n_prompt
//            - cache)" read 100%, 59%, 100%... per ubatch with "~one ubatch left"
//            (2026-10-29, Kyle on the laptop lane: "it yoyos to 100% and then down").
//            Now a lane's semantics are LEARNED: n_prompt_tokens changing during a
//            prefill = positional (no total: tokens read and a rate only); constant
//            across two counter steps = the old fixed prompt length (a real total).
//            Unknown until then: no total either.
//
//   read:    (2026-12-04) the read in progress as plain counters, on EVERY poll of a
//            busy slot that has not decoded yet -- its first poll included, before
//            the counter has stepped and a rate exists (`prefill` stays null until
//            then, as before). A read of a few seconds used to show no counters at
//            all on the lanes (phase 'busy' until two steps). Measured on b12973
//            (local-rocm1, 12-04, a cold 46,182-token read polled every 0.5 s):
//            n_prompt_tokens - processed stayed 2048 or 0 throughout -- one batch
//            queued ahead -- so it is no prompt length: total stays null there.
//   no counters: (2026-12-04) a slot WITHOUT n_prompt_tokens_processed -- codebench's hipfire shim, before
//            hipfire's first `: prefill done/total` comment (it sends them only after 15 s; uncached tokens,
//            cache 0) -- reads with null counts, not "0 read", and the counters appearing later is not
//            n_prompt_tokens moving (no 'positional' verdict from it). No n_ctx there: ctx null.
//
// Deltas are only taken within one id_task; a new task or is_processing going
// false finalizes the request into `last` and starts clean. Pure (no I/O);
// unit-tested in test/slots.test.js.

// The slot to follow: the one already being tracked if it is still busy, else
// the first busy one, else the tracked one (to see it go idle), else slot 0.
function pickSlot(slots, trackedId) {
    if (!Array.isArray(slots) || slots.length === 0) return null;
    const tracked = trackedId != null ? slots.find((s) => s && s.id === trackedId) : null;
    if (tracked && tracked.is_processing) return tracked;
    return slots.find((s) => s && s.is_processing) || tracked || slots[0] || null;
}

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

// Fresh per-request tracking state for a slot that is processing `taskId`.
function beginRequest(slotId, taskId, processed, decoded, nowMs, nPrompt = null) {
    return {
        slotId, taskId,
        // total semantics (see the header): n_prompt_tokens at the last sample, counter steps seen while it held still
        nPLast: nPrompt, nPChanged: false, pSteps: 0,
        // prefill: first observation + last observed change of the counter
        pFirst: { v: processed, t: nowMs }, pLast: { v: processed, t: nowMs }, pInst: null, pAvg: null,
        // gen: anchored at the first sample where decoding had started
        gFirst: decoded > 0 ? { v: decoded, t: nowMs } : null, gPrev: { v: decoded, t: nowMs }, gInst: null, gAvg: null,
        processed, decoded,
    };
}

// The request's final numbers, for the "avg" fields between requests.
function finalize(req) {
    if (!req) return null;
    // A phase seen for only one delta has no average yet -- its one rate is it.
    const promptTps = req.pAvg != null ? req.pAvg : req.pInst;
    const genTps = req.gAvg != null ? req.gAvg : req.gInst;
    if (promptTps == null && genTps == null) return null; // never saw it move -- nothing to report
    return {
        taskId: req.taskId,
        promptTps, promptTokens: req.processed || null,
        genTps, genTokens: req.decoded || null,
    };
}

// One poll step. `prev` is the previous return's `state` (or null). Returns
//   { state, prefill, read, gen, ctx, finished }
// prefill: { progress, cumTps, instTps, nTokens, total } while the prompt is being
//          processed and a rate is known, else null (total: the tokens this
//          request has to read, the prompt less what the cache already holds --
//          null, and progress null, unless the server is known to report the
//          prompt length: see the header's `total`)
// read:    { nTokens, cached, total, progress } on every busy poll before decoding
//          starts (the request's first poll too), else null: the counters alone;
//          total / progress as in `prefill`, and null on a request's first poll
// gen:     { avgTps, instTps, nDecoded } once decoding has a rate, else null
// ctx:     { used, limit, busy } for any slot with an n_ctx, else null
// finished: the request that just ended ({ taskId, promptTps, genTps, ... }),
//          set on exactly the step that ended it, else null
function stepSlots(prev, slots, nowMs) {
    const state = { req: prev ? prev.req : null, last: prev ? prev.last : null, sem: (prev && prev.sem) || 'unknown' };
    const slot = pickSlot(slots, state.req ? state.req.slotId : null);
    let finished = null;
    if (!slot) {
        finished = finalize(state.req);
        return { state: { req: null, last: finished || state.last, sem: state.sem }, prefill: null, read: null, gen: null, ctx: null, finished };
    }

    const busy = !!slot.is_processing;
    const counted = slot.n_prompt_tokens_processed != null;   // header: no counters (the hipfire shim before hipfire says)
    const nPrompt = num(slot.n_prompt_tokens);
    const processed = num(slot.n_prompt_tokens_processed);
    const cache = num(slot.n_prompt_tokens_cache);
    const nt = Array.isArray(slot.next_token) ? slot.next_token[0] : slot.next_token;
    const decoded = num(nt && nt.n_decoded);
    const ctx = slot.n_ctx ? { used: Math.max(nPrompt, cache + processed + decoded), limit: num(slot.n_ctx), busy } : null;

    // Request boundary: task changed, slot changed, or the slot went idle.
    const req = state.req;
    if (req && (!busy || req.taskId !== slot.id_task || req.slotId !== slot.id)) {
        finished = finalize(req);
        if (finished) state.last = finished;
        state.req = null;
    }
    if (!busy) return { state, prefill: null, read: null, gen: null, ctx, finished };
    if (!state.req) {
        state.req = beginRequest(slot.id, slot.id_task, processed, decoded, nowMs, counted ? nPrompt : null);
        // a request's first poll: what it has read and what was cached, no total (its n_prompt_tokens may still be the
        // previous request's: seen 12-04, 107,371 on the first poll of a cold read that then dropped to 134)
        const read = decoded === 0 ? { nTokens: counted ? processed : null, cached: counted ? cache : null, total: null, progress: null } : null;
        return { state, prefill: null, read, gen: null, ctx, finished };
    }

    const r = { ...state.req, processed, decoded };
    state.req = r;
    let prefill = null;
    let gen = null;

    // Which n_prompt_tokens this server reports (header: `total`), judged per request, the lane keeping the latest verdict
    if (decoded === 0 && counted) {
        if (r.nPLast != null && nPrompt !== r.nPLast) { r.nPChanged = true; state.sem = 'positional'; }
        else if (processed > r.pLast.v && !r.nPChanged && ++r.pSteps >= 2) state.sem = 'fixed';
        r.nPLast = nPrompt;
    }
    // Prefill: rate between the last two changes of the (ubatch-stepped) counter.
    if (processed > r.pLast.v) {
        const dT = (nowMs - r.pLast.t) / 1000;
        if (dT > 0.01) r.pInst = (processed - r.pLast.v) / dT;
        const dTAll = (nowMs - r.pFirst.t) / 1000;
        if (dTAll > 0.01) r.pAvg = (processed - r.pFirst.v) / dTAll;
        r.pLast = { v: processed, t: nowMs };
    }
    let read = null;
    if (decoded === 0) {
        const toDo = state.sem === 'fixed' ? Math.max(1, nPrompt - cache) : null;   // no prompt length known: no total
        const progress = toDo ? Math.min(1, Math.max(0, processed / toDo)) : null;
        read = counted ? { nTokens: processed, cached: cache, total: toDo, progress } : { nTokens: null, cached: null, total: null, progress: null };
        if (r.pInst != null) prefill = { progress, cumTps: r.pAvg, instTps: r.pInst, nTokens: processed, total: toDo, cached: cache };
    }

    // Gen: plain per-tick delta; average from the first decoding sample.
    if (decoded > 0) {
        if (!r.gFirst) r.gFirst = { v: decoded, t: nowMs };
        const dT = (nowMs - r.gPrev.t) / 1000;
        if (dT > 0.01 && decoded >= r.gPrev.v) r.gInst = (decoded - r.gPrev.v) / dT;
        const dTAll = (nowMs - r.gFirst.t) / 1000;
        if (dTAll > 0.01 && decoded > r.gFirst.v) r.gAvg = (decoded - r.gFirst.v) / dTAll;
        if (r.gInst != null) gen = { avgTps: r.gAvg != null ? r.gAvg : r.gInst, instTps: r.gInst, nDecoded: decoded };
    }
    r.gPrev = { v: decoded, t: nowMs };

    return { state, prefill, read, gen, ctx, finished };
}

// The single-server log lines one poll step broadcasts (server4.js pollExternalSlots), in the shapes the stdout parser
// emits for a managed server: PREFILL_PROGRESS:<fraction>:<cumTps>:<nTokens>:<instTps>, GEN_PROGRESS:<avg>:<inst>:<n>,
// CTX_LIVE:<used>:<limit>:<busy>. `busy` / `wasBusy` / `adopted`: this step, the one before, the first step on a server.
// A prefill with NO known fraction (a positional server, or one not judged yet: `progress` null since 2026-10-29) sends
// no PREFILL_PROGRESS line: the pages read that line's fraction as a number (bar, ETA), and the rate still reaches them
// in the state frame's `external.prefillTps`, which rides on the CTX_LIVE line sent every busy step. Until 2026-11-24 the
// server formatted the null fraction (`null.toFixed`) and threw on every such step: ~32,600 "[external-slots]" TypeError
// lines in dashboard-error.log in a month, and that step's CTX_LIVE dropped with it.
const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '');
function progressLines(out, { busy = false, wasBusy = false, adopted = false } = {}) {
    const lines = [];
    const p = out && out.prefill, g = out && out.gen, c = out && out.ctx;
    if (p && Number.isFinite(p.progress)) lines.push(`PREFILL_PROGRESS:${fx(p.progress)}:${fx(p.cumTps)}:${p.nTokens}:${fx(p.instTps)}`);
    if (g) lines.push(`GEN_PROGRESS:${fx(g.avgTps)}:${fx(g.instTps)}:${g.nDecoded}`);
    // Context every tick while busy; once on adoption and on the busy->idle edge otherwise.
    if (c && (busy || wasBusy || adopted)) lines.push(`CTX_LIVE:${c.used}:${c.limit}:${busy ? 1 : 0}`);
    return lines;
}

module.exports = { stepSlots, pickSlot, progressLines };
