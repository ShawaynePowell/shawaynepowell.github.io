import { readFileSync } from 'node:fs';
const R = JSON.parse(readFileSync(process.argv[2] + '/results.json'));
const add = (a, b) => ({ n: a.n + b.n, w: a.w + b.w, pl: a.pl + b.pl });
const z = { n: 0, w: 0, pl: 0 };
const fmt = (s) => s.n ? `${String(s.n).padStart(5)} trades  win ${(100 * s.w / s.n).toFixed(1).padStart(5)}%  ±${(196 * Math.sqrt(0.25 / s.n)).toFixed(1)}  P/L per $1 ${(s.pl / s.n >= 0 ? '+' : '')}${(s.pl / s.n).toFixed(3)}  total ${s.pl.toFixed(1)}` : 'no trades';
// 1. everything, all settings together
const all = R.reduce((a, r) => add(add(a, r.train), r.test), z);
console.log('ALL settings, all markets:        ', fmt(all));
// 2. pool configs across markets
const by = new Map();
for (const r of R) {
  const k = `${r.sec}s candles, engulf ${r.engulf ? 'on ' : 'off'}, ${r.dur.padEnd(2)}, ${r.mode}`;
  const v = by.get(k) || { train: z, test: z };
  by.set(k, { train: add(v.train, r.train), test: add(v.test, r.test) });
}
const rows = [...by.entries()].filter(([, v]) => v.train.n >= 40).sort((a, b) => b[1].train.pl / b[1].train.n - a[1].train.pl / a[1].train.n);
console.log('\nTop 5 settings on the TUNING half, then the same settings on the UNSEEN half:');
for (const [k, v] of rows.slice(0, 5)) console.log(` ${k.padEnd(40)}\n   tuning: ${fmt(v.train)}\n   unseen: ${fmt(v.test)}`);
console.log('\nThe app default (15s, engulf on, 2m, follow):');
const d = by.get('15s candles, engulf on , 2m, follow'); console.log('   tuning:', fmt(d.train), '\n   unseen:', fmt(d.test));
const pos = rows.filter(([, v]) => v.train.pl > 0).length, posT = rows.filter(([, v]) => v.test.pl > 0).length;
console.log(`\nSettings profitable on tuning half: ${pos}/${rows.length}; on unseen half: ${posT}/${rows.length}`);
// correlation of train vs test ranking
const xs = rows.map(([, v]) => v.train.pl / v.train.n), ys = rows.map(([, v]) => v.test.n ? v.test.pl / v.test.n : 0);
const m = (a) => a.reduce((s, x) => s + x, 0) / a.length; const mx = m(xs), my = m(ys);
const c = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((s, x) => s + (x - mx) ** 2, 0) * ys.reduce((s, y) => s + (y - my) ** 2, 0));
console.log(`Correlation between tuning and unseen results: ${c.toFixed(2)} (near 0 = the "best" settings were luck)`);
