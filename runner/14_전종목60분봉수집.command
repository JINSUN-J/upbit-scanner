#!/bin/bash
# 전 종목(원화 시장) 60분봉 1년 수집 — 알트코인 순환매·시장 국면 검증용 (약 2시간). 업비트 공개 시세만 · 초당 2회 이하 · API 키·주문 없음.
# 이미 받은 종목 파일은 건너뜀(대형 15종목 3년치 유지). 중간에 창을 닫아도 다시 열면 이어서 받습니다.
# 한계: 업비트 공개 시세는 현재 상장 종목만 제공 → 상장폐지 종목은 빠짐(생존 편향).
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
PLAN="60:365" QUIET=0 "$NODE" candle_long.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
