// Plugin commands (src/plugincli.js, 2026-11-26): dash-cli lists the commands the plugins' plugin.json `cli` declares,
// found as the dashboard finds its plugins, and runs one by loading its module from the plugin's folder. Without the
// plugin a command is unknown, said plainly. The hello fixture (test/fixtures/plugins/hello) declares `hi`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pluginCommands, BUILTIN } from '../src/plugincli.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DASH = path.join(HERE, '..', '..');
const HELLO = path.join(DASH, 'test', 'fixtures', 'plugins', 'hello');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'plugincli-home-'));   // no user config read
// a checkout of its own: this one's lib/ and a dashboard.config.json naming no plugins, so the machine's own config
// (an install that lists the bench plugin) does not decide what these tests see
const CHECKOUT = fs.mkdtempSync(path.join(os.tmpdir(), 'plugincli-dash-'));
fs.symlinkSync(path.join(DASH, 'lib'), path.join(CHECKOUT, 'lib'));
fs.writeFileSync(path.join(CHECKOUT, 'dashboard.config.json'), '{}');
const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(HERE, '..', 'cli.js'), ...args],
  { encoding: 'utf8', input: '', timeout: 30000, env: { PATH: process.env.PATH, HOME, LMDASH_DIR: CHECKOUT, ...env } });

test('pluginCommands: the plugins\' declared commands, found as the dashboard finds them (config, then LMDASH_PLUGINS)', () => {
  const cmds = pluginCommands({ dashDir: CHECKOUT, env: { LMDASH_PLUGINS: HELLO } });
  assert.deepEqual(cmds.map((c) => [c.plugin, c.name, c.description]), [['hello', 'hi', 'say hi to the server']]);
  assert.equal(cmds[0].module, path.join(HELLO, 'cli', 'hi.mjs'));
  assert.deepEqual(pluginCommands({ dashDir: CHECKOUT, env: {} }), [], 'not listed, not there');
  assert.deepEqual(pluginCommands({ dashDir: fs.mkdtempSync(path.join(os.tmpdir(), 'no-checkout-')), env: { LMDASH_PLUGINS: HELLO } }), [], 'no LM-Dash checkout: none');
  // the name before LM-Dash (2026-12-08) still works
  assert.deepEqual(pluginCommands({ dashDir: CHECKOUT, env: { LLDASH_PLUGINS: HELLO } }).map((c) => c.name), ['hi'], 'LLDASH_PLUGINS: the old name');
});

test('pluginCommands: a plugin command named like one of dash-cli\'s own is left out, with the reason', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-stop-'));
  fs.writeFileSync(path.join(d, 'x.mjs'), 'export function run() {}');
  fs.writeFileSync(path.join(d, 'plugin.json'), JSON.stringify({ name: 'grabby', coreApi: 1, main: 'index.js', cli: { stop: { module: 'x.mjs' } } }));
  const warnings = [];
  assert.deepEqual(pluginCommands({ dashDir: CHECKOUT, env: { LMDASH_PLUGINS: d }, warnings }), []);
  assert.match(warnings.join('\n'), /grabby: CLI command stop is dash-cli's own/);
  assert.ok(BUILTIN.includes('stop'));
});

test('llama-cli <plugin command> loads its module and runs it with the server and dash-cli\'s chalk', () => {
  const r = cli(['hi', '--server', 'http://lab.example:3000', '--token', 'pw'], { LMDASH_PLUGINS: HELLO });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'hi from http://lab.example:3000 (with a token)\n');
});

test('llama-cli help lists a plugin\'s command only when the plugin is there', () => {
  const on = cli(['help'], { LMDASH_PLUGINS: HELLO });
  assert.equal(on.status, 0);
  assert.match(on.stdout, /hi \[options\]\s+say hi to the server \(plugin: hello\)/);
  const off = cli(['help']);
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.stdout, /\(plugin: /);
});

test('without the plugin, its command is an unknown command, said plainly (no stack trace, no TUI)', () => {
  const r = cli(['watch-run']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^llama-cli: unknown command 'watch-run'\. Commands: models, profile, tunnel, start, stop, opencode, launch, agent-passphrase, setup\. Plugins add more/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  assert.equal(r.stdout, '');
});
