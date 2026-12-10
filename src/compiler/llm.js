'use strict';
/**
 * Optional LLM fallback for rule texts the deterministic parser is not sure about.
 * Keys are read from the environment only and are never logged.
 *
 *   POLLINATIONS_API_KEY  enables Pollinations (OpenAI-compatible, gen.pollinations.ai)   [preferred]
 *   POLLINATIONS_MODEL    default inception/mercury-3 (141/141 on our suites, p50 4.2 s; see scripts/llm-bench.js)
 *   GEMINI_API_KEY        enables Google Gemini (used if no Pollinations key)
 *   GEMINI_MODEL          default "gemini-2.5-flash"
 *   LLM_TIMEOUT_MS        default 12000. Compilation runs in the background; an event waits for it at most
 *                         COMPILE_WAIT_MS (engine) and otherwise uses the parser's reading until the LLM answers.
 *   POLLINATIONS_FALLBACK_MODEL  default google/gemini-4-hydrogen (45/45, other upstream); '' disables
 *   LLM_HEDGE_MS          default 4500: start the fallback if the primary has not answered by then
 */
const { FEATURES, BUILTINS } = require('../features');

const POLL_KEY = process.env.POLLINATIONS_API_KEY || '';
const GEM_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const PROVIDER = POLL_KEY ? 'pollinations' : GEM_KEY ? 'gemini' : 'none';
let MODEL = PROVIDER === 'pollinations' ? (process.env.POLLINATIONS_MODEL || 'inception/mercury-3')
  : (process.env.GEMINI_MODEL || 'gemini-2.5-flash');
const TIMEOUT = +(process.env.LLM_TIMEOUT_MS || 12000);
// fail-over model on another upstream: started at once if the primary errors, or after HEDGE_MS if it is slow
const FALLBACK = PROVIDER === 'pollinations' ? (process.env.POLLINATIONS_FALLBACK_MODEL ?? 'google/gemini-4-hydrogen') : '';
const HEDGE_MS = +(process.env.LLM_HEDGE_MS || 4500);

const EVENT_FIELDS = [
  'event.type', 'event.amount', 'event.account_id', 'event.customer.id', 'event.customer.segment', 'event.customer.age_band',
  'event.customer.account_age_days', 'event.customer.last_active_days', 'event.customer.avg_monthly_out', 'event.customer.home_geo',
  'event.geo', 'event.device_id', 'event.rail', 'event.memo', 'event.counterparty.account_id', 'event.counterparty.bank',
  'event.counterparty.name', 'event.counterparty.first_seen', 'event.agent_id', 'event.card_id', 'event.merchant.id',
  'event.merchant.category', 'event.merchant.country', 'event.entry_mode', 'event.biller_category', 'event.source',
  'event.source_country', 'event.success', 'event.old_device_id', 'event.new_device_id', 'event.method',
  'event.beneficiary.account_id', 'event.beneficiary.bank', 'event.beneficiary.name', 'event.ref_seq', 'event.verdict',
];

function featureDoc() {
  const kindName = { TRANSFER: 'transfers', MFS_CASHOUT: 'MFS cash-outs', CARD_TXN: 'card payments', BILL_PAY: 'bill payments', LOGIN: 'logins',
    SIM_SWAP: 'SIM swaps', DEVICE_CHANGE: 'device changes', PASSWORD_RESET: 'password resets' };
  const keyName = { account: 'same account', customer: 'same customer', card: 'same card', device: 'same device', payee: 'same payee account' };
  const flt = { failed: 'login failed', succeeded: 'login succeeded', amount_gte_10000: 'amount >= 10000', amount_lte_100: 'amount <= 100', new_payee: 'payee first_seen null' };
  return Object.values(FEATURES).map((f) => {
    const what = f.measure === 'since' ? 'whole minutes since the latest earlier'
      : f.measure === 'last' ? `${f.field} of the latest earlier`
        : f.measure === 'distinct' ? `number of different ${f.field} among earlier`
          : f.measure === 'count' ? 'number of earlier' : `${f.measure} of amount over earlier`;
    return `${f.name}: ${what} ${f.kinds.map((k) => kindName[k]).join('/')} of the ${keyName[f.key]}`
      + (f.filter ? ` where ${flt[f.filter]}` : '') + (f.window ? ` in the ${f.window} minutes before this event` : '')
      + (f.window ? (f.inc ? ' (current event ALSO counts)' : ' (current event does not count)') : '');
  }).join('\n');
}

const SYSTEM = `You translate one bank fraud rule, spoken in English, into an exact JSON rule. Output ONLY JSON:
{"when": condition, "then": {"decision": "APPROVE"|"HOLD"|"DECLINE", "reason": "ACCOUNT_TAKEOVER"|"MULE_ACTIVITY"|"SOCIAL_ENGINEERING_SCAM"|"CARD_TESTING"|"DORMANT_REACTIVATION"|"NONE", "freeze": boolean}, "stop": boolean}
condition = {"fact": keyword, "op": op, "value": v} | {"all": [condition...]} | {"any": [condition...]} | {"not": condition}
ops: eq, neq ("is not equal to", "is something other than"), gt ("more than X"), gte ("X or more", "at least X"), lt ("less than X"), lte ("X or less", "no more than X"), in ("is one of"), not_in ("is none of"), contains_any ("contains any of these, ignoring case"), is_missing ("is missing or null", value null).
"it is not the case that ..." = not over the whole group it covers. "both..and", "all of these", "N things" = all. "either..or", "any one of these" = any.
Values: numbers as JSON numbers, quoted text exactly as quoted (keep case), true/false/null. "the number 1" is the number 1; "the string "7000"" is the string "7000".
Plain-word enums: rails NPSB/BEFTN/RTGS/INTERNAL; segments STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL; age bands "18-25","26-35","36-45","46-59","60+" ("aged 60 or more" = event.customer.age_band eq "60+"); entry modes ONLINE/POS; event types TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, LOGIN, ...
Outcome: approve/hold/decline; reasons "as an account takeover", "as mule activity", "as a social engineering scam", "as card testing", "as a dormant reactivation", "with no fraud reason" (NONE). freeze true only if "freeze the account" is said. stop true if "don't check any further rules", false if "keep checking the rest".
Keywords you may use (nothing else):
EVENT FIELDS: ${EVENT_FIELDS.join(', ')}
BUILT-INS: account.balance (available balance before this event), txn.hour (Dhaka hour 0-23), txn.geo_is_home (geo equals customer's home city, boolean), txn.amount_pct_of_monthly_avg (amount*100/avg monthly out), counterparty.is_new (transfer to a payee never paid before, boolean), counterparty.first_seen_days (days since first paid this payee), counterparty.confirmed_fraud (payee confirmed fraudster, boolean), counterparty.mins_since_beneficiary_add (minutes since this payee was added as beneficiary)
FEATURES:
"Outgoing payments" always means transfers, MFS cash-outs, card payments and bill payments together.
If the text mentions something the table does not define (a risk score, a window or kind combination not listed above), use the fact "undefined.<short_name>" for that leaf. Never pick the nearest feature: windows and counted kinds must match exactly.
Example: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest." ->
{"when":{"all":[{"fact":"f.failed_logins_45m","op":"gte","value":2},{"fact":"f.mins_since_sim_swap","op":"lte","value":60}]},"then":{"decision":"HOLD","reason":"ACCOUNT_TAKEOVER","freeze":false},"stop":false}`;

let PROMPT = null;
function prompt() {
  if (!PROMPT) PROMPT = SYSTEM.replace('FEATURES:\n', 'FEATURES:\n' + featureDoc() + '\n');
  return PROMPT;
}

const enabled = () => PROVIDER !== 'none';

const VALID_OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
function validCond(c, depth = 0) {
  if (!c || typeof c !== 'object' || depth > 8) return false;
  if (Array.isArray(c.all)) return c.all.every((x) => validCond(x, depth + 1));
  if (Array.isArray(c.any)) return c.any.every((x) => validCond(x, depth + 1));
  if (c.not !== undefined) return validCond(c.not, depth + 1);
  if (typeof c.fact !== 'string' || !VALID_OPS.has(c.op)) return false;
  const known = c.fact.startsWith('event.') ? EVENT_FIELDS.includes(c.fact) || true
    : BUILTINS.has(c.fact) || Object.prototype.hasOwnProperty.call(FEATURES, c.fact) || c.fact.startsWith('undefined.');
  return known;
}

async function callGemini(text, signal) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: prompt() }] },
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' },
  };
  if (/2\.5-flash/.test(MODEL)) body.generationConfig.thinkingConfig = { thinkingBudget: +(process.env.GEMINI_THINKING || 0) };
  const res = await fetch(url, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': GEM_KEY }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  const j = await res.json();
  const c = j && j.candidates && j.candidates[0];
  return c && c.content && c.content.parts ? c.content.parts.map((p) => p.text || '').join('') : '';
}

async function callPollinations(text, signal, model, seed) {
  const body = {
    model: model || MODEL,
    seed,
    messages: [{ role: 'system', content: prompt() }, { role: 'user', content: text }],
  };
  if (!/^anthropic\/|^meta\/muse/.test(body.model)) body.response_format = { type: 'json_object' };
  if (process.env.POLLINATIONS_REASONING) body.reasoning_effort = process.env.POLLINATIONS_REASONING;
  const res = await fetch('https://gen.pollinations.ai/v1/chat/completions', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${POLL_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  const j = await res.json();
  return j && j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content || '' : '';
}

function extractJson(out) {
  const t = String(out).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch (_) { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  return a >= 0 && b > a ? JSON.parse(t.slice(a, b + 1)) : null;
}

function toRule(out) {
  const r = extractJson(out);
  if (!r || !validCond(r.when) || !r.then || !['APPROVE', 'HOLD', 'DECLINE'].includes(r.then.decision)) return null;
  return {
    when: r.when,
    then: { decision: r.then.decision, reason: typeof r.then.reason === 'string' ? r.then.reason : 'NONE', freeze: r.then.decision === 'DECLINE' && r.then.freeze === true },
    stop: r.stop === true,
  };
}

/** opts: { model, timeoutMs, fallback } (the benchmark passes fallback: '' to test one model) */
async function llmCompile(text, opts = {}) {
  if (PROVIDER === 'none') return null;
  const model = opts.model || MODEL;
  const fallback = opts.fallback !== undefined ? opts.fallback : FALLBACK;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || TIMEOUT);
  const one = async (m) => {
    let out = '';
    try {
      out = PROVIDER === 'pollinations' ? await callPollinations(text, ctrl.signal, m, 7) : await callGemini(text, ctrl.signal);
      const r = toRule(out);
      if (!r) console.error(`llm ${PROVIDER}/${m}: invalid rule JSON: ${String(out).slice(0, 300)}`);
      return r;
    } catch (e) {
      if (!(ctrl.signal.aborted && ctrl.signal.reason === 'done')) {
        console.error(`llm ${PROVIDER}/${m}: ${e && e.name === 'AbortError' ? 'timeout' : (e && e.message)}`);
      }
      return null;
    }
  };
  let hedgeTimer;
  try {
    return await new Promise((resolve) => {
      let running = 0, fbStarted = !fallback, done = false;
      const finish = (x) => { if (!done) { done = true; resolve(x); } };
      const launch = (m) => {
        running++;
        one(m).then((x) => {
          running--;
          if (x) finish(x);
          else if (!fbStarted) { fbStarted = true; launch(fallback); }
          else if (running === 0) finish(null);
        });
      };
      launch(model);
      if (fallback) hedgeTimer = setTimeout(() => { if (!fbStarted && !done) { fbStarted = true; launch(fallback); } }, HEDGE_MS);
    });
  } finally {
    clearTimeout(timer);
    clearTimeout(hedgeTimer);
    ctrl.abort('done'); // cancel whatever is still running
  }
}

module.exports = { llmCompile, enabled, get MODEL() { return MODEL; }, PROVIDER };
