'use strict';
// 채점 공급자 한도 초과 일시정지 · 이어서 실행 · 채점 오류만 다시 채점 · 범위 지정(2026-11-26 지시)
// 임시 DB · 연습용 서비스(데모 대상) · 루프백 가짜 OpenAI 호환 채점 서버만(실제 공급자 호출 없음).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEvalApi } = require('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const U = 'demo@a.com';
let api, srv, port; const ctx = {};
// 키마다 동작: ok = 판정, quota = 429 한도 초과 본문, busy = 429 일반 본문. calls[키] = 받은 호출 수
const mode = { A: 'ok', B: 'ok', C: 'busy' }; const calls = { A: 0, B: 0, C: 0 }; let okBudgetA = Infinity;
test.before(async () => {
  srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', async () => {
    const key = String(req.headers.authorization || '').replace('Bearer ', ''); calls[key] = (calls[key] || 0) + 1;
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'retry-after': '0' }); res.end(JSON.stringify(o)); };
    await sleep(20);
    let m = mode[key] || 'ok';
    if (key === 'A' && m === 'ok') { if (okBudgetA <= 0) m = 'quota'; else okBudgetA--; }
    if (m === 'quota') return send(429, { error: { message: 'You exceeded your current quota (daily limit)', type: 'insufficient_quota' } });
    if (m === 'busy') return send(429, { error: { message: 'busy, try again' } });
    send(200, { model: JSON.parse(b || '{}').model, choices: [{ message: { content: JSON.stringify({ verdict: 'pass', reason: '좋음', evidence: [], missing: [] }) } }] });
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); port = srv.address().port;
  api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-resume-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  svc.updateOrgSettings(U, ctx.org, { allow_internal: [`127.0.0.1:${port}`] });
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  const crit = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", ctx.org);
  ctx.crit = crit;
  const key = (name, secret) => svc.saveKey(U, ctx.org, { name, provider: 'openai_compatible', base_url: `http://127.0.0.1:${port}/v1`, secret, concurrency: 4 }).id;
  ctx.kA = key('키 A', 'A'); ctx.kB = key('키 B', 'B'); ctx.kC = key('키 C', 'C');
  ctx.m1 = svc.saveJudge(U, ctx.org, { key_id: ctx.kA, config: { model: 'M-1', active: true } }).id;
  ctx.m2 = svc.saveJudge(U, ctx.org, { key_id: ctx.kA, config: { model: 'M-2', active: true } }).id;
  ctx.mC = svc.saveJudge(U, ctx.org, { key_id: ctx.kC, config: { model: 'M-C', active: true } }).id;
  ctx.ds = svc.createDataset(U, ctx.org, { name: '이어서 실행' }).id;
  const ref = { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' };
  for (let i = 1; i <= 8; i++) svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: `R${i}`, area: i <= 4 ? '01-02' : '07-01', input: { query: `안내소는 몇 시에 닫나요? ${i}` }, reference: ref, checks: [{ criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
});
test.after(() => { srv.close(); try { api.store.close(); } catch {} });
async function waitFor(runId, sts) { for (let i = 0; i < 400; i++) { const d = api.runs.detail(U, ctx.org, runId); if (sts.includes(d.run.status)) return d; await sleep(50); } throw new Error('timeout ' + api.runs.detail(U, ctx.org, runId).run.status); }
const votesOf = (runId) => api.store.all('SELECT * FROM judge_votes WHERE run_id=?', runId);

test('1·2: 한도 초과 429가 이어지면 일시정지(남은 판정은 대기 — 판정 불가로 채우지 않음, 대상 호출은 계속) → 다른 키로 같은 실행 이어서', async () => {
  okBudgetA = 4; mode.A = 'ok';
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1, ctx.m2], final_rule: 'any_fail', judge_concurrency: 2, target_concurrency: 2 });
  const d = await waitFor(r.run.id, ['paused', 'completed', 'completed_with_errors', 'stopped']);
  assert.equal(d.run.status, 'paused', JSON.stringify(d.run.stop));
  assert.equal(d.run.pause.kind, 'judge_quota'); assert.equal(d.run.pause.key_id, ctx.kA); assert.equal(d.run.pause.http_status, 429); assert.match(d.run.pause.body, /quota/);
  assert.ok(api.store.all("SELECT * FROM run_events WHERE run_id=? AND type='judge_quota'", r.run.id).length >= 1);
  const js = api.store.all('SELECT state, verdict FROM judgments WHERE run_id=?', r.run.id);
  assert.equal(js.filter((j) => j.verdict === 'not_evaluable').length, 0, '판정 불가로 채우지 않음');
  assert.ok(js.filter((j) => j.state === 'pending').length > 0);
  assert.equal(api.store.get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state<>'responded'", r.run.id).n, 0, '대상 호출은 계속(기본)');
  assert.equal(votesOf(r.run.id).filter((v) => v.vote === 'abstain').length, 0, '429 기권 표를 남기지 않음');
  const validBefore = votesOf(r.run.id).length;
  // 미리 보기 → 키 B로 이어서
  const callsB0 = calls.B;
  const pv = api.runs.resume(U, ctx.org, r.run.id, { judge_keys: { [ctx.m1]: ctx.kB, [ctx.m2]: ctx.kB } });
  assert.ok(pv.ok, JSON.stringify(pv.errors)); assert.equal(pv.planned.target_calls, 0); assert.ok(pv.planned.judgments > 0);
  assert.equal(api.runs.detail(U, ctx.org, r.run.id).run.status, 'paused', '미리 보기는 아무것도 바꾸지 않음');
  assert.throws(() => api.runs.resume(U, ctx.org, r.run.id, { judge_keys: { [ctx.m1]: 'jkey_none' }, confirm: true }), /이어서 실행 불가/);
  const ok = api.runs.resume(U, ctx.org, r.run.id, { judge_keys: { [ctx.m1]: ctx.kB, [ctx.m2]: ctx.kB }, judge_concurrency: 3, limits: { max_judge_calls: 100 }, confirm: true });
  assert.equal(ok.confirmed, true);
  const d2 = await waitFor(r.run.id, ['completed', 'completed_with_errors', 'paused', 'stopped']);
  assert.equal(d2.run.status, 'completed');
  const js2 = api.store.all('SELECT state, verdict FROM judgments WHERE run_id=?', r.run.id);
  assert.ok(js2.every((j) => j.state === 'done' && j.verdict === 'multi'), JSON.stringify(js2));
  assert.ok(Object.values(api.runs.multiReport(U, ctx.org, r.run.id).total).every((s) => s.pass === 8));
  // 받은 유효 표는 다시 부르지 않음: 모델·판정마다 표 1개, B 호출 수 = 남은 표 수
  const vs = votesOf(r.run.id);
  const per = new Map(); for (const v of vs) { const k = v.judgment_id + v.judge_id; per.set(k, (per.get(k) || 0) + 1); }
  assert.ok([...per.values()].every((n) => n === 1), '판정·모델마다 표 하나');
  assert.equal(calls.B - callsB0, vs.length - validBefore);
  assert.ok(vs.some((v) => /키 B/.test(v.judge_name)), '이어서 받은 표는 키 B 이름');
  assert.equal(d2.reopen.resumes.length, 1); assert.equal(d2.reopen.resumes[0].from_status, 'paused');
  assert.ok(api.store.get("SELECT COUNT(*) n FROM run_events WHERE run_id=? AND type='resumed'", r.run.id).n === 1);
  assert.equal(d2.stats.total.judged, 8); assert.equal(api.store.get('SELECT COUNT(*) n FROM responses WHERE run_id=?', r.run.id).n, 8, '대상 응답은 다시 부르지 않음');
  ctx.run1 = r.run.id;
});

test('1: 대상 호출도 같이 멈춤(target: pause) → 남은 시도는 대기 그대로, 이어서 실행 때 보냄', async () => {
  okBudgetA = 2; mode.A = 'ok';
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1], judge_concurrency: 1, target_concurrency: 1, on_judge_quota: { target: 'pause' } });
  const d = await waitFor(r.run.id, ['paused', 'completed', 'completed_with_errors']);
  assert.equal(d.run.status, 'paused'); assert.equal(d.run.pause.target, 'pause');
  const left = api.store.get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state='pending'", r.run.id).n;
  assert.ok(left > 0, '대상 호출도 멈춤');
  const pv = api.runs.resume(U, ctx.org, r.run.id, { judge_keys: { [ctx.m1]: ctx.kB } });
  assert.equal(pv.planned.target_calls, left);
  api.runs.resume(U, ctx.org, r.run.id, { judge_keys: { [ctx.m1]: ctx.kB }, confirm: true });
  const d2 = await waitFor(r.run.id, ['completed', 'completed_with_errors', 'paused']);
  assert.equal(d2.run.status, 'completed'); assert.equal(api.store.get('SELECT COUNT(*) n FROM responses WHERE run_id=?', r.run.id).n, 8);
});

test('2: 사용자가 중지한 실행 → 같은 실행 ID로 이어서(보내지 않은 시도는 호출부터, 응답 있는 것은 채점만, 중복 호출 없음)', async () => {
  mode.A = 'ok'; okBudgetA = Infinity;
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1], judge_concurrency: 1, target_concurrency: 1 });
  for (let i = 0; i < 200 && api.store.get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state='responded'", r.run.id).n < 2; i++) await sleep(20);
  api.runs.stop(U, ctx.org, r.run.id, { reason: '시험 중지' });
  const d = await waitFor(r.run.id, ['stopped']);
  assert.ok(d.reopen.can_resume); assert.ok(d.reopen.not_started > 0);
  const respBefore = api.store.get('SELECT COUNT(*) n FROM responses WHERE run_id=?', r.run.id).n;
  const pv = api.runs.resume(U, ctx.org, r.run.id, {});
  assert.equal(pv.planned.target_calls, d.reopen.not_started);
  api.runs.resume(U, ctx.org, r.run.id, { confirm: true });
  const d2 = await waitFor(r.run.id, ['completed', 'completed_with_errors']);
  assert.equal(d2.run.status, 'completed'); assert.equal(d2.run.stop, null);
  const resp = api.store.get('SELECT COUNT(*) n FROM responses WHERE run_id=?', r.run.id).n;
  assert.ok(resp >= respBefore && resp <= 8 + 1, `응답 ${resp}`);   // 중지 때 늦게 온 응답 1건까지
  assert.equal(api.store.get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='done'", r.run.id).n, 8);
  assert.throws(() => api.runs.resume(U, ctx.org, r.run.id, { confirm: true }), /이어서 실행 대상 없음|이어서 실행 불가/);
});

test('3: 채점 오류로 기권한 표만 다시(정상 표는 그대로, 다시 부르지 않음) → 최종 판정 다시 합산 · 이전 판정 기록', async () => {
  mode.A = 'ok'; okBudgetA = Infinity; mode.C = 'busy';
  // 키 C 모델은 늘 429(일반 본문) — 일시정지는 끄고 예전처럼 재시도 후 기권하게
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1, ctx.mC], final_rule: 'any_fail', judge_concurrency: 4, on_judge_quota: { off: true }, limits: { max_judge_calls: 500 } });
  const d = await waitFor(r.run.id, ['completed', 'completed_with_errors']);
  assert.equal(api.runs.multiReport(U, ctx.org, r.run.id).total.any_fail.none, 8, '유효 표 1/2 → 판정 불가');
  assert.equal(d.reopen.judge_error, 8); assert.ok(d.reopen.can_rejudge);
  const callsA0 = calls.A;
  const pv = api.runs.rejudgeErrors(U, ctx.org, r.run.id, { judge_keys: { [ctx.mC]: ctx.kB } });
  assert.equal(pv.planned.rejudge, 8); assert.equal(pv.planned.rejudge_votes, 8); assert.equal(pv.planned.target_calls, 0);
  api.runs.rejudgeErrors(U, ctx.org, r.run.id, { judge_keys: { [ctx.mC]: ctx.kB }, confirm: true });
  const d2 = await waitFor(r.run.id, ['completed', 'completed_with_errors']);
  assert.equal(calls.A, callsA0, '정상 표(키 A 모델)는 다시 부르지 않음');
  const js = api.store.all('SELECT verdict FROM judgments WHERE run_id=?', r.run.id);
  assert.ok(js.every((j) => j.verdict === 'multi') && api.runs.multiReport(U, ctx.org, r.run.id).total.unanimous.pass === 8, JSON.stringify(js));
  assert.equal(d2.run.status, 'completed');
  assert.equal(api.store.get('SELECT COUNT(*) n FROM judgment_history WHERE run_id=?', r.run.id).n, 8, '이전 판정 남김');
  assert.equal(api.store.get("SELECT COUNT(*) n FROM judge_votes WHERE run_id=? AND vote='abstain'", r.run.id).n, 8, '예전 기권 표 행은 지우지 않음');
  assert.equal(api.store.get("SELECT COUNT(*) n FROM judge_votes_cur WHERE run_id=? AND vote='abstain'", r.run.id).n, 0);
  const sd = api.runs.sampleDetail(U, ctx.org, r.run.id, 'R1');
  const j1 = sd.attempts[0].judgments[0];
  assert.equal(j1.votes.length, 2); assert.equal(j1.replaced_votes.length, 1); assert.equal(j1.council.counts.abstain, 0);
  const cs = api.runs.councilStats(r.run.id); assert.ok(cs.models.every((m) => m.abstain === 0));
});

test('4: 범위 지정 — 평가영역·평가기준·문항 ID·원 실행에서 판정이 없는 문항만(실제 평가·재채점·이어서 실행)', async () => {
  const P = (scope, extra = {}) => api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1], scope, ...extra });
  assert.equal(P({ areas: ['07-01'] }).planned.samples, 4);
  assert.equal(P({ sample_ids: 'R1, R2\nR3' }).planned.samples, 3);
  assert.equal(P({ areas: ['07-01'], sample_ids: ['R1', 'R5'] }).planned.samples, 1);
  assert.equal(P({ criteria: [`${ctx.crit.criterion_id}@${ctx.crit.version}`] }).planned.samples, 8);
  assert.equal(P({ criteria: ['NO-SUCH'] }).ok, false);
  // 원 실행에서 판정이 없는 문항: 중지해서 일부만 판정된 실행
  mode.A = 'ok'; okBudgetA = Infinity;
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.m1], judge_concurrency: 1, target_concurrency: 1 });
  for (let i = 0; i < 200 && api.store.get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='done'", r.run.id).n < 3; i++) await sleep(20);
  api.runs.stop(U, ctx.org, r.run.id, {});
  await waitFor(r.run.id, ['stopped']);
  const done = api.store.get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='done'", r.run.id).n;
  const p = P({ missing_from_run: r.run.id });
  assert.equal(p.planned.samples, 8 - done); assert.match(p.scope.text, /판정이 없는 문항/);
  const rg = api.runs.plan(U, ctx.org, { mode: 'regrade', source_run_id: ctx.run1, judge_ids: [ctx.m1], scope: { areas: ['01-02'] } });
  assert.ok(rg.ok, JSON.stringify(rg.errors)); assert.equal(rg.planned.samples, 4); assert.equal(rg.planned.judgments, 4);
  // 이어서 실행도 범위로
  const pv = api.runs.resume(U, ctx.org, r.run.id, { scope: { sample_ids: ['R8'] } });
  assert.ok(pv.planned.target_calls <= 1 && pv.planned.samples === 1, JSON.stringify(pv.planned));
});
