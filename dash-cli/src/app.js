import { useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { h } from './h.js';
import { Monitor } from './modes/monitor.js';
import { Launch } from './modes/launch.js';
import { SimpleLaunch } from './modes/simplelaunch.js';
import { Chat } from './modes/chat.js';
import { StatusBar, tabLayout } from './components/statusbar.js';
import { Help } from './components/help.js';
import { useAppStore, hasPlugin } from './state.js';
import { useMouseClicks } from './mouse.js';

const TAB_ROW = 2; // StatusBar's second row, 1-indexed

// launchMode (2026-12-02): the Launch tab's form -- 'simple' (src/modes/simplelaunch.js) or 'advanced' (the full Launch
// screens); a toggles it (Advanced: on the profile list only), onLaunchMode keeps the choice (cli.js: ~/.llama-cli/
// config.json). postExit: what cli.js runs once the TUI has closed (Simple's "open in opencode": opencode in this terminal).
export default function App({ client, appStore, serverUrl, launchMode: initialLaunchMode = 'advanced', onLaunchMode = null, postExit = null }) {
  const { exit } = useApp();
  const s = useAppStore(appStore);
  const [mode, setMode] = useState('mode1');
  const [launchMode, setLaunchModeState] = useState(initialLaunchMode === 'simple' ? 'simple' : 'advanced');
  const setLaunchMode = (m) => { setLaunchModeState(m); if (onLaunchMode) onLaunchMode(m); };
  const [showHelp, setShowHelp] = useState(false);
  // replies that came in Chat while another mode was in front (Chat says; the tab shows it until Chat is opened)
  const [chatUnread, setChatUnread] = useState(0);
  const [helpPage, setHelpPage] = useState(0);
  // Set by the active mode while it owns the keyboard (field editors,
  // confirms, in-flight actions). The app-level handler stands down then,
  // except Ctrl-C which always exits.
  const modeGateRef = useRef(false);
  // Which Launch screen is up ('list' | 'editor' | ...), so `?` shows that
  // screen's keys instead of all three screens' at once.
  const launchViewRef = useRef('list');

  useInput((input, key) => {
    if (key.ctrl && input === 'c') { exit(); return; }
    // Alt+1..3 switches modes unconditionally, even while a mode owns the
    // keyboard (Chat's text input swallows a bare digit as a message
    // character -- see Chat's modeGateRef comment). Alt sends the digit
    // prefixed with ESC, which Ink reports as key.meta rather than folding
    // into `input`, so it can never land in a text field as a stray digit.
    //
    // Ctrl+1..3 is deliberately NOT used here: a terminal emits Ctrl+N as the
    // raw control byte \x0N, which is byte-identical to Ctrl+<Nth letter>. So
    // Ctrl+3 == Ctrl+C (exit) on EVERY terminal -- binding it to "tab 3"
    // would quit the app. The terminal-agnostic tab jump from Chat is the
    // /1../3 commands (chat.js);
    // clicking the tab strip (row 2) also works.
    if (key.meta && input.length === 1 && input >= '1' && input <= '3') { setMode(`mode${input}`); return; }
    const busy = showHelp || modeGateRef.current;
    if (busy) {
      if (showHelp && (key.escape || input === '?')) setShowHelp(false);
      else if (showHelp && (input === ' ' || key.rightArrow || key.pageDown)) setHelpPage((p) => p + 1);
      else if (showHelp && (key.leftArrow || key.pageUp)) setHelpPage((p) => Math.max(0, p - 1));
      return;
    }
    // length check: a pasted "12" arrives as ONE input event and string-
    // compares as < "3", which would set an invalid mode and blank the
    // main area until a valid key is pressed.
    if (input === '?') { setHelpPage(0); setShowHelp((hh) => !hh); }
    else if (input === 'q' && !key.ctrl) exit();
    // Advanced -> Simple from the profile list (Simple's own a goes the other way)
    else if (input === 'a' && mode === 'mode2' && launchMode === 'advanced' && launchViewRef.current === 'list') setLaunchMode('simple');
    else if (input.length === 1 && input >= '1' && input <= '3') setMode(`mode${input}`);
  });

  // Mouse click support: Monitor/Launch only -- Chat leaves the terminal's
  // native mouse tracking alone so primary-selection copy and middle-click
  // paste keep working there (see mouse.js / chat.js's header comment), and
  // there is nothing clickable in Chat today either way.
  const mouseActive = mode === 'mode1' || mode === 'mode2';
  useMouseClicks(mouseActive, ({ x, y }) => {
    if (showHelp || modeGateRef.current) return;
    if (y === TAB_ROW) {
      let col = 1;
      for (const t of tabLayout(mode, { chatUnread })) {
        if (x >= col && x < col + t.text.length) {
          setMode(t.modeId);
          return;
        }
        col += t.text.length;
      }
    }
  });

  return h(Box, { flexDirection: 'column' },
    h(StatusBar, { mode, conn: s.conn, server: s.server, modelUpSince: s.modelUpSince, chatUnread: mode === 'mode3' ? 0 : chatUnread }),
    h(Text, null, ' '),
    // While the help overlay is up it replaces Monitor / Launch on screen
    // (under them it ran past the bottom of a normal-height terminal). Launch
    // stays mounted, hidden, so a half-edited config survives a look at `?`.
    mode === 'mode1' && !showHelp
      ? h(Monitor, {
          appStore, client, serverUrl,
          modeGateRef,
          onLaunchMode: () => setMode('mode2'),
        })
      : null,
    mode === 'mode2' && launchMode === 'simple'
      ? h(SimpleLaunch, {
          appStore, client,
          modeGateRef,
          visible: !showHelp,
          onAdvanced: () => setLaunchMode('advanced'),
          onOpenOpencode: (opts) => { if (postExit) postExit.current = { action: 'opencode', opts }; exit(); },
        })
      : null,
    mode === 'mode2' && launchMode === 'advanced'
      ? h(Launch, {
          appStore, client, serverUrl,
          modeGateRef,
          visible: !showHelp,
          viewRef: launchViewRef,
          onLaunched: () => setMode('mode1'),
          extraHints: [['a', 'simple']],
        })
      : null,
    // Chat is rendered unconditionally (not `mode === 'mode3' ? ... : null`)
    // so its conversation + any in-flight request stay mounted while you
    // switch to Monitor/Launch and back -- unmounting it used to drop the
    // live thinking stream. It hides its own output while `visible` is false.
    h(Chat, {
      appStore, client, serverUrl,
      modeGateRef,
      visible: mode === 'mode3' && !showHelp,
      onMode: (m) => setMode(m),
      onExit: exit,
      onShowHelp: () => { setHelpPage(0); setShowHelp(true); },
      onUnread: setChatUnread,
    }),
    showHelp ? h(Help, { mode, topic: mode === 'mode2' ? (launchMode === 'simple' ? 'simple' : launchViewRef.current) : undefined, lab: hasPlugin(s, 'bench'), page: helpPage }) : null,
  );
}
