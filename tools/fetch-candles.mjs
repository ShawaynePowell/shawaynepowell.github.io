// 1-minute candle history (much longer than tick history). Usage: node tools/fetch-candles.mjs <outdir> <symbol> [pages]
import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
const agentOpt = process.env.HTTPS_PROXY ? { agent: new HttpsProxyAgent(process.env.HTTPS_PROXY) } : {};
import { writeFileSync } from 'node:fs';
const [out, symbol, pagesArg] = process.argv.slice(2);
const ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public', agentOpt);
let id = 0; const wait = new Map();
const send = (o) => new Promise((res, rej) => { const req_id = ++id; wait.set(req_id, { res, rej }); ws.send(JSON.stringify({ ...o, req_id })); });
ws.on('message', (m) => { const d = JSON.parse(m); const w = wait.get(d.req_id); if (!w) return; wait.delete(d.req_id); d.error ? w.rej(new Error(d.error.message)) : w.res(d); });
ws.on('open', async () => {
  let end = 'latest'; let all = [];
  for (let i = 0; i < Number(pagesArg || 8); i++) {
    let r; try { r = await send({ ticks_history: symbol, end, count: 5000, style: 'candles', granularity: 60 }); } catch (e) { console.log(symbol, e.message); break; }
    const c = r.candles || []; if (!c.length) break;
    all = c.concat(all); end = String(c[0].epoch - 1);
    await new Promise((s) => setTimeout(s, 400));
  }
  writeFileSync(`${out}/${symbol}.c60.json`, JSON.stringify(all));
  console.log(symbol, all.length, 'candles', all.length ? `${new Date(all[0].epoch * 1000).toISOString().slice(0, 10)} → ${new Date(all.at(-1).epoch * 1000).toISOString().slice(0, 10)}` : '');
  ws.close();
});
