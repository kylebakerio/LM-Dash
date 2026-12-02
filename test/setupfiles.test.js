'use strict';
// The setup wizard's files (lib/setup/files.js): secrets mode 600 in a mode-700 folder; the config merged key by key
// with a backup kept, and never given a secret.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../lib/setup/files.js');

test('a secret file is mode 600 in a mode-700 folder, replaced atomically', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'setupfiles-'));
    const f = F.passwordFile(home);
    F.writeSecret(f, 'first');
    F.writeSecret(f, 'second');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'second');
    assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
});

test('updateConfig merges (remoteAccess / opencode one level down, null removes), keeps a backup, refuses a secret', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setupcfg-'));
    fs.writeFileSync(path.join(dir, 'dashboard.config.json'), JSON.stringify({ llamaServerBuilds: [{ id: 'a', path: '/x' }], remoteAccess: { allowIps: ['1.2.3.4'], autoStart: true } }));
    const next = F.updateConfig(dir, { listenHost: '127.0.0.1', remoteAccess: { passwordFile: '~/.config/ai-dashboard/tunnel-password', autoStart: null }, agentDirs: ['~/code'] });
    assert.deepStrictEqual(next.llamaServerBuilds, [{ id: 'a', path: '/x' }], 'other keys kept');
    assert.deepStrictEqual(next.remoteAccess, { allowIps: ['1.2.3.4'], passwordFile: '~/.config/ai-dashboard/tunnel-password' });
    assert.ok(fs.existsSync(path.join(dir, 'dashboard.config.json.bak-setup')));
    assert.throws(() => F.updateConfig(dir, { remoteAccess: { password: 'x' } }), /never goes into the config/);
    assert.throws(() => F.updateConfig(dir, { cloudflare: { apiToken: 'x' } }), /never goes into the config/);
});

test('generatePassword: 4 groups of 5, unambiguous letters, different each time', () => {
    const a = F.generatePassword(), b = F.generatePassword();
    assert.match(a, /^[a-km-np-z2-9]{5}(-[a-km-np-z2-9]{5}){3}$/);
    assert.notStrictEqual(a, b);
});
