"""대시보드 웹 서버 — 127.0.0.1에만 열린다. 아이폰은 Tailscale(serve)로만 접속.

접근 제어
- 127.0.0.1 바인딩: 공유기·외부망에서 직접 접근 불가 (포트 공개 없음)
- Host 헤더 허용 목록: localhost/127.0.0.1 + 설정한 Tailscale 주소만 (DNS 리바인딩 방지)
- Tailscale serve가 붙여 주는 Tailscale-User-Login 헤더가 설정한 소유자 계정과 다르면 거부
- CORS 허용 헤더를 보내지 않음 → 다른 웹사이트(공개 스캐너 포함)가 데이터를 읽을 수 없음
- 쓰기 요청(POST)은 사용자 지정 헤더 필수 (다른 사이트의 위조 요청 차단)
"""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DASH = Path(__file__).with_name("dashboard.html")
SEC_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}


def allowed(headers, settings, port):
    host = (headers.get("Host") or "").split(":")[0].lower()
    hosts = {"127.0.0.1", "localhost"} | {h.lower() for h in settings.get("allowed_hosts") or []}
    if host not in hosts:
        return False, "허용되지 않은 주소"
    login = headers.get("Tailscale-User-Login")
    owner = settings.get("owner_login")
    if login is not None and owner and login.lower() != owner.lower():
        return False, "허용되지 않은 Tailscale 계정"
    if host not in ("127.0.0.1", "localhost") and owner and login is None:
        return False, "Tailscale 인증 헤더 없음"
    return True, ""


def make_handler(app):
    class H(BaseHTTPRequestHandler):
        server_version = "UpbitLink"
        sys_version = ""

        def log_message(self, *args):  # 요청 로그를 남기지 않음 (개인정보 보호)
            pass

        def _send(self, code, body, ctype="application/json; charset=utf-8"):
            data = body if isinstance(body, bytes) else body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            for k, v in SEC_HEADERS.items():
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
            if self.path == "/api/state":
                return self._send(200, json.dumps(app.state(), ensure_ascii=False, default=float))
            self._send(404, json.dumps({"error": "없음"}))

        def do_POST(self):
            if not self._guard():
                return
            if self.headers.get("X-Upbit-Link") != "1":
                return self._send(403, json.dumps({"error": "요청 헤더 없음"}, ensure_ascii=False))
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
                if self.path == "/api/settings":
                    return self._send(200, json.dumps(app.update_settings(body), ensure_ascii=False))
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}, ensure_ascii=False))
            self._send(404, json.dumps({"error": "없음"}))

    return H


def serve(app, port):
    httpd = ThreadingHTTPServer(("127.0.0.1", port), make_handler(app))
    httpd.daemon_threads = True
    return httpd
