'use strict';
/**
 * Held-out paraphrases: expectations written BEFORE running the parser on them.
 * Reports: correct, unsure (would go to the LLM fallback), and CONFIDENT-BUT-WRONG (the real risk).
 */
const { parseRule } = require('../src/compiler/parser');

const L = (fact, op, value) => ({ fact, op, value });
const all = (...c) => ({ all: c });
const any = (...c) => ({ any: c });
const not = (c) => ({ not: c });
const OUT = 'outgoing payments (transfers, MFS cash-outs, card payments or bill payments)';
const K = 'and keep checking the rest.';

const cases = [
  [`Should the customer's SIM have been swapped no more than 15 minutes ago, decline it as an account takeover, freeze the account, and don't check any further rules.`, L('f.mins_since_sim_swap', 'lte', 15)],
  [`If the amount is greater than 100000 Taka and the rail is "BEFTN", hold it for the analysts as mule activity ${K}`, all(L('event.amount', 'gt', 100000), L('event.rail', 'eq', 'BEFTN'))],
  [`In case the customer has had at least 3 failed login attempts in the 60 minutes before this payment, decline it as an account takeover ${K}`, L('f.failed_logins_60m', 'gte', 3)],
  [`If at least 2 different customers have logged in or made transfers from this device in the 60 minutes before this one, hold it for the analysts as mule activity ${K}`, L('f.dev_people_60m', 'gte', 2)],
  [`If the total of this account's ${OUT} in the 15 minutes before this one is at least 30000 Taka, hold it for the analysts as an account takeover ${K}`, L('f.out_sum_15m', 'gte', 30000)],
  [`If the biggest single transfer this account made in the 60 minutes before this one is more than 25000 Taka, hold it for the analysts as mule activity ${K}`, L('f.tr_max_60m', 'gt', 25000)],
  [`If fewer than 10 minutes have passed since the customer's latest password reset, hold it for the analysts as an account takeover ${K}`, L('f.mins_since_reset', 'lt', 10)],
  [`If the payee's name contains any of these, ignoring case: "traders", "enterprise", hold it for the analysts as mule activity ${K}`, L('event.counterparty.name', 'contains_any', ['traders', 'enterprise'])],
  [`If the customer's usual city is none of these: "Dhaka", "Chattogram", hold it for the analysts as an account takeover ${K}`, L('event.customer.home_geo', 'not_in', ['Dhaka', 'Chattogram'])],
  [`If it is not the case that the merchant's country is "BD", decline it as card testing ${K}`, not(L('event.merchant.country', 'eq', 'BD'))],
  [`Hold it for the analysts as a social engineering scam, and keep checking the rest, when the customer is aged 60 or more and the memo contains any of these, ignoring case: "urgent", "police".`, all(L('event.customer.age_band', 'eq', '60+'), L('event.memo', 'contains_any', ['urgent', 'police']))],
  [`If the payee was added as a beneficiary less than 15 minutes ago and it's a transfer to a payee they have never paid before, decline it as a social engineering scam ${K}`, all(L('counterparty.mins_since_beneficiary_add', 'lt', 15), L('counterparty.is_new', 'eq', true))],
  [`If the amount is at least 500 percent of the customer's average monthly outgoing amount, hold it for the analysts as an account takeover ${K}`, L('txn.amount_pct_of_monthly_avg', 'gte', 500)],
  [`If the Dhaka clock hour of the payment is less than 5, hold it for the analysts as an account takeover ${K}`, L('txn.hour', 'lt', 5)],
  [`If there were 2 or more MFS cash-outs from this account in the 10 minutes before this one, decline it as mule activity ${K}`, L('f.cashouts_10m', 'gte', 2)],
  [`If the largest MFS cash-out by this account in the 45 minutes before this one is 15000 Taka or more and the account made 3 or more MFS cash-outs in the 10 minutes before this one, decline it as mule activity ${K}`, all(L('f.cash_max_45m', 'gte', 15000), L('f.cashouts_10m', 'gte', 3))],
  [`If the customer has logged in from 2 or more different devices in the 60 minutes before this one, hold it for the analysts as an account takeover ${K}`, L('f.devices_60m', 'gte', 2)],
  [`If the customer's previous password reset was through "CALL_CENTER", hold it for the analysts as an account takeover ${K}`, L('f.last_reset_method', 'eq', 'CALL_CENTER')],
  [`If the minutes since the customer's last successful login are 1440 or more, hold it for the analysts as an account takeover ${K}`, L('f.mins_since_login', 'gte', 1440)],
  [`If both either the customer is elderly or the customer is aged 60 or more, and the amount is 20000 Taka or more, hold it for the analysts as a social engineering scam ${K}`, all(any(L('event.customer.segment', 'eq', 'ELDERLY'), L('event.customer.age_band', 'eq', '60+')), L('event.amount', 'gte', 20000))],
  [`If the merchant's category is "GAMING" and the entry mode is "ONLINE", decline it as card testing ${K}`, all(L('event.merchant.category', 'eq', 'GAMING'), L('event.entry_mode', 'eq', 'ONLINE'))],
  [`If the account balance is at least 1000000 Taka, approve it with no fraud reason ${K}`, L('account.balance', 'gte', 1000000)],
  [`If the analysts have confirmed the payee as a fraudster, decline it as mule activity, freeze the account, and don't check any further rules.`, L('counterparty.confirmed_fraud', 'eq', true)],
  [`If the number of failed logins on this device in the 30 minutes before this one is at least 5, decline it as an account takeover ${K}`, L('f.dev_fail_30m', 'gte', 5)],
  [`If the customer first paid this payee more than 365 days ago, approve it with no fraud reason ${K}`, L('counterparty.first_seen_days', 'gt', 365)],
  [`If the memo of this account's latest earlier transfer or MFS cash-out is missing or null, hold it for the analysts with no fraud reason ${K}`, L('f.last_out_memo', 'is_missing', null)],
  [`If 3 or more different agents paid out cash-outs from this account in the 90 minutes up to and including this one, hold it for the analysts as mule activity ${K}`, L('f.agents_90m', 'gte', 3)],
  [`If the sum of amounts of transfers this account sent to payees it had never paid before in the 90 minutes before this one is more than 40000 Taka, hold it for the analysts as an account takeover ${K}`, L('f.out_new_sum_90m', 'gt', 40000)],
  [`If this card was used for 3 or more card payments of no more than 100 Taka each in the 10 minutes before this one, decline it as card testing ${K}`, L('f.small_card_10m', 'gte', 3)],
[`Decline it as card testing, freeze the account and don't check any further rules if any one of these holds: this card made 5 or more card payments in the 10 minutes before this one, or this card made 3 or more card payments of 100 Taka or less each in the 10 minutes before this one.`, any(L('f.card_count_10m', 'gte', 5), L('f.small_card_10m', 'gte', 3))],
  [`If it is not the case that the customer's home city is "Dhaka", and the amount is 5000 Taka or more, hold it for the analysts as an account takeover ${K}`, all(not(L('event.customer.home_geo', 'eq', 'Dhaka')), L('event.amount', 'gte', 5000))],
  [`If the number of transfers to this payee from different accounts in the 60 minutes before this one, including this one, is 3 or more, decline it as mule activity ${K}`, L('f.senders_to_cp_60m', 'gte', 3)],
  [`If the customer's latest failed login was 10 minutes ago or less, hold it for the analysts as an account takeover ${K}`, L('f.mins_since_fail', 'lte', 10)],
  [`If the customer's account is "A-113", hold it for the analysts with no fraud reason ${K}`, L('event.account_id', 'eq', 'A-113')],
  [`If the amount is not equal to the number 5000, approve it with no fraud reason ${K}`, L('event.amount', 'neq', 5000)],
  [`If the customer's segment is "SALARIED", the amount is 50000 Taka or more, and it is sent by RTGS, hold it for the analysts as mule activity ${K}`, all(L('event.customer.segment', 'eq', 'SALARIED'), L('event.amount', 'gte', 50000), L('event.rail', 'eq', 'RTGS'))],
  [`Approve it with no fraud reason and keep checking the rest when either the payee's bank is "Byte City Bank" or the rail is "INTERNAL".`, any(L('event.counterparty.bank', 'eq', 'Byte City Bank'), L('event.rail', 'eq', 'INTERNAL'))],
  [`If the event type is one of "TRANSFER", "MFS_CASHOUT", hold it for the analysts with no fraud reason ${K}`, L('event.type', 'in', ['TRANSFER', 'MFS_CASHOUT'])],
  [`If the MFS agent who paid the cash out is "AG-77", decline it as mule activity ${K}`, L('event.agent_id', 'eq', 'AG-77')],
  [`If the customer's last activity before tonight was 400 days ago or more, hold it for the analysts as a dormant reactivation ${K}`, L('event.customer.last_active_days', 'gte', 400)],
  [`If the account made more than 4 bill payments in the 20 minutes before this one, hold it for the analysts with no fraud reason ${K}`, L('f.bills_20m', 'gt', 4)],
  [`If the customer's average monthly outgoing amount is 0, hold it for the analysts as a dormant reactivation ${K}`, L('event.customer.avg_monthly_out', 'eq', 0)],
  [`If the customer's risk score is more than 70, decline it as an account takeover ${K}`, 'UNDEF'],
  [`If the number of card payments with this card in the 45 minutes before this one is 3 or more, decline it as card testing ${K}`, L('undefined.count.CARD_TXN.card.45.', 'gte', 3)],
  [`If the account has made 2 or more ${OUT} in the 15 minutes before this one, and the customer's SIM was swapped 120 minutes ago or less, decline it as an account takeover ${K}`, all(L('f.out_count_15m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 120))],
];

module.exports = { cases };
if (require.main === module) {
let ok = 0, unsure = 0, wrong = 0;
for (const [text, exp] of cases) {
  const r = parseRule(text);
  const good = exp === 'UNDEF' ? /undefined\./.test(JSON.stringify(r.when)) : JSON.stringify(r.when) === JSON.stringify(exp);
  if (good && r.confident) ok++;
  else if (!r.confident) { unsure++; console.log(`UNSURE${good ? ' (right)' : ''}: ${text}\n   got ${JSON.stringify(r.when)}\n   ${r.issues.join('; ')}`); }
  else { wrong++; console.log(`CONFIDENT-BUT-WRONG: ${text}\n   got ${JSON.stringify(r.when)}\n   exp ${JSON.stringify(exp)}`); }
}
console.log(`heldout: ${ok} right, ${unsure} unsure, ${wrong} confident-but-wrong of ${cases.length}`);
process.exitCode = wrong ? 1 : 0;
}
