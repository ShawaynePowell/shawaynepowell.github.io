// Auto mode for the bots (pure maths, unit tested): which market and settings cost the least.
//
// Deriv's payouts differ by market (live: digits pay 1.953 on Vol 10 / 50 / 50 (1s) and 1.923 on the others;
// Rise/Fall pays 1.916 on Vol 100 and 1.883 on Vol 10), while the chance of winning doesn't: every last digit is
// equally likely and every index is a random walk. So the best choice is the one with the highest
// average return  p × payout − 1  (always slightly negative: that's Deriv's margin).
import { digitWinProb, digitBarriers, hybridCheck, hybridOutcome, twoLegStakes } from './strategies.js?v=4c9f8961d2';

/** Every digit setup worth pricing. Differs pays the same for every digit, so one stands for all ten. */
export const DIGIT_SETUPS = [
  ...digitBarriers('DIGITOVER').map((b) => ({ ct: 'DIGITOVER', barrier: b })),
  ...digitBarriers('DIGITUNDER').map((b) => ({ ct: 'DIGITUNDER', barrier: b })),
  { ct: 'DIGITDIFF', barrier: 5 },
  { ct: 'DIGITMATCH', barrier: 5 },
  { ct: 'DIGITEVEN', barrier: null },
  { ct: 'DIGITODD', barrier: null },
];

/**
 * Rank single digit setups.
 * table: [{ symbol, setups: [{ ct, barrier, R }] }]  (R = payout ÷ stake)
 * filter (optional): ({ ct, barrier }) => boolean, e.g. only setups a bot can trade.
 */
export function rankDigitSetups(table, filter = null) {
  const rows = [];
  for (const m of table) {
    for (const s of m.setups) {
      if (!(s.R > 1) || (filter && !filter(s))) continue;
      const p = digitWinProb(s.ct, s.barrier);
      rows.push({ symbol: m.symbol, ct: s.ct, barrier: s.barrier, p, R: s.R, ev: p * s.R - 1 });
    }
  }
  return rows.sort((a, b) => b.ev - a.ev || b.p - a.p);
}

/**
 * Rank Over A + Under B pairs (Digit Hybrid), sized so either leg alone nets `target`.
 * table: as above (needs DIGITOVER and DIGITUNDER rows). Returns rows with ev per $1 staked.
 */
export function rankHybrids(table, target = 1) {
  const rows = [];
  for (const m of table) {
    const R = (ct, b) => m.setups.find((s) => s.ct === ct && s.barrier === b)?.R;
    for (let a = 0; a <= 8; a++) {
      for (let b = 1; b <= 9; b++) {
        const h = hybridCheck(a, b);
        const r1 = R('DIGITOVER', a), r2 = R('DIGITUNDER', b);
        if (!h.ok || !(r1 > 1) || !(r2 > 1)) continue;
        const sz = twoLegStakes({ target, r1, r2 });
        if (!sz.ok) continue;
        const o = hybridOutcome({ a, b, stakes: sz.stakes, ratios: [r1, r2] });
        rows.push({ symbol: m.symbol, a, b, r1, r2, pWin: o.pWinAny, staked: sz.total, ev: o.ev / sz.total });
      }
    }
  }
  return rows.sort((x, y) => y.ev - x.ev || y.pWin - x.pWin);
}

/** Rank markets by one contract's payout (e.g. Rise for 5 ticks): rows [{ symbol, R }] → best first, with ev at 50%. */
export function rankByPayout(rows, p = 0.5) {
  return rows.filter((r) => r.R > 1).map((r) => ({ ...r, p, ev: p * r.R - 1 })).sort((a, b) => b.R - a.R);
}

/**
 * Pick from a ranking, preferring `current` when it is as good as the best (saves switching the chart).
 */
export function preferCurrent(rows, current, tol = 1e-9) {
  if (!rows.length) return null;
  const same = rows.find((r) => r.symbol === current && r.ev >= rows[0].ev - tol);
  return same || rows[0];
}

/** Seconds Auto waits between trades, by bot: long enough to read a fresh tick or two and stay inside Deriv's limits. */
export const AUTO_WAIT = { scalp: 5, speed: 3, bulk: 3, hybrid: 3, touch: 8 };
