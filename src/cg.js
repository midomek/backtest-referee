// Coingecko API client (REST). Works with a Demo key, a paid/Analyst key, or no key (public limits).
// Key comes from env COINGECKO_API_KEY (never committed). Responses are cached on disk under .cache/ so
// backtests are reproducible and we stay inside rate limits.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Key: env COINGECKO_API_KEY, or a local file (env COINGECKO_KEY_FILE, default ~/.ssh/coingecko.txt). Never commit keys.
function readKey() {
  if (process.env.COINGECKO_API_KEY) return process.env.COINGECKO_API_KEY.trim();
  const f = process.env.COINGECKO_KEY_FILE || path.join(process.env.HOME || process.env.USERPROFILE || '', '.ssh', 'coingecko.txt');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; }
}
const KEY = readKey();
// Hackathon keys are Analyst plan -> pro-api host. Set COINGECKO_PLAN=demo for a free Demo key.
const PRO = KEY && (process.env.COINGECKO_PLAN || 'analyst') !== 'demo';
const BASE = PRO ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
const HEADER = PRO ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
// without a key the onchain endpoints are served by GeckoTerminal's public API (same data, Coingecko-owned)
const ONCHAIN_PUBLIC = 'https://api.geckoterminal.com/api/v2';
const CACHE = path.resolve('.cache');
fs.mkdirSync(CACHE, { recursive: true });
const MIN_GAP_MS = KEY ? (PRO ? 150 : 2100) : 2600; // ~400 rpm analyst, ~30 rpm demo/public
let last = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function raw(url, headers = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const r = await fetch(url, { headers: { accept: 'application/json', ...headers } });
    if (r.status === 429) { await sleep(15_000 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error(`Coingecko ${r.status} ${url.replace(/x_cg[^&]*/, '')}`);
    return r.json();
  }
  throw new Error(`Coingecko rate limit ${url}`);
}

/** GET a Coingecko REST path, e.g. get('/coins/markets', { vs_currency: 'usd' }). ttlMs = cache lifetime. */
export async function get(p, params = {}, ttlMs = 5 * 60_000) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();
  const onchain = p.startsWith('/onchain/');
  const url = onchain && !KEY ? `${ONCHAIN_PUBLIC}${p.replace('/onchain', '')}${qs ? `?${qs}` : ''}` : `${BASE}${p}${qs ? `?${qs}` : ''}`;
  const file = path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex') + '.json');
  if (ttlMs > 0 && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < ttlMs) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = await raw(url, KEY ? { [HEADER]: KEY } : {});
  fs.writeFileSync(file, JSON.stringify(data));
  return data;
}

export const keyMode = () => (KEY ? (PRO ? 'pro/analyst key' : 'demo key') : 'no key (public limits)');
