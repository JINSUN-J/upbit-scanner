"""실전 자동매매 엔진 (v0.3.0) — 기본 비활성. 서브포켓 전용.

구조
- 장부(book) 2개를 따로 운영·집계한다: paper(모의, 실제 시세로 가상 체결) / live(실전, 실제 주문).
- live 장부는 「실전 승인 기록 + 주문 전용 키 + 코드 상수 허용」 세 가지가 모두 있어야 주문을 보낸다. 하나라도 없으면 주문 코드가 호출되지 않는다.
- 매수 후보는 무인 실행기가 내보내는 signals.json의 「검증 게이트 통과 전략이 발동한 후보」만 쓴다 (게이트가 꺼져 있으면 전부 거부).

고정 한도 (설정 화면에서 올릴 수 없음)
- 전용 자금 100,000원 · 1회 매수 20,000원 · 동시 보유 1종목 · 물타기 금지
- 익절 +3%에서 50%, +5%에서 나머지 · 손절 -2% (실제 평균 체결가 기준)
- 일일 손실 2,000원이면 그날 중단 · 3회 연속 손실이면 그날 중단 · 누적 손실 10,000원이면 자동매매 종료(수동 해제 전까지)

안전장치
- 프로그램이 다시 시작되면 신규 매수는 「일시정지」 상태로 시작한다 (사용자가 재개해야 함). 보유 포지션의 손절·익절 관리는 계속.
- 주문마다 고유 identifier를 먼저 DB에 기록한 뒤 보낸다. 응답이 끊기면 다시 보내지 않고 identifier로 조회해 결과를 확정한다 (중복 주문 방지).
- 확정되지 않은 주문이 하나라도 있으면 새 주문을 내지 않는다.
- 시세가 10초 넘게 오래됐거나 신호가 10초 넘게 지났으면 매수하지 않는다. 시세가 없으면 손절·익절 판단도 하지 않고 「감시 중단」으로 표시한다.
- 긴급 정지: 아이폰 대시보드 버튼 또는 Mac의 STOP 파일. 정지 = 신규 매수 금지(보유 관리 계속). 「정지 + 전량 매도」는 별도 확인 후.
- 자산 이전·출금·입금 API는 코드에 없다 (정적 테스트로 확인).
"""
import json
import os
import sqlite3
import threading
import time
import uuid as uuidlib
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))

LIMITS = {
    "capital": 100000, "order_krw": 20000, "max_positions": 1,
    "tp1_pct": 3.0, "tp1_ratio": 0.5, "tp2_pct": 5.0, "sl_pct": 2.0,
    "daily_loss": 2000, "total_loss": 10000, "max_consec_losses": 3,
    "signal_max_age": 10, "price_max_age": 10, "reentry_cooldown": 1800,
    "paper_fee": 0.0005, "paper_slip": 0.0005, "unknown_order_timeout": 30,
}
# 실전 주문 허용 코드 상수. 최종 승인 전 배포판에서는 False로 둔다 (승인 기록이 있어도 주문하지 않음).
LIVE_ORDERS_ALLOWED_IN_CODE = False


def kst_day(ts=None):
    return datetime.fromtimestamp(ts if ts is not None else time.time(), KST).strftime("%Y-%m-%d")


SCHEMA = """
CREATE TABLE IF NOT EXISTS at_state (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS at_orders (identifier TEXT PRIMARY KEY, book TEXT, market TEXT, side TEXT, kind TEXT, req_krw REAL, req_qty REAL,
  state TEXT, uuid TEXT, exec_qty REAL, exec_funds REAL, fee REAL, created REAL, updated REAL, note TEXT);
CREATE TABLE IF NOT EXISTS at_positions (book TEXT, market TEXT, qty REAL, cost REAL, avg REAL, opened REAL, tp1_done INTEGER, high REAL, name TEXT, strategy TEXT,
  PRIMARY KEY (book, market));
CREATE TABLE IF NOT EXISTS at_trades (id TEXT PRIMARY KEY, book TEXT, market TEXT, name TEXT, opened REAL, closed REAL, cost REAL, proceeds REAL, fees REAL, pnl REAL, ret REAL, exit_kind TEXT, strategy TEXT);
CREATE TABLE IF NOT EXISTS at_events (ts REAL, book TEXT, level TEXT, message TEXT);
"""


class Store:
    def __init__(self, path):
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.lock = threading.RLock()
        with self.lock:
            self.db.executescript(SCHEMA)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    def q(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args).fetchall()

    def x(self, sql, args=()):
        with self.lock:
            self.db.execute(sql, args)

    def get(self, k, default=None):
        r = self.q("SELECT v FROM at_state WHERE k=?", (k,))
        return json.loads(r[0][0]) if r else default

    def set(self, k, v):
        self.x("INSERT OR REPLACE INTO at_state(k, v) VALUES(?, ?)", (k, json.dumps(v)))

    def event(self, book, level, message, now=None):
        self.x("INSERT INTO at_events VALUES(?,?,?,?)", (now or time.time(), book, level, message))


# ---------- 체결 실행기 ----------
class PaperExecutor:
    """모의: 확인한 시세에 슬리피지를 더해 즉시 전량 체결."""
    live = False

    def __init__(self, fee=LIMITS["paper_fee"], slip=LIMITS["paper_slip"]):
        self.fee, self.slip = fee, slip

    def submit(self, o, price):
        if o["side"] == "bid":
            px = price * (1 + self.slip)
            funds = o["req_krw"]
            qty = funds / px
        else:
            px = price * (1 - self.slip)
            qty = o["req_qty"]
            funds = qty * px
        return {"state": "done", "uuid": "paper-" + o["identifier"], "exec_qty": qty, "exec_funds": funds, "fee": funds * self.fee}

    def lookup(self, o):
        return None


class LiveExecutor:
    """실전: 업비트 주문 API. order_client는 주문 전용 키를 쓰는 별도 클라이언트 (기본 미설정)."""
    live = True

    def __init__(self, order_client):
        self.c = order_client

    @staticmethod
    def _norm(r):
        if not r:
            return None
        trades = r.get("trades") or []
        qty = float(r.get("executed_volume") or 0)
        funds = sum(float(t.get("funds") or 0) for t in trades) if trades else None
        state = r.get("state")
        done = state in ("done", "cancel")
        return {"state": ("done" if done else "wait"), "raw_state": state, "uuid": r.get("uuid"), "exec_qty": qty,
                "exec_funds": funds if funds is not None else qty * float(r.get("avg_price") or r.get("price") or 0), "fee": float(r.get("paid_fee") or 0)}

    def submit(self, o, price):
        if o["side"] == "bid":
            r = self.c.place_order(market=o["market"], side="bid", ord_type="price", price=str(int(o["req_krw"])), identifier=o["identifier"])
        else:
            r = self.c.place_order(market=o["market"], side="ask", ord_type="market", volume=f"{o['req_qty']:.8f}", identifier=o["identifier"])
        # 시장가 주문 응답은 접수 상태일 수 있으므로 곧바로 조회해 체결을 확정한다
        got = self.lookup(o) or {"state": "wait", "uuid": r.get("uuid"), "exec_qty": 0, "exec_funds": 0, "fee": 0}
        return got

    def lookup(self, o):
        return self._norm(self.c.get_order(identifier=o["identifier"]))


# ---------- 엔진 ----------
class AutoTrader:
    def __init__(self, store: Store, signals_path, quote_fn, live_executor=None, now_fn=time.time, stop_file=None, approval_ok_fn=None):
        self.s = store
        self.signals_path = signals_path
        self.quote = quote_fn          # market -> (price, ts) 또는 None (공개 시세, 확인 시각 포함)
        self.now = now_fn
        self.stop_file = stop_file
        self.paper = PaperExecutor()
        self.live_exec = live_executor
        self.approval_ok = approval_ok_fn or (lambda: False)
        self.pocket_fn = lambda: None
        self.lock = threading.RLock()
        # 재시작 안전장치: 긴급 정지(stopped)는 그대로 유지.
        # 모의 전용(주문 수단 없음)이면 재부팅 후에도 모의 자동매매를 이어감, 실전 주문 수단이 있으면 일시정지로 시작.
        st = self.s.get("status", "paused")
        if st == "running" and self.live_exec is None:
            self.s.event("all", "info", "재시작 감지: 모의 자동매매 계속 (실전 주문 수단 없음)")
        elif st == "running":
            self.s.set("status", "paused")
            self.s.set("status_reason", "프로그램 재시작 — 보유 관리만 계속, 신규 매수는 수동 재개 필요")
            self.s.event("all", "warn", "재시작 감지: 신규 매수 일시정지")
        elif self.s.get("status") is None:
            self.s.set("status", "paused")
            self.s.set("status_reason", "처음 시작 — 재개 전까지 신규 매수 없음")

    # ----- 상태 -----
    def live_enabled(self):
        # 실전 주문 = 코드 상수 허용 + 주문 키 + 승인 + 「서브포켓으로 자금 분리됨」 모두 필요 (메인포켓에서는 절대 실전 주문 안 함)
        return bool(LIVE_ORDERS_ALLOWED_IN_CODE and self.live_exec is not None and self.approval_ok() and self.s.get("live_approved", False) and self.pocket_fn() == "sub")

    def status(self):
        return self.s.get("status", "paused")

    def stop(self, reason="긴급 정지"):
        with self.lock:
            if self.status() != "terminated":
                self.s.set("status", "stopped")
            self.s.set("status_reason", reason)
            self.s.event("all", "danger", f"긴급 정지: {reason}")

    def resume(self):
        with self.lock:
            st = self.status()
            if st == "terminated":
                raise ValueError("누적 손실 한도로 종료된 상태입니다. 수동 해제(Mac에서 명령) 전까지 재개할 수 없습니다.")
            for book in ("paper", "live"):
                h = self.day_halt(book)
                if h:
                    raise ValueError(f"{'모의' if book == 'paper' else '실전'} 장부가 오늘 중단 상태입니다: {h}")
            if self.stop_file and os.path.exists(self.stop_file):
                raise ValueError("Mac의 STOP 파일이 있습니다. 파일을 지운 뒤 재개하세요.")
            self.s.set("status", "running")
            self.s.set("status_reason", "")
            self.s.event("all", "info", "신규 매수 재개")

    # ----- 집계 -----
    def trades(self, book, day=None):
        rows = self.s.q("SELECT id, book, market, name, opened, closed, cost, proceeds, fees, pnl, ret, exit_kind, strategy FROM at_trades WHERE book=? ORDER BY closed", (book,))
        out = [dict(zip(("id", "book", "market", "name", "opened", "closed", "cost", "proceeds", "fees", "pnl", "ret", "exit_kind", "strategy"), r)) for r in rows]
        return [t for t in out if kst_day(t["closed"]) == day] if day else out

    def day_halt(self, book, now=None):
        day = kst_day(now or self.now())
        td = self.trades(book, day)
        pnl = sum(t["pnl"] for t in td)
        if pnl <= -LIMITS["daily_loss"]:
            return f"오늘 손실 {pnl:,.0f}원 ≤ -{LIMITS['daily_loss']:,}원"
        streak = 0
        for t in reversed(td):
            if t["pnl"] < 0:
                streak += 1
            else:
                break
        if streak >= LIMITS["max_consec_losses"]:
            return f"오늘 {streak}회 연속 손실"
        return None

    def total_pnl(self, book):
        return sum(t["pnl"] for t in self.trades(book))

    def positions(self, book):
        rows = self.s.q("SELECT market, qty, cost, avg, opened, tp1_done, high, name, strategy FROM at_positions WHERE book=?", (book,))
        return [dict(zip(("market", "qty", "cost", "avg", "opened", "tp1_done", "high", "name", "strategy"), r)) for r in rows]

    def open_orders(self, book=None):
        sql = "SELECT identifier, book, market, side, kind, req_krw, req_qty, state, uuid, created FROM at_orders WHERE state IN ('pending','unknown','wait')"
        rows = self.s.q(sql + (" AND book=?" if book else ""), (book,) if book else ())
        return [dict(zip(("identifier", "book", "market", "side", "kind", "req_krw", "req_qty", "state", "uuid", "created"), r)) for r in rows]

    def cash(self, book):
        invested = sum(p["cost"] for p in self.positions(book))
        return LIMITS["capital"] + self.total_pnl(book) - invested

    # ----- 신호 -----
    def read_signals(self):
        try:
            with open(self.signals_path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def fresh_price(self, market):
        q = self.quote(market)
        if not q:
            return None
        price, ts = q
        if not price or self.now() - ts > LIMITS["price_max_age"]:
            return None
        return price

    # ----- 주문 (공통) -----
    def _executor(self, book):
        if book == "live":
            if not self.live_enabled():
                raise PermissionError("실전 주문 비활성 (최종 승인 전)")
            return self.live_exec
        return self.paper

    def _place(self, book, market, side, kind, price, krw=None, qty=None):
        if self.open_orders(book):
            return None  # 확정 안 된 주문이 있으면 새 주문 금지
        ex = self._executor(book)
        ident = f"usl-{book}-{uuidlib.uuid4().hex[:20]}"
        now = self.now()
        self.s.x("INSERT INTO at_orders VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (ident, book, market, side, kind, krw, qty, "pending", None, 0, 0, 0, now, now, ""))
        o = {"identifier": ident, "book": book, "market": market, "side": side, "kind": kind, "req_krw": krw, "req_qty": qty}
        try:
            r = ex.submit(o, price)
        except Exception as e:  # noqa: BLE001 — 통신 장애: 재전송하지 않고 조회로 확정
            self.s.x("UPDATE at_orders SET state='unknown', updated=?, note=? WHERE identifier=?", (self.now(), f"{type(e).__name__}: {str(e)[:120]}", ident))
            self.s.event(book, "warn", f"주문 응답 없음 → 재전송하지 않고 조회로 확인 예정 ({market} {side})")
            return None
        return self._apply(o, r)

    def _apply(self, o, r):
        ident, book, market = o["identifier"], o["book"], o["market"]
        if r is None or r.get("state") != "done":
            self.s.x("UPDATE at_orders SET state='wait', uuid=?, updated=? WHERE identifier=?", ((r or {}).get("uuid"), self.now(), ident))
            return None
        qty, funds, fee = float(r["exec_qty"] or 0), float(r["exec_funds"] or 0), float(r["fee"] or 0)
        self.s.x("UPDATE at_orders SET state='done', uuid=?, exec_qty=?, exec_funds=?, fee=?, updated=? WHERE identifier=?", (r.get("uuid"), qty, funds, fee, self.now(), ident))
        if qty <= 0:
            self.s.event(book, "warn", f"주문 미체결 종료 ({market} {o['side']})")
            return r
        if o["side"] == "bid":
            cost = funds + fee
            self.s.x("INSERT OR REPLACE INTO at_positions VALUES(?,?,?,?,?,?,?,?,?,?)", (book, market, qty, cost, funds / qty, self.now(), 0, funds / qty, o.get("name") or market, o.get("strategy") or ""))
            self.s.event(book, "info", f"매수 체결 {market} {qty:.8g}개 · 평균 {funds / qty:,.4g} · 수수료 {fee:,.0f}원{' (부분 체결)' if o.get('req_krw') and funds < o['req_krw'] * 0.99 else ''}")
        else:
            p = next((x for x in self.positions(book) if x["market"] == market), None)
            if not p:
                return r
            sold = min(qty, p["qty"])
            part_cost = p["cost"] * (sold / p["qty"])
            proceeds = funds - fee
            left = p["qty"] - sold
            acc = self.s.get(f"acc:{book}:{market}", {"proceeds": 0.0, "fees": 0.0, "cost": 0.0})
            acc = {"proceeds": acc["proceeds"] + proceeds, "fees": acc["fees"] + fee, "cost": acc["cost"] + part_cost}
            if left <= p["qty"] * 1e-6:
                total_cost = acc["cost"]
                pnl = acc["proceeds"] - total_cost
                self.s.x("INSERT INTO at_trades VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", (ident, book, market, p["name"], p["opened"], self.now(), total_cost, acc["proceeds"], acc["fees"], pnl, pnl / total_cost if total_cost else 0, o["kind"], p["strategy"]))
                self.s.x("DELETE FROM at_positions WHERE book=? AND market=?", (book, market))
                self.s.set(f"acc:{book}:{market}", None)
                self.s.set(f"last_exit:{book}:{market}", self.now())
                self.s.event(book, "info" if pnl >= 0 else "warn", f"청산 {market} ({o['kind']}) 손익 {pnl:+,.0f}원 ({pnl / total_cost * 100 if total_cost else 0:+.2f}%)")
                self._after_close(book)
            else:
                self.s.x("UPDATE at_positions SET qty=?, cost=?, tp1_done=1 WHERE book=? AND market=?", (left, p["cost"] - part_cost, book, market))
                self.s.set(f"acc:{book}:{market}", acc)
                self.s.event(book, "info", f"1차 익절 {market} {sold:.8g}개 매도")
        return r

    def terminated(self, book):
        return bool(self.s.get(f"terminated:{book}", False))

    def _after_close(self, book):
        if self.total_pnl(book) <= -LIMITS["total_loss"] and not self.terminated(book):
            self.s.set(f"terminated:{book}", True)
            msg = f"{'실전' if book == 'live' else '모의'} 누적 손실 {self.total_pnl(book):,.0f}원 ≤ -{LIMITS['total_loss']:,}원 — {'자동매매 종료' if book == 'live' else '모의 장부 종료'}"
            if book == "live":
                self.s.set("status", "terminated")
                self.s.set("status_reason", msg)
            self.s.event(book, "danger", msg)
        h = self.day_halt(book)
        if h:
            self.s.event(book, "danger", f"오늘 신규 매수 중단: {h}")

    # ----- 확정 안 된 주문 처리 -----
    def reconcile(self):
        for o in self.open_orders():
            ex = self.live_exec if o["book"] == "live" else self.paper
            try:
                r = ex.lookup(o) if ex else None
            except Exception:  # noqa: BLE001
                r = None
            if r is None:
                if self.now() - o["created"] > LIMITS["unknown_order_timeout"] and o["book"] == "paper":
                    self.s.x("UPDATE at_orders SET state='failed', updated=? WHERE identifier=?", (self.now(), o["identifier"]))
                elif self.now() - o["created"] > LIMITS["unknown_order_timeout"]:
                    self.s.event(o["book"], "danger", f"주문 결과를 {LIMITS['unknown_order_timeout']}초 넘게 확인하지 못함 ({o['market']}) — 신규 주문 중단, 업비트 앱에서 확인 필요")
                    self.stop("주문 결과 확인 불가")
                continue
            if r["state"] == "done":
                self._apply(o, r)
            elif self.now() - o["created"] > LIMITS["unknown_order_timeout"] and o["book"] == "live" and r.get("uuid"):
                try:
                    self.live_exec.c.cancel_order(uuid=r["uuid"])
                    self.s.event("live", "warn", f"미체결 주문 취소 요청 ({o['market']})")
                except Exception:  # noqa: BLE001
                    pass

    # ----- 한 주기 -----
    def tick(self):
        with self.lock:
            now = self.now()
            if self.stop_file and os.path.exists(self.stop_file) and self.status() not in ("stopped", "terminated"):
                self.stop("Mac STOP 파일")
            self.reconcile()
            books = ["paper"] + (["live"] if self.live_enabled() else [])
            for book in books:
                self._manage_exits(book)
            sig = self.read_signals()
            self.s.set("last_signals", {"t": now, "ok": bool(sig), "age": (now - sig["t"] / 1000) if sig else None})
            if self.status() != "running":
                return
            if not sig or now - sig["t"] / 1000 > LIMITS["signal_max_age"] or not sig.get("feedOk") or sig.get("btcBlock"):
                return
            if not (sig.get("settings") or {}).get("gateOn", False):
                return  # 검증 게이트가 꺼져 있으면 어떤 후보도 쓰지 않음
            for book in books:
                self._maybe_enter(book, sig)

    def _manage_exits(self, book):
        for p in self.positions(book):
            if any(o["market"] == p["market"] for o in self.open_orders(book)):
                continue
            price = self.fresh_price(p["market"])
            if not price:
                self.s.set(f"watch:{book}:{p['market']}", "시세 지연 — 감시 중단")
                continue
            self.s.set(f"watch:{book}:{p['market']}", "")
            if price > p["high"]:
                self.s.x("UPDATE at_positions SET high=? WHERE book=? AND market=?", (price, book, p["market"]))
            avg = p["avg"]
            if price <= avg * (1 - LIMITS["sl_pct"] / 100):
                self._place(book, p["market"], "ask", "stop", price, qty=p["qty"])
            elif price >= avg * (1 + LIMITS["tp2_pct"] / 100):
                self._place(book, p["market"], "ask", "tp2", price, qty=p["qty"])
            elif not p["tp1_done"] and price >= avg * (1 + LIMITS["tp1_pct"] / 100):
                self._place(book, p["market"], "ask", "tp1", price, qty=p["qty"] * LIMITS["tp1_ratio"])

    def _maybe_enter(self, book, sig):
        if self.positions(book) or self.open_orders(book):
            return  # 동시 보유 1종목 · 물타기 금지
        if self.day_halt(book) or self.status() != "running" or self.terminated(book):
            return
        if self.cash(book) < LIMITS["order_krw"]:
            return
        for c in sorted(sig.get("candidates", []), key=lambda x: -(x.get("score") or 0)):
            if not c.get("approved"):
                continue
            last = self.s.get(f"last_exit:{book}:{c['code']}")
            if last and self.now() - last < LIMITS["reentry_cooldown"]:
                continue
            price = self.fresh_price(c["code"])
            if not price or not (c["entryLow"] * 0.99 <= price <= c["entryHigh"] * 1.002):
                continue
            ident_info = {"name": c.get("name"), "strategy": ",".join(c["approved"])}
            r = self._place_buy(book, c["code"], price, ident_info)
            if r is not None or self.open_orders(book):
                return

    def _place_buy(self, book, market, price, info):
        if self.open_orders(book):
            return None
        ex = self._executor(book)
        ident = f"usl-{book}-{uuidlib.uuid4().hex[:20]}"
        now = self.now()
        krw = LIMITS["order_krw"]
        self.s.x("INSERT INTO at_orders VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (ident, book, market, "bid", "entry", krw, None, "pending", None, 0, 0, 0, now, now, info.get("strategy", "")))
        o = {"identifier": ident, "book": book, "market": market, "side": "bid", "kind": "entry", "req_krw": krw, "req_qty": None, **info}
        try:
            r = ex.submit(o, price)
        except Exception as e:  # noqa: BLE001
            self.s.x("UPDATE at_orders SET state='unknown', updated=?, note=? WHERE identifier=?", (self.now(), f"{type(e).__name__}: {str(e)[:120]}", ident))
            self.s.event(book, "warn", f"매수 응답 없음 → 재전송하지 않고 조회로 확인 예정 ({market})")
            return None
        return self._apply(o, r)

    # ----- 긴급 전량 매도 (보유분만, 확인 후) -----
    def liquidate(self, book):
        with self.lock:
            done = []
            for p in self.positions(book):
                price = self.fresh_price(p["market"]) or 0
                if book == "paper" and not price:
                    continue
                self._place(book, p["market"], "ask", "emergency", price, qty=p["qty"])
                done.append(p["market"])
            return done

    # ----- 화면·보고서용 요약 -----
    def summary(self, book, prices=None):
        tr = self.trades(book)
        today = self.trades(book, kst_day(self.now()))
        pos = self.positions(book)
        unreal = 0.0
        for p in pos:
            px = (prices or {}).get(p["market"]) or self.fresh_price(p["market"])
            p["price"] = px
            if px:
                v = p["qty"] * px * (1 - LIMITS["paper_fee"])
                p["unrealized"] = v - p["cost"]
                p["unrealized_pct"] = (v / p["cost"] - 1) * 100 if p["cost"] else None
                unreal += p["unrealized"]
            p["stop"], p["tp1"], p["tp2"] = p["avg"] * (1 - LIMITS["sl_pct"] / 100), p["avg"] * (1 + LIMITS["tp1_pct"] / 100), p["avg"] * (1 + LIMITS["tp2_pct"] / 100)
            p["watch"] = self.s.get(f"watch:{book}:{p['market']}", "")
        wins = [t for t in tr if t["pnl"] > 0]
        realized = sum(t["pnl"] for t in tr)
        return {
            "book": book, "positions": pos, "realized": realized, "unrealized": unreal, "equity": LIMITS["capital"] + realized + unreal,
            "return_pct": (realized + unreal) / LIMITS["capital"] * 100, "today_pnl": sum(t["pnl"] for t in today), "trades": len(tr),
            "win_rate": len(wins) / len(tr) * 100 if tr else None, "fees": sum(t["fees"] for t in tr), "recent": tr[-20:][::-1],
            "halt": self.day_halt(book), "cash": self.cash(book), "terminated": self.terminated(book),
            "periods": self.periods(tr),
        }

    @staticmethod
    def periods(trades):
        """일·주·월별 실현 손익 (KST). 그래프용."""
        out = {"day": {}, "week": {}, "month": {}}
        for t in trades:
            d = datetime.fromtimestamp(t["closed"], KST)
            keys = {"day": d.strftime("%Y-%m-%d"), "week": f"{d.isocalendar()[0]}-W{d.isocalendar()[1]:02d}", "month": d.strftime("%Y-%m")}
            for k, v in keys.items():
                g = out[k].setdefault(v, {"period": v, "pnl": 0.0, "trades": 0, "wins": 0})
                g["pnl"] += t["pnl"]; g["trades"] += 1; g["wins"] += 1 if t["pnl"] > 0 else 0
        return {k: sorted(v.values(), key=lambda g: g["period"])[-30:] for k, v in out.items()}

    def state(self):
        return {
            "status": self.status(), "reason": self.s.get("status_reason", ""), "live_enabled": self.live_enabled(),
            "live_code_allowed": LIVE_ORDERS_ALLOWED_IN_CODE, "live_approved": bool(self.s.get("live_approved", False)), "has_order_key": self.live_exec is not None,
            "limits": LIMITS, "pocket": self.pocket_fn(), "paper": self.summary("paper"), "live": self.summary("live"), "open_orders": self.open_orders(),
            "events": [dict(zip(("ts", "book", "level", "message"), r)) for r in self.s.q("SELECT ts, book, level, message FROM at_events ORDER BY ts DESC LIMIT 40")],
            "signals": self.s.get("last_signals"),
        }
