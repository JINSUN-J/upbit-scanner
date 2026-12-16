// 분석용 1분봉 내려받기 (일회성, 무인 실행기와 별도 프로세스) — 업비트 공개 시세만, 초당 3회 이하로 천천히.
// 결과: ~/UpbitVerify/candles/candles-<날짜>.json.gz (종목별 최근 N일 1분봉). 매매·주문 기능 없음.
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const DAYS = Number(process.env.DAYS || 2);
const HOME = process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify');
const OUT = path.join(HOME, 'candles');
fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
const EXC = new Set(['USDT', 'USDC', 'USDS', 'USD1', 'USDE', 'DAI', 'PYUSD', 'FDUSD', 'TUSD', 'USDP', 'RLUSD', 'USDG']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function get(url) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const wait = 340 - (Date.now() - last); // 초당 3회 이하
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const r = await fetch(url, { headers: { accept: 'application/json' } });
    if (r.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  throw new Error('요청 제한 반복');
}
const markets = (await get('https://api.upbit.com/v1/market/all?is_details=true')).filter((m) => m.market.startsWith('KRW-') && !EXC.has(m.market.slice(4)));
console.log(`분석용 1분봉 내려받기 — ${markets.length}종목 · 최근 ${DAYS}일 (초당 3회 이하)`);
const pages = Math.ceil(DAYS * 1440 / 200);
const data = {};
let i = 0;
for (const m of markets) {
  let to = null, bars = [];
  try {
    for (let p = 0; p < pages; p++) {
      const r = await get(`https://api.upbit.com/v1/candles/minutes/1?market=${m.market}&count=200${to ? '&to=' + encodeURIComponent(to) : ''}`);
      if (!Array.isArray(r) || !r.length) break;
      bars = r.map((x) => [Date.parse(x.candle_date_time_utc + 'Z'), x.opening_price, x.high_price, x.low_price, x.trade_price, Math.round(x.candle_acc_trade_price)]).reverse().concat(bars);
      to = r[r.length - 1].candle_date_time_utc + 'Z';
    }
    data[m.market] = { warn: !!(m.market_event && m.market_event.warning), bars };
  } catch (e) { console.log(`  ${m.market} 실패: ${e.message}`); }
  if (++i % 25 === 0) console.log(`  진행 ${i}/${markets.length}`);
}
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const file = path.join(OUT, `candles-${day}.json.gz`);
fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ t: Date.now(), days: DAYS, data })));
fs.chmodSync(file, 0o600);
console.log(`완료 — ${Object.keys(data).length}종목 → ${file}`);
