import os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from upbit_link.picks import Picks  # noqa: E402


class PicksT(unittest.TestCase):
    def test_checkpoints(self):
        p = Picks(os.path.join(tempfile.mkdtemp(), "p.json"))
        t0 = 1797394164.0
        p.add_batch([{"batch": "b1", "t": t0 * 1000, "market": "KRW-A", "price": 100.0}])
        self.assertEqual(p.add_batch([{"batch": "b1", "t": t0 * 1000, "market": "KRW-A", "price": 100.0}]), 0, "중복 저장 안 함")
        p.update({"KRW-A": 101.0}, now=t0 + 4 * 60)
        self.assertNotIn("5", p.items[0]["after"])
        p.update({"KRW-A": 102.0}, now=t0 + 6 * 60)
        a = p.items[0]["after"]["5"]
        self.assertAlmostEqual(a["ret"], 2.0)
        self.assertEqual(a["lateMin"], 1.0)
        self.assertEqual(p.items[0]["maxSeen"], 102.0)
        p.update({"KRW-A": 99.0}, now=t0 + 70 * 60)
        self.assertEqual(sorted(p.items[0]["after"]), ["15", "30", "5", "60"])
        self.assertEqual(p.due(now=t0 + 70 * 60), [])
        self.assertEqual(Picks(p.path).items[0]["market"], "KRW-A", "파일에 저장됨")


if __name__ == "__main__":
    unittest.main()
