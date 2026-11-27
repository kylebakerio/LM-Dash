const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const cs = require('../lib/codestamp');

test('codestamp: the stamp follows the bytes of lib/*.js and ignores backups', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-'));
    fs.writeFileSync(path.join(d, 'a.js'), 'x'); fs.writeFileSync(path.join(d, 'a.js.bak-1'), 'y');
    const s1 = cs.diskStamp(d);
    fs.writeFileSync(path.join(d, 'a.js.bak-2'), 'z'); assert.strictEqual(cs.diskStamp(d), s1);
    fs.writeFileSync(path.join(d, 'a.js'), 'x2'); assert.notStrictEqual(cs.diskStamp(d), s1);
    fs.rmSync(d, { recursive: true });
});

test('codestamp: a follower restarts only onto the code the dashboard is running', () => {
    assert.strictEqual(cs.shouldFollow({ loaded: 'A', source: 'A', disk: 'A' }), false, 'same code: stay up');
    assert.strictEqual(cs.shouldFollow({ loaded: 'A', source: 'B', disk: 'B' }), true, 'dashboard restarted onto new code: follow');
    assert.strictEqual(cs.shouldFollow({ loaded: 'A', source: 'B', disk: 'C' }), false, 'disk moved past the dashboard: wait for the dashboard');
    assert.strictEqual(cs.shouldFollow({ loaded: 'A', source: null, disk: 'B' }), false, 'no dashboard stamp: stay up');
});

// A plugin's lib/ is shared code too (2026-11-26): the bench plugin's models.js (the row rules) left lib/, so a change
// there must reach the public site as a change in lib/ does.
test('codestamp: the dashboard stamps each plugin lib/ folder beside its own; readStamps gives them by folder', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-plugin-'));
    const lib = path.join(d, 'lib'); fs.mkdirSync(lib); fs.writeFileSync(path.join(lib, 'models.js'), 'rules v1');
    const file = path.join(d, 'lib-stamp.json');
    const rec = cs.writeStamp(file, { dirs: [lib] });
    assert.deepStrictEqual(rec.dirs, { [fs.realpathSync(lib)]: cs.diskStamp(lib) });
    assert.deepStrictEqual(cs.readStamps(file), { [fs.realpathSync(cs.LIB)]: cs.LOADED, [fs.realpathSync(lib)]: cs.diskStamp(lib) });
    assert.strictEqual(cs.readStamp(file), cs.LOADED, 'the lib/ stamp reads as before');
    cs.writeStamp(file);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).dirs, undefined, 'no plugin folder: the record as before');
    fs.rmSync(d, { recursive: true });
});

test('codestamp: a follower of several folders reloads when only a plugin\'s lib/ changed, and only onto the dashboard\'s code', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-follow-'));
    const lib = path.join(d, 'lib'); fs.mkdirSync(lib); fs.writeFileSync(path.join(lib, 'models.js'), 'rules v1');
    const file = path.join(d, 'lib-stamp.json');
    const loaded = { [fs.realpathSync(cs.LIB)]: cs.LOADED, ...cs.stampsOf([lib]) };   // what the public site loaded
    cs.writeStamp(file, { dirs: [lib] });
    assert.strictEqual(cs.shouldFollowDirs({ loaded, source: cs.readStamps(file) }), false, 'the same code: stay up');
    fs.writeFileSync(path.join(lib, 'models.js'), 'rules v2');                     // the plugin changes on disk
    assert.strictEqual(cs.shouldFollowDirs({ loaded, source: cs.readStamps(file) }), false, 'the dashboard still runs v1: wait');
    cs.writeStamp(file, { dirs: [lib] });                                           // the dashboard restarts onto v2
    assert.strictEqual(cs.shouldFollowDirs({ loaded, source: cs.readStamps(file) }), true, 'a plugin-only change: follow');
    fs.writeFileSync(path.join(lib, 'models.js'), 'rules v3');                     // and the disk moves past it again
    assert.strictEqual(cs.shouldFollowDirs({ loaded, source: cs.readStamps(file) }), false, 'the disk is not the dashboard\'s code: wait');
    fs.rmSync(d, { recursive: true });
});

test('codestamp: shouldFollowDirs -- a folder the dashboard did not stamp is left out; no record, no follow', () => {
    const disk = (x) => ({ A: 'a2', B: 'b2' })[x];
    assert.strictEqual(cs.shouldFollowDirs({ loaded: { A: 'a1', B: 'b1' }, source: { A: 'a1' }, disk }), false, 'an older dashboard stamps lib/ only: same lib/, stay up');
    assert.strictEqual(cs.shouldFollowDirs({ loaded: { A: 'a1', B: 'b1' }, source: { A: 'a2' }, disk }), true, 'lib/ moved on, as before');
    assert.strictEqual(cs.shouldFollowDirs({ loaded: { A: 'a1', B: 'b1' }, source: { A: 'a2', B: 'b9' }, disk }), false, 'one folder is not on disk yet: wait for all');
    assert.strictEqual(cs.shouldFollowDirs({ loaded: { A: 'a1' }, source: null, disk }), false);
});
