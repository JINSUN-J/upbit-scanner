// 실전 신호 검증 게이트 (v1.0.9 개정)
// 「검증되지 않은 매매 조건은 실전 신호에서 제외」를 한 곳에서 판정한다.
//
// 표본: 실제 매매 후보와 같은 조건(eligible)으로 발생하고, 현재 설정 버전(cfg)과 같으며, 검증 불가가 아닌 결과만.
//       같은 종목·전략의 중복 신호는 신호 단계에서 하나로 합쳐진다.
// 분리: 일반 전략은 전략×분봉별, PATTERN은 전략별 독립 모의계좌(실제 모의 체결) 기준.
// 승인 조건 (모두 충족):
//   1) 표본 수 ≥ 최소 (일반 gateMinSignals, PATTERN patternMinTrades)
//   2) 수수료·슬리피지 차감 후 기대수익 > 0, PF > 1
//   3) 앞 절반(학습)과 뒤 절반(검증) 기대수익 모두 > 0
//   4) 누적 낙폭 ≥ -gateMaxDDPct (%p, 거래당 순수익률 합 기준)
//   5) 최대 연속 손실 ≤ gateMaxLossStreak
//   6) 현재 시장 국면 표본 ≥ gateMinRegime 이고 그 국면 기대수익 > 0
// 하나라도 표본이 모자라면 '검증 중', 표본은 충분한데 기준 미달이면 '검증 미통과'. 둘 다 실전 신호 차단.

import { STRATEGIES, REGIME } from './lab.js';
import { outcomeStats } from './signals.js';
import { settingsVersion, LIVE_TFS } from './safety.js';

export function judge(stats, regimeOutcomes, regime, minN, s) {
  const n = stats.settled;
  const fails = [];
  if (n < minN) return { state: 'pending', label: `검증 중 ${n}/${minN}`, n };
  if (!(stats.expectancy > 0)) fails.push('기대수익 ≤ 0');
  if (!(stats.pf > 1)) fails.push('PF ≤ 1');
  if (!(stats.expFirst > 0 && stats.expSecond > 0)) fails.push('학습/검증 구간 불일치');
  if (stats.mddPct < -s.gateMaxDDPct) fails.push(`낙폭 ${stats.mddPct.toFixed(1)}%p`);
  if (stats.maxLossStreak > s.gateMaxLossStreak) fails.push(`연속 손실 ${stats.maxLossStreak}회`);
  if (fails.length) return { state: 'rejected', label: '미통과: ' + fails.join(', '), n };
  const ro = regimeOutcomes[regime] || [];
  if (ro.length < s.gateMinRegime) return { state: 'pending', label: `${REGIME[regime]} 표본 부족 ${ro.length}/${s.gateMinRegime}`, n };
  const rs = outcomeStats(ro);
  if (!(rs.expectancy > 0)) return { state: 'rejected', label: `${REGIME[regime]} 기대수익 ≤ 0`, n };
  return { state: 'approved', label: '검증 통과', n };
}

// 반환: { 'strategy|tf': 판정, patternA: 판정, ... }
export function computeGates(settings, tracker, patternAccounts, regime) {
  const s = settings;
  const cfg = settingsVersion(s);
  const out = {};
  const sum = tracker.summary(s, (x) => x.strategy + '|' + x.tf, (x) => x.kind === 'eligible' && x.cfg === cfg);
  const find = (key) => sum.find((g) => g.key === key);
  for (const [key, st] of Object.entries(STRATEGIES)) {
    if (st.pattern) {
      const acc = patternAccounts[key];
      const closed = acc.closed.filter((c) => c.cfg === cfg && c.eligible);
      const os = closed.map((c) => (c.ret || 0) * 100);
      const regimes = {};
      for (const c of closed) (regimes[c.regime || 'side'] || (regimes[c.regime || 'side'] = [])).push((c.ret || 0) * 100);
      out[key] = judge(outcomeStats(os), regimes, regime, s.patternMinTrades, s);
    } else {
      for (const tf of LIVE_TFS) {
        const g = find(key + '|' + tf);
        out[key + '|' + tf] = g ? judge(g, g.regimes, regime, s.gateMinSignals, s) : { state: 'pending', label: `검증 중 0/${s.gateMinSignals}`, n: 0 };
      }
    }
  }
  if (!s.gateOn) for (const k of Object.keys(out)) if (out[k].state !== 'approved') out[k] = { ...out[k], state: 'approved', label: '검증 게이트 꺼짐 (주의): ' + out[k].label };
  return out;
}

export function gateFor(gates, k, tf) {
  return gates[k] || gates[k + '|' + tf] || null;
}
