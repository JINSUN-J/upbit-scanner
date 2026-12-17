// v1.9.1 데이터 정확성 수정 검증 (테스트용 가상 데이터, 앱 배포물 아님)
import { DEFAULT_SETTINGS } from '../js/config.js';
import { Account } from '../js/trading.js';
import { Scanner } from '../js/scanner.js';
let ok = 0, fail = 0;
const t = (name, c) => { if (c) ok++; else { fail++; console.log('FAIL', name); } };
const s = { ...DEFAULT_SETTINGS, paperCapital: 500000 };
// 1) 같은 체결번호의 서로 다른 체결은 모두 집계, 완전히 같은 재전송은 1번만
const sc = new Scanner(() => s);
sc.setMarketList([{ market: 'KRW-T', korean_name: 'T' }]);
const tr = (seq, vol, price = 100, ts = 1000) => sc.onTrade({ code: 'KRW-T', seq, vol, price, ts, askBid: 'BID', streamType: 'REALTIME' });
tr(7, 1); tr(7, 2); tr(7, 2); tr(8, 3);
const m = sc.markets.get('KRW-T');
t('같은 체결번호·다른 수량 2건 모두 반영 + 완전 중복 1건 제거', m.ticks.length === 3 && m.dupTrades === 1);
t('거래대금 합계 600원', Math.abs(m.ticks.reduce((a, x) => a + x[1], 0) - 600) < 1e-9);
// 2) 호가 소진 평균가 체결은 슬리피지 추가 없음, 그 외는 기존대로
const a = new Account('fix1', s); a.reset && a.reset(s);
a.buy({ code: 'KRW-A', name: 'A', price: 1000, amount: 50000, book: true }, s);
t('호가 체결 매수 = 호가 평균가 그대로', a.trades.at(-1).price === 1000);
a.sell('KRW-A', 1010, 1, 'x', 'tp', s, { book: true });
t('호가 체결 매도 = 호가 평균가 그대로', a.trades.at(-1).price === 1010);
const b = new Account('fix2', s); b.reset && b.reset(s);
b.buy({ code: 'KRW-B', name: 'B', price: 1000, amount: 50000 }, s);
t('가정 체결 매수는 기존처럼 +0.05%', Math.abs(b.trades.at(-1).price - 1000.5) < 1e-9);
b.sell('KRW-B', 1000, 1, 'x', 'tp', s);
t('가정 체결 매도는 기존처럼 −0.05%', Math.abs(b.trades.at(-1).price - 999.5) < 1e-9);
console.log(`\n데이터 정확성 수정 테스트: 통과 ${ok} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
