// 급등 전조 탐지 테스트 (가상 체결 — 실제 시세 아님)
const { PRE, features, detect, minuteBuckets, watchExcluded, SurgeTracker, captureStats } = await import('../js/precursor.js');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };
const T0 = Date.parse('2026-12-16T05:00:00Z'); // KST 14:00
const START = T0 - 40 * 60000;
function mk(fn) { // fn(minAgo) -> [value, buyShare, price] , minute 30..0
  const ticks = [];
  for (let k = 30; k >= 0; k--) { const [v, b, p] = fn(k); if (v > 0) { const ts = T0 - k * 60000 - 30000; ticks.push([ts, v * b, 1, p, 1]); ticks.push([ts + 1, v * (1 - b), -1, p, 1]); } }
  return { code: 'KRW-X', symbol: 'X', ticks, price: fn(0)[2], state: 'ACTIVE' };
}
const kst = (t) => Math.floor(((t + 9 * 3600000) % 86400000) / 60000);
// 1) 조용하다가 마지막 1분 거래대금 급증 + 매수 우위 + 5분 +1% → 일반 전조
let s = mk((k) => (k === 0 ? [8e6, 0.75, 101] : [2e5, 0.5, k <= 5 ? 100 : 100]));
let f = features(s, T0, START);
ok('기준선 = 6~30분 전 분당 평균', Math.abs(f.base - 2e5) < 1);
ok('1분 거래대금·매수 비율', Math.abs(f.v1 - 8e6) < 1 && Math.abs(f.buy1 - 0.75) < 1e-9);
ok('일반 전조 감지', detect(f, kst(T0)).some((h) => h.key === 'pre_gen'));
// 2) 이미 15분 저점 대비 +6% → 전조 아님, 추격으로 분류
s = mk((k) => (k === 0 ? [8e6, 0.75, 106] : [2e5, 0.5, k > 10 ? 100 : 104]));
const h2 = detect(features(s, T0, START), kst(T0));
ok('이미 급등한 뒤는 전조로 분류하지 않음', !h2.some((h) => h.kind === 'pre'));
ok('대신 추격(비교용)으로 기록', h2.some((h) => h.key === 'chase15'));
// 3) 매도 우위면 감지 안 함
s = mk((k) => (k === 0 ? [8e6, 0.3, 101] : [2e5, 0.5, 100]));
ok('매도 우위 급증은 제외', !detect(features(s, T0, START), kst(T0)).length);
// 4) 절대 금액 하한 (무거래 종목 소액 체결)
s = mk((k) => (k === 0 ? [1e6, 0.9, 101] : [0, 0, 100]));
ok('500만 원 미만 1분 거래는 무시', !detect(features(s, T0, START), kst(T0)).length);
// 5) 실행 직후 20분 미만은 판정 안 함 (기준선 없음)
ok('수집 20분 미만은 판정 안 함', features(s, T0, T0 - 5 * 60000) === null);
// 6) 오전 9시 구간은 별도 규칙
const T9 = Date.parse('2026-12-16T00:01:00Z'); // KST 09:01
const s9 = { ...mk((k) => (k <= 2 ? [5e6, 0.6, 100.2] : [1e5, 0.5, 100])), ticks: mk((k) => (k <= 2 ? [5e6, 0.6, 100.2] : [1e5, 0.5, 100])).ticks.map((t) => [t[0] - T0 + T9, t[1], t[2], t[3], t[4]]) };
const h9 = detect(features(s9, T9, T9 - 40 * 60000), kst(T9));
ok('09:01은 오전 9시 전용 규칙', h9.some((h) => h.key === 'pre_open9') && !h9.some((h) => h.key === 'pre_gen'));
// 7) 미래 체결은 쓰지 않음
const s7 = mk((k) => [2e5, 0.5, 100]); s7.ticks.push([T0 + 30000, 9e9, 1, 200, 1]);
ok('판정 시각 이후 체결은 무시 (미래 정보 없음)', minuteBuckets(s7.ticks, T0)[0].v < 1e6);
ok('스테이블코인·투자유의 감시 제외, 유동성은 제외 안 함', watchExcluded({ code: 'KRW-USDT' }) && watchExcluded({ code: 'KRW-A', warningFlag: true }) && !watchExcluded({ code: 'KRW-A', vol24: 1e8, state: 'ACTIVE' }));
// 8) 급등 사건·포착률
const tr = new SurgeTracker();
const base = Math.floor(T0 / 60000) * 60000;
for (let k = 0; k < 20; k++) tr.sample([{ code: 'KRW-A', name: 'A', price: k < 15 ? 100 : 100 + (k - 14) * 1.5 }], base + k * 60000);
ok('30분 저점 대비 +5% → 급등 사건 1건', tr.events.length === 1 && tr.events[0].rise >= 5);
const ev = tr.events[0];
const cs = captureStats(tr.events, [{ code: 'KRW-A', kind: 'pre', key: 'pre_gen', t: ev.onsetT - 60000 }], { 'KRW-A': ev.t + 120000 }, 0);
ok('상승 시작 전 전조 → 사전 포착', cs.preRate === 100 && cs.preLagMin === -1);
ok('정밀 분석이 사건 뒤면 미포착', cs.deepRate === 0);
console.log(`\n급등 전조 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
