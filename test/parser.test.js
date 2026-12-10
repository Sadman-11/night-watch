'use strict';
/**
 * Paraphrase tests for the deterministic compiler. Each case: text -> exact compiled rule.
 * Texts follow the desk's conventions (Rule Language §1.7) with varied wording.
 */
const { parseRule } = require('../src/compiler/parser');

const L = (fact, op, value) => ({ fact, op, value });
const all = (...c) => ({ all: c });
const any = (...c) => ({ any: c });
const not = (c) => ({ not: c });
const T = (decision, reason, freeze = false) => ({ decision, reason, freeze });

const OUT = 'outgoing payments (transfers, MFS cash-outs, card payments or bill payments)';

const cases = [
  // ---- Night 0 ----
  ["If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    all(L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true), any(L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1))), T('DECLINE', 'ACCOUNT_TAKEOVER', true), true],
  ["If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
    all(L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],

  // ---- event fields & enums ----
  ['If the transfer is sent by RTGS and the amount is more than 200000 Taka, hold it for the analysts as mule activity, and keep checking the rest.',
    all(L('event.rail', 'eq', 'RTGS'), L('event.amount', 'gt', 200000)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['Decline it as a social engineering scam when the customer is elderly and the memo contains any of these, ignoring case: "lottery", "prize", "পুরস্কার". Don\'t check any further rules.',
    all(L('event.customer.segment', 'eq', 'ELDERLY'), L('event.memo', 'contains_any', ['lottery', 'prize', 'পুরস্কার'])), T('DECLINE', 'SOCIAL_ENGINEERING_SCAM'), true],
  ['If the customer is aged 60 or more and the amount is at least 30000 Taka, hold it for the analysts as a social engineering scam and keep checking the rest.',
    all(L('event.customer.age_band', 'eq', '60+'), L('event.amount', 'gte', 30000)), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If the merchant\'s country is none of these: "BD", and the card was used online, decline it as card testing and keep checking the rest.',
    all(L('event.merchant.country', 'not_in', ['BD']), L('event.entry_mode', 'eq', 'ONLINE')), T('DECLINE', 'CARD_TESTING'), false],
  ['If the customer\'s segment is one of "STUDENT", "GENERAL" and the account was opened 30 days ago or less, approve it with no fraud reason, and don\'t check any further rules.',
    all(L('event.customer.segment', 'in', ['STUDENT', 'GENERAL']), L('event.customer.account_age_days', 'lte', 30)), T('APPROVE', 'NONE'), true],
  ['If the customer was last active 365 days ago or more before tonight and the amount is at least 20000 Taka, decline it as a dormant reactivation, freeze the account and don\'t check any further rules.',
    all(L('event.customer.last_active_days', 'gte', 365), L('event.amount', 'gte', 20000)), T('DECLINE', 'DORMANT_REACTIVATION', true), true],
  ['If the memo is missing or null, hold it for the analysts with no fraud reason, and keep checking the rest.',
    L('event.memo', 'is_missing', null), T('HOLD', 'NONE'), false],
  ['If the payee\'s bank is not equal to "Eastern Bank", approve it with no fraud reason and keep checking the rest.',
    L('event.counterparty.bank', 'neq', 'Eastern Bank'), T('APPROVE', 'NONE'), false],
  ['If whether the payee is new equals the number 1, decline it as mule activity and keep checking the rest.',
    L('counterparty.is_new', 'eq', 1), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the amount is equal to the string "7000", decline it as mule activity and keep checking the rest.',
    L('event.amount', 'eq', '7000'), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the MFS agent is one of "AG-1", "AG-2" or "AG-3", hold it for the analysts as mule activity and keep checking the rest.',
    L('event.agent_id', 'in', ['AG-1', 'AG-2', 'AG-3']), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the merchant\'s category is "GROCERY", approve it with no fraud reason and keep checking the rest.',
    L('event.merchant.category', 'eq', 'GROCERY'), T('APPROVE', 'NONE'), false],
  ['If the bill category is one of "ELECTRICITY", "GAS", hold it for the analysts with no fraud reason and keep checking the rest.',
    L('event.biller_category', 'in', ['ELECTRICITY', 'GAS']), T('HOLD', 'NONE'), false],
  ['If the customer\'s average monthly outgoing amount is less than 5000 Taka, hold it for the analysts as an account takeover and keep checking the rest.',
    L('event.customer.avg_monthly_out', 'lt', 5000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the place where it was made is "Dhaka", approve it with no fraud reason and keep checking the rest.',
    L('event.geo', 'eq', 'Dhaka'), T('APPROVE', 'NONE'), false],

  // ---- built-ins ----
  ['If the amount is more than 300 percent of the customer\'s average monthly outgoing amount, hold it for the analysts as an account takeover, and keep checking the rest.',
    L('txn.amount_pct_of_monthly_avg', 'gt', 300), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the hour on a Dhaka clock is 2 or more and the hour is 4 or less, hold it for the analysts as an account takeover and keep checking the rest.',
    all(L('txn.hour', 'gte', 2), L('txn.hour', 'lte', 4)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and don\'t check any further rules.',
    L('counterparty.confirmed_fraud', 'eq', true), T('DECLINE', 'MULE_ACTIVITY', true), true],
  ['If the customer first paid this payee 3 days ago or less, hold it for the analysts as a social engineering scam and keep checking the rest.',
    L('counterparty.first_seen_days', 'lte', 3), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If this payee was added as a beneficiary 30 minutes ago or less, hold it for the analysts as a social engineering scam and keep checking the rest.',
    L('counterparty.mins_since_beneficiary_add', 'lte', 30), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If what the customer could still spend from the account is less than 1000 Taka, approve it with no fraud reason and keep checking the rest.',
    L('account.balance', 'lt', 1000), T('APPROVE', 'NONE'), false],
  ['If it was made outside the customer\'s home city and the amount is 10000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.',
    all(L('txn.geo_is_home', 'eq', false), L('event.amount', 'gte', 10000)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],

  // ---- features ----
  ['If the account has made 3 or more MFS cash-outs in the 10 minutes before this one, decline it as mule activity and keep checking the rest.',
    L('f.cashouts_10m', 'gte', 3), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the number of different MFS agents that paid cash-outs from this account in the 90 minutes before this event, counting this one, is 3 or more, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.agents_90m', 'gte', 3), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the account made 2 or more bill payments in the 20 minutes before this one, hold it for the analysts with no fraud reason and keep checking the rest.',
    L('f.bills_20m', 'gte', 2), T('HOLD', 'NONE'), false],
  ['If the same card was used for 5 or more card payments in the 30 minutes before this one, decline it as card testing and keep checking the rest.',
    L('f.card_30m', 'gte', 5), T('DECLINE', 'CARD_TESTING'), false],
  ['If there were 3 or more card payments with this card in the 5 minutes before this one, decline it as card testing and keep checking the rest.',
    L('f.card_cnt_5m', 'gte', 3), T('DECLINE', 'CARD_TESTING'), false],
  ['If this card made 4 or more card payments in the 10 minutes before this one, decline it as card testing and keep checking the rest.',
    L('f.card_count_10m', 'gte', 4), T('DECLINE', 'CARD_TESTING'), false],
  ['If this card made 2 or more card payments in the 15 minutes before this one, hold it for the analysts as card testing and keep checking the rest.',
    L('f.card_txn_15m', 'gte', 2), T('HOLD', 'CARD_TESTING'), false],
  ['If the largest card payment on this card in the 120 minutes before this event, including this one, is 50000 Taka or more, hold it for the analysts as card testing and keep checking the rest.',
    L('f.card_max_120m', 'gte', 50000), T('HOLD', 'CARD_TESTING'), false],
  ['If the largest card payment on this card in the 30 minutes before this one is 100 Taka or less, hold it for the analysts as card testing and keep checking the rest.',
    L('f.card_max_30m', 'lte', 100), T('HOLD', 'CARD_TESTING'), false],
  ['If this card made 3 or more card payments of 100 Taka or less each in the 10 minutes before this one, decline it as card testing, freeze the account and don\'t check any further rules.',
    L('f.small_card_10m', 'gte', 3), T('DECLINE', 'CARD_TESTING', true), true],
  ['If the customer made 2 or more MFS cash-outs in the 60 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.cash_count_60m', 'gte', 2), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the largest MFS cash-out from this account in the 45 minutes before this one is at least 20000 Taka, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.cash_max_45m', 'gte', 20000), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the number of different accounts that sent transfers to this payee in the 30 minutes before this one, including this one, is 3 or more, decline it as mule activity and keep checking the rest.',
    L('f.cp_senders_30m', 'gte', 3), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the number of different accounts that sent transfers to this payee in the 60 minutes before this one is 2 or more, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.payers_60m', 'gte', 2), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the number of different accounts that sent transfers to this payee in the 60 minutes before this one, counting this one too, is 4 or more, decline it as mule activity and keep checking the rest.',
    L('f.senders_to_cp_60m', 'gte', 4), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the number of different accounts that sent transfers to this payee in the 15 minutes before this one, including this one, is 3 or more, decline it as mule activity and keep checking the rest.',
    L('f.senders_15m', 'gte', 3), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['If the total amount of the customer\'s transfers or logins in the 60 minutes before this one is 100000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.cust_amt_60m', 'gte', 100000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If this device made 2 or more transfers or MFS cash-outs of 10000 Taka or more in the 60 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.dev_big_60m', 'gte', 2), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If there were 3 or more failed logins on this device in the 30 minutes before this one, decline it as an account takeover and keep checking the rest.',
    L('f.dev_fail_30m', 'gte', 3), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the number of different customers who logged in or made transfers on this device in the 60 minutes before this one is 2 or more, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.dev_people_60m', 'gte', 2), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the customer logged in from 3 or more different devices in the 60 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.devices_60m', 'gte', 3), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer has failed to log in 3 or more times in the 25 minutes before this one, decline it as an account takeover and keep checking the rest.',
    L('f.failed_25m', 'gte', 3), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer has failed to log in 1 or more times in the 20 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.failed_logins_20m', 'gte', 1), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer has failed to log in 2 or more times in the 50 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.',
    L('undefined.count.LOGIN.account.50.failed', 'gte', 2), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the memo of the latest earlier transfer from this account contains any of these, ignoring case: "gift", "invest", hold it for the analysts as a social engineering scam and keep checking the rest.',
    L('f.last_memo', 'contains_any', ['gift', 'invest']), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If the memo of the latest earlier transfer or MFS cash-out from this account is "urgent", hold it for the analysts as a social engineering scam and keep checking the rest.',
    L('f.last_out_memo', 'eq', 'urgent'), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If the customer\'s latest password reset was done by "CALL_CENTER", hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.last_reset_method', 'eq', 'CALL_CENTER'), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer changed their device 30 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.mins_since_device_change', 'lte', 30), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer\'s latest failed login was 5 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.mins_since_fail', 'lte', 5), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer\'s latest successful login was more than 120 minutes ago, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.mins_since_login', 'gt', 120), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  [`If the account's latest earlier ${OUT.replace('outgoing payments', 'outgoing payment')} was 2 minutes ago or less, hold it for the analysts as mule activity and keep checking the rest.`,
    L('f.mins_since_out', 'lte', 2), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the customer\'s password was reset 60 minutes ago or less, decline it as an account takeover and keep checking the rest.',
    L('f.mins_since_reset', 'lte', 60), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the new device of the customer\'s latest device change is "D-9", hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.new_device', 'eq', 'D-9'), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  [`If the account made 5 or more ${OUT} in the 60 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.`,
    L('f.out_cnt_60m', 'gte', 5), T('HOLD', 'MULE_ACTIVITY'), false],
  [`If the account made 3 or more ${OUT} in the 25 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.`,
    L('f.out_count_25m', 'gte', 3), T('HOLD', 'MULE_ACTIVITY'), false],
  [`If the account made 3 or more ${OUT} in the 45 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.`,
    L('undefined.count.TRANSFER+MFS_CASHOUT+CARD_TXN+BILL_PAY.account.45.', 'gte', 3), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If the total amount of transfers from this account to payees it had never paid before in the 90 minutes before this one is 50000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.out_new_sum_90m', 'gte', 50000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the sum of the amounts of transfers to payees this customer has never paid before, from the same account in the 90 minutes before this one, is 40000 Taka or more, then decline it as mule activity, freeze the account, and keep checking the rest.',
    L('f.out_new_sum_90m', 'gte', 40000), T('DECLINE', 'MULE_ACTIVITY', true), false],
  [`If the total amount of ${OUT}, from this account in the 30 minutes before this one including this one, is 80000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.`,
    L('f.out_sum_30m_inc', 'gte', 80000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  [`If the total amount of ${OUT} from this account in the 30 minutes before this one, including this one, is 80000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.`,
    L('f.out_sum_30m_inc', 'gte', 80000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  [`If the total amount of ${OUT} from this account in the 30 minutes before this one is 80000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.`,
    L('f.out_sum_30m', 'gte', 80000), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  [`If the total amount of ${OUT} from this account in the 90 minutes before this one is more than 150000 Taka, decline it as an account takeover and keep checking the rest.`,
    L('f.out_sum_90m', 'gt', 150000), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the largest transfer from this account in the 60 minutes before this one is 40000 Taka or more, hold it for the analysts as mule activity and keep checking the rest.',
    L('f.tr_max_60m', 'gte', 40000), T('HOLD', 'MULE_ACTIVITY'), false],

  // ---- structure ----
  ['Hold it for the analysts as mule activity when any one of these is true: the amount is 90000 Taka or more, it is sent by NPSB, or the payee\'s name is "Rakib Traders". Keep checking the rest.',
    any(L('event.amount', 'gte', 90000), L('event.rail', 'eq', 'NPSB'), L('event.counterparty.name', 'eq', 'Rakib Traders')), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If it is not the case that the merchant\'s country is one of "BD", decline it as card testing and keep checking the rest.',
    not(L('event.merchant.country', 'in', ['BD'])), T('DECLINE', 'CARD_TESTING'), false],
  ['If both the amount is 5000 Taka or more and either it is sent by RTGS or it is sent by BEFTN, hold it for the analysts as mule activity and keep checking the rest.',
    all(L('event.amount', 'gte', 5000), any(L('event.rail', 'eq', 'RTGS'), L('event.rail', 'eq', 'BEFTN'))), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.',
    all(), T('APPROVE', 'NONE'), false],
  ['If the customer\'s segment is one of an empty list of values, which is never true, decline it as mule activity and keep checking the rest.',
    L('event.customer.segment', 'in', []), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['Decline it as an account takeover when all of these are true: the customer\'s risk score is 80 or more, and the amount is 1000 Taka or more. Don\'t check any further rules.',
    null, T('DECLINE', 'ACCOUNT_TAKEOVER'), true],
// ---- second batch: other sentence shapes ----
  ['Hold it for the analysts as mule activity, and keep checking the rest, if the account has made 3 or more MFS cash-outs in the 10 minutes before this one.',
    L('f.cashouts_10m', 'gte', 3), T('HOLD', 'MULE_ACTIVITY'), false],
  ['When both the customer is a student and the amount is 25000 Taka or more, hold it for the analysts with no fraud reason. Keep checking the rest.',
    all(L('event.customer.segment', 'eq', 'STUDENT'), L('event.amount', 'gte', 25000)), T('HOLD', 'NONE'), false],
  ['Decline it as card testing and don\'t check any further rules whenever this card made 3 or more card payments in the 5 minutes before this one.',
    L('f.card_cnt_5m', 'gte', 3), T('DECLINE', 'CARD_TESTING'), true],
  ['If any one of these is true: the merchant\'s country is none of these: "BD", the card was used online, or the amount is 100 Taka or less, then hold it for the analysts as card testing and keep checking the rest.',
    any(L('event.merchant.country', 'not_in', ['BD']), L('event.entry_mode', 'eq', 'ONLINE'), L('event.amount', 'lte', 100)), T('HOLD', 'CARD_TESTING'), false],
  ['If it is not the case that either the payee\'s bank is "Eastern Bank" or the payee\'s bank is "City Bank", hold it for the analysts as mule activity and keep checking the rest.',
    not(any(L('event.counterparty.bank', 'eq', 'Eastern Bank'), L('event.counterparty.bank', 'eq', 'City Bank'))), T('HOLD', 'MULE_ACTIVITY'), false],
  ['Approve it with no fraud reason and don\'t check any further rules if the customer\'s segment is "BUSINESS".',
    L('event.customer.segment', 'eq', 'BUSINESS'), T('APPROVE', 'NONE'), true],
  ['If the customer\'s age band is "18-25" and the amount is 40000 Taka or more, hold it for the analysts as a social engineering scam and keep checking the rest.',
    all(L('event.customer.age_band', 'eq', '18-25'), L('event.amount', 'gte', 40000)), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['If the device used is "D-ff02", decline it as an account takeover and keep checking the rest.',
    L('event.device_id', 'eq', 'D-ff02'), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the account has made at least 2 bill payments in the 20 minutes before this one, hold it for the analysts with no fraud reason and keep checking the rest.',
    L('f.bills_20m', 'gte', 2), T('HOLD', 'NONE'), false],
  ['If the number of transfers or MFS cash-outs of at least 10000 Taka made from this device in the 60 minutes before this one is 2 or more, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.dev_big_60m', 'gte', 2), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the event is a card payment and the amount is 5000 Taka or more, hold it for the analysts as card testing and keep checking the rest.',
    all(L('event.type', 'eq', 'CARD_TXN'), L('event.amount', 'gte', 5000)), T('HOLD', 'CARD_TESTING'), false],
  ['If the payee\'s account is "X-771", the payment should be declined as mule activity, and don\'t check any further rules.',
    L('event.counterparty.account_id', 'eq', 'X-771'), T('DECLINE', 'MULE_ACTIVITY'), true],
  ['If the amount is 75000 Taka or more, then put it on hold for the analysts as mule activity and keep checking the rest.',
    L('event.amount', 'gte', 75000), T('HOLD', 'MULE_ACTIVITY'), false],
  ['If it is not the case that both the customer is elderly and the amount is less than 1000 Taka, approve it with no fraud reason and keep checking the rest.',
    not(all(L('event.customer.segment', 'eq', 'ELDERLY'), L('event.amount', 'lt', 1000))), T('APPROVE', 'NONE'), false],
  ['If the merchant\'s category is one of "JEWELRY", "ELECTRONICS" or "GIFT_CARDS", and the card was used online, decline it as card testing and keep checking the rest.',
    all(L('event.merchant.category', 'in', ['JEWELRY', 'ELECTRONICS', 'GIFT_CARDS']), L('event.entry_mode', 'eq', 'ONLINE')), T('DECLINE', 'CARD_TESTING'), false],
  ['If the customer\'s home city is "Dhaka", approve it with no fraud reason and keep checking the rest.',
    L('event.customer.home_geo', 'eq', 'Dhaka'), T('APPROVE', 'NONE'), false],
  ['If it was made in the customer\'s home city, approve it with no fraud reason and keep checking the rest.',
    L('txn.geo_is_home', 'eq', true), T('APPROVE', 'NONE'), false],
  ['If whether it was made in the customer\'s home city is false, hold it for the analysts as an account takeover and keep checking the rest.',
    L('txn.geo_is_home', 'eq', false), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer\'s latest device change moved the account to "D-77", decline it as an account takeover and keep checking the rest.',
    L('f.new_device', 'eq', 'D-77'), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the account balance before this payment is less than 5000 Taka, hold it for the analysts with no fraud reason and keep checking the rest.',
    L('account.balance', 'lt', 5000), T('HOLD', 'NONE'), false],
  ['If the customer failed to log in 4 or more times in the 30 minutes before this one, decline it as an account takeover, freeze the account, and keep checking the rest.',
    L('f.failed_logins_30m', 'gte', 4), T('DECLINE', 'ACCOUNT_TAKEOVER', true), false],
  ['If the rail is something other than "INTERNAL", hold it for the analysts with no fraud reason and keep checking the rest.',
    L('event.rail', 'neq', 'INTERNAL'), T('HOLD', 'NONE'), false],
  ['If the amount is 1000 Taka or more and the customer\'s SIM was swapped 30 minutes ago or less, and the customer\'s password was reset 30 minutes ago or less, decline it as an account takeover and keep checking the rest.',
    all(L('event.amount', 'gte', 1000), L('f.mins_since_sim_swap', 'lte', 30), L('f.mins_since_reset', 'lte', 30)), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['If the customer\'s account was opened less than 90 days ago, hold it for the analysts as mule activity and keep checking the rest.',
    L('event.customer.account_age_days', 'lt', 90), T('HOLD', 'MULE_ACTIVITY'), false],
  ['Hold it for the analysts as a dormant reactivation when all of these are true: the customer was last active 180 days ago or more, the amount is 10000 Taka or more, and either it is sent by NPSB or it is an MFS cash-out. Keep checking the rest.',
    all(L('event.customer.last_active_days', 'gte', 180), L('event.amount', 'gte', 10000), any(L('event.rail', 'eq', 'NPSB'), L('event.type', 'eq', 'MFS_CASHOUT'))), T('HOLD', 'DORMANT_REACTIVATION'), false],
];

module.exports = { cases };
if (require.main === module) {
let pass = 0, fail = 0;
const strip = (c) => JSON.parse(JSON.stringify(c));
for (const [text, when, then, stop] of cases) {
  const r = parseRule(text);
  const problems = [];
  if (when !== null && JSON.stringify(strip(r.when)) !== JSON.stringify(when)) problems.push(`when\n     got ${JSON.stringify(r.when)}\n     exp ${JSON.stringify(when)}`);
  if (when === null) {
    // risk score: undefined fact for the unknown part
    const leaves = JSON.stringify(r.when);
    if (!/undefined\./.test(leaves) || !/event\.amount/.test(leaves)) problems.push(`when (unknown fact) got ${leaves}`);
  }
  if (JSON.stringify(r.then) !== JSON.stringify(then)) problems.push(`then got ${JSON.stringify(r.then)} exp ${JSON.stringify(then)}`);
  if (r.stop !== stop) problems.push(`stop got ${r.stop} exp ${stop}`);
  if (problems.length) {
    fail++;
    console.log(`FAIL: ${text}\n   ${problems.join('\n   ')}\n   cond: ${r.debug.condText}\n   issues: ${r.issues.join('; ')}`);
  } else pass++;
}
console.log(`parser: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
}
