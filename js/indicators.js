// 기술적 지표 계산 (모두 시간 오름차순 캔들 배열 기준)
// 각 함수는 마지막 값이 "현재"이며, 데이터가 부족하면 null을 반환한다.

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue;
    if (prev === null) {
      let s = 0;
      for (let j = i - period + 1; j <= i; j++) s += values[j];
      prev = s / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out[i] = prev;
  }
  return out;
}

// RSI (Wilder 방식)
export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const ef = ema(values, fast);
  const es = ema(values, slow);
  const line = values.map((_, i) => (ef[i] !== null && es[i] !== null ? ef[i] - es[i] : null));
  const start = line.findIndex((x) => x !== null);
  const sig = new Array(values.length).fill(null);
  if (start >= 0) {
    const sub = ema(line.slice(start), signal);
    sub.forEach((v, i) => { sig[start + i] = v; });
  }
  const hist = line.map((v, i) => (v !== null && sig[i] !== null ? v - sig[i] : null));
  return { line, signal: sig, hist };
}

export function bollinger(values, period = 20, mult = 2) {
  const mid = sma(values, period);
  const upper = [], lower = [];
  for (let i = 0; i < values.length; i++) {
    if (mid[i] === null) { upper.push(null); lower.push(null); continue; }
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (values[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / period);
    upper.push(mid[i] + mult * sd);
    lower.push(mid[i] - mult * sd);
  }
  return { mid, upper, lower };
}

// 업비트 일 기준(09:00 KST = 00:00 UTC) 이후 VWAP
// 해당 구간 캔들이 없으면 보유 캔들 전체로 계산하고 표시에 구분한다.
export function vwap(candles) {
  if (!candles.length) return { value: null, sessionBased: false };
  const last = candles[candles.length - 1].t;
  const dayStart = Math.floor(last / 86400000) * 86400000; // UTC 0시 = KST 9시
  let pv = 0, vol = 0, session = false;
  const inSession = candles.filter((c) => c.t >= dayStart);
  const base = inSession.length >= 5 && candles[0].t <= dayStart ? inSession : candles;
  session = base === inSession;
  for (const c of base) {
    pv += ((c.h + c.l + c.c) / 3) * c.v;
    vol += c.v;
  }
  return { value: vol > 0 ? pv / vol : null, sessionBased: session };
}

// 스윙 고점/저점 기반 지지선·저항선
// 좌우 k개 캔들보다 높은(낮은) 지점을 피벗으로 보고, 가까운 값끼리 묶는다.
export function supportResistance(candles, k = 3, tolPct = 0.4) {
  // 반환 레벨: price, touches(터치 횟수), grade('weak'|'medium'|'strong'), reliability(0~4), volRatio, recent
  // 신뢰도 = 터치(2회 +1, 3회 이상 +2) + 터치 시 거래량(평균 2배 이상 +1) + 최근성(최근 1/3 구간 터치 +1)
  // 0~1 약함 · 2 보통 · 3 이상이면서 2회 이상 터치 강함 (v1.2.0, 가중치는 초기 가설)
  const pts = [];
  const n = candles.length;
  const avgV = n ? candles.reduce((a, c) => a + (c.v || 0), 0) / n : 0;
  for (let i = k; i < n - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (candles[j].h >= candles[i].h) isH = false;
      if (candles[j].l <= candles[i].l) isL = false;
    }
    if (isH) pts.push({ v: candles[i].h, i, vol: candles[i].v || 0 });
    if (isL) pts.push({ v: candles[i].l, i, vol: candles[i].v || 0 });
  }
  const sorted = pts.slice().sort((a, b) => a.v - b.v);
  const groups = [];
  for (const pt of sorted) {
    const g = groups[groups.length - 1];
    if (g && (pt.v - g.avg) / g.avg * 100 <= tolPct) {
      g.pts.push(pt);
      g.avg = g.pts.reduce((a, b) => a + b.v, 0) / g.pts.length;
    } else groups.push({ pts: [pt], avg: pt.v });
  }
  const levels = groups.map((g) => {
    const touches = g.pts.length;
    const maxVol = Math.max(...g.pts.map((x) => x.vol));
    const volRatio = avgV > 0 ? maxVol / avgV : 0;
    const lastI = Math.max(...g.pts.map((x) => x.i));
    const recent = lastI >= n - Math.max(10, Math.floor(n / 3));
    const reliability = (touches >= 3 ? 2 : touches >= 2 ? 1 : 0) + (volRatio >= 2 ? 1 : 0) + (recent ? 1 : 0);
    // 1회 터치 레벨은 거래량·최근성이 있어도 최대 「보통」 (실데이터 점검: 1회 터치까지 강함으로 분류되는 경우가 많았음)
    const grade = reliability >= 3 && touches >= 2 ? 'strong' : reliability >= 2 ? 'medium' : 'weak';
    return { price: g.avg, touches, volRatio, recent, reliability, grade };
  });
  const price = n ? candles[n - 1].c : 0;
  const resistances = levels.filter((l) => l.price > price).sort((a, b) => a.price - b.price);
  const supports = levels.filter((l) => l.price <= price).sort((a, b) => b.price - a.price);
  return { resistances, supports };
}

export const GRADE_LABEL = { strong: '강한', medium: '보통', weak: '약한' };

// 1분봉을 n분봉으로 합치기 (업비트 분봉 경계 기준: UTC 정시 기준 n분 단위)
export function aggregate(candles, n) {
  const out = [];
  const size = n * 60000;
  for (const c of candles) {
    const t = Math.floor(c.t / size) * size;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
      last.v += c.v;
      last.q += c.q;
    } else {
      out.push({ t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v, q: c.q });
    }
  }
  return out;
}

export function last(arr) {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null && arr[i] !== undefined) return arr[i];
  return null;
}

// 한 시간프레임의 지표 묶음
export function analyzeFrame(candles) {
  const closes = candles.map((c) => c.c);
  const ma5 = sma(closes, 5), ma20 = sma(closes, 20), ma60 = sma(closes, 60);
  const r = rsi(closes, 14);
  const m = macd(closes);
  const bb = bollinger(closes);
  const n = closes.length;
  return {
    bars: n,
    close: closes[n - 1] ?? null,
    ma5: ma5[n - 1], ma20: ma20[n - 1], ma60: ma60[n - 1],
    ma20Prev: n > 5 ? ma20[n - 6] : null,
    rsi: r[n - 1], rsiPrev: n > 1 ? r[n - 2] : null,
    macd: m.line[n - 1], macdSignal: m.signal[n - 1], macdHist: m.hist[n - 1],
    macdHistPrev: n > 1 ? m.hist[n - 2] : null,
    bbUpper: bb.upper[n - 1], bbMid: bb.mid[n - 1], bbLower: bb.lower[n - 1],
  };
}
