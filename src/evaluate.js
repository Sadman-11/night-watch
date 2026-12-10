'use strict';
/** Condition evaluation (Rule Language §1.3, §1.4). Every condition is exactly true or false. */
const { factValue } = require('./features');

const scalarType = (v) => {
  const t = typeof v;
  return t === 'string' || t === 'number' || t === 'boolean' ? t : null;
};
const norm = (s) => s.normalize('NFC').toLowerCase();

function leaf(c, ctx, cache) {
  const fv = factValue(c.fact, ctx, cache);
  const missing = fv === undefined || fv === null;
  if (c.op === 'is_missing') return missing;
  if (missing) return false;
  const v = c.value;
  const ft = scalarType(fv);
  if (ft === null) return false;
  switch (c.op) {
    case 'eq': return scalarType(v) === ft && fv === v;
    case 'neq': return scalarType(v) === ft && fv !== v;
    case 'gt': return ft === 'number' && typeof v === 'number' && fv > v;
    case 'gte': return ft === 'number' && typeof v === 'number' && fv >= v;
    case 'lt': return ft === 'number' && typeof v === 'number' && fv < v;
    case 'lte': return ft === 'number' && typeof v === 'number' && fv <= v;
    case 'in': return Array.isArray(v) && v.some((x) => scalarType(x) === ft && x === fv);
    case 'not_in': return Array.isArray(v) && !v.some((x) => scalarType(x) === ft && x === fv);
    case 'contains_any': {
      if (ft !== 'string' || !Array.isArray(v)) return false;
      const hay = norm(fv);
      return v.some((x) => typeof x === 'string' && hay.includes(norm(x)));
    }
    default: return false;
  }
}

function evalCond(c, ctx, cache) {
  if (!c || typeof c !== 'object') return false;
  if (Array.isArray(c.all)) { for (const x of c.all) if (!evalCond(x, ctx, cache)) return false; return true; }
  if (Array.isArray(c.any)) { for (const x of c.any) if (evalCond(x, ctx, cache)) return true; return false; }
  if (c.not !== undefined) return !evalCond(c.not, ctx, cache);
  if (typeof c.fact === 'string') return leaf(c, ctx, cache);
  return false;
}

/** All fact keywords a condition reads, in order of appearance. */
function collectFacts(c, out) {
  if (!c || typeof c !== 'object') return out;
  if (Array.isArray(c.all)) c.all.forEach((x) => collectFacts(x, out));
  else if (Array.isArray(c.any)) c.any.forEach((x) => collectFacts(x, out));
  else if (c.not !== undefined) collectFacts(c.not, out);
  else if (typeof c.fact === 'string' && !out.includes(c.fact)) out.push(c.fact);
  return out;
}

module.exports = { evalCond, collectFacts };
