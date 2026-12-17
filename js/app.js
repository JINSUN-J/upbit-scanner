// 앱 진입점: 상태 관리 · 주기 루프 · 이벤트 처리
import { loadSettings, saveSettings, DEFAULT_SETTINGS, store, kstDate, APP_VERSION } from './config.js';
import { fetchMarkets, UpbitSocket, slots } from './api.js';
import { Scanner, BTC } from './scanner.js';
import { signalShock, exitAdvice, CANCEL_RULE } from './guard.js';
import { ADAPT, decide } from './adapt.js';
import { Account, evaluateRisk, checkPositions, tradesToCsv, csvCell } from './trading.js';
import { SignalTracker, CHECKPOINTS, STRATEGY } from './signals.js';
import { computeGates, gateFor } from './gate.js';
import { feedHealthy, freshPrices, pausedPositions, recheckEntry, signalKind, settingsVersion } from './safety.js';
import { runLab, labRuns, clearLabRuns, STRATEGIES } from './lab.js';
import { runMorning9 } from './morning9.js';
import { PRE, PRE_LABEL, PAT_LABEL, features as preFeatures, detect as preDetect, detectPatterns, barsFromTicks, watchExcluded, SurgeTracker } from './precursor.js';
import { roundTrip, marketSellSim } from './guard.js';
import { LAB, placeLab, feedTrades, stepExits, summarizeLab, bookFeatures } from './limitlab.js';
import { FW, fwNew, fwIngest, fwSignal, fwEarlySignal, fwPrepared, fwExit, fwLog } from './firstwave.js';
import { r3Load, r3Persist, r3Open, r3Step, r3NoteSignal, crashCheck, summarizeR3, R3_P2, R3_STOP_ROWS, STOP_LABEL as R3_STOP_LABEL } from './r3lab.js';
import * as notify from './notify.js';
import * as V from './views.js';
import { scorecard } from './scorecard.js';
import { AIF, aifNew, aifOrder, aifStep, aifEquity } from './aifund.js';
import { drawChart } from './chart.js';
import { won, price as fmtPrice, esc, ago, STATUS } from './format.js';
const STATUS_LABEL = (k) => (STATUS[k] ? STATUS[k].label : k);

const PATTERN_KEYS = ['patternA', 'patternB', 'patternC'];
const INFLOW_KEY = 'inflowAuto'; // 유입 신호 전용 독립 모의계좌 (연구용, 실전 신호와 무관)
const CMP_KEYS = { cmpNew: '새 방식 (전략별 평가)', cmpLegacy: '기존 방식 (단일 점수표)', vRotation: '전용 검증: 알트 순환매·자금 유입', vTrend: '전용 검증: 중기 추세 추종', vVolBreakout: '전용 검증: 거래량 돌파', vPreGen: '급등 전조 (일반 시간대)', vPreOpen: '급등 전조 (오전 9시 전후)', vChase: '급등 후 추격 (비교용)', vAccum: '연구: 매집 추정형', vStair: '연구: 계단식 상승형', vSecond: '연구: 2차 상승형' };
const PRE_ACC = { pre_gen: 'vPreGen', pre_open9: 'vPreOpen', chase15: 'vChase', pat_accum: 'vAccum', pat_stair: 'vStair', pat_second: 'vSecond' };
const LIQ = { maxSpreadPct: 0.6, maxRoundTripPct: 1.0 }; // 연구 계좌 진입 전 실제 매수 가능 여부 (왕복 비용 = 스프레드·호가 소진·수수료) // v1.4.0 급등 전조 독립 모의계좌 (호가 소진 체결)
// v1.4.2 표본 수집 전용 연구 계좌: 기존 9개 계좌와 같은 매수·매도 조건, 원금 100만 원 · 1회 2만 원 (기존 계좌·검증 게이트와 완전 분리)
const SAMPLE = { capital: 1000000, order: 20000 };
const MIRROR = { vPreGen: 'vPreGenS', vPreOpen: 'vPreOpenS', vChase: 'vChaseS', vAccum: 'vAccumS', vStair: 'vStairS', vSecond: 'vSecondS', cmpNew: 'cmpNewS', cmpLegacy: 'cmpLegacyS', inflowAuto: 'inflowAutoS' };
for (const [k, m] of Object.entries(MIRROR)) CMP_KEYS[m] = '표본용: ' + (CMP_KEYS[k] || '유입 신호 (기존)');
const SAMPLE_KEYS = new Set(Object.values(MIRROR));
const PRE_KEYS = new Set([...Object.values(PRE_ACC), ...Object.values(PRE_ACC).map((k) => MIRROR[k])]);
// v1.5.0 P0 추격 제한 독립 검증 (배포 이후 새 데이터만): 기존 전략 계좌 15개로 들어온 진입 신호를 그대로 받아
//  acNew = 신호 전 15분 상승률 ≤ +0.5%일 때만 매수, acCtl = 같은 신호 전부 매수 (대조군). 원금 100만 원 · 1회 2만 원 · 일일 손실·연속 손절 중단 없음.
// v1.5.0 2차 모의투자 검증 세션: 기존 전략 15개 계좌를 같은 원금·같은 1회 금액·같은 위험 규칙으로 새로 시작 (R2), 개선 버전(R2i = 같은 신호 + 추격 제한)과 같은 시간대 비교.
//  손실 한도·연속 손절은 세션 안에서 새로 적용하고, 도달하면 그 계좌의 2차 세션 종료. 세션 시작은 정상 작동 확인 후 수동 신호(round2.now)로.
const ANTI = { pre15Max: 0.5 };
const P0_ACC = { acNew: '추격 제한 연구: 신호 전 15분 ≤ +0.5%', acCtl: '추격 제한 연구: 대조군 (같은 신호 전부)' };
const R2_BASES = ['patternA', 'patternB', 'patternC', INFLOW_KEY, 'cmpNew', 'cmpLegacy', 'vRotation', 'vTrend', 'vVolBreakout', 'vPreGen', 'vPreOpen', 'vChase', 'vAccum', 'vStair', 'vSecond'];
const R2_BASE_LABEL = { patternA: 'PATTERN A', patternB: 'PATTERN B', patternC: 'PATTERN C', [INFLOW_KEY]: '유입 신호 (기존)' };
const BASE_OF = {};
for (const [k, v] of Object.entries(P0_ACC)) CMP_KEYS[k] = v;
for (const b of R2_BASES) {
  const lb = R2_BASE_LABEL[b] || CMP_KEYS[b];
  CMP_KEYS[b + 'R2'] = '2차 · 기존: ' + lb; BASE_OF[b + 'R2'] = b;
  CMP_KEYS[b + 'R2i'] = '2차 · 개선(추격 제한): ' + lb; BASE_OF[b + 'R2i'] = b;
}
const R2_KEYS = new Set(Object.keys(BASE_OF));
const P0_KEYS = new Set(Object.keys(P0_ACC));
const DERIVED = new Set([...R2_KEYS, ...P0_KEYS]);
const NOHALT_KEYS = new Set([...SAMPLE_KEYS, ...P0_KEYS]); // 당일 중단 없이 24시간 연구 (개별 손절·익절은 유지)
const orderAmt = (k, s) => (NOHALT_KEYS.has(k) ? SAMPLE.order : s.paperOrderAmount);
// v1.3.4: 세 전략 전용 검증 계좌 — 위험·차단이 아닌 발동은 점수·손익비와 관계없이 모두 모의 진입해 전략 자체의 성과를 본다 (연구용, 게이트·실전과 무관)
const V_STRAT = { rotation: 'vRotation', trend: 'vTrend', volBreakout: 'vVolBreakout' }; // 방식 비교용 독립 모의계좌 (게이트 무관, 연구용)

const st = {
  settings: loadSettings(),
  tab: 'home',
  analyses: [],
  alerts: notify.alertLog(),
  wsStatus: 'idle', wsDetail: '', lastData: null, lastMessage: 0, feedOk: false,
  btc: { label: '확인 중', detail: '' },
  deepLoaded: { loaded: 0, total: 0 }, queue: 0, deepCount: 0,
  pinned: new Set(store.get('pinned', [])),
  exploreQuery: '', exploreSort: 'inflow', paperSeg: 'account', historySeg: 'paper', labSeg: 'diag',
  detailCode: null,
  lab: { running: false, label: '', progress: 0, error: null, market: 'KRW-XRP', units: [5, 15, 60], bars: 1000, runId: null },
  gates: {},
  inflowTop: [],
  cancelLog: [],
  connLog: store.get('connLog', []),
  exitAdvice: {},
  condStats: { since: Date.now(), samples: 0, pass: {}, label: {}, onlyFail: {}, allButGate: 0, maxScore: 0, scoreHist: new Array(10).fill(0), legacyHist: new Array(10).fill(0), legacyMax: 0, legacyAllButGate: 0, rrReason: {}, rrPassLegacy: 0, bestSetup: {}, episodes: {}, epiCoins: {}, passOld: {} },
};
const SCORE_LEVELS = [40, 50, 60, 70, 80];
st.scanner = new Scanner(() => st.settings);
st.paper = new Account('paper', st.settings);
st.real = new Account('real', st.settings);
st.patterns = Object.fromEntries(PATTERN_KEYS.map((k) => [k, new Account(k, st.settings)]));
st.inflowAcc = new Account(INFLOW_KEY, st.settings);
st.cmpAcc = Object.fromEntries(Object.keys(CMP_KEYS).map((k) => [k, new Account(k, st.settings)]));
st.fastLog = store.get('fastLog', []); // 고득점 유입 → 긴급 분석 소요 시간 기록
st.signals = new SignalTracker();
// v1.1.0: 사용 이력이 없는 모의 계좌는 모의투자 운용 원금으로 맞춤
for (const acc of [st.paper, ...Object.values(st.patterns), st.inflowAcc, ...Object.entries(st.cmpAcc).filter(([k]) => !NOHALT_KEYS.has(k)).map(([, a]) => a)]) if (!acc.trades.length && acc.initialCapital !== st.settings.paperCapital) acc.reset(st.settings);
for (const k of NOHALT_KEYS) { const a = st.cmpAcc[k]; if (!a.trades.length && a.initialCapital !== SAMPLE.capital) a.reset({ ...st.settings, paperCapital: SAMPLE.capital }); }
st.sampleStart = store.get('sampleStart', null) || Date.now(); store.set('sampleStart', st.sampleStart); // 표본 계좌 시작 시각
st.p0Start = store.get('p0Start', null) || Date.now(); store.set('p0Start', st.p0Start); // 추격 제한 연구 시작 시각 (이후 새 데이터만)
st.round2 = store.get('round2', null); // 2차 검증 세션 {start, version, note}
st.antiLog = store.get('antiLog', []); // 진입 신호별 신호 전 15분 상승률 기록 (추격 매수 감소 여부 집계용)
st.versionLog = store.get('versionLog', []);
if (!st.versionLog.some((v) => v.version === '1.5.0')) { st.versionLog.push({ t: Date.now(), version: '1.5.0', changes: ['추격 제한 독립 검증 계좌 2개 (acNew·acCtl, 100만 원·2만 원, 중단 없음)', '지정가 매매 연구 (최우선 매수호가·중간가 × 5/15/30/60초, 대기 순서·부분 체결 반영, 실제 주문 없음)', '2차 모의투자 검증 세션 계좌 30개 (기존 15 + 개선 15, 같은 원금·금액·위험 규칙, 세션 안에서 한도 새로 적용)', '기존 25개 계좌·매매 규칙·검증 게이트 변경 없음 · 실전 자동 주문 비활성 유지'] }); store.set('versionLog', st.versionLog); }
globalThis.__startRound2 = (note) => { if (st.round2) return st.round2; st.round2 = { start: Date.now(), version: '1.5.0', note: note || '' }; store.set('round2', st.round2); return st.round2; };
st.lab = { pending: [], active: [], done: store.get('limitLab', []), skipped: store.get('limitLabSkip', 0) };
st.labStart = store.get('labStart', null) || Date.now(); store.set('labStart', st.labStart);
// v1.6.0 3차 연구 (개선안 A~F · 손절 A~G, 실제 주문 없음, 기존 57개 계좌와 분리)
st.r3 = r3Load(store.get('r3', null)); store.set('r3', r3Persist(st.r3));
if (!st.versionLog.some((v) => v.version === '1.6.0')) { st.versionLog.push({ t: Date.now(), version: '1.6.0', changes: ['3차 연구 추가 (실제 주문 없음): 개선안 A 대조군 · B 손절 시 신호 무효화 · C 급락 직후 매수 제한 · D 중간가 지정가 · E D+추격 제한 · F 전부 결합', '손절 연구: −2/−3/−4/−5% 고정 · ATR · 지지선·추세 붕괴 · G 유동적(+−5% 강제·긴급 청산), 각각 신호 무효화 전/후 · 동일 금액/동일 허용 손실 두 기준', '같은 신호·같은 금액(2만 원)·같은 익절 규칙으로 비교', '기존 57개 계좌·2차 검증 조건·매매 규칙·검증 게이트 변경 없음 · 실전 자동 주문 비활성 유지'] }); store.set('versionLog', st.versionLog); }
// v1.4.3 실시간 모의매매 현황용 계좌 목록 (무인 실행기가 2초마다 live.json으로 내보냄 — 표시 전용, 매매 규칙과 무관)
const BASE_LABEL = { paper: '모의투자 (수동·실전 후보)', patternA: 'PATTERN A (실전 후보 검증)', patternB: 'PATTERN B (실전 후보 검증)', patternC: 'PATTERN C (실전 후보 검증)', [INFLOW_KEY]: '기존: 유입 신호' };
// v1.7.0 3차 모의투자 FIRST WAVE (원금 50만 · 1회 5만 · 최대 2종목, 실제 주문 없음, 기존 계좌와 분리)
st.fwAcc = new Account('fw3', { ...st.settings, paperCapital: FW.capital });
if (!st.fwAcc.trades.length && st.fwAcc.initialCapital !== FW.capital) st.fwAcc.reset({ ...st.settings, paperCapital: FW.capital });
st.fw = Object.assign(fwNew(), (() => { const o = store.get('fw3State', null) || {}; return { start: o.start || null, lastExit: o.lastExit || {}, dayHalt: o.dayHalt || {}, log: o.log || [], counts: o.counts || {} }; })());
st.fw.warmFrom = Date.now(); // 실행 시작 시각 이후 체결로만 1분봉을 만든다
if (!st.versionLog.some((v) => v.version === '1.7.0')) { st.versionLog.push({ t: Date.now(), version: '1.7.0', changes: ['3차 모의투자 FIRST WAVE 단일 가상계좌 (원금 50만 · 1회 5만 · 최대 2종목 · 하루 −3% 신규 중단 · 안전 손절 −5%)', '준비(30분 범위 ≤1.5%·분당 100만↑) → 시작(1분 +0.5%↑·거래대금 4배↑) → 확인(다음 봉 양봉·고가 갱신) 후 진입 · 스프레드 0.25% 이하', '청산: 최고 +2% 이후 최고가 −1.5% 종가 이탈 / 진입가 −2.5% 종가 이탈 / 120분 · 같은 종목 60분 재진입 금지', '기존 1·2차 계좌와 기록·조건 변경 없음 · 실전 자동 주문 비활성'] }); store.set('versionLog', st.versionLog); }
// v1.10.0 5차 AI 자율투자 (가상 50만 단일 계좌 · AI가 inbox로 가상 주문 요청 → 실행기가 실제 호가로 체결·실시간 손절·수익 보호·일일 −3% 강제)
st.aiAcc = new Account('aiFund', { ...st.settings, paperCapital: AIF.capital });
if (!st.aiAcc.trades.length && st.aiAcc.initialCapital !== AIF.capital) st.aiAcc.reset({ ...st.settings, paperCapital: AIF.capital });
st.aif = Object.assign(aifNew(), store.get('aifState', null) || {});
const aiMkt = (code) => { const m = st.scanner.markets.get(code); if (!m) return null; const lt = m.ticks && m.ticks.length ? m.ticks[m.ticks.length - 1][0] : 0; return { price: m.price, tickTs: lt, units: m.ob && m.ob.units && m.ob.units.length ? m.ob.units : null, obTs: m.ob ? m.ob.ts : 0, name: m.name }; };
st.aifWatch = new Set(); // AI가 매수 검토 중인 종목 (호가 미리 구독)
globalThis.__aiInbox = globalThis.__aiInbox || [];
function aifTick() {
  const s = st.settings, now = Date.now();
  for (const o of globalThis.__aiInbox.splice(0)) {
    if (!st.feedOk && o.action === 'buy') { if (!st.aif.processed.includes(o.id)) st.aif.processed.push(o.id); st.aif.results.push({ t: now, id: o.id, action: o.action, code: o.code, ok: false, msg: '시세 연결 끊김 — 신규 매수 중단' }); continue; }
    if (o.action === 'watch') { (o.codes || []).slice(0, 20).forEach((c) => st.aifWatch.add(c)); st.aif.results.push({ t: now, id: o.id, action: 'watch', ok: true, msg: `호가 구독 ${st.aifWatch.size}종목` }); continue; }
    try { aifOrder(st.aif, st.aiAcc, o, aiMkt, s, now); } catch (e) { st.aif.results.push({ t: now, id: o.id, action: o.action, code: o.code, ok: false, msg: '처리 오류: ' + e.message }); }
  }
  if (st.feedOk) aifStep(st.aif, st.aiAcc, aiMkt, s, now);
  if (!aifTick.saved || now - aifTick.saved > 5000) { aifTick.saved = now; store.set('aifState', st.aif); }
}
st.aifState = () => { const s = st.settings; const eq = aifEquity(st.aiAcc, aiMkt, s); return { t: Date.now(), version: APP_VERSION, limits: AIF, feedOk: !!st.feedOk, equity: eq, cash: st.aiAcc.cash, capital: st.aiAcc.initialCapital,
  positions: Object.values(st.aiAcc.positions).map((p) => { const m = aiMkt(p.code); return { code: p.code, name: p.name, avg: p.avgPrice, qty: p.qty, cost: p.costBasis, price: m && m.price, ret: m && m.price ? (m.price / p.avgPrice - 1) * 100 : null, openedAt: p.openedAt, prot: st.aif.prot[p.code] || null }; }),
  trades: st.aiAcc.trades.slice(-200), closed: st.aiAcc.closed.slice(-200), results: st.aif.results.slice(-200), log: st.aif.log.slice(-300), dayStart: st.aif.dayStart, dayHalt: st.aif.dayHalt, watch: [...st.aifWatch] }; };
// v1.11.0 6차 AI 능동형 자율투자 — 5차와 완전히 분리된 두 번째 가상 계좌(aiFund6), 같은 실행·위험 관리 모듈 사용
function makeFund(key, stateKey, opt = {}) {
  const F = { key, acc: new Account(key, { ...st.settings, paperCapital: AIF.capital }), S: Object.assign(aifNew(), store.get(stateKey, null) || {}), watch: new Set(), inbox: [] };
  if (!F.acc.trades.length && F.acc.initialCapital !== AIF.capital) F.acc.reset({ ...st.settings, paperCapital: AIF.capital });
  F.tick = () => {
    const s = st.settings, now = Date.now();
    for (const o of F.inbox.splice(0)) {
      if (!st.feedOk && o.action === 'buy') { if (!F.S.processed.includes(o.id)) F.S.processed.push(o.id); F.S.results.push({ t: now, id: o.id, action: o.action, code: o.code, ok: false, msg: '시세 연결 끊김 — 신규 매수 중단' }); continue; }
      if (o.action === 'watch') { (o.codes || []).slice(0, 20).forEach((c) => F.watch.add(c)); F.S.results.push({ t: now, id: o.id, action: 'watch', ok: true, msg: `호가 구독 ${F.watch.size}종목` }); continue; }
      try { aifOrder(F.S, F.acc, o, aiMkt, s, now, opt); } catch (e) { F.S.results.push({ t: now, id: o.id, action: o.action, code: o.code, ok: false, msg: '처리 오류: ' + e.message }); }
    }
    if (st.feedOk) aifStep(F.S, F.acc, aiMkt, s, now, opt);
    if (!F.saved || now - F.saved > 5000) { F.saved = now; store.set(stateKey, F.S); }
  };
  F.state = () => { const s = st.settings; return { t: Date.now(), account: key, version: APP_VERSION, limits: AIF, feedOk: !!st.feedOk, equity: aifEquity(F.acc, aiMkt, s), cash: F.acc.cash, capital: F.acc.initialCapital,
    positions: Object.values(F.acc.positions).map((p) => { const m = aiMkt(p.code); return { code: p.code, name: p.name, avg: p.avgPrice, qty: p.qty, cost: p.costBasis, price: m && m.price, ret: m && m.price ? (m.price / p.avgPrice - 1) * 100 : null, openedAt: p.openedAt, prot: F.S.prot[p.code] || null }; }),
    trades: F.acc.trades.slice(-200), closed: F.acc.closed.slice(-200), results: F.S.results.slice(-200), log: F.S.log.slice(-300), pending: F.S.pend || [], dayStart: F.S.dayStart, dayHalt: F.S.dayHalt, watch: [...F.watch], options: opt }; };
  return F;
}
st.ai6 = makeFund('aiFund6', 'aif6State');
globalThis.__aiInbox6 = st.ai6.inbox;
st.aif6State = st.ai6.state;
st.ai7 = makeFund('aiFund7', 'aif7State', { portfolioRisk: true }); // v1.12.0 7차 완전 자율 (지정가·목표가 분할 매도·보유 합산 위험 한도)
globalThis.__aiInbox7 = st.ai7.inbox;
st.aif7State = st.ai7.state;
if (!st.versionLog.some((v) => v.version === '1.12.0')) { st.versionLog.push({ t: Date.now(), version: '1.12.0', changes: ['7차 AI 완전 자율투자 가상 계좌(aiFund7, 50만) 추가 — 5·6차와 분리', '지정가 매수 대기(매도 1호가가 지정가 이하일 때 실제 호가로 체결, 만료 시 취소)·목표가 분할 매도·대기 취소 기능', '7차 전용: 보유 종목 손절 시 예상 손실 합계 + 신규 위험이 당일 남은 손실 허용 범위(−3% 기준)를 넘으면 매수 차단', '상태 파일의 version을 실행기 버전(APP_VERSION)으로 통일 · 5·6차 규칙 변경 없음'] }); store.set('versionLog', st.versionLog); }
if (!st.versionLog.some((v) => v.version === '1.11.0')) { st.versionLog.push({ t: Date.now(), version: '1.11.0', changes: ['6차 AI 능동형 자율투자 가상 계좌(aiFund6, 50만) 추가 — 5차와 기록·계좌 분리, 같은 실행·위험 관리(실시간 손절·수익 보호·일일 −3%·종목당 35%·동시 4종목·1회 손실 1.5%·물타기 금지)', '6차 주문 요청 폴더 ai-fund6/inbox, 상태 파일 ai-fund6/state.json', '5차·기존 계좌·1~4차 신규 매수 중단 변경 없음 · 실제 계좌 주문과 분리'] }); store.set('versionLog', st.versionLog); }
if (!st.versionLog.some((v) => v.version === '1.10.0')) { st.versionLog.push({ t: Date.now(), version: '1.10.0', changes: ['5차 AI 자율투자 가상 계좌(aiFund, 50만) 추가 — AI는 가상 주문 요청 파일만 작성, 실행기가 실제 호가로 체결', '실시간 손절·수익 보호(고점 대비 %)·일일 −3% 도달 시 신규 매수 중단 및 전량 정리 · 종목당 35% · 동시 4종목 · 1회 예상 손실 1.5% · 물타기 금지 · 손실 후 2시간 재매수 금지 · 15분 지난 요청·중복 요청 차단 · 시세 60초/호가 10초 지연 시 매수 중단', 'AI는 손절선을 올리거나 보호 폭을 좁히는 것만 가능(완화 불가)', '실제 계좌 주문 기능과 분리 · 기존 계좌·신규 매수 중단(1~4차) 상태 변경 없음'] }); store.set('versionLog', st.versionLog); }
// v1.8.0 4차 FIRST WAVE EARLY (확인 봉 없이 시작 봉 마감 직후 진입 — 그 외 3차와 동일, 독립 원금 50만)
st.fw4Acc = new Account('fw4', { ...st.settings, paperCapital: FW.capital });
if (!st.fw4Acc.trades.length && st.fw4Acc.initialCapital !== FW.capital) st.fw4Acc.reset({ ...st.settings, paperCapital: FW.capital });
st.fw4 = (() => { const o = store.get('fw4State', null) || {}; return { start: o.start || null, lastExit: o.lastExit || {}, dayHalt: o.dayHalt || {}, log: o.log || [], counts: o.counts || {} }; })();
if (!st.versionLog.some((v) => v.version === '1.8.0')) { st.versionLog.push({ t: Date.now(), version: '1.8.0', changes: ['4차 모의투자 FIRST WAVE EARLY 추가 (독립 원금 50만): 3차와 같은 횡보·거래대금·돌파·호가·청산·재매수 제한·비용, 다음 1분봉 확인만 제거하고 시작 봉 마감 직후 진입', '준비 완료 종목(30분 횡보·분당 100만↑) 최대 60개 호가 미리 구독 (체결가 확인용, 매매 조건 변경 아님)', '3차 조건 변경 없음 · 기존 계좌·기록 변경 없음 · 실전 자동 주문 비활성'] }); store.set('versionLog', st.versionLog); }
// v1.9.0 전체 모의투자 신규 매수 중단 (2026-12-17 사용자 지시). 기록·설정·데이터 수집 유지, 보유 종목은 기존 청산 규칙으로 관리, 실전 주문 비활성.
st.entryHalt = store.get('entryHalt', null) || { t: Date.now(), reason: '1~4차 종합 재검토를 위해 전체 모의투자 신규 매수 중단 (2026-12-17 사용자 지시) — 보유 종목은 기존 청산 규칙으로 관리' };
store.set('entryHalt', st.entryHalt);
if (!st.versionLog.some((v) => v.version === '1.9.0')) { st.versionLog.push({ t: Date.now(), version: '1.9.0', changes: ['전체 모의계좌(1·2차·표본·추격 제한·3·4차)와 지정가·3차 연구의 신규 가상 매수 중단', '보유 종목은 기존 청산 규칙대로 관리 · 신호 기록·시세·체결·호가 수집 유지', '기록·설정 삭제나 초기화 없음 · 실전 자동 주문 비활성'] }); store.set('versionLog', st.versionLog); }
// v1.9.1 데이터 정확성 수정 (2026-12-17 사용자 승인): 체결 중복 판정·슬리피지 중복 차감. 전략 조건·손실 제한·기존 기록 변경 없음.
if (!st.versionLog.some((v) => v.version === '1.9.1')) { st.versionLog.push({ t: Date.now(), version: '1.9.1', changes: ['체결 중복 판정을 체결번호+시각+가격+수량으로 변경 (같은 체결번호의 서로 다른 체결 누락 수정 — 수정 전 거래대금 약 23% 과소 집계)', '호가 소진 평균가로 체결한 모의 매매에 슬리피지 0.05%를 다시 더하지 않음 (중복 차감 수정). 호가 미수신 시 가정 체결은 기존대로', '이전 기록은 그대로 보존 — 수정 시각 이후 기록부터 적용'] }); store.set('versionLog', st.versionLog); }
st.fw4Risk = () => { const d = kstDate(); const h = st.fw4.dayHalt[d]; return h ? { halted: true, haltReason: `일일 손실 −${FW.dayLossPct}% 도달 — 오늘 신규 매수 중단`, t: h } : { halted: false }; };
st.fwRisk = () => { const d = kstDate(); const h = st.fw.dayHalt[d]; return h ? { halted: true, haltReason: `일일 손실 −${FW.dayLossPct}% 도달 — 오늘 신규 매수 중단`, t: h } : { halted: false }; };
st.accountList = () => [
  { key: 'aiFund7', label: '7차 AI 완전 자율투자 (가상 50만 · 지정가·분할 매도 · 합산 위험 한도)', group: 'aiFund7', acc: st.ai7.acc, risk: { halted: !!st.ai7.S.dayHalt[new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)] }, order: 0 },
  { key: 'aiFund6', label: '6차 AI 능동형 자율투자 (가상 50만 · 판단 주기 자율)', group: 'aiFund6', acc: st.ai6.acc, risk: { halted: !!st.ai6.S.dayHalt[new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)] }, order: 0 },
  { key: 'aiFund', label: '5차 AI 자율투자 (가상 50만 · AI 판단 · 실행기 위험 관리)', group: 'aiFund', acc: st.aiAcc, risk: { halted: !!st.aif.dayHalt[new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)] }, order: 0 },
  { key: 'fw3', label: '3차 FIRST WAVE (원금 50만 · 1회 5만 · 최대 2종목)', group: 'fw3', acc: st.fwAcc, risk: st.fwRisk(), order: FW.order },
  { key: 'fw4', label: '4차 FIRST WAVE EARLY (원금 50만 · 1회 5만 · 최대 2종목)', group: 'fw4', acc: st.fw4Acc, risk: st.fw4Risk(), order: FW.order },
  ...['patternA', 'patternB', 'patternC'].map((k) => ({ key: k, label: BASE_LABEL[k], group: 'candidate', acc: st.patterns[k], risk: st.patRisk && st.patRisk[k], order: st.settings.paperOrderAmount })),
  { key: 'paper', label: BASE_LABEL.paper, group: 'candidate', acc: st.paper, risk: st.riskPaper, order: st.settings.paperOrderAmount },
  { key: INFLOW_KEY, label: BASE_LABEL[INFLOW_KEY], group: 'base', acc: st.inflowAcc, risk: st.inflowRisk, order: st.settings.paperOrderAmount },
  ...Object.keys(CMP_KEYS).map((k) => ({ key: k, label: CMP_KEYS[k], group: SAMPLE_KEYS.has(k) ? 'sample' : P0_KEYS.has(k) ? 'p0' : R2_KEYS.has(k) ? (k.endsWith('R2i') ? 'r2i' : 'r2') : 'base', base: BASE_OF[k] || null, acc: st.cmpAcc[k], risk: st.cmpRisk && st.cmpRisk[k], order: orderAmt(k, st.settings) })),
];
// 계좌 상태 (표시 전용): 연결 오류 > 일일 손실 한도 > 연속 손절 > 기타 중단 > 잔고 부족 > 정상 매매 중(보유 또는 30분 안 매수) > 매수 조건 대기
st.accountStatus = ({ acc, risk, order, key }) => {
  if (!st.feedOk) return { code: 'conn', label: '데이터 연결 오류' };
  if (st.entryHalt && !/^aiFund/.test(key)) return { code: 'halt', label: Object.keys(acc.positions).length ? '신규 매수 중단 · 보유 종목 청산 관리 중' : '신규 매수 중단 (전체 모의투자)', why: st.entryHalt.reason };
  if (R2_KEYS.has(key) && !st.round2) return { code: 'pending', label: '2차 검증 시작 전' };
  if (risk && risk.halted) {
    if (risk.sessionEnd) return { code: risk.sessionEnd.reason.includes('연속') ? 'streak' : 'loss', label: risk.sessionEnd.reason.includes('연속') ? '연속 손절로 중단' : '일일 손실 한도 도달', why: '2차 세션 종료 — ' + risk.sessionEnd.reason };
    const why = risk.haltReason || '';
    if (why.includes('연속')) return { code: 'streak', label: '연속 손절로 중단', why };
    if (why.includes('손실')) return { code: 'loss', label: '일일 손실 한도 도달', why };
    return { code: 'halt', label: '당일 매매 종료 (목표·수익 보호)', why };
  }
  if (acc.cash < order * (1 + st.settings.feePct / 100)) return { code: 'cash', label: '가상 잔고 부족' };
  const lastBuy = [...acc.trades].reverse().find((t) => t.side === 'buy');
  if (Object.keys(acc.positions).length || (lastBuy && Date.now() - lastBuy.time < 30 * 60000)) return { code: 'active', label: '정상 매매 중', shadow: risk && risk.shadowHalted ? risk.shadowReason : null };
  return { code: 'wait', label: '매수 조건 대기 중', shadow: risk && risk.shadowHalted ? risk.shadowReason : null };
};

const seen = new Set(store.get('seenSignals', []));
const pendingEntries = [];
// v1.4.0 급등 전조: 전 종목 감시 기록 · 정밀 분석 강제 투입 목록 · 급등 사건
const APP_STARTED = Date.now();
st.preLog = store.get('preLog', []);
st.preWatch = new Map(); // code -> 만료 시각 (전조 감지 종목은 30분간 정밀 분석·호가 구독에 강제 포함)
st.surge = new SurgeTracker(store.get('surgeEvents', []));
st.liqLog = store.get('liqLog', []); // 연구 계좌 진입 전 유동성 점검 기록
st.deepFirst = store.get('deepFirst', { day: '', at: {} }); // 오늘 정밀 분석에 처음 들어온 시각 (감지 지연 비교용)
let lastPre = 0;
let prevStatus = new Map();
// 진단 집계 영구 저장 (v1.2.0): 앱을 닫거나 업데이트해도 누적 — 판정 기준(cfg)이 바뀔 때만 새로 시작
function freshCondStats(cfg) {
  return { cfg, since: Date.now(), observedMs: 0, samples: 0, pass: {}, label: {}, onlyFail: {}, allButGate: 0, maxScore: 0, scoreHist: new Array(10).fill(0), legacyHist: new Array(10).fill(0), legacyMax: 0, legacyAllButGate: 0, rrReason: {}, rrPassLegacy: 0, bestSetup: {}, episodes: {}, epiCoins: {}, passOld: {} };
}
function loadCondStats() {
  const v = store.get('condStats.v120', null);
  if (!v || !v.cfg) return null;
  v.epiCoins = Object.fromEntries(Object.entries(v.epiCoins || {}).map(([k, arr]) => [k, new Set(arr)]));
  return { ...freshCondStats(v.cfg), ...v };
}
function saveCondStats(force) {
  const cs = st.condStats;
  if (!cs.cfg || (!force && Date.now() - (saveCondStats.t || 0) < 15000)) return;
  saveCondStats.t = Date.now();
  store.set('condStats.v120', { ...cs, epiCoins: Object.fromEntries(Object.entries(cs.epiCoins).map(([k, set]) => [k, [...set].slice(-300)])) });
}
let lastObsAt = 0;
const epiState = new Map(); // 기회 단위 집계용 직전 상태
const shockTrack = new Map(), shockCool = new Map(); // 신호 후 급변 취소 추적
const signalAt = new Map();
let lastSub = 0;
let hiddenAt = null;
let connDownSince = null;

// ---------- 연결 ----------
const socket = new UpbitSocket({
  onTicker: (t) => { st.scanner.onTicker(t); st.lastData = Date.now(); st.lastMessage = Date.now(); },
  onTrade: (t) => { st.scanner.onTrade(t); st.lastData = Date.now(); st.lastMessage = Date.now(); },
  onOrderbook: (ob) => { st.scanner.onOrderbook(ob); st.lastMessage = Date.now(); },
  onStatus: (state, detail) => {
    st.wsStatus = state; st.wsDetail = detail;
    // 연결 상태 변화 기록 (끊김 원인·복구 시간) — 영구 저장, 최근 300건
    const prevConn = st.connLog[0];
    if (!prevConn || prevConn.state !== state || prevConn.detail !== detail) {
      const ev = { t: Date.now(), state, detail, downSec: state === 'open' && connDownSince ? Math.round((Date.now() - connDownSince) / 1000) : null };
      st.connLog.unshift(ev); st.connLog.length = Math.min(st.connLog.length, 300);
      store.set('connLog', st.connLog);
    }
    if (state === 'open') {
      if (connDownSince && Date.now() - connDownSince > 10000) toast({ title: '시세 재연결됨', body: '실시간 업비트 시세 수신을 다시 시작했습니다.', level: 'info' });
      connDownSince = null;
    } else if (state === 'closed' || state === 'error') {
      if (!connDownSince) connDownSince = Date.now();
    }
    renderHeader();
  },
});
slots.onChange((s) => { st.queue = s.pending; st.rateLimit = { fails: s.fails, until: s.blockedUntil }; });

async function loadMarkets() {
  try {
    const list = await fetchMarkets();
    st.scanner.setMarketList(list);
    store.set('marketCache', { t: Date.now(), list: list.filter((m) => m.market.startsWith('KRW-')) });
    updateSubscriptions(true);
    return true;
  } catch (e) {
    st.wsDetail = '종목 목록 조회 실패: ' + e.message;
    renderHeader();
    setTimeout(loadMarkets, 15000);
    return false;
  }
}

function positionCodes() {
  return [st.paper, st.real, ...Object.values(st.patterns), ...[...PRE_KEYS].filter((k) => !SAMPLE_KEYS.has(k)).map((k) => st.cmpAcc[k]).filter(Boolean)].flatMap((a) => Object.keys(a.positions)); // 연구 계좌 보유 종목도 호가 구독 유지 (청산을 실제 매수 호가로)
}

function updateSubscriptions(force) {
  const s = st.settings;
  let tickers = st.scanner.codes();
  if (s.dataSaver) {
    const top = [...st.scanner.markets.values()].sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, 80).map((m) => m.code);
    tickers = [...new Set([...top, ...st.scanner.deepSet, ...positionCodes(), ...st.pinned])];
  }
  let ob = st.scanner.deepSet.slice(0, globalThis.__ADAPTIVE_DEEP ? 40 : 15);
  const aiCodes = [...Object.keys(st.aiAcc.positions), ...st.aifWatch, ...Object.keys(st.ai6.acc.positions), ...st.ai6.watch, ...Object.keys(st.ai7.acc.positions), ...st.ai7.watch, ...(st.ai7.S.pend || []).map((x) => x.code)]; // 5차 AI 계좌 보유·검토 종목은 맨 앞 (잘리지 않게)
  // 표본 계좌 보유 종목은 정밀 분석(분봉 요청)에 넣지 않고 호가만 구독 — 청산을 실제 매수 호가로 (최대 150종목)
  if (globalThis.__ADAPTIVE_DEEP) ob = [...new Set([...ob, ...[...SAMPLE_KEYS].filter((k) => PRE_KEYS.has(k)).flatMap((k) => Object.keys(st.cmpAcc[k].positions))])].slice(0, 150);
  // v1.5.0 지정가 연구 대기·보유 종목, 추격 제한·2차 검증 계좌 보유 종목도 호가 구독 (체결 판정·청산을 실제 호가로, 최대 150종목)
  if (globalThis.__ADAPTIVE_DEEP) ob = [...new Set([...ob, ...st.lab.pending.map((x) => x.code), ...st.lab.active.map((r) => r.code), ...st.r3.pos.map((p) => p.code), ...Object.keys(st.fwAcc.positions), ...Object.keys(st.fw4Acc.positions), ...[...DERIVED].flatMap((k) => Object.keys(st.cmpAcc[k].positions)), ...(st.fw.prepList || [])])].slice(0, 150); // 3·4차 준비 종목은 맨 뒤 (기존 계좌 보유 종목 구독을 밀어내지 않음)
  ob = [...new Set([...aiCodes, ...ob])].slice(0, 150);
  if (force || Date.now() - lastSub > 30000) {
    lastSub = Date.now();
    socket.setCodes(tickers, ob);
  }
}

// ---------- 정밀 분석 종목 수 자동 조절 (v1.3.1, Mac 무인 실행기 전용: globalThis.__ADAPTIVE_DEEP) ----------
// 10개에서 시작해 10분 연속 건강하면 +5 (최대 30), 문제가 생기면 즉시 -5 (최소 10), 바꾼 뒤 5분은 유지.
// 건강 = 실시간 연결 정상 · 요청 실패·대기 없음 · 대기 요청이 대상 수의 3배 이하 · 분봉을 3분 넘게 못 받은 대상 20% 미만.
// 브라우저(아이폰)는 업비트 브라우저 호출 제한(10초당 1회) 때문에 기존 9개 고정.
const deepAdded = new Map(); // code -> 정밀 분석에 들어온 시각
function adaptiveDeep() {
  if (!globalThis.__ADAPTIVE_DEEP) return;
  const now = Date.now();
  // 재시작 시: 최근 24시간 안에 안정적으로 도달했던 목표에서 시작 (문제가 생기면 규칙대로 바로 줄임)
  const freshAdapt = !st.adapt;
  const prevLog = store.get('loadLog', []);
  const prevTo = prevLog[0] && now - prevLog[0].t < 86400000 ? prevLog[0].to : ADAPT.min;
  const A = st.adapt || (st.adapt = { target: Math.max(ADAPT.min, Math.min(ADAPT.max, prevTo)), changedAt: now, healthySince: now, log: prevLog });
  const set = st.scanner.deepSet;
  for (const c of set) if (!deepAdded.has(c)) deepAdded.set(c, now);
  for (const c of [...deepAdded.keys()]) if (!set.includes(c)) deepAdded.delete(c);
  const waiting = set.filter((c) => { const mm = st.scanner.markets.get(c); return mm && !mm.c1 && now - deepAdded.get(c) > 180000; }).length;
  const ss = slots.status();
  const m = { t: now, target: A.target, deep: set.length, feedOk: !!st.feedOk, queue: ss.pending, fails: ss.fails, blocked: ss.blockedUntil > now, waiting, waitingPct: set.length ? waiting / set.length * 100 : 0 };
  if (freshAdapt) { refreshDeepSet(); return; }
  const d = decide(A, m, now);
  m.problems = d.problems;
  st.adaptLast = m;
  if (d.change) {
    A.log.unshift({ ...m, from: A.from, to: A.target, reason: d.reason });
    A.log.length = Math.min(A.log.length, 300);
    store.set('loadLog', A.log);
    refreshDeepSet();
  }
}

function refreshDeepSet() {
  const n = globalThis.__ADAPTIVE_DEEP && st.adapt ? st.adapt.target : st.settings.dataSaver ? 6 : 9;
  // 분봉 대기열이 거의 비었을 때만 새 종목을 들인다 (요청 누적 방지)
  // v1.1.0: 유입 점수 60점 이상 상위 2종목은 대기 없이 정밀 분석에 우선 투입.
  // 기준선이 잠정(24시간 평균)이어도 투입한다 — 분봉을 받아야 정확한 기준선이 생기기 때문 (신호·알림·모의 진입은 기준선 확정 후에만)
  // 무인 실행기: 거래량·매수세 급증 종목 최대 5개를 순위와 관계없이 우선 (유입 60점 이상 또는 1분 거래 4배 이상)
  const fast = st.scanner.inflowRanking().filter((x) => x.inf.score >= 60 || (globalThis.__ADAPTIVE_DEEP && x.inf.st && x.inf.st.r1 >= 4 && (x.inf.st.change5m ?? 0) >= 0)).slice(0, globalThis.__ADAPTIVE_DEEP ? 5 : 2).map((x) => x.s.code);
  st.fastLane = fast;
  const preW = [...st.preWatch.entries()].filter(([, exp]) => exp > Date.now()).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c]) => c);
  st.scanner.pickDeepSet(n, [...fast, ...preW, ...st.pinned, ...positionCodes()], slots.queue.length <= 3 ? 1 : 0);
  st.deepCount = st.scanner.deepSet.length;
  st.scanner.scheduleCandles(() => {});
  updateSubscriptions(false);
}

// ---------- 주기 루프 ----------
function prices() {
  const p = {};
  for (const m of st.scanner.markets.values()) if (m.price) p[m.code] = m.price;
  return p;
}

function loop() {
  const s = st.settings;
  const P = prices();
  st.feedOk = feedHealthy(socket.isOpen(), st.lastMessage);
  // 판단·청산·성과 추적에는 신선한 가격만 사용 (연결 비정상이면 빈 맵)
  const F = freshPrices(st.scanner.markets.values(), st.feedOk, Date.now(), s.monitorMaxAgeSec * 1000);   // 보유 감시·성과 추적용
  const FE = freshPrices(st.scanner.markets.values(), st.feedOk, Date.now(), s.entryMaxAgeSec * 1000);  // 신규 진입용 (더 엄격)
  const cfg = settingsVersion(s);
  if (!st.feedOk && connDownSince && Date.now() - connDownSince > 10000 && s.notifyConnection) {
    notify.alert({ key: 'conn', title: 'API 연결 끊김', body: '실시간 시세가 끊겨 모든 매매 신호를 차단했습니다. 자동 재연결 중입니다.', level: 'danger', cooldownMs: 300000 }, s);
  }

  // 1) 위험 관리 (분석 전에 계산해 진입 비중에 반영)
  // 연결이 비정상이면 위험 평가를 멈추고 직전 결과를 유지 (오래된 가격으로 손익·청산 판단 금지)
  if (st.feedOk || !st.riskPaper) {
    st.riskPaper = handleRisk(st.paper, F, 'paper');
    st.riskReal = Object.keys(st.real.positions).length || st.real.trades.length ? handleRisk(st.real, F, 'real') : null;
    st.patRisk = Object.fromEntries(PATTERN_KEYS.map((k) => [k, handleRisk(st.patterns[k], F, k)]));
    st.inflowRisk = handleRisk(st.inflowAcc, F, INFLOW_KEY);
    st.cmpRisk = Object.fromEntries(Object.keys(CMP_KEYS).map((k) => [k, handleRisk(st.cmpAcc[k], F, k)]));
  }
  const patRisk = st.patRisk;

  // 2) 분석
  const ctx = { todayPnl: st.riskPaper.pnl, sizeMultiplier: st.riskPaper.sizeMultiplier, halted: st.riskPaper.halted, haltReason: st.riskPaper.haltReason, feedOk: st.feedOk };
  const analyses = st.scanner.analyzeAll(ctx);
  st.btc = st.scanner.btc;
  const btcA = analyses.find((a) => a.code === BTC);
  const regime = btcA ? btcA.regime : 'side';
  st.regime = regime;
  st.gates = computeGates(s, st.signals, st.patterns, regime);

  // 3) 검증 게이트 적용: 매매 후보는 "검증 통과 전략"이 현재 발동한 경우에만 유지
  for (const a of analyses) {
    a.preGateStatus = a.status; // 게이트 적용 전 상태 (검증 표본 분류에 사용)
    const fired = a.liveFired || [];
    const g = (f) => gateFor(st.gates, f.k, f.tf);
    const approved = fired.filter((f) => g(f) && g(f).state === 'approved');
    a.firedLabels = fired.map((f) => `${STRATEGY[f.k] || f.k}${f.tf ? ` (${f.tf}분)` : ''} · ${g(f) ? g(f).label : ''}`);
    // v1.1.0: 조건 충족 + 검증 통과 전략 발동 = 실전 매매 후보 / 조건 충족이지만 미검증 = 모의 매수 후보
    a.checks.push({ key: 'gate', label: '검증 통과 전략 발동 (실전 전용)', pass: approved.length > 0, detail: fired.length ? a.firedLabels.join(' / ') : '발동한 전략 없음' });
    if (a.status === 'candidate' && !approved.length) {
      a.status = 'paperCandidate';
      a.reasons.unshift(fired.length ? `미검증 참고 후보 — 매수 조건은 충족했지만 발동 전략이 아직 검증되지 않음 (${a.firedLabels.join(', ')}). 검증된 실전 신호가 아닙니다.` : '미검증 참고 후보 — 매수 조건은 충족했지만 검증 통과 전략이 발동하지 않음. 검증된 실전 신호가 아닙니다.');
    } else if (a.status === 'candidate') {
      a.reasons.unshift('실전 매매 후보 — 검증 통과 전략 발동: ' + approved.map((f) => STRATEGY[f.k]).join(', '));
    }
  }
  // 3-1) 실계좌 일일 손실 한도 (Mac 연동이 설정된 경우) — 도달 시 실전 신호 차단
  const lr = st.linkRisk;
  if (lr && lr.state === 'halt') {
    for (const a of analyses) {
      if (a.status !== 'candidate' && a.status !== 'paperCandidate') continue;
      a.status = 'watch';
      a.reasons.unshift(`실계좌 일일 손실 한도 도달 — 신규 진입 중단 (${lr.reason || ''})`);
      a.checks.push({ key: 'linkHalt', label: '실계좌 일일 손실 한도 미도달', pass: false, detail: `${lr.reason || ''} · 오늘 ${lr.today_pct == null ? '-' : lr.today_pct + '%'}` });
    }
  }
  // 4) 신호 후 가격 급변 → 신호 취소 (3분 안 ±1% 초과, 10분간 재신호 금지) — v1.3.0
  for (const a of analyses) {
    const now = Date.now();
    const cool = shockCool.get(a.code);
    const isCand = a.status === 'candidate' || a.status === 'paperCandidate';
    if (isCand && cool && now < cool.until) {
      a.cancelled = cool.reason; a.status = 'wait';
      a.reasons.unshift(`신호 취소 유지 (${Math.ceil((cool.until - now) / 60000)}분 남음): ${cool.reason}`);
      a.checks.push({ key: 'shock', label: '신호 후 가격 급변 없음', pass: false, detail: cool.reason });
      continue;
    }
    if (isCand) {
      if (!shockTrack.has(a.code)) shockTrack.set(a.code, { t: now, price: a.price, status: a.status });
      const sh = signalShock(shockTrack.get(a.code), a.price, now);
      if (sh) {
        shockCool.set(a.code, { until: now + CANCEL_RULE.cooldownMs, reason: sh.reason });
        st.cancelLog.unshift({ t: now, code: a.code, name: a.name, move: sh.move, status: a.status, score: a.score });
        st.cancelLog.length = Math.min(st.cancelLog.length, 50);
        if (a.status === 'candidate' && s.notifySignal) notify.alert({ key: 'cancel:' + a.code, title: `신호 취소 · ${a.name}`, body: sh.reason, level: 'warn', category: 'signal' }, s);
        a.cancelled = sh.reason; a.status = 'wait'; a.reasons.unshift(sh.reason);
        a.checks.push({ key: 'shock', label: '신호 후 가격 급변 없음', pass: false, detail: sh.reason });
        shockTrack.delete(a.code);
      }
    } else shockTrack.delete(a.code);
  }
  // 5) 보유 종목 매도 검토 (모의·실전 기록 모두; 실전은 알림) — 자동 매도 아님
  st.exitAdvice = {};
  for (const [acc, real] of [[st.paper, false], [st.real, true]]) {
    for (const pos of Object.values(acc.positions)) {
      const a = analyses.find((x) => x.code === pos.code);
      if (!a || !a.exitF) continue;
      const adv = exitAdvice({ avgPrice: pos.avgPrice, high: Math.max(pos.high || 0, a.price), stop: pos.stop }, a.exitF);
      if (!adv.length) continue;
      st.exitAdvice[(real ? 'real:' : 'paper:') + pos.code] = { name: pos.name, real, adv, price: a.price, avgPrice: pos.avgPrice };
      if (real && s.notifyTpSl) for (const x of adv) notify.alert({ key: `exit:${pos.code}:${x.key}`, title: `매도 검토 (실전) · ${pos.name}`, body: `${x.text} · 현재 수익률 ${x.ret >= 0 ? '+' : ''}${x.ret.toFixed(2)}%`, level: x.level === 'danger' ? 'danger' : 'warn', category: 'tpsl', cooldownMs: 600000 }, s);
    }
  }
  for (const a of analyses) {
    if (a.status === 'candidate' || a.status === 'paperCandidate') { const k = a.code + a.status; if (!signalAt.has(k)) signalAt.set(k, Date.now()); a.signalAt = signalAt.get(k); }
    else { signalAt.delete(a.code + 'candidate'); signalAt.delete(a.code + 'paperCandidate'); }
  }
  st.analyses = analyses;
  if (globalThis.__ADAPTIVE_DEEP && (!loop.lastAdapt || Date.now() - loop.lastAdapt >= 60000)) { loop.lastAdapt = Date.now(); adaptiveDeep(); }
  { const now = Date.now(); if (st.feedOk && lastObsAt && now - lastObsAt < 10000) st.condStats.observedMs = (st.condStats.observedMs || 0) + (now - lastObsAt); lastObsAt = now; saveCondStats(); }
  const mk = [...st.scanner.markets.values()];
  if (!st.firstTickAt && st.lastData) st.firstTickAt = st.lastData;
  st.ready = {
    received: mk.filter((m) => m.price).length, total: mk.length,
    warmMin: st.firstTickAt ? (Date.now() - st.firstTickAt) / 60000 : 0, firstTickAt: st.firstTickAt,
    deepLoaded: st.scanner.deepSet.filter((c) => { const m = st.scanner.markets.get(c); return m && m.c1 && m.c5 && m.c15; }).length,
    deepTotal: st.scanner.deepSet.length,
  };
  st.deepLoaded = { loaded: analyses.length, total: st.scanner.deepSet.length };

  // 4) 신호 기록 · 전략별 모의계좌 진입 · 알림
  if (st.feedOk) {
    for (const a of analyses) {
      for (const f of a.liveFired || []) {
        const key = `${a.code}|${f.k}|${f.tf}|${f.t}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!FE[a.code]) continue; // 신규 진입용 신선도 기준을 넘긴 종목의 신호는 기록하지 않음
        const kind = signalKind(a); // eligible: 실제 매매 후보와 같은 조건 / scan: 탐색 신호(위험·차단 포함)
        st.signals.add({ kind, cfg, code: a.code, name: a.name, strategy: f.k, tf: f.tf, regime: f.regime, volMult: f.volMult, price: FE[a.code], score: a.score, inflowScore: a.inflow.score, reasons: a.reasons }, s);
        if (V_STRAT[f.k] && a.status !== 'risk' && !a.blocked) pendingEntries.push({ k: V_STRAT[f.k], code: a.code, name: a.name, t: Date.now(), score: a.score, regime: f.regime, signalPrice: FE[a.code] });
        if (PATTERN_KEYS.includes(f.k) && kind === 'eligible') pendingEntries.push({ k: f.k, code: a.code, name: a.name, t: Date.now(), score: a.score, regime: f.regime, signalPrice: FE[a.code] });
      }
      // 점수 기준별 독립 성과 추적 (40·50·60·70·80점) — 새 방식(전략별 최고점)과 기존 방식(단일 점수표)을 각각
      // 위험·차단·추격·진입 범위 밖은 제외, 손익비·게이트 조건은 적용하지 않음 (기준 검증용)
      const pass = (list, k) => (list.find((c) => c.key === k) || {}).pass;
      const okNew = ['safe', 'feed', 'chase', 'range'].every((k) => pass(a.checks, k));
      const okOld = ['safe', 'feed', 'chase', 'range'].every((k) => pass(a.legacy.checks, k));
      if (FE[a.code]) {
        for (const T of SCORE_LEVELS) {
          if (okNew && a.score >= T) st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: 'setup' + T, tf: null, regime: a.regime, price: FE[a.code], score: a.score, phase: a.phase && a.phase.key, parts: T === 40 ? { setup: a.setup, ...a.comp } : null, setupScores: T === 40 ? { breakout: a.setups.breakout.score, pullback: a.setups.pullback.score, early: a.setups.early.score, legacy: a.legacy.score, rr: +a.plan.rr.toFixed(2), weak: a.weak.filter((w) => w.hit).length } : null, reasons: [`${a.setups[a.setup].name} ${a.score}점`] }, s);
          for (const [sk, pre] of [['breakout', 'bo'], ['pullback', 'pb'], ['early', 'ea']]) {
            const sp = a.setups[sk];
            if (pass(a.checks, 'safe') && pass(a.checks, 'feed') && sp.inRange && !sp.chase && sp.score >= T) st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: pre + T, tf: null, regime: a.regime, price: FE[a.code], score: sp.score, reasons: [`${sp.name} ${sp.score}점`] }, s);
          }
          if (okOld && a.legacy.score >= T) st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: 'score' + T, tf: null, regime: a.regime, price: FE[a.code], score: a.legacy.score, reasons: [`기존 점수 ${a.legacy.score}`] }, s);
        }
        // 방식별 「게이트 외 모든 조건 충족」 기회 → 성과 기록 + 독립 모의계좌 진입 (연구용, 실전 신호 아님)
        const newCand = a.preGateStatus === 'candidate', oldCand = a.legacy.status === 'candidate';
        const rise = (key, cond) => { const k = key + a.code; const was = epiState.get(k); epiState.set(k, cond); return cond && !was; };
        // 고득점 종목 실제 결과 추적: 차단·위험 여부와 무관하게 70점 이상 진입 순간 기록 (차단이 손실을 막았는지 확인용)
        if (rise('hi70', a.score >= 70)) st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: 'hi70', tf: null, regime: a.regime, price: FE[a.code], score: a.score, status: a.status, phase: a.phase && a.phase.key, blockedBy: a.checks.filter((c) => !c.pass).map((c) => c.key), parts: { setup: a.setup, ...a.comp }, setupScores: { breakout: a.setups.breakout.score, pullback: a.setups.pullback.score, early: a.setups.early.score, legacy: a.legacy.score, rr: +a.plan.rr.toFixed(2), weak: a.weak.filter((w) => w.hit).length }, reasons: [`${STATUS_LABEL(a.status)} · ${a.setups[a.setup].name} ${a.score}점`, ...a.checks.filter((c) => !c.pass).map((c) => c.label)] }, s);
        if (rise('candNew', newCand)) { st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: 'candNew', tf: null, regime: a.regime, price: FE[a.code], score: a.score, reasons: a.reasons }, s); pendingEntries.push({ k: 'cmpNew', code: a.code, name: a.name, t: Date.now(), score: a.score, regime: a.regime, signalPrice: FE[a.code] }); }
        if (rise('candOld', oldCand)) { st.signals.add({ kind: 'study', cfg, code: a.code, name: a.name, strategy: 'candLegacy', tf: null, regime: a.regime, price: FE[a.code], score: a.legacy.score, reasons: a.reasons }, s); pendingEntries.push({ k: 'cmpLegacy', code: a.code, name: a.name, t: Date.now(), score: a.legacy.score, regime: a.regime, signalPrice: FE[a.code] }); }
      }
      // 조건별 통과율 집계 (2초 표본)
      if (a.code !== BTC) {
        const cs = st.condStats;
        if (cs.cfg !== cfg) Object.assign(cs, freshCondStats(cfg)); // 판정 기준이 바뀌면 진단 집계는 새로 (이전 값은 섞지 않음)
        cs.samples++;
        for (const c of a.checks) { cs.pass[c.key] = (cs.pass[c.key] || 0) + (c.pass ? 1 : 0); cs.label[c.key] = c.label; }
        const fails = a.checks.filter((c) => !c.pass && c.key !== 'gate');
        if (!fails.length) cs.allButGate++;
        if (fails.length === 1) cs.onlyFail[fails[0].key] = (cs.onlyFail[fails[0].key] || 0) + 1;
        cs.maxScore = Math.max(cs.maxScore, a.score);
        cs.scoreHist[Math.min(9, Math.floor(a.score / 10))]++;
        for (const c of a.legacy.checks) cs.passOld[c.key] = (cs.passOld[c.key] || 0) + (c.pass ? 1 : 0);
        cs.legacyMax = Math.max(cs.legacyMax, a.legacy.score);
        cs.legacyHist[Math.min(9, Math.floor(a.legacy.score / 10))]++;
        if (a.legacy.checks.filter((c) => !c.pass).length === 0) cs.legacyAllButGate++;
        if (a.rrDiag.actual >= s.minRR) cs.rrPassLegacy++;
        cs.rrReason[a.rrDiag.reason] = (cs.rrReason[a.rrDiag.reason] || 0) + 1;
        cs.bestSetup[a.setup] = (cs.bestSetup[a.setup] || 0) + 1;
        // 독립 기회(에피소드) 집계: 조건이 거짓→참으로 바뀌는 순간을 1건으로 센다 (같은 기회의 2초 반복 표본 제외)
        const epi = (key, cond) => { const k = 'e:' + key + a.code; const was = epiState.get(k); epiState.set(k, cond); if (cond && !was) { cs.episodes[key] = (cs.episodes[key] || 0) + 1; (cs.epiCoins[key] || (cs.epiCoins[key] = new Set())).add(a.code); } };
        for (const c of a.checks) epi('new:' + c.key, c.pass);
        for (const c of a.legacy.checks) epi('old:' + c.key, c.pass);
        epi('new:allButGate', !fails.length);
        epi('old:allButGate', a.legacy.checks.filter((c) => !c.pass).length === 0);
        for (const T of SCORE_LEVELS) {
          epi('new:score' + T, a.score >= T); epi('old:score' + T, a.legacy.score >= T);
          for (const [sk, pre] of [['breakout', 'bo'], ['pullback', 'pb'], ['early', 'ea']]) epi(pre + T, a.setups[sk].score >= T && a.setups[sk].inRange && !a.setups[sk].chase);
        }
        epi('rr:cap', a.rrDiag.reason === 'cap'); epi('rr:slip', a.rrDiag.reason === 'slip');
      }
      const prev = prevStatus.get(a.code);
      if (a.status === 'candidate' && prev !== 'candidate' && s.notifySignal) {
        notify.alert({ key: 'sig:' + a.code, title: `매매 조건 충족 · ${a.name}`, body: `점수 ${a.score} · 진입 ${fmtPrice(a.plan.entryLow)}~${fmtPrice(a.plan.entryHigh)} · 손절 ${fmtPrice(a.plan.stop)}`, level: 'good', category: 'signal' }, s);
      }
      prevStatus.set(a.code, a.status);
    }
    // 실시간 체결 기반 자금 유입 초기 신호 (전 종목)
    const ranking = st.scanner.inflowRanking();
    st.inflowTop = ranking.slice(0, 8);
    const hot = ranking.filter((x) => x.inf.score >= 60 || (globalThis.__ADAPTIVE_DEEP && x.inf.st && x.inf.st.r1 >= 4 && (x.inf.st.change5m ?? 0) >= 0)).slice(0, globalThis.__ADAPTIVE_DEEP ? 5 : 2).map((x) => x.s.code);
    for (const { s: m, inf } of ranking.filter((x) => x.inf.score >= 60).slice(0, 5)) {
      // 긴급 분석 소요 시간 기록 (잠정 점수 포함)
      if (!st.fastLog.find((x) => x.code === m.code && Date.now() - x.t < 30 * 60000)) {
        st.fastLog.unshift({ code: m.code, name: m.name, score: inf.score, provisional: !!inf.provisional, change: m.changeRate * 100, early: inf.early, t: Date.now(), wasDeep: st.scanner.deepSet.includes(m.code), addedAt: null, c1At: null, analysisAt: null });
        st.fastLog.length = Math.min(st.fastLog.length, 60);
      }
      if (!FE[m.code] || inf.provisional) continue; // 성과 기록·모의 진입은 기준선 확정 후
      // 유입 신호 성과 자동 기록 (성공·실패 모두, 1·3·5·15·30·60분): 60점 이상 / 선행 거래량
      st.signals.add({ kind: 'study', cfg, code: m.code, name: m.name, strategy: 'inflow60', tf: null, regime, volMult: inf.st.r5, price: FE[m.code], inflowScore: inf.score, reasons: inf.flags }, s);
      // 유입 신호 전용 모의계좌: 위험·제외·추격(5분 +3% 초과) 아니면 체결 지연 후 진입 (재검증: 시세 신선도·가격 급등 +1% 초과 시 취소)
      const excluded = st.scanner.isExcluded(m, s).length || (m.cautionFlags && m.cautionFlags.length);
      const chase = inf.st.change5m != null && inf.st.change5m > 3;
      if (!excluded && !chase && !st.inflowAcc.positions[m.code] && !pendingEntries.find((e) => e.code === m.code && e.k === INFLOW_KEY)) {
        const key = `${m.code}|inflowAuto|${Math.floor(Date.now() / 1800000)}`;
        if (!seen.has(key)) { seen.add(key); pendingEntries.push({ k: INFLOW_KEY, code: m.code, name: m.name, t: Date.now(), score: inf.score, regime, signalPrice: FE[m.code] }); }
      }
    }
    if (hot.some((c) => !st.scanner.deepSet.includes(c)) && (!loop.lastFast || Date.now() - loop.lastFast > 10000)) { loop.lastFast = Date.now(); refreshDeepSet(); }
    for (const { s: m, inf } of ranking.slice(0, 20)) {
      if (inf.early && inf.score >= 50 && !inf.provisional) {
        const key = `${m.code}|inflowTick|${Math.floor(Date.now() / 1800000)}`;
        if (!seen.has(key) && F[m.code]) { seen.add(key); st.signals.add({ kind: 'scan', cfg, code: m.code, name: m.name, strategy: 'inflowTick', tf: 0, regime, volMult: inf.st.r5, price: F[m.code], inflowScore: inf.score, reasons: inf.flags }, s); }
      }
      if (s.notifyVolumeSpike && !inf.provisional && ((inf.st.r1 >= 4 && inf.st.value1m >= 50000000) || (inf.st.r5 >= 3 && inf.st.value5m >= 150000000)) && (inf.st.change5m ?? 0) >= 0) {
        notify.alert({ key: 'vol:' + m.code, title: `거래량 급증 · ${m.name}`, body: `1분 ${inf.st.r1.toFixed(1)}배 · 5분 ${inf.st.r5.toFixed(1)}배 (기준: ${inf.st.baseline}) · 5분 ${(inf.st.change5m ?? 0).toFixed(2)}%`, level: 'info', category: 'volume', cooldownMs: 900000 }, s);
      }
    }
  }
  if (seen.size > 5000) { const arr = [...seen].slice(-3000); seen.clear(); arr.forEach((x) => seen.add(x)); }
  if (!loop.lastSeenSave || Date.now() - loop.lastSeenSave > 30000) { loop.lastSeenSave = Date.now(); store.set('seenSignals', [...seen].slice(-3000)); }

  // 4-b) v1.4.0 급등 전조 탐지 — 306개 전 종목 (24시간 거래대금 기준으로 감시에서 빼지 않음), 5초마다
  if (st.feedOk && Date.now() - lastPre >= 5000) {
    lastPre = Date.now();
    const now = Date.now();
    const kstMin = Math.floor(((now + 9 * 3600000) % 86400000) / 60000);
    let added = false;
    for (const m of st.scanner.markets.values()) {
      if (watchExcluded(m)) continue;
      const hits = preDetect(preFeatures(m, now, APP_STARTED), kstMin);
      if ((now - APP_STARTED) / 60000 >= PRE.minCoverMin) hits.push(...detectPatterns(barsFromTicks(m.ticks, now, m.price)));
      for (const h of hits) {
        const key = `${m.code}|${h.key}|${Math.floor(now / PRE.cooldownMs)}`;
        if (seen.has(key) || st.preLog.find((x) => x.code === m.code && x.key === h.key && now - x.t < PRE.cooldownMs)) continue;
        seen.add(key);
        const liq = st.scanner.isExcluded(m, s);
        st.preLog.unshift({ t: now, code: m.code, name: m.name, key: h.key, kind: h.kind, why: h.why, price: m.price, vol24: m.vol24 || 0, liqExcluded: liq.length ? liq : null, wasDeep: st.scanner.deepSet.includes(m.code) });
        if (st.preLog.length > 3000) st.preLog.length = 3000;
        st.signals.add({ kind: 'study', cfg, code: m.code, name: m.name, strategy: h.key, tf: null, regime, price: m.price, reasons: [h.why] }, s);
        if (!st.preWatch.has(m.code) || st.preWatch.get(m.code) < now) added = true;
        st.preWatch.set(m.code, now + 30 * 60000);
        if (!pendingEntries.find((e) => e.code === m.code && e.k === PRE_ACC[h.key])) pendingEntries.push({ k: PRE_ACC[h.key], code: m.code, name: m.name, t: now, score: 0, regime, signalPrice: m.price, deadline: now + 30000, why: h.why });
      }
    }
    for (const [c, exp] of st.preWatch) if (exp < now) st.preWatch.delete(c);
    if (added) { refreshDeepSet(); updateSubscriptions(true); }
    store.set('preLog', st.preLog.slice(0, 3000));
    store.set('liqLog', st.liqLog.slice(0, 2000));
  }
  // 급등 사건 기록 (1분마다) · 정밀 분석 첫 진입 시각
  {
    const day = kstDate();
    if (st.deepFirst.day !== day) st.deepFirst = { day, at: {} };
    for (const c of st.scanner.deepSet) if (!st.deepFirst.at[c]) st.deepFirst.at[c] = Date.now();
    if (st.feedOk && st.surge.sample(st.scanner.markets.values(), Date.now()).length) store.set('surgeEvents', st.surge.events.slice(0, 600));
    if (!loop.lastDeepSave || Date.now() - loop.lastDeepSave > 60000) { loop.lastDeepSave = Date.now(); store.set('deepFirst', st.deepFirst); }
  }

  // 5) 체결 지연을 반영한 전략별 모의계좌 진입
  // 표본 계좌: 기존 계좌로 들어온 진입 신호를 그대로 복제 (같은 신호·같은 지연·같은 재검증, 자금만 다름)
  for (const e of [...pendingEntries]) if (!e.mirrored) {
    e.mirrored = true;
    if (MIRROR[e.k]) pendingEntries.push({ ...e, k: MIRROR[e.k], mirrored: true });
    if (!R2_BASES.includes(e.k)) continue;
    // v1.5.0 추격 제한 판정: 신호 시점까지의 체결만 사용 (실행 후 20분 미만이면 판정 불가 → 추격 제한·대조군 모두 진입하지 않음)
    const mk = st.scanner.markets.get(e.code);
    const f = mk ? preFeatures(mk, Date.now(), APP_STARTED) : null;
    const pre15 = f && f.chg15 != null ? f.chg15 : null;
    const pass = pre15 != null && pre15 <= ANTI.pre15Max;
    const dl = e.deadline || e.t + 30000;
    st.antiLog.unshift({ t: e.t, code: e.code, src: e.k, pre15, pass, r2: !!st.round2 });
    if (st.antiLog.length > 5000) st.antiLog.length = 5000;
    if (pre15 != null) { pendingEntries.push({ ...e, k: 'acCtl', base: e.k, pre15, deadline: dl, mirrored: true }); if (pass) pendingEntries.push({ ...e, k: 'acNew', base: e.k, pre15, deadline: dl, mirrored: true }); }
    if (st.round2) { pendingEntries.push({ ...e, k: e.k + 'R2', base: e.k, pre15, deadline: dl, mirrored: true }); if (pass) pendingEntries.push({ ...e, k: e.k + 'R2i', base: e.k, pre15, deadline: dl, mirrored: true }); }
    // 지정가 매매 연구: 같은 종목 60초 안 중복 신호는 1건으로
    const gapMs = r3NoteSignal(st.r3, e.code, e.t); // v1.6.0 신호 수명 추적 (같은 종목 직전 신호와의 간격)
    if (!st.lab.pending.some((x) => x.code === e.code) && !st.lab.active.some((r) => r.code === e.code && Date.now() - r.t < LAB.dedupMs)) st.lab.pending.push({ code: e.code, name: e.name, src: e.k, signalPrice: e.signalPrice, due: e.t + st.settings.execDelaySec * 1000, deadline: e.t + st.settings.execDelaySec * 1000 + 30000, pre15, gapMs });
  }
  if (Date.now() - (loop.lastAntiSave || 0) > 30000) { loop.lastAntiSave = Date.now(); store.set('antiLog', st.antiLog.slice(0, 5000)); }
  // v1.9.0 전체 모의투자 신규 매수 중단: 진입 신호는 기록(신호 보관함)만 하고 가상 매수는 하지 않는다. 보유 종목 청산은 기존 규칙 그대로.
  if (st.entryHalt && pendingEntries.length) { st.entryHalt.dropped = (st.entryHalt.dropped || 0) + pendingEntries.length; pendingEntries.length = 0; }
  for (let i = pendingEntries.length - 1; i >= 0; i--) {
    const e = pendingEntries[i];
    if (Date.now() - e.t < s.execDelaySec * 1000) continue;
    const base = e.base || e.k; // 파생 계좌(추격 제한·2차 검증)는 원래 계좌와 같은 진입 방식·재검증을 그대로 사용
    if (PRE_KEYS.has(base)) { // 급등 전조·추격 비교 계좌: 실제 매도 호가를 소진하는 시장가 체결로만 진입
      const acc = st.cmpAcc[e.k];
      const m = st.scanner.markets.get(e.code);
      const book = m && m.ob && m.ob.units && m.ob.units.length && Date.now() - m.ob.ts < 10000 ? m.ob.units : null;
      if (!book && Date.now() < e.deadline) continue; // 호가 구독 대기 (최대 30초)
      pendingEntries.splice(i, 1);
      const rs = st.cmpRisk[e.k];
      const amount = Math.min(orderAmt(e.k, s) * (rs.sizeMultiplier || 1), acc.cash / (1 + s.feePct / 100));
      const rt = book && amount >= 5000 ? roundTrip(book, amount, s.feePct) : null;
      const sim = rt ? rt.buy : null;
      const why = !st.feedOk ? '연결 중단 — 진입 취소' : !book ? '호가 미수신 — 체결 가능 가격 확인 불가, 진입 취소' : rs.halted ? '당일 매매 종료 상태 — 진입 취소' : acc.positions[e.code] ? '이미 보유 중' : st.scanner.btc.block ? 'BTC 급락 — 진입 취소'
        : amount < 5000 ? '가상 현금 부족' : !rt || !rt.buy.enough ? '매도 호가로 주문 금액을 채우지 못함 — 진입 취소'
        : !rt.sell.enough ? '매수 호가 잔량으로 전량 매도 불가 (빠져나올 수 없음) — 진입 취소'
        : rt.spreadPct > LIQ.maxSpreadPct ? `스프레드 ${rt.spreadPct.toFixed(2)}% > ${LIQ.maxSpreadPct}% — 진입 취소`
        : rt.costPct > LIQ.maxRoundTripPct ? `예상 왕복 비용 ${rt.costPct.toFixed(2)}% > ${LIQ.maxRoundTripPct}% — 진입 취소`
        : sim.avgPrice > e.signalPrice * 1.01 ? `체결 예상가가 신호가보다 +${((sim.avgPrice / e.signalPrice - 1) * 100).toFixed(2)}% — 추격 취소` : null;
      const mk = st.scanner.markets.get(e.code);
      st.liqLog.unshift({ t: Date.now(), k: e.k, code: e.code, lowLiq: !!(mk && mk.vol24 < s.minVolume24h), spread: rt ? rt.spreadPct : null, cost: rt ? rt.costPct : null, ok: !why, why });
      if (st.liqLog.length > 2000) st.liqLog.length = 2000;
      if (why) { acc.cancels.push({ t: Date.now(), code: e.code, name: e.name, signalPrice: e.signalPrice, price: sim ? sim.avgPrice : null, reason: why }); acc.save(); continue; }
      try {
        acc.buy({ code: e.code, name: e.name, price: sim.avgPrice, amount, score: 0, reason: `${CMP_KEYS[e.k]} · ${e.why} (호가 ${sim.levels}단계 소진 평균가, 예상 왕복 비용 ${rt.costPct.toFixed(2)}%, 호가 체결가 그대로 — 슬리피지 중복 없음)${e.pre15 != null ? ` · 신호 전 15분 ${e.pre15.toFixed(2)}%` : ''}`, plan: { entry: sim.avgPrice, strategy: e.k, cfg, regime: e.regime, eligible: false, rtCost: rt.costPct, spread: rt.spreadPct }, book: true }, s);
        if (acc.positions[e.code]) { acc.positions[e.code].base = base; if (e.pre15 != null) acc.positions[e.code].pre15 = e.pre15; }
      } catch (err) { acc.cancels.push({ t: Date.now(), code: e.code, name: e.name, signalPrice: e.signalPrice, price: sim.avgPrice, reason: err.message }); acc.save(); }
      continue;
    }
    pendingEntries.splice(i, 1);
    const isInflow = base === INFLOW_KEY || !!CMP_KEYS[base];
    const acc = e.k === INFLOW_KEY ? st.inflowAcc : CMP_KEYS[e.k] ? st.cmpAcc[e.k] : st.patterns[e.k];
    const px = FE[e.code];
    const riskState = e.k === INFLOW_KEY ? st.inflowRisk : CMP_KEYS[e.k] ? st.cmpRisk[e.k] : patRisk[e.k];
    // 매수 직전 재검증. PATTERN: 시세 신선도·위험 종목·BTC 급락·추격·손익비·진입 범위·당일 종료·중복 보유
    // 유입 계좌: 시세 신선도·당일 종료·중복·BTC 급락·대기 중 +1% 초과 급등 (정밀 분석 전 단계라 손익비·범위는 적용 불가)
    const chk = isInflow
      ? (!st.feedOk ? { ok: false, reason: '연결 중단 — 진입 취소' } : !px ? { ok: false, reason: '종목 시세가 오래됨 — 진입 취소' } : riskState.halted ? { ok: false, reason: '당일 매매 종료 상태 — 진입 취소' } : acc.positions[e.code] ? { ok: false, reason: '이미 보유 중' } : st.scanner.btc.block ? { ok: false, reason: 'BTC 급락 — 진입 취소' } : px > e.signalPrice * 1.01 ? { ok: false, reason: `대기 중 +${((px / e.signalPrice - 1) * 100).toFixed(2)}% 급등 — 추격 취소` } : { ok: true })
      : recheckEntry({ feedOk: st.feedOk, freshPrice: px, analysis: st.analyses.find((x) => x.code === e.code), halted: riskState.halted, holding: !!acc.positions[e.code], settings: s });
    if (!chk.ok) { acc.cancels.push({ t: Date.now(), code: e.code, name: e.name, signalPrice: e.signalPrice, price: px ?? null, reason: chk.reason }); acc.save(); continue; }
    const amount = Math.min(orderAmt(e.k, s) * (riskState.sizeMultiplier || 1), acc.cash / (1 + s.feePct / 100));
    if (amount < 5000) { acc.cancels.push({ t: Date.now(), code: e.code, name: e.name, signalPrice: e.signalPrice, price: px, reason: '가상 현금 부족' }); acc.save(); continue; }
    try {
      acc.buy({ code: e.code, name: e.name, price: px, amount, score: e.score, reason: `${CMP_KEYS[e.k] ? `${CMP_KEYS[e.k]} 후보 ${e.score}점` : isInflow ? `유입 ${e.score}점` : STRATEGY[e.k]} 신호 (체결 지연 ${s.execDelaySec}초 후 재검증 통과)${e.pre15 != null ? ` · 신호 전 15분 ${e.pre15.toFixed(2)}%` : ''}`, plan: { entry: px, strategy: e.k, cfg, regime: e.regime, eligible: !isInflow && !DERIVED.has(e.k) } }, s);
      if (DERIVED.has(e.k) && acc.positions[e.code]) { acc.positions[e.code].base = base; if (e.pre15 != null) acc.positions[e.code].pre15 = e.pre15; }
    } catch (err) { acc.cancels.push({ t: Date.now(), code: e.code, name: e.name, signalPrice: e.signalPrice, price: px, reason: err.message }); acc.save(); }
  }

  // 6) 보유 포지션 익절·손절
  // 신선한 가격이 있는 포지션만 익절·손절 판정 (오래된 가격으로 청산하지 않음)
  autoExits(st.paper, F, s.paperAutoExit, true);
  for (const k of PATTERN_KEYS) autoExits(st.patterns[k], F, true, false);
  autoExits(st.inflowAcc, F, true, false);
  // 급등 전조·추격 계좌는 매수 1호가(신선할 때)와 체결가 중 낮은 값으로 청산 — 실제로 팔 수 있는 가격
  const FX = { ...F };
  const bidAdj = (c) => { const m = st.scanner.markets.get(c); if (FX[c] && m && m.ob && m.ob.units && m.ob.units[0] && Date.now() - m.ob.ts < 15000) FX[c] = Math.min(FX[c], m.ob.units[0].bp); };
  for (const k of PRE_KEYS) for (const c of Object.keys(st.cmpAcc[k].positions)) bidAdj(c);
  for (const k of Object.keys(CMP_KEYS)) if (!PRE_KEYS.has(k) && !DERIVED.has(k)) autoExits(st.cmpAcc[k], F, true, false);
  for (const k of PRE_KEYS) researchExits(st.cmpAcc[k], FX);
  // 파생 계좌: 원래 계좌와 같은 청산 방식 (급등 전조·패턴 계열은 실제 매수 호가 청산, 나머지는 기존 자동 청산)
  for (const k of DERIVED) {
    const acc = st.cmpAcc[k], Fp = {}, Fo = {};
    for (const pos of Object.values(acc.positions)) { const b = pos.base || BASE_OF[k]; if (PRE_KEYS.has(b)) { bidAdj(pos.code); if (FX[pos.code]) Fp[pos.code] = FX[pos.code]; } else if (F[pos.code]) Fo[pos.code] = F[pos.code]; }
    if (Object.keys(Fo).length) autoExits(acc, Fo, true, false);
    if (Object.keys(Fp).length) researchExits(acc, Fp);
  }
  labStep();
  try { fwStep(); } catch (e) { console.error('fwStep', e); }
  try { aifTick(); } catch (e) { console.error('aifTick', e); }
  try { st.ai6.tick(); } catch (e) { console.error('ai6Tick', e); }
  try { st.ai7.tick(); } catch (e) { console.error('ai7Tick', e); }
  if (st.e2e) autoExits(st.e2e, F, true, false); // 실데이터 전체 흐름 점검용 (개발자 점검 전용, 화면·성과에 포함 안 됨)
  for (const sig of checkPositions(st.real, F, s)) {
    if (s.notifyTpSl) notify.alert({ key: `real:${sig.pos.id}:${sig.kind}`, title: `${sig.kind === 'stop' ? '손절 알림' : '익절 알림'} (실전) · ${sig.pos.name}`, body: `${sig.reason} — 업비트에서 직접 매도하세요. 현재가 ${fmtPrice(sig.price)}`, level: sig.kind === 'stop' ? 'danger' : 'good', category: 'tpsl', cooldownMs: 600000 }, s);
  }

  // v1.3.3: 신호 성과 추적은 「연결이 정상인 동안」 종목별 마지막 체결가를 그대로 쓴다.
  // 거래가 뜸한 종목은 60초 넘게 체결이 없을 수 있는데, 연결이 정상이면 그동안 가격이 변하지 않은 것이므로 유효한 관측이다.
  // (이전에는 이런 신호를 「종목 시세 미갱신」으로 검증 불가 처리해 eligible 표본의 35%가 버려졌다. 연결 중단 시 검증 불가 규칙은 그대로)
  const PT = {};
  const BOOK = {};
  if (st.feedOk) for (const m of st.scanner.markets.values()) {
    if (m.price) PT[m.code] = m.price;
    if (m.ob && m.ob.units && m.ob.units[0] && Date.now() - m.ob.ts < 15000) BOOK[m.code] = { bid: m.ob.units[0].bp, ask: m.ob.units[0].ap };
  }
  const btcM = st.scanner.markets.get('KRW-BTC');
  st.signals.update(PT, st.feedOk, Date.now(), BOOK, btcM && btcM.price);
  // 손절 감시 중단 상태: 연결 비정상이거나 보유 종목 시세가 오래됨
  st.monitor = Object.fromEntries([['paper', st.paper], ['real', st.real], ...PATTERN_KEYS.map((k) => [k, st.patterns[k]])].map(([k, a]) => [k, pausedPositions(a.positions, F)]));
  st.monitorPausedCount = st.monitor.paper.length + st.monitor.real.length;
  if (st.monitor.real.length && s.notifyTpSl) notify.alert({ key: 'monitor-paused', title: '손절 감시 중단 (실전)', body: `보유 ${st.monitor.real.length}종목의 시세가 들어오지 않아 손절 알림이 멈췄습니다. 업비트 앱에서 직접 확인하세요.`, level: 'danger', category: 'risk', cooldownMs: 300000 }, s);
  for (const a of [st.paper, st.real, ...Object.values(st.patterns), st.inflowAcc, ...Object.values(st.cmpAcc)]) a.snapshot(P, s);
  st.cmpStats = Object.fromEntries(Object.keys(CMP_KEYS).map((k) => [k, st.cmpAcc[k].stats(P, s)]));
  st.inflowStats = st.inflowAcc.stats(P, s);
  // 긴급 분석 진행 기록 갱신
  for (const x of st.fastLog) {
    if (Date.now() - x.t > 30 * 60000) continue;
    const m = st.scanner.markets.get(x.code);
    if (!x.addedAt && st.scanner.deepSet.includes(x.code)) x.addedAt = Date.now();
    if (!x.c1At && m && m.c1) x.c1At = Date.now();
    if (!x.analysisAt && st.analyses.find((a) => a.code === x.code)) x.analysisAt = Date.now();
  }
  if (!loop.lastFastSave || Date.now() - loop.lastFastSave > 15000) { loop.lastFastSave = Date.now(); store.set('fastLog', st.fastLog); }
  st.paperStats = st.paper.stats(P, s);
  st.realStats = st.real.stats(P, s);
  st.patternStats = Object.fromEntries(PATTERN_KEYS.map((k) => [k, st.patterns[k].stats(P, s)]));
  st.topStatus = computeTopStatus(F);
  render();
}

// 상단 상태 한 줄 (우선순위 순서)
function computeTopStatus(F) {
  const now = Date.now();
  const recent = st.alerts.filter((x) => now - x.t < 10 * 60000);
  const stopA = recent.find((x) => x.category === 'tpsl' && /손절/.test(x.title));
  if (stopA) return { key: 'stop', label: '손절 알림', detail: stopA.title.split('·').pop().trim() + ' · ' + ago(stopA.t) };
  const tpA = recent.find((x) => x.category === 'tpsl' && /익절|청산 알림/.test(x.title));
  if (tpA) return { key: 'tp', label: '익절 알림', detail: tpA.title.split('·').pop().trim() + ' · ' + ago(tpA.t) };
  const held = [...Object.values(st.real.positions).map((p) => p.name + '(실전)'), ...Object.values(st.paper.positions).map((p) => p.name + '(모의)')];
  if (held.length) return { key: 'hold', label: '보유 중', detail: held.slice(0, 3).join(', ') + (st.monitorPausedCount ? ' · 손절 감시 중단!' : '') };
  if (!st.feedOk) return { key: 'busy', label: '분석 중', detail: '실시간 시세 연결 대기 — 신호 차단' };
  const by = (k) => st.analyses.filter((a) => a.status === k && a.code !== BTC).sort((x, y) => y.score - x.score);
  const live = by('candidate'); if (live.length) return { key: 'live', label: '실전 매매 후보', detail: live.map((a) => `${a.name} ${a.score}점`).slice(0, 2).join(', ') };
  const pc = by('paperCandidate'); if (pc.length) return { key: 'paper', label: '미검증 참고 후보', detail: pc.map((a) => `${a.name} ${a.score}점`).slice(0, 2).join(', ') + ' · 검증 전 — 실전 신호 아님' };
  const w = by('wait'); if (w.length) return { key: 'wait', label: '진입 대기', detail: w.map((a) => `${a.name} ${a.score}점`).slice(0, 2).join(', ') };
  if (!st.ready || st.ready.deepLoaded < Math.min(3, st.ready.deepTotal || 3)) return { key: 'busy', label: '분석 중', detail: `정밀 분석 준비 ${st.ready ? st.ready.deepLoaded : 0}/${st.ready ? st.ready.deepTotal : 0}` };
  const top = st.analyses.filter((a) => a.code !== BTC).sort((x, y) => y.score - x.score)[0];
  return { key: 'watch', label: '관망', detail: top ? `최고 ${top.name} ${top.score}점 · ${(top.checks || []).filter((c) => !c.pass && c.key !== 'gate').map((c) => c.label).slice(0, 2).join(', ')} 미충족` : '' };
}

function autoExits(acc, P, enabled, loud) {
  const s = st.settings;
  if (!enabled) return;
  for (const sig of checkPositions(acc, P, s)) {
    try {
      const pnl = acc.sell(sig.pos.code, sig.price, sig.ratio, (loud ? '자동 ' : '') + sig.reason, sig.kind, s);
      if (sig.kind === 'tp1' && acc.positions[sig.pos.code]) acc.positions[sig.pos.code].tp1Done = true;
      if (loud && s.notifyTpSl) notify.alert({ key: `paper:${sig.pos.id}:${sig.kind}`, title: `${sig.kind === 'stop' ? '손절' : '익절'} 실행 (모의) · ${sig.pos.name}`, body: `${sig.reason} · 실현 ${won(pnl, true)}`, level: sig.kind === 'stop' ? 'danger' : 'good', category: 'tpsl' }, s);
    } catch (e) { /* 무시 */ }
  }
}

// v1.5.0 지정가 매매 연구 진행 (실제 주문 없음): 대기 신호 → 신선한 호가로 가상 주문 → 체결 스트림 반영 → 공통 규칙 청산
function labStep() {
  const now = Date.now(), L = st.lab;
  if (!st.feedOk) return; // 연결 비정상 중에는 체결 판정·청산 보류
  if (st.entryHalt) L.pending.length = 0; // v1.9.0 신규 가상 주문 중단 (진행 중인 기록은 끝까지 청산·집계)
  for (let i = L.pending.length - 1; i >= 0; i--) {
    const p = L.pending[i];
    if (now < p.due) continue;
    const m = st.scanner.markets.get(p.code);
    const units = m && m.ob && m.ob.units && m.ob.units.length >= 2 && now - m.ob.ts < 10000 ? m.ob.units : null;
    if (!units) { if (now > p.deadline) { L.pending.splice(i, 1); L.skipped++; store.set('limitLabSkip', L.skipped); } continue; }
    L.pending.splice(i, 1);
    const rec = placeLab({ id: now.toString(36) + Math.random().toString(36).slice(2, 6), code: p.code, name: p.name, src: p.src, t: now, signalPrice: p.signalPrice, units, feat: { ...bookFeatures(units, m.ticks, m.obHist, now), pre15: p.pre15 } });
    rec.lastTick = (m.ticks.length ? m.ticks[m.ticks.length - 1][0] : now) ; // 주문 이전 체결은 반영하지 않음
    L.active.push(rec);
    try { r3Open(st.r3, rec, { pre15: p.pre15, gapMs: p.gapMs == null ? Infinity : p.gapMs, crash: crashCheck(st.r3, p.code, m.ticks, m.price, now), c1: m.c1, now, bidVal5: units.slice(0, 5).reduce((a, u) => a + u.bs * u.bp, 0) }); st.r3.dirty = true; } catch (e) { console.error('r3Open', e); }
  }
  for (let i = L.active.length - 1; i >= 0; i--) {
    const r = L.active[i];
    const m = st.scanner.markets.get(r.code);
    if (!m) continue;
    feedTrades(r, m.ticks, now);
    if (now - r.t > 63000 && r.orders.bid.fills) for (const o of Object.values(r.orders)) { o.nFills = o.fills.length; o.filledQty = o.fills.reduce((a, f) => a + f[1], 0); delete o.fills; } // 체결 판정이 끝난 주문은 요약만 보관
    const units = m.ob && m.ob.units && m.ob.units.length && now - m.ob.ts < 15000 ? m.ob.units : null;
    stepExits(r, m.price, units, now);
    if (r.done) { L.active.splice(i, 1); L.done.push(r); if (L.done.length > LAB.keep) L.done.splice(0, L.done.length - LAB.keep); if (globalThis.__onLabDone) try { globalThis.__onLabDone(r); } catch (e) { /* 무시 */ } L.dirty = true; }
  }
  if (L.dirty && now - (L.saved || 0) > 30000) { L.saved = now; L.dirty = false; store.set('limitLab', L.done); }
  // v1.6.0 3차 연구 진행
  try {
    const recIdx = new Map([...L.active, ...L.done.slice(-300)].map((r) => [r.id, r]));
    const closed = r3Step(st.r3, (id) => recIdx.get(id), (code) => { const m = st.scanner.markets.get(code); if (!m) return null; return { price: m.price, units: m.ob && m.ob.units && m.ob.units.length && now - m.ob.ts < 15000 ? m.ob.units : null, ticks: m.ticks, c1: m.c1 }; }, now);
    if (closed.length) { st.r3.dirty = true; if (globalThis.__onR3Done) for (const p of closed) try { globalThis.__onR3Done(p); } catch (e) { /* 무시 */ } }
    if (st.r3.dirty && now - (st.r3.saved || 0) > 30000) { st.r3.saved = now; st.r3.dirty = false; store.set('r3', r3Persist(st.r3)); }
  } catch (e) { console.error('r3Step', e); }
}
// v1.7.0 FIRST WAVE 진행 (실제 주문 없음). 체결 원자료 → 1분봉 → 확정 봉으로만 판단.
function fwStep() {
  const now = Date.now(), B = st.fw;
  // 1분봉 집계는 3차·4차가 같은 자료를 공유 (같은 체결 → 같은 봉)
  for (const m of st.scanner.markets.values()) {
    const tk = m.ticks; if (!tk || !tk.length) continue;
    // 마지막으로 반영한 체결(배열 객체)을 기억해 그 다음 체결부터 반영 — 같은 ms 체결 누락·중복 방지
    B.ref = B.ref || {};
    const ref = B.ref[m.code];
    if (ref === tk[tk.length - 1]) continue;
    let i = -1;
    if (ref) for (let k = tk.length - 1; k >= 0 && tk[k][0] >= ref[0]; k--) if (tk[k] === ref) { i = k; break; }
    const fresh = i >= 0 ? tk.slice(i + 1) : tk.filter((x) => x[0] > (B.last[m.code] || 0));
    B.ref[m.code] = tk[tk.length - 1];
    if (fresh.length) fwIngest(B, m.code, fresh);
  }
  const minute = Math.floor(now / 60000);
  const evalNow = B.evalMin !== minute && now - minute * 60000 >= 2000;
  if (evalNow) {
    B.evalMin = minute;
    // 준비 완료 종목(다음 봉이 시작 봉이 될 수 있는 종목)은 미리 호가 구독 — 4차는 시작 봉 마감 직후, 3차는 확인 봉 마감 직후 실제 호가로 체결
    const prep = [];
    B.sticky = B.sticky || {};
    for (const code of Object.keys(B.bars)) {
      const v = fwPrepared(B, code, now); if (v) prep.push([code, v]);
      const e = fwEarlySignal(B, code, now); if (e && e.ok) B.sticky[code] = now; // 방금 시작 봉이 나온 종목은 3분간 유지 (3차 확인 봉 체결용)
    }
    for (const [c, t] of Object.entries(B.sticky)) if (now - t > 180000) delete B.sticky[c];
    prep.sort((x, y) => y[1] - x[1]);
    const next = [...new Set([...Object.keys(B.sticky), ...prep.slice(0, 60).map((x) => x[0])])];
    if (next.join() !== (B.prepList || []).join()) { B.prepList = next; B.prepChanged = true; }
  }
  fwRun({ key: 'fw3', S: st.fw, acc: st.fwAcc, signal: fwSignal, store: 'fw3State', name: '3차 FIRST WAVE', bars: B }, now, evalNow);
  fwRun({ key: 'fw4', S: st.fw4, acc: st.fw4Acc, signal: fwEarlySignal, store: 'fw4State', name: '4차 FIRST WAVE EARLY', bars: B }, now, evalNow);
  if (B.prepChanged) { B.prepChanged = false; updateSubscriptions(true); }
}

function fwRun(R, now, evalNow) {
  const S = R.S, acc = R.acc, s = st.settings, B = R.bars;
  if (!S.start) { S.start = now; S.dirty = true; }
  const book = (code) => { const m = st.scanner.markets.get(code); return m && m.ob && m.ob.units && m.ob.units.length >= 2 && now - m.ob.ts < 10000 ? m.ob.units : null; };
  const sellAt = (pos, reason, kind) => {
    const units = book(pos.code); const m = st.scanner.markets.get(pos.code);
    let px, note;
    if (units) { const ss = marketSellSim(units, pos.qty); if (ss && ss.enough) { px = ss.avgPrice; note = `매수 호가 ${ss.levels}단계 소진`; } else if (ss) { const f = pos.qty - ss.unfilledQty; px = (ss.avgPrice * f + ss.lastBid * 0.97 * ss.unfilledQty) / pos.qty; note = '호가 잔량 부족분 −3% 가정'; } }
    if (!px) { px = (m && m.price ? m.price : pos.avgPrice) * 0.995; note = '호가 미수신 — 현재가 −0.5% 가정'; }
    try { acc.sell(pos.code, px, 1, `${reason} (${note})`, kind, s, { book: !note.startsWith('호가 미수신') }); S.lastExit[pos.code] = now; fwLog(S, { kind: 'exit', t: now, code: pos.code, why: reason }); S.dirty = true; } catch (e) { /* 무시 */ }
  };
  if (st.feedOk) for (const pos of Object.values(acc.positions)) {
    if (!pos.fw) pos.fw = { entry: pos.avgPrice, tOpen: pos.openedAt, peak: pos.avgPrice, lastBarT: null };
    const m = st.scanner.markets.get(pos.code);
    const ex = fwExit(B, pos, m && m.price, now);
    if (ex) sellAt(pos, ex.reason, ex.kind);
  }
  const day = kstDate();
  if (!S.dayHalt[day]) {
    const realized = acc.trades.filter((t) => t.side === 'sell' && kstDate(t.time) === day).reduce((a, t) => a + (t.pnl || 0), 0);
    const unreal = Object.values(acc.positions).reduce((a, p) => { const m = st.scanner.markets.get(p.code); return a + (m && m.price ? p.qty * m.price * (1 - s.feePct / 100) - p.costBasis : 0); }, 0);
    if ((realized + unreal) / FW.capital * 100 <= -FW.dayLossPct) { S.dayHalt[day] = now; fwLog(S, { kind: 'dayHalt', t: now, why: `오늘 손익 ${(realized + unreal).toFixed(0)}원` }); S.dirty = true; }
  }
  if (evalNow) {
    for (const code of Object.keys(B.bars)) {
      const sig = R.signal(B, code, now);
      if (!sig || sig.stage === 'none' || sig.stage === 'prepared') continue;
      const name = (st.scanner.markets.get(code) || {}).name || code;
      if (sig.stage === 'started') { fwLog(S, { kind: 'started', t: now, code, name, f: sig.f }); S.dirty = true; continue; }
      if (st.entryHalt) { fwLog(S, { kind: 'haltedSignal', t: now, code, name, f: sig.f }); S.dirty = true; continue; } // 신규 매수 중단 중: 신호만 기록
      const f = sig.f;
      const units = book(code);
      const rt = units ? roundTrip(units, FW.order, s.feePct) : null;
      const why = !st.feedOk ? '연결 비정상' : S.dayHalt[day] ? '오늘 신규 매수 중단 (일일 손실 −3%)' : acc.positions[code] ? '이미 보유 중' : Object.keys(acc.positions).length >= FW.maxPos ? `동시 보유 ${FW.maxPos}종목` : (S.lastExit[code] && now - S.lastExit[code] < FW.reentryMin * 60000) ? '같은 종목 청산 후 60분 이내 — 반복 매수 금지'
        : acc.cash < FW.order * (1 + s.feePct / 100) ? '가상 현금 부족' : !units ? '호가 미수신 — 체결 가능 가격 확인 불가' : !rt || !rt.buy.enough ? '매도 호가로 5만 원을 채우지 못함' : !rt.sell.enough ? '매수 호가 잔량 부족 (빠져나올 수 없음)' : rt.spreadPct > FW.maxSpread ? `스프레드 ${rt.spreadPct.toFixed(2)}% > ${FW.maxSpread}%` : null;
      fwLog(S, { kind: why ? 'skip' : 'entry', t: now, code, name, f, why: why || null, spread: rt ? rt.spreadPct : null });
      S.dirty = true;
      if (why) continue;
      const how = R.key === 'fw4' ? '시작 봉 마감 직후 매수 (확인 봉 없음)' : '확인 봉 양봉·고가 갱신';
      try {
        acc.buy({ code, name, price: rt.buy.avgPrice, amount: FW.order, score: 0, reason: `${R.name}: 30분 범위 ${f.range.toFixed(2)}% 횡보 → 1분 ${f.startRet >= 0 ? '+' : ''}${f.startRet.toFixed(2)}%·거래대금 ${f.startVol.toFixed(1)}배 → ${how} (호가 ${rt.buy.levels}단계, 스프레드 ${rt.spreadPct.toFixed(2)}%)`, plan: { entry: rt.buy.avgPrice, strategy: R.key, eligible: false, rtCost: rt.costPct, spread: rt.spreadPct }, book: true }, s);
        const pos = acc.positions[code];
        if (pos) pos.fw = { entry: pos.avgPrice, tOpen: now, peak: pos.avgPrice, lastBarT: Math.floor(now / 60000) * 60000 - 60000 };
      } catch (e) { fwLog(S, { kind: 'skip', t: now, code, why: e.message }); }
    }
  }
  const P = {}; for (const code of Object.keys(acc.positions)) { const m = st.scanner.markets.get(code); if (m && m.price) P[code] = m.price; }
  acc.snapshot(P, s);
  if (S.dirty && now - (S.saved || 0) > 15000) { S.saved = now; S.dirty = false; store.set(R.store, { start: S.start, lastExit: S.lastExit, dayHalt: S.dayHalt, log: S.log.slice(0, 1500), counts: S.counts }); }
}
const fwSum = (S, ver) => ({ start: S.start, version: ver, rules: FW, counts: S.counts, log: S.log.slice(0, 40), dayHalt: S.dayHalt, warmFrom: st.fw.warmFrom, bars: Object.keys(st.fw.bars).length });
st.fwSummary = () => fwSum(st.fw, '1.7.0');
st.fw4Summary = () => fwSum(st.fw4, '1.8.0');
st.r3Summary = () => ({ start: st.r3.start, open: st.r3.pos.length, done: st.r3.done.length, p2: R3_P2, stopRows: R3_STOP_ROWS, stopLabel: R3_STOP_LABEL, v: summarizeR3(st.r3, (c) => { const m = st.scanner.markets.get(c); return m && m.price; }) });
st.labSummary = () => {
  const recs = [...st.lab.done, ...st.lab.active];
  return { start: st.labStart, active: st.lab.active.length, pending: st.lab.pending.length, done: st.lab.done.length, skipped: st.lab.skipped, v: summarizeLab(recs, (c) => { const m = st.scanner.markets.get(c); return m && m.price; }) };
};

// 연구 계좌 청산 (v1.4.1): 판정은 매수 1호가·체결가 중 낮은 값, 체결은 매도 수량 전체를 매수 호가 잔량으로 소진한 평균가.
// 잔량이 모자라면 남은 수량은 마지막 매수 호가 -3%로 가정 (급락·호가 부족 손실 반영). 호가가 오래됐으면 판정가 -0.5% 가정.
// 통신 장애 중에는 청산 판정을 하지 않고, 복구 후 실제 호가로 청산 (그사이 급락분이 그대로 손실에 반영됨).
function researchExits(acc, P) {
  const s = st.settings;
  if (!st.feedOk) { for (const pos of Object.values(acc.positions)) pos.outageSeen = true; return; }
  for (const sig of checkPositions(acc, P, s)) {
    const pos = sig.pos, qty = pos.qty * sig.ratio;
    const m = st.scanner.markets.get(pos.code);
    const units = m && m.ob && m.ob.units && m.ob.units.length && Date.now() - m.ob.ts < 15000 ? m.ob.units : null;
    let px, note;
    if (units) {
      const ss = marketSellSim(units, qty);
      if (ss && ss.enough) { px = ss.avgPrice; note = `매수 호가 ${ss.levels}단계 소진`; }
      else if (ss) { const filled = qty - ss.unfilledQty; px = (ss.avgPrice * filled + ss.lastBid * 0.97 * ss.unfilledQty) / qty; note = `매수 호가 잔량 부족 — ${((ss.unfilledQty / qty) * 100).toFixed(0)}%는 최저 호가 -3% 가정`; }
    }
    if (!px) { px = sig.price * 0.995; note = '호가 미수신 — 판정가 -0.5% 가정'; }
    if (pos.outageSeen) note += ' · 통신 장애 후 청산';
    try {
      acc.sell(pos.code, px, sig.ratio, `${sig.reason} (${note})`, sig.kind, s, { book: !note.startsWith('호가 미수신') });
      if (sig.kind === 'tp1' && acc.positions[pos.code]) acc.positions[pos.code].tp1Done = true;
    } catch (e) { /* 무시 */ }
  }
}

// 일일 손실 단계·수익 보호. 모의 계좌는 자동 정리, 실전은 청산 알림
function handleRisk(acc, F, kind) {
  const s = st.settings;
  const r0 = evaluateRisk(acc, F, { ...s, capital: acc.initialCapital || s.capital });
  // v1.4.4 표본 연구 계좌: 일일 손실·연속 손절·일일 목표·수익 보호에 따른 신규 매수 중단과 자동 정리, 비중 축소를 적용하지 않는다 (24시간 표본 수집).
  // 대신 「기존 제한이었다면 멈췄을 시각·사유」를 그대로 기록해, 그 이후 성과와 「제한 유지 시 가상 성과」를 따로 집계한다. 개별 종목 손절·익절은 그대로.
  let r = r0;
  if (NOHALT_KEYS.has(kind)) {
    const today = acc.day && acc.day.date;
    acc.shadowHalts = acc.shadowHalts || [];
    if (r0.halted && today && !acc.shadowHalts.some((x) => x.date === today && !x.reduce)) { const f = Object.entries((acc.day && acc.day.fired) || {}).filter(([k]) => k !== 'reduce' && k !== 'emergency').map(([, v]) => v); acc.shadowHalts.push({ date: today, t: f.length ? Math.min(...f) : Date.now(), reason: r0.haltReason, pct: r0.pct }); acc.save(); }
    if (r0.level === 'reduce' && today && !acc.shadowHalts.some((x) => x.date === today && x.reduce)) { acc.shadowHalts.push({ date: today, t: (acc.day && acc.day.fired && acc.day.fired.reduce) || Date.now(), reason: '비중 축소 구간 (기존 규칙이면 1회 금액 축소)', pct: r0.pct, reduce: true }); acc.save(); }
    if (acc.day) acc.day.liquidatePending = false;
    r = { ...r0, halted: false, sizeMultiplier: 1, liquidatePending: false, events: [], shadowHalted: r0.halted, shadowReason: r0.haltReason };
  }
  // 2차 검증 세션: 손실 한도·연속 손절에 도달하면 그 계좌의 세션 종료 (자정이 지나도 다시 매수하지 않음)
  if (R2_KEYS.has(kind)) {
    if (!acc.sessionEnd && r0.halted && /손실|연속/.test(r0.haltReason || '')) { acc.sessionEnd = { t: Date.now(), reason: r0.haltReason }; acc.save(); }
    if (acc.sessionEnd) r = { ...r, halted: true, haltReason: '2차 세션 종료 — ' + acc.sessionEnd.reason, sessionEnd: acc.sessionEnd };
  }
  const isPaper = kind === 'paper';
  const isPattern = PATTERN_KEYS.includes(kind) || kind === INFLOW_KEY || !!CMP_KEYS[kind];
  // 모의 계좌 정리: 신선한 가격이 있는 포지션만 정리하고, 나머지는 시세가 들어오는 다음 주기에 계속 시도
  if (r.liquidatePending && (isPaper || isPattern) && st.feedOk) {
    for (const pos of Object.values(acc.positions)) {
      if (!F[pos.code]) continue;
      try { acc.sell(pos.code, F[pos.code], 1, '위험 관리 자동 정리: ' + r.haltReason, 'risk', s); } catch (e) { /* 무시 */ }
    }
  }
  for (const ev of r.events) {
    if (isPattern || !s.notifyLossLimit) continue;
    const label = isPaper ? '모의투자' : '실전';
    const n = Object.keys(acc.positions).length;
    const body = isPaper ? ev.reason + (ev.liquidate ? ' · 모의 포지션 자동 정리 완료' : '') : ev.reason + (ev.liquidate && n ? ` · 보유 ${n}종목을 업비트에서 직접 정리하세요` : '');
    notify.alert({ key: `risk:${kind}:${ev.key}:${kstDate()}`, title: `${ev.key === 'emergency' ? '비상 청산 경고' : ev.key === 'target' || ev.key.startsWith('tier') ? '수익 보호' : '손실 관리'} (${label})`, body, level: ev.key === 'reduce' ? 'warn' : 'danger', category: 'risk', cooldownMs: 3600000 }, s);
  }
  return r;
}

// ---------- 렌더링 ----------
const $ = (sel) => document.querySelector(sel);

function renderHeader() { $('#top').innerHTML = V.header(st); }

function render() {
  if (globalThis.__HEADLESS) return; // Mac 무인 검증 실행기: 화면 없이 같은 엔진만 실행
  renderHeader();
  const view = $('#view');
  const active = document.activeElement;
  const typing = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT') && view.contains(active);
  if (!typing && st.tab !== 'settings') {
    const html = { home: V.home, explore: V.explore, paper: V.paper, lab: scorecard, history: V.history }[st.tab](st);
    if (html !== view._last) { view.innerHTML = html; view._last = html; }
  }
  if (st.detailCode) renderDetail();
}

function renderDetail() {
  const sheet = $('#sheet');
  const top = sheet.scrollTop;
  sheet.hidden = false;
  sheet.innerHTML = V.detail(st, st.detailCode);
  sheet.scrollTop = top;
  const a = st.analyses.find((x) => x.code === st.detailCode);
  const cv = $('#chart');
  if (cv && a) drawChart(cv, a);
}

function switchTab(tab) {
  st.tab = tab;
  document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const view = $('#view');
  view._last = null;
  if (tab === 'settings') view.innerHTML = V.settings(st);
  window.scrollTo(0, 0);
  render();
}

function toast(item) {
  const el = document.createElement('div');
  el.className = 'toast ' + (item.level || '');
  el.innerHTML = `<b>${esc(item.title)}</b><span>${esc(item.body)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 6000);
  el.addEventListener('click', () => el.remove());
}
notify.onAlert((item) => { st.alerts = notify.alertLog(); toast(item); });

// ---------- 모달 ----------
function modal(html) {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.id = 'modal';
  back.innerHTML = `<div class="modal">${html}</div>`;
  back.addEventListener('click', (e) => { if (e.target === back) closeModal(); });
  document.body.appendChild(back);
}
function closeModal() { const m = $('#modal'); if (m) m.remove(); }

function confirmModal(title, body, onOk, okLabel = '확인') {
  modal(`<h3>${esc(title)}</h3><div class="sub small">${body}</div><div class="btns"><button class="btn" data-action="modal-cancel">취소</button><button class="btn primary" data-action="modal-ok">${esc(okLabel)}</button></div>`);
  $('#modal [data-action="modal-ok"]').onclick = () => { closeModal(); onOk(); };
}

function buyModal(code, isReal) {
  const s = st.settings;
  const m = st.scanner.markets.get(code);
  const a = st.analyses.find((x) => x.code === code);
  if (!m || !m.price) return toast({ title: '시세 없음', body: '실시간 시세가 수신된 뒤 다시 시도하세요.', level: 'warn' });
  if (!isReal && !freshPrices([m], st.feedOk, Date.now(), s.entryMaxAgeSec * 1000)[code]) return toast({ title: '모의 매수 불가', body: '연결이 끊겼거나 이 종목 시세가 오래되었습니다. 신선한 시세에서만 가상 체결합니다.', level: 'danger' });
  const suggested = isReal ? (a && a.plan.size >= 5000 ? Math.floor(a.plan.size / 1000) * 1000 : s.firstEntry) : s.paperOrderAmount;
  modal(`<h3>${isReal ? '실전 매수 기록' : '모의 매수'} · ${esc(m.name)}</h3>
    <div class="sub small">${isReal ? '업비트에서 직접 체결한 가격과 금액을 입력하세요. 이 앱은 주문을 보내지 않습니다.' : `현재가에 슬리피지 ${s.slippagePct}%, 수수료 ${s.feePct}%를 반영해 가상 체결합니다.`}</div>
    <div class="field"><label>${isReal ? '실제 체결가' : '현재가'}</label><input type="number" step="any" id="mPrice" value="${m.price}" ${isReal ? '' : 'readonly'}></div>
    <div class="field"><label>매수 금액 (원)<div class="hint">추천 ${won(suggested)} · 최소 5,000원</div></label><input type="number" step="1000" id="mAmount" value="${suggested}"></div>
    ${a ? `<div class="tiny mute">손절 ${fmtPrice(a.plan.stop)} · 1차 익절 ${fmtPrice(a.plan.tp1)} · 2차 익절 ${fmtPrice(a.plan.tp2)} (분석 계획 기준)</div>` : `<div class="tiny mute">손절 -${s.slPct}% · 익절 +${s.tp1Pct}% / +${s.tp2Pct}% (설정 기준)</div>`}
    <div class="btns"><button class="btn" data-action="modal-cancel">취소</button><button class="btn red" id="mOk">${isReal ? '기록하기' : '모의 매수'}</button></div>`);
  $('#mOk').onclick = () => {
    const px = Number($('#mPrice').value), amount = Number($('#mAmount').value);
    if (!(px > 0) || !(amount >= 5000)) return toast({ title: '입력 확인', body: '가격과 금액(5,000원 이상)을 확인하세요.', level: 'warn' });
    const acc = isReal ? st.real : st.paper;
    if (!isReal && st.riskPaper && st.riskPaper.halted) return toast({ title: '신규 매매 중단', body: st.riskPaper.haltReason, level: 'danger' });
    const plan = a ? { ...a.plan } : null;
    if (plan && isReal && Math.abs(px / a.price - 1) > 0.002) {
      const k = px / plan.entry; plan.stop *= k; plan.tp1 *= k; plan.tp2 *= k; plan.entry = px;
    }
    try {
      acc.buy({ code, name: m.name, price: px, amount, plan, score: a ? a.score : null, reason: isReal ? '실전 매수 기록' : `모의 매수${a ? ` (점수 ${a.score}, ${a.setup})` : ''}` }, st.settings);
      closeModal();
      toast({ title: isReal ? '실전 매수 기록 완료' : '모의 매수 체결', body: `${m.name} ${won(amount)}`, level: 'good' });
      loop();
    } catch (e) { toast({ title: '매수 불가', body: e.message, level: 'danger' }); }
  };
}

function realSellModal(code) {
  const pos = st.real.positions[code];
  const m = st.scanner.markets.get(code);
  if (!pos) return;
  modal(`<h3>매도 체결 기록 · ${esc(pos.name)}</h3><div class="sub small">업비트에서 직접 매도한 체결가와 비율을 입력하세요.</div>
    <div class="field"><label>실제 체결가</label><input type="number" step="any" id="mPrice" value="${m && m.price ? m.price : pos.lastPrice}"></div>
    <div class="field"><label>매도 비율 (%)</label><input type="number" id="mRatio" value="100" min="1" max="100"></div>
    <div class="field"><label>사유</label><select id="mKind"><option value="manual">직접 판단</option><option value="tp1">1차 익절</option><option value="tp2">2차 익절</option><option value="stop">손절</option><option value="risk">위험 관리 청산</option></select></div>
    <div class="btns"><button class="btn" data-action="modal-cancel">취소</button><button class="btn blue" id="mOk">기록하기</button></div>`);
  $('#mOk').onclick = () => {
    const px = Number($('#mPrice').value), r = Number($('#mRatio').value) / 100, kind = $('#mKind').value;
    if (!(px > 0) || !(r > 0 && r <= 1)) return toast({ title: '입력 확인', body: '체결가와 비율을 확인하세요.', level: 'warn' });
    const label = { manual: '직접 판단 매도', tp1: '1차 익절', tp2: '2차 익절', stop: '손절', risk: '위험 관리 청산' }[kind];
    const pnl = st.real.sell(code, px, r, '실전 매도 기록: ' + label, kind, st.settings);
    if (kind === 'tp1' && st.real.positions[code]) st.real.positions[code].tp1Done = true;
    closeModal();
    toast({ title: '실전 매도 기록 완료', body: `실현 손익 ${won(pnl, true)}`, level: pnl >= 0 ? 'good' : 'warn' });
    loop();
  };
}

function download(name, text) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function signalsCsv() {
  const head = ['신호시각', '종목', '심볼', '전략', '분봉', '구분', '설정버전', '시장국면', '신호가', '진입기준가(지연후관측)', '진입기준시각', '거래량배수', '점수', ...CHECKPOINTS.map((m) => `${m}분후(%,비용전)`), '최대상승(%)', '최대하락(%)', '먼저도달', '청산관측가', '청산시각', '순수익률(%,비용후)', '검증불가', '불가사유', '중복합침', '근거'];
  const rows = st.signals.list.map((x) => {
    const o = st.signals.outcome(x, st.settings);
    const rel = (v) => (x.entryRef && v != null ? ((v / x.entryRef - 1) * 100).toFixed(3) : '');
    return [new Date(x.t).toLocaleString('ko-KR'), x.name, x.code, STRATEGY[x.strategy] || x.strategy, x.tf || '실시간', x.kind === 'eligible' ? '진입조건충족' : '탐색', x.cfg || '', x.regime, x.signalPrice, x.entryRef ?? '', x.entryAt ? new Date(x.entryAt).toLocaleTimeString('ko-KR') : '', x.volMult != null ? x.volMult.toFixed(2) : '', x.score ?? '', ...CHECKPOINTS.map((m) => (x.track[m] == null ? '' : x.track[m].toFixed(3))), rel(x.max), rel(x.min), x.firstHit || '', x.exitPrice ?? '', x.exitAt ? new Date(x.exitAt).toLocaleTimeString('ko-KR') : '', o != null ? o.toFixed(3) : '', x.invalid ? 'Y' : '', x.invalidReason || '', x.dupCount || 0, (x.reasons || []).join(' / ')];
  });
  return '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

// ---------- 이벤트 ----------
document.addEventListener('click', (e) => {
  notify.unlockAudio();
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) return switchTab(tabBtn.dataset.tab);
  const segBtn = e.target.closest('[data-seg] button');
  if (segBtn) { st[segBtn.parentElement.dataset.seg] = segBtn.dataset.val; $('#view')._last = null; return render(); }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const act = el.dataset.action, code = el.dataset.code;
  const s = st.settings;
  switch (act) {
    case 'm9run': startMorning9(); break;
    case 'detail': st.detailCode = code; $('#sheet').scrollTop = 0; renderDetail(); break;
    case 'close-detail': st.detailCode = null; $('#sheet').hidden = true; $('#sheet').innerHTML = ''; break;
    case 'pin':
      if (st.pinned.has(code)) st.pinned.delete(code); else st.pinned.add(code);
      store.set('pinned', [...st.pinned]); refreshDeepSet(); renderDetail(); break;
    case 'paper-buy': buyModal(code, false); break;
    case 'real-buy': buyModal(code, true); break;
    case 'real-sell': realSellModal(code); break;
    case 'paper-sell': {
      const r = Number(el.dataset.ratio) / 100;
      const pos = st.paper.positions[code];
      const mm = st.scanner.markets.get(code);
      const px = mm && freshPrices([mm], st.feedOk)[code];
      if (!px) { toast({ title: '모의 매도 불가', body: '연결이 끊겼거나 이 종목 시세가 오래되었습니다. 신선한 시세에서만 가상 체결합니다.', level: 'danger' }); break; }
      confirmModal('모의 매도', `${esc(pos.name)} ${r * 100}%를 현재가 ${fmtPrice(px)}에 가상 매도합니다.`, () => {
        const pnl = st.paper.sell(code, px, r, `수동 ${r * 100}% 매도`, 'manual', s);
        toast({ title: '모의 매도 체결', body: `실현 손익 ${won(pnl, true)}`, level: pnl >= 0 ? 'good' : 'warn' }); loop();
      }, '매도');
      break;
    }
    case 'modal-cancel': closeModal(); break;
    case 'reset-paper': confirmModal('모의 계좌 초기화', `모의투자 포지션과 매매 이력을 모두 지우고 모의투자 운용 원금 ${won(s.paperCapital)}으로 다시 시작합니다. 되돌릴 수 없습니다.`, () => { st.paper.reset(s); loop(); }, '초기화'); break;
    case 'reset-real': confirmModal('실전 기록 초기화', '실전 보유·매매 기록을 모두 지웁니다. 되돌릴 수 없습니다.', () => { st.real.reset(s); loop(); }, '초기화'); break;
    case 'reset-patterns': confirmModal('전략 모의계좌 초기화', 'PATTERN A·B·C와 유입 신호 모의계좌의 거래 기록을 모두 지웁니다. 검증 횟수도 0부터 다시 셉니다. 되돌릴 수 없습니다.', () => { PATTERN_KEYS.forEach((k) => st.patterns[k].reset(s)); st.inflowAcc.reset(s); Object.values(st.cmpAcc).forEach((x) => x.reset(s)); loop(); }, '초기화'); break;
    case 'reset-settings': confirmModal('설정 기본값 복원', '모든 설정을 기본값으로 되돌립니다.', () => { st.settings = { ...DEFAULT_SETTINGS }; saveSettings(st.settings); switchTab('settings'); }, '복원'); break;
    case 'clear-signals': confirmModal('신호 기록 초기화', '신호 성과 기록을 모두 지웁니다. 전략 검증 건수도 0부터 다시 셉니다.', () => { st.signals.clear(); loop(); }, '초기화'); break;
    case 'clear-alerts': notify.clearAlertLog(); st.alerts = []; render(); break;
    case 'clear-lab': confirmModal('성적표 실행 기록 전체 삭제', '백테스트 실행 기록을 모두 지웁니다. 개별 실행만 골라 지우는 기능은 결과 선별을 막기 위해 제공하지 않습니다.', () => { clearLabRuns(); st.lab.runId = null; render(); }, '전체 삭제'); break;
    case 'csv': {
      const which = el.dataset.which;
      const d = kstDate();
      if (which === 'signals') download(`신호성과_${d}.csv`, signalsCsv());
      else if (which === 'real') download(`실전기록_${d}.csv`, tradesToCsv(st.real.trades, '실전'));
      else if (CMP_KEYS[which]) download(`방식비교_${which}_${d}.csv`, tradesToCsv(st.cmpAcc[which].trades, CMP_KEYS[which]));
      else if (which === INFLOW_KEY) download(`유입신호_모의_${d}.csv`, tradesToCsv(st.inflowAcc.trades, '유입 신호 모의'));
      else if (PATTERN_KEYS.includes(which)) download(`${which}_모의_${d}.csv`, tradesToCsv(st.patterns[which].trades, STRATEGY[which]));
      else download(`모의투자_${d}.csv`, tradesToCsv(st.paper.trades, '모의'));
      break;
    }
    case 'ask-notify':
      notify.requestNotificationPermission().then((p) => { toast({ title: '알림 권한', body: p === 'granted' ? '허용되었습니다.' : p === 'unsupported' ? '이 브라우저는 시스템 알림을 지원하지 않습니다. 홈 화면에 추가 후 다시 시도하세요.' : '허용되지 않았습니다.', level: 'info' }); switchTab('settings'); });
      break;
    case 'test-notify': notify.alert({ title: '테스트 알림', body: '알림이 정상적으로 표시됩니다.', level: 'info' }, s); break;
    case 'run-lab': startLab(); break;
    case 'lab-run-select': st.lab.runId = el.dataset.id; $('#view')._last = null; render(); break;
    default: break;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'exploreSearch') { st.exploreQuery = e.target.value; const v = $('#view'); const pos = e.target.selectionStart; v.innerHTML = V.explore(st); v._last = null; const inp = $('#exploreSearch'); inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (err) { /* 무시 */ } }
});

document.addEventListener('change', (e) => {
  const key = e.target.dataset.setting;
  if (key) {
    const def = DEFAULT_SETTINGS[key];
    let v;
    if (typeof def === 'boolean') v = e.target.checked;
    else if (typeof def === 'number') {
      v = Number(e.target.value);
      if (!Number.isFinite(v) || v < 0) { e.target.value = st.settings[key]; return toast({ title: '입력 오류', body: '0 이상의 숫자를 입력하세요.', level: 'warn' }); }
    } else v = e.target.value;
    st.settings = { ...st.settings, [key]: v };
    saveSettings(st.settings);
    if (key === 'dataSaver') { refreshDeepSet(); updateSubscriptions(true); }
    toast({ title: '설정 저장됨', body: '변경 내용이 바로 적용됩니다.', level: 'info' });
    return;
  }
  if (e.target.id === 'labMarket') st.lab.market = e.target.value;
  if (e.target.id === 'labBars') st.lab.bars = Number(e.target.value);
  if (e.target.dataset.labUnit) {
    const u = Number(e.target.dataset.labUnit);
    st.lab.units = e.target.checked ? [...new Set([...st.lab.units, u])].sort((a, b) => a - b) : st.lab.units.filter((x) => x !== u);
  }
});

// MORNING 9 과거 수집 (브라우저: 업비트 호출 제한 10초당 1회 → 종목 1개·10일 ≈ 2분). 무인 실행기는 매일 자동 수집
async function startMorning9() {
  const M = st.m9 || (st.m9 = {});
  if (M.running) return;
  const markets = [...st.scanner.markets.values()].filter((m) => !st.scanner.isExcluded(m, st.settings).length).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, Number(M.n || 2)).map((m) => m.code);
  M.running = true; M.error = null; M.label = '준비 중'; M.progress = 0; render();
  try {
    await runMorning9({ markets, days: Number(M.days || 10), settings: st.settings, onProgress: (l, p) => { M.label = l; M.progress = p; $('#view')._last = null; if (st.tab === 'lab') render(); } });
  } catch (e) { M.error = 'MORNING 9 수집 실패: ' + e.message; }
  M.running = false; $('#view')._last = null; render();
}

async function startLab() {
  const L = st.lab;
  if (L.running) return;
  if (!L.units.length) return toast({ title: '분봉 선택', body: '비교할 분봉을 하나 이상 선택하세요.', level: 'warn' });
  L.running = true; L.error = null; L.progress = 0; L.label = '준비 중';
  render();
  try {
    const run = await runLab({ market: L.market, units: L.units, bars: L.bars, settings: st.settings, onProgress: (label, p) => { L.label = label; L.progress = p; $('#view')._last = null; if (st.tab === 'lab') render(); } });
    L.runId = run.id;
    toast({ title: '백테스트 완료', body: `${L.market} · ${L.units.length}개 분봉`, level: 'info' });
  } catch (e) {
    L.error = '백테스트 실패: ' + e.message;
  }
  L.running = false;
  $('#view')._last = null;
  render();
}

// 화면 복귀 시 즉시 재연결 (iOS는 백그라운드에서 웹앱 실행을 멈춘다)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); saveCondStats(true); st.signals.save(true); return; }
  if (hiddenAt && Date.now() - hiddenAt > 5000) {
    const min = Math.round((Date.now() - hiddenAt) / 60000);
    toast({ title: '화면 복귀', body: `백그라운드에 있던 약 ${min}분 동안 시세 감시와 알림이 중단되었습니다. 다시 연결합니다.`, level: 'warn' });
  }
  hiddenAt = null;
  socket.connect();
});
window.addEventListener('online', () => socket.connect());

// ---------- 시작 ----------
const bootAt = Date.now();
async function start() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
  }
  st.signals.loadArchive().then(() => render()).catch(() => {});
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then((ok) => { st.storagePersisted = ok; }); } catch (e) { /* 무시 */ }
  const savedCs = loadCondStats(); if (savedCs) st.condStats = savedCs;
  window.addEventListener('pagehide', () => { saveCondStats(true); st.signals.save(true); });
  loop();
  setInterval(loop, 2000);
  // 저장해 둔 종목 목록이 있으면 WebSocket을 먼저 연결 (호출 제한 대기 단축), 목록은 뒤이어 최신화
  const cache = store.get('marketCache', null);
  if (cache && cache.list && Date.now() - cache.t < 24 * 3600000) {
    st.scanner.setMarketList(cache.list);
    updateSubscriptions(true);
    socket.connect();
    setTimeout(loadMarkets, 15000); // WebSocket 연결이 첫 요청 슬롯을 쓰도록 목록 최신화는 뒤로 미룸
  } else {
    const ok = await loadMarkets();
    if (ok) socket.connect();
  }
  // 첫 후보 선정: 원화마켓 시세가 대부분(95%) 들어온 뒤 (최대 30초 대기)
  const firstPick = setInterval(() => {
    const mk = [...st.scanner.markets.values()];
    if (mk.length && (mk.filter((m) => m.price).length >= mk.length * 0.95 || Date.now() - bootAt > 30000)) { clearInterval(firstPick); refreshDeepSet(); }
  }, 1000);
  setInterval(refreshDeepSet, 20000);
  setInterval(() => { st.scanner.markets.size && fetchMarkets().then((l) => st.scanner.setMarketList(l)).catch(() => {}); }, 30 * 60000);
}
start();

// 디버그·테스트용 (콘솔에서 상태 확인)
window.__scanner = st;
// 실계좌 위험 상태 읽기 (Mac 연동 /api/risk): 30초마다. 실패하면 「확인 불가」로 표시하고 추정하지 않음
async function pollLinkRisk() {
  const u = st.settings.linkUrl;
  if (!u || !/^https:\/\/[a-z0-9.-]+\.ts\.net\/?$/i.test(u)) { st.linkRisk = null; return; }
  try {
    const r = await fetch(u.replace(/\/$/, '') + '/api/risk', { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    st.linkRisk = { state: String(j.state || 'unknown'), today_pct: typeof j.today_pct === 'number' ? j.today_pct : null, reason: String(j.reason || '').slice(0, 120), linkOk: !!j.link_ok, at: Date.now(), error: null };
  } catch (e) {
    st.linkRisk = { state: 'unknown', error: '연동 상태 확인 불가 (Mac 꺼짐·Tailscale 끊김 등) — 실계좌 손실 한도가 반영되지 않습니다', at: Date.now() };
  }
}
pollLinkRisk(); setInterval(pollLinkRisk, 30000);
// 개발자 점검 전용: 실제 시세로 매수→1차 익절→2차 익절/손절 경로를 아주 좁은 폭으로 확인 (모의 체결, 사용자 계좌·성적표와 분리)
window.__e2e = {
  start(code, pct = 0.1) {
    st.e2e = st.e2e || new Account('e2eTest', st.settings);
    const px = st.scanner.markets.get(code) && st.scanner.markets.get(code).price;
    if (!px) throw new Error('시세 없음');
    const s2 = { ...st.settings, tp1Pct: pct, tp2Pct: pct * 2, slPct: pct, paperOrderAmount: 10000 };
    return st.e2e.buy({ code, name: code, price: px, amount: 10000, plan: { stop: px * (1 - pct / 100), tp1: px * (1 + pct / 100), tp2: px * (1 + pct / 50) }, score: 0, reason: 'e2e 점검' }, s2);
  },
  state() { return st.e2e ? { positions: st.e2e.positions, trades: st.e2e.trades.slice(-10), closed: st.e2e.closed } : null; },
  clear() { if (st.e2e) { st.e2e.reset(st.settings); store.remove('account.e2eTest'); st.e2e = null; } },
};
st.socket = socket; // 테스트용 (연결 중단 재현)
void STRATEGIES; void labRuns;
