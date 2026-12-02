'use strict';
// The opencode chats are the LAB dashboard's only (Kyle 2026-12-01: "never the public site"). The public site
// (ai-lab-public: server.js + staticsite.js, a sibling checkout) serves an exact list of files and proxies none of this
// server's routes. These checks hold that list and what it pulls in away from ui/occhat and /api/oc, and the public data
// writers away from the routes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = process.env.AI_LAB_PUBLIC_DIR || path.join(ROOT, '..', '..', 'ai-lab-public');

function publicUiList() {
    const files = ['server.js', 'staticsite.js'].map((f) => path.join(PUBLIC, f)).filter((f) => fs.existsSync(f));
    if (!files.length) return null;
    const out = new Set();
    for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/'(ui\/[\w./-]+\.js)'/g)) out.add(m[1]);
    return [...out];
}

// The dashboard file a public /ui/... path is read from: the core's ui/shared and ui/topology here, the rest the bench
// plugin's (staticsite.js uiFile).
function localFile(p) {
    const core = path.join(ROOT, p);
    return /^ui\/(shared|topology)\//.test(p) && fs.existsSync(core) ? core : path.join(ROOT, 'plugins', 'bench', p);
}

test('the public site serves no opencode chat file, and none of the files it serves imports one', (t) => {
    const list = publicUiList();
    if (!list) { t.skip(`no public site checkout at ${PUBLIC}`); return; }
    assert.ok(list.length > 5, 'the public file list was found');
    assert.deepStrictEqual(list.filter((p) => /occhat|simplelaunch|\/oc[a-z]*\.js$|^ui\/setup\//.test(p)), []);
    const seen = new Set();
    const visit = (file) => {
        if (seen.has(file) || !fs.existsSync(file)) return;
        seen.add(file);
        const src = fs.readFileSync(file, 'utf8');
        assert.ok(!/occhat|\/api\/oc\/|\/api\/setup\/|ui\/setup\/|simplelaunch|\/api\/launch\/simple/.test(src), `${path.relative(ROOT, file)} (served publicly) mentions the opencode chats, the setup page or the Simple launcher`);
        for (const m of src.matchAll(/(?:import|from)\s*\(?\s*['"](\.[^'"]+)['"]/g)) visit(path.resolve(path.dirname(file), m[1]));
    };
    for (const p of list) visit(localFile(p));
});

test('the public data writers never touch the opencode routes or files', () => {
    for (const f of ['publicdata.js', 'publiclive.js']) {
        const src = fs.readFileSync(path.join(ROOT, 'plugins', 'bench', 'lib', f), 'utf8');
        assert.ok(!/occhat|\/api\/oc\/|ocsessions|ocgate|\/api\/setup\/|lib\/setup|simplelaunch/.test(src), f);
    }
});

test('the passphrase is in no committed file: the gate keeps a hash in a private file, tests use their own phrase', () => {
    const gate = fs.readFileSync(path.join(ROOT, 'lib', 'ocgate.js'), 'utf8');
    assert.match(gate, /\.config', 'ai-dashboard'/);
    assert.ok(!/passphrase\s*[:=]\s*['"][^'"]{6,}['"]/i.test(gate));
});
