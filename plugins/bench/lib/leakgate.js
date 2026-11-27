'use strict';
// The leak gate over what a public site publishes (moved here 2026-11-27 from the public site's staticsite.js, beside
// lib/publicdata.js, the scrub it re-checks): private material in one output file. The site's static build runs it on
// every file it writes; this plugin's tests run it on the public data they produce. Pure.

// Strings that must not be in ANY file of the build: filesystem roots, private and tailnet addresses, the rig's host name.
const LEAK_ANYWHERE = [
    ['home directory path', /\/home\/[\w.-]+/],
    ['model store path', /\/data\/models/],
    ['HF cache path', /\.cache\/huggingface/],
    ['private IPv4', /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/],
    ['tailnet IPv6', /\bfd7a:[0-9a-f]{1,4}:/i],
    ['host name', /\bpop-os\b/i],
];
// JSON keys that must not be in the DATA files: lib/publicdata.js DROP_KEYS, re-checked on the output.
const LEAK_DATA_KEYS = ['story', 'probes', 'weak_model_failure', 'incident_date', 'sources', 'prompt', 'prompts', 'transcript', 'transcript_tail', 'patch', 'diff',
    'stderrTail', 'stdout', 'stderr', 'env', 'environment', 'token', 'password', 'ssh', 'user_note',
    // runs that asked (lib/publicdata.js, 2026-10-19): the question texts and notes stay in the lab
    'askedAnswerable', 'answeredNotes', 'unfinishedNotes', 'unfinishedRuns',
    // the kernel a run ran on (lib/publicdata.js, 2026-11-20): a private diagnostic
    'kernel', 'server_kernel', 'kernel_source', 'kernel_backfill',
    // the JSON config a server was launched with (lib/publicdata.js, 2026-11-22): local paths and env knobs
    'launch_config'];

/** Private material in one output file -> [{ what, sample }]. `isData` = a JSON data file (keys checked too). */
function leakScan(name, text, { isData = /\.json$/.test(name) } = {}) {
    const hits = [];
    const s = String(text);
    for (const [what, re] of LEAK_ANYWHERE) {
        const m = re.exec(s);
        if (m) hits.push({ file: name, what, sample: s.slice(Math.max(0, m.index - 30), m.index + 50).replace(/\s+/g, ' ') });
    }
    if (isData) {
        for (const k of LEAK_DATA_KEYS) {
            const i = s.indexOf(`"${k}":`);
            if (i >= 0) hits.push({ file: name, what: `dropped key "${k}"`, sample: s.slice(Math.max(0, i - 30), i + 50) });
        }
        if (/password/i.test(s)) hits.push({ file: name, what: 'the word "password"', sample: s.slice(Math.max(0, s.search(/password/i) - 30), s.search(/password/i) + 40) });
    }
    return hits;
}

module.exports = { leakScan, LEAK_ANYWHERE, LEAK_DATA_KEYS };
