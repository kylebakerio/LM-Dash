// A copy of this plugin's page modules (ui/) for a test to import as ES modules (it writes a
// {"type": "module"} package.json beside it), with the core's page helpers those modules read as globals in their
// place beside them (ui/shared/modelname.js, poll.js, ctxlabel.js: what plugins/bench/ui/benchmarks/coreglobals.js
// finds there, as the public site serves them), from the LM-Dash checkout under test (./dash). Not a test file itself.
const fs = require('fs');
const path = require('path');
const { dash } = require('./dash');
const CORE_HELPERS = ['modelname', 'poll', 'ctxlabel'];
module.exports = function copyUi(dest, opts = { recursive: true }) {
    fs.cpSync(path.join(__dirname, '..', 'ui'), dest, { recursive: true, ...opts });
    fs.mkdirSync(path.join(dest, 'shared'), { recursive: true });
    for (const n of CORE_HELPERS) fs.copyFileSync(dash('ui', 'shared', `${n}.js`), path.join(dest, 'shared', `${n}.js`));
};
