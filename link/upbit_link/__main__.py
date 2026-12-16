"""실행: python -m upbit_link [setup|run|status|reset-keys]"""
import getpass
import os
import sys
import time

from . import VERSION
from .client import UpbitClient, UpbitError
from .config import DB_PATH, PORT, ensure_dirs, load_settings, save_settings
from .keystore import delete_keys, load_keys, masked, save_keys
from .ledger import Ledger


def ask_amount(prompt, default, lo=10000, hi=10_000_000):
    """숫자만 받는다. 다른 글이 붙여 넣어지면 다시 묻고, 3번 실패하면 기본값."""
    import re
    for _ in range(3):
        raw = input(prompt).strip()
        if not raw:
            return float(default)
        digits = raw.replace(",", "").replace("원", "").strip()
        if re.fullmatch(r"\d+(\.\d+)?", digits) and lo <= float(digits) <= hi:
            return float(digits)
        print(f"숫자만 입력해 주세요 ({lo:,}~{hi:,}원). 그냥 Enter를 누르면 {default:,}원입니다.")
    print(f"기본값 {default:,}원으로 설정합니다.")
    return float(default)


def cmd_setup():
    print(f"업비트 스캐너 Mac 연동 도우미 v{VERSION} — 최초 설정\n")
    print("보안 안내")
    print(" · 권한은 [자산조회]·[주문조회]만 체크한 키를 쓰세요. [주문하기]·[포켓관리]·[출금]·[입금]은 체크하지 마세요.")
    print(" · 키는 이 Mac의 키체인에만 저장됩니다. 화면에 다시 표시하지 않고, 파일·로그에도 남기지 않습니다.")
    print(" · 입력할 때 글자가 보이지 않는 것이 정상입니다.\n")
    pocket = input("이 키는 어느 포켓 키입니까? 1) 메인포켓  2) 서브포켓  [1/2 입력 후 Enter]: ").strip()
    pocket = "sub" if pocket == "2" else "main"
    existing = None
    try:
        existing = load_keys()
    except RuntimeError:
        existing = None
    if existing and input(f"키체인에 이미 저장된 키가 있습니다 (Access Key {masked(existing[0])}). 그대로 쓸까요? [Enter=예 / n=새로 입력]: ").strip().lower() != "n":
        a = existing[0]
    else:
        a = getpass.getpass("Access Key 붙여넣기 후 Enter: ").strip()
        s = getpass.getpass("Secret Key 붙여넣기 후 Enter: ").strip()
        if len(a) < 20 or len(s) < 20:
            print("키 길이가 올바르지 않습니다. 다시 실행해 주세요.")
            return 1
        save_keys(a, s)
        del s
    client = UpbitClient(load_keys)
    print(f"\n키체인에 저장했습니다 (Access Key {masked(a)}). 권한을 확인합니다…")
    try:
        accts = client.accounts()
        client.closed_orders(int(time.time() * 1000) - 3600000, int(time.time() * 1000), limit=1)
    except UpbitError as e:
        hint = {"out_of_scope": "키에 [자산조회]·[주문조회] 권한이 있는지 확인하세요.", "no_authorization_ip": "업비트에 이 Mac의 공인 IP를 등록해야 합니다.", "invalid_access_key": "Access Key가 올바르지 않습니다. Access Key 칸에 Secret Key를 넣었거나, 앞뒤가 잘렸을 수 있습니다."}.get(e.name, "")
        delete_keys()  # 확인에 실패한 키는 키체인에 남기지 않는다
        print(f"확인 실패: {e.name} — {hint}")
        print("키체인에서 방금 넣은 키를 지웠습니다. 다시 실행해 주세요. (업비트에서 막 발급한 키는 반영까지 1~2분 걸릴 수 있습니다)")
        return 1
    print(f"조회 권한 확인 완료 — 보유 자산 {len(accts)}종(원화 포함)")
    krw = sum(float(x.get("balance", 0)) + float(x.get("locked", 0)) for x in accts if x.get("currency") == "KRW")
    coins = [x for x in accts if x.get("currency") != "KRW" and float(x.get("balance", 0)) + float(x.get("locked", 0)) > 0]
    print(f"이 키로 보이는 잔고: 원화 {krw:,.0f}원 · 코인 {len(coins)}종")
    if pocket == "sub":
        if coins or krw > 200000:
            print("주의: 자동매매 전용 서브포켓이라면 원화 약 10만 원만 보여야 합니다. 메인포켓 키일 수 있습니다.")
        yn = input("이 잔고가 자동매매 전용 서브포켓이 맞습니까? (y 입력 후 Enter): ").strip().lower()
        if yn != "y":
            delete_keys()
            print("키체인에서 키를 삭제하고 중단했습니다. 서브포켓에서 키를 다시 발급해 주세요.")
            return 1
    else:
        print("메인포켓 조회 전용으로 연동합니다. 지금 보유 자산은 「기존 보유」로 고정되어 단타 성적과 섞이지 않습니다.")
    st = load_settings()
    st["pocket"] = pocket
    save_settings(st)
    if not st.get("link_start_ts"):
        st["trading_capital"] = ask_amount("단타 운용 자금(원)을 숫자로 입력하세요 [그냥 Enter = 100000]: ", 100000)
        from .sync import initial_setup
        initial_setup(client, Ledger(DB_PATH), st, save_settings)
        print("현재 보유 자산을 「기존 보유」로 고정했습니다. 지금부터의 체결만 단타 성적에 반영됩니다.")
    login = input("Tailscale 로그인 이메일(아이폰 접속 허용 계정, 모르면 Enter): ").strip()
    if login:
        st = load_settings()
        st["owner_login"] = login
        save_settings(st)
    print("\n설정 완료. 「실행.command」를 더블클릭하면 시작됩니다.")
    return 0


def cmd_run():
    from .app import LinkApp
    from .privatews import PrivateStream
    from .server import serve
    ensure_dirs()
    # 중복 실행 방지: 이미 실행 중이면 종료 (자동 실행과 수동 실행이 겹치지 않게)
    from .config import HOME
    lock = HOME / "link.pid"
    try:
        old = int(lock.read_text().strip())
        if old != os.getpid():
            os.kill(old, 0)
            print(f"이미 실행 중입니다 (PID {old}). 하나만 실행됩니다.")
            return 3
    except (OSError, ValueError):
        pass
    lock.write_text(str(os.getpid()))
    os.chmod(lock, 0o600)
    import atexit
    atexit.register(lambda: lock.unlink() if lock.exists() and lock.read_text().strip() == str(os.getpid()) else None)
    if not load_keys():
        print("API 키가 없습니다. 먼저 「설정.command」를 실행하세요.")
        return 1
    import socket
    probe = socket.socket()
    try:
        probe.bind(("127.0.0.1", PORT))  # 포트를 다른 인스턴스가 쓰고 있으면 아무것도 시작하지 않고 종료
    except OSError:
        print(f"포트 {PORT}을 이미 다른 연동 도우미가 쓰고 있습니다. 시작하지 않습니다.")
        return 3
    finally:
        probe.close()
    ledger = Ledger(DB_PATH)
    client = UpbitClient(load_keys)
    app = LinkApp(client, ledger, load_keys, PORT, stream_factory=lambda a: PrivateStream(load_keys, a.on_trade, a.on_asset, a.on_ws_status, a.on_reconnect))
    app.start_background()
    httpd = serve(app, PORT)
    print(f"연동 도우미 실행 중 — 이 Mac: http://127.0.0.1:{PORT}  (창을 닫거나 Ctrl+C로 종료)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("종료합니다.")
    return 0


def cmd_status():
    st = load_settings()
    keys = load_keys()
    print(f"키: {'있음 (' + masked(keys[0]) + ')' if keys else '없음'}")
    print(f"연동 시작: {st.get('link_start_ts')}  운용 자금: {st.get('trading_capital')}  접속 허용 계정: {st.get('owner_login')}")
    return 0


def cmd_reset_keys():
    delete_keys()
    print("키체인에서 업비트 키를 삭제했습니다. 업비트 웹사이트에서도 해당 키를 삭제하는 것을 권장합니다.")
    return 0


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    try:
        sys.exit({"setup": cmd_setup, "run": cmd_run, "status": cmd_status, "reset-keys": cmd_reset_keys}.get(cmd, cmd_run)())
    except RuntimeError as e:  # 키체인 사용 불가 등 — 키를 다른 곳에 저장하지 않고 중단
        print(f"중단: {e}")
        sys.exit(1)
