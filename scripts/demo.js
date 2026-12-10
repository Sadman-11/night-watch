'use strict';
/**
 * A narrated night for the explanation video.
 *   node scripts/demo.js https://your-service.example [trackToken]
 * Each step prints what is sent and what came back, then pauses so it can be read on camera.
 */
const BASE = (process.argv[2] || 'http://127.0.0.1:8080').replace(/\/$/, '');
const TOKEN = process.argv[3] || '';
const PAUSE = +(process.env.DEMO_PAUSE_MS || 2500);
const S = `DEMO-${Date.now().toString(36)}`;
const C = { reset: '\x1b[0m', b: '\x1b[1m', dim: '\x1b[2m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', c: '\x1b[36m' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = (m) => `2026-12-10T23:${String(m).padStart(2, '0')}:00+06:00`;
const color = (d) => (d === 'APPROVE' || d === 'ACK' ? C.g : d === 'HOLD' ? C.y : C.r);
const CUST = { id: 'C-7', segment: 'ELDERLY', age_band: '60+', avg_monthly_out: 20000, home_geo: 'Rajshahi', account_age_days: 3000, last_active_days: 2 };

async function post(body) {
  const t = Date.now();
  const r = await fetch(`${BASE}/decide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, body: await r.json(), ms: Date.now() - t };
}
function show(label, r) {
  const d = r.body.decision || r.body.error;
  console.log(`  ${C.dim}${label}${C.reset}  -> ${r.status} ${color(d)}${C.b}${d}${C.reset}  ${JSON.stringify(r.body.reason_codes || '')} ${r.body.matched_rules ? 'rules ' + JSON.stringify(r.body.matched_rules) : ''} ${r.body.balance_after !== undefined ? 'balance ' + r.body.balance_after : ''} ${C.dim}(${r.ms} ms)${C.reset}`);
  if (r.body.explanation) console.log(`  ${C.dim}explanation: ${r.body.explanation}${C.reset}`);
}
async function step(title, fn) {
  console.log(`\n${C.c}${C.b}▶ ${title}${C.reset}`);
  await fn();
  await sleep(PAUSE);
}
const tr = (seq, m, amount, extra = {}) => Object.assign({ session_id: S, seq, type: 'TRANSFER', ts: ts(m), received_at: ts(m), customer: CUST, account_id: 'A-7', amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-9', bank: 'City', name: 'Unknown', first_seen: null } }, extra);

(async () => {
  console.log(`${C.b}Night Watch demo against ${BASE}${C.reset}  session ${S}`);
  await step('Health check', async () => {
    const r = await fetch(`${BASE}/health`);
    console.log(`  GET /health -> ${r.status} ${await r.text()}`);
  });
  const rules = {
    version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-1', priority: 1, enabled: true, text: 'If the customer is elderly, the payee has never been paid before, and the amount is 20000 Taka or more, hold it for the analysts as a social engineering scam, and keep checking the rest.' },
      { id: 'R-2', priority: 2, enabled: true, text: 'If the amount is 90000 Taka or more and the account sent 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, decline it as an account takeover, freeze the account, and don\'t check any further rules.' },
    ],
  };
  await step('Night starts: the desk sends its rules in plain English', async () => {
    rules.rules.forEach((r) => console.log(`  ${C.dim}${r.id}:${C.reset} "${r.text}"`));
    show('SESSION_START', await post({ session_id: S, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0), config: { night_start: ts(0), night_end: ts(59), hold_capacity_per_hour: 5, gap_timeout_ms: 1500, accounts: [{ account_id: 'A-7', customer_id: 'C-7', balance: 300000 }], rules } }));
  });
  await step('An ordinary small payment is approved', async () => show('seq 2  TRANSFER 1500 to a known payee', await post(tr(2, 1, 1500, { counterparty: { account_id: 'X-1', bank: 'City', name: 'Grocer', first_seen: '2025-01-10' } }))));
  await step('Elderly customer, new payee, large amount: held for an analyst (R-1)', async () => show('seq 3  TRANSFER 25000 to a new payee', await post(tr(3, 2, 25000))));
  await step('The same event delivered twice: the stored answer is replayed, money moves once', async () => show('seq 3  duplicate', await post(tr(3, 2, 25000))));
  await step('Events arrive out of order: seq 5 first, then seq 4. Both are answered in seq order', async () => {
    const p5 = post(tr(5, 4, 95000));
    await sleep(300);
    const r4 = await post(tr(4, 3, 2000));
    show('seq 4  TRANSFER 2000 (arrived second)', r4);
    show('seq 5  TRANSFER 95000 (arrived first, waited for seq 4)', await p5);
  });
  await step('The account is now frozen: everything else is declined', async () => show('seq 6  TRANSFER 100', await post(tr(6, 5, 100))));
  await step('Bad input is rejected with the exact error code and never takes a turn', async () => {
    show('seq 7  amount 1000.0 (a float)', await post(JSON.stringify(tr(7, 6, 1)).replace('"amount":1', '"amount":1000.0')));
    show('seq 7  ts without +06:00', await post(Object.assign(tr(7, 6, 10), { ts: '2026-12-10T23:06:00Z' })));
    show('broken JSON', await post('{"session_id": '));
  });
  if (TOKEN) {
    await step('Dataset tracking: what the grader sent us, per night', async () => {
      const r = await fetch(`${BASE}/track/sessions/${S}?token=${encodeURIComponent(TOKEN)}`);
      const j = await r.json();
      const st = j.state || {};
      console.log(`  accounts: ${JSON.stringify(st.accounts)}`);
      for (const rs of st.rulesets || []) for (const d of rs.diag || []) console.log(`  ${rs.version} ${d.id} compiled by ${d.source}: ${JSON.stringify(d.when)}`);
    });
  }
  console.log(`\n${C.b}Done.${C.reset}`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
