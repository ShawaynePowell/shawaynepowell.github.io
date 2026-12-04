// Market fit: replay a bot's exact entry rules on each market's recent ticks and score the result.
// Pure maths, unit tested. Rise/Fall only (Auto Trade and Tick Scalper), since those settle on ticks
// we already have. Digit contracts have fixed, exactly known odds, so history can't make one market
// "better" for them.
//
// The history is split into an earlier and a later half. A market only counts as a fit if it beat
// break-even in BOTH halves, so one lucky streak isn't enough. Even so, these indices are random by
// design: a market that fit recently is not more likely to keep fitting.
import { marketStrength, STRENGTH_WINDOWS } from './strength.js?v=9239ef3f96';

/** Index of the exit tick for a trade entered at tick i, or -1 if history ends first. */
export function exitIndex(epochs, i, duration, unit) {
  if (unit === 't') return i + duration < epochs.length ? i + duration : -1;
  const secs = duration * (unit === 'm' ? 60 : 1);
  const target = epochs[i] + secs;
  for (let j = i + 1; j < epochs.length; j++) if (epochs[j] >= target) return j;
  return -1;
}

/** Rise/Fall result: a tie loses (Deriv's Rise needs the exit strictly above the entry). */
const won = (q, i, j, dir) => (dir === 'higher' ? q[j] > q[i] : q[j] < q[i]);

/**
 * Auto Trade rules: strength ≥ level, all windows agree (if strict), held `hold` ticks in a row,
 * then Rise/Fall with (or against) the drift. Returns [{ i, dir, win }].
 */
export function replayStrength(quotes, epochs, { level, mode = 'with', duration, unit = 't', hold = 1, strict = true, windows = STRENGTH_WINDOWS }) {
  const need = Math.max(...windows) + 1;
  const trades = [];
  let held = 0, last = null;
  for (let i = need - 1; i < quotes.length; i++) {
    const s = marketStrength(quotes.slice(i - need + 1, i + 1), windows);
    const pass = s.ok && s.dir && s.score >= level && (!strict || s.agree);
    held = pass && s.dir === last ? held + 1 : pass ? 1 : 0;
    last = pass ? s.dir : null;
    if (!pass || held < hold) continue;
    const dir = mode === 'against' ? (s.dir === 'higher' ? 'lower' : 'higher') : s.dir;
    const j = exitIndex(epochs, i, duration, unit);
    if (j < 0) break;
    trades.push({ i, dir, win: won(quotes, i, j, dir) });
    i = j; held = 0; last = null; // one trade at a time, like the bot
  }
  return trades;
}

/** Tick Scalper rules: `run` ticks in a row the same way, then Rise/Fall with or against it. */
export function replayRun(quotes, epochs, { run, mode = 'with', duration, unit = 't' }) {
  const trades = [];
  let streak = 0, dir = 0;
  for (let i = 1; i < quotes.length; i++) {
    const d = Math.sign(quotes[i] - quotes[i - 1]);
    if (!d) { streak = 0; dir = 0; continue; }
    streak = d === dir ? streak + 1 : 1;
    dir = d;
    if (streak < run) continue;
    const runDir = dir > 0 ? 'higher' : 'lower';
    const tdir = mode === 'against' ? (runDir === 'higher' ? 'lower' : 'higher') : runDir;
    const j = exitIndex(epochs, i, duration, unit);
    if (j < 0) break;
    trades.push({ i, dir: tdir, win: won(quotes, i, j, tdir) });
    i = j; streak = 0; dir = 0; // fresh run needed after each trade
  }
  return trades;
}

/**
 * Score a replay. R = payout / stake (e.g. 1.95), so break-even win rate = 1 / R.
 * half = index splitting earlier and later history.
 */
export function scoreFit(trades, R, half, minTrades = 20) {
  const be = 1 / R;
  const rate = (list) => (list.length ? list.filter((t) => t.win).length / list.length : null);
  const early = trades.filter((t) => t.i < half), late = trades.filter((t) => t.i >= half);
  const winRate = rate(trades), earlyRate = rate(early), lateRate = rate(late);
  const n = trades.length;
  const fits = n >= minTrades && early.length >= minTrades / 2 && late.length >= minTrades / 2 && earlyRate >= be && lateRate >= be;
  // profit per $1 staked if the past repeated exactly
  const perDollar = n ? winRate * R - 1 : 0;
  return { n, wins: trades.filter((t) => t.win).length, winRate, earlyRate, lateRate, earlyN: early.length, lateN: late.length, breakEven: be, perDollar, fits };
}

/**
 * Choose which markets a bot may trade. rows: [{ symbol, ...scoreFit }].
 * 'fit' = only markets that beat break-even in both halves; 'best3' = passes first, then the
 * best by their weaker half (at least minTrades); 'all' = every market (returns null = no filter).
 */
export function chooseMarkets(rows, how = 'best3', minTrades = 20) {
  if (how === 'all') return null;
  if (how === 'fit') return new Set(rows.filter((r) => r.fits).map((r) => r.symbol));
  // rank by the weaker half, so a market that only did well early (or only lately) ranks low
  const steady = (r) => Math.min(r.earlyRate ?? r.winRate, r.lateRate ?? r.winRate);
  const ranked = rows.filter((r) => r.n >= minTrades).sort((a, b) => Number(!!b.fits) - Number(!!a.fits) || steady(b) - steady(a) || b.n - a.n);
  return new Set(ranked.slice(0, 3).map((r) => r.symbol));
}
