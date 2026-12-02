# TickLab

A mobile-first web app for trading Deriv synthetic indices (Volatility 10–100 and the 1-second versions) with your own Deriv account. It shows a live price, the last 16 digits and a 10-channel digit meter. Every setup shows its win rate and its cost per $100 staked before you trade.

TickLab uses only the **new Deriv API**: REST at `api.derivws.com` plus one-time-password (OTP) WebSocket URLs. There's no legacy `ws.derivws.com/websockets/v3`, no `app_id` query string and no `authorize` message.

> **Read this first.** Every contract in TickLab has a cost built into its price. A high win rate means smaller wins, not profit. Last digits on synthetic indices are random, and past frequencies don’t predict the next tick. Start on a demo account.

## 1. Get an App ID and a personal access token

1. Sign in at **developers.deriv.com** with your Deriv account.
2. Register an application as a **PAT app** (personal access token app). Deriv shows its **App ID**. You don't need a redirect URL for a PAT app.
3. Generate a **personal access token** with the **`trade`** scope. Copy it when it's shown, because you may not see it again.
4. Make sure you have an Options trading account. A demo account is enough to start.

Deriv's menu names change from time to time. If you can't find these screens, look under the dashboard or apps section of developers.deriv.com, or see the Authentication page in the docs.

In TickLab, tap **Connect** (top right). The sheet repeats these steps; paste the App ID and token and tap **Connect account**. TickLab lists your demo and real accounts and opens the demo account first.

**Where the token lives:** only in `sessionStorage` for that browser tab. It's sent only to Deriv, in the `Authorization` header, and is cleared when you close the tab or tap **Disconnect**. It is never written to disk, logs or git. You can revoke it on Deriv at any time.

**Real money:** trades on a real account stay blocked until you switch on **Allow real-money trades** and confirm in the dialog. The switch turns off again whenever you change account.

## 2. Put it online

TickLab is a folder of static files (`public/`). Deriv supplies the trading API but doesn't host websites, so you need somewhere to serve these files for your phone to open them. The app talks to Deriv directly from your browser: Deriv's REST API sends CORS headers for any site, and market data and trading use WebSockets. So **any static host works** and no server of your own is needed.

**Option A: Cloudflare Pages (free; also deploys the optional relay)**

```bash
npx wrangler login
```

```bash
npx wrangler pages deploy public --project-name ticklab
```

Run these from the project root. `wrangler login` opens a browser for you to approve. The first deploy prints a `https://ticklab-xxx.pages.dev` link. On a machine without a browser, create an API token instead (Cloudflare dashboard → My Profile → API Tokens, with **Account → Cloudflare Pages → Edit**) and run `CLOUDFLARE_API_TOKEN=<token> npx wrangler pages deploy public --project-name ticklab`.

**Option B: GitHub Pages or Netlify (free).** Run `python3 tools/publish.py <folder>` and publish that folder; it version-stamps every script so phones never mix a new page with cached old files. With Netlify you can drag the folder onto app.netlify.com/drop.

**Option C: just your computer.** Run `npm run serve` and open http://localhost:4173. Your phone can't reach that unless it's on the same network.

### The optional relay (`functions/api/[[path]].js`)

If a direct call to `api.derivws.com` ever fails (a browser extension, a corporate network, a future CORS change), the app retries through a same-origin `/api/...` relay. That relay only exists on Cloudflare Pages. It forwards **only**:

- `GET /trading/v1/options/accounts`
- `POST /trading/v1/options/accounts/{account_id}/otp`

It copies only the `Authorization` and `Deriv-App-ID` headers, stores nothing and logs nothing. WebSockets always go straight to Deriv:

- public data: `wss://api.derivws.com/trading/v1/options/ws/public`
- trading: the OTP URL from the second route (single use, so TickLab asks for a fresh one on every reconnect).

## 3. Add TickLab to your phone's home screen

- **iPhone (Safari):** open your `pages.dev` link, tap **Share**, then **Add to Home Screen**.
- **Android (Chrome):** open the link, tap the **⋮** menu, then **Add to Home screen** (or **Install app**).

It opens full screen with the TickLab icon. You'll enter your token again in each new session, because it's kept only for the session.

## What's inside

**Bots.** Pick a bot from the bar at the top. Each one has its own page, settings, Start/Stop button and results:

| Bot | What it does |
|---|---|
| **Manual** | You tap Higher or Lower. Durations from 1 tick to 5 minutes, optional take-profit, barrier distance and "both sides". |
| **Trend Breaker** | Draws support and resistance from swing points and trades when a candle closes through a line with 3+ touches. Candles of 1 tick, 5s, 15s or 1m; can watch all markets. |
| **Tick Scalper** | Watches every tick. After N ticks in a row the same way, buys a 1–5 tick Rise or Fall with the run or against it. |
| **Speedbot** | One digit contract per tick that matches a trigger (every tick, a digit, or a run of even/odd/over/under). |
| **Bulk Trader** | Several identical digit contracts on the same tick. |
| **Digit Hybrid** | Over A + Under B on the same tick, sized so either win nets your target. |
| **Touch Hunter** | Touch above and below within 5–10 ticks, sized so either touch nets your target. |
| **Digit Lab** | Last-digit meter, presets and the setup finder. |
| **Leaderboard** | Every bot's P/L, win rate against break-even and P/L curve, plus Summary, Transactions (CSV) and Journal. |

One bot runs at a time (manual trades are always allowed), which keeps TickLab inside Deriv's request limits. Every trade pops up when it's bought and when it wins or loses, and trade history is kept in this browser so the Leaderboard survives a reload.

**Markets:** Volatility 10–100, Volatility 10–100 (1s), Bull Market and Bear Market.

### The maths

- **Higher/Lower odds** come from Deriv's own prices. Each trade is priced together with the opposite trade at the same barrier (Lower at the Higher barrier, and vice versa); the two should add to 100%, and the excess is Deriv's margin, which TickLab strips out. Rows marked ≈ use this. Live R_100 Rise/Fall costs about 2.3 per $100.
- **Trend lines don't change the odds.** A break is a chart pattern. Synthetic indices move at random, so every auto trade carries the same estimated cost as a manual one.

- **Cost per $100** = (1 − p × R) × 100, where p is the win chance and R is payout ÷ stake. It's exact for digit contracts, where each last digit has a 1 in 10 chance.
- **Touch odds** come from Deriv's own touch and no-touch prices at the same barrier, with the margin removed. These rows are marked ≈.
- **Two-leg sizing:** X = target ÷ (1 − 1/R₁ − 1/R₂), and stakeᵢ = ceil to the cent of X ÷ Rᵢ (minimum 0.35). If the denominator is 0 or less, TickLab refuses and explains why.
- Payouts round to the cent, so small stakes cost slightly more per $100. TickLab prices at your actual stake.

## Develop and test

```bash
npm install
```

```bash
npm test
```

```bash
npm run e2e
```

```bash
npm run serve
```

`npm test` runs the unit tests for `strategies.js` and `trend.js` (node:test). `npm run e2e` runs the Playwright tests against a mocked Deriv API (`tests/mock-deriv.js`). `npm run serve` serves `public/` on http://localhost:4173. Connecting works there too, because the app calls Deriv directly.

```
public/index.html            app shell
public/styles.css            design tokens + components
public/js/api.js             REST + WebSocket wrapper (req_id promises, streams, ping, reconnect)
public/js/market.js          ticks, last-digit stats, volatility, quotes, multi-market hub
public/js/trend.js           pure: candles from ticks, swing points, trend lines, breaks
public/js/chart.js           canvas chart, drawings, open-trade overlay
public/js/trade.js           Chart tab: Higher/Lower, both sides, auto, open trades
public/js/strategies.js      pure functions: win sets, sizing, odds, expected value, risk
public/js/engine.js          batch runner, martingale, risk checks, auto loop, Speedbot trigger
public/js/ui.js              Digits tab, account, results
public/js/app.js             boot
functions/api/[[path]].js    optional Cloudflare Pages Function relay (fallback)
```

## Backtesting (does a strategy actually win?)

The `tools/` scripts replay real Deriv history through the app's own `trend.js` with Deriv's real payouts:

```bash
mkdir -p data && for s in R_100 1HZ100V R_75 1HZ75V R_50 RDBULL RDBEAR 1HZ10V; do node tools/fetch-history.mjs data $s 20; node tools/fetch-candles.mjs data $s 8; done
```

```bash
node tools/fetch-payouts.mjs data
```

```bash
npm run backtest
```

```bash
node tools/backtest-candles.mjs data
```

The tick test tunes settings on the first half of the history and checks them on the unseen second half. The candle test runs about 11 days per market and compares the strategy with picking Higher or Lower at random at the same moments.

Results from 2 December 2026 (8 markets): every setting won about 50% of the time, the same as the random baseline, against a break-even of 51.2% (Rise/Fall pays 1.953×). That's a loss of about 2–3 cents per $1 staked. The setting that looked best on the tuning half (61% won) fell to 52.8% ± 7.7 on the unseen half, and tuning results didn't predict unseen results (correlation −0.07). The Results panel's track record does the same check on your own trades.

**OAuth later:** `PatAuth` in `api.js` is the only place that builds auth headers. A multi-user version can add an `OAuthAuth` class that returns `Authorization: Bearer <access token>`. Deriv requires the PKCE code-for-token exchange at `auth.deriv.com/oauth2/token` to happen server-side, which would be a new Pages Function route. Deriv issues no refresh tokens, so users sign in again when `expires_in` runs out.

TickLab is not affiliated with Deriv.
