#!/bin/bash
# 대형 종목 장기 데이터 수집 (일봉 3년 · 60분봉 3년 · 15분봉 1년, 약 40분). 업비트 공개 시세만 · 초당 2회 이하 · API 키·주문 없음.
# 무인 실행기는 그대로 실행. 중간에 창을 닫아도 다시 열면 이어서 받습니다.
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
MARKETS="KRW-BTC,KRW-ETH,KRW-XRP,KRW-SOL,KRW-DOGE,KRW-ADA,KRW-LINK,KRW-SUI,KRW-BCH,KRW-AVAX,KRW-TRX,KRW-DOT,KRW-NEAR,KRW-XLM,KRW-HBAR" PLAN="D:1100,60:1095,15:365" QUIET=0 "$NODE" candle_long.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
