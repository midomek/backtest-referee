#!/usr/bin/env node
// Backtest Referee as an MCP server (stdio, JSON-RPC 2.0, no dependencies).
// Add to Claude Code:  claude mcp add backtest-referee -- node /path/to/backtest-referee/mcp.js
// Tools: rule_language, register_rule, attach_onchain_proof, run_test, list_rules
import { SIGNALS, EXAMPLE, describe } from './src/rule.js';
import { register, all, attachSolana, recordTest, familyContext, memoText } from './src/registry.js';
import { backtest, MIN_N } from './src/engine.js';
import { verifyMemo } from './src/solana.js';

const TOOLS = [
  { name: 'rule_language', description: 'Explain the strategy rule format (JSON), the available signals and an example. Call this before writing a rule.', inputSchema: { type: 'object', properties: {} } },
  { name: 'register_rule', description: 'Freeze a strategy rule BEFORE testing it. Returns its hash and the memo text to put on Solana as tamper-proof proof of the time it was frozen. Re-tuned variants of the same idea are counted.', inputSchema: { type: 'object', properties: { rule: { type: 'object', description: 'Rule JSON, see rule_language' } }, required: ['rule'] } },
  { name: 'attach_onchain_proof', description: 'Attach and verify the Solana transaction that carries the rule hash in a Memo (signed in the web app with Phantom).', inputSchema: { type: 'object', properties: { ruleHash: { type: 'string' }, signature: { type: 'string' }, cluster: { type: 'string', enum: ['mainnet-beta', 'devnet'] } }, required: ['ruleHash', 'signature'] } },
  { name: 'run_test', description: 'Run the honest backtest on Coingecko data for a REGISTERED rule: discovery/test time split, costs, buy-any-bar background, fixed PASS/FAIL/INCONCLUSIVE checks, and an overfitting warning if variants were tried. Every number comes from the data.', inputSchema: { type: 'object', properties: { ruleHash: { type: 'string', description: 'hash or unique prefix' } }, required: ['ruleHash'] } },
  { name: 'list_rules', description: 'List registered rules, their on-chain proofs and test verdicts.', inputSchema: { type: 'object', properties: {} } },
];

const pct = (x) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`);
async function call(name, a = {}) {
  if (name === 'rule_language') return { signals: Object.fromEntries(Object.entries(SIGNALS).map(([k, v]) => [k, { params: v.params }])), fields: { universe: 'list of {coin: coingecko id} or {mint: solana token address}, or {category: coingecko category id, top: N}', interval: 'hour | day', exit: '{hold: bars, stop: fraction or null, take: fraction or null}', cost: 'round-trip cost as a fraction (default 0.004)', split: '{discovery: fraction of the time range used to design the rule (default 0.6)}' }, example: EXAMPLE, verdictRules: `PASS needs, in BOTH test halves: >= ${MIN_N} trades, mean > 0, median > 0, better than buying at any bar; and the whole test positive without its 3 best trades.` };
  if (name === 'register_rule') { const r = register(a.rule); return { ruleHash: r.ruleHash, alreadyRegistered: !!r.alreadyRegistered, description: r.description, variantNumber: r.variantNumber, memo: memoText(r.ruleHash), next: 'Optionally sign the memo on Solana in the web app (Phantom), then call run_test.' }; }
  if (name === 'attach_onchain_proof') { const v = await verifyMemo(a.signature, a.ruleHash, a.cluster); if (!v.ok) return { ok: false, reason: v.reason }; attachSolana(a.ruleHash, { signature: a.signature, cluster: a.cluster, signer: v.signer }); return v; }
  if (name === 'run_test') {
    const reg = all().find((r) => r.ruleHash.startsWith(a.ruleHash || '#'));
    if (!reg) return { error: 'Rule not registered. Call register_rule first: testing an unregistered rule is not allowed.' };
    const res = await backtest(reg.rule); recordTest(reg.ruleHash, res); const ctx = familyContext(reg.ruleHash);
    return { rule: describe(reg.rule), frozenAt: reg.registeredAt, onchainProof: reg.solana ? reg.solana.signature : 'none (local registration only)', data: res.assets,
      results: Object.fromEntries(['discovery', 'test-1', 'test-2'].map((p) => [p, { trades: res.results[p].n || 0, mean: pct(res.results[p].mean), median: pct(res.results[p].median), winRate: res.results[p].n ? `${Math.round(res.results[p].winRate * 100)}%` : 'n/a', buyAnyBarMean: pct(res.background[p].mean) }])),
      verdict: res.verdict.verdict, summary: res.verdict.summary, checks: res.verdict.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}: ${c.text}`), overfittingWarning: ctx?.warning || null };
  }
  if (name === 'list_rules') return all().map((r) => ({ ruleHash: r.ruleHash, variant: r.variantNumber, description: r.description, onchain: !!r.solana, verdicts: r.tests.map((t) => t.verdict) }));
  throw new Error(`unknown tool ${name}`);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handle(line); } });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
async function handle(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  const { id, method, params } = m;
  if (id === undefined) return; // notification
  try {
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'backtest-referee', version: '0.1.0' }, instructions: 'Register (freeze) a rule before testing it. Never change numbers after seeing a test without saying so; the referee counts variants.' } });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') { const out = await call(params.name, params.arguments); return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: !!out?.error } }); }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true } }); }
}
