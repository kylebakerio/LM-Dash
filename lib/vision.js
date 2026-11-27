'use strict';
// --- CAN THE RUNNING ENGINE READ IMAGES? (2026-11-27) ---
// Kyle: "the upload image/media button should be grayed out if image projector isn't hooked up." The launcher already
// says, before a launch, whether a projector is paired with the model (the Images row); this is the RUNNING engine's
// answer, which the Chat tab's attach button follows:
//   fromArgs(command, args, config)  at launch: llama-server with a projector flag (--mmproj, -mm, --mmproj-url, -mmu,
//                                    --mmproj-auto and no --no-mmproj) -> true; llama-server without -> false; Strata
//                                    -> its config's `images` (true), else unknown (null); anything else -> null
//   fromProps(props)                 once it is up: llama-server's GET /props `modalities.vision` (newer builds), the
//                                    engine's own word, which wins; null when it does not say
// null = unknown: the button stays off, with a tooltip saying the engine did not say. Pure. test/vision.test.js.
const path = require('path');

const MMPROJ = new Set(['--mmproj', '-mm', '--mmproj-url', '-mmu', '--mmproj-auto']);

function fromArgs(command, args = [], config = {}) {
    const bin = path.basename(String(command || ''));
    const a = (args || []).map(String);
    if (bin === 'llama-server') {
        if (a.includes('--no-mmproj')) return false;
        return a.some((x) => MMPROJ.has(x) || /^--mmproj(-url)?=/.test(x));
    }
    if (bin === 'queue-serve.sh' || (config && config.engine === 'strata')) return config && config.images === true ? true : null;
    return null;
}

function fromProps(props) {
    const v = props && props.modalities && props.modalities.vision;
    return typeof v === 'boolean' ? v : null;
}

module.exports = { fromArgs, fromProps };
