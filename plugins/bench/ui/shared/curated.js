// THE LEADERBOARD (2026-11-23; built 2026-11-22 as the "curated board"). Kyle 11-22: "On our curated table, for now just have
// one row per given model quant ... preliminary rows ... superceded by official runs"; 11-22 "In this new board, engine version
// DOES count"; 11-23: "Don't split opus medium and opus high ...; only one config per model. The difference between high and
// medium can live in the solve map and a blog post and the model detail page." and "don't call them curated leaderboards".
//
// ONE ROW PER MODEL: a local model + quant, or a cloud model (its efforts are configs of it). A row shows exactly ONE CONFIG's
// results -- never a pool across configs. A CONFIG (curatedConfigOf) = engine version (Strata by install, Maya by version,
// Avalon by commit, llama.cpp by build; curatedEngineOf) + context size + KV type + output flags (sampling, template, reasoning;
// "--jinja" alone is the default) + effort (cloud). Within one config these pool: cards and split, copies of the weights file,
// backend build dirs of one version, prompt levels L2 / L3, time caps, dates. The other configs live on the Solve map and the
// model's page.
// WHICH CONFIG (2026-11-30, Kyle: "the leaderboard is just meant to show the strongest config of a given quant file"): the strongest
// official entry with a full first pass over its set (tentative until its passes are complete: "Official tentative rows should show even
// when one pass is done"), else the strongest config with enough results (leaderboard.js bestConfigOf, the one evidence rule). A prompt
// setup (system prompt, task driver) is part of a config and no suffix keeps a run off ("why should any suffix exclude a row?"); the
// offline docs are part of none (they are the default, and earlier runs were repaired). BONUS TESTS COUNT, each a problem of its own in
// the fit, as on the Solve map (Kyle 11-30); problem counts and the raw pass rate stay the main problems'. Until 11-30: the official
// entry's config or the config with the most problems, plain prompts only, no bonus tests.
// THINKING OFF AND REFUSAL PROJECTION ON ARE ROWS OF THEIR OWN (Kyle 11-24 ~22:35: "Those should be separate rows. Those
// might as well be different models."; CURATED_OWN_ROW): "<model> <quant> (thinking off)" with its own configs, strength,
// range, problems, attempts and speed; never pooled into the base row. Other quality variants (scaffolds / helpers /
// advisors, chat-template / rope variants, declared experiments) are left out and named on the row (CURATED_PROTOCOL).
//
//   problems   active tasks (not retired, not diagnostic) at L2 and L3 (+bonus tests count in the fit); any prompt setup, agentic
//   weighting  per problem, its pass rate over every scored attempt of the config (a conditional follow-up stamped a pass is
//              one); each PROBLEM weighs once. A COMPOSITE (several bugs in one task, task.yaml `members`) counts its BUGS FIXED
//              instead (curatedCredit, 2026-11-25). The headline is the Results page's difficulty-adjusted strength
//              (leaderboard.js difficultyAdjusted, the 2PL fit), fitted over EVERY config of every model as groups of their
//              own (no pooling; more configs, better difficulties), shown for the chosen config. Ranges are the posterior.
//   speed      never pooled: the fastest single EXACT serving config that served the row's own runs (lib/models.js
//              configsFor speedServed: the requests of each run, whatever catalog model they are filed under), at the chosen
//              config's context, >= SPEED_MIN_REQ requests in the band, by name (2026-11-24).
//
// OFFICIAL ROWS (lib/officialboard.js): an official entry is one exact config on the current official set (the earliest
// `attempts` scored runs per problem, a single-bug problem's cap judged at 2 h; a composite counts by its own result, its
// standard cap 8 h: Kyle 2026-11-25). An entry with a full first pass SUPERSEDES its model's preliminary row (2026-11-30; it was a complete
// entry); one with part of a pass shows as "official in progress (n / N)". A cloud entry's row is "cloud|<model>|effort:<effort>": the
// effort picks its config (2026-11-25, Gemini 4 Carbon high).
// CONFIDENCE ("ahead of next", "#1"; 2026-11-24): a cluster bootstrap of THIS fit, computed on the server (lib/strengthboot.js)
// and carried by the catalog as strengthBootstrap.leaderboard -- see "how sure a row's place is" at the end of this file.
import { qualityEntries, mergeTasks, difficultyAdjusted, problemOf, promptVariant, SPEED_MIN_REQ, taskGroupOf, bootGroups, bugShares, bestConfigOf, BEST_CONFIG_MIN_N, BEST_CONFIG_MIN_FRAC, strengthRank } from './leaderboard.js';

// COMPOSITES BY BUGS FIXED (2026-11-25). Kyle 11-24: the Leaderboard includes composites, "scored by bugs fixed (member-level
// pass/fail), not all-or-nothing"; single-bug problems stay pass/fail (on 210 single-bug problems x 14 configs split-half rank
// agreement was 0.77 for pass/fail against 0.73 / 0.66 for the two partial-credit readings). A composite cell carries `bugs`
// (lib/models.js bugsOfRuns: its scored runs, each a pass = every bug, else its own cases at most bugs - 1); its credit here
// is bugs fixed / bugs over its attempts -- 8/9 on one attempt is 0.89, 23/27 over three is 0.85. An official entry's
// problem carries the same from lib/officialboard.js (`credit` summed over its attempts).
// THE FIT is unchanged: the Results page's 2PL with a fractional outcome at weight 1 per problem (leaderboard.js responseOf:
// a Bernoulli log-likelihood with y in [0, 1], which every Leaderboard cell already is -- a pass rate over attempts). So a
// composite stayed ONE problem at its bugs-fixed share, the way 2 passes of 3 attempts is one problem at 0.67.
// SINCE 2026-11-29 (Kyle: composites weighted by bug) EACH BUG IS ITS OWN ITEM of the fit (leaderboard.js difficultyAdjusted,
// `bugItems`: a bug's fixed share over the cell's attempts, by position, never a name). The 11-25 reasons against it are met so:
// bugs fixed in one session are not independent trials -> each weighs 1 / (1 + (bugs - 1) x COMPOSITE_RHO), so a 9-bug composite
// is ~3.5 items, not nine; the counts and the coverage -> a composite still is one problem in both; the single-bug tasks'
// names -> the bugs are items of the composite's own and share nothing with them. `credit` (bugs fixed / bugs) is what the raw
// rate, the cells and the official score show, as before. Only the Leaderboard and the grid do this: the Results page, the
// Solve map and every count keep pass/fail.
/** A Leaderboard cell's credit: a composite's bugs fixed / bugs, else its pass rate. */
export const curatedCredit = (t) => (t && t.bugs && t.bugs.of > 0 ? t.bugs.fixed / t.bugs.of : t ? t.credit : null);
/** An official entry's problem -> its credit per attempt (composites by bugs: lib/officialboard.js `credit`). */
const officialCredit = (p) => (p.credit != null ? p.credit : p.passes) / p.attempts;
/** A cell's part of a fit group for a composite: its per-bug shares, or nothing (a single-bug problem, an older catalog). */
const itemsField = (x) => { const b = bugShares(x && x.bugItems); return b ? { bugItems: b } : {}; };

/** Key parts (`~part`) that are how a model was deployed: pooled into its model + quant row. */
export const CURATED_DEPLOY = Object.freeze([
    /^(?:strata|maya|rdna3tp|norefill|nockpt|norlc|forkenv|prefill|resall|opencode2)$/,
    /^file:[0-9a-f]+$/i,                 // another copy of the same quant's weights file
    /^rv:tensor-split[\w.-]*$/i,         // one model spread across two cards
    /^rv:ctx\d+[km]?$/i,                 // a longer context
]);
/**
 * Key parts that make ANOTHER MODEL in practice: a row of their own, "<model> <quant> (<words>)" (Kyle 11-24 ~22:35, on
 * thinking-off and projection-on configs: "Those should be separate rows. Those might as well be different models.").
 * [part, its row tag, its words]. Where the parts come from (lib/models.js withLocalVariant):
 *   nothink  thinking off: a llama.cpp launch with `--reasoning off` / `-rea off` / `--reasoning-budget 0` /
 *            enable_thinking false (THINK_OFF there), a Strata config named `-nothink` (reasoning_effort "none"), a Maya
 *            config with reasoning_effort "none". A config whose output flags turn thinking off on a model without the part
 *            joins the thinking-off row too (curatedRowOf)
 *   esp      refusal-direction projection on: a llama.cpp `--control-vector ... --control-vector-mode project` launch, a
 *            Strata config named `-esp`
 * A part combined with a scaffold (`jeff+nothink`) is the scaffold's: left out (CURATED_PROTOCOL).
 */
export const CURATED_OWN_ROW = Object.freeze([
    [/^nothink$/, 'nothink', 'thinking off'],
    [/^esp$/, 'esp', 'refusal projection on'],
]);
/** Key parts that change what was measured: left out of the row (named on it). */
export const CURATED_PROTOCOL = Object.freeze([
    [/^(?:jeff|pi|tau)(?:\+.*)?$/, 'another agent scaffold'],
    [/^helper:/, 'a helper model'],
    [/^(?:v\d+|unslothtpl)$/, 'a chat-template variant'],
    [/^yarn\d+$/, 'a rope-scaling variant'],
    [/^rv:/, 'a declared experiment (review, planning, prompt-shape ...)'],
]);
const THINK_OFF = /^(?:--reasoning|-rea)\s+off$/;

/** A row id + own-row tags (CURATED_OWN_ROW order) -> that variant's row id: key `<base key>~<tag>...`, label `<base> (<words>)`. */
export function curatedOwnRow(id, tags) {
    const own = CURATED_OWN_ROW.map(([, t]) => t).filter((t) => tags.includes(t));
    const baseKey = `local|${id.family}|${id.quant || ''}`, baseLabel = id.quant ? `${id.family} ${id.quant}` : id.family;
    if (!own.length) return { ...id, key: baseKey, label: baseLabel, own: [] };
    const words = own.map((t) => CURATED_OWN_ROW.find(([, x]) => x === t)[2]);
    return { ...id, key: `${baseKey}${own.map((t) => `~${t}`).join('')}`, label: `${baseLabel} (${words.join(', ')})`, own };
}
/** A catalog model -> { key, label, family, quant, provider, deploy: [parts pooled], own: [own-row tags], left: why it is
 *  left out | null }. */
export function curatedKeyOf(m) {
    const key = String((m && m.key) || '');
    const [base, ...parts] = key.split('~');
    if ((m && m.provider === 'cloud') || base.startsWith('cloud:')) {
        const mm = /^cloud:[^:]+:([^@/~]+)(?:@([^/~]+))?(\/[^~]*)?$/.exec(base) || [];
        const effort = mm[2] || ((m && m.efforts) || [])[0] || null;
        const family = (m && m.family) || mm[1] || key;
        const scaffold = mm[3] || '';
        const left = scaffold && scaffold !== '/solo' ? `a scaffold or advisor (${scaffold.slice(1)})` : null;
        // one row per cloud MODEL (Kyle 11-23: "Don't split opus medium and opus high"): its efforts are configs of it
        return { key: `cloud|${family}`, label: family, family, quant: null, effort, provider: 'cloud', deploy: [], left };
    }
    const family = (m && m.family) || base;
    const quant = (m && m.quant) || null;
    const deploy = [], left = [], unknown = [], own = [];
    for (const p of parts) {
        if (CURATED_DEPLOY.some((re) => re.test(p))) { deploy.push(p); continue; }
        const o = CURATED_OWN_ROW.find(([re]) => re.test(p));
        if (o) { own.push(o[1]); continue; }   // another model in practice: a row of its own (curatedOwnRow)
        const why = CURATED_PROTOCOL.find(([re]) => re.test(p));
        if (why) left.push(why[1]); else unknown.push(p);
    }
    const why = [...left, ...unknown.map((p) => `"${p}" (unclassified: add it to CURATED_DEPLOY, CURATED_OWN_ROW or CURATED_PROTOCOL)`)];
    return curatedOwnRow({ family, quant, effort: null, provider: 'local', deploy, left: why.length ? why.join(', ') : null }, own);
}
/** The row a config of model `m` belongs to: curatedKeyOf(m), except that a config whose output flags turn thinking off
 *  (`--reasoning off`) on a model without the `nothink` part is the thinking-off row's too. */
export function curatedRowOf(m, c) {
    const id = curatedKeyOf(m);
    if (id.provider !== 'local' || id.left || id.own.includes('nothink') || !curatedThinkOff(c)) return id;
    return curatedOwnRow(id, [...id.own, 'nothink']);
}
/** Do a config's output flags turn thinking off? */
export function curatedThinkOff(c) { return ((c && c.facets && c.facets.output) || []).some((x) => THINK_OFF.test(String(x))); }

// The version a Strata install REPORTS (its runs' build_info) -> the install it is, from the runs x queue launch dirs on
// 2026-11-22 (Strata-0.2.13.1 and its -rocm10.1 build report the same version: one engine). Installs that report their own
// name (0.1.30 = the unversioned "Strata" dir, 0.1.32, 0.1.40.3, 0.1.43.1, 0.1.44.1) need no entry. The EXL3 fork reports
// 0.1.44.1 too; only EXL3 weights run on it, so an EXL3 row's 0.1.44.1 is the fork. A version in neither list is shown as it
// reports itself ("Strata (reports x)") until it gets an entry.
export const STRATA_INSTALLS = Object.freeze({ '0.1.47': '0.2.2', '0.1.52': '0.2.7', '0.1.55': '0.2.9', '0.1.56': '0.2.10', '0.1.57': '0.2.11',
    '0.1.59.1': '0.2.13.1', '0.1.62': '0.2.16', '0.1.49.1': 'rdna3 fork fa5c621d7a' });
const STRATA_SELF = new Set(['0.1.30', '0.1.32', '0.1.40.3', '0.1.43.1', '0.1.44.1']);
// llama.cpp builds named by their commit where the build number says nothing (a fork's own count)
const LLAMA_COMMITS = Object.freeze({ '06cad0b': 'llama.cpp moecache 06cad0b', '9a9394a89': 'prism b10709' });

/** A config's ENGINE VERSION: { key, label, reported } (null for a cloud model). From the run's recorded build
 *  (facets.build: build_info + dir) -- never guessed: a config with no recorded build is "build unknown (<dir>)". */
export function curatedEngineOf(c, m) {
    if (m && m.provider === 'cloud') return null;
    const b = (c && c.facets && c.facets.build) || {};
    const bi = b && typeof b === 'object' && b.build_info ? String(b.build_info) : null;
    const dir = b && typeof b === 'object' && b.dir ? String(b.dir) : null;
    const unknown = () => ({ key: 'unknown:' + (dir || bi || ''), label: dir || bi ? `build unknown (${dir || bi})` : 'build unknown', reported: bi });
    let mm;
    if (bi && (mm = /^Strata\s+(\S+)/.exec(bi))) {
        const v = mm[1];
        if (v === '0.1.44.1' && /EXL3/i.test((m && m.family) || '')) return { key: 'strata:' + v, label: 'Strata EXL3 fork 5df35309ed', reported: bi };
        const label = STRATA_INSTALLS[v] ? `Strata ${STRATA_INSTALLS[v]}` : STRATA_SELF.has(v) ? `Strata ${v}` : `Strata (reports ${v})`;
        return { key: 'strata:' + v, label, reported: bi };
    }
    if (bi && (mm = /^Maya engine\s+(\S+)/.exec(bi))) return { key: 'maya:' + mm[1], label: 'Maya v' + mm[1], reported: bi };
    if (bi && (mm = /^hipfire\s+(v\S+)/.exec(bi))) return { key: 'hipfire:' + mm[1], label: 'hipfire ' + mm[1], reported: bi };
    if (/avalon/i.test(dir || '') || /avalon/i.test(bi || '')) {
        mm = /^b\d+-([0-9a-f]{7,})$/i.exec(bi || '');
        return mm ? { key: 'avalon:' + mm[1], label: 'Avalon ' + mm[1], reported: bi } : unknown();
    }
    if (bi && (mm = /^b(\d+)-(\S+)$/.exec(bi))) {
        const [, n, rest] = mm;
        if (n === '0') {   // "b0-unknown": the build number from its dir (llama-rpc/b11815-cuda13), else unknown
            const d = /(?:^|[^0-9a-z])b(\d{4,6})(?:[^0-9]|$)/i.exec(dir || '');
            return d ? { key: 'llama.cpp:b' + d[1], label: 'llama.cpp b' + d[1], reported: bi } : unknown();
        }
        if (/^b\d+-tarball$/.test(rest)) return { key: 'llama.cpp:b' + n, label: 'llama.cpp b' + n, reported: bi };
        return { key: `llama.cpp:b${n}-${rest}`, label: LLAMA_COMMITS[rest] || `llama.cpp b${n}`, reported: bi };
    }
    return unknown();
}

/** THE PROMPT SETUP a run used beyond the plain prompt: 'sysprompt-v1-3+taskdriver-v4.3-2', or null. The offline docs are not
 *  one (Kyle 2026-11-30: "docs are the new default, and we're backwards repaired, so those also shouldn't invalidate it"):
 *  'L2+docs' is a plain run, and a run with and one without the docs pool. Until 11-30 any suffix kept a run off this board
 *  ("why should any suffix exclude a row?"), docs included. */
export function curatedSetup(pl) {
    const v = promptVariant(pl);
    const bits = v == null ? [] : v.split('+').map((b) => b.trim()).filter((b) => b && b.toLowerCase() !== 'docs');
    return bits.length ? bits.join('+') : null;
}
// THE RELEASED NAMES OF TWO CANDIDATE KEYS (2026-12-08, Kyle: "call the matching candidate prompt 1.3b and B4 to 4.4"): by part, display
// only -- the stored rows keep their keys. cand-1201b2 as a PROMPT is v1.3b's text byte for byte; cand-1203b4 as a DRIVER is 4.4's build
// (only its version differs). Since Kyle's "Yes 4.4 and B4 runs count the same" (12-08) they are ONE row, filed under the candidate's keys
// (lib/models.js PROMPT_BIT_ALIAS), so the row is named by the released names. cand-1201b2 as a DRIVER is B2: unchanged.
const SETUP_ALIAS = { 'sysprompt-cand-1201b2': 'system prompt v1.3b', 'taskdriver-cand-1203b4': 'driver v4.4', 'sysprompt-v1-3b': 'system prompt v1.3b', 'taskdriver-v4.4': 'driver v4.4' };
/** A setup in words, for a row's config line. */
export function curatedSetupWords(setup) {
    if (!setup) return null;
    return String(setup).split('+').map((b) => {
        if (SETUP_ALIAS[b]) return SETUP_ALIAS[b];
        const m = /^(sysprompt|taskdriver)-v(.+)$/.exec(b);
        if (!m) return b;
        return m[1] === 'sysprompt' ? `system prompt v${m[2].replace(/-/g, '.')}` : `driver v${m[2]}`;
    }).join(' + ');
}

/** May this config's results enter a row? (agentic; any prompt setup: a setup is part of the CONFIG, and only the strongest
 *  config of a quant is shown). A thinking-off config enters its model's thinking-off row (curatedRowOf), never the base row
 *  (2026-11-24; before, it was dropped). */
export function curatedConfigOk(c) {
    if (!c || !c.agg || !c.agg.attempted) return false;
    const h = (c.facets && c.facets.harness) || {};
    if ((c.harness_mode || h.harness_mode || 'agentic') !== 'agentic') return false;
    return true;
}

/** The problems a row may hold: active tasks (not retired, not diagnostic) at L2 / L3, and their +bonus tests (Kyle 2026-11-30:
 *  the Leaderboard counts bonus tests, as the Solve map does). `{ bonus: false }`: the main problems alone. */
export function curatedProblemFilter(catalog, { bonus = true } = {}) {
    const diag = new Set((catalog && catalog.diagnosticTaskIds) || []);
    const active = new Set(((catalog && catalog.allTaskIds) || []).filter((t) => !String(t).endsWith('+bonus') && !diag.has(t)));
    return (id) => {
        const p = problemOf(id);
        return (bonus || !p.bonus) && (p.level === 'L2' || p.level === 'L3') && active.has(p.base);
    };
}

const scored = (t) => !!(t && !t.excluded && t.credit != null && t.attempts > 0);
const pick = (tasks, keep) => Object.fromEntries(Object.entries(tasks || {}).filter(([id]) => keep(id)));

// The exact serving configs that served a row's runs: each config's `speedServed` (lib/models.js: the speedConfigs ids its
// runs' requests landed in, and the catalog model those requests are filed under -- the plain model for a ~strata / ~resall
// / ~nothink run) -> [[model, speed config]], each once. `byKey`: catalog model key -> model.
export function curatedServed(byKey, configs) {
    const out = [], seen = new Set();
    for (const c of configs) for (const s of (c && c.speedServed) || []) {
        const k = `${s.model}\u0000${s.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const m = byKey.get(s.model);
        const sc = m && (m.speedConfigs || []).find((x) => x.id === s.id);
        if (sc) out.push([m, sc]);
    }
    return out;
}
// the fastest single serving config of [[model, speed config]], by its own requests (never a pooled figure)
function fastestServing(pairs, ctx = null) {
    let best = null;
    for (const [m, s] of pairs) {
        if (ctx && s.ctx != null && Number(s.ctx) !== Number(ctx)) continue;   // the chosen config's context only
        for (const band of ['at32k', 'at8k', 'at64k']) {
            const b = s[band];
            if (!b || !(b.genTps > 0) || !((b.n || 0) >= SPEED_MIN_REQ)) continue;
            const rank = band === 'at32k' ? 0 : band === 'at8k' ? 1 : 2;
            if (!best || rank < best.rank || (rank === best.rank && b.genTps > best.genTps))
                best = { rank, band: band.slice(2), genTps: b.genTps, prefillTps: b.prefillTps ?? null, n: b.n, config: s.configKey || s.id, model: m.display || m.key,
                    // a Strata serving config's card count (lib/models.js strataServing), so the cell can show it before a long name
                    ...(s.serving === 'strata' ? { cards: s.cards ?? null } : {}) };
            break;
        }
    }
    if (!best) return null;
    const { rank, ...out } = best;
    return out;
}

// what a row mixes, for its detail line
function mixOf(entries, tasks) {
    const uniq = (xs) => [...new Set(xs.filter((x) => x != null && x !== ''))];
    const engine = (c) => {
        const f = c.facets || {}, b = f.build || {};
        return (typeof b === 'object' && (b.dir || b.build_info)) || c.build_info || String(c.launchSummary || '').split(' · ')[0] || null;
    };
    const ran = Object.values(tasks).map((t) => t && t.ran_at).filter((x) => x > 0);
    return {
        models: uniq(entries.map((e) => e.m.display || e.m.key)),
        configs: entries.length,
        engines: uniq(entries.map((e) => engine(e.c))),
        contexts: uniq(entries.map((e) => e.c.ctx_label || null)),   // the catalog's own label (ctxlabel.js); never formatted here
        caps: uniq(entries.map((e) => (e.c.timeout_s ? `${Math.round(e.c.timeout_s / 60)} min` : null))),
        runners: uniq(entries.map((e) => e.c.runner)),
        from: ran.length ? Math.min(...ran) : null,
        to: ran.length ? Math.max(...ran) : null,
    };
}

// ---------------------------------------------------------------- configs
const kvLabelOf = (kv) => {   // facets.kv: null / [] = the engine's default; ["--cache-type-k q8_0", "--cache-type-v q8_0"] -> "q8_0"
    if (!Array.isArray(kv) || !kv.length) return null;
    const k = (/--cache-type-k\s+(\S+)/.exec(kv.join(' ')) || [])[1] || null, v = (/--cache-type-v\s+(\S+)/.exec(kv.join(' ')) || [])[1] || null;
    return k && v && k !== v ? `${k}/${v}` : (k || v || kv.join(' '));
};
const outputOf = (c) => {   // the output flags that change WHAT is generated; "--jinja" alone is every llama.cpp row's default
    const o = (c && c.facets && c.facets.output) || [];
    const x = (Array.isArray(o) ? o : [o]).map(String).filter((f) => f && f !== '--jinja');
    return x.length ? x.sort().join(' ') : null;
};
/** A config of a model (one row shows ONE): { key, label, engine, ctx, kv, output, effort }. */
export function curatedConfigOf(c, m) {
    const eng = curatedEngineOf(c, m);
    const ctx = Number(c.n_ctx || (c.facets && c.facets.context && c.facets.context.n_ctx)) || null;
    const kv = kvLabelOf(c.facets && c.facets.kv);
    const output = outputOf(c);
    const h = (c.facets && c.facets.harness) || {};
    const effort = m && m.provider === 'cloud' ? (c.effort || h.effort || ((m.efforts || [])[0]) || null) : null;
    const setup = curatedSetup(c.prompt_level ?? h.prompt_level);
    const key = [eng ? eng.key : 'cloud', 'ctx:' + (ctx || '?'), 'kv:' + (kv || 'default'), 'out:' + (output || '-'), 'effort:' + (effort || '-'), ...(setup ? ['prompt:' + setup] : [])].join('|');
    // the context as the catalog labels it (ctxlabel.js: never formatted here); a config without one shows its token count
    const label = [eng ? eng.label : null, effort ? `${effort} effort` : null, c.ctx_label || (ctx ? `${ctx} ctx` : null), kv ? `KV ${kv}` : null, output, curatedSetupWords(setup)].filter(Boolean).join(' · ');
    return { key, label, engine: eng, ctx, kv, output, effort, setup };
}

// an official entry's filter -> does config `x` (curatedConfigOf) match it? (n_ctx: one value or [lo, hi]; kv: e.g. q8_0)
function entryMatches(e, x) {
    const f = (e && e.filter) || {};
    const n = f.n_ctx;
    if (n != null && x.ctx != null) {
        if (Array.isArray(n) ? !(x.ctx >= n[0] && x.ctx <= n[n.length - 1]) : Number(n) !== x.ctx) return false;
    }
    if (f.kv && x.kv && f.kv !== x.kv) return false;
    return true;
}

/**
 * Everything the Leaderboard's fits are made from (no fit is run here): { rows: Map model key -> { id, configs, chosen
 * (the config shown), chosenBy, entry (its official entry), others, left }, groups (fit A: every config a group of its
 * own), officialGroups (the official entries with a full first pass), replaced (the fit keys those stand for), readyEntries,
 * entryInfo (entry id -> its row and the configs holding its runs), set, board,
 * total, keepProblem }. curatedBoard fits it once; curatedBootstrap refits it per resample.
 */
export function curatedPrepare(catalog) {
    const models = (catalog && catalog.models) || [];
    const keepProblem = curatedProblemFilter(catalog), keepMain = curatedProblemFilter(catalog, { bonus: false });
    // the bonus tests the catalog scores (models.js drops a retired or held one): an official entry's bonus results count only where one exists
    const knownBonus = new Set([...((catalog && catalog.allTaskIds) || []), ...models.flatMap((m) => (m.configs || []).flatMap((c) => Object.keys(c.tasks || {})))].filter((t) => String(t).endsWith('+bonus')));
    const board = (catalog && catalog.officialBoard) || null;
    // SEVERAL OFFICIAL SETS (2026-11-29; Kyle 11-29 approved a new problem set, official-v1.1, for the 8 official rows only -- the
    // other entries stay on official-v1): every official set (status 'current') counts, and each entry is judged on its OWN set (its
    // counts, needed attempts and completeness are lib/officialboard.js compute's, on that set). `current` is only the set the page
    // names first; it no longer filters the entries.
    const sets = Object.fromEntries(Object.entries((board && board.sets) || {}).filter(([, s]) => s && s.status === 'current').map(([id, s]) => [id, { id, ...s }]));
    const setId = board && board.current && sets[board.current] ? board.current : null;
    const set = setId ? sets[setId] : null;
    const entries = ((board && board.entries) || []).filter((e) => sets[e.set] && !e.error && e.row);
    // an entry's row key is "<model key>|<engine key>" (local|family|quant|engine): the model part picks the row. A variant entry's third
    // field is "<quant>~<setup>" (an own-row tag such as ~nothink stays part of the row; the prompt setup does not: 2026-11-30)
    const splitEntry = (e) => {
        const f = String(e.row).split('|'); if (f[0] !== 'local') return { model: f.slice(0, 2).join('|'), engine: null, setup: null };
        const [quant, ...tags] = String(f[2] || '').split('~');
        const own = tags.filter((t) => CURATED_OWN_ROW.some(([re]) => re.test(t)));
        const setup = tags.filter((t) => !CURATED_OWN_ROW.some(([re]) => re.test(t))).join('+') || null;
        return { model: `local|${f[1]}|${quant}${own.map((t) => `~${t}`).join('')}`, engine: f.slice(3).join('|') || null, setup };
    };
    const modelOfEntry = (e) => splitEntry(e).model, engineOfEntry = (e) => splitEntry(e).engine;
    // a cloud entry's effort ("cloud|<model>|effort:high"): only that effort's config is the entry's
    const effortOfEntry = (e) => { const f = String(e.row).split('|'); return f[0] !== 'local' ? ((/^effort:(.+)$/.exec(f[2] || '') || [])[1] || null) : null; };

    const rows = new Map();   // model key -> { id, configs: Map(config key -> { x, entries: [{m, c}], models: Set }), left }
    const leftBy = new Map();
    const l3 = new Set();
    for (const { m, c } of qualityEntries(models)) {
        if (!curatedConfigOk(c)) continue;
        const id = curatedRowOf(m, c);
        if (id.left) {
            const l = leftBy.get(id.key) || []; if (!l.some((x) => x.model === (m.display || m.key))) l.push({ model: m.display || m.key, why: id.left }); leftBy.set(id.key, l);
            continue;
        }
        if (!rows.has(id.key)) rows.set(id.key, { id, configs: new Map() });
        const x = curatedConfigOf(c, m);
        const r = rows.get(id.key);
        if (!r.configs.has(x.key)) r.configs.set(x.key, { x, entries: [], models: new Set() });
        const g = r.configs.get(x.key);
        g.entries.push({ m, c }); g.models.add(m);
        for (const t of Object.keys(c.tasks || {})) if (keepMain(t) && problemOf(t).level === 'L3') l3.add(t);
    }
    const l2 = new Set(((catalog && catalog.allTaskIds) || []).filter((t) => keepMain(t)));
    const total = l2.size + l3.size;

    // every config is a group of its own in the fit (nothing pooled across configs)
    const groups = [], byDir = new Map();   // battery dir -> [{ row, g }]
    for (const r of rows.values()) {
        r.left = leftBy.get(r.id.key) || [];
        for (const g of r.configs.values()) {
            g.tasks = mergeTasks(g.entries.map((e) => pick(e.c.tasks, keepProblem)));
            const all = Object.entries(g.tasks).filter(([, t]) => scored(t));
            g.cells = all.filter(([id]) => keepMain(id)); g.bonusCells = all.filter(([id]) => !keepMain(id));
            g.attempts = g.cells.reduce((s, [, t]) => s + (t.attempts || 0), 0);
            g.fitKey = `config|${r.id.key}|${g.x.key}`;
            if (g.cells.length) groups.push({ key: g.fitKey, m: { key: g.fitKey }, c: {}, tasks: Object.fromEntries(all.map(([id, t]) => [id, { attempts: 1, credit: curatedCredit(t), excluded: false, ...itemsField(t) }])) });
            for (const { c } of g.entries) for (const d of c.dirs || []) { if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push({ row: r, g }); }
        }
    }
    // WHICH ROW AN OFFICIAL ENTRY BELONGS TO, and the configs holding its runs: by its own counted batteries (the catalog files every
    // run under its config: exact), else by its row key (an entry with no run in the catalog yet)
    const readyEntries = [], entryInfo = new Map();   // entry id -> { row, stands }
    for (const e of entries) {
        const hits = new Map();   // row -> { n, gs: Set }
        for (const b of e.freshBatteries || []) for (const { row, g } of byDir.get(b) || []) { if (!hits.has(row)) hits.set(row, { n: 0, gs: new Set() }); const h = hits.get(row); h.n += 1; h.gs.add(g); }
        const top = [...hits.entries()].sort((a, b) => b[1].n - a[1].n)[0];
        let row = top ? top[0] : rows.get(modelOfEntry(e)) || null;
        let stands = top ? [...top[1].gs] : [];
        if (!top && row) {
            const eng = engineOfEntry(e), eff = effortOfEntry(e), setup = splitEntry(e).setup;
            stands = [...row.configs.values()].filter((g) => g.cells.length && (!eng || (g.x.engine && g.x.engine.key === eng)) && (!eff || g.x.effort === eff) && (g.x.setup || null) === setup && entryMatches(e, g.x));
        }
        if (!row) {
            row = { id: { key: modelOfEntry(e), label: e.label, provider: String(e.row).startsWith('local|') ? 'local' : 'cloud' }, configs: new Map(), left: [] };
            rows.set(row.id.key, row);
        }
        if (!row.entriesAll) row.entriesAll = [];
        row.entriesAll.push(e);
        entryInfo.set(e.id, { row, stands });
        if (entryReady(e, sets[e.set])) { const og = { key: officialKey(e), entry: e, row, stands }; readyEntries.push(og); if (!row.ready) row.ready = []; row.ready.push(og); }
    }
    // the entry a row names while nothing is ready: the most complete one
    for (const r of rows.values()) {
        r.entriesAll = (r.entriesAll || []).slice().sort((a, b) => (Number(b.complete) - Number(a.complete)) || (b.counted - a.counted));
        r.entry = r.entriesAll[0] || null; r.ready = r.ready || [];
    }

    // OFFICIAL GROUPS (2026-11-30: an entry counts from its first full pass -- every problem of its set has a run; Kyle: "Official
    // tentative rows should show even when one pass is done"; it was "complete", all attempts, before). Each stands in place of the
    // configs that hold its runs, so nothing counts twice.
    const officialGroups = [], replaced = new Set();
    for (const og of readyEntries) {
        const cells = Object.entries(og.entry.problems || {}).filter(([, p]) => p.attempts > 0);
        const bonus = entryBonusCells(og.entry, { keepProblem, knownBonus });
        og.cells = cells; og.bonusCells = bonus;
        officialGroups.push({ key: og.key, m: { key: og.key }, c: {}, tasks: Object.fromEntries([...cells, ...bonus].map(([id, p]) => [id, { attempts: 1, credit: officialCredit(p), excluded: false, ...itemsField(p) }])) });
        for (const g of og.stands) replaced.add(g.fitKey);
    }
    return { rows, groups, officialGroups, replaced, readyEntries, entryInfo, knownBonus, set, sets, board, total, keepProblem, keepMain };
}
/** An entry's bonus tests that the catalog scores: [[bonus problem, { attempts, passes }]]. */
export function entryBonusCells(e, { keepProblem, knownBonus }) {
    return Object.entries((e && e.bonus) || {}).filter(([id, p]) => p && p.attempts > 0 && keepProblem(id) && knownBonus.has(id));
}
/** Is every problem of the entry's set attempted at least once (a full first pass)? `set`: its set (else its own problem list). */
export function entryReady(e, set = null) {
    const ids = set && Array.isArray(set.problems) ? set.problems : Object.keys((e && e.problems) || {});
    return ids.length > 0 && ids.every((id) => { const p = ((e && e.problems) || {})[id]; return !!p && p.attempts > 0; });
}
/** How many full passes an entry has: the fewest attempts of any of its problems. */
export function entryPasses(e) { const ps = Object.values((e && e.problems) || {}); return ps.length ? Math.min(...ps.map((p) => (p && p.attempts) || 0)) : 0; }

// THE PICK (2026-11-30; Kyle: "the leaderboard is just meant to show the strongest config of a given quant file"). One fit holds every
// config and every ready official entry (in place of the configs it stands for). A row with ready official entries shows the strongest of
// them; otherwise the strongest config by leaderboard.js bestConfigOf (the one evidence rule: at least 10 scored problems and a quarter
// of the most-tested config's, ranked by the low end of the range). Fitted once per prepared catalog.
const pickCache = new WeakMap();   // P -> { adj }
export function curatedFitGroups(P) { return P.officialGroups.length ? [...P.groups.filter((g) => !P.replaced.has(g.key)), ...P.officialGroups] : P.groups; }
export function curatedPick(P) {
    let out = pickCache.get(P);
    if (out) return out;
    const gs = curatedFitGroups(P);
    const adj = gs.length ? difficultyAdjusted(gs) : new Map();
    for (const r of P.rows.values()) {
        const withData = [...r.configs.values()].filter((g) => g.cells.length), open = withData.filter((g) => !P.replaced.has(g.fitKey));
        r.others = open.length + r.ready.length;
        if (r.ready.length) {
            const og = r.ready.slice().sort((a, b) => (strengthRank(adj.get(b.key)) - strengthRank(adj.get(a.key))) || (b.entry.counted - a.entry.counted))[0];
            r.pick = { kind: 'official', og, key: og.key }; r.entry = og.entry;
            r.chosen = og.stands.filter((g) => g.cells.length).sort((a, b) => b.cells.length - a.cells.length)[0] || null; r.chosenBy = 'official';
        } else {
            const g = bestConfigOf(open, (x) => strengthRank(adj.get(x.fitKey)), (x) => x.cells.length);
            r.pick = g ? { kind: 'preliminary', g, key: g.fitKey } : null; r.chosen = g; r.chosenBy = g ? (open.length > 1 ? 'strongest' : 'only config') : null;
        }
        r.others = Math.max(0, r.others - (r.pick ? 1 : 0));
    }
    out = { adj };
    pickCache.set(P, out);
    return out;
}
/** [[problem, cell]] -> the composites among them, by bugs fixed: [{ id, fixed, of, attempts, runs, byStatus }] (id order). */
export function compositesOf(cells) {
    return (cells || []).filter(([, t]) => t && t.bugs && t.bugs.of > 0).map(([id, t]) => ({ id, fixed: t.bugs.fixed, of: t.bugs.of,
        attempts: (t.bugs.runs || []).length || t.attempts || 0, runs: (t.bugs.runs || []).slice(), byStatus: t.bugs.byStatus || 0, ...(t.bugs.atCap ? { atCap: t.bugs.atCap } : {}) }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
/** A fit group's record, to tell whether a row has results newer than a bootstrap: [scored problems, summed credit]. */
export function curatedRec(tasks) {
    let n = 0, c = 0;
    for (const t of Object.values(tasks || {})) { if (!t || t.excluded || t.credit == null) continue; n += 1; c += t.credit; }
    return [n, Math.round(c * 1000) / 1000];
}
const officialKey = (e) => `official|${e.id}`;
/**
 * How many cards a speed was served on (2026-12-01: "[object Object] cards"). A serving config's `cards` is the number; an official entry's
 * is its record per card setup (lib/officialboard.js freshSpeed), the one whose figure is shown first: "ROCm1" is 1 card, "ROCm0,ROCm1" 2 (a
 * second record is another setup's own figure, never added). null: not known; undefined: the speed says nothing of cards.
 */
export function speedCards(sp) {
    if (!sp || !('cards' in sp) || sp.cards === undefined) return undefined;
    if (!Array.isArray(sp.cards)) return sp.cards;
    const ids = new Set(String((sp.cards[0] && sp.cards[0].card) || '').split(',').map((x) => x.trim()).filter(Boolean));
    return ids.size && !ids.has('card unknown') ? ids.size : null;
}
/**
 * The Leaderboard of a catalog: { rows, total, set, drafts, method }.
 *   rows   one per MODEL (local: model + quant; cloud: model), sorted by strength: { key, label, provider, family, quant,
 *          effort, kind: 'preliminary' | 'official', config ({ key, label, ... } the ONE config shown), chosenBy ('official'
 *          | 'most problems'), otherConfigs (how many other configs of the model have results: they live on the Solve map
 *          and the model page), engine, strength, lo, hi, coverage, problems, attempts, rawRate, mix, deploy, left,
 *          modelKeys (the config's catalog models, most problems first), modelKey (the one to open), speed, speedNote,
 *          official (the entry, complete or filling), setScore / setProblems (an official row), superseded (an official row: the
 *          preliminary row of its strongest config no entry stands for and with enough results, else null),
 *          fitKey (its group in the fit: what the bootstrap's draws are keyed by), rec (curatedRec: [problems, credit]),
 *          lo / hi (the SHOWN 95% range: per end the wider of the fit's posterior and the refits' spread, see
 *          curatedApplyBootRanges), postLo / postHi (the posterior alone), rangeFrom ({ lo, hi }: 'refits' | 'fit') }
 *   total  how many problems a row could hold (active tasks at L2, and the L3 problems any config has)
 *   set    the current official set | null (the one the page names first);  drafts [{ id, problems, note }]
 *   sets   every official set: [{ id, problems (count), attempts, cap_s, harness_change, harness_change_at, current }], the current
 *          one first -- an official row is judged on its own (its setId)
 */
export function curatedBoard(catalog) {
    const P = curatedPrepare(catalog);
    const { rows, groups, officialGroups, set, sets, board, total, keepMain } = P;
    const { adj } = curatedPick(P);
    const byKey = new Map(((catalog && catalog.models) || []).map((m) => [m.key, m]));   // the models requests are filed under
    // which rows' runs each serving config served ('<model>\u0000<id>' -> Set of row keys; a run outside every row -- a
    // left-out variant, a prompt variant -- under its model's own key): a config another row's runs used is that row's
    const servedBy = new Map();
    for (const m of (catalog && catalog.models) || []) for (const c of m.configs || []) {
        if (!c.speedServed) continue;
        const id = curatedConfigOk(c) ? curatedRowOf(m, c) : null;
        const owner = id && !id.left ? id.key : `outside|${m.key}`;
        for (const s of c.speedServed) { const k = `${s.model}\u0000${s.id}`; if (!servedBy.has(k)) servedBy.set(k, new Set()); servedBy.get(k).add(owner); }
    }
    // A ROW'S SPEED CANDIDATES: the serving configs that served its runs (any of its configs), and -- where the request
    // matcher could not tie a run to its requests (lib/tps.js runRequests: a launch recorded in another form, runs before
    // the request log had depths) -- the chosen config's own catalog models' serving configs that served no OTHER row's
    // or left-out variant's runs. Never a config another row's runs used (thinking off, projection on, a chat template ...).
    const speedCandidates = (r, g) => {
        const own = curatedServed(byKey, [...r.configs.values()].flatMap((x) => x.entries.map((e) => e.c)));
        const have = new Set(own.map(([m, s]) => `${m.key}\u0000${s.id}`));
        const loose = [...g.models].flatMap((m) => (m.speedConfigs || []).filter((s) => {
            const k = `${m.key}\u0000${s.id}`;
            return !have.has(k) && ![...(servedBy.get(k) || [])].some((o) => o !== r.id.key);
        }).map((s) => [m, s]));
        return [...own, ...loose];
    };
    // the preliminary configs alone: only for what an official row superseded
    const adjA = officialGroups.length && groups.length ? difficultyAdjusted(groups) : adj;
    const recOf = new Map([...groups, ...officialGroups].map((g) => [g.key, curatedRec(g.tasks)]));

    const scoreOf = (a) => ({ strength: a ? a.strength : null, lo: a && a.lo != null ? a.lo * 100 : null, hi: a && a.hi != null ? a.hi * 100 : null, coverage: a ? a.coverage : null });
    const base = (r) => ({ key: r.id.key, label: r.id.label, provider: r.id.provider, family: r.id.family, quant: r.id.quant,
        left: (r.left || []).slice(), otherConfigs: r.others, chosenBy: r.chosenBy, official: r.entry || null });
    const bonusOf = (cells) => (cells.length ? { of: cells.length, solved: cells.reduce((n, [, t]) => n + curatedCredit(t), 0) } : null);
    const prelimRow = (r, g, A = adj) => {
        const rates = g.cells.map(([, t]) => curatedCredit(t));
        const byProblems = [...g.models].map((m) => [m, Object.keys(pick(g.entries.filter((e) => e.m === m).reduce((o, e) => Object.assign(o, e.c.tasks || {}), {}), keepMain)).length]).sort((a, b) => b[1] - a[1]);
        return {
            ...base(r), kind: 'preliminary', effort: g.x.effort, config: { key: g.x.key, label: g.x.label, ctx: g.x.ctx, kv: g.x.kv, output: g.x.output, effort: g.x.effort },
            engine: g.x.engine ? g.x.engine.label : null, engineKey: g.x.engine ? g.x.engine.key : null, engineReported: g.x.engine ? g.x.engine.reported : null,
            ...scoreOf(A.get(g.fitKey) || null), fitKey: g.fitKey, rec: recOf.get(g.fitKey) || null,
            problems: g.cells.length, attempts: g.attempts, bonus: bonusOf(g.bonusCells),
            rawRate: rates.length ? rates.reduce((s, x) => s + x, 0) / rates.length : null,
            composites: compositesOf(g.cells),
            mix: mixOf(g.entries, g.tasks),
            deploy: [...new Set(g.entries.flatMap((e) => curatedKeyOf(e.m).deploy))],
            modelKeys: byProblems.map(([m]) => m.key), modelKey: byProblems.length ? byProblems[0][0].key : null,
            // 2026-11-24 (Kyle: "use the fastest numbers in those pooled rows that are temporary composites"): the fastest
            // EXACT serving config that served the row's own runs (speedCandidates, at the chosen config's context) -- it can be
            // another install than the config above, and its name says so; never a config another row's runs used
            speed: fastestServing(speedCandidates(r, g), g.x.ctx),
            speedNote: 'the fastest single exact serving config (engine install, config file, cards) that served this row\'s runs, at its context -- it can be another engine version than the row\'s config: speed is never pooled',
        };
    };
    const out = [];
    for (const r of rows.values()) {
        if (!r.pick) continue;
        if (r.pick.kind === 'official') out.push(officialRow(r, r.pick.og));
        else out.push(prelimRow(r, r.pick.g));
    }
    function officialRow(r, og) {
        const e = og.entry;
        const a = adj.get(og.key) || null;
        const cells = og.cells;
        const rates = cells.map(([, x]) => officialCredit(x));
        // the config that holds its runs (the one with the most problems), for its config line, what it mixes and its model
        const g = r.chosen, s0 = g ? prelimRow(r, g, adjA) : null;
        // what an official entry superseded: the row's strongest config that is NOT one an entry stands for (2026-12-01, Kyle: Avalon's
        // official 69.0 was listed again as "superseded" -- the config holding the official runs, so the same runs). None without another
        // such config, nor when none has enough results (the pick's own rule, BEST_CONFIG_MIN_*, without its fall-back to the most-tested
        // thin one: a 5-problem config read 51.2 under an official 43.5)
        const open = [...r.configs.values()].filter((x) => x.cells.length && !P.replaced.has(x.fitKey)), enough = Math.max(BEST_CONFIG_MIN_N, BEST_CONFIG_MIN_FRAC * Math.max(0, ...open.map((x) => x.cells.length)));
        const sup = bestConfigOf(open.filter((x) => x.cells.length >= enough), (x) => strengthRank(adjA.get(x.fitKey)), (x) => x.cells.length);
        const credit = cells.reduce((n, [, x]) => n + officialCredit(x) * x.attempts, 0);
        return {
            ...base(r), kind: 'official', setId: e.set, label: r.id.label || e.label, tentative: !e.complete, passesDone: entryPasses(e),
            config: { key: g ? g.x.key : e.row, label: e.label, ctx: g ? g.x.ctx : null, kv: g ? g.x.kv : null, output: g ? g.x.output : null, effort: g ? g.x.effort : null },
            effort: g ? g.x.effort : null,
            engine: s0 ? s0.engine : null, engineKey: s0 ? s0.engineKey : null, engineReported: s0 ? s0.engineReported : null,
            ...scoreOf(a), fitKey: og.key, rec: recOf.get(og.key) || null,
            // while passes are missing: the share of the attempts made so far (a pass not run yet counts nothing only in the final score)
            problems: cells.length, attempts: e.counted, setProblems: sets[e.set].problems.length, setScore: e.complete ? e.score : (e.counted ? credit / e.counted : null),
            bonus: og.bonusCells.length ? { of: og.bonusCells.length, solved: og.bonusCells.reduce((n, [, x]) => n + officialCredit(x), 0) } : null,
            rawRate: rates.length ? rates.reduce((x, y) => x + y, 0) / rates.length : null,
            composites: compositesOf(cells),
            mix: s0 ? s0.mix : { models: [], configs: 0, engines: [], contexts: [], caps: [], runners: [], from: null, to: null },
            deploy: s0 ? s0.deploy : [], modelKeys: s0 ? s0.modelKeys : [], modelKey: s0 ? s0.modelKey : null,
            speed: e.speed ? { ...e.speed, ...('cards' in e.speed ? { cards: speedCards(e.speed) } : {}) } : null,
            speedNote: e.speed ? `only its fresh ${e.set} runs' own requests` : `no fresh ${e.set} runs with logged requests yet: no speed`,
            superseded: sup ? prelimRow(r, sup, adjA) : null,
        };
    }
    out.sort((a, b) => ((b.strength ?? -1) - (a.strength ?? -1)) || a.label.localeCompare(b.label));
    const drafts = Object.entries((board && board.sets) || {}).filter(([, s]) => s.status === 'draft').map(([id, s]) => ({ id, problems: s.problems.length, note: s.note || null }));
    curatedApplyBootRanges(out, catalog && catalog.strengthBootstrap && catalog.strengthBootstrap.leaderboard);
    const curId = set ? set.id : null;
    const setList = Object.values(sets).sort((a, b) => (Number(b.id === curId) - Number(a.id === curId)) || a.id.localeCompare(b.id))
        .map((s) => ({ id: s.id, problems: s.problems.length, attempts: s.attempts, cap_s: s.cap_s, harness_change: s.harness_change || null,
            harness_change_at: s.harness_change_at || null, current: s.id === curId }));
    return { rows: out, total, set, sets: setList, drafts, method: CURATED_METHOD };
}

export const CURATED_METHOD = 'One row per model (a local model + quant, or a cloud model; thinking off and refusal projection on are rows of their own), showing ONE config: the strongest official entry with a full pass over its set (tentative until all its passes are in), else the strongest config with enough results (at least 10 problems and a quarter of the most-tested config\'s). A config includes its prompt setup (system prompt, task driver); the offline docs are part of no config. Bonus tests count, each as a problem of its own in the strength. A config is one engine version, context, KV type, output settings and (cloud) effort; within it, cards, prompt levels, caps and dates pool, and each problem counts once at its pass rate over its attempts (a composite task -- several bugs in one task -- at its share of bugs fixed: 8 of 9 bugs is 0.89; in the strength fit each of its bugs is an item of its own, weighted down because the bugs of one run go together: nine bugs weigh about as much as three and a half problems). The other configs are on the Solve map and the model\'s page. Strength is the Results page\'s difficulty-adjusted fit, over every config as a group of its own. Each end of a row\'s 95% range is the wider of two: the fit\'s own range, and how far the row moves when the table is refitted on redrawn problems (that spread includes the shift every row shares when the problems are harder or easier; a row with too few problems for the refits shows the fit\'s range). Ahead of next (and the top row\'s #1) is how often the row comes out above the next one (or on top) when the table is refitted on redrawn problems: whole problem groups are resampled, every row is refitted together, and a row\'s own range is added where it has too few problems for the refits to show its uncertainty. It cannot see repeats that were chosen after seeing a result, which can lift a row.';

// ---------------------------------------------------------------- the Leaderboard's layout (2026-11-24)
// Kyle: "The leaderboard layout: rows are too tall on mobile and not readable". Two causes, both fixed in
// ui/models/index.js drawCurated: (1) the config line under the name (max 34rem) and the speed cell's config line (no
// cap) never wrap, so those two columns took ~1,100 px and squeezed the last column ("mixes") to ~55 px, where its text
// broke a word per line: every row 190-290 px tall, at 1280 px as well as on a phone. (2) Below 640 px eight columns
// cannot fit at all: only "#" and the model showed, strength and the rest were off to the right.
// At phone width each row is now one compact block (curatedNarrowItemHtml): rank and model with, on the right, the
// strength and its 95% range; the badge and the config line beneath; problems / tested / speed in one small line; the
// rest behind a tap. CURATED_LAYOUT_CSS swaps table and blocks at CURATED_NARROW_PX (vendor/tailwind.css is a static build: no
// sm:hidden), and folds the method paragraph behind "how this table works" on a phone.
export const CURATED_NARROW_PX = 640;
export const CURATED_LAYOUT_CSS = `#cu-board .cu-narrow { display: none; }
@media (max-width: ${CURATED_NARROW_PX - 0.02}px) { #cu-board .cu-wide { display: none; } #cu-board .cu-narrow { display: block; } }
#cu-board .cu-how > summary { cursor: pointer; color: #a1a1a1; text-decoration: underline dotted; list-style-position: inside; }
#cu-board .cu-find { width: min(18rem, 100%); padding: .35rem .6rem; border-radius: 6px; font-size: 12px; background: var(--surface-1, #131313); color: inherit; border: 1px solid var(--border, #262626); }
#cu-board .cu-bar { width: 8rem; height: 12px; flex: none; overflow: visible; }
#cu-board .cu-key { width: 24px; height: 10px; flex: none; }
#cu-board .cu-bar-axis { fill: rgb(var(--c-gray-800, 38 38 38)); }
#cu-board .cu-bar-off { fill: rgb(var(--c-indigo-400, 129 140 248)); }
#cu-board .cu-bar-pre { fill: rgb(var(--c-indigo-400, 129 140 248) / .12); stroke: rgb(var(--c-indigo-400, 129 140 248)); stroke-width: 1.2px; stroke-dasharray: 3 2; }
#cu-board .cu-bar-mid { fill: rgb(var(--c-gray-100, 237 237 237)); }
#cu-board tr.cu-sel { background: rgb(var(--c-indigo-400, 129 140 248) / .08); box-shadow: inset 3px 0 0 rgb(var(--c-indigo-400, 129 140 248)); }
#cu-board .cu-drawer { position: fixed; z-index: 40; top: 4.5rem; right: 1rem; bottom: 1rem; width: min(30rem, calc(100vw - 2rem)); overflow-y: auto; padding: 1rem 1.1rem; box-shadow: 0 12px 40px rgba(0, 0, 0, .45); }
@media (max-width: ${CURATED_NARROW_PX - 0.02}px) { #cu-board .cu-drawer { display: none; } #cu-board .cu-legend { display: none; } #cu-board .cu-find { font-size: 16px; } }`;

/** One Leaderboard row as a phone-width block. `h` = the page's own pieces: { rank, esc, n1, badge(r), configLine(r),
 *  facts(r) (one small line: problems, tested, speed), detail(r) (what a tap opens), conf(r) (beneath the range: how sure
 *  its place is) }. `i` = the row's index in the
 *  list (data-curated-nrow / data-curated-ndetail pair the block with its details). */
export function curatedNarrowItemHtml(r, i, h) {
    return `<div class="cu-item border-b border-gray-800/60 py-1.5 cursor-pointer ${r.historyOf ? 'opacity-60' : ''}" data-curated-nrow="${i}">
      <div class="flex items-start gap-2">
        <span class="text-gray-500 font-mono text-[11px] w-5 shrink-0 text-right" style="padding-top:2px">${h.rank}</span>
        <div class="min-w-0 flex-1">
          <div class="leading-snug text-gray-100 font-medium text-[13px] break-words">${h.esc(r.label)}</div>
          <div class="flex items-center min-w-0" style="margin-left:-4px">${h.badge(r)}<div class="min-w-0 flex-1" style="margin-left:4px">${h.configLine(r)}</div></div>
          <div class="text-[10px] text-gray-500 mt-0.5">${h.facts(r)}</div>
        </div>
        <div class="shrink-0 text-right" data-cu-strength title="difficulty-adjusted strength /100, its 95% range beneath${r.lo != null ? ' (' + h.esc(curatedRangeNote(r)) + ')' : ''}">
          <b class="font-mono text-gray-100 text-[15px]">${h.n1(r.strength)}</b>
          <div class="text-[10px] text-gray-500 font-mono whitespace-nowrap">${r.lo != null ? `${h.n1(r.lo)}–${h.n1(r.hi)}` : ''}</div>
          ${h.conf ? h.conf(r) : ''}
        </div>
      </div>
      <div class="hidden" style="padding-left:1.75rem" data-curated-ndetail="${i}">${h.detail(r)}</div>
    </div>`;
}

// ---------------------------------------------------------------- how sure a row's place is (2026-11-24)
// Kyle: "The leaderboard needs a confidence percent" -- his standing question, "what are the odds this gap is luck?".
// Per row: AHEAD OF NEXT = the probability that its strength is truly above the next row's; for the top row also
// CHANCE OF #1 = the probability that it is truly the strongest of the board.
//
// FROM A CLUSTER BOOTSTRAP OF THIS BOARD'S OWN FIT (Kyle 11-24: "Make sure that leaderboard bootstrap idea holds up under
// scrutiny and reflection. If it makes sense, do it."; the scrutiny is dashboard-stage-lbboot-1124/INSTALL.md):
//   refits       curatedBootstrap: whole task groups (a task with its prompt levels, its stale-tests twin, its sample
//                group; leaderboard.js taskGroupOf) are drawn Poisson(1) times, exactly as the Results page's bootstrap
//                draws them (bootGroups), and BOTH of this board's fits are refitted on each draw. The draws are kept
//                JOINT: draw b of every row comes from the same resampled corpus, so what moves every row together (a
//                harder or easier draw of problems) cancels between two rows instead of being counted against the gap.
//   where        on the server, in lib/strengthboot.js's child process (nice 19, its 30-minute timer), cached beside the
//                Results bootstrap and carried by the catalog as strengthBootstrap.leaderboard. Never in a page.
//   thin rows    a bootstrap cannot see a prior. A row with few problems is held near the middle by the fit's prior, so
//                its refits move less than its posterior range says it could be off (measured 11-24: with the refits
//                alone, a claimed 97% between rows of 5-19 problems replicated like an 82%). So each row's posterior
//                SHORTFALL is added back as independent noise: sqrt(max(0, posterior sd^2 - own bootstrap sd^2)), the own
//                sd taken after removing the shift every row shares in that refit (the median move of the well-tested
//                rows). A well-tested row gets nothing added; a thin one ends up at about its posterior.
//   no draws     a row the bootstrap never saw (new since then, or in under CURATED_BOOT.MIN_PRESENCE of the refits:
//                fewer than about four task groups) is drawn from its own range, independently. Two such rows: the
//                closed form, aheadProbability.
//   stale        a row with results newer than the bootstrap keeps the bootstrap's moves around its CURRENT strength; the
//                tooltip and the note under the table say so.
//   no widening  the first version (11-24 morning) widened every range x1.7. The half-split test showed that was the
//                miscalibration: a claimed 80% replicated like a 92%. The x1.7 of the 10-25 review was mostly the shift
//                all rows share, which a row-against-row comparison never needed.
//   cannot see   repeats chosen after seeing a result (they lift a row; no resampling of the stored results knows), and
//                anything that moved between runs of different dates. The method text says the first.
export const CURATED_BOOT = Object.freeze({ VERSION: 1, B: 200, SEED: 20261124, MIN_PRESENCE: 0.95, REF_MIN_N: 30, REF_MIN_ROWS: 5 });
export const CURATED_CONF_COPIES = 50, CURATED_CONF_DRAWS = 20000, CURATED_CONF_SEED = 20261124;
const Z95 = 1.959964;

/** The fit groups the board SHOWS: their keys in the one fit (curatedPick). */
function shownFits(P) {
    curatedPick(P);
    return [...P.rows.values()].filter((r) => r.pick).map((r) => ({ key: r.pick.key }));
}
/** What the bootstrap is a function of, as one string (lib/strengthboot.js hashes it with the code, B and the seed). */
export function curatedBootInputs(catalog, P = curatedPrepare(catalog)) {
    const groupOf = taskGroupOf(catalog && catalog.taskMeta);
    const parts = [];
    for (const g of [...P.groups, ...P.officialGroups]) {
        const cells = Object.entries(g.tasks).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map(([pid, t]) => `${pid}:${groupOf(pid)}:${t.credit}${t.bugItems ? ':' + t.bugItems.join(',') : ''}`);
        parts.push(g.key + '|' + cells.join('|'));
    }
    return [parts.join('\n'), [...P.replaced].sort().join('|'), shownFits(P).map((s) => s.key).join('|')].join('\n#\n');
}
/**
 * The refits: -> { B, seed, groups (task groups), problems, rows: Map fit key -> Float64Array(B) of the shown rows'
 * strengths (NaN in a refit that drew none of the row's problems) }. One fit (curatedFitGroups) per refit.
 */
export function curatedBootstrap(catalog, { B = CURATED_BOOT.B, seed = CURATED_BOOT.SEED, onStep = null, P = curatedPrepare(catalog) } = {}) {
    const groupOf = taskGroupOf(catalog && catalog.taskMeta);
    const shown = shownFits(P);
    const fitted = curatedFitGroups(P);
    const tg = new Set(), probs = new Set();
    for (const g of fitted) for (const pid of Object.keys(g.tasks)) { probs.add(pid); tg.add(groupOf(pid)); }
    const rows = new Map(shown.map((s) => [s.key, new Float64Array(B).fill(NaN)]));
    for (let b = 0; b < B; b++) {
        const A = fitted.length ? difficultyAdjusted(bootGroups(fitted, b, { seed, groupOf }), { ranges: false }) : new Map();
        for (const s of shown) { const e = A.get(s.key); if (e && e.n > 0) rows.get(s.key)[b] = e.strength; }
        if (onStep) onStep(b);
    }
    return { B, seed, groups: tg.size, problems: probs.size, rows };
}
/**
 * One whole bootstrap of a catalog's Leaderboard, in its cache / catalog form: per shown row its record then (rec), its
 * strength then (s0), how many refits it is in (present) and every refit's strength in tenths of a point (d, null =
 * absent). A row in under MIN_PRESENCE of the refits is listed in `thin` instead (it is drawn from its own range).
 */
export function curatedBootRun(catalog, { B = CURATED_BOOT.B, seed = CURATED_BOOT.SEED, at = new Date().toISOString(), onStep = null } = {}) {
    const board = curatedBoard(catalog);
    const boot = curatedBootstrap(catalog, { B, seed, onStep });
    const rows = [], thin = [];
    for (const r of board.rows) {
        const arr = r.fitKey != null ? boot.rows.get(r.fitKey) : null;
        if (!arr || !Number.isFinite(r.strength)) continue;
        let present = 0; for (const v of arr) if (Number.isFinite(v)) present += 1;
        if (present < CURATED_BOOT.MIN_PRESENCE * B) { thin.push({ key: r.fitKey, present }); continue; }
        rows.push({ key: r.fitKey, rec: r.rec, s0: Math.round(r.strength * 1000) / 1000, present, d: Array.from(arr, (v) => (Number.isFinite(v) ? Math.round(v * 10) : null)) });
    }
    return { v: CURATED_BOOT.VERSION, method: 'cluster bootstrap of the Leaderboard\'s own fit: task groups drawn Poisson(1) times, the fit refitted, joint draws', at,
        B, seed, minPresence: CURATED_BOOT.MIN_PRESENCE, groups: boot.groups, problems: boot.problems, rows, thin };
}
export const curatedBootUsable = (p) => !!(p && p.v === CURATED_BOOT.VERSION && Array.isArray(p.rows) && p.B > 0);

const median = (xs) => { if (!xs.length) return 0; const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const bootDecoded = new WeakMap();   // payload -> { byKey: Map key -> { dev, own, rec }, B }
/** A payload's rows as moves around their strength then (dev; an absent refit moves with the shared shift) + each row's own sd. */
function decodeBoot(p) {
    let out = bootDecoded.get(p);
    if (out) return out;
    const B = p.B, ok = p.rows.filter((x) => x && Array.isArray(x.d) && x.d.length === B && Number.isFinite(x.s0));
    const well = ok.filter((x) => Array.isArray(x.rec) && x.rec[0] >= CURATED_BOOT.REF_MIN_N);
    const ref = well.length >= CURATED_BOOT.REF_MIN_ROWS ? well : ok;
    const shift = new Float64Array(B);   // what every row shares in refit b: the median move of the well-tested rows
    for (let b = 0; b < B; b++) shift[b] = median(ref.filter((x) => x.d[b] != null).map((x) => x.d[b] / 10 - x.s0));
    const byKey = new Map();
    for (const x of ok) {
        const dev = new Float64Array(B);
        let n = 0, s = 0, ss = 0;
        for (let b = 0; b < B; b++) {
            if (x.d[b] == null) { dev[b] = shift[b]; continue; }
            dev[b] = x.d[b] / 10 - x.s0;
            const o = dev[b] - shift[b]; n += 1; s += o; ss += o * o;
        }
        const own = n > 1 ? Math.sqrt(Math.max(0, (ss - s * s / n) / (n - 1))) : 0;
        byKey.set(x.key, { dev, own, rec: x.rec || null });
    }
    out = { byKey, B };
    bootDecoded.set(p, out);
    return out;
}
// THE SHOWN RANGE (2026-11-24, Kyle: "show the wider bootstrap range if it is more accurate"). The fit's posterior range is
// too narrow as an ABSOLUTE statement: the 10-25 calibration found nominal 95% ranges covering 55-75%, most of the miss
// being a shift every row shares (redraw the problems and every strength moves together). The refits show that shift.
// So, exactly as the Results page does (leaderboard.js applyBootstrap), each END of a row's range is the wider of
//   the posterior   difficultyAdjusted's own range, and
//   the refits      the strength of the full-data fit with the refits' spread around their median:
//                   [S - (q50 - q2.5), S + (q97.5 - q50)], clipped to 0..100 (never the bootstrap mean; always holds S)
// A row with results newer than the refits keeps their spread around its CURRENT strength; a row without refits (thin,
// new, superseded) keeps the posterior. "Ahead of next" / "#1" do NOT use this range: between two rows the shared shift
// cancels, so they read the posterior (postLo / postHi) plus the joint refits (curatedConfidence).
const quantile = (s, q) => { if (!s.length) return NaN; const h = (s.length - 1) * q, lo = Math.floor(h), hi = Math.ceil(h); return s[lo] + (h - lo) * (s[hi] - s[lo]); };
/** Sets on each row: postLo / postHi (the fit's posterior), lo / hi (shown: per end the wider), rangeFrom { lo, hi }. */
export function curatedApplyBootRanges(rows, boot) {
    const byKey = curatedBootUsable(boot) ? new Map(boot.rows.map((x) => [x.key, x])) : new Map();
    for (const r of rows || []) {
        r.postLo = r.lo; r.postHi = r.hi;
        r.rangeFrom = { lo: 'fit', hi: 'fit' };
        const x = r.fitKey != null ? byKey.get(r.fitKey) : null;
        if (!x || !Array.isArray(x.d) || !Number.isFinite(r.strength) || !Number.isFinite(r.lo) || !Number.isFinite(r.hi)) continue;
        const s = x.d.filter((v) => v != null).map((v) => v / 10).sort((a, b) => a - b);
        if (s.length < 2) continue;
        const q50 = quantile(s, 0.5), bLo = Math.max(0, r.strength - Math.max(0, q50 - quantile(s, 0.025))), bHi = Math.min(100, r.strength + Math.max(0, quantile(s, 0.975) - q50));
        if (bLo < r.lo) { r.lo = bLo; r.rangeFrom.lo = 'refits'; }
        if (bHi > r.hi) { r.hi = bHi; r.rangeFrom.hi = 'refits'; }
    }
    return rows;
}
/** Where a row's shown range comes from, in words (its tooltip). */
export function curatedRangeNote(r) {
    const f = (r && r.rangeFrom) || { lo: 'fit', hi: 'fit' };
    const w = (x) => (x === 'refits' ? 'how far the row moves when the table is refitted on redrawn problems' : 'the fit\'s own range');
    return f.lo === f.hi ? `95% range: both ends from ${w(f.lo)}` : `95% range: the low end from ${w(f.lo)}, the high end from ${w(f.hi)}`;
}
const sameRec = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && Math.abs(a[1] - b[1]) < 1e-6;

/** The standard normal CDF (erf by Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
    return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
/** A row's sds below / above its strength, from the fit's POSTERIOR 95% range (postLo / postHi; a row that never went
 *  through curatedApplyBootRanges has only lo / hi, which are the posterior) -- never from the shown, widened range: that
 *  carries the shift all rows share, which cancels between two rows. null without a range. */
function sdsOf(r) {
    if (!r) return null;
    const lo = r.postLo !== undefined ? r.postLo : r.lo, hi = r.postHi !== undefined ? r.postHi : r.hi;
    if (!Number.isFinite(r.strength) || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    return { s: r.strength, lo: Math.max(0, r.strength - lo) / Z95, hi: Math.max(0, hi - r.strength) / Z95 };
}
/** P(row a's strength is truly above row b's) from their two RANGES alone, as independent split normals (w: a factor on
 *  both widths; 1 since 2026-11-24). What two rows without bootstrap draws get. */
export function aheadProbability(a, b, w = 1) {
    const A = sdsOf(a), Bs = sdsOf(b);
    if (!A || !Bs) return null;
    const gap = A.s - Bs.s;
    const sd = Math.hypot(w * (gap >= 0 ? A.lo : A.hi), w * (gap >= 0 ? Bs.hi : Bs.lo));
    if (!(sd > 0)) return gap > 0 ? 1 : gap < 0 ? 0 : 0.5;
    return normalCdf(gap / sd);
}
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * The board's confidence, aligned with `rows` (the list as shown; a superseded row -- historyOf -- is skipped: it is
 * neither "next" nor in the race for #1). `boot`: the catalog's strengthBootstrap.leaderboard (curatedBootRun), or null.
 * -> [{ ahead: P | null, next: the next row | null, first: P(#1) | null, basis: 'bootstrap' | 'mixed' | 'range' | null
 *       (what `ahead` rests on: both rows' refits, one row's, neither's), stale: a row of the pair has results newer than
 *       the bootstrap }]
 * `ahead` is null for the last row and for a row or next row without a range; `first` for a row without one.
 * Seeded: the same numbers on every render of the same board and payload.
 */
export function curatedConfidence(rows, { boot = null, copies = CURATED_CONF_COPIES, draws = CURATED_CONF_DRAWS, seed = CURATED_CONF_SEED } = {}) {
    const live = rows.map((r, i) => ({ r, i })).filter((x) => !x.r.historyOf);
    const out = rows.map(() => ({ ahead: null, next: null, first: null, basis: null, stale: false }));
    const dec = curatedBootUsable(boot) ? decodeBoot(boot) : null;
    const racers = [];   // the live rows with a range, in board order
    for (const { r, i } of live) {
        const sd = sdsOf(r);
        const d = sd && dec && r.fitKey != null ? dec.byKey.get(r.fitKey) || null : null;
        // what the refits do not show of this row's uncertainty, per side (0 for a well-tested row)
        const top = d ? { lo: Math.sqrt(Math.max(0, sd.lo * sd.lo - d.own * d.own)), hi: Math.sqrt(Math.max(0, sd.hi * sd.hi - d.own * d.own)) } : null;
        racers.push({ i, r, sd, d, top, stale: !!(d && r.rec && !sameRec(d.rec, r.rec)), wins: 0, ahead: 0 });
    }
    const R = racers.filter((x) => x.sd);
    const anyBoot = R.some((x) => x.d);
    const N = anyBoot ? dec.B * Math.max(1, copies) : draws;
    if (R.length) {
        const rnd = mulberry32(seed), vals = new Float64Array(R.length);
        let spare = null;
        const gauss = () => {   // Box-Muller, both values used
            if (spare != null) { const v = spare; spare = null; return v; }
            const u = Math.max(rnd(), 1e-12), v = rnd(), m = Math.sqrt(-2 * Math.log(u));
            spare = m * Math.sin(2 * Math.PI * v); return m * Math.cos(2 * Math.PI * v);
        };
        for (let t = 0; t < N; t++) {
            const b = anyBoot ? t % dec.B : 0;
            let best = -Infinity, at = -1;
            for (let k = 0; k < R.length; k++) {
                const x = R[k], z = gauss();
                const v = x.d ? x.sd.s + x.d.dev[b] + (z < 0 ? x.top.lo : x.top.hi) * z : x.sd.s + (z < 0 ? x.sd.lo : x.sd.hi) * z;
                vals[k] = v;
                if (v > best) { best = v; at = k; }
            }
            R[at].wins += 1;
            for (let k = 0; k < R.length - 1; k++) R[k].ahead += vals[k] > vals[k + 1] ? 1 : vals[k] === vals[k + 1] ? 0.5 : 0;
        }
        R.forEach((x) => { out[x.i].first = x.wins / N; });
    }
    for (let k = 0; k < racers.length - 1; k++) {
        const a = racers[k], nx = racers[k + 1];
        out[a.i].next = nx.r;
        if (!a.sd || !nx.sd) continue;
        // R keeps board order, so a's neighbour in R is nx exactly when both have a range
        if (!a.d && !nx.d) { out[a.i].ahead = aheadProbability(a.r, nx.r); out[a.i].basis = 'range'; }
        else { out[a.i].ahead = a.ahead / N; out[a.i].basis = a.d && nx.d ? 'bootstrap' : 'mixed'; }
        out[a.i].stale = a.stale || nx.stale;
    }
    return out;
}
const pct = (p) => `${Math.round(p * 100)}%`;
/** When a bootstrap was computed, as "2026-11-24 19:36 UTC" ('' when unknown). */
export const curatedBootWhen = (boot) => (boot && typeof boot.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(boot.at) ? `${boot.at.slice(0, 10)} ${boot.at.slice(11, 16)} UTC` : '');
/** The words for a row's confidence (tooltips and the phone view's details). */
export function confidenceText(c, nextLabel, { rows = null, boot = null } = {}) {
    const bits = [];
    if (c && c.ahead != null) {
        const how = c.basis === 'bootstrap' ? `it does in that share of ${boot && boot.B ? boot.B + ' ' : ''}refits of this table on redrawn problems`
            : c.basis === 'mixed' ? 'from the refits of this table on redrawn problems and, for the row too thin or too new for them, its own range'
                : 'from the two rows\' own ranges (too few problems for the refits, or newer than them)';
        bits.push(`About ${pct(c.ahead)} likely to score above the next one${nextLabel ? ` (${nextLabel})` : ''}: ${how}.`);
        if (c.stale) bits.push(`Results newer than the refits${curatedBootWhen(boot) ? ` (${curatedBootWhen(boot)})` : ''} are in the strength but not yet in the spread.`);
    }
    if (c && c.first != null && rows) bits.push(`About ${pct(c.first)} likely to be the strongest of all ${rows} rows.`);
    if (bits.length) bits.push('Repeats chosen after seeing a result are not accounted for.');
    return bits.join(' ');
}
/** One line for under the table: what the confidence column rests on right now, and how fresh it is. */
export function curatedBootStatus(boot, conf) {
    const shown = (conf || []).filter((c) => c && c.ahead != null);
    if (!curatedBootUsable(boot)) return 'Confidence: from each row\'s own range (the refits have not run yet).';
    const stale = shown.filter((c) => c.stale).length, own = shown.filter((c) => c.basis !== 'bootstrap').length;
    return `Confidence: ${boot.B} refits of this table on redrawn problems, computed ${curatedBootWhen(boot) || 'earlier'} (redone at most every 30 minutes)`
        + (stale ? `; ${stale} comparison${stale === 1 ? ' has' : 's have'} results newer than that` : '')
        + (own ? `; ${own} use${own === 1 ? 's' : ''} a row's own range (too few problems for the refits, or new)` : '') + '.';
}
