'use strict';
// 끝난 실행에 채점 모델 추가(2026-12-09 지시) — 임시 DB · 루프백 모의 채점 서버만(실제 공급자·대상 호출 없음).
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createEvalApi } = require('../index.js'), MV = require('../multi.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), U = 'demo@a.com', END = ['completed', 'completed_with_errors', 'stopped', 'failed', 'paused'];
let reqs = [], api, srv, gate = [], hold = false, mode = {}, cap = null, after = null; const ctx = {};
test.before(async () => {
  srv = http.createServer((q, s) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', async () => {
    const m = JSON.parse(b).model; reqs.push({ m, b: JSON.parse(b) }); const k = mode[m] || 'ok', send = (c, o) => { s.writeHead(c, { 'content-type': 'application/json', 'retry-after': '0' }); s.end(JSON.stringify(o)); };
    if (cap && m === cap.m && ++cap.n > cap.max) await new Promise((r) => gate.push(r));   // cap: max번째까지만 답하고 나머지는 붙잡아 둠
    if (after && m === after.m && ++after.n > after.max) return send(429, { error: { message: 'quota exceeded' } });
    if (m === 'SLOW' && hold) await new Promise((r) => gate.push(r));
    if (k === 'once') { mode[m] = 'ok'; return send(429, { error: { message: 'busy' } }); }
    if (k === 'quota') return send(429, { error: { message: 'quota exceeded' } });
    if (k === 'bad') return send(400, { error: { message: 'bad' } });
    send(200, { model: m, choices: [{ message: { content: JSON.stringify({ verdict: k === 'none' ? 'not_evaluable' : k === 'fail' ? 'fail' : 'pass', reason: '좋음', evidence: [], missing: [] }) } }] });
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base_url = `http://127.0.0.1:${srv.address().port}/v1`;
  api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-addj-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error() {}, info() {}, warn() {} } });
  const { svc, store } = api; ctx.org = svc.seedDemo(U).org_id; svc.updateOrgSettings(U, ctx.org, { allow_internal: [new URL(base_url).host] });
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  const c = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", ctx.org);
  const key = (name) => svc.saveKey(U, ctx.org, { name, provider: 'openai_compatible', base_url, secret: 'MOCK', concurrency: 8 }).id, jg = (key_id, model) => svc.saveJudge(U, ctx.org, { key_id, config: { model, active: true } }).id;
  const k1 = key('키 1'), k2 = key('키 2'); ctx.fast = jg(k1, 'FAST'); ctx.slow = jg(k2, 'SLOW'); ctx.mate = jg(k2, 'MATE'); ctx.k1 = k1; ctx.k3 = key('키 3');
  ctx.ds = svc.createDataset(U, ctx.org, { name: '진행' }).id;
  for (let i = 1; i <= 6; i++) svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: `P${i}`, area: '01-02', input: { query: `몇 시에 닫나요? ${i}` }, reference: { facts: ['6시'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' }, checks: [{ criterion_id: c.criterion_id, criterion_version: c.version, parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
});
test.after(() => { srv.close(); srv.closeAllConnections(); try { api.store.close(); } catch {} });
const D = (id) => api.runs.detail(U, ctx.org, id), until = async (id, f, what) => { for (let i = 0; i < 400; i++) { const d = D(id); if (f(d)) return d; await sleep(25); } throw new Error(`시간 초과: ${what} ${JSON.stringify(D(id).judge_progress)}`); };
const ended = (id) => until(id, (d) => END.includes(d.run.status), '끝');
const live = (b) => api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, repeats: 1, judge_concurrency: 8, ...b }).run.id;
const regrade = (b) => { const x = { mode: 'regrade', source_run_id: ctx.src, judge_concurrency: 8, ...b }, pv = api.runs.plan(U, ctx.org, x); assert.ok(pv.ok, JSON.stringify(pv.errors)); return api.runs.create(U, ctx.org, { mode: 'regrade', source_run_id: ctx.src, judge_concurrency: 8, ...b }).run.id; };
const M = (d, id) => d.judge_progress.models.find((x) => x.id === id);


const snapOf = (id) => ({ j: api.store.all('SELECT * FROM judgments WHERE run_id=? ORDER BY id', id), v: api.store.all('SELECT * FROM judge_votes WHERE run_id=? ORDER BY id', id), r: (({ judge_add, ...x }) => x)(api.store.get('SELECT * FROM runs WHERE id=?', id)) });
const rep = (id) => api.runs.multiReport(U, ctx.org, id), add = (id, b) => api.runs.addJudge(U, ctx.org, id, b), adding = (id, f, w) => until(id, f, w);
const doneAdd = (id) => until(id, (d) => !d.judge_add, '추가 끝'), count = (m) => reqs.filter((x) => x.m === m).length;
const norm = (b) => JSON.stringify({ ...b, model: '' });

test('사전 확인은 아무것도 바꾸지 않음 · 후보는 이 실행에 없는 모델만 · 이미 있는 모델은 오류', async () => {
  ctx.src = live({ judge_ids: [ctx.fast] }); await ended(ctx.src); ctx.two = regrade({ judge_ids: [ctx.fast, ctx.slow] }); await ended(ctx.two);
  const b = snapOf(ctx.two), n = reqs.length, p = add(ctx.two, { judge_ids: [ctx.mate] });
  assert.ok(p.ok); assert.deepEqual([p.planned.judge_calls, p.planned.judgments, p.planned.target_calls, p.planned.models], [6, 6, 0, 1]); assert.ok(p.candidates.some((x) => x.id === ctx.mate) && !p.candidates.some((x) => [ctx.fast, ctx.slow].includes(x.id)));
  assert.equal(p.settings.limits.max_judge_calls, 18); assert.equal(add(ctx.two, {}).ok, false); assert.match(add(ctx.two, { judge_ids: [ctx.fast] }).errors[0].message, /이미 이 실행/);
  assert.throws(() => add(ctx.two, { confirm: true }), /선택 필요/); assert.deepEqual(snapOf(ctx.two), b); assert.equal(reqs.length, n);
});
test('추가 중에는 기존 결과 그대로 · 끝나면 3번 모델로 붙고 기존 모델은 다시 부르지 않음 · 요청 본문이 기존 모델과 같음', async () => {
  const id = ctx.two, b = snapOf(id), R0 = rep(id), was = reqs.filter((x) => x.m === 'FAST').slice(-6).map((x) => norm(x.b)).sort(); reqs = []; mode.SLOW = 'ok';
  mode.MATE = 'fail'; const T = api.svc.judgeFor(ctx.org, ctx.mate); assert.ok(T);
  cap = { m: 'MATE', n: 0, max: 2 }; add(id, { judge_ids: [ctx.mate], judge_concurrency: 1, confirm: true });
  await adding(id, (d) => d.judge_add && d.judge_add.calls.done === 2 && d.judge_add.models[0].calling === 1, '진행'); const mid = D(id); assert.equal(mid.run.status, 'completed'); assert.equal(mid.judge_add.models[0].no, 3); assert.deepEqual(rep(id).total, R0.total); assert.deepEqual(snapOf(id), b);
  assert.ok(api.runs.list(U, ctx.org).find((x) => x.id === id).judge_add); assert.throws(() => add(id, { judge_ids: [ctx.mate] }), /진행 중/); assert.throws(() => api.runs.rejudgeErrors(U, ctx.org, id, {}), /채점 모델 추가/); assert.equal(mid.final_check.can, false);
  cap = null; gate.splice(0).forEach((f) => f());
  const d = await doneAdd(id), R = rep(id), a = snapOf(id); assert.deepEqual([count('MATE'), count('FAST'), count('SLOW')], [6, 0, 0]); assert.deepEqual(reqs.map((x) => norm(x.b)).sort(), was);
  assert.equal(R.n, 3); assert.deepEqual(d.judge_models.map((x) => [x.no, x.id]), [[1, ctx.fast], [2, ctx.slow], [3, ctx.mate]]); assert.match(d.judge_models[2].text.added, /^추가\(\d{4}-/); assert.equal(d.judge_models[0].text.added, ''); assert.equal(d.run.judge_adds[0].by, U);
  assert.deepEqual(a.j, b.j); assert.deepEqual(a.v.filter((x) => x.judge_id !== ctx.mate), b.v); for (const k of [`model:${ctx.fast}`, `model:${ctx.slow}`]) assert.deepEqual(R.total[k], R0.total[k]);
  assert.deepEqual([R.total.any_fail.fail, R.total.majority.pass, R.splits.length, R.patterns['2 대 1']], [6, 6, 6, 6]); assert.equal(R.need.left, 6); assert.equal(api.store.get('SELECT COUNT(*) n FROM judge_add_votes').n, 0);
  assert.equal(d.run.counts.judge_calls, JSON.parse(b.r.counts).judge_calls + 6); assert.equal(d.judge_progress.calls.planned, 18);
  const { io } = api, X = require('../xlsx.js'), sh = X.readXlsx(io.download(U, ctx.org, io.createExport(U, ctx.org, { run_ids: [id], format: 'xlsx' }).id).buf).sheets.find((x) => x.name === '채점 모델').rows; assert.equal(sh[0].at(-1), '추가'); assert.equal(sh[1].at(-1), '실행 시작 때'); assert.match(sh[3].at(-1), /^추가\(/);
});
test('단일 실행 → 다중 채점 · 기존 판정은 그 모델의 판정으로 · 맞음 확인은 그때의 통과로 유지 · 설정은 추가한 때 값', async () => {
  mode.MATE = 'fail'; const id = regrade({ judge_ids: [ctx.fast] }); await ended(id); const js = api.store.all('SELECT id FROM judgments WHERE run_id=? ORDER BY rowid', id); api.runs.review(U, ctx.org, js[0].id, { action: 'confirm' }); const b = snapOf(id);
  add(id, { judge_ids: [ctx.mate], confirm: true }); const d = await doneAdd(id); assert.ok(d.multi); assert.deepEqual(snapOf(id).j, b.j); const R = rep(id); assert.equal(R.total[`model:${ctx.fast}`].pass, 6); assert.deepEqual([R.total.any_fail.fail, R.total.majority.tie], [6, 6]);
  const w = api.runs.multiReport(U, ctx.org, id, 'reviewed'); assert.deepEqual([w.total.any_fail.fail, w.total.any_fail.pass, w.total.majority.tie], [5, 1, 5]); assert.equal(w.need.left, 5); assert.equal(api.store.get('SELECT COUNT(*) n FROM reviews WHERE run_id=?', id).n, 1);
  api.svc.saveJudge(U, ctx.org, { key_id: api.store.get('SELECT key_id k FROM judges WHERE id=?', ctx.mate).k, config: { model: 'MATE', active: true, max_tokens: 777 } }, ctx.mate); assert.notEqual(D(id).judge_models[1].max_output, 777);
});
test('모델별 판정 기록이 없는 예전 단일 실행에도 추가', async () => {
  const id = regrade({ judge_ids: [ctx.fast] }); await ended(id); api.store.run('DELETE FROM judge_votes WHERE run_id=?', id); const b = snapOf(id); assert.equal(add(id, { judge_ids: [ctx.mate] }).planned.judge_calls, 6);
  add(id, { judge_ids: [ctx.mate], confirm: true }); await doneAdd(id); const R = rep(id); assert.equal(R.total[`model:${ctx.fast}`].pass, 6); assert.equal(R.total[`model:${ctx.mate}`].fail, 6); assert.deepEqual(snapOf(id).j, b.j);
});
test('한도 초과 → 일시정지 · 기존 결과 그대로 · 다른 키로 이어서 추가하면 남은 것만', async () => {
  const id = regrade({ judge_ids: [ctx.fast] }); await ended(id); const b = snapOf(id); reqs = []; mode.MATE = 'ok';
  after = { m: 'MATE', n: 0, max: 2 }; add(id, { judge_ids: [ctx.mate, ctx.slow], judge_concurrency: 1, confirm: true }); const d = await adding(id, (x) => x.judge_add.status === 'paused', '일시정지');
  assert.equal(d.judge_add.pause.judge_id, ctx.mate); assert.ok(!d.multi); assert.deepEqual(snapOf(id), b); const ok = api.store.all("SELECT judge_id FROM judge_add_votes WHERE run_id=? AND model_verdict<>'error'", id).length; assert.ok(ok >= 4);
  after = null; reqs = []; const p = api.runs.addJudgeResume(U, ctx.org, id, {}); assert.equal(p.planned.judge_calls, 12 - ok); api.runs.addJudgeResume(U, ctx.org, id, { judge_keys: { [ctx.mate]: ctx.k3 }, confirm: true }); const e = await doneAdd(id); assert.equal(reqs.length, 12 - ok); assert.equal(rep(id).n, 3); assert.equal(e.judge_models.find((x) => x.id === ctx.mate).key_name, '키 3'); assert.equal(api.store.get('SELECT COUNT(*) n FROM judge_votes WHERE run_id=?', id).n, 18);
});
test('채점 오류 연속 → 일시정지 · 취소하면 추가 전 그대로 · 다시 추가 가능', async () => {
  const id = regrade({ judge_ids: [ctx.fast, ctx.slow] }); await ended(id); const b = snapOf(id); reqs = []; mode.MATE = 'bad';
  add(id, { judge_ids: [ctx.mate], judge_concurrency: 1, stop_errors: 3, confirm: true }); const d = await adding(id, (x) => x.judge_add.status === 'paused', '일시정지'); assert.equal(d.judge_add.pause.kind, 'judge_errors'); assert.equal(reqs.length, 3);
  api.runs.addJudgeCancel(U, ctx.org, id); const a = snapOf(id); assert.deepEqual([a.j, a.v, a.r.snapshot, a.r.settings, a.r.counts], [b.j, b.v, b.r.snapshot, b.r.settings, b.r.counts]); assert.equal(D(id).run.judge_adds[0].status, 'cancelled');
  mode.MATE = 'ok'; add(id, { judge_ids: [ctx.mate], confirm: true }); await doneAdd(id); assert.equal(rep(id).total[`model:${ctx.mate}`].pass, 6); assert.equal(D(id).judge_progress.retries, 0);
});
test('중지 · 호출 상한 · 서버 재시작 뒤 이어서', async () => {
  const id = regrade({ judge_ids: [ctx.fast] }); await ended(id); reqs = []; hold = true;
  add(id, { judge_ids: [ctx.slow], judge_concurrency: 2, confirm: true }); await adding(id, (d) => d.judge_add.models[0].calling === 2, '호출 중'); api.runs.addJudgeStop(U, ctx.org, id, {}); let d = await adding(id, (x) => x.judge_add.status === 'stopped', '중지'); hold = false; gate.splice(0).forEach((f) => f()); assert.equal(d.judge_add.calls.done, 0);
  api.runs.addJudgeResume(U, ctx.org, id, { limits: { max_judge_calls: 2 }, judge_concurrency: 1, confirm: true }); d = await adding(id, (x) => x.judge_add.status === 'stopped', '상한'); assert.match(d.judge_add.stop.reason, /상한 2회/); assert.equal(d.judge_add.calls.done, 2);
  api.store.run("UPDATE runs SET judge_add=json_set(judge_add,'$.status','running','$.settings.limits.max_judge_calls',100,'$.session_at',?) WHERE id=?", Date.now(), id); api.runner.recover(); await doneAdd(id); assert.equal(rep(id).total[`model:${ctx.slow}`].pass, 6);
});
test('확정된 실행 · 진행 중 실행에는 못 씀', async () => {
  const id = regrade({ judge_ids: [ctx.fast] }); assert.throws(() => add(id, {}), /완료된 실행/); await ended(id); api.runs.finalize(U, ctx.org, id, {}); assert.throws(() => add(id, { judge_ids: [ctx.mate] }), /확정 해제/); assert.match(D(id).judge_add_blocked, /확정 해제/);
  api.runs.unfinalize(U, ctx.org, id, { reason: '모델 추가' }); assert.ok(add(id, { judge_ids: [ctx.mate] }).ok);
});
