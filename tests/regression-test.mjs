// v1.0.9 재현 테스트 (ChatGPT 검수 요청 항목) — 테스트용 가상 데이터, 앱 배포물 아님
// 실행: node tests/regression-test.mjs
import { DEFAULT_SETTINGS } from '../js/config.js';
import { SignalTracker, netReturnPct, outcomeStats } from '../js/signals.js';
import { freshPrices, recheckEntry, signalKind, settingsVersion, feedHealthy } from '../js/safety.js';
import { judge, computeGates } from '../js/gate.js';
import { Account, checkPositions } from '../js/trading.js';
import { DEFAULT_SETTINGS as DS } from '../js/config.js';
import { Scanner } from '../js/scanner.js';
import { backoffMs } from '../js/api.js';
import { _simulateForTest, START } from '../js/lab.js';

const s = { ...DEFAULT_SETTINGS, paperCapital: 500000 }; // 테스트는 큰 금액을 쓰므로 모의 원금을 50만 원으로 둠
const cfg = settingsVersion(s);
let ok = 0, fail = 0;
const check = (name, cond, info = '') => { if (cond) { ok++; console.log('  통과 ·', name, info); } else { fail++; console.log('  실패 ·', name, info); } };
const T0 = 1_800_000_000_000;

console.log('1) 손절가를 넘어 급락');
{
  const tr = new SignalTracker('t1');
  tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'volBreakout', tf: 5, price: 100 }, s, T0);
  tr.update({ 'KRW-A': 100 }, true, T0 + 2000);      // 지연 후 진입 기준가 100
  tr.update({ 'KRW-A': 95 }, true, T0 + 3000);       // 손절가 98 아래로 급락 감지
  tr.update({ 'KRW-A': 94 }, true, T0 + 5000);       // 지연 2초 뒤 관측가 94로 청산
  const x = tr.list[0];
  const o = tr.outcome(x, s);
  check('청산가 = 실제 관측가(94), 설정 손절가(98) 아님', x.exitPrice === 94, `exit=${x.exitPrice}`);
  check('순수익률이 관측가·비용 기준', Math.abs(o - netReturnPct(100, 94, s)) < 1e-9 && o < -6, `outcome=${o.toFixed(3)}%`);
}

console.log('2) 네트워크 연결 중단 및 복구');
{
  const tr = new SignalTracker('t2');
  tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'volBreakout', tf: 5, price: 100 }, s, T0);
  tr.update({ 'KRW-A': 100 }, true, T0 + 2000);
  tr.update({}, false, T0 + 8000);
  tr.update({}, false, T0 + 13000);                  // 마지막 관측 후 11초 → 검증 불가
  const x = tr.list[0];
  check('연결 중단 10초 초과 → 검증 불가', x.invalid && x.invalidReason === '연결 중단', x.invalidReason);
  tr.update({ 'KRW-A': 110 }, true, T0 + 120000);     // 복구 후 가격
  check('복구 후 누락 구간 보정 안 함 (체크포인트 비어 있음)', Object.keys(x.track).length === 0 && x.firstHit === null);
  const sum = tr.summary(s)[0];
  check('검증 통계에서 제외', sum.settled === 0 && sum.invalid === 1);
  check('연결 판정: 소켓 열림 + 15초 이내 수신', feedHealthy(true, T0, T0 + 14000) && !feedHealthy(true, T0, T0 + 16000) && !feedHealthy(false, T0, T0 + 1000));
}

console.log('3) 개별 종목 시세 갱신 중단');
{
  const now = T0 + 100000;
  const markets = [{ code: 'KRW-A', price: 100, updatedAt: now - 70000 }, { code: 'KRW-B', price: 50, updatedAt: now - 1000 }];
  const F = freshPrices(markets, true, now);
  check('60초 넘게 미갱신 종목은 신선한 가격에서 제외', !F['KRW-A'] && F['KRW-B'] === 50);
  check('연결 중단이면 신선한 가격 없음', Object.keys(freshPrices(markets, false, now)).length === 0);
  const acc = new Account('t3', s);
  acc.buy({ code: 'KRW-A', name: 'A', price: 100, amount: 100000, plan: { entry: 100, stop: 99, tp1: 103, tp2: 105 } }, s);
  // 오래된 가격 90이 남아 있어도 신선한 맵에는 없으므로 손절이 실행되지 않아야 함
  const sigs = checkPositions(acc, F, s);
  check('오래된 가격으로 모의 청산 안 함', sigs.length === 0);
  const tr = new SignalTracker('t3s');
  tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'trend', tf: 15, price: 100 }, s, T0);
  tr.update({ 'KRW-A': 100 }, true, T0 + 2000);
  tr.update({}, true, T0 + 13000);
  check('종목 시세 미갱신 → 검증 불가', tr.list[0].invalid && tr.list[0].invalidReason === '종목 시세 미갱신');
}

console.log('4) 매수 대기 중 가격 급등 및 재검증');
{
  const a = { status: 'candidate', preGateStatus: 'candidate', blocked: false, chase: false, plan: { entryLow: 99, entryHigh: 100, rr: 2 } };
  const base = { feedOk: true, freshPrice: 100, analysis: a, halted: false, holding: false, settings: s };
  check('조건 유지 시 진입 허용', recheckEntry(base).ok);
  const r1 = recheckEntry({ ...base, freshPrice: 101 });
  check('대기 중 가격 급등 → 취소 + 사유', !r1.ok && r1.reason.includes('가격 상승'), r1.reason);
  check('위험 종목으로 바뀜 → 취소', !recheckEntry({ ...base, analysis: { ...a, status: 'risk' } }).ok);
  check('BTC 급락 등 차단 → 취소', !recheckEntry({ ...base, analysis: { ...a, blocked: true } }).ok);
  check('추격 구간 → 취소', !recheckEntry({ ...base, analysis: { ...a, chase: true } }).ok);
  check('손익비 미달 → 취소', !recheckEntry({ ...base, analysis: { ...a, plan: { ...a.plan, rr: 1.0 } } }).ok);
  check('시세 오래됨 → 취소', !recheckEntry({ ...base, freshPrice: undefined }).ok);
  check('연결 중단 → 취소', !recheckEntry({ ...base, feedOk: false }).ok);
  check('진입 조건 미충족으로 바뀜 → 취소', !recheckEntry({ ...base, analysis: { ...a, preGateStatus: 'wait' } }).ok);
}

console.log('5) 위험 종목의 전략 신호');
{
  check('위험 종목 신호는 탐색(scan)으로 분류', signalKind({ status: 'risk', preGateStatus: 'risk', blocked: false }) === 'scan');
  check('차단 신호도 탐색으로 분류', signalKind({ status: 'watch', preGateStatus: 'watch', blocked: true }) === 'scan');
  check('실제 매매 후보 조건이면 eligible', signalKind({ status: 'wait', preGateStatus: 'candidate', blocked: false }) === 'eligible');
  // 탐색 신호 40건이 모두 수익이어도 게이트 표본에 들어가지 않아야 함
  const tr = new SignalTracker('t5');
  for (let i = 0; i < 40; i++) {
    const t = T0 + i * 1000;
    const x = tr.add({ kind: 'scan', cfg, code: 'KRW-' + i, name: 'C' + i, strategy: 'volBreakout', tf: 5, price: 100 }, s, t);
    x.entryRef = 100; x.firstHit = 'tp1'; x.exitPrice = 104;
  }
  const pats = { patternA: new Account('t5a', s), patternB: new Account('t5b', s), patternC: new Account('t5c', s) };
  const g = computeGates(s, tr, pats, 'side');
  check('게이트는 탐색 신호를 쓰지 않음 (검증 중 0건)', g['volBreakout|5'].state === 'pending' && g['volBreakout|5'].n === 0, g['volBreakout|5'].label);
}

console.log('6) 중복 신호');
{
  const tr = new SignalTracker('t6');
  const a1 = tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'pullback', tf: 5, price: 100 }, s, T0);
  const a2 = tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'pullback', tf: 5, price: 101 }, s, T0 + 300000);
  check('추적 중 같은 종목·전략·분봉 신호는 1건으로 합침', a1 && a2 === null && tr.list.length === 1 && tr.list[0].dupCount === 1);
  const a3 = tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'pullback', tf: 15, price: 101 }, s, T0 + 300000);
  check('분봉이 다르면 별도 표본', !!a3 && tr.list.length === 2);
}

console.log('7) 체결 중복 제거 (trade 스트림 체결번호 기준)');
{
  const sc = new Scanner(() => s);
  sc.setMarketList([{ market: 'KRW-A', korean_name: 'A', market_event: { warning: false, caution: {} } }]);
  const t = { code: 'KRW-A', price: 100, vol: 2, askBid: 'BID', ts: T0, seq: 777, streamType: 'REALTIME' };
  sc.onTrade(t); sc.onTrade({ ...t }); sc.onTrade({ ...t, seq: 778, askBid: 'ASK', vol: 1 });
  const m = sc.markets.get('KRW-A');
  check('같은 체결번호 중복은 1회만 집계', m.ticks.length === 2 && m.dupTrades === 1, `ticks=${m.ticks.length}, dup=${m.dupTrades}`);
  sc.onTicker({ code: 'KRW-A', price: 100, changeRate: 0, vol24: 1e10, tradeVol: 5, askBid: 'BID', ts: T0 + 10, streamType: 'REALTIME' });
  check('ticker는 체결 집계에 쓰지 않음', m.ticks.length === 2);
}

console.log('8) 검증 게이트 조건');
{
  const mk = (arr) => outcomeStats(arr);
  const good = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? -1 : 1.5));
  const reg = { side: good.slice(0, 12) };
  check('모든 조건 충족 → 승인', judge(mk(good), reg, 'side', 30, s).state === 'approved');
  check('표본 부족 → 검증 중', judge(mk(good.slice(0, 10)), reg, 'side', 30, s).state === 'pending');
  const streaky = [...Array(7).fill(-0.5), ...Array(33).fill(1)];
  check('연속 손실 초과 → 미통과', judge(mk(streaky), { side: streaky.slice(0, 12) }, 'side', 30, s).state === 'rejected');
  const ddHeavy = [...Array(20).fill(3), ...Array(5).fill(-3), 3, ...Array(4).fill(-3), ...Array(10).fill(3)];
  check('낙폭 초과 → 미통과', judge(mk(ddHeavy), { side: ddHeavy.slice(0, 12) }, 'side', 30, s).state === 'rejected', `mdd=${mk(ddHeavy).mddPct.toFixed(1)}%p`);
  const halves = [...Array(20).fill(-0.2).map((v, i) => (i % 2 ? 0.5 : v)), ...Array(20).fill(1)];
  const h = mk([...Array(20).fill(-0.3), ...Array(20).fill(1.2)]);
  check('학습 절반 손실 → 미통과', judge(h, { side: Array(12).fill(1) }, 'side', 30, s).state === 'rejected');
  check('현재 국면 표본 부족 → 검증 중', judge(mk(good), { side: good.slice(0, 5) }, 'side', 30, s).state === 'pending');
  void halves;
}

console.log('9) 설정 버전 분리');
{
  const tr = new SignalTracker('t9');
  for (let i = 0; i < 40; i++) { const x = tr.add({ kind: 'eligible', cfg: 'old', code: 'KRW-' + i, name: 'C', strategy: 'trend', tf: 5, price: 100 }, s, T0 + i); x.entryRef = 100; x.firstHit = 'tp1'; x.exitPrice = 104; }
  const pats = { patternA: new Account('t9a', s), patternB: new Account('t9b', s), patternC: new Account('t9c', s) };
  check('다른 설정 버전의 결과는 게이트에서 제외', computeGates(s, tr, pats, 'side')['trend|5'].n === 0);
}

console.log('10) 요청 제한 연속 시 대기 증가');
{
  check('15초 → 30초 → 60초 → 120초 상한', backoffMs(1) === 15000 && backoffMs(2) === 30000 && backoffMs(3) === 60000 && backoffMs(4) === 120000 && backoffMs(9) === 120000);
}

console.log('11) v1.1.0 — 손익비 검산·체결가 기준 계획·기준선·신선도 분리');
{
  const cost = (s.feePct + s.slippagePct) * 2;
  const rrTp1 = (s.tp1Pct - cost) / (s.slPct + cost);
  const rrPlan = (0.5 * s.tp1Pct + 0.5 * s.tp2Pct - cost) / (s.slPct + cost);
  check('기본 설정 1차 전량 손익비 1.27 < 1.5 (구조적 불가 확인)', Math.abs(rrTp1 - 1.2727) < 0.001 && rrTp1 < s.minRR, rrTp1.toFixed(3));
  check('분할 익절 계획 손익비 1.73', Math.abs(rrPlan - 1.7273) < 0.001, rrPlan.toFixed(3));
  const acc = new Account('t11', s);
  acc.buy({ code: 'KRW-A', name: 'A', price: 1000, amount: 20000, plan: { entry: 990, stop: 970, tp1: 1020, tp2: 1040 } }, s);
  const p = acc.positions['KRW-A'];
  check('손절·익절이 분석 계획가가 아닌 실제 체결가(1000.5) 기준', Math.abs(p.stop - 1000.5 * 0.98) < 1e-9 && Math.abs(p.tp1 - 1000.5 * 1.03) < 1e-9, `stop=${p.stop.toFixed(2)}`);
  acc.buy({ code: 'KRW-A', name: 'A', price: 1100, amount: 20000 }, s);
  const avg = acc.positions['KRW-A'].avgPrice;
  check('추가 매수 시 평균 체결가·수량에 맞춰 다시 고정', Math.abs(acc.positions['KRW-A'].stop - avg * 0.98) < 1e-9 && avg > 1000.5 && avg < 1100.55, `avg=${avg.toFixed(2)}`);
  const sc = new Scanner(() => s);
  sc.setMarketList([{ market: 'KRW-B', korean_name: 'B', market_event: { warning: false, caution: {} } }]);
  const m = sc.markets.get('KRW-B'); m.price = 100; m.vol24 = 1440 * 1e6;
  check('기준선 수집 전에는 24시간 평균 + 잠정 표시', sc.tickStats(m).provisional === true);
  m.c1 = Array.from({ length: 50 }, (_, i) => ({ t: i * 60000, o: 100, h: 100, l: 100, c: 100, v: 1, q: 5e6 }));
  const tsx = sc.tickStats(m);
  check('1분봉이 있으면 1분봉 기준선 사용 (잠정 아님)', tsx.provisional === false && tsx.baseline === '1분봉 기준선');
  const now = T0 + 100000;
  const mk = [{ code: 'KRW-A', price: 1, updatedAt: now - 15000 }];
  check('신규 진입(10초)과 보유 감시(60초) 신선도 분리', !freshPrices(mk, true, now, 10000)['KRW-A'] && freshPrices(mk, true, now, 60000)['KRW-A'] === 1);
}

console.log('12) v1.1.1 — 분할 익절 전체 성과·1차 익절 후 3방식·계획 고정');
{
  check('기본 손익비 기준 = 분할 익절 계획 (사용자 결정)', DS.rrMode === 'plan' && DS.afterTp1Mode === 'keep');
  const tr = new SignalTracker('t12');
  const x = tr.add({ kind: 'eligible', cfg, code: 'KRW-A', name: 'A', strategy: 'trend', tf: 5, price: 100 }, s, T0);
  const step = (p, dt) => tr.update({ 'KRW-A': p }, true, T0 + dt);
  step(100, 2000);              // 진입 기준가 100
  step(103.1, 4000);            // 1차 익절 감지
  step(103.4, 6000);            // 2초 뒤 103.4에 50% 청산
  step(104.8, 8000);            // 최고 104.8 → 추적 손절선 102.70
  step(102.6, 10000);           // 추적 손절 감지 (keep 98, be 100은 아직)
  step(102.5, 12000);           // 추적: 102.5 청산
  step(99.9, 14000);            // 본전 손절 감지
  step(99.7, 16000);            // 본전: 99.7 청산
  step(97.9, 18000);            // 최초 손절 감지
  step(97.6, 20000);            // 최초 손절 유지: 97.6 청산
  const n = (a, b) => netReturnPct(a, b, s);
  const keep = tr.outcome(x, s, 'keep'), be = tr.outcome(x, s, 'be'), trail = tr.outcome(x, s, 'trail');
  check('1차 익절 후 나머지 손절까지 반영 (최초 손절 유지)', Math.abs(keep - (0.5 * n(100, 103.4) + 0.5 * n(100, 97.6))) < 1e-9, keep.toFixed(3) + '%');
  check('본전 손절 방식 독립 추적', Math.abs(be - (0.5 * n(100, 103.4) + 0.5 * n(100, 99.7))) < 1e-9, be.toFixed(3) + '%');
  check('추적 손절 방식 독립 추적', Math.abs(trail - (0.5 * n(100, 103.4) + 0.5 * n(100, 102.5))) < 1e-9, trail.toFixed(3) + '%');
  check('세 방식 순서: 추적 > 본전 > 유지 (이 가격 경로)', trail > be && be > keep);
  const y = tr.add({ kind: 'eligible', cfg, code: 'KRW-B', name: 'B', strategy: 'trend', tf: 5, price: 50 }, s, T0);
  tr.update({ 'KRW-B': 50 }, true, T0 + 2000); tr.update({ 'KRW-B': 48.9 }, true, T0 + 3000); tr.update({ 'KRW-B': 48.5 }, true, T0 + 5000);
  check('1차 익절 전 손절은 세 방식 동일', ['keep', 'be', 'trail'].every((m) => Math.abs(tr.outcome(y, s, m) - n(50, 48.5)) < 1e-9));
  // 모의 계좌: 1차 익절 후 본전 손절, 보유 중 설정 변경에도 계획 고정
  const acc = new Account('t12a', { ...s, afterTp1Mode: 'be' });
  acc.buy({ code: 'KRW-C', name: 'C', price: 1000, amount: 20000 }, { ...s, afterTp1Mode: 'be' });
  const pos = acc.positions['KRW-C'];
  const s2 = { ...s, slPct: 5, afterTp1Mode: 'trail' };            // 보유 중 설정 변경
  checkPositions(acc, { 'KRW-C': 1031 }, s2);
  check('보유 중 설정을 바꿔도 손절 비율·방식은 진입 시 값 유지', Math.abs(pos.stop - pos.avgPrice * 0.98) < 1e-9 && pos.afterTp1 === 'be');
  const sig = checkPositions(acc, { 'KRW-C': 1031 }, s2).find((x2) => x2.kind === 'tp1');
  acc.sell('KRW-C', 1031, sig.ratio, 'tp1', 'tp1', s2); acc.positions['KRW-C'].tp1Done = true;
  checkPositions(acc, { 'KRW-C': 1020 }, s2);
  check('1차 익절 후 본전 손절선 = 평균 체결가', Math.abs(acc.positions['KRW-C'].stop - acc.positions['KRW-C'].avgPrice) < 1e-9);
}

console.log('13) 백테스트 청산 방식 — 1차 익절 후 유지/본전/추적');
{
  // 가상 봉: START+1봉 시가 100 진입 → 다음 봉 고가 103.5(1차 익절) → 종가 104.5 → 이후 하락 97
  const n = START + 10;
  const mk = (o, h, l, c) => ({ o, h, l, c });
  const bars = Array.from({ length: n }, () => mk(100, 100.2, 99.8, 100));
  bars[START + 1] = mk(100, 100.3, 99.9, 100.2);
  bars[START + 2] = mk(100.2, 103.5, 100.1, 103.2);
  bars[START + 3] = mk(103.2, 104.9, 103, 104.5);
  bars[START + 4] = mk(104.5, 104.6, 101.5, 101.8);
  bars[START + 5] = mk(101.8, 101.9, 99.5, 99.6);
  bars[START + 6] = mk(99.6, 99.7, 97, 97.2);
  const D = { o: bars.map((b) => b.o), h: bars.map((b) => b.h), l: bars.map((b) => b.l), c: bars.map((b) => b.c), v: bars.map(() => 1), t: bars.map((_, i) => i * 60000), ma20: bars.map(() => 100), va20: bars.map(() => 1), regime: bars.map(() => 'side') };
  const sig = (i) => i === START;
  const res = {};
  for (const ex of ['fixed', 'fixed_be', 'fixed_trail']) res[ex] = _simulateForTest(D, s, ex, sig, 1)[0];
  check('최초 손절 유지: 나머지가 98에서 손절', res.fixed.kind === 'stop' && Math.abs(res.fixed.exit - 98) < 1e-9);
  check('본전 손절: 나머지가 진입가 100에서 손절', res.fixed_be.kind === 'stop' && Math.abs(res.fixed_be.exit - 100) < 1e-9);
  check('추적 손절: 최고 종가 104.5 × 0.98 = 102.41에서 손절', res.fixed_trail.kind === 'stop' && Math.abs(res.fixed_trail.exit - 104.5 * 0.98) < 1e-9);
  check('성과 순서 추적 > 본전 > 유지 (1차 익절분 포함)', res.fixed_trail.pnl > res.fixed_be.pnl && res.fixed_be.pnl > res.fixed.pnl, `${Math.round(res.fixed.pnl)} / ${Math.round(res.fixed_be.pnl)} / ${Math.round(res.fixed_trail.pnl)}원`);
}

console.log(`\n재현 테스트 결과: 통과 ${ok} · 실패 ${fail}`);
if (fail) process.exit(1);
