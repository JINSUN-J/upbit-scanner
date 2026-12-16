"""실제 계좌 손익 표시 (v0.6.0). 계산·표시만 — 주문·설정 변경·기록 초기화 없음.

두 손익률을 섞지 않는다.
- 계좌 전체 손익률 = 오늘 합산 손익 ÷ 오늘 0시(KST) 첫 조회 때의 실제 계좌 총평가금액. 그 값이 없으면 「미확보」 (추정하지 않음).
- 운용자금 대비 손익률 = 오늘 합산 손익 ÷ 설정한 단타 운용자금 (일일 손실 한도 판정에 쓰는 값, 기존과 같음).
오늘 합산 손익 = 단타 장부(연동 시작 이후 체결, 연동 전 보유 자산 제외)의 오늘 실현 손익 + 현재 미실현 손익.
"""
import json

from .pnl import kst_keys


def _day_start_ms(day):
    import datetime as _dt
    y, m, d = map(int, day.split("-"))
    return int(_dt.datetime(y, m, d, tzinfo=_dt.timezone(_dt.timedelta(hours=9))).timestamp() * 1000)


def record(meta_get, meta_set, day, now_ms, combined, holdings, first_today):
    """1분마다 오늘 합산 손익 표본 기록, 오늘 0시 이후 첫 잔고 조회 때 총평가금액을 「오늘 시작 평가금액」으로 1회 저장."""
    if holdings and holdings.get("total") is not None and meta_get("day_start_eval:" + day) is None and first_today:
        meta_set("day_start_eval:" + day, json.dumps({"total": holdings["total"], "ts": holdings.get("ts") or now_ms}))
    key = "pnl_series:" + day
    try:
        ser = json.loads(meta_get(key) or "[]")
    except ValueError:
        ser = []
    if combined is not None and (not ser or now_ms - ser[-1][0] >= 60000):
        ser.append([now_ms, round(combined, 2)])
        meta_set(key, json.dumps(ser[-1500:]))
    return ser


def summary(res, risk, holdings, fills_today, settings, meta_get, now_ms, series=None):
    day = kst_keys(now_ms)[0]
    cap = float(settings.get("trading_capital") or 0)
    today_real = float(risk.get("today_realized") or 0)
    unreal = float(risk.get("unrealized") or 0)
    combined = today_real + unreal
    start = None
    try:
        start = json.loads(meta_get("day_start_eval:" + day) or "null")
    except ValueError:
        start = None
    total = holdings.get("total") if holdings else None
    unpriced = [r["currency"] for r in (holdings or {}).get("rows", []) if r.get("value") is None]
    # 현재 투자금 (단타 장부 보유 원가) · 보유 종목별 비중 (실제 계좌 총평가 대비)
    positions = res.get("positions") or []
    invested = sum(float(p.get("cost") or 0) for p in positions)
    weights = []
    for r in (holdings or {}).get("rows", []):
        if r.get("value") is None:
            continue
        weights.append({"currency": r["currency"], "value": r["value"], "weight_pct": (r["value"] / total * 100) if total else None, "baseline": r.get("baseline")})
    # 오늘 거래 비용 (실제 체결 수수료 합계, 단타·기존 구분 없이 오늘 체결 전부)
    fees_today = sum(float(f.get("fee") or 0) for f in fills_today)
    # 오늘 최대 손실·최대낙폭: (1) 실현 손익 곡선 — 오늘 정리된 거래로 정확히 계산 (2) 합산 손익 곡선 — 1분 표본(기록 시작 이후만)
    trips = sorted([t for t in res.get("trips", []) if kst_keys(t["closed_at"])[0] == day], key=lambda t: t["closed_at"])
    eq, pk, mdd, lo, lo_t = 0.0, 0.0, 0.0, 0.0, None
    for t in trips:
        eq += t["pnl"]
        pk = max(pk, eq)
        mdd = min(mdd, eq - pk)
        if eq < lo:
            lo, lo_t = eq, t["closed_at"]
    realized_curve = {"min": lo, "min_ts": lo_t, "mdd": mdd, "recovered": today_real - lo, "trips": len(trips)}
    comb = None
    if series:
        vals = [v for _, v in series] + [combined]
        cpk, cmdd, clo, clo_t = vals[0], 0.0, min(vals), None
        for ts, v in series:
            if v == clo and clo_t is None:
                clo_t = ts
        for v in vals:
            cpk = max(cpk, v)
            cmdd = min(cmdd, v - cpk)
        comb = {"min": clo, "min_ts": clo_t, "mdd": cmdd, "recovered": combined - clo, "since": series[0][0], "samples": len(series)}
    max_trip = max([float(t.get("invested") or 0) for t in trips], default=0.0)
    warn = []
    if cap and invested > cap:
        warn.append(f"현재 단타 투자금 {invested:,.0f}원이 설정 운용자금 {cap:,.0f}원을 초과합니다 ({invested / cap:.1f}배). 운용자금 대비 손익률이 실제보다 크게 보입니다.")
    if cap and max_trip > cap:
        warn.append(f"오늘 한 번에 {max_trip:,.0f}원까지 매매했습니다 (설정 운용자금의 {max_trip / cap:.1f}배).")
    return {
        "day": day, "total_eval": total, "krw": (holdings or {}).get("krw"), "coin_value": (holdings or {}).get("coin_value"), "unpriced": unpriced,
        "today_realized": today_real, "today_unrealized": unreal, "today_combined": combined,
        "start_eval": start["total"] if start else None, "start_eval_ts": start["ts"] if start else None,
        "account_pct": (combined / start["total"] * 100) if start and start.get("total") else None,
        "account_pct_note": None if start else "오늘 0시 기준 총평가금액 미확보 (v0.6.0 설치 이후 다음 0시부터 자동 기록) — 추정하지 않음",
        "capital": cap, "capital_pct": (combined / cap * 100) if cap else None,
        "invested": invested, "weights": weights, "fees_today": fees_today,
        "realized_curve": realized_curve, "combined_curve": comb, "max_trip_invested": max_trip, "warnings": warn,
        "risk_state": risk.get("state"), "risk_reason": risk.get("reason"),
    }
