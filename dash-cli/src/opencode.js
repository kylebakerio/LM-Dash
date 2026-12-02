// `llama-cli opencode [dir]` (2026-12-01, Kyle: "We need to have the 'opencode launcher' functionality built into our
// ll-dash cli tool"): opencode's own window on a model server, set up the way the lab runs it -- the 8 GB kit's
// llm-launch.py opencode step, for any engine LL-Dash launches. The config is lib/occonfig.js's (shared with the Chat's
// opencode runner and the dashboard's opencode chats); this file finds the server, the directory, and starts opencode.
//
// Which server: the dashboard's own running model (its port by server4.js's rule, its context from the server's /props,
// else the launch config), or one named with --port / --url. A server the dashboard did not start (`external`: often a
// benchmark lane's) is refused unless named. opencode runs HERE and talks to 127.0.0.1, so the dashboard must be this
// machine's (a CLI on the tunnel cannot launch opencode next to the model).
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const C = createRequire(import.meta.url)('../../lib/occonfig.js');

// the agent's optional files, as ~/.llama-cli/config.json "opencode" names them (nothing assumed: lib/occonfig.js)
export const agentPaths = (home, over) => C.agentPaths(home, over);

export function launchBase(home = os.homedir()) { return path.join(home, '.llama-cli', 'opencode', 'launches'); }
export function stateFile(home = os.homedir()) { return path.join(home, '.llama-cli', 'opencode', 'state.json'); }

async function readProps(port, fetchImpl) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return C.slotCtx(await res.json());
  } catch { return null; }
}

function engineOf(status) {
  const lc = (status && status.launchConfig) || {};
  if (lc.engine) return String(lc.engine);
  if (/queue-serve\.sh/.test(String(status && status.launchCommand))) return 'strata';
  return 'llama';
}

// -> { baseURL, port, ctx, ctxSource, model, engine }
export async function resolveTarget({ status, opts = {}, dashboardUrl = null, fetchImpl = globalThis.fetch }) {
  const want = opts.ctx != null ? parseInt(opts.ctx, 10) : null;
  if (opts.url || opts.port) {
    let baseURL, port;
    if (opts.url) {
      const u = new URL(String(opts.url));
      port = parseInt(u.port || (u.protocol === 'https:' ? '443' : '80'), 10);
      baseURL = String(opts.url).replace(/\/+$/, '').replace(/(\/v1)?$/, '/v1');
    } else {
      port = parseInt(opts.port, 10);
      if (!(port > 0)) throw new Error(`--port ${opts.port}: not a port`);
      baseURL = `http://127.0.0.1:${port}/v1`;
    }
    const fromProps = want ? null : (opts.url && !C.isLoopbackUrl(opts.url) ? null : await readProps(port, fetchImpl));
    const ctx = want || fromProps;
    if (!ctx) throw new Error('the server\'s context could not be read from its /props: pass --ctx <tokens>');
    return { baseURL, port, ctx, ctxSource: want ? '--ctx' : 'props', model: opts.url || `127.0.0.1:${port}`, engine: 'openai' };
  }
  if (dashboardUrl && !C.isLoopbackUrl(dashboardUrl)) throw new Error(`the dashboard (${dashboardUrl}) is not on this machine: opencode runs here and must reach the model on 127.0.0.1 -- run this on the model's machine, or name a server with --port / --url`);
  if (!status || status.state !== 'ready') {
    if (status && status.external) throw new Error(`a model server the dashboard did not start answers on :${status.external.port || 8080} (often a benchmark lane): name it with --port to use it anyway`);
    throw new Error(`no model is running (${(status && status.state) || 'dashboard unreachable'}): start one (llama-cli start <profile>), or name a server with --port`);
  }
  const port = C.ownServerPort(status.launchConfig, status.launchCommand);
  const fromProps = want ? null : await readProps(port, fetchImpl);
  const fromLaunch = C.ctxFromLaunch(status.launchConfig, status.launchCommand);
  const ctx = want || fromProps || fromLaunch;
  if (!ctx) throw new Error('the model server\'s context is unknown (no /props, none in the launch): pass --ctx <tokens>');
  return { baseURL: `http://127.0.0.1:${port}/v1`, port, ctx, ctxSource: want ? '--ctx' : fromProps ? 'props' : 'launch config', model: status.model || '', engine: engineOf(status) };
}

// One status envelope from the dashboard's /api/status stream (it sends the current state at once).
export function statusOnce(client, { timeoutMs = 5000, McClient }) {
  return new Promise((resolve) => {
    let done = false;
    const c = new McClient(client.baseUrl, { token: client.token, onEvent: (e) => { if (!done && e && e.state) { done = true; c.close(); resolve(e); } } });
    c.connect();
    setTimeout(() => { if (!done) { done = true; c.close(); resolve(null); } }, timeoutMs).unref?.();
  });
}

function isDir(d) { try { return fs.statSync(d).isDirectory(); } catch { return false; } }
function expand(d, home = os.homedir()) { return path.resolve(String(d).replace(/^~(?=\/|$)/, home)); }

// The directory: the argument, else asked (default: the cwd; a number picks a recent one). Not a terminal: the cwd.
export async function chooseDir({ dir, recent = [], ask, cwd = process.cwd() }) {
  if (dir) {
    const d = expand(dir);
    if (!isDir(d)) throw new Error(`${d} is not a directory`);
    return d;
  }
  if (!ask) return cwd;
  const list = recent.filter((r) => r !== cwd && isDir(r)).slice(0, 9);
  const menu = list.map((r, i) => `  ${i + 1}) ${r}`).join('\n');
  for (let tries = 1; ; tries++) {
    const a = String(await ask(`${menu ? `Recent directories:\n${menu}\n` : ''}Directory for opencode [${cwd}]: `)).trim();
    if (!a) return cwd;
    if (/^\d+$/.test(a) && list[parseInt(a, 10) - 1]) return list[parseInt(a, 10) - 1];
    const d = expand(a);
    if (isDir(d)) return d;
    if (tries >= 3) throw new Error(`${d} is not a directory`);
  }
}

export function launcherSettings(o = {}) {
  const s = {};
  for (const k of ['driver', 'prompt', 'sidebar', 'docs']) if (o[k] !== undefined) s[k] = !!o[k];
  if (o.think) s.thinking = o.think;
  if (o.permissions) s.permissions = o.permissions;
  if (o.reserved != null) s.reserved = parseInt(o.reserved, 10);
  if (o.window != null) s.window = parseInt(o.window, 10);
  if (o.agent) s.agent = o.agent;
  if (o.mode) s.mode = o.mode;   // the 8 GB kit's interaction modes (lib/occonfig.js; only with an interaction-mode plugin)
  return s;
}

export function opencodeVersion(bin) {
  try { return execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop(); } catch { return null; }
}

export function askLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => { rl.close(); resolve(a); });
  });
}

export function summaryLines(launch, target, dir, paths) {
  const s = launch.settings;
  const fmt = (n) => Number(n).toLocaleString('en-US');
  const window = s.window || target.ctx;
  const plug = [s.prompt ? `prompt ${C.promptLabel(paths)}` : null, s.driver ? C.driverLabel(paths) : null, s.docs ? 'offline docs' : null].filter(Boolean);
  return [
    `model    ${target.model || '(unknown)'} -- ${target.engine} on ${target.baseURL}`,
    `window   ${fmt(window)} tokens (${target.ctxSource}), output = window, compacts at ${fmt(window - s.reserved)}`,
    `setup    ${plug.join(' + ') || 'plain opencode'}${s.mode ? `; works ${s.mode}` : ''}; thinking ${s.thinking}; permissions ${s.permissions}; agent ${s.agent}`,
    `dir      ${dir}`,
    `config   ${path.join(launch.dir, 'opencode.json')}`,
  ];
}

// The whole launcher. deps are injectable for tests.
export async function runLauncher({ opts = {}, status = null, dashboardUrl = null, home = os.homedir(), paths = null, fetchImpl = globalThis.fetch,
  out = (l) => console.log(l), spawnImpl = spawn, ocVersion, env = process.env, ask = null, cwd = process.cwd() }) {
  const P = paths || C.agentPaths(home, {});
  const target = await resolveTarget({ status, opts, dashboardUrl, fetchImpl });
  const sf = stateFile(home);
  const dir = await chooseDir({ dir: opts.dir, recent: C.recentDirs(sf), ask, cwd });
  const bin = C.opencodeBin(P, env, home);
  const version = ocVersion !== undefined ? ocVersion : opencodeVersion(bin);
  const launch = C.prepareLaunch({ base: launchBase(home), target, settings: launcherSettings(opts), paths: P, mode: 'tui', ocVersion: version, env, extra: { dir } });
  C.rememberDir(sf, dir);
  for (const l of summaryLines(launch, target, dir, P)) out(l);
  const args = [dir, ...(opts.continue ? ['--continue'] : [])];
  if (opts.print) {
    out(`run      cd ${dir} && OPENCODE_CONFIG_CONTENT="$(cat ${path.join(launch.dir, 'opencode.json')})" OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX=${C.OUTPUT_TOKEN_MAX}`
      + `${launch.env.OPENCODE_TUI_CONFIG ? ` OPENCODE_TUI_CONFIG=${launch.env.OPENCODE_TUI_CONFIG}` : ''} ${bin} ${args.join(' ')}`);
    return { launch, target, dir, code: null };
  }
  const child = spawnImpl(bin, args, { cwd: dir, env: launch.env, stdio: 'inherit' });
  const code = await new Promise((resolve) => {
    child.on('exit', (c) => resolve(c));
    child.on('error', (err) => { out(`could not start opencode (${bin}): ${err.message}`); resolve(127); });
  });
  return { launch, target, dir, code };
}
