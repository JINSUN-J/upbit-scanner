// v1.5.0 지정가 매매 연구 체결 판정 재현 테스트 (가상 데이터 — 실제 시세 아님)
import { placeLab, feedTrades, stepExits, summarizeLab, tickFromBook, bookFeatures, LAB } from '../js/limitlab.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? '통과' : '실패'} · ${name} ${extra}`); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

// 매도 1호가 101, 매수 1호가 100 (1틱 스프레드), 틱 1
const book1 = [{ ap: 101, as: 500, bp: 100, bs: 300 }, { ap: 102, as: 500, bp: 99, bs: 300 }, { ap: 103, as: 500, bp: 98, bs: 300 }];
// 3틱 스프레드
const book3 = [{ ap: 103, as: 500, bp: 100, bs: 300 }, { ap: 104, as: 500, bp: 99, bs: 300 }, { ap: 105, as: 500, bp: 98, bs: 300 }];
const T0 = 1_000_000;

console.log('1) 틱·중간가');
ok('틱 추정 = 1', tickFromBook(book1) === 1);
let r = placeLab({ id: 'a', code: 'KRW-X', t: T0, signalPrice: 100, units: book1 });
ok('1틱 스프레드 → 중간가 주문 = 매수 1호가, 앞 대기 300', r.orders.mid.px === 100 && r.orders.mid.ahead === 300 && r.orders.mid.sameAsBid);
r = placeLab({ id: 'b', code: 'KRW-X', t: T0, signalPrice: 100, units: book3 });
ok('3틱 스프레드 → 중간가 101, 앞 대기 0', r.orders.mid.px === 101 && r.orders.mid.ahead === 0);
ok('시장가 = 매도 1호가 소진', near(r.v.mkt.entry, 103));

console.log('2) 대기 순서·부분 체결');
r = placeLab({ id: 'c', code: 'KRW-X', t: T0, signalPrice: 100, units: book1 }); // 수량 200
feedTrades(r, [[T0 + 1000, 0, 1, 100, 1000]], T0 + 1000);
ok('매수 체결(매도 호가를 산 체결)은 매수 지정가를 채우지 않음', r.orders.bid.fills.length === 0);
feedTrades(r, [[T0 + 2000, 0, -1, 100, 250]], T0 + 2000);
ok('앞 대기 300보다 적은 매도 체결 → 미체결, 대기 50 남음', r.orders.bid.fills.length === 0 && near(r.orders.bid.ahead, 50));
feedTrades(r, [[T0 + 3000, 0, -1, 100, 150]], T0 + 3000);
ok('대기 소진 후 100 체결 (주문 200 중 절반)', near(r.orders.bid.fills.reduce((a, f) => a + f[1], 0), 100));
feedTrades(r, [], T0 + 7100);
ok('5초 만료 → 부분 체결 50%', r.v.bid5 && r.v.bid5.partial && near(r.v.bid5.fillFrac, 0.5));
feedTrades(r, [[T0 + 20000, 0, -1, 99, 10]], T0 + 20000);
feedTrades(r, [], T0 + 32100);
ok('내 가격 아래 매도 체결 → 남은 수량 전량 체결 (15초 이후)', r.v.bid15 && near(r.v.bid15.fillFrac, 0.5) && r.v.bid30 && near(r.v.bid30.fillFrac, 1));

console.log('3) 가격 도달만으로는 체결 안 함');
r = placeLab({ id: 'd', code: 'KRW-X', t: T0, signalPrice: 100, units: book1 });
feedTrades(r, [[T0 + 1000, 0, -1, 100, 10]], T0 + 62100);
ok('같은 가격 소량 매도 체결 (앞 대기 300 미소진) → 60초 미체결', r.v.bid60 && r.v.bid60.unfilled);

console.log('4) 청산·손익');
r = placeLab({ id: 'e', code: 'KRW-X', t: T0, signalPrice: 100, units: book3 });
feedTrades(r, [[T0 + 1000, 0, -1, 101, 1000]], T0 + 62100); // 중간가 주문 전량 체결
ok('중간가 주문 체결가 101', r.v.mid5 && near(r.v.mid5.entry, 101));
const lowBook = [{ ap: 99, as: 500, bp: 98.5, bs: 1000 }];
stepExits(r, 98.6, lowBook, T0 + 70000);
ok('시장가(103 진입) -2% 손절, 매수 호가 98.5에 청산', !r.v.mkt.open && r.v.mkt.exits[0].kind === 'stop' && near(r.v.mkt.exits[0].px, 98.5));
ok('중간가(101 진입) -2.48% → 손절', !r.v.mid5.open);
ok('손실 = 비용 포함', r.v.mkt.pnl < 0 && r.v.mid5.pnl > r.v.mkt.pnl);
const thin = [{ ap: 99, as: 1, bp: 98, bs: 1 }];
r = placeLab({ id: 'f', code: 'KRW-X', t: T0, signalPrice: 100, units: book3 });
stepExits(r, 97, thin, T0 + 1000);
ok('호가 잔량 부족 → 부족분 최저 호가 -3%', r.v.mkt.exits[0].note === 'thin' && r.v.mkt.exits[0].px < 98);

console.log('5) 요약·특징');
const s = summarizeLab([r]);
ok('요약에 방식 9종', Object.keys(s).length === 9 && s.mkt.closed === 1);
const f = bookFeatures(book1, [[T0 - 1000, 100, 1, 100, 1], [T0 - 2000, 300, -1, 100, 3]], [], T0);
ok('CVD 1분 = (100-300)/400', near(f.cvd1, -0.5));

console.log(`\n지정가 연구 테스트: ${pass}개 통과 · ${fail}개 실패`);
if (fail) process.exit(1);
