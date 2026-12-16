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


def render_slot(state, sig, morning, holdings, slot, safety_done=False, now=None, surge=None, research_data=None):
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
    parts.append(render_research(research_data))
    parts.append(render_surge(surge, day))
    body = render_daily(state, sig, day, safety_done)
    title = f"<h1 style=\"font-size:18px\">자동매매 일일 보고서 · {day}</h1>"
    return body.replace(title, f"<h1 style=\"font-size:18px\">자동매매 성과 보고서 · {day} {label}</h1>" + "".join(parts), 1).replace(f"<title>자동매매 일일 보고서 {day}</title>", f"<title>성과 보고서 {day} {label}</title>", 1)


def render_research(r):
    """전략별 독립 검증 성과 — 같은 기간·같은 실시간 시세, 실시간 호가 기반만."""
    e = html.escape
    if not r or not r.get("accounts"):
        return "<h2>전략별 독립 검증 성과</h2><p>집계 없음 (무인 실행기 장부를 읽지 못함)</p>"
    w = lambda v: "-" if v is None else f"{v:+,.0f}원"  # noqa: E731
    p = lambda v, d=2: "-" if v is None else f"{v:+.{d}f}%"  # noqa: E731
    q = lambda v: "-" if v is None else f"{v:.0f}%"  # noqa: E731
    pf = lambda v: "-" if v is None else ("∞" if v == float("inf") else f"{v:.2f}")  # noqa: E731
    since = time.strftime("%m-%d %H:%M", time.localtime(r["since"] / 1000))
    def table(accs):
        out = ""
        for a in accs:
            out += (f"<tr><td>{'🆕 ' if a['research'] else ''}{e(a['label'])}</td><td class=n>{'-' if a['signals'] is None else a['signals']}</td><td class=n>{a['buys']}</td><td class=n>{a['closed']}</td><td class=n>{a.get('dedupClosed', '-')} / {a.get('clusters', '-')}</td>"
                    f"<td class=n>{q(a['winRate'])}</td><td class=n>{p(a['avgRet'])}</td><td class=n>{w(a['realized'])}</td><td class=n>{w(a['unrealized'])}</td><td class=n>{w(a['mddKrw'])}</td>"
                    f"<td class=n>{'-' if a['avgHoldMin'] is None else format(a['avgHoldMin'], '.0f') + '분'}</td><td class=n>{a['maxLossStreak']}</td><td class=n>{e(a.get('pfLabel') or pf(a['pf']))}</td><td class=n>{q(a['targetMissRate'])}</td><td class=n>{q(a['lossRate'])}</td></tr>")
        return out
    head = "<tr><th>계좌</th><th class=n>신호</th><th class=n>모의 매수</th><th class=n>청산</th><th class=n>유효 표본 (중복 제거 / 10분 묶음)</th><th class=n>승률</th><th class=n>평균 순수익률</th><th class=n>누적 실현</th><th class=n>미실현</th><th class=n>최대 낙폭</th><th class=n>평균 보유</th><th class=n>연속 손절</th><th class=n>수익 팩터</th><th class=n>목표가 미도달</th><th class=n>손실 거래</th></tr>"
    rows = table(r["accounts"])
    srows = table(r.get("samples") or [])
    ss = time.strftime("%m-%d %H:%M", time.localtime(r["sampleSince"] / 1000)) if r.get("sampleSince") else "-"
    mrows = "".join(f"<tr><td>{e(a['label'])}</td><td class=n>{a['missed']['n']}</td><td class=n>{a['missed']['settled']}</td><td class=n>{p(a['missed']['avgNet60'])}</td><td class=n>{a['missed']['tp1']} / {a['missed']['stop']}</td></tr>" for a in r["accounts"] if a.get("missed") and a["missed"]["n"])
    cost = ""
    for a in r["accounts"]:
        if not a.get("costBuckets"):
            continue
        cost += f"<tr><td>{e(a['label'])}</td>" + "".join(f"<td class=n>{b['n']}건 · {p(b['avgRet'])} · {w(b['pnl'])}</td>" for b in a["costBuckets"]) + "</tr>"
    risk = ""
    for a in r["accounts"]:
        fills = " · ".join(f"{e(k)} {v['n']}" for k, v in a["fills"].items()) or "-"
        risk += (f"<tr><td>{e(a['label'])}</td><td>{fills}</td><td class=n>{w(a['realized'])}</td>" + "".join(f"<td class=n>{w(a['stress'][str(k)])}</td>" for k in (3, 5, 10))
                 + f"<td class=n>{a['outage']['n']}건 {w(a['outage']['pnl'])}</td><td class=n>{a['dups']}</td><td class=n>{p(a['dedupAvgRet'])}</td></tr>")
    u = r.get("universe")
    uni = ""
    if u:
        ex = ", ".join(f"{x['market'][4:]}({x['why']})" for x in u["excluded"])
        uni = f"<p class=sub>감시 대상: 업비트 원화마켓 {u['total']}종목 중 {u['watched']}종목 (급등 전조 감시·과거 검증 공통). 제외 {len(u['excluded'])}종목: {e(ex)}</p>"
    return (f"<h2>[기존 계좌] 전략별 독립 검증 성과 — 실시간 호가 기반 ({since} 이후 · 원금 10만 원 · 1회 5만 원)</h2>"
            f"<div class=scroll><table>{head}{rows}</table></div>"
            f"<h2>[표본용 연구 계좌] 같은 신호·같은 규칙, 원금 100만 원 · 1회 2만 원 ({ss} 시작 · 기존 계좌·검증 게이트와 분리)</h2>"
            f"<div class=scroll><table>{head}{srows or '<tr><td colspan=15>아직 없음</td></tr>'}</table></div>"
            + render_shadow(r.get("samples") or [])
            + f"<h2>자금 부족으로 놓친 기회 (기존 계좌, 같은 신호의 이후 성과)</h2><table><tr><th>계좌</th><th class=n>놓친 신호</th><th class=n>결과 확정</th><th class=n>60분 뒤 평균 (비용 0.3% 차감)</th><th class=n>익절 먼저 / 손절 먼저</th></tr>{mrows or '<tr><td colspan=5>없음</td></tr>'}</table>"
            "<p class=sub>유효 표본: 같은 계좌·같은 종목 60분 안 재진입을 뺀 청산 수 / 그중 같은 10분 안에 함께 들어간 진입을 1개로 묶은 수 (시장 전체가 같이 움직인 영향 감안). 수익 팩터: 청산 없음 = 표본 없음, 이익만 = 손실 없음, 손실만 = 0.</p>"
            "<p class=sub>신호 = 연구 전략이 조건을 충족한 횟수 (진입 취소 포함). 목표가 미도달 = 1차 익절(+3%)에 못 닿고 끝난 비율, 손실 거래 = 실제 순손익이 마이너스인 비율 — 미도달이어도 시간 청산으로 이익일 수 있음. 수익 팩터 = 총이익 ÷ 총손실.</p>"
            f"<h2>거래 비용 구간별 순수익 (진입 직전 호가로 계산한 예상 왕복 비용 · 매수 기준은 그대로, 비교만)</h2><div class=scroll><table><tr><th>계좌</th>{''.join(f'<th class=n>{b[2]}</th>' for b in ((0,0,'0.3% 이하'),(0,0,'0.3~0.5%'),(0,0,'0.5~0.7%'),(0,0,'0.7~1.0%')))}</tr>{cost or '<tr><td colspan=5>청산된 연구 계좌 거래 없음</td></tr>'}</table></div>"
            "<p class=sub>각 칸: 청산 건수 · 평균 순수익률 · 실현 손익. 1.0% 초과는 진입 자체를 하지 않음.</p>"
            f"<h2>청산 위험 — 체결 방식 · 호가 부족 스트레스 · 통신 장애</h2><div class=scroll><table><tr><th>계좌</th><th>청산 체결 방식 (건수)</th><th class=n>실현 (현재 가정 -3%)</th><th class=n>부족분 -3%</th><th class=n>-5%</th><th class=n>-10%</th><th class=n>통신 장애 후 청산</th><th class=n>동일 구간 재진입</th><th class=n>재진입 제외 평균</th></tr>{risk}</table></div>"
            "<p class=sub>실제 호가 체결 = 매도 수량 전부를 그 순간 매수 호가 잔량으로 소화. 가정 포함 = 잔량이 모자라 남은 수량을 최저 호가 -3%로 가정 → 스트레스 열은 그 부족분이 -5%·-10%에 팔렸다면의 실현 손익. 동일 구간 재진입 = 같은 계좌·같은 종목을 직전 매수 후 60분 안에 다시 산 경우 (재진입 제외 평균은 이를 뺀 평균 순수익률).</p>"
            + uni + render_study(r))


def render_study(r):
    """v1.5.0 개선 전후 비교: 1차 검증(기존) vs 2차 검증 세션(기존·개선 같은 시간대), 추격 제한 독립 검증, 시장가 vs 지정가 연구."""
    e = html.escape
    st = r.get("study") or {}
    w = lambda v: "-" if v is None else f"{v:+,.0f}원"  # noqa: E731
    p = lambda v, d=2: "-" if v is None else f"{v:+.{d}f}%"  # noqa: E731
    q = lambda v: "-" if v is None else f"{v:.0f}%"  # noqa: E731
    tm = lambda ms: "-" if not ms else time.strftime("%m-%d %H:%M", time.localtime(ms / 1000))  # noqa: E731
    head = "<tr><th>구분</th><th class=n>계좌</th><th class=n>매수</th><th class=n>매도</th><th class=n>청산</th><th class=n>승률</th><th class=n>평균 순수익률</th><th class=n>실현</th><th class=n>평가</th><th class=n>원금 대비</th><th class=n>수익 팩터</th><th class=n>최대 낙폭</th><th class=n>수수료</th><th class=n>신호 전 15분 평균 · +1%↑ · +2%↑</th><th class=n>세션 종료</th></tr>"
    def row(lb, g):
        if not g:
            return ""
        return (f"<tr><td>{lb}</td><td class=n>{g['accounts']}</td><td class=n>{g['buys']}</td><td class=n>{g['sells']}</td><td class=n>{g['closed']}</td><td class=n>{q(g['winRate'])}</td><td class=n>{p(g['avgRet'])}</td>"
                f"<td class=n>{w(g['realized'])}</td><td class=n>{w(g['unrealized'])}</td><td class=n>{p(g['retPct'])}</td><td class=n>{e(g['pfLabel'])}</td><td class=n>{w(g['mddKrw'])}</td><td class=n>{w(-g['fees'])}</td>"
                f"<td class=n>{p(g['pre15Avg'])} · {g['pre15Over1']} · {g['pre15Over2']}</td><td class=n>{g['ended']}</td></tr>")
    vl = "".join(f"<li>v{e(v['version'])} ({tm(v['t'])}): {e(' / '.join(v['changes']))}</li>" for v in st.get("versionLog") or [])
    r2 = st.get("r2")
    out = ["<h2>개선 전후 비교 — 1차 검증 vs 2차 모의투자 검증</h2>",
           f"<p class=sub>개선 전 프로그램 v1.4.4 (1차: 오늘 0시부터, 기존 15개 전략 계좌) · 개선 후 v{e(r.get('version') or '-')} · 2차 검증 시작 {tm((st.get('round2') or {}).get('start'))}. "
           "2차 세션은 기존 계좌와 같은 원금 10만 원 · 1회 5만 원 · 같은 위험 규칙으로 새로 시작했고, 일일 손실 한도·연속 손절은 세션 안에서 새로 적용 (도달 시 그 계좌 세션 종료). "
           "개선 = 같은 신호 중 신호 전 15분 상승률 ≤ +0.5%만 매수 (추격 제한). 지정가 매수는 아직 검증 전이라 2차 개선 계좌에 적용하지 않았습니다. 1차 계좌의 손실 기록은 그대로 보존.</p>",
           f"<ul class=sub>{vl}</ul>" if vl else ""]
    out.append(f"<div class=scroll><table>{head}{row('1차 검증 · 오늘 전체 (개선 전)', st.get('r1Today'))}")
    if r2:
        out.append(row("1차 계좌 · 2차 시작 이후 (대부분 당일 중단 상태)", st.get("r1Same")) + row("<b>2차 · 기존 전략</b>", r2["base"]) + row("<b>2차 · 개선 (추격 제한)</b>", r2["imp"]))
    out.append("</table></div>")
    if r2:
        rows = "".join(f"<tr><td>{e(x['label'])}</td><td class=n>{x['base']['buys']} / {x['imp']['buys']}</td><td class=n>{q(x['base']['winRate'])} / {q(x['imp']['winRate'])}</td><td class=n>{w(x['base']['realized'] + x['base']['unrealized'])} / {w(x['imp']['realized'] + x['imp']['unrealized'])}</td><td class=n>{e(x['base']['pfLabel'])} / {e(x['imp']['pfLabel'])}</td><td class=n>{'종료' if x['base']['ended'] else '-'} / {'종료' if x['imp']['ended'] else '-'}</td></tr>" for x in r2["rows"])
        out.append(f"<h2>2차 세션 전략별 (기존 / 개선)</h2><div class=scroll><table><tr><th>전략</th><th class=n>매수</th><th class=n>승률</th><th class=n>손익 (실현+평가)</th><th class=n>수익 팩터</th><th class=n>세션 종료</th></tr>{rows}</table></div>")
    else:
        out.append("<p>2차 검증 세션은 아직 시작 전입니다.</p>")
    p0 = st.get("p0")
    if p0:
        out.append(f"<h2>추격 제한 독립 검증 ({tm(st.get('p0Start'))} 이후 새 데이터만 · 원금 100만 · 1회 2만 · 당일 중단 없음)</h2><div class=scroll><table>{head}{row('신호 전 15분 ≤ +0.5%', p0['new'])}{row('대조군 (같은 신호 전부)', p0['ctl'])}</table></div>")
    an = (r.get("anti") or {}).get("today") or {}
    if an:
        out.append(f"<p class=sub>오늘 기존 15개 전략의 진입 신호 {an.get('n', 0)}건 · 판정 {an.get('judged', 0)} · 기준 통과 {an.get('pass', 0)} · 신호 전 15분 +1% 초과 {an.get('chase1', 0)} · +2% 초과 {an.get('chase2', 0)} · 평균 {p(an.get('avg'))} (실행 후 20분 미만 구간은 판정 불가 → 두 계좌 모두 진입 안 함)</p>")
    lab = r.get("lab") or {}
    V = lab.get("v") or {}
    if V:
        pf = lambda v: "손실 없음" if v == "noLoss" else ("표본 없음" if v is None else f"{v:.2f}")  # noqa: E731
        rows = "".join(f"<tr><td>{e(v['label'])}</td><td class=n>{v['signals']}</td><td class=n>{q(v['fillRate'])}</td><td class=n>{v['fullFill']} / {v['partial']} / {v['unfilled']}</td><td class=n>{p(v['slipVsMid'])}</td><td class=n>{v['closed']}</td><td class=n>{q(v['winRate'])}</td><td class=n>{w(v['realized'])}</td><td class=n>{w(v['unrealized'])}</td><td class=n>{pf(v['pf'])}</td><td class=n>{w(v['mdd'])}</td>"
                       f"<td class=n>{'-' if k == 'mkt' else w(v['missedGain']) + ' / ' + w(v['avoidedLoss'])}</td><td class=n>{p(v['drift60'])}</td><td class=n>{'-' if k == 'mkt' else p(v['mktRetWhenFilled']) + ' (' + str(v['nFilledCmp']) + ') / ' + p(v['mktRetWhenUnfilled']) + ' (' + str(v['nUnfilledCmp']) + ')'}</td></tr>"
                       for k, v in V.items())
        out.append(f"<h2>시장가 vs 지정가 매매 연구 (가상, 신호당 2만 원 · {tm(lab.get('start'))} 이후 · 완료 {lab.get('done', 0)}건 · 진행 {lab.get('active', 0)} · 호가 없어 제외 {lab.get('skipped', 0)})</h2>"
                   f"<div class=scroll><table><tr><th>방식</th><th class=n>신호</th><th class=n>체결률</th><th class=n>전량/부분/미체결</th><th class=n>체결가-중간가</th><th class=n>청산</th><th class=n>승률</th><th class=n>실현</th><th class=n>평가</th><th class=n>PF</th><th class=n>MDD</th><th class=n>놓친 이익 / 피한 손실</th><th class=n>체결 1분 뒤</th><th class=n>역선택: 시장가 결과 (체결된 신호 / 미체결 신호)</th></tr>{rows}</table></div>"
                   "<p class=sub>체결 판정: 주문 시점 그 가격의 대기 잔량을 매도 체결이 먼저 소진해야 체결 (앞 주문 취소로 순번이 당겨지는 효과는 미반영 — 보수적). 가격 도달만으로는 체결 처리하지 않음. 내 가격보다 낮은 매도 체결이 나오면 전량 체결. "
                   "청산은 모든 방식 공통: +3% 절반·+5% 나머지·-2% 손절·최대 120분, 매수 호가 잔량을 소진한 평균가 (부족분 -3%). 역선택: 지정가가 체결된 신호의 시장가 결과가 미체결 신호보다 나쁘면, 지정가는 하락하는 종목에서만 잘 체결된다는 뜻.</p>")
    return "".join(out)


def render_shadow(samples):
    """표본 계좌: 기존 위험 규칙이었다면 멈췄을 시각과 그 이후 성과 vs 제한을 유지했을 경우의 가상 성과."""
    e = html.escape
    rows = ""
    for a in samples:
        sh = a.get("shadow")
        if not sh:
            continue
        hs = " / ".join(f"{h['date'][5:]} {time.strftime('%H:%M', time.localtime(h['t'] / 1000))} {e(h['reason'][:24])}" for h in sh["halts"][-3:])
        f = lambda x: f"{x['n']}건 · {x['pnl']:+,.0f}원" + ("" if x["avgRet"] is None else f" · 평균 {x['avgRet']:+.2f}%")  # noqa: E731
        rows += f"<tr><td>{e(a['label'])}</td><td>{hs}</td><td class=n>{f(sh['afterHalt'])}{' · 보유 ' + str(sh['openAfter']) if sh['openAfter'] else ''}</td><td class=n>{f(sh['withLimit'])}</td></tr>"
    if not rows:
        return "<h2>[표본 계좌] 위험 한도 미적용 효과</h2><p>아직 기존 한도에 걸렸을 상황이 없음</p>"
    return ("<h2>[표본 계좌] 위험 한도 미적용 효과 — 기존 규칙이면 멈췄을 시각 이후 성과</h2><table><tr><th>계좌</th><th>멈췄을 시각·사유</th><th class=n>그 이후 거래 (청산)</th><th class=n>제한 유지 시 가상 성과</th></tr>"
            f"{rows}</table><p class=sub>표본 계좌는 24시간 표본 수집을 위해 일일 손실·연속 손절 중단을 적용하지 않습니다 (개별 종목 손절·익절은 그대로). 기존 16개 계좌는 기존 위험 규칙 그대로.</p>")


def render_surge(g, day):
    """급등 사전 포착률·감지 지연·누락 원인·전략별 순수익 (무인 실행기 실시간 기록)."""
    e = html.escape
    if not g or g.get("day") != day:
        return "<h2>급등 사전 포착 · 전략별 순수익</h2><p>오늘 집계 없음 (무인 실행기 v1.4.0 이후 5분마다 작성)</p>"
    c = g["capture"]
    f = lambda v, d=1, suf="": "-" if v is None else f"{v:+.{d}f}{suf}"  # noqa: E731
    pc = lambda v: "-" if v is None else f"{v:.0f}%"  # noqa: E731
    tm = lambda ms: "-" if not ms else time.strftime("%H:%M", time.localtime(ms / 1000))  # noqa: E731
    rows = "".join(f"<tr><td>{e(r['code'].replace('KRW-', ''))}</td><td class=n>+{r['rise']:.1f}%</td><td class=n>{tm(r['onsetT'])}</td><td class=n>{tm(r['preT'])}</td><td class=n>{tm(r['deepT'])}</td><td>{e(r['why'])}</td></tr>" for r in c["rows"])
    acc = "".join(f"<tr><td>{'🆕 ' if a['isNew'] else ''}{e(a['label'])}</td><td class=n>{a['closed']}</td><td class=n>{pc(a['winRate'])}</td><td class=n>{f(a['expectancy'], 2, '%')}</td><td class=n>{a['realized']:+,.0f}원</td><td class=n>{f(a['mdd'], 1, '%')}</td><td class=n>{a['maxLossStreak']}</td></tr>" for a in g["accounts"])
    sig = "".join(f"<tr><td>{e(x['label'] or x['key'])}</td><td class=n>{x['count']}</td><td class=n>{x['settled']}</td><td class=n>{pc(x['winRate'])}</td><td class=n>{f(x['expectancy'], 2, '%')}</td><td class=n>{f(x['net'], 2, '%')}</td><td class=n>{pc(x.get('falsePos'))}</td><td class=n>{x['repeats']}</td></tr>" for x in g["signals"]) or "<tr><td colspan=8>아직 신호 없음</td></tr>"
    lq = g.get("liquidity") or {}
    lrow = lambda k, nm: (lambda x: f"<tr><td>{nm}</td><td class=n>{x['n']}</td><td class=n>{x['ok']}</td><td class=n>{'-' if x['avgCost'] is None else format(x['avgCost'], '.2f') + '%'}</td><td>{e(' · '.join(f'{w} {c}' for w, c in x['why']) or '-')}</td></tr>")(lq.get(k) or {"n": 0, "ok": 0, "avgCost": None, "why": []})  # noqa: E731
    return (f"<h2>급등 사전 포착 (오늘, 30분 저점 대비 +5% 이상 {c['n']}건)</h2>"
            f"<table><tr><th></th><th class=n>사전 포착률</th><th class=n>평균 감지 지연</th></tr>"
            f"<tr><td>개선 후: 급등 전조 탐지 (전 종목)</td><td class=n>{pc(c['preRate'])}</td><td class=n>{f(c['preLagMin'], 1, '분')}</td></tr>"
            f"<tr><td>개선 전: 정밀 분석 진입 기준</td><td class=n>{pc(c['deepRate'])}</td><td class=n>{f(c['deepLagMin'], 1, '분')}</td></tr></table>"
            f"<p class=sub>지연은 상승 시작(저점 이후 상승폭 20% 지점) 대비 — 음수면 미리 감지. 상승 시작 시각은 사후 판정이라 지연 측정에만 쓰고 매매 판단에는 쓰지 않습니다.</p>"
            f"<table><tr><th>종목</th><th class=n>상승</th><th class=n>상승 시작</th><th class=n>전조 감지</th><th class=n>정밀 분석</th><th>판정·누락 원인</th></tr>{rows or '<tr><td colspan=6>급등 사건 없음</td></tr>'}</table>"
            f"<h2>전략별 모의매매 순수익 (호가 기준 체결 · 수수료·슬리피지 반영)</h2><table><tr><th>계좌</th><th class=n>청산</th><th class=n>승률</th><th class=n>기대수익</th><th class=n>실현 손익</th><th class=n>최대 낙폭</th><th class=n>연속 손절</th></tr>{acc}</table>"
            f"<h2>실시간 신호 성과 — 독립 표본 (v1.4.0 이후 신규 발생분만, 같은 종목 60분 안 반복 제외)</h2><table><tr><th>신호</th><th class=n>표본</th><th class=n>결과 확정</th><th class=n>승률</th><th class=n>기대수익</th><th class=n>순수익 합</th><th class=n>오탐률</th><th class=n>반복 제외</th></tr>{sig}</table>"
            f"<h2>실제 매수 가능 여부 (연구 계좌 진입 직전 호가 점검, 오늘)</h2><table><tr><th>구분</th><th class=n>점검</th><th class=n>통과</th><th class=n>평균 왕복 비용</th><th>주요 취소 사유</th></tr>{lrow('low', '24시간 거래대금 30억 미만')}{lrow('high', '30억 이상')}</table>"
            f"<p class=sub>왕복 비용 = 지금 사서 바로 판다고 할 때 스프레드·호가 소진·수수료로 잃는 비율. 기준: 스프레드 0.6% 이하, 왕복 비용 1.0% 이하, 매도 수량 전체를 매수 호가 잔량으로 소화 가능.</p>"
            f"<p class=sub>신규 전략은 검증 게이트와 별개인 연구용 모의계좌이며 실전 신호로 쓰지 않습니다. 표본이 적을 때의 수치는 우연일 수 있습니다.</p>"
            + render_prelab(g.get("prelab")))


def render_prelab(p):
    e = html.escape
    if not p:
        return "<h2>급등 전조 과거 검증 (1분봉)</h2><p>아직 실행 전 (매일 01:00~06:00, 전 종목 최근 2일)</p>"
    lab = {"pre_gen": "급등 전조 (일반 시간대)", "pre_open9": "급등 전조 (오전 9시 전후)", "chase15": "급등 후 추격 (비교용)"}
    f = lambda v, d=2: "-" if v is None else f"{v:+.{d}f}%"  # noqa: E731
    lab.update({"pat_accum": "연구: 매집 추정형", "pat_stair": "연구: 계단식 상승형", "pat_second": "연구: 2차 상승형"})
    rows = "".join(f"<tr><td>{e(lab.get(k, k))}</td><td class=n>{x.get('n', 0)}</td><td class=n>{'-' if not x.get('n') else format(x['winRate'], '.0f') + '%'}</td><td class=n>{f(x.get('expectancy'))}</td><td class=n>{f(x.get('net'), 1)}</td><td class=n>{f(x.get('mddPct'), 1)}</td><td class=n>{x.get('maxLossStreak', '-')}</td><td class=n>{'-' if not x.get('n') else format(x['falsePos'], '.0f') + '%'}</td><td class=n>{f(x.get('expFirst'))} / {f(x.get('expSecond'))}</td><td class=n>{x.get('devExcluded', 0)}</td></tr>" for k, x in (p.get("summary") or {}).items())
    return (f"<h2>[별도 집계] 과거 1분봉 검증 — 실시간 호가 모의매매와 섞지 않음 ({e(p['day'])} 실행 · {p['markets']}종목 · 최근 {p['days']}일)</h2>"
            f"<table><tr><th>전략</th><th class=n>거래</th><th class=n>승률</th><th class=n>기대수익</th><th class=n>순수익 합</th><th class=n>최대 낙폭</th><th class=n>연속 손절</th><th class=n>오탐률</th><th class=n>앞/뒤 절반</th><th class=n>개발 구간 제외</th></tr>{rows or '<tr><td colspan=10>거래 없음</td></tr>'}</table>"
            f"<p class=sub>{e(p.get('source', ''))} · 오탐 = 진입 후 +3%에 한 번도 닿지 못한 거래</p>")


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


def write_slot(state, sig, morning, holdings, out_dir, safety_done=False, now=None, surge=None, research_data=None):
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
        f.write(render_slot(state, sig, morning, holdings, slot, safety_done, now, surge, research_data) + ("<!--complete-->" if complete else ""))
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
