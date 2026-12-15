#!/bin/bash
# Mac 무인 검증 실행기 — Node.js 설치 확인 (자동 설치·관리자 권한 사용 안 함)
cd "$(dirname "$0")"
echo "== Node.js 확인 =="
if command -v node >/dev/null 2>&1; then
  V=$(node -p "process.versions.node")
  MAJOR=${V%%.*}
  echo "설치된 Node.js: v$V"
  if [ "$MAJOR" -ge 22 ]; then
    node -e "if(typeof WebSocket==='undefined'){console.log('내장 WebSocket 없음 — Node.js 22 LTS 최신판으로 업데이트하세요');process.exit(1)}else{console.log('내장 WebSocket 사용 가능')}" && echo "준비 완료. 「2_실행.command」를 더블클릭하세요."
  else
    echo "Node.js 22 이상이 필요합니다. 아래 공식 사이트에서 LTS 버전을 받아 설치하세요."
    open "https://nodejs.org/ko/download"
  fi
else
  echo "Node.js가 없습니다."
  echo "공식 사이트(nodejs.org)에서 macOS용 LTS 설치 파일(.pkg)을 받아 설치하세요. 무료입니다."
  echo "※ 설치 파일은 반드시 nodejs.org 공식 사이트에서만 받으세요."
  open "https://nodejs.org/ko/download"
fi
echo
echo "추가 패키지 설치 없음 (npm install 불필요). 이 실행기는 업비트 공개 시세만 사용하며 API 키·계좌·주문 기능이 없습니다."
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
