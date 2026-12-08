// The Simple launch for the terminal (2026-12-02, Kyle: "likewise the cli tool should have simple vs advanced mode"):
// `lmdash-cli launch` (questions in the terminal, llm-launch.py's order and wording) and the TUI's Simple launch
// (src/modes/simplelaunch.js) share what is here. The menu is the dashboard's (GET /api/launch/simple, lib/simplelaunch.js):
// the tested setups grouped by model, their contexts, every saved config. A start is `lmdash-cli start`'s (startProfile:
// the profile through /api/start, its allowlist and guards); opencode is `lmdash-cli opencode`'s (runLauncher), with the
// 8 GB kit's agent setup where ~/.llama-cli/config.json names none.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const S = require('../../lib/simplelaunch.js');
const C = require('../../lib/occonfig.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));

// The kit on this machine, as the dashboard next to this dash-cli finds it (its dashboard.config.json launcher.kit,
// LMDASH_KIT_DIR, the llm-launch wrapper); null without one.
export function localKit({ dashDir = process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.join(HERE, '..', '..'), env = process.env, home = os.homedir() } = {}) {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(dashDir, 'dashboard.config.json'), 'utf8')) || {}; } catch { config = {}; }
  try { const dir = S.findKit({ config, env, home }); return dir ? S.readKit(dir, { home }) : null; } catch { return null; }
}

// The agent's files for opencode: ~/.llama-cli/config.json "opencode" when it names any, else the kit's.
export function cliAgentPaths(cfg, { kit = null, home = os.homedir() } = {}) {
  return S.agentPaths(C.agentPaths(home, (cfg && cfg.opencode) || {}), kit);
}

export function cliAgent(paths, kit) { return S.agentSummary({ paths, kit }); }

// Simple or Advanced for the TUI's Launch tab: this user's last choice (~/.llama-cli/config.json launchMode), else the
// dashboard's launcher.default, else Simple (Kyle 12-02: the lab too).
export function defaultLaunchMode({ cfg = {}, catalog = null } = {}) {
  if (cfg.launchMode === 'simple' || cfg.launchMode === 'advanced') return cfg.launchMode;
  if (catalog && (catalog.defaultMode === 'simple' || catalog.defaultMode === 'advanced')) return catalog.defaultMode;
  return 'simple';
}

// the engine a kit-engine model runs on, for the menus
export const KIT_ENGINE = { polystrata: 'PolyStrata', exl3: 'EXL3' };
export const engineNote = (m) => (m && m.engine === 'kit' ? `, ${KIT_ENGINE[m.kitEngine] || 'kit engine'}` : '');

// ---------------------------------------------------------------- wording
const fmt = (n) => Number(n).toLocaleString('en-US');
export function ago(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
const SOURCE = { kit: 'tested on 8 GB (the kit)', tested: 'tested', recent: 'used recently' };
const pad = (s, n) => (s.length >= n ? s : s + ' '.repeat(n - s.length));

export function defaultVariant(m) { return m.variants.find((v) => v.profile === m.defaultProfile) || m.variants[0]; }

export function modelMenuLines(catalog) {
  const ms = (catalog && catalog.models) || [];
  const w = Math.min(40, Math.max(0, ...ms.map((m) => m.label.length)));
  return ms.map((m, i) => {
    const v = defaultVariant(m);
    const more = m.variants.length > 1 ? ` (+${m.variants.length - 1} more)` : '';
    const off = v && !v.runnable ? `  can't run here: ${v.reason || 'unavailable'}` : '';
    return `  ${String(i + 1).padStart(2)}) ${pad(m.label, w)}  ${pad(`${v ? v.short || v.label : ''}${more}`, 34)}  ${SOURCE[m.source] || ''}${engineNote(m)}${off}`;
  });
}

export function savedMenuLines(saved, now = Date.now()) {
  const w = Math.min(36, Math.max(0, ...(saved || []).map((s) => s.name.length)));
  return (saved || []).map((s, i) => {
    const bits = [s.engine && s.engine !== 'llama' ? s.engine : s.model, s.ctx ? `${fmt(s.ctx)} tokens` : null, s.lastLoadedAt ? `used ${ago(now - s.lastLoadedAt)}` : 'never used',
      s.tag === 'kit' ? 'tested on the kit' : s.tag === 'tested' ? 'tested' : null].filter(Boolean).join(' · ');
    return `  ${String(i + 1).padStart(2)}) ${pad(s.name, w)}  ${bits}${s.runnable === false ? `  can't run here: ${s.reason || 'unavailable'}` : ''}`;
  });
}

// llm-launch.py's MODE_ASK, from the kit's modes
export function modeLines(agent) {
  const keys = { autonomous: 'a', 'plan-first': 'p', interactive: 'i' };
  return ['How should the agent work?', ...(agent.modes || []).map((m) => `  (${keys[m.id] || '?'}) ${m.label}: ${m.note}${m.untested ? ' (untested)' : ''}`)];
}
export function parseMode(v, agent) {
  const s = String(v || '').trim().toLowerCase();
  const ids = (agent.modes || []).map((m) => m.id);
  if (!s) return agent.modeDefault || ids[0];
  if (/^\d$/.test(s) && ids[Number(s) - 1]) return ids[Number(s) - 1];
  return ids.find((id) => id.startsWith(s) || id.replace('-', ' ') === s) || null;
}

// runLauncher's options (src/opencode.js launcherSettings) from the Simple choices
export function launchOptions(choice = {}, agent = {}) {
  const o = {};
  if (agent.fixed) {
    if (agent.modes) o.mode = choice.mode || agent.modeDefault || 'autonomous';
    if (agent.sidebar) o.sidebar = choice.sidebar !== false;
  } else if (agent.source === 'config') {
    const d = agent.defaults || {};
    for (const k of ['driver', 'prompt', 'sidebar']) o[k] = choice[k] !== undefined ? !!choice[k] : !!d[k];
  }
  if (choice.thinking && choice.thinking !== 'default') o.think = choice.thinking;
  return o;
}

export function agentLine(agent) {
  if (!agent || agent.source === 'none') return 'opencode as it comes (no task driver or prompt configured)';
  if (agent.fixed) return `${agent.setup}${agent.prompt ? ', with its system prompt' : ''} (the kit's tested setup, kit.json)`;
  return [agent.driverLabel, agent.promptLabel ? `prompt ${agent.promptLabel}` : null].filter(Boolean).join(' + ') || 'opencode as it comes';
}

// What to do after a start that failed, by why it failed (the web Simple launcher's hints, ui/simplelaunch/index.js):
// the dashboard did not answer -> read the list again; a build that cannot load the model -> its own saved profile (the
// refusal names it) or its build in Advanced; a card held by the queue -> pause a lane; else memory -> a smaller context.
// `tui`: the TUI's Simple screen (its keys), else `lmdash-cli launch`.
export function failHint(error, { tui = false } = {}) {
  const e = String(error || '');
  if (/failed to fetch|fetch failed|networkerror|load failed|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|aborted due to timeout|socket hang up/i.test(e)) {
    return `Could not reach the dashboard (dropped connection or expired login): ${tui ? 'r reads the list again, then Start again' : 'try again'}.`;
  }
  if (/does not load in|cannot load|wrapper/i.test(e)) {
    return `Start the model's own saved profile (named above), or pick its build in ${tui ? 'Advanced (a)' : "lmdash-cli's Launch screen (Advanced)"}.`;
  }
  if (/busy/i.test(e)) return 'The cards it needs are in use: pause a lane (or take it over in Chat), then Start again.';
  return tui ? 'A smaller context needs less memory; Advanced (a) changes the setup.' : 'A smaller context needs less memory; lmdash-cli (Launch, Advanced) changes the setup.';
}

const isBuildRefusal = (err, msg) => (err && err.code === 'MODEL_BUILD_MISMATCH') || /--allow-build-mismatch to start anyway/.test(msg);

// ---------------------------------------------------------------- `lmdash-cli launch`
const yesNo = (a, dflt) => { const s = String(a || '').trim().toLowerCase(); return s ? /^y/.test(s) : dflt; };

// opencode on the ready model, then llm-launch's last question. Shared by `lmdash-cli launch` and the TUI's Simple o
// (cli.js runs it once the TUI has closed). deps: openOpencode(options) -> { code }, status(), stop().
export async function opencodeThenStop({ ask, out, deps, agent = {}, options = {} }) {
  out(`opencode setup: ${agentLine(agent)}${options.mode ? `, ${options.mode}` : ''}`);
  const r = await deps.openOpencode(options);
  const code = r && r.code != null ? r.code : 0;
  const st = await deps.status();
  if (!st || st.state !== 'ready') { out('The model server stopped while opencode was running (the dashboard\'s Server logs say why).'); return code || 1; }
  if (yesNo(await ask('\nStop the model server? [Y/n] '), true)) { await deps.stop(); out('   stopping it.'); }
  else out('   It keeps running (lmdash-cli stop stops it).');
  return code;
}

// deps: catalog() -> GET /api/launch/simple; status() -> the dashboard's state frame; start(name, {force, anyway,
// allowBuildMismatch}, overrides, { onStarted }) -> resolves when ready (rejects with why not; onStarted({ note }) as soon as
// the start is accepted: the card it runs on); openOpencode(options) -> { code }; stop().
export async function runLaunchCommand({ ask, out, deps, opts = {}, now = Date.now() }) {
  const catalog = await deps.catalog();
  const agent = catalog.agent || { source: 'none' };
  for (const p of agent.problems || []) out(`note: ${p}`);
  const choice = { sidebar: opts.sidebar !== false, thinking: opts.think || 'default', mode: opts.mode || null };

  async function askMode() {
    if (!agent.fixed || !agent.modes || opts.mode) return;
    out('');
    for (const l of modeLines(agent)) out(l);
    for (;;) {
      const m = parseMode(await ask(`a, p or i [${(agent.modeDefault || 'autonomous')[0]}]: `), agent);
      if (m) { choice.mode = m; return; }
      out('   type a (autonomous), p (plan first) or i (interactive)');
    }
  }

  async function afterReady() {
    if (opts.opencode === false) {
      out('It keeps running. Open opencode on it: lmdash-cli opencode [dir]    Stop it: lmdash-cli stop');
      return 0;
    }
    return opencodeThenStop({ ask, out, deps, agent, options: launchOptions(choice, agent) });
  }

  const running = await deps.status();
  if (running && running.state && running.state !== 'stopped') {
    const name = String(running.model || '').split('/').pop() || 'a model';
    if (running.state !== 'ready') { out(`The dashboard is ${running.state} ${name} now: wait for it, or lmdash-cli stop.`); return { code: 1 }; }
    out(`A model is already running: ${name}.`);
    if (opts.opencode === false || !yesNo(await ask('Open opencode on it? [Y/n] '), true)) return { code: 0 };
    await askMode();
    return { code: await afterReady() };
  }

  // the model, its context, its thinking level -- or a saved config as it is
  let pick = null;
  while (!pick) {
    out('');
    out(`Models  (${(catalog.models || []).some((m) => m.source === 'kit') ? 'the setups the 8 GB kit tested, and the ones used here recently' : 'the tested and recently used launch profiles'})`);
    const lines = modelMenuLines(catalog);
    if (!lines.length) out('   none yet: pick a saved config (s), or set one up in lmdash-cli\'s Launch screen (Advanced)');
    for (const l of lines) out(l);
    out('   s) saved configs    q) quit    (the full launch screens: lmdash-cli, then 2)');
    const v = String(await ask('Model: ')).trim().toLowerCase();
    if (v === 'q' || v === '') { if (v === 'q') return { code: 0 }; continue; }
    if (v === 's') {
      out('');
      out('Saved configs (started as saved)');
      for (const l of savedMenuLines(catalog.saved, now)) out(l);
      const a = String(await ask('Saved config (Enter: back): ')).trim();
      const s = /^\d+$/.test(a) ? (catalog.saved || [])[Number(a) - 1] : null;
      if (s) pick = { profile: s.name, what: `${s.model}${s.ctx ? `, ${fmt(s.ctx)} tokens` : ''}` };
      continue;
    }
    const m = /^\d+$/.test(v) ? (catalog.models || [])[Number(v) - 1] : null;
    if (!m) { out('   type a number from the list, s or q'); continue; }
    let variant = defaultVariant(m);
    if (m.variants.length > 1) {
      out('');
      out('Context (how many tokens the model can keep in view at once)');
      m.variants.forEach((x, i) => out(`  ${i + 1}) ${x.label}${x.isDefault ? '  (suggested)' : ''}${x.runnable ? '' : `  can't run here: ${x.reason}`}`));
      const d = m.variants.indexOf(variant) + 1;
      for (;;) {
        const a = String(await ask(`Context [${d}]: `)).trim();
        const x = a === '' ? variant : /^\d+$/.test(a) ? m.variants[Number(a) - 1] : null;
        if (x) { variant = x; break; }
        out('   type a number from the list');
      }
    }
    let overrides = null;
    if (m.thinking && !opts.think) {
      // a kit engine's level (Inkling on PolyStrata) goes with the start: llm-launch's question and numbers
      const t = m.thinking;
      out('');
      out('Thinking (how much the model thinks before it answers). Higher levels write several times more tokens, so each answer takes longer'
        + (t.start ? '; in our tests that brought little or no gain.' : '.'));
      t.levels.forEach((l, i) => out(`  ${i + 1}) ${(t.labels && t.labels[l]) || (l === 'default' ? "default (the model's own)" : l)}`));
      const d = t.levels.indexOf(t.default) + 1 || 1;
      for (;;) {
        const a = String(await ask(`Thinking [${d}]: `)).trim().toLowerCase();
        const l = a === '' ? t.levels[d - 1] : /^\d$/.test(a) ? t.levels[Number(a) - 1] : t.levels.find((x) => x === a);
        if (l) { if (t.start) overrides = { thinking: l }; else choice.thinking = l; break; }
        out(`   type a number from 1 to ${t.levels.length}`);
      }
    } else if (m.thinking && m.thinking.start && opts.think) overrides = { thinking: opts.think };
    if (m.thinking && m.thinking.start && opts.think) choice.thinking = 'default';   // the server's level, not opencode's
    pick = { profile: variant.profile, what: `${m.label}, ${variant.label}${engineNote(m)}`, overrides };
  }
  await askMode();

  out('');
  out(`Starting ${pick.profile}: ${pick.what}`);
  let flags = {};
  // the card it runs on (or the idle one it moved to), as soon as the dashboard accepts the start
  const hooks = { onStarted: (r) => { if (r && r.note) out(`   ${r.note}`); } };
  for (;;) {
    try { await deps.start(pick.profile, flags, pick.overrides || null, hooks); break; }
    catch (err) {
      const msg = String((err && err.message) || err);
      // a build that cannot load this model (2026-12-07): the dashboard's words name the build and the profile that work
      if (isBuildRefusal(err, msg) && !flags.allowBuildMismatch) {
        out(msg.replace(/\s*\(--allow-build-mismatch[^)]*\)/, ''));
        if (yesNo(await ask('Start anyway? It will most likely fail to load. [y/N] '), false)) { flags = { ...flags, allowBuildMismatch: true }; continue; }
        out(failHint(msg));
        return { code: 1 };
      }
      if (/--force to start anyway/.test(msg) && !flags.force) {
        out(msg.replace(/\s*\(--force to start anyway\)/, ''));
        if (yesNo(await ask('Start anyway? The queue item on that card loses it. [y/N] '), false)) { flags = { ...flags, force: true }; continue; }
        return { code: 1 };
      }
      if (/--anyway to try/.test(msg) && !flags.anyway) {
        out(msg.replace(/\s*\(--anyway to try\)/, ''));
        if (yesNo(await ask('Start it as saved anyway? [y/N] '), false)) { flags = { ...flags, anyway: true }; continue; }
        return { code: 1 };
      }
      out(`Did not start: ${msg}`);
      out(failHint(msg));
      return { code: 1 };
    }
  }
  out('   ready.');
  return { code: await afterReady() };
}
