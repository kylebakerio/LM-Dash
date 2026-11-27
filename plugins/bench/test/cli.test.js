'use strict';
// This plugin's dash-cli commands (plugin.json `cli`; docs/plugins.md "dash-cli commands"): each entry passes the core's
// checks, and its module is an ES module exporting run(). dash-cli passes chalk in, so none imports dash-cli's packages.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { need } = require('./dash');   // the LL-Dash checkout under test

const PLUGIN = path.join(__dirname, '..');

test('every command in plugin.json `cli` passes the core\'s checks and exports run()', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8'));
    const cmds = need('lib/plugins.js').cliOf(manifest, PLUGIN);
    assert.deepEqual(cmds.map((c) => c.name), ['watch-run']);
    for (const c of cmds) {
        assert.ok(c.description, `${c.name}: a description for llama-cli help`);
        const m = await import(require('url').pathToFileURL(c.module).href);
        assert.equal(typeof m.run, 'function', `${c.name}: run()`);
        assert.doesNotMatch(fs.readFileSync(c.module, 'utf8'), /from ['"](chalk|ink|react|commander)['"]|dash-cli\//, `${c.name}: imports none of dash-cli's packages or files`);
    }
});

test('watch-run run(): reads /api/livechat on the server it is given, with the token, and prints through the chalk it is given', async () => {
    const { run } = await import('../cli/watch-run.mjs');
    const plain = new Proxy(function (...a) { return a.join(' '); }, { get: (t, k) => (k === 'prototype' ? t.prototype : plain) });
    const asked = [];
    let out = '';
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"tap","up":true,"port":18090}\n\n')); c.close(); } });
    const fetch = async (url, opts) => { asked.push([url, opts.headers.Authorization]); if (asked.length > 1) throw Object.assign(new Error('stop'), { fatal: true }); return { ok: true, status: 200, body }; };
    await assert.rejects(run({ server: 'http://lab.example:3000/', token: 'pw', out: { write: (s) => { out += s; } }, chalk: plain, fetch }), /stop/);
    assert.deepEqual(asked[0], ['http://lab.example:3000/api/livechat', 'Bearer pw']);
    assert.match(out, /\(tap connected on :18090\)/);
    assert.match(out, /\(stream ended, reconnecting\)/);
});
