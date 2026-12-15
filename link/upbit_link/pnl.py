"""손익 계산 — 기존 보유 자산과 단타 장부를 분리한다.

규칙
- 연동 시작 시각(link_start) 이후 체결만 단타 장부에 반영한다. 그 전 보유분은 「기존 보유」(baseline)로 고정.
- 매수: 단타 장부 수량·원가(체결 금액 + 실제 수수료)에 더한다. 분할 매수는 평균으로 합친다.
- 매도: 단타 장부 수량에서 먼저 차감해 실현 손익을 계산하고, 단타 수량을 넘는 부분은 「기존 보유 매도」로 따로 기록(단타 성과 제외).
- 실현 손익 = 매도 체결 금액 − 실제 수수료 − 해당 수량의 평균 원가.
- 미실현 손익 = 보유 수량 × 현재가 × (1 − 예상 매도 수수료) − 남은 원가.
- 손절·익절 계획: 실제 평균 체결가(수수료 제외) 기준으로 고정, 수량이 바뀌면 새 평균으로 다시 계산.
"""
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
DUST_KRW = 1.0


def kst_keys(ts_ms):
    d = datetime.fromtimestamp(ts_ms / 1000, KST)
    iso = d.isocalendar()
    return d.strftime("%Y-%m-%d"), f"{iso[0]}-W{iso[1]:02d}", d.strftime("%Y-%m")


def position_key(market, opened_at):
    return f"{market}:{opened_at}"


def compute(fills, baseline, link_start, prices, settings, fee_rate=0.0005, plans=None):
    plans = plans or {}
    pos = {}       # market -> 단타 포지션
    realized = []  # 매도 체결별 실현 손익
    trips = []     # 단타 포지션 한 번의 진입~정리
    base_left = {f"KRW-{c}": b["balance"] for c, b in baseline.items() if c != "KRW"}
    base_avg = {f"KRW-{c}": b["avg_buy_price"] for c, b in baseline.items() if c != "KRW"}
    total_fees = 0.0
    for f in sorted(fills, key=lambda x: (x["ts"], x.get("trade_uuid") or "")):
        if link_start is not None and f["ts"] < link_start:
            continue
        m = f["market"]
        total_fees += f["fee"]
        p = pos.setdefault(m, {"market": m, "qty": 0.0, "cost": 0.0, "fill_value": 0.0, "opened_at": None, "trip_pnl": 0.0, "trip_fees": 0.0, "trip_buy": 0.0, "buys": 0, "sells": 0})
        if f["side"] == "bid":
            if p["qty"] <= 0:
                p.update(qty=0.0, cost=0.0, fill_value=0.0, opened_at=f["ts"], trip_pnl=0.0, trip_fees=0.0, trip_buy=0.0, buys=0, sells=0)
            p["qty"] += f["volume"]
            p["cost"] += f["funds"] + f["fee"]
            p["fill_value"] += f["funds"]
            p["trip_fees"] += f["fee"]
            p["trip_buy"] += f["funds"] + f["fee"]
            p["buys"] += 1
        else:
            v = f["volume"]
            q_d = min(v, max(p["qty"], 0.0))
            net = f["funds"] - f["fee"]
            if q_d > 0:
                share = q_d / p["qty"]
                cost_part = p["cost"] * share
                proceeds = net * (q_d / v)
                pnl = proceeds - cost_part
                realized.append({"ts": f["ts"], "market": m, "book": "단타", "volume": q_d, "proceeds": proceeds, "cost": cost_part, "fee": f["fee"] * (q_d / v), "pnl": pnl, "trade_uuid": f.get("trade_uuid")})
                p["qty"] -= q_d
                p["cost"] -= cost_part
                p["fill_value"] -= p["fill_value"] * share
                p["trip_pnl"] += pnl
                p["trip_fees"] += f["fee"] * (q_d / v)
                p["sells"] += 1
                px = prices.get(m) or f["price"]
                if p["qty"] * px < DUST_KRW:
                    trips.append({"market": m, "opened_at": p["opened_at"], "closed_at": f["ts"], "pnl": p["trip_pnl"], "fees": p["trip_fees"], "invested": p["trip_buy"], "ret": p["trip_pnl"] / p["trip_buy"] if p["trip_buy"] else 0.0, "buys": p["buys"], "sells": p["sells"]})
                    p.update(qty=0.0, cost=0.0, fill_value=0.0)
            q_b = v - q_d
            if q_b > 1e-12:
                avg = base_avg.get(m, 0.0)
                base_left[m] = base_left.get(m, 0.0) - q_b
                realized.append({"ts": f["ts"], "market": m, "book": "기존", "volume": q_b, "proceeds": net * (q_b / v), "cost": avg * q_b, "fee": f["fee"] * (q_b / v), "pnl": net * (q_b / v) - avg * q_b, "trade_uuid": f.get("trade_uuid")})

    positions = []
    unreal = 0.0
    for m, p in pos.items():
        if p["qty"] <= 0:
            continue
        px = prices.get(m)
        avg_fill = p["fill_value"] / p["qty"] if p["qty"] else 0.0
        key = position_key(m, p["opened_at"])
        plan = plans.get(key)
        sl, tp1, tp2 = (plan["sl_pct"], plan["tp1_pct"], plan["tp2_pct"]) if plan else (settings["sl_pct"], settings["tp1_pct"], settings["tp2_pct"])
        value = p["qty"] * px * (1 - fee_rate) if px else None
        u = value - p["cost"] if value is not None else None
        if u is not None:
            unreal += u
        positions.append({
            "market": m, "qty": p["qty"], "avg_fill": avg_fill, "cost": p["cost"], "price": px, "value": value, "unrealized": u,
            "unrealized_pct": (u / p["cost"] * 100) if (u is not None and p["cost"]) else None, "opened_at": p["opened_at"],
            "key": key, "plan_fixed": bool(plan), "plan_pct": {"sl": sl, "tp1": tp1, "tp2": tp2},
            "stop": avg_fill * (1 - sl / 100), "tp1": avg_fill * (1 + tp1 / 100), "tp2": avg_fill * (1 + tp2 / 100),
        })
    dan = [r for r in realized if r["book"] == "단타"]
    realized_total = sum(r["pnl"] for r in dan)
    cap = settings.get("trading_capital") or 0
    return {
        "positions": sorted(positions, key=lambda x: -(x["cost"])),
        "realized": realized,
        "trips": trips,
        "realized_total": realized_total,
        "unrealized_total": unreal,
        "fees_total": total_fees,
        "equity_change": realized_total + unreal,
        "return_pct": ((realized_total + unreal) / cap * 100) if cap else None,
        "base_left": base_left,
        "reports": reports(dan, trips),
    }


def reports(realized, trips):
    out = {"day": {}, "week": {}, "month": {}}
    for r in realized:
        for key, k in zip(("day", "week", "month"), kst_keys(r["ts"])):
            g = out[key].setdefault(k, {"pnl": 0.0, "fees": 0.0, "sells": 0, "trips": 0, "wins": 0})
            g["pnl"] += r["pnl"]
            g["fees"] += r["fee"]
            g["sells"] += 1
    for t in trips:
        for key, k in zip(("day", "week", "month"), kst_keys(t["closed_at"])):
            g = out[key].setdefault(k, {"pnl": 0.0, "fees": 0.0, "sells": 0, "trips": 0, "wins": 0})
            g["trips"] += 1
            g["wins"] += 1 if t["pnl"] > 0 else 0
    return {k: [dict(period=p, **v, win_rate=(v["wins"] / v["trips"] * 100) if v["trips"] else None) for p, v in sorted(d.items(), reverse=True)] for k, d in out.items()}
