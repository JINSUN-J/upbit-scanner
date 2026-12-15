"""일일 손실 한도와 보유 종목 매도 검토 (v0.2.0). 주문은 하지 않는다 — 판정과 알림만.

일일 손실 판정 (단타 장부, KST 오늘 기준)
- 오늘 손익 = 오늘 실현 손익 + 현재 미실현 손익(수수료 반영)
- 운용 자금 대비 -reduce_pct% 이하: 비중 축소 / -halt_pct% 이하: 신규 진입 중단
- 오늘 정리한 거래가 최근부터 max_losses회 연속 손실이어도 신규 진입 중단

매도 검토 (웹 스캐너 guard.exitAdvice와 같은 규칙의 부분집합 — 1분봉만 사용)
- trend: 현재가 < 1분봉 MA20, MA20 하락, 현재가 < 최근 60분 VWAP
- giveback: 진입 후 최고 수익 +1.5% 이상에서 그 절반(최소 1%p) 이상 반납
- near_stop: 손절가 0.3% 이내
"""
from .pnl import kst_keys


def daily_risk(res, settings, now_ms):
    cap = float(settings.get("trading_capital") or 0)
    reduce_pct = float(settings.get("reduce_pct", 2.0))
    halt_pct = float(settings.get("halt_pct", 3.0))
    max_losses = int(settings.get("max_losses", 3))
    today = kst_keys(now_ms)[0]
    day = next((r for r in res["reports"]["day"] if r["period"] == today), None)
    today_realized = day["pnl"] if day else 0.0
    unreal = float(res.get("unrealized_total") or 0)
    today_pct = (today_realized + unreal) / cap * 100 if cap else None
    # 오늘 정리된 거래의 최근 연속 손실
    trips_today = [t for t in res.get("trips", []) if kst_keys(t["closed_at"])[0] == today]
    trips_today.sort(key=lambda t: t["closed_at"])
    streak = 0
    for t in reversed(trips_today):
        if t["pnl"] < 0:
            streak += 1
        else:
            break
    state, reason = "ok", ""
    if today_pct is not None and today_pct <= -halt_pct:
        state, reason = "halt", f"오늘 손익 {today_pct:.2f}% ≤ -{halt_pct}%"
    elif streak >= max_losses:
        state, reason = "halt", f"오늘 {streak}회 연속 손실 (기준 {max_losses}회)"
    elif today_pct is not None and today_pct <= -reduce_pct:
        state, reason = "reduce", f"오늘 손익 {today_pct:.2f}% ≤ -{reduce_pct}%"
    return {
        "state": state, "reason": reason, "today_pct": today_pct, "today_realized": today_realized, "unrealized": unreal,
        "cum_realized": float(res.get("realized_total") or 0), "loss_streak": streak, "day": today,
        "reduce_pct": reduce_pct, "halt_pct": halt_pct, "max_losses": max_losses, "ts": now_ms,
    }


def _avg(xs):
    return sum(xs) / len(xs) if xs else None


def exit_advice(pos, candles):
    """pos: positions_with_monitor 항목(avg_fill, stop, price, opened_at ms). candles: 1분봉 오래된→최신 [{o,h,l,c,v,t(ms)}]."""
    out = []
    price = pos.get("price")
    if not price or not candles:
        return out
    closes = [c["c"] for c in candles]
    ma20 = _avg(closes[-20:]) if len(closes) >= 20 else None
    ma20p = _avg(closes[-21:-1]) if len(closes) >= 21 else None
    tv = sum(((c["h"] + c["l"] + c["c"]) / 3) * c["v"] for c in candles[-60:])
    vv = sum(c["v"] for c in candles[-60:])
    vwap = tv / vv if vv > 0 else None
    if ma20 and ma20p and vwap and price < ma20 and ma20 < ma20p and price < vwap:
        out.append({"key": "trend", "level": "warn", "text": "1분봉 MA20·VWAP 아래 + MA20 하락 — 단기 추세 악화"})
    since = [c for c in candles if c["t"] >= (pos.get("opened_at") or 0)]
    high = max([c["h"] for c in since] + [price])
    avg = pos["avg_fill"]
    peak = (high / avg - 1) * 100
    from_high = (price / high - 1) * 100
    if peak >= 1.5 and from_high <= -max(1.0, peak * 0.5):
        out.append({"key": "giveback", "level": "danger", "text": f"진입 후 최고 +{peak:.2f}%에서 {from_high:.2f}% 반납 — 수익 보호 매도 검토"})
    stop = pos.get("stop")
    if stop and stop < price <= stop * 1.003:
        out.append({"key": "near_stop", "level": "danger", "text": f"손절가 {stop:,.4g}까지 0.3% 이내"})
    ret = (price / avg - 1) * 100
    return [dict(x, ret=ret) for x in out]
