'use strict';
// MODEL x BUILD (2026-12-07). Kyle: "choosing the Avalon Flash-Next model launched it with the mainline llama.cpp b12973
// build ... check_tensor_dims: tensor 'blk.0.ffn_down_exps.weight' not found". The Advanced form keeps every field when only
// the model changes (on purpose: re-applying a whole config silently clobbered edits), so the Qwen4 launch's build (and its
// MTP head, context, flags) went along with the Avalon file. What a launch needs to know before it starts:
//
//   - which builds can LOAD a model file:
//       * the file itself: GGUF metadata in a fork's own namespace (Avalon's IQ3_KS files carry `avalon.experts_packed.*`:
//         their experts are packed the Avalon way, and a mainline build finds no `ffn_down_exps`) -> only that fork's builds;
//       * what loaded it before: the dashboard's own record of each launch (logs/model-builds.json: "model loaded", or a
//         load that failed on the file's FORMAT -- never on memory) and the saved profiles that pair the two;
//   - whether a build's wrapper fixes its cards (sweeps/avalon/wrap/...-2xtx-stages0 exports HIP_VISIBLE_DEVICES=0,1: a
//     launch that names one card there is the two-card setup cut in half -- the 12-07 26 GB out-of-memory);
//   - the model's own build when the one picked cannot load it: its last good launch, else its saved profiles' (most
//     recently used first), else the newest configured build of the fork the file needs.
//
// check() is the one answer, for /api/start (a known-bad pair is refused in words before anything starts), for the form
// (GET /api/launch/compat: switch the build, say why) and for the dry run. Nothing here starts or probes a process: it reads
// files (GGUF headers, wrapper scripts, git configs), each cached.
const fs = require('fs');
const path = require('path');

// A load that failed on what the FILE is (its architecture, tensor names or types), as opposed to memory, a busy card or a
// flag: only these mark a model/build pair as one that cannot work.
const FORMAT_ERROR = /check_tensor_dims|unknown model architecture|invalid ggml type|unknown (?:ggml )?type|wrong number of tensors|tensor '[^']+' (?:not found|has wrong shape)|missing tensor|unsupported (?:model|tensor) (?:type|architecture)/i;

// GGUF metadata namespaces that only a fork reads. `why` is what the launcher says.
const FORK_KEYS = [
    { prefix: 'avalon.', fork: 'Avalon', why: 'its experts are packed the Avalon way (GGUF keys avalon.*), so only an Avalon build loads it' },
];

const modelKey = (p) => (p ? path.basename(String(p)).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').toLowerCase() : null);
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

// ------------------------------------------------------------------ builds
/** A wrapper script's engine: the program its last `exec` line runs (`exec /path/llama-server "$@"`), else the file itself. */
const wrapCache = new Map();
function wrapperInfo(binary) {
    const b = String(binary || '');
    if (!b) return { binary: null, cards: null };
    let st = null;
    try { st = fs.statSync(b); } catch { return { binary: b, cards: null }; }
    const key = `${b}:${st.size}:${st.mtimeMs}`;
    if (wrapCache.has(key)) return wrapCache.get(key);
    let out = { binary: b, cards: null };
    try {
        const fd = fs.openSync(b, 'r');
        const buf = Buffer.alloc(Math.min(st.size, 64 * 1024));
        fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        if (buf[0] === 0x23 && buf[1] === 0x21) {   // #!: a script
            const text = buf.toString('utf8');
            const execs = [...text.matchAll(/^\s*exec\s+(\/\S+)/gm)].map((m) => m[1].replace(/^["']|["']$/g, ''));
            const target = execs.length ? execs[execs.length - 1] : null;
            // a fixed card list (export HIP_VISIBLE_DEVICES=0,1); a list built from the launch's -dev ("$card_idx") is not one
            const vis = /^\s*export\s+(?:HIP|ROCR|CUDA)_VISIBLE_DEVICES=["']?([0-9][0-9,]*)["']?\s*$/m.exec(text);
            out = { binary: target || b, cards: vis ? vis[1].split(',').filter(Boolean).length : null, wrapper: b };
        }
    } catch { /* unreadable: as given */ }
    wrapCache.set(key, out);
    return out;
}

/** The llama.cpp fork a binary was built from: its source tree's git origin (freriadoc/Avalon -> "Avalon"; llama.cpp -> null). */
const forkCache = new Map();
function gitConfigOf(dir) {
    const dotgit = path.join(dir, '.git');
    if (fs.statSync(dotgit).isDirectory()) return path.join(dotgit, 'config');
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    if (!m) throw new Error('not a repository');
    const gitdir = path.resolve(dir, m[1].trim());
    let common = gitdir;
    try { common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
    return path.join(common, 'config');
}
function forkOfBinary(binary) {
    let d = path.dirname(String(binary || ''));
    for (let i = 0; i < 6 && d && d !== path.dirname(d); i++, d = path.dirname(d)) {
        if (forkCache.has(d)) return forkCache.get(d);
        let cfg = null;
        try { cfg = fs.readFileSync(gitConfigOf(d), 'utf8'); } catch { continue; }
        const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg);
        const repo = m ? path.basename(m[1]).replace(/\.git$/, '') : null;
        const name = repo && !/^llama\.cpp$/i.test(repo) ? repo : null;
        forkCache.set(d, name);
        return name;
    }
    // no repository above it (a tarball build): its folder's name
    return /(^|\/)avalon[^/]*\//i.test(String(binary || '')) ? 'Avalon' : null;
}

/** {id, label, path, fork, cards} of each configured build. */
function describeBuilds(builds, { wrapper = wrapperInfo, fork = forkOfBinary } = {}) {
    return (builds || []).filter((b) => b && b.id && b.path).map((b) => {
        const w = wrapper(b.path);
        return { id: b.id, label: b.label || b.id, path: b.path, fork: fork(w.binary || b.path), cards: w.cards };
    });
}
/** The configured build a binary path is (its own path, or a wrapper's). */
function buildOfBinary(described, binary) {
    if (!binary) return null;
    const b = String(binary);
    return described.find((x) => x.path === b) || null;
}

// ------------------------------------------------------------------ the model file
const needsCache = new Map();
/** What a model file demands of its build: {fork, why} or null. readHeader(file) -> {kv} (lib/gguf.js readFile). */
function fileNeeds(modelPath, readHeader) {
    if (!modelPath || typeof readHeader !== 'function') return null;
    let st = null;
    try { st = fs.statSync(modelPath); } catch { return null; }
    const key = `${modelPath}:${st.size}:${st.mtimeMs}`;
    if (needsCache.has(key)) return needsCache.get(key);
    let out = null;
    try {
        const kv = (readHeader(modelPath) || {}).kv || {};
        const keys = Object.keys(kv);
        for (const r of FORK_KEYS) if (keys.some((k) => k.startsWith(r.prefix))) { out = { fork: r.fork, why: r.why }; break; }
    } catch { out = null; }
    if (needsCache.size > 64) needsCache.delete(needsCache.keys().next().value);
    needsCache.set(key, out);
    return out;
}

// ------------------------------------------------------------------ what loaded before
/** The record: { "<model key>": { "<build id or binary>": { okAt, failAt, error } } }. */
function readHistory(file) {
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
/** One launch's outcome into the record: ok = the model loaded; else a FORMAT failure (others are not the pair's fault). */
function recordOutcome(file, { modelPath, build, ok, error = null, now = Date.now() }) {
    const mk = modelKey(modelPath);
    if (!mk || !build) return false;
    if (!ok && !FORMAT_ERROR.test(String(error || ''))) return false;
    const h = readHistory(file);
    const m = h[mk] || (h[mk] = {});
    const e = m[build] || (m[build] = {});
    if (ok) { e.okAt = now; } else { e.failAt = now; e.error = String(error).slice(0, 300); }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(h, null, 1));
        fs.renameSync(`${file}.tmp`, file);
        return true;
    } catch { return false; }
}

/** The builds the saved profiles pair with this model, most recently used first: [{build, at, profile, draft}]. */
function profilePairs(profiles, modelPath, described) {
    const mk = modelKey(modelPath);
    const out = [];
    for (const [name, e] of Object.entries(profiles || {})) {
        const c = e && e.config;
        if (!c || typeof c !== 'object') continue;
        const raw = typeof c.rawCommand === 'string' ? c.rawCommand : '';
        const rawModel = (/(?:^|\s)(?:-m|--model)\s+(\S+)/.exec(raw) || [])[1] || null;
        if (modelKey(c.modelPath || rawModel) !== mk) continue;
        const bin = (/^\s*(\S+)/.exec(raw) || [])[1] || null;
        const build = c.build || (buildOfBinary(described, bin) || {}).id || null;
        if (!build) continue;
        out.push({ build, at: Number(e.lastLoadedAt || e.savedAt || 0), profile: name, draft: c.specDraftModel || null, cards: Array.isArray(c.devices) ? c.devices.length : null });
    }
    return out.sort((a, b) => b.at - a.at);
}

// ------------------------------------------------------------------ the answer
/**
 * check({ modelPath, build, binary, cards, builds, profiles, history, readHeader }) ->
 *   { verdict: 'ok' | 'bad' | 'unknown', reason, build, fork, needs, suggest: {build, label, why} | null,
 *     profile: the model's saved profile to offer | null, drafts: [the MTP heads its profiles use] }
 * `build` (an id) or `binary` (a path, matched to a configured build) names the build; `cards`: how many the launch names.
 */
function check({ modelPath, build = null, binary = null, cards = null, builds = [], profiles = {}, history = {}, readHeader = null, describe = describeBuilds } = {}) {
    const described = describe(builds);
    const b = (build && described.find((x) => x.id === build)) || buildOfBinary(described, binary) || null;
    const buildKey = b ? b.id : binary || build || null;
    const bFork = b ? b.fork : (binary ? forkOfBinary(wrapperInfo(binary).binary || binary) : null);
    const bCards = b ? b.cards : (binary ? wrapperInfo(binary).cards : null);
    const needs = fileNeeds(modelPath, readHeader);
    const mk = modelKey(modelPath);
    const rec = (history && mk && history[mk]) || {};
    const pairs = profilePairs(profiles, modelPath, described);
    const name = mk ? path.basename(String(modelPath)).replace(/-\d{5}-of-\d{5}\.gguf$/i, '').replace(/\.gguf$/i, '') : 'this model';
    const bName = b ? b.id : buildKey ? path.basename(path.dirname(String(buildKey))) || String(buildKey) : 'this build';

    // why a build cannot run this launch, or null
    const badWhy = (x, xKey, xFork, xCards) => {
        if (needs && xFork !== needs.fork) return `${name} does not load in ${xKey}: ${needs.why}`;
        const r = rec[xKey];
        if (r && r.failAt && !(r.okAt > r.failAt)) return `${name} failed to load in ${xKey} before (${String(r.error || '').slice(0, 140)})`;
        if (xCards && cards && xCards > cards) return `${xKey} is a ${xCards}-card wrapper (it sets the visible cards to ${xCards}); this launch names ${cards}: use a one-card build`;
        return null;
    };
    const why = buildKey ? badWhy(b, buildKey, bFork, bCards) : null;
    const known = buildKey && ((rec[buildKey] && rec[buildKey].okAt) || pairs.some((p) => p.build === buildKey));

    // the model's own build: its last good launch, its profiles' (most recent first), else the newest build of its fork
    const cand = [];
    const push = (id, w) => { if (id && !cand.some((c) => c.build === id)) cand.push({ build: id, why: w }); };
    for (const [id, r] of Object.entries(rec).filter(([, r]) => r && r.okAt && !(r.failAt > r.okAt)).sort((x, y) => y[1].okAt - x[1].okAt)) push(id, 'it loaded there last');
    for (const p of pairs) push(p.build, `its saved profile "${p.profile}" uses it`);
    if (needs) for (const x of described.slice().reverse()) if (x.fork === needs.fork) push(x.id, `the newest ${needs.fork} build configured`);
    const ok = cand.map((c) => ({ ...c, b: described.find((x) => x.id === c.build) })).filter((c) => c.b && !badWhy(c.b, c.build, c.b.fork, c.b.cards));
    const pick = ok.find((c) => !c.b.cards || !cards || c.b.cards === cards) || ok[0] || null;
    const profile = pairs.find((p) => !cards || !p.cards || p.cards === cards) || pairs[0] || null;
    const drafts = [...new Set(pairs.map((p) => p.draft).filter(Boolean))];

    return {
        verdict: why ? 'bad' : known ? 'ok' : 'unknown', reason: why || null, build: buildKey, fork: bFork, needs,
        suggest: pick && pick.build !== buildKey ? { build: pick.build, label: pick.b.label, why: pick.why } : null,
        profile: profile ? profile.profile : null, drafts,
    };
}

/** The MTP heads the saved profiles use with OTHER models only: a draft carried over from another model's launch. */
function foreignDraft(profiles, modelPath, draft) {
    if (!draft) return false;
    const mk = modelKey(modelPath);
    let mine = false, other = false;
    for (const e of Object.values(profiles || {})) {
        const c = e && e.config;
        if (!c || c.specDraftModel !== draft) continue;
        const raw = typeof c.rawCommand === 'string' ? c.rawCommand : '';
        const m = modelKey(c.modelPath || (/(?:^|\s)(?:-m|--model)\s+(\S+)/.exec(raw) || [])[1]);
        if (m === mk) mine = true; else if (m) other = true;
    }
    return other && !mine;
}

module.exports = { FORMAT_ERROR, FORK_KEYS, modelKey, wrapperInfo, forkOfBinary, describeBuilds, buildOfBinary, fileNeeds, readHistory, recordOutcome, profilePairs, check, foreignDraft, isFile };
