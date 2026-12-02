import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../public/js/trend.js';

const candle = (i, o, h, l, c) => ({ epoch: 1000 + i * 15, open: o, high: h, low: l, close: c });

test('buildCandles groups ticks by interval', () => {
  const ticks = [
    { epoch: 100, quote: 10 }, { epoch: 104, quote: 12 }, // bucket 90
    { epoch: 109, quote: 9 }, { epoch: 114, quote: 11 }, { epoch: 115, quote: 11.5 }, // bucket 105
    { epoch: 129, quote: 13 }, // bucket 120
  ];
  const c = T.buildCandles(ticks, 15);
  assert.deepEqual(c.map((k) => k.epoch), [90, 105, 120]);
  assert.deepEqual([c[0].open, c[0].high, c[0].low, c[0].close], [10, 12, 10, 12]);
  assert.deepEqual([c[1].open, c[1].high, c[1].low, c[1].close, c[1].n], [9, 11.5, 9, 11.5, 3]);
});

test('pivots find swing highs and lows', () => {
  const closes = [5, 6, 7, 6, 5, 4, 5, 6, 8, 6, 5];
  const cs = closes.map((v, i) => candle(i, v, v + 0.1, v - 0.1, v));
  const p = T.pivots(cs, 2);
  assert.deepEqual(p.highs.map((x) => x.i), [2, 8]);
  assert.deepEqual(p.lows.map((x) => x.i), [5]);
});

// A rising zig-zag whose lows sit on y = 10 + 0.1·i, then a bearish engulfing break.
function risingSeries(breakAtEnd) {
  const cs = [];
  for (let i = 0; i < 40; i++) {
    const base = 10 + 0.1 * i;
    const phase = i % 6; // lows at phase 0, highs at phase 3
    const mid = base + [0, 0.4, 0.8, 1.2, 0.8, 0.4][phase];
    cs.push(candle(i, mid - 0.05, mid + 0.1, phase === 0 ? base : mid - 0.1, mid + 0.05));
  }
  if (breakAtEnd) {
    const n = cs.length;
    const prev = cs[n - 1];
    const v = 10 + 0.1 * n;
    cs.push(candle(n, Math.max(prev.open, prev.close) + 0.05, Math.max(prev.open, prev.close) + 0.1, v - 1.2, v - 1));
  }
  return cs;
}

test('auto lines find a valid support through three or more swing lows', () => {
  const cs = risingSeries(false);
  const lines = T.autoLines(cs);
  const sup = lines.find((l) => l.side === 'support' && l.role === 'major');
  assert.ok(sup, 'support found');
  assert.ok(sup.touches >= 3, `touches ${sup.touches}`);
  assert.equal(sup.valid, true);
  assert.ok(Math.abs(sup.slope - 0.1) < 0.02, `slope ${sup.slope}`);
  assert.equal(T.trendStatus(cs, lines), 'Between lines');
});

test('a bearish engulfing close through support is a Lower break', () => {
  const cs = risingSeries(true);
  const lines = T.autoLines(cs);
  const br = T.detectBreak(cs, lines);
  assert.ok(br, 'break detected');
  assert.equal(br.dir, 'lower');
  assert.equal(br.line.side, 'support');
  assert.equal(T.trendStatus(cs, lines), 'Below support');
});

test('no break without an engulfing candle when engulfing is required', () => {
  const cs = risingSeries(true);
  const n = cs.length - 1;
  cs[n] = { ...cs[n], open: cs[n].close + 0.01 }; // tiny body, not engulfing
  const lines = T.autoLines(cs);
  assert.equal(T.detectBreak(cs, lines), null);
  assert.ok(T.detectBreak(cs, lines, { requireEngulfing: false }));
});

test('engulfing check', () => {
  const prev = candle(0, 10, 10.6, 9.9, 10.5);
  assert.equal(T.isEngulfing(prev, candle(1, 10.6, 10.7, 9.7, 9.8), 'lower'), true);
  assert.equal(T.isEngulfing(prev, candle(1, 10.4, 10.5, 9.7, 9.8), 'lower'), false);
  const down = candle(0, 10.5, 10.6, 9.9, 10);
  assert.equal(T.isEngulfing(down, candle(1, 9.9, 10.7, 9.8, 10.6), 'higher'), true);
});

test('tickCandles makes one candle per tick that opens at the previous tick', () => {
  const c = T.tickCandles([{ epoch: 1, quote: 10 }, { epoch: 2, quote: 10.5 }, { epoch: 3, quote: 10.2 }]);
  assert.equal(c.length, 3);
  assert.deepEqual([c[1].open, c[1].close, c[1].high, c[1].low], [10, 10.5, 10.5, 10]);
  assert.deepEqual([c[2].open, c[2].close, c[2].high, c[2].low], [10.5, 10.2, 10.5, 10.2]);
});
