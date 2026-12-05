// High/Low Ticks ("Tick Peak") odds on a pip-rounded random walk. Pure maths, no I/O.
// Deriv pays every tied contract (confirmed on demo, run 9: 12 of 12 tied contracts paid), and its payout table is
// the same on every Volatility index and price (≈ 3.51 for tick 1 or 5, 5.95 for tick 2 or 4, 6.535 for tick 3).
// When the index moves only a few pips per tick, ties for the high are common, so the chance of "tick k is the
// highest (ties count)" rises above the smooth-model figure while the payout stays put. Same pattern as Jump Edge.

/**
 * Chance that tick k (1..5) is the highest of the 5 (ties count as wins), by the per-tick standard deviation of the
 * move in pips. Monte Carlo, 3 million paths per row (standard error ≈ 0.0003); columns = [tick 1 or 5, tick 2 or 4,
 * tick 3]. By symmetry the same table holds for "lowest" (Low Ticks).
 */
export const TICK_PEAK_TABLE = {
  2: [0.34326, 0.23557, 0.21629], 3: [0.31904, 0.20712, 0.18848], 4: [0.30754, 0.19332, 0.17528],
  5: [0.30072, 0.18532, 0.16821], 6: [0.29605, 0.18025, 0.1631], 7: [0.29283, 0.17669, 0.15963],
  8: [0.29052, 0.17399, 0.15708], 9: [0.28834, 0.17215, 0.15536], 10: [0.28698, 0.17035, 0.15368],
  11: [0.28565, 0.16914, 0.15252], 12: [0.28445, 0.16811, 0.15144], 13: [0.28363, 0.16704, 0.15093],
  14: [0.28296, 0.16627, 0.15015], 15: [0.28231, 0.1656, 0.14929], 16: [0.28179, 0.16514, 0.14866],
  17: [0.28127, 0.1646, 0.14824], 18: [0.28121, 0.16367, 0.14787], 19: [0.28073, 0.16343, 0.14709],
  20: [0.28, 0.16324, 0.14716], 21: [0.2798, 0.16285, 0.14684], 22: [0.27936, 0.16266, 0.1466],
  23: [0.27924, 0.1622, 0.14645], 24: [0.27925, 0.16167, 0.14626], 30: [0.27788, 0.16084, 0.14502],
  40: [0.2765, 0.15997, 0.14381], 55: [0.27595, 0.15881, 0.14265], 75: [0.27528, 0.15797, 0.14248],
  100: [0.27481, 0.1576, 0.14188], 130: [0.27453, 0.15732, 0.14146], 180: [0.2744, 0.15693, 0.14108],
};
const ROWS = Object.keys(TICK_PEAK_TABLE).map(Number).sort((a, b) => a - b);
const SMOOTH = [0.2734375, 0.15625, 0.140625]; // no ties (continuous walk): u_j·u_(4−j)
const YEAR_S = 365 * 24 * 3600;

/** Per-tick move in pips for a Volatility index: price × vol × √(secs per tick / year) ÷ pip. */
export const tickSdPips = ({ price, vol, secs, pip }) => (price * vol * Math.sqrt(secs / YEAR_S)) / pip;

/**
 * [P(tick 1 or 5), P(tick 2 or 4), P(tick 3)] for a given sd in pips: linear between table rows; beyond the last row
 * the tie excess over the smooth odds shrinks like 1/sd. Null below 2 pips (outside the table).
 */
export function tickPeakOdds(sd) {
  if (!(sd >= 2)) return null;
  const last = ROWS.at(-1);
  if (sd >= last) return TICK_PEAK_TABLE[last].map((x, i) => SMOOTH[i] + (x - SMOOTH[i]) * (last / sd));
  let j = 0; while (ROWS[j + 1] <= sd) j++;
  const lo = ROWS[j], hi = ROWS[j + 1], f = (sd - lo) / (hi - lo), a = TICK_PEAK_TABLE[lo], b = TICK_PEAK_TABLE[hi];
  return a.map((x, i) => x + (b[i] - x) * f);
}

/**
 * Expected return per $1 for one High/Low Ticks contract on tick k, or for all five ticks bought together (k = 'all').
 * payouts = { 1: R1, 2: R2, 3: R3, 4: R4, 5: R5 } payout ratios (payout ÷ stake). Returns { p, ev } (p = win chance;
 * for 'all', p is the expected number of winning contracts out of 5).
 */
export function tickPeakEdge({ sd, k = 'all', payouts }) {
  const o = tickPeakOdds(sd); if (!o || !payouts) return null;
  const P = { 1: o[0], 2: o[1], 3: o[2], 4: o[1], 5: o[0] };
  if (k === 'all') {
    let pay = 0, p = 0; for (let j = 1; j <= 5; j++) { pay += P[j] * payouts[j]; p += P[j]; }
    return { p, ev: pay / 5 - 1 };
  }
  return { p: P[k], ev: P[k] * payouts[k] - 1 };
}
