#!/bin/bash
# 연동 도우미 읽기 전용 점검: 이 Mac의 127.0.0.1 API만 읽어 ~/UpbitVerify/link-check 에 요약 저장.
# 주문·설정 변경·초기화 없음. API 키 저장 없음. 전체 디스크 접근 권한 불필요.
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
"$NODE" link_check.mjs
sleep 3
