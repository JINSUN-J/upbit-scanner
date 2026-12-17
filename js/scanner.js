// 종목 선별 엔진
// 1단계: WebSocket 실시간 체결로 원화마켓 전 종목을 가볍게 훑는다 (호출 제한 없음)
// 2단계: 상위 후보만 REST 분봉을 받아 지표·점수·매매 계획을 계산한다 (10초당 1회 제한)

import { fetchMinuteCandles } from './api.js';
import { analyzeFrame, aggregate, vwap, supportResistance, rsi } from './indicators.js';
import { roundTripCost, dailyMaxLoss } from './config.js';
import { recordOrderbook, flowMetrics } from './orderflow.js';
import { liveSignals, START } from './lab.js';
import { PRICE_MAX_AGE_MS } from './safety.js';
import { evaluateSetups, planRR } from './setups.js';
import { phase as phaseOf, weakness, weakBlocks, marketBuySim, chaseWarnings } from './guard.js';

const TICK_KEEP_MS = 31 * 60000;
const STALE_MS = 30000; // 종목 시세가 30초 이상 갱신되지 않으면 오래된 시세로 판단
const MAX_BARS = 400;
const CANDLE_REFRESH_MS = 30 * 60000; // 실시간 체결로 분봉을 이어 붙이므로 REST 재조회는 30분마다 보정용
export const BTC = 'KRW-BTC';
export const STABLES = new Set(['USDT', 'USDC', 'USDS', 'USD1', 'USDE', 'DAI', 'PYUSD', 'FDUSD', 'TUSD', 'USDP', 'RLUSD', 'USDG']);

const clamp01 = (x) => Math.max(0, Math.min(1, x));

// 점수 항목 정의 (근거 공개용)
export const SCORE_RULES = [
  { key: 'volume', label: '거래량 증가', max: 15, rule: '최근 5분 1분봉 평균 거래량 ÷ 그 이전 30분 평균. 1배 이하 0점, 3배 이상 만점' },
  { key: 'value', label: '거래대금 증가', max: 10, rule: '최근 15분 거래대금 ÷ 그 이전 60분의 15분 평균. 1배 이하 0점, 2.5배 이상 만점' },
  { key: 'trend', label: '상승 추세', max: 15, rule: '5분봉 기준 현재가>MA20 5점, MA20>MA60 5점, MA20 상승 3점, MACD 히스토그램 양수 2점' },
  { key: 'strength', label: '매수 체결 강도', max: 15, rule: '최근 5분 매수 체결대금 ÷ 매도 체결대금 ×100. 100% 이하 0점, 200% 이상 만점 (앱 실행 후 수집한 실시간 체결 기준)' },
  { key: 'breakout', label: '저항선 돌파', max: 10, rule: '직전 저항선을 0~1.5% 위로 돌파하고 1분 거래량이 평균의 1.5배 이상이면 10점, 저항선 0.3% 이내 접근 시 4점' },
  { key: 'pullback', label: '눌림목 반등', max: 10, rule: '5분봉 상승 추세에서 최근 10분 저점이 MA20 또는 VWAP 0.5% 이내까지 내려왔다가 1분봉 양봉·RSI 45 상향 돌파 시 10점' },
  { key: 'liquidity', label: '호가 유동성', max: 10, rule: '매수·매도 호가 차이 0.1% 이하 5점(0.2% 이하 3점), 매도 5호가 합계가 진입 금액의 3배 이상 5점(1배 이상 2점)' },
  { key: 'rr', label: '손익비', max: 15, rule: '수수료·슬리피지를 뺀 순손익비. 1 이하 0점, 2.5 이상 만점. 1차 익절가 아래 저항선이 있으면 저항선까지로 계산' },
];

export class Scanner {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.markets = new Map(); // code -> state
    this.deepSet = [];
    this.loading = new Set();
    this.btc = { direction: 'unknown', detail: '데이터 수집 중' };
  }

  setMarketList(list) {
    for (const m of list) {
      if (!m.market.startsWith('KRW-')) continue;
      const ev = m.market_event || {};
      const caution = ev.caution || {};
      const cautionFlags = Object.keys(caution).filter((k) => caution[k]);
      const prev = this.markets.get(m.market);
      const s = prev || {
        code: m.market, ticks: [], c1: null, c5: null, loadedAt: 0, ob: null,
        price: null, changeRate: 0, vol24: 0, analysis: null,
      };
      s.name = m.korean_name;
      s.symbol = m.market.replace('KRW-', '');
      s.warningFlag = !!ev.warning || m.market_warning === 'CAUTION';
      s.cautionFlags = cautionFlags;
      this.markets.set(m.market, s);
    }
  }

  codes() { return [...this.markets.keys()]; }

  onTicker(t) {
    const s = this.markets.get(t.code);
    if (!s) return;
    s.price = t.price;
    s.changeRate = t.changeRate;
    s.high = t.high; s.low = t.low; s.open = t.open;
    s.vol24 = t.vol24;
    s.tickerWarning = t.warning && t.warning !== 'NONE';
    s.delisting = t.delisting || null;
    s.suspended = !!t.suspended;
    s.state = t.state;
    s.updatedAt = Date.now();
    // v1.0.9: ticker는 체결 집계에 쓰지 않는다 (실측: 같은 체결 중복 전송·약 절반 누락). 집계는 onTrade
  }

  // 공식 trade 스트림. 체결번호(sequential_id)로 중복 제거
  onTrade(t) {
    const s = this.markets.get(t.code);
    if (!s || !t.vol || t.streamType === 'SNAPSHOT') return;
    const seen = s.seqSeen || (s.seqSeen = new Set());
    if (t.seq != null) {
      // v1.9.1: 업비트는 서로 다른 체결에 같은 sequential_id를 쓰는 경우가 있음(실측 체결 21%·거래대금 23%).
      // 체결번호만으로 지우면 실제 체결이 빠지므로 체결번호+시각+가격+수량이 모두 같을 때만 중복(재전송)으로 판단.
      const key = t.seq + '|' + t.ts + '|' + t.price + '|' + t.vol;
      if (seen.has(key)) { s.dupTrades = (s.dupTrades || 0) + 1; return; }
      seen.add(key);
      if (seen.size > 3000) { const keep = [...seen].slice(-1500); s.seqSeen = new Set(keep); }
    }
    s.price = t.price;
    s.updatedAt = Date.now();
    const value = t.price * t.vol;
    const side = t.askBid === 'BID' ? 1 : -1; // BID = 매수 체결
    s.ticks.push([t.ts, value, side, t.price, t.vol]);
    const cutoff = t.ts - TICK_KEEP_MS;
    if (s.ticks.length > 50 && s.ticks[0][0] < cutoff) {
      let i = 0;
      while (i < s.ticks.length && s.ticks[i][0] < cutoff) i++;
      s.ticks.splice(0, i);
    }
    if (s.c1) mergeTick(s.c1, t.ts, t.price, t.vol, value, 60000);
    if (s.c5) mergeTick(s.c5, t.ts, t.price, t.vol, value, 300000);
    if (s.c15) mergeTick(s.c15, t.ts, t.price, t.vol, value, 900000);
  }

  onOrderbook(ob) {
    const s = this.markets.get(ob.code);
    if (s) { s.ob = ob; recordOrderbook(s, ob); }
  }

  // ---------- 실시간 체결 기반 자금 유입 통계 ----------
  // 기준 거래대금(분당): 앱이 20분 이상 체결을 모았으면 "5분 전까지의 수집 구간 평균",
  // 그 전에는 "24시간 거래대금 ÷ 1440"을 쓴다. 어떤 기준을 썼는지 baseline에 표시한다.
  tickStats(s, now = Date.now()) {
    const w = { v1: 0, v3: 0, v5: 0, v15: 0, base: 0, buy1: 0, sell1: 0, buy5: 0, sell5: 0, buyPrev: 0, sellPrev: 0, n5: 0 };
    let p1 = null, p5 = null, p15 = null;
    const firstTs = s.ticks.length ? s.ticks[0][0] : now;
    const covered = now - firstTs;
    for (const [ts, value, side, price] of s.ticks) {
      const age = now - ts;
      if (age <= 60000) { w.v1 += value; if (side > 0) w.buy1 += value; else w.sell1 += value; if (p1 === null) p1 = price; }
      if (age <= 180000) w.v3 += value;
      if (age <= 300000) { w.v5 += value; w.n5++; if (side > 0) w.buy5 += value; else w.sell5 += value; if (p5 === null) p5 = price; }
      else w.base += value;
      if (age > 60000 && age <= 360000) { if (side > 0) w.buyPrev += value; else w.sellPrev += value; }
      if (age <= 900000) { w.v15 += value; if (p15 === null) p15 = price; }
    }
    // 기준선 우선순위 (v1.1.0, 초기 20분 왜곡 개선):
    //  1) 1분봉 REST 데이터가 있으면 5~35분 전 1분봉 평균 거래대금
    //  2) 앱이 20분 이상 체결을 모았으면 수집 구간 평균
    //  3) 그 전에는 24시간 평균 (잠정값 — provisional=true, 신호·알림에 쓰지 않음)
    const useTicks = covered >= 20 * 60000;
    let basePerMin, baseline, provisional = false;
    if (s.c1 && s.c1.length >= 40) {
      const qs = s.c1.slice(-36, -6).map((c) => c.q);
      basePerMin = qs.reduce((a, b) => a + b, 0) / qs.length;
      baseline = '1분봉 기준선';
    } else if (useTicks) {
      basePerMin = w.base / ((covered - 300000) / 60000);
      baseline = '실시간 수집 평균';
    } else {
      basePerMin = (s.vol24 || 0) / 1440;
      baseline = `24시간 평균 (잠정, 기준선 수집 ${Math.floor(covered / 60000)}/20분)`;
      provisional = true;
    }
    const ratio = (v, m) => (basePerMin > 0 ? v / (basePerMin * m) : null);
    const st = (b, x) => (x > 0 ? (b / x) * 100 : (b > 0 ? 999 : null));
    const chg = (p) => (p && s.price ? (s.price / p - 1) * 100 : null);
    return {
      strength: st(w.buy5, w.sell5),
      strength1: st(w.buy1, w.sell1),
      strengthPrev: st(w.buyPrev, w.sellPrev),
      strengthSamples: w.n5,
      value1m: w.v1, value3m: w.v3, value5m: w.v5, value15m: w.v15,
      r1: ratio(w.v1, 1), r3: ratio(w.v3, 3), r5: ratio(w.v5, 5), r15: ratio(w.v15, 15),
      baseline, provisional,
      change1m: chg(p1), change5m: chg(p5), change10m: chg(p15) /* 15분 이내 첫 체결 대비 */, change15m: chg(p15),
      covered,
    };
  }

  // 자금 유입 점수 (0~100): "이미 오른 종목"이 아니라 "새로 돈이 들어오는 종목"을 앞에 세우기 위한 순위 지표
  // 상승 확률이 아니며, 정밀 분석 대상 선정과 순위 표시에만 쓴다.
  inflow(s, st = this.tickStats(s)) {
    const parts = {};
    const flags = [];
    const c24 = (s.changeRate || 0) * 100;
    parts.surge5 = st.r5 ? clamp01((st.r5 - 1) / 3) * 35 : 0;              // 5분 거래대금 급증
    const accel = st.r1 && st.r5 ? st.r1 / Math.max(st.r5, 0.1) : 0;         // 1분이 5분보다 강하면 가속
    parts.accel = clamp01((accel - 1) / 1.5) * 10 + (st.r3 ? clamp01((st.r3 - 1) / 3) * 5 : 0);
    parts.value15 = st.r15 ? clamp01((st.r15 - 1) / 2) * 15 : 0;             // 15분 거래대금 증가
    const sDelta = st.strength1 != null && st.strengthPrev != null ? Math.min(st.strength1, 400) - Math.min(st.strengthPrev, 400) : 0;
    parts.strengthJump = st.strengthSamples >= 15 ? clamp01(sDelta / 100) * 15 : 0; // 체결 강도 급변
    // 가격 상승 전 거래량 증가: 거래대금은 2배 이상인데 5분 가격 변화는 ±1.5% 이내, 24시간 상승률 10% 미만
    const early = st.r5 >= 2 && st.change5m != null && Math.abs(st.change5m) < 1.5 && c24 < 10;
    parts.early = early ? 20 : 0;
    if (early) flags.push('가격 상승 전 거래량 증가');
    if (st.r1 >= 4) flags.push(`1분 거래대금 ${st.r1.toFixed(1)}배`);
    if (st.r3 >= 3) flags.push(`3분 거래대금 ${st.r3.toFixed(1)}배`);
    if (st.r5 >= 2.5) flags.push(`5분 거래대금 ${st.r5.toFixed(1)}배`);
    if (sDelta >= 60) flags.push(`체결 강도 급상승 (+${sDelta.toFixed(0)}%p)`);
    let penalty = 0;
    if (c24 >= 15) { penalty += 20; flags.push('이미 24시간 15% 이상 상승'); }
    if (st.change15m != null && st.change15m >= 5) { penalty += 15; flags.push('15분 내 5% 이상 상승 — 추격 구간'); }
    let score = Object.values(parts).reduce((a, b) => a + b, 0) - penalty;
    if (st.value5m < 30000000) score *= 0.3; // 5분 거래대금 3천만 원 미만은 신뢰도 낮음
    if (st.provisional) flags.push('기준선 잠정 (24시간 평균) — 신호·알림 제외');
    return { score: Math.max(0, Math.round(score)), parts, flags, early: early && !st.provisional, penalty, sDelta, st, provisional: st.provisional };
  }

  isExcluded(s, settings) {
    const user = (settings.excludeList || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
    const reasons = [];
    if (user.includes(s.code) || user.includes(s.symbol)) reasons.push('사용자 제외 목록');
    if (STABLES.has(s.symbol)) reasons.push('스테이블코인 (가격 변동이 거의 없어 단타 대상 아님)');
    if (s.warningFlag || s.tickerWarning) reasons.push('투자유의 종목');
    if (s.delisting) reasons.push(`거래지원 종료 예정 (${s.delisting.year}-${String(s.delisting.month).padStart(2, '0')}-${String(s.delisting.day).padStart(2, '0')})`);
    if (s.suspended) reasons.push('거래 정지');
    if (s.state && s.state !== 'ACTIVE') reasons.push('거래 불가 상태');
    if (s.vol24 && s.vol24 < settings.minVolume24h) reasons.push('유동성 부족 (24시간 거래대금 기준 미달)');
    return reasons;
  }

  // 1단계 예비 점수: 정밀 분석 대상을 고르기 위한 순위 (자금 유입 중심)
  preScore(s, settings) {
    if (!s.price || this.isExcluded(s, settings).length) return -1;
    const inf = this.inflow(s);
    s.inflowNow = inf;
    return inf.score + Math.log10(Math.max(s.vol24, 1)) * 0.5;
  }

  // 전체 종목 자금 유입 순위
  inflowRanking() {
    const settings = this.getSettings();
    return [...this.markets.values()]
      .filter((s) => s.price && !this.isExcluded(s, settings).length)
      .map((s) => { s.inflowNow = this.inflow(s); return { s, inf: s.inflowNow }; })
      .sort((a, b) => b.inf.score - a.inf.score);
  }

  // 정밀 분석 대상 선정. 분봉 요청이 쌓이지 않도록 기존 대상은 상위 25위 안이면 유지하고,
  // 한 번에 새로 들이는 종목은 최대 2개로 제한한다 (첫 선정 제외).
  pickDeepSet(n, extra = [], maxAdd = 2) {
    const settings = this.getSettings();
    const ranked = [...this.markets.values()]
      .map((s) => ({ s, p: this.preScore(s, settings) }))
      .filter((x) => x.p >= 0 && x.s.code !== BTC)
      .sort((a, b) => b.p - a.p)
      .map((x) => x.s.code);
    const top25 = new Set(ranked.slice(0, Math.max(25, n + 15))); // 분석 대상 유지 범위 (대상 수가 늘면 함께 늘림)
    const fixed = [BTC, ...extra.filter((c) => this.markets.has(c) && c !== BTC)];
    const prevOthers = this.deepSet.filter((c) => !fixed.includes(c));
    const keep = prevOthers.filter((c) => top25.has(c));
    // 한 번도 채워진 적 없는 빈 자리는 바로 채우고, 기존 종목 교체는 maxAdd개로 제한
    const freeSlots = Math.max(0, n - prevOthers.length);
    const limit = freeSlots + maxAdd;
    let added = 0;
    const out = [...new Set([...fixed, ...keep])];
    for (const c of ranked) {
      if (out.length >= n + fixed.length) break;
      if (out.includes(c)) continue;
      if (added >= limit) break;
      out.push(c); added++;
    }
    this.deepSet = out;
    return this.deepSet;
  }

  // 분봉이 없거나 오래된 종목을 대기열에 넣는다 (대상에서 빠지면 차례가 와도 취소)
  scheduleCandles(onLoaded) {
    const inSet = (code) => () => this.deepSet.includes(code);
    this.deepSet.forEach((code, rank) => {
      const s = this.markets.get(code);
      if (!s) return;
      const stale = Date.now() - s.loadedAt > CANDLE_REFRESH_MS;
      const pri = 3 + rank * 3; // 순위 높은 종목부터 1·5·15분봉을 연달아 받아 먼저 분석 완료
      const job = (unit, key, p) => {
        if (this.loading.has(code + ':' + unit)) return;
        this.loading.add(code + ':' + unit);
        fetchMinuteCandles(code, unit, 200, null, p, inSet(code))
          .then((c) => { s[key] = c; if (unit === 1) s.loadedAt = Date.now(); onLoaded(code); })
          .catch(() => {})
          .finally(() => this.loading.delete(code + ':' + unit));
      };
      if (!s.c1 || stale) job(1, 'c1', pri);
      if (!s.c5 || stale) job(5, 'c5', pri + 1);
      if (!s.c15 || stale) job(15, 'c15', pri + 2);
    });
  }

  analyzeBtc() {
    const s = this.markets.get(BTC);
    if (!s || !s.c1) { this.btc = { direction: 'unknown', detail: '비트코인 분봉 수집 중' }; return; }
    const base5 = s.c5 && s.c5.length >= 60 ? s.c5 : aggregate(s.c1, 5);
    const f5 = analyzeFrame(base5);
    const c1 = s.c1;
    const hourAgo = c1.length > 60 ? c1[c1.length - 61].c : c1[0].c;
    const ch1h = (s.price / hourAgo - 1) * 100;
    let direction = 'flat';
    const up = f5.ma20 && s.price > f5.ma20 && f5.ma20Prev && f5.ma20 >= f5.ma20Prev;
    const down = (f5.ma20 && s.price < f5.ma20 && f5.ma20Prev && f5.ma20 < f5.ma20Prev) || ch1h < -1.5;
    if (up) direction = 'up';
    if (down) direction = 'down';
    if (ch1h < -3) direction = 'crash';
    const label = { up: '상승', flat: '보합', down: '하락', crash: '급락' }[direction];
    const c5ago = c1.length > 5 ? c1[c1.length - 6].c : c1[0].c;
    const ch5m = (s.price / c5ago - 1) * 100;
    const block = direction === 'crash' || ch5m <= -1;
    this.btc = { direction, ch1h, ch5m, block, label, detail: `BTC 1시간 ${ch1h >= 0 ? '+' : ''}${ch1h.toFixed(2)}% · 5분 ${ch5m >= 0 ? '+' : ''}${ch5m.toFixed(2)}% · 5분봉 MA20 ${s.price > (f5.ma20 || 0) ? '위' : '아래'}` };
  }

  // ---------- 2단계 정밀 분석 ----------
  analyze(code, ctx) {
    const settings = this.getSettings();
    const s = this.markets.get(code);
    if (!s || !s.c1 || !s.price) return null;
    const c1 = s.c1;
    const c3 = aggregate(c1, 3);
    const c5 = s.c5 && s.c5.length >= 30 ? s.c5 : aggregate(c1, 5);
    const c15 = aggregate(c5, 15);
    const f1 = analyzeFrame(c1), f3 = analyzeFrame(c3), f5 = analyzeFrame(c5), f15 = analyzeFrame(c15);
    const vw = vwap(c5);
    const srBase = c5.slice(0, -3);
    const sr = supportResistance(srBase.length > 20 ? srBase : c5);
    const st = this.tickStats(s);
    const price = s.price;
    const comp = {};
    const notes = [];
    const risks = [];

    // 1. 거래량 증가
    const vols = c1.map((c) => c.v);
    const recent5 = avg(vols.slice(-5));
    const prev30 = avg(vols.slice(-35, -5));
    const volRatio = prev30 > 0 ? recent5 / prev30 : null;
    // 캔들(5분/30분) 비율과 실시간 1·3·5분 거래대금 배수 중 가장 강한 값을 쓴다
    const inf = this.inflow(s, st);
    const multi = Math.max(volRatio || 0, st.r3 || 0, (st.r1 || 0) * 0.75, st.r5 || 0);
    comp.volume = clamp01((multi - 1) / 2) * 15;

    // 2. 거래대금 증가
    const qs = c1.map((c) => c.q);
    const q15 = sum(qs.slice(-15));
    const q60avg = sum(qs.slice(-75, -15)) / 4;
    const valueRatio = q60avg > 0 ? q15 / q60avg : null;
    const q5 = sum(qs.slice(-5)), q5prev = sum(qs.slice(-35, -5)) / 6;
    const value5Ratio = q5prev > 0 ? q5 / q5prev : null;
    comp.value = valueRatio ? clamp01((valueRatio - 1) / 1.5) * 10 : 0;

    // 3. 상승 추세 (5분봉)
    let tr = 0;
    if (f5.ma20 && price > f5.ma20) tr += 5;
    if (f5.ma20 && f5.ma60 && f5.ma20 > f5.ma60) tr += 5;
    if (f5.ma20 && f5.ma20Prev && f5.ma20 > f5.ma20Prev) tr += 3;
    if (f5.macdHist !== null && f5.macdHist > 0) tr += 2;
    comp.trend = tr;

    // 4. 매수 체결 강도
    const strengthReady = st.strengthSamples >= 20;
    comp.strength = strengthReady && st.strength ? clamp01((st.strength - 100) / 100) * 15 : 0;

    // 5. 저항선 돌파
    const recentHighBefore = Math.max(...c5.slice(-40, -3).map((c) => c.h));
    const brokenLevel = [...sr.supports].find((l) => l.price <= price && (price / l.price - 1) * 100 <= 1.5 && l.touches >= 1 && l.price >= recentHighBefore * 0.995);
    const lastVolRatio = prev30 > 0 ? vols[vols.length - 1] / prev30 : 0;
    const nearRes = sr.resistances[0];
    let breakoutLevel = null;
    if (brokenLevel && lastVolRatio >= 1.5) { comp.breakout = 10; breakoutLevel = brokenLevel.price; }
    else if (nearRes && (nearRes.price / price - 1) * 100 <= 0.3) comp.breakout = 4;
    else comp.breakout = 0;

    // 6. 눌림목 반등
    let pb = 0;
    let pullbackBase = null;
    const uptrend = f5.ma20 && f5.ma60 && f5.ma20 > f5.ma60;
    if (uptrend) {
      const low10 = Math.min(...c1.slice(-10).map((c) => c.l));
      const bases = [f5.ma20, vw.value].filter(Boolean);
      const touched = bases.find((b) => Math.abs(low10 / b - 1) * 100 <= 0.5);
      const lastBar = c1[c1.length - 1];
      const r1 = rsi(c1.map((c) => c.c));
      const rNow = r1[r1.length - 1], rPrev = r1[r1.length - 3];
      if (touched) {
        pullbackBase = touched;
        pb += 5;
        if (lastBar.c > lastBar.o) pb += 2;
        if (rPrev !== null && rNow !== null && rPrev < 45 && rNow >= 45) pb += 3;
      }
    }
    comp.pullback = pb;

    // 7. 호가 유동성
    let liq = 0;
    let spreadPct = null, askDepth = null;
    const obFresh = s.ob && s.ob.units.length && Date.now() - s.ob.ts < 60000;
    if (obFresh) {
      const u0 = s.ob.units[0];
      spreadPct = ((u0.ap - u0.bp) / u0.bp) * 100;
      askDepth = s.ob.units.slice(0, 5).reduce((a, u) => a + u.ap * u.as, 0);
      if (spreadPct <= 0.1) liq += 5; else if (spreadPct <= 0.2) liq += 3;
      if (askDepth >= settings.firstEntry * 3) liq += 5; else if (askDepth >= settings.firstEntry) liq += 2;
    }
    comp.liquidity = liq;

    // 호가창 기반 예상 슬리피지: 1차 진입 금액을 시장가로 매수할 때 매도 호가를 따라 체결되는 평균가
    let slipEst = null;
    if (obFresh) {
      let need = settings.firstEntry, spent = 0, qty = 0;
      for (const u of s.ob.units) {
        const avail = u.ap * u.as;
        const take = Math.min(need, avail);
        spent += take; qty += take / u.ap; need -= take;
        if (need <= 0) break;
      }
      const mid = (s.ob.units[0].ap + s.ob.units[0].bp) / 2;
      slipEst = need > 0 ? null : ((spent / qty) / mid - 1) * 100;
      if (need > 0) notes.push('호가 15단계 안에서 1차 진입 금액을 다 채울 수 없음 — 유동성 부족');
    }
    const effSlip = Math.max(settings.slippagePct, slipEst ?? 0);

    // ---------- 매매 계획 ----------
    let setup = 'momentum';
    let entryLow, entryHigh;
    if (breakoutLevel) {
      setup = 'breakout';
      entryLow = breakoutLevel; entryHigh = breakoutLevel * 1.004;
    } else if (pullbackBase && pb >= 5) {
      setup = 'pullback';
      entryLow = pullbackBase * 0.999; entryHigh = pullbackBase * 1.004;
    } else {
      entryLow = price * 0.996; entryHigh = price * 1.001;
    }
    const entry = (entryLow + entryHigh) / 2;
    const cost = roundTripCost({ ...settings, slippagePct: effSlip });
    if (slipEst != null && slipEst > settings.slippagePct) notes.push(`예상 슬리피지 ${slipEst.toFixed(3)}% — 설정값(${settings.slippagePct}%)보다 커서 손익 계산에 반영`);
    const stop = entry * (1 - settings.slPct / 100);
    const tp1 = entry * (1 + settings.tp1Pct / 100);
    const tp2 = entry * (1 + settings.tp2Pct / 100);
    const resAbove = sr.resistances.find((l) => l.price > entryHigh);
    const target = resAbove && resAbove.price < tp1 ? resAbove.price : tp1;
    const netLossPct = settings.slPct / 100 + cost;
    // 손익비 두 가지: tp1 전량 익절 기준(엄격) / 분할 익절 계획 기준(1차 비율은 1차 익절가, 나머지는 2차 익절가)
    const netGainTp1 = (target / entry - 1) - cost;
    const ratio1 = settings.paperTp1SellRatio / 100;
    const target2 = resAbove && resAbove.price < tp2 ? Math.min(resAbove.price, tp2) : tp2;
    const netGainPlan = ratio1 * (target / entry - 1) + (1 - ratio1) * (target2 / entry - 1) - cost;
    const rrTp1 = netGainTp1 > 0 ? netGainTp1 / netLossPct : 0;
    const rrPlan = netGainPlan > 0 ? netGainPlan / netLossPct : 0;
    const rr = settings.rrMode === 'plan' ? rrPlan : rrTp1;
    const netGainPct = settings.rrMode === 'plan' ? netGainPlan : netGainTp1;
    void netGainPct;
    comp.rr = clamp01((rr - 1) / 1.5) * 15;
    if (resAbove && resAbove.price < tp1) notes.push(`1차 익절가 아래 저항선 ${fmtP(resAbove.price)} — 손익비를 저항선 기준으로 계산`);

    // 자금 배분
    const todayPnl = ctx ? ctx.todayPnl : 0;
    const sizeMult = ctx && ctx.sizeMultiplier != null ? ctx.sizeMultiplier : 1;
    const maxLoss = dailyMaxLoss(settings);
    const remainingLoss = Math.max(0, maxLoss + Math.min(0, todayPnl));
    const riskBudget = remainingLoss * settings.riskPerTradePct / 100;
    const size = Math.max(0, Math.min(settings.firstEntry, riskBudget / netLossPct) * sizeMult);
    const weight = (size / settings.capital) * 100;
    const profit1 = size * ((settings.tp1Pct / 100) - cost);
    void value5Ratio;
    const profit2 = size * ((settings.tp2Pct / 100) - cost);
    const loss = size * netLossPct;
    const paperSize = Math.min(settings.paperOrderAmount, settings.paperCapital) * sizeMult;

    // ---------- 위험 판정 ----------
    const change24 = s.changeRate * 100;
    if (s.cautionFlags && s.cautionFlags.length) risks.push('업비트 주의 지정: ' + s.cautionFlags.map(cautionLabel).join(', '));
    if (change24 >= settings.overheat24hPct) risks.push(`24시간 ${change24.toFixed(1)}% 급등 — 급락 위험`);
    if (st.change15m !== null && st.change15m >= settings.overheat15mPct) risks.push(`15분 ${st.change15m.toFixed(1)}% 급등 — 고점 추격 위험`);
    if (f5.rsi !== null && f5.rsi >= 80) risks.push(`5분봉 RSI ${f5.rsi.toFixed(0)} 과매수`);
    const high1h = Math.max(...c1.slice(-60).map((c) => c.h));
    const low1h = Math.min(...c1.slice(-60).map((c) => c.l));
    if ((high1h / low1h - 1) * 100 >= 12 && (price / high1h - 1) * 100 <= -5) risks.push('1시간 내 급등 후 고점 대비 5% 이상 하락 — 급락 진행 가능성');
    if (spreadPct !== null && spreadPct > settings.maxSpreadPct) risks.push(`호가 차이 ${spreadPct.toFixed(2)}% — 체결 비용 과다`);

    // 비트코인 방향성 감점
    let btcPenalty = 0;
    if (code !== BTC) {
      if (this.btc.direction === 'down') btcPenalty = 5;
      if (this.btc.direction === 'crash') { btcPenalty = 10; risks.push('비트코인 1시간 -3% 이상 급락 — 시장 전체 위험'); }
    }

    // ---------- 실시간 전략 판정 (백테스트와 같은 규칙, 마감된 봉 기준) ----------
    const flow = flowMetrics(s);
    const btcS = this.markets.get(BTC);
    const liveFired = [];
    let regime = 'side';
    const evalTf = (candles, btcC, tf) => {
      if (!candles || candles.length <= START + 1) return;
      const r = liveSignals(candles, btcC);
      if (tf === 5) regime = r.regime;
      for (const k of r.fired) {
        if (k === 'patternB' && tf !== 15) continue;
        if (k === 'patternC' && tf !== 5) continue;
        liveFired.push({ k, tf, t: r.t, regime: r.regime, volMult: r.volMult });
      }
    };
    evalTf(s.c5, btcS && btcS.c5, 5);
    evalTf(s.c15, btcS && btcS.c15, 15);
    // PATTERN A: 실시간 체결·호가 기반 (초기 가설 수치)
    const aOk = st.r1 >= 3 && flow.buy60 != null && flow.buy60 >= 65 && st.change5m != null && st.change5m >= 0.5 && st.change5m <= 3 && flow.orderbookFresh;
    if (aOk && !flow.filters.length) liveFired.push({ k: 'patternA', tf: 0, t: Math.floor(Date.now() / 60000) * 60000, regime, volMult: st.r1 });
    if (flow.filters.length) for (const f of flow.filters) notes.push('필터: ' + f);
    // 패턴 B·C의 실시간 필터 (과거 데이터에는 없는 정보라 백테스트에는 적용되지 않음)
    for (let k = liveFired.length - 1; k >= 0; k--) {
      if ((liveFired[k].k === 'patternB' || liveFired[k].k === 'patternC') && flow.filters.length) liveFired.splice(k, 1);
    }
    const btcCh15 = btcS && btcS.inflowNow ? btcS.inflowNow.st.change15m : null;
    const relStrength = st.change15m != null && btcCh15 != null ? st.change15m - btcCh15 : null;

    const raw = Object.values(comp).reduce((a, b) => a + b, 0);
    const score = Math.max(0, Math.round(raw - btcPenalty));

    // ---------- 항목별 감점 사유 (v1.1.0) ----------
    const trendMiss = [];
    if (!(f5.ma20 && price > f5.ma20)) trendMiss.push('현재가 < MA20');
    if (!(f5.ma20 && f5.ma60 && f5.ma20 > f5.ma60)) trendMiss.push('MA20 < MA60');
    if (!(f5.ma20 && f5.ma20Prev && f5.ma20 > f5.ma20Prev)) trendMiss.push('MA20 하락');
    if (!(f5.macdHist !== null && f5.macdHist > 0)) trendMiss.push('MACD 음수');
    const compDetail = {
      volume: `최대 거래 배수 ${multi.toFixed(2)}배 (3배 이상 만점)${st.provisional ? ' · 기준선 잠정' : ''}`,
      value: valueRatio ? `15분 거래대금 ${valueRatio.toFixed(2)}배 (2.5배 이상 만점)` : '거래대금 데이터 부족',
      trend: trendMiss.length ? '감점: ' + trendMiss.join(', ') : '만점',
      strength: strengthReady && st.strength ? `체결 강도 ${Math.min(st.strength, 999).toFixed(0)}% (200% 이상 만점)` : '체결 수집 중 (20건 미만) — 0점',
      breakout: breakoutLevel ? `저항선 ${fmtP(breakoutLevel)} 돌파` : nearRes ? `돌파 없음 · 저항선까지 ${((nearRes.price / price - 1) * 100).toFixed(2)}%` : '돌파 없음',
      pullback: !uptrend ? '상승 추세(MA20>MA60) 아님 — 0점' : pullbackBase ? `MA20/VWAP 터치 · 양봉·RSI 조건 ${pb}/10` : 'MA20/VWAP 0.5% 이내 터치 없음',
      liquidity: obFresh ? `호가 차이 ${spreadPct.toFixed(3)}% · 매도 5호가 ${Math.round(askDepth / 10000).toLocaleString('ko-KR')}만원` : '호가 미수신 — 0점',
      rr: `순손익비 ${rr.toFixed(2)} (2.5 이상 만점) · 기준: ${settings.rrMode === 'plan' ? '분할 익절 계획' : '1차 익절 전량'}${resAbove && resAbove.price < tp1 ? ' · 1차 익절가 아래 저항선' : ''}`,
    };

    // ---------- 상태 ----------
    let status = 'watch';
    const reasons = [];
    const exclusion = this.isExcluded(s, settings);
    const inRange = price <= entryHigh * 1.002 && price >= entryLow * 0.99;
    // 고점 추격 방지: VWAP보다 3% 이상 위, 또는 5분 3% 이상 상승 중이면 매매 후보에서 제외
    const chase = (vw.value && (price / vw.value - 1) * 100 > 3) || (st.change5m != null && st.change5m > 3);
    // 신호 차단: 연결 오류·오래된 시세·비트코인 급락
    const feedBad = ctx && ctx.feedOk === false;
    const entryAge = settings.entryMaxAgeSec * 1000;
    const staleCoin = !s.updatedAt || Date.now() - s.updatedAt > entryAge;
    const btcBlock = code !== BTC && this.btc.block;
    const blocked = feedBad || staleCoin || btcBlock;
    // ---------- 차단 진단 (v1.2.2): 세부 항목별 측정값 vs 기준값 — 판정 로직은 위와 동일, 표시만 ----------
    const ageSec = s.updatedAt ? (Date.now() - s.updatedAt) / 1000 : null;
    const f2 = (v, d = 2) => (v == null || !Number.isFinite(v) ? '-' : (v >= 0 ? '+' : '') + v.toFixed(d));
    const amp1h = (high1h / low1h - 1) * 100, fromHigh1h = (price / high1h - 1) * 100;
    const diag = [
      { group: '위험·제외', label: '투자유의 지정', value: (s.warningFlag || s.tickerWarning) ? '지정됨' : '아님', limit: '지정 시 차단', pass: !(s.warningFlag || s.tickerWarning) },
      { group: '위험·제외', label: '업비트 주의 지정', value: s.cautionFlags && s.cautionFlags.length ? s.cautionFlags.map(cautionLabel).join(', ') : '없음', limit: '있으면 차단', pass: !(s.cautionFlags && s.cautionFlags.length) },
      { group: '위험·제외', label: '거래지원 종료·거래 정지', value: s.delisting ? '종료 예정' : s.suspended ? '정지' : '해당 없음', limit: '해당 시 차단', pass: !s.delisting && !s.suspended },
      { group: '위험·제외', label: '24시간 거래대금', value: `${Math.round((s.vol24 || 0) / 1e8).toLocaleString('ko-KR')}억`, limit: `${Math.round(settings.minVolume24h / 1e8).toLocaleString('ko-KR')}억 이상`, pass: !(s.vol24 && s.vol24 < settings.minVolume24h) },
      { group: '위험·제외', label: '24시간 상승률', value: `${f2(change24, 1)}%`, limit: `+${settings.overheat24hPct}% 미만`, pass: change24 < settings.overheat24hPct },
      { group: '위험·제외', label: '15분 상승률', value: `${f2(st.change15m, 1)}%`, limit: `+${settings.overheat15mPct}% 미만`, pass: !(st.change15m !== null && st.change15m >= settings.overheat15mPct) },
      { group: '위험·제외', label: '5분봉 RSI', value: f5.rsi == null ? '-' : f5.rsi.toFixed(0), limit: '80 미만', pass: !(f5.rsi !== null && f5.rsi >= 80) },
      { group: '위험·제외', label: '1시간 급등 후 급락', value: `진폭 ${amp1h.toFixed(1)}% · 고점 대비 ${f2(fromHigh1h, 1)}%`, limit: '진폭 12% 이상 + 고점 대비 -5% 이하면 차단', pass: !(amp1h >= 12 && fromHigh1h <= -5) },
      { group: '위험·제외', label: '호가 차이', value: spreadPct == null ? '호가 미수신' : `${spreadPct.toFixed(3)}%`, limit: `${settings.maxSpreadPct}% 이하`, pass: !(spreadPct !== null && spreadPct > settings.maxSpreadPct) },
      { group: '위험·제외', label: '사용자 제외·스테이블코인', value: exclusion.filter((r) => r.startsWith('사용자') || r.startsWith('스테이블')).join(', ') || '해당 없음', limit: '해당 시 제외', pass: !exclusion.some((r) => r.startsWith('사용자') || r.startsWith('스테이블')) },
      { group: '시세 정상', label: '실시간 연결', value: feedBad ? '끊김/지연' : '정상', limit: '정상', pass: !feedBad },
      { group: '시세 정상', label: '이 종목 마지막 체결 후 경과', value: ageSec == null ? '체결 없음' : `${ageSec.toFixed(1)}초`, limit: `${settings.entryMaxAgeSec}초 이내`, pass: !staleCoin },
      { group: '시세 정상', label: 'BTC 5분 변화', value: `${f2(this.btc.ch5m)}%`, limit: '-1.00% 초과 (이하면 신규 진입 차단)', pass: !(this.btc.ch5m <= -1) || code === BTC },
      { group: '시세 정상', label: 'BTC 1시간 변화', value: `${f2(this.btc.ch1h)}%`, limit: '-3.00% 초과 (이하면 급락)', pass: this.btc.direction !== 'crash' || code === BTC },
      { group: '당일 매매', label: '모의계좌 오늘 손익 (매매 중단 기준)', value: ctx && ctx.todayPnl != null ? `${Math.round(ctx.todayPnl).toLocaleString('ko-KR')}원` : '-', limit: ctx && ctx.halted ? `중단: ${ctx.haltReason || ''}` : `운용 원금의 -${settings.haltAtPct}% 도달 전`, pass: !(ctx && ctx.halted) },
    ];
    if (feedBad) reasons.push('API 연결 오류 또는 시세 지연 — 매매 신호 차단');
    else if (staleCoin) reasons.push(`최근 ${settings.entryMaxAgeSec}초간 체결 없음 (신규 진입용 시세 신선도 기준) — 신호 차단`);
    if (btcBlock) reasons.push(`비트코인 급락 (5분 ${fmtSigned(this.btc.ch5m)}%) — 신규 진입 차단`);
    if (chase) reasons.push('고점 추격 구간 (VWAP +3% 초과 또는 5분 +3% 초과) — 추격 매수 금지');
    if (exclusion.length || risks.length) status = 'risk';
    else if (blocked) status = 'watch';
    else if (ctx && ctx.halted) { status = 'watch'; reasons.push('당일 매매 종료 상태 — ' + ctx.haltReason); }
    else if (score >= settings.candidateScore && rr >= settings.minRR && inRange && !chase) status = 'candidate';
    else if (score >= settings.waitScore) {
      status = 'wait';
      if (!inRange && price > entryHigh) reasons.push('현재가가 진입 범위보다 높음 — 추격 매수 금지, 되돌림 대기');
      if (rr < settings.minRR) reasons.push(`손익비 ${rr.toFixed(2)} — 최소 기준 ${settings.minRR} 미달`);
    }

    // 매매 후보 조건 점검표 (관망 사유를 구체적으로 표시)
    const checks = [
      { key: 'safe', label: '위험·제외 종목 아님', pass: !(exclusion.length || risks.length), detail: [...exclusion, ...risks].join(' · ') + (diag.some((d) => d.group === '위험·제외' && !d.pass) ? ' — ' + diag.filter((d) => d.group === '위험·제외' && !d.pass).map((d) => `${d.label} ${d.value} (기준 ${d.limit})`).join(' · ') : '') },
      { key: 'feed', label: `시세 정상 (연결·최근 ${settings.entryMaxAgeSec}초 체결·BTC 급락 아님)`, pass: !blocked, detail: diag.filter((d) => d.group === '시세 정상' && !d.pass).map((d) => `${d.label} ${d.value} (기준 ${d.limit})`).join(' · ') },
      { key: 'halt', label: '당일 매매 종료 아님', pass: !(ctx && ctx.halted), detail: ctx && ctx.halted ? ctx.haltReason : '' },
      { key: 'score', label: `종합 점수 ${settings.candidateScore}점 이상`, pass: score >= settings.candidateScore, detail: `현재 ${score}점` },
      { key: 'rr', label: `순손익비 ${settings.minRR} 이상`, pass: rr >= settings.minRR, detail: `현재 ${rr.toFixed(2)} (1차 익절 전량 ${rrTp1.toFixed(2)} / 분할 계획 ${rrPlan.toFixed(2)})` },
      { key: 'range', label: '현재가가 진입 범위 안', pass: inRange, detail: `범위 ${fmtP(entryLow)}~${fmtP(entryHigh)} · 현재 ${fmtP(price)}` },
      { key: 'chase', label: '고점 추격 구간 아님', pass: !chase, detail: chase ? 'VWAP +3% 초과 또는 5분 +3% 초과' : '' },
    ];

    // 근거 문장
    if (volRatio) reasons.push(`1분 거래량 ${volRatio.toFixed(1)}배 (최근 5분/이전 30분)`);
    if (strengthReady && st.strength) reasons.push(`체결 강도 ${Math.min(st.strength, 999).toFixed(0)}%`);
    else reasons.push('체결 강도 수집 중 (실시간 체결 20건 미만)');
    if (setup === 'breakout') reasons.push(`저항선 ${fmtP(breakoutLevel)} 돌파`);
    if (setup === 'pullback') reasons.push(`MA20/VWAP ${fmtP(pullbackBase)} 부근 눌림 후 반등`);
    if (tr >= 10) reasons.push('5분봉 상승 정배열');
    else if (tr <= 3) reasons.push('5분봉 추세 약함');
    if (!obFresh) reasons.push('호가 데이터 수집 전 — 유동성 0점 처리');
    if (btcPenalty) reasons.push(`비트코인 ${this.btc.label} — ${btcPenalty}점 감점`);
    if (sizeMult < 1) reasons.push(`일일 손실 단계 — 진입 비중 ${Math.round(sizeMult * 100)}%로 축소`);

    // ================= v1.2.0 전략별 독립 평가 (주 판정) =================
    const legacy = { score, raw, comp, compDetail, status, setup, rr, checks: checks.map((c) => ({ ...c })), plan: { entryLow, entryHigh, entry, rr } };
    const n5 = c5.length;
    let retrace = null, pullbackVolDry = false, reboundVolUp = false;
    if (n5 > 45) {
      let ih = -1, H = -Infinity;
      for (let j = n5 - 21; j <= n5 - 2; j++) if (c5[j].h > H) { H = c5[j].h; ih = j; }
      let iL = -1, L0 = Infinity;
      for (let j = Math.max(0, ih - 20); j < ih; j++) if (c5[j].l < L0) { L0 = c5[j].l; iL = j; }
      if (ih > 0 && iL >= 0 && (H - L0) / L0 >= 0.03) {
        let pl = Infinity; for (let j = ih + 1; j < n5; j++) pl = Math.min(pl, c5[j].l);
        if (Number.isFinite(pl)) retrace = (H - pl) / (H - L0);
        const vImp = avg(c5.slice(iL, ih + 1).map((c) => c.v));
        const pbBars = c5.slice(ih + 1, n5 - 1);
        const vPb = pbBars.length ? avg(pbBars.map((c) => c.v)) : null;
        pullbackVolDry = vPb != null && vPb < vImp;
        const lastC = c5[n5 - 1];
        reboundVolUp = vPb != null && lastC.v > vPb && lastC.c > lastC.o;
      }
    }
    // 막 돌파한 저항선: 현재가 0~1.5% 아래, 직전 고점 부근 (신뢰도 등급 포함)
    const brokenLvl = sr.supports.find((l) => l.price <= price && (price / l.price - 1) * 100 <= 1.5 && l.price >= recentHighBefore * 0.995);
    const nearResLvl = sr.resistances.find((l) => (l.price / price - 1) * 100 <= 0.3);
    const r1s = rsi(c1.map((c) => c.c));
    const feat = {
      price, change24, change5m: st.change5m, change15m: st.change15m, chase, btcPenalty, cost,
      resistances: sr.resistances, brokenLevel: brokenLvl ? { price: brokenLvl.price, grade: brokenLvl.grade } : null, nearRes: nearResLvl ? { price: nearResLvl.price, grade: nearResLvl.grade } : null,
      lastVolRatio, volMulti: multi, valueRatio, strength: strengthReady ? st.strength : null,
      aboveMa20: !!(f5.ma20 && price > f5.ma20), aboveMa60: !!(f5.ma60 && price > f5.ma60), ma20Rising: !!(f5.ma20 && f5.ma20Prev && f5.ma20 > f5.ma20Prev), ma20AboveMa60: !!(f5.ma20 && f5.ma60 && f5.ma20 > f5.ma60),
      liq, liqText: compDetail.liquidity, retrace, supportTouch: pullbackBase, pullbackVolDry, reboundVolUp,
      lastBullish: c1[c1.length - 1].c > c1[c1.length - 1].o, rsiCross45: r1s[r1s.length - 3] != null && r1s[r1s.length - 3] < 45 && r1s[r1s.length - 1] >= 45,
      inflowScore: inf.score, provisional: !!st.provisional, buy60: flow.buy60, sDelta: inf.sDelta,
    };
    const ev = evaluateSetups(feat, settings);
    const best = ev.best;
    // 손익비 실패 원인 분해 (기존 방식 기준): 저항선 상한 / 호가 슬리피지 / 계획 자체
    const costDefault = roundTripCost(settings);
    const rrNoCapDefault = planRR(entry, settings, costDefault, []).rr;
    const rrCapDefault = planRR(entry, settings, costDefault, resAbove ? [resAbove.price] : []).rr;
    const rrDiag = { noCap: rrNoCapDefault, capDefaultCost: rrCapDefault, actual: rr, reason: rr >= settings.minRR ? 'pass' : rrNoCapDefault < settings.minRR ? 'base' : rrCapDefault < settings.minRR ? 'cap' : 'slip' };

    // ---------- 손실 방지 판단 (v1.3.0): 국면 · 매수세 약화 · 시장가 추격 ----------
    const last15 = c1.slice(-15);
    const high15 = Math.max(...last15.map((c) => c.h)), low15 = Math.min(...last15.map((c) => c.l));
    const v3 = avg(c1.slice(-3).map((c) => c.v)), v10 = avg(c1.slice(-13, -3).map((c) => c.v));
    const closes1 = c1.map((c) => c.c);
    const ma20_1 = closes1.length >= 21 ? avg(closes1.slice(-20)) : null, ma20_1p = closes1.length >= 22 ? avg(closes1.slice(-21, -1)) : null;
    const gf = {
      change5m: st.change5m, change15m: st.change15m, change24, vwapGapPct: vw.value ? (price / vw.value - 1) * 100 : null,
      fromHigh15mPct: (price / high15 - 1) * 100, rise15mPct: (high15 / low15 - 1) * 100, volMulti: multi, inflowScore: inf.score, buy60: flow.buy60,
    };
    const ph = phaseOf(gf);
    const weak = weakness({ buy10: flow.buy10, buy60: flow.buy60, accel: flow.accel, vol3Ratio: v10 > 0 ? v3 / v10 : null, imbalance: flow.imbalance, orderbookFresh: flow.orderbookFresh });
    const weakBlock = weakBlocks(weak);
    const exitF = { price, vwap: vw.value, ma20: ma20_1, ma20Prev: ma20_1p, weak, phase: ph.key };

    // 새 방식 판정 (위험·차단·당일 종료 조건은 기존과 동일하게 먼저 적용)
    let status2 = 'watch';
    if (exclusion.length || risks.length) status2 = 'risk';
    else if (blocked) status2 = 'watch';
    else if (ctx && ctx.halted) status2 = 'watch';
    else if (best.score >= settings.candidateScore && best.plan.rr >= settings.minRR && best.inRange && !best.chase && ph.level !== 'block' && !weakBlock) status2 = 'candidate';
    else if (best.score >= settings.waitScore) status2 = 'wait';
    const checks2 = [
      checks[0], checks[1], checks[2],
      { key: 'score', label: `${best.name} 점수 ${settings.candidateScore}점 이상`, pass: best.score >= settings.candidateScore, detail: `현재 ${best.score}점 (돌파형 ${ev.setups.breakout.score} · 눌림목형 ${ev.setups.pullback.score} · 급등 초기형 ${ev.setups.early.score})` },
      { key: 'rr', label: `순손익비 ${settings.minRR} 이상 (분할 익절·강한 저항선 기준)`, pass: best.plan.rr >= settings.minRR, detail: `현재 ${best.plan.rr.toFixed(2)}${best.plan.rrCapped ? ` · 강한 저항선 ${fmtP(best.plan.capPrice)} 상한` : ''}` },
      { key: 'range', label: '현재가가 진입 범위 안', pass: best.inRange, detail: `범위 ${fmtP(best.plan.entryLow)}~${fmtP(best.plan.entryHigh)} · 현재 ${fmtP(price)}` },
      { key: 'chase', label: '고점 추격 구간 아님', pass: !best.chase, detail: best.chase ? (best.key === 'early' ? '5분 +2% 초과' : 'VWAP +3% 초과 또는 5분 +3% 초과') : '' },
      { key: 'phase', label: '이미 급등·꺾임 국면 아님', pass: ph.level !== 'block', detail: `${ph.label} — ${ph.detail}` },
      { key: 'flow', label: '매수세 약화·매도 압력 없음', pass: !weakBlock, detail: weak.filter((x) => x.hit).map((x) => `${x.label} ${x.value} (기준: ${x.limit})`).join(' · ') || '약화 신호 없음' },
    ];
    const plan2 = { ...plan2From(best.plan, settings, cost, ctx, sizeMult), rrTp1, rrPlan: best.plan.rr };
    const simAmt = Math.max(plan2.size || 0, plan2.paperSize || 0) || settings.paperOrderAmount;
    const sim = s.ob && s.ob.units && s.ob.units.length && Date.now() - s.ob.ts < 60000 ? marketBuySim(s.ob.units, simAmt) : null;
    const chaseWarn = chaseWarnings({ price, entryHigh: plan2.entryHigh, sim, phaseKey: ph.key, tp1: plan2.tp1, stop: plan2.stop });

    const a = {
      code, name: s.name, symbol: s.symbol, price, change24, vol24: s.vol24,
      score: best.score, raw: best.raw, btcPenalty, comp: best.parts, status: status2, setup: best.key, blocked, chase: best.chase,
      setups: ev.setups, legacy, rrDiag, diag, phase: ph, weak, weakBlock, sim, simAmt, chaseWarn, exitF, levels: sr.resistances.slice(0, 4).map((l) => ({ price: l.price, grade: l.grade, touches: l.touches, volRatio: l.volRatio, recent: l.recent })),
      inflow: { score: inf.score, flags: inf.flags, early: inf.early },
      liveFired, regime, flow, relStrength,
      plan: plan2,
      compDetail: best.detail, checks: checks2,
      reasons, notes, risks, exclusion,
      ind: {
        f1, f3, f5, f15, vwap: vw.value, vwapSession: vw.sessionBased,
        supports: sr.supports.slice(0, 3), resistances: sr.resistances.slice(0, 3),
        volRatio, valueRatio, value5Ratio, strength: strengthReady ? st.strength : null, strength1: st.strength1, strengthPrev: st.strengthPrev,
        r1: st.r1, r3: st.r3, r5: st.r5, r15: st.r15, baseline: st.baseline,
        change1m: st.change1m, change5m: st.change5m, change15m: st.change15m,
        spreadPct, askDepth, slipEst, effSlip, bars1: c1.length, bars5: c5.length,
      },
      candles: c1.slice(-120),
      updatedAt: Date.now(),
      dataAt: s.updatedAt,
    };
    s.analysis = a;
    return a;
  }

  analyzeAll(ctx) {
    this.analyzeBtc();
    const out = [];
    for (const code of this.deepSet) {
      const a = this.analyze(code, ctx);
      if (a) out.push(a);
    }
    return out;
  }
}

function mergeTick(arr, ts, price, vol, value, size) {
  const t = Math.floor(ts / size) * size;
  const lastBar = arr[arr.length - 1];
  if (lastBar && lastBar.t === t) {
    lastBar.h = Math.max(lastBar.h, price);
    lastBar.l = Math.min(lastBar.l, price);
    lastBar.c = price;
    lastBar.v += vol;
    lastBar.q += value;
  } else if (!lastBar || t > lastBar.t) {
    arr.push({ t, o: price, h: price, l: price, c: price, v: vol, q: value });
    if (arr.length > MAX_BARS) arr.splice(0, arr.length - MAX_BARS);
  }
}

// 전략별 계획 → 금액·비중 (기존 자금 관리 규칙 그대로)
function plan2From(bp, settings, cost, ctx, sizeMult) {
  const netLossPct = settings.slPct / 100 + cost;
  const todayPnl = ctx ? ctx.todayPnl : 0;
  const remainingLoss = Math.max(0, dailyMaxLoss(settings) + Math.min(0, todayPnl));
  const size = Math.max(0, Math.min(settings.firstEntry, remainingLoss * settings.riskPerTradePct / 100 / netLossPct) * sizeMult);
  return {
    entryLow: bp.entryLow, entryHigh: bp.entryHigh, entry: bp.entry, stop: bp.stop, tp1: bp.tp1, tp2: bp.tp2, rr: bp.rr, rrCapped: bp.rrCapped, capPrice: bp.capPrice,
    size, weight: (size / settings.capital) * 100, profit1: size * ((settings.tp1Pct / 100) - cost), profit2: size * ((settings.tp2Pct / 100) - cost), loss: size * netLossPct,
    paperSize: Math.min(settings.paperOrderAmount, settings.paperCapital) * sizeMult, target: bp.tp1,
  };
}

function fmtSigned(v) { return v == null ? '-' : (v >= 0 ? '+' : '') + v.toFixed(2); }
function avg(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function sum(a) { return a.reduce((x, y) => x + y, 0); }
function fmtP(p) { return p == null ? '-' : Number(p).toLocaleString('ko-KR', { maximumFractionDigits: p < 100 ? 4 : 0 }); }

export function cautionLabel(k) {
  return ({
    PRICE_FLUCTUATIONS: '가격 급등락',
    TRADING_VOLUME_SOARING: '거래량 급증',
    DEPOSIT_AMOUNT_SOARING: '입금량 급증',
    GLOBAL_PRICE_DIFFERENCES: '해외 시세 차이',
    CONCENTRATION_OF_SMALL_ACCOUNTS: '소수 계정 집중',
  })[k] || k;
}
