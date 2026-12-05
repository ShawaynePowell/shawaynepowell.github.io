// Batch runner, martingale state, risk checks, auto loop and the Speedbot trigger.
import * as S from './strategies.js?v=4c9f8961d2';
import { tickSdPips, tickPeakEdge } from './tickpeak.js?v=4c9f8961d2';
import { marketName as marketLabel } from './market.js?v=4c9f8961d2';
import { takeProfitFor } from './accu.js?v=4c9f8961d2';
import { buildCandles, tickCandles, autoLines, detectBreak } from './trend.js?v=4c9f8961d2';

const REF_STAKE = 10;
const DAY_KEY = 'ticklab.day.v1';
export const TOUCH_MULTIPLES = [0.8, 1, 1.3, 1.6, 2, 2.5];

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function readDay() {
  try {
    const v = JSON.parse(localStorage.getItem(DAY_KEY) || 'null');
    return v && v.date === today() ? v : { date: today(), byAccount: {} };
  } catch { return { date: today(), byAccount: {} }; }
}
function writeDay(v) { try { localStorage.setItem(DAY_KEY, JSON.stringify(v)); } catch { /* storage off */ } }

export const DEFAULT_RISK = {
  martingale: false, maxSteps: 3, multiplier: 2, extra: 1,
  maxStake: 50, takeProfit: 10, pauseMs: 1000, stopOnBust: true,
};

/**
 * Higher/Lower contract for a direction and barrier offset.
 * offset > 0 puts the barrier past the price in the trade's direction (harder, pays more);
 * offset < 0 puts it on the other side (easier, pays less); 0 means plain Rise/Fall (CALL/PUT).
 * `comp` is the opposite contract at the same barrier, used to read Deriv's margin.
 */
export function hlContract(dir, offset, pip) {
  const up = dir === 'higher';
  if (!offset) return up ? { ct: 'CALL', barrier: null, comp: 'PUT' } : { ct: 'PUT', barrier: null, comp: 'CALL' };
  const b = S.offsetBarrier(Math.abs(offset), pip, (up ? 1 : -1) * Math.sign(offset));
  return up ? { ct: 'HIGHER', barrier: b, comp: 'LOWER' } : { ct: 'LOWER', barrier: b, comp: 'HIGHER' };
}

/** Deriv's allowed durations: Higher/Lower 5–10 ticks or 15 s+, Rise/Fall 1–10 ticks or 15 s+. */
export function durationProblem(ct, duration, unit) {
  if (unit === 't') {
    const min = ct === 'HIGHER' || ct === 'LOWER' ? 5 : 1;
    if (duration < min || duration > 10) return `Use ${min}–10 ticks for this trade.`;
  }
  if (unit === 's' && duration < 15) return 'Use at least 15 seconds.';
  return null;
}

/**
 * Price a bot setup and work out win chance, cost per $100, worst case and expected value.
 * bot kinds: digit {contract_type, barrier, stake, count}, speed (same as digit, count 1),
 *            touch2 {offset, duration, target}, hybrid {a, b, target}.
 */
export async function assess({ bot, risk, pricer, market, currency }) {
  const symbol = bot.symbol || market.symbol; // a bot in Auto is priced on the market it picked
  if (bot.kind === 'mult') {
    if (!(bot.multiplier > 0)) return { ok: false, reason: 'Multipliers aren’t offered on this market. Pick a Volatility index.' };
    if (!(bot.stake >= 1)) return { ok: false, reason: 'Multiplier trades need a stake of at least 1.00.' };
    if (!(bot.sl > 0) && !(bot.tp > 0)) return { ok: false, reason: 'Set a take profit and a stop loss.' };
    if (bot.sl > bot.stake) return { ok: false, reason: `The stop loss can’t be more than the stake (${bot.stake.toFixed(2)}).` };
    const q = await pricer.priceMult({ symbol: bot.symbol || symbol, contract_type: 'MULTUP', multiplier: bot.multiplier, stake: bot.stake, currency });
    if (q.error) return { ok: false, reason: q.error };
    const m = S.multOdds({ stake: bot.stake, multiplier: bot.multiplier, tp: bot.tp, sl: bot.sl, commission: q.commission, sigma: market.sigma?.(100) || 0, price: market.quotes?.at(-1) || 0 });
    return { ok: true, exact: false, mult: true, multiplier: bot.multiplier, ...m, batchCost: S.round2(bot.stake), commission: q.commission };
  }
  if (bot.kind === 'peak') {
    // High/Low Ticks ("tick k is the highest/lowest of 5"). Deriv pays a flat table and pays every tied tick, so while
    // the index moves only a few pips a tick, ties lift the real chances above what the table assumes (run 9 lead).
    const sym = bot.symbol || symbol;
    const sides = bot.sides || ['TICKHIGH'], ticks = bot.ticks;
    const quotes = await Promise.all(sides.map((ct) => Promise.all([1, 2, 3, 4, 5].map((k) => pricer.price({ symbol: sym, contract_type: ct, duration: 5, unit: 't', stake: bot.stake, currency, selectedTick: k, ttl: bot.ttl || 60_000 })))));
    const bad = quotes.flat().find((q) => q.error);
    if (bad) return { ok: false, reason: bad.error };
    const price = market.symbol === sym ? Number(market.quotes.at(-1)) : 0;
    if (!(price > 0)) return { ok: false, reason: `Waiting for ${marketLabel(sym)} prices…` };
    const pip = market.pip ? 10 ** -market.pip : 0.01, vol = bot.vol || 1, secs = bot.secs || 2;
    const k = ticks.length === 5 ? 'all' : ticks[0];
    const payoutsOf = (qs) => Object.fromEntries(qs.map((q, i) => [i + 1, q.R]));
    const evAt = (x) => {
      const sd = tickSdPips({ price: x, vol, secs, pip });
      const r = quotes.map((qs) => tickPeakEdge({ sd, k, payouts: payoutsOf(qs) }));
      return r.some((e) => !e) ? null : { ev: r.reduce((s, e) => s + e.ev, 0) / r.length, p: r.reduce((s, e) => s + e.p, 0) / r.length, sd };
    };
    const now = evAt(price);
    if (!now) return { ok: false, reason: `${marketLabel(sym)} moves too little per tick for this model right now.` };
    let lo = price / 50, hi = price * 50; // where the edge reaches zero (it shrinks as the price rises)
    for (let i = 0; i < 60; i++) { const mid = Math.sqrt(lo * hi), e = evAt(mid); if (e && e.ev > 0) lo = mid; else hi = mid; }
    const maxPrice = evAt(lo)?.ev > 0 ? lo : 0;
    const n = ticks.length * sides.length, batchCost = S.round2(bot.stake * n);
    const winP = now.p / ticks.length; // average chance per contract
    const ok = now.ev > (bot.minEdge ?? 0);
    return {
      ok, peak: true, exact: false, price, sd: now.sd, ev: now.ev, maxPrice, ticks, sides,
      Rs: quotes[0].map((q) => q.R), batchCost, winP, R: (1 + now.ev) / winP, pLose: 1 - winP, cost100: -now.ev * 100, netWin: 0, worst: null,
      reason: ok ? '' : `No edge right now: ${marketLabel(sym)} is at ${price.toFixed(2)}, so a tick moves about ${now.sd.toFixed(1)} price steps and ties are too rare. By the model this would ${now.ev < 0 ? 'lose' : 'make'} about ${Math.abs(now.ev * 100).toFixed(2)} per $100. ${maxPrice ? `It only trades below about ${maxPrice.toFixed(0)}.` : ''}`,
    };
  }
  if (bot.kind === 'tie') {
    // Jump 100 tie edge: 1-tick Rise-or-equal / Fall-or-equal, won on a tick that doesn't move
    const sym = bot.symbol || symbol;
    const n = bot.ticks || 1;
    const q = await pricer.price({ symbol: sym, contract_type: bot.contract_type, duration: n, unit: 't', stake: bot.stake, currency, ttl: bot.ttl || 20_000 });
    if (q.error) return { ok: false, reason: q.error };
    const price = market.symbol === sym ? Number(market.quotes.at(-1)) : 0;
    if (!(price > 0)) return { ok: false, reason: `Waiting for ${sym} prices…` };
    const e = S.tieEdge({ price, R: q.R, secs: n, pip: market.pip ? 10 ** -market.pip : 0.01 }); // JD100 ticks every second
    const worst = S.worstCaseSingle({ base: bot.stake, multiplier: 1, maxSteps: 0, martingale: false, count: 1, p: e.p, R: q.R });
    const ok = e.ev >= (bot.minEdge ?? 0.01);
    return {
      ok, tie: true, exact: false, winP: e.p, R: q.R, cost100: S.costPer100(e.p, q.R), batchCost: S.round2(bot.stake), worst,
      pLose: 1 - e.p, netWin: S.round2(bot.stake * (q.R - 1)), price, tieP: e.tie, maxPrice: e.maxPrice, ev: e.ev, ticks: n,
      reason: ok ? '' : `No edge right now: ${sym} is at ${price.toFixed(2)} and Deriv pays ${q.R.toFixed(3)}, so it would win about ${(e.p * 100).toFixed(1)}% against ${(e.needs * 100).toFixed(1)}% needed. It only trades below about ${(e.maxPrice - 1).toFixed(1)}.`,
    };
  }
  if (bot.kind === 'digit' || bot.kind === 'speed') {
    const p = S.digitWinProb(bot.contract_type, bot.barrier);
    const q = await pricer.price({ symbol, contract_type: bot.contract_type, barrier: bot.barrier, duration: bot.duration || 1, stake: bot.stake, currency });
    if (q.error) return { ok: false, reason: q.error };
    const count = bot.count || 1;
    const worst = S.worstCaseSingle({ base: bot.stake, multiplier: risk.multiplier, maxSteps: risk.maxSteps, martingale: risk.martingale, count, p, R: q.R });
    return {
      ok: true, exact: true, winP: p, R: q.R, cost100: S.costPer100(p, q.R),
      batchCost: S.round2(bot.stake * count), worst, pLose: 1 - p,
      netWin: S.round2(bot.stake * count * (q.R - 1)),
    };
  }
  if (bot.kind === 'touch2') {
    const pip = market.pip;
    const up = S.offsetBarrier(bot.offset, pip, 1);
    const dn = S.offsetBarrier(bot.offset, pip, -1);
    const base = { symbol, duration: bot.duration || 5, stake: REF_STAKE, currency };
    const [tu, td, nu, nd] = await Promise.all([
      pricer.price({ ...base, contract_type: 'ONETOUCH', barrier: up }),
      pricer.price({ ...base, contract_type: 'ONETOUCH', barrier: dn }),
      pricer.price({ ...base, contract_type: 'NOTOUCH', barrier: up, ttl: 60_000 }), // only used to read the margin
      pricer.price({ ...base, contract_type: 'NOTOUCH', barrier: dn, ttl: 60_000 }),
    ]);
    const err = tu.error || td.error;
    if (err) return { ok: false, reason: err };
    const p1 = S.impliedTouchProb(tu.R, nu.R);
    const p2 = S.impliedTouchProb(td.R, nd.R);
    return twoLegResult({ bot, risk, r1: tu.R, r2: td.R, p1: p1.p, p2: p2.p, exact: false, barriers: [up, dn], marginKnown: p1.exact && p2.exact });
  }
  if (bot.kind === 'hybrid') {
    const h = S.hybridCheck(bot.a, bot.b);
    if (!h.ok) return { ok: false, reason: h.reason };
    const base = { symbol, duration: 1, stake: REF_STAKE, currency };
    const [o, u] = await Promise.all([
      pricer.price({ ...base, contract_type: 'DIGITOVER', barrier: bot.a }),
      pricer.price({ ...base, contract_type: 'DIGITUNDER', barrier: bot.b }),
    ]);
    if (o.error || u.error) return { ok: false, reason: o.error || u.error };
    return twoLegResult({ bot, risk, r1: o.R, r2: u.R, p1: h.pOver, p2: h.pUnder, exact: true, hybrid: h });
  }
  if (bot.kind === 'scan' && bot.accu) {
    // Smart scan: the odds are the best market and growth rate found by the live analysis
    const r = bot.accu.best();
    if (!r) return { ok: false, reason: bot.accu.status?.() || 'Analysing every market…' };
    return { ok: true, accu: true, ...r, batchCost: S.round2(bot.stake), ticks: bot.accu.ticks };
  }
  if (bot.kind === 'scan' && bot.mult) {
    const list = await pricer.multipliers(symbol);
    const multiplier = list[Math.min(bot.mult.idx, list.length - 1)] || 0;
    return assess({ bot: { kind: 'mult', dir: 'higher', stake: bot.stake, multiplier, tp: bot.mult.tp, sl: bot.mult.sl }, risk, pricer, market, currency });
  }
  if (bot.kind === 'scan') {
    return assess({ bot: { kind: 'hl', dir: 'higher', offset: 0, duration: bot.duration, unit: bot.unit, stake: bot.stake, count: 1 }, risk, pricer, market, currency });
  }
  if (bot.kind === 'scalp') {
    return assess({ bot: { kind: 'hl', dir: 'higher', offset: 0, duration: bot.ticks, unit: 't', stake: bot.stake, count: 1 }, risk, pricer, market, currency });
  }
  if (bot.kind === 'hl' || bot.kind === 'hl2') {
    const sym = bot.symbol || symbol;
    const pip = bot.pip ?? market.pip;
    const unit = bot.unit || 't';
    const legsFor = bot.kind === 'hl' ? [hlContract(bot.dir, bot.offset, pip)] : [hlContract('higher', bot.offset, pip), hlContract('lower', bot.offset, pip)];
    for (const l of legsFor) { const d = durationProblem(l.ct, bot.duration, unit); if (d) return { ok: false, reason: d }; }
    const stake = bot.kind === 'hl' ? bot.stake : REF_STAKE;
    const base = { symbol: sym, duration: bot.duration, unit, stake, currency };
    const quotes = await Promise.all(legsFor.flatMap((l) => [
      pricer.price({ ...base, contract_type: l.ct, barrier: l.barrier }),
      pricer.price({ ...base, contract_type: l.comp, barrier: l.barrier, ttl: 30_000 }), // only used to read the margin
    ]));
    const bad = quotes.find((q, i) => i % 2 === 0 && q.error);
    if (bad) return { ok: false, reason: bad.error };
    const probs = legsFor.map((_, i) => S.impliedTouchProb(quotes[2 * i].R, quotes[2 * i + 1].R));
    if (bot.kind === 'hl') {
      const R = quotes[0].R, p = probs[0].p, count = bot.count || 1;
      const worst = S.worstCaseSingle({ base: bot.stake, multiplier: risk.multiplier, maxSteps: risk.maxSteps, martingale: risk.martingale, count, p, R });
      return {
        ok: true, exact: false, winP: p, R, cost100: S.costPer100(p, R), batchCost: S.round2(bot.stake * count), worst,
        pLose: 1 - p, netWin: S.round2(bot.stake * count * (R - 1)), payout: quotes[0].payout, marginKnown: probs[0].exact,
        barriers: [legsFor[0].barrier], contract: legsFor[0].ct,
      };
    }
    // Higher above + Lower below can't both win, so p1 + p2 is the real chance of a win.
    return twoLegResult({ bot, risk, r1: quotes[0].R, r2: quotes[2].R, p1: probs[0].p, p2: probs[1].p, exact: false,
      barriers: legsFor.map((l) => l.barrier), marginKnown: probs[0].exact && probs[1].exact, exclusive: true });
  }
  return { ok: false, reason: 'Unknown setup.' };
}

function twoLegResult({ bot, risk, r1, r2, p1, p2, exact, barriers, hybrid, marginKnown, exclusive }) {
  const target = bot.total ? S.targetForTotal(bot.total, r1, r2) : bot.target; // a pair set by its total stake
  bot = { ...bot, target };
  const sz = S.twoLegStakes({ target, r1, r2 });
  if (!sz.ok) return { ok: false, reason: sz.reason, r1, r2 };
  let winP, pLose, ev;
  if (hybrid) {
    const o = S.hybridOutcome({ a: bot.a, b: bot.b, stakes: sz.stakes, ratios: [r1, r2] });
    winP = o.pWinAny; pLose = o.pLoseBoth; ev = o.ev;
  } else {
    // Both barriers can be touched in the same 5 ticks, so p1 + p2 is an upper bound on "at least one".
    winP = Math.min(1, p1 + p2); pLose = Math.max(0, 1 - p1 - p2);
    ev = S.expectedValue([{ stake: sz.stakes[0], p: p1, R: r1 }, { stake: sz.stakes[1], p: p2, R: r2 }]);
  }
  const worst = S.worstCaseTwoLeg({
    target: bot.target, extra: risk.martingale ? risk.extra : 0, maxSteps: risk.maxSteps, martingale: risk.martingale,
    r1, r2, pLose, legs: [{ p: p1 }, { p: p2 }],
  });
  if (!worst.ok) return { ok: false, reason: worst.reason };
  worst.evPerBatch = S.round2(ev);
  return {
    ok: true, exact, winP, pLose, r1, r2, p1, p2, stakes: sz.stakes, batchCost: sz.total,
    cost100: (-ev / sz.total) * 100, worst, barriers, netWin: sz.netIf[0], marginKnown, exclusive: !!exclusive,
  };
}

/** Every digit setup on the market, plus Touch + Touch at several volatility multiples. */
export async function findSetups({ pricer, market, currency, stake, target, risk }) {
  const rows = [];
  const digitSetups = [
    { contract_type: 'DIGITEVEN', barrier: null },
    { contract_type: 'DIGITODD', barrier: null },
    ...S.digitBarriers('DIGITOVER').map((b) => ({ contract_type: 'DIGITOVER', barrier: b })),
    ...S.digitBarriers('DIGITUNDER').map((b) => ({ contract_type: 'DIGITUNDER', barrier: b })),
    { contract_type: 'DIGITDIFF', barrier: 5 }, // every Differs digit prices the same
  ];
  const sigma = market.sigma(100);
  const jobs = digitSetups.map(async (d) => {
    const bot = { kind: 'digit', ...d, stake, count: 1, duration: 1 };
    const a = await assess({ bot, risk: { ...risk, martingale: false }, pricer, market, currency });
    if (a.ok) rows.push({ id: `${d.contract_type}-${d.barrier}`, label: S.contractLabel(d.contract_type, d.barrier), bot, ...a });
  });
  if (sigma > 0) {
    for (const m of TOUCH_MULTIPLES) {
      jobs.push((async () => {
        const offset = sigma * m;
        const bot = { kind: 'touch2', offset, duration: 5, target };
        const a = await assess({ bot, risk: { ...risk, martingale: false }, pricer, market, currency });
        if (a.ok) rows.push({ id: `touch-${m}`, label: `Touch + Touch ±${a.barriers[0].slice(1)}`, sub: `${m}× tick spread`, bot, ...a });
      })());
    }
  }
  await Promise.all(jobs);
  rows.sort((x, y) => y.winP - x.winP || x.cost100 - y.cost100);
  return rows;
}

/** The cheapest exactly-priced row among those shown (touch rows are estimates, so never tagged). */
export function lowestCostId(rows) {
  const exact = rows.filter((r) => r.exact);
  if (!exact.length) return null;
  return exact.reduce((a, b) => (b.cost100 < a.cost100 - 1e-9 ? b : a)).id;
}

export class Engine {
  constructor({ market, pricer, getTrading, getAccount, getBalance, isRealAllowed, onChange, onJournal, onContract, onTrade, marketFor, botId = 'manual', txs, journal }) {
    Object.assign(this, { market, pricer, getTrading, getAccount, getBalance, isRealAllowed, onChange, onJournal, onContract, onTrade });
    this.marketFor = marketFor || (() => market);
    this.live = new Map(); // contract_id → latest proposal_open_contract
    this.botId = botId;
    this.txs = txs || []; // bots share one history; each trade is tagged with its bot
    this.journal = journal || [];
    this.m = { step: 0, lossSoFar: 0 };
    this.sessionPL = 0;
    this.runPL = 0; // profit or loss since the current run started
    this.runLow = 0; this.runHigh = 0; // the run's lowest and highest running total (kept after it stops, until the next start)
    this.runTrades = 0;
    this.running = false;
    this.busy = false;
    this.batchNo = 0;
    this.stopReason = '';
  }

  log(text, level = 'info') {
    const entry = { at: new Date(), text, level };
    this.journal.unshift(entry);
    if (this.journal.length > 300) this.journal.pop();
    this.onJournal?.(entry);
  }

  get todayPL() {
    const acc = this.getAccount();
    return acc ? readDay().byAccount[acc.account_id] || 0 : 0;
  }
  addToday(v) {
    const acc = this.getAccount();
    if (!acc) return;
    const d = readDay();
    d.byAccount[acc.account_id] = S.round2((d.byAccount[acc.account_id] || 0) + v);
    writeDay(d);
  }

  resetMartingale() { this.m = { step: 0, lossSoFar: 0 }; }

  /** The stake for the next trade: your base stake, plus (with "start small") a share of this run's profit. */
  baseStake(stake, risk) {
    return S.growStake(stake, this.running ? this.runPL : 0, risk.grow ? 0.5 : 0, risk.maxStake || 0);
  }

  /** Turn a bot setup into concrete legs for the current martingale step. */
  async planBatch(bot, risk) {
    const currency = this.getAccount()?.currency || 'USD';
    const symbol = this.market.symbol;
    if (bot.kind === 'tie') {
      const m = this.marketFor(bot.symbol || symbol);
      const stake = Math.max(this.baseStake(bot.stake, risk), S.MIN_STAKE);
      const n = bot.ticks || 1;
      const leg = { contract_type: bot.contract_type, duration: n, unit: 't', stake, symbol: m.symbol, currency, label: `${bot.contract_type === 'PUTE' ? 'Fall' : 'Rise'} or equal ${n}t` };
      return { ok: true, legs: [leg], cost: S.round2(stake) };
    }
    if (bot.kind === 'peak') {
      const m = this.marketFor(bot.symbol || symbol);
      const stake = Math.max(bot.stake, S.MIN_STAKE);
      const legs = (bot.sides || ['TICKHIGH']).flatMap((ct) => bot.ticks.map((k) => ({ contract_type: ct, duration: 5, unit: 't', selectedTick: k, stake, symbol: m.symbol, currency, label: `Tick ${k} ${ct === 'TICKLOW' ? 'lowest' : 'highest'}` })));
      return { ok: true, legs, cost: S.round2(stake * legs.length) };
    }
    if (bot.kind === 'digit' || bot.kind === 'speed') {
      const stake = risk.martingale ? S.martingaleStake(this.baseStake(bot.stake, risk), risk.multiplier, this.m.step) : Math.max(this.baseStake(bot.stake, risk), S.MIN_STAKE);
      const count = bot.count || 1;
      const leg = { contract_type: bot.contract_type, barrier: bot.barrier, duration: bot.duration || 1, stake, symbol, currency };
      return { ok: true, legs: Array.from({ length: count }, () => ({ ...leg })), cost: S.round2(stake * count) };
    }
    if (bot.kind === 'accu') {
      const m = this.marketFor(bot.symbol || symbol);
      const stake = Math.max(1, risk.martingale ? S.martingaleStake(this.baseStake(bot.stake, risk), risk.multiplier, this.m.step) : this.baseStake(bot.stake, risk));
      const leg = { contract_type: 'ACCU', growth: bot.g, tpAmount: takeProfitFor(stake, bot.g, bot.ticks || 1), stake, symbol: m.symbol, currency, label: `Accumulator ${Math.round(bot.g * 100)}%` };
      return { ok: true, legs: [leg], cost: S.round2(stake) };
    }
    if (bot.kind === 'mult') {
      const m = this.marketFor(bot.symbol || symbol);
      if (!(bot.multiplier > 0)) return { ok: false, reason: 'Multipliers aren’t offered on this market.' };
      const stake = risk.martingale ? S.martingaleStake(this.baseStake(bot.stake, risk), risk.multiplier, this.m.step) : this.baseStake(bot.stake, risk);
      const ct = bot.dir === 'lower' ? 'MULTDOWN' : 'MULTUP';
      const leg = { contract_type: ct, multiplier: bot.multiplier, tpAmount: bot.tp || 0, slAmount: Math.min(bot.sl || 0, stake), stake, symbol: m.symbol, currency, label: `${ct === 'MULTUP' ? 'Up' : 'Down'} ×${bot.multiplier}` };
      return { ok: true, legs: [leg], cost: S.round2(stake) };
    }
    if (bot.kind === 'hl') {
      const m = this.marketFor(bot.symbol || symbol);
      const c = hlContract(bot.dir, bot.offset, m.pip);
      const d = durationProblem(c.ct, bot.duration, bot.unit);
      if (d) return { ok: false, reason: d };
      const stake = risk.martingale ? S.martingaleStake(this.baseStake(bot.stake, risk), risk.multiplier, this.m.step) : Math.max(this.baseStake(bot.stake, risk), S.MIN_STAKE);
      const count = Math.max(1, bot.count || 1);
      const leg = { contract_type: c.ct, barrier: c.barrier, duration: bot.duration, unit: bot.unit, stake, symbol: m.symbol, currency, tp: bot.tp || 0 };
      return { ok: true, legs: Array.from({ length: count }, () => ({ ...leg })), cost: S.round2(stake * count) };
    }
    let target = risk.martingale ? S.recoveryTarget(bot.target, this.m.lossSoFar, risk.extra, this.m.step) : bot.target;
    let legs;
    let r1, r2;
    let legSymbol = symbol;
    if (bot.kind === 'hl2') {
      const m = this.marketFor(bot.symbol || symbol);
      legSymbol = m.symbol;
      const hi = hlContract('higher', bot.offset, m.pip), lo = hlContract('lower', bot.offset, m.pip);
      const d = durationProblem(hi.ct, bot.duration, bot.unit);
      if (d) return { ok: false, reason: d };
      legs = [
        { contract_type: hi.ct, barrier: hi.barrier, duration: bot.duration, unit: bot.unit, tp: bot.tp || 0 },
        { contract_type: lo.ct, barrier: lo.barrier, duration: bot.duration, unit: bot.unit, tp: bot.tp || 0 },
      ];
    } else if (bot.kind === 'touch2') {
      const up = S.offsetBarrier(bot.offset, this.market.pip, 1);
      const dn = S.offsetBarrier(bot.offset, this.market.pip, -1);
      legs = [
        { contract_type: 'ONETOUCH', barrier: up, duration: bot.duration || 5 },
        { contract_type: 'ONETOUCH', barrier: dn, duration: bot.duration || 5 },
      ];
    } else {
      const h = S.hybridCheck(bot.a, bot.b);
      if (!h.ok) return { ok: false, reason: h.reason };
      legs = [
        { contract_type: 'DIGITOVER', barrier: bot.a, duration: 1 },
        { contract_type: 'DIGITUNDER', barrier: bot.b, duration: 1 },
      ];
    }
    // Price at a reference stake, size, then re-price at the sized stakes (payouts round to the cent).
    let stakes = [REF_STAKE, REF_STAKE];
    for (let pass = 0; pass < 2; pass++) {
      const [a, b] = await Promise.all(legs.map((l, i) => this.pricer.price({ symbol: legSymbol, currency, ...l, stake: stakes[i] })));
      if (a.error || b.error) return { ok: false, reason: a.error || b.error };
      r1 = a.R; r2 = b.R;
      if (bot.total) target = S.targetForTotal(this.baseStake(bot.total, risk), r1, r2); // a pair set by its total stake
      const sz = S.twoLegStakes({ target, r1, r2 });
      if (!sz.ok) return { ok: false, reason: sz.reason };
      stakes = sz.stakes;
    }
    return {
      ok: true, target, ratios: [r1, r2],
      legs: legs.map((l, i) => ({ ...l, stake: stakes[i], symbol: legSymbol, currency })),
      cost: S.round2(stakes[0] + stakes[1]),
      closeAt: bot.kind === 'touch2' && bot.closeAt ? target : 0, // Touch Hunter: close the pair once it's up by the target
    };
  }

  /**
   * Deriv's "not offered" refusals come from the account's own rules (prices come from the public
   * feed, which uses the standard rules). Ask the account which lengths it allows and say it plainly.
   */
  async explainRefusal(sock, leg, msg) {
    if (!leg || !/not offered/i.test(msg)) return msg;
    const kind = this.getAccount()?.account_type === 'real' ? 'real' : 'demo';
    const what = leg.label || leg.contract_type;
    const asked = `${leg.duration} ${leg.unit === 's' ? 'second' : leg.unit === 'm' ? 'minute' : 'tick'}${leg.duration === 1 ? '' : 's'}`;
    let detail = '';
    try {
      const r = await sock.send({ contracts_for: leg.symbol });
      const rows = (r.contracts_for?.available || []).filter((a) => a.contract_type === leg.contract_type);
      if (!rows.length) detail = ` Your ${kind} account isn’t offered this contract on this market at all.`;
      else {
        const mins = [...new Set(rows.map((a) => a.min_contract_duration).filter(Boolean))];
        const words = { t: 'tick', s: 'second', m: 'minute', h: 'hour', d: 'day' };
        const say = (v) => String(v).replace(/^(\d+)([tsmhd])$/, (_, n, u) => `${n} ${words[u]}${n === '1' ? '' : 's'}`);
        if (mins.length) detail = ` On your ${kind} account the shortest length Deriv allows is ${mins.map(say).join(' or ')}.`;
      }
    } catch { /* the list isn't available: keep the plain message */ }
    const tie = leg.contract_type === 'CALLE' || leg.contract_type === 'PUTE';
    return `Deriv refused “${what}” (${asked}) for your ${kind} account: ${msg.replace(/\.$/, '')}.${detail}`
      + (tie ? ' Jump Edge only works with 1-tick trades, so it can’t run on this account. The rules depend on which Deriv company holds the account; Deriv support can say if another real account type allows it.' : '');
  }

  async buyLeg(sock, leg) {
    if (leg.growth) {
      // Accumulator: grows each tick price stays in the band; the take profit closes it after N ticks.
      const parameters = { amount: leg.stake, basis: 'stake', contract_type: 'ACCU', currency: leg.currency, growth_rate: leg.growth, underlying_symbol: leg.symbol, limit_order: { take_profit: leg.tpAmount } };
      const r = await sock.send({ buy: 1, price: leg.stake, parameters });
      return r.buy;
    }
    if (leg.multiplier) {
      // Multiplier: no duration. It stays open until take profit, stop loss, stop out or you close it.
      const limit = {};
      if (leg.tpAmount > 0) limit.take_profit = S.round2(leg.tpAmount);
      if (leg.slAmount > 0) limit.stop_loss = S.round2(leg.slAmount);
      const parameters = { amount: leg.stake, basis: 'stake', contract_type: leg.contract_type, currency: leg.currency, multiplier: leg.multiplier, underlying_symbol: leg.symbol };
      if (Object.keys(limit).length) parameters.limit_order = limit;
      const r = await sock.send({ buy: 1, price: leg.stake, parameters });
      return r.buy;
    }
    const parameters = {
      amount: leg.stake, basis: 'stake', contract_type: leg.contract_type, currency: leg.currency,
      duration: leg.duration, duration_unit: leg.unit || 't', underlying_symbol: leg.symbol,
    };
    if (leg.barrier !== null && leg.barrier !== undefined && leg.barrier !== '') parameters.barrier = String(leg.barrier);
    if (leg.selectedTick) parameters.selected_tick = leg.selectedTick;
    // buy with parameters: one round trip, so both legs of a pair go out on the same tick.
    const r = await sock.send({ buy: 1, price: leg.stake, parameters });
    return r.buy;
  }

  settle(sock, contractId, tp = 0, watch = null) {
    return new Promise((resolve, reject) => {
      let done = false;
      let handle = null;
      let selling = false;
      const update = (poc) => {
        this.live.set(contractId, poc);
        this.onContract?.(poc);
        watch?.(poc, false);
        // Take profit: sell back to Deriv once profit reaches the target (price 0 = at market).
        if (tp > 0 && !selling && poc.is_sold !== 1 && poc.is_valid_to_sell === 1 && Number(poc.profit) >= tp) {
          selling = true;
          sock.send({ sell: contractId, price: 0 }).then((r) => {
            this.log(`Take profit: sold contract ${contractId} for ${Number(r.sell?.sold_for ?? 0).toFixed(2)}.`, 'win');
          }).catch((e) => { selling = false; this.log(`Couldn’t sell contract ${contractId} at take profit: ${e.message}`, 'warn'); });
        }
      };
      const finish = (poc) => {
        if (done) return;
        done = true;
        this.live.delete(contractId);
        this.onContract?.(poc);
        watch?.(poc, true);
        handle?.forget();
        resolve(poc);
      };
      const poll = async () => {
        while (!done) {
          try {
            const r = await sock.send({ proposal_open_contract: 1, contract_id: contractId });
            const poc = r.proposal_open_contract;
            if (poc && poc.is_sold === 1) { finish(poc); return; }
            if (poc) update(poc);
          } catch { /* retry */ }
          await new Promise((t) => setTimeout(t, 2000));
        }
      };
      sock.subscribe({ proposal_open_contract: 1, contract_id: contractId }, (msg) => {
        const poc = msg.proposal_open_contract;
        if (!poc || poc.contract_id !== contractId) return;
        globalThis.__pocProbe?.push({ at: Date.now(), ...poc }); // research only: off unless a study sets window.__pocProbe = []
        if (poc.is_sold === 1) finish(poc); else update(poc);
      }, { persistent: false, onDrop: poll }).then((h) => { handle = h; if (done) h.forget(); }).catch((e) => {
        if (e.code === 'Disconnected' || e.code === 'Timeout') poll(); else if (!done) { done = true; reject(e); }
      });
    });
  }

  /** Run one batch: buy every leg on the same tick, wait for all to settle, update state. */
  async runBatch(bot, risk, { manual = false } = {}) {
    const sock = this.getTrading();
    if (!sock) throw new Error('Connect your Deriv account to trade.');
    const plan = await this.planBatch(bot, risk);
    if (!plan.ok) throw new Error(plan.reason);
    const acc = this.getAccount();
    const reason = S.riskCheck({
      batchCost: plan.cost, risk, sessionPL: this.running ? this.runPL : 0, todayPL: this.todayPL,
      balance: this.getBalance(), isReal: acc?.account_type === 'real', allowReal: this.isRealAllowed(),
    });
    if (reason) { const e = new Error(reason); e.risk = true; throw e; }

    const batch = ++this.batchNo;
    const stepNote = risk.martingale && this.m.step > 0 ? ` (recovery step ${this.m.step})` : '';
    this.log(`Batch ${batch}${stepNote}: ${plan.legs.length} contract${plan.legs.length > 1 ? 's' : ''}, ${plan.cost.toFixed(2)} staked.`);

    const buys = await Promise.allSettled(plan.legs.map((l) => this.buyLeg(sock, l)));
    const bought = [];
    buys.forEach((b, i) => {
      const leg = plan.legs[i];
      if (b.status === 'fulfilled') {
        const tx = {
          bot: this.botId,
          batch, contractId: b.value.contract_id, time: new Date(b.value.purchase_time * 1000),
          symbol: leg.symbol, type: leg.contract_type, label: leg.label || S.contractLabel(leg.contract_type, leg.barrier),
          barrier: leg.barrier ?? '', buyPrice: Number(b.value.buy_price), payout: Number(b.value.payout),
          profit: 0, status: 'open', entry: '', exit: '', account: this.getAccount()?.account_id, tp: leg.tp || 0,
          ...(leg.multiplier ? { multiplier: leg.multiplier, tpAmount: leg.tpAmount, slAmount: leg.slAmount } : {}),
          ...(leg.growth ? { growth: leg.growth, tpAmount: leg.tpAmount } : {}),
        };
        this.txs.unshift(tx);
        bought.push(tx);
        this.onTrade?.('bought', tx);
      } else {
        this.log(`A contract wasn’t bought: ${b.reason.message}`, 'error');
      }
    });
    this.onChange?.();
    if (!bought.length) {
      const msg = buys.find((b) => b.status === 'rejected')?.reason.message || 'No contracts were bought.';
      throw new Error(await this.explainRefusal(sock, plan.legs[0], msg));
    }

    // Pair close: once the legs together are up by the target (finished legs at their result, open legs at what
    // Deriv would pay back now), sell every leg still open. Without it, a touched pair shows the target plus the
    // other leg's leftover value, which then drains to nothing as that leg expires.
    const pair = plan.closeAt > 0 && bought.length > 1 ? { pl: new Map(), open: new Map(), selling: false, done: false, told: false } : null;
    const watch = !pair ? null : (tx) => (poc, final) => {
      pair.pl.set(tx.contractId, Number(poc.profit || 0));
      // a contract that has ended (expired, waiting for Deriv to settle it) has nothing left to sell
      if (final || poc.is_expired === 1 || poc.is_sold === 1) pair.open.delete(tx.contractId); else pair.open.set(tx.contractId, poc);
      if (pair.done || pair.selling || pair.pl.size < bought.length) return;
      const total = S.round2([...pair.pl.values()].reduce((a, b) => a + b, 0));
      if (total < plan.closeAt - 1e-9 || !pair.open.size) return;
      const sellable = [...pair.open.values()].filter((p) => p.is_valid_to_sell === 1);
      if (!sellable.length) {
        // Deriv shows a value for the open leg but won't buy it back before it ends (it says why in validation_error)
        if (!pair.told) {
          pair.told = true;
          const why = [...pair.open.values()].map((p) => p.validation_error).find(Boolean);
          this.log(`Pair shows ${S.fmtMoney(total)}, but Deriv won’t buy back the open leg before it ends${why ? ` (“${why.replace(/\.$/, '')}”)` : ''}, so it settles at its result.`, 'warn');
        }
        return;
      }
      pair.selling = true;
      this.log(`Pair is up ${S.fmtMoney(total)} (a win pays ${S.fmtMoney(plan.closeAt)}): closing ${sellable.length === 1 ? 'the open leg' : 'both legs'} now.`, 'win');
      Promise.allSettled(sellable.map((p) => sock.send({ sell: p.contract_id, price: 0 }))).then((rs) => {
        rs.forEach((r, i) => { if (r.status === 'rejected') this.log(`Couldn’t close contract ${sellable[i].contract_id}: ${r.reason.message}`, 'warn'); });
        pair.selling = false;
        if (rs.every((r) => r.status === 'fulfilled')) pair.done = true;
      });
    };

    await Promise.all(bought.map(async (tx) => {
      try {
        const poc = await this.settle(sock, tx.contractId, tx.tp, watch?.(tx));
        tx.profit = Number(poc.profit);
        tx.status = poc.status === 'won' || tx.profit > 0 ? 'won' : 'lost';
        if (tx.growth) tx.closedBy = tx.profit > 0 ? 'tp' : 'out';
        else if (tx.multiplier) tx.closedBy = S.multClosedBy(tx.profit, tx.tpAmount, tx.slAmount, tx.buyPrice);
        else if (poc.status === 'sold') tx.label += ' (sold)';
        tx.payout = Number(poc.payout ?? tx.payout);
        tx.entry = poc.entry_spot ?? '';
        tx.exit = poc.exit_spot ?? poc.sell_spot ?? poc.current_spot ?? '';
        tx.entryTime = Number(poc.entry_spot_time || poc.date_start || 0);
        tx.exitTime = Number(poc.exit_spot_time || poc.sell_spot_time || poc.sell_time || poc.current_spot_time || 0);
        this.onTrade?.('settled', tx);
      } catch (e) {
        tx.status = 'unknown';
        this.log(`Couldn’t read the result of contract ${tx.contractId}: ${e.message}. Check it on Deriv.`, 'error');
      }
      this.onChange?.();
    }));

    const net = S.round2(bought.reduce((s, t) => s + (t.status === 'won' || t.status === 'lost' ? t.profit : 0), 0));
    this.sessionPL = S.round2(this.sessionPL + net);
    if (this.running) {
      this.runPL = S.round2(this.runPL + net); this.runTrades += bought.length;
      this.runLow = Math.min(this.runLow, this.runPL); this.runHigh = Math.max(this.runHigh, this.runPL);
    }
    this.addToday(net);
    if (!manual) this.m = S.nextMartingale(this.m, net, risk); // manual trades never touch auto's martingale
    this.log(`Batch ${batch} ${net >= 0 ? 'won' : 'lost'} ${S.fmtMoney(Math.abs(net))}.`, net >= 0 ? 'win' : 'loss');
    this.onChange?.();
    return { net, busted: !manual && this.m.busted, lostSequence: this.m.lostSequence, txs: bought };
  }

  waitForTrigger(trigger) {
    return new Promise((resolve) => {
      const off = this.market.on((type) => {
        if (!this.running) { off(); resolve(false); return; }
        if (type === 'tick' && S.triggerMatches(trigger, this.market.digits())) { off(); resolve(true); }
      });
      this._cancelWait = () => { off(); resolve(false); };
    });
  }

  /**
   * Tick Scalper trigger: resolve with 'higher' or 'lower' after `run` ticks in a row moved the same way.
   * mode 'with' trades in the run's direction, 'against' trades the other way. Only fresh ticks count.
   */
  waitForRun(bot) {
    return new Promise((resolve) => {
      const m = this.market;
      const startEpoch = m.epochs[m.epochs.length - 1] || 0;
      const off = m.on((type) => {
        if (!this.running) { off(); resolve(null); return; }
        if (type !== 'tick') return;
        const q = m.quotes, e = m.epochs, n = bot.run;
        if (q.length < n + 1 || e[e.length - n] <= startEpoch) return; // the whole run must be new ticks
        let up = 0, down = 0;
        for (let i = q.length - n; i < q.length; i++) { if (q[i] > q[i - 1]) up++; else if (q[i] < q[i - 1]) down++; }
        const runDir = up === n ? 'higher' : down === n ? 'lower' : null;
        if (!runDir) return;
        off();
        resolve(bot.mode === 'against' ? (runDir === 'higher' ? 'lower' : 'higher') : runDir);
      });
      this._cancelWait = () => { off(); resolve(null); };
    });
  }

  /**
   * Wait for a confirmed trend-line break on any watched market.
   * bot: { symbols: () => [sym], interval, requireEngulfing, onSignal }
   */
  waitForBreak(bot) {
    return new Promise((resolve) => {
      const seen = (this.seenBreaks ||= new Set());
      const lastCandle = new Map();
      const check = (m) => {
        if (!this.running) { cleanup(); resolve(null); return; }
        if (!bot.symbols().includes(m.symbol) || !m.quotes.length) return;
        const sec = bot.interval;
        // interval 0 = 1-tick candles: every tick closes a candle
        const candles = sec ? buildCandles(m.ticks(m.epochs[m.epochs.length - 1] - sec * 160), sec) : tickCandles(m.ticks().slice(-160));
        if (candles.length < 20) return;
        const openEpoch = candles[candles.length - 1].epoch;
        if (lastCandle.get(m.symbol) === openEpoch) return; // only when a candle has just closed
        const first = !lastCandle.has(m.symbol);
        lastCandle.set(m.symbol, openEpoch);
        if (first) return; // don't act on history we joined midway
        const closed = (sec ? candles.slice(0, -1) : candles).slice(-120);
        const br = detectBreak(closed, autoLines(closed, { inner: false }), { requireEngulfing: bot.requireEngulfing });
        if (!br || seen.has(m.symbol + br.key)) return;
        seen.add(m.symbol + br.key);
        bot.onSignal?.({ ...br, symbol: m.symbol });
        cleanup();
        resolve({ ...br, symbol: m.symbol, symbolName: bot.nameOf?.(m.symbol) || m.symbol });
      };
      const offs = bot.subscribe((type, m) => { if (type === 'tick') check(m); });
      const cleanup = () => offs();
      this._cancelWait = () => { cleanup(); resolve(null); };
    });
  }

  /**
   * Auto Trade: check the market scan once a second until a market reaches the threshold.
   * bot: { pick: () => { ok, symbol, dir, score } }
   */
  waitForPick(bot) {
    return new Promise((resolve) => {
      // The same market and direction must pass for `hold` checks in a row (one per second),
      // so a single spike over the level doesn't trigger a trade.
      let held = 0, key = '';
      const iv = setInterval(() => {
        if (!this.running) { clearInterval(iv); resolve(null); return; }
        const p = bot.pick();
        const k = p.ok ? `${p.symbol}:${p.dir}` : '';
        held = p.ok && k === key ? held + 1 : p.ok ? 1 : 0;
        key = k;
        bot.onWait?.({ ...p, held });
        if (p.ok && held >= (bot.hold || 1)) { clearInterval(iv); resolve(p); }
      }, 1000);
      this._cancelWait = () => { clearInterval(iv); resolve(null); };
    });
  }

  /** Auto loop (or a single batch when auto is off). */
  async start(bot, risk, { auto }) {
    if (this.running || this.busy) return;
    this.running = true;
    this.stopReason = '';
    this.runPL = 0; this.runTrades = 0; this.runLow = 0; this.runHigh = 0;
    this.onChange?.();
    try {
      do {
        let batchBot = bot;
        if (bot.next) { // bots that choose their market (and settings) before every batch
          batchBot = await bot.next();
          if (!batchBot || !this.running) break;
        }
        if (bot.kind === 'speed') {
          const fired = await this.waitForTrigger(bot.trigger);
          if (!fired) break;
        }
        if (bot.kind === 'scalp') {
          const dir = await this.waitForRun(bot);
          if (!dir) break;
          batchBot = { kind: 'hl', dir, offset: 0, duration: bot.ticks, unit: 't', stake: bot.stake, count: 1, symbol: this.market.symbol };
        }
        if (bot.kind === 'trend') {
          const sig = await this.waitForBreak(bot);
          if (!sig) break;
          batchBot = bot.botFor(sig);
          this.log(`${sig.symbolName}: ${sig.line.role || ''} ${sig.line.side} line broken (${sig.line.touches} touches). Trading ${sig.dir === 'higher' ? 'Higher' : 'Lower'}.`.replace('  ', ' '));
        }
        if (bot.kind === 'scan') {
          const pick = await this.waitForPick(bot);
          if (!pick) break;
          batchBot = await bot.botFor(pick);
          this.log(bot.describe?.(pick) || `${bot.nameOf?.(pick.symbol) || pick.symbol} strength ${pick.score}%. Trading ${pick.dir === 'higher' ? 'Higher' : 'Lower'}.`);
        }
        this.busy = true; this.onChange?.();
        const r = await this.runBatch(batchBot, risk);
        this.busy = false; this.onChange?.();
        if (r.busted) {
          this.log(`Every step lost: ${S.fmtMoney(r.lostSequence)} over ${risk.maxSteps + 1} batches.`, 'loss');
          if (risk.stopOnBust) { this.stopReason = `Every step lost (${S.fmtMoney(r.lostSequence)}). Stopped so you can decide what to do next.`; break; }
        }
        if (risk.takeProfit > 0 && this.runPL >= risk.takeProfit - 1e-9) {
          this.stopReason = `Profit target reached: up ${S.fmtMoney(this.runPL)} after ${this.runTrades} trade${this.runTrades === 1 ? '' : 's'}.`;
          this.log(this.stopReason, 'win'); break;
        }
        if (risk.maxLoss > 0 && this.runPL <= -risk.maxLoss + 1e-9) {
          this.stopReason = `Max loss reached: down ${S.fmtMoney(-this.runPL)} after ${this.runTrades} trade${this.runTrades === 1 ? '' : 's'}.`;
          this.log(this.stopReason, 'loss'); break;
        }
        if (!auto || !this.running) break;
        const pause = Math.max(0, Number(risk.pauseMs) || 0);
        if (pause) await new Promise((t) => { this._pauseTimer = setTimeout(t, pause); });
      } while (this.running);
    } catch (e) {
      this.stopReason = e.message;
      this.log(e.message, e.risk ? 'warn' : 'error');
    } finally {
      this.busy = false;
      this.running = false;
      this.onChange?.();
    }
  }

  stop(reason = 'Stopped. Open contracts still settle on their own.') {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this._pauseTimer);
    this._cancelWait?.();
    this.stopReason = reason;
    this.log(reason, 'warn');
    this.onChange?.();
  }

  summary() { return S.summarize(this.txs); }
}
