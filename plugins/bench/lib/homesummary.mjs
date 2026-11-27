// The home page's shortlist (2026-11-19). Kyle: "We should see the top 3 fastest and top 3 strongest local AI configs,
// and it should be clear that this is an AMD-focused test bench"; on the first preview: "leave the laptop tests out ...
// why are you showing the t/s for a row that mixes different configs? we can mix configs potentially for determining
// quality, I guess, but it makes no sense to mix them for speed ... we have to list the top candidates for speed and
// strength and list their differences."
// Built from the public catalog on the server (the public site's server.js /api/home; the static build's data/home.json).
//
// CANDIDATES are SERVING CONFIGS on the AMD desktop, never models: the Results page's time groups (fitFor's tAll: every
// facet kept apart) with their harness variants merged -- one candidate = weights + context + sampler/template + KV +
// MTP/draft + GPU placement (cards, split, Strata config file) + other flags + the engine (llama.cpp build dir, Strata,
// the Strata-rdna3 fork, the Strata EXL3 fork, hipfire, Avalon). Left out: anything that ran on an NVIDIA card (a CUDA
// device, a CUDA or RPC build: the laptop and the old desktop 3060), and the rows that are harness experiments rather
// than serving configs (row variants ~rv:, helper setups ~helper:, the OpenCode 2 harness ~opencode2).
// SPEED is the candidate's OWN: generation (decode) t/s over its own agent-run requests at 30k tokens of context or
// more, token-weighted (the model page's "TG >=30K" column), never pooled across cards, engines or flags. A candidate
// that ran on several versions of its engine is measured on ONE: the newest with at least FAST_MIN_REQ such requests
// (named on the row). Without that many requests anywhere: no speed (said so), never another row's number.
// STRENGTH is the strength row the candidate's runs belong to (the Results board's fit and ranges). A strength row may
// pool more than the candidate -- other card counts, engine versions, config files, NVIDIA runs -- and the row says so.
// STRONGEST: strength rows with at least MIN_TASKS scored tasks, each shown as its AMD serving config with the most
// tasks (at least MIN_SERVE_TASKS), ranked by the low end of the range. FASTEST: serving configs with at least
// MIN_SERVE_TASKS tasks of their own and a speed, fastest first, each with its strength and n whatever they are.
// DIFFERENCES: every row names its engine, cards, quant, context and notable flags, a computed comparison with the top
// row, and -- where a paired test of exactly that config exists -- a curated note (the public site's home-notes.json).
import * as LB from '../ui/shared/leaderboard.js';
import { ctxLabel } from '../ui/benchmarks/util.js';
import { curatedKeyOf } from '../ui/shared/curated.js';

// ONE ENTRY PER MODEL (Kyle 2026-11-23: "the home page leaderboards shouldn't have two different entries with different
// context amounts. Again, that's for the solve map and a blog post and the model detail page."): a list keeps a model's
// highest-ranked config only -- no second entry for the same model + quant at another context, engine, effort or card count.
// The model is the Leaderboard's (ui/shared/curated.js curatedKeyOf); a variant that is a different model in practice
// (thinking off, a helper, refusal projection ...) keeps its own catalog key.
export function shortlistModelOf(m) { const id = curatedKeyOf(m); return id.left ? `variant|${m.key}` : id.key; }
function onePerModel(list, n) {
    const seen = new Set(), out = [];
    for (const x of list) { const k = shortlistModelOf(x.m); if (seen.has(k)) continue; seen.add(k); out.push(x); if (out.length >= n) break; }
    return out;
}

export const SHORTLIST_N = 3;
export const MIN_TASKS = 100;          // strongest: scored tasks behind the strength row
export const MIN_SERVE_TASKS = 50;     // a candidate: tasks run on that serving config itself
export const FAST_MIN_REQ = LB.SPEED_MIN_REQ;   // requests at >= 30k context behind a speed
const BAND = LB.SPEED_BANDS.findIndex((b) => b.label === '≥30k');
const NOT_SERVING = /~(?:rv:|helper:|opencode2(?:~|$))/;
const r1 = (x) => Math.round(x * 10) / 10;
const list = (v) => (Array.isArray(v) ? v : []);

/** Did config `c` run on the AMD desktop only (no NVIDIA card, no CUDA/RPC build, Strata on HIP)? */
export function amdOnly(c) {
    const f = (c && c.facets) || {}, b = f.build || {};
    const text = [...list(f.placement), ...list(f.speculative), String(b.dir || ''), String(b.build_info || '')].join(' ');
    if (/CUDA\d|cuda|rpc/i.test(text)) return false;
    const facts = c && c.strata && c.strata.facts;
    if (facts && facts.backend && facts.backend !== 'hip') return false;
    return true;
}

const numParts = (s) => (String(s || '').match(/\d+/g) || []).map(Number);
/** Compare two engine version strings by their numbers (0.1.59.1 > 0.1.47; b11815 > b10499). */
export function versionCmp(a, b) {
    const x = numParts(a), y = numParts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
    return 0;
}

/** The engine of config `c`: { family (the candidate's engine), version (this build), label (words) }. */
export function engineOf(c) {
    const f = (c && c.facets) || {}, b = f.build || {};
    const bi = String(b.build_info || ''), dir = String(b.dir || '');
    if (/^hipfire/i.test(bi) || list(f.other).includes('--bin hipfire')) {
        const v = bi.replace(/\s*\(.*$/, '').replace(/^hipfire\s*/i, '') || null;
        return { family: 'hipfire', version: v, label: `hipfire${v ? ` ${v}` : ''}` };
    }
    if (c && c.strata) {
        const file = String(c.strata.config || list(f.placement).join(' '));
        const family = /rdna3/i.test(file) ? 'Strata-rdna3 fork' : /exl3/i.test(file) ? 'Strata EXL3 fork' : 'Strata';
        const v = String(c.strata.engine || bi).replace(/^Strata\s*/i, '') || null;
        return { family, version: v, label: `${family}${v ? ` (engine ${v})` : ''}` };
    }
    const d = dir.replace(/\/build[^/]*$/, '') || 'llama.cpp';
    const family = /avalon/i.test(d) ? `Avalon ${d}` : d;
    const v = bi.split('-')[0] || null;
    return { family, version: bi || null, label: `${/avalon/i.test(d) ? 'Avalon' : 'llama.cpp'}${v ? ` ${v}` : ''}${/moecache/.test(d) ? ' (moecache build)' : ''}` };
}

/** Cards and split of config `c`: { n, text }. */
export function cardsOf(c) {
    const f = (c && c.facets) || {};
    const facts = c && c.strata && c.strata.facts;
    if (facts) {
        const n = Array.isArray(facts.gpus) && facts.gpus.length ? facts.gpus.length : 1;
        const tp = /rdna3tp/i.test(String(c.strata.config || ''));
        return { n, text: n > 1 ? `${n}× RX 7900 XTX${tp ? ', tensor parallel' : ''}` : 'RX 7900 XTX' };
    }
    const pl = list(f.placement).join(' ');
    const dev = /(?:^|\s)-dev\s+(\S+)/.exec(pl);
    const n = dev ? dev[1].split(',').filter(Boolean).length : 1;
    const sm = /(?:-sm|--split-mode)\s+(\w+)/.exec(pl);
    return { n, text: n > 1 ? `${n}× RX 7900 XTX, ${sm ? sm[1] : 'layer'} split` : 'RX 7900 XTX' };
}

/** The notable settings of config `c` beside engine and cards: context, KV, MTP, the Strata config file. */
export function settingsOf(c) {
    const f = (c && c.facets) || {};
    const facts = (c && c.strata && c.strata.facts) || null;
    const out = [];
    if (c && c.n_ctx) out.push(`${ctxLabel(c.n_ctx)} ctx`);
    const kv = facts ? facts.kv : (/--cache-type-k\s+(\S+)/.exec(list(f.kv).join(' ')) || [])[1];
    if (kv) out.push(`KV ${kv}`);
    const spec = list(f.speculative).join(' ');
    if (/draft-mtp|--spec mtp/.test(spec + ' ' + list(f.other).join(' '))) out.push('MTP');   // a Strata config's own drafting is in its file name
    if (/ngram/.test(spec)) out.push('n-gram');
    if (c && c.strata && c.strata.config) out.push(String(c.strata.config).replace(/\.json$/, ''));
    return out;
}

const serveKey = (g) => {
    const f = g.c.facets || {};
    return JSON.stringify([f.weights, f.context, f.output, f.kv, f.speculative, f.placement, f.other, engineOf(g.c).family]);
};

/** The serving candidates of a fit: [{ key, m, c, groups (time groups), tasks (own task ids), speed, qg }]. */
export function servingCandidates(fit) {
    const byKey = new Map();
    for (const g of fit.tAll || []) {
        if (!g.m || g.m.provider === 'cloud' || NOT_SERVING.test(String(g.m.key || ''))) continue;
        if (!g.members.every((e) => amdOnly(e.c))) continue;
        const k = serveKey(g);
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(g);
    }
    const out = [];
    for (const [key, gs] of byKey) {
        // speed: one exact engine build -- the newest with enough requests at >= 30k (its harness variants merged)
        const byBuild = new Map();
        for (const g of gs) { const v = engineOf(g.c).version || ''; if (!byBuild.has(v)) byBuild.set(v, []); byBuild.get(v).push(g); }
        const builds = [...byBuild.entries()].map(([v, list_]) => {
            const sp = LB.speedOf(LB.mergeTasks(list_.map((x) => x.tasks)));
            const b = sp && sp.bands[BAND];
            return { v, groups: list_, tg: b && b.tg, pp: b && b.pp, req: (b && b.req) || 0, tasks: sp ? sp.tasks : 0 };
        });
        const ok = builds.filter((b) => b.tg != null && b.req >= FAST_MIN_REQ).sort((a, b) => versionCmp(b.v, a.v));
        const sb = ok[0] || null;
        // strength: the strength row holding most of this candidate's tasks
        const per = new Map();
        for (const g of gs) if (g.qg) per.set(g.qg, (per.get(g.qg) || 0) + Object.keys(g.tasks || {}).length);
        const qg = [...per.entries()].sort((a, b) => b[1] - a[1])[0];
        const rep = (sb ? sb.groups : gs).reduce((a, g) => (Object.keys(g.tasks).length > Object.keys(a.tasks).length ? g : a));
        out.push({ key, m: rep.m, c: rep.c, groups: gs, tasks: new Set(gs.flatMap((g) => Object.keys(g.tasks || {}))),
            speed: sb ? { tg: sb.tg, pp: sb.pp, req: Math.round(sb.req), version: sb.v || null, versions: byBuild.size } : null,
            qg: qg ? qg[0] : null });
    }
    return out;
}

/** What a strength row pools beyond candidate `cand`: ['1-card runs', 'other engine versions', ...]. */
export function poolsOf(qg, cand) {
    if (!qg) return [];
    const mine = cardsOf(cand.c).n, eng = engineOf(cand.c);
    const out = new Set();
    for (const e of qg.members || []) {
        if (!amdOnly(e.c)) { out.add('NVIDIA-GPU runs'); continue; }
        const n = cardsOf(e.c).n;
        if (n !== mine) out.add(`${n}-card runs`);
        const x = engineOf(e.c);
        if (x.family !== eng.family) out.add('other engines');
        else if ((x.version || '') !== (eng.version || '') ) out.add('other engine versions');
        const cf = (e.c.strata && e.c.strata.config) || null;
        if (n === mine && x.family === eng.family && cf !== ((cand.c.strata && cand.c.strata.config) || null)) out.add('other config files');
        if (JSON.stringify((e.c.facets || {}).speculative ?? null) !== JSON.stringify((cand.c.facets || {}).speculative ?? null)) out.add('other MTP settings');
    }
    return [...out];
}

/** The curated notes (the public site's home-notes.json): the one whose weights and config match `cand` exactly, else null. */
export function noteFor(notes, cand) {
    const cf = (cand.c.strata && cand.c.strata.config) || null;
    const n = (notes || []).find((x) => x && x.weights === cand.m.key && (x.config || null) === cf);
    return n ? { text: String(n.text), ...(n.link && /^\/[a-z0-9/-]*$/.test(n.link) ? { link: n.link } : {}) } : null;
}

const strengthOf = (a, pools) => ({ strength: Math.round(a.strength), lo: Math.round(a.lo * 100), hi: Math.round(a.hi * 100), tasks: a.n, ...(pools.length ? { pools } : {}) });

function rowOf(cand, fit, notes) {
    const a = cand.qg ? fit.adj.get(cand.qg.key) : null;
    const eng = engineOf(cand.c), cards = cardsOf(cand.c);
    return {
        key: cand.m.key, label: LB.weightsLabel(cand.m), engine: eng.label, cards: cards.text, settings: settingsOf(cand.c),
        ownTasks: cand.tasks.size,
        speed: cand.speed ? { tg: r1(cand.speed.tg), pp: cand.speed.pp == null ? null : Math.round(cand.speed.pp), requests: cand.speed.req,
            version: cand.speed.version, ...(cand.speed.versions > 1 ? { otherVersions: cand.speed.versions - 1 } : {}) } : null,
        strength: a ? strengthOf(a, poolsOf(cand.qg, cand)) : null,
        note: noteFor(notes, cand),
    };
}

/** A row against the list's top row, in words from the two rows' own numbers. */
export function versusTop(row, top) {
    if (!top || row === top) return null;
    const parts = [];
    if (row.speed && top.speed) {
        const d = (row.speed.tg - top.speed.tg) / top.speed.tg;
        parts.push(Math.abs(d) < 0.03 ? 'about the same decode speed' : `${Math.round(Math.abs(d) * 100)}% ${d > 0 ? 'faster' : 'slower'} decode`);
    }
    if (row.strength && top.strength) {
        const d = row.strength.strength - top.strength.strength;
        const overlap = row.strength.lo <= top.strength.hi && top.strength.lo <= row.strength.hi;
        parts.push(`strength ${d === 0 ? 'the same' : `${d > 0 ? '+' : '−'}${Math.abs(d)}`}${overlap ? ' (ranges overlap)' : ''}`);
    }
    return parts.length ? `vs #1: ${parts.join(', ')}` : null;
}

/** raw: the public catalog; notes: the public site's home-notes.json's list. -> { strongest, fastest, method, ... } */
export function homeShortlist(raw, { n = SHORTLIST_N, minTasks = MIN_TASKS, minServeTasks = MIN_SERVE_TASKS, notes = [] } = {}) {
    const view = LB.overviewView({ publicSite: true, store: null });
    const cat = LB.overviewCatalog(raw, view);
    const models = (cat && cat.models) || [];
    const fit = LB.fitFor(models, view.keepQ, view.keepT);
    const cands = servingCandidates(fit).filter((x) => x.tasks.size >= minServeTasks);

    // strongest: strength rows with enough tasks, each as its AMD serving config with the most tasks in it
    const byRow = new Map();
    for (const x of cands) {
        if (!x.qg) continue;
        const a = fit.adj.get(x.qg.key);
        if (!a || (a.n || 0) < minTasks) continue;
        const cur = byRow.get(x.qg.key);
        if (!cur || x.tasks.size > cur.tasks.size) byRow.set(x.qg.key, x);
    }
    const strongest = onePerModel([...byRow.values()]
        .sort((x, y) => (LB.strengthRank(fit.adj.get(y.qg.key)) - LB.strengthRank(fit.adj.get(x.qg.key))) || (y.tasks.size - x.tasks.size)), n)
        .map((x) => rowOf(x, fit, notes));
    // fastest: serving configs with their own speed, fastest first -- one per model as well
    const fastest = onePerModel(cands.filter((x) => x.speed).sort((x, y) => (y.speed.tg - x.speed.tg) || (y.speed.req - x.speed.req)), n)
        .map((x) => rowOf(x, fit, notes));
    for (const rows of [strongest, fastest]) for (const r of rows) { const v = versusTop(r, rows[0]); if (v) r.versus = v; }

    return {
        v: 2, generatedAt: (raw && raw.generatedAt) || null,
        minTasks, minServeTasks, fastMinReq: FAST_MIN_REQ,
        method: {
            candidates: `serving configs on the AMD desktop (two RX 7900 XTX): engine and version, cards, quant, context and flags; at least ${minServeTasks} tasks run on the config itself; no NVIDIA-card runs`,
            strongest: `strength rows with at least ${minTasks} scored tasks, ranked by the low end of the 95% range, each shown as the serving config that ran most of it; one entry per model (its highest-ranked config)`,
            fastest: `decode t/s over the config's own agent-run requests at 30k tokens of context or more (at least ${FAST_MIN_REQ}), token-weighted, on one engine version; one entry per model (its fastest config)`,
            bootstrapAt: (raw && raw.strengthBootstrap && raw.strengthBootstrap.at) || null,
        },
        strongest, fastest,
    };
}
