// 전략 성적표 화면
import { won, pct, cls, fx, esc, dateTime } from './format.js';
import { STRATEGIES, EXITS, TIMEFRAMES, REGIME, labRuns, labelOf } from './lab.js';
import { CHECKPOINTS, STRATEGY } from './signals.js';

const stateBadge = (g) => !g ? '' : `<span class="badge ${g.state === 'approved' ? 'real' : g.state === 'rejected' ? 'risk' : 'wait'}">${esc(g.label)}</span>`;
const pf = (v) => (v == null ? '-' : v === Infinity ? '∞' : v.toFixed(2));

export function scorecard(st) {
  const seg = st.labSeg || 'live';
  let html = `<div class="seg" data-seg="labSeg">${[['live', '실시간 검증'], ['patterns', 'PATTERN 계좌'], ['backtest', '과거 백테스트']].map(([k, l]) => `<button data-val="${k}" class="${seg === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (seg === 'live') return html + liveView(st);
  if (seg === 'patterns') return html + patternView(st);
  return html + backtestView(st);
}

function liveView(st) {
  const s = st.settings;
  const sum = st.signals.summary(s);
  const by = Object.fromEntries(sum.map((g) => [g.key, g]));
  let html = `<div class="notice"><span class="badge real">실시간 데이터</span> 앱이 실행 중일 때 실제 업비트 시세로 기록한 신호 성과입니다. 수익률은 왕복 수수료·슬리피지 차감 후 값이며, 결과 = 60분 안에 익절가(+${s.tp1Pct}%)·손절가(-${s.slPct}%) 중 먼저 닿은 값, 둘 다 아니면 60분 뒤 가격.<br>실전 매매 후보에는 <b>검증 통과</b> 전략만 사용됩니다 (일반 전략 ${s.gateMinSignals}건 이상 · PATTERN ${s.patternMinTrades}회 이상, 기대수익 > 0, PF > 1). 현재 시장 국면: <b>${REGIME[st.regime] || '-'}</b></div>`;
  html += `<div class="card" style="overflow-x:auto"><table class="t"><tr><th>전략</th><th>검증 상태</th><th class="n">결과/신호</th><th class="n">기대수익</th><th class="n">승률</th><th class="n">PF</th><th class="n">최대↑/↓</th></tr>
    ${[...Object.keys(STRATEGIES), 'inflowTick'].map((k) => { const g = by[k]; return `<tr><td>${esc(STRATEGY[k])}</td><td>${stateBadge(st.gates[k]) || '<span class="mute small">참고용 (게이트 미사용)</span>'}</td><td class="n">${g ? `${g.settled}/${g.count}` : '0'}</td><td class="n ${cls(g && g.expectancy)}">${g && g.expectancy != null ? pct(g.expectancy, 3) : '-'}</td><td class="n">${g && g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td><td class="n">${g ? pf(g.pf) : '-'}</td><td class="n small">${g && g.avgMfe != null ? `<span class="up">${pct(g.avgMfe, 2)}</span><br><span class="down">${pct(g.avgMae, 2)}</span>` : '-'}</td></tr>`; }).join('')}
  </table></div>`;
  // 체크포인트별
  html += `<div class="section-title"><span>신호 후 가격 변화 (평균, 비용 차감)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>전략</th>${CHECKPOINTS.map((m) => `<th class="n">${m}분</th>`).join('')}</tr>
    ${sum.map((g) => `<tr><td>${esc(STRATEGY[g.key] || g.key)}</td>${CHECKPOINTS.map((m) => `<td class="n ${cls(g.avg[m])}">${g.avg[m] != null ? pct(g.avg[m]) : '-'}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="7" class="mute">기록 없음</td></tr>'}</table></div>`;
  // 국면별
  const reg = st.signals.summary(s, (x) => x.strategy + '|' + x.regime);
  html += `<div class="section-title"><span>시장 국면별 기대수익</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>전략</th>${Object.values(REGIME).map((r) => `<th class="n">${r}</th>`).join('')}</tr>
    ${sum.map((g) => `<tr><td>${esc(STRATEGY[g.key] || g.key)}</td>${Object.keys(REGIME).map((r) => { const x = reg.find((y) => y.key === g.key + '|' + r); return `<td class="n ${cls(x && x.expectancy)}">${x && x.expectancy != null ? pct(x.expectancy) + `<div class="tiny mute">${x.settled}건</div>` : '-'}</td>`; }).join('')}</tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
  // 시간대별 · 종목별
  const hrs = st.signals.summary(s, (x) => String(x.hour));
  html += `<div class="section-title"><span>시간대별 (KST, 전체 전략)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>시</th><th class="n">결과</th><th class="n">기대수익</th><th class="n">승률</th></tr>
    ${hrs.sort((a, b) => a.key - b.key).map((g) => `<tr><td>${g.key}시</td><td class="n">${g.settled}</td><td class="n ${cls(g.expectancy)}">${g.expectancy != null ? pct(g.expectancy) : '-'}</td><td class="n">${g.winRate != null ? g.winRate.toFixed(0) + '%' : '-'}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
  const coins = st.signals.summary(s, (x) => x.name).filter((g) => g.settled).sort((a, b) => b.settled - a.settled).slice(0, 15);
  html += `<div class="section-title"><span>종목별 (결과 많은 순 15)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>종목</th><th class="n">결과</th><th class="n">기대수익</th><th class="n">승률</th></tr>
    ${coins.map((g) => `<tr><td>${esc(g.key)}</td><td class="n">${g.settled}</td><td class="n ${cls(g.expectancy)}">${pct(g.expectancy)}</td><td class="n">${g.winRate.toFixed(0)}%</td></tr>`).join('') || '<tr><td colspan="4" class="mute">기록 없음</td></tr>'}</table></div>`;
  return html;
}

function patternView(st) {
  const s = st.settings;
  let html = `<div class="notice"><span class="badge paper">전략별 독립 모의계좌</span> PATTERN A·B·C는 각자 원금 ${won(s.capital)}의 가상 계좌로 신호마다 자동 진입·청산합니다. 체결 지연 ${s.execDelaySec}초, 슬리피지 ${s.slippagePct}%, 수수료 ${s.feePct}%, 일일 손실 단계·수익 보호 규칙을 똑같이 적용합니다. 검증 기준: ${s.patternMinTrades}회 이상 거래 + 전체·앞 절반(학습)·뒤 절반(검증) 기대수익 > 0 + PF > 1. <b>모든 수치는 초기 가설이며 확정 공식이 아닙니다.</b></div>`;
  for (const k of ['patternA', 'patternB', 'patternC']) {
    const acc = st.patterns[k];
    const x = st.patternStats ? st.patternStats[k] : acc.stats({}, s);
    const tr = st.signals.summary(s, (y) => y.strategy, (y) => y.strategy === k)[0];
    html += `<div class="card">
      <div class="row between"><b>${esc(STRATEGIES[k].name)}</b>${stateBadge(st.gates[k])}</div>
      <div class="tiny mute" style="margin:6px 0 10px">${esc(STRATEGIES[k].rule)}</div>
      <div class="bar"><i style="width:${Math.min(100, x.closedCount / s.patternMinTrades * 100)}%"></i></div>
      <div class="tiny mute" style="margin-top:4px">거래 ${x.closedCount} / ${s.patternMinTrades}회 · 보유 ${Object.keys(acc.positions).length}종목</div>
      <div class="grid3" style="margin-top:12px">
        <div class="kv"><div class="k">누적 수익률</div><div class="v num ${cls(x.cumRet)}">${pct(x.cumRet)}</div></div>
        <div class="kv"><div class="k">기대수익 (거래당)</div><div class="v num ${cls(x.expectancy)}">${x.expectancy != null ? pct(x.expectancy, 3) : '-'}</div></div>
        <div class="kv"><div class="k">학습 / 검증 구간</div><div class="v num small">${x.expFirst != null ? pct(x.expFirst, 2) : '-'} / ${x.expSecond != null ? pct(x.expSecond, 2) : '-'}</div></div>
        <div class="kv"><div class="k">승률</div><div class="v num">${x.winRate != null ? x.winRate.toFixed(1) + '%' : '-'}</div></div>
        <div class="kv"><div class="k">평균 손익비</div><div class="v num">${fx(x.avgRR, 2)}</div></div>
        <div class="kv"><div class="k">PF</div><div class="v num">${pf(x.pf)}</div></div>
        <div class="kv"><div class="k">최대 낙폭</div><div class="v num down">${pct(x.mdd, 2, false)}</div></div>
        <div class="kv"><div class="k">최대 연속 손실</div><div class="v num">${x.maxLossStreak}회</div></div>
        <div class="kv"><div class="k">누적 수수료</div><div class="v num">${won(x.fees)}</div></div>
      </div>
      ${tr ? `<div class="tiny sub" style="margin-top:10px">신호 후 평균 변화: ${CHECKPOINTS.slice(0, 5).map((m) => `${m}분 ${tr.avg[m] != null ? pct(tr.avg[m]) : '-'}`).join(' · ')}</div>` : ''}
      <div class="btns"><button class="btn sm" data-action="csv" data-which="${k}">CSV 내보내기</button></div>
    </div>`;
  }
  html += `<div class="notice">PATTERN A는 매수·매도 구분 체결과 호가 데이터가 필요해 <b>과거 백테스트를 하지 않습니다</b> (업비트 과거 캔들에 해당 정보 없음). PATTERN B·C의 과거 백테스트는 「과거 백테스트」 탭에서 캔들 조건만으로 검증하며, 실시간에서만 쓰는 호가·체결 필터는 과거 결과에 반영되지 않습니다.</div>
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
