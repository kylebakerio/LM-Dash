#!/usr/bin/env node
'use strict';
// The permission bridge for Claude Code agent chats (2026-12-04, Kyle: risky commands ASK in the dashboard, not a silent
// block). `claude -p` runs this as an MCP server (stdio, JSON-RPC 2.0, one JSON object per line) and names its one tool
// with --permission-prompt-tool mcp__lldash__approve. Claude calls the tool whenever a tool use needs approval (an "ask"
// rule matched, or nothing allowed it); the tool hands {tool_name, input} to the dashboard over a unix socket
// (LLDASH_PERMIT_SOCK, made by lib/ccserve.js in its private folder), the chat shows Allow / Deny, and the owner's
// answer comes back as {behavior: "allow", updatedInput} or {behavior: "deny", message}. No socket, or no answer = deny.
// Nothing here can approve anything by itself.
const net = require('net');
const readline = require('readline');

const SOCK = process.env.LLDASH_PERMIT_SOCK || '';
const KEY = process.env.LLDASH_PERMIT_KEY || '';
const SID = process.env.LLDASH_PERMIT_SID || '';
// the argument NAMES of each call (never their values), so the input shape -- not documented as of 12-04 -- can be checked
const LOG = process.env.LLDASH_PERMIT_LOG || '';

function send(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`); }

function ask(toolName, input, toolUseId) {
    return new Promise((resolve) => {
        const deny = (why) => resolve({ behavior: 'deny', message: why });
        if (!SOCK) return deny('the dashboard\'s permission bridge is not set up: denied');
        let buf = '';
        let done = false;
        const sock = net.createConnection(SOCK);
        const end = (r) => { if (done) return; done = true; try { sock.destroy(); } catch { /* gone */ } resolve(r); };
        sock.on('connect', () => sock.write(`${JSON.stringify({ key: KEY, sid: SID, tool_name: toolName, input, tool_use_id: toolUseId || null })}\n`));
        sock.on('data', (c) => {
            buf += c.toString();
            const i = buf.indexOf('\n');
            if (i < 0) return;
            let r;
            try { r = JSON.parse(buf.slice(0, i)); } catch { r = null; }
            // updatedInput is optional (claude keeps the original input without it): only sent back when we had one
            const has = (o) => o && typeof o === 'object' && Object.keys(o).length > 0;
            if (r && r.behavior === 'allow') end(has(r.updatedInput) ? { behavior: 'allow', updatedInput: r.updatedInput } : has(input) ? { behavior: 'allow', updatedInput: input } : { behavior: 'allow' });
            else end({ behavior: 'deny', message: (r && r.message) || 'denied in the dashboard' });
        });
        sock.on('error', (e) => end({ behavior: 'deny', message: `the dashboard could not ask the owner (${e.code || e.message}): denied` }));
        sock.on('close', () => end({ behavior: 'deny', message: 'the dashboard closed the question without an answer: denied' }));
    });
}

const TOOL = {
    name: 'approve',
    description: 'Asks the dashboard owner to allow or deny a tool use (Claude Code permission prompt).',
    inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

async function handle(msg) {
    const { id, method, params = {} } = msg || {};
    if (method === 'initialize') {
        send({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'lldash-permit', version: '1.0.0' } } });
    } else if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: [TOOL] } });
    } else if (method === 'tools/call') {
        if (params.name !== TOOL.name) { send({ jsonrpc: '2.0', id, error: { code: -32602, message: `no tool ${params.name}` } }); return; }
        const a = params.arguments || {};
        if (LOG) { try { require('fs').appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), keys: Object.keys(a), tool: a.tool_name || a.toolName || a.name || null })}\n`, { mode: 0o600 }); } catch { /* best effort */ } }
        const tool = a.tool_name || a.toolName || a.name || '';
        const input = a.input || a.tool_input || a.toolInput || {};
        const r = await ask(String(tool), input, a.tool_use_id || a.toolUseId);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r) }] } });
    } else if (method === 'ping') {
        send({ jsonrpc: '2.0', id, result: {} });
    } else if (id !== undefined && id !== null) {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } });
    }   // notifications (notifications/initialized, ...): nothing to answer
}

if (require.main === module) {
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (l) => { if (!l.trim()) return; let m; try { m = JSON.parse(l); } catch { return; } handle(m).catch(() => {}); });
}

module.exports = { handle, ask, TOOL };
