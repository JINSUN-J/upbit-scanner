"""보유 종목 손절·익절 감시 (단타 장부). 알림: Mac 알림 센터 + 대시보드. 주문은 하지 않는다."""
import subprocess
import time

COOLDOWN = 600


class Monitor:
    """알림 중복 차단은 보유 포지션(종목+진입 시각) 단위. 청산 후 재진입하면 새 포지션으로 초기화."""

    def __init__(self, notify_mac=True):
        self.last = {}   # (position_key, kind) -> 마지막 알림 시각
        self.notify_mac = notify_mac
        self.alerts = []
        self.risk_store = None  # (get, set) — 원장 meta에 마지막 손실 단계 저장
        self._risk_mem = None

    def check(self, positions, now=None):
        """positions: 각 항목에 monitor_ok(종목별 시세 신선도 판정 결과)가 있어야 한다. 판정 실패 종목은 알림하지 않음."""
        now = now or time.time()
        live = {p["key"] for p in positions}
        for k in [k for k in self.last if k[0] != "risk" and k[0] not in live]:
            del self.last[k]  # 청산된 포지션의 차단 기록 삭제 (일일 손실 단계 알림 기록은 유지 — v0.5.2: 지우면 매 주기 같은 알림이 반복됨)
        out = []
        for p in positions:
            if not p.get("monitor_ok") or not p.get("price"):
                continue
            kind = None
            if p["price"] <= p["stop"]:
                kind = "stop"
            elif p["price"] >= p["tp2"]:
                kind = "tp2"
            elif p["price"] >= p["tp1"]:
                kind = "tp1"
            if not kind:
                continue
            key = (p["key"], kind)
            if now - self.last.get(key, 0) < COOLDOWN:
                continue
            self.last[key] = now
            label = {"stop": "손절 알림", "tp1": "1차 익절 알림", "tp2": "2차 익절 알림"}[kind]
            msg = f"{p['market']} 현재가 {p['price']:,.4g} — {label} (평균 체결가 {p['avg_fill']:,.4g} 기준, 진입 시 고정한 계획). 업비트에서 직접 매도하세요."
            a = {"ts": int(now * 1000), "kind": kind, "market": p["market"], "position_key": p["key"], "title": label, "message": msg}
            self.alerts.insert(0, a)
            del self.alerts[50:]
            out.append(a)
            if self.notify_mac:
                mac_notify(label, msg)
        return out


    def advise(self, advice_by_key, markets, now=None):
        """매도 검토 알림 (포지션·종류별 10분 쿨다운). advice_by_key: position_key -> [advice]"""
        now = now or time.time()
        out = []
        for key, items in advice_by_key.items():
            for x in items:
                k = (key, "adv:" + x["key"])
                if now - self.last.get(k, 0) < COOLDOWN:
                    continue
                self.last[k] = now
                title = "매도 검토"
                msg = f"{markets.get(key, key)} — {x['text']} · 현재 수익률 {x['ret']:+.2f}%. 매도는 업비트에서 직접 결정하세요."
                a = {"ts": int(now * 1000), "kind": "advice", "market": markets.get(key, key), "position_key": key, "title": title, "message": msg}
                self.alerts.insert(0, a)
                del self.alerts[50:]
                out.append(a)
                if self.notify_mac:
                    mac_notify(title, msg)
        return out

    def risk(self, r, now=None):
        """일일 손실 단계 알림 (v0.6.0): 상태가 「더 나쁜 단계로 바뀌는 순간」에만 1회.
        - 같은 상태가 이어지는 동안 반복 없음, 연동 도우미를 다시 켜도 반복 없음 (마지막 상태를 원장 meta에 저장)
        - 회복 후 같은 날 다시 나빠지면 30분이 지난 경우에만 다시 알림 (기준선 근처 오르내림으로 인한 반복 방지)
        - 날짜가 바뀌면 새로 판정. 한도 기준·판정식은 바꾸지 않는다 (risk.daily_risk 그대로)."""
        import json as _json
        now = now or time.time()
        sev = {"ok": 0, "reduce": 1, "halt": 2}
        st = None
        if self.risk_store:
            try:
                st = _json.loads(self.risk_store[0]() or "null")
            except ValueError:
                st = None
        elif self._risk_mem is not None:
            st = _json.loads(_json.dumps(self._risk_mem))
        if st is None and self.risk_store and self._risk_mem is None:
            # 처음 설치·실행 시: 이전 상태를 모르므로 현재 상태를 기준으로 삼고 알리지 않음 (대시보드 경고는 그대로 표시)
            st = {"day": r["day"], "state": r["state"], "alerted": {}, "seeded": True}
        elif not st or st.get("day") != r["day"]:
            st = {"day": r["day"], "state": "ok", "alerted": {}}
        prev = st.get("state", "ok")
        cur = r["state"]
        fire = sev.get(cur, 0) > sev.get(prev, 0) and cur != "ok"
        if fire:
            last = st["alerted"].get(cur)
            if last is not None and now - last < 1800:
                fire = False
        st["state"] = cur
        a = None
        if fire:
            st["alerted"][cur] = now
            title = "신규 진입 중단" if cur == "halt" else "비중 축소"
            msg = f"{r['reason']} — {'오늘은 새 매수를 하지 마세요' if cur == 'halt' else '1회 매수 금액을 줄이세요'}."
            a = {"ts": int(now * 1000), "kind": "risk", "market": "", "position_key": "", "title": title, "message": msg}
            self.alerts.insert(0, a)
            del self.alerts[50:]
            if self.notify_mac:
                mac_notify(title, msg)
        if self.risk_store and (fire or prev != cur or self._risk_mem != st):
            self.risk_store[1](_json.dumps(st))
        self._risk_mem = _json.loads(_json.dumps(st))
        return a


def mac_notify(title, message):
    """macOS 알림 센터. 셸을 거치지 않고 인자 목록으로 전달 (명령 주입 방지)."""
    esc = lambda s: s.replace("\\", "\\\\").replace('"', '\\"')
    try:
        subprocess.run(["osascript", "-e", f'display notification "{esc(message)}" with title "{esc(title)}" sound name "Glass"'], timeout=5, check=False, capture_output=True)
    except (OSError, subprocess.SubprocessError):
        pass
