// Pure chart maths: candles from ticks, swing points, auto trend lines, breaks. No DOM, unit tested.

/** Group ticks into candles of `sec` seconds. ticks: [{epoch, quote}] in time order. */
export function buildCandles(ticks, sec) {
  const out = [];
  let cur = null;
  for (const t of ticks) {
    const start = Math.floor(t.epoch / sec) * sec;
    if (!cur || cur.epoch !== start) {
      cur = { epoch: start, open: t.quote, high: t.quote, low: t.quote, close: t.quote, n: 0 };
      out.push(cur);
    }
    cur.high = Math.max(cur.high, t.quote);
    cur.low = Math.min(cur.low, t.quote);
    cur.close = t.quote;
    cur.n++;
  }
  return out;
}

/** One candle per tick: opens at the previous tick, closes at this one (the "1 tick" chart). */
export function tickCandles(ticks) {
  return ticks.map((t, i) => {
    const open = i ? ticks[i - 1].quote : t.quote;
    return { epoch: t.epoch, open, high: Math.max(open, t.quote), low: Math.min(open, t.quote), close: t.quote, n: 1 };
  });
}

/** Average candle range over the last n candles (a simple ATR). */
export function avgRange(candles, n = 14) {
  const c = candles.slice(-n);
  if (!c.length) return 0;
  return c.reduce((s, k) => s + (k.high - k.low), 0) / c.length;
}

/** Swing highs and lows: a candle whose high (low) is the extreme of its k neighbours on each side. */
export function pivots(candles, k = 2) {
  const highs = [], lows = [];
  for (let i = k; i < candles.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (candles[j].high > candles[i].high || (j > i && candles[j].high === candles[i].high)) hi = false;
      if (candles[j].low < candles[i].low || (j > i && candles[j].low === candles[i].low)) lo = false;
    }
    if (hi) highs.push({ i, price: candles[i].high });
    if (lo) lows.push({ i, price: candles[i].low });
  }
  return { highs, lows };
}

export const lineAt = (line, x) => line.a.price + line.slope * (x - line.a.i);

/**
 * Find support (through lows) or resistance (through highs) lines.
 * A line joins two swing points; candles after its first point may not close through it
 * (except the last `allowBreak` candles, so a fresh break is still visible).
 * touches = swing points within `tol` of the line. Valid at minTouches (default 3).
 */
export function findLines(candles, { side, k = 2, maxPivots = 14, tolMul = 0.3, minTouches = 3, allowBreak = 1 } = {}) {
  if (candles.length < 2 * k + 6) return [];
  const tol = Math.max(avgRange(candles) * tolMul, 1e-12);
  const pts = (side === 'support' ? pivots(candles, k).lows : pivots(candles, k).highs).slice(-maxPivots);
  const last = candles.length - 1;
  const lines = [];
  for (let x = 0; x < pts.length; x++) {
    for (let y = x + 1; y < pts.length; y++) {
      const a = pts[x], b = pts[y];
      if (b.i - a.i < 3) continue;
      const line = { side, a, b, slope: (b.price - a.price) / (b.i - a.i) };
      // support must not slope down steeply into price, resistance must not slope up into it: allow any slope,
      // but reject lines that price closed through before the last `allowBreak` candles.
      let ok = true;
      for (let i = a.i; i <= last - allowBreak; i++) {
        const v = lineAt(line, i);
        const c = candles[i].close;
        if (side === 'support' ? c < v - tol : c > v + tol) { ok = false; break; }
      }
      if (!ok) continue;
      const touches = pts.filter((p) => p.i >= a.i && Math.abs(p.price - lineAt(line, p.i)) <= tol);
      line.touches = touches.length;
      line.touchPoints = touches;
      line.span = last - a.i;
      line.valid = line.touches >= minTouches;
      line.key = `${side}:${candles[a.i].epoch}:${candles[b.i].epoch}`;
      lines.push(line);
    }
  }
  return lines;
}

/** Pick a major (longest well-touched) and an inner (more recent) line per side. */
export function autoLines(candles, opts = {}) {
  const pick = (side) => {
    const all = findLines(candles, { ...opts, side });
    if (!all.length) return [];
    const score = (l) => l.touches * 1000 + l.span;
    const major = all.reduce((m, l) => (score(l) > score(m) ? l : m));
    major.role = 'major';
    if (opts.inner === false) return [major];
    const n = candles.length - 1, tol = avgRange(candles) * 0.6;
    // an inner line must start later and sit visibly apart from the major one
    const rest = all.filter((l) => l.a.i > major.a.i + 2 && l.key !== major.key && Math.abs(lineAt(l, n) - lineAt(major, n)) > tol);
    if (!rest.length) return [major];
    const inner = rest.reduce((m, l) => (score(l) > score(m) ? l : m));
    inner.role = 'inner';
    return [major, inner];
  };
  return [...pick('support'), ...pick('resistance')];
}

export function isEngulfing(prev, cur, dir) {
  const pTop = Math.max(prev.open, prev.close), pBot = Math.min(prev.open, prev.close);
  if (dir === 'lower') return cur.close < cur.open && cur.open >= pTop && cur.close <= pBot;
  return cur.close > cur.open && cur.open <= pBot && cur.close >= pTop;
}

/**
 * Did the last closed candle break a valid line? candles must hold closed candles only.
 * Support broken → 'lower'; resistance broken → 'higher'.
 */
export function detectBreak(candles, lines, { requireEngulfing = true } = {}) {
  const n = candles.length - 1;
  if (n < 2) return null;
  const cur = candles[n], prev = candles[n - 1];
  for (const line of lines) {
    if (!line.valid) continue;
    const vNow = lineAt(line, n), vPrev = lineAt(line, n - 1);
    const dir = line.side === 'support' ? 'lower' : 'higher';
    const crossed = dir === 'lower' ? cur.close < vNow && prev.close >= vPrev : cur.close > vNow && prev.close <= vPrev;
    if (!crossed) continue;
    if (requireEngulfing && !isEngulfing(prev, cur, dir)) continue;
    return { dir, line, epoch: cur.epoch, key: `${line.key}@${cur.epoch}` };
  }
  return null;
}

/** Plain-language summary of where price sits against the auto lines. */
export function trendStatus(candles, lines) {
  if (!candles.length) return '';
  const n = candles.length - 1;
  const c = candles[n].close;
  const sup = lines.find((l) => l.side === 'support' && l.role === 'major');
  const res = lines.find((l) => l.side === 'resistance' && l.role === 'major');
  if (sup && c < lineAt(sup, n)) return 'Below support';
  if (res && c > lineAt(res, n)) return 'Above resistance';
  if (sup && res) return 'Between lines';
  if (sup) return 'Above support';
  if (res) return 'Below resistance';
  return 'No lines yet';
}
