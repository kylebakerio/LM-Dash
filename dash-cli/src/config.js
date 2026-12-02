import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Paths are computed at call time (not module load) so tests can point
// HOME at a temp dir.
export function configDir() {
  return path.join(os.homedir(), '.llama-cli');
}

const DEFAULTS = {
  server: 'http://localhost:3000',
  telemetryMs: 1000,
  token: null, // optional tunnel-gate password (prefer --token / MC_TOKEN)
};

// The dashboard's password from this machine's own file (2026-12-02: the dashboard asks for it on every interface, not
// only while its tunnel runs): ~/.config/ai-dashboard/tunnel-password (remoteAccess.passwordFile), MC_TOKEN_FILE to name
// another. null without one.
export function localToken({ home = os.homedir(), env = process.env } = {}) {
  const f = env.MC_TOKEN_FILE || path.join(home, '.config', 'ai-dashboard', 'tunnel-password');
  try { return fsSync.readFileSync(f, 'utf-8').trim() || null; } catch { return null; }
}

function isLoopback(u) {
  try { const h = new URL(String(u)).hostname.replace(/^\[|\]$/g, ''); return h === 'localhost' || h === '::1' || /^127\./.test(h); } catch { return false; }
}

// The token for a server: config.token, else the local file's -- for a dashboard on this machine only (the password is
// never sent to another host unasked). --token / MC_TOKEN are read before this (cli.js tokenFrom).
export function defaultToken(serverUrl, cfg) {
  if (cfg && cfg.token) return cfg.token;
  return cfg && cfg.localToken && isLoopback(serverUrl) ? cfg.localToken : null;
}

// `fromFile`: whether ~/.llama-cli/config.json was there (a user who has set dash-cli up; the Launch tab's default mode).
export async function loadConfig() {
  let cfg;
  try {
    const raw = await fs.readFile(path.join(configDir(), 'config.json'), 'utf-8');
    cfg = { ...DEFAULTS, ...JSON.parse(raw), fromFile: true };
  } catch {
    cfg = { ...DEFAULTS, fromFile: false };
  }
  cfg.localToken = localToken();
  return cfg;
}

// The file's own keys plus the patch: never the defaults or what loadConfig derives (the dashboard's password from its
// own file must not land in this one).
export async function saveConfig(patch) {
  let own = {};
  try { own = JSON.parse(await fs.readFile(path.join(configDir(), 'config.json'), 'utf-8')) || {}; } catch { own = {}; }
  const next = { ...own, ...patch };
  delete next.localToken;
  delete next.fromFile;
  await fs.mkdir(configDir(), { recursive: true });
  await fs.writeFile(path.join(configDir(), 'config.json'), JSON.stringify(next, null, 2));
  return next;
}
