'use strict';
// The text formats of the lab blog (moved here 2026-11-27 from the public site's posts.js, when the site left this plugin):
// a post's front matter, and the home page's copy document (pages/home.md) with its About-page addendum. Pure. Read by the
// dashboard's post editor (lib/postsrepo.js) and by the public site's posts.js, so the two read a file the same way.
//
// pages/home.md in the posts repo:
//
//   ---
//   title: "The headline (the page's h1)"
//   kicker: "the small line above it"
//   updatedAt: 1790900000000
//   ---
//   The intro, in markdown (rendered exactly as a post's body is).
//
// Written by the same editor and the same save path as posts (lib/postsrepo.js). HOME_DEFAULT is the text the page
// had before the document existed: it is the document's first content, what the editor opens with when there is no
// file yet, and what is served whenever the file is missing or unusable -- the home page never renders empty.
// (assets/site.js keeps the same text as its own last resort, for a page shell that carries no copy at all;
// test/publichome.test.js holds the two together.)
const HOME_DEFAULT = Object.freeze({
    kicker: 'local models · consumer GPUs · real bugs',
    title: 'a little local LLM homelab',
    body: 'One desktop — two RX 7900 XTX, 48 GB of VRAM between them — running open-weight models against bugs from my own git history: check out the commit before the fix, hand the agent the original report, and score it on the hidden test the real fix made pass. Speed, quality and cost are all measured, and the tasks stay private so they can\'t leak into anyone\'s training data. [The results](/results) are all here, and whatever is running right now is shown below.',
});

// THE ADDENDUM (2026-11-19, Kyle: "that historical table of the different configs I've run over time should be hidden
// somewhere as an addendum, not front and center"). A line `<!-- addendum -->` (any case or spacing, on its own line) ends
// the home page's intro: what follows it is the About page's addendum (site.js renderAbout), carried in the same shell
// JSON. A comment, so a renderer that knows nothing of it shows nothing for it. No marker (or nothing after it): no
// addendum, and the shell is exactly what it was before.
const ADDENDUM_RE = /^[ \t]*<!--\s*addendum\s*-->[ \t]*$/im;
function splitAddendum(text) {
    const s = String(text ?? '');
    const m = ADDENDUM_RE.exec(s);
    return m ? { body: s.slice(0, m.index).trim(), addendum: s.slice(m.index + m[0].length).trim() } : { body: s, addendum: '' };
}

/** Minimal front matter: `key: value` lines; values may be quoted strings, numbers, booleans, or a JSON / `- item` list. */
function parseFrontMatter(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!m) return { data: {}, body: text };
    const data = {};
    let listKey = null;
    for (const line of m[1].split(/\r?\n/)) {
        const item = /^\s*-\s+(.*)$/.exec(line);
        if (item && listKey) { data[listKey].push(unquote(item[1])); continue; }
        const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
        if (!kv) continue;
        const [, k, raw] = kv;
        listKey = null;
        if (raw === '') { data[k] = []; listKey = k; continue; }
        if (/^\[.*\]$/.test(raw)) { try { data[k] = JSON.parse(raw.replace(/'/g, '"')); continue; } catch { /* fall through */ } }
        if (raw === 'true' || raw === 'false') { data[k] = raw === 'true'; continue; }
        if (/^-?\d+(\.\d+)?$/.test(raw)) { data[k] = Number(raw); continue; }
        data[k] = unquote(raw);
    }
    return { data, body: m[2] };
}
function unquote(s) {
    s = String(s).trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1).replace(/\\"/g, '"');
    return s;
}

/** The text of pages/home.md -> { kicker, title, body, updatedAt, source[, addendum] }. source 'document': the file's own text
 *  (a missing headline or an empty intro is filled from HOME_DEFAULT; an empty kicker is allowed: no kicker line).
 *  source 'builtin': there is no front matter to read, so none of it is trusted. */
function parseHome(text) {
    const raw = String(text ?? '');
    if (!/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/.test(raw)) return { ...HOME_DEFAULT, updatedAt: null, source: 'builtin' };
    const { data, body } = parseFrontMatter(raw);
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const parts = splitAddendum(str(body));
    return { kicker: typeof data.kicker === 'string' ? data.kicker.trim() : HOME_DEFAULT.kicker, title: str(data.title) || HOME_DEFAULT.title,
        body: parts.body || HOME_DEFAULT.body, updatedAt: data.updatedAt || null, source: 'document', ...(parts.addendum ? { addendum: parts.addendum } : {}) };
}

module.exports = { parseFrontMatter, unquote, HOME_DEFAULT, splitAddendum, parseHome };
