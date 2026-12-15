// v1.2.0 전략별 독립 평가 재현 테스트 (가상 데이터 — 실제 시세 아님)
import { Scanner } from '../js/scanner.js';
import { SETUPS, planRR, evaluateSetups } from '../js/setups.js';
import { DEFAULT_SETTINGS } from '../js/config.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? '통과' : '실패'} · ${name} ${extra}`); };
const s = { ...DEFAULT_SETTINGS };
const S = { ...s };
const cfg = () => ({ ...S });

console.log('1) 평가표 구조');
for (const [k, v] of Object.entries(SETUPS)) ok(`${v.name} 배점 합계 100`, v.items.reduce((a, x) => a + x[2], 0) === 100);
ok('돌파형에 눌림목 항목 없음', !SETUPS.breakout.items.some((x) => ['depth', 'support', 'rebound'].includes(x[0])));
ok('눌림목형에 돌파 항목 없음', !SETUPS.pullback.items.some((x) => x[0] === 'break'));

console.log('2) 손익비 상한 규칙');
const cost = 0.002;
const base = planRR(100, S, cost, []);
ok('상한 없음 = 분할 익절 계획 그대로', Math.abs(base.rr - ((0.5 * 0.03 + 0.5 * 0.05 - cost) / (0.02 + cost))) < 1e-9, base.rr.toFixed(3));
ok('진입가 +0.5% 이내 저항선은 상한으로 쓰지 않음', planRR(100, S, cost, [100.3]).rr === base.rr);
const capped = planRR(100, S, cost, [101.5]);
ok('+1.5% 강한 저항선은 목표가를 깎음', capped.capped && capped.rr < base.rr, capped.rr.toFixed(3));
ok('후보 기준 70점·손익비 1.5 변경 없음', s.minRR === 1.5 && s.candidateScore === 70);

console.log('3) evaluateSetups — 저항선 신뢰도별 적용');
const f0 = {
  price: 100, change24: 3, change5m: 0.5, change15m: 1, chase: false, btcPenalty: 0, cost,
  resistances: [{ price: 100.8, touches: 1, grade: 'weak' }], brokenLevel: null, nearRes: null,
  lastVolRatio: 1, volMulti: 1, valueRatio: 1, strength: 100, aboveMa20: true, aboveMa60: true, ma20Rising: true, ma20AboveMa60: true,
  liq: 1, liqText: '', retrace: null, supportTouch: null, pullbackVolDry: false, reboundVolUp: false, lastBullish: false, rsiCross45: false,
  inflowScore: 0, provisional: false, buy60: null, sDelta: null,
};
const e0 = evaluateSetups(f0, S);
ok('세 전략 모두 평가', ['breakout', 'pullback', 'early'].every((k) => e0.setups[k] && Number.isFinite(e0.setups[k].score)));
ok('best = 최고점 전략', e0.best.score === Math.max(e0.setups.breakout.score, e0.setups.pullback.score, e0.setups.early.score));
ok('약한 저항선 → 상한 미적용', !e0.setups.pullback.plan.rrCapped, e0.setups.pullback.plan.rr.toFixed(2));
const e1 = evaluateSetups({ ...f0, resistances: [{ price: 101.2, touches: 3, grade: 'strong' }] }, S);
ok('강한 저항선 → 1·2차 목표 모두 상한', e1.setups.pullback.plan.rrCapped && e1.setups.pullback.plan.rr < e0.setups.pullback.plan.rr, e1.setups.pullback.plan.rr.toFixed(2));
const eM = evaluateSetups({ ...f0, resistances: [{ price: 104, touches: 2, grade: 'medium' }] }, S);
ok('보통 저항선 → 2차 목표만 상한 (강한 것보다 덜 깎임)', eM.setups.pullback.plan.rrCapped && eM.setups.pullback.plan.rr < e0.setups.pullback.plan.rr && eM.setups.pullback.plan.rr > evaluateSetups({ ...f0, resistances: [{ price: 104, touches: 3, grade: 'strong' }] }, S).setups.pullback.plan.rr - 1e-9, eM.setups.pullback.plan.rr.toFixed(2));
const eStrong = evaluateSetups({ ...f0, brokenLevel: { price: 99.5, grade: 'strong' }, lastVolRatio: 3, volMulti: 3, valueRatio: 2.5, strength: 160 }, S);
const ePull = evaluateSetups({ ...f0, retrace: 0.45, supportTouch: 99.6, pullbackVolDry: true, reboundVolUp: true, lastBullish: true, rsiCross45: true }, S);
ok('돌파 조건 → 돌파형 점수 상승, 눌림목 점수 무관', eStrong.setups.breakout.score > e0.setups.breakout.score && eStrong.setups.pullback.score === e0.setups.pullback.score, `${e0.setups.breakout.score}→${eStrong.setups.breakout.score}`);
ok('눌림목 조건 → 눌림목형 점수 상승, 돌파 점수 무관', ePull.setups.pullback.score > e0.setups.pullback.score && ePull.setups.breakout.score === e0.setups.breakout.score, `${e0.setups.pullback.score}→${ePull.setups.pullback.score}`);
const eEarly = evaluateSetups({ ...f0, inflowScore: 85, buy60: 72, sDelta: 40, change5m: 0.4 }, S);
ok('상승 전 거래·매수 유입 → 급등 초기형 점수 상승', eEarly.setups.early.score > e0.setups.early.score, `${e0.setups.early.score}→${eEarly.setups.early.score}`);
const eLate = evaluateSetups({ ...f0, inflowScore: 85, buy60: 72, sDelta: 40, change5m: 2.5 }, S);
ok('같은 유입이라도 이미 2% 넘게 오르면 감점', eLate.setups.early.score < eEarly.setups.early.score - 20, `${eEarly.setups.early.score}→${eLate.setups.early.score}`);
const eWeakBr = evaluateSetups({ ...f0, brokenLevel: { price: 99.5, grade: 'weak' }, lastVolRatio: 3, volMulti: 3, valueRatio: 2.5, strength: 160 }, S);
ok('약한 저항선 돌파는 강한 저항선 돌파보다 낮게', eWeakBr.setups.breakout.score < eStrong.setups.breakout.score, `${eWeakBr.setups.breakout.score} < ${eStrong.setups.breakout.score}`);
const eChase = evaluateSetups({ ...f0, inflowScore: 85, change5m: 5, chase: true }, S);
ok('추격 구간 → chase 표시 (급등 초기형)', eChase.setups.early.chase === true);
const eBtc = evaluateSetups({ ...f0, btcPenalty: 15 }, S);
ok('BTC 감점 반영', eBtc.best.score <= e0.best.score - 10 || eBtc.best.score === 0);

console.log('3-1) 저항선 신뢰도 분류');
{
  const { supportResistance } = await import('../js/indicators.js');
  const cs = [];
  for (let i = 0; i < 90; i++) { const top = i % 15 === 7; const h = top ? 110 : 104 + (i % 3); cs.push({ t: i, o: 103, h, l: 101, c: 103, v: top ? 3000 : 1000 }); }
  const r = supportResistance(cs);
  const lv = r.resistances.find((l) => Math.abs(l.price - 110) < 0.5);
  ok('반복 터치 + 고거래량 + 최근 → 강한 저항선', lv && lv.grade === 'strong', lv && `${lv.touches}회 · ${lv.volRatio.toFixed(1)}배 · ${lv.grade}`);
}
console.log('4) scanner.analyze 전체 경로 (가상 캔들)');
function mkScanner(c1, price) {
  const sc = new Scanner(cfg);
  sc.setMarketList([{ market: 'KRW-TEST', korean_name: '테스트', market_event: {} }]);
  const m = sc.markets.get('KRW-TEST');
  m.c1 = c1; m.price = price; m.changeRate = 0.03; m.vol24 = 5e10; m.loadedAt = Date.now(); m.priceAt = Date.now(); m.lastTickAt = Date.now();
  m.ob = { units: Array.from({ length: 15 }, (_, i) => ({ ap: price * (1 + 0.0005 * (i + 1)), bp: price * (1 - 0.0005 * (i + 1)), as: 1e6, bs: 1e6 })), ts: Date.now() };
  return sc;
}
const now = Date.now();
const c1 = [];
let p = 100;
for (let i = 0; i < 400; i++) { const o = p; p = p * (1 + (i % 7 === 0 ? 0.002 : 0.0004) * (i % 2 ? 1 : -0.5)); c1.push({ t: now - (400 - i) * 60000, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v: 1000 + (i % 5) * 50, q: (1000 + (i % 5) * 50) * p }); }
const sc = mkScanner(c1, p);
let a = null, err = null;
try { a = sc.analyze('KRW-TEST', { halted: false, todayPnl: 0 }); } catch (e) { err = e; }
ok('analyze 오류 없음', !err, err ? String(err.stack).split('\n').slice(0, 3).join(' | ') : '');
if (a) {
  ok('a.setups 3종', ['breakout', 'pullback', 'early'].every((k) => a.setups[k]));
  ok('주 점수 = 최고 전략 점수', a.score === a.setups[a.setup].score);
  ok('기존 방식 보존 (legacy.score·status·checks)', Number.isFinite(a.legacy.score) && typeof a.legacy.status === 'string' && a.legacy.checks.length >= 7);
  ok('rrDiag 원인 라벨', ['pass', 'base', 'cap', 'slip'].includes(a.rrDiag.reason), a.rrDiag.reason);
  ok('checks에 위험·시세 점검 유지', ['safe', 'feed'].every((k) => a.checks.some((c) => c.key === k)));
  ok('candidate는 70점·RR 1.5·범위·비추격을 모두 만족할 때만', a.status !== 'candidate' || (a.score >= 70 && a.plan.rr >= 1.5));
  ok('plan 금액 필드', Number.isFinite(a.plan.size) && Number.isFinite(a.plan.paperSize));
  ok('v1.3.0 국면·약화·시장가 시뮬레이션 필드', a.phase && a.phase.key && Array.isArray(a.weak) && a.weak.length === 4 && a.sim && a.sim.avgPrice > 0 && Array.isArray(a.chaseWarn), a.phase && a.phase.key);
  ok('후보는 국면·약화 조건도 통과해야 함', a.status !== 'candidate' || (a.phase.level !== 'block' && !a.weakBlock));
  ok('checks에 phase·flow 포함', ['phase', 'flow'].every((k) => a.checks.some((c) => c.key === k)));
}
// 위험 종목 차단 유지
const sc2 = mkScanner(c1, p);
sc2.setMarketList([{ market: 'KRW-TEST', korean_name: '테스트', market_warning: 'CAUTION', market_event: { warning: true } }]);
const a2 = sc2.analyze('KRW-TEST', { halted: false, todayPnl: 0 });
ok('유의 종목은 새 방식에서도 risk 상태', a2 && a2.status === 'risk', a2 && a2.status);
const a3 = mkScanner(c1, p).analyze('KRW-TEST', { halted: true, todayPnl: -15000 });
ok('당일 매매 중단 시 후보 아님', a3 && a3.status !== 'candidate');

console.log(`\n전략별 평가 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
