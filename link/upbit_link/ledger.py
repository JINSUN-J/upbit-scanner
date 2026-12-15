"""체결 원장 (SQLite, 이 Mac에만 저장). 체결 UUID(trade_uuid)가 기본 키 → 중복 기록 불가."""
import os
import sqlite3
import threading

SCHEMA = """
CREATE TABLE IF NOT EXISTS fills (
  trade_uuid TEXT PRIMARY KEY,
  order_uuid TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,            -- bid(매수) / ask(매도)
  price REAL NOT NULL,
  volume REAL NOT NULL,
  funds REAL NOT NULL,           -- 체결 금액 (price*volume)
  fee REAL NOT NULL,             -- 실제 수수료 (실시간: trade_fee, 복구: 주문 paid_fee를 체결 금액 비율로 배분)
  fee_source TEXT NOT NULL,      -- ws_trade_fee / rest_paid_fee_alloc
  ts INTEGER NOT NULL,           -- 체결 시각 ms
  source TEXT NOT NULL,          -- ws / rest
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fills_ts ON fills(ts);
CREATE TABLE IF NOT EXISTS orders_seen (order_uuid TEXT PRIMARY KEY, state TEXT, trades_count INTEGER, checked_at INTEGER);
CREATE TABLE IF NOT EXISTS baseline (currency TEXT PRIMARY KEY, balance REAL, avg_buy_price REAL, taken_at INTEGER);
CREATE TABLE IF NOT EXISTS manual_fills (id TEXT PRIMARY KEY, market TEXT, side TEXT, price REAL, volume REAL, fee REAL, ts INTEGER, note TEXT, matched_trade_uuid TEXT);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS plans (position_key TEXT PRIMARY KEY, market TEXT, sl_pct REAL, tp1_pct REAL, tp2_pct REAL, created_at INTEGER);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, kind TEXT, message TEXT);
"""


class Ledger:
    def __init__(self, path):
        self.path = str(path)
        self.lock = threading.RLock()
        new = not os.path.exists(self.path)
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        if new:
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass

    def add_fill(self, f):
        """새로 기록되면 True, 이미 있는 체결 UUID면 False."""
        with self.lock:
            cur = self.db.execute(
                "INSERT OR IGNORE INTO fills(trade_uuid,order_uuid,market,side,price,volume,funds,fee,fee_source,ts,source,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,strftime('%s','now')*1000)",
                (f["trade_uuid"], f["order_uuid"], f["market"], f["side"], f["price"], f["volume"], f["funds"], f["fee"], f["fee_source"], f["ts"], f["source"]))
            self.db.commit()
            added = cur.rowcount == 1
            if added:
                self._match_manual(f)
            return added

    def _match_manual(self, f):
        # 비상용 수동 기록과 같은 체결이 자동으로 들어오면 연결해 이중 계산을 막는다
        row = self.db.execute("SELECT id FROM manual_fills WHERE matched_trade_uuid IS NULL AND market=? AND side=? AND ABS(volume-?) <= ?*0.01 AND ABS(ts-?) < 600000 ORDER BY ABS(ts-?) LIMIT 1",
                              (f["market"], f["side"], f["volume"], f["volume"], f["ts"], f["ts"])).fetchone()
        if row:
            self.db.execute("UPDATE manual_fills SET matched_trade_uuid=? WHERE id=?", (f["trade_uuid"], row["id"]))
            self.db.commit()

    def add_manual(self, m):
        with self.lock:
            self.db.execute("INSERT INTO manual_fills(id,market,side,price,volume,fee,ts,note,matched_trade_uuid) VALUES(?,?,?,?,?,?,?,?,NULL)",
                            (m["id"], m["market"], m["side"], m["price"], m["volume"], m.get("fee", 0), m["ts"], m.get("note", "")))
            self.db.commit()

    def fills(self, since_ms=None):
        with self.lock:
            q = "SELECT * FROM fills" + (" WHERE ts>=?" if since_ms is not None else "") + " ORDER BY ts, trade_uuid"
            rows = self.db.execute(q, (since_ms,) if since_ms is not None else ()).fetchall()
            return [dict(r) for r in rows]

    def unmatched_manual(self, since_ms=None):
        with self.lock:
            rows = self.db.execute("SELECT * FROM manual_fills WHERE matched_trade_uuid IS NULL" + (" AND ts>=?" if since_ms is not None else "") + " ORDER BY ts",
                                   (since_ms,) if since_ms is not None else ()).fetchall()
            return [dict(r) for r in rows]

    def order_seen(self, order_uuid):
        with self.lock:
            r = self.db.execute("SELECT * FROM orders_seen WHERE order_uuid=?", (order_uuid,)).fetchone()
            return dict(r) if r else None

    def mark_order(self, order_uuid, state, trades_count, now):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO orders_seen(order_uuid,state,trades_count,checked_at) VALUES(?,?,?,?)", (order_uuid, state, trades_count, now))
            self.db.commit()

    def set_baseline(self, accounts, now):
        with self.lock:
            self.db.execute("DELETE FROM baseline")
            for a in accounts:
                self.db.execute("INSERT INTO baseline(currency,balance,avg_buy_price,taken_at) VALUES(?,?,?,?)",
                                (a["currency"], float(a["balance"]) + float(a.get("locked") or 0), float(a.get("avg_buy_price") or 0), now))
            self.db.commit()

    def baseline(self):
        with self.lock:
            return {r["currency"]: dict(r) for r in self.db.execute("SELECT * FROM baseline").fetchall()}

    # 보유 포지션별 매매 계획 (진입 시점 설정을 고정 — 보유 중 설정을 바꿔도 기존 계획은 그대로)
    def plans(self):
        with self.lock:
            return {r["position_key"]: dict(r) for r in self.db.execute("SELECT * FROM plans").fetchall()}

    def add_plan(self, key, market, sl, tp1, tp2, now):
        with self.lock:
            cur = self.db.execute("INSERT OR IGNORE INTO plans(position_key,market,sl_pct,tp1_pct,tp2_pct,created_at) VALUES(?,?,?,?,?,?)", (key, market, sl, tp1, tp2, now))
            self.db.commit()
            return cur.rowcount == 1

    def meta_get(self, k, default=None):
        with self.lock:
            r = self.db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
            return r["v"] if r else default

    def meta_set(self, k, v):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)", (k, str(v)))
            self.db.commit()

    def event(self, ts, kind, message):
        with self.lock:
            self.db.execute("INSERT INTO events(ts,kind,message) VALUES(?,?,?)", (ts, kind, message))
            self.db.execute("DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 500)")
            self.db.commit()

    def events(self, limit=50):
        with self.lock:
            return [dict(r) for r in self.db.execute("SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]
