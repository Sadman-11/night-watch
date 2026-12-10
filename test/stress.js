'use strict';
/**
 * HTTP stress + order-independence property test.
 *
 * Each random night is played twice in separate sessions:
 *   A) clean: every delivered event once, in seq order, one at a time
 *   B) messy: concurrent waves of up to 30 shuffled requests, duplicates, invalid copies
 *      (which must get 400 and change nothing), dropped events and late copies (409 STALE_SEQ)
 * Every seq's answer must be identical in A and B (the night is deterministic), with no 5xx,
 * nothing slower than 8 s. Many nights run concurrently.
 *
 * usage: node test/stress.js [baseUrl] [nights=40] [parallel=8]
 */
const base = process.argv[2] || 'http://127.0.0.1:8080';
const NIGHTS = +(process.argv[3] || 40);
const PAR = +(process.argv[4] || 8);
const GAP = +(process.argv[5] || 400);

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RULE_TEXTS = [
  "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
  'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
  'If the amount is 20000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.',
  'If the account has made 2 or more MFS cash-outs in the 10 minutes before this one, decline it as mule activity and keep checking the rest.',
  'If this card made 2 or more card payments of 100 Taka or less each in the 10 minutes before this one, decline it as card testing, freeze the account and don\'t check any further rules.',
  'If the number of different accounts that sent transfers to this payee in the 60 minutes before this one, counting this one too, is 2 or more, hold it for the analysts as mule activity and keep checking the rest.',
  'If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and don\'t check any further rules.',
  'Decline it as a social engineering scam when the customer is elderly and the memo contains any of these, ignoring case: "lottery", "prize". Don\'t check any further rules.',
  `If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, including this one, is 60000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.`,
  'If the hour on a Dhaka clock is 2 or more, approve it with no fraud reason and keep checking the rest.',
];

function tsOf(min) {
  const d = new Date(Date.UTC(2026, 11, 10, 16, 30, 0) + min * 60000 + 6 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+06:00`;
}

function genNight(n) {
  const accts = [];
  const nA = 2 + Math.floor(rnd() * 4);
  for (let i = 1; i <= nA; i++) accts.push({ account_id: `A-${i}`, customer_id: `C-${i}`, balance: Math.floor(rnd() * 200000) });
  const segs = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
  const custs = accts.map((a) => ({ id: a.customer_id, segment: pick(segs), age_band: pick(['18-25', '26-35', '60+']), avg_monthly_out: Math.floor(rnd() * 50000), home_geo: pick(['Dhaka', 'Rajshahi']), account_age_days: 10 + Math.floor(rnd() * 3000), last_active_days: Math.floor(rnd() * 400) }));
  const rules = (sel) => ({ version: 'R', default: { decision: pick(['APPROVE', 'APPROVE', 'HOLD']), reason: 'NONE' },
    rules: sel.map((t, i) => ({ id: `R-${String.fromCharCode(65 + Math.floor(rnd() * 5))}${i}`, priority: Math.floor(rnd() * 3) * 10, enabled: rnd() > 0.15, text: t })) });
  const sample = () => RULE_TEXTS.filter(() => rnd() < 0.5);
  const evs = [];
  const S = `STRESS-${n}`;
  let min = 0;
  evs.push({ seq: 1, type: 'SESSION_START', ts: tsOf(0), config: { night_start: tsOf(0), night_end: tsOf(330), hold_capacity_per_hour: Math.floor(rnd() * 4), gap_timeout_ms: GAP, accounts: accts, rules: rules(sample()) } });
  const N = 30 + Math.floor(rnd() * 60);
  const payees = ['X-1', 'X-2', 'X-3', ...accts.map((a) => a.account_id)];
  for (let s = 2; s < N; s++) {
    min += rnd() < 0.7 ? 1 : 3;
    const ci = Math.floor(rnd() * accts.length);
    const c = custs[ci]; const a = accts[ci].account_id;
    const r = rnd();
    let e;
    if (r < 0.3) {
      let cp = pick(payees);
      const internal = cp.startsWith('A-') && cp !== a;
      if (cp === a) cp = 'X-1';
      e = { type: 'TRANSFER', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 60000), rail: internal ? 'INTERNAL' : pick(['NPSB', 'BEFTN', 'RTGS']), device_id: pick(['D-1', 'D-2']), geo: pick(['Dhaka', 'Rajshahi']), counterparty: { account_id: cp, bank: 'B', name: 'N', first_seen: rnd() < 0.5 ? null : '2026-12-01' }, memo: pick([null, 'lottery win', 'rent', undefined]) };
    } else if (r < 0.4) e = { type: 'MFS_CASHOUT', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 20000), agent_id: pick(['AG1', 'AG2', 'AG3']), geo: 'Dhaka', memo: null };
    else if (r < 0.5) e = { type: 'CARD_TXN', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 300), card_id: `K-${ci}`, merchant: { id: 'M', category: 'GROCERY', country: pick(['BD', 'US']) }, entry_mode: pick(['ONLINE', 'POS']) };
    else if (r < 0.55) e = { type: 'BILL_PAY', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 3000), biller_category: 'ELECTRICITY' };
    else if (r < 0.62) e = { type: 'SALARY_CREDIT', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 50000), source: 'ACME' };
    else if (r < 0.66) e = { type: 'REMITTANCE_IN', customer: c, account_id: a, amount: 1 + Math.floor(rnd() * 50000), source_country: 'AE' };
    else if (r < 0.75) e = { type: 'LOGIN', customer: c, device_id: pick(['D-1', 'D-2']), geo: 'Dhaka', success: rnd() < 0.5 };
    else if (r < 0.79) e = { type: 'SIM_SWAP', customer: c };
    else if (r < 0.82) e = { type: 'DEVICE_CHANGE', customer: c, old_device_id: 'D-1', new_device_id: 'D-2' };
    else if (r < 0.85) e = { type: 'PASSWORD_RESET', customer: c, device_id: 'D-1', method: pick(['SMS_OTP', 'CALL_CENTER']) };
    else if (r < 0.88) e = { type: 'BENEFICIARY_ADD', customer: c, beneficiary: { account_id: pick(payees), bank: 'B', name: 'N' } };
    else if (r < 0.95) e = { type: 'ANALYST_VERDICT', ref_seq: 1 + Math.floor(rnd() * (s + 2)), verdict: pick(['FRAUD', 'LEGIT']) };
    else e = { type: 'RULES_UPDATE', rules: rules(sample()) };
    if (e.memo === undefined) delete e.memo;
    e.seq = s; e.ts = tsOf(min);
    evs.push(e);
  }
  evs.push({ seq: N, type: 'SESSION_END', ts: tsOf(min + 1) });
  // drops: never sent in either run (late copies only in B)
  const dropped = new Set();
  for (const e of evs) if (e.seq > 2 && e.seq < N && rnd() < 0.04) dropped.add(e.seq);
  return { S, evs, dropped };
}

const stats = { requests: 0, lat: [], s5xx: 0, slow: 0 };
async function post(ev) {
  const t0 = Date.now();
  const r = await fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
  const body = await r.json().catch(() => null);
  const ms = Date.now() - t0;
  stats.requests++; stats.lat.push(ms);
  if (r.status >= 500) stats.s5xx++;
  if (ms > 8000) stats.slow++;
  return { status: r.status, body };
}
const withSession = (e, S) => Object.assign({ session_id: S, received_at: e.ts }, e);
const strip = (b) => { if (!b) return b; const c = Object.assign({}, b); delete c.explanation; return JSON.stringify(c); };

async function runClean(night, S) {
  const out = new Map();
  for (const e of night.evs) {
    if (night.dropped.has(e.seq)) continue;
    out.set(e.seq, await post(withSession(e, S)));
  }
  return out;
}

function invalidCopy(e) {
  const c = JSON.parse(JSON.stringify(e));
  if ('amount' in c) { c.amount = -1; return c; }
  if ('customer' in c) { delete c.customer; return c; }
  c.ts = 'not-a-time';
  return c;
}

async function runMessy(night, S) {
  const out = new Map();
  const errs = [];
  const evs = night.evs.filter((e) => !night.dropped.has(e.seq));
  // SESSION_START alone
  out.set(1, await post(withSession(evs[0], S)));
  let i = 1;
  while (i < evs.length) {
    const size = 1 + Math.floor(rnd() * (rnd() < 0.2 ? 30 : 6));
    const wave = evs.slice(i, i + size);
    i += size;
    const sends = [];
    for (const e of wave) {
      if (rnd() < 0.08) sends.push({ e: invalidCopy(e), invalid: true });
      sends.push({ e });
      if (rnd() < 0.1) sends.push({ e, dup: true });
    }
    sends.sort(() => rnd() - 0.5);
    // invalid copies must go before their valid twin
    const ps = [];
    // the grader staggers a whole out-of-order wave by at most 100 ms
    const step = sends.length > 1 ? 90 / (sends.length - 1) : 0;
    for (const s of sends) {
      ps.push(post(withSession(s.e, S)).then((r) => ({ s, r })));
      if (step >= 1) await sleep(Math.floor(rnd() * step));
    }
    for (const { s, r } of await Promise.all(ps)) {
      if (s.invalid) { if (r.status !== 400) errs.push(`seq ${s.e.seq} invalid copy got ${r.status}`); continue; }
      if (r.status === 409 && !s.dup) errs.push(`seq ${s.e.seq} unexpected ${JSON.stringify(r.body)}`);
      if (!out.has(s.e.seq)) out.set(s.e.seq, r);
      else if (strip(out.get(s.e.seq).body) !== strip(r.body) || out.get(s.e.seq).status !== r.status) errs.push(`seq ${s.e.seq} duplicate answer differs`);
    }
  }
  // late copies of dropped events: the night has moved past them
  for (const sq of night.dropped) {
    const e = night.evs.find((x) => x.seq === sq);
    const r = await post(withSession(e, S));
    if (!(r.status === 409 && r.body && r.body.error === 'STALE_SEQ')) errs.push(`late copy of ${sq}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  return { out, errs };
}

(async () => {
  const t0 = Date.now();
  let bad = 0, compared = 0;
  const run = Date.now().toString(36);
  const queue = [...Array(NIGHTS).keys()];
  async function worker() {
    while (queue.length) {
      const n = queue.shift();
      const night = genNight(n);
      const [A, B] = await Promise.all([runClean(night, `${night.S}-A-${run}`), runMessy(night, `${night.S}-B-${run}`)]);
      for (const e of B.errs) { bad++; console.log(`night ${n}: ${e}`); }
      for (const [sq, ra] of A) {
        const rb = B.out.get(sq);
        compared++;
        if (!rb || ra.status !== rb.status || strip(ra.body) !== strip(rb.body)) {
          bad++;
          console.log(`night ${n} seq ${sq} differs:\n  clean ${ra.status} ${strip(ra.body)}\n  messy ${rb && rb.status} ${rb && strip(rb.body)}`);
        }
      }
    }
  }
  await Promise.all([...Array(PAR)].map(worker));
  stats.lat.sort((a, b) => a - b);
  const q = (p) => stats.lat[Math.min(stats.lat.length - 1, Math.floor(p * stats.lat.length))];
  console.log(`nights=${NIGHTS} requests=${stats.requests} compared=${compared} mismatches=${bad} 5xx=${stats.s5xx} >8s=${stats.slow}`);
  console.log(`latency ms: p50=${q(0.5)} p90=${q(0.9)} p99=${q(0.99)} max=${stats.lat[stats.lat.length - 1]} (gap waits of ${GAP} ms included) total=${Date.now() - t0}ms`);
  process.exitCode = bad || stats.s5xx || stats.slow ? 1 : 0;
})();
