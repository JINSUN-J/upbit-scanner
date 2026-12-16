"""연동 도우미 본체: 동기화 루프 + 실시간 연결 + 감시 + 대시보드 상태."""
import json
import threading
import time
import uuid as uuidlib

from . import VERSION
from .config import load_settings, save_settings, now_ms
from .ledger import Ledger
from .monitor import Monitor
from .pnl import compute
from .risk import daily_risk, exit_advice
from .autotrade import AutoTrader, Store as ATStore
from .report import write_daily, write_slot, list_reports, load_signals, start_conditions
from . import research
from .picks import Picks
from .config import HOME as DATA_HOME
import os
from pathlib import Path
SIGNALS_PATH = os.environ.get("UPBIT_VERIFY_SIGNALS", str(Path.home() / "UpbitVerify" / "autotrade" / "signals.json"))
MORNING_PATH = os.path.join(os.path.dirname(SIGNALS_PATH), "morning-today.json")
SURGE_PATH = os.path.join(os.path.dirname(SIGNALS_PATH), "surge-today.json")
PRELAB_PATH = os.path.join(os.path.dirname(SIGNALS_PATH), "prelab.json")
LIVE_PATH = os.path.join(os.path.dirname(SIGNALS_PATH), "live.json")
REPORTS_DIR = str(DATA_HOME / "reports")
REPORT_MIRROR = Path.home() / "UpbitVerify" / "link-reports"  # v0.6.0: 보고서 사본 (macOS 보호 위치 밖, 이 사용자만 읽기·쓰기)


def _mirror_report(path):
    """자동 보고서를 ~/UpbitVerify/link-reports 에도 저장 (폴더가 있을 때만, 권한 600). API 키는 보고서에 없음."""
    try:
        if path and REPORT_MIRROR.is_dir():
            import shutil
            dst = REPORT_MIRROR / os.path.basename(path)
            shutil.copyfile(path, dst)
            os.chmod(dst, 0o600)
    except OSError:
        pass
    return path


def _load_json(p):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def load_morning():
    return _load_json(MORNING_PATH)


def load_surge():
    g = _load_json(SURGE_PATH)
    if g is not None:
        g["prelab"] = _load_json(PRELAB_PATH)
    return g
from .sync import recover, fill_from_myorder

QUOTE_MAX_RECV_AGE = 20   # 초. 종목 시세를 이 시간 안에 받아야 감시 (5초마다 조회)
TRADE_STALE_NOTE = 300    # 초. 마지막 체결이 이보다 오래되면 '최근 체결 없음' 안내 (가격은 마지막 체결가)
REST_OK_WITHIN = 120      # 초. 동기화가 이 시간 안에 성공해야 '연동 정상'


def quote_state(q, now):
    """종목별 시세 신선도. 수신 시각(recv_ts)과 실제 체결 시각(trade_ts)을 분리해 판정.
    감시 가능 = 가격이 있고 수신 후 QUOTE_MAX_RECV_AGE 이내. (상태 표시와 손절 감시가 이 함수 하나를 함께 씀)"""
    if not q or not q.get("price"):
        return {"ok": False, "reason": "시세 없음", "recv_age": None, "trade_age": None}
    recv_age = now - q["recv_ts"]
    trade_age = (now - q["trade_ts"]) if q.get("trade_ts") else None
    if recv_age > QUOTE_MAX_RECV_AGE:
        return {"ok": False, "reason": f"시세 수신 {int(recv_age)}초 지연", "recv_age": recv_age, "trade_age": trade_age}
    note = f"최근 {int(trade_age // 60)}분간 체결 없음 (마지막 체결가 기준)" if trade_age and trade_age > TRADE_STALE_NOTE else ""
    return {"ok": True, "reason": note, "recv_age": recv_age, "trade_age": trade_age}


class LinkApp:
    def __init__(self, client, ledger: Ledger, keys_provider, port, stream_factory=None):
        self.client, self.ledger, self.keys, self.port = client, ledger, keys_provider, port
        self.settings = load_settings()
        self.quotes = {}  # market -> {price, trade_ts(실제 체결 시각, 초), recv_ts(받은 시각, 초)}
        self.assets = None
        self.status = {"rest": "대기", "rest_ok_at": None, "ws": "대기", "ws_detail": "", "last_error": None}
        self.monitor = Monitor(self.settings.get("notify_mac", True))
        self.monitor.risk_store = (lambda: self.ledger.meta_get("risk_alert_state"), lambda v: self.ledger.meta_set("risk_alert_state", v))
        self.lock = threading.RLock()
        self.stream = stream_factory(self) if stream_factory else None
        self._recover_now = threading.Event()
        self.advice = {}          # position_key -> 매도 검토 목록
        self._candles = {}        # market -> (받은 시각, 1분봉)
        self.risk_state = None
        self._pnl_series = None
        # 자동매매 (기본: 모의 장부만, 신규 매수 일시정지로 시작, 실전 주문 비활성)
        self._qcache = {}
        self.trader = AutoTrader(ATStore(str(DATA_HOME / "autotrade.sqlite3")), SIGNALS_PATH, self.quote_for, live_executor=None,
                                 stop_file=str(DATA_HOME / "STOP"), approval_ok_fn=lambda: False)
        self._report_t = None
        self.trader.pocket_fn = lambda: self.settings.get("pocket")
        self._hold_t = None
        self._slot_t = None
        self._res = (0, None)
        self.picks = Picks(str(DATA_HOME / "picks.json"))
        self._picks_t = 0
        self._picks_in = os.path.join(os.path.dirname(SIGNALS_PATH), "picks-in.json")
        self._uni = (0, None)
        self.holdings = None      # 실제 계좌 잔고 스냅숏 (조회 전용, 1분마다)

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
                pm = self.positions_with_monitor()
                self.monitor.check(pm)
                self.refresh_advice(pm)
                res_now = self.compute()
                self.risk_state = daily_risk(res_now, self.settings, now_ms())
                self.monitor.risk(self.risk_state)
                try:  # v0.6.0 실제 계좌 손익 표시용 기록 (표시 전용 — 판정·한도에 쓰지 않음)
                    from .acct import record, _day_start_ms
                    day = self.risk_state["day"]
                    first_today = (now_ms() - _day_start_ms(day)) <= 10 * 60000
                    self._pnl_series = record(self.ledger.meta_get, self.ledger.meta_set, day, now_ms(), (self.risk_state.get("today_realized") or 0) + (self.risk_state.get("unrealized") or 0), self.holdings if (self.holdings and first_today) else None, first_today)
                except Exception as e:  # noqa: BLE001
                    self.status["acct_error"] = f"{type(e).__name__}: {str(e)[:120]}"
                if time.time() - (self._hold_t or 0) >= 60:
                    try:
                        self.refresh_holdings()
                    except Exception as e:  # noqa: BLE001  잔고 표시 오류가 연동·감시 상태를 흔들지 않게 분리
                        self.status["holdings_error"] = f"{type(e).__name__}: {str(e)[:120]}"
            except Exception as e:  # noqa: BLE001
                self.status.update(rest="오류", last_error=f"{type(e).__name__}: {str(e)[:120]}")
            time.sleep(5)

    def refresh_prices(self):
        markets = sorted({p["market"] for p in self.compute(prices_only=True)})
        if not markets:
            return
        rows = self.client.tickers(markets)
        now = time.time()
        with self.lock:
            for r in rows or []:
                ts = r.get("trade_timestamp") or r.get("timestamp")
                self.quotes[r["market"]] = {"price": float(r["trade_price"]), "trade_ts": (ts / 1000) if ts else None, "recv_ts": now}

    def refresh_holdings(self):
        """실제 계좌 잔고·보유 종목 평가 (조회 전용 /v1/accounts + 공개 시세). 기존 보유(기준선) 표시 포함."""
        self._hold_t = time.time()
        accts = self.client.accounts() or []
        base = self.ledger.baseline() or {}
        coins = [a for a in accts if a.get("currency") != "KRW" and float(a.get("balance", 0)) + float(a.get("locked", 0)) > 0]
        mk = [f"{a.get('unit_currency', 'KRW')}-{a['currency']}" for a in coins if a.get("unit_currency", "KRW") == "KRW"]
        px = {}
        for i in range(0, len(mk), 50):
            chunk = mk[i:i + 50]
            try:
                rows_ = self.client.tickers(chunk) or []
            except Exception:  # noqa: BLE001  원화마켓이 없는(상장폐지 등) 코인이 섞이면 묶음 조회가 404 → 종목별로 다시
                rows_ = []
                for m in chunk:
                    try:
                        rows_ += self.client.tickers([m]) or []
                    except Exception:  # noqa: BLE001
                        pass
            for r in rows_:
                px[r["market"]] = float(r["trade_price"])
        rows, total_coin, total_cost = [], 0.0, 0.0
        for a in coins:
            m = f"KRW-{a['currency']}"
            qty = float(a.get("balance", 0)) + float(a.get("locked", 0))
            avg = float(a.get("avg_buy_price") or 0)
            p = px.get(m)
            val = qty * p if p else None
            cost = qty * avg
            if val is not None:
                total_coin += val
                total_cost += cost
            rows.append({"currency": a["currency"], "qty": qty, "avg": avg, "price": p, "value": val, "pnl": (val - cost) if val is not None else None,
                         "pnl_pct": ((val / cost - 1) * 100) if val is not None and cost else None, "baseline": a["currency"] in base})
        krw = sum(float(a.get("balance", 0)) + float(a.get("locked", 0)) for a in accts if a.get("currency") == "KRW")
        rows.sort(key=lambda r: -(r["value"] or 0))
        self.status["holdings_error"] = None
        self.holdings = {"ts": now_ms(), "krw": krw, "coin_value": total_coin, "coin_cost": total_cost, "total": krw + total_coin, "rows": rows,
                         "eval_pnl": total_coin - total_cost}

    def live(self):
        """무인 실행기 실시간 현황(live.json, 2초마다 갱신)을 파일이 바뀔 때만 다시 읽는다."""
        try:
            mt = os.path.getmtime(LIVE_PATH)
        except OSError:
            return None
        if getattr(self, "_live_mt", None) != mt:
            try:
                with open(LIVE_PATH, encoding="utf-8") as f:
                    self._live = json.load(f)
                self._live_mt = mt
            except (OSError, ValueError):
                return getattr(self, "_live", None)
        d = dict(self._live or {})
        d["fileT"] = int(mt * 1000)
        d["serverT"] = now_ms()
        d["latency"] = getattr(self, "latency", [])[-30:]
        return d

    def add_latency(self, b):
        """아이폰이 새 거래를 처음 본 시각 기록 (Mac 체결 시각 → 아이폰 표시까지 걸린 시간 측정)."""
        lat = getattr(self, "latency", None)
        if lat is None:
            lat = self.latency = []
        try:
            t, seen = float(b["tradeTime"]), float(b["seenAt"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("형식 오류")
        lat.append({"tradeTime": t, "seenAt": seen, "delaySec": round((seen - t) / 1000, 1), "via": str(b.get("via", ""))[:10], "net": str(b.get("net", ""))[:20], "device": str(b.get("device", ""))[:10], "remote": bool(b.get("remote")), "at": now_ms()})
        del lat[:-200]
        return {"ok": True}

    def mac_ledger(self):
        """무인 실행기 모의 장부 전체 (15초 캐시)."""
        now = time.time()
        if now - getattr(self, "_led_t", 0) > 15:
            self._led_t = now
            try:
                self._led = research.ledger_view()
            except Exception as e:  # noqa: BLE001
                self._led = {"error": f"{type(e).__name__}: {str(e)[:100]}"}
        return self._led

    def research_report(self):
        """전략별 독립 검증 성과 (무인 실행기 모의 장부를 읽기 전용으로, 1분 캐시) + 감시 대상 차이 (1시간 캐시)."""
        now = time.time()
        if now - self._res[0] > 60:
            try:
                self._res = (now, research.build())
            except Exception as e:  # noqa: BLE001
                self._res = (now, {"error": f"{type(e).__name__}: {str(e)[:100]}"})
        if now - self._uni[0] > 3600:
            try:
                self._uni = (now, research.universe_diff(self.client.get_public("/v1/market/all", {"is_details": "true"}) or []))
            except Exception as e:  # noqa: BLE001
                self._uni = (now - 3300, None)
        r = dict(self._res[1] or {})
        r["universe"] = self._uni[1]
        lv = self.live() or {}
        r["lab"], r["anti"], r["version"] = lv.get("lab"), lv.get("anti"), lv.get("version")
        return r

    def quote_for(self, market):
        """자동매매용 공개 시세 (3초 캐시). (가격, 받은 시각) — 받지 못하면 None."""
        got = self._qcache.get(market)
        now = time.time()
        if got and now - got[1] < 3:
            return got
        try:
            rows = self.client.tickers([market]) or []
            if rows:
                got = (float(rows[0]["trade_price"]), time.time())
                self._qcache[market] = got
                return got
        except Exception:  # noqa: BLE001
            return None
        return None

    def autotrade_loop(self):
        while True:
            try:
                self.trader.tick()
                # 일일 보고서: 10분마다 오늘 파일을 갱신 (자정이 지나면 새 날짜 파일)
                if time.time() - (self._report_t or 0) >= 600:
                    self._report_t = time.time()
                    _mirror_report(write_daily(self.autotrade_state(), load_signals(SIGNALS_PATH), REPORTS_DIR, None, self.settings.get("order_safety_done", False)))
                # 종목 선정 점검 기록: 새 추천 파일이 있으면 가져오고, 30초마다 5·15·30·60분 가격 기록 (공개 시세만)
                if time.time() - self._picks_t >= 30:
                    self._picks_t = time.time()
                    try:
                        if os.path.exists(self._picks_in):
                            with open(self._picks_in, encoding="utf-8") as f:
                                self.picks.add_batch(json.load(f))
                            os.replace(self._picks_in, self._picks_in + ".done")
                        mk = self.picks.due()
                        if mk:
                            rows = self.client.tickers(mk) or []
                            self.picks.update({r["market"]: float(r["trade_price"]) for r in rows})
                    except Exception as e:  # noqa: BLE001
                        self.status["picks_error"] = f"{type(e).__name__}: {str(e)[:100]}"
                # 정기 성과 보고서: 오전 10시·오후 10시 기준 (기준 시각에 꺼져 있었으면 켜진 뒤 「지연 생성」 표시로 작성)
                if time.time() - (self._slot_t or 0) >= 30:
                    self._slot_t = time.time()
                    _mirror_report(write_slot(self.autotrade_state(), load_signals(SIGNALS_PATH), load_morning(), self.holdings, REPORTS_DIR, self.settings.get("order_safety_done", False), surge=load_surge(), research_data=self.research_report()))
            except Exception as e:  # noqa: BLE001
                self.trader.s.event("all", "warn", f"자동매매 주기 오류: {type(e).__name__}: {str(e)[:100]}")
            time.sleep(2)

    def autotrade_state(self):
        st = self.trader.state()
        sig = load_signals(SIGNALS_PATH)
        st["start_conditions"] = start_conditions(st, sig, self.settings.get("order_safety_done", False))
        st["gates"] = [{k: g.get(k) for k in ("name", "state", "label", "passed", "total", "checks")} for g in sorted((sig or {}).get("gates") or [], key=lambda g: -(g.get("passed") or 0))[:12]]
        st["feed_age"] = (time.time() - sig["t"] / 1000) if sig else None
        return st

    def refresh_advice(self, positions, now=None):
        """보유 종목 1분봉을 30초마다 받아 매도 검토 판정 (시세 신선한 종목만)."""
        now = now or time.time()
        adv = {}
        for p in positions:
            if not p.get("monitor_ok"):
                continue
            got = self._candles.get(p["market"])
            if not got or now - got[0] > 30:
                try:
                    got = (now, self.client.candles_1m(p["market"]))
                    self._candles[p["market"]] = got
                except Exception:  # noqa: BLE001 — 실패하면 이번 주기 판정 생략 (임의 판정 없음)
                    continue
            items = exit_advice(p, got[1])
            if items:
                adv[p["key"]] = items
        self.advice = adv
        self.monitor.advise(adv, {p["key"]: p["market"] for p in positions}, now)
        return adv

    def account_summary(self, res=None):
        """v0.6.0 실제 계좌 손익 표시 (전체 계좌 vs 설정 운용자금 구분). 실패해도 다른 표시에 영향 없음."""
        try:
            from .acct import summary, _day_start_ms
            res = res or self.compute()
            risk = self.risk_state or daily_risk(res, self.settings, now_ms())
            fills_today = self.ledger.fills(_day_start_ms(risk["day"]))
            return summary(res, risk, self.holdings, fills_today, self.settings, self.ledger.meta_get, now_ms(), self._pnl_series)
        except Exception as e:  # noqa: BLE001
            return {"error": f"{type(e).__name__}: {str(e)[:120]}"}

    def risk_public(self):
        """공개 스캐너가 읽는 최소 정보 — 금액·종목·체결 내역은 포함하지 않는다."""
        r = self.risk_state or {}
        return {"state": r.get("state", "unknown"), "today_pct": None if r.get("today_pct") is None else round(r["today_pct"], 2), "reason": r.get("reason", ""), "ts": r.get("ts"), "link_ok": self.state_light()}

    def state_light(self):
        rest_ok = bool(self.status.get("rest_ok_at")) and (now_ms() - self.status["rest_ok_at"]) / 1000 < REST_OK_WITHIN
        return self.status["ws"] == "open" and rest_ok

    @property
    def prices(self):
        return {m: q["price"] for m, q in self.quotes.items()}

    def positions_with_monitor(self, res=None, now=None):
        """보유 포지션 + 종목별 감시 상태. 대시보드 표시와 감시 루프가 같은 결과를 쓴다."""
        now = now or time.time()
        res = res or self.compute()
        out = []
        for p in res["positions"]:
            q = quote_state(self.quotes.get(p["market"]), now)
            out.append({**p, "monitor_ok": q["ok"], "monitor_reason": q["reason"], "recv_age": q["recv_age"], "trade_age": q["trade_age"]})
        return out

    def ensure_plans(self, res):
        """새로 생긴 포지션은 지금 설정으로 계획을 고정. 이미 고정된 포지션은 설정을 바꿔도 그대로."""
        added = False
        for p in res["positions"]:
            if not p["plan_fixed"]:
                added |= self.ledger.add_plan(p["key"], p["market"], self.settings["sl_pct"], self.settings["tp1_pct"], self.settings["tp2_pct"], now_ms())
        return added

    def compute(self, prices_only=False):
        start = self.settings.get("link_start_ts")
        fills = self.ledger.fills()
        for m in self.ledger.unmatched_manual(start):
            fills.append({"trade_uuid": "manual:" + m["id"], "order_uuid": "manual", "market": m["market"], "side": m["side"], "price": m["price"], "volume": m["volume"], "funds": m["price"] * m["volume"], "fee": m["fee"], "fee_source": "manual", "ts": m["ts"], "source": "manual"})
        res = compute(fills, self.ledger.baseline(), start, self.prices, self.settings, plans=self.ledger.plans())
        if self.ensure_plans(res):
            res = compute(fills, self.ledger.baseline(), start, self.prices, self.settings, plans=self.ledger.plans())
        return res["positions"] if prices_only else res

    # ---- 대시보드 ----
    def state(self):
        res = self.compute()
        now = time.time()
        positions = self.positions_with_monitor(res, now)
        paused = [p for p in positions if not p["monitor_ok"]]
        monitoring_ok = not paused  # 손절 감시 = 모든 보유 종목의 시세가 신선할 때만 정상 (감시 루프와 같은 판정)
        rest_ok = bool(self.status.get("rest_ok_at")) and (now_ms() - self.status["rest_ok_at"]) / 1000 < REST_OK_WITHIN
        link_ok = self.status["ws"] == "open" and rest_ok  # 연동 정상 = 실시간 체결 수신 + 최근 동기화 성공
        recent = [a for a in self.monitor.alerts if now_ms() - a["ts"] < 600000]
        if any(a["kind"] == "stop" for a in recent):
            top = "손절 알림"
        elif recent:
            top = "익절 알림"
        elif positions:
            top = "보유 중"
        else:
            top = "대기 (보유 없음)"
        return {
            "version": VERSION, "now": now_ms(), "top": top, "monitoring_ok": monitoring_ok, "paused_count": len(paused), "link_ok": link_ok, "rest_ok": rest_ok,
            "status": self.status, "last_sync": self.ledger.meta_get("last_sync"), "link_start": self.settings.get("link_start_ts"),
            "settings": {k: self.settings.get(k) for k in ("trading_capital", "sl_pct", "tp1_pct", "tp2_pct")},
            "positions": positions, "realized_total": res["realized_total"], "unrealized_total": res["unrealized_total"],
            "fees_total": res["fees_total"], "return_pct": res["return_pct"], "reports": res["reports"],
            "trips": res["trips"][-50:][::-1], "realized": [r for r in res["realized"] if r["book"] == "기존"][-20:],
            "fills": self.ledger.fills()[-60:][::-1], "alerts": self.monitor.alerts[:20], "events": self.ledger.events(30),
            "manual_unmatched": self.ledger.unmatched_manual(self.settings.get("link_start_ts")),
            "risk": self.risk_state or daily_risk(res, self.settings, now_ms()), "advice": self.advice, "account": self.account_summary(res),
            "autotrade": self.autotrade_state(),
            "holdings": self.holdings, "server_ts": now_ms(), "morning": load_morning(), "surge": load_surge(), "research": self.research_report(), "picks": self.picks.public(), "ledger": self.mac_ledger(), "report_files": list_reports(REPORTS_DIR),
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
        threading.Thread(target=self.autotrade_loop, daemon=True, name="autotrade").start()
        if self.stream:
            self.stream.start()
