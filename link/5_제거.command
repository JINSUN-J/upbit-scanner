#!/bin/bash
# 연동 도우미 제거: 키체인의 업비트 키 삭제, Tailscale 공유 해제, (선택) 데이터 삭제
APP="$HOME/Library/Application Support/UpbitScannerLink"
read -r -p "키체인에서 업비트 키를 삭제할까요? (y/n) " a
[[ "$a" == "y" ]] && PYTHONPATH="$APP/app" "$APP/venv/bin/python" -m upbit_link reset-keys
TS=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
read -r -p "Tailscale 대시보드 공유를 해제할까요? (y/n) " b
[[ "$b" == "y" && -x "$TS" ]] && "$TS" serve --https=443 off
read -r -p "거래 기록과 프로그램을 모두 삭제할까요? 되돌릴 수 없습니다 (y/n) " c
[[ "$c" == "y" ]] && rm -rf "$APP" "$HOME/Library/Logs/UpbitScannerLink" && echo "삭제했습니다."
echo "업비트 웹사이트 [Open API 관리]에서도 키를 삭제하는 것을 권장합니다."
read -r -p "Enter를 누르면 창을 닫습니다." _
