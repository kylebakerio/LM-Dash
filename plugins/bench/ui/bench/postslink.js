// The lab blog's editor (GET /posts, the bench plugin's routes/posts.js): an icon in the page's top bar, beside the
// telemetry sidebar's toggle (moved from index.html 2026-11-26). It names no site: the dashboard is not the lab's.
(function () {
    const bar = document.getElementById('toggle-right-sidebar');
    if (!bar || document.getElementById('bench-posts-link')) return;
    const a = document.createElement('a');
    a.id = 'bench-posts-link';
    a.href = '/posts';
    a.className = 'icon-btn';
    a.title = "Posts (the public site's blog editor)";
    a.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z"/><path d="M11.5 5.5l3 3"/></svg>';
    bar.before(a);
})();
