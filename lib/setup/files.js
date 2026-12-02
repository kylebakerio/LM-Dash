'use strict';
// The setup wizard's files (2026-12-02, Kyle: "a script that does it with prompts ... ideally, from within the gui"):
// the owner's config (dashboard.config.json, merged key by key, a backup kept the first time, written atomically) and
// the secrets beside it (mode 600 in a mode-700 folder, never in the repo, never printed). Nothing here logs a value.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function privateDir(home = os.homedir()) { return path.join(home, '.config', 'ai-dashboard'); }
function passwordFile(home = os.homedir()) { return path.join(privateDir(home), 'tunnel-password'); }
function stateFile(home = os.homedir()) { return path.join(privateDir(home), 'setup-state.json'); }

function writeSecret(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, String(text), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
}

function readJson(file, dflt = {}) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; } }

// Keys a config patch may never carry: a secret belongs in its own mode-600 file, the config names the file.
const SECRET_KEY = /(password|passphrase|token|secret|apikey|api_key)$/i;   // passwordFile / gateFile name files: fine
function assertNoSecrets(obj, where = 'config') {
    for (const [k, v] of Object.entries(obj || {})) {
        if (SECRET_KEY.test(k)) throw new Error(`${where}.${k}: a secret never goes into the config (it names a file instead)`);
        if (v && typeof v === 'object' && !Array.isArray(v)) assertNoSecrets(v, `${where}.${k}`);
    }
}

// Merge `patch` into <dashDir>/dashboard.config.json: top-level keys replaced, remoteAccess / opencode merged one level
// down (null removes a key). A backup of the first version is kept beside it (dashboard.config.json.bak-setup).
function updateConfig(dashDir, patch) {
    assertNoSecrets(patch);
    const file = path.join(dashDir, 'dashboard.config.json');
    const cur = readJson(file, {});
    if (fs.existsSync(file) && !fs.existsSync(file + '.bak-setup')) fs.copyFileSync(file, file + '.bak-setup');
    const next = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
        if (v === null) { delete next[k]; continue; }
        if ((k === 'remoteAccess' || k === 'opencode') && v && typeof v === 'object' && !Array.isArray(v)) {
            const m = { ...(cur[k] && typeof cur[k] === 'object' ? cur[k] : {}) };
            for (const [kk, vv] of Object.entries(v)) { if (vv === null) delete m[kk]; else m[kk] = vv; }
            next[k] = m;
        } else next[k] = v;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return next;
}

// A dashboard password: four groups of five letters and digits (~100 bits), easy to read back once.
function generatePassword() {
    const A = 'abcdefghijkmnpqrstuvwxyz23456789';
    const b = crypto.randomBytes(20);
    let s = '';
    for (let i = 0; i < 20; i++) { s += A[b[i] % A.length]; if (i % 5 === 4 && i < 19) s += '-'; }
    return s;
}

module.exports = { privateDir, passwordFile, stateFile, writeSecret, readJson, updateConfig, assertNoSecrets, generatePassword };
