"""보유 종목 손절·익절 감시 (단타 장부). 알림: Mac 알림 센터 + 대시보드. 주문은 하지 않는다."""
import subprocess
import time

COOLDOWN = 600


class Monitor:
    def __init__(self, notify_mac=True):
        self.last = {}
        self.notify_mac = notify_mac
        self.alerts = []

    def check(self, positions, price_age_ok):
        out = []
        for p in positions:
            if not p["price"] or not price_age_ok:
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
            key = (p["market"], kind)
            if time.time() - self.last.get(key, 0) < COOLDOWN:
                continue
            self.last[key] = time.time()
            label = {"stop": "손절 알림", "tp1": "1차 익절 알림", "tp2": "2차 익절 알림"}[kind]
            msg = f"{p['market']} 현재가 {p['price']:,.4g} — {label} (평균 체결가 {p['avg_fill']:,.4g} 기준). 업비트에서 직접 매도하세요."
            a = {"ts": int(time.time() * 1000), "kind": kind, "market": p["market"], "title": label, "message": msg}
            self.alerts.insert(0, a)
            del self.alerts[50:]
            out.append(a)
            if self.notify_mac:
                mac_notify(label, msg)
        return out


def mac_notify(title, message):
    """macOS 알림 센터. 셸을 거치지 않고 인자 목록으로 전달 (명령 주입 방지)."""
    esc = lambda s: s.replace("\\", "\\\\").replace('"', '\\"')
    try:
        subprocess.run(["osascript", "-e", f'display notification "{esc(message)}" with title "{esc(title)}" sound name "Glass"'], timeout=5, check=False, capture_output=True)
    except (OSError, subprocess.SubprocessError):
        pass
