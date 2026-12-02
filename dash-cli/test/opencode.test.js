// `llama-cli opencode [dir]` (src/opencode.js, 2026-12-01): opencode's own window on the model server the dashboard runs
// (or one named by --port / --url), with the lab's config (lib/occonfig.js). Fake status, fake /props, fake spawn: nothing
// starts and no model server is asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { resolveTarget, chooseDir, runLauncher, launcherSettings } from '../src/opencode.js';

const C = createRequire(import.meta.url)('../../lib/occonfig.js');

function labHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashcli-oc-'));
  const p = C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/p.md', sidebar: '~/plug/driver-tui.tsx', driverVersion: '0.4.4-cb2' });
  const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  put(p.driver, '// opencode-task-driver 0.4.4-cb2 -- built\n');
  put(p.systemPromptPlugin, '//\n');
  put(p.prompt, 'You are a coding agent.\n');
  put(p.sidebar, '//\n');
  return { home, p };
}
const READY = { state: 'ready', model: '/m/Qwen-27B.gguf', launchCommand: '/x/llama-server -m /m/Qwen-27B.gguf -c 65536 --port 8123', launchConfig: { ctx: 65536 }, external: null };
const props = (n) => async (url) => {
  assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/props$/);
  return { ok: true, json: async () => ({ default_generation_settings: { n_ctx: n } }) };
};

test('resolveTarget: the dashboard\'s running server -- its port, model, and the per-slot context from /props', async () => {
  const t = await resolveTarget({ status: READY, opts: {}, dashboardUrl: 'http://localhost:3000', fetchImpl: props(65536) });
  assert.equal(t.port, 8123);
  assert.equal(t.baseURL, 'http://127.0.0.1:8123/v1');
  assert.equal(t.ctx, 65536);
  assert.equal(t.ctxSource, 'props');
  assert.equal(t.model, '/m/Qwen-27B.gguf');
});

test('resolveTarget: /props unreadable -> the launch config\'s context; --ctx wins over both', async () => {
  const down = async () => { throw new Error('ECONNREFUSED'); };
  const t = await resolveTarget({ status: READY, opts: {}, dashboardUrl: 'http://localhost:3000', fetchImpl: down });
  assert.equal(t.ctx, 65536);
  assert.equal(t.ctxSource, 'launch config');
  const t2 = await resolveTarget({ status: READY, opts: { ctx: '32768' }, dashboardUrl: 'http://localhost:3000', fetchImpl: down });
  assert.equal(t2.ctx, 32768);
});

test('resolveTarget refuses: no model running; a server the dashboard did not start (often a benchmark lane); a remote dashboard', async () => {
  await assert.rejects(resolveTarget({ status: { state: 'stopped' }, opts: {}, dashboardUrl: 'http://localhost:3000', fetchImpl: props(1) }), /no model is running/);
  await assert.rejects(resolveTarget({ status: { state: 'stopped', external: { port: 8080 } }, opts: {}, dashboardUrl: 'http://localhost:3000', fetchImpl: props(1) }), /did not start.*--port/);
  await assert.rejects(resolveTarget({ status: READY, opts: {}, dashboardUrl: 'https://ai.example.dev', fetchImpl: props(1) }), /this machine/);
});

test('resolveTarget: --port / --url name a server directly (no dashboard needed)', async () => {
  const t = await resolveTarget({ status: null, opts: { port: '18555' }, fetchImpl: props(8192) });
  assert.equal(t.baseURL, 'http://127.0.0.1:18555/v1');
  assert.equal(t.ctx, 8192);
  const u = await resolveTarget({ status: null, opts: { url: 'http://127.0.0.1:9000', ctx: '4096' }, fetchImpl: props(1) });
  assert.equal(u.baseURL, 'http://127.0.0.1:9000/v1');
  assert.equal(u.ctx, 4096);
});

test('chooseDir: an argument wins; otherwise ask with the cwd as default and the recent dirs by number', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ocdir-'));
  assert.equal(await chooseDir({ dir: d, recent: [], ask: null, cwd: '/' }), d);
  await assert.rejects(chooseDir({ dir: path.join(d, 'nope'), recent: [], ask: null, cwd: '/' }), /not a directory/);
  const asked = [];
  const ask = async (q) => { asked.push(q); return ''; };
  assert.equal(await chooseDir({ dir: null, recent: [d], ask, cwd: os.tmpdir() }), os.tmpdir(), 'Enter: the cwd');
  assert.match(asked[0], new RegExp(`1\\) ${d}`));
  assert.equal(await chooseDir({ dir: null, recent: [d, '/tmp'], ask: async () => '2', cwd: '/' }), '/tmp');
  await assert.rejects(chooseDir({ dir: null, recent: [], ask: async () => '/no/such/dir', cwd: '/' }), /not a directory/);
  assert.equal(await chooseDir({ dir: null, recent: [], ask: null, cwd: d }), d, 'not a terminal: the cwd');
});

test('launcherSettings maps the flags', () => {
  assert.deepEqual(launcherSettings({ driver: false, prompt: true, sidebar: false, docs: true, think: 'low', permissions: 'ask', reserved: '16384', window: '60000', agent: 'plan' }),
    { driver: false, prompt: true, sidebar: false, docs: true, thinking: 'low', permissions: 'ask', reserved: 16384, window: 60000, agent: 'plan' });
});

test('runLauncher --print writes the per-launch dir and prints the command; nothing starts', async () => {
  const { home, p } = labHome();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ocwork-'));
  const lines = [];
  const spawned = [];
  const r = await runLauncher({
    opts: { dir: work, print: true, think: 'medium' }, status: READY, dashboardUrl: 'http://localhost:3000',
    home, paths: p, fetchImpl: props(65536), out: (l) => lines.push(l), spawnImpl: (...a) => spawned.push(a), ocVersion: '1.18.34', env: { PATH: '/bin' },
  });
  assert.equal(spawned.length, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(r.launch.dir, 'opencode.json'), 'utf8'));
  assert.equal(cfg.provider.lldash.options.baseURL, 'http://127.0.0.1:8123/v1');
  assert.deepEqual(cfg.provider.lldash.models['lldash-64k'].limit, { context: 65536, input: 65536, output: 65536 });
  assert.equal(cfg.plugin.length, 2);
  const text = lines.join('\n');
  assert.match(text, /compacts at 43,008/);
  assert.match(text, /task driver 0\.4\.4-cb2/);
  assert.match(text, /prompt p\b/);
  assert.match(text, /OPENCODE_CONFIG_CONTENT=.*opencode\.json/);
  assert.deepEqual(C.recentDirs(path.join(home, '.llama-cli', 'opencode', 'state.json')), [work]);
});

test('runLauncher starts opencode in the directory with the launch env and waits for it', async () => {
  const { home, p } = labHome();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ocwork-'));
  const spawned = [];
  const spawnImpl = (bin, args, o) => {
    spawned.push({ bin, args, o });
    return { on: (ev, f) => { if (ev === 'exit') setTimeout(() => f(0), 5); } };
  };
  const r = await runLauncher({ opts: { dir: work, continue: true }, status: READY, dashboardUrl: 'http://localhost:3000', home, paths: { ...p, bin: '/x/opencode' }, fetchImpl: props(65536), out: () => {}, spawnImpl, ocVersion: '1.18.34', env: { PATH: '/bin' } });
  assert.equal(r.code, 0);
  assert.equal(spawned[0].bin, '/x/opencode');
  assert.deepEqual(spawned[0].args, [work, '--continue']);
  assert.equal(spawned[0].o.cwd, work);
  assert.equal(spawned[0].o.stdio, 'inherit');
  assert.equal(spawned[0].o.env.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX, '1048576');
  assert.ok(JSON.parse(spawned[0].o.env.OPENCODE_CONFIG_CONTENT).plugin);
});

test('runLauncher refuses before anything starts when the driver build is not the configured version', async () => {
  const { home, p } = labHome();
  fs.writeFileSync(p.driver, '// opencode-task-driver 0.4.3-2 -- built\n');
  await assert.rejects(runLauncher({ opts: { dir: home, print: true }, status: READY, dashboardUrl: 'http://localhost:3000', home, paths: p, fetchImpl: props(65536), out: () => {}, env: {} }), /not 0\.4\.4-cb2/);
});

test('nothing configured: plain opencode (no driver, prompt or sidebar), and nothing refused', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashcli-oc-plain-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ocwork-'));
  const lines = [];
  const r = await runLauncher({ opts: { dir: work, print: true }, status: READY, dashboardUrl: 'http://localhost:3000', home, paths: C.agentPaths(home, {}), fetchImpl: props(65536), out: (l) => lines.push(l), env: {} });
  assert.ok(!r.launch.config.plugin);
  assert.match(lines.join('\n'), /plain opencode/);
});

test('launcherSettings: a flag not given is left to what is configured (commander gives undefined)', () => {
  assert.deepEqual(launcherSettings({}), {});
  assert.deepEqual(launcherSettings({ driver: true }), { driver: true });
});
