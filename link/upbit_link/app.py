"""연동 도우미 본체: 동기화 루프 + 실시간 연결 + 감시 + 대시보드 상태."""
import threading
import time
import uuid as uuidlib

from . import VERSION
from .config import load_settings, save_settings, now_ms
from .ledger import Ledger
from .monitor import Monitor
from .pnl import compute
from .sync import recover, fill_from_myorder

PRICE_MAX_AGE = 60  # 초. 넘으면 손절 감시 중단 표시


class LinkApp:
    def __init__(self, client, ledger: Ledger, keys_provider, port, stream_factory=None):
        self.client, self.ledger, self.keys, self.port = client, ledger, keys_provider, port
        self.settings = load_settings()
        self.prices, self.price_ts = {}, 0.0
        self.assets = None
        self.status = {"rest": "대기", "rest_ok_at": None, "ws": "대기", "ws_detail": "", "last_error": None}
        self.monitor = Monitor(self.settings.get("notify_mac", True))
        self.lock = threading.RLock()
        self.stream = stream_factory(self) if stream_factory else None
        self._recover_now = threading.Event()

    # ---- 실시간 이벤트 ----
    def on_trade(self, ev):
        f = fill_from_myorder(ev)
        if f and f["trade_uuid"] and self.ledger.add_fill(f):
            self.ledger.event(now_ms(), "fill", f"실시간 체결 {f['market']} {'매수' if f['side'] == 'bid' else '매도'} {f['volume']:.8g} @ {f['price']:,.8g}")

    def on_asset(self, ev):
        self.assets = {"ts": now_ms(), "assets": ev.get("assets", ev.get("ast"))}

    def on_ws_status(self, state, detail):
        self.status["ws"], self.status["ws_detail"] = state, detail

    def on_reconnect(self):
        self._recover_now.set()

    # ---- 루프 ----
    def sync_loop(self):
        last_recover = 0.0
        while True:
            try:
                if self._recover_now.is_set() or time.time() - last_recover > 60:
                    self._recover_now.clear()
                    recover(self.client, self.ledger, self.settings)
                    last_recover = time.time()
                    self.status.update(rest="정상", rest_ok_at=now_ms(), last_error=None)
                self.refresh_prices()
                st = self.compute()
                self.monitor.check(st["positions"], time.time() - self.price_ts < PRICE_MAX_AGE)
            except Exception as e:  # noqa: BLE001
                self.status.update(rest="오류", last_error=f"{type(e).__name__}: {str(e)[:120]}")
            time.sleep(5)

    def refresh_prices(self):
        markets = sorted({p["market"] for p in self.compute(prices_only=True)})
        if not markets:
            return
        rows = self.client.tickers(markets)
        with self.lock:
            for r in rows or []:
                self.prices[r["market"]] = float(r["trade_price"])
            self.price_ts = time.time()

    def compute(self, prices_only=False):
        start = self.settings.get("link_start_ts")
        fills = self.ledger.fills()
        for m in self.ledger.unmatched_manual(start):
            fills.append({"trade_uuid": "manual:" + m["id"], "order_uuid": "manual", "market": m["market"], "side": m["side"], "price": m["price"], "volume": m["volume"], "funds": m["price"] * m["volume"], "fee": m["fee"], "fee_source": "manual", "ts": m["ts"], "source": "manual"})
        res = compute(fills, self.ledger.baseline(), start, self.prices, self.settings)
        return res["positions"] if prices_only else res

    # ---- 대시보드 ----
    def state(self):
        res = self.compute()
        age = time.time() - self.price_ts if self.price_ts else None
        monitoring_ok = self.status["ws"] == "open" and age is not None and age < PRICE_MAX_AGE
        recent = [a for a in self.monitor.alerts if now_ms() - a["ts"] < 600000]
        if any(a["kind"] == "stop" for a in recent):
            top = "손절 알림"
        elif recent:
            top = "익절 알림"
        elif res["positions"]:
            top = "보유 중"
        else:
            top = "대기 (보유 없음)"
        return {
            "version": VERSION, "now": now_ms(), "top": top, "monitoring_ok": monitoring_ok, "price_age": age,
            "status": self.status, "last_sync": self.ledger.meta_get("last_sync"), "link_start": self.settings.get("link_start_ts"),
            "settings": {k: self.settings.get(k) for k in ("trading_capital", "sl_pct", "tp1_pct", "tp2_pct")},
            "positions": res["positions"], "realized_total": res["realized_total"], "unrealized_total": res["unrealized_total"],
            "fees_total": res["fees_total"], "return_pct": res["return_pct"], "reports": res["reports"],
            "trips": res["trips"][-50:][::-1], "realized": [r for r in res["realized"] if r["book"] == "기존"][-20:],
            "fills": self.ledger.fills()[-60:][::-1], "alerts": self.monitor.alerts[:20], "events": self.ledger.events(30),
            "manual_unmatched": self.ledger.unmatched_manual(self.settings.get("link_start_ts")),
        }

    def add_manual(self, b):
        side = b.get("side")
        if side not in ("bid", "ask"):
            raise ValueError("매수/매도 구분 오류")
        market = str(b.get("market", "")).upper()
        if not market.startswith("KRW-"):
            raise ValueError("종목 형식 오류 (예: KRW-XRP)")
        price, volume, fee = float(b.get("price", 0)), float(b.get("volume", 0)), float(b.get("fee", 0) or 0)
        if price <= 0 or volume <= 0 or fee < 0:
            raise ValueError("가격·수량 오류")
        m = {"id": str(uuidlib.uuid4()), "market": market, "side": side, "price": price, "volume": volume, "fee": fee, "ts": int(b.get("ts") or now_ms()), "note": str(b.get("note", ""))[:100]}
        self.ledger.add_manual(m)
        self.ledger.event(now_ms(), "manual", f"비상용 수동 기록 {market} {'매수' if side == 'bid' else '매도'} — 같은 체결이 자동으로 들어오면 자동 기록으로 대체됨")
        return {"ok": True}

    def update_settings(self, b):
        for k in ("trading_capital", "sl_pct", "tp1_pct", "tp2_pct"):
            if k in b:
                v = float(b[k])
                if v <= 0 or (k != "trading_capital" and v > 50):
                    raise ValueError(f"{k} 값 오류")
                self.settings[k] = v
        save_settings(self.settings)
        return {"ok": True}

    def start_background(self):
        threading.Thread(target=self.sync_loop, daemon=True, name="sync").start()
        if self.stream:
            self.stream.start()
