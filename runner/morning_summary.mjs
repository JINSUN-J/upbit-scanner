// 오전 9시 시장 분석 요약 — 실제 기록(morning-live, 08:30~10:00 1분 스냅숏)과 MORNING 9 과거 검증에서만 만든다.
// 기록이 없거나 모자라면 숫자를 지어내지 않고 「기록 부족」으로 표시한다.
import { PATTERNS, RULES, ruleStats, summarize } from '../js/morning9.js';

export function summarizeLive(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r || !r.code || r.price == null) continue;
    let g = by.get(r.code);
    if (!g) by.set(r.code, (g = { code: r.code, ref: null, end: null, max: null, maxHm: null, firstDeep: null, trades: 0, buy: 0, sell: 0 }));
    if (r.hm < '09:00') g.ref = r.price;
    else if (r.hm <= '10:00') {
      g.end = r.price;
      if (g.max == null || r.price > g.max) { g.max = r.price; g.maxHm = r.hm; }
      g.trades += r.trades || 0; g.buy += r.buyKRW || 0; g.sell += r.sellKRW || 0;
    }
    if (r.deep && !g.firstDeep) g.firstDeep = r.hm;
  }
  const mins = new Set(rows.map((r) => r.hm));
  const gapMins = new Set(rows.filter((r) => r.feedOk === false).map((r) => r.hm));
  const list = [...by.values()].filter((g) => g.ref && g.end).map((g) => ({
    code: g.code, chg: (g.end / g.ref - 1) * 100, maxRise: (g.max / g.ref - 1) * 100, maxHm: g.maxHm,
    firstDeep: g.firstDeep, caught: !!(g.firstDeep && g.maxHm && g.firstDeep <= g.maxHm), tradeKRW: g.buy + g.sell, buyPct: g.buy + g.sell > 0 ? (g.buy / (g.buy + g.sell)) * 100 : null,
  }));
  if (!list.length) return { ok: false, reason: '오전 실시간 기록이 없거나 9시 전·후 가격이 모자람', minutes: mins.size };
  const sorted = [...list].sort((a, b) => a.chg - b.chg);
  const median = sorted[Math.floor(sorted.length / 2)].chg;
  const btc = list.find((x) => x.code === 'KRW-BTC');
  const surgers = list.filter((x) => x.maxRise >= 5).sort((a, b) => b.maxRise - a.maxRise);
  return {
    ok: true, markets: list.length, minutes: mins.size, gapMinutes: gapMins.size,
    up: list.filter((x) => x.chg > 0).length, down: list.filter((x) => x.chg < 0).length, median, btc: btc ? btc.chg : null,
    surgeCount: surgers.length, caughtCount: surgers.filter((x) => x.caught).length,
    topRise: [...list].sort((a, b) => b.maxRise - a.maxRise).slice(0, 10),
    topDrop: sorted.slice(0, 5),
  };
}

export function summarizeM9(cases, day) {
  const today = cases.filter((c) => c.day === day && c.ok !== false);
  const pat = {};
  for (const c of today) pat[c.pattern] = (pat[c.pattern] || 0) + 1;
  const rulesToday = {};
  for (const k of Object.keys(RULES)) rulesToday[k] = ruleStats(today.flatMap((c) => c.trades.filter((t) => t.rule === k).map((t) => t.ret)));
  const all = summarize(cases);
  return {
    today: { n: today.length, patterns: Object.entries(pat).map(([k, n]) => ({ key: k, label: PATTERNS[k] || k, n })).sort((a, b) => b.n - a.n), rules: rulesToday },
    past: { cases: all.cases, days: all.days, rules: Object.fromEntries(Object.entries(all.rules).map(([k, r]) => [k, { label: RULES[k], ...r }])) },
  };
}
