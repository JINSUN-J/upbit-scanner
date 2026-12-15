// 업비트 공개 API 연결 계층
// 실측 결과(2026-12-15): 브라우저에서 보내는 요청은 Origin 헤더 때문에
// REST와 WebSocket 연결을 합쳐 약 10초당 1회로 제한된다.
// 그래서 모든 요청을 하나의 "슬롯" 대기열로 직렬화한다.

const REST_BASE = 'https://api.upbit.com/v1';
const WS_URL = 'wss://api.upbit.com/websocket/v1';
let SLOT_GAP_MS = 10500;     // 요청 간 최소 간격 (브라우저)
export function setSlotGap(ms) { SLOT_GAP_MS = ms; } // 서버측 실행(자동 백테스트)은 Origin 제한이 없어 더 짧게
// 429·연결 실패가 이어지면 대기를 15초 → 30초 → 60초 → 최대 2분으로 늘린다.
// 실측(2026-12-15): 제한 상태에서 10초 간격 재시도를 계속하면 제한이 풀리지 않았고, 2분 쉬면 풀렸다.
export function backoffMs(fails) { return Math.min(120000, 15000 * Math.pow(2, Math.max(0, fails - 1))); }

// ---------- 요청 슬롯 스케줄러 ----------
class SlotScheduler {
  constructor() {
    this.last = 0;
    this.queue = [];      // {priority, resolve, label}
    this.timer = null;
    this.listeners = new Set();
    this.fails = 0;          // 연속 실패 횟수 (429, WebSocket 연결 실패)
    this.blockedUntil = 0;
  }
  reportFail() {
    this.fails += 1;
    const wait = backoffMs(this.fails);
    this.blockedUntil = Date.now() + wait;
    this.last = Math.max(this.last, this.blockedUntil - SLOT_GAP_MS);
    this.emit();
    return wait;
  }
  reportOk() { if (this.fails) { this.fails = 0; this.blockedUntil = 0; this.emit(); } }
  onChange(fn) { this.listeners.add(fn); }
  emit() { this.listeners.forEach((fn) => fn(this.status())); }
  status() {
    return { pending: this.queue.length, next: this.queue[0] ? this.queue[0].label : null, fails: this.fails, blockedUntil: this.blockedUntil };
  }
  // valid: 차례가 왔을 때 아직 필요한 요청인지 확인하는 함수 (불필요하면 슬롯을 쓰지 않고 취소)
  acquire(priority = 5, label = '', valid = null) {
    return new Promise((resolve) => {
      this.queue.push({ priority, resolve, label, valid });
      this.queue.sort((a, b) => a.priority - b.priority);
      this.emit();
      this.pump();
    });
  }
  // 같은 라벨 요청은 대기열에서 하나만 유지
  has(label) { return this.queue.some((q) => q.label === label); }
  penalize(ms) { this.last = Math.max(this.last, Date.now() + ms - SLOT_GAP_MS); }
  pump() {
    if (this.timer || !this.queue.length) return;
    const wait = Math.max(0, this.last + SLOT_GAP_MS - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      let job = this.queue.shift();
      while (job && job.valid && !job.valid()) { job.resolve(false); job = this.queue.shift(); }
      if (job) {
        this.last = Date.now();
        job.resolve(true);
      }
      this.emit();
      this.pump();
    }, wait);
  }
}

export const slots = new SlotScheduler();

// ---------- REST ----------
export async function rest(path, { priority = 5, label = path, retries = 2, valid = null } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const go = await slots.acquire(priority, label, valid);
    if (go === false) throw new Error('cancelled');
    let res;
    try {
      res = await fetch(REST_BASE + path, { cache: 'no-store' });
    } catch (e) {
      if (attempt === retries) throw new Error('네트워크 오류: ' + e.message);
      continue;
    }
    if (res.status === 429 || res.status === 418) {
      const wait = slots.reportFail();
      if (attempt === retries) throw new Error(`업비트 요청 제한(${res.status}) — ${Math.round(wait / 1000)}초 대기`);
      continue;
    }
    if (!res.ok) throw new Error('API 오류 ' + res.status);
    slots.reportOk();
    return res.json();
  }
  throw new Error('요청 실패');
}

export function fetchMarkets() {
  return rest('/market/all?is_details=true', { priority: 0, label: 'markets' });
}

// unit: 1,3,5,15... / to: ISO 문자열(선택)
export function fetchMinuteCandles(market, unit, count = 200, to = null, priority = 5, valid = null) {
  let q = `/candles/minutes/${unit}?market=${encodeURIComponent(market)}&count=${count}`;
  if (to) q += `&to=${encodeURIComponent(to)}`;
  return rest(q, { priority, label: `c${unit}:${market}:${to || ''}`, valid }).then(normalizeCandles);
}

// 업비트 캔들은 최신순으로 오므로 시간 오름차순으로 뒤집는다
export function normalizeCandles(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((c) => ({
      t: Date.parse(c.candle_date_time_utc + 'Z'),
      o: c.opening_price,
      h: c.high_price,
      l: c.low_price,
      c: c.trade_price,
      v: c.candle_acc_trade_volume,
      q: c.candle_acc_trade_price,
    }))
    .sort((a, b) => a.t - b.t);
}

// ---------- WebSocket ----------
// DEFAULT/SIMPLE 두 형식을 모두 읽을 수 있게 정규화
function pick(j, a, b) { return j[a] !== undefined ? j[a] : j[b]; }

export function normalizeTicker(j) {
  return {
    code: pick(j, 'code', 'cd'),
    price: pick(j, 'trade_price', 'tp'),
    changeRate: pick(j, 'signed_change_rate', 'scr'),
    high: pick(j, 'high_price', 'hp'),
    low: pick(j, 'low_price', 'lp'),
    open: pick(j, 'opening_price', 'op'),
    vol24: pick(j, 'acc_trade_price_24h', 'atp24h'),
    tradeVol: pick(j, 'trade_volume', 'tv'),
    askBid: pick(j, 'ask_bid', 'ab'),
    ts: pick(j, 'trade_timestamp', 'ttms') || pick(j, 'timestamp', 'tms'),
    warning: pick(j, 'market_warning', 'mw'),
    delisting: pick(j, 'delisting_date', 'dd'),
    suspended: pick(j, 'is_trading_suspended', 'its'),
    state: pick(j, 'market_state', 'ms'),
    streamType: pick(j, 'stream_type', 'st'),
  };
}

// 체결(trade) — v1.0.9: 체결 집계는 trade 스트림만 사용 (ticker는 중복·누락이 있어 집계에 부적합, 실측 확인)
export function normalizeTrade(j) {
  return {
    code: pick(j, 'code', 'cd'),
    price: pick(j, 'trade_price', 'tp'),
    vol: pick(j, 'trade_volume', 'tv'),
    askBid: pick(j, 'ask_bid', 'ab'),
    ts: pick(j, 'trade_timestamp', 'ttms'),
    seq: pick(j, 'sequential_id', 'sid'),
    streamType: pick(j, 'stream_type', 'st'),
  };
}

export function normalizeOrderbook(j) {
  const units = pick(j, 'orderbook_units', 'obu') || [];
  return {
    code: pick(j, 'code', 'cd'),
    ts: pick(j, 'timestamp', 'tms'),
    totalAsk: pick(j, 'total_ask_size', 'tas'),
    totalBid: pick(j, 'total_bid_size', 'tbs'),
    units: units.map((u) => ({
      ap: pick(u, 'ask_price', 'ap'),
      as: pick(u, 'ask_size', 'as'),
      bp: pick(u, 'bid_price', 'bp'),
      bs: pick(u, 'bid_size', 'bs'),
    })),
  };
}

export class UpbitSocket {
  constructor({ onTicker, onTrade, onOrderbook, onStatus }) {
    this.onTicker = onTicker;
    this.onTrade = onTrade;
    this.onOrderbook = onOrderbook;
    this.onStatus = onStatus;
    this.ws = null;
    this.tickerCodes = [];
    this.orderbookCodes = [];
    this.retry = 0;
    this.lastMessage = 0;
    this.manualClose = false;
    this.connecting = false;
    this.dec = new TextDecoder();
    this.watchdog = setInterval(() => this.checkAlive(), 5000);
  }

  setStatus(state, detail = '') { this.onStatus && this.onStatus(state, detail); }

  async connect() {
    if (this.connecting) return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.connecting = true;
    this.manualClose = false;
    this.setStatus('connecting', this.retry ? `재연결 시도 ${this.retry}회차` : '');
    await slots.acquire(1, 'ws-connect');
    let ws;
    try {
      ws = new WebSocket(WS_URL);
    } catch (e) {
      this.connecting = false;
      this.scheduleReconnect('연결 생성 실패');
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      slots.reportOk();
      this.connecting = false;
      this.retry = 0;
      this.lastMessage = Date.now();
      this.sendSubscription();
      this.setStatus('open');
    };
    ws.onmessage = (e) => {
      this.lastMessage = Date.now();
      let j;
      try {
        j = JSON.parse(typeof e.data === 'string' ? e.data : this.dec.decode(e.data));
      } catch (err) { return; }
      const type = pick(j, 'type', 'ty');
      if (type === 'trade') this.onTrade && this.onTrade(normalizeTrade(j));
      else if (type === 'ticker') this.onTicker(normalizeTicker(j));
      else if (type === 'orderbook') this.onOrderbook(normalizeOrderbook(j));
      else if (j.error) this.setStatus('error', j.error.message || j.error.name || '서버 오류');
    };
    ws.onerror = () => { /* onclose에서 처리 */ };
    ws.onclose = (ev) => {
      this.connecting = false;
      if (this.ws === ws) this.ws = null;
      if (this.manualClose) return;
      // 끊김 원인 기록용: 종료 코드·사유·무응답 강제 종료 여부 (v1.3.1)
      const code = ev && ev.code != null ? ev.code : null;
      const why = this.aliveKill ? '15초간 메시지 없음 → 앱이 연결을 닫음' : code === 1006 ? '비정상 종료(1006: 네트워크 단절·서버 측 종료)' : code === 1000 ? '정상 종료(1000)' : code ? `종료 코드 ${code}${ev.reason ? ' · ' + ev.reason : ''}` : '';
      this.aliveKill = false;
      this.lastClose = { t: Date.now(), code, why, opened };
      if (!opened) {
        const wait = slots.reportFail(); // 연결 자체가 거부됨(요청 제한 가능성) → 대기 늘림
        this.scheduleReconnect(`연결 거부(요청 제한 가능성) · 다음 시도까지 ${Math.round(wait / 1000)}초 이상 대기${why ? ' · ' + why : ''}`);
      } else this.scheduleReconnect(`연결이 끊어졌습니다${why ? ' · ' + why : ''}`);
    };
  }

  scheduleReconnect(reason) {
    this.retry += 1;
    const delay = Math.min(60000, 2000 * Math.pow(1.6, this.retry - 1));
    this.setStatus('closed', `${reason} · ${Math.round(delay / 1000)}초 후 재연결`);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  // 15초 이상 메시지가 없으면 연결이 죽은 것으로 판단
  checkAlive() {
    if (this.ws && this.ws.readyState === 1 && Date.now() - this.lastMessage > 15000) {
      this.aliveKill = true;
      try { this.ws.close(); } catch (e) { /* 무시 */ }
    }
  }

  setCodes(tickerCodes, orderbookCodes) {
    const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    const changed = !same(tickerCodes, this.tickerCodes) || !same(orderbookCodes, this.orderbookCodes);
    this.tickerCodes = tickerCodes.slice();
    this.orderbookCodes = orderbookCodes.slice();
    if (changed && this.ws && this.ws.readyState === 1) this.sendSubscription();
  }

  sendSubscription() {
    if (!this.ws || this.ws.readyState !== 1 || !this.tickerCodes.length) return;
    const msg = [{ ticket: 'upbit-scanner-' + Date.now() }, { type: 'ticker', codes: this.tickerCodes }, { type: 'trade', codes: this.tickerCodes, isOnlyRealtime: true }];
    if (this.orderbookCodes.length) msg.push({ type: 'orderbook', codes: this.orderbookCodes });
    msg.push({ format: 'SIMPLE' });
    try { this.ws.send(JSON.stringify(msg)); } catch (e) { /* 재연결 시 다시 전송 */ }
  }

  isOpen() { return !!(this.ws && this.ws.readyState === 1); }

  close() {
    this.manualClose = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) try { this.ws.close(); } catch (e) { /* 무시 */ }
  }
}
