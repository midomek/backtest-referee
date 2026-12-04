// Backtest Referee front end.
const $ = (s, el = document) => el.querySelector(s);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const pct = (x, d = 2) => (x == null || Number.isNaN(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%`);
const cls = (x) => (x == null ? '' : x > 0 ? 'pos' : x < 0 ? 'neg' : '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const RPC = 'https://api.mainnet-beta.solana.com';
let LANG = null, current = null, wallet = null; const charts = {};
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
if (store.get('theme')) document.documentElement.dataset.theme = store.get('theme');
$('#theme').onclick = () => { const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = t; store.set('theme', t); if (current?.result) renderReport(current.result); };
const api = async (p, b) => { const r = await fetch(p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined); const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || r.statusText); return j; };

// ---------- builder ----------
const PRESETS = [['SOL', 'solana'], ['BTC', 'bitcoin'], ['ETH', 'ethereum'], ['JUP', 'jupiter-exchange-solana'], ['BONK', 'bonk'], ['xStocks top 10', 'category:xstocks-ecosystem:10']];
const DEFAULTS = { drop_sigma: { lookback: 1, sigma: 4 }, drop_pct: { lookback: 24, pct: 0.1 }, rise_pct: { lookback: 24, pct: 0.1 }, ma_cross_up: { fast: 20, slow: 50 }, volume_spike: { lookback: 24, mult: 3 } };
const LABELS = { lookback: 'Lookback (bars)', sigma: 'Size (std devs)', pct: 'Move %', fast: 'Fast average (bars)', slow: 'Slow average (bars)', mult: 'Volume multiple' };
function sigParams(type, vals = DEFAULTS[type]) {
  $('#sigparams').innerHTML = Object.keys(LANG.signals[type]).map((k) => `<label>${LABELS[k] || k}<input name="p_${k}" type="number" step="any" value="${k === 'pct' ? vals[k] * 100 : vals[k]}"></label>`).join('');
}
function parseAssets(text) {
  const items = text.split(',').map((s) => s.trim()).filter(Boolean);
  const cat = items.find((s) => s.startsWith('category:'));
  if (cat) { const [, category, top] = cat.split(':'); return { category, top: Number(top || 10) }; }
  return items.map((s) => (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) ? { mint: s } : { coin: s.toLowerCase() }));
}
function buildRule() {
  const f = $('#form'); const v = (n) => f.elements[n]?.value;
  const type = v('type'); const signal = { type };
  for (const k of Object.keys(LANG.signals[type])) signal[k] = k === 'pct' ? Number(v(`p_${k}`)) / 100 : Number(v(`p_${k}`));
  const num = (n, div = 100) => (v(n) === '' || v(n) == null ? null : Number(v(n)) / div);
  return { name: v('name') || 'Untitled rule', universe: parseAssets(v('assets') || ''), interval: v('interval'), signal, exit: { hold: Number(v('hold')), stop: num('stop'), take: num('take') }, cost: num('cost'), split: { discovery: Number(v('discovery')) } };
}
let tDesc;
function onChange() {
  clearTimeout(tDesc);
  tDesc = setTimeout(async () => {
    const rule = buildRule(); $('#json').textContent = JSON.stringify(rule, null, 2);
    try { $('#plain').textContent = (await api('/api/describe', { rule })).description; $('#plain').className = 'plain'; $('#register').disabled = false; }
    catch (e) { $('#plain').textContent = e.message.replace('invalid rule: ', 'Fix: '); $('#plain').className = 'plain warnc'; $('#register').disabled = true; }
  }, 250);
}
function fill(rule) {
  const f = $('#form'); f.elements.name.value = rule.name;
  f.elements.assets.value = Array.isArray(rule.universe) ? rule.universe.map((a) => a.coin || a.mint).join(', ') : `category:${rule.universe.category}:${rule.universe.top}`;
  f.elements.interval.value = rule.interval; f.elements.type.value = rule.signal.type; sigParams(rule.signal.type, rule.signal);
  f.elements.hold.value = rule.exit.hold; f.elements.stop.value = rule.exit.stop ? rule.exit.stop * 100 : ''; f.elements.take.value = rule.exit.take ? rule.exit.take * 100 : '';
  f.elements.cost.value = (rule.cost * 100).toFixed(2); f.elements.discovery.value = String(rule.split.discovery); onChange();
}

// ---------- freeze ----------
$('#register').onclick = async () => {
  try {
    const reg = await api('/api/register', { rule: buildRule() }); current = { reg };
    renderFreeze(); loadRules(); location.hash = '#freeze';
  } catch (e) { $('#plain').textContent = e.message; }
};
function renderFreeze(proof) {
  const r = current.reg; const fam = r.family;
  $('#freezebox').className = 'card freezebox';
  $('#freezebox').innerHTML = `
    <div><p class="label">Rule fingerprint (sha-256 of the canonical rule)</p><div class="hash">${r.ruleHash}</div></div>
    <p class="muted small" style="margin:0">${esc(r.description)}<br>Frozen ${new Date(r.registeredAt).toLocaleString()} · variant ${r.variantNumber} of this idea${r.alreadyRegistered ? ' · <b>already frozen earlier</b>' : ''}</p>
    ${fam?.warning ? `<div class="warnbox">⚠ ${esc(fam.warning)}</div>` : ''}
    <div><p class="label">On-chain proof</p><div class="proof" id="proof">${(() => { const p = r.solana || proof; if (p) { const dev = p.cluster === 'devnet'; return `<span class="ok">✓ memo verified on Solana ${dev ? 'devnet' : 'mainnet'}</span> <a href="https://solscan.io/tx/${p.signature}${dev ? '?cluster=devnet' : ''}" target="_blank" rel="noopener">view transaction ↗</a>`; }
      return `<button id="sign" class="btn">Write to Solana mainnet (Phantom)</button><button id="dev" class="btn ghost">Write to Solana devnet (no wallet needed)</button><span class="muted small">memo: <code>${esc(r.memo)}</code></span>`; })()}</div></div>
    <div><button id="run" class="btn big">Run the referee →</button> <span class="muted small">Freezing first means nobody — you included — can quietly change the rule after seeing the result.</span></div>`;
  $('#sign')?.addEventListener('click', signMemo);
  $('#dev')?.addEventListener('click', async () => {
    $('#proof').innerHTML = '<span class="spin"></span>writing the fingerprint to Solana devnet…';
    try { const v = await api('/api/anchor', { ruleHash: r.ruleHash }); current.reg.solana = { signature: v.signature, cluster: 'devnet' }; renderFreeze(current.reg.solana); loadRules(); }
    catch (e) { $('#proof').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
  });
  $('#run').onclick = runTest;
}
const provider = () => window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null);
async function connect() { const p = provider(); if (!p) throw new Error('Phantom wallet not found — install it and reload.'); const r = await p.connect(); wallet = r.publicKey; $('#connect').textContent = `${wallet.toString().slice(0, 4)}…${wallet.toString().slice(-4)}`; return wallet; }
$('#connect').onclick = () => connect().catch((e) => alertProof(e.message));
function alertProof(msg) { const el = $('#proof'); if (el) el.insertAdjacentHTML('beforeend', `<span class="bad small">${esc(msg)}</span>`); }
async function signMemo() {
  try {
    const pk = wallet || (await connect());
    const conn = new solanaWeb3.Connection(RPC, 'confirmed');
    const { blockhash } = await conn.getLatestBlockhash();
    const tx = new solanaWeb3.Transaction({ feePayer: pk, recentBlockhash: blockhash }).add(new solanaWeb3.TransactionInstruction({ keys: [{ pubkey: pk, isSigner: true, isWritable: false }], programId: new solanaWeb3.PublicKey(MEMO_PROGRAM), data: new TextEncoder().encode(current.reg.memo) }));
    const { signature } = await provider().signAndSendTransaction(tx);
    $('#proof').innerHTML = `<span class="spin"></span>waiting for confirmation… <a href="https://solscan.io/tx/${signature}" target="_blank" rel="noopener">tx ↗</a>`;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2500));
      try { const v = await api('/api/attach', { ruleHash: current.reg.ruleHash, signature, cluster: 'mainnet-beta' }); current.reg.solana = { signature }; renderFreeze({ signature, ...v }); loadRules(); return; } catch (e) { if (i === 19) alertProof(e.message); }
    }
  } catch (e) { alertProof(e.message); }
}

// ---------- test + report ----------
async function runTest() {
  $('#report').className = 'card'; $('#report').innerHTML = '<span class="spin"></span>Fetching Coingecko history and refereeing… (first run on public API limits can take a minute)';
  location.hash = '#verdict';
  try { const res = await api('/api/test', { ruleHash: current.reg.ruleHash }); current.result = res; renderReport(res); loadRules(); }
  catch (e) { $('#report').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function renderReport(res) {
  const v = res.verdict; const d = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  $('#verdictinfo').textContent = `${res.assets.map((a) => `${a.label} (${a.bars} bars)`).join(' · ')}`;
  const pc = (name, p) => { const s = res.results[p], b = res.background[p]; return `<div class="pcard"><p class="label">${name}</p><div class="big ${cls(s.mean)}">${pct(s.mean)}</div><div class="sub2">${s.n || 0} trades · median ${pct(s.median)} · win ${s.n ? Math.round(s.winRate * 100) + '%' : '–'}</div><div class="sub2">buying at any bar: ${pct(b.mean)}</div></div>`; };
  const reg = res.registration;
  $('#report').className = 'card';
  $('#report').innerHTML = `
    <div class="banner ${v.verdict}"><div class="v">${v.verdict}</div><div><b>${esc(v.summary)}</b><div class="muted small">${esc(reg.description)}</div><div class="muted small">Frozen ${new Date(reg.registeredAt).toLocaleString()} · ${reg.solana ? `<a href="https://solscan.io/tx/${reg.solana.signature}${reg.solana.cluster === 'devnet' ? '?cluster=devnet' : ''}" target="_blank" rel="noopener">on-chain proof ↗</a>` : 'local registration only'} · design period ${d(res.range.from)} → ${d(res.range.cut)}, test ${d(res.range.cut)} → ${d(res.range.to)}</div></div></div>
    <ul class="checks">${v.checks.map((c) => `<li class="${c.ok ? 'ok' : ''}">${esc(c.text)}</li>`).join('')}</ul>
    <div class="pcards">${pc('Design period (in-sample)', 'discovery')}${pc('Test, first half', 'test-1')}${pc('Test, second half', 'test-2')}</div>
    <div class="grid2"><div><p class="label">Cumulative net return of the rule's trades</p><div class="cv" style="height:220px"><canvas id="cum"></canvas></div></div><div><p class="label">Distribution of net trade returns (test period)</p><div class="cv" style="height:220px"><canvas id="dist"></canvas></div></div></div>
    ${res.family?.warning ? `<div class="warnbox">⚠ ${esc(res.family.warning)}</div>` : ''}
    <p class="muted small" style="margin-top:12px">Data: ${res.assets.map((a) => esc(a.source)).join('; ')}. Every trade is net of the frozen round-trip cost. Entry at the close of the signal bar; exits checked on closes.</p>`;
  const grid = document.documentElement.dataset.theme === 'light' ? 'rgba(0,0,0,.06)' : 'rgba(255,255,255,.06)';
  Chart.defaults.color = css('--muted'); Chart.defaults.font.family = "'JetBrains Mono', monospace"; Chart.defaults.font.size = 11;
  const opts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { color: grid } }, y: { grid: { color: grid } } } };
  let eq = 0; const colors = { discovery: css('--muted'), 'test-1': css('--accent'), 'test-2': css('--tok') };
  const pts = res.trades.map((t) => ({ x: d(t.t), y: +((eq += t.net) * 100).toFixed(2), c: colors[t.period] }));
  for (const id of ['cum', 'dist']) charts[id]?.destroy();
  charts.cum = new Chart($('#cum'), { type: 'line', data: { labels: pts.map((p) => p.x), datasets: [{ data: pts.map((p) => p.y), borderColor: css('--accent'), pointBackgroundColor: pts.map((p) => p.c), pointRadius: 3, borderWidth: 1.5, tension: 0.1 }] }, options: { ...opts, scales: { ...opts.scales, y: { ...opts.scales.y, ticks: { callback: (x) => `${x}%` } } } } });
  const test = res.trades.filter((t) => t.period !== 'discovery').map((t) => t.net * 100);
  const bins = Array.from({ length: 12 }, (_, i) => -6 + i); const cnt = bins.map(() => 0);
  for (const x of test) cnt[Math.max(0, Math.min(11, Math.floor(x + 6)))]++;
  charts.dist = new Chart($('#dist'), { type: 'bar', data: { labels: bins.map((b) => `${b > 0 ? '+' : ''}${b}%`), datasets: [{ data: cnt, backgroundColor: bins.map((b) => (b < 0 ? css('--neg') : css('--pos'))), borderRadius: 4 }] }, options: opts });
}

// ---------- registry ----------
async function loadRules() {
  const rows = await api('/api/rules');
  $('#rules').innerHTML = rows.length ? rows.map((r) => `<div class="rrow"><span class="h">${r.ruleHash.slice(0, 10)}…</span><span class="muted small">v${r.variantNumber}</span><span class="d">${esc(r.description)}</span><span class="small">${r.solana ? '<span class="ok">on-chain ✓</span>' : '<span class="muted">local</span>'}</span><span>${r.tests.length ? `<span class="vtag ${r.tests.at(-1).verdict}">${r.tests.at(-1).verdict}</span>` : '<span class="muted small">untested</span>'}</span></div>`).join('')
    : '<div class="empty card">Nothing frozen yet.</div>';
}

// ---------- boot ----------
(async () => {
  LANG = await api('/api/language');
  $('#keymode').textContent = `· Coingecko: ${LANG.coingecko}`;
  $('#sigtype').innerHTML = Object.keys(LANG.signals).map((k) => `<option value="${k}">${k.replace(/_/g, ' ')}</option>`).join('');
  $('#presets').innerHTML = PRESETS.map(([l, v]) => `<button type="button" data-v="${v}">+ ${l}</button>`).join('');
  $('#presets').querySelectorAll('button').forEach((b) => b.onclick = () => { const f = $('#form').elements.assets; const v = b.dataset.v; f.value = v.startsWith('category:') ? v : [...new Set([...f.value.split(',').map((s) => s.trim()).filter((s) => s && !s.startsWith('category:')), v])].join(', '); onChange(); });
  $('#sigtype').onchange = () => { sigParams($('#sigtype').value); onChange(); };
  $('#form').addEventListener('input', onChange);
  $('#loadExample').onclick = () => fill(LANG.example);
  fill(LANG.example); loadRules();
})();
