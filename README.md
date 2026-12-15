# 업비트 단타 스캐너 (upbit-scanner)

업비트 원화마켓 실시간 단타 분석 · 매매 판단 지원 웹앱 (PWA)

- **자동 주문 기능 없음** — 매매 판단 지원 전용. 실제 주문은 사용자가 업비트에서 직접 실행
- **개인 API 키 불필요** — 업비트 공개 시세 API와 WebSocket만 사용
- **운영 비용 0원** — GitHub Pages 정적 호스팅, 서버 없음
- 모든 데이터(설정·모의투자·기록)는 사용자 기기 브라우저에만 저장

## 구조

| 파일 | 역할 |
|---|---|
| `js/api.js` | 업비트 REST·WebSocket 연결, 호출 제한 대기열, 자동 재연결 |
| `js/scanner.js` | 전 종목 실시간 선별, 지표·100점 점수·매매 계획 |
| `js/orderflow.js` | 호가·체결 흐름 (매수 비중, 호가 소진·재충전, 허수 호가 필터) |
| `js/lab.js` | 전략 정의(고정 규칙), 과거 백테스트, Walk-forward, 벤치마크 |
| `js/gate.js` | 미검증 전략 실전 신호 제외 판정 |
| `js/trading.js` | 모의·실전 기록 계좌, 손익, 일일 위험 관리·수익 보호 |
| `js/signals.js` | 신호 발생 후 가격 변화 추적 |
| `js/notify.js` | 앱 내 알림·알림음·시스템 알림 |
| `js/views.js`, `js/scorecard.js`, `js/chart.js` | 화면 |
| `js/safety.js` | 연결·시세 신선도·지연 매수 재검증·신호 분류 판정 (v1.0.9) |
| `tests/unit-test.mjs`, `tests/regression-test.mjs` | 단위 테스트 13건, 재현 테스트 35건 (`node tests/...`) |
| `docs/REVIEW_REPORT.md` | v1.0.8 검수 보고서 |
| `docs/CHANGELOG_v1.0.9.md` | v1.0.9 변경 내역·테스트 결과·미검증 항목 |
| `docs/CHANGELOG_v1.1.1.md` | v1.1.1 분할 익절 전체 성과·1차 익절 후 3방식 비교·연동 보안 수정 |
| `docs/CHANGELOG_v1.1.0.md` | v1.1.0 진단 결과(손익비 구조적 오류)·O 사례 분석·개선 8가지 |
| `link/` | **Mac 계좌 연동 도우미** (조회 전용, 키체인, Tailscale 전용 접속) — 설치는 `link/설치_안내서.md` |
| `docs/SECURITY_REVIEW_link.md` | 연동 도우미 보안 검수 보고서 |

## 업비트 API 제약 (2026-12-15 실측)

- 브라우저 요청은 Origin 헤더 때문에 REST·WebSocket 연결을 합쳐 **약 10초당 1회**로 제한됨
- 그래서 전 종목 시세는 WebSocket 1개 연결로 받고, 분봉(REST)은 상위 후보만 차례로 받음

## 제한 사항

- iPhone에서 화면이 꺼지거나 다른 앱으로 전환하면 iOS가 웹앱 실행을 멈춰 시세 감시·알림이 중단됨
- 점수와 신호는 검증되지 않은 규칙 기반 지표이며 수익을 보장하지 않음
