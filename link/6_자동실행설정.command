#!/bin/bash
# 연동 도우미 자동 실행 설정 (관리자 권한 불필요, 이 사용자 계정에만 적용)
# - 연동 프로그램 파일을 설치 폴더로 갱신 (다운로드 폴더는 macOS 보호 폴더라 백그라운드 실행 시 막힐 수 있음)
# - 로그인할 때 자동 시작, 오류로 꺼지면 30초 뒤 재시작 (LaunchAgent)
# - 이미 열려 있는 「3_실행」 창의 연동 도우미는 종료하고 자동 실행으로 넘김 (기록은 그대로 유지)
set -e
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/UpbitScannerLink"
[[ -x "$APP/venv/bin/python" ]] || { echo "먼저 「1_설치.command」를 실행하세요."; read -r _; exit 1; }
mkdir -p "$APP/app"
rsync -a --delete upbit_link/ "$APP/app/upbit_link/"
LOGS="$HOME/Library/Logs/UpbitScannerLink"; mkdir -p "$LOGS"; chmod 700 "$LOGS"
# 「3_실행」 창 등에서 직접 띄운 연동 도우미 종료 (pid 파일이 없던 이전 버전 포함)
pkill -f "venv/bin/python -m upbit_link run" 2>/dev/null && echo "직접 실행 중이던 연동 도우미를 종료했습니다." && sleep 3 || true
if [ -f "$APP/link.pid" ]; then OLD=$(cat "$APP/link.pid"); kill "$OLD" 2>/dev/null && echo "수동 실행 중이던 연동 도우미(PID $OLD)를 종료했습니다." && sleep 3 || true; fi
LA="$HOME/Library/LaunchAgents"; mkdir -p "$LA"
PL="$LA/com.upbitscanner.link.plist"
cat > "$PL" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.upbitscanner.link</string>
  <key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-i</string><string>$APP/venv/bin/python</string><string>-m</string><string>upbit_link</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict><key>PYTHONPATH</key><string>$APP/app</string></dict>
  <key>WorkingDirectory</key><string>$APP/app</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOGS/link.log</string>
  <key>StandardErrorPath</key><string>$LOGS/link.log</string>
</dict></plist>
EOF
chmod 600 "$PL"
launchctl bootout "gui/$(id -u)" "$PL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PL"
sleep 6
if curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8787/ | grep -q 200; then
  echo "자동 실행 등록 완료 — 연동 도우미가 실행 중이며, 다음 로그인부터 자동으로 시작합니다."
  echo "이제 「3_실행」 창을 열어 둘 필요가 없습니다."
else
  echo "등록은 했지만 아직 응답이 없습니다. 30초 뒤 다시 확인하세요. 기록: $LOGS/link.log"
  tail -n 15 "$LOGS/link.log" 2>/dev/null || true
fi
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
