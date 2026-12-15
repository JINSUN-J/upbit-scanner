// 화면 렌더링 (HTML 문자열 생성)
import { won, price, pct, cls, eok, time, dateTime, ago, esc, fx, STATUS, SETUP, LEVEL } from './format.js';
import { SCORE_RULES, cautionLabel, BTC } from './scanner.js';
import { SETUPS } from './setups.js';
import { REGIME } from './lab.js';
import { DEFAULT_SETTINGS, dailyMaxLoss, dailyTarget, parseTiers, APP_VERSION } from './config.js';
import { CHECKPOINTS, STRATEGY } from './signals.js';
import { notificationSupport } from './notify.js';

const badge = (status) => { const s = STATUS[status] || STATUS.watch; return `<span class="badge ${s.cls}">${s.label}</span>`; };

// ---------- 상단 고정 영역 ----------
export function header(st) {
  const s = st.settings;
  const pr = st.riskPaper || { pct: 0, pnl: 0 };
  const stats = st.paperStats || { equity: s.capital, cumRet: 0 };
  const wsLabel = { open: '실시간 업비트 시세', connecting: '연결 중', closed: '연결 끊김', error: '오류', idle: '대기' }[st.wsStatus] || st.wsStatus;
  const lv = LEVEL[pr.level] || LEVEL.normal;
  return `
  <div class="row between">
    <div>
      <div class="label"><span class="badge paper">모의투자</span> 원금 <span class="num">${won(st.paper.initialCapital)}</span> · 실전 원금 <span class="num">${won(s.capital)}</span></div>
      <div class="big num">${won(stats.equity)}</div>
    </div>
    <div class="right">
      <div class="label">오늘</div>
      <div class="pct num ${cls(pr.pct)}">${pct(pr.pct)}</div>
      <div class="tiny num ${cls(pr.pnl)}">${won(pr.pnl, true)}</div>
    </div>
    <div class="right">
      <div class="label">누적</div>
      <div class="pct num ${cls(stats.cumRet)}">${pct(stats.cumRet)}</div>
      <div class="tiny mute">목표 +${s.dailyTargetPct}%</div>
    </div>
  </div>
  ${st.rateLimit && st.rateLimit.fails && st.rateLimit.until > Date.now() ? `<div class="notice warn" style="margin:8px 0 0">업비트 요청 제한 감지 (연속 ${st.rateLimit.fails}회) — ${Math.ceil((st.rateLimit.until - Date.now()) / 1000)}초 뒤 다시 시도합니다. 같은 와이파이에서 앱을 여러 기기로 켜 두었다면 하나만 남겨 주세요.</div>` : ''}
  ${statusBar(st)}
  <div class="meta small">
    <span class="row"><i class="dot ${st.wsStatus}"></i><span>${wsLabel}</span>${st.wsDetail ? `<span class="mute tiny ellipsis">${esc(st.wsDetail)}</span>` : ''}</span>
    <span class="row">${st.monitorPausedCount ? `<span class="badge risk">손절 감시 중단 ${st.monitorPausedCount}</span>` : ''}${pr.level && pr.level !== 'normal' ? `<span class="badge risk">${lv.label}</span>` : ''}<span class="mute num">갱신 ${st.lastData ? time(st.lastData) : '-'}</span></span>
  </div>`;
}

// 상단 상태 (매매할 때 가장 먼저 보는 한 줄) — 우선순위: 손절 알림 > 익절 알림 > 보유 중 > 실전 매매 후보 > 모의 매수 후보 > 진입 대기 > 분석 중 > 관망
export function statusBar(st) {
  const S = st.topStatus || { key: 'busy', label: '분석 중', detail: '' };
  const L = st.linkRisk;
  const link = !L ? '' : L.error ? `<div class="notice warn tiny" style="margin:6px 0 0">${esc(L.error)}</div>` : L.state === 'halt' ? `<div class="notice danger tiny" style="margin:6px 0 0"><b>실계좌 일일 손실 한도 도달 — 신규 진입 중단</b> · ${esc(L.reason)}</div>` : L.state === 'reduce' ? `<div class="notice warn tiny" style="margin:6px 0 0">실계좌 손실 주의 — 비중 축소 · ${esc(L.reason)}</div>` : '';
  return `<div class="status-bar s-${S.key}"><span class="st">${esc(S.label)}</span><span class="small sub ellipsis">${esc(S.detail || '')}</span></div>${link}`;
}

// ---------- 종목 카드 ----------
export function coinCard(a, st, hero = false) {
  const p = a.plan;
  const sz = p.size >= 5000;
  const buyable = a.status === 'candidate' || a.status === 'paperCandidate';
  return `
  <div class="card tap ${hero && (a.status === 'candidate' || a.status === 'paperCandidate') ? 'hero' : ''}" data-action="detail" data-code="${a.code}">
    <div class="coin-head">
      <div class="score-ring" style="--p:${a.score}"><b class="num">${a.score}</b></div>
      <div class="grow">
        <div class="row wrap"><span class="coin-name">${esc(a.name)}</span><span class="mute small">${a.symbol}</span>${badge(a.status)}</div>
        <div class="small sub">${SETUP[a.setup]} · 거래대금 ${eok(a.vol24)}${a.inflow && a.inflow.early ? ' · <span class="up">선행 거래량</span>' : ''}</div>
      </div>
      <div>
        <div class="coin-price num ${cls(a.change24)}">${price(a.price)}</div>
        <div class="small right num ${cls(a.change24)}">${pct(a.change24)}</div>
      </div>
    </div>
    ${guardBox(a)}
    ${blockBox(a)}
    ${a.status === 'risk' || a.status === 'watch' && a.blocked ? '' : `
    <div class="plan">
      ${a.status === 'paperCandidate' ? `<div style="grid-column:1/-1" class="notice warn small">검증 전 전략입니다 — 실전 검증 게이트를 통과하지 않았습니다. 아래 가격은 참고용이며, 매수 여부는 직접 판단하세요.</div>` : ''}
      <div><div class="k">매수 검토 가격</div><div class="v num">${price(p.entryLow)}~${price(p.entryHigh)}</div></div>
      <div><div class="k">손절가 (-${st.settings.slPct}%)</div><div class="v num down">${price(p.stop)}</div></div>
      <div><div class="k">1차 익절가 (+${st.settings.tp1Pct}%, ${st.settings.paperTp1SellRatio}%)</div><div class="v num up">${price(p.tp1)}</div></div>
      <div><div class="k">2차 익절가 (+${st.settings.tp2Pct}%, 나머지)</div><div class="v num up">${price(p.tp2)}</div></div>
      <div><div class="k">순손익비 (1차 전량 / 분할)</div><div class="v num">${p.rrTp1.toFixed(2)} / ${p.rrPlan.toFixed(2)}</div></div>
      ${a.status === 'paperCandidate' ? `<div><div class="k">실전 추천 금액</div><div class="v small down">없음 (미검증)</div></div>` : ''}
      ${buyable ? `<div><div class="k">${a.status === 'candidate' ? '실전 추천 금액' : '모의 매수 금액'}</div><div class="v num">${a.status === 'candidate' ? (sz ? `${won(p.size)} (${p.weight.toFixed(0)}%)` : '진입 불가') : won(p.paperSize)}</div></div>
      <div><div class="k">예상 수익 (1차/2차)</div><div class="v num up">${won((a.status === 'candidate' ? p.size : p.paperSize) * (st.settings.tp1Pct / 100 - (p.loss / Math.max(p.size, 1) - st.settings.slPct / 100)), true)} / ${won((a.status === 'candidate' ? p.size : p.paperSize) * (st.settings.tp2Pct / 100 - (p.loss / Math.max(p.size, 1) - st.settings.slPct / 100)), true)}</div></div>
      <div><div class="k">예상 손실 (손절 시)</div><div class="v num down">${won(-(a.status === 'candidate' ? p.size : p.paperSize) * (p.loss / Math.max(p.size, 1)))}</div></div>` : `<div style="grid-column:1/-1"><div class="k">매수 금액</div><div class="v small sub">참고용 — 매수 조건 미충족으로 금액을 표시하지 않습니다</div></div>`}
    </div>`}
    ${hero || a.status !== 'watch' ? `<ul class="checks">${(a.checks || []).map((c) => `<li><span class="${c.pass ? 'ok' : 'no'}">${c.pass ? '✓' : '✗'}</span><span>${esc(c.label)}${!c.pass && c.detail ? ` <span class="mute">— ${esc(c.detail)}</span>` : ''}</span></li>`).join('')}</ul>` : `<div class="small sub" style="margin-top:8px">관망 사유: ${esc((a.checks || []).filter((c) => !c.pass).map((c) => c.label + (c.detail ? ` (${c.detail})` : '')).slice(0, 3).join(' · ') || '-')}</div>`}
    ${hero && a.setups ? `<div class="small sub" style="margin-top:10px">평가 전략: <b>${esc(a.setups[a.setup].name)}</b> ${a.score}점 · 돌파형 ${a.setups.breakout.score} · 눌림목형 ${a.setups.pullback.score} · 급등 초기형 ${a.setups.early.score} · <span class="mute">기존 방식 ${a.legacy.score}점</span></div>
    <div class="comp">${SETUPS[a.setup].items.map(([k, label, max]) => { const v = a.comp[k] || 0; return `<span>${label}</span><div class="bar"><i style="width:${(v / max) * 100}%"></i></div><span class="num right">${v.toFixed(0)}/${max}</span><span class="d">${esc(a.compDetail[k] || '')}</span>`; }).join('')}</div>` : ''}
    <ul class="reasons">
      ${a.risks.map((r) => `<li class="risk">${esc(r)}</li>`).join('')}
      ${a.exclusion.map((r) => `<li class="risk">${esc(r)}</li>`).join('')}
      ${a.reasons.slice(0, hero ? 5 : 3).map((r) => `<li>${esc(r)}</li>`).join('')}
    </ul>
    ${a.firedLabels && a.firedLabels.length ? `<div class="tiny sub" style="margin-top:6px">발동 전략: ${a.firedLabels.map(esc).join(' / ')}</div>` : ''}
    <div class="row between tiny mute wrap" style="margin-top:8px"><span>점수 = 전략별 항목 합계 (상승 확률 아님)</span><span class="num">${a.signalAt ? `신호 발생 ${time(a.signalAt)} · ` : ''}데이터 수신 ${time(a.dataAt)} · 분석 ${time(a.updatedAt)}</span></div>
  </div>`;
}

// 차단 원인 박스: 점수와 무관하게 어떤 세부 항목이 막았는지 측정값·기준값으로 바로 보여 준다
// 국면 · 시장가 추격 경고 · 신호 취소 (v1.3.0)
function guardBox(a) {
  const ph = a.phase;
  const parts = [];
  if (a.cancelled) parts.push(`<div class="down"><b>신호 취소</b> — ${esc(a.cancelled)}</div>`);
  if (ph) parts.push(`<div><span class="badge ${ph.level === 'block' ? 'risk' : ph.level === 'warn' ? 'wait' : 'real'}">${esc(ph.label)}</span> <span class="tiny mute">${esc(ph.detail)}</span></div>`);
  const hits = (a.weak || []).filter((x) => x.hit);
  if (hits.length) parts.push(`<div class="tiny" style="margin-top:4px;color:#E6C27A">약화 신호: ${hits.map((x) => `${esc(x.label)} ${esc(x.value)}`).join(' · ')}</div>`);
  if ((a.status === 'candidate' || a.status === 'paperCandidate' || a.status === 'wait') && a.sim) {
    parts.push(`<div class="tiny mute" style="margin-top:4px">시장가 ${won(a.simAmt)} 매수 시 예상 평균 체결가 ${price(a.sim.avgPrice)} (호가 ${a.sim.levels}단계, 중간가 대비 +${a.sim.vsMidPct.toFixed(2)}%)${a.sim.enough ? '' : ' · 호가 부족'}</div>`);
  }
  if ((a.chaseWarn || []).length && a.status !== 'risk') parts.push(`<div class="tiny down" style="margin-top:4px">⚠ ${a.chaseWarn.map(esc).join('<br>⚠ ')}<br><span class="mute">시장가 추격 대신 매수 검토 범위 안 지정가 주문을 권장합니다.</span></div>`);
  return parts.length ? `<div class="notice small" style="margin-top:10px">${parts.join('')}</div>` : '';
}

function blockBox(a) {
  const bad = (a.diag || []).filter((d) => !d.pass);
  if (!bad.length) return '';
  return `<div class="notice danger small" style="margin-top:10px"><b>${a.score}점이지만 차단됨 — 원인 ${bad.length}개</b>${bad.map((d) => `<div style="margin-top:4px">· [${esc(d.group)}] ${esc(d.label)}: <b>${esc(d.value)}</b> <span class="mute">(기준 ${esc(d.limit)})</span></div>`).join('')}<div class="tiny mute" style="margin-top:4px">안전장치는 해제하지 않습니다. 조건이 풀리면 자동으로 다시 판정합니다.</div></div>`;
}
export function diagTable(a) {
  if (!a.diag) return '';
  return `<div class="section-title"><span>차단 조건 세부 점검 (측정값 / 기준값)</span></div><div class="card" style="overflow-x:auto"><table class="t"><tr><th>구분</th><th>항목</th><th class="n">측정값</th><th>기준</th><th>결과</th></tr>${a.diag.map((d) => `<tr><td class="tiny">${esc(d.group)}</td><td class="small">${esc(d.label)}</td><td class="n small">${esc(d.value)}</td><td class="tiny mute">${esc(d.limit)}</td><td class="${d.pass ? 'up' : 'down'} small">${d.pass ? '통과' : '차단'}</td></tr>`).join('')}</table></div>`;
}

function riskCard(r, s, title, isReal) {
  if (!r) return '';
  const lv = LEVEL[r.level] || LEVEL.normal;
  const tiers = parseTiers(s.profitTiers);
  return `
  <div class="card ${lv.cls}">
    <div class="row between"><b>${title}</b><span class="badge ${r.level === 'normal' ? '' : 'risk'}">${lv.label}</span></div>
    <div class="grid3" style="margin-top:12px">
      <div class="kv"><div class="k">오늘 손익 (미실현 포함)</div><div class="v num ${cls(r.pnl)}">${won(r.pnl, true)}</div></div>
      <div class="kv"><div class="k">원금 대비</div><div class="v num ${cls(r.pct)}">${pct(r.pct)}</div></div>
      <div class="kv"><div class="k">당일 최고</div><div class="v num ${cls(r.peakPct)}">${pct(r.peakPct)}</div></div>
      <div class="kv"><div class="k">연속 손절</div><div class="v num">${r.consecutiveSL} / ${s.maxConsecutiveSL}</div></div>
      <div class="kv"><div class="k">수익 보호선</div><div class="v num">${r.protectFloor != null ? '+' + r.protectFloor + '%' : '미적용'}</div></div>
      <div class="kv"><div class="k">중단 기준</div><div class="v num down">-${s.haltAtPct}% (${won(-dailyMaxLoss(s))})</div></div>
    </div>
    ${r.halted ? `<div class="notice danger">${esc(r.haltReason)}${isReal ? ' — 실제 보유 종목은 업비트에서 직접 정리하세요.' : ' — 모의투자 포지션은 자동 정리되었습니다.'}</div>` : ''}
    <div class="tiny mute" style="margin-top:6px">단계: -${s.reduceAtPct}% 비중 ${s.reduceRatio}% 축소 · -${s.haltAtPct}% 중단·정리 · -${s.emergencyAtPct}% 비상 경고 · 보호 ${tiers.map(([a, b]) => `+${a}→+${b}`).join(', ')} · +${s.dailyTargetPct}% 종료</div>
  </div>`;
}

// ---------- 홈 ----------
export function home(st) {
  const s = st.settings;
  const list = st.analyses.filter((a) => a.code !== BTC);
  const ranked = list.filter((a) => a.status !== 'risk').sort((a, b) => b.score - a.score).slice(0, 5);
  const anyCandidate = ranked.some((a) => a.status === 'candidate' || a.status === 'paperCandidate');
  const btc = st.btc;
  const deepLoaded = st.deepLoaded;
  let html = '';
  if (st.wsStatus !== 'open' && !st.lastData) {
    html += `<div class="card"><div class="empty"><div class="t">실제 시세 연결 대기 중</div>업비트 WebSocket에 연결하고 있습니다. 실제 시세가 연결되기 전에는 어떤 분석 결과도 표시하지 않습니다.</div></div>`;
  }
  if (st.feedOk === false && st.lastData) html += `<div class="card alert-danger"><b>실시간 시세 끊김 (${ago(st.lastMessage)})</b><div class="small sub" style="margin-top:6px">모든 매매 신호를 차단했고, 손절 감시·모의 청산·신호 성과 추적을 멈췄습니다. 끊긴 구간의 신호는 「검증 불가」로 처리되며 복구 후에도 임의로 보정하지 않습니다. 자동 재연결 중입니다.</div></div>`;
  const R = st.ready;
  if (R) {
    const warm = Math.min(1, R.warmMin / 20);
    const allReady = R.received >= R.total * 0.98 && warm >= 1 && R.deepLoaded >= R.deepTotal && R.deepTotal > 0;
    html += `<div class="card ${allReady ? '' : 'alert-warn'}"><div class="row between"><b>분석 준비 상태</b><span class="badge ${allReady ? 'real' : 'wait'}">${allReady ? '준비 완료' : '준비 중'}</span></div>
      <div class="grid3" style="margin-top:10px">
        <div class="kv"><div class="k">실시간 시세 수신<br><span class="tiny">(체결 없는 종목 제외)</span></div><div class="v num">${R.received}/${R.total}</div></div>
        <div class="kv"><div class="k">체결 기준선 수집</div><div class="v num">${Math.floor(R.warmMin)}/20분</div></div>
        <div class="kv"><div class="k">정밀 분석 (분봉)</div><div class="v num">${R.deepLoaded}/${R.deepTotal}</div></div>
      </div>
      <div class="bar" style="margin-top:10px"><i style="width:${warm * 100}%"></i></div>
      <div class="tiny mute" style="margin-top:6px">원화마켓 전 종목 시세는 WebSocket으로 수 초 안에 받습니다. 거래대금 급증 판단의 기준선은 앱 실행 후 20분간 직접 모은 체결로 만들며, 그 전에는 24시간 평균을 대신 씁니다. 분봉은 업비트 호출 제한(10초당 1회) 때문에 종목당 약 30초씩 차례로 받습니다. 대기 요청 ${st.queue}건.${R.firstTickAt ? ` 첫 시세 수신 ${time(R.firstTickAt)}` : ''}</div></div>`;
  }
  // 보유 종목 매도 검토 (자동 매도 아님)
  const ex = Object.values(st.exitAdvice || {});
  if (ex.length) html += `<div class="card alert-danger"><b>보유 종목 매도 검토 ${ex.length}건</b>${ex.map((e) => `<div class="small" style="margin-top:8px"><b>${esc(e.name)}</b> <span class="tiny mute">${e.real ? '실전 기록' : '모의'} · 평균 ${price(e.avgPrice)} → 현재 ${price(e.price)}</span>${e.adv.map((x) => `<div class="tiny ${x.level === 'danger' ? 'down' : ''}">· ${esc(x.text)}</div>`).join('')}</div>`).join('')}<div class="tiny mute" style="margin-top:6px">판단 보조 알림입니다. 실제 매도는 직접 결정하세요.</div></div>`;
  if ((st.cancelLog || []).length) html += `<div class="card"><b class="small">최근 신호 취소</b>${st.cancelLog.slice(0, 5).map((c) => `<div class="tiny mute" style="margin-top:4px">${time(c.t)} ${esc(c.name)} ${c.move >= 0 ? '+' : ''}${c.move.toFixed(2)}% 급변 (${c.score}점)</div>`).join('')}</div>`;
  html += riskCard(st.riskPaper, s, '모의투자 일일 위험 관리', false);
  if (st.real && Object.keys(st.real.positions).length) html += riskCard(st.riskReal, s, '실전 보유 기록 위험 관리', true);

  html += `<div class="section-title"><span>비트코인 시장 방향성</span></div>
  <div class="card"><div class="row between"><div><b>${btc.label || '확인 중'}</b> <span class="sub small">${esc(btc.detail || '')}</span></div>${btc.block ? '<span class="badge risk">신규 진입 차단</span>' : ''}</div></div>`;

  // 오늘 매매용: 검증된 실전 후보와 미검증 참고 후보를 분리해서 맨 위에 표시
  const verified = list.filter((a) => a.status === 'candidate').sort((a, b) => b.score - a.score);
  const unverified = list.filter((a) => a.status === 'paperCandidate').sort((a, b) => b.score - a.score);
  html += `<div class="section-title"><span>실전 매매 후보 (검증 통과 전략)</span><span class="tiny mute">${verified.length}개</span></div>`;
  html += verified.length ? verified.map((a, i) => coinCard(a, st, i === 0)).join('') : `<div class="card small sub">현재 검증을 통과한 전략이 발동한 종목이 없습니다. 검증 전 전략을 검증된 신호처럼 표시하지 않습니다.</div>`;
  html += `<div class="section-title"><span>미검증 참고 후보</span><span class="tiny mute">${unverified.length}개 · 매수 조건 충족 · 검증 전</span></div>`;
  html += unverified.length ? `<div class="notice warn small">이 종목들은 점수·손익비·진입 범위 조건은 충족했지만 <b>발동 전략이 아직 검증되지 않았습니다.</b> 성과가 확인되지 않은 참고 정보입니다. 실전 매수는 본인 판단으로, 소액으로만 하세요.</div>` + unverified.slice(0, 5).map((a, i) => coinCard(a, st, i === 0 && !verified.length)).join('') : `<div class="card small sub">없음</div>`;

  // 탐색용: 점수 기준별 현황과 50점 이상 참고 후보 (실전 추천 아님)
  const pool = list.filter((a) => a.status !== 'risk' && a.setups);
  const failsOf = (a) => (a.checks || []).filter((c) => !c.pass && c.key !== 'score' && c.key !== 'gate');
  html += `<div class="section-title"><span>점수 기준별 현황 (실시간)</span><span class="tiny mute">위험 종목 제외 ${pool.length}개 분석</span></div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>기준</th><th class="n">종목 수</th><th>점수 외 주요 탈락 사유</th></tr>
    ${[40, 50, 60, 70].map((T) => { const g = pool.filter((a) => a.score >= T); const cnt = {}; for (const a of g) for (const c of failsOf(a)) cnt[c.label] = (cnt[c.label] || 0) + 1; const top = Object.entries(cnt).sort((x, y) => y[1] - x[1]).slice(0, 3); return `<tr><td>${T}점 이상</td><td class="n">${g.length}</td><td class="small">${g.length ? (top.length ? top.map(([l, n]) => `${esc(l)} ${n}`).join(' · ') : '점수 외 조건 모두 충족') : '-'}</td></tr>`; }).join('')}
  </table><div class="tiny mute" style="margin-top:6px">게이트(검증 통과 전략)는 별도. 기준 숫자는 바꾸지 않았습니다 — 실전 후보는 여전히 70점·손익비 ${s.minRR} 이상 + 검증 통과 전략.</div></div>`;
  const explore = pool.filter((a) => a.score >= 50 && a.status !== 'candidate' && a.status !== 'paperCandidate').sort((a, b) => b.score - a.score).slice(0, 8);
  html += `<div class="section-title"><span>탐색용 참고 후보 (50점 이상)</span><span class="tiny mute">${explore.length}개 · 실전 추천 아님</span></div>`;
  html += explore.length ? `<div class="notice warn small">점수 50점 이상이지만 <b>실전 매수 조건 또는 검증을 통과하지 못한 종목</b>입니다. 관찰·학습용 참고 정보이며 실전 추천이 아닙니다. 탈락 사유를 꼭 확인하세요.</div>
  <div class="card" style="overflow-x:auto"><table class="t"><tr><th>종목</th><th class="n">점수</th><th class="n">매수 검토 가격</th><th class="n">손절가</th><th class="n">1차 / 2차 익절가</th><th class="n">손익비</th><th>탈락 사유</th></tr>
    ${explore.map((a) => `<tr class="tap" data-action="detail" data-code="${a.code}"><td><b>${esc(a.name)}</b><div class="tiny mute">${esc(a.setups[a.setup].name)} · 현재 ${price(a.price)}</div></td><td class="n">${a.score}</td><td class="n small">${price(a.plan.entryLow)}~${price(a.plan.entryHigh)}</td><td class="n small down">${price(a.plan.stop)}</td><td class="n small up">${price(a.plan.tp1)}<br>${price(a.plan.tp2)}</td><td class="n ${a.plan.rr >= s.minRR ? 'up' : 'down'}">${a.plan.rr.toFixed(2)}</td><td class="tiny">${(a.diag || []).filter((d) => !d.pass).map((d) => `<span class="down">차단: ${esc(d.label)} ${esc(d.value)} (기준 ${esc(d.limit)})</span>`).join('<br>')}${(a.diag || []).some((d) => !d.pass) ? '<br>' : ''}${failsOf(a).filter((c) => c.key !== 'feed' && c.key !== 'safe' && c.key !== 'halt').map((c) => esc(c.label + (c.detail ? ` (${c.detail})` : ''))).join('<br>') || ''}${a.score < s.candidateScore ? `<br>점수 ${a.score} &lt; ${s.candidateScore}` : ''}</td></tr>`).join('')}
  </table></div>` : `<div class="card small sub">현재 50점 이상인 종목이 없습니다.</div>`;

  html += `<div class="section-title"><span>점수 상위 5 (전체)</span><span class="tiny mute">정밀 분석 ${deepLoaded.loaded}/${deepLoaded.total} · 대기 요청 ${st.queue}</span></div>`;
  if (!ranked.length) {
    html += `<div class="card"><div class="empty"><div class="t">분석 데이터 수집 중</div>업비트 호출 제한(10초당 1회) 때문에 종목별 분봉을 차례로 받고 있습니다. 첫 결과까지 30초~2분 정도 걸립니다.</div></div>`;
  } else {
    if (!anyCandidate) {
      const cs = st.condStats;
      const fails = cs && cs.samples ? Object.keys(cs.label).filter((k) => k !== 'gate').map((k) => [k, 100 - (cs.pass[k] || 0) / cs.samples * 100]).sort((x, y) => y[1] - x[1]).slice(0, 3) : [];
      html += `<div class="notice warn"><b>관망</b> — 매매 조건을 모두 충족한 종목이 없습니다. 억지로 진입하지 마세요.${fails.length ? `<br>가장 많이 막는 조건: ${fails.map(([k, v]) => `${esc(cs.label[k])} (탈락 ${v.toFixed(0)}%)`).join(' · ')}` : ''}<br>자세한 진단은 「성적표 → 기준 검증」에서 볼 수 있습니다.</div>`;
    }
    html += ranked.map((a, i) => coinCard(a, st, i === 0 && !verified.length && !unverified.length)).join('');
  }

  // 자금 유입 초기 포착
  const inflow = st.inflowTop || [];
  html += `<div class="section-title"><span>신규 자금 유입 포착</span><span class="tiny mute">기준: ${inflow[0] ? esc(inflow[0].inf.st.baseline) : '-'}</span></div>
  <div class="card list">${inflow.length ? inflow.slice(0, 6).map(({ s: m, inf }) => `
    <div class="item" data-action="detail" data-code="${m.code}">
      <div class="grow"><div class="row"><b>${esc(m.name)}</b><span class="mute small">${m.symbol}</span>${inf.early ? '<span class="badge candidate">선행 거래량</span>' : ''}</div>
      <div class="tiny sub ellipsis">${esc(inf.flags.slice(0, 3).join(' · ') || '유입 신호 약함')}</div></div>
      <div class="r"><div class="num ${cls(m.changeRate)}">${pct(m.changeRate * 100)}</div><div class="tiny mute num">유입 ${inf.score}</div></div>
    </div>`).join('') : '<div class="empty small">실시간 체결 수집 중</div>'}</div>
  <div class="tiny mute" style="margin:0 4px">유입 점수 = 5분 거래대금 급증·가속·15분 증가·체결 강도 급변·가격 상승 전 거래량 증가 합산, 이미 많이 오른 종목은 감점. 순위용 지표이며 상승 확률이 아닙니다.</div>`;

  const alerts = st.alerts.slice(0, 3);
  if (alerts.length) {
    html += `<div class="section-title"><span>최근 알림</span></div><div class="card list">${alerts.map((x) => `<div class="item"><div class="grow"><b class="small">${esc(x.title)}</b><div class="tiny sub">${esc(x.body)}</div></div><div class="tiny mute">${ago(x.t)}</div></div>`).join('')}</div>`;
  }
  html += disclaimer();
  return html;
}

export function disclaimer() {
  return `<div class="disclaimer">이 앱은 매매 판단을 돕는 분석 도구이며 자동 주문 기능이 없습니다. 점수와 신호는 검증되지 않은 규칙 기반 지표로 수익을 보장하지 않습니다. 일일 목표 수익률 20%는 매우 공격적인 목표입니다. 모든 매매 결정과 손실 책임은 사용자에게 있습니다.<br>데이터: 업비트 공개 API (실시간) · v${APP_VERSION}</div>`;
}

// ---------- 종목 탐색 ----------
export function explore(st) {
  const q = (st.exploreQuery || '').trim().toUpperCase();
  const sort = st.exploreSort || 'inflow';
  let rows = [...st.scanner.markets.values()].filter((m) => m.price);
  if (q) rows = rows.filter((m) => m.code.includes(q) || (m.name || '').toUpperCase().includes(q));
  const anal = new Map(st.analyses.map((a) => [a.code, a]));
  const s = st.settings;
  const key = {
    inflow: (m) => -((m.inflowNow && m.inflowNow.score) || 0),
    value5: (m) => -((m.inflowNow && m.inflowNow.st.r5) || 0),
    value15: (m) => -((m.inflowNow && m.inflowNow.st.r15) || 0),
    score: (m) => -(anal.get(m.code)?.score ?? -1),
    volume: (m) => -(m.vol24 || 0),
    up: (m) => -(m.changeRate || 0),
    down: (m) => (m.changeRate || 0),
  }[sort];
  rows.sort((a, b) => key(a) - key(b));
  const shown = rows.slice(0, 150);
  return `
  <input class="search" id="exploreSearch" type="search" placeholder="종목명 또는 심볼 검색 (예: 리플, XRP)" value="${esc(st.exploreQuery || '')}" autocomplete="off">
  <div class="seg" data-seg="exploreSort">
    ${[['inflow', '자금 유입'], ['value5', '5분 대금↑'], ['value15', '15분 대금↑'], ['score', '분석 점수'], ['volume', '거래대금'], ['up', '상승률'], ['down', '하락률']].map(([k, l]) => `<button data-val="${k}" class="${sort === k ? 'on' : ''}">${l}</button>`).join('')}
  </div>
  <div class="tiny mute" style="margin:0 4px 8px">원화마켓 ${rows.length}종목 · 실시간 WebSocket 시세 · 정밀 분석은 상위 ${st.deepCount}종목만 (호출 제한) · 종목을 누르면 상세 분석</div>
  <div class="card list">
    ${shown.map((m) => {
      const a = anal.get(m.code);
      const ex = st.scanner.isExcluded(m, s);
      const inf = m.inflowNow;
      return `<div class="item" data-action="detail" data-code="${m.code}">
        <div class="grow">
          <div class="row"><b class="ellipsis">${esc(m.name)}</b><span class="mute small">${m.symbol}</span>${a ? badge(a.status) : ''}${ex.length ? `<span class="badge risk">${esc(ex[0].split(' ')[0])}</span>` : ''}${m.cautionFlags && m.cautionFlags.length ? '<span class="badge wait">주의</span>' : ''}</div>
          <div class="tiny sub num">거래대금 ${eok(m.vol24)}${inf ? ` · 5분 ${fx(inf.st.r5, 1)}배 · 15분 ${fx(inf.st.r15, 1)}배 · 유입 ${inf.score}` : ''}${a ? ` · 점수 ${a.score}` : ''}</div>
        </div>
        <div class="r"><div class="num bold ${cls(m.changeRate)}">${price(m.price)}</div><div class="small num ${cls(m.changeRate)}">${pct(m.changeRate * 100)}</div></div>
      </div>`;
    }).join('') || '<div class="empty">검색 결과가 없습니다</div>'}
  </div>`;
}

// ---------- 상세 ----------
export function detail(st, code) {
  const m = st.scanner.markets.get(code);
  if (!m) return '';
  const a = st.analyses.find((x) => x.code === code) || m.analysis;
  const s = st.settings;
  const pinned = st.pinned.has(code);
  let html = `<div class="sheet-head"><button class="x" data-action="close-detail" aria-label="닫기">‹</button>
    <div class="grow"><div class="row"><b>${esc(m.name)}</b><span class="mute small">${code}</span></div><div class="tiny mute">실시간 업비트 시세 · ${m.updatedAt ? ago(m.updatedAt) : '-'}</div></div>
    <div class="right"><div class="bold num ${cls(m.changeRate)}">${price(m.price)}</div><div class="small num ${cls(m.changeRate)}">${pct(m.changeRate * 100)}</div></div></div><div class="inner">`;
  const ex = st.scanner.isExcluded(m, s);
  if (ex.length) html += `<div class="notice danger">${ex.map(esc).join(' · ')}</div>`;
  if (m.cautionFlags && m.cautionFlags.length) html += `<div class="notice warn">업비트 주의 지정: ${m.cautionFlags.map(cautionLabel).join(', ')}</div>`;
  const inf = m.inflowNow;
  if (inf) {
    html += `<div class="section-title"><span>자금 유입 분석 (실시간 체결)</span><span class="tiny mute">기준: ${esc(inf.st.baseline)}</span></div>
    <div class="card"><div class="grid3">
      <div class="kv"><div class="k">1분 대금</div><div class="v num">${fx(inf.st.r1, 1)}배</div></div>
      <div class="kv"><div class="k">3분 대금</div><div class="v num">${fx(inf.st.r3, 1)}배</div></div>
      <div class="kv"><div class="k">5분 대금</div><div class="v num">${fx(inf.st.r5, 1)}배</div></div>
      <div class="kv"><div class="k">15분 대금</div><div class="v num">${fx(inf.st.r15, 1)}배</div></div>
      <div class="kv"><div class="k">체결강도 1분/이전5분</div><div class="v num">${fx(inf.st.strength1, 0)}% / ${fx(inf.st.strengthPrev, 0)}%</div></div>
      <div class="kv"><div class="k">가격 5분/15분</div><div class="v num">${pct(inf.st.change5m)} / ${pct(inf.st.change15m)}</div></div>
    </div>
    <div class="row between" style="margin-top:10px"><span class="small">유입 점수 <b class="num">${inf.score}</b></span><span class="small sub">${esc(inf.flags.join(' · ') || '특이 신호 없음')}</span></div></div>`;
  }
  if (a && a.flow) {
    const f = a.flow;
    html += `<div class="section-title"><span>호가·체결 흐름 (실시간)</span><span class="tiny mute">${f.orderbookFresh ? '호가 수신 중' : '호가 미수신'}</span></div>
    <div class="card"><div class="grid3">
      <div class="kv"><div class="k">매수 비중 10초</div><div class="v num">${fx(f.buy10, 0)}%</div></div>
      <div class="kv"><div class="k">매수 비중 30초</div><div class="v num">${fx(f.buy30, 0)}%</div></div>
      <div class="kv"><div class="k">매수 비중 60초</div><div class="v num">${fx(f.buy60, 0)}%</div></div>
      <div class="kv"><div class="k">대금 가속도 (10초/60초)</div><div class="v num">${fx(f.accel, 2)}배</div></div>
      <div class="kv"><div class="k">매도호가 소진 (30초)</div><div class="v num">${fx(f.depletion, 0)}%</div></div>
      <div class="kv"><div class="k">소진 후 재충전</div><div class="v num">${fx(f.refill, 0)}%</div></div>
      <div class="kv"><div class="k">체결 ÷ 매도 잔량</div><div class="v num">${fx(f.absorption, 2)}배</div></div>
      <div class="kv"><div class="k">매수 잔량 비중</div><div class="v num">${fx(f.imbalance, 0)}%</div></div>
      <div class="kv"><div class="k">BTC 대비 강도 (15분)</div><div class="v num ${cls(a.relStrength)}">${a.relStrength != null ? pct(a.relStrength) + 'p' : '-'}</div></div>
    </div>
    ${f.filters.length ? f.filters.map((x) => `<div class="notice warn">${esc(x)}</div>`).join('') : '<div class="tiny mute" style="margin-top:8px">허수 호가·단일 대량 체결 필터(추정 지표): 이상 없음</div>'}
    <div class="tiny mute" style="margin-top:6px">시장 국면(BTC 기준): ${REGIME[a.regime] || '-'} · 발동 전략: ${a.firedLabels && a.firedLabels.length ? a.firedLabels.map(esc).join(' / ') : '없음'}</div></div>`;
  }
  if (!a) {
    html += `<div class="card"><div class="empty"><div class="t">정밀 분석 대상이 아닙니다</div>업비트 호출 제한 때문에 상위 종목만 분봉을 받아 분석합니다. 이 종목을 분석 대상에 고정할 수 있습니다.</div>
      <button class="btn primary block" data-action="pin" data-code="${code}">${pinned ? '고정 해제' : '정밀 분석 대상에 고정'}</button></div>`;
    html += tradeButtons(code, st);
    return html + '</div>';
  }
  const p = a.plan, ind = a.ind;
  html += coinCard(a, st, true).replace('card tap', 'card').replace(/data-action="detail"/, '');
  html += `<div class="section-title"><span>1분봉 차트 (최근 2시간)</span><span class="tiny mute">MA20 · VWAP · 진입/익절/손절</span></div><canvas class="chart" id="chart"></canvas>`;
  html += diagTable(a);
  if (a.setups) {
    html += `<div class="section-title"><span>전략별 독립 평가 (각 100점)</span><span class="tiny mute">가장 높은 전략으로 판정${a.btcPenalty ? ` · BTC 감점 −${a.btcPenalty}` : ''}</span></div>`;
    for (const key of ['breakout', 'pullback', 'early']) {
      const sp = a.setups[key];
      html += `<div class="card ${key === a.setup ? 'hero' : ''}"><div class="row between"><b>${esc(sp.name)}</b><span class="num bold">${sp.score}점</span></div>
        ${SETUPS[key].items.map(([k, label, max]) => { const v = sp.parts[k] || 0; return `<div style="margin-top:8px"><div class="row between small"><span>${label}</span><span class="num">${v.toFixed(1)} / ${max}</span></div><div class="bar"><i style="width:${(v / max) * 100}%"></i></div><div class="tiny" style="color:${v >= max ? 'var(--ok)' : 'var(--warn)'}">${esc(sp.detail[k] || '')}</div></div>`; }).join('')}
        <div class="tiny mute" style="margin-top:8px">진입 범위 ${price(sp.plan.entryLow)}~${price(sp.plan.entryHigh)} · 순손익비 ${sp.plan.rr.toFixed(2)}${sp.plan.rrCapped ? ' (강한 저항선 상한)' : ''} · ${sp.inRange ? '범위 안' : '범위 밖'}${sp.chase ? ' · 추격 구간' : ''}</div></div>`;
    }
  }
  html += `<div class="section-title"><span>기존 방식 점수 (비교용)</span><span class="tiny mute">합계 ${a.legacy ? a.legacy.raw.toFixed(1) : a.raw.toFixed(1)}${a.btcPenalty ? ` − BTC 감점 ${a.btcPenalty}` : ''} = ${a.legacy ? a.legacy.score : a.score}${a.legacy ? ` · 판정 ${STATUS[a.legacy.status] ? STATUS[a.legacy.status].label : a.legacy.status}` : ''}</span></div><div class="card">
    ${SCORE_RULES.map((r) => { const L = a.legacy || a; const v = L.comp[r.key] || 0; return `<div style="margin-bottom:12px"><div class="row between small"><b>${r.label}</b><span class="num">${v.toFixed(1)} / ${r.max}</span></div><div class="bar"><i style="width:${(v / r.max) * 100}%"></i></div><div class="tiny" style="margin-top:3px;color:${v >= r.max ? 'var(--ok)' : 'var(--warn)'}">${esc(L.compDetail ? L.compDetail[r.key] : '')}</div><div class="tiny mute">${esc(r.rule)}</div></div>`; }).join('')}
    ${a.rrDiag ? `<div class="notice">기존 방식 손익비 분해: 상한 없음·기본 비용 ${a.rrDiag.noCap.toFixed(2)} → 저항선 상한 적용 ${a.rrDiag.capDefaultCost.toFixed(2)} → 호가 슬리피지 반영 ${a.rrDiag.actual.toFixed(2)} · 탈락 원인: ${({ pass: '통과', base: '계획 자체', cap: '저항선 상한', slip: '호가 슬리피지' })[a.rrDiag.reason]}</div>` : ''}
    <div class="notice">점수는 위 규칙의 단순 합계입니다. 과거 데이터로 상승 확률을 검증한 값이 아니므로 확률로 해석하지 마세요. 실제 성과는 「매매 기록 → 신호 기록」에서 확인할 수 있습니다.</div></div>`;
  html += `<div class="section-title"><span>매매 계획 상세</span><span class="tiny mute">${SETUP[a.setup]}</span></div><div class="card"><table class="t">
    <tr><td>예상 진입가 범위</td><td class="n">${price(p.entryLow)} ~ ${price(p.entryHigh)}</td></tr>
    <tr><td>1차 익절 (+${s.tp1Pct}%)</td><td class="n up">${price(p.tp1)}</td></tr>
    <tr><td>2차 익절 (+${s.tp2Pct}%)</td><td class="n up">${price(p.tp2)}</td></tr>
    <tr><td>손절 (-${s.slPct}%)</td><td class="n down">${price(p.stop)}</td></tr>
    <tr><td>순손익비 (비용 반영)</td><td class="n">${p.rr.toFixed(2)}</td></tr>
    <tr><td>추천 금액 · 비중</td><td class="n">${won(p.size)} · ${p.weight.toFixed(1)}%</td></tr>
    <tr><td>예상 순수익 1차 / 2차</td><td class="n up">${won(p.profit1, true)} / ${won(p.profit2, true)}</td></tr>
    <tr><td>예상 순손실 (손절 시)</td><td class="n down">${won(-p.loss)}</td></tr>
    <tr><td>예상 슬리피지 (호가 기준)</td><td class="n">${ind.slipEst != null ? ind.slipEst.toFixed(3) + '%' : '호가 수집 전'} → 적용 ${ind.effSlip.toFixed(3)}%</td></tr>
  </table>${a.notes.map((n) => `<div class="notice warn">${esc(n)}</div>`).join('')}</div>`;
  const fr = [['1분', ind.f1], ['3분', ind.f3], ['5분', ind.f5], ['15분', ind.f15]];
  const rowI = (label, fn) => `<tr><td>${label}</td>${fr.map(([, f]) => `<td class="n">${fn(f)}</td>`).join('')}</tr>`;
  html += `<div class="section-title"><span>기술 지표</span><span class="tiny mute">1분 ${ind.bars1}봉 · 5분 ${ind.bars5}봉</span></div><div class="card" style="overflow-x:auto"><table class="t">
    <tr><th></th>${fr.map(([l]) => `<th class="n">${l}</th>`).join('')}</tr>
    ${rowI('MA5', (f) => price(f.ma5))}${rowI('MA20', (f) => price(f.ma20))}${rowI('MA60', (f) => f.ma60 == null ? '부족' : price(f.ma60))}
    ${rowI('RSI(14)', (f) => fx(f.rsi, 1))}${rowI('MACD', (f) => fx(f.macd, 4))}${rowI('시그널', (f) => fx(f.macdSignal, 4))}
    ${rowI('BB 상단', (f) => price(f.bbUpper))}${rowI('BB 중단', (f) => price(f.bbMid))}${rowI('BB 하단', (f) => price(f.bbLower))}
  </table>
  <table class="t" style="margin-top:12px">
    <tr><td>VWAP ${ind.vwapSession ? '(오늘 09시 이후)' : '(보유 캔들 전체)'}</td><td class="n">${price(ind.vwap)}</td></tr>
    <tr><td>저항선</td><td class="n">${ind.resistances.map((l) => price(l.price)).join(' / ') || '-'}</td></tr>
    <tr><td>지지선</td><td class="n">${ind.supports.map((l) => price(l.price)).join(' / ') || '-'}</td></tr>
    <tr><td>체결 강도 (5분)</td><td class="n">${ind.strength != null ? fx(Math.min(ind.strength, 999), 0) + '%' : '수집 중'}</td></tr>
    <tr><td>거래량 증가율 (1분봉 5분/30분)</td><td class="n">${fx(ind.volRatio, 2)}배</td></tr>
    <tr><td>거래대금 5분 / 15분 증가율</td><td class="n">${fx(ind.value5Ratio, 2)}배 / ${fx(ind.valueRatio, 2)}배</td></tr>
    <tr><td>매수·매도 호가 차이</td><td class="n">${ind.spreadPct != null ? ind.spreadPct.toFixed(3) + '%' : '호가 수집 전'}</td></tr>
    <tr><td>매도 5호가 잔량 합계</td><td class="n">${ind.askDepth != null ? won(ind.askDepth) : '-'}</td></tr>
  </table></div>`;
  html += tradeButtons(code, st);
  html += `<button class="btn block" style="margin-top:8px" data-action="pin" data-code="${code}">${pinned ? '정밀 분석 고정 해제' : '정밀 분석 대상에 고정'}</button>`;
  return html + disclaimer() + '</div>';
}

function tradeButtons(code, st) {
  const halted = st.riskPaper && st.riskPaper.halted;
  return `<div class="btns">
    <button class="btn red" data-action="paper-buy" data-code="${code}" ${halted ? 'disabled' : ''}>모의 매수</button>
    <button class="btn" data-action="real-buy" data-code="${code}">실전 매수 기록</button>
  </div>${halted ? `<div class="notice danger">모의투자 당일 매매 종료 상태: ${esc(st.riskPaper.haltReason)}</div>` : ''}
  <div class="tiny mute" style="margin-top:6px">실전 매수 기록은 업비트에서 직접 주문한 뒤 체결 내역을 기록하는 기능입니다. 이 앱은 주문을 보내지 않습니다.</div>`;
}

// ---------- 모의투자 ----------
export function paper(st) {
  let html = accountView(st, st.paper, st.paperStats, st.riskPaper, false);
  html += `<div class="notice">과거 데이터 백테스트와 전략별 모의계좌(PATTERN A·B·C)는 「성적표」 메뉴에 있습니다.</div>`;
  html += `<button class="btn block" style="margin-top:8px" data-action="reset-paper">모의투자 계좌 초기화</button>`;
  return html;
}

function accountView(st, acc, stats, risk, isReal) {
  const s = st.settings;
  const positions = Object.values(acc.positions);
  let html = `<div class="notice">${isReal ? '<span class="badge real">실전 보유 기록</span> 업비트에서 직접 체결한 내역을 기록한 값입니다. 앱은 주문하지 않고 익절·손절·청산 알림만 보냅니다.' : `<span class="badge paper">모의투자 · 가상 체결</span> 실제 시세에 슬리피지 ${s.slippagePct}%와 수수료 ${s.feePct}%를 반영한 가상 체결입니다. 손실 제한·수익 보호·익절·손절은 ${s.paperAutoExit ? '자동 실행됩니다' : '자동 실행이 꺼져 있습니다'}.`}</div>`;
  if (stats) html += `<div class="card"><div class="grid2">
    <div class="kv"><div class="k">평가 금액</div><div class="v lg num">${won(stats.equity)}</div></div>
    <div class="kv"><div class="k">누적 수익률</div><div class="v lg num ${cls(stats.cumRet)}">${pct(stats.cumRet)}</div></div>
    <div class="kv"><div class="k">${isReal ? '기록상 현금' : '가상 현금'}</div><div class="v num">${won(acc.cash)}</div></div>
    <div class="kv"><div class="k">미실현 손익 (비용 반영)</div><div class="v num ${cls(stats.unreal)}">${won(stats.unreal, true)}</div></div>
    <div class="kv"><div class="k">실현 손익</div><div class="v num ${cls(stats.realized)}">${won(stats.realized, true)}</div></div>
    <div class="kv"><div class="k">승률 (정리 ${stats.closedCount}회)</div><div class="v num">${stats.winRate != null ? stats.winRate.toFixed(1) + '%' : '-'}</div></div>
  </div></div>`;
  html += riskCard(risk, s, isReal ? '실전 일일 위험 관리' : '모의투자 일일 위험 관리', isReal);
  html += `<div class="section-title"><span>보유 포지션</span><span class="tiny mute">${positions.length}종목</span></div>`;
  if (!positions.length) html += `<div class="card"><div class="empty small">보유 포지션이 없습니다.${isReal ? ' 종목 상세 화면에서 「실전 매수 기록」을 누르세요.' : ' 종목 상세 화면에서 「모의 매수」를 누르세요.'}</div></div>`;
  for (const pos of positions) {
    const m = st.scanner.markets.get(pos.code);
    const cur = m && m.price ? m.price : pos.lastPrice;
    const liq = acc.liquidationValue(pos, cur, s);
    const pnl = liq - pos.costBasis;
    const pr = pos.costBasis ? (pnl / pos.costBasis) * 100 : 0;
    const paused = st.monitor && (st.monitor[isReal ? 'real' : 'paper'] || []).includes(pos.code);
    html += `<div class="card ${paused ? 'alert-danger' : ''}">
      ${paused ? `<div class="notice danger"><b>손절 감시 중단</b> — ${st.feedOk ? `이 종목 시세가 ${m && m.updatedAt ? ago(m.updatedAt) : '-'} 이후 들어오지 않습니다` : '실시간 연결이 끊겼습니다'}. 표시된 현재가는 마지막 수신 값이며 익절·손절 ${isReal ? '알림' : '자동 실행'}이 멈춘 상태입니다.${isReal ? ' 업비트 앱에서 직접 확인하세요.' : ''}</div>` : ''}
      <div class="row between"><div><b>${esc(pos.name)}</b> <span class="mute small">${pos.code}</span>${pos.tp1Done ? ' <span class="badge candidate">1차 익절 완료</span>' : ''}</div><div class="right"><div class="bold num ${cls(pnl)}">${won(pnl, true)}</div><div class="small num ${cls(pr)}">${pct(pr)}</div></div></div>
      <div class="plan">
        <div><div class="k">평균 매수가</div><div class="v num">${price(pos.avgPrice)}</div></div>
        <div><div class="k">현재가</div><div class="v num">${price(cur)}</div></div>
        <div><div class="k">매수 원가 (수수료 포함)</div><div class="v num">${won(pos.costBasis)}</div></div>
        <div><div class="k">정리 시 수령 (예상)</div><div class="v num">${won(liq)}</div></div>
        <div><div class="k">1차 / 2차 익절</div><div class="v num up">${price(pos.tp1)} / ${price(pos.tp2)}</div></div>
        <div><div class="k">손절</div><div class="v num down">${price(pos.stop)}</div></div>
      </div>
      <div class="btns">${isReal
        ? `<button class="btn blue sm" data-action="real-sell" data-code="${pos.code}">매도 체결 기록</button>`
        : [25, 50, 100].map((r) => `<button class="btn blue sm" data-action="paper-sell" data-code="${pos.code}" data-ratio="${r}">${r}% 매도</button>`).join('')}</div>
    </div>`;
  }
  return html;
}

// ---------- 매매 기록 ----------
export function history(st) {
  const seg = st.historySeg || 'paper';
  let html = `<div class="seg" data-seg="historySeg">${[['paper', '모의 기록'], ['real', '실전 기록'], ['signals', '신호 성과'], ['alerts', '알림']].map(([k, l]) => `<button data-val="${k}" class="${seg === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (seg === 'paper' || seg === 'real') {
    const isReal = seg === 'real';
    const acc = isReal ? st.real : st.paper;
    const stats = (isReal ? st.realStats : st.paperStats) || acc.stats({}, st.settings);
    if (isReal) {
      html += st.settings.linkUrl && /^https:\/\/[a-z0-9.-]+\.ts\.net\/?$/i.test(st.settings.linkUrl)
        ? `<a class="btn primary block" style="margin-bottom:10px;text-decoration:none" href="${esc(st.settings.linkUrl)}" target="_blank" rel="noopener noreferrer">내 업비트 계좌 열기 (Mac 연동 · 자동 기록)</a><div class="tiny mute" style="margin:-4px 4px 10px">실제 계좌는 Mac 연동 화면에서 자동으로 기록됩니다. 아래 수동 기록은 비상용입니다.</div>`
        : `<div class="notice">Mac 계좌 연동을 설정하면 실제 매매가 자동 기록됩니다 (설정 → Mac 계좌 연동). 아래 수동 기록은 비상용입니다.</div>`;
      html += accountView(st, acc, stats, st.riskReal, true);
    }
    else html += `<div class="notice"><span class="badge paper">모의투자 · 가상 체결</span></div>`;
    html += `<div class="section-title"><span>성과 통계</span></div><div class="card"><div class="grid2">
      <div class="kv"><div class="k">실현 손익</div><div class="v num ${cls(stats.realized)}">${won(stats.realized, true)}</div></div>
      <div class="kv"><div class="k">미실현 손익</div><div class="v num ${cls(stats.unreal)}">${won(stats.unreal, true)}</div></div>
      <div class="kv"><div class="k">누적 수익률</div><div class="v num ${cls(stats.cumRet)}">${pct(stats.cumRet)}</div></div>
      <div class="kv"><div class="k">승률</div><div class="v num">${stats.winRate != null ? stats.winRate.toFixed(1) + '%' : '-'}</div></div>
      <div class="kv"><div class="k">평균 수익</div><div class="v num up">${won(stats.avgWin, true)}</div></div>
      <div class="kv"><div class="k">평균 손실</div><div class="v num down">${won(stats.avgLoss)}</div></div>
      <div class="kv"><div class="k">최대 낙폭 (MDD)</div><div class="v num down">${pct(stats.mdd, 2, false)}</div></div>
      <div class="kv"><div class="k">정리한 포지션</div><div class="v num">${stats.closedCount}회</div></div>
    </div></div>
    <div class="section-title"><span>일별 수익률</span></div><div class="card"><table class="t"><tr><th>날짜</th><th class="n">평가 금액</th><th class="n">수익률</th></tr>
      ${stats.daily.slice(-14).reverse().map((d) => `<tr><td>${d.date}</td><td class="n">${won(d.equity)}</td><td class="n ${cls(d.ret)}">${pct(d.ret)}</td></tr>`).join('')}</table></div>
    <div class="section-title"><span>매매 이력</span><button class="btn sm" data-action="csv" data-which="${seg}">CSV 내보내기</button></div>
    <div class="card" style="overflow-x:auto"><table class="t"><tr><th>시간</th><th>종목</th><th>구분</th><th class="n">체결가</th><th class="n">금액</th><th class="n">손익</th></tr>
      ${acc.trades.slice(-100).reverse().map((t) => `<tr><td class="small">${dateTime(t.time)}</td><td>${esc(t.name)}</td><td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? '매수' : '매도'}</td><td class="n">${price(t.price)}</td><td class="n">${won(t.amount)}</td><td class="n ${cls(t.pnl || 0)}">${t.pnl != null ? won(t.pnl, true) : ''}</td></tr><tr><td colspan="6" class="tiny mute" style="padding-top:0">${esc(t.reason || '')}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">기록이 없습니다</td></tr>'}
    </table></div>`;
    if (isReal) html += `<button class="btn block" style="margin-top:12px" data-action="reset-real">실전 기록 초기화</button>`;
    return html;
  }
  if (seg === 'signals') {
    const rel = (x, v) => (x.entryRef && v != null ? pct((v / x.entryRef - 1) * 100) : '-');
    html += `<div class="notice">신호 발생 시각과 그 뒤의 관측 가격을 기록합니다. 진입 기준가 = 신호 후 ${st.settings.execDelaySec}초 뒤 관측가. 결과 = 익절/손절 감지 후 ${st.settings.execDelaySec}초 뒤 관측가(급락 시 손절가보다 불리할 수 있음). 연결 중단·시세 미갱신이 10초를 넘으면 「검증 불가」로 표시하고 통계에서 제외합니다. 성과 요약은 「성적표 → 실시간 검증」에 있습니다.</div>
    <div class="section-title"><span>신호 기록</span><span class="row"><span class="tiny mute">${st.signals.list.length}건</span><button class="btn sm" data-action="csv" data-which="signals">CSV 내보내기</button></span></div>
    <div class="card" style="overflow-x:auto"><table class="t"><tr><th>신호 시각</th><th>종목</th><th>전략</th><th>구분</th><th class="n">신호가 / 진입 기준가</th>${CHECKPOINTS.map((m) => `<th class="n">${m}분</th>`).join('')}<th class="n">최고/최저</th><th>결과</th></tr>
      ${st.signals.list.slice(0, 80).map((x) => `<tr><td class="small">${dateTime(x.t)}</td><td>${esc(x.name)}</td><td class="small">${esc(STRATEGY[x.strategy] || x.strategy)}${x.tf ? ` (${x.tf}분)` : ''}${x.dupCount ? `<div class="tiny mute">중복 ${x.dupCount}회 합침</div>` : ''}</td><td class="small">${x.kind === 'eligible' ? '<span class="badge candidate">진입 조건 충족</span>' : '<span class="badge">탐색</span>'}</td><td class="n small">${price(x.signalPrice)}<br>${x.entryRef ? price(x.entryRef) : '대기'}</td>${CHECKPOINTS.map((m) => { const v = x.track[m]; return `<td class="n ${v == null ? 'mute' : cls(v)}">${v === undefined ? (x.invalid ? '-' : '…') : pct(v)}</td>`; }).join('')}<td class="n small"><span class="up">${rel(x, x.max)}</span><br><span class="down">${rel(x, x.min)}</span></td><td class="small">${x.invalid ? `<span class="down">검증 불가</span><div class="tiny mute">${esc(x.invalidReason)}</div>` : x.firstHit ? `<span class="${x.firstHit === 'tp1' ? 'up' : 'down'}">${x.firstHit === 'tp1' ? '익절' : '손절'} ${price(x.exitPrice)}</span><div class="tiny mute">${time(x.exitAt)}</div>` : x.done ? '미도달 (60분)' : '추적 중'}</td></tr>`).join('') || '<tr><td colspan="13" class="mute">기록이 없습니다</td></tr>'}
    </table></div>
    <button class="btn block" style="margin-top:12px" data-action="clear-signals">신호 기록 초기화</button>`;
    return html;
  }
  html += `<div class="card list">${st.alerts.map((x) => `<div class="item"><div class="grow"><b class="small">${esc(x.title)}</b><div class="tiny sub">${esc(x.body)}</div></div><div class="tiny mute">${dateTime(x.t)}</div></div>`).join('') || '<div class="empty small">알림 기록이 없습니다</div>'}</div>
  <button class="btn block" style="margin-top:12px" data-action="clear-alerts">알림 기록 지우기</button>`;
  return html;
}

// ---------- 설정 ----------
const FIELDS = [
  ['자금 관리', [
    ['capital', '투자 원금', '원', '일일 손익률 계산 기준'],
    ['firstEntry', '1차 진입 자금 (실전)', '원'],
    ['paperCapital', '모의투자 운용 원금', '원', '모의·PATTERN 계좌. 변경 후 「모의 계좌 초기화」 시 적용'], ['paperOrderAmount', '모의투자 1회 매수 금액', '원'], ['addEntry', '추가 매매 자금', '원', '수익 중인 종목만 추가 매수 가능 (물타기 금지)'], ['reserve', '예비 현금', '원'],
    ['riskPerTradePct', '1회 매매 허용 손실', '%', '남은 손실 한도(중단 기준까지)의 비율'],
  ]],
  ['일일 손익 단계 (원금 대비)', [
    ['dailyTargetPct', '일일 목표 수익률', '%', '도달 시 당일 매매 종료·수익 확정'],
    ['reduceAtPct', '비중 축소 손실', '%'], ['reduceRatio', '축소 시 진입 비중', '%'],
    ['haltAtPct', '매매 중단·정리 손실', '%'], ['emergencyAtPct', '비상 청산 경고 손실', '%'],
    ['maxConsecutiveSL', '연속 손절 종료 횟수', '회'],
    ['profitTiers', '수익 보호 (최고:하락)', 'text', '예: 5:3,10:7,15:12 → +5% 달성 후 +3%로 떨어지면 종료'],
  ]],
  ['익절·손절', [
    ['tp1Pct', '1차 익절', '%'], ['tp2Pct', '2차 익절', '%'], ['slPct', '기본 손절', '%'],
    ['paperTp1SellRatio', '1차 익절 매도 비율', '%'], ['paperAutoExit', '모의투자 자동 익절·손절', 'bool'],
    ['afterTp1Mode', '1차 익절 후 나머지 손절', 'select:keep=최초 손절 유지|be=본전 손절|trail=추적 손절', '검증·모의 계좌 기준. 세 방식 성과는 성적표에서 항상 함께 비교됩니다. 바꾸면 새 설정 버전 표본으로 다시 셉니다'],
  ]],
  ['전략 검증', [
    ['gateOn', '미검증 전략 실전 신호 제외', 'bool', '끄면 검증 안 된 전략도 매매 후보가 됩니다 (권장하지 않음)'],
    ['gateMinSignals', '일반 전략 최소 검증 건수', '건'], ['patternMinTrades', 'PATTERN 최소 거래 횟수', '회'],
    ['execDelaySec', '모의 체결 지연', '초'],
    ['gateMaxDDPct', '허용 누적 낙폭', '%p'], ['gateMaxLossStreak', '허용 연속 손실', '회'], ['gateMinRegime', '현재 국면 최소 표본', '건'],
  ]],
  ['거래 비용', [
    ['feePct', '거래 수수료 (편도)', '%', '업비트 원화마켓 0.05%'], ['slippagePct', '예상 슬리피지 (편도)', '%', '호가 분석값이 더 크면 큰 값 적용'],
  ]],
  ['종목 선별 기준', [
    ['candidateScore', '매매 후보 최소 점수', '점'], ['waitScore', '진입 대기 최소 점수', '점'], ['minRR', '최소 손익비', '배'],
    ['rrMode', '손익비 계산 기준', 'select:tp1=1차 익절 전량 (엄격)|plan=분할 익절 계획', '익절 3%·손절 2%·비용 0.2%면 1차 전량 1.27, 분할 1.73'],
    ['entryMaxAgeSec', '신규 진입 시세 유효시간', '초', '최근 체결이 이 시간 안에 있어야 신호'], ['monitorMaxAgeSec', '보유 감시 시세 유효시간', '초', '넘으면 손절 감시 중단 표시'],
    ['minVolume24h', '최소 24시간 거래대금', '원'], ['overheat24hPct', '과열: 24시간 상승률', '%'], ['overheat15mPct', '과열: 15분 상승률', '%'],
    ['maxSpreadPct', '최대 호가 차이', '%'], ['excludeList', '직접 제외 종목', 'text', '쉼표 구분 (예: KRW-XRP, DOGE)'],
  ]],
  ['알림', [
    ['notifyOn', '시스템 알림', 'bool'], ['soundOn', '알림음', 'bool'], ['notifyVolumeSpike', '거래량 급증', 'bool'], ['notifySignal', '매매 조건 충족', 'bool'],
    ['notifyTpSl', '익절·손절 도달', 'bool'], ['notifyLossLimit', '손실 한도·수익 보호', 'bool'], ['notifyConnection', 'API 연결 끊김', 'bool'],
  ]],
  ['Mac 계좌 연동', [['linkUrl', '연동 대시보드 주소', 'text', '「4_아이폰연결」이 알려 준 https://….ts.net 주소. 이 앱은 실계좌의 「신규 진입 중단 여부·오늘 손익률」만 읽어 손실 한도 도달 시 실전 신호를 막습니다. 금액·종목·체결 내역은 가져오지 않습니다']]],
  ['데이터', [['dataSaver', '데이터 절약 모드', 'bool', '거래대금 상위 80종목만 실시간 구독 (셀룰러 사용량 감소)']]],
];

export function settings(st) {
  const s = st.settings;
  const ns = notificationSupport();
  let html = '';
  for (const [title, fields] of FIELDS) {
    html += `<div class="section-title"><span>${title}</span></div><div class="card">`;
    for (const [key, label, unit, hint] of fields) {
      const id = 'set_' + key;
      if (unit === 'bool') html += `<div class="field"><label for="${id}">${label}${hint ? `<div class="hint">${hint}</div>` : ''}</label><label class="switch"><input type="checkbox" id="${id}" data-setting="${key}" ${s[key] ? 'checked' : ''}><span></span></label></div>`;
      else if (unit.startsWith('select:')) html += `<div class="field"><label for="${id}">${label}${hint ? `<div class="hint">${hint}</div>` : ''}</label><select id="${id}" data-setting="${key}">${unit.slice(7).split('|').map((o) => { const [v, l] = o.split('='); return `<option value="${v}" ${s[key] === v ? 'selected' : ''}>${l}</option>`; }).join('')}</select></div>`;
      else if (unit === 'text') html += `<div class="field"><label for="${id}">${label}${hint ? `<div class="hint">${hint}</div>` : ''}</label><input type="text" class="wide" id="${id}" data-setting="${key}" value="${esc(s[key])}"></div>`;
      else html += `<div class="field"><label for="${id}">${label} <span class="mute small">(${unit})</span>${hint ? `<div class="hint">${hint}</div>` : ''}</label><input type="number" inputmode="decimal" step="any" id="${id}" data-setting="${key}" value="${s[key]}"></div>`;
    }
    if (title === '자금 관리') html += `<div class="tiny mute" style="margin-top:8px">현재 기준: 일일 목표 ${won(dailyTarget(s))} · 중단 손실 ${won(-dailyMaxLoss(s))} · 1회 최대 손실 약 ${won(-dailyMaxLoss(s) * s.riskPerTradePct / 100)}</div>`;
    if (title === '알림') html += `<div class="notice">시스템 알림 상태: ${ns.permission === 'granted' ? '허용됨' : ns.permission === 'denied' ? '거부됨 (iPhone 설정 → 알림에서 변경)' : ns.permission === 'unsupported' ? '이 브라우저에서 미지원' : '아직 요청 안 함'}${ns.ios && !ns.standalone ? '<br>iPhone은 홈 화면에 추가한 앱에서만 시스템 알림을 지원합니다 (iOS 16.4 이상).' : ''}<br><b>제한</b>: 앱이 화면에 떠 있을 때만 알림이 동작합니다. 화면이 꺼지거나 다른 앱을 쓰면 iOS가 웹앱 실행을 멈춰 시세 감시와 알림이 중단됩니다.</div>
      <div class="btns"><button class="btn" data-action="ask-notify">알림 권한 요청</button><button class="btn" data-action="test-notify">테스트 알림</button></div>`;
    html += `</div>`;
  }
  html += `<div class="section-title"><span>초기화</span></div><div class="card"><div class="btns">
    <button class="btn" data-action="reset-settings">설정 기본값 복원</button><button class="btn" data-action="reset-paper">모의 계좌 초기화</button></div>
    <div class="tiny mute" style="margin-top:8px">모든 데이터는 이 기기(브라우저)에만 저장되며 외부로 전송되지 않습니다. Safari 방문 기록·웹사이트 데이터를 지우면 함께 삭제됩니다.</div></div>`;
  html += `<div class="section-title"><span>홈 화면에 추가 (iPhone)</span></div><div class="card small sub">
    1. Safari로 이 주소를 엽니다.<br>2. 하단 공유 버튼(네모에 위쪽 화살표)을 누릅니다.<br>3. 「홈 화면에 추가」를 누르고 「추가」를 누릅니다.<br>4. 홈 화면의 「단타 스캐너」 아이콘으로 실행하면 전체 화면 앱처럼 동작합니다.</div>`;
  return html + disclaimer();
}

export { DEFAULT_SETTINGS };
