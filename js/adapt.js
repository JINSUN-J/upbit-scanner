// 정밀 분석 종목 수 자동 조절 규칙 (v1.3.1) — 순수 함수. Mac 무인 실행기에서만 사용.
export const ADAPT = { min: 10, max: 30, step: 5, upAfterMs: 600000, holdMs: 300000, downGapMs: 60000 };

// m: {feedOk, fails, blocked, queue, waitingPct, waiting}
export function problemsOf(m, target) {
  const p = [];
  if (!m.feedOk) p.push('실시간 연결 끊김');
  if (m.fails > 0 || m.blocked) p.push(`요청 실패·제한 대기 (연속 ${m.fails}회)`);
  if (m.queue > target * 3) p.push(`대기 요청 ${m.queue}건 > 대상 수×3`);
  if (m.waitingPct >= 20) p.push(`분봉 3분 이상 지연 ${m.waiting}종목 (${m.waitingPct.toFixed(0)}%)`);
  return p;
}

// A: {target, changedAt, healthySince} (변경됨). 반환: {change, reason, problems}
export function decide(A, m, now, cfg = ADAPT) {
  const problems = problemsOf(m, A.target);
  let change = 0, reason = '';
  if (problems.length) {
    A.healthySince = now;
    if (A.target > cfg.min && now - A.changedAt >= cfg.downGapMs) { change = -cfg.step; reason = '축소: ' + problems.join(' · '); }
  } else if (A.target < cfg.max && now - A.healthySince >= cfg.upAfterMs && now - A.changedAt >= cfg.holdMs) {
    change = cfg.step; reason = `확대: ${Math.round((now - A.healthySince) / 60000)}분 연속 정상 (대기 요청 ${m.queue}건)`;
  }
  if (change) {
    A.from = A.target;
    A.target = Math.max(cfg.min, Math.min(cfg.max, A.target + change));
    A.changedAt = now; A.healthySince = now;
  }
  return { change, reason, problems };
}
