'use strict';
// The llama-bench runner: the Bench tab's hardware benchmarks (a configured build's llama-bench on a model, one run or
// a matrix of them). Moved from server4.js (2026-11-26, the bench plugin); the routes are routes/llamabench.js.
//
//  - The matrix queue lives here, server-side, and chains run to run on process exit, so closing the browser tab does
//    not kill a matrix mid-flight. A model launched mid-matrix aborts the remaining runs.
//  - The transcript is cumulative across runs (capped), so a tab switch or refresh restores the whole session's results.
//    Every line also goes to <logs>/bench-history.log, which survives restarts (start() reloads its tail).
//  - Each line goes to the page as the status stream's named `bench` event ({line}); a run's end as {done: <exit code>
//    | 'signal' | 'error'}.
//  - While a run is in flight the dashboard's telemetry sampler is held on (llama-bench goes quiet for minutes during
//    deep prefills, so the request activity timeout would stop it mid-test); its series is kept when the run ends.
const path = require('path');
const fsp = require('fs').promises;
const { spawn: nodeSpawn } = require('child_process');

const OUTPUT_MAX_LINES = 4000;
const OUTPUT_KEEP_LINES = 3000;
const RESTORE_LINES = 1500;

/**
 * deps: { logsDir, serverBinary(build) -> llama-server path, recordSamples() -> {samples(), stop()},
 *         broadcast(value) (the `bench` event), ownServer() -> bool, tokenize(str) -> args, spawn? }
 */
function createLlamaBench({ logsDir, serverBinary, recordSamples, broadcast, ownServer, tokenize, spawn = nodeSpawn }) {
    const historyFile = () => path.join(logsDir, 'bench-history.log');
    let queue = [];          // the matrix runs not started yet
    let queueTotal = 0;
    let currentLabel = '';   // the run in flight (for reconnecting clients)
    let proc = null;
    let running = false;
    let lastCommand = '';
    let output = [];
    let recording = null;    // the sampler hold of the run in flight
    let lastSamples = [];
    let writeChain = Promise.resolve();

    function log(line) {
        output.push(line);
        if (output.length > OUTPUT_MAX_LINES) output = output.slice(-OUTPUT_KEEP_LINES);
        broadcast({ line });
        // Serialized: parallel un-awaited appendFile calls can land OUT OF ORDER in the file, which corrupted block
        // parsing after a restart reload.
        writeChain = writeChain.then(() => fsp.appendFile(historyFile(), line + '\n')).catch(() => {});
    }

    function launch(cfg) {
        const bin = serverBinary(cfg.build).replace(/llama-server$/, 'llama-bench');
        const args = ['-m', cfg.modelPath];
        if (cfg.rawArgs) {
            // manual run line: everything after the resolved -m, verbatim (quoted spans stay single arguments)
            args.push(...tokenize(String(cfg.rawArgs).trim()));
            return spawnRun(bin, args);
        }
        if (cfg.fa != null) args.push('-fa', cfg.fa ? '1' : '0');
        if (cfg.cacheK) args.push('-ctk', cfg.cacheK);
        if (cfg.cacheV) args.push('-ctv', cfg.cacheV);
        if (cfg.nPrompt != null && cfg.nPrompt !== '') args.push('-p', String(cfg.nPrompt));
        if (cfg.nGen != null && cfg.nGen !== '') args.push('-n', String(cfg.nGen));
        if (cfg.depths) args.push('-d', String(cfg.depths));
        if (cfg.reps != null && cfg.reps !== '') args.push('-r', String(cfg.reps));
        if (cfg.devices) args.push('-dev', String(cfg.devices));
        if (cfg.splitMode) args.push('-sm', String(cfg.splitMode));
        if (cfg.tensorSplit) args.push('-ts', String(cfg.tensorSplit));
        if (cfg.extraArgs) args.push(...tokenize(String(cfg.extraArgs).trim()));
        return spawnRun(bin, args);
    }

    // null when the run started, else why it could not
    function spawnRun(bin, args) {
        running = true;
        lastCommand = `${bin} ${args.join(' ')}`;
        log(`--- ${new Date().toLocaleString()} ---`);
        log(`$ ${lastCommand}`);
        let child;
        try {
            child = spawn(bin, args);
        } catch (err) {
            running = false;
            log(`[bench] failed to spawn: ${err.message}`);
            return err.message;
        }
        proc = child;
        recording = recordSamples();
        let lineBuf = '';
        const onData = (d) => {
            lineBuf += d.toString();
            const lines = lineBuf.split(/\r\n|\r|\n/);
            lineBuf = lines.pop();
            for (const line of lines) log(line);
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        // One-shot: on a failed spawn BOTH 'error' and 'exit' fire, and running this twice would overwrite the kept
        // series with an empty one and advance the matrix queue by TWO runs.
        let finished = false;
        const finish = (logLine, done) => {
            if (finished) return;
            finished = true;
            running = false;
            proc = null;
            lastSamples = recording ? recording.stop() : [];
            recording = null;
            log(logLine);
            broadcast({ done });
            startNext();
        };
        child.on('error', (err) => finish(`[bench] error: ${err.message}`, 'error'));
        child.on('exit', (code, signal) => {
            if (lineBuf) log(lineBuf);
            finish(`[bench] exited with ${signal ? `signal ${signal}` : `code ${code}`}`, String(code ?? 'signal'));
        });
        return null;
    }

    function startNext() {
        try {
            if (queue.length === 0) { queueTotal = 0; return; }
            if (ownServer()) {
                log('[matrix] a model was launched mid-matrix -- aborting remaining runs');
                queue = []; queueTotal = 0;
                return;
            }
            const next = queue.shift();
            const k = queueTotal - queue.length;
            currentLabel = next.label || next.devices || 'run';
            log(`===== llama-bench ${k}/${queueTotal}: ${currentLabel} =====`);
            const err = launch(next);
            if (err) startNext();
        } catch (err) {
            // A malformed queued config (a build id no longer in dashboard.config.json, say) throws inside launch --
            // and this runs from a process 'exit' handler, where an uncaught throw would take the dashboard down.
            queue = []; queueTotal = 0;
            log(`[matrix] aborted: ${err.message}`);
        }
    }

    /**
     * A run (cfg) or a matrix ({queue: [cfg, ...]}). -> {status, body}
     */
    function start(cfg) {
        if (running) return { status: 409, body: { error: 'A bench run is already in progress' } };
        // llama-bench needs the VRAM the model server is holding; refuse rather than letting both fight over it
        if (ownServer()) return { status: 409, body: { error: 'Stop the running model first -- llama-bench needs its VRAM for clean numbers' } };
        if (Array.isArray(cfg.queue)) {
            if (cfg.queue.length === 0 || cfg.queue.some((c) => !c || !c.modelPath)) {
                return { status: 400, body: { error: 'queue must be non-empty configs with modelPath' } };
            }
            queue = cfg.queue.slice(1);
            queueTotal = cfg.queue.length;
            const first = cfg.queue[0];
            currentLabel = first.label || first.devices || 'run';
            log(`===== llama-bench 1/${queueTotal}: ${currentLabel} =====`);
            const err = launch(first);
            if (err) return { status: 500, body: { error: err } };
            return { status: 200, body: { ok: true, queued: queue.length, command: lastCommand } };
        }
        if (!cfg.modelPath) return { status: 400, body: { error: 'modelPath is required' } };
        queue = []; queueTotal = 0;
        const err = launch(cfg);
        if (err) return { status: 500, body: { error: err } };
        return { status: 200, body: { ok: true, command: lastCommand } };
    }

    // Client-composed result blocks (Launch Sweep tables) appended into the same transcript and history file
    function note(lines) { for (const l of (Array.isArray(lines) ? lines.slice(0, 200) : [])) log(String(l).slice(0, 2000)); }
    function clear() { output = []; }
    const readTail = async () => (await fsp.readFile(historyFile(), 'utf-8')).split('\n').filter((l) => l !== '').slice(-RESTORE_LINES);
    // Undo for clear: the transcript tail from the history file
    async function restore() {
        try { output = await readTail(); } catch { output = []; }
        return output;
    }
    // A not-yet-started matrix run, by label
    function dequeue(label) {
        const before = queue.length;
        queue = queue.filter((q) => q.label !== label);
        if (queue.length !== before) log(`[matrix] dequeued: ${label}`);
        return { removed: before - queue.length, queueRemaining: queue.length };
    }
    // Stop also cancels the queued matrix runs
    function stop() {
        queue = []; queueTotal = 0;
        if (proc) proc.kill('SIGTERM');
    }
    function status() {
        return { running, command: lastCommand, output, queueRemaining: queue.length, queueTotal,
                 currentLabel: running ? currentLabel : '', samples: running && recording ? recording.samples() : lastSamples };
    }
    // A dashboard restart does not present an empty Bench tab: the transcript's tail comes back (onStart)
    async function reload() {
        try { output = await readTail(); } catch { /* no history yet */ }
    }
    // The dashboard shuts down: the run in flight dies with it (synchronous: also on a plain exit)
    function kill() { if (proc) { try { proc.kill(); } catch { /* gone */ } } }

    return { start, note, clear, restore, dequeue, stop, status, reload, kill, running: () => running, flushed: () => writeChain };
}

module.exports = { createLlamaBench };
