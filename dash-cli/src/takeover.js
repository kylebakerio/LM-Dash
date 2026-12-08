// When a card taken over for Chat goes back to the tests, above Chat's input (2026-12-07; the web's ui/takeoverclock).
// LAB ONLY: a card held for Chat is the bench plugin's take-over, so Chat makes this clock only when the dashboard runs
// the bench plugin (GET /api/plugins) -- without it there is no line, no /keep, and not one request to the lane routes.
//
// The line: "RX 7900 XTX #2 goes back to tests at 16:19 · /keep: 30 more min", one per record of GET /api/launch/lanes
// held for Chat (state 'yours' with a giveBackAt). Each record says where its actions go (docs/plugins.md "Lane
// actions"): keep {post, body, minutes, maxAheadMinutes}, presence {post}. The web module's own helpers decide (its
// exports: heldRecords, lineText, atLimit, shouldPing), loaded only once the bench plugin is known to be there.
//
// Presence = use of the card: sent at most once a minute, and only while Chat is on screen and a key was pressed in it
// within the last 3 minutes (a terminal left open is not use). The list is read every 45 s while Chat shows.
import chalk from 'chalk';

export const LIST = '/api/launch/lanes';
export const LIST_MS = 45 * 1000;
export const LIST_MIN_GAP_MS = 30 * 1000;

let helpers = null;
/**
 * The web module's pure helpers (ui/takeoverclock/index.js): imported on first use only. It is an ES module in a folder
 * whose package.json names no type, so Node warns (MODULE_TYPELESS_PACKAGE_JSON) on stderr as it loads it -- and stderr
 * lands on the TUI's screen. That one warning is dropped while it loads; every other warning goes through.
 */
export async function clockHelpers() {
  if (helpers) return helpers;
  const emit = process.emitWarning;
  process.emitWarning = function quiet(w, ...rest) {
    const code = (w && w.code) || (rest[0] && typeof rest[0] === 'object' ? rest[0].code : rest[1]);
    if (code === 'MODULE_TYPELESS_PACKAGE_JSON' || /Module type of .*takeoverclock/.test(String((w && w.message) || w))) return undefined;
    return emit.call(process, w, ...rest);
  };
  try { helpers = await import('../../ui/takeoverclock/index.js'); } finally { process.emitWarning = emit; }
  return helpers;
}

const hoursWords = (min) => (min % 60 === 0 ? `${min / 60} h` : `${min} min`);

export class TakeoverClock {
  constructor({ client, helpers: H, onChange = () => {}, now = () => Date.now() }) {
    Object.assign(this, { client, H, onChange, now });
    this.last = { lanes: [] };
    this.lastFetch = 0;
    this.lastInteraction = 0;
    this.lastPing = 0;
    this.busy = new Set();
    this.msg = new Map();
  }

  held() { return this.H.heldRecords(this.last); }

  async refresh() {
    this.lastFetch = this.now();
    try { this.last = (await this.client.getJson(LIST)) || { lanes: [] }; this.onChange(); } catch { /* the next run tries again */ }
  }

  /** A key in Chat: use of the card; the ping goes at once when a minute has passed. */
  interaction({ shown = true } = {}) {
    this.lastInteraction = this.now();
    return this.ping({ shown });
  }

  async ping({ shown = true } = {}) {
    const now = this.now();
    if (!this.H.shouldPing({ now, shown, visible: true, held: this.held().length > 0, lastInteraction: this.lastInteraction, lastPing: this.lastPing })) return false;
    this.lastPing = now;
    const urls = [...new Set(this.held().map((r) => r.presence && r.presence.post).filter(Boolean))];
    for (const url of urls) {
      try {
        const r = await this.client.postJson(url, {});
        if (r && Array.isArray(r.lanes)) this._apply(r.lanes);
      } catch { /* next minute */ }
    }
    return true;
  }

  _apply(list) {
    for (const x of list || []) {
      const rec = (this.last.lanes || []).find((l) => l.lane === x.lane);
      if (rec && x.giveBackAt) rec.giveBackAt = x.giveBackAt;
    }
    this.onChange();
  }

  /** "Keep 30 more min" for one held card (the only one, or `lane`). -> the words to show. */
  async keep(lane = null) {
    const held = this.held();
    const rec = lane ? held.find((r) => r.lane === lane) : held[0];
    if (!rec) return held.length > 1 ? `/keep <lane>: ${held.map((r) => r.lane).join(', ')}` : 'no card is held for Chat';
    if (!rec.keep) return 'that card cannot be kept longer';
    if (this.busy.has(rec.lane)) return 'keeping…';
    this.busy.add(rec.lane); this.msg.delete(rec.lane); this.onChange();
    try {
      const r = await this.client.postJson(rec.keep.post, rec.keep.body || { lane: rec.lane });
      if (r && r.ok) {
        rec.giveBackAt = r.giveBackAt || rec.giveBackAt;
        if (r.capped) this.msg.set(rec.lane, `kept as long as it can be: at most ${hoursWords(Number(rec.keep.maxAheadMinutes) || 180)} ahead`);
      } else this.msg.set(rec.lane, (r && (r.reason || r.error)) || 'it could not be kept');
    } catch (err) {
      this.msg.set(rec.lane, err.message);
    } finally {
      this.busy.delete(rec.lane);
      this.onChange();
    }
    return this.msg.get(rec.lane) || `${this.H.lineText(rec)}`;
  }

  /** The rows above Chat's input. */
  rows(width = 80) {
    const now = this.now();
    return this.held().map((rec) => {
      const k = rec.keep || null;
      const limit = k && this.H.atLimit(rec, now);
      const note = this.msg.get(rec.lane) || (limit ? `kept as long as it can be: at most ${hoursWords(Number(k.maxAheadMinutes))} ahead` : '');
      const act = k && !limit ? (this.busy.has(rec.lane) ? ' · keeping…' : ` · /keep: ${k.minutes || 30} more min`) : '';
      const text = `  ${this.H.lineText(rec)}${act}${note ? ` (${note})` : ''}`;
      return text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text;
    }).map((t) => chalk.yellow(t));
  }
}
