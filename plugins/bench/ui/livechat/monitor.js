// Monitor's transcripts (2026-11-29, the redesign: "Monitor: per-GPU cards with an expandable transcript livestream").
// The core's Monitor tab draws a card per server running now; for a queue lane it asks for that lane's conversation
// through LMDash.provider('monitor.transcript') (script.js syncMonitorTranscript). This is the live chat Lab › Live
// shows (./index.js mountLiveChat), on the lane's own tap: its battery is the lane's queue item (the lanes answer's
// `item`). The stream is open while mounted; Monitor unmounts it when the panel closes or the tab is left.
import { mountLiveChat } from './index.js';

const provider = {
    /** host: an element with a height (the chat's list scrolls inside it); lane: a lanes answer's record */
    mount(host, lane) {
        const el = document.createElement('div');
        el.className = 'flex flex-col min-h-0 bg-gray-950 border border-gray-800 rounded overflow-hidden';
        el.style.flex = '1 1 0%';
        const chat = mountLiveChat(el, { battery: (lane && lane.item) || null });
        chat.attach(host);
        return { unmount() { chat.unmount(); } };
    },
    /** the lane's battery in Lab › Live, with its tasks and the rest */
    liveHref: (lane) => (lane && lane.item ? `#lab/live/${encodeURIComponent(lane.item)}` : null),
};

if (globalThis.LMDash && typeof globalThis.LMDash.provide === 'function') globalThis.LMDash.provide('monitor.transcript', provider);
