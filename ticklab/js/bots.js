// Bot bar, per-bot pages and settings, per-bot results, and the leaderboard.
import * as S from './strategies.js?v=4c9f8961d2';
import { marketName } from './market.js?v=4c9f8961d2';
import { assess, TOUCH_MULTIPLES } from './engine.js?v=4c9f8961d2';
import { triggerMatches, hybridCheck } from './strategies.js?v=4c9f8961d2';
import { MARKETS } from './market.js?v=4c9f8961d2';
import { replayStrength, replayRun, scoreFit, chooseMarkets } from './fit.js?v=4c9f8961d2';
import { GROWTH_RATES, statedVol, rankAccumulators, takeProfitFor, tickSigma, measuredSigma } from './accu.js?v=4c9f8961d2';
import { initEdge } from './edge.js?v=4c9f8961d2';
import { DIGIT_SETUPS, rankDigitSetups, rankHybrids, rankByPayout, preferCurrent, AUTO_WAIT } from './autopick.js?v=4c9f8961d2';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
const PAGE_KEY = 'ticklab.page';
const CFG_KEY = (id) => `ticklab.bot.${id}`;

const ICON = {
  manual: '<path d="M7 3.5l11 8.2-4.6.9 2.9 5.6-2.3 1.2-2.9-5.6-3.5 3z"/>',
  engine: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".5"/><circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".75"/><path d="M12 12 19.4 6.6A9 9 0 0 0 12 3z" opacity=".85"/><circle cx="17" cy="15.5" r="2"/><circle cx="7.5" cy="9.5" r="1.5"/>',
  auto: '<path d="M11 2.5l2.3 6 6 2.3-6 2.3-2.3 6-2.3-6-6-2.3 6-2.3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" opacity=".7"/>',
  trend: '<path d="M3 16l5-5 4 3 4-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 5h6v6z"/><path d="M3 20h18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 3"/>',
  scalp: '<path d="M13.5 2 5 13.5h6L10 22l9-12h-6.2z"/>',
  speed: '<path d="M12 5a9 9 0 0 0-9 9h3a6 6 0 0 1 12 0h3a9 9 0 0 0-9-9z"/><path d="M12 14l5-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="14" r="2"/>',
  bulk: '<rect x="4" y="13" width="16" height="4" rx="1.5"/><rect x="5.5" y="8" width="13" height="4" rx="1.5" opacity=".75"/><rect x="7" y="3" width="10" height="4" rx="1.5" opacity=".5"/>',
  hybrid: '<path d="M4 6h7v12H4z" opacity=".55"/><path d="M13 6h7v12h-7z"/>',
  touch: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2"/>',
  jump: '<path d="M3 18h5l3-12 3 8 2-4h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  jump2: '<path d="M3 18h5l3-12 3 8 2-4h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="19" cy="6" r="2.4" fill="currentColor"/>',
  peak: '<path d="M3 19h18" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="4" y="12" width="2.6" height="6" rx="1"/><rect x="8.2" y="9" width="2.6" height="9" rx="1"/><rect x="12.4" y="4" width="2.6" height="14" rx="1"/><rect x="16.6" y="10" width="2.6" height="8" rx="1"/>',
  lab: '<path d="M9 3h6v2h-1v4.5l5.2 8.6A2 2 0 0 1 17.5 21h-11a2 2 0 0 1-1.7-2.9L10 9.5V5H9z"/>',
  board: '<path d="M7 4h10v3a5 5 0 0 1-10 0z"/><path d="M5 5H3v1.5A3.5 3.5 0 0 0 6.5 10M19 5h2v1.5A3.5 3.5 0 0 1 17.5 10" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 12h3v4h-3zM8 17h8v3H8z"/>',
};

export const BOTS = [
  { id: 'manual', name: 'Manual', color: '#8FD3FF', page: 'chart', bar: 'hl', desc: 'You choose the direction: Buy Up or Sell Down. Until TP / SL keeps the trade open until your take profit or stop loss; Fixed time ends it after 1 tick to 5 minutes. Auto pick chooses by market strength instead.' },
  { id: 'engine', name: 'Edge Engine', color: '#5EEAD4', page: 'chart', bar: 'bot', generic: true, desc: 'Runs every edge we found in one place. It checks which ones your account offers, prices each one before every trade, and trades only the one with a positive edge right now: Jump tie (proven on demo) or Tick Peak (an unproven lead, demo test mode only). With no edge it trades nothing and says why. Fixed stake, never martingale.' },
  { id: 'auto', name: 'Auto Trade', color: '#B48CFF', page: 'chart', bar: 'bot', generic: true, desc: 'Before every trade it checks every Volatility market for about 10 seconds and buys the cheapest accumulator it finds, closing it after a set number of ticks. It’s the bot where Deriv keeps the least, but it still loses a little on average.' },
  { id: 'speed', name: 'Speedbot', color: '#FF7AA8', page: 'digits', bar: 'bot', generic: true, desc: 'Buys digit contracts, one or several on the same tick. In Auto it picks the market and contract where Deriv keeps the least.' },
  { id: 'jump', name: 'Jump Edge', color: '#4FD1C5', page: 'chart', bar: 'bot', generic: true, desc: 'Jump 100 only. Buys “Rise or equal” for 1 tick. While Jump 100’s price is low, over half its ticks don’t move, and a tick that doesn’t move counts as a win, so it wins more often than Deriv’s payout assumes. It checks the price and payout before every trade and stops when the edge is gone.' },
  { id: 'jump2', name: 'Jump Edge 2.0', color: '#38B2AC', page: 'chart', bar: 'bot', generic: true, desc: 'The same trade as Jump Edge, with extras. Two watchdogs (a tie meter on the last 600 ticks and a drift alarm on its own results) stop it sooner when the edge fades. Options: your own take profit for the run, and skipping trades after the price moved against the trade 2 or 3 ticks in a row. None of these make the edge bigger; tests on real ticks found they leave it the same.' },
  { id: 'peak', name: 'Tick Peak (test)', color: '#F6AD55', page: 'chart', bar: 'bot', generic: true, desc: 'A lead, not a proven edge. Volatility 100 only. Each round buys “tick N is the highest of 5” and “tick N is the lowest of 5” for all five ticks. Deriv pays a fixed table and pays every tied tick, so while Volatility 100 moves only a few price steps a tick, ties give back a little more than Deriv’s price expects, the same idea as Jump Edge. It checks the price and payouts before every round and stops when the model’s edge is gone. History says about +0.65 per $100 (±0.46), still unconfirmed on fresh data.' },
  { id: 'lab', name: 'Digit Lab', color: '#E8ECF1', page: 'digits', bar: 'lab', desc: 'The last-digit meter, one-tap presets and the setup finder, which prices every digit setup on this market.' },
  { id: 'board', name: 'Leaderboard', color: '#F5D76E', page: 'board', bar: null, desc: 'Every bot’s results side by side.' },
];
const botById = (id) => BOTS.find((b) => b.id === id);

// ---------- settings schemas ----------
const CONTRACTS = [['DIGITDIFF', 'Differs'], ['DIGITMATCH', 'Matches'], ['DIGITOVER', 'Over'], ['DIGITUNDER', 'Under'], ['DIGITEVEN', 'Even'], ['DIGITODD', 'Odd']];
const digits = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => [String(a + i), String(a + i)]);
const noBarrier = (c) => c.contract === 'DIGITEVEN' || c.contract === 'DIGITODD';
/** Jump Edge's limits: its edge is a few % per trade, so a run needs room for ordinary losing streaks. */
const JUMP_LIMITS = (cost) => ({ takeProfit: S.round2(cost * 50), maxLoss: S.round2(cost * 25) });
const DURS = [['1t', '1 tick'], ['3t', '3 ticks'], ['5t', '5 ticks'], ['10t', '10 ticks'], ['15s', '15s'], ['30s', '30s'], ['1m', '1m'], ['2m', '2m']];
const parseDur = (v) => { const m = /^(\d+)([tsm])$/.exec(v) || [0, 5, 't']; return [+m[1], m[2]]; };
const SCHEMA = {
  auto: [
    { id: 'ctype', label: 'Trade type', type: 'select', value: 'smart', options: [['smart', 'Smart scan (cheapest accumulator)']], show: () => false }, // Rise/Fall and Multiplier modes were removed: no edge, higher cost
    { id: 'aticks', label: 'Hold each trade for', type: 'select', value: '2', options: [['1', '1 tick'], ['2', '2 ticks'], ['3', '3 ticks'], ['5', '5 ticks']], show: (c) => c.ctype === 'smart' },
    { id: 'scanSecs', label: 'Analyse the markets for', type: 'select', value: '10', adv: true, options: [['5', '5 seconds'], ['10', '10 seconds']], show: (c) => c.ctype === 'smart' },
    { id: 'needEdge', label: 'Only trade when the best choice is at break-even or better (rare, may never trade)', type: 'switch', value: false, adv: true, show: (c) => c.ctype === 'smart' },
    { id: 'level', label: 'Only trade at strength', type: 'select', value: '90', adv: true, options: [['70', '70%+'], ['80', '80%+'], ['85', '85%+'], ['90', '90%+'], ['95', '95%+'], ['98', '98%+']], show: (c) => c.ctype !== 'smart' },
    { id: 'hold', label: 'Signal must hold for', type: 'select', value: '3', adv: true, options: [['1', '1 second'], ['3', '3 seconds'], ['5', '5 seconds'], ['10', '10 seconds']], show: (c) => c.ctype !== 'smart' },
    { id: 'mode', label: 'Trade', type: 'select', value: 'with', adv: true, options: [['with', 'With the drift'], ['against', 'Against the drift']], show: (c) => c.ctype !== 'smart' },
    { id: 'dur', label: 'Trade length', type: 'select', value: '5t', options: DURS, show: (c) => c.ctype === 'rf' },
    { id: 'mmult', label: 'Multiplier', type: 'select', value: '0', options: [['0', 'Lowest (cheapest, slowest)'], ['1', '2nd lowest'], ['2', 'Middle'], ['3', '2nd highest'], ['4', 'Highest (fastest, dearest)']], show: (c) => c.ctype === 'mult' },
    { id: 'markets', label: 'Markets to trade', type: 'select', value: 'all', adv: true, options: [['best3', 'Best 3 in Market fit'], ['fit', 'Only Market fit passes'], ['all', 'All markets']], show: (c) => c.ctype !== 'smart' },
    { id: 'stake', label: 'Stake', type: 'number', value: 1, min: 0.35, step: 0.5 },
  ],
  scalp: [
    { id: 'autoPick', label: 'Auto: pick the market and settings with the best odds before every trade', type: 'switch', value: true },
    { id: 'run', label: 'Ticks in a row', type: 'select', value: '4', adv: true, options: digits(1, 6) },
    { id: 'mode', label: 'Then buy', type: 'select', value: 'with', adv: true, options: [['with', 'With the run'], ['against', 'Against the run']] },
    { id: 'ticks', label: 'Trade length', type: 'select', value: '5', adv: true, options: [['1', '1 tick'], ['2', '2 ticks'], ['3', '3 ticks'], ['5', '5 ticks']] },
    { id: 'stake', label: 'Stake', type: 'number', value: 1, min: 0.35, step: 0.5 },
  ],
  speed: [
    { id: 'autoPick', label: 'Auto: pick the market and settings with the best odds before every trade', type: 'switch', value: true },
    { id: 'contract', label: 'Contract', type: 'select', value: 'DIGITDIFF', options: CONTRACTS, show: (c) => !c.autoPick },
    { id: 'digit', label: 'Digit', type: 'select', value: '5', options: digits(0, 9), show: (c) => !c.autoPick && !noBarrier(c) },
    { id: 'stake', label: 'Stake', type: 'number', value: 1, min: 0.35, step: 0.5 },
    { id: 'count', label: 'Contracts per trade', type: 'number', value: 1, min: 1, max: 20, step: 1 },
    { id: 'trigger', label: 'Buy when', type: 'select', value: 'every', options: [['every', 'Every tick'], ['digit', 'Last digit is'], ['run', 'Last few ticks all']], show: (c) => !c.autoPick },
    { id: 'tdigit', label: 'Trigger digit', type: 'select', value: '5', options: digits(0, 9), show: (c) => !c.autoPick && c.trigger === 'digit' },
    { id: 'n', label: 'How many ticks', type: 'select', value: '3', options: digits(1, 6), show: (c) => !c.autoPick && c.trigger === 'run' },
    { id: 'cond', label: 'Were', type: 'select', value: 'odd', options: [['even', 'Even'], ['odd', 'Odd'], ['over', 'Over'], ['under', 'Under']], show: (c) => !c.autoPick && c.trigger === 'run' },
    { id: 'x', label: 'Than digit', type: 'select', value: '4', options: digits(0, 9), show: (c) => !c.autoPick && c.trigger === 'run' && (c.cond === 'over' || c.cond === 'under') },
  ],
  bulk: [
    { id: 'autoPick', label: 'Auto: pick the market and settings with the best odds before every trade', type: 'switch', value: true },
    { id: 'contract', label: 'Contract', type: 'select', value: 'DIGITOVER', options: CONTRACTS, show: (c) => !c.autoPick },
    { id: 'digit', label: 'Digit', type: 'select', value: '0', options: digits(0, 9), show: (c) => !c.autoPick && !noBarrier(c) },
    { id: 'stake', label: 'Stake each', type: 'number', value: 1, min: 0.35, step: 0.5 },
    { id: 'count', label: 'Contracts per batch', type: 'number', value: 3, min: 1, max: 20, step: 1 },
  ],
  hybrid: [
    { id: 'autoPick', label: 'Auto: pick the market and settings with the best odds before every trade', type: 'switch', value: true },
    { id: 'a', label: 'Over', type: 'select', value: '5', options: digits(0, 8), show: (c) => !c.autoPick },
    { id: 'b', label: 'Under', type: 'select', value: '4', options: digits(1, 9), show: (c) => !c.autoPick },
    { id: 'stake', label: 'Stake (both trades together)', type: 'number', value: 2, min: 0.7, step: 0.5 },
  ],
  jump: [
    { id: 'contract', label: 'Trade', type: 'select', value: 'CALLE', options: [['CALLE', 'Rise or equal (stronger)'], ['PUTE', 'Fall or equal']] },
    { id: 'ticks', label: 'Trade length', type: 'select', value: '1', options: Array.from({ length: 10 }, (_, i) => [String(i + 1), i ? `${i + 1} ticks (no edge, test only)` : '1 tick (the edge)']) },
    { id: 'stake', label: 'Stake', type: 'number', value: 2, min: 0.35, step: 0.5 },
  ],
  jump2: [
    { id: 'contract', label: 'Trade', type: 'select', value: 'CALLE', options: [['CALLE', 'Rise or equal (stronger)'], ['PUTE', 'Fall or equal']] },
    { id: 'ticks', label: 'Trade length', type: 'select', value: '1', options: Array.from({ length: 10 }, (_, i) => [String(i + 1), i ? `${i + 1} ticks (no edge, test only)` : '1 tick (the edge)']) },
    { id: 'stake', label: 'Stake', type: 'number', value: 2, min: 0.35, step: 0.5 },
    { id: 'tp', label: 'Take profit for this run', type: 'number', value: '', min: 0, step: 1, placeholder: 'Off' },
    { id: 'skipDrops', label: 'Skip a trade when the price just moved against it', type: 'select', value: '0', options: [['0', 'Off (tests found no gain)'], ['2', '2 ticks in a row'], ['3', '3 ticks in a row']] },
  ],
  peak: [
    { id: 'side', label: 'Trade', type: 'select', value: 'both', options: [['both', 'Highest and lowest (the lead)'], ['TICKHIGH', 'Highest only'], ['TICKLOW', 'Lowest only']] },
    { id: 'pick', label: 'Which tick', type: 'select', value: 'all', options: [['all', 'All 5 ticks (the lead)'], ['1', 'Tick 1'], ['2', 'Tick 2'], ['3', 'Tick 3'], ['4', 'Tick 4'], ['5', 'Tick 5']] },
    { id: 'stake', label: 'Stake per contract', type: 'number', value: 1, min: 0.35, step: 0.5 },
  ],
  engine: [
    { id: 'stake', label: 'Stake', type: 'number', value: 2, min: 0.35, step: 0.5 },
    { id: 'tp', label: 'Take profit for this run', type: 'number', value: '', min: 0, step: 1, placeholder: 'Off' },
    { id: 'maxTrades', label: 'Max trades this run', type: 'number', value: '', min: 1, step: 10, placeholder: 'Off', adv: true },
    { id: 'testMode', label: 'Test mode: let the unproven Tick Peak trade (demo only)', type: 'switch', value: false, adv: true },
  ],
  touch: [
    { id: 'autoPick', label: 'Auto: pick the best market before every trade', type: 'switch', value: true },
    { id: 'mult', label: 'Distance', type: 'select', value: '1.6', options: TOUCH_MULTIPLES.map((m) => [String(m), `${m}× tick spread`]) },
    { id: 'ticks', label: 'Within', type: 'select', value: '5', options: digits(5, 10).map(([v]) => [v, `${v} ticks`]) },
    { id: 'stake', label: 'Stake (both trades together)', type: 'number', value: 2, min: 0.7, step: 0.5 },
  ],
};

export function initBots(app) {
  const { market, pricer } = app;
  const MOVED = { auto: { markets: ['best3', 'all'] }, scalp: { run: ['3', '4'], ticks: ['1', '5'] }, bulk: { digit: ['1', '0'] } };
  const st = { page: 'manual', cfg: {}, odds: {}, oddsSeq: 0, fit: {} };
  let edge = null; // Edge Engine controller (set up once the settings are loaded)

  // ---------- config persistence ----------
  for (const id of Object.keys(SCHEMA)) {
    const defaults = Object.fromEntries(SCHEMA[id].map((f) => [f.id, f.value]));
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CFG_KEY(id)) || '{}'); } catch { /* storage off */ }
    // Recommended defaults changed (v2): move a saved value over only if it was still the old default.
    if ((saved._v || 1) < 2) {
      for (const [k, [was, now]] of Object.entries(MOVED[id] || {})) if (saved[k] === was) saved[k] = now;
    }
    if (id === 'auto') saved.ctype = 'smart'; // Smart scan is Auto Trade's only mode now // v3: Smart scan is the new default
    if ((saved._v || 1) < 4 && id === 'touch' && +saved.pause === 1) saved.pause = 8; // v4: Touch Hunter waits 8s between pairs
    if ((saved._v || 1) < 6 && (id === 'jump' || id === 'jump2') && +saved.stake === 1) saved.stake = 2; // v6: $2 rounds Deriv's payout better than $1
    if (id === 'touch' && !/^\d+$/.test(String(saved.ticks ?? '5'))) saved.ticks = '5'; // a minute length saved while those existed
    st.cfg[id] = { ...defaults, ...saved, _v: 6 };
  }
  edge = initEdge(app, { cfg: () => st.cfg.engine, onChange: () => { if (st.page === 'engine') { renderOdds(); renderBotBar(); } } });
  const saveCfg = (id) => { try { localStorage.setItem(CFG_KEY(id), JSON.stringify(st.cfg[id])); } catch { /* storage off */ } };


  // ---------- Smart scan: the cheapest accumulator across every Volatility market ----------
  // Each market × growth rate has a band (from Deriv, cached a day). The chance a tick stays inside it
  // is exact from the stated volatility and whole-pip rounding, and it changes as the price moves,
  // so the analysis window re-ranks every second and trades the leader at the end of it.
  const VOL = MARKETS.filter((m) => statedVol(m.symbol)).map((m) => m.symbol);
  const smart = { bands: {}, loading: false, start: 0, done: false };
  const bandTotal = VOL.length * GROWTH_RATES.length;
  const bandCount = () => Object.keys(smart.bands).length;
  async function loadBands() {
    if (smart.loading) return;
    smart.loading = true;
    try {
      for (const sym of [market.symbol, ...VOL].filter((x, i, a) => VOL.includes(x) && a.indexOf(x) === i)) {
        for (const g of GROWTH_RATES) {
          const k = `${sym}:${g}`;
          if (smart.bands[k]) continue;
          const t0 = Date.now();
          const v = await pricer.accuBand(sym, g);
          if (v) smart.bands[k] = v;
          if (!v || v.at >= t0) await new Promise((r) => setTimeout(r, window.__mock ? 0 : 1200)); // fetched live: stay well inside Deriv's rate limit
        }
      }
      smart.done = true; // one full pass (a market that failed is retried on the next)
    } finally { smart.loading = false; }
  }
  function smartRank(ticks) {
    const rows = [];
    for (const sym of VOL) {
      const m = sym === market.symbol ? market : app.hub.markets.get(sym);
      const price = m?.quotes?.at(-1);
      if (!(price > 0)) continue;
      const bands = {};
      for (const g of GROWTH_RATES) if (smart.bands[`${sym}:${g}`]) bands[g] = smart.bands[`${sym}:${g}`];
      // the larger of the stated and the measured spread, so a market moving more than Deriv states never looks better than it is
      const sigma = Math.max(tickSigma(sym, price), measuredSigma(m.quotes.slice(-300)));
      rows.push({ symbol: sym, price, pip: 10 ** -(m.pip ?? 2), bands, sigma });
    }
    return rankAccumulators(rows, ticks);
  }
  /** One analysis step (once a second while Auto Trade waits). */
  function smartPick(c) {
    const ticks = +c.aticks || 1, secs = +c.scanSecs || 10;
    if (bandCount() < bandTotal) loadBands();
    if (!smart.done && bandCount() < bandTotal) return { ok: false, reason: `Reading Deriv’s accumulator bands ${bandCount()}/${bandTotal} (first run only, about a minute)…` };
    const rows = smartRank(ticks);
    if (!rows.length) return { ok: false, reason: 'Waiting for prices…' };
    if (!smart.start) smart.start = Date.now();
    const top = rows[0];
    const el = Math.floor((Date.now() - smart.start) / 1000);
    if (el < secs) return { ok: false, analysing: true, reason: `Analysing ${rows.length} market × growth choices… ${el}/${secs}s`, rows };
    if (c.needEdge && top.perTick < 0) {
      smart.start = 0;
      return { ok: false, reason: `Best now costs ${(-top.perTick * 100).toFixed(2)} per $100 a tick. Waiting for break-even.`, rows };
    }
    return { ok: true, symbol: top.symbol, dir: 'accu', score: +(top.stay * 100).toFixed(2), row: top, rows };
  }
  const pct = (x, d = 2) => `${(x * 100).toFixed(d)}%`;

  // ---------- Touch Hunter auto: which market pays the most for the same pair ----------
  // Lines sit the same number of tick spreads away on every market, so the true chance of a touch is about
  // the same everywhere; the market whose two touches pay the most is where Deriv's cut is smallest.
  // Rankings are reused for two minutes to stay well inside Deriv's rate limit.
  st.touchScan = null;
  let touchBusy = null;
  function touchScan(c) {
    const key = `${c.mult}:${c.ticks}`;
    const have = st.touchScan && st.touchScan.key === key ? st.touchScan : null;
    if (have && Date.now() - have.at < 120_000) return Promise.resolve(have.rows);
    // An older ranking is used straight away while a fresh one is fetched in the background, so a pair never waits for the scan.
    if (have) { if (!touchBusy) touchScanNow(c, key); return Promise.resolve(have.rows); }
    return touchBusy || touchScanNow(c, key);
  }
  function touchScanNow(c, key) {
    touchBusy = (async () => {
      const rows = [];
      for (const sym of VOL) {
        const m = sym === market.symbol ? market : app.hub.markets.get(sym);
        if (!m || m.quotes.length < 101) continue;
        const offset = m.sigma(100) * +c.mult;
        if (!(offset > 0)) continue;
        const base = { symbol: sym, contract_type: 'ONETOUCH', duration: +c.ticks, stake: 10, currency: app.account?.currency || 'USD' };
        const [a, b] = await Promise.all([1, -1].map((sign) => pricer.price({ ...base, barrier: S.offsetBarrier(offset, m.pip, sign) }))); // the pricer keeps these under Deriv's limit
        if (a.error || b.error || !(a.R > 1) || !(b.R > 1)) continue;
        rows.push({ symbol: sym, offset, r1: a.R, r2: b.R, keep: 1 - 1 / a.R - 1 / b.R }); // keep > 0: the pair can net a profit when one touches
      }
      rows.sort((x, y) => y.keep - x.keep);
      st.touchScan = { key, at: Date.now(), rows };
      if (st.page === 'touch') renderStage();
      return rows;
    })().finally(() => { touchBusy = null; });
    return touchBusy;
  }

  // ---------- Auto mode for Tick Scalper, Speedbot, Bulk Trader and Digit Hybrid ----------
  // Deriv's payouts differ by market while the chance of winning doesn't, so Auto picks the market and setting with
  // the highest average return (p × payout − 1). Digit and Rise/Fall payouts hold steady, so they're kept for 6 hours
  // and a pick after the first costs no price requests at all.
  const PAY_KEY = 'ticklab.autoPays.v1', PAY_TTL = 6 * 3600_000;
  let pays = {};
  try { pays = JSON.parse(localStorage.getItem(PAY_KEY) || '{}'); } catch { /* storage off */ }
  st.auto = {}; // per bot: { at, sym, best, rows, note }
  async function payout(symbol, ct, barrier, duration) {
    const k = `${symbol}:${ct}:${barrier ?? ''}:${duration}`;
    if (pays[k] && Date.now() - pays[k].at < PAY_TTL) return pays[k].R;
    const q = await pricer.price({ symbol, contract_type: ct, barrier, duration, stake: 10, currency: app.account?.currency || 'USD' });
    if (q.error || !(q.R > 1)) return 0;
    pays[k] = { R: q.R, at: Date.now() };
    try { localStorage.setItem(PAY_KEY, JSON.stringify(pays)); } catch { /* storage off */ }
    return q.R;
  }
  const autoBusy = {};
  /** Work out (and remember) what Auto would trade for this bot now. */
  function autoPick(id) {
    if (autoBusy[id]) return autoBusy[id];
    const c = st.cfg[id];
    autoBusy[id] = (async () => {
      let r;
      if (id === 'scalp') {
        // the market where Rise/Fall pays the most, then the trade length that pays the most there
        const len = +c.ticks || 5;
        const tier = rankByPayout(await Promise.all(VOL.map(async (symbol) => ({ symbol, R: await payout(symbol, 'CALL', null, len) }))));
        const top = preferCurrent(tier, market.symbol);
        if (!top) return null;
        const lens = await Promise.all([1, 2, 3, 5].map(async (t) => ({ t, R: t === len ? top.R : await payout(top.symbol, 'CALL', null, t) })));
        const bestLen = lens.reduce((a, b) => (b.R > a.R + 1e-9 ? b : a), lens.find((x) => x.t === len));
        r = { sym: top.symbol, best: { ...top, ticks: bestLen.t, R: bestLen.R, ev: 0.5 * bestLen.R - 1 }, rows: tier };
      } else {
        // the market where digits pay the most (Even/Odd stands for the rest), then every digit setup there
        const tier = rankByPayout(await Promise.all(VOL.map(async (symbol) => ({ symbol, R: await payout(symbol, 'DIGITEVEN', null, 1) }))));
        const top = preferCurrent(tier, market.symbol);
        if (!top) return null;
        const setups = await Promise.all(DIGIT_SETUPS.map(async (x) => ({ ...x, R: await payout(top.symbol, x.ct, x.barrier, 1) })));
        const table = [{ symbol: top.symbol, setups }];
        const rows = id === 'hybrid' ? rankHybrids(table, 1) : rankDigitSetups(table);
        r = { sym: top.symbol, best: rows[0] || null, rows, tier };
      }
      st.auto[id] = { ...r, at: Date.now() };
      if (st.page === id) { renderStage(); renderLive(); priceSoon(); }
      return st.auto[id];
    })().catch(() => null).finally(() => { autoBusy[id] = null; });
    return autoBusy[id];
  }
  const cost100 = (ev) => (-ev * 100).toFixed(2);
  function autoHtml(id) {
    const c = st.cfg[id];
    if (!c?.autoPick || !AUTO_WAIT[id] || id === 'touch') return '';
    const a = st.auto[id];
    if (!a?.best) { if (!autoBusy[id]) autoPick(id); return '<p class="stage-note">Auto is on: checking every Volatility market’s payouts…</p>'; }
    const b = a.best, name = esc(marketName(a.sym));
    const what = id === 'scalp' ? `Rise/Fall for <b>${b.ticks} tick${b.ticks > 1 ? 's' : ''}</b> (pays ${b.R.toFixed(3)}, wins 50%)`
      : id === 'hybrid' ? `<b>Over ${b.a} + Under ${b.b}</b> (one or both win ${(b.pWin * 100).toFixed(0)}% of the time)`
        : `<b>${esc(S.contractLabel(b.ct, b.barrier))}</b> (wins ${(b.p * 100).toFixed(0)}%, pays ${b.R.toFixed(3)})`;
    const wait = waitFor(id);
    const tier = (a.tier || a.rows || []).slice(0, 3).map((t) => `<li><b>${esc(marketName(t.symbol))}</b> · pays ${t.R.toFixed(3)}</li>`).join('');
    return `<p class="stage-note">Auto: <b>${name}</b> · ${what}. Deriv keeps <span class="cost">≈${cost100(b.ev)} per $100</span>, the least of every market and setting it checked. Waits ${wait}s between trades.</p>${tier ? `<ol class="smart-rank">${tier}</ol>` : ''}`;
  }
  /** Settings the bot actually trades: Auto's pick when it's on and ready, otherwise the fields. */
  function effective(id) {
    const c = st.cfg[id], a = c.autoPick && st.auto[id]?.best ? st.auto[id] : null;
    if (!a) return { c, a: null };
    const b = a.best;
    if (id === 'scalp') return { c: { ...c, ticks: String(b.ticks) }, a };
    if (id === 'hybrid') return { c: { ...c, a: String(b.a), b: String(b.b) }, a };
    return { c: { ...c, contract: b.ct, digit: String(b.barrier ?? c.digit), trigger: 'every' }, a };
  }
  /** Before every trade in Auto: refresh the pick, move the chart to its market, and return the bot to trade. */
  function autoNext(id, make) {
    return async () => {
      const eng = app.engines[id];
      const a = await autoPick(id);
      if (!eng.running) return null;
      if (!a?.best) { eng.log('Auto couldn’t price the markets; using your settings on the chart’s market.', 'warn'); return make(st.cfg[id]); }
      if (a.sym !== market.symbol) {
        eng.log(`Auto: ${marketName(a.sym)} pays the most right now. Switching to it.`);
        await app.changeMarket(a.sym, { stopBots: false });
      }
      return { ...make(effective(id).c), symbol: a.sym };
    };
  }

  /** Turn a bot's settings into what the engine runs. */
  function botFor(id) {
    const c = st.cfg[id];
    const digit = (ct, d) => (ct === 'DIGITOVER' ? Math.min(8, d) : ct === 'DIGITUNDER' ? Math.max(1, d) : d);
    if (id === 'auto') {
      const [duration, unit] = parseDur(c.dur);
      const stake = +c.stake;
      if (c.ctype === 'smart') {
        const ticks = +c.aticks || 1;
        smart.start = 0;
        return {
          kind: 'scan', stake, hold: 1, nameOf: marketName,
          accu: { ticks, best: () => smartRank(ticks)[0] || null, status: () => (bandCount() ? 'Waiting for prices…' : (loadBands(), 'Reading Deriv’s accumulator bands…')) },
          pick: () => smartPick(c),
          onWait: (p) => { st.autoWait = p; },
          describe: (p) => `${marketName(p.symbol)} at ${Math.round(p.row.g * 100)}% growth: a tick stays ${pct(p.row.stay)} of the time (needs ${pct(p.row.breakEven)}). Holding ${ticks} tick${ticks > 1 ? 's' : ''}.`,
          botFor: async (p) => {
            smart.start = 0; // the next trade gets a fresh analysis window
            if (p.symbol !== market.symbol) await app.changeMarket(p.symbol, { stopBots: false });
            return { kind: 'accu', symbol: p.symbol, stake, g: p.row.g, ticks };
          },
        };
      }
      const mult = c.ctype === 'mult' ? { idx: +c.mmult || 0, tp: S.round2(stake / 2), sl: S.round2(stake / 2) } : null; // closes at +half the stake or −half the stake
      return {
        kind: 'scan', stake, duration, unit, mode: c.mode, nameOf: marketName, hold: Math.max(1, +c.hold || 3), mult,
        pick: () => {
          const f = st.fit.auto;
          if (c.markets !== 'all' && !f?.ready) return { ok: false, reason: 'Checking which markets fit Auto Trade…' };
          return app.pickBest(c.mode, true, autoAllowed(c));
        },
        onWait: (p) => { st.autoWait = p; },
        botFor: async (p) => {
          if (p.symbol !== market.symbol) {
            app.toast?.('info', `${esc(marketName(p.symbol))} is strongest (${p.score}%). Switching the chart to it.`);
            await app.changeMarket(p.symbol, { stopBots: false });
          }
          if (mult) {
            const list = await pricer.multipliers(p.symbol);
            return { kind: 'mult', dir: p.dir, symbol: p.symbol, stake, multiplier: list[Math.min(mult.idx, list.length - 1)] || 0, tp: mult.tp, sl: mult.sl };
          }
          return { kind: 'hl', dir: p.dir, offset: 0, duration, unit, stake, count: 1, symbol: p.symbol };
        },
      };
    }
    const make = {
      scalp: (k) => ({ kind: 'scalp', run: +k.run, mode: k.mode, ticks: +k.ticks, stake: +k.stake }),
      speed: (k) => {
        const trigger = k.trigger === 'every' ? { mode: 'every' } : k.trigger === 'digit' ? { mode: 'digit', digit: +k.tdigit } : { mode: 'run', n: +k.n, cond: k.cond, x: +k.x };
        return { kind: 'speed', contract_type: k.contract, barrier: noBarrier(k) ? null : digit(k.contract, +k.digit), duration: 1, stake: +k.stake, count: Math.min(20, Math.max(1, Math.round(+k.count || 1))), trigger };
      },
      bulk: (k) => ({ kind: 'digit', contract_type: k.contract, barrier: noBarrier(k) ? null : digit(k.contract, +k.digit), duration: 1, stake: +k.stake, count: Math.min(20, Math.max(1, Math.round(+k.count))) }),
      hybrid: (k) => ({ kind: 'hybrid', a: +k.a, b: +k.b, total: +k.stake }),
    }[id];
    if (make) {
      const e = effective(id);
      const bot = { ...make(e.c), ...(e.a ? { symbol: e.a.sym } : {}) }; // priced on Auto's market when it has one
      if (!c.autoPick) return bot;
      if (id === 'scalp') {
        // the scalper watches the chart for its run, so Auto moves the chart first and sets the trade length
        bot.next = async () => { const n = await autoNext(id, make.scalp)(); if (n) bot.ticks = n.ticks; return n && bot; };
        return bot;
      }
      if (id === 'speed') bot.trigger = { mode: 'every' }; // waiting for a digit pattern doesn't change the odds
      bot.next = autoNext(id, make);
      return bot;
    }
    if (id === 'engine') return edge.botFor();
    if (id === 'peak') {
      return {
        kind: 'peak', symbol: 'R_100', sides: c.side === 'TICKHIGH' || c.side === 'TICKLOW' ? [c.side] : ['TICKHIGH', 'TICKLOW'],
        ticks: c.pick === 'all' ? [1, 2, 3, 4, 5] : [Math.min(5, Math.max(1, +c.pick || 3))], stake: +c.stake, minEdge: 0,
        // before every round: be on Volatility 100, re-check its price and Deriv's payouts; stop once the model's edge is gone
        next: async function next() {
          const eng = app.engines.peak;
          if (market.symbol !== 'R_100') { await app.changeMarket('R_100', { stopBots: false }); await new Promise((r) => setTimeout(r, 1500)); }
          if (!eng.running) return null;
          const a = await assess({ bot: this, risk: riskFor('peak'), pricer, market, currency: app.account?.currency || 'USD' });
          st.odds.peak = a; renderOdds();
          if (!eng.running) return null;
          if (!a.ok) { eng.stopReason = a.reason; eng.log(a.reason, 'warn'); eng.stop(a.reason); return null; }
          return this;
        },
      };
    }
    if (id === 'jump') {
      const ticks = Math.min(10, Math.max(1, Math.round(+c.ticks || 1)));
      // 1 tick: stop once the edge is gone. Longer (test only): there is no edge to guard, so it trades anyway and shows the cost.
      const bot = { kind: 'tie', symbol: 'JD100', contract_type: c.contract === 'PUTE' ? 'PUTE' : 'CALLE', stake: +c.stake, ticks, minEdge: ticks === 1 ? 0.01 : -Infinity };
      return {
        ...bot,
        // before every trade: be on Jump 100, then re-check its price and Deriv's payout; stop once the edge is gone
        next: async () => {
          const eng = app.engines.jump;
          if (market.symbol !== 'JD100') { await app.changeMarket('JD100', { stopBots: false }); await new Promise((r) => setTimeout(r, 1500)); }
          if (!eng.running) return null;
          const a = await assess({ bot, risk: riskFor('jump'), pricer, market, currency: app.account?.currency || 'USD' });
          st.odds.jump = a; renderOdds();
          if (!eng.running) return null;
          if (!a.ok) { eng.stopReason = a.reason; eng.log(a.reason, 'warn'); eng.stop(a.reason); return null; }
          return bot;
        },
      };
    }
    if (id === 'jump2') {
      const ticks = Math.min(10, Math.max(1, Math.round(+c.ticks || 1)));
      // 1 tick: the edge guard and both watchdogs. Longer (test only): no edge to guard, so it trades anyway and shows the cost.
      const bot = { kind: 'tie', symbol: 'JD100', contract_type: c.contract === 'PUTE' ? 'PUTE' : 'CALLE', stake: +c.stake, ticks, minEdge: ticks === 1 ? 0.01 : -Infinity };
      const since = Date.now(); // this run's own trades feed the drift alarm
      const skipN = Number(c.skipDrops) || 0, against = bot.contract_type === 'PUTE' ? 1 : -1; // "against" = down for Rise-or-equal
      st.skips = 0;
      return {
        ...bot,
        // before every trade: be on Jump 100, re-check price and payout, run the 2.0 watchdogs; stop once the edge is gone
        next: async () => {
          const eng = app.engines.jump2;
          if (market.symbol !== 'JD100') { await app.changeMarket('JD100', { stopBots: false }); await new Promise((r) => setTimeout(r, 1500)); }
          if (!eng.running) return null;
          if (skipN) { // optional: wait while the last skipN ticks all moved against the trade
            let logged = false;
            for (let t = 0; t < 120 && eng.running && S.movesInARow(market.quotes, market.epochs, skipN, against); t++) {
              if (!logged) { st.skips++; eng.log(`Skipped a trade: Jump 100 ${against < 0 ? 'fell' : 'rose'} ${skipN} ticks in a row. Waiting for the next tick.`); logged = true; }
              await new Promise((r) => setTimeout(r, 250));
            }
            if (!eng.running) return null;
          }
          const a = await assess({ bot, risk: riskFor('jump2'), pricer, market, currency: app.account?.currency || 'USD' });
          st.odds.jump2 = a; renderOdds();
          if (!eng.running) return null;
          if (!a.ok) { eng.stopReason = a.reason; eng.log(a.reason, 'warn'); eng.stop(a.reason); return null; }
          // 2.0 watchdogs: they protect the 1-tick edge, they don't add any (longer trades have no edge to protect)
          const w = ticks === 1 ? jumpWatch(a, since) : { stop: false };
          if (w.stop) { eng.stopReason = w.reason; eng.log(w.reason, 'warn'); eng.stop(w.reason); return null; }
          return bot;
        },
      };
    }
    if (id === 'touch') {
      const bot = { kind: 'touch2', offset: market.sigma(100) * +c.mult, duration: +c.ticks, total: +c.stake, closeAt: true }; // always close the pair once it's in profit by a win's worth
      if (!c.autoPick) return bot;
      return {
        ...bot,
        // before every pair: rank the markets, move the chart to the cheapest, and size the lines from its own tick spread
        next: async () => {
          const best = (await touchScan(c))[0];
          const eng = app.engines.touch;
          if (!eng.running) return null;
          if (!best) { eng.log('No market could be priced; trading the chart’s market.', 'warn'); return { ...bot, offset: market.sigma(100) * +c.mult }; }
          if (best.symbol !== market.symbol) {
            eng.log(`${marketName(best.symbol)} pays the most for touches right now (${best.r1.toFixed(2)} / ${best.r2.toFixed(2)}). Switching to it.`);
            await app.changeMarket(best.symbol, { stopBots: false });
          }
          return { ...bot, offset: market.sigma(100) * +c.mult || best.offset, symbol: best.symbol }; // lines from this market's spread right now
        },
      };
    }
    return null;
  }
  // Markets Auto Trade may pick: Market fit's choice, minus Bull/Bear for Multipliers (Deriv offers none there).
  function autoAllowed(c) {
    const fit = c.markets === 'all' ? null : st.fit.auto?.allowed;
    if (c.ctype !== 'mult') return fit;
    return new Set(MARKETS.map((m) => m.symbol).filter((s) => !/^RD/.test(s) && (!fit || fit.has(s))));
  }
  /**
   * Jump Edge 2.0 watchdogs, checked before every trade. (1) The last 600 Jump 100 ticks, model-free: if even the upper
   * 95% bound of their tie rate can't reach break-even, stop. (2) This run's own results: a CUSUM drift alarm stops once
   * the wins look like a below-break-even win rate rather than the edge's (false alarm ~1 in 10,000 healthy trades).
   */
  function jumpWatch(a, since) {
    const obs = S.observedTies(market.symbol === 'JD100' ? market.quotes.slice(-601) : [], market.pip ?? 2, market.symbol === 'JD100' ? market.epochs.slice(-601) : null);
    const chk = S.tieCheck({ tie: obs.tie, n: obs.n, R: a.R });
    const res = app.txs.filter((t) => t.bot === 'jump2' && t.time >= since && (t.status === 'won' || t.status === 'lost')).reverse().map((t) => t.status === 'won');
    const drift = S.cusumDrift(res, { p1: a.winP, p0: 1 / a.R - 0.01 });
    st.watch = { obs, chk, drift, n: res.length, wins: res.filter(Boolean).length };
    if (chk.below) return { stop: true, reason: `Stopped: only ${pct(obs.tie, 0)} of the last ${obs.n} Jump 100 ticks didn’t move, so “or equal” would win about ${pct(chk.p, 1)} against ${pct(chk.needs, 1)} needed. The edge isn’t there right now.` };
    if (drift.stop) return { stop: true, reason: `Stopped: this run won ${res.filter(Boolean).length} of ${res.length} (${pct(res.filter(Boolean).length / res.length, 1)}), which looks more like a losing win rate than the expected ${pct(a.winP, 1)}. Something may have changed; check before starting again.` };
    return { stop: false };
  }
  /** The 2.0 watchdogs in plain words: the live tie meter and this run's record against the drift alarm. */
  function jumpWatchHtml() {
    const a = st.odds.jump2;
    if (!a?.tie) return '';
    const obs = S.observedTies(market.quotes.slice(-601), market.pip ?? 2, market.epochs.slice(-601)), chk = S.tieCheck({ tie: obs.tie, n: obs.n, R: a.R });
    const w = app.engines.jump2?.running ? st.watch : null;
    const run = w && w.n ? ` · This run: <b>${w.wins}</b> of ${w.n} won (${pct(w.wins / w.n, 1)}); drift alarm ${Math.min(100, Math.round(w.drift.s / 4 * 100))}% of the way to stopping.` : '';
    return obs.n >= 100 ? `<p class="run-text" id="jumpWatch">Tie meter: <b>${pct(obs.tie, 0)}</b> of the last ${obs.n} ticks didn’t move, so “or equal” wins about <b>${pct(chk.p, 1)}</b> (needs ${pct(chk.needs, 1)}).${run}</p>` : '';
  }
  /** What one trade costs: the stake (both legs together for a pair, every contract for Bulk Trader). */
  function costOf(id) {
    const c = st.cfg[id];
    if (id === 'engine') return S.round2(+c.stake || 0);
    return S.round2((+c.stake || 0) * (id === 'bulk' || id === 'speed' ? Math.min(20, Math.max(1, Math.round(+c.count || 1))) : id === 'peak' ? (c.pick === 'all' ? 5 : 1) * (c.side === 'both' || !c.side ? 2 : 1) : 1));
  }
  /** Seconds between trades: Auto's own wait, 8 for Touch Hunter's pairs, else 1. */
  function waitFor(id) {
    const c = st.cfg[id];
    return c.autoPick && AUTO_WAIT[id] ? AUTO_WAIT[id] : id === 'touch' ? 8 : id === 'engine' || id === 'jump' || id === 'jump2' || id === 'peak' ? 2 : 1;
  }
  /** Every limit comes from the stake: stop once up or down two trades' worth, fixed stake, no martingale. */
  function riskFor(id) {
    if (id === 'engine') return edge.risk(); // follows the active module's limits (research/EDGE-ENGINE-SPEC.md §4)
    return {
      martingale: false, maxSteps: 1, multiplier: 1, extra: 0, maxStake: 0, grow: false,
      ...(id === 'jump' || id === 'peak' ? JUMP_LIMITS(costOf(id)) : id === 'jump2' ? S.jumpLimits(costOf(id), st.cfg.jump2.tp) : S.limitsFor(costOf(id))), pauseMs: waitFor(id) * 1000, stopOnBust: true,
    };
  }
  /** The bot's settings in one plain sentence. */
  function plainHtml(id) {
    const cost = costOf(id);
    if (!(cost > 0)) return 'Enter a stake.';
    if (id === 'engine') return edge.plainHtml();
    if (id === 'jump') {
      const L = JUMP_LIMITS(cost);
      return `Each trade risks <b>${cost.toFixed(2)}</b> and wins about a third of it. A small edge needs many trades, so this bot only stops by itself when the run is <b>up ${L.takeProfit.toFixed(2)}</b> or <b>down ${L.maxLoss.toFixed(2)}</b>, or the edge is gone. It waits 2 seconds between trades. Press Stop bot any time.`;
    }
    if (id === 'peak') {
      const L = JUMP_LIMITS(cost), c = st.cfg.peak, n = Math.round(cost / (+c.stake || 1));
      const all = c.pick === 'all', both = c.side === 'both';
      const what = all ? `${n} contracts: every tick${both ? ' as both highest and lowest' : ''}, so ${both ? 'at least two win' : 'at least one wins'} each round` : `${n} contract${n > 1 ? 's' : ''}`;
      return `Each round risks <b>${cost.toFixed(2)}</b> (${what}). The edge is tiny even if real (about +0.65 per $100), so expect swings well beyond it. It stops by itself when the run is <b>up ${L.takeProfit.toFixed(2)}</b> or <b>down ${L.maxLoss.toFixed(2)}</b>, or the model’s edge is gone, and waits 2 seconds between rounds. Press Stop bot any time.`;
    }
    if (id === 'jump2') {
      const L = S.jumpLimits(cost, st.cfg.jump2.tp), skipN = Number(st.cfg.jump2.skipDrops) || 0;
      const up = L.ownTp ? `as soon as the run is <b>up ${L.takeProfit.toFixed(2)}</b> (your take profit)` : `when the run is <b>up ${L.takeProfit.toFixed(2)}</b>`;
      const pace = 'It re-checks the price, payout, tie meter and its own results before every trade, and waits 2 seconds between trades.';
      const skip = skipN ? ` It skips a trade while the last ${skipN} ticks all moved against it (tests on real ticks found this neither helps nor hurts the win rate; it only trades less).` : '';
      return `Each trade risks <b>${cost.toFixed(2)}</b> and wins about a third of it. This bot stops by itself ${up} or <b>down ${L.maxLoss.toFixed(2)}</b>, the edge is gone, or its own results drift below break-even. ${pace}${skip} Press Stop bot any time.`;
    }
    const lim = S.limitsFor(cost).maxLoss.toFixed(2), w = waitFor(id);
    const n = Math.round(cost / (+st.cfg[id].stake || 1));
    const what = (id === 'bulk' || id === 'speed') && n > 1 ? `${n} contracts, <b>${cost.toFixed(2)}</b> in all` : id === 'touch' || id === 'hybrid' ? `<b>${cost.toFixed(2)}</b>, split across its two contracts` : `<b>${cost.toFixed(2)}</b>`;
    return `Each trade risks ${what}. The bot stops by itself once this run is <b>up ${lim}</b> or <b>down ${lim}</b>, and waits ${w} second${w === 1 ? '' : 's'} between trades. Press Stop bot any time.`;
  }


  // ---------- bot bar ----------
  function botStats(id) {
    const txs = app.txs.filter((t) => t.bot === id);
    return { ...S.summarize(txs), track: S.trackRecord(txs), txs };
  }
  function renderBar() {
    const running = app.runningBot();
    $('botbar').innerHTML = BOTS.map((b) => {
      const on = b.id === st.page;
      const s = b.id === 'board' ? null : botStats(b.id);
      const sub = b.id === 'board' ? 'Compare' : running === b.id ? 'Running' : s.won + s.lost ? signed(s.pl) : 'Ready';
      const subCls = running === b.id ? 'run' : s && s.won + s.lost ? (s.pl >= 0 ? 'pos' : 'neg') : '';
      return `<button type="button" role="tab" class="bot-tab${running === b.id ? ' running' : ''}" data-bot="${b.id}" aria-selected="${on}" tabindex="${on ? 0 : -1}" style="--bc:${b.color}">
        <span class="bot-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">${ICON[b.id]}</svg></span>
        <span class="bot-txt"><span class="bot-name">${esc(b.name)}</span><span class="bot-sub ${subCls}">${esc(sub)}</span></span>
      </button>`;
    }).join('');
  }
  $('botbar').addEventListener('click', (e) => { const b = e.target.closest('[data-bot]'); if (b) setPage(b.dataset.bot); });
  $('botbar').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = BOTS.findIndex((b) => b.id === st.page);
    const n = BOTS[(i + (e.key === 'ArrowRight' ? 1 : -1) + BOTS.length) % BOTS.length];
    setPage(n.id);
    $('botbar').querySelector(`[data-bot="${n.id}"]`)?.focus();
  });

  // ---------- pages ----------
  function setPage(id) {
    const b = botById(id) || BOTS[0];
    st.page = b.id;
    try { localStorage.setItem(PAGE_KEY, b.id); } catch { /* storage off */ }
    document.body.dataset.page = b.id;
    document.body.dataset.tab = b.page === 'chart' ? 'chart' : b.id === 'lab' ? 'digits' : b.page;
    document.body.style.setProperty('--bot', b.color);
    $('view-chart').hidden = b.page !== 'chart';
    $('view-digits').hidden = b.page !== 'digits';
    $('view-board').hidden = b.page !== 'board';
    document.querySelectorAll('[data-pages]').forEach((el) => el.classList.toggle('on', el.dataset.pages.split(' ').includes(b.id)));
    $('chartBar').hidden = b.bar !== 'hl';
    $('botBar').hidden = b.bar !== 'bot';
    $('actionbar').hidden = b.bar !== 'lab';
    $('botHead').hidden = b.id === 'board';
    app.setScan?.(['manual', 'auto', 'trend', 'scalp', 'touch'].includes(b.id)); // scalp: Market fit needs every market's ticks // the strength card lives on these pages
    if (b.id === 'scalp') app.trade?.setInterval(0); // the scalper lives on the 1-tick chart
    if (b.id === 'peak') { app.trade?.setInterval(0); if (market.symbol !== 'R_100' && !app.runningBot() && app.changeMarket) app.changeMarket('R_100', { stopBots: false }); } // Tick Peak trades Volatility 100
    edge.setOnPage(b.id === 'engine');
    if (b.id === 'engine') app.trade?.setInterval(0); // the engine moves the chart to its module's market when it trades
    if (b.id === 'jump' || b.id === 'jump2') { app.trade?.setInterval(0); if (market.symbol !== 'JD100' && !app.runningBot() && app.changeMarket) app.changeMarket('JD100', { stopBots: false }); } // Jump Edge only trades Jump 100
    if (b.page === 'chart') { app.chart?.render(); app.trade?.priceNow(); }
    if (b.id === 'lab') app.onDigitsShown?.();
    window.dispatchEvent(new Event('resize'));
    renderAll();
    priceSoon();
  }
  app.setPage = setPage;
  app.currentPage = () => st.page;

  // ---------- generic settings card ----------
  function fieldHtml(id, f, c) {
    const fid = `cfg-${id}-${f.id}`;
    if (f.type === 'switch') return `<label class="switch row"><input type="checkbox" id="${fid}" data-f="${f.id}" ${c[f.id] ? 'checked' : ''}><span>${esc(f.label)}</span></label>`;
    const input = f.type === 'select'
      ? `<select id="${fid}" data-f="${f.id}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(c[f.id]) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
      : `<input id="${fid}" data-f="${f.id}" type="number" inputmode="decimal" value="${c[f.id] === '' || !Number.isFinite(Number(c[f.id])) ? '' : esc(c[f.id])}"${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} step="${f.step ?? 1}">`;
    return `<div class="field"><label for="${fid}">${esc(f.label)}</label>${input}</div>`;
  }
  function renderCard() {
    const id = st.page;
    if (!SCHEMA[id]) return;
    if (id === 'auto') st.cfg.auto.level = String(app.pickThreshold());
    const host = botById(id).page === 'chart' ? $('botCardChart') : $('botCardDigits');
    const other = host.id === 'botCardChart' ? $('botCardDigits') : $('botCardChart');
    other.innerHTML = ''; // only one settings card exists at a time, so ids stay unique
    const c = st.cfg[id];
    const visible = SCHEMA[id].filter((f) => !f.show || f.show(c));
    const main = visible.filter((f) => !f.adv), adv = visible.filter((f) => f.adv);
    const sw = (list) => list.filter((f) => f.type === 'switch').map((f) => fieldHtml(id, f, c)).join('');
    const nums = (list) => list.filter((f) => f.type !== 'switch').map((f) => fieldHtml(id, f, c)).join('');
    const wasOpen = host.querySelector('details')?.open;
    host.innerHTML = `
      <h2 class="sr-only">${esc(botById(id).name)} settings</h2>
      <div class="fields two">${nums(main)}</div>${sw(main)}
      <p class="plain-line" id="botPlain">${plainHtml(id)}</p>
      <div class="bot-live" id="botLive"></div>
      <p class="odds-line" id="botOdds" aria-live="polite"></p>
      <details class="more"${wasOpen ? ' open' : ''}><summary>More settings</summary>
        <div class="fields two">${nums(adv)}</div>${sw(adv)}
        <button type="button" class="btn ghost small" data-reset-cfg>Use recommended settings</button>
        <div class="worst" id="botWorst"></div>
      </details>`;
    renderOdds();
    renderLive();
  }
  function onCfgInput(e) {
    const el = e.target.closest('[data-f]'); if (!el) return;
    const id = st.page, f = SCHEMA[id]?.find((x) => x.id === el.dataset.f); if (!f) return;
    st.cfg[id][f.id] = f.type === 'switch' ? el.checked : f.type === 'number' ? parseFloat(el.value) : el.value;
    saveCfg(id);
    const plain = $('botPlain'); if (plain) plain.innerHTML = plainHtml(id);
    if (id === 'auto' && f.id === 'level' && e.type === 'change') app.setPickThreshold(el.value);
    // Only dropdowns and switches show or hide other fields. Redrawing after a number field would
    // pull focus back to it while you're already typing in the next one.
    const affectsLayout = f.type !== 'number' && SCHEMA[id].some((x) => x.show) && e.type === 'change';
    if (affectsLayout) { renderCard(); document.getElementById(`cfg-${id}-${f.id}`)?.focus(); }
    renderStage();
    renderBotBar();
    priceSoon();
  }
  ['botCardChart', 'botCardDigits'].forEach((h) => {
    $(h).addEventListener('input', onCfgInput); $(h).addEventListener('change', onCfgInput);
    $(h).addEventListener('click', (e) => {
      if (!e.target.closest('[data-reset-cfg]')) return;
      const id = st.page;
      st.cfg[id] = { ...Object.fromEntries(SCHEMA[id].map((f) => [f.id, f.value])), _v: 6 };
      saveCfg(id);
      if (id === 'auto') app.setPickThreshold(st.cfg.auto.level);
      renderCard(); renderStage(); renderBotBar(); priceSoon();
      app.toast?.('info', `${esc(botById(id).name)} is back on the recommended settings.`);
    });
  });

  // ---------- odds + worst case ----------
  let priceTimer = 0;
  function priceSoon() { clearTimeout(priceTimer); priceTimer = setTimeout(priceNow, 300); }
  async function priceNow() {
    const id = st.page;
    if (!SCHEMA[id] || market.quotes.length < 20) return;
    const my = ++st.oddsSeq;
    if (id === 'engine') {
      const stake = +st.cfg.engine.stake;
      if (!(stake >= S.MIN_STAKE)) { st.odds.engine = { ok: false, reason: `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` }; renderOdds(); renderBotBar(); return; }
      if (!app.engines.engine.running) await edge.scan().catch(() => null);
      if (my !== st.oddsSeq) return;
      st.odds.engine = { ok: true, edge: true }; // it may start with no edge: it then idles and scans
      renderOdds(); renderBotBar();
      return;
    }
    const bot = botFor(id);
    let a;
    if ((bot.stake !== undefined && !(bot.stake >= S.MIN_STAKE))) a = { ok: false, reason: `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` };
    else if (bot.kind === 'touch2' && !(bot.offset > 0)) a = { ok: false, reason: 'Waiting for enough ticks to measure the tick spread.' };
    else a = await assess({ bot, risk: riskFor(id), pricer, market, currency: app.account?.currency || 'USD' });
    if (my !== st.oddsSeq) return;
    st.odds[id] = a;
    renderOdds();
    renderBotBar();
  }
  // A running bot prices every trade itself, so its card only refreshes when settings change (saves Deriv's price limit).
  setInterval(() => { if (!document.hidden && SCHEMA[st.page] && !app.engines[st.page]?.running) priceNow(); }, 15000);

  function renderOdds() {
    const id = st.page, a = st.odds[id], box = $('botOdds'), worst = $('botWorst');
    if (!box) return;
    box.className = 'odds-line';
    if (!a) { box.textContent = 'Pricing…'; if (worst) worst.innerHTML = ''; return; }
    if (!a.ok) { box.className = 'odds-line refuse'; box.textContent = a.reason; if (worst) worst.innerHTML = ''; return; }
    if (a.edge) { box.innerHTML = edge.oddsHtml(); if (worst) worst.innerHTML = ''; return; }
    if (a.peak) {
      const edge = a.ev * 100, table = a.Rs.map((r, i) => `${i + 1}: <b>${r.toFixed(2)}</b>`).join(' · ');
      box.innerHTML = `Volatility 100 is at <b>${a.price.toFixed(2)}</b>, so a tick moves about <b>${a.sd.toFixed(1)}</b> price steps and two ticks often tie. Deriv pays a flat table (tick ${table}) and pays every tied tick. By the model this round of <b>${a.batchCost.toFixed(2)}</b> returns <span class="${edge >= 0 ? 'gain' : 'cost'}">${edge >= 0 ? '+' : '−'}${Math.abs(edge).toFixed(2)} per $100</span> on average${a.maxPrice ? `; the edge is gone above about ${a.maxPrice.toFixed(0)}` : ''}. <span class="cost">Not proven yet: past prices gave +0.65 per $100 (±0.46), but that wasn’t a clean test, and a fresh check needs about 2 more days of prices.</span>`;
      if (worst) worst.innerHTML = '';
      return;
    }
    if (a.tie) {
      const edge = a.ev * 100;
      const n = a.ticks || 1, len = n === 1 ? '' : ` over ${n} ticks`;
      box.innerHTML = `${n > 1 ? `<span class="cost">Test setting: Jump Edge’s edge only exists at 1 tick. At ${n} ticks the price ends where it started far less often, but Deriv still pays the same.</span> ` : ''}Jump 100 is at <b>${a.price.toFixed(2)}</b>; <b>${pct(a.tieP, 0)}</b> of the time it ends where it started${len} right now. “${st.cfg[id].contract === 'PUTE' ? 'Fall' : 'Rise'} or equal” wins about <b>${pct(a.winP, 1)}</b> of the time; Deriv pays ${a.R.toFixed(3)}, which needs ${pct(1 / a.R, 1)}. A win pays <b>+${a.netWin.toFixed(2)}</b>, a loss costs <b>−${a.batchCost.toFixed(2)}</b>. Expected: <span class="${edge >= 0 ? 'gain' : 'cost'}">${edge >= 0 ? '+' : '−'}${Math.abs(edge).toFixed(2)} per $100</span> on average, from a backtest, not a promise. The edge is gone above about ${a.maxPrice.toFixed(1)}.`;
      const bal = Number(app.balance), k = S.kellyStake({ p: a.winP, R: a.R, balance: bal });
      if (worst) worst.innerHTML = '';
      if (id === 'jump2' && (a.ticks || 1) === 1 && bal > 0 && a.batchCost > k.stake) box.innerHTML += ` <span class="cost" id="jumpKelly">This stake is more than a quarter of the Kelly size for this edge on your balance (about <b>${k.stake.toFixed(2)}</b>). A bigger stake doesn’t raise the average per $1; it only makes the swings bigger, and the edge itself is only an estimate.</span>`;
      return;
    }
    if (a.accu) {
      const tp = takeProfitFor(a.batchCost, a.g, a.ticks);
      box.innerHTML = `Best now: <b>${esc(marketName(a.symbol))}</b> at ${Math.round(a.g * 100)}% growth. Each trade stakes <b>${a.batchCost.toFixed(2)}</b> and closes at <b>+${tp.toFixed(2)}</b> after ${a.ticks} tick${a.ticks > 1 ? 's' : ''}, or loses the stake if a tick leaves the band. It gets there about <b>${pct(a.survive, 1)}</b> of the time (a tick stays ${pct(a.stay)}, break-even needs ${pct(a.breakEven)}). ${a.perTick < 0 ? `Deriv keeps <span class="cost">≈${(-a.perTick * 100).toFixed(2)} per $100 per tick</span>, the cheapest contract we found.` : `Right now this works out at <b>break-even or slightly better</b> (≈+${(a.perTick * 100).toFixed(2)} per $100 a tick); that’s rare and usually brief.`}`;
      if (worst) worst.innerHTML = '';
      return;
    }
    if (a.mult) {
      const len = a.ticks ? a.ticks * (/^1HZ/.test(market.symbol) ? 1 : 2) : 0;
      const lenTxt = len ? ` Usually lasts about <b>${len < 90 ? `${Math.round(len)} seconds` : len < 5400 ? `${Math.round(len / 60)} minutes` : `${(len / 3600).toFixed(1)} hours`}</b>.` : '';
      box.innerHTML = `Each trade stakes <b>${a.batchCost.toFixed(2)}</b> at ×${a.multiplier} and closes at <b>+${a.netWin.toFixed(2)}</b> or <b>−${a.netLoss.toFixed(2)}</b>. The take profit comes first about <b>${(a.winP * 100).toFixed(0)}%</b> of the time. Deriv’s commission is <span class="cost">${a.commission.toFixed(2)} a trade, ≈${a.cost100.toFixed(2)} per $100 at risk</span>.${lenTxt}`;
      if (worst) worst.innerHTML = '';
      return;
    }
    const approx = a.exact ? '' : '≈';
    const two = a.stakes ? `Stakes <b>${a.stakes[0].toFixed(2)} + ${a.stakes[1].toFixed(2)}</b>. ` : `Each trade stakes <b>${a.batchCost.toFixed(2)}</b>. `;
    box.innerHTML = `${two}A win pays <b>+${a.netWin.toFixed(2)}</b> and happens ${approx}<b>${(a.winP * 100).toFixed(0)}%</b> of the time${a.exact ? ' (exact for digits)' : ', from Deriv’s prices'}. Deriv keeps <span class="cost">${approx}${a.cost100.toFixed(2)} per $100</span> on average.`;
    const w = a.worst, risk = riskFor(id);
    if (worst && w) {
      worst.innerHTML = `
        <div class="worst-row"><span class="k">If every step loses</span><span class="v loss">−${w.totalLoss.toFixed(2)}${risk.martingale ? ` over ${w.batches} trades` : ''}</span></div>
        <div class="worst-row"><span class="k">That happens</span><span class="v">${S.oneIn(w.probAllLose)}</span></div>
        <div class="worst-row"><span class="k">Expected result per trade</span><span class="v ${w.evPerBatch < 0 ? 'loss' : 'gain'}">${signed(w.evPerBatch)}</span></div>`;
    }
  }

  // ---------- live strip (what the bot is looking at) ----------
  function renderLive() {
    const id = st.page, box = $('botLive');
    if (!box || !market.quotes.length) return;
    if (id === 'engine') { box.innerHTML = ''; return; } // the Edge Radar shows the engine's live view
    if (id === 'auto' && st.cfg.auto.ctype === 'smart') {
      const c = st.cfg.auto, w = app.engines.auto.running ? st.autoWait : null;
      const rows = w?.rows || (bandCount() ? smartRank(+c.aticks || 1) : (loadBands(), []));
      const head = w ? (w.ok ? '<b class="go">trading the leader</b>' : esc(w.reason)) : bandCount() < bandTotal && !smart.done ? `Reading Deriv’s accumulator bands ${bandCount()}/${bandTotal} (first run only, about a minute)…` : 'Live ranking (press Start to analyse and trade)';
      box.innerHTML = `<p class="run-text">${head}</p>` + (rows.length ? `<ol class="smart-rank">${rows.slice(0, 3).map((r) => `<li><b>${esc(marketName(r.symbol))}</b> ${Math.round(r.g * 100)}% · stays ${pct(r.stay)} · needs ${pct(r.breakEven)} · <span class="${r.perTick >= 0 ? 'gain' : 'cost'}">${r.perTick >= 0 ? '+' : '−'}${Math.abs(r.perTick * 100).toFixed(2)} per $100 a tick</span></li>`).join('')}</ol>` : '');
      return;
    }
    if (id === 'auto') {
      const fa = st.fit.auto, mk = st.cfg.auto.markets;
      const p = mk !== 'all' && !fa?.ready ? { ok: false, reason: 'Checking which markets fit Auto Trade…' } : app.pickBest(st.cfg.auto.mode, true, autoAllowed(st.cfg.auto));
      const b = p.best, w = app.engines.auto.running ? st.autoWait : null;
      const hold = Math.max(1, +st.cfg.auto.hold || 3);
      const status = p.ok
        ? (w?.held ? `<b class="go">confirming ${Math.min(w.held, hold)}/${hold}s</b>` : `<b class="go">signal: buy ${p.dir === 'higher' ? (st.cfg.auto.ctype === 'mult' ? 'Up' : 'Rise') : (st.cfg.auto.ctype === 'mult' ? 'Down' : 'Fall')}</b>`)
        : b && b.score < app.pickThreshold() ? 'waiting' : 'short and long moves disagree, waiting';
      box.innerHTML = b
        ? `<p class="run-text">Strongest now: <b>${esc(marketName(b.symbol))}</b> ${b.dir === 'higher' ? '▲' : '▼'} <b>${b.score}%</b> · needs ${app.pickThreshold()}% · ${status}</p>`
        : `<p class="run-text">${esc(p.reason)}</p>`;
      return;
    }
    if (id === 'jump' || id === 'jump2') {
      const q = market.quotes.slice(-21);
      const marks = q.slice(1).map((v, i) => (v > q[i] ? '<i class="up">▲</i>' : v < q[i] ? '<i class="down">▼</i>' : '<i>=</i>')).join('');
      const ties = q.slice(1).filter((v, i) => v === q[i]).length;
      box.innerHTML = market.symbol === 'JD100'
        ? `<p class="run-text">Last 20 ticks: ${marks} · <b>${ties}</b> didn’t move (=)</p>${id === 'jump2' ? `${jumpWatchHtml()}${st.skips && app.engines.jump2?.running ? `<p class="run-text">Skipped after moves against the trade: <b>${st.skips}</b> this run.</p>` : ''}` : ''}`
        : '<p class="run-text">Switching the chart to Jump 100…</p>';
      return;
    }
    if (id === 'scalp') {
      const q = market.quotes.slice(-13);
      const arrows = q.slice(1).map((v, i) => (v > q[i] ? '<i class="up">▲</i>' : v < q[i] ? '<i class="down">▼</i>' : '<i>•</i>')).join('');
      let run = 0, dir = 0;
      for (let i = market.quotes.length - 1; i > 0; i--) {
        const d = Math.sign(market.quotes[i] - market.quotes[i - 1]);
        if (!d || (dir && d !== dir)) break;
        dir = d; run++;
      }
      const need = +st.cfg.scalp.run;
      const fill = Math.min(run, need);
      const buyDir = run >= need ? ((dir > 0) === (st.cfg.scalp.mode === 'with') ? 'Rise' : 'Fall') : null;
      box.innerHTML = `<div class="run-meter ${dir > 0 ? 'up' : dir < 0 ? 'down' : ''}" role="img" aria-label="Run of ${run} ${dir > 0 ? 'up' : 'down'} ticks, ${need} needed">
          ${Array.from({ length: need }, (_, i) => `<span class="${i < fill ? 'on' : ''}">${i < fill ? (dir > 0 ? '▲' : '▼') : ''}</span>`).join('')}
        </div>
        <p class="run-text">${run ? `<b>${run} ${dir > 0 ? 'up' : 'down'}</b> in a row` : 'Flat tick'} · needs ${need}${buyDir ? ` · <b class="go">buy ${buyDir}</b>` : ''}</p>
        <div class="ticks-strip" aria-label="Last 12 tick moves">${arrows}</div>${autoHtml('scalp')}`;
    } else {
      const d = market.digits().slice(-12);
      box.innerHTML = `<div class="ticks-strip digits" aria-label="Last 12 digits">${d.map((x, i) => `<i class="${i === d.length - 1 ? 'now' : ''}">${x}</i>`).join('')}</div>`;
    }
  }
  // ---------- each digit bot's own main screen ----------
  function touchRankHtml() {
    const c = st.cfg.touch;
    if (!c.autoPick) return '';
    const t = st.touchScan;
    if (!t?.rows.length) return `<p class="stage-note">Auto is on: before each pair it checks every Volatility market's touch payouts${app.engines.touch.running ? '…' : ' (press Start bot)'}.</p>`;
    return `<p class="stage-note">Auto picks the market that pays the most for the same pair (checked ${Math.max(0, Math.round((Date.now() - t.at) / 1000))}s ago):</p><ol class="smart-rank">${t.rows.slice(0, 3).map((r) => `<li><b>${esc(marketName(r.symbol))}</b> · pays ${r.r1.toFixed(2)} up / ${r.r2.toFixed(2)} down</li>`).join('')}</ol>`;
  }
  const STAGE_TITLE = { speed: 'Trigger board', bulk: 'Contract slots', hybrid: 'Digit board', touch: 'Touch band' };
  function stageHead(id, extra = '') {
    return `<div class="stage-head"><h3>${STAGE_TITLE[id]}</h3><span class="stage-price num">${esc(market.formatQuote())}<i>${esc(marketName(market.symbol))}</i></span></div>${extra}`;
  }
  function renderStage() {
    const id = st.page, box = $('botStage');
    if (!STAGE_TITLE[id] || !market.quotes.length) return;
    const d = market.digits();
    if (id === 'speed') {
      const bot = botFor('speed');
      const win = d.slice(-24), base = d.length - win.length;
      const fired = win.map((_, i) => triggerMatches(bot.trigger, d.slice(0, base + i + 1)));
      const set = new Set(S.winSet(bot.contract_type, bot.barrier));
      const trig = bot.trigger.mode === 'every' ? 'every tick' : bot.trigger.mode === 'digit' ? `last digit is ${bot.trigger.digit}` : `last ${bot.trigger.n} digits all ${bot.trigger.cond}${['over', 'under'].includes(bot.trigger.cond) ? ` ${bot.trigger.x}` : ''}`;
      box.innerHTML = stageHead(id) + `
        <div class="digit-stream">${win.map((x, i) => `<span class="${fired[i] ? 'fired' : ''} ${set.has(x) ? 'w' : 'l'}${i === win.length - 1 ? ' now' : ''}">${x}</span>`).join('')}</div>
        <p class="stage-note">Buys <b>${esc(S.contractLabel(bot.contract_type, bot.barrier))}</b> ${bot.trigger.mode === 'every' ? 'on every tick' : `when the ${esc(trig)}`}. Ringed digits are where it would have bought: <b>${fired.filter(Boolean).length}</b> of the last 24 ticks. Green digits are ones that win the contract.</p>`;
    } else if (id === 'bulk') {
      const bot = botFor('bulk');
      const mine = app.txs.filter((t) => t.bot === 'bulk');
      const lastBatch = mine.length ? Math.max(...mine.map((t) => t.batch)) : null;
      const batch = lastBatch === null ? [] : mine.filter((t) => t.batch === lastBatch).reverse();
      const live = new Map((app.openPocs?.() || []).map((p) => [p.contract_id, p]));
      const slots = Array.from({ length: Math.max(bot.count, batch.length) }, (_, i) => batch[i] || null);
      const tot = batch.reduce((a, t) => a + (t.status === 'open' ? Number(live.get(t.contractId)?.profit || 0) : t.profit), 0);
      box.innerHTML = stageHead(id) + `
        <div class="slots">${slots.map((t, i) => {
          if (!t) return `<div class="slot idle"><b>#${i + 1}</b><span>${esc(S.contractLabel(bot.contract_type, bot.barrier))}</span><small>${bot.stake.toFixed(2)} · waiting</small></div>`;
          const pl = t.status === 'open' ? Number(live.get(t.contractId)?.profit || 0) : t.profit;
          return `<div class="slot ${t.status}"><b>#${i + 1}</b><span>${esc(t.label)}</span><small>${t.status === 'open' ? 'open' : t.status === 'won' ? 'won' : 'lost'} ${signed(pl)}</small></div>`;
        }).join('')}</div>
        <p class="stage-note">${batch.length ? `Last batch: <b class="${tot >= 0 ? 'pos' : 'neg'}">${signed(tot)}</b>. All ${batch.length} settle on the same tick, so they win or lose together.` : `Each batch buys ${bot.count} × ${esc(S.contractLabel(bot.contract_type, bot.barrier))} at once.`}</p>`;
    } else if (id === 'hybrid') {
      const c = effective('hybrid').c, h = hybridCheck(+c.a, +c.b);
      const last = d[d.length - 1], recent = d.slice(-100);
      const cls = (x) => (!h.ok ? 'both' : h.both.includes(x) ? 'both' : h.over.includes(x) ? 'over' : h.under.includes(x) ? 'under' : 'none');
      const seen = recent.filter((x) => cls(x) !== 'none').length;
      box.innerHTML = stageHead(id) + `
        <div class="digit-board">${Array.from({ length: 10 }, (_, x) => `<span class="${cls(x)}${x === last ? ' now' : ''}"><b>${x}</b><small>${{ over: `Over ${c.a}`, under: `Under ${c.b}`, both: 'both win', none: 'both lose' }[cls(x)]}</small></span>`).join('')}</div>
        <p class="stage-note">${h.ok ? `A batch wins on <b>${10 - h.neither.length}</b> of 10 digits. In the last ${recent.length} ticks that happened <b>${recent.length ? Math.round((seen / recent.length) * 100) : 0}%</b> of the time (expected ${(10 - h.neither.length) * 10}%).` : esc(h.reason)}</p>`;
    } else if (id === 'touch') {
      const bot = botFor('touch'), q = market.quotes.slice(-40), pip = market.pip, last = q[q.length - 1];
      const open = (app.openPocs?.() || []).filter((p) => p.contract_type === 'ONETOUCH' && p.underlying_symbol === market.symbol);
      const bars = open.length ? open.map((p) => Number(p.barrier)).filter(Number.isFinite) : [last + bot.offset, last - bot.offset];
      const lo = Math.min(...q, ...bars), hi = Math.max(...q, ...bars), pad = (hi - lo) * 0.12 || 1;
      const W = 320, H = 150, y = (v) => H - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * H, x = (i) => (i / Math.max(1, q.length - 1)) * (W - 60);
      box.innerHTML = stageHead(id) + `
        <svg class="band" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price and touch targets">
          ${bars.map((b) => { const up = bars.length > 1 ? b === Math.max(...bars) : b > last; /* label by position, not by where price is now */
            return `<line x1="0" x2="${W}" y1="${y(b)}" y2="${y(b)}" class="bar ${up ? 'hi' : 'lo'}"/><text x="${W - 4}" y="${y(b) + (up ? -5 : 13)}" text-anchor="end">${up ? 'Touch up' : 'Touch down'} ${b.toFixed(pip)}</text>`; }).join('')}
          <polyline points="${q.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" class="px"/>
          <circle cx="${x(q.length - 1)}" cy="${y(last)}" r="4" class="dot"/>
        </svg>
        <p class="stage-note">${open.length ? `<b>${open.length} touch contract${open.length > 1 ? 's' : ''} open.</b> Either line being touched wins.` : `Targets sit <b>±${bot.offset.toFixed(pip)}</b> from the price (${st.cfg.touch.mult}× the recent tick spread) for ${st.cfg.touch.ticks} ticks. If either line is touched, the pair makes a profit.`}</p>${touchRankHtml()}`;
    }
    if (['speed', 'bulk', 'hybrid'].includes(id)) box.insertAdjacentHTML('beforeend', autoHtml(id));
  }
  app.renderStage = renderStage;
  let stageRaf = 0;
  market.on((type) => {
    if (type === 'tick' && SCHEMA[st.page]) {
      renderLive();
      if (!stageRaf) stageRaf = requestAnimationFrame(() => { stageRaf = 0; renderStage(); });
    }
    if (type === 'history') { priceSoon(); renderStage(); }
  });

  // ---------- Market fit: replay each bot's rules on every market's recent ticks ----------
  const FIT_TICKS = 3000;
  const fitKey = (id) => {
    const c = st.cfg[id];
    const R = st.odds[id]?.ok ? st.odds[id].R : 1.95;
    return id === 'auto' ? JSON.stringify([app.pickThreshold(), c.hold, c.mode, c.dur, c.markets, R.toFixed(3)]) : JSON.stringify([c.run, c.mode, c.ticks, R.toFixed(3)]);
  };
  const quotesOf = (sym) => (sym === market.symbol ? market : app.hub.markets.get(sym));
  let fitBusy = false;
  async function computeFit(id) {
    if (fitBusy || (id !== 'auto' && id !== 'scalp')) return;
    fitBusy = true;
    try {
      const key = fitKey(id), c = st.cfg[id];
      const R = st.odds[id]?.ok ? st.odds[id].R : 1.95;
      const rows = [];
      for (const { symbol } of MARKETS) {
        const m = quotesOf(symbol);
        if (!m || m.quotes.length < 600) { rows.push({ symbol, loading: true, n: 0 }); continue; }
        const q = m.quotes.slice(-FIT_TICKS), e = m.epochs.slice(-FIT_TICKS);
        let trades;
        if (id === 'auto') {
          const [duration, unit] = parseDur(c.dur);
          trades = replayStrength(q, e, { level: app.pickThreshold(), mode: c.mode, duration, unit, hold: Math.max(1, Math.round((+c.hold || 1) / Math.max(1, (e.at(-1) - e[0]) / e.length))) });
        } else {
          trades = replayRun(q, e, { run: +c.run, mode: c.mode, duration: +c.ticks, unit: 't' });
        }
        rows.push({ symbol, ticks: q.length, ...scoreFit(trades, R, Math.floor(q.length / 2), id === 'auto' ? 12 : 30) });
        await new Promise((r) => setTimeout(r, 0)); // keep the page responsive between markets
      }
      const ready = rows.filter((r) => !r.loading).length >= Math.min(10, MARKETS.length);
      rows.sort((a, b) => Number(!!a.loading) - Number(!!b.loading) || (b.winRate ?? -1) - (a.winRate ?? -1) || b.n - a.n);
      const how = id === 'auto' ? c.markets : 'best3';
      const allowed = chooseMarkets(rows.filter((r) => !r.loading), how, id === 'auto' ? 12 : 30);
      st.fit[id] = { rows, allowed, ready, key, at: Date.now(), R };
    } finally { fitBusy = false; }
    if (st.page === id) renderFit();
    app.renderStrength?.();
  }
  app.allowedFor = (id) => (st.cfg[id]?.markets === 'all' ? null : st.fit[id]?.ready ? st.fit[id].allowed : null);
  function renderFit() {
    const id = st.page, box = $('fitCard');
    if (id !== 'auto' && id !== 'scalp') return;
    const f = st.fit[id], c = st.cfg[id];
    if (id === 'auto' && c.ctype === 'smart') {
      box.innerHTML = `<div class="card-head"><h2 id="h-fit">How Smart scan chooses</h2></div>
      <p class="muted small">An accumulator grows by its growth rate on every tick that stays inside a band around the last tick, and is lost on the first tick that doesn’t. Our study of every contract on real Deriv ticks found it the cheapest by far: about <b>0.1–0.6¢ per $1 a tick</b>, against about 5¢ for Rise/Fall.</p>
      <p class="muted small">Before each trade the bot watches all ${VOL.length} Volatility markets for ${c.scanSecs} seconds. For each market and growth rate (1–5%) it works out the exact chance the next tick stays in the band, from the index’s stated volatility, the live price, and the whole-pip rounding of the band (which shifts as the price moves). It then trades the choice with the best average result, with a take profit that closes it after ${c.aticks} tick${+c.aticks > 1 ? 's' : ''}.</p>
      <p class="fine">Honest limit: the rounding helps a little (about +0.4% stay on Vol 100) but no choice beat break-even on both halves of the real history. This picks where Deriv’s margin is smallest; it doesn’t remove it.</p>`;
      return;
    }
    const name = id === 'auto' ? 'Auto Trade' : 'Tick Scalper';
    if (!f) { box.innerHTML = `<div class="card-head"><h2 id="h-fit">Market fit</h2></div><p class="muted small">Loading every market’s recent ticks…</p>`; return; }
    const pct = (v) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`);
    const be = 1 / f.R;
    const allowed = id === 'auto' ? (c.markets === 'all' ? null : f.allowed) : f.allowed;
    const rule = id === 'auto' ? `strength ${app.pickThreshold()}%+ with all windows agreeing, ${c.mode === 'with' ? 'with' : 'against'} the drift, ${DURS.find((d) => d[0] === c.dur)?.[1] || c.dur}` : `${c.run} tick${+c.run > 1 ? 's' : ''} in a row, ${c.mode === 'with' ? 'with' : 'against'} the run, ${c.ticks} tick${+c.ticks > 1 ? 's' : ''}`;
    box.innerHTML = `
      <div class="card-head"><h2 id="h-fit">Market fit for ${name}</h2><button type="button" class="btn ghost small" id="fitRun">Re-check</button></div>
      <p class="muted small">Replays this bot’s exact rules (${esc(rule)}) on each market’s last ~${FIT_TICKS} ticks. A market <b>passes</b> only if it beat break-even (${pct(be)}) in both the earlier and the later half.${id === 'auto' ? ` ${c.markets === 'all' ? 'Trading every market.' : c.markets === 'fit' ? 'Trading only markets that pass.' : 'Trading the 3 best.'}` : ' Tap a market to put it on the chart: the scalper trades the chart’s market.'}</p>
      <ol class="fit-list">${f.rows.map((r) => {
        const on = allowed ? allowed.has(r.symbol) : id === 'auto';
        const chip = r.loading ? '<i class="fit-chip">Loading</i>' : r.fits ? '<i class="fit-chip pass">Passes</i>' : r.n < (id === 'auto' ? 12 : 30) ? '<i class="fit-chip">Few signals</i>' : '<i class="fit-chip fail">Below break-even</i>';
        const tag = id === 'auto' ? (on ? '<i class="fit-chip use">Trading</i>' : '') : r.symbol === market.symbol ? '<i class="fit-chip use">On chart</i>' : '';
        const cls = r.loading ? '' : r.winRate >= be ? 'pos' : 'neg';
        return `<li><button type="button" class="fit-row${on && id === 'auto' ? ' on' : ''}" data-fit-sym="${r.symbol}" ${id === 'auto' ? 'tabindex="-1"' : ''}>
          <span class="fit-name">${esc(marketName(r.symbol).replace('Volatility', 'Vol'))}${tag}</span>
          <span class="fit-num"><b class="${cls}">${r.loading ? '…' : pct(r.winRate)}</b><small>${r.loading ? '' : `${r.n} trades · ${pct(r.earlyRate)} → ${pct(r.lateRate)}`}</small></span>
          ${chip}
        </button></li>`;
      }).join('')}</ol>
      <p class="fine">Win rates near ${pct(be)} are what a coin flip gives after Deriv’s cut. These indices are random by design, so a market that fit recently isn’t more likely to keep fitting; this check mainly keeps the bot off markets that did clearly worse under its rules.</p>`;
  }
  $('fitCard').addEventListener('click', (e) => {
    if (e.target.id === 'fitRun') { st.fit[st.page] = null; renderFit(); computeFit(st.page); return; }
    const r = e.target.closest('[data-fit-sym]');
    if (r && st.page === 'scalp' && r.dataset.fitSym !== market.symbol) { app.changeMarket(r.dataset.fitSym); setTimeout(renderFit, 50); }
  });
  setInterval(() => {
    const id = st.page;
    if (document.hidden || (id !== 'auto' && id !== 'scalp')) return;
    const f = st.fit[id];
    if (!f || f.key !== fitKey(id) || !f.ready || Date.now() - f.at > 30_000) computeFit(id);
  }, 2000);

  // ---------- bot header ----------
  function renderHead() {
    const b = botById(st.page); if (!b || b.id === 'board') return;
    const s = botStats(b.id), running = app.runningBot() === b.id, n = s.won + s.lost;
    const tr = s.track;
    $('botHead').innerHTML = `
      <div class="bh-main">
        <span class="bh-ico${running ? ' running' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">${ICON[b.id]}</svg></span>
        <div><h2>${esc(b.name)} <span class="pill ${running ? 'on' : ''}">${running ? 'Running' : 'Idle'}</span></h2><p>${esc(b.desc)}</p></div>
      </div>
      <dl class="bh-stats">
        <div><dt>P/L</dt><dd class="${s.pl > 0 ? 'pos' : s.pl < 0 ? 'neg' : ''}">${n ? signed(s.pl) : '–'}</dd></div>
        <div><dt>Won / lost</dt><dd>${s.won} / ${s.lost}</dd></div>
        <div><dt>Win rate</dt><dd>${n ? `${s.winRate.toFixed(0)}%` : '–'}</dd></div>
        <div><dt>Break-even</dt><dd>${tr ? `${(tr.breakEven * 100).toFixed(1)}%` : '–'}</dd></div>
      </dl>
      ${runMeterHtml(b.id, running)}
      ${tr && n >= 1 ? `<p class="bh-verdict">${esc(tr.verdict)}</p>` : ''}`;
  }
  /** This run's total now, its lowest and highest point, on a bar from the loss limit to the profit limit. */
  function runMeterHtml(id, running) {
    const eng = app.engines[id];
    if (!eng || !SCHEMA[id] || !(eng.runTrades > 0)) return '';
    const r = riskFor(id), lo = -(r.maxLoss || Math.max(1, -eng.runLow)), hi = r.takeProfit || Math.max(1, eng.runHigh);
    const at = (v) => Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100)).toFixed(1);
    const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    return `<div class="run-meter-box" id="runMeter">
        <div class="rm-head"><span>${running ? 'This run' : 'Last run'} · ${eng.runTrades} trade${eng.runTrades === 1 ? '' : 's'}</span><b class="${cls(eng.runPL)}">Now ${signed(eng.runPL)}</b></div>
        <div class="rm-bar" role="img" aria-label="Lowest ${signed(eng.runLow)}, highest ${signed(eng.runHigh)}, now ${signed(eng.runPL)}">
          <span class="rm-range" style="left:${at(eng.runLow)}%;width:${(at(eng.runHigh) - at(eng.runLow)).toFixed(1)}%"></span>
          <i class="rm-zero" style="left:${at(0)}%"></i><i class="rm-now" style="left:${at(eng.runPL)}%"></i>
        </div>
        <div class="rm-ends"><span class="neg">Lowest ${signed(eng.runLow)}</span><span class="pos">Highest ${signed(eng.runHigh)}</span></div>
        <div class="rm-ends rm-lim"><span>Stops at −${(-lo).toFixed(2)}</span><span>Stops at +${hi.toFixed(2)}</span></div>
      </div>`;
  }

  // ---------- run bar for generic bots ----------
  function renderBotBar() {
    const id = st.page; if (!SCHEMA[id] && id !== 'trend') return;
    const eng = app.engines[id], acc = app.account;
    const a = id === 'trend' ? { ok: !!app.trade?.trendReady() } : st.odds[id];
    const note = $('botNote'), start = $('botStart'), once = $('botOnce');
    const other = app.runningBot();
    note.className = 'action-note';
    let can = !!acc && app.tradingStatus === 'open' && !!a?.ok;
    if (!acc) { note.textContent = 'Live prices. Connect your Deriv account to run bots.'; can = false; }
    else if (acc.account_type === 'real' && !app.allowReal) { can = false; note.className = 'action-note warn'; note.innerHTML = 'You’re on a real account. <button type="button" class="btn ghost" data-allow-real>Allow real-money trades</button>'; }
    else if (app.tradingStatus !== 'open') { note.textContent = 'Connecting to your account…'; can = false; }
    else if (eng.running) note.textContent = eng.busy ? 'Trade open. Waiting for the result…' : id === 'scalp' ? 'Watching ticks for the next run…' : id === 'auto' ? `Scanning markets for ${app.pickThreshold()}%+ strength…` : id === 'speed' ? 'Waiting for a tick that matches the trigger…' : id === 'trend' ? 'Watching for a candle to close through a line…' : 'Running…';
    else if (id === 'trend' && !a.ok) note.textContent = 'Pricing… set your stake and duration in the Trade card.';
    else if (other && other !== id) { note.className = 'action-note warn'; note.textContent = `${botById(other).name} is running. One bot runs at a time.`; can = false; }
    else if (eng.stopReason) { note.className = 'action-note warn'; note.textContent = eng.stopReason; }
    else note.textContent = `${acc.account_type === 'demo' ? 'Demo' : 'Real'} · ${marketName(market.symbol)}`;
    start.textContent = eng.running ? 'Stop bot' : 'Start bot';
    start.classList.toggle('stop', eng.running); start.classList.toggle('primary', !eng.running);
    start.disabled = !eng.running && !can;
    once.disabled = eng.running || !can;
  }
  function run(auto) {
    const id = st.page, eng = app.engines[id];
    if (id === 'trend') { app.trade.startTrend(auto); setTimeout(renderAll, 50); return; }
    if (eng.running) { eng.stop(`${botById(id).name} stopped. Open trades still settle.`); return; }
    const other = app.runningBot();
    if (other) { app.toast?.('error', `Stop ${esc(botById(other).name)} first. One bot runs at a time.`); return; }
    eng.stopReason = ''; eng.resetMartingale();
    eng.log(`${botById(id).name} ${auto ? 'started' : 'placing one trade'} on ${marketName(market.symbol)}.`);
    if (auto) app.toast?.('info', `${esc(botById(id).name)} started.`);
    eng.start(botFor(id), riskFor(id), { auto }).finally(renderAll);
    renderAll();
  }
  $('botStart').addEventListener('click', () => run(true));
  $('botOnce').addEventListener('click', () => run(false));

  // ---------- leaderboard ----------
  function spark(txs, color) {
    const pts = txs.filter((t) => t.status === 'won' || t.status === 'lost').slice().reverse();
    if (pts.length < 2) return '<span class="spark-empty">–</span>';
    let c = 0; const ys = [0, ...pts.map((t) => (c += t.profit))];
    const lo = Math.min(...ys), hi = Math.max(...ys), W = 120, H = 34;
    const y = (v) => (hi === lo ? H / 2 : H - 3 - ((v - lo) / (hi - lo)) * (H - 6));
    const d = ys.map((v, i) => `${(i / (ys.length - 1)) * W},${y(v).toFixed(1)}`).join(' ');
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="zero"/><polyline points="${d}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
  }
  function renderBoard() {
    if (st.page !== 'board') return;
    const running = app.runningBot();
    const rows = BOTS.filter((b) => b.id !== 'board').map((b) => ({ b, s: botStats(b.id) })).sort((x, y) => Number(y.s.won + y.s.lost > 0) - Number(x.s.won + x.s.lost > 0) || y.s.pl - x.s.pl); // bots that have traded rank first
    const all = S.summarize(app.txs), tr = S.trackRecord(app.txs);
    $('board').innerHTML = `
      <div class="card-head"><h2 id="h-board">Leaderboard</h2><button type="button" class="btn ghost small" id="clearHist">Clear history</button></div>
      <div class="board-hero">
        <div><span>Total P/L</span><b class="${all.pl > 0 ? 'pos' : all.pl < 0 ? 'neg' : ''}">${signed(all.pl)}</b></div>
        <div><span>Trades</span><b>${all.won + all.lost}</b></div>
        <div><span>Win rate</span><b>${all.won + all.lost ? `${all.winRate.toFixed(1)}%` : '–'}</b></div>
        <div><span>Break-even</span><b>${tr ? `${(tr.breakEven * 100).toFixed(1)}%` : '–'}</b></div>
      </div>
      <ol class="board-list">${rows.map(({ b, s }, i) => {
        const n = s.won + s.lost;
        return `<li style="--bc:${b.color}">
          <span class="rank">${n ? i + 1 : '–'}</span>
          <span class="bot-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">${ICON[b.id]}</svg></span>
          <button type="button" class="b-go" data-goto="${b.id}" aria-label="Open ${esc(b.name)}"><span class="b-title">${esc(b.name)}${running === b.id ? ' <span class="pill on">Running</span>' : ''}</span><small>${n ? `${n} trades · ${s.winRate.toFixed(0)}% won${s.track ? ` (needs ${(s.track.breakEven * 100).toFixed(0)}%)` : ''}` : 'No trades yet'}</small></button>
          ${spark(s.txs, b.color)}
          <b class="b-pl ${s.pl > 0 ? 'pos' : s.pl < 0 ? 'neg' : ''}">${n ? signed(s.pl) : '–'}</b>
        </li>`;
      }).join('')}</ol>
      <p class="fine">Rankings this early are mostly luck: a bot needs a few hundred trades before its win rate means much. On synthetic indices every bot’s expected result is Deriv’s margin, so a lasting lead is rare.</p>`;
  }
  $('board').addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]'); if (g) { setPage(g.dataset.goto); return; }
    if (e.target.id === 'clearHist') {
      app.clearHistory();
      app.toast?.('info', 'Trade history cleared.');
    }
  });

  // ---------- render all ----------
  function renderAll() { renderBar(); renderHead(); renderBotBar(); renderBoard(); if (SCHEMA[st.page]) renderCard(); renderStage(); renderFit(); app.renderTradesList?.(); }
  app.renderBots = () => { app.renderSession?.(); renderBar(); renderHead(); renderBotBar(); renderBoard(); renderStage(); app.renderTradesList?.(); };
  const prevAccount = app.renderAccount;
  app.renderAccount = () => { prevAccount?.(); renderBotBar(); };

  let start = 'manual';
  try { start = localStorage.getItem(PAGE_KEY) || start; } catch { /* storage off */ }
  setPage(botById(start) ? start : 'manual');
}
