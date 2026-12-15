// 과거 데이터 백테스트
// 오류 방지 원칙
//  1) 미래 데이터 참조 금지: i번째 봉이 "마감된 뒤" 계산한 신호로 i+1번째 봉 시가에 진입한다.
//     모든 지표는 i번째 봉까지의 데이터만 쓰는 누적 계산식이며, 저항선도 i-3번째 봉까지만 사용한다.
//  2) 같은 봉에서 손절가와 익절가가 모두 닿으면 손절이 먼저 일어난 것으로 본다(보수적).
//  3) 매수·매도 모두 수수료와 슬리피지를 반영한다.
//  4) 과최적화 방지: 앱에는 파라미터 자동 최적화 기능을 두지 않는다. 설정값 그대로 검증하고,
//     앞 70%(검증 구간 A)와 뒤 30%(검증 구간 B) 결과를 따로 보여 준다. 두 구간 결과가 크게 다르면 경고한다.
//  5) 실시간 점수의 체결 강도·호가 유동성 항목은 과거 데이터가 없어 제외하고, 나머지 항목으로 만든
//     "캔들 전용 점수"를 쓴다. 따라서 실시간 신호와 완전히 같지 않다.

import { fetchMinuteCandles } from './api.js';
import { sma, rsi, macd } from './indicators.js';
import { roundTripCost, kstDate, parseTiers } from './config.js';
import { maxDrawdown } from './trading.js';

export async function loadHistory(market, unit, total, onProgress) {
  let all = [];
  let to = null;
  const pages = Math.ceil(total / 200);
  for (let p = 0; p < pages; p++) {
    onProgress && onProgress(p, pages);
    const batch = await fetchMinuteCandles(market, unit, 200, to, 2);
    if (!batch.length) break;
    all = batch.concat(all.filter((c) => c.t > batch[batch.length - 1].t));
    to = new Date(batch[0].t).toISOString().replace('.000Z', 'Z');
    if (batch.length < 200) break;
  }
  onProgress && onProgress(pages, pages);
  // 중복 제거 및 정렬
  const map = new Map(all.map((c) => [c.t, c]));
  return [...map.values()].sort((a, b) => a.t - b.t);
}

export function runBacktest(candles, s, opts = {}) {
  const closes = candles.map((c) => c.c);
  const vols = candles.map((c) => c.v);
  const ma20 = sma(closes, 20), ma60 = sma(closes, 60);
  const m = macd(closes);
  const r = rsi(closes, 14);
  const volAvg30 = sma(vols, 30);
  const cost = roundTripCost(s);
  const threshold = (opts.threshold ?? s.candidateScore) * 0.75; // 캔들 전용 점수 만점 75점 기준으로 환산
  const trades = [];
  let equity = s.capital;
  const curve = [equity];
  let pos = null;
  let day = null;

  const startIdx = 65;
  for (let i = startIdx; i < candles.length - 1; i++) {
    const bar = candles[i];
    const d = kstDate(bar.t);
    if (!day || day.date !== d) day = { date: d, start: equity, sl: 0, halted: false, peak: 0 };

    // --- 보유 중이면 i번째 봉에서 청산 조건 확인 ---
    if (pos && i > pos.entryIdx - 1) {
      let exit = null;
      if (bar.l <= pos.stop) exit = { price: pos.stop, kind: 'stop' };
      else {
        if (!pos.tp1Done && bar.h >= pos.tp1) {
          const ratio = s.paperTp1SellRatio / 100;
          const pnl = sellPnl(pos, pos.tp1, ratio, s);
          equity += pnl; pos.realized += pnl; pos.qty *= (1 - ratio); pos.basis *= (1 - ratio); pos.tp1Done = true;
        }
        if (bar.h >= pos.tp2) exit = { price: pos.tp2, kind: 'tp2' };
      }
      if (exit) {
        const pnl = sellPnl(pos, exit.price, 1, s);
        equity += pnl; pos.realized += pnl;
        trades.push({ entryT: candles[pos.entryIdx].t, exitT: bar.t, entry: pos.entry, exit: exit.price, kind: exit.kind, pnl: pos.realized, idx: pos.entryIdx });
        if (exit.kind === 'stop') day.sl++; else if (pos.realized > 0) day.sl = 0;
        pos = null;
      }
    }

    // 일일 위험 규칙 (원금 대비)
    const dayPct = (equity - day.start) / s.capital * 100;
    day.peak = Math.max(day.peak, dayPct);
    if (dayPct <= -s.haltAtPct || day.sl >= s.maxConsecutiveSL || dayPct >= s.dailyTargetPct) day.halted = true;
    for (const [pk, fl] of parseTiers(s.profitTiers)) if (day.peak >= pk && dayPct <= fl) day.halted = true;

    curve.push(equity + (pos ? sellPnl(pos, bar.c, 1, s) : 0));
    if (pos || day.halted) continue;

    // --- i번째 봉 마감 기준 신호 계산 (i 이하 데이터만 사용) ---
    const price = bar.c;
    let score = 0;
    const vr = volAvg30[i - 5] ? avg(vols.slice(i - 4, i + 1)) / volAvg30[i - 5] : 0;
    score += clamp01((vr - 1) / 2) * 15;
    const q15 = sumQ(candles, i - 14, i), q60 = sumQ(candles, i - 74, i - 15) / 4;
    score += q60 > 0 ? clamp01((q15 / q60 - 1) / 1.5) * 10 : 0;
    let tr = 0;
    if (ma20[i] && price > ma20[i]) tr += 5;
    if (ma20[i] && ma60[i] && ma20[i] > ma60[i]) tr += 5;
    if (ma20[i] && ma20[i - 5] && ma20[i] > ma20[i - 5]) tr += 3;
    if (m.hist[i] !== null && m.hist[i] > 0) tr += 2;
    score += tr;
    const resist = Math.max(...candles.slice(Math.max(0, i - 40), i - 2).map((c) => c.h));
    const lastVr = volAvg30[i - 1] ? vols[i] / volAvg30[i - 1] : 0;
    const breakout = price > resist && (price / resist - 1) * 100 <= 1.5 && lastVr >= 1.5;
    if (breakout) score += 10;
    else if ((resist / price - 1) * 100 <= 0.3 && resist >= price) score += 4;
    if (ma20[i] && ma60[i] && ma20[i] > ma60[i]) {
      const low10 = Math.min(...candles.slice(i - 9, i + 1).map((c) => c.l));
      if (Math.abs(low10 / ma20[i] - 1) * 100 <= 0.5) {
        score += 5;
        if (bar.c > bar.o) score += 2;
        if (r[i - 2] !== null && r[i - 2] < 45 && r[i] >= 45) score += 3;
      }
    }
    const rr = (s.tp1Pct / 100 - cost) / (s.slPct / 100 + cost);
    score += clamp01((rr - 1) / 1.5) * 15;
    const overheat = r[i] !== null && r[i] >= 80;

    if (score >= threshold && rr >= s.minRR && !overheat) {
      const next = candles[i + 1];
      const entry = next.o; // 다음 봉 시가 진입
      const remaining = Math.max(0, s.capital * s.haltAtPct / 100 + Math.min(0, equity - day.start));
      const lossPct = s.slPct / 100 + cost;
      let size = Math.min(s.firstEntry, remaining * s.riskPerTradePct / 100 / lossPct);
      if (dayPct <= -s.reduceAtPct) size *= s.reduceRatio / 100;
      if (size < 5000) continue;
      const exec = entry * (1 + s.slippagePct / 100);
      const fee = size * s.feePct / 100;
      equity -= fee;
      pos = {
        entryIdx: i + 1, entry, qty: size / exec, basis: size, realized: -fee,
        stop: entry * (1 - s.slPct / 100), tp1: entry * (1 + s.tp1Pct / 100), tp2: entry * (1 + s.tp2Pct / 100), tp1Done: false, score,
      };
    }
  }
  // 마지막 봉 종가로 미청산 포지션 정리
  if (pos) {
    const lastBar = candles[candles.length - 1];
    const pnl = sellPnl(pos, lastBar.c, 1, s);
    equity += pnl; pos.realized += pnl;
    trades.push({ entryT: candles[pos.entryIdx].t, exitT: lastBar.t, entry: pos.entry, exit: lastBar.c, kind: 'end', pnl: pos.realized, idx: pos.entryIdx });
  }
  curve.push(equity);

  const split = Math.floor(startIdx + (candles.length - startIdx) * 0.7);
  return {
    bars: candles.length,
    from: candles[0]?.t, to: candles[candles.length - 1]?.t,
    all: summarize(trades, s.capital, curve),
    partA: summarize(trades.filter((t) => t.idx < split), s.capital),
    partB: summarize(trades.filter((t) => t.idx >= split), s.capital),
    trades,
    curve,
    splitT: candles[split]?.t,
  };
}

// 바이앤홀드가 아닌 매매 수익 기준 요약
function summarize(trades, capital, curve) {
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const total = trades.reduce((a, t) => a + t.pnl, 0);
  let eq = capital; const c = [capital];
  for (const t of trades) { eq += t.pnl; c.push(eq); }
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0), grossLoss = -losses.reduce((a, t) => a + t.pnl, 0);
  return {
    count: trades.length,
    total,
    ret: (total / capital) * 100,
    winRate: trades.length ? (wins.length / trades.length) * 100 : null,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    mdd: maxDrawdown(curve || c),
  };
}

function sellPnl(pos, price, ratio, s) {
  const exec = price * (1 - s.slippagePct / 100);
  const gross = pos.qty * ratio * exec;
  return gross - gross * s.feePct / 100 - pos.basis * ratio;
}

function avg(a) { return a.reduce((x, y) => x + y, 0) / (a.length || 1); }
function sumQ(c, a, b) { let s = 0; for (let i = Math.max(0, a); i <= b; i++) s += c[i].q; return s; }
function clamp01(x) { return Math.max(0, Math.min(1, x)); }
