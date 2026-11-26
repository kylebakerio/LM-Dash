// early: the tab's route words (before script.js reads the URL)
Route.addTab('hello', {
    words: ['hi'],
    parse: (seg) => ({ tab: 'hello', page: seg[1] ? decodeURIComponent(seg[1]) : null }),
    format: (r) => '#hello' + (r.page ? '/' + encodeURIComponent(r.page) : ''),
});
