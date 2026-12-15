// MORNING 9 검증 (v1.3.0) — 오전 9시(KST) 전후 패턴 분류와 진입 규칙 백테스트.
// - 1분봉만 사용 (체결·호가 없음). 진입은 신호가 확정된 「다음 봉 시가」, 같은 봉에서 손절·익절이 함께 닿으면 손절 우선(보수적).
// - 성공·실패를 모두 기록한다. 검증 전이므로 실전 추천에 쓰지 않는다.
import { fetchMinuteCandles } from './api.js';
import { store } from './config.js';

export const PATTERNS = {
  second_leg: '2차 상승 (첫 상승 → 눌림 → 고점 돌파)',
  spike_dump: '첫 상승 후 급락',
  top_range: '고점 횡보',
  delayed: '지연 상승 (9:15 이후 상승)',
  chop: '혼조',
  none: '무반응',
};
export const RULES = {
  chase: '첫 상승 추격 (9:00~9:15, 9시 기준 +2% 확정 시 매수)',
  second: '2차 상승 돌파 (첫 고점 30% 이상 눌린 뒤 첫 고점 돌파 시 매수)',
  range: '고점 횡보 돌파 (9:15~9:45 고점권 10분 횡보 후 상단 돌파 시 매수)',
  delayed: '지연 상승 (첫 상승 없음 → 9:15~10:00 +1%·거래량 2배 시 매수)',
};

const KST = 9 * 3600000;
const minOfDay = (t) => Math.floor(((t + KST) % 86400000) / 60000); // KST 0시부터 분
const at = (h, m) => h * 60 + m;
export const kstDay = (t) => new Date(t + KST).toISOString().slice(0, 10);

// bars: 한 날의 1분봉 (오름차순, 07:30~10:40 KST 포함)
export function analyzeMorning(bars, s) {
  const B = bars.filter((b) => minOfDay(b.t) >= at(7, 30) && minOfDay(b.t) <= at(10, 40));
  const idx = (h, m) => B.findIndex((b) => minOfDay(b.t) >= at(h, m));
  const base = B.filter((b) => minOfDay(b.t) >= at(7, 30) && minOfDay(b.t) < at(8, 30));
  const pre = B.filter((b) => minOfDay(b.t) < at(9, 0));
  const i9 = idx(9, 0);
  if (base.length < 20 || !pre.length || i9 < 0 || B.length - i9 < 60) return { ok: false, reason: '데이터 부족' };
  const baseV = base.reduce((a, b) => a + b.v, 0) / base.length;
  const o9 = pre[pre.length - 1].c;
  const inWin = (b, h1, m1, h2, m2) => minOfDay(b.t) >= at(h1, m1) && minOfDay(b.t) < at(h2, m2);
  const surgeBars = B.filter((b) => inWin(b, 8, 50, 9, 10));
  const volMax = Math.max(0, ...surgeBars.map((b) => b.v));
  const volSurge = baseV > 0 && volMax >= baseV * 3;
  // 첫 상승 (9:00~9:15)
  const imp = B.map((b, i) => ({ b, i })).filter(({ b }) => inWin(b, 9, 0, 9, 15));
  let H1 = -Infinity, iH1 = -1;
  for (const { b, i } of imp) if (b.h > H1) { H1 = b.h; iH1 = i; }
  const rise1 = (H1 / o9 - 1) * 100;
  const until10 = B.map((b, i) => ({ b, i })).filter(({ b }) => minOfDay(b.t) < at(10, 0));
  let pattern = 'none', retr = null, newHigh = false;
  if (rise1 >= 2) {
    const after = until10.filter(({ i }) => i > iH1);
    let L1 = Infinity, iL1 = iH1;
    for (const { b, i } of after) if (b.l < L1) { L1 = b.l; iL1 = i; }
    retr = after.length ? (H1 - L1) / (H1 - o9) : 0;
    newHigh = after.some(({ b, i }) => i > iL1 && b.h > H1 * 1.002);
    if (newHigh && retr >= 0.3) pattern = 'second_leg';
    else if (retr >= 0.6 && !newHigh) pattern = 'spike_dump';
    else if (retr < 0.4) pattern = 'top_range';
    else pattern = 'chop';
  } else {
    const late = until10.filter(({ b }) => minOfDay(b.t) >= at(9, 15));
    if (late.some(({ b }) => b.h >= o9 * 1.02)) pattern = 'delayed';
  }
  const close10 = (B.find((b) => minOfDay(b.t) >= at(10, 0)) || B[B.length - 1]).c;
  const trades = [];
  const push = (rule, iSig) => { const t = simulateFrom(B, iSig + 1, s); if (t) trades.push({ rule, ...t }); };
  // 규칙 1: 첫 상승 추격
  { const hit = imp.find(({ b }) => b.c >= o9 * 1.02); if (hit) push('chase', hit.i); }
  // 규칙 2: 2차 상승 돌파 (진행 중 정보만 사용)
  if (rise1 >= 2) {
    let low = Infinity;
    for (const { b, i } of until10) {
      if (i <= iH1) continue;
      if (minOfDay(b.t) < at(9, 15) && b.h > H1) continue; // 9:15 전 고점 갱신은 첫 상승의 연장
      low = Math.min(low, b.l);
      const r = (H1 - low) / (H1 - o9);
      if (r >= 0.3 && b.c > H1) { push('second', i); break; }
    }
  }
  // 규칙 3: 고점 횡보 돌파
  if (rise1 >= 2) {
    const zoneLow = H1 - 0.4 * (H1 - o9);
    for (const { b, i } of until10) {
      const m = minOfDay(b.t);
      if (m < at(9, 25) || m >= at(9, 45) || i < 10) continue;
      const win = B.slice(i - 10, i);
      const lo = Math.min(...win.map((x) => x.l)), hi = Math.max(...win.map((x) => x.h));
      if (lo >= zoneLow && b.c > hi) { push('range', i); break; }
    }
  }
  // 규칙 4: 지연 상승
  if (rise1 < 2) {
    const hit = until10.find(({ b }) => minOfDay(b.t) >= at(9, 15) && b.c >= o9 * 1.01 && b.v >= baseV * 2);
    if (hit) push('delayed', hit.i);
  }
  return { ok: true, day: kstDay(B[i9].t), o9, baseV, volSurge, volMult: baseV > 0 ? volMax / baseV : null, rise1, retr, newHigh, pattern, ret10: (close10 / o9 - 1) * 100, trades };
}

// 분할 익절 계획 그대로: +tp1 50% / +tp2 나머지 / -sl / 10:30 시간 청산. 수수료·슬리피지 양방향 반영
export function simulateFrom(B, iEntry, s) {
  if (iEntry >= B.length) return null;
  const fee = s.feePct / 100, slip = s.slippagePct / 100, r1 = s.paperTp1SellRatio / 100;
  const e = B[iEntry].o * (1 + slip);
  const tp1 = e * (1 + s.tp1Pct / 100), tp2 = e * (1 + s.tp2Pct / 100), sl = e * (1 - s.slPct / 100);
  let left = 1, got = 0, done1 = false, exitKind = 'time', exitAt = null;
  for (let i = iEntry; i < B.length; i++) {
    const b = B[i];
    if (b.l <= sl) { got += left * sl * (1 - slip); left = 0; exitKind = done1 ? 'tp1+stop' : 'stop'; exitAt = b.t; break; }
    if (!done1 && b.h >= tp1) { got += r1 * tp1 * (1 - slip); left -= r1; done1 = true; }
    if (done1 && b.h >= tp2) { got += left * tp2 * (1 - slip); left = 0; exitKind = 'tp2'; exitAt = b.t; break; }
    if (minOfDay(b.t) >= at(10, 30)) { got += left * b.c * (1 - slip); left = 0; exitKind = done1 ? 'tp1+time' : 'time'; exitAt = b.t; break; }
  }
  if (left > 0) { const last = B[B.length - 1]; got += left * last.c * (1 - slip); exitKind = done1 ? 'tp1+time' : 'time'; exitAt = last.t; }
  const ret = (got * (1 - fee)) / (e * (1 + fee)) - 1; // 순수익률 (매수·매도 수수료, 슬리피지 반영)
  return { entryAt: B[iEntry].t, entry: e, exitKind, exitAt, ret: ret * 100 };
}

export function ruleStats(rets) {
  const n = rets.length;
  if (!n) return { n: 0 };
  let eq = 0, peak = 0, mdd = 0, streak = 0, maxStreak = 0;
  for (const r of rets) { eq += r; peak = Math.max(peak, eq); mdd = Math.min(mdd, eq - peak); if (r <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
  const wins = rets.filter((r) => r > 0), losses = rets.filter((r) => r <= 0);
  const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
  return { n, winRate: wins.length / n * 100, expectancy: eq / n, net: eq, pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null), mdd, maxLossStreak: maxStreak, avgWin: wins.length ? gw / wins.length : null, avgLoss: losses.length ? -gl / losses.length : null };
}

// ---------- 기록 (date|market 단위 1건, 성공·실패 모두) ----------
const KEY = 'morning9.cases';
export function loadCases() { return store.get(KEY, []); }
export function saveCases(cases) { store.set(KEY, cases.slice(-6000)); }
export function addCases(newOnes) {
  const cases = loadCases();
  const have = new Set(cases.map((c) => c.id));
  let added = 0;
  for (const c of newOnes) if (!have.has(c.id)) { cases.push(c); have.add(c.id); added++; }
  if (added) saveCases(cases.sort((a, b) => (a.day < b.day ? -1 : 1)));
  return added;
}
export function summarize(cases) {
  const ok = cases.filter((c) => c.ok !== false);
  const pat = {};
  for (const c of ok) {
    const g = pat[c.pattern] || (pat[c.pattern] = { n: 0, ret10: 0, surge: 0 });
    g.n++; g.ret10 += c.ret10; if (c.volSurge) g.surge++;
  }
  const rules = {};
  for (const k of Object.keys(RULES)) rules[k] = ruleStats(ok.flatMap((c) => c.trades.filter((t) => t.rule === k).sort((a, b) => a.entryAt - b.entryAt).map((t) => t.ret)));
  const surgeRules = {};
  for (const k of Object.keys(RULES)) surgeRules[k] = ruleStats(ok.filter((c) => c.volSurge).flatMap((c) => c.trades.filter((t) => t.rule === k).map((t) => t.ret)));
  return { cases: ok.length, days: new Set(ok.map((c) => c.day)).size, markets: new Set(ok.map((c) => c.market)).size, patterns: pat, rules, surgeRules };
}

// ---------- 과거 데이터 수집 + 분석 ----------
// markets: ['KRW-XXX'...], days: 최근 며칠 (오늘 10:40 이전이면 오늘 제외)
export async function runMorning9({ markets, days = 20, settings, onProgress, valid }) {
  const now = Date.now();
  const todayDone = minOfDay(now) >= at(10, 40);
  const list = [];
  for (let d = todayDone ? 0 : 1; d < days + (todayDone ? 0 : 1); d++) list.push(kstDay(now - d * 86400000));
  const out = [];
  let k = 0;
  for (const market of markets) {
    for (const day of list) {
      k++;
      const id = `${day}|${market}`;
      onProgress && onProgress(`${market} ${day}`, k / (markets.length * list.length));
      if (loadCases().some((c) => c.id === id)) continue; // 이미 기록된 날은 다시 받지 않음 (요청 절약)
      const to = new Date(Date.parse(day + 'T10:41:00+09:00')).toISOString().replace('.000Z', 'Z');
      let bars = [];
      try { bars = await fetchMinuteCandles(market, 1, 200, to, 8, valid); } catch (e) { continue; }
      const r = analyzeMorning(bars, settings);
      const c = r.ok ? { id, market, ...r, at: Date.now() } : { id, market, day, ok: false, reason: r.reason, at: Date.now() };
      out.push(c);
      addCases([c]);
    }
  }
  return out;
}
