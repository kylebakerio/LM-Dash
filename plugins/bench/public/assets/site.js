// ai lab -- the public site's front end. Sections are client-rendered from the read-only API; a post page
// (/blog/<slug>) arrives server-rendered and is left alone. Results is the dashboard's own Models module
// (ui/models/index.js) running with window.PUBLIC_SITE set, so the charts are the same code as in the lab.

window.PUBLIC_SITE = true;
import { liveSummary } from './live.js';
import { createLoadPanel, RESULTS_STEPS, RESULTS_TITLE } from '../ui/shared/loadbar.js';

const cfg = (() => { try { return JSON.parse(document.getElementById('site-config').textContent); } catch { return {}; } })();
const main = document.getElementById('site-main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString());

const SECTIONS = ['overview', 'results', 'writing', 'about'];   // no 'live' page since 2026-10-10: the overview's "testing now" is the live view
const sectionOf = (p) => (p === '/' || p === '' ? 'overview' : p.startsWith('/models') ? 'results' : p.replace(/^\//, '').split('/')[0]);

// A post page is server-rendered: nothing to do but keep the nav working.
const serverRendered = main.children.length > 0;

const els = {};
function sectionEl(name) {
    if (!els[name]) {
        const el = document.createElement('section');
        el.dataset.section = name;
        el.hidden = true;
        main.appendChild(el);
        els[name] = el;
    }
    return els[name];
}

// ------------------------------------------------------------------ overview
// The copy at the top of the home page (kicker, headline, intro) is a document Kyle edits in the dashboard's post
// editor (pages/home.md in the posts repo). The server renders it into the page shell as #site-home { html }
// (public/posts.js homeHtml); HOME_BUILTIN is the same text built in, used when the shell carries none or it cannot
// be read, so the page is never empty. Keep it equal to posts.js HOME_DEFAULT (test/publichome.test.js checks).
const HOME_BUILTIN = `<div class="site-kicker">local models · consumer GPUs · real bugs</div>
      <h1 class="site-h1">a little local LLM homelab</h1>
      <p class="site-lede">One desktop — two RX 7900 XTX, 48 GB of VRAM between them — running open-weight models
        against bugs from my own git history: check out the commit before the fix, hand the agent the original report, and
        score it on the hidden test the real fix made pass. Speed, quality and cost are all measured, and the tasks stay
        private so they can't leak into anyone's training data. <a href="/results" data-nav>The results</a> are all here, and
        whatever is running right now is shown below.</p>`;
const homeShell = () => { try { return JSON.parse(document.getElementById('site-home').textContent) || {}; } catch { return {}; } };
function homeCopy() {
    const j = homeShell();
    return typeof j.html === 'string' && j.html.replace(/<[^>]*>/g, '').trim() ? j.html : HOME_BUILTIN;
}
// The home document's addendum (public/posts.js: what follows its `<!-- addendum -->` line), shown on the About page.
const homeAddendum = () => { const a = homeShell().addendum; return typeof a === 'string' && a.replace(/<[^>]*>/g, '').trim() ? a : ''; };

// The shortlist and the cost panel (2026-11-19, Kyle: "a shortlist-summary of our results on the lab homepage ... the top
// 3 fastest and top 3 strongest local AI configs", and what the GPU time "would have cost" on rented cards): /api/home,
// built on the server from the Results page's own fit (lib/homesummary.mjs) and the queue (lib/labcost.js). A site
// without it (an older build) leaves both panels out.
const modelHref = (key) => `/results#results/${encodeURIComponent(key)}`;
const fmtUsd = (n) => `$${fmtN(Math.round(n))}`;
const fmtBig = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} B` : n >= 1e6 ? `${Math.round(n / 1e6)} M` : fmtN(n));
const fmtDay = (d) => { try { return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); } catch { return d; } };
const rangeText = (lo, hi, f = (x) => x) => (lo === hi ? f(lo) : `${f(lo)}–${f(hi)}`);

function shortlistHtml(h) {
    // a serving config (lib/homesummary.mjs): its engine, cards and settings; its own speed; the strength row it belongs to
    const speedTxt = (sp) => (sp ? `decode ${sp.tg.toFixed(1)} tok/s at ≥30k (${fmtN(sp.requests)} requests${sp.version ? `, engine ${esc(sp.version)}` : ''})` : 'decode at ≥30k: not enough requests');
    const pools = (st) => (st && st.pools && st.pools.length ? `<span class="short-pool">strength row also includes ${esc(st.pools.join(', '))}</span>` : '');
    const extra = (r) => `${r.versus ? `<span class="short-diff">${esc(r.versus)}</span>` : ''}${r.note ? `<span class="short-diff short-paired">${esc(r.note.text)}${r.note.link ? ` <a href="${esc(r.note.link)}">more</a>` : ''}</span>` : ''}`;
    const row = (i, r, val, sub) => `<div class="short-row">
        <span class="short-rank">${i + 1}</span>
        <span class="short-what"><a class="short-name" href="${esc(modelHref(r.key))}">${esc(r.label)}</a>
          <span class="short-conf">${esc([r.engine, r.cards].filter(Boolean).join(' · '))}</span>
          <span class="short-conf">${esc((r.settings || []).join(' · '))}</span>${sub}${extra(r)}</span>
        <span class="short-val">${val}</span></div>`;
    const strong = (h.strongest || []).map((r, i) => row(i, r,
        `<b>${r.strength.strength}</b><span>95% ${r.strength.lo}–${r.strength.hi}</span><span>${fmtN(r.strength.tasks)} tasks</span>`,
        `<span class="short-conf">${speedTxt(r.speed)}</span>${pools(r.strength)}`)).join('');
    const fast = (h.fastest || []).map((r, i) => row(i, r,
        `<b>${r.speed.tg.toFixed(1)}<small> tok/s</small></b><span>${fmtN(r.speed.requests)} requests</span>`,
        `<span class="short-conf">${r.strength ? `strength ${r.strength.strength} (95% ${r.strength.lo}–${r.strength.hi}), ${fmtN(r.strength.tasks)} tasks` : 'no strength score'}</span>${pools(r.strength)}`)).join('');
    if (!strong && !fast) return '';
    return `<div class="short-grid">
        <div class="short-card"><h3>Strongest configs</h3><div class="short-sub">strength out of 100, difficulty-weighted, with its 95% range${h.minTasks ? `; rows with ${fmtN(h.minTasks)}+ scored tasks` : ''}</div>${strong || '<div class="site-empty">none scored yet</div>'}</div>
        <div class="short-card"><h3>Fastest configs</h3><div class="short-sub">decode speed at 30k+ tokens of context, token-weighted over the config's own agent-run requests</div>${fast || '<div class="site-empty">none measured yet</div>'}</div>
      </div>
      <p class="short-note">Every row is one serving config on the two RX 7900 XTX: engine and version, cards, quant, context and flags${h.minServeTasks ? `, with at least ${fmtN(h.minServeTasks)} tasks run on that config` : ''}. Speed is that config's own, on one engine version, never pooled across cards, engines or flags. Strength comes from the <a href="/results" data-nav>Results</a> page's strength row the config belongs to; a row can pool more (other engine versions, card counts), and then says so. Laptop and cloud runs are left out. Click a name for the model's page.</p>`;
}

function costHtml(c, cfg) {
    if (!c || !c.total) return '';
    const t = c.total, a = c.agent || {}, loc = a.local || {}, cl = a.cloud || {};
    const classRows = (c.classes || []).filter((k) => k.hours > 0).map((k) => `<div class="cost-row">
        <span class="c-what"><b>${esc(k.label)}</b><span>priced as ${esc(k.comparable)} · ${rangeText(k.rent.low, k.rent.high, (x) => `$${x.toFixed(2)}`)}/h</span></span>
        <span class="c-num c-hours">${fmtN(k.hours)} h</span><span class="c-num c-cost">${rangeText(k.cost.low, k.cost.high, fmtUsd)}</span></div>`).join('');
    const cards = (c.cards || []).map((k) => `${esc(k.label)} ${fmtN(k.hours)} h`).join(' · ');
    const sources = ((cfg && cfg.costSources) || []).map((s) => `<a href="${esc(s.url)}" rel="noopener">${esc(s.label)}</a>`).join('; ');
    return `<div class="cost-head"><div class="cost-big">${rangeText(t.cost.low, t.cost.high, fmtUsd)}<small> to rent (midpoint ${fmtUsd(t.cost.mid)})</small></div></div>
      <p class="cost-lede">What the GPU time behind these results would have cost on rented cloud cards: <b>${fmtN(t.hours)} GPU-hours</b> of queue work from ${esc(fmtDay(c.since))} to ${esc(fmtDay(c.through))}, at rental rates for comparable cards, from the cheapest community listing to the typical on-demand price. Running it here instead: at most <b>${fmtN(c.electricity.kwh)} kWh</b>, about <b>${fmtUsd(c.electricity.cost)}</b> of electricity at $${c.electricity.rate.toFixed(2)}/kWh.</p>
      <div class="cost-rows">${classRows}</div>
      <div class="stat-row cost-stats">
        <div class="stat"><b>${fmtN(loc.runs)}</b><span>local agent runs (every attempt)</span></div>
        <div class="stat"><b>${fmtN(loc.hours)} h</b><span>local agent time</span></div>
        <div class="stat"><b>${fmtBig(loc.promptTokens)}</b><span>prompt tokens, ${fmtBig(loc.cachedTokens)} from the cache</span></div>
        <div class="stat"><b>${fmtBig(loc.outputTokens)}</b><span>tokens generated</span></div>
      </div>
      <p class="short-note">Per card: ${cards}. A card's hours are its busy time over finished queue items (an item that held two cards counts both; overlapping items count once), loading and waiting included, as a rental would bill them${c.notes && c.notes.assumedItems ? `; ${fmtN(c.notes.assumedItems)} early items that named no card count as one card of their queue` : ''}. Not counted: the hand-run batteries from before the queue started, and anything run outside it. No cloud rents an RX 7900 XTX, so each card is priced as the NVIDIA card people rent for the same job, from the cheapest community listing to the typical on-demand rate; rates move by the hour (read ${esc(fmtDay(c.ratesAsOf))}${sources ? `: ${sources}` : ''}). Electricity is the cards' full board power for every busy hour, an upper bound; the rest of the machine is not in it.${cl.runs ? ` Beside the local runs: ${fmtN(cl.runs)} cloud-model comparison runs (paid APIs, not GPU time).` : ''}</p>`;
}

async function renderOverview(el) {
    el.innerHTML = `
      ${homeCopy()}
      <div class="stat-row" id="ov-stats"><div class="stat"><b>…</b><span>loading</span></div></div>
      <div class="site-section" id="ov-short-sec"><h2 class="site-h2">the shortlist <a href="/results" data-nav>all results →</a></h2><div id="ov-short"><div class="site-empty" style="padding:1.5rem 0;text-align:left">loading…</div></div></div>
      <div class="site-section"><h2 class="site-h2">writing <a href="/writing" data-nav>all posts →</a></h2>${WRITING_NOTE_HTML}<div id="ov-posts" class="posts"></div></div>
      <div class="site-section"><h2 class="site-h2"><span class="site-dot" id="ov-dot"></span>testing now</h2><div id="ov-live"></div></div>
      <div class="site-section" id="ov-cost-sec" hidden><h2 class="site-h2">what this would have cost</h2><div id="ov-cost"></div></div>
      ${homeAddendum() ? '<div class="site-section site-more"><a href="/about#rig">How the rig got here: the setups over time →</a></div>' : ''}`;
    get('/api/stats').then((s) => {
        el.querySelector('#ov-stats').innerHTML = [
            [s.withQuality, 'models scored'], [`${s.local} / ${s.cloud}`, 'local / cloud'], [s.tasks, 'private tasks'],
            [s.taskRuns, 'task runs scored'], [s.requests, 'requests timed'],
        ].map(([v, l]) => `<div class="stat"><b>${typeof v === 'number' ? fmtN(v) : esc(v)}</b><span>${esc(l)}</span></div>`).join('');
    }).catch(() => { el.querySelector('#ov-stats').remove(); });
    get('/api/home').then((h) => {
        const short = shortlistHtml(h);
        if (short) el.querySelector('#ov-short').innerHTML = short; else el.querySelector('#ov-short-sec').remove();
        const cost = costHtml(h.cost, cfg);
        if (cost) { el.querySelector('#ov-cost').innerHTML = cost; el.querySelector('#ov-cost-sec').hidden = false; }
    }).catch(() => { el.querySelector('#ov-short-sec').remove(); });
    liveSummary(el.querySelector('#ov-live'), el.querySelector('#ov-dot'));
    renderPostList(el.querySelector('#ov-posts'), 5);
}

// ------------------------------------------------------------------ writing
// Who writes the posts (2026-11-20, Kyle: "make the 'writings' sections clear that it's summaries I've commissioned you to
// write"): said above both lists, the home page's latest posts and the Writing page. A post Kyle wrote himself comes with
// byKyle from /api/posts (public/posts.js, site.config.json postsWrittenByKyle) and its row says so; each post page carries
// its own byline (public/posts.js postByline).
const WRITING_NOTE = `Summaries Kyle commissioned Claude (Anthropic's AI model) to write from the lab's results. Posts Kyle wrote himself are marked.`;
const WRITING_NOTE_HTML = `<p class="writing-note">${WRITING_NOTE}</p>`;
async function renderPostList(host, limit) {
    let posts = [];
    try { posts = await get('/api/posts'); } catch { /* none */ }
    if (limit) posts = posts.slice(0, limit);
    host.innerHTML = posts.length
        ? posts.map((p) => `<a class="post-row" href="/blog/${esc(p.slug)}"><time>${esc(p.date)}</time><div><h3>${esc(p.title)}</h3>${p.byKyle ? '<span class="post-by">written by Kyle</span>' : ''}${p.summary ? `<p>${esc(p.summary)}</p>` : ''}</div></a>`).join('')
        : '<div class="site-empty">Nothing published yet.</div>';
}
function renderWriting(el) {
    el.innerHTML = `<div class="site-kicker">writing</div><h1 class="site-h1">Notes from the bench</h1>
      <p class="site-lede">Short write-ups of what the measurements say, including the ones that turned out to be wrong.</p>
      ${WRITING_NOTE_HTML}
      <div class="site-section"><div class="posts" id="wr-posts"></div></div>`;
    renderPostList(el.querySelector('#wr-posts'));
}

// ------------------------------------------------------------------ about
function renderAbout(el) {
    const link = (href, label) => `<a class="btn" href="${esc(href)}" rel="noopener">${esc(label)}</a>`;
    el.innerHTML = `<div class="site-kicker">about</div><h1 class="site-h1">A lab notebook for local inference</h1>
      <div class="site-text">
        <p>I'm Kyle Baker. I've been writing software for about ten years, most of it before AI could write any of it: as a
        technical cofounder and acting CTO for early-stage start-ups, and as a specialist in VR and 3D on the web — the kind of
        work where the browser is the engine and every millisecond is visible.</p>
        <p>This started as an attempt to make local models useful for real work and turned into a measuring project: a harness
        that replays bugs from my own repositories against an agent, and a dashboard that runs it on whatever is loaded on the GPUs.</p>
        <p>Everything on this page is read straight from that rig. Task names are public; the tasks themselves aren't, so
        they stay out of training data and the scores stay honest. Small samples are marked as such — most results here
        come with an interval, and some of the most useful findings were measurements that turned out to be wrong.</p>
        <p>If you're working on something where local inference, evaluation, or careful measurement matters, I'm glad to talk.</p>
      </div>
      <div class="about-links">${[cfg.homepage && link(cfg.homepage, 'kylebaker.io'), cfg.github && link(cfg.github, 'github'),
        cfg.contact && link(cfg.contact, 'get in touch')].filter(Boolean).join('')}</div>
      ${cfg.kofi ? `<div class="site-section site-text"><p>If any of this saved you a weekend of benchmarking, you can <a href="${esc(cfg.kofi)}" rel="noopener">buy me a coffee</a>. It goes toward GPU hours and the occasional cloud comparison run.</p></div>` : ''}
      ${homeAddendum() ? `<div class="site-section" id="rig"><h2 class="site-h2">addendum: the rig over time</h2><div class="site-lede site-addendum">${homeAddendum()}</div></div>` : ''}`;
}

// ------------------------------------------------------------------ results (the Models module)
let resultsMounted = false;
function renderResults(el) {
    if (resultsMounted) return;
    resultsMounted = true;
    el.innerHTML = `<div class="site-kicker">results</div>
      <p class="site-lede" style="margin-bottom:1.5rem">Every model scored on the private corpus: what it solved, its strength out of 100
        (difficulty-weighted, with a 95% range), how fast it gets there and what it costs in tokens, time and memory. Hover anything;
        click a model for its own page.</p>
      <button id="tab-models" type="button" hidden></button><div id="models-view"></div>`;
    // The loading panel while the page's code arrives (2026-10-22): its first step running, the module's own steps
    // after it (ui/shared/loadbar.js). The module draws the same panel again, with `code` done, as soon as it runs.
    createLoadPanel(el.querySelector('#models-view'), RESULTS_TITLE, RESULTS_STEPS).start('code');
    import(new URL('../ui/models/index.js', import.meta.url).href);   // under this page's /v/<hash>/ prefix: never a stale module   // finds #tab-models + a visible #models-view and loads itself
}

const RENDER = { overview: renderOverview, results: renderResults, writing: renderWriting, about: renderAbout };
const rendered = new Set();
function show(name) {
    if (!SECTIONS.includes(name)) name = 'overview';
    document.body.dataset.section = name;
    for (const [n, el] of Object.entries(els)) el.hidden = n !== name;
    const el = sectionEl(name);
    el.hidden = false;
    if (!rendered.has(name) || name === 'writing' || name === 'overview') { rendered.add(name); RENDER[name](el); }
    // a section's own anchor (/about#rig, linked from the home page): the element exists only once the section is drawn
    const anchor = /^#[a-z][\w-]*$/i.test(location.hash) ? document.getElementById(location.hash.slice(1)) : null;
    if (anchor && el.contains(anchor)) setTimeout(() => anchor.scrollIntoView(), 0);
    document.querySelectorAll('.site-nav a').forEach((a) => a.classList.toggle('is-on', sectionOf(a.getAttribute('href')) === name));
    document.title = name === 'overview' ? 'ai lab' : `${name} · ai lab`;
}

function navigate(path, push = true) {
    const name = sectionOf(path);
    if (!SECTIONS.includes(name)) { location.href = path; return; }
    if (serverRendered) { location.href = path; return; }
    if (push) history.pushState({ path }, '', path);
    show(name);
    if (window.gtag) window.gtag('event', 'page_view', { page_path: path, page_title: document.title });   // GA4: in-site navigation
    window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    const href = a.getAttribute('href');
    if (!href.startsWith('/') || href.startsWith('/blog/') || href.startsWith('/feed')) return;
    if (!SECTIONS.includes(sectionOf(href))) return;
    e.preventDefault();
    navigate(href);
});
window.addEventListener('popstate', () => { if (!serverRendered) show(sectionOf(location.pathname)); });
window.addEventListener('site:navigate', (e) => navigate((e.detail && e.detail.path) || '/'));
// Static build only (assets/static-mode.js): the lab answered after the bundled snapshot was already drawn -- redraw
// the overview's numbers from it. Nothing sends this event on the server-rendered site.
window.addEventListener('site:refresh', () => { if (!serverRendered && document.body.dataset.section === 'overview') show('overview'); });

if (!serverRendered) show(sectionOf(location.pathname));
