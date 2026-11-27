// The home page's copy as a document (2026-10-07): pages/home.md in the posts repo, edited in the dashboard's post
// editor. This plugin's half: the editor saves it down the same path as a post (lib/postsrepo.js save -> the GitHub
// API -> fast-forward), and its round trip keeps the About page's addendum (read back with lib/postformat.js, the
// parser the public site uses too). How the site renders it is the site's test (its own repo since 2026-11-27).
// Nothing here talks to GitHub or runs git: postsrepo's two ways out (_io.ghApi, _io.run) are replaced.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
const postsDir = path.join(clone, 'posts');
const pagesDir = path.join(clone, 'pages');
const HOME = path.join(pagesDir, 'home.md');
fs.mkdirSync(postsDir); fs.mkdirSync(pagesDir);
process.env.POSTS_DIR = postsDir;
process.env.POSTS_CLONE = clone;
test.after(() => fs.rmSync(clone, { recursive: true, force: true }));
fs.writeFileSync(path.join(postsDir, 'live-post.md'), '---\ntitle: "Live one"\ndate: "2026-10-01"\nsummary: "s"\ndraft: false\n---\n\nbody\n');

const fmt = require('../lib/postformat');   // the format the site reads (parseHome)
const repo = require('../lib/postsrepo');

const DOC = '---\ntitle: "A new headline <b>&</b> more"\nkicker: "new kicker"\nupdatedAt: 1791400000000\n---\n\nFirst **paragraph** with [a link](/results).\n\nSecond paragraph.\n';
const setHome = (text) => { if (text == null) fs.rmSync(HOME, { force: true }); else fs.writeFileSync(HOME, text); };

function fakeIo({ pull = () => '', lsFiles = () => '', status = () => '', checkout = () => '' } = {}) {
    const calls = { gh: [], git: [] };
    repo._io.ghApi = async (args, input) => { calls.gh.push({ args, input: input ? JSON.parse(input) : null }); return args.includes('PUT') ? { commit: { sha: 'abcdef1234567890' } } : { sha: 'oldsha' }; };
    repo._io.run = async (cmd, args) => { calls.git.push([cmd, ...args].join(' ')); if (args.includes('pull')) return pull(calls); if (args.includes('ls-files')) return lsFiles(calls); if (args.includes('status')) return status(calls); if (args.includes('checkout')) return checkout(calls); return ''; };
    return calls;
}

test('home, save: the same path as a post -- one commit through the GitHub API to pages/home.md, then a fast-forward', async () => {
    const calls = fakeIo();
    const out = await repo.save({ page: 'home', title: '  New headline ', kicker: ' k \n k2 ', body: 'Intro **text**.\n', slug: 'ignored', draft: true });
    assert.deepStrictEqual(out, { ok: true, page: 'home', commit: 'abcdef1' });
    assert.deepStrictEqual(calls.gh.map((c) => c.args.join(' ')), [`repos/${repo.REPO}/contents/pages/home.md?ref=main`, `--method PUT repos/${repo.REPO}/contents/pages/home.md --input -`]);
    const put = calls.gh[1].input;
    assert.deepStrictEqual([put.message, put.branch, put.sha], ['Home page: New headline', 'main', 'oldsha']);
    const written = fmt.parseHome(Buffer.from(put.content, 'base64').toString('utf8'));
    assert.deepStrictEqual([written.title, written.kicker, written.body], ['New headline', 'k k2', 'Intro **text**.']);
    assert.deepStrictEqual(calls.git, [`git -C ${clone} pull --ff-only --quiet`]);
    // a post still goes where posts go
    const c2 = fakeIo();
    assert.deepStrictEqual(await repo.save({ title: 'A Post', body: 'x', draft: true }), { ok: true, slug: 'a-post', commit: 'abcdef1' });
    assert.strictEqual(c2.gh[1].args.join(' '), `--method PUT repos/${repo.REPO}/contents/posts/a-post.md --input -`);
    assert.strictEqual(c2.gh[1].input.message, 'Draft: A Post');
});


test('home, save: validation -- a headline and an intro are required, and only the home page is a page', async () => {
    const calls = fakeIo();
    await assert.rejects(repo.save({ page: 'home', title: ' ', body: 'x' }), /headline is required/);
    await assert.rejects(repo.save({ page: 'home', title: 'T', body: '  \n' }), /intro text is required/);
    await assert.rejects(repo.save({ page: 'about', title: 'T', body: 'x' }), /unknown page/);
    await assert.rejects(repo.save({ page: '../posts/x', title: 'T', body: 'x' }), /unknown page/);
    assert.deepStrictEqual(calls.gh, [], 'nothing was sent');
    const ok = fakeIo();
    await repo.save({ page: 'home', title: 'T', body: 'x' });           // no kicker: saved as an empty one
    assert.strictEqual(fmt.parseHome(Buffer.from(ok.gh[1].input.content, 'base64').toString('utf8')).kicker, '');
});


test('home, save: a local copy that was never committed does not block the fast-forward', async () => {
    // the document starts as a file written into the clone by hand; the first save commits the same path on GitHub
    setHome(DOC);
    let pulls = 0;
    let calls = fakeIo({ pull: () => { if (++pulls === 1) throw new Error('untracked working tree files would be overwritten by merge'); assert.ok(!fs.existsSync(HOME), 'set aside for the pull'); return ''; }, lsFiles: () => '' });
    assert.deepStrictEqual(await repo.save({ page: 'home', title: 'T', body: 'x' }), { ok: true, page: 'home', commit: 'abcdef1' });
    assert.deepStrictEqual(calls.git.map((c) => c.split(' ').slice(3).join(' ')), ['pull --ff-only --quiet', 'ls-files -- pages/home.md', 'pull --ff-only --quiet']);
    assert.deepStrictEqual(fs.readdirSync(pagesDir), [], 'the stale local copy is gone (a real pull has just written the committed one)');
    // a tracked file: the pull failed for another reason -- nothing is moved, the error is reported
    setHome(DOC);
    calls = fakeIo({ pull: () => { throw new Error('could not resolve host'); }, lsFiles: () => 'pages/home.md\n' });
    await assert.rejects(repo.save({ page: 'home', title: 'T', body: 'x' }), /saved to GitHub, but the local clone did not fast-forward: could not resolve host/);
    assert.strictEqual(fs.readFileSync(HOME, 'utf8'), DOC);
    // untracked, and the second pull fails too: the local copy is put back
    calls = fakeIo({ pull: () => { throw new Error('offline'); }, lsFiles: () => '' });
    await assert.rejects(repo.save({ page: 'home', title: 'T', body: 'x' }), /did not fast-forward: offline/);
    assert.strictEqual(fs.readFileSync(HOME, 'utf8'), DOC);
    assert.deepStrictEqual(fs.readdirSync(pagesDir), ['home.md']);
    setHome(null);
});


test('save: uncommitted edits to the saved tracked file do not block the fast-forward; they are kept in .draft-backups', async () => {
    // Kyle 2026-10-15: "error: Your local changes to the following files would be overwritten by merge: posts/what-this-is.md"
    setHome(DOC);
    let pulls = 0;
    let calls = fakeIo({ pull: () => { if (++pulls === 1) throw new Error('Your local changes to the following files would be overwritten by merge'); return ''; },
        lsFiles: () => 'pages/home.md\n', status: () => ' M pages/home.md\n', checkout: () => { fs.writeFileSync(HOME, 'committed'); return ''; } });
    assert.deepStrictEqual(await repo.save({ page: 'home', title: 'T', body: 'x' }), { ok: true, page: 'home', commit: 'abcdef1' });
    assert.deepStrictEqual(calls.git.map((c) => c.split(' ').slice(3).join(' ')),
        ['pull --ff-only --quiet', 'ls-files -- pages/home.md', 'status --porcelain -- pages/home.md', 'checkout -- pages/home.md', 'pull --ff-only --quiet']);
    const bdirs = fs.readdirSync(clone).filter((f) => f.startsWith('.draft-backups-'));
    assert.strictEqual(bdirs.length, 1);
    const kept = fs.readdirSync(path.join(clone, bdirs[0]));
    assert.strictEqual(kept.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(clone, bdirs[0], kept[0]), 'utf8'), DOC, 'the local edits are kept');
    // the second pull fails too: the local edits are put back in place
    setHome(DOC);
    calls = fakeIo({ pull: () => { throw new Error('offline'); }, lsFiles: () => 'pages/home.md\n', status: () => ' M pages/home.md\n', checkout: () => { fs.writeFileSync(HOME, 'committed'); return ''; } });
    await assert.rejects(repo.save({ page: 'home', title: 'T', body: 'x' }), /did not fast-forward: offline/);
    assert.strictEqual(fs.readFileSync(HOME, 'utf8'), DOC);
    fs.rmSync(path.join(clone, bdirs[0]), { recursive: true, force: true });
    setHome(null);
});


test('home addendum: the editor round trip keeps it -- getHome hands the editor the whole document, so a save writes the marker and the addendum back', async () => {
    const text = '---\ntitle: "T"\nkicker: "k"\nupdatedAt: 5\n---\n\nThe intro.\n\n<!-- addendum -->\n\nHow the rig got here.\n\n| Since | Setup |\n|---|---|\n| Jul | two laptops |\n';
    setHome(text);
    const ed = await repo.getHome();
    assert.match(ed.body, /^The intro\.\n\n<!-- addendum -->\n\nHow the rig got here\./);
    assert.match(ed.body, /\| Jul \| two laptops \|$/);
    const back = fmt.parseHome(repo.serializeHome({ title: ed.title, kicker: ed.kicker, body: ed.body }));
    assert.strictEqual(back.body, 'The intro.');
    assert.strictEqual(back.addendum, 'How the rig got here.\n\n| Since | Setup |\n|---|---|\n| Jul | two laptops |');
    // no marker: the editor gets the intro exactly as before
    setHome('---\ntitle: "T"\n---\n\nJust an intro.\n');
    assert.strictEqual((await repo.getHome()).body, 'Just an intro.');
    setHome(null);
});

