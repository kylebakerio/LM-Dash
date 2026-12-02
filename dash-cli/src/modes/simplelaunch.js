// The TUI's Simple launch (2026-12-02, Kyle: "likewise the cli tool should have simple vs advanced mode"): the Launch tab
// in its Simple form -- one short screen in the 8 GB kit's llm-launch order: the model (the tested setups, GET
// /api/launch/simple), its context (the model's tested variants: sibling profiles, never a changed context), its thinking
// level where the template takes one, how the agent works and the sidebar (the kit) or the configured parts (the lab),
// Start; the launch's progress, ready with its URL or failed with its reason; o opens opencode on it (the TUI closes,
// opencode runs in this terminal, and "Stop the model server?" comes after, as llm-launch does it); x stops it; every saved
// config one Enter from starting. a switches to Advanced (src/modes/launch.js, unchanged). Starts go through startProfile
// (/api/start: its allowlist and guards), as `lldash-cli start` does.
import { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { h } from '../h.js';
import { KeymapBar } from '../components/statusbar.js';
import { useAppStore } from '../state.js';
import { startProfile, stopServer } from '../startstop.js';
import { savedMenuLines, launchOptions, agentLine, defaultVariant, engineNote } from '../simplelaunch.js';
import { createRequire } from 'node:module';

// the GUI's progress reading (a classic script: required, not imported)
const { progress, started, refused, seconds, selectionFor, startOverrides, thinkingLabel } = createRequire(import.meta.url)('../../../ui/simplelaunch/model.js');
const SOURCE = { kit: 'tested on 8 GB (the kit)', tested: 'tested', recent: 'used recently' };
const cycle = (list, cur, d) => { const i = Math.max(0, list.indexOf(cur)); return list[(i + d + list.length) % list.length]; };

export function SimpleLaunch({ appStore, client, modeGateRef, visible = true, onAdvanced, onOpenOpencode, now = () => Date.now() }) {
  const s = useAppStore(appStore);
  const { stdout } = useStdout();
  const rows = (stdout && stdout.rows) || 30;
  const cols = (stdout && stdout.columns) || 100;
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [choice, setChoice] = useState({ model: null, profile: null, thinking: 'default', mode: null, sidebar: true });
  const [focus, setFocus] = useState(0);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);          // { text, onYes }: a y/n question
  const [note, setNote] = useState(null);        // { ok, text }
  const [prog, setProg] = useState(() => progress(null, null, now()));
  const [, tick] = useState(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  async function load() {
    try {
      const c = await client.getJson('/api/launch/simple');
      if (!mounted.current) return;
      setCatalog(c);
      setLoadError(null);
      setChoice((ch) => ({ ...ch, ...selectionFor(c, ch.model ? ch : null), mode: ch.mode || (c.agent && c.agent.modeDefault) || null }));
    } catch (err) { if (mounted.current) setLoadError(err.message); }
  }
  useEffect(() => { load(); }, []);

  // the status stream (the store's server frame) as the launch's progress; a new "recently used" after a start
  const srv = s.server || {};
  useEffect(() => {
    setProg((p) => {
      const next = progress(p, { state: srv.state, error: srv.error, model: srv.model, launchConfig: srv.launchConfig, launchCommand: srv.launchCommand }, now());
      if (next.phase !== p.phase && (next.phase === 'ready' || next.phase === 'idle')) load();
      return next;
    });
  }, [srv.state, srv.error]);
  useEffect(() => {
    if (prog.phase !== 'starting' && prog.phase !== 'loading') return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [prog.phase]);

  if (modeGateRef) modeGateRef.current = !!ask || busy;

  const agent = (catalog && catalog.agent) || { source: 'none' };
  const models = (catalog && catalog.models) || [];
  const saved = (catalog && catalog.saved) || [];
  const m = models.find((x) => x.key === choice.model) || null;
  const v = m ? (m.variants.find((x) => x.profile === choice.profile) || defaultVariant(m)) : null;
  const running = srv.state && srv.state !== 'stopped';

  // the focusable rows, top to bottom
  const fields = [];
  if (m) {
    fields.push({ kind: 'model' }, { kind: 'variant' });
    if (m.thinking) fields.push({ kind: 'thinking' });
  }
  if (agent.fixed && agent.modes) fields.push({ kind: 'mode' });
  if (agent.fixed && agent.sidebar) fields.push({ kind: 'sidebar' });
  if (agent.source === 'config') {
    if (agent.driverLabel) fields.push({ kind: 'driver' });
    if (agent.promptLabel) fields.push({ kind: 'prompt' });
    if (agent.defaults && agent.defaults.sidebar) fields.push({ kind: 'sidebar' });
  }
  if (m) fields.push({ kind: 'start' });
  const all = [...fields, ...saved.map((x, i) => ({ kind: 'saved', i })), { kind: 'advanced' }];
  const fi = Math.min(focus, all.length - 1);
  const cur = all[fi] || null;

  async function start(name, flags = {}) {
    if (running) { setNote({ ok: false, text: 'A model is running: x stops it first.' }); return; }
    setNote(null);
    setBusy(true);
    setProg((p) => started(p, name, now()));
    // a kit engine's thinking level (Inkling on PolyStrata) goes with the start; the model it belongs to decides
    const owner = models.find((x) => x.variants.some((y) => y.profile === name)) || null;
    const overrides = startOverrides(owner, owner && m && owner.key === m.key ? choice : {});
    try {
      await startProfile(client, name, { force: !!flags.force, anyway: !!flags.anyway, wait: false, overrides });
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (/--force to start anyway/.test(msg) && !flags.force) {
        setProg((p) => ({ ...p, phase: 'idle' }));
        setAsk({ text: `${msg.replace(/\s*\(--force[^)]*\)/, '')} Start anyway (the queue item loses the card)?`, onYes: () => start(name, { ...flags, force: true }) });
      } else if (/--anyway to try/.test(msg) && !flags.anyway) {
        setProg((p) => ({ ...p, phase: 'idle' }));
        setAsk({ text: `${msg.replace(/\s*\(--anyway[^)]*\)/, '')} Start it as saved anyway?`, onYes: () => start(name, { ...flags, anyway: true }) });
      } else setProg((p) => refused(p, msg));
    } finally { if (mounted.current) setBusy(false); }
  }

  function change(d) {
    if (!cur) return;
    if (cur.kind === 'model' && models.length) { const k = cycle(models.map((x) => x.key), choice.model, d); setChoice((c) => ({ ...c, ...selectionFor(catalog, { model: k }) })); }
    else if (cur.kind === 'variant' && m) setChoice((c) => ({ ...c, profile: cycle(m.variants.map((x) => x.profile), v.profile, d) }));
    else if (cur.kind === 'thinking' && m && m.thinking) setChoice((c) => ({ ...c, thinking: cycle(m.thinking.levels, m.thinking.levels.includes(c.thinking) ? c.thinking : m.thinking.default, d) }));
    else if (cur.kind === 'mode') setChoice((c) => ({ ...c, mode: cycle(agent.modes.map((x) => x.id), c.mode || agent.modeDefault, d) }));
    else if (cur.kind === 'sidebar') setChoice((c) => ({ ...c, sidebar: c.sidebar === false }));
    else if (cur.kind === 'driver' || cur.kind === 'prompt') {
      const dflt = !!(agent.defaults || {})[cur.kind];
      setChoice((c) => ({ ...c, [cur.kind]: !(c[cur.kind] !== undefined ? c[cur.kind] : dflt) }));
    }
  }

  useInput((input, key) => {
    if (!visible) return;
    if (ask) {
      if (input === 'y') { const cb = ask.onYes; setAsk(null); if (cb) cb(); }
      else if (input === 'n' || key.escape || input === 'q') setAsk(null);
      return;
    }
    if (busy || (key.ctrl && input !== 'c')) return;
    if (key.upArrow || input === 'k') setFocus(Math.max(0, fi - 1));
    else if (key.downArrow || input === 'j') setFocus(Math.min(all.length - 1, fi + 1));
    else if (key.leftArrow || input === 'h') change(-1);
    else if (key.rightArrow || input === 'l' || input === ' ') change(1);
    else if (key.return) {
      if (!cur) return;
      if (cur.kind === 'advanced') onAdvanced && onAdvanced();
      else if (cur.kind === 'saved') start(saved[cur.i].name);
      else if (v) {
        if (!v.runnable) setAsk({ text: `${v.profile} can't run here as saved: ${v.reason || 'unavailable'}. Start it anyway?`, onYes: () => start(v.profile, { anyway: true }) });
        else start(v.profile);
      }
    }
    else if (input === 'a') onAdvanced && onAdvanced();
    else if (input === 'o') {
      // a kit engine's level is the server's: opencode gets none
      if (prog.phase === 'ready' || srv.state === 'ready') onOpenOpencode && onOpenOpencode(launchOptions(m && m.thinking && m.thinking.start ? { ...choice, thinking: 'default' } : choice, agent));
      else setNote({ ok: false, text: 'No model is ready yet: Start one first.' });
    }
    else if (input === 'x') { if (running) setAsk({ text: 'Stop the model server?', onYes: () => stopServer(client).catch((e) => setNote({ ok: false, text: e.message })) }); }
    else if (input === 'r') load();
  });

  if (!visible) return null;

  // ---- drawing
  const label = (text) => h(Text, { dimColor: true }, text.padEnd(10));
  // the marker, the label and the value keep their width; only the note on the right is cut to fit
  const row = (i, title, body, side = '') => {
    const f = fi === i;
    return h(Box, { key: `f${i}` },
      h(Box, { flexShrink: 0 },
        h(Text, { color: f ? 'cyan' : undefined }, f ? ' ▸ ' : '   '),
        label(title),
        h(Text, { bold: f, color: f ? 'cyan' : undefined }, body)),
      side ? h(Box, { flexShrink: 1 }, h(Text, { dimColor: true, wrap: 'truncate-end' }, `   ${side}`)) : null);
  };
  const out = [];
  out.push(h(Box, { key: 'title' }, h(Text, { bold: true }, ' Simple launch'), h(Text, { dimColor: true }, '  the tested setups · a: Advanced (the full launch screens)')));
  out.push(h(Text, { key: 'sp0' }, ' '));
  if (!catalog) out.push(h(Text, { key: 'load', color: loadError ? 'red' : undefined, dimColor: !loadError }, loadError ? ` Could not read the launch list: ${loadError}` : ' loading…'));
  else if (!m) out.push(h(Text, { key: 'none', dimColor: true }, ' No tested setups here yet: start a saved config below, or set one up in Advanced (a) and save it.'));
  fields.forEach((f, i) => {
    if (f.kind === 'model') out.push(row(i, 'Model', `‹ ${m.label} ›`, `${SOURCE[m.source] || ''}${engineNote(m)} · ${m.variants.length} setup${m.variants.length === 1 ? '' : 's'} (${models.indexOf(m) + 1}/${models.length})`));
    else if (f.kind === 'variant') out.push(row(i, 'Context', `‹ ${v.short || v.label} ›`, v.runnable ? [v.kv ? `KV ${v.kv}` : null, v.isDefault ? 'suggested' : null].filter(Boolean).join(' · ') : `can't run here: ${v.reason}`));
    else if (f.kind === 'thinking') {
      const lv = m.thinking.levels.includes(choice.thinking) ? choice.thinking : m.thinking.default;
      out.push(row(i, 'Thinking', `‹ ${thinkingLabel(m.thinking, lv)} ›`, m.thinking.start ? 'sent with the start · higher levels write more tokens' : 'higher levels write more tokens'));
    }
    else if (f.kind === 'mode') {
      const md = agent.modes.find((x) => x.id === (choice.mode || agent.modeDefault)) || agent.modes[0];
      out.push(row(i, 'Agent', `‹ ${md.label}${md.untested ? ' (untested)' : ''} ›`, md.note));
    }
    else if (f.kind === 'sidebar') out.push(row(i, 'Sidebar', `[${choice.sidebar === false ? ' ' : 'x'}] task list in opencode's window`));
    else if (f.kind === 'driver' || f.kind === 'prompt') {
      const on = choice[f.kind] !== undefined ? choice[f.kind] : !!(agent.defaults || {})[f.kind];
      out.push(row(i, f.kind === 'driver' ? 'Driver' : 'Prompt', `[${on ? 'x' : ' '}] ${f.kind === 'driver' ? agent.driverLabel : `system prompt ${agent.promptLabel}`}`));
    }
    else if (f.kind === 'start') {
      out.push(h(Box, { key: 'agentline' }, h(Text, null, '   '), label('opencode'), h(Text, { dimColor: true, wrap: 'truncate-end' }, agentLine(agent))));
      out.push(row(i, '', running ? '[ Start ]  (a model is running: x stops it)' : busy ? '[ Starting… ]' : '[ Start ]'));
    }
  });
  for (const p of (agent.problems || []).slice(0, 2)) out.push(h(Text, { key: `pb${p}`, color: 'red', wrap: 'truncate-end' }, ` ${p}`));
  out.push(h(Text, { key: 'sp1' }, ' '));

  // the launch's state
  const ph = prog.phase === 'idle' && srv.state === 'ready' ? 'ready' : prog.phase;
  if (ph === 'starting' || ph === 'loading') out.push(h(Text, { key: 'st', color: 'yellow' }, ` ● ${ph === 'loading' ? 'loading the model' : 'starting'}${prog.profile ? ` ${prog.profile}` : ''}… ${seconds(prog, now())} s`));
  else if (ph === 'ready') {
    out.push(h(Box, { key: 'st' }, h(Text, { color: 'green' }, ' ● ready '), h(Text, { wrap: 'truncate-end' }, `${String(srv.model || prog.model || '').split('/').pop()}  ${prog.url || ''}`)));
    out.push(h(Text, { key: 'st2', dimColor: true }, '   o: open it in opencode (in this terminal; the TUI closes)   x: stop it'));
  } else if (ph === 'failed') {
    out.push(h(Text, { key: 'st', color: 'red', wrap: 'wrap' }, ` ● did not start: ${prog.error || 'see the dashboard\'s Server logs'}`));
    out.push(h(Text, { key: 'st2', dimColor: true }, '   a smaller context needs less memory; Advanced (a) changes the setup'));
  } else if (ph === 'stopping') out.push(h(Text, { key: 'st', color: 'yellow' }, ' ● stopping…'));
  else out.push(h(Text, { key: 'st', dimColor: true }, ' ○ no model running'));
  if (note) out.push(h(Text, { key: 'note', color: note.ok ? 'green' : 'red' }, ` ${note.text}`));
  if (ask) out.push(h(Text, { key: 'ask', color: 'yellow', wrap: 'wrap' }, ` ${ask.text} (y/n)`));
  out.push(h(Text, { key: 'sp2' }, ' '));

  // saved configs: a window around the focus that fits the terminal
  const lines = savedMenuLines(saved, now()).map((l) => l.replace(/^\s+\d+\)\s/, ''));
  const room = Math.max(3, rows - 3 /* app header */ - out.length - 4 /* title, advanced, keymap */);
  const first = Math.max(0, Math.min(saved.length - room, (cur && cur.kind === 'saved' ? cur.i : 0) - Math.floor(room / 2)));
  out.push(h(Text, { key: 'svt', bold: true }, ` Saved configs (${saved.length}) `, h(Text, { dimColor: true, bold: false }, '— Enter starts one as saved')));
  for (let i = first; i < Math.min(saved.length, first + room); i++) {
    const f = cur && cur.kind === 'saved' && cur.i === i;
    out.push(h(Text, { key: `sv${i}`, color: f ? 'cyan' : saved[i].runnable === false ? 'gray' : undefined, bold: f, wrap: 'truncate-end' }, `${f ? ' ▸ ' : '   '}${lines[i].slice(0, cols - 4)}`));
  }
  const fa = cur && cur.kind === 'advanced';
  out.push(h(Text, { key: 'adv', color: fa ? 'cyan' : undefined, bold: fa }, `${fa ? ' ▸ ' : '   '}Advanced: the full launch screens (a)`));
  out.push(h(KeymapBar, { key: 'keys', hints: ask ? [['y', 'yes'], ['n', 'no']] : [['↑/↓', 'move'], ['←/→', 'change'], ['Enter', 'start'], ['o', 'opencode'], ['x', 'stop'], ['a', 'advanced'], ['?', 'help'], ['q', 'quit']] }));
  return h(Box, { flexDirection: 'column' }, ...out);
}
