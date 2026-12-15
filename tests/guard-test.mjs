// v1.3.0 손실 방지 판단 재현 테스트 (가상 데이터 — 실제 시세 아님)
import { phase, weakness, weakBlocks, marketBuySim, chaseWarnings, signalShock, exitAdvice, CANCEL_RULE } from '../js/guard.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? '통과' : '실패'} · ${name} ${extra}`); };

console.log('1) 국면 분류');
ok('거래 증가 + 가격 정체 → 급등 초기', phase({ change5m: 0.3, change15m: 0.8, change24: 2, vwapGapPct: 0.5, fromHigh15mPct: -0.2, rise15mPct: 1, volMulti: 2.2 }).key === 'early');
ok('5분 +1.8% → 급등 진행 중(경고)', phase({ change5m: 1.8, change15m: 1.9, change24: 3, vwapGapPct: 1, fromHigh15mPct: 0, rise15mPct: 2, volMulti: 3 }).level === 'warn');
ok('15분 +4% → 이미 급등(차단)', phase({ change5m: 0.5, change15m: 4, change24: 5, vwapGapPct: 2, fromHigh15mPct: -0.3, rise15mPct: 4.2, volMulti: 3 }).key === 'surged');
ok('24시간 +12% → 이미 급등', phase({ change5m: 0, change15m: 0.5, change24: 12, vwapGapPct: 1, fromHigh15mPct: 0, rise15mPct: 1, volMulti: 1 }).key === 'surged');
ok('15분 +4% 후 고점 대비 -2% → 급등 후 꺾임', phase({ change5m: -1, change15m: 2, change24: 5, vwapGapPct: 1, fromHigh15mPct: -2, rise15mPct: 4, volMulti: 2 }).key === 'fading');
ok('거래 증가 없음 → 일반', phase({ change5m: 0.1, change15m: 0.2, change24: 1, vwapGapPct: 0, fromHigh15mPct: 0, rise15mPct: 0.5, volMulti: 1 }).key === 'normal');

console.log('2) 매수세 약화 · 매도 압력');
const w0 = weakness({ buy10: 70, buy60: 65, accel: 1.2, vol3Ratio: 1.1, imbalance: 55, orderbookFresh: true });
ok('정상 흐름 → 약화 없음, 차단 아님', !w0.some((x) => x.hit) && !weakBlocks(w0));
const w1 = weakness({ buy10: 30, buy60: 60, accel: 1, vol3Ratio: 1, imbalance: 50, orderbookFresh: true });
ok('매수세 약화 1개만 → 차단 아님(경고)', w1.filter((x) => x.hit).length === 1 && !weakBlocks(w1));
const w2 = weakness({ buy10: 30, buy60: 60, accel: 0.2, vol3Ratio: 1, imbalance: 50, orderbookFresh: true });
ok('약화 2개 → 진입 차단', weakBlocks(w2));
const w3 = weakness({ buy10: 60, buy60: 60, accel: 1, vol3Ratio: 1, imbalance: 25, orderbookFresh: true });
ok('호가 매도 압력(매수 비중 25%) 단독 → 진입 차단', weakBlocks(w3));
const w4 = weakness({ buy10: null, buy60: null, accel: null, vol3Ratio: null, imbalance: null, orderbookFresh: false });
ok('데이터 없음은 약화로 판정하지 않음(별도 시세 점검에서 처리)', !weakBlocks(w4));

console.log('3) 시장가 매수 시뮬레이션');
const units = [{ ap: 100, as: 100, bp: 99.9, bs: 100 }, { ap: 100.5, as: 100, bp: 99.8, bs: 100 }, { ap: 101, as: 1000, bp: 99.7, bs: 100 }];
const sim1 = marketBuySim(units, 5000);
ok('1호가로 충분 → 슬리피지 0', sim1.levels === 1 && Math.abs(sim1.slipPct) < 1e-9 && sim1.enough);
const sim2 = marketBuySim(units, 30000);
ok('3호가까지 소진 → 평균가 상승', sim2.levels === 3 && sim2.avgPrice > 100 && sim2.slipPct > 0, `평균 ${sim2.avgPrice.toFixed(3)} · +${sim2.slipPct.toFixed(3)}%`);
const sim3 = marketBuySim(units, 1e9);
ok('호가 부족 → enough=false', !sim3.enough && sim3.unfilled > 0);
const cw = chaseWarnings({ price: 101, entryHigh: 100.2, sim: sim2, phaseKey: 'surging', tp1: 101.5, stop: 98 });
ok('범위 위 + 급등 진행 + 손익비 역전 경고', cw.some((x) => x.includes('범위 상단')) && cw.some((x) => x.includes('급등 진행')) && cw.some((x) => x.includes('역전')), `${cw.length}건`);

console.log('4) 신호 후 급변 취소');
const t0 = 1e12;
ok('2분 뒤 +1.2% → 취소', !!signalShock({ t: t0, price: 100 }, 101.2, t0 + 120000));
ok('2분 뒤 -1.3% → 취소', !!signalShock({ t: t0, price: 100 }, 98.7, t0 + 120000));
ok('2분 뒤 +0.6% → 유지', !signalShock({ t: t0, price: 100 }, 100.6, t0 + 120000));
ok('4분 뒤 +2% → 창 밖(판단 안 함)', !signalShock({ t: t0, price: 100 }, 102, t0 + CANCEL_RULE.windowMs + 1000));

console.log('5) 보유 종목 매도 검토');
const weakHit = weakness({ buy10: 30, buy60: 60, accel: 0.2, vol3Ratio: 1, imbalance: 50, orderbookFresh: true });
const adv = exitAdvice({ avgPrice: 100, high: 103, stop: 98 }, { price: 101, vwap: 101.5, ma20: 101.3, ma20Prev: 101.6, weak: weakHit, phase: 'fading' });
ok('추세 악화·매수세 약화·수익 반납·꺾임 모두 감지', ['trend', 'flow', 'giveback', 'fade'].every((k) => adv.some((x) => x.key === k)), adv.map((x) => x.key).join(','));
const adv2 = exitAdvice({ avgPrice: 100, high: 100.5, stop: 98 }, { price: 98.2, vwap: 97, ma20: 97, ma20Prev: 96.9, weak: w0, phase: 'normal' });
ok('손절가 0.3% 이내 경고', adv2.some((x) => x.key === 'nearStop'));
const adv3 = exitAdvice({ avgPrice: 100, high: 101, stop: 98 }, { price: 100.8, vwap: 100, ma20: 100.2, ma20Prev: 100.1, weak: w0, phase: 'normal' });
ok('정상 보유 → 알림 없음', adv3.length === 0);

console.log(`\n손실 방지 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
