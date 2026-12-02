// Longer test on 1-minute candles: 11 days × 8 markets. Entry ≈ next candle's open, exit ≈ close N minutes later.
import { readFileSync } from 'node:fs';
import { autoLines, detectBreak } from '../public/js/trend.js';
const dir = process.argv[2];
const pay = JSON.parse(readFileSync(`${dir}/payouts.json`));
const res = {};
const add = (k, won, R) => { const v = res[k] ||= { n: 0, w: 0, pl: 0 }; v.n++; if (won) { v.w++; v.pl += R - 1; } else v.pl -= 1; };
let rnd = 7; const rand = () => (rnd = rnd * 16807 % 2147483647) / 2147483647;
for (const sym of Object.keys(pay)) {
  const c = JSON.parse(readFileSync(`${dir}/${sym}.c60.json`));
  const half = c.length / 2;
  for (const engulf of [true, false]) {
    const seen = new Set(); let busy = { 1: -1, 2: -1, 5: -1 };
    for (let k = 20; k < c.length - 6; k++) {
      const closed = c.slice(Math.max(0, k - 119), k + 1);
      const br = detectBreak(closed, autoLines(closed), { requireEngulfing: engulf });
      if (!br || seen.has(br.key)) continue; seen.add(br.key);
      const part = k < half ? 'first' : 'second';
      for (const m of [1, 2, 5]) {
        if (k <= busy[m]) continue; busy[m] = k + m;
        const entry = c[k + 1].open, exit = c[k + m].close;
        for (const mode of ['follow', 'fade']) {
          let up = br.dir === 'higher'; if (mode === 'fade') up = !up;
          const R = pay[sym][`${up ? 'CALL' : 'PUT'}_${m}m`] ?? pay[sym][`${up ? 'CALL' : 'PUT'}_2m`];
          add(`engulf ${engulf ? 'on ' : 'off'} ${m}m ${mode.padEnd(6)} ${part}`, up ? exit > entry : exit < entry, R);
        }
        // random-direction baseline at the same moments
        const up = rand() < 0.5; add(`random direction ${m}m ${part}`, up ? exit > entry : exit < entry, pay[sym][`${up ? 'CALL' : 'PUT'}_2m`]);
      }
    }
  }
}
const fmt = (s) => `${String(s.n).padStart(6)} trades  win ${(100 * s.w / s.n).toFixed(1)}%  ±${(196 * Math.sqrt(0.25 / s.n)).toFixed(1)}  per $1 ${(s.pl / s.n).toFixed(3)}`;
for (const k of Object.keys(res).sort()) console.log(k.padEnd(34), fmt(res[k]));
