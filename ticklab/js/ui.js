// Rendering and events. Reads state from the app/engine, never talks to Deriv directly.
import * as S from './strategies.js?v=4033d5261c';
import { ApiError } from './api.js?v=4033d5261c';
import { MARKETS, EXTRA_MARKETS } from './market.js?v=4033d5261c';
import { assess, findSetups, lowestCostId, DEFAULT_RISK, TOUCH_MULTIPLES } from './engine.js?v=4033d5261c';

const $ = (id) => document.getElementById(id);
const num = (id, fallback = 0) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : fallback; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (p, digits = 0) => `${(p * 100).toFixed(digits)}%`;
const money = (v) => S.fmtMoney(v);
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;

const SIMPLE = [
  {
    id: 'steady', name: 'Steady', what: 'Differs 5, 1 tick. Wins unless the last digit is 5.',
    bot: (s) => ({ kind: 'digit', contract_type: 'DIGITDIFF', barrier: 5, duration: 1, count: 1, stake: s }),
  },
  {
    id: 'balanced', name: 'Balanced', what: 'Over 1, 1 tick. Wins when the last digit is 2 to 9.',
    bot: (s) => ({ kind: 'digit', contract_type: 'DIGITOVER', barrier: 1, duration: 1, count: 1, stake: s }),
  },
  {
    id: 'touch', name: 'Touch + Touch', what: 'Touch above and below within 5 ticks, stakes sized to your profit per win, 2 recovery steps.',
    touch: true,
    bot: (t, offset) => ({ kind: 'touch2', offset, duration: 5, target: t }),
  },
];

export function initUI(app) {
  const { market, engine, pricer } = app;
  const ui = {
    view: 'simple', setupId: 'steady', finderPick: null, win: 1000,
    bot: 'bulk', fam: 'evenodd', side: 1, finderMin: 50, finderRows: null, finderBusy: false,
    peaks: new Array(10).fill(0), assessments: {}, worst: null, simpleStake: 1, simpleTarget: 1,
  };
  app.ui = ui;

  // ---------- static setup ----------
  $('market').innerHTML = [...MARKETS, ...EXTRA_MARKETS].map((m) => `<option value="${m.symbol}">${esc(m.name)}</option>`).join('');
  const digitOpts = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `<option value="${from + i}">${from + i}</option>`).join('');
  $('spDigit').innerHTML = digitOpts(0, 9);
  $('spX').innerHTML = digitOpts(0, 9);
  $('spX').value = '4';
  $('hyA').innerHTML = digitOpts(0, 8);
  $('hyB').innerHTML = digitOpts(1, 9);
  $('hyA').value = '5'; $('hyB').value = '4';
  $('ttMultiples').innerHTML = TOUCH_MULTIPLES.map((m) => `<button type="button" data-mult="${m}">${m}× spread</button>`).join('');

  const ch = $('channels');
  ch.innerHTML = Array.from({ length: 10 }, (_, d) => `
    <div class="ch" data-d="${d}">
      <span class="ch-pct" id="chp${d}">–</span>
      <div class="ch-meter" id="chm${d}"><div class="ch-fill"></div><div class="ch-peak"></div></div>
      <span class="ch-d">${d}</span>
    </div>`).join('') + '<div class="ref" id="ref"><span>10%</span></div>';

  // ---------- helpers ----------
  const currency = () => app.account?.currency || 'USD';
  const touchOffset = () => {
    const sig = market.sigma(100);
    return sig > 0 ? sig * 1.6 : 0;
  };

  function simpleRisk() {
    const touch = ui.setupId === 'touch' || ui.finderPick?.bot.kind === 'touch2' && ui.setupId === 'finder';
    return {
      ...DEFAULT_RISK,
      martingale: !!touch, maxSteps: 2, multiplier: 2, extra: ui.simpleTarget,
      maxStake: 0, dailyLoss: num('sDown'), takeProfit: num('sUp'), pauseMs: 1000, stopOnBust: true,
    };
  }

  function simpleBot(id = ui.setupId) {
    if (id === 'finder' && ui.finderPick) {
      const b = ui.finderPick.bot;
      return b.kind === 'touch2' ? { ...b, target: ui.simpleTarget } : { ...b, stake: ui.simpleStake };
    }
    const s = SIMPLE.find((x) => x.id === id) || SIMPLE[0];
    return s.touch ? s.bot(ui.simpleTarget, touchOffset()) : s.bot(ui.simpleStake);
  }

  function isTargetSetup(id = ui.setupId) {
    if (id === 'finder') return ui.finderPick?.bot.kind === 'touch2';
    return !!SIMPLE.find((x) => x.id === id)?.touch;
  }

  function bulkSides() {
    const b = Number($('bulkBarrier').value);
    if (ui.fam === 'evenodd') return [{ t: 'DIGITEVEN', b: null }, { t: 'DIGITODD', b: null }];
    if (ui.fam === 'overunder') return [{ t: 'DIGITOVER', b }, { t: 'DIGITUNDER', b }];
    return [{ t: 'DIGITMATCH', b }, { t: 'DIGITDIFF', b }];
  }
  function sideValid(side) {
    if (side.t === 'DIGITOVER') return side.b <= 8;
    if (side.t === 'DIGITUNDER') return side.b >= 1;
    return true;
  }

  function proBot() {
    if (ui.bot === 'bulk') {
      const side = bulkSides()[ui.side];
      return { kind: 'digit', contract_type: side.t, barrier: side.b, duration: 1, stake: num('bulkStake', 1), count: Math.min(20, Math.max(1, Math.round(num('bulkCount', 1)))) };
    }
    if (ui.bot === 'speed') {
      const t = $('spType').value;
      const barrier = ['DIGITEVEN', 'DIGITODD'].includes(t) ? null : Number($('spBarrier').value);
      const mode = $('spMode').value;
      const trigger = mode === 'every' ? { mode } : mode === 'digit' ? { mode, digit: Number($('spDigit').value) } :
        { mode, n: Math.round(num('spN', 3)), cond: $('spCond').value, x: Number($('spX').value) };
      return { kind: 'speed', contract_type: t, barrier, duration: 1, stake: num('spStake', 1), trigger };
    }
    if (ui.bot === 'touch') {
      return { kind: 'touch2', offset: num('ttOffset', 0), duration: Math.min(10, Math.max(5, Math.round(num('ttTicks', 5)))), target: num('ttTarget', 1) };
    }
    return { kind: 'hybrid', a: Number($('hyA').value), b: Number($('hyB').value), target: num('hyTarget', 1) };
  }

  function proRisk() {
    return {
      martingale: $('rMart').checked, maxSteps: Math.max(1, Math.round(num('rSteps', 3))), multiplier: Math.max(1, num('rMult', 2)),
      extra: Math.max(0, num('rExtra', 1)), maxStake: Math.max(0, num('rMax', 0)), dailyLoss: Math.max(0, num('rDay', 0)),
      takeProfit: Math.max(0, num('rTp', 0)), pauseMs: Math.max(0, num('rPause', 1)) * 1000, stopOnBust: $('rBust').checked,
    };
  }

  app.currentBot = () => (ui.view === 'simple' ? simpleBot() : proBot());
  app.currentRisk = () => (ui.view === 'simple' ? simpleRisk() : proRisk());

  // ---------- market rendering ----------
  let raf = 0;
  function scheduleMarket() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; renderMarket(); });
  }

  function renderMarket() {
    const q = market.last;
    const m = [...MARKETS, ...EXTRA_MARKETS].find((x) => x.symbol === market.symbol);
    $('marketName').textContent = m ? m.name : '';
    if (q === undefined) {
      $('priceHead').textContent = market.error ? 'No data' : 'Loading';
      $('priceDigit').textContent = '';
    } else {
      const s = market.formatQuote(q);
      $('priceHead').textContent = s.slice(0, -1);
      $('priceDigit').textContent = s.slice(-1);
    }
    const sig = market.sigma(100);
    $('sigma').textContent = sig > 0 ? `Tick spread ±${sig.toFixed(market.pip + 1)}` : '';

    const digits = market.digits();
    const last16 = digits.slice(-16);
    $('tape').innerHTML = Array.from({ length: 16 }, (_, i) => {
      const d = last16[i - (16 - last16.length)];
      return `<li class="${i === 15 && d !== undefined ? 'now' : ''}">${d ?? ''}</li>`;
    }).join('');

    const f = market.freq(ui.win);
    const SCALE = 20; // the meter tops out at 20%
    const lastD = market.lastDigit;
    for (let d = 0; d < 10; d++) {
      const v = f.pct[d];
      const h = Math.min(100, (v / SCALE) * 100);
      ui.peaks[d] = Math.max(h, ui.peaks[d] - 1.5);
      const el = $(`chm${d}`);
      el.style.setProperty('--h', `${h}%`);
      el.style.setProperty('--peak', `${ui.peaks[d]}%`);
      $(`chp${d}`).textContent = f.total ? `${v.toFixed(1)}` : '–';
      el.parentElement.classList.toggle('now', d === lastD);
    }
    const meter = $('chm0');
    const ref = $('ref');
    if (meter) {
      const top = meter.offsetTop + 3 + (meter.offsetHeight - 6) * 0.5;
      ref.style.top = `${top}px`;
    }
    $('channels').setAttribute('aria-label', f.total
      ? `Share of each last digit over ${f.total} ticks: ` + f.pct.map((p, d) => `${d}: ${p.toFixed(1)}%`).join(', ')
      : 'Waiting for ticks');

    if (ui.view === 'pro' && ui.bot === 'bulk') renderSides();
  }

  market.on((type) => {
    if (type === 'reset') { ui.peaks.fill(0); ui.assessments = {}; }
    scheduleMarket();
    if (type === 'history') {
      if (!$('ttOffset').value) fillTouchOffset(1.6);
      if (digitsOpen()) { refreshAssessments(); runFinder(); } else ui.stale = true;
    }
  });

  function fillTouchOffset(mult) {
    const sig = market.sigma(100);
    if (sig > 0) $('ttOffset').value = (sig * mult).toFixed(market.pip);
  }

  // ---------- simple view ----------
  function renderSetups() {
    const items = [...SIMPLE];
    if (ui.finderPick) {
      items.push({ id: 'finder', name: ui.finderPick.label, what: 'Loaded from the setup finder.', touch: ui.finderPick.bot.kind === 'touch2' });
    }
    $('setups').innerHTML = items.map((s) => {
      const a = ui.assessments[s.id];
      const checked = s.id === ui.setupId;
      let figs;
      if (!a) figs = '<span class="muted small">Pricing…</span>';
      else if (!a.ok) figs = `<span class="small neg">${esc(a.reason)}</span>`;
      else {
        const approx = a.exact ? '' : '≈';
        figs = `
          <div class="fig"><span class="fig-v num" data-k="win">${approx}${(a.winP * 100).toFixed(0)}<span class="unit">%</span></span><span class="fig-l">win rate${a.exact ? '' : ', from Deriv’s prices'}</span></div>
          <div class="fig"><span class="fig-v num cost" data-k="cost">${approx}${a.cost100.toFixed(2)}</span><span class="fig-l">cost per $100</span></div>
          <div class="fig"><span class="fig-v num" data-k="pays">+${a.netWin.toFixed(2)}</span><span class="fig-l">a win pays</span></div>`;
      }
      return `<button type="button" class="setup" role="radio" aria-checked="${checked}" data-setup="${s.id}" tabindex="${checked ? 0 : -1}">
        <span class="setup-top"><span class="setup-name">${esc(s.name)}</span><span class="check" aria-hidden="true"></span></span>
        <span class="setup-what">${esc(s.what)}</span>
        <span class="setup-figs">${figs}</span>
      </button>`;
    }).join('');
  }

  $('setups').addEventListener('click', (e) => {
    const b = e.target.closest('[data-setup]');
    if (!b) return;
    selectSetup(b.dataset.setup);
  });
  $('setups').addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const btns = [...$('setups').querySelectorAll('[data-setup]')];
    const i = btns.findIndex((b) => b.dataset.setup === ui.setupId);
    const n = btns[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length];
    selectSetup(n.dataset.setup);
    $('setups').querySelector(`[data-setup="${n.dataset.setup}"]`)?.focus();
    e.preventDefault();
  });

  function selectSetup(id) {
    const wasTarget = isTargetSetup();
    ui.setupId = id;
    const nowTarget = isTargetSetup();
    if (wasTarget !== nowTarget) syncSimpleInput();
    renderSetups();
    renderWorst();
    renderAction();
  }

  function syncSimpleInput() {
    const t = isTargetSetup();
    $('sStakeLabel').textContent = t ? 'Profit per win' : 'Stake';
    $('sStake').value = t ? ui.simpleTarget : ui.simpleStake;
    $('sStake').min = t ? '0.1' : '0.35';
  }

  $('sStake').addEventListener('input', () => {
    const v = num('sStake', 0);
    if (isTargetSetup()) ui.simpleTarget = v; else ui.simpleStake = v;
    debouncedRefresh();
  });
  ['sDown', 'sUp'].forEach((id) => $(id).addEventListener('input', () => renderWorst()));

  // ---------- assessments ----------
  let seq = 0;
  async function refreshAssessments() {
    if (!digitsOpen()) { ui.stale = true; return; }
    if (!market.symbol || market.quotes.length < 10) return;
    const my = ++seq;
    const jobs = [];
    const ids = [...SIMPLE.map((s) => s.id), ...(ui.finderPick ? ['finder'] : [])];
    for (const id of ids) {
      const bot = simpleBot(id);
      const risk = { ...simpleRisk(), martingale: isTargetSetup(id), extra: ui.simpleTarget };
      if (bot.kind === 'digit' && !(bot.stake >= S.MIN_STAKE)) { ui.assessments[id] = { ok: false, reason: `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` }; continue; }
      if (bot.kind === 'touch2' && !(bot.offset > 0)) { ui.assessments[id] = null; continue; }
      jobs.push(assess({ bot, risk, pricer, market, currency: currency() }).then((a) => { if (my === seq) ui.assessments[id] = a; }));
    }
    await Promise.all(jobs);
    if (my !== seq) return;
    renderSetups();
    renderWorst();
  }
  let refreshTimer = 0;
  function debouncedRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { refreshAssessments(); renderWorst(); }, 350); }
  setInterval(() => { if (!document.hidden && digitsOpen()) refreshAssessments(); }, 20_000);
  // The Digits tab only prices while it's open, to stay inside Deriv's 80-a-minute price limit.
  // Only Digit Lab itself counts: Speedbot, Bulk Trader, Digit Hybrid and Touch Hunter share its screen but not its setups.
  function digitsOpen() { return document.body.dataset.tab === 'digits' && (document.body.dataset.page || 'lab') === 'lab'; }
  app.onDigitsShown = () => {
    if (ui.stale || !ui.finderRows) { ui.stale = false; refreshAssessments(); runFinder(); }
    renderWorst();
  };

  // ---------- worst case box ----------
  let worstSeq = 0;
  async function renderWorst() {
    if (!digitsOpen()) return;
    const box = ui.view === 'simple' ? $('simpleWorst') : $('proWorst');
    const other = ui.view === 'simple' ? $('proWorst') : $('simpleWorst');
    other.innerHTML = '';
    const my = ++worstSeq;
    if (!market.symbol || market.quotes.length < 10) { box.innerHTML = ''; return; }
    const bot = app.currentBot();
    const risk = app.currentRisk();
    if ((bot.kind === 'digit' || bot.kind === 'speed') && !(bot.stake >= S.MIN_STAKE)) {
      ui.worst = { ok: false, reason: `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` };
    } else if (bot.kind === 'touch2' && !(bot.offset > 0)) {
      ui.worst = { ok: false, reason: 'Set an offset above zero.' };
    } else if (bot.kind === 'digit' && ui.view === 'pro' && !sideValid({ t: bot.contract_type, b: bot.barrier })) {
      ui.worst = { ok: false, reason: `${S.contractLabel(bot.contract_type, bot.barrier)} isn’t a contract Deriv offers. Pick another digit or side.` };
    } else {
      const a = await assess({ bot, risk, pricer, market, currency: currency() });
      if (my !== worstSeq) return;
      ui.worst = a;
    }
    const a = ui.worst;
    if (!a.ok) {
      box.innerHTML = `<p class="refuse">${esc(a.reason)}</p>`;
      renderAction();
      return;
    }
    const w = a.worst;
    const two = bot.kind === 'touch2' || bot.kind === 'hybrid';
    const how = a.exact ? 'exact for digit contracts' : 'from Deriv’s prices';
    const batchLine = two ? `${a.stakes[0].toFixed(2)} + ${a.stakes[1].toFixed(2)}` : a.batchCost.toFixed(2);
    const seqNote = risk.martingale ? `over ${w.batches} batches (first + ${w.batches - 1} recovery)` : 'in one batch';
    box.innerHTML = `
      <div class="worst-row"><span class="k">Each batch stakes</span><span class="v">${batchLine}</span></div>
      <div class="worst-row"><span class="k">A win pays</span><span class="v gain">+${a.netWin.toFixed(2)}</span></div>
      <div class="worst-row"><span class="k">If every step loses</span><span class="v loss" data-k="worst">−${w.totalLoss.toFixed(2)} ${seqNote}</span></div>
      <div class="worst-row"><span class="k">That happens</span><span class="v">${S.oneIn(w.probAllLose)}${a.exact ? '' : ' or more often'}, ${how}</span></div>
      <div class="worst-row"><span class="k">Expected result per batch</span><span class="v ${w.evPerBatch < 0 ? 'loss' : 'gain'}" data-k="ev">${signed(w.evPerBatch)}</span></div>
      <p class="fine">${a.exact
        ? 'Each last digit has a 1 in 10 chance, so these odds are exact. The expected result is negative because Deriv’s payouts sit below fair odds.'
        : `Touch odds come from Deriv’s touch and no-touch prices with the margin removed${a.marginKnown ? '' : ' (no-touch price unavailable, so the odds are optimistic)'}. Both legs can touch in the same ticks, so the win rate is an upper estimate.`}</p>`;
    renderAction();
  }

  // ---------- pro view ----------
  function setTab(listId, tab) {
    const list = $(listId);
    list.querySelectorAll('[role="tab"]').forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
  }
  function wireTabs(listId, onChange) {
    const list = $(listId);
    list.addEventListener('click', (e) => { const t = e.target.closest('[role="tab"]'); if (t) { setTab(listId, t); onChange?.(t); } });
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      const i = tabs.indexOf(document.activeElement);
      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      n.focus(); setTab(listId, n); onChange?.(n);
    });
  }
  wireTabs('botTabs', (t) => { ui.bot = t.id.replace('tab-', ''); onProChange(); });
  wireTabs('resTabs');

  function onProChange() {
    const two = ui.bot === 'touch' || ui.bot === 'hybrid';
    $('rMultField').hidden = two;
    $('rExtraField').hidden = !two;
    if (ui.bot === 'bulk') renderBulkBarrier();
    if (ui.bot === 'speed') renderSpeedFields();
    if (ui.bot === 'hybrid') renderHybridNote();
    renderWorst();
    renderAction();
  }

  function renderBulkBarrier() {
    const field = $('bulkBarrierField');
    field.hidden = ui.fam === 'evenodd';
    const sel = $('bulkBarrier');
    const cur = sel.value || (ui.fam === 'overunder' ? '4' : '5');
    sel.innerHTML = digitOpts(0, 9);
    sel.value = cur;
    renderSides();
  }
  function renderSides() {
    const digits = market.digits();
    $('bulkSides').innerHTML = bulkSides().map((s, i) => {
      const valid = sideValid(s);
      const freq = valid ? S.sideFrequency(digits, s.t, s.b, 100) : 0;
      return `<button type="button" class="side-btn" role="radio" aria-checked="${ui.side === i}" data-side="${i}" ${valid ? '' : 'disabled'}>
        <b>${esc(S.contractLabel(s.t, s.b))}</b><span>${valid ? `${freq.toFixed(0)}% of last 100` : 'Not offered'}</span></button>`;
    }).join('');
  }
  $('bulkSides').addEventListener('click', (e) => {
    const b = e.target.closest('[data-side]');
    if (!b) return;
    ui.side = Number(b.dataset.side);
    renderSides(); renderWorst();
  });
  $('bulkFamily').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fam]');
    if (!b) return;
    ui.fam = b.dataset.fam;
    $('bulkFamily').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    if (ui.fam === 'matchdiff') ui.side = 1;
    renderBulkBarrier(); renderWorst();
  });

  function renderSpeedFields() {
    const t = $('spType').value;
    $('spBarrierField').hidden = ['DIGITEVEN', 'DIGITODD'].includes(t);
    const range = t === 'DIGITOVER' ? [0, 8] : t === 'DIGITUNDER' ? [1, 9] : [0, 9];
    const cur = $('spBarrier').value || '5';
    $('spBarrier').innerHTML = digitOpts(range[0], range[1]);
    $('spBarrier').value = Math.min(range[1], Math.max(range[0], Number(cur)));
    const mode = $('spMode').value;
    $('spDigitField').hidden = mode !== 'digit';
    $('spRunN').hidden = $('spRunCond').hidden = mode !== 'run';
    $('spRunX').hidden = mode !== 'run' || !['over', 'under'].includes($('spCond').value);
  }

  function renderHybridNote() {
    const a = Number($('hyA').value), b = Number($('hyB').value);
    const h = S.hybridCheck(a, b);
    $('hyCover').textContent = h.ok
      ? `Wins one leg on ${[...new Set([...h.over, ...h.under])].sort().join(', ')}. ${h.both.length ? `Both legs win on ${h.both.join(', ')}. ` : ''}Both lose on ${h.neither.join(', ')}.`
      : h.reason;
  }

  $('proView').addEventListener('input', (e) => {
    if (e.target.closest('#bot-speed')) renderSpeedFields();
    if (e.target.closest('#bot-hybrid')) renderHybridNote();
    if (e.target.id === 'bulkBarrier') renderSides();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(renderWorst, 300);
  });
  $('ttMultiples').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mult]');
    if (!b) return;
    fillTouchOffset(Number(b.dataset.mult));
    renderWorst();
  });

  // ---------- view switch ----------
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  function setView(v) {
    if (engine.running) return;
    ui.view = v;
    document.querySelectorAll('[data-view]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.view === v));
    $('simpleView').hidden = v !== 'simple';
    $('proView').hidden = v !== 'pro';
    if (v === 'pro') onProChange();
    renderWorst();
    renderAction();
  }
  app.setView = setView;

  // ---------- meter window ----------
  $('windowSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-win]');
    if (!b) return;
    ui.win = Number(b.dataset.win);
    $('windowSeg').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    ui.peaks.fill(0);
    renderMarket();
  });

  // ---------- finder ----------
  async function runFinder() {
    if (ui.finderBusy || market.quotes.length < 20) return;
    ui.finderBusy = true;
    $('finderRun').disabled = true;
    $('finderRun').textContent = 'Pricing…';
    if (!ui.finderRows) $('finderList').innerHTML = '<p class="finder-empty">Pricing setups on this market…</p>';
    const stake = ui.view === 'pro' ? num('bulkStake', 1) : Math.max(ui.simpleStake, S.MIN_STAKE);
    const target = ui.view === 'pro' ? num('ttTarget', 1) : ui.simpleTarget;
    try {
      ui.finderRows = await findSetups({ pricer, market, currency: currency(), stake, target, risk: DEFAULT_RISK });
      ui.finderStake = stake;
    } finally {
      ui.finderBusy = false;
      $('finderRun').disabled = false;
      $('finderRun').textContent = 'Price setups again';
      renderFinder();
    }
  }
  function renderFinder() {
    const rows = (ui.finderRows || []).filter((r) => r.winP * 100 >= ui.finderMin - 1e-9);
    if (!ui.finderRows) return;
    if (!rows.length) { $('finderList').innerHTML = `<p class="finder-empty">No setups at ${ui.finderMin}% or more on this market. Lower the minimum.</p>`; return; }
    const lowId = lowestCostId(rows);
    for (const r of rows) r.lowest = r.id === lowId;
    const shown = ui.finderAll ? rows : rows.filter((r, i) => i < 8 || r.lowest);
    $('finderList').innerHTML = shown.map((r) => {
      const approx = r.exact ? '' : '≈';
      return `<div class="frow ${r.lowest ? 'lowest' : ''}" data-row="${esc(r.id)}">
        <span class="frow-name">${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}${r.lowest ? '<span class="tag">Lowest cost</span>' : ''}</span>
        <span class="frow-fig num" data-k="win">${approx}${(r.winP * 100).toFixed(0)}%<small>${r.exact ? 'win' : 'win, priced'}</small></span>
        <span class="frow-fig num cost" data-k="cost">${approx}${r.cost100.toFixed(2)}<small>per $100</small></span>
        <button type="button" class="btn ghost" data-use="${esc(r.id)}" aria-label="Use ${esc(r.label)}">Use</button>
      </div>`;
    }).join('') + (rows.length > shown.length ? `<button type="button" class="btn ghost finder-more" id="finderMore">Show all ${rows.length} setups</button>` : '') + `<p class="muted small">Digit rows priced at a ${ui.finderStake.toFixed(2)} stake: win rates and costs are exact. ≈ rows come from Deriv’s touch and no-touch prices.</p>`;
  }
  $('finderRun').addEventListener('click', runFinder);
  $('finderMin').addEventListener('click', (e) => {
    const b = e.target.closest('[data-min]');
    if (!b) return;
    ui.finderMin = Number(b.dataset.min);
    $('finderMin').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    renderFinder();
  });
  $('finderList').addEventListener('click', (e) => {
    if (e.target.id === 'finderMore') { ui.finderAll = true; renderFinder(); return; }
    const b = e.target.closest('[data-use]');
    if (!b || engine.running) return;
    const row = ui.finderRows.find((r) => r.id === b.dataset.use);
    if (!row) return;
    useRow(row);
  });

  function useRow(row) {
    if (ui.view === 'simple') {
      ui.finderPick = row;
      ui.assessments.finder = row;
      const prevTarget = isTargetSetup();
      ui.setupId = 'finder';
      if (prevTarget !== isTargetSetup()) syncSimpleInput();
      renderSetups();
      renderWorst();
      refreshAssessments();
      $('setups').querySelector('[data-setup="finder"]')?.focus();
      $('simpleView').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    } else {
      const b = row.bot;
      if (b.kind === 'touch2') {
        $('ttOffset').value = b.offset.toFixed(market.pip);
        setTab('botTabs', $('tab-touch')); ui.bot = 'touch';
      } else {
        const fam = { DIGITEVEN: 'evenodd', DIGITODD: 'evenodd', DIGITOVER: 'overunder', DIGITUNDER: 'overunder', DIGITMATCH: 'matchdiff', DIGITDIFF: 'matchdiff' }[b.contract_type];
        ui.fam = fam;
        $('bulkFamily').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x.dataset.fam === fam));
        renderBulkBarrier();
        if (b.barrier !== null) $('bulkBarrier').value = b.barrier;
        ui.side = ['DIGITEVEN', 'DIGITOVER', 'DIGITMATCH'].includes(b.contract_type) ? 0 : 1;
        setTab('botTabs', $('tab-bulk')); ui.bot = 'bulk';
      }
      onProChange();
      $('proView').scrollIntoView({ block: 'start' });
    }
  }

  // ---------- account + action bar ----------
  function renderAccount() {
    const acc = app.account;
    const badge = $('acctBadge');
    badge.className = 'badge' + (acc ? ` ${acc.account_type}` : '');
    badge.textContent = acc ? (acc.account_type === 'demo' ? 'Demo' : 'Real') : 'Connect';
    $('acctBal').innerHTML = acc ? `${Number(app.balance ?? acc.balance).toFixed(2)}<span class="acct-cur"> ${esc(acc.currency)}</span>` : '';
    $('acctBtn').setAttribute('aria-label', acc ? `${acc.account_type === 'demo' ? 'Demo' : 'Real'} account ${acc.account_id}, balance ${Number(app.balance ?? acc.balance).toFixed(2)} ${acc.currency}. Change account` : 'Connect a Deriv account');
    $('connectPanel').hidden = !!acc;
    $('acctList').innerHTML = app.accounts.map((a) => `
      <button type="button" class="acct-opt" role="radio" aria-checked="${acc?.account_id === a.account_id}" data-acct="${esc(a.account_id)}">
        <span><span class="badge ${a.account_type}">${a.account_type === 'demo' ? 'Demo' : 'Real'}</span> <span class="id">${esc(a.account_id)}</span></span>
        <span class="bal">${Number(a.account_id === acc?.account_id ? app.balance ?? a.balance : a.balance).toFixed(2)} ${esc(a.currency)}</span>
      </button>`).join('');
    $('realRow').hidden = acc?.account_type !== 'real';
    $('allowReal').checked = app.allowReal;
    renderAction();
  }
  app.renderAccount = renderAccount;

  function renderAction() {
    app.renderChartBar?.();
    const btn = $('goBtn');
    const note = $('actionNote');
    const acc = app.account;
    const auto = $('auto').checked;
    note.className = 'action-note';
    btn.classList.remove('stop');
    if (!acc) {
      btn.disabled = true; btn.textContent = 'Connect to trade';
      note.textContent = 'Prices are live. Connect an account to place trades.';
      return;
    }
    if (engine.running) {
      btn.disabled = false; btn.textContent = 'Stop'; btn.classList.add('stop');
      const bot = app.currentBot();
      note.textContent = engine.busy ? 'Trading. Waiting for contracts to settle.' : bot.kind === 'speed' ? 'Waiting for the next matching tick.' : 'Running.';
      return;
    }
    if (acc.account_type === 'real' && !app.allowReal) {
      btn.disabled = true; btn.textContent = 'Real-money trades blocked';
      note.className = 'action-note warn';
      note.innerHTML = 'You’re on a real account. <button type="button" class="btn ghost" data-allow-real>Allow real-money trades</button>';
      return;
    }
    if (app.tradingStatus !== 'open') {
      btn.disabled = true; btn.textContent = app.tradingStatus === 'reconnecting' ? 'Reconnecting' : 'Connecting';
      note.textContent = app.tradingStatus === 'reconnecting' ? 'The trading connection dropped. Getting a fresh one from Deriv.' : '';
      return;
    }
    const w = ui.worst;
    const bot = app.currentBot();
    btn.textContent = auto || bot.kind === 'speed' ? 'Start' : bot.kind === 'digit' && bot.count > 1 ? `Place ${bot.count} trades` : 'Place trade';
    btn.disabled = !w || !w.ok;
    if (engine.stopReason) { note.className = 'action-note warn'; note.textContent = engine.stopReason; }
    else if (w && !w.ok) { note.className = 'action-note bad'; note.textContent = 'This setup can’t be placed. See the note above.'; }
    else note.textContent = w?.ok ? `${acc.account_type === 'demo' ? 'Demo' : 'Real'} account. ${w.batchCost.toFixed(2)} per batch.` : 'Pricing…';
  }
  app.renderAction = renderAction;
  $('auto').addEventListener('change', renderAction);

  $('goBtn').addEventListener('click', () => {
    if (engine.running) { engine.stop(); return; }
    const bot = app.currentBot();
    const risk = app.currentRisk();
    engine.stopReason = '';
    engine.resetMartingale();
    engine.start(bot, risk, { auto: $('auto').checked });
  });

  const openConnect = () => { $('connectDialog').showModal(); setTimeout(() => $(($('appId').value ? 'token' : 'appId')).focus(), 50); };
  $('acctBtn').addEventListener('click', () => {
    if (!app.account) { openConnect(); return; }
    $('acctDialog').showModal();
  });
  $('openConnect').addEventListener('click', openConnect);
  document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('acctList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-acct]');
    if (!b) return;
    const acc = app.accounts.find((a) => a.account_id === b.dataset.acct);
    if (acc && acc.account_id !== app.account?.account_id) app.selectAccount(acc);
  });
  $('logoutBtn').addEventListener('click', () => { $('acctDialog').close(); app.disconnect(); });

  function askReal() {
    $('realAcctName').textContent = app.account?.account_id || '';
    $('realDialog').returnValue = '';
    $('realDialog').showModal();
  }
  $('allowReal').addEventListener('click', (e) => {
    if ($('allowReal').checked) { e.preventDefault(); askReal(); }
    else { app.allowReal = false; renderAccount(); }
  });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-allow-real]')) askReal(); });
  app.askReal = askReal;
  $('realDialog').addEventListener('close', () => {
    if ($('realDialog').returnValue === 'confirm') {
      app.allowReal = true;
      engine.log(`Real-money trades allowed on ${app.account?.account_id}.`, 'warn');
    }
    renderAccount();
  });

  $('connectForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const appId = $('appId').value.trim();
    const token = $('token').value.trim();
    const err = $('connectError');
    err.hidden = true;
    if (!appId || !token) { err.textContent = 'Enter both your App ID and your personal access token.'; err.hidden = false; return; }
    $('connectBtn').disabled = true;
    $('connectBtn').textContent = 'Connecting…';
    try {
      await app.connect(appId, token);
      $('token').value = '';
      $('connectDialog').close();
    } catch (ex) {
      // Only errors that came back from Deriv are labelled as Deriv's; anything else is TickLab's own.
      err.textContent = ex instanceof ApiError
        ? `Deriv said: ${ex.message}${ex.status === 401 || ex.status === 403 ? ' Check the App ID and that the token has the trade scope.' : ''}`
        : `TickLab hit a problem while connecting (${ex.message}). Reload the page and try again.`;
      err.hidden = false;
    } finally {
      $('connectBtn').disabled = false;
      $('connectBtn').textContent = 'Connect account';
    }
  });

  // Change the chart's market. Auto Trade switches markets itself, so it passes stopBots: false.
  app.changeMarket = (symbol, { stopBots = true } = {}) => {
    if (stopBots) app.stopAll('Stopped because the market changed.');
    ui.finderRows = null; ui.finderPick = null;
    if (ui.setupId === 'finder') { ui.setupId = 'steady'; syncSimpleInput(); }
    $('ttOffset').value = '';
    $('finderList').innerHTML = '';
    $('finderRun').textContent = 'Price setups';
    $('market').value = symbol;
    return app.setMarket(symbol);
  };
  $('market').addEventListener('change', () => app.changeMarket($('market').value));

  // ---------- results ----------
  const BOT_LABEL = { manual: 'Manual', auto: 'Auto Trade', trend: 'Trend Breaker', scalp: 'Tick Scalper', speed: 'Speedbot', bulk: 'Bulk Trader', hybrid: 'Digit Hybrid', touch: 'Touch Hunter', jump: 'Jump Edge', jump2: 'Jump Edge 2.0', lab: 'Digit Lab' };
  function renderResults() {
    const s = engine.summary();
    const today = engine.todayPL;
    const cells = [
      ['P/L', `<span class="${s.pl > 0 ? 'pos' : s.pl < 0 ? 'neg' : ''}">${signed(s.pl)}</span>`, 'pl'],
      ['Won', s.won, 'won'], ['Lost', s.lost, 'lost'],
      ['Win rate', s.won + s.lost ? `${s.winRate.toFixed(0)}%` : '–', 'rate'],
      ['Staked', s.staked.toFixed(2), 'staked'], ['Payout', s.payout.toFixed(2), 'payout'],
      ['Today on this account', `<span class="${today > 0 ? 'pos' : today < 0 ? 'neg' : ''}">${signed(today)}</span>`, 'today'],
    ];
    $('stats').innerHTML = cells.map(([k, v, id]) => `<div class="stat"><dt>${k}</dt><dd data-stat="${id}">${v}</dd></div>`).join('');
    const tr = S.trackRecord(engine.txs);
    $('track').innerHTML = tr
      ? `<b>${(tr.rate * 100).toFixed(1)}% won</b> over ${tr.n} trade${tr.n > 1 ? 's' : ''} (± ${(tr.margin * 100).toFixed(1)}). Break-even for these payouts is <b>${(tr.breakEven * 100).toFixed(1)}%</b>. ${esc(tr.verdict)}`
      : 'After a few trades, this shows whether you’re beating break-even or just seeing luck.';
    const tb = $('txTable').querySelector('tbody');
    tb.innerHTML = engine.txs.length ? engine.txs.slice(0, 200).map((t) => `
      <tr data-status="${t.status}">
        <td>${t.time.toLocaleTimeString()}</td>
        <td>${esc(t.label)}${t.bot ? `<small class="t-bot">${esc(BOT_LABEL[t.bot] || t.bot)}</small>` : ''}</td>
        <td class="r">${t.buyPrice.toFixed(2)}</td>
        <td class="r">${t.payout.toFixed(2)}</td>
        <td class="r ${t.status === 'won' ? 'pos' : t.status === 'lost' ? 'neg' : ''}">${t.status === 'open' ? 'Open' : t.status === 'unknown' ? 'Check Deriv' : signed(t.profit)}</td>
        <td class="r">${esc(t.entry || '–')} / ${esc(t.exit || '–')}</td>
      </tr>`).join('') : '<tr class="tx-empty"><td colspan="6">No trades yet.</td></tr>';
    renderJournal();
    renderAction();
  }
  app.renderResults = renderResults;

  // Every bot's events, newest first, each tagged with the bot it came from.
  function renderJournal() {
    const all = Object.entries(app.engines).flatMap(([id, e]) => e.journal.map((j) => ({ ...j, bot: BOT_LABEL[id] || id })))
      .sort((a, b) => b.at - a.at).slice(0, 150);
    $('journal').innerHTML = all.length
      ? all.map((j) => `<li><time>${j.at.toLocaleTimeString()}</time><span class="${j.level}"><b class="j-bot">${esc(j.bot)}</b> ${esc(j.text)}</span></li>`).join('')
      : '<li><span class="muted">Nothing yet. Events appear here as you trade.</span></li>';
  }
  app.renderJournal = renderJournal;

  $('csvBtn').addEventListener('click', () => {
    const rows = engine.txs.map((t) => ({
      time: t.time.toISOString(), bot: BOT_LABEL[t.bot] || t.bot || '', account: t.account, symbol: t.symbol, contract_id: t.contractId, contract: t.label,
      stake: t.buyPrice.toFixed(2), payout: t.payout.toFixed(2), profit: t.profit.toFixed(2), status: t.status, entry_spot: t.entry, exit_spot: t.exit, batch: t.batch,
    }));
    const cols = ['time', 'bot', 'account', 'symbol', 'contract_id', 'contract', 'stake', 'payout', 'profit', 'status', 'entry_spot', 'exit_spot', 'batch'].map((k) => ({ key: k, label: k }));
    const blob = new Blob([S.toCSV(rows, cols)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ticklab-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------- first paint ----------
  renderBulkBarrier();
  renderSpeedFields();
  renderHybridNote();
  renderSetups();
  renderResults();
  renderAccount();
  renderMarket();
  window.addEventListener('resize', scheduleMarket);

  return { renderAccount, renderResults, renderAction, renderWorst, refreshAssessments, renderMarket };
}
