// `llama-cli start <profile>` and `llama-cli stop` (2026-11-24): launch a saved profile without the TUI -- the same
// /api/start request Launch mode sends (profileLaunchPlan -> startBody: the structured config, never a rawCommand),
// then follow the server's state until the model is ready or the launch fails.
import { listProfileState } from './profiles.js';
import { profileLaunchPlan, startBody, isRunningError, isBuildMismatchError } from './launchplan.js';

// Exact name, then case-insensitive, then a unique case-insensitive prefix.
export function findProfile(entries, name) {
  const want = String(name || '').trim();
  const lower = want.toLowerCase();
  const exact = entries.find((e) => e.name === want) || entries.find((e) => e.name.toLowerCase() === lower);
  if (exact) return exact;
  const pre = entries.filter((e) => e.name.toLowerCase().startsWith(lower));
  if (pre.length === 1) return pre[0];
  if (pre.length > 1) throw new Error(`${pre.length} profiles match "${want}": ${pre.map((e) => e.name).sort().join(', ')}`);
  throw new Error(`no profile "${want}". Saved: ${entries.map((e) => e.name).sort().join(', ') || '(none)'}`);
}

// Resolves with the state that made it ready; rejects when the server stops before that, or at the timeout.
// `subscribe(onEvent)` starts the state stream and returns its closer (McClient's connect / close in the CLI).
export function waitForServer(subscribe, { timeoutMs = 900000 } = {}) {
  return new Promise((resolve, reject) => {
    let seenActive = false, done = false, close = () => {};
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(t); try { close(); } catch {} fn(v); };
    const t = setTimeout(() => finish(reject, new Error(`not ready after ${Math.round(timeoutMs / 1000)} s (it may still be loading: llama-cli to watch)`)), timeoutMs);
    close = subscribe((ev) => {
      const s = ev && ev.state;
      if (!s) return;
      if (s === 'ready') return finish(resolve, ev);
      if (s === 'stopped') {
        if (seenActive) finish(reject, new Error(`the model server stopped before it was ready: ${ev.error || 'see the dashboard log'}`));
        return;
      }
      seenActive = true;
    }) || (() => {});
  });
}

// `overrides` (2026-12-02): the Simple launcher's thinking level for a kit-engine profile (the kit's PolyStrata models take it
// at the start); nothing else of a profile is overridden here.
// 2026-12-07: a build that cannot load the profile's model file is refused by the dashboard in words (409
// MODEL_BUILD_MISMATCH, naming the build and the saved profile that work); `allowBuildMismatch` is the explicit "start
// anyway" (--allow-build-mismatch). Every start answers where it runs (`note`: "runs on RX 7900 XTX #1 (ROCm0)", or the
// idle identical card it moved to): returned, and handed to `onStarted` as soon as the start is accepted.
export async function startProfile(client, name, { force = false, anyway = false, allowBuildMismatch = false, wait = true, subscribe = null, timeoutMs, overrides = null, onStarted = null } = {}) {
  const st = await listProfileState(client);
  const entry = findProfile(st.entries, name);
  const avail = st.availability && st.availability[entry.name];
  if (avail && avail.status === 'unavailable' && !anyway) {
    throw new Error(`"${entry.name}" cannot run on this machine: ${avail.reason || 'unavailable'} (--anyway to try)`);
  }
  const plan = await profileLaunchPlan(client, entry.config);
  if (plan.problem) throw new Error(`"${entry.name}": ${plan.problem}`);
  if (overrides && overrides.thinking && plan.config && plan.config.engine === 'kit') plan.config = { ...plan.config, thinking: String(overrides.thinking) };
  let answer = null;
  try {
    answer = await client.postJson('/api/start', startBody(plan.config, { force, allowUnavailable: anyway, allowBuildMismatch }), { timeoutMs: 120000 });
  } catch (err) {
    if (isRunningError(err)) throw new Error('a model server is already running: llama-cli stop first');
    if (err && err.status === 409 && err.data && err.data.code === 'CARD_BUSY') throw new Error(`${err.message} (--force to start anyway)`);
    if (isBuildMismatchError(err)) {
      throw Object.assign(new Error(`${err.message} (--allow-build-mismatch to start anyway)`), { status: 409, code: 'MODEL_BUILD_MISMATCH', compat: err.data.compat || null });
    }
    throw err;
  }
  const a = answer && typeof answer === 'object' ? answer : {};
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const out = { name: entry.name, config: plan.config, notes: plan.notes, note: str(a.note), cards: str(a.cards), build: str(a.build) };
  if (onStarted) { try { onStarted(out); } catch { /* a printer's problem is not the launch's */ } }
  if (!wait || !subscribe) return out;
  out.ready = await waitForServer(subscribe, { timeoutMs });
  return out;
}

export async function stopServer(client) {
  return client.postJson('/api/stop', {});
}
