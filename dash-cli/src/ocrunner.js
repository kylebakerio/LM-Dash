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
//
// 2026-12-07 (the dashboard's agent chats' 12-07 pieces, here too): opencode's question tool is offered and answered in
// Chat (answer / dismiss: opencode's own POST /question/:id/reply | reject); with no answer in 30 min the agent is told
// to go on with its best judgment, as lib/ocsessions.js does. A message sent while a turn runs is queued (edit / delete
// by id) and the queue goes in as ONE next turn when the turn ends. The task driver's tasks come from its own file
// (lib/ocsessions.js driverTasks).
import { createRequire } from 'node:module';
import os from 'node:os';
import { resolveTarget, launchBase, stateFile, agentPaths } from './opencode.js';

const require = createRequire(import.meta.url);
const C = require('../../lib/occonfig.js');
const { OcServe } = require('../../lib/ocserve.js');
const { driverTasks } = require('../../lib/ocsessions.js');
const M = require('../../ui/occhat/model.js');

export const QUESTION_TIMEOUT_MS = 30 * 60 * 1000;
const waitWords = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);
// the dashboard's own words (lib/ocsessions.js questionNote)
export const questionNote = (ms) => `(no answer within ${waitWords(ms)}: the user may be away. Go on with your best judgment, and at the end of your reply list this question and what you assumed.)`;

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
  constructor({ dir, target, settings = {}, paths, home = os.homedir(), env = process.env, ServeImpl = OcServe, onState = () => {}, questionTimeoutMs = QUESTION_TIMEOUT_MS, tasksMs = 2000 }) {
    Object.assign(this, { dir, target, paths, home, env, ServeImpl, onState, questionTimeoutMs, tasksMs });
    this.queue = [];             // [{id, text, variant}]: sent while a turn ran
    this.tasks = null;           // the task driver's {tasks} for the session
    this._qTimers = new Map();
    this._tasksTimer = null;
    this._lastVariant = null;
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

  snapshot() {
    return { status: this.status, error: this.error, dir: this.dir, state: this.state, settings: this.settings, target: this.target, launchDir: this.launch && this.launch.dir,
      queued: this.queue.map(({ id, text }) => ({ id, text })), tasks: this.tasks };
  }

  async start() {
    this.status = 'starting'; this.error = null; this._emit();
    try {
      // questions: Chat answers opencode's question tool (2026-12-07), so serve mode offers it
      this.launch = C.prepareLaunch({ base: launchBase(this.home), target: this.target, settings: this.settings, paths: this.paths, mode: 'serve', env: this.env, defaults: this.defaults, extra: { dir: this.dir, runner: 'dash-cli chat' }, questions: true });
      C.rememberDir(stateFile(this.home), this.dir);
      this.serve = new this.ServeImpl({ bin: C.opencodeBin(this.paths, this.env, this.home), cwd: this.dir, env: this.launch.env });
      this.serve.onExit = () => { if (this.status !== 'stopped') { this.status = 'error'; this.error = 'opencode exited'; LIVE.delete(this); this._emit(); } };
      LIVE.add(this); hookExit();
      await this.serve.start();
      this._close = this.serve.subscribe(this.dir, (evt) => this._event(evt));
      await this.newSession();
      this.status = 'ready';
      this._watchTasks();
    } catch (err) {
      this.status = 'error'; this.error = err.message;
      if (this.serve) { await this.serve.stop(); LIVE.delete(this); }
    }
    this._emit();
    return this.status === 'ready';
  }

  _event(evt) {
    if (!this.state) return;
    const wasBusy = !!this.state.busy;
    let next = M.reduce(this.state, evt);
    if (next === this.state) return;
    if (evt.type === 'question.asked' && evt.properties && evt.properties.id) next = this._armQuestion(next, evt.properties.id);
    else if (evt.type === 'question.replied' || evt.type === 'question.rejected') this._disarm(evt.properties && (evt.properties.requestID || evt.properties.id));
    this.state = next;
    this._emit();
    if (wasBusy && !next.busy) setImmediate(() => this._drain());
  }

  // ---- opencode's question tool
  _armQuestion(st, id) {
    this._disarm(id);
    const expiresAt = Date.now() + this.questionTimeoutMs;
    const t = setTimeout(() => { this._timeoutQuestion(id).catch(() => {}); }, this.questionTimeoutMs);
    if (t.unref) t.unref();
    this._qTimers.set(id, t);
    return { ...st, questions: (st.questions || []).map((q) => (q.id === id ? { ...q, expiresAt } : q)) };
  }
  _disarm(id) { if (this._qTimers.has(id)) { clearTimeout(this._qTimers.get(id)); this._qTimers.delete(id); } }
  async _timeoutQuestion(id) {
    this._qTimers.delete(id);
    const q = ((this.state && this.state.questions) || []).find((x) => x.id === id);
    if (!q || !this.serve) return;
    const typed = (q.questions || []).every((x) => x && x.custom !== false);
    if (typed) await this.serve.replyQuestion(id, this.dir, (q.questions.length ? q.questions : [null]).map(() => [questionNote(this.questionTimeoutMs)]));
    else await this.serve.rejectQuestion(id, this.dir);
  }
  answer(id, answers) { this._disarm(id); return this.serve.replyQuestion(id, this.dir, answers); }
  dismiss(id) { this._disarm(id); return this.serve.rejectQuestion(id, this.dir); }

  // ---- queued messages: sent while a turn runs, delivered as ONE next turn when it ends
  editQueued(id, text) {
    const q = this.queue.find((x) => x.id === id);
    if (!q) throw new Error('that message was already sent (or removed): it is no longer queued');
    if (!String(text || '').trim()) throw new Error('the text is empty: /del removes a queued message');
    q.text = String(text);
    this._emit();
  }
  removeQueued(id) {
    const n = this.queue.length;
    this.queue = this.queue.filter((x) => x.id !== id);
    if (this.queue.length === n) throw new Error('that message was already sent (or removed): it is no longer queued');
    this._emit();
  }
  _drain() {
    if (this.status !== 'ready' || !this.state || this.state.busy || !this.queue.length) return;
    const qs = this.queue.splice(0);
    const variant = qs.map((q) => q.variant).filter(Boolean).pop() || null;
    this.send(qs.map((q) => q.text).join('\n\n'), { variant }).catch(() => {});
  }

  // ---- the task driver's tasks (its own file, as the dashboard reads it)
  _watchTasks() {
    if (this._tasksTimer) return;
    const read = () => {
      if (!this.state || !this.state.sessionID) return;
      const t = driverTasks(this.state.sessionID, this.env, this.home);
      const sig = JSON.stringify(t);
      if (sig !== this._tasksSig) { this._tasksSig = sig; this.tasks = t; this._emit(); }
    };
    read();
    this._tasksTimer = setInterval(read, this.tasksMs);
    if (this._tasksTimer.unref) this._tasksTimer.unref();
  }

  async newSession() {
    const ses = await this.serve.createSession(this.dir);
    this.queue = [];
    this.tasks = null;
    this._tasksSig = null;
    this.state = M.initial(ses.id);
    this._emit();
    return ses.id;
  }

  // One message; the answer arrives on the event stream. variant: the thinking level ('default' sends none).
  async send(text, { variant = null } = {}) {
    if (this.status !== 'ready') throw new Error(`opencode is ${this.status}${this.error ? `: ${this.error}` : ''}`);
    if (this.state && this.state.busy) {
      const id = Math.random().toString(16).slice(2, 14).padEnd(12, '0');
      this.queue.push({ id, text: String(text), variant });
      this._emit();
      return { queued: true, id };
    }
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

  abort() {
    for (const id of [...this._qTimers.keys()]) this._disarm(id);   // the serve's abort rejects opencode's pending questions
    return this.state && this.serve ? this.serve.abort(this.state.sessionID, this.dir) : Promise.resolve();
  }

  reply(id, reply) { return this.serve.replyPermission(id, this.dir, reply); }

  async stop() {
    this.status = 'stopped';
    for (const id of [...this._qTimers.keys()]) this._disarm(id);
    if (this._tasksTimer) { clearInterval(this._tasksTimer); this._tasksTimer = null; }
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
