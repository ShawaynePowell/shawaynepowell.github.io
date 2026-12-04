// Pure functions only: no DOM, no network, no clock. Everything here is unit tested.

export const MIN_STAKE = 0.35;
export const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Round up to the cent, tolerant of float noise (7.31 stays 7.31). */
export function ceil2(x) {
  return Math.ceil(x * 100 - 1e-7) / 100;
}
export function round2(x) {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}

/** Last digit of a quote as Deriv displays it (pip_size decimals, trailing zeros kept). */
export function lastDigit(quote, pipSize) {
  const s = Number(quote).toFixed(pipSize);
  return Number(s[s.length - 1]);
}

// ---------- digit contracts ----------

export const DIGIT_TYPES = ['DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH'];

/** Digits that make a digit contract win. */
export function winSet(contractType, barrier) {
  const b = Number(barrier);
  switch (contractType) {
    case 'DIGITEVEN': return DIGITS.filter((d) => d % 2 === 0);
    case 'DIGITODD': return DIGITS.filter((d) => d % 2 === 1);
    case 'DIGITOVER': return DIGITS.filter((d) => d > b);
    case 'DIGITUNDER': return DIGITS.filter((d) => d < b);
    case 'DIGITDIFF': return DIGITS.filter((d) => d !== b);
    case 'DIGITMATCH': return DIGITS.filter((d) => d === b);
    default: throw new Error(`Not a digit contract: ${contractType}`);
  }
}

/** Exact chance a digit contract wins: each last digit is equally likely (1 in 10). */
export function digitWinProb(contractType, barrier) {
  return winSet(contractType, barrier).length / 10;
}

export function isDigitType(t) {
  return DIGIT_TYPES.includes(t);
}

/** Valid barriers per digit type (Over 0–8, Under 1–9, Differs/Matches 0–9). */
export function digitBarriers(contractType) {
  if (contractType === 'DIGITOVER') return [0, 1, 2, 3, 4, 5, 6, 7, 8];
  if (contractType === 'DIGITUNDER') return [1, 2, 3, 4, 5, 6, 7, 8, 9];
  if (contractType === 'DIGITDIFF' || contractType === 'DIGITMATCH') return DIGITS;
  return [null];
}

export function contractLabel(contractType, barrier) {
  const names = {
    DIGITEVEN: 'Even', DIGITODD: 'Odd', DIGITOVER: 'Over', DIGITUNDER: 'Under',
    DIGITDIFF: 'Differs', DIGITMATCH: 'Matches', ONETOUCH: 'Touch', NOTOUCH: 'No touch',
  };
  const n = names[contractType] || contractType;
  return barrier === null || barrier === undefined || barrier === '' ? n : `${n} ${barrier}`;
}

// ---------- start small, grow from winnings ----------

/**
 * Next stake = base + share × profit so far this run (never below the base, never above maxStake).
 * Only winnings are put back in, so a run never risks more of your own money than the base stake
 * per trade; after a loss the extra shrinks with the profit.
 */
export function growStake(base, runPL, share = 0.5, maxStake = 0) {
  const s = base + Math.max(0, runPL) * share;
  return round2(maxStake > 0 ? Math.min(s, Math.max(base, maxStake)) : s);
}

// ---------- multipliers (stay in until take profit or stop loss) ----------

/**
 * Odds of a Multiplier trade with a take profit and stop loss, treating price as a random walk
 * (which Deriv's indices are, by design). P/L = stake × multiplier × move% − commission, so:
 *  - take profit fires after a move of (tp + commission) ÷ (stake × multiplier) up,
 *  - stop loss after (sl − commission) ÷ (stake × multiplier) down (no SL: the stake, i.e. stop out),
 *  - chance of reaching TP first = SL distance ÷ (TP distance + SL distance) (gambler's ruin),
 *  - average result = −commission, whatever TP and SL you choose,
 *  - typical length ≈ TP distance × SL distance ÷ tick spread² (in ticks).
 * sigma: tick-to-tick spread in price units; price: current price (both optional, for the length).
 */
export function multOdds({ stake, multiplier, tp, sl, commission, sigma = 0, price = 0 }) {
  const N = stake * multiplier, c = commission || 0;
  const loss = sl > 0 ? Math.min(sl, stake) : stake;
  const up = tp > 0 ? (tp + c) / N : Infinity, down = Math.max(0, (loss - c) / N);
  const winP = up === Infinity ? 0 : down / (up + down);
  const ticks = sigma > 0 && price > 0 && up !== Infinity ? Math.round((up * price) * (down * price) / (sigma * sigma)) : null;
  return {
    winP, pLose: 1 - winP, netWin: tp > 0 ? round2(tp) : 0, netLoss: round2(loss),
    breakEven: tp > 0 ? loss / (tp + loss) : 1, ev: -c, costPerRisk: c / loss, cost100: (100 * c) / loss, ticks,
    upPct: up, downPct: down,
  };
}

/** Why a Multiplier trade closed: 'tp', 'sl', 'stopout' or 'you' (sold by hand). */
export function multClosedBy(profit, tp, sl, stake) {
  const near = (a, b) => Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.02);
  if (tp > 0 && profit >= tp - 0.01) return 'tp';
  if (sl > 0 && near(profit, -sl)) return 'sl';
  if (profit <= -stake + 0.01) return 'stopout';
  if (sl > 0 && profit < -sl) return 'sl'; // a fast move can close a little past the stop
  return 'you';
}

// ---------- odds, cost, expected value ----------

/** Payout ratio R: what one unit of stake returns on a win (stake included). */
export function payoutRatio(payout, askPrice) {
  return askPrice > 0 ? payout / askPrice : 0;
}

/** Cost per $100 staked = (1 − p × R) × 100. Positive means you lose that much on average. */
export function costPer100(p, R) {
  return (1 - p * R) * 100;
}

/** Expected result of a set of contracts: Σ stake_i × (p_i × R_i − 1). Exact by linearity. */
export function expectedValue(legs) {
  return legs.reduce((s, l) => s + l.stake * (l.p * l.R - 1), 0);
}

/**
 * Touch chance implied by Deriv's own prices. A touch and a no-touch at the same barrier
 * should add up to 100%; the excess is Deriv's margin, which we strip proportionally.
 * Without the no-touch price we fall back to 1/R, which overstates the chance.
 */
export function impliedTouchProb(rTouch, rNoTouch) {
  const a = rTouch > 0 ? 1 / rTouch : 0;
  if (!(rNoTouch > 0)) return { p: a, margin: null, exact: false };
  const b = 1 / rNoTouch;
  return { p: a / (a + b), margin: a + b - 1, exact: true };
}

// ---------- Jump 100 tie edge ----------
// When an index's price is low, one pip is large next to a typical tick move, so many ticks don't move at all.
// "Rise or equal" (CALLE) / "Fall or equal" (PUTE) over 1 tick wins on a tie, but Deriv pays a fixed ratio.
const erfA = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
const PhiN = (x) => 0.5 * (1 + erfA(x / Math.SQRT2));
const phiN = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
const YEAR_S = 365 * 24 * 3600;
/** Chance the next pip-rounded tick equals this one when the hidden price moves N(0, sdPips²) per tick. */
export function tieProb(sdPips) {
  if (!(sdPips > 0)) return 1;
  return 2 * ((PhiN(1 / sdPips) - 0.5) - sdPips * (phiN(0) - phiN(1 / sdPips)));
}
/**
 * Odds of a 1-tick Rise-or-equal / Fall-or-equal at `price` (stated vol, seconds per tick, pip) against payout ratio R.
 * Returns the tie chance, win chance, break-even, expected return per $1, and the price above which it stops paying.
 */
export function tieEdge({ price, R, vol = 1, secs = 1, pip = 0.01 }) {
  const sdAt = (x) => (x * vol * Math.sqrt(secs / YEAR_S)) / pip;
  const pAt = (x) => (1 + tieProb(sdAt(x))) / 2;
  const tie = tieProb(sdAt(price)), p = (1 + tie) / 2;
  let lo = 0.01, hi = 1e6; // win chance falls as the price rises; find where p × R = 1
  if (R > 1) { for (let i = 0; i < 80; i++) { const mid = Math.sqrt(lo * hi); if (pAt(mid) * R >= 1) lo = mid; else hi = mid; } }
  return { tie, p, needs: R > 0 ? 1 / R : 1, ev: p * R - 1, maxPrice: R > 1 ? lo : 0 };
}

// ---------- Jump Edge 2.0 watchdogs (they protect the edge; they don't add any) ----------

/**
 * Share of recent ticks that didn't move, from displayed quotes (numbers or strings), compared at `pipDigits`.
 * With `epochs`, only back-to-back ticks (`step` seconds apart; default the smallest gap seen) count: after a dropped connection the stream has
 * gaps, and comparing ticks across a gap would make the market look as if it ties less than it does.
 */
export function observedTies(quotes, pipDigits = 2, epochs = null, step = null) {
  const P = 10 ** pipDigits, q = (quotes || []).map((x) => Math.round(Number(x) * P));
  if (epochs && step == null) { step = Infinity; for (let i = 1; i < epochs.length; i++) { const d = epochs[i] - epochs[i - 1]; if (d > 0 && d < step) step = d; } }
  let ties = 0, n = 0;
  for (let i = 1; i < q.length; i++) {
    if (!Number.isFinite(q[i]) || !Number.isFinite(q[i - 1])) continue;
    if (epochs && epochs.length === q.length && epochs[i] - epochs[i - 1] !== step) continue;
    n++; if (q[i] === q[i - 1]) ties++;
  }
  return { n, ties, tie: n ? ties / n : 0 };
}
/**
 * Live check of the tie edge from the ticks themselves (no model): win chance (1 + tie share) / 2 and its upper
 * 95% bound. `below` is true when even the upper bound can't reach the payout's break-even.
 */
export function tieCheck({ tie, n, R }) {
  const p = (1 + tie) / 2, se = n > 0 ? Math.sqrt(tie * (1 - tie) / n) / 2 : 1;
  return { p, hi: p + 1.96 * se, needs: R > 0 ? 1 / R : 1, below: n >= 100 && p + 1.96 * se < (R > 0 ? 1 / R : 1) };
}
/**
 * Drift alarm on real trade results (one-sided CUSUM). Each win/loss is scored for "winning at p0 (below break-even)"
 * against "winning at p1 (what the edge says)"; the score resets at 0 and the alarm fires once it passes h.
 * With p1 78.6%, p0 74.2% and h 4: a false alarm about once in 10,000 healthy trades; a break-even run is caught
 * after ~800 trades on average, a 70% run after ~230.
 */
export function cusumDrift(results, { p1, p0, h = 4 }) {
  if (!(p1 > p0) || !(p0 > 0) || !(p1 < 1)) return { s: 0, stop: false, n: 0, at: -1 };
  const w = Math.log(p0 / p1), l = Math.log((1 - p0) / (1 - p1));
  let s = 0, at = -1, n = 0;
  for (const won of results || []) { n++; s = Math.max(0, s + (won ? w : l)); if (at < 0 && s > h) at = n; }
  return { s, stop: at >= 0, n, at };
}
/** Kelly stake for a bet that wins `p` and pays ratio R (stake back included), as a share of `balance`. */
export function kellyStake({ p, R, balance, fraction = 0.25 }) {
  const b = R - 1, f = b > 0 ? Math.max(0, (p * b - (1 - p)) / b) : 0;
  return { full: f, share: f * fraction, stake: round2(Math.max(0, balance || 0) * f * fraction) };
}

/**
 * Jump Edge's run limits: down 25 stakes (room for ordinary losing streaks), and up either the user's own take
 * profit or, when that's blank, 50 stakes.
 */
export function jumpLimits(cost, tp) {
  const take = Number(tp) > 0 ? round2(Number(tp)) : round2(cost * 50);
  return { takeProfit: take, maxLoss: round2(cost * 25), ownTp: Number(tp) > 0 };
}
/**
 * True when the last `n` moves of back-to-back ticks all went in direction `dir` (−1 down, +1 up). A gap in the
 * epochs (a missed tick) means we can't tell, so it returns false.
 */
export function movesInARow(quotes, epochs, n, dir = -1) {
  const q = quotes || [], m = q.length;
  if (!(n > 0) || m < n + 1) return false;
  for (let k = m - n; k < m; k++) {
    if (epochs && epochs.length === m && epochs[k] - epochs[k - 1] !== epochs[m - 1] - epochs[m - 2]) return false;
    const d = Number(q[k]) - Number(q[k - 1]);
    if (!(dir < 0 ? d < 0 : d > 0)) return false;
  }
  return true;
}
// ---------- limits worked out from the stake ----------

/** A run stops once it's up or down this many stakes (risk two to make two). */
export const RUN_STAKES = 2;
/** Stop limits for a bot whose trade costs `cost`: up or down RUN_STAKES × cost. */
export function limitsFor(cost) {
  const v = round2(Math.max(0, cost) * RUN_STAKES);
  return { takeProfit: v, maxLoss: v };
}

// ---------- two-leg sizing ----------

/**
 * Profit per win that makes a two-leg pair cost about `total` in all (you enter a stake, not a profit):
 * the winning leg pays X = total ÷ (1/R1 + 1/R2), so the pair nets X − total when one leg wins.
 * Never below 0.01, so a pair that can't make a profit gets twoLegStakes' explanation.
 */
export function targetForTotal(total, r1, r2) {
  if (!(total > 0) || !(r1 > 1) || !(r2 > 1)) return 0;
  return Math.max(0.01, round2(total / (1 / r1 + 1 / r2) - total));
}

/**
 * Size two legs so that if either one wins alone, the batch nets `target`.
 * X = target / (1 − 1/R1 − 1/R2), stake_i = ceil2(X / R_i), at least MIN_STAKE.
 */
export function twoLegStakes({ target, r1, r2, minStake = MIN_STAKE }) {
  if (!(target > 0)) return { ok: false, reason: 'Enter a profit per win above zero.' };
  if (!(r1 > 1) || !(r2 > 1)) {
    return { ok: false, reason: 'Waiting for prices from Deriv for both legs.' };
  }
  const denom = 1 - 1 / r1 - 1 / r2;
  if (denom <= 0) {
    return {
      ok: false,
      reason:
        'These two legs pay too little together. One of them wins so often that their combined ' +
        'payout can never cover both stakes, so no stake size reaches your target. ' +
        'Use a wider offset or legs that leave some outcomes uncovered.',
    };
  }
  const x = target / denom;
  const s1 = Math.max(ceil2(x / r1), minStake);
  const s2 = Math.max(ceil2(x / r2), minStake);
  const total = round2(s1 + s2);
  return {
    ok: true,
    x,
    stakes: [s1, s2],
    total,
    netIf: [round2(s1 * r1 - total), round2(s2 * r2 - total)],
    netIfBoth: round2(s1 * r1 + s2 * r2 - total),
    netIfNone: -total,
  };
}

/**
 * Hybrid: DIGITOVER A + DIGITUNDER B on the same tick. Returns the per-digit outcome.
 * Refuses when the two win sets cover every digit: one leg always wins, so you only pay margin.
 */
export function hybridCheck(a, b) {
  const over = winSet('DIGITOVER', a);
  const under = winSet('DIGITUNDER', b);
  const covered = new Set([...over, ...under]);
  if (covered.size === 10) {
    return {
      ok: false,
      reason:
        `Over ${a} and Under ${b} together cover every digit, so one leg always wins and you ` +
        'pay Deriv’s margin on both. Pick barriers that leave at least one digit uncovered.',
    };
  }
  const both = over.filter((d) => under.includes(d));
  const neither = DIGITS.filter((d) => !covered.has(d));
  return { ok: true, over, under, both, neither, pOver: over.length / 10, pUnder: under.length / 10 };
}

/** Exact outcome table for a hybrid batch with given stakes and ratios. */
export function hybridOutcome({ a, b, stakes, ratios }) {
  const total = stakes[0] + stakes[1];
  let ev = 0;
  let pLoseBoth = 0;
  for (const d of DIGITS) {
    const w1 = d > a ? stakes[0] * ratios[0] : 0;
    const w2 = d < b ? stakes[1] * ratios[1] : 0;
    const net = w1 + w2 - total;
    ev += net / 10;
    if (!w1 && !w2) pLoseBoth += 0.1;
  }
  return { ev, pLoseBoth: round2(pLoseBoth * 100) / 100, pWinAny: 1 - pLoseBoth };
}

// ---------- martingale and risk ----------

/** Stake for a single-leg bot at a martingale step (0 = first batch). */
export function martingaleStake(base, multiplier, step) {
  return Math.max(ceil2(base * multiplier ** step), MIN_STAKE);
}

/** Target for a two-leg bot: first batch uses the base target, later steps recover losses + extra. */
export function recoveryTarget(baseTarget, lossSoFar, extra, step) {
  return step === 0 ? baseTarget : round2(lossSoFar + extra);
}

/**
 * Advance martingale state after a batch.
 * risk: { martingale, maxSteps } — maxSteps counts recovery batches after the first loss.
 */
export function nextMartingale(state, batchNet, risk) {
  if (batchNet >= 0 || !risk.martingale) return { step: 0, lossSoFar: 0, busted: false };
  const lossSoFar = round2(state.lossSoFar - batchNet);
  const step = state.step + 1;
  if (step > risk.maxSteps) return { step: 0, lossSoFar: 0, busted: true, lostSequence: lossSoFar };
  return { step, lossSoFar, busted: false };
}

/**
 * Worst case for a single-leg bot: every step loses.
 * count = contracts per batch (they settle on the same tick, so they win or lose together).
 */
export function worstCaseSingle({ base, multiplier, maxSteps, martingale, count = 1, p, R }) {
  const steps = martingale ? maxSteps : 0;
  const sequence = [];
  let totalLoss = 0;
  for (let k = 0; k <= steps; k++) {
    const stake = martingaleStake(base, multiplier, k);
    const cost = round2(stake * count);
    totalLoss = round2(totalLoss + cost);
    sequence.push({ step: k, stake, cost });
  }
  const q = 1 - p;
  return {
    sequence,
    totalLoss,
    batches: steps + 1,
    probAllLose: q ** (steps + 1),
    evPerBatch: round2(expectedValue([{ stake: base * count, p, R }])),
    maxBatchCost: sequence[sequence.length - 1].cost,
  };
}

/**
 * Worst case for a two-leg bot (Touch + Touch or Hybrid).
 * pLose = chance a batch loses both legs; legs = [{p, R}, {p, R}] for the expected value.
 */
export function worstCaseTwoLeg({ target, extra, maxSteps, martingale, r1, r2, pLose, legs }) {
  const steps = martingale ? maxSteps : 0;
  const sequence = [];
  let lossSoFar = 0;
  for (let k = 0; k <= steps; k++) {
    const t = recoveryTarget(target, lossSoFar, extra, k);
    const sz = twoLegStakes({ target: t, r1, r2 });
    if (!sz.ok) return { ok: false, reason: sz.reason };
    lossSoFar = round2(lossSoFar + sz.total);
    sequence.push({ step: k, target: t, stakes: sz.stakes, cost: sz.total });
  }
  const first = twoLegStakes({ target, r1, r2 });
  const ev = legs
    ? expectedValue([
        { stake: first.stakes[0], p: legs[0].p, R: r1 },
        { stake: first.stakes[1], p: legs[1].p, R: r2 },
      ])
    : null;
  return {
    ok: true,
    sequence,
    totalLoss: lossSoFar,
    batches: steps + 1,
    probAllLose: pLose ** (steps + 1),
    evPerBatch: ev === null ? null : round2(ev),
    maxBatchCost: sequence[sequence.length - 1].cost,
  };
}

/** "1 in N" wording for a probability. */
export function oneIn(p) {
  if (!(p > 0)) return 'never';
  if (p >= 0.5) return `${Math.round(p * 100)}% of the time`;
  const n = 1 / p;
  if (n < 10) return `about 1 in ${n.toFixed(1).replace(/\.0$/, '')}`;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1); // two significant figures
  return `about 1 in ${Math.round(n / mag) * mag}`;
}

/**
 * Risk check before a batch. Returns a reason string to stop, or null to go ahead.
 */
export function riskCheck({ batchCost, risk, sessionPL, todayPL, balance, isReal, allowReal }) {
  // sessionPL is this run's profit or loss (it resets each time a bot or session starts)
  if (isReal && !allowReal) {
    return 'Real-money trades are off. Switch on “Allow real-money trades” to place them.';
  }
  if (risk.maxStake > 0 && batchCost > risk.maxStake + 1e-9) {
    return `This batch costs ${batchCost.toFixed(2)}, above this bot’s max stake of ${risk.maxStake.toFixed(2)}. Lower the stake, or raise “Max stake per trade” under the bot’s limits.`;
  }
  if (risk.dailyLoss > 0 && todayPL <= -risk.dailyLoss + 1e-9) {
    return `Stopped: you are down ${Math.abs(todayPL).toFixed(2)} today, at your daily loss limit.`;
  }
  if (risk.dailyLoss > 0 && todayPL - batchCost < -risk.dailyLoss - 1e-9) {
    return `Stopped: losing this batch (${batchCost.toFixed(2)}) would take you past your daily loss limit.`;
  }
  if (risk.takeProfit > 0 && sessionPL >= risk.takeProfit - 1e-9) {
    return `Profit target reached: up ${sessionPL.toFixed(2)} this run.`;
  }
  if (risk.maxLoss > 0 && sessionPL <= -risk.maxLoss + 1e-9) {
    return `Max loss reached: down ${Math.abs(sessionPL).toFixed(2)} this run.`;
  }
  if (risk.maxLoss > 0 && -sessionPL + batchCost > risk.maxLoss + 1e-9) {
    const left = round2(risk.maxLoss + sessionPL);
    return `Stopped: only ${left.toFixed(2)} of your ${risk.maxLoss.toFixed(2)} max loss is left, less than the next stake of ${batchCost.toFixed(2)}.`;
  }
  if (balance !== null && balance !== undefined && batchCost > balance + 1e-9) {
    return `This batch costs ${batchCost.toFixed(2)} but the balance is ${Number(balance).toFixed(2)}.`;
  }
  return null;
}

// ---------- market statistics ----------

/** Count of each last digit over the most recent `window` digits. */
export function digitCounts(digits, window) {
  const slice = digits.slice(-window);
  const counts = new Array(10).fill(0);
  for (const d of slice) counts[d]++;
  return { counts, total: slice.length, pct: counts.map((c) => (slice.length ? (c / slice.length) * 100 : 0)) };
}

/** Standard deviation of tick-to-tick changes over the last n+1 quotes. */
export function perTickSigma(quotes, n = 100) {
  const q = quotes.slice(-(n + 1));
  if (q.length < 3) return 0;
  const diffs = [];
  for (let i = 1; i < q.length; i++) diffs.push(q[i] - q[i - 1]);
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const v = diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / (diffs.length - 1);
  return Math.sqrt(v);
}

/** Relative barrier string for an offset, at the market's pip size: "+0.23" / "-0.23". */
export function offsetBarrier(offset, pipSize, sign) {
  const pip = 10 ** -pipSize;
  const v = Math.max(Math.round(offset / pip) * pip, pip);
  return `${sign < 0 ? '-' : '+'}${v.toFixed(pipSize)}`;
}

/** Share of recent digits matching each side, for the bulk trader buttons. */
export function sideFrequency(digits, contractType, barrier, window = 100) {
  const slice = digits.slice(-window);
  if (!slice.length) return 0;
  const set = new Set(winSet(contractType, barrier));
  return (slice.filter((d) => set.has(d)).length / slice.length) * 100;
}

// ---------- Speedbot trigger ----------

/**
 * trigger: { mode: 'every' } | { mode: 'digit', digit } |
 *          { mode: 'run', n, cond: 'even'|'odd'|'over'|'under', x }
 */
export function triggerMatches(trigger, digits) {
  if (!digits.length) return false;
  if (trigger.mode === 'every') return true;
  if (trigger.mode === 'digit') return digits[digits.length - 1] === Number(trigger.digit);
  if (trigger.mode === 'run') {
    const n = Math.max(1, Number(trigger.n) || 1);
    if (digits.length < n) return false;
    const x = Number(trigger.x);
    const test = {
      even: (d) => d % 2 === 0,
      odd: (d) => d % 2 === 1,
      over: (d) => d > x,
      under: (d) => d < x,
    }[trigger.cond];
    return !!test && digits.slice(-n).every(test);
  }
  return false;
}

// ---------- results ----------

export function summarize(txs) {
  let pl = 0, won = 0, lost = 0, staked = 0, payout = 0;
  for (const t of txs) {
    if (t.status !== 'won' && t.status !== 'lost') continue;
    pl += t.profit;
    staked += t.buyPrice;
    payout += t.status === 'won' ? t.payout : 0;
    if (t.status === 'won') won++; else lost++;
  }
  const n = won + lost;
  return { pl: round2(pl), won, lost, winRate: n ? (won / n) * 100 : 0, staked: round2(staked), payout: round2(payout) };
}

export function toCSV(rows, columns) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(','))].join('\n');
}

export function fmtMoney(v, currency = '') {
  const n = Number(v);
  const s = Math.abs(n).toFixed(2);
  return `${n < 0 ? '−' : ''}${s}${currency ? ` ${currency}` : ''}`;
}

/**
 * Are your settled trades beating break-even, or is it luck? Uses each trade's own payout ratio.
 * Break-even win rate = 1 / average R. The ± is a 95% margin for the observed win rate.
 */
export function trackRecord(txs) {
  const done = txs.filter((t) => (t.status === 'won' || t.status === 'lost') && t.buyPrice > 0 && t.payout > 0);
  const n = done.length;
  if (!n) return null;
  const wins = done.filter((t) => t.status === 'won').length;
  const avgR = done.reduce((s, t) => s + t.payout / t.buyPrice, 0) / n;
  const be = 1 / avgR;
  const rate = wins / n;
  const margin = 1.96 * Math.sqrt(Math.max(rate * (1 - rate), 0.0001) / n);
  let verdict;
  if (n < 30) verdict = 'Too few trades to tell skill from luck. Results this early are mostly chance.';
  else if (rate - margin > be) verdict = 'Above break-even by more than luck usually explains. Keep checking: on synthetic indices this rarely lasts.';
  else if (rate + margin < be) verdict = 'Below break-even by more than luck explains. This setup is losing money.';
  else verdict = rate >= be ? 'Above break-even so far, but within what luck alone produces.' : 'Below break-even so far, within what luck alone produces.';
  return { n, wins, rate, margin, breakEven: be, verdict };
}
