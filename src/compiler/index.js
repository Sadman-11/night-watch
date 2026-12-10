'use strict';
/**
 * Ruleset compilation: deterministic parser first; the LLM only for texts it is unsure about.
 *
 *  COMPILER_MODE = hybrid (default) | deterministic | llm
 *
 * A rule text always compiles to *something* (never a 422): a 422 fails the ACK check and keeps
 * the previous ruleset, which is strictly worse than running our best reading of the new one.
 * Results are cached by exact text, across sessions.
 */
const { parseRule } = require('./parser');
const llm = require('./llm');

const MODE = (process.env.COMPILER_MODE || 'hybrid').toLowerCase();
const LOG = process.env.LOG_COMPILE !== '0';
const cache = new Map(); // text -> { when, then, stop, source, issues }

const inflight = new Map(); // text -> Promise (several nights with the same text share one LLM call)

function compileText(text) {
  if (cache.has(text)) return Promise.resolve(cache.get(text));
  if (inflight.has(text)) return inflight.get(text);
  const p = compileTextUncached(text).finally(() => inflight.delete(text));
  inflight.set(text, p);
  return p;
}

/** parser-only reading, synchronous; used when an LLM answer would come too late */
function quickText(text) {
  const c = cache.get(text);
  if (c) return c;
  const det = parseRule(text);
  return { when: det.when, then: det.then, stop: det.stop, source: 'parser', confident: det.confident };
}

async function compileTextUncached(text) {
  const det = parseRule(text);
  let out = { when: det.when, then: det.then, stop: det.stop, source: 'parser', confident: det.confident, issues: det.issues };
  const useLlm = llm.enabled() && (MODE === 'llm' || (MODE === 'hybrid' && !det.confident));
  if (useLlm) {
    const r = await llm.llmCompile(text);
    if (r) out = { when: r.when, then: r.then, stop: r.stop, source: 'llm', confident: true, issues: det.issues, parser: { when: det.when, then: det.then, stop: det.stop } };
  }
  if (LOG && (!out.confident || out.source === 'llm')) {
    console.log(JSON.stringify({ compile: out.source, confident: out.confident, issues: det.issues, text: text.slice(0, 300) }));
  }
  // cache confident results; retry the LLM next time for unsure ones
  if (out.confident || !llm.enabled()) cache.set(text, out);
  return out;
}

/**
 * rs: { version, default, rules:[{id, priority, enabled, text}] }
 * -> { ok, rules:[{id, priority, enabled, when, then, stop, source}], diag }
 */
async function compileRuleset(rs) {
  try {
    const rules = Array.isArray(rs && rs.rules) ? rs.rules : [];
    const compiled = await Promise.all(rules.map(async (r) => {
      const base = { id: String(r.id), priority: typeof r.priority === 'number' ? r.priority : 0, enabled: r.enabled === true };
      if (!base.enabled) return Object.assign(base, { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false, source: 'disabled' });
      const c = await compileText(typeof r.text === 'string' ? r.text : '');
      return Object.assign(base, { when: c.when, then: c.then, stop: c.stop, source: c.source, confident: c.confident });
    }));
    return { ok: true, rules: compiled, diag: compiled.map((c) => ({ id: c.id, source: c.source, confident: c.confident, when: c.when, then: c.then, stop: c.stop })) };
  } catch (e) {
    console.error('compile failed', e);
    return { ok: false, rules: [], diag: String(e && e.message) };
  }
}

function quickRuleset(rs) {
  const rules = Array.isArray(rs && rs.rules) ? rs.rules : [];
  return {
    ok: true,
    rules: rules.map((r) => {
      const base = { id: String(r.id), priority: typeof r.priority === 'number' ? r.priority : 0, enabled: r.enabled === true };
      if (!base.enabled) return Object.assign(base, { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false, source: 'disabled' });
      const c = quickText(typeof r.text === 'string' ? r.text : '');
      return Object.assign(base, { when: c.when, then: c.then, stop: c.stop, source: c.source, confident: c.confident });
    }),
  };
}

module.exports = { compileRuleset, quickRuleset, compileText, parseRule };
