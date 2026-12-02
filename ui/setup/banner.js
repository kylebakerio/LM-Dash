// First run (2026-12-02): on this machine, while the dashboard has no password yet, a line at the top of the page points
// to the setup page (/setup). The setup API answers only on this machine (lib/setup/routes.js), so elsewhere nothing shows.
(async () => {
    let st;
    try { const r = await fetch('/api/setup/state', { credentials: 'same-origin' }); if (!r.ok) return; st = await r.json(); } catch { return; }
    if (!st || st.passwordSet) return;
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;padding:8px 14px;background:#3949c4;color:#fff;font:14px system-ui,sans-serif;text-align:center';
    bar.append('This dashboard has no password yet. ');
    const a = document.createElement('a'); a.href = '/setup'; a.textContent = 'Set it up'; a.style.cssText = 'color:#fff;font-weight:600;text-decoration:underline';
    bar.append(a, ' (password, remote access, agent chats).');
    document.body.appendChild(bar);
})();
