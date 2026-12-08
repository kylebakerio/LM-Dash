import { Box, Text, useStdout } from 'ink';
import { h } from '../h.js';
import { wrapRow } from '../chatview.js';

const HELP = {
  mode1: [
    ['x', 'stop the model server (asks to confirm)'],
    ['s', 'go to Launch mode'],
    ['click', 'mode tabs are clickable here too'],
  ],
  // Launch has three screens; a row with an empty key is a section heading.
  // `?` shows the part for the screen it was pressed on (mode2 = profiles and
  // review, mode2editor = the config editor); Help with no topic shows both.
  mode2: [
    ['', 'Profiles (the first screen)'],
    ['\u2191/\u2193 or j/k', 'select a saved profile (PgUp/PgDn page; click selects too)'],
    ['u', 'hide / show the profiles this machine can\u2019t run (listed last, with why)'],
    ['Enter / \u2192', 'review it: resolved command, cards, busy-card warnings \u2014 nothing starts yet'],
    ['/', 'filter (type; Enter reviews the selected profile, Esc clears)'],
    ['e', 'edit the selected profile in the config editor (a Strata profile: the Strata editor)'],
    ['n', 'config editor without loading a profile (new config / the running one)'],
    ['N', 'Strata editor without loading a profile (a new Strata-engine config)'],
    ['d  r  c', 'delete (asks) / rename / duplicate the selected profile'],
    ['x', 'stop the model server (asks to confirm)'],
    ['R', 'restart it with the same config (asks to confirm)'],
    ['a', 'Simple launch: the tested setups, one screen (kept in ~/.llama-cli/config.json)'],
    ['', 'Review (after Enter, or b in the editor)'],
    ['dry run', 'the dashboard says what a start would do: the card it runs on (or the idle one it moves to), whether the build can load the model \u2014 nothing starts'],
    ['Enter', 'launch \u2014 or, if a card is busy, a server must stop, the file is missing or the build cannot load the model, ask once more'],
    ['y', 'at that second question: go ahead (busy cards: force; a build that cannot load it: launch anyway)'],
    ['O', 'a profile this machine can\u2019t run: override, launch it as saved (asks again)'],
    ['e', 'edit before launching'],
    ['Esc', 'back'],
  ],
  // the Simple launch (2026-12-02, src/modes/simplelaunch.js)
  mode2simple: [
    ['', 'Simple launch (the tested setups; a switches to Advanced, the full launch screens)'],
    ['\u2191/\u2193 or j/k', 'move: the saved configs, then "Pick a model" (folded), then Advanced'],
    ['Enter', 'on a saved config: start it as saved; on a folded row: open / fold it; in the picker: start the setup'],
    ['\u2192 / \u2190', 'on a folded row: open / fold it; in the picker: change the focused choice (space too)'],
    ['picker', 'model, context (its tested setups, each naming its build), thinking, agent, sidebar, Start'],
    ['running', 'only its status shows (config, loading / ready + URL, the card it runs on); the rest is in "Other configs" (folded)'],
    ['o', 'open the ready model in opencode: the TUI closes, opencode runs here; "Stop the model server?" after'],
    ['x', 'stop the model server (asks; not while it is already stopping)'],
    ['build', 'a build that cannot load the model: its reason stays on screen; "Start anyway?" y starts it anyway'],
    ['a', 'Advanced: the full launch screens (the choice is kept)'],
    ['r', 'read the list again'],
  ],
  mode2editor: [
    ['', 'Config editor (e / n from the profiles)'],
    ['\u2191/\u2193 or j/k', 'move between fields'],
    ['tab / \u2190', 'next / previous field group (core, hw, cache, spec, sample, chat, raw)'],
    ['Enter / \u2192', 'edit the focused field (toggles just flip)'],
    ['Model pick', 'a build that cannot load the new model (or was never used with it) switches to the model\u2019s own, with a note; another model\u2019s MTP head is replaced or cleared'],
    ['Build pick', 'never switched back; a build that cannot load the model gets a red warning naming the one that can'],
    ['click', 'group tabs, field rows, and toggle fields are all clickable'],
    ['p', 'save profile (shared with the web dashboard)'],
    ['/', 'flag reference for the build (Enter inserts into raw args)'],
    ['hw group', 'one row per card + RPC worker, in -dev order; launch auto-starts enabled workers'],
    ['space / Enter', 'on a device row: enable / disable it'],
    ['+ / -', 'on a device row: share up / down by 5'],
    ['e', 'on a device row: type its share (blank = auto)'],
    ['[ / ]', 'on a device row: move it earlier / later (-dev order)'],
    ['v', 'on a device row: next backend id that reaches that card'],
    ['S', 'suggest split: shares from free VRAM'],
    ['Split mode', '2+ devices: Enter switches layer (default) / tensor (experimental)'],
    ['w', 'start/stop the focused (or first enabled) RPC worker'],
    ['L', 'worker logs overlay for that worker (refreshes every 3s)'],
    ['b', 'review this config, then launch (same review screen as a profile)'],
    ['x / R', 'stop / restart the model server (both ask)'],
    ['Esc or l', 'back to the profiles (Esc first closes a field editor / overlay)'],
  ],
  mode2strata: [
    ['', 'Strata editor (e on a Strata profile, N for a new one)'],
    ['\u2191/\u2193 or j/k', 'move between fields'],
    ['Enter / \u2192', 'edit the focused field: base config and fixed choices are a list, the rest typed'],
    ['d / Backspace', 'back to the base config\u2019s value (shown as "base: ..." when nothing is set)'],
    ['fields', 'base config, max context, KV type, KV resident, spec n, spec min-p, pipeline windows, resident GiB, GPUs, layer split, stage trim, kernel copy, RoPE, sampling'],
    ['p', 'save as a profile (shared with the web dashboard)'],
    ['b', 'review, then launch (the same review screen as a profile)'],
    ['x / R', 'stop / restart the model server (both ask)'],
    ['Esc or l', 'back to the profiles'],
  ],
  mode3: [
    ['', 'Chat: the raw chat (the model, through the dashboard)'],
    ['enter', 'send the message (in an agent chat while it works: queued, delivered when the turn ends)'],
    ['esc', 'cancel the reply / stop the agent\u2019s turn (closes a list, cancels an edit)'],
    ['^t', 'cycle thinking: the conversation\u2019s levels (raw chat xhigh / medium / low / off)'],
    ['^w', 'web calls off / back to the last setting (default on, unlimited)'],
    ['^o', 'thinking display: one line \u2192 last 8 lines \u2192 full \u2192 hidden'],
    ['^p', 'the plan: the task driver\u2019s tasks and the todos, open / folded'],
    ['tab / shift+tab', 'next / previous conversation (the row above the chat when there are several)'],
    ['\u2190/\u2192, ^a/^e', 'move cursor / jump to start / end'],
    ['paste path', 'attach an image, video, or audio file -> [image/video/audio n]'],
    ['middle-click', 'paste the terminal primary selection into the prompt'],
    ['/new', 'a new conversation (the raw chat, cleared)'],
    ['/model', 'show the loaded model'],
    ['/temp <0..2>', 'set temperature for this session (reset = model default)'],
    ['/think <lvl>', 'set the conversation\u2019s thinking level'],
    ['/web <on|off>', 'toggle web calls'],
    ['/searches <n>', 'web calls (searches + page fetches) per answer: 0 = off, n = up to n, -1 = unlimited'],
    ['/show thinking|tail|full', 'thinking: one line | last 8 lines | every line'],
    ['/hide thinking', 'hide thinking blocks'],
    ['', 'Agents'],
    ['/oc on [dir]', 'opencode on THIS machine, in dir, as a conversation of its own; /oc off stops it'],
    ['/oc new · /oc dir <p>', 'a new opencode session · move opencode to another directory'],
    ['/oc driver|prompt on|off', 'the configured task driver / system prompt (opencode restarts)'],
    ['/oc perms allow|ask', 'permissions (default allow); with ask, y / a / n answer each question'],
    ['/agent on [dir]', 'new conversations go to the dashboard\u2019s agent chats (the folder it works in); /agent off'],
    ['/agent', 'what is set; /agent dir|backend|perms|driver|prompt|docs ... changes it'],
    ['/mode [a|p|i]', 'how the agent works: autonomous, plan first or interactive (they ask in the chat), where the dashboard has the modes'],
    ['y / a / n', 'an agent asks to run something: allow once / always / deny (empty input)'],
    ['a number, text', 'an agent asks a question: pick an option by its number, or type an answer; /dismiss rejects it'],
    ['/edit [n] · /del [n]', 'change / take out a queued message before it is delivered; /now stops the turn so it goes in'],
    ['/conv [n]', 'list the conversations / show conversation n'],
    ['/forget', 'drop the agent chat on screen from the dashboard\u2019s list (its session stays)'],
    ['/relaunch', 'after a dashboard restart: start the model it could not bring back'],
    ['', 'Elsewhere'],
    ['/m / /l', 'go to Monitor / Launch mode'],
    ['/1 .. /3', 'jump to that tab (Ctrl+1..3 is unusable: Ctrl+3 = Ctrl+C)'],
    ['/exit', 'quit the TUI'],
  ],
};

const GLOBAL = [
  ['', 'Everywhere'],
  ['1 2 3', 'Monitor / Launch / Chat (alt+1..3 or /1../3 from Chat, or click the tab)'],
  ['?', 'toggle this help'],
  ['Ctrl-C', 'quit TUI (server keeps running)'],
  ['q', 'quit TUI (server keeps running)'],
];

// Chat's lab-only commands: listed only when the dashboard runs the bench plugin (Kyle 12-07: lab tools ship, but are
// not visible without it)
const LAB_CHAT = [
  ['/lab', 'new conversations go to the Lab manager (its own thread); /lab off'],
  ['/backend <agent> · /control', 'in the Lab manager: its agent / its controls (/control <key> <value>)'],
  ['/keep [lane]', 'a card held for Chat: give it back 30 minutes later (the line above the input says when)'],
];

// topic (Launch only): 'editor', 'strata' or 'list' -- the screen `?` was pressed on. lab: the bench plugin runs.
// page: a list longer than the terminal is shown a page at a time (2026-12-07: Chat's list outgrew a 24-row terminal);
// each row is one line (cut at the box's edge, never wrapped), so a page is exactly what fits.
export function Help({ mode, topic, lab = false, page = 0 }) {
  const { stdout } = useStdout();
  const termRows = stdout && stdout.rows;
  const own = mode === 'mode2'
    ? (topic === 'simple' ? HELP.mode2simple : topic === 'editor' ? HELP.mode2editor : topic === 'strata' ? HELP.mode2strata : topic ? HELP.mode2 : [...HELP.mode2, ...HELP.mode2editor, ...HELP.mode2strata])
    : mode === 'mode3' && lab ? [...HELP.mode3.slice(0, HELP.mode3.findIndex((r) => r[1] === 'Elsewhere')), ...LAB_CHAT, ...HELP.mode3.slice(HELP.mode3.findIndex((r) => r[1] === 'Elsewhere'))]
      : (HELP[mode] || []);
  const all = [...own, ...GLOBAL];
  // each entry as the rows it takes at this width: the key in its column (a longer one keeps a space after it), the
  // text wrapped under its own column -- a page is then exactly what fits
  const cols = (stdout && stdout.columns) || 100;
  const KEY_W = 17;
  const labelW = Math.max(16, cols - 4 - KEY_W);
  const lines = [];
  all.forEach(([k, label], i) => {
    if (k === '') { lines.push({ key: `h${i}`, head: label }); return; }
    const key = k.length >= KEY_W ? `${k} ` : k.padEnd(KEY_W);
    if (key.length > KEY_W) { lines.push({ key: `k${i}`, k: key }); }
    wrapRow(label, labelW).forEach((part, j) => lines.push({ key: `l${i}.${j}`, k: j === 0 && key.length <= KEY_W ? key : ' '.repeat(KEY_W), text: j ? part.replace(/^ +/, '') : part }));
  });
  const per = termRows ? Math.max(5, termRows - 3 - 6) : lines.length;   // the app's header; margin, border, title, footer
  const pages = Math.max(1, Math.ceil(lines.length / per));
  const p = Math.min(Math.max(0, page), pages - 1);
  const rows = lines.slice(p * per, (p + 1) * per);
  return h(Box, { borderStyle: 'round', borderColor: 'blue', paddingX: 1, marginTop: 1 },
    h(Box, { flexDirection: 'column' },
      h(Text, { bold: true, color: 'blue' }, `Help${pages > 1 ? `  (page ${p + 1} of ${pages})` : ''}`),
      rows.map((r) => (r.head != null
        ? h(Text, { key: r.key, bold: true, wrap: 'truncate-end' }, r.head)
        : h(Text, { key: r.key, wrap: 'truncate-end' },
          h(Text, { color: 'cyan' }, r.k),
          r.text || '',
        ))),
      pages > 1 ? h(Text, { dimColor: true }, `${p + 1 < pages ? 'space or → next page · ' : ''}${p > 0 ? '← back · ' : ''}esc or ? closes`) : null,
    ),
  );
}
