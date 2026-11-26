'use strict';
// THE KERNEL A RUN RAN ON (2026-11-20, the desktop moved from Linux 7.1.1-76070101 to 7.2.15-76070215 with a RAM upgrade; Kyle:
// "all our previous runs should be marked with what kernel they were run with ... this should be assumed to not make a
// difference but be something we can diagnose or check retrospectively"). The harness records it on every new result
// (codebench harness/run.py: manifest kernel / server_kernel / kernel_source 'recorded'); older results carry a
// `kernel_backfill` block from their machines' boot history (codebench tools/backfill-kernel.py, source 'boot-history').
// `kernel` is the harness machine's, `server_kernel` the model server's (the laptop's for a laptop lane; none for cloud).
// The dashboard:
//  - lib/codebench.js configOf carries it as config.kernel {kernel, server_kernel, source} (manifest first, then the block);
//  - lib/models.js runDescriptor files it as the `kernel` facet -- in NO identity: quality and full rows are the same with or
//    without it, so no row splits by kernel;
//  - ui/shared/leaderboard.js offers it as a facet chip that is OFF by default on every bar (blends, like engine version on
//    quality), so a reader can separate runs by kernel to check retrospectively; private dashboard only;
//  - ui/benchmarks/util.js configLine shows it on a run (tooltip: the source);
//  - lib/publicdata.js drops it from the public site (nothing published changes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
const P = require('../plugins/bench/lib/publicdata') /* TRANSITIONAL-BENCH */;

const D711 = '7.1.1-76070101-generic', D7215 = '7.2.15-76070215-generic', L726 = '7.2.6-76070206-generic';
const MP = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const LC = `/b/llama-server -m ${MP} -c 131072 -ngl 999 -fa on -np 1 --jinja --cache-type-k q8_0 --cache-type-v q8_0 -dev ROCm0`;
const server = (extra) => ({ model_path: MP, build_info: 'b11815-b11815-tarball', n_ctx: 131072, launch_command: LC, devices: 'ROCm0', ...extra });
const cfg = { runner: 'opencode', model: 'llama-local/local-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };

test('configOf: the recorded manifest fields, else the backfill block, else nothing', () => {
    const rec = C.configOf({ manifest: { runner: 'opencode', kernel: D7215, server_kernel: D7215, kernel_source: 'recorded', server: server() } });
    assert.deepEqual(rec.config.kernel, { kernel: D7215, server_kernel: D7215, source: 'recorded' });
    const bf = C.configOf({ manifest: { runner: 'opencode', server: server() },
        kernel_backfill: { kernel: D711, server_kernel: L726, source: 'boot-history', server_host: 'laptop', harness_boot: '2026-10-21T21:08:18Z' } });
    assert.deepEqual(bf.config.kernel, { kernel: D711, server_kernel: L726, source: 'boot-history' });
    const both = C.configOf({ manifest: { runner: 'opencode', kernel: D7215, server_kernel: null, kernel_source: 'recorded' },
        kernel_backfill: { kernel: D711, source: 'boot-history' } });
    assert.deepEqual(both.config.kernel, { kernel: D7215, server_kernel: null, source: 'recorded' });
    assert.equal('kernel' in C.configOf({ manifest: { runner: 'opencode', server: server() } }).config, false);
});

test('runDescriptor: the kernel is a facet in no identity (quality, full)', () => {
    const KEY = 'local:qwen3.8-27b:ud-q4-k-xl';
    const without = M.runDescriptor({ dir: 'b', config: cfg, server: server() }, 'local', KEY);
    const old = M.runDescriptor({ dir: 'b', config: { ...cfg, kernel: { kernel: D711, server_kernel: D711, source: 'boot-history' } }, server: server() }, 'local', KEY);
    const neu = M.runDescriptor({ dir: 'b', config: { ...cfg, kernel: { kernel: D7215, server_kernel: D7215, source: 'recorded' } }, server: server() }, 'local', KEY);
    for (const pol of ['quality', 'full']) {
        assert.equal(old.identity(pol), without.identity(pol), pol);
        assert.equal(neu.identity(pol), old.identity(pol), pol);
    }
    assert.deepEqual(old.facets.kernel, { kernel: D711, server_kernel: D711 });
    assert.deepEqual(neu.facets.kernel, { kernel: D7215, server_kernel: D7215 });
    assert.equal(without.facets.kernel, null);
});

test('leaderboard: a kernel facet chip, off by default on both bars; on, it separates two kernels', async () => {
    const L = await import('../plugins/bench/ui/shared/leaderboard.js');
    const f = L.FACETS.find((x) => x.id === 'kernel');
    assert.ok(f && f.label && f.private, 'kernel facet, private');
    assert.equal(L.FACET_DEFAULTS.quality.includes('kernel'), false);
    assert.equal(L.FACET_DEFAULTS.full.includes('kernel'), false);
    // every other facet still on for the time charts, exactly as before
    assert.deepEqual(L.FACET_DEFAULTS.full, L.FACETS.map((x) => x.id).filter((id) => id !== 'kernel'));
    const e = (k) => ({ m: { key: 'm' }, c: { facets: { weights: 'm', harness: 'h', kernel: { kernel: k, server_kernel: k } }, agg: { scored: 1 } } });
    const blended = L.groupConfigs([e(D711), e(D7215)], L.FACET_DEFAULTS.full);
    assert.equal(blended.length, 1);
    assert.ok(blended[0].varies.includes('kernel'), 'the pooled row says its runs differ in kernel');
    assert.equal(L.groupConfigs([e(D711), e(D7215)], [...L.FACET_DEFAULTS.full, 'kernel']).length, 2);
});

test('configLine shows the kernel with its source; the server kernel only when it differs', async () => {
    const U = await import('../plugins/bench/ui/benchmarks/util.js');
    const same = U.configLine({ ...cfg, kernel: { kernel: D711, server_kernel: D711, source: 'boot-history' } }, server());
    assert.match(same, />kernel 7\.1\.1-76070101</);
    assert.match(same, /title="[^"]*boot-history[^"]*"/);
    const lap = U.configLine({ ...cfg, kernel: { kernel: D711, server_kernel: L726, source: 'recorded' } }, server());
    assert.match(lap, />kernel 7\.1\.1-76070101 · server 7\.2\.6-76070206</);
    assert.doesNotMatch(U.configLine(cfg, server()), /kernel/);
});

test('public site: no kernel field survives sanitizing', () => {
    const cat = { models: [{ key: 'm', configs: [{ kernel: { kernel: D711, server_kernel: L726, source: 'boot-history' },
        facets: { weights: 'm', kernel: { kernel: D711, server_kernel: L726 } } }] }] };
    const out = JSON.stringify(P.sanitizeCatalog(cat));
    assert.doesNotMatch(out, /76070101|76070206|boot-history/);
});

test('schema.sql: runs ends with the runtime columns, then the three kernel columns (the indexer\'s order)', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf-8');
    const body = /CREATE TABLE IF NOT EXISTS runs \(([\s\S]*?)\n\);/.exec(sql)[1].replace(/--[^\n]*/g, '');
    const cols = body.split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
    assert.deepEqual(cols.slice(-8), ['tokens_cached', 'gpu_runtime', 'rocm', 'hipblaslt', 'gpu_runtime_source', 'kernel', 'server_kernel', 'kernel_source']);
});

// THE KERNEL OUT OF THE MACHINE (Kyle 2026-11-21): codebench harness/run.py machine_fingerprint() no longer hashes an AMD / Intel
// GPU's in-kernel `driver` (= the kernel release), and tools/rekey-machine-fp.py re-derived every stored fingerprint, so the
// laptop's 7.1.5 and 7.2.6 runs carry one fingerprint. The speed rows (`full` policy: the `machine` facet is the fingerprint and
// nothing else of the machine record) then hold both: two runs that differ only in kernel are one speed row.
test('speed rows: two runs that differ only in kernel are one row (machine facet = the fingerprint alone)', () => {
    const KEY = 'local:qwen3.8-27b:ud-q4-k-xl';
    const machine = (k) => ({ host: 'laptop', kernel: k, fingerprint: '310b185f566545f2',
        gpus: [{ vendor: 'intel', driver: k }, { vendor: 'nvidia', driver: '595.104.02' }] });
    const run = (k) => M.runDescriptor({ dir: 'b', config: { ...cfg, kernel: { kernel: D711, server_kernel: k, source: 'boot-history' } },
        server: server({ machine: machine(k), devices: 'CUDA0' }) }, 'local', KEY);
    const a = run('7.1.5-76070105-generic'), b = run(L726);
    assert.equal(a.identity('full'), b.identity('full'));
    assert.equal(a.identity('quality'), b.identity('quality'));
    assert.deepEqual(a.facets.machine, { fingerprint: '310b185f566545f2' });
});
