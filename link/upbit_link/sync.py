"""동기화: 초기 기준선, REST 누락 복구, 실시간 체결 반영."""
from datetime import datetime

from .config import now_ms

WEEK_MS = 7 * 24 * 3600 * 1000
OVERLAP_MS = 10 * 60 * 1000


def iso_ms(s):
    return int(datetime.fromisoformat(s).timestamp() * 1000)


def fills_from_order(order):
    """개별 주문 조회 결과 → 체결 목록. 수수료는 주문의 paid_fee를 체결 금액 비율로 배분."""
    trades = order.get("trades") or []
    total_funds = sum(float(t["funds"]) for t in trades) or 0.0
    paid_fee = float(order.get("paid_fee") or 0)
    out = []
    for t in trades:
        funds = float(t["funds"])
        out.append({
            "trade_uuid": t["uuid"], "order_uuid": order["uuid"], "market": t.get("market") or order["market"],
            "side": (t.get("side") or order["side"]).lower(), "price": float(t["price"]), "volume": float(t["volume"]),
            "funds": funds, "fee": paid_fee * (funds / total_funds) if total_funds else 0.0, "fee_source": "rest_paid_fee_alloc",
            "ts": iso_ms(t["created_at"]), "source": "rest",
        })
    return out


def fill_from_myorder(ev):
    """Private WebSocket myOrder(state=trade) → 체결 1건. trade_fee = 실제 체결 수수료."""
    g = lambda a, b: ev.get(a, ev.get(b))
    if g("state", "s") != "trade":
        return None
    price, vol = float(g("price", "p")), float(g("volume", "v"))
    return {
        "trade_uuid": g("trade_uuid", "tuid"), "order_uuid": g("uuid", "uid"), "market": g("code", "cd"),
        "side": "bid" if g("ask_bid", "ab") == "BID" else "ask", "price": price, "volume": vol, "funds": price * vol,
        "fee": float(g("trade_fee", "tf") or 0), "fee_source": "ws_trade_fee", "ts": int(g("trade_timestamp", "ttms")), "source": "ws",
    }


def initial_setup(client, ledger, settings, save):
    accts = client.accounts()
    now = now_ms()
    ledger.set_baseline(accts, now)
    settings["link_start_ts"] = now
    save(settings)
    ledger.meta_set("last_sync", now)
    ledger.event(now, "setup", f"연동 시작 — 기존 보유 {len([a for a in accts if a['currency'] != 'KRW'])}종목을 기준선으로 고정")
    return accts


def ingest_order(client, ledger, o, now):
    """체결이 있는 주문만 상세 조회. 이미 같은 체결 수로 확인한 주문은 건너뛴다."""
    executed = float(o.get("executed_volume") or 0)
    tc = int(o.get("trades_count") or 0)
    if executed <= 0 or tc == 0:
        return 0
    seen = ledger.order_seen(o["uuid"])
    if seen and seen["trades_count"] == tc and seen["state"] in ("done", "cancel"):
        return 0
    detail = client.order(o["uuid"])
    added = sum(1 for f in fills_from_order(detail) if ledger.add_fill(f))
    ledger.mark_order(o["uuid"], detail.get("state"), int(detail.get("trades_count") or tc), now)
    return added


def recover(client, ledger, settings, until=None):
    """마지막 동기화(또는 연동 시작) 이후 체결을 REST로 다시 받아 빠진 것만 기록. 7일 구간 단위."""
    now = until or now_ms()
    start = int(ledger.meta_get("last_sync") or settings.get("link_start_ts") or now) - OVERLAP_MS
    if settings.get("link_start_ts"):
        start = max(start, int(settings["link_start_ts"]) - OVERLAP_MS)
    added = 0
    s = start
    while s < now:
        e = min(s + WEEK_MS - 1, now)
        cursor = s
        while True:
            orders = client.closed_orders(cursor, e) or []
            for o in orders:
                added += ingest_order(client, ledger, o, now)
            if len(orders) < 1000:
                break
            cursor = iso_ms(orders[-1]["created_at"]) + 1  # 1000건 초과 시 다음 페이지
        s = e + 1
    for o in client.open_orders() or []:  # 부분 체결 후 대기 중인 주문
        added += ingest_order(client, ledger, o, now)
    ledger.meta_set("last_sync", now)
    if added:
        ledger.event(now, "recover", f"REST 복구로 체결 {added}건 추가 (중복 제외)")
    return added
