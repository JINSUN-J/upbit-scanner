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
try:
    import keyring  # noqa: F401
    HAS_KEYRING = True
except ImportError:  # 검수 환경에 keyring이 없으면 해당 테스트만 건너뜀
    HAS_KEYRING = False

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

    @unittest.skipUnless(HAS_KEYRING, "keyring 패키지 없음 — 키체인 테스트 건너뜀")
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
    def pos(self, opened=1, ok=True, price=97):
        return {"market": "KRW-A", "key": f"KRW-A:{opened}", "price": price, "stop": 98, "tp1": 103, "tp2": 105, "avg_fill": 100, "monitor_ok": ok}

    def test_stop_alert_and_stale_suppression(self):
        m = Monitor(notify_mac=False)
        self.assertEqual(m.check([self.pos(ok=False)], now=1000), [])
        out = m.check([self.pos()], now=1000)
        self.assertEqual(out[0]["kind"], "stop")
        self.assertEqual(m.check([self.pos()], now=1100), [])  # 같은 포지션 10분 내 중복 알림 없음

    def test_cooldown_per_position_reset_on_reentry(self):
        m = Monitor(notify_mac=False)
        self.assertEqual(len(m.check([self.pos(opened=1)], now=1000)), 1)
        self.assertEqual(m.check([], now=1010), [])          # 청산 → 기록 삭제
        self.assertEqual(len(m.check([self.pos(opened=2)], now=1020)), 1)  # 재진입(새 포지션)은 바로 알림
        self.assertEqual(len(m.check([self.pos(opened=2), {**self.pos(opened=3), "market": "KRW-B", "key": "KRW-B:3"}], now=1030)), 1)  # 다른 포지션은 독립


class QuoteFreshness(unittest.TestCase):
    def test_recv_vs_trade_time(self):
        from upbit_link.app import quote_state
        now = 10000.0
        self.assertFalse(quote_state(None, now)["ok"])
        self.assertFalse(quote_state({"price": 1, "trade_ts": now - 1, "recv_ts": now - 25}, now)["ok"])  # 수신 지연 → 감시 중단
        q = quote_state({"price": 1, "trade_ts": now - 900, "recv_ts": now - 3}, now)                      # 체결은 오래됐지만 방금 받음
        self.assertTrue(q["ok"]) ; self.assertIn("체결 없음", q["reason"])


class AppConsistency(unittest.TestCase):
    """상태 표시와 실제 손절 감시가 같은 판정을 쓰는지, 보유 중 계획이 고정되는지."""
    def make(self):
        import time as _t
        from upbit_link.app import LinkApp
        db = Ledger(Path(TMP) / f"app{_t.time_ns()}.sqlite3")
        app = LinkApp(FakeClient([]), db, lambda: ("a" * 40, "b" * 40), 0)
        app.settings.update(link_start_ts=T0, sl_pct=2.0, tp1_pct=3.0, tp2_pct=5.0, trading_capital=100000)
        app.monitor.notify_mac = False
        return app, db

    def fill(self, db, uid, m, side, price, vol, ts):
        db.add_fill({"trade_uuid": uid, "order_uuid": "o" + uid, "market": m, "side": side, "price": price, "volume": vol, "funds": price * vol, "fee": price * vol * 0.0005, "fee_source": "ws_trade_fee", "ts": ts, "source": "ws"})

    def test_status_and_monitor_same_condition(self):
        import time as _t
        app, db = self.make()
        self.fill(db, "1", "KRW-A", "bid", 100, 10, T0 + 1)
        self.fill(db, "2", "KRW-B", "bid", 50, 10, T0 + 2)
        now = _t.time()
        app.quotes = {"KRW-A": {"price": 90, "trade_ts": now, "recv_ts": now - 30}, "KRW-B": {"price": 45, "trade_ts": now, "recv_ts": now}}
        st = app.state()
        self.assertFalse(st["monitoring_ok"]); self.assertEqual(st["paused_count"], 1)
        flags = {p["market"]: p["monitor_ok"] for p in st["positions"]}
        self.assertEqual(flags, {"KRW-A": False, "KRW-B": True})
        alerts = app.monitor.check(app.positions_with_monitor())
        self.assertEqual([a["market"] for a in alerts], ["KRW-B"])  # 시세가 오래된 A는 손절가 아래여도 알림 안 함 (표시와 동일)

    def test_plan_fixed_while_holding(self):
        app, db = self.make()
        self.fill(db, "1", "KRW-A", "bid", 100, 10, T0 + 1)
        p1 = app.compute()["positions"][0]
        self.assertAlmostEqual(p1["stop"], 98.0); self.assertTrue(p1["plan_fixed"])
        app.settings.update(sl_pct=5.0, tp1_pct=10.0)                 # 보유 중 설정 변경
        p2 = app.compute()["positions"][0]
        self.assertAlmostEqual(p2["stop"], 98.0); self.assertAlmostEqual(p2["tp1"], 103.0)  # 기존 계획 유지
        self.fill(db, "2", "KRW-A", "bid", 110, 10, T0 + 2)            # 추가 매수: 평균은 바뀌고 비율은 진입 시 고정값
        p3 = app.compute()["positions"][0]
        self.assertAlmostEqual(p3["stop"], 105 * 0.98)
        self.fill(db, "3", "KRW-A", "ask", 120, 20, T0 + 3)            # 청산
        self.fill(db, "4", "KRW-A", "bid", 100, 10, T0 + 4)            # 재진입 → 새 설정 적용
        p4 = app.compute()["positions"][0]
        self.assertAlmostEqual(p4["stop"], 95.0); self.assertAlmostEqual(p4["tp1"], 110.0)


class ShareScript(unittest.TestCase):
    def test_owner_checked_before_serve(self):
        txt = (Path(__file__).resolve().parents[1] / "4_아이폰연결.command").read_text(encoding="utf-8")
        i_serve = txt.index("serve --bg")
        for guard in ['-z "$NAME" || -z "$LOGIN"', '"$(lc "$SAVED")" != "$(lc "$LOGIN")"', 'owner_login"] = login']:
            self.assertLess(txt.index(guard), i_serve, guard)
        self.assertNotIn(",,}", txt)  # macOS 기본 bash 3.2 호환
        self.assertIn("funnel --https=443 off", txt)


class ServerAccess(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class App:
            settings = {"allowed_hosts": ["mac.tail1234.ts.net"], "owner_login": "owner@example.com", "scanner_origin": "https://jinsun-j.github.io"}
            port = 0
            def state(self): return {"ok": True}
            def risk_public(self): return {"state": "halt", "today_pct": -3.1, "reason": "x", "ts": 1, "link_ok": True}
            def add_manual(self, b): return {"ok": True}
            def update_settings(self, b): return {"ok": True}
            def live(self): return {"seq": 7, "t": 1, "accounts": [], "feed": [], "x": float("inf")}
            def add_latency(self, b): return {"ok": True}
        cls.App = App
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

    def test_owner_unset_denies_external(self):
        S_set = dict(self.App.settings)
        try:
            self.App.settings["owner_login"] = None
            self.assertEqual(self.req("/api/state", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "owner@example.com"})[0], 403)
            self.assertEqual(self.req("/api/state", {"Host": "127.0.0.1", "X-Forwarded-For": "100.64.0.2"})[0], 403)  # 프록시 경유는 외부로 취급
            self.assertEqual(self.req("/api/state")[0], 200)  # 이 Mac에서 직접 연 경우만 허용
        finally:
            self.App.settings.update(S_set)

    def test_proxied_localhost_requires_owner(self):
        self.assertEqual(self.req("/api/state", {"Host": "127.0.0.1", "X-Forwarded-For": "100.64.0.2", "Tailscale-User-Login": "owner@example.com"})[0], 200)
        self.assertEqual(self.req("/api/state", {"Host": "127.0.0.1", "X-Forwarded-For": "100.64.0.2", "Tailscale-User-Login": "x@example.com"})[0], 403)
        self.assertEqual(self.req("/api/state", {"Host": "127.0.0.1", "X-Forwarded-For": "100.64.0.2"})[0], 403)

    def test_post_requires_custom_header(self):
        self.assertEqual(self.req("/api/manual", method="POST", body=b"{}", headers={"Content-Type": "application/json"})[0], 403)
        self.assertEqual(self.req("/api/manual", method="POST", body=b"{}", headers={"Content-Type": "application/json", "X-Upbit-Link": "1"})[0], 200)

    # ---- v0.4.1: 긴급 정지 요청 인증·외부 요청 차단 ----
    def test_emergency_stop_auth(self):
        stopped = []
        class T:
            def stop(self, why): stopped.append(why)
            def resume(self): pass
            def live_enabled(self): return False
        self.App.trader = T()
        try:
            j = {"Content-Type": "application/json"}
            own = {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "owner@example.com", "X-Upbit-Link": "1", **j}
            # 소유자 계정 + 헤더 + 같은 출처 → 성공
            self.assertEqual(self.req("/api/autotrade/stop", {**own, "Origin": "https://mac.tail1234.ts.net"}, "POST", b"{}")[0], 200)
            # Tailscale 프록시가 Host를 127.0.0.1로 바꿔 보내는 경우도 허용 주소 출처면 성공
            self.assertEqual(self.req("/api/autotrade/stop", {"Host": "127.0.0.1:8787", "X-Forwarded-For": "100.64.0.2", "Tailscale-User-Login": "owner@example.com", "X-Upbit-Link": "1", "Origin": "https://mac.tail1234.ts.net", **j}, "POST", b"{}")[0], 200)
            # 다른 웹사이트에서 보낸 요청 → 거부
            self.assertEqual(self.req("/api/autotrade/stop", {**own, "Origin": "https://evil.example.com"}, "POST", b"{}")[0], 403)
            # 다른 Tailscale 계정 → 거부
            self.assertEqual(self.req("/api/autotrade/stop", {**own, "Tailscale-User-Login": "other@example.com"}, "POST", b"{}")[0], 403)
            # Tailscale 인증 없음 → 거부
            self.assertEqual(self.req("/api/autotrade/stop", {"Host": "mac.tail1234.ts.net", "X-Upbit-Link": "1", **j}, "POST", b"{}")[0], 403)
            # 사용자 지정 헤더 없음(폼 위조) → 거부
            self.assertEqual(self.req("/api/autotrade/stop", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "owner@example.com", **j}, "POST", b"{}")[0], 403)
            # 허용 안 된 주소 → 거부
            self.assertEqual(self.req("/api/autotrade/stop", {**own, "Host": "evil.example.com"}, "POST", b"{}")[0], 403)
            # 교차 출처 사전 요청(OPTIONS)에 허용 응답을 주지 않음
            code, h = self.req("/api/autotrade/stop", {"Origin": "https://evil.example.com", "Access-Control-Request-Method": "POST"}, "OPTIONS")
            self.assertNotEqual(code, 200)
            self.assertNotIn("Access-Control-Allow-Origin", h)
            self.assertEqual(len(stopped), 2)
        finally:
            del self.App.trader

    def test_reports_path_safe(self):
        self.assertEqual(self.req("/reports/../settings.json")[0], 404)
        self.assertEqual(self.req("/reports/autotrade-2026-12-16-0900.html")[0], 404)
        self.assertEqual(self.req("/reports/autotrade-2026-12-16-1000.html", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "other@example.com"})[0], 403)

    def test_live_sse_and_auth(self):
        import http.client
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.request("GET", "/api/live/stream")
        r = c.getresponse()
        self.assertEqual(r.status, 200)
        self.assertIn("text/event-stream", r.getheader("Content-Type"))
        buf = b""
        while b"data:" not in buf or not buf.endswith(b"\n\n"):
            buf += r.read1(4096)
        self.assertIn(b'"seq": 7', buf)
        self.assertIn(b'"x": null', buf)  # 무한대 값은 null로
        c.close()
        self.assertEqual(self.req("/api/live/stream", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "other@example.com"})[0], 403)
        self.assertEqual(self.req("/api/live")[0], 200)

    # ---- v0.2.0 ----
    def test_dashboard_script_external_no_unsafe_inline(self):
        code, h = self.req("/")
        csp = h.get("Content-Security-Policy", "")
        self.assertIn("script-src 'self';", csp)
        self.assertNotIn("script-src 'self' 'unsafe-inline'", csp)
        self.assertEqual(self.req("/dashboard.js")[0], 200)
        html = (Path(S.__file__).with_name("dashboard.html")).read_text(encoding="utf-8")
        self.assertNotIn("<script>", html)  # 인라인 스크립트 없음

    def test_risk_endpoint_cors_only_for_scanner_origin(self):
        code, h = self.req("/api/risk", {"Origin": "https://jinsun-j.github.io"})
        self.assertEqual(code, 200)
        self.assertEqual(h.get("Access-Control-Allow-Origin"), "https://jinsun-j.github.io")
        code, h = self.req("/api/risk", {"Origin": "https://evil.example.com"})
        self.assertNotIn("Access-Control-Allow-Origin", h)
        # /api/state는 어떤 출처에도 CORS 없음
        code, h = self.req("/api/state", {"Origin": "https://jinsun-j.github.io"})
        self.assertNotIn("Access-Control-Allow-Origin", h)
        # Tailscale 주소로 들어와도 소유자 계정이 아니면 거부
        self.assertEqual(self.req("/api/risk", {"Host": "mac.tail1234.ts.net", "Tailscale-User-Login": "other@example.com", "Origin": "https://jinsun-j.github.io"})[0], 403)


class RiskAndAdvice(unittest.TestCase):
    def _res(self, trips, today_realized, unreal, day):
        return {"reports": {"day": [{"period": day, "pnl": today_realized}]}, "unrealized_total": unreal, "realized_total": today_realized - 500, "trips": trips}

    def test_daily_halt_by_pct_and_streak(self):
        from upbit_link.risk import daily_risk
        from upbit_link.pnl import kst_keys
        now = 1797312000000
        day = kst_keys(now)[0]
        st = {"trading_capital": 100000, "reduce_pct": 2, "halt_pct": 3, "max_losses": 3}
        self.assertEqual(daily_risk(self._res([], -1000, -500, day), st, now)["state"], "ok")
        self.assertEqual(daily_risk(self._res([], -1500, -800, day), st, now)["state"], "reduce")
        r = daily_risk(self._res([], -2500, -600, day), st, now)
        self.assertEqual(r["state"], "halt")
        self.assertAlmostEqual(r["today_pct"], -3.1)
        trips = [{"closed_at": now - 3000 + i, "pnl": -100} for i in range(3)]
        r2 = daily_risk(self._res(trips, -300, 0, day), st, now)
        self.assertEqual((r2["state"], r2["loss_streak"]), ("halt", 3))
        trips2 = [{"closed_at": now - 3000, "pnl": -100}, {"closed_at": now - 2000, "pnl": 50}, {"closed_at": now - 1000, "pnl": -100}]
        self.assertEqual(daily_risk(self._res(trips2, -150, 0, day), st, now)["loss_streak"], 1)

    def test_exit_advice_rules(self):
        from upbit_link.risk import exit_advice
        t0 = 1797312000000
        up = [{"t": t0 + i * 60000, "o": 100 + i * 0.1, "h": 100 + i * 0.1 + 0.05, "l": 100 + i * 0.1 - 0.05, "c": 100 + i * 0.1, "v": 10} for i in range(40)]
        down = [{"t": t0 + (40 + i) * 60000, "o": 104 - i * 0.12, "h": 104 - i * 0.12 + 0.02, "l": 104 - i * 0.12 - 0.05, "c": 104 - i * 0.12, "v": 10} for i in range(25)]
        cs = up + down
        pos = {"price": cs[-1]["c"], "avg_fill": 100.0, "stop": 98.0, "opened_at": t0}
        keys = {x["key"] for x in exit_advice(pos, cs)}
        self.assertIn("trend", keys)
        self.assertIn("giveback", keys)
        self.assertEqual(exit_advice({"price": up[-1]["c"], "avg_fill": 100.0, "stop": 98.0, "opened_at": t0}, up), [])  # 상승 중엔 없음
        near = exit_advice({"price": 98.2, "avg_fill": 100.0, "stop": 98.0, "opened_at": t0}, up)
        self.assertIn("near_stop", {x["key"] for x in near})

    def test_candles_allowed_but_still_no_write(self):
        c = C.UpbitClient(lambda: ("a" * 40, "s" * 40))
        self.assertIn("/v1/candles/minutes/1", C.ALLOWED_PUBLIC)
        with self.assertRaises(PermissionError):
            c.get_public("/v1/orders")

    def test_risk_public_has_no_amounts(self):
        from upbit_link.app import LinkApp
        app = LinkApp.__new__(LinkApp)
        app.risk_state = {"state": "halt", "today_pct": -3.123, "reason": "r", "ts": 1, "today_realized": -3123, "unrealized": 0, "cum_realized": -5000}
        app.status = {"ws": "open", "rest_ok_at": None}
        pub = LinkApp.risk_public(app)
        self.assertEqual(set(pub), {"state", "today_pct", "reason", "ts", "link_ok"})
        self.assertEqual(pub["today_pct"], -3.12)


if __name__ == "__main__":
    unittest.main(verbosity=2)


class TestRiskAlertDedupe(unittest.TestCase):
    def test_risk_alert_once_per_day_even_after_position_check(self):
        from upbit_link.monitor import Monitor
        m = Monitor(notify_mac=False)
        r = {"state": "halt", "day": "2026-12-16", "reason": "오늘 손익 -51.74% ≤ -3.0%"}
        self.assertIsNotNone(m.risk(r, now=1))
        m.check([], now=2)  # 보유 포지션 점검이 일일 손실 알림 기록을 지우지 않아야 함
        self.assertIsNone(m.risk(r, now=3))


class TestRiskAlertTransition(unittest.TestCase):
    """v0.6.0: 손실 단계 알림은 더 나쁜 단계로 바뀌는 순간 1회. 재실행해도 반복 없음. 판정 기준은 바꾸지 않음."""
    def _m(self, store):
        from upbit_link.monitor import Monitor
        m = Monitor(notify_mac=False)
        m.risk_store = (lambda: store.get("v"), lambda v: store.__setitem__("v", v))
        return m

    def test_transition_once_and_restart(self):
        store = {"v": '{"day": "2026-12-16", "state": "ok", "alerted": {}}'}
        m = self._m(store)
        d = "2026-12-16"
        self.assertIsNone(m.risk({"state": "ok", "day": d, "reason": ""}, now=100))
        self.assertIsNotNone(m.risk({"state": "reduce", "day": d, "reason": "-2.1%"}, now=110))
        self.assertIsNotNone(m.risk({"state": "halt", "day": d, "reason": "-3.2%"}, now=120))
        for t in range(130, 400, 5):
            self.assertIsNone(m.risk({"state": "halt", "day": d, "reason": "-3.5%"}, now=t))
        m2 = self._m(store)  # 연동 도우미 재시작
        self.assertIsNone(m2.risk({"state": "halt", "day": d, "reason": "-3.5%"}, now=500))
        # 회복 후 30분 안에 다시 중단 → 알림 없음, 30분 지나면 1회
        self.assertIsNone(m2.risk({"state": "ok", "day": d, "reason": ""}, now=600))
        self.assertIsNone(m2.risk({"state": "halt", "day": d, "reason": "-3.1%"}, now=700))
        self.assertIsNone(m2.risk({"state": "ok", "day": d, "reason": ""}, now=2000))
        self.assertIsNotNone(m2.risk({"state": "halt", "day": d, "reason": "-3.1%"}, now=2100))
        # 다음 날 다시 판정
        self.assertIsNotNone(m2.risk({"state": "halt", "day": "2026-12-17", "reason": "-3.3%"}, now=90000))

    def test_first_install_seeds_without_alert(self):
        store = {}
        m = self._m(store)
        self.assertIsNone(m.risk({"state": "halt", "day": "2026-12-16", "reason": "-18%"}, now=1))
        self.assertIn('"halt"', store["v"])


class TestAccountSummary(unittest.TestCase):
    def test_two_percentages_separate(self):
        from upbit_link.acct import summary, _day_start_ms
        day = "2026-12-16"; t0 = _day_start_ms(day)
        res = {"positions": [{"cost": 419216.0}], "trips": [
            {"closed_at": t0 + 3600e3, "pnl": 2000.0, "invested": 50000.0},
            {"closed_at": t0 + 7200e3, "pnl": -50000.0, "invested": 380000.0},
            {"closed_at": t0 + 9000e3, "pnl": 20000.0, "invested": 90000.0}]}
        risk = {"day": day, "today_realized": -28000.0, "unrealized": 6000.0, "state": "halt", "reason": "x"}
        hold = {"total": 847000.0, "krw": 414000.0, "coin_value": 433000.0, "rows": [{"currency": "ARK", "value": 421000.0, "baseline": False}, {"currency": "WEMIX", "value": None}]}
        meta = {}
        s = summary(res, risk, hold, [{"fee": 10.0}, {"fee": 5.5}], {"trading_capital": 100000}, meta.get, t0 + 10000e3)
        self.assertAlmostEqual(s["capital_pct"], -22.0)
        self.assertIsNone(s["account_pct"])           # 오늘 0시 총평가 미확보 → 추정하지 않음
        self.assertIsNotNone(s["account_pct_note"])
        meta["day_start_eval:" + day] = '{"total": 880000.0, "ts": 1}'
        s = summary(res, risk, hold, [], {"trading_capital": 100000}, meta.get, t0 + 10000e3)
        self.assertAlmostEqual(s["account_pct"], -22000 / 880000 * 100)
        self.assertAlmostEqual(s["realized_curve"]["min"], -48000.0)
        self.assertAlmostEqual(s["realized_curve"]["recovered"], -28000.0 + 48000.0)
        self.assertAlmostEqual(s["realized_curve"]["mdd"], -50000.0)
        self.assertEqual(len(s["warnings"]), 2)       # 투자금 초과 + 1회 매매 금액 초과
        self.assertEqual(s["unpriced"], ["WEMIX"])
        self.assertAlmostEqual(s["fees_today"], 0.0)
