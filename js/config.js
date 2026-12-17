// 기본 설정값과 저장소(localStorage) 래퍼
// 모든 금액 단위: 원, 비율 단위: %

export const APP_VERSION = '1.12.0';

export const DEFAULT_SETTINGS = {
  capital: 500000,          // 투자 원금 (일일 손익률 계산 기준)
  // --- 일일 손익 단계 (원금 대비 %, 수수료·슬리피지·미실현 손익 포함) ---
  dailyTargetPct: 20,       // 일일 목표 수익률: 도달 시 당일 매매 종료
  reduceAtPct: 2,           // 일일 손실 이 값 도달 시 신규 진입 비중 축소
  reduceRatio: 50,          // 축소 시 진입 비중 (%)
  haltAtPct: 3,             // 일일 손실 이 값 도달 시 신규 매매 중단 + 보유 포지션 정리
  emergencyAtPct: 5,        // 일일 손실 이 값 도달 시 비상 청산 경고
  maxConsecutiveSL: 3,      // 연속 손절 횟수 도달 시 당일 매매 종료
  profitTiers: '5:3,10:7,15:12', // 최고 수익률:하락 기준 (예: +5% 달성 후 +3%로 떨어지면 종료)
  firstEntry: 200000,       // 1차 진입 자금 (실전)
  paperCapital: 100000,     // 모의투자 운용 원금 (모의 계좌·PATTERN 계좌)
  paperOrderAmount: 50000,  // 모의투자 1회 매수 금액
  entryMaxAgeSec: 10,       // 신규 진입 판단: 최근 체결이 이 시간 안에 있어야 함
  monitorMaxAgeSec: 60,     // 보유 감시·성과 추적: 시세가 이 시간 안에 갱신돼야 함
  addEntry: 150000,         // 추가 매매 자금
  reserve: 150000,          // 예비 현금
  tp1Pct: 3,                // 1차 익절 목표 (%)
  tp2Pct: 5,                // 2차 익절 목표 (%)
  slPct: 2,                 // 기본 손절 기준 (%)
  feePct: 0.05,             // 업비트 원화마켓 수수료 (편도, %)
  slippagePct: 0.05,        // 예상 슬리피지 (편도, %)
  riskPerTradePct: 33,      // 1회 매매 허용 손실 = 남은 손실 한도(중단 기준까지)의 몇 %
  minVolume24h: 3000000000, // 최소 24시간 거래대금 (30억)
  overheat24hPct: 25,       // 24시간 상승률이 이 값 이상이면 과열
  overheat15mPct: 8,        // 15분 상승률이 이 값 이상이면 과열
  maxSpreadPct: 0.3,        // 매수·매도 호가 차이 허용 한도 (%)
  candidateScore: 70,       // 매매 후보 최소 점수
  waitScore: 55,            // 진입 대기 최소 점수
  minRR: 1.5,               // 최소 손익비
  rrMode: 'plan',           // 손익비 계산 기준: plan(분할 익절 계획, 2026-12-15 사용자 결정) | tp1(1차 익절 전량)
  afterTp1Mode: 'keep',     // 1차 익절 후 나머지 손절 방식: keep(최초 손절 유지) | be(본전) | trail(추적). 검증·모의 계좌 기준
  paperAutoExit: true,      // 모의투자 익절/손절 자동 처리
  paperTp1SellRatio: 50,    // 1차 익절 시 매도 비율 (%)
  gateOn: true,             // 검증되지 않은 전략은 실전 매매 후보에서 제외
  gateMinSignals: 30,       // 일반 전략: 실시간 신호 추적 최소 건수
  patternMinTrades: 100,    // PATTERN A·B·C: 전략별 모의계좌 최소 거래 횟수
  execDelaySec: 2,          // 모의 체결 지연 (초)
  gateMaxDDPct: 10,         // 검증 게이트: 허용 누적 낙폭 (%p, 거래당 순수익률 합 기준)
  gateMaxLossStreak: 6,     // 검증 게이트: 허용 최대 연속 손실
  gateMinRegime: 10,        // 검증 게이트: 현재 시장 국면 최소 표본
  soundOn: true,
  notifyOn: true,
  notifyVolumeSpike: true,
  notifySignal: true,
  notifyTpSl: true,
  notifyLossLimit: true,
  notifyConnection: true,
  dataSaver: false,         // 데이터 절약 모드: 구독 종목 축소
  excludeList: '',
  linkUrl: '',              // Mac 연동 대시보드 주소 (Tailscale https 주소). 스캐너는 「신규 진입 중단 여부·오늘 손익률」만 읽음 (금액·종목·체결은 가져오지 않음)          // 직접 제외할 종목 (쉼표 구분, 예: KRW-XXX)
};

const KEY = 'upbitScanner.';

export const store = {
  get(name, fallback) {
    try {
      const v = localStorage.getItem(KEY + name);
      return v == null ? fallback : JSON.parse(v);
    } catch (e) {
      return fallback;
    }
  },
  set(name, value) {
    try {
      localStorage.setItem(KEY + name, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  },
  remove(name) {
    try { localStorage.removeItem(KEY + name); } catch (e) { /* 무시 */ }
  },
};

export function loadSettings() {
  const s = { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
  // v1.1.1 1회 이전: 사용자 결정에 따라 손익비 기준을 분할 익절 계획으로 (이전 저장값이 tp1이어도)
  if (!store.get('migrated.v111', false)) {
    s.rrMode = 'plan';
    store.set('settings', s);
    store.set('migrated.v111', true);
  }
  return s;
}

export function saveSettings(s) {
  store.set('settings', s);
}

// 원금 대비 금액 환산
export const dailyMaxLoss = (s) => s.capital * s.haltAtPct / 100;
export const dailyTarget = (s) => s.capital * s.dailyTargetPct / 100;

export function parseTiers(str) {
  return String(str || '')
    .split(',')
    .map((x) => x.split(':').map(Number))
    .filter((p) => p.length === 2 && p.every((n) => Number.isFinite(n)) && p[0] > p[1])
    .sort((a, b) => a[0] - b[0]);
}

// 한국 시간 기준 날짜 문자열 (당일 판정용)
export function kstDate(ts = Date.now()) {
  return new Date(ts + 9 * 3600000).toISOString().slice(0, 10);
}

// 왕복 거래 비용 (매수+매도 수수료와 슬리피지 합계, 비율)
export function roundTripCost(s) {
  return ((s.feePct + s.slippagePct) * 2) / 100;
}
