// 신호 성과 추적: 신호 발생 시점 가격과 이후 가격 변화를 기록해 전략별 실제 성과를 검증한다.
// 주의: 앱이 화면에 떠 있는 동안 받은 실시간 시세(약 2초 간격 표본)로만 추적한다.
//       앱이 꺼져 있던 구간의 체크포인트는 "추적 불가"로 남기며 통계에서 제외한다.

import { store, roundTripCost } from './config.js';

export const CHECKPOINTS = [1, 3, 5, 15, 30, 60]; // 분
import { STRATEGIES } from './lab.js';
export const STRATEGY = Object.fromEntries([
  ...Object.entries(STRATEGIES).map(([k, v]) => [k, v.name]),
  ['inflowTick', '자금 유입 초기 (실시간 체결)'],
]);
const LATE_MS = 120000;

export class SignalTracker {
  constructor() {
    this.list = store.get('signals', []);
    this.lastSave = 0;
  }

  add(sig, settings) {
    const s = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      t: Date.now(),
      code: sig.code, name: sig.name, strategy: sig.strategy, tf: sig.tf ?? null, regime: sig.regime || 'side',
      volMult: sig.volMult ?? null, hour: new Date(Date.now() + 9 * 3600000).getUTCHours(), entered: !!sig.entered,
      score: sig.score ?? null, inflowScore: sig.inflowScore ?? null,
      price: sig.price,
      tp1: sig.tp1 ?? sig.price * (1 + settings.tp1Pct / 100),
      stop: sig.stop ?? sig.price * (1 - settings.slPct / 100),
      reasons: (sig.reasons || []).slice(0, 5),
      track: {}, max: sig.price, min: sig.price, firstHit: null, lastSeen: Date.now(), gaps: 0, done: false,
    };
    this.list.unshift(s);
    if (this.list.length > 1000) this.list.length = 1000;
    this.save(true);
    return s;
  }

  update(prices) {
    const now = Date.now();
    let changed = false;
    for (const s of this.list) {
      if (s.done) continue;
      const p = prices[s.code];
      const elapsed = now - s.t;
      if (now - s.lastSeen > LATE_MS) s.gaps++;
      if (!p) continue;
      s.lastSeen = now;
      if (elapsed <= 60 * 60000) {
        if (p > s.max) s.max = p;
        if (p < s.min) s.min = p;
        if (!s.firstHit) {
          if (p >= s.tp1) s.firstHit = 'tp1';
          else if (p <= s.stop) s.firstHit = 'stop';
        }
      }
      for (const m of CHECKPOINTS) {
        if (s.track[m] !== undefined) continue;
        if (elapsed >= m * 60000) {
          s.track[m] = elapsed - m * 60000 <= LATE_MS ? (p / s.price - 1) * 100 : null; // null = 추적 불가
          changed = true;
        }
      }
      if (elapsed > 61 * 60000) { s.done = true; changed = true; }
    }
    if (changed) this.save();
  }

  save(force) {
    if (!force && Date.now() - this.lastSave < 10000) return;
    this.lastSave = Date.now();
    store.set('signals', this.list);
  }

  clear() { this.list = []; this.save(true); }

  // 결과 1건의 순수익률: 60분 안에 익절가/손절가에 먼저 닿으면 그 값, 아니면 60분 뒤 가격 (비용 차감)
  outcome(x, cost) {
    if (x.firstHit === 'tp1') return (x.tp1 / x.price - 1) * 100 - cost;
    if (x.firstHit === 'stop') return (x.stop / x.price - 1) * 100 - cost;
    if (x.track[60] != null) return x.track[60] - cost;
    return null;
  }

  // 전략별 요약 (key: strategy 또는 strategy|regime 등). 수익률은 왕복 수수료·슬리피지 차감 후
  summary(settings, keyFn = (x) => x.strategy, filter = () => true) {
    const cost = roundTripCost(settings) * 100;
    const groups = {};
    for (const x of this.list) {
      if (!filter(x)) continue;
      const key = keyFn(x);
      const g = groups[key] || (groups[key] = { key, strategy: x.strategy, count: 0, tp1: 0, stop: 0, resolved: 0, ret: {}, n: {}, outcomes: [], mfe: 0, mae: 0, done: 0 });
      g.count++;
      if (x.firstHit) { g.resolved++; if (x.firstHit === 'tp1') g.tp1++; else g.stop++; }
      for (const m of CHECKPOINTS) {
        const v = x.track[m];
        if (v == null) continue;
        g.ret[m] = (g.ret[m] || 0) + (v - cost);
        g.n[m] = (g.n[m] || 0) + 1;
      }
      const o = this.outcome(x, cost);
      if (o != null) g.outcomes.push(o);
      if (x.done) { g.done++; g.mfe += (x.max / x.price - 1) * 100; g.mae += (x.min / x.price - 1) * 100; }
    }
    return Object.values(groups).map((g) => {
      const os = g.outcomes;
      const wins = os.filter((v) => v > 0), losses = os.filter((v) => v <= 0);
      const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
      return {
        ...g,
        avg: Object.fromEntries(CHECKPOINTS.map((m) => [m, g.n[m] ? g.ret[m] / g.n[m] : null])),
        tp1Rate: g.resolved ? (g.tp1 / g.resolved) * 100 : null,
        settled: os.length,
        expectancy: os.length ? os.reduce((a, b) => a + b, 0) / os.length : null,
        winRate: os.length ? wins.length / os.length * 100 : null,
        pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
        avgMfe: g.done ? g.mfe / g.done : null, avgMae: g.done ? g.mae / g.done : null,
      };
    });
  }
}
