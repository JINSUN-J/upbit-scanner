// 지정가 매매 연구 (v1.5.0) — 실제 주문 없음. 같은 진입 신호에 대해 「시장가」와 「지정가」 체결을 실시간 호가·체결로 가상 비교한다.
//
// 체결 판정 (보수적):
//  - 최우선 매수호가(bid) 지정가: 주문 시점 그 가격에 이미 쌓인 잔량(앞 대기 수량)을 먼저 소진해야 내 주문이 체결된다.
//    앞 대기 수량은 「그 가격에서 일어난 매도 체결」로만 줄어든다 (앞 주문의 취소로 내 순번이 당겨지는 효과는 반영하지 않음).
//  - 중간가(mid) 지정가: 스프레드가 2틱 이상이면 매수호가보다 높은 새 가격에 들어가 앞 대기 수량 0. 1틱 스프레드면 중간 가격이 없어 bid와 같다.
//  - 내 가격보다 낮은 가격에 매도 체결이 나오면 내 가격 이상 매수 주문은 모두 소진된 것이므로 남은 수량 전량 체결.
//  - 가격에 「닿았다」는 것만으로는 체결하지 않는다. 매수 체결(매도 호가를 사는 체결)은 내 매수 주문을 채우지 않는다.
//  - 5·15·30·60초가 지나면 남은 수량 취소 → 부분 체결은 체결된 수량만 보유.
// 청산 (모든 방식 공통): 판정가 = 체결가·매수 1호가 중 낮은 값. 체결 = 매수 호가 잔량 소진 평균가 (잔량 부족분은 최저 호가 -3%, 호가가 오래되면 판정가 -0.5%).
//  익절 +3%에 절반, +5%에 나머지, 손절 -2%, 연구용 최대 보유 120분 (모든 방식에 똑같이 적용).
import { marketBuySim, marketSellSim } from './guard.js';

export const LAB = { amount: 20000, feePct: 0.05, timeouts: [5, 15, 30, 60], maxHoldMin: 120, tp1: 3, tp1Ratio: 0.5, tp2: 5, sl: 2, dedupMs: 60000, keep: 3000 };
export const LAB_VARIANTS = ['mkt', ...['bid', 'mid'].flatMap((p) => LAB.timeouts.map((t) => p + t))];
export const LAB_LABEL = Object.fromEntries([['mkt', '시장가 (기존 방식)'], ...['bid', 'mid'].flatMap((p) => LAB.timeouts.map((t) => [p + t, `${p === 'bid' ? '최우선 매수호가' : '중간가'} 지정가 · ${t}초 미체결 취소`]))]);

// 호가에서 틱 크기 추정 (인접 호가 가격 차의 최솟값)
export function tickFromBook(units) {
  let t = Infinity;
  for (let i = 0; i + 1 < units.length; i++) {
    const db = Math.abs(units[i].bp - units[i + 1].bp), da = Math.abs(units[i + 1].ap - units[i].ap);
    if (db > 0) t = Math.min(t, db);
    if (da > 0) t = Math.min(t, da);
  }
  return Number.isFinite(t) ? t : null;
}
const round = (x, t) => Math.round(x / t) * t;

// 주문 시점 특징 (사후 분석용 기록 — 판단에 쓰지 않음)
export function bookFeatures(units, ticks, obHist, now) {
  const top = units.slice(0, 5);
  const bv = top.reduce((a, u) => a + u.bs * u.bp, 0), av = top.reduce((a, u) => a + u.as * u.ap, 0);
  const cvd = (ms) => { let b = 0, s = 0; for (const t of ticks || []) if (now - t[0] <= ms && t[0] <= now) { if (t[2] > 0) b += t[1]; else s += t[1]; } return b + s > 0 ? (b - s) / (b + s) : null; };
  // OFI (최우선 호가 기준, Cont-Kukanov-Stoikov) 최근 30초 합 ÷ 평균 최우선 잔량
  let ofi = 0, depth = 0, n = 0;
  const h = (obHist || []).filter((x) => now - x.ts <= 30000 && x.ts <= now);
  for (let i = 1; i < h.length; i++) {
    const p = h[i - 1].units[0], c = h[i].units[0];
    if (!p || !c) continue;
    ofi += (c.bp >= p.bp ? c.bs : 0) - (c.bp <= p.bp ? p.bs : 0) - (c.ap <= p.ap ? c.as : 0) + (c.ap >= p.ap ? p.as : 0);
    depth += (c.bs + c.as) / 2; n++;
  }
  return { obi5: bv + av > 0 ? (bv - av) / (bv + av) : null, cvd1: cvd(60000), cvd5: cvd(300000), ofi30: n && depth > 0 ? ofi / (depth / n) : null, ofiN: n };
}

// 신호 1건에 대해 시장가·지정가 가상 주문 생성. units: 신선한 호가
export function placeLab({ id, code, name, src, t, signalPrice, units, feat, amount = LAB.amount }) {
  const u0 = units[0];
  const tick = tickFromBook(units) || (u0.ap - u0.bp) || u0.bp * 0.001;
  const mid = (u0.ap + u0.bp) / 2;
  const spreadTicks = Math.round((u0.ap - u0.bp) / tick);
  const mk = marketBuySim(units, amount);
  const midPx = spreadTicks >= 2 ? Math.max(u0.bp + tick, Math.min(u0.ap - tick, Math.floor((mid - u0.bp) / tick) * tick + u0.bp)) : u0.bp;
  const rec = {
    id, code, name, src, t, signalPrice, amount,
    book: { ap: u0.ap, as: u0.as, bp: u0.bp, bs: u0.bs, tick, spreadPct: (u0.ap / u0.bp - 1) * 100, spreadTicks, mid },
    feat: feat || null,
    orders: {
      bid: { px: u0.bp, q: amount / u0.bp, ahead: u0.bs, fills: [] },
      mid: { px: round(midPx, tick), q: amount / round(midPx, tick), ahead: spreadTicks >= 2 ? 0 : u0.bs, fills: [], sameAsBid: spreadTicks < 2 },
    },
    lastTick: t, v: {}, done: false,
  };
  rec.v.mkt = mk && mk.enough ? newPos(mk.avgPrice, amount / mk.avgPrice, 1, t, mid) : { skip: '매도 호가로 주문 금액을 채우지 못함' };
  return rec;
}

function newPos(entry, qty, fillFrac, t, mid) {
  return { entry, qty, left: qty, fillFrac, t, slipPct: (entry / mid - 1) * 100, cost: entry * qty * (1 + LAB.feePct / 100), proceeds: 0, exits: [], open: qty > 0, high: entry };
}

// 체결 스트림 반영: ticks = [ts, value, side(+1 매수체결/-1 매도체결), price, vol] (시간순)
export function feedTrades(rec, ticks, now) {
  const end = rec.t + 60000;
  for (const tk of ticks || []) {
    const [ts, , side, price, vol] = tk;
    if (ts <= rec.lastTick || ts < rec.t) continue;
    if (ts > end) break;
    for (const o of Object.values(rec.orders)) {
      const filled = o.fills.reduce((a, f) => a + f[1], 0);
      let rem = o.q - filled;
      if (rem <= 1e-12 || side > 0) continue;
      const eps = rec.book.tick * 1e-6;
      if (price < o.px - eps) { o.fills.push([ts - rec.t, rem, 'through']); continue; }
      if (Math.abs(price - o.px) <= eps) {
        let v = vol;
        const useAhead = Math.min(o.ahead, v); o.ahead -= useAhead; v -= useAhead;
        if (v > 0) o.fills.push([ts - rec.t, Math.min(v, rem), 'queue']);
      }
    }
  }
  const lastTs = (ticks && ticks.length) ? ticks[ticks.length - 1][0] : rec.lastTick;
  rec.lastTick = Math.max(rec.lastTick, Math.min(lastTs, end));
  // 시간 만료 → 변형별 체결 확정
  for (const p of ['bid', 'mid']) for (const T of LAB.timeouts) {
    const k = p + T;
    if (rec.v[k] || now - rec.t < T * 1000 + 2000) continue; // 체결 수신 지연 2초 여유
    const o = rec.orders[p];
    const q = o.fills.filter((f) => f[0] <= T * 1000).reduce((a, f) => a + f[1], 0);
    const lastFill = o.fills.filter((f) => f[0] <= T * 1000).reduce((a, f) => Math.max(a, f[0]), 0);
    rec.v[k] = q > 0 ? { ...newPos(o.px, q, Math.min(1, q / o.q), rec.t + lastFill, rec.book.mid), partial: q < o.q * 0.999 } : { unfilled: true, fillFrac: 0 };
  }
}

// 청산 판정 (모든 방식 공통). price: 최근 체결가, units: 신선한 호가(없으면 null)
export function stepExits(rec, price, units, now) {
  if (!(price > 0)) return;
  const bid = units && units[0] ? units[0].bp : null;
  const trig = bid ? Math.min(price, bid) : price;
  let allClosed = LAB_VARIANTS.every((k) => rec.v[k]);
  for (const k of LAB_VARIANTS) {
    const p = rec.v[k];
    if (!p || !p.open) continue;
    if (p.drift60 == null && now - p.t >= 60000) p.drift60 = (price / p.entry - 1) * 100; // 체결 1분 뒤 가격 (역선택 측정)
    p.high = Math.max(p.high, price);
    const r = (trig / p.entry - 1) * 100;
    const timeUp = now - p.t >= LAB.maxHoldMin * 60000;
    let ratio = 0, kind = null;
    if (r <= -LAB.sl) { ratio = 1; kind = 'stop'; }
    else if (r >= LAB.tp2) { ratio = 1; kind = 'tp2'; }
    else if (!p.tp1Done && r >= LAB.tp1) { ratio = LAB.tp1Ratio; kind = 'tp1'; }
    else if (timeUp) { ratio = 1; kind = 'time'; }
    if (!kind) { allClosed = false; continue; }
    const qty = kind === 'tp1' ? p.qty * ratio : p.left;
    let px, note;
    if (units) {
      const ss = marketSellSim(units, qty);
      if (ss && ss.enough) { px = ss.avgPrice; note = 'book'; }
      else if (ss) { const f = qty - ss.unfilledQty; px = (ss.avgPrice * f + ss.lastBid * 0.97 * ss.unfilledQty) / qty; note = 'thin'; }
    }
    if (!px) { px = trig * 0.995; note = 'nobook'; }
    p.proceeds += px * qty * (1 - LAB.feePct / 100);
    p.left -= qty;
    p.exits.push({ t: now, kind, px, qty, note });
    if (kind === 'tp1') p.tp1Done = true;
    if (p.left <= p.qty * 1e-9) { p.open = false; p.closedAt = now; p.pnl = p.proceeds - p.cost; p.ret = (p.pnl / p.cost) * 100; }
    else allClosed = false;
  }
  if (allClosed) rec.done = true;
}

// 평가손익 (미청산 포함, 매수 1호가 기준 순수령액)
export function markPnl(p, price) {
  if (!p || p.unfilled || p.skip) return 0;
  if (!p.open) return p.pnl;
  return p.proceeds + p.left * price * (1 - LAB.feePct / 100) - p.cost;
}

// 요약: 방식별 체결률·부분 체결·놓친 기회·슬리피지·순손익·PF·MDD·역선택
export function summarizeLab(recs, priceOf = () => null) {
  const out = {};
  for (const k of LAB_VARIANTS) {
    let n = 0, full = 0, part = 0, none = 0, fillSum = 0, slip = [], closed = 0, wins = 0, gp = 0, gl = 0, realized = 0, unreal = 0, missedGain = 0, avoidedLoss = 0, drift = [], mktIfFilled = [], mktIfNot = [];
    const curve = [];
    for (const r of recs) {
      const p = r.v[k];
      if (!p) continue;
      n++;
      if (p.skip) { none++; continue; }
      const ff = p.unfilled ? 0 : p.fillFrac;
      fillSum += ff;
      if (ff >= 0.999) full++; else if (ff > 0) part++; else none++;
      if (!p.unfilled) slip.push(p.slipPct);
      if (p.drift60 != null) drift.push(p.drift60);
      const m = r.v.mkt;
      if (k !== 'mkt' && m && !m.skip && !m.open) {
        (ff > 0 ? mktIfFilled : mktIfNot).push(m.ret);
        const miss = m.pnl * (1 - ff);
        if (miss > 0) missedGain += miss; else avoidedLoss -= miss;
      }
      if (p.unfilled) continue;
      if (!p.open) { closed++; realized += p.pnl; if (p.pnl > 0) { wins++; gp += p.pnl; } else gl -= p.pnl; curve.push([p.closedAt, p.pnl]); }
      else unreal += markPnl(p, priceOf(r.code) || p.entry);
    }
    curve.sort((a, b) => a[0] - b[0]);
    let eq = 0, peak = 0, mdd = 0;
    for (const [, v] of curve) { eq += v; peak = Math.max(peak, eq); mdd = Math.min(mdd, eq - peak); }
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    out[k] = {
      label: LAB_LABEL[k], signals: n, fullFill: full, partial: part, unfilled: none, fillRate: n ? (fillSum / n) * 100 : null,
      slipVsMid: avg(slip), closed, winRate: closed ? (wins / closed) * 100 : null, realized, unrealized: unreal,
      pf: gl > 0 ? gp / gl : (gp > 0 ? 'noLoss' : null), mdd, missedGain, avoidedLoss,
      drift60: avg(drift), mktRetWhenFilled: avg(mktIfFilled), mktRetWhenUnfilled: avg(mktIfNot), nFilledCmp: mktIfFilled.length, nUnfilledCmp: mktIfNot.length,
    };
  }
  return out;
}
