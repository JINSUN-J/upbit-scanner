// 추가 연구 전략 3종 판정 테스트 (가상 분봉 — 실제 시세 아님)
const { detectPatterns, barsFromTicks, barsFromCandles } = await import('../js/precursor.js');
const { marketSellSim, roundTrip } = await import('../js/guard.js');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };
const bar = (v, b, o, h, l, c) => ({ v, buy: v * b, o, h, l, c });
const flat = (n, v = 5e5, p = 100) => Array.from({ length: n }, () => bar(v, 0.5, p, p * 1.001, p * 0.999, p));
// 1) 매집: 거래 3구간 증가·매수 우위·가격 거의 그대로
let B = [...flat(16, 5e5), ...flat(5, 1e6), ...Array.from({ length: 5 }, () => bar(2e6, 0.65, 100, 100.3, 99.9, 100.2)), ...Array.from({ length: 5 }, () => bar(4e6, 0.7, 100.2, 100.6, 100.1, 100.5))];
ok('매집 추정형 감지', detectPatterns(B).some((h) => h.key === 'pat_accum'));
B[30] = bar(4e6, 0.7, 100.2, 104, 100.1, 103.5);
ok('가격이 이미 크게 움직이면 매집 아님', !detectPatterns(B).some((h) => h.key === 'pat_accum'));
// 2) 계단식: 상승 → 0.8% 눌림 → 재상승 → 눌림 → 지금 새 고점
const steps = [100, 100.5, 101, 101.5, 102, 101.3, 101.2, 101.8, 102.4, 103, 102.2, 102.1, 102.8, 103.5, 104];
B = [...flat(16, 5e5, 100), ...steps.map((p, i) => bar(i === 14 ? 6e6 : 1e6, 0.6, p - 0.2, p + 0.05, p - 0.25, p))];
ok('계단식 상승형 감지', detectPatterns(B).some((h) => h.key === 'pat_stair'));
// 3) 2차 상승: 첫 급등 +8% → 50% 되돌림(매도 많음) → 매도 감소·매수 재유입 반등
B = [...flat(10, 5e5, 100)];
for (let i = 0; i < 6; i++) B.push(bar(5e6, 0.8, 100 + i * 1.3, 101.4 + i * 1.3, 100 + i * 1.3, 101.3 + i * 1.3)); // → 107.8
for (let i = 0; i < 8; i++) B.push(bar(4e6, 0.2, 107.8 - i * 0.5, 107.9 - i * 0.5, 107.2 - i * 0.5, 107.3 - i * 0.5)); // → ~104
for (let i = 0; i < 5; i++) B.push(bar(6e5, 0.5, 104, 104.2, 103.9, 104));
B.push(bar(3e6, 0.8, 104, 105.3, 104, 105.2), bar(3e6, 0.8, 105.2, 105.8, 105.1, 105.7));
ok('2차 상승형 감지', B.length === 31 && detectPatterns(B).some((h) => h.key === 'pat_second'), String(B.length));
// 4) 체결 → 분봉 변환
const T = 1797300000000;
const ticks = [[T - 90000, 1000, 1, 100, 1], [T - 30000, 2000, -1, 101, 1], [T - 20000, 500, 1, 102, 1]];
const bt = barsFromTicks(ticks, T, 102);
ok('체결 → 분봉 (최근 봉 고가·저가·매수)', bt && bt[30].h === 102 && bt[30].l === 101 && bt[30].buy === 500 && bt[29].c === 100);
const C = Array.from({ length: 40 }, (_, k) => ({ t: T + k * 60000, o: 100, h: 101, l: 99, c: k % 2 ? 100.8 : 99.5, q: 1e6 }));
const bc = barsFromCandles(C, 35);
ok('1분봉 → 분봉 (매수 근사 70/30)', bc.length === 31 && (bc[30].buy === 7e5 || bc[30].buy === 3e5));
// 5) 매도 호가 소진·왕복 비용
const book = [{ ap: 101, as: 10, bp: 100, bs: 5 }, { ap: 102, as: 10, bp: 99, bs: 2 }];
const ss = marketSellSim(book, 10);
ok('매수 호가 잔량 부족 → 남은 수량 표시', !ss.enough && Math.abs(ss.unfilledQty - 3) < 1e-9);
ok('왕복 비용 = 스프레드·호가 소진·수수료', Math.abs(roundTrip(book, 300, 0.05).costPct - (1 / 100.5 * 100 + 0.1)) < 1e-6);
console.log(`\n추가 전략 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
