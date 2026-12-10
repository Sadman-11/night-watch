'use strict';
/**
 * Engine scenario tests (in-process). Covers ledger, pipeline, ordering, idempotency, validation,
 * hold capacity, freeze, verdicts, INTERNAL transfers, features and concurrency.
 */
process.env.TRACK = '0';
process.env.LOG_COMPILE = '0';
const { decide } = require('../src/engine');
const { parseJsonStrict } = require('../src/util');

let pass = 0, fail = 0;
function check(name, cond, info) {
  if (cond) pass++;
  else { fail++; console.log(`FAIL ${name}${info !== undefined ? ' :: ' + JSON.stringify(info) : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sid = 0;
const CUST = (id, extra = {}) => Object.assign({ id, segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000, home_geo: 'Rajshahi', account_age_days: 1460, last_active_days: 1 }, extra);
const ts = (min) => {
  const base = Date.UTC(2026, 11, 10, 16, 30, 0) + min * 60000; // 22:30 Dhaka
  const d = new Date(base + 6 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+06:00`;
};

function night({ rules = [], def = { decision: 'APPROVE', reason: 'NONE' }, accounts, capacity = 5, gap = 300 } = {}) {
  const S = `T-${++sid}-${Date.now()}`;
  const accts = accounts || [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 50000 }];
  let seq = 0;
  const N = {
    S,
    start() {
      seq = 1;
      return decide({ session_id: S, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0),
        config: { night_start: ts(0), night_end: ts(330), hold_capacity_per_hour: capacity, gap_timeout_ms: gap, accounts: accts,
          rules: { version: 'R-1', default: def, rules: rules.map((r, i) => Object.assign({ id: `R-${i + 1}`, priority: (i + 1) * 10, enabled: true }, r)) } } });
    },
    ev(type, fields, min, s) {
      const q = s !== undefined ? s : ++seq;
      return Object.assign({ session_id: S, seq: q, type, ts: ts(min !== undefined ? min : q), received_at: ts(min !== undefined ? min : q) }, fields);
    },
    transfer(acct, amount, extra = {}, min, s) {
      const cust = acct === 'A-1' ? 'C-1' : acct === 'A-2' ? 'C-2' : 'C-' + acct.slice(2);
      return N.ev('TRANSFER', Object.assign({ customer: CUST(cust), account_id: acct, amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
        counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, memo: null }, extra), min, s);
    },
  };
  return N;
}

(async () => {
  // ------------------------------------------------------------------ validation
  {
    const N = night();
    check('start ack', JSON.stringify((await N.start()).body) === JSON.stringify({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }));
    const base = N.transfer('A-1', 1000, {}, 2, 2);
    const bad = async (name, mut, code, status = 400) => {
      const e = JSON.parse(JSON.stringify(base));
      mut(e);
      const r = await decide(e);
      check(`validation ${name}`, r.status === status && r.body.error === code, r);
    };
    await bad('missing amount', (e) => delete e.amount, 'MISSING_FIELD');
    await bad('null amount', (e) => { e.amount = null; }, 'MISSING_FIELD');
    await bad('zero amount', (e) => { e.amount = 0; }, 'INVALID_FIELD');
    await bad('negative amount', (e) => { e.amount = -5; }, 'INVALID_FIELD');
    await bad('string amount', (e) => { e.amount = '100'; }, 'INVALID_FIELD');
    await bad('fraction amount', (e) => { e.amount = 10.5; }, 'INVALID_FIELD');
    await bad('bool amount', (e) => { e.amount = true; }, 'INVALID_FIELD');
    await bad('unknown rail', (e) => { e.rail = 'SWIFT'; }, 'INVALID_FIELD');
    await bad('lowercase rail', (e) => { e.rail = 'npsb'; }, 'INVALID_FIELD');
    await bad('bad ts', (e) => { e.ts = '2026-12-10 22:30:00'; }, 'INVALID_FIELD');
    await bad('bad ts zone', (e) => { e.ts = '2026-12-10T22:30:00Z'; }, 'INVALID_FIELD');
    await bad('impossible date', (e) => { e.ts = '2026-02-30T22:30:00+06:00'; e.received_at = e.ts; }, 'INVALID_FIELD');
    await bad('received before ts', (e) => { e.received_at = ts(1); }, 'INVALID_FIELD');
    await bad('unknown type', (e) => { e.type = 'WIRE'; }, 'UNKNOWN_TYPE');
    await bad('missing type', (e) => { delete e.type; }, 'MISSING_FIELD');
    await bad('missing session', (e) => { delete e.session_id; }, 'MISSING_FIELD');
    await bad('unknown session', (e) => { e.session_id = 'NOPE'; }, 'UNKNOWN_SESSION');
    await bad('unknown account', (e) => { e.account_id = 'A-404'; }, 'UNKNOWN_ACCOUNT');
    await bad('internal unknown cp', (e) => { e.rail = 'INTERNAL'; e.counterparty.account_id = 'A-404'; }, 'UNKNOWN_ACCOUNT');
    await bad('missing first_seen key', (e) => { delete e.counterparty.first_seen; }, 'MISSING_FIELD');
    await bad('bad first_seen', (e) => { e.counterparty.first_seen = '2026-13-01'; }, 'INVALID_FIELD');
    await bad('memo number', (e) => { e.memo = 5; }, 'INVALID_FIELD');
    await bad('seq zero', (e) => { e.seq = 0; }, 'INVALID_FIELD');
    await bad('seq string', (e) => { e.seq = '2'; }, 'INVALID_FIELD');
    await bad('customer missing', (e) => { delete e.customer; }, 'MISSING_FIELD');
    await bad('segment invalid', (e) => { e.customer.segment = 'VIP'; }, 'INVALID_FIELD');
    await bad('counterparty not object', (e) => { e.counterparty = 'X-1'; }, 'INVALID_FIELD');
    // float lexeme via strict parser
    const p = parseJsonStrict(JSON.stringify(base).replace('"amount":1000', '"amount":1000.0'));
    const r = await decide(p.value);
    check('validation 1000.0 is not an integer', r.status === 400 && r.body.error === 'INVALID_FIELD', r);
    // memo absent ok; the real event then goes through
    const ok = JSON.parse(JSON.stringify(base)); delete ok.memo;
    const r2 = await decide(ok);
    check('valid after invalids (same seq)', r2.status === 200 && r2.body.decision === 'APPROVE' && r2.body.balance_after === 99000, r2);
    const lg = await decide(N.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D', geo: 'G', success: 'yes' }, 3, 3));
    check('login success not bool', lg.status === 400 && lg.body.error === 'INVALID_FIELD', lg);
    const v = await decide(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'MAYBE' }, 3, 3));
    check('verdict enum', v.status === 400 && v.body.error === 'INVALID_FIELD', v);
  }

  // ------------------------------------------------------------------ ledger, funds, money in, internal
  {
    const N = night();
    await N.start();
    let r = await decide(N.transfer('A-1', 100001));
    check('insufficient funds', r.body.decision === 'DECLINE' && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS' && r.body.balance_after === 100000 && r.body.matched_rules.length === 0, r.body);
    r = await decide(N.transfer('A-1', 100000));
    check('exact balance ok', r.body.decision === 'APPROVE' && r.body.balance_after === 0, r.body);
    r = await decide(N.ev('SALARY_CREDIT', { customer: CUST('C-1'), account_id: 'A-1', amount: 5000, source: 'ACME' }));
    check('salary credit', r.body.decision === 'APPROVE' && r.body.balance_after === 5000 && r.body.reason_codes[0] === 'NONE', r.body);
    r = await decide(N.transfer('A-1', 3000, { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'x', first_seen: '2026-01-01' } }));
    check('internal approve debits sender', r.body.balance_after === 2000, r.body);
    r = await decide(N.ev('REMITTANCE_IN', { customer: CUST('C-2'), account_id: 'A-2', amount: 1, source_country: 'AE' }));
    check('internal credited receiver', r.body.balance_after === 53001, r.body);
    r = await decide(N.ev('SESSION_END', {}));
    check('session end ack', r.body.decision === 'ACK');
  }

  // ------------------------------------------------------------------ rules: hold, capacity, verdicts
  {
    const N = night({ capacity: 2, rules: [{ text: 'If the amount is 10000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.' }] });
    await N.start();
    let r = await decide(N.transfer('A-1', 10000, {}, 1));
    check('hold 1', r.body.decision === 'HOLD' && r.body.balance_after === 90000 && r.body.matched_rules[0] === 'R-1' && r.body.reason_codes[0] === 'MULE_ACTIVITY', r.body);
    const holdSeq1 = 2;
    r = await decide(N.transfer('A-1', 20000, {}, 2));
    check('hold 2', r.body.decision === 'HOLD' && r.body.balance_after === 70000, r.body);
    r = await decide(N.transfer('A-1', 15000, {}, 3));
    check('capacity exceeded -> approve', r.body.decision === 'APPROVE' && r.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED' && r.body.matched_rules[0] === 'R-1' && r.body.balance_after === 55000, r.body);
    r = await decide(N.ev('ANALYST_VERDICT', { ref_seq: holdSeq1, verdict: 'FRAUD' }, 4));
    check('verdict ack', r.body.decision === 'ACK');
    r = await decide(N.transfer('A-1', 1, {}, 5));
    check('fraud verdict released hold', r.body.balance_after === 64999, r.body);
    r = await decide(N.ev('ANALYST_VERDICT', { ref_seq: holdSeq1, verdict: 'FRAUD' }, 6));
    r = await decide(N.transfer('A-1', 1, {}, 7));
    check('repeated verdict no effect', r.body.balance_after === 64998, r.body);
    r = await decide(N.ev('ANALYST_VERDICT', { ref_seq: 3, verdict: 'LEGIT' }, 8));
    r = await decide(N.transfer('A-1', 1, {}, 9));
    check('legit capture keeps debit', r.body.balance_after === 64997, r.body);
    r = await decide(N.ev('ANALYST_VERDICT', { ref_seq: 4, verdict: 'FRAUD' }, 10)); // was APPROVE
    r = await decide(N.transfer('A-1', 1, {}, 11));
    check('verdict on approved no money effect', r.body.balance_after === 64996, r.body);
    // capacity never comes back in that hour, next hour fresh (22:30 + 31 min = 23:01)
    r = await decide(N.transfer('A-1', 10000, {}, 12));
    check('still capacity exceeded same hour', r.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED', r.body);
    r = await decide(N.transfer('A-1', 10000, {}, 31));
    check('new hour new capacity', r.body.decision === 'HOLD', r.body);
  }

  // ------------------------------------------------------------------ freeze, frozen, confirmed fraud, stop, priority
  {
    // organizer clarification: reason_codes only from matched rules whose decision won
    const N = night({ rules: [
      { id: 'R-1', priority: 10, text: 'If the amount is 70000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.' },
      { id: 'R-2', priority: 20, text: 'If the amount is 80000 Taka or more, decline it as an account takeover and keep checking the rest.' },
      { id: 'R-3', priority: 30, text: 'If the amount is 60000 Taka or more, hold it for the analysts as a social engineering scam, and keep checking the rest.' },
    ] });
    await N.start();
    let r = await decide(N.transfer('A-1', 85000, {}, 1));
    check('reasons only from winning decision', r.body.decision === 'DECLINE' && JSON.stringify(r.body.matched_rules) === '["R-1","R-2","R-3"]' && JSON.stringify(r.body.reason_codes) === '["ACCOUNT_TAKEOVER"]', r.body);
    r = await decide(N.transfer('A-1', 75000, {}, 2));
    check('two HOLD reasons kept in order', r.body.decision === 'HOLD' && JSON.stringify(r.body.reason_codes) === '["MULE_ACTIVITY","SOCIAL_ENGINEERING_SCAM"]', r.body);
  }
  {
    const N = night({ rules: [
      { id: 'R-B', priority: 10, text: 'If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and don\'t check any further rules.' },
      { id: 'R-A', priority: 10, text: 'If the amount is 70000 Taka or more, hold it for the analysts as an account takeover, and keep checking the rest.' },
      { id: 'R-C', priority: 5, enabled: false, text: 'If the customer\'s SIM was swapped 60 minutes ago or less, decline it as an account takeover and keep checking the rest.' },
      { id: 'R-D', priority: 30, text: 'If the amount is 80000 Taka or more, decline it as an account takeover and keep checking the rest.' },
    ] });
    await N.start();
    let r = await decide(N.transfer('A-1', 85000, {}, 1));
    check('severity: decline beats hold; id tie order', r.body.decision === 'DECLINE' && JSON.stringify(r.body.matched_rules) === '["R-A","R-D"]' && JSON.stringify(r.body.reason_codes) === '["ACCOUNT_TAKEOVER"]' && r.body.actions.length === 0 && r.body.balance_after === 100000, r.body);
    check('facts exclude disabled rule', r.body.facts && !('f.mins_since_sim_swap' in r.body.facts) && r.body.facts['counterparty.confirmed_fraud'] === false, r.body.facts);
    r = await decide(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 2)); // declined transfer to X-9
    r = await decide(N.transfer('A-2', 100, {}, 3));
    check('confirmed fraud -> decline+freeze+stop', r.body.decision === 'DECLINE' && JSON.stringify(r.body.matched_rules) === '["R-B"]' && r.body.actions[0].type === 'FREEZE' && r.body.actions[0].account_id === 'A-2', r.body);
    r = await decide(N.transfer('A-2', 100, { counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } }, 4));
    check('frozen account declines', r.body.decision === 'DECLINE' && r.body.reason_codes[0] === 'ACCOUNT_FROZEN' && r.body.balance_after === 50000 && !r.body.facts, r.body);
    r = await decide(N.ev('SALARY_CREDIT', { customer: CUST('C-2'), account_id: 'A-2', amount: 10, source: 'S' }, 5));
    check('money in to frozen account', r.body.decision === 'APPROVE' && r.body.balance_after === 50010, r.body);
  }

  // ------------------------------------------------------------------ default decisions
  {
    const N = night({ capacity: 0, def: { decision: 'HOLD', reason: 'NONE' } });
    await N.start();
    const r = await decide(N.transfer('A-1', 10));
    check('default HOLD with capacity 0', r.body.decision === 'APPROVE' && r.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED' && r.body.matched_rules.length === 0, r.body);
    const N2 = night({ def: { decision: 'DECLINE', reason: 'MULE_ACTIVITY' }, rules: [{ text: 'If the amount is 1 Taka or more, decline it as mule activity, freeze the account, and keep checking the rest.', enabled: false }] });
    await N2.start();
    const r2 = await decide(N2.transfer('A-1', 10));
    check('default DECLINE no freeze', r2.body.decision === 'DECLINE' && r2.body.reason_codes[0] === 'MULE_ACTIVITY' && r2.body.actions.length === 0 && r2.body.balance_after === 100000 && JSON.stringify(r2.body.facts) === '{}', r2.body);
  }

  // ------------------------------------------------------------------ out of order, gaps, stale, duplicates
  {
    const N = night({ gap: 300, rules: [{ text: 'If the amount is 50000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.' }] });
    await N.start();
    const e2 = N.transfer('A-1', 60000, {}, 2, 2);
    const e3 = N.transfer('A-1', 30000, {}, 3, 3);
    const p3 = decide(e3); // arrives first
    await sleep(30);
    const p2 = decide(e2);
    const [r3, r2] = await Promise.all([p3, p2]);
    check('ooo: 2 processed first', r2.body.decision === 'HOLD' && r2.body.balance_after === 40000, r2.body);
    check('ooo: 3 sees 2', r3.body.decision === 'APPROVE' && r3.body.balance_after === 10000, r3.body);
    // duplicate after rules change returns the same answer
    await decide(N.ev('RULES_UPDATE', { rules: { version: 'R-2', default: { decision: 'DECLINE', reason: 'NONE' }, rules: [] } }, 4, 4));
    const d2 = await decide(Object.assign({}, e2, { received_at: ts(9) }));
    check('duplicate same answer', JSON.stringify(d2.body) === JSON.stringify(r2.body), d2.body);
    const m2 = await decide(Object.assign({}, e2, { amount: 1 }));
    check('payload mismatch', m2.status === 409 && m2.body.error === 'PAYLOAD_MISMATCH', m2);
    // gap: seq 5 lost, 6 arrives, waits gap, then processed
    const t0 = Date.now();
    const r6 = await decide(N.transfer('A-1', 5, {}, 6, 6));
    const waited = Date.now() - t0;
    check('gap waited ~gap_timeout', waited >= 250 && waited < 1500, waited);
    check('after gap processed with new default', r6.body.decision === 'DECLINE' && r6.body.balance_after === 10000, r6.body);
    const late = await decide(N.transfer('A-1', 5, {}, 5, 5));
    check('late copy stale', late.status === 409 && late.body.error === 'STALE_SEQ', late);
    const late2 = await decide(N.transfer('A-1', 5, {}, 5, 5));
    check('late copy stale again', late2.status === 409 && late2.body.error === 'STALE_SEQ', late2);
    // several missing at once expire together
    const t1 = Date.now();
    const r10 = await decide(N.ev('SESSION_END', {}, 10, 10));
    check('multi-gap single wait', r10.body.decision === 'ACK' && Date.now() - t1 < 900, Date.now() - t1);
    // duplicate while pending
    const N2 = night({ gap: 400 });
    await N2.start();
    const a = N2.transfer('A-1', 7, {}, 3, 3);
    const pa = decide(a); const pb = decide(JSON.parse(JSON.stringify(a)));
    await sleep(50);
    await decide(N2.transfer('A-1', 9, {}, 2, 2));
    const [ra, rb] = await Promise.all([pa, pb]);
    check('duplicate of buffered event', JSON.stringify(ra) === JSON.stringify(rb) && ra.body.balance_after === 100000 - 16, [ra, rb]);
    // SESSION_START duplicate / mismatch
    const sd = await decide({ session_id: N2.S, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0), config: { night_start: ts(0), night_end: ts(330), hold_capacity_per_hour: 5, gap_timeout_ms: 400, accounts: [], rules: { version: 'x', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] } } });
    check('session start mismatch', sd.status === 409 && sd.body.error === 'PAYLOAD_MISMATCH', sd);
  }

  // ------------------------------------------------------------------ concurrency burst
  {
    const N = night({ accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
      rules: [{ text: 'If the amount is 9000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.' }] });
    await N.start();
    const evs = [];
    for (let i = 0; i < 30; i++) evs.push(N.transfer('A-1', 1000 + i * 337, { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'BCB', name: 'n', first_seen: null } }, 1 + i, 2 + i));
    const shuffled = evs.slice().sort(() => Math.random() - 0.5);
    const results = await Promise.all(shuffled.map((e) => decide(e)));
    const bySeq = new Map(shuffled.map((e, i) => [e.seq, results[i].body]));
    // sequential model
    let bal = 100000, holds = 0; let okAll = true;
    for (const e of evs) {
      const b = bySeq.get(e.seq);
      let d;
      if (bal < e.amount) d = 'DECLINE';
      else if (e.amount >= 9000) { if (holds < 5) { d = 'HOLD'; holds++; } else d = 'APPROVE'; } else d = 'APPROVE';
      if (d !== 'DECLINE') bal -= e.amount;
      if (b.decision !== d || b.balance_after !== bal) { okAll = false; console.log('burst mismatch', e.seq, b, d, bal); break; }
    }
    check('burst of 30 consistent with sequential order', okAll);
  }

  // ------------------------------------------------------------------ features
  {
    const rules = [
      { text: 'If the customer has failed to log in 2 or more times in the 30 minutes before this one, hold it for the analysts as an account takeover, and keep checking the rest.' },
      { text: 'If the account made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, hold it for the analysts as mule activity, and keep checking the rest.' },
      { text: 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, including this one, is 1 Taka or more, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the number of different MFS agents that paid cash-outs from this account in the 90 minutes before this one, counting this one, is 1 or more, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the memo of the latest earlier transfer from this account is missing or null, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the customer\'s SIM was swapped 60 minutes ago or less, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the largest card payment on this card in the 30 minutes before this one is 1 Taka or more, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If this payee was added as a beneficiary 30 minutes ago or less, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the customer first paid this payee 3 days ago or less, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the amount is more than 300 percent of the customer\'s average monthly outgoing amount, approve it with no fraud reason, and keep checking the rest.' },
      { text: 'If the hour on a Dhaka clock is 23 or more, approve it with no fraud reason, and keep checking the rest.' },
    ];
    const N = night({ rules, capacity: 100 });
    await N.start();
    const c1 = CUST('C-1');
    await decide(N.ev('LOGIN', { customer: c1, device_id: 'D-1', geo: 'Dhaka', success: false }, 1)); // 22:31
    await decide(N.ev('LOGIN', { customer: c1, device_id: 'D-1', geo: 'Dhaka', success: false }, 2)); // 22:32
    await decide(N.ev('SIM_SWAP', { customer: c1 }, 10)); // 22:40
    await decide(N.ev('BENEFICIARY_ADD', { customer: c1, beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } }, 20)); // 22:50
    await decide(N.ev('MFS_CASHOUT', { customer: c1, account_id: 'A-1', amount: 500, agent_id: 'AG1', geo: 'Dhaka' }, 25)); // 22:55
    await decide(N.transfer('A-1', 700, { memo: 'hello' }, 26)); // 22:56
    await decide(N.ev('CARD_TXN', { customer: c1, account_id: 'A-1', amount: 300, card_id: 'K1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' }, 27));
    const r = await decide(N.transfer('A-1', 100000 - 1500 - 1, { memo: null, counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: '2026-12-08' } }, 32)); // 23:02
    const f = r.body.facts || {};
    const exp = {
      'f.failed_logins_30m': 1, // 22:32 is inside [22:32, 23:02]; 22:31 is outside
      'f.out_count_10m': 3, // 22:55, 22:56, 22:57 within [22:52, 23:02]
      'f.out_sum_30m_inc': 500 + 700 + 300 + 98499,
      'f.agents_90m': 1,
      'f.last_memo': 'hello',
      'f.mins_since_sim_swap': 22,
      'f.card_max_30m': null, // card key missing on a transfer
      'counterparty.mins_since_beneficiary_add': 12,
      'counterparty.first_seen_days': 2,
      'txn.amount_pct_of_monthly_avg': Math.floor(98499 * 100 / 30000),
      'txn.hour': 23,
    };
    for (const [k, v] of Object.entries(exp)) check(`fact ${k}`, JSON.stringify(f[k]) === JSON.stringify(v), { got: f[k], exp: v });
    check('decision with both holds', r.body.decision === 'HOLD' && JSON.stringify(r.body.reason_codes) === '["MULE_ACTIVITY"]', r.body);
  }

  console.log(`engine: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 50);
})();
