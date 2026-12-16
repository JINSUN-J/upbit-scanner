#!/bin/bash
# 연구용 과거 분봉 수집 (5분봉 30일 → 1분봉 30일, 수 시간 소요). 무인 실행기는 그대로 계속 실행.
# 중간에 창을 닫아도 다시 열면 이어서 받습니다.
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
"$NODE" candle_hist.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
