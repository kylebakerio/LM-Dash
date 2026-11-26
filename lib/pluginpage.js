'use strict';
// The page with its plugins' parts (2026-11-26, the page side of docs/plugins.md). index.html holds a marker where each
// kind of part goes; GET / replaces them with what the loaded plugins registered (lib/plugins.js pageParts):
//   <!-- plugin:styles -->   <link rel="stylesheet"> per style                    (in the head)
//   <!-- plugin:nav -->      a nav button per tab, #tab-<id>, data-plugin-tab      (in the tab strip, after the core's)
//   <!-- plugin:views -->    each tab's view markup, its root #<id>-view           (beside the core's views)
//   <!-- plugin:early -->    classic scripts before script.js                     (a tab's route words: Route.addTab)
//   <!-- plugin:scripts -->  classic scripts after script.js
//   <!-- plugin:modules -->  ES modules, after the core's
// With no plugin every marker is just removed: the page is the core's alone.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (s) => esc(s).replace(/'/g, '&#39;');

// A view's markup: its root is the element the core shows and hides. One that has no #<id>-view gets a plain one.
function viewMarkup(id, html) {
    const body = String(html || '');
    if (new RegExp(`\\bid=["']${id}-view["']`).test(body)) return body;
    return `<div id="${attr(id)}-view" class="hidden flex-1 flex-col overflow-y-auto p-3 md:p-6">${body}</div>`;
}

/**
 * index.html with the plugins' parts in place of its markers.
 * parts: lib/plugins.js pageParts() -- { nav: [{plugin, id, label, icon}], views: [{plugin, id, file}], styles, early,
 * scripts, modules: [url] }. readView(file) -> its markup (a view that cannot be read is left out, with `warn`).
 */
function compose(html, parts, { readView, warn = () => {} } = {}) {
    const p = parts || {};
    const list = (k) => Array.isArray(p[k]) ? p[k] : [];
    const nav = list('nav').map((t) =>
        `<button type="button" id="tab-${attr(t.id)}" class="nav-tab" data-plugin-tab="${attr(t.id)}" data-plugin="${attr(t.plugin)}">${t.icon || ''}${esc(t.label)}</button>`);
    const views = [];
    for (const v of list('views')) {
        let markup;
        try { markup = readView(v.file); } catch (err) { warn(`[${v.plugin}] view ${v.id}: ${err.message}`); continue; }
        views.push(`<!-- plugin ${esc(v.plugin)}: the ${esc(v.id)} tab -->\n${viewMarkup(v.id, markup)}`);
    }
    const fill = {
        styles: list('styles').map((u) => `<link rel="stylesheet" href="${attr(u)}">`),
        nav,
        views,
        early: list('early').map((u) => `<script src="${attr(u)}"></script>`),
        scripts: list('scripts').map((u) => `<script src="${attr(u)}"></script>`),
        modules: list('modules').map((u) => `<script type="module" src="${attr(u)}"></script>`),
    };
    return String(html).replace(/<!-- plugin:(styles|nav|views|early|scripts|modules) -->/g, (m, k) => fill[k].join('\n'));
}

module.exports = { compose, viewMarkup };
