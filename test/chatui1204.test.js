'use strict';
// Chat composer fixes (2026-12-04, Kyle in the lab manager chat): markdown tables render as tables; the thinking select
// lists what the chat's agent takes (Claude Code --effort levels, opencode's levels), not one list for every model.
const test = require('node:test');
const assert = require('node:assert');
const { parseHTML } = require('linkedom');

const load = () => import('../ui/occhat/index.js');
const TABLE = 'Results:\n\n| Lane | What ended | Result |\n|---|:---:|---:|\n| local-gpu | Qwen4 `xhigh` | **fail** 7/16 |\n| laptop-3060 | Inkling | pass 1/1 |\n\nTL;DR: done.';

test('a pipe table becomes a table: header cells, body rows, inline code and bold inside cells, alignment classes', async () => {
    const { miniMarkdown } = await load();
    const { document } = parseHTML(`<div id="x">${miniMarkdown(TABLE)}</div>`);
    const t = document.querySelector('table.oc-table');
    assert.ok(t, 'a table');
    assert.deepStrictEqual([...t.querySelectorAll('thead th')].map((th) => th.textContent), ['Lane', 'What ended', 'Result']);
    const rows = [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    assert.deepStrictEqual(rows, [['local-gpu', 'Qwen4 xhigh', 'fail 7/16'], ['laptop-3060', 'Inkling', 'pass 1/1']]);
    assert.ok(t.querySelector('tbody td code.oc-code'), 'inline code in a cell');
    assert.ok(t.querySelector('tbody td strong'), 'bold in a cell');
    assert.strictEqual(t.querySelector('thead th:nth-child(2)').getAttribute('class'), 'oc-ac');
    assert.strictEqual(t.querySelector('thead th:nth-child(3)').getAttribute('class'), 'oc-ar');
    const html = document.getElementById('x').innerHTML;
    assert.ok(!html.includes('|---'), 'no raw rule line left');
    assert.match(html, /^Results:/);
    assert.match(document.getElementById('x').textContent, /TL;DR: done\./);
});

test('table cells are escaped like any agent text: no markup gets through a cell', async () => {
    const { miniMarkdown } = await load();
    const evil = '| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | <script>alert(2)</script> |';
    const html = miniMarkdown(evil);
    assert.ok(!/<img|<script/i.test(html), html);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    const { document } = parseHTML(`<div>${html}</div>`);
    assert.strictEqual(document.querySelectorAll('img,script').length, 0);
});

test('not a table: pipes in prose, a rule with the wrong cell count, a table inside a code fence', async () => {
    const { miniMarkdown } = await load();
    assert.ok(!miniMarkdown('use a | b in the shell\nand more').includes('<table'));
    assert.ok(!miniMarkdown('| a | b |\n|---|\n| 1 | 2 |').includes('<table'), 'header 2 cells, rule 1');
    const fenced = miniMarkdown('```\n| a | b |\n|---|---|\n| 1 | 2 |\n```');
    assert.ok(!fenced.includes('<table') && fenced.includes('<pre class="oc-pre">'));
    // the old forms still work
    assert.strictEqual(miniMarkdown('a **b** `c`\nd'), 'a <strong>b</strong> <code class="oc-code">c</code><br>d');
});

test('ragged rows are padded / cut to the header; an escaped pipe stays in its cell', async () => {
    const { miniMarkdown } = await load();
    const { document } = parseHTML(`<div>${miniMarkdown('a | b | c\n--|--|--\n1 | 2\n1 | 2 | 3 | 4\nx \\| y | z | w')}</div>`);
    const rows = [...document.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    assert.deepStrictEqual(rows, [['1', '2', ''], ['1', '2', '3'], ['x | y', 'z', 'w']]);
});

test('thinking choices follow the agent: Claude Code effort levels, opencode levels, other agents their default, plain chat untouched', async () => {
    const { thinkingChoices, CLAUDE_EFFORTS } = await load();
    const c = thinkingChoices('claude');
    assert.deepStrictEqual(c.options.map((o) => o.value), ['', ...CLAUDE_EFFORTS]);
    assert.deepStrictEqual(CLAUDE_EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max'], 'lib/ccserve.js EFFORTS');
    assert.strictEqual(c.def, 'xhigh');
    assert.strictEqual(c.label, 'Effort');
    const o = thinkingChoices('opencode', ['default', 'xhigh', 'high', 'medium', 'low', 'off']);
    assert.deepStrictEqual(o.options.map((x) => x.value), ['', 'xhigh', 'high', 'medium', 'low', 'off']);
    assert.deepStrictEqual(o.options.map((x) => x.label), ['template default', 'on · xhigh', 'on · high', 'on · medium', 'on · low', 'off']);
    assert.strictEqual(o.def, 'xhigh');
    assert.deepStrictEqual(thinkingChoices('opencode').options.map((x) => x.value), ['', 'xhigh', 'high', 'medium', 'low', 'off'], 'before a chat config');
    assert.deepStrictEqual(thinkingChoices('agy').options.map((x) => x.value), ['', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepStrictEqual(thinkingChoices('other').options.map((x) => x.value), ['']);
    assert.strictEqual(thinkingChoices(null), null);
});

test('the thinking select follows the ccserve effort set exactly', () => {
    const src = require('fs').readFileSync(require('path').join(process.env.LMDASH_DIR || process.env.LLDASH_DIR || require('path').join(__dirname, '..'), 'lib', 'ccserve.js'), 'utf8');
    const m = src.match(/const EFFORTS = new Set\((\[[^\]]*\])\)/);
    assert.ok(m, 'EFFORTS in lib/ccserve.js');
    return load().then(({ CLAUDE_EFFORTS }) => assert.deepStrictEqual(JSON.parse(m[1].replace(/'/g, '"')), CLAUDE_EFFORTS));
});

test('agentBackend: the open chat\'s agent, else agent mode on a new chat (pinned lab = Claude), else a plain chat', async () => {
    const { agentBackend } = await load();
    const setup = { enabled: true, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'claude' }] };
    assert.strictEqual(agentBackend({ active: { chat: { backend: 'claude' } } }), 'claude');
    assert.strictEqual(agentBackend({ active: { chat: {} } }), 'opencode');
    assert.strictEqual(agentBackend({ mode: true, setup, settings: { labManager: true }, newChat: true }), 'claude');
    assert.strictEqual(agentBackend({ mode: true, setup, settings: {}, newChat: true }), 'opencode');
    assert.strictEqual(agentBackend({ mode: true, setup, settings: { backend: 'agy' }, newChat: true }), 'agy');
    assert.strictEqual(agentBackend({ mode: false, setup, settings: { labManager: true }, newChat: true }), null);
    assert.strictEqual(agentBackend({ mode: true, setup, settings: { labManager: true }, newChat: false }), null);
});
