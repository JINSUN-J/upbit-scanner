// 3차 연구 (v1.6.0) — 실제 주문 없음. 기존 57개 계좌와 완전히 분리된 가상 비교.
//
// 같은 신호(지정가 연구 기록 1건 = 같은 종목 60초 안 중복 신호 1건)를 여러 「변형」에 동시에 적용한다.
// 모든 변형 공통: 1회 2만 원 · 수수료 0.05% · 익절 +3% 절반 / +5% 나머지 · 연구용 최대 보유 120분 · 변형마다 같은 종목 1포지션.
// 청산 체결 = 매수 호가 잔량 소진 평균가 (잔량 부족분 최저 호가 -3%, 호가 없음 판정가 -0.5%) — 지정가 연구와 같은 보수적 규칙.
//
// [P2 개선안] A 대조군 · B 손절 시 신호 무효화 · C 급락 직후 신규 매수 제한 · D 중간가 지정가(60초) · E D+추격 제한 · F 전부 결합
// [손절 연구] −2(=A)/−3/−4/−5% 고정 · ATR(5분봉 14, 1.5배, 1.5~5%) · 지지선(진입 전 30분 최저 −0.2%, 1.5~5%)+추세 붕괴
//            · G 유동적(−1% 근거 확인, −2%부터 구조·체결 흐름, −5% 강제, 순간 급락·유동성 붕괴 긴급 청산). 각각 신호 무효화 적용 전/후.
// 손절 기준은 「발동 기준」이며 실제 체결 손실을 그 이내로 보장하지 않는다 (호가 잔량으로 체결가 계산).
import { marketSellSim } from './guard.js';

export const R3 = { amount: 20000, feePct: 0.05, maxHoldMin: 120, tp1: 3, tp1Ratio: 0.5, tp2: 5, quietMin: 15, anti: 0.5,
  crash: { fromHi10: -6, chg1: -3, blockMin: 30 }, flash: { drop10s: -3, spreadPct: 2, depthFrac: 0.2 }, postMin: 120, keep: 6000 };

const STOP_LABEL = { f2: '−2% 고정', f3: '−3% 고정', f4: '−4% 고정', f5: '−5% 고정', atr: 'ATR 변동성', sup: '지지선·추세 붕괴', g: '유동적 + −5% 강제 + 긴급' };
const base = {
  A: { entry: 'mkt', stop: 'f2', label: 'A 대조군 (시장가 · −2%)' },
  B: { entry: 'mkt', stop: 'f2', inv: 1, label: 'B 신호 무효화만' },
  C: { entry: 'mkt', stop: 'f2', crash: 1, label: 'C 급락 직후 매수 제한만' },
  D: { entry: 'mid60', stop: 'f2', label: 'D 중간가 지정가만 (60초)' },
  E: { entry: 'mid60', stop: 'f2', anti: 1, label: 'E 중간가 지정가 + 추격 제한' },
  F: { entry: 'mid60', stop: 'f2', anti: 1, inv: 1, crash: 1, label: 'F 모든 개선안 결합' },
};
for (const s of ['f3', 'f4', 'f5', 'atr', 'sup', 'g']) {
  base['s_' + s] = { entry: 'mkt', stop: s, label: `손절 ${STOP_LABEL[s]}` };
  base['s_' + s + 'i'] = { entry: 'mkt', stop: s, inv: 1, label: `손절 ${STOP_LABEL[s]} + 신호 무효화` };
}
export const R3_VARIANTS = base;
export const R3_P2 = ['A', 'B', 'C', 'D', 'E', 'F'];
// 손절 비교표: A = −2% (무효화 전), B = −2% (무효화 후)
export const R3_STOP_ROWS = [['f2', 'A', 'B'], ...['f3', 'f4', 'f5', 'atr', 'sup', 'g'].map((s) => [s, 's_' + s, 's_' + s + 'i'])];
export { STOP_LABEL };

export function r3New() { return { start: Date.now(), pos: [], done: [], inv: {}, lastSig: {}, crashUntil: {}, seq: 0, skips: {} }; }
export function r3Load(o) { const s = o && o.pos ? o : r3New(); s.inv = s.inv || {}; s.lastSig = s.lastSig || {}; s.crashUntil = s.crashUntil || {}; s.skips = s.skips || {}; return s; }
export function r3Persist(S) { return { start: S.start, pos: S.pos, done: S.done.slice(-R3.keep), inv: S.inv, lastSig: S.lastSig, crashUntil: S.crashUntil, seq: S.seq, skips: S.skips }; }

// 신호 1건 관찰 → 같은 종목 직전 신호와의 간격(ms) 반환. 간격이 15분 이상이면 「신호 조건이 한 번 꺼졌다 다시 켜진 새 신호」로 본다.
export function r3NoteSignal(S, code, t) { const prev = S.lastSig[code]; S.lastSig[code] = t; return prev == null ? Infinity : t - prev; }

// 급락 직후 판정: 최근 10분 최고가 대비 −6% 이하 또는 1분 전 대비 −3% 이하 → 이후 30분 신규 매수 제한
export function crashCheck(S, code, ticks, price, now) {
  if (S.crashUntil[code] && now < S.crashUntil[code]) return { flag: true, why: '급락 감지 후 30분 이내' };
  let hi = 0, p60 = null;
  for (const t of ticks || []) {
    if (now - t[0] <= 600000 && t[0] <= now) hi = Math.max(hi, t[3]);
    if (now - t[0] >= 60000) p60 = t[3];
  }
  const fromHi = hi > 0 ? (price / hi - 1) * 100 : null, chg1 = p60 ? (price / p60 - 1) * 100 : null;
  if ((fromHi != null && fromHi <= R3.crash.fromHi10) || (chg1 != null && chg1 <= R3.crash.chg1)) {
    S.crashUntil[code] = now + R3.crash.blockMin * 60000;
    return { flag: true, why: `10분 고점 대비 ${fromHi == null ? '-' : fromHi.toFixed(1)}% · 1분 ${chg1 == null ? '-' : chg1.toFixed(1)}%` };
  }
  return { flag: false, fromHi, chg1 };
}

function atr5Pct(c1) {
  if (!c1 || c1.length < 75) return null;
  const bars = [];
  const src = c1.slice(-76, -1); // 진행 중인 1분봉 제외
  for (let i = 0; i + 5 <= src.length; i += 5) { const g = src.slice(i, i + 5); bars.push({ h: Math.max(...g.map((x) => x.h)), l: Math.min(...g.map((x) => x.l)), c: g[4].c }); }
  let s = 0, n = 0;
  for (let i = 1; i < bars.length; i++) { s += Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c)); n++; }
  const last = bars[bars.length - 1].c;
  return n && last > 0 ? (s / n / last) * 100 : null;
}
function low30(c1, now) {
  if (!c1 || !c1.length) return null;
  const xs = c1.filter((b) => b.t < Math.floor(now / 60000) * 60000 && now - b.t <= 31 * 60000);
  return xs.length >= 10 ? Math.min(...xs.map((b) => b.l)) : null;
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 지정가 연구 기록(rec)이 만들어진 직후 호출. ctx: { pre15, gapMs, crash, c1, now, bidVal5 }
export function r3Open(S, rec, ctx) {
  const out = [];
  for (const [v, cfg] of Object.entries(R3_VARIANTS)) {
    const skip = (why) => { S.skips[v] = S.skips[v] || {}; S.skips[v][why] = (S.skips[v][why] || 0) + 1; };
    if (ctx.pre15 == null) { skip('추격 판정 불가(수집 20분 미만)'); continue; } // 모든 변형이 같은 신호 집합을 쓰도록 공통 적용
    if (S.pos.some((p) => p.v === v && p.code === rec.code)) { skip('같은 종목 보유·대기 중'); continue; }
    if (cfg.anti && !(ctx.pre15 <= R3.anti)) { skip('추격 제한'); continue; }
    if (cfg.inv) {
      const iv = S.inv[v] && S.inv[v][rec.code];
      if (iv != null) {
        if (ctx.gapMs >= R3.quietMin * 60000 && rec.t - iv >= 0) delete S.inv[v][rec.code];
        else { skip('손절로 무효화된 신호'); continue; }
      }
    }
    if (cfg.crash && ctx.crash && ctx.crash.flag) { skip('급락 직후 매수 제한'); continue; }
    const p = { id: rec.id + ':' + v, v, rid: rec.id, code: rec.code, name: rec.name, src: rec.src, t: rec.t, state: 'pending', pre15: ctx.pre15,
      atr: cfg.stop === 'atr' ? atr5Pct(ctx.c1) : null, low30: cfg.stop === 'sup' || cfg.stop === 'g' ? low30(ctx.c1, ctx.now) : null, bidVal0: ctx.bidVal5 || null };
    S.pos.push(p); out.push(p);
  }
  return out;
}

function stopDist(p, cfg) {
  if (cfg.stop[0] === 'f') return Number(cfg.stop.slice(1));
  if (cfg.stop === 'atr') return p.atr ? clamp(p.atr * 1.5, 1.5, 5) : 3; // ATR 계산 불가(1분봉 부족) → 3% 대체, 기록함
  if (cfg.stop === 'sup') return p.low30 ? clamp((1 - (p.low30 * 0.998) / p.entry) * 100, 1.5, 5) : 3;
  return 5; // G: 강제 손절 −5%
}

function ema(xs, n) { const k = 2 / (n + 1); let e = xs[0]; const out = [e]; for (let i = 1; i < xs.length; i++) { e = xs[i] * k + e * (1 - k); out.push(e); } return out; }

// 체결 흐름 (최근 ms, 매수체결−매도체결 비율)
function cvd(ticks, now, ms) { let b = 0, s = 0; for (const t of ticks || []) if (now - t[0] <= ms && t[0] <= now) { if (t[2] > 0) b += t[1]; else s += t[1]; } return b + s > 0 ? (b - s) / (b + s) : null; }
function obi(units) { const top = (units || []).slice(0, 5); const bv = top.reduce((a, u) => a + u.bs * u.bp, 0), av = top.reduce((a, u) => a + u.as * u.ap, 0); return bv + av > 0 ? (bv - av) / (bv + av) : null; }

// 순간 급락·유동성 붕괴: 10초 안 −3% 이상, 스프레드 2% 이상, 매수 5호가 금액이 진입 때의 20% 미만
function flashEvent(p, m, now) {
  let hi = 0;
  for (const t of m.ticks || []) if (now - t[0] <= 10000 && t[0] <= now) hi = Math.max(hi, t[3]);
  const d10 = hi > 0 && m.price ? (m.price / hi - 1) * 100 : 0;
  const u = m.units && m.units[0];
  const spread = u ? (u.ap / u.bp - 1) * 100 : 0;
  const bv = m.units ? m.units.slice(0, 5).reduce((a, x) => a + x.bs * x.bp, 0) : null;
  if (d10 <= R3.flash.drop10s) return `10초 ${d10.toFixed(1)}%`;
  if (spread >= R3.flash.spreadPct) return `스프레드 ${spread.toFixed(1)}%`;
  if (p.bidVal0 && bv != null && bv < p.bidVal0 * R3.flash.depthFrac) return '매수 호가 잔량 80% 이상 소멸';
  return null;
}

// G 유동적 손절 판정 → 청산 사유 또는 null
function gDecide(S, p, m, r, trig, now) {
  if (r <= -5) return 'stop';
  if (r > -1) return null;
  const c1v = cvd(m.ticks, now, 60000), c5v = cvd(m.ticks, now, 300000), ob = obi(m.units);
  const thesis = S.lastSig[p.code] != null && now - S.lastSig[p.code] <= 15 * 60000; // 최초 매수 근거(같은 종목 신호)가 최근 15분 안에 유지되는가
  const supBroken = p.low30 != null && trig < p.low30 * 0.998;
  if (r > -2) return !thesis && c5v != null && c5v < 0 && supBroken ? 'early' : null;
  // −2% 이하: 차트 구조 + 체결 흐름
  if (supBroken) return 'early';
  if (c1v != null && c1v < -0.3 && c5v != null && c5v < 0) return 'early'; // 매도 압력 증가
  if (ob != null && ob < -0.4 && c5v != null && c5v < 0) return 'early'; // 매수세 소멸
  // 1분봉 구조: 직전 확정 1분봉 종가가 EMA20 아래 + EMA20 하락
  const bars = (m.c1 || []).filter((b) => b.t < Math.floor(now / 60000) * 60000).slice(-30);
  if (bars.length >= 25) { const e = ema(bars.map((b) => b.c), 20); if (bars[bars.length - 1].c < e[e.length - 1] && e[e.length - 1] < e[e.length - 4] && !thesis) return 'early'; }
  return null; // 정상 눌림목·상승 구조 유지 → 보유
}

function supTrendBreak(p, m, r, now) {
  if (r > -1) return false;
  const bars = (m.c1 || []).filter((b) => b.t < Math.floor(now / 60000) * 60000 && b.t >= p.t - 30 * 60000).slice(-30);
  if (bars.length < 25) return false;
  const e = ema(bars.map((b) => b.c), 20);
  return bars[bars.length - 1].c < e[e.length - 1] && e[e.length - 1] < e[e.length - 4];
}

// recOf(rid) → 지정가 연구 기록, mkt(code) → { price, units(신선한 호가 또는 null), ticks, c1 }
export function r3Step(S, recOf, mkt, now) {
  const closed = [];
  for (let i = S.pos.length - 1; i >= 0; i--) {
    const p = S.pos[i];
    const cfg = R3_VARIANTS[p.v];
    if (!cfg) { S.pos.splice(i, 1); continue; }
    if (p.state === 'pending') {
      const rec = recOf(p.rid);
      if (!rec) { if (now - p.t > 5 * 60000) { p.state = 'lost'; S.pos.splice(i, 1); } continue; }
      const e = rec.v[cfg.entry];
      if (!e) continue;
      if (e.skip || e.unfilled) { p.state = 'unfilled'; p.why = e.skip || '미체결'; S.pos.splice(i, 1); S.done.push(p); closed.push(p); continue; }
      Object.assign(p, { state: 'open', entry: e.entry, qty: e.qty, left: e.qty, fillFrac: e.fillFrac, tOpen: e.t, slipPct: e.slipPct, cost: e.cost, proceeds: 0, fees: e.cost - e.entry * e.qty, exits: [], high: e.entry, low: e.entry });
      p.dist = stopDist(p, cfg);
      if ((cfg.stop === 'atr' && !p.atr) || (cfg.stop === 'sup' && !p.low30)) p.distFallback = true;
    }
    if (p.state !== 'open') continue;
    const m = mkt(p.code);
    if (!m || !(m.price > 0)) continue;
    const bid = m.units && m.units[0] ? m.units[0].bp : null;
    const trig = bid ? Math.min(m.price, bid) : m.price;
    const r = (trig / p.entry - 1) * 100;
    p.high = Math.max(p.high, m.price); p.low = Math.min(p.low, trig);
    const fl = flashEvent(p, m, now);
    if (fl && !p.flash) p.flash = { t: now, why: fl, r };
    let kind = null, ratio = 1;
    if (cfg.stop === 'g' && fl) kind = 'emergency';
    else if (cfg.stop === 'g') kind = gDecide(S, p, m, r, trig, now);
    else if (r <= -p.dist) kind = 'stop';
    else if (cfg.stop === 'sup' && supTrendBreak(p, m, r, now)) kind = 'trend';
    if (!kind) {
      if (r >= R3.tp2) kind = 'tp2';
      else if (!p.tp1Done && r >= R3.tp1) { kind = 'tp1'; ratio = R3.tp1Ratio; }
      else if (now - p.tOpen >= R3.maxHoldMin * 60000) kind = 'time';
    }
    if (!kind) continue;
    const qty = kind === 'tp1' ? p.qty * ratio : p.left;
    let px, note;
    if (m.units) {
      const ss = marketSellSim(m.units, qty);
      if (ss && ss.enough) { px = ss.avgPrice; note = 'book'; }
      else if (ss) { const f = qty - ss.unfilledQty; px = (ss.avgPrice * f + ss.lastBid * 0.97 * ss.unfilledQty) / qty; note = 'thin'; }
    }
    if (!px) { px = trig * 0.995; note = 'nobook'; }
    p.proceeds += px * qty * (1 - R3.feePct / 100); p.fees += px * qty * (R3.feePct / 100);
    p.left -= qty;
    p.exits.push({ t: now, kind, px, qty, r: (px / p.entry - 1) * 100, trigR: r, note });
    if (kind === 'tp1') p.tp1Done = true;
    if (p.left <= p.qty * 1e-9) {
      p.state = 'closed'; p.closedAt = now; p.pnl = p.proceeds - p.cost; p.ret = (p.pnl / p.cost) * 100; p.lastKind = kind;
      if (['stop', 'early', 'trend', 'emergency'].includes(kind)) {
        p.post = { until: now + R3.postMin * 60000, recovered: null, exitPx: px };
        S.inv[p.v] = S.inv[p.v] || {}; S.inv[p.v][p.code] = now;
      }
      S.pos.splice(i, 1); S.done.push(p); closed.push(p);
    }
  }
  // 손절 이후 120분 안에 매수가(진입가)를 회복했는지 추적 (불필요한 손절 판정용)
  for (let j = S.done.length - 1; j >= 0 && j >= S.done.length - 800; j--) {
    const p = S.done[j];
    if (!p.post || p.post.recovered != null) continue;
    const m = mkt(p.code);
    if (m && m.price >= p.entry) { p.post.recovered = true; p.post.recT = now; }
    else if (now > p.post.until) p.post.recovered = false;
  }
  return closed;
}

export function markR3(p, price) {
  if (p.state !== 'open') return p.pnl || 0;
  return p.proceeds + p.left * (price || p.entry) * (1 - R3.feePct / 100) - p.cost;
}

// 변형별 요약. 동일 금액(2만 원)과 동일 허용 손실(거래당 400원 = 2만 원 × 2%) 두 기준.
export function summarizeR3(S, priceOf = () => null) {
  const all = [...S.done, ...S.pos];
  const out = {};
  for (const [v, cfg] of Object.entries(R3_VARIANTS)) {
    const xs = all.filter((p) => p.v === v);
    const filled = xs.filter((p) => p.state === 'open' || p.state === 'closed');
    const cl = filled.filter((p) => p.state === 'closed').sort((a, b) => a.closedAt - b.closedAt);
    const w = (p) => 2 / (p.dist || 2);
    let gp = 0, gl = 0, gpR = 0, glR = 0, eq = 0, pk = 0, mdd = 0, eqR = 0, pkR = 0, mddR = 0, fees = 0, wins = 0, hold = 0, maxLoss = 0, lossSum = 0, nLoss = 0;
    for (const p of cl) {
      const x = p.pnl, xr = p.pnl * w(p);
      if (x > 0) { gp += x; wins++; } else { gl -= x; lossSum += p.ret; nLoss++; maxLoss = Math.min(maxLoss, p.ret); }
      if (xr > 0) gpR += xr; else glR -= xr;
      eq += x; pk = Math.max(pk, eq); mdd = Math.min(mdd, eq - pk);
      eqR += xr; pkR = Math.max(pkR, eqR); mddR = Math.min(mddR, eqR - pkR);
      fees += p.fees || 0; hold += (p.closedAt - p.tOpen) / 60000;
    }
    const stops = cl.filter((p) => p.post);
    const post = stops.filter((p) => p.post.recovered != null);
    const rec = post.filter((p) => p.post.recovered).length;
    // 손절 직후(10분 안) 같은 변형·같은 종목 재매수
    let rebuy = 0;
    for (const s of stops) if (filled.some((q) => q.code === s.code && q.tOpen > s.closedAt && q.tOpen - s.closedAt <= 600000)) rebuy++;
    const unreal = filled.filter((p) => p.state === 'open').reduce((a, p) => a + markR3(p, priceOf(p.code)) , 0);
    const unrealR = filled.filter((p) => p.state === 'open').reduce((a, p) => a + markR3(p, priceOf(p.code)) * w(p), 0);
    const fl = cl.filter((p) => p.flash);
    const realized = cl.reduce((a, p) => a + p.pnl, 0), realizedR = cl.reduce((a, p) => a + p.pnl * w(p), 0);
    const invested = cl.reduce((a, p) => a + p.cost, 0), investedR = cl.reduce((a, p) => a + p.cost * w(p), 0);
    out[v] = {
      label: cfg.label, stop: cfg.stop, entry: cfg.entry, inv: !!cfg.inv,
      signals: xs.length, unfilled: xs.filter((p) => p.state === 'unfilled').length, trades: filled.length, open: filled.length - cl.length, closed: cl.length,
      winRate: cl.length ? (wins / cl.length) * 100 : null, realized, unrealized: unreal, netRetPct: invested ? (realized / invested) * 100 : null,
      pf: gl > 0 ? gp / gl : (gp > 0 ? 'noLoss' : null), mdd, fees, avgHoldMin: cl.length ? hold / cl.length : null,
      avgLossPct: nLoss ? lossSum / nLoss : null, maxLossPct: nLoss ? maxLoss : null,
      stops: stops.length, stopKinds: stops.reduce((o, p) => ((o[p.lastKind] = (o[p.lastKind] || 0) + 1), o), {}),
      rebuyAfterStop10: rebuy, recoveredAfterStop: rec, recoverJudged: post.length, recoverRate: post.length ? (rec / post.length) * 100 : null,
      flashTrades: fl.length, flashAvgRet: fl.length ? fl.reduce((a, p) => a + p.ret, 0) / fl.length : null,
      distFallback: filled.filter((p) => p.distFallback).length, avgDist: filled.length ? filled.reduce((a, p) => a + (p.dist || 0), 0) / filled.length : null,
      risk: { realized: realizedR, unrealized: unrealR, netRetPct: investedR ? (realizedR / investedR) * 100 : null, pf: glR > 0 ? gpR / glR : (gpR > 0 ? 'noLoss' : null), mdd: mddR },
      skips: S.skips[v] || {},
    };
  }
  return out;
}
