// The Bench tab (2026-11-26, moved from script.js: the bench plugin's; a classic script after script.js, docs/plugins.md
// "The page"): llama-bench runs and their matrix, the launch A/B sweep, manual run lines, the public suites, and the
// sub-tabs over them (codebench's card is ui/benchmarks/index.js's).
//
// TRANSITIONAL-BENCH: it still reads script.js's own globals -- escapeHtml, MN, fmtDuration, TV, parseManualLine,
// isLaunchableModel, buildConfigFromUI, currentTelemetryRateMs, the omni chart helpers (buildOmniDatasets,
// buildOmniOptions, omniPointLabelsPlugin, omniGapBandsPlugin, omniResetLines, renderOmniChartCore, setOmniDatasets,
// omniSmoothing, setOmniSmoothing, sessionOmniPreviewChart) and lastKnownServerState / lastKnownServerError -- where
// the page API (LMDash) has no call for them yet.

// --- Bench tab (llama-bench runner) ---
let benchTabInitialized = false;
let benchBuildsCache = [];
let benchModelsCache = [];
const benchDevicesByBuild = {}; // buildId -> devices[] from /api/devices
const benchTopologyByBuild = {}; // buildId -> that response's `topology` (which ids are one physical card)
let benchAutoQueue = [];
let benchAutoTotal = 0;

async function fetchBenchDevices(buildId) {
    if (benchDevicesByBuild[buildId]) return benchDevicesByBuild[buildId];
    try {
        const data = await (await fetch(`/api/devices?build=${encodeURIComponent(buildId)}`)).json();
        benchDevicesByBuild[buildId] = data.devices || [];
        benchTopologyByBuild[buildId] = data.topology || null;
    } catch { benchDevicesByBuild[buildId] = []; }
    return benchDevicesByBuild[buildId];
}
// One physical card listed under two backends is not a pair worth benchmarking; two identical cards are.
// The description cannot tell those apart (identical cards share one, one card under two backends has two), so the
// build's topology decides (TopoView.samePhysical; /api/devices `topology`).
function benchSamePhysical(a, b) {
    const topo = Object.entries(benchDevicesByBuild).find(([, list]) => list.includes(a) || list.includes(b));
    return TV.samePhysical(a, b, topo ? benchTopologyByBuild[topo[0]] : null);
}
function benchIsIgpu(d) { return /intel|iris|integrated/i.test(d.description || ''); }
// Every k-combination of devices on k distinct physical cards (no iGPUs).
function benchDistinctCombos(devices, k) {
    const out = [];
    const pick = (start, acc) => {
        if (acc.length === k) { out.push(acc); return; }
        for (let i = start; i < devices.length; i++) {
            const d = devices[i];
            if (benchIsIgpu(d) || acc.some(x => benchSamePhysical(x, d))) continue;
            pick(i + 1, [...acc, d]);
        }
    };
    pick(0, []);
    return out;
}

async function populateBenchDeviceDropdown() {
    const buildId = document.getElementById('bench-build').value;
    const devices = await fetchBenchDevices(buildId);
    const sel = document.getElementById('bench-devices-select');
    const opts = ['<option value="">(all devices)</option>'];
    for (const d of devices) {
        opts.push(`<option value="${d.id}">${d.id} solo — ${d.description}</option>`);
    }
    for (let i = 0; i < devices.length; i++) {
        for (let j = i + 1; j < devices.length; j++) {
            const a = devices[i], b = devices[j];
            if (benchSamePhysical(a, b)) continue;
            // llama-bench combines devices with '/'; a comma would mean
            // "bench each device separately".
            opts.push(`<option value="${a.id}/${b.id}">${a.id}+${b.id} — pair</option>`);
        }
    }
    // Three distinct physical cards. RPC workers aren't offered: the bench
    // runner doesn't start them (a Custom entry plus --rpc in extra args works
    // for a worker that's already running).
    for (const t of benchDistinctCombos(devices, 3)) {
        opts.push(`<option value="${t.map(d => d.id).join('/')}">${t.map(d => d.id).join('+')} — triple</option>`);
    }
    opts.push('<option value="__custom__">Custom…</option>');
    sel.innerHTML = opts.join('');
    document.getElementById('bench-devices').classList.add('hidden');
}
function getBenchDevices() {
    const sel = document.getElementById('bench-devices-select');
    if (sel.value === '__custom__') return document.getElementById('bench-devices').value.trim() || null;
    return sel.value || null;
}

async function initBenchTab() {
    if (benchTabInitialized) return;
    benchTabInitialized = true;
    try {
        const { builds } = await (await fetch('/api/builds')).json();
        benchBuildsCache = builds || [];
        const buildSel = document.getElementById('bench-build');
        buildSel.innerHTML = benchBuildsCache.map(b => `<option value="${b.id}">${b.label}</option>`).join('');
        // Default to the build that exposes the most backends (usually the
        // CUDA+Vulkan one) -- that's the right binary for comparisons.
        const cudaBuild = benchBuildsCache.find(b => /cuda/i.test(b.id) || /cuda/i.test(b.label));
        if (cudaBuild) buildSel.value = cudaBuild.id;
        buildSel.addEventListener('change', populateBenchDeviceDropdown);
        await populateBenchDeviceDropdown();
    } catch (e) { /* leave empty; server falls back to first build */ }
    document.getElementById('bench-devices-select').addEventListener('change', (e) => {
        document.getElementById('bench-devices').classList.toggle('hidden', e.target.value !== '__custom__');
    });
    try {
        const data = await (await fetch('/api/models')).json();
        benchModelsCache = (Array.isArray(data) ? data : (data.models || []))
            .filter(isLaunchableModel)
            .slice().sort((a, b) => parseFloat(a.size) - parseFloat(b.size));
        const optsHtml = benchModelsCache.map(m => `<option value="${m.path}">${escapeHtml(MN.modelName(m.name))} (${m.size} GB)</option>`).join('');
        document.getElementById('bench-model').innerHTML = optsHtml;
        document.getElementById('bench-auto-model').innerHTML = optsHtml; // smallest first: solo runs need a one-card fit
    } catch (e) {
        document.getElementById('bench-model').innerHTML = '<option value="">failed to load models</option>';
    }
    try {
        const saved = JSON.parse(localStorage.getItem('bench_auto_queue') || 'null');
        if (saved?.queue?.length) {
            const btn = document.getElementById('bench-auto-resume');
            btn.textContent = `Resume matrix (${saved.queue.length} runs pending)`;
            btn.classList.remove('hidden');
        }
    } catch (e) {}
}
let benchIsRunning = false;
let abRunning = false; // llama-server sweep in flight (see runSweep)
function setBenchRunningUI(running) {
    benchIsRunning = running;
    const rq = document.getElementById('bench-run-queued');
    if (rq) { rq.disabled = running; rq.style.opacity = running ? '0.45' : ''; rq.style.cursor = running ? 'not-allowed' : ''; }
    document.getElementById('bench-run').classList.toggle('hidden', running);
    document.getElementById('bench-stop-btn').classList.toggle('hidden', !running);
    if (!running && benchAutoQueue.length === 0) document.getElementById('bench-status').textContent = '';
    else if (running && benchAutoTotal === 0) document.getElementById('bench-status').textContent = 'running...';
}
// Structured output: llama-bench emits markdown pipe-tables; render those as
// real HTML tables (constant columns collapsed into a caption line so the
// interesting columns fit without sideways scrolling) and style the log lines
// around them. Re-renders are debounced since lines stream in fast.
// --- Bench output: one buffer and one pane PER SUB-TAB ---
// Both producers stream into the same status-stream `bench` event and the same on-disk transcript
// (logs/bench-history.log), so the split is done by BLOCK OWNER, not by line: the sweep writes
// its notes under a `===== llama-server: <label> =====` header and llama-bench under
// `===== llama-bench N/M: ... =====` (or a bare `$ ...llama-bench` line in old transcripts).
// Splitting on the header instead of on "who is running right now" means the whole persisted
// history sorts correctly too, not just live runs.
//   - each pane keeps its own buffer, so switching sub-tabs loses nothing
//   - each pane keeps its own scrollTop (scrollTop cannot be set on a hidden element, so it is
//     remembered on hide and reapplied on show)
//   - a hidden pane is marked dirty rather than re-rendered, so a running sweep does not pay
//     to redraw the llama-bench transcript on every progress line
const BENCH_PANE_EL = { hw: 'bench-output', server: 'bench-output-server' };
const BENCH_PANE_LABEL = { hw: 'llama-bench runs only', server: 'llama-server sweep runs only' };
let benchPaneLines = { hw: [], server: [] };
let benchPaneScroll = { hw: 0, server: 0 };
let benchPaneDirty = { hw: true, server: true };
let benchActivePane = 'hw';
let benchStreamOwner = 'hw';        // which pane the line currently streaming in belongs to
let benchRenderTimer = null;

// Which pane owns a block, from its `===== ... =====` title.
function benchOwnerForTitle(title) {
    return /^\s*(llama-server:|sweep:)/i.test(String(title || '')) ? 'server' : 'hw';
}
// Progress: each completed llama-bench test prints one result row (they all
// contain the +/- stddev marker), and the expected count is knowable from the
// params (tests x depths), so the status line can show real progress.
let benchRunStartedAt = 0;
let benchRunRowsDone = 0;
let benchRunRowsExpected = 0;
let benchTickTimer = null;

// Route one transcript line into its owning pane and run the side effects that belong to
// that pane only. `sideEffects` is false during a bulk replay (initial load / Restore from
// log) so replaying history cannot flip the "running" UI or reset the progress counter.
function routeBenchLine(line, sideEffects) {
    if (line.startsWith('===== ')) benchStreamOwner = benchOwnerForTitle(line.replace(/=+/g, '').trim());
    // Old transcripts have titleless blocks (`--- <time> --- / $ <cmd>`). The command itself
    // says who owns them, which also makes Restore-from-log robust for anything written before
    // the `===== llama-server:` header existed.
    else if (line.startsWith('$ ')) {
        if (/llama-bench/.test(line)) benchStreamOwner = 'hw';
        else if (/llama-server/.test(line)) benchStreamOwner = 'server';
    }
    const owner = benchStreamOwner;
    const buf = benchPaneLines[owner];
    buf.push(line);
    if (buf.length > 4000) benchPaneLines[owner] = buf.slice(-3000);
    if (!sideEffects) return owner;

    if (owner === 'hw') {
        if (/±/.test(line) && /^\s*\|/.test(line)) { benchRunRowsDone++; updateBenchProgressText(); }
        if (line.startsWith('$ ')) {
            // A llama-bench run started (possibly server-chained from the matrix queue) --
            // derive expected result rows from the command itself. Gated on the pane: a
            // finished sweep note also carries a `$ ` line, and that must not flip
            // llama-bench's running UI on.
            const pM = line.match(/ -p (\S+)/), nM = line.match(/ -n (\S+)/), dM = line.match(/ -d (\S+)/);
            setBenchRunningUI(true);
            startBenchProgress(expectedBenchRows(pM?.[1], nM?.[1], dM?.[1]));
        }
        if (line.startsWith('===== llama-bench ') || line.startsWith('===== matrix run ')) {
            const m = line.match(/(?:llama-bench|matrix run) (\d+)\/(\d+): (.*?) =====/);
            if (m) {
                document.getElementById('bench-auto-status').textContent = `matrix ${m[1]}/${m[2]}: ${m[3]}`;
                benchCurrentRunLabel = m[3];
                renderBenchCustomRows();
            }
        }
    }
    return owner;
}

function appendBenchLine(line) {
    const owner = routeBenchLine(line, true);
    scheduleBenchRender(owner);
}
// Bulk load: the server hands back the whole transcript with both producers interleaved, so
// the owner state machine is replayed over it from a clean slate.
function setBenchOutput(lines) {
    benchPaneLines = { hw: [], server: [] };
    benchStreamOwner = 'hw';
    for (const l of (lines || [])) routeBenchLine(l, false);
    scheduleBenchRender('hw');
    scheduleBenchRender('server');
}
function scheduleBenchRender(pane) {
    // A hidden pane is marked dirty instead of redrawn: its scrollTop cannot be restored while
    // it is display:none, and a running sweep should not pay to redraw the llama-bench
    // transcript on every progress line.
    if (pane && pane !== benchActivePane) { benchPaneDirty[pane] = true; return; }
    if (benchRenderTimer) return;
    benchRenderTimer = setTimeout(() => { benchRenderTimer = null; renderBenchOutput(); }, 200);
}
// Bench telemetry omni chart -- same dataset builder as everywhere else.
let benchOmniChartInst = null;
function renderBenchOmni(samples, full) {
    const canvas = document.getElementById('benchOmniChart');
    if (!canvas) return;
    if (!benchOmniChartInst) {
        const opts = buildOmniOptions();
        opts.scales.x.title.display = false;
        benchOmniChartInst = new Chart(canvas.getContext('2d'), {
            type: 'line',
            data: { datasets: buildOmniDatasets([], 'rgba(74,222,128,1)') },
            options: opts,
            plugins: [omniPointLabelsPlugin, omniGapBandsPlugin]
        });
        canvas.style.cursor = 'pointer';
        canvas.title = 'Click to expand';
        canvas.addEventListener('click', () => {
            const full = benchOmniChartInst.$fullSamples?.length
                ? benchOmniChartInst.$fullSamples : benchOmniChartInst.$lastSamples;
            if (full?.length) renderOmniChartCore(full, 'Bench Run Telemetry', 'rgba(74,222,128,1)', true);
        });
    }
    // $lastSamples is what's DRAWN (the 10-minute live window); $fullSamples is
    // everything recorded this run, which is what the expand view should show.
    benchOmniChartInst.$lastSamples = samples || [];
    benchOmniChartInst.$fullSamples = (full && full.length) ? full : (samples || []);
    setOmniDatasets(benchOmniChartInst, buildOmniDatasets(samples || [], 'rgba(74,222,128,1)'));
}
let benchOmniPollTimer = null;
// Accumulated across the whole run, NOT just the current request. The server
// hands out per-request sample buffers: takeRequestSamples() empties
// activeRequestSamples on every request's "total time" line, so polling it
// directly made the chart wipe and restart from one sample after every
// request (2 reps => the graph visibly "reset" mid-run). Merge by timestamp
// instead so one sweep row draws one continuous series. Cleared when a run
// starts, and by the existing "reset lines" control.
let benchOmniAccum = [];
let benchOmniPollStartedAt = 0;
let benchOmniLastCount = -1;
// Live mini-chart window: plot only the last 10 minutes.
const BENCH_OMNI_WINDOW_MS = 10 * 60 * 1000;
// Draw off the critical path: coalesce to one draw per frame (idle if the
// browser offers it) so a slow rebuild never blocks input handling. Any
// samples that arrive while a draw is pending simply replace the pending one.
let benchOmniPendingDraw = null;
let benchOmniPendingFull = null;
let benchOmniDrawScheduled = false;
const scheduleIdle = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn, { timeout: 1000 })
    : (fn) => requestAnimationFrame(fn);
function scheduleBenchOmniDraw(view, full) {
    benchOmniPendingDraw = view;
    benchOmniPendingFull = full;
    if (benchOmniDrawScheduled) return;
    benchOmniDrawScheduled = true;
    scheduleIdle(() => {
        benchOmniDrawScheduled = false;
        const v = benchOmniPendingDraw;
        const f = benchOmniPendingFull;
        benchOmniPendingDraw = null; benchOmniPendingFull = null;
        if (v && !document.hidden) renderBenchOmni(v, f);
    });
}
function startBenchOmniPoll() {
    if (benchOmniPollTimer) return;
    benchOmniAccum = [];
    benchOmniLastCount = -1;
    // Anything already in the server's buffer predates this run -- it's the
    // tail of the PREVIOUS request (sampling keeps going for
    // ACTIVITY_TIMEOUT_MS after one finishes). Including it stranded a few
    // orphan points minutes to the left of the real data, stretching the axis
    // and painting the whole model-load window as one huge gap band.
    benchOmniPollStartedAt = Date.now();
    // Asks only while there is something to show or keep (2026-10-22: it ran on every Bench sub-tab, codebench's too,
    // at 60 requests a minute): a run this tab started is RECORDED, hidden tab or not (its blocks save these samples);
    // otherwise only while a speed sub-tab -- the one with the chart -- is on screen and the page is visible.
    const recording = () => !!benchRunStartedAt || !!liveSweepBlock;
    benchOmniPollTimer = Poll.every(async () => {
        if (!recording() && benchSubtab !== 'card-test' && benchSubtab !== 'sweep') return;
        try {
            const data = await (await fetch('/api/logs/active-samples')).json();
            // keep showing the last finished run's series between runs instead
            // of blanking the chart with an empty active buffer
            if (data.samples?.length) {
                const seen = new Set(benchOmniAccum.map(s => s.t));
                for (const s of data.samples) {
                    if (s.t >= benchOmniPollStartedAt && !seen.has(s.t)) benchOmniAccum.push(s);
                }
                benchOmniAccum.sort((a, b) => a.t - b.t);
                // Still bound the accumulator itself (the display window below
                // limits what's DRAWN, not what's retained).
                if (benchOmniAccum.length > 20000) benchOmniAccum = downsampleSeries(benchOmniAccum, 10000);
                // The mini chart is a LIVE view, so keep the 1/s cadence --
                // just bound what it has to draw. Only the last
                // BENCH_OMNI_WINDOW_MS is plotted (older samples stay in the
                // accumulator for the per-block save), and the window is
                // thinned to something a 128px-tall chart can actually
                // resolve. Rebuilding ~14 full-length datasets every second is
                // what made the tab unresponsive.
                const cutoff = Date.now() - BENCH_OMNI_WINDOW_MS;
                const win = benchOmniAccum.filter(s => s.t >= cutoff);
                const view = win.length > 400 ? downsampleSeries(win, 400) : win;
                // Never pay chart-rebuild cost for a chart nobody can see.
                // Samples keep accumulating either way, so a hidden/background
                // tab (the overnight case) redraws once on return instead of
                // thousands of times unseen -- which is what actually ran the
                // renderer out of memory.
                if (document.hidden || !view.length) return;
                if (view.length !== benchOmniLastCount) {
                    benchOmniLastCount = view.length;
                    scheduleBenchOmniDraw(view, benchOmniAccum);
                }
            }
        } catch (e) {}
    }, Math.max(500, currentTelemetryRateMs), { whileHidden: recording });
}
function stopBenchOmniPoll() {
    if (benchOmniPollTimer) benchOmniPollTimer.stop();
    benchOmniPollTimer = null;
    // one last fetch for the finished run's full series -- but don't let it
    // replace a richer accumulated series (llama-server sweeps accumulate
    // across several requests; /api/bench/status only carries the last one).
    fetch('/api/bench/status').then(r => r.json()).then(st => {
        const final = st.samples || [];
        renderBenchOmni(final.length >= benchOmniAccum.length ? final : benchOmniAccum);
    }).catch(() => {});
}

function benchElapsedText() {
    if (!benchRunStartedAt) return '';
    return fmtDuration(Math.floor((Date.now() - benchRunStartedAt) / 1000));
}
function updateBenchProgressText() {
    const parts = [];
    if (benchRunRowsExpected > 0) parts.push(`results ${benchRunRowsDone}/${benchRunRowsExpected}`);
    parts.push(benchElapsedText());
    document.getElementById('bench-status').textContent = 'running · ' + parts.filter(Boolean).join(' · ');
}
function startBenchProgress(expectedRows) {
    benchRunStartedAt = Date.now();
    benchRunRowsDone = 0;
    benchRunRowsExpected = expectedRows || 0;
    if (benchTickTimer) clearInterval(benchTickTimer);
    benchTickTimer = setInterval(updateBenchProgressText, 1000);
    updateBenchProgressText();
    startBenchOmniPoll();
}
function stopBenchProgress() {
    if (benchTickTimer) clearInterval(benchTickTimer);
    benchTickTimer = null;
    benchRunStartedAt = 0;
    // one fetch for the finished run's full series; the 2s poll itself keeps
    // running as long as the Bench tab is open (see tab handlers)
    fetch('/api/bench/status').then(r => r.json()).then(st => { if (st.samples?.length) renderBenchOmni(st.samples); }).catch(() => {});
}
// (p-values + n-values) x depths = expected result rows for one run
function expectedBenchRows(nPrompt, nGen, depths) {
    const tests = (nPrompt ? String(nPrompt).split(',').length : 0) + (nGen ? String(nGen).split(',').length : 0);
    const d = depths ? String(depths).split(',').filter(Boolean).length : 1;
    return tests * Math.max(d, 1);
}
function renderBenchLogLine(line) {
    const esc = escapeHtml(line);
    if (line.startsWith('===== ')) return `<div class="text-indigo-300 font-semibold pt-2">${esc}</div>`;
    if (line.startsWith('$ ')) return `<div class="text-amber-400 whitespace-pre-wrap break-all">${esc}</div>`;
    if (line.startsWith('[bench]') || line.startsWith('[matrix]') || line.startsWith('[sweep]')) return `<div class="text-orange-400">${esc}</div>`;
    if (!line.trim()) return '<div class="h-1"></div>';
    return `<div class="text-gray-500 whitespace-pre-wrap break-all">${esc}</div>`;
}
function renderBenchTable(lines) {
    const rows = lines
        .map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()))
        .filter(cells => !cells.every(c => /^:?-{2,}:?$/.test(c)));
    if (rows.length === 0) return '';
    const header = rows[0];
    const dataRows = rows.slice(1);
    if (dataRows.length === 0) return renderBenchLogLine(lines[0]);
    // Collapse columns identical across every data row into a caption line.
    const constCols = [], varCols = [];
    header.forEach((h, ci) => {
        const vals = dataRows.map(r => r[ci] ?? '');
        if (dataRows.length > 1 && vals.every(v => v === vals[0])) constCols.push(ci);
        else varCols.push(ci);
    });
    const caption = constCols.map(ci => `${escapeHtml(header[ci])}: <span class="text-gray-300">${escapeHtml(dataRows[0]?.[ci] ?? '')}</span>`).join(' · ');
    const th = varCols.map(ci => `<th class="text-left font-medium px-2 py-1">${escapeHtml(header[ci])}</th>`).join('');
    const trs = dataRows.map(r => '<tr class="border-b border-gray-800/50">' + varCols.map(ci => {
        const v = r[ci] ?? '';
        const numeric = /^[\d.,\s±\u00b1]+$/.test(v);
        return `<td class="px-2 py-1 whitespace-nowrap ${numeric ? 'text-right text-green-300' : ''}">${escapeHtml(v)}</td>`;
    }).join('') + '</tr>').join('');
    return `<div class="my-2 border border-gray-800 rounded-lg overflow-hidden inline-block">
        ${caption ? `<div class="px-2 py-1 text-[10px] text-gray-500 bg-gray-800/40">${caption}</div>` : ''}
        <table class="text-[11px]"><thead><tr class="text-gray-500 border-b border-gray-800">${th}</tr></thead><tbody>${trs}</tbody></table>
    </div>`;
}
// Device/backend init spam is identical every run -- fold each burst of it
// into a collapsed <details> so results dominate the view.
function isBenchBoilerplate(l) {
    return /^(ggml_|\s+Device \d|load_backend|build: |llama_model_load|main: )/.test(l) && !/error/i.test(l);
}
// Output is grouped into per-run accordion blocks, NEWEST FIRST -- the
// running block stays open at the top, finished ones collapse to a summary
// line (title + timestamp + pass/fail).
function splitBenchBlocks(lines) {
    const blocks = [];
    let cur = null;
    const newBlock = () => { cur = { lines: [], title: '', time: '', dev: '', cmd: '', hasCmd: false, status: 'running' }; blocks.push(cur); };
    for (const line of lines) {
        if (line.startsWith('===== ')) { newBlock(); cur.title = line.replace(/=+/g, '').trim(); continue; }
        if (line.startsWith('--- ') && (!cur || cur.hasCmd)) { newBlock(); }
        if (!cur) newBlock();
        if (line.startsWith('--- ')) { cur.time = line.replace(/---/g, '').trim(); continue; }
        if (line.startsWith('$ ')) {
            cur.hasCmd = true;
            if (!cur.cmd) cur.cmd = line.slice(2).trim(); // first $ line is the launch/bench command
            const devM = line.match(/-dev\s+(\S+)/);
            if (devM) cur.dev = devM[1];
        }
        if (line.includes('[bench] exited with code 0') || line.startsWith('[sweep] done')) cur.status = 'ok';
        else if (line.includes('[bench] exited') || line.includes('[bench] error') || line.startsWith('[sweep] failed')) cur.status = 'fail';
        cur.lines.push(line);
    }
    return blocks;
}
function renderBenchChunk(lines) {
    const isTableLine = (l) => /^\s*\|.*\|\s*$/.test(l);
    const chunks = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (isTableLine(line)) {
            const tbl = [];
            while (i < lines.length && isTableLine(lines[i])) { tbl.push(lines[i]); i++; }
            chunks.push(renderBenchTable(tbl));
        } else if (isBenchBoilerplate(line)) {
            const grp = [];
            while (i < lines.length && isBenchBoilerplate(lines[i])) { grp.push(lines[i]); i++; }
            chunks.push(`<details class="text-gray-600"><summary class="cursor-pointer text-[10px] select-none">backend init (${grp.length} lines)</summary>` +
                grp.map(l => `<div class="text-gray-600 text-[10px] whitespace-pre-wrap break-all pl-3">${escapeHtml(l)}</div>`).join('') + '</details>');
        } else {
            chunks.push(renderBenchLogLine(line));
            i++;
        }
    }
    return chunks.join('');
}
// Starred blocks: visual bookmarks on the collapsible rows, persisted by
// block identity (title|timestamp). Toggled via delegation so re-renders
// don't shed the handlers.
let benchStars = {};
try { benchStars = JSON.parse(localStorage.getItem('bench_stars') || '{}'); } catch (e) {}

// --- Per-block telemetry series (historical graphs in the accordion) ---
// Keyed by the same "title|time" identity the star bookmarks use, so a
// finished block can redraw the telemetry it was recorded with. Persisted to
// localStorage (the server does NOT keep per-run sample series on disk), and
// capped since each series is a few hundred points.
const BENCH_BLOCK_SAMPLES_KEY = 'bench_block_samples';
const BENCH_BLOCK_SAMPLES_MAX = 40;
let benchBlockSamples = {};
// Chart instances currently on screen, keyed by block identity, so each render
// can destroy the previous ones instead of leaking them. Declared here (not
// beside renderBenchOutput) because `const` has no hoisting and that function
// reads it.
const benchBlockCharts = new Map();
try { benchBlockSamples = JSON.parse(localStorage.getItem(BENCH_BLOCK_SAMPLES_KEY) || '{}'); } catch (e) {}
// Evenly thin a series to at most `max` points. A multi-minute run at 1
// sample/s is thousands of points -- far more than a 128px-tall chart can
// show, and enough to blow the localStorage quota once a few runs pile up.
function downsampleSeries(samples, max) {
    if (samples.length <= max) return samples.slice();
    const step = samples.length / max;
    const out = [];
    for (let i = 0; i < max; i++) out.push(samples[Math.floor(i * step)]);
    out[out.length - 1] = samples[samples.length - 1]; // keep the true end
    return out;
}
function saveBlockSamples(key, samples) {
    try {
        // store a trimmed copy -- only the fields the omni chart plots
        benchBlockSamples[key] = downsampleSeries(samples, 200).map(s => ({
            t: s.t, masterPwr: s.masterPwr, workerPwr: s.workerPwr,
            masterTemp: s.masterTemp, workerTemp: s.workerTemp,
            masterGpuUtil: s.masterGpuUtil, workerGpuUtil: s.workerGpuUtil,
            masterVram: s.masterVram, workerVram: s.workerVram,
            masterCpuUtil: s.masterCpuUtil, netMbps: s.netMbps,
            prefillTps: s.prefillTps, prefillTpsAvg: s.prefillTpsAvg, genTps: s.genTps,
            thinkTps: s.thinkTps, answerTps: s.answerTps,
            prefillProgress: s.prefillProgress,
            devices: Array.isArray(s.devices)
                ? s.devices.map(d => ({ label: d.label, host: d.host, pwr: d.pwr, temp: d.temp, util: d.util, vram: d.vram, thermal: d.thermal }))
                : undefined,
        }));
        const keys = Object.keys(benchBlockSamples);
        if (keys.length > BENCH_BLOCK_SAMPLES_MAX) {
            for (const k of keys.slice(0, keys.length - BENCH_BLOCK_SAMPLES_MAX)) delete benchBlockSamples[k];
        }
        // Retry on quota by evicting the oldest entries. Silently swallowing a
        // QuotaExceededError meant that once the store filled up -- which it
        // did, because an earlier version wrote the whole running accumulator
        // per row -- EVERY later save failed and only the entries written
        // before the store filled kept their graphs.
        let attempts = 0;
        for (;;) {
            try {
                localStorage.setItem(BENCH_BLOCK_SAMPLES_KEY, JSON.stringify(benchBlockSamples));
                break;
            } catch (err) {
                const ks = Object.keys(benchBlockSamples).filter(k => k !== key);
                if (!ks.length || ++attempts > 40) {
                    // Can't fit even alone: drop everything else and keep this one.
                    try { localStorage.setItem(BENCH_BLOCK_SAMPLES_KEY, JSON.stringify({ [key]: benchBlockSamples[key] })); } catch (e2) {}
                    break;
                }
                for (const k of ks.slice(0, Math.max(1, Math.ceil(ks.length / 4)))) delete benchBlockSamples[k];
            }
        }
    } catch (e) { /* graphs are a nicety, never break the run over it */ }
}

// --- In-progress sweep row (live accordion block) ---
// Shape matches splitBenchBlocks() output so renderBenchOutput can treat it
// like any other block. `liveLine` is the one mutable status line (prefill %
// / generating N tok @ X t/s) updated straight from the SSE progress events.
let liveSweepBlock = null;
function beginLiveSweepBlock(label, cmd) {
    liveSweepBlock = {
        startedAt: Date.now(),
        lines: [`$ ${cmd || ''}`, '[sweep] starting…'],
        title: `llama-server: ${label}`,
        time: new Date().toLocaleString(),
        dev: '', hasCmd: true, status: 'running',
        liveLine: '[sweep] starting…',
        reps: [],
    };
    // Sweep pane only -- a sweep in flight must not appear under llama-bench. Via the
    // scheduler so a sweep running while llama-bench is on screen only marks that pane dirty.
    scheduleBenchRender('server');
}
function updateLiveSweepBlock(text) {
    if (!liveSweepBlock) return;
    const structureChanged = liveSweepBlock.lines.length !== liveSweepBlock.reps.length + 2;
    liveSweepBlock.liveLine = text;
    // rebuild: command, any finished reps, then the current live line
    liveSweepBlock.lines = [liveSweepBlock.lines[0], ...liveSweepBlock.reps, text];
    // Fast path: this fires on every progress event (multiple times a second
    // during prefill). A full renderBenchOutput() there rebuilds the entire
    // transcript's innerHTML and re-instantiates every block chart, which is
    // both janky and how the tab used to run itself out of memory. Only the
    // one status line actually changed, so poke it directly and re-render
    // solely when the block's structure changed (a rep landed).
    const liveEl = document.getElementById('live-sweep-line');
    if (liveEl && !structureChanged) { liveEl.textContent = text; return; }
    scheduleBenchRender('server');
}
function addLiveSweepRep(res, repIdx) {
    if (!liveSweepBlock) return;
    liveSweepBlock.reps.push(
        `[rep ${repIdx}] prompt ${res.promptTokens ?? '?'} tok @ ${res.promptTps != null ? Number(res.promptTps).toFixed(1) : '?'} t/s · ` +
        `gen ${res.genTokens ?? '?'} tok @ ${res.genTps != null ? Number(res.genTps).toFixed(1) : '?'} t/s` +
        (res.draftAcceptRate != null ? ` · draft ${(res.draftAcceptRate * 100).toFixed(0)}%` : ''));
    updateLiveSweepBlock(liveSweepBlock.liveLine);
}
// The live sweep overlay belongs to the sweep pane only.
function endLiveSweepBlock() { liveSweepBlock = null; scheduleBenchRender('server'); }

// Star toggling and lazy chart drawing are bound on BOTH panes -- each pane is an independent
// transcript with its own blocks, and a star is keyed by block identity, not by pane.
for (const paneId of Object.values(BENCH_PANE_EL)) {
    const pEl = document.getElementById(paneId);
    if (!pEl) continue;
    pEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.bench-star');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation(); // don't toggle the <details> open/closed
        const key = btn.dataset.starkey;
        if (benchStars[key]) delete benchStars[key]; else benchStars[key] = 1;
        try { localStorage.setItem('bench_stars', JSON.stringify(benchStars)); } catch (err) {}
        renderBenchOutput();
    });
    // Lazy-draw on expand ('toggle' doesn't bubble, so capture).
    pEl.addEventListener('toggle', (e) => {
        const d = e.target;
        if (d.tagName === 'DETAILS' && d.open) d.querySelectorAll('canvas[data-blockchart]').forEach(drawBlockChart);
    }, true);
}

function renderBenchOutput(paneArg) {
    const pane = paneArg || benchActivePane;
    const el = document.getElementById(BENCH_PANE_EL[pane]);
    if (!el) return;
    benchPaneDirty[pane] = false;
    const prevScroll = el.classList.contains('hidden') ? benchPaneScroll[pane] : el.scrollTop;
    const blocks = splitBenchBlocks(benchPaneLines[pane] || []);
    // In-progress sweep row: a synthetic newest block so a running config is
    // visible in the transcript WHILE it runs (with its live prefill/gen
    // numbers inline), instead of only appearing once it has finished and
    // written its note. Not part of the pane buffer -- purely a render-time
    // overlay, replaced by the real block when the note lands. Sweep pane only.
    if (pane === 'server' && liveSweepBlock) blocks.push(liveSweepBlock);
    // "Running" is now per pane: llama-bench's runner and the client-side sweep are different
    // processes, and the shared check used to mark one interrupted because the other was idle.
    const paneRunning = pane === 'hw' ? benchIsRunning : abRunning;
    const html = blocks.slice().reverse().map((b, ri) => {
        const isNewest = ri === 0;
        // A block with no exit line is only "running" if it's the newest AND this pane's
        // runner is actually in flight -- anything else died mid-run (killed process,
        // dashboard restart) and should say so.
        if (b.status === 'running' && !(isNewest && paneRunning)) b.status = 'interrupted';
        const statusBadge = b.status === 'ok' ? '<span class="text-green-400">done</span>'
            : b.status === 'fail' ? '<span class="text-orange-400">failed</span>'
            : b.status === 'interrupted' ? '<span class="text-gray-500">interrupted</span>'
            : '<span class="text-amber-400">running…</span>';
        let rawTitle = b.title || (b.dev ? `llama-bench — ${b.dev}` : 'llama-bench');
        // historical blocks used older wording -- map at display time
        rawTitle = rawTitle.replace(/^sweep:/, 'llama-server:').replace(/^matrix run /, 'llama-bench ');
        const title = escapeHtml(rawTitle);
        const open = (isNewest && b.status === 'running') || blocks.length === 1 ? ' open' : '';
        const starKey = `${rawTitle}|${b.time}`;
        const starred = !!benchStars[starKey];
        return `<details class="border ${starred ? 'border-yellow-700/60' : 'border-gray-800'} rounded-lg mb-2"${open}>
            <summary class="cursor-pointer select-none px-3 py-1.5 text-[11px] text-gray-300">
                <div class="flex gap-3 items-baseline">
                    <span class="text-indigo-300 font-semibold">${title}</span>
                    <span class="text-gray-600">${escapeHtml(b.time)}</span>${statusBadge}
                    <button type="button" class="bench-star ml-auto ${starred ? 'text-yellow-400' : 'text-gray-600 hover:text-yellow-400'}" data-starkey="${escapeHtml(starKey)}" title="Bookmark this block">${starred ? '★' : '☆'}</button>
                </div>
                ${b.cmd ? `<div class="text-[10px] text-gray-500 font-mono truncate mt-0.5" title="${escapeHtml(b.cmd)}">${escapeHtml(b.cmd)}</div>` : ''}
            </summary>
            <div class="px-3 pb-2">${
                b === liveSweepBlock
                    ? renderBenchChunk(b.lines.slice(0, -1)) +
                      `<div id="live-sweep-line" class="text-amber-300/90 font-mono text-[11px] whitespace-pre-wrap break-all">${escapeHtml(b.liveLine || '')}</div>`
                    : renderBenchChunk(b.lines)
            }${
                benchBlockSamples[starKey]?.length
                    ? `<div class="mt-2"><div class="text-[10px] text-gray-600 mb-1">run telemetry</div>
                       <div class="h-32"><canvas data-pane="${pane}" data-blockchart="${escapeHtml(starKey)}"></canvas></div></div>`
                    : ''
            }</div>
        </details>`;
    }).join('');
    // Destroy THIS pane's previous render's charts BEFORE dropping their canvases.
    // innerHTML replacement discards the canvas elements but Chart.js keeps
    // every instance in its own global registry, so without this each render
    // leaked one live Chart per block -- which, at one render per progress
    // event over a long sweep, is enough to OOM the tab ("Aww, Snap").
    // Keyed by pane so rendering one pane does not destroy the other's charts.
    for (const [k, c] of [...benchBlockCharts.entries()]) {
        if (!k.startsWith(pane + '|')) continue;
        try { c.destroy(); } catch (e) {}
        benchBlockCharts.delete(k);
    }
    el.innerHTML = html || `<div class="text-[11px] text-gray-600 py-4 text-center">No ${escapeHtml(BENCH_PANE_LABEL[pane])} in the transcript yet.</div>`;
    el.scrollTop = prevScroll;
    benchPaneScroll[pane] = prevScroll;
    // Draw only into blocks the user actually has expanded; collapsed ones
    // get their chart on first open (see the toggle handler above). Keeps a
    // long transcript from instantiating dozens of charts at once.
    el.querySelectorAll('details[open] canvas[data-blockchart]').forEach(drawBlockChart);
}
function drawBlockChart(cv) {
    const key = cv.dataset.blockchart;
    const mapKey = `${cv.dataset.pane || benchActivePane}|${key}`;
    const samples = benchBlockSamples[key];
    if (!samples?.length || benchBlockCharts.has(mapKey)) return;
    try {
        benchBlockCharts.set(mapKey, new Chart(cv.getContext('2d'), {
            type: 'line',
            data: { datasets: buildOmniDatasets(samples, 'rgba(74,222,128,1)') },
            options: (() => { const o = buildOmniOptions(); o.scales.x.title.display = false; return o; })(),
            plugins: [omniPointLabelsPlugin, omniGapBandsPlugin]
        }));
    } catch (e) { /* a chart failure must not blank the transcript */ }
}

async function startBenchRun(body) {
    try {
        const resp = await fetch('/api/bench/start', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        const data = await resp.json();
        if (!resp.ok) {
            document.getElementById('bench-status').textContent = data.error || 'failed to start';
            return false;
        }
        setBenchRunningUI(true);
        return true;
    } catch (e) {
        document.getElementById('bench-status').textContent = 'failed to start: ' + e.message;
        return false;
    }
}

// The tab opened (the core has shown #speed-view and set the nav buttons): its controls, its telemetry, its run state
async function benchTabOpened() {
    await initBenchTab();
    startBenchOmniPoll(); // live telemetry while the tab is open (bench runs AND launch sweeps)
    // Restore output/state from the server so a refresh or late tab-open
    // doesn't lose a run that's already in progress or just finished.
    try {
        const status = await (await fetch('/api/bench/status')).json();
        setBenchOutput(status.output || []);
        setBenchRunningUI(!!status.running);
        if (status.samples?.length) renderBenchOmni(status.samples);
        if (status.running) startBenchOmniPoll();
        if (status.queueTotal > 0) {
            document.getElementById('bench-auto-status').textContent =
                `matrix in progress -- ${status.queueRemaining} of ${status.queueTotal} runs still queued (server-side)`;
        }
        // Reconnecting mid-run: restore which row is active so its badge and
        // eventual completed/failed status survive the refresh.
        if (status.running && status.currentLabel) {
            benchCurrentRunLabel = status.currentLabel;
            renderBenchCustomRows();
        }
    } catch (e) { /* leave as-is */ }
}

document.getElementById('bench-run').addEventListener('click', () => {
    benchAutoQueue = []; benchAutoTotal = 0;
    startBenchRun({
        build: document.getElementById('bench-build').value,
        modelPath: document.getElementById('bench-model').value,
        devices: getBenchDevices(),
        splitMode: document.getElementById('bench-sm').value || null,
        tensorSplit: document.getElementById('bench-ts').value.trim() || null,
        fa: document.getElementById('bench-fa').checked,
        cacheK: document.getElementById('bench-kv').value || null,
        cacheV: document.getElementById('bench-kv').value || null,
        nPrompt: document.getElementById('bench-p').value.trim() || null,
        nGen: document.getElementById('bench-n').value.trim() || null,
        depths: document.getElementById('bench-d').value.trim() || null,
        reps: document.getElementById('bench-r').value.trim() || null,
        extraArgs: document.getElementById('bench-extra').value.trim() || null,
    });
});
document.getElementById('bench-stop-btn').addEventListener('click', () => {
    // server cancels its queue too; nothing client-side to clean up anymore
    fetch('/api/bench/stop', { method: 'POST' }).catch(() => {});
});
document.getElementById('bench-clear-btn').addEventListener('click', () => {
    fetch('/api/bench/clear', { method: 'POST' }).catch(() => {});
    // The ACTIVE pane's view only -- clearing llama-bench's transcript must not also wipe the
    // sweep's. The disk log keeps everything either way (Restore undoes this).
    benchPaneLines[benchActivePane] = [];
    renderBenchOutput(benchActivePane);
});
document.getElementById('bench-restore-btn').addEventListener('click', async () => {
    try {
        const data = await (await fetch('/api/bench/restore', { method: 'POST' })).json();
        setBenchOutput(data.output || []);
    } catch (e) {}
});
document.getElementById('bench-auto-resume').addEventListener('click', () => {
    try {
        const saved = JSON.parse(localStorage.getItem('bench_auto_queue') || 'null');
        if (!saved || !saved.queue?.length) return;
        localStorage.removeItem('bench_auto_queue');
        document.getElementById('bench-auto-resume').classList.add('hidden');
        submitMatrixQueue(saved.queue); // hand a pre-server-queue-era leftover to the server runner
    } catch (e) {}
});

// --- Custom matrix rows: snapshots of the manual bench form (Target+Params,
// incl. extra args), run with their OWN settings instead of the recommended
// defaults. Persisted alongside the auto-generated rows.
let benchCustomRows = [];
try { benchCustomRows = JSON.parse(localStorage.getItem('bench_custom_rows') || '[]'); } catch (e) {}
function persistBenchCustomRows() {
    try { localStorage.setItem('bench_custom_rows', JSON.stringify(benchCustomRows)); } catch (e) {}
}
let benchCurrentRunLabel = null;
// label -> 'done' | 'failed', persisted so a refresh mid-matrix keeps history
let benchRowStatus = {};
try { benchRowStatus = JSON.parse(localStorage.getItem('bench_row_status') || '{}'); } catch (e) {}
function setBenchRowStatus(label, status) {
    benchRowStatus[label] = status;
    try { localStorage.setItem('bench_row_status', JSON.stringify(benchRowStatus)); } catch (e) {}
}
function renderBenchCustomRows() {
    const el = document.getElementById('bench-custom-list');
    if (!el) return;
    el.innerHTML = benchCustomRows.map((c, i) => {
        const running = benchCurrentRunLabel && benchCurrentRunLabel === c.label;
        const done = benchRowStatus[c.label];
        const badge = running ? '<span class="text-amber-400 font-semibold">running…</span>'
            : done === 'done' ? '<span class="text-green-400">completed</span>'
            : done === 'failed' ? '<span class="text-orange-400">failed</span>'
            : '<span class="text-gray-600">queued for matrix</span>';
        return `
        <div class="flex items-center gap-2 text-[11px]">
            <span class="text-gray-600">${i + 1}.</span>
            <span class="font-mono ${running ? 'text-amber-300' : 'text-gray-300'} flex-1">${escapeHtml(MN.stripSplitIn(c.label))}</span>
            ${badge}
            <button data-benchdel="${i}" class="text-gray-600 hover:text-red-400 px-1">✕</button>
        </div>`;
    }).join('');
    el.querySelectorAll('[data-benchdel]').forEach(b => b.addEventListener('click', () => {
        const removed = benchCustomRows.splice(parseInt(b.dataset.benchdel), 1)[0];
        persistBenchCustomRows();
        renderBenchCustomRows();
        // if a matrix is mid-flight, also pull it from the server queue so it
        // won't run after the current test completes
        if (removed) fetch('/api/bench/dequeue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: removed.label }) }).catch(() => {});
    }));
    const runQueuedBtn = document.getElementById('bench-run-queued');
    if (runQueuedBtn) {
        runQueuedBtn.classList.toggle('hidden', benchCustomRows.length === 0);
        runQueuedBtn.textContent = `Run queued rows (${benchCustomRows.length})`;
    }
}
document.getElementById('bench-omni-reset').addEventListener('click', () => omniResetLines(benchOmniChartInst));
document.getElementById('session-omni-reset').addEventListener('click', (e) => {
    e.stopPropagation(); // the session card's click opens the expand modal
    omniResetLines(sessionOmniPreviewChart);
});
document.getElementById('bench-run-queued').addEventListener('click', () => {
    if (benchCustomRows.length === 0) return;
    const queue = benchCustomRows.map(c => ({ ...c.body, label: c.label }));
    for (const q of queue) delete benchRowStatus[q.label];
    try { localStorage.setItem('bench_row_status', JSON.stringify(benchRowStatus)); } catch (e) {}
    submitMatrixQueue(queue);
});
document.getElementById('bench-add-row-btn').addEventListener('click', () => {
    const body = {
        build: document.getElementById('bench-build').value,
        modelPath: document.getElementById('bench-model').value,
        devices: getBenchDevices(),
        splitMode: document.getElementById('bench-sm').value || null,
        tensorSplit: document.getElementById('bench-ts').value.trim() || null,
        fa: document.getElementById('bench-fa').checked,
        cacheK: document.getElementById('bench-kv').value || null,
        cacheV: document.getElementById('bench-kv').value || null,
        nPrompt: document.getElementById('bench-p').value.trim() || null,
        nGen: document.getElementById('bench-n').value.trim() || null,
        depths: document.getElementById('bench-d').value.trim() || null,
        reps: document.getElementById('bench-r').value.trim() || null,
        extraArgs: document.getElementById('bench-extra').value.trim() || null,
    };
    const bits = [body.devices || 'all-devices'];
    if (body.tensorSplit) bits.push(`ts=${body.tensorSplit}`);
    if (body.splitMode) bits.push(`sm=${body.splitMode}`);
    if (!body.fa) bits.push('fa=0');
    if (body.cacheK) bits.push(`kv=${body.cacheK}`);
    if (body.extraArgs) bits.push(body.extraArgs);
    bits.push(MN.modelName(body.modelPath || '', { ext: false }));
    benchCustomRows.push({ label: `custom: ${bits.join(' ')}`, body });
    persistBenchCustomRows();
    renderBenchCustomRows();
    document.getElementById('bench-status').textContent = `matrix row added -- open Auto Matrix to run`;
});
renderBenchCustomRows();

// --- Auto Matrix: generated checklist of build+device comparison runs ---
document.getElementById('bench-auto-btn').addEventListener('click', async () => {
    const panel = document.getElementById('bench-auto-panel');
    panel.classList.toggle('hidden');
    if (panel.classList.contains('hidden')) return;
    const list = document.getElementById('bench-auto-list');
    list.innerHTML = '<span class="text-gray-500">detecting devices across builds…</span>';
    // Solo runs: every distinct (device id + physical card) across all builds,
    // so the same GPU shows up once per BACKEND (CUDA0 vs Vulkan1 = the
    // backend comparison). Pairs: within each build, cross-physical-GPU combos.
    const rows = [];
    const soloSeen = new Set();
    for (const b of benchBuildsCache) {
        const devs = await fetchBenchDevices(b.id);
        for (const d of devs) {
            const key = d.id + '|' + d.description;
            if (soloSeen.has(key)) continue;
            soloSeen.add(key);
            rows.push({ build: b.id, devices: d.id, ts: null, igpu: benchIsIgpu(d),
                        label: `${d.id} solo — ${d.description} <span class="text-gray-600">[${b.label}]</span>` });
        }
    }
    const pairSeen = new Set();
    for (const b of benchBuildsCache) {
        const devs = benchDevicesByBuild[b.id] || [];
        for (let i = 0; i < devs.length; i++) {
            for (let j = i + 1; j < devs.length; j++) {
                const a = devs[i], c = devs[j];
                if (benchSamePhysical(a, c) || benchIsIgpu(a) || benchIsIgpu(c)) continue;
                const key = `${a.id},${c.id}|${a.description}|${c.description}`;
                if (pairSeen.has(key)) continue;
                pairSeen.add(key);
                // Default -ts from the pair's actual VRAM ratio (total, not
                // free -- free just reflects whatever happens to be loaded).
                let ts = null;
                if (a.totalMib > 0 && c.totalMib > 0) {
                    const pctA = Math.round(a.totalMib / (a.totalMib + c.totalMib) * 100);
                    ts = `${pctA}/${100 - pctA}`;
                }
                rows.push({ build: b.id, devices: `${a.id}/${c.id}`, ts, igpu: false,
                            label: `${a.id}+${c.id} pair <span class="text-gray-600">[${b.label}]</span>` });
            }
        }
        for (const t of benchDistinctCombos(devs, 3)) {
            const key = `${t.map(d => d.id).join(',')}|${t.map(d => d.description).join('|')}`;
            if (pairSeen.has(key)) continue;
            pairSeen.add(key);
            const tot = t.reduce((sum, d) => sum + (d.totalMib || 0), 0);
            const ts = t.every(d => d.totalMib > 0) ? t.map(d => Math.round(d.totalMib / tot * 100)).join('/') : null;
            rows.push({ build: b.id, devices: t.map(d => d.id).join('/'), ts, igpu: false,
                        label: `${t.map(d => d.id).join('+')} triple <span class="text-gray-600">[${b.label}]</span>` });
        }
    }
    for (const c of benchCustomRows) {
        rows.push({ custom: true, body: c.body, igpu: false, label: `<span class="text-amber-300">${escapeHtml(MN.stripSplitIn(c.label))}</span>` });
    }
    window.__benchAutoRows = rows;
    list.innerHTML = rows.map((r, i) => `
        <label class="flex items-center gap-2">
            <input type="checkbox" class="bench-auto-cb accent-indigo-500 rounded" data-i="${i}" ${r.igpu ? '' : 'checked'}>
            <span class="flex-1">${r.label}</span>
            ${r.ts != null ? `<span class="text-gray-500">-ts</span> <input type="text" value="${r.ts}" data-ts="${i}" class="w-16 bg-gray-950 border border-gray-700 rounded px-1 text-[10px] font-mono">` : ''}
            ${r.custom ? `<button type="button" data-customdel="${i}" class="text-gray-600 hover:text-red-400 px-1">✕</button>` : ''}
        </label>`).join('');
    list.querySelectorAll('[data-customdel]').forEach(b => b.addEventListener('click', (ev) => {
        ev.preventDefault();
        const row = window.__benchAutoRows[parseInt(b.dataset.customdel)];
        benchCustomRows = benchCustomRows.filter(c => c.body !== row.body);
        persistBenchCustomRows();
        renderBenchCustomRows();
        document.getElementById('bench-auto-btn').click(); // re-render (toggles twice)
        document.getElementById('bench-auto-btn').click();
    }));
});

// The matrix queue survives page reloads: persisted to localStorage on every
// change, offered back as a Resume button if the page comes up with runs
// still pending (the in-flight run itself lives server-side and keeps going).

// The matrix queue now lives SERVER-side (survives tab closes/refreshes);
// the client just submits the whole list in one request.
async function submitMatrixQueue(queue) {
    const ok = await startBenchRun({ queue });
    document.getElementById('bench-auto-status').textContent = ok
        ? `matrix submitted -- ${queue.length} runs (server-side; safe to close the tab)`
        : 'failed to submit matrix';
}
document.getElementById('bench-auto-run').addEventListener('click', () => {
    const modelPath = document.getElementById('bench-auto-model').value;
    if (!modelPath) { document.getElementById('bench-auto-status').textContent = 'pick a model'; return; }
    const rows = window.__benchAutoRows || [];
    const checked = [...document.querySelectorAll('.bench-auto-cb:checked')].map(cb => parseInt(cb.dataset.i));
    if (checked.length === 0) { document.getElementById('bench-auto-status').textContent = 'nothing checked'; return; }
    benchAutoQueue = checked.map(i => {
        const r = rows[i];
        if (r.custom) return { ...r.body, label: r.label.replace(/<[^>]*>/g, '') }; // custom rows carry their own full settings
        const tsInput = document.querySelector(`input[data-ts="${i}"]`);
        return {
            build: r.build, modelPath, devices: r.devices,
            label: `${r.devices || 'all'} [${r.build}]`,
            tensorSplit: tsInput ? (tsInput.value.trim() || null) : null,
            splitMode: null, fa: true, cacheK: 'q8_0', cacheV: 'q8_0',
            nPrompt: '8192', nGen: '128', depths: '0,32768,98304', reps: null, extraArgs: null,
        };
    });
    for (const q of benchAutoQueue) { if (q.label) delete benchRowStatus[q.label]; }
    try { localStorage.setItem('bench_row_status', JSON.stringify(benchRowStatus)); } catch (e) {}
    submitMatrixQueue(benchAutoQueue.map(q => ({ ...q })));
    benchAutoQueue = []; benchAutoTotal = 0;
});

// --- Launch A/B harness: snapshot the sidebar launch config into rows, then
// run each row for real (launch llama-server, wait ready, fire the test
// prompt, harvest the COMPLETION stats, stop, next). llama-bench can't
// exercise speculative decoding; this can.
let abCaptureResolve = null;
let abRows = [];
// abRunning is declared up with benchIsRunning (renderBenchOutput reads it to
// decide whether a block is genuinely running vs interrupted, and `let` has no
// hoisting -- keeping it here risked a temporal-dead-zone ReferenceError if a
// render ever fired during module evaluation).

function abPersist() {
    try {
        localStorage.setItem('launch_ab', JSON.stringify({
            rows: abRows,
            prompt: document.getElementById('ab-prompt').value,
            genTokens: document.getElementById('ab-gen-tokens').value,
            reps: document.getElementById('ab-reps').value,
        }));
    } catch (e) {}
}
function abRestore() {
    try {
        const saved = JSON.parse(localStorage.getItem('launch_ab') || 'null');
        if (!saved) return;
        abRows = saved.rows || [];
        if (saved.prompt) {
            document.getElementById('ab-prompt').value = saved.prompt;
            document.getElementById('ab-prompt-token-count').innerText = `~${Math.ceil(saved.prompt.length / 4)} tokens`;
        }
        if (saved.genTokens) document.getElementById('ab-gen-tokens').value = saved.genTokens;
        if (saved.reps) document.getElementById('ab-reps').value = saved.reps;
        abRenderRows();
        abRenderResults();
    } catch (e) {}
}
function abLabelFor(config) {
    const model = MN.modelName(config.modelPath || '', { ext: false });
    const parts = [model];
    parts.push(config.specType ? `spec=${config.specType}` : 'no-spec');
    if (config.specType) parts.push(`nmax=${config.specDraftNMax ?? '?'}`);
    if (config.specNgramSizeM != null) parts.push(`M=${config.specNgramSizeM}`);
    if (config.specNgramSizeN != null) parts.push(`N=${config.specNgramSizeN}`);
    if (config.specNgramMinHits != null) parts.push(`hits=${config.specNgramMinHits}`);
    if (Array.isArray(config.devices) && config.devices.length > 1) {
        parts.push(`dev=${config.devices.map(d => `${d.worker ? `${d.worker}(rpc)` : d.id}${d.share != null ? `:${d.share}` : ''}`).join(',')}`);
    } else if (config.tensorSplit != null) {
        parts.push(`ts=${config.tensorSplit}`);
    }
    if (config.argString) parts.push(config.argString); // extra args are part of the identity
    return parts.join(' ');
}
function abRenderRows() {
    const el = document.getElementById('ab-rows');
    if (abRows.length === 0) { el.innerHTML = '<span class="text-gray-600 text-[11px]">no configs queued -- set up the launch sidebar, then Add</span>'; return; }
    el.innerHTML = abRows.map((r, i) => `
        <div class="flex items-center gap-2 text-[11px] ${r.status === 'running' ? 'text-amber-300' : r.status === 'failed' ? 'text-orange-400' : r.status === 'done' ? 'text-green-400' : 'text-gray-300'}">
            <span class="text-gray-600">${i + 1}.</span>
            <span class="font-mono flex-1">${escapeHtml(MN.stripSplitIn(r.label))}</span>
            <span class="text-gray-600">${r.status || 'queued'}</span>
            <button data-abrun="${i}" title="Run ONLY this row" class="text-gray-600 hover:text-green-400 px-1" ${abRunning ? 'disabled' : ''}>▶</button>
            <button data-abdel="${i}" class="text-gray-600 hover:text-red-400 px-1" ${abRunning ? 'disabled' : ''}>✕</button>
        </div>`).join('');
    el.querySelectorAll('[data-abdel]').forEach(b => b.addEventListener('click', () => {
        abRows.splice(parseInt(b.dataset.abdel), 1); abPersist(); abRenderRows();
    }));
    el.querySelectorAll('[data-abrun]').forEach(b => b.addEventListener('click', () => {
        const row = abRows[parseInt(b.dataset.abrun)];
        if (row) runSweep(row);
    }));
}
function abRenderResults() {
    const tbody = document.getElementById('ab-results-body');
    const results = abRows.flatMap(r => (r.results || []).map(res => ({ label: r.label, $therm: r.thermal, ...res })));
    document.getElementById('ab-results-card').classList.toggle('hidden', results.length === 0);

    // Cache-hit reps (rep 2+ send an identical prompt, so llama-server reuses
    // the KV and reprocesses ~4 tokens) have a meaningless "prompt t/s" -- it
    // is 4 tokens over fixed per-request overhead, not a prefill rate. They
    // must not take part in prefill ranking or they would all colour as worst.
    const isColdPrefill = (r) => (r.promptTokens ?? 0) > 64;

    // Rank a column and tint it -- but scale intensity by SIGNAL-TO-NOISE,
    // not by raw spread. Spread alone is not signal: the gen column in a
    // typical sweep spans ~26% while being entirely run-to-run noise (an
    // identical control config has measured 24.8-38.7 t/s on this rig), and
    // colouring that at full strength would assert a difference that is not
    // there. So compare the spread of per-config MEANS against the typical
    // spread WITHIN a config; only the excess is treated as real.
    const buildCol = (rows, key, mult = 1) => {
        const groups = new Map();
        for (const r of rows) {
            const v = r[key];
            if (v == null) continue;
            if (!groups.has(r.label)) groups.set(r.label, []);
            groups.get(r.label).push(v * mult);
        }
        const all = [...groups.values()].flat();
        if (all.length < 2) return null;
        const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        const means = [...groups.values()].map(mean);
        const between = Math.max(...means) - Math.min(...means);
        // within-config spread, averaged over configs that have >1 rep
        const withins = [...groups.values()].filter(a => a.length > 1)
            .map(a => Math.max(...a) - Math.min(...a));
        const within = withins.length ? mean(withins) : 0;
        // No replication -> fall back to a mild fixed confidence.
        const snr = within > 0 ? between / within : (between > 0 ? 2 : 0);
        const confidence = Math.max(0, Math.min(1, (snr - 1) / 2));
        return { min: Math.min(...all), max: Math.max(...all), confidence };
    };
    const scale = (colInfo, v, higherIsBetter) => {
        if (!colInfo || v == null) return '';
        const { min, max, confidence } = colInfo;
        if (!(max > min) || confidence <= 0) return '';
        let t = (v - min) / (max - min);            // 0 = lowest, 1 = highest
        if (!higherIsBetter) t = 1 - t;             // 1 = best either way
        const strength = Math.abs(t - 0.5) * 2;     // 0 at median, 1 at extremes
        const alpha = +(strength * confidence * 0.45).toFixed(3);
        if (alpha <= 0.02) return '';
        return t >= 0.5 ? `background-color: rgba(34,197,94,${alpha})`
                        : `background-color: rgba(239,68,68,${alpha})`;
    };

    const statSrc = results; // always judge signal/noise from the RAW reps
    const vPrefill = buildCol(statSrc.filter(isColdPrefill), 'promptTps');
    const vGen = buildCol(statSrc, 'genTps');
    const vDraft = buildCol(statSrc, 'draftAcceptRate', 100);
    const vWall = buildCol(statSrc, 'wallTime');

    // Collapse reps into one row per config. Averaging is what the sweep is
    // FOR -- a single rep is inside the noise floor on this rig -- and reading
    // 3-10 raw rows per config makes that impossible to see at a glance.
    // Prefill averages only cold reps: rep 2+ hit the prompt cache and their
    // "prompt t/s" is 4 tokens over fixed overhead, not a rate.
    const collapse = document.getElementById('ab-collapse-reps')?.checked;
    let display = results;
    if (collapse) {
        const order = [], byLabel = new Map();
        for (const r of results) {
            if (!byLabel.has(r.label)) { byLabel.set(r.label, []); order.push(r.label); }
            byLabel.get(r.label).push(r);
        }
        const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
        display = order.map(label => {
            const rs = byLabel.get(label);
            const coldRs = rs.filter(isColdPrefill);
            // Number(): the server sends wallTime as a STRING (wallTimeS is
            // `.toFixed(2)`), so the reduce below concatenated instead of
            // adding -- 0 + "12.34" + "11.20" = "012.3411.20", / 2 = NaN.
            // That put NaN in the Wall (s) column of every collapsed row while
            // the parseFloat'd t/s columns looked fine. Number.isFinite also
            // drops any NaN that gets this far, rather than poisoning the mean.
            // Drop null/'' FIRST, then coerce: Number(null) and Number('')
            // are both 0, so numifying up front would average a missing
            // draftAcceptRate in as a real 0% on every nospec row. The
            // coercion is needed because the server sends wallTime as a
            // STRING (wallTimeS is `.toFixed(2)`), which made the reduce below
            // concatenate instead of add -- 0 + "12.34" + "11.20" =
            // "012.3411.20", / 2 = NaN, hence the NaN Wall (s) column while
            // the parseFloat'd t/s columns looked fine.
            const pick = (rows, key) => rows
                .map(x => x[key])
                .filter(v => v != null && v !== '')
                .map(Number)
                .filter(Number.isFinite);
            const gen = pick(rs, 'genTps');
            return {
                label, $therm: rs[0].$therm, $n: rs.length,
                $genSpread: gen.length > 1 ? Math.max(...gen) - Math.min(...gen) : null,
                promptTokens: coldRs.length ? coldRs[0].promptTokens : rs[0].promptTokens,
                promptTps: avg(pick(coldRs, 'promptTps')),
                genTokens: rs[0].genTokens,
                genTps: avg(gen),
                draftAcceptRate: avg(pick(rs, 'draftAcceptRate')),
                wallTime: avg(pick(rs, 'wallTime')),
            };
        });
    }

    tbody.innerHTML = display.map(r => {
        const draftPct = r.draftAcceptRate != null ? r.draftAcceptRate * 100 : null;
        const isCold = isColdPrefill(r);
        const prefStyle = isCold ? scale(vPrefill, r.promptTps, true) : '';
        const prefTitle = isCold ? '' : ' title="cache hit -- not a prefill measurement"';
        return `
        <tr class="border-b border-gray-800/50">
            <td class="px-2 py-1 font-mono text-[10px]">${escapeHtml(MN.stripSplitIn(r.label))}${r.$n ? `<span class="text-gray-600"> x${r.$n}${r.$genSpread != null ? ` &plusmn;${(r.$genSpread / 2).toFixed(1)}` : ''}</span>` : ''}</td>
            <td class="px-2 py-1 text-right font-mono">${r.promptTokens ?? '--'}</td>
            <td class="px-2 py-1 text-right font-mono text-blue-400" style="${prefStyle}"${prefTitle}>${r.promptTps != null ? Number(r.promptTps).toFixed(1) : '--'}</td>
            <td class="px-2 py-1 text-right font-mono">${r.genTokens ?? '--'}</td>
            <td class="px-2 py-1 text-right font-mono text-green-400" style="${scale(vGen, r.genTps, true)}">${r.genTps != null ? Number(r.genTps).toFixed(1) : '--'}</td>
            <td class="px-2 py-1 text-right font-mono text-purple-400" style="${scale(vDraft, draftPct, true)}" title="acceptance is a diagnostic, not a target -- high acceptance with no gen gain is common">${draftPct != null ? draftPct.toFixed(0) + '%' : '--'}</td>
            <td class="px-2 py-1 text-right font-mono" style="${scale(vWall, r.wallTime, false)}">${fmtDuration(r.wallTime)}</td>
            <td class="px-2 py-1 text-right font-mono">${thermalCell(r.$therm)}</td>
        </tr>`;
    }).join('');
}
// Runs that were heat-limited are NOT comparable to cool ones -- mark them so
// a hot outlier is never silently averaged in with clean measurements.
function thermalCell(t) {
    if (!t) return '<span class="text-gray-600">--</span>';
    const parts = [];
    if (t.startGpu != null) parts.push(`start GPU ${t.startGpu}C / CPU ${t.startCpu ?? '?'}C`);
    if (t.maxGpu != null) parts.push(`peak GPU ${t.maxGpu}C / CPU ${t.maxCpu ?? '?'}C`);
    // CPU here is chassis-shared cooling, not a GPU reading -- label it so a
    // high number isn't misread as the GPU being hot.
    parts.push('(CPU shares cooling with the dGPU)');
    const title = parts.join(' \u00b7 ');
    if (t.throttled) {
        const why = t.reasons ? [...t.reasons].join(', ') : 'thermal';
        return `<span class="text-orange-400" title="${why} -- ${title}">THROTTLED (${why.replace(/_slowdown/g,'').replace(/_/g,' ')})</span>`;
    }
    if (t.reachedTarget === false) return `<span class="text-yellow-500" title="${title}">hot start</span>`;
    return `<span class="text-gray-500" title="${title}">GPU ${t.maxGpu ?? '?'}C</span>`;
}
function abStatus(msg) { document.getElementById('ab-status').textContent = msg; }

// --- Thermal handling for sweeps ---------------------------------------
// This rig's CPU shares a heatpipe/fin stack with the 4090, so the CPU sensor
// reads total chassis heat, not CPU load (measured: 85% idle at 800-2800MHz
// while the package sat at 89C). Either sensor being hot means the next row
// starts on a heat-soaked machine, which showed up as a monotonic slowdown
// across a sweep -- an identical control config spanned 24.8-38.7 gen t/s in
// one night, far wider than any knob effect we were trying to measure.
async function readTemps() {
    try {
        const d = await (await fetch('/api/telemetry/latest')).json();
        const stats = d?.stats || {};
        const m = stats.master || {};
        // A sweep row can run on any mix of cards: gate on the hottest GPU and
        // collect every card's throttle reasons (and the hottest CPU).
        const gpus = Array.isArray(stats.gpus) && stats.gpus.length ? stats.gpus.filter(g => !g.error) : [m];
        const temps = gpus.map(g => Number(g.gpu_temp)).filter(t => Number.isFinite(t) && t > 0);
        const cpus = Object.values(stats.hosts || {}).map(h => Number(h.cpu_temp)).filter(t => Number.isFinite(t) && t > 0);
        return { gpu: temps.length ? Math.max(...temps) : null,
                 cpu: cpus.length ? Math.max(...cpus) : (Number(m.cpu_temp) || null),
                 reasons: gpus.flatMap(g => g.throttle_reasons || []) };
    } catch (e) { return { gpu: null, cpu: null, reasons: [] }; }
}
// sw_power_cap is ALWAYS on here (the 80W firmware cap) -- only thermal
// reasons indicate the run was actually heat-limited.
function isThermalReason(reasons) {
    return (reasons || []).some(r => /thermal/i.test(String(r)));
}
async function coolDownBeforeRow(label) {
    const target = parseFloat(document.getElementById('ab-cool-temp').value) || 0;
    // Always record the starting temperature, even with the gate disabled --
    // "what temperature did this row start at" is useful on every run, and
    // returning null here made every uncooled row report 'start ?C'.
    if (target <= 0) {
        const t = await readTemps();
        return { waited: 0, gpu: t.gpu, cpu: t.cpu, reachedTarget: null };
    }
    const maxSec = Math.max(0, parseFloat(document.getElementById('ab-cool-max').value) || 0);
    const t0 = Date.now();
    let last = await readTemps();
    // Gate on GPU temp ONLY. The CPU shares cooling with the dGPU here, so its
    // sensor lags and reads chassis heat -- gating on it would stall every row
    // for minutes on a reading that isn't what limits the GPU's clocks. CPU
    // temp is still recorded and shown, just not a gate.
    while ((Date.now() - t0) / 1000 < maxSec) {
        if (!(last.gpu != null && last.gpu > target)) break;
        const waited = Math.round((Date.now() - t0) / 1000);
        abStatus(`${label}: cooling GPU ${last.gpu}C -> ${target}C (${fmtDuration(waited)}, CPU ${last.cpu ?? '?'}C)`);
        await new Promise(r => setTimeout(r, 5000));
        last = await readTemps();
    }
    const waited = Math.round((Date.now() - t0) / 1000);
    return { waited, gpu: last.gpu, cpu: last.cpu,
             reachedTarget: !(last.gpu != null && last.gpu > target) };
}


// --- Manual run lines: 'label :: -m <model-substring> <args...>' ---
// Resolves the -m token against the model list; label optional (defaults to
// the args). Returns {label, modelPath, rest, error}.

document.getElementById('bench-queue-lines').addEventListener('click', () => {
    const lines = document.getElementById('bench-manual-lines').value.split('\n').map(l => l.trim()).filter(Boolean);
    const errs = [];
    for (const line of lines) {
        const p = parseManualLine(line, benchModelsCache);
        if (p.error) { errs.push(`${p.error}: ${line.slice(0, 40)}`); continue; }
        if (/--port|--spec-type|(^|\s)-c\s+\d{4,}/.test(p.rest)) {
            errs.push(`looks like a llama-server line (has --port/--spec-type/-c) -- paste it in the llama-server tab: ${line.slice(0, 50)}`);
            continue;
        }
        benchCustomRows.push({ label: p.label, body: { build: document.getElementById('bench-build').value, modelPath: p.modelPath, rawArgs: p.rest, label: p.label } });
    }
    persistBenchCustomRows();
    renderBenchCustomRows();
    document.getElementById('bench-status').textContent = errs.length ? errs.join(' | ') : `${lines.length - errs.length} line(s) queued`;
    if (!errs.length) document.getElementById('bench-manual-lines').value = '';
});

document.getElementById('ab-queue-lines').addEventListener('click', () => {
    const lines = document.getElementById('ab-manual-lines').value.split('\n').map(l => l.trim()).filter(Boolean);
    const models = benchModelsCache.length ? benchModelsCache : [];
    const errs = [];
    const binary = (benchBuildsCache.find(b => /cuda/i.test(b.id) || /cuda/i.test(b.label)) || benchBuildsCache[0])?.path;
    if (!binary) { abStatus('open the llama-bench tab once so builds/models load, then retry'); return; }
    for (const line of lines) {
        const p = parseManualLine(line, models);
        if (p.error) { errs.push(`${p.error}: ${line.slice(0, 40)}`); continue; }
        // llama-bench lines pasted here launch a broken llama-server -- catch
        // the telltale flags and redirect.
        if (/(^|\s)-p\s+\d|(^|\s)-d\s+\d|(^|\s)-r\s+\d/.test(p.rest) && !/--port/.test(p.rest)) {
            errs.push(`looks like a llama-bench line (has -p/-d/-r, no --port) -- paste it in the llama-bench tab: ${line.slice(0, 50)}`);
            continue;
        }
        const rawCommand = `${binary} -m ${p.modelPath} ${p.rest}`;
        // No device hint needed for telemetry: the server reads -dev/-ts/--rpc
        // back out of rawCommand, and every local GPU is always reported.
        abRows.push({ label: p.label, config: { rawCommand, modelPath: p.modelPath, model: p.modelPath.split('/').pop() }, status: 'queued', results: [] });
    }
    abPersist();
    abRenderRows();
    abStatus(errs.length ? errs.join(' | ') : `${lines.length - errs.length} line(s) queued`);
    if (!errs.length) document.getElementById('ab-manual-lines').value = '';
});

document.getElementById('ab-add-btn').addEventListener('click', () => {
    const config = buildConfigFromUI();
    config.rawCommand = document.getElementById('raw-launch-command').value.trim();
    abRows.push({ label: abLabelFor(config), config, status: 'queued', results: [] });
    abPersist(); abRenderRows();
});

async function abWaitForState(pred, timeoutMs, failPred) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        if (pred()) return true;
        if (failPred && failPred(Date.now() - t0)) return false;
        await new Promise(r => setTimeout(r, 2000));
    }
    return false;
}

async function runSweep(onlyRow) {
    if (abRunning) return;
    const prompt = document.getElementById('ab-prompt').value.trim();
    if (!prompt) { abStatus('write a test prompt first'); return; }
    if (abRows.length === 0) { abStatus('nothing queued'); return; }
    const targets = onlyRow ? [onlyRow] : abRows;
    const maxTokens = parseInt(document.getElementById('ab-gen-tokens').value) || 512;
    const reps = Math.max(1, parseInt(document.getElementById('ab-reps').value) || 1);
    abRunning = true;
    document.getElementById('ab-run-btn').disabled = true;
    // Only the rows being run get reset; a single-row run leaves the others'
    // statuses and results alone.
    for (const r of targets) { r.status = 'queued'; r.results = []; }
    abRenderRows(); abRenderResults(); abPersist();
    for (const row of targets) {
        row.status = 'running'; abRenderRows();
        // Cool the machine BEFORE the load, so the row starts from a known
        // thermal state rather than inheriting the previous row's heat.
        const cool = await coolDownBeforeRow(row.label);
        abStatus(`launching: ${row.label}`);
        beginLiveSweepBlock(row.label, row.config?.rawCommand);
        row.thermal = { startGpu: cool?.gpu ?? null, startCpu: cool?.cpu ?? null,
                        cooledFor: cool?.waited ?? 0, reachedTarget: cool?.reachedTarget ?? null,
                        maxGpu: null, maxCpu: null, throttled: false };
        const thermWatch = setInterval(async () => {
            const t = await readTemps();
            const th = row.thermal;
            if (t.gpu != null) th.maxGpu = Math.max(th.maxGpu ?? 0, t.gpu);
            if (t.cpu != null) th.maxCpu = Math.max(th.maxCpu ?? 0, t.cpu);
            // Record WHICH reasons fired, not just a boolean -- 'THROTTLED'
            // with no reason is unactionable, and a mislabelled flag is worse
            // than none (sw_power_cap is permanently active here and must not
            // count).
            // Same correction as server4.js's isRealThermal: sw_thermal_slowdown
            // asserts at idle/low clocks on this card (it fires all through
            // model load at 40-52C and goes quiet under load at 60-63C), so it
            // needs temperature corroboration. hw_thermal is authoritative.
            for (const r of (t.reasons || [])) {
                const rs = String(r);
                const real = /hw_thermal/i.test(rs) ||
                    (/thermal/i.test(rs) && t.gpu != null && t.gpu >= 75);
                if (real) { th.throttled = true; (th.reasons ||= new Set()).add(rs); }
            }
        }, 5000);
        try {
            await fetch('/api/stop', { method: 'POST' }).catch(() => {});
            await new Promise(r => setTimeout(r, 3000));
            lastKnownServerError = '';
            const startRes = await fetch('/api/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row.config) });
            if (!startRes.ok) throw new Error('start refused');
            const ready = await abWaitForState(
                () => lastKnownServerState === 'ready',
                15 * 60 * 1000,
                // Fail fast on a REAL reported failure (the close handler
                // broadcasts 'Launch failed: ...' the moment a process exits
                // before reaching ready -- see server4.js's proc.on('close')),
                // not on lastKnownServerState still reading 'stopped'. That
                // state check was a proxy for "never started", but it's also
                // just the default/pre-launch value, and a slow-but-healthy
                // load (this rig runs close to its VRAM ceiling and can take
                // a while past the fit-params warning before the first state
                // broadcast lands) was tripping it before the real allocator
                // ever got a chance to finish.
                (elapsed) => elapsed > 5000 && !!lastKnownServerError);
            if (!ready) {
                // pull the real reason: the broadcast error if one arrived, else
                // the last error-level lines from the server's log buffer
                let detail = lastKnownServerError;
                if (!detail) {
                    try {
                        const ml = await (await fetch('/api/master/logs')).json();
                        const errLines = (ml.logs || '').split('\n').filter(l => /\sE\s|error|failed/i.test(l)).slice(-2);
                        detail = errLines.join(' | ').slice(0, 300);
                    } catch (e) {}
                }
                throw new Error(`model never became ready${detail ? ' — ' + detail : ' (no error captured; see Master Logs)'}`);
            }
            for (let rep = 0; rep < reps; rep++) {
                abStatus(`${row.label} -- request ${rep + 1}/${reps}`);
                const completionArrived = new Promise(res => { abCaptureResolve = res; });
                console.log(`[ab-sweep] ${row.label} rep ${rep + 1}: sending request, abCaptureResolve armed = ${!!abCaptureResolve}`);
                const reqSentAt = Date.now();
                const resp = await fetch('/api/chat', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    // cache_prompt:false: every rep is a cold prefill (see lib/sweep.js repChatBody)
                    body: JSON.stringify({ model: 'ab-test', messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, stream: false, cache_prompt: false })
                });
                if (!resp.ok) throw new Error(`request failed (${resp.status})`);
                await resp.json();
                console.log(`[ab-sweep] ${row.label} rep ${rep + 1}: HTTP response done at +${Date.now() - reqSentAt}ms, waiting on COMPLETION broadcast`);
                // stats arrive via the COMPLETION broadcast shortly after --
                // but logCompletedRequest() awaits fetchCurrentTelemetry()
                // first, which shells out to nvidia-smi/amdgpu_top and is
                // documented (see server4.js) to take up to 10s under load --
                // worst load right when a request just finished. 15s was
                // routinely losing that race on real, successful completions
                // and reporting them as "no results captured".
                const payload = await Promise.race([completionArrived, new Promise(r => setTimeout(() => r(null), 30000))]);
                console.log(`[ab-sweep] ${row.label} rep ${rep + 1}: race settled at +${Date.now() - reqSentAt}ms, payload = ${payload ? 'RECEIVED' : 'NULL (timed out)'}`);
                abCaptureResolve = null;
                if (payload) { row.results.push(payload); addLiveSweepRep(payload, rep + 1); abRenderResults(); abPersist(); }
            }
            row.status = 'done';
        } catch (e) {
            row.status = 'failed';
            row.error = e.message;
            abStatus(`${row.label}: ${e.message}`);
        }
        clearInterval(thermWatch);
        abRenderRows(); abPersist();
        // Preserve this config's results in the shared bench transcript
        // (accordion + logs/bench-history.log) so sweeps survive like runs do.
        try {
            const noteLines = [
                `===== llama-server: ${row.label} =====`,
                `--- ${new Date().toLocaleString()} ---`,
            ];
            if (row.config && row.config.rawCommand) noteLines.push(`$ ${row.config.rawCommand}`);
            if (row.status === 'done' && (row.results || []).length > 0) {
                noteLines.push('| rep | prompt tok | prompt t/s | gen tok | gen t/s | draft acc | wall (s) |');
                noteLines.push('| --- | --- | --- | --- | --- | --- | --- |');
                row.results.forEach((r, ri) => noteLines.push(
                    `| ${ri + 1} | ${r.promptTokens ?? ''} | ${r.promptTps != null ? Number(r.promptTps).toFixed(1) : ''} | ${r.genTokens ?? ''} | ${r.genTps != null ? Number(r.genTps).toFixed(1) : ''} | ${r.draftAcceptRate != null ? (r.draftAcceptRate * 100).toFixed(0) + '%' : ''} | ${r.wallTime != null ? Number(r.wallTime).toFixed(1) : ''} |`));
                const th = row.thermal;
                if (th) {
                    noteLines.push(`[thermal] start GPU ${th.startGpu ?? '?'}C (CPU ${th.startCpu ?? '?'}C)` +
                        (th.cooledFor ? ` after ${th.cooledFor}s cooldown` : '') +
                        ` | peak GPU ${th.maxGpu ?? '?'}C (CPU ${th.maxCpu ?? '?'}C)` +
                        (th.throttled ? ' | THERMALLY THROTTLED -- not comparable to cool runs' : '') +
                        (th.reachedTarget === false ? ' | HOT START (cooldown timed out)' : ''));
                }
                // Mean row so the persisted/accordion table carries the average
                // too -- the per-rep rows alone make the reps hard to read, and
                // averaging is the point of running them. Prefill averages only
                // cold reps (rep 2+ are prompt-cache hits, ~4 tokens).
                const rs = row.results || [];
                const num = (a) => a.filter(v => v != null && !isNaN(v));
                const mean = (a) => num(a).length ? num(a).reduce((x, y) => x + y, 0) / num(a).length : null;
                const coldRs = rs.filter(x => (x.promptTokens ?? 0) > 64);
                const fmt = (v, d = 1) => v == null ? '' : Number(v).toFixed(d);
                const mGen = mean(rs.map(x => x.genTps));
                const gens = num(rs.map(x => x.genTps));
                noteLines.push(`| **mean x${rs.length}** | ${coldRs.length ? coldRs[0].promptTokens : ''} | ${fmt(mean(coldRs.map(x => x.promptTps)))} | ${rs[0]?.genTokens ?? ''} | ${fmt(mGen)}${gens.length > 1 ? ` (±${((Math.max(...gens) - Math.min(...gens)) / 2).toFixed(1)})` : ''} | ${fmt(mean(rs.map(x => x.draftAcceptRate)) * 100, 0)}% | ${fmt(mean(rs.map(x => x.wallTime)))} |`);
                noteLines.push('[sweep] done');
                // Capture notable startup lines on SUCCESS too. Previously only
                // failures snapshotted the log, so a run that succeeded but did
                // something significant during load -- e.g. 'retrying without
                // pipeline parallelism', which silently costs ~2x split prefill
                // -- left no record, and the buffer is cleared by the next launch.
                try {
                    const ml = await (await fetch('/api/master/logs')).json();
                    const notable = (ml.logs || '').split('\n').filter(l =>
                        /pipeline parallelism|compute buffer|failed to allocate|out of memory|fit params|model loaded|n_slots|graph_reserve|unused tensor/i.test(l));
                    if (notable.length) noteLines.push('[log] notable startup lines:', ...notable.slice(0, 40));
                } catch (e) { /* best-effort */ }
            } else {
                noteLines.push(`[sweep] failed: ${row.error || 'no results captured'}`);
                // The next row's launch clears masterLogBuffer immediately, so
                // a failure that isn't diagnosed right now is undiagnosable
                // later -- snapshot it into the persisted transcript while
                // it's still this row's log.
                try {
                    const ml = await (await fetch('/api/master/logs')).json();
                    // Push each log line as its OWN note line: /api/bench/note
                    // truncates every line to 2000 chars, so joining 80 lines
                    // into one string got chopped mid-word ~25 lines in, which
                    // read misleadingly like the run had died there.
                    const tail = (ml.logs || '').split('\n').slice(-80);
                    // NOT '--- ...' -- splitBenchBlocks() treats any line
                    // starting with that as a new block boundary (it's how it
                    // detects the '--- <timestamp> ---' separator), which was
                    // splitting this off into its own titleless block.
                    if (tail.some(l => l.trim())) noteLines.push('[log] master log (last 80 lines):', ...tail);
                } catch (e) { /* best-effort */ }
            }
            // Persist this run's telemetry series under the note's own key so
            // the finished block can redraw its graph later (see
            // benchBlockSamples / renderBenchChunk).
            // Only THIS row's samples, not the whole sweep so far. Saving the
            // running accumulator meant every block stored an ever-growing
            // superset -- wrong content (a block's graph showed earlier rows
            // too) and enough bulk that localStorage hit quota partway through
            // a sweep, which is why only the last block kept its graph.
            const rowSamples = benchOmniAccum.filter(s => s.t >= (liveSweepBlock?.startedAt ?? 0));
            if (rowSamples.length) {
                saveBlockSamples(`llama-server: ${row.label}|${noteLines[1].replace(/---/g, '').trim()}`, rowSamples);
            }
            await fetch('/api/bench/note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: noteLines }) });
        } catch (e) { /* transcript note is best-effort */ }
        endLiveSweepBlock();
    }
    await fetch('/api/stop', { method: 'POST' }).catch(() => {});
    abRunning = false;
    document.getElementById('ab-run-btn').disabled = false;
    abStatus(onlyRow ? `done: ${onlyRow.label}` : 'sweep complete -- server stopped');
}
document.getElementById('ab-run-btn').addEventListener('click', () => runSweep(null));
document.getElementById('ab-collapse-reps')?.addEventListener('change', abRenderResults);
document.getElementById('ab-clear-btn').addEventListener('click', () => {
    if (abRunning) return;
    abRows = []; abPersist(); abRenderRows(); abRenderResults();
});
abRestore();
document.querySelectorAll('.omni-smooth-cb').forEach(cb => {
    cb.checked = omniSmoothing;
    cb.addEventListener('change', (e) => { e.stopPropagation(); setOmniSmoothing(cb.checked); });
    cb.parentElement.addEventListener('click', (e) => e.stopPropagation());
});


// --- Bench sub-tabs: each one OWNS the card below it ---
// A sub-tab shows its own runs and nothing else. llama-bench and the launch sweep share the
// Output card's markup but not its content: each has its own pane (see BENCH_PANE_EL). Suites
// and codebench carry their output inside their own cards, so the shared Telemetry and Output
// cards are hidden entirely while either of those is active.
function showBenchPane(pane) {
    for (const [k, id] of Object.entries(BENCH_PANE_EL)) {
        const el = document.getElementById(id);
        if (!el || k === pane) continue;
        // Remember the scroll BEFORE hiding: scrollTop reads 0 on a display:none element.
        if (!el.classList.contains('hidden')) benchPaneScroll[k] = el.scrollTop;
        el.classList.add('hidden');
    }
    benchActivePane = pane;
    const el = document.getElementById(BENCH_PANE_EL[pane]);
    if (el) el.classList.remove('hidden');
    const scope = document.getElementById('bench-output-scope');
    if (scope) scope.textContent = '— ' + BENCH_PANE_LABEL[pane];
    const tscope = document.getElementById('bench-telemetry-scope');
    if (tscope) tscope.textContent = '— ' + BENCH_PANE_LABEL[pane];
    if (benchPaneDirty[pane]) renderBenchOutput(pane);
    else if (el) el.scrollTop = benchPaneScroll[pane];
}
// THE SPEED TAB (2026-11-29, the redesign; the Bench tab's speed sub-tabs until then): #speed/card-test (llama-bench),
// #speed/sweep (the launch sweep) and #speed/measured (both tools' results). Inside, the panes keep their old ids:
// 'hw' is the card test, 'server' the sweep. The public suites' form moved to Lab › New run (its code stays here).
let benchSubtab = null;   // the Speed view on show: 'card-test' | 'sweep' | 'measured'
function setBenchSubtab(which) {
    benchSubtab = which;
    const on = 'seg-btn is-on';   // .seg-btn: tailwind.src.css
    const off = 'seg-btn';
    for (const b of document.querySelectorAll('[data-speed-view]')) b.className = b.dataset.speedView === which ? on : off;
    document.getElementById('bench-card-hw')?.classList.toggle('hidden', which !== 'card-test');
    document.getElementById('bench-card-sweep')?.classList.toggle('hidden', which !== 'sweep');
    // Measured in use: every result of both tools, each its own board (llama-bench's no-spec numbers apart from the real server's)
    document.getElementById('bench-card-inuse')?.classList.toggle('hidden', which !== 'measured');
    document.getElementById('bench-card-hw-board')?.classList.toggle('hidden', which !== 'measured');
    document.getElementById('bench-card-sweep-board')?.classList.toggle('hidden', which !== 'measured');
    const running = which === 'card-test' || which === 'sweep';
    document.getElementById('bench-telemetry-card')?.classList.toggle('hidden', !running);
    document.getElementById('bench-output-card')?.classList.toggle('hidden', !running);
    if (running) showBenchPane(which === 'card-test' ? 'hw' : 'server');
    try { localStorage.setItem('speed_view', which); } catch (e) {}
}
// --- public suites (lib/suites.js): list, start, poll, stop ---
let suitesTimer = null;
async function suitesLoad() {
    try { const list = await (await fetch('/api/suite/list')).json();
        document.getElementById('suite-id').innerHTML = list.map(s => `<option value="${s.id}" ${s.ready ? '' : 'disabled'}>${s.label}${s.ready ? '' : ' (not installed)'}</option>`).join('');
    } catch (e) {}
    suitesPoll();
}
async function suitesPoll() {
    let st; try { st = await (await fetch('/api/suite/status')).json(); } catch (e) { return; }
    const $ = (id) => document.getElementById(id);
    if (st.idle) { $('suite-status').textContent = 'idle'; return; }
    $('suite-status').textContent = (st.running ? 'running ' : 'finished ') + st.suite + ` (${fmtDuration(Math.round(((st.finishedAt || Date.now()) - st.startedAt) / 1000))})` + (st.exitCode != null ? ` exit ${st.exitCode}` : '');
    $('suite-log').textContent = st.log || ''; $('suite-log').scrollTop = $('suite-log').scrollHeight;
    $('suite-result').textContent = st.result && Object.keys(st.result).length ? JSON.stringify(st.result) : '';
    // lib/suites.js keeps no history of its own (in-memory, one run at a time), so a finished
    // run is handed to ui/leaderboards, which records it in this browser for the suites board.
    // Said plainly on the board itself -- this is not a server-side store.
    if (!st.running && st.finishedAt) {
        const o = st.opts || {};
        window.dispatchEvent(new CustomEvent('suite:finished', { detail: {
            suite: st.suite, dataset: o.dataset || null, model: o.model || null,
            numTests: o.numTests || null, startedAt: st.startedAt, finishedAt: st.finishedAt,
            wall_s: st.startedAt && st.finishedAt ? (st.finishedAt - st.startedAt) / 1000 : null,
            result: st.result || null, exitCode: st.exitCode,
        } }));
    }
    clearTimeout(suitesTimer); if (st.running) suitesTimer = setTimeout(suitesPoll, 3000);
}
document.getElementById('suite-start').addEventListener('click', async () => {
    const $ = (id) => document.getElementById(id);
    const body = { suite: $('suite-id').value, dataset: $('suite-dataset').value, model: $('suite-model').value, numTests: $('suite-numtests').value || undefined };
    const j = await (await fetch('/api/suite/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    $('suite-status').textContent = j.error ? 'error: ' + j.error : 'started'; suitesPoll();
});
document.getElementById('suite-stop').addEventListener('click', async () => { await fetch('/api/suite/stop', { method: 'POST' }); suitesPoll(); });
try { const v = localStorage.getItem('speed_view'); setBenchSubtab(['card-test', 'sweep', 'measured'].includes(v) ? v : 'card-test'); } catch (e) {}
// the public suites' form (Lab › New run, ui/lab/view.html): its list and state when that view opens
window.Nav?.on((r) => { if (r.tab === 'lab' && r.view === 'new') suitesLoad(); });

// llama-bench's transcript (the bench plugin's `bench` event, plugins/bench/lib/llamabench.js): {line} per output line,
// {done: <exit code> | 'signal' | 'error'} when a run ends.
function onBenchEvent(ev) {
    if (!ev) return;
    if (ev.done != null) {
        stopBenchProgress();
        setBenchRunningUI(false);
        if (benchCurrentRunLabel) setBenchRowStatus(benchCurrentRunLabel, String(ev.done) === '0' ? 'done' : 'failed');
        benchCurrentRunLabel = null;
        renderBenchCustomRows();
    } else if (typeof ev.line === 'string') {
        appendBenchLine(ev.line);
    }
}

// ------------------------------------------------------------------------------------------------ wiring
// The tab (LMDash.onTab): opened -> its controls and run state, and the sub-tab its route names; another tab opened ->
// its telemetry poll stops.
LMDash.onTab('speed', {
    show(r, info) {
        const was = info.prev ? info.prev.tab : 'interactive';
        if (was !== 'speed' || info.again === 'tab') benchTabOpened();
        if (r.view !== benchSubtab || info.again === 'sub') setBenchSubtab(r.view);
    },
    hide() { if (benchOmniPollTimer) { benchOmniPollTimer.stop(); benchOmniPollTimer = null; } },
});
// The Speed tab's nav goes through the router (a click, Back / Forward and a pasted link draw the same way)
for (const b of document.querySelectorAll('[data-speed-view]')) {
    const hash = Route.format({ tab: 'speed', view: b.dataset.speedView });
    b.addEventListener('click', () => Nav.go(hash, { again: 'sub' }));
}
// The page's events: a request's progress and its end (the launch sweep's live block and its capture), the recording
// rate (this tab's telemetry poll follows it), the charts' smoothing switch
LMDash.on('progress', (p) => {
    const el = document.getElementById('ab-live');
    if (el) el.textContent = p.text;
    updateLiveSweepBlock(p.text);
});
LMDash.on('completion', (payload) => {
    if (abCaptureResolve) { const r = abCaptureResolve; abCaptureResolve = null; r(payload); }
    const abLiveC = document.getElementById('ab-live');
    if (abLiveC && abLiveC.textContent) abLiveC.textContent = `last: ${payload.genTokens ?? '?'} tok gen @ ${payload.genTps != null ? Number(payload.genTps).toFixed(1) : '?'} t/s${payload.draftAcceptRate != null ? `, draft acc ${(payload.draftAcceptRate * 100).toFixed(0)}%` : ''}`;
});
// The sweep's test prompt: the chat box's token estimate, mirrored (moved from script.js)
document.getElementById('ab-prompt').addEventListener('input', (e) => {
    const est = Math.ceil(e.target.value.length / 4);
    document.getElementById('ab-prompt-token-count').innerText = `~${est} tokens`;
});
LMDash.on('telemetry-rate', () => { if (benchOmniPollTimer) { benchOmniPollTimer.stop(); benchOmniPollTimer = null; startBenchOmniPoll(); } });
LMDash.on('omni-smoothing', () => { try { if (benchOmniChartInst?.$lastSamples) renderBenchOmni(benchOmniChartInst.$lastSamples); } catch (e) {} });
// llama-bench's transcript, from the server (lib/llamabench.js)
LMDash.onStream('bench', (ev) => onBenchEvent(ev));
