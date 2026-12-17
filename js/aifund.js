// v1.10.0 AI 자율투자 5차 모의투자 — 실행·자산 보호 담당 (가상 자금 전용)
// AI(예약 작업)는 ~/UpbitVerify/ai-fund/inbox/*.json 에 가상 주문 요청만 쓰고, 이 모듈이 실시간 시세·실제 호가로 검증·체결·손절·수익 보호를 한다.
// 실제 계좌·실전 주문 기능과 연결되지 않음 (Account('aiFund')는 simulated, 주문 API 호출 없음).
import { marketBuySim, marketSellSim } from './guard.js';

export const AIF = {
  capital: 500000, maxPosPct: 35, maxPos: 4, riskPct: 1.5, dayLossPct: 3,
  orderTtlMs: 15 * 60000, cooldownMs: 2 * 3600000, staleTickMs: 60000, staleBookMs: 10000,
  minOrder: 5000, maxStopPct: 15, version: '1.10.0',
};
const kstDay = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);

export function aifNew() {
  return { processed: [], prot: {}, cool: {}, dayStart: {}, dayHalt: {}, log: [], results: [], lastOrderAt: 0, start: Date.now() };
}
function push(S, rec) { S.log.push(rec); if (S.log.length > 2000) S.log.splice(0, S.log.length - 2000); }
function result(S, ord, ok, msg, extra = {}) {
  const r = { t: Date.now(), id: ord && ord.id, action: ord && ord.action, code: ord && ord.code, ok, msg, ...extra };
  S.results.push(r); if (S.results.length > 1000) S.results.splice(0, S.results.length - 1000);
  return r;
}
// 매도 1회: 호가가 신선하면 매수 호가 소진 평균가, 아니면 마지막 체결가의 −0.5%로 보수 체결
function sellAt(acc, code, ratio, why, kind, mkt, s, now) {
  const pos = acc.positions[code]; if (!pos) return null;
  const m = mkt(code);
  const units = m && m.units && now - m.obTs < AIF.staleBookMs ? m.units : null;
  const sim = units ? marketSellSim(units, pos.qty * ratio) : null;
  let px, note;
  if (sim && sim.enough) { px = sim.avgPrice; note = `매수 호가 ${sim.levels}단계 소진 평균가`; }
  else if (sim) { px = sim.avgPrice * 0.97; note = `호가 잔량 부족 — 남은 수량 −3% 가정`; }
  else { const p = m && m.price ? m.price : pos.lastPrice; px = p * 0.995; note = '호가 미수신 — 마지막 체결가 −0.5% 가정'; }
  const pnl = acc.sell(code, px, ratio, `${why} (${note})`, kind, s, { book: true });
  return { px, pnl, note };
}
export function aifEquity(acc, mkt, s) {
  const prices = {}; for (const c of Object.keys(acc.positions)) { const m = mkt(c); if (m && m.price) prices[c] = m.price; }
  return acc.equity(prices, s);
}
// 주문 요청 처리 — 위험 한도는 여기서 강제 (AI가 완화할 수 없음)
export function aifOrder(S, acc, ord, mkt, s, now = Date.now()) {
  if (!ord || !ord.id || !ord.action) return result(S, ord, false, '형식 오류(id·action 필요)');
  if (S.processed.includes(ord.id)) return result(S, ord, false, '중복 주문 요청 — 무시');
  S.processed.push(ord.id); if (S.processed.length > 3000) S.processed.splice(0, S.processed.length - 3000);
  if (!(ord.t > 0) || now - ord.t > AIF.orderTtlMs) return result(S, ord, false, `오래된 주문 요청(${Math.round((now - (ord.t || 0)) / 60000)}분 경과) — 차단`);
  const code = ord.code; const m = code ? mkt(code) : null; const pos = code ? acc.positions[code] : null;
  if (ord.action === 'hold') { push(S, { t: now, kind: 'hold', reason: ord.reason || '' }); return result(S, ord, true, '관망 기록'); }
  if (ord.action === 'protect') { // 손절·수익 보호선 조정 — 올리기·조이기만 허용
    if (!pos) return result(S, ord, false, '미보유 종목');
    const P = S.prot[code] || {}; const ns = Number(ord.stop || 0), nt = ord.trailPct != null ? Number(ord.trailPct) : null;
    if (ns && P.stop && ns < P.stop) return result(S, ord, false, `손절가 하향 금지(현재 ${P.stop})`);
    if (nt != null && P.trailPct != null && nt > P.trailPct) return result(S, ord, false, `수익 보호 폭 확대 금지(현재 ${P.trailPct}%)`);
    if (ns) P.stop = ns; if (nt != null) P.trailPct = nt; S.prot[code] = P;
    return result(S, ord, true, `보호선 갱신: 손절 ${P.stop}${P.trailPct != null ? ` · 고점 대비 −${P.trailPct}%` : ''}`);
  }
  if (ord.action === 'sell') {
    if (!pos) return result(S, ord, false, '미보유 종목');
    const ratio = Math.max(0, Math.min(1, Number(ord.ratio || 1)));
    const r = sellAt(acc, code, ratio, `AI 매도: ${(ord.reason || '').slice(0, 120)}`, 'ai', mkt, s, now);
    if (!acc.positions[code]) { delete S.prot[code]; if (r && r.pnl < 0) S.cool[code] = now; }
    return result(S, ord, true, `매도 체결 ${r.px}`, { px: r.px, pnl: r.pnl });
  }
  if (ord.action !== 'buy') return result(S, ord, false, '알 수 없는 action');
  // ----- 매수 검증 -----
  const eq = aifEquity(acc, mkt, s); const d = kstDay(now);
  if (S.dayHalt[d]) return result(S, ord, false, '당일 손실 한도 도달 — 신규 매수 금지');
  if (!m || !m.price || now - m.tickTs > AIF.staleTickMs) return result(S, ord, false, '시세가 오래됨(60초 초과) — 신규 매수 중단');
  if (!m.units || now - m.obTs > AIF.staleBookMs) return result(S, ord, false, '호가 미수신(10초 초과) — 신규 매수 중단');
  if (pos) return result(S, ord, false, '이미 보유 — 물타기·추가 매수 금지');
  if (S.cool[code] && now - S.cool[code] < AIF.cooldownMs) return result(S, ord, false, '손실 청산 후 2시간 재매수 금지');
  if (Object.keys(acc.positions).length >= AIF.maxPos) return result(S, ord, false, `동시 보유 최대 ${AIF.maxPos}종목`);
  const krw = Math.floor(Number(ord.krw || 0)); const stop = Number(ord.stop || 0);
  if (!(krw >= AIF.minOrder)) return result(S, ord, false, '최소 주문 5,000원 미만');
  if (krw > eq * AIF.maxPosPct / 100) return result(S, ord, false, `종목당 최대 ${AIF.maxPosPct}% 초과`);
  if (krw * (1 + s.feePct / 100) > acc.cash) return result(S, ord, false, '가상 현금 부족');
  const sim = marketBuySim(m.units, krw);
  if (!sim || !sim.enough) return result(S, ord, false, '매도 호가 잔량 부족 — 체결 불가');
  if (!(stop > 0) || stop >= sim.avgPrice) return result(S, ord, false, '손절가 필요(체결가보다 낮아야 함)');
  const stopPct = (1 - stop / sim.avgPrice) * 100;
  if (stopPct > AIF.maxStopPct) return result(S, ord, false, `손절 폭 ${stopPct.toFixed(1)}% — 최대 ${AIF.maxStopPct}%`);
  const risk = krw * stopPct / 100 + krw * 2 * s.feePct / 100;
  if (risk > eq * AIF.riskPct / 100) return result(S, ord, false, `1회 예상 손실 ${Math.round(risk)}원 — 자산의 ${AIF.riskPct}% 초과`);
  acc.buy({ code, name: m.name || code, price: sim.avgPrice, amount: krw, book: true, reason: `AI 매수: ${(ord.reason || '').slice(0, 160)} · 손절 ${stop}${ord.trailPct ? ` · 고점 대비 −${ord.trailPct}% 보호` : ''}`, plan: { entry: sim.avgPrice, strategy: 'ai', eligible: false } }, s);
  S.prot[code] = { stop, trailPct: ord.trailPct != null ? Number(ord.trailPct) : null, peak: sim.avgPrice, entry: sim.avgPrice, t: now };
  S.lastOrderAt = now;
  return result(S, ord, true, `매수 체결 평균 ${sim.avgPrice} (${sim.levels}단계)`, { px: sim.avgPrice, slipPct: sim.slipPct });
}
// 매 루프(2초): 실시간 손절·수익 보호·일일 손실 한도 — AI가 멈춰도 계속 작동
export function aifStep(S, acc, mkt, s, now = Date.now()) {
  const d = kstDay(now); const out = [];
  for (const code of Object.keys(acc.positions)) {
    const pos = acc.positions[code]; const P = S.prot[code] || (S.prot[code] = { stop: pos.avgPrice * 0.95, trailPct: null, peak: pos.avgPrice });
    const m = mkt(code); if (!m || !m.price || now - m.tickTs > AIF.staleTickMs) continue; // 오래된 가격으로는 판정하지 않음
    pos.lastPrice = m.price; P.peak = Math.max(P.peak || m.price, m.price);
    const trailStop = P.trailPct != null ? P.peak * (1 - P.trailPct / 100) : 0;
    const eff = Math.max(P.stop || 0, trailStop);
    if (m.price <= eff) {
      const why = trailStop >= (P.stop || 0) ? `수익 보호(고점 ${P.peak} 대비 −${P.trailPct}%)` : `손절(${P.stop})`;
      const r = sellAt(acc, code, 1, `${why} 실시간 실행`, trailStop >= (P.stop || 0) ? 'trail' : 'stop', mkt, s, now);
      if (r) { out.push({ code, why, px: r.px, pnl: r.pnl, trigger: eff }); push(S, { t: now, kind: 'exit', code, why, px: r.px, pnl: r.pnl, trigger: eff, gapPct: (r.px / eff - 1) * 100 }); if (r.pnl < 0) S.cool[code] = now; }
      delete S.prot[code];
    }
  }
  const eq = aifEquity(acc, mkt, s);
  if (S.dayStart[d] == null) S.dayStart[d] = eq;
  if (!S.dayHalt[d] && eq <= S.dayStart[d] * (1 - AIF.dayLossPct / 100)) {
    S.dayHalt[d] = now; push(S, { t: now, kind: 'dayHalt', eq, dayStart: S.dayStart[d] });
    for (const code of Object.keys(acc.positions)) { const r = sellAt(acc, code, 1, `일일 손실 −${AIF.dayLossPct}% 도달 — 전량 정리`, 'dayHalt', mkt, s, now); if (r) out.push({ code, why: 'dayHalt', px: r.px, pnl: r.pnl }); delete S.prot[code]; }
  }
  return out;
}
