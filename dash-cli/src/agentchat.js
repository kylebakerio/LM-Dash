// The dashboard's agent chats in the terminal's Chat (2026-12-07, Kyle: "bring the cli tool up to speed"). The web chat's
// Agent / Lab modes (ui/occhat/index.js) are chats the DASHBOARD runs -- opencode, Claude Code or agy sessions in a
// folder, or a plugin's pinned chat (the bench plugin's Lab manager) -- reached through its /api/oc routes
// (lib/ocroutes.js). This is their client: the first message, the owner's cookie, a chat's event stream and its actions.
//
// THE FIRST MESSAGE (a silent handshake, as on the web): in Agent or Lab mode a new conversation's first message goes to
// POST /api/oc/first. The server decides; {plain: true} means the message is a plain chat message (the caller sends it
// to the model as it would have without the mode, and nothing is said), {opencode: true, chat} opens the chat. A route
// that does not answer leaves the message with the caller, unsent.
//
// THE OWNER: the chat belongs to whoever passed (an oc_owner cookie the server sets, a fresh one on every pass). It is
// kept in memory only, never written anywhere, and sent on every call on a chat, its event stream included -- as a
// browser would. A CLI started again has none: its chats are gone from it, as they are from a reloaded page.
//
// A CHAT'S EVENTS (GET /api/oc/chats/:id/events): a snapshot first ({type:'lldash.snapshot', chat, state}), then
// opencode's events reduced by ui/occhat/model.js (the reducer every client shares), and the dashboard's own lldash.*
// events, handled here as ui/occhat/index.js's handleEvent handles them. The stream reconnects by itself (a dashboard
// restart: the server loads the chat again and sends a new snapshot); a 404 means the chat is not there any more.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const M = require('../../ui/occhat/model.js');

const COOKIE_RE = /(?:^|[;,]\s*)oc_owner=([A-Za-z0-9_-]{20,128})/;
/** The owner's token from a response's Set-Cookie lines, or null. */
export function cookieFrom(setCookies) {
  for (const c of setCookies || []) { const m = COOKIE_RE.exec(String(c)); if (m) return m[1]; }
  return null;
}

export const LOAD_GIVE_UP_MS = 20000;
const MAX_BACKOFF_MS = 30000;

/** Why a call on a chat failed, as an Error with the server's words and its status. */
function httpError(r, what) {
  const e = new Error((r.data && r.data.error) || `${what}: HTTP ${r.status}`);
  e.status = r.status;
  return e;
}

// The interaction modes of the dashboard's agent chats (2026-12-08; the 8 GB kit's plugin), in a word, and /mode's names.
export const MODE_WORDS = { autonomous: 'autonomous', 'plan-first': 'plan first', interactive: 'interactive' };
export function modeWord(mode) { return MODE_WORDS[mode] || null; }
// /mode's argument: a mode's id, a word of it ("plan"), or its first letter (a / p / i), as llm-launch asks; else null
export function parseMode(arg) {
  const v = String(arg || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!v) return null;
  return Object.keys(MODE_WORDS).find((m) => m === v || m.startsWith(v) || m.split('-')[0] === v) || null;
}

export class AgentChats {
  constructor({ client, onChange = () => {}, now = () => Date.now(), timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
    Object.assign(this, { client, onChange, now, timers });
    this.owner = null;          // the oc_owner cookie's value: this process's memory only
    this.convs = new Map();     // chat id -> AgentConv
  }

  headers() { return this.owner ? { Cookie: `oc_owner=${this.owner}` } : {}; }
  noteCookie(r) { const t = cookieFrom(r && r.setCookies); if (t) this.owner = t; }

  /** Are agent chats set up on this dashboard (GET /api/oc/status): {enabled, hint, backends, pinned, launch, defaults...}. */
  async status() {
    try {
      const r = await this.client.request('GET', '/api/oc/status', undefined, { timeoutMs: 8000 });
      return r.ok && r.data && typeof r.data === 'object' ? r.data : null;
    } catch { return null; }
  }

  /**
   * A new conversation's first message. -> {kind}:
   *   'plain'   the server says it is a plain message: send it as one (say nothing)
   *   'chat'    an agent chat opened: {conv, greeting}
   *   'error'   the chat could not open: {greeting, error}
   *   'later' / 'busy'   try again later: {error} (the server's own words)
   *   'none'    no answer: keep the message, unsent
   */
  async first(text, settings = {}) {
    let r;
    try {
      r = await this.client.request('POST', '/api/oc/first', { text, settings }, { headers: this.headers(), timeoutMs: 60000 });
    } catch { return { kind: 'none' }; }
    if (r.status === 429) return { kind: 'later', error: (r.data && r.data.error) || 'try again later', retryAfter: r.retryAfter };
    if (r.status === 503) return { kind: 'busy', error: (r.data && r.data.error) || 'busy, try again' };
    if (!r.ok || !r.data || typeof r.data !== 'object') return { kind: 'none' };
    if (r.data.plain === true) return { kind: 'plain' };
    if (r.data.opencode !== true) return { kind: 'none' };
    this.noteCookie(r);
    const greeting = typeof r.data.greeting === 'string' ? r.data.greeting : null;
    if (r.data.error || !r.data.chat || !r.data.chat.id) return { kind: 'error', greeting, error: r.data.error || 'the chat did not open' };
    const conv = this.open(r.data.chat, { greeting });
    return { kind: 'chat', conv, greeting };
  }

  /** The conversation for a chat (opened once; its stream starts at once). */
  open(chat, { greeting = null } = {}) {
    let conv = this.convs.get(chat.id);
    if (!conv) {
      conv = new AgentConv(this, chat);
      this.convs.set(chat.id, conv);
      conv.greeting = greeting;
      conv.connect();
    }
    return conv;
  }

  get(id) { return this.convs.get(id) || null; }
  list() { return [...this.convs.values()]; }

  /** Forget a chat: the dashboard drops it (opencode keeps the session on disk), and so does this list. */
  async forget(id) {
    const conv = this.convs.get(id);
    if (!conv) return false;
    conv.close();
    this.convs.delete(id);
    try { await this.client.request('DELETE', `/api/oc/chats/${id}`, undefined, { headers: this.headers() }); } catch { /* gone anyway */ }
    this.onChange(null, {});
    return true;
  }

  /** Every stream closed (the TUI is closing); the chats stay on the dashboard. */
  closeAll() { for (const c of this.convs.values()) c.close(); }
}

export class AgentConv {
  constructor(parent, chat) {
    this.parent = parent;
    this.chat = { ...chat };
    this.state = null;
    this.tasks = null;
    this.error = null;
    this.greeting = null;
    this.unread = 0;
    this.cfg = null;
    this.loading = { since: parent.now(), failed: null };
    this.streaming = false;
    this._closed = false;
    this._ac = null;
    this._attempts = 0;
    this._retry = null;
    this._watch = null;
  }

  get id() { return this.chat.id; }
  get busy() { return !!(this.state && this.state.busy); }
  get backend() { return this.chat.backend || 'opencode'; }
  /** The title the switcher shows: the pinned chat's own, else "agent · <folder>" and its interaction mode in a word
   *  (2026-12-08: only where the dashboard's agent chats have modes -- the 8 GB kit's plugin). */
  get title() {
    if (this.chat.pinned) return this.chat.title || 'Lab manager';
    const base = this.chat.dir ? String(this.chat.dir).split('/').filter(Boolean).pop() : '';
    const mode = modeWord(this.chat.settings && this.chat.settings.mode);
    return `agent${base ? ` · ${base}` : ''}${mode ? ` · ${mode}` : ''}`;
  }

  _changed(info = {}) { this.parent.onChange(this, info); }

  // ---- the event stream
  connect() {
    if (this._closed || this.streaming) return;
    const T = this.parent.timers;
    if (!this._watch && this.loading && !this.loading.failed) {
      this._watch = T.setInterval(() => {
        if (!this.loading || this.loading.failed) { T.clearInterval(this._watch); this._watch = null; return; }
        if (this.parent.now() - this.loading.since >= LOAD_GIVE_UP_MS) {
          this.loading = { ...this.loading, failed: `nothing arrived in ${LOAD_GIVE_UP_MS / 1000} s (the dashboard may be busy or restarting)` };
          T.clearInterval(this._watch); this._watch = null;
        }
        this._changed();
      }, 1000);
      if (this._watch && this._watch.unref) this._watch.unref();
    }
    this._read().catch(() => {});
  }

  async _read() {
    const ac = new AbortController();
    this._ac = ac;
    this.streaming = true;
    let res;
    try {
      res = await this.parent.client.openStream(`/api/oc/chats/${this.id}/events`, { headers: this.parent.headers(), signal: ac.signal });
    } catch {
      this.streaming = false;
      if (!this._closed) this._again();
      return;
    }
    if (res.status === 404) {
      this.streaming = false;
      this._gone();
      return;
    }
    if (!res.ok || !res.body) {
      this.streaming = false;
      if (!this._closed) this._again();
      return;
    }
    this._attempts = 0;
    const dec = new TextDecoder();
    let rest = '';
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const parsed = M.parseSSE(rest + dec.decode(value, { stream: true }));
        rest = parsed.rest;
        for (const e of parsed.events) this.handle(e);
      }
    } catch { /* dropped: reconnect below */ }
    this.streaming = false;
    if (!this._closed) this._again();
  }

  _again() {
    const T = this.parent.timers;
    this._attempts += 1;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(this._attempts - 1, 5));
    this._retry = T.setTimeout(() => { this._retry = null; if (!this._closed) this._read().catch(() => {}); }, delay);
    if (this._retry && this._retry.unref) this._retry.unref();
    this._changed();
  }

  _gone() {
    this.error = 'this agent chat is not on the dashboard any more (/forget removes it from the list)';
    if (this.loading) this.loading = { ...this.loading, failed: 'the dashboard does not have this chat' };
    this._changed();
  }

  close() {
    this._closed = true;
    const T = this.parent.timers;
    if (this._ac) { try { this._ac.abort(); } catch { /* gone */ } }
    if (this._retry) { T.clearTimeout(this._retry); this._retry = null; }
    if (this._watch) { T.clearInterval(this._watch); this._watch = null; }
  }

  /**
   * One event from the chat's stream (ui/occhat/index.js handleEvent, as it is there). -> { replied, asked }: a turn
   * that ended here (not by a snapshot), a question the agent asked -- what the caller counts as unread off screen.
   */
  handle(e) {
    if (!e || typeof e !== 'object') return { replied: false, asked: false };
    const wasBusy = this.busy;
    if (e.type === 'lldash.snapshot') {
      this.loading = null;
      this.state = e.state || M.initial(null);
      this.chat = { ...this.chat, ...(e.chat || {}) };
      this.error = null;
    } else if (e.type === 'lldash.tasks') this.tasks = { tasks: Array.isArray(e.tasks) ? e.tasks : [] };
    else if (e.type === 'lldash.sent') {
      this.state = { ...M.noteSent(this.state || M.initial(null), e.text), busy: true };
      const q = [...(this.chat.queued || [])];
      const i = q.findIndex((x) => (x && typeof x === 'object' ? x.text : x) === e.text);   // a queued message went in
      if (i >= 0) { q.splice(i, 1); this.chat = { ...this.chat, queued: q }; }
    } else if (e.type === 'lldash.automated') {
      if (this.state && Array.isArray(e.details)) this.state = { ...this.state, details: { ...(this.state.details || {}), [e.text]: e.details } };
    } else if (e.type === 'lldash.queued') this.chat = { ...this.chat, queued: [...(this.chat.queued || []), e.id ? { id: e.id, text: e.text } : e.text] };
    else if (e.type === 'lldash.queue') this.chat = { ...this.chat, queued: Array.isArray(e.queued) ? e.queued : [] };
    else if (e.type === 'lldash.error') this.error = e.error;
    else if (e.type === 'lldash.question') {
      if (this.state) this.state = { ...this.state, questions: (this.state.questions || []).map((q) => (q.id === e.id ? { ...q, expiresAt: e.expiresAt } : q)) };
    } else if (e.type === 'lldash.settings') this.chat = { ...this.chat, settings: e.settings };
    else if (e.type === 'lldash.controls') this.chat = { ...this.chat, controls: e.controls };
    else if (this.state) this.state = M.reduce(this.state, e);
    const info = { replied: e.type !== 'lldash.snapshot' && wasBusy && !this.busy, asked: e.type === 'question.asked' };
    this._changed(info);
    return info;
  }

  // ---- what the chat's owner does
  async _post(action, body) {
    const r = await this.parent.client.request('POST', `/api/oc/chats/${this.id}/${action}`, body, { headers: this.parent.headers() });
    this.parent.noteCookie(r);
    if (r.status === 404) { this._gone(); throw httpError(r, action); }
    if (!r.ok) throw httpError(r, action);
    return r.data || {};
  }

  /** A message: the next turn, or queued by the dashboard while one runs. interrupt: the running turn stops first. */
  prompt(text, variant = 'default', { interrupt = false, images = null } = {}) {
    this.error = null;
    return this._post('prompt', { text, variant: variant || 'default', ...(interrupt ? { interrupt: true } : {}), ...(images && images.length ? { images } : {}) });
  }
  abort() { return this._post('abort', {}); }
  reply(requestId, reply) { return this._post('permission', { requestId, reply }); }
  answer(requestId, answers) { return this._post('question', { requestId, answers }); }
  dismiss(requestId) { return this._post('question', { requestId, reject: true }); }
  async queueEdit(id, text) { const d = await this._post('queue', { id, text }); this.chat = { ...this.chat, queued: d.queued || [] }; this._changed(); return d.queued || []; }
  async queueDelete(id) { const d = await this._post('queue', { id, delete: true }); this.chat = { ...this.chat, queued: d.queued || [] }; this._changed(); return d.queued || []; }
  async settings(s) { const d = await this._post('settings', { settings: s }); if (d.chat) this.chat = { ...this.chat, ...d.chat }; this._changed(); return this.chat; }
  async control(key, value) { const d = await this._post('control', { key, value }); if (d.chat) this.chat = { ...this.chat, ...d.chat }; this._changed(); return this.chat; }
  async switchBackend(backend) { const d = await this._post('backend', { backend }); if (d.chat) this.chat = { ...this.chat, ...d.chat }; this._changed(); return this.chat; }

  /** What the chat's settings show (GET .../config): its thinking levels, the agents, the model. Kept on the chat. */
  async loadConfig() {
    try {
      const r = await this.parent.client.request('GET', `/api/oc/chats/${this.id}/config`, undefined, { headers: this.parent.headers() });
      this.parent.noteCookie(r);
      if (r.ok && r.data) { this.cfg = r.data; this._changed(); }
    } catch { /* keep what we had */ }
    return this.cfg;
  }
}
