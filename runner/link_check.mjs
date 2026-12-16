// 연동 도우미(링크) 읽기 전용 점검 — 이 Mac의 127.0.0.1 API만 GET으로 읽는다.
// 주문·설정 변경·초기화 요청은 하지 않는다. API 키·체결 UUID·주문 UUID는 저장하지 않는다.
// 결과: ~/UpbitVerify/link-check/link-check-<시각>.json, 오늘 보고서 사본: ~/UpbitVerify/link-reports/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.env.LINK_URL || 'http://127.0.0.1:8787';
const OUT = path.join(os.homedir(), 'UpbitVerify', 'link-check');
const REP = path.join(os.homedir(), 'UpbitVerify', 'link-reports');
fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
fs.mkdirSync(REP, { recursive: true, mode: 0o700 });

const kst = (ms) => ms ? new Date(ms + 9 * 3600e3).toISOString().replace('T', ' ').slice(0, 19) : null;
const todayKst = kst(Date.now()).slice(0, 10);
const dayStartMs = Date.parse(todayKst + 'T00:00:00+09:00');

async function get(p) {
  const r = await fetch(BASE + p);
  if (!r.ok) throw new Error(`${p} HTTP ${r.status}`);
  return r;
}

const st = await (await get('/api/state')).json();
const pub = await (await get('/api/risk')).json().catch(() => null);
const strip = (f) => ({ market: f.market, side: f.side, price: f.price, volume: f.volume, funds: f.funds, fee: f.fee, source: f.source, ts: f.ts, kst: kst(f.ts) });
const out = {
  checked_at: kst(Date.now()), version: st.version, link_ok: st.link_ok, link_start: st.link_start, link_start_kst: kst(st.link_start),
  settings: st.settings, risk: st.risk, risk_public: pub, account: st.account,
  realized_total: st.realized_total, unrealized_total: st.unrealized_total, fees_total: st.fees_total, return_pct: st.return_pct,
  report_day_today: (st.reports?.day || []).find((d) => d.period === todayKst) || null,
  report_days: (st.reports?.day || []).slice(0, 5),
  positions: (st.positions || []).map((p) => { const q = { ...p }; delete q.key; return q; }),
  trips_today: (st.trips || []).filter((t) => (t.closed_at || 0) >= dayStartMs),
  trips_recent: (st.trips || []).slice(0, 20),
  fills_recent: (st.fills || []).map(strip),
  fills_today: (st.fills || []).filter((f) => f.ts >= dayStartMs).map(strip),
  manual_unmatched: (st.manual_unmatched || []).map((m) => ({ market: m.market, side: m.side, price: m.price, volume: m.volume, ts: m.ts, kst: kst(m.ts) })),
  holdings: st.holdings, autotrade: st.autotrade ? { enabled: st.autotrade.enabled, mode: st.autotrade.mode, stopped: st.autotrade.stopped, orders_allowed: st.autotrade.orders_allowed } : null,
  events: (st.events || []).map((e) => ({ kst: kst(e.ts), kind: e.kind, message: e.message })),
  alerts: (st.alerts || []).map((a) => ({ kst: kst(a.ts), kind: a.kind, market: a.market, text: a.text || a.message })),
  report_files: st.report_files,
};
const stamp = kst(Date.now()).replace(/[-: ]/g, '').slice(0, 12);
const file = path.join(OUT, `link-check-${stamp}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 1), { mode: 0o600 });
console.log('저장:', file);

// 오늘 보고서 사본 (읽기 전용 GET /reports/<이름>)
const names = (st.report_files || []).map((r) => (typeof r === 'string' ? r : r.name)).filter((n) => n && n.includes(todayKst));
for (const n of names) {
  try {
    const html = await (await get('/reports/' + n)).text();
    fs.writeFileSync(path.join(REP, n), html, { mode: 0o600 });
    console.log('보고서 사본:', n);
  } catch (e) { console.log('보고서 사본 실패:', n, e.message); }
}
if (!names.length) console.log('오늘 날짜 보고서 파일 없음. 목록:', JSON.stringify(st.report_files).slice(0, 400));
