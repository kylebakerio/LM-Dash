'use strict';
// The names this dashboard answers to (2026-12-02, security review of the opencode branch). The server listens beyond
// loopback and answers any Host: a web page on a domain that resolves to 127.0.0.1 (DNS rebinding) becomes "same
// origin" with it. A request whose Host is not one of this machine's names is refused (server4.js: 421).
//
// Built so it cannot lock Kyle out: localhost / loopback always; every address of this machine's network interfaces
// (LAN, tailnet), read each time; its hostname, hostname.local and hostname.<tailnet>.ts.net; the tunnel's hostname
// (remoteAccess.url, a running quick tunnel's, and every hostname remoteAccess.tunnelConfig routes to this port);
// remoteAccess.allowIps; dashboard.config.json `allowedHosts` (a list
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

// The hostnames a cloudflared config routes to this server's port (and any httpHostHeader it sends): a line-based read of
// its ingress list -- `- hostname: X` then `service: http://127.0.0.1:PORT` / `http://localhost:PORT`.
function tunnelHostnames(yml, port) {
    const out = [];
    let cur = null;
    const flush = () => { if (cur && cur.toUs) { if (cur.host) out.push(cur.host); if (cur.hostHeader) out.push(cur.hostHeader); } };
    for (const line of String(yml || '').split('\n')) {
        const item = /^\s*-\s+(?:hostname:\s*(\S+)|service:)/.exec(line);
        if (item) { flush(); cur = { host: item[1] ? item[1].replace(/['"]/g, '').toLowerCase() : null, toUs: false, hostHeader: null }; }
        const svc = /^\s*-?\s*service:\s*(\S+)/.exec(line);
        if (svc && cur) cur.toUs = new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):${Number(port)}/?$`).test(svc[1].replace(/['"]/g, ''));
        const hh = /^\s*httpHostHeader:\s*(\S+)/.exec(line);
        if (hh && cur) cur.hostHeader = hh[1].replace(/['"]/g, '').toLowerCase();
    }
    flush();
    return out;
}

function createHostAllow({ hostname = () => os.hostname(), interfaces = () => os.networkInterfaces(), config = () => ({}), tunnelUrl = () => null, tunnelHosts = () => [] } = {}) {
    // this machine's interface addresses, read again every 10 s (a tailnet or a DHCP lease may come later)
    let ifCache = { at: -Infinity, list: [] };
    function addresses() {
        const t = Date.now();
        if (t - ifCache.at > 10000) {
            const list = [];
            for (const l of Object.values(interfaces() || {})) for (const a of l || []) if (a && a.address) list.push(String(a.address).toLowerCase().split('%')[0]);
            ifCache = { at: t, list };
        }
        return ifCache.list;
    }
    function names() {
        const c = config() || {};
        const ra = c.remoteAccess || {};
        const set = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
        for (const h of tunnelHosts() || []) set.add(String(h).toLowerCase());
        for (const a of addresses()) set.add(a);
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

module.exports = { createHostAllow, hostOf, tunnelHostnames };
