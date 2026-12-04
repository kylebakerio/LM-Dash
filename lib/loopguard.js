'use strict';
// LOOP GUARD for the dashboard's agent chats (2026-12-04, Kyle: "our agent mode (lab manager and otherwise) will need a
// loop handler as well"; Qwen4-35B-A3B repeated a 1,236-byte block ~54 times inside one response that day). A port of
// codebench's harness/loop_guard.py detection, same rule and defaults: a response (reasoning + text + tool-call
// arguments, as streamed) that ENDS in exact repetition -- its last >= spanMin bytes each equal the byte one block
// earlier, for a block of <= pmax bytes, repeated >= repeatsMin times. Calibrated there on 151,661 recorded responses:
// only loops ever reached it. What the chat does on a hit is lib/ocsessions.js's (abort, note, one nudge, then stop).
const DEFAULTS = Object.freeze({ spanMin: 65536, repeatsMin: 10, pmax: 8192, key: 64, candidates: 16, checkEvery: 2048, bufKeep: 192 * 1024 });

// [span, p]: the longest suffix of b[0:end] that equals itself p bytes earlier, over candidate p <= pmax taken from the
// nearest earlier copies of its last `key` bytes; span = the bytes that repeat (suffix length - p). (loop_guard.py
// periodic_suffix)
function periodicSuffix(b, end = b.length, o = DEFAULTS) {
    const KEY = o.key, PMAX = o.pmax;
    if (end < 2 * KEY) return [0, null];
    const key = b.subarray(end - KEY, end);
    const lo = Math.max(0, end - KEY - PMAX);
    let best = [0, null];
    let pos = end - KEY;
    const eq = (m, p) => b.compare(b, end - m - p, end - p, end - m, end) === 0;   // b[end-m:end] == b[end-m-p:end-p]
    for (let i = 0; i < o.candidates; i += 1) {
        if (pos - 1 < lo) break;
        const j = b.lastIndexOf(key, pos - 1);
        if (j < lo) break;
        const p = end - KEY - j;
        if (p <= 0) break;
        const hi = end - p;
        let ok = 0, n = KEY;
        while (n <= hi && eq(n, p)) { ok = n; n *= 2; }
        let a = ok, z = Math.min(n, hi);
        while (a < z) { const m = Math.floor((a + z + 1) / 2); if (eq(m, p)) a = m; else z = m - 1; }
        if (a > best[0]) best = [a, p];
        pos = j;
    }
    return best;
}

// Per-response buffers; feed() returns the hit once per response ({response, responseBytes, span, period, repeats,
// unit}), else null. Chunks are joined only at a check (every checkEvery new bytes), the buffer trimmed to bufKeep.
function createDetector(opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const st = new Map();   // rid -> {buf, pending: [], pendingBytes, total, unchecked, fired}
    function feed(rid, text) {
        if (!text) return null;
        let s = st.get(rid);
        if (!s) { s = { buf: Buffer.alloc(0), pending: [], total: 0, unchecked: 0, fired: false }; st.set(rid, s); }
        if (s.fired) return null;
        const add = Buffer.from(String(text), 'utf8');
        s.pending.push(add); s.total += add.length; s.unchecked += add.length;
        if (s.unchecked < o.checkEvery) return null;
        s.unchecked = 0;
        let b = Buffer.concat([s.buf, ...s.pending]);
        s.pending = [];
        if (b.length > 2 * o.bufKeep) b = b.subarray(b.length - o.bufKeep);
        s.buf = b;
        const [span, p] = periodicSuffix(b, b.length, o);
        if (!p || span < o.spanMin || span < o.repeatsMin * p) return null;
        s.fired = true;
        return { response: rid, responseBytes: s.total, span, period: p, repeats: Math.round((span / p) * 10) / 10, unit: b.subarray(b.length - p).toString('utf8').slice(0, 400) };
    }
    return { feed, end: (rid) => st.delete(rid), reset: () => st.clear(), options: o };
}

const rule = (o = DEFAULTS) => `exact repetition: >= ${o.spanMin} bytes repeating a block of <= ${o.pmax} bytes, >= ${o.repeatsMin} times`;

module.exports = { DEFAULTS, periodicSuffix, createDetector, rule };
