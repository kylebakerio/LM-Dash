'use strict';
// THE LIVE VIEW'S LANE QUEUE (2026-12-04). Kyle via the ai-5b handover: the LIVE screen (the running battery's view) "should
// list the lane's upcoming queue with each item's config/row". GET /api/codebench/lane-queue (routes/codebench.js): one
// lane's queue in the Experiments page's laneQueue shape (lib/experiments.js laneQueue over queueEtaRows) -- what runs now,
// the next pending in lane order with the queue's own estimate and start, held apart -- by ?lane= or ?battery= (the lane of
// the queue item that launched it, as the odds route looks it up); 400 without either. Synthetic names only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lqroute-'));
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
process.env.OFFICIAL_ORDER_FILE = path.join(TMP, 'no-order.json');
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const Database = require('better-sqlite3');
const db = new Database(process.env.BENCH_DB);
db.exec(`CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT,
    tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, finished_at TEXT, created_at TEXT, updated_at TEXT, result_dir TEXT, notes TEXT, harness_pid INTEGER, timeout_s REAL, shell_cmd TEXT);
    CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0, config_json TEXT, held_devices TEXT, handover_json TEXT, runner_state TEXT, runner_pid INTEGER, heartbeat_at TEXT);
    CREATE TABLE queue_meta (item_id INTEGER PRIMARY KEY, question TEXT, user_note TEXT, est_hours REAL);
    CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT, launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
    tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT, provider TEXT, effort TEXT);`);
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const CMD = '/opt/eng-1.0/build/bin/llama-server -m /m/Alpha-Q4_K_M.gguf -c 131072';
const item = db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, started_at, updated_at, result_dir) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
item.run(7400, 'local-gpu', 1, 'running', 'run', 'b-gpu-run', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L3"}', '["alpha-task","beta-task"]', iso(NOW - 600000), iso(NOW - 600000), '/data/results/b-gpu-run');
item.run(7401, 'local-gpu', 2, 'pending', 'run', 'b-gpu-2', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L3"}', '["gamma-task"]', null, iso(NOW), null);
item.run(7402, 'local-gpu', 3, 'pending', 'run', 'b-gpu-3', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L2"}', '["delta-task"]', null, iso(NOW), null);
item.run(7403, 'local-gpu', 4, 'paused', 'run', 'b-gpu-held', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L2"}', '["eps-task"]', null, iso(NOW), null);
item.run(7500, 'laptop-4090', 1, 'pending', 'run', 'b-4090-run', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L2"}', '["zeta-task"]', null, iso(NOW), null);
item.run(7501, 'laptop-4090', 2, 'running', 'run', 'b-4090-live', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L2"}', '["eta-task"]', iso(NOW - 60000), iso(NOW - 60000), '/data/results/2026-12-04-b-4090-live');
item.run(7600, 'local-rocm1', 1, 'pending', 'run', 'b-rocm-1', 'opencode', 'llama-local/local-128k', CMD, '{"CODEBENCH_PROMPT_LEVEL":"L2"}', '["theta-task"]', null, iso(NOW), null);
const lane = db.prepare('INSERT INTO queue_lanes (lane, paused) VALUES (?,?)');
lane.run('local-gpu', 0); lane.run('laptop-4090', 0); lane.run('local-rocm1', 1);
const meta = db.prepare('INSERT INTO queue_meta (item_id, question, est_hours) VALUES (?,?,?)');
meta.run(7400, 'the running question', 2); meta.run(7401, null, 1.5); meta.run(7402, null, 1);
db.close();

const { createQueue } = require('../lib/queue.js');
const { problemId } = require('../lib/models.js');
const q = createQueue({ readonly: true });
const handlers = {};
const ctx = { route: ({ prefix, handle }) => { handlers[prefix] = handle; } };
require('../routes/codebench')(ctx, { queue: () => q }, {});
const call = (url) => new Promise((resolve) => {
    const res = { writeHead(code) { this.code = code; }, end(body) { resolve({ code: this.code, body: JSON.parse(String(body)) }); } };
    handlers['/api/codebench/']({ url, method: 'GET' }, res);
});

test('GET /api/codebench/lane-queue?lane=: the lane\'s queue in the experiments page\'s shape -- the running item, the next pending in lane order with their estimates and starts, held apart, no experiment marks', async () => {
    const { code, body } = await call('/api/codebench/lane-queue?lane=local-gpu');
    assert.equal(code, 200);
    assert.equal(body.lanes.length, 1, 'only the asked lane');
    const l = body.lanes[0];
    assert.equal(l.lane, 'local-gpu'); assert.equal(l.paused, false);
    assert.equal(l.running.length, 1);
    assert.equal(l.running[0].id, 7400); assert.equal(l.running[0].n, 0); assert.equal(l.running[0].status, 'running');
    assert.deepEqual(l.running[0].problems, ['alpha-task', 'beta-task'].map((t) => problemId(t, 'L3')), 'the running item\'s problems, named as the leaderboard names them');
    assert.equal(l.running[0].nProblems, 2);
    assert.deepEqual(l.next.map((x) => [x.id, x.n]), [[7401, 1], [7402, 2]], 'the pending in lane order, numbered from 1');
    assert.ok(l.next.every((x) => x.mine == null), 'no experiment\'s marks on the Live view\'s lane queue');
    assert.equal(l.pending, 2); assert.equal(l.held, 1); assert.deepEqual(l.heldMine, []);
    assert.equal(l.next[0].est_min, 90, 'the hand estimate (1.5 h) becomes minutes');
    assert.ok(l.next[0].starts_at && l.next[1].starts_at, 'the lane\'s clock says when each starts');
    assert.ok(Date.parse(l.next[1].starts_at) > Date.parse(l.next[0].starts_at), 'in lane order');
});

test('?battery= names the lane of the queue item that launched it: its label, or its result dir\'s name', async () => {
    const byLabel = await call('/api/codebench/lane-queue?battery=b-4090-live');
    assert.equal(byLabel.code, 200);
    assert.equal(byLabel.body.lanes[0].lane, 'laptop-4090');
    const byDir = await call(`/api/codebench/lane-queue?battery=${encodeURIComponent('2026-12-04-b-4090-live')}`);
    assert.equal(byDir.body.lanes[0].lane, 'laptop-4090');
});

test('a paused lane: flagged as paused, and its pending items get no start', async () => {
    const { code, body } = await call('/api/codebench/lane-queue?lane=local-rocm1');
    assert.equal(code, 200);
    const l = body.lanes[0];
    assert.equal(l.lane, 'local-rocm1'); assert.equal(l.paused, true);
    assert.equal(l.running.length, 0);
    assert.deepEqual(l.next.map((x) => x.id), [7600]);
    assert.equal(l.next[0].starts_at, null);
});

test('no lane and no battery: 400', async () => {
    const { code, body } = await call('/api/codebench/lane-queue');
    assert.equal(code, 400);
    assert.match(body.error, /lane/);
});