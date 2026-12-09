# The web UI

Open `http://localhost:3000`. The UI is plain HTML and ES modules
(`index.html`, `script.js`, `ui/`), and every library is vendored, so there is
no build step.

## Tabs

The **top bar** has five tabs. The URL hash follows the current view, so the
browser's back button works.

| Tab | Shows |
|---|---|
| **Chat** (`#interactive`) | The dashboard's own chat with the loaded model. See [Chat](#chat). |
| **Monitor** (`#monitor`) | Live data for this browser session only. See [Monitor](#monitor). |
| **History** (`#history`) | Every recorded request, read from the CSV file and the SQLite database together. See [History](#history). |
| **Bench** (`#bench`) | Speed benchmarking: `llama-bench`, launch sweeps and public suites. Each has its own output pane and leaderboard. See [benchmarking.md](benchmarking.md). |
| **Results** (`#results`) | The model catalog. See [Results](#results). |

The top bar also has buttons that collapse the left and right sidebars, and a
pencil icon that opens the [posts editor](#posts-editor).

### Monitor

Monitor shows:

- a card for each running server;
- a "session activity" chart;
- prefill and generation t/s per server, as stacked charts;
- a table of requests.

Click a request row to see its launch config and a hardware chart for that
request alone.

### History

History has:

- a time-window chart you can pan, set to "last 24 h" or "all";
- a table of requests, grouped into runs, which loads older runs on demand.

### Results

Results has three kinds of page:

- **Overview boards** across all models.
- **A page per model,** with Speed, Quality, History, Tunings and Sources tabs.
- **Side-by-side comparisons** of two models.

Speed figures are per launch config and context depth, and include
prefill-vs-context curves.

GGUF files are identified by their content, so:

- a renamed or moved file keeps its history;
- two different files with the same name stay separate.

## Chat

The chat composer offers:

- **Attachments:** image, audio or video, when the model has an mmproj.
- **Thinking level per request:** template default, xhigh, medium, low or off.
  It is sent through `chat_template_kwargs`. It is in the settings (cog) menu,
  with the system prompt and extra template kwargs.
- **A show/hide-thinking toggle.**
- **A "web calls" toggle** for the web tools: on = no limit per answer,
  off = no web tools.
- **The settings (cog) menu:** it scrolls inside its own height limit, and
  the Save of a new agent chat's settings stays at its bottom. A tap or click
  on the cog opens and closes it; a tap outside the composer or Esc closes it.
  An open agent chat's controls apply at once and have no Save.
- **The agent chat's context meter** shows the last step's tokens (prompt +
  cached + completion) against the compaction point (window minus the
  compaction reserve), which is what opencode compares. A compaction entry
  says what the step before it had reached.

The web tools run on the server:

- `web_search` is a keyless DuckDuckGo search.
- `web_fetch` reads a public page as markdown. Its safety limits are in the
  [README](../README.md#the-web-fetch-tool).

Other behavior:

- Each answer has a small chart of the hardware while it was being generated.
- Saved chats are kept in the browser's local storage.
- "View logs (CSV)" opens the request CSV in a table.

The chat sends requests through `POST /api/chat`, a thin proxy to the model's
`/v1/chat/completions`. Like every other request, they are recorded.

## Left sidebar: launching

The top of the sidebar holds the main launch choices:

- the engine (`llama-server`, or "Strata · Maya": the config-file engines. Project Maya's `maya-*.json` configs, from
  `dashboard.config.json` `mayaInstalls`, are listed in the same picker under their install);
- saved profiles and the model picker;
- a Hugging Face search;
- the build;
- the [device table](launching-models.md#devices-an-ordered-list);
- the split mode;
- once a worker is enabled, a transport label (LAN, Thunderbolt or internet).
  It is recorded with each request;
- the **Images** switch, for this launch only. It is off at every page load, profile load and engine switch, and it
  is never saved in a profile.
  - **llama-server:** it loads the projector from Template & vision (`--mmproj`). The projector stays in system RAM
    unless you untick "projector in system RAM". That box can be unticked only when the launcher's VRAM estimate for
    this launch says the card has room for the projector and a picture, with about 1 GB to spare. Otherwise it is
    greyed out, and hovering it says why: how much VRAM is missing, or why there is no estimate. When it fits, hovering
    gives the estimated headroom.
  - **Strata:** it adds `--vision` and the CPU picture reader to a copy of the base config. Its "picture reader in
    system RAM" box is always ticked and greyed out: Strata's GPU picture reader is untested on RDNA3.
  - It is greyed out, with the missing file named, when the launch has no projector or no picture reader here. It is
    hidden where the engine reads no pictures.
- the **Projection** switch: the refusal-direction control vector for Qwen3.8-Flash-Next (Strata's "experimental speed
  projection" vector; not a speed feature: the model declines far fewer requests). Off by default. Unlike Images it is
  a setting: saved with a profile, restored on load, kept across an engine switch.
  - **llama-server:** only on a build that has `--control-vector-mode` (a build with the control-vector projection
    patch); stock llama.cpp and stock Avalon read "unavailable" with the reason.
  - **Strata:** a copy of the base config, `<base>-esp.<version>.dash.json`, with `--cvec-mode project`. A base that
    sets it itself shows "on in the base config".
  - **Maya:** Maya's own refusal ablation: the config's direction file, with its ablation default on (`"ablate":
    {"default": true}`) in a copy `<base>-ablate.<version>.<n>.dash.json`; the engine args are not changed. The detail
    line says what the direction was fitted on (Maya-S24, thinking off) and that thinking may need a stronger
    `--ablate-scale` (not offered here). A config that has it on already shows "on in the base config". A run with it is
    its own row ("refusal ablation on").
  - Greyed out, with the reason, for a model the vector was not made for. Turned on where it cannot be, it stays
    clickable and the launch is refused, never run without it.
  - A run with it is its own row ("projection on").

Below those are collapsible groups. Each group's header shows a one-line
summary of its settings:

- **Strata / Maya config** (see [launching-models.md](launching-models.md#strata-engine-optional)). For a Maya config
  only Max context (and the Sampling group) applies; the Strata-only fields are hidden. A line under the picker gives
  its model, the free memory its fixed RAM tier needs to launch (tier + headroom + margin) and what is free now, and a
  launcher that cannot run. Its launch claims every card its config names and is refused while a queue item runs on one
  of them, or while less memory than that is free ("launch anyway" lifts either, as for any launch).
- **Runtime:** context, GPU layers, KV cache types, MoE CPU layers, flash
  attention
- **Speculative decoding**
- **Sampling**
- **Template & vision:** the chat template and the image projector file that the Images switch loads
- **Advanced:** extra arguments, the flag reference (parsed from the selected
  build's `--help`), and the launch-command preview

The footer has:

- Save profile and Load model;
- a boot timer;
- past averages for the selected model.

Below the footer are the server logs, for the master and the workers.

## Right sidebar: telemetry

- prefill and generation t/s, broken down by server
- context-window fill
- VRAM per GPU and RAM per host
- network and t/s sparklines
- GPU temperature, power and utilization
- CPU utilization and temperature

There is one line and one bar per physical card, and each card keeps the same
color everywhere. Click any chart to open it full screen over a time window you
can pan. The poll rate is 0.5, 1 or 2 s.

## Posts editor

The pencil icon opens `/posts`. It edits the markdown posts and the home-page
text of the public results site (a separate repo built on the bench plugin; the preview uses its renderer, found
through `dashboard.config.json` `publicSiteDir`). It sits behind the
same password gate as the rest of the dashboard.
