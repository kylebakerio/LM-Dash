// The launcher's Images switch (2026-11-13, Kyle: "the dash launcher should allow enabling image features") and this
// plugin's queue: its presets never get it (lib/queue.js). Split from test/images.test.js 2026-11-26, which keeps the
// launch per engine, lib/images.js, the page row and the server wiring. Every file is a temp fixture. Nothing starts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const touch = (p, text = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };

// A Strata install the way ours look: serve/server.py with the picture code, an engine that knows --vision, its
// queue-serve.sh, the Flash-Next shards in a models folder. `reader` / `projector` add the two files images need.
function strataFixture(t, { reader = false, projector = false, projectorUp = false, swift = false, serve = 'class Vision:\n', engine = 'strata --vision --pack' } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'images-strata-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'Strata-9.9.9');
    touch(path.join(dir, 'serve', 'server.py'), serve);
    const exe = touch(path.join(dir, 'engine', 'strata'), engine);
    touch(path.join(dir, 'queue-serve.sh'), '#!/bin/sh\n');
    const stem = swift ? 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS' : 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS';
    const native = touch(path.join(root, 'data', 'models', 'IQ3_XXS', `${stem}-00001-of-00002.gguf`));
    touch(path.join(root, 'data', 'models', 'IQ3_XXS', `${stem}-00002-of-00002.gguf`));
    const mmName = swift ? 'mmproj-Swift-Qwen3.8-Flash-Next-BF16.gguf' : 'mmproj-Qwen3.8-Flash-Next-BF16.gguf';
    const mm = projectorUp ? path.join(root, 'data', 'models', mmName) : path.join(path.dirname(native), mmName);
    if (projector || projectorUp) touch(mm, 'p'.repeat(1234));
    if (reader) touch(path.join(dir, 'engine', 'strata-vision'));
    const cfg = {
        exe, args: ['--pack', path.join(root, 'data', 'packs', 'iq3_xxs'), '--native', native, '--max-context', '131072', '--kv', 'int8', '--spec', '4'],
        cwd: dir, model_name: 'qwen3.8-flash-next-iq3_xxs', log: path.join(dir, 'strata-iq3_xxs.log'), port: 8080, backend: 'hip',
        sampling: { temperature: 1.0, top_p: 0.95, top_k: 20 }, gpu: 0,
    };
    const basePath = path.join(dir, 'strata-iq3_xxs.json');
    fs.writeFileSync(basePath, JSON.stringify(cfg, null, 2));
    const out = path.join(root, 'derived');
    return { root, dir, exe, native, mm, basePath, cfg, out, reader: path.join(dir, 'engine', 'strata-vision') };
}
const LLAMA = { modelPath: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', build: 'b', ctx: 131072, ngl: 999, fa: true, cacheK: 'q8_0', cacheV: 'q8_0',
    specType: 'draft-mtp,ngram-mod', specDraftNMax: 2, specDraftDevice: 'ROCm0', jinja: true, reasoningPreserve: true, loadMode: 'none' };

// ---------------------------------------------------------------- the queue never gets pictures
test('queue presets: a bench profile carrying images / mmprojEnabled gives the same launch as without (lib/queue.js)', (t) => {
    const { createQueue } = require('../lib/queue');
    const f = strataFixture(t, { reader: true, projector: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'images-queue-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const raw = '/b/llama-server -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf -c 131072 -ngl 999 -fa on --jinja -dev ROCm0';
    const write = (extra) => {
        const p = path.join(tmp, `profiles-${Object.keys(extra).length}.json`);
        fs.writeFileSync(p, JSON.stringify({ version: 1, profiles: {
            'bench · Strata Flash-Next IQ3_XXS': { config: { engine: 'strata', strataBase: f.basePath, ...extra } },
            'bench · Qwen3.8-27B raw': { config: { ...LLAMA, devices: [{ id: 'ROCm0', share: 100 }], rawCommand: raw, ...extra } },
        } }));
        return p;
    };
    const presetsWith = (extra) => {
        const q = createQueue({ dbPath: path.join(tmp, 'q.sqlite'), envFiles: [], profilesPath: write(extra), configFile: path.join(tmp, 'none.json') });
        return q.presets({ models: [] }).presets.filter((p) => p.source === 'profiles.json').map((p) => [p.id, p.launch_cmd]);
    };
    const plain = presetsWith({});
    assert.equal(plain.length, 2);
    assert.deepEqual(presetsWith({ images: true, mmprojEnabled: true, mmprojPath: f.mm, mmprojOffload: false }), plain);
    assert.ok(plain.every(([, cmd]) => !/vision|mmproj/.test(cmd)));
});
