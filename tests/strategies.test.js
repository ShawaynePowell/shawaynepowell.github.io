import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../public/js/strategies.js';

test('win sets', () => {
  assert.deepEqual(S.winSet('DIGITEVEN'), [0, 2, 4, 6, 8]);
  assert.deepEqual(S.winSet('DIGITODD'), [1, 3, 5, 7, 9]);
  assert.deepEqual(S.winSet('DIGITOVER', 1), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(S.winSet('DIGITUNDER', 3), [0, 1, 2]);
  assert.deepEqual(S.winSet('DIGITDIFF', 5), [0, 1, 2, 3, 4, 6, 7, 8, 9]);
  assert.deepEqual(S.winSet('DIGITMATCH', '7'), [7]);
  assert.throws(() => S.winSet('CALL', 1));
});

test('digit odds are exact', () => {
  assert.equal(S.digitWinProb('DIGITDIFF', 5), 0.9);
  assert.equal(S.digitWinProb('DIGITOVER', 1), 0.8);
  assert.equal(S.digitWinProb('DIGITUNDER', 9), 0.9);
  assert.equal(S.digitWinProb('DIGITOVER', 8), 0.1);
  assert.equal(S.digitWinProb('DIGITEVEN'), 0.5);
});

test('ceil2 rounds up to the cent without float noise', () => {
  assert.equal(S.ceil2(7.31), 7.31);
  assert.equal(S.ceil2(7.3101), 7.32);
  assert.equal(S.ceil2(19.62 / 2.684), 7.31);
  assert.equal(S.ceil2(0.1 + 0.2), 0.3);
  assert.equal(S.ceil2(1.005), 1.01);
  assert.equal(S.ceil2(2), 2);
});

test('two-leg sizing: R = 2.684 both legs, $5 target → 7.31 + 7.31, nets +5.00', () => {
  const r = S.twoLegStakes({ target: 5, r1: 2.684, r2: 2.684 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.stakes, [7.31, 7.31]);
  assert.equal(r.total, 14.62);
  assert.equal(r.netIf[0], 5);
  assert.equal(r.netIf[1], 5);
  assert.equal(r.netIfNone, -14.62);
});

test('two-leg sizing honours the minimum stake', () => {
  const r = S.twoLegStakes({ target: 0.1, r1: 20, r2: 20 });
  assert.deepEqual(r.stakes, [0.35, 0.35]);
});

test('two-leg sizing refuses when the denominator is ≤ 0', () => {
  const r = S.twoLegStakes({ target: 5, r1: 1.9, r2: 1.9 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no stake size reaches your target/);
  assert.equal(S.twoLegStakes({ target: 5, r1: 2, r2: 2 }).ok, false); // exactly 0
});

test('hybrid refuses when legs cover all digits', () => {
  const r = S.hybridCheck(4, 6); // Over 4 = 5..9, Under 6 = 0..5 → every digit
  assert.equal(r.ok, false);
  assert.match(r.reason, /cover every digit/);
  const ok = S.hybridCheck(5, 4); // 6..9 and 0..3, digits 4 and 5 lose both
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.neither, [4, 5]);
  assert.deepEqual(ok.both, []);
});

test('hybrid outcome is exact over the ten digits', () => {
  const o = S.hybridOutcome({ a: 5, b: 4, stakes: [1, 1], ratios: [2.4, 2.4] });
  assert.equal(o.pLoseBoth, 0.2);
  // 8 digits win one leg: +0.4 each; 2 digits lose both: −2 each → (8×0.4 − 4)/10 = −0.08
  assert.ok(Math.abs(o.ev - -0.08) < 1e-9);
});

test('cost per $100 and expected value', () => {
  // Differs at 1.096: (1 − 0.9 × 1.096) × 100 = 1.36
  assert.ok(Math.abs(S.costPer100(0.9, 1.096) - 1.36) < 1e-9);
  assert.ok(Math.abs(S.costPer100(0.8, 1.232) - 1.44) < 1e-9);
  assert.equal(S.costPer100(0.5, 2), 0);
  const ev = S.expectedValue([{ stake: 10, p: 0.9, R: 1.096 }]);
  assert.ok(Math.abs(ev - -0.136) < 1e-9);
});

test('implied touch probability strips the margin', () => {
  const t = S.impliedTouchProb(2.5, 1.5); // 0.4 + 0.6667 = 1.0667
  assert.equal(t.exact, true);
  assert.ok(Math.abs(t.p - 0.4 / (0.4 + 1 / 1.5)) < 1e-12);
  assert.ok(t.margin > 0);
  assert.equal(S.impliedTouchProb(2.5).exact, false);
});

test('martingale state', () => {
  const risk = { martingale: true, maxSteps: 2 };
  let m = { step: 0, lossSoFar: 0 };
  m = S.nextMartingale(m, -10, risk);
  assert.deepEqual(m, { step: 1, lossSoFar: 10, busted: false });
  m = S.nextMartingale(m, -20, risk);
  assert.deepEqual(m, { step: 2, lossSoFar: 30, busted: false });
  m = S.nextMartingale(m, -40, risk);
  assert.equal(m.busted, true);
  assert.equal(m.lostSequence, 70);
  assert.deepEqual(S.nextMartingale({ step: 2, lossSoFar: 30 }, 5, risk), { step: 0, lossSoFar: 0, busted: false });
  assert.equal(S.martingaleStake(1, 2, 3), 8);
  assert.equal(S.recoveryTarget(5, 14.62, 5, 1), 19.62);
  assert.equal(S.recoveryTarget(5, 0, 5, 0), 5);
});

test('worst case for a single-leg bot', () => {
  const w = S.worstCaseSingle({ base: 1, multiplier: 2, maxSteps: 3, martingale: true, count: 2, p: 0.9, R: 1.096 });
  assert.deepEqual(w.sequence.map((s) => s.cost), [2, 4, 8, 16]);
  assert.equal(w.totalLoss, 30);
  assert.ok(Math.abs(w.probAllLose - 0.1 ** 4) < 1e-15);
  assert.equal(w.evPerBatch, -0.03);
});

test('worst case for a two-leg bot', () => {
  const w = S.worstCaseTwoLeg({ target: 5, extra: 5, maxSteps: 1, martingale: true, r1: 2.684, r2: 2.684, pLose: 0.3 });
  assert.equal(w.ok, true);
  assert.equal(w.sequence[0].cost, 14.62);
  assert.equal(w.sequence[1].target, 19.62);
  assert.ok(Math.abs(w.probAllLose - 0.09) < 1e-12);
  assert.equal(S.worstCaseTwoLeg({ target: 5, extra: 5, maxSteps: 1, martingale: true, r1: 1.5, r2: 1.5, pLose: 0 }).ok, false);
});

test('risk check', () => {
  const risk = { maxStake: 10, dailyLoss: 20, takeProfit: 15 };
  const base = { risk, sessionPL: 0, todayPL: 0, balance: 100, isReal: false, allowReal: false };
  assert.equal(S.riskCheck({ ...base, batchCost: 5 }), null);
  assert.match(S.riskCheck({ ...base, batchCost: 11 }), /max stake/);
  assert.match(S.riskCheck({ ...base, batchCost: 5, todayPL: -20 }), /daily loss limit/);
  assert.match(S.riskCheck({ ...base, batchCost: 5, todayPL: -17 }), /past your daily loss limit/);
  assert.match(S.riskCheck({ ...base, batchCost: 5, sessionPL: 15 }), /take-profit/);
  assert.match(S.riskCheck({ ...base, batchCost: 5, isReal: true }), /Real-money trades are off/);
  assert.equal(S.riskCheck({ ...base, batchCost: 5, isReal: true, allowReal: true }), null);
});

test('last digit keeps trailing zeros', () => {
  assert.equal(S.lastDigit(372.8, 2), 0);
  assert.equal(S.lastDigit(372.81, 2), 1);
  assert.equal(S.lastDigit(6543.1, 3), 0);
});

test('digit counts, sigma, offsets, triggers', () => {
  const c = S.digitCounts([1, 1, 2, 3], 3);
  assert.equal(c.total, 3);
  assert.equal(c.counts[1], 1);
  assert.equal(S.perTickSigma([1, 2, 3, 4]), 0);
  assert.ok(S.perTickSigma([1, 2, 1, 2, 1]) > 0);
  assert.equal(S.offsetBarrier(0.234, 2, 1), '+0.23');
  assert.equal(S.offsetBarrier(0.001, 2, -1), '-0.01');
  assert.equal(S.triggerMatches({ mode: 'every' }, [3]), true);
  assert.equal(S.triggerMatches({ mode: 'digit', digit: 3 }, [1, 3]), true);
  assert.equal(S.triggerMatches({ mode: 'run', n: 3, cond: 'even' }, [1, 2, 4, 6]), true);
  assert.equal(S.triggerMatches({ mode: 'run', n: 3, cond: 'over', x: 4 }, [5, 6, 2]), false);
  assert.equal(S.sideFrequency([0, 1, 2, 3], 'DIGITEVEN'), 50);
});

test('summary and CSV', () => {
  const s = S.summarize([
    { status: 'won', profit: 0.96, buyPrice: 10, payout: 10.96 },
    { status: 'lost', profit: -10, buyPrice: 10, payout: 10.96 },
    { status: 'open', profit: 0, buyPrice: 10, payout: 10.96 },
  ]);
  assert.deepEqual(s, { pl: -9.04, won: 1, lost: 1, winRate: 50, staked: 20, payout: 10.96 });
  const csv = S.toCSV([{ a: 'x,y', b: 1 }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]);
  assert.equal(csv, 'A,B\n"x,y",1');
});

test('oneIn wording', () => {
  assert.equal(S.oneIn(0.1), 'about 1 in 10');
  assert.equal(S.oneIn(0.0001), 'about 1 in 10000');
  assert.equal(S.oneIn(0.5), '50% of the time');
});

test('track record compares win rate with break-even', () => {
  const t = (status) => ({ status, buyPrice: 10, payout: 19.53 });
  assert.equal(S.trackRecord([]), null);
  const few = S.trackRecord([t('won'), t('lost')]);
  assert.match(few.verdict, /Too few/);
  assert.ok(Math.abs(few.breakEven - 1 / 1.953) < 1e-9);
  const lucky = S.trackRecord([...Array(55).fill(t('won')), ...Array(45).fill(t('lost'))]);
  assert.match(lucky.verdict, /within what luck/);
  const bad = S.trackRecord([...Array(350).fill(t('won')), ...Array(650).fill(t('lost'))]);
  assert.match(bad.verdict, /losing money/);
});
