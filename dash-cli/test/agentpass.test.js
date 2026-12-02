// `llama-cli agent-passphrase` (2026-12-02): set the passphrase of the dashboard's agent chats on this machine, typed twice
// without echo, kept as a salted hash only (the dashboard's lib/ocgate.js), in the file the dashboard reads
// (dashboard.config.json "opencode": {"gateFile"}, else ~/.config/ai-dashboard/opencode-gate.json). Not from a pipe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setAgentPassphrase, gateFileFor } from '../src/agentpass.js';

test('typed twice, kept as a hash in a mode-600 file; warnings for a weak phrase, but it is kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpass-'));
  const file = path.join(dir, 'g', 'gate.json');
  const answers = ['short phrase', 'short phrase'];
  const out = [];
  const r = await setAgentPassphrase({ file, ask: async () => answers.shift(), out: (l) => out.push(l) });
  assert.equal(r, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('short phrase'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(out.some((l) => /warning: .*short/.test(l)));
  assert.ok(out.some((l) => l.includes(file)));
});

test('the two entries differ, or an empty one: nothing written', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpass-'));
  const file = path.join(dir, 'gate.json');
  const a = ['one thing', 'another'];
  assert.equal(await setAgentPassphrase({ file, ask: async () => a.shift(), out: () => {} }), false);
  const b = ['', ''];
  assert.equal(await setAgentPassphrase({ file, ask: async () => b.shift(), out: () => {} }), false);
  assert.equal(fs.existsSync(file), false);
});

test('the file the dashboard reads: its config\'s opencode.gateFile, else ~/.config/ai-dashboard/opencode-gate.json', () => {
  const dash = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpass-dash-'));
  assert.equal(gateFileFor({ dashDir: dash, home: '/home/u' }), '/home/u/.config/ai-dashboard/opencode-gate.json');
  fs.writeFileSync(path.join(dash, 'dashboard.config.json'), JSON.stringify({ opencode: { gateFile: '~/secret/gate.json' } }));
  assert.equal(gateFileFor({ dashDir: dash, home: '/home/u' }), '/home/u/secret/gate.json');
});
