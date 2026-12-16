"""종목 선정 능력 점검용 추천 기록 (v0.4.5) — 추천 시점 가격·판단을 저장하고 5·15·30·60분 뒤 가격을 자동 기록한다.
실제 주문 없음. 공개 시세(/v1/ticker)만 사용."""
import json
import os
import time

CHECKS = (5, 15, 30, 60)


class Picks:
    def __init__(self, path):
        self.path = path
        try:
            with open(path, encoding="utf-8") as f:
                self.items = json.load(f)
        except (OSError, ValueError):
            self.items = []

    def save(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.items, f, ensure_ascii=False)
        os.replace(tmp, self.path)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def add_batch(self, batch):
        have = {(x["batch"], x["market"]) for x in self.items}
        n = 0
        for x in batch:
            if (x["batch"], x["market"]) in have:
                continue
            x.setdefault("after", {})
            x.setdefault("maxSeen", x["price"])
            x.setdefault("minSeen", x["price"])
            self.items.append(x)
            n += 1
        if n:
            self.save()
        return n

    def due(self, now=None):
        now = now or time.time()
        out = set()
        for x in self.items:
            age = (now - x["t"] / 1000) / 60
            if age > 61:
                continue
            out.add(x["market"])
        return sorted(out)

    def update(self, prices, now=None):
        """prices: {market: price}. 체크포인트가 지나면 그때의 가격을 기록 (1분 넘게 늦으면 늦었다고 표시)."""
        now = now or time.time()
        changed = False
        for x in self.items:
            p = prices.get(x["market"])
            if p is None:
                continue
            age = (now - x["t"] / 1000) / 60
            if age <= 61:
                x["maxSeen"] = max(x["maxSeen"], p)
                x["minSeen"] = min(x["minSeen"], p)
                changed = True
            for m in CHECKS:
                k = str(m)
                if k not in x["after"] and age >= m:
                    x["after"][k] = {"price": p, "ret": (p / x["price"] - 1) * 100, "lateMin": round(age - m, 1)}
                    changed = True
        if changed:
            self.save()

    def public(self):
        return self.items[-30:]
