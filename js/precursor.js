// 급등 전조 탐지 (v1.4.0) — 306개 전 종목의 실시간 체결(최근 31분)만으로 판정한다.
// 기존 정밀 분석·점수표와 완전히 별개. 24시간 거래대금 기준(30억)으로 감시에서 빼지 않는다
// (2026-12-16 오전 +5% 급등 16종목 중 11종목이 이 기준 때문에 급등 뒤에야, 또는 끝내 분석되지 않았음).
//
// 모든 판정은 「그 시점까지의 체결」만 쓴다. 최고점·이후 가격은 쓰지 않는다.
// 기준값은 오늘 16종목에 맞춰 조정한 값이 아니라 처음 세운 가설이다 — 성과는 별도 표본(실시간·과거 1분봉)으로만 판단한다.

export const PRE = {
  minCoverMin: 20,      // 실행 후 체결을 20분 이상 모았을 때만 판정 (기준선 확보)
  baseFrom: 6, baseTo: 30, // 기준선 = 6~30분 전 분당 평균 거래대금 (체결 없는 분은 0원으로 포함)
  gen: { mult1: 5, minVal1: 5e6, minBuy1: 0.6, chg5Min: 0.3, chg5Max: 3, chg15Max: 4 },
  open9: { from: 8 * 60 + 55, to: 9 * 60 + 10, mult3: 8, minVal3: 1e7, minBuy3: 0.5, chg3Min: 0, chg15Max: 4 },
  chase: { chg15Min: 5, mult1: 3, minVal1: 5e6 }, // 비교용: 이미 15분 +5% 이상 오른 뒤 추격
  cooldownMs: 30 * 60000,
};

export const PRE_LABEL = {
  pre_gen: '급등 전조 (일반 시간대)',
  pre_open9: '급등 전조 (오전 9시 전후)',
  chase15: '급등 후 추격 (비교용)',
};

// 최근 31분 체결 → 분 단위 집계. buckets[0] = 최근 60초
export function minuteBuckets(ticks, now, n = 31) {
  const b = Array.from({ length: n }, () => ({ v: 0, buy: 0, n: 0, first: null, last: null }));
  for (const t of ticks || []) {
    const [ts, value, side, price] = t;
    const i = Math.floor((now - ts) / 60000);
    if (i < 0 || i >= n) continue;
    const x = b[i];
    x.v += value; x.n++; if (side > 0) x.buy += value;
    if (x.first === null) x.first = price; // ticks는 시간순 → 해당 분의 첫 체결
    x.last = price;
  }
  return b;
}

function priceAt(ticks, now, ageMs) {
  // ageMs 이전 시점의 마지막 체결가 (없으면 구간 내 첫 체결가)
  let p = null;
  for (const t of ticks || []) { if (now - t[0] >= ageMs) p = t[3]; else break; }
  if (p === null) for (const t of ticks || []) if (now - t[0] < ageMs) { p = t[3]; break; }
  return p;
}

export function features(s, now, startedAt) {
  const ticks = s.ticks || [];
  const cover = (now - startedAt) / 60000;
  if (cover < PRE.minCoverMin || !s.price) return null;
  const b = minuteBuckets(ticks, now);
  let baseSum = 0;
  for (let i = PRE.baseFrom; i <= PRE.baseTo; i++) baseSum += b[i].v;
  const base = baseSum / (PRE.baseTo - PRE.baseFrom + 1);
  const v1 = b[0].v, buy1 = v1 > 0 ? b[0].buy / v1 : null;
  const v3 = b[0].v + b[1].v + b[2].v, buy3 = v3 > 0 ? (b[0].buy + b[1].buy + b[2].buy) / v3 : null;
  const chg = (ms) => { const p = priceAt(ticks, now, ms); return p ? (s.price / p - 1) * 100 : null; };
  let lo15 = Infinity;
  for (const t of ticks) if (now - t[0] <= 15 * 60000 && t[3] < lo15) lo15 = t[3];
  return {
    base, v1, buy1, v3, buy3,
    r1: base > 0 ? v1 / base : (v1 > 0 ? Infinity : 0),
    r3: base > 0 ? v3 / (base * 3) : (v3 > 0 ? Infinity : 0),
    chg3: chg(3 * 60000), chg5: chg(5 * 60000), chg15: chg(15 * 60000),
    fromLow15: lo15 < Infinity ? (s.price / lo15 - 1) * 100 : null,
  };
}

// kstMin: KST 기준 하루 중 분 (0~1439). 반환: [{key, kind:'pre'|'chase', f, why}]
export function detect(f, kstMin) {
  if (!f) return [];
  const out = [];
  const inOpen = kstMin >= PRE.open9.from && kstMin < PRE.open9.to;
  if (inOpen) {
    const o = PRE.open9;
    if (f.v3 >= Math.max(o.mult3 * f.base * 3, o.minVal3) && f.buy3 != null && f.buy3 >= o.minBuy3 && f.chg3 != null && f.chg3 >= o.chg3Min && (f.fromLow15 ?? 0) < o.chg15Max) {
      out.push({ key: 'pre_open9', kind: 'pre', why: `3분 거래대금 ${(f.v3 / 1e6).toFixed(1)}백만 (기준 ${f.r3 === Infinity ? '무거래 대비' : f.r3.toFixed(1) + '배'}) · 매수 ${(f.buy3 * 100).toFixed(0)}% · 3분 ${f.chg3.toFixed(2)}%` });
    }
  } else {
    const g = PRE.gen;
    if (f.v1 >= Math.max(g.mult1 * f.base, g.minVal1) && f.buy1 != null && f.buy1 >= g.minBuy1 && f.chg5 != null && f.chg5 >= g.chg5Min && f.chg5 <= g.chg5Max && (f.fromLow15 ?? 0) < g.chg15Max) {
      out.push({ key: 'pre_gen', kind: 'pre', why: `1분 거래대금 ${(f.v1 / 1e6).toFixed(1)}백만 (기준 ${f.r1 === Infinity ? '무거래 대비' : f.r1.toFixed(1) + '배'}) · 매수 ${(f.buy1 * 100).toFixed(0)}% · 5분 ${f.chg5.toFixed(2)}%` });
    }
  }
  const c = PRE.chase;
  if (f.fromLow15 != null && f.fromLow15 >= c.chg15Min && f.v1 >= Math.max(c.mult1 * f.base, c.minVal1)) {
    out.push({ key: 'chase15', kind: 'chase', why: `15분 저점 대비 +${f.fromLow15.toFixed(1)}% 이후 · 1분 거래대금 ${(f.v1 / 1e6).toFixed(1)}백만` });
  }
  return out;
}

// 감시에서 제외할 종목: 거래 자체가 위험하거나 불가능한 경우만 (유동성 기준으로는 제외하지 않음)
const STABLE_SYM = new Set(['USDT', 'USDC', 'USDS', 'USD1', 'USDE', 'DAI', 'PYUSD', 'FDUSD', 'TUSD', 'USDP', 'RLUSD', 'USDG']);
export function watchExcluded(s) {
  return !!(STABLE_SYM.has(s.symbol || String(s.code || '').replace('KRW-', '')) || s.warningFlag || s.tickerWarning || s.delisting || s.suspended || (s.state && s.state !== 'ACTIVE') || s.code === 'KRW-BTC');
}

// ---------- 급등 사건 기록 (사전 포착률·감지 지연 계산용) ----------
// 1분마다 종가를 모아, 30분 저점 대비 +5% 이상이 되면 「급등 사건」 1건 (같은 종목 60분 안 중복 없음).
// 상승 시작 시각 = 저점 이후 처음으로 (저점 + 상승폭의 20%) 이상이 된 분 — 사후 판정이므로 성과 계산에는 쓰지 않고 지연 측정에만 쓴다.
export class SurgeTracker {
  constructor(saved = []) { this.closes = new Map(); this.events = saved; this.lastMin = -1; }
  sample(markets, now) {
    const m = Math.floor(now / 60000);
    if (m === this.lastMin) return [];
    this.lastMin = m;
    const fresh = [];
    for (const s of markets) {
      if (!s.price) continue;
      let a = this.closes.get(s.code);
      if (!a) this.closes.set(s.code, (a = []));
      a.push([m, s.price]);
      while (a.length && a[0][0] < m - 30) a.shift();
      if (a.length < 10) continue;
      let lo = Infinity, loM = m;
      for (const [mm, p] of a) if (p < lo) { lo = p; loM = mm; }
      if (s.price < lo * 1.05) continue;
      const last = this.events.find((e) => e.code === s.code && m - e.m < 60);
      if (last) { if (s.price > last.peak) { last.peak = s.price; last.rise = (s.price / last.low - 1) * 100; } continue; }
      const thr = lo + (s.price - lo) * 0.2;
      const on = a.find(([mm, p]) => mm >= loM && p >= thr);
      const ev = { code: s.code, name: s.name, m, t: now, low: lo, lowT: loM * 60000, onsetT: (on ? on[0] : m) * 60000, peak: s.price, rise: (s.price / lo - 1) * 100, vol24: s.vol24 || 0 };
      this.events.unshift(ev);
      fresh.push(ev);
    }
    if (this.events.length > 600) this.events.length = 600;
    return fresh;
  }
}

// 사건별 판정: 전조 신호(가장 이른 것)·정밀 분석 진입이 상승 시작보다 앞섰는가
export function captureStats(events, preLog, deepLog, fromT) {
  const ev = events.filter((e) => e.t >= fromT);
  const rows = ev.map((e) => {
    const pre = preLog.filter((p) => p.code === e.code && p.kind === 'pre' && p.t >= e.lowT - 30 * 60000 && p.t <= e.t).sort((a, b) => a.t - b.t)[0];
    const deep = deepLog[e.code] && deepLog[e.code] <= e.t ? deepLog[e.code] : null;
    return { ...e, preT: pre ? pre.t : null, preKey: pre ? pre.key : null, deepT: deep, preEarly: !!(pre && pre.t <= e.onsetT), deepEarly: !!(deep && deep <= e.onsetT) };
  });
  const n = rows.length;
  const lag = (k) => { const xs = rows.filter((r) => r[k] != null).map((r) => (r[k] - r.onsetT) / 60000); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  return {
    n, rows,
    preRate: n ? rows.filter((r) => r.preEarly).length / n * 100 : null,
    deepRate: n ? rows.filter((r) => r.deepEarly).length / n * 100 : null,
    preLagMin: lag('preT'), deepLagMin: lag('deepT'),
    preAny: rows.filter((r) => r.preT != null).length,
  };
}

// ---------- v1.4.1 추가 연구 전략 3종 (매집 추정형 · 계단식 상승형 · 2차 상승형) ----------
// 실시간 체결과 과거 1분봉이 같은 판정 코드를 쓰도록 「분봉 31개(오래된 것 → 최근)」 형식으로 통일한다.
// bar = { v: 거래대금, buy: 매수 체결 금액, o, h, l, c }. 과거 1분봉은 매수 구분이 없어 양봉·상단 마감이면 70%, 아니면 30%로 근사.
export const PAT = {
  accum: { minW3: 1e7, grow: 1.2, baseMult: 3, minBuy: 0.6, chgMin: -0.3, chgMax: 1.5, rangeMax: 2.5 },
  stair: { riseMin: 3, riseMax: 12, ddMin: 0.4, ddMax: 2, episodes: 2, volMult: 2, minBuy: 0.55, minVal: 3e6 },
  second: { rise1Min: 5, retrMin: 0.3, retrMax: 0.7, sellFade: 0.5, minBuy: 0.6, reclaim: 1, volMult: 2, minVal: 3e6 },
};
export const PAT_LABEL = { pat_accum: '매집 추정형', pat_stair: '계단식 상승형', pat_second: '2차 상승형' };

export function barsFromTicks(ticks, now, price) {
  const n = 31;
  const bk = Array.from({ length: n }, () => ({ v: 0, buy: 0, o: null, h: null, l: null, c: null }));
  let before = null;
  for (const t of ticks || []) {
    const [ts, value, side, p] = t;
    const i = Math.floor((now - ts) / 60000);
    if (i >= n) { before = p; continue; }
    if (i < 0) continue;
    const x = bk[i];
    x.v += value; if (side > 0) x.buy += value;
    if (x.o === null) x.o = p;
    x.h = x.h === null ? p : Math.max(x.h, p); x.l = x.l === null ? p : Math.min(x.l, p); x.c = p;
  }
  const bars = [];
  let lastC = before;
  if (lastC === null) for (let i = n - 1; i >= 0; i--) if (bk[i].o !== null) { lastC = bk[i].o; break; } // 창 이전 체결이 없으면 창 안 첫 체결가
  for (let i = n - 1; i >= 0; i--) {
    const x = bk[i];
    const c = x.c ?? lastC;
    bars.push({ v: x.v, buy: x.buy, o: x.o ?? lastC, h: x.h ?? c, l: x.l ?? c, c });
    if (c != null) lastC = c;
  }
  if (price) { const b = bars[n - 1]; b.c = price; b.h = Math.max(b.h ?? price, price); b.l = Math.min(b.l ?? price, price); }
  return bars.every((b) => b.c != null) ? bars : null;
}

export function barsFromCandles(B, i) {
  if (i < 30) return null;
  return B.slice(i - 30, i + 1).map((x) => {
    const bull = x.q > 0 && x.c > x.o && x.c >= (x.h + x.l) / 2;
    return { v: x.q, buy: x.q * (bull ? 0.7 : 0.3), o: x.o, h: x.h, l: x.l, c: x.c };
  });
}

const sum = (a, f) => a.reduce((p, x) => p + f(x), 0);
const share = (a) => { const v = sum(a, (x) => x.v); return v > 0 ? sum(a, (x) => x.buy) / v : null; };

export function detectPatterns(bars) {
  if (!bars || bars.length < 31) return [];
  const out = [];
  const base = sum(bars.slice(0, 16), (x) => x.v) / 16;
  const last = bars[30];
  // 1) 매집 추정형: 5분 단위 거래대금이 3구간 연속 증가 · 매수 우위가 지속·강화 · 가격은 거의 안 움직임
  {
    const P = PAT.accum;
    const w1 = bars.slice(16, 21), w2 = bars.slice(21, 26), w3 = bars.slice(26, 31);
    const v1 = sum(w1, (x) => x.v), v2 = sum(w2, (x) => x.v), v3 = sum(w3, (x) => x.v);
    const s10 = share(bars.slice(21, 31)), s2 = share(w2), s3 = share(w3);
    const chg = (last.c / bars[20].c - 1) * 100;
    const hi = Math.max(...bars.slice(21).map((x) => x.h)), lo = Math.min(...bars.slice(21).map((x) => x.l));
    if (v3 >= P.minW3 && v3 > v2 && v2 > v1 * P.grow && v3 >= P.baseMult * base * 5 && s10 != null && s10 >= P.minBuy && s3 != null && s2 != null && s3 >= s2 && chg >= P.chgMin && chg <= P.chgMax && (hi / lo - 1) * 100 < P.rangeMax) {
      out.push({ key: 'pat_accum', kind: 'pre', why: `5분 거래대금 ${(v1 / 1e6).toFixed(1)}→${(v2 / 1e6).toFixed(1)}→${(v3 / 1e6).toFixed(1)}백만 · 매수 ${(s10 * 100).toFixed(0)}% · 10분 가격 ${chg.toFixed(2)}%` });
    }
  }
  // 2) 계단식 상승형: 30분 동안 +3~12% · 0.4~2% 눌림 후 고점 갱신을 2번 이상 · 지금 새 고점 + 거래 증가
  {
    const P = PAT.stair;
    let hi = bars[0].h, lo = Math.min(...bars.map((x) => x.l)), dd = 0, maxDd = 0, episodes = 0, inPull = false;
    for (let i = 1; i < 30; i++) {
      const b = bars[i];
      if (b.h > hi) { if (inPull && dd >= P.ddMin) episodes++; hi = b.h; dd = 0; inPull = false; }
      else { dd = Math.max(dd, (1 - b.l / hi) * 100); maxDd = Math.max(maxDd, dd); if (dd >= P.ddMin) inPull = true; }
    }
    const rise = (last.c / lo - 1) * 100;
    const breakout = last.c > hi * 1.001;
    if (breakout && inPull && dd >= P.ddMin) episodes++;
    const s3 = share(bars.slice(28));
    if (breakout && episodes >= P.episodes && maxDd <= P.ddMax && rise >= P.riseMin && rise <= P.riseMax && last.v >= Math.max(P.volMult * base, P.minVal) && s3 != null && s3 >= P.minBuy) {
      out.push({ key: 'pat_stair', kind: 'pre', why: `30분 +${rise.toFixed(1)}% · 눌림 후 재상승 ${episodes}회 (최대 눌림 ${maxDd.toFixed(1)}%) · 고점 돌파` });
    }
  }
  // 3) 2차 상승형: 5~30분 전 첫 급등(+5% 이상) → 30~70% 되돌림 → 매도 체결 감소 + 매수 재유입, 첫 고점 아래에서 반등
  {
    const P = PAT.second;
    let im = 0;
    for (let i = 0; i <= 25; i++) if (bars[i].h > bars[im].h) im = i;
    const Hm = bars[im].h;
    let iL0 = 0;
    for (let i = 0; i <= im; i++) if (bars[i].l < bars[iL0].l) iL0 = i;
    const L0 = bars[iL0].l;
    const preBase = sum(bars.slice(0, Math.max(1, iL0 + 1)), (x) => x.v) / Math.max(1, iL0 + 1); // 첫 급등 전 평소 거래대금
    const rise1 = (Hm / L0 - 1) * 100;
    const after = bars.slice(im + 1, 30);
    if (rise1 >= P.rise1Min && after.length >= 4) {
      const Lp = Math.min(...after.map((x) => x.l));
      const retr = (Hm - Lp) / (Hm - L0);
      let maxSell3 = 0;
      for (let i = im + 1; i + 2 < 29; i++) maxSell3 = Math.max(maxSell3, sum(bars.slice(i, i + 3), (x) => x.v - x.buy));
      const sellNow = sum(bars.slice(28), (x) => x.v - x.buy);
      const s2 = share(bars.slice(29));
      const v2 = sum(bars.slice(29), (x) => x.v);
      if (retr >= P.retrMin && retr <= P.retrMax && maxSell3 > 0 && sellNow <= maxSell3 * P.sellFade && s2 != null && s2 >= P.minBuy && last.c >= Lp * (1 + P.reclaim / 100) && last.c < Hm && v2 >= Math.max(P.volMult * preBase * 2, P.minVal)) {
        out.push({ key: 'pat_second', kind: 'pre', why: `첫 급등 +${rise1.toFixed(1)}% → ${(retr * 100).toFixed(0)}% 되돌림 → 매도 감소·매수 ${(s2 * 100).toFixed(0)}% 재유입` });
      }
    }
  }
  return out;
}

// 신규 표본 집계 시작 시각 (개발에 쓴 데이터와 분리): v1.4.0 배포 2026-12-16 11:50, v1.4.1 전략 3종은 배포 시각부터
export const DEV_WINDOW = { from: Date.parse('2026-12-16T08:30:00+09:00'), to: Date.parse('2026-12-16T10:00:59+09:00') };
export const SINCE = { pre_gen: Date.parse('2026-12-16T11:50:00+09:00'), pre_open9: Date.parse('2026-12-16T11:50:00+09:00'), chase15: Date.parse('2026-12-16T11:50:00+09:00') };
