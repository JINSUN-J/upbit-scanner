#!/bin/bash
# Google Drive 'Upbit_AI_Shared' 폴더로 5분마다 시세 요약·AI 가상 계좌·판단 기록·보고서를 복사하는 작업 설치 (macOS launchd)
# 실행기·전략은 바꾸지 않음. 공개 시세 요약과 가상 계좌 기록만 공유하고 API 키·실제 계좌 정보는 넣지 않음. 비용 0원.
# 끄려면: launchctl bootout gui/$(id -u)/com.upbitscanner.drivesync
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"; [ -x "$NODE" ] || NODE=/usr/local/bin/node
APPDIR="$HOME/UpbitVerify/drive-sync"; mkdir -p "$APPDIR"; cp drive_sync.mjs "$APPDIR/drive_sync.mjs"
PL="$HOME/Library/LaunchAgents/com.upbitscanner.drivesync.plist"
cat > "$PL" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.upbitscanner.drivesync</string>
<key>ProgramArguments</key><array><string>$NODE</string><string>$APPDIR/drive_sync.mjs</string></array>
<key>StartInterval</key><integer>300</integer>
<key>RunAtLoad</key><true/>
<key>StandardErrorPath</key><string>$APPDIR/error.log</string>
</dict></plist>
PLIST
launchctl bootout gui/$(id -u)/com.upbitscanner.drivesync 2>/dev/null
launchctl bootstrap gui/$(id -u) "$PL" && echo "설치 완료 — 5분마다 동기화" || echo "설치 실패"
sleep 8; cat "$APPDIR/last.json" 2>/dev/null
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
