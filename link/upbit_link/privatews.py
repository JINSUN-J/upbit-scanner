"""업비트 Private WebSocket (myOrder·myAsset) — 실시간 체결·잔고. 끊기면 재연결 후 REST 복구."""
import asyncio
import json
import threading
import time

from websockets.asyncio.client import connect as ws_connect

from .client import make_token

URL = "wss://api.upbit.com/websocket/v1/private"


class PrivateStream:
    def __init__(self, keys_provider, on_trade, on_asset, on_status, on_reconnect):
        self.keys = keys_provider
        self.on_trade, self.on_asset, self.on_status, self.on_reconnect = on_trade, on_asset, on_status, on_reconnect
        self.connected = False
        self.last_msg = 0.0
        self._stop = False

    def start(self):
        threading.Thread(target=lambda: asyncio.run(self._run()), daemon=True, name="private-ws").start()

    def stop(self):
        self._stop = True

    async def _run(self):
        backoff = 5
        first = True
        while not self._stop:
            keys = self.keys()
            if not keys:
                self.on_status("no_keys", "API 키 없음")
                await asyncio.sleep(30)
                continue
            try:
                headers = {"Authorization": f"Bearer {make_token(keys[0], keys[1])}"}
                async with ws_connect(URL, additional_headers=headers, ping_interval=30, ping_timeout=20, open_timeout=15) as ws:
                    await ws.send(json.dumps([{"ticket": f"upbit-link-{int(time.time())}"}, {"type": "myOrder"}, {"type": "myAsset"}, {"format": "DEFAULT"}]))
                    self.connected = True
                    backoff = 5
                    self.on_status("open", "실시간 연결됨")
                    if not first:
                        self.on_reconnect()  # 끊긴 동안의 체결을 REST로 복구
                    first = False
                    async for raw in ws:
                        self.last_msg = time.time()
                        try:
                            j = json.loads(raw)
                        except ValueError:
                            continue
                        t = j.get("type", j.get("ty"))
                        if t == "myOrder":
                            self.on_trade(j)
                        elif t == "myAsset":
                            self.on_asset(j)
            except Exception as e:  # noqa: BLE001 — 키·헤더는 메시지에 포함되지 않음
                self.on_status("closed", f"실시간 연결 끊김: {type(e).__name__}")
            self.connected = False
            first = False
            await asyncio.sleep(backoff)
            backoff = min(60, backoff * 2)
