'use strict';
// No browser dialogs (Kyle: no alert/confirm; 12-09 a raw confirm() -- "Card busy ... Launch anyway? The running benchmark
// will lose its card" -- blocked his phone at 2:16 AM). Every question is ui/shared/uiconfirm.js's in-page one, and a
// launch the chat asks for never forces a busy card (the Lab manager's local model takes one through the take-over).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function files(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!['node_modules', 'test', 'vendor', '.git'].includes(e.name)) files(p, out); } else if (/\.js$/.test(e.name) && !/\.bak/.test(e.name)) out.push(p);
    }
    return out;
}

test('the dashboard\'s page code calls no browser confirm() or alert()', () => {
    const page = [path.join(ROOT, 'script.js'), ...files(path.join(ROOT, 'ui')), ...files(path.join(ROOT, 'plugins'))].filter((f) => !/\/lib\/|\/routes\//.test(f));
    const hits = [];
    for (const f of page) {
        fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
            const code = l.replace(/\/\/.*$/, '');
            if (/(^|[^.\w])(window\.)?(confirm|alert)\(/.test(code)) hits.push(`${path.relative(ROOT, f)}:${i + 1}: ${l.trim().slice(0, 100)}`);
        });
    }
    assert.deepStrictEqual(hits, []);
});

test('a chat launch never forces a busy card; the Lab manager\'s "Load it now" goes to the take-over route', () => {
    const s = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    assert.match(s, /if \(fromChat && !keptOnly\) return \{ ok: false, status: 409/);
    const oc = fs.readFileSync(path.join(ROOT, 'ui', 'occhat', 'index.js'), 'utf8');
    assert.match(oc, /api\('POST', '\/api\/lab-manager\/local', \{\}\)/);
    assert.match(oc, /startProfileAs\(name, null, \{ fromChat: true \}\)/);
});
