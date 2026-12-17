// 계좌·포지션·손익·위험 관리
// 두 종류의 계좌를 같은 규칙으로 계산한다.
//  - paper(모의투자): 가상 체결. 손실 제한·수익 보호·익절·손절을 자동 실행
//  - real(실전 보유 기록): 사용자가 업비트에서 직접 체결한 내역을 기록. 앱은 알림만 보내고 주문하지 않는다
// 모든 손익은 수수료와 슬리피지를 반영하고, 미실현 손익은 "지금 시장가로 정리하면 받을 금액" 기준으로 계산한다.

import { store, kstDate, parseTiers } from './config.js';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export class Account {
  constructor(id, settings) {
    this.id = id;
    this.simulated = id !== 'real'; // real만 사용자가 입력한 실제 체결가 사용
    const saved = store.get('account.' + id, null);
    if (saved) Object.assign(this, saved);
    else this.reset(settings);
  }

  reset(settings) {
    // 모의 계좌(paper·PATTERN)는 모의투자 운용 원금, 실전 기록은 투자 원금
    const cap = this.simulated ? (settings.paperCapital || settings.capital) : settings.capital;
    this.initialCapital = cap;
    this.cash = cap;
    this.positions = {};
    this.trades = [];
    this.closed = [];          // 정리 완료 포지션 요약
    this.cancels = [];         // 체결 지연 후 재검증에서 취소된 진입 (사유 기록)
    this.equityHistory = [];
    this.day = null;           // 당일 상태
    this.save();
  }

  save() {
    const { id, initialCapital, cash, positions, closed, equityHistory, day } = this;
    if (!this.cancels) this.cancels = [];
    if (this.cancels.length > 500) this.cancels.splice(0, this.cancels.length - 500);
    // 저장 공간 보호: 매매 이력은 최근 3000건 보존
    if (this.trades.length > 3000) this.trades.splice(0, this.trades.length - 3000);
    store.set('account.' + this.id, { id, initialCapital, cash, positions, trades: this.trades, closed, equityHistory, day, cancels: this.cancels, shadowHalts: this.shadowHalts || [], ...(this.sessionEnd ? { sessionEnd: this.sessionEnd } : {}) });
  }

  // 지금 시장가로 정리할 때의 순수령액
  liquidationValue(pos, price, s) {
    const exec = price * (1 - s.slippagePct / 100);
    const gross = pos.qty * exec;
    return gross - gross * s.feePct / 100;
  }

  unrealized(prices, s) {
    let total = 0;
    for (const pos of Object.values(this.positions)) {
      const p = prices[pos.code] || pos.lastPrice || pos.avgPrice;
      total += this.liquidationValue(pos, p, s) - pos.costBasis;
    }
    return total;
  }

  equity(prices, s) {
    let v = this.cash;
    for (const pos of Object.values(this.positions)) {
      const p = prices[pos.code] || pos.lastPrice || pos.avgPrice;
      v += this.liquidationValue(pos, p, s);
    }
    return v;
  }

  // 매수. paper는 현재가+슬리피지로 체결, real은 사용자가 입력한 실제 체결가 사용
  buy({ code, name, price, amount, plan, score, reason, book }, s) {
    const existing = this.positions[code];
    if (existing) {
      const liq = this.liquidationValue(existing, price, s);
      if (liq < existing.costBasis) throw new Error('물타기 금지: 손실 중인 종목은 추가 매수할 수 없습니다.');
    }
    // v1.9.1: book=true → 호가 소진 평균가(스프레드·깊이 이미 반영)이므로 슬리피지를 다시 더하지 않음 (중복 차감 수정)
    const exec = this.simulated && !book ? price * (1 + s.slippagePct / 100) : price;
    const fee = amount * s.feePct / 100;
    if (this.simulated && amount + fee > this.cash + 1) throw new Error('가상 현금이 부족합니다.');
    const qty = amount / exec;
    this.cash -= amount + fee;
    const now = Date.now();
    // v1.1.0: 손절·익절은 분석 계획가가 아니라 실제 체결 평균가 기준으로 고정, 보유 수량과 연동
    // 손절·익절 비율과 1차 익절 후 방식은 진입 시점 값으로 고정 (보유 중 설정을 바꿔도 그대로)
    const fixPlan = (p) => {
      if (p.slPct == null) { p.slPct = s.slPct; p.tp1Pct = s.tp1Pct; p.tp2Pct = s.tp2Pct; p.afterTp1 = s.afterTp1Mode || 'keep'; }
      p.stop = p.avgPrice * (1 - p.slPct / 100); p.tp1 = p.avgPrice * (1 + p.tp1Pct / 100); p.tp2 = p.avgPrice * (1 + p.tp2Pct / 100);
      if (p.tp1Done) adjustAfterTp1(p);
      p.planBasis = '체결 평균가 ' + p.avgPrice;
    };
    if (existing) {
      existing.avgPrice = (existing.avgPrice * existing.qty + exec * qty) / (existing.qty + qty);
      existing.qty += qty;
      existing.costBasis += amount + fee;
      existing.invested = (existing.invested || 0) + amount + fee;
      fixPlan(existing);
    } else {
      this.positions[code] = {
        id: uid(), code, name, qty, avgPrice: exec, costBasis: amount + fee, invested: amount + fee, openedAt: now, strategy: plan && plan.strategy || null,
        cfg: plan && plan.cfg || null, regime: plan && plan.regime || null, eligible: !!(plan && plan.eligible),
        entryPlanPrice: plan ? plan.entry : exec,
        tp1Done: false, lastPrice: price, score: score ?? null, alerts: {},
      };
      fixPlan(this.positions[code]);
    }
    const pos = this.positions[code];
    this.trades.push({ id: uid(), posId: pos.id, time: now, code, name, side: 'buy', price: exec, qty, amount, fee, reason: reason || '수동 매수', score: score ?? null });
    this.save();
    return pos;
  }

  // 매도 (ratio: 0~1). real은 사용자가 입력한 실제 체결가 사용
  sell(code, price, ratio, reason, kind, s, opts = {}) {
    const pos = this.positions[code];
    if (!pos) throw new Error('보유하지 않은 종목입니다.');
    const r = Math.max(0, Math.min(1, ratio));
    const qty = pos.qty * r;
    const exec = this.simulated && !opts.book ? price * (1 - s.slippagePct / 100) : price;
    const gross = qty * exec;
    const fee = gross * s.feePct / 100;
    const basis = pos.costBasis * r;
    const pnl = gross - fee - basis;
    this.cash += gross - fee;
    pos.qty -= qty;
    pos.costBasis -= basis;
    pos.realized = (pos.realized || 0) + pnl;
    const now = Date.now();
    this.trades.push({ id: uid(), posId: pos.id, time: now, code, name: pos.name, side: 'sell', price: exec, qty, amount: gross, fee, pnl, reason, kind: kind || 'manual' });
    if (r >= 0.999 || pos.qty * exec < 5000) {
      // 업비트 최소 주문 금액(5,000원) 미만 잔량은 함께 정리한 것으로 처리
      if (pos.qty > 0) { this.cash += this.liquidationValue(pos, price, s); pos.realized += this.liquidationValue(pos, price, s) - pos.costBasis; }
      this.closed.push({ posId: pos.id, code, name: pos.name, openedAt: pos.openedAt, closedAt: now, pnl: pos.realized, invested: pos.invested || 0, ret: pos.invested ? pos.realized / pos.invested : 0, lastKind: kind || 'manual', strategy: pos.strategy || null, cfg: pos.cfg || null, regime: pos.regime || null, eligible: !!pos.eligible });
      if (this.closed.length > 3000) this.closed.splice(0, this.closed.length - 3000);
      delete this.positions[code];
      if (this.day) {
        if (kind === 'stop') this.day.consecutiveSL = (this.day.consecutiveSL || 0) + 1;
        else if (pos.realized > 0) this.day.consecutiveSL = 0;
      }
    }
    this.save();
    return pnl;
  }

  snapshot(prices, s) {
    const e = this.equity(prices, s);
    const last = this.equityHistory[this.equityHistory.length - 1];
    if (!last || Date.now() - last.t > 60000) {
      this.equityHistory.push({ t: Date.now(), e: Math.round(e) });
      if (this.equityHistory.length > 6000) this.equityHistory.splice(0, this.equityHistory.length - 6000);
      this.save(); // 1분에 한 번
    }
  }

  stats(prices, s) {
    const equity = this.equity(prices, s);
    const unreal = this.unrealized(prices, s);
    const realized = this.trades.filter((t) => t.side === 'sell').reduce((a, t) => a + t.pnl, 0);
    const wins = this.closed.filter((c) => c.pnl > 0);
    const losses = this.closed.filter((c) => c.pnl <= 0);
    const avgWin = wins.length ? wins.reduce((a, c) => a + c.pnl, 0) / wins.length : 0;
    const avgLoss = losses.length ? losses.reduce((a, c) => a + c.pnl, 0) / losses.length : 0;
    const curve = this.equityHistory.map((x) => x.e).concat([equity]);
    const mdd = maxDrawdown(curve);
    // 일별 수익률: 날짜별 마지막 평가금액 기준
    const byDay = {};
    for (const x of this.equityHistory) byDay[kstDate(x.t)] = x.e;
    byDay[kstDate()] = equity;
    const days = Object.keys(byDay).sort();
    let prev = this.initialCapital;
    const daily = days.map((d) => { const r = (byDay[d] / prev - 1) * 100; prev = byDay[d]; return { date: d, equity: byDay[d], ret: r }; });
    const exp = (arr) => (arr.length ? arr.reduce((a, c) => a + (c.ret || 0), 0) / arr.length * 100 : null);
    const gw = wins.reduce((a, c) => a + c.pnl, 0), gl = -losses.reduce((a, c) => a + c.pnl, 0);
    let streak = 0, maxStreak = 0;
    for (const c of this.closed) { if (c.pnl <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
    const half = Math.floor(this.closed.length / 2);
    const avgWinR = wins.length ? wins.reduce((a, c) => a + (c.ret || 0), 0) / wins.length : 0;
    const avgLossR = losses.length ? -losses.reduce((a, c) => a + (c.ret || 0), 0) / losses.length : 0;
    return {
      expectancy: exp(this.closed),
      expFirst: exp(this.closed.slice(0, half)), expSecond: exp(this.closed.slice(half)),
      pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      avgRR: avgLossR > 0 ? avgWinR / avgLossR : null,
      maxLossStreak: maxStreak,
      fees: this.trades.reduce((a, t) => a + (t.fee || 0), 0),
      equity, unreal, realized,
      cumRet: (equity / this.initialCapital - 1) * 100,
      winRate: this.closed.length ? (wins.length / this.closed.length) * 100 : null,
      closedCount: this.closed.length, avgWin, avgLoss, mdd, daily,
    };
  }
}

export function maxDrawdown(curve) {
  let peak = -Infinity, mdd = 0;
  for (const v of curve) {
    if (v > peak) peak = v;
    if (peak > 0) mdd = Math.min(mdd, (v / peak - 1) * 100);
  }
  return mdd;
}

// ---------- 일일 위험 관리 ----------
// 기준: 원금 대비 당일 손익률 = (현재 평가금액 - 당일 시작 평가금액) ÷ 원금
// 반환값의 actions: 'liquidate'(전량 정리), 'emergency'(비상 경고) 등
export function evaluateRisk(account, prices, s) {
  const today = kstDate();
  const equity = account.equity(prices, s);
  if (!account.day || account.day.date !== today) {
    account.day = { date: today, startEquity: equity, peakPct: 0, consecutiveSL: 0, halted: false, haltReason: '', level: 'normal', fired: {} };
    account.save();
  }
  const d = account.day;
  const pnl = equity - d.startEquity;
  const pct = (pnl / s.capital) * 100;
  let dirty = false;
  if (pct > d.peakPct + 0.01) { d.peakPct = pct; dirty = true; } else if (pct > d.peakPct) d.peakPct = pct;

  const events = [];
  let level = 'normal';
  let sizeMultiplier = 1;
  const halt = (reason, liquidate, key) => {
    if (!d.halted) { d.halted = true; d.haltReason = reason; }
    if (liquidate) d.liquidatePending = true; // 신선한 가격이 생길 때까지 정리를 계속 시도
    if (!d.fired[key]) { d.fired[key] = Date.now(); events.push({ key, reason, liquidate }); }
  };

  if (pct <= -s.reduceAtPct) { level = 'reduce'; sizeMultiplier = s.reduceRatio / 100; if (!d.fired.reduce) { d.fired.reduce = Date.now(); events.push({ key: 'reduce', reason: `일일 손실 -${s.reduceAtPct}% 도달 — 신규 진입 비중 ${s.reduceRatio}%로 축소`, liquidate: false }); } }
  if (pct <= -s.haltAtPct) { level = 'halt'; halt(`일일 손실 -${s.haltAtPct}% 도달 — 신규 매매 중단, 보유 포지션 정리`, true, 'halt'); }
  if (pct <= -s.emergencyAtPct) { level = 'emergency'; d.liquidatePending = true; if (!d.fired.emergency) { d.fired.emergency = Date.now(); events.push({ key: 'emergency', reason: `비상: 일일 손실 -${s.emergencyAtPct}% 도달 — 즉시 전량 청산 확인`, liquidate: true }); } }
  if ((d.consecutiveSL || 0) >= s.maxConsecutiveSL) halt(`연속 ${s.maxConsecutiveSL}회 손절 — 당일 매매 종료`, false, 'streak');
  if (pct >= s.dailyTargetPct) halt(`일일 목표 +${s.dailyTargetPct}% 달성 — 당일 매매 종료, 수익 확정`, true, 'target');
  for (const [peak, floor] of parseTiers(s.profitTiers)) {
    if (d.peakPct >= peak && pct <= floor) halt(`수익 보호: 당일 최고 +${peak}% 달성 후 +${floor}%까지 하락 — 매매 종료`, true, 'tier' + peak);
  }
  if (d.halted && level === 'normal') level = 'halted';
  if (d.level !== level) dirty = true;
  d.level = level;
  if (dirty || events.length) account.save(); // 변경이 있을 때만 저장 (아이폰 저장소 부하 방지)

  // 다음 수익 보호선 안내
  const tiers = parseTiers(s.profitTiers);
  const active = tiers.filter(([p]) => d.peakPct >= p).pop();
  return {
    pnl, pct, peakPct: d.peakPct, level, sizeMultiplier: d.halted ? 0 : sizeMultiplier,
    halted: d.halted, haltReason: d.haltReason, consecutiveSL: d.consecutiveSL || 0,
    protectFloor: active ? active[1] : null, events, liquidatePending: !!d.liquidatePending,
  };
}

// 보유 포지션별 익절·손절 판정
// paper 계좌에서는 자동 실행, real 계좌에서는 알림만 생성
// 1차 익절 후 나머지 물량 손절선: keep(최초 손절 유지) / be(본전=평균 체결가) / trail(최고가 × (1−손절%))
export function adjustAfterTp1(pos) {
  const sl = (pos.slPct ?? 2) / 100;
  if (pos.afterTp1 === 'be') pos.stop = Math.max(pos.stop, pos.avgPrice);
  else if (pos.afterTp1 === 'trail') pos.stop = Math.max(pos.stop, (pos.high || pos.avgPrice) * (1 - sl));
}

export function checkPositions(account, prices, s) {
  const out = [];
  for (const pos of Object.values(account.positions)) {
    const price = prices[pos.code];
    if (!price) continue;
    pos.lastPrice = price;
    pos.high = Math.max(pos.high || pos.avgPrice, price);
    if (pos.tp1Done) adjustAfterTp1(pos);
    if (price <= pos.stop) out.push({ pos, kind: 'stop', price, ratio: 1, reason: `손절가 ${fmt(pos.stop)} 도달` });
    else if (price >= pos.tp2) out.push({ pos, kind: 'tp2', price, ratio: 1, reason: `2차 익절가 ${fmt(pos.tp2)} 도달` });
    else if (!pos.tp1Done && price >= pos.tp1) out.push({ pos, kind: 'tp1', price, ratio: s.paperTp1SellRatio / 100, reason: `1차 익절가 ${fmt(pos.tp1)} 도달` });
  }
  return out;
}

function fmt(p) { return Number(p).toLocaleString('ko-KR', { maximumFractionDigits: p < 100 ? 4 : 0 }); }

// CSV 내보내기 (엑셀 한글 깨짐 방지용 BOM 포함)
export function tradesToCsv(trades, label) {
  const head = ['구분', '시간', '종목', '심볼', '매수/매도', '체결가', '수량', '거래금액', '수수료', '실현손익', '사유'];
  const rows = trades.map((t) => [
    label, new Date(t.time).toLocaleString('ko-KR'), t.name, t.code, t.side === 'buy' ? '매수' : '매도',
    t.price, t.qty, Math.round(t.amount), Math.round(t.fee), t.pnl != null ? Math.round(t.pnl) : '', t.reason || '',
  ]);
  return '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
