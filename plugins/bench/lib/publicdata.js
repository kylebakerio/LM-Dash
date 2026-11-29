// What the public site (the public site's server.js, lab.kylebaker.io; ai.kylebaker.io until 2026-10-22) may show, and nothing more (2026-10-02).
//
// The Models catalog is built for the private dashboard. It carries things that must never leave this
// machine: each codebench task's story / probes / "weak model failure" text (the task CONTENT -- publishing
// it would contaminate the private corpus, and several describe production incidents in other apps),
// filesystem paths in launch commands and source lists, and RPC worker addresses. Kyle's rule: task NAMES
// may be public, task content may not.
//
// Two layers, so a field added to the catalog later fails closed on the dangerous axis:
//   1. structure: whole keys dropped wherever they appear (DROP_KEYS), and taskMeta reduced to a whitelist;
//   2. every remaining string scrubbed: absolute paths cut to their last segment, IPv4 addresses and
//      private hostnames masked.
// The scrub is deterministic, so identifiers that embed the same path (a config's `key` JSON and its
// facets) still match each other after it.
// test/publicdata.test.js serializes the output and asserts none of the forbidden material survives.

// Keys removed wherever they occur.
const DROP_KEYS = new Set([
    'story', 'probes', 'weak_model_failure', 'incident_date',   // task content / incident details
    'sources',                                                   // file lists: paths to logs, results, configs
    'prompt', 'prompts', 'transcript', 'transcript_tail', 'patch', 'diff', 'stderrTail', 'stdout', 'stderr',
    'env', 'environment', 'token', 'password', 'ssh',
    'user_note',                                                 // Kyle's own note on a queue item (queue_meta): never public
    // RUNS THAT ASKED (2026-10-19): the questions a run ended on and a reviewer's notes on them quote or paraphrase the task
    // (task content). The public site gets the counts beside them (`answered`: passed / failed / compacted; `unfinished`:
    // n / compacted / saved / pruned) and shows a category note; the text stays here.
    'askedAnswerable',      // a reviewer's (AI) note that the prompt answers the question (lib/annotations.js)
    'answeredNotes',        // a cell's runs answered with the original prompt: what each had asked, what it replaced
    'unfinishedNotes',      // a cell's runs still waiting for the answer: the question, the session, the AI note
    'unfinishedRuns',       // the model page's list of them
    // THE KERNEL A RUN RAN ON (2026-11-20): a private diagnostic (config.kernel, the `kernel` facet); the public site never had it
    'kernel', 'server_kernel', 'kernel_source', 'kernel_backfill',
    // THE LAUNCHED CONFIG (2026-11-22, harness run.py launch_config_snapshot): the whole JSON a server started from -- local
    // paths, env knobs, direction files; the public site reads only what lib/models.js derives from it
    'launch_config',
]);
// taskMeta: only these survive.
// bonus/parent/label: a `<id>+bonus` task's names only (its bonus_note is task content and stays out). skills: the report
// card's tags per task -- public (Kyle 2026-10-14: "it is fine to talk generally about the skills, as that's not a
// gameable target"), like the task names they hang on; the tag DEFINITIONS are PUBLIC_SKILL_TAGS below, not the catalog's text.
// diagnostic: a functional-check task (category `diagnostic`, 2026-10-17), out of every score -- the flag is public like the category.
// level/base: a prompt-level problem's (`T@L3`, 2026-10-17) level and its task's name -- names, like the ids; scoredConfigs /
// unscored: how many config rows scored it, and whether that is below the minimum for points (LEVEL_MIN_CONFIGS).
const TASK_META_KEEP = ['repo', 'variant', 'tier', 'category', 'diagnostic', 'sample_group', 'timeout_s', 'bonus', 'parent', 'label', 'skills', 'level', 'base', 'scoredConfigs', 'unscored'];

// The report card's tag definitions as the public site shows them (2026-11-20). The catalog's own `skillTags` is the text of
// codebench tasks/skills.json, a private file kept next to the task notes; until 2026-11-20 it passed through here unchanged,
// and its `judgement` definition paraphrased and quoted two tasks' hidden +bonus notes onto the public site. Now that text never
// leaves the lab: a tag gets the reviewed line below, or null when it has none (its name still shows; fail closed).
// Changing what the public site says about a tag = editing this table, in the public repo (so the pre-push leak scan sees it).
// Keep every line generic: what the tag measures, never a task's bug, fix, hidden test, bonus, or a quote from its notes.
const PUBLIC_SKILL_TAGS = Object.freeze({
    'root-cause': 'follows a symptom back to a cause that sits somewhere else (another module, another layer, an earlier step)',
    'edge-cases': 'gets the boundaries right: off-by-one, null / falsy / empty / NaN, limits such as row caps and size caps',
    'dates-time': 'time zones, DST, day and week boundaries, date arithmetic and date parsing',
    'async-concurrency': 'races, in-flight work, ordering, timers, debouncing, slot and process lifecycle',
    'data-integrity': 'nothing lost, duplicated or silently overwritten: offline queues, sync cursors, merges, upserts, migrations',
    'security-trust': 'auth, permissions, payments and charges, data exposure, what a client may be trusted with',
    'ui-state': 'what the screen shows: stale or wrong view state, rendering, layout, interaction flow',
    'contract-format': 'an API, function signature or client/server contract; parsing and writing formats (CSV, logs, headers, SGF)',
    'error-handling': 'failure paths: fatal vs recoverable, isolating one bad request, crash reporting, graceful fallback',
    'numeric-stats': 'arithmetic and aggregation: averages and weights, rates, proportions, units, clamping',
    'scope-discipline': 'restraint: trap and AVOID tasks where the right move is a narrow change, leaving something alone, or not "fixing" a non-bug',
    'codebase-breadth': 'finding every site, keeping several files consistent, or reading a lot of code/context before acting',
    'judgement': 'fixes the underlying issue, not only the reported symptom: also spots and handles a related problem nobody pointed out; +bonus problems credit this when it goes unasked',
});
/** The catalog's {tag: definition} -> the same tags with their public definitions (null: none reviewed yet). */
function publicSkillTags(tags) {
    const out = {};
    for (const tag of Object.keys(tags && typeof tags === 'object' ? tags : {})) {
        out[tag] = Object.prototype.hasOwnProperty.call(PUBLIC_SKILL_TAGS, tag) ? PUBLIC_SKILL_TAGS[tag] : null;
    }
    return out;
}

// Machine names that identify the rig's network rather than describing the work.
const HOST_RE = /\b(pop-os|localhost)\b/gi;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g;
// A dotted quad that is a VERSION, not an address (2026-10-20: "Strata 0.1.44.1" became "Strata <ip>"): one that starts
// with 0 (no host address does; 0.0.0.0, the bind-all address, is still masked) or follows a 'v' / 'version '.
function maskIpv4(s) {
    return s.replace(IPV4_RE, (m, off, str) => {
        const addr = m.replace(/:\d+$/, '');
        if (/^0\./.test(addr) && addr !== '0.0.0.0') return m;
        if (/(?:\bv|\bversion\s)$/i.test(str.slice(Math.max(0, off - 8), off))) return m;
        return '<ip>';
    });
}
const IPV6_RE = /\[?\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b\]?(?::\d+)?/gi;
// An absolute (or ~) path of 2+ segments -> its last segment. Runs inside larger strings (launch commands).
const PATH_RE = /(?:~|(?<![\w.-]))\/(?:[\w.@+=,-]+\/)+([\w.@+=,-]+)/g;

function scrubString(s) {
    if (typeof s !== 'string' || !s) return s;
    return maskIpv4(s.replace(PATH_RE, '$1'))
        .replace(IPV6_RE, (m) => (/:/.test(m) && /[a-f]/i.test(m) ? '<ip>' : m))
        .replace(HOST_RE, 'host')
        .replace(/\/home\/[\w.-]+/g, '~');   // belt and braces: a bare home dir with no further segment
}

function sanitize(value, key) {
    if (Array.isArray(value)) return value.map((v) => sanitize(v));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (DROP_KEYS.has(k)) continue;
            const sk = scrubString(k);          // object keys too (task ids are fine, but a key could be a path)
            out[sk] = sanitize(v, k);
        }
        return out;
    }
    return typeof value === 'string' ? scrubString(value) : value;
}

/** The private catalog (lib/models.js listModels + disk sizes) -> what the public site serves. */
function sanitizeCatalog(cat) {
    if (!cat || typeof cat !== 'object') return cat;
    const meta = {};
    for (const [id, m] of Object.entries(cat.taskMeta || {})) {
        const keep = {};
        for (const k of TASK_META_KEEP) if (m && m[k] !== undefined) keep[k] = m[k];
        meta[id] = keep;
    }
    const src = { ...cat, taskMeta: undefined, sources: undefined };
    if ('skillTags' in cat) src.skillTags = publicSkillTags(cat.skillTags);   // never the private text (see PUBLIC_SKILL_TAGS)
    const out = sanitize(src);
    delete out.taskMeta; delete out.sources;
    out.taskMeta = sanitize(meta);
    return out;
}

/** Any other payload (a model's detail record, the running list): structure drop + string scrub. */
function sanitizePayload(x) { return sanitize(x); }

// ------------------------------------------------------------------ "what's running now" (2026-10-07)
// Kyle: "the 'what's running now' should include the 'question' that queue item answers, and how many passes/fails
// it is currently at." Two pure steps, so the whitelist is testable without a server:
//   liveItem()    -- dashboard side (server4.js writes logs/public-live.json): the running queue item + the statuses
//                    of its finished tasks -> the ONLY queue fields that may leave the dashboard;
//   liveRunning() -- public side (the public site's server.js /api/live): one running battery, field by field.
// The queue row also carries Kyle's note (queue_meta.user_note), the item's own notes, its launch command, env and
// result paths. None of those is copied here, by construction: nothing is spread, every field is named.

/** Result statuses of the tasks that have finished -> { passed, failed, excluded, remaining, total }.
 *  `sets`: { solved, excluded } (lib/codebench.js SOLVED / EXCLUDED). An excluded status (PROVIDER_ERROR, ABORTED,
 *  HARNESS_ERROR ...) is not a model answer: counted on its own, never as a fail. A status that is not readable yet
 *  (the result file is mid-write) stays in `remaining`. */
function liveTally(statuses, total, sets = {}) {
    const solved = sets.solved || new Set(['pass', 'pass*']);
    const excludedSet = sets.excluded || new Set();
    let passed = 0, failed = 0, excluded = 0;
    for (const st of statuses || []) {
        if (typeof st !== 'string' || !st) continue;
        if (solved.has(st)) passed++; else if (excludedSet.has(st)) excluded++; else failed++;
    }
    const n = Math.max(Number(total) || 0, passed + failed + excluded);
    return { passed, failed, excluded, remaining: n - passed - failed - excluded, total: n };
}

const count = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);

/** What the public site may know about the queue item running a battery: its question and the tally. `item` is
 *  lib/queue.js runningFor() (or null: a battery no queue item started); `tally` is liveTally(). */
function liveItem(item, tally) {
    const out = {};
    const q = item && typeof item.question === 'string' ? item.question.replace(/\s+/g, ' ').trim() : '';
    if (q) out.question = q;
    if (tally) for (const k of ['passed', 'failed', 'excluded', 'remaining', 'total']) out[k] = count(tally[k]);
    return out;
}

/** One running battery as /api/live serves it. `r`: its entry in the dashboard's snapshot; `extra`: that snapshot's
 *  items[dir] (liveItem(), absent from an older dashboard); `model`: its display name from the public catalog.
 *  LIVE COUNTS (2026-11-29, Kyle: "token counts should update live on running problems"): the current task's tokens in / out,
 *  tool calls and legs so far (lib/lanes.js over lib/livetokens.js; a continued attempt's earlier legs included) -- each a
 *  whole number >= 0 when the dashboard knew it, else no key (a leg in setup shows no numbers, never a 0 nobody counted). */
const LIVE_COUNTS = ['tokens_in', 'tokens_out', 'tool_calls', 'legs'];
function liveRunning(r, extra, model) {
    r = r || {};
    const out = { dir: r.dir, runner: r.runner || null, state: r.state, lane: r.lane, task: r.task || null,
        tasks: count(r.tasks), done: count(r.done), solved: count(r.solved), model: model || null };
    for (const k of LIVE_COUNTS) if (r[k] != null && r[k] !== '' && Number.isFinite(Number(r[k])) && Number(r[k]) >= 0) out[k] = Math.round(Number(r[k]));
    const x = extra && typeof extra === 'object' ? extra : null;
    if (x && typeof x.question === 'string' && x.question.trim()) out.question = x.question.trim();
    if (x && x.passed != null && x.failed != null) for (const k of ['passed', 'failed', 'excluded', 'remaining']) out[k] = count(x[k]);
    return out;
}

module.exports = { sanitizeCatalog, sanitizePayload, scrubString, DROP_KEYS, TASK_META_KEEP, PUBLIC_SKILL_TAGS, publicSkillTags, liveTally, liveItem, liveRunning, LIVE_COUNTS };
