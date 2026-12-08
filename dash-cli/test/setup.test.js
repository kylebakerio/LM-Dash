// `llama-cli setup` (src/setup.js, 2026-12-02): the dashboard's set-up steps in the terminal -- driven here with scripted
// answers and a fake Cloudflare / Tailscale. Checks: what lands in the config and the secret files (mode 600), that a
// generated password is shown once and nothing else secret is ever printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSetup } from '../src/setup.js';

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clisetup-'));
  const dashDir = path.join(home, 'dashboard'); fs.mkdirSync(dashDir);
  fs.writeFileSync(path.join(dashDir, 'dashboard.config.json'), '{}');
  fs.mkdirSync(path.join(home, 'code'));
  return { home, dashDir, cfg: () => JSON.parse(fs.readFileSync(path.join(dashDir, 'dashboard.config.json'), 'utf8')) };
}
function io(answers, hidden) {
  const lines = [];
  return { lines, io: { ask: async () => answers.shift() ?? '', askHidden: async () => hidden.shift() ?? '', out: (l) => lines.push(l) } };
}
const checks = [];
const tailscale = { INSTALL_COMMAND: 'curl -fsSL https://tailscale.com/install.sh | sh', status: async () => ({ installed: true, running: true, dnsName: 'box.tail1.ts.net', ip: '100.64.0.9' }), dashboardUrl: (s, p) => `http://${s.dnsName}:${p}`, up: async () => ({ ok: true }),
  checkDashboard: async ({ url, password }) => { checks.push([url, !!password]); return { reachable: false, why: `no answer at ${url}: restart the dashboard so it listens on the tailnet, then check again` }; } };

test('first run: generated password (shown once), Tailscale, agent chats in ~/code with a passphrase', async () => {
  const w = world();
  const { lines, io: x } = io(['g', 't', 'y', '', 'a'], ['open sesame, test only.', 'open sesame, test only.']);
  await runSetup({ dashDir: w.dashDir, home: w.home, env: { PATH: '' }, io: x, tailscale, cloudflare: {} });
  const pw = fs.readFileSync(path.join(w.home, '.config', 'ai-dashboard', 'tunnel-password'), 'utf8');
  assert.equal(lines.filter((l) => l.includes(pw)).length, 1, 'shown exactly once');
  const c = w.cfg();
  assert.equal(c.listenHost, '0.0.0.0');
  assert.deepEqual(c.agentDirs, ['~/code']);
  assert.equal(c.opencode.permissions, 'allow');
  assert.ok(lines.some((l) => l.includes('http://box.tail1.ts.net:3000')));
  assert.deepEqual(checks.at(-1), ['http://box.tail1.ts.net:3000', true], 'it checks the tailnet address with the password');
  assert.deepEqual(w.cfg().allowedHosts, ['box.tail1.ts.net'], 'the tailnet name passes the Host check');
  assert.ok(lines.some((l) => /lmdash-cli setup --check/.test(l)), 'not answering yet: restart, then --check');
  const gate = path.join(w.home, '.config', 'ai-dashboard', 'opencode-gate.json');
  assert.equal(fs.statSync(gate).mode & 0o777, 0o600);
  assert.ok(!lines.join('\n').includes('sesame'), 'the passphrase is never printed');
});

test('Cloudflare (advanced, experimental: x): the token page, a dry run shown first, then applied on yes; the token never printed nor saved', async () => {
  const w = world();
  const TOKEN = 'cf-token-never-printed-42';
  const calls = [];
  const cloudflare = { tokenTemplateUrl: () => 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=x', PERMISSIONS: ['Zone > DNS: Edit'],
    apply: async (o) => { calls.push(o.dryRun); return { hostname: o.hostname, configFile: path.join(w.home, '.config', 'ai-dashboard', 'cloudflared', 'config.yml'), plan: ['create tunnel: lmdash-x'] }; } };
  const { lines, io: x } = io(['t', 'x', 'dash.example.dev', 'me@example.dev', 'y', 'n'], ['a typed password', 'a typed password', TOKEN]);
  await runSetup({ dashDir: w.dashDir, home: w.home, env: { PATH: '' }, io: x, tailscale, cloudflare });
  assert.deepEqual(calls, [true, false], 'dry run first, then the real one');
  assert.ok(lines.some((l) => l.includes('permissionGroupKeys')) && lines.some((l) => /create tunnel/.test(l)));
  const all = lines.join('\n') + JSON.stringify(w.cfg());
  assert.ok(!all.includes(TOKEN) && !all.includes('a typed password'));
  assert.equal(w.cfg().remoteAccess.url, 'https://dash.example.dev');
  assert.equal(w.cfg().remoteAccess.autoStart, true);
  assert.ok(lines.some((l) => /experimental: not yet tested against a real Cloudflare account/.test(l)));
});

test('the remote-access menu: Tailscale is the recommended path; Cloudflare is advanced, by the guide first', async () => {
  const w = world();
  const { lines, io: x } = io(['g', '', 'n'], []);
  await runSetup({ dashDir: w.dashDir, home: w.home, env: { PATH: '' }, io: x, tailscale, cloudflare: {} });
  const menu = lines.join('\n');
  assert.match(menu, /\(t\)ailscale[^\n]*recommended/);
  assert.match(menu, /Advanced[^\n]*own domain[^\n]*Cloudflare[^\n]*REMOTE-ACCESS-AND-AGENTS\.md/);
  assert.match(menu, /\(x\)[^\n]*experimental/);
});

test('remote access without a password is refused; "no" to agent chats turns them off', async () => {
  const w = world();
  const { lines, io: x } = io(['k', 't', 'n'], []);
  await runSetup({ dashDir: w.dashDir, home: w.home, env: { PATH: '' }, io: x, tailscale, cloudflare: {} });
  assert.ok(lines.some((l) => /password first/.test(l)));
  assert.equal(w.cfg().listenHost, undefined);
  assert.deepEqual(w.cfg().agentDirs, []);
});
