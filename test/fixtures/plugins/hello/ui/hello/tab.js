// after script.js: the tab's handlers and its stream event
window.__hello = { shown: [], hidden: 0, stream: [] };
LLDash.onTab('hello', {
    show: (r) => { window.__hello.shown.push(r.page || null); document.getElementById('hello-route').textContent = JSON.stringify(r); },
    hide: () => { window.__hello.hidden++; },
});
LLDash.onStream('hello', (v) => { window.__hello.stream.push(v); document.getElementById('hello-stream').textContent = JSON.stringify(v); });
