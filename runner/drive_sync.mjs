// Google Drive 공유 폴더(Upbit_AI_Shared) 데이터 동기화 — 5분마다 launchd가 1회 실행
// 읽기만: ~/UpbitVerify/micro(시세·호가 요약), ai-fund(가상 계좌·판단 기록·보고서). 실행기·전략·기존 파일은 변경하지 않음.
// 제외: API 키·실제 계좌·store.json·link 폴더·키체인 등 — 아래 목록에 있는 파일만 만든다/복사한다.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import zlib from 'node:zlib';
const HOME = path.join(os.homedir(), 'UpbitVerify'), AIF = path.join(HOME, 'ai-fund'), MICRO = path.join(HOME, 'micro');
const STATUS_DIR = path.join(HOME, 'drive-sync'); fs.mkdirSync(STATUS_DIR, { recursive: true });
const kst = (t) => new Date(t + 9 * 3600e3).toISOString().replace('T', ' ').slice(0, 19) + ' KST';
function findDrive() {
  if (process.env.DRIVE_DIR) return process.env.DRIVE_DIR;
  // macOS는 한글 폴더 이름(내 드라이브)을 자모 분리(NFD)로 돌려줄 수 있어 이름을 정규화해서 비교
  const cs = path.join(os.homedir(), 'Library', 'CloudStorage'), want = 'Upbit_AI_Shared';
  for (const d of fs.readdirSync(cs).filter((x) => x.normalize('NFC').startsWith('GoogleDrive-'))) {
    const root = path.join(cs, d);
    for (const top of fs.readdirSync(root)) {
      const n = top.normalize('NFC'); if (n.startsWith('.')) continue;
      if (n === want) return path.join(root, top);
      if (n === '내 드라이브' || n === 'My Drive' || n === '공유 드라이브' || n === 'Shared drives') {
        try { for (const sub of fs.readdirSync(path.join(root, top))) if (sub.normalize('NFC') === want) return path.join(root, top, sub); } catch { /* 접근 불가 */ }
      }
    }
  }
  throw new Error('Upbit_AI_Shared 폴더를 찾지 못함 (Google Drive 앱에서 폴더가 Mac에 표시되는지 확인 필요)');
}
function writeAtomic(p, data) { const tmp = p + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, p); }
function readGz(p) { try { return zlib.gunzipSync(fs.readFileSync(p), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8'); } catch { return ''; } }
function featFiles(now) { const out = []; for (const dh of [-2, -1, 0]) { const t = now + dh * 3600e3, k = new Date(t + 9 * 3600e3); const d = k.toISOString().slice(0, 10), h = String(k.getUTCHours()).padStart(2, '0'); const p = path.join(MICRO, d, `features-${h}.jsonl.gz`); if (fs.existsSync(p)) out.push(p); } return out; }
const status = { started_at: kst(Date.now()), ok: false, files: [] };
try {
  const now = Date.now(), DRIVE = findDrive(); const since = now - 125 * 60e3;
  const C = {}; let lastT = 0;
  for (const f of featFiles(now)) for (const l of readGz(f).split('\n')) {
    if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (!(r.t >= since) || r.cl == null) continue; lastT = Math.max(lastT, r.t);
    const x = C[r.c] || (C[r.c] = { m: {}, spr: [], last: null });
    const mk = Math.floor(r.t / 60000) * 60000; const b = x.m[mk] || (x.m[mk] = { t: mk, o: r.o ?? r.cl, h: r.h ?? r.cl, l: r.l ?? r.cl, c: r.cl, buy: 0, sell: 0, ft: r.t, lt: r.t });
    if (r.t < b.ft) { b.ft = r.t; b.o = r.o ?? r.cl; } if (r.t >= b.lt) { b.lt = r.t; b.c = r.cl; }
    b.h = Math.max(b.h, r.h ?? r.cl); b.l = Math.min(b.l, r.l ?? r.cl); b.buy += r.bv || 0; b.sell += r.sv || 0;
    if (r.t >= now - 10 * 60e3) x.spr.push(r.spr || 0);
    if (!x.last || r.t >= x.last.t) x.last = { t: r.t, price: r.cl, spread_pct: r.spr, bid5_krw: r.bd5, ask5_krw: r.ad5, obi: r.obi };
  }
  const coins = [], csv = ['code,minute_kst,open,high,low,close,buy_value_krw,sell_value_krw'];
  const chg = (bars, mins) => { const ref = bars.filter((b) => b.t <= bars[bars.length - 1].t - mins * 60e3).pop(); return ref ? +((bars[bars.length - 1].c / ref.c - 1) * 100).toFixed(3) : null; };
  for (const [code, x] of Object.entries(C)) {
    const bars = Object.values(x.m).sort((a, b) => a.t - b.t); if (!bars.length) continue;
    const last60 = bars.filter((b) => b.t >= now - 60 * 60e3); const buy = last60.reduce((a, b) => a + b.buy, 0), sell = last60.reduce((a, b) => a + b.sell, 0);
    const s = x.spr.sort((a, b) => a - b);
    coins.push({ code, price: x.last.price, last_update: kst(x.last.t), chg_5m_pct: chg(bars, 5), chg_15m_pct: chg(bars, 15), chg_60m_pct: chg(bars, 60), value_60m_krw: Math.round(buy + sell), buy_ratio_60m: buy + sell > 0 ? +(buy / (buy + sell)).toFixed(3) : null, spread_pct_med10m: s.length ? s[Math.floor(s.length / 2)] : x.last.spread_pct, bid5_krw: x.last.bid5_krw, ask5_krw: x.last.ask5_krw, orderbook_imbalance: x.last.obi });
    for (const b of bars) csv.push([code, kst(b.t).slice(0, 16), b.o, b.h, b.l, b.c, Math.round(b.buy), Math.round(b.sell)].join(','));
  }
  coins.sort((a, b) => b.value_60m_krw - a.value_60m_krw);
  const liq = coins.filter((c) => c.value_60m_krw >= 3e7); const up = liq.filter((c) => c.chg_60m_pct > 0).length;
  let regime = null; try { const sn = JSON.parse(fs.readFileSync(path.join(AIF, 'cache', 'snapshot.json'), 'utf8')); regime = { computed_at: sn.t + ' KST (AI 판단 때 갱신, 2시간 간격)', btc_daily_regime: sn.btc_regime, liquid_coins_24h: sn.liquid_coins, breadth_24h_up_pct: sn['breadth_24h_up%'] }; } catch { /* 없음 */ }
  const market = { generated_at: kst(now), data_last_tick_at: kst(lastT), source: '업비트 공개 실시간 시세(무인 실행기 미시구조 수집, 10초 요약)', note: '가상 투자 연구용. API 키·실제 계좌 정보 없음', coins_count: coins.length,
    breadth_60m: { liquid_coins_value60m_over_3000만: liq.length, up_pct: liq.length ? Math.round(up / liq.length * 100) : null }, daily_regime: regime, coins };
  writeAtomic(path.join(DRIVE, 'market_now.json'), JSON.stringify(market, null, 1)); status.files.push('market_now.json');
  writeAtomic(path.join(DRIVE, 'minute_bars_2h.csv'), csv.join('\n')); status.files.push('minute_bars_2h.csv');
  // AI 가상 계좌(실제 계좌 아님) 요약
  try { const s = JSON.parse(fs.readFileSync(path.join(AIF, 'state.json'), 'utf8'));
    writeAtomic(path.join(DRIVE, 'ai_virtual_account.json'), JSON.stringify({ generated_at: kst(now), state_updated_at: kst(s.t), note: '5차 AI 자율투자 가상 계좌(실제 돈 아님)', capital: s.capital, equity: s.equity, cash: s.cash, positions: s.positions, recent_trades: s.trades.slice(-50), order_results: s.results.slice(-50), risk_log: s.log.slice(-100), day_halt: s.dayHalt, limits: s.limits }, null, 1)); status.files.push('ai_virtual_account.json'); } catch { status.files.push('ai_virtual_account.json: 실행기 상태 파일 없음'); }
  // 판단 기록·복기·일일 보고서 복사 (바뀐 파일만)
  for (const [sub, ext] of [['journal', '.jsonl'], ['reviews', '.md'], ['reports', '.md']]) {
    const src = path.join(AIF, sub), dst = path.join(DRIVE, 'ai_' + sub); if (!fs.existsSync(src)) continue; fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src).filter((x) => x.endsWith(ext))) { const a = path.join(src, f), b = path.join(dst, f); const sa = fs.statSync(a); let need = true; try { need = fs.statSync(b).mtimeMs < sa.mtimeMs || fs.statSync(b).size !== sa.size; } catch { /* 새 파일 */ } if (need) { fs.copyFileSync(a, b + '.tmp'); fs.renameSync(b + '.tmp', b); status.files.push(`ai_${sub}/${f}`); } }
  }
  writeAtomic(path.join(DRIVE, 'README.md'), `# Upbit_AI_Shared\n\n마지막 동기화: ${kst(now)} · 시세 기준 시각: ${kst(lastT)}\n\n5분마다 Mac 무인 실행기 데이터를 요약해 올립니다(가상 투자 연구용, 실제 주문 없음). API 키·실제 계좌·로그인 정보는 포함하지 않습니다.\n\n| 파일 | 내용 |\n| --- | --- |\n| market_now.json | 전 종목 최신가·5/15/60분 등락·60분 거래대금·매수 비중·스프레드·호가 5단계 잔량(원)·호가 불균형, 시장 폭, BTC 일봉 국면 |\n| minute_bars_2h.csv | 전 종목 최근 약 2시간 1분봉(시가·고가·저가·종가·매수/매도 거래대금) |\n| ai_virtual_account.json | 5차 AI 자율투자 가상 계좌(50만 원) 보유·체결·위험 관리 기록 |\n| ai_journal/ | AI 판단 기록(매 판단 1줄, 원본 그대로) |\n| ai_reviews/ · ai_reports/ | 거래 복기 · 매일 22시 보고서 |\n\n시각은 모두 한국시간(KST)입니다.\n`);
  status.ok = true; status.drive = DRIVE; status.data_last_tick_at = kst(lastT); status.coins = coins.length;
} catch (e) { status.error = e.message; }
status.finished_at = kst(Date.now());
fs.writeFileSync(path.join(STATUS_DIR, 'last.json'), JSON.stringify(status, null, 1));
try { fs.appendFileSync(path.join(STATUS_DIR, 'history.log'), `${status.finished_at} ${status.ok ? 'OK' : 'FAIL ' + status.error} ${status.files.length}개\n`); } catch { /* 무시 */ }
