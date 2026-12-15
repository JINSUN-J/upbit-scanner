// 표시 형식 도우미
export const won = (v, sign = false) => {
  if (v == null || !Number.isFinite(v)) return '-';
  const s = Math.round(v).toLocaleString('ko-KR');
  return (sign && v > 0 ? '+' : '') + s + '원';
};
export const price = (p) => {
  if (p == null || !Number.isFinite(p)) return '-';
  const d = p >= 100 ? 0 : p >= 10 ? 2 : p >= 1 ? 3 : 4;
  return p.toLocaleString('ko-KR', { minimumFractionDigits: 0, maximumFractionDigits: d });
};
export const pct = (v, digits = 2, sign = true) => {
  if (v == null || !Number.isFinite(v)) return '-';
  return (sign && v > 0 ? '+' : '') + v.toFixed(digits) + '%';
};
export const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
export const eok = (v) => {
  if (!v) return '-';
  if (v >= 1e12) return (v / 1e12).toFixed(1) + '조';
  if (v >= 1e8) return Math.round(v / 1e8).toLocaleString('ko-KR') + '억';
  return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
};
export const time = (t) => (t ? new Date(t).toLocaleTimeString('ko-KR', { hour12: false }) : '-');
export const dateTime = (t) => (t ? new Date(t).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '-');
export const ago = (t) => {
  if (!t) return '-';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 5) return '방금';
  if (s < 60) return s + '초 전';
  if (s < 3600) return Math.floor(s / 60) + '분 전';
  return Math.floor(s / 3600) + '시간 전';
};
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fx = (v, d = 2) => (v == null || !Number.isFinite(v) ? '-' : v.toLocaleString('ko-KR', { maximumFractionDigits: d }));

export const STATUS = {
  candidate: { label: '실전 매매 후보', cls: 'candidate' },
  paperCandidate: { label: '미검증 참고 후보', cls: 'paperc' },
  wait: { label: '진입 대기', cls: 'wait' },
  watch: { label: '관망', cls: 'watch' },
  risk: { label: '위험', cls: 'risk' },
};
export const SETUP = { breakout: '돌파형', pullback: '눌림목형', early: '급등 초기형', momentum: '추세 추종형' };
export const LEVEL = {
  normal: { label: '정상', cls: '' },
  reduce: { label: '비중 축소', cls: 'alert-warn' },
  halt: { label: '매매 중단', cls: 'alert-danger' },
  halted: { label: '당일 매매 종료', cls: 'alert-warn' },
  emergency: { label: '비상 청산 경고', cls: 'alert-danger' },
};
