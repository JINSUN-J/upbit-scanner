#!/usr/bin/env node
// Mac 무인 검증 실행기 (v1.3.0)
// - 웹 스캐너와 「같은 엔진 코드」(js/app.js 이하)를 화면 없이 Node에서 실행한다. 판정 로직을 따로 복제하지 않는다.
// - 업비트 공개 시세(WebSocket·REST)만 사용. API 키·계좌·주문 기능 없음.
// - 모의투자·신호 성과·진단 집계를 파일에 저장 → 재시작해도 이어서 기록.
// - 결과는 report.html (5분마다 갱신)로 확인.
//
// 실행: node runner/headless.mjs   (데이터 폴더: ~/UpbitVerify, 환경변수 UPBIT_VERIFY_HOME으로 변경 가능)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOME = process.env.UPBIT_VERIFY_HOME || path.join(os.homedir(), 'UpbitVerify');
const SLOT_MS = Number(process.env.UPBIT_VERIFY_SLOT_MS || 1000); // REST 요청 간격 (기본 1초 — 업비트 공개 API 제한보다 훨씬 느리게)
const RUN_SEC = Number(process.env.UPBIT_VERIFY_RUN_SEC || 0);     // 테스트용: 지정 초 후 종료 (0 = 계속)

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { console.error(`Node.js 22 이상이 필요합니다 (현재 ${process.versions.node}).`); process.exit(1); }
if (typeof WebSocket === 'undefined') { console.error('이 Node.js에는 내장 WebSocket이 없습니다. Node.js 22 LTS 최신판으로 업데이트하세요.'); process.exit(1); }

fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
try { fs.chmodSync(HOME, 0o700); } catch { /* 무시 */ }

// ---------- 중복 실행 방지 ----------
const LOCK = path.join(HOME, 'runner.pid');
try {
  const old = Number(fs.readFileSync(LOCK, 'utf8'));
  if (old && old !== process.pid) { try { process.kill(old, 0); console.error(`이미 실행 중입니다 (PID ${old}). 하나만 실행하세요.`); process.exit(1); } catch { /* 이전 프로세스 없음 */ } }
} catch { /* 없음 */ }
fs.writeFileSync(LOCK, String(process.pid));

// ---------- 저장소 (localStorage 대체: 파일) ----------
const STORE = path.join(HOME, 'store.json');
let mem = {};
try { mem = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { mem = {}; }
let dirty = false;
function flushStore() {
  if (!dirty) return;
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(mem));
  fs.renameSync(tmp, STORE); // 원자적 교체 (쓰는 도중 꺼져도 이전 파일 유지)
  dirty = false;
}
globalThis.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); dirty = true; },
  removeItem: (k) => { delete mem[k]; dirty = true; },
  key: (i) => Object.keys(mem)[i] ?? null,
  get length() { return Object.keys(mem).length; },
};
setInterval(flushStore, 5000).unref();

// ---------- 끝난 신호 보관함 (IndexedDB 대체: JSONL 파일, 추가만) ----------
const ARCH = path.join(HOME, 'signals-archive.jsonl');
globalThis.__archiveStore = {
  async all() {
    if (!fs.existsSync(ARCH)) return [];
    const map = new Map();
    for (const line of fs.readFileSync(ARCH, 'utf8').split('\n')) { if (!line) continue; try { const r = JSON.parse(line); map.set(r.id, r); } catch { /* 깨진 줄 무시 */ } }
    return [...map.values()];
  },
  async put(rows) { fs.appendFileSync(ARCH, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); },
  async clear() { fs.writeFileSync(ARCH, ''); },
};

// ---------- 화면 없는 브라우저 대체 ----------
const noop = () => {};
function el() {
  const target = function () {};
  return new Proxy(target, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'classList') return { add: noop, remove: noop, toggle: noop, contains: () => false };
      if (k === 'style' || k === 'dataset') return {};
      if (k === 'querySelectorAll' || k === 'getElementsByTagName') return () => [];
      if (k === 'value' || k === 'innerHTML' || k === 'textContent') return t[k] ?? '';
      if (k === 'getContext') return () => null;
      if (k in t) return t[k];
      return el();
    },
    set(t, k, v) { t[k] = v; return true; },
    apply() { return el(); },
  });
}
globalThis.__HEADLESS = true;
globalThis.window = globalThis;
globalThis.document = { hidden: false, body: el(), activeElement: null, querySelector: () => el(), querySelectorAll: () => [], getElementById: () => el(), createElement: () => el(), addEventListener: noop, removeEventListener: noop };
globalThis.addEventListener = noop;
globalThis.scrollTo = noop;
globalThis.devicePixelRatio = 1;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop });
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node-headless', storage: null, vibrate: noop }, configurable: true }); } catch { /* 무시 */ }

// ---------- 엔진 시작 (요청 간격만 서버측 실행용으로 조정) ----------
const api = await import(path.join(ROOT, 'js/api.js'));
api.setSlotGap(SLOT_MS);
await import(path.join(ROOT, 'js/app.js'));
const st = globalThis.__scanner;
const { scorecard } = await import(path.join(ROOT, 'js/scorecard.js'));
const { APP_VERSION } = await import(path.join(ROOT, 'js/config.js'));

// ---------- 보고서 ----------
const REPORT = path.join(HOME, 'report.html');
const css = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function writeReport() {
  try {
    const parts = [];
    for (const tab of ['diag', 'live', 'patterns']) {
      const prevSeg = st.labSeg; st.labSeg = tab;
      try { parts.push(`<h2 style="margin:24px 4px 8px">${esc({ diag: '기준 검증', live: '실시간 신호 성과', patterns: 'PATTERN 모의계좌' }[tab])}</h2>` + scorecard(st)); } catch (e) { parts.push(`<div class="notice danger">${esc(tab)} 화면 생성 실패: ${esc(e.message)}</div>`); }
      st.labSeg = prevSeg;
    }
    const R = st.ready || {};
    const head = `<div class="card"><b>Mac 무인 검증 실행기</b> · v${esc(APP_VERSION)} · 생성 ${new Date().toLocaleString('ko-KR', { hour12: false })}<div class="small sub" style="margin-top:6px">실시간 연결 ${st.feedOk ? '정상' : '<span class="down">끊김/대기</span>'} · 시세 수신 ${R.received ?? '-'}/${R.total ?? '-'} · 정밀 분석 ${R.deepLoaded ?? '-'}/${R.deepTotal ?? '-'} · 관측 ${((st.condStats.observedMs || 0) / 3600000).toFixed(1)}시간 · 보관 신호 ${st.signals.archive.size}건</div><div class="tiny mute" style="margin-top:6px">공개 시세만 사용 · 계좌·주문 기능 없음 · 데이터: ${esc(HOME)} · 이 결과는 아이폰 앱과 별도 계좌(모의)입니다</div></div>`;
    const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="300"><title>무인 검증 보고서</title><style>${css}</style></head><body><main style="max-width:960px;margin:0 auto;padding:12px">${head}${parts.join('')}</main></body></html>`;
    fs.writeFileSync(REPORT + '.tmp', html); fs.renameSync(REPORT + '.tmp', REPORT);
  } catch (e) { log('보고서 생성 실패: ' + e.message); }
}
function log(msg) {
  const line = `[${new Date().toLocaleString('ko-KR', { hour12: false })}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(HOME, 'runner.log'), line + '\n'); } catch { /* 무시 */ }
}
setInterval(writeReport, 300000).unref();
setTimeout(writeReport, 60000).unref();
setInterval(() => {
  const R = st.ready || {};
  log(`연결 ${st.feedOk ? '정상' : '대기'} · 시세 ${R.received ?? 0}/${R.total ?? 0} · 분석 ${st.analyses.length} · 신호 ${st.signals.list.length}+보관 ${st.signals.archive.size} · 대기 요청 ${st.queue ?? 0}`);
}, 60000).unref();

function shutdown(code = 0) {
  try { st.signals.save(true); } catch { /* 무시 */ }
  try { flushStore(); } catch { /* 무시 */ }
  try { writeReport(); } catch { /* 무시 */ }
  try { if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK); } catch { /* 무시 */ }
  log(`종료 — 기록 저장 완료 (보관 신호 ${st.signals.archive.size}건, 저장 키 ${Object.keys(mem).length}개)`);
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (e) => { log('예기치 않은 오류: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => { log('처리되지 않은 오류: ' + (e && e.message || e)); });
log(`시작 — 데이터 폴더 ${HOME} · REST 간격 ${SLOT_MS}ms · 저장된 키 ${Object.keys(mem).length}개`);
if (RUN_SEC > 0) setTimeout(() => shutdown(0), RUN_SEC * 1000);
