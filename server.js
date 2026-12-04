// Backtest Referee web app (no dependencies): node server.js -> http://localhost:8788
//   GET  /api/language          rule format, signals, example
//   POST /api/register {rule}   freeze a rule -> hash + memo text
//   POST /api/attach {ruleHash, signature, cluster}  verify the Solana memo and attach it
//   POST /api/test {ruleHash}   run the honest backtest for a registered rule
//   GET  /api/rules             registry with verdicts
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { SIGNALS, EXAMPLE, describe, normalise } from './src/rule.js';
import { register, all, attachSolana, recordTest, familyContext, memoText } from './src/registry.js';
import { backtest, MIN_N } from './src/engine.js';
import { verifyMemo } from './src/solana.js';
import { keyMode } from './src/cg.js';

const PORT = Number(process.env.PORT || 8788);
const PUB = path.resolve('public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((ok, no) => { let s = ''; req.on('data', (d) => { s += d; if (s.length > 1e5) no(new Error('too large')); }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(e); } }); });
const running = new Map(); // ruleHash -> promise (avoid duplicate runs)

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/language') return json(res, 200, { signals: Object.fromEntries(Object.entries(SIGNALS).map(([k, v]) => [k, v.params])), example: EXAMPLE, minN: MIN_N, coingecko: keyMode() });
    if (url.pathname === '/api/describe' && req.method === 'POST') { const r = normalise((await body(req)).rule); return json(res, 200, { description: describe(r) }); }
    if (url.pathname === '/api/register' && req.method === 'POST') { const r = register((await body(req)).rule); return json(res, 200, { ...r, memo: memoText(r.ruleHash), family: familyContext(r.ruleHash) }); }
    if (url.pathname === '/api/attach' && req.method === 'POST') {
      const b = await body(req); const v = await verifyMemo(b.signature, b.ruleHash, b.cluster);
      if (!v.ok) return json(res, 400, { error: v.reason });
      attachSolana(b.ruleHash, { signature: b.signature, cluster: b.cluster, signer: v.signer }); return json(res, 200, v);
    }
    if (url.pathname === '/api/anchor' && req.method === 'POST') {
      // server-side anchoring with the local devnet keypair (no browser wallet needed); mainnet only via the user's own wallet
      const { ruleHash } = await body(req);
      if (!all().some((r) => r.ruleHash === ruleHash)) return json(res, 400, { error: 'unknown rule' });
      const { anchorMemo } = await import('./src/anchor.js');
      const tx = await anchorMemo(memoText(ruleHash), { cluster: 'devnet' });
      for (let i = 0; i < 10; i++) {
        const v = await verifyMemo(tx.signature, ruleHash, 'devnet');
        if (v.ok) { attachSolana(ruleHash, { signature: tx.signature, cluster: 'devnet', signer: v.signer }); return json(res, 200, { ...v, signature: tx.signature, cluster: 'devnet' }); }
        await new Promise((r) => setTimeout(r, 2000));
      }
      return json(res, 202, { signature: tx.signature, note: 'sent, verification pending' });
    }
    if (url.pathname === '/api/test' && req.method === 'POST') {
      const { ruleHash } = await body(req);
      const reg = all().find((r) => r.ruleHash === ruleHash);
      if (!reg) return json(res, 400, { error: 'register (freeze) the rule first' });
      if (!running.has(ruleHash)) running.set(ruleHash, backtest(reg.rule).finally(() => setTimeout(() => running.delete(ruleHash), 1000)));
      const result = await running.get(ruleHash); recordTest(ruleHash, result);
      return json(res, 200, { registration: all().find((r) => r.ruleHash === ruleHash), family: familyContext(ruleHash), ...result });
    }
    if (url.pathname === '/api/rules') return json(res, 200, all().reverse());
    const file = path.join(PUB, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
  } catch (e) { json(res, 400, { error: e.message }); }
}).listen(PORT, () => console.log(`Backtest Referee on http://localhost:${PORT} (Coingecko: ${keyMode()})`));
