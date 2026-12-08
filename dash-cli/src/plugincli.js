// Plugin commands (2026-11-26; docs/plugins.md "dash-cli commands"). A plugin declares its dash-cli commands in its
// plugin.json `cli`; dash-cli finds the plugins as the dashboard does -- dashboard.config.json `plugins` and
// LMDASH_PLUGINS, relative to the LM-Dash checkout ($LMDASH_DIR, else the one dash-cli sits in) -- and reads only their
// manifests, through the core's lib/plugins.js. A command's module is loaded from this machine's disk when it runs, and
// gets what it needs passed in (runCommand). A dash-cli without the checkout, or with no such plugin, has none of them;
// nothing is ever fetched from a server.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// dash-cli's own commands: a plugin's command of the same name is left out
export const BUILTIN = ['models', 'profile', 'tunnel', 'start', 'stop', 'opencode', 'launch', 'agent-passphrase', 'setup', 'help'];

/** -> [{plugin, name, description, module}] for this machine's plugins; `warnings` gets why one was left out. */
export function pluginCommands({ dashDir = process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.join(HERE, '..', '..'), env = process.env, warnings = [] } = {}) {
  let P;
  try { P = createRequire(import.meta.url)(path.join(dashDir, 'lib', 'plugins.js')); } catch { return []; }   // no LM-Dash checkout here
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(dashDir, 'dashboard.config.json'), 'utf8')); } catch { /* none: only LMDASH_PLUGINS */ }
  const dirs = P.pluginDirs({ config, env, baseDir: dashDir });
  return P.cliCommands({ dirs, log: { warn: (m) => warnings.push(m) } }).filter((c) => {
    if (!BUILTIN.includes(c.name)) return true;
    warnings.push(`plugin ${c.plugin}: CLI command ${c.name} is dash-cli's own`);
    return false;
  });
}

/** Load a plugin command's module and run it. `ctx`: {server, token, out, err, fetch, chalk}. */
export async function runCommand(c, ctx) {
  const mod = await import(pathToFileURL(c.module).href);
  if (typeof mod.run !== 'function') throw new Error(`the ${c.plugin} plugin's ${c.name} (${c.module}) exports no run()`);
  return mod.run(ctx);
}
