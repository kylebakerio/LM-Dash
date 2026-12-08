// When a card taken over for Chat goes back to the tests, above the composer (2026-12-07). Kyle: the take-over's give-back
// "felt early" -- its 30-minute clock ran from the model's last answer (15:49 -> 16:19), not from his reading and typing.
//
// The line: "RX 7900 XTX #2 goes back to tests at 16:19 [Keep 30 more min]", one per record of GET /api/launch/lanes held
// for Chat (state 'yours' with a giveBackAt). The record says where its buttons go (docs/plugins.md "Lane actions"):
//   keep      {post, body, minutes, maxAheadMinutes}  the button POSTs body -> {ok, giveBackAt, capped} | {ok: false, reason}
//   presence  {post}                                  Kyle is here: POST {} -> {ok, lanes: [{lane, giveBackAt}]}
// Presence counts as use of the card. It is sent at most once a minute, and only while ALL of these hold: the Chat tab is
// shown, the page is visible, a card is held, and there was a real interaction on the page within the last 3 minutes (a
// key or typing, a tap or click, the wheel, a touch). Visibility alone never counts: an e-ink tablet left on Chat stays
// "visible" for hours, and the card would never go back (Kyle 11-27: "auto give back if 30 minutes of inactivity pass").
// A bare `scroll` event does not count either: a streaming answer scrolls the chat by itself. Typing sends it at once
// (when a minute has passed since the last one).
//
// Nothing runs while the page is hidden (ui/shared/poll.js parks both timers; a tablet's browser may kill a page that
// keeps working in the background). The list is read every 45 s while the Chat tab shows, at once when the page is shown
// again or the tab opens (unless it was read in the last 30 s), and taken from the answers of the two POSTs in between.
const LIST = '/api/launch/lanes';
const LIST_MS = 45 * 1000;
const LIST_MIN_GAP_MS = 30 * 1000;
const PING_MS = 60 * 1000;
const INTERACT_MS = 3 * 60 * 1000;
const PING_SLACK_MS = 1000;   // a timer that fires a moment early still counts as a minute

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = (n) => String(n).padStart(2, '0');
/** "16:19": the local time, 24-hour, no leading zero on the hour. '' for no time. */
function hhmm(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    const d = new Date(t);
    return `${d.getHours()}:${pad2(d.getMinutes())}`;
}
/** The card by its name ("RX 7900 XTX #2", the vendor words dropped), else its device ids, else the lane. */
function cardName(rec) {
    const card = String((rec && rec.card) || '').replace(/\b(?:NVIDIA |AMD )?(?:GeForce |Radeon )?/g, '').trim();
    if (card) return card;
    const devs = (rec && Array.isArray(rec.devices) ? rec.devices : []).filter(Boolean);
    return devs.length ? devs.join(' + ') : String((rec && rec.lane) || 'the card');
}
/** The records held for Chat with a give-back time. */
function heldRecords(answer) {
    const lanes = answer && Array.isArray(answer.lanes) ? answer.lanes : [];
    return lanes.filter((l) => l && l.state === 'yours' && l.giveBackAt && Number.isFinite(Date.parse(l.giveBackAt)));
}
function lineText(rec) { return `${cardName(rec)} goes back to tests at ${hhmm(rec.giveBackAt)}`; }
/** Whether Keep can add nothing more: the time is already (within a minute of) the furthest it may be. */
function atLimit(rec, now) {
    const max = Number(rec && rec.keep && rec.keep.maxAheadMinutes);
    if (!(max > 0)) return false;
    return Date.parse(rec.giveBackAt) >= now + max * 60000 - 60000;
}
/** The presence rule: every condition, never visibility alone. */
function shouldPing({ now, shown, visible, held, lastInteraction, lastPing }) {
    if (!shown || !visible || !held) return false;
    if (!(lastInteraction > 0) || now - lastInteraction > INTERACT_MS) return false;
    return now - (lastPing || 0) >= PING_MS - PING_SLACK_MS;
}
const hoursWords = (min) => (min % 60 === 0 ? `${min / 60} h` : `${min} min`);
/** The slot's markup for the held records. ui: {busy: Set<lane>, msg: Map<lane, text>}. */
function markup(held, { now = Date.now(), busy = new Set(), msg = new Map() } = {}) {
    return held.map((rec) => {
        const k = rec.keep || null;
        const limit = k && atLimit(rec, now);
        const button = k
            ? `<button type="button" class="btn btn-sm shrink-0" data-keep="${esc(rec.lane)}"${busy.has(rec.lane) || limit ? ' disabled' : ''}>${busy.has(rec.lane) ? 'keeping…' : `Keep ${esc(k.minutes || 30)} more min`}</button>`
            : '';
        const note = msg.get(rec.lane) || (limit ? `kept as long as it can be: at most ${hoursWords(Number(k.maxAheadMinutes))} ahead` : '');
        return `<div class="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 mb-1.5 text-xs text-gray-400 leading-snug" data-takeover-clock="${esc(rec.lane)}">
            <span class="min-w-0"><span class="font-semibold text-gray-100">${esc(cardName(rec))}</span> goes back to tests at <span class="font-semibold text-gray-100" data-giveback-time>${esc(hhmm(rec.giveBackAt))}</span></span>
            ${button}${note ? `<span class="min-w-0" data-keep-note>(${esc(note)})</span>` : ''}
        </div>`;
    }).join('');
}

function wire(doc, slot) {
    const bar = doc.getElementById('chat-input-bar');
    const chatShown = () => !!bar && !bar.classList.contains('hidden');
    const visible = () => doc.visibilityState === 'visible';
    let last = { lanes: [] };
    let lastFetch = 0, lastInteraction = 0, lastPing = 0;
    const busy = new Set();
    const msg = new Map();

    const held = () => heldRecords(last);
    function render() {
        const h = held();
        if (!h.length) { slot.hidden = true; slot.innerHTML = ''; return; }
        slot.innerHTML = markup(h, { now: Date.now(), busy, msg });
        slot.hidden = false;
    }
    async function postJson(url, body) {
        const res = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        let j = null; try { j = await res.json(); } catch { j = null; }
        return { ok: res.ok, body: j || {} };
    }
    /** New give-back times from a POST's answer, without asking for the whole list again. */
    function applyTimes(list) {
        for (const x of list || []) {
            const rec = (last.lanes || []).find((l) => l.lane === x.lane);
            if (rec && x.giveBackAt) rec.giveBackAt = x.giveBackAt;
        }
        render();
    }

    async function refresh() {
        if (!chatShown()) return;
        lastFetch = Date.now();
        try {
            const res = await fetch(LIST, { cache: 'no-store' });
            if (!res.ok) return;
            last = await res.json() || { lanes: [] };
            render();
        } catch { /* the next run tries again */ }
    }

    async function ping() {
        const now = Date.now();
        if (!shouldPing({ now, shown: chatShown(), visible: visible(), held: held().length > 0, lastInteraction, lastPing })) return;
        lastPing = now;
        const urls = [...new Set(held().map((r) => r.presence && r.presence.post).filter(Boolean))];
        for (const url of urls) {
            try { const r = await postJson(url, {}); if (r.ok && r.body && Array.isArray(r.body.lanes)) applyTimes(r.body.lanes); } catch { /* next minute */ }
        }
    }

    const poll = globalThis.Poll;
    const listPoll = poll ? poll.every(refresh, LIST_MS, { now: true }) : null;
    const pingPoll = poll ? poll.every(ping, PING_MS) : null;

    // a real interaction (trusted events only: the page's own code dispatches `input` on the composer after it clears it)
    const onInteraction = (ev) => {
        if (ev && ev.isTrusted === false) return;
        if (!chatShown() || !visible()) return;
        lastInteraction = Date.now();
        if (held().length && lastInteraction - lastPing >= PING_MS - PING_SLACK_MS && pingPoll) pingPoll.now();
    };
    for (const type of ['keydown', 'input', 'pointerdown', 'touchstart', 'touchmove', 'wheel']) {
        doc.addEventListener(type, onInteraction, { capture: true, passive: true });
    }

    slot.addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-keep]');
        if (!b || b.disabled) return;
        const lane = b.dataset.keep;
        const rec = held().find((r) => r.lane === lane);
        if (!rec || !rec.keep || busy.has(lane)) return;
        busy.add(lane); msg.delete(lane); render();
        try {
            const r = await postJson(rec.keep.post, rec.keep.body || { lane });
            if (r.body && r.body.ok) {
                rec.giveBackAt = r.body.giveBackAt || rec.giveBackAt;
                if (r.body.capped) msg.set(lane, `kept as long as it can be: at most ${hoursWords(Number(rec.keep.maxAheadMinutes) || 180)} ahead`);
            } else {
                msg.set(lane, (r.body && (r.body.reason || r.body.error)) || 'it could not be kept');
            }
        } catch (err) {
            msg.set(lane, err.message);
        } finally {
            busy.delete(lane);
            render();
        }
    });

    // the Chat tab opened (script.js shows #chat-input-bar): current at once, unless it was read a moment ago
    if (bar) {
        new MutationObserver(() => {
            if (chatShown() && listPoll && Date.now() - lastFetch >= LIST_MIN_GAP_MS) listPoll.now();
        }).observe(bar, { attributes: true, attributeFilter: ['class'] });
    }
    return { refresh, ping, state: () => ({ last, lastInteraction, lastPing }) };
}

const doc0 = typeof document !== 'undefined' ? document : null;
const slot0 = doc0 ? doc0.getElementById('takeover-clock') : null;
// a card held for Chat is the bench plugin's take-over: without the plugin no line, no list, no presence ping (2026-12-07)
// (a cached ui/shared/lmdash.js from before hasPlugin: as before, wired)
const lab0 = !(globalThis.LMDash && typeof globalThis.LMDash.hasPlugin === 'function') || globalThis.LMDash.hasPlugin('bench');
if (slot0 && lab0) wire(doc0, slot0);

export { hhmm, cardName, heldRecords, lineText, atLimit, shouldPing, markup, PING_MS, INTERACT_MS, LIST_MS };
