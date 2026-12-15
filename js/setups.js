// 전략별 독립 100점 평가표 (v1.2.0)
// 기존 방식은 「저항선 돌파」와 「눌림목 반등」처럼 성립 조건이 반대인 항목을 한 점수표에 넣어
// 어느 쪽이든 최소 10점을 잃는 구조였다. 이제 전략마다 자기 조건만으로 0~100점을 매기고,
// 종목별로 가장 높은 전략을 그 종목의 평가로 쓴다. (기존 방식 점수는 비교용으로 계속 계산)
//
// 손익비 (전략별): 분할 익절 계획 기준. 저항선을 신뢰도(터치·거래량·최근성)로 나눠 다르게 적용한다.
//   강한 저항선: 1차·2차 목표가 모두 그 가격에서 상한
//   보통 저항선: 2차 목표가만 상한 (1차 익절은 그대로)
//   약한 저항선: 목표가를 깎지 않음 (참고 표시만)
// 진입가 +0.5% 이내 저항선은 상한에 쓰지 않는다 (기존 방식: 1회 터치 저항선까지 모두 상한).
// 돌파형은 이미 돌파한 저항선을 목표 상한으로 쓰지 않는다.
// 모든 수치·가중치는 초기 가설이며, 성적표에서 기존 방식과 실제 성과를 비교해 검증한다.

const clamp01 = (x) => Math.max(0, Math.min(1, x));

export const SETUPS = {
  breakout: { name: '돌파형', items: [['break', '돌파 강도', 25], ['volume', '거래량 증가', 20], ['value', '거래대금 증가', 10], ['strength', '매수 체결 강도', 15], ['trend', '추세', 10], ['liquidity', '호가 유동성', 10], ['rr', '손익비', 10]] },
  pullback: { name: '눌림목형', items: [['trend', '추세 품질', 25], ['depth', '조정 깊이', 15], ['support', '지지 근접', 15], ['volpat', '거래량 패턴', 15], ['rebound', '반등 확인', 10], ['liquidity', '호가 유동성', 10], ['rr', '손익비', 10]] },
  early: { name: '급등 초기형', items: [['prevol', '상승 전 거래량 증가', 30], ['buyflow', '매수세 유입', 20], ['sjump', '체결 강도 변화', 10], ['position', '아직 덜 오른 가격', 10], ['nochase', '추격 아님', 10], ['liquidity', '호가 유동성', 10], ['rr', '손익비', 10]] },
};

// 분할 익절 계획 기준 순손익비.
// caps: 숫자(= 강한 저항선으로 취급, 기존 방식 진단용) 또는 저항선 객체 {price, grade}
export function planRR(entry, s, cost, caps = []) {
  const tp1 = entry * (1 + s.tp1Pct / 100), tp2 = entry * (1 + s.tp2Pct / 100);
  const lv = caps.map((c) => (typeof c === 'number' ? { price: c, grade: 'strong' } : c)).filter((c) => c.price > entry * 1.005 && c.grade !== 'weak');
  const strong = lv.filter((c) => c.grade === 'strong').map((c) => c.price).sort((a, b) => a - b)[0];
  const any = lv.map((c) => c.price).sort((a, b) => a - b)[0];
  const t1 = strong && strong < tp1 ? strong : tp1;
  const t2 = any && any < tp2 ? Math.max(any, t1) : tp2;
  const r = s.paperTp1SellRatio / 100;
  const gain = r * (t1 / entry - 1) + (1 - r) * (t2 / entry - 1) - cost;
  const loss = s.slPct / 100 + cost;
  const capLvl = lv.filter((c) => (c.grade === 'strong' && c.price < tp2) || (c.grade === 'medium' && c.price < tp2)).sort((a, b) => a.price - b.price)[0];
  return { rr: gain > 0 ? gain / loss : 0, capped: !!capLvl, capPrice: capLvl ? capLvl.price : null, capGrade: capLvl ? capLvl.grade : null };
}

// f: scanner.analyze가 모아 주는 특징값
export function evaluateSetups(f, s) {
  const out = {};
  const rrScore = (rr) => clamp01((rr - 1) / 1.5) * 10;
  const caps = f.resistances; // 신뢰도 등급별로 planRR이 다르게 적용

  // ---------- 돌파형 ----------
  {
    const p = {}, d = {};
    const br = f.brokenLevel; // 0~1.5% 아래로 막 돌파한 저항선 {price, grade}
    const lvl = br ? br.price : null;
    const gW = br ? ({ strong: 1, medium: 0.7, weak: 0.35 })[br.grade] : 0;
    const volOk = f.lastVolRatio >= 1.5;
    if (br) { p.break = 25 * gW * (volOk ? 1 : 0.6); d.break = `${GL[br.grade]} 저항선 ${fmt(lvl)} 돌파 · 1분 거래량 ${f.lastVolRatio.toFixed(1)}배${volOk ? '' : ' (1.5배 미만 — 확인 부족)'}`; }
    else if (f.nearRes && f.nearRes.grade !== 'weak') { p.break = f.nearRes.grade === 'strong' ? 8 : 5; d.break = `${GL[f.nearRes.grade]} 저항선 ${fmt(f.nearRes.price)}까지 ${((f.nearRes.price / f.price - 1) * 100).toFixed(2)}% (돌파 전)`; }
    else { p.break = 0; d.break = '저항선 돌파 없음'; }
    p.volume = clamp01((f.volMulti - 1) / 2) * 20; d.volume = `거래 배수 ${f.volMulti.toFixed(2)}배 (3배 만점)`;
    p.value = f.valueRatio ? clamp01((f.valueRatio - 1) / 1.5) * 10 : 0; d.value = f.valueRatio ? `15분 대금 ${f.valueRatio.toFixed(2)}배` : '데이터 부족';
    p.strength = f.strength != null ? clamp01((f.strength - 100) / 100) * 15 : 0; d.strength = f.strength != null ? `체결 강도 ${Math.min(f.strength, 999).toFixed(0)}%` : '수집 중';
    p.trend = (f.aboveMa20 ? 4 : 0) + (f.ma20Rising ? 3 : 0) + (f.ma20AboveMa60 ? 3 : 0); d.trend = trendText(f);
    p.liquidity = f.liq; d.liquidity = f.liqText;
    const entryLow = lvl || f.price * 0.997, entryHigh = (lvl || f.price) * 1.004;
    const entry = (entryLow + entryHigh) / 2;
    const rr = planRR(entry, s, f.cost, caps.filter((x) => !lvl || x.price > lvl * 1.003));
    p.rr = rrScore(rr.rr); d.rr = rrText(rr);
    out.breakout = pack('breakout', p, d, { entryLow, entryHigh, entry, rr }, f, s);
  }
  // ---------- 눌림목형 ----------
  {
    const p = {}, d = {};
    p.trend = (f.ma20AboveMa60 ? 10 : 0) + (f.ma20Rising ? 8 : 0) + (f.aboveMa60 ? 7 : 0); d.trend = trendText(f);
    const r = f.retrace;
    p.depth = r == null ? 0 : (r >= 0.25 && r <= 0.5 ? 15 : (r >= 0.15 && r <= 0.62 ? 7 : 0));
    d.depth = r == null ? '직전 상승 구간(3% 이상) 없음' : `직전 상승폭의 ${(r * 100).toFixed(0)}% 조정 (25~50% 만점)`;
    p.support = f.supportTouch ? 15 : 0; d.support = f.supportTouch ? `MA20/VWAP ${fmt(f.supportTouch)} 0.5% 이내 터치` : 'MA20/VWAP 근처 터치 없음';
    p.volpat = (f.pullbackVolDry ? 8 : 0) + (f.reboundVolUp ? 7 : 0); d.volpat = `조정 중 거래량 감소 ${f.pullbackVolDry ? '✓' : '✗'} · 반등 거래량 증가 ${f.reboundVolUp ? '✓' : '✗'}`;
    p.rebound = (f.lastBullish ? 5 : 0) + (f.rsiCross45 ? 5 : 0); d.rebound = `1분 양봉 ${f.lastBullish ? '✓' : '✗'} · RSI 45 상향 ${f.rsiCross45 ? '✓' : '✗'}`;
    p.liquidity = f.liq; d.liquidity = f.liqText;
    const base = f.supportTouch || f.price;
    const entryLow = base * 0.999, entryHigh = base * 1.004, entry = (entryLow + entryHigh) / 2;
    const rr = planRR(entry, s, f.cost, caps);
    p.rr = rrScore(rr.rr); d.rr = rrText(rr);
    out.pullback = pack('pullback', p, d, { entryLow, entryHigh, entry, rr }, f, s);
  }
  // ---------- 급등 초기형 ----------
  // 핵심: 가격이 오르기 「전」 거래량 증가와 매수세 유입. 이미 오른 종목은 감점.
  {
    const p = {}, d = {};
    const c5 = f.change5m;
    const volPart = Math.max(clamp01(f.inflowScore / 80), clamp01((f.volMulti - 1) / 2)); // 유입 점수 또는 거래 배수
    const notYet = c5 == null ? 0.5 : c5 <= 1 ? 1 : c5 <= 2 ? 0.5 : 0; // 가격 상승 폭이 작을수록 「상승 전」
    p.prevol = volPart * 30 * notYet * (f.provisional ? 0.5 : 1);
    d.prevol = `거래 증가 ${(volPart * 100).toFixed(0)}% (유입 ${f.inflowScore}점 · 배수 ${f.volMulti.toFixed(2)}배) × 상승 전 정도 ${c5 == null ? '확인 불가' : `5분 ${c5 >= 0 ? '+' : ''}${c5.toFixed(2)}%`}${f.provisional ? ' · 기준선 잠정 절반' : ''}`;
    const b = f.buy60;
    p.buyflow = b == null ? 0 : clamp01((b - 50) / 20) * 20; d.buyflow = b == null ? '수집 중' : `60초 매수 체결 비중 ${b.toFixed(0)}% (70% 만점)`;
    p.sjump = clamp01((f.sDelta || 0) / 100) * 10; d.sjump = `체결 강도 변화 ${f.sDelta >= 0 ? '+' : ''}${(f.sDelta || 0).toFixed(0)}%p (100%p 만점)`;
    p.position = c5 == null ? 0 : (c5 >= -0.3 && c5 <= 1 ? 10 : (c5 > 1 && c5 <= 2 ? 5 : 0));
    d.position = c5 == null ? '데이터 부족' : `5분 ${c5 >= 0 ? '+' : ''}${c5.toFixed(2)}% (−0.3~+1% 만점, 2% 초과 0점)`;
    const ok = f.change24 < 10 && (f.change15m == null || f.change15m < 3);
    p.nochase = ok ? 10 : 0; d.nochase = ok ? '24시간 +10% 미만 · 15분 +3% 미만' : '이미 상승 — 추격 구간';
    p.liquidity = f.liq; d.liquidity = f.liqText;
    const entryLow = f.price * 0.997, entryHigh = f.price * 1.002, entry = (entryLow + entryHigh) / 2;
    const rr = planRR(entry, s, f.cost, caps);
    p.rr = rrScore(rr.rr); d.rr = rrText(rr);
    out.early = pack('early', p, d, { entryLow, entryHigh, entry, rr }, f, s);
  }
  let best = null;
  for (const v of Object.values(out)) if (!best || v.score > best.score) best = v;
  return { setups: out, best };
}

function pack(key, parts, detail, plan, f, s) {
  const raw = Object.values(parts).reduce((a, b) => a + b, 0);
  const score = Math.max(0, Math.round(raw - (f.btcPenalty || 0)));
  const inRange = f.price <= plan.entryHigh * 1.002 && f.price >= plan.entryLow * 0.99;
  const chase = key === 'early' ? (f.change5m != null && f.change5m > 2) : f.chase;
  return {
    key, name: SETUPS[key].name, score, raw, parts, detail, inRange, chase,
    plan: { ...plan, rr: plan.rr.rr, rrCapped: plan.rr.capped, capPrice: plan.rr.capPrice, stop: plan.entry * (1 - s.slPct / 100), tp1: plan.entry * (1 + s.tp1Pct / 100), tp2: plan.entry * (1 + s.tp2Pct / 100) },
  };
}

function trendText(f) {
  return `현재가>MA20 ${f.aboveMa20 ? '✓' : '✗'} · MA20 상승 ${f.ma20Rising ? '✓' : '✗'} · MA20>MA60 ${f.ma20AboveMa60 ? '✓' : '✗'}`;
}
function rrText(rr) { return `순손익비 ${rr.rr.toFixed(2)}${rr.capped ? ` (${GL[rr.capGrade]} 저항선 ${fmt(rr.capPrice)}에서 ${rr.capGrade === 'strong' ? '목표가' : '2차 목표가'} 상한)` : ''} — 2.5 만점`; }
const GL = { strong: '강한', medium: '보통', weak: '약한' };
function fmt(p) { return p == null ? '-' : Number(p).toLocaleString('ko-KR', { maximumFractionDigits: p < 100 ? 4 : 0 }); }
