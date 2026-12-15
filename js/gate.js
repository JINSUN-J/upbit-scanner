// 실전 신호 검증 게이트
// "검증되지 않은 매매 조건은 실전 신호에서 제외" 규칙을 한 곳에서 판정한다.
//  - PATTERN A·B·C: 전략별 독립 모의계좌에서 최소 거래 횟수(기본 100회) 이상,
//    전체·앞 절반(학습)·뒤 절반(검증) 기대수익률 모두 > 0, Profit Factor > 1 이어야 승인
//  - 그 외 전략: 실시간 신호 추적 최소 건수(기본 30건) 이상, 수수료 차감 후 기대수익률 > 0, PF > 1.
//    현재 시장 국면에서 10건 이상 기록이 있고 그 국면 기대수익률이 0 이하이면 해당 국면에서는 제외

import { STRATEGIES } from './lab.js';
import { REGIME } from './lab.js';

export function computeGates(settings, tracker, patternAccounts, prices, regime) {
  const out = {};
  const all = tracker.summary(settings, (x) => x.strategy);
  const byReg = tracker.summary(settings, (x) => x.strategy + '|' + x.regime);
  const find = (arr, key) => arr.find((g) => g.key === key);
  for (const [key, st] of Object.entries(STRATEGIES)) {
    let r;
    if (st.pattern) {
      const acc = patternAccounts[key];
      const stt = acc.stats(prices, settings);
      const n = stt.closedCount;
      if (n < settings.patternMinTrades) r = { state: 'pending', label: `검증 중 ${n}/${settings.patternMinTrades}회`, n };
      else if (stt.expectancy > 0 && stt.expFirst > 0 && stt.expSecond > 0 && stt.pf > 1) r = { state: 'approved', label: '검증 통과', n };
      else r = { state: 'rejected', label: '검증 미통과 (기대수익 ≤ 0 또는 구간별 불일치)', n };
    } else {
      const g = find(all, key);
      const n = g ? g.settled : 0;
      if (n < settings.gateMinSignals) r = { state: 'pending', label: `검증 중 ${n}/${settings.gateMinSignals}건`, n };
      else if (g.expectancy > 0 && g.pf > 1) {
        const gr = find(byReg, key + '|' + regime);
        if (gr && gr.settled >= 10 && gr.expectancy <= 0) r = { state: 'rejected', label: `${REGIME[regime]}에서 기대수익 ≤ 0 — 이 국면 제외`, n };
        else r = { state: 'approved', label: '검증 통과', n };
      } else r = { state: 'rejected', label: '검증 미통과 (수수료 차감 후 기대수익 ≤ 0)', n };
    }
    if (!settings.gateOn && r.state !== 'approved') r = { ...r, state: 'approved', label: '검증 게이트 꺼짐 (주의)' };
    out[key] = r;
  }
  return out;
}
