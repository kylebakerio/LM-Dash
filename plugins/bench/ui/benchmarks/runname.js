// A run's name, as people read it (2026-11-29, the redesign: "Run names become chips"). A queue item's label is a slug
// built for the database -- official-v1-avalon3f0b-fn-iq3ks-262k-kvq8-rocm1-rocm102-plain-l2-pass3-clubapp-... -- and the
// Queue, Live and Runs showed it as is. This reads what the item actually runs (its launch command, runner, model and
// env) and gives the model's name, a few short chips (quant, context, prompt level, the task or how many) and the
// experiment's tag (the label's first word: official-v1, v42pilot, floor ...). The label itself stays on hover.
//
// describeRun(item) -> { model, chips: [string], tag, title }      item: a /api/queue row (label, runner, model, launch_cmd,
//                                                                    env, tasks, resolved_tasks, kind, shell_cmd)
// Pure (no DOM): tested in plugins/bench/test/runname.test.js.

const QUANT = /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[0-9A-Z]+)*|IQ\d[A-Z]*|PTQ\d_\d|F16|BF16|FP8|MXFP4[\w]*|Q\d+K[A-Z]*|\d+(?:\.\d+)?bpw))(?=$|[-_.])/i;

function tokens(cmd) {
    return (String(cmd || '').match(/'[^']*'|"[^"]*"|\S+/g) || []).map((t) => t.replace(/^['"]|['"]$/g, ''));
}
function flag(argv, names) {
    let v = null;
    for (let i = 0; i < argv.length - 1; i++) if (names.includes(argv[i])) v = argv[i + 1];
    return v;
}
const base = (p) => String(p || '').replace(/\\/g, '/').split('/').pop();

/** A context size in words, the one rule (ui/shared/ctxlabel.js, read from the page's globals): 262144 -> "256k" */
export function ctxShort(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return null;
    const C = globalThis.CtxLabel;
    return C && C.ctxLabel ? C.ctxLabel(v) || null : String(v);
}

/** A gguf file or a weights folder -> { model, quant }: "Qwen3.8-27B-UD-Q4_K_XL.gguf" -> { "Qwen3.8-27B", "UD-Q4_K_XL" }. */
export function splitWeights(name) {
    let b = base(name).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').replace(/-mtp$/i, '');
    const m = QUANT.exec(b);
    if (!m) return { model: b || null, quant: null };
    const quant = m[1].toUpperCase().replace(/BPW$/, 'bpw');
    const model = (b.slice(0, m.index) + b.slice(m.index + m[0].length)).replace(/[-_.]+$/, '').replace(/^[-_.]+/, '');
    return model ? { model, quant } : { model: b, quant: null };   // all of it read as a quant: it is the name
}

/** "claude-fable-5-2" -> "Claude Fable 5.2"; "gemini-4-carbon" -> "Gemini 4 Carbon" */
export function cloudName(id) {
    const s = String(id || '');
    if (!s) return null;
    return s.split('-').reduce((out, w, i, all) => {
        const prevNum = i > 0 && /^\d+$/.test(all[i - 1]);
        if (/^\d+$/.test(w) && prevNum) return out + '.' + w;            // 5-2 -> 5.2
        return out + (i ? ' ' : '') + (/^\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1));
    }, '');
}

/** The experiment's word at the front of a label: official-v1, v42pilot, floor, hard25 ... (null when it is not one). */
export function labelTag(label) {
    const s = String(label || '');
    const m = /^(official-v\d+|[a-z]+\d*[a-z]*\d*)(?=-)/i.exec(s);
    if (!m) return null;
    const t = m[1];
    if (/^(qwen|gemma|claude|gemini|glm|inkling|bonsai|ornith|deepseek|llama|mistral|phi|local|laptop)/i.test(t)) return null;   // a model, not a tag
    return t;
}

/** How a label's tag reads on the page (display only; the tag itself, the label and the notes are as they were). "floor" is the planner's
 *  fill-in: a run it starts by itself so a card is not idle (Kyle 12-10: the word meant nothing on the page). */
const TAG_WORDS = { floor: { text: 'fill-in', title: "started automatically so the card isn't idle; real runs take priority" } };
export const tagText = (tag) => (TAG_WORDS[tag] ? TAG_WORDS[tag].text : tag);
export const tagTitle = (tag) => (TAG_WORDS[tag] ? TAG_WORDS[tag].title : '');

export function describeRun(it) {
    const out = { model: null, chips: [], tag: labelTag(it && it.label), title: (it && it.label) || '' };
    if (!it) return out;
    const env = it.env || {};
    if (it.kind === 'wait') { out.model = 'wait'; return out; }
    if (it.kind === 'shell') { out.model = 'shell'; out.chips.push(String(it.shell_cmd || '').split(/\s+/)[0].split('/').pop() || 'cmd'); return out; }
    const argv = tokens(it.launch_cmd);
    const cmd = argv.join(' ');
    let quant = null;
    if (!argv.length && it.model) {
        // a cloud runner: its model id, effort and scaffold
        out.model = cloudName(it.model);
        if (env.CODEBENCH_CLAUDE_EFFORT) out.chips.push(env.CODEBENCH_CLAUDE_EFFORT);
        const sc = env.CODEBENCH_CLAUDE_SCAFFOLD;
        if (sc && sc !== 'solo') { const adv = /advisor:([\w.-]+)/.exec(sc); out.chips.push(adv ? `+ advisor ${cloudName(adv[1]).replace(/^Claude /, '')}` : sc); }
    } else if (/hipfire_shim\.py/.test(cmd)) {
        // hipfire: the tag names the model ("qwen3.8:27b-mq4-xts")
        const tag = flag(argv, ['--tag']) || base(flag(argv, ['-m', '--model']));
        const [fam, rest] = String(tag).split(':');
        const q = /(?:^|-)(mq\d[\w-]*)$/i.exec(rest || '');
        out.model = `${fam ? fam.replace(/^qwen/i, 'Qwen') : 'model'}${rest ? '-' + rest.replace(/(?:^|-)mq\d[\w-]*$/i, '').toUpperCase() : ''} (hipfire)`;
        quant = q ? q[1] : null;
    } else if (/queue-serve\.sh/.test(cmd)) {
        // Strata / Maya: the config file names the weights and the engine
        const conf = base(argv[1] || '').replace(/\.json$/i, '');
        const engine = /maya/i.test(cmd) ? 'Maya' : /EXL3/i.test(cmd) ? 'Strata EXL3' : /rdna3/i.test(cmd) ? 'Strata fork' : 'Strata';
        if (/maya-s24/i.test(conf)) out.model = 'GLM-5.3-Flash Maya-S24';
        else if (/exl3-([\d.]+)bpw/i.test(conf)) { out.model = 'Flash-Next EXL3'; quant = /exl3-([\d.]+)bpw/i.exec(conf)[1] + 'bpw'; }
        else { const q = QUANT.exec(conf.replace(/^strata-(?:rdna3tp-)?/i, '').replace(/_/g, '_')); out.model = 'Flash-Next GSQ-RCO'; quant = q ? q[1].toUpperCase() : null; }
        out.chips.push(engine);
        const ctx = /-(\d+)k-/.exec(conf);
        if (ctx) out.chips.push(`${ctx[1]}k`);
    } else {
        const m = flag(argv, ['-m', '--model']);
        if (m && !m.startsWith('$')) { const w = splitWeights(m); out.model = w.model; quant = w.quant; }
        else if (m) out.model = m.replace(/^\$/, '');
        else out.model = it.model || null;
    }
    if (quant) out.chips.unshift(quant);
    const ctx = ctxShort(flag(argv, ['-c', '--ctx-size', '--max-context']));
    if (ctx && !out.chips.includes(ctx)) out.chips.push(ctx);
    if (env.CODEBENCH_PROMPT_LEVEL) out.chips.push(env.CODEBENCH_PROMPT_LEVEL);
    // the system prompt and task driver variant, as the official board names it: "v1.3 + 4.3-2"; the candidate keys by their released
    // names (2026-12-08: prompt cand-1201b2 = v1.3b, driver cand-1203b4 = 4.4's build, shown "4.4 (B4)"; driver cand-1201b2 is B2, as it is)
    const SP_ALIAS = { 'cand-1201b2': 'v1.3b' }, TD_ALIAS = { 'cand-1203b4': '4.4 (B4)' };
    const sp = env.CODEBENCH_SYSPROMPT, td = env.CODEBENCH_TASK_DRIVER;
    if (sp || td) out.chips.push([sp ? (SP_ALIAS[sp] || 'v' + sp.replace(/^v/, '').replace(/-/g, '.')) : '', td ? (TD_ALIAS[td] || td.replace(/^v/, '')) : ''].filter(Boolean).join(' + '));
    const tasks = it.resolved_tasks || it.tasks;
    if (Array.isArray(tasks) && tasks.length) out.chips.push(tasks.length === 1 ? tasks[0] : `${tasks.length} tasks`);
    if (!out.model) out.model = it.label || `#${it.id}`;
    return out;
}
