#!/bin/bash
# 손실 원인 비교 분석용 1분봉 일회성 수집 (무인 실행기는 그대로 계속 실행)
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
"$NODE" candle_dump.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
