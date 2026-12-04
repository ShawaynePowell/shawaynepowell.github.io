// Accumulators: the cheapest contract Deriv offers (pure maths, unit tested).
//
// An accumulator grows by the growth rate g on every tick that stays within a band around the
// previous tick, and is lost on the first tick that doesn't. So a trade held k ticks is worth
// (1 + g)^k × stake if it survives, and the average result per tick is  stay × (1 + g) − 1.
//
// The chance of staying is exact here, because Deriv states each index's volatility (and real ticks
// match it): one tick moves with σ = price × vol × √(seconds per tick ÷ seconds per year). Prices move
// in whole pips, so the band keeps every move of up to K pips, where K·pip < band; the tick is the
// rounded value of a smooth move, so it stays when that move is within (K + ½) pips.
import { normCdf } from './strength.js?v=4033d5261c';

const YEAR = 365 * 24 * 3600;
export const GROWTH_RATES = [0.01, 0.02, 0.03, 0.04, 0.05];

/** Deriv's stated yearly volatility for a Volatility index, or null for others (Bull/Bear). */
export function statedVol(symbol) {
  const m = /^R_(\d+)$/.exec(symbol) || /^1HZ(\d+)V$/.exec(symbol);
  return m ? Number(m[1]) / 100 : null;
}
/** Seconds between ticks: 1 for the (1s) indices, 2 for the others. */
export const tickSecs = (symbol) => (/^1HZ/.test(symbol) ? 1 : 2);

/** One tick's standard deviation in price units. */
export function tickSigma(symbol, price) {
  const v = statedVol(symbol);
  return v && price > 0 ? price * v * Math.sqrt(tickSecs(symbol) / YEAR) : 0;
}

/**
 * Chance the next tick stays inside the band.
 * price: current price; pip: price step (e.g. 0.01); bandFrac: Deriv's tick_size_barrier (fraction of
 * the previous tick); dp: decimals Deriv rounds the band distance to; sigma: one tick's spread.
 */
export function stayProb({ price, pip, bandFrac, dp, sigma }) {
  if (!(price > 0 && pip > 0 && bandFrac > 0 && sigma > 0)) return 0;
  const band = Math.round(bandFrac * price * 10 ** dp) / 10 ** dp;
  const K = Math.ceil(band / pip - 1e-9) - 1; // largest whole number of pips strictly inside the band
  if (K < 0) return 0;
  return 2 * normCdf(((K + 0.5) * pip) / sigma) - 1;
}

/** One tick's measured spread (root-mean-square move) over recent prices, or 0 with too few. */
export function measuredSigma(quotes) {
  if (!quotes || quotes.length < 31) return 0;
  let s2 = 0;
  for (let i = 1; i < quotes.length; i++) s2 += (quotes[i] - quotes[i - 1]) ** 2;
  return Math.sqrt(s2 / (quotes.length - 1));
}

/** Average result per $1 for one tick held: stay × (1 + g) − 1 (negative = Deriv's margin). */
export const evPerTick = (stay, g) => stay * (1 + g) - 1;

/** Take profit that closes the trade after `ticks` ticks survive. */
export function takeProfitFor(stake, g, ticks) {
  return Math.max(0.01, Math.round(stake * ((1 + g) ** ticks - 1) * 100) / 100);
}

/**
 * Score every market × growth rate and return them best first.
 * markets: [{ symbol, price, pip, bands: { [g]: { frac, dp } }, sigma? }]
 * sigma (optional) replaces the stated-volatility spread, e.g. the larger of stated and measured.
 */
export function rankAccumulators(markets, ticks = 1) {
  const rows = [];
  for (const m of markets) {
    const sigma = m.sigma || tickSigma(m.symbol, m.price);
    for (const g of GROWTH_RATES) {
      const b = m.bands?.[g];
      if (!b || !sigma) continue;
      const stay = stayProb({ price: m.price, pip: m.pip, bandFrac: b.frac, dp: b.dp, sigma });
      const perTick = evPerTick(stay, g);
      const survive = stay ** ticks;
      rows.push({ symbol: m.symbol, g, stay, perTick, survive, perTrade: survive * (1 + g) ** ticks - 1, breakEven: 1 / (1 + g) });
    }
  }
  return rows.sort((a, b) => b.perTick - a.perTick);
}
