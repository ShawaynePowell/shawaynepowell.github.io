// Edge Engine: pure rules (no I/O). Which module trades, when it may switch, and the watchdogs that stop it.
// Every number here comes from research/EDGE-ENGINE-SPEC.md (edge hunter, Dec 4 2026); the section is noted next to it.
import * as S from './strategies.js?v=4c9f8961d2';
import { tickSdPips, tickPeakEdge } from './tickpeak.js?v=4c9f8961d2';

/** All tunable numbers in one place. Source: research/EDGE-ENGINE-SPEC.md (§ in the comments). */
export const EDGE_CONFIG = {
  cooldownMs: 60_000, // §2: at least 60 s between switches
  switchMargin: 0.01, // §2: a challenger must beat the current module by 1¢ per $1 (unless proven beats unproven)
  warmTicks: 100, // §2: 100 back-to-back ticks on the module's market before it may trade
  quoteMaxAgeMs: 30_000, // §2: payout quote no older than 30 s
  quoteTtlMs: 25_000, // a re-quote before the 30 s limit runs out
  pauseMs: 2000, // between trades (same as Jump Edge / Tick Peak)
  modules: {
    jump: {
      name: 'Jump tie', symbol: 'JD100', proven: true, color: '#4FD1C5',
      enter: 0.010, stay: 0.005, // §1a / §2
      ticks: 1, step: 1, // 1-tick contracts; JD100 ticks every second
      tieWindow: 600, cusumH: 4, p0Gap: 0.01, kellyFraction: 0.25, // §3a–c
      lossStakes: 25, profitStakes: 50, // §4 (jumpLimits)
      // §1a: demo record and backtests, per $100 staked
      record: { trades: 1188, won: 0.776, needs: 0.752, per100: 3.2, ci: 3.2 },
      backtest: 'Fresh ticks (run 4, 4,000 trades): +3.7 ±1.7 per $100. Today’s ticks (run 5): +3.1 ±2.4.',
    },
    peak: {
      name: 'Tick Peak', symbol: 'R_100', proven: false, color: '#F6AD55',
      enter: 0.002, stay: 0, // §1b / §2
      ticks: 5, step: 2, contracts: 10, // 5 ticks × High and Low; R_100 ticks every 2 s
      tieWindow: 3000, tieSigmas: 3, // §3a
      cusum: { mu0: -0.08, sigma: 0.26, h: 6 }, // §3b
      lossPerContract: 100, profitPerContract: 100, maxRounds: 1000, // §4: × the contract stake
      record: { trades: 80, per100: -4.3, ci: 6.7 }, // §1b: demo, 80 rounds
      backtest: 'History (in sample, 12,586 rounds): +0.65 ±0.46 per $100. Fresh (255 rounds): −0.01 ±3.27.',
    },
  },
};
export const MODULE_IDS = Object.keys(EDGE_CONFIG.modules);

/** The stake each module trades from the engine's one stake input: Jump trades it as is; Tick Peak buys 10 contracts of half of it (spec defaults $2 and $1). */
export function moduleStakes(stake) {
  const s = Number(stake) || 0;
  return { jump: S.round2(s), peak: S.round2(Math.max(0, Math.floor((s / 2) * 100 + 1e-9) / 100)) };
}

/** Run limits per module (§4). Jump: −25 / +50 stakes (or the user's take profit). Peak: ±100 × the contract stake, at most 1,000 rounds. */
export function moduleLimits(id, stake, tp = 0, cfg = EDGE_CONFIG) {
  const st = moduleStakes(stake), m = cfg.modules[id], own = Number(tp) > 0 ? S.round2(Number(tp)) : 0;
  if (id === 'jump') { const L = S.jumpLimits(st.jump, tp); return { maxLoss: L.maxLoss, takeProfit: L.takeProfit, maxRounds: 0, cost: st.jump }; }
  return { maxLoss: S.round2(st.peak * m.lossPerContract), takeProfit: own || S.round2(st.peak * m.profitPerContract), maxRounds: m.maxRounds, cost: S.round2(st.peak * m.contracts) };
}

const durTicks = (v) => { const m = /^(\d+)\s*t$/.exec(String(v || '')); return m ? +m[1] : null; };
/**
 * Which modules the account offers, from its own contracts_for (§1). `bySymbol` = { JD100: available[] | null, R_100: … }
 * (null = the request failed: unknown). A module is offered when every contract it buys is listed with a minimum length
 * no longer than its own (Jump 1 tick, Tick Peak 5 ticks).
 */
export function offerFrom(bySymbol, accountType = 'demo') {
  const kind = accountType === 'real' ? 'real' : 'demo';
  const check = (sym, types, ticks, what) => {
    const rows = bySymbol?.[sym];
    if (!Array.isArray(rows)) return { offered: null, reason: `Couldn’t read what your ${kind} account offers on ${sym}.` };
    for (const t of types) {
      const r = rows.filter((a) => a.contract_type === t);
      if (!r.length) return { offered: false, reason: `Not offered on this account: your ${kind} account has no ${what} on ${sym}.` };
      const mins = r.map((a) => durTicks(a.min_contract_duration)).filter((x) => x !== null);
      if (mins.length && Math.min(...mins) > ticks) return { offered: false, reason: `Not offered on this account: your ${kind} account allows ${what} on ${sym} only from ${Math.min(...mins)} ticks, and the edge needs ${ticks}.` };
    }
    return { offered: true, reason: '' };
  };
  return {
    jump: check('JD100', ['CALLE'], 1, '“Rise or equal”'),
    peak: check('R_100', ['TICKHIGH', 'TICKLOW'], 5, 'High/Low Ticks'),
  };
}

/**
 * §2 selector. modules = [{ id, offered, proven, ev, ready, why }] (`why` = the watchdog or warm-up that isn't green).
 * Returns { id | null, reason, switched }.
 */
export function selectModule({ modules, current = null, now = 0, lastSwitchAt = -Infinity, account = 'demo', testModules = false, cfg = EDGE_CONFIG }) {
  const th = (id) => cfg.modules[id] || { enter: Infinity, stay: Infinity };
  const allowed = (m) => m.proven || (testModules && account === 'demo');
  const eligible = (m) => m.offered === true && m.ready && allowed(m) && Number.isFinite(m.ev);
  const cooled = now - lastSwitchAt >= cfg.cooldownMs;
  const cur = modules.find((m) => m.id === current);
  const better = (a, b) => (a.proven !== b.proven ? (a.proven ? -1 : 1) : b.ev - a.ev);
  const entering = modules.filter((m) => eligible(m) && m.ev >= th(m.id).enter).sort(better);
  if (cur && eligible(cur) && cur.ev >= th(cur.id).stay) {
    const ch = entering.find((m) => m.id !== cur.id && ((m.proven && !cur.proven) || m.ev >= cur.ev + cfg.switchMargin));
    if (ch && cooled) return { id: ch.id, reason: `${cfg.modules[ch.id].name} ${ch.proven && !cur.proven ? 'is proven' : 'has the bigger edge'}: switching from ${cfg.modules[cur.id].name}.`, switched: true };
    return { id: cur.id, reason: `${cfg.modules[cur.id].name}: edge ${cents(cur.ev)} per $1.`, switched: false };
  }
  const best = entering[0];
  if (best) {
    if (best.id !== current && current && !cooled) return { id: null, reason: `Cooling down: ${cfg.modules[best.id].name} is next, after ${Math.ceil((cfg.cooldownMs - (now - lastSwitchAt)) / 1000)} s (no switch within ${cfg.cooldownMs / 1000} s of the last).`, switched: false };
    return { id: best.id, reason: `${cfg.modules[best.id].name}: edge ${cents(best.ev)} per $1.`, switched: !!current && best.id !== current };
  }
  return { id: null, reason: idleReason(modules, { account, testModules, cfg }), switched: false };
}
const cents = (ev) => `${ev >= 0 ? '+' : '−'}${Math.abs(ev * 100).toFixed(2)}¢`;

/** The most specific reason nothing can trade (§2.5): watchdog, then edge, then unproven, then not offered. */
function idleReason(modules, { account, testModules, cfg }) {
  const name = (m) => cfg.modules[m.id]?.name || m.id;
  const parts = [];
  for (const m of modules) {
    if (m.offered === false) parts.push(`${name(m)} is not offered on this account`);
    else if (!m.proven && account !== 'demo') parts.push(`${name(m)} is unproven, and unproven modules don’t trade on a real account`);
    else if (!m.proven && !testModules) parts.push(`${name(m)} is unproven; test mode is off`);
    else if (m.offered !== true) parts.push(`${name(m)}: checking what this account offers`);
    else if (!m.ready) parts.push(`${name(m)}: ${m.why && !/^warming/.test(m.why) ? `watchdog stopped: ${m.why}` : m.why || 'warming up'}`);
    else if (!Number.isFinite(m.ev)) parts.push(`${name(m)}: pricing`);
    else parts.push(`${name(m)}: edge below threshold (${cents(m.ev)} per $1, needs ${cents(cfg.modules[m.id].enter)})`);
  }
  const anyProven = modules.some((m) => m.proven && m.offered !== false);
  return `${anyProven || (testModules && account === 'demo') ? 'Scanning — no edge right now' : 'Scanning — no proven edge on this account'}: ${parts.join('; ')}.`;
}

/** Warm (§2): the last `n` ticks came back to back (no gap bigger than 1.5 × the tick step), so the meters see real data. */
export function isWarm(epochs, step, n = EDGE_CONFIG.warmTicks) {
  if (!epochs || epochs.length < n) return false;
  const e = epochs.slice(-n);
  for (let i = 1; i < e.length; i++) if (e[i] - e[i - 1] > step * 1.5 || e[i] <= e[i - 1]) return false;
  return true;
}

/** §3b Tick Peak drift alarm: Gaussian CUSUM on each round's return per $1. Stops once S > h. */
export function meanDrift(returns, { mu1, mu0 = -0.08, sigma = 0.26, h = 6 }) {
  if (!(mu1 > mu0) || !(sigma > 0)) return { s: 0, stop: false, n: 0, at: -1 };
  const k = (mu1 - mu0) / (sigma * sigma), mid = (mu0 + mu1) / 2;
  let s = 0, at = -1, n = 0;
  for (const x of returns || []) { n++; s = Math.max(0, s + k * (mid - x)); if (at < 0 && s > h) at = n; }
  return { s, stop: at >= 0, n, at };
}

/** §3a Tick Peak tie sanity meter: stop when the observed tie share is more than `sigmas` standard errors below the model's. */
export function peakTieCheck({ tie, n, price, pip = 0.01, vol = 1, secs = 2, sigmas = 3 }) {
  const m = S.tieProb(tickSdPips({ price, vol, secs, pip }));
  const se = n > 0 ? Math.sqrt(m * (1 - m) / n) : 1;
  return { model: m, se, low: m - sigmas * se, below: n >= 100 && tie < m - sigmas * se };
}

/** §3 tie rule: a High/Low Ticks contract whose chosen tick tied for the high (or low) but settled as a loss. */
export function tiedLoss({ contractType, selectedTick, ticks, status }) {
  if (status !== 'lost' || !Array.isArray(ticks) || ticks.length < 5 || !(selectedTick >= 1 && selectedTick <= ticks.length)) return false;
  const q = ticks.slice(0, 5).map(Number), mine = q[selectedTick - 1];
  const ext = contractType === 'TICKLOW' ? Math.min(...q) : Math.max(...q);
  return mine === ext;
}

/** Jump's model numbers at a price and payout (§1a). */
export function jumpEdge(price, R) { return S.tieEdge({ price, R, vol: 1, secs: 1, pip: 0.01 }); }
/** Tick Peak's model numbers at a price and payout table (§1b). */
export function peakEdge(price, payouts) { return tickPeakEdge({ sd: tickSdPips({ price, vol: 1, secs: 2, pip: 0.01 }), k: 'all', payouts }); }
/** Price where Tick Peak's edge reaches zero (bisection). */
export function peakBreakEven(payouts) {
  let lo = 50, hi = 5000;
  for (let i = 0; i < 60; i++) { const mid = Math.sqrt(lo * hi), e = peakEdge(mid, payouts); if (e && e.ev > 0) lo = mid; else hi = mid; }
  return lo;
}

/** Which module a trade belongs to, from its contract type. */
export const moduleOf = (tx) => (tx.type === 'CALLE' || tx.type === 'PUTE' ? 'jump' : tx.type === 'TICKHIGH' || tx.type === 'TICKLOW' ? 'peak' : null);

/** This app's own record per module (settled trades of one bot): trades, wins, P/L, staked and return per $100 with its 95% interval. */
export function moduleRecord(txs, id) {
  const mine = (txs || []).filter((t) => moduleOf(t) === id && (t.status === 'won' || t.status === 'lost'));
  // a round of Tick Peak is one batch; Jump is one contract a trade
  const groups = new Map();
  for (const t of mine) { const k = id === 'peak' ? `${t.batch}:${+t.time}` : t.contractId; const g = groups.get(k) || { pl: 0, staked: 0, won: 0 }; g.pl += t.profit; g.staked += t.buyPrice; g.won += t.status === 'won' ? 1 : 0; groups.set(k, g); }
  const rs = [...groups.values()].filter((g) => g.staked > 0).map((g) => g.pl / g.staked);
  const n = rs.length, pl = S.round2(mine.reduce((a, t) => a + t.profit, 0)), staked = S.round2(mine.reduce((a, t) => a + t.buyPrice, 0));
  const mean = n ? rs.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, contracts: mine.length, won: mine.filter((t) => t.status === 'won').length, pl, staked, per100: staked ? (pl / staked) * 100 : 0, ci: n > 1 ? 1.96 * (sd / Math.sqrt(n)) * 100 : null };
}

/** Radar drawing inputs for a module: glow 0..1 from its edge, sector 0..1 from how far the price is below break-even. */
export function radarShape({ ev, price, breakEven, id, cfg = EDGE_CONFIG }) {
  const scale = id === 'jump' ? 0.07 : 0.02; // edge that fills the glow (Jump ≈ 6.6¢ at 28.6; Peak ≈ 1.9¢ at 350)
  const glow = Number.isFinite(ev) ? Math.max(0, Math.min(1, ev / scale)) : 0;
  const room = price > 0 && breakEven > 0 ? Math.max(0, Math.min(1, 1 - price / breakEven)) : 0;
  const live = Number.isFinite(ev) && ev >= (cfg.modules[id]?.stay ?? 0);
  return { glow, room, live };
}
