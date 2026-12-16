// 신호 성과 추적 (v1.0.9 개정)
// 「신호 성과」는 관측 가격 기준의 가상 성과이며, 「PATTERN 모의계좌」의 실제 모의 체결 성과와 구분해 표시한다.
//
// 계산 규칙
//  - 진입 기준가: 신호 발생 후 체결 지연(설정, 기본 2초)이 지난 뒤 처음 관측한 가격 (신호 순간 가격이 아님)
//  - 익절·손절 판정: 진입 기준가 대비 설정 비율. 도달을 감지한 뒤 체결 지연이 지나 관측한 가격으로 청산
//    → 손절가 아래로 급락하면 설정 손절가가 아니라 실제 관측가로 계산된다
//  - 비용: 진입·청산 모두 슬리피지와 수수료를 차감
//  - 데이터 누락: 연결 중단이 GAP_MS 넘게 이어지거나 종목 가격 자체가 없으면 그 신호는 「검증 불가」로 표시하고
//    (v1.3.3: 연결 정상 중 체결이 없던 종목은 마지막 체결가 유지 = 가격 변화 없음으로 보고 계속 추적)
//    모든 통계에서 제외한다. 복구 후 누락 구간을 보정하지 않는다
//  - 신호 종류: eligible(실제 매매 후보와 같은 조건) / scan(탐색 신호, 위험·차단 종목 포함). 검증 게이트는 eligible만 사용
//  - 중복: 같은 종목·전략·분봉·종류에서 추적 중인 신호가 있으면 새 표본으로 세지 않고 dupCount만 올린다
//  - v1.1.1 분할 익절 계획 전체 반영: 1차 익절(+tp1)에서 일부(기본 50%) 청산 후, 나머지는 2차 익절(+tp2)·손절·60분 종료까지 추적.
//    1차 익절 후 나머지의 손절 방식 3가지를 같은 신호에서 동시에 독립 추적한다:
//      keep  = 최초 손절가 유지 (현재 매매 계획)
//      be    = 본전 손절 (진입 기준가로 손절선 이동)
//      trail = 추적 손절 (진입 후 최고 관측가 × (1 − 손절%) 와 최초 손절가 중 높은 값)
//    1차 익절 전에 손절되면 세 방식 모두 전량 손절로 같다.

import { store } from './config.js';
const REPEAT_COOLDOWN_MS = 60 * 60000;
import { STRATEGIES } from './lab.js';

export const CHECKPOINTS = [1, 3, 5, 15, 30, 60]; // 분
export const GAP_MS = 10000;                      // 이 시간 넘게 신선한 가격이 없으면 검증 불가
export const AFTER_TP1 = { keep: '최초 손절 유지', be: '본전 손절', trail: '추적 손절' };
export const STRATEGY = Object.fromEntries([
  ...Object.entries(STRATEGIES).map(([k, v]) => [k, v.name]),
  ['inflowTick', '자금 유입 초기 (실시간 체결)'],
  ...[40, 50, 60, 70, 80].map((t) => ['score' + t, `종합 점수 ${t}점 이상`]),
  ['inflow60', '유입 점수 60점 이상 (기준선 확정)'],
  ...[40, 50, 60, 70, 80].map((t) => ['setup' + t, `전략별 최고점 ${t}점 이상 (새 방식)`]),
  ...[40, 50, 60, 70, 80].flatMap((t) => [['bo' + t, `돌파형 ${t}점 이상`], ['pb' + t, `눌림목형 ${t}점 이상`], ['ea' + t, `급등 초기형 ${t}점 이상`]]),
  ['hi70', '70점 이상 고득점 (차단 포함 전체)'],
  ['candNew', '게이트 외 조건 충족 — 새 방식'],
  ['candLegacy', '게이트 외 조건 충족 — 기존 방식'],
  ['pre_gen', '급등 전조 (일반 시간대)'], ['pre_open9', '급등 전조 (오전 9시 전후)'], ['chase15', '급등 후 추격 (비교용)'], ['pat_accum', '연구: 매집 추정형'], ['pat_stair', '연구: 계단식 상승형'], ['pat_second', '연구: 2차 상승형'],
]);

// 관측가 기준 순수익률(%): 진입가에 슬리피지 가산, 청산가에 슬리피지 차감, 양쪽 수수료 차감
export function netReturnPct(entry, exit, s) {
  const e = entry * (1 + s.slippagePct / 100);
  const x = exit * (1 - s.slippagePct / 100);
  return ((x * (1 - s.feePct / 100)) / (e * (1 + s.feePct / 100)) - 1) * 100;
}

export class SignalTracker {
  constructor(storeKey = 'signals.v2') {
    this.storeKey = storeKey;
    this.list = store.get(storeKey, []);
    this.lastSave = 0;
    // 끝난 신호(결과 확정·검증 불가)는 IndexedDB 보관함에 영구 저장한다 (v1.2.0).
    // localStorage 목록은 최근 1,500건만 유지하므로, 보관함이 없으면 오래된 검증 결과가 사라졌다.
    this.archive = new Map();
    this.archiveReady = false;
    this.archiveError = null;
    this.saveFailed = false;
  }

  // 앱 시작 시 1회: 보관함 불러오기 (IndexedDB가 없는 환경은 메모리 보관)
  async loadArchive() {
    try {
      const rows = await idbAll();
      for (const r of rows) this.archive.set(r.id, r);
      this.archiveReady = true;
    } catch (e) {
      this.archiveError = e.message || String(e);
      this.archiveReady = true;
    }
    this.flushArchive();
    return this.archive.size;
  }

  // 끝난 신호를 보관함으로 (중복 방지: id 기준)
  flushArchive() {
    const add = [];
    for (const x of this.list) {
      if (!(x.done || x.invalid) || this.archive.has(x.id)) continue;
      const { reasons, ...rest } = x; // 사유 문구는 화면용이라 보관하지 않음 (성과 계산에 필요한 값은 모두 보관)
      this.archive.set(x.id, rest);
      add.push(rest);
    }
    if (add.length) idbPut(add).catch((e) => { this.archiveError = e.message || String(e); });
  }

  // 전체 기록 = 보관함 + 현재 목록 (같은 id는 현재 목록 우선)
  all() {
    const ids = new Set(this.list.map((x) => x.id));
    const out = this.list.slice();
    for (const [id, r] of this.archive) if (!ids.has(id)) out.push(r);
    return out;
  }

  // 백업/복원용
  exportAll() { return this.all(); }
  importAll(rows) {
    const add = [];
    for (const r of rows || []) {
      if (!r || !r.id || this.archive.has(r.id)) continue;
      if (!(r.done || r.invalid)) continue; // 진행 중이던 신호는 복원하지 않음 (추적이 끊겼으므로)
      this.archive.set(r.id, r); add.push(r);
    }
    if (add.length) idbPut(add).catch((e) => { this.archiveError = e.message || String(e); });
    return add.length;
  }

  add(sig, settings, now = Date.now()) {
    const kind = sig.kind || 'scan';
    const tf = sig.tf ?? null;
    const same = (x) => x.code === sig.code && x.strategy === sig.strategy && x.tf === tf && x.kind === kind;
    const active = this.list.find((x) => !x.done && !x.invalid && same(x));
    if (active) { active.dupCount = (active.dupCount || 0) + 1; this.save(); return null; }
    // v1.3.4: 같은 종목·전략·분봉·종류의 신호가 최근 60분 안에 시작됐으면 새 표본으로 세지 않는다 (반복 신호로 표본이 부풀지 않게)
    const recent = this.list.find((x) => same(x) && now - x.t < REPEAT_COOLDOWN_MS);
    if (recent) { recent.dupCount = (recent.dupCount || 0) + 1; recent.repeatBlocked = (recent.repeatBlocked || 0) + 1; this.save(); return null; }
    const x = {
      id: now.toString(36) + Math.random().toString(36).slice(2, 6),
      t: now, kind, cfg: sig.cfg || null,
      code: sig.code, name: sig.name, strategy: sig.strategy, tf, regime: sig.regime || 'side',
      volMult: sig.volMult ?? null, hour: new Date(now + 9 * 3600000).getUTCHours(),
      score: sig.score ?? null, inflowScore: sig.inflowScore ?? null,
      status: sig.status ?? null, phase: sig.phase ?? null, blockedBy: sig.blockedBy ?? null, // 고득점 추적용 (당시 상태·국면·차단 조건)
      parts: sig.parts ?? null, setupScores: sig.setupScores ?? null, // 점수 구성 요소 (상관관계 분석용)
      btcRef: null, trackBtc: {}, // BTC 대비 초과 수익 계산용 (시장 전체 하락과 종목 예측력을 구분)
      fillMode: null, illiquid: false, // 진입은 매도 1호가, 청산은 매수 1호가 기준 (호가 없으면 마지막 체결가 · illiquid 표시)
      signalPrice: sig.price, delayMs: settings.execDelaySec * 1000,
      tp1Pct: settings.tp1Pct, tp2Pct: settings.tp2Pct, slPct: settings.slPct, ratio1: settings.paperTp1SellRatio / 100,
      tp1Exit: null, tp1At: null, rem: null, // 1차 익절 후 나머지: { keep|be|trail: { stop, pending, exit, at, kind } }
      entryRef: null, entryAt: null, exitPrice: null, exitAt: null, pendingExit: null,
      reasons: (sig.reasons || []).slice(0, 5),
      track: {}, max: null, min: null, firstHit: null, lastSeen: now,
      invalid: false, invalidReason: '', dupCount: 0, done: false,
    };
    this.list.unshift(x);
    if (this.list.length > 1500) { this.flushArchive(); this.list.length = 1500; } // 잘려 나가는 끝난 신호는 이미 보관함에 있음
    this.save(true);
    return x;
  }

  // fresh: 신선한 가격 맵 (연결 비정상이면 빈 맵), feedOk: 연결 상태
  // book: { [code]: {bid, ask, at} } 신선한 1호가 (없으면 마지막 체결가로 대신하고 illiquid 표시), btc: BTC 가격
  update(fresh, feedOk, now = Date.now(), book = null, btc = null) {
    let changed = false;
    for (const x of this.list) {
      if (x.done || x.invalid) continue;
      const last = feedOk ? fresh[x.code] : undefined;
      const ob = book && book[x.code];
      // 체결 가능 가격: 진입 전에는 매도 1호가(살 수 있는 가격), 진입 후에는 매수 1호가(팔 수 있는 가격)
      const p = !last ? undefined : x.entryRef == null ? (ob && ob.ask ? Math.max(last, ob.ask) : last) : (ob && ob.bid ? Math.min(last, ob.bid) : last);
      if (last && !ob) x.illiquid = true;
      if (!p) {
        if (now - x.lastSeen > GAP_MS) {
          x.invalid = true;
          x.invalidReason = feedOk ? '종목 시세 미갱신' : '연결 중단';
          changed = true;
        }
        continue;
      }
      x.lastSeen = now;
      const elapsed = now - x.t;
      if (x.entryRef == null) {
        if (elapsed >= x.delayMs) { x.entryRef = p; x.entryAt = now; x.max = p; x.min = p; x.btcRef = btc || null; x.fillMode = ob ? 'book' : 'last'; changed = true; }
        else continue;
      }
      if (elapsed <= 60 * 60000) {
        if (p > x.max) x.max = p;
        if (p < x.min) x.min = p;
        if (!x.firstHit) {
          // 1단계: 1차 익절 또는 최초 손절 (감지 후 체결 지연만큼 지나서 관측한 가격으로 체결)
          if (!x.pendingExit) {
            if (p >= x.entryRef * (1 + x.tp1Pct / 100)) x.pendingExit = { kind: 'tp1', at: now };
            else if (p <= x.entryRef * (1 - x.slPct / 100)) x.pendingExit = { kind: 'stop', at: now };
          }
          if (x.pendingExit && now - x.pendingExit.at >= x.delayMs) {
            x.firstHit = x.pendingExit.kind; x.exitPrice = p; x.exitAt = now; changed = true;
            if (x.firstHit === 'tp1') {
              x.tp1Exit = p; x.tp1At = now;
              const base = x.entryRef * (1 - x.slPct / 100);
              x.rem = { keep: { stop: base }, be: { stop: Math.max(base, x.entryRef) }, trail: { stop: Math.max(base, x.max * (1 - x.slPct / 100)) } };
            }
          }
        } else if (x.rem) {
          // 2단계: 1차 익절 후 나머지 — 방식별 독립 추적
          for (const [mode, r] of Object.entries(x.rem)) {
            if (r.exit != null) continue;
            if (mode === 'trail') r.stop = Math.max(r.stop, x.max * (1 - x.slPct / 100));
            if (!r.pending) {
              if (p >= x.entryRef * (1 + x.tp2Pct / 100)) r.pending = { kind: 'tp2', at: now };
              else if (p <= r.stop) r.pending = { kind: 'stop', at: now };
            }
            if (r.pending && now - r.pending.at >= x.delayMs) { r.exit = p; r.at = now; r.kind = r.pending.kind; changed = true; }
          }
        }
      }
      for (const m of CHECKPOINTS) {
        if (x.track[m] !== undefined) continue;
        if (elapsed >= m * 60000) {
          x.track[m] = (p / x.entryRef - 1) * 100; changed = true; // 관측가 기준 총수익률(비용 전)
          if (x.btcRef && btc) { if (!x.trackBtc) x.trackBtc = {}; x.trackBtc[m] = x.track[m] - (btc / x.btcRef - 1) * 100; } // BTC 대비 초과 수익
        }
      }
      if (elapsed > 61 * 60000 && x.track[60] !== undefined) {
        x.done = true; x.p60 = x.entryRef * (1 + x.track[60] / 100); changed = true;
        if (x.rem) for (const r of Object.values(x.rem)) if (r.exit == null) { r.exit = x.p60; r.at = now; r.kind = 'time'; } // 60분까지 남은 물량은 60분 뒤 관측가로 정리
      }
    }
    if (changed) this.save();
  }

  save(force) {
    if (!force && Date.now() - this.lastSave < 10000) return;
    this.lastSave = Date.now();
    this.flushArchive();
    this.saveFailed = !store.set(this.storeKey, this.list);
    if (this.saveFailed) {
      // 저장 공간 부족: 보관함에 들어간 끝난 신호를 목록에서 덜어내고 다시 시도
      this.list = this.list.filter((y) => !(y.done || y.invalid) || !this.archive.has(y.id)).concat(this.list.filter((y) => (y.done || y.invalid) && this.archive.has(y.id)).slice(0, 200));
      this.saveFailed = !store.set(this.storeKey, this.list);
    }
  }

  clear() { this.list = []; this.archive.clear(); idbClear().catch(() => {}); this.save(true); }

  // 결과 1건의 순수익률(%) — 분할 익절 계획 전체 기준, 비용 차감
  //  · 1차 익절 전 손절: 전량 손절 관측가
  //  · 1차 익절 후: (1차 비율 × 1차 익절 관측가 수익) + (나머지 × 방식별 2차 익절/손절/60분 관측가 수익)
  //  · 60분 안에 아무것도 닿지 않음: 전량 60분 뒤 관측가
  outcome(x, s, mode = 'keep') {
    if (x.invalid || x.entryRef == null) return null;
    if (x.firstHit === 'stop' && x.exitPrice) return netReturnPct(x.entryRef, x.exitPrice, s);
    if (x.firstHit === 'tp1') {
      const r = x.rem && x.rem[mode];
      if (!r || r.exit == null) return null; // 나머지 물량이 아직 진행 중 → 결과 미확정
      const ratio = x.ratio1 ?? 0.5;
      return ratio * netReturnPct(x.entryRef, x.tp1Exit ?? x.exitPrice, s) + (1 - ratio) * netReturnPct(x.entryRef, r.exit, s);
    }
    if (x.done && x.p60) return netReturnPct(x.entryRef, x.p60, s);
    return null;
  }

  summary(settings, keyFn = (x) => x.strategy, filter = () => true, mode = settings.afterTp1Mode || 'keep') {
    const groups = {};
    const ordered = this.all().sort((a, b) => a.t - b.t);
    for (const x of ordered) {
      if (!filter(x)) continue;
      const key = keyFn(x);
      const g = groups[key] || (groups[key] = { key, strategy: x.strategy, tf: x.tf, count: 0, invalid: 0, dups: 0, tp1: 0, stop: 0, resolved: 0, ret: {}, n: {}, outcomes: [], regimes: {}, mfe: 0, mae: 0, done: 0 });
      g.count++;
      g.dups += x.dupCount || 0;
      if (x.invalid) { g.invalid++; continue; }
      if (x.firstHit) { g.resolved++; if (x.firstHit === 'tp1') g.tp1++; else g.stop++; }
      for (const m of CHECKPOINTS) {
        const v = x.track[m];
        if (v == null) continue;
        g.ret[m] = (g.ret[m] || 0) + netReturnPct(1, 1 + v / 100, settings);
        g.n[m] = (g.n[m] || 0) + 1;
      }
      const o = this.outcome(x, settings, mode);
      if (o != null) {
        g.outcomes.push(o);
        (g.regimes[x.regime] || (g.regimes[x.regime] = [])).push(o);
      }
      if (x.done && x.entryRef) { g.done++; g.mfe += (x.max / x.entryRef - 1) * 100; g.mae += (x.min / x.entryRef - 1) * 100; }
    }
    return Object.values(groups).map((g) => ({
      ...g, ...outcomeStats(g.outcomes),
      avg: Object.fromEntries(CHECKPOINTS.map((m) => [m, g.n[m] ? g.ret[m] / g.n[m] : null])),
      tp1Rate: g.resolved ? (g.tp1 / g.resolved) * 100 : null,
      avgMfe: g.done ? g.mfe / g.done : null, avgMae: g.done ? g.mae / g.done : null,
    }));
  }
}

// 결과(%) 목록 통계: 기대수익, 승률, PF, 손익비, 누적 낙폭(%p), 최대 연속 손실, 앞/뒤 절반 기대수익
export function outcomeStats(os) {
  const n = os.length;
  const wins = os.filter((v) => v > 0), losses = os.filter((v) => v <= 0);
  const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
  let cum = 0, peak = 0, mdd = 0, streak = 0, maxStreak = 0;
  for (const v of os) {
    cum += v; peak = Math.max(peak, cum); mdd = Math.min(mdd, cum - peak);
    if (v <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const half = Math.floor(n / 2);
  return {
    settled: n,
    net: n ? os.reduce((a, b) => a + b, 0) : null, // 순수익 합계 (%, 매 거래 같은 금액 가정)
    avgWin: mean(wins), avgLoss: mean(losses),
    expectancy: mean(os),
    winRate: n ? (wins.length / n) * 100 : null,
    pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
    avgRR: losses.length && wins.length ? (gw / wins.length) / (gl / losses.length) : null,
    mddPct: mdd,
    maxLossStreak: maxStreak,
    expFirst: mean(os.slice(0, half)),
    expSecond: mean(os.slice(half)),
  };
}

// ---------- IndexedDB 보관함 ----------
const DB = 'upbitScanner', OS = 'signalArchive';
let dbp = null;
function db() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB 없음 (메모리 보관)'));
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(OS)) r.result.createObjectStore(OS, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error || new Error('IndexedDB 열기 실패'));
  });
  return dbp;
}
// Mac 무인 검증 실행기(Node)는 IndexedDB 대신 파일 보관함을 globalThis.__archiveStore로 넘긴다
async function idbAll() {
  if (globalThis.__archiveStore) return globalThis.__archiveStore.all();
  const d = await db();
  return new Promise((res, rej) => { const q = d.transaction(OS, 'readonly').objectStore(OS).getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => rej(q.error); });
}
async function idbPut(rows) {
  if (globalThis.__archiveStore) return globalThis.__archiveStore.put(rows);
  const d = await db().catch(() => null);
  if (!d) return;
  return new Promise((res, rej) => { const tx = d.transaction(OS, 'readwrite'); const o = tx.objectStore(OS); for (const r of rows) o.put(r); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}
async function idbClear() {
  if (globalThis.__archiveStore) return globalThis.__archiveStore.clear();
  const d = await db().catch(() => null);
  if (!d) return;
  return new Promise((res) => { const tx = d.transaction(OS, 'readwrite'); tx.objectStore(OS).clear(); tx.oncomplete = () => res(); tx.onerror = () => res(); });
}
