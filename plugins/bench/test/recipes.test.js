'use strict';
// The presets this plugin's lib/queue.js builds from the core's scored launch recipes (lib/recipes.js, 2026-10-13).
// Split from test/recipes.test.js 2026-11-26, which keeps the recipes.
// Scored launch recipes by their shape, not their device ids (lib/recipes.js, 2026-10-13), and the presets
// lib/queue.js builds from them. The first block is the recorded profiles: their output must stay the text the
// literal-id matchers produced.
const test = require('node:test');
const { need } = require('./dash');   // the LM-Dash checkout under test
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const topo = need('lib/topology');
const { createQueue } = require('../lib/queue');

const XTX = 'AMD Radeon RX 7900 XTX', R3060 = 'NVIDIA GeForce RTX 3060';
const dev = (id, description, totalMib) => ({ id, description, totalMib, freeMib: totalMib - 500 });
const TWO = topo.build({ detected: [dev('ROCm0', XTX, 24560), dev('ROCm1', XTX, 24560), dev('Vulkan0', XTX + ' (RADV NAVI31)', 24560), dev('Vulkan1', XTX + ' (RADV NAVI31)', 24560)], hostRamMib: 64200 });
const base = { build: 'all', modelPath: '/m/x.gguf', ctx: 131072, ngl: 999, fa: true, jinja: true, specType: 'draft-mtp', specDraftNMax: 2 };

// --- lib/queue.js presets, end to end on fixture files (no live profiles, no live config) ---
test('queue presets: profiles, config and variables from files; portable paths; the lane from the config', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipes-test-'));
    try {
        fs.mkdirSync(path.join(dir, 'models'));
        fs.writeFileSync(path.join(dir, 'models', 'x.gguf'), 'gguf');
        fs.writeFileSync(path.join(dir, 'vars.env'), `STOCK=${dir}/all/llama-server\nD27MTP="-dev ROCm0,CUDA0 -ts 3,1 -devd ROCm0"\n`);
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ modelsRoot: path.join(dir, 'models'), pathRoots: { LLAMA: dir },
            llamaServerBuilds: [{ id: 'main', path: '${LLAMA}/all/llama-server' }], queue: { laneByCard: { [R3060]: 'local-3060' } } }));
        const cfg = (o) => ({ config: { ...base, build: 'main', cacheK: 'q8_0', cacheV: 'q8_0', ...o } });
        fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({ version: 3, profiles: {
            'bench · A (one card)': cfg({ modelPath: '${MODELS}/x.gguf', specDraftDevice: 'ROCm1', devices: [{ id: 'ROCm1', name: XTX, share: 100 }] }),
            'bench · B (small card)': cfg({ modelPath: 'x.gguf', specDraftDevice: 'CUDA0', specType: 'ngram-mod', devices: [{ id: 'CUDA0', name: R3060, share: 100 }], rawCommand: '${LLAMA}/all/llama-server -m ${MODELS}/x.gguf --port 8080' }),
            'bench · C (no recipe)': cfg({ modelPath: '/nowhere/y.gguf', specType: 'ngram-mod', devices: [{ id: 'ROCm0', name: XTX, share: 100 }] }),
            'daily · not a bench profile': cfg({ devices: [{ id: 'ROCm0' }] }),
        } }));
        const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [path.join(dir, 'vars.env')], profilesPath: path.join(dir, 'profiles.json'), configFile: path.join(dir, 'config.json'), topology: () => TWO });
        const p = Object.fromEntries(q.presets({ models: [] }).presets.map((x) => [x.label.slice(8, 9), x]));
        assert.deepStrictEqual(Object.keys(p).sort(), ['A', 'B', 'C']);
        // the stock build is found by its path ($STOCK), written with a root in the config
        assert.strictEqual(p.A.launch_cmd, `$STOCK -m ${dir}/models/x.gguf -c 131072 -ngl 999 -fa on --cache-type-k q8_0 --cache-type-v q8_0 --spec-type draft-mtp --spec-draft-n-max 2 -np 1 --spec-draft-device ROCm1 -dev ROCm1 --jinja`);
        assert.deepStrictEqual([p.A.lane, p.A.weights, p.A.weightsOk], ['local-gpu', `${dir}/models/x.gguf`, true]);
        // a relative model path is under modelsRoot; the raw command's roots are expanded; the lane is the card's
        assert.deepStrictEqual([p.B.lane, p.B.weightsOk, p.B.launch_cmd], ['local-3060', true, `${dir}/all/llama-server -m ${dir}/models/x.gguf`]);
        assert.deepStrictEqual([p.C.launch_cmd, p.C.note, p.C.weightsOk], ['', 'not a known recipe: fill in the launch command', false]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
