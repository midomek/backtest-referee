// Pre-registration registry (data/registry.jsonl). A rule must be registered (frozen) before it can be tested.
// Each registration records the rule, its hashes, when it was frozen and (optionally) the Solana transaction that
// put "BTREF1 <ruleHash>" on-chain via the Memo program, which anyone can verify on an explorer.
// Re-tuned variants share a familyHash; the referee counts them and warns about trying many variants.
import fs from 'node:fs';
import path from 'node:path';
import { normalise, ruleHash, familyHash, describe } from './rule.js';

const FILE = path.resolve('data', 'registry.jsonl');
fs.mkdirSync(path.dirname(FILE), { recursive: true });
const read = () => (fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const append = (o) => fs.appendFileSync(FILE, JSON.stringify(o) + '\n');

export const MEMO_PREFIX = 'BTREF1';
export const memoText = (hash) => `${MEMO_PREFIX} ${hash}`;

export function all() {
  const rows = read(); const regs = new Map();
  for (const r of rows) {
    if (r.kind === 'register') regs.set(r.ruleHash, { ...r, tests: [], solana: null });
    else if (r.kind === 'solana' && regs.has(r.ruleHash)) regs.get(r.ruleHash).solana = r;
    else if (r.kind === 'test' && regs.has(r.ruleHash)) regs.get(r.ruleHash).tests.push(r);
  }
  return [...regs.values()];
}

export function register(raw) {
  const rule = normalise(raw); const h = ruleHash(rule), f = familyHash(rule);
  const existing = all().find((r) => r.ruleHash === h);
  if (existing) return { ...existing, alreadyRegistered: true };
  const family = all().filter((r) => r.familyHash === f);
  const row = { kind: 'register', ruleHash: h, familyHash: f, rule, description: describe(rule), registeredAt: new Date().toISOString(), variantNumber: family.length + 1 };
  append(row);
  return { ...row, tests: [], solana: null };
}

export function attachSolana(hash, { signature, cluster = 'mainnet-beta', signer }) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(signature || '')) throw new Error('invalid transaction signature');
  if (!all().some((r) => r.ruleHash === hash)) throw new Error('unknown rule');
  const row = { kind: 'solana', ruleHash: hash, signature, cluster, signer: signer || null, at: new Date().toISOString() };
  append(row); return row;
}

export function recordTest(hash, result) {
  const row = { kind: 'test', ruleHash: hash, at: new Date().toISOString(), verdict: result.verdict.verdict, test: result.results.test, discovery: result.results.discovery };
  append(row); return row;
}

/** How many variants of the same idea were registered and how many were already tested before this one. */
export function familyContext(hash) {
  const regs = all(); const me = regs.find((r) => r.ruleHash === hash); if (!me) return null;
  const fam = regs.filter((r) => r.familyHash === me.familyHash);
  const testedBefore = fam.filter((r) => r.ruleHash !== hash && r.tests.length && r.tests[0].at < (me.tests[0]?.at || '9999')).length;
  return { variants: fam.length, testedBefore, warning: testedBefore >= 1 ? `This is variant ${me.variantNumber} of the same idea, and ${testedBefore} earlier variant(s) were already tested. If you changed numbers after seeing a test, the test is no longer clean: with k tries, the best one looks good by chance. Treat a PASS here as weak.` : null };
}
