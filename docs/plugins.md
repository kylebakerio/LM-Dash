# Plugins

A plugin adds features to LM-Dash without the core knowing about them. The benchmark tools (codebench views, the run
queue, autoqueue, the results catalog and leaderboards, llama-bench, launch sweeps, public suites, the posts editor
and the public site) are one plugin, kept in their own repository. A dashboard without plugins launches models, opens
opencode on them and monitors them.

## Installing a plugin

Put the plugin's folder anywhere and list it in `dashboard.config.json`:

```json
{ "plugins": ["~/lmdash-plugins/bench"] }
```

Relative paths are read from the dashboard folder. `LMDASH_PLUGINS` (folders joined with `:`; the older `LLDASH_PLUGINS` too) adds more. Restart the
dashboard. The log says which plugins loaded, and why any were skipped. A plugin that fails to load is skipped, and
the dashboard runs without it.

## Writing one

A plugin is a folder holding `plugin.json` and the module it names:

```json
{ "name": "bench", "version": "1.0.0", "coreApi": 1, "main": "index.js", "description": "Benchmarks and results" }
```

- `name`: a lowercase slug, unique among the loaded plugins.
- `coreApi`: the plugin API version it was written for. A plugin for another version is skipped.
- `cli` (optional): its dash-cli commands, `{"<command>": {"module": "cli/x.mjs", "description": "..."}}`
  ([dash-cli commands](#dash-cli-commands)).

The module exports `register(ctx)`. Everything the plugin does goes through `ctx`. It never `require`s the core's
files by path, since it may live in any folder, and the core never `require`s the plugin's. If `register` throws,
nothing it registered is kept.

| `ctx` call | What it adds |
|---|---|
| `ctx.route({method?, path \| prefix, handle(req, res)})` | An HTTP handler. Plugin routes are tried before the core's. `path` matches the URL without its query exactly; `prefix` matches its start. |
| `ctx.timer(name, everyMs, fn)` | Periodic work, at least every second. It starts when the server listens and stops on shutdown. Errors are logged. |
| `ctx.hook(name, fn)` | An answer to one of the core's questions (below). |
| `ctx.tab({id, label, icon?, order?, html?, styles?, early?, scripts?, modules?})` | A page tab: a nav button, its view and what the page loads for it ([The page](#the-page)). |
| `ctx.page({styles?, early?, scripts?, modules?})` | Scripts and styles the page loads without a tab of their own (an enhancement of the launcher, say). |
| `ctx.tables(sql)` | Tables and indexes in the shared database. Only `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` are accepted: a plugin never alters or drops a table, or touches existing rows. |
| `ctx.configKeys([...])` | The `dashboard.config.json` keys it reads. |
| `ctx.onStart(fn)` | What to start once the server listens (a first build, a background job's own timer). |
| `ctx.onShutdown(fn)` | What to stop when the dashboard shuts down (a child process it started, say). It runs once, on a signal or on any other exit, so it is synchronous: kill a child, don't wait for it. |
| `ctx.lib(name)` | A core module: `db`, `paths`, `topology`, `devices`, `strata`, `maya`, `recipes`, `gguf`, `slots`, `tps`, `stratalog`, `weightsid`, `modelscan`, `launchguard`, `deviceprobe`, `telemetry`, `procs` (the process table, listening ports, which card a process holds memory on), `lanetps` (live rates of a server: tap meters, engine samples, how several servers' rates combine), `cmdline` (a command line split into arguments, quoted spans kept whole), `modelname`, `ctxlabel`. Any other name throws. |

The core also passes the services a plugin may use on `ctx`, and decides this list:

| Service | What it is |
|---|---|
| `config()` | `dashboard.config.json` as written (a plugin reads its own keys from it) |
| `db()` | the shared database (better-sqlite3), or `null` |
| `logsDir`, `port`, `coreDir` | the dashboard's logs folder, its HTTP port, its folder |
| `parseBody(req, max?)` | a request's body as text (refused over `max` bytes) |
| `topology(binary?)` | this machine's cards as lib/topology.js builds them (from the cached device listing of `binary`, else the fullest one) |
| `modelRoots()` | the folders the dashboard scans for gguf files |
| `sendJsonCompressed(req, res, obj, headers?)` | a JSON answer, brotli / gzip compressed when the client takes it |
| `launchState()` | `{state, ownServer, pending}`: the dashboard's own server's state (`stopped`, `loading`, `ready`, ...), whether it runs one, a launch starting |
| `serverBinary(build?)` | the llama-server binary of a configured build (`llamaServerBuilds`; the first one when `build` is unknown). Throws with none configured |
| `recordSamples()` | holds the telemetry sampler on, so every tick is recorded as a request's series would be, until `stop()`: `{samples(), stop()}`. `samples()` is the series so far, `stop()` releases the hold and hands the series over (once). For work that runs on the cards without requests the dashboard sees (llama-bench) |
| `telemetry()` | the last telemetry tick (`{t, stats, lanes, totals, live}`), or `null` |
| `lanesChanged()` | a lane's phase just changed (a request sent, its first token, its end): the browsers get the lanes answer now, not on the next 1 s tick |
| `broadcastLaneCompletion(row)` | one finished lane request as a Monitor row |
| `requestSamples` | the store of every request's telemetry series (lib/reqsamples.js) |
| `externalServer()`, `externalPrefill(timings)` | the server on the external port the dashboard did not launch (`{port, model, modelPath, busy}` or `null`), and an exact prefill rate for its live card |
| `broadcastEvent(name, value)` | a named event on the page's status stream (`event: <name>`), carrying the state envelope and `{<name>: value}` |
| `cachedDevices(binary)`, `deviceNames()` | a build's cached `--list-devices` (never a probe), and the config's names for cards that have left the machine |
| `loopback()` | `{port, session}`: to call this dashboard's own API from inside it, as the internal session (cookie `mc_session`) |
| `agentChats()` | a pinned agent chat (2026-12-04): `pin(key, def)` registers one long chat in a folder the plugin names (not under `agentDirs`), whose history is the plugin's own thread whatever agent runs it; `deliver(key, text)` (an automated message, only when it is idle), `live(key)` (can it take one now), `ask(key, {title, detail, timeoutMs})` (a question shown in the chat; resolves with the owner's `once` / `always` / `reject`, or `timeout`), `ready(key)` (the model it waited for is up: its queued messages go), `backend(key)` (its agent now), `note(key, text)` (a line in the chat). `def`: `{title, dir(), settings, history(), record(turn), prelude({automated, fresh, backend}), sent({ok}), onStart({backend}), onSwitch({from, to}), needModel({reason}) -> {ok, note} | {ok: false, reason} (on local with no model up: get one; the message waits), backendOptions(backend), controls(), control(key, value)}` (lib/ocsessions.js). The gate pass offers it as a tick box; its controls (checkbox / select) show in the chat |
| `updateConfig(key, value)` | writes the plugin's own `dashboard.config.json` key back (re-read, replaced, renamed into place); the core's own keys are refused |

## Hooks

These are the points where the core asks plugins. A hook answers **synchronously**, from what the plugin already
holds: the core asks on hot paths (every telemetry tick, before every device probe and launch), so slow work (reading
a database, polling a port) belongs in a timer that keeps the answer ready. An answer that is a promise is ignored,
with one warning. Each hook has a rule for combining several plugins' answers. With no plugin answering, the core
behaves as a dashboard without that feature.

| Hook | Asked, with | Answer | Combined |
|---|---|---|---|
| `monitor.lanes` | whenever the lanes are read (each telemetry tick, the 1 s lanes tick, an edge push, `GET /api/lanes/live`), with `{now, stats}` | work running outside the dashboard (queue lanes), as lane records (`lane`, `label`, `gpu`, `engine`, `phase`, `gen`, `prefill`, `enginePort`, ...). Reading them must store nothing | concatenated |
| `telemetry.tick` | once per telemetry tick, after the lanes were read, with `{stats, lanes, now}` | nothing: the place to append to a series kept per tick | told to every plugin |
| `slots.finished` | a request finished on a server the dashboard did not launch, with `{finished}` | nothing | told to every plugin |
| `launch.busyCards` | before a launch, with this machine's topology | `[{cardKey, ...}]`: cards another workload holds. A launch that needs one is refused unless forced | concatenated |
| `launch.lanes` | while the Chat tab is open (`GET /api/launch/lanes`, every few seconds) | engines other work is running that the user could take over, as records with their own actions (below) | concatenated |
| `launch.testedProfiles` | when the Simple launcher's list is asked for (`GET /api/launch/simple`) | `[{name, runs, row}]`: scored runs on each given profile's catalog row at its context (the bench plugin: lib/testedprofiles.js); the core marks 10 or more tested | concatenated |
| `launch.started` | the dashboard's own engine started, with `{devices, port, engine, command}` (`devices`: the physical ids of its cards, `ROCm<n>` / `CUDA<n>`) | nothing: the place to keep other work off those cards | told to every plugin |
| `launch.stopped` | the dashboard's own engine exited | nothing | told to every plugin |
| `deviceProbe.busy` | before a `--list-devices` probe | why the probe should wait, or `null`. An explicit refresh probes anyway | the first reason |
| `deviceProbe.hardBusy` | before any probe, an explicit refresh included | why no probe may run at all, or `null` | the first reason |
| `requests.identity` | when a request row is written, with the server binary | `{machine, build}` fingerprints for the row, or `null` | the first answer |
| `config.loaded` | after `dashboard.config.json` is read, with the config | nothing | told to every plugin |

`GET /api/plugins` lists the loaded plugins, their tabs, CLI views and the hooks each one answers.

### Lane actions

The Chat tab lists `launch.lanes` records above the chat (ui/laneengines/), so that the user can take an engine some
other work is running and use it. A record says what the engine is and what can be done with it; the core draws it and
follows its actions without knowing what they do:

```js
{ id, lane, card, where: 'here' | 'remote', engine, build, model, ctx, kv, devices: ['ROCm1'],
  item: {id, label}, task: {name, index, total} | null, state: 'running' | 'stopping' | 'yours' | 'error',
  since, error, launchable, why, actions: [ ... ] }
```

Each action has a `label` and a `style` (`primary`, `danger` or none), and one of:

| Action | What the core does |
|---|---|
| `{plan, post, body}` | `GET plan` -> `{ok, refused, canForce, lines}`. It shows the lines in the card; on the user's yes it sends `POST post` with `body` plus `force` |
| `{post, body, stopOwn}` | `POST post` with `body`. With `stopOwn`, when the dashboard's own engine is running the user is asked first, and it is stopped before the post |
| `{launch}` | `GET launch` -> `{ok, rawCommand, env, loopback, port, devices, why}`, then `POST /api/start` with `rawCommand`, `env` and `loopback` |

Any action may also carry `confirm: '<text>'`: the card asks that question first.

A record held for the user that goes back on its own also carries `giveBackAt` (ISO time) and `idleMinutes`; with
`keep: {post, body, minutes, maxAheadMinutes}` and `presence: {post}` the core shows the time above the composer
(ui/takeoverclock/, 2026-12-07: "RX 7900 XTX #2 goes back to tests at 16:19" and a "Keep 30 more min" button that sends
`POST keep.post` with `keep.body` -> `{ok, giveBackAt, capped}`), and sends `POST presence.post` with `{}` at most once a
minute while the Chat tab is shown, the page is visible, and the user did something on it in the last 3 minutes (keys,
taps, the wheel; never for the page merely being open) -> `{ok, lanes: [{lane, giveBackAt}]}`.

`/api/start` takes `env` (2026-11-27): the engine's tuning variables only, `GGML_*` and `LLAMA_ARG_*` other than the
port and host. A card-picking variable (`HIP_VISIBLE_DEVICES`, `CUDA_VISIBLE_DEVICES`, ...) is refused with a 400:
the busy-card guard reads the cards from the command's `-dev`, so the command has to name them. It also takes `loopback: false`: no
127.0.0.1:8080 bridge to the engine while it runs, for a launch that must leave 8080 to something else (a queue
lane's record-proxy takes it back between items). A llama-server command that names no `--port` while 8080 is taken
gets a free port in 8180-8199, and no bridge.

A plugin's context also has `launchState()` (the dashboard's engine: `state`, `ownServer`, `pending`, and since
2026-11-27 `lastChatAt`, `startedAt`, `command`, `attached`), `stopEngine()` (as `POST /api/stop`), and
`attachEngine({port, model, ctx, engine, command, owner, label, pid})` / `detachEngine(owner)`: Chat uses an engine
the dashboard did not start -- chat, `/slots` and `/props` go to its port, no process is started, and Stop in Chat
only lets go of it (its owner stops it). A launch is refused while one is attached.

The bench plugin answers with its queue lanes (plugins/bench/lib/takeover.js): take over pauses the lane and reserves
its cards, stops its task for continuance, and queues the rest of its work; the runner leaves the lane's engine running
(`queue_lanes.handover_json`), "Use in Chat" attaches Chat to it with no reload, "Stop its engine" empties the card for
a model of one's own (a runner that keeps no engine: "Load in Chat" starts what it was running), and "Give back"
returns the card to the lane -- or the plugin does after 30 minutes
without Chat using it (`bench.takeoverIdleMinutes`), stopping the dashboard's engine first when it is on that card.
The user on the Chat page counts as using it (`POST /api/lanes/takeover/presence`), and "Keep 30 more min"
(`POST /api/lanes/takeover/keep {lane}`) moves the give-back 30 minutes later, at most 3 hours ahead.

## The page

The server builds the page with each plugin's parts in it, so a dashboard without plugins serves the core's page
alone, and a plugin's tab is there from the first paint (no second request, no flash).

A tab (`ctx.tab`):

- `id`: a lowercase slug, the word of the URL (`#<id>`) and the ids of its parts: the nav button `#tab-<id>` and the
  view `#<id>-view`. `interactive`, `monitor` and `history` are the page's own.
- `label`, `icon` (inline SVG markup, drawn before the label), `order` (smaller first, after the core's tabs).
- `html`: a file holding the view's markup. Its root is `<div id="<id>-view" class="hidden ...">`, written with the
  layout classes the view needs; markup without that root gets a plain one. The core shows the view (removing
  `hidden`, adding `flex`) when the tab opens and hides it when another one does.

Every file is a path inside the plugin's folder; a missing one refuses the tab. What the page loads, in this order:

| Part | Loaded | For |
|---|---|---|
| `styles` | in the head | the tab's CSS |
| `early` | classic scripts, after the core's shared ones (`Route`) and before `script.js` | the tab's route words: `Route.addTab` |
| `scripts` | classic scripts, after `script.js` | code that reads the page's globals |
| `modules` | ES modules, after the core's | most of a tab: modules import each other relatively |

A plugin's `ui/<dir>/*.js` and `*.css` are served under a content hash (`/plugins/<name>/v/<hash>/ui/...`), cached for
good and never stale, as the core's own files are; anything else in its folder is served uncached.

What a page script uses, on `window.LMDash` (ui/shared/lmdash.js). `window.LLDash`, its name before the project became
LM-Dash (2026-12-08), is the same object, so plugins written for it keep working (`LLDash.hasPlugin` and the rest):

| Call | What it does |
|---|---|
| `LMDash.tabs` | the plugin tabs on this page, in nav order |
| `LMDash.onTab(id, {show(route, info), hide()})` | the tab opens: `show` with its route, and again for each route while it is open (`info.prev`, `info.again`); another tab opens: `hide` |
| `LMDash.onStream(name, fn(value, data))` | a named event on the status stream (`ctx.broadcastEvent(name, value)` on the server); kept across the page's reconnects |
| `LMDash.on(event, fn)` | the page's own events: `progress` (`{phase: 'prefill' \| 'gen', text}`, the dashboard's own server's request in the top strip's words), `completion` (a finished request's Monitor row), `telemetry-rate` (the recording rate changed, in ms), `omni-smoothing` (the charts' smoothing switch) |
| `LMDash.provide(name, value)`, `LMDash.provider(name)` | what a plugin adds to a core feature, by the feature's name; the core asks for it when it needs it, so the plugin's script may load after the core's. Two today. `profilepicker.rank`: the launcher's profile picker ranking its models (`{subtitle, note, keyOf(path), load() -> Promise of rank(paths) -> {models, error}, head(group) -> {badge, bits}}`, ui/profilepicker/index.js); the bench plugin's puts them best quality first. Without one the picker lists models by name. `monitor.transcript`: Monitor's server cards opening a lane's live conversation (`{mount(host, lane) -> {unmount()}, liveHref(lane) -> link or null}`, script.js syncMonitorTranscript); the bench plugin's is its live chat on the lane's tap. Without one the cards have no Transcript toggle |
| `LMDash.lanes()`, `LMDash.onLanes(fn)` | the latest lanes answer (`GET /api/lanes/live`'s body, as the stream's lanes tick and the server's phase edges bring it, with `at`), and each one as it arrives |
| `Route.addTab(id, {parse, format, resolve, words})` | from an `early` script: the tab's own routes. Without it, `#<id>/a/b` is `{tab: id, path: ['a', 'b']}`. `parse(seg)` gets the hash split on `/` (undecoded), `format(route)` returns a `#...` hash, `resolve(route, defaults)` fills in what a short link leaves out, `words` are other words that open the tab (an old name). A grammar that throws gives the plain route. |

The router reads the URL after every script has run, so a deep link into a plugin's tab works from a cold load. A
link into a tab whose plugin is not loaded opens Chat.

The page's own globals a plugin's scripts may also use: `Route` and `Nav` (ui/shared/route.js: the routes and the
page's router), `Poll` (ui/shared/poll.js: polls that stop while the page is hidden), `ModelName` and `CtxLabel` (a
model's display name, a context size in words), and the vendored `Chart` (Chart.js) and `marked`. They are loaded
before any plugin script. A plugin's ES module that reads them where they may not be loaded (the module imported
under Node by a test or by the plugin's server code) loads them itself: the bench plugin's
`ui/benchmarks/coreglobals.js` shows how.

## dash-cli commands

A plugin's terminal commands are declared in its `plugin.json`, not registered: dash-cli decides what a command line is
before it talks to any server, and works offline. It finds the plugins as the dashboard does (`dashboard.config.json`
`plugins` and `LMDASH_PLUGINS`, relative to the LM-Dash checkout: `$LMDASH_DIR`, else the one dash-cli sits in), reads
their manifests, and lists their commands beside its own (`llama-cli help`). A command named like one of dash-cli's own
(`models`, `profile`, `tunnel`, `start`, `stop`, `help`) is left out, and so is one another plugin took first. The
server checks the same entries when it loads the plugin, and `GET /api/plugins` lists them.

```json
"cli": { "watch-run": { "module": "cli/watch-run.mjs", "description": "Stream the running benchmark's conversation" } }
```

The module is an ES module, loaded from the plugin's folder on this machine only when its command runs. It exports
`run({server, token, out, err, fetch, chalk})`: the dashboard's URL and the tunnel-gate password from `--server` /
`--token` (else `MC_SERVER` / `MC_TOKEN`, else dash-cli's config), the output streams, `fetch`, and dash-cli's `chalk`.
It imports none of dash-cli's packages or files, which would not resolve from the plugin's folder. dash-cli never runs
code a server sends: on a machine without the plugin, its commands are unknown commands.

## Testing one

A plugin's tests live in its own `test/` folder as `*.test.js` (`node --test`), and the dashboard's `npm test` runs them
with its own (`plugins/*/test/*.test.js`). They reach the core through one helper, never by `../../..`: the bench
plugin's `test/dash.js` finds the LM-Dash checkout as its `lib/core.js` does (`$LMDASH_DIR`, or the older `$LLDASH_DIR`, else the checkout the
plugin sits in). So the same tests run from a copy of the plugin anywhere:

```sh
LMDASH_DIR=~/code/LM-Dash NODE_PATH=~/code/LM-Dash/node_modules node --test test/*.test.js
```

`NODE_PATH` lends the plugin the core's npm packages until it carries its own. The core's tests load no plugin: the
router's run on a copy of a deep tab's route words, `test/fixtures/routes-deep.js`.
