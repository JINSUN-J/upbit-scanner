#!/bin/bash
# 시장 미시구조 실시간 수집기 (연구용, 별도 프로세스). 무인 실행기와 별개로 실행 — 창을 닫으면 수집이 멈춥니다.
cd "$(dirname "$0")"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
[ -x "$NODE" ] || NODE=/usr/local/bin/node
"$NODE" micro_recorder.mjs
read -n 1 -s -r -p "아무 키나 누르면 닫힙니다"
