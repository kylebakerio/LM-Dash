#!/usr/bin/env node
'use strict';
// The browsers remembered for agent chats (lib/ocdevices.js, 2026-12-09): list them, forget one, forget all.
//   node tools/oc-devices.js list | revoke <id> | revoke-all
// Reads and writes the private devices file (default ~/.config/ai-dashboard/opencode-devices.json; dashboard.config.json
// opencode.devicesFile overrides). Prints no token: only ids, labels and dates.
const fs = require('fs');
const path = require('path');
const D = require('../lib/ocdevices');

let file = null;
try { file = (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dashboard.config.json'), 'utf8')).opencode || {}).devicesFile || null; } catch { /* default */ }
const d = D.createDevices({ file });
const [cmd, arg] = process.argv.slice(2);
if (cmd === 'list' || !cmd) {
    const list = d.list();
    if (!list.length) console.log('no remembered devices');
    for (const x of list) console.log(`${x.id}  ${x.label || '?'}  since ${x.created}  until ${x.expires}`);
} else if (cmd === 'revoke' && arg) console.log(d.revokeId(arg) ? `forgot ${arg}` : `no device ${arg}`);
else if (cmd === 'revoke-all') { d.revokeAll(); console.log('every device forgotten'); }
else { console.error('usage: node tools/oc-devices.js list | revoke <id> | revoke-all'); process.exit(2); }
