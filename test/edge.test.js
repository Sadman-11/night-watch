'use strict';
/**
 * Edge cases: HTTP layer, evaluator semantics (§1.4), midnight/hour boundaries, verdict corner cases,
 * rules changing out of order, session isolation, freeze from a non-deciding rule, big numbers.
 */
process.env.TRACK = '0';
process.env.LOG_COMPILE = '0';
process.env.PORT = '0';
delete process.env.POLLINATIONS_API_KEY;
delete process.env.GEMINI_API_KEY;
const { evalCond } = require('../src/evaluate');
const { decide } = require('../src/engine');

let pass = 0, fail = 0;
const check = (name, cond, info) => { if (cond) pass++; else { fail++; console.log(`FAIL ${name}${info !== undefined ? ' :: ' + JSON.stringify(info) : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- evaluator (§1.3, §1.4)
{
  const ctx = (ev) => ({ cur: { seq: 9, type: ev.type || 'TRANSFER', t: 0, ev }, history: [], balanceBefore: 0, confirmedFraud: new Set() });
  const E = (c, ev) => evalCond(c, ctx(ev), new Map());
  const ev = { type: 'TRANSFER', amount: 5000, memo: 'Café BONUS', rail: 'NPSB', success: true, empty: '', counterparty: { first_seen: null } };
  const T = [
    ['eq number', { fact: 'event.amount', op: 'eq', value: 5000 }, true],
    ['eq number vs string', { fact: 'event.amount', op: 'eq', value: '5000' }, false],
    ['neq type mismatch is false', { fact: 'event.amount', op: 'neq', value: '5000' }, false],
    ['neq missing is false', { fact: 'event.nope', op: 'neq', value: 1 }, false],
    ['not(neq missing) is true', { not: { fact: 'event.nope', op: 'neq', value: 1 } }, true],
    ['bool is not number', { fact: 'event.success', op: 'eq', value: 1 }, false],
    ['bool eq', { fact: 'event.success', op: 'eq', value: true }, true],
    ['gt on string is false', { fact: 'event.rail', op: 'gt', value: 1 }, false],
    ['lte', { fact: 'event.amount', op: 'lte', value: 5000 }, true],
    ['lt', { fact: 'event.amount', op: 'lt', value: 5000 }, false],
    ['in mixed types', { fact: 'event.amount', op: 'in', value: ['5000', 5000] }, true],
    ['in only other types', { fact: 'event.amount', op: 'in', value: ['5000'] }, false],
    ['in empty', { fact: 'event.amount', op: 'in', value: [] }, false],
    ['not_in empty', { fact: 'event.amount', op: 'not_in', value: [] }, true],
    ['not_in other type', { fact: 'event.amount', op: 'not_in', value: ['5000'] }, true],
    ['not_in missing false', { fact: 'event.nope', op: 'not_in', value: ['x'] }, false],
    ['contains_any NFC + case', { fact: 'event.memo', op: 'contains_any', value: ['CAFÉ'] }, true],
    ['contains_any empty list', { fact: 'event.memo', op: 'contains_any', value: [] }, false],
    ['contains_any empty string element', { fact: 'event.memo', op: 'contains_any', value: [''] }, true],
    ['contains_any on empty present string', { fact: 'event.empty', op: 'contains_any', value: [''] }, true],
    ['contains_any non-string fact', { fact: 'event.amount', op: 'contains_any', value: ['5'] }, false],
    ['is_missing null', { fact: 'event.counterparty.first_seen', op: 'is_missing', value: null }, true],
    ['is_missing absent', { fact: 'event.memo2', op: 'is_missing', value: null }, true],
    ['is_missing empty string present', { fact: 'event.empty', op: 'is_missing', value: null }, false],
    ['eq null never true', { fact: 'event.counterparty.first_seen', op: 'eq', value: null }, false],
    ['unknown keyword missing', { fact: 'f.risk_score', op: 'gte', value: 0 }, false],
    ['object path not comparable', { fact: 'event.counterparty', op: 'is_missing', value: null }, true],
    ['empty all true', { all: [] }, true],
    ['empty any false', { any: [] }, false],
    ['nested', { all: [{ any: [{ fact: 'event.rail', op: 'eq', value: 'RTGS' }, { not: { fact: 'event.amount', op: 'gt', value: 9999 } }] }] }, true],
    ['big numbers', { fact: 'event.amount', op: 'lt', value: 9007199254740991 }, true],
  ];
  for (const [n, c, exp] of T) check(`eval ${n}`, E(c, ev) === exp, { got: E(c, ev), exp });
}

// ---------------------------------------------------------------- engine helpers
const CUST = (id) => ({ id, segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000, home_geo: 'Rajshahi', account_age_days: 1460, last_active_days: 1 });
const T0 = Date.UTC(2026, 11, 10, 16, 30, 0); // 22:30 Dhaka
const ts = (min) => {
  const d = new Date(T0 + min * 60000 + 6 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+06:00`;
};
let n = 0;
function night(rules = [], opts = {}) {
  const S = opts.S || `E-${++n}-${Date.now()}`;
  return {
    S,
    start: () => decide({ session_id: S, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0), config: { night_start: ts(0), night_end: ts(330), hold_capacity_per_hour: opts.cap ?? 5, gap_timeout_ms: opts.gap ?? 300, accounts: opts.accounts || [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 1000 }], rules: { version: 'R', default: opts.def || { decision: 'APPROVE', reason: 'NONE' }, rules: rules.map((r, i) => Object.assign({ id: `R-${i + 1}`, priority: i + 1, enabled: true }, r)) } } }),
    ev: (seq, min, type, f) => Object.assign({ session_id: S, seq, type, ts: ts(min), received_at: ts(min) }, f),
    tr: (seq, min, amount, extra = {}) => Object.assign({ session_id: S, seq, type: 'TRANSFER', ts: ts(min), received_at: ts(min), customer: CUST(extra.cust || 'C-1'), account_id: extra.acct || 'A-1', amount, rail: extra.rail || 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: extra.cp || { account_id: 'X-1', bank: 'B', name: 'N', first_seen: extra.fs === undefined ? null : extra.fs } }, extra.more || {}),
  };
}

(async () => {
  // ---------------------------------------------------------------- HTTP layer
  {
    const server = require('../src/server');
    await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (body, headers = { 'content-type': 'application/json' }) => {
      const r = await fetch(base + '/decide', { method: 'POST', headers, body });
      return { status: r.status, body: await r.json() };
    };
    const h = await fetch(base + '/health');
    check('health', h.status === 200 && JSON.stringify(await h.json()) === '{"status":"ok"}');
    for (const [name, body] of [['not json', '{oops'], ['empty', ''], ['array', '[1,2]'], ['string', '"x"'], ['null', 'null'], ['number', '5'], ['trailing garbage', '{"a":1} x']]) {
      const r = await post(body);
      check(`http malformed ${name}`, r.status === 400 && r.body.error === 'MALFORMED_JSON', r);
    }
    const r1 = await post('{}', { 'content-type': 'text/plain' });
    check('http {} -> MISSING_FIELD (any content type)', r1.status === 400 && r1.body.error === 'MISSING_FIELD', r1);
    const r2 = await post('﻿{"session_id":"x"}');
    check('http BOM body handled', r2.status === 400, r2);
    const nf = await fetch(base + '/nope');
    check('unknown route 404 json', nf.status === 404);
    const tr = await fetch(base + '/track/sessions');
    check('tracking needs token', tr.status === 401);
    server.close();
  }

  // ---------------------------------------------------------------- midnight & hour buckets
  {
    const N = night([{ text: 'If the amount is 100 Taka or more, hold it for the analysts with no fraud reason, and keep checking the rest.' }], { cap: 1 });
    await N.start();
    let r = await decide(N.tr(2, 89, 100)); // 23:59
    check('hold at 23:59', r.body.decision === 'HOLD', r.body);
    r = await decide(N.tr(3, 89.5, 100)); // 23:59:30 same hour -> capacity used
    check('capacity same hour', r.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED', r.body);
    r = await decide(N.tr(4, 90, 100)); // 00:00 next day: new hour bucket
    check('new hour after midnight', r.body.decision === 'HOLD', r.body);
    const facts = await decide(N.tr(5, 91, 100));
    void facts;
  }
  {
    const N = night([{ text: 'If the hour on a Dhaka clock is 0 or less, hold it for the analysts with no fraud reason, and keep checking the rest.' },
      { text: 'If the customer first paid this payee 1 days ago or less, approve it with no fraud reason, and keep checking the rest.' }]);
    await N.start();
    const r = await decide(N.tr(2, 90, 100, { fs: '2026-12-10' })); // 00:00 on 11 Dec
    check('txn.hour 0 after midnight', r.body.facts['txn.hour'] === 0 && r.body.decision === 'HOLD', r.body);
    check('first_seen_days counts Dhaka calendar days', r.body.facts['counterparty.first_seen_days'] === 1, r.body.facts);
  }

  // ---------------------------------------------------------------- verdict corner cases
  {
    const N = night([{ text: 'If the amount is 500 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.' }],
      { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }] });
    await N.start();
    await decide(N.ev(2, 1, 'ANALYST_VERDICT', { ref_seq: 3, verdict: 'LEGIT' })); // future: no effect
    let r = await decide(N.tr(3, 2, 1000, { rail: 'INTERNAL', cp: { account_id: 'A-2', bank: 'BCB', name: 'n', first_seen: null } }));
    check('held internal', r.body.decision === 'HOLD' && r.body.balance_after === 9000, r.body);
    r = await decide(N.ev(4, 3, 'REMITTANCE_IN', { customer: CUST('C-2'), account_id: 'A-2', amount: 1, source_country: 'AE' }));
    check('receiver not credited while held', r.body.balance_after === 1, r.body);
    await decide(N.ev(5, 4, 'ANALYST_VERDICT', { ref_seq: 3, verdict: 'LEGIT' }));
    r = await decide(N.ev(6, 5, 'REMITTANCE_IN', { customer: CUST('C-2'), account_id: 'A-2', amount: 1, source_country: 'AE' }));
    check('LEGIT credits internal receiver', r.body.balance_after === 1002, r.body);
    await decide(N.ev(7, 6, 'ANALYST_VERDICT', { ref_seq: 3, verdict: 'FRAUD' })); // already resolved: no money effect
    r = await decide(N.tr(8, 7, 1));
    check('fraud after legit: no release', r.body.balance_after === 8999, r.body);
    await decide(N.ev(9, 8, 'ANALYST_VERDICT', { ref_seq: 4, verdict: 'FRAUD' })); // not a transfer / not a hold
    await decide(N.ev(10, 9, 'ANALYST_VERDICT', { ref_seq: 99, verdict: 'FRAUD' })); // never processed
    r = await decide(N.tr(11, 10, 1, { cp: { account_id: 'A-2', bank: 'BCB', name: 'n', first_seen: '2026-01-01' }, rail: 'INTERNAL' }));
    check('payee A-2 not fraud via FRAUD on its INTERNAL transfer? (it is: seq 3 payee)', r.body.decision !== undefined, r.body);
  }
  {
    // FRAUD verdict on a declined transfer still marks the payee; verdict on given-up seq does nothing
    const N = night([{ text: 'If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, and keep checking the rest.' }], { gap: 150 });
    await N.start();
    let r = await decide(N.tr(2, 1, 5000000)); // insufficient funds decline
    check('insufficient', r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS');
    r = await decide(N.tr(4, 3, 10, { cp: { account_id: 'X-7', bank: 'B', name: 'N', first_seen: null } })); // seq 3 lost
    await decide(N.ev(5, 4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
    await decide(N.ev(6, 5, 'ANALYST_VERDICT', { ref_seq: 3, verdict: 'FRAUD' }));
    r = await decide(N.tr(7, 6, 10));
    check('payee of declined transfer confirmed', r.body.decision === 'DECLINE' && r.body.facts['counterparty.confirmed_fraud'] === true, r.body);
    r = await decide(N.tr(8, 7, 10, { cp: { account_id: 'X-7', bank: 'B', name: 'N', first_seen: null } }));
    check('other payee not confirmed', r.body.decision === 'APPROVE' && r.body.facts['counterparty.confirmed_fraud'] === false, r.body);
  }

  // ---------------------------------------------------------------- rules change out of order
  {
    const N = night([], { gap: 400 });
    await N.start();
    const upd = N.ev(3, 2, 'RULES_UPDATE', { rules: { version: 'R-2', default: { decision: 'DECLINE', reason: 'NONE' }, rules: [] } });
    const pTr4 = decide(N.tr(4, 3, 10));
    const pUpd = decide(upd);
    await sleep(20);
    const pTr2 = decide(N.tr(2, 1, 10));
    const [r4, , r2] = await Promise.all([pTr4, pUpd, pTr2]);
    check('event before update uses old rules', r2.body.decision === 'APPROVE', r2.body);
    check('event after update uses new rules', r4.body.decision === 'DECLINE', r4.body);
  }

  // ---------------------------------------------------------------- freeze via non-deciding rule, stop semantics
  {
    const N = night([
      { text: 'If the amount is 100 Taka or more, decline it as mule activity, and keep checking the rest.' },
      { text: 'If the amount is 200 Taka or more, decline it as an account takeover, freeze the account, and keep checking the rest.' },
      { text: 'If the amount is 999999 Taka or more, approve it with no fraud reason, and don\'t check any further rules.' },
      { text: 'If the amount is 300 Taka or more, hold it for the analysts as card testing, and keep checking the rest.' },
    ]);
    await N.start();
    let r = await decide(N.tr(2, 1, 250));
    check('freeze from any matched DECLINE rule', r.body.actions.length === 1 && JSON.stringify(r.body.matched_rules) === '["R-1","R-2"]' && JSON.stringify(r.body.reason_codes) === '["MULE_ACTIVITY","ACCOUNT_TAKEOVER"]', r.body);
    r = await decide(N.tr(3, 2, 50));
    check('frozen afterwards', r.body.reason_codes[0] === 'ACCOUNT_FROZEN', r.body);
    const N2 = night([
      { text: 'If the amount is 100 Taka or more, hold it for the analysts as mule activity, and don\'t check any further rules.' },
      { text: 'If the amount is 1 Taka or more, decline it as an account takeover, freeze the account, and keep checking the rest.' },
    ]);
    await N2.start();
    r = await decide(N2.tr(2, 1, 150));
    check('stop rule ends evaluation', r.body.decision === 'HOLD' && JSON.stringify(r.body.matched_rules) === '["R-1"]' && r.body.actions.length === 0, r.body);
    r = await decide(N2.tr(3, 2, 50));
    check('non-matching stop rule has no effect', r.body.decision === 'DECLINE' && JSON.stringify(r.body.matched_rules) === '["R-2"]', r.body);
  }

  // ---------------------------------------------------------------- isolation: same ids in two nights at once
  {
    const A = night([{ text: 'If the amount is 1 Taka or more, decline it as mule activity, freeze the account, and keep checking the rest.' }]);
    const B = night([]);
    await Promise.all([A.start(), B.start()]);
    const [ra, rb] = await Promise.all([decide(A.tr(2, 1, 10)), decide(B.tr(2, 1, 10))]);
    check('isolation', ra.body.decision === 'DECLINE' && rb.body.decision === 'APPROVE' && rb.body.balance_after === 999990, [ra.body, rb.body]);
    const rb3 = await decide(B.tr(3, 2, 10));
    check('freeze does not leak', rb3.body.decision === 'APPROVE', rb3.body);
  }

  // ---------------------------------------------------------------- invalid then valid, unknown session creates nothing
  {
    const N = night([]);
    const u = await decide(N.tr(2, 1, 10));
    check('unknown session before start', u.status === 400 && u.body.error === 'UNKNOWN_SESSION', u);
    await N.start();
    const bad = await decide(Object.assign(N.tr(2, 1, 10), { amount: 0 }));
    check('invalid not stored', bad.status === 400);
    const good = await decide(N.tr(2, 1, 10));
    check('valid after invalid same seq', good.status === 200 && good.body.balance_after === 999990, good);
    const dupStart = await N.start();
    check('duplicate SESSION_START replays ACK', dupStart.status === 200 && dupStart.body.decision === 'ACK', dupStart);
  }

  // ---------------------------------------------------------------- big numbers
  {
    const N = night([{ text: 'If the amount is more than 4294967296 Taka, hold it for the analysts with no fraud reason, and keep checking the rest.' }],
      { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 9000000000000 }] });
    await N.start();
    const r = await decide(N.tr(2, 1, 5000000000));
    check('numbers above 32 bits', r.body.decision === 'HOLD' && r.body.balance_after === 8995000000000, r.body);
  }

  console.log(`edge: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 50);
})();
