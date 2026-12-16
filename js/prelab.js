// 급등 전조 전략 과거 검증 (v1.4.0) — 업비트 1분봉, 전 종목.
// 1분봉에는 매수·매도 구분이 없으므로 실시간 규칙의 「매수 비율」 대신 「양봉이면서 종가가 봉 상단 절반」을 쓴다 (근사 — 결과에 명시).
// 미래 정보 금지: i번째 봉까지로 판정 → i+1번째 봉 시가에 진입. 같은 봉에서 손절·익절이 모두 닿으면 손절 우선.
import { PRE, detectPatterns, barsFromCandles, DEV_WINDOW } from './precursor.js';

const KST = 9 * 3600000;
const kstMin = (t) => Math.floor(((t + KST) % 86400000) / 60000);

// 업비트 1분봉은 체결 없는 분이 빠져 있다 → 0원 봉으로 채움 (가격은 직전 종가)
export function fillGaps(bars) {
  const out = [];
  for (const b of bars) {
    const prev = out[out.length - 1];
    if (prev) for (let t = prev.t + 60000; t < b.t; t += 60000) out.push({ t, o: prev.c, h: prev.c, l: prev.c, c: prev.c, q: 0, gap: true });
    out.push(b);
  }
  return out;
}

export function candleFeatures(B, i) {
  if (i < PRE.baseTo) return null;
  let base = 0;
  for (let k = PRE.baseFrom; k <= PRE.baseTo; k++) base += B[i - k].q;
  base /= PRE.baseTo - PRE.baseFrom + 1;
  const b = B[i];
  const bull = (x) => x.q > 0 && x.c > x.o && x.c >= (x.h + x.l) / 2;
  const v3 = B[i].q + B[i - 1].q + B[i - 2].q;
  let lo15 = Infinity;
  for (let k = 0; k <= 15; k++) lo15 = Math.min(lo15, B[i - k].l);
  return {
    base, v1: b.q, v3,
    buy1: bull(b) ? 1 : 0, // 근사: 양봉·상단 마감이면 매수 우위로 간주
    buy3: [B[i], B[i - 1], B[i - 2]].filter(bull).length >= 2 ? 1 : 0,
    r1: base > 0 ? b.q / base : (b.q > 0 ? Infinity : 0),
    r3: base > 0 ? v3 / (base * 3) : (v3 > 0 ? Infinity : 0),
    chg3: (b.c / B[i - 3].c - 1) * 100, chg5: (b.c / B[i - 5].c - 1) * 100,
    fromLow15: (b.c / lo15 - 1) * 100,
  };
}

// 실제 체결 비용 근사: 기본 슬리피지 + 거래가 적은 봉은 추가 (진입 직전 5분 평균 거래대금 기준)
export function slipFor(B, i, s) {
  let v = 0;
  for (let k = 0; k < 5; k++) v += B[i - k].q;
  v /= 5;
  const extra = v < 5e6 ? 0.5 : v < 2e7 ? 0.25 : v < 5e7 ? 0.1 : 0;
  return s.slippagePct + extra;
}

export function simulate(B, iSig, s, holdBars = 60) {
  const iE = iSig + 1;
  if (iE >= B.length) return null;
  const slip = slipFor(B, iSig, s) / 100, fee = s.feePct / 100, r1 = s.paperTp1SellRatio / 100;
  const e = B[iE].o * (1 + slip);
  const tp1 = e * (1 + s.tp1Pct / 100), tp2 = e * (1 + s.tp2Pct / 100), sl = e * (1 - s.slPct / 100);
  let left = 1, got = 0, done1 = false, kind = 'time', mfe = 0, end = Math.min(B.length - 1, iE + holdBars);
  for (let i = iE; i <= end; i++) {
    const b = B[i];
    mfe = Math.max(mfe, (b.h / e - 1) * 100);
    if (b.l <= sl) { got += left * sl * (1 - slip); left = 0; kind = done1 ? 'tp1+stop' : 'stop'; break; }
    if (!done1 && b.h >= tp1) { got += r1 * tp1 * (1 - slip); left -= r1; done1 = true; }
    if (done1 && b.h >= tp2) { got += left * tp2 * (1 - slip); left = 0; kind = 'tp2'; break; }
  }
  if (left > 0) { got += left * B[end].c * (1 - slip); kind = done1 ? 'tp1+time' : 'time'; }
  return { ret: ((got * (1 - fee)) / (e * (1 + fee)) - 1) * 100, kind, mfe, slipPct: slip * 100, entryT: B[iE].t };
}

// 한 종목의 봉 배열에서 전략별 거래 목록 (같은 종목·전략 30분 안 재신호는 무시)
export function backtestMarket(market, bars, s, detectFn) {
  const B = fillGaps(bars);
  const trades = [];
  const last = {};
  const busyUntil = {};
  for (let i = PRE.baseTo; i < B.length - 1; i++) {
    const f = candleFeatures(B, i);
    const hits = [...detectFn(f, kstMin(B[i].t)), ...detectPatterns(barsFromCandles(B, i))];
    for (const h of hits) {
      if (last[h.key] != null && B[i].t - last[h.key] < PRE.cooldownMs) continue;
      if (busyUntil[h.key] && B[i].t < busyUntil[h.key]) continue; // 보유 중 중복 진입 없음
      last[h.key] = B[i].t;
      const r = simulate(B, i, s);
      if (!r) continue;
      busyUntil[h.key] = r.entryT + 60 * 60000;
      trades.push({ market, key: h.key, t: B[i].t, hm: new Date(B[i].t + KST).toISOString().slice(11, 16), dev: B[i].t >= DEV_WINDOW.from && B[i].t <= DEV_WINDOW.to, ...r });
    }
  }
  return trades;
}

// 규칙 설계에 쓴 구간(2026-12-16 08:30~10:00)의 거래는 성과에서 뺀다 (devExcluded로 개수만 표시)
export function summarizeTrades(trades) {
  const s3 = 3; // +3% 한 번도 못 닿으면 오탐
  const by = {};
  const dev = {};
  for (const t of [...trades].sort((a, b) => a.t - b.t)) { if (t.dev) { dev[t.key] = (dev[t.key] || 0) + 1; continue; } (by[t.key] || (by[t.key] = [])).push(t); }
  const stat = (xs) => {
    const n = xs.length; if (!n) return { n: 0 };
    let cum = 0, peak = 0, mdd = 0, st = 0, mx = 0;
    for (const x of xs) { cum += x.ret; peak = Math.max(peak, cum); mdd = Math.min(mdd, cum - peak); if (x.ret <= 0) { st++; mx = Math.max(mx, st); } else st = 0; }
    const w = xs.filter((x) => x.ret > 0);
    const half = Math.floor(n / 2);
    const mean = (a) => (a.length ? a.reduce((p, x) => p + x.ret, 0) / a.length : null);
    return { n, winRate: w.length / n * 100, expectancy: cum / n, net: cum, mddPct: mdd, maxLossStreak: mx,
      falsePos: xs.filter((x) => x.mfe < s3).length / n * 100, avgSlip: xs.reduce((p, x) => p + x.slipPct, 0) / n,
      expFirst: mean(xs.slice(0, half)), expSecond: mean(xs.slice(half)), markets: new Set(xs.map((x) => x.market)).size };
  };
  const keys = new Set([...Object.keys(by), ...Object.keys(dev)]);
  return Object.fromEntries([...keys].map((k) => [k, { ...stat(by[k] || []), devExcluded: dev[k] || 0 }]));
}
