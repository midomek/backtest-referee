// Price series from Coingecko, as [{ t (unix sec, bar end), c (close), v (volume or null) }] sorted by time.
//   { coin: '<coingecko id>' }  -> /coins/{id}/market_chart (aggregated market price; hourly <= 90 days on public access, daily otherwise)
//   { mint: '<solana address>' } -> deepest Solana stablecoin pool -> /onchain/.../ohlcv/{hour|day} (paged; 180 days on public access)
import { get } from './cg.js';

const DAY = 86_400_000;

async function topPool(mint) {
  const j = await get(`/onchain/networks/solana/tokens/${mint}/pools`, { page: 1 }, DAY);
  const pools = (j?.data || []).map((p) => ({ address: p.attributes.address, name: p.attributes.name, liq: Number(p.attributes.reserve_in_usd) || 0 }));
  const stable = pools.filter((p) => /USDC|USDT|USD1|PYUSD/.test(p.name.split(' / ')[1] || ''));
  return (stable.length ? stable : pools).sort((a, b) => b.liq - a.liq)[0] || null;
}

async function poolSeries(pool, interval, days) {
  const tf = interval === 'day' ? 'day' : 'hour'; const step = tf === 'day' ? 86400 : 3600;
  const out = new Map(); let before = Math.floor(Date.now() / 1000); const stop = before - days * 86400;
  for (let page = 0; page < 30 && before > stop; page++) {
    let j;
    try { j = await get(`/onchain/networks/solana/pools/${pool}/ohlcv/${tf}`, { limit: 1000, before_timestamp: before, token: 'base' }, page === 0 ? 30 * 60_000 : 7 * DAY); }
    catch (e) { if (/401|403/.test(e.message)) break; throw e; }
    const l = j?.data?.attributes?.ohlcv_list || []; if (!l.length) break;
    for (const [t, , , , c, v] of l) out.set(t + step, { t: t + step, c, v });
    const oldest = l[l.length - 1][0]; if (oldest >= before) break; before = oldest;
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

async function coinSeries(id, interval) {
  // public access: days<=90 gives hourly points, longer ranges give daily points
  const days = interval === 'hour' ? 90 : 365;
  const j = await get(`/coins/${id}/market_chart`, { vs_currency: 'usd', days }, interval === 'hour' ? 30 * 60_000 : 6 * 3600_000);
  const vol = new Map((j?.total_volumes || []).map(([t, v]) => [Math.round(t / 1000), v]));
  const pts = (j?.prices || []).map(([t, c]) => ({ t: Math.round(t / 1000), c, v: vol.get(Math.round(t / 1000)) ?? null }));
  // drop the last, still-forming point
  return pts.slice(0, -1);
}

/** Resolve a universe spec into a list of assets with labels. */
export async function resolveUniverse(universe) {
  if (Array.isArray(universe)) return universe.map((a) => ({ ...a, label: a.label || a.coin || `${a.mint.slice(0, 4)}…${a.mint.slice(-4)}` }));
  const m = await get('/coins/markets', { vs_currency: 'usd', category: universe.category, per_page: Math.min(100, (universe.top || 10) * 2), page: 1 }, DAY);
  return m.slice(0, universe.top || 10).map((c) => ({ coin: c.id, label: c.symbol.toUpperCase() }));
}

export async function series(asset, interval, { days = 400 } = {}) {
  if (asset.coin) return { label: asset.label || asset.coin, source: `Coingecko /coins/${asset.coin}/market_chart`, points: await coinSeries(asset.coin, interval) };
  const p = await topPool(asset.mint);
  if (!p) return { label: asset.label, source: 'no Solana pool found', points: [] };
  return { label: asset.label || p.name, source: `Coingecko onchain pool ${p.address} (${p.name})`, points: await poolSeries(p.address, interval, days) };
}
