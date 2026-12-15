# Mac 계좌 연동 도우미 v0.1.1 — 보안 검수 보고서

작성: 2026-12-15 KST · 범위: `link/` 폴더 전체 · 상태: **가상 데이터 테스트 완료, 실제 계좌 연결 전**

## 1. 위협과 대응

| 위협 | 대응 | 확인 방법 |
|---|---|---|
| 프로그램이 주문·출금을 실행 | 주문·주문 취소·출금·입금주소 생성 코드 없음. HTTP 클라이언트는 GET만 사용하고 비공개 경로 허용 목록(`/v1/accounts`, `/v1/orders/closed`, `/v1/orders/open`, `/v1/order`) 외에는 코드에서 거부 | 정적 검사 테스트(`test_no_write_endpoints_in_code`), 허용 목록 테스트(`test_client_allowlist`) |
| API 키 권한 과다 | 안내서·설정 화면에서 [자산조회]·[주문조회]만 발급하도록 안내. 업비트 출금은 별도 출금 허용을 켜야 가능하며, 이 프로그램은 출금 API 자체가 없음 | 문서 · 코드 |
| API 키 유출 (파일·로그·공개 저장소) | 키는 macOS 키체인에만 저장. 키체인이 아닌 저장소가 감지되면 저장 거부. 설정 파일에 비밀값 키가 들어가면 저장 거부. 요청 로그 비활성화. 예외 메시지에 헤더·키 미포함 | `test_keystore_refuses_non_keychain`, `test_settings_reject_secrets`, 코드 검토 |
| 키 입력 시 노출 | `getpass`로 화면에 표시 없이 입력. 확인 후 화면에는 앞 4자리만 표시 | 코드 |
| JWT 위조·재사용 | 요청마다 새 nonce, HS512 서명, 쿼리 SHA512 해시(query_hash) | `test_jwt_query_hash` |
| 외부망에서 대시보드 접근 | 서버를 127.0.0.1에만 바인딩. 공유기 포트 공개 없음. 아이폰은 Tailscale serve(같은 tailnet)로만. Funnel(인터넷 공개)은 설치 스크립트에서 명시적으로 끔 | `test_bound_to_localhost_only`, 스크립트 |
| 다른 Tailscale 사용자·기기 접근 | (v0.1.1) 외부 접속 기본 거부: 소유자 계정이 설정되어 있고 `Tailscale-User-Login`이 정확히 일치할 때만 허용. 프록시 경유 흔적이 있으면 Host가 localhost여도 외부로 취급. 공유 스크립트는 소유자 확인 전에는 serve를 시작하지 않음 | `test_tailscale_owner_only`, `test_owner_unset_denies_external`, `test_proxied_localhost_requires_owner`, `test_owner_checked_before_serve` |
| DNS 리바인딩·다른 웹사이트가 데이터 읽기 | Host 헤더 허용 목록, CORS 허용 헤더를 보내지 않음 | `test_foreign_host_rejected`, `test_local_ok_and_no_cors` |
| 다른 웹사이트의 위조 쓰기 요청 (CSRF) | POST는 사용자 지정 헤더(`X-Upbit-Link: 1`) 필수 → 다른 출처에서는 사전 요청 없이 보낼 수 없음 | `test_post_requires_custom_header` |
| 클릭재킹·외부 리소스 | CSP(`default-src 'self'`, `frame-ancestors 'none'`), X-Frame-Options DENY, no-store | 응답 헤더 테스트 |
| 개인 거래 정보가 공개 웹사이트에 노출 | 공개 스캐너(GitHub Pages)는 계좌 데이터를 가져오지 않고 연동 대시보드로 가는 **링크만** 표시. 링크도 `https://….ts.net` 형식만 허용 | 코드 (`views.js`) |
| 로컬 데이터 열람 | 데이터 폴더 권한 700, DB 파일 600 (이 macOS 사용자만). FileVault 켜짐 상태 권장 | 설치 테스트에서 700 확인 |
| 명령 주입 | Mac 알림은 셸 없이 인자 목록으로 `osascript` 호출, 따옴표 이스케이프 | 코드 |
| 패키지 공급망 | 승인된 4개만, 버전 고정(requirements.txt), 프로젝트 전용 가상환경 | 파일 |

| 손절 감시가 멈췄는데 정상으로 표시 | (v0.1.1) 종목별 수신 시각으로 감시 가능 여부 판정, 표시와 감시가 같은 함수 사용 | `test_status_and_monitor_same_condition`, `test_recv_vs_trade_time` |
| 보유 중 설정 변경으로 손절선이 몰래 바뀜 | (v0.1.1) 진입 시점 계획을 DB에 고정 | `test_plan_fixed_while_holding` |

## 2. 데이터 흐름

```
업비트 (조회 API·Private WebSocket)
   │  HTTPS / WSS, JWT(HS512)
   ▼
Mac 연동 도우미 ── 키체인(키) / SQLite(거래 기록, 이 Mac에만)
   │  http://127.0.0.1:8787 (외부 비공개)
   ▼
Tailscale serve (HTTPS, 내 tailnet 기기만, 소유자 계정 확인)
   ▼
아이폰 Safari 「내 계좌」

공개 스캐너(GitHub Pages) ── 계좌 데이터 없음, 링크만
```

## 3. 정확성 대책 (손익)

- 체결 UUID(`trade_uuid`)가 DB 기본 키 → 실시간과 REST 복구가 같은 체결을 받아도 1건
- 실시간 체결은 `trade_fee`(실제 체결 수수료), REST 복구는 주문 `paid_fee`를 체결 금액 비율로 배분
- 부분 체결 후 취소(cancel) 주문, 부분 체결 후 대기 중(open) 주문 모두 포함
- 종료 주문 조회는 업비트 제한(최대 7일)에 맞춰 구간을 나눠 조회, 1,000건 초과 시 다음 페이지
- 연동 시작 시점의 보유 자산은 「기존 보유」로 고정. 단타 매도가 단타 수량을 넘으면 넘는 부분은 기존 보유 매도로 따로 기록(단타 성과 제외)
- 손절·익절 계획은 실제 평균 체결가(수수료 제외) 기준, 추가 매수 시 재계산
- 비상용 수동 기록은 같은 종목·방향·수량(±1%)·10분 이내 자동 체결이 들어오면 자동 기록으로 대체

## 4. 테스트 결과 (가상 데이터)

`cd link && python -m unittest tests/test_link.py` → **26/26 통과** (v0.1.1 재현 테스트 7건 포함, keyring 없는 환경에서는 1건 건너뜀)
- 보안 5: 쓰기 API 부재(정적), 경로 허용 목록, JWT·query_hash, 설정 비밀값 거부, 키체인 외 저장 거부
- 원장·손익 8: 부분 체결 수수료 배분, 실시간→REST 중복 제거, 분할 매수·분할 매도 손익, 평균 체결가 기준 계획, 기존 보유 분리, 7일 구간 복구·부분 체결·재실행 무중복, 수동 기록 대체, KST 기간 집계
- 감시 1: 손절 알림, 시세 오래됨 시 알림 중지, 중복 알림 억제
- 접근 제어 5: localhost 바인딩, CORS 없음·CSP, 외부 Host 거부, Tailscale 소유자만 허용, POST 사용자 지정 헤더 필수

설치 스크립트: 임시 홈 폴더에서 실제 실행 → 가상환경·패키지 설치 성공, 데이터 폴더 권한 700 확인. 키체인이 없는 환경(Linux)에서는 키 저장을 거부함을 확인.

## 5. 미검증·한계 (숨기지 않음)

| 항목 | 상태 |
|---|---|
| 실제 업비트 계좌 조회·Private WebSocket 연결 | **미검증** — 키 발급 후 「조회 전용 연결 테스트」(개발 순서 5)에서 확인 |
| 업비트 실제 응답 필드가 문서와 같은지 | **미검증** — 공식 문서 기준 구현. 차이가 있으면 첫 연결 테스트에서 수정 |
| macOS 키체인 실제 저장 | **미검증** (작업 환경이 Linux). keyring의 macOS 백엔드 사용 |
| Tailscale serve·소유자 헤더의 실제 동작 | **미검증** — Tailscale 공식 동작 기준. 아이폰 연동 검증(개발 순서 6)에서 확인 |
| 키 권한이 조회 전용인지 프로그램이 자동 확인 | **불가** — 주문 권한 여부를 확인하려면 주문 계열 API를 호출해야 해서 하지 않음. 발급 시 사용자가 체크 |
| Mac 절전·종료 | 그동안 실시간 기록·손절 알림 중단. 재시작 시 REST로 거래 내역만 복구 |
| 공인 IP 변경 | 업비트 IP 허용 목록 때문에 연동 중단. 새 IP 추가 등록 필요 (키당 최대 10개) |
| 아이폰 백그라운드 알림 | 무료·서버 없는 구조에서는 불가. 대시보드를 열어 둔 동안만 화면 표시, Mac 알림 센터는 동작 |
| 대시보드 인라인 스크립트 | CSP에서 `'unsafe-inline'` 허용(로컬 전용 단일 파일). 외부 스크립트 로드는 없음 |

---

## v0.2.0 변경 (2026-12-15)

| 변경 | 보안 영향 · 대응 | 테스트 |
|---|---|---|
| 대시보드 인라인 스크립트 제거 → `/dashboard.js` | CSP `script-src 'self'` (이전 `'unsafe-inline'` 한계 해소). 스타일만 인라인 허용 | `test_dashboard_script_external_no_unsafe_inline` |
| 공개 1분봉 조회 추가 (`/v1/candles/minutes/1`) | 공개 시세 API. 비공개 허용 목록은 그대로, 쓰기 API 없음 | `test_candles_allowed_but_still_no_write`, `test_no_write_endpoints_in_code` |
| `/api/risk` (공개 스캐너가 신규 진입 중단 여부 확인) | 이 경로 하나만 설정한 출처(`https://jinsun-j.github.io`)에 CORS 읽기 허용. GET 전용. 응답은 `state·today_pct·reason·ts·link_ok`만 — 금액·종목·체결 없음. 기존 접근 제어(소유자 Tailscale 계정) 그대로 적용. `/api/state`는 여전히 CORS 없음 | `test_risk_endpoint_cors_only_for_scanner_origin`, `test_risk_public_has_no_amounts` |
| 일일 손실 한도·연속 손실 판정 | 판정·알림만. 주문 없음 | `test_daily_halt_by_pct_and_streak` |
| 보유 종목 매도 검토 알림 | 판정·알림만. 주문 없음 | `test_exit_advice_rules` |

남는 위험: `jinsun-j.github.io` 아래의 다른 페이지(같은 GitHub 계정의 다른 저장소 Pages)도 같은 출처라 `/api/risk`를 읽을 수 있다. 내용이 손실 한도 상태·손익률뿐이라 영향은 작다. 원하면 `settings.json`의 `scanner_origin`을 비워 이 기능을 끌 수 있다 (그러면 스캐너가 실계좌 한도를 반영하지 못함).

미검증: 실제 Tailscale 경유 교차 출처 요청(아이폰 Safari → ts.net) 동작, 실제 업비트 1분봉 응답 필드.
