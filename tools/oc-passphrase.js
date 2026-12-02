#!/usr/bin/env node
'use strict';
// Set the passphrase of the GUI's opencode chats (lib/ocgate.js): asked twice on this terminal (not echoed), kept only as
// a salted hash in ~/.config/ai-dashboard/opencode-gate.json (mode 600), or the file named by --file. Run it on the
// machine itself; the browser can never set it. No restart needed: every check reads the file.
//   node tools/oc-passphrase.js [--file <path>]
const G = require('../lib/ocgate.js');

function ask(question) {
    return new Promise((resolve) => {
        const t = process.stdin;
        if (!t.isTTY) { console.error('run this in a terminal (the passphrase is read without echo)'); process.exit(1); }
        let s = '';
        process.stdout.write(question);
        t.setRawMode(true); t.resume(); t.setEncoding('utf8');
        const on = (ch) => {
            if (ch === '\r' || ch === '\n') { t.setRawMode(false); t.pause(); t.removeListener('data', on); process.stdout.write('\n'); resolve(s); return; }
            if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); }
            if (ch === '\u007f' || ch === '\b') { s = s.slice(0, -1); return; }
            s += ch;
        };
        t.on('data', on);
    });
}

(async () => {
    const i = process.argv.indexOf('--file');
    const file = i > 0 ? process.argv[i + 1] : G.defaultFile();
    const a = await ask('opencode chat passphrase: ');
    const b = await ask('again: ');
    if (a !== b) { console.error('they differ; nothing changed'); process.exit(1); }
    // a weak phrase is said, not refused: the owner chooses (the gate's backoff slows guessing either way)
    for (const w of G.strengthWarnings(a)) console.warn(`warning: ${w}`);
    try { G.setPassphrase(file, a); } catch (e) { console.error(e.message); process.exit(1); }
    console.log(`saved (salted hash only) to ${file}`);
})();
