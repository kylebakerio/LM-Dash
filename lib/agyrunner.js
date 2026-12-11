'use strict';
// Detached runner for Antigravity CLI (agy / Gemini) turns.
// Double-forks so `agy` and its watcher live under PID 1 (outside pm2's dashboard process tree),
// streaming stdout/stderr to `<sid>.run.jsonl` / `<sid>.run.err` and recording lifecycle in `<sid>.run.json`.
const fs = require('fs');
const { spawn } = require('child_process');

function writeJsonAtomic(file, obj) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, file);
}

function readStdinAll() {
    return new Promise((resolve, reject) => {
        let buf = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => { buf += c; });
        process.stdin.on('end', () => resolve(buf));
        process.stdin.on('error', reject);
    });
}

async function runDetach() {
    const raw = await readStdinAll();
    const watch = spawn(process.execPath, [__filename, '--watch'], {
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    });
    watch.stdin.write(raw);
    watch.stdin.end();

    const ackStream = watch.stdio[3];
    const ack = await new Promise((resolve) => {
        let out = '';
        let done = false;
        const finish = (val) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(val);
        };
        const timer = setTimeout(() => finish(JSON.stringify({ ok: false, error: 'agyrunner --watch ack timeout' })), 10000);
        ackStream.setEncoding('utf8');
        ackStream.on('data', (c) => {
            out += c;
            const i = out.indexOf('\n');
            if (i >= 0) finish(out.slice(0, i));
        });
        ackStream.on('end', () => finish(out.trim() || JSON.stringify({ ok: false, error: 'agyrunner --watch exited without ack' })));
        ackStream.on('error', (e) => finish(JSON.stringify({ ok: false, error: e.message })));
        watch.on('error', (e) => finish(JSON.stringify({ ok: false, error: e.message })));
    });
    try { ackStream.destroy(); } catch { /* ignore */ }
    watch.unref();
    process.stdout.write(`${ack}\n`, () => process.exit(0));
}

async function runWatch() {
    process.on('SIGHUP', () => {});
    process.on('SIGPIPE', () => {});
    let spec;
    try {
        spec = JSON.parse(await readStdinAll());
    } catch (e) {
        try { fs.writeSync(3, `${JSON.stringify({ ok: false, error: e.message })}\n`); fs.closeSync(3); } catch { /* ignore */ }
        process.exit(1);
    }

    const { bin, args, cwd, env, runJson, runJsonl, runErr, runIn, sid, mid, startedAt, turnBy } = spec;
    let acked = false;
    const sendAck = (obj) => {
        if (acked) return;
        acked = true;
        try { fs.writeSync(3, `${JSON.stringify(obj)}\n`); } catch { /* ignore */ }
        try { fs.closeSync(3); } catch { /* ignore */ }
    };

    let inFd = null, outFd = null, errFd = null;
    try {
        inFd = fs.openSync(runIn, 'r');
        outFd = fs.openSync(runJsonl, 'a', 0o600);
        errFd = fs.openSync(runErr, 'a', 0o600);
    } catch (e) {
        try { if (inFd != null) fs.closeSync(inFd); } catch { /* ignore */ }
        try { if (outFd != null) fs.closeSync(outFd); } catch { /* ignore */ }
        try { if (errFd != null) fs.closeSync(errFd); } catch { /* ignore */ }
        try {
            writeJsonAtomic(runJson, { version: 1, sid, mid, startedAt, turnBy: turnBy || 'you', pid: null, runnerPid: process.pid, status: 'exited', code: 1, signal: null, error: e.message, finishedAt: Date.now() });
        } catch { /* ignore */ }
        sendAck({ ok: false, error: e.message });
        process.exit(1);
    }

    let child;
    try {
        child = spawn(bin, args, { cwd, env, stdio: [inFd, 'pipe', 'pipe'] });
    } catch (e) {
        try { fs.closeSync(inFd); } catch { /* ignore */ }
        try { fs.writeSync(errFd, `${e.message}\n`); } catch { /* ignore */ }
        try { writeJsonAtomic(runJson, { version: 1, sid, mid, startedAt, turnBy: turnBy || 'you', pid: null, runnerPid: process.pid, status: 'exited', code: 1, signal: null, error: e.message, finishedAt: Date.now() }); } catch { /* ignore */ }
        try { fs.closeSync(outFd); } catch { /* ignore */ }
        try { fs.closeSync(errFd); } catch { /* ignore */ }
        sendAck({ ok: false, error: e.message });
        process.exit(1);
    }
    try { fs.closeSync(inFd); } catch { /* ignore */ }

    const baseMeta = { version: 1, sid, mid, startedAt, turnBy: turnBy || 'you', pid: child.pid || null, runnerPid: process.pid };

    child.stdout.on('data', (chunk) => {
        try { fs.writeSync(outFd, chunk); } catch { /* ignore */ }
    });
    child.stderr.on('data', (chunk) => {
        try { fs.writeSync(errFd, chunk); } catch { /* ignore */ }
    });

    let settled = false;
    const finish = (code, signal, errMsg = null) => {
        if (settled) return;
        settled = true;
        if (errMsg) {
            try { fs.writeSync(errFd, `${errMsg}\n`); } catch { /* ignore */ }
        }
        try {
            writeJsonAtomic(runJson, {
                ...baseMeta,
                pid: child.pid || baseMeta.pid,
                status: 'exited',
                code: code == null ? (signal ? null : 0) : code,
                signal: signal || null,
                ...(errMsg ? { error: errMsg } : {}),
                finishedAt: Date.now(),
            });
        } catch { /* ignore */ }
        try { fs.unlinkSync(runIn); } catch { /* ignore */ }
        try { fs.closeSync(outFd); } catch { /* ignore */ }
        try { fs.closeSync(errFd); } catch { /* ignore */ }
        sendAck({ ok: false, error: errMsg || `exited (${signal || code})` });
        process.exit(0);
    };

    child.once('spawn', () => {
        baseMeta.pid = child.pid || null;
        try { writeJsonAtomic(runJson, { ...baseMeta, status: 'running' }); } catch { /* ignore */ }
        sendAck({ ok: true, pid: baseMeta.pid, runnerPid: process.pid });
    });
    child.on('error', (e) => finish(1, null, e.message));
    child.on('close', (code, signal) => finish(code, signal));
}

const mode = process.argv[2];
if (mode === '--detach') runDetach().catch((e) => { process.stdout.write(`${JSON.stringify({ ok: false, error: e.message })}\n`, () => process.exit(1)); });
else if (mode === '--watch') runWatch().catch(() => process.exit(1));
else {
    process.stderr.write('usage: agyrunner.js --detach | --watch\n');
    process.exit(2);
}
