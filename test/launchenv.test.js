'use strict';
// The environment a dashboard launch runs with (lib/launchenv.js): a launch's own engine variables (2026-11-27).
const test = require('node:test');
const assert = require('node:assert');


// 2026-11-27: a launch's own variables (/api/start `env`, the Chat take-over's relaunch of a lane's engine)
test('launchExtra: engine variables only; the port and host, card pickers and anything else are dropped and named', () => {
    const { launchExtra, launchEnv } = require('../lib/launchenv.js');
    const r = launchExtra({ GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192', LLAMA_ARG_CTX_CHECKPOINTS: 4, LLAMA_ARG_PORT: '9', HIP_VISIBLE_DEVICES: '1', PATH: '/evil', LD_PRELOAD: 'x.so', lower_case: '1' });
    assert.deepStrictEqual(r.env, { GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192', LLAMA_ARG_CTX_CHECKPOINTS: '4' });
    assert.deepStrictEqual(r.dropped.sort(), ['HIP_VISIBLE_DEVICES', 'LD_PRELOAD', 'LLAMA_ARG_PORT', 'PATH', 'lower_case']);
    assert.deepStrictEqual(launchExtra(null), { env: {}, dropped: [] });
    assert.deepStrictEqual(launchExtra(['GGML_X']), { env: {}, dropped: [] });
    const env = launchEnv({ HOME: '/h' }, { LLAMA_ARG_CTX_CHECKPOINTS: '8' });
    assert.strictEqual(env.LLAMA_ARG_CTX_CHECKPOINTS, '8', 'the launch\'s own value wins over the default');
    assert.strictEqual(env.HOME, '/h');
});

test('the launch env cannot set what the command may not: LLAMA_ARG_LOG_FILE, LLAMA_ARG_STATIC_PATH (2026-12-02)', () => {
    const r = require('../lib/launchenv.js').launchExtra({ LLAMA_ARG_LOG_FILE: '/home/u/.bashrc', LLAMA_ARG_STATIC_PATH: '/home/u', LLAMA_ARG_MEDIA_PATH: '/', GGML_X: '1' });
    assert.deepStrictEqual(r.env, { GGML_X: '1' });
    assert.deepStrictEqual(r.dropped.sort(), ['LLAMA_ARG_LOG_FILE', 'LLAMA_ARG_MEDIA_PATH', 'LLAMA_ARG_STATIC_PATH']);
});
