// Edge Engine: runs every known edge in one place (spec: research/EDGE-ENGINE-SPEC.md). It checks which modules the
// account offers (once per connection, read-only contracts_for on the account's own trading socket), prices and
// watches each one, lets the pure selector (edgeengine.js) pick, and trades only the picked module with a fresh
// positive edge. With nothing to trade it idles and says why. Fixed stake, never martingale.
import * as S from './strategies.js?v=4c9f8961d2';
import { assess } from './engine.js?v=4c9f8961d2';
import { marketName } from './market.js?v=4c9f8961d2';
import {
  EDGE_CONFIG as CFG, MODULE_IDS, selectModule, offerFrom, isWarm, meanDrift, peakTieCheck, tiedLoss, moduleStakes,
  moduleLimits, moduleOf, moduleRecord, radarShape, peakBreakEven,
} from './edgeengine.js?v=4c9f8961d2';
import { EdgeRadar } from './edgeradar.js?v=4c9f8961d2';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const c1 = (ev) => `${ev >= 0 ? '+' : '−'}${Math.abs(ev * 100).toFixed(2)}¢`; // per $1
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function initEdge(app, { cfg, onChange }) {
  const { market, pricer } = app;
  const eng = () => app.engines.engine;
  const mk = (sym) => (sym === market.symbol ? market : app.hub.get(sym));
  const st = {
    offers: new WeakMap(), // trading socket → { account, offer } (once per connection)
    offer: null, offerBusy: null,
    a: {}, // id → last assessment (+ watchdog state)
    pick: { id: null, reason: 'Press Start to scan.' },
    current: null, lastSwitchAt: -Infinity,
    stopped: {}, // id → reason (watchdog stops, kept for the run)
    since: 0, rounds: { jump: 0, peak: 0 }, trades: 0,
    risk: null, scanning: false, onPage: false, ticks: new Map(), // poc tick streams
  };

  // ---------- what the account offers (contracts_for on its own trading socket, read-only, cached per connection) ----------
  function accountType() { return app.account?.account_type === 'real' ? 'real' : 'demo'; }
  async function detectOffer() {
    const sock = app.tradingStatus === 'open' ? app.trading : null;
    if (!sock) { st.offer = null; return null; }
    const have = st.offers.get(sock);
    if (have && have.account === app.account?.account_id) { st.offer = have.offer; return st.offer; }
    if (st.offerBusy) return st.offerBusy;
    st.offerBusy = (async () => {
      const rows = {};
      for (const sym of ['JD100', 'R_100']) {
        try { rows[sym] = (await sock.send({ contracts_for: sym })).contracts_for?.available || []; } catch { rows[sym] = null; }
      }
      const offer = offerFrom(rows, accountType());
      const known = Object.values(rows).every(Array.isArray);
      if (known) st.offers.set(sock, { account: app.account?.account_id, offer });
      st.offer = offer;
      return offer;
    })().finally(() => { st.offerBusy = null; });
    return st.offerBusy;
  }

  // ---------- pricing and watchdogs per module ----------
  const currency = () => app.account?.currency || 'USD';
  async function assessJump(stake) {
    const m = mk('JD100');
    const base = { kind: 'tie', symbol: 'JD100', stake, ticks: 1, minEdge: -Infinity, ttl: CFG.quoteTtlMs };
    // §1a: the side with the higher live payout; equal → Rise or equal
    const [up, dn] = await Promise.all(['CALLE', 'PUTE'].map((ct) => assess({ bot: { ...base, contract_type: ct }, risk: {}, pricer, market: m, currency: currency() })));
    const pickDn = dn.tie && up.tie ? dn.R > up.R + 1e-9 : !up.tie && dn.tie;
    const a = pickDn ? dn : up;
    return { ...a, contract_type: pickDn ? 'PUTE' : 'CALLE' };
  }
  async function assessPeak(stake) {
    const m = mk('R_100');
    return assess({ bot: { kind: 'peak', symbol: 'R_100', sides: ['TICKHIGH', 'TICKLOW'], ticks: [1, 2, 3, 4, 5], stake, minEdge: -Infinity, ttl: CFG.quoteTtlMs }, risk: {}, pricer, market: m, currency: currency() });
  }
  /** This run's settled trades of one module, oldest first. */
  const runTxs = (id) => app.txs.filter((t) => t.bot === 'engine' && moduleOf(t) === id && +t.time >= st.since && (t.status === 'won' || t.status === 'lost')).reverse();
  function watch(id, a) {
    const m = mk(CFG.modules[id].symbol), mc = CFG.modules[id], w = { warm: isWarm(m.epochs, mc.step), why: '' };
    const n = mc.tieWindow + 1;
    w.obs = S.observedTies(m.quotes.slice(-n), m.pip ?? 2, m.epochs.slice(-n), mc.step);
    if (id === 'jump' && a.tie) {
      w.tie = S.tieCheck({ tie: w.obs.tie, n: w.obs.n, R: a.R });
      const res = eng().running ? runTxs('jump').map((t) => t.status === 'won') : [];
      w.drift = S.cusumDrift(res, { p1: a.winP, p0: 1 / a.R - mc.p0Gap, h: mc.cusumH }); w.h = mc.cusumH;
      w.kelly = S.kellyStake({ p: a.winP, R: a.R, balance: Number(app.balance), fraction: mc.kellyFraction });
      if (w.tie.below) w.why = `tie meter: only ${pct(w.obs.tie, 0)} of the last ${w.obs.n} Jump 100 ticks didn’t move, so “or equal” would win about ${pct(w.tie.p)} against ${pct(w.tie.needs)} needed`;
      else if (w.drift.stop) w.why = `drift alarm: this run won ${res.filter(Boolean).length} of ${res.length}, which looks more like a losing win rate than the expected ${pct(a.winP)}`;
    }
    if (id === 'peak' && a.peak) {
      w.tie = peakTieCheck({ tie: w.obs.tie, n: w.obs.n, price: a.price, pip: 10 ** -(m.pip ?? 2), sigmas: mc.tieSigmas });
      // one return per round (all 10 contracts of a batch together), per $1 staked
      const rounds = new Map();
      for (const t of eng().running ? runTxs('peak') : []) { const r = rounds.get(t.batch) || { pl: 0, st: 0 }; r.pl += t.profit; r.st += t.buyPrice; rounds.set(t.batch, r); }
      const xs = [...rounds.values()].map((r) => r.pl / r.st);
      w.drift = meanDrift(xs, { mu1: Math.max(a.ev, mc.cusum.mu0 + 1e-6), ...mc.cusum }); w.h = mc.cusum.h;
      if (w.tie.below) w.why = `tie meter: only ${pct(w.obs.tie, 2)} of the last ${w.obs.n} Volatility 100 ticks didn’t move, below the model’s ${pct(w.tie.model, 2)} by more than ${mc.tieSigmas} standard errors`;
      else if (w.drift.stop) w.why = `drift alarm: ${xs.length} rounds returned ${c1(xs.reduce((s, x) => s + x, 0) / xs.length)} per $1 on average, far below the model’s ${c1(a.ev)}`;
    }
    return w;
  }

  /** Price and check every module, then let the selector decide. */
  async function scan() {
    if (st.scanning) return st.pick;
    st.scanning = true;
    try {
      const c = cfg(), stakes = moduleStakes(c.stake), acct = accountType();
      if (app.account) await detectOffer();
      const mods = [];
      for (const id of MODULE_IDS) {
        const mc = CFG.modules[id], off = st.offer?.[id] || { offered: null, reason: app.account ? 'Checking what this account offers…' : 'Connect your Deriv account to check what it offers.' };
        const stake = stakes[id];
        let a;
        if (!(stake >= S.MIN_STAKE)) a = { ok: false, reason: id === 'peak' ? `Tick Peak needs a stake of at least ${(S.MIN_STAKE * 2).toFixed(2)} (half of it on each of 10 contracts, min ${S.MIN_STAKE.toFixed(2)}).` : `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` };
        else if (off.offered === false) a = { ok: false, reason: off.reason };
        else a = id === 'jump' ? await assessJump(stake) : await assessPeak(stake);
        const priced = !!(a.tie || a.peak);
        const w = priced ? watch(id, a) : { warm: false };
        if (priced && eng().running && w.why && !st.stopped[id]) {
          st.stopped[id] = w.why;
          eng().log(`${mc.name} stopped by its watchdog: ${w.why}.`, 'warn');
        }
        const why = st.stopped[id] || (priced && !w.warm ? 'warming up (waiting for 100 back-to-back ticks)' : w.why) || '';
        const be = a.tie ? a.maxPrice : a.peak ? (a.maxPrice || peakBreakEven(Object.fromEntries(a.Rs.map((r, i) => [i + 1, r])))) : 0;
        st.a[id] = { ...a, w, offered: off.offered, offerReason: off.reason, breakEven: be, stake, at: Date.now() };
        mods.push({ id, offered: off.offered, proven: mc.proven, ev: priced ? a.ev : NaN, ready: priced && w.warm && !st.stopped[id] && !w.why, why: st.stopped[id] ? st.stopped[id].split(':')[0] : why ? why.split(':')[0] : '' });
      }
      const r = selectModule({ modules: mods, current: st.current, now: Date.now(), lastSwitchAt: st.lastSwitchAt, account: acct, testModules: !!c.testMode });
      // a module with no price (not offered, stake too small) gets its own reason in the idle line
      if (!r.id) {
        const extra = MODULE_IDS.map((id) => st.a[id]).filter((a) => !a.tie && !a.peak && a.offered !== false && a.reason).map((a) => a.reason);
        if (extra.length) r.reason = `${r.reason} ${extra.join(' ')}`;
      }
      st.pick = r; st.mods = mods;
      paint();
      return r;
    } finally { st.scanning = false; }
  }

  // ---------- the bot the engine runs ----------
  function risk() {
    const c = cfg(), id = st.current || 'jump', L = moduleLimits(id, c.stake, c.tp);
    if (!st.risk) st.risk = {};
    return Object.assign(st.risk, {
      martingale: false, maxSteps: 1, multiplier: 1, extra: 0, maxStake: 0, grow: false, stopOnBust: true,
      maxLoss: L.maxLoss, takeProfit: L.takeProfit, pauseMs: CFG.pauseMs,
    });
  }
  function botFor() {
    app.hub.only(['JD100', 'R_100'], 'engine');
    st.since = Date.now(); st.stopped = {}; st.rounds = { jump: 0, peak: 0 }; st.trades = 0; st.current = null; st.lastSwitchAt = -Infinity;
    const r = risk();
    return {
      kind: 'edge',
      next: async () => {
        const e = eng(), c = cfg();
        for (;;) {
          if (!e.running) return null;
          // engine-wide optional cap on trades
          const maxT = Math.round(+c.maxTrades || 0);
          if (maxT > 0 && st.trades >= maxT) { stopAll(`Max trades reached: ${st.trades} trade${st.trades === 1 ? '' : 's'} this run.`); return null; }
          const p = await scan();
          if (!e.running) return null;
          if (!p.id) { await idle(); continue; }
          const id = p.id, mc = CFG.modules[id], a = st.a[id];
          if (id !== st.current) {
            if (st.current) e.log(p.reason); else e.log(`Edge Engine: ${mc.name} has the edge (${c1(a.ev)} per $1).`);
            st.current = id; st.lastSwitchAt = Date.now();
          }
          // module limits (§4): its own P/L this run, and Tick Peak's cap on rounds
          const L = moduleLimits(id, c.stake, c.tp), mine = runTxs(id), pl = S.round2(mine.reduce((s, t) => s + t.profit, 0));
          if (pl <= -L.maxLoss + 1e-9) { stopAll(`Max loss reached: ${mc.name} is down ${Math.abs(pl).toFixed(2)} this run (limit ${L.maxLoss.toFixed(2)}).`); return null; }
          if (pl >= L.takeProfit - 1e-9) { stopAll(`Profit target reached: ${mc.name} is up ${pl.toFixed(2)} this run.`); return null; }
          if (L.maxRounds && st.rounds[id] >= L.maxRounds) { stopAll(`${mc.name} reached its ${L.maxRounds} rounds for this run.`); return null; }
          // the engine's own run limits follow the active module, offset by what the other module made
          const other = S.round2(e.runPL - pl);
          r.maxLoss = Math.max(0.01, S.round2(L.maxLoss + other)); r.takeProfit = Math.max(0.01, S.round2(L.takeProfit + other));
          // be on the module's market (the chart follows the engine)
          if (market.symbol !== mc.symbol) {
            e.log(`Switching the chart to ${marketName(mc.symbol)} for ${mc.name}.`);
            await app.changeMarket(mc.symbol, { stopBots: false });
            continue; // re-check on the fresh market before trading
          }
          st.trades++; st.rounds[id]++;
          if (id === 'jump') return { kind: 'tie', symbol: 'JD100', contract_type: a.contract_type, stake: a.stake, ticks: 1 };
          return { kind: 'peak', symbol: 'R_100', sides: ['TICKHIGH', 'TICKLOW'], ticks: [1, 2, 3, 4, 5], stake: a.stake };
        }
      },
    };
  }
  function stopAll(reason) { const e = eng(); e.stopReason = reason; e.log(reason, 'warn'); e.stop(reason); }
  async function idle() {
    const e = eng();
    for (let i = 0; i < 8 && e.running; i++) await sleep(250); // re-scan every 2 s while nothing qualifies
  }

  // ---------- Tick Peak tie rule (§1b): a tied contract that settles as a loss means Deriv changed the rule ----------
  const prevContract = app.onContract;
  app.onContract = (poc) => {
    prevContract?.(poc);
    if (!(poc.contract_type === 'TICKHIGH' || poc.contract_type === 'TICKLOW')) return;
    if (Array.isArray(poc.tick_stream) && poc.tick_stream.length) st.ticks.set(poc.contract_id, poc.tick_stream.map((t) => Number(t.tick ?? t.quote)));
    if (poc.is_sold !== 1) return;
    const ticks = st.ticks.get(poc.contract_id); st.ticks.delete(poc.contract_id);
    const tx = app.txs.find((t) => t.contractId === poc.contract_id);
    if (!tx || tx.bot !== 'engine') return;
    const sel = Number(poc.selected_tick ?? (/Tick (\d)/.exec(tx.label || '') || [])[1]);
    if (tiedLoss({ contractType: poc.contract_type, selectedTick: sel, ticks, status: poc.status })) {
      st.stopped.peak = 'tie rule: a tied tick settled as a loss';
      if (eng().running) stopAll('Hard stop: a Tick Peak contract whose tick tied for the high or low settled as a loss. Deriv may have changed how it pays ties, which is the whole edge. Check before starting again.');
    }
  };

  // ---------- trade moments on the radar ----------
  const prevTrade = app.onTrade;
  const settledBatches = new Set();
  app.onTrade = (kind, tx) => {
    prevTrade?.(kind, tx);
    if (tx.bot !== 'engine' || !radar) return;
    const id = moduleOf(tx);
    if (kind === 'bought') { if (!settledBatches.has(`b${tx.batch}`)) { settledBatches.add(`b${tx.batch}`); radar.burst(id); } }
    if (kind === 'settled') {
      // one ripple per round: once every contract of the batch has settled
      const batch = app.txs.filter((t) => t.bot === 'engine' && t.batch === tx.batch && +t.time === +tx.time);
      if (batch.every((t) => t.status !== 'open') && !settledBatches.has(`s${tx.batch}`)) { settledBatches.add(`s${tx.batch}`); radar.settle(batch.reduce((s, t) => s + t.profit, 0) >= 0); }
    }
    meter();
  };

  // ---------- ticks feed the radar's particles and tick stream ----------
  const lastQ = {};
  const onTick = (type, m) => {
    if ((type !== 'tick' && type !== 'history') || !radar || !st.onPage) return;
    const id = m.symbol === 'JD100' ? 'jump' : m.symbol === 'R_100' ? 'peak' : null;
    if (!id) return;
    const q = m.quotes, P = 10 ** (m.pip ?? 2);
    if (type === 'history' || (radar.strip.get(id)?.length || 0) < 10) { seed(id, m); return; }
    if (q.length < 2 || lastQ[m.symbol] === m.epochs.at(-1)) return;
    lastQ[m.symbol] = m.epochs.at(-1);
    const d = Math.round((q.at(-1) - q.at(-2)) * P);
    radar.tick(id, Math.sign(d), Math.abs(d));
    throttlePaint();
  };
  market.on(onTick); app.hub.on(onTick);

  // ---------- UI ----------
  let radar = null;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function ensureRadar() {
    if (radar || !$('edgeRadar')) return;
    radar = new EdgeRadar($('edgeRadar'), { reduced });
    seed('jump', mk('JD100')); seed('peak', mk('R_100'));
  }
  /** Fill a module's tick stream from its market's recent ticks (quietly: no particles). */
  function seed(id, m) {
    const q = m.quotes.slice(-49), P = 10 ** (m.pip ?? 2), moves = [];
    for (let i = 1; i < q.length; i++) { const d = Math.round((q[i] - q[i - 1]) * P); moves.push({ d: Math.sign(d), mag: Math.abs(d) }); }
    radar.seed(id, moves); lastQ[m.symbol] = m.epochs.at(-1);
  }
  function setOnPage(on) {
    st.onPage = on;
    app.hub.only(on || eng()?.running ? ['JD100', 'R_100'] : [], 'engine'); // both markets stream while the engine is shown or running
    if (on) { ensureRadar(); paint(); scan().catch(() => {}); }
  }
  let paintT = 0;
  function throttlePaint() { if (!paintT) paintT = setTimeout(() => { paintT = 0; paint(); }, 1000); }

  function status() {
    const e = eng(), p = st.pick;
    if (!app.account) return { cls: '', text: 'Connect your Deriv account to see which edges it offers. Prices are live.' };
    if (e?.running && p.id) return { cls: 'go', text: `Trading ${CFG.modules[p.id].name}: edge ${c1(st.a[p.id].ev)} per $1 now. ${e.busy ? 'Waiting for the result…' : ''}` };
    if (p.id) return { cls: 'go', text: `${CFG.modules[p.id].name} has the edge right now (${c1(st.a[p.id].ev)} per $1). Press Start bot.` };
    return { cls: 'idle', text: p.reason };
  }

  function paint() {
    if (!st.onPage || !$('edgeMods')) return;
    const c = cfg(), active = eng()?.running ? st.current : null;
    // radar
    if (radar) {
      const mods = MODULE_IDS.map((id) => {
        const a = st.a[id] || {}, mc = CFG.modules[id], sh = radarShape({ id, ev: a.ev, price: a.price, breakEven: a.breakEven });
        const blocked = a.offered === false || (!mc.proven && (accountType() === 'real' || !c.testMode));
        return { id, name: mc.name, color: mc.color, ...sh, live: sh.live && !blocked && !st.stopped[id], offered: a.offered !== false };
      });
      const p = st.pick, lead = active || p.id;
      const label = active ? CFG.modules[active].name : p.id ? 'Edge found' : 'Scanning';
      const sub = lead && st.a[lead]?.ev !== undefined ? `${signed(st.a[lead].ev * 100)} per $100` : app.account ? 'no edge now' : 'not connected';
      radar.setState({ modules: mods, active, label, sub });
      const cv = $('edgeRadar');
      cv.setAttribute('aria-label', `Edge Radar. ${status().text} ${mods.map((m) => `${m.name}: ${Number.isFinite(st.a[m.id]?.ev) ? `edge ${signed(st.a[m.id].ev * 100)} per $100` : 'no price'}`).join('. ')}.`);
    }
    const s = status(), box = $('edgeStatus');
    box.className = `edge-status ${s.cls}`; box.textContent = s.text;
    $('edgeMods').innerHTML = MODULE_IDS.map(modCard).join('');
    meter();
  }

  function modCard(id) {
    const mc = CFG.modules[id], a = st.a[id] || {}, c = cfg(), rec = moduleRecord(app.txs.filter((t) => t.bot === 'engine'), id);
    const real = accountType() === 'real';
    const badges = [
      mc.proven ? '<i class="eb proven">Proven on demo</i>' : '<i class="eb lead">Unproven lead</i>',
      a.offered === true ? '<i class="eb ok">Offered</i>' : a.offered === false ? '<i class="eb no">Not offered here</i>' : '',
      !mc.proven && real ? '<i class="eb no">Blocked on real</i>' : !mc.proven && !c.testMode ? '<i class="eb no">Test mode off</i>' : '',
      st.stopped[id] ? '<i class="eb no">Stopped</i>' : '',
      eng()?.running && st.current === id ? '<i class="eb on">Active</i>' : '',
    ].join('');
    const priced = a.tie || a.peak;
    let body;
    if (!priced) body = `<p class="em-note">${esc(a.reason || a.offerReason || 'Pricing…')}</p>`;
    else {
      const away = a.breakEven > 0 ? (a.breakEven - a.price) / a.breakEven : 0;
      const win = a.tie ? `<div><dt>Wins vs needed</dt><dd>${pct(a.winP)} <small>vs ${pct(1 / a.R)}</small></dd></div>`
        : `<div><dt>Return per $1 vs needed</dt><dd>${(1 + a.ev).toFixed(4)} <small>vs 1</small></dd></div>`;
      const w = a.w || {}, tieModel = a.tie ? a.tieP : w.tie?.model;
      const drift = w.drift ? Math.min(1, w.drift.s / (w.h || 1)) : 0;
      const kelly = id === 'jump' && w.kelly && Number(app.balance) > 0
        ? (a.stake > w.kelly.stake ? `<p class="em-warn" id="edgeKelly">This stake (${a.stake.toFixed(2)}) is above a quarter of the Kelly size for this edge on your balance (about <b>${w.kelly.stake.toFixed(2)}</b>). A bigger stake doesn’t raise the average per $1; it only makes the swings bigger.</p>` : `<p class="em-fine">Stake cap (quarter Kelly on your balance): <b>${w.kelly.stake.toFixed(2)}</b>. The engine never raises your stake.</p>`)
        : id === 'peak' ? '<p class="em-fine">Stake stays fixed (Kelly sizing is off while this lead is unproven).</p>' : '';
      body = `
        <dl class="em-grid">
          <div><dt>Edge now</dt><dd class="${a.ev >= 0 ? 'pos' : 'neg'}">${c1(a.ev)} <small>per $1 · ${signed(a.ev * 100)} per $100</small></dd></div>
          <div><dt>Price vs break-even</dt><dd>${a.price.toFixed(2)} <small>/ ${a.breakEven.toFixed(id === 'jump' ? 1 : 0)} · ${away >= 0 ? `${pct(away)} below` : `${pct(-away)} above`}</small></dd></div>
          ${win}
          <div><dt>Tie meter</dt><dd>${w.obs?.n ? pct(w.obs.tie, id === 'jump' ? 0 : 2) : '–'} <small>model ${tieModel !== undefined ? pct(tieModel, id === 'jump' ? 0 : 2) : '–'} · n ${w.obs?.n || 0}</small></dd></div>
        </dl>
        <div class="em-drift" title="Drift alarm"><span>Drift alarm</span><b style="--f:${(drift * 100).toFixed(0)}%"><i></i></b><small>${Math.round(drift * 100)}% to stop</small></div>
        ${st.stopped[id] ? `<p class="em-warn">Stopped this run: ${esc(st.stopped[id])}.</p>` : ''}
        ${kelly}`;
    }
    const r = mc.record;
    const mine = rec.n ? `This app: <b>${rec.n}</b> ${id === 'peak' ? 'rounds' : 'trades'}, ${signed(rec.per100)} per $100${rec.ci !== null && rec.n >= 10 ? ` (±${rec.ci.toFixed(1)})` : ''}.` : 'This app: no Edge Engine trades yet.';
    const demo = id === 'jump' ? `Demo record: ${r.trades.toLocaleString('en-US')} trades, ${pct(r.won)} won vs ${pct(r.needs)} needed, ${signed(r.per100)} ±${r.ci} per $100.` : `Demo record: ${r.trades} rounds, ${signed(r.per100)} ±${r.ci} per $100. Fresh re-test due Dec 8.`;
    return `<article class="emod${eng()?.running && st.current === id ? ' active' : ''}" style="--mc:${mc.color}" data-mod="${id}">
      <header><h3>${esc(mc.name)}</h3><span class="em-mkt">${esc(marketName(mc.symbol))} · ${id === 'jump' ? `${a.contract_type === 'PUTE' ? 'Fall' : 'Rise'} or equal, 1 tick` : 'High + Low Ticks, all 5'}</span></header>
      <div class="em-badges">${badges}</div>
      ${body}
      <p class="em-fine">${esc(mc.backtest)} ${demo} ${mine} Past results, not a forecast.</p>
    </article>`;
  }

  /** Animated run meter (now / lowest / highest), updated in place so CSS can glide it. */
  function meter() {
    const box = $('edgeMeter'), e = eng();
    if (!box || !e) return;
    if (!(e.runTrades > 0)) { box.hidden = true; return; }
    box.hidden = false;
    const r = st.risk || risk(), lo = -(r.maxLoss || Math.max(1, -e.runLow)), hi = r.takeProfit || Math.max(1, e.runHigh);
    const at = (v) => Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));
    const q = (sel) => box.querySelector(sel);
    q('.ex-range').style.left = `${at(e.runLow)}%`; q('.ex-range').style.width = `${at(e.runHigh) - at(e.runLow)}%`;
    q('.ex-zero').style.left = `${at(0)}%`; q('.ex-now').style.left = `${at(e.runPL)}%`;
    q('.ex-now').className = `ex-now ${e.runPL > 0 ? 'pos' : e.runPL < 0 ? 'neg' : ''}`;
    q('[data-v="now"]').textContent = `Now ${signed(e.runPL)}`;
    q('[data-v="now"]').className = e.runPL > 0 ? 'pos' : e.runPL < 0 ? 'neg' : '';
    q('[data-v="low"]').textContent = `Lowest ${signed(e.runLow)}`;
    q('[data-v="high"]').textContent = `Highest ${signed(e.runHigh)}`;
    q('[data-v="head"]').textContent = `${e.running ? 'This run' : 'Last run'} · ${e.runTrades} contract${e.runTrades === 1 ? '' : 's'}`;
    q('[data-v="lim"]').textContent = `Stops at −${(-lo).toFixed(2)} / +${hi.toFixed(2)}`;
  }

  // keep the cards fresh while shown and idle (a running engine scans before every trade)
  setInterval(() => { if (st.onPage && !document.hidden && !eng()?.running) scan().then(() => onChange?.()).catch(() => {}); }, 5000);

  /** The selector's line for the settings card. */
  function oddsHtml() {
    const s = status();
    return `<span class="${s.cls === 'idle' ? 'cost' : ''}" id="edgeLine">${esc(s.text)}</span> <span class="fine">Edges are model estimates from backtests and demo trades, not a promise; every trade can lose.</span>`;
  }
  function plainHtml() {
    const c = cfg(), st2 = moduleStakes(c.stake);
    if (!(st2.jump >= S.MIN_STAKE)) return 'Enter a stake.';
    const J = moduleLimits('jump', c.stake, c.tp), P = moduleLimits('peak', c.stake, c.tp), maxT = Math.round(+c.maxTrades || 0);
    return `Jump tie trades <b>${st2.jump.toFixed(2)}</b> a contract and stops at <b>down ${J.maxLoss.toFixed(2)}</b> or <b>up ${J.takeProfit.toFixed(2)}</b>.`
      + ` Tick Peak${c.testMode ? '' : ' (only with test mode on, demo only)'} buys 10 contracts of <b>${st2.peak.toFixed(2)}</b> (<b>${P.cost.toFixed(2)}</b> a round) and stops at <b>down ${P.maxLoss.toFixed(2)}</b> or <b>up ${P.takeProfit.toFixed(2)}</b>, at most ${P.maxRounds} rounds.`
      + `${maxT ? ` At most <b>${maxT}</b> trades.` : ''} Fixed stake, never martingale. It waits 2 seconds between trades and idles when no module has an edge. Press Stop bot any time.`;
  }

  return { botFor, risk, scan, setOnPage, oddsHtml, plainHtml, paint, state: st };
}
