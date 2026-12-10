'use strict';
/**
 * Benchmarks LLM models as rule compilers against the known answers of our test suites.
 *   POLLINATIONS_API_KEY=... node scripts/llm-bench.js [suite=heldout|parser|all] model1 model2 ...
 * Scores exact `when` (undefined.* facts compared as "undefined"), plus then/stop where known.
 */
const { llmCompile, PROVIDER } = require('../src/compiler/llm');
const heldout = require('../test/heldout.test.js').cases;
const parser = require('../test/parser.test.js').cases;

const suite = ['heldout', 'parser', 'all'].includes(process.argv[2]) ? process.argv[2] : 'heldout';
const models = process.argv.slice(2).filter((a) => !['heldout', 'parser', 'all'].includes(a));
const CONC = +(process.env.BENCH_CONC || 6);

const norm = (c) => JSON.stringify(c, (k, v) => (k === 'fact' && typeof v === 'string' && v.startsWith('undefined') ? 'undefined' : v));

let cases = [];
if (suite !== 'parser') cases.push(...heldout.map(([t, w]) => ({ t, w })));
if (suite !== 'heldout') cases.push(...parser.map(([t, w, th, st]) => ({ t, w, th, st })));

async function bench(model) {
  const lat = [];
  let right = 0, wrongWhen = 0, wrongOut = 0, failed = 0;
  const fails = [];
  const q = cases.slice();
  async function worker() {
    while (q.length) {
      const c = q.shift();
      const t0 = Date.now();
      const r = await llmCompile(c.t, { model, timeoutMs: 20000, fallback: process.env.BENCH_FALLBACK ? undefined : '' });
      lat.push(Date.now() - t0);
      if (!r) { failed++; continue; }
      const whenOk = c.w === null || c.w === 'UNDEF' ? /undefined/.test(JSON.stringify(r.when)) : norm(r.when) === norm(c.w);
      const outOk = !c.th || (JSON.stringify(r.then) === JSON.stringify(c.th) && r.stop === c.st);
      if (whenOk && outOk) right++;
      else {
        if (!whenOk) wrongWhen++; else wrongOut++;
        fails.push(`  ${c.t.slice(0, 110)}\n     got ${JSON.stringify(r.when)} ${JSON.stringify(r.then)} stop=${r.stop}`);
      }
    }
  }
  await Promise.all([...Array(CONC)].map(worker));
  lat.sort((a, b) => a - b);
  const p = (x) => lat[Math.min(lat.length - 1, Math.floor(x * lat.length))];
  console.log(`${model.padEnd(32)} right ${right}/${cases.length}  wrong-when ${wrongWhen}  wrong-outcome ${wrongOut}  failed ${failed}  p50 ${p(0.5)}ms p90 ${p(0.9)}ms max ${lat[lat.length - 1]}ms`);
  if (process.env.BENCH_VERBOSE) fails.forEach((f) => console.log(f));
}

(async () => {
  if (PROVIDER === 'none') { console.log('set POLLINATIONS_API_KEY or GEMINI_API_KEY'); return; }
  for (const m of models) await bench(m);
})();
