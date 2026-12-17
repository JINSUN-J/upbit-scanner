// 5차 AI 자율투자 실행 모듈 검증 (테스트용 가상 데이터 — 실제 시세 아님)
import { DEFAULT_SETTINGS } from '../js/config.js';
import { Account } from '../js/trading.js';
import { AIF, aifNew, aifOrder, aifStep } from '../js/aifund.js';
let ok = 0, fail = 0; const t = (n, c) => { if (c) ok++; else { fail++; console.log('FAIL', n); } };
const s = { ...DEFAULT_SETTINGS, paperCapital: 500000 };
const now0 = 1_800_000_000_000; let now = now0;
const M = {}; const mk = (c) => M[c] || null;
const book = (p, sz = 1e9) => [{ ap: p * 1.001, as: sz, bp: p * 0.999, bs: sz }, { ap: p * 1.002, as: sz, bp: p * 0.998, bs: sz }];
const setM = (c, p, opt = {}) => { M[c] = { price: p, tickTs: opt.tickTs ?? now, units: opt.units === null ? null : (opt.units || book(p)), obTs: opt.obTs ?? now, name: c }; };
const acc = new Account('aiTest', s); acc.reset(s); const S = aifNew();
setM('KRW-A', 1000);
let r = aifOrder(S, acc, { id: 'o1', t: now, action: 'buy', code: 'KRW-A', krw: 100000, stop: 960, trailPct: 3, reason: 't' }, mk, s, now);
t('정상 매수', r.ok && acc.positions['KRW-A'] && Math.abs(r.px - 1001) < 1e-6);
r = aifOrder(S, acc, { id: 'o1', t: now, action: 'buy', code: 'KRW-B', krw: 10000, stop: 1 }, mk, s, now); t('중복 요청 차단', !r.ok && /중복/.test(r.msg));
r = aifOrder(S, acc, { id: 'o2', t: now - 16 * 60000, action: 'buy', code: 'KRW-A', krw: 10000, stop: 900 }, mk, s, now); t('오래된 요청 차단', !r.ok && /오래된/.test(r.msg));
r = aifOrder(S, acc, { id: 'o3', t: now, action: 'buy', code: 'KRW-A', krw: 10000, stop: 900 }, mk, s, now); t('물타기 차단', !r.ok && /물타기/.test(r.msg));
setM('KRW-C', 500, { tickTs: now - 70000 }); r = aifOrder(S, acc, { id: 'o4', t: now, action: 'buy', code: 'KRW-C', krw: 10000, stop: 480 }, mk, s, now); t('오래된 시세 매수 차단', !r.ok && /오래됨/.test(r.msg));
setM('KRW-D', 500, { units: null }); r = aifOrder(S, acc, { id: 'o5', t: now, action: 'buy', code: 'KRW-D', krw: 10000, stop: 480 }, mk, s, now); t('호가 없음 매수 차단', !r.ok && /호가/.test(r.msg));
setM('KRW-E', 100); r = aifOrder(S, acc, { id: 'o6', t: now, action: 'buy', code: 'KRW-E', krw: 180000, stop: 99 }, mk, s, now); t('종목당 35% 초과 차단', !r.ok && /35%/.test(r.msg));
r = aifOrder(S, acc, { id: 'o7', t: now, action: 'buy', code: 'KRW-E', krw: 150000, stop: 90 }, mk, s, now); t('1회 위험 1.5% 초과 차단', !r.ok && /1.5%/.test(r.msg));
r = aifOrder(S, acc, { id: 'o8', t: now, action: 'buy', code: 'KRW-E', krw: 50000 }, mk, s, now); t('손절가 없는 매수 차단', !r.ok && /손절/.test(r.msg));
r = aifOrder(S, acc, { id: 'o9', t: now, action: 'protect', code: 'KRW-A', stop: 950 }, mk, s, now); t('손절 하향 차단', !r.ok && /하향/.test(r.msg));
r = aifOrder(S, acc, { id: 'o10', t: now, action: 'protect', code: 'KRW-A', trailPct: 5 }, mk, s, now); t('보호 폭 확대 차단', !r.ok && /확대/.test(r.msg));
r = aifOrder(S, acc, { id: 'o11', t: now, action: 'protect', code: 'KRW-A', stop: 970, trailPct: 2 }, mk, s, now); t('보호선 강화 허용', r.ok && S.prot['KRW-A'].stop === 970 && S.prot['KRW-A'].trailPct === 2);
// 수익 보호: 1100까지 올랐다가 1077 아래 → 청산
now += 60000; setM('KRW-A', 1100); aifStep(S, acc, mk, s, now); t('고점 갱신', S.prot['KRW-A'].peak === 1100);
now += 60000; setM('KRW-A', 1077); let out = aifStep(S, acc, mk, s, now); t('수익 보호 실시간 청산', out.length === 1 && !acc.positions['KRW-A'] && out[0].pnl > 0);
// 손절 + 재매수 금지
setM('KRW-F', 1000); aifOrder(S, acc, { id: 'o12', t: now, action: 'buy', code: 'KRW-F', krw: 50000, stop: 970 }, mk, s, now);
now += 60000; setM('KRW-F', 965); out = aifStep(S, acc, mk, s, now); t('손절 실시간 청산', out.length === 1 && out[0].pnl < 0 && !acc.positions['KRW-F']);
setM('KRW-F', 990); r = aifOrder(S, acc, { id: 'o13', t: now, action: 'buy', code: 'KRW-F', krw: 30000, stop: 960 }, mk, s, now); t('손실 후 2시간 재매수 금지', !r.ok && /재매수/.test(r.msg));
// 오래된 시세로는 손절 판정하지 않음
setM('KRW-G', 1000); aifOrder(S, acc, { id: 'o14', t: now, action: 'buy', code: 'KRW-G', krw: 50000, stop: 970 }, mk, s, now);
setM('KRW-G', 900, { tickTs: now - 120000 }); out = aifStep(S, acc, mk, s, now); t('오래된 가격으로 청산 안 함', !!acc.positions['KRW-G']);
// 일일 손실 −3%: 큰 하락 → 전량 정리 + 매수 금지
setM('KRW-H', 1000); aifOrder(S, acc, { id: 'o15', t: now, action: 'buy', code: 'KRW-H', krw: 170000, stop: 958 }, mk, s, now);
setM('KRW-G', 1000); setM('KRW-H', 912, { tickTs: now }); M['KRW-H'].price = 912; S.prot['KRW-H'].stop = 900; // 손절선보다 먼저 일일 한도 도달 시나리오
out = aifStep(S, acc, mk, s, now); const halted = Object.keys(S.dayHalt).length === 1;
t('일일 −3% 도달 → 전량 정리', halted && Object.keys(acc.positions).length === 0);
setM('KRW-I', 100); r = aifOrder(S, acc, { id: 'o16', t: now, action: 'buy', code: 'KRW-I', krw: 10000, stop: 97 }, mk, s, now); t('한도 도달 후 매수 금지', !r.ok && /한도/.test(r.msg));
t('실제 계좌와 분리(simulated)', acc.simulated === true);
console.log(`\nAI 자율투자 실행 모듈 테스트: 통과 ${ok} · 실패 ${fail}`); process.exit(fail ? 1 : 0);
