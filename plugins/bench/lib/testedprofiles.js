'use strict';
// "TESTED" FOR THE SIMPLE LAUNCHER (2026-12-02; core lib/simplelaunch.js, hook launch.testedProfiles). Kyle: in the lab a
// profile is tested when "its launch config matches a catalog row with at least 10 scored runs" (the core applies the 10).
//
// HOW A PROFILE MATCHES A ROW: its launch command (the core resolves the profile into the command /api/start would run)
// goes through this plugin's own config identity, lib/configid.js identityOfSpec -- the catalog ROW a run of that command
// is filed under (the weights file by content, thinking off, row / Strata variant, with the Models page's two folds) --
// and the context it serves (the scheduling key's n_ctx). Its runs: every scored result (scoredIndex: not an excluded
// status, not a +bonus row, not an INVALID- battery) on that row at that context, whatever the harness, prompt level or
// cap; one result counted once (a 3 h run that finished inside 2 h is also filed under the 2 h key).
//
// Hooks answer synchronously, and the index can take seconds to build: answers come from a cache built a moment after
// the first ask (and again once it is cacheMs old); until then, nothing is "tested" (the menu shows the recent ones).
function createTestedProfiles({ identityOf, index, now = Date.now, defer = setImmediate, cacheMs = 10 * 60 * 1000, log = () => {} }) {
    let runsByRowCtx = null;            // Map("rowKey|n_ctx" -> runs)
    const idCache = new Map();          // launch command -> { rowKey, ctx } | null
    let builtAt = 0, building = false;

    const parseKey = (k) => { try { const a = JSON.parse(k); const o = Object.fromEntries(a); return { row: o.row, ctx: o.n_ctx }; } catch { return null; } };

    function build() {
        building = false;
        let idx;
        try { idx = index(); } catch (err) { log(`tested profiles: ${err.message}`); return; }
        const seen = new Map();           // "row|ctx" -> Set(result)
        for (const [k, tasks] of (idx && idx.cells) || new Map()) {
            const p = parseKey(k);
            if (!p || !p.row) continue;
            const rc = `${p.row}|${p.ctx}`;
            if (!seen.has(rc)) seen.set(rc, new Set());
            const s = seen.get(rc);
            for (const [task, recs] of tasks) for (const r of recs || []) s.add(`${task}\0${r.dir}\0${r.ranAt}`);
        }
        runsByRowCtx = new Map([...seen].map(([rc, s]) => [rc, s.size]));
        builtAt = now();
    }

    function identity(command) {
        if (!idCache.has(command)) {
            let id = null;
            try {
                const x = identityOf(command);
                const p = x && x.key ? parseKey(x.key) : null;
                id = x && x.rowKey ? { rowKey: x.rowKey, ctx: p ? p.ctx : null } : null;
            } catch { id = null; }
            idCache.set(command, id);
        }
        return idCache.get(command);
    }

    return {
        // [{name, command}] -> [{name, runs, row}] for the profiles with scored runs on their row
        answer(profiles) {
            if ((!runsByRowCtx || now() - builtAt > cacheMs) && !building) { building = true; defer(build); }
            if (!runsByRowCtx) return [];
            const out = [];
            for (const p of profiles || []) {
                if (!p || !p.command) continue;
                const id = identity(String(p.command));
                const runs = id ? runsByRowCtx.get(`${id.rowKey}|${id.ctx}`) || 0 : 0;
                if (runs > 0) out.push({ name: p.name, runs, row: id.rowKey });
            }
            return out;
        },
    };
}

module.exports = { createTestedProfiles };
