#!/bin/bash
# Mac 무인 검증 실행기 실행 — 이 창을 닫거나 Control+C를 누르면 기록을 저장하고 종료합니다.
cd "$(dirname "$0")/.."
if ! command -v node >/dev/null 2>&1; then echo "Node.js가 없습니다. 「1_설치확인.command」를 먼저 실행하세요."; read -n 1 -s -r; exit 1; fi
echo "무인 검증 실행 중 (Mac 잠자기 방지: caffeinate). 데이터: ~/UpbitVerify"
echo "결과 보고서: 「3_보고서열기.command」 (5분마다 갱신)"
exec caffeinate -i node runner/headless.mjs
