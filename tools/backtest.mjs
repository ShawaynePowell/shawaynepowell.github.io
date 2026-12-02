// Backtest TickLab's auto trend-line strategy on real Deriv tick history with real payouts.
// Usage: node tools/backtest.mjs <histdir>
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCandles, autoLines, detectBreak } from '../public/js/trend.js';
const dir = process.argv[2];
const pay = JSON.parse(readFileSync(`${dir}/payouts.json`));
const SYMS = Object.keys(pay);
const INTERVALS = [5, 15, 60], ENGULF = [true, false];
const DURS = [{ n: 5, u: 't', key: '5t' }, { n: 60, u: 's', key: '1m' }, { n: 120, u: 's', key: '2m' }, { n: 300, u: 's', key: '5m' }];

function signals(h, sec, engulf) {
  const ticks = h.prices.map((q, i) => ({ epoch: h.times[i], quote: q }));
  const candles = buildCandles(ticks, sec);
  const out = []; const seen = new Set();
  // index of first tick of each candle
  const firstTick = []; let ti = 0;
  for (const c of candles) { while (ti < ticks.length && ticks[ti].epoch < c.epoch) ti++; firstTick.push(ti); }
  for (let k = 20; k < candles.length - 1; k++) {
    const closed = candles.slice(Math.max(0, k - 119), k + 1);
    const br = detectBreak(closed, autoLines(closed), { requireEngulfing: engulf });
    if (!br || seen.has(br.key)) continue;
    seen.add(br.key);
    const entry = firstTick[k + 1] + 1; // signal on the new candle's first tick, Deriv's entry is the next tick
    if (entry < ticks.length) out.push({ i: entry, dir: br.dir });
  }
  return { ticks, out };
}

function exitIndex(ticks, i, d) {
  if (d.u === 't') return i + d.n < ticks.length ? i + d.n : -1;
  const end = ticks[i].epoch + d.n; let j = i;
  while (j + 1 < ticks.length && ticks[j + 1].epoch <= end) j++;
  return ticks[j].epoch >= end - 2 && j < ticks.length - 1 ? j : -1;
}

function run(sym, ticks, sigs, d, mode, from, to) {
  let busyUntil = -1, n = 0, w = 0, pl = 0;
  for (const s of sigs) {
    if (s.i < from || s.i >= to || s.i <= busyUntil) continue; // one batch at a time
    const x = exitIndex(ticks, s.i, d); if (x < 0 || x >= to) continue;
    let up = s.dir === 'higher'; if (mode === 'fade') up = !up;
    const R = pay[sym][`${up ? 'CALL' : 'PUT'}_${d.key}`];
    const a = ticks[s.i].quote, b = ticks[x].quote;
    const won = up ? b > a : b < a;
    n++; if (won) { w++; pl += R - 1; } else pl -= 1;
    busyUntil = x;
  }
  return { n, w, pl };
}

const results = [];
for (const sym of SYMS) {
  const h = JSON.parse(readFileSync(`${dir}/${sym}.json`));
  const half = Math.floor(h.prices.length / 2);
  for (const sec of INTERVALS) for (const engulf of ENGULF) {
    const { ticks, out } = signals(h, sec, engulf);
    for (const d of DURS) for (const mode of ['follow', 'fade']) {
      results.push({ sym, sec, engulf, dur: d.key, mode, train: run(sym, ticks, out, d, mode, 0, half), test: run(sym, ticks, out, d, mode, half, ticks.length) });
    }
  }
  process.stderr.write(`${sym} done\n`);
}
writeFileSync(`${dir}/results.json`, JSON.stringify(results));
console.log('configs', results.length);
