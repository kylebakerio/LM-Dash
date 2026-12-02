'use strict';
// The names this dashboard answers to (2026-12-02, security review of the opencode branch). The server listens beyond
// loopback and answers any Host: a web page on a domain that resolves to 127.0.0.1 (DNS rebinding) becomes "same
// origin" with it. A request whose Host is not one of this machine's names is refused (server4.js: 421).
//
// Built so it cannot lock Kyle out: localhost / loopback always; every address of this machine's network interfaces
// (LAN, tailnet), read each time; its hostname, hostname.local and hostname.<tailnet>.ts.net; the tunnel's hostname
// (remoteAccess.url, and a running quick tunnel's); remoteAccess.allowIps; dashboard.config.json `allowedHosts` (a list
// of names; "*" turns the check off). A request without a Host header passes (rebinding needs a browser, which sends one).
const os = require('os');

function hostOf(h) {
    const s = String(h || '').trim().toLowerCase();
    if (!s) return '';
    if (s.startsWith('[')) return s.slice(1, s.indexOf(']') > 0 ? s.indexOf(']') : undefined);
    const parts = s.split(':');
    return parts.length === 2 ? parts[0] : s;      // name:port, or a bare IPv6 without brackets
}

function urlHost(u) { try { return new URL(String(u)).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return null; } }

function createHostAllow({ hostname = () => os.hostname(), interfaces = () => os.networkInterfaces(), config = () => ({}), tunnelUrl = () => null } = {}) {
    function names() {
        const c = config() || {};
        const ra = c.remoteAccess || {};
        const set = new Set(['localhost', '127.0.0.1', '::1']);
        for (const list of Object.values(interfaces() || {})) for (const a of list || []) if (a && a.address) set.add(String(a.address).toLowerCase().split('%')[0]);
        const hn = String(hostname() || '').toLowerCase();
        if (hn) { set.add(hn); set.add(`${hn}.local`); }
        for (const u of [ra.url, tunnelUrl()]) { const h = u && urlHost(u); if (h) set.add(h); }
        for (const ip of Array.isArray(ra.allowIps) ? ra.allowIps : []) set.add(String(ip).toLowerCase());
        const extra = Array.isArray(c.allowedHosts) ? c.allowedHosts.map((x) => String(x).toLowerCase()) : [];
        for (const x of extra) set.add(x);
        return { set, any: extra.includes('*'), hn };
    }
    function ok(hostHeader) {
        const h = hostOf(hostHeader);
        if (!h) return true;
        const { set, any, hn } = names();
        if (any || set.has(h) || /^127\./.test(h)) return true;
        if (hn && h.startsWith(`${hn}.`) && h.endsWith('.ts.net')) return true;   // MagicDNS: desktop.<tailnet>.ts.net
        return false;
    }
    return { ok, hostOf };
}

module.exports = { createHostAllow, hostOf };
