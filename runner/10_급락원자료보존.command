#!/bin/bash
# 급락 사건 원자료 보존 (콘플럭스 2026-12-16 20:30 전후). 무인 실행기는 그대로 계속 실행.
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
MARKET=KRW-CFX FROM="2026-12-16 19:50" TO="2026-12-16 21:00" "$NODE" incident_capture.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
