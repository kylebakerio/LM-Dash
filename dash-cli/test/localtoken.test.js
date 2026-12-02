// The dashboard's password from this machine's own file (2026-12-02: the dashboard asks for it on every interface now,
// not only while the tunnel runs): dash-cli sends ~/.config/ai-dashboard/tunnel-password (MC_TOKEN_FILE elsewhere) as
// its Bearer -- to a dashboard on this machine only, never to another host. --token / MC_TOKEN / config.token win.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localToken, defaultToken } from '../src/config.js';

test('localToken reads the file (trimmed); none -> null', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashcli-tok-'));
  assert.equal(localToken({ home, env: {} }), null);
  fs.mkdirSync(path.join(home, '.config', 'ai-dashboard'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'ai-dashboard', 'tunnel-password'), ' pw-123 \n');
  assert.equal(localToken({ home, env: {} }), 'pw-123');
  const other = path.join(home, 'elsewhere');
  fs.writeFileSync(other, 'pw-456');
  assert.equal(localToken({ home, env: { MC_TOKEN_FILE: other } }), 'pw-456');
});

test('defaultToken: the given one first; the local file only for a dashboard on this machine', () => {
  const cfg = { token: null, localToken: 'pw-local' };
  assert.equal(defaultToken('http://localhost:3000', cfg), 'pw-local');
  assert.equal(defaultToken('http://127.0.0.1:3000', cfg), 'pw-local');
  assert.equal(defaultToken('https://ai.example.dev', cfg), null, 'never sent to another host');
  assert.equal(defaultToken('http://localhost:3000', { token: 'pw-config', localToken: 'pw-local' }), 'pw-config');
});

// saveConfig (2026-12-02, the TUI's Simple / Advanced choice is kept in ~/.llama-cli/config.json): it writes the file's own
// keys plus the patch -- never what loadConfig derives (the dashboard password read from its file, defaults, fromFile).
test('saveConfig keeps the file\'s own keys and the patch; never the password from the token file; loadConfig says whether the file was there', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashcli-save-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const { saveConfig, loadConfig } = await import('../src/config.js');
    fs.mkdirSync(path.join(home, '.config', 'ai-dashboard'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'ai-dashboard', 'tunnel-password'), 'pw-secret');
    assert.equal((await loadConfig()).fromFile, false);
    fs.mkdirSync(path.join(home, '.llama-cli'), { recursive: true });
    fs.writeFileSync(path.join(home, '.llama-cli', 'config.json'), JSON.stringify({ opencode: { driver: '~/d.js' } }));
    assert.equal((await loadConfig()).fromFile, true);
    await saveConfig({ launchMode: 'simple' });
    const raw = fs.readFileSync(path.join(home, '.llama-cli', 'config.json'), 'utf8');
    assert.deepEqual(JSON.parse(raw), { opencode: { driver: '~/d.js' }, launchMode: 'simple' });
    assert.ok(!raw.includes('pw-secret'));
  } finally { process.env.HOME = prevHome; }
});
