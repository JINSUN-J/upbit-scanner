// FIRST WAVE (3차 모의투자, v1.7.0) — 실제 주문 없음. 2026-12-16 확정 조건, 검증 시작 후 변경 금지.
//
// ① 준비: 직전 30분(신호 봉 이전 30개 1분봉) 가격 범위(최고/최저) ≤ 1.5% · 그 30분 평균 분당 거래대금 ≥ 100만 원
// ② 시작: 1분봉 종가 상승률(직전 봉 종가 대비) ≥ +0.5% · 그 봉 거래대금 ≥ 30분 평균의 4배
// ③ 확인: 다음 1분봉이 양봉(종가>시가)이고 고가가 시작 봉 고가보다 높음 → 확인 봉이 끝난 직후(=다음 봉 시작) 매수
//    매수 시 신선한 호가(10초 이내)·스프레드 ≤ 0.25%·매도 호가로 5만 원을 채울 수 있어야 함 (실제 매도 호가 소진 평균가)
// ④ 청산 (확정된 1분봉 종가로 판단 → 즉시 매수 호가 소진 평균가로 매도):
//    최고가가 진입가 +2% 이상이 된 뒤 종가가 최고가 −1.5% 이하 (상승 동력 소멸) / 종가 < 진입가 −2.5% (추세 붕괴) / 보유 120분
// ⑤ 안전장치: 체결가가 진입가 −5% 이하 즉시 손절(발동 기준 — 체결 손실 보장 아님) · KST 하루 손익(실현+평가) −3% 이하면 그날 신규 매수 중단
//    · 같은 종목 청산 후 60분 재진입 금지 · 동시 보유 최대 2종목 · 1회 5만 원 · 원금 50만 원
// 미래 정보 없음: 모든 판단은 이미 끝난 1분봉(체결 원자료로 직접 집계)만 사용.
export const FW = { capital: 500000, order: 50000, maxPos: 2, rangeMax: 1.5, liqMin: 1_000_000, startRet: 0.5, startVol: 4, maxSpread: 0.25,
  peakArm: 2, trail: 1.5, breakPct: 2.5, hardPct: 5, maxHoldMin: 120, dayLossPct: 3, reentryMin: 60, keepBars: 45, version: '1.7.0', dailyHopePct: 10 };

const MIN = 60000;

export function fwNew() { return { start: null, bars: {}, last: {}, lastExit: {}, dayHalt: {}, log: [], counts: {}, warmFrom: Date.now() }; }

// 체결 원자료 → 종목별 1분봉 (체결 없는 분은 직전 종가로 채운 거래대금 0 봉)
export function fwIngest(S, code, ticks) {
  if (!ticks || !ticks.length) return;
  const bars = S.bars[code] || (S.bars[code] = []);
  let lastTs = S.last[code] || 0;
  for (const t of ticks) {
    const [ts, value, , price] = t;
    if (ts < lastTs) continue; // 같은 시각(ms)의 체결이 여러 건이면 모두 반영 (중복 공급은 호출부에서 막음)
    lastTs = ts;
    const m = Math.floor(ts / MIN) * MIN;
    let b = bars[bars.length - 1];
    if (b && m < b.t) continue;
    if (b && m > b.t) { for (let x = b.t + MIN; x < m; x += MIN) bars.push({ t: x, o: b.c, h: b.c, l: b.c, c: b.c, q: 0 }); b = null; }
    if (!b) { bars.push({ t: m, o: price, h: price, l: price, c: price, q: value }); continue; }
    b.h = Math.max(b.h, price); b.l = Math.min(b.l, price); b.c = price; b.q += value;
  }
  S.last[code] = lastTs;
  if (bars.length > FW.keepBars) bars.splice(0, bars.length - FW.keepBars);
}

// 지금 시각 기준으로 확정된 봉들 (진행 중인 현재 분 제외, 빈 분은 채움)
function closedBars(S, code, now) {
  const bars = S.bars[code];
  if (!bars || !bars.length) return [];
  const cur = Math.floor(now / MIN) * MIN;
  const out = bars.filter((b) => b.t < cur);
  let b = out[out.length - 1];
  if (b) for (let x = b.t + MIN; x < cur; x += MIN) out.push({ t: x, o: b.c, h: b.c, l: b.c, c: b.c, q: 0 });
  return out;
}

// 확인 봉(마지막 확정 봉) 기준 진입 신호 판정. 반환: null 또는 { ok, stage, why, f }
export function fwSignal(S, code, now) {
  const b = closedBars(S, code, now);
  if (b.length < 32) return null; // 준비 30분(시작 봉 직전 봉까지 30개) + 시작 봉 + 확인 봉
  const conf = b[b.length - 1], st = b[b.length - 2], prev = b[b.length - 3], win = b.slice(b.length - 32, b.length - 2);
  if (S.warmFrom && win[0].t < Math.floor(S.warmFrom / MIN) * MIN) return null; // 실행 전 구간이 섞이면 판정 안 함 (집계가 불완전)
  const hi = Math.max(...win.map((x) => x.h)), lo = Math.min(...win.map((x) => x.l));
  const range = (hi / lo - 1) * 100, base = win.reduce((a, x) => a + x.q, 0) / 30;
  const f = { range, base, startRet: (st.c / prev.c - 1) * 100, startVol: base > 0 ? st.q / base : null, confGreen: conf.c > conf.o, confHH: conf.h > st.h, confT: conf.t, startT: st.t, startHigh: st.h, confClose: conf.c };
  if (!(range <= FW.rangeMax && base >= FW.liqMin)) return { ok: false, stage: 'none', f };
  if (!(f.startRet >= FW.startRet && f.startVol >= FW.startVol)) return { ok: false, stage: 'prepared', f };
  if (!(f.confGreen && f.confHH)) return { ok: false, stage: 'started', f, why: '확인 봉 미충족 (양봉·고가 갱신 아님)' };
  return { ok: true, stage: 'confirmed', f };
}

// 방금 확정된 봉이 「시작 봉」 조건을 만족하는지 (확인 봉 전에 호가 구독을 시작하기 위한 조기 감지 — 매매 판단에는 쓰지 않음)
export function fwStartNow(S, code, now) {
  const b = closedBars(S, code, now);
  if (b.length < 31) return false;
  const st = b[b.length - 1], prev = b[b.length - 2], win = b.slice(b.length - 31, b.length - 1);
  if (S.warmFrom && win[0].t < Math.floor(S.warmFrom / MIN) * MIN) return false;
  const hi = Math.max(...win.map((x) => x.h)), lo = Math.min(...win.map((x) => x.l)), base = win.reduce((a, x) => a + x.q, 0) / 30;
  return (hi / lo - 1) * 100 <= FW.rangeMax && base >= FW.liqMin && (st.c / prev.c - 1) * 100 >= FW.startRet && st.q >= FW.startVol * base;
}

// 4차 FIRST WAVE EARLY (v1.8.0): 3차와 같은 준비·시작 기준, 확인 봉 없이 「시작 봉이 마감된 직후」 진입. 반환 형식은 fwSignal과 같음.
export function fwEarlySignal(S, code, now) {
  const b = closedBars(S, code, now);
  if (b.length < 31) return null; // 준비 30분(시작 봉 직전 봉까지 30개) + 시작 봉
  const st = b[b.length - 1], prev = b[b.length - 2], win = b.slice(b.length - 31, b.length - 1);
  if (S.warmFrom && win[0].t < Math.floor(S.warmFrom / MIN) * MIN) return null;
  const hi = Math.max(...win.map((x) => x.h)), lo = Math.min(...win.map((x) => x.l));
  const range = (hi / lo - 1) * 100, base = win.reduce((a, x) => a + x.q, 0) / 30;
  const f = { range, base, startRet: (st.c / prev.c - 1) * 100, startVol: base > 0 ? st.q / base : null, startT: st.t, startHigh: st.h, startClose: st.c };
  if (!(range <= FW.rangeMax && base >= FW.liqMin)) return { ok: false, stage: 'none', f };
  if (!(f.startRet >= FW.startRet && f.startVol >= FW.startVol)) return { ok: false, stage: 'prepared', f };
  return { ok: true, stage: 'confirmed', f };
}

// 다음 봉이 시작 봉이 될 경우를 대비한 「준비 완료」 종목 (최근 30개 확정 봉이 횡보·거래대금 기준 충족) — 호가 구독용, 매매 판단에는 쓰지 않음
export function fwPrepared(S, code, now) {
  const b = closedBars(S, code, now);
  if (b.length < 30) return null;
  const win = b.slice(b.length - 30);
  if (S.warmFrom && win[0].t < Math.floor(S.warmFrom / MIN) * MIN) return null;
  const hi = Math.max(...win.map((x) => x.h)), lo = Math.min(...win.map((x) => x.l)), base = win.reduce((a, x) => a + x.q, 0) / 30;
  return (hi / lo - 1) * 100 <= FW.rangeMax && base >= FW.liqMin ? base : null;
}

// 보유 포지션 청산 판정. pos.fw = { entry, tOpen, peak, lastBarT }. 반환: null 또는 { kind, reason, immediate }
export function fwExit(S, pos, price, now) {
  const p = pos.fw;
  if (!p) return null;
  if (price > 0 && price <= p.entry * (1 - FW.hardPct / 100)) return { kind: 'stop', reason: `안전 손절 −${FW.hardPct}% 발동 (현재가 ${price})` };
  const b = closedBars(S, pos.code, now).filter((x) => x.t >= Math.floor(p.tOpen / MIN) * MIN);
  if (!b.length) return null;
  const last = b[b.length - 1];
  if (p.lastBarT === last.t) return null; // 새로 확정된 봉이 있을 때만 판단
  p.lastBarT = last.t;
  for (const x of b) p.peak = Math.max(p.peak, x.h);
  const c = last.c;
  if (p.peak >= p.entry * (1 + FW.peakArm / 100) && c <= p.peak * (1 - FW.trail / 100)) return { kind: 'tp', reason: `상승 동력 소멸 — 최고 ${((p.peak / p.entry - 1) * 100).toFixed(2)}% 이후 종가가 최고가 −${FW.trail}% 이하` };
  if (c < p.entry * (1 - FW.breakPct / 100)) return { kind: 'stop', reason: `추세 붕괴 — 1분봉 종가가 진입가 −${FW.breakPct}% 아래` };
  if (now - p.tOpen >= FW.maxHoldMin * MIN) return { kind: 'time', reason: `최대 보유 ${FW.maxHoldMin}분` };
  return null;
}

export function fwLog(S, e) { S.log.unshift(e); if (S.log.length > 3000) S.log.length = 3000; S.counts[e.kind] = (S.counts[e.kind] || 0) + 1; }
