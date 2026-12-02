// Chat's opencode runner (2026-12-01, Kyle: "why don't we have the ability to use opencode as a 'runner' behind the scenes
// for our chat interface"): instead of the raw model endpoint, Chat's messages go to an opencode session in a chosen
// directory -- a local `opencode serve` (lib/ocserve.js) on the dashboard's running model, configured like
// `llama-cli opencode` (lib/occonfig.js, mode 'serve'). The session's event stream is reduced into one state
// (ui/occhat/model.js, the same reducer the dashboard's GUI uses), which Chat renders: the agent's text, its thinking,
// each tool call, a permission it asks for. The session lasts across messages; Esc aborts; /oc off stops opencode.
//
// Local only: opencode runs on this machine next to the model. A CLI on the tunnel cannot start one (the dashboard's own
// gated opencode chats are for that). Defaults: the task driver + prompt where configured, permissions "allow" (yolo by default,
// "ask" is a toggle), the chat's thinking level as each message's variant.
import { createRequire } from 'node:module';
import os from 'node:os';
import { resolveTarget, launchBase, stateFile, agentPaths } from './opencode.js';

const require = createRequire(import.meta.url);
const C = require('../../lib/occonfig.js');
const { OcServe } = require('../../lib/ocserve.js');
const M = require('../../ui/occhat/model.js');

export const RUNNER_DEFAULTS = Object.freeze({ docs: false, permissions: 'allow', agent: 'build' });   // + driver / prompt where configured

// Every live runner, killed when the process exits (a 'exit' handler cannot wait for a graceful stop).
const LIVE = new Set();
let exitHooked = false;
function hookExit() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const r of LIVE) r.killNow(); });
}

export class OcRunner {
  constructor({ dir, target, settings = {}, paths, home = os.homedir(), env = process.env, ServeImpl = OcServe, onState = () => {} }) {
    Object.assign(this, { dir, target, paths, home, env, ServeImpl, onState });
    this.defaults = { ...RUNNER_DEFAULTS, ...C.availableDefaults(paths) };
    this.settings = C.normalizeSettings(settings, this.defaults);
    this.serve = null;
    this.state = null;
    this.status = 'stopped';     // stopped | starting | ready | error
    this.error = null;
    this.launch = null;
    this._close = null;
  }

  _emit() { this.onState(this.snapshot()); }

  snapshot() { return { status: this.status, error: this.error, dir: this.dir, state: this.state, settings: this.settings, target: this.target, launchDir: this.launch && this.launch.dir }; }

  async start() {
    this.status = 'starting'; this.error = null; this._emit();
    try {
      this.launch = C.prepareLaunch({ base: launchBase(this.home), target: this.target, settings: this.settings, paths: this.paths, mode: 'serve', env: this.env, defaults: this.defaults, extra: { dir: this.dir, runner: 'dash-cli chat' } });
      C.rememberDir(stateFile(this.home), this.dir);
      this.serve = new this.ServeImpl({ bin: C.opencodeBin(this.paths, this.env, this.home), cwd: this.dir, env: this.launch.env });
      this.serve.onExit = () => { if (this.status !== 'stopped') { this.status = 'error'; this.error = 'opencode exited'; LIVE.delete(this); this._emit(); } };
      LIVE.add(this); hookExit();
      await this.serve.start();
      this._close = this.serve.subscribe(this.dir, (evt) => this._event(evt));
      await this.newSession();
      this.status = 'ready';
    } catch (err) {
      this.status = 'error'; this.error = err.message;
      if (this.serve) { await this.serve.stop(); LIVE.delete(this); }
    }
    this._emit();
    return this.status === 'ready';
  }

  _event(evt) {
    if (!this.state) return;
    const next = M.reduce(this.state, evt);
    if (next !== this.state) { this.state = next; this._emit(); }
  }

  async newSession() {
    const ses = await this.serve.createSession(this.dir);
    this.state = M.initial(ses.id);
    this._emit();
    return ses.id;
  }

  // One message; the answer arrives on the event stream. variant: the thinking level ('default' sends none).
  async send(text, { variant = null } = {}) {
    if (this.status !== 'ready') throw new Error(`opencode is ${this.status}${this.error ? `: ${this.error}` : ''}`);
    this.state = { ...M.noteSent(this.state, text), busy: true, status: 'busy', error: null };
    this._emit();
    try {
      await this.serve.prompt(this.state.sessionID, this.dir, text, { variant: variant && variant !== 'default' ? variant : null });
    } catch (err) {
      this.state = { ...this.state, busy: false, status: 'idle', error: err.message };
      this._emit();
      throw err;
    }
  }

  abort() { return this.state && this.serve ? this.serve.abort(this.state.sessionID, this.dir) : Promise.resolve(); }

  reply(id, reply) { return this.serve.replyPermission(id, this.dir, reply); }

  async stop() {
    this.status = 'stopped';
    if (this._close) { this._close(); this._close = null; }
    if (this.serve) await this.serve.stop();
    LIVE.delete(this);
    this._emit();
  }

  killNow() { if (this.serve) this.serve.killNow(); }
}

// The factory Chat uses: the dashboard's running server (or none: an error the chat shows), this machine only.
export async function createRunner({ status, serverUrl, dir, settings, onState, cfg = {}, home = os.homedir(), env = process.env, fetchImpl = globalThis.fetch, ServeImpl }) {
  const target = await resolveTarget({ status, opts: {}, dashboardUrl: serverUrl, fetchImpl });
  const paths = agentPaths(home, cfg.opencode || {});
  return new OcRunner({ dir, target, settings, paths, home, env, onState, ...(ServeImpl ? { ServeImpl } : {}) });
}

// The state -> Chat's transcript entries: {kind:'user', text, from}, {kind:'assistant', text, reasoning}, {kind:'tool',
// label, icon}, {kind:'error'} -- thinking and the text after it in one entry, as the raw chat draws a model turn.
export function ocEntries(state) {
  if (!state) return [];
  const out = [];
  let cur = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  for (const e of M.view(state)) {
    if (e.kind === 'user') { flush(); out.push({ kind: 'user', text: e.text, media: [], from: e.from }); continue; }
    if (e.kind === 'reasoning') { flush(); cur = { kind: 'assistant', reasoning: e.text, text: '' }; continue; }
    if (e.kind === 'text') {
      if (cur && !cur.text) cur.text = e.text; else { flush(); cur = { kind: 'assistant', reasoning: '', text: e.text }; }
      flush();
      continue;
    }
    flush();
    if (e.kind === 'tool') out.push({ kind: 'tool', icon: '⚙', label: M.toolLine(e) });
    else if (e.kind === 'error') out.push({ kind: 'tool', icon: '✖', label: e.text });
  }
  flush();
  return out;
}

export { M as OcModel };
