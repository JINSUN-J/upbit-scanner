// 알림 (무료 환경에서 가능한 방식만 사용)
//  1) 앱 화면 안 알림 배너 + 알림 기록  — 항상 동작
//  2) 알림음 (Web Audio)                 — 화면을 한 번 터치한 뒤부터 동작 (iOS 정책)
//  3) 시스템 알림 (Notification API)     — iOS 16.4 이상, 홈 화면에 추가한 앱에서 권한 허용 시
// 제한: 앱이 화면에 떠 있을 때만 동작한다. 화면이 꺼지거나 다른 앱으로 전환하면 iOS가
// 웹앱의 실행을 멈추므로 시세 감시와 알림이 모두 중단된다. (서버 없는 구조의 한계)

import { store } from './config.js';

let audioCtx = null;
const cooldown = new Map();
let listeners = [];
let log = store.get('alerts', []);

export function onAlert(fn) { listeners.push(fn); }
export function alertLog() { return log; }
export function clearAlertLog() { log = []; store.set('alerts', log); }

export function unlockAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* 미지원 */ }
}

function beep(level) {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const tones = level === 'danger' ? [880, 660, 880] : level === 'good' ? [660, 880] : [740];
  let t = audioCtx.currentTime;
  for (const f of tones) {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = f;
    o.type = 'sine';
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(audioCtx.destination);
    o.start(t); o.stop(t + 0.2);
    t += 0.22;
  }
}

export function notificationSupport() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const supported = 'Notification' in window && 'serviceWorker' in navigator;
  return {
    supported,
    standalone,
    permission: supported ? Notification.permission : 'unsupported',
    ios: /iPhone|iPad|iPod/.test(navigator.userAgent),
  };
}

export async function requestNotificationPermission() {
  if (!('Notification' in window)) return 'unsupported';
  try { return await Notification.requestPermission(); } catch (e) { return 'denied'; }
}

async function systemNotify(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { body, tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' });
    return true;
  } catch (e) {
    try { new Notification(title, { body, tag }); return true; } catch (e2) { return false; }
  }
}

// level: info | good | warn | danger
export function alert({ key, title, body, level = 'info', category, cooldownMs = 600000 }, settings) {
  if (key) {
    const last = cooldown.get(key);
    if (last && Date.now() - last < cooldownMs) return;
    cooldown.set(key, Date.now());
  }
  const item = { t: Date.now(), title, body, level, category };
  log.unshift(item);
  if (log.length > 200) log.length = 200;
  store.set('alerts', log);
  listeners.forEach((fn) => fn(item));
  if (settings && settings.soundOn) beep(level);
  if (settings && settings.notifyOn) systemNotify(title, body, key || String(item.t));
  try { if (navigator.vibrate) navigator.vibrate(level === 'danger' ? [200, 100, 200] : 120); } catch (e) { /* iOS 미지원 */ }
}
