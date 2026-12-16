"""자동매매 일일 보고서 + 「실전 자동매매 시작 조건」 점검표.

실전 시작 조건 (모두 충족 + 사용자 최종 승인)
 1) 검증 게이트를 통과한 전략이 1개 이상 (무인 실행기 기준)
 2) 모의 장부: 거래 20회 이상 · 기대수익 > 0 · 누적 손익 > 0 · 오늘 중단·종료 상태 아님
 3) 주문 안전성 점검 완료 (주문 전용 서브포켓 키 · 중복 주문/미체결/부분 체결/통신 장애 시험 · 긴급 정지 시험)
 4) 사용자 최종 승인 (Mac에서만, 아이폰으로는 불가)
"""
import html
import json
import os
import time

from .autotrade import LIMITS, kst_day

PAPER_MIN_TRADES = 20


def gate_overview(sig):
    gates = (sig or {}).get("gates") or []
    approved = [g for g in gates if g.get("state") == "approved"]
    # 충족률: 조건 7개 중 통과 개수 (표본 수는 진행률로)
    ranked = sorted(gates, key=lambda g: (-(g.get("passed") or 0), -((g.get("checks") or [{}])[0].get("progress") or 0)))
    return {"approved": approved, "ranked": ranked, "count": len(gates)}


def start_conditions(state, sig, safety_done=False):
    paper = state["paper"]
    exp = (paper["realized"] / paper["trades"]) if paper["trades"] else None
    go = gate_overview(sig)
    conds = [
        {"label": "검증 게이트 통과 전략 1개 이상", "value": f"{len(go['approved'])}개 / 전체 {go['count']}개", "pass": len(go["approved"]) > 0 and bool(((sig or {}).get("settings") or {}).get("gateOn"))},
        {"label": f"모의 자동매매 거래 {PAPER_MIN_TRADES}회 이상", "value": f"{paper['trades']}회", "pass": paper["trades"] >= PAPER_MIN_TRADES, "progress": min(1, paper["trades"] / PAPER_MIN_TRADES)},
        {"label": "모의 기대수익(거래당 평균 손익) > 0", "value": "-" if exp is None else f"{exp:+,.0f}원", "pass": bool(exp and exp > 0)},
        {"label": "모의 누적 손익 > 0", "value": f"{paper['realized']:+,.0f}원", "pass": paper["realized"] > 0},
        {"label": "모의 장부 중단·종료 아님", "value": paper["halt"] or ("종료" if paper.get("terminated") else "정상"), "pass": not paper["halt"] and not paper.get("terminated")},
        {"label": "자동매매 전용 서브포켓으로 자금 분리", "value": "분리됨" if state.get("pocket") == "sub" else "미분리 (메인포켓 조회 전용 — 실전 금지)", "pass": state.get("pocket") == "sub"},
        {"label": "주문 안전성 점검 (주문 키·중복/미체결/부분 체결/통신 장애·긴급 정지 시험)", "value": "완료" if safety_done else "미실시", "pass": bool(safety_done)},
        {"label": "사용자 최종 승인 (Mac에서만)", "value": "승인됨" if state.get("live_approved") else "미승인", "pass": bool(state.get("live_approved"))},
    ]
    return conds


def render_daily(state, sig, day=None, safety_done=False):
    day = day or kst_day()
    e = html.escape
    won = lambda v: "-" if v is None else f"{v:+,.0f}원"  # noqa: E731
    pct = lambda v: "-" if v is None else f"{v:+.2f}%"  # noqa: E731
    def book_html(b, title):
        today = [t for t in b["recent"] if kst_day(t["closed"]) == day]
        rows = "".join(f"<tr><td>{e(t['market'])}</td><td>{e(t['exit_kind'])}</td><td class=n>{t['cost']:,.0f}</td><td class=n>{won(t['pnl'])}</td><td class=n>{pct(t['ret'] * 100)}</td><td class=n>{t['fees']:,.0f}</td></tr>" for t in today) or "<tr><td colspan=6>오늘 거래 없음 (성공·실패 모두 표시)</td></tr>"
        pos = "".join(f"<li>{e(p['market'])} {p['qty']:.8g}개 · 평균 {p['avg']:,.4g} · 손절 {p['stop']:,.4g} · 익절 {p['tp1']:,.4g}/{p['tp2']:,.4g}</li>" for p in b["positions"]) or "<li>보유 없음</li>"
        return f"""<h2>{title}</h2><table><tr><th>오늘 손익</th><th>누적 실현</th><th>평가 손익</th><th>수익률(10만 원 기준)</th><th>거래</th><th>승률</th><th>수수료 누적</th></tr>
<tr><td class=n>{won(b['today_pnl'])}</td><td class=n>{won(b['realized'])}</td><td class=n>{won(b['unrealized'])}</td><td class=n>{pct(b['return_pct'])}</td><td class=n>{b['trades']}</td><td class=n>{'-' if b['win_rate'] is None else f"{b['win_rate']:.0f}%"}</td><td class=n>{b['fees']:,.0f}원</td></tr></table>
<p>상태: {e(b['halt'] or ('종료' if b.get('terminated') else '정상'))}</p><ul>{pos}</ul>
<table><tr><th>종목</th><th>청산</th><th>매수금액</th><th>손익</th><th>수익률</th><th>수수료</th></tr>{rows}</table>"""
    conds = start_conditions(state, sig, safety_done)
    met = sum(1 for c in conds if c["pass"])
    go = gate_overview(sig)
    gate_rows = ""
    for g in go["ranked"][:15]:
        checks = g.get("checks") or []
        miss = " · ".join(f"{c['label']} {c['value']} (기준 {c['target']})" for c in checks if not c.get("pass")) or "모두 충족"
        gate_rows += f"<tr><td>{e(g['name'])}</td><td>{e(g['label'])}</td><td class=n>{g.get('passed', 0)}/{g.get('total', 7)}</td><td>{e(miss)}</td></tr>"
    cond_rows = "".join(f"<tr><td>{'✅' if c['pass'] else '⬜'}</td><td>{e(c['label'])}</td><td>{e(str(c['value']))}</td></tr>" for c in conds)
    return f"""<!DOCTYPE html><html lang=ko><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>자동매매 일일 보고서 {day}</title>
<style>body{{font-family:-apple-system,sans-serif;background:#0B0D12;color:#E9ECF2;max-width:900px;margin:0 auto;padding:14px}}table{{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}}th,td{{border-bottom:1px solid #222838;padding:6px 4px;text-align:left}}.n{{text-align:right}}h2{{font-size:15px;margin-top:22px}}.box{{border:1px solid #2a3142;border-radius:10px;padding:10px}}</style></head><body>
<h1 style="font-size:18px">자동매매 일일 보고서 · {day}</h1>
<div class=box>상태: <b>{e(state['status'])}</b> {e(state.get('reason') or '')} · 실전 주문: <b>{'활성' if state['live_enabled'] else '비활성 (최종 승인 전)'}</b><br>
고정 한도: 전용 자금 {LIMITS['capital']:,}원 · 1회 {LIMITS['order_krw']:,}원 · 동시 1종목 · 익절 +{LIMITS['tp1_pct']}%(50%)/+{LIMITS['tp2_pct']}% · 손절 -{LIMITS['sl_pct']}% · 일일 손실 {LIMITS['daily_loss']:,}원 · 누적 손실 {LIMITS['total_loss']:,}원 · 연속 손실 {LIMITS['max_consec_losses']}회</div>
<h2>실전 자동매매 시작 조건 — {met}/{len(conds)} 충족</h2><table>{cond_rows}</table>
<p style="font-size:12px;color:#8a93a6">모든 조건을 충족해야 하고, 마지막 승인은 Mac에서 직접 합니다. 지금 충족하지 못한 항목이 무엇인지가 「언제 시작할 수 있는가」의 답입니다.</p>
<h2>검증 게이트 — 전략별 충족 현황 (조건 7개)</h2><table><tr><th>전략</th><th>판정</th><th class=n>충족</th><th>못 채운 조건 (현재값·기준)</th></tr>{gate_rows or '<tr><td colspan=4>무인 실행기 연동 파일 없음</td></tr>'}</table>
{book_html(state['paper'], '모의 자동매매 (실제 시세 · 가상 체결)')}
{book_html(state['live'], '실전 자동매매 (실제 주문)')}
<p style="font-size:12px;color:#8a93a6">생성 {time.strftime('%Y-%m-%d %H:%M:%S')} · 조회 전용 연동 · 출금·자산 이전 기능 없음</p></body></html>"""


def write_daily(state, sig, out_dir, day=None, safety_done=False):
    os.makedirs(out_dir, exist_ok=True)
    day = day or kst_day()
    path = os.path.join(out_dir, f"autotrade-{day}.html")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(render_daily(state, sig, day, safety_done))
    os.replace(tmp, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return path


def load_signals(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


# ---------- 정기 성과 보고서 (매일 오전 10시 · 오후 10시 기준) ----------
SLOTS = ((10, "1000", "오전 10시"), (22, "2200", "오후 10시"))
REPORT_NAME_RE = r"^autotrade-\d{4}-\d{2}-\d{2}(-(1000|2200))?\.html$"


def due_slot(now=None):
    """지금 시점에서 가장 최근에 지난 보고 기준 시각 → (날짜, 코드, 이름, 기준 시각 epoch). 12시간 이내만."""
    from datetime import datetime, timedelta, timezone
    kst = timezone(timedelta(hours=9))
    now = now or time.time()
    d = datetime.fromtimestamp(now, kst)
    best = None
    for back in (0, 1):
        day = (d - timedelta(days=back)).date()
        for h, code, label in SLOTS:
            t = datetime(day.year, day.month, day.day, h, 0, tzinfo=kst).timestamp()
            if t <= now and (best is None or t > best[3]):
                best = (day.isoformat(), code, label, t)
    return best if best and now - best[3] < 12 * 3600 else None


def render_slot(state, sig, morning, holdings, slot, safety_done=False, now=None):
    day, code, label, t0 = slot
    now = now or time.time()
    e = html.escape
    won = lambda v: "-" if v is None else f"{v:+,.0f}원"  # noqa: E731
    late = now - t0 > 15 * 60
    parts = [f"<div class=box><b>{label} 기준 성과 보고서</b> · 기준 {day} {code[:2]}:00 · 생성 {time.strftime('%Y-%m-%d %H:%M', time.localtime(now))}"
             + (" · <b style='color:#F5B841'>지연 생성 (기준 시각에 Mac이 꺼져 있었거나 잠자기)</b> — 숫자는 생성 시각 기준" if late else "") + "</div>"]
    if holdings:
        rows = "".join(f"<tr><td>{e(r['currency'])}{' (기존 보유·보호)' if r['baseline'] else ''}</td><td class=n>{'-' if r['value'] is None else format(r['value'], ',.0f')}</td><td class=n>{'-' if r['pnl_pct'] is None else format(r['pnl_pct'], '+.2f') + '%'}</td></tr>" for r in holdings["rows"])
        parts.append(f"<h2>실제 계좌 (조회 전용)</h2><p>총 평가 {holdings['total']:,.0f}원 · 원화 {holdings['krw']:,.0f}원 · 코인 평가손익 {won(holdings['eval_pnl'])} · 잔고 시각 {time.strftime('%H:%M', time.localtime(holdings['ts'] / 1000))}</p><table><tr><th>종목</th><th class=n>평가금액</th><th class=n>수익률</th></tr>{rows}</table>")
    else:
        parts.append("<h2>실제 계좌</h2><p>잔고 조회 결과 없음 (연동 오류 또는 시작 직후)</p>")
    for book, title in (("paper", "모의 자동매매"), ("live", "실전 자동매매")):
        pr = (state.get(book) or {}).get("periods") or {}
        cells = []
        for k, nm in (("day", "일별"), ("week", "주별"), ("month", "월별")):
            rs = pr.get(k) or []
            cells.append(f"<td>{nm}: " + (", ".join(f"{e(g['period'])} {won(g['pnl'])} ({g['trades']}회)" for g in rs[-5:]) or "기록 없음") + "</td>")
        parts.append(f"<h2>{title} 기간별 실현 손익</h2><table><tr>{''.join(cells)}</tr></table>")
    if code == "1000":
        parts.append(render_morning(morning, day))
    body = render_daily(state, sig, day, safety_done)
    title = f"<h1 style=\"font-size:18px\">자동매매 일일 보고서 · {day}</h1>"
    return body.replace(title, f"<h1 style=\"font-size:18px\">자동매매 성과 보고서 · {day} {label}</h1>" + "".join(parts), 1).replace(f"<title>자동매매 일일 보고서 {day}</title>", f"<title>성과 보고서 {day} {label}</title>", 1)


def render_morning(m, day):
    e = html.escape
    if not m or m.get("day") != day:
        return "<h2>오전 9시 시장 분석</h2><p>오늘 분석 결과 없음 (무인 실행기가 10:01 이후 작성, 오전 실시간 기록이 없으면 작성 안 함)</p>"
    lv = m.get("live") or {}
    if not lv.get("ok"):
        out = f"<h2>오전 9시 시장 분석</h2><p>{e(lv.get('reason') or '기록 부족')}</p>"
    else:
        rows = "".join(f"<tr><td>{e(x['code'].replace('KRW-', ''))}</td><td class=n>{x['maxRise']:+.2f}% ({e(x['maxHm'] or '-')})</td><td class=n>{x['chg']:+.2f}%</td><td>{e(x['firstDeep'] or '분석 안 됨')}{' ✅' if x['caught'] else ''}</td></tr>" for x in lv["topRise"])
        btc = "-" if lv.get("btc") is None else f"{lv['btc']:+.2f}%"
        out = (f"<h2>오전 9시 시장 분석 (실제 기록 08:30~10:00)</h2><p>{lv['markets']}종목 · 상승 {lv['up']} / 하락 {lv['down']} · 중앙값 {lv['median']:+.2f}% · BTC {btc} · "
               f"+5% 이상 급등 {lv['surgeCount']}종목 중 최고점 전 정밀 분석 {lv['caughtCount']}종목 · 연결 끊김 {lv['gapMinutes']}분</p>"
               f"<table><tr><th>종목</th><th class=n>9~10시 최고 (시각)</th><th class=n>10시 등락</th><th>정밀 분석 시작</th></tr>{rows}</table>")
    m9 = m.get("m9")
    if m9:
        rs = "".join(f"<tr><td>{e(r.get('label') or k)}</td><td class=n>{r.get('n', 0)}</td><td class=n>{'-' if not r.get('n') else format(r['expectancy'], '+.2f') + '%'}</td><td class=n>{'-' if not r.get('n') else format(r['winRate'], '.0f') + '%'}</td></tr>" for k, r in m9["past"]["rules"].items())
        pats = ", ".join(f"{e(p['label'])} {p['n']}" for p in m9["today"]["patterns"]) or "없음"
        out += f"<p>MORNING 9 오늘 {m9['today']['n']}종목: {pats}</p><table><tr><th>진입 규칙 (과거 {m9['past']['days']}일 누적 검증)</th><th class=n>거래</th><th class=n>기대수익</th><th class=n>승률</th></tr>{rs}</table>"
    else:
        out += "<p class=sub>MORNING 9 오늘 사례는 10:41 이후 수집됩니다.</p>"
    return out


def write_slot(state, sig, morning, holdings, out_dir, safety_done=False, now=None):
    slot = due_slot(now)
    if not slot:
        return None
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f"autotrade-{slot[0]}-{slot[1]}.html")
    now = now or time.time()
    complete = holdings is not None and (slot[1] != "1000" or (morning or {}).get("day") == slot[0])
    if os.path.exists(path):
        # 자료가 덜 모인 채 만든 보고서는 자료가 모이면 한 번 다시 작성 (기준 시각 1시간 이내)
        with open(path, encoding="utf-8") as f:
            was_incomplete = "<!--complete-->" not in f.read()
        if not (was_incomplete and complete and now - slot[3] < 3600):
            return None
    elif not complete and now - slot[3] < 600:
        return None  # 기준 시각 후 10분까지는 잔고·오전 분석이 모이길 기다림
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(render_slot(state, sig, morning, holdings, slot, safety_done, now) + ("<!--complete-->" if complete else ""))
    os.replace(tmp, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return path


def list_reports(out_dir, limit=30):
    import re
    try:
        names = [n for n in os.listdir(out_dir) if re.match(REPORT_NAME_RE, n)]
    except OSError:
        return []
    return sorted(names, reverse=True)[:limit]
