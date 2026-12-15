#!/bin/bash
# 업비트 스캐너 Mac 연동 도우미 — 설치 (최초 1회)
set -euo pipefail
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/UpbitScannerLink"
clear
echo "=============================================="
echo " 업비트 스캐너 Mac 연동 도우미 설치"
echo "=============================================="
echo
echo "이 설치는 다음만 수행합니다:"
echo "  1) 이 사용자 전용 폴더 생성: ~/Library/Application Support/UpbitScannerLink"
echo "  2) 그 폴더 안에 전용 가상환경을 만들고 보조 패키지 4개 설치"
echo "     (keyring, websockets, PyJWT, requests — 버전 고정, 다른 프로그램에 영향 없음)"
echo "  3) 연동 프로그램 파일 복사"
echo "관리자 권한(sudo)은 사용하지 않습니다. API 키는 이 단계에서 묻지 않습니다."
echo
read -r -p "설치를 진행할까요? (y 입력 후 Enter) " ok
[[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "취소했습니다."; exit 0; }

PY=""
for c in /opt/homebrew/bin/python3 /usr/local/bin/python3 "$(command -v python3 || true)"; do
  if [[ -n "$c" && -x "$c" ]] && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,9) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
if [[ -z "$PY" ]]; then
  echo "Python 3.9 이상을 찾지 못했습니다. 터미널에서 'brew install python'을 실행한 뒤 다시 설치하세요."
  exit 1
fi
echo "사용할 Python: $PY ($("$PY" --version))"

mkdir -p "$APP"; chmod 700 "$APP"
rm -rf "$APP/app"; mkdir -p "$APP/app"
cp -R upbit_link "$APP/app/upbit_link"
cp requirements.txt "$APP/app/"
"$PY" -m venv "$APP/venv"
"$APP/venv/bin/python" -m pip install --disable-pip-version-check -q --upgrade pip
"$APP/venv/bin/python" -m pip install --disable-pip-version-check -q -r "$APP/app/requirements.txt"
echo
echo "설치 완료. 다음 단계: 「2_설정.command」를 더블클릭해 업비트 조회 전용 키를 등록하세요."
read -r -p "Enter를 누르면 창을 닫습니다." _
