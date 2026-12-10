'use strict';
/**
 * Optional LLM fallback (Google Gemini) for rule texts the deterministic parser is not sure about.
 * Enabled only when GEMINI_API_KEY is set. Never logs the key.
 *
 *   GEMINI_API_KEY   required to enable
 *   GEMINI_MODEL     default "gemini-2.5-flash"
 *   LLM_TIMEOUT_MS   default 5000 (a ruleset must be answered within 8 s)
 */
const { FEATURES, BUILTINS } = require('../features');

const KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const TIMEOUT = +(process.env.LLM_TIMEOUT_MS || 5000);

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

const enabled = () => !!KEY;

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

async function llmCompile(text) {
  if (!KEY) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: prompt() }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    };
    if (/2\.5-flash/.test(MODEL)) body.generationConfig.thinkingConfig = { thinkingBudget: +(process.env.GEMINI_THINKING || 0) };
    const res = await fetch(url, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.text()).slice(0, 300); } catch (_) { /* ignore */ }
      console.error(`gemini ${MODEL} HTTP ${res.status}: ${msg}`);
      return null;
    }
    const j = await res.json();
    const out = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts
      && j.candidates[0].content.parts.map((p) => p.text || '').join('');
    if (!out) return null;
    const r = JSON.parse(out.replace(/^```(?:json)?|```$/g, '').trim());
    if (!r || !validCond(r.when) || !r.then || !['APPROVE', 'HOLD', 'DECLINE'].includes(r.then.decision)) {
      console.error(`gemini ${MODEL}: invalid rule JSON: ${String(out).slice(0, 300)}`);
      return null;
    }
    return {
      when: r.when,
      then: { decision: r.then.decision, reason: typeof r.then.reason === 'string' ? r.then.reason : 'NONE', freeze: r.then.decision === 'DECLINE' && r.then.freeze === true },
      stop: r.stop === true,
    };
  } catch (e) {
    console.error(`gemini ${MODEL}: ${e && e.name === 'AbortError' ? 'timeout' : (e && e.message)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { llmCompile, enabled, MODEL };
