'use strict';
/**
 * Dataset tracking: records every request the grader sends (and our answer), per session.
 *
 *  TRACK=0              disable tracking completely
 *  TRACK_DIR=./track    also append one JSONL file per session (async, off the hot path)
 *  TRACK_MAX_PER_SESSION (default 5000) in-memory cap per session
 *  TRACK_MAX_SESSIONS    (default 2000) in-memory cap on sessions (oldest dropped)
 */
const fs = require('fs');
const path = require('path');

const ENABLED = process.env.TRACK !== '0';
const DIR = process.env.TRACK_DIR || '';
const MAX_PER = +(process.env.TRACK_MAX_PER_SESSION || 5000);
const MAX_SESS = +(process.env.TRACK_MAX_SESSIONS || 2000);

const logs = new Map(); // session_id -> { first, last, night, counts, entries[] }
const totals = { requests: 0, byStatus: {}, byType: {}, startedAt: new Date().toISOString() };

if (ENABLED && DIR) { try { fs.mkdirSync(DIR, { recursive: true }); } catch (_) { /* ignore */ } }
const streams = new Map();

function safeName(id) { return String(id).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || '_'; }

function record(sessionId, rec) {
  totals.requests++;
  totals.byStatus[rec.status] = (totals.byStatus[rec.status] || 0) + 1;
  if (rec.type) totals.byType[rec.type] = (totals.byType[rec.type] || 0) + 1;
  if (!ENABLED) return;
  const id = typeof sessionId === 'string' ? sessionId : '_unparsed';
  let L = logs.get(id);
  if (!L) {
    if (logs.size >= MAX_SESS) logs.delete(logs.keys().next().value);
    L = { session_id: id, first_seen: rec.at, last_seen: rec.at, requests: 0, counts: {}, ruleset_versions: [], accounts: null, entries: [] };
    logs.set(id, L);
  }
  L.last_seen = rec.at;
  L.requests++;
  const k = `${rec.status}${rec.body && rec.body.error ? ':' + rec.body.error : rec.body && rec.body.decision ? ':' + rec.body.decision : ''}`;
  L.counts[k] = (L.counts[k] || 0) + 1;
  const ev = rec.event;
  if (ev && typeof ev === 'object') {
    if (ev.type === 'SESSION_START' && ev.config) {
      if (Array.isArray(ev.config.accounts)) L.accounts = ev.config.accounts.map((a) => a && a.account_id);
      if (ev.config.rules && ev.config.rules.version) L.ruleset_versions.push(ev.config.rules.version);
    }
    if (ev.type === 'RULES_UPDATE' && ev.rules && ev.rules.version) L.ruleset_versions.push(ev.rules.version);
  }
  if (L.entries.length < MAX_PER) L.entries.push(rec);
  if (DIR) {
    let st = streams.get(id);
    if (!st) { st = fs.createWriteStream(path.join(DIR, safeName(id) + '.jsonl'), { flags: 'a' }); st.on('error', () => {}); streams.set(id, st); }
    st.write(JSON.stringify(rec) + '\n');
  }
}

function drop(id) {
  logs.delete(id);
  const st = streams.get(id);
  if (st) { st.end(); streams.delete(id); }
}

function list() {
  return [...logs.values()].map((L) => ({
    session_id: L.session_id, first_seen: L.first_seen, last_seen: L.last_seen, requests: L.requests,
    ruleset_versions: L.ruleset_versions, accounts: L.accounts, outcomes: L.counts,
  }));
}

function get(id) { return logs.get(id) || null; }

/** Export a session in the same shape as Night_Watch_Night_0.json (deliveries in arrival order). */
function exportNight(id) {
  const L = logs.get(id);
  if (!L) return null;
  return {
    night: id,
    path: 'recorded',
    deliveries: L.entries.map((e) => ({ event: e.event, raw: e.raw, arrived_at: e.at, status: e.status, body: e.body, ms: e.ms })),
  };
}

module.exports = { record, drop, list, get, exportNight, totals, ENABLED };
