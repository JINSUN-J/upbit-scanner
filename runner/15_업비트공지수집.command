#!/bin/bash
# 업비트 공지(최근 약 1년) + 토큰 언락 일정 수집 — 공개 데이터만, API 키·주문 없음, 비용 0원 (약 10~20분)
# 저장 위치: ~/UpbitVerify/events/<오늘 날짜>/
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
"$NODE" notice_collect.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
