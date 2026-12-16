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
