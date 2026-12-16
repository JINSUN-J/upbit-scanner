"""업비트 REST 클라이언트 — 조회 전용.

보안 원칙
- GET 요청만 보낸다. 허용 목록(ALLOWED_PRIVATE)에 없는 비공개 경로는 코드 단계에서 거부한다.
- 주문하기·주문 취소·출금·입금 주소 생성 등 쓰기 API는 구현하지 않는다 (tests/test_link.py 정적 검사로 확인).
- Authorization 헤더와 키는 로그·예외 메시지에 남기지 않는다.
"""
import hashlib
import time
import uuid
from urllib.parse import urlencode, unquote

import jwt
import requests

BASE = "https://api.upbit.com"
ALLOWED_PRIVATE = {"/v1/accounts", "/v1/orders/closed", "/v1/orders/open", "/v1/order"}
ALLOWED_PUBLIC = {"/v1/ticker", "/v1/candles/minutes/1", "/v1/market/all"}  # 모두 읽기 전용 공개 시세


class UpbitError(Exception):
    def __init__(self, status, name, message):
        super().__init__(f"{status} {name}: {message}")
        self.status, self.name, self.message = status, name, message


def make_token(access_key, secret_key, query_string=None):
    payload = {"access_key": access_key, "nonce": str(uuid.uuid4())}
    if query_string:
        payload["query_hash"] = hashlib.sha512(query_string.encode()).hexdigest()
        payload["query_hash_alg"] = "SHA512"
    return jwt.encode(payload, secret_key, algorithm="HS512")


def build_query(params):
    """배열 파라미터는 key[]=a&key[]=b 형태. 순서를 유지하고 URL 인코딩 전 문자열로 해시."""
    items = []
    for k, v in params.items():
        if v is None:
            continue
        if isinstance(v, (list, tuple)):
            for x in v:
                items.append((k, x))
        else:
            items.append((k, v))
    return unquote(urlencode(items, doseq=True))


class UpbitClient:
    def __init__(self, keys_provider, session=None, min_interval=0.12):
        self._keys = keys_provider            # 호출할 때마다 키체인에서 읽는 함수 (메모리 보관 최소화)
        self.s = session or requests.Session()
        self.min_interval = min_interval      # 초당 약 8회 이하 (업비트 한도 30회/초보다 여유)
        self._last = 0.0

    def _throttle(self):
        wait = self.min_interval - (time.time() - self._last)
        if wait > 0:
            time.sleep(wait)
        self._last = time.time()

    def get_private(self, path, params=None):
        if path not in ALLOWED_PRIVATE:
            raise PermissionError(f"허용되지 않은 비공개 API: {path}")
        params = params or {}
        q = build_query(params)
        keys = self._keys()
        if not keys:
            raise RuntimeError("API 키가 설정되지 않았습니다")
        token = make_token(keys[0], keys[1], q or None)
        self._throttle()
        url = BASE + path + ("?" + q if q else "")
        r = self.s.get(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=10)
        return self._parse(r)

    def get_public(self, path, params=None):
        if path not in ALLOWED_PUBLIC:
            raise PermissionError(f"허용되지 않은 공개 API: {path}")
        self._throttle()
        r = self.s.get(BASE + path, params=params or {}, timeout=10)
        return self._parse(r)

    @staticmethod
    def _parse(r):
        try:
            data = r.json()
        except ValueError:
            data = None
        if r.status_code >= 400:
            err = (data or {}).get("error", {}) if isinstance(data, dict) else {}
            raise UpbitError(r.status_code, err.get("name", "error"), err.get("message", "요청 실패"))
        return data

    # ---- 조회 API ----
    def accounts(self):
        return self.get_private("/v1/accounts")

    def closed_orders(self, start_ms, end_ms, limit=1000):
        # 최대 7일 구간. 체결 완료(done)와 부분 체결 후 취소(cancel) 모두
        return self.get_private("/v1/orders/closed", {"states[]": ["done", "cancel"], "start_time": start_ms, "end_time": end_ms, "limit": limit, "order_by": "asc"})

    def open_orders(self):
        return self.get_private("/v1/orders/open", {"states[]": ["wait", "watch"], "limit": 100})

    def order(self, order_uuid):
        return self.get_private("/v1/order", {"uuid": order_uuid})

    def candles_1m(self, market, count=90):
        """공개 1분봉 (매도 검토 판단용). 오래된→최신 순으로 정리해 반환."""
        rows = self.get_public("/v1/candles/minutes/1", {"market": market, "count": count}) or []
        out = [{"t": int(r["timestamp"]), "o": float(r["opening_price"]), "h": float(r["high_price"]), "l": float(r["low_price"]), "c": float(r["trade_price"]), "v": float(r["candle_acc_trade_volume"])} for r in rows]
        return sorted(out, key=lambda x: x["t"])

    def tickers(self, markets):
        if not markets:
            return []
        return self.get_public("/v1/ticker", {"markets": ",".join(markets)})
