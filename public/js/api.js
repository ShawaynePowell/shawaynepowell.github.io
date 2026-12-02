// Deriv API (new): REST through the same-origin /api proxy, WebSockets direct.
// No legacy endpoints, no `authorize` message: the trading socket URL carries a one-time password.

// Deriv's REST API allows browser calls (CORS) from any origin, so we call it directly.
// If a browser or network blocks that, we fall back to the same-origin relay at /api
// (functions/api/[[path]].js), which exists when the site is hosted on Cloudflare Pages.
export const REST_BASE = 'https://api.derivws.com';
export const RELAY_BASE = '/api';
export const PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const PING_MS = 30_000;
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];

export class ApiError extends Error {
  constructor(message, { code = '', status = 0 } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Auth providers give REST headers. PatAuth is today's single-user flow.
 * Seam for later: an OAuthAuth (auth.deriv.com, PKCE, token exchanged server-side) only needs
 * to return { Authorization: `Bearer ${accessToken}` } — Deriv-App-ID is not required for OAuth.
 */
export class PatAuth {
  constructor(appId, token) {
    this.kind = 'pat';
    this.appId = String(appId).trim();
    this.token = String(token).trim();
  }
  headers() {
    return { Authorization: `Bearer ${this.token}`, 'Deriv-App-ID': this.appId };
  }
}

async function rest(auth, path, { method = 'GET' } = {}) {
  let res;
  const opts = { method, headers: auth.headers(), cache: 'no-store' };
  try {
    res = await fetch(REST_BASE + path, opts);
  } catch {
    try {
      res = await fetch(RELAY_BASE + path, opts);
      if (res.status === 404 && !(res.headers.get('content-type') || '').includes('json')) throw new Error('no relay');
    } catch {
      throw new ApiError('Couldn’t reach Deriv. Check your connection and try again.', { code: 'Network' });
    }
  }
  // Documented errors are JSON ({errors: [{code, message}]}), but some come back as plain text
  // (e.g. 401 "Invalid token format"), so read text and parse when we can.
  let text = '';
  try { text = await res.text(); } catch { /* empty body */ }
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    const e = body?.errors?.[0];
    const plain = !body && text.trim() ? text.trim().slice(0, 200) : '';
    const msg = e?.message || plain || `Deriv answered with status ${res.status}.`;
    throw new ApiError(/[.!?]$/.test(msg) ? msg : `${msg}.`, { code: e?.code || '', status: res.status });
  }
  return body;
}

/** GET /trading/v1/options/accounts → [{account_id, balance, currency, group, status, account_type}] */
export async function listAccounts(auth) {
  const body = await rest(auth, '/trading/v1/options/accounts');
  return Array.isArray(body?.data) ? body.data : [];
}

/** POST /trading/v1/options/accounts/{id}/otp → wss URL with a one-time password. */
export async function getOtpUrl(auth, accountId) {
  const body = await rest(auth, `/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`, { method: 'POST' });
  const url = body?.data?.url;
  if (!url) throw new ApiError('Deriv didn’t return a trading connection. Try again.', { code: 'NoUrl' });
  return url;
}

/**
 * WebSocket wrapper: req_id promises, streams, ping, reconnect with backoff.
 * getUrl is called on every (re)connect, so the trading socket fetches a fresh OTP each time.
 */
export class DerivSocket {
  constructor({ getUrl, name = 'socket', onStatus = () => {}, WebSocketImpl = globalThis.WebSocket }) {
    this.getUrl = getUrl;
    this.name = name;
    this.onStatus = onStatus;
    this.WS = WebSocketImpl;
    this.ws = null;
    this.reqId = 0;
    this.pending = new Map(); // req_id → {resolve, reject, timer, msgType}
    this.streams = new Map(); // req_id → {req, handler, persistent, subId}
    this.closedByUser = false;
    this.attempt = 0;
    this.status = 'idle';
    this.opening = null;
  }

  setStatus(s, detail) {
    this.status = s;
    this.onStatus(s, detail);
  }

  connect() {
    if (this.ws && this.ws.readyState === 1) return Promise.resolve();
    if (this.opening) return this.opening;
    this.closedByUser = false;
    this.opening = this._open().finally(() => { this.opening = null; });
    return this.opening;
  }

  async _open() {
    this.setStatus('connecting');
    const url = await this.getUrl();
    await new Promise((resolve, reject) => {
      let ws;
      try { ws = new this.WS(url); } catch (e) { reject(new ApiError('Couldn’t open the connection to Deriv.', { code: 'Socket' })); return; }
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.attempt = 0;
        this.setStatus('open');
        this._startPing();
        this._resubscribe();
        resolve();
      };
      ws.onmessage = (ev) => this._onMessage(ev.data);
      ws.onerror = () => {};
      ws.onclose = () => {
        this._stopPing();
        this._failPending('The connection to Deriv dropped before an answer arrived.');
        if (!opened) reject(new ApiError('Couldn’t connect to Deriv.', { code: 'Socket' }));
        if (this.ws === ws) this.ws = null;
        if (!this.closedByUser) this._scheduleReconnect();
        else this.setStatus('closed');
      };
    });
  }

  _scheduleReconnect() {
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt++;
    this.setStatus('reconnecting', delay);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.closedByUser) return;
      this.connect().catch(() => { if (!this.closedByUser && !this.ws) this._scheduleReconnect(); });
    }, delay);
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => { this.send({ ping: 1 }, { timeout: 10_000 }).catch(() => {}); }, PING_MS);
  }
  _stopPing() { clearInterval(this.pingTimer); }

  _failPending(message) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ApiError(message, { code: 'Disconnected' }));
    }
    this.pending.clear();
  }

  _resubscribe() {
    const old = [...this.streams.entries()];
    this.streams.clear();
    for (const [, s] of old) {
      if (!s.persistent) { s.onDrop?.(); continue; }
      this._startStream(s);
    }
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const id = msg.req_id;
    const stream = id !== undefined ? this.streams.get(id) : null;
    if (stream) {
      if (msg.subscription?.id) stream.subId = msg.subscription.id;
      const p = this.pending.get(id);
      if (p) {
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (msg.error) { this.streams.delete(id); p.reject(new ApiError(msg.error.message, { code: msg.error.code })); return; }
        p.resolve(msg);
      }
      if (!msg.error) stream.handler(msg);
      return;
    }
    const p = id !== undefined ? this.pending.get(id) : null;
    if (p) {
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new ApiError(msg.error.message, { code: msg.error.code }));
      else p.resolve(msg);
    }
  }

  _raw(req) {
    if (!this.ws || this.ws.readyState !== 1) throw new ApiError('Not connected to Deriv yet. Wait a moment and try again.', { code: 'NotConnected' });
    this.ws.send(JSON.stringify(req));
  }

  /** One request, one answer. */
  async send(req, { timeout = 20_000 } = {}) {
    if (!this.ws || this.ws.readyState !== 1) await this.connect();
    const req_id = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(req_id);
        reject(new ApiError('Deriv took too long to answer.', { code: 'Timeout' }));
      }, timeout);
      this.pending.set(req_id, { resolve, reject, timer });
      try { this._raw({ ...req, req_id }); } catch (e) { clearTimeout(timer); this.pending.delete(req_id); reject(e); }
    });
  }

  _startStream(s) {
    const req_id = ++this.reqId;
    s.reqId = req_id;
    s.subId = null;
    this.streams.set(req_id, s);
    const first = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(req_id); reject(new ApiError('Deriv took too long to answer.', { code: 'Timeout' })); }, 20_000);
      this.pending.set(req_id, { resolve, reject, timer });
    });
    try { this._raw({ ...s.req, subscribe: 1, req_id }); } catch (e) { this.streams.delete(req_id); this.pending.delete(req_id); return Promise.reject(e); }
    return first;
  }

  /**
   * Start a stream. handler gets every message (the first answer included).
   * persistent streams are re-sent after a reconnect; others call onDrop.
   */
  async subscribe(req, handler, { persistent = true, onDrop } = {}) {
    if (!this.ws || this.ws.readyState !== 1) await this.connect();
    const s = { req, handler, persistent, onDrop, subId: null, reqId: 0 };
    const first = await this._startStream(s);
    return {
      first,
      forget: () => {
        this.streams.delete(s.reqId);
        if (s.subId && this.ws?.readyState === 1) this.send({ forget: s.subId }).catch(() => {});
      },
    };
  }

  close() {
    this.closedByUser = true;
    clearTimeout(this.reconnectTimer);
    this._stopPing();
    this.streams.clear();
    this._failPending('Connection closed.');
    try { this.ws?.close(); } catch { /* already closed */ }
    this.ws = null;
    this.setStatus('closed');
  }
}
