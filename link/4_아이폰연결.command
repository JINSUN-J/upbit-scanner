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
echo
# v0.1.1: 소유자 계정을 먼저 확인하고, 확인되지 않으면 공유를 시작하지 않는다
STATUS_JSON=$("$TS" status --json 2>/dev/null) || { echo "Tailscale 상태를 읽지 못했습니다. Tailscale에 로그인했는지 확인하세요. 공유를 시작하지 않았습니다."; read -r _; exit 1; }
NAME=$(printf '%s' "$STATUS_JSON" | "$APP/venv/bin/python" -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null)
LOGIN=$(printf '%s' "$STATUS_JSON" | "$APP/venv/bin/python" -c 'import json,sys; d=json.load(sys.stdin); u=d.get("User",{}).get(str(d["Self"]["UserID"]),{}); print(u.get("LoginName",""))' 2>/dev/null)
SAVED=$(PYTHONPATH="$APP/app" "$APP/venv/bin/python" -c 'from upbit_link.config import load_settings; print(load_settings().get("owner_login") or "")')
if [[ -z "$NAME" || -z "$LOGIN" ]]; then
  echo "이 Mac의 Tailscale 주소 또는 로그인 계정을 확인하지 못했습니다. 공유를 시작하지 않았습니다."
  read -r _; exit 1
fi
lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }  # macOS 기본 bash 3.2 호환
if [[ -n "$SAVED" && "$(lc "$SAVED")" != "$(lc "$LOGIN")" ]]; then
  echo "설정된 소유자 계정($SAVED)과 현재 Tailscale 계정($LOGIN)이 다릅니다. 공유를 시작하지 않았습니다."
  echo "계정을 바꾸려면 「2_설정.command」를 다시 실행하세요."
  read -r _; exit 1
fi
echo "접속을 허용할 계정: $LOGIN"
echo "공유 주소: https://$NAME"
read -r -p "이 계정으로 로그인한 기기에서만 열리도록 공유를 시작할까요? (y 입력 후 Enter) " ok
[[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "취소했습니다."; exit 0; }
PYTHONPATH="$APP/app" "$APP/venv/bin/python" - "$NAME" "$LOGIN" <<'PY'
import sys
from upbit_link.config import load_settings, save_settings
s = load_settings(); name, login = sys.argv[1], sys.argv[2]
s["allowed_hosts"] = [name]; s["owner_login"] = login
save_settings(s); print("허용 주소:", name, "/ 허용 계정:", login)
PY
# 인터넷 공개(Funnel) 끄기 — Funnel 기능이 꺼진 계정에서는 이 명령이 안내 주소를 띄우고 멈추므로 5초 뒤 넘어감 (그 경우 원래 공개되지 않은 상태)
( "$TS" funnel --https=443 off >/dev/null 2>&1 ) & FP=$!
for i in 1 2 3 4 5; do kill -0 $FP 2>/dev/null || break; sleep 1; done
kill $FP 2>/dev/null || true
echo "인터넷 공개(Funnel): 꺼짐"
echo "공유 시작 중… (처음이면 HTTPS 인증서를 켜라는 주소가 나올 수 있습니다 — 그 주소를 열어 승인하세요)"
if ! "$TS" serve --bg --https=443 http://127.0.0.1:8787; then
  echo; echo "공유 시작 실패. Tailscale 관리 화면(login.tailscale.com/admin/dns)에서 MagicDNS와 HTTPS 인증서를 켠 뒤 다시 실행하세요."
  read -r _; exit 1
fi
echo; echo "아이폰 Safari에서 열 주소:  https://$NAME"
echo "(아이폰 Tailscale 앱이 켜져 있고 $LOGIN 계정으로 로그인되어 있어야 합니다)"
if launchctl print "gui/$(id -u)/com.upbitscanner.link" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$(id -u)/com.upbitscanner.link" && echo "연동 도우미를 다시 시작해 설정을 적용했습니다."
else
  echo "연동 도우미(3_실행)를 다시 시작하면 적용됩니다."
fi
echo
echo "[아이폰 홈 화면 바로가기] Safari에서 위 주소를 연 뒤 공유 버튼(□↑) → 「홈 화면에 추가」"
read -r -p "Enter를 누르면 창을 닫습니다." _
