"""자동매매 엔진 재현 테스트 (가상 시세·가상 신호 — 실제 주문 없음)."""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from upbit_link import autotrade as AT  # noqa: E402
from upbit_link.report import render_daily, start_conditions  # noqa: E402


class Clock:
    def __init__(self, t=1797300000.0):
        self.t = t

    def __call__(self):
        return self.t


def gate(state="approved"):
    return {"key": "breakout|5", "name": "돌파 (5분)", "state": state, "label": "검증 통과" if state == "approved" else "검증 중", "passed": 7 if state == "approved" else 2, "total": 7, "checks": []}


class Env:
    def __init__(self):
        self.dir = tempfile.mkdtemp()
        self.clock = Clock()
        self.prices = {}
        self.sig_path = os.path.join(self.dir, "signals.json")
        self.stop_file = os.path.join(self.dir, "STOP")
        self.store = AT.Store(os.path.join(self.dir, "at.sqlite3"))
        self.tr = self.make()

    def make(self):
        return AT.AutoTrader(self.store, self.sig_path, lambda m: (self.prices[m], self.clock()) if m in self.prices else None, now_fn=self.clock, stop_file=self.stop_file)

    def signal(self, code="KRW-AAA", price=100.0, approved=True, gate_on=True, feed=True, age=0, btc=False):
        c = {"code": code, "name": code, "score": 75, "price": price, "entryLow": price * 0.997, "entryHigh": price * 1.002, "stop": price * 0.98, "tp1": price * 1.03, "tp2": price * 1.05, "rr": 1.7, "approved": ["breakout|5"] if approved else []}
        with open(self.sig_path, "w") as f:
            json.dump({"t": (self.clock() - age) * 1000, "feedOk": feed, "btcBlock": btc, "candidates": [c], "gates": [gate()], "settings": {"gateOn": gate_on}}, f)
        self.prices[code] = price


class Engine(unittest.TestCase):
    def setUp(self):
        self.e = Env()

    def test_starts_paused_and_no_entry(self):
        self.e.signal()
        self.e.tr.tick()
        self.assertEqual(self.e.tr.status(), "paused")
        self.assertEqual(self.e.tr.positions("paper"), [])

    def test_entry_only_gate_approved_fresh_in_range(self):
        tr = self.e.tr
        tr.resume()
        self.e.signal(approved=False); tr.tick(); self.assertEqual(tr.positions("paper"), [], "미검증 후보 매수 금지")
        self.e.signal(gate_on=False); tr.tick(); self.assertEqual(tr.positions("paper"), [], "게이트 꺼짐 시 매수 금지")
        self.e.signal(age=15); tr.tick(); self.assertEqual(tr.positions("paper"), [], "오래된 신호 매수 금지")
        self.e.signal(feed=False); tr.tick(); self.assertEqual(tr.positions("paper"), [], "시세 끊김 시 매수 금지")
        self.e.signal(btc=True); tr.tick(); self.assertEqual(tr.positions("paper"), [], "BTC 급락 시 매수 금지")
        self.e.signal(); self.e.prices["KRW-AAA"] = 101.5; tr.tick(); self.assertEqual(tr.positions("paper"), [], "범위 밖 매수 금지")
        self.e.signal(); tr.tick()
        pos = tr.positions("paper")
        self.assertEqual(len(pos), 1)
        self.assertAlmostEqual(pos[0]["cost"], 20000 * (1 + AT.LIMITS["paper_fee"]))
        self.assertEqual(tr.positions("live"), [], "실전 장부는 비활성")

    def test_one_position_no_averaging(self):
        tr = self.e.tr; tr.resume()
        self.e.signal(); tr.tick()
        self.e.signal(code="KRW-BBB"); tr.tick()
        self.e.signal(); tr.tick()
        self.assertEqual(len(tr.positions("paper")), 1)
        self.assertEqual(len(self.e.store.q("SELECT * FROM at_orders WHERE side='bid'")), 1)

    def test_tp1_tp2_split_and_fees(self):
        tr = self.e.tr; tr.resume()
        self.e.signal(); tr.tick()
        avg = tr.positions("paper")[0]["avg"]
        self.e.prices["KRW-AAA"] = avg * 1.031; tr.tick()
        p = tr.positions("paper")[0]
        self.assertTrue(p["tp1_done"]); self.assertAlmostEqual(p["qty"], 20000 / avg * 0.5, places=6)
        self.e.prices["KRW-AAA"] = avg * 1.051; tr.tick()
        self.assertEqual(tr.positions("paper"), [])
        t = tr.trades("paper")[0]
        expect = (avg * 1.031 * (1 - .0005) + avg * 1.051 * (1 - .0005)) / 2 * (20000 / avg) * (1 - .0005) - 20000 * 1.0005
        self.assertAlmostEqual(t["pnl"], expect, places=2)
        self.assertGreater(t["fees"], 0)

    def test_stop_and_daily_halt_streak_and_total_termination(self):
        tr = self.e.tr; tr.resume()
        for i in range(3):
            code = f"KRW-S{i}"
            self.e.signal(code=code); tr.tick()
            self.e.prices[code] = tr.positions("paper")[0]["avg"] * 0.979; tr.tick()
            self.e.clock.t += 60
        self.assertEqual(len(tr.trades("paper")), 3)
        self.assertIn("연속 손실", tr.day_halt("paper"))
        self.e.signal(code="KRW-NEW"); tr.tick()
        self.assertEqual(tr.positions("paper"), [], "당일 중단 후 매수 금지")
        with self.assertRaises(ValueError):
            tr.resume()
        # 누적 손실 1만 원 → 모의 장부 종료 (실전 상태는 영향 없음)
        self.e.store.x("INSERT INTO at_trades VALUES('x','paper','KRW-Z','z',0,0,20000,10000,0,-10000,-0.5,'stop','')")
        tr._after_close("paper")
        self.assertTrue(tr.terminated("paper"))
        self.assertNotEqual(tr.status(), "terminated")

    def test_daily_loss_2000(self):
        tr = self.e.tr
        self.e.store.x("INSERT INTO at_trades VALUES('a','paper','KRW-Z','z',?,?,20000,17900,10,-2100,-0.1,'stop','')", (self.e.clock(), self.e.clock()))
        self.assertIn("오늘 손실", tr.day_halt("paper"))

    def test_restart_pauses(self):
        self.e.tr.resume()
        self.assertEqual(self.e.tr.status(), "running")
        tr2 = self.e.make()
        self.assertEqual(tr2.status(), "running", "모의 전용은 재시작 후 계속")
        tr3 = AT.AutoTrader(self.e.store, self.e.sig_path, lambda m: None, now_fn=self.e.clock, stop_file=self.e.stop_file, live_executor=object())
        self.assertEqual(tr3.status(), "paused", "실전 주문 수단이 있으면 재시작 시 일시정지")
        self.assertIn("재시작", self.e.store.get("status_reason"))

    def test_live_disabled_everywhere(self):
        tr = self.e.tr
        self.e.store.set("live_approved", True)
        tr.live_exec = object()
        tr.approval_ok = lambda: True
        self.assertFalse(AT.LIVE_ORDERS_ALLOWED_IN_CODE)
        self.assertFalse(tr.live_enabled(), "코드 상수가 False면 승인·키가 있어도 실전 주문 불가")
        with self.assertRaises(PermissionError):
            tr._executor("live")

    def test_stop_persists_across_restart(self):
        self.e.tr.resume(); self.e.tr.stop("test")
        tr2 = self.e.make()
        self.assertEqual(tr2.status(), "stopped", "긴급 정지는 재시작 후에도 유지")
        self.e.signal(); tr2.tick()
        self.assertEqual(tr2.positions("paper"), [])

    def test_live_requires_subpocket(self):
        tr = self.e.tr
        self.e.store.set("live_approved", True); tr.live_exec = object(); tr.approval_ok = lambda: True
        orig = AT.LIVE_ORDERS_ALLOWED_IN_CODE
        try:
            AT.LIVE_ORDERS_ALLOWED_IN_CODE = True
            tr.pocket_fn = lambda: "main"
            self.assertFalse(tr.live_enabled(), "메인포켓에서는 모든 조건이 있어도 실전 금지")
            tr.pocket_fn = lambda: "sub"
            self.assertTrue(tr.live_enabled())
        finally:
            AT.LIVE_ORDERS_ALLOWED_IN_CODE = orig

    def test_comm_failure_blocks_buy(self):
        tr = self.e.tr; tr.resume()
        self.e.signal(); del self.e.prices["KRW-AAA"]; tr.tick()
        self.assertEqual(tr.positions("paper"), [], "시세 응답 없음 → 매수 안 함")

    def test_periods(self):
        trs = [{"closed": 1797300000 + i * 86400, "pnl": p} for i, p in enumerate([100, -50, 30])]
        pr = AT.AutoTrader.periods(trs)
        self.assertEqual(len(pr["day"]), 3)
        self.assertAlmostEqual(sum(g["pnl"] for g in pr["month"]), 80)

    def test_slot_reports(self):
        from upbit_link import report as R
        from datetime import datetime, timedelta, timezone
        kst = timezone(timedelta(hours=9))
        t = lambda h, m: datetime(2026, 12, 16, h, m, tzinfo=kst).timestamp()  # noqa: E731
        self.assertEqual(R.due_slot(t(9, 59))[:2], ("2026-12-15", "2200"))
        self.assertEqual(R.due_slot(t(10, 0))[:2], ("2026-12-16", "1000"))
        self.assertEqual(R.due_slot(t(21, 59))[:2], ("2026-12-16", "1000"))
        self.assertEqual(R.due_slot(t(23, 0))[:2], ("2026-12-16", "2200"))
        st = self.e.tr.state(); st["start_conditions"] = []
        d = tempfile.mkdtemp()
        self.assertIsNone(R.write_slot(st, None, None, None, d, now=t(10, 3)), "자료 대기")
        p = R.write_slot(st, None, None, None, d, now=t(10, 12))
        self.assertTrue(p.endswith("autotrade-2026-12-16-1000.html"))
        html = open(p, encoding="utf-8").read()
        self.assertIn("오전 10시 기준", html)
        self.assertIn("오늘 분석 결과 없음", html)
        self.assertNotIn("지연 생성", html.split("<h2>")[0])
        self.assertIsNone(R.write_slot(st, None, None, None, d, now=t(10, 14)), "같은 기준 보고서는 한 번만")
        hold = {"ts": 1, "krw": 1, "total": 1, "eval_pnl": 0, "rows": []}
        mor = {"day": "2026-12-16", "live": {"ok": False, "reason": "x"}}
        p3 = R.write_slot(st, None, mor, hold, d, now=t(10, 20))
        self.assertTrue(p3 and "실제 계좌 (조회 전용)" in open(p3, encoding="utf-8").read(), "자료가 모이면 한 번 다시 작성")
        self.assertIsNone(R.write_slot(st, None, mor, hold, d, now=t(10, 25)))
        self.assertIsNone(R.write_slot(st, None, None, None, d, now=t(22, 3)), "10분 동안은 자료 대기")
        p2 = R.write_slot(st, None, None, None, d, now=t(23, 40))
        self.assertIn("지연 생성", open(p2, encoding="utf-8").read())
        self.assertEqual(R.list_reports(d)[0], "autotrade-2026-12-16-2200.html")

    def test_unknown_order_no_duplicate(self):
        tr = self.e.tr; tr.resume()
        calls = {"n": 0}

        class Flaky(AT.PaperExecutor):
            def submit(s, o, price):
                calls["n"] += 1
                raise TimeoutError("응답 없음")

            def lookup(s, o):
                return {"state": "done", "uuid": "u1", "exec_qty": 200.0, "exec_funds": 20000.0, "fee": 10.0}
        tr.paper = Flaky()
        self.e.signal(); tr.tick()
        self.assertEqual(calls["n"], 1)
        self.e.signal(); tr.tick()
        self.assertEqual(calls["n"], 1, "확정 전 재전송 금지")
        self.assertEqual(len(tr.positions("paper")), 1, "조회로 체결 확정")
        self.assertEqual(len(self.e.store.q("SELECT * FROM at_orders WHERE side='bid'")), 1)

    def test_partial_fill_recorded(self):
        tr = self.e.tr; tr.resume()

        class Partial(AT.PaperExecutor):
            def submit(s, o, price):
                return {"state": "done", "uuid": "p", "exec_qty": 120.0, "exec_funds": 12000.0, "fee": 6.0}
        tr.paper = Partial()
        self.e.signal(); tr.tick()
        p = tr.positions("paper")[0]
        self.assertAlmostEqual(p["qty"], 120.0); self.assertAlmostEqual(p["cost"], 12006.0)

    def test_stop_file_and_emergency(self):
        tr = self.e.tr; tr.resume()
        open(self.e.stop_file, "w").close()
        self.e.signal(); tr.tick()
        self.assertEqual(tr.status(), "stopped")
        self.assertEqual(tr.positions("paper"), [])
        with self.assertRaises(ValueError):
            tr.resume()
        os.remove(self.e.stop_file)
        tr.resume(); self.e.signal(); tr.tick()
        self.assertEqual(len(tr.positions("paper")), 1)
        tr.stop("test")
        self.assertEqual(tr.liquidate("paper"), ["KRW-AAA"])
        self.assertEqual(tr.positions("paper"), [])

    def test_exit_paused_when_price_stale(self):
        tr = self.e.tr; tr.resume()
        self.e.signal(); tr.tick()
        del self.e.prices["KRW-AAA"]
        tr.tick()
        self.assertEqual(len(tr.positions("paper")), 1)
        self.assertIn("감시 중단", tr.summary("paper")["positions"][0]["watch"])

    def test_report_and_conditions(self):
        st = self.e.tr.state()
        sig = {"gates": [gate("pending")], "settings": {"gateOn": True}}
        conds = start_conditions(st, sig)
        self.assertEqual(len(conds), 8)
        self.assertTrue(any('서브포켓' in c['label'] and not c['pass'] for c in conds))
        self.assertFalse(conds[0]["pass"])
        html = render_daily(st, sig)
        self.assertIn("실전 자동매매 시작 조건", html)
        self.assertIn("비활성", html)


class StaticSafety(unittest.TestCase):
    def test_no_transfer_withdraw_order_code(self):
        src = "".join(p.read_text(encoding="utf-8") for p in (Path(__file__).resolve().parents[1] / "upbit_link").glob("*.py"))
        for bad in [r"/v1/pockets", r"universal_transfer", r"/v1/withdraws", r"/v1/deposits", r"\.post\(", r"\.delete\(", r"/v1/orders['\"]\s*[,)]"]:
            self.assertIsNone(re.search(bad, src), f"금지된 API 흔적: {bad}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
