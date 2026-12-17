#!/usr/bin/env node
// Mac 무인 검증 실행기 (v1.3.0)
// - 웹 스캐너와 「같은 엔진 코드」(js/app.js 이하)를 화면 없이 Node에서 실행한다. 판정 로직을 따로 복제하지 않는다.
// - 업비트 공개 시세(WebSocket·REST)만 사용. API 키·계좌·주문 기능 없음.
// - 모의투자·신호 성과·진단 집계를 파일에 저장 → 재시작해도 이어서 기록.
// - 결과는 report.html (5분마다 갱신)로 확인.
//
// 실행: node runner/headless.mjs   (데이터 폴더: ~/UpbitVerify, 환경변수 UPBIT_VERIFY_HOME으로 변경 가능)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOME = process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify');
const SLOT_MS = Number(process.env.UPBIT_VERIFY_SLOT_MS || 1000); // REST 요청 간격 (기본 1초 — 업비트 공개 API 제한보다 훨씬 느리게)
const RUN_SEC = Number(process.env.UPBIT_VERIFY_RUN_SEC || 0);     // 테스트용: 지정 초 후 종료 (0 = 계속)

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { console.error(`Node.js 22 이상이 필요합니다 (현재 ${process.versions.node}).`); process.exit(1); }
if (typeof WebSocket === 'undefined') { console.error('이 Node.js에는 내장 WebSocket이 없습니다. Node.js 22 LTS 최신판으로 업데이트하세요.'); process.exit(1); }

fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
try { fs.chmodSync(HOME, 0o700); } catch { /* 무시 */ }

// ---------- 중복 실행 방지 ----------
const LOCK = path.join(HOME, 'runner.pid');
try {
  const old = Number(fs.readFileSync(LOCK, 'utf8'));
  if (old && old !== process.pid) { try { process.kill(old, 0); console.error(`이미 실행 중입니다 (PID ${old}). 하나만 실행하세요.`); process.exit(1); } catch { /* 이전 프로세스 없음 */ } }
} catch { /* 없음 */ }
fs.writeFileSync(LOCK, String(process.pid));

// ---------- 저장소 (localStorage 대체: 파일) ----------
const STORE = path.join(HOME, 'store.json');
let mem = {};
try { mem = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { mem = {}; }
let dirty = false;
function flushStore() {
  if (!dirty) return;
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(mem));
  fs.renameSync(tmp, STORE); // 원자적 교체 (쓰는 도중 꺼져도 이전 파일 유지)
  dirty = false;
}
globalThis.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); dirty = true; },
  removeItem: (k) => { delete mem[k]; dirty = true; },
  key: (i) => Object.keys(mem)[i] ?? null,
  get length() { return Object.keys(mem).length; },
};
setInterval(flushStore, 5000).unref();

// ---------- 끝난 신호 보관함 (IndexedDB 대체: JSONL 파일, 추가만) ----------
const ARCH = path.join(HOME, 'signals-archive.jsonl');
globalThis.__archiveStore = {
  async all() {
    if (!fs.existsSync(ARCH)) return [];
    const map = new Map();
    for (const line of fs.readFileSync(ARCH, 'utf8').split('\n')) { if (!line) continue; try { const r = JSON.parse(line); map.set(r.id, r); } catch { /* 깨진 줄 무시 */ } }
    return [...map.values()];
  },
  async put(rows) { fs.appendFileSync(ARCH, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); },
  async clear() { fs.writeFileSync(ARCH, ''); },
};

// ---------- 화면 없는 브라우저 대체 ----------
const noop = () => {};
function el() {
  const target = function () {};
  return new Proxy(target, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'classList') return { add: noop, remove: noop, toggle: noop, contains: () => false };
      if (k === 'style' || k === 'dataset') return {};
      if (k === 'querySelectorAll' || k === 'getElementsByTagName') return () => [];
      if (k === 'value' || k === 'innerHTML' || k === 'textContent') return t[k] ?? '';
      if (k === 'getContext') return () => null;
      if (k in t) return t[k];
      return el();
    },
    set(t, k, v) { t[k] = v; return true; },
    apply() { return el(); },
  });
}
globalThis.__HEADLESS = true;
globalThis.__ADAPTIVE_DEEP = true; // 정밀 분석 종목 수 자동 조절 (10→30, 문제 시 축소)
globalThis.window = globalThis;
globalThis.document = { hidden: false, body: el(), activeElement: null, querySelector: () => el(), querySelectorAll: () => [], getElementById: () => el(), createElement: () => el(), addEventListener: noop, removeEventListener: noop };
globalThis.addEventListener = noop;
globalThis.scrollTo = noop;
globalThis.devicePixelRatio = 1;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop });
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node-headless', storage: null, vibrate: noop }, configurable: true }); } catch { /* 무시 */ }

// ---------- 엔진 시작 (요청 간격만 서버측 실행용으로 조정) ----------
const api = await import(path.join(ROOT, 'js/api.js'));
api.setSlotGap(SLOT_MS);
await import(path.join(ROOT, 'js/app.js'));
const st = globalThis.__scanner;
const { scorecard } = await import(path.join(ROOT, 'js/scorecard.js'));
const { APP_VERSION } = await import(path.join(ROOT, 'js/config.js'));

// ---------- 정기 과거 검증: MORNING 9 (매일 10:41 이후) · 전략 백테스트 (하루 1회) ----------
const { runMorning9, kstDay } = await import(path.join(ROOT, 'js/morning9.js'));
const { runLab, labRuns, STRATEGIES, EXITS } = await import(path.join(ROOT, 'js/lab.js'));
const { store } = await import(path.join(ROOT, 'js/config.js'));
const M9_MARKETS = Number(process.env.UPBIT_VERIFY_M9_MARKETS || 15);
const LAB_MARKETS = Number(process.env.UPBIT_VERIFY_LAB_MARKETS || 5);
let jobRunning = false;
function topMarkets(n) {
  return [...st.scanner.markets.values()].filter((m) => !st.scanner.isExcluded(m, st.settings).length && !(m.cautionFlags && m.cautionFlags.length)).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, n).map((m) => m.code);
}
async function dailyJobs() {
  if (jobRunning || !st.feedOk) return;
  const now = Date.now(), today = kstDay(now);
  const kstMin = Math.floor(((now + 9 * 3600000) % 86400000) / 60000);
  jobRunning = true;
  try {
    if (kstMin >= 10 * 60 + 41 && store.get('runner.m9Day', '') !== today) {
      const mk = topMarkets(M9_MARKETS);
      // 수집 기간 90일 (이미 기록된 날은 다시 받지 않으므로 매일 빠진 날만 채움)
      const M9_DAYS = Number(process.env.UPBIT_VERIFY_M9_DAYS || 90);
      log(`MORNING 9 수집 시작 — ${mk.length}종목 · 최근 ${M9_DAYS}일 중 빠진 날`);
      const out = await runMorning9({ markets: mk, days: M9_DAYS, settings: st.settings });
      store.set('runner.m9Day', today);
      log(`MORNING 9 수집 완료 — 새 사례 ${out.length}건`);
    }
    if (store.get('runner.labDay', '') !== today) {
      const mk = topMarkets(LAB_MARKETS);
      log(`전략 백테스트 시작 — ${mk.join(', ')} · 5분·15분봉`);
      for (const m of mk) await runLab({ market: m, units: [5, 15], bars: 2000, settings: st.settings, onProgress: () => {} });
      store.set('runner.labDay', today);
      log('전략 백테스트 완료');
    }
  } catch (e) { log('정기 검증 오류: ' + e.message); }
  jobRunning = false;
}
setInterval(dailyJobs, 600000).unref();
setTimeout(dailyJobs, 120000).unref();
// ---------- 오전 8:30~10:00 실시간 시장 기록 (1분마다 전 종목 스냅숏, 날짜별 파일) ----------
const LIVE_DIR = path.join(HOME, 'morning-live');
fs.mkdirSync(LIVE_DIR, { recursive: true, mode: 0o700 });
let lastLiveMin = -1;
function morningLive() {
  const now = Date.now();
  const kst = new Date(now + 9 * 3600000);
  const min = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  if (min < 8 * 60 + 30 || min > 10 * 60 || min === lastLiveMin) return;
  lastLiveMin = min;
  const from = now - 60000;
  const rows = [];
  for (const m of st.scanner.markets.values()) {
    let n = 0, buy = 0, sell = 0, maxT = 0;
    for (const t of m.ticks || []) { if (t[0] < from) continue; n++; if (t[2] > 0) buy += t[1]; else sell += t[1]; if (t[1] > maxT) maxT = t[1]; }
    const ob = m.ob && m.ob.units && now - m.ob.ts < 15000 ? m.ob.units.slice(0, 5) : null;
    const bidV = ob ? ob.reduce((a, u) => a + u.bp * u.bs, 0) : null, askV = ob ? ob.reduce((a, u) => a + u.ap * u.as, 0) : null;
    rows.push({ t: now, hm: kst.toISOString().slice(11, 16), code: m.code, price: m.price ?? null, ch24: m.changeRate != null ? +(m.changeRate * 100).toFixed(3) : null, vol24: m.vol24 ?? null,
      trades: n, buyKRW: Math.round(buy), sellKRW: Math.round(sell), maxTradeKRW: Math.round(maxT), obBidPct: ob && bidV + askV > 0 ? +(bidV / (bidV + askV) * 100).toFixed(1) : null, deep: st.scanner.deepSet.includes(m.code), feedOk: !!st.feedOk });
  }
  const file = path.join(LIVE_DIR, kst.toISOString().slice(0, 10) + '.jsonl');
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  if (min % 15 === 0) log(`오전 실시간 기록 ${kst.toISOString().slice(11, 16)} — ${rows.length}종목 (연결 ${st.feedOk ? '정상' : '끊김 — 이 분은 체결 누락 가능'})`);
}
setInterval(morningLive, 5000).unref();

// ---------- 실전 자동매매 연동 파일 (같은 Mac의 연동 도우미가 읽음) ----------
// 검증 게이트를 통과한 전략이 발동한 「실전 매매 후보」만 후보로 내보낸다. 미검증 후보는 절대 넣지 않는다.
const AT_DIR = path.join(HOME, 'autotrade');
fs.mkdirSync(AT_DIR, { recursive: true, mode: 0o700 });
function writeAutotradeFeed() {
  try {
    const now = Date.now();
    const cands = st.analyses.filter((a) => a.status === 'candidate' && a.code !== 'KRW-BTC').map((a) => ({
      code: a.code, name: a.name, score: a.score, price: a.price, setup: a.setup, phase: a.phase && a.phase.key,
      entryLow: a.plan.entryLow, entryHigh: a.plan.entryHigh, stop: a.plan.stop, tp1: a.plan.tp1, tp2: a.plan.tp2, rr: a.plan.rr,
      approved: (a.liveFired || []).filter((f) => { const g = st.gates[f.k] || st.gates[f.k + '|' + f.tf]; return g && g.state === 'approved'; }).map((f) => f.k + (f.tf ? '|' + f.tf : '')),
    })).filter((c) => c.approved.length);
    const gates = Object.entries(st.gates || {}).map(([k, g]) => ({ key: k, name: ((STRATEGIES[k.split('|')[0]] || {}).name || k) + (k.includes('|') ? ` (${k.split('|')[1]}분)` : ''), state: g.state, label: g.label, n: g.n, passed: g.passed, total: g.total, checks: g.checks }));
    const out = { t: now, version: APP_VERSION, feedOk: !!st.feedOk, regime: st.regime, btcBlock: !!(st.btc && st.btc.block), candidates: cands, gates, settings: { gateMinSignals: st.settings.gateMinSignals, patternMinTrades: st.settings.patternMinTrades, gateOn: st.settings.gateOn } };
    const f = path.join(AT_DIR, 'signals.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(out)); fs.renameSync(f + '.tmp', f);
  } catch (e) { log('자동매매 연동 파일 쓰기 실패: ' + e.message); }
}
setInterval(writeAutotradeFeed, 3000).unref();

// ---------- 오전 9시 시장 분석 요약 (10:01 실시간 기록 기준, 10:41 이후 MORNING 9 오늘 사례 추가) ----------
const { summarizeLive, summarizeM9 } = await import(path.join(ROOT, 'runner/morning_summary.mjs'));
const { loadCases } = await import(path.join(ROOT, 'js/morning9.js'));
let morningWritten = '';
function writeMorning(force) {
  try {
    const now = Date.now(), kst = new Date(now + 9 * 3600000), day = kst.toISOString().slice(0, 10);
    const min = kst.getUTCHours() * 60 + kst.getUTCMinutes();
    if (min < 10 * 60 + 1) return;
    const key = day + (store.get('runner.m9Day', '') === day ? '|m9' : '');
    if (!force && morningWritten === key) return;
    const file = path.join(LIVE_DIR, day + '.jsonl');
    let rows = [];
    if (fs.existsSync(file)) rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const out = { day, t: now, source: '오전 실시간 기록(08:30~10:00, 1분 스냅숏) · MORNING 9 1분봉 검증', live: summarizeLive(rows), m9: store.get('runner.m9Day', '') === day ? summarizeM9(loadCases(), day) : null };
    const f = path.join(AT_DIR, 'morning-today.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(out)); fs.renameSync(f + '.tmp', f);
    morningWritten = key;
    log(`오전 시장 분석 요약 작성 — ${day} (${out.live.ok ? out.live.markets + '종목' : out.live.reason}${out.m9 ? ' · MORNING 9 오늘 ' + out.m9.today.n + '건' : ''})`);
  } catch (e) { log('오전 시장 분석 요약 실패: ' + e.message); }
}
setInterval(writeMorning, 30000).unref();
setTimeout(() => writeMorning(true), 20000).unref();

// ---------- v1.4.0 급등 전조 과거 검증 (매일 01:00~06:00 한가할 때, 전 종목 최근 2일 1분봉) ----------
const { backtestMarket, summarizeTrades } = await import(path.join(ROOT, 'js/prelab.js'));
const { detect: preDetectFn, watchExcluded: preExcluded } = await import(path.join(ROOT, 'js/precursor.js'));
const { fetchMinuteCandles, slots: restSlots } = await import(path.join(ROOT, 'js/api.js'));
let prelabRunning = false, prelabWaits = 0;
async function prelabJob(force) {
  const now = Date.now(), kst = new Date(now + 9 * 3600000), day = kst.toISOString().slice(0, 10), h = kst.getUTCHours();
  if (prelabRunning || !st.feedOk || store.get('runner.prelabDay', '') === day) return;
  if (!force && (h < 1 || h >= 6)) return;
  prelabRunning = true;
  const markets = [...st.scanner.markets.values()].filter((m) => !preExcluded(m)).map((m) => m.code);
  const DAYS = Number(process.env.UPBIT_VERIFY_PRELAB_DAYS || 2), PAGES = Math.ceil(DAYS * 1440 / 200);
  log(`급등 전조 과거 검증 시작 — ${markets.length}종목 · 최근 ${DAYS}일 1분봉 (실시간 분석이 한가할 때만 요청)`);
  // 재시작해도 이어서: 오늘 진행분(끝난 종목·거래)을 10종목마다 저장
  const part = store.get('runner.prelabPartial', null);
  const resume = part && part.day === day && part.days === DAYS ? part : { day, days: DAYS, doneCodes: [], trades: [], failed: 0 };
  const trades = resume.trades;
  const doneSet = new Set(resume.doneCodes);
  let done = doneSet.size, failed = resume.failed || 0; prelabWaits = 0;
  if (done) log(`급등 전조 과거 검증 이어서 진행 — 이미 끝난 ${done}종목은 건너뜀`);
  for (const code of markets) {
    if (doneSet.has(code)) continue;
    let bars = [], to = null;
    try {
      for (let p = 0; p < PAGES; p++) {
        // 실시간 수집 최우선: 실시간 분봉 대기열이 있거나, 요청 실패·차단이 있거나, 연결이 끊겼거나, 오전 08:25~10:35면 기다린다
        for (;;) {
          const k = new Date(Date.now() + 9 * 3600000), km = k.getUTCHours() * 60 + k.getUTCMinutes();
          const ss = restSlots.status();
          if (restSlots.queue.length <= 1 && !ss.fails && !(ss.blockedUntil > Date.now()) && st.feedOk && !(km >= 8 * 60 + 25 && km <= 10 * 60 + 35)) break;
          prelabWaits++;
          await new Promise((r) => setTimeout(r, 3000));
        }
        const chunk = await fetchMinuteCandles(code, 1, 200, to, 9);
        if (!chunk.length) break;
        bars = chunk.concat(bars);
        to = new Date(chunk[0].t).toISOString().replace('.000Z', 'Z');
        await new Promise((r) => setTimeout(r, 1500));
      }
      trades.push(...backtestMarket(code, bars, st.settings, preDetectFn));
    } catch (e) { failed++; }
    done++; doneSet.add(code);
    if (done % 10 === 0) store.set('runner.prelabPartial', { day, days: DAYS, doneCodes: [...doneSet], trades, failed });
    if (done % 50 === 0) log(`급등 전조 과거 검증 진행 ${done}/${markets.length}`);
  }
  const out = { day, t: Date.now(), days: DAYS, markets: markets.length, failed, source: '업비트 1분봉 (실제 과거 시세) · 매수 비율은 양봉 근사 · 체결은 다음 봉 시가 + 거래량별 슬리피지 + 수수료',
    waits: prelabWaits, devWindow: '2026-12-16 08:30~10:00 (규칙 설계에 사용 — 성과에서 제외)', summary: summarizeTrades(trades), recent: trades.sort((a, b) => b.t - a.t).slice(0, 60) };
  fs.writeFileSync(path.join(AT_DIR, 'prelab.json.tmp'), JSON.stringify(out)); fs.renameSync(path.join(AT_DIR, 'prelab.json.tmp'), path.join(AT_DIR, 'prelab.json'));
  store.set('runner.prelabDay', day);
  store.set('runner.prelabPartial', null);
  log(`급등 전조 과거 검증 완료 — 거래 ${trades.length}건 · 실패 ${failed}종목`);
  prelabRunning = false;
}
setInterval(() => prelabJob(false), 600000).unref();
// 즉시 실행 요청: 데이터 폴더의 autotrade/prelab.now 파일 (실행 후 삭제)
setInterval(() => { const f = path.join(AT_DIR, 'prelab.now'); if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch {} store.set('runner.prelabDay', ''); prelabJob(true); } }, 30000).unref();

// ---------- v1.4.0 급등 사전 포착률·전략별 순수익 (보고서용, 5분마다) ----------
const { captureStats, PRE_LABEL, PAT_LABEL } = await import(path.join(ROOT, 'js/precursor.js'));
const RES_KEYS = ['pre_gen', 'pre_open9', 'chase15', 'pat_accum', 'pat_stair', 'pat_second'];
const RES_LABEL = { ...PRE_LABEL, ...PAT_LABEL };
function writeSurge() {
  try {
    const now = Date.now();
    const day = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
    const dayStart = Date.parse(day + 'T00:00:00+09:00');
    const cap = captureStats(st.surge.events, st.preLog, st.deepFirst.day === day ? st.deepFirst.at : {}, dayStart);
    const reason = (r) => {
      if (r.preEarly) return '사전 포착 (전조)';
      const pre = st.preLog.find((p) => p.code === r.code && p.t >= r.lowT - 1800000 && p.t <= r.t);
      if (pre && pre.kind === 'chase') return '급등 뒤에만 감지 (추격 구간)';
      if (pre) return `전조 감지가 상승 시작 뒤 (${Math.round((pre.t - r.onsetT) / 60000)}분 늦음)`;
      if (r.t - APP_START < 20 * 60000) return '실행 직후 20분 — 기준선 수집 중';
      return '전조 조건 미충족 (거래대금·매수 우위·가격 조건)';
    };
    const S = st.settings;
    const sumSig = st.signals.summary(S, (x) => x.strategy, (x) => x.kind === 'study' && RES_KEYS.includes(x.strategy));
    // 오탐률: 결과가 확정된 신호 중 진입가 대비 +3%에 한 번도 닿지 못한 비율 (실시간 표본만)
    const fp = {};
    for (const x of st.signals.all()) {
      if (x.kind !== 'study' || !RES_KEYS.includes(x.strategy) || !x.done || !x.entryRef || x.invalid) continue;
      const g = fp[x.strategy] || (fp[x.strategy] = { n: 0, miss: 0, lowLiq: 0 });
      g.n++; if ((x.max / x.entryRef - 1) * 100 < 3) g.miss++;
    }
    // 유동성 점검 (연구 계좌 진입 직전): 24시간 거래대금 30억 미만 / 이상으로 나눠 통과율·평균 왕복 비용·취소 사유
    const liq = { low: { n: 0, ok: 0, cost: [], why: {} }, high: { n: 0, ok: 0, cost: [], why: {} } };
    for (const x of st.liqLog.filter((y) => y.t >= dayStart)) {
      const g = x.lowLiq ? liq.low : liq.high; g.n++; if (x.ok) g.ok++; if (x.cost != null) g.cost.push(x.cost);
      if (!x.ok && x.why) { const k = x.why.replace(/[0-9.+%-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40); g.why[k] = (g.why[k] || 0) + 1; }
    }
    const liqOut = Object.fromEntries(Object.entries(liq).map(([k, g]) => [k, { n: g.n, ok: g.ok, avgCost: g.cost.length ? g.cost.reduce((a, b) => a + b, 0) / g.cost.length : null, why: Object.entries(g.why).sort((a, b) => b[1] - a[1]).slice(0, 4) }]));
    const accKeys = { vPreGen: 'pre_gen', vPreOpen: 'pre_open9', vChase: 'chase15', vAccum: 'pat_accum', vStair: 'pat_stair', vSecond: 'pat_second', cmpNew: null, cmpLegacy: null, inflowAuto: null };
    const acc = Object.entries(accKeys).map(([k]) => {
      const a = k === 'inflowAuto' ? st.inflowAcc : st.cmpAcc[k]; if (!a) return null;
      const x = a.stats({}, S);
      return { key: k, label: { vPreGen: PRE_LABEL.pre_gen, vPreOpen: PRE_LABEL.pre_open9, vChase: PRE_LABEL.chase15, vAccum: '연구: 매집 추정형', vStair: '연구: 계단식 상승형', vSecond: '연구: 2차 상승형', cmpNew: '기존: 새 방식 (전략별 평가)', cmpLegacy: '기존: 단일 점수표', inflowAuto: '기존: 유입 신호' }[k],
        closed: x.closedCount, winRate: x.winRate, expectancy: x.expectancy, realized: x.realized, cumRet: x.cumRet, mdd: x.mdd, maxLossStreak: x.maxLossStreak, cancels: (a.cancels || []).filter((c) => c.t >= dayStart).length, isNew: !!accKeys[k] };
    }).filter(Boolean);
    const out = {
      day, t: now, source: '실시간 체결·시세 (Mac 무인 실행기) — 가상 데이터 아님',
      capture: { n: cap.n, preRate: cap.preRate, deepRate: cap.deepRate, preLagMin: cap.preLagMin, deepLagMin: cap.deepLagMin, preAny: cap.preAny,
        rows: cap.rows.slice(0, 40).map((r) => ({ code: r.code, rise: r.rise, onsetT: r.onsetT, t: r.t, preT: r.preT, preKey: r.preKey, deepT: r.deepT, vol24: r.vol24, why: reason(r) })) },
      signals: sumSig.map((g) => ({ key: g.key, label: RES_LABEL[g.key], count: g.count, settled: g.settled, winRate: g.winRate, expectancy: g.expectancy, net: g.net, mddPct: g.mddPct, maxLossStreak: g.maxLossStreak, repeats: g.dups, falsePos: fp[g.key] && fp[g.key].n ? fp[g.key].miss / fp[g.key].n * 100 : null })),
      liquidity: liqOut,
      sampleNote: '실시간 표본은 모두 v1.4.0(11:50) 이후 신규 발생분 — 규칙 설계에 쓴 오늘 08:30~10:00 기록과 겹치지 않음',
      accounts: acc,
      preToday: st.preLog.filter((p) => p.t >= dayStart).length,
    };
    const f = path.join(AT_DIR, 'surge-today.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(out)); fs.renameSync(f + '.tmp', f);
  } catch (e) { log('급등 포착 요약 실패: ' + e.message); }
}
const APP_START = Date.now();
setInterval(writeSurge, 300000).unref();
setTimeout(writeSurge, 60000).unref();

// ---------- v1.4.3 실시간 모의매매 현황 (2초마다 live.json — 이미 받고 있는 실시간 시세만 사용, 업비트 추가 요청 없음) ----------
let liveSeq = 0;
function writeLive() {
  try {
    const now = Date.now();
    const accounts = [], feed = [];
    for (const ent of st.accountList()) {
      const { key, label, group, acc } = ent;
      if (!acc) continue;
      const positions = Object.values(acc.positions).map((p) => {
        const m = st.scanner.markets.get(p.code);
        const price = m && m.price ? m.price : (p.lastPrice || p.avgPrice);
        const fresh = !!(m && m.price && st.feedOk);
        const value = p.qty * price * (1 - st.settings.slippagePct / 100) * (1 - st.settings.feePct / 100);
        return { code: p.code, name: p.name, avg: p.avgPrice, qty: p.qty, cost: p.costBasis, price, fresh, unreal: value - p.costBasis, ret: (price / p.avgPrice - 1) * 100,
          openedAt: p.openedAt, stop: p.stop, tp1: p.tp1, tp2: p.tp2, tp1Done: !!p.tp1Done, strategy: p.strategy || null };
      });
      const sells = acc.trades.filter((t) => t.side === 'sell');
      const realized = sells.reduce((a, t) => a + (t.pnl || 0), 0);
      const today = kstDay(now);
      const todaySells = sells.filter((t) => kstDay(t.time) === today);
      const gp = sells.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = -sells.filter((t) => t.pnl < 0).reduce((a, t) => a + t.pnl, 0);
      accounts.push({ key, label, group, base: ent.base || null, order: ent.order, status: st.accountStatus(ent), shadowHalts: (acc.shadowHalts || []).slice(-5), sessionEnd: acc.sessionEnd || null, capital: acc.initialCapital, cash: acc.cash, buys: acc.trades.length - sells.length, sells: sells.length, realized,
        todayRealized: todaySells.reduce((a, t) => a + (t.pnl || 0), 0), todayBuys: acc.trades.filter((t) => t.side === 'buy' && kstDay(t.time) === today).length, todaySells: todaySells.length,
        wins: sells.filter((t) => t.pnl > 0).length, pf: gl > 0 ? gp / gl : (gp > 0 ? null : 0), pfNoLoss: gl === 0 && gp > 0,
        unreal: positions.reduce((a, p) => a + p.unreal, 0), positions, lastTrade: acc.trades.length ? acc.trades[acc.trades.length - 1].time : null });
      for (const t of acc.trades.slice(-40)) {
        const basis = t.side === 'sell' && t.pnl != null ? t.amount - (t.fee || 0) - t.pnl : null;
        feed.push({ id: t.id, acc: key, label, group, time: t.time, side: t.side, code: t.code, name: t.name, price: t.price, amount: t.amount, pnl: t.pnl ?? null, ret: basis ? t.pnl / basis * 100 : null, kind: t.kind || null, reason: (t.reason || '').slice(0, 140) });
      }
    }
    feed.sort((a, b) => b.time - a.time);
    if (!writeLive.lab || now - writeLive.labAt > 10000) { writeLive.labAt = now; writeLive.lab = st.labSummary(); writeLive.anti = antiStats(); writeLive.r3 = st.r3Summary ? st.r3Summary() : null; writeLive.fw = st.fwSummary ? st.fwSummary() : null; writeLive.fw4 = st.fw4Summary ? st.fw4Summary() : null; }
    const out = { seq: ++liveSeq, t: now, version: APP_VERSION, feedOk: !!st.feedOk, lastMessage: st.lastMessage || null, accounts, feed: feed.slice(0, 150), sampleStart: st.sampleStart,
      p0Start: st.p0Start, round2: st.round2, versionLog: st.versionLog, lab: writeLive.lab, anti: writeLive.anti, r3: writeLive.r3, fw: writeLive.fw, fw4: writeLive.fw4, entryHalt: st.entryHalt || null };
    const f = path.join(AT_DIR, 'live.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(out)); fs.renameSync(f + '.tmp', f);
  } catch (e) { if (!writeLive.err) { writeLive.err = true; log('실시간 현황 파일 쓰기 실패: ' + e.message); } }
}
setInterval(writeLive, 2000).unref();
// ---------- v1.11.0 6차 AI 능동형 자율투자: ai-fund6/inbox · ai-fund6/state.json (5차와 분리) ----------
const AIF6_DIR = path.join(HOME, 'ai-fund6'), AIF6_IN = path.join(AIF6_DIR, 'inbox'), AIF6_DONE = path.join(AIF6_IN, 'done');
try { fs.mkdirSync(AIF6_DONE, { recursive: true, mode: 0o700 }); } catch { /* 무시 */ }
setInterval(() => {
  try {
    for (const f of fs.readdirSync(AIF6_IN).filter((x) => x.endsWith('.json')).sort()) {
      const src = path.join(AIF6_IN, f);
      let o = null; try { o = JSON.parse(fs.readFileSync(src, 'utf8')); } catch { o = { id: 'bad-' + f, action: 'invalid' }; }
      for (const x of (Array.isArray(o) ? o : [o]).slice(0, 20)) globalThis.__aiInbox6.push(x);
      try { fs.renameSync(src, path.join(AIF6_DONE, Date.now() + '-' + f)); } catch { /* 무시 */ }
    }
  } catch (e) { if (!globalThis.__aif6Err) { globalThis.__aif6Err = true; log('6차 AI 주문 요청 폴더 읽기 실패: ' + e.message); } }
}, 3000).unref();
setInterval(() => {
  try { const f = path.join(AIF6_DIR, 'state.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(st.aif6State())); fs.renameSync(f + '.tmp', f); }
  catch (e) { if (!globalThis.__aif6Err2) { globalThis.__aif6Err2 = true; log('6차 AI 상태 파일 쓰기 실패: ' + e.message); } }
}, 10000).unref();
// ---------- v1.12.0 7차 AI 완전 자율투자: ai-fund7/inbox · ai-fund7/state.json (5·6차와 분리) ----------
const AIF7_DIR = path.join(HOME, 'ai-fund7'), AIF7_IN = path.join(AIF7_DIR, 'inbox'), AIF7_DONE = path.join(AIF7_IN, 'done');
try { fs.mkdirSync(AIF7_DONE, { recursive: true, mode: 0o700 }); } catch { /* 무시 */ }
setInterval(() => {
  try {
    for (const f of fs.readdirSync(AIF7_IN).filter((x) => x.endsWith('.json')).sort()) {
      const src = path.join(AIF7_IN, f);
      let o = null; try { o = JSON.parse(fs.readFileSync(src, 'utf8')); } catch { o = { id: 'bad-' + f, action: 'invalid' }; }
      for (const x of (Array.isArray(o) ? o : [o]).slice(0, 20)) globalThis.__aiInbox7.push(x);
      try { fs.renameSync(src, path.join(AIF7_DONE, Date.now() + '-' + f)); } catch { /* 무시 */ }
    }
  } catch (e) { if (!globalThis.__aif7Err) { globalThis.__aif7Err = true; log('7차 AI 주문 요청 폴더 읽기 실패: ' + e.message); } }
}, 3000).unref();
setInterval(() => {
  try { const f = path.join(AIF7_DIR, 'state.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(st.aif7State())); fs.renameSync(f + '.tmp', f); }
  catch (e) { if (!globalThis.__aif7Err2) { globalThis.__aif7Err2 = true; log('7차 AI 상태 파일 쓰기 실패: ' + e.message); } }
}, 10000).unref();

// ---------- v1.10.0 5차 AI 자율투자: 가상 주문 요청 수신(inbox) · 상태 파일(state.json) ----------
// AI(예약 작업)는 ai-fund/inbox/*.json 만 쓴다. 실행기가 읽고 done/ 으로 옮긴 뒤 체결·위험 관리. 실제 계좌·주문 API와 무관.
const AIF_DIR = path.join(HOME, 'ai-fund'), AIF_IN = path.join(AIF_DIR, 'inbox'), AIF_DONE = path.join(AIF_IN, 'done');
try { fs.mkdirSync(AIF_DONE, { recursive: true, mode: 0o700 }); } catch { /* 무시 */ }
setInterval(() => {
  try {
    for (const f of fs.readdirSync(AIF_IN).filter((x) => x.endsWith('.json')).sort()) {
      const src = path.join(AIF_IN, f);
      let o = null; try { o = JSON.parse(fs.readFileSync(src, 'utf8')); } catch { o = { id: 'bad-' + f, action: 'invalid' }; }
      for (const x of (Array.isArray(o) ? o : [o]).slice(0, 20)) globalThis.__aiInbox.push(x);
      try { fs.renameSync(src, path.join(AIF_DONE, Date.now() + '-' + f)); } catch { /* 무시 */ }
    }
  } catch (e) { if (!globalThis.__aifErr) { globalThis.__aifErr = true; log('AI 주문 요청 폴더 읽기 실패: ' + e.message); } }
}, 3000).unref();
setInterval(() => {
  try { const f = path.join(AIF_DIR, 'state.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(st.aifState())); fs.renameSync(f + '.tmp', f); }
  catch (e) { if (!globalThis.__aifErr2) { globalThis.__aifErr2 = true; log('AI 상태 파일 쓰기 실패: ' + e.message); } }
}, 10000).unref();

// 진입 신호의 신호 전 15분 상승률 분포 (추격 매수 감소 여부): 오늘·2차 세션 시작 이후
function antiStats() {
  const day = kstDay(Date.now()), L = (st.antiLog || []).filter((x) => kstDay(x.t) === day);
  const agg = (arr) => { const v = arr.filter((x) => x.pre15 != null); return { n: arr.length, judged: v.length, pass: v.filter((x) => x.pass).length, chase1: v.filter((x) => x.pre15 > 1).length, chase2: v.filter((x) => x.pre15 > 2).length, avg: v.length ? v.reduce((a, x) => a + x.pre15, 0) / v.length : null }; };
  return { today: agg(L), round2: st.round2 ? agg(L.filter((x) => x.t >= st.round2.start)) : null, max: 0.5 };
}
// 지정가 연구 완료 기록 보관 (개인 데이터 — 로컬 전용)
globalThis.__onR3Done = (p) => { try { fs.appendFileSync(path.join(HOME, 'r3-archive.jsonl'), JSON.stringify(p) + '\n', { mode: 0o600 }); } catch { /* 무시 */ } };
globalThis.__onLabDone = (r) => { try { fs.appendFileSync(path.join(HOME, 'limitlab-archive.jsonl'), JSON.stringify(r) + '\n', { mode: 0o600 }); } catch { /* 무시 */ } };
// 2차 검증 세션 시작 신호: autotrade/round2.now (정상 작동 확인 후 생성, 시작 후 삭제)
setInterval(() => { const f = path.join(AT_DIR, 'round2.now'); if (fs.existsSync(f)) { let note = ''; try { note = fs.readFileSync(f, 'utf8').slice(0, 200); fs.unlinkSync(f); } catch {} const r = globalThis.__startRound2(note.trim()); log(`2차 모의투자 검증 세션 시작 — ${new Date(r.start).toLocaleString('ko-KR', { hour12: false })} · v${r.version}`); } }, 10000).unref();

// ---------- 연결·부하 기록을 실행 로그에도 남김 ----------
let connSeen = (st.connLog[0] || {}).t || 0, loadSeen = ((st.adapt && st.adapt.log[0]) || {}).t || 0;
setInterval(() => {
  for (const e of st.connLog.filter((x) => x.t > connSeen).reverse()) log(`연결 ${e.state}${e.detail ? ' — ' + e.detail : ''}${e.downSec != null ? ` (끊겼던 시간 ${e.downSec}초)` : ''}`);
  connSeen = (st.connLog[0] || {}).t || connSeen;
  const L = st.adapt ? st.adapt.log : [];
  for (const e of L.filter((x) => x.t > loadSeen).reverse()) log(`정밀 분석 대상 ${e.from} → ${e.to}개 — ${e.reason}`);
  loadSeen = (L[0] || {}).t || loadSeen;
}, 10000).unref();
function opsSection() {
  const A = st.adapt || {};
  const m = st.adaptLast || {};
  const L = (A.log || []).slice(0, 20);
  const C = st.connLog.slice(0, 20);
  const t = (x) => new Date(x).toLocaleString('ko-KR', { hour12: false });
  return `<div class="card"><b>정밀 분석 종목 수 자동 조절</b><div class="small sub" style="margin-top:6px">현재 목표 ${A.target ?? '-'}개 · 실제 ${m.deep ?? '-'}개 · 대기 요청 ${m.queue ?? '-'} · 요청 실패 ${m.fails ?? '-'} · 분봉 지연 ${m.waiting ?? '-'}종목 · 문제: ${(m.problems || []).join(', ') || '없음'}</div>
    <div class="tiny mute">규칙: 10개 시작 → 10분 연속 정상이면 +5 (최대 30) · 연결 끊김/요청 실패/대기 요청 과다/분봉 지연 20% 이상이면 -5 (최소 10)</div>
    <table class="t" style="margin-top:8px"><tr><th>시각</th><th class="n">변경</th><th>사유</th></tr>${L.map((e) => `<tr><td class="tiny">${esc(t(e.t))}</td><td class="n">${e.from}→${e.to}</td><td class="tiny">${esc(e.reason)}</td></tr>`).join('') || '<tr><td colspan="3" class="mute">아직 변경 없음</td></tr>'}</table></div>
  <div class="card"><b>실시간 연결 기록 (최근 20건)</b><table class="t" style="margin-top:8px"><tr><th>시각</th><th>상태</th><th>원인·내용</th><th class="n">끊긴 시간</th></tr>${C.map((e) => `<tr><td class="tiny">${esc(t(e.t))}</td><td class="small">${esc(e.state)}</td><td class="tiny">${esc(e.detail || '')}</td><td class="n">${e.downSec != null ? e.downSec + '초' : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
}

// 오늘 실행한 백테스트를 전략·청산 방식별로 합산 (여러 종목)
function labAggregate() {
  const today = kstDay(Date.now());
  const runs = labRuns().filter((r) => kstDay(r.t) === today);
  if (!runs.length) return '<div class="card small sub">오늘 실행한 과거 백테스트가 아직 없습니다.</div>';
  const agg = {};
  for (const r of runs) for (const res of r.results) for (const row of res.rows || []) {
    const k = `${row.strategy}|${row.exit}|${res.unit}`;
    const g = agg[k] || (agg[k] = { strategy: row.strategy, exit: row.exit, unit: res.unit, n: 0, sumRet: 0, net: 0, wins: 0, maxStreak: 0, mdd: 0, beat: [] });
    g.n += row.count; g.sumRet += (row.expectancy || 0) * row.count; g.net += row.netRet || 0; g.wins += (row.winRate || 0) * row.count / 100;
    g.maxStreak = Math.max(g.maxStreak, row.maxLossStreak || 0); g.mdd = Math.min(g.mdd, Number(row.mdd) || 0); if (row.beatRandomPct != null) g.beat.push(row.beatRandomPct);
  }
  const rows = Object.values(agg).filter((g) => g.n > 0).sort((a, b) => b.sumRet / b.n - a.sumRet / a.n).slice(0, 25);
  return `<div class="card" style="overflow-x:auto"><div class="small sub">오늘 ${runs.length}개 종목 합산 · 거래당 순수익률(수수료·슬리피지 반영) 높은 순 상위 25 · 무작위 진입 대비 비율은 종목 평균</div><table class="t"><tr><th>전략</th><th>청산</th><th class="n">분봉</th><th class="n">거래</th><th class="n">승률</th><th class="n">기대수익</th><th class="n">최대 낙폭(최악 종목)</th><th class="n">최대 연속 손실</th><th class="n">무작위보다 좋음</th></tr>${rows.map((g) => `<tr><td class="small">${esc((STRATEGIES[g.strategy] || {}).name || g.strategy)}</td><td class="tiny">${esc((EXITS[g.exit] || {}).name || g.exit)}</td><td class="n">${g.unit}분</td><td class="n">${g.n}</td><td class="n">${(g.wins / g.n * 100).toFixed(0)}%</td><td class="n ${g.sumRet > 0 ? 'up' : 'down'}">${(g.sumRet / g.n).toFixed(3)}%</td><td class="n down">${g.mdd.toFixed(1)}%</td><td class="n">${g.maxStreak}</td><td class="n">${g.beat.length ? (g.beat.reduce((a, b) => a + b, 0) / g.beat.length).toFixed(0) + '%' : '-'}</td></tr>`).join('')}</table><div class="tiny mute" style="margin-top:6px">과거 데이터는 캔들만 사용합니다. 체결·호가가 필요한 전략(급등 초기형, PATTERN A, 점수 기준별 비교)은 백테스트하지 않고 실시간 모의로만 검증합니다.</div></div>`;
}

// ---------- 보고서 ----------
const REPORT = path.join(HOME, 'report.html');
const css = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function writeReport() {
  try {
    const parts = [];
    for (const tab of ['diag', 'live', 'patterns', 'morning9']) {
      const prevSeg = st.labSeg; st.labSeg = tab;
      try { parts.push(`<h2 style="margin:24px 4px 8px">${esc({ diag: '기준 검증', live: '실시간 신호 성과', patterns: 'PATTERN 모의계좌', morning9: 'MORNING 9' }[tab])}</h2>` + scorecard(st)); } catch (e) { parts.push(`<div class="notice danger">${esc(tab)} 화면 생성 실패: ${esc(e.message)}</div>`); }
      st.labSeg = prevSeg;
    }
    parts.unshift('<h2 style="margin:24px 4px 8px">운영 상태 (부하·연결)</h2>' + opsSection());
    parts.push('<h2 style="margin:24px 4px 8px">과거 백테스트 (오늘, 여러 종목 합산)</h2>' + labAggregate());
    const R = st.ready || {};
    const head = `<div class="card"><b>Mac 무인 검증 실행기</b> · v${esc(APP_VERSION)} · 생성 ${new Date().toLocaleString('ko-KR', { hour12: false })}<div class="small sub" style="margin-top:6px">실시간 연결 ${st.feedOk ? '정상' : '<span class="down">끊김/대기</span>'} · 시세 수신 ${R.received ?? '-'}/${R.total ?? '-'} · 정밀 분석 ${R.deepLoaded ?? '-'}/${R.deepTotal ?? '-'} · 관측 ${((st.condStats.observedMs || 0) / 3600000).toFixed(1)}시간 · 보관 신호 ${st.signals.archive.size}건</div><div class="tiny mute" style="margin-top:6px">공개 시세만 사용 · 계좌·주문 기능 없음 · 데이터: ${esc(HOME)} · 이 결과는 아이폰 앱과 별도 계좌(모의)입니다</div></div>`;
    const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="300"><title>무인 검증 보고서</title><style>${css}</style></head><body><main style="max-width:960px;margin:0 auto;padding:12px">${head}${parts.join('')}</main></body></html>`;
    fs.writeFileSync(REPORT + '.tmp', html); fs.renameSync(REPORT + '.tmp', REPORT);
  } catch (e) { log('보고서 생성 실패: ' + e.message); }
}
function log(msg) {
  const line = `[${new Date().toLocaleString('ko-KR', { hour12: false })}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(HOME, 'runner.log'), line + '\n'); } catch { /* 무시 */ }
}
setInterval(writeReport, 300000).unref();
setTimeout(writeReport, 60000).unref();
setInterval(() => {
  const R = st.ready || {};
  log(`연결 ${st.feedOk ? '정상' : '대기'} · 시세 ${R.received ?? 0}/${R.total ?? 0} · 정밀 분석 목표 ${st.adapt ? st.adapt.target : '-'} · 분석 ${st.analyses.length} · 신호 ${st.signals.list.length}+보관 ${st.signals.archive.size} · 대기 요청 ${st.queue ?? 0}`);
}, 60000).unref();

function shutdown(code = 0) {
  try { st.signals.save(true); } catch { /* 무시 */ }
  try { flushStore(); } catch { /* 무시 */ }
  try { writeReport(); } catch { /* 무시 */ }
  try { if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK); } catch { /* 무시 */ }
  log(`종료 — 기록 저장 완료 (보관 신호 ${st.signals.archive.size}건, 저장 키 ${Object.keys(mem).length}개)`);
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (e) => { log('예기치 않은 오류: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => { log('처리되지 않은 오류: ' + (e && e.message || e)); });
log(`시작 — 데이터 폴더 ${HOME} · REST 간격 ${SLOT_MS}ms · 저장된 키 ${Object.keys(mem).length}개`);
if (RUN_SEC > 0) setTimeout(() => shutdown(0), RUN_SEC * 1000);
