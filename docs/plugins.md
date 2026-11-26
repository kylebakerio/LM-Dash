# Plugins

A plugin adds features to LL-Dash without the core knowing about them. The benchmark tools (codebench views, the run
queue, autoqueue, the results catalog and leaderboards, llama-bench, launch sweeps, public suites, the posts editor
and the public site) are one plugin, kept in their own repository. A dashboard without plugins launches models, opens
opencode on them and monitors them.

## Installing a plugin

Put the plugin's folder anywhere and list it in `dashboard.config.json`:

```json
{ "plugins": ["~/lldash-plugins/bench"] }
```

Relative paths are read from the dashboard folder. `LLDASH_PLUGINS` (folders joined with `:`) adds more. Restart the
dashboard. The log says which plugins loaded, and why any were skipped. A plugin that fails to load is skipped, and
the dashboard runs without it.

## Writing one

A plugin is a folder holding `plugin.json` and the module it names:

```json
{ "name": "bench", "version": "1.0.0", "coreApi": 1, "main": "index.js", "description": "Benchmarks and results" }
```

- `name`: a lowercase slug, unique among the loaded plugins.
- `coreApi`: the plugin API version it was written for. A plugin for another version is skipped.

The module exports `register(ctx)`. Everything the plugin does goes through `ctx`. It never `require`s the core's
files, and the core never `require`s the plugin's. If `register` throws, nothing it registered is kept.

| `ctx` call | What it adds |
|---|---|
| `ctx.route({method?, path \| prefix, handle(req, res)})` | An HTTP handler. Plugin routes are tried before the core's. `path` matches the URL without its query exactly; `prefix` matches its start. |
| `ctx.timer(name, everyMs, fn)` | Periodic work, at least every second. It starts when the server listens and stops on shutdown. Errors are logged. |
| `ctx.hook(name, fn)` | An answer to one of the core's questions (below). |
| `ctx.tab({id, label, script, style?, order?})` | A page tab. The page loads `script` (a file in the plugin folder, served at `/plugins/<name>/...`). |
| `ctx.cli({name, module})` | A dash-cli view or command, from a module in the plugin folder. |
| `ctx.tables(sql)` | Tables and indexes in the shared database. Only `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` are accepted: a plugin never alters or drops a table, or touches existing rows. |
| `ctx.configKeys([...])` | The `dashboard.config.json` keys it reads. |

The core also passes the services a plugin may use on `ctx`: the config, the database, the data folder, telemetry
readings and the launch state. The core decides this list, and it grows with the plugin API version.

## Hooks

These are the points where the core asks plugins. Each has a rule for combining several plugins' answers. With no
plugin answering, the core behaves as a dashboard without that feature.

| Hook | Asked | Answer | Combined |
|---|---|---|---|
| `monitor.lanes` | each telemetry tick | work running outside the dashboard (e.g. queue lanes) for the Monitor | concatenated |
| `slots.liveState` | the `/slots` poll of a server the dashboard did not launch | what the plugin knows about that server's run, or `null` | the first answer |
| `launch.busyCards` | before a launch, with the cards it needs | `[{card, reason}]` for cards another workload holds; any answer refuses the launch | concatenated |
| `deviceProbe.locked` | before a `--list-devices` probe | `true` while the plugin holds the cards | any `true` |
| `requests.fingerprint` | when a request row is written | `{machine, build}`, or `null` | the first answer |

`GET /api/plugins` lists the loaded plugins, their tabs, CLI views and the hooks each one answers.
