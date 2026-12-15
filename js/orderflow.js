// 실시간 호가창·체결 흐름 분석 (정밀 분석 대상 종목만, WebSocket 호가 구독 기준)
// 과거 구간에는 이 데이터가 없으므로 이 분석에 의존하는 전략은 백테스트하지 않는다.

const OB_KEEP_MS = 90000;
const EVENT_KEEP_MS = 60000;

// 호가 스냅샷 저장 + 허수성 호가(체결 없이 사라진 대량 주문) 감지
export function recordOrderbook(s, ob) {
  const top = ob.units.slice(0, 5);
  const snap = {
    ts: ob.ts || Date.now(),
    askQty: top.reduce((a, u) => a + u.as, 0),
    bidQty: top.reduce((a, u) => a + u.bs, 0),
    askVal: top.reduce((a, u) => a + u.as * u.ap, 0),
    bidVal: top.reduce((a, u) => a + u.bs * u.bp, 0),
    units: ob.units,
  };
  const hist = s.obHist || (s.obHist = []);
  const prev = hist[hist.length - 1];
  if (prev) detectCancels(s, prev, snap);
  hist.push(snap);
  while (hist.length && hist[0].ts < snap.ts - OB_KEEP_MS) hist.shift();
}

function detectCancels(s, prev, cur) {
  const ev = s.cancelEvents || (s.cancelEvents = []);
  const median = (arr) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)] || 0; };
  // 현재가에 가까운 5호가만 본다 (먼 호가의 취소는 시장 조성 주문의 정상 움직임인 경우가 많음)
  const near = prev.units.slice(0, 5);
  const bidMed = median(prev.units.map((u) => u.bs));
  const askMed = median(prev.units.map((u) => u.as));
  const lowestBid = Math.min(...cur.units.map((u) => u.bp));
  const highestAsk = Math.max(...cur.units.map((u) => u.ap));
  // 직전 스냅샷 이후 체결만 뒤에서부터 확인 (전체 순회 방지)
  const recent = [];
  for (let k = s.ticks.length - 1; k >= 0 && s.ticks[k][0] >= prev.ts - 200; k--) recent.push(s.ticks[k]);
  const traded = (price, side) => recent.reduce((a, t) => (t[2] === side && t[3] === price ? a + t[4] : a), 0);
  for (const u of near) {
    if (bidMed > 0 && u.bs >= 3 * bidMed && u.bp >= lowestBid) {
      const now = (cur.units.find((x) => x.bp === u.bp) || { bs: 0 }).bs;
      const drop = u.bs - now;
      if (drop > 0.5 * u.bs && drop - traded(u.bp, -1) > 0.5 * u.bs) ev.push([cur.ts, 'bid', u.bp * drop]);
    }
    if (askMed > 0 && u.as >= 3 * askMed && u.ap <= highestAsk) {
      const now = (cur.units.find((x) => x.ap === u.ap) || { as: 0 }).as;
      const drop = u.as - now;
      if (drop > 0.5 * u.as && drop - traded(u.ap, 1) > 0.5 * u.as) ev.push([cur.ts, 'ask', u.ap * drop]);
    }
  }
  while (ev.length && ev[0][0] < cur.ts - EVENT_KEEP_MS) ev.shift();
}

export function flowMetrics(s, now = Date.now()) {
  const w = { 10: [0, 0, 0], 30: [0, 0, 0], 60: [0, 0, 0] }; // [매수대금, 매도대금, 매수수량]
  let maxTrade = 0;
  for (const [ts, value, side, , vol] of s.ticks) {
    const age = (now - ts) / 1000;
    if (age > 60) continue;
    for (const k of [10, 30, 60]) {
      if (age <= k) { if (side > 0) { w[k][0] += value; w[k][2] += vol; } else w[k][1] += value; }
    }
    if (value > maxTrade) maxTrade = value;
  }
  const ratio = (k) => { const t = w[k][0] + w[k][1]; return t > 0 ? w[k][0] / t * 100 : null; };
  const v = (k) => w[k][0] + w[k][1];
  const rate10 = v(10) / 10, rate60 = v(60) / 60;
  const hist = s.obHist || [];
  const fresh = hist.length && now - hist[hist.length - 1].ts < 15000;
  let depletion = null, refill = null, absorption = null, imbalance = null, askNow = null;
  if (fresh) {
    const cur = hist[hist.length - 1];
    askNow = cur.askVal;
    imbalance = cur.bidVal + cur.askVal > 0 ? cur.bidVal / (cur.bidVal + cur.askVal) * 100 : null;
    const past = hist.filter((h) => h.ts >= now - 30000);
    if (past.length >= 3) {
      const start = past[0].askQty;
      const min = Math.min(...past.map((h) => h.askQty));
      const avgAsk = past.reduce((a, h) => a + h.askQty, 0) / past.length;
      depletion = start > 0 ? (start - min) / start * 100 : null;                 // 30초 안 매도 5호가 최대 소진율
      refill = start - min > 0 ? (cur.askQty - min) / (start - min) * 100 : null;  // 소진 후 재충전 비율
      absorption = avgAsk > 0 ? w[30][2] / avgAsk : null;                         // 30초 매수 체결 수량 ÷ 평균 매도 5호가 잔량
    }
  }
  const ev = (s.cancelEvents || []).filter((e) => e[0] >= now - 60000);
  const singleShare = v(60) > 0 ? maxTrade / v(60) * 100 : null;
  const filters = [];
  if (singleShare != null && singleShare >= 50 && v(60) > 0) filters.push(`단일 대량 체결이 1분 체결의 ${singleShare.toFixed(0)}% — 일시적 급증 가능`);
  // 허수 호가 추정 (확정 판정 아님): 1분간 5호가 이내 대량 주문이 체결 없이 10회 이상 취소되고, 취소 금액이 같은 시간 체결 대금의 3배 이상
  const bidEv = ev.filter((e) => e[1] === 'bid'), askEv = ev.filter((e) => e[1] === 'ask');
  const bidSpoof = bidEv.length, askSpoof = askEv.length;
  const bidVal = bidEv.reduce((a, e) => a + e[2], 0), askVal = askEv.reduce((a, e) => a + e[2], 0);
  if (bidSpoof >= 10 && bidVal >= 3 * v(60)) filters.push(`5호가 이내 대량 매수 주문 ${bidSpoof}회 체결 없이 취소 (체결 대금의 ${(bidVal / Math.max(v(60), 1)).toFixed(1)}배) — 허수 매수벽 추정 (확정 아님)`);
  if (askSpoof >= 10 && askVal >= 3 * v(60)) filters.push(`5호가 이내 대량 매도 주문 ${askSpoof}회 체결 없이 취소 (체결 대금의 ${(askVal / Math.max(v(60), 1)).toFixed(1)}배) — 허수 매도벽 추정 (확정 아님)`);
  return {
    buy10: ratio(10), buy30: ratio(30), buy60: ratio(60),
    value10: v(10), value30: v(30), value60: v(60),
    accel: rate60 > 0 ? rate10 / rate60 : null, // 거래대금 가속도: 최근 10초 초당 대금 ÷ 최근 60초 초당 대금
    depletion, refill, absorption, imbalance, askNow, singleShare,
    bidSpoof, askSpoof, orderbookFresh: !!fresh, filters,
  };
}
