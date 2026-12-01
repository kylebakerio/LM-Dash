'use strict';
/** A run's row (lib/codebench.js getRun; `followup` beside its own numbers: a conditional pass, followupShown) -> as the pages show it:
 *  the follow-up's numbers in place of its own, no mark of it. Any other row as it is. */
function shownRow(row) { if (!row || !row.followup) return row; const { followup, ...own } = row; return { ...own, ...followup }; }
module.exports = { shownRow };
