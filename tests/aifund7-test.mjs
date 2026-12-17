// 7차 추가 기능(지정가 매수·목표가 분할 매도·합산 위험) 검증 — 테스트용 가상 데이터
import { DEFAULT_SETTINGS } from '../js/config.js';
import { Account } from '../js/trading.js';
import { aifNew, aifOrder, aifStep } from '../js/aifund.js';
let ok = 0, fail = 0; const t = (n, c) => { if (c) ok++; else { fail++; console.log('FAIL', n); } };
const s = { ...DEFAULT_SETTINGS, paperCapital: 500000 }; let now = 1_800_000_000_000;
const M = {}; const mk = (c) => M[c] || null;
const book = (p) => [{ ap: p * 1.001, as: 1e9, bp: p * 0.999, bs: 1e9 }, { ap: p * 1.002, as: 1e9, bp: p * 0.998, bs: 1e9 }];
const setM = (c, p) => { M[c] = { price: p, tickTs: now, units: book(p), obTs: now, name: c }; };
const opt = { portfolioRisk: true };
const acc = new Account('ai7Test', s); acc.reset(s); const S = aifNew();
setM('KRW-A', 1000);
let r = aifOrder(S, acc, { id: 'l1', t: now, action: 'buy', code: 'KRW-A', krw: 100000, limit: 980, stop: 950, expireMin: 30 }, mk, s, now, opt);
t('지정가 대기 등록', r.ok && S.pend.length === 1 && !acc.positions['KRW-A']);
now += 60000; setM('KRW-A', 990); aifStep(S, acc, mk, s, now, opt); t('지정가 위면 미체결', S.pend.length === 1);
now += 60000; setM('KRW-A', 975); aifStep(S, acc, mk, s, now, opt); t('지정가 이하 도달 시 체결', !!acc.positions['KRW-A'] && S.pend.length === 0 && acc.positions['KRW-A'].avgPrice <= 980);
r = aifOrder(S, acc, { id: 'p1', t: now, action: 'protect', code: 'KRW-A', tp: 1050, tpRatio: 0.5 }, mk, s, now, opt); t('목표가 설정', r.ok);
const q0 = acc.positions['KRW-A'].qty; now += 60000; setM('KRW-A', 1055); aifStep(S, acc, mk, s, now, opt);
t('목표가 50% 분할 매도', acc.positions['KRW-A'] && Math.abs(acc.positions['KRW-A'].qty - q0 / 2) / q0 < 0.01);
setM('KRW-B', 500); r = aifOrder(S, acc, { id: 'l2', t: now, action: 'buy', code: 'KRW-B', krw: 30000, limit: 480, stop: 470, expireMin: 5 }, mk, s, now, opt);
now += 6 * 60000; setM('KRW-B', 500); aifStep(S, acc, mk, s, now, opt); t('지정가 만료 취소', !S.pend.some((x) => x.code === 'KRW-B'));
// 합산 위험: 큰 손절 폭 여러 개 → 남은 허용 범위 초과 차단
for (const [i, c] of ['KRW-C', 'KRW-D', 'KRW-E'].entries()) { setM(c, 100); aifOrder(S, acc, { id: 'r' + i, t: now, action: 'buy', code: c, krw: 70000, stop: 90.5 }, mk, s, now, opt); }
const n = Object.keys(acc.positions).length;
t('합산 위험 초과 시 일부 차단', n < 4 && S.results.some((x) => /합산/.test(x.msg)));
console.log(`\n7차 추가 기능 테스트: 통과 ${ok} · 실패 ${fail}`); process.exit(fail ? 1 : 0);
