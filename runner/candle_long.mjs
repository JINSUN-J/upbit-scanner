// 연구용 장기 분봉·일봉 내려받기 (일회성, 무인 실행기와 별도 프로세스) — 업비트 공개 시세만, 초당 2회 이하.
// 대형 종목 추세 전략 장기 검증용 (2026-12-17). PLAN 예: D:1100,60:1095,15:365 (D = 일봉). MARKETS로 종목 지정.
// 매매·주문·계좌 기능 없음. API 키 사용 안 함.
// 순서: 5분봉 30일 → 1분봉 30일. 종목별 파일로 저장해 중단돼도 이어받음.
// 결과: ~/UpbitVerify/candles/hist-<분>m/<종목>.json  ·  완료 표시 ~/UpbitVerify/candles/hist-<분>m/_done.json
// 오전 08:25~10:35(장 시작 전후 실시간 감시가 가장 바쁜 시간)에는 멈췄다가 이어감.
import fs from 'fs';
import os from 'os';
import path from 'path';

const HOME = process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify');
const PLAN = (process.env.PLAN || 'D:1100,60:1095,15:365').split(',').map((x) => { const [u, d] = x.split(':'); return [u === 'D' ? 'D' : Number(u), Number(d)]; });
const ONLY = process.env.MARKETS ? new Set(process.env.MARKETS.split(',')) : null;
const QUIET = process.env.QUIET !== '0';
const EXC = new Set(['USDT', 'USDC', 'USDS', 'USD1', 'USDE', 'DAI', 'PYUSD', 'FDUSD', 'TUSD', 'USDP', 'RLUSD', 'USDG']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function quiet() {
  if (!QUIET) return;
  for (;;) {
    const m = Math.floor(((Date.now() + 9 * 3600000) % 86400000) / 60000);
    if (m < 8 * 60 + 25 || m >= 10 * 60 + 35) return;
    console.log('  오전 장 시작 시간대 — 10:35까지 대기'); await sleep(60000);
  }
}
async function get(url) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = 520 - (Date.now() - last); // 초당 2회 이하
    if (wait > 0) await sleep(wait);
    last = Date.now();
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (r.status === 429) { await sleep(3000 * (attempt + 1)); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) { if (attempt === 7) throw e; await sleep(3000 * (attempt + 1)); }
  }
  throw new Error('요청 제한 반복');
}
const markets = (await get('https://api.upbit.com/v1/market/all?is_details=true')).filter((m) => m.market.startsWith('KRW-') && !EXC.has(m.market.slice(4)) && (!ONLY || ONLY.has(m.market)));
for (const [unit, days] of PLAN) {
  const dir = path.join(HOME, 'candles', unit === 'D' ? 'long-day' : `long-${unit}m`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pages = Math.ceil((unit === 'D' ? days : days * 1440 / unit) / 200);
  console.log(`${unit}분봉 ${days}일 — ${markets.length}종목 · 종목당 ${pages}회 요청 (초당 2회 이하)`);
  let i = 0, fail = 0;
  for (const m of markets) {
    i++;
    const file = path.join(dir, m.market + '.json');
    if (fs.existsSync(file)) continue;
    let to = null, bars = [];
    try {
      for (let p = 0; p < pages; p++) {
        await quiet();
        const r = await get(`https://api.upbit.com/v1/candles/${unit === 'D' ? 'days' : 'minutes/' + unit}?market=${m.market}&count=200${to ? '&to=' + encodeURIComponent(to) : ''}`);
        if (!Array.isArray(r) || !r.length) break;
        bars = r.map((x) => [Date.parse(x.candle_date_time_utc + 'Z'), x.opening_price, x.high_price, x.low_price, x.trade_price, Math.round(x.candle_acc_trade_price)]).reverse().concat(bars);
        to = r[r.length - 1].candle_date_time_utc + 'Z';
      }
      fs.writeFileSync(file + '.tmp', JSON.stringify({ market: m.market, warn: !!(m.market_event && m.market_event.warning), bars }));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { fail++; console.log(`  ${m.market} 실패: ${e.message}`); }
    if (i % 20 === 0) console.log(`  ${unit}분봉 진행 ${i}/${markets.length} · ${new Date().toLocaleTimeString('ko-KR')}`);
  }
  fs.writeFileSync(path.join(dir, '_done.json'), JSON.stringify({ t: Date.now(), unit, days, markets: markets.length, fail }));
  console.log(`${unit}분봉 완료 (실패 ${fail})`);
}
console.log('전체 완료');
