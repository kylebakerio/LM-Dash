#!/usr/bin/env node
'use strict';
// CHECK THE EXPERIMENTS REGISTRY AGAINST THE DATABASE (2026-12-03, lib/experiments.js). Run it after adding or changing an experiment:
//   node plugins/bench/tools/experiments-check.js [--id <experiment id>] [--names]
// For every arm: the batteries its patterns match (an official entry: its counted attempts), their scored runs, the attempts its grid
// counts (and passes), the most attempts any one problem holds (a -cont chain counted twice shows up here), and the queue items it
// matches by status (pending / running are its boxes; paused and the rest are not shown). --names lists the matched batteries.
// Read-only (bench.sqlite opened read-only; the registry, board and grid files only read). The registry: $EXPERIMENTS_FILE or
// <lab root>/logs/experiments.json.
const path = require('path');
const X = require(path.join(__dirname, '..', 'lib', 'experiments'));
const OB = require(path.join(__dirname, '..', 'lib', 'officialboard'));
const OG = require(path.join(__dirname, '..', 'lib', 'officialgrid'));

const args = process.argv.slice(2);
const only = args.includes('--id') ? args[args.indexOf('--id') + 1] : null;
const names = args.includes('--names');

const Database = require('better-sqlite3');
const db = new Database(require(path.join(__dirname, '..', 'lib', 'core')).lib('db').DB_PATH, { readonly: true, fileMustExist: true });
try {
    const board = OB.load(), cfg = OG.loadConfig();
    const reg = X.checkEntries(X.load(), board);
    for (const e of reg.errors) console.log(`REGISTRY: ${e.error}`);
    const cx = X.context({ db, board, cfg });
    const all = cx.names();
    const queue = db.prepare('SELECT label, status FROM queue_items WHERE kind = \'run\'').all();
    const scored = (dirs) => {
        if (!dirs.length) return 0;
        let n = 0;
        for (let i = 0; i < dirs.length; i += 500) {
            const part = dirs.slice(i, i + 500);
            n += db.prepare(`SELECT count(*) AS n FROM runs WHERE battery IN (${part.map(() => '?').join(',')}) AND excluded = 0 AND task NOT LIKE '%+bonus' AND status IN ('pass','pass*','fail','TIMEOUT')`).get(...part).n;
        }
        return n;
    };
    for (const e of X.ordered(reg.experiments)) {
        if (only && e.id !== only) continue;
        console.log(`\n== ${e.id} [${e.status}] ${e.title}`);
        for (const err of e.errors) console.log(`   ERROR: ${err}`);
        if (!e.grid) { console.log('   (no grid)'); continue; }
        const t0 = Date.now();
        const g = X.buildGrid(e, { cx, catalog: null, fit: null });
        const ms = Date.now() - t0;
        if (g.error) { console.log(`   GRID ERROR: ${g.error}`); continue; }
        console.log(`   columns ${e.grid.columns === 'from-arms' || Array.isArray(e.grid.columns) ? (Array.isArray(e.grid.columns) ? `list of ${e.grid.columns.length}` : 'from-arms') : e.grid.columns}: ${g.set.problems.length} problems; built in ${ms} ms`);
        const arms = e.grid.official_grid_rows ? g.rows.map((r) => ({ label: `${r.model}${r.arm ? ` (${r.arm})` : ''}`, official_entry: r.entry })) : e.grid.arms;
        arms.forEach((a, i) => {
            const r = g.rows[i];
            let match, dirs;
            if (a.official_entry) {
                const en = board.entries.find((x) => x.id === a.official_entry);
                match = X.entryMatcher(en);
                dirs = [...new Set(Object.values(r.cells || {}).flat().map((x) => x.dir))];
            } else { match = X.armMatcher(a); dirs = all.filter(match); }
            const q = {};
            for (const it of queue) if (match(it.label)) q[it.status] = (q[it.status] || 0) + 1;
            const maxPer = Math.max(0, ...Object.values(r.cells || {}).map((l) => l.length));
            const qs = Object.entries(q).sort().map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
            console.log(`   - ${a.label}${a.official_entry ? ` [entry ${a.official_entry}${a.attempt ? `, attempt ${a.attempt}` : a.attempts ? `, first ${a.attempts}` : ''}]` : ''}: ${a.official_entry ? `${dirs.length} batteries in its counted attempts` : `${dirs.length} batteries, ${scored(dirs.filter((d) => all.includes(d)))} scored runs`}; grid ${r.counted || 0} attempts, ${r.passes || 0} passed, ${r.problemsRun || 0} problems, max ${maxPer}/problem; queue ${qs}${r.error ? `; ERROR ${r.error}` : ''}`);
            if (names && dirs.length) for (const d of dirs.slice(0, 60)) console.log(`       ${d}`);
        });
    }
} finally { db.close(); }
