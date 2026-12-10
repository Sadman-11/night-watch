'use strict';
/**
 * Replays night files (Night_Watch_Night_0.json format) against a running service and
 * compares status + every graded field (decision, reason_codes, matched_rules, actions,
 * balance_after, each facts value). explanation is not graded.
 *
 * usage: node test/replay.js [baseUrl] night.json [night2.json ...]
 */
const fs = require('fs');

const base = process.argv[2] && /^https?:/.test(process.argv[2]) ? process.argv[2] : 'http://127.0.0.1:8080';
const files = process.argv.slice(2).filter((a) => !/^https?:/.test(a));

async function post(ev) {
  const t0 = Date.now();
  const r = await fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof ev === 'string' ? ev : JSON.stringify(ev) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch (_) { body = text; }
  return { status: r.status, body, ms: Date.now() - t0 };
}

function compare(exp, got, where) {
  const errs = [];
  if (exp.status !== got.status) errs.push(`${where}: status ${got.status} != ${exp.status} (${JSON.stringify(got.body)})`);
  const e = exp.body || {}, g = got.body || {};
  for (const k of ['error', 'decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after']) {
    if (k in e || (k === 'balance_after' && e[k] !== undefined)) {
      if (JSON.stringify(e[k] ?? null) !== JSON.stringify(g[k] ?? null)) errs.push(`${where}: ${k} ${JSON.stringify(g[k])} != ${JSON.stringify(e[k])}`);
    }
  }
  if (e.facts) for (const [k, v] of Object.entries(e.facts)) {
    const gv = g.facts ? g.facts[k] : undefined;
    if (JSON.stringify(v) !== JSON.stringify(gv ?? null)) errs.push(`${where}: fact ${k} ${JSON.stringify(gv)} != ${JSON.stringify(v)}`);
  }
  return errs;
}

async function runNight(file, sessionSuffix) {
  const night = JSON.parse(fs.readFileSync(file, 'utf8'));
  const dels = night.deliveries.map((d) => {
    const ev = JSON.parse(JSON.stringify(d.event));
    if (sessionSuffix && ev && typeof ev === 'object' && ev.session_id) ev.session_id += sessionSuffix;
    return Object.assign({}, d, { event: ev });
  });
  const waves = night.waves || [];
  let checks = 0;
  const errs = [];
  let i = 0;
  while (i < dels.length) {
    const d = dels[i];
    if (d.wave === 'seq' || d.block === undefined) {
      const got = await post(d.event);
      checks++;
      errs.push(...compare(d, got, `${night.night} seq ${d.event.seq}`));
      i++;
      continue;
    }
    // collect the block
    const blk = d.block;
    const group = [];
    while (i < dels.length && dels[i].block === blk && dels[i].wave === d.wave) group.push(dels[i++]);
    const order = (waves[blk] && waves[blk].order) || group.map((g) => g.event.seq);
    const bySeq = new Map();
    for (const g of group) { if (!bySeq.has(g.event.seq)) bySeq.set(g.event.seq, []); bySeq.get(g.event.seq).push(g); }
    const ps = [];
    for (const s of order) {
      const list = bySeq.get(s) || [];
      const g = list.shift();
      if (!g) continue;
      ps.push(post(g.event).then((got) => ({ g, got })));
      await new Promise((r) => setTimeout(r, 20));
    }
    for (const { g, got } of await Promise.all(ps)) { checks++; errs.push(...compare(g, got, `${night.night} seq ${g.event.seq}`)); }
  }
  return { night: night.night, checks, errs };
}

(async () => {
  const suffix = '-' + Date.now().toString(36);
  let fail = 0, total = 0;
  for (const f of files) {
    const r = await runNight(f, suffix);
    total += r.checks;
    fail += r.errs.length;
    console.log(`${r.night}: ${r.checks} deliveries, ${r.errs.length} mismatches`);
    for (const e of r.errs) console.log('  ' + e);
  }
  console.log(fail ? `FAIL (${fail} mismatches)` : `PASS (${total} deliveries)`);
  process.exitCode = fail ? 1 : 0;
})();
