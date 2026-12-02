// Download tick history from Deriv's public socket (no login) and save it as JSON.
// Usage: node tools/fetch-history.mjs <outdir> <symbol> [pages=20]
import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
const agentOpt = process.env.HTTPS_PROXY ? { agent: new HttpsProxyAgent(process.env.HTTPS_PROXY) } : {};
import { writeFileSync } from 'node:fs';
const [out, symbol, pagesArg] = process.argv.slice(2);
const pages = Number(pagesArg || 20);
const ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public', agentOpt);
let id = 0; const wait = new Map();
const send = (o) => new Promise((res, rej) => { const req_id = ++id; wait.set(req_id, { res, rej }); ws.send(JSON.stringify({ ...o, req_id })); });
ws.on('message', (m) => { const d = JSON.parse(m); const w = wait.get(d.req_id); if (!w) return; wait.delete(d.req_id); d.error ? w.rej(new Error(d.error.message)) : w.res(d); });
ws.on('open', async () => {
  let end = 'latest'; const prices = [], times = []; let pip = 2;
  for (let i = 0; i < pages; i++) {
    const r = await send({ ticks_history: symbol, end, count: 5000, style: 'ticks' });
    pip = r.pip_size ?? pip;
    const p = r.history.prices, t = r.history.times;
    if (!t.length) break;
    prices.unshift(...p); times.unshift(...t);
    end = String(t[0] - 1);
    await new Promise((s) => setTimeout(s, 350));
  }
  writeFileSync(`${out}/${symbol}.json`, JSON.stringify({ symbol, pip, prices, times }));
  console.log(symbol, prices.length, 'ticks', new Date(times[0] * 1000).toISOString(), '→', new Date(times.at(-1) * 1000).toISOString());
  ws.close();
});
