'use strict';
// The first-run setup page (ui/setup/index.js) on linkedom with a fake /api/setup: its three steps, secrets in password
// fields, a generated password shown once; and elsewhere than this machine (the API's 403) only the refusal.
const test = require('node:test');
const assert = require('node:assert');
const { parseHTML } = require('linkedom');

const STATE = { passwordSet: false, remote: 'none', agentDirs: [], suggestedAgentDirs: ['~/code'], agentPermissions: 'allow', passphraseSet: false, port: 3000,
    agents: { opencode: true, claude: false, agy: false }, tailscale: { installed: false, install: 'curl -fsSL https://tailscale.com/install.sh | sh' },
    cloudflare: { tokenUrl: 'https://dash.cloudflare.com/profile/api-tokens?x', permissions: ['Zone > DNS: Edit'], recorded: false } };

async function page(fetchImpl) {
    const { window, document } = parseHTML('<!doctype html><html><body><main id="setup"></main></body></html>');
    Object.assign(globalThis, { window, document, fetch: fetchImpl });
    await import(`../ui/setup/index.js?t=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 30));
    return document;
}
const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });

test('the three steps; every secret field is a password field; the token page link and the install command are there', async () => {
    const doc = await page(async () => json(STATE));
    const text = doc.body.textContent;
    for (const t of ['1. Dashboard password', '2. Remote access', '3. Agent chats', 'Tailscale is not installed', 'Make an API token', 'Advanced: your own domain', 'not yet tested against a real Cloudflare account']) assert.ok(text.includes(t), t);
    assert.ok(doc.querySelector('details'), 'the Cloudflare part is folded away');
    assert.ok(text.indexOf('Tailscale') < text.indexOf('Advanced: your own domain'), 'Tailscale first');
    assert.ok(text.includes(STATE.tailscale.install));
    assert.strictEqual(doc.querySelector('a[href^="https://dash.cloudflare.com/profile/api-tokens"]').getAttribute('target'), '_blank');
    const pw = [...doc.querySelectorAll('input')].filter((i) => /password|passphrase|token|again|your own/.test(i.getAttribute('placeholder') || ''));
    assert.strictEqual(pw.length, 5, 'password + again, the token, passphrase + again');
    assert.ok(pw.every((i) => i.getAttribute('type') === 'password'), pw.map((i) => i.getAttribute('placeholder') + ':' + i.getAttribute('type')).join(' '));
    assert.ok([...doc.querySelectorAll('input[type=text]')].some((i) => i.getAttribute('value') === '~/code'), 'the suggested folder');
});

test('Generate: the password is shown once, in the page only', async () => {
    let calls = 0;
    const doc = await page(async (u, o) => (String(u) === '/api/setup/password' ? (calls++, json({ ok: true, generated: 'abcde-fghij-kmnpq-rstuv' })) : json(STATE)));
    [...doc.querySelectorAll('button')].find((b) => b.textContent === 'Generate one').onclick();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(calls, 1);
    assert.strictEqual((doc.body.textContent.match(/abcde-fghij-kmnpq-rstuv/g) || []).length, 1);
});

test('from another machine (the API refuses): only the reason, no form', async () => {
    const doc = await page(async () => json({ error: 'the setup page answers only on this machine' }, 403));
    assert.match(doc.body.textContent, /only on this machine/);
    assert.strictEqual(doc.querySelectorAll('input').length, 0);
});
