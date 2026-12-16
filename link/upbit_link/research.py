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
        "targetMissRate": ((len(closed) - len(tp_hit)) / len(closed) * 100) if closed else None,
        "lossRate": (sum(1 for x in pnls if x < 0) / len(pnls) * 100) if pnls else None,
        "costBuckets": buckets if research else None,
        "fills": fills, "stress": {str(k): realized - v for k, v in stress.items()}, "stressLoss": {str(k): v for k, v in stress.items()},
        "outage": outage,
        "dups": sum(1 for p in pos if p["dup"]), "dedupClosed": len(dedup), "dedupAvgRet": (sum(dr) / len(dr)) if dr else None,
    }


def build(now=None, path=STORE_PATH, since=SINCE):
    now = now or time.time() * 1000
    st = load_store(path)
    if st is None:
        return None
    pre = st.get("preLog") or []
    rows = []
    for key, label, _sig, research in ACCOUNTS:
        acc = st.get("account." + key)
        if acc:
            rows.append(account_report(key, label, research, acc, pre, since, now, _sig))
    return {"t": int(now), "since": since, "accounts": rows,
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
