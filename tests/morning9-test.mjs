// MORNING 9 패턴 분류·진입 규칙 재현 테스트 (가상 1분봉 — 실제 시세 아님)
globalThis.localStorage = (() => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; })();
const { analyzeMorning, simulateFrom, ruleStats, addCases, loadCases, summarize } = await import('../js/morning9.js');
const { DEFAULT_SETTINGS } = await import('../js/config.js');
const s = { ...DEFAULT_SETTINGS };
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };

// KST 날짜의 h:m 1분봉 생성. path(min) → 가격, volume(min) → 거래량
const DAY = Date.parse('2026-12-14T00:00:00+09:00');
function day(path, vol = () => 100) {
  const bars = [];
  for (let m = 7 * 60 + 30; m <= 10 * 60 + 40; m++) {
    const p = path(m), p0 = path(m - 1);
    bars.push({ t: DAY + m * 60000, o: p0, h: Math.max(p, p0) * 1.0005, l: Math.min(p, p0) * 0.9995, c: p, v: vol(m) });
  }
  return bars;
}
const M = (h, m) => h * 60 + m;
const lerp = (a, b, x) => a + (b - a) * Math.max(0, Math.min(1, x));
const surge = (m) => (m >= M(8, 55) && m <= M(9, 10) ? 500 : 100);

// 2차 상승: 9:00~9:08 +4%, 9:20까지 102로 눌림(50%), 9:35 105 돌파
const second = (m) => m < M(9, 0) ? 100 : m < M(9, 8) ? lerp(100, 104, (m - M(9, 0)) / 8) : m < M(9, 20) ? lerp(104, 102, (m - M(9, 8)) / 12) : m < M(9, 40) ? lerp(102, 106, (m - M(9, 20)) / 20) : 106;
const r1 = analyzeMorning(day(second, surge), s);
ok('2차 상승 분류', r1.pattern === 'second_leg', `${r1.pattern} · 첫 상승 ${r1.rise1.toFixed(2)}% · 눌림 ${(r1.retr * 100).toFixed(0)}%`);
ok('9시 전후 거래량 급증 감지', r1.volSurge && r1.volMult >= 3);
const t2 = r1.trades.find((t) => t.rule === 'second');
ok('2차 돌파 진입은 첫 고점 돌파 이후 (미래 정보 미사용)', t2 && t2.entryAt > DAY + M(9, 20) * 60000, t2 && new Date(t2.entryAt + 9 * 3600000).toISOString().slice(11, 16));
ok('첫 상승 추격 진입도 기록', r1.trades.some((t) => t.rule === 'chase'));

// 첫 상승 후 급락: +4% 후 99로 (125% 되돌림), 고점 회복 없음
const dump = (m) => m < M(9, 0) ? 100 : m < M(9, 6) ? lerp(100, 104, (m - M(9, 0)) / 6) : m < M(9, 30) ? lerp(104, 99, (m - M(9, 6)) / 24) : 99;
const r2 = analyzeMorning(day(dump, surge), s);
ok('첫 상승 후 급락 분류', r2.pattern === 'spike_dump', r2.pattern);
const chase2 = r2.trades.find((t) => t.rule === 'chase');
ok('급락형에서 첫 상승 추격은 손절 (실패 사례 기록)', chase2 && chase2.ret < 0 && chase2.exitKind === 'stop', chase2 && `${chase2.ret.toFixed(2)}% ${chase2.exitKind}`);
ok('급락형은 2차 돌파 진입 없음', !r2.trades.some((t) => t.rule === 'second'));

// 고점 횡보: +4% 후 103.4~104 사이 횡보, 9:40 돌파
const range = (m) => m < M(9, 0) ? 100 : m < M(9, 6) ? lerp(100, 104, (m - M(9, 0)) / 6) : m < M(9, 38) ? 103.6 + 0.2 * Math.sin(m) : m < M(9, 50) ? lerp(103.8, 106, (m - M(9, 38)) / 12) : 106;
const r3 = analyzeMorning(day(range), s);
ok('고점 횡보 분류', r3.pattern === 'top_range' || r3.pattern === 'second_leg', r3.pattern);
ok('고점 횡보 돌파 진입', r3.trades.some((t) => t.rule === 'range'));

// 지연 상승: 9:15까지 정체, 9:30부터 +3%, 거래량 증가
const delayed = (m) => m < M(9, 30) ? 100 : m < M(9, 50) ? lerp(100, 103, (m - M(9, 30)) / 20) : 103;
const r4 = analyzeMorning(day(delayed, (m) => (m >= M(9, 30) ? 300 : 100)), s);
ok('지연 상승 분류', r4.pattern === 'delayed', r4.pattern);
ok('지연 상승 진입 (첫 상승 추격 없음)', r4.trades.some((t) => t.rule === 'delayed') && !r4.trades.some((t) => t.rule === 'chase'));

// 무반응
const r5 = analyzeMorning(day(() => 100), s);
ok('무반응 분류 · 진입 없음', r5.pattern === 'none' && r5.trades.length === 0);
ok('데이터 부족은 분석하지 않음', analyzeMorning(day(second).slice(100), s).ok === false);

console.log('체결 시뮬레이션');
const flat = Array.from({ length: 10 }, (_, i) => ({ t: DAY + M(9, 30 + i) * 60000, o: 100, h: 100.1, l: 99.9, c: 100, v: 1 }));
const both = [...flat.slice(0, 1), { t: DAY + M(9, 31) * 60000, o: 100, h: 106, l: 97, c: 100, v: 1 }];
const sb = simulateFrom(both, 0, s);
ok('같은 봉에서 손절·익절 모두 닿으면 손절 우선', sb.exitKind === 'stop' && sb.ret < -2, `${sb.ret.toFixed(3)}%`);
const tm = simulateFrom(flat.concat([{ t: DAY + M(10, 30) * 60000, o: 100, h: 100, l: 100, c: 100, v: 1 }]), 0, s);
ok('가격 변화 없으면 비용만큼 손실 (수수료·슬리피지 반영)', tm.exitKind === 'time' && tm.ret < 0 && tm.ret > -0.3, `${tm.ret.toFixed(3)}%`);

console.log('통계·기록');
const st = ruleStats([1, -2, -2, -2, 3]);
ok('연속 손실·최대 낙폭', st.maxLossStreak === 3 && Math.abs(st.mdd - -6) < 1e-9 && st.n === 5);
const before = loadCases().length;
addCases([{ id: 'd|KRW-A', market: 'KRW-A', ...r1 }, { id: 'd|KRW-A', market: 'KRW-A', ...r1 }, { id: 'd|KRW-B', market: 'KRW-B', ...r2 }]);
ok('같은 날·같은 종목은 1건만 기록', loadCases().length === before + 2);
const sm = summarize(loadCases());
ok('규칙별 요약에 실패 포함', sm.rules.chase.n === 2 && sm.rules.chase.winRate < 100, `추격 ${sm.rules.chase.n}건 승률 ${sm.rules.chase.winRate.toFixed(0)}%`);

console.log(`\nMORNING 9 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
