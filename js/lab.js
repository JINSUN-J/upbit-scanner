// 전략 연구소: 독립 전략 · 청산 방식 비교 · 시간프레임 비교 · 시장 국면별 성과 · Walk-forward · 벤치마크
//
// 검증 원칙 (결과를 좋게 보이게 만드는 장치를 두지 않는다)
//  - 전략 규칙과 파라미터는 코드에 고정. 화면에서 전략 파라미터를 바꾸는 기능 없음 (과최적화 방지)
//  - 미래 데이터 참조 금지: i번째 봉 마감 후 계산한 신호 → i+1번째 봉 시가 진입. 모든 지표는 누적 계산식
//  - 같은 봉에서 손절가·익절가 동시 도달 시 손절 우선. 추적 손절은 봉 마감 후에만 끌어올림
//  - 수수료·슬리피지 매수·매도 모두 차감하고 금액을 따로 기록
//  - 실행 결과는 좋든 나쁘든 전부 보존 (선별 삭제 기능 없음, 전체 초기화만 가능)
//  - 생존 편향: 업비트 API는 현재 상장 종목만 제공 → 상장폐지 종목을 검증할 수 없음. 결과 화면에 항상 명시
//  - 실시간 신호도 이 파일의 같은 signal 함수를 마감된 5분·15분봉에 적용한다 (백테스트와 실시간 판단 일치)

import { fetchMinuteCandles } from './api.js';
import { sma, rsi, macd, bollinger } from './indicators.js';
import { store } from './config.js';
import { maxDrawdown } from './trading.js';

export const TIMEFRAMES = [
  { unit: 1, label: '1분' }, { unit: 5, label: '5분' }, { unit: 15, label: '15분' },
  { unit: 60, label: '1시간' }, { unit: 240, label: '4시간' },
];
export const LIVE_UNITS = [5, 15];
export const START = 130;
const TIME_EXIT_BARS = 60; // 고정 목표가 방식의 최대 보유 봉 수 (공통, 조정 안 함)

const ret = (D, i, k) => D.c[i] / D.c[i - k] - 1;
const avgV = (D, i, k) => { let s = 0; for (let j = i - k + 1; j <= i; j++) s += D.v[j]; return s / k; };

// ---------- 전략 정의 (고정 규칙) ----------
export const STRATEGIES = {
  patternA: {
    name: 'PATTERN A: Early Momentum', pattern: true, liveOnly: true,
    rule: '[초기 가설] 최근 1분 거래대금 3배 이상 · 최근 60초 매수 체결 비중 65% 이상 · 최근 5분 상승률 0.5~3% · 허수 호가/단일 대량 체결 필터 통과. 매수·매도 구분 체결과 호가 데이터가 과거 캔들에 없어 백테스트하지 않고 실시간 모의투자로만 검증',
    signal: null,
  },
  patternB: {
    name: 'PATTERN B: Pullback Recovery', pattern: true,
    rule: '[초기 가설] 상승 추세(MA20>MA60, 종가>MA60) · 최근 20봉 고점까지의 직전 상승폭(3% 이상) 대비 25~50% 조정 · 조정 구간 평균 거래량 < 상승 구간 평균 거래량 · 현재 봉 양봉·직전 종가 위·거래량이 조정 구간 평균보다 큼. 실시간은 15분봉(마감봉) 기준',
    signal: (i, D) => {
      if (!(D.ma20[i] > D.ma60[i] && D.c[i] > D.ma60[i])) return false;
      let ih = -1, H = -Infinity;
      for (let j = i - 20; j <= i - 2; j++) if (D.h[j] > H) { H = D.h[j]; ih = j; }
      if (ih < 25) return false;
      let iL = -1, L0 = Infinity;
      for (let j = ih - 20; j < ih; j++) if (D.l[j] < L0) { L0 = D.l[j]; iL = j; }
      const imp = H - L0;
      if (imp <= 0 || imp / L0 < 0.03) return false;
      let pl = Infinity;
      for (let j = ih + 1; j <= i; j++) pl = Math.min(pl, D.l[j]);
      const retr = (H - pl) / imp;
      if (retr < 0.25 || retr > 0.5) return false;
      let vi = 0, vp = 0;
      for (let j = iL; j <= ih; j++) vi += D.v[j];
      vi /= (ih - iL + 1);
      const np = i - ih - 1;
      if (np < 1) return false;
      for (let j = ih + 1; j < i; j++) vp += D.v[j];
      vp /= np;
      return vp < vi && D.c[i] > D.o[i] && D.c[i] > D.c[i - 1] && D.v[i] > vp;
    },
  },
  patternC: {
    name: 'PATTERN C: Breakout Retest', pattern: true,
    rule: '[초기 가설] 직전 40봉(최근 6봉 제외) 최고가 L에 2회 이상 반복 접근(고가가 L의 0.3% 이내) · 최근 1~5봉 중 종가가 L 돌파 + 거래량 20봉 평균 2배 이상 · 돌파 후 저가가 L의 0.6% 이내로 되돌렸지만 L의 0.5% 아래로 내려가지 않음 · 현재 봉 양봉으로 L 위 마감. 실시간은 5분봉(마감봉) 기준',
    signal: (i, D) => {
      let L = -Infinity;
      for (let j = i - 40; j <= i - 6; j++) L = Math.max(L, D.h[j]);
      let touches = 0, lastTouch = -10;
      for (let j = i - 40; j <= i - 6; j++) if (D.h[j] >= L * 0.997 && j - lastTouch > 2) { touches++; lastTouch = j; }
      if (touches < 2) return false;
      for (let b = i - 5; b <= i - 1; b++) {
        if (!(D.c[b] > L && D.v[b] >= 2 * D.va20[b - 1])) continue;
        let minL = Infinity;
        for (let j = b + 1; j <= i; j++) minL = Math.min(minL, D.l[j]);
        if (minL >= L * 0.995 && minL <= L * 1.006 && D.c[i] > D.o[i] && D.c[i] > L) return true;
      }
      return false;
    },
  },
  preVolume: {
    name: '상승 전 거래량 증가',
    rule: '최근 5봉 평균 거래량이 직전 20봉 평균의 2배 이상인데 5봉 가격 변화는 ±1.5% 이내, 24봉 상승률 10% 미만, 종가 > MA20',
    signal: (i, D) => avgV(D, i, 5) >= 2 * D.va20[i - 5] && Math.abs(ret(D, i, 5)) < 0.015 && ret(D, i, 24) < 0.10 && D.c[i] > D.ma20[i],
  },
  volBreakout: {
    name: '거래량 돌파',
    rule: '종가가 직전 20봉 최고가 돌파, 거래량이 20봉 평균의 2배 이상, 종가 > MA20',
    signal: (i, D) => D.c[i] > D.hh20[i] && D.v[i] >= 2 * D.va20[i - 1] && D.c[i] > D.ma20[i],
  },
  pullback: {
    name: '추세 중 눌림목 반등',
    rule: 'MA20 > MA60에서 최근 3봉 저가가 MA20 0.5% 이내 터치 후 양봉 마감·종가 > MA20·RSI 45 상향 돌파',
    signal: (i, D) => {
      if (!(D.ma20[i] > D.ma60[i])) return false;
      const lo = Math.min(D.l[i], D.l[i - 1], D.l[i - 2]);
      return Math.abs(lo / D.ma20[i] - 1) <= 0.005 && D.c[i] > D.o[i] && D.c[i] > D.ma20[i] && D.rsi[i - 1] < 45 && D.rsi[i] >= 45;
    },
  },
  breakoutRetest: {
    name: '돌파 후 지지 확인',
    rule: '최근 3~12봉 안에 20봉 최고가(L)를 종가로 돌파한 뒤, 가격이 L의 0.5% 이내로 되돌렸지만 종가가 L의 0.5% 아래로 마감하지 않았고, 현재 봉이 양봉으로 L 위에 마감',
    signal: (i, D) => {
      for (let k = 3; k <= 12; k++) {
        const b = i - k;
        if (b < 21 || !(D.c[b] > D.hh20[b])) continue;
        const L = D.hh20[b];
        let touched = false, broke = false;
        for (let j = b + 1; j <= i; j++) {
          if (D.l[j] <= L * 1.005) touched = true;
          if (D.c[j] < L * 0.995) broke = true;
        }
        if (touched && !broke && D.c[i] > D.o[i] && D.c[i] > L) return true;
      }
      return false;
    },
  },
  rotation: {
    name: '알트 순환매·자금 유입',
    rule: '20봉 수익률이 BTC보다 2%p 이상 높고, 최근 5봉 거래량이 20봉 평균의 1.5배 이상, 24봉 상승률 10% 미만 (이미 급등한 종목 제외)',
    needsBtc: true,
    signal: (i, D) => D.btcRet20[i] != null && ret(D, i, 20) - D.btcRet20[i] >= 0.02 && avgV(D, i, 5) >= 1.5 * D.va20[i - 5] && ret(D, i, 24) < 0.10,
  },
  oversold: {
    name: '과매도 반등',
    rule: '직전 봉 RSI < 30·종가가 볼린저 하단 아래였다가, 현재 봉 RSI 30 상향 돌파·종가가 하단 위로 복귀',
    signal: (i, D) => D.rsi[i - 1] < 30 && D.rsi[i] >= 30 && D.c[i - 1] < D.bbl[i - 1] && D.c[i] > D.bbl[i],
  },
  crashRecovery: {
    name: '급락 후 매수세 회복',
    rule: '최근 20봉 고점 대비 최근 10봉 저점이 7% 이상 하락한 뒤, 현재 봉이 양봉으로 직전 봉 고가를 넘고 거래량 20봉 평균 1.5배 이상, RSI가 35 아래에서 상승 중',
    signal: (i, D) => {
      let hi = -Infinity, lo = Infinity;
      for (let j = i - 20; j < i - 1; j++) hi = Math.max(hi, D.h[j]);
      for (let j = i - 10; j < i; j++) lo = Math.min(lo, D.l[j]);
      return lo / hi - 1 <= -0.07 && D.c[i] > D.o[i] && D.c[i] > D.h[i - 1] && D.v[i] >= 1.5 * D.va20[i - 1] && D.rsi[i - 1] < 35 && D.rsi[i] > D.rsi[i - 1];
    },
  },
  trend: {
    name: '중기 추세 추종',
    rule: 'MA20이 MA60을 상향 돌파하고 종가 > MA60, MACD 히스토그램 > 0',
    signal: (i, D) => D.ma20[i - 1] <= D.ma60[i - 1] && D.ma20[i] > D.ma60[i] && D.c[i] > D.ma60[i] && D.mh[i] > 0,
  },
};

// ---------- 청산 방식 ----------
// 손절폭은 모두 설정의 기본 손절(%)을 사용 → 손익비별 비교가 공정
export const EXITS = {
  fixed: { name: '분할 익절 · 최초 손절 유지', desc: '1차 익절 시 일부 매도, 나머지는 2차 익절 또는 최초 손절 (현재 매매 계획)' },
  fixed_be: { name: '분할 익절 · 1차 후 본전 손절', desc: '1차 익절 후 나머지 손절선을 진입가로 이동' },
  fixed_trail: { name: '분할 익절 · 1차 후 추적 손절', desc: '1차 익절 후 나머지 손절선을 최고 종가 × (1−손절%)로 끌어올림 (봉 마감 후 적용)' },
  rr2: { name: '손익비 1:2', desc: '손절폭의 2배에서 전량 익절' },
  rr3: { name: '손익비 1:3', desc: '손절폭의 3배에서 전량 익절' },
  rr4: { name: '손익비 1:4', desc: '손절폭의 4배에서 전량 익절' },
  trail: { name: '추적 손절', desc: '목표가 없음. 진입 후 최고 종가 대비 손절폭만큼 떨어지면 청산 (봉 마감 기준)' },
};

// ---------- 데이터 ----------
export async function loadHistory(market, unit, total, onProgress) {
  let all = [];
  let to = null;
  const pages = Math.ceil(total / 200);
  for (let p = 0; p < pages; p++) {
    onProgress && onProgress(p, pages);
    const batch = await fetchMinuteCandles(market, unit, 200, to, 2);
    if (!batch.length) break;
    all = batch.concat(all);
    to = new Date(batch[0].t).toISOString().replace('.000Z', 'Z');
    if (batch.length < 200) break;
  }
  const map = new Map(all.map((c) => [c.t, c]));
  return [...map.values()].sort((a, b) => a.t - b.t);
}

export function prepare(candles, btc) {
  const c = candles.map((x) => x.c), v = candles.map((x) => x.v);
  const n = candles.length;
  const hh20 = new Array(n).fill(null);
  for (let i = 20; i < n; i++) { let m = -Infinity; for (let j = i - 20; j < i; j++) m = Math.max(m, candles[j].h); hh20[i] = m; }
  const D = {
    o: candles.map((x) => x.o), h: candles.map((x) => x.h), l: candles.map((x) => x.l), c, v, t: candles.map((x) => x.t),
    ma20: sma(c, 20), ma60: sma(c, 60), rsi: rsi(c, 14), mh: macd(c).hist, bbl: bollinger(c).lower,
    va20: sma(v, 20), hh20, btcRet20: new Array(n).fill(null), regime: new Array(n).fill('side'),
  };
  if (btc && btc.length) {
    const bc = btc.map((x) => x.c);
    const bma = sma(bc, 100);
    const idx = new Map(btc.map((x, i) => [x.t, i]));
    for (let i = 0; i < n; i++) {
      const k = idx.get(D.t[i]);
      if (k == null) continue;
      if (k >= 20) D.btcRet20[i] = bc[k] / bc[k - 20] - 1;
      D.regime[i] = regimeAt(bc, bma, k);
    }
  }
  return D;
}

// 시장 국면: BTC 종가가 MA100 위이고 MA100이 20봉 전보다 높으면 상승장, 반대면 하락장, 나머지 횡보장
export function regimeAt(bc, bma, k) {
  if (k < 120 || bma[k] == null || bma[k - 20] == null) return 'side';
  if (bc[k] > bma[k] && bma[k] > bma[k - 20]) return 'up';
  if (bc[k] < bma[k] && bma[k] < bma[k - 20]) return 'down';
  return 'side';
}
export const REGIME = { up: '상승장', side: '횡보장', down: '하락장' };

// 실시간: 마감된 마지막 봉에서 발동한 전략 목록
export function liveSignals(candles, btc) {
  const closed = candles.slice(0, -1); // 진행 중인 봉 제외
  if (closed.length < START) return { fired: [], regime: 'side', volMult: null, t: null };
  const D = prepare(closed, btc ? btc.slice(0, -1) : null);
  const i = closed.length - 1;
  const fired = Object.entries(STRATEGIES).filter(([, st]) => st.signal && !st.liveOnly).filter(([, st]) => { try { return st.signal(i, D); } catch (e) { return false; } }).map(([k]) => k);
  return { fired, regime: D.regime[i], volMult: D.va20[i - 1] ? D.v[i] / D.va20[i - 1] : null, t: D.t[i] };
}

// ---------- 매매 시뮬레이션 ----------
function simulate(D, s, exit, signalFn, unit, forcedEntries) {
  const trades = [];
  const n = D.c.length;
  const size = s.firstEntry;
  const sl = s.slPct / 100;
  const fee = s.feePct / 100, slip = s.slippagePct / 100;
  const ratio1 = s.paperTp1SellRatio / 100;
  const tpFull = { rr2: sl * 2, rr3: sl * 3, rr4: sl * 4 }[exit];
  let pos = null;
  const entrySet = forcedEntries ? new Set(forcedEntries) : null;
  const sell = (q, px) => { const ex = px * (1 - slip); const gross = q * ex; return { net: gross - gross * fee, fee: gross * fee, slipCost: q * px * slip }; };
  const close = (i, px, kind) => {
    const r = sell(pos.qty, px);
    pos.proceeds += r.net; pos.fees += r.fee; pos.slipCost += r.slipCost;
    const pnl = pos.proceeds - pos.cost;
    trades.push({
      idx: pos.idx, exitIdx: i, entry: pos.entry, exit: px, kind, pnl, ret: pnl / pos.cost, fees: pos.fees, slipCost: pos.slipCost,
      regime: pos.regime, volMult: pos.volMult, hour: kstHour(D.t[pos.idx]), holdMin: (i - pos.idx + 1) * unit,
      mfe: (pos.maxH / pos.entry - 1) * 100, mae: (pos.minL / pos.entry - 1) * 100,
    });
    pos = null;
  };
  for (let i = START; i < n - 1; i++) {
    if (pos && i >= pos.idx) {
      pos.maxH = Math.max(pos.maxH, D.h[i]); pos.minL = Math.min(pos.minL, D.l[i]);
      if (D.l[i] <= pos.stop) close(i, Math.min(pos.stop, D.o[i]), 'stop'); // 갭 하락이면 시가 체결
      else if (exit === 'fixed' || exit === 'fixed_be' || exit === 'fixed_trail') {
        if (!pos.tp1Done && D.h[i] >= pos.tp1) {
          const r = sell(pos.qty * ratio1, pos.tp1);
          pos.proceeds += r.net; pos.fees += r.fee; pos.slipCost += r.slipCost; pos.qty *= 1 - ratio1; pos.tp1Done = true;
        }
        if (D.h[i] >= pos.tp2) close(i, pos.tp2, 'tp');
        else if (i - pos.idx >= TIME_EXIT_BARS) close(i, D.c[i], 'time');
        else if (pos.tp1Done) {
          // 봉 마감 후 다음 봉부터 적용 (미래 데이터 미사용)
          if (exit === 'fixed_be') pos.stop = Math.max(pos.stop, pos.entry);
          if (exit === 'fixed_trail') pos.stop = Math.max(pos.stop, D.c[i] * (1 - sl));
        }
      } else if (tpFull) {
        if (D.h[i] >= pos.entry * (1 + tpFull)) close(i, pos.entry * (1 + tpFull), 'tp');
        else if (i - pos.idx >= TIME_EXIT_BARS) close(i, D.c[i], 'time');
      } else if (exit === 'trail') {
        pos.stop = Math.max(pos.stop, D.c[i] * (1 - sl)); // 봉 마감 후 다음 봉부터 적용
      }
    }
    if (pos) continue;
    const go = entrySet ? entrySet.has(i) : signalFn(i, D);
    if (go) {
      const entry = D.o[i + 1];
      const ex = entry * (1 + slip);
      const f = size * fee;
      pos = {
        idx: i + 1, entry, qty: size / ex, cost: size + f, proceeds: 0, fees: f, slipCost: size - size / (1 + slip),
        stop: entry * (1 - sl), tp1: entry * (1 + s.tp1Pct / 100), tp2: entry * (1 + s.tp2Pct / 100), tp1Done: false,
        regime: D.regime[i], volMult: D.va20[i - 1] ? D.v[i] / D.va20[i - 1] : null, maxH: entry, minL: entry,
      };
    }
  }
  if (pos) close(n - 1, D.c[n - 1], 'end');
  return trades;
}

function kstHour(t) { return new Date(t + 9 * 3600000).getUTCHours(); }

export function metrics(trades, capital) {
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const gw = wins.reduce((a, t) => a + t.pnl, 0), gl = -losses.reduce((a, t) => a + t.pnl, 0);
  let eq = capital; const curve = [capital];
  let streak = 0, maxStreak = 0;
  for (const t of trades) { eq += t.pnl; curve.push(eq); if (t.pnl <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
  const avgWinR = wins.length ? wins.reduce((a, t) => a + t.ret, 0) / wins.length : 0;
  const avgLossR = losses.length ? -losses.reduce((a, t) => a + t.ret, 0) / losses.length : 0;
  const mean = (k) => (trades.length ? trades.reduce((a, t) => a + (t[k] ?? 0), 0) / trades.length : null);
  return {
    count: trades.length,
    winRate: trades.length ? wins.length / trades.length * 100 : null,
    net: gw - gl,
    netRet: (gw - gl) / capital * 100,
    expectancy: trades.length ? trades.reduce((a, t) => a + t.ret, 0) / trades.length * 100 : null, // 거래당 평균 순수익률(%)
    avgRR: avgLossR > 0 ? avgWinR / avgLossR : null,
    pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
    mdd: maxDrawdown(curve),
    fees: trades.reduce((a, t) => a + t.fees, 0),
    slip: trades.reduce((a, t) => a + t.slipCost, 0),
    maxLossStreak: maxStreak,
    avgHoldMin: mean('holdMin'), avgVolMult: mean('volMult'), avgMfe: mean('mfe'), avgMae: mean('mae'),
  };
}

function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// 무작위 진입: 같은 거래 횟수·같은 청산 규칙으로 100회 (고정 시드 → 재현 가능)
function randomBenchmark(D, s, exit, unit, count, runs = 100) {
  const rand = rng(20261215);
  const n = D.c.length;
  const results = [];
  for (let r = 0; r < runs; r++) {
    const picks = new Set();
    const k = Math.min(Math.max(1, count), n - START - 2);
    while (picks.size < k) picks.add(START + Math.floor(rand() * (n - START - 2)));
    results.push(simulate(D, s, exit, null, unit, [...picks]).reduce((a, t) => a + t.pnl, 0));
  }
  results.sort((a, b) => a - b);
  return { mean: results.reduce((a, b) => a + b, 0) / runs, p95: results[Math.min(runs - 1, Math.floor(runs * 0.95))], all: results };
}

// Walk-forward: 4구간으로 나눠 앞 구간(누적)을 학습, 다음 구간을 검증.
// 학습 구간 통과 조건(고정): 거래 5회 이상 + 거래당 평균 순수익률 > 0. 통과한 경우에만 검증 구간 성과를 "채택 성과"로 합산
function walkForward(trades, n, capital) {
  const folds = 4;
  const size = Math.floor((n - START) / folds);
  const b = Array.from({ length: folds + 1 }, (_, i) => START + i * size);
  const out = [];
  for (let k = 1; k < folds; k++) {
    const train = metrics(trades.filter((t) => t.idx >= b[0] && t.idx < b[k]), capital);
    const test = trades.filter((t) => t.idx >= b[k] && t.idx < b[k + 1]);
    const pass = train.count >= 5 && train.expectancy > 0;
    out.push({ fold: k, trainCount: train.count, trainExp: train.expectancy, pass, testCount: test.length, testNet: test.reduce((a, t) => a + t.pnl, 0) });
  }
  return {
    folds: out,
    adoptedNet: out.filter((f) => f.pass).reduce((a, f) => a + f.testNet, 0),
    oosPositive: out.filter((f) => f.testNet > 0).length,
  };
}

// ---------- 실행 ----------
export async function runLab({ market, units, bars, settings, onProgress }) {
  const s = { ...settings };
  const perUnit = market === 'KRW-BTC' ? 1 : 2;
  const totalSteps = units.length * perUnit;
  let step = 0;
  const results = [];
  for (const unit of units) {
    const candles = await loadHistory(market, unit, bars, (p, pages) => onProgress(`${labelOf(unit)} ${market} ${p}/${pages}`, (step + p / pages) / totalSteps));
    step++;
    let btc = candles;
    if (market !== 'KRW-BTC') {
      btc = await loadHistory('KRW-BTC', unit, bars, (p, pages) => onProgress(`${labelOf(unit)} BTC (국면·순환매 기준) ${p}/${pages}`, (step + p / pages) / totalSteps));
      step++;
    }
    if (candles.length < START + 70) { results.push({ unit, error: `데이터 부족 (${candles.length}봉)` }); continue; }
    onProgress(`${labelOf(unit)} 계산 중`, step / totalSteps);
    await new Promise((r) => setTimeout(r, 0));
    const D = prepare(candles, btc);
    const n = candles.length;
    const rows = [];
    const hours = {};
    for (const [key, st] of Object.entries(STRATEGIES)) {
      if (st.liveOnly || !st.signal) continue;
      for (const exit of Object.keys(EXITS)) {
        const trades = simulate(D, s, exit, st.signal, unit);
        const m = metrics(trades, s.capital);
        const bench = randomBenchmark(D, s, exit, unit, trades.length);
        const regimes = {};
        for (const g of Object.keys(REGIME)) regimes[g] = metrics(trades.filter((t) => t.regime === g), s.capital);
        rows.push({
          strategy: key, exit, ...m, regimes, wf: walkForward(trades, n, s.capital),
          randomMean: bench.mean, randomP95: bench.p95,
          beatRandomPct: trades.length ? bench.all.filter((x) => x < m.net).length / bench.all.length * 100 : null,
        });
        if (exit === 'rr2') {
          hours[key] = Array.from({ length: 24 }, () => ({ n: 0, r: 0 }));
          for (const t of trades) { hours[key][t.hour].n++; hours[key][t.hour].r += t.ret * 100; }
        }
      }
    }
    const ex = D.o[START] * (1 + s.slippagePct / 100);
    const gross = (s.firstEntry / ex) * D.c[n - 1] * (1 - s.slippagePct / 100);
    const hold = gross - gross * s.feePct / 100 - s.firstEntry * (1 + s.feePct / 100);
    const regimeCount = { up: 0, side: 0, down: 0 };
    for (let i = START; i < n; i++) regimeCount[D.regime[i]]++;
    results.push({ unit, from: candles[START].t, to: candles[n - 1].t, bars: n - START, rows, hours, hold: { net: hold, netRet: hold / s.capital * 100, priceRet: (D.c[n - 1] / D.o[START] - 1) * 100 }, regimeCount });
  }
  onProgress('완료', 1);
  const run = {
    id: Date.now().toString(36), t: Date.now(), market, units, bars,
    settingsUsed: { tp1Pct: s.tp1Pct, tp2Pct: s.tp2Pct, slPct: s.slPct, feePct: s.feePct, slippagePct: s.slippagePct, firstEntry: s.firstEntry, paperTp1SellRatio: s.paperTp1SellRatio, capital: s.capital },
    results,
  };
  const runs = store.get('labRuns', []);
  runs.unshift(run);
  while (runs.length > 12 || (JSON.stringify(runs).length > 2500000 && runs.length > 1)) runs.pop(); // 저장 공간 한도 (선별 삭제 불가, 오래된 순으로만 정리)
  store.set('labRuns', runs);
  return run;
}

export function labRuns() { return store.get('labRuns', []); }
export function clearLabRuns() { store.set('labRuns', []); }
export function labelOf(unit) { return (TIMEFRAMES.find((t) => t.unit === unit) || {}).label || unit + '분'; }
export { simulate as _simulateForTest }; // 테스트 전용
