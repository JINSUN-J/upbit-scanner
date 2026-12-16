// 시장 미시구조 실시간 수집기 v0 (연구용, 2026-12-16) — 무인 실행기와 완전히 별도의 프로세스·별도의 웹소켓 연결.
// 업비트 공개 시세(체결·호가)만 사용. API 키·계좌·주문 기능 없음. 매매 판단에 쓰지 않고 기록만 한다.
//
// 저장 (~/UpbitVerify/micro/<날짜>/):
//  - trades-HH.jsonl.gz   : 전 원화 종목 체결 원본 [ts, code, price, volume, side(+1 매수체결 / -1 매도체결), seq]
//  - features-HH.jsonl.gz : 종목별 10초 집계 — 체결 수, 매수·매도 체결 금액(CVD 재료), 시가·고가·저가·종가, OFI(최우선 호가, 수량),
//                           OBI(5호가 금액 기준 평균), 스프레드(평균·최대 %), 5호가 매수·매도 잔량 금액(끝), 호가 갱신 수, 1초 최대 매도 체결 금액
//  - micro-status.json    : 수집 상태 (메시지 수, 종목 수, 마지막 수신, 메모리)
// 순간 급락·호가 공백 감지 (기록 전용): 60초 안 고점 대비 −5% 이하 또는 스프레드 3% 이상 → 3분 뒤 직전 10분 + 이후 3분의
//   체결 원본과 1초 간격 호가(10호가)를 ~/UpbitVerify/incidents/auto-<종목>-<시각>/ 에 저장.
// 실행: node micro_recorder.mjs  (창을 닫으면 중지)
import fs from 'fs'; import os from 'os'; import path from 'path'; import zlib from 'zlib';

const HOME = process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify');
const ROOT = path.join(HOME, 'micro'); fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
const INC = path.join(HOME, 'incidents'); fs.mkdirSync(INC, { recursive: true, mode: 0o700 });
const LOCK = path.join(ROOT, 'recorder.pid');
try { const old = Number(fs.readFileSync(LOCK, 'utf8')); if (old && old !== process.pid) { try { process.kill(old, 0); console.log(`이미 실행 중입니다 (PID ${old}).`); process.exit(0); } catch {} } } catch {}
fs.writeFileSync(LOCK, String(process.pid));
const BOOK_RING_MS = 10 * 60000, TRADE_RING_MS = 13 * 60000, INC_COOLDOWN = 30 * 60000;
const kstDay = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const kstHour = (t) => new Date(t + 9 * 3600000).toISOString().slice(11, 13);

// ---------- 시간별 gzip 파일 ----------
const sinks = {};
function sink(kind, t) {
  const key = kind + kstDay(t) + kstHour(t);
  if (sinks[kind] && sinks[kind].key === key) return sinks[kind].gz;
  if (sinks[kind]) sinks[kind].gz.end();
  const dir = path.join(ROOT, kstDay(t)); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gz = zlib.createGzip({ level: 6 });
  gz.pipe(fs.createWriteStream(path.join(dir, `${kind}-${kstHour(t)}.jsonl.gz`), { flags: 'a', mode: 0o600 }));
  sinks[kind] = { key, gz };
  return gz;
}

// ---------- 종목 상태 ----------
const S = new Map();
function st(code) {
  let s = S.get(code);
  if (!s) S.set(code, s = { code, book: null, prevBest: null, acc: null, trades: [], books: [], lastBookSave: 0, last: null, incAt: 0, sec: { t: 0, sell: 0, max: 0 } });
  return s;
}
function newAcc() { return { n: 0, bv: 0, sv: 0, p0: null, p1: null, hi: -Infinity, lo: Infinity, ofi: 0, obiS: 0, obiN: 0, sprS: 0, sprN: 0, sprMax: 0, bu: 0, sellBurst: 0 }; }

function onTrade(j, now) {
  const code = j.cd, price = j.tp, vol = j.tv, side = j.ab === 'BID' ? 1 : -1, ts = j.ttms, seq = j.sid;
  if (!code || !price || !vol || j.st === 'SNAPSHOT') return;
  const s = st(code);
  sink('trades', ts).write(JSON.stringify([ts, code, price, vol, side, seq]) + '\n');
  const a = s.acc || (s.acc = newAcc());
  const v = price * vol;
  a.n++; if (side > 0) a.bv += v; else a.sv += v;
  if (a.p0 === null) a.p0 = price; a.p1 = price; a.hi = Math.max(a.hi, price); a.lo = Math.min(a.lo, price);
  const sec = Math.floor(ts / 1000);
  if (s.sec.t !== sec) { s.sec = { t: sec, sell: 0 }; }
  if (side < 0) { s.sec.sell += v; a.sellBurst = Math.max(a.sellBurst, s.sec.sell); }
  s.last = price;
  s.trades.push([ts, price, vol, side, seq]);
  if (s.trades.length > 50 && s.trades[0][0] < ts - TRADE_RING_MS) { let i = 0; while (i < s.trades.length && s.trades[i][0] < ts - TRADE_RING_MS) i++; s.trades.splice(0, i); }
}

function onBook(j, now) {
  const code = j.cd, u = j.obu;
  if (!code || !u || !u.length) return;
  const s = st(code);
  const a = s.acc || (s.acc = newAcc());
  const b = u[0];
  // OFI (Cont·Kukanov·Stoikov, 최우선 호가 수량 기준)
  if (s.prevBest) {
    const p = s.prevBest;
    a.ofi += (b.bp >= p.bp ? b.bs : 0) - (b.bp <= p.bp ? p.bs : 0) - (b.ap <= p.ap ? b.as : 0) + (b.ap >= p.ap ? p.as : 0);
  }
  s.prevBest = { bp: b.bp, bs: b.bs, ap: b.ap, as: b.as };
  let bv = 0, av = 0;
  for (const x of u.slice(0, 5)) { bv += x.bp * x.bs; av += x.ap * x.as; }
  if (bv + av > 0) { a.obiS += (bv - av) / (bv + av); a.obiN++; }
  const spr = b.bp > 0 ? (b.ap / b.bp - 1) * 100 : null;
  if (spr != null) { a.sprS += spr; a.sprN++; a.sprMax = Math.max(a.sprMax, spr); }
  a.bu++; a.bd5 = bv; a.ad5 = av;
  s.book = u;
  const ts = j.tms || now;
  if (ts - s.lastBookSave >= 1000) {
    s.lastBookSave = ts;
    s.books.push([ts, u.slice(0, 10).map((x) => [x.ap, x.as, x.bp, x.bs])]);
    if (s.books.length > 50 && s.books[0][0] < ts - BOOK_RING_MS - 3 * 60000) { let i = 0; while (i < s.books.length && s.books[i][0] < ts - BOOK_RING_MS - 3 * 60000) i++; s.books.splice(0, i); }
  }
}

// ---------- 10초 집계 저장 ----------
setInterval(() => {
  const t = Math.floor(Date.now() / 10000) * 10000;
  const out = sink('features', t);
  for (const s of S.values()) {
    const a = s.acc; if (!a) continue;
    if (a.n || a.bu) out.write(JSON.stringify({ t, c: s.code, n: a.n, bv: Math.round(a.bv), sv: Math.round(a.sv), o: a.p0, h: a.n ? a.hi : null, l: a.n ? a.lo : null, cl: a.p1 ?? s.last,
      ofi: +a.ofi.toFixed(4), obi: a.obiN ? +(a.obiS / a.obiN).toFixed(4) : null, spr: a.sprN ? +(a.sprS / a.sprN).toFixed(4) : null, sprMax: +a.sprMax.toFixed(4),
      bd5: a.bd5 ? Math.round(a.bd5) : null, ad5: a.ad5 ? Math.round(a.ad5) : null, bu: a.bu, sb: Math.round(a.sellBurst) }) + '\n');
    s.acc = null;
  }
  for (const k in sinks) sinks[k].gz.flush(); // 비정상 종료 때 잃는 양을 10초분 이내로
}, 10000).unref();

// ---------- 순간 급락·호가 공백 감지 (기록 전용) ----------
const pending = [];
setInterval(() => {
  const now = Date.now();
  for (const s of S.values()) {
    if (!s.trades.length || now - s.incAt < INC_COOLDOWN) continue;
    let hi = -Infinity; for (let i = s.trades.length - 1; i >= 0 && s.trades[i][0] >= now - 60000; i--) hi = Math.max(hi, s.trades[i][1]);
    const drop = hi > 0 && s.last ? (s.last / hi - 1) * 100 : 0;
    const b = s.book && s.book[0]; const spr = b && b.bp > 0 ? (b.ap / b.bp - 1) * 100 : 0;
    if (drop <= -5 || spr >= 3) {
      s.incAt = now;
      pending.push({ code: s.code, t: now, why: drop <= -5 ? `60초 고점 대비 ${drop.toFixed(2)}%` : `스프레드 ${spr.toFixed(2)}%`, dumpAt: now + 3 * 60000 });
      console.log(new Date().toLocaleTimeString('ko-KR'), '급변 감지', s.code, pending[pending.length - 1].why);
    }
  }
  for (let i = pending.length - 1; i >= 0; i--) {
    const p = pending[i]; if (now < p.dumpAt) continue;
    pending.splice(i, 1);
    const s = S.get(p.code); if (!s) continue;
    const dir = path.join(INC, `auto-${p.code}-${new Date(p.t + 9 * 3600000).toISOString().slice(0, 19).replace(/[-:T]/g, '')}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const from = p.t - BOOK_RING_MS;
    fs.writeFileSync(path.join(dir, 'trades.json'), JSON.stringify(s.trades.filter((x) => x[0] >= from)));
    fs.writeFileSync(path.join(dir, 'books_1s_top10.json'), JSON.stringify(s.books.filter((x) => x[0] >= from)));
    fs.writeFileSync(path.join(dir, 'README.txt'), `감지 ${new Date(p.t).toISOString()} · ${p.code} · ${p.why}\n체결: [ts, 가격, 수량, 방향(+1 매수체결/-1 매도체결), 체결번호]\n호가: [ts, [[매도호가, 매도잔량, 매수호가, 매수잔량] × 10]] (1초 간격 표본)\n`);
    console.log('급변 원자료 저장', dir);
  }
}, 1000).unref();

// ---------- 웹소켓 ----------
let ws = null, msgs = 0, lastMsg = 0, connects = 0, codes = [];
async function loadCodes() {
  const r = await fetch('https://api.upbit.com/v1/market/all', { headers: { accept: 'application/json' } });
  const j = await r.json();
  codes = j.filter((m) => m.market.startsWith('KRW-')).map((m) => m.market);
}
function connect() {
  connects++;
  ws = new WebSocket('wss://api.upbit.com/websocket/v1');
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { ws.send(JSON.stringify([{ ticket: 'micro-recorder-' + Date.now() }, { type: 'trade', codes, isOnlyRealtime: true }, { type: 'orderbook', codes, isOnlyRealtime: true }, { format: 'SIMPLE' }])); console.log(new Date().toLocaleTimeString('ko-KR'), `연결 · ${codes.length}종목 체결·호가 구독`); };
  const dec = new TextDecoder();
  ws.onmessage = (ev) => {
    let j; try { j = JSON.parse(typeof ev.data === 'string' ? ev.data : dec.decode(ev.data)); } catch { return; }
    const now = Date.now(); msgs++; lastMsg = now;
    if (j.ty === 'trade') onTrade(j, now); else if (j.ty === 'orderbook') onBook(j, now);
  };
  ws.onclose = () => { console.log(new Date().toLocaleTimeString('ko-KR'), '연결 끊김 — 5초 뒤 재연결'); setTimeout(connect, 5000); };
  ws.onerror = () => { try { ws.close(); } catch {} };
}
setInterval(() => { if (ws && ws.readyState === 1 && Date.now() - lastMsg > 30000) { console.log('30초 수신 없음 — 재연결'); try { ws.close(); } catch {} } }, 10000).unref();
let lastCount = 0;
setInterval(() => {
  const m = process.memoryUsage();
  const stt = { t: Date.now(), pid: process.pid, connected: !!(ws && ws.readyState === 1), connects, markets: S.size, msgsPerSec: +((msgs - lastCount) / 10).toFixed(1), lastMsg, rssMB: Math.round(m.rss / 1e6), heapMB: Math.round(m.heapUsed / 1e6), pendingIncidents: pending.length };
  lastCount = msgs;
  fs.writeFileSync(path.join(ROOT, 'micro-status.json'), JSON.stringify(stt));
}, 10000).unref();
process.on('SIGINT', () => { for (const k in sinks) sinks[k].gz.end(); setTimeout(() => process.exit(0), 500); });
await loadCodes();
connect();
console.log('시장 미시구조 수집기 실행 중 — 창을 닫으면 중지됩니다. (주문·계좌 기능 없음)');
