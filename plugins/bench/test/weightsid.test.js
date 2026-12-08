// models.js withWeightsFile over the core's lib/weightsid.js (2026-10-15, Kyle: "a different file must not blend"): a
// re-uploaded quant under the same name is a row of its own, while copies and moved snapshots of the same bytes stay one
// row. Split from test/weightsid.test.js 2026-11-26, which keeps the fingerprint and its registry.
const test = require('node:test');
const { need } = require('./dash');   // the LM-Dash checkout under test
const assert = require('node:assert');

const W = need('lib/weightsid.js');
const M = require('../lib/models.js');

test('withWeightsFile: the reference keeps the plain key; another VERIFIED file of the name is its own row; unverified pools', (t) => {
    t.after(() => { W.configure({}); M.configure({}); });
    const HF = '/home/kyle/.cache/huggingface/hub/models--unsloth--Qwen3.8-27B-GGUF/snapshots';
    const cur = `${HF}/4ca720/Qwen3.8-27B-UD-Q6_K_XL.gguf`, sept = `${HF}/27af057/Qwen3.8-27B-UD-Q6_K_XL.gguf`;
    const other = `${HF}/fe1e2a2/Qwen3.8-27B-UD-Q6_K_XL.gguf`, laptop = '/home/kyle-4090/llama-lane/models/Qwen3.8-27B-UD-Q6_K_XL.gguf';
    M.configure({ weightsRegistry: { paths: {
        [cur]: { id: 'w1:25299061664:4fca7ce6d672232f' },
        [sept]: { id: 'w1:25299061664:4fca7ce6d672232f', sameAs: cur },           // HF: same LFS sha256 at both revisions
        [other]: { id: 'sha:739202186fd9389b' },                                  // HF: a different upload of the name
    } } });
    W.prime([{ baseKey: 'local:qwen3.8-27b:q6-k-xl', path: cur, rows: 1000 }, { baseKey: 'local:qwen3.8-27b:q6-k-xl', path: other, rows: 177 }]);
    const c = (p) => M.withWeightsFile(M.canonicalModel(p), p);
    assert.strictEqual(c(cur).key, 'local:qwen3.8-27b:q6-k-xl');
    assert.strictEqual(c(sept).key, 'local:qwen3.8-27b:q6-k-xl', 'September runs: the same bytes, the same row');
    assert.strictEqual(c(other).key, 'local:qwen3.8-27b:q6-k-xl~file:73920218');
    assert.match(c(other).display, /other file 73920218/);
    assert.strictEqual(c(laptop).key, 'local:qwen3.8-27b:q6-k-xl', 'a copy nobody verified is not split off on no evidence');
    assert.strictEqual(c(laptop).weightsVia, null);
    // variants follow the file part, so the folds and the variant suffixes keep working
    const v = M.withWeightsFile({ ...M.canonicalModel(other), key: 'local:qwen3.8-27b:q6-k-xl~nothink', display: 'Qwen3.8-27B Q6_K_XL (thinking off)' }, other);
    assert.strictEqual(v.key, 'local:qwen3.8-27b:q6-k-xl~file:73920218~nothink');
    assert.strictEqual(v.display, 'Qwen3.8-27B Q6_K_XL (thinking off, other file 73920218)');
    // a recorded fingerprint beats the path
    assert.strictEqual(M.withWeightsFile(M.canonicalModel(cur), cur, { id: 'sha:739202186fd9389b' }).key, 'local:qwen3.8-27b:q6-k-xl~file:73920218');
    // cloud and pathless rows untouched
    const cl = M.canonicalModel('claude-opus-5');
    assert.strictEqual(M.withWeightsFile(cl, '/x.gguf'), cl);
});
