// End-to-end tests against a mocked Deriv API (fake fetch + WebSocket shaped like the new API's schemas).
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const mock = fileURLToPath(new URL('./mock-deriv.js', import.meta.url));

test.beforeEach(async ({ page }, info) => {
  if (info.title.includes('take profit')) await page.addInitScript(() => { window.__mockConfig = { itm: true, timeScale: 0.05 }; });
  await page.addInitScript({ path: mock });
  await page.goto('/');
  await expect(page.locator('#cPrice')).toHaveText(/^\d/);
});

const digits = (page) => page.click('[data-bot="lab"]');
const board = (page) => page.click('[data-bot="board"]'); // Results live on the Leaderboard page

async function connect(page, token = 'pat_good') {
  await page.click('#openConnect');
  await page.fill('#appId', '12345');
  await page.fill('#token', token);
  await page.click('#connectBtn');
  if (token === 'pat_good') {
    await expect(page.locator('#acctBadge')).toHaveText('Demo');
    await expect(page.locator('#connectDialog')).toBeHidden(); // the page is inert while the sheet is open
  }
}

test('bad token shows Deriv’s error', async ({ page }) => {
  await connect(page, 'pat_wrong');
  await expect(page.locator('#connectError')).toContainText('The token is invalid or has expired.');
  await expect(page.locator('#connectPanel')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('ticklab.auth'))).toBeNull();
});

test('good token lists demo and real accounts and opens demo first', async ({ page }) => {
  await connect(page);
  await expect(page.locator('#acctBadge')).toHaveText('Demo');
  await expect(page.locator('#goBtn')).toHaveText('Place trade');
  await page.click('#acctBtn');
  const opts = page.locator('.acct-opt');
  await expect(opts).toHaveCount(2);
  await expect(page.locator('[data-acct="ROT90001234"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-acct="ROT10005678"]')).toContainText('Real');
  const m = await page.evaluate(() => window.__mock);
  expect(m.restCalls.every((c) => c.appId === '12345' && c.hasAuth)).toBe(true);
  expect(m.restCalls.some((c) => c.method === 'POST' && c.path.endsWith('/ROT90001234/otp'))).toBe(true);
  expect(m.sent.some((s) => 'authorize' in s.req)).toBe(false);
  expect(m.sent.some((s) => s.kind === 'trading' && s.req.balance === 1 && s.req.subscribe === 1)).toBe(true);
});

test('presets show live win rate and cost per $100', async ({ page }) => {
  await digits(page);
  const steady = page.locator('[data-setup="steady"]');
  await expect(steady.locator('[data-k="win"]')).toHaveText('90%');
  await expect(steady.locator('[data-k="cost"]')).toHaveText('1.90'); // 1.09 payout on 1.00: (1 − 0.9 × 1.09) × 100
  const balanced = page.locator('[data-setup="balanced"]');
  await expect(balanced.locator('[data-k="win"]')).toHaveText('80%');
  await expect(balanced.locator('[data-k="cost"]')).toHaveText('1.60');
  await expect(page.locator('[data-setup="touch"] [data-k="win"]')).toHaveText(/^≈\d+%$/);
  await expect(page.locator('[data-setup="touch"]')).toContainText('from Deriv’s prices');
  const proposals = await page.evaluate(() => window.__mock.sent.filter((s) => s.req.proposal));
  expect(proposals.every((s) => s.req.underlying_symbol && !('symbol' in s.req))).toBe(true);
});

test('finder ranks rows by win rate and Use loads one', async ({ page }) => {
  await digits(page);
  await expect(page.locator('.frow').first()).toBeVisible();
  await page.click('#finderMore');
  const wins = await page.locator('.frow [data-k="win"]').allTextContents();
  const nums = wins.map((w) => parseFloat(w.replace('≈', '')));
  expect(nums.length).toBeGreaterThan(15);
  for (let i = 1; i < nums.length; i++) expect(nums[i]).toBeLessThanOrEqual(nums[i - 1]);
  await expect(page.locator('.frow.lowest')).toHaveCount(1);
  await page.click('#finderMin [data-min="90"]');
  const high = await page.locator('.frow [data-k="win"]').allTextContents();
  expect(high.every((w) => parseFloat(w.replace('≈', '')) >= 90)).toBe(true);
  await page.click('#finderMin [data-min="70"]');
  await page.click('[data-use="DIGITOVER-2"]');
  const pick = page.locator('[data-setup="finder"]');
  await expect(pick).toHaveAttribute('aria-checked', 'true');
  await expect(pick).toContainText('Over 2');
  await expect(pick.locator('[data-k="win"]')).toHaveText('70%');
});

test('a Touch + Touch batch settles and updates the stats', async ({ page }) => {
  await connect(page);
  await digits(page);
  await page.click('[data-setup="touch"]');
  await expect(page.locator('#sStakeLabel')).toHaveText('Profit per win');
  await expect(page.locator('#simpleWorst')).toContainText('If every step loses');
  await expect(page.locator('#goBtn')).toBeEnabled();
  await page.click('#goBtn');
  await expect(page.locator('#botHead dd').nth(1)).toHaveText('1 / 1', { timeout: 10_000 });
  await board(page);
  await expect(page.locator('[data-stat="won"]')).toHaveText('1', { timeout: 10_000 });
  await expect(page.locator('[data-stat="lost"]')).toHaveText('1');
  const pl = parseFloat((await page.locator('[data-stat="pl"]').textContent()).replace('+', ''));
  expect(pl).toBeGreaterThanOrEqual(1);   // target 1.00, stakes rounded up to the cent
  expect(pl).toBeLessThan(1.1);
  const buys = await page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy).map((s) => s.req.parameters));
  expect(buys.map((b) => b.contract_type)).toEqual(['ONETOUCH', 'ONETOUCH']);
  expect(buys.map((b) => b.barrier[0]).sort()).toEqual(['+', '-']);
  expect(buys.every((b) => b.underlying_symbol === 'R_100' && b.duration === 5 && b.duration_unit === 't')).toBe(true);
  await page.click('#tab-tx');
  await expect(page.locator('#txTable tbody tr')).toHaveCount(2);
  await expect(page.locator('#txTable tbody')).toContainText('Touch +');
});

test('a real account is blocked until allowed, and the switch resets on account change', async ({ page }) => {
  await connect(page);
  await page.click('#acctBtn');
  await page.click('[data-acct="ROT10005678"]');
  await page.click('#acctDialog button[value="close"]');
  await expect(page.locator('#acctBadge')).toHaveText('Real');
  await expect(page.locator('#btnHigher')).toBeDisabled();
  await expect(page.locator('#btnLower')).toBeDisabled();
  await expect(page.locator('#chartNote')).toContainText('real account');
  await page.click('#chartNote [data-allow-real]');
  await expect(page.locator('#realDialog')).toBeVisible();
  await page.click('#realDialog button[value="cancel"]');
  await expect(page.locator('#btnHigher')).toBeDisabled();
  await page.click('#chartNote [data-allow-real]');
  await page.click('#realConfirm');
  await expect(page.locator('#btnHigher')).toBeEnabled();
  await digits(page);
  await expect(page.locator('#goBtn')).toBeEnabled();
  await expect(page.locator('#goBtn')).toHaveText('Place trade');
  await page.click('[data-bot="manual"]');
  // switching away and back turns it off again
  await page.click('#acctBtn');
  await page.click('[data-acct="ROT90001234"]');
  await page.click('[data-acct="ROT10005678"]');
  await expect(page.locator('#allowReal')).not.toBeChecked();
  await page.click('#acctDialog button[value="close"]');
  await expect(page.locator('#btnHigher')).toBeDisabled();
  await expect(page.locator('#goBtn')).toBeDisabled();
});

test('a dropped trading socket reconnects with a fresh one-time URL', async ({ page }) => {
  await connect(page);
  await expect(page.locator('#goBtn')).toHaveText('Place trade');
  await page.evaluate(() => window.__mock.sockets.find((s) => s.kind === 'trading' && s.readyState === 1).dropForTest());
  await expect(page.locator('#goBtn')).toHaveText('Place trade', { timeout: 8000 });
  const otps = await page.evaluate(() => window.__mock.restCalls.filter((c) => c.path.endsWith('/otp')).length);
  expect(otps).toBe(2);
});

test('Higher sells back early at take profit', async ({ page }) => {
  await connect(page);
  await page.click('#tMore summary');
  await page.fill('#tTp', '1');
  await page.fill('#tOff', '0.25');
  await expect(page.locator('#payHigher')).toHaveText(/^Pays \d/);
  await page.click('#btnHigher');
  await expect(page.locator('#openList .o-name')).toContainText('Higher');
  await expect(page.locator('#openList .res.won')).toHaveCount(1, { timeout: 10_000 });
  await board(page);
  await expect(page.locator('[data-stat="won"]')).toHaveText('1');
  await page.click('#tab-log');
  await expect(page.locator('#journal')).toContainText('Take profit: sold contract');
  const m = await page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy || s.req.sell).map((s) => s.req));
  expect(m[0].parameters).toMatchObject({ contract_type: 'HIGHER', barrier: '+0.25', duration: 2, duration_unit: 'm', underlying_symbol: 'R_100' });
  expect(m[1]).toMatchObject({ sell: expect.any(Number), price: 0 });
  await page.click('#tab-tx');
  await expect(page.locator('#txTable tbody')).toContainText('(sold)');
});

test('both sides buys Higher above and Lower below with sized stakes', async ({ page }) => {
  await connect(page);
  await page.click('#tMore summary');
  await page.check('#tDouble');
  await page.fill('#tOff', '0.3');
  await expect(page.locator('#btnHigher')).toContainText('Buy both sides');
  await expect(page.locator('#btnLower')).toBeHidden();
  await expect(page.locator('#tOdds')).toContainText('A win on either side nets');
  await page.click('#btnHigher');
  await expect.poll(() => page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy).length)).toBe(2);
  const buys = await page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy).map((s) => s.req.parameters));
  expect(buys.map((b) => `${b.contract_type} ${b.barrier}`).sort()).toEqual(['HIGHER +0.30', 'LOWER -0.30']);
  expect(buys[0].amount).toBeGreaterThanOrEqual(0.35);
});

test('auto watches every market and stops cleanly', async ({ page }) => {
  await connect(page);
  await page.click('[data-bot="trend"]');
  await page.check('#aWatch');
  await expect(page.locator('#aLive')).toContainText('candle closes in');
  await expect(page.locator('#botStart')).toBeEnabled();
  await page.click('#botStart');
  await expect(page.locator('#aState')).toHaveText('On');
  await expect(page.locator('#botNote')).toContainText('Watching for a candle');
  await expect.poll(() => page.evaluate(() => new Set(window.__mock.sent.filter((s) => s.req.ticks).map((s) => s.req.ticks)).size)).toBe(15);
  await expect(page.locator('#botStart')).toHaveText('Stop bot');
  await page.click('#botStart');
  await expect(page.locator('#aState')).toHaveText('Off');
  await expect(page.locator('#botStart')).toHaveText('Start bot');
});

test('a horizontal line can be drawn, listed and deleted', async ({ page }) => {
  await page.click('#cDrawBtn');
  await page.click('[data-tool="hline"]');
  await expect(page.locator('#drawHint')).toBeVisible();
  await page.locator('#chart').scrollIntoViewIfNeeded();
  const box = await page.locator('#chart').boundingBox();
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.click('#cDrawBtn');
  await expect(page.locator('#dList li')).toHaveCount(1);
  await expect(page.locator('#dList')).toContainText('Horizontal line at');
  await page.click('#dList [data-del]');
  await expect(page.locator('#dList li.empty')).toBeVisible();
});

test('a manual trade and auto-trade run together, with a live position banner and a result pop-up', async ({ page }) => {
  await connect(page);
  await page.click('#btnHigher');
  await expect(page.locator('#toasts')).toContainText('Bought Higher');
  await expect(page.locator('#posBar')).toBeVisible();
  await expect(page.locator('#posBar')).toContainText('In trade: Higher');
  await expect(page.locator('#posBar .pos-pl')).toHaveText(/^[+−]?\d+\.\d\d$/);
  await page.click('[data-bot="trend"]');
  await page.click('#botStart');
  await expect(page.locator('#aState')).toHaveText('On');
  await expect(page.locator('#posBar')).toBeVisible(); // still visible on another bot's page
  await expect(page.locator('#toasts .toast.won, #toasts .toast.lost')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('#posBar')).toBeHidden();
  await expect(page.locator('#openList .res.won, #openList .res.lost')).toHaveCount(1); // manual trades show on bot pages too
  await expect(page.locator('#aState')).toHaveText('On');
});

test('each digit bot has its own main screen', async ({ page }) => {
  await page.click('[data-bot="speed"]');
  await expect(page.locator('#botStage h3')).toHaveText('Trigger board');
  await expect(page.locator('#botStage .digit-stream span')).toHaveCount(24);
  await page.click('[data-bot="bulk"]');
  await expect(page.locator('#botStage h3')).toHaveText('Contract slots');
  await expect(page.locator('#botStage .slot')).toHaveCount(3);
  await page.click('[data-bot="hybrid"]');
  await expect(page.locator('#botStage h3')).toHaveText('Digit board');
  await expect(page.locator('#botStage .digit-board .none')).toHaveCount(2); // Over 5 + Under 4 both lose on 4 and 5
  await page.click('[data-bot="touch"]');
  await expect(page.locator('#botStage h3')).toHaveText('Touch band');
  await expect(page.locator('#botStage svg.band line.bar')).toHaveCount(2);
  await page.click('[data-bot="scalp"]');
  await expect(page.locator('#botLive .run-meter span')).toHaveCount(3);
  await expect(page.locator('.market.on')).toHaveCount(0); // the digit meter only lives on Digit Lab
});

test('the bot bar lists every bot and each page shows its own settings', async ({ page }) => {
  const names = await page.locator('#botbar .bot-name').allTextContents();
  expect(names).toEqual(['Manual', 'Trend Breaker', 'Tick Scalper', 'Speedbot', 'Bulk Trader', 'Digit Hybrid', 'Touch Hunter', 'Digit Lab', 'Leaderboard']);
  await page.click('[data-bot="bulk"]');
  await expect(page.locator('#botHead h2')).toContainText('Bulk Trader');
  await expect(page.locator('#botOdds')).toContainText('exact for digits');
  await page.click('[data-bot="touch"]');
  await expect(page.locator('#botOdds')).toContainText('from Deriv’s prices');
  await expect(page.locator('#botCardChart')).toBeEmpty();
});

test('a 1-tick Rise from the Manual page', async ({ page }) => {
  await connect(page);
  await page.click('#cInterval [data-int="0"]');
  await page.click('#tDur [data-d="1"][data-u="t"]');
  await expect(page.locator('#payHigher')).toHaveText(/^Pays \d/);
  await page.click('#btnHigher');
  await expect.poll(() => page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy).length)).toBe(1);
  const buy = await page.evaluate(() => window.__mock.sent.find((s) => s.req.buy).req.parameters);
  expect(buy).toMatchObject({ contract_type: 'CALL', duration: 1, duration_unit: 't' });
  await expect(page.locator('#toasts .toast.won, #toasts .toast.lost')).toHaveCount(1, { timeout: 10_000 });
});

test('Tick Scalper trades on a run of ticks and its result reaches the leaderboard', async ({ page }) => {
  await connect(page);
  await page.click('[data-bot="scalp"]');
  await page.selectOption('#cfg-scalp-run', '1');
  await expect(page.locator('#botOdds')).toContainText('A win pays');
  await page.click('#botStart');
  await expect(page.locator('#botbar [data-bot="scalp"] .bot-sub')).toHaveText('Running');
  await expect(page.locator('#botHead dd').nth(1)).not.toHaveText('0 / 0', { timeout: 15_000 });
  await page.click('#botStart'); // stop
  const buys = await page.evaluate(() => window.__mock.sent.filter((s) => s.req.buy).map((s) => s.req.parameters));
  expect(['CALL', 'PUT']).toContain(buys[0].contract_type);
  expect(buys[0]).toMatchObject({ duration: 1, duration_unit: 't' });
  await page.click('[data-bot="board"]');
  await expect(page.locator('.board-list li').first()).toContainText('Tick Scalper');
  await expect(page.locator('.board-list li').first()).toContainText(/\d+ trades/);
});
