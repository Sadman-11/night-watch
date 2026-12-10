'use strict';
/**
 * Facts & features (Rule Language §1.5, §1.6, §2).
 *
 * History entries (in seq order) look like:
 *   { seq, type, t (epoch s), ev (raw event) }
 * A feature is computed for the *current* event `cur` = { seq, type, t, ev }.
 * Value `undefined` means "missing" (reported as null in facts).
 */
const { dhakaDay, dhakaHour, parseDate } = require('./util');

const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];

// ---- keys -----------------------------------------------------------------
const present = (v) => v !== undefined && v !== null;
const KEY = {
  account: (ev) => ev.account_id,
  customer: (ev) => (ev.customer ? ev.customer.id : undefined),
  card: (ev) => ev.card_id,
  device: (ev) => ev.device_id,
  payee: (ev) => (ev.counterparty ? ev.counterparty.account_id : undefined),
};
// "values of different types differ"
const typed = (v) => (typeof v) + ':' + String(v);
const sameVal = (a, b) => typeof a === typeof b && a === b;

// ---- feature specification table ------------------------------------------
// measure: count | sum | max | distinct | since | last
const F = {};
function def(name, spec) { F[name] = Object.assign({ name, inc: false, filter: null, window: null }, spec); }

def('f.agents_90m', { measure: 'distinct', field: 'agent_id', kinds: ['MFS_CASHOUT'], key: 'account', window: 90, inc: true });
def('f.bills_20m', { measure: 'count', kinds: ['BILL_PAY'], key: 'account', window: 20 });
def('f.card_30m', { measure: 'count', kinds: ['CARD_TXN'], key: 'card', window: 30 });
def('f.card_cnt_5m', { measure: 'count', kinds: ['CARD_TXN'], key: 'card', window: 5 });
def('f.card_count_10m', { measure: 'count', kinds: ['CARD_TXN'], key: 'card', window: 10 });
def('f.card_max_120m', { measure: 'max', kinds: ['CARD_TXN'], key: 'card', window: 120, inc: true });
def('f.card_max_30m', { measure: 'max', kinds: ['CARD_TXN'], key: 'card', window: 30 });
def('f.card_txn_15m', { measure: 'count', kinds: ['CARD_TXN'], key: 'card', window: 15 });
def('f.cash_count_60m', { measure: 'count', kinds: ['MFS_CASHOUT'], key: 'customer', window: 60 });
def('f.cash_max_45m', { measure: 'max', kinds: ['MFS_CASHOUT'], key: 'account', window: 45 });
def('f.cashouts_10m', { measure: 'count', kinds: ['MFS_CASHOUT'], key: 'account', window: 10 });
def('f.cp_senders_30m', { measure: 'distinct', field: 'account_id', kinds: ['TRANSFER'], key: 'payee', window: 30, inc: true });
def('f.cust_amt_60m', { measure: 'sum', kinds: ['TRANSFER', 'LOGIN'], key: 'customer', window: 60 });
def('f.dev_big_60m', { measure: 'count', kinds: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', window: 60, filter: 'amount_gte_10000' });
def('f.dev_fail_30m', { measure: 'count', kinds: ['LOGIN'], key: 'device', window: 30, filter: 'failed' });
def('f.dev_people_60m', { measure: 'distinct', field: 'customer.id', kinds: ['LOGIN', 'TRANSFER'], key: 'device', window: 60 });
def('f.devices_60m', { measure: 'distinct', field: 'device_id', kinds: ['LOGIN'], key: 'customer', window: 60 });
def('f.failed_25m', { measure: 'count', kinds: ['LOGIN'], key: 'customer', window: 25, filter: 'failed' });
for (const n of [20, 30, 45, 60]) def(`f.failed_logins_${n}m`, { measure: 'count', kinds: ['LOGIN'], key: 'customer', window: n, filter: 'failed' });
def('f.last_memo', { measure: 'last', field: 'memo', kinds: ['TRANSFER'], key: 'account' });
def('f.last_out_memo', { measure: 'last', field: 'memo', kinds: ['TRANSFER', 'MFS_CASHOUT'], key: 'account' });
def('f.last_reset_method', { measure: 'last', field: 'method', kinds: ['PASSWORD_RESET'], key: 'customer' });
def('f.mins_since_device_change', { measure: 'since', kinds: ['DEVICE_CHANGE'], key: 'customer' });
def('f.mins_since_fail', { measure: 'since', kinds: ['LOGIN'], key: 'customer', filter: 'failed' });
def('f.mins_since_login', { measure: 'since', kinds: ['LOGIN'], key: 'customer', filter: 'succeeded' });
def('f.mins_since_out', { measure: 'since', kinds: OUT4, key: 'account' });
def('f.mins_since_reset', { measure: 'since', kinds: ['PASSWORD_RESET'], key: 'customer' });
def('f.mins_since_sim_swap', { measure: 'since', kinds: ['SIM_SWAP'], key: 'customer' });
def('f.new_device', { measure: 'last', field: 'new_device_id', kinds: ['DEVICE_CHANGE'], key: 'customer' });
def('f.out_cnt_60m', { measure: 'count', kinds: OUT4, key: 'account', window: 60 });
for (const n of [10, 15, 20, 25, 30]) def(`f.out_count_${n}m`, { measure: 'count', kinds: OUT4, key: 'account', window: n });
def('f.out_new_sum_90m', { measure: 'sum', kinds: ['TRANSFER'], key: 'account', window: 90, filter: 'new_payee' });
def('f.out_sum_30m_inc', { measure: 'sum', kinds: OUT4, key: 'account', window: 30, inc: true });
for (const n of [15, 30, 60, 90]) def(`f.out_sum_${n}m`, { measure: 'sum', kinds: OUT4, key: 'account', window: n });
def('f.payers_60m', { measure: 'distinct', field: 'account_id', kinds: ['TRANSFER'], key: 'payee', window: 60 });
def('f.senders_15m', { measure: 'distinct', field: 'account_id', kinds: ['TRANSFER'], key: 'payee', window: 15, inc: true });
def('f.senders_to_cp_60m', { measure: 'distinct', field: 'account_id', kinds: ['TRANSFER'], key: 'payee', window: 60, inc: true });
def('f.small_card_10m', { measure: 'count', kinds: ['CARD_TXN'], key: 'card', window: 10, filter: 'amount_lte_100' });
def('f.tr_max_60m', { measure: 'max', kinds: ['TRANSFER'], key: 'account', window: 60 });

for (const s of Object.values(F)) s.kindSet = new Set(s.kinds);

const FILTERS = {
  failed: (ev) => ev.success === false,
  succeeded: (ev) => ev.success === true,
  amount_gte_10000: (ev) => typeof ev.amount === 'number' && ev.amount >= 10000,
  amount_lte_100: (ev) => typeof ev.amount === 'number' && ev.amount <= 100,
  new_payee: (ev) => !ev.counterparty || ev.counterparty.first_seen === undefined || ev.counterparty.first_seen === null,
};

function getField(ev, field) {
  if (field === 'customer.id') return ev.customer ? ev.customer.id : undefined;
  return ev[field];
}

function computeFeature(spec, history, cur) {
  const keyFn = KEY[spec.key];
  const k = keyFn(cur.ev);
  if (!present(k)) return undefined; // current event has no value at the key
  const filter = spec.filter ? FILTERS[spec.filter] : null;
  const lo = spec.window !== null ? cur.t - spec.window * 60 : -Infinity;
  const qualifies = (h) => spec.kindSet.has(h.type) && sameVal(keyFn(h.ev), k) && (!filter || filter(h.ev));

  if (spec.measure === 'since' || spec.measure === 'last') {
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (!qualifies(h)) continue;
      if (spec.measure === 'since') return Math.floor((cur.t - h.t) / 60);
      const v = getField(h.ev, spec.field);
      return present(v) ? v : undefined;
    }
    return undefined;
  }

  // windowed aggregates: [t - W, t]
  const items = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.t < lo) break; // history is in seq order and ts strictly increases with seq
    if (h.t > cur.t) continue;
    if (qualifies(h)) items.push(h.ev);
  }
  if (spec.inc && spec.kindSet.has(cur.type) && (!filter || filter(cur.ev))) items.push(cur.ev);

  switch (spec.measure) {
    case 'count': return items.length;
    case 'sum': {
      let s = 0;
      for (const ev of items) if (typeof ev.amount === 'number') s += ev.amount;
      return s;
    }
    case 'max': {
      let m;
      for (const ev of items) if (typeof ev.amount === 'number' && (m === undefined || ev.amount > m)) m = ev.amount;
      return m;
    }
    case 'distinct': {
      const set = new Set();
      for (const ev of items) { const v = getField(ev, spec.field); if (present(v)) set.add(typed(v)); }
      return set.size;
    }
    default: return undefined;
  }
}

// ---- built-in facts ---------------------------------------------------------
const BUILTINS = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

/**
 * ctx: { cur, history, balanceBefore, confirmedFraud:Set }
 * Built-ins are only ever computed for money-out events (the only ones reaching the rule engine).
 */
function computeBuiltin(name, ctx) {
  const { cur } = ctx;
  const ev = cur.ev;
  const isTransfer = cur.type === 'TRANSFER';
  switch (name) {
    case 'account.balance': return ctx.balanceBefore;
    case 'txn.hour': return dhakaHour(ev.ts);
    case 'txn.geo_is_home':
      if (!present(ev.geo)) return undefined;
      return ev.customer ? ev.geo === ev.customer.home_geo : undefined;
    case 'txn.amount_pct_of_monthly_avg': {
      const avg = ev.customer ? ev.customer.avg_monthly_out : undefined;
      if (typeof ev.amount !== 'number' || typeof avg !== 'number') return undefined;
      return Number((BigInt(ev.amount) * 100n) / BigInt(Math.max(1, avg)));
    }
    case 'counterparty.is_new':
      if (!isTransfer) return undefined;
      return ev.counterparty.first_seen === null || ev.counterparty.first_seen === undefined;
    case 'counterparty.first_seen_days': {
      if (!isTransfer) return undefined;
      const fs = ev.counterparty.first_seen;
      if (!present(fs)) return undefined;
      const d = parseDate(fs);
      return d === null ? undefined : dhakaDay(ev.ts) - d;
    }
    case 'counterparty.confirmed_fraud':
      if (!isTransfer) return undefined;
      return ctx.confirmedFraud.has(typed(ev.counterparty.account_id));
    case 'counterparty.mins_since_beneficiary_add': {
      if (!isTransfer) return undefined;
      const payee = ev.counterparty.account_id;
      const cust = ev.customer ? ev.customer.id : undefined;
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const h = ctx.history[i];
        if (h.type !== 'BENEFICIARY_ADD') continue;
        if (!h.ev.customer || !sameVal(h.ev.customer.id, cust)) continue;
        if (!h.ev.beneficiary || !sameVal(h.ev.beneficiary.account_id, payee)) continue;
        return Math.floor((cur.t - h.t) / 60);
      }
      return undefined;
    }
    default: return undefined;
  }
}

function isKnownFact(name) {
  return BUILTINS.has(name) || Object.prototype.hasOwnProperty.call(F, name);
}

/** Value of any fact keyword for the current event; undefined = missing. */
function factValue(name, ctx, cache) {
  if (cache.has(name)) return cache.get(name);
  let v;
  if (name.startsWith('event.')) {
    v = ctx.cur.ev;
    for (const p of name.slice(6).split('.')) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) { v = undefined; break; }
      if (!Object.prototype.hasOwnProperty.call(v, p)) { v = undefined; break; }
      v = v[p];
    }
    if (v !== null && typeof v === 'object') v = undefined; // only scalars are comparable
    if (v === null) v = undefined;
  } else if (BUILTINS.has(name)) {
    v = computeBuiltin(name, ctx);
  } else if (Object.prototype.hasOwnProperty.call(F, name)) {
    v = computeFeature(F[name], ctx.history, ctx.cur);
  } else {
    v = undefined; // not in the keyword table => missing
  }
  cache.set(name, v);
  return v;
}

module.exports = { FEATURES: F, BUILTINS, OUT4, factValue, isKnownFact, typed };
