// Live ticks, last-digit statistics, volatility estimate and quote helpers (public socket, no auth).
import { lastDigit, digitCounts, perTickSigma, payoutRatio } from './strategies.js?v=4c9f8961d2';

export const MARKETS = [
  { symbol: 'R_10', name: 'Volatility 10' },
  { symbol: 'R_25', name: 'Volatility 25' },
  { symbol: 'R_50', name: 'Volatility 50' },
  { symbol: 'R_75', name: 'Volatility 75' },
  { symbol: 'R_100', name: 'Volatility 100' },
  { symbol: '1HZ10V', name: 'Volatility 10 (1s)' },
  { symbol: '1HZ15V', name: 'Volatility 15 (1s)' },
  { symbol: '1HZ25V', name: 'Volatility 25 (1s)' },
  { symbol: '1HZ30V', name: 'Volatility 30 (1s)' },
  { symbol: '1HZ50V', name: 'Volatility 50 (1s)' },
  { symbol: '1HZ75V', name: 'Volatility 75 (1s)' },
  { symbol: '1HZ90V', name: 'Volatility 90 (1s)' },
  { symbol: '1HZ100V', name: 'Volatility 100 (1s)' },
  { symbol: 'RDBULL', name: 'Bull Market' },
  { symbol: 'RDBEAR', name: 'Bear Market' },
];
/** Markets only the Jump Edge bot uses (kept out of the scanners, whose Rise/Fall signals would pick them). */
export const EXTRA_MARKETS = [{ symbol: 'JD100', name: 'Jump 100' }];
export const marketName = (sym) => [...MARKETS, ...EXTRA_MARKETS].find((m) => m.symbol === sym)?.name || sym;

const MAX_TICKS = 5000; // the most ticks_history returns in one call

export class Market {
  constructor(socket, symbol = null) {
    this.socket = socket;
    this.symbol = null;
    this.initial = symbol;
    this.pip = 2;
    this.quotes = [];
    this.epochs = [];
    this.digitsArr = [];
    this.listeners = new Set();
    this.sub = null;
    this.loading = false;
    this.error = null;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type) { for (const fn of this.listeners) fn(type, this); }

  async setSymbol(symbol) {
    if (symbol === this.symbol && this.sub) return;
    this.sub?.forget();
    this.sub = null;
    this.symbol = symbol;
    this.quotes = []; this.epochs = []; this.digitsArr = [];
    this.loading = true; this.error = null;
    this.emit('reset');
    try {
      const h = await this.socket.send({ ticks_history: symbol, end: 'latest', count: MAX_TICKS, style: 'ticks' });
      if (this.symbol !== symbol) return;
      this.pip = h.pip_size ?? this.pip;
      const prices = h.history?.prices || [];
      const times = h.history?.times || [];
      this.quotes = prices.map(Number);
      this.epochs = times.slice();
      this.digitsArr = this.quotes.map((q) => lastDigit(q, this.pip));
      this.emit('history');
      const sub = await this.socket.subscribe({ ticks: symbol }, (msg) => {
        if (msg.msg_type !== 'tick' || !msg.tick || msg.tick.symbol !== this.symbol) return;
        this._push(msg.tick);
      });
      if (this.symbol !== symbol) { sub.forget(); return; }
      this.sub = sub;
    } catch (e) {
      this.error = e;
      this.emit('error');
    } finally {
      this.loading = false;
    }
  }

  _push(tick) {
    if (tick.pip_size !== undefined) this.pip = tick.pip_size;
    if (this.epochs.length && tick.epoch <= this.epochs[this.epochs.length - 1]) return;
    const q = Number(tick.quote);
    this.quotes.push(q);
    this.epochs.push(tick.epoch);
    this.digitsArr.push(lastDigit(q, this.pip));
    if (this.quotes.length > MAX_TICKS) { this.quotes.shift(); this.epochs.shift(); this.digitsArr.shift(); }
    this.emit('tick');
  }

  /** [{epoch, quote}] for the chart; optional `since` epoch. */
  ticks(since = 0) {
    const out = [];
    for (let i = 0; i < this.quotes.length; i++) if (this.epochs[i] >= since) out.push({ epoch: this.epochs[i], quote: this.quotes[i] });
    return out;
  }
  stop() { this.sub?.forget(); this.sub = null; }
  get last() { return this.quotes[this.quotes.length - 1]; }
  get lastDigit() { return this.digitsArr[this.digitsArr.length - 1]; }
  digits() { return this.digitsArr; }
  freq(window) { return digitCounts(this.digitsArr, window); }
  sigma(n = 100) { return perTickSigma(this.quotes, n); }
  formatQuote(q = this.last) { return q === undefined ? '' : Number(q).toFixed(this.pip); }
}

/**
 * Price one contract on the public socket. Returns { ask, payout, R } or { error }.
 * Digit prices on these indices don't stream (they are constant), so we cache them briefly.
 */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const isRateLimit = (e) => e?.code === 'RateLimit' || /rate limit/i.test(e?.message || '');

export class Pricer {
  constructor(socket) {
    this.socket = socket;
    this.cache = new Map();
    this.ttl = 60_000;
    this.sent = [];
    this.blockedUntil = 0;
    this.perMin = globalThis.__mock ? Infinity : 50; // Deriv allows about 80 price requests a minute; keep well under it
    this.windowMs = 60_000;
    this.coolMs = 30_000;
  }
  key(p) { return JSON.stringify(p); }
  /** Wait for a free slot under the per-minute price limit (and out of any cool-down after Deriv refused). */
  async slot() {
    for (;;) {
      const now = Date.now();
      if (this.blockedUntil > now) { await wait(this.blockedUntil - now); continue; }
      this.sent = this.sent.filter((t) => now - t < this.windowMs);
      if (this.sent.length < this.perMin) { this.sent.push(now); return; }
      await wait(this.sent[0] + this.windowMs - now + 5);
    }
  }
  /** Send a price request through the limiter. If Deriv still says the limit was reached, cool down and retry. */
  async ask(params) {
    for (let tries = 0; ; tries++) {
      await this.slot();
      try {
        return await this.socket.send(params);
      } catch (e) {
        if (!isRateLimit(e) || tries >= 2) throw isRateLimit(e) ? Object.assign(new Error('Deriv’s price limit was reached. Prices pause for a minute, then carry on.'), { code: 'RateLimit' }) : e;
        this.blockedUntil = Date.now() + this.coolMs * (tries + 1);
      }
    }
  }
  async price({ symbol, contract_type, barrier, duration, unit = 't', stake, currency, ttl, selectedTick }) {
    const params = {
      proposal: 1, amount: Number(stake), basis: 'stake', contract_type, currency: currency || 'USD',
      duration, duration_unit: unit, underlying_symbol: symbol,
    };
    if (barrier !== null && barrier !== undefined && barrier !== '') params.barrier = String(barrier);
    if (selectedTick) params.selected_tick = Number(selectedTick); // High/Low Ticks: which of the 5 ticks
    const k = this.key(params);
    const isTouch = !contract_type.startsWith('DIGIT'); // path and price-level contracts move with spot
    const hit = this.cache.get(k);
    if (hit && Date.now() - hit.at < (ttl ?? (isTouch ? 7_000 : this.ttl))) return hit.value;
    try {
      const r = await this.ask(params);
      const value = { ask: r.proposal.ask_price, payout: r.proposal.payout, R: payoutRatio(r.proposal.payout, r.proposal.ask_price) };
      this.cache.set(k, { at: Date.now(), value });
      return value;
    } catch (e) {
      return { error: e.message, code: e.code };
    }
  }
  /** Multiplier quote: Deriv's commission for this stake and multiplier. */
  async priceMult({ symbol, contract_type, multiplier, stake, currency }) {
    const params = { proposal: 1, amount: Number(stake), basis: 'stake', contract_type, currency: currency || 'USD', multiplier: Number(multiplier), underlying_symbol: symbol };
    const k = this.key(params), hit = this.cache.get(k);
    if (hit && Date.now() - hit.at < this.ttl) return hit.value;
    try {
      const r = await this.ask(params);
      const value = { ask: r.proposal.ask_price, commission: Number(r.proposal.commission || 0) };
      this.cache.set(k, { at: Date.now(), value });
      return value;
    } catch (e) {
      return { error: e.message, code: e.code };
    }
  }
  /**
   * Accumulator band for a market and growth rate: { frac (of the previous tick), dp (decimals Deriv
   * rounds the distance to) }. It only changes if Deriv changes the contract, so it's kept for a day.
   */
  async accuBand(symbol, g) {
    const KEY = 'ticklab.accuBands.v1', k = `${symbol}:${g}`;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* storage off */ }
    if (saved[k] && Date.now() - saved[k].at < 86_400_000) return saved[k];
    try {
      const r = await this.ask({ proposal: 1, amount: 10, basis: 'stake', contract_type: 'ACCU', currency: 'USD', growth_rate: g, underlying_symbol: symbol });
      const d = r.proposal.contract_details || {};
      const frac = Number(d.tick_size_barrier);
      if (!(frac > 0)) return null;
      const v = { frac, dp: String(d.barrier_spot_distance ?? '').split('.')[1]?.length ?? 3, at: Date.now() };
      saved[k] = v;
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* storage off */ }
      return v;
    } catch { return null; }
  }
  /** Multipliers this market offers (e.g. [40, 100, 200, 300, 400]), or [] if none. Cached per market. */
  async multipliers(symbol) {
    const k = `mult:${symbol}`, hit = this.cache.get(k);
    if (hit) return hit.value;
    try {
      const r = await this.socket.send({ contracts_for: symbol });
      const up = (r.contracts_for?.available || []).find((a) => a.contract_type === 'MULTUP');
      const value = (up?.multiplier_range || []).map(Number);
      this.cache.set(k, { at: Date.now(), value });
      return value;
    } catch { return []; }
  }
  clear() { for (const k of [...this.cache.keys()]) if (!k.startsWith('mult:')) this.cache.delete(k); }
}

/** Several markets streaming at once (watch-all). The active one is shared with the chart. */
export class MarketHub {
  constructor(socket) {
    this.socket = socket;
    this.markets = new Map();
    this.listeners = new Set();
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get(symbol) {
    if (!this.markets.has(symbol)) {
      const m = new Market(this.socket);
      m.on((type) => { for (const fn of this.listeners) fn(type, m); });
      this.markets.set(symbol, m);
      m.setSymbol(symbol);
    }
    return this.markets.get(symbol);
  }
  /**
   * Set which symbols one owner (e.g. 'trend', 'scan') needs. The hub streams the union of every
   * owner's set, minus `exclude` (the chart's market, which already streams on its own: Deriv
   * refuses a second ticks subscription for the same symbol on one connection).
   */
  only(symbols, owner = 'default') {
    (this.wants ||= new Map()).set(owner, new Set(symbols));
    this.sync();
  }
  setExclude(symbol) { this.exclude = symbol; this.sync(); }
  sync() {
    const all = new Set();
    for (const s of (this.wants || new Map()).values()) for (const x of s) if (x !== this.exclude) all.add(x);
    for (const [sym, m] of this.markets) {
      if (!all.has(sym)) { m.stop(); this.markets.delete(sym); }
    }
    all.forEach((s) => this.get(s));
  }
}
