// v1.7.0 FIRST WAVE 판정 재현 테스트 (가상 데이터 — 실제 시세 아님)
import { FW, fwNew, fwIngest, fwSignal, fwStartNow, fwEarlySignal, fwPrepared, fwExit } from '../js/firstwave.js';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };
const M = 60000, T0 = 1_800_000_000_000 - (1_800_000_000_000 % M);
// 분마다 체결 2건 (시가·종가), 분당 거래대금 q
function mkTicks({ minutes = 31, base = 100, q = 2e6, start = null, conf = null }) {
  const ticks = [];
  for (let k = 0; k < minutes; k++) { const t = T0 + k * M; const p = base * (1 + (k % 3 === 0 ? 0.002 : 0)); ticks.push([t + 1000, q / 2, 1, base, 1], [t + 50000, q / 2, -1, p, 1]); }
  let t = T0 + minutes * M;
  if (start) { ticks.push([t + 1000, start.q / 2, 1, base, 1], [t + 50000, start.q / 2, 1, start.c, 1]); t += M; }
  if (conf) { ticks.push([t + 1000, 1e6, 1, conf.o, 1], [t + 30000, 1e6, 1, conf.h, 1], [t + 50000, 1e6, 1, conf.c, 1]); t += M; }
  return { ticks, tEnd: t };
}
console.log('1) 준비 → 시작 → 확인');
let S = fwNew(); S.warmFrom = T0;
let { ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 1e7 }, conf: { o: 100.8, h: 101.2, c: 101.0 } });
fwIngest(S, 'KRW-X', ticks);
let sig = fwSignal(S, 'KRW-X', tEnd + 2000);
ok('확인 봉 통과 → 진입 신호', sig && sig.ok, JSON.stringify(sig && { st: sig.stage, r: sig.f.range.toFixed(2), sr: sig.f.startRet.toFixed(2), sv: sig.f.startVol.toFixed(1) }));
// 미래 정보 없음: 현재 진행 중인 분의 체결은 판정에 영향 없음
fwIngest(S, 'KRW-X', [[tEnd + 1500, 9e9, -1, 50, 1]]);
const sig2 = fwSignal(S, 'KRW-X', tEnd + 2000);
ok('진행 중인 분의 급락 체결이 들어와도 판정 동일 (확정 봉만 사용)', sig2.ok === sig.ok && sig2.f.confClose === sig.f.confClose);

S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 1e7 }, conf: { o: 101.0, h: 100.9, c: 100.6 } }));
fwIngest(S, 'KRW-X', ticks);
sig = fwSignal(S, 'KRW-X', tEnd + 2000);
ok('확인 봉 음봉·고가 미갱신 → 진입 안 함 (시작 단계)', sig && !sig.ok && sig.stage === 'started');

S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 5e6 }, conf: { o: 100.8, h: 101.2, c: 101.0 } }));
fwIngest(S, 'KRW-X', ticks);
ok('시작 봉 거래대금 2.5배 → 시작 아님', fwSignal(S, 'KRW-X', tEnd + 2000).stage === 'prepared');

S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ q: 5e5, start: { c: 100.8, q: 1e7 }, conf: { o: 100.8, h: 101.2, c: 101.0 } }));
fwIngest(S, 'KRW-X', ticks);
ok('분당 거래대금 50만 원 → 준비 단계 아님 (유동성 부족)', fwSignal(S, 'KRW-X', tEnd + 2000).stage === 'none');

S = fwNew(); S.warmFrom = T0 + 5 * M;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 1e7 }, conf: { o: 100.8, h: 101.2, c: 101.0 } }));
fwIngest(S, 'KRW-X', ticks);
ok('실행 시작 전 구간이 준비 30분에 섞이면 판정 안 함', fwSignal(S, 'KRW-X', tEnd + 2000) === null);

S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 1e7 } }));
fwIngest(S, 'KRW-X', ticks);
ok('시작 봉 조기 감지 (호가 구독용)', fwStartNow(S, 'KRW-X', tEnd + 2000));

console.log('1b) 4차 EARLY: 시작 봉 마감 직후 진입');
S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 1e7 } }));
fwIngest(S, 'KRW-X', ticks);
let es = fwEarlySignal(S, 'KRW-X', tEnd + 2000);
ok('시작 봉 마감 직후 → 4차 진입 신호 (확인 봉 불필요)', es && es.ok && es.f.startRet >= 0.5, es && es.f.startRet.toFixed(2));
ok('같은 시점 3차는 아직 판정 없음 (확인 봉 전)', (() => { const r = fwSignal(S, 'KRW-X', tEnd + 2000); return !r || !r.ok; })());
S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({ start: { c: 100.8, q: 5e6 } }));
fwIngest(S, 'KRW-X', ticks);
ok('4차도 거래대금 기준(4배) 동일 — 2.5배면 진입 안 함', fwEarlySignal(S, 'KRW-X', tEnd + 2000).stage === 'prepared');
S = fwNew(); S.warmFrom = T0;
({ ticks, tEnd } = mkTicks({}));
fwIngest(S, 'KRW-X', ticks);
ok('준비 완료 종목 판정 (호가 구독용)', fwPrepared(S, 'KRW-X', tEnd + 2000) > 0);
console.log('2) 청산');
S = fwNew(); S.warmFrom = T0;
const e = 100, tOpen = T0;
const pos = { code: 'KRW-Y', fw: { entry: e, tOpen, peak: e, lastBarT: null } };
const bar = (k, o, h, l, c) => [[T0 + k * M + 1000, 1e6, 1, o, 1], [T0 + k * M + 20000, 1e6, 1, h, 1], [T0 + k * M + 30000, 1e6, -1, l, 1], [T0 + k * M + 50000, 1e6, 1, c, 1]];
fwIngest(S, 'KRW-Y', [...bar(0, 100, 101, 99.8, 100.9), ...bar(1, 100.9, 102.3, 100.8, 102.1)]);
ok('+2.3% 최고 후 종가 +2.1% → 보유 유지', fwExit(S, pos, 102.1, T0 + 2 * M + 2000) === null);
fwIngest(S, 'KRW-Y', bar(2, 102.1, 102.2, 100.6, 100.7));
const x1 = fwExit(S, pos, 100.7, T0 + 3 * M + 2000);
ok('최고 102.3 → 종가 100.7 (−1.56%) → 상승 동력 소멸 청산', x1 && x1.kind === 'tp', x1 && x1.reason);
const pos2 = { code: 'KRW-Z', fw: { entry: 100, tOpen: T0, peak: 100, lastBarT: null } };
fwIngest(S, 'KRW-Z', [...bar(0, 100, 100.5, 99, 99), ...bar(1, 99, 99, 97.3, 97.4)]);
ok('종가 −1% → 유지', (() => { const s2 = fwNew(); s2.warmFrom = T0; fwIngest(s2, 'KRW-Z', bar(0, 100, 100.5, 99, 99)); return fwExit(s2, { code: 'KRW-Z', fw: { entry: 100, tOpen: T0, peak: 100, lastBarT: null } }, 99, T0 + M + 2000) === null; })());
const x2 = fwExit(S, pos2, 97.4, T0 + 2 * M + 2000);
ok('종가 −2.6% → 추세 붕괴 청산', x2 && x2.kind === 'stop' && x2.reason.includes('추세 붕괴'));
const x3 = fwExit(S, { code: 'KRW-Z', fw: { entry: 100, tOpen: T0, peak: 100, lastBarT: T0 + 99 * M } }, 94.9, T0 + 2 * M + 5000);
ok('체결가 −5.1% → 안전 손절 즉시 (봉 마감 기다리지 않음)', x3 && x3.reason.includes('안전 손절'));
fwIngest(S, 'KRW-W', bar(0, 100, 100.5, 99.9, 100.4));
const x4 = fwExit(S, { code: 'KRW-W', fw: { entry: 100, tOpen: T0 - 200 * M, peak: 100, lastBarT: null } }, 100.4, T0 + M + 2000);
ok('보유 120분 초과 → 시간 청산', x4 && x4.kind === 'time');
ok('규칙 고정값 확인', FW.capital === 500000 && FW.order === 50000 && FW.maxPos === 2 && FW.hardPct === 5 && FW.dayLossPct === 3);
console.log(`\nFIRST WAVE 테스트: 통과 ${pass} · 실패 ${fail}`);
if (fail) process.exit(1);
