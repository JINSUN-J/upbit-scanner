// Google Drive 공유 폴더(Upbit_AI_Shared) 데이터 동기화 — 5분마다 launchd가 1회 실행
// 읽기만: ~/UpbitVerify/micro(시세·호가 요약), ai-fund(가상 계좌·판단 기록·보고서). 실행기·전략·기존 파일은 변경하지 않음.
// 제외: API 키·실제 계좌·store.json·link 폴더·키체인 등 — 아래 목록에 있는 파일만 만든다/복사한다.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import zlib from 'node:zlib';
const HOME = path.join(os.homedir(), 'UpbitVerify'), AIF = path.join(HOME, 'ai-fund'), AIF6 = path.join(HOME, 'ai-fund6'), AIF7 = path.join(HOME, 'ai-fund7'), MICRO = path.join(HOME, 'micro');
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
  // 진단: 'upbit'이 들어간 폴더 이름만 기록 (다른 Drive 파일 이름은 기록하지 않음)
  const diag = [];
  try { for (const d of fs.readdirSync(cs).filter((x) => x.normalize('NFC').startsWith('GoogleDrive-'))) { const root = path.join(cs, d); const tops = fs.readdirSync(root); diag.push(`${d}: 최상위 ${tops.length}개 [${tops.map((t) => t.normalize('NFC')).filter((t) => !t.startsWith('.')).join(' | ')}]`);
    for (const top of tops) { try { const subs = fs.readdirSync(path.join(root, top)); diag.push(`${top.normalize('NFC')}: ${subs.length}개, upbit 포함: ${subs.map((x) => x.normalize('NFC')).filter((x) => /upbit/i.test(x)).join(', ') || '없음'}`); } catch (e) { diag.push(`${top.normalize('NFC')}: 읽기 실패 ${e.code}`); } } } } catch (e) { diag.push('CloudStorage 읽기 실패 ' + e.code); }
  throw new Error('Upbit_AI_Shared 폴더를 찾지 못함 — ' + diag.join(' / '));
}
// Google Drive 폴더는 처음 내려받는 동안 잠시 잠길 수 있음(EDEADLK) → 몇 번 다시 시도, 그래도 안 되면 바로 쓰기
const pause = (ms) => { const sab = new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(sab, 0, 0, ms); };
function writeAtomic(p, data) {
  let last;
  for (let i = 0; i < 6; i++) {
    try { const tmp = p + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, p); return; }
    catch (e) { last = e; try { fs.writeFileSync(p, data); return; } catch (e2) { last = e2; } pause(3000 * (i + 1)); }
  }
  throw last;
}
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
  // 6차 가상 계좌(실제 계좌 아님, 5차와 분리)
  try { const s6 = JSON.parse(fs.readFileSync(path.join(AIF6, 'state.json'), 'utf8'));
    writeAtomic(path.join(DRIVE, 'ai6_virtual_account.json'), JSON.stringify({ generated_at: kst(now), state_updated_at: kst(s6.t), note: '6차 AI 능동형 자율투자 가상 계좌(실제 돈 아님)', capital: s6.capital, equity: s6.equity, cash: s6.cash, positions: s6.positions, recent_trades: s6.trades.slice(-50), order_results: s6.results.slice(-50), risk_log: s6.log.slice(-100), day_halt: s6.dayHalt, limits: s6.limits }, null, 1)); status.files.push('ai6_virtual_account.json'); } catch { /* 6차 시작 전 */ }
  // 7차 가상 계좌(실제 계좌 아님, 5·6차와 분리)
  try { const s7 = JSON.parse(fs.readFileSync(path.join(AIF7, 'state.json'), 'utf8'));
    writeAtomic(path.join(DRIVE, 'ai7_virtual_account.json'), JSON.stringify({ generated_at: kst(now), state_updated_at: kst(s7.t), note: '7차 AI 완전 자율투자 가상 계좌(실제 돈 아님)', capital: s7.capital, equity: s7.equity, cash: s7.cash, positions: s7.positions, recent_trades: s7.trades.slice(-50), order_results: s7.results.slice(-50), risk_log: s7.log.slice(-100), pending_limit_orders: s7.pending, day_halt: s7.dayHalt, limits: s7.limits }, null, 1)); status.files.push('ai7_virtual_account.json'); } catch { /* 7차 시작 전 */ }
  // 판단 기록·복기·일일 보고서 복사 (바뀐 파일만) — 5차 ai_*, 6차 ai6_*
  for (const [base, pre, sub, ext] of [[AIF, 'ai_', 'journal', '.jsonl'], [AIF, 'ai_', 'reviews', '.md'], [AIF, 'ai_', 'reports', '.md'], [AIF6, 'ai6_', 'journal', '.jsonl'], [AIF6, 'ai6_', 'reviews', '.md'], [AIF6, 'ai6_', 'reports', '.md'], [AIF7, 'ai7_', 'journal', '.jsonl'], [AIF7, 'ai7_', 'reviews', '.md'], [AIF7, 'ai7_', 'reports', '.md']]) {
    const src = path.join(base, sub), dst = path.join(DRIVE, pre + sub); if (!fs.existsSync(src)) continue; fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src).filter((x) => x.endsWith(ext))) { const a = path.join(src, f), b = path.join(dst, f); const sa = fs.statSync(a); let need = true; try { need = fs.statSync(b).mtimeMs < sa.mtimeMs || fs.statSync(b).size !== sa.size; } catch { /* 새 파일 */ } if (need) { writeAtomic(b, fs.readFileSync(a)); status.files.push(`${pre}${sub}/${f}`); } }
  }
  writeAtomic(path.join(DRIVE, 'README.md'), `# Upbit_AI_Shared\n\n마지막 동기화: ${kst(now)} · 시세 기준 시각: ${kst(lastT)}\n\n5분마다 Mac 무인 실행기 데이터를 요약해 올립니다(가상 투자 연구용, 실제 주문 없음). API 키·실제 계좌·로그인 정보는 포함하지 않습니다.\n\n| 파일 | 내용 |\n| --- | --- |\n| market_now.json | 전 종목 최신가·5/15/60분 등락·60분 거래대금·매수 비중·스프레드·호가 5단계 잔량(원)·호가 불균형, 시장 폭, BTC 일봉 국면 |\n| minute_bars_2h.csv | 전 종목 최근 약 2시간 1분봉(시가·고가·저가·종가·매수/매도 거래대금) |\n| ai_virtual_account.json | 5차 AI 자율투자 가상 계좌(50만 원) 보유·체결·위험 관리 기록 |\n| ai_journal/ | AI 판단 기록(매 판단 1줄, 원본 그대로) |\n| ai_reviews/ · ai_reports/ | 거래 복기 · 매일 22시 보고서 |\n| ai6_virtual_account.json · ai6_journal/ · ai6_reviews/ · ai6_reports/ | 6차 AI 능동형 자율투자(5차와 분리된 가상 계좌) |\n| ai7_virtual_account.json · ai7_journal/ · ai7_reviews/ · ai7_reports/ | 7차 AI 완전 자율투자(5·6차와 분리된 가상 계좌) |\n\n시각은 모두 한국시간(KST)입니다.\n`);
  status.ok = true; status.drive = DRIVE; status.data_last_tick_at = kst(lastT); status.coins = coins.length;
} catch (e) { status.error = e.message; }
status.finished_at = kst(Date.now());
fs.writeFileSync(path.join(STATUS_DIR, 'last.json'), JSON.stringify(status, null, 1));
try { fs.appendFileSync(path.join(STATUS_DIR, 'history.log'), `${status.finished_at} ${status.ok ? 'OK' : 'FAIL ' + status.error} ${status.files.length}개\n`); } catch { /* 무시 */ }
