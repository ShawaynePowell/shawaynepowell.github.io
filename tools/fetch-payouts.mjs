// Real Deriv payout ratios (payout ÷ stake) for Rise/Fall and Higher/Lower, per market and duration.
import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
const agentOpt = process.env.HTTPS_PROXY ? { agent: new HttpsProxyAgent(process.env.HTTPS_PROXY) } : {};
import { readFileSync, writeFileSync } from 'node:fs';
const dir = process.argv[2];
const syms = ['R_100', '1HZ100V', 'R_75', '1HZ75V', 'R_50', 'RDBULL', 'RDBEAR', '1HZ10V'];
const durs = [[5, 't'], [1, 'm'], [2, 'm'], [5, 'm']];
const ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public', agentOpt);
let id = 0; const wait = new Map();
const send = (o) => new Promise((res) => { const req_id = ++id; wait.set(req_id, res); ws.send(JSON.stringify({ ...o, req_id })); });
ws.on('message', (m) => { const d = JSON.parse(m); wait.get(d.req_id)?.(d); wait.delete(d.req_id); });
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
ws.on('open', async () => {
  const out = {};
  for (const s of syms) {
    const h = JSON.parse(readFileSync(`${dir}/${s}.json`));
    const q = h.prices; const d = []; for (let i = q.length - 500; i < q.length; i++) d.push(q[i] - q[i - 1]);
    const sig = Math.sqrt(d.reduce((a, b) => a + b * b, 0) / d.length);
    const gap = (h.times.at(-1) - h.times.at(-501)) / 500;
    out[s] = { sigma: sig, gap };
    for (const [n, u] of durs) {
      for (const ct of ['CALL', 'PUT']) {
        const r = await send({ proposal: 1, amount: 10, basis: 'stake', contract_type: ct, currency: 'USD', duration: n, duration_unit: u, underlying_symbol: s });
        out[s][`${ct}_${n}${u}`] = r.error ? null : r.proposal.payout / r.proposal.ask_price;
        await sleep(800);
      }
    }
    console.log(s, JSON.stringify(out[s]));
  }
  writeFileSync(`${dir}/payouts.json`, JSON.stringify(out, null, 1));
  ws.close();
});
