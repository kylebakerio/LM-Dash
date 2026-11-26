'use strict';
// COMPOSITE SUB-SCORES (2026-11-25). Kyle 11-24: composites belong on the Leaderboard, "scored by bugs fixed (member-level
// pass/fail), not all-or-nothing"; single-bug problems stay pass/fail.
// A composite task (codebench tools/build-multitask.py) lists its bugs in task.yaml `members`: bug -> its hidden-test files.
// A bug is FIXED in a run when every case of its own files passed -- codebench tools/multitask-report.py's rule, kept exactly:
// a case belongs to file p when its name starts "p >" (vitest) or "p::" (pytest); a bug with no case of its own is not fixed.
// What leaves this module is COUNTS ONLY ({ fixed, of }): the member names and their test files are the answer key and never
// reach a catalog or a page.
//
// PER ATTEMPT (attemptBugs), the rule every reader shares:
//   pass / pass*            every bug (of / of), whatever the cases say -- a conditional pass or a hand verdict included
//   any other scored status its own cases (a TIMEOUT's tree is the tree at its cap), at most of - 1: a non-pass never reads
//                           as every bug fixed (what failed is something the members' cases do not show, e.g. a broken
//                           pass-to-pass test)
//   no case record          0 (as its fail), marked byStatus

const SOLVED = new Set(['pass', 'pass*']);
const unq = (s) => String(s).trim().replace(/^(['"])(.*)\1$/, '$2');

/** task.yaml text -> [[bug, [file prefixes]]] in file order, or null when it has no `members:` block. Reads the block form
 *  yaml.dump writes (`  bug:` then `  - path`, the items at the key's own indent or deeper) and `  bug: [a, b]`; stops at
 *  the next top-level key. */
function parseMembers(text) {
    const lines = String(text || '').split('\n');
    const start = lines.findIndex((l) => /^members:\s*(#.*)?$/.test(l.replace(/\s+$/, '')));
    if (start < 0) return null;
    const out = [];
    let cur = null;
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i].replace(/\s+$/, '');
        if (!line.trim() || /^\s*#/.test(line)) continue;
        if (/^\S/.test(line)) break;                                   // the next top-level key
        let m;
        if ((m = /^\s*-\s+(.+)$/.exec(line))) { if (cur) cur[1].push(unq(m[1])); continue; }
        if ((m = /^\s+([^\s#:-][^:]*?|'[^']*'|"[^"]*"):\s*(.*)$/.exec(line))) {
            cur = [unq(m[1]), []];
            out.push(cur);
            const rest = m[2].trim();
            const flow = /^\[(.*)\]$/.exec(rest);
            if (flow) cur[1].push(...flow[1].split(',').map(unq).filter(Boolean));
            else if (rest && !rest.startsWith('#')) cur[1].push(unq(rest));
        }
    }
    const members = out.filter(([, files]) => files.length);
    return members.length ? members : null;
}

/** score.fail_to_pass.cases + members -> how many bugs are fixed; null when the run recorded no case list. */
function bugsFixed(cases, members) {
    if (!Array.isArray(cases) || !Array.isArray(members)) return null;
    let k = 0;
    for (const [, files] of members) {
        const mine = cases.filter((c) => c && typeof c.name === 'string' && files.some((p) => c.name.startsWith(p + ' >') || c.name.startsWith(p + '::')));
        if (mine.length && mine.every((c) => c.status === 'pass')) k++;
    }
    return k;
}

/** One result's raw grading by bugs: { of, fixed } (fixed null: no case list recorded), or null for a task that is no
 *  composite. `members`: parseMembers' list for the result's task. */
function runBugs(data, members) {
    if (!Array.isArray(members) || !members.length) return null;
    const f2p = data && data.score && data.score.fail_to_pass;
    return { of: members.length, fixed: bugsFixed(f2p && typeof f2p === 'object' ? f2p.cases : null, members) };
}

/** A scored attempt's bugs by the rule above: { fixed, of, byStatus } ; null for no composite. */
function attemptBugs(status, raw) {
    if (!raw || !(raw.of > 0)) return null;
    if (SOLVED.has(status)) return { fixed: raw.of, of: raw.of, byStatus: false };
    if (raw.fixed == null) return { fixed: 0, of: raw.of, byStatus: true };
    return { fixed: Math.max(0, Math.min(raw.fixed, raw.of - 1)), of: raw.of, byStatus: false };
}

/** [{ fixed, of, byStatus }] (a problem's attempts, in order) -> { fixed, of, runs: [[fixed, of], ...], byStatus } | null. */
function sumBugs(list) {
    const xs = (list || []).filter(Boolean);
    if (!xs.length) return null;
    return { fixed: xs.reduce((a, x) => a + x.fixed, 0), of: xs.reduce((a, x) => a + x.of, 0),
        runs: xs.map((x) => [x.fixed, x.of]), byStatus: xs.filter((x) => x.byStatus).length };
}

module.exports = { parseMembers, bugsFixed, runBugs, attemptBugs, sumBugs };
