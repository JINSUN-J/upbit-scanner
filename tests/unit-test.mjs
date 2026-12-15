// 테스트용 가상 데이터로 계산 로직 검증 (앱 배포물 아님)
import { DEFAULT_SETTINGS } from '../js/config.js';
import { Account, evaluateRisk } from '../js/trading.js';
import { sma, rsi } from '../js/indicators.js';
import { prepare, STRATEGIES, metrics } from '../js/lab.js';
const s = { ...DEFAULT_SETTINGS, paperCapital: 500000 }; // 테스트는 큰 금액을 쓰므로 모의 원금을 50만 원으로 둠
let ok = 0, fail = 0;
const eq = (name, a, b, tol = 0.5) => { if (Math.abs(a - b) <= tol) ok++; else { fail++; console.log('FAIL', name, a, b); } };

// 1) 매수·매도 손익: 200,000원 매수 → +3% 매도
const acc = new Account('t1', s);
acc.buy({ code: 'KRW-T', name: 'T', price: 1000, amount: 200000 }, s);
// 매수 체결가 1000.5, 수수료 100 → 원가 200,100
eq('cost', acc.positions['KRW-T'].costBasis, 200100);
const pnl = acc.sell('KRW-T', 1030, 1, 'tp', 'tp2', s);
// 수량 199.9000.. × 1029.485 = 205,794.x, 수수료 102.9 → 순 205,691.x - 200,100 = 5,591.x
const qty = 200000 / 1000.5, gross = qty * 1030 * (1 - 0.0005), expPnl = gross - gross * 0.0005 - 200100;
eq('pnl +3%', pnl, expPnl, 0.01);
eq('cash', acc.cash, 500000 - 200100 + gross - gross * 0.0005, 0.01);
console.log('  +3% 익절 순손익(200,000원):', Math.round(pnl), '원');

// 2) 물타기 금지
const a2 = new Account('t2', s);
a2.buy({ code: 'KRW-T', name: 'T', price: 1000, amount: 100000 }, s);
let blocked = false; try { a2.buy({ code: 'KRW-T', name: 'T', price: 950, amount: 50000 }, s); } catch (e) { blocked = /물타기/.test(e.message); }
eq('no averaging down', blocked ? 1 : 0, 1);

// 3) 일일 손실 단계: 원금 500,000 기준 -2% / -3% / -5%
const a3 = new Account('t3', s);
a3.buy({ code: 'KRW-T', name: 'T', price: 1000, amount: 200000 }, s);
let r = evaluateRisk(a3, { 'KRW-T': 1000 }, s);   // 시작
const startEq = a3.day.startEquity;
r = evaluateRisk(a3, { 'KRW-T': 949 }, s);        // 약 -10,300원 → -2.06%
eq('reduce level', r.level === 'reduce' ? 1 : 0, 1); eq('size mult', r.sizeMultiplier, 0.5, 0.001);
r = evaluateRisk(a3, { 'KRW-T': 924 }, s);        // 약 -15,300원 → -3.06%
eq('halt', r.halted ? 1 : 0, 1); eq('halt liquidate', r.events.some((e) => e.key === 'halt' && e.liquidate) ? 1 : 0, 1);
console.log('  -3% 도달 손익률:', r.pct.toFixed(2) + '%', '| 시작 평가', Math.round(startEq));

// 4) 수익 보호: 최고 +5% 후 +3%로 하락 → 종료
const a4 = new Account('t4', s);
a4.buy({ code: 'KRW-T', name: 'T', price: 1000, amount: 400000 }, s);
evaluateRisk(a4, { 'KRW-T': 1000 }, s);
r = evaluateRisk(a4, { 'KRW-T': 1066 }, s);       // ≈ +5%
console.log('  최고 손익률:', r.peakPct.toFixed(2) + '%');
r = evaluateRisk(a4, { 'KRW-T': 1030 }, s); console.log('  하락 후 손익률:', r.pct.toFixed(2)+'%');
eq('profit tier 5→3', r.halted && /\+5%/.test(r.haltReason) ? 1 : 0, 1);

// 5) 연속 3회 손절 → 종료
const a5 = new Account('t5', s);
evaluateRisk(a5, {}, s);
for (let i = 0; i < 3; i++) { a5.buy({ code: 'KRW-X' + i, name: 'X', price: 100, amount: 20000 }, s); a5.sell('KRW-X' + i, 98, 1, 'sl', 'stop', s); }
r = evaluateRisk(a5, {}, s);
eq('3 stop streak', r.halted && /연속 3회/.test(r.haltReason) ? 1 : 0, 1);

// 6) 지표: SMA, RSI(단조 상승 → 100)
eq('sma', sma([1, 2, 3, 4, 5], 5)[4], 3, 1e-9);
eq('rsi up', rsi(Array.from({ length: 30 }, (_, i) => i + 1), 14)[29], 100, 1e-9);

// 7) 미래 데이터 미참조 검증: 마지막 봉 이후 데이터를 바꿔도 i 시점 신호가 같아야 함
const rnd = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(7);
let p = 100; const cs = [];
for (let i = 0; i < 600; i++) { const o = p; p = p * (1 + (rnd() - 0.48) * 0.01); const h = Math.max(o, p) * (1 + rnd() * 0.003), l = Math.min(o, p) * (1 - rnd() * 0.003); cs.push({ t: i * 60000, o, h, l, c: p, v: 100 + rnd() * 300 * (i % 37 === 0 ? 5 : 1), q: 0 }); }
const D1 = prepare(cs, cs);
const cs2 = cs.map((c, i) => (i > 400 ? { ...c, c: c.c * 1.5, h: c.h * 1.5, v: c.v * 10 } : c));
const D2 = prepare(cs2, cs2);
let diff = 0;
for (const [k, st] of Object.entries(STRATEGIES)) { if (!st.signal) continue; for (let i = 140; i <= 400; i++) if (!!st.signal(i, D1) !== !!st.signal(i, D2)) diff++; }
eq('no lookahead', diff, 0, 0);
console.log(`\n결과: 통과 ${ok} · 실패 ${fail}`);
