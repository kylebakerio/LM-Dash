// `llama-cli setup` (2026-12-02, Kyle: "a script that does it with prompts and just have her just generate the key and
// enter it"; "tailscale should be sufficient. cloudflare can be optional and guided"): the dashboard's set-up steps in the
// terminal, on the dashboard's machine -- (1) the dashboard password, (2) remote access: local only, or Tailscale (the
// path: detect, the install command, `tailscale up`, its login link, the tailnet address, then a check that the dashboard
// answers there and asks for its password); your own domain on Cloudflare is advanced -- the guide's steps by hand, or an
// EXPERIMENTAL automated setup not yet tested against a real Cloudflare account -- (3) agent chats. The steps are the dashboard's own
// (lib/setup/*, the same as its /setup page); secrets are typed without echo, kept in mode-600 files, never printed --
// except a generated password, shown once.
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const W = require('../../lib/setup/wizard.js');
const CF0 = require('../../lib/setup/cloudflare.js');
const TS0 = require('../../lib/setup/tailscale.js');

export function dashDirDefault() { return process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.join(HERE, '..', '..'); }

const yes = (a) => /^y(es)?$/i.test(String(a || '').trim());

// io: { ask(q) -> line, askHidden(q) -> line, out(line) }. deps for tests: cloudflare, tailscale, fetchImpl.
export async function runSetup({ dashDir = dashDirDefault(), home = os.homedir(), env = process.env, port = 3000, io, cloudflare = CF0, tailscale = TS0, fetchImpl = globalThis.fetch }) {
  const { ask, askHidden, out } = io;
  let st = W.state({ dashDir, home, env });
  out(`LM-Dash setup for ${dashDir}`);
  out('Secrets are typed without being shown and kept in ~/.config/ai-dashboard (readable by you only).');

  // 1. the dashboard password
  out('');
  out(`1/3  Dashboard password -- ${st.passwordSet ? 'set' : 'not set'}. Anyone with it can start models and run commands through the dashboard: treat it like a login password.`);
  const pw = String(await ask(st.passwordSet ? '     (k)eep it, (g)enerate a new one, (t)ype a new one [k]: ' : '     (g)enerate one, or (t)ype your own [g]: ')).trim().toLowerCase() || (st.passwordSet ? 'k' : 'g');
  if (pw.startsWith('g')) {
    const r = W.setPassword({ dashDir, home, password: null });
    out(`     Your dashboard password (shown this once -- write it down): ${r.generated}`);
  } else if (pw.startsWith('t')) {
    const a = await askHidden('     new password: ');
    const b = await askHidden('     again: ');
    if (a !== b) out('     the two entries differ: password unchanged');
    else { W.setPassword({ dashDir, home, password: a }); out('     saved.'); }
  }
  st = W.state({ dashDir, home, env });

  // 2. remote access
  out('');
  out(`2/3  Remote access -- now: ${st.remote === 'none' ? 'this machine only' : st.remote}.`);
  out('     (l)ocal only: this computer only (safest)');
  out('     (t)ailscale: from your phone and other computers, no domain needed (recommended)');
  out('     Advanced, your own domain on Cloudflare: follow docs/REMOTE-ACCESS-AND-AGENTS.md, section 4, by hand;');
  out('       or (x) the experimental automated setup (experimental: not yet tested against a real Cloudflare account)');
  const ra = String(await ask('     choose l, t or x, or Enter to keep it as it is: ')).trim().toLowerCase();
  if (ra.startsWith('l')) { W.setRemoteNone({ dashDir, home }); out('     local only: http://127.0.0.1:' + port); }
  else if (ra.startsWith('t')) await tailscaleStep();
  else if (ra.startsWith('x')) await cloudflareStep();

  async function tailscaleStep() {
    if (!W.state({ dashDir, home, env }).passwordSet) { out('     set the dashboard password first (step 1): remote access needs it.'); return; }
    let s = await tailscale.status();
    if (!s.installed) {
      out('     Tailscale is not installed. Install it (it asks for your password), then run this setup again:');
      out(`       ${tailscale.INSTALL_COMMAND}`);
      return;
    }
    if (!s.running) {
      if (yes(await ask('     Tailscale is installed but not logged in. Run `tailscale up` now? (y/n) [y]: ') || 'y')) {
        const r = await tailscale.up({ onUrl: (u) => out(`     open this link to log in: ${u}`) });
        if (r.ok === false) { out(`     run this, then setup again: ${r.run}`); return; }
        s = await tailscale.status();
      } else return;
    }
    W.setTailscale({ dashDir, home, dnsName: s.dnsName });
    const url = tailscale.dashboardUrl(s, port) || `http://<this machine's tailnet name>:${port}`;
    out(`     done. From your other devices on your tailnet: ${url}`);
    await checkStep(url, true);
  }

  // does the dashboard answer on the tailnet, ask for its password there, and take it?
  async function checkStep(url, justSet) {
    const password = readPassword(dashDir, home);
    const r = await tailscale.checkDashboard({ url, password, fetchImpl });
    if (!r.reachable) { out(`     ${justSet ? 'Restart the dashboard (Ctrl-C it, start it again), then check' : r.why}: lmdash-cli setup --check`); return false; }
    if (r.unexpected) { out(`     ${r.unexpected}: restart the dashboard, then lmdash-cli setup --check`); return false; }
    if (!r.asksPassword) { out(`     WARNING: ${url} answers WITHOUT the password: restart the dashboard (it reads the password at start), then lmdash-cli setup --check`); return false; }
    if (!r.passwordWorks) { out(`     ${url} asks for a password, but not this one: restart the dashboard (it reads the password at start), then lmdash-cli setup --check`); return false; }
    out(`     checked: ${url} answers on the tailnet and asks for the dashboard password.`);
    return true;
  }

  async function cloudflareStep() {
    if (!W.state({ dashDir, home, env }).passwordSet) { out('     set the dashboard password first (step 1): remote access needs it.'); return; }
    out('     EXPERIMENTAL: not yet tested against a real Cloudflare account. The guide\'s steps by hand are the tested way.');
    out('     Needs: a domain on your Cloudflare account, and Zero Trust turned on once (https://one.dash.cloudflare.com/, Free plan).');
    out('     1. Make an API token. This page opens with the permissions ticked; pick your domain, then "Create token":');
    out(`        ${cloudflare.tokenTemplateUrl()}`);
    out(`        (by hand: ${cloudflare.PERMISSIONS.join('; ')})`);
    const hostname = String(await ask('     2. the address for the dashboard (e.g. dash.example.com): ')).trim();
    const email = String(await ask('     3. the email that may sign in (Cloudflare mails a code to it): ')).trim();
    const token = await askHidden('     4. paste the API token: ');
    const dry = await cloudflare.apply({ token, hostname, email, port, home, fetchImpl, dryRun: true });
    out('     This will:');
    for (const p of dry.plan) out(`       - ${p}`);
    if (!yes(await ask('     go ahead? (y/n) [n]: '))) { out('     nothing changed.'); return; }
    const r = await cloudflare.apply({ token, hostname, email, port, home, fetchImpl, dryRun: false });
    W.setCloudflare({ dashDir, home, result: r });
    out(`     done: https://${r.hostname} (after the dashboard restarts; it starts the tunnel itself)`);
    out('     The token was not saved. The tunnel runs on its own credentials: you can revoke the token on the token page now.');
    out('     To remove it all later: llama-cli setup --undo-cloudflare (with a token like this one).');
  }

  // 3. agent chats
  out('');
  st = W.state({ dashDir, home, env });
  const found = Object.entries(st.agents).filter(([, v]) => v).map(([k]) => k);
  out(`3/3  Agent chats (an AI agent working in your folders from the chat) -- agents found: ${found.join(', ') || 'none (install opencode: https://opencode.ai)'}.`);
  const on = String(await ask(`     turn them on? (y/n) [${st.agentDirs.length ? 'y' : 'n'}]: `)).trim() || (st.agentDirs.length ? 'y' : 'n');
  if (!yes(on)) {
    W.setAgents({ dashDir, home, agentDirs: [], permissions: st.agentPermissions });
    out('     agent chats off.');
  } else {
    const dflt = (st.agentDirs.length ? st.agentDirs : st.suggestedAgentDirs).join(', ');
    const dirs = String(await ask(`     folders they may work in (comma-separated) [${dflt}]: `)).trim() || dflt;
    const perm = String(await ask('     (a)llow everything (the agent edits and runs commands without asking) or a(s)k first [a]: ')).trim().toLowerCase().startsWith('s') ? 'ask' : 'allow';
    W.setAgents({ dashDir, home, agentDirs: dirs.split(',').map((d) => d.trim()).filter(Boolean), permissions: perm });
    if (!st.passphraseSet || yes(await ask('     set a new passphrase? (y/n) [n]: '))) {
      out('     The passphrase opens an agent chat: in agent mode, a new chat\'s first message must be exactly it (a wrong one is just a normal chat).');
      const a = await askHidden('     passphrase: ');
      const b = await askHidden('     again: ');
      try { const r = W.setPassphrase({ dashDir, home, phrase: a, again: b }); for (const w of r.warnings) out(`     note: ${w}`); out('     saved.'); } catch (e) { out(`     ${e.message}: passphrase unchanged`); }
    }
  }
  out('');
  out('Done. Restart the dashboard to apply (Ctrl-C it and start it again). Guide: docs/REMOTE-ACCESS-AND-AGENTS.md');
}

const readPassword = (dashDir, home) => W.readPassword({ dashDir, home });

// `llama-cli setup --check`: after a restart, is the dashboard on the tailnet and asking for its password?
export async function checkTailscale({ dashDir = dashDirDefault(), home = os.homedir(), port = 3000, io, tailscale = TS0, fetchImpl = globalThis.fetch }) {
  const s = await tailscale.status();
  if (!s.running) { io.out('Tailscale is not running here (sudo tailscale up).'); return false; }
  const url = tailscale.dashboardUrl(s, port);
  const r = await tailscale.checkDashboard({ url, password: readPassword(dashDir, home), fetchImpl });
  if (!r.reachable) io.out(r.why);
  else if (r.unexpected) io.out(`${r.unexpected}: restart the dashboard, then check again.`);
  else if (!r.asksPassword) io.out(`WARNING: ${url} answers without the password: restart the dashboard.`);
  else if (!r.passwordWorks) io.out(`${url} asks for a password, but not the one in the password file: restart the dashboard.`);
  else io.out(`OK: ${url} answers on the tailnet and asks for the dashboard password. Open it on your other devices.`);
  return !!(r.reachable && !r.unexpected && r.asksPassword && r.passwordWorks);
}

export async function undoCloudflare({ home = os.homedir(), dashDir = dashDirDefault(), io, cloudflare = CF0, fetchImpl = globalThis.fetch }) {
  const token = await io.askHidden('API token (the same permissions as for setup): ');
  await cloudflare.undo({ token, home, fetchImpl, log: (l) => io.out(`  ${l}`) });
  W.setRemoteNone({ dashDir, home });
  io.out('Removed. The dashboard is local only again after a restart.');
}
