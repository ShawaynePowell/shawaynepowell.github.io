// Bot bar, per-bot pages and settings, per-bot results, and the leaderboard.
import * as S from './strategies.js';
import { marketName } from './market.js';
import { assess, TOUCH_MULTIPLES } from './engine.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
const PAGE_KEY = 'ticklab.page';
const CFG_KEY = (id) => `ticklab.bot.${id}`;

const ICON = {
  manual: '<path d="M7 3.5l11 8.2-4.6.9 2.9 5.6-2.3 1.2-2.9-5.6-3.5 3z"/>',
  trend: '<path d="M3 16l5-5 4 3 4-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 5h6v6z"/><path d="M3 20h18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 3"/>',
  scalp: '<path d="M13.5 2 5 13.5h6L10 22l9-12h-6.2z"/>',
  speed: '<path d="M12 5a9 9 0 0 0-9 9h3a6 6 0 0 1 12 0h3a9 9 0 0 0-9-9z"/><path d="M12 14l5-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="14" r="2"/>',
  bulk: '<rect x="4" y="13" width="16" height="4" rx="1.5"/><rect x="5.5" y="8" width="13" height="4" rx="1.5" opacity=".75"/><rect x="7" y="3" width="10" height="4" rx="1.5" opacity=".5"/>',
  hybrid: '<path d="M4 6h7v12H4z" opacity=".55"/><path d="M13 6h7v12h-7z"/>',
  touch: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2"/>',
  lab: '<path d="M9 3h6v2h-1v4.5l5.2 8.6A2 2 0 0 1 17.5 21h-11a2 2 0 0 1-1.7-2.9L10 9.5V5H9z"/>',
  board: '<path d="M7 4h10v3a5 5 0 0 1-10 0z"/><path d="M5 5H3v1.5A3.5 3.5 0 0 0 6.5 10M19 5h2v1.5A3.5 3.5 0 0 1 17.5 10" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 12h3v4h-3zM8 17h8v3H8z"/>',
};

export const BOTS = [
  { id: 'manual', name: 'Manual', color: '#8FD3FF', page: 'chart', bar: 'hl', desc: 'You tap Higher or Lower. Pick a duration (1 tick to 5 minutes) and a stake; every trade shows on the chart.' },
  { id: 'trend', name: 'Trend Breaker', color: '#C8F169', page: 'chart', bar: 'hl', desc: 'Draws support and resistance from swing points and trades when a candle closes through one. Works on 1-tick candles too.' },
  { id: 'scalp', name: 'Tick Scalper', color: '#FFB547', page: 'chart', bar: 'bot', generic: true, desc: 'Watches every tick. After a run of ticks in one direction, it buys a short Rise or Fall, with the run or against it.' },
  { id: 'speed', name: 'Speedbot', color: '#FF7AA8', page: 'digits', bar: 'bot', generic: true, desc: 'Buys one digit contract each time the latest tick matches your trigger, then waits for the result.' },
  { id: 'bulk', name: 'Bulk Trader', color: '#5FE0A6', page: 'digits', bar: 'bot', generic: true, desc: 'Buys several identical digit contracts on the same tick. They win or lose together.' },
  { id: 'hybrid', name: 'Digit Hybrid', color: '#7FB2FF', page: 'digits', bar: 'bot', generic: true, desc: 'Over A and Under B on the same tick, sized so either win nets your target. Both lose on the digits in between.' },
  { id: 'touch', name: 'Touch Hunter', color: '#FF8A5B', page: 'digits', bar: 'bot', generic: true, desc: 'A touch above and below the price within 5–10 ticks, sized so either touch nets your target.' },
  { id: 'lab', name: 'Digit Lab', color: '#E8ECF1', page: 'digits', bar: 'lab', desc: 'The last-digit meter, one-tap presets and the setup finder, which prices every digit setup on this market.' },
  { id: 'board', name: 'Leaderboard', color: '#F5D76E', page: 'board', bar: null, desc: 'Every bot’s results side by side.' },
];
const botById = (id) => BOTS.find((b) => b.id === id);

// ---------- settings schemas ----------
const CONTRACTS = [['DIGITDIFF', 'Differs'], ['DIGITMATCH', 'Matches'], ['DIGITOVER', 'Over'], ['DIGITUNDER', 'Under'], ['DIGITEVEN', 'Even'], ['DIGITODD', 'Odd']];
const digits = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => [String(a + i), String(a + i)]);
const noBarrier = (c) => c.contract === 'DIGITEVEN' || c.contract === 'DIGITODD';
const RISK = (two) => [
  { id: 'dailyLoss', label: 'Stop if down today by', type: 'number', value: 20, min: 0, step: 1, adv: true },
  { id: 'takeProfit', label: 'Stop when up by', type: 'number', value: 20, min: 0, step: 1, adv: true },
  { id: 'maxStake', label: 'Max stake per trade', type: 'number', value: 50, min: 0, step: 1, adv: true },
  { id: 'pause', label: 'Wait between trades, s', type: 'number', value: 1, min: 0, step: 0.5, adv: true },
  { id: 'martingale', label: 'Martingale: raise the stake after a loss', type: 'switch', value: false, adv: true },
  { id: 'steps', label: 'Recovery steps', type: 'number', value: 2, min: 1, max: 6, step: 1, adv: true, show: (c) => c.martingale },
  two
    ? { id: 'extra', label: 'Recovery extra', type: 'number', value: 1, min: 0, step: 0.5, adv: true, show: (c) => c.martingale }
    : { id: 'mult', label: 'Multiplier', type: 'number', value: 2, min: 1, step: 0.1, adv: true, show: (c) => c.martingale },
];
const SCHEMA = {
  scalp: [
    { id: 'run', label: 'Ticks in a row', type: 'select', value: '3', options: digits(1, 6) },
    { id: 'mode', label: 'Then buy', type: 'select', value: 'with', options: [['with', 'With the run'], ['against', 'Against the run']] },
    { id: 'ticks', label: 'Trade length', type: 'select', value: '1', options: [['1', '1 tick'], ['2', '2 ticks'], ['3', '3 ticks'], ['5', '5 ticks']] },
    { id: 'stake', label: 'Stake', type: 'number', value: 1, min: 0.35, step: 0.5 },
    ...RISK(false),
  ],
  speed: [
    { id: 'contract', label: 'Contract', type: 'select', value: 'DIGITDIFF', options: CONTRACTS },
    { id: 'digit', label: 'Digit', type: 'select', value: '5', options: digits(0, 9), show: (c) => !noBarrier(c) },
    { id: 'stake', label: 'Stake', type: 'number', value: 1, min: 0.35, step: 0.5 },
    { id: 'trigger', label: 'Buy when', type: 'select', value: 'every', options: [['every', 'Every tick'], ['digit', 'Last digit is'], ['run', 'Last few ticks all']] },
    { id: 'tdigit', label: 'Trigger digit', type: 'select', value: '5', options: digits(0, 9), show: (c) => c.trigger === 'digit' },
    { id: 'n', label: 'How many ticks', type: 'select', value: '3', options: digits(1, 6), show: (c) => c.trigger === 'run' },
    { id: 'cond', label: 'Were', type: 'select', value: 'odd', options: [['even', 'Even'], ['odd', 'Odd'], ['over', 'Over'], ['under', 'Under']], show: (c) => c.trigger === 'run' },
    { id: 'x', label: 'Than digit', type: 'select', value: '4', options: digits(0, 9), show: (c) => c.trigger === 'run' && (c.cond === 'over' || c.cond === 'under') },
    ...RISK(false),
  ],
  bulk: [
    { id: 'contract', label: 'Contract', type: 'select', value: 'DIGITOVER', options: CONTRACTS },
    { id: 'digit', label: 'Digit', type: 'select', value: '1', options: digits(0, 9), show: (c) => !noBarrier(c) },
    { id: 'stake', label: 'Stake each', type: 'number', value: 1, min: 0.35, step: 0.5 },
    { id: 'count', label: 'Contracts per batch', type: 'number', value: 3, min: 1, max: 20, step: 1 },
    ...RISK(false),
  ],
  hybrid: [
    { id: 'a', label: 'Over', type: 'select', value: '5', options: digits(0, 8) },
    { id: 'b', label: 'Under', type: 'select', value: '4', options: digits(1, 9) },
    { id: 'target', label: 'Profit per win', type: 'number', value: 1, min: 0.1, step: 0.5 },
    ...RISK(true),
  ],
  touch: [
    { id: 'mult', label: 'Distance', type: 'select', value: '1.6', options: TOUCH_MULTIPLES.map((m) => [String(m), `${m}× tick spread`]) },
    { id: 'ticks', label: 'Within', type: 'select', value: '5', options: digits(5, 10).map(([v]) => [v, `${v} ticks`]) },
    { id: 'target', label: 'Profit per win', type: 'number', value: 1, min: 0.1, step: 0.5 },
    ...RISK(true),
  ],
};

export function initBots(app) {
  const { market, pricer } = app;
  const st = { page: 'manual', cfg: {}, odds: {}, oddsSeq: 0 };

  // ---------- config persistence ----------
  for (const id of Object.keys(SCHEMA)) {
    const defaults = Object.fromEntries(SCHEMA[id].map((f) => [f.id, f.value]));
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CFG_KEY(id)) || '{}'); } catch { /* storage off */ }
    st.cfg[id] = { ...defaults, ...saved };
  }
  const saveCfg = (id) => { try { localStorage.setItem(CFG_KEY(id), JSON.stringify(st.cfg[id])); } catch { /* storage off */ } };

  /** Turn a bot's settings into what the engine runs. */
  function botFor(id) {
    const c = st.cfg[id];
    const digit = (ct, d) => (ct === 'DIGITOVER' ? Math.min(8, d) : ct === 'DIGITUNDER' ? Math.max(1, d) : d);
    if (id === 'scalp') return { kind: 'scalp', run: +c.run, mode: c.mode, ticks: +c.ticks, stake: +c.stake };
    if (id === 'speed') {
      const trigger = c.trigger === 'every' ? { mode: 'every' } : c.trigger === 'digit' ? { mode: 'digit', digit: +c.tdigit } : { mode: 'run', n: +c.n, cond: c.cond, x: +c.x };
      return { kind: 'speed', contract_type: c.contract, barrier: noBarrier(c) ? null : digit(c.contract, +c.digit), duration: 1, stake: +c.stake, trigger };
    }
    if (id === 'bulk') return { kind: 'digit', contract_type: c.contract, barrier: noBarrier(c) ? null : digit(c.contract, +c.digit), duration: 1, stake: +c.stake, count: Math.min(20, Math.max(1, Math.round(+c.count))) };
    if (id === 'hybrid') return { kind: 'hybrid', a: +c.a, b: +c.b, target: +c.target };
    if (id === 'touch') return { kind: 'touch2', offset: market.sigma(100) * +c.mult, duration: +c.ticks, target: +c.target };
    return null;
  }
  function riskFor(id) {
    const c = st.cfg[id];
    return {
      martingale: !!c.martingale, maxSteps: Math.max(1, Math.round(+c.steps || 1)), multiplier: Math.max(1, +c.mult || 2), extra: Math.max(0, +c.extra || 0),
      maxStake: Math.max(0, +c.maxStake || 0), dailyLoss: Math.max(0, +c.dailyLoss || 0), takeProfit: Math.max(0, +c.takeProfit || 0),
      pauseMs: Math.max(0, +c.pause || 0) * 1000, stopOnBust: true,
    };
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
    if (b.id === 'scalp') app.trade?.setInterval(0); // the scalper lives on the 1-tick chart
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
      : `<input id="${fid}" data-f="${f.id}" type="number" inputmode="decimal" value="${esc(c[f.id])}" ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} step="${f.step ?? 1}">`;
    return `<div class="field"><label for="${fid}">${esc(f.label)}</label>${input}</div>`;
  }
  function renderCard() {
    const id = st.page;
    if (!SCHEMA[id]) return;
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
      <div class="fields two">${nums(main)}</div>
      <div class="bot-live" id="botLive"></div>
      <p class="odds-line" id="botOdds" aria-live="polite"></p>
      <details class="more"${wasOpen ? ' open' : ''}><summary>Limits and martingale</summary>
        <div class="fields two">${nums(adv)}</div>${sw(adv)}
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
    const affectsLayout = SCHEMA[id].some((x) => x.show) && e.type === 'change';
    if (affectsLayout) { renderCard(); document.getElementById(`cfg-${id}-${f.id}`)?.focus(); }
    priceSoon();
  }
  ['botCardChart', 'botCardDigits'].forEach((h) => { $(h).addEventListener('input', onCfgInput); $(h).addEventListener('change', onCfgInput); });

  // ---------- odds + worst case ----------
  let priceTimer = 0;
  function priceSoon() { clearTimeout(priceTimer); priceTimer = setTimeout(priceNow, 300); }
  async function priceNow() {
    const id = st.page;
    if (!SCHEMA[id] || market.quotes.length < 20) return;
    const bot = botFor(id);
    const my = ++st.oddsSeq;
    let a;
    if ((bot.stake !== undefined && !(bot.stake >= S.MIN_STAKE))) a = { ok: false, reason: `Stake must be at least ${S.MIN_STAKE.toFixed(2)}.` };
    else if (bot.kind === 'touch2' && !(bot.offset > 0)) a = { ok: false, reason: 'Waiting for enough ticks to measure the tick spread.' };
    else a = await assess({ bot, risk: riskFor(id), pricer, market, currency: app.account?.currency || 'USD' });
    if (my !== st.oddsSeq) return;
    st.odds[id] = a;
    renderOdds();
    renderBotBar();
  }
  setInterval(() => { if (!document.hidden && SCHEMA[st.page]) priceNow(); }, 15000);

  function renderOdds() {
    const id = st.page, a = st.odds[id], box = $('botOdds'), worst = $('botWorst');
    if (!box) return;
    box.className = 'odds-line';
    if (!a) { box.textContent = 'Pricing…'; if (worst) worst.innerHTML = ''; return; }
    if (!a.ok) { box.className = 'odds-line refuse'; box.textContent = a.reason; if (worst) worst.innerHTML = ''; return; }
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
      box.innerHTML = `<div class="ticks-strip" aria-label="Last 12 tick moves">${arrows}</div>
        <p>Current run: <b>${run} ${dir > 0 ? 'up' : dir < 0 ? 'down' : ''}</b> of ${need} needed${run >= need ? ' · <b class="go">signal</b>' : ''}</p>`;
    } else {
      const d = market.digits().slice(-12);
      box.innerHTML = `<div class="ticks-strip digits" aria-label="Last 12 digits">${d.map((x, i) => `<i class="${i === d.length - 1 ? 'now' : ''}">${x}</i>`).join('')}</div>`;
    }
  }
  market.on((type) => { if (type === 'tick' && SCHEMA[st.page]) renderLive(); if (type === 'history') priceSoon(); });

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
      ${tr && n >= 1 ? `<p class="bh-verdict">${esc(tr.verdict)}</p>` : ''}`;
  }

  // ---------- run bar for generic bots ----------
  function renderBotBar() {
    const id = st.page; if (!SCHEMA[id]) return;
    const eng = app.engines[id], acc = app.account, a = st.odds[id];
    const note = $('botNote'), start = $('botStart'), once = $('botOnce');
    const other = app.runningBot();
    note.className = 'action-note';
    let can = !!acc && app.tradingStatus === 'open' && !!a?.ok;
    if (!acc) { note.textContent = 'Live prices. Connect your Deriv account to run bots.'; can = false; }
    else if (acc.account_type === 'real' && !app.allowReal) { can = false; note.className = 'action-note warn'; note.innerHTML = 'You’re on a real account. <button type="button" class="btn ghost" data-allow-real>Allow real-money trades</button>'; }
    else if (app.tradingStatus !== 'open') { note.textContent = 'Connecting to your account…'; can = false; }
    else if (eng.running) note.textContent = eng.busy ? 'Trade open. Waiting for the result…' : id === 'scalp' ? 'Watching ticks for the next run…' : id === 'speed' ? 'Waiting for a tick that matches the trigger…' : 'Running…';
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
    if (e.target.id === 'clearHist') app.clearHistory();
  });

  // ---------- render all ----------
  function renderAll() { renderBar(); renderHead(); renderBotBar(); renderBoard(); if (SCHEMA[st.page]) renderCard(); app.renderTradesList?.(); }
  app.renderBots = () => { renderBar(); renderHead(); renderBotBar(); renderBoard(); app.renderTradesList?.(); };
  const prevAccount = app.renderAccount;
  app.renderAccount = () => { prevAccount?.(); renderBotBar(); };

  let start = 'manual';
  try { start = localStorage.getItem(PAGE_KEY) || start; } catch { /* storage off */ }
  setPage(botById(start) ? start : 'manual');
}
