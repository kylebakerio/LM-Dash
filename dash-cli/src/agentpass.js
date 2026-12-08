// `llama-cli agent-passphrase` (2026-12-02): the passphrase a new agent chat must start with (the dashboard's agent chats:
// docs/REMOTE-ACCESS-AND-AGENTS.md). Set on the machine itself, typed twice without echo; only a salted hash is kept (the
// dashboard's lib/ocgate.js), in the file the dashboard reads -- its dashboard.config.json "opencode": {"gateFile"}, else
// ~/.config/ai-dashboard/opencode-gate.json. No restart needed: the dashboard reads the file at each check.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const G = require('../../lib/ocgate.js');

export function gateFileFor({ dashDir = process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.join(HERE, '..', '..'), home = os.homedir() } = {}) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dashDir, 'dashboard.config.json'), 'utf8'));
    const f = c && c.opencode && typeof c.opencode.gateFile === 'string' && c.opencode.gateFile.trim();
    if (f) return f.replace(/^~(?=\/|$)/, home);
  } catch { /* no config: the default */ }
  return G.defaultFile(home);
}

// -> true when written. ask(prompt) reads one line without echo.
export async function setAgentPassphrase({ file = gateFileFor(), ask, out = (l) => console.log(l) }) {
  const a = await ask('agent chat passphrase: ');
  const b = await ask('again: ');
  if (!String(a || '').trim()) { out('empty: nothing changed'); return false; }
  if (a !== b) { out('the two entries differ: nothing changed'); return false; }
  for (const w of G.strengthWarnings(a)) out(`warning: ${w}`);
  G.setPassphrase(file, a);
  out(`saved (a salted hash only) to ${file}`);
  return true;
}

// One line from the terminal, not echoed. A pipe is refused: a passphrase piped in sits in a shell history.
export function askHidden(question) {
  return new Promise((resolve, reject) => {
    const t = process.stdin;
    if (!t.isTTY) { reject(new Error('run this in a terminal: the passphrase is typed, not piped')); return; }
    let s = '';
    process.stdout.write(question);
    t.setRawMode(true); t.resume(); t.setEncoding('utf8');
    const on = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { t.setRawMode(false); t.pause(); t.removeListener('data', on); process.stdout.write('\n'); resolve(s); return; }
        if (c === '\u0003') { t.setRawMode(false); process.stdout.write('\n'); process.exit(1); }
        if (c === '\u007f' || c === '\b') { s = s.slice(0, -1); continue; }
        s += c;
      }
    };
    t.on('data', on);
  });
}
