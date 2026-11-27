'use strict';
// The core's page modules against the static Tailwind build (moved here from test/models.test.js when that file went to
// the bench plugin, 2026-11-26). A guard: no core module under ui/ uses an arbitrary-value class today -- they were all
// the bench plugin's, and its own test checks them (against this same build and index.html's hand-written block).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('every arbitrary-value Tailwind class the UI uses actually exists in the CSS', () => {
    // vendor/tailwind.css is a STATIC build. Arbitrary-value utilities (max-w-[860px],
    // aspect-square, max-h-[380px]) are JIT-only, so they are simply absent and the class
    // silently does nothing -- the markup looks correct and the page ignores it. Three separate
    // attempts to stop the Models cards spanning an ultrawide failed that way before anyone
    // thought to check the stylesheet. index.html carries a hand-written block for these; this
    // test is what keeps it in sync with the markup.
    const root = path.join(__dirname, '..');
    const css = fs.readFileSync(path.join(root, 'vendor', 'tailwind.css'), 'utf-8')
        + fs.readFileSync(path.join(root, 'index.html'), 'utf-8');
    const used = new Set();
    const walk = (dir) => {
        for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, d.name);
            if (d.isDirectory()) { walk(p); continue; }
            if (!d.name.endsWith('.js')) continue;
            const src = fs.readFileSync(p, 'utf-8');
            for (const m of src.matchAll(/class="([^"]*)"/g)) {
                for (const tok of m[1].split(/\s+/)) {
                    // only the bracket utilities: everything else is in the vendor build already
                    if (/\[[^\]]+\]/.test(tok) && !tok.includes('${')) used.add(tok.replace(/^[a-z-]+:/, ''));
                }
            }
        }
    };
    walk(path.join(root, 'ui'));   // (a plugin's page modules: its own test, e.g. plugins/bench/test/models.test.js)
    const missing = [...used].filter((t) => !css.includes(t) && !css.includes(t.replace(/([[\]/.])/g, '\\$1')));
    assert.deepEqual(missing, [], `arbitrary-value classes with no CSS rule (add them to index.html): ${missing.join(', ')}`);
});
