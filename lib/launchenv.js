'use strict';
// --- THE ENVIRONMENT A DASHBOARD LAUNCH RUNS WITH (2026-11-11) ---
// The benchmark queue starts every llama-server with LLAMA_ARG_CTX_CHECKPOINTS=4 (codebench tools/queue-vars.env,
// since 2026-10-21): 4 context checkpoints per slot instead of llama.cpp's 32. A checkpoint is a copy of a hybrid
// model's recurrent state in system RAM (a few hundred MiB each), taken as each prompt is read, so 32 of them can hold
// several GB. The dashboard's own launches inherited pm2's environment and ran with 32: the same flags as a queue item
// but a different setup, with more host memory taken beside whatever the queue runs on the other card.
//
// Now a dashboard launch gets the same default, as an environment variable rather than a flag: the launch command a
// profile produces is unchanged, a `--ctx-checkpoints` / `-ctxcp` flag in it still wins (llama.cpp reads the variable
// only when the flag is absent), and a value already in the dashboard's own environment is kept. An engine that does
// not read the variable (Strata's launcher) is unaffected. Pure. Tested in test/launchenv.test.js.

const DEFAULTS = Object.freeze({ LLAMA_ARG_CTX_CHECKPOINTS: '4' });

// A launch's own variables (2026-11-27): /api/start `env`, for a relaunch of what a queue lane ran (the bench plugin's
// Chat take-over, plugins/bench/lib/takeover.js): the engine's tuning variables only -- GGML_* and LLAMA_ARG_* (not
// its port or host, which the command names). Card-picking variables (HIP_/CUDA_VISIBLE_DEVICES) are refused: the
// busy-card guard reads the cards from the command's -dev, and a variable would move the launch to a card it does not
// check. Anything else is dropped. -> { env, dropped: [names] }
const EXTRA_KEY = /^(GGML_[A-Z0-9_]{1,60}|LLAMA_ARG_[A-Z0-9_]{1,60})$/;
// + the variables of the flags /api/start refuses (lib/launchallow.js, 2026-12-02): a log file where the request says, a
// directory served over the model's port, local files a request may read
const EXTRA_DROP = new Set(['LLAMA_ARG_PORT', 'LLAMA_ARG_HOST', 'LLAMA_ARG_LOG_FILE', 'LLAMA_ARG_STATIC_PATH', 'LLAMA_ARG_MEDIA_PATH']);
function launchExtra(env) {
    const out = {}, dropped = [];
    if (!env || typeof env !== 'object' || Array.isArray(env)) return { env: out, dropped };
    for (const [k, v] of Object.entries(env)) {
        const ok = EXTRA_KEY.test(k) && !EXTRA_DROP.has(k) && (typeof v === 'string' || typeof v === 'number') && String(v).length <= 1000 && Object.keys(out).length < 32;
        if (ok) out[k] = String(v); else dropped.push(k);
    }
    return { env: out, dropped };
}

/** The environment for a spawned model server: `base` (default process.env) plus each default it does not set, then the
 *  launch's own variables (launchExtra's `env`), which win. */
function launchEnv(base = process.env, extra = {}) {
    const out = { ...(base || {}) };
    for (const [k, v] of Object.entries(DEFAULTS)) if (out[k] === undefined || out[k] === null || out[k] === '') out[k] = v;
    return { ...out, ...(extra || {}) };
}

module.exports = { launchEnv, launchExtra, DEFAULTS };
