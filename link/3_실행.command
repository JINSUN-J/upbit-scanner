#!/bin/bash
# 연동 도우미 실행. 이 창이 열려 있는 동안 동작합니다. caffeinate로 Mac이 스스로 잠들지 않게 합니다(화면은 꺼져도 됨).
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/UpbitScannerLink"
[[ -x "$APP/venv/bin/python" ]] || { echo "먼저 「1_설치.command」를 실행하세요."; read -r _; exit 1; }
clear
echo "업비트 연동 도우미 — 창을 닫으면 종료됩니다. Mac 덮개를 닫거나 전원을 끄면 동작하지 않습니다."
PYTHONPATH="$APP/app" exec caffeinate -i "$APP/venv/bin/python" -m upbit_link run
