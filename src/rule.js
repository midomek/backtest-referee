// Strategy rule DSL, validation, canonical form and hashes.
// A rule is plain JSON. Two hashes:
//   ruleHash   = sha256(canonical rule)                         -> exactly this rule
//   familyHash = sha256(canonical rule without numeric settings) -> "the same idea"; re-tuned variants share it
import crypto from 'node:crypto';

export const SIGNALS = {
  drop_sigma: { params: { lookback: [1, 500], sigma: [0.5, 20] }, text: (p) => `price falls by at least ${p.sigma} standard deviations over ${p.lookback} bar${p.lookback === 1 ? '' : 's'}` },
  drop_pct: { params: { lookback: [1, 500], pct: [0.001, 0.99] }, text: (p) => `price falls by at least ${(p.pct * 100).toFixed(1)}% over ${p.lookback} bar${p.lookback === 1 ? '' : 's'}` },
  rise_pct: { params: { lookback: [1, 500], pct: [0.001, 10] }, text: (p) => `price rises by at least ${(p.pct * 100).toFixed(1)}% over ${p.lookback} bar${p.lookback === 1 ? '' : 's'}` },
  ma_cross_up: { params: { fast: [2, 400], slow: [3, 1000] }, text: (p) => `the ${p.fast}-bar average crosses above the ${p.slow}-bar average` },
  volume_spike: { params: { lookback: [2, 500], mult: [1.1, 50] }, text: (p) => `volume is at least ${p.mult}x its ${p.lookback}-bar average` },
};

export const EXAMPLE = {
  name: 'Buy SOL after a 4-sigma hourly drop',
  universe: [{ coin: 'solana' }],
  interval: 'hour',
  signal: { type: 'drop_sigma', lookback: 1, sigma: 4 },
  exit: { hold: 24, stop: null, take: null },
  cost: 0.004,
  split: { discovery: 0.6 },
};

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}
const sha = (o) => crypto.createHash('sha256').update(JSON.stringify(canon(o))).digest('hex');

/** Validate and normalise a rule. Throws with a readable message. */
export function normalise(r) {
  const err = (m) => { throw new Error(`invalid rule: ${m}`); };
  if (!r || typeof r !== 'object') err('not an object');
  const universe = Array.isArray(r.universe) ? r.universe : r.universe?.category ? r.universe : err('universe must be a list of {coin} / {mint} or {category, top}');
  if (Array.isArray(universe)) {
    if (!universe.length || universe.length > 40) err('universe needs 1-40 assets');
    for (const a of universe) if (!(typeof a.coin === 'string' || typeof a.mint === 'string')) err('each asset needs "coin" (Coingecko id) or "mint" (Solana token address)');
  }
  const interval = r.interval === 'day' ? 'day' : r.interval === 'hour' ? 'hour' : err('interval must be "hour" or "day"');
  const s = r.signal || err('signal missing'); const def = SIGNALS[s.type] || err(`signal.type must be one of ${Object.keys(SIGNALS).join(', ')}`);
  const signal = { type: s.type };
  for (const [k, [lo, hi]] of Object.entries(def.params)) { const v = Number(s[k]); if (!(v >= lo && v <= hi)) err(`signal.${k} must be between ${lo} and ${hi}`); signal[k] = v; }
  if (s.type === 'ma_cross_up' && signal.fast >= signal.slow) err('fast average must be shorter than slow');
  const hold = Number(r.exit?.hold); if (!(hold >= 1 && hold <= 2000)) err('exit.hold must be 1-2000 bars');
  const num = (x, lo, hi, name) => (x == null || x === '' ? null : Number(x) >= lo && Number(x) <= hi ? Number(x) : err(`${name} must be between ${lo} and ${hi}`));
  const exit = { hold, stop: num(r.exit?.stop, 0.001, 0.99, 'exit.stop'), take: num(r.exit?.take, 0.001, 100, 'exit.take') };
  const cost = num(r.cost ?? 0.004, 0, 0.2, 'cost');
  const discovery = num(r.split?.discovery ?? 0.6, 0.2, 0.9, 'split.discovery');
  return { name: String(r.name || 'unnamed rule').slice(0, 120), universe, interval, signal, exit, cost, split: { discovery } };
}

export function ruleHash(rule) { const { name, ...rest } = rule; return sha(rest); }
export function familyHash(rule) {
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => k === 'type' || typeof v !== 'number').map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? strip(v) : v]));
  return sha({ universe: rule.universe, interval: rule.interval, signal: strip(rule.signal), exit: { stop: rule.exit.stop != null, take: rule.exit.take != null } });
}

/** One-line plain-English description. */
export function describe(rule) {
  const u = Array.isArray(rule.universe) ? rule.universe.map((a) => a.coin || `${a.mint.slice(0, 4)}…${a.mint.slice(-4)}`).join(', ') : `top ${rule.universe.top || 10} of ${rule.universe.category}`;
  const ex = [`hold ${rule.exit.hold} ${rule.interval}s`]; if (rule.exit.stop) ex.push(`stop −${(rule.exit.stop * 100).toFixed(1)}%`); if (rule.exit.take) ex.push(`take +${(rule.exit.take * 100).toFixed(1)}%`);
  return `On ${rule.interval}ly data for ${u}: buy when ${SIGNALS[rule.signal.type].text(rule.signal)}; ${ex.join(', ')}; ${(rule.cost * 100).toFixed(2)}% round-trip cost.`;
}
