// The blog editor's serialization (lib/postsrepo.js) read back by the parser the public site reads posts with
// (lib/postformat.js, shared with the site since it left this plugin, 2026-11-27). The site's own checks -- drafts never
// leave its server -- are in its repo.
const test = require('node:test');
const assert = require('node:assert');
const fmt = require('../lib/postformat');
const { serialize } = require('../lib/postsrepo');

test('editor serialization round-trips through the public parser', () => {
    const text = serialize({ title: 'He said "hi": ok', date: '2026-10-02', tags: ['x', 'y z'], summary: 'one: line', draft: false, body: 'Body\n\n- a' });
    const { data, body } = fmt.parseFrontMatter(text);
    assert.strictEqual(data.title, 'He said "hi": ok');
    assert.deepStrictEqual(data.tags, ['x', 'y z']);
    assert.strictEqual(data.summary, 'one: line');
    assert.strictEqual(data.draft, false);
    assert.strictEqual(body.trim(), 'Body\n\n- a');
});
