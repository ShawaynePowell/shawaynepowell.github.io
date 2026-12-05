// Boot: sockets, market, engine, UI, and the account/connection flow.
import { DerivSocket, PatAuth, PUBLIC_WS_URL, listAccounts, getOtpUrl } from './api.js?v=4c9f8961d2';
import { Market, Pricer, MarketHub, MARKETS } from './market.js?v=4c9f8961d2';
import { rankStrength } from './strength.js?v=4c9f8961d2';
import { Engine } from './engine.js?v=4c9f8961d2';
import { initUI } from './ui.js?v=4c9f8961d2';
import { initTrade } from './trade.js?v=4c9f8961d2';
import { initBots } from './bots.js?v=4c9f8961d2';

const AUTH_KEY = 'ticklab.auth'; // sessionStorage only: gone when the tab closes
const MARKET_KEY = 'ticklab.market';

const $ = (id) => document.getElementById(id);

function setConn(text, cls) {
  const el = $('conn');
  el.textContent = text;
  el.className = `conn ${cls || ''}`;
}

const app = {
  auth: null, accounts: [], account: null, trading: null, balance: null, allowReal: false, tradingStatus: 'idle',
};

const publicSocket = new DerivSocket({
  name: 'public',
  getUrl: async () => PUBLIC_WS_URL,
  onStatus: (s, delay) => {
    if (s === 'open') setConn('Live', 'ok');
    else if (s === 'reconnecting') setConn(`Reconnecting in ${Math.round(delay / 1000)} s`, 'bad');
    else if (s === 'connecting') setConn('Connecting');
  },
});

app.market = new Market(publicSocket);
app.pricer = new Pricer(publicSocket);
app.hub = new MarketHub(publicSocket);
// One engine per bot, all sharing one trade history (each trade is tagged with its bot).
export const BOT_IDS = ['manual', 'engine', 'auto', 'trend', 'scalp', 'speed', 'bulk', 'hybrid', 'touch', 'jump', 'jump2', 'peak', 'lab'];
const TX_KEY = 'ticklab.txs.v1';
const sharedTxs = [];
try {
  for (const t of JSON.parse(localStorage.getItem(TX_KEY) || '[]')) sharedTxs.push({ ...t, time: new Date(t.time) });
} catch { /* storage off or corrupt */ }
const sharedJournal = [];
let saveTimer = 0;
function saveTxs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(TX_KEY, JSON.stringify(sharedTxs.filter((t) => t.status === 'won' || t.status === 'lost').slice(0, 600))); } catch { /* storage full or off */ }
  }, 500);
}
const engineOpts = (botId) => ({
  botId, txs: sharedTxs, journal: sharedJournal,
  market: app.market,
  pricer: app.pricer,
  getTrading: () => (app.tradingStatus === 'open' ? app.trading : null),
  getAccount: () => app.account,
  getBalance: () => app.balance,
  isRealAllowed: () => app.allowReal,
  onChange: () => { app.renderResults?.(); app.renderBots?.(); },
  onJournal: () => app.renderJournal?.(),
  onContract: (poc) => app.onContract?.(poc),
  onTrade: (kind, tx) => { app.onTrade?.(kind, tx); if (kind === 'settled') saveTxs(); },
  marketFor: (sym) => (sym === app.market.symbol ? app.market : app.hub.get(sym)),
});
app.engines = Object.fromEntries(BOT_IDS.map((id) => [id, new Engine(engineOpts(id))]));
app.engine = app.engines.lab; // the Digit Lab page (ui.js) and the shared Results panel
app.txs = sharedTxs;
// Clear settled trades (all, or one bot's). Open trades stay: they still settle and report.
// which: null = every bot, a bot id, or a function (bot id) → true to clear.
app.clearHistory = (which = null) => {
  const hit = typeof which === 'function' ? which : (b) => !which || b === which;
  for (let i = sharedTxs.length - 1; i >= 0; i--) {
    const t = sharedTxs[i];
    if (t.status !== 'open' && hit(t.bot)) sharedTxs.splice(i, 1);
  }
  saveTxs(); app.renderResults?.(); app.renderBots?.();
};
// Close an open contract early: sell it back to Deriv at the market price.
app.sellContract = async (contractId) => {
  const sock = app.tradingStatus === 'open' ? app.trading : null;
  if (!sock) throw new Error('Trading connection isn’t open.');
  const r = await sock.send({ sell: contractId, price: 0 });
  app.engine.log(`Closed contract ${contractId} early for ${Number(r.sell?.sold_for ?? 0).toFixed(2)}.`, 'warn');
  return r.sell;
};
// Strength of every market (how one-sided its recent ticks were). The scanner streams them while a page needs it.
app.scanOn = false;
app.setScan = (on) => {
  if (on === app.scanOn) return;
  app.scanOn = on;
  app.hub.only(on ? MARKETS.map((m) => m.symbol) : [], 'scan');
};
app.strengths = () => rankStrength(MARKETS.map(({ symbol }) => {
  const m = symbol === app.market.symbol ? app.market : app.hub.markets.get(symbol);
  return { symbol, quotes: m ? m.quotes.slice(-400) : [] };
}));
app.runningBot = () => BOT_IDS.find((id) => app.engines[id].running) || null;
app.stopAll = (reason) => BOT_IDS.forEach((id) => app.engines[id].running && app.engines[id].stop(reason));

app.setMarket = (symbol) => {
  try { localStorage.setItem(MARKET_KEY, symbol); } catch { /* storage off */ }
  app.pricer.clear();
  app.hub.setExclude(symbol);
  return app.market.setSymbol(symbol);
};

app.connect = async (appId, token) => {
  const auth = new PatAuth(appId, token);
  const accounts = await listAccounts(auth); // throws ApiError with Deriv's message
  if (!accounts.length) throw new Error('This token has no Options trading accounts. Create one on Deriv, then try again.');
  app.auth = auth;
  app.accounts = accounts;
  try { sessionStorage.setItem(AUTH_KEY, JSON.stringify({ appId: auth.appId, token: auth.token })); } catch { /* storage off */ }
  const demo = accounts.find((a) => a.account_type === 'demo' && a.status !== 'inactive') || accounts.find((a) => a.account_type === 'demo');
  await app.selectAccount(demo || accounts[0]);
};

app.selectAccount = async (acc) => {
  app.stopAll('Stopped because the account changed.');
  app.trading?.close();
  app.allowReal = false; // the real-money switch resets on every account change
  app.account = acc;
  app.balance = acc.balance;
  app.tradingStatus = 'connecting';
  BOT_IDS.forEach((id) => app.engines[id].resetMartingale());
  app.engine.log(`Using ${acc.account_type} account ${acc.account_id}.`);
  app.renderAccount?.();
  const auth = app.auth;
  const sock = new DerivSocket({
    name: 'trading',
    getUrl: () => getOtpUrl(auth, acc.account_id), // a fresh one-time URL on every (re)connect
    onStatus: (s) => {
      if (app.trading !== sock) return;
      app.tradingStatus = s;
      if (s === 'reconnecting') app.engine.log('Trading connection dropped. Reconnecting with a fresh one-time URL.', 'warn');
      app.renderAccount?.();
    },
  });
  app.trading = sock;
  try {
    await sock.connect();
    await sock.subscribe({ balance: 1 }, (msg) => {
      if (msg.balance && app.trading === sock) { app.balance = msg.balance.balance; app.renderAccount?.(); }
    });
  } catch (e) {
    if (app.trading === sock) app.engine.log(`Couldn’t open trading for ${acc.account_id}: ${e.message}`, 'error');
  }
  app.ui && app.refresh?.();
};

app.disconnect = () => {
  app.stopAll('Stopped: account disconnected.');
  app.trading?.close();
  app.trading = null;
  app.auth = null;
  app.account = null;
  app.accounts = [];
  app.allowReal = false;
  app.tradingStatus = 'idle';
  try { sessionStorage.removeItem(AUTH_KEY); } catch { /* storage off */ }
  app.renderAccount?.();
};

const views = initUI(app);
const trade = initTrade(app);
app.trade = trade;
initBots(app);
app.refresh = () => { views.refreshAssessments(); views.renderWorst(); trade.priceNow(); trade.renderChartBar(); };

let symbol = 'R_100';
try { symbol = localStorage.getItem(MARKET_KEY) || symbol; } catch { /* storage off */ }
$('market').value = symbol;
if ($('market').value !== symbol) { symbol = 'R_100'; $('market').value = symbol; }
publicSocket.connect().catch(() => {});
app.setMarket(symbol);

// Restore a session in this tab (token lives in sessionStorage only).
try {
  const saved = JSON.parse(sessionStorage.getItem(AUTH_KEY) || 'null');
  if (saved?.appId && saved?.token) {
    $('appId').value = saved.appId;
    app.connect(saved.appId, saved.token).catch((e) => {
      sessionStorage.removeItem(AUTH_KEY);
      const err = $('connectError');
      err.textContent = `Deriv said: ${e.message}`;
      err.hidden = false;
    });
  }
} catch { /* storage off */ }

