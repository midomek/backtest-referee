// CLI: node src/cli.js register <rule.json> | test <ruleHash> | list | example
import fs from 'node:fs';
import { EXAMPLE } from './rule.js';
import { register, all, recordTest, familyContext } from './registry.js';
import { backtest } from './engine.js';
import { keyMode } from './cg.js';

const [cmd, arg] = process.argv.slice(2);
const pct = (x) => (x == null ? '   n/a ' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`);
console.error(`Coingecko: ${keyMode()}`);
if (cmd === 'example') console.log(JSON.stringify(EXAMPLE, null, 2));
else if (cmd === 'register') {
  const r = register(JSON.parse(fs.readFileSync(arg, 'utf8')));
  console.log(`${r.alreadyRegistered ? 'already registered' : 'registered'}: ${r.ruleHash}\n${r.description}\nvariant ${r.variantNumber} of family ${r.familyHash.slice(0, 12)}`);
} else if (cmd === 'test') {
  const reg = all().find((r) => r.ruleHash.startsWith(arg || '#'));
  if (!reg) { console.log('register the rule first (node src/cli.js register rule.json), then test it by hash'); process.exit(1); }
  const res = await backtest(reg.rule, { log: (m) => console.error('  ' + m) });
  recordTest(reg.ruleHash, res);
  const ctx = familyContext(reg.ruleHash);
  console.log(`\n${reg.description}`);
  for (const p of ['discovery', 'test-1', 'test-2']) { const s = res.results[p], b = res.background[p]; console.log(`${p.padEnd(10)} trades ${String(s.n || 0).padStart(4)}  mean ${pct(s.mean)}  median ${pct(s.median)}  win ${s.n ? Math.round(s.winRate * 100) + '%' : ' - '}  | buy-any-bar ${pct(b.mean)}`); }
  console.log(`\nVERDICT: ${res.verdict.verdict} — ${res.verdict.summary}`);
  for (const c of res.verdict.checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.text}`);
  if (ctx?.warning) console.log(`\n⚠ ${ctx.warning}`);
} else if (cmd === 'anchor') {
  const { anchorMemo } = await import('./anchor.js');
  const { verifyMemo } = await import('./solana.js');
  const { attachSolana, memoText } = await import('./registry.js');
  const cluster = (process.argv.find((a) => a.startsWith('--cluster=')) || '--cluster=devnet').split('=')[1];
  const reg = all().find((r) => r.ruleHash.startsWith(arg || '#'));
  if (!reg) { console.log('register the rule first'); process.exit(1); }
  const tx = await anchorMemo(memoText(reg.ruleHash), { cluster, log: (m) => console.error('  ' + m) });
  for (let i = 0; i < 10; i++) {
    const v = await verifyMemo(tx.signature, reg.ruleHash, cluster);
    if (v.ok) { attachSolana(reg.ruleHash, { signature: tx.signature, cluster, signer: v.signer }); console.log(`anchored on ${cluster} at ${v.blockTime}: ${v.explorer}`); process.exit(0); }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log(`sent ${tx.signature} but could not verify yet; retry: node src/cli.js anchor ${arg} --cluster=${cluster}`);
} else if (cmd === 'list') {
  for (const r of all()) console.log(`${r.ruleHash.slice(0, 12)} v${r.variantNumber} ${r.solana ? 'on-chain' : 'local  '} ${r.tests.map((t) => t.verdict).join(',') || 'untested'} | ${r.description}`);
} else console.log('usage: node src/cli.js example | register <rule.json> | test <hash-prefix> | list');
