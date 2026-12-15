// Mac 무인 검증 실행기 재시작·보존 테스트 (네트워크 없이: 시세 연결은 실패해도 저장·보관·중복 실행 방지를 확인)
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? '통과' : '실패'} · ${n} ${x}`); };
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'uv-'));
const env = { ...process.env, UPBIT_VERIFY_HOME: home, UPBIT_VERIFY_RUN_SEC: '4' };
const run = () => spawnSync(process.execPath, ['runner/headless.mjs'], { env, encoding: 'utf8', timeout: 40000 });
// 끝난 신호 1건을 보관함에 미리 넣어 둠 (이전 실행에서 남은 기록 가정)
fs.writeFileSync(path.join(home, 'signals-archive.jsonl'), JSON.stringify({ id: 'old1', t: 1, kind: 'study', strategy: 'hi70', code: 'KRW-TEST', done: true, cfg: 'x' }) + '\n');
const r1 = run();
ok('1차 실행 정상 종료', r1.status === 0, (r1.stderr || '').slice(0, 200));
ok('이전 보관 신호 불러옴', /보관 신호 1건/.test(r1.stdout), (r1.stdout.match(/종료[^\n]*/) || [''])[0]);
const s1 = JSON.parse(fs.readFileSync(path.join(home, 'store.json'), 'utf8'));
ok('모의계좌 저장 파일 생성', 'upbitScanner.account.cmpNew' in s1 && 'upbitScanner.account.paper' in s1);
// 저장된 값 변경 후 재시작 → 유지 확인
const acc = JSON.parse(s1['upbitScanner.account.cmpNew']); acc.__marker = 'keep-me'; s1['upbitScanner.account.cmpNew'] = JSON.stringify(acc);
fs.writeFileSync(path.join(home, 'store.json'), JSON.stringify(s1));
const r2 = run();
const s2 = JSON.parse(fs.readFileSync(path.join(home, 'store.json'), 'utf8'));
ok('재시작 후 기존 기록 유지', r2.status === 0 && JSON.parse(s2['upbitScanner.account.cmpNew']).__marker === 'keep-me');
ok('보고서 생성', fs.existsSync(path.join(home, 'report.html')) && fs.readFileSync(path.join(home, 'report.html'), 'utf8').includes('무인 검증'));
ok('데이터 폴더 권한 700', (fs.statSync(home).mode & 0o777) === 0o700, (fs.statSync(home).mode & 0o777).toString(8));
// 중복 실행 방지
const p = spawn(process.execPath, ['runner/headless.mjs'], { env: { ...env, UPBIT_VERIFY_RUN_SEC: '8' } });
await new Promise((r) => setTimeout(r, 2500));
const r3 = run();
ok('두 번째 실행은 거부', r3.status === 1 && /이미 실행 중/.test(r3.stderr), r3.stderr.trim());
await new Promise((r) => p.on('exit', r));
ok('실행 종료 후 잠금 해제', !fs.existsSync(path.join(home, 'runner.pid')));
// 코드에 계좌·주문 API가 없음
const src = fs.readFileSync('runner/headless.mjs', 'utf8');
ok('실행기에 계좌·주문 경로 없음', !/\/v1\/(orders|withdraw|accounts)/.test(src));
console.log(`\n무인 실행기 테스트 결과: 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
