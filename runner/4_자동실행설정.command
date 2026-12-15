#!/bin/bash
# 무인 검증 실행기 자동 실행 설정 (관리자 권한 불필요, 이 사용자 계정에만 적용)
# - 실행 파일을 ~/UpbitVerify/app 으로 복사 (다운로드·바탕화면 폴더는 macOS 보호 폴더라 백그라운드 실행이 막힐 수 있음)
# - 로그인할 때 자동 시작, 비정상 종료 시 1분 뒤 재시작 (LaunchAgent)
# - 바탕화면에 보고서 바로가기 생성
set -e
cd "$(dirname "$0")/.."
SRC="$(pwd)"
NODE="$(command -v node || true)"
for c in /usr/local/bin/node /opt/homebrew/bin/node; do [ -z "$NODE" ] && [ -x "$c" ] && NODE="$c"; done
if [ -z "$NODE" ]; then echo "Node.js가 없습니다. 「1_설치확인.command」를 먼저 실행하세요."; read -n 1 -s -r; exit 1; fi
MAJOR=$("$NODE" -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 22 ]; then echo "Node.js 22 이상이 필요합니다 (현재 $("$NODE" -v))."; read -n 1 -s -r; exit 1; fi
DATA="$HOME/UpbitVerify"; APP="$DATA/app"
mkdir -p "$APP" && chmod 700 "$DATA"
# 수동 실행 중인 실행기가 있으면 종료 (기록은 종료 시 저장됨)
if [ -f "$DATA/runner.pid" ]; then OLD=$(cat "$DATA/runner.pid"); kill "$OLD" 2>/dev/null && sleep 3 || true; fi
rsync -a --delete "$SRC/js" "$SRC/css" "$SRC/runner" "$APP/"
LA="$HOME/Library/LaunchAgents"; mkdir -p "$LA"
PL="$LA/com.upbitscanner.verify.plist"
cat > "$PL" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.upbitscanner.verify</string>
  <key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-i</string><string>$NODE</string><string>$APP/runner/headless.mjs</string></array>
  <key>WorkingDirectory</key><string>$APP</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$DATA/launchd.log</string>
  <key>StandardErrorPath</key><string>$DATA/launchd.log</string>
</dict></plist>
EOF
chmod 600 "$PL"
launchctl bootout "gui/$(id -u)" "$PL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PL"
ln -sf "$DATA/report.html" "$HOME/Desktop/업비트 무인검증 보고서.html" && echo "바탕화면에 「업비트 무인검증 보고서」 바로가기를 만들었습니다." || echo "바탕화면 바로가기 생성 실패 (macOS가 바탕화면 접근을 막았을 수 있음)"
sleep 5
if launchctl print "gui/$(id -u)/com.upbitscanner.verify" >/dev/null 2>&1; then echo "자동 실행 등록 완료 — 지금 실행 중이며, 다음 로그인부터 자동으로 시작합니다."; else echo "등록 확인 실패"; fi
echo "실행 기록: $DATA/runner.log  (처음 1~2분은 연결·수집 중)"
tail -n 5 "$DATA/runner.log" 2>/dev/null || true
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
