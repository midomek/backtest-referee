// Honest backtest engine.
// - Signals use only data up to and including bar i; entry at the close of bar i (the next tradable price on hourly/daily data).
// - One position per asset at a time (no overlapping trades); exit after `hold` bars or earlier on stop/take (checked on closes).
// - Every trade is net of the round-trip cost.
// - Time split: discovery = first `split.discovery` of the calendar range; the rest is the test, reported as two halves.
// - Background: buying at EVERY bar with the same hold and cost (what the market gave anyway) per period.
// - Verdict rules are fixed in code and shown to the user: PASS only if both test halves have >= MIN_N trades, mean > 0,
//   median > 0, beat the background, and the test is still positive without its 3 best trades.
import { series, resolveUniverse } from './data.js';

export const MIN_N = 20;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function stats(r) {
  if (!r.length) return { n: 0 };
  const s = [...r].sort((a, b) => a - b); const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = r.length > 1 ? Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1)) : 0;
  const no3 = s.slice(0, Math.max(0, s.length - 3));
  return { n: r.length, mean, median: median(r), winRate: r.filter((x) => x > 0).length / r.length, worst: s[0], best: s[s.length - 1], sd, se: r.length > 1 ? sd / Math.sqrt(r.length) : null, meanWithoutTop3: no3.length ? no3.reduce((a, b) => a + b, 0) / no3.length : null };
}

function signalAt(rule, pts, i, cache) {
  const s = rule.signal; const c = (k) => pts[k].c;
  if (s.type === 'drop_sigma' || s.type === 'drop_pct' || s.type === 'rise_pct') {
    if (i - s.lookback < 0) return false;
    const r = c(i) / c(i - s.lookback) - 1;
    if (s.type === 'drop_pct') return r <= -s.pct;
    if (s.type === 'rise_pct') return r >= s.pct;
    const win = rule.interval === 'hour' ? 720 : 90; // 30 days of bars for the volatility estimate (past only)
    if (i - s.lookback - win < 0) return false;
    let sum = 0, sum2 = 0, n = 0;
    for (let k = i - s.lookback - win + 1; k <= i - s.lookback; k++) { const x = Math.log(c(k) / c(k - 1)); sum += x; sum2 += x * x; n++; }
    const sd = Math.sqrt(Math.max(0, (sum2 - sum * sum / n) / (n - 1))) * Math.sqrt(s.lookback);
    return sd > 0 && Math.log(c(i) / c(i - s.lookback)) <= -s.sigma * sd;
  }
  if (s.type === 'ma_cross_up') {
    if (i - s.slow < 0) return false;
    const ma = (len, end) => { let t = 0; for (let k = end - len + 1; k <= end; k++) t += c(k); return t / len; };
    return ma(s.fast, i - 1) <= ma(s.slow, i - 1) && ma(s.fast, i) > ma(s.slow, i);
  }
  if (s.type === 'volume_spike') {
    if (i - s.lookback < 0 || pts[i].v == null) return false;
    let t = 0, n = 0; for (let k = i - s.lookback; k < i; k++) if (pts[k].v != null) { t += pts[k].v; n++; }
    return n > 0 && pts[i].v >= s.mult * (t / n);
  }
  return false;
}

function tradeFrom(rule, pts, i) {
  const entry = pts[i].c; const { hold, stop, take } = rule.exit;
  const last = Math.min(pts.length - 1, i + hold);
  if (last <= i || i + hold > pts.length - 1) return null; // not enough future data: no trade (no peeking, no partial holds)
  for (let k = i + 1; k <= last; k++) {
    const r = pts[k].c / entry - 1;
    if (stop != null && r <= -stop) return { exitBar: k, gross: r, why: 'stop' };
    if (take != null && r >= take) return { exitBar: k, gross: r, why: 'take' };
  }
  return { exitBar: last, gross: pts[last].c / entry - 1, why: 'time' };
}

export async function backtest(rule, { log = () => {} } = {}) {
  const assets = await resolveUniverse(rule.universe);
  const data = [];
  for (const a of assets) { const s = await series(a, rule.interval); data.push(s); log(`${s.label}: ${s.points.length} ${rule.interval} bars from ${s.source}`); }
  const usable = data.filter((d) => d.points.length > 50);
  if (!usable.length) throw new Error('no usable price history for this universe');
  const t0 = Math.min(...usable.map((d) => d.points[0].t)), t1 = Math.max(...usable.map((d) => d.points.at(-1).t));
  const cut = t0 + (t1 - t0) * rule.split.discovery, mid = cut + (t1 - cut) / 2;
  const period = (t) => (t < cut ? 'discovery' : t < mid ? 'test-1' : 'test-2');
  const trades = [], background = { discovery: [], 'test-1': [], 'test-2': [] };
  for (const d of usable) {
    const pts = d.points;
    let busyUntil = -1;
    for (let i = 1; i < pts.length; i++) {
      // background: every bar, same hold and cost
      const b = tradeFrom(rule, pts, i); if (b) background[period(pts[i].t)].push(b.gross - rule.cost);
      if (i <= busyUntil || !signalAt(rule, pts, i)) continue;
      const tr = tradeFrom(rule, pts, i); if (!tr) continue;
      busyUntil = tr.exitBar;
      trades.push({ asset: d.label, t: pts[i].t, exitT: pts[tr.exitBar].t, entry: pts[i].c, exit: pts[tr.exitBar].c, gross: tr.gross, net: tr.gross - rule.cost, why: tr.why, period: period(pts[i].t) });
    }
  }
  trades.sort((a, b) => a.t - b.t);
  const by = (p) => trades.filter((x) => x.period === p).map((x) => x.net);
  const res = { discovery: stats(by('discovery')), 'test-1': stats(by('test-1')), 'test-2': stats(by('test-2')), test: stats([...by('test-1'), ...by('test-2')]) };
  const bg = Object.fromEntries(Object.entries(background).map(([k, v]) => [k, stats(v)]));
  const verdict = judge(res, bg);
  return { assets: usable.map((d) => ({ label: d.label, bars: d.points.length, source: d.source, from: d.points[0].t, to: d.points.at(-1).t })), range: { from: t0, to: t1, cut, mid }, results: res, background: bg, trades, verdict };
}

export function judge(res, bg) {
  const checks = [];
  const add = (ok, text) => checks.push({ ok, text });
  for (const p of ['test-1', 'test-2']) {
    const s = res[p], b = bg[p];
    add(s.n >= MIN_N, `${p}: at least ${MIN_N} trades (has ${s.n || 0})`);
    add(s.n > 0 && s.mean > 0, `${p}: mean net return > 0 (${fmt(s.mean)})`);
    add(s.n > 0 && s.median > 0, `${p}: median net return > 0 (${fmt(s.median)})`);
    add(s.n > 0 && b.n > 0 && s.mean > b.mean, `${p}: beats buying at any bar (${fmt(s.mean)} vs ${fmt(b.mean)})`);
  }
  add(res.test.n > 3 && res.test.meanWithoutTop3 > 0, `test: still positive without its 3 best trades (${fmt(res.test.meanWithoutTop3)})`);
  const enough = res['test-1'].n >= MIN_N && res['test-2'].n >= MIN_N;
  const pass = checks.every((c) => c.ok);
  return { verdict: pass ? 'PASS' : enough ? 'FAIL' : 'INCONCLUSIVE', checks, summary: pass ? 'The rule held up on data it was not designed on.' : enough ? 'The rule did not hold up on the test period.' : `Too few test trades to judge (need ${MIN_N} in each half).` };
}
const fmt = (x) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`);
