'use strict';
const { isObj, isInt, isStr, isBool, parseTs, parseDate } = require('./util');

const EVENT_TYPES = new Set([
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN',
  'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT',
  'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER',
]);
const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(['TRANSFER', 'CARD_TXN', 'MFS_CASHOUT', 'BILL_PAY']);
const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);
const ENTRY_MODES = new Set(['ONLINE', 'POS']);
const VERDICTS = new Set(['FRAUD', 'LEGIT']);

class VErr extends Error { constructor(code) { super(code); this.code = code; } }
const MISSING = () => new VErr('MISSING_FIELD');
const INVALID = () => new VErr('INVALID_FIELD');

// --- field helpers: absent or null => MISSING_FIELD, wrong type/value => INVALID_FIELD
function req(o, k) { const v = o[k]; if (v === undefined || v === null) throw MISSING(); return v; }
function str(o, k) { const v = req(o, k); if (!isStr(v)) throw INVALID(); return v; }
function int(o, k, min) { const v = req(o, k); if (!isInt(v) || (min !== undefined && v < min)) throw INVALID(); return v; }
function bool(o, k) { const v = req(o, k); if (!isBool(v)) throw INVALID(); return v; }
function obj(o, k) { const v = req(o, k); if (!isObj(v)) throw INVALID(); return v; }
function oneOf(o, k, set) { const v = req(o, k); if (!isStr(v) || !set.has(v)) throw INVALID(); return v; }
function ts(o, k) { const v = req(o, k); if (parseTs(v) === null) throw INVALID(); return v; }

function customer(e) {
  const c = obj(e, 'customer');
  str(c, 'id');
  oneOf(c, 'segment', SEGMENTS);
  oneOf(c, 'age_band', AGE_BANDS);
  int(c, 'account_age_days', 0);
  int(c, 'last_active_days', 0);
  int(c, 'avg_monthly_out', 0);
  str(c, 'home_geo');
}
function money(e) { str(e, 'account_id'); int(e, 'amount', 1); }
function memo(e) { if (e.memo !== undefined && e.memo !== null && !isStr(e.memo)) throw INVALID(); }

function ruleset(rs) {
  // Rulesets are always well-formed per the spec; check only what we rely on.
  if (!isObj(rs)) throw INVALID();
  const rules = req(rs, 'rules');
  if (!Array.isArray(rules)) throw INVALID();
  for (const r of rules) if (!isObj(r)) throw INVALID();
}

/**
 * Stateless validation. Returns null when valid, else the error code.
 */
function validateEvent(e) {
  try {
    str(e, 'session_id');
    int(e, 'seq', 1);
    const type = req(e, 'type');
    if (!isStr(type)) throw INVALID();
    if (!EVENT_TYPES.has(type)) throw new VErr('UNKNOWN_TYPE');
    const t = ts(e, 'ts');
    const r = ts(e, 'received_at');
    if (parseTs(r) < parseTs(t)) throw INVALID(); // received_at is never earlier than ts

    switch (type) {
      case 'SESSION_START': {
        if (e.seq !== 1) throw INVALID();
        const c = obj(e, 'config');
        const ns = ts(c, 'night_start'); const ne = ts(c, 'night_end');
        if (parseTs(ne) < parseTs(ns)) throw INVALID();
        int(c, 'hold_capacity_per_hour', 0);
        int(c, 'gap_timeout_ms', 0);
        const accts = req(c, 'accounts');
        if (!Array.isArray(accts)) throw INVALID();
        const seen = new Set();
        for (const a of accts) {
          if (!isObj(a)) throw INVALID();
          const id = str(a, 'account_id'); str(a, 'customer_id'); int(a, 'balance', 0);
          if (seen.has(id)) throw INVALID();
          seen.add(id);
        }
        ruleset(req(c, 'rules'));
        break;
      }
      case 'RULES_UPDATE': ruleset(req(e, 'rules')); break;
      case 'SESSION_END': break;
      case 'ANALYST_VERDICT': int(e, 'ref_seq', 1); oneOf(e, 'verdict', VERDICTS); break;
      case 'BENEFICIARY_ADD': {
        customer(e);
        const b = obj(e, 'beneficiary'); str(b, 'account_id'); str(b, 'bank'); str(b, 'name');
        break;
      }
      case 'BILL_PAY': customer(e); money(e); str(e, 'biller_category'); break;
      case 'CARD_TXN': {
        customer(e); money(e); str(e, 'card_id');
        const m = obj(e, 'merchant'); str(m, 'id'); str(m, 'category'); str(m, 'country');
        oneOf(e, 'entry_mode', ENTRY_MODES);
        break;
      }
      case 'DEVICE_CHANGE': customer(e); str(e, 'old_device_id'); str(e, 'new_device_id'); break;
      case 'LOGIN': customer(e); str(e, 'device_id'); str(e, 'geo'); bool(e, 'success'); break;
      case 'MFS_CASHOUT': customer(e); money(e); str(e, 'agent_id'); str(e, 'geo'); memo(e); break;
      case 'PASSWORD_RESET': customer(e); str(e, 'device_id'); str(e, 'method'); break;
      case 'REMITTANCE_IN': customer(e); money(e); str(e, 'source_country'); break;
      case 'SALARY_CREDIT': customer(e); money(e); str(e, 'source'); break;
      case 'SIM_SWAP': customer(e); break;
      case 'TRANSFER': {
        customer(e); money(e);
        oneOf(e, 'rail', RAILS);
        str(e, 'device_id'); str(e, 'geo');
        const cp = obj(e, 'counterparty');
        str(cp, 'account_id'); str(cp, 'bank'); str(cp, 'name');
        if (!Object.prototype.hasOwnProperty.call(cp, 'first_seen')) throw MISSING();
        if (cp.first_seen !== null && parseDate(cp.first_seen) === null) throw INVALID();
        memo(e);
        break;
      }
      default: throw new VErr('UNKNOWN_TYPE');
    }
    return null;
  } catch (err) {
    if (err instanceof VErr) return err.code;
    throw err;
  }
}

/** Fields that make up an event's identity for duplicate detection (received_at excluded). */
const TYPE_FIELDS = {
  ANALYST_VERDICT: ['ref_seq', 'verdict'],
  BENEFICIARY_ADD: ['customer', 'beneficiary'],
  BILL_PAY: ['customer', 'account_id', 'amount', 'biller_category'],
  CARD_TXN: ['customer', 'account_id', 'amount', 'card_id', 'merchant', 'entry_mode'],
  DEVICE_CHANGE: ['customer', 'old_device_id', 'new_device_id'],
  LOGIN: ['customer', 'device_id', 'geo', 'success'],
  MFS_CASHOUT: ['customer', 'account_id', 'amount', 'agent_id', 'geo', 'memo'],
  PASSWORD_RESET: ['customer', 'device_id', 'method'],
  REMITTANCE_IN: ['customer', 'account_id', 'amount', 'source_country'],
  RULES_UPDATE: ['rules'],
  SALARY_CREDIT: ['customer', 'account_id', 'amount', 'source'],
  SESSION_END: [],
  SESSION_START: ['config'],
  SIM_SWAP: ['customer'],
  TRANSFER: ['customer', 'account_id', 'amount', 'rail', 'device_id', 'geo', 'counterparty', 'memo'],
};

module.exports = { validateEvent, TYPE_FIELDS, EVENT_TYPES, MONEY_IN, MONEY_OUT, RAILS, SEGMENTS, AGE_BANDS };
