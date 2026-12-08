#!/usr/bin/env node
import { Command } from 'commander';
import React from 'react';
import { render } from 'ink';
import readline from 'node:readline';
import { loadConfig, saveConfig, defaultToken } from './src/config.js';
import { McClient } from './src/client.js';
import { createAppStore } from './src/state.js';
import App from './src/app.js';
import { listProfileState, saveProfile, deleteProfile } from './src/profiles.js';
import { profileTag } from './src/launchconfig.js';
import { isStrataConfig, profileModelLabel, profileListRows } from './src/launchplan.js';
import { normalizeTopology } from './src/topology.js';
import { portFromCommand, modelName, isLaunchableModel } from './src/format.js';
import { startProfile, stopServer } from './src/startstop.js';
import { pluginCommands, runCommand, BUILTIN } from './src/plugincli.js';
import { runLauncher, statusOnce, askLine } from './src/opencode.js';
import { localKit, cliAgentPaths, cliAgent, defaultLaunchMode, runLaunchCommand, opencodeThenStop } from './src/simplelaunch.js';
import { setAgentPassphrase, askHidden, gateFileFor } from './src/agentpass.js';
import { runSetup, undoCloudflare, checkTailscale } from './src/setup.js';
import chalk from 'chalk';

// The TUI runs in the terminal's alternate screen buffer (like vim/btop) --
// the mouse-click feature (src/mouse.js) needs the app to own a fixed,
// scroll-stable coordinate space (row 1 = the app's own first row) to map
// click coordinates to on-screen tabs/fields; Ink's normal inline rendering
// starts wherever the cursor happens to be and drifts with scroll position,
// which a click can't reliably account for. Normal terminal scrollback is
// unaffected -- it's exactly as it was before this session, restored the
// moment the alternate buffer is left.
const ALT_SCREEN_ENTER = '\x1b[?1049h';
const ALT_SCREEN_EXIT = '\x1b[?1049l';
let altScreenActive = false;
function enterAltScreen() { if (!altScreenActive) { altScreenActive = true; process.stdout.write(ALT_SCREEN_ENTER); } }
function exitAltScreen() { if (altScreenActive) { altScreenActive = false; process.stdout.write(ALT_SCREEN_EXIT); } }
// Crash-safety net: 'exit' handlers only get synchronous work, which a
// single escape-code write is.
process.on('exit', exitAltScreen);

const program = new Command();
program
  .name('llama-cli')
  .description('btop-style terminal UI for LM-Dash (llama.cpp dashboard)')
  .version('2.0.0');

// Token (tunnel-gate password) resolution: --token > MC_TOKEN > config.
function tokenFrom(argv) {
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--token') return argv[i + 1];
    if (a.startsWith('--token=')) return a.slice('--token='.length);
  }
  return process.env.MC_TOKEN || null;
}

// Masked password prompt on the TTY (runs BEFORE the ink TUI starts, so
// raw-mode stdin is safe). Returns null on Ctrl-C/empty/EOF. Prints * per
// character; the password itself is never echoed.
function promptPassword(question) {
  return new Promise((resolve) => {
    const t = process.stdin;
    if (!t.isTTY) {
      const rl = readline.createInterface({ input: process.stdin });
      rl.question(`${question} (unmasked -- not a TTY): `, (ans) => {
        rl.close();
        resolve(ans.trim() || null);
      });
      return;
    }
    const wasRaw = t.isRaw;
    let pw = '';
    const cleanup = () => {
      t.setRawMode(wasRaw);
      t.removeListener('data', onKey);
      t.pause();
    };
    const onKey = (buf) => {
      const s = buf.toString();
      if (s === '\r' || s === '\n') { cleanup(); process.stdout.write('\n'); resolve(pw || null); return; }
      if (s === '\u0003') { cleanup(); process.stdout.write('\n'); resolve(null); return; }
      if (s === '\u007f' || s === '\b') {
        if (pw.length) { pw = pw.slice(0, -1); process.stdout.write('\b \b'); }
        return;
      }
      if (s.length === 1 && s >= ' ') { pw += s; process.stdout.write('*'); }
    };
    process.stdout.write(question);
    t.setRawMode(true);
    t.resume();
    t.on('data', onKey);
  });
}

// Probe the tunnel gate. Returns 'open' (no gate), 'locked' (gate active,
// token missing/wrong), or the error message on a dead server.
async function probeGate(client) {
  try {
    await client.getJson('/api/tunnel');
    return 'open';
  } catch (err) {
    if (err.status === 401 || err.authRequired) return 'locked';
    return err.message;
  }
}

program
  .command('models')
  .description('List GGUF models (via the dashboard API)')
  .option('--all', 'also list mmproj files, draft heads and other non-model .gguf files', false)
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (opts) => {
    const cfg = await loadConfig();
    const client = new McClient(opts.server || cfg.server, {
      token: opts.token || tokenFrom(process.argv) || defaultToken(opts.server || cfg.server, cfg),
    });
    try {
      const all = await client.getJson('/api/models');
      // models only unless --all (mmproj files, draft heads, template carriers are listed too)
      const models = opts.all ? all : all.filter(isLaunchableModel);
      console.table(models.map((m) => ({ name: modelName(m.name), size: m.size + ' GB', ...(opts.all ? { kind: m.kind || '-' } : {}), source: m.source, path: m.path })));
    } catch (err) {
      console.error(`Failed: ${err.message} (is the dashboard running?)`);
      process.exit(1);
    }
  });

const profileCmd = program.command('profile').description('Manage launch profiles (shared with the web dashboard, stored server-side)');

async function profileClient(opts) {
  const cfg = await loadConfig();
  return new McClient(opts.server || process.env.MC_SERVER || cfg.server, {
    token: opts.token || tokenFrom(process.argv) || defaultToken(opts.server || process.env.MC_SERVER || cfg.server, cfg),
  });
}

profileCmd
  .command('list')
  .description('List saved profiles')
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (opts) => {
    let state;
    try {
      state = await listProfileState(await profileClient(opts));
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
    if (state.entries.length === 0) {
      console.log('No profiles found. Save one from Launch mode (p in the config editor) or:');
      console.log('  llama-cli profile save <name> -m <model.gguf> [-a "--ctx 8192 --ngl 99"]');
      return;
    }
    // Same order as the TUI's list: the profiles this machine can run first
    // (most recently used first), then the ones it can't, with the server's
    // reason. A server that sends no availability lists them all as before.
    const topology = normalizeTopology(state.topology);
    const rows = profileListRows(state.entries, { availability: state.availability, topology });
    if (topology) console.log(`machine: ${topology.signature}`);
    const HERE = { ready: 'yes', moved: 'yes (ids moved)', substitute: 'stand-in card', unavailable: 'no' };
    console.table(rows.map(({ name, config: p, avail, cards }) => {
      const type = profileTag(p);
      return {
        name,
        type,
        ...(state.availability ? { 'runs here': HERE[avail.status] } : {}),
        // where the launch sits (the server's placement text), or why it can't run here
        placement: cards,
        transport: type === 'RPC' && p.transport ? p.transport : '-',
        // a Strata-engine profile has a base config file instead of a model/build
        model: isStrataConfig(p) ? profileModelLabel(p) : (p.modelPath ? modelName(p.modelPath) : '-'),
        build: isStrataConfig(p) ? 'strata' : (p.build || '-'),
        ctx: p.ctx != null ? p.ctx : '-',
        ngl: p.ngl != null ? p.ngl : '-',
        args: p.argString || '-',
      };
    }));
  });

profileCmd
  .command('save <name>')
  .description('Save a minimal profile (full config editing happens in Launch mode)')
  .requiredOption('-m, --model <path>', 'Path to GGUF model')
  .option('-a, --args <string>', 'Raw launch args', '')
  .option('-c, --ctx <n>', 'Context size')
  .option('-g, --ngl <n>', 'Layers on GPU')
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (name, opts) => {
    try {
      await saveProfile(await profileClient(opts), name, {
        modelPath: opts.model,
        argString: opts.args,
        ctx: opts.ctx != null ? Number(opts.ctx) : undefined,
        ngl: opts.ngl != null ? Number(opts.ngl) : undefined,
      });
      console.log(`Saved profile "${name}"`);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

profileCmd
  .command('delete <name>')
  .description('Delete a profile')
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (name, opts) => {
    try {
      await deleteProfile(await profileClient(opts), name);
      console.log(`Deleted profile "${name}"`);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// Plugin commands (plugin.json `cli`): the bench plugin's `watch-run` -- the running benchmark's conversation, printed as
// it streams -- and any other installed plugin's. Each is loaded from its plugin's folder when it runs (src/plugincli.js).
const pluginWarnings = [];
const PLUGIN_COMMANDS = pluginCommands({ warnings: pluginWarnings });
for (const c of PLUGIN_COMMANDS) {
  program
    .command(c.name)
    .description(`${c.description || `the ${c.plugin} plugin's command`} (plugin: ${c.plugin})`)
    .option('-s, --server <url>', 'Dashboard URL', null)
    .option('--token <pw>', 'Tunnel-gate password', null)
    .action(async (opts) => {
      const cfg = await loadConfig();
      try {
        await runCommand(c, { server: opts.server || process.env.MC_SERVER || cfg.server, token: opts.token || tokenFrom(process.argv) || defaultToken(opts.server || process.env.MC_SERVER || cfg.server, cfg),
          out: process.stdout, err: process.stderr, fetch: globalThis.fetch, chalk });
      } catch (err) {
        console.error(`Failed: ${err.message}`);
        process.exit(1);
      }
    });
}

// tunnel -- inspect/stop the Cloudflare quick tunnel from a REMOTE machine.
// This is the escape hatch: if you start the tunnel and then can't reach the
// dashboard locally, `llama-cli tunnel stop -s <url> --token <pw>` from here
// drops the tunnel (and, on a dashboard without remoteAccess.passwordFile, the password gate: with one, the password is
// asked on every interface whether or not the tunnel runs -- 2026-12-02).
const tunnelCmd = program.command('tunnel').description('Inspect or stop the Cloudflare quick tunnel (remote-safe)');

tunnelCmd
  .command('status')
  .description('Show whether the tunnel is up and its URL')
  .option('-s, --server <url>', 'Dashboard URL (or the tunnel URL)', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (opts) => {
    const cfg = await loadConfig();
    const client = new McClient(opts.server || process.env.MC_SERVER || cfg.server, {
      token: opts.token || tokenFrom(process.argv) || defaultToken(opts.server || process.env.MC_SERVER || cfg.server, cfg),
    });
    try {
      const st = await client.getJson('/api/tunnel');
      if (st.active) console.log(`tunnel: UP\n  url: ${st.url}`);
      else if (st.starting) console.log('tunnel: starting… (waiting for cloudflared)');
      else console.log('tunnel: down (no gate active)');
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

tunnelCmd
  .command('stop')
  .description('Stop the tunnel (the password stays required where a password file is set)')
  .option('-s, --server <url>', 'Dashboard URL (or the tunnel URL)', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (opts) => {
    const cfg = await loadConfig();
    const client = new McClient(opts.server || process.env.MC_SERVER || cfg.server, {
      token: opts.token || tokenFrom(process.argv) || defaultToken(opts.server || process.env.MC_SERVER || cfg.server, cfg),
    });
    try {
      await client.postJson('/api/tunnel', { action: 'stop' });
      console.log('tunnel stopped (with a password file the dashboard still asks for the password, on every interface)');
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// start / stop (2026-11-24): launch a saved profile without the TUI -- the same request Launch mode sends -- and wait
// until the model is ready (or say why it is not). `stop` stops the dashboard's model server.
program
  .command('start <profile>')
  .description('Launch a saved profile (exact name, or a unique prefix) and wait until the model is ready')
  .option('--force', 'start even if a benchmark job holds a card this needs', false)
  .option('--anyway', 'start even if the dashboard says this machine cannot run the profile as saved', false)
  .option('--allow-build-mismatch', 'start even if the dashboard says this build cannot load the model (it will most likely fail to load)', false)
  .option('--no-wait', 'return as soon as the launch is accepted')
  .option('--timeout <s>', 'seconds to wait for ready', '900')
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (name, opts) => {
    const client = await profileClient(opts);
    const subscribe = (onEvent) => {
      const c = new McClient(client.baseUrl, { token: client.token, onEvent });
      c.connect();
      return () => c.close();
    };
    try {
      // the card it runs on (or the idle identical card it moved to), said as soon as the dashboard accepts the start
      const r = await startProfile(client, name, {
        force: opts.force, anyway: opts.anyway, allowBuildMismatch: opts.allowBuildMismatch, wait: opts.wait, subscribe, timeoutMs: Number(opts.timeout) * 1000,
        onStarted: (st) => { if (opts.wait) console.log(`starting: ${st.name}${st.note ? ` -- ${st.note}` : ''}`); },
      });
      for (const n of r.notes || []) console.log(`note: ${n}`);
      console.log(opts.wait ? `ready: ${r.name} (${r.config.modelPath}, ctx ${r.config.ctx})` : `launching: ${r.name}${r.note ? ` -- ${r.note}` : ''}`);
      process.exit(0);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

program
  .command('stop')
  .description("Stop the dashboard's model server")
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (opts) => {
    try {
      await stopServer(await profileClient(opts));
      console.log('stopping the model server');
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// opencode (2026-12-01): opencode's own window on the running model server, set up as the lab runs it (src/opencode.js,
// lib/occonfig.js): the server's context as the window, no response cap, compaction at window - 22,528, and the task
// driver / prompt / sidebar named in ~/.llama-cli/config.json "opencode" (none: plain opencode). The config goes to a per-launch dir (~/.llama-cli/opencode/launches/); ~/.config/opencode is not edited.
program
  .command('opencode [dir]')
  .description('Open opencode in a directory on the running model server (with the task driver / prompt you configured)')
  .option('--port <n>', 'a model server on this machine by port (default: the dashboard\'s running server)')
  .option('--url <url>', 'an OpenAI-compatible server by url instead')
  .option('--ctx <n>', 'the server\'s context, when /props cannot be read')
  .option('--window <n>', 'a smaller agent window than the server\'s context')
  .option('--think <level>', 'thinking: default (the server\'s template decides), xhigh, high, medium, low, off')
  .option('--driver', 'with the task driver (default: on when ~/.llama-cli/config.json "opencode" names one)')
  .option('--no-driver', 'without the task driver')
  .option('--prompt', 'with the configured system prompt (default: on when configured)')
  .option('--no-prompt', 'without it (opencode\'s own instructions)')
  .option('--sidebar', 'the driver\'s task list in opencode\'s sidebar (default: on when configured)')
  .option('--no-sidebar', 'without it')
  .option('--docs', 'webfetch answers with the offline-docs note (the benchmark\'s +docs setup)', false)
  .option('--permissions <mode>', 'config (your opencode config decides), ask (edit/bash ask), allow (everything)', 'config')
  .option('--reserved <n>', 'compaction reserve in tokens', '22528')
  .option('--agent <name>', 'build or plan', 'build')
  .option('--mode <mode>', 'the 8 GB kit\'s interaction mode: autonomous (tested), plan-first or interactive (untested)')
  .option('--continue', 'continue the last session in that directory', false)
  .option('--print', 'write the config and print the command; do not start opencode', false)
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (dir, opts) => {
    const client = await profileClient(opts);
    const named = opts.port || opts.url;
    const status = named ? null : await statusOnce(client, { McClient });
    const cfg = await loadConfig();
    try {
      // the agent's files: ~/.llama-cli/config.json "opencode", else the 8 GB kit's tested setup (lib/simplelaunch.js)
      const r = await runLauncher({
        opts: { ...opts, dir }, status, dashboardUrl: client.baseUrl, paths: cliAgentPaths(cfg, { kit: localKit() }),
        ask: process.stdin.isTTY && !dir ? askLine : null,
      });
      process.exit(r.code == null ? 0 : r.code);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// launch (2026-12-02, Kyle: "the cli tool should have simple vs advanced mode"): the Simple launch as questions, in the 8 GB
// kit's llm-launch order -- a tested setup (or any saved config), its context, its thinking level, how the agent works;
// start it (as `start` does: /api/start), open opencode on it (as `opencode` does), and when opencode closes, "Stop the
// model server?". The full launch screens are the TUI's Launch tab (Advanced).
program
  .command('launch [dir]')
  .description('Simple launch: pick a tested setup or a saved config, start it, open opencode on it, stop it after')
  .option('--no-opencode', 'start the model and stop there (it keeps running)')
  .option('--mode <mode>', 'how the agent works (the 8 GB kit): autonomous, plan-first or interactive')
  .option('--think <level>', 'thinking level, for a model whose template takes one: low, medium, high, xhigh')
  .option('--no-sidebar', 'no task list in opencode\'s sidebar')
  .option('--timeout <s>', 'seconds to wait for ready', '900')
  .option('-s, --server <url>', 'Dashboard URL', null)
  .option('--token <pw>', 'Tunnel-gate password', null)
  .action(async (dir, opts) => {
    if (!process.stdin.isTTY) { console.error('Failed: lmdash-cli launch asks questions: run it in a terminal (lmdash-cli start <profile> does not)'); process.exit(1); }
    const client = await profileClient(opts);
    const cfg = await loadConfig();
    const subscribe = (onEvent) => { const c = new McClient(client.baseUrl, { token: client.token, onEvent }); c.connect(); return () => c.close(); };
    // the state as it moves (loading, the reason a load failed), printed once each while waiting for ready
    let lastErr = '', lastState = '';
    const watch = (onEvent) => subscribe((ev) => {
      if (ev && ev.error && !/^(LAUNCH CMD|LOAD WARNING|CARD):/.test(ev.error)) lastErr = ev.error;   // CARD: the start's card line, not an error
      if (ev && ev.state && ev.state !== lastState) { lastState = ev.state; if (ev.state === 'loading') console.log('   loading the model...'); }
      onEvent(ev);
    });
    try {
      const r = await runLaunchCommand({
        ask: askLine, out: (l) => console.log(l), opts,
        deps: {
          catalog: () => client.getJson('/api/launch/simple'),
          status: () => statusOnce(client, { McClient }),
          start: async (name, flags, overrides, hooks = {}) => {
            try {
              return await startProfile(client, name, { force: !!flags.force, anyway: !!flags.anyway, allowBuildMismatch: !!flags.allowBuildMismatch, wait: true, subscribe: watch,
                timeoutMs: Number(opts.timeout) * 1000, overrides, onStarted: hooks.onStarted });
            }
            catch (err) { if (lastErr && /stopped before it was ready/.test(err.message)) err.message = `the model server stopped before it was ready: ${lastErr}`; throw err; }
          },
          openOpencode: async (o) => runLauncher({ opts: { ...o, dir }, status: await statusOnce(client, { McClient }), dashboardUrl: client.baseUrl,
            paths: cliAgentPaths(cfg, { kit: localKit() }), ask: dir ? null : askLine }),
          stop: () => stopServer(client),
        },
      });
      process.exit(r.code == null ? 0 : r.code);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// setup (2026-12-02): the dashboard's set-up steps in the terminal -- its password, remote access (local / Tailscale /
// Cloudflare), agent chats. Run on the dashboard's machine (it writes that machine's config and secret files).
program
  .command('setup')
  .description('Set up this machine\'s dashboard: its password, remote access (local / Tailscale), agent chats')
  .option('--port <n>', 'the dashboard\'s port', '3000')
  .option('--check', 'check the dashboard answers on the tailnet and asks for its password (after a restart)', false)
  .option('--undo-cloudflare', 'experimental: remove the Cloudflare tunnel, DNS record and Access app its automated setup made', false)
  .action(async (opts) => {
    const io = { ask: askLine, askHidden, out: (l) => console.log(l) };
    if (opts.check) process.exit((await checkTailscale({ io, port: Number(opts.port) || 3000 })) ? 0 : 1);
    if (!process.stdin.isTTY) { console.error('Failed: run llama-cli setup in a terminal (it asks questions)'); process.exit(1); }
    try {
      if (opts.undoCloudflare) await undoCloudflare({ io });
      else await runSetup({ io, port: Number(opts.port) || 3000 });
      process.exit(0);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// agent-passphrase (2026-12-02): the passphrase a new agent chat on this machine's dashboard must start with
// (docs/REMOTE-ACCESS-AND-AGENTS.md). Typed twice, not echoed; a salted hash in the file the dashboard reads.
program
  .command('agent-passphrase')
  .description('Set the passphrase that opens an agent chat on this machine\'s dashboard (typed twice, not echoed)')
  .option('--file <path>', 'where to keep its hash (default: the dashboard\'s opencode.gateFile, else ~/.config/ai-dashboard/opencode-gate.json)')
  .action(async (opts) => {
    try {
      const ok = await setAgentPassphrase({ file: opts.file || gateFileFor(), ask: askHidden });
      process.exit(ok ? 0 : 1);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  });

// Known subcommands (dash-cli's and the plugins'); an option is the TUI (so `llama-cli --server ...` reaches the TUI
// instead of erroring as an unknown commander option), and any other word is an unknown command.
const KNOWN_SUBCOMMANDS = new Set([...BUILTIN, ...PLUGIN_COMMANDS.map((c) => c.name)]);
const sub = process.argv[2];
const COMMAND_LIST = [...KNOWN_SUBCOMMANDS].filter((n) => n !== 'help').join(', ');

if (sub && !sub.startsWith('-') && !KNOWN_SUBCOMMANDS.has(sub)) {
  console.error(`llama-cli: unknown command '${sub}'. Commands: ${COMMAND_LIST}.`
    + (PLUGIN_COMMANDS.length ? '' : ' Plugins add more (e.g. the bench plugin\'s watch-run); none with commands is installed here.'));
  for (const w of pluginWarnings) console.error(`  ${w}`);
  process.exit(1);
}

function flagServer() {
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '-s' || a === '--server') return process.argv[i + 1];
    if (a.startsWith('--server=')) return a.slice('--server='.length);
  }
  return null;
}

if (!KNOWN_SUBCOMMANDS.has(sub)) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(`llama-cli (TUI) requires a terminal. Use a subcommand (${COMMAND_LIST}) for non-interactive use.`);
    process.exit(1);
  }

  const cfg = await loadConfig();
  const serverUrl = flagServer() || process.env.MC_SERVER || cfg.server;
  const appStore = createAppStore();
  let token = tokenFrom(process.argv) || defaultToken(serverUrl, cfg);
  const client = new McClient(serverUrl, {
    onEvent: (e) => appStore.onSSEEvent(e),
    onConnState: (c) => appStore.onConnState(c),
    token,
  });

  // If the dashboard's tunnel gate is active and we have no (valid) token,
  // offer a masked password prompt BEFORE the TUI renders -- a gated server
  // would otherwise just spin on 401s in the status bar. Up to 3 tries.
  for (let attempt = 0; attempt < 3; attempt++) {
    const gate = await probeGate(client);
    if (gate === 'open') break;
    if (typeof gate === 'string' && gate !== 'locked') {
      console.error(`Failed to reach ${serverUrl}: ${gate}`);
      process.exit(1);
    }
    if (token) { console.error('Failed: that password was rejected by the tunnel gate.'); process.exit(1); }
    const pw = await promptPassword('Dashboard is password-protected (tunnel gate). Password: ');
    if (!pw) { console.error('Aborted -- no password supplied. Re-run with --token <pw> or MC_TOKEN.'); process.exit(1); }
    token = pw;
    client.token = pw;
  }

  client.connect();

  // Telemetry poller (the server caches monitor.py samples; this never
  // shells out on the CLI side). The machine's topology (its cards and RPC
  // workers -- what Monitor's panels and Launch's labels are named from) is
  // asked for on the same timer, every 30s: it changes when a card or a build
  // does, not per sample. A server without the route leaves it unknown.
  let backfilled = false;
  let topologyAskedAt = 0;
  const TOPOLOGY_REFRESH_MS = 30000;
  // The dashboard's plugins (GET /api/plugins, 2026-12-07): the lab-only parts of the TUI show only with the bench
  // plugin. Asked on the topology's timer; an older dashboard without the route has none.
  let pluginsAskedAt = 0;
  const poll = async () => {
    if (Date.now() - topologyAskedAt >= TOPOLOGY_REFRESH_MS) {
      topologyAskedAt = Date.now();
      client.getJson('/api/topology').then((tp) => appStore.onTopology(tp)).catch(() => {});
    }
    if (Date.now() - pluginsAskedAt >= TOPOLOGY_REFRESH_MS) {
      pluginsAskedAt = Date.now();
      client.getJson('/api/plugins').then((p) => appStore.onPlugins(p)).catch((err) => { if (err && /HTTP 404/.test(err.message)) appStore.onPlugins(null); });
    }
    try {
      const d = await client.getJson('/api/telemetry/latest');
      appStore.onTelemetry(d);
      if (!backfilled && d && d.stats) {
        // Flag success only AFTER the fetch resolves: if the first attempt
        // fails (dashboard mid-restart), the next poll retries instead of
        // the completions table staying empty forever. Duplicate attempts
        // are harmless -- backfillCompletions dedupes by run_id.
        client.getJson('/api/logs/recent?limit=50')
          .then((r) => { backfilled = true; appStore.backfillCompletions(r.rows || []); })
          .catch(() => {});
      }
    } catch {
      // dashboard offline -- the SSE leg reports the state
    }
  };
  poll();
  const poller = setInterval(poll, Math.max(250, cfg.telemetryMs));

  // The Launch tab's form (2026-12-02): Simple or Advanced, this user's choice in ~/.llama-cli/config.json (launchMode),
  // else the dashboard's launcher.default, else Simple for a new user. The browser keeps its own choice (localStorage):
  // the two are separate stores. A dashboard without the Simple list (older) answers nothing: Advanced as before.
  let simpleCatalog = null;
  try { simpleCatalog = await Promise.race([client.getJson('/api/launch/simple'), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 3000))]); } catch { simpleCatalog = null; }
  const launchMode = simpleCatalog ? defaultLaunchMode({ cfg, catalog: simpleCatalog }) : (cfg.launchMode === 'simple' ? 'simple' : 'advanced');
  const postExit = { current: null };

  enterAltScreen();
  const { waitUntilExit } = render(
    React.createElement(App, { client, appStore, serverUrl, launchMode, postExit,
      onLaunchMode: (m) => { saveConfig({ launchMode: m }).catch(() => {}); } }),
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    client.close();
    clearInterval(poller);
    exitAltScreen();
  };
  process.on('SIGINT', () => { shutdown(); process.exit(0); });
  process.on('SIGTERM', () => { shutdown(); process.exit(0); });

  await waitUntilExit();
  shutdown();
  // Simple's "open in opencode": the TUI has closed; opencode runs in this terminal, then "Stop the model server?"
  if (postExit.current && postExit.current.action === 'opencode') {
    const kit = localKit();
    const paths = cliAgentPaths(cfg, { kit });
    try {
      const code = await opencodeThenStop({
        ask: askLine, out: (l) => console.log(l), agent: (simpleCatalog && simpleCatalog.agent) || cliAgent(paths, kit), options: postExit.current.opts || {},
        deps: {
          openOpencode: async (o) => runLauncher({ opts: o, status: await statusOnce(client, { McClient }), dashboardUrl: client.baseUrl, paths, ask: askLine }),
          status: () => statusOnce(client, { McClient }),
          stop: () => stopServer(client),
        },
      });
      process.exit(code);
    } catch (err) {
      console.error(`Failed: ${err.message}`);
      process.exit(1);
    }
  }
} else {
  program.parse();
}
