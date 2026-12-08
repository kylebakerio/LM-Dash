// The launcher's Images switch (2026-11-13, Kyle: "the dash launcher should allow enabling image features").
// This file decides what the switch's row shows for one preview answer, and how a profile is saved. The answer is the
// `images` field of /api/preview-command or /api/strata/preview (lib/images.js). It is pure: script.js renders it, and
// test/images.test.js tests it. Plain script; it sets globalThis.LaunchImages and also loads under node.
//
// The switch works per launch:
//   - it is off at page load, at every profile load and at every engine switch;
//   - a profile is never saved with it on (forSave);
//   - when an answer says this launch cannot read pictures, the switch turns itself off.
//
// "Projector in system RAM" (2026-11-13, Kyle: "grey out the 'projector on the card' image option when it doesn't fit,
// with a tooltip on hover explaining why"). The box shows while the switch is on, for both engines. Unticking it puts the
// projector on the card, so it can be unticked only when the answer's `onCard` says the card has room (`fits`, a VRAM
// estimate with a margin: lib/projfit.js). Otherwise it is ticked and greyed out, and `ramTitle` (its tooltip) says why:
// how much VRAM is missing, that there is no estimate for this launch, or, for Strata, that its GPU picture reader is
// untested on RDNA3. An answer without `onCard` greys it out too. When a box that was unticked gets greyed out, the row
// says so (`ramForced`), and script.js ticks it again and previews again.
(function (root) {
    'use strict';
    const gb = (b) => (b == null || !Number.isFinite(Number(b)) ? '' : `${(Number(b) / 1e9).toFixed(2)} GB`);
    const base = (p) => String(p || '').split('/').pop();
    const RAM_LABEL = { llama: 'projector in system RAM', strata: 'picture reader in system RAM' };
    const NO_ANSWER = 'On the card is not offered: this preview brought no VRAM estimate. Keep the projector in system RAM.';
    const STRATA_NO_ANSWER = 'On the card is not offered for Strata: its GPU picture reader (strata-vision-hip) is untested on RDNA3. The launcher uses the CPU reader, which takes no VRAM.';
    const STRATA_HELP = 'Strata reads pictures with its CPU picture reader (strata-vision): the reader and its projector stay in system RAM, nothing goes on the card. Its GPU reader is not offered (hover the box for why).';
    const RAM_OFF = { ramVisible: false, ramEnabled: false, ramChecked: true, ramForced: false, ramTitle: '', ramLabel: RAM_LABEL.llama, ramHelp: null };
    const HIDDEN = { visible: false, enabled: false, checked: false, status: '', tone: 'muted', detail: '', title: '', costLine: '', ...RAM_OFF };

    /**
     * info:   the answer's `images` (null: the answer had none -- an older server, no base config, a bad config).
     * wanted: whether the switch is on. ram: llama-server's "projector in system RAM" box (on = --no-mmproj-offload).
     * -> { visible, enabled, checked, status, tone: 'ok' | 'warn' | 'muted', detail, title, costLine,
     *       ramVisible, ramEnabled, ramChecked, ramForced, ramTitle, ramLabel, ramHelp }
     *   costLine: what the engine's docs say it costs, in one line (the full text is `title`)
     *   hidden    the engine (or this build / install) cannot read pictures at all
     *   disabled  it can, but not this launch here: the reason names the missing projector or picture reader
     *   ram*      the "in system RAM" box: shown while the switch is on; enabled (the card can be chosen) only when
     *             `info.onCard.fits`; ramChecked is what it must show (ticked whenever it is greyed out); ramForced: it
     *             was unticked and is greyed out now (script.js ticks it and previews again); ramTitle: its tooltip;
     *             ramHelp: the "?" text for Strata (null: the page's own llama-server text)
     */
    function rowState(info, { wanted = false, ram = true } = {}) {
        if (!info || !info.supported) return { ...HIDDEN };
        if (!info.available) {
            return { visible: true, enabled: false, checked: false, status: 'unavailable', tone: 'warn',
                detail: info.reason || 'not available on this machine', title: [...(info.missing || []), info.cost || ''].filter(Boolean).join('\n'), costLine: info.costLine || '', ...RAM_OFF };
        }
        const strata = info.engine === 'strata';
        const size = gb(info.bytes);
        const file = `${base(info.projector)}${size ? ` (${size})` : ''}`;
        // the card: offered only on an answer that says it fits; Strata never (lib/images.js strataOnCard)
        const card = info.onCard && typeof info.onCard === 'object' ? info.onCard : null;
        const locked = strata || !(card && card.fits === true);
        const onRam = locked || !!ram;
        const where = strata ? 'CPU picture reader, no VRAM' : (onRam ? 'projector in system RAM' : `projector on the card: about ${size || 'its file size'} of VRAM`);
        const ramTitle = (card && card.title) || (strata ? STRATA_NO_ANSWER : NO_ANSWER);
        return { visible: true, enabled: true, checked: !!wanted, status: wanted ? 'on' : 'off', tone: wanted ? 'ok' : 'muted',
            detail: `${file} · ${where}`, title: [info.projector, strata ? info.reader : '', info.cost || ''].filter(Boolean).join('\n'), costLine: info.costLine || '',
            ramVisible: !!wanted, ramEnabled: !locked, ramChecked: onRam, ramForced: !!wanted && locked && !ram, ramTitle,
            ramLabel: strata ? RAM_LABEL.strata : RAM_LABEL.llama, ramHelp: strata ? STRATA_HELP : null };
    }

    /** Did this launch config ask for pictures? (Strata: `images: true`; llama-server: `mmprojEnabled`.) */
    const wantsImages = (config) => !!config && (config.images === true || config.mmprojEnabled === true);

    /** The config a profile is saved with: never with the per-launch switch on. -> a copy (the projector path stays). */
    function forSave(config) {
        const c = { ...(config || {}) };
        delete c.images;
        delete c.imagesChosen;   // 2026-12-08: a started profile gets the server's default (server4.js withImagesDefault)
        if ('mmprojEnabled' in c) c.mmprojEnabled = false;
        return c;
    }

    const api = { rowState, wantsImages, forSave };
    root.LaunchImages = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
