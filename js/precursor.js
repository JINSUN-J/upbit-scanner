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
