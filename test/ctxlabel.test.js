'use strict';
// ONE CONTEXT-LABEL RULE (2026-10-25, Kyle: "one context-label rule"). ui/shared/ctxlabel.js ctxLabel(): a size named in
// thousands reads its name (local-128k's 128000 -> 128k), any other in kibi as before (131072 -> 128k, 262144 -> 256k).
// Until now the catalog had it (lib/models.js) while a dozen other places did n / 1024 themselves, so 128000 read "125k"
// there; now lib/models.js, lib/runlabel.js, the ES modules (through ui/benchmarks/util.js) and the classic scripts
// (script.js, the launch sidebar) all call the one function. And commonWindow(): a merged row's agent-window note, one
// rule for the server's groups and the pages'.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const CL = require('../ui/shared/ctxlabel.js');

// every n_ctx in codebench results/ on 2026-10-25, with what every page printed for it (Math.round(n / 1024) + 'k')
const ON_RECORD = [32768, 65536, 81920, 98304, 122880, 131072, 196608, 229376, 262144, 524288, 1048576];

test('the rule: every server context on record reads as before; a size named in thousands reads its name', () => {
    for (const n of ON_RECORD) assert.equal(CL.ctxLabel(n), `${Math.round(n / 1024)}k`, String(n));
    assert.equal(CL.ctxLabel(128000), '128k', 'local-128k: 128000 = 125 x 1024 read "125k" outside the catalog');
    assert.equal(CL.ctxLabel(63000), '63k');
    assert.equal(CL.ctxLabel(80000), '80k');
    assert.equal(CL.ctxLabel('262144'), '256k', 'a form field\'s string');
    assert.equal(CL.ctxLabel(512), '512', 'below 1024: the number (the profile picker and model page printed it so)');
    for (const x of [null, undefined, 0, -1, '', 'x', NaN]) assert.equal(CL.ctxLabel(x), null, String(x));
});

test('one copy: the classic-script global is the same function', () => {
    assert.equal(globalThis.CtxLabel.ctxLabel, CL.ctxLabel);
});

test('no second copy: nothing under lib/ or ui/, script.js or server4.js formats a context with n / 1024 itself', () => {
    const root = path.join(__dirname, '..');
    // `${Math.round(x / 1024)}k`, Math.round(x / 1024) + 'k', `${esc(Math.round(x / 1024))}k`, x % 1024 === 0 ? `${x / 1024}k`
    const RE = /Math\.round\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?\/\s*1024\s*\)\)?\s*(?:\}k|\+\s*'k')|%\s*1024\s*===\s*0\s*\?\s*`\$\{[^}]*\/\s*1024\}k/;
    // the rule itself (the bench plugin's files: plugins/bench/test/ctxlabel.test.js)
    const ALLOWED = { 'ui/shared/ctxlabel.js': 1 };
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.js$/.test(e.name)) files.push(p); } };
    walk(path.join(root, 'ui')); walk(path.join(root, 'lib'));
    for (const f of ['script.js', 'server4.js']) files.push(path.join(root, f));
    const hits = {};
    for (const f of files) {
        const rel = path.relative(root, f).split(path.sep).join('/');
        fs.readFileSync(f, 'utf-8').split('\n').forEach((l, i) => { if (RE.test(l)) (hits[rel] = hits[rel] || []).push(i + 1); });
    }
    const extra = Object.entries(hits).filter(([f, ls]) => ls.length !== (ALLOWED[f] || 0)).map(([f, ls]) => `${f}:${ls.join(',')}`);
    assert.deepEqual(extra, [], 'a context formatted outside ui/shared/ctxlabel.js');
});

test('the launch panel\'s profile chips read it (ui/profilepicker/rows.js): 128000 is 128k, as power-of-two contexts read as before', async () => {
    require('../ui/shared/modelname.js');   // rows.js reads names off the page's globals, as the page loads them
    const R = await import(require('url').pathToFileURL(path.join(__dirname, '..', 'ui', 'profilepicker', 'rows.js')).href);
    assert.equal(R.profileFacts('p', { config: { ctx: 128000 } }).ctxText, '128k');
    assert.equal(R.profileFacts('p', { config: { ctx: 131072 } }).ctxText, '128k');
    assert.equal(R.profileFacts('p', { config: { ctx: 229376 } }).ctxText, '224k');
});

test('the classic scripts read it from the global: index.html loads ctxlabel.js before script.js and the sidebar', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');
    const at = (src) => html.indexOf(`<script src="./${src}"`);
    assert.ok(at('ui/shared/ctxlabel.js') > 0);
    assert.ok(at('ui/shared/ctxlabel.js') < at('script.js'));
    assert.ok(at('ui/shared/ctxlabel.js') < at('ui/shared/sidegroups.js'));
    // (the bench plugin's public site serves it too: its own test)
});

// ---------------------------------------------------------------- a merged row's agent-window note
const AW = { window: 128000, effective_ctx: 131072, server_n_ctx: 262144, model: 'llama-local/local-128k', compaction_at: 111616, action: 'out-of-step', label: '128k', serverLabel: '256k' };

test('commonWindow: the note every member carries, else none', () => {
    assert.equal(CL.commonWindow([]), null);
    assert.deepEqual(CL.commonWindow([{ agentWindow: AW }, { agentWindow: { ...AW } }]), AW, 'identical notes: kept');
    assert.equal(CL.commonWindow([{ agentWindow: AW }, {}]), null, 'with a run without one: plain');
    assert.equal(CL.commonWindow([{}, { agentWindow: AW }]), null, 'in either order');
    assert.equal(CL.commonWindow([{ agentWindow: AW }, { agentWindow: { ...AW, server_n_ctx: 196608, serverLabel: '192k' } }]), null, 'two servers: plain');
    assert.equal(CL.commonWindow([null, { agentWindow: AW }]), null);
});
