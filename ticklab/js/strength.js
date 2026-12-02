// Market strength: how one-sided the recent ticks were, compared with a random walk. Pure maths, unit tested.
//
// For each window n, z = (last price − price n ticks ago) / (tick spread × √n). On a random walk z is
// roughly a standard normal, so |z| near 0 is noise and |z| above 2 is an unusually strong drift.
// The windows are averaged with their signs, so they cancel when short and long moves disagree.
// strength = 100 × (2·Φ(|z̄|) − 1): 0 = no drift, 68 ≈ one standard deviation, 95 ≈ two.
// It describes the past only. Synthetic indices are built to be random, so it is not a forecast.

export const STRENGTH_WINDOWS = [20, 60, 150];

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normCdf(x) {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return 0.5 * (1 + s * y);
}

/** Standard deviation of tick-to-tick changes over the last n moves. */
export function tickSpread(quotes, n = 150) {
  const q = quotes.slice(-(n + 1));
  if (q.length < 3) return 0;
  const d = [];
  for (let i = 1; i < q.length; i++) d.push(q[i] - q[i - 1]);
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  return Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length);
}

/**
 * Strength of one market. quotes: prices oldest first.
 * Returns { ok, score 0–100, dir 'higher'|'lower'|null, z, zs: per-window z } or { ok: false, reason }.
 */
export function marketStrength(quotes, windows = STRENGTH_WINDOWS) {
  const need = Math.max(...windows) + 1;
  if (!quotes || quotes.length < need) return { ok: false, reason: 'Loading ticks…', score: 0, dir: null };
  const sigma = tickSpread(quotes, Math.max(...windows));
  if (!(sigma > 0)) return { ok: false, reason: 'Price isn’t moving.', score: 0, dir: null };
  const last = quotes[quotes.length - 1];
  const zs = windows.map((n) => (last - quotes[quotes.length - 1 - n]) / (sigma * Math.sqrt(n)));
  const z = zs.reduce((a, b) => a + b, 0) / zs.length;
  const score = Math.round(100 * (2 * normCdf(Math.abs(z)) - 1));
  // agree: the short, medium and long windows all moved the same way (no pull-back against the drift)
  const agree = zs.every((v) => v > 0) || zs.every((v) => v < 0);
  return { ok: true, score, dir: z > 0 ? 'higher' : z < 0 ? 'lower' : null, z, zs, agree };
}

/** Rank markets by strength. list: [{ symbol, quotes }]. Returns rows sorted strongest first. */
export function rankStrength(list, windows = STRENGTH_WINDOWS) {
  return list
    .map(({ symbol, quotes }) => ({ symbol, ...marketStrength(quotes, windows) }))
    .sort((a, b) => Number(b.ok) - Number(a.ok) || b.score - a.score);
}

/**
 * Pick the market to trade: the strongest one, only if it reaches `threshold` (0–100).
 * mode 'with' trades in the drift's direction, 'against' bets on it reversing.
 */
export function pickBest(rows, threshold, mode = 'with', { requireAgree = false } = {}) {
  const ready = rows.filter((r) => r.ok && r.dir);
  if (!ready.length) return { ok: false, reason: 'Still loading prices for the markets.' };
  // strict: skip markets whose short and long moves disagree, then take the strongest of the rest
  const best = (requireAgree && ready.find((r) => r.agree && r.score >= threshold)) || ready[0];
  if (requireAgree && best.score >= threshold && !best.agree) {
    return { ok: false, best, reason: `${best.score}% but its short and long moves disagree. Waiting for a clean signal.` };
  }
  if (best.score < threshold) return { ok: false, best, reason: `No market is at ${threshold}% yet. The strongest is ${best.score}%.` };
  const dir = mode === 'against' ? (best.dir === 'higher' ? 'lower' : 'higher') : best.dir;
  return { ok: true, symbol: best.symbol, dir, score: best.score, best };
}
