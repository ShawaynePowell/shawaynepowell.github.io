// Chart tab: live chart, Higher/Lower trades, auto trend-line trading, open trades, drawings.
import * as S from './strategies.js?v=ee796b583a';
import { MARKETS, marketName } from './market.js?v=ee796b583a';
import { Chart } from './chart.js?v=ee796b583a';
import { buildCandles, tickCandles, autoLines, trendStatus } from './trend.js?v=ee796b583a';
import { assess } from './engine.js?v=ee796b583a';
import { pickBest } from './strength.js?v=ee796b583a';

const $ = (id) => document.getElementById(id);
const num = (id, fb = 0) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : fb; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
const DRAW_KEY = (sym) => `ticklab.draw.${sym}`;

export function initTrade(app) {
  const { market, pricer, hub } = app;
  const engine = app.engines.manual; // Higher / Lower taps
  const trendEng = app.engines.trend; // Trend Breaker auto-trade
  const st = { interval: 15, dur: { d: 2, u: 'm' }, showLines: true, lines: [], lineCandles: [], linesAt: null, quotes: null, open: new Map(), autoBusy: false, selling: new Set(), strAll: false };
  // ---------- trade type: until TP/SL (Multiplier) or fixed time (Rise/Fall) ----------
  try { st.kind = localStorage.getItem('ticklab.kind') || 'mult'; st.multIdx = Number(localStorage.getItem('ticklab.multIdx') || 0); } catch { st.kind = 'mult'; st.multIdx = 0; }
  st.mults = {}; // symbol → multipliers Deriv offers there
  // Trend Breaker stays on fixed-time trades: its signal is a candle close, not a price target.
  const kindNow = () => (document.body.dataset.page === 'trend' ? 'rf' : st.kind);
  async function ensureMults(sym) { if (!st.mults[sym]?.length) st.mults[sym] = await pricer.multipliers(sym); return st.mults[sym]; }
  const multFor = (sym) => { const list = st.mults[sym] || []; return list[Math.min(st.multIdx, list.length - 1)] || 0; };
  async function fillMults() {
    const sym = market.symbol; if (!sym) return;
    const list = await ensureMults(sym);
    if (sym !== market.symbol) return;
    $('tMult').innerHTML = list.length
      ? list.map((m, i) => `<option value="${i}">×${m}${i === 0 ? ' · cheapest, slowest' : i === list.length - 1 ? ' · fastest, dearest' : ''}</option>`).join('')
      : '<option value="0">Not offered on this market</option>';
    $('tMult').value = String(Math.min(st.multIdx, Math.max(0, list.length - 1)));
    priceSoon();
  }
  $('tMult').addEventListener('change', () => {
    st.multIdx = Number($('tMult').value) || 0;
    try { localStorage.setItem('ticklab.multIdx', String(st.multIdx)); } catch { /* storage off */ }
    priceSoon();
  });
  $('tKind').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]'); if (!b) return;
    st.kind = b.dataset.kind;
    try { localStorage.setItem('ticklab.kind', st.kind); } catch { /* storage off */ }
    st.quotes = null; renderKind(); renderOdds(); renderChartBar(); priceSoon(); renderSession();
  });
  ['tMTp', 'tMSl'].forEach((id) => $(id).addEventListener('input', () => { priceSoon(); renderSession(); }));
  function renderKind() {
    const k = kindNow();
    $('tKind').querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.kind === st.kind));
    $('tMultBox').hidden = k !== 'mult';
    $('tDur').hidden = k === 'mult';
    $('tMore').hidden = k === 'mult';
  }
  const fmtLen = (secs) => (secs < 90 ? `${Math.round(secs)} seconds` : secs < 5400 ? `${Math.round(secs / 60)} minutes` : `${(secs / 3600).toFixed(1)} hours`);
  const isMult = (p) => p.contract_type === 'MULTUP' || p.contract_type === 'MULTDOWN';
  const isAccu = (p) => p.contract_type === 'ACCU';
  const accuTicks = (p) => Number(p.tick_passed ?? p.tick_count ?? 0);
  const ago = (p) => { const s = Math.max(0, Math.round((p.current_spot_time || Date.now() / 1000) - p.date_start)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
  const multLimits = (p) => ({ tp: Number(p.limit_order?.take_profit?.order_amount || 0), sl: Math.abs(Number(p.limit_order?.stop_loss?.order_amount || 0)) });
  const WHY = { tp: 'take profit hit', sl: 'stop loss hit', stopout: 'stopped out', you: 'closed by you' };

  const chart = new Chart($('chart'), {
    onClose: (id) => closeTrade(id),
    onChip: (t) => { if (t.away && t.symbol) app.changeMarket(t.symbol, { stopBots: false }); },
    onDrawingsChange: (list) => { saveDrawings(list); renderDrawList(); $('drawHint').hidden = true; },
  });
  app.chart = chart;

  // ---------- chart data ----------
  function refreshChart() {
    if (!market.symbol) return;
    $('cName').textContent = marketName(market.symbol);
    $('cPrice').textContent = market.last === undefined ? (market.error ? 'No data' : 'Loading') : market.formatQuote();
    const sec = st.interval;
    const lastEpoch = market.epochs[market.epochs.length - 1] || 0;
    // 0 = "1 tick": every tick is its own candle, and lines update on every tick
    const candles = sec ? buildCandles(market.ticks(lastEpoch - sec * 200), sec) : tickCandles(market.ticks().slice(-200));
    const closed = (sec ? candles.slice(0, -1) : candles).slice(-120);
    const gap = sec || Math.max(1, Math.round((lastEpoch - (market.epochs[market.epochs.length - 51] ?? lastEpoch - 50)) / 50));
    const closedAt = closed[closed.length - 1]?.epoch;
    if (closedAt !== st.linesAt) {
      st.linesAt = closedAt;
      st.lineCandles = closed;
      st.lines = closed.length >= 20 ? autoLines(closed, { inner: false }) : [];
      const status = trendStatus(closed, st.lines);
      const pill = $('cStatus');
      pill.hidden = !status;
      pill.textContent = status;
      pill.className = 'pill' + (/Below support/.test(status) ? ' down' : /Above resistance/.test(status) ? ' up' : '');
    }
    chart.setData({ mode: 'candles', candles, interval: gap, pip: market.pip, lines: st.showLines ? st.lines : [], lineCandles: st.lineCandles, trades: chartTrades() });
  }
  market.on((type) => {
    if (type === 'reset') { st.linesAt = null; st.lines = []; chart.setDrawings(loadDrawings()); renderDrawList(); }
    if (type === 'tick' || type === 'history' || type === 'reset' || type === 'error') refreshChart();
    if (type === 'history') { renderOffHint(); fillMults(); priceSoon(); }
  });

  function setInterval_(sec) {
    st.interval = sec;
    $('cInterval').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', Number(x.dataset.int) === sec));
    st.linesAt = null;
    refreshChart(); renderLive();
  }
  $('cInterval').addEventListener('click', (e) => {
    const b = e.target.closest('[data-int]'); if (b) setInterval_(Number(b.dataset.int));
  });
  $('zoomIn').addEventListener('click', () => chart.zoom(1));
  $('zoomOut').addEventListener('click', () => chart.zoom(-1));

  // ---------- drawings ----------
  function loadDrawings() { try { return JSON.parse(localStorage.getItem(DRAW_KEY(market.symbol)) || '[]'); } catch { return []; } }
  function saveDrawings(list) { try { localStorage.setItem(DRAW_KEY(market.symbol), JSON.stringify(list)); } catch { /* storage off */ } }
  const toolName = { hline: 'Horizontal line', vline: 'Vertical line', trend: 'Trend line', rect: 'Rectangle' };
  function renderDrawList() {
    const list = chart.drawings;
    $('dList').innerHTML = list.length
      ? list.map((d) => `<li><span>${toolName[d.type]}${d.type === 'hline' ? ` at ${d.p1.p.toFixed(market.pip)}` : ''}</span><button type="button" class="btn ghost small" data-del="${d.id}" aria-label="Delete ${toolName[d.type]}">Delete</button></li>`).join('')
      : '<li class="empty">None yet. Pick a tool above, then tap the chart.</li>';
  }
  $('cDrawBtn').addEventListener('click', () => { renderDrawList(); $('drawDialog').showModal(); });
  $('drawDialog').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tool]');
    if (t) {
      chart.setTool(t.dataset.tool);
      $('drawDialog').close();
      const hint = $('drawHint');
      hint.textContent = t.dataset.tool === 'hline' || t.dataset.tool === 'vline' ? 'Tap the chart to place the line' : 'Drag on the chart to draw';
      hint.hidden = false;
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) { chart.setDrawings(chart.drawings.filter((d) => d.id !== del.dataset.del)); saveDrawings(chart.drawings); renderDrawList(); }
  });
  $('dClear').addEventListener('click', () => { chart.setDrawings([]); saveDrawings([]); renderDrawList(); });
  $('dLines').addEventListener('change', () => { st.showLines = $('dLines').checked; refreshChart(); });

  // ---------- trade settings ----------
  $('tDur').addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    st.dur = { d: Number(b.dataset.d), u: b.dataset.u };
    $('tDur').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    priceSoon();
  });
  $('tDouble').addEventListener('change', () => {
    const on = $('tDouble').checked;
    $('tStakeField').hidden = on; $('tCountField').hidden = on;
    if (on) $('tMore').open = true;
    $('tTargetField').hidden = !on;
    if (on && !(num('tOff') > 0)) {
      const sig = market.sigma(100);
      if (sig > 0) $('tOff').value = (sig * 3).toFixed(market.pip);
    }
    renderOffHint(); priceSoon(); renderChartBar();
  });
  ['tStake', 'tCount', 'tTp', 'tOff', 'tTarget'].forEach((id) => $(id).addEventListener('input', () => { renderOffHint(); priceSoon(); }));
  // Trend Breaker uses this stake with its own limits: raise a limit that's too low instead of refusing later.
  $('tStake').addEventListener('change', () => {
    const cost = num('tStake', 0) * Math.max(1, Math.round(num('tCount', 1)));
    if (!(cost > 0)) return;
    const raised = [];
    if (num('aMax', 0) > 0 && cost > num('aMax', 0)) { $('aMax').value = S.round2(cost); raised.push('“Max stake per trade”'); }
    if (num('aDay', 0) > 0 && cost > num('aDay', 0)) { $('aDay').value = S.round2(cost * 5); raised.push('“Stop if down today by”'); }
    if (raised.length && document.body.dataset.page === 'trend') toast('info', `Raised Trend Breaker’s ${raised.join(' and ')} to fit a ${cost.toFixed(2)} stake.`);
  });
  ['aDay', 'aUp', 'aMax', 'aPause', 'aMart', 'aSteps', 'aMult', 'aWatch', 'aEngulf'].forEach((id) => $(id).addEventListener('input', () => { priceSoon(); renderAuto(); }));

  function renderOffHint() {
    const sig = market.sigma(100);
    const off = num('tOff');
    const parts = [];
    if (off === 0) parts.push('0 = plain Rise/Fall from the entry price.');
    else parts.push(`Higher needs ${off > 0 ? 'more than +' : 'more than −'}${Math.abs(off).toFixed(market.pip)} from entry; Lower ${off > 0 ? 'below −' : 'below +'}${Math.abs(off).toFixed(market.pip)}.`);
    if (sig > 0) parts.push(`Recent tick spread ±${sig.toFixed(market.pip + 1)}.`);
    $('tOffHint').textContent = parts.join(' ');
  }

  function tradeBot(dir, symbol = market.symbol, kind = kindNow()) {
    if (kind === 'mult') return { kind: 'mult', dir, symbol, stake: num('tStake', 1), multiplier: multFor(symbol), tp: Math.max(0, num('tMTp')), sl: Math.max(0, num('tMSl')) };
    const base = { symbol, offset: num('tOff'), duration: st.dur.d, unit: st.dur.u, tp: Math.max(0, num('tTp')) };
    if ($('tDouble').checked) return { kind: 'hl2', ...base, target: num('tTarget', 1) };
    return { kind: 'hl', dir, ...base, stake: num('tStake', 1), count: Math.min(10, Math.max(1, Math.round(num('tCount', 1)))) };
  }
  function autoRisk(bot) {
    return {
      martingale: $('aMart').checked, maxSteps: Math.max(1, Math.round(num('aSteps', 2))), multiplier: Math.max(1, num('aMult', 2)),
      extra: bot?.kind === 'hl2' ? bot.target : 0, maxStake: Math.max(0, num('aMax', 0)), dailyLoss: Math.max(0, num('aDay', 0)),
      takeProfit: Math.max(0, num('aUp', 0)), pauseMs: Math.max(0, num('aPause', 0)) * 1000, stopOnBust: true,
    };
  }
  // A tap is a trade you chose yourself, so it doesn't use the Trend Breaker limits (they live on that
  // page and were blocking taps you couldn't see the reason for). Deriv's balance check still applies.
  const manualRisk = (bot) => ({ ...autoRisk(bot), martingale: false, maxStake: 0, dailyLoss: 0, takeProfit: 0 });
  /**
   * In-app yes/no question. (Browser confirm() pop-ups are blocked or auto-cancelled in some
   * browsers, including in-app ones, so the app asks with its own dialog.)
   */
  function ask(title, text, okLabel = 'OK') {
    return new Promise((resolve) => {
      const d = $('askDialog');
      $('h-ask').textContent = title;
      $('askText').textContent = text;
      $('askOk').textContent = okLabel;
      d.returnValue = '';
      d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
      d.showModal();
    });
  }
  app.ask = ask;
  /** On a real account, ask before a tap that stakes more than a fifth of the balance. */
  async function bigTradeOk(bot) {
    const bal = Number(app.balance);
    if (app.account?.account_type !== 'real' || !(bal > 0)) return true;
    const cost = bot.kind === 'hl' || bot.kind === 'mult' ? bot.stake * (bot.count || 1) : 2 * bot.target;
    return cost <= bal * 0.2 || ask('Place a big trade?', `This trade stakes about ${cost.toFixed(2)} of your ${bal.toFixed(2)} real balance.`, 'Place trade');
  }

  // ---------- pricing (Higher, Lower, both) ----------
  let priceTimer = 0, priceSeq = 0;
  function priceSoon() { clearTimeout(priceTimer); priceTimer = setTimeout(priceNow, 250); }
  async function priceNow() {
    if (!market.symbol || market.quotes.length < 10) return;
    const my = ++priceSeq;
    const cur = app.account?.currency || 'USD';
    if (kindNow() === 'mult') {
      await ensureMults(market.symbol);
      const a = await assess({ bot: tradeBot('higher'), risk: autoRisk(), pricer, market, currency: cur });
      if (my !== priceSeq) return;
      st.quotes = { mult: a };
      renderOdds(); renderChartBar(); renderAuto(); renderSession();
      return;
    }
    const both = $('tDouble').checked;
    let res;
    if (both) {
      const a = await assess({ bot: tradeBot(), risk: autoRisk(tradeBot()), pricer, market, currency: cur });
      res = { both: a };
    } else {
      const [hi, lo] = await Promise.all(['higher', 'lower'].map((d) => assess({ bot: tradeBot(d), risk: autoRisk(tradeBot(d)), pricer, market, currency: cur })));
      res = { hi, lo };
    }
    if (my !== priceSeq) return;
    st.quotes = res;
    renderOdds(); renderChartBar(); renderAuto();
  }
  setInterval(() => { if (!document.hidden && ['manual', 'trend'].includes(document.body.dataset.page)) priceNow(); }, 8000); // Deriv allows 80 price requests a minute

  function renderOdds() {
    const q = st.quotes, box = $('tOdds');
    box.className = 'odds-line';
    if (!q) { box.textContent = ''; return; }
    if (q.mult) {
      const a = q.mult;
      if (!a.ok) { box.className = 'odds-line refuse'; box.textContent = a.reason; return; }
      const len = a.ticks ? fmtLen(a.ticks * (/^1HZ/.test(market.symbol) ? 1 : 2)) : '';
      box.innerHTML = `Closes at <b>+${a.netWin.toFixed(2)}</b> (take profit) or <b>−${a.netLoss.toFixed(2)}</b> (stop loss), or when you tap ×. Price moves at random, so the take profit comes first about <b>${(a.winP * 100).toFixed(0)}%</b> of the time. Deriv’s commission is <span class="cost">${a.commission.toFixed(2)} a trade, ≈${a.cost100.toFixed(2)} per $100 at risk</span> (fixed-time Rise/Fall ≈2.35).${len ? ` Usually lasts about <b>${len}</b>.` : ''} A bigger stop loss or a lower multiplier costs less per dollar but takes longer.`;
      return;
    }
    if (q.both) {
      const a = q.both;
      if (!a.ok) { box.className = 'odds-line refuse'; box.textContent = a.reason; return; }
      box.innerHTML = `Stakes <b>${a.stakes[0].toFixed(2)} + ${a.stakes[1].toFixed(2)}</b>. A win on either side nets <b>+${a.netWin.toFixed(2)}</b>; both lose if the price ends between the barriers (≈${(a.pLose * 100).toFixed(0)}% of the time). Deriv keeps <span class="cost">≈${a.cost100.toFixed(2)} per $100</span> on average.`;
      return;
    }
    const bad = [q.hi, q.lo].find((a) => !a.ok);
    if (bad) { box.className = 'odds-line refuse'; box.textContent = bad.reason; return; }
    const stake = num('tStake', 0);
    box.innerHTML = `A <b>${stake.toFixed(2)}</b> trade pays <b>${(q.hi.payout ?? 0).toFixed(2)}</b> if it wins. Each side wins about <b>${(q.hi.winP * 100).toFixed(0)}%</b> of the time, so Deriv keeps <span class="cost">≈${((q.hi.cost100 + q.lo.cost100) / 2).toFixed(2)} per $100</span> on average.`;
  }

  // ---------- action bar ----------
  function renderChartBar() {
    renderAuto();
    const note = $('chartNote'), hi = $('btnHigher'), lo = $('btnLower');
    renderKind();
    const mult = kindNow() === 'mult';
    const acc = app.account, both = !mult && $('tDouble').checked, q = st.quotes;
    note.className = 'action-note';
    lo.hidden = both;
    hi.style.gridColumn = both ? '1 / -1' : '';
    hi.querySelector('span').textContent = mult ? 'Buy ▲ Up' : both ? 'Buy both sides' : 'Higher';
    lo.querySelector('span').textContent = mult ? 'Sell ▼ Down' : 'Lower';
    const lim = q?.mult?.ok ? `TP +${q.mult.netWin.toFixed(2)} · SL −${q.mult.netLoss.toFixed(2)}` : '—';
    $('payHigher').textContent = mult ? lim : both ? (q?.both?.ok ? `${q.both.batchCost.toFixed(2)} staked · win +${q.both.netWin.toFixed(2)}` : '—') : (q?.hi?.ok ? `Pays ${(q.hi.payout ?? 0).toFixed(2)}` : '—');
    $('payLower').textContent = mult ? lim : q?.lo?.ok ? `Pays ${(q.lo.payout ?? 0).toFixed(2)}` : '—';
    let can = !!acc && app.tradingStatus === 'open';
    if (!acc) note.textContent = 'Live prices. Connect your Deriv account to trade.';
    else if (acc.account_type === 'real' && !app.allowReal) {
      can = false;
      note.className = 'action-note warn';
      note.innerHTML = 'You’re on a real account. <button type="button" class="btn ghost" data-allow-real>Allow real-money trades</button>';
    } else if (app.tradingStatus !== 'open') note.textContent = app.tradingStatus === 'reconnecting' ? 'Trading connection dropped. Reconnecting…' : 'Connecting to your account…';
    else if (engine.running) note.textContent = `Session running: ${signed(engine.runPL || 0)} after ${engine.runTrades || 0} trade${engine.runTrades === 1 ? '' : 's'}.`;
    else if (st.autoOn) note.textContent = trendEng.busy ? 'Trend Breaker: trade open, waiting for the result.' : `Trend Breaker on: watching ${watchCount()}.`;
    else if (trendEng.stopReason && document.body.dataset.page === 'trend') { note.className = 'action-note warn'; note.textContent = trendEng.stopReason; }
    else note.textContent = `${acc.account_type === 'demo' ? 'Demo' : 'Real'} · ${marketName(market.symbol)} · ${mult ? `×${multFor(market.symbol)} until TP or SL` : durLabel()}`;
    renderPick();
    hi.disabled = !can || !(mult ? q?.mult?.ok : both ? q?.both?.ok : q?.hi?.ok);
    lo.disabled = !can || !(mult ? q?.mult?.ok : q?.lo?.ok);
  }
  app.renderChartBar = renderChartBar;
  const durLabel = () => (st.dur.u === 't' ? `${st.dur.d} ticks` : `${st.dur.d}${st.dur.u}`);

  // Manual trades run on their own, so they never block (or get stopped by) auto-trade.
  async function place(dir) {
    const bot = tradeBot(dir);
    if (!(await bigTradeOk(bot))) return;
    const btn = dir === 'lower' ? $('btnLower') : $('btnHigher');
    btn.disabled = true;
    setTimeout(renderChartBar, 600); // short guard against double taps
    try {
      await engine.runBatch(bot, manualRisk(bot), { manual: true });
    } catch (e) {
      toast('error', esc(e.message));
      engine.log(e.message, e.risk ? 'warn' : 'error');
    } finally {
      renderChartBar(); renderTrades();
    }
  }
  $('btnHigher').addEventListener('click', () => place('higher'));
  $('btnLower').addEventListener('click', () => place('lower'));

  // ---------- market strength + auto pick ----------
  const THR_KEY = 'ticklab.pickThr.v2'; // v2: default raised to 90%
  try { const v = localStorage.getItem(THR_KEY); if (v) $('sThr').value = v; } catch { /* storage off */ }
  if (!$('sThr').value) $('sThr').value = '90';
  app.setPickThreshold = (v) => {
    $('sThr').value = String(v);
    if (!$('sThr').value) $('sThr').value = '90';
    try { localStorage.setItem(THR_KEY, $('sThr').value); } catch { /* storage off */ }
    renderStrength(); renderChartBar(); app.renderBots?.();
  };
  $('sThr').addEventListener('change', () => app.setPickThreshold($('sThr').value));
  app.pickThreshold = () => Number($('sThr').value) || 90;
  // strict: the short, medium and long windows must all point the same way
  // allowed: Set of symbols this bot may trade (from Market fit), or null for every market
  app.pickBest = (mode = 'with', strict = true, allowed = null) => {
    if (allowed && !allowed.size) return { ok: false, reason: 'No market passed the Market fit check. Waiting (or set Markets to “Best 3”).' };
    const rows = app.strengths().filter((r) => !allowed || allowed.has(r.symbol));
    return pickBest(rows, app.pickThreshold(), mode, { requireAgree: strict });
  };
  function renderStrength() {
    if (!['manual', 'auto', 'trend'].includes(document.body.dataset.page)) return;
    const rows = app.strengths(), thr = app.pickThreshold();
    const allowed = document.body.dataset.page === 'auto' ? app.allowedFor?.('auto') : null;
    const bestSym = rows.find((r) => r.ok && r.dir && r.score >= thr && (!allowed || allowed.has(r.symbol)))?.symbol;
    const shown = st.strAll ? rows : rows.slice(0, 5);
    $('strList').innerHTML = shown.map((r) => {
      const cur = r.symbol === market.symbol, up = r.dir === 'higher';
      return `<li><button type="button" class="str-row${cur ? ' cur' : ''}${r.symbol === bestSym ? ' best' : ''}${allowed && !allowed.has(r.symbol) ? ' off' : ''}" data-sym="${r.symbol}" aria-pressed="${cur}" aria-label="${esc(marketName(r.symbol))}: ${r.ok ? `${r.score}% strength, ${up ? 'rising' : 'falling'}` : 'loading'}">
        <span class="str-name"><span class="str-txt">${esc(marketName(r.symbol).replace('Volatility', 'Vol'))}</span>${r.symbol === bestSym ? '<i class="str-tag">Pick</i>' : ''}</span>
        <span class="str-bar" aria-hidden="true"><span class="${r.ok ? (up ? 'up' : 'down') : ''}" style="width:${r.ok ? r.score : 0}%"></span><i style="left:${thr}%"></i></span>
        <span class="str-val ${r.ok ? (up ? 'up' : 'down') : ''}">${r.ok ? `${up ? '▲' : '▼'} ${r.score}%` : '…'}</span>
      </button></li>`;
    }).join('');
    $('strMore').textContent = st.strAll ? 'Show top 5' : `Show all ${rows.length} markets`;
    $('strMore').setAttribute('aria-expanded', st.strAll);
  }
  app.renderStrength = renderStrength;
  setInterval(() => { if (!document.hidden) { renderStrength(); renderPick(); } }, 2000);
  $('strMore').addEventListener('click', () => { st.strAll = !st.strAll; renderStrength(); });
  $('strList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sym]'); if (!b || b.dataset.sym === market.symbol) return;
    app.changeMarket(b.dataset.sym);
    renderStrength();
  });
  function renderPick() {
    const p = app.pickBest('with');
    const thr = app.pickThreshold();
    $('payPick').textContent = p.ok ? `${marketName(p.symbol)} ${p.dir === 'higher' ? '▲ Higher' : '▼ Lower'} · ${p.score}%`
      : p.best ? (p.best.score >= thr ? `Best ${p.best.score}% · mixed signal, waiting` : `Best ${p.best.score}% · needs ${thr}%`) : 'Scanning…';
    const btn = $('btnPick');
    btn.disabled = st.pickBusy || !app.account || app.tradingStatus !== 'open' || (app.account.account_type === 'real' && !app.allowReal) || !p.ok;
  }
  // Auto pick: trade the strongest market in its drift's direction, if it reaches the Auto pick level.
  async function autoPick() {
    const p = app.pickBest('with');
    if (!p.ok) { toast('error', esc(p.reason)); return; }
    st.pickBusy = true; renderPick();
    try {
      if (p.symbol !== market.symbol) await app.changeMarket(p.symbol, { stopBots: false });
      await ensureMults(p.symbol);
      const base = tradeBot(p.dir, p.symbol);
      const bot = base.kind === 'hl' || base.kind === 'mult' ? base : { kind: 'hl', dir: p.dir, symbol: p.symbol, offset: num('tOff'), duration: st.dur.d, unit: st.dur.u, tp: Math.max(0, num('tTp')), stake: num('tStake', 1), count: 1 };
      if (!(await bigTradeOk(bot))) return;
      engine.log(`Auto pick: ${marketName(p.symbol)} at ${p.score}% strength, buying ${p.dir === 'higher' ? 'Higher' : 'Lower'}.`);
      const run = engine.runBatch(bot, manualRisk(bot), { manual: true });
      st.pickBusy = false; renderPick(); // don't lock the button for the whole trade
      await run;
    } catch (e) {
      toast('error', esc(e.message));
      engine.log(e.message, e.risk ? 'warn' : 'error');
    } finally {
      st.pickBusy = false; renderPick(); renderChartBar(); renderTrades();
    }
  }
  $('btnPick').addEventListener('click', autoPick);

  // ---------- Manual session: trade until the profit target or the amount at risk is reached ----------
  const SS_KEY = 'ticklab.session';
  const SS_FIELDS = ['ssRisk', 'ssTarget', 'ssDir', 'ssGap', 'ssOn', 'ssGrow'];
  const isBox = (k) => $(k).type === 'checkbox';
  try { const v = JSON.parse(localStorage.getItem(SS_KEY) || '{}'); SS_FIELDS.forEach((k) => { if (v[k] !== undefined) { if (isBox(k)) $(k).checked = !!v[k]; else $(k).value = v[k]; } }); } catch { /* storage off */ }
  SS_FIELDS.forEach((k) => $(k).addEventListener('change', () => {
    try { localStorage.setItem(SS_KEY, JSON.stringify(Object.fromEntries(SS_FIELDS.map((x) => [x, isBox(x) ? $(x).checked : $(x).value])))); } catch { /* storage off */ }
    renderSession();
  }));
  const ssCfg = () => ({ risk: Math.max(0, num('ssRisk', 0)), target: Math.max(0, num('ssTarget', 0)), dir: $('ssDir').value, gap: Math.max(0, num('ssGap', 1)) });
  function sessionBot() {
    const c = ssCfg();
    const single = (dir, symbol) => (st.kind === 'mult' ? tradeBot(dir, symbol, 'mult') : { kind: 'hl', dir, symbol, offset: num('tOff'), duration: st.dur.d, unit: st.dur.u, tp: Math.max(0, num('tTp')), stake: num('tStake', 1), count: 1 });
    return {
      kind: 'scan', hold: c.dir === 'auto' ? 2 : 1, nameOf: marketName,
      pick: () => (c.dir === 'auto' ? app.pickBest('with') : { ok: true, symbol: market.symbol, dir: c.dir, score: 0, fixed: true }),
      onWait: (p) => { st.ssWait = p; },
      describe: (p) => (p.fixed ? `Session: buying ${p.dir === 'higher' ? 'Higher' : 'Lower'} on ${marketName(p.symbol)}.` : `Session: ${marketName(p.symbol)} at ${p.score}% strength, buying ${p.dir === 'higher' ? 'Higher' : 'Lower'}.`),
      botFor: async (p) => {
        if (p.symbol !== market.symbol) await app.changeMarket(p.symbol, { stopBots: false });
        await ensureMults(p.symbol);
        return single(p.dir, p.symbol);
      },
    };
  }
  function startSession() {
    if (engine.running) { engine.stop('Session stopped. Open trades still settle.'); return; }
    const other = app.runningBot();
    if (other) { toast('error', 'Another bot is running. One bot runs at a time.'); return; }
    const c = ssCfg(), stake = num('tStake', 1);
    if (!(c.risk > 0) || !(c.target > 0)) { toast('error', 'Set an amount at risk and a profit target.'); return; }
    if (stake > c.risk) { toast('error', `The stake (${stake.toFixed(2)}) is more than the amount at risk (${c.risk.toFixed(2)}). Lower the stake in the Trade card.`); return; }
    engine.stopReason = '';
    engine.log(`Session started: stake ${stake.toFixed(2)}, stop at +${c.target.toFixed(2)} or −${c.risk.toFixed(2)}.`);
    toast('info', `Session started. Stops at +${c.target.toFixed(2)} or −${c.risk.toFixed(2)}.`);
    const bot = sessionBot();
    engine.start(bot, { ...manualRisk(bot), takeProfit: c.target, maxLoss: c.risk, pauseMs: c.gap * 1000, grow: $('ssGrow').checked }, { auto: true }).finally(() => {
      const r = engine.stopReason;
      if (r) toast(/Profit target/.test(r) ? 'won' : /Max loss|only .* left/.test(r) ? 'lost' : 'info', esc(r));
      renderSession(); renderChartBar(); app.renderBots?.();
    });
    renderSession(); renderChartBar(); app.renderBots?.();
  }
  $('ssBtn').addEventListener('click', startSession);
  function renderSession() {
    const c = ssCfg(), on = engine.running, pl = engine.runPL || 0, n = engine.runTrades || 0;
    $('ssBox').hidden = !$('ssOn').checked && !on;
    const pill = $('ssState');
    pill.textContent = on ? 'Running' : 'Off'; pill.className = 'pill' + (on ? ' on' : '');
    const btn = $('ssBtn');
    btn.textContent = on ? 'Stop session' : 'Start session';
    btn.classList.toggle('stop', on); btn.classList.toggle('primary', !on);
    const other = app.runningBot();
    btn.disabled = !on && (!app.account || app.tradingStatus !== 'open' || (app.account.account_type === 'real' && !app.allowReal) || (other && other !== 'manual'));
    // meter: −risk ... 0 ... +target
    const span = (c.risk + c.target) || 1, zero = (c.risk / span) * 100;
    const at = Math.min(100, Math.max(0, ((pl + c.risk) / span) * 100));
    const showRun = on || n > 0;
    $('ssMeter').innerHTML = `<div class="ss-bar"><span class="ss-fill ${pl >= 0 ? 'up' : 'down'}" style="left:${Math.min(zero, at)}%;width:${Math.abs(at - zero)}%"></span><i class="ss-zero" style="left:${zero}%"></i></div>
      <div class="ss-ends"><span class="neg">−${c.risk.toFixed(2)}</span><b class="${pl > 0 ? 'pos' : pl < 0 ? 'neg' : ''}">${showRun ? signed(pl) : '0.00'}</b><span class="pos">+${c.target.toFixed(2)}</span></div>`;
    const stake = num('tStake', 1);
    const note = $('ssNote');
    note.className = 'odds-line';
    if (on) {
      const w = st.ssWait;
      note.innerHTML = `${n} trade${n === 1 ? '' : 's'} so far. ${engine.busy ? 'Trade open…' : c.dir === 'auto' ? (w && !w.ok ? esc(w.reason) : 'Picking the next trade…') : 'Placing the next trade…'}`;
    } else if (engine.stopReason && n > 0) {
      note.className = 'odds-line' + (/Profit target/.test(engine.stopReason) ? '' : ' refuse');
      note.textContent = engine.stopReason;
    } else if (stake > c.risk) {
      note.className = 'odds-line refuse';
      note.textContent = `The stake (${stake.toFixed(2)}) is more than the amount at risk. Lower the stake above.`;
    } else {
      const winNet = st.kind === 'mult' ? Math.max(0.01, num('tMTp', 1)) : st.quotes?.hi?.ok ? stake * (st.quotes.hi.R - 1) : stake * 0.95;
      note.innerHTML = `At <b>${stake.toFixed(2)}</b> a trade, a win adds about <b>+${winNet.toFixed(2)}</b>. Reaching +${c.target.toFixed(2)} takes about <b>${Math.max(1, Math.ceil(c.target / winNet))}</b> more wins than losses; ${Math.floor(c.risk / stake)} more losses than wins ends it at −${c.risk.toFixed(2)}. Each trade wins about half the time, so either end can come first.`;
    }
  }
  app.renderSession = renderSession;
  ['tStake'].forEach((id) => $(id).addEventListener('input', renderSession));
  setInterval(() => { if (document.body.dataset.page === 'manual') renderSession(); }, 1000);

  // ---------- auto ----------
  const watchSymbols = () => ($('aWatch').checked ? MARKETS.map((m) => m.symbol) : [market.symbol]);
  const watchCount = () => { const n = watchSymbols().length; return n === 1 ? marketName(market.symbol) : `${n} markets`; };
  function renderAuto() {
    const pill = $('aState');
    pill.textContent = st.autoOn ? 'On' : 'Off';
    pill.className = 'pill' + (st.autoOn ? ' on' : '');
    // worst case for the auto bot (Higher side as the reference; Lower prices almost the same)
    const q = st.quotes;
    const a = q ? (q.both || q.hi) : null;
    const box = $('aWorst');
    if (!a) { box.innerHTML = ''; return; }
    if (!a.ok) { box.innerHTML = `<p class="refuse">${esc(a.reason)}</p>`; return; }
    const w = a.worst, risk = autoRisk(tradeBot('higher', market.symbol, 'rf'));
    box.innerHTML = `
      <div class="worst-row"><span class="k">Each batch stakes</span><span class="v">${a.batchCost.toFixed(2)}</span></div>
      <div class="worst-row"><span class="k">A win pays</span><span class="v gain">+${a.netWin.toFixed(2)}</span></div>
      <div class="worst-row"><span class="k">If every step loses</span><span class="v loss">−${w.totalLoss.toFixed(2)}${risk.martingale ? ` over ${w.batches} batches` : ''}</span></div>
      <div class="worst-row"><span class="k">That happens</span><span class="v">${S.oneIn(w.probAllLose)}, from Deriv’s prices</span></div>
      <div class="worst-row"><span class="k">Expected result per batch</span><span class="v ${w.evPerBatch < 0 ? 'loss' : 'gain'}">${signed(w.evPerBatch)}</span></div>`;
  }
  app.renderAuto = renderAuto;

  // Trend Breaker start/stop (driven by the bottom bar). auto=false places one trade on the next break.
  function startTrend(auto = true) {
    if (st.autoOn) { trendEng.stop('Trend Breaker stopped. Open trades still settle on their own.'); return; }
    if (app.runningBot()) { toast('error', 'Another bot is running. One bot runs at a time.'); return; }
    const syms = watchSymbols();
    hub.only(syms, 'trend');
    st.autoOn = true;
    trendEng.stopReason = '';
    trendEng.resetMartingale();
    const trend = {
      kind: 'trend',
      interval: st.interval, // 0 = 1-tick candles
      requireEngulfing: $('aEngulf').checked,
      symbols: watchSymbols,
      nameOf: marketName,
      subscribe: (fn) => {
        const a = market.on((type) => fn(type, market));
        const b = hub.on((type, m) => fn(type, m));
        return () => { a(); b(); };
      },
      botFor: (sig) => tradeBot(sig.dir, sig.symbol, 'rf'),
      onSignal: (sig) => toast('info', `${esc(marketName(sig.symbol))}: ${sig.line.side} broken. Buying ${sig.dir === 'higher' ? 'Higher' : 'Lower'}.`),
    };
    trendEng.log(`Trend Breaker started: watching ${watchCount()} on ${trend.interval ? `${trend.interval}s` : '1-tick'} candles${trend.requireEngulfing ? ', engulfing candle required' : ''}.`);
    toast('info', `Auto-trade on. Watching ${esc(watchCount())} for a line break.`);
    trendEng.start(trend, autoRisk(tradeBot('higher', market.symbol, 'rf')), { auto }).finally(() => {
      st.autoOn = false;
      hub.only([], 'trend');
      renderAuto(); renderChartBar(); app.renderBots?.();
    });
    app.renderBots?.();
    renderAuto(); renderChartBar();
  }
  const trendReady = () => ($('tDouble').checked ? !!st.quotes?.both?.ok : !!st.quotes?.hi?.ok);

  // ---------- open trades ----------
  function chartTrades() {
    // this market's trades get lines; trades on other markets get a chip (tap it to go there)
    return [...st.open.values()].sort((a, b) => Number(b.underlying_symbol === market.symbol) - Number(a.underlying_symbol === market.symbol)).map((p) => ({
      away: p.underlying_symbol === market.symbol ? '' : marketName(p.underlying_symbol).replace('Volatility', 'Vol'), symbol: p.underlying_symbol,
      id: p.contract_id, label: NAMES[p.contract_type] || S.contractLabel(p.contract_type, p.barrier),
      sellable: p.is_valid_to_sell === 1 && !st.selling.has(p.contract_id),
      barrier: p.barrier !== null && p.barrier !== undefined ? Number(p.barrier) : null,
      entry: p.entry_spot ? Number(p.entry_spot) : null, entryEpoch: p.entry_spot_time || p.date_start,
      levels: isAccu(p) ? [p.high_barrier, p.low_barrier].filter((v) => v !== undefined && v !== null).map((v) => ({ kind: 'band', price: Number(v) })) : isMult(p) ? [['tp', p.limit_order?.take_profit?.value], ['sl', (p.limit_order?.stop_loss || p.limit_order?.stop_out)?.value]].filter(([, v]) => v).map(([kind, v]) => ({ kind, price: Number(v) })) : [],
      start: p.date_start, expiry: isMult(p) || isAccu(p) ? null : p.date_expiry, profit: Number(p.profit || 0), now: p.current_spot_time,
      unit: p.tick_count ? 't' : 's', ticks: p.tick_count, ticksDone: Math.min(p.tick_stream?.length ?? 0, p.tick_count || 0),
    }));
  }
  const NAMES = { HIGHER: 'Higher', LOWER: 'Lower', CALL: 'Higher', PUT: 'Lower', ONETOUCH: 'Touch', MULTUP: 'Up', MULTDOWN: 'Down', ACCU: 'Accumulator' }; // match the buttons
  const BOT_NAMES = { manual: 'Manual', auto: 'Auto Trade', trend: 'Trend Breaker', scalp: 'Tick Scalper', speed: 'Speedbot', bulk: 'Bulk Trader', hybrid: 'Digit Hybrid', touch: 'Touch Hunter', lab: 'Digit Lab' };
  function renderTrades() {
    const now = Date.now() / 1000;
    const page = document.body.dataset.page;
    const botOf = new Map(app.txs.map((t) => [t.contractId, t.bot]));
    // Manual shows every trade; a bot page shows its own trades plus ones you placed by hand
    const mine = (bot) => !page || page === 'manual' || page === 'board' || bot === page || bot === 'manual' || bot === undefined;
    const open = [...st.open.values()].filter((p) => mine(botOf.get(p.contract_id)));
    const openIds = new Set(open.map((p) => p.contract_id));
    const settled = app.txs.filter((t) => (t.status === 'won' || t.status === 'lost') && !openIds.has(t.contractId) && mine(t.bot));
    // Two-leg bots (Touch Hunter, Digit Hybrid) buy a pair on the same tick, sized so one winning leg nets the
    // target: the other leg losing is the cost of covering both sides, so the pair is one result.
    const items = pairUp(settled);
    const recent = items.slice(0, 6);
    // running total of every finished trade in this list (not just the six shown)
    const won = items.filter((t) => t.profit > 0).length, total = S.round2(settled.reduce((a, t) => a + t.profit, 0));
    const tot = $('tradesTotal');
    tot.hidden = !settled.length;
    tot.innerHTML = settled.length ? `<span>${won} won · ${items.length - won} lost</span><span>Total <b class="${total > 0 ? 'pos' : total < 0 ? 'neg' : ''}">${signed(total)}</b></span>` : '';
    const rows = open.map((p) => {
      const pl = Number(p.profit || 0);
      const left = p.date_expiry ? Math.max(0, Math.round(p.date_expiry - (p.current_spot_time || now))) : null; // Deriv's clock, not the device's
      const name = NAMES[p.contract_type] || S.contractLabel(p.contract_type, p.barrier);
      const busy = st.selling.has(p.contract_id), can = p.is_valid_to_sell === 1 && !busy;
      return `<li class="open-row"><span class="o-name">${esc(name)} · ${esc(marketName(p.underlying_symbol))}<span class="res open">${busy ? 'Closing…' : 'Open'}</span></span>
        <span class="o-pl ${pl >= 0 ? 'pos' : 'neg'}">${signed(pl)}<button type="button" class="o-close" data-close-id="${p.contract_id}" ${can ? '' : 'disabled'} aria-label="Close ${esc(name)} trade now at ${signed(pl)}" title="${can ? 'Close this trade now' : 'Deriv doesn’t allow selling this contract right now'}">×</button></span>
        <span class="o-sub">${isAccu(p) ? `Stake ${Number(p.buy_price).toFixed(2)} · ${Math.round(Number(p.growth_rate) * 100)}% a tick · TP ${p.limit_order?.take_profit?.order_amount ? `+${Number(p.limit_order.take_profit.order_amount).toFixed(2)}` : 'off'}` : isMult(p) ? (() => { const l = multLimits(p); return `Stake ${Number(p.buy_price).toFixed(2)} · ×${p.multiplier} · TP ${l.tp ? `+${l.tp.toFixed(2)}` : 'off'} · SL ${l.sl ? `−${l.sl.toFixed(2)}` : 'stake'}`; })() : `Stake ${Number(p.buy_price).toFixed(2)} · pays ${Number(p.payout).toFixed(2)}${p.is_valid_to_sell !== 1 && p.is_expired !== 1 ? ' · Deriv won’t buy it back early' : ''}`}</span>
        <span class="o-time">${isAccu(p) ? `${accuTicks(p)} tick${accuTicks(p) === 1 ? '' : 's'} survived` : isMult(p) ? `open ${ago(p)}` : p.tick_count ? `${Math.min(p.tick_stream?.length ?? 0, p.tick_count)}/${p.tick_count} ticks` : left !== null ? `${left}s left` : ''}</span></li>`;
    }).concat(recent.map((t) => t.legs ? pairRow(t) : `<li class="settled"><span class="o-name">${esc(NAMES[t.type] || t.label)} · ${esc(marketName(t.symbol))}<span class="res ${t.status}">${t.status === 'won' ? 'Won' : 'Lost'}</span></span>
        <span class="o-pl ${t.profit >= 0 ? 'pos' : 'neg'}">${signed(t.profit)}</span>
        <span class="o-sub">Stake ${t.buyPrice.toFixed(2)}${t.closedBy ? ` · <span class="o-why">${WHY[t.closedBy]}</span>` : t.label.includes('(sold)') ? ' · sold early' : ''}</span>
        <span class="o-time">${t.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span></li>`));
    $('openList').innerHTML = rows.length ? rows.join('') : `<li class="empty">${page === 'manual' ? 'No trades yet. Tap Higher, Lower or Auto pick below.' : 'No trades from this bot yet.'}</li>`;
    $('closeAll').hidden = open.filter((p) => p.is_valid_to_sell === 1).length < 2;
    $('clearTrades').disabled = !app.txs.some((t) => t.status !== 'open' && clearScope(t.bot));
  }
  const PAIRED = new Set(['touch', 'hybrid']);
  /** Settled trades with each two-leg batch merged into one item { legs, profit, status, time, symbol }. */
  function pairUp(list) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i], b = list[i + 1];
      if (PAIRED.has(a.bot) && b && b.bot === a.bot && b.batch === a.batch && Math.abs(new Date(a.time) - new Date(b.time)) < 5000) {
        const legs = [b, a].sort((x, y) => Number(String(x.barrier).startsWith('-')) - Number(String(y.barrier).startsWith('-'))); // the line above first
        const profit = S.round2(a.profit + b.profit);
        out.push({ legs, profit, status: profit >= 0 ? 'won' : 'lost', time: a.time, symbol: a.symbol, bot: a.bot });
        i++;
      } else out.push(a);
    }
    return out;
  }
  function pairRow(t) {
    const touch = t.bot === 'touch';
    const hits = t.legs.filter((l) => l.status === 'won').length;
    const name = touch ? 'Touch + Touch' : t.legs.map((l) => l.label).join(' + ');
    const what = touch
      ? (t.legs.some((l) => /\(sold\)/.test(l.label)) ? `closed at the target${hits ? ` after the ${t.legs[0].status === 'won' ? 'upper' : 'lower'} line was touched` : ''}`
        : hits === 2 ? 'both lines touched' : hits === 1 ? `${t.legs[0].status === 'won' ? 'upper' : 'lower'} line touched, so the other leg expired` : 'neither line touched')
      : (hits === 2 ? 'both legs won' : hits === 1 ? 'one leg won, covering both stakes' : 'the digit landed between: both lost');
    const stake = t.legs.reduce((a, l) => a + l.buyPrice, 0);
    return `<li class="settled"><span class="o-name">${esc(name)} · ${esc(marketName(t.symbol))}<span class="res ${t.status}">${t.status === 'won' ? 'Won' : 'Lost'}</span></span>
        <span class="o-pl ${t.profit >= 0 ? 'pos' : 'neg'}">${signed(t.profit)}</span>
        <span class="o-sub">Pair staked ${stake.toFixed(2)} · <span class="o-why">${what}</span></span>
        <span class="o-time">${new Date(t.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span></li>`;
  }
  // Manual and the leaderboard clear every bot's history; a bot page clears only its own trades.
  const clearScope = (bot) => { const pg = document.body.dataset.page; return pg === 'manual' || pg === 'board' || bot === pg || bot === 'manual' || bot === undefined; };

  // ---------- close a trade early (the × on the chart and in the list) ----------
  async function closeTrade(id) {
    if (st.selling.has(id)) return;
    const p = st.open.get(id);
    if (p && p.is_valid_to_sell !== 1) { toast('error', 'Deriv doesn’t allow selling this contract right now. Tick and digit contracts usually run to the end.'); return; }
    st.selling.add(id);
    renderTrades(); refreshChart();
    try {
      const r = await app.sellContract(id);
      toast('info', `Closed early for ${Number(r?.sold_for ?? 0).toFixed(2)}.`);
    } catch (e) {
      toast('error', `Couldn’t close the trade: ${esc(e.message)}`);
    } finally {
      st.selling.delete(id);
      renderTrades(); refreshChart();
    }
  }
  app.closeTrade = closeTrade;
  $('openList').addEventListener('click', (e) => { const b = e.target.closest('[data-close-id]'); if (b) closeTrade(Number(b.dataset.closeId)); });
  $('closeAll').addEventListener('click', () => {
    const page = document.body.dataset.page;
    const botOf = new Map(app.txs.map((t) => [t.contractId, t.bot]));
    [...st.open.values()].filter((p) => p.is_valid_to_sell === 1 && (page === 'manual' || botOf.get(p.contract_id) === page || botOf.get(p.contract_id) === 'manual')).forEach((p) => closeTrade(p.contract_id));
  });
  // Clear removes exactly what this page's list shows (open trades stay and still report). No question asked.
  $('clearTrades').addEventListener('click', () => {
    const pg = document.body.dataset.page;
    app.clearHistory(clearScope);
    toast('info', pg === 'manual' || pg === 'board' ? 'Trade history cleared.' : `${esc(BOT_NAMES[pg] || 'Bot')} history cleared.`);
  });
  app.renderTradesList = renderTrades;

  // ---------- position banner: always visible while any trade is open ----------
  function renderPosBar() {
    const bar = $('posBar');
    const open = [...st.open.values()];
    if (!open.length) { bar.hidden = true; return; }
    const pl = open.reduce((a, p) => a + Number(p.profit || 0), 0);
    const staked = open.reduce((a, p) => a + Number(p.buy_price || 0), 0);
    const p = open[open.length - 1];
    const now = p.current_spot_time || Date.now() / 1000;
    let progress = 0, when = '';
    if (isAccu(p)) { when = `${accuTicks(p)} ticks in`; const tp = Number(p.limit_order?.take_profit?.order_amount || 0); progress = tp ? Math.min(1, Math.max(0, Number(p.profit || 0) / tp)) : 0; }
    else if (isMult(p)) { const l = multLimits(p), pr = Number(p.profit || 0), lo = l.sl || Number(p.buy_price); progress = l.tp ? Math.min(1, Math.max(0, (pr + lo) / (l.tp + lo))) : 0; when = `open ${ago(p)}`; }
    else if (p.tick_count) { const d = Math.min(p.tick_stream?.length ?? 0, p.tick_count); progress = d / p.tick_count; when = `${d}/${p.tick_count} ticks`; }
    else if (p.date_expiry && p.date_start) { const tot = p.date_expiry - p.date_start; const el = Math.min(tot, Math.max(0, now - p.date_start)); progress = el / tot; when = `${Math.max(0, Math.round(tot - el))}s left`; }
    const name = NAMES[p.contract_type] || S.contractLabel(p.contract_type, p.barrier);
    bar.hidden = false;
    bar.className = `posbar ${pl >= 0 ? 'up' : 'down'}`;
    bar.innerHTML = `<button type="button" class="pos-in" id="posGo" aria-label="Open trades: ${open.length}, floating ${signed(pl)}">
      <span class="pos-live" aria-hidden="true"></span>
      <span class="pos-what"><b>${open.length > 1 ? `${open.length} trades open` : `In trade: ${esc(name)}`}</b><small>${esc(marketName(p.underlying_symbol))} · ${when} · staked ${staked.toFixed(2)}</small></span>
      <span class="pos-pl">${signed(pl)}</span>
      <span class="pos-prog" style="--p:${(progress * 100).toFixed(1)}%"></span>
    </button>`;
  }
  $('posBar').addEventListener('click', () => document.querySelector('.positions')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  app.openPocs = () => [...st.open.values()];

  // ---------- pop-ups ----------
  function toast(kind, html) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.innerHTML = `<span class="dot" aria-hidden="true"></span><span>${html}</span>`;
    $('toasts').prepend(el);
    while ($('toasts').children.length > 2) $('toasts').lastChild.remove();
    setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4500);
  }
  app.toast = toast;
  // One pop-up per batch: contracts bought or settled together are grouped (Bulk Trader buys several at once).
  const pending = new Map();
  app.onTrade = (kind, tx) => {
    const key = `${kind}:${tx.bot}:${tx.batch}`;
    const g = pending.get(key) || { kind, txs: [] };
    g.txs.push(tx);
    clearTimeout(g.timer);
    g.timer = setTimeout(() => { pending.delete(key); popup(g.kind, g.txs); }, 350);
    pending.set(key, g);
    renderTrades();
    app.renderBots?.();
  };
  function popup(kind, txs) {
    const tx = txs[0];
    const labels = [...new Set(txs.map((t) => NAMES[t.type] || t.label))];
    const what = txs.length > 1 && labels.length === 1 ? `${txs.length} × ${esc(labels[0])}` : labels.map(esc).join(' + ');
    const name = `${what} · ${esc(marketName(tx.symbol))}${tx.bot && tx.bot !== 'manual' ? ` <span class="t-bot">${BOT_NAMES[tx.bot] || ''}</span>` : ''}`;
    if (kind === 'bought') { toast('info', `Bought ${name} for ${txs.reduce((a, t) => a + t.buyPrice, 0).toFixed(2)}.`); return; }
    const settled = txs.filter((t) => t.status === 'won' || t.status === 'lost');
    if (!settled.length) return;
    const pl = settled.reduce((a, t) => a + t.profit, 0);
    if (pl >= 0) { toast('won', `<b>${settled.length > 1 ? 'Net' : 'Won'} ${signed(pl)}</b> ${name}`); try { navigator.vibrate?.(60); } catch { /* not supported */ } }
    else { toast('lost', `<b>${settled.length > 1 ? 'Net' : 'Lost'} ${signed(pl)}</b> ${name}`); try { navigator.vibrate?.([40, 60, 40]); } catch { /* not supported */ } }
  }

  // ---------- live auto status (every second) ----------
  function renderLive() {
    const box = $('aLive');
    if (!market.symbol || !market.epochs.length) { box.innerHTML = ''; return; }
    const sec = st.interval;
    const lastT = market.epochs[market.epochs.length - 1];
    const left = sec ? Math.max(0, Math.floor(lastT / sec) * sec + sec - lastT) : 0;
    const line = (side) => {
      const l = st.lines.find((x) => x.side === side);
      if (!l) return '<span class="wait">none yet</span>';
      return l.valid ? `<span class="ready">${l.touches} touches · ready</span>` : `<span class="wait">${l.touches} touches · needs 3</span>`;
    };
    box.innerHTML = `
      <div class="live-row"><span class="k">${st.autoOn ? 'Watching' : 'Market'}</span><span class="v">${esc(st.autoOn ? watchCount() : marketName(market.symbol))}</span></div>
      <div class="live-row"><span class="k">${sec ? `Next ${sec}s candle closes in` : 'Candles'}</span><span class="v">${sec ? `${left}s` : 'every tick'}</span></div>
      <div class="live-row"><span class="k">Resistance</span><span class="v">${line('resistance')}</span></div>
      <div class="live-row"><span class="k">Support</span><span class="v">${line('support')}</span></div>`;
  }
  setInterval(renderLive, 1000);

  app.onContract = (poc) => {
    if (poc.is_sold === 1) st.open.delete(poc.contract_id); else st.open.set(poc.contract_id, poc);
    renderTrades(); renderPosBar(); refreshChart(); app.renderStage?.();
  };
  setInterval(() => { if (st.open.size) { renderTrades(); renderPosBar(); chart.render(); } }, 1000);

  // first paint
  chart.setDrawings(loadDrawings());
  renderDrawList();
  renderTrades();
  renderChartBar();
  renderAuto();
  renderSession();
  return { refreshChart, renderChartBar, priceNow, setInterval: setInterval_, startTrend, trendReady, trendOn: () => !!st.autoOn };
}
