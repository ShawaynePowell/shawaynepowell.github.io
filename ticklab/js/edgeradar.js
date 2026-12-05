// Edge Radar: the Edge Engine's live canvas. No libraries; one requestAnimationFrame loop that sleeps while the page
// is hidden or the radar is off screen, a static frame for prefers-reduced-motion, and a devicePixelRatio-sized canvas.
// Drawing only: every number it shows comes from edge.js.

const TAU = Math.PI * 2;
const TIE = '#F5D76E', UP = '#2FD08A', DOWN = '#FF5A5F', IDLE = '#8B93A1';
const MAX_P = 180; // particle cap: keeps a frame cheap on a mid-range phone
const STRIP = 48; // ticks in the stream at the bottom

const hex = (c) => { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgba = (rgb, a) => `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const ease = (cur, to, k, dt) => cur + (to - cur) * (1 - Math.exp(-k * dt));

export class EdgeRadar {
  constructor(canvas, { reduced = false } = {}) {
    this.cv = canvas; this.ctx = canvas.getContext('2d');
    this.reduced = reduced;
    this.mods = new Map(); // id → { id, name, color, rgb, glow, room, live, offered, active (eased 0..1), angle, …targets }
    this.order = [];
    this.parts = []; this.ripples = [];
    this.strip = new Map(); // id → [{ d: −1|0|1, mag }]
    this.stripShift = 0;
    this.sweep = 0; this.beam = hex(IDLE);
    this.label = { text: 'Scanning', sub: '', prev: null, fade: 1 };
    this.activeId = null; this.idle = true;
    this.visible = true; this.onScreen = true; this.raf = 0; this.last = 0; this.dirty = true;
    this.size();
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { this.size(); this.kick(); }) : null;
    this.ro?.observe(canvas);
    this.io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((es) => { this.onScreen = es.some((e) => e.isIntersecting); this.kick(); }) : null;
    this.io?.observe(canvas);
    this.onVis = () => { this.visible = !document.hidden; this.kick(); };
    document.addEventListener('visibilitychange', this.onVis);
    this.kick();
  }

  size() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(240, this.cv.clientWidth || 320);
    const h = Math.round(Math.min(380, Math.max(260, w * 0.86)));
    if (this.w === w && this.h === h && this.dpr === dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.style.height = `${h}px`;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  }

  /** modules: [{ id, name, color, glow, room, live, offered, ev }], active id or null, label text + sub line. */
  setState({ modules, active, label, sub }) {
    for (const m of modules) {
      let s = this.mods.get(m.id);
      if (!s) { s = { id: m.id, glow: 0, room: 0, act: 0, angle: this.mods.size ? Math.PI * 0.85 : -Math.PI * 0.35, pulse: 0 }; this.mods.set(m.id, s); this.order.push(m.id); }
      Object.assign(s, { name: m.name, color: m.color, rgb: hex(m.color), tGlow: m.glow, tRoom: m.room, live: m.live, offered: m.offered, ev: m.ev });
    }
    if ((active || null) !== this.activeId && label !== undefined) this.label.prev = { text: this.label.text, sub: this.label.sub };
    if ((active || null) !== this.activeId) this.label.fade = 0;
    this.activeId = active || null; this.idle = !active;
    if (label !== undefined) { this.label.text = label; this.label.sub = sub || ''; }
    this.dirty = true; this.kick();
  }

  /** A tick arrived on a module's market: d = −1 / 0 (didn't move) / +1, mag = pips moved. */
  tick(id, d, mag = 1) {
    const arr = this.strip.get(id) || []; arr.push({ d, mag }); if (arr.length > STRIP + 2) arr.shift(); this.strip.set(id, arr);
    if (id === this.focusId()) this.stripShift = 1;
    const s = this.mods.get(id);
    if (s && !this.reduced && s.offered !== false) {
      const at = this.nodeXY(s);
      if (d === 0) this.spark(at.x, at.y, hex(TIE), 7, 1.1);
      else this.emit(at.x, at.y, s.rgb, 1, 0.6);
    }
    this.dirty = true; this.kick();
  }
  /** Replace a module's tick stream without particles (history on open or after a market reload). */
  seed(id, moves) { this.strip.set(id, moves.slice(-(STRIP + 2))); this.dirty = true; this.kick(); }
  /** A trade was placed: a burst from the active module's node. */
  burst(id) {
    const s = this.mods.get(id); if (!s || this.reduced) return;
    const at = this.nodeXY(s); this.emit(at.x, at.y, s.rgb, 26, 2.2);
    this.ripples.push({ r: 6, a: 0.9, rgb: s.rgb, x: at.x, y: at.y, v: 90 });
    this.kick();
  }
  /** A trade settled: green or red ripple from the centre. */
  settle(won) {
    if (this.reduced) { this.dirty = true; this.kick(); return; }
    const g = this.geo();
    for (let i = 0; i < 2; i++) this.ripples.push({ r: g.core * (1 - i * 0.25), a: 0.85 - i * 0.3, rgb: hex(won ? UP : DOWN), x: g.cx, y: g.cy, v: 120 + i * 40 });
    this.kick();
  }

  focusId() { return this.activeId || this.order.find((id) => this.mods.get(id)?.live) || this.order.find((id) => this.mods.get(id)?.offered !== false) || this.order[0]; }

  geo() {
    const stripH = 64, top = 6, h = this.h - stripH - top;
    const R = Math.min(this.w * 0.46, h * 0.48);
    return { cx: this.w / 2, cy: top + h / 2, R, core: R * 0.34, orbit: (i) => R * (0.62 + 0.34 * i), stripY: this.h - stripH, stripH };
  }
  nodeXY(s) { const g = this.geo(), r = g.orbit(this.order.indexOf(s.id)); return { x: g.cx + Math.cos(s.angle) * r, y: g.cy + Math.sin(s.angle) * r }; }

  emit(x, y, rgb, n, speed) {
    for (let i = 0; i < n && this.parts.length < MAX_P; i++) {
      const a = Math.random() * TAU, v = (20 + Math.random() * 60) * speed;
      this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.6 + Math.random() * 0.6, age: 0, rgb, r: 1.2 + Math.random() * 1.6, spark: false });
    }
  }
  spark(x, y, rgb, n, speed) {
    for (let i = 0; i < n && this.parts.length < MAX_P; i++) {
      const a = (i / n) * TAU + Math.random() * 0.4, v = (50 + Math.random() * 40) * speed;
      this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.45 + Math.random() * 0.25, age: 0, rgb, r: 1.4, spark: true });
    }
  }

  kick() {
    if (this.raf) return;
    if (!this.visible || !this.onScreen) return;
    if (this.reduced) { this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(0); }); return; } // one static frame per change
    this.last = performance.now();
    const loop = (t) => {
      this.raf = 0;
      if (!this.visible || !this.onScreen) return; // sleeps; kick() wakes it
      const dt = Math.min(0.05, (t - this.last) / 1000); this.last = t;
      this.draw(dt);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() { cancelAnimationFrame(this.raf); this.raf = 0; this.ro?.disconnect(); this.io?.disconnect(); document.removeEventListener('visibilitychange', this.onVis); }

  draw(dt) {
    const c = this.ctx, g = this.geo(), still = this.reduced;
    c.clearRect(0, 0, this.w, this.h);
    // eased state
    for (const s of this.mods.values()) {
      s.glow = still ? s.tGlow : ease(s.glow, s.tGlow, 3, dt);
      s.room = still ? s.tRoom : ease(s.room, s.tRoom, 3, dt);
      s.act = still ? (s.id === this.activeId ? 1 : 0) : ease(s.act, s.id === this.activeId ? 1 : 0, 4, dt);
      s.angle += dt * (0.18 + 0.5 * s.act) * (this.order.indexOf(s.id) ? -1 : 1);
      s.pulse = (s.pulse + dt * 0.9) % 1;
    }
    const act = this.mods.get(this.activeId);
    this.beam = mix(this.beam, act ? act.rgb : hex(IDLE), still ? 1 : 1 - Math.exp(-3 * dt));
    this.sweep = (this.sweep + dt * (act ? 1.35 : 0.45)) % TAU;
    this.label.fade = still ? 1 : Math.min(1, this.label.fade + dt * 2.5);

    // grid
    c.lineWidth = 1;
    for (let i = 1; i <= 4; i++) { c.strokeStyle = `rgba(255,255,255,${i === 4 ? 0.08 : 0.045})`; c.beginPath(); c.arc(g.cx, g.cy, (g.R * i) / 4, 0, TAU); c.stroke(); }
    c.strokeStyle = 'rgba(255,255,255,0.04)'; c.beginPath();
    c.moveTo(g.cx - g.R, g.cy); c.lineTo(g.cx + g.R, g.cy); c.moveTo(g.cx, g.cy - g.R); c.lineTo(g.cx, g.cy + g.R); c.stroke();

    // sweep beam: a fading wedge, drawn as slices (no conic gradient needed)
    const sl = 14, span = act ? 0.9 : 0.6, a0 = still ? -Math.PI / 2 : this.sweep;
    for (let i = 0; i < sl; i++) {
      const f = 1 - i / sl;
      c.fillStyle = rgba(this.beam, (act ? 0.16 : 0.1) * f * f);
      c.beginPath(); c.moveTo(g.cx, g.cy); c.arc(g.cx, g.cy, g.R, a0 - (span * (i + 1)) / sl, a0 - (span * i) / sl); c.closePath(); c.fill();
    }
    c.strokeStyle = rgba(this.beam, act ? 0.75 : 0.4); c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(g.cx, g.cy); c.lineTo(g.cx + Math.cos(a0) * g.R, g.cy + Math.sin(a0) * g.R); c.stroke();

    // module orbits: ring, edge sector (length = room below break-even, glow = edge), node, pulse when active
    this.order.forEach((id, i) => {
      const s = this.mods.get(id), r = g.orbit(i), on = s.offered !== false;
      c.lineWidth = 1.2;
      c.setLineDash(on && s.live ? [] : [3, 5]);
      c.strokeStyle = on ? rgba(s.rgb, 0.18 + 0.15 * s.act) : 'rgba(139,147,161,0.18)';
      c.beginPath(); c.arc(g.cx, g.cy, r, 0, TAU); c.stroke();
      c.setLineDash([]);
      if (!on) return;
      const len = (0.12 + 0.78 * s.room) * Math.PI, from = s.angle - len, glow = s.live ? s.glow : 0;
      const base = s.live ? s.rgb : hex(IDLE);
      c.lineCap = 'round';
      c.strokeStyle = rgba(base, 0.08 + 0.22 * glow + 0.1 * s.act); c.lineWidth = 10 + 10 * glow;
      c.beginPath(); c.arc(g.cx, g.cy, r, from, s.angle); c.stroke();
      c.strokeStyle = rgba(base, 0.35 + 0.6 * Math.max(glow, s.act * 0.6)); c.lineWidth = 2.5 + 2 * glow;
      c.beginPath(); c.arc(g.cx, g.cy, r, from, s.angle); c.stroke();
      c.lineCap = 'butt';
      const n = this.nodeXY(s);
      if (s.act > 0.02 && !still) {
        for (let k = 0; k < 2; k++) {
          const p = (s.pulse + k / 2) % 1;
          c.strokeStyle = rgba(s.rgb, (1 - p) * 0.55 * s.act); c.lineWidth = 2;
          c.beginPath(); c.arc(n.x, n.y, 6 + p * 26, 0, TAU); c.stroke();
        }
      } else if (s.act > 0.5) { c.strokeStyle = rgba(s.rgb, 0.5); c.lineWidth = 2; c.beginPath(); c.arc(n.x, n.y, 14, 0, TAU); c.stroke(); }
      c.fillStyle = rgba(base, 0.25 + 0.2 * glow); c.beginPath(); c.arc(n.x, n.y, 9 + 6 * glow, 0, TAU); c.fill();
      c.fillStyle = rgba(base, 1); c.beginPath(); c.arc(n.x, n.y, 4.5 + 2 * glow, 0, TAU); c.fill();
      // orbit label
      c.font = '600 11px "Inter Tight", Inter, system-ui, sans-serif'; c.textAlign = 'center';
      c.fillStyle = rgba(base, 0.9);
      c.fillText(s.name.toUpperCase(), Math.min(this.w - 36, Math.max(36, n.x)), n.y + (n.y < g.cy ? -16 : 24));
    });

    // ripples and particles
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const q = this.ripples[i]; q.r += q.v * dt; q.a -= dt * 0.9;
      if (q.a <= 0) { this.ripples.splice(i, 1); continue; }
      c.strokeStyle = rgba(q.rgb, q.a); c.lineWidth = 2.5; c.beginPath(); c.arc(q.x, q.y, q.r, 0, TAU); c.stroke();
    }
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]; p.age += dt;
      if (p.age >= p.life) { this.parts.splice(i, 1); continue; }
      const k = 1 - p.age / p.life;
      p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 1 - 1.6 * dt; p.vy *= 1 - 1.6 * dt;
      if (p.spark) { c.strokeStyle = rgba(p.rgb, k); c.lineWidth = 1.6; c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - p.vx * 0.05, p.y - p.vy * 0.05); c.stroke(); }
      else { c.fillStyle = rgba(p.rgb, k * 0.9); c.beginPath(); c.arc(p.x, p.y, p.r, 0, TAU); c.fill(); }
    }

    // core
    c.fillStyle = '#0B0D11'; c.beginPath(); c.arc(g.cx, g.cy, g.core, 0, TAU); c.fill();
    c.strokeStyle = act ? rgba(act.rgb, 0.55) : 'rgba(255,255,255,0.1)'; c.lineWidth = 1.5; c.stroke();
    const fit = (t, size) => { c.font = `700 ${size}px "Inter Tight", Inter, system-ui, sans-serif`; let s = size; while (c.measureText(t).width > g.core * 1.8 && s > 10) { s--; c.font = `700 ${s}px "Inter Tight", Inter, system-ui, sans-serif`; } };
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const drawLabel = (L, alpha) => {
      if (alpha <= 0.01) return;
      fit(L.text, Math.round(g.core * 0.34)); c.fillStyle = `rgba(242,244,247,${alpha})`; c.fillText(L.text, g.cx, g.cy - (L.sub ? g.core * 0.16 : 0));
      if (L.sub) { c.font = `600 ${Math.max(10, Math.round(g.core * 0.2))}px "Inter Tight", Inter, system-ui, sans-serif`; c.fillStyle = act ? rgba(act.rgb, alpha) : `rgba(195,201,210,${alpha})`; c.fillText(L.sub, g.cx, g.cy + g.core * 0.26); }
    };
    if (this.label.prev && this.label.fade < 1) drawLabel(this.label.prev, 1 - this.label.fade);
    drawLabel(this.label, this.label.fade);
    c.textBaseline = 'alphabetic';

    // tick stream: each tick a particle; ties (didn't move) glow gold on the midline
    const fid = this.focusId(), fs = this.mods.get(fid), ticks = (this.strip.get(fid) || []).slice(-STRIP);
    this.stripShift = still ? 0 : ease(this.stripShift, 0, 9, dt);
    const y0 = g.stripY + g.stripH / 2 + 4, gap = (this.w - 24) / STRIP;
    c.fillStyle = 'rgba(255,255,255,0.03)'; c.fillRect(8, g.stripY + 8, this.w - 16, g.stripH - 8);
    c.strokeStyle = 'rgba(245,215,110,0.18)'; c.lineWidth = 1; c.beginPath(); c.moveTo(12, y0); c.lineTo(this.w - 12, y0); c.stroke();
    let ties = 0;
    ticks.forEach((t, i) => {
      const x = 12 + (i + (STRIP - ticks.length) + this.stripShift) * gap + gap / 2;
      if (t.d === 0) {
        ties++;
        const k = i === ticks.length - 1 ? 1 - this.stripShift * 0.5 : 1;
        c.fillStyle = 'rgba(245,215,110,0.22)'; c.beginPath(); c.arc(x, y0, 6 * k, 0, TAU); c.fill();
        c.fillStyle = TIE; c.beginPath(); c.arc(x, y0, 2.8, 0, TAU); c.fill();
      } else {
        const dy = Math.min(1, Math.sqrt(t.mag) / 4) * (g.stripH / 2 - 14) * -t.d;
        c.strokeStyle = t.d > 0 ? 'rgba(47,208,138,0.45)' : 'rgba(255,90,95,0.45)'; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y0 + dy); c.stroke();
        c.fillStyle = t.d > 0 ? UP : DOWN; c.beginPath(); c.arc(x, y0 + dy, 2.2, 0, TAU); c.fill();
      }
    });
    c.font = '600 11px Inter, system-ui, sans-serif'; c.textAlign = 'left'; c.fillStyle = 'rgba(195,201,210,0.85)';
    c.fillText(fs ? `${fs.name} · last ${ticks.length} ticks` : 'Waiting for ticks', 14, g.stripY + 22);
    c.textAlign = 'right'; c.fillStyle = TIE;
    if (ticks.length) c.fillText(`${ties} didn’t move (${Math.round((ties / ticks.length) * 100)}%)`, this.w - 14, g.stripY + 22);
    this.dirty = false;
  }
}
