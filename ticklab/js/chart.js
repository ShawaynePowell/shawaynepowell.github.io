// Canvas chart: candles or tick line, auto trend lines, drawings (draggable), open trades with live P/L.
import { lineAt } from './trend.js?v=074039622e';

const C = {
  up: '#2FD08A', down: '#FF5A5F', grid: 'rgba(255,255,255,0.05)', axis: '#8B93A1', text: '#F2F4F7',
  line: '#C8F169', lineWeak: 'rgba(200,241,105,0.45)', draw: '#E8ECF1', price: '#5BA8FF', barrier: '#F5D76E',
};
const AXIS_W = 64, TIME_H = 22, TOP = 34;

export class Chart {
  constructor(canvas, { onDrawingsChange, onClose, onChip } = {}) {
    this.onClose = onClose;
    this.onChip = onChip; // tap on a chip (not its ×): e.g. show that trade's market
    this.closeBoxes = [];
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.step = 9; // px per candle
    this.tool = null;
    this.drawings = [];
    this.data = { candles: [], ticks: [], interval: 15, pip: 2, lines: [], trades: [], mode: 'candles' };
    this.onDrawingsChange = onDrawingsChange;
    this.drag = null;
    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  }

  zoom(dir) { this.step = Math.min(26, Math.max(3, this.step + dir * (this.step < 8 ? 1 : 2))); this.render(); }
  setData(d) { Object.assign(this.data, d); this.schedule(); }
  setDrawings(list) { this.drawings = list; this.schedule(); }
  setTool(t) { this.tool = t; this.cv.style.cursor = t ? 'crosshair' : 'default'; }
  schedule() { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }

  // ---- coordinate system: x by time, y by price ----
  layout() {
    const r = this.cv.getBoundingClientRect();
    const W = Math.max(200, r.width), H = Math.max(160, r.height);
    const { candles, ticks, interval, mode } = this.data;
    const plotW = W - AXIS_W;
    const lastT = mode === 'ticks' ? ticks.at(-1)?.epoch : candles.at(-1)?.epoch;
    const pps = this.step / (mode === 'ticks' ? Math.max(1, this.tickGap()) : interval); // px per second
    const rightT = (lastT ?? 0) + (plotW * 0.22) / pps; // leave room on the right for barrier tags
    const leftT = rightT - plotW / pps;
    const vis = mode === 'ticks' ? ticks.filter((t) => t.epoch >= leftT) : candles.filter((c) => c.epoch + interval >= leftT);
    let lo = Infinity, hi = -Infinity;
    for (const v of vis) { lo = Math.min(lo, v.low ?? v.quote); hi = Math.max(hi, v.high ?? v.quote); }
    for (const t of this.data.trades) if (t.barrier && !t.away) { lo = Math.min(lo, t.barrier); hi = Math.max(hi, t.barrier); }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.001 || 1;
    lo -= pad; hi += pad;
    const plotH = H - TOP - TIME_H;
    return {
      W, H, plotW, plotH, lo, hi, leftT, rightT, pps, vis,
      x: (t) => (t - leftT) * pps,
      y: (p) => TOP + (hi - p) / (hi - lo) * plotH,
      t: (x) => leftT + x / pps,
      p: (y) => hi - (y - TOP) / plotH * (hi - lo),
    };
  }
  tickGap() {
    const t = this.data.ticks;
    return t.length > 2 ? (t.at(-1).epoch - t[0].epoch) / (t.length - 1) : 1;
  }

  render() {
    const { cv, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const L = this.layout();
    if (cv.width !== Math.round(L.W * dpr) || cv.height !== Math.round(L.H * dpr)) { cv.width = Math.round(L.W * dpr); cv.height = Math.round(L.H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, L.W, L.H);
    this.L = L;
    const { pip, interval, mode } = this.data;
    ctx.font = '500 11px "Inter Tight", Inter, system-ui, sans-serif';

    // grid + price axis
    const ticksY = niceTicks(L.lo, L.hi, Math.max(3, Math.floor(L.plotH / 60)));
    const lastQ = mode === 'ticks' ? this.data.ticks.at(-1)?.quote : this.data.candles.at(-1)?.close;
    const busy = [lastQ, ...this.data.trades.map((t) => t.barrier)].filter((v) => v !== undefined && v !== null).map((v) => L.y(v));
    ctx.textBaseline = 'middle';
    for (const v of ticksY) {
      const y = L.y(v);
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.plotW, y); ctx.stroke();
      if (busy.some((b) => Math.abs(b - y) < 14)) continue; // keep the live price and barrier tags readable
      ctx.fillStyle = C.axis; ctx.textAlign = 'left'; ctx.fillText(v.toFixed(pip), L.plotW + 8, y);
    }
    // time axis
    const span = L.rightT - L.leftT;
    const tStep = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => span / s <= Math.max(2, L.plotW / 90)) || 3600;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    for (let t = Math.ceil(L.leftT / tStep) * tStep; t < L.rightT; t += tStep) {
      const x = L.x(t);
      if (x < 24 || x > L.plotW - 24) continue;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x, TOP); ctx.lineTo(x, TOP + L.plotH); ctx.stroke();
      ctx.fillStyle = C.axis; ctx.fillText(clock(t, tStep < 60), x, L.H - 6);
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, L.plotW, L.H); ctx.clip();
    // price
    if (mode === 'ticks') {
      ctx.strokeStyle = C.text; ctx.lineWidth = 1.5; ctx.beginPath();
      L.vis.forEach((t, i) => { const x = L.x(t.epoch), y = L.y(t.quote); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke(); ctx.lineWidth = 1;
    } else {
      const bw = Math.max(1, this.step * 0.62);
      for (const c of L.vis) {
        const x = L.x(c.epoch + interval / 2);
        const up = c.close >= c.open;
        ctx.strokeStyle = ctx.fillStyle = up ? C.up : C.down;
        ctx.beginPath(); ctx.moveTo(x, L.y(c.high)); ctx.lineTo(x, L.y(c.low)); ctx.stroke();
        const y1 = L.y(Math.max(c.open, c.close)), y2 = L.y(Math.min(c.open, c.close));
        ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
      }
    }
    // auto trend lines (index-based → time-based)
    const cs = this.data.lineCandles || this.data.candles;
    const placed = []; // label boxes already drawn, so two labels never overlap
    for (const ln of this.data.lines) {
      const tA = cs[ln.a.i]?.epoch; if (tA === undefined) continue;
      const tOf = (i) => tA + (i - ln.a.i) * interval + interval / 2;
      const iEnd = ln.a.i + (L.rightT - tA) / interval;
      ctx.strokeStyle = ln.valid ? C.line : C.lineWeak;
      ctx.setLineDash(ln.valid ? [] : [5, 5]);
      ctx.lineWidth = ln.role === 'major' ? 2 : 1.4;
      ctx.beginPath(); ctx.moveTo(L.x(tOf(ln.a.i)), L.y(ln.a.price)); ctx.lineTo(L.x(tOf(iEnd)), L.y(lineAt(ln, iEnd))); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
      for (const p of ln.touchPoints || []) {
        ctx.beginPath(); ctx.arc(L.x(tOf(p.i)), L.y(lineAt(ln, p.i)), 3.5, 0, 7);
        ctx.fillStyle = '#0E1014'; ctx.fill(); ctx.strokeStyle = ln.valid ? C.line : C.lineWeak; ctx.stroke();
      }
      // label on the visible part of the line, kept inside the plot
      const lab = `${ln.side === 'support' ? 'Support' : 'Resistance'} · ${ln.touches} touches${ln.valid ? '' : ' (needs 3)'}`;
      const lw = ctx.measureText(lab).width;
      const xA = Math.max(L.x(tOf(ln.a.i)), 8 + lw / 2), xB = L.plotW * 0.78 - lw / 2;
      if (xB > xA) {
        const lx = (xA + xB) / 2;
        const iAt = ln.a.i + (L.t(lx) - tOf(ln.a.i)) / interval;
        const ly = L.y(lineAt(ln, iAt)) + (ln.side === 'support' ? 16 : -10);
        const box = { x1: lx - lw / 2 - 4, x2: lx + lw / 2 + 4, y1: ly - 9, y2: ly + 4 };
        const hits = placed.some((b) => b.x1 < box.x2 && box.x1 < b.x2 && b.y1 < box.y2 && box.y1 < b.y2);
        if (!hits && ly > TOP + 8 && ly < TOP + L.plotH - 4) {
          placed.push(box);
          ctx.fillStyle = ln.valid ? C.line : C.axis; ctx.textAlign = 'center';
          ctx.fillText(lab, lx, ly);
        }
      }
    }
    // drawings
    for (const d of this.drawings) this.drawShape(d, L, d === this.drag?.d);
    if (this.pending) this.drawShape(this.pending, L, true);
    ctx.restore();

    // finished trades: entry → exit, green for a win, red for a loss, with the result
    for (const d of this.data.done || []) {
      if (!d.entryTime || !d.exitTime || !d.entry || !d.exit || d.exitTime < L.leftT) continue;
      const x1 = L.x(d.entryTime), y1 = L.y(d.entry), x2 = Math.min(L.plotW - 4, L.x(d.exitTime)), y2 = L.y(d.exit);
      const col = d.profit >= 0 ? C.up : C.down;
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(x1, y1, 3.5, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(x2, y2, 4.5, 0, 7); ctx.fill();
      ctx.font = '600 11px "Inter Tight", Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(`${d.profit >= 0 ? '+' : '−'}${Math.abs(d.profit).toFixed(2)}`, x2, y2 - 7);
      ctx.font = '500 11px "Inter Tight", Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle';
    }
    // open trades: barrier, entry, badge
    const now = Date.now() / 1000;
    const trades = this.data.trades;
    trades.filter((t) => !t.away).forEach((t, k) => {
      if (t.barrier) {
        const y = L.y(t.barrier);
        ctx.strokeStyle = C.barrier; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(t.entryEpoch ? Math.max(0, L.x(t.entryEpoch)) : 0, y); ctx.lineTo(L.plotW, y); ctx.stroke(); ctx.setLineDash([]);
        tag(ctx, L.plotW + 2, y, t.barrier.toFixed(pip), C.barrier, '#1a1500');
      }
      // take profit / stop loss levels (Multipliers). Far-off levels sit at the edge with an arrow,
      // so they don't squash the chart.
      for (const lv of t.levels || []) {
        const yRaw = L.y(lv.price), top = TOP + 2, bottom = TOP + L.plotH - 2;
        const off = yRaw < top ? '↑' : yRaw > bottom ? '↓' : '';
        const y = Math.min(bottom, Math.max(top, yRaw));
        const col = lv.kind === 'tp' ? C.up : C.down;
        if (!off) { ctx.strokeStyle = col; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(t.entryEpoch ? Math.max(0, L.x(t.entryEpoch)) : 0, y); ctx.lineTo(L.plotW, y); ctx.stroke(); ctx.setLineDash([]); }
        tag(ctx, L.plotW + 2, y, `${lv.kind === 'tp' ? 'TP' : 'SL'}${off || ' '}${lv.price.toFixed(pip)}`, col, '#0b0d10');
      }
      if (t.entryEpoch && t.entry) {
        ctx.beginPath(); ctx.arc(L.x(t.entryEpoch), L.y(t.entry), 4.5, 0, 7); ctx.fillStyle = C.barrier; ctx.fill();
      }
      if (k === 0 && t.expiry) {
        const total = Math.max(1, t.expiry - t.start);
        const elapsed = Math.min(total, Math.max(0, (t.now || now) - t.start)); // Deriv's clock when available
        const label = t.unit === 't' ? `${t.ticksDone ?? 0}/${t.ticks} ticks` : `${Math.round(elapsed)}/${Math.round(total)} s`;
        const pl = trades.reduce((s, x) => s + (x.profit || 0), 0);
        const txt = `${label}   ${pl >= 0 ? '+' : '−'}${Math.abs(pl).toFixed(2)}`;
        ctx.font = '600 13px "Inter Tight", Inter, system-ui, sans-serif';
        const w = ctx.measureText(txt).width + 20;
        const x = Math.min(L.plotW - w - 6, Math.max(6, L.plotW * 0.5 - w / 2));
        ctx.fillStyle = pl >= 0 ? 'rgba(47,208,138,0.16)' : 'rgba(255,90,95,0.16)';
        roundRect(ctx, x, 6, w, 24, 12); ctx.fill();
        ctx.strokeStyle = pl >= 0 ? C.up : C.down; ctx.stroke();
        ctx.fillStyle = pl >= 0 ? C.up : C.down; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(txt, x + 10, 18.5);
        ctx.font = '500 11px "Inter Tight", Inter, system-ui, sans-serif';
      }
    });
    // one chip per open trade with an × that closes it early
    this.closeBoxes = []; this.chips = [];
    ctx.font = '600 12px "Inter Tight", Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const MAX_CHIPS = 4;
    trades.slice(0, MAX_CHIPS).forEach((t, k) => {
      const y = TOP + 6 + k * 30, h = 26;
      const pl = t.profit || 0;
      const txt = `${t.label || 'Trade'}${t.away ? ` · ${t.away}` : ''}  ${pl >= 0 ? '+' : '−'}${Math.abs(pl).toFixed(2)}`;
      const tw = ctx.measureText(txt).width;
      const w = tw + 20 + 26;
      const x = 8;
      ctx.fillStyle = 'rgba(14,16,20,0.86)'; roundRect(ctx, x, y, w, h, 13); ctx.fill();
      ctx.strokeStyle = pl >= 0 ? C.up : C.down; ctx.stroke();
      ctx.fillStyle = pl >= 0 ? C.up : C.down; ctx.textAlign = 'left';
      ctx.fillText(txt, x + 10, y + h / 2 + 0.5);
      const cx = x + w - 15, cy = y + h / 2;
      ctx.beginPath(); ctx.arc(cx, cy, 9, 0, 7);
      ctx.fillStyle = t.sellable ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)'; ctx.fill();
      ctx.strokeStyle = t.sellable ? C.text : C.axis; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(cx - 3.5, cy - 3.5); ctx.lineTo(cx + 3.5, cy + 3.5); ctx.moveTo(cx + 3.5, cy - 3.5); ctx.lineTo(cx - 3.5, cy + 3.5); ctx.stroke();
      ctx.lineWidth = 1;
      if (t.id) this.closeBoxes.push({ id: t.id, x: cx, y: cy, sellable: t.sellable });
      (this.chips ||= []).push({ t, x, y, w, h });
    });
    if (trades.length > MAX_CHIPS) {
      ctx.fillStyle = C.axis; ctx.textAlign = 'left';
      ctx.fillText(`+${trades.length - MAX_CHIPS} more in Trades below`, 12, TOP + 6 + MAX_CHIPS * 30 + 10);
    }
    ctx.font = '500 11px "Inter Tight", Inter, system-ui, sans-serif';
    // last price tag
    const last = mode === 'ticks' ? this.data.ticks.at(-1)?.quote : this.data.candles.at(-1)?.close;
    if (last !== undefined) {
      const y = L.y(last);
      ctx.strokeStyle = 'rgba(91,168,255,0.6)'; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.plotW, y); ctx.stroke(); ctx.setLineDash([]);
      tag(ctx, L.plotW + 2, y, last.toFixed(pip), C.price, '#001326');
    }
  }

  drawShape(d, L, active) {
    const { ctx } = this;
    ctx.strokeStyle = C.draw; ctx.fillStyle = 'rgba(232,236,241,0.08)'; ctx.lineWidth = active ? 2 : 1.4;
    const a = d.p1 && { x: L.x(d.p1.t), y: L.y(d.p1.p) };
    const b = d.p2 && { x: L.x(d.p2.t), y: L.y(d.p2.p) };
    ctx.beginPath();
    if (d.type === 'hline') { ctx.moveTo(0, a.y); ctx.lineTo(L.plotW, a.y); }
    else if (d.type === 'vline') { ctx.moveTo(a.x, TOP); ctx.lineTo(a.x, TOP + L.plotH); }
    else if (d.type === 'trend' && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    else if (d.type === 'rect' && b) { ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)); ctx.fill(); }
    ctx.stroke(); ctx.lineWidth = 1;
    if (active || d === this.hover) {
      for (const p of [a, b]) if (p) { ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, 7); ctx.fillStyle = C.draw; ctx.fill(); }
    }
  }

  // ---- pointer: draw new shapes or drag existing ones ----
  pos(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  hit(pt) {
    const L = this.L; if (!L) return null;
    for (const d of [...this.drawings].reverse()) {
      const a = { x: L.x(d.p1.t), y: L.y(d.p1.p) }, b = d.p2 && { x: L.x(d.p2.t), y: L.y(d.p2.p) };
      if (dist(pt, a) < 14) return { d, part: 'p1' };
      if (b && dist(pt, b) < 14) return { d, part: 'p2' };
      const near = d.type === 'hline' ? Math.abs(pt.y - a.y) < 10 : d.type === 'vline' ? Math.abs(pt.x - a.x) < 10
        : d.type === 'trend' ? segDist(pt, a, b) < 10
        : pt.x > Math.min(a.x, b.x) - 6 && pt.x < Math.max(a.x, b.x) + 6 && pt.y > Math.min(a.y, b.y) - 6 && pt.y < Math.max(a.y, b.y) + 6;
      if (near) return { d, part: 'all' };
    }
    return null;
  }
  down(e) {
    const pt = this.pos(e); const L = this.L; if (!L || pt.x > L.plotW) return;
    const x = this.closeBoxes.find((b) => dist(pt, b) < 18); // a finger-sized target around the ×
    if (x) { e.preventDefault(); this.onClose?.(x.id); return; }
    const chip = (this.chips || []).find((c) => pt.x >= c.x && pt.x <= c.x + c.w && pt.y >= c.y && pt.y <= c.y + c.h);
    if (chip) { e.preventDefault(); this.onChip?.(chip.t); return; }
    const at = { t: L.t(pt.x), p: L.p(pt.y) };
    if (this.tool) {
      e.preventDefault();
      if (this.tool === 'hline' || this.tool === 'vline') { this.commit({ id: uid(), type: this.tool, p1: at }); return; }
      this.pending = { id: uid(), type: this.tool, p1: at, p2: at };
      this.cv.setPointerCapture?.(e.pointerId);
      return;
    }
    const h = this.hit(pt);
    if (h) { e.preventDefault(); this.drag = { ...h, from: at, orig: JSON.parse(JSON.stringify(h.d)) }; this.cv.setPointerCapture?.(e.pointerId); this.render(); }
  }
  move(e) {
    const L = this.L; if (!L) return;
    const pt = this.pos(e); const at = { t: L.t(pt.x), p: L.p(pt.y) };
    if (this.pending) { this.pending.p2 = at; this.render(); return; }
    if (this.drag) {
      const { d, part, from, orig } = this.drag;
      if (part === 'all') {
        const dt = at.t - from.t, dp = at.p - from.p;
        d.p1 = { t: orig.p1.t + dt, p: orig.p1.p + dp };
        if (orig.p2) d.p2 = { t: orig.p2.t + dt, p: orig.p2.p + dp };
      } else d[part] = at;
      this.render();
      return;
    }
    const overX = this.closeBoxes.some((b) => dist(pt, b) < 18);
    if (overX) { this.cv.style.cursor = 'pointer'; return; }
    const h = this.tool ? null : this.hit(pt);
    this.cv.style.cursor = h ? 'grab' : this.tool ? 'crosshair' : 'default';
    if ((h?.d || null) !== (this.hover || null)) { this.hover = h?.d || null; this.render(); }
  }
  up() {
    if (this.pending) {
      const p = this.pending; this.pending = null;
      if (Math.abs(p.p2.t - p.p1.t) > 0 || Math.abs(p.p2.p - p.p1.p) > 0) this.commit(p); else this.render();
      return;
    }
    if (this.drag) { this.drag = null; this.onDrawingsChange?.(this.drawings); this.render(); }
  }
  commit(d) {
    this.drawings = [...this.drawings, d];
    this.setTool(null);
    this.onDrawingsChange?.(this.drawings, d);
    this.render();
  }
}

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(+v.toFixed(10));
  return out;
}
function clock(t, secs) {
  const d = new Date(t * 1000);
  const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0'), ss = String(d.getSeconds()).padStart(2, '0');
  return secs ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
}
function tag(ctx, x, y, text, bg, fg) {
  ctx.font = '600 11px "Inter Tight", Inter, system-ui, sans-serif';
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = bg; roundRect(ctx, x, y - 9, Math.min(w, AXIS_W - 4), 18, 4); ctx.fill();
  ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, x + 5, y + 0.5);
  ctx.font = '500 11px "Inter Tight", Inter, system-ui, sans-serif';
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function segDist(p, a, b) {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2; if (!l2) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}
const uid = () => Math.random().toString(36).slice(2, 9);
