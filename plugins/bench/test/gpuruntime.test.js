'use strict';
// THE GPU RUNTIME A RUN USED (2026-11-12, Kyle installs ROCm 10.1 next to /opt/rocm-7.2.4: "we just mark it as a factor and allow
// differentiating later for analysis but presume equivalence on quality"). The harness (codebench harness/run.py gpu_runtime)
// records server.gpu_runtime {backend, label 'rocm 7.2.4' | 'rocm 10.1.0' | ..., rocm, hip, hipblaslt, source 'proc-maps'} from
// the serving process's /proc maps. The dashboard:
//  - lib/codebench.js configOf carries it into the run's server block (the whitelist);
//  - ui/benchmarks/util.js configLine shows its label (tooltip: install, HIP, hipBLASLt);
//  - lib/models.js runDescriptor leaves it out of EVERY grouping: quality and full identities are the same with or without it,
//    so no row or speed group splits on it (old results do not have the field).
// bench.sqlite `runs` gains gpu_runtime / rocm / hipblaslt / gpu_runtime_source (db/schema.sql), filled by codebench's indexer.
const test = require('node:test');
const { dash } = require('./dash');   // the LL-Dash checkout under test
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../lib/codebench');
const M = require('../lib/models');

const RT = { backend: 'rocm', label: 'rocm 10.1.0', rocm: '10.1.0', rocm_root: '/opt/rocm/core-10.1', hip: '7.16.26385',
    hipblaslt: '1.4.1', hipblaslt_table: '100401', process: 'strata', source: 'proc-maps' };
const MP = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const LC = `/b/llama-server -m ${MP} -c 131072 -ngl 999 -fa on -np 1 --jinja --cache-type-k q8_0 --cache-type-v q8_0 -dev ROCm0`;
const server = (extra) => ({ model_path: MP, build_info: 'b11815-b11815-tarball', n_ctx: 131072, launch_command: LC, devices: 'ROCm0', ...extra });
const cfg = { runner: 'opencode', model: 'llama-local/local-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };

test('configOf carries server.gpu_runtime (manifest or top-level server)', () => {
    const a = C.configOf({ manifest: { runner: 'opencode', server: server({ gpu_runtime: RT }) } });
    assert.deepEqual(a.server.gpu_runtime, RT);
    const b = C.configOf({ runner: 'opencode', server: server({ gpu_runtime: RT }) });
    assert.deepEqual(b.server.gpu_runtime, RT);
    const old = C.configOf({ manifest: { runner: 'opencode', server: server() } });
    assert.equal('gpu_runtime' in old.server, false);
});

test('runDescriptor: the runtime is in no identity (quality, full)', () => {
    const KEY = 'local:qwen3.8-27b:ud-q4-k-xl';
    const without = M.runDescriptor({ dir: 'b', config: cfg, server: server() }, 'local', KEY);
    const r10 = M.runDescriptor({ dir: 'b', config: cfg, server: server({ gpu_runtime: RT }) }, 'local', KEY);
    const r7 = M.runDescriptor({ dir: 'b', config: cfg, server: server({ gpu_runtime: { ...RT, label: 'rocm 7.2.4', rocm: '7.2.4' } }) }, 'local', KEY);
    for (const pol of ['quality', 'full']) {
        assert.equal(r10.identity(pol), without.identity(pol), pol);
        assert.equal(r7.identity(pol), r10.identity(pol), pol);
    }
});

test('configLine shows the label, with the install in its tooltip; nothing when absent', async () => {
    const U = await import('../ui/benchmarks/util.js');
    const html = U.configLine(cfg, server({ gpu_runtime: RT }));
    assert.match(html, />rocm 10\.1\.0</);
    assert.match(html, /title="GPU runtime the server loaded \(proc-maps, process strata\) · ROCm 10\.1\.0 at \/opt\/rocm\/core-10\.1 · HIP 7\.16\.26385 · hipBLASLt 1\.4\.1 \(table 100401\)"/);
    assert.doesNotMatch(U.configLine(cfg, server()), /rocm \d/);
    assert.doesNotMatch(U.configLine(cfg, server({ gpu_runtime: { source: 'proc-maps' } })), /GPU runtime/);
});

test('schema.sql: runs has the four runtime columns after tokens_cached, in the indexer\'s order', () => {
    const sql = fs.readFileSync(dash('db', 'schema.sql') /* TRANSITIONAL-BENCH: the bench tables move out of the core schema */, 'utf-8');
    const body = /CREATE TABLE IF NOT EXISTS runs \(([\s\S]*?)\n\);/.exec(sql)[1].replace(/--[^\n]*/g, '');
    const cols = body.split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
    // right after tokens_cached (the kernel columns follow them since 2026-11-20: test/kernel.test.js)
    const i = cols.indexOf('tokens_cached');
    assert.deepEqual(cols.slice(i, i + 5), ['tokens_cached', 'gpu_runtime', 'rocm', 'hipblaslt', 'gpu_runtime_source']);
});
