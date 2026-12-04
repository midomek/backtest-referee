// Verify an on-chain pre-registration: the transaction must exist, succeed, carry the Memo "BTREF1 <ruleHash>"
// and have a block time. Uses a public Solana RPC (override with SOLANA_RPC_URL).
import { memoText } from './registry.js';

const RPC = { 'mainnet-beta': process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com' };

export async function verifyMemo(signature, ruleHash, cluster = 'mainnet-beta') {
  const r = await fetch(RPC[cluster] || RPC['mainnet-beta'], { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }) });
  const j = await r.json();
  const tx = j?.result;
  if (!tx) return { ok: false, reason: 'transaction not found (yet) on ' + cluster };
  if (tx.meta?.err) return { ok: false, reason: 'transaction failed' };
  const want = memoText(ruleHash);
  const memo = (tx.meta?.logMessages || []).find((l) => l.includes('Memo') && l.includes(want));
  if (!memo) return { ok: false, reason: `memo "${want}" not found in the transaction logs` };
  const signer = tx.transaction?.message?.accountKeys?.[0] || null;
  return { ok: true, blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null, slot: tx.slot, signer, explorer: `https://solscan.io/tx/${signature}${cluster === 'devnet' ? '?cluster=devnet' : ''}` };
}
