#!/bin/bash
# Tailscale로 아이폰에서만 대시보드를 볼 수 있게 연결 (공유기 포트 공개 없음, 인터넷 공개(Funnel) 사용 안 함)
set -uo pipefail
APP="$HOME/Library/Application Support/UpbitScannerLink"
TS=""
for c in "$(command -v tailscale || true)" /Applications/Tailscale.app/Contents/MacOS/Tailscale; do [[ -n "$c" && -x "$c" ]] && { TS="$c"; break; }; done
[[ -n "$TS" ]] || { echo "Tailscale을 찾지 못했습니다. Mac App Store에서 Tailscale을 설치하고 로그인하세요."; read -r _; exit 1; }
clear
echo "현재 Tailscale 상태:"; "$TS" status | head -n 8; echo
echo "이 작업은 Tailscale 'serve'로 이 Mac의 대시보드(127.0.0.1:8787)를"
echo "당신의 Tailscale 기기(같은 계정으로 로그인한 아이폰 등)에만 HTTPS로 공유합니다."
echo "인터넷 전체 공개(Funnel)는 사용하지 않습니다."
read -r -p "진행할까요? (y 입력 후 Enter) " ok
[[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "취소했습니다."; exit 0; }
"$TS" funnel --https=443 off >/dev/null 2>&1 || true
if ! "$TS" serve --bg --https=443 http://127.0.0.1:8787; then
  echo; echo "실패했습니다. Tailscale 관리 화면(login.tailscale.com/admin/dns)에서 MagicDNS와 HTTPS 인증서를 켠 뒤 다시 실행하세요."
  read -r _; exit 1
fi
NAME=$("$TS" status --json | "$APP/venv/bin/python" -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
LOGIN=$("$TS" status --json | "$APP/venv/bin/python" -c 'import json,sys; d=json.load(sys.stdin); u=d.get("User",{}).get(str(d["Self"]["UserID"]),{}); print(u.get("LoginName",""))')
PYTHONPATH="$APP/app" "$APP/venv/bin/python" - "$NAME" "$LOGIN" <<'PY'
import sys
from upbit_link.config import load_settings, save_settings
s = load_settings(); name, login = sys.argv[1], sys.argv[2]
s["allowed_hosts"] = [name]
if login and not s.get("owner_login"): s["owner_login"] = login
save_settings(s); print("허용 주소:", name, "/ 허용 계정:", s.get("owner_login"))
PY
echo; echo "아이폰 Safari에서 열 주소:  https://$NAME"
echo "(아이폰 Tailscale 앱이 켜져 있고 같은 계정으로 로그인되어 있어야 합니다)"
echo "연동 도우미를 다시 시작하면 적용됩니다."
read -r -p "Enter를 누르면 창을 닫습니다." _
