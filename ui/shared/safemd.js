// Markdown from a model, safely (2026-12-02, security review of the opencode branch). The chat put marked.parse output
// straight into innerHTML, and marked passes raw HTML through: an answer -- or a web page the model fetched and quoted --
// holding <img onerror>, <svg onload> or a javascript: link ran script in the dashboard's origin, which can launch
// engines and drive the agent chats. DOMPurify would be the usual answer; it is a new download (Kyle's call), so until
// then this: marked's HTML is parsed in an INERT document (DOMParser: no script runs, no image loads) and rebuilt from
// an explicit allowlist --
//   tags        the ones markdown makes (headings, p, lists, tables, code, pre, blockquote, em/strong/del, a, br, hr, a
//               task list's disabled checkbox); script / style / svg / math / iframe / object / form ... go WITH their
//               content; anything else unknown is unwrapped (its text kept); an image becomes its alt text
//   attributes  a[href] (http, https, mailto, #, relative -- never javascript:, data:, vbscript:), a[title],
//               code[class=language-*], th/td[align], ol[start], input[type=checkbox][checked][disabled]; no on*, no style
//   links       open in a new tab with rel="noopener noreferrer"
// A classic script like ui/shared/modelname.js: sets globalThis.SafeMarkdown, and module.exports under CommonJS (tests
// pass their own parse() and marked).
(function (root) {
    'use strict';

    const KEEP = new Set(['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'blockquote',
        'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'sup', 'sub', 'input']);
    const DROP = new Set(['script', 'style', 'svg', 'math', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'button', 'textarea',
        'select', 'option', 'link', 'meta', 'base', 'template', 'noscript', 'video', 'audio', 'source', 'track', 'canvas', 'details', 'dialog', 'head', 'title']);
    const VOID = new Set(['br', 'hr', 'input']);

    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

    function safeHref(v) {
        const s = String(v || '').replace(/[\u0000- \u007f-\u009f]/g, '');
        const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
        if (scheme) return /^(https?|mailto)$/i.test(scheme[1]) ? String(v).trim() : null;
        return String(v).trim();   // relative, #anchor, /path
    }

    function attrs(tag, el) {
        const out = [];
        const get = (n) => (el.getAttribute ? el.getAttribute(n) : null);
        if (tag === 'a') {
            const h = safeHref(get('href'));
            if (h != null && h !== '') out.push(['href', h]);
            if (get('title')) out.push(['title', get('title')]);
            if (h) out.push(['rel', 'noopener noreferrer'], ['target', '_blank']);
        } else if (tag === 'code') {
            const c = get('class');
            if (c && /^language-[\w+#.-]+$/.test(c)) out.push(['class', c]);
        } else if (tag === 'th' || tag === 'td') {
            const a = get('align');
            if (a && /^(left|right|center)$/.test(a)) out.push(['align', a]);
        } else if (tag === 'ol') {
            const st = get('start');
            if (st && /^\d+$/.test(st)) out.push(['start', st]);
        } else if (tag === 'input') {
            out.push(['type', 'checkbox'], ['disabled', '']);
            if (el.hasAttribute && el.hasAttribute('checked')) out.push(['checked', '']);
        }
        return out.map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escAttr(v)}"`)).join('');
    }

    function walk(node, out) {
        for (const n of Array.from(node.childNodes || [])) {
            if (n.nodeType === 3) { out.push(esc(n.nodeValue || '')); continue; }
            if (n.nodeType !== 1) continue;
            const tag = String(n.tagName || n.nodeName || '').toLowerCase();
            if (DROP.has(tag)) continue;
            if (tag === 'img') { const alt = n.getAttribute && n.getAttribute('alt'); if (alt) out.push(esc(alt)); continue; }
            if (tag === 'input' && String(n.getAttribute && n.getAttribute('type')).toLowerCase() !== 'checkbox') continue;
            if (!KEEP.has(tag)) { walk(n, out); continue; }
            out.push(`<${tag}${attrs(tag, n)}>`);
            if (VOID.has(tag)) continue;
            walk(n, out);
            out.push(`</${tag}>`);
        }
    }

    function defaultParse(html) {
        return new root.DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html');
    }

    /** Sanitized HTML for an untrusted HTML string. opts.parse: html -> an inert Document (default: DOMParser). */
    function sanitize(html, opts = {}) {
        const doc = (opts.parse || defaultParse)(String(html == null ? '' : html));
        const out = [];
        walk(doc.body || doc, out);
        return out.join('');
    }

    /** Markdown -> sanitized HTML (marked, then sanitize). */
    function render(md, opts = {}) {
        const m = opts.marked || root.marked;
        const html = m && typeof m.parse === 'function' ? m.parse(String(md == null ? '' : md)) : `<pre>${esc(md == null ? '' : md)}</pre>`;
        return sanitize(html, opts);
    }

    const api = { sanitize, render, safeHref };
    root.SafeMarkdown = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
