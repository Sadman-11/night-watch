'use strict';
/**
 * Night Watch HTTP service: GET /health, POST /decide (+ optional dataset tracking endpoints).
 * Zero dependencies: node:http only.
 */
const http = require('http');
const crypto = require('crypto');
const { parseJsonStrict } = require('./util');
const engine = require('./engine');
const tracker = require('./tracker');
const llm = require('./compiler/llm');

const PORT = +(process.env.PORT || 8080);
const MAX_BODY = +(process.env.MAX_BODY_BYTES || 2 * 1024 * 1024);
const LOG_REQUESTS = process.env.LOG_REQUESTS === '1';
const TRACK_TOKEN = process.env.TRACK_TOKEN || crypto.randomBytes(12).toString('hex');

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function authorized(req, url) {
  const tok = url.searchParams.get('token') || req.headers['x-track-token'] || '';
  const a = Buffer.from(String(tok)); const b = Buffer.from(TRACK_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handleDecide(req, res, raw) {
  const t0 = process.hrtime.bigint();
  const at = new Date().toISOString();
  const parsed = parseJsonStrict(raw);
  let result;
  let ev = null;
  if (!parsed.ok || parsed.value === null || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    result = { status: 400, body: { error: 'MALFORMED_JSON' } };
  } else {
    ev = parsed.value;
    try {
      result = await engine.decide(ev);
    } catch (e) {
      console.error('decide error', e);
      result = { status: 500, body: { error: 'INTERNAL' } };
    }
  }
  send(res, result.status, result.body);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const sid = ev && typeof ev.session_id === 'string' ? ev.session_id : null;
  tracker.record(sid, {
    at, ms: Math.round(ms * 10) / 10,
    seq: ev ? ev.seq : null, type: ev ? ev.type : null,
    status: result.status, body: result.body,
    event: ev, raw: ev ? undefined : raw.slice(0, 2000),
  });
  if (LOG_REQUESTS) {
    console.log(`${sid} #${ev && ev.seq} ${ev && ev.type} -> ${result.status} ${result.body.decision || result.body.error} ${ms.toFixed(1)}ms`);
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) return send(res, 200, { status: 'ok' });

  if (path === '/decide' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return send(res, 400, { error: 'MALFORMED_JSON' });
      handleDecide(req, res, Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => { try { send(res, 400, { error: 'MALFORMED_JSON' }); } catch (_) { /* ignore */ } });
    return undefined;
  }

  // ---- dataset tracking (token protected) ----
  if (path.startsWith('/track') && req.method === 'GET') {
    if (!authorized(req, url)) return send(res, 401, { error: 'UNAUTHORIZED' });
    if (path === '/track' || path === '/track/sessions') {
      return send(res, 200, { totals: tracker.totals, tracking: tracker.ENABLED, sessions: tracker.list() });
    }
    let m = /^\/track\/sessions\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const L = tracker.get(id);
      const s = engine.sessions.get(id);
      if (!L && !s) return send(res, 404, { error: 'NOT_FOUND' });
      return send(res, 200, { state: s ? engine.sessionSummary(s) : null, log: L });
    }
    m = /^\/track\/sessions\/([^/]+)\/night$/.exec(path);
    if (m) {
      const n = tracker.exportNight(decodeURIComponent(m[1]));
      return n ? send(res, 200, n) : send(res, 404, { error: 'NOT_FOUND' });
    }
    return send(res, 404, { error: 'NOT_FOUND' });
  }

  if (path === '/' && req.method === 'GET') {
    return send(res, 200, { service: 'night-watch', endpoints: ['GET /health', 'POST /decide'], llm: llm.enabled() ? llm.MODEL : 'off' });
  }
  return send(res, 404, { error: 'NOT_FOUND' });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;
server.listen(PORT, () => {
  console.log(`night-watch listening on :${PORT} | llm=${llm.enabled() ? llm.MODEL : 'off'} | tracking=${tracker.ENABLED ? 'on' : 'off'}`);
  if (tracker.ENABLED) console.log(`tracking endpoints: GET /track/sessions?token=${process.env.TRACK_TOKEN ? '<TRACK_TOKEN>' : TRACK_TOKEN}`);
});

process.on('uncaughtException', (e) => console.error('uncaught', e));
process.on('unhandledRejection', (e) => console.error('unhandled', e));

module.exports = server;
