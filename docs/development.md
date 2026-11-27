# Development

## Tests

```bash
npm test                    # node --test test/  (the dashboard's unit tests)
cd dash-cli && npm test     # the terminal client's tests
```

**Requirements.** The tests need no GPU, no running dashboard and no network.
Some of them use:

- temporary SQLite databases, through `better-sqlite3`;
- `python3`, for the live-API test, which is skipped without it;
- `git`, in a temporary directory.

**Optional data.** A few tests use local data when it exists and skip
otherwise.

**Older Node versions.** If `node --test <dir>` does not pick up the test files
on your Node version, use `node --test test/*.test.js` instead.

**Live test.** `dash-cli/test/live-cycle.sh` runs against the **live**
dashboard and stops the loaded model. See
[terminal-client.md](terminal-client.md#notes).

## Public repo and private material

This repository is public. The machine it runs on also hosts a private coding
benchmark, whose task prompts, hidden tests and grading notes must never be
published. Since 2026-10-27 the two are kept apart by design rather than by
care at push time:

- **Only public history here.** Local `master` is the published `master`. The
  author's lab notes, the dashboard tests built from real benchmark runs, and
  the local history from before 2026-10-27 live in a separate private
  repository next to this one, which has no public remote.
- **Notes show up as symlinks.** A few notes the author keeps beside the code
  (results logs, the experiment backlog the auto-queue reads) are symlinks into
  the private repository. Their names are listed in `.gitignore`, and a symlink
  only ever commits its target path, never the content.
- **Tests.** `npm test` runs every test that ships with this repository. The
  tests that need real run data are kept and run in the private repository.
- **Hooks on the author's checkout** (through `core.hooksPath`; cloning does
  not install them):
  - A **pre-commit** hook refuses commits with a non-noreply author, any of the
    private file names, or a symlink into the private repository.
  - A **pre-push** hook allows only a fast-forward of `master`: no other
    branch, no tags, no deletes or force pushes. It then scans everything the
    push adds, both files and commit messages, against text drawn from the
    benchmark's tasks. Any match outside a reviewed allowlist blocks the push.
    It also blocks when the scan cannot run.

If you run your own private benchmark against this dashboard, keep its material
out of this tree the same way: in a separate repository, linked in if the
dashboard needs to read it. [building-benchmark-tasks.md](building-benchmark-tasks.md)
covers keeping a task set private in general.

## CSS and fonts

`vendor/tailwind.css` is a prebuilt, purged Tailwind build. **A Tailwind class
used for the first time does nothing until you rebuild:**

```bash
npm install           # once: pulls in the tailwindcss + font dev dependencies
npm run build:css     # regenerates vendor/tailwind.css
npm run build:fonts   # regenerates vendor/fonts.css (Inter + JetBrains Mono, inlined)
```

- **Scanned files:** `index.html`, `script.js`, `ui/**`, and the plugins' `ui/**` and `public/**`.
- **Theming:**
  - `tailwind.config.js` remaps the `gray`/`indigo` palettes and the font
    stacks.
  - `tailwind.src.css` holds:
    - the design tokens (`:root` CSS variables);
    - base styles;
    - shared components: `.card`, `.btn`, `.chip`, `.nav-tab`, `.seg-btn`,
      `.tile` and `.side-group`.
  - `ui/shared/theme.js` applies the same tokens to Chart.js.
- **Committed output.** The built CSS and fonts are committed, so users never
  need to run these steps.

## Offline use

Chart.js, marked, the CSS and the fonts are all vendored under `vendor/`, so the
UI loads no CDN assets and works without internet access.

Only these features reach the internet:

- the Hugging Face model search, which runs in the browser against
  `huggingface.co`;
- the chat's web search and web fetch, which run on the server;
- the public suites' own downloads.

## Assets and reloading

The page loads `script.js`, `vendor/` and the `ui/` modules under content-hashed
`/v/<hash>/` URLs, so reloading the page always picks up edited files.

Changes to `server4.js` or `lib/` need a dashboard restart. A restart unloads
the model; see the [README](../README.md#startup-and-shutdown).

## Tools

- `tools/migrate-profile-paths.js` shows, and with `--write <new-file>` writes,
  a portable version of the profile store.
- `tools/weights-registry.js` builds `weights-registry.json`, the cache of GGUF
  content fingerprints, from the paths recorded in the database. With `--hf` it
  also looks files up on Hugging Face.
- `tools/build-fonts.js` is the script behind `npm run build:fonts`.
- `bench-tools/sweep-submit.py` and `bench-tools/depth_sweep.py`: see
  [benchmarking.md](benchmarking.md).

## HTTP API overview

Everything the UI and the CLI do goes through HTTP and SSE on port 3000.
[API.md](../API.md) is the contract: payloads, status codes and examples.

| Area | Main routes |
|---|---|
| State stream | `GET /api/status` (SSE). `?ticks=1` adds per-second telemetry events. |
| Launch | `POST /api/start`, `POST /api/stop`, `POST /api/preview-command`, `GET /api/builds`, `GET /api/devices`, `GET /api/topology`, `GET /api/flags` |
| Models | `GET /api/models`, `GET /api/models/catalog`, `GET /api/model?key=` |
| Profiles | `GET`/`POST /api/profiles`, `DELETE /api/profiles/<name>` |
| Telemetry | `GET /api/telemetry/latest`, `GET /api/telemetry/range`, `POST /api/telemetry/rate`, `GET /api/slots` |
| History | `GET /api/logs/recent`, `/api/logs/range`, `/api/logs/samples`, `/api/logs/summary`, `/api/logs/csv` |
| Bench | `/api/bench/*` (llama-bench), `/api/sweep/*` (headless sweep), `/api/suite/*` (public suites) |
| Workers | `GET /api/worker/config`, `POST /api/worker/{start,stop,status,logs}` |
| Strata | `GET /api/strata/configs`, `POST /api/strata/preview` |
| Chat and tools | `POST /api/chat`, `POST /api/web-search`, `POST /api/web-fetch` |
| Remote access | `GET`/`POST /api/tunnel`, `POST /api/tunnel/login` |

These newer routes are not yet written up in API.md:

- `/api/telemetry/range`, `/api/logs/range`
- `/api/sweep/*`, `/api/suite/*`
- `/api/master/logs`
- `/api/posts/*`

Some examples:

```bash
curl -s localhost:3000/api/models | jq -r '.[].name'
curl -N localhost:3000/api/status                       # SSE frames: state, log lines, completions
curl -s -X POST localhost:3000/api/preview-command \
     -H 'Content-Type: application/json' -d @launch.json  # the exact command /api/start would run
```

`POST /api/chat` is a thin proxy. POST an OpenAI chat-completions request body
to it, and the model's response streams back, including through the tunnel.
Every request is recorded, whether it arrives through this proxy or directly
on the model's port.

## Project layout

```
server4.js               the backend: HTTP + SSE on :3000, launches and supervises
                         llama-server / Strata, parses logs, records requests, loads
                         plugins, RPC workers over SSH, tunnel and gate
monitor.py               telemetry helper on 127.0.0.1:8081 (nvidia-smi, amdgpu_top,
                         hwmon, /proc; RPC workers over ssh)
index.html, script.js    the main page (no build step)
ui/                      page modules: topology/, profilepicker/ (the launcher's saved
                         profiles and how each fits this machine), shared/ (the router,
                         the page API plugins use, model names, context labels, polls, theme)
lib/                     server modules (most are pure and unit-tested), e.g.
  plugins.js, pluginpage.js, assets.js   plugin loader; its page parts; hashed files
  devices.js               ordered device list and RPC workers
  topology.js              physical-card model of the machine; profile fit; launch gate
  deviceprobe.js           when --list-devices may run; device-list cache
  gpusafety.js             what startup cleanup and probes may touch
  launchguard.js           busy-card check for /api/start
  paths.js                 ~ and ${NAME} path expansion
  modelscan.js, mmproj.js  GGUF discovery and mmproj pairing
  weightsid.js             GGUF content fingerprints
  db.js, history.js        SQLite access; CSV + SQLite history merge
  reqsamples.js            per-request telemetry series
  telemetry.js, telemetryhistory.js   readings -> devices; 6 h telemetry ring buffer
  slots.js, tps.js         live rates from /slots and other sources
  strata.js, stratalog.js  Strata configs/overrides; Strata log parsing
  codestamp.js             the shared code's stamp the public site follows
  webfetch.js              the web_fetch tool
  gate.js                  tunnel login responses
db/schema.sql            SQLite schema
dash-cli/                terminal client (its own package.json and tests)
plugins/bench/           the bench plugin (docs/plugins.md): benchmarks, the Bench and
                         Results tabs, the queue, the posts editor; what a public
                         site built on it uses (publicdata.js, publiclive.js,
                         leakgate.js, postformat.js) -- the site itself is a
                         separate repo since 2026-11-27
  lib/                     models.js (the Results catalog; catalogcache.js /
                           catalogworker.js keep it prebuilt), queue.js, sweep.js,
                           suites.js, llamabench.js, publicdata.js, publiclive.js,
                           postsrepo.js, postformat.js, leakgate.js, ...
  ui/                      models/ (Results), benchmarks/, leaderboards/, livechat/,
                           autoqueue/, modelpicker/, profilepicker/ (its ranking for the
                           core's picker), posts/, shared/
  tools/                   config-identity.js (the config identity codebench asks)
  test/                    its tests (npm test runs them)
bench-tools/             sweep-submit.py (headless sweep client), depth_sweep.py
tools/                   migrate-profile-paths.js, weights-registry.js, build-fonts.js;
                         config-identity.js forwards to the bench plugin's
test/                    node:test unit tests and fixtures
vendor/                  Chart.js, marked, prebuilt Tailwind CSS, inlined fonts
ecosystem.config.js      pm2 apps
dashboard.config.example.json   starting point for dashboard.config.json
API.md, TOPOLOGY.md      API contract; hardware model and configuration reference
docs/                    these pages
```

## Limitations in detail

- **Linux only.** The code relies on `/proc`, `/sys/class/hwmon`,
  `/sys/bus/pci`, `ss` and `flock`.
- **GPU telemetry covers AMD and NVIDIA only.**
  - Fan RPM and memory temperature are AMD-only; NVIDIA reports fan percent.
  - Worker telemetry over SSH is NVIDIA-only.
- **Identical cards are paired by order.** Across backends and in telemetry, the
  k-th card of a model is assumed to be the same physical card.
- **An integrated GPU listed by a backend counts as a card.** It starts unticked
  in the device table.
- **"Busy" is a telemetry threshold.** For the probe rule, a card is busy at
  3 GB of VRAM in use or 30% utilization. Nothing is read from the engines.
- **Some defaults reflect the machines this was written on:**
  - `/data/models` is always scanned;
  - `bench-tools/depth_sweep.py` has hard-coded paths and devices;
  - parts of the optional benchmark integration assume a particular local
    setup.

  [TOPOLOGY.md](../TOPOLOGY.md) ("Still machine-specific") has the full list.
