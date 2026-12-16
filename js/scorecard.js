// 전략 성적표 화면
import { won, pct, cls, fx, esc, dateTime } from './format.js';
import { STRATEGIES, EXITS, TIMEFRAMES, REGIME, labRuns, labelOf } from './lab.js';
import { CHECKPOINTS, STRATEGY, outcomeStats, AFTER_TP1 } from './signals.js';
import { settingsVersion, LIVE_TFS } from './safety.js';
import { PATTERNS as M9P, RULES as M9R, loadCases as m9Cases, summarize as m9Sum } from './morning9.js';

const stateBadge = (g) => !g ? '' : `<span class="badge ${g.state === 'approved' ? 'real' : g.state === 'rejected' ? 'risk' : 'wait'}">${esc(g.label)}</span>`;
const pf = (v) => (v == null ? '-' : v === Infinity ? '∞' : v.toFixed(2));

export function scorecard(st) {
  const seg = st.labSeg || 'live';
  let html = `<div class="seg" data-seg="labSeg">${[['diag', '기준 검증'], ['live', '실시간 검증'], ['patterns', 'PATTERN 계좌'], ['morning9', 'MORNING 9'], ['backtest', '과거 백테스트']].map(([k, l]) => `<button data-val="${k}" class="${seg === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (seg === 'diag') return html + diagView(st);
  if (seg === 'live') return html + liveView(st);
  if (seg === 'patterns') return html + patternView(st);
  if (seg === 'morning9') return html + morning9View(st);
  return html + backtestView(st);
}

// 기준 검증: 점수 구조·손익비 검산·조건별 통과율·점수 기준별 성과 (v1.1.0)
function diagView(st) {
  const s = st.settings;
  const cfg = settingsVersion(s);
  const cost = (s.feePct + s.slippagePct) * 2;
  const rrTp1 = (s.tp1Pct - cost) / (s.slPct + cost);
  const r1 = s.paperTp1SellRatio / 100;
  const rrPlan = (r1 * s.tp1Pct + (1 - r1) * s.tp2Pct - cost) / (s.slPct + cost);
  const rrScoreMax = Math.max(0, Math.min(1, ((s.rrMode === 'plan' ? rrPlan : rrTp1) - 1) / 1.5)) * 15;
  const used = s.rrMode === 'plan' ? rrPlan : rrTp1;
  let html = `<div class="card"><b>1. 손익비 검산 (현재 설정)</b>
    <table class="t" style="margin-top:8px">
      <tr><td>왕복 비용 (수수료 ${s.feePct}% + 슬리피지 ${s.slippagePct}%) × 2</td><td class="n">${cost.toFixed(2)}%</td></tr>
      <tr><td>1차 익절 전량 기준: (${s.tp1Pct} − ${cost.toFixed(2)}) ÷ (${s.slPct} + ${cost.toFixed(2)})</td><td class="n ${rrTp1 >= s.minRR ? 'up' : 'down'}">${rrTp1.toFixed(2)}</td></tr>
      <tr><td>분할 익절 계획 기준: (${r1 * 100}%×${s.tp1Pct} + ${(1 - r1) * 100}%×${s.tp2Pct} − ${cost.toFixed(2)}) ÷ (${s.slPct} + ${cost.toFixed(2)})</td><td class="n ${rrPlan >= s.minRR ? 'up' : 'down'}">${rrPlan.toFixed(2)}</td></tr>
      <tr><td>현재 사용 기준 (${s.rrMode === 'plan' ? '분할 계획' : '1차 전량'}) vs 최소 손익비 ${s.minRR}</td><td class="n bold ${used >= s.minRR ? 'up' : 'down'}">${used >= s.minRR ? '충족 가능' : '구조적으로 불가'}</td></tr>
    </table>
    ${used < s.minRR ? `<div class="notice danger">현재 설정에서는 저항선이 없어도 순손익비가 ${used.toFixed(2)}로 최소 기준 ${s.minRR}에 닿을 수 없어 <b>매매 후보·모의 매수 후보가 생기지 않습니다.</b> 기준을 임의로 바꾸지 않았습니다. 선택지: ① 손익비 계산 기준을 분할 익절 계획으로 (설정) ② 1차 익절 ≥ ${((s.minRR * (s.slPct + cost)) + cost).toFixed(2)}% ③ 손절 ≤ ${((s.tp1Pct - cost) / s.minRR - cost).toFixed(2)}% ④ 최소 손익비 조정</div>` : ''}
  </div>
  <div class="card"><b>2. 점수 구조 (v1.2.0 개편)</b>
    <div class="small sub" style="margin-top:6px">기존 단일 점수표는 서로 반대 조건인 「저항선 돌파」와 「눌림목 반등」을 함께 평가해 어느 한쪽 점수를 항상 잃었습니다. v1.2.0부터 <b>돌파형·눌림목형·급등 초기형</b>을 각각 독립 100점으로 평가하고 가장 높은 전략으로 판정합니다(가중치는 초기 가설). 기존 방식은 비교용으로 계속 계산합니다. 아래는 기존 방식 상한 설명입니다.</div>
    <div class="small sub" style="margin-top:6px">손익비 항목은 현재 설정에서 최대 <b>${rrScoreMax.toFixed(1)}/15점</b>. 저항선 돌파(10)와 눌림목 반등(10)은 성립 조건이 반대라 사실상 동시에 만점이 나오지 않음 → 현실적 최고점 약 <b>${(15 + 10 + 15 + 15 + 10 + 10 + rrScoreMax).toFixed(0)}점</b>(모든 항목 동시 만점 가정), BTC 하락 시 −5점. 70점은 거래량 3배·체결강도 200%·정배열·돌파·두꺼운 호가가 동시에 필요합니다.</div></div>`;
  const cs = st.condStats;
  const mins = Math.round((Date.now() - cs.since) / 60000);
  const pr = (n) => (cs.samples ? (n / cs.samples * 100).toFixed(1) + '%' : '-');
  const ep = (k) => cs.episodes[k] || 0;
  const coins = (k) => (cs.epiCoins[k] ? cs.epiCoins[k].size : 0);
  html += `<div class="section-title"><span>3. 손익비 탈락 원인 분해 (기존 방식)</span><span class="tiny mute">${mins}분 · 표본 ${cs.samples}</span></div>
  <div class="card"><table class="t"><tr><th>원인</th><th class="n">표본 비율</th><th class="n">독립 기회</th></tr>
    <tr><td>통과</td><td class="n up">${pr(cs.rrReason.pass || 0)}</td><td class="n">-</td></tr>
    <tr><td>저항선 상한 (1회 터치 저항선까지 목표가를 깎음)</td><td class="n">${pr(cs.rrReason.cap || 0)}</td><td class="n">${ep('rr:cap')}</td></tr>
    <tr><td>호가 슬리피지 (얇은 호가로 비용 증가)</td><td class="n">${pr(cs.rrReason.slip || 0)}</td><td class="n">${ep('rr:slip')}</td></tr>
    <tr><td>계획 자체 미달</td><td class="n">${pr(cs.rrReason.base || 0)}</td><td class="n">-</td></tr>
  </table><div class="tiny mute" style="margin-top:6px">새 방식은 2회 이상 터치된 강한 저항선이 진입가 +0.5% 위에 있을 때만 목표가를 깎습니다. 두 방식의 실제 성과는 아래 4·4-3에서 비교합니다.</div></div>`;
  const labelsNew = cs.label;
  html += `<div class="section-title"><span>4. 조건별 통과율 — 2초 표본 vs 독립 기회</span></div>
  <div class="notice">「표본」은 2초마다 같은 종목을 반복해서 센 값이고, 「기회」는 조건이 거짓에서 참으로 바뀐 순간만 1건으로 센 값입니다(같은 기회의 반복 제외). 매매 판단에는 기회 수를 보세요.</div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>조건</th><th class="n">새 방식 표본</th><th class="n">새 방식 기회 (종목)</th><th class="n">기존 표본</th><th class="n">기존 기회</th></tr>
    ${Object.keys(labelsNew).map((k) => `<tr><td class="small">${esc(labelsNew[k])}</td><td class="n">${pr(cs.pass[k] || 0)}</td><td class="n">${ep('new:' + k)} (${coins('new:' + k)})</td><td class="n">${k === 'gate' ? '-' : pr(cs.passOld[k] || 0)}</td><td class="n">${k === 'gate' ? '-' : ep('old:' + k)}</td></tr>`).join('') || '<tr><td colspan="5" class="mute">수집 중</td></tr>'}
    <tr><td class="small bold">게이트 외 모든 조건 (모의 매수 후보)</td><td class="n bold">${pr(cs.allButGate)}</td><td class="n bold">${ep('new:allButGate')} (${coins('new:allButGate')})</td><td class="n">${pr(cs.legacyAllButGate)}</td><td class="n">${ep('old:allButGate')}</td></tr>
  </table>
  <div class="small sub" style="margin-top:10px">최고 점수: 새 방식 ${cs.maxScore}점 · 기존 방식 ${cs.legacyMax}점 · 가장 높게 평가된 전략 비중: ${Object.entries(cs.bestSetup).map(([k, n]) => `${({ breakout: '돌파형', pullback: '눌림목형', early: '급등 초기형' })[k]} ${pr(n)}`).join(' · ') || '-'}</div>
  <div class="comp">${cs.scoreHist.map((n, i) => `<span>${i * 10}~${i * 10 + 9}점</span><div class="bar"><i style="width:${cs.samples ? n / cs.samples * 100 : 0}%"></i></div><span class="num right">${cs.samples ? (n / cs.samples * 100).toFixed(1) : 0}% <span class="mute">/ ${cs.samples ? (cs.legacyHist[i] / cs.samples * 100).toFixed(1) : 0}%</span></span>`).join('')}</div>
  <div class="tiny mute" style="margin-top:6px">점수 분포: 새 방식 / <span class="mute">기존 방식</span>. 집계는 앱을 닫아도 유지되며, 판정 규칙이 바뀌면 새로 시작합니다.</div></div>`;
  const study = st.signals.summary(s, (x) => x.strategy, (x) => x.kind === 'study' && x.cfg === cfg);
  const hrs = (cs.observedMs || 0) / 3600000;
  const row = (g, epis) => `<td class="n">${epis}</td><td class="n">${hrs >= 0.1 ? (epis / hrs).toFixed(1) : '-'}</td><td class="n">${g ? `${g.settled}/${g.count}` : '0'}</td><td class="n">${g && g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td><td class="n ${cls(g && g.net)}">${g && g.net != null ? pct(g.net, 2) : '-'}</td><td class="n small"><span class="up">${g && g.avgWin != null ? pct(g.avgWin, 2) : '-'}</span> / <span class="down">${g && g.avgLoss != null ? pct(g.avgLoss, 2) : '-'}</span></td><td class="n ${cls(g && g.expectancy)}">${g && g.expectancy != null ? pct(g.expectancy, 3) : '-'}</td><td class="n">${g ? pf(g.pf) : '-'}</td><td class="n down">${g && g.settled ? g.mddPct.toFixed(1) + '%p' : '-'}</td>`;
  const METHODS = [['bo', '돌파형', (T) => ep('bo' + T)], ['pb', '눌림목형', (T) => ep('pb' + T)], ['ea', '급등 초기형', (T) => ep('ea' + T)], ['setup', '새 방식 (최고점)', (T) => ep('new:score' + T)], ['score', '기존 단일 점수표', (T) => ep('old:score' + T)]];
  html += `<div class="section-title"><span>5. 전략별 점수 기준 독립 검증 (40·50·60·70·80점)</span><span class="tiny mute">관측 ${hrs.toFixed(1)}시간</span></div>
  <div class="notice">각 전략 점수가 기준을 처음 넘는 순간을 독립 표본으로 기록합니다(같은 종목·같은 기준은 추적이 끝날 때까지 1건). 위험·차단·추격·진입 범위 밖은 제외, <b>손익비·게이트는 적용하지 않음</b>(기준 자체 검증). 진입 = 신호 ${s.execDelaySec}초 뒤 관측가, 청산 = 분할 익절 계획 전체(1차 후 나머지 손절 포함), 비용 차감, 60분 내 미도달은 60분 뒤 관측가. 순수익은 매 거래 같은 금액을 넣었다고 가정한 수익률 합계입니다. <b>실전 기준(70점·손익비 ${s.minRR})과 검증 게이트는 바꾸지 않습니다.</b> 기록은 앱을 닫거나 업데이트해도 유지됩니다(판정 규칙이 바뀌면 새 표본으로 분리).</div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>기준</th><th>전략</th><th class="n">기회</th><th class="n">시간당</th><th class="n">결과/신호</th><th class="n">승률</th><th class="n">순수익 합계</th><th class="n">평균 이익/손실</th><th class="n">기대수익</th><th class="n">PF</th><th class="n">최대 낙폭</th></tr>
    ${[40, 50, 60, 70, 80].map((T) => METHODS.map(([pre, label, epf], i) => `<tr>${i === 0 ? `<td rowspan="${METHODS.length}">${T}점 이상</td>` : ''}<td class="small ${pre === 'score' ? 'mute' : ''}">${label}</td>${row(study.find((x) => x.key === pre + T), epf(T))}</tr>`).join('')).join('')}
  </table><div class="tiny mute" style="margin-top:8px">결과 30건 미만은 판단하지 마세요(우연일 수 있음). 점수가 높을수록 기대수익이 높아지는지(단조성)와, 높은 기준에서 기회가 너무 드물지 않은지(시간당)를 함께 보세요.</div></div>`;
  // 4-2. 1차 익절 후 나머지 손절 방식 비교 (같은 신호, 독립 추적)
  const groups = [['진입 조건 충족 신호 (검증 대상)', (x) => x.kind === 'eligible' && x.cfg === cfg], ['점수 50점 이상', (x) => x.strategy === 'score50' && x.cfg === cfg], ['유입 60점 이상', (x) => x.strategy === 'inflow60' && x.cfg === cfg]];
  html += `<div class="section-title"><span>6. 1차 익절 후 손절 방식 비교 (분할 익절 계획 전체)</span></div>
  <div class="notice">같은 신호를 세 방식으로 동시에 추적합니다. 1차 익절(+${s.tp1Pct}%)에서 ${s.paperTp1SellRatio}% 청산 후 나머지는 2차 익절(+${s.tp2Pct}%)·손절·60분 종료까지 따라가며, <b>1차 익절 뒤 나머지가 손절되는 경우도 성과에 포함</b>합니다. 1차 익절 전 손절은 세 방식이 같습니다. 현재 검증·모의 계좌 기준: <b>${AFTER_TP1[s.afterTp1Mode || 'keep']}</b></div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>대상</th><th>방식</th><th class="n">결과</th><th class="n">기대수익</th><th class="n">승률</th><th class="n">PF</th><th class="n">손익비</th><th class="n">낙폭</th><th class="n">연속손실</th></tr>
    ${groups.map(([label, f]) => Object.keys(AFTER_TP1).map((mode, i) => { const g = st.signals.summary(s, () => 'all', f, mode)[0]; return `<tr><td class="small">${i === 0 ? esc(label) : ''}</td><td class="small">${AFTER_TP1[mode]}${mode === (s.afterTp1Mode || 'keep') ? ' ★' : ''}</td><td class="n">${g ? g.settled : 0}</td><td class="n ${cls(g && g.expectancy)}">${g && g.expectancy != null ? pct(g.expectancy, 3) : '-'}</td><td class="n">${g && g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td><td class="n">${g ? pf(g.pf) : '-'}</td><td class="n">${g ? fx(g.avgRR, 2) : '-'}</td><td class="n down">${g && g.settled ? g.mddPct.toFixed(1) + '%p' : '-'}</td><td class="n">${g ? g.maxLossStreak : '-'}</td></tr>`; }).join('')).join('')}
  </table><div class="tiny mute" style="margin-top:6px">본전 손절 = 1차 익절 후 손절선을 진입 기준가로 이동 (수수료만큼 손실 가능). 추적 손절 = 진입 후 최고 관측가 × (1 − ${s.slPct}%)와 최초 손절가 중 높은 값. 결과 30건 미만은 판단하지 마세요.</div></div>`;
  // 6-1. 고득점(70점 이상) 실제 결과 추적 — 차단 포함 전체, 성공·실패 모두
  {
    const hi = st.signals.all().filter((x) => x.strategy === 'hi70' && x.cfg === cfg).sort((a, b) => b.t - a.t);
    const done = hi.filter((x) => x.track && x.track[15] !== undefined);
    const grp = (f) => { const g = done.filter(f); const r = (m) => { const v = g.map((x) => x.track[m]).filter((v) => v !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }; return { n: g.length, r5: r(5), r15: r(15), r60: r(60), up: g.length ? g.filter((x) => x.track[15] > 0).length / g.length * 100 : null }; };
    const rows = [['전체', () => true], ['실전·참고 후보였음', (x) => x.status === 'candidate' || x.status === 'paperCandidate'], ['차단·관망이었음', (x) => x.status === 'watch' || x.status === 'wait'], ['위험 종목', (x) => x.status === 'risk'], ['급등 초기 국면', (x) => x.phase === 'early'], ['이미 급등·꺾임 국면', (x) => x.phase === 'surged' || x.phase === 'fading'], ['급등 진행 중', (x) => x.phase === 'surging']];
    const cell = (v) => `<td class="n ${cls(v)}">${v == null ? '-' : pct(v, 2)}</td>`;
    html += `<div class="section-title"><span>6-1. 고득점 종목 실제 결과 (70점 이상, 차단 포함)</span><span class="tiny mute">${hi.length}건 · 15분 결과 ${done.length}건</span></div>
    <div class="notice">점수가 70점을 처음 넘은 순간의 관측가 기준으로 이후 가격을 추적합니다(비용 전 총수익률). 차단된 종목도 함께 기록해 <b>차단이 손실을 막았는지, 놓친 기회였는지</b>를 확인합니다. 상승 사례와 하락 사례를 모두 남깁니다.</div>
    <div class="card" style="overflow-x:auto"><table class="t"><tr><th>구분</th><th class="n">건수</th><th class="n">5분</th><th class="n">15분</th><th class="n">60분</th><th class="n">15분 상승 비율</th></tr>
      ${rows.map(([l, f]) => { const g = grp(f); return `<tr><td class="small">${l}</td><td class="n">${g.n}</td>${cell(g.r5)}${cell(g.r15)}${cell(g.r60)}<td class="n">${g.up == null ? '-' : g.up.toFixed(0) + '%'}</td></tr>`; }).join('')}
    </table>
    <div class="small bold" style="margin-top:10px">최근 기록</div>
    <table class="t"><tr><th>시각</th><th>종목</th><th>당시 상태</th><th class="n">1분</th><th class="n">5분</th><th class="n">15분</th><th class="n">60분</th><th class="n">최고/최저</th></tr>
      ${hi.slice(0, 15).map((x) => `<tr><td class="tiny">${dateTime(x.t).slice(-5)}</td><td class="small">${esc(x.name)} <span class="tiny mute">${x.score}점</span></td><td class="tiny">${esc((x.reasons || [])[0] || x.status || '')}${x.blockedBy && x.blockedBy.length ? `<br><span class="mute">탈락: ${esc(x.blockedBy.join(', '))}</span>` : ''}</td>${[1, 5, 15, 60].map((m) => cell(x.track ? x.track[m] : null)).join('')}<td class="n tiny">${x.entryRef && x.max ? `<span class="up">${pct((x.max / x.entryRef - 1) * 100, 2)}</span> / <span class="down">${pct((x.min / x.entryRef - 1) * 100, 2)}</span>` : '-'}</td></tr>`).join('') || '<tr><td colspan="8" class="mute">아직 기록 없음</td></tr>'}
    </table></div>`;
    const cl = st.cancelLog || [];
    html += `<div class="card small"><b>신호 후 급변 취소</b> <span class="tiny mute">이번 실행 ${cl.length}건 · 기준: 신호 후 3분 안 ±1% 초과 → 취소, 10분간 재신호 금지</span>${cl.slice(0, 8).map((c) => `<div class="tiny mute">${dateTime(c.t).slice(-5)} ${esc(c.name)} ${c.move >= 0 ? '+' : ''}${c.move.toFixed(2)}%</div>`).join('')}</div>`;
  }
  // 6-2. 모의계좌 손익 구분: 부분 익절 실현 · 완전 청산 실현 · 미청산 평가
  {
    const P = Object.fromEntries([...st.scanner.markets.values()].filter((m) => m.price).map((m) => [m.code, m.price]));
    const accs = [['모의투자', st.paper], ['유입 신호 자동', st.inflowAcc], ...Object.entries(st.patterns).map(([k, a]) => [k, a]), ...Object.entries(st.cmpAcc || {}).map(([k, a]) => [k, a])];
    const row = ([label, acc]) => {
      const open = new Set(Object.keys(acc.positions));
      let partial = 0, full = 0, fees = 0;
      for (const t of acc.trades) { if (t.side !== 'sell') continue; fees += t.fee || 0; if (open.has(t.code) && t.time >= (acc.positions[t.code].openedAt || 0)) partial += t.pnl || 0; else full += t.pnl || 0; }
      let unreal = 0;
      for (const p of Object.values(acc.positions)) { const px = P[p.code]; if (px) unreal += p.qty * px * (1 - st.settings.feePct / 100) - p.costBasis; }
      return `<tr><td class="small">${esc(label)}</td><td class="n ${cls(full)}">${won(full)}</td><td class="n ${cls(partial)}">${won(partial)}</td><td class="n ${cls(unreal)}">${won(unreal)}</td><td class="n ${cls(full + partial + unreal)}">${won(full + partial + unreal)}</td><td class="n">${Object.keys(acc.positions).length}</td></tr>`;
    };
    html += `<div class="section-title"><span>6-2. 모의계좌 손익 구분</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>계좌</th><th class="n">완전 청산 실현</th><th class="n">부분 익절 실현 (보유 중)</th><th class="n">미청산 평가</th><th class="n">합계</th><th class="n">보유</th></tr>${accs.filter(([, a]) => a).map(row).join('')}</table><div class="tiny mute" style="margin-top:6px">모두 수수료·슬리피지 차감. 미청산 평가는 현재 체결가 × (1 − 수수료) 기준이며 실제로 팔면 호가에 따라 더 낮을 수 있습니다.</div></div>`;
  }
  // 6-3. 점수 구성 요소와 실제 수익률의 관계 (v1.3.4부터 기록)
  {
    const rs = st.signals.all().filter((x) => x.cfg === cfg && x.parts && x.track && x.track[15] !== undefined);
    const keys = [...new Set(rs.flatMap((x) => Object.keys(x.parts).filter((k) => k !== 'setup')))];
    const corr = (a, b) => { const n = a.length; if (n < 10) return null; const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return va && vb ? c / Math.sqrt(va * vb) : null; };
    const rowsH = keys.map((k) => {
      const xs = rs.filter((x) => typeof x.parts[k] === 'number');
      const a = xs.map((x) => x.parts[k]);
      const r15 = corr(a, xs.map((x) => x.track[15])), r60x = xs.filter((x) => x.trackBtc && x.trackBtc[60] !== undefined);
      const rb = corr(r60x.map((x) => x.parts[k]), r60x.map((x) => x.trackBtc[60]));
      return `<tr><td class="small">${esc(k)}</td><td class="n">${xs.length}</td><td class="n">${r15 == null ? '-' : r15.toFixed(2)}</td><td class="n">${rb == null ? '-' : rb.toFixed(2)}</td></tr>`;
    }).join('');
    html += `<div class="section-title"><span>6-3. 점수 구성 요소 ↔ 실제 수익률 상관계수</span><span class="tiny mute">${rs.length}건</span></div><div class="card" style="overflow-x:auto"><div class="small sub">-1~+1. 0에 가까우면 그 항목은 수익률을 설명하지 못합니다. 「BTC 대비」는 시장 전체 등락을 뺀 초과 수익 기준입니다. 표본 10건 미만은 표시하지 않습니다.</div><table class="t"><tr><th>항목</th><th class="n">표본</th><th class="n">15분 수익률</th><th class="n">60분 BTC 대비</th></tr>${rowsH || '<tr><td colspan="4" class="mute">v1.3.4부터 기록 — 수집 중</td></tr>'}</table></div>`;
  }
  // 7. 방식 비교 모의계좌
  const cmpRow = (k, label) => { const acc = st.cmpAcc[k]; const x = outcomeStats(acc.closed.filter((c) => c.cfg === cfg).map((c) => (c.ret || 0) * 100)); const all = (st.cmpStats || {})[k] || acc.stats({}, s); const sg = study.find((y) => y.key === (k === 'cmpNew' ? 'candNew' : 'candLegacy')); return `<tr><td class="small">${label}</td><td class="n">${x.settled}</td><td class="n ${cls(x.expectancy)}">${x.expectancy != null ? pct(x.expectancy, 3) : '-'}</td><td class="n">${x.winRate != null ? x.winRate.toFixed(0) + '%' : '-'}</td><td class="n">${pf(x.pf)}</td><td class="n ${cls(all.cumRet)}">${pct(all.cumRet)}</td><td class="n">${(acc.cancels || []).length}</td><td class="n small">${sg ? `${sg.settled}건 ${sg.expectancy != null ? pct(sg.expectancy, 2) : ''}` : '-'}</td></tr>`; };
  html += `<div class="section-title"><span>7. 기존 방식 vs 새 방식 — 독립 모의계좌 (실제 모의 체결)</span></div>
  <div class="notice">두 방식 각각 「게이트 외 모든 조건 충족」이 새로 시작되는 순간 별도 계좌(원금 ${won(s.paperCapital)}, 1회 ${won(s.paperOrderAmount)})로 자동 진입합니다. ${s.execDelaySec}초 뒤 재검증(시세 신선도·BTC 급락·대기 중 +1% 초과 급등 시 취소), 청산은 분할 익절 계획·일일 손실 단계 동일. <b>연구용이며 실전 신호가 아닙니다.</b></div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>방식</th><th class="n">거래</th><th class="n">기대수익</th><th class="n">승률</th><th class="n">PF</th><th class="n">계좌 수익률</th><th class="n">진입 취소</th><th class="n">신호 성과</th></tr>
    ${cmpRow('cmpNew', '새 방식 (전략별 평가)')}${cmpRow('cmpLegacy', '기존 방식 (단일 점수표)')}
    ${['vRotation', 'vTrend', 'vVolBreakout'].filter((k) => st.cmpAcc[k]).map((k) => cmpRow(k, { vRotation: '전용 검증: 알트 순환매', vTrend: '전용 검증: 중기 추세 추종', vVolBreakout: '전용 검증: 거래량 돌파' }[k])).join('')}
  </table><div class="btns"><button class="btn sm" data-action="csv" data-which="cmpNew">새 방식 CSV</button><button class="btn sm" data-action="csv" data-which="cmpLegacy">기존 방식 CSV</button></div></div>`;
  // 5. 긴급 분석 기록
  const sec = (a, b) => (a && b ? Math.round((b - a) / 1000) + '초' : '-');
  html += `<div class="section-title"><span>8. 고득점 유입 → 긴급 분석 소요 시간</span></div>
  <div class="notice">유입 점수 60점 이상 종목이 나타나면(기준선 잠정 포함) 대기 없이 정밀 분석 대상에 넣고(최대 2종목), 분봉을 가장 먼저 요청합니다. 아래는 실제 소요 시간 기록입니다. 업비트 호출 제한(10초당 1회) 때문에 1분봉 수신까지 최소 수 초~수십 초가 걸립니다.</div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>신호 시각</th><th>종목</th><th class="n">유입</th><th class="n">등락</th><th class="n">대상 투입</th><th class="n">1분봉 수신</th><th class="n">분석 완료</th></tr>
    ${st.fastLog.slice(0, 15).map((x) => `<tr><td class="small">${dateTime(x.t)}</td><td>${esc(x.name)}${x.early ? ' <span class="badge candidate">선행</span>' : ''}${x.provisional ? ' <span class="badge">잠정</span>' : ''}</td><td class="n">${x.score}</td><td class="n ${cls(x.change)}">${pct(x.change)}</td><td class="n">${x.wasDeep ? '이미 대상' : sec(x.t, x.addedAt)}</td><td class="n">${sec(x.t, x.c1At)}</td><td class="n">${sec(x.t, x.analysisAt)}</td></tr>`).join('') || '<tr><td colspan="7" class="mute">아직 고득점 유입 종목이 없습니다</td></tr>'}
  </table></div>`;
  // 6. 유입 신호 성과
  const inf = study.find((x) => x.key === 'inflow60');
  const tk = st.signals.summary(s, (x) => x.strategy, (x) => x.strategy === 'inflowTick' && x.cfg === cfg).find((x) => x.key === 'inflowTick');
  const ia = st.inflowStats || st.inflowAcc.stats({}, s);
  const ic = outcomeStats(st.inflowAcc.closed.filter((c) => c.cfg === cfg).map((c) => (c.ret || 0) * 100));
  html += `<div class="section-title"><span>9. 유입 신호 수익성 — 급등 초기 포착 검증 (성공·실패 모두)</span></div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>구분</th><th class="n">결과</th>${CHECKPOINTS.slice(0, 5).map((m) => `<th class="n">${m}분</th>`).join('')}<th class="n">기대수익</th><th class="n">승률</th></tr>
    ${[['유입 60점 이상', inf], ['선행 거래량 (50점 이상)', tk]].map(([l, g]) => `<tr><td class="small">${l}</td><td class="n">${g ? `${g.settled}/${g.count}` : '0'}</td>${CHECKPOINTS.slice(0, 5).map((m) => `<td class="n ${cls(g && g.avg[m])}">${g && g.avg[m] != null ? pct(g.avg[m]) : '-'}</td>`).join('')}<td class="n ${cls(g && g.expectancy)}">${g && g.expectancy != null ? pct(g.expectancy, 3) : '-'}</td><td class="n">${g && g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td></tr>`).join('')}
  </table><div class="tiny mute" style="margin-top:6px">체크포인트 수익률 = 진입 기준가(신호 ${s.execDelaySec}초 뒤 관측가) 대비, 비용 차감 평균. 개별 기록과 CSV는 「매매 기록 → 신호 성과」.</div>
  <div class="small bold" style="margin-top:12px">유입 신호 전용 모의계좌 (실제 모의 체결, 연구용 — 실전 신호 아님)</div>
  <div class="grid3" style="margin-top:8px">
    <div class="kv"><div class="k">거래</div><div class="v num">${ic.settled}회</div></div>
    <div class="kv"><div class="k">기대수익 (거래당)</div><div class="v num ${cls(ic.expectancy)}">${ic.expectancy != null ? pct(ic.expectancy, 3) : '-'}</div></div>
    <div class="kv"><div class="k">계좌 수익률</div><div class="v num ${cls(ia.cumRet)}">${pct(ia.cumRet)}</div></div>
    <div class="kv"><div class="k">승률 / PF</div><div class="v num small">${ic.winRate != null ? ic.winRate.toFixed(0) + '%' : '-'} / ${pf(ic.pf)}</div></div>
    <div class="kv"><div class="k">연속 손실</div><div class="v num">${ic.maxLossStreak}회</div></div>
    <div class="kv"><div class="k">보유 · 취소</div><div class="v num small">${Object.keys(st.inflowAcc.positions).length}종목 · ${(st.inflowAcc.cancels || []).length}건</div></div>
  </div>
  <div class="tiny mute" style="margin-top:6px">진입: 유입 60점 이상(기준선 확정)·위험/제외/주의 종목 아님·5분 +3% 이하 → ${s.execDelaySec}초 뒤 재검증(시세 신선도, BTC 급락, 대기 중 +1% 초과 급등 시 취소) → 모의 ${won(s.paperOrderAmount)} 매수. 청산: 체결가 기준 익절 +${s.tp1Pct}%/+${s.tp2Pct}%·손절 -${s.slPct}%, 일일 손실 단계 동일 적용.</div>
  <div class="btns"><button class="btn sm" data-action="csv" data-which="inflowAuto">유입 모의계좌 CSV</button></div></div>`;
  return html;
}

function liveView(st) {
  const s = st.settings;
  const cfg = settingsVersion(s);
  const elig = st.signals.summary(s, (x) => x.strategy + '|' + x.tf, (x) => x.kind === 'eligible' && x.cfg === cfg);
  const scan = st.signals.summary(s, (x) => x.strategy + '|' + x.tf, (x) => x.kind === 'scan' && x.cfg === cfg);
  const find = (arr, k) => arr.find((g) => g.key === k);
  const all = st.signals.all().filter((x) => x.cfg === cfg);
  const invalid = all.filter((x) => x.invalid).length;
  let html = `<div class="notice"><span class="badge real">실시간 데이터</span> <b>신호 성과는 관측 가격 기준 가상 성과</b>입니다(실제 모의 체결 성과는 「PATTERN 계좌」). 진입 기준가 = 신호 후 ${s.execDelaySec}초 뒤 관측가, 청산 = 익절(+${s.tp1Pct}%)·손절(-${s.slPct}%) 감지 후 ${s.execDelaySec}초 뒤 관측가 (급락 시 손절가보다 불리한 실제 가격), 60분 안에 둘 다 아니면 60분 뒤 관측가. 슬리피지·수수료 양쪽 차감.<br>
  · <b>검증 대상</b>: 실제 매매 후보와 같은 조건으로 발생한 신호(진입 조건 충족)만. 위험·차단 종목 신호는 「탐색」으로 따로 집계<br>
  · <b>검증 불가</b>: 연결 중단·시세 미갱신이 10초 넘은 신호는 통계에서 제외 (현재 설정 버전 ${invalid}건)<br>
  · 같은 종목·전략의 중복 신호는 1건으로 집계 · 설정을 바꾸면 새 버전 표본으로 다시 셉니다 (버전 ${cfg})<br>
  · 현재 시장 국면: <b>${REGIME[st.regime] || '-'}</b></div>`;
  const rows = [];
  for (const k of Object.keys(STRATEGIES)) {
    if (STRATEGIES[k].pattern) continue;
    for (const tf of LIVE_TFS) rows.push([k, tf]);
  }
  html += `<div class="card" style="overflow-x:auto"><table class="t"><tr><th>전략 (분봉)</th><th>검증 상태</th><th class="n">결과/신호</th><th class="n">기대수익</th><th class="n">승률</th><th class="n">PF</th><th class="n">손익비</th><th class="n">낙폭</th><th class="n">연속손실</th><th class="n">불가/중복</th><th class="n">탐색 신호</th></tr>
    ${rows.map(([k, tf]) => { const g = find(elig, k + '|' + tf); const sc = find(scan, k + '|' + tf); const gate = st.gates[k + '|' + tf]; return `<tr><td class="small">${esc(STRATEGY[k])} (${tf}분)</td><td>${stateBadge(gate)}</td><td class="n">${g ? `${g.settled}/${g.count}` : '0'}</td><td class="n ${cls(g && g.expectancy)}">${g && g.expectancy != null ? pct(g.expectancy, 3) : '-'}</td><td class="n">${g && g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td><td class="n">${g ? pf(g.pf) : '-'}</td><td class="n">${g ? fx(g.avgRR, 2) : '-'}</td><td class="n down">${g && g.settled ? g.mddPct.toFixed(1) + '%p' : '-'}</td><td class="n">${g ? g.maxLossStreak : '-'}</td><td class="n small">${g ? `${g.invalid}/${g.dups}` : '-'}</td><td class="n small">${sc ? `${sc.settled}건 ${sc.expectancy != null ? pct(sc.expectancy, 2) : ''}` : '-'}</td></tr>`; }).join('')}
  </table><div class="tiny mute" style="margin-top:8px">탐색 신호는 참고용이며 검증 게이트에 쓰이지 않습니다.</div></div>`;
  const ins = find(st.signals.summary(s, (x) => x.strategy, (x) => x.strategy === 'inflowTick' && x.cfg === cfg), 'inflowTick');
  html += `<div class="card small"><b>자금 유입 초기 (실시간 체결, 참고용)</b> · 결과 ${ins ? ins.settled : 0}건 · 기대수익 ${ins && ins.expectancy != null ? pct(ins.expectancy, 3) : '-'} · 검증 불가 ${ins ? ins.invalid : 0}건</div>`;
  const sumE = st.signals.summary(s, (x) => x.strategy, (x) => x.kind === 'eligible' && x.cfg === cfg);
  html += `<div class="section-title"><span>신호 후 관측가 변화 (진입 조건 충족 신호, 비용 차감 평균)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>전략</th>${CHECKPOINTS.map((m) => `<th class="n">${m}분</th>`).join('')}</tr>
    ${sumE.map((g) => `<tr><td>${esc(STRATEGY[g.key] || g.key)}</td>${CHECKPOINTS.map((m) => `<td class="n ${cls(g.avg[m])}">${g.avg[m] != null ? pct(g.avg[m]) : '-'}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="7" class="mute">기록 없음</td></tr>'}</table></div>`;
  const hrs = st.signals.summary(s, (x) => String(x.hour), (x) => x.kind === 'eligible' && x.cfg === cfg);
  html += `<div class="section-title"><span>시간대별 (KST, 진입 조건 충족 신호)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>시</th><th class="n">결과</th><th class="n">기대수익</th><th class="n">승률</th></tr>
    ${hrs.sort((a, b) => a.key - b.key).map((g) => `<tr><td>${g.key}시</td><td class="n">${g.settled}</td><td class="n ${cls(g.expectancy)}">${g.expectancy != null ? pct(g.expectancy) : '-'}</td><td class="n">${g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
  const coins = st.signals.summary(s, (x) => x.name, (x) => x.kind === 'eligible' && x.cfg === cfg).filter((g) => g.settled).sort((a, b) => b.settled - a.settled).slice(0, 15);
  html += `<div class="section-title"><span>종목별 (결과 많은 순 15)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>종목</th><th class="n">결과</th><th class="n">기대수익</th><th class="n">승률</th></tr>
    ${coins.map((g) => `<tr><td>${esc(g.key)}</td><td class="n">${g.settled}</td><td class="n ${cls(g.expectancy)}">${pct(g.expectancy)}</td><td class="n">${g.winRate.toFixed(0)}%</td></tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
  return html;
}

function patternView(st) {
  const s = st.settings;
  const cfg = settingsVersion(s);
  let html = `<div class="notice"><span class="badge paper">전략별 독립 모의계좌 · 실제 모의 체결</span> PATTERN A·B·C는 각자 원금 ${won(s.capital)}의 가상 계좌입니다. <b>진입 조건 충족 신호</b>에서만 진입하며, 체결 지연 ${s.execDelaySec}초 뒤 시세 신선도·위험 종목·BTC 급락·추격·손익비·진입 범위를 다시 확인해 하나라도 어긋나면 진입을 취소하고 사유를 기록합니다. 청산은 신선한 시세가 있을 때만, 그 순간 관측가에 슬리피지 ${s.slippagePct}%·수수료 ${s.feePct}% 반영. 검증 기준: ${s.patternMinTrades}회 이상 + 기대수익>0 + PF>1 + 학습/검증 절반 모두>0 + 낙폭 ≥ -${s.gateMaxDDPct}%p + 연속 손실 ≤ ${s.gateMaxLossStreak} + 현재 국면 표본 ${s.gateMinRegime}건 이상. <b>모든 수치는 초기 가설입니다.</b></div>`;
  for (const k of ['patternA', 'patternB', 'patternC']) {
    const acc = st.patterns[k];
    const closed = acc.closed.filter((c) => c.cfg === cfg && c.eligible);
    const x = outcomeStats(closed.map((c) => (c.ret || 0) * 100));
    const all = st.patternStats ? st.patternStats[k] : acc.stats({}, s);
    const cancels = (acc.cancels || []).slice(-8).reverse();
    html += `<div class="card">
      <div class="row between"><b>${esc(STRATEGIES[k].name)}</b>${stateBadge(st.gates[k])}</div>
      <div class="tiny mute" style="margin:6px 0 10px">${esc(STRATEGIES[k].rule)}</div>
      <div class="bar"><i style="width:${Math.min(100, x.settled / s.patternMinTrades * 100)}%"></i></div>
      <div class="tiny mute" style="margin-top:4px">검증 표본 ${x.settled} / ${s.patternMinTrades}회 (현재 설정 버전) · 보유 ${Object.keys(acc.positions).length}종목 · 진입 취소 누적 ${(acc.cancels || []).length}건${st.monitor && st.monitor[k] && st.monitor[k].length ? ` · <span class="down">감시 중단 ${st.monitor[k].length}종목</span>` : ''}</div>
      <div class="grid3" style="margin-top:12px">
        <div class="kv"><div class="k">계좌 누적 수익률</div><div class="v num ${cls(all.cumRet)}">${pct(all.cumRet)}</div></div>
        <div class="kv"><div class="k">기대수익 (거래당)</div><div class="v num ${cls(x.expectancy)}">${x.expectancy != null ? pct(x.expectancy, 3) : '-'}</div></div>
        <div class="kv"><div class="k">학습 / 검증 절반</div><div class="v num small">${x.expFirst != null ? pct(x.expFirst, 2) : '-'} / ${x.expSecond != null ? pct(x.expSecond, 2) : '-'}</div></div>
        <div class="kv"><div class="k">승률</div><div class="v num">${x.winRate != null ? x.winRate.toFixed(1) + '%' : '-'}</div></div>
        <div class="kv"><div class="k">평균 손익비</div><div class="v num">${fx(x.avgRR, 2)}</div></div>
        <div class="kv"><div class="k">PF</div><div class="v num">${pf(x.pf)}</div></div>
        <div class="kv"><div class="k">누적 낙폭 (거래 합)</div><div class="v num down">${x.settled ? x.mddPct.toFixed(2) + '%p' : '-'}</div></div>
        <div class="kv"><div class="k">최대 연속 손실</div><div class="v num">${x.maxLossStreak}회</div></div>
        <div class="kv"><div class="k">계좌 MDD / 수수료</div><div class="v num small">${pct(all.mdd, 2, false)} / ${won(all.fees)}</div></div>
      </div>
      ${cancels.length ? `<div class="small bold" style="margin-top:12px">최근 진입 취소</div><table class="t">${cancels.map((c) => `<tr><td class="small">${dateTime(c.t)}</td><td class="small">${esc(c.name)}</td><td class="small">${esc(c.reason)}</td></tr>`).join('')}</table>` : ''}
      <div class="btns"><button class="btn sm" data-action="csv" data-which="${k}">CSV 내보내기</button></div>
    </div>`;
  }
  html += `<div class="notice">PATTERN A는 매수·매도 구분 체결과 호가 데이터가 필요해 <b>과거 백테스트를 하지 않습니다</b>. PATTERN B·C의 과거 백테스트는 캔들 조건만으로 검증하며, 실시간 호가·체결 필터는 과거 결과에 반영되지 않습니다.</div>
  <button class="btn block" data-action="reset-patterns">PATTERN 모의계좌 초기화</button>`;
  return html;
}

function backtestView(st) {
  const L = st.lab;
  const s = st.settings;
  const opts = [...st.scanner.markets.values()].filter((m) => m.vol24).sort((a, b) => b.vol24 - a.vol24).slice(0, 60);
  const est = Math.ceil(L.bars / 200) * L.units.length * (L.market === 'KRW-BTC' ? 1 : 2) * 10.5;
  let html = `<div class="notice"><span class="badge bt">과거 데이터 백테스트</span> 업비트 과거 분봉으로 고정 규칙 전략 ${Object.values(STRATEGIES).filter((x) => !x.liveOnly).length}종 × 청산 방식 ${Object.keys(EXITS).length}종을 검증합니다. 실시간 모의투자 결과와 섞이지 않습니다.</div>
  <div class="card">
    <div class="field"><label>종목</label><select id="labMarket">${opts.map((m) => `<option value="${m.code}" ${m.code === L.market ? 'selected' : ''}>${esc(m.name)} (${m.symbol})</option>`).join('')}</select></div>
    <div class="field"><label>분봉 비교</label><div class="row wrap" style="justify-content:flex-end">${TIMEFRAMES.map((t) => `<label class="small row" style="gap:4px"><input type="checkbox" data-lab-unit="${t.unit}" ${L.units.includes(t.unit) ? 'checked' : ''}>${t.label}</label>`).join('')}</div></div>
    <div class="field"><label>기간 (분봉별 봉 개수)</label><select id="labBars">${[600, 1000, 2000].map((b) => `<option value="${b}" ${b === L.bars ? 'selected' : ''}>${b}봉</option>`).join('')}</select></div>
    <div class="tiny mute">예상 소요: 약 ${Math.ceil(est / 60)}분 (업비트 호출 제한 10초당 1회). 진행 중에는 앱을 화면에 띄워 두세요.</div>
    <button class="btn primary block" style="margin-top:12px" data-action="run-lab" ${L.running ? 'disabled' : ''}>${L.running ? `${esc(L.label)} (${Math.round(L.progress * 100)}%)` : '백테스트 실행'}</button>
    ${L.running ? `<div class="bar" style="margin-top:8px"><i style="width:${L.progress * 100}%"></i></div>` : ''}
  </div>`;
  if (L.error) html += `<div class="notice danger">${esc(L.error)}</div>`;
  const runs = labRuns();
  if (runs.length) {
    const sel = runs.find((r) => r.id === L.runId) || runs[0];
    html += `<div class="section-title"><span>실행 기록 (전체 보존)</span><button class="btn sm" data-action="clear-lab">전체 삭제</button></div>
    <div class="seg">${runs.map((r) => `<button data-action="lab-run-select" data-id="${r.id}" class="${r.id === sel.id ? 'on' : ''}">${dateTime(r.t)} ${esc(r.market.replace('KRW-', ''))}</button>`).join('')}</div>`;
    html += runView(sel, s);
  }
  return html;
}

function runView(run, s) {
  const u = run.settingsUsed;
  const changed = ['tp1Pct', 'tp2Pct', 'slPct', 'feePct', 'slippagePct', 'firstEntry'].filter((k) => u[k] !== s[k]);
  let html = `<div class="notice">실행 설정: 손절 ${u.slPct}% · 익절 ${u.tp1Pct}%/${u.tp2Pct}% · 수수료 ${u.feePct}% · 슬리피지 ${u.slippagePct}% · 거래당 ${won(u.firstEntry)}${changed.length ? `<br><b class="up">현재 설정과 다름 (${changed.join(', ')}) — 설정 변경 전 결과입니다</b>` : ''}<br>정렬: 수수료 차감 후 거래당 기대수익률 높은 순 (승률 순 아님) · 생존 편향: 현재 상장 종목만 검증 가능 · 같은 봉 손절·익절 동시 도달 시 손절 우선 · 다음 봉 시가 진입</div>`;
  for (const r of run.results) {
    if (r.error) { html += `<div class="notice danger">${labelOf(r.unit)}: ${esc(r.error)}</div>`; continue; }
    const rows = r.rows.slice().sort((a, b) => (b.expectancy ?? -999) - (a.expectancy ?? -999));
    const rc = r.regimeCount; const tot = rc.up + rc.side + rc.down;
    html += `<div class="section-title"><span>${labelOf(r.unit)}봉 · ${dateTime(r.from)}~${dateTime(r.to)}</span><span class="tiny mute">${r.bars}봉 · 상승장 ${Math.round(rc.up / tot * 100)}% 횡보 ${Math.round(rc.side / tot * 100)}% 하락 ${Math.round(rc.down / tot * 100)}%</span></div>
    <div class="card" style="overflow-x:auto"><table class="t">
      <tr><th>전략</th><th>청산</th><th class="n">거래</th><th class="n">기대수익</th><th class="n">승률</th><th class="n">손익비</th><th class="n">PF</th><th class="n">순수익률</th><th class="n">MDD</th><th class="n">연속손실</th><th class="n">보유(분)</th><th class="n">거래량배수</th><th class="n">최대↑/↓</th><th class="n">비용</th><th class="n">무작위 대비</th><th class="n">WF 검증</th></tr>
      <tr><td colspan="2"><b>단순 보유</b></td><td class="n">1</td><td class="n">-</td><td class="n">-</td><td class="n">-</td><td class="n">-</td><td class="n ${cls(r.hold.netRet)}">${pct(r.hold.netRet)}</td><td colspan="8" class="small mute">같은 금액 보유, 가격 변화 ${pct(r.hold.priceRet)}</td></tr>
      ${rows.map((x) => `<tr><td class="small">${esc(STRATEGIES[x.strategy].name)}</td><td class="small">${EXITS[x.exit].name}</td><td class="n">${x.count}</td><td class="n ${cls(x.expectancy)}">${x.expectancy != null ? pct(x.expectancy, 3) : '-'}</td><td class="n">${x.winRate != null ? x.winRate.toFixed(0) + '%' : '-'}</td><td class="n">${fx(x.avgRR, 2)}</td><td class="n">${pf(x.pf)}</td><td class="n ${cls(x.netRet)}">${pct(x.netRet)}</td><td class="n down">${pct(x.mdd, 1, false)}</td><td class="n">${x.maxLossStreak}</td><td class="n">${fx(x.avgHoldMin, 0)}</td><td class="n">${fx(x.avgVolMult, 1)}</td><td class="n small">${x.count ? `<span class="up">${pct(x.avgMfe, 1)}</span>/<span class="down">${pct(x.avgMae, 1)}</span>` : '-'}</td><td class="n">${won(x.fees + x.slip)}</td><td class="n">${x.beatRandomPct != null ? x.beatRandomPct.toFixed(0) + '%' : '-'}</td><td class="n small">${x.wf.oosPositive}/3 · ${won(x.wf.adoptedNet, true)}</td></tr>`).join('')}
    </table>
    <div class="tiny mute" style="margin-top:8px">무작위 대비 = 같은 횟수·같은 청산 규칙의 무작위 진입 100회 중 이 전략보다 성과가 낮았던 비율 (95% 이상이어야 우연보다 낫다고 볼 여지). WF 검증 = 4구간 Walk-forward에서 검증 구간 수익이 양수였던 횟수 / 학습 구간 통과 시에만 채택한 검증 구간 손익 합계. 거래 30회 미만은 통계적으로 신뢰하기 어렵습니다.</div></div>`;
    // 국면별 (손익비 1:2 기준)
    const r2 = rows.filter((x) => x.exit === 'rr2');
    html += `<div class="card" style="overflow-x:auto"><div class="small bold" style="margin-bottom:6px">시장 국면별 기대수익 (손익비 1:2 청산 기준)</div><table class="t"><tr><th>전략</th>${Object.values(REGIME).map((g) => `<th class="n">${g}</th>`).join('')}</tr>
      ${r2.map((x) => `<tr><td class="small">${esc(STRATEGIES[x.strategy].name)}</td>${Object.keys(REGIME).map((g) => { const m = x.regimes[g]; return `<td class="n ${cls(m.expectancy)}">${m.count ? pct(m.expectancy, 2) + `<div class="tiny mute">${m.count}회</div>` : '-'}</td>`; }).join('')}</tr>`).join('')}</table></div>`;
    // 시간대별
    if (r.hours) {
      const tot2 = Array.from({ length: 24 }, (_, h) => Object.values(r.hours).reduce((a, arr) => ({ n: a.n + arr[h].n, r: a.r + arr[h].r }), { n: 0, r: 0 }));
      html += `<div class="card" style="overflow-x:auto"><div class="small bold" style="margin-bottom:6px">진입 시간대별 평균 순수익률 (KST, 전 전략 합산, 1:2 청산)</div><table class="t"><tr>${tot2.map((_, h) => `<th class="n">${h}</th>`).join('')}</tr><tr>${tot2.map((x) => `<td class="n tiny ${cls(x.n ? x.r / x.n : 0)}">${x.n ? (x.r / x.n).toFixed(2) : '-'}<div class="mute">${x.n}</div></td>`).join('')}</tr></table></div>`;
    }
  }
  return html;
}

// MORNING 9: 오전 9시 전후 패턴 분류 · 진입 규칙 백테스트 (성공·실패 모두 기록, 미검증 — 실전 추천 아님)
function morning9View(st) {
  const cases = m9Cases();
  const sm = m9Sum(cases);
  const M = st.m9 || {};
  const pf = (v) => (v == null ? '-' : v === Infinity ? '∞' : v.toFixed(2));
  const row = (k, r) => `<tr><td class="small">${esc(M9R[k])}</td><td class="n">${r.n || 0}</td><td class="n">${r.n ? r.winRate.toFixed(0) + '%' : '-'}</td><td class="n ${cls(r.expectancy)}">${r.n ? pct(r.expectancy, 2) : '-'}</td><td class="n ${cls(r.net)}">${r.n ? pct(r.net, 1) : '-'}</td><td class="n small"><span class="up">${r.avgWin != null ? pct(r.avgWin, 2) : '-'}</span> / <span class="down">${r.avgLoss != null ? pct(r.avgLoss, 2) : '-'}</span></td><td class="n">${r.n ? pf(r.pf) : '-'}</td><td class="n down">${r.n ? r.mdd.toFixed(1) + '%p' : '-'}</td><td class="n">${r.n ? r.maxLossStreak : '-'}</td></tr>`;
  let html = `<div class="notice">오전 8:30~10:00(KST) 1분봉으로 하루·종목마다 패턴을 분류하고, 네 가지 진입 규칙을 백테스트합니다. 진입은 신호 확정 <b>다음 봉 시가</b>, 같은 봉에서 손절·익절이 함께 닿으면 손절 우선, 청산은 분할 익절 계획(+${st.settings.tp1Pct}% 50% / +${st.settings.tp2Pct}% / -${st.settings.slPct}%) 또는 10:30 시간 청산, 수수료·슬리피지 양방향 차감. 성공·실패를 모두 기록합니다. 1분봉만 쓰므로 실제 체결과 차이가 있을 수 있습니다. <b>검증 전 — 실전 추천에 쓰지 않습니다.</b></div>`;
  html += `<div class="card"><div class="row between"><b>기록</b><span class="tiny mute">${sm.cases}건 · ${sm.days}일 · ${sm.markets}종목</span></div>
    <div class="small sub" style="margin-top:6px">무인 실행기(Mac)가 매일 10:41 이후 거래대금 상위 종목을 자동으로 수집합니다. 아이폰에서는 업비트 호출 제한(10초당 1회) 때문에 소량만 수집하세요.</div>
    ${M.running ? `<div class="small" style="margin-top:8px">수집 중: ${esc(M.label || '')}</div><div class="bar"><i style="width:${(M.progress || 0) * 100}%"></i></div>` : `<div class="btns"><button class="btn sm" data-action="m9run">거래대금 상위 2종목 · 최근 10일 수집 (약 4분)</button></div>`}
    ${M.error ? `<div class="notice danger small">${esc(M.error)}</div>` : ''}</div>`;
  html += `<div class="section-title"><span>진입 규칙별 성과 (순수익률, 거래당 같은 금액 가정)</span></div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>규칙</th><th class="n">거래</th><th class="n">승률</th><th class="n">기대수익</th><th class="n">순수익 합계</th><th class="n">평균 이익/손실</th><th class="n">PF</th><th class="n">최대 낙폭</th><th class="n">최대 연속 손실</th></tr>
    ${Object.keys(M9R).map((k) => row(k, sm.rules[k])).join('')}</table>
  <div class="small bold" style="margin-top:10px">9시 전후 거래량 급증(기준 3배 이상)인 날만</div>
  <table class="t">${Object.keys(M9R).map((k) => row(k, sm.surgeRules[k])).join('')}</table>
  <div class="tiny mute" style="margin-top:6px">거래 30건 미만은 판단하지 마세요. 규칙이 실전 신호가 되려면 검증 게이트와 같은 조건(표본·기대수익·앞뒤 절반·낙폭·연속 손실)을 별도로 통과해야 합니다.</div></div>`;
  html += `<div class="section-title"><span>패턴 분포</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>패턴</th><th class="n">건수</th><th class="n">비중</th><th class="n">9시→10시 평균</th><th class="n">거래량 급증 동반</th></tr>
    ${Object.keys(M9P).map((k) => { const g = sm.patterns[k] || { n: 0, ret10: 0, surge: 0 }; return `<tr><td class="small">${esc(M9P[k])}</td><td class="n">${g.n}</td><td class="n">${sm.cases ? (g.n / sm.cases * 100).toFixed(0) + '%' : '-'}</td><td class="n ${cls(g.n ? g.ret10 / g.n : null)}">${g.n ? pct(g.ret10 / g.n, 2) : '-'}</td><td class="n">${g.n ? (g.surge / g.n * 100).toFixed(0) + '%' : '-'}</td></tr>`; }).join('')}</table></div>`;
  const recent = cases.filter((c) => c.ok !== false).slice(-20).reverse();
  html += `<div class="section-title"><span>최근 사례 (성공·실패 모두)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>날짜</th><th>종목</th><th>패턴</th><th class="n">첫 상승</th><th class="n">거래 배수</th><th>진입 결과</th></tr>
    ${recent.map((c) => `<tr><td class="tiny">${esc(c.day)}</td><td class="small">${esc(c.market.replace('KRW-', ''))}</td><td class="tiny">${esc(M9P[c.pattern] || c.pattern)}</td><td class="n ${cls(c.rise1)}">${pct(c.rise1, 2)}</td><td class="n">${c.volMult == null ? '-' : c.volMult.toFixed(1) + '배'}</td><td class="tiny">${c.trades.map((t) => `<span class="${t.ret > 0 ? 'up' : 'down'}">${esc({ chase: '추격', second: '2차', range: '횡보', delayed: '지연' }[t.rule])} ${pct(t.ret, 2)} (${esc(t.exitKind)})</span>`).join('<br>') || '<span class="mute">진입 없음</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">아직 기록 없음</td></tr>'}</table></div>`;
  return html;
}
