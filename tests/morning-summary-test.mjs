// 오전 9시 시장 분석 요약 테스트 (가상 스냅숏 — 실제 시세 아님)
globalThis.localStorage = (() => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; })();
const { summarizeLive, summarizeM9 } = await import('../runner/morning_summary.mjs');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };
const rows = [];
for (const [hm, a, b] of [['08:58', 100, 10], ['08:59', 100, 10], ['09:05', 110, 10], ['09:30', 104, 9], ['10:00', 103, 9.5]]) {
  rows.push({ hm, code: 'KRW-A', price: a, trades: 1, buyKRW: 5, sellKRW: 5, deep: hm >= '09:30', feedOk: true });
  rows.push({ hm, code: 'KRW-BTC', price: b, trades: 1, buyKRW: 1, sellKRW: 1, deep: true, feedOk: hm !== '09:30' });
}
const s = summarizeLive(rows);
ok('9시 직전 가격 기준 10시 등락', Math.abs(s.topRise.find((x) => x.code === 'KRW-A').chg - 3) < 1e-9);
ok('9~10시 최고 상승과 시각', Math.abs(s.topRise[0].maxRise - 10) < 1e-9 && s.topRise[0].maxHm === '09:05');
ok('최고점 뒤에 정밀 분석 → 놓침', s.topRise[0].caught === false && s.surgeCount === 1 && s.caughtCount === 0);
ok('상승·하락 종목 수, BTC', s.up === 1 && s.down === 1 && Math.abs(s.btc + 5) < 1e-9);
ok('연결 끊김 분 집계', s.gapMinutes === 1);
ok('기록 없으면 숫자 대신 기록 부족', summarizeLive([]).ok === false);
ok('9시 전 가격 없으면 제외', summarizeLive([{ hm: '09:10', code: 'X', price: 1 }]).ok === false);
const m = summarizeM9([{ day: '2026-12-16', ok: true, pattern: 'spike_dump', trades: [{ rule: 'chase', ret: -2.1 }] }, { day: '2026-12-15', ok: true, market: 'B', pattern: 'none', trades: [] }], '2026-12-16');
ok('MORNING 9 오늘 사례만 오늘 집계', m.today.n === 1 && m.today.rules.chase.n === 1 && m.past.cases === 2);
console.log(`\n오전 분석 요약 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
