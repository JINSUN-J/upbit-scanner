"""연동 도우미 테스트 — 가상 체결 데이터만 사용 (실제 업비트 접속 없음).
실행: cd link && python -m unittest -v tests/test_link.py
"""
import json
import os
import re
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

TMP = tempfile.mkdtemp()
os.environ["UPBIT_LINK_HOME"] = TMP
os.environ["UPBIT_LINK_LOGS"] = TMP
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import jwt  # noqa: E402

from upbit_link import client as C  # noqa: E402
from upbit_link.config import save_settings, load_settings  # noqa: E402
from upbit_link.ledger import Ledger  # noqa: E402
from upbit_link.pnl import compute  # noqa: E402
from upbit_link.sync import fills_from_order, fill_from_myorder, recover  # noqa: E402
from upbit_link.monitor import Monitor  # noqa: E402
from upbit_link import server as S  # noqa: E402

T0 = 1_800_000_000_000  # 가상 시각 (ms)
SET = {"sl_pct": 2.0, "tp1_pct": 3.0, "tp2_pct": 5.0, "trading_capital": 100000}


def iso(ms):
    from datetime import datetime, timezone, timedelta
    return datetime.fromtimestamp(ms / 1000, timezone(timedelta(hours=9))).isoformat()


def order(uuid, market, side, trades, paid_fee, state="done"):
    return {"uuid": uuid, "market": market, "side": side, "state": state, "paid_fee": str(paid_fee), "trades_count": len(trades),
            "executed_volume": str(sum(t[1] for t in trades)), "created_at": iso(trades[0][2]),
            "trades": [{"market": market, "uuid": f"{uuid}-t{i}", "price": str(p), "volume": str(v), "funds": str(p * v), "side": side, "created_at": iso(ts), "trend": "up"} for i, (p, v, ts) in enumerate(trades)]}


class FakeClient:
    """업비트 응답을 흉내 내는 가짜 클라이언트. 호출된 경로를 기록."""
    def __init__(self, orders, open_orders=()):
        self.orders = {o["uuid"]: o for o in orders}
        self.open = list(open_orders)
        self.calls = []

    def closed_orders(self, s, e, limit=1000):
        self.calls.append(("closed", s, e))
        out = [{k: v for k, v in o.items() if k != "trades"} for o in self.orders.values() if o["state"] in ("done", "cancel") and s <= C_ms(o) <= e]
        return sorted(out, key=C_ms)[:limit]

    def open_orders(self):
        return [{k: v for k, v in o.items() if k != "trades"} for o in self.open]

    def order(self, u):
        self.calls.append(("order", u))
        return self.orders.get(u) or next(o for o in self.open if o["uuid"] == u)

    def accounts(self):
        return [{"currency": "KRW", "balance": "100000", "locked": "0", "avg_buy_price": "0"}, {"currency": "XRP", "balance": "10", "locked": "0", "avg_buy_price": "900"}]

    def tickers(self, m):
        return []


def C_ms(o):
    from upbit_link.sync import iso_ms
    return iso_ms(o["created_at"])


class Security(unittest.TestCase):
    def test_no_write_endpoints_in_code(self):
        """주문·출금·자산이전 API 코드가 없어야 한다 (정적 검사)."""
        src = "".join(p.read_text(encoding="utf-8") for p in (Path(__file__).resolve().parents[1] / "upbit_link").glob("*.py"))
        for bad in [r"\.post\(", r"\.delete\(", r"\.put\(", r"method=['\"](POST|DELETE|PUT)", r"/v1/withdraws", r"/v1/deposits/generate", r"/v1/orders['\"]\s*[,)]", r"travel_rule"]:
            self.assertIsNone(re.search(bad, src), f"쓰기/출금 API 흔적 발견: {bad}")

    def test_client_allowlist(self):
        c = C.UpbitClient(lambda: ("a" * 40, "s" * 40))
        for path in ["/v1/orders", "/v1/withdraws/krw", "/v1/order/cancel", "/v1/withdraw"]:
            with self.assertRaises(PermissionError):
                c.get_private(path)

    def test_jwt_query_hash(self):
        q = C.build_query({"states[]": ["done", "cancel"], "limit": 1})
        self.assertEqual(q, "states[]=done&states[]=cancel&limit=1")
        tok = C.make_token("ACCESS", "SECRET-XYZ", q)
        p = jwt.decode(tok, "SECRET-XYZ", algorithms=["HS512"])
        import hashlib
        self.assertEqual(p["query_hash"], hashlib.sha512(q.encode()).hexdigest())
        self.assertEqual(jwt.get_unverified_header(tok)["alg"], "HS512")
        self.assertNotIn("SECRET-XYZ", tok)

    def test_settings_reject_secrets(self):
        with self.assertRaises(ValueError):
            save_settings({**load_settings(), "secret_key": "x"})

    def test_keystore_refuses_non_keychain(self):
        from upbit_link import keystore
        import keyring
        from keyring.backends import fail
        old = keyring.get_keyring()
        keyring.set_keyring(fail.Keyring())
        try:
            with self.assertRaises(RuntimeError):
                keystore.save_keys("a" * 40, "b" * 40)
        finally:
            keyring.set_keyring(old)


class LedgerAndPnl(unittest.TestCase):
    def setUp(self):
        self.db = Ledger(Path(TMP) / f"t{id(self)}.sqlite3")

    def test_partial_fills_fee_allocation(self):
        o = order("o1", "KRW-XRP", "bid", [(1000, 10, T0), (1001, 20, T0 + 1000), (1002, 5, T0 + 2000)], paid_fee=17.53)
        fs = fills_from_order(o)
        self.assertEqual(len(fs), 3)
        self.assertAlmostEqual(sum(f["fee"] for f in fs), 17.53, places=9)

    def test_uuid_dedupe_ws_then_rest(self):
        ws = {"type": "myOrder", "code": "KRW-XRP", "uuid": "o1", "ask_bid": "BID", "state": "trade", "trade_uuid": "o1-t0", "price": 1000, "volume": 10, "trade_fee": 5.0, "trade_timestamp": T0}
        self.assertTrue(self.db.add_fill(fill_from_myorder(ws)))
        o = order("o1", "KRW-XRP", "bid", [(1000, 10, T0)], paid_fee=5.0)
        added = [self.db.add_fill(f) for f in fills_from_order(o)]
        self.assertEqual(added, [False])
        self.assertEqual(len(self.db.fills()), 1)
        self.assertEqual(self.db.fills()[0]["fee_source"], "ws_trade_fee")

    def test_split_buy_partial_sell_pnl(self):
        fills = [
            {"trade_uuid": "a", "market": "KRW-XRP", "side": "bid", "price": 1000, "volume": 30, "funds": 30000, "fee": 15, "ts": T0 + 1},
            {"trade_uuid": "b", "market": "KRW-XRP", "side": "bid", "price": 1100, "volume": 20, "funds": 22000, "fee": 11, "ts": T0 + 2},
            {"trade_uuid": "c", "market": "KRW-XRP", "side": "ask", "price": 1200, "volume": 25, "funds": 30000, "fee": 15, "ts": T0 + 3},
            {"trade_uuid": "d", "market": "KRW-XRP", "side": "ask", "price": 1000, "volume": 25, "funds": 25000, "fee": 12.5, "ts": T0 + 4},
        ]
        r = compute(fills, {}, T0, {"KRW-XRP": 1000}, SET)
        cost = 30000 + 15 + 22000 + 11
        exp1 = (30000 - 15) - cost * 0.5
        exp2 = (25000 - 12.5) - cost * 0.5
        dan = [x for x in r["realized"] if x["book"] == "단타"]
        self.assertAlmostEqual(dan[0]["pnl"], exp1, places=6)
        self.assertAlmostEqual(dan[1]["pnl"], exp2, places=6)
        self.assertEqual(len(r["trips"]), 1)
        self.assertAlmostEqual(r["trips"][0]["pnl"], exp1 + exp2, places=6)
        self.assertAlmostEqual(r["fees_total"], 15 + 11 + 15 + 12.5)
        self.assertEqual(r["positions"], [])

    def test_plan_fixed_on_actual_avg_fill(self):
        fills = [{"trade_uuid": "a", "market": "KRW-A", "side": "bid", "price": 100, "volume": 10, "funds": 1000, "fee": 0.5, "ts": T0 + 1},
                 {"trade_uuid": "b", "market": "KRW-A", "side": "bid", "price": 110, "volume": 10, "funds": 1100, "fee": 0.55, "ts": T0 + 2}]
        p = compute(fills, {}, T0, {"KRW-A": 104}, SET)["positions"][0]
        self.assertAlmostEqual(p["avg_fill"], 105)
        self.assertAlmostEqual(p["stop"], 105 * 0.98)
        self.assertAlmostEqual(p["tp1"], 105 * 1.03)
        self.assertAlmostEqual(p["unrealized"], 20 * 104 * 0.9995 - (2100 + 1.05), places=6)

    def test_baseline_separation(self):
        base = {"XRP": {"balance": 10, "avg_buy_price": 900}}
        fills = [{"trade_uuid": "a", "market": "KRW-XRP", "side": "bid", "price": 1000, "volume": 5, "funds": 5000, "fee": 2.5, "ts": T0 + 1},
                 {"trade_uuid": "b", "market": "KRW-XRP", "side": "ask", "price": 1100, "volume": 12, "funds": 13200, "fee": 6.6, "ts": T0 + 2},
                 {"trade_uuid": "old", "market": "KRW-XRP", "side": "bid", "price": 800, "volume": 99, "funds": 79200, "fee": 40, "ts": T0 - 1000}]
        r = compute(fills, base, T0, {"KRW-XRP": 1100}, SET)
        dan = [x for x in r["realized"] if x["book"] == "단타"]
        old = [x for x in r["realized"] if x["book"] == "기존"]
        self.assertAlmostEqual(dan[0]["volume"], 5)
        self.assertAlmostEqual(old[0]["volume"], 7)
        self.assertAlmostEqual(r["realized_total"], dan[0]["pnl"])  # 단타 성과에 기존 보유 매도 제외
        self.assertAlmostEqual(r["base_left"]["KRW-XRP"], 3)

    def test_recovery_windows_partial_open_and_no_dupes(self):
        o1 = order("o1", "KRW-A", "bid", [(100, 10, T0 + 1000)], 0.5)
        o2 = order("o2", "KRW-A", "ask", [(103, 4, T0 + 9 * 86400000), (103, 6, T0 + 9 * 86400000 + 500)], 0.515)  # 9일 뒤 → 두 번째 7일 구간
        o3 = order("o3", "KRW-B", "bid", [(50, 3, T0 + 2000)], 0.075, state="cancel")  # 부분 체결 후 취소
        op = order("op", "KRW-C", "bid", [(10, 7, T0 + 3000)], 0.035, state="wait")     # 부분 체결 후 대기
        fc = FakeClient([o1, o2, o3], [op])
        st = {"link_start_ts": T0}
        n1 = recover(fc, self.db, st, until=T0 + 10 * 86400000)
        self.assertEqual(n1, 5)
        closed_calls = [c for c in fc.calls if c[0] == "closed"]
        self.assertGreaterEqual(len(closed_calls), 2)
        self.assertTrue(all(e - s < 7 * 86400000 for _, s, e in closed_calls))
        n2 = recover(fc, self.db, st, until=T0 + 10 * 86400000 + 60000)
        self.assertEqual(n2, 0)
        self.assertEqual(len(self.db.fills()), 5)

    def test_manual_fill_replaced_by_auto(self):
        self.db.add_manual({"id": "m1", "market": "KRW-A", "side": "bid", "price": 100, "volume": 10, "fee": 0.5, "ts": T0 + 5000})
        self.assertEqual(len(self.db.unmatched_manual()), 1)
        self.db.add_fill({"trade_uuid": "x1", "order_uuid": "o", "market": "KRW-A", "side": "bid", "price": 100.1, "volume": 10, "funds": 1001, "fee": 0.5, "fee_source": "ws_trade_fee", "ts": T0 + 6000, "source": "ws"})
        self.assertEqual(len(self.db.unmatched_manual()), 0)

    def test_reports_kst(self):
        from upbit_link.pnl import kst_keys
        d, w, m = kst_keys(1797260400000)  # 2026-12-15 00:00 KST
        self.assertEqual((d, m), ("2026-12-15", "2026-12"))
        self.assertTrue(w.startswith("2026-W"))


class MonitorTest(unittest.TestCase):
    def test_stop_alert_and_stale_suppression(self):
        m = Monitor(notify_mac=False)
        pos = [{"market": "KRW-A", "price": 97, "stop": 98, "tp1": 103, "tp2": 105, "avg_fill": 100}]
        self.assertEqual(m.check(pos, price_age_ok=False), [])
        out = m.check(pos, price_age_ok=True)
        self.assertEqual(out[0]["kind"], "stop")
        self.assertEqual(m.check(pos, price_age_ok=True), [])  # 10분 내 중복 알림 없음


class ServerAccess(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class App:
            settings = {"allowed_hosts": ["mac.tail1234.ts.net"], "owner_login": "owner@example.com"}
            port = 0
            def state(self): return {"ok": True}
            def add_manual(self, b): return {"ok": True}
            def update_settings(self, b): return {"ok": True}
        cls.httpd = S.serve(App(), 0)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def req(self, path, headers=None, method="GET", body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", headers=headers or {}, method=method, data=body)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status, dict(resp.headers)
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers)

    def test_bound_to_localhost_only(self):
        self.assertEqual(self.httpd.server_address[0], "127.0.0.1")

    def test_local_ok_and_no_cors(self):
        code, h = self.req("/api/state")
        self.assertEqual(code, 200)
        self.assertNotIn("Access-Control-Allow-Origin", h)
        self.assertIn("frame-ancestors 'none'", h.get("Content-Security-Policy", ""))

    def test_foreign_host_rejected(self):
        self.assertEqual(self.req("/api/state", {"Host": "evil.example.com"})[0], 403)

    def test_tailscale_owner_only(self):
        self.assertEqual(self.req("/api/state", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "owner@example.com"})[0], 200)
        self.assertEqual(self.req("/api/state", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "other@example.com"})[0], 403)
        self.assertEqual(self.req("/api/state", {"Host": "mac.tail1234.ts.net"})[0], 403)

    def test_post_requires_custom_header(self):
        self.assertEqual(self.req("/api/manual", method="POST", body=b"{}", headers={"Content-Type": "application/json"})[0], 403)
        self.assertEqual(self.req("/api/manual", method="POST", body=b"{}", headers={"Content-Type": "application/json", "X-Upbit-Link": "1"})[0], 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
