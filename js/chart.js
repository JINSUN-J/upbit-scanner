// 1분봉 캔들 차트 (Canvas, 외부 라이브러리 없음)
import { sma } from './indicators.js';

export function drawChart(canvas, a) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  const cs = a.candles;
  if (!cs || cs.length < 5) return;
  const p = a.plan;
  const closes = cs.map((c) => c.c);
  const ma = sma(closes, 20);
  const lines = [
    { v: p.tp2, c: '#FF4D5E', l: '2차' }, { v: p.tp1, c: '#FF4D5E', l: '1차' },
    { v: p.entry, c: '#D9B26A', l: '진입' }, { v: p.stop, c: '#3D8BFF', l: '손절' },
  ];
  if (a.ind.vwap) lines.push({ v: a.ind.vwap, c: '#9AA3B2', l: 'VWAP' });
  let hi = Math.max(...cs.map((c) => c.h)), lo = Math.min(...cs.map((c) => c.l));
  for (const ln of lines) { if (ln.v > lo * 0.97 && ln.v < hi * 1.03) { hi = Math.max(hi, ln.v); lo = Math.min(lo, ln.v); } }
  const padR = 46, padT = 8, padB = 14;
  const cw = (W - padR) / cs.length;
  const y = (v) => padT + (hi - v) / (hi - lo || 1) * (H - padT - padB);
  g.font = '10px -apple-system, sans-serif';
  // 기준선
  for (const ln of lines) {
    if (ln.v < lo || ln.v > hi) continue;
    g.strokeStyle = ln.c; g.globalAlpha = 0.7; g.setLineDash([4, 4]); g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y(ln.v)); g.lineTo(W - padR, y(ln.v)); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1; g.fillStyle = ln.c; g.fillText(ln.l, W - padR + 4, y(ln.v) + 3);
  }
  // 캔들 (상승 빨강, 하락 파랑)
  cs.forEach((c, i) => {
    const x = i * cw + cw / 2;
    const up = c.c >= c.o;
    g.strokeStyle = g.fillStyle = up ? '#FF4D5E' : '#3D8BFF';
    g.beginPath(); g.moveTo(x, y(c.h)); g.lineTo(x, y(c.l)); g.stroke();
    const top = y(Math.max(c.o, c.c)), bh = Math.max(1, Math.abs(y(c.o) - y(c.c)));
    g.fillRect(x - Math.max(1, cw * 0.35), top, Math.max(2, cw * 0.7), bh);
  });
  // MA20
  g.strokeStyle = '#D9B26A'; g.lineWidth = 1.2; g.beginPath();
  let started = false;
  ma.forEach((v, i) => { if (v == null) return; const x = i * cw + cw / 2; if (!started) { g.moveTo(x, y(v)); started = true; } else g.lineTo(x, y(v)); });
  g.stroke();
}
