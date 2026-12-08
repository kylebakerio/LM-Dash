// The TUI's Simple launch (2026-12-02, Kyle: "likewise the cli tool should have simple vs advanced mode"): the Launch tab
// in its Simple form -- one short screen over the dashboard's tested setups (GET /api/launch/simple): every saved config
// one Enter from starting; the model picker in the 8 GB kit's llm-launch order -- the model, its context (the model's
// tested variants: sibling profiles, never a changed context), its thinking level where the template takes one, how the
// agent works and the sidebar (the kit) or the configured parts (the lab), Start; the launch's progress, ready with its
// URL or failed with its reason; o opens opencode on it (the TUI closes, opencode runs in this terminal, and "Stop the
// model server?" comes after, as llm-launch does it); x stops it. a switches to Advanced (src/modes/launch.js). Starts go
// through startProfile (/api/start: its allowlist and guards), as `lldash-cli start` does.
//
// Preset-first since 2026-12-07 (Kyle: "Simple launcher = preset configs first; model/context/thinking collapsed by
// default; while a model runs only Kill + the running config show, the rest collapsed"; the GUI's
// SimpleLaunchModel.panelLayout decides for both). Idle: the status when it has something to say, "Saved configs"
// first (each Enter starts it as saved), then a folded "Pick a model" row (Enter or → opens it; ← or Enter on its header
// folds it). While a model starts, loads, runs or stops: only its status (model, the config when started here, loading
// with seconds or ready with its URL, o, x -- not while stopping) and one folded "Other configs" row with the rest; when
// it stops the saved configs come back open.
import { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { h } from '../h.js';
import { KeymapBar } from '../components/statusbar.js';
import { useAppStore } from '../state.js';
import { startProfile, stopServer } from '../startstop.js';
import { savedMenuLines, launchOptions, agentLine, defaultVariant, engineNote, failHint } from '../simplelaunch.js';
import { wrapLines } from '../launchplan.js';
import { createRequire } from 'node:module';

// the GUI's progress reading and layout (a classic script: required, not imported)
const { progress, started, refused, seconds, selectionFor, startOverrides, thinkingLabel, panelLayout, runningNames } = createRequire(import.meta.url)('../../../ui/simplelaunch/model.js');
const SOURCE = { kit: 'tested on 8 GB (the kit)', tested: 'tested', recent: 'used recently' };
const cycle = (list, cur, d) => { const i = Math.max(0, list.indexOf(cur)); return list[(i + d + list.length) % list.length]; };
const APP_HEADER = 3;   // the app's status bar (2 rows) and the blank under it

// Key hints that fit one row of `cols` (a wrapped hint row moves everything above it): the first ones, as many as fit.
function fitHints(hints, cols) {
  const out = [];
  let w = 0;
  for (const [k, label] of hints) {
    const add = (out.length ? 2 : 0) + k.length + 2 + label.length;
    if (w + add > cols - 1) break;
    out.push([k, label]);
    w += add;
  }
  return out;
}

export function SimpleLaunch({ appStore, client, modeGateRef, visible = true, onAdvanced, onOpenOpencode, now = () => Date.now() }) {
  const s = useAppStore(appStore);
  const { stdout } = useStdout();
  const rows = (stdout && stdout.rows) || 30;
  const cols = (stdout && stdout.columns) || 100;
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [choice, setChoice] = useState({ model: null, profile: null, thinking: 'default', mode: null, sidebar: true });
  const [focusKey, setFocusKey] = useState(null);   // the focused row by its key ('saved:<name>', 'pickerHead', 'f:model', ...)
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);          // { text, onYes, onNo }: a y/n question
  const [note, setNote] = useState(null);        // { ok, text }
  const [prog, setProg] = useState(() => progress(null, null, now()));
  const [, tick] = useState(0);
  const mounted = useRef(true);
  // The folds (panelLayout): the saved configs open, the picker shut, "Other configs" shut. Kept here, not in state:
  // panelLayout hands them back each draw (a start shuts "Other configs", a stop opens the saved configs again).
  const folds = useRef({ saved: true, picker: false, others: false });
  const wasActive = useRef(null);
  useEffect(() => () => { mounted.current = false; }, []);
  // the rows are cut to the terminal's width here: draw again when it changes (Ink alone would re-wrap the old cut)
  useEffect(() => {
    if (!stdout || typeof stdout.on !== 'function') return undefined;
    const onResize = () => tick((n) => n + 1);
    stdout.on('resize', onResize);
    return () => { if (typeof stdout.off === 'function') stdout.off('resize', onResize); };
  }, [stdout]);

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

  // the layout: written back each draw (see `folds`)
  const L = panelLayout({ frame: srv, prog, open: folds.current, wasActive: wasActive.current });
  folds.current = L.open;
  wasActive.current = L.active;
  const setFold = (key, open) => { folds.current = { ...folds.current, [key]: open }; tick((n) => n + 1); };

  const agent = (catalog && catalog.agent) || { source: 'none' };
  const models = (catalog && catalog.models) || [];
  const saved = (catalog && catalog.saved) || [];
  const m = models.find((x) => x.key === choice.model) || null;
  const v = m ? (m.variants.find((x) => x.profile === choice.profile) || defaultVariant(m)) : null;
  const running = srv.state && srv.state !== 'stopped';

  // the picker's rows, top to bottom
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

  // the focusable rows, top to bottom, as the layout shows them
  const savedRows = saved.map((x, i) => ({ kind: 'saved', i, key: `saved:${x.name}` }));
  const pickerRows = [{ kind: 'pickerHead', key: 'pickerHead' }, ...(L.open.picker ? fields.map((f) => ({ ...f, key: `f:${f.kind}` })) : [])];
  const all = [];
  if (L.active) {
    all.push({ kind: 'othersHead', key: 'othersHead' });
    if (L.open.others) all.push(...savedRows, ...pickerRows);
  } else all.push(...savedRows, ...pickerRows);
  all.push({ kind: 'advanced', key: 'advanced' });
  const fi = Math.max(0, all.findIndex((r) => r.key === focusKey));
  const cur = all[fi] || null;
  const focusAt = (i) => { const r = all[Math.max(0, Math.min(all.length - 1, i))]; if (r) setFocusKey(r.key); };

  async function start(name, flags = {}) {
    if (running) { setNote({ ok: false, text: 'A model is running: x stops it first.' }); return; }
    setNote(null);
    setBusy(true);
    setProg((p) => started(p, name, now()));
    // a kit engine's thinking level (Inkling on PolyStrata) goes with the start; the model it belongs to decides
    const owner = models.find((x) => x.variants.some((y) => y.profile === name)) || null;
    const overrides = startOverrides(owner, owner && m && owner.key === m.key ? choice : {});
    try {
      const r = await startProfile(client, name, { force: !!flags.force, anyway: !!flags.anyway, allowBuildMismatch: !!flags.allowBuildMismatch, wait: false, overrides });
      // where it runs (the card, or the idle identical card it moved to): started() cleared the last one
      if (r && r.note && mounted.current) setProg((p) => ({ ...p, note: r.note }));
    } catch (err) {
      const msg = String((err && err.message) || err);
      if ((err && err.code === 'MODEL_BUILD_MISMATCH') || /--allow-build-mismatch to start anyway/.test(msg)) {
        // a build that cannot load this model (2026-12-07): the dashboard's reason stays on screen, the question under it
        const reason = msg.replace(/\s*\(--allow-build-mismatch[^)]*\)/, '');
        setProg((p) => refused(p, reason));
        if (!flags.allowBuildMismatch) setAsk({ text: 'Start anyway? It will most likely fail to load.', onYes: () => start(name, { ...flags, allowBuildMismatch: true }) });
      } else if (/--force to start anyway/.test(msg) && !flags.force) {
        setProg((p) => ({ ...p, phase: 'idle' }));
        setAsk({ text: `${msg.replace(/\s*\(--force[^)]*\)/, '')} Start anyway (the queue item loses the card)?`, onYes: () => start(name, { ...flags, force: true }) });
      } else if (/--anyway to try/.test(msg) && !flags.anyway) {
        setProg((p) => ({ ...p, phase: 'idle' }));
        setAsk({ text: `${msg.replace(/\s*\(--anyway[^)]*\)/, '')} Start it as saved anyway?`, onYes: () => start(name, { ...flags, anyway: true }) });
      } else setProg((p) => refused(p, /a model server is already running/.test(msg) ? 'A model is already running: x stops it first.' : msg));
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
  const foldOf = (r) => (r && r.kind === 'pickerHead' ? 'picker' : r && r.kind === 'othersHead' ? 'others' : null);

  useInput((input, key) => {
    if (!visible) return;
    if (ask) {
      if (input === 'y') { const cb = ask.onYes; setAsk(null); if (cb) cb(); }
      else if (input === 'n' || key.escape || input === 'q') { const cb = ask.onNo; setAsk(null); if (cb) cb(); }
      return;
    }
    if (busy || (key.ctrl && input !== 'c')) return;
    const fold = foldOf(cur);
    if (key.upArrow || input === 'k') focusAt(fi - 1);
    else if (key.downArrow || input === 'j') focusAt(fi + 1);
    else if (fold && (key.rightArrow || input === 'l' || input === ' ')) setFold(fold, true);
    else if (fold && (key.leftArrow || input === 'h')) setFold(fold, false);
    else if (key.leftArrow || input === 'h') change(-1);
    else if (key.rightArrow || input === 'l' || input === ' ') change(1);
    else if (key.return) {
      if (!cur) return;
      if (fold) setFold(fold, !L.open[fold]);
      else if (cur.kind === 'advanced') onAdvanced && onAdvanced();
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
    // x: stop while there is a server to stop (starting, loading, ready -- not while it is already stopping)
    else if (input === 'x') { if (L.kill) setAsk({ text: 'Stop the model server?', onYes: () => stopServer(client).catch((e) => setNote({ ok: false, text: e.message })) }); }
    else if (input === 'r') load();
  });

  if (!visible) return null;

  // ---- drawing (one terminal row per element: long texts are cut, or wrapped here into counted rows)
  const textW = Math.max(20, cols - 4);
  const label = (text) => h(Text, { dimColor: true }, text.padEnd(10));
  const marker = (f, indent = '') => h(Text, { color: f ? 'cyan' : undefined }, f ? `${indent} ▸ ` : `${indent}   `);
  // One row each, cut here to the terminal's width: the value keeps what it needs (cut last), the note on the right
  // gets what is left (or nothing) -- a wrapped row would move everything under it.
  const clip = (t, w) => (w <= 0 ? '' : t.length > w ? `${t.slice(0, Math.max(0, w - 1))}…` : t);
  const fieldRow = (r, title, body, side = '') => {
    const f = cur && cur.key === r.key;
    const room = cols - 1 - 5 - 10;
    const b = clip(body, room);
    const sideRoom = room - b.length - 3;
    return h(Box, { key: r.key },
      marker(f, '  '), label(title), h(Text, { bold: f, color: f ? 'cyan' : undefined }, b),
      side && sideRoom >= 8 ? h(Text, { dimColor: true, wrap: 'truncate-end' }, `   ${clip(side, sideRoom)}`) : null);
  };
  const foldRow = (r, text, side) => {
    const f = cur && cur.key === r.key;
    const open = L.open[foldOf(r)];
    const head = clip(`[${open ? '-' : '+'}] ${text}`, cols - 4);
    const sideRoom = cols - 1 - 3 - head.length - 2;
    return h(Box, { key: r.key },
      marker(f), h(Text, { bold: true, color: f ? 'cyan' : undefined, wrap: 'truncate-end' }, head),
      !open && side && sideRoom >= 8 ? h(Text, { dimColor: true, wrap: 'truncate-end' }, `  ${clip(side, sideRoom)}`) : null);
  };

  // the status: what is running, or why the last start failed
  const status = [];
  const names = runningNames(prog, srv);
  const ph = prog.phase === 'idle' && srv.state === 'ready' ? 'ready' : prog.phase;
  const noteLine = (key) => (prog.note ? h(Text, { key, color: /running on idle/i.test(prog.note) ? 'yellow' : undefined, dimColor: !/running on idle/i.test(prog.note), wrap: 'truncate-end' }, `   ${prog.note}`) : null);
  const keysLine = (key, o) => {
    const bits = [o ? 'o: open it in opencode (the TUI closes)' : null, L.kill ? 'x: stop it' : null].filter(Boolean);
    return bits.length ? h(Text, { key, dimColor: true, wrap: 'truncate-end' }, `   ${bits.join('   ')}`) : null;
  };
  const configLine = (key) => (names.config ? h(Text, { key, dimColor: true, wrap: 'truncate-end' }, `   config: ${names.config}`) : null);
  if (ph === 'starting' || ph === 'loading') {
    status.push(h(Text, { key: 'st', color: 'yellow', wrap: 'truncate-end' }, ` ● ${ph === 'loading' ? 'loading the model' : 'starting'}… ${seconds(prog, now())} s${names.model ? `  ${names.model}` : ''}`));
    status.push(configLine('stc'), noteLine('stn'), keysLine('stk', false));
  } else if (ph === 'ready') {
    // the URL on the same row when it fits, else on its own (it is what opencode or a client needs)
    const url = prog.url || '';
    const oneRow = 9 + names.model.length + 2 + url.length <= cols - 1;
    status.push(h(Box, { key: 'st' }, h(Text, { color: 'green' }, ' ● ready '), h(Text, { wrap: 'truncate-end' }, oneRow ? `${names.model}  ${url}` : names.model)));
    if (!oneRow && url) status.push(h(Text, { key: 'stu', wrap: 'truncate-end' }, `   ${url}`));
    status.push(configLine('stc'), noteLine('stn'), keysLine('stk', true));
  } else if (ph === 'stopping') {
    status.push(h(Text, { key: 'st', color: 'yellow', wrap: 'truncate-end' }, ` ● stopping${names.model ? ` ${names.model}` : ''}…`));
  } else if (ph === 'failed') {
    const why = String(prog.error || 'see the dashboard\'s Server logs').replace(/^Not started:\s*/, '');
    wrapLines(`● did not start: ${why}`, textW, 5).forEach((ln, i) => status.push(h(Text, { key: `st${i}`, color: 'red' }, ` ${i ? '  ' : ''}${ln}`)));
    wrapLines(failHint(prog.error, { tui: true }), textW - 2, 2).forEach((ln, i) => status.push(h(Text, { key: `sth${i}`, dimColor: true }, `   ${ln}`)));
    status.push(keysLine('stk', false));
  }
  if (note) status.push(h(Text, { key: 'note', color: note.ok ? 'green' : 'red', wrap: 'truncate-end' }, ` ${note.text}`));
  if (ask) wrapLines(`${ask.text} (y/n)`, textW, 3).forEach((ln, i) => status.push(h(Text, { key: `ask${i}`, color: 'yellow' }, ` ${ln}`)));
  const statusRows = status.filter(Boolean);

  // the picker (its header, and its rows when open)
  const picker = [];
  const pickerSide = m ? `${m.label}${v ? ` · ${v.short || v.label}` : ''}` : 'no tested setups yet';
  for (const r of pickerRows) {
    if (r.kind === 'pickerHead') { picker.push(foldRow(r, 'Pick a model (context, thinking, agent)', pickerSide)); continue; }
    if (r.kind === 'model') picker.push(fieldRow(r, 'Model', `‹ ${m.label} ›`, `${SOURCE[m.source] || ''}${engineNote(m)} · ${m.variants.length} setup${m.variants.length === 1 ? '' : 's'} (${models.indexOf(m) + 1}/${models.length})`));
    // each variant names its build (2026-12-07: a profile is a tested model + build pair; the card is picked at Start) --
    // on a row of its own under the context, as the web's note under its select: a lab profile's label is long
    else if (r.kind === 'variant') {
      picker.push(fieldRow(r, 'Context', `‹ ${v.short || v.label} ›`));
      const facts = v.runnable ? [v.kv ? `KV ${v.kv}` : null, v.build ? `build ${v.build}` : null, v.isDefault ? 'suggested' : null].filter(Boolean).join(' · ') : `can't run here: ${v.reason || 'unavailable'}`;
      if (facts) picker.push(h(Text, { key: 'facts', color: v.runnable ? undefined : 'yellow', dimColor: v.runnable, wrap: 'truncate-end' }, `${' '.repeat(15)}${clip(facts, cols - 16)}`));
    }
    else if (r.kind === 'thinking') {
      const lv = m.thinking.levels.includes(choice.thinking) ? choice.thinking : m.thinking.default;
      picker.push(fieldRow(r, 'Thinking', `‹ ${thinkingLabel(m.thinking, lv)} ›`, m.thinking.start ? 'sent with the start · higher levels write more tokens' : 'higher levels write more tokens'));
    }
    else if (r.kind === 'mode') {
      const md = agent.modes.find((x) => x.id === (choice.mode || agent.modeDefault)) || agent.modes[0];
      picker.push(fieldRow(r, 'Agent', `‹ ${md.label}${md.untested ? ' (untested)' : ''} ›`, md.note));
    }
    else if (r.kind === 'sidebar') picker.push(fieldRow(r, 'Sidebar', `[${choice.sidebar === false ? ' ' : 'x'}] task list in opencode's window`));
    else if (r.kind === 'driver' || r.kind === 'prompt') {
      const on = choice[r.kind] !== undefined ? choice[r.kind] : !!(agent.defaults || {})[r.kind];
      picker.push(fieldRow(r, r.kind === 'driver' ? 'Driver' : 'Prompt', `[${on ? 'x' : ' '}] ${r.kind === 'driver' ? agent.driverLabel : `system prompt ${agent.promptLabel}`}`));
    }
    else if (r.kind === 'start') {
      picker.push(h(Box, { key: 'agentline' }, h(Text, null, '     '), label('opencode'), h(Text, { dimColor: true, wrap: 'truncate-end' }, agentLine(agent))));
      picker.push(fieldRow(r, '', running ? '[ Start ]  (a model is running: x stops it)' : busy ? '[ Starting… ]' : '[ Start ]'));
    }
  }
  if (L.open.picker && !m && catalog) picker.push(h(Text, { key: 'none', dimColor: true, wrap: 'truncate-end' }, '     No tested setups here yet: start a saved config, or set one up in Advanced (a).'));
  if (L.open.picker) for (const p of (agent.problems || []).slice(0, 2)) picker.push(h(Text, { key: `pb${p}`, color: 'red', wrap: 'truncate-end' }, `     ${p}`));

  // the saved configs: a window around the focus that fits the terminal
  const showSaved = !L.active || L.open.others;
  const fa = cur && cur.kind === 'advanced';
  const advanced = h(Text, { key: 'adv', color: fa ? 'cyan' : undefined, bold: fa, wrap: 'truncate-end' }, `${fa ? ' ▸ ' : '   '}Advanced: the full launch screens (a)`);
  const curFold = foldOf(cur);
  const here = curFold ? [L.open[curFold] ? ['Enter/←', 'fold'] : ['Enter/→', 'open']]
    : cur && cur.kind === 'saved' ? [['Enter', 'start']]
      : cur && cur.kind === 'advanced' ? [['Enter', 'advanced']]
        : [['←/→', 'change'], ['Enter', 'start']];
  const hints = ask ? [['y', 'yes'], ['n', 'no']]
    : [['↑/↓', 'move'], ...here, ...(ph === 'ready' ? [['o', 'opencode']] : []), ...(L.kill ? [['x', 'stop']] : []), ['a', 'advanced'], ['?', 'help'], ['q', 'quit']];
  const keys = h(KeymapBar, { key: 'keys', hints: fitHints(hints, cols) });

  const out = [];
  out.push(h(Text, { key: 'title', wrap: 'truncate-end' }, h(Text, { bold: true }, ` ${L.active ? 'Running model' : 'Simple launch'}`),
    h(Text, { dimColor: true }, L.active ? '  a: Advanced (the full launch screens)' : '  the tested setups · a: Advanced (the full launch screens)')));
  out.push(h(Text, { key: 'sp0' }, ' '));
  if (!catalog) out.push(h(Text, { key: 'load', color: loadError ? 'red' : undefined, dimColor: !loadError, wrap: 'truncate-end' }, loadError ? ` Could not read the launch list: ${loadError}` : ' loading…'));
  out.push(...statusRows);
  if (statusRows.length) out.push(h(Text, { key: 'sp1' }, ' '));
  const lines = savedMenuLines(saved, now()).map((l) => l.replace(/^\s+\d+\)\s/, ''));
  const savedBlock = [];
  if (catalog && showSaved) {
    // rows for the list: what is left after everything else on the screen (and one spare row)
    const others = L.active ? 2 /* the fold's header and its note */ : 0;
    const used = APP_HEADER + out.length + others + 1 /* saved title */ + picker.length + 1 /* advanced */ + 1 /* keys */ + 1;
    const room = Math.max(3, rows - used);
    const first = Math.max(0, Math.min(saved.length - room, (cur && cur.kind === 'saved' ? cur.i : 0) - Math.floor(room / 2)));
    const last = Math.min(saved.length, first + room);
    const shown = saved.length > room ? `, ${first + 1}–${last} shown` : '';   // the list scrolls with the focus
    savedBlock.push(h(Text, { key: 'svt', bold: true, wrap: 'truncate-end' }, ` Saved configs (${saved.length}${shown}) `, h(Text, { dimColor: true, bold: false }, L.active ? '— start one once this one is stopped' : '— Enter starts one as saved')));
    if (!saved.length) savedBlock.push(h(Text, { key: 'sv-none', dimColor: true, wrap: 'truncate-end' }, '   None saved yet (Advanced: p saves a profile).'));
    for (let i = first; i < last; i++) {
      const f = cur && cur.kind === 'saved' && cur.i === i;
      savedBlock.push(h(Text, { key: `sv${i}`, color: f ? 'cyan' : saved[i].runnable === false ? 'gray' : undefined, bold: f, wrap: 'truncate-end' }, `${f ? ' ▸ ' : '   '}${lines[i].slice(0, cols - 4)}`));
    }
  }
  if (L.active) {
    const oh = all.find((r) => r.kind === 'othersHead');
    out.push(foldRow(oh, `Other configs (${saved.length} saved, model picker)`, 'x stops this one first'));
    if (L.open.others) {
      out.push(h(Text, { key: 'others-note', dimColor: true, wrap: 'truncate-end' }, '   A model is running: x stops it first, then start another.'));
      out.push(...savedBlock, ...picker);
    }
  } else out.push(...savedBlock, ...picker);
  out.push(advanced, keys);
  return h(Box, { flexDirection: 'column' }, ...out);
}
