// 안전 판정 (순수 함수 — 단위 테스트 대상)
// v1.0.9: 연결 중단·오래된 시세에서 성과 추적/모의 청산/신규 진입이 진행되지 않도록 판정을 한 곳에 모았다.

export const PRICE_MAX_AGE_MS = 60000;   // 종목 시세가 60초 넘게 갱신되지 않으면 "오래된 시세"
export const FEED_MAX_SILENCE_MS = 15000; // WebSocket 전체 수신이 15초 끊기면 "연결 중단"

// 연결 상태 판정
export function feedHealthy(socketOpen, lastMessageAt, now = Date.now()) {
  return !!socketOpen && now - lastMessageAt < FEED_MAX_SILENCE_MS;
}

// 신선한 가격만 담은 맵. 연결이 비정상이면 빈 맵을 돌려준다 (오래된 가격으로 판단하지 않음)
export function freshPrices(markets, feedOk, now = Date.now(), maxAge = PRICE_MAX_AGE_MS) {
  const out = {};
  if (!feedOk) return out;
  for (const m of markets) {
    if (m.price && m.updatedAt && now - m.updatedAt <= maxAge) out[m.code] = m.price;
  }
  return out;
}

// 보유 포지션 중 감시가 멈춘 종목 (신선한 가격이 없음)
export function pausedPositions(positions, fresh) {
  return Object.values(positions).filter((p) => !fresh[p.code]).map((p) => p.code);
}

// 체결 지연 후 매수 직전 재검증. 하나라도 어긋나면 진입 취소 + 사유 반환
// ctx: { feedOk, freshPrice, analysis(현재 분석 결과), halted, holding, settings }
export function recheckEntry(ctx) {
  const { feedOk, freshPrice, analysis: a, halted, holding, settings: s } = ctx;
  if (!feedOk) return { ok: false, reason: '연결 중단 — 진입 취소' };
  if (!freshPrice) return { ok: false, reason: '종목 시세가 오래됨 — 진입 취소' };
  if (halted) return { ok: false, reason: '당일 매매 종료 상태 — 진입 취소' };
  if (holding) return { ok: false, reason: '이미 보유 중 (물타기·중복 진입 금지)' };
  if (!a) return { ok: false, reason: '최신 분석 결과 없음 — 진입 취소' };
  if (a.status === 'risk') return { ok: false, reason: '위험 종목으로 바뀜 — 진입 취소' };
  if (a.blocked) return { ok: false, reason: '신호 차단 상태 (연결·시세·BTC 급락) — 진입 취소' };
  if (a.chase) return { ok: false, reason: '고점 추격 구간 — 진입 취소' };
  if (a.plan.rr < s.minRR) return { ok: false, reason: `손익비 ${a.plan.rr.toFixed(2)} < ${s.minRR} — 진입 취소` };
  if (freshPrice > a.plan.entryHigh * 1.002) return { ok: false, reason: `대기 중 가격 상승 (${freshPrice} > 진입 상단 ${Math.round(a.plan.entryHigh * 1.002 * 10000) / 10000}) — 진입 취소` };
  if (freshPrice < a.plan.entryLow * 0.99) return { ok: false, reason: '대기 중 가격이 진입 범위 아래로 이탈 — 진입 취소' };
  if (a.preGateStatus !== 'candidate') return { ok: false, reason: '진입 조건 미충족으로 바뀜 — 진입 취소' };
  return { ok: true, reason: '' };
}

// 전략 검증에 쓸 수 있는 신호인지: 실제 매매 후보와 동일한 조건(게이트 적용 전 '매매 후보')이어야 한다
export function signalKind(analysis) {
  if (analysis.status === 'risk' || analysis.blocked) return 'scan';
  return analysis.preGateStatus === 'candidate' ? 'eligible' : 'scan';
}

// 설정 버전: 성과에 영향을 주는 값이 바뀌면 다른 표본으로 취급
export const STRATEGY_RULES_VERSION = 5; // v1.1.1: 분할 익절 계획 전체 · v1.2.0: 전략별 독립 평가 · v1.3.0: 국면·매수세 약화 조건 추가 → 표본 분리
export const LIVE_TFS = [5, 15];
export function settingsVersion(s) {
  const keys = ['tp1Pct', 'tp2Pct', 'slPct', 'feePct', 'slippagePct', 'candidateScore', 'minRR', 'execDelaySec', 'paperTp1SellRatio', 'overheat24hPct', 'overheat15mPct', 'maxSpreadPct', 'minVolume24h', 'rrMode', 'afterTp1Mode', 'entryMaxAgeSec'];
  const str = STRATEGY_RULES_VERSION + '|' + keys.map((k) => s[k]).join('|');
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return 'v' + (h >>> 0).toString(36);
}
