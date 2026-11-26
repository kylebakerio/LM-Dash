// A command line split into arguments (moved out of server4.js 2026-11-26, so the bench plugin's llama-bench runner
// shares it through ctx.lib('cmdline')).
//
// Minimal shell-lite tokenizer for the raw-command box: splits on whitespace,
// respecting single/double-quoted spans (no escape-sequence support -- good
// enough for llama-server flags and JSON args like --chat-template-kwargs
// '{"preserve_thinking": true}', which is the actual case this needs to handle).
function tokenizeCommand(str) {
    const tokens = [];
    let current = '';
    let quoteChar = null;
    for (let i = 0; i < str.length; i++) {
        const c = str[i];
        if (quoteChar) {
            if (c === quoteChar) quoteChar = null;
            else current += c;
        } else if (c === '"' || c === "'") {
            quoteChar = c;
        } else if (/\s/.test(c)) {
            if (current.length > 0) { tokens.push(current); current = ''; }
        } else {
            current += c;
        }
    }
    if (current.length > 0) tokens.push(current);
    return tokens;
}

module.exports = { tokenizeCommand };
