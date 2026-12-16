// v1.6.0 3차 연구 (개선안 A~F · 손절 A~G) 판정 재현 테스트 (가상 데이터 — 실제 시세 아님)
import { placeLab, feedTrades } from '../js/limitlab.js';
import { r3New, r3Open, r3Step, r3NoteSignal, crashCheck, summarizeR3, R3_VARIANTS, R3 } from '../js/r3lab.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? '통과' : '실패'} · ${name} ${extra}`); };
const T0 = 10_000_000;
// 두꺼운 호가 (잔량 충분), 틱 0.01 · 3틱 스프레드 → 중간가 = 매수 1호가 + 0.01
const book = (p) => [0, 1, 2, 3, 4].map((i) => ({ ap: p + 0.03 + i * 0.01, as: 1e6, bp: p - i * 0.01, bs: 1e6 }));
const c1flat = Array.from({ length: 90 }, (_, i) => ({ t: Math.floor(T0 / 60000) * 60000 - (90 - i) * 60000, o: 100, h: 101, l: 99, c: 100 }));

function setup(extra = {}) {
  const S = r3New();
  const rec = placeLab({ id: 'r1', code: 'KRW-X', name: 'X', src: 'patternA', t: T0, signalPrice: 100, units: book(100) });
  const ctx = { pre15: 0.2, gapMs: Infinity, crash: { flag: false }, c1: c1flat, now: T0, bidVal5: 5e8, ...extra };
  r3Open(S, rec, ctx);
  return { S, rec };
}
const M = (price, units = book(price), ticks = []) => () => ({ price, units, ticks, c1: c1flat });

console.log('1) 진입 판정');
let { S, rec } = setup();
ok('추격 통과 신호 → 모든 변형 대기 생성', S.pos.length === Object.keys(R3_VARIANTS).length, `(${S.pos.length})`);
({ S } = setup({ pre15: 2 }));
ok('신호 전 15분 +2% → E·F 제외', !S.pos.some((p) => p.v === 'E' || p.v === 'F') && S.pos.some((p) => p.v === 'A'));
({ S } = setup({ pre15: null }));
ok('추격 판정 불가 → 전 변형 제외 (같은 신호 집합)', S.pos.length === 0);
({ S } = setup({ crash: { flag: true } }));
ok('급락 직후 → C·F만 제외', !S.pos.some((p) => p.v === 'C' || p.v === 'F') && S.pos.some((p) => p.v === 'B'));

console.log('2) 시장가 진입·고정 손절');
({ S, rec } = setup());
const recOf = (id) => (id === rec.id ? rec : null);
r3Step(S, recOf, M(100), T0 + 1000);
ok('시장가 변형 즉시 보유, 지정가 변형 대기', S.pos.find((p) => p.v === 'A').state === 'open' && S.pos.find((p) => p.v === 'D').state === 'pending');
const eA = S.pos.find((p) => p.v === 'A').entry;
const p25 = eA * 0.975; // −2.5%
r3Step(S, recOf, M(p25), T0 + 5000);
ok('−2.5% → A(−2%) 손절, s_f3(−3%) 보유', S.done.some((p) => p.v === 'A' && p.lastKind === 'stop') && S.pos.some((p) => p.v === 's_f3' && p.state === 'open'));
const a = S.done.find((p) => p.v === 'A');
ok('손절 체결 손실은 호가 기준 (발동 −2%, 실제 −2% 이하 가능)', a.ret < -2);
ok('손절 → 무효화 기록', S.inv.A && S.inv.A['KRW-X'] === T0 + 5000);

console.log('3) 신호 무효화');
const rec2 = placeLab({ id: 'r2', code: 'KRW-X', name: 'X', src: 'patternB', t: T0 + 60000, signalPrice: p25, units: book(p25) });
r3Open(S, rec2, { pre15: 0.1, gapMs: 30000, crash: { flag: false }, c1: c1flat, now: T0 + 60000 });
ok('30초 뒤 재신호 → A는 재매수(기존 문제 재현), B는 무효화로 차단', S.pos.some((p) => p.v === 'A' && p.rid === 'r2') && !S.pos.some((p) => p.v === 'B' && p.rid === 'r2'));
ok('차단 사유 집계', S.skips.B && S.skips.B['손절로 무효화된 신호'] === 1);
const rec3 = placeLab({ id: 'r3', code: 'KRW-X', name: 'X', src: 'patternB', t: T0 + 40 * 60000, signalPrice: 100, units: book(100) });
r3Open(S, rec3, { pre15: 0.1, gapMs: 20 * 60000, crash: { flag: false }, c1: c1flat, now: T0 + 40 * 60000 });
ok('15분 이상 신호가 끊겼다 새로 켜짐 → B 재진입 허용', S.pos.some((p) => p.v === 'B' && p.rid === 'r3'));

console.log('4) G 유동적 손절');
({ S, rec } = setup());
S.lastSig['KRW-X'] = T0; // 매수 근거 유지
const ro = (id) => (id === rec.id ? rec : null);
r3Step(S, ro, M(100), T0 + 1000);
const eG = S.pos.find((p) => p.v === 's_g').entry;
S.pos.find((p) => p.v === 's_g').low30 = 95; // 진입 전 30분 지지선 95 (−3%보다 아래)
// −3%, 매수 체결 우세 (정상 눌림목) → 보유
const buyTicks = Array.from({ length: 20 }, (_, i) => [T0 + 50000 + i * 1000, 1e5, 1, eG * 0.97, 1000]);
r3Step(S, ro, M(eG * 0.97, book(eG * 0.97), buyTicks), T0 + 70000);
ok('−3%·매수세 유지·지지선 위 → G 보유, s_f2(A) 손절', S.pos.some((p) => p.v === 's_g' && p.state === 'open') && S.done.some((p) => p.v === 'A'));
// −3.5%, 강한 매도 체결 → 조기 청산
const sellTicks = Array.from({ length: 30 }, (_, i) => [T0 + 100000 + i * 1000, 1e5, -1, eG * 0.965, 1000]); // 지지선 위지만 매도 체결 압도
r3Step(S, ro, M(eG * 0.965, book(eG * 0.965), sellTicks), T0 + 131000);
ok('매도 압력 증가 → G 조기 청산(early)', S.done.some((p) => p.v === 's_g' && p.lastKind === 'early'));

({ S, rec } = setup());
const ro2 = (id) => (id === rec.id ? rec : null);
r3Step(S, ro2, M(100), T0 + 1000);
const eG2 = S.pos.find((p) => p.v === 's_g').entry;
const crashTicks = [[T0 + 50000, 1e5, -1, eG2, 1], [T0 + 58000, 1e5, -1, eG2 * 0.96, 1]];
r3Step(S, ro2, M(eG2 * 0.96, book(eG2 * 0.96), crashTicks), T0 + 59000);
ok('10초 안 −4% 순간 급락 → G 긴급 청산(손실률 무관)', S.done.some((p) => p.v === 's_g' && p.lastKind === 'emergency'));
ok('같은 급락에서 다른 변형도 급락 경험 기록', S.done.concat(S.pos).filter((p) => p.flash).length > 1);

({ S, rec } = setup());
const ro3 = (id) => (id === rec.id ? rec : null);
r3Step(S, ro3, M(100), T0 + 1000);
const e3 = S.pos.find((p) => p.v === 's_g').entry;
S.lastSig['KRW-X'] = T0;
r3Step(S, ro3, M(e3 * 0.949, book(e3 * 0.949), [[T0 + 20000, 1, 1, e3 * 0.949, 1]]), T0 + 30 * 60000);
ok('−5.1% → G 강제 손절', S.done.some((p) => p.v === 's_g' && p.lastKind === 'stop'));

console.log('5) 지정가 진입');
({ S, rec } = setup());
const ro4 = (id) => (id === rec.id ? rec : null);
feedTrades(rec, [[T0 + 3000, 0, -1, 100.005, 1e6]], T0 + 3000); // 중간가 101보다 낮은 매도 체결 → 관통 체결
feedTrades(rec, [], T0 + 63000);
r3Step(S, ro4, M(101), T0 + 63000);
const d = S.pos.find((p) => p.v === 'D');
ok('중간가 60초 지정가 체결 → D 보유, 진입가 100.01', d && d.state === 'open' && Math.abs(d.entry - 100.01) < 1e-9);

console.log('6) 급락 판정·요약');
const S2 = r3New();
const ticks = [[T0 - 500000, 1, 1, 100, 1], [T0 - 30000, 1, -1, 92, 1]];
ok('10분 고점 대비 −8% → 급락, 30분 제한 기록', crashCheck(S2, 'KRW-Y', ticks, 92, T0).flag && S2.crashUntil['KRW-Y'] === T0 + 30 * 60000);
ok('제한 시간 안 재확인 → 계속 제한', crashCheck(S2, 'KRW-Y', [], 99, T0 + 60000).flag);
ok('신호 간격 계산', r3NoteSignal(S2, 'KRW-Y', 1000) === Infinity && r3NoteSignal(S2, 'KRW-Y', 5000) === 4000);
({ S, rec } = setup());
const ro5 = (id) => (id === rec.id ? rec : null);
r3Step(S, ro5, M(100), T0 + 1000);
r3Step(S, ro5, M(S.pos[0].entry * 0.975), T0 + 5000);
const sm = summarizeR3(S, () => 100);
ok('요약: A 손절 1, 동일 위험 기준 금액 = 동일 금액 (−2%)', sm.A.stops === 1 && Math.abs(sm.A.risk.realized - sm.A.realized) < 1e-9);
ok('요약: −5% 고정은 동일 위험 기준에서 0.4배', sm.s_f5.avgDist === 5);
console.log(`\n결과: 통과 ${pass} · 실패 ${fail}`);
if (fail) process.exit(1);
