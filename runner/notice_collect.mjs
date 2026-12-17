// 업비트 공지 + 토큰 언락 일정 수집 (SELECTIVE SWING 1단계 데이터 확인용)
// 업비트 공개 공지 API와 DefiLlama 공개 언락 API만 조회 · API 키·주문·계좌 접근 없음 · 초당 2회 이하 · 비용 0원
// 저장: ~/UpbitVerify/events/ (원본 JSON 그대로, 기존 파일은 덮어쓰지 않고 새 폴더에 저장)
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const OUT = path.join(os.homedir(), 'UpbitVerify', 'events', new Date().toISOString().slice(0, 10));
fs.mkdirSync(path.join(OUT, 'detail'), { recursive: true });
const SINCE = Date.parse(process.env.SINCE || '2025-11-01T00:00:00+09:00');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { 'User-Agent': 'Mozilla/5.0 (Macintosh) upbit-scanner-research', Accept: 'application/json', Referer: 'https://upbit.com/' };
async function get(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url, { headers: H }); if (r.status === 429) { await sleep(3000 * (i + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { if (i === tries - 1) throw e; await sleep(1500 * (i + 1)); }
  }
}
const log = (...a) => console.log(new Date().toLocaleTimeString('ko-KR'), ...a);
const KEY = /입출금|업그레이드|하드포크|하드 포크|메인넷|네트워크|유의|에어드랍|에어드롭|스냅샷|스왑|리브랜딩|토큰 ?(전환|소각|언락)|상장 ?폐지|거래 ?지원 ?종료|마이그레이션|컨트랙트/;
// 1) 업비트 공지 목록
const all = []; let page = 1, stop = false, fails = 0;
while (!stop && page < 400) {
  try {
    const j = await get(`https://api-manager.upbit.com/api/v1/announcements?os=web&page=${page}&per_page=20&category=all`);
    fs.writeFileSync(path.join(OUT, `list-${String(page).padStart(3, '0')}.json`), JSON.stringify(j));
    const arr = j?.data?.notices || j?.data?.list || j?.data || [];
    if (!Array.isArray(arr) || !arr.length) { log('목록 끝', page); break; }
    for (const n of arr) { all.push(n); const t = Date.parse(n.listed_at || n.first_listed_at || n.created_at || 0); if (t && t < SINCE && !n.need_new_badge && !n.fixed) stop = true; }
    if (page % 10 === 0) log('공지 목록', page, '페이지', all.length, '건');
    page++; await sleep(600);
  } catch (e) { log('목록 오류', page, e.message); if (++fails > 5) break; await sleep(5000); }
}
fs.writeFileSync(path.join(OUT, 'notices-all.json'), JSON.stringify(all));
log('공지 목록 저장', all.length, '건');
// 2) 관련 공지 본문 (업그레이드 실행 시각 등은 본문에만 있음)
const pick = all.filter((n) => KEY.test(n.title || ''));
log('본문 조회 대상', pick.length, '건');
let k = 0;
for (const n of pick) {
  const f = path.join(OUT, 'detail', `${n.id}.json`);
  if (fs.existsSync(f)) continue;
  try { const d = await get(`https://api-manager.upbit.com/api/v1/announcements/${n.id}`); fs.writeFileSync(f, JSON.stringify(d)); }
  catch (e) { log('본문 오류', n.id, e.message); }
  if (++k % 50 === 0) log('본문', k, '/', pick.length);
  await sleep(600);
}
// 3) 토큰 언락 일정 (DefiLlama 공개 API)
try {
  const list = await get('https://api.llama.fi/emissions'); fs.writeFileSync(path.join(OUT, 'unlock-list.json'), JSON.stringify(list));
  log('언락 목록', Array.isArray(list) ? list.length : '?', '개');
} catch (e) { log('언락 목록 실패', e.message); }
fs.writeFileSync(path.join(OUT, '_done.json'), JSON.stringify({ t: Date.now(), notices: all.length, details: pick.length }));
log('완료 →', OUT);
