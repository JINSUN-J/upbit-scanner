// 급락 사건 원자료 보존 (일회성) — 업비트 공개 시세만. 매매·주문·계좌 기능 없음, API 키 사용 안 함.
// 사용: MARKET=KRW-CFX FROM="2026-12-16 19:50" TO="2026-12-16 21:00" node incident_capture.mjs
// 저장: ~/UpbitVerify/incidents/<market>-<날짜>/ (체결 틱 원본, 1초봉, 1분봉, 현재 호가, 마켓 경보 상태)
import fs from 'fs'; import os from 'os'; import path from 'path';
const M = process.env.MARKET || 'KRW-CFX';
const kst = (s) => Date.parse(s.replace(' ', 'T') + ':00+09:00');
const FROM = kst(process.env.FROM || '2026-12-16 19:50'), TO = kst(process.env.TO || '2026-12-16 21:00');
const DIR = path.join(process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify'), 'incidents', `${M}-${new Date(FROM + 9 * 3600000).toISOString().slice(0, 10)}`);
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(u) { for (let a = 0; a < 6; a++) { await sleep(400); const r = await fetch(u, { headers: { accept: 'application/json' } }); if (r.status === 429) { await sleep(2000 * (a + 1)); continue; } if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); } throw new Error('요청 제한'); }
const save = (n, d) => { fs.writeFileSync(path.join(DIR, n), JSON.stringify(d)); console.log('저장', n, Array.isArray(d) ? d.length + '건' : ''); };
const savedAt = Date.now();
// 1) 체결 틱 (최근 7일 제공) — 커서로 과거 방향 페이지
let ticks = [], cursor = null, daysAgo = Math.floor((Date.now() - FROM) / 86400000);
for (let p = 0; p < 400; p++) {
  const d = await get(`https://api.upbit.com/v1/trades/ticks?market=${M}&count=500${cursor ? '&cursor=' + cursor : ''}${daysAgo ? '&days_ago=' + daysAgo : ''}`);
  if (!d.length) break;
  ticks.push(...d); cursor = d[d.length - 1].sequential_id;
  if (d[d.length - 1].timestamp < FROM) break;
  if (p % 10 === 0) console.log('  체결', ticks.length, new Date(d[d.length - 1].timestamp + 9 * 3600000).toISOString().slice(11, 19));
}
save('trades_ticks.json', ticks.filter((t) => t.timestamp >= FROM - 60000 && t.timestamp <= TO));
// 2) 1초봉 (제공되는 경우) · 1분봉
for (const [unit, file, step] of [['seconds', 'candles_1s.json', 1000], ['minutes/1', 'candles_1m.json', 60000]]) {
  try {
    let to = new Date(TO).toISOString().slice(0, 19) + 'Z', out = [];
    for (let p = 0; p < 40; p++) {
      const d = await get(`https://api.upbit.com/v1/candles/${unit}?market=${M}&count=200&to=${encodeURIComponent(to)}`);
      if (!d.length) break; out.push(...d); to = d[d.length - 1].candle_date_time_utc + 'Z';
      if (Date.parse(to) < FROM) break;
    }
    save(file, out);
  } catch (e) { console.log(file, '미확보:', e.message); fs.writeFileSync(path.join(DIR, file + '.missing.txt'), e.message); }
}
// 3) 지금 호가 (사건 이후 상태 — 사건 당시 호가가 아님) · 마켓 경보 상태
try { save('orderbook_now_after_event.json', await get(`https://api.upbit.com/v1/orderbook?markets=${M}`)); } catch (e) { console.log('호가 실패', e.message); }
try { save('market_all_details.json', (await get('https://api.upbit.com/v1/market/all?is_details=true')).filter((x) => x.market === M)); } catch (e) { console.log('마켓 정보 실패', e.message); }
fs.writeFileSync(path.join(DIR, 'README.txt'), `수집 시각 ${new Date(savedAt).toISOString()} · 대상 ${M} · 구간 ${new Date(FROM).toISOString()} ~ ${new Date(TO).toISOString()}\n사건 당시 호가 잔량은 업비트가 과거 호가를 제공하지 않아 이 폴더에 없음 (orderbook_now_after_event는 수집 시점 호가).\n`);
console.log('완료 →', DIR);
