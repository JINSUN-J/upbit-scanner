"""대시보드 웹 서버 — 127.0.0.1에만 열린다. 아이폰은 Tailscale(serve)로만 접속.

접근 제어
- 127.0.0.1 바인딩: 공유기·외부망에서 직접 접근 불가 (포트 공개 없음)
- Host 헤더 허용 목록: localhost/127.0.0.1 + 설정한 Tailscale 주소만 (DNS 리바인딩 방지)
- Tailscale serve가 붙여 주는 Tailscale-User-Login 헤더가 설정한 소유자 계정과 다르면 거부
- CORS 허용 헤더를 보내지 않음 → 다른 웹사이트가 데이터를 읽을 수 없음.
  예외(v0.2.0): /api/risk 하나만 설정한 공개 스캐너 출처에 GET 읽기 허용 — 신규 진입 중단 여부·오늘 손익률만, 금액·종목·체결 없음
- 쓰기 요청(POST)은 사용자 지정 헤더 필수 (다른 사이트의 위조 요청 차단)
"""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DASH = Path(__file__).with_name("dashboard.html")
DASH_JS = Path(__file__).with_name("dashboard.js")
SEC_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}


LOCAL_HOSTS = {"127.0.0.1", "localhost"}


def allowed(headers, settings, port):
    """접근 허용 판정 (v0.1.1: 외부 접속은 기본 거부).
    - 이 Mac(localhost)에서 직접 연 경우: Tailscale 헤더가 없어야 허용
    - Tailscale 주소로 들어온 경우: 소유자 계정이 설정되어 있고, Tailscale-User-Login이 정확히 일치할 때만 허용
    """
    host = (headers.get("Host") or "").split(":")[0].lower()
    login = headers.get("Tailscale-User-Login")
    owner = (settings.get("owner_login") or "").strip().lower()
    # 프록시를 거친 흔적(Tailscale serve 등)이 있으면 Host가 localhost여도 외부 접속으로 취급
    proxied = any(headers.get(h) is not None for h in ("X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Forwarded", "Tailscale-User-Login", "Tailscale-User-Name"))
    if host in LOCAL_HOSTS and not proxied:
        return True, ""
    if host in LOCAL_HOSTS and proxied:
        if not owner:
            return False, "소유자 계정 미설정 — 외부 접속 거부"
        if login is None or login.lower() != owner:
            return False, "허용되지 않은 Tailscale 계정"
        return True, ""
    if host not in {h.lower() for h in settings.get("allowed_hosts") or []}:
        return False, "허용되지 않은 주소"
    if not owner:
        return False, "소유자 계정 미설정 — 외부 접속 거부"
    if login is None:
        return False, "Tailscale 인증 헤더 없음"
    if login.lower() != owner:
        return False, "허용되지 않은 Tailscale 계정"
    return True, ""


def _clean(o):
    """표준 JSON으로 보낼 수 있게 무한대·NaN을 null로 (브라우저 JSON.parse가 거부함)."""
    if isinstance(o, float):
        return o if o == o and o not in (float("inf"), float("-inf")) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


def make_handler(app):
    class H(BaseHTTPRequestHandler):
        server_version = "UpbitLink"
        sys_version = ""

        def log_message(self, *args):  # 요청 로그를 남기지 않음 (개인정보 보호)
            pass

        def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
            data = body if isinstance(body, bytes) else body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            for k, v in SEC_HEADERS.items():
                self.send_header(k, v)
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _guard(self):
            ok, why = allowed(self.headers, app.settings, app.port)
            if not ok:
                self._send(403, json.dumps({"error": why}, ensure_ascii=False))
            return ok

        def do_GET(self):
            if not self._guard():
                return
            if self.path in ("/", "/index.html"):
                return self._send(200, DASH.read_bytes(), "text/html; charset=utf-8")
            if self.path == "/dashboard.js":
                return self._send(200, DASH_JS.read_bytes(), "text/javascript; charset=utf-8")
            if self.path == "/api/risk":
                # 공개 스캐너가 신규 진입 차단 여부만 읽는 엔드포인트. 이 하나의 출처에만 CORS 허용, GET 전용, 금액·종목 없음.
                origin = (app.settings.get("scanner_origin") or "").strip()
                extra = {"Vary": "Origin"}
                if origin and self.headers.get("Origin") == origin:
                    extra["Access-Control-Allow-Origin"] = origin
                return self._send(200, json.dumps(app.risk_public(), ensure_ascii=False), extra=extra)
            if self.path.startswith("/reports/"):
                import re
                from .report import REPORT_NAME_RE
                from .app import REPORTS_DIR
                name = self.path[len("/reports/"):]
                if not re.match(REPORT_NAME_RE, name):
                    return self._send(404, json.dumps({"error": "없음"}, ensure_ascii=False))
                p = Path(REPORTS_DIR) / name
                if not p.is_file():
                    return self._send(404, json.dumps({"error": "없음"}, ensure_ascii=False))
                return self._send(200, p.read_bytes(), "text/html; charset=utf-8")
            if self.path == "/api/live":
                return self._send(200, json.dumps(_clean(app.live() or {}), ensure_ascii=False, allow_nan=False))
            if self.path == "/api/live/stream":
                return self._sse()
            if self.path == "/api/state":
                return self._send(200, json.dumps(_clean(app.state()), ensure_ascii=False, default=float, allow_nan=False))
            self._send(404, json.dumps({"error": "없음"}))

        def _sse(self):
            """실시간 현황 스트림 (Server-Sent Events): live.json이 바뀔 때마다 즉시 전송, 15초마다 연결 확인, 5분 뒤 재연결 유도."""
            import time as _t
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            for k, v in SEC_HEADERS.items():
                self.send_header(k, v)
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            last, hb, start = None, _t.time(), _t.time()
            try:
                self.wfile.write(b"retry: 2000\n\n")
                while _t.time() - start < 300:
                    d = app.live()
                    seq = d.get("seq") if d else None
                    if d and seq != last:
                        last = seq
                        self.wfile.write(("data: " + json.dumps(_clean(d), ensure_ascii=False, allow_nan=False) + "\n\n").encode("utf-8"))
                        self.wfile.flush()
                        hb = _t.time()
                    elif _t.time() - hb > 15:
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                        hb = _t.time()
                    _t.sleep(0.5)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        def do_POST(self):
            if not self._guard():
                return
            if self.headers.get("X-Upbit-Link") != "1":
                return self._send(403, json.dumps({"error": "요청 헤더 없음"}, ensure_ascii=False))
            # 다른 사이트에서 보낸 요청 차단: Origin이 있으면 접속한 주소와 같아야 함
            origin = self.headers.get("Origin")
            if origin is not None:
                ok_origins = set()
                for h in [self.headers.get("Host"), self.headers.get("X-Forwarded-Host")] + list(app.settings.get("allowed_hosts") or []):
                    if h:
                        h = h.strip().lower()
                        ok_origins |= {f"https://{h}", f"http://{h}"}
                if origin.lower() not in ok_origins:
                    return self._send(403, json.dumps({"error": "다른 출처의 요청"}, ensure_ascii=False))
            n = int(self.headers.get("Content-Length") or 0)
            if n > 10000:
                return self._send(413, json.dumps({"error": "너무 큼"}))
            try:
                body = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._send(400, json.dumps({"error": "형식 오류"}, ensure_ascii=False))
            try:
                if self.path == "/api/manual":
                    return self._send(200, json.dumps(app.add_manual(body), ensure_ascii=False))
                if self.path == "/api/latency":
                    ua = self.headers.get("User-Agent") or ""
                    body["device"] = "iPhone" if "iPhone" in ua else ("iPad" if "iPad" in ua else ("Mac" if "Macintosh" in ua else "기타"))
                    body["remote"] = self.headers.get("Tailscale-User-Login") is not None  # Tailscale 경유(아이폰 등 외부 기기)
                    return self._send(200, json.dumps(app.add_latency(body), ensure_ascii=False))
                if self.path == "/api/settings":
                    return self._send(200, json.dumps(app.update_settings(body), ensure_ascii=False))
                # 자동매매: 아이폰에서는 정지·재개·(확인 후) 전량 매도만 가능. 실전 활성화는 Mac에서만.
                if self.path == "/api/autotrade/stop":
                    app.trader.stop("아이폰/대시보드 긴급 정지")
                    return self._send(200, json.dumps({"ok": True}, ensure_ascii=False))
                if self.path == "/api/autotrade/resume":
                    app.trader.resume()
                    return self._send(200, json.dumps({"ok": True}, ensure_ascii=False))
                if self.path == "/api/autotrade/liquidate":
                    if body.get("confirm") != "전량매도":
                        raise ValueError("확인 문구가 필요합니다")
                    app.trader.stop("긴급 정지 + 전량 매도")
                    book = "live" if app.trader.live_enabled() else "paper"
                    return self._send(200, json.dumps({"ok": True, "book": book, "markets": app.trader.liquidate(book)}, ensure_ascii=False))
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}, ensure_ascii=False))
            self._send(404, json.dumps({"error": "없음"}))

    return H


def serve(app, port):
    httpd = ThreadingHTTPServer(("127.0.0.1", port), make_handler(app))
    httpd.daemon_threads = True  # 실시간 스트림 연결이 종료를 막지 않게
    return httpd
