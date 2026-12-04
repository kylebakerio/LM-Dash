#!/usr/bin/env node
'use strict';
// APPEND ONE ENTRY TO AN EXPERIMENT'S UPDATE LOG (2026-12-03, lib/experiments.js appendLog). Kyle 12-03: "your stream of updates on
// experiments--you should write them there in a scrollable log with timestamps."
//   node plugins/bench/tools/experiments-log.js --id <experiment id> [--by claude] [--at <ISO time>] [--summary "one line"] "text ..."
//   echo "text" | node plugins/bench/tools/experiments-log.js --id <experiment id> [--by kyle]
// --summary (2026-12-03, Kyle: "a one-line human readable summary that shares the current suggestion from the experiment data"): the entry's
// bold first line, alone or with the text; it also becomes the experiment's current summary in the registry (an atomic rewrite).
// The id must be in the registry ($EXPERIMENTS_FILE or <lab root>/logs/experiments.json). The line goes to $EXPERIMENTS_LOG_FILE or
// <lab root>/logs/experiments-log.jsonl in one O_APPEND write (safe beside other writers) and is printed. Exit 1 (nothing written) on a bad
// id or text, 2 on bad usage. The Lab's Experiments page shows it within a minute.
const fs = require('fs');
const path = require('path');
const X = require(path.join(__dirname, '..', 'lib', 'experiments'));

const USAGE = 'usage: experiments-log.js --id <experiment id> [--by <who>] [--at <ISO time>] [--summary "one line"] ["text" (or the text on stdin)]';
const args = process.argv.slice(2), opt = {}, words = [];
for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { words.push(...args.slice(i + 1)); break; }
    if (['--id', '--by', '--at', '--summary'].includes(a)) {
        if (i + 1 >= args.length) { console.error(`${a} needs a value\n${USAGE}`); process.exit(2); }
        opt[a.slice(2)] = args[++i];
    } else if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
    else if (a.startsWith('--')) { console.error(`unknown option ${a}\n${USAGE}`); process.exit(2); }
    else words.push(a);
}
if (!opt.id) { console.error(`no --id\n${USAGE}`); process.exit(2); }
let text = words.join(' ');
if (!text && !opt.summary && !process.stdin.isTTY) { try { text = fs.readFileSync(0, 'utf8'); } catch { text = ''; } }
try {
    const e = X.appendLog({ id: opt.id, text, summary: opt.summary == null ? null : opt.summary, by: opt.by == null ? 'claude' : opt.by, at: opt.at == null ? null : opt.at });
    process.stdout.write(`${JSON.stringify(e)}\n`);
} catch (err) {
    console.error(`not written: ${err.message}`);
    process.exit(1);
}
