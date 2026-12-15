#!/bin/bash
# 최초 1회: 업비트 조회 전용 API 키를 macOS 키체인에 저장하고 연동을 시작할 기준선을 만든다
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/UpbitScannerLink"
[[ -x "$APP/venv/bin/python" ]] || { echo "먼저 「1_설치.command」를 실행하세요."; read -r _; exit 1; }
clear
PYTHONPATH="$APP/app" "$APP/venv/bin/python" -m upbit_link setup
read -r -p "Enter를 누르면 창을 닫습니다." _
