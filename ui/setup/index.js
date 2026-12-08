// LM-Dash first-run setup page (2026-12-02, Kyle: "ideally, from within the gui / webapp during its initial launch"):
// the same steps as `lmdash-cli setup` -- the dashboard password, remote access (local only, or Tailscale: the path;
// Cloudflare on your own domain folded away as advanced -- the guide by hand, or an EXPERIMENTAL automated setup), agent
// chats -- against /api/setup/* (lib/setup/routes.js), which answers only on this machine. Text goes in with
// textContent; secrets are typed into password fields and never shown back (a generated password is shown once).
const $ = (sel, root = document) => root.querySelector(sel);
function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e[k] = v; else e.setAttribute(k, v); }
    for (const k of kids) if (k) e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return e;
}
async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
}
const msg = (box, text, cls = 'note') => { box.textContent = ''; box.appendChild(el('p', { class: cls, text })); };

async function render() {
    const main = $('#setup');
    let st;
    try { st = await api('GET', '/api/setup/state'); } catch (e) { main.textContent = ''; main.appendChild(el('h1', { text: 'LM-Dash setup' })); main.appendChild(el('p', { class: 'err', text: e.message })); return; }
    main.textContent = '';
    main.appendChild(el('h1', { text: 'LM-Dash setup' }));
    main.appendChild(el('p', { class: 'note', text: 'Three steps. Secrets are kept in ~/.config/ai-dashboard on this machine (readable by you only). Restart the dashboard afterwards.' }));

    // 1. password
    const s1 = el('section', {}, el('h2', { text: `1. Dashboard password — ${st.passwordSet ? 'set' : 'not set yet'}` }),
        el('p', { class: 'note', text: 'Anyone with it can start models and run commands through the dashboard: treat it like a login password. It is asked on every address the dashboard answers on.' }));
    const out1 = el('div');
    const pw1 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'your own (8+ characters)' });
    const pw2 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'again' });
    s1.append(el('button', { class: 'primary', text: 'Generate one', onclick: async () => {
        try { const r = await api('POST', '/api/setup/password', { generate: true }); out1.textContent = ''; out1.append(el('p', { text: 'Your dashboard password (shown this once — write it down):' }), el('p', {}, el('span', { class: 'secret mono', text: r.generated })), el('p', { class: 'ok', text: 'Saved. This browser stays logged in.' })); } catch (e) { msg(out1, e.message, 'err'); }
    } }), el('label', { text: 'Or type your own:' }), pw1, pw2, el('button', { text: 'Save this one', onclick: async () => {
        if (pw1.value !== pw2.value) return msg(out1, 'The two entries differ.', 'err');
        try { await api('POST', '/api/setup/password', { password: pw1.value }); pw1.value = pw2.value = ''; msg(out1, 'Saved. This browser stays logged in.', 'ok'); } catch (e) { msg(out1, e.message, 'err'); }
    } }), out1);
    main.appendChild(s1);

    // 2. remote access
    const s2 = el('section', {}, el('h2', { text: `2. Remote access — now: ${st.remote === 'none' ? 'this machine only' : st.remote}` }));
    const out2 = el('div');
    const ts = st.tailscale || {};
    const tsBox = el('div', { class: 'note' });
    if (!ts.installed) tsBox.append(el('p', { text: 'Tailscale is not installed. Run this in a terminal (it asks for your password), then reload this page:' }), el('p', {}, el('code', { text: ts.install })));
    else if (!ts.running) tsBox.append(el('p', { text: 'Tailscale is installed but not logged in.' }), el('button', { text: 'Log in to Tailscale', onclick: async () => {
        try { const r = await api('POST', '/api/setup/tailscale/up', {}); if (r.loginUrl) { tsBox.append(el('p', { text: 'Open this link to log in, then reload this page:' }), el('p', {}, el('a', { href: r.loginUrl, target: '_blank', rel: 'noopener noreferrer', text: r.loginUrl }))); } else if (r.run) tsBox.append(el('p', { text: 'Run this in a terminal, then reload this page:' }), el('p', {}, el('code', { text: r.run }))); } catch (e) { msg(out2, e.message, 'err'); }
    } }));
    else tsBox.append(el('p', { text: `Tailscale is up. From your other devices: ${ts.url}` }));
    const tsCheck = el('button', { text: 'Check from the tailnet', onclick: async () => {
        try {
            const r = await api('POST', '/api/setup/tailscale/check', {});
            if (!r.reachable) msg(out2, `Not answering at ${r.url || 'the tailnet address'} yet: restart the dashboard, then check again.`, 'err');
            else if (r.unexpected) msg(out2, `${r.unexpected}. Restart the dashboard, then check again.`, 'err');
            else if (!r.asksPassword) msg(out2, `WARNING: ${r.url} answers without the password. Restart the dashboard, then check again.`, 'err');
            else if (!r.passwordWorks) msg(out2, `${r.url} asks for a password, but not the one set here. Restart the dashboard, then check again.`, 'err');
            else msg(out2, `Checked: ${r.url} answers on the tailnet and asks for the dashboard password. Open it on your other devices.`, 'ok');
        } catch (e) { msg(out2, e.message, 'err'); }
    } });
    const cf = st.cloudflare || {};
    const host = el('input', { type: 'text', placeholder: 'dash.example.com' });
    const email = el('input', { type: 'email', placeholder: 'you@example.com' });
    const token = el('input', { type: 'password', autocomplete: 'off', placeholder: 'paste the API token' });
    const cfRun = async (dryRun) => {
        try {
            const r = await api('POST', '/api/setup/cloudflare', { token: token.value, hostname: host.value.trim(), email: email.value.trim(), dryRun });
            out2.textContent = '';
            out2.append(el('p', { text: dryRun ? 'This would:' : 'Done:' }));
            const ul = el('ul'); for (const p of r.plan || []) ul.append(el('li', { text: p })); out2.append(ul);
            if (!dryRun) { token.value = ''; out2.append(el('p', { class: 'ok', text: `Your address: ${r.url} (after the dashboard restarts). The token was not saved: you can revoke it on the token page now.` })); }
        } catch (e) { msg(out2, e.message, 'err'); }
    };
    // Advanced, folded away: your own domain on Cloudflare. The guide's steps by hand are the tested way; the automated
    // setup below them is experimental and never the default.
    const adv = el('details', {}, el('summary', { text: 'Advanced: your own domain (Cloudflare)' }),
        el('p', {}, 'A web address on your own domain, behind an email code login. Follow ', el('a', { href: cf.guideUrl || '/setup/guide', target: '_blank', rel: 'noopener noreferrer', text: 'the guide, section 4' }), ` (${cf.guide || 'docs/REMOTE-ACCESS-AND-AGENTS.md'}) by hand: it walks through each Cloudflare screen.`),
        el('p', { class: 'warn' }, el('b', { text: 'Experimental: ' }), 'the automated setup below is not yet tested against a real Cloudflare account. Prefer the guide.'),
        el('p', {}, 'Needs Zero Trust turned on once (one.dash.cloudflare.com, Free plan). 1. ', el('a', { href: cf.tokenUrl || 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener noreferrer', text: 'Make an API token' }), ' (the page opens with the permissions ticked; pick your domain). By hand: ' + (cf.permissions || []).join('; ') + '.'),
        el('label', { text: '2. The address for the dashboard' }), host, el('label', { text: '3. The email that may sign in' }), email, el('label', { text: '4. The API token' }), token,
        el('button', { text: 'Show what it will do', onclick: () => cfRun(true) }), el('button', { text: 'Set it up (experimental)', onclick: () => cfRun(false) }),
        cf.recorded ? el('button', { text: 'Remove the Cloudflare setup (needs a token)', onclick: async () => { try { const r = await api('POST', '/api/setup/cloudflare/undo', { token: token.value }); token.value = ''; msg(out2, (r.log || []).join('; ') || 'Removed.', 'ok'); } catch (e) { msg(out2, e.message, 'err'); } } }) : null);
    s2.append(el('p', {}, el('b', { text: 'Local only' }), ' (safest): the dashboard answers on this machine only.'),
        el('button', { text: 'Local only', onclick: async () => { try { await api('POST', '/api/setup/remote', { mode: 'none' }); msg(out2, 'Local only. Restart the dashboard to apply.', 'ok'); } catch (e) { msg(out2, e.message, 'err'); } } }),
        el('p', {}, el('b', { text: 'Tailscale' }), ' (recommended): your phone and other computers, no domain needed.'), tsBox,
        el('button', { class: 'primary', text: 'Use Tailscale', onclick: async () => { try { await api('POST', '/api/setup/remote', { mode: 'tailscale' }); msg(out2, `Tailscale. Restart the dashboard, then press "Check from the tailnet" and open ${ts.url || 'http://<this machine>:' + st.port} from your other devices.`, 'ok'); } catch (e) { msg(out2, e.message, 'err'); } } }),
        ts.running ? tsCheck : null, out2, adv);
    main.appendChild(s2);

    // 3. agent chats
    const agents = Object.entries(st.agents || {}).filter(([, v]) => v).map(([k]) => k);
    const s3 = el('section', {}, el('h2', { text: '3. Agent chats' }), el('p', { class: 'note', text: `An AI agent (opencode) working in your folders from the chat. Agents found: ${agents.join(', ') || 'none — install opencode (opencode.ai) first'}.` }));
    const out3 = el('div');
    const dirs = el('input', { type: 'text', value: (st.agentDirs.length ? st.agentDirs : st.suggestedAgentDirs).join(', ') });
    const allow = el('input', { type: 'radio', name: 'perm', value: 'allow' }); const ask = el('input', { type: 'radio', name: 'perm', value: 'ask' });
    (st.agentPermissions === 'ask' ? ask : allow).checked = true;
    const p1 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'passphrase' }); const p2 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'again' });
    s3.append(el('label', { text: 'Folders agents may work in (comma-separated; empty = agent chats off)' }), dirs,
        el('div', { class: 'row' }, el('label', {}, allow, 'allow everything (no questions)'), el('label', {}, ask, 'ask before edits and commands')),
        el('button', { class: 'primary', text: 'Save', onclick: async () => {
            try { await api('POST', '/api/setup/agents', { agentDirs: dirs.value.split(',').map((d) => d.trim()).filter(Boolean), permissions: ask.checked ? 'ask' : 'allow' }); msg(out3, 'Saved. Restart the dashboard to apply.', 'ok'); } catch (e) { msg(out3, e.message, 'err'); }
        } }),
        el('label', { text: `Passphrase — ${st.passphraseSet ? 'set' : 'not set'}. In agent mode, a new chat's first message must be exactly this; a wrong one is just a normal chat.` }), p1, p2,
        el('button', { text: 'Save the passphrase', onclick: async () => {
            try { const r = await api('POST', '/api/setup/passphrase', { phrase: p1.value, again: p2.value }); p1.value = p2.value = ''; msg(out3, ['Saved.', ...(r.warnings || []).map((w) => `Note: ${w}`)].join(' '), 'ok'); } catch (e) { msg(out3, e.message, 'err'); }
        } }), out3);
    main.appendChild(s3);
    main.appendChild(el('p', { class: 'note', text: 'When you are done: restart the dashboard (Ctrl-C it in its terminal and start it again). The full guide: docs/REMOTE-ACCESS-AND-AGENTS.md.' }));
}
render();

export {};   // an ES module (the page loads it as one; Node then does too)
