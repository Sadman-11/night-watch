'use strict';
/**
 * Deterministic compiler: the desk's spoken English -> compiled rule.
 *
 * It relies on the conventions of Rule Language §1.7 (numbers in digits, quoted open text,
 * fixed comparator phrases, fixed group phrases, fixed outcome words) and links each leaf
 * to a keyword by its *attributes* (what is measured, which event kinds, which key, which
 * window, which filter, whether the current event counts). A combination that is not in
 * the keyword table compiles to an undefined fact (always missing), exactly as §1.6.5 says.
 *
 * parseRule(text) -> { when, then: {decision, reason, freeze}, stop, confident, issues[] }
 */
const { FEATURES } = require('../features');

// ---- fact types, for a sanity check on each compiled leaf
const BOOL_FACTS = new Set(['counterparty.is_new', 'counterparty.confirmed_fraud', 'txn.geo_is_home']);
const NUM_FACTS = new Set(['account.balance', 'txn.hour', 'txn.amount_pct_of_monthly_avg', 'counterparty.first_seen_days',
  'counterparty.mins_since_beneficiary_add', 'event.amount', 'event.customer.account_age_days', 'event.customer.last_active_days',
  'event.customer.avg_monthly_out']);
const NUM_MEASURES = new Set(['count', 'distinct', 'sum', 'max', 'since']);
function factKind(fact) {
  if (BOOL_FACTS.has(fact)) return 'bool';
  if (NUM_FACTS.has(fact)) return 'num';
  const f = require('../features').FEATURES[fact];
  if (f && NUM_MEASURES.has(f.measure)) return 'num';
  return null; // strings, event fields, 'last' features, undefined.*: not checked
}
function typeFits(fact, op, value) {
  const k = factKind(fact);
  if (!k || op === 'is_missing') return true;
  const vals = Array.isArray(value) ? value : [value];
  if (k === 'bool') return (op === 'eq' || op === 'neq') && typeof value === 'boolean';
  if (op === 'contains_any') return false;
  return vals.every((v) => typeof v === 'number');
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const KIND_LETTER = { TRANSFER: 't', MFS_CASHOUT: 'm', CARD_TXN: 'c', BILL_PAY: 'b', LOGIN: 'l' };
const LETTER_KIND = { t: 'TRANSFER', m: 'MFS_CASHOUT', c: 'CARD_TXN', b: 'BILL_PAY', l: 'LOGIN' };
const KIND_ORDER = 'tmcbl';

const K_ALT = "(?:a |an |the )?(transfers?|(?:mfs )?cash[- ]?outs?|card payments?|bill payments?|log[- ]?ins?)";
const KIND_LIST_RE = new RegExp(`${K_ALT}((?:\\s*,\\s*(?:or |and )?${K_ALT}|\\s+(?:or|and)\\s+${K_ALT})+)`, 'g');

function kindOfWord(w) {
  if (/^transfers?$/.test(w)) return 't';
  if (/cash/.test(w)) return 'm';
  if (/^card/.test(w)) return 'c';
  if (/^bill/.test(w)) return 'b';
  if (/^log/.test(w)) return 'l';
  return null;
}

function setEq(a, b) { if (a.size !== b.size) return false; for (const x of a) if (!b.has(x)) return false; return true; }

// ---------------------------------------------------------------------------
// Stage 1: normalisation and masking
// ---------------------------------------------------------------------------
function normalise(text) {
  let s = String(text)
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/ /g, ' ');
  const quotes = [];
  s = s.replace(/"([^"]*)"/g, (_, q) => ` qq${quotes.push(q) - 1}qq `);
  s = s.toLowerCase()
    .replace(/[—–]/g, ', ')
    .replace(/\s*;\s*/g, ', ')
    .replace(/\s+/g, ' ');
  return { s, quotes };
}

function protect(s) {
  // phrases whose "or"/"and" are not connectives
  s = s.replace(/\(?\s*both ends(?: of the window)?(?: are)? included\s*\)?/g, ' ');
  s = s.replace(/\bis missing or (?:is )?null\b/g, ' is_missing ');
  s = s.replace(/\bmissing or null\b/g, ' is_missing ');
  s = s.replace(/\bor (more|less|fewer|greater|higher|lower|later|earlier|above|below)\b/g, 'or_$1');
  s = s.replace(/\bup to and including\b/g, 'up_to_and_including');
  const INC = '(?:this|the current)(?: one| event| payment| transfer| cash-?out| card payment| bill payment| transaction)?(?: too| as well| itself)?';
  s = s.replace(new RegExp(`,\\s*(not counting|excluding|without counting|not including|leaving out)\\s+${INC}\\s*,`, 'g'), ' excl_cur ');
  s = s.replace(new RegExp(`,?\\s*\\b(not counting|excluding|without counting|not including|leaving out)\\s+${INC}\\b`, 'g'), ' excl_cur ');
  s = s.replace(new RegExp(`,\\s*(including|counting|together with|along with|plus|as well as|and also)\\s+${INC}\\s*,`, 'g'), ' incl_cur ');
  s = s.replace(new RegExp(`,?\\s*\\b(including|counting|together with|along with|plus|as well as)\\s+${INC}\\b`, 'g'), ' incl_cur ');
  // a window/scope qualifier set off by commas inside one aggregate clause:
  // "the sum of transfers to new payees, from the same account in the 90 minutes before this one, is 40000 or more"
  const AGG = /\b(?:sum|total|count|number|how many|amounts?|transfers|payments|cash-?outs|logins|attempts|kinds_[a-z]+)\b/;
  const CMPV = '(?:is|are|was|were|comes? to|adds? up to|reach(?:es)?|totals?|exceeds?|amounts? to|goes? (?:over|above|past))\\b';
  s = s.replace(new RegExp(`,\\s*((?:from|on|in|within|over|during|across|for|out of)\\s[^,]{0,120}?)\\s*,\\s*(?=${CMPV})`, 'g'), (m, q, off, all) => {
    const before = all.slice(0, off).split(',').pop();
    return AGG.test(before) ? ` ${q} ` : m;
  });
  s = s.replace(new RegExp(`,\\s*((?:from|on|in|within|over|during)\\s[^,]{0,120}?\\b(?:minutes?|hours?|before this one)\\b[^,]{0,40}?)\\s+(?=${CMPV})`, 'g'), (m, q, off, all) => {
    const before = all.slice(0, off).split(',').pop();
    return AGG.test(before) ? ` ${q} ` : m;
  });
  s = s.replace(/,\s*(this one (?:included|too|counts|also counts|as well))\s*,/g, ' incl_cur ');
  s = s.replace(/\bthis one (?:included|too|counts|also counts|as well)\b/g, ' incl_cur ');
  // verb-phrase kind pairs whose "or" is not a connective
  s = s.replace(/\b(?:logged in|log in|logins?)\s+or\s+(?:made|sent|did)\s+(?:a\s+|any\s+)?transfers?\b/g, ' kinds_tl ');
  s = s.replace(/\b(?:made|sent|did)\s+(?:a\s+|any\s+)?transfers?\s+or\s+(?:logged in|log in|logins?)\b/g, ' kinds_tl ');
  s = s.replace(/\b(?:made|sent|did)\s+(?:a\s+|any\s+)?transfers?\s+or\s+(?:mfs\s+)?cash[- ]?outs?\b/g, ' kinds_tm ');
  s = s.replace(/\b(\d+) (?:to|-) (\d+)\b/g, '$1-$2'); // "18 to 25" (age bands)
  // kinds lists
  s = s.replace(KIND_LIST_RE, (m) => {
    const letters = new Set();
    const re = new RegExp(K_ALT, 'g');
    let x;
    while ((x = re.exec(m))) { const k = kindOfWord(x[1]); if (k) letters.add(k); }
    const tag = [...KIND_ORDER].filter((c) => letters.has(c)).join('');
    return ` kinds_${tag} `;
  });
  s = s.replace(/\(\s*(kinds_[a-z]+)\s*\)/g, ' $1 ');
  s = s.replace(/\boutgoing payments?\s*,?\s*(?:that is|i\.e\.?|meaning|namely|such as|in other words)?\s*,?\s*(kinds_[a-z]+)\s*,?/g, ' $1 ');
  // connective fillers
  s = s.replace(/\bon top of (?:both of |all of |all |both )?(?:those|that|these|them|this|it)\b,?/g, ' ');
  s = s.replace(/\b(?:in addition|additionally|as well as that|on top)\b,?/g, ' ');
  s = s.replace(/[()]/g, ' ');
  s = s.replace(/\s+,/g, ',').replace(/,+/g, ',').replace(/\s+/g, ' ');
  return s;
}

// ---------------------------------------------------------------------------
// Stage 2: outcome
// ---------------------------------------------------------------------------
const DEC_RE = /\b(approv(?:e|es|ed|ing)|declin(?:e|es|ed|ing)|held|on hold|hold(?:s|ing)?(?=\s+(?:it|this|that|the|them|for|on|pending|back|onto)\b))\b/g;
const REASONS = [
  [/\baccount[- ]takeover\b/, 'ACCOUNT_TAKEOVER'],
  [/\bmule activity\b|\bmule\b/, 'MULE_ACTIVITY'],
  [/\bsocial[- ]engineering\b/, 'SOCIAL_ENGINEERING_SCAM'],
  [/\bcard[- ]testing\b/, 'CARD_TESTING'],
  [/\bdormant[- ]reactivation\b|\breactivation\b/, 'DORMANT_REACTIVATION'],
  [/\bno fraud reason\b|\bwithout (?:a|any) fraud reason\b|\bno reason\b/, 'NONE'],
];
const FREEZE_RE = /\bfreez(?:e|es|ing)\b|\bfrozen\b/;
const STOP_T_RE = /\b(?:don't|do not|dont|doesn't|does not|never|no need to|not)\b(?:\s+\w+){0,3}?\s+(?:check|evaluat\w*|look(?:ing)? at|run|consider|test|process|apply|go on to)\w*\s+(?:any\s+|the\s+)?(?:further|more|other|later|remaining|subsequent|following|rest)\b|\b(?:no|without checking any|skip(?:ping)? (?:all|any|the))\s+(?:further|more|other|later|remaining|subsequent)\s+rules?\b|\bskip(?:ping)? the rest\b|\bfurther rules\b/;
const STOP_F_RE = /\bkeep(?:s|ing)? (?:on )?(?:checking|going|evaluating)\b|\bcontinu(?:e|es|ing) (?:checking|evaluating|with|to check|on)\b|\bcarry(?:ing)? on\b|\bcheck(?:ing)? the rest\b|\bmove on to\b|\bgo(?:ing)? on (?:to|checking)\b|\bthe rest of the rules\b|\bkeep checking\b/;

function outcomeHeads(sentence) {
  const pos = [];
  const add = (re) => { const g = new RegExp(re.source, 'g'); let m; while ((m = g.exec(sentence))) pos.push(m.index); };
  add(DEC_RE);
  add(FREEZE_RE);
  add(STOP_T_RE);
  add(STOP_F_RE);
  add(/\b(?:as|for) (?:an? )?(?:account[- ]takeover|mule activity|social[- ]engineering|card[- ]testing|dormant[- ]reactivation)\b/);
  add(/\bwith(?:out)? (?:no|a|any)? ?fraud reason\b/);
  add(/(?:^|,|\s)then\b/);
  add(/\b(?:we|you) (?:should|must|will)\b/);
  add(/\bit (?:should|must|will|gets|is to) be\b/);
  add(/\bthe (?:payment|transaction|event|transfer) (?:should|must|will|gets) be\b/);
  add(/\bput it\b/);
  return pos.sort((a, b) => a - b);
}

function parseOutcome(s, issues) {
  const decs = new Set();
  let m;
  const g = new RegExp(DEC_RE.source, 'g');
  while ((m = g.exec(s))) {
    const w = m[1];
    if (w.startsWith('approv')) decs.add('APPROVE');
    else if (w.startsWith('declin')) decs.add('DECLINE');
    else decs.add('HOLD');
  }
  let decision = null;
  if (decs.size === 1) decision = [...decs][0];
  else issues.push(decs.size === 0 ? 'no decision word' : 'several decision words');
  if (!decision) decision = decs.has('DECLINE') ? 'DECLINE' : decs.has('HOLD') ? 'HOLD' : 'APPROVE';

  const reasons = REASONS.filter(([re]) => re.test(s)).map(([, c]) => c);
  let reason = 'NONE';
  if (reasons.length >= 1) reason = reasons[0];
  if (reasons.length !== 1) issues.push(reasons.length ? 'several reasons' : 'no reason phrase');

  const freeze = FREEZE_RE.test(s);
  let stop = false;
  const st = STOP_T_RE.test(s), sf = STOP_F_RE.test(s);
  if (st) stop = true; else if (sf) stop = false; else issues.push('no stop phrase');
  return { decision, reason, freeze: decision === 'DECLINE' ? freeze : false, stop };
}

// ---------------------------------------------------------------------------
// Stage 3: isolate the condition text
// ---------------------------------------------------------------------------
const FILLER_RE = /\b(?:once|when|if|after|as soon as|whenever)\s+(?:that|this|it|the rule|this rule|that rule|all that|all this|all of that|all of this|so|they|those|these)\s+(?:matches|match|happens|happen|is the case|are the case|applies|apply|fires|hits|holds|hold|is true|are true|are all true|all hold|come together|comes together)\b,?/g;
const INTRO_RE = /(?:^|[\s,])(if|when|whenever|provided that|provided|in case|as long as|any time|anytime|for any|for every|where)\b/;

function isolateCondition(s, issues) {
  let t = s.replace(FILLER_RE, ' ').replace(/\b(?:if so|in that case|in which case|in such a case)\b,?/g, ' ');
  const sentences = t.split(/\.(?:\s+|$)/).map((x) => x.trim()).filter(Boolean);
  const conds = [];
  for (const sen of sentences) {
    const heads = outcomeHeads(sen);
    const im = /^(should|suppose|assuming|given that)\b/.exec(sen) || INTRO_RE.exec(sen);
    let cond = '';
    if (im) {
      const start = im.index + im[0].length;
      const end = heads.find((p) => p >= start);
      cond = sen.slice(start, end === undefined ? sen.length : end);
    } else if (heads.length === 0) {
      cond = sen;
    } else if (sen.indexOf(':') > heads[0]) {
      // "<outcome said inside a header>: A, B and C" e.g. "two things together make this a hold ...: A, and B"
      const colon = sen.indexOf(':');
      const header = sen.slice(0, colon);
      const after = sen.slice(colon + 1);
      const endH = outcomeHeads(after).find((p) => p > 0);
      const body = after.slice(0, endH === undefined ? after.length : endH);
      const cm = /\b(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:things|conditions|checks|signs|facts)\b/.exec(header);
      const isAny = /\b(?:any|at least one|one or more|either)\b/.test(header);
      cond = (isAny ? 'any one of these: ' : cm ? `${cm[1]} things: ` : 'all of these: ') + body;
    } else {
      // no introducer: take the text before the outcome, if any
      const before = sen.slice(0, heads[0]);
      if (/\w{3,}/.test(before.replace(/\b(?:and|then|so|also)\b/g, ''))) { cond = before; issues.push('no condition introducer'); }
    }
    cond = cleanEdges(cond);
    if (cond) conds.push(cond);
  }
  if (conds.length > 1) issues.push('condition spread over several sentences');
  return conds.join(', and ');
}

function cleanEdges(c) {
  let prev;
  do {
    prev = c;
    c = c.trim()
      .replace(/^(?:,|and|then|so|that|also|both of these are true|the following)\s*/, '')
      .replace(/(?:,|\band|\bthen|\bso|\bwe|\byou|\bit|\bthis|\bplease|\balso|:)\s*$/, '')
      .trim();
  } while (c !== prev);
  return c;
}

// ---------------------------------------------------------------------------
// Stage 4: value lists
// ---------------------------------------------------------------------------
const ENUM_WORDS = '(?:npsb|beftn|rtgs|internal|students?|salaried|business|elderly|expat[ _-]famil(?:y|ies)|general|online|pos|point[ -]of[ -]sale|fraud|legit|kinds_[a-z]+|transfers?|card payments?|bill payments?|(?:mfs )?cash[- ]?outs?|logins?)';
const VAL = `(?:the (?:number|string) )?(?:qq\\d+qq|-?\\d+(?:-\\d+)?\\+?|true|false|null|${ENUM_WORDS})`;
const VLIST = `${VAL}(?:\\s*,\\s*(?:or |and )?${VAL}|\\s+(?:or|and)\\s+${VAL})*`;

function parseVals(str, quotes) {
  const out = [];
  const re = new RegExp(`(the (?:number|string) )?(qq(\\d+)qq|-?\\d+(?:-\\d+)?\\+?|true|false|null|${ENUM_WORDS})`, 'g');
  let m;
  while ((m = re.exec(str))) {
    const typedAs = m[1] ? m[1].trim().split(' ')[1] : null;
    if (m[3] !== undefined) out.push({ k: 'str', v: quotes[+m[3]] });
    else if (/^-?\d+$/.test(m[2])) out.push(typedAs === 'string' ? { k: 'str', v: m[2] } : { k: 'num', v: Number(m[2]) });
    else if (m[2] === 'true' || m[2] === 'false') out.push({ k: 'bool', v: m[2] === 'true' });
    else if (m[2] === 'null') out.push({ k: 'null', v: null });
    else out.push({ k: 'word', v: m[2] });
  }
  return out;
}

function tokenizeValueLists(s, quotes, store) {
  const put = (op, vals) => ` vl${store.push({ op, vals }) - 1}vl `;
  // empty lists
  s = s.replace(/\bcontains? any of an empty list[^,.]*(?:,\s*which is (?:never|always) true)?/g, () => put('contains_any', []));
  s = s.replace(/\b(?:is |are )?none of an empty list[^,.]*(?:,\s*which is (?:never|always) true)?/g, () => put('not_in', []));
  s = s.replace(/\b(?:is |are )?(?:any |exactly )?one of an empty list[^,.]*(?:,\s*which is (?:never|always) true)?/g, () => put('in', []));
  // contains_any
  s = s.replace(new RegExp(`\\bcontains? (?:any|at least one|one or more) of (?:these|the following|the words|the strings|the phrases)?(?: words| strings| phrases| texts| values)?\\s*,?\\s*(?:ignoring case|case[- ]insensitively|regardless of case|in any case)\\s*,?:?\\s*(${VLIST})`, 'g'),
    (_, l) => put('contains_any', parseVals(l, quotes)));
  s = s.replace(new RegExp(`\\b(?:ignoring case,?\\s*)contains? (?:any|at least one|one or more) of (?:these|the following)?(?: words| strings| phrases| values)?\\s*:?\\s*(${VLIST})`, 'g'),
    (_, l) => put('contains_any', parseVals(l, quotes)));
  // not_in
  s = s.replace(new RegExp(`\\b(?:is |are )?(?:none of|not one of|not any of|neither of)(?: these| the following| the values| these values)?(?: values)?\\s*:?\\s*(${VLIST})`, 'g'),
    (_, l) => put('not_in', parseVals(l, quotes)));
  // in
  s = s.replace(new RegExp(`\\b(?:is |are )?(?:any |exactly )?one of(?: these| the following| the values| these values)?(?: values)?\\s*:?\\s*(${VLIST})`, 'g'),
    (_, l) => put('in', parseVals(l, quotes)));
  return s;
}

// ---------------------------------------------------------------------------
// Stage 5: structure (all / any / not)
// ---------------------------------------------------------------------------
function tokenizeStructure(s) {
  // returns an array of tokens: {t:'w', v:word} | {t:',' } | {t:':'}
  const out = [];
  for (const part of s.replace(/,/g, ' , ').replace(/:/g, ' : ').split(/\s+/)) {
    if (!part) continue;
    if (part === ',') out.push({ t: ',' });
    else if (part === ':') out.push({ t: ':' });
    else out.push({ t: 'w', v: part });
  }
  return out;
}

class Struct {
  constructor(tokens, issues) { this.k = tokens; this.i = 0; this.issues = issues; }
  peek(o = 0) { return this.k[this.i + o]; }
  w(o = 0) { const x = this.k[this.i + o]; return x && x.t === 'w' ? x.v : null; }
  atEnd() { return this.i >= this.k.length; }
  matchWords(words) { for (let j = 0; j < words.length; j++) if (this.w(j) !== words[j]) return false; return true; }

  /** header like "all of these:", "three things come together:", "any one of these:" */
  tryHeader() {
    // find a ':' within the next 12 tokens, with no ',' before it
    let j = this.i, n = 0;
    while (j < this.k.length && n < 14) {
      const tk = this.k[j];
      if (tk.t === ',') return null;
      if (tk.t === ':') break;
      j++; n++;
    }
    if (j >= this.k.length || this.k[j].t !== ':') return null;
    const words = this.k.slice(this.i, j).map((x) => x.v).join(' ');
    if (!/\b(?:these|following|things|conditions|of them|all|any|both|either|list)\b/.test(words)) return null;
    const isAny = /\b(?:any|at least one|one or more|either|one of)\b/.test(words) && !/\ball of\b/.test(words);
    let count = null;
    const cm = /\b(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:things|conditions|checks|signs|facts)/.exec(words);
    if (cm) count = NUMW[cm[1]] || +cm[1];
    else if (/\bboth\b/.test(words)) count = 2;
    this.i = j + 1;
    return { kind: isAny ? 'any' : 'all', count };
  }

  parseItem() {
    // negation
    if (this.matchWords(['it', 'is', 'not', 'the', 'case', 'that']) || this.matchWords(["it's", 'not', 'the', 'case', 'that'])
      || this.matchWords(['it', "isn't", 'the', 'case', 'that']) || this.matchWords(['it', 'is', 'not', 'true', 'that'])) {
      this.i += this.w(0) === "it's" || this.w(1) === "isn't" ? 5 : 6;
      if (this.peek() && this.peek().t === ',') this.i++;
      const inner = this.parseItem();
      return { not: inner };
    }
    if (this.matchWords(['not', 'both']) || this.matchWords(['not', 'either'])) { this.i += 1; return { not: this.parseItem() }; }
    // empty groups said explicitly
    const rest = this.k.slice(this.i, this.i + 20).map((x) => (x.t === 'w' ? x.v : x.t)).join(' ');
    let em = /^(?:all|every one|each) of an empty list of conditions\b.*?(?:always true|never true)/.exec(rest)
      || /^(?:any|any one|at least one|one) of an empty list of conditions\b.*?(?:always true|never true)/.exec(rest);
    if (em) {
      const cnt = em[0].split(' ').length - (em[0].match(/ , /g) || []).length * 0;
      this.skipPhrase(em[0]);
      void cnt;
      return /^(?:all|every one|each)/.test(em[0]) ? { all: [] } : { any: [] };
    }
    const h = this.tryHeader();
    if (h) {
      const items = this.parseList(h.count, h.kind === 'any' ? 'or' : 'and');
      return h.kind === 'any' ? { any: items } : { all: items };
    }
    if (this.w() === 'both') { this.i++; return { all: this.parsePair('and') }; }
    if (this.w() === 'either') { this.i++; return { any: this.parsePair('or') }; }
    return this.parseLeafTokens();
  }

  skipPhrase(phrase) {
    const n = phrase.split(' ').length;
    this.i += n;
  }

  parsePair(conn) {
    const items = [this.parseItem()];
    this.skipSep(conn, true);
    items.push(this.parseItem());
    // "either A or B or C" (bare connective, no comma) continues the same group
    while (this.w() === conn) { this.i++; items.push(this.parseItem()); }
    return items;
  }

  skipSep(conn, required) {
    let saw = false;
    if (this.peek() && this.peek().t === ',') { this.i++; saw = true; }
    if (this.w() === conn) { this.i++; saw = true; }
    if (required && !saw) this.issues.push(`expected "${conn}"`);
    return saw;
  }

  /** a list of items separated by , / and / or. Returns items; records the connective seen. */
  parseList(count, defaultConn) {
    const items = [this.parseItem()];
    while (!this.atEnd()) {
      if (count && items.length >= count) break;
      const tk = this.peek();
      if (tk.t === ',' || this.w() === 'and' || this.w() === 'or') {
        if (tk.t === ',') this.i++;
        if (this.w() === 'and' || this.w() === 'or') {
          const c = this.w();
          if (c !== defaultConn) this.issues.push(`mixed connective "${c}" in a list`);
          this.i++;
        }
        if (this.peek() && this.peek().t === ',') this.i++;
        if (this.atEnd()) break;
        items.push(this.parseItem());
      } else break;
    }
    if (count && items.length !== count) this.issues.push(`expected ${count} items, got ${items.length}`);
    return items;
  }

  parseLeafTokens() {
    const words = [];
    while (!this.atEnd()) {
      const tk = this.peek();
      if (tk.t === ',' || tk.t === ':') break;
      if (tk.v === 'and' || tk.v === 'or') break;
      words.push(tk.v);
      this.i++;
    }
    if (!words.length) { this.issues.push('empty condition part'); }
    return { leafText: words.join(' ') };
  }

  /** top level: a list whose connective is decided by what separates it */
  parseTop() {
    const items = [this.parseItem()];
    const conns = new Set();
    while (!this.atEnd()) {
      const tk = this.peek();
      if (tk.t === ',' || this.w() === 'and' || this.w() === 'or') {
        if (tk.t === ',') this.i++;
        if (this.w() === 'and' || this.w() === 'or') { conns.add(this.w()); this.i++; }
        if (this.peek() && this.peek().t === ',') this.i++;
        if (this.atEnd()) break;
        items.push(this.parseItem());
      } else { this.issues.push('unparsed tail'); break; }
    }
    if (items.length === 1) return items[0];
    if (conns.size > 1) this.issues.push('bare mixed and/or at top level');
    return conns.has('or') && !conns.has('and') ? { any: items } : { all: items };
  }
}

// ---------------------------------------------------------------------------
// Stage 6: leaves
// ---------------------------------------------------------------------------
const SEGMENT_WORDS = [
  [/\bstudents?\b/, 'STUDENT'], [/\bsalaried\b/, 'SALARIED'], [/\bbusiness\b/, 'BUSINESS'],
  [/\belderly\b/, 'ELDERLY'], [/\bexpat[ _-]famil(?:y|ies)\b/, 'EXPAT_FAMILY'], [/\bgeneral\b/, 'GENERAL'],
];
const RAIL_WORDS = [[/\bnpsb\b/, 'NPSB'], [/\bbeftn\b/, 'BEFTN'], [/\brtgs\b/, 'RTGS'], [/\binternal\b/, 'INTERNAL']];
const MODE_WORDS = [[/\bonline\b/, 'ONLINE'], [/\bpos\b|\bpoint[ -]of[ -]sale\b|\bin[ -]person\b|\bin[ -]store\b/, 'POS']];
const TYPE_WORDS = [
  [/\btransfers?\b/, 'TRANSFER'], [/\bcash[- ]?outs?\b/, 'MFS_CASHOUT'], [/\bcard payments?\b/, 'CARD_TXN'], [/\bbill payments?\b/, 'BILL_PAY'],
  [/\blog[- ]?ins?\b/, 'LOGIN'], [/\bsim swaps?\b/, 'SIM_SWAP'], [/\bdevice changes?\b/, 'DEVICE_CHANGE'], [/\bpassword resets?\b/, 'PASSWORD_RESET'],
  [/\bbeneficiary adds?\b/, 'BENEFICIARY_ADD'], [/\bsalary credits?\b/, 'SALARY_CREDIT'], [/\b(?:incoming )?remittances?\b/, 'REMITTANCE_IN'], [/\banalyst verdicts?\b/, 'ANALYST_VERDICT'],
];

function enumFor(fact, word) {
  const tables = {
    'event.rail': RAIL_WORDS, 'event.customer.segment': SEGMENT_WORDS, 'event.entry_mode': MODE_WORDS, 'event.type': TYPE_WORDS,
    'event.verdict': [[/\bfraud\b/, 'FRAUD'], [/\blegit/, 'LEGIT']],
  };
  if (fact === 'event.type' && /^kinds_/.test(word)) return null;
  const t = tables[fact];
  if (!t) return null;
  for (const [re, v] of t) if (re.test(word)) return v;
  return null;
}

function valToJson(fact, x) {
  if (x.k === 'word') {
    if (fact === 'event.type' && /^kinds_/.test(x.v)) return [...x.v.slice(6)].map((c) => LETTER_KIND[c]);
    const e = enumFor(fact, x.v);
    return e === null ? x.v.toUpperCase() : e;
  }
  return x.v;
}

/** detect "N ... or_more", "at least N" ... returns {op, value, span:[a,b]} */
function findComparator(t) {
  const U = "(?:\\s*(?:taka|tk|bdt|minutes?|mins?|days?|times?|hours?|percent|per cent|%|o'clock|payments?|transfers?|cash[- ]?outs?|logins?|attempts?|events?|accounts?|agents?|devices?|customers?|people|senders?|each))*";
  const pats = [
    [new RegExp(`(-?\\d+)${U}(?:\\s+ago)?\\s+or_(?:more|greater|higher|above|later)\\b`), 'gte'],
    [new RegExp(`(-?\\d+)${U}(?:\\s+ago)?\\s+or_(?:less|fewer|lower|below|earlier)\\b`), 'lte'],
    [/\b(?:at least|no fewer than|no less than|not less than|not fewer than|a minimum of|minimum of)\s+(-?\d+)/, 'gte'],
    [/\b(?:no more than|at most|not more than|no later than|a maximum of|maximum of|no greater than|no higher than)\s+(-?\d+)/, 'lte'],
    [/\b(?:more|greater|higher|larger|bigger|later|longer|above)\s+than\s+(-?\d+)/, 'gt'],
    [/\b(?:less|fewer|lower|smaller|earlier|shorter)\s+than\s+(-?\d+)/, 'lt'],
  ];
  for (const [re, op] of pats) {
    const m = re.exec(t);
    if (m) return { op, value: Number(m[1]), span: [m.index, m.index + m[0].length] };
  }
  return null;
}

function cut(t, span) { return (t.slice(0, span[0]) + ' ' + t.slice(span[1])).replace(/\s+/g, ' ').trim(); }

function detectKinds(t) {
  const k = new Set();
  const km = /\bkinds_([a-z]+)\b/.exec(t);
  if (km) for (const c of km[1]) k.add(LETTER_KIND[c]);
  if (/\boutgoing payments?\b/.test(t) && !km) { ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'].forEach((x) => k.add(x)); k.add('_OUT_UNLISTED'); }
  if (/\btransfer(?:s|red)?\b/.test(t)) k.add('TRANSFER');
  if (/\bcash(?:ed)?[- ]?outs?\b/.test(t)) k.add('MFS_CASHOUT');
  if (/\bcard payments?\b|\bcard transactions?\b|\bcard charges?\b|\bcharges? (?:on|to) (?:the|this|that) card\b|\b(?:payments?|purchases?|charges?) (?:with|on|using|made with|made on) (?:the|this|that|the same) card\b|\btimes? (?:the|this|that) card (?:was|has been) used\b|\bcard (?:was|has been) used\b|\buses? of (?:the|this|that) card\b|\bpaid with (?:the|this|that) card\b/.test(t)) k.add('CARD_TXN');
  if (/\bbill payments?\b|\bbills?\b|\bpaid .*\bbills?\b/.test(t)) k.add('BILL_PAY');
  if (/\blog(?:ged|s)?[- ]?(?:in|on)s?\b|\blogins?\b|\bsign(?:ed)?[- ]?ins?\b/.test(t)) k.add('LOGIN');
  if (/\bsim\b/.test(t)) k.add('SIM_SWAP');
  if (/\bdevice changes?\b|\bchanged? (?:their |the |his |her |its )?devices?\b|\b(?:moved|switched|changed) (?:the account |their account |the account over )?(?:to|onto) (?:a )?new device\b|\bswitched devices?\b|\bdevice (?:was|got|has been) changed\b|\bchange of devices?\b/.test(t)) k.add('DEVICE_CHANGE');
  if (/\bpassword\b|\bresets?\b/.test(t)) k.add('PASSWORD_RESET');
  return k;
}

function detectWindow(t) {
  const re = /\b(?:in|during|over|across|within|for|from)\s+(?:the\s+)?(?:last\s+|past\s+|previous\s+|preceding\s+|prior\s+|final\s+)?(\d+)\s*(?:minutes?|mins?)\b(?:\s+(?:before|prior to|leading up to|up_to_and_including|up to|ahead of|preceding|until)(?:\s+(?:this|the current|the|that)(?:\s+\w+){0,2})?)?/;
  let m = re.exec(t);
  if (!m) m = /\b(?:the\s+)?(?:last|past|previous|preceding)\s+(\d+)\s*(?:minutes?|mins?)\b/.exec(t);
  if (!m) return null;
  return { n: +m[1], span: [m.index, m.index + m[0].length], text: m[0] };
}

function detectInc(t) {
  if (/\bexcl_cur\b/.test(t)) return false;
  if (/\bincl_cur\b/.test(t)) return true;
  if (/\b(?:not counting|excluding|without counting|not including|leaving out|apart from|other than) (?:this|the current)\b/.test(t)) return false;
  if (/\b(?:including|counting|together with|along with|as well as|plus|and also) (?:this|the current)(?: one| event| payment| transfer| cash-?out| card payment| transaction)?\b|\bthis one (?:included|too|counts|as well|also counts)\b|\bup_to_and_including\b|\bincluding it\b|\bincluded\b/.test(t)) return true;
  return null;
}

/** feature attribute matching -> keyword */
function matchFeature(attrs) {
  const cands = Object.values(FEATURES).filter((f) => f.measure === attrs.measure
    && setEq(f.kindSet, attrs.kinds)
    && (f.measure === 'since' || f.measure === 'last' ? true : f.window === attrs.window)
    && (f.filter || null) === (attrs.filter || null)
    && (!f.field || !attrs.field || f.field === attrs.field));
  const keyOk = (f) => {
    if (attrs.key === 'card' || attrs.key === 'device' || attrs.key === 'payee') return f.key === attrs.key;
    return f.key === 'account' || f.key === 'customer';
  };
  let c = cands.filter(keyOk);
  if (c.length > 1 && attrs.inc !== null) c = c.filter((f) => f.inc === attrs.inc);
  if (c.length > 1) c = c.filter((f) => f.inc === false);
  if (c.length === 1) {
    if (attrs.inc !== null && c[0].inc !== attrs.inc) {
      // the text names inclusion explicitly and it differs: only accept if no sibling exists
      const sib = Object.values(FEATURES).filter((f) => f !== c[0] && f.measure === c[0].measure && setEq(f.kindSet, c[0].kindSet) && f.key === c[0].key && (f.filter || null) === (c[0].filter || null));
      if (sib.some((f) => f.inc === attrs.inc && f.window === attrs.window)) return null;
    }
    return c[0].name;
  }
  return null;
}

function undefinedName(attrs) {
  return `undefined.${attrs.measure}.${[...attrs.kinds].join('+')}.${attrs.key}.${attrs.window}.${attrs.filter || ''}`;
}

/**
 * Leaf -> {fact, op, value} plus confidence.
 */
function parseLeaf(raw, quotes, vstore, issues) {
  let t = ` ${raw} `.replace(/\s+/g, ' ').trim();
  const orig = t;
  let op = null, value;
  let explicitValue = false;

  // ---- value lists
  const vm = /\bvl(\d+)vl\b/.exec(t);
  let listVals = null;
  if (vm) { const L = vstore[+vm[1]]; op = L.op; listVals = L.vals; t = cut(t, [vm.index, vm.index + vm[0].length]); }

  // ---- is_missing
  if (!op && /\bis_missing\b/.test(t)) { op = 'is_missing'; value = null; t = t.replace(/\b(?:is |are )?is_missing\b/, ' ').trim(); }

  // ---- age band (before numeric comparators: "aged 60 or more" is the band "60+")
  let ageBand = null;
  if (/\baged?\b|\bage band\b|\byears old\b|\bage group\b|\bage bracket\b/.test(t)) {
    const am = /\b(18-25|26-35|36-45|46-59)\b/.exec(t);
    if (am) ageBand = am[1];
    else if (/\b60\s*(?:years?(?: old)?)?\s*(?:or_more|or_older|or older|\+|and (?:over|above|older|up))|\b60\+|\bover 59\b|\bat least 60\b|\b60 plus\b/.test(t)) ageBand = '60+';
    else { const q = /\bqq(\d+)qq\b/.exec(t); if (q) ageBand = quotes[+q[1]]; }
  }

  // ---- feature window / inclusion / filters (only meaningful for history features)
  const win = detectWindow(t);
  if (win) t = cut(t, win.span);
  const inc = detectInc(orig);
  t = t.replace(/\b(?:incl_cur|excl_cur)\b/g, ' ').replace(/\b(?:not counting|excluding|without counting|not including|including|counting|together with|along with|as well as|plus) (?:this|the current)(?: one| event| payment| transfer| cash-?out| card payment| transaction)?\b|\bthis one (?:included|too|counts|as well|also counts)\b|\bincluding it\b/g, ' ');

  let filter = null;
  if (win) {
    const fm = /(?<=\b(?:kinds_[a-z]+|transfers?|cash[- ]?outs?|card payments?|bill payments?|payments?|charges?|ones)\s+(?:each\s+)?)(?:of|worth|for|amounting to|with an amount of|with amounts? of|that (?:were|was) each)\s+(at least |no less than |at most |no more than )?(\d+)(?:\s*(?:taka|tk))?(?:\s+(or_more|or_less|or_fewer|or_greater|or_lower))?(?:\s+each)?\b/.exec(t);
    if (fm && (fm[1] || fm[3])) {
      const lowWords = /at most|no more than/.test(fm[1] || '') || /less|fewer|lower/.test(fm[3] || '');
      filter = lowWords ? `amount_lte_${fm[2]}` : `amount_gte_${fm[2]}`;
      if (filter === 'amount_lte_100' || filter === 'amount_gte_10000') { /* defined */ }
      t = cut(t, [fm.index, fm.index + fm[0].length]);
    } else {
      const fm2 = /\b(?:small|tiny)\b[^,]*?\b(?:100|hundred)\b/.exec(t);
      if (fm2) { filter = 'amount_lte_100'; }
    }
  }

  // ---- numeric comparator
  if (!op && !ageBand) {
    const c = findComparator(t);
    if (c) { op = c.op; value = c.value; explicitValue = true; t = cut(t, c.span); }
  }

  // ---- neq / eq with explicit value
  if (!op && !ageBand) {
    const neq = /\b(?:is not equal to|is something other than|does not equal|doesn't equal|is not the same as|is different from|differs from|isn't equal to|is anything other than|is other than)\b/.exec(t);
    if (neq) { op = 'neq'; t = cut(t, [neq.index, neq.index + neq[0].length]); }
  }
  let scalar = null;
  if (op !== 'is_missing' && !listVals && !ageBand && (op === null || op === 'neq')) {
    const sm = new RegExp(`(?:\\b(?:is|equals|equal to|is equal to|is exactly|exactly|is set to|was|reads|says|of|=)\\s+)?(?:the (number|string) )?(qq(\\d+)qq|\\b-?\\d+\\b|\\btrue\\b|\\bfalse\\b|\\bnull\\b)`).exec(t);
    if (sm) {
      const typedAs = sm[1];
      if (sm[3] !== undefined) scalar = { k: 'str', v: quotes[+sm[3]] };
      else if (/^-?\d+$/.test(sm[2])) scalar = typedAs === 'string' ? { k: 'str', v: sm[2] } : { k: 'num', v: Number(sm[2]) };
      else if (sm[2] === 'true' || sm[2] === 'false') scalar = { k: 'bool', v: sm[2] === 'true' };
      else scalar = { k: 'null', v: null };
      if (typedAs === 'string' && sm[3] === undefined) scalar = { k: 'str', v: sm[2] };
      t = cut(t, [sm.index, sm.index + sm[0].length]);
      if (!op) op = 'eq';
      value = scalar.v;
      explicitValue = true;
    }
  }
  t = t.replace(/\s+/g, ' ').trim();

  // ---------------------------------------------------------------------------
  // identify the fact
  // ---------------------------------------------------------------------------
  let fact = null;
  let confident = true;
  let boolDefault = null; // value when the leaf is a bare predicate ("the payee is new")

  const has = (re) => re.test(t) || re.test(orig);

  if (ageBand) {
    fact = 'event.customer.age_band';
    if (!op) { op = 'eq'; value = ageBand; }
    else if (listVals) value = listVals.map((x) => (x.k === 'str' ? x.v : x.v));
  }

  // built-ins with distinctive wording
  if (!fact && has(/\bper ?cent\b|\bpercentage\b|%/)) fact = 'txn.amount_pct_of_monthly_avg';
  if (!fact && has(/\bbeneficiar|\b(?:added|saved) (?:this|that|the) payee\b|\bpayee was (?:added|saved)\b/) && (has(/\bminutes?\b/) || op === 'is_missing')) fact = 'counterparty.mins_since_beneficiary_add';
  if (!fact && has(/\bfirst (?:paid|sent|payment|transfer)|\bfirst time (?:they|the customer|this customer) paid\b|\bfirst seen\b/) && has(/\bdays?\b/)) fact = 'counterparty.first_seen_days';
  if (!fact && has(/\b(?:date|day) (?:on which|when|that)?.*first (?:paid|seen)|\bfirst[- ]seen date\b|\bfirst (?:paid|seen) (?:date|on)\b/)) fact = 'event.counterparty.first_seen';
  if (!fact && has(/\bconfirmed\b|\bfraudster\b|\bknown fraud/)) { fact = 'counterparty.confirmed_fraud'; boolDefault = !has(/\bnot (?:been )?confirmed\b|\bnever (?:been )?confirmed\b/); }
  if (!fact && !win && has(/\bnever (?:paid|sent|transferred|been paid)|\bhave not paid\b|\bhas not paid\b|\bhad not paid\b|\bhaven't paid\b|\bhasn't paid\b|\bnew payee\b|\bpayee is new\b|\bfirst[- ]time payee\b|\bunknown payee\b|\bpaid (?:this|the|that) payee before\b|\bpayee (?:they|the customer|this customer|he|she) (?:has|have|had) paid before\b|\bpayee (?:is|being) new\b|\bknown payee\b|\bpreviously paid\b/)) {
    fact = 'counterparty.is_new';
    boolDefault = has(/\bnever\b|\bnot paid\b|\bhaven't\b|\bhasn't\b|\bnew\b|\bfirst[- ]time\b|\bunknown\b/);
  }
  if (!fact && has(/\bbalance\b|\bcould still spend\b|\bcan still spend\b|\bleft to spend\b|\bavailable to spend\b|\bavailable funds\b/)) fact = 'account.balance';
  if (!fact && has(/\bhour\b|\bo'clock\b|\bclock\b/) && !win) fact = 'txn.hour';

  // history features
  if (!fact) {
    const kinds = detectKinds(orig.replace(/\bvl\d+vl\b/g, ''));
    const unlisted = kinds.delete('_OUT_UNLISTED');
    if (unlisted) confident = false;
    const sinceCue = has(/\bminutes?\s+(?:ago|since|have passed|had passed|has passed|elapsed|after|before now)\b|\bsince (?:the|their|its|this|his|her|that|a)\b|\bhow long ago\b|\bminutes? (?:have|had) gone by\b|\bago\b/);
    const lastCue = has(/\b(?:latest|last|previous|most recent|prior|earlier|preceding)\b/);
    const distinctCue = has(/\b(?:different|distinct|unique|separate)\b/);
    const sumCue = has(/\b(?:total|sum|summed|add(?:s|ed)? up|combined|altogether|in all|together|aggregate)\b/);
    const maxCue = has(/\b(?:largest|biggest|highest|maximum|max|greatest|single largest|top)\b/);
    const memoCue = has(/\bmemo\b|\bnote\b/);
    const methodCue = (kinds.has('PASSWORD_RESET') && kinds.size === 1 && !sinceCue && (lastCue || /\bqq\d+qq\b/.test(orig))) || has(/\bmethod\b|\breset (?:by|via|through|using|with|over)\b|\bhow (?:the|their) password was reset\b|\bwas reset (?:by|via|through|using|with|over)\b/);
    const newDevCue = has(/\bmoved (?:the account |it |them |the customer )?(?:over )?(?:to|onto)\b|\bnew device\b|\bdevice (?:it|they|the account) (?:moved|switched|changed) to\b|\b(?:moved|switched|changed) to\b/);
    const realKinds = kinds.size > 0 && !(kinds.size === 1 && kinds.has('TRANSFER') && !win && !sinceCue && !lastCue && !distinctCue && !sumCue && !maxCue);

    if ((win || sinceCue || (lastCue && (memoCue || methodCue || newDevCue)) || distinctCue || ((sumCue || maxCue) && win)) && realKinds) {
      let measure;
      let field = null;
      if (win) {
        if (distinctCue) {
          measure = 'distinct';
          const dm = /\b(?:different|distinct|unique|separate)\s+(?:mfs\s+|sending\s+|paying\s+|source\s+)?(\w+)/.exec(orig);
          const noun = dm ? dm[1] : '';
          if (/^agents?$/.test(noun)) field = 'agent_id';
          else if (/^(?:customers?|people|persons?|users?|individuals?|clients?)$/.test(noun)) field = 'customer.id';
          else if (/^(?:devices?|phones?|handsets?)$/.test(noun)) field = 'device_id';
          else if (/^(?:accounts?|senders?|payers?)$/.test(noun)) field = 'account_id';
          else if (has(/\bagents?\b/)) field = 'agent_id';
          else if (has(/\bdevices?\b|\bphones?\b/) && !has(/\b(?:this|the same|that) (?:device|phone)\b/)) field = 'device_id';
          else if (has(/\b(?:customers?|people|persons?)\b/) && has(/\b(?:this|the same|that) (?:device|phone)\b/)) field = 'customer.id';
          else if (has(/\baccounts?\b|\bsenders?\b|\bpayers?\b/)) field = 'account_id';
          else confident = false;
        } else if (sumCue) measure = 'sum';
        else if (maxCue) measure = 'max';
        else measure = 'count';
      } else if (sinceCue && !(memoCue || methodCue)) {
        measure = 'since';
      } else {
        measure = 'last';
        if (memoCue) field = 'memo';
        else if (methodCue) field = 'method';
        else if (newDevCue) field = 'new_device_id';
      }
      // key
      let key = 'account';
      if (has(/\b(?:to|for|into|towards) (?:this|the same|that|the) (?:payee|recipient|counterparty|receiving account)\b|\b(?:this|the same|that) payee\b|\bpayee(?:'s)? account\b|\bsame payee\b|\bthis receiving account\b|\b(?:this|the) recipient\b/)) key = 'payee';
      else if (kinds.has('CARD_TXN') && kinds.size === 1) key = 'card';
      else if (has(/\b(?:this|the same|that|the) (?:card)\b/) && kinds.has('CARD_TXN')) key = 'card';
      else if (has(/\b(?:on|from|with|using|via|by) (?:this|the same|that|the) (?:device|phone)\b|\b(?:this|the same|that) (?:device|phone)\b|\bsame device\b/) && field !== 'device_id') key = 'device';
      // filters
      let flt = filter;
      if (!flt && kinds.has('LOGIN') && kinds.size === 1) {
        if (has(/\bfail|\bunsuccessful\b|\bdid not (?:work|succeed)\b|\bdidn't (?:work|succeed)\b|\bwrong\b|\bbad (?:password|login)/)) flt = 'failed';
        else if (has(/\bsuccess|\bsucceeded\b|\bworked\b|\bsuccessful/)) flt = 'succeeded';
        else if (measure === 'since') { flt = 'succeeded'; confident = false; }
      }
      if (!flt && kinds.has('TRANSFER') && measure === 'sum' && has(/\bnew payees?\b|\bpayees? (?:they|the customer|this customer|the account|it) (?:had|has|have) never (?:paid|sent)|\bnever[- ]paid\b|\bfirst[- ]time payees?\b|\bnever paid before\b|\bunknown payees?\b|\bnot paid before\b/)) flt = 'new_payee';
      const attrs = { measure, kinds, key, window: win ? win.n : null, filter: flt, inc, field };
      const name = matchFeature(attrs);
      if (name) fact = name;
      else {
        fact = undefinedName(attrs);
        // a defined combination with only the window missing from the table is a deliberate trap: confident.
        const near = matchFeature(Object.assign({}, attrs, { window: null }));
        void near;
        const anyWin = Object.values(FEATURES).some((f) => f.measure === measure && setEq(f.kindSet, kinds) && (f.filter || null) === (flt || null));
        if (!anyWin || measure === 'since' || measure === 'last') confident = false;
      }
    }
  }

  // event fields
  if (!fact) {
    const E = [
      [/\bsegment\b/, 'event.customer.segment'],
      [/\baccount (?:was |has been |is )?opened\b|\baccount age\b|\bage of (?:the|their|this) account\b|\baccount is \S* ?days old\b|\bdays old\b|\bopened\b/, 'event.customer.account_age_days'],
      [/\blast active\b|\binactive\b|\blast activity\b|\bactive before tonight\b|\bdormant\b|\bsince (?:the customer|they) (?:was|were) last\b|\bidle\b/, 'event.customer.last_active_days'],
      [/\baverage monthly\b|\bmonthly average\b|\baverage outgoing\b|\bper month\b|\bmonthly outgoing\b|\bmonthly spend/, 'event.customer.avg_monthly_out'],
      [/\bhome (?:city|district|geo|town|area|location)\b|\busual (?:city|district|place|area|location)\b/, 'HOME'],
      [/\bcustomer(?:'s)? (?:id|identifier|number)\b|^the customer is qq\d+qq$/, 'event.customer.id'],
      [/\brail\b|\bnpsb\b|\bbeftn\b|\brtgs\b|\binternal\b/, 'event.rail'],
      [/\bmemo\b|\bnote\b|\bmessage\b|\bthe customer wrote\b|\bwritten\b|\breference text\b/, 'event.memo'],
      [/\bbeneficiar(?:y|ies)(?:'s)? (?:account|bank|name)|\bsaved payee(?:'s)? (?:account|bank|name)|\b(?:account|bank|name) (?:of )?(?:the )?(?:beneficiary|saved payee)/, 'BENEF'],
      [/\bpayee(?:'s)? bank\b|\bbank of the payee\b|\bpayee banks?\b|\bpayee is (?:at|with)\b|\bthe bank\b|\bbank\b/, 'event.counterparty.bank'],
      [/\bpayee(?:'s)? name\b|\bpayee is (?:called|named)\b|\bname of the payee\b|\bnamed?\b/, 'event.counterparty.name'],
      [/\bpayee(?:'s)? account\b|\bpayee account\b|\baccount of the payee\b|\b(?:sent|paid|going) to account\b|\bpayee is\b|\bpayee\b|\bcounterparty\b/, 'event.counterparty.account_id'],
      [/\b(?:customer's|their|the customer's own|own|source|sending|the) account(?: id| number)?(?: is| equals| is equal to| is one of| is none of)?\s*(?:qq\d+qq|vl\d+vl)|\baccount id\b/, 'event.account_id'],
      [/\bagent\b/, 'event.agent_id'],
      [/\bbill(?:er)? (?:category|type|kind)\b|\bkind of bill\b|\btype of bill\b|\bbiller\b|\bbill is (?:for|a)\b/, 'event.biller_category'],
      [/\bmerchant(?:'s)? (?:category|type|kind)\b|\bcategory\b|\bwhat the merchant sells\b|\bmerchant sells\b|\bkind of (?:merchant|shop|store)\b|\btype of (?:merchant|shop|store)\b/, 'event.merchant.category'],
      [/\bmerchant(?:'s)? country\b|\bcountry\b.*\bmerchant\b|\bmerchant\b.*\bcountry\b|\bmerchant is (?:based|located|registered) in\b|\bforeign merchant\b/, 'event.merchant.country'],
      [/\bmerchant\b/, 'event.merchant.id'],
      [/\bentry mode\b|\bonline\b|\bpoint[ -]of[ -]sale\b|\bpos\b|\bin[ -]person\b|\bin[ -]store\b/, 'event.entry_mode'],
      [/\bbill(?:er)? (?:category|type|kind)\b|\bkind of bill\b|\btype of bill\b|\bbiller\b|\bbill is (?:for|a)\b|\bbill\b/, 'event.biller_category'],
      [/\bcard(?:'s)? (?:id|used|number)\b|\bthe card\b|\bcard\b/, 'event.card_id'],
      [/\bsource country\b|\bremittance\b|\bcame from\b|\bsent from\b|\bfrom abroad\b|\bcountry\b/, 'event.source_country'],
      [/\bsalary\b|\bwho paid\b|\bemployer\b|\bsource\b|\bpayer\b/, 'event.source'],
      [/\bold device\b|\bprevious device\b|\bdevice before\b/, 'event.old_device_id'],
      [/\bnew device\b|\bdevice after\b/, 'event.new_device_id'],
      [/\breset method\b|\bmethod\b|\breset (?:by|via|through|using)\b|\bpassword was reset\b/, 'event.method'],
      [/\bdevice\b|\bphone\b/, 'event.device_id'],
      [/\bverdict\b/, 'event.verdict'],
      [/\bref(?:erenced)?[ _]seq\b|\brefers to\b/, 'event.ref_seq'],
      [/\blogin (?:worked|succeeded|was successful|is successful)\b|\bsuccess(?:ful)?\b|\bsucceeded\b/, 'event.success'],
      [/\bgeo\b|\bcity\b|\bdistrict\b|\blocation\b|\bplace\b|\bmade (?:in|from)\b|\bwhere\b|\bsent from\b|\bfrom\b|\bin\b/, 'GEO'],
      [/\bamount\b|\btaka\b|\bsends?\b|\bsize of\b|\bworth\b|\bvalue\b|\bpays?\b|\bpaying\b|\bfor\b|\bof\b/, 'event.amount'],
    ];
    const segHit = SEGMENT_WORDS.find(([re]) => re.test(orig));
    const railHit = RAIL_WORDS.find(([re]) => re.test(orig));
    const modeHit = MODE_WORDS.find(([re]) => re.test(orig));
    const typeHit = /^(?:it(?:'s| is)|this is|the event is|the payment is|this one is|the event type is|the type is|its type is|the event's type is)\b/.test(orig) || /\bevent type\b|\btype of (?:the )?event\b/.test(orig);

    if (/\bevent type\b|\btype of (?:the )?event\b|\bthe type is\b|\bits type is\b/.test(orig) || (typeHit && (listVals || /\bkinds_/.test(orig)) && !win)) {
      fact = 'event.type';
    } else if (has(/\bamount\b/) && (op && ['gte', 'lte', 'gt', 'lt', 'eq', 'neq', 'in', 'not_in'].includes(op)) && !has(/\baverage\b|\bmonthly\b/)) {
      fact = 'event.amount';
    } else if (!scalar && !listVals && op === null && segHit && /\bcustomers?\b|\bis\b|\bfrom\b|\bbelongs\b/.test(orig) && !/\bmerchant\b/.test(orig)) {
      fact = 'event.customer.segment'; op = 'eq'; value = segHit[1];
    } else if (!scalar && !listVals && op === null && railHit && /\b(?:sent|made|paid|transferred|going|goes|is|by|via|over|through|using|an?)\b/.test(orig)) {
      fact = 'event.rail'; op = 'eq'; value = railHit[1];
    } else if (!scalar && !listVals && op === null && modeHit) {
      fact = 'event.entry_mode'; op = 'eq'; value = modeHit[1];
    } else if (typeHit && op === null && !win && TYPE_WORDS.some(([re]) => re.test(orig))) {
      fact = 'event.type'; op = 'eq'; value = TYPE_WORDS.find(([re]) => re.test(orig))[1];
    } else {
      for (const [re, f] of E) {
        if (re.test(t) || re.test(orig)) { fact = f; break; }
      }
      // a leaf linked only through a generic word is not trusted (it goes to the LLM when one is configured)
      const STRONG = {
        'event.geo': /\bgeo\b|\bcity\b|\bdistrict\b|\blocation\b|\bplace\b|\bwhere\b|\btown\b/,
        'event.counterparty.account_id': /\bpayee(?:'s)? account\b|\bpayee account\b|\baccount of the payee\b|\b(?:sent|paid|going) to account\b|\bcounterparty\b|\bpayee is qq\d+qq/,
        'event.counterparty.bank': /\bpayee(?:'s)? bank\b|\bbank of the payee\b|\bpayee banks?\b|\bpayee is (?:at|with)\b|\bpayee'?s? bank\b/,
        'event.counterparty.name': /\bpayee(?:'s)? name\b|\bpayee is (?:called|named)\b|\bname of the payee\b/,
        'event.card_id': /\bcard(?:'s)? (?:id|used|number)\b|\bcard used\b|\bthe card is\b|\bcard qq\d+qq/,
        'event.biller_category': /\bbill(?:er)? (?:category|type|kind)\b|\bkind of bill\b|\btype of bill\b|\bbiller\b|\bbill is (?:for|a)\b/,
        'event.source': /\bsalary\b|\bwho paid\b|\bemployer\b/,
        'event.source_country': /\bsource country\b|\bremittance\b|\bcame from\b|\bfrom abroad\b/,
        'event.merchant.id': /\bmerchant(?:'s)? (?:id|identifier)\b|\bmerchant is qq\d+qq|\bthe merchant is\b/,
        'event.memo': /\bmemo\b|\bnote\b/,
      };
      if (STRONG[fact] && !STRONG[fact].test(orig)) { confident = false; }
      if (fact === 'HOME') {
        // "made in the customer's home city" (txn.geo_is_home) vs "the customer's home city is "X"" (home_geo)
        if (scalar && scalar.k === 'str' || (listVals && listVals.some((x) => x.k === 'str'))) fact = 'event.customer.home_geo';
        else { fact = 'txn.geo_is_home'; boolDefault = !has(/\b(?:outside|away from|not (?:in|from|at)|other than|far from|elsewhere)\b/); }
      } else if (fact === 'BENEF') {
        fact = has(/\bbank\b/) ? 'event.beneficiary.bank' : has(/\bname\b/) ? 'event.beneficiary.name' : 'event.beneficiary.account_id';
      } else if (fact === 'GEO') {
        fact = 'event.geo';
        if (!(scalar && scalar.k === 'str') && !(listVals && listVals.length >= 0 && listVals.some((x) => x.k === 'str')) && op !== 'is_missing' && !(listVals && listVals.length === 0)) confident = false;
      } else if (fact === 'event.amount') {
        if (!has(/\bamount\b|\btaka\b/)) confident = false;
      } else if (fact === 'event.success') {
        if (op === null) { boolDefault = !has(/\bfail|\bnot\b/); }
      }
      if (!fact) { fact = 'undefined.unknown'; confident = false; }
    }
  }

  // ---------------------------------------------------------------------------
  // finalise op / value
  // ---------------------------------------------------------------------------
  if (listVals) {
    value = listVals.map((x) => valToJson(fact, x));
    if (fact === 'event.type') value = value.flat();
  } else if (op === null) {
    if (boolDefault !== null) { op = 'eq'; value = boolDefault; }
    else { confident = false; issues.push(`no comparator in "${raw}"`); op = 'eq'; value = true; }
  } else if (scalar && scalar.k === 'word') {
    value = valToJson(fact, scalar);
  }
  // explicit "is true / is false" on a predicate overrides
  if (boolDefault !== null && scalar && scalar.k === 'bool') { value = scalar.v; op = op || 'eq'; }
  if (boolDefault !== null && !explicitValue && op === 'eq' && typeof value !== 'boolean') value = boolDefault;
  void explicitValue;

  // strip enum / type words from type facts
  if (fact === 'event.type' && !listVals && op === 'eq' && typeof value !== 'string') {
    const km = /\bkinds_([a-z]+)\b/.exec(orig);
    if (km) { op = 'in'; value = [...km[1]].map((c) => LETTER_KIND[c]); }
    else { const tw = TYPE_WORDS.find(([re]) => re.test(orig)); if (tw) value = tw[1]; else confident = false; }
  }

  if (fact.startsWith('undefined.')) confident = confident && !fact.endsWith('unknown');
  // type sanity: a leaf whose value cannot fit its fact was mis-read (e.g. "new payee ... of 20000 Taka or more")
  if (confident && !typeFits(fact, op, value)) { confident = false; issues.push(`type mismatch: ${fact} ${op} ${JSON.stringify(value)}`); }
  if (!confident) issues.push(`unsure leaf "${raw}" -> ${fact}`);
  return { leaf: { fact, op, value: value === undefined ? null : value }, confident };
}

// ---------------------------------------------------------------------------
// public
// ---------------------------------------------------------------------------
function resolveLeaves(node, quotes, vstore, issues, stats) {
  if (node.leafText !== undefined) {
    if (!node.leafText) { stats.bad++; return { fact: 'undefined.empty', op: 'eq', value: true }; }
    const r = parseLeaf(node.leafText, quotes, vstore, issues);
    if (!r.confident) stats.bad++;
    return r.leaf;
  }
  if (node.all) return { all: node.all.map((x) => resolveLeaves(x, quotes, vstore, issues, stats)) };
  if (node.any) return { any: node.any.map((x) => resolveLeaves(x, quotes, vstore, issues, stats)) };
  if (node.not) return { not: resolveLeaves(node.not, quotes, vstore, issues, stats) };
  return node;
}

function parseRule(text) {
  const issues = [];
  const { s: s0, quotes } = normalise(text);
  const s = protect(s0);
  const then = parseOutcome(s, issues);
  const condText = isolateCondition(s, issues);
  const vstore = [];
  const condTok = tokenizeValueLists(condText, quotes, vstore);
  const st = new Struct(tokenizeStructure(condTok), issues);
  let tree;
  if (!condTok.trim()) { issues.push('empty condition'); tree = { all: [] }; }
  else tree = st.parseTop();
  const stats = { bad: 0 };
  const when = resolveLeaves(tree, quotes, vstore, issues, stats);
  const stop = then.stop;
  const out = {
    when,
    then: { decision: then.decision, reason: then.reason, freeze: then.freeze },
    stop,
    confident: issues.length === 0 && stats.bad === 0,
    issues,
    debug: { condText: condTok },
  };
  return out;
}

module.exports = { parseRule };
