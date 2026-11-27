// lib/models.js sumRunSpeed: the depth-band sums and engine-log counts a run's speed carries (2026-10-22). The core's
// side -- lib/stratalog.js reading a Strata engine's own log, lib/tps.js runRates -- is test/stratalog.test.js (split
// 2026-11-26).
const test = require('node:test');
const assert = require('node:assert');
const M = require('../lib/models');

test('lib/models.js sumRunSpeed: band sums and the engine-log counts, only when present', () => {
    const band = (pn, pms, gn, gms, n) => ({ prompt_n: pn, prompt_ms: pms, predicted_n: gn, predicted_ms: gms, n });
    const s = M.sumRunSpeed([
        { ...band(3000, 4000, 300, 6000, 3), lo: band(1000, 1000, 100, 2000, 1), hi: band(2000, 3000, 200, 4000, 2) },
        { ...band(900, 1000, 60, 1000, 0.75), lo: band(900, 1000, 60, 1000, 0.75), src: 'strata-log', shared: true },
        { none: true },
    ]);
    assert.deepStrictEqual(s, { pn: 3900, pms: 5000, gn: 360, gms: 7000, req: 3.75, runs: 2, of: 3,
        pn0: 1900, pms0: 2000, gn0: 160, gms0: 3000, rq0: 1.75, pn1: 2000, pms1: 3000, gn1: 200, gms1: 4000, rq1: 2, sl: 1, sh: 1 });
    assert.deepStrictEqual(M.sumRunSpeed([band(1, 1, 1, 1, 1)]), { pn: 1, pms: 1, gn: 1, gms: 1, req: 1, runs: 1, of: 1 }, 'the old shape without them');
});
