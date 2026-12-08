// The core's page helpers this plugin's modules read as globals (2026-11-26, the page split): ModelName
// (ui/shared/modelname.js), Poll (poll.js) and CtxLabel (ctxlabel.js), classic scripts of the dashboard's that set them;
// and, optional, SafeMarkdown (safemd.js) with DOMPurify (vendor/purify.min.js) for transcript markdown.
//
//   - the dashboard's page loads them before any module (index.html): nothing to do here
//   - the public site serves them beside this folder (/ui/shared/, the public site's server.js), as a test's copy of the tree
//     has them (test/uicopy.js): loaded from there
//   - under Node in place (the server's imports of these modules, a test): from the dashboard, $LMDASH_DIR or $LLDASH_DIR (the
//     plugin's lib/core.js sets it when the dashboard loads the plugin), else the one this plugin's folder sits in
//     (<dashboard>/plugins/bench/ui/benchmarks/ -> <dashboard>/ui/shared/)
const NAMES = ['modelname', 'poll', 'ctxlabel'];
const loaded = () => !!(globalThis.ModelName && globalThis.Poll && globalThis.CtxLabel);

// Node by Node itself, not by a missing `window`: a test may give Node a DOM of its own
const NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node);

// The markdown sanitizer (2026-12-02): ui/shared/safemd.js and its second stage vendor/purify.min.js (DOMPurify). The
// dashboard's page loads both (index.html); the public site serves them beside this folder (/ui/shared/, /vendor/) and
// they are loaded here. Optional: a site that serves neither still works -- transcript.js then shows the text escaped.
if (!NODE && !globalThis.SafeMarkdown) {
    try { await import('../../vendor/purify.min.js'); } catch { /* not served: the allowlist alone */ }
    try { await import('../shared/safemd.js'); } catch { /* not served: escaped text */ }
}

if (!loaded()) {
    if (!NODE) {
        for (const n of NAMES) await import(`../shared/${n}.js`);
    } else {
        const { createRequire } = await import('node:module');
        const req = createRequire(import.meta.url);
        const path = req('path');
        const fs = req('fs');
        const here = path.dirname(req('url').fileURLToPath(import.meta.url));
        const envDir = process.env.LMDASH_DIR || process.env.LLDASH_DIR;
        const dirs = [envDir && path.join(envDir, 'ui', 'shared'),
                      path.join(here, '..', 'shared'),   // a copy of the tree with the helpers beside it (test/uicopy.js)
                      path.join(here, '..', '..', '..', '..', 'ui', 'shared')].filter(Boolean);
        const dir = dirs.find((d) => NAMES.every((n) => fs.existsSync(path.join(d, `${n}.js`))));
        if (!dir) throw new Error(`the dashboard's page helpers (ui/shared/${NAMES.join(', ')}.js) were not found: set LMDASH_DIR to the dashboard's folder`);
        for (const n of NAMES) req(path.join(dir, `${n}.js`));
    }
}
