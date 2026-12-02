// Fake Deriv API for tests and screenshots. Injected with page.addInitScript before the app loads.
// Shapes follow developers.deriv.com/schemas (new API): underlying_symbol, OTP URLs, string money in POC.
(() => {
  const cfg = Object.assign({ tickMs: 250, settleMs: 500, timeScale: 0.01, goodToken: 'pat_good', appId: '12345' }, window.__mockConfig || {});
  const ACCOUNTS = [
    { account_id: 'ROT90001234', balance: 10000, currency: 'USD', group: 'row', status: 'active', account_type: 'demo' },
    { account_id: 'ROT10005678', balance: 250.5, currency: 'USD', group: 'row', status: 'active', account_type: 'real' },
  ];
  const balances = Object.fromEntries(ACCOUNTS.map((a) => [a.account_id, a.balance]));
  const usedOtps = new Set();
  const state = { sent: [], restCalls: [], sockets: [] };
  window.__mock = state;

  // ---------- deterministic market ----------
  let seed = 42;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const PIP = 2, SIGMA = 0.09;
  const pipOf = (sym) => (/^RD/.test(sym) ? 4 : PIP);
  const roundTo = (v, pip) => Math.round(v * 10 ** pip) / 10 ** pip;
  const markets = {};
  function series(sym) {
    if (!markets[sym]) {
      const pip = pipOf(sym);
      let p = pip === 4 ? 1110.2662 : 372.81, epoch = Math.floor(Date.now() / 1000) - 5000 * 2;
      const prices = [], times = [];
      for (let i = 0; i < 5000; i++) { p = roundTo(p + gauss() * SIGMA, pip); prices.push(p); times.push(epoch += 2); }
      markets[sym] = { prices, times };
    }
    return markets[sym];
  }
  function nextTick(sym) {
    const m = series(sym);
    const p = roundTo(m.prices[m.prices.length - 1] + gauss() * SIGMA, pipOf(sym));
    m.prices.push(p); m.times.push(Math.max(m.times[m.times.length - 1] + 1, Math.floor(Date.now() / 1000)));
    if (m.prices.length > 2000) { m.prices.shift(); m.times.shift(); }
    return { quote: p, epoch: m.times[m.times.length - 1] };
  }
  const lastDigit = (q) => Number(q.toFixed(PIP).slice(-1));
  const floor2 = (x) => Math.floor(x * 100 + 1e-9) / 100;

  const phi = (z) => 0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z ** 3)));
  const durTicks = (p) => (p.duration_unit === 't' ? p.duration : p.duration * (p.duration_unit === 'm' ? 60 : 1) / 2);
  function winProb(t, barrier, p = {}) {
    if (['HIGHER', 'LOWER', 'CALL', 'PUT'].includes(t)) {
      const rel = barrier === undefined || barrier === null ? 0 : Number(barrier);
      const z = rel / (SIGMA * Math.sqrt(Math.max(1, durTicks(p))));
      const up = 1 - phi(z);
      return Math.min(0.97, Math.max(0.03, t === 'HIGHER' || t === 'CALL' ? up : 1 - up));
    }
    const b = Number(barrier);
    const n = { DIGITEVEN: 5, DIGITODD: 5, DIGITOVER: 9 - b, DIGITUNDER: b, DIGITDIFF: 9, DIGITMATCH: 1 }[t];
    if (n !== undefined) return n / 10;
    // Fitted to live R_100 quotes: ±1.6σ → R ≈ 2.76, ±5.3σ → R ≈ 24.8 (implied odds include margin).
    const off = Math.abs(Number(barrier));
    const pt = Math.min(0.95, Math.max(0.02, 0.93 * Math.exp(-0.594 * off / SIGMA)));
    return t === 'ONETOUCH' ? pt : Math.min(0.97, 1 - pt + 0.06);
  }
  function validate(p) {
    if (!p.underlying_symbol) return { code: 'InputValidationFailed', message: 'Missing required parameter underlying_symbol' };
    if (p.symbol) return { code: 'InputValidationFailed', message: 'Unknown parameter symbol' };
    if ((p.contract_type === 'ONETOUCH' || p.contract_type === 'NOTOUCH') && (p.duration < 5 || p.duration > 10)) {
      return { code: 'ContractBuyValidationError', message: 'Number of ticks must be between 5 and 10.' };
    }
    if (['HIGHER', 'LOWER'].includes(p.contract_type) && p.duration_unit === 't' && (p.duration < 5 || p.duration > 10)) {
      return { code: 'ContractBuyValidationError', message: 'Number of ticks must be between 5 and 10.' };
    }
    if (p.duration_unit === 's' && p.duration < 15) return { code: 'ContractBuyValidationError', message: 'Trading is not offered for this duration.' };
    if (['CALL', 'PUT'].includes(p.contract_type) && p.barrier) return { code: 'ContractBuyValidationError', message: 'Invalid barrier.' };
    if (p.amount < 0.35) return { code: 'ContractBuyValidationError', message: 'Stake must be at least 0.35.' };
    if (p.contract_type === 'DIGITOVER' && Number(p.barrier) > 8) return { code: 'ContractBuyValidationError', message: 'Barrier must be between 0 and 8.' };
    return null;
  }
  function payoutFor(p) {
    const prob = winProb(p.contract_type, p.barrier, p);
    const isDigit = p.contract_type.startsWith('DIGIT');
    const keep = isDigit ? 0.9864 - (p.contract_type === 'DIGITEVEN' || p.contract_type === 'DIGITODD' ? 0.01 : 0) : ['HIGHER', 'LOWER', 'CALL', 'PUT'].includes(p.contract_type) ? 0.95 : 1;
    return floor2(p.amount * keep / prob);
  }

  // ---------- fetch ----------
  const realFetch = window.fetch.bind(window);
  const jres = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const direct = url.host === 'api.derivws.com';
    if (!direct && !url.pathname.startsWith('/api/')) return realFetch(input, init);
    if (direct) url.pathname = `/api${url.pathname}`; // same routes either way
    const h = new Headers(init.headers || {});
    const method = (init.method || 'GET').toUpperCase();
    state.restCalls.push({ path: url.pathname, method, appId: h.get('Deriv-App-ID'), hasAuth: !!h.get('Authorization') });
    await new Promise((r) => setTimeout(r, 60));
    const meta = { endpoint: url.pathname.replace('/api', ''), method, timing: 12 };
    if (!h.get('Deriv-App-ID')) return jres(401, { errors: [{ status: 401, code: 'Unauthorized', message: 'Deriv-App-ID header is required for PAT tokens' }], meta });
    if (h.get('Authorization') !== `Bearer ${cfg.goodToken}`) return jres(401, { errors: [{ status: 401, code: 'InvalidToken', message: 'The token is invalid or has expired.' }], meta });
    if (method === 'GET' && url.pathname === '/api/trading/v1/options/accounts') {
      return jres(200, { data: ACCOUNTS.map((a) => ({ ...a, balance: balances[a.account_id] })), meta });
    }
    const m = url.pathname.match(/^\/api\/trading\/v1\/options\/accounts\/([^/]+)\/otp$/);
    if (method === 'POST' && m) {
      const acc = ACCOUNTS.find((a) => a.account_id === m[1]);
      if (!acc) return jres(404, { errors: [{ status: 404, code: 'NotFound', message: 'Account not found' }], meta });
      const otp = `otp${Math.random().toString(36).slice(2, 10)}`;
      return jres(200, { data: { url: `wss://api.derivws.com/trading/v1/options/ws/${acc.account_type}?otp=${otp}&acc=${acc.account_id}` }, meta });
    }
    return jres(404, { errors: [{ status: 404, code: 'NotFound', message: 'Not found' }], meta });
  };

  // ---------- WebSocket ----------
  let contractSeq = 250000000;
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0; this.timers = new Set();
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      state.sockets.push(this);
      const u = new URL(url);
      this.kind = u.pathname.endsWith('/public') ? 'public' : 'trading';
      if (this.kind === 'trading') {
        const otp = u.searchParams.get('otp');
        this.account = u.searchParams.get('acc');
        if (!otp || usedOtps.has(otp)) { setTimeout(() => this._close(4001), 20); return; }
        usedOtps.add(otp);
      }
      setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 30);
    }
    _emit(obj) { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(obj) }); }
    _later(fn, ms) { const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms); this.timers.add(t); return t; }
    _every(fn, ms) { const t = setInterval(fn, ms); this.timers.add(t); return t; }
    _close(code = 1000) {
      this.readyState = 3;
      for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
      this.onclose?.({ code });
    }
    close() { this._close(1000); }
    dropForTest() { this._close(1006); }
    send(raw) {
      const req = JSON.parse(raw);
      state.sent.push({ kind: this.kind, req });
      const echo = { echo_req: req, req_id: req.req_id };
      const err = (msg_type, e) => this._emit({ ...echo, msg_type, error: e });
      if (req.ping) return this._later(() => this._emit({ ...echo, msg_type: 'ping', ping: 'pong' }), 5);
      if (req.forget) return this._later(() => this._emit({ ...echo, msg_type: 'forget', forget: 1 }), 5);
      if (req.ticks_history) {
        const m = series(req.ticks_history);
        const n = Math.min(req.count || 1000, m.prices.length);
        return this._later(() => this._emit({ ...echo, msg_type: 'history', pip_size: pipOf(req.ticks_history), history: { prices: m.prices.slice(-n), times: m.times.slice(-n) } }), 20);
      }
      if (req.ticks) {
        const sym = req.ticks;
        const subId = `tick-${Math.random().toString(36).slice(2)}`;
        this._every(() => {
          const t = nextTick(sym);
          this._emit({ ...echo, msg_type: 'tick', subscription: { id: subId }, tick: { ask: t.quote + 0.05, bid: t.quote - 0.05, epoch: t.epoch, id: subId, pip_size: pipOf(sym), quote: t.quote, symbol: sym } });
        }, cfg.tickMs);
        return;
      }
      if (req.proposal) {
        const v = validate(req);
        if (v) return this._later(() => err('proposal', v), 10);
        const payout = payoutFor(req);
        const m = series(req.underlying_symbol);
        return this._later(() => this._emit({
          ...echo, msg_type: 'proposal',
          proposal: { ask_price: req.amount, date_start: m.times[m.times.length - 1], id: `prop-${Math.random().toString(36).slice(2)}`, longcode: `Mock ${req.contract_type}`, payout, spot: m.prices[m.prices.length - 1], spot_time: m.times[m.times.length - 1], validation_params: { stake: { min: '0.35' }, payout: { max: '1000.00' } } },
        }), 15);
      }
      if (this.kind !== 'trading') {
        return this._later(() => err(Object.keys(req)[0], { code: 'AuthorizationRequired', message: 'Please log in.' }), 5);
      }
      if (req.balance) {
        const subId = `bal-${Math.random().toString(36).slice(2)}`;
        this.balanceEcho = { ...echo, subId };
        return this._later(() => this._emit({ ...echo, msg_type: 'balance', subscription: { id: subId }, balance: { balance: balances[this.account], currency: 'USD', id: subId, loginid: this.account } }), 10);
      }
      if (req.buy) {
        const p = req.parameters;
        if (!p) return this._later(() => err('buy', { code: 'InputValidationFailed', message: 'Use parameters in mock' }), 5);
        const v = validate(p);
        if (v) return this._later(() => err('buy', v), 10);
        if (balances[this.account] < p.amount) return this._later(() => err('buy', { code: 'InsufficientBalance', message: 'Your account balance is insufficient for this purchase.' }), 10);
        const payout = payoutFor(p);
        const id = ++contractSeq;
        const m = series(p.underlying_symbol);
        balances[this.account] = Math.round((balances[this.account] - p.amount) * 100) / 100;
        const c = { id, p, payout, buy: p.amount, start: m.times[m.times.length - 1], entry: m.prices[m.prices.length - 1] };
        c.hl = ['HIGHER', 'LOWER', 'CALL', 'PUT'].includes(p.contract_type);
        if (c.hl) {
          c.barrierAbs = roundTo(c.entry + Number(p.barrier || 0), pipOf(p.underlying_symbol));
          c.expiry = c.start + Math.max(1, Math.round(durTicks(p) * 2 * cfg.timeScale)); // matches when the mock settles
        }
        (this.contracts ||= new Map()).set(id, c);
        this._pushBalance();
        return this._later(() => this._emit({ ...echo, msg_type: 'buy', buy: { balance_after: balances[this.account], buy_price: p.amount, contract_id: id, longcode: `Mock ${p.contract_type}`, payout, purchase_time: c.start, shortcode: `${p.contract_type}_${p.underlying_symbol}_${payout}`, start_time: c.start, transaction_id: id + 1000 } }), 25);
      }
      if (req.sell) {
        const c = this.contracts?.get(req.sell);
        if (!c || c.done) return this._later(() => err('sell', { code: 'InvalidSellContractProposal', message: 'This contract has already been sold or settled.' }), 5);
        const bid = this._bid(c);
        c.done = true; c.sold = true; c.won = bid > c.buy; c.exit = this._spot(c); c.bid = bid;
        balances[this.account] = Math.round((balances[this.account] + bid) * 100) / 100; this._pushBalance();
        c.onSold?.();
        return this._later(() => this._emit({ ...echo, msg_type: 'sell', sell: { balance_after: balances[this.account], contract_id: c.id, reference_id: c.id + 1000, sold_for: bid, transaction_id: c.id + 2000 } }), 15);
      }
      if (req.proposal_open_contract) {
        const c = this.contracts?.get(req.contract_id);
        if (!c) return this._later(() => err('proposal_open_contract', { code: 'ContractNotFound', message: 'Contract not found' }), 5);
        const subId = `poc-${req.contract_id}`;
        const send = (sold) => this._emit({ ...echo, msg_type: 'proposal_open_contract', ...(req.subscribe ? { subscription: { id: subId } } : {}), proposal_open_contract: this._poc(c, sold) });
        this._later(() => send(!!c.done), 10);
        if (!req.subscribe || c.done) return;
        if (c.hl) {
          const iv = this._every(() => { if (!c.done) send(false); }, cfg.tickMs);
          c.onSold = () => { clearInterval(iv); this._later(() => send(true), 10); };
          const ms = Math.max(300, durTicks(c.p) * 2000 * cfg.timeScale);
          this._later(() => { if (!c.done) { clearInterval(iv); this._settle(c); send(true); } }, ms);
        } else this._later(() => { this._settle(c); send(true); }, cfg.settleMs);
        return;
      }
      return this._later(() => err(Object.keys(req)[0], { code: 'UnknownMethod', message: 'no recognized method in request' }), 5);
    }
    _spot(c) { const m = series(c.p.underlying_symbol); return m.prices[m.prices.length - 1]; }
    _itm(c) {
      if (cfg.itm !== undefined) return cfg.itm; // tests can force the outcome
      const s = this._spot(c), t = c.p.contract_type;
      return t === 'HIGHER' || t === 'CALL' ? s > c.barrierAbs : s < c.barrierAbs;
    }
    _bid(c) { return Math.round((this._itm(c) ? c.payout * 0.82 : c.payout * 0.12) * 100) / 100; }
    _settle(c) {
      if (c.done) return;
      const m = series(c.p.underlying_symbol);
      const exit = m.prices[m.prices.length - 1];
      let won;
      if (c.hl) won = this._itm(c);
      else if (c.p.contract_type === 'ONETOUCH') won = String(c.p.barrier).startsWith('+'); // deterministic for tests
      else {
        const d = lastDigit(exit), b = Number(c.p.barrier);
        won = { DIGITEVEN: d % 2 === 0, DIGITODD: d % 2 === 1, DIGITOVER: d > b, DIGITUNDER: d < b, DIGITDIFF: d !== b, DIGITMATCH: d === b }[c.p.contract_type];
      }
      c.done = true; c.won = won; c.exit = exit;
      if (won) { balances[this.account] = Math.round((balances[this.account] + c.payout) * 100) / 100; this._pushBalance(); }
    }
    _poc(c, sold) {
      if (c.hl) {
        const bid = sold ? (c.sold ? c.bid : c.won ? c.payout : 0) : this._bid(c);
        const spot = sold ? c.exit : this._spot(c);
        return {
          contract_id: c.id, contract_type: c.p.contract_type, currency: 'USD', underlying_symbol: c.p.underlying_symbol,
          buy_price: c.buy.toFixed(2), payout: c.payout.toFixed(2), bid_price: bid.toFixed(2), profit: (bid - c.buy).toFixed(2),
          entry_spot: String(c.entry), entry_spot_time: c.start, exit_spot: sold ? String(spot) : null, exit_spot_time: sold ? c.expiry : null,
          current_spot: String(spot), current_spot_time: series(c.p.underlying_symbol).times.at(-1), barrier: String(c.barrierAbs), date_start: c.start, date_expiry: c.expiry, purchase_time: c.start,
          is_sold: sold ? 1 : 0, is_expired: sold && !c.sold ? 1 : 0, is_valid_to_sell: sold ? 0 : 1,
          status: sold ? (c.sold ? 'sold' : c.won ? 'won' : 'lost') : 'open', sell_price: sold ? bid.toFixed(2) : null,
          ...(c.p.duration_unit === 't' ? { tick_count: c.p.duration } : {}),
          shortcode: `${c.p.contract_type}_${c.p.underlying_symbol}`, longcode: `Mock ${c.p.contract_type}`,
        };
      }
      const profit = sold ? (c.won ? c.payout - c.buy : -c.buy) : 0;
      return {
        contract_id: c.id, contract_type: c.p.contract_type, currency: 'USD', underlying_symbol: c.p.underlying_symbol,
        buy_price: c.buy.toFixed(2), payout: c.payout.toFixed(2), bid_price: sold ? (c.won ? c.payout : 0).toFixed(2) : (c.buy * 0.9).toFixed(2),
        profit: profit.toFixed(2), entry_spot: c.entry.toFixed(2), entry_spot_time: c.start,
        exit_spot: sold ? c.exit.toFixed(2) : null, exit_spot_time: sold ? c.start + 10 : null,
        current_spot: (sold ? c.exit : c.entry).toFixed(2), barrier: c.p.barrier ?? null,
        is_sold: sold ? 1 : 0, is_expired: sold ? 1 : 0, status: sold ? (c.won ? 'won' : 'lost') : 'open',
        sell_price: sold ? (c.won ? c.payout : 0).toFixed(2) : null, date_start: c.start, purchase_time: c.start,
        tick_count: c.p.duration, shortcode: `${c.p.contract_type}_${c.p.underlying_symbol}`, longcode: `Mock ${c.p.contract_type}`,
      };
    }
    _pushBalance() {
      const b = this.balanceEcho;
      if (b) this._later(() => this._emit({ echo_req: b.echo_req, req_id: b.req_id, msg_type: 'balance', subscription: { id: b.subId }, balance: { balance: balances[this.account], currency: 'USD', id: b.subId, loginid: this.account } }), 5);
    }
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
  window.WebSocket = FakeWS;
})();
