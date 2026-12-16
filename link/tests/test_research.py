import json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from upbit_link import research as R  # noqa: E402

S = R.SINCE


def trade(pid, t, side, price, qty, reason, kind=None, pnl=None):
    amt = price * qty
    return {"id": f"{pid}{t}", "posId": pid, "time": t, "code": "KRW-" + pid[:1].upper(), "name": "x", "side": side, "price": price, "qty": qty, "amount": amt, "fee": amt * 0.0005, "reason": reason, "kind": kind, "pnl": pnl}


class Research(unittest.TestCase):
    def store(self, acc, pre=None):
        d = tempfile.mkdtemp()
        p = os.path.join(d, "store.json")
        raw = {"upbitScanner.account.vStair": json.dumps(acc), "upbitScanner.preLog": json.dumps(pre or [])}
        with open(p, "w") as f:
            json.dump(raw, f)
        return p

    def test_metrics_costs_stress_dups(self):
        acc = {"initialCapital": 100000, "positions": {}, "cancels": [{"t": S + 5}], "trades": [
            trade("a1", S + 1000, "buy", 100, 200, "x (예상 왕복 비용 0.25%, ...)"),
            trade("a1", S + 600000, "sell", 103, 100, "1차 익절 (매수 호가 2단계 소진)", "tp1", 300),
            trade("a1", S + 1200000, "sell", 99, 100, "손절 (매수 호가 잔량 부족 — 50%는 최저 호가 -3% 가정 · 통신 장애 후 청산)", "stop", -100),
            trade("a2", S + 1300000, "buy", 100, 200, "x (예상 왕복 비용 0.65%)"),  # 같은 종목 60분 안 → 재진입
            trade("a2", S + 1500000, "sell", 97, 200, "손절 (호가 미수신 — 판정가 -0.5% 가정)", "stop", -600),
        ], "closed": [
            {"posId": "a1", "closedAt": S + 1200000, "pnl": 200}, {"posId": "a2", "closedAt": S + 1500000, "pnl": -600},
        ]}
        r = R.build(path=self.store(acc, [{"key": "pat_stair", "t": S + 1}, {"key": "pat_stair", "t": S - 10}]))
        a = r["accounts"][0]
        self.assertEqual((a["signals"], a["buys"], a["cancels"], a["closed"]), (1, 2, 1, 2), "신호는 비교 기간 이후만")
        self.assertAlmostEqual(a["realized"], -400)
        self.assertEqual(a["maxLossStreak"], 1)
        self.assertAlmostEqual(a["pf"], 200 / 600)
        self.assertEqual(a["targetMissRate"], 50.0)  # a2는 익절 없음
        self.assertEqual(a["lossRate"], 50.0)
        self.assertEqual(a["costBuckets"][0]["n"], 1)  # 0.25%
        self.assertEqual(a["costBuckets"][2]["n"], 1)  # 0.65%
        self.assertEqual(a["fills"]["실제 호가 체결"]["n"], 1)
        self.assertEqual(a["fills"]["가정 포함 (호가 잔량 부족)"]["n"], 1)
        self.assertEqual(a["fills"]["가정 (호가 미수신)"]["n"], 1)
        self.assertEqual(a["outage"]["n"], 1)
        self.assertAlmostEqual(a["stressLoss"]["3"], 0)
        self.assertAlmostEqual(a["stressLoss"]["10"], 99 * 100 * 0.5 * 0.07)
        self.assertEqual(a["dups"], 1)
        self.assertEqual(a["dedupClosed"], 1)
        self.assertAlmostEqual(a["avgHoldMin"], ((1200000 - 1000) / 60000 + (1500000 - 1300000) / 60000) / 2)

    def test_before_since_excluded(self):
        acc = {"initialCapital": 100000, "positions": {}, "cancels": [], "trades": [trade("b1", S - 1000, "buy", 100, 10, "x")], "closed": []}
        self.assertEqual(R.build(path=self.store(acc))["accounts"][0]["buys"], 0)

    def test_universe(self):
        mk = [{"market": "KRW-BTC"}, {"market": "KRW-USDT"}, {"market": "KRW-A", "market_event": {"warning": True}}, {"market": "KRW-B"}, {"market": "BTC-X"}]
        u = R.universe_diff(mk)
        self.assertEqual((u["total"], u["watched"], len(u["excluded"])), (4, 1, 3))

    def test_json_safe(self):
        acc = {"initialCapital": 100000, "positions": {}, "cancels": [], "trades": [trade("c1", S + 1, "buy", 100, 10, "x"), trade("c1", S + 2, "sell", 110, 10, "익절 (매수 호가 1단계 소진)", "tp2", 100)], "closed": [{"posId": "c1", "closedAt": S + 2, "pnl": 100}]}
        r = R.build(path=self.store(acc))
        json.loads(json.dumps(r, allow_nan=False))  # 손실 없는 계좌도 표준 JSON
        self.assertTrue(r["accounts"][0]["pfNoLoss"])

    def test_ledger_view(self):
        acc = {"initialCapital": 100000, "cash": 50000, "positions": {"KRW-C": {"code": "KRW-C", "name": "c", "avgPrice": 100, "lastPrice": 110, "qty": 500, "costBasis": 50025, "openedAt": S}}, "cancels": [],
               "trades": [trade("c1", S + 1, "buy", 100, 500, "x")], "closed": []}
        v = R.ledger_view(self.store(acc))
        a = v["accounts"][0]
        self.assertEqual((a["key"], a["buys"], a["sells"], len(a["positions"])), ("vStair", 1, 0, 1))
        self.assertGreater(a["unrealized"], 4000)
        self.assertEqual(a["lastBuy"], S + 1)

    def test_missing_store(self):
        self.assertIsNone(R.build(path="/nonexistent/store.json"))


if __name__ == "__main__":
    unittest.main()
