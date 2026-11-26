'use strict';
// dash-bench: the benchmark side of LL-Dash, as a plugin (docs/plugins.md in LL-Dash). Being moved out of the core a
// piece at a time (2026-11-26); what is here so far:
//   - the queue's hold on this machine's cards: device probes wait or are refused while queue work is on a local
//     card (deviceProbe.busy / hardBusy), and a launch that needs a card a running item holds is refused
//     (launch.busyCards)
//   - the machine / build fingerprints of each request row, from codebench's harness (requests.identity)
//   - the lab blog's editor (/posts, /api/posts/*), launch sweeps (/api/sweep/*) and the external suites (/api/suite/*)
// Config (dashboard.config.json): bench.codebenchRoot (default $CODEBENCH_ROOT, else ~/code/codebench).
const path = require('path');
const os = require('os');
const core = require('./lib/core');

const HARD_BUSY_TTL_MS = 3000;

exports.register = (ctx) => {
    core.init(ctx.lib, ctx.coreDir);
    const { createQueueState } = require('./lib/queuestate');
    const cards = require('./lib/cardguard');
    const { createIdentity } = require('./lib/identity');
    const launchGuard = ctx.lib('launchguard');
    const deviceProbe = ctx.lib('deviceprobe');
    const procs = ctx.lib('procs');

    const settings = () => ((ctx.config && ctx.config()) || {}).bench || {};
    const home = (p) => (p === '~' ? os.homedir() : String(p).startsWith('~/') ? path.join(os.homedir(), String(p).slice(2)) : p);
    const codebenchRoot = () => (settings().codebenchRoot ? home(settings().codebenchRoot) : process.env.CODEBENCH_ROOT || path.join(os.homedir(), 'code', 'codebench'));
    ctx.configKeys(['bench']);

    const queue = createQueueState({ dbPath: () => ctx.lib('db').DB_PATH });
    const runningItems = () => Object.values(queue.read().running || {});

    // A probe waits while a queue item runs on a local lane (an explicit refresh probes anyway)
    ctx.hook('deviceProbe.busy', () => deviceProbe.busyReason({ runningItems: runningItems() }));

    // No probe at all, "probe now" included: any of the queue's hard signals (lib/cardguard.js)
    let hard = { at: 0, why: null };
    ctx.hook('deviceProbe.hardBusy', () => {
        if (Date.now() - hard.at < HARD_BUSY_TTL_MS) return hard.why;
        let why;
        try {
            const q = queue.read();
            why = cards.hardBusyReason({ runningItems: Object.values(q.running || {}), queueWork: cards.localQueueWork(procs.readProcs()),
                lockHeld: cards.lockHeld(), queueUnread: q.ok === false });
        } catch (err) {
            why = `the queue state could not be read (${err.message})`;
        }
        hard = { at: Date.now(), why };
        return why;
    });

    // The cards running queue items hold (lib/launchguard.js busyCards: a lane's own card, or the ones its item names)
    ctx.hook('launch.busyCards', (topology) => {
        const q = queue.read();
        return launchGuard.busyCards(Object.values(q.running || {}), q.runtimes || {}, topology);
    });

    // Routes (moved from server4.js a cluster at a time)
    require('./routes/posts')(ctx);
    require('./routes/sweeps')(ctx);

    const identity = createIdentity({ harnessDir: () => process.env.CODEBENCH_HARNESS || path.join(codebenchRoot(), 'harness'), warn: ctx.log.warn });
    ctx.hook('requests.identity', (binary) => identity.forBinary(binary));
};
