#!/bin/bash
F="$HOME/UpbitVerify/report.html"
if [ -f "$F" ]; then open "$F"; else echo "아직 보고서가 없습니다. 실행 후 1분 정도 기다리세요."; read -n 1 -s -r; fi
