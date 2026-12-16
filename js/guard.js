// 손실 방지 판단 (v1.3.0) — 순수 함수만. 기준값은 초기 가설이며 실제 성과로 검증 대상.
// 이 모듈은 매수 신호를 늘리지 않는다. 막거나 경고만 한다.

// ---------- 1. 가격 국면 분류: 급등 초기 vs 이미 급등 ----------
// f: change5m, change15m, change24, vwapGapPct(현재가의 VWAP 대비 %), fromHigh15mPct(최근 15분 고점 대비 %), volMulti, buy60
export function phase(f) {
  const c5 = f.change5m, c15 = f.change15m, c24 = f.change24;
  const gap = f.vwapGapPct, fh = f.fromHigh15mPct;
  const run15 = c15 != null && c15 >= 3, run24 = c24 != null && c24 >= 10;
  // 꺾임: 15분 안에 +3% 이상 오른 뒤 고점 대비 -1.5% 이하
  if ((run15 || (f.rise15mPct != null && f.rise15mPct >= 3)) && fh != null && fh <= -1.5) return mk('fading', '급등 후 꺾임', `15분 고점 대비 ${fmt(fh)}% — 고점 매수자 손절 물량 주의`, 'block');
  if (run15 || run24 || (gap != null && gap >= 3)) return mk('surged', '이미 급등', [run15 && `15분 ${fmt(c15)}%`, run24 && `24시간 ${fmt(c24)}%`, gap != null && gap >= 3 && `VWAP 대비 ${fmt(gap)}%`].filter(Boolean).join(' · ') + ' — 추격 구간', 'block');
  if (c5 != null && c5 > 1) return mk('surging', '급등 진행 중', `5분 ${fmt(c5)}% — 진입 시 추격 위험, 눌림 확인 필요`, 'warn');
  const volUp = (f.volMulti || 0) >= 1.5 || (f.inflowScore || 0) >= 50;
  if (volUp && (c5 == null || c5 <= 1) && (c15 == null || c15 < 2)) return mk('early', '급등 초기 (가격 상승 전)', `거래 배수 ${(f.volMulti || 0).toFixed(2)}배 · 5분 ${fmt(c5)}% — 거래가 먼저 늘어남`, 'ok');
  return mk('normal', '일반', `5분 ${fmt(c5)}% · 15분 ${fmt(c15)}%`, 'ok');
}
function mk(key, label, detail, level) { return { key, label, detail, level }; }
function fmt(v, d = 2) { return v == null || !Number.isFinite(v) ? '-' : (v >= 0 ? '+' : '') + v.toFixed(d); }

// ---------- 2. 매수세 약화 · 거래량 감소 · 호가 매도 압력 ----------
// f: buy10, buy60, accel(최근 10초 ÷ 60초 초당 대금), vol3Ratio(최근 3분 거래량 ÷ 직전 10분 평균), imbalance(5호가 매수 잔량 비중 %), orderbookFresh
export const WEAK_RULES = {
  buyDrop: { label: '매수세 약화', limit: '10초 매수 비중 40% 미만이면서 60초보다 15%p 이상 낮음' },
  volFade: { label: '거래량 감소', limit: '최근 3분 거래량이 직전 10분 평균의 50% 미만' },
  sellWall: { label: '호가 매도 압력', limit: '5호가 매수 잔량 비중 30% 미만 (매도 잔량이 매수의 2.3배 이상)' },
  stall: { label: '체결 둔화', limit: '최근 10초 초당 거래대금이 60초 평균의 30% 미만' },
};
export function weakness(f) {
  const out = [];
  const add = (key, value, hit) => out.push({ key, label: WEAK_RULES[key].label, value, limit: WEAK_RULES[key].limit, hit: !!hit });
  add('buyDrop', f.buy10 == null ? '체결 부족' : `10초 ${f.buy10.toFixed(0)}% · 60초 ${f.buy60 == null ? '-' : f.buy60.toFixed(0)}%`, f.buy10 != null && f.buy60 != null && f.buy10 < 40 && f.buy60 - f.buy10 >= 15);
  add('volFade', f.vol3Ratio == null ? '데이터 부족' : `${(f.vol3Ratio * 100).toFixed(0)}%`, f.vol3Ratio != null && f.vol3Ratio < 0.5);
  add('sellWall', !f.orderbookFresh || f.imbalance == null ? '호가 미수신' : `매수 비중 ${f.imbalance.toFixed(0)}%`, f.orderbookFresh && f.imbalance != null && f.imbalance < 30);
  add('stall', f.accel == null ? '체결 부족' : `${(f.accel * 100).toFixed(0)}%`, f.accel != null && f.accel < 0.3);
  return out;
}
// 진입 차단 규칙: 매도 압력 또는 약화 신호 2개 이상
export function weakBlocks(list) {
  const hits = list.filter((x) => x.hit);
  return hits.some((x) => x.key === 'sellWall') || hits.length >= 2;
}

// ---------- 3. 시장가 매수 체결 시뮬레이션 (호가 소진) ----------
// units: [{ap, as, bp, bs}] 매도 1호가부터. amount: 원. 반환 slipPct = 평균 체결가가 매도 1호가보다 높은 비율, vsMidPct = 중간가 대비
export function marketBuySim(units, amount) {
  if (!units || !units.length || !(amount > 0)) return null;
  let left = amount, qty = 0, spent = 0, levels = 0;
  for (const u of units) {
    if (!(u.ap > 0) || !(u.as > 0)) continue;
    const cap = u.ap * u.as;
    const take = Math.min(left, cap);
    qty += take / u.ap; spent += take; left -= take; levels++;
    if (left <= 1e-9) break;
  }
  if (!qty) return null;
  const avg = spent / qty;
  const best = units[0].ap, mid = (units[0].ap + units[0].bp) / 2;
  return { avgPrice: avg, levels, enough: left <= 1e-9, unfilled: Math.max(0, left), slipPct: (avg / best - 1) * 100, vsMidPct: (avg / mid - 1) * 100, lastPrice: units[Math.max(0, levels - 1)].ap };
}

// 시장가 매도 체결 시뮬레이션 (매수 호가 소진). qty: 수량. 호가 잔량이 모자라면 enough=false, 남은 수량 표시
export function marketSellSim(units, qty) {
  if (!units || !units.length || !(qty > 0)) return null;
  let left = qty, got = 0, levels = 0, lastBid = null;
  for (const u of units) {
    if (!(u.bp > 0) || !(u.bs > 0)) continue;
    const take = Math.min(left, u.bs);
    got += take * u.bp; left -= take; levels++; lastBid = u.bp;
    if (left <= 1e-12) break;
  }
  if (!lastBid) return null;
  const filled = qty - Math.max(0, left);
  const best = units[0].bp, mid = (units[0].ap + units[0].bp) / 2;
  const avg = filled > 0 ? got / filled : lastBid;
  return { avgPrice: avg, levels, enough: left <= 1e-12, unfilledQty: Math.max(0, left), lastBid, slipPct: (1 - avg / best) * 100, vsMidPct: (1 - avg / mid) * 100 };
}

// 왕복 거래 비용 (진입 전 점검): 지금 amount원어치를 사서 바로 판다면 중간가 대비 몇 % 손해인가 (수수료 포함)
export function roundTrip(units, amount, feePct) {
  const b = marketBuySim(units, amount);
  if (!b) return null;
  const qty = amount / b.avgPrice;
  const sl = marketSellSim(units, qty);
  if (!sl) return null;
  const mid = (units[0].ap + units[0].bp) / 2;
  const spreadPct = (units[0].ap / units[0].bp - 1) * 100;
  const cost = ((b.avgPrice - sl.avgPrice) / mid) * 100 + 2 * feePct;
  return { buy: b, sell: sl, spreadPct, costPct: cost, enough: b.enough && sl.enough };
}

// 추격 매수 경고: 현재가가 매수 검토 범위 위 / 시장가 체결 비용 과다 / 국면이 급등 진행·이미 급등
export function chaseWarnings({ price, entryHigh, sim, phaseKey, tp1, stop }) {
  const w = [];
  if (entryHigh && price > entryHigh) w.push(`현재가가 매수 검토 범위 상단보다 ${((price / entryHigh - 1) * 100).toFixed(2)}% 높음 — 지정가로 범위 안에서만`);
  if (sim && !sim.enough) w.push('매도 호가 15단계로 주문 금액을 채우지 못함 — 시장가 금지');
  else if (sim && sim.vsMidPct > 0.15) w.push(`시장가 매수 시 평균 체결가가 중간가보다 ${sim.vsMidPct.toFixed(2)}% 높음 (호가 ${sim.levels}단계 소진)`);
  if (sim && tp1 && stop && sim.avgPrice) {
    const upside = (tp1 / sim.avgPrice - 1) * 100, down = (1 - stop / sim.avgPrice) * 100;
    if (upside < down) w.push(`시장가 체결가 기준 1차 익절까지 ${upside.toFixed(2)}% < 손절까지 ${down.toFixed(2)}% — 손익비 역전`);
  }
  if (phaseKey === 'surging') w.push('급등 진행 중 — 추격 매수 위험');
  if (phaseKey === 'surged' || phaseKey === 'fading') w.push('이미 급등했거나 꺾이는 중 — 신규 매수 금지');
  return w;
}

// ---------- 4. 신호 후 가격 급변 → 신호 취소 ----------
// track: {t, price} 신호 시작. now, price 현재. 3분 안에 ±1% 넘게 움직이면 취소 (10분간 재신호 금지)
export const CANCEL_RULE = { windowMs: 180000, movePct: 1, cooldownMs: 600000 };
export function signalShock(track, price, now = Date.now()) {
  if (!track || !(track.price > 0) || !(price > 0)) return null;
  if (now - track.t > CANCEL_RULE.windowMs) return null;
  const move = (price / track.price - 1) * 100;
  if (Math.abs(move) > CANCEL_RULE.movePct) return { move, reason: `신호 후 ${Math.round((now - track.t) / 1000)}초 만에 ${move >= 0 ? '+' : ''}${move.toFixed(2)}% 급변 — 신호 취소 (${move > 0 ? '추격 금지' : '하락 반전'})` };
  return null;
}

// ---------- 5. 보유 종목 매도 검토 ----------
// pos: {avgPrice, high, tp1Done, stop}, f: 현재 특징값 (price, vwap, ma20_1m, ma20_1mPrev, weak list, phase)
export function exitAdvice(pos, f) {
  const out = [];
  if (!pos || !f || !(f.price > 0)) return out;
  const ret = (f.price / pos.avgPrice - 1) * 100;
  const fromHigh = pos.high ? (f.price / pos.high - 1) * 100 : 0;
  const peak = pos.high ? (pos.high / pos.avgPrice - 1) * 100 : 0;
  if (f.vwap && f.price < f.vwap && f.ma20 && f.ma20Prev && f.ma20 < f.ma20Prev && f.price < f.ma20) out.push({ key: 'trend', level: 'warn', text: '1분봉 VWAP·MA20 아래 + MA20 하락 — 단기 추세 악화' });
  const hits = (f.weak || []).filter((x) => x.hit);
  if (hits.length >= 2 || hits.some((x) => x.key === 'sellWall')) out.push({ key: 'flow', level: 'warn', text: '매수세 약화: ' + hits.map((x) => `${x.label} ${x.value}`).join(' · ') });
  if (peak >= 1.5 && fromHigh <= -Math.max(1, peak * 0.5)) out.push({ key: 'giveback', level: 'danger', text: `최고 +${peak.toFixed(2)}%에서 ${fromHigh.toFixed(2)}% 반납 — 수익 보호 매도 검토` });
  if (f.phase === 'fading') out.push({ key: 'fade', level: 'danger', text: '급등 후 꺾임 국면 — 매도 검토' });
  if (pos.stop && f.price <= pos.stop * 1.003 && f.price > pos.stop) out.push({ key: 'nearStop', level: 'danger', text: `손절가 ${pos.stop.toLocaleString('ko-KR')}까지 0.3% 이내` });
  return out.map((x) => ({ ...x, ret }));
}
