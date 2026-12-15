"""경로와 설정. 설정 파일에는 비밀값을 절대 넣지 않는다."""
import json
import os
import time
from pathlib import Path

APP_NAME = "UpbitScannerLink"
HOME = Path(os.environ.get("UPBIT_LINK_HOME", Path.home() / "Library" / "Application Support" / APP_NAME))
LOG_DIR = Path(os.environ.get("UPBIT_LINK_LOGS", Path.home() / "Library" / "Logs" / APP_NAME))
DB_PATH = HOME / "ledger.sqlite3"
SETTINGS_PATH = HOME / "settings.json"
PORT = int(os.environ.get("UPBIT_LINK_PORT", "8787"))

DEFAULTS = {
    "link_start_ts": None,        # 연동 시작 시각(ms). 이후 체결만 단타 장부에 포함
    "trading_capital": 100000,    # 단타 운용 자금 (기존 보유 자산과 분리)
    "sl_pct": 2.0,                # 손절 기준 (실제 평균 체결가 대비)
    "tp1_pct": 3.0,
    "tp2_pct": 5.0,
    "owner_login": None,          # Tailscale 로그인(이메일). 설정 시 이 계정 외 접속 거부
    "allowed_hosts": [],          # Tailscale 주소(예: mac.tailxxxx.ts.net). 비우면 localhost만
    "notify_mac": True,           # Mac 알림 센터 알림
    "reduce_pct": 2.0,            # 오늘 손익 -2%: 비중 축소 안내
    "halt_pct": 3.0,              # 오늘 손익 -3%: 신규 진입 중단
    "max_losses": 3,              # 오늘 연속 손실 3회: 신규 진입 중단
    "scanner_origin": "https://jinsun-j.github.io",
    "pocket": None,               # "sub" = 자동매매 전용 서브포켓 키 (출금·입금 권한 없음, 그 포켓 잔고만)  # /api/risk를 읽을 수 있는 유일한 웹 출처 (공개 스캐너)
}


def ensure_dirs():
    for d in (HOME, LOG_DIR):
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)  # 이 사용자만 접근
        except OSError:
            pass


def load_settings():
    ensure_dirs()
    s = dict(DEFAULTS)
    if SETTINGS_PATH.exists():
        try:
            s.update(json.loads(SETTINGS_PATH.read_text(encoding="utf-8")))
        except (ValueError, OSError):
            pass
    return s


def save_settings(s):
    ensure_dirs()
    forbidden = {"access_key", "secret_key", "secret", "token"}
    if forbidden & set(s):
        raise ValueError("설정 파일에는 비밀값을 저장할 수 없습니다")
    tmp = SETTINGS_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, ensure_ascii=False, indent=2), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(SETTINGS_PATH)


def now_ms():
    return int(time.time() * 1000)
