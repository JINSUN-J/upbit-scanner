"""전략별 독립 검증 성과 (v0.4.4) — 무인 실행기의 모의 장부(store.json)를 읽기 전용으로 집계한다.

- 무인 실행기를 재시작하지 않고 보고서만 바꾸기 위해 연동 도우미에서 계산한다.
- 비교 기간: v1.4.0 배포(2026-12-16 11:50) 이후 — 모든 계좌 같은 기간·같은 시세.
- 실시간 호가 기반 결과만 다룬다 (과거 1분봉 검증은 별도 파일·별도 표).
"""
import json
import os
import re
import time
from pathlib import Path

STORE_PATH = os.environ.get("UPBIT_VERIFY_STORE", str(Path.home() / "UpbitVerify" / "store.json"))
ARCHIVE_PATH = os.environ.get("UPBIT_VERIFY_ARCHIVE", str(Path.home() / "UpbitVerify" / "signals-archive.jsonl"))


def load_archive_tail(path, since, max_bytes=6_000_000):
    """완료된 신호 보관 파일(JSONL)의 끝부분에서 since 이후 신호만 읽는다."""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            f.seek(max(0, size - max_bytes))
            data = f.read().decode("utf-8", "ignore")
    except OSError:
        return []
    out = []
    for line in data.splitlines()[1:] if size > max_bytes else data.splitlines():
        try:
            x = json.loads(line)
        except ValueError:
            continue
        if x.get("t", 0) >= since:
            out.append(x)
    return out
SINCE = 1797389400000  # 2026-12-16 11:50 KST (v1.4.0 배포)
PREFIX = "upbitScanner."
FEE, SLIP = 0.05, 0.1  # 기본 설정값 (미실현 손익 정리 비용 계산용)

ACCOUNTS = [
    ("vPreGen", "급등 전조 (일반 시간대)", "pre_gen", True),
    ("vPreOpen", "급등 전조 (오전 9시 전후)", "pre_open9", True),
    ("vChase", "급등 후 추격 (비교용)", "chase15", True),
    ("vAccum", "연구: 매집 추정형", "pat_accum", True),
    ("vStair", "연구: 계단식 상승형", "pat_stair", True),
    ("vSecond", "연구: 2차 상승형", "pat_second", True),
    ("cmpNew", "기존: 새 방식 (전략별 평가)", None, False),
    ("cmpLegacy", "기존: 단일 점수표", None, False),
    ("inflowAuto", "기존: 유입 신호", None, False),
]
# 표본 수집 전용 계좌 (원금 100만 · 1회 2만, 시작 시각은 무인 실행기가 기록한 sampleStart)
SAMPLE_ACCOUNTS = [(k + "S", "표본용: " + l, sig, r) for k, l, sig, r in ACCOUNTS]
SIG_OF = {"vPreGen": "pre_gen", "vPreOpen": "pre_open9", "vChase": "chase15", "vAccum": "pat_accum", "vStair": "pat_stair", "vSecond": "pat_second",
          "cmpNew": "candNew", "cmpLegacy": "candLegacy", "inflowAuto": "inflow60"}
COST_BUCKETS = [(0, 0.3, "0.3% 이하"), (0.3, 0.5, "0.3~0.5%"), (0.5, 0.7, "0.5~0.7%"), (0.7, 1.0, "0.7~1.0%")]
STRESS = (3, 5, 10)
RE_COST = re.compile(r"예상 왕복 비용 ([0-9.]+)%")
RE_SHORT = re.compile(r"잔량 부족 — ([0-9]+)%는")


def load_store(path=STORE_PATH):
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except (OSError, ValueError):
        return None
    out = {}
    for k, v in raw.items():
        if k.startswith(PREFIX):
            try:
                out[k[len(PREFIX):]] = json.loads(v)
            except (TypeError, ValueError):
                pass
    return out


def fill_type(reason, research):
    if not research:
        return "체결가 기준 (기존 계좌 방식)"
    if "잔량 부족" in reason:
        return "가정 포함 (호가 잔량 부족)"
    if "호가 미수신" in reason:
        return "가정 (호가 미수신)"
    if "호가" in reason and "소진" in reason:
        return "실제 호가 체결"
    return "기타"


def positions_of(acc, since):
    """매수 시각이 since 이후인 포지션별로 매수·매도 체결을 묶는다."""
    by = {}
    for t in acc.get("trades") or []:
        by.setdefault(t.get("posId"), []).append(t)
    out = []
    for pid, ts in by.items():
        ts.sort(key=lambda x: x["time"])
        buys = [t for t in ts if t["side"] == "buy"]
        if not buys or buys[0]["time"] < since:
            continue
        sells = [t for t in ts if t["side"] == "sell"]
        out.append({"id": pid, "code": buys[0]["code"], "buy": buys[0], "sells": sells})
    closed = {c["posId"]: c for c in acc.get("closed") or []}
    for p in out:
        c = closed.get(p["id"])
        p["closed"] = c
        p["invested"] = sum(b["amount"] + b["fee"] for b in [p["buy"]])
    out.sort(key=lambda p: p["buy"]["time"])
    return out


def account_report(key, label, research, acc, pre_log, since, now, sig_key=None):
    pos = positions_of(acc, since)
    # 동일 종목·동일 상승 구간 재진입: 같은 계좌·같은 종목 직전 매수 후 60분 안
    last = {}
    for p in pos:
        prev = last.get(p["code"])
        p["dup"] = bool(prev is not None and p["buy"]["time"] - prev < 3600000)
        last[p["code"]] = p["buy"]["time"]
    closed = [p for p in pos if p["closed"]]
    openp = [p for p in pos if not p["closed"]]
    rets = [p["closed"]["pnl"] / p["invested"] * 100 if p["invested"] else 0 for p in closed]
    pnls = [p["closed"]["pnl"] for p in closed]
    gw = sum(x for x in pnls if x > 0)
    gl = -sum(x for x in pnls if x <= 0)
    cum, peak, mdd, st, mx = 0.0, 0.0, 0.0, 0, 0
    for x in pnls:
        cum += x
        peak = max(peak, cum)
        mdd = min(mdd, cum - peak)
        st = st + 1 if x <= 0 else 0
        mx = max(mx, st)
    cap = acc.get("initialCapital") or 100000
    unreal = 0.0
    for p in openp:
        live = (acc.get("positions") or {}).get(p["code"])
        if live and live.get("lastPrice"):
            unreal += live["qty"] * live["lastPrice"] * (1 - SLIP / 100) * (1 - FEE / 100) - live["costBasis"]
    tp_hit = [p for p in closed if any(s.get("kind") in ("tp1", "tp2") for s in p["sells"])]
    hold = [(p["closed"]["closedAt"] - p["buy"]["time"]) / 60000 for p in closed]
    # 거래 비용 구간 (연구 계좌: 진입 직전 호가로 계산한 예상 왕복 비용)
    buckets = []
    for lo, hi, nm in COST_BUCKETS:
        xs = []
        for p in closed:
            m = RE_COST.search(p["buy"].get("reason") or "")
            c = float(m.group(1)) if m else None
            if c is not None and ((lo == 0 and c <= hi) or (lo < c <= hi)):
                xs.append(p)
        r = [p["closed"]["pnl"] / p["invested"] * 100 for p in xs if p["invested"]]
        buckets.append({"label": nm, "n": len(xs), "winRate": (sum(1 for v in r if v > 0) / len(r) * 100) if r else None,
                        "avgRet": (sum(r) / len(r)) if r else None, "pnl": sum(p["closed"]["pnl"] for p in xs)})
    # 청산 체결 방식 · 스트레스 · 통신 장애
    fills, outage = {}, {"n": 0, "pnl": 0.0}
    stress = {s: 0.0 for s in STRESS}
    for p in closed:
        for s in p["sells"]:
            ft = fill_type(s.get("reason") or "", research)
            g = fills.setdefault(ft, {"n": 0, "pnl": 0.0})
            g["n"] += 1
            g["pnl"] += s.get("pnl") or 0
            m = RE_SHORT.search(s.get("reason") or "")
            if m:  # 부족분이 최저 호가 -3%가 아니라 -S%에 팔렸다면 추가 손실
                frac = float(m.group(1)) / 100
                for k in STRESS:
                    stress[k] += s["amount"] * frac * max(0, k - 3) / 100
            if "통신 장애 후 청산" in (s.get("reason") or ""):
                outage["n"] += 1
                outage["pnl"] += s.get("pnl") or 0
    realized = sum(pnls)
    # 표본 계좌: 기존 규칙이었다면 멈췄을 시각 이후에 산 거래와, 그 거래를 뺀 「제한 유지 시 가상 성과」
    halts = [h for h in (acc.get("shadowHalts") or []) if not h.get("reduce")]
    shadow = None
    if halts:
        def after(p):
            d = time.strftime("%Y-%m-%d", time.gmtime(p["buy"]["time"] / 1000 + 9 * 3600))
            h = next((x for x in halts if x.get("date") == d), None)
            return bool(h and p["buy"]["time"] >= h["t"])
        aft = [p for p in closed if after(p)]
        bef = [p for p in closed if not after(p)]
        m = lambda xs: {"n": len(xs), "pnl": sum(p["closed"]["pnl"] for p in xs), "avgRet": (sum(p["closed"]["pnl"] / p["invested"] * 100 for p in xs if p["invested"]) / len(xs)) if xs else None,  # noqa: E731
                        "win": (sum(1 for p in xs if p["closed"]["pnl"] > 0) / len(xs) * 100) if xs else None}
        shadow = {"halts": halts[-10:], "afterHalt": m(aft), "withLimit": m(bef), "openAfter": sum(1 for p in openp if after(p))}
    signals = sum(1 for x in pre_log if x.get("key") == sig_key and x.get("t", 0) >= since) if research else None
    cancels = [c for c in acc.get("cancels") or [] if c.get("t", 0) >= since]
    dedup = [p for p in closed if not p["dup"]]
    dr = [p["closed"]["pnl"] / p["invested"] * 100 for p in dedup if p["invested"]]
    return {
        "key": key, "label": label, "research": research,
        "signals": signals, "attempts": len(pos) + len(cancels), "buys": len(pos), "cancels": len(cancels), "closed": len(closed), "open": len(openp),
        "winRate": (sum(1 for v in rets if v > 0) / len(rets) * 100) if rets else None,
        "avgRet": (sum(rets) / len(rets)) if rets else None,
        "realized": realized, "unrealized": unreal, "mddKrw": mdd, "mddPct": mdd / cap * 100,
        "avgHoldMin": (sum(hold) / len(hold)) if hold else None, "maxLossStreak": mx,
        "pf": (gw / gl) if gl > 0 else None, "pfNoLoss": bool(gl == 0 and gw > 0),  # JSON에 무한대를 쓰지 않음 (손실 없음은 별도 표시)
        "pfLabel": "표본 없음" if not pnls else ("손실 없음" if gl == 0 else f"{gw / gl:.2f}"),
        "clusters": _clusters([p for p in closed if not p["dup"]]),
        "targetMissRate": ((len(closed) - len(tp_hit)) / len(closed) * 100) if closed else None,
        "lossRate": (sum(1 for x in pnls if x < 0) / len(pnls) * 100) if pnls else None,
        "costBuckets": buckets if research else None,
        "fills": fills, "stress": {str(k): realized - v for k, v in stress.items()}, "stressLoss": {str(k): v for k, v in stress.items()},
        "outage": outage,
        "shadow": shadow,
        "dups": sum(1 for p in pos if p["dup"]), "dedupClosed": len(dedup), "dedupAvgRet": (sum(dr) / len(dr)) if dr else None,
    }


def _clusters(positions, window_ms=600000):
    """같은 10분 안에 들어간 진입은 시장 전체 움직임의 영향을 함께 받으므로 1개 묶음으로 센다 → 유효 표본 수."""
    ts = sorted(p["buy"]["time"] for p in positions)
    n, last = 0, None
    for t in ts:
        if last is None or t - last >= window_ms:
            n += 1
            last = t
    return n


def missed(acc, signals, sig_key, since, settings_cost=0.3):
    """자금 부족으로 못 산 신호의 이후 성과: 같은 종목·같은 전략 신호(±3분)의 60분 뒤 등락과 첫 도달(익절/손절)."""
    sigs = [x for x in signals if x.get("strategy") == sig_key and not x.get("invalid")]
    out = []
    for c in acc.get("cancels") or []:
        if c.get("t", 0) < since or "현금 부족" not in (c.get("reason") or ""):
            continue
        m = next((x for x in sigs if x.get("code") == c.get("code") and abs(x.get("t", 0) - c["t"]) <= 180000), None)
        if not m:
            out.append({"code": c.get("code"), "t": c["t"], "matched": False})
            continue
        tr = m.get("track") or {}
        r60 = tr.get("60")
        out.append({"code": c.get("code"), "t": c["t"], "matched": True, "ret60": r60, "net60": (r60 - settings_cost) if r60 is not None else None, "firstHit": m.get("firstHit")})
    done = [x for x in out if x.get("net60") is not None]
    return {"n": len(out), "matched": sum(1 for x in out if x["matched"]), "settled": len(done),
            "avgNet60": (sum(x["net60"] for x in done) / len(done)) if done else None,
            "tp1": sum(1 for x in out if x.get("firstHit") == "tp1"), "stop": sum(1 for x in out if x.get("firstHit") == "stop")}


def build(now=None, path=STORE_PATH, since=SINCE, archive=ARCHIVE_PATH):
    now = now or time.time() * 1000
    st = load_store(path)
    if st is None:
        return None
    pre = st.get("preLog") or []
    sig_list = st.get("signals.v2") or []
    if isinstance(sig_list, dict):
        sig_list = sig_list.get("list") or []
    seen_ids = {x.get("id") for x in sig_list}
    sig_list = sig_list + [x for x in load_archive_tail(archive, since - 600000) if x.get("id") not in seen_ids]
    sample_since = st.get("sampleStart")
    rows, samples = [], []
    for key, label, _sig, research in ACCOUNTS:
        acc = st.get("account." + key)
        if acc:
            r = account_report(key, label, research, acc, pre, since, now, _sig)
            r["missed"] = missed(acc, sig_list, SIG_OF.get(key), since)
            rows.append(r)
    if sample_since:
        for key, label, _sig, research in SAMPLE_ACCOUNTS:
            acc = st.get("account." + key)
            if acc:
                samples.append(account_report(key, label, research, acc, pre, sample_since, now, _sig))
    study = study_build(st, pre, now)
    return {"t": int(now), "since": since, "accounts": rows, "samples": samples, "sampleSince": sample_since, "study": study,
            "note": "모든 계좌 같은 기간(v1.4.0 배포 후)·같은 실시간 시세. 연구 계좌는 실제 호가로 체결, 기존 계좌는 체결가+슬리피지 방식(기존 규칙 그대로)."}


# ---------- 감시 대상 306종목 vs 과거 검증 대상 차이 ----------
STABLES = {"USDT", "USDC", "USDS", "USD1", "USDE", "DAI", "PYUSD", "FDUSD", "TUSD", "USDP", "RLUSD", "USDG"}


def universe_diff(markets):
    """markets: /v1/market/all?is_details=true 결과. 전조 감시 제외 사유별 목록."""
    krw = [m for m in markets if str(m.get("market", "")).startswith("KRW-")]
    out = {"total": len(krw), "excluded": []}
    for m in krw:
        sym = m["market"][4:]
        ev = m.get("market_event") or {}
        why = []
        if m["market"] == "KRW-BTC":
            why.append("BTC (시장 기준 지표로만 사용)")
        if sym in STABLES:
            why.append("스테이블코인")
        if ev.get("warning") or m.get("market_warning") == "CAUTION":
            why.append("투자유의")
        if why:
            out["excluded"].append({"market": m["market"], "name": m.get("korean_name"), "why": " · ".join(why)})
    out["watched"] = out["total"] - len(out["excluded"])
    return out


# ---------- 무인 실행기 모의 장부 전체 보기 (아이폰 표시용, 읽기 전용) ----------
LEDGER_LABEL = {
    "paper": "모의투자 (수동·실전 후보 확인용)",
    "patternA": "PATTERN A 초기 모멘텀 (실전 후보 검증)", "patternB": "PATTERN B 눌림 회복 (실전 후보 검증)", "patternC": "PATTERN C (실전 후보 검증)",
    "inflowAuto": "기존: 유입 신호", "cmpNew": "기존: 새 방식 (전략별 평가)", "cmpLegacy": "기존: 단일 점수표",
    "vRotation": "전용 검증: 알트 순환매", "vTrend": "전용 검증: 중기 추세", "vVolBreakout": "전용 검증: 거래량 돌파",
    "vPreGen": "연구: 급등 전조 (일반)", "vPreOpen": "연구: 급등 전조 (9시 전후)", "vChase": "연구: 급등 후 추격 (비교용)",
    "vAccum": "연구: 매집 추정형", "vStair": "연구: 계단식 상승형", "vSecond": "연구: 2차 상승형",
}
LEDGER_ORDER = ["patternA", "patternB", "patternC", "paper", "vPreGen", "vPreOpen", "vChase", "vAccum", "vStair", "vSecond", "cmpNew", "cmpLegacy", "inflowAuto", "vRotation", "vTrend", "vVolBreakout"]


def ledger_view(path=STORE_PATH, trades_per=25):
    st = load_store(path)
    if st is None:
        return None
    try:
        mtime = os.path.getmtime(path) * 1000
    except OSError:
        mtime = None
    keys = [k[len("account."):] for k in st if k.startswith("account.") and k != "account.real"]
    order = {k: i for i, k in enumerate(LEDGER_ORDER)}
    keys.sort(key=lambda k: (order.get(k[:-1] if k.endswith("S") and k[:-1] in order else k, 99), k.endswith("S")))
    out = []
    for k in keys:
        a = st["account." + k]
        tr = a.get("trades") or []
        buys = [t for t in tr if t.get("side") == "buy"]
        sells = [t for t in tr if t.get("side") == "sell"]
        pos = []
        unreal = 0.0
        for p in (a.get("positions") or {}).values():
            last = p.get("lastPrice") or p.get("avgPrice")
            u = p["qty"] * last * (1 - SLIP / 100) * (1 - FEE / 100) - p["costBasis"]
            unreal += u
            pos.append({"code": p["code"], "name": p.get("name"), "avg": p.get("avgPrice"), "last": last, "qty": p["qty"], "cost": p["costBasis"], "unreal": u,
                        "openedAt": p.get("openedAt"), "stop": p.get("stop"), "tp1": p.get("tp1"), "tp2": p.get("tp2"), "tp1Done": bool(p.get("tp1Done"))})
        realized = sum(t.get("pnl") or 0 for t in sells)
        base = k[:-1] if k.endswith("S") and k[:-1] in LEDGER_LABEL else k
        out.append({
            "key": k, "label": ("표본용: " if base != k else "") + LEDGER_LABEL.get(base, k),
            "capital": a.get("initialCapital"), "cash": a.get("cash"), "buys": len(buys), "sells": len(sells),
            "realized": realized, "unrealized": unreal, "equity": (a.get("cash") or 0) + sum(p["cost"] for p in pos) + unreal,
            "lastBuy": buys[-1]["time"] if buys else None, "lastTrade": tr[-1]["time"] if tr else None,
            "positions": pos,
            "trades": [{"time": t["time"], "side": t["side"], "code": t["code"], "name": t.get("name"), "price": t["price"], "amount": t.get("amount"), "pnl": t.get("pnl"), "reason": (t.get("reason") or "")[:120]} for t in tr[-trades_per:][::-1]],
            "cancels": len(a.get("cancels") or []),
        })
    return {"storeTime": mtime, "accounts": out, "source": "Mac 무인 실행기 모의 장부 (store.json) 직접 읽기 — 가상 체결, 실제 주문 없음"}


# ---------- v1.5.0 2차 모의투자 검증 · 추격 제한 독립 검증 ----------
R2_BASES = [("patternA", "PATTERN A"), ("patternB", "PATTERN B"), ("patternC", "PATTERN C"), ("inflowAuto", "유입 신호 (기존)"), ("cmpNew", "새 방식 (전략별 평가)"),
            ("cmpLegacy", "단일 점수표"), ("vRotation", "알트 순환매"), ("vTrend", "중기 추세"), ("vVolBreakout", "거래량 돌파"), ("vPreGen", "급등 전조 (일반)"),
            ("vPreOpen", "급등 전조 (9시 전후)"), ("vChase", "급등 후 추격 (비교용)"), ("vAccum", "매집 추정형"), ("vStair", "계단식 상승형"), ("vSecond", "2차 상승형")]
RE_PRE15 = re.compile(r"신호 전 15분 (-?\d+\.\d+)%")


def group_summary(st, keys, since):
    """여러 계좌의 청산 거래를 청산 시각 순으로 합쳐 승률·순손익·PF·MDD·추격 정도를 계산."""
    closed, openn, unreal, buys, pre, caps, ended = [], 0, 0.0, 0, [], 0, 0
    for k in keys:
        acc = st.get("account." + k)
        if not acc:
            continue
        caps += acc.get("initialCapital") or 0
        if acc.get("sessionEnd"):
            ended += 1
        pos = positions_of(acc, since)
        buys += len(pos)
        for p in pos:
            m = RE_PRE15.search(p["buy"].get("reason") or "")
            if m:
                pre.append(float(m.group(1)))
            if p["closed"]:
                closed.append(p)
            else:
                openn += 1
                live = (acc.get("positions") or {}).get(p["code"])
                if live and live.get("lastPrice"):
                    unreal += live["qty"] * live["lastPrice"] * (1 - SLIP / 100) * (1 - FEE / 100) - live["costBasis"]
    closed.sort(key=lambda p: p["closed"]["closedAt"])
    pnls = [p["closed"]["pnl"] for p in closed]
    rets = [p["closed"]["pnl"] / p["invested"] * 100 for p in closed if p["invested"]]
    gw, gl = sum(x for x in pnls if x > 0), -sum(x for x in pnls if x <= 0)
    cum = peak = mdd = 0.0
    for x in pnls:
        cum += x
        peak = max(peak, cum)
        mdd = min(mdd, cum - peak)
    fees = sum((p["buy"].get("fee") or 0) + sum(s.get("fee") or 0 for s in p["sells"]) for p in closed)
    return {"accounts": len(keys), "capital": caps, "ended": ended, "buys": buys, "sells": sum(len(p["sells"]) for p in closed), "closed": len(closed), "open": openn,
            "winRate": (sum(1 for x in pnls if x > 0) / len(pnls) * 100) if pnls else None, "avgRet": (sum(rets) / len(rets)) if rets else None,
            "realized": sum(pnls), "unrealized": unreal, "retPct": (sum(pnls) + unreal) / caps * 100 if caps else None,
            "pf": (gw / gl) if gl > 0 else None, "pfLabel": "표본 없음" if not pnls else ("손실 없음" if gl == 0 else f"{gw / gl:.2f}"), "mddKrw": mdd,
            "fees": fees, "pre15Avg": (sum(pre) / len(pre)) if pre else None, "pre15Over1": sum(1 for x in pre if x > 1), "pre15Over2": sum(1 for x in pre if x > 2), "pre15N": len(pre)}


def study_build(st, pre, now):
    r2 = st.get("round2")
    out = {"round2": r2, "p0Start": st.get("p0Start"), "versionLog": st.get("versionLog") or []}
    if r2:
        since = r2["start"]
        out["r2"] = {"base": group_summary(st, [b + "R2" for b, _ in R2_BASES], since), "imp": group_summary(st, [b + "R2i" for b, _ in R2_BASES], since),
                     "rows": [{"key": b, "label": lb, "base": group_summary(st, [b + "R2"], since), "imp": group_summary(st, [b + "R2i"], since)} for b, lb in R2_BASES]}
        # 같은 시간대 1차 계좌 (기존 계좌가 2차 시작 이후 한 거래 — 대부분 당일 중단 상태)
        out["r1Same"] = group_summary(st, [b for b, _ in R2_BASES], since)
    # 1차 검증 (오늘 하루, 기존 15개 계좌)
    day0 = (int((now / 1000 + 9 * 3600) // 86400) * 86400 - 9 * 3600) * 1000
    out["r1Today"] = group_summary(st, [b for b, _ in R2_BASES], day0)
    p0 = st.get("p0Start")
    if p0:
        out["p0"] = {"new": group_summary(st, ["acNew"], p0), "ctl": group_summary(st, ["acCtl"], p0)}
    return out
