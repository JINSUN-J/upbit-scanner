#!/bin/bash
PL="$HOME/Library/LaunchAgents/com.upbitscanner.link.plist"
launchctl bootout "gui/$(id -u)" "$PL" 2>/dev/null && echo "연동 도우미 자동 실행을 멈췄습니다 (기록은 그대로 남음)." || echo "등록된 자동 실행이 없습니다."
rm -f "$PL"
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
