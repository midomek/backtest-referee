// Write a rule fingerprint to Solana WITHOUT a browser wallet: a local keypair signs a Memo-program transaction.
// Default cluster: devnet (free test SOL via airdrop). No dependencies: ed25519 from node:crypto, hand-built legacy tx.
//   node src/cli.js anchor <hash-prefix> [--cluster=devnet|mainnet-beta]
// The keypair is created on first use at data/anchor-keypair-<cluster>.json (git-ignored, never share it).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const RPC = { devnet: 'https://api.devnet.solana.com', 'mainnet-beta': process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com' };
const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function b58encode(buf) {
  let x = 0n; for (const b of buf) x = x * 256n + BigInt(b);
  let s = ''; while (x > 0n) { s = ALPHA[Number(x % 58n)] + s; x /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}
export function b58decode(str) {
  let x = 0n; for (const c of str) { const i = ALPHA.indexOf(c); if (i < 0) throw new Error('bad base58'); x = x * 58n + BigInt(i); }
  const out = []; while (x > 0n) { out.unshift(Number(x % 256n)); x /= 256n; }
  for (const c of str) { if (c === '1') out.unshift(0); else break; }
  return Buffer.from(out);
}
const shortvec = (n) => { const o = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };

function keypair(cluster) {
  const file = path.resolve('data', `anchor-keypair-${cluster}.json`);
  if (fs.existsSync(file)) { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return { priv: crypto.createPrivateKey({ key: j.privateJwk, format: 'jwk' }), pub: Buffer.from(j.publicKey, 'base64') }; }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ publicKey: pub.toString('base64'), address: b58encode(pub), privateJwk: privateKey.export({ format: 'jwk' }) }), { mode: 0o600 });
  return { priv: privateKey, pub };
}

async function rpc(cluster, method, params) {
  const r = await fetch(RPC[cluster], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(`${method}: ${j.error.message}`); return j.result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function anchorMemo(memo, { cluster = 'devnet', log = () => {} } = {}) {
  const { priv, pub } = keypair(cluster); const address = b58encode(pub);
  let bal = (await rpc(cluster, 'getBalance', [address, { commitment: 'confirmed' }])).value;
  log(`signer ${address} on ${cluster}, balance ${bal / 1e9} SOL`);
  if (bal < 10_000) {
    if (cluster !== 'devnet') throw new Error(`fund ${address} with a little SOL first (about 0.001 SOL is plenty)`);
    log('requesting a devnet airdrop (free test SOL)…');
    let sig;
    try { sig = await rpc(cluster, 'requestAirdrop', [address, 50_000_000]); }
    catch (e) { throw new Error(`the devnet RPC faucet is closed: get free test SOL at https://faucet.solana.com (network: Devnet) for ${address}, then run this again`); }
    for (let i = 0; i < 30 && bal < 10_000; i++) { await sleep(2000); bal = (await rpc(cluster, 'getBalance', [address, { commitment: 'confirmed' }])).value; }
    if (bal < 10_000) throw new Error(`airdrop ${sig} not confirmed; devnet faucet may be rate-limited - retry later or use https://faucet.solana.com for ${address}`);
  }
  const { value: { blockhash } } = await rpc(cluster, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const data = Buffer.from(memo, 'utf8');
  // legacy message: header, account keys [signer, memo program], blockhash, 1 instruction (program 1, accounts [0], data)
  const message = Buffer.concat([
    Buffer.from([1, 0, 1]), shortvec(2), pub, b58decode(MEMO_PROGRAM), b58decode(blockhash),
    shortvec(1), Buffer.from([1]), shortvec(1), Buffer.from([0]), shortvec(data.length), data,
  ]);
  const sigBytes = crypto.sign(null, message, priv);
  const tx = Buffer.concat([shortvec(1), sigBytes, message]);
  const signature = await rpc(cluster, 'sendTransaction', [tx.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
  for (let i = 0; i < 30; i++) {
    await sleep(1500);
    const st = (await rpc(cluster, 'getSignatureStatuses', [[signature]])).value[0];
    if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
    if (st && ['confirmed', 'finalized'].includes(st.confirmationStatus)) return { signature, cluster, signer: address };
  }
  return { signature, cluster, signer: address, note: 'sent, not yet confirmed' };
}
