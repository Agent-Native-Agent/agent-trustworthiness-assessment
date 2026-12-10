'use strict';
// 다중 채점 결과를 집계 방식별로(2026-12-08 지시) — 임시 DB·연습용 서비스(데모)·모의 채점 모델만.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const M = require('../multi.js'), C = require('../council.js'), X = require('../xlsx.js');
const { createEvalApi } = require('../index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const U = 'demo@a.com', END = ['completed', 'completed_with_errors', 'stopped', 'failed'];
let api; const ctx = {};
const run = async (body) => { const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, repeats: 1, ...body }); for (let i = 0; i < 600; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (END.includes(d.run.status)) return d; await sleep(100); } throw new Error('run timeout'); };
const xl = (body) => X.readXlsx(api.io.download(U, ctx.org, api.io.createExport(U, ctx.org, { format: 'xlsx', ...body }).id).buf).sheets;
const js = (body) => JSON.parse(api.io.download(U, ctx.org, api.io.createExport(U, ctx.org, { format: 'json', ...body }).id).buf);
test.before(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-multi-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error() {}, info() {}, warn() {} } });
  ctx.org = api.svc.seedDemo(U).org_id;
  ctx.tour = api.store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.ds = api.store.get("SELECT id FROM datasets WHERE org_id=? AND name LIKE '%관광 안내 데모%'", ctx.org).id;
  const mk = (name, persona) => api.svc.saveJudge(U, ctx.org, { name, provider: 'demo', config: { persona } }).id;
  ctx.a = api.store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id; ctx.s = mk('엄격 1', 'strict'); ctx.s2 = mk('엄격 2', 'strict'); ctx.l = mk('너그러움', 'lenient'); ctx.x = mk('기권', 'abstain');
});
test.after(() => { try { api.store.close(); } catch {} });

const ids = (n) => Array.from({ length: n }, (_, i) => `m${i}`);
const V = (...a) => M.view(a.map((vote, i) => ({ judge_id: `m${i}`, part: '', vote })), a.length, ids(a.length));
test('정의: 홀수·짝수 모델, 동률, 검토 필요, 판정 불가', () => {
  const t = (vs, any, maj, una, pattern, need) => { const x = V(...vs); assert.deepEqual([x.methods.any_fail, x.methods.majority, x.methods.unanimous, x.pattern, x.need], [any, maj, una, pattern, need], vs.join()); };
  const R = 'review_required', N = 'not_evaluable';
  t(['fail', 'fail', 'pass', 'pass'], 'fail', 'tie', R, '2 대 2', true);
  t(['fail', 'pass', 'pass', 'pass'], 'fail', 'pass', 'pass', '3 대 1', true);
  t(['fail', 'pass'], 'fail', 'tie', R, '1 대 1', true);
  t(['fail', 'pass', 'review'], 'fail', 'tie', R, '1 대 1 대 1', true);
  t(['pass', 'pass', 'review', 'review'], R, 'tie', R, '2 대 2', true);
  t(['review', 'review', 'pass'], R, R, R, '2 대 1', true);
  t(['review', 'review', 'review'], R, R, R, '', true);
  t(['fail', 'fail', 'fail'], 'fail', 'fail', 'fail', '', false);
  t(['pass', 'pass', 'abstain'], 'pass', 'pass', 'pass', '', false);
  t(['fail', 'abstain', 'abstain'], N, N, N, '', true);
  t(['fail', 'pass', 'abstain'], 'fail', 'tie', R, '1 대 1', true);
  t(['fail', 'abstain'], N, N, N, '', true);
});
test('동률을 따로 센 것 말고는 council.decide와 모든 조합에서 같음(모델 2~5개)', () => {
  const K = ['fail', 'pass', 'review', 'abstain'];
  for (let n = 2; n <= 5; n++) for (let i = 0; i < 4 ** n; i++) { const vs = Array.from({ length: n }, (_, k) => K[Math.floor(i / 4 ** k) % 4]), x = V(...vs);
    for (const k of M.METHODS) { const d = C.decide(vs.map((vote) => ({ vote })), n, k).verdict; assert.equal(x.methods[k] === 'tie' ? 'review_required' : x.methods[k], d, `${vs} ${k}`); if (k !== 'majority') assert.notEqual(x.methods[k], 'tie'); } }
});
test('예전 개별 판정(프롬프트·회차별 표): 부분마다 정하고 하나라도 실패면 실패', () => {
  const p = (part, ...a) => a.map((vote, i) => ({ judge_id: `m${i}`, part, vote }));
  const x = M.view([...p('p1#1', 'pass', 'pass', 'pass'), ...p('p1#2', 'fail', 'pass', 'pass')], 3, ids(3), [{ stage: 'part', prompt_id: 'p1', rep: 1 }, { stage: 'part', prompt_id: 'p1', rep: 2 }]);
  assert.deepEqual([x.methods.any_fail, x.methods.majority, x.methods.unanimous, x.models.m0, x.models.m1], ['fail', 'pass', 'pass', 'fail', 'pass']);
});

test('시작: final_rule은 오류 없이 받고 쓰지 않음 · 저장: 단일 최종 판정 없음 · 4개 모델 동률', async () => {
  const judge_ids = [ctx.a, ctx.s, ctx.s2, ctx.l];
  const p = api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids, final_rule: '없는 규칙' }); assert.ok(p.ok, JSON.stringify(p.errors)); assert.equal(p.planned.final_rule, undefined);
  const d = ctx.d = await run({ judge_ids, final_rule: 'unanimous' }), row = api.store.get('SELECT * FROM runs WHERE id=?', d.run.id);
  assert.equal(JSON.parse(row.snapshot).final_rule, undefined); assert.equal(JSON.parse(row.settings).final_rule, undefined);
  const all = api.store.all("SELECT j.id, j.verdict, (SELECT COUNT(*) FROM judge_votes v WHERE v.judgment_id=j.id) n FROM judgments j WHERE run_id=?", d.run.id);
  assert.ok(all.some((x) => x.n === 4) && all.every((x) => (x.n ? x.verdict === 'multi' : x.verdict !== 'multi')));
  assert.equal(d.run.counts.verdicts, undefined); assert.equal(d.map_stats, null); assert.equal(d.stats.total.pass_rate, null); assert.ok(d.multi.methods.majority);
  const R = ctx.R = api.runs.multiReport(U, ctx.org, d.run.id);
  assert.deepEqual(R.rows.map((x) => x.kind), ['method', 'method', 'method', 'model', 'model', 'model', 'model']);
  assert.ok(R.total.majority.tie > 0 && R.patterns['2 대 2'] === R.total.majority.tie); assert.equal(R.total.any_fail.tie, 0);
  for (const s of Object.values(R.total)) { assert.equal(s.fail + s.pass + s.review + s.none + s.tie, R.judgments); assert.equal(s.fail_rate, s.fail + s.pass ? s.fail / (s.fail + s.pass) : null); }
  for (const k of Object.keys(R.total)) for (const f of ['fail', 'pass', 'tie']) assert.equal(R.criteria.reduce((n, c) => n + c.stats[k][f], 0), R.total[k][f]);
  assert.equal(R.compare.pairs.length, 6); assert.equal(R.compare.pairs.find((x) => x.a === ctx.s && x.b === ctx.s2).rate, 1);
  assert.ok(api.runs.list(U, ctx.org).find((x) => x.id === d.run.id).multi.methods.any_fail.fail === R.total.any_fail.fail);
});
test('모델 단독 줄 = 그 모델 하나로 실행한 결과', async () => {
  const d = ctx.one = await run({ judge_id: ctx.a }), t = ctx.R.total[`model:${ctx.a}`];
  assert.deepEqual([t.fail, t.pass, t.review, t.none], [d.stats.total.fail, d.stats.total.pass, d.stats.total.review_required, d.stats.total.not_evaluable + d.stats.total.error]);
  assert.equal(d.multi, undefined); assert.ok(d.run.counts.verdicts); assert.throws(() => api.runs.multiReport(U, ctx.org, d.run.id), /채점 모델 1개/);
});
test('목록 거르기: 집계 방식=판정 · 갈림 · 사람 판정 필요', () => {
  const id = ctx.d.run.id, Q = (q) => new Set(api.runs.results(U, ctx.org, id, { size: 500, ...q }).items.map((x) => x.sample_id)), S = (f) => new Set(ctx.R.splits.filter(f).map((x) => x.sample_id));
  assert.deepEqual(Q({ verdict: 'majority=tie' }), S((x) => x.methods.majority === 'tie')); assert.deepEqual(Q({ verdict: 'split' }), S(() => true));
  assert.ok(Q({ verdict: `model:${ctx.s}=fail` }).size > 0); assert.equal(Q({ verdict: 'model:none=fail' }).size, 0);
});
test('사람 판정: 집계 방식에 반영, 모델별 줄은 그대로 · 갈린 판정은 맞음 확인 불가', () => {
  const x = ctx.R.splits.find((y) => y.methods.majority === 'tie'), id = ctx.d.run.id;
  assert.throws(() => api.runs.review(U, ctx.org, x.judgment_id, { action: 'confirm' }), /집계 방식마다 결과가 달라/);
  api.runs.review(U, ctx.org, x.judgment_id, { action: 'correct', verdict: 'pass', reason: '직접 확인' });
  const a = api.runs.multiReport(U, ctx.org, id), r = api.runs.multiReport(U, ctx.org, id, 'reviewed');
  assert.deepEqual(a.total, ctx.R.total); assert.equal(r.total.majority.tie, a.total.majority.tie - 1); assert.equal(r.total.any_fail.fail, a.total.any_fail.fail - 1);
  assert.deepEqual(r.total[`model:${ctx.s}`], a.total[`model:${ctx.s}`]); assert.equal(r.need.left, ctx.R.need.left - 1);
});
test('내보내기: 다중은 모델별·집계 방식별 열과 채점 모델 시트, 하나만 고르면 단일 모양, 단일은 기존 열 그대로', () => {
  const id = ctx.d.run.id, w = xl({ run_ids: [id] }), h = w.find((s) => s.name === '전체 결과').rows;
  assert.deepEqual(w.map((s) => s.name), ['요약', '채점 모델', '집계 방식별 결과', '채점 모델 비교', '갈린 판정', '실패 사례', '전체 결과', '기준 정의', '실행 설정']);
  assert.deepEqual(h[0].slice(5, 8), ['엄격 판정', '다수결', '만장일치']); assert.equal(h[0].filter((x) => /^모델 \d .*· (판정|사유)$/.test(x)).length, 8); assert.equal(h.length - 1, ctx.R.judgments);
  assert.equal(h.filter((x) => x[6] === '동률').length, ctx.R.total.majority.tie);
  const ms = w.find((s) => s.name === '채점 모델').rows; assert.deepEqual(ms.slice(1).map((x) => x[1]), ['모델 1', '모델 2', '모델 3', '모델 4']); assert.equal(ms[2][14], ctx.s);
  const one = xl({ run_ids: [id], method: 'majority' }), o = one.find((s) => s.name === '전체 결과').rows;
  assert.ok(!one.some((s) => ['집계 방식별 결과', '갈린 판정'].includes(s.name))); assert.ok(o[0].includes('집계 방식') && !o[0].some((x) => /^모델 \d/.test(x))); assert.equal(o.filter((x) => x[5] === '동률').length, ctx.R.total.majority.tie);
  const j = js({ run_ids: [id] }); assert.ok(j.runs[0].by_method.total.majority && j.runs[0].judge_models.length === 4); const j1 = js({ run_ids: [id], method: 'unanimous' }); assert.equal(j1.runs[0].method.key, 'unanimous'); assert.ok(!JSON.stringify(j1).includes('"votes":[{'));
  assert.throws(() => api.io.createExport(U, ctx.org, { run_ids: [id], format: 'json', method: 'x' }), /집계 방식/);
  for (const method of [undefined, 'majority']) assert.ok(api.io.download(U, ctx.org, api.io.createExport(U, ctx.org, { run_ids: [id], format: 'pdf', method }).id).buf.length > 1000);
  const s = xl({ run_ids: [ctx.one.run.id] }); assert.equal(s.at(-1).name, '채점 모델'); assert.deepEqual(s.find((x) => x.name === '전체 결과').rows[0].slice(5, 7).length, 2); assert.ok(s.find((x) => x.name === '전체 결과').rows[0].includes('최종 판정 규칙'));
});
test('채점 모델 정보는 실행을 만든 때의 설정 — 나중에 설정을 바꿔도 그대로', () => {
  const f = () => JSON.stringify(api.runs.detail(U, ctx.org, ctx.d.run.id).judge_models), b = f();
  api.svc.saveJudge(U, ctx.org, { id: ctx.s, name: '이름 바꿈', provider: 'demo', config: { persona: 'lenient' } }); assert.equal(f(), b); assert.ok(!b.includes('이름 바꿈'));
  const key = { id: 'k', provider: 'openai_compatible', name: 'GLM · 키 1', key_name: '키 1', config: { base_url: 'https://h.example/v1', model: 'glm', temperature: 0, max_tokens: 900, extra_body: { reasoning_effort: 'low' } } };
  const [x] = M.judgeInfo({ judge: key, instruction: { version: 'i-1' } }, {}, [{ judge_id: 'k', model: 'glm-other', answered: 3, n: 3, instruction_version: 'i-1' }]);
  assert.deepEqual([x.name, x.effort, x.temperature, x.max_output, x.timeout_ms, x.json, x.actual[0].differs], ['GLM', 'low', 0, 900, 120000, 'response_format.json_object', true]);
});
test('예전 다중 채점 실행: 저장된 값은 그대로 두고 모델별 판정에서 계산 · 예전 집계 기록은 보기만', () => {
  const id = ctx.d.run.id, st = api.store, snap = JSON.parse(st.get('SELECT snapshot FROM runs WHERE id=?', id).snapshot);
  const before = api.runs.multiReport(U, ctx.org, id).total;
  st.run('UPDATE runs SET snapshot=? WHERE id=?', JSON.stringify({ ...snap, final_rule: 'any_fail' }), id); st.run("UPDATE judgments SET verdict='fail', reason='예전 사유' WHERE run_id=? AND verdict='multi'", id);
  const rows = () => JSON.stringify(st.all('SELECT * FROM judgments WHERE run_id=? ORDER BY id', id)), r0 = rows();
  assert.deepEqual(api.runs.multiReport(U, ctx.org, id).total, before);
  const sd = api.runs.sampleDetail(U, ctx.org, id, ctx.R.splits[0].sample_id), j = sd.attempts.flatMap((a) => a.judgments).find((y) => y.multi); assert.equal(j.verdict, 'multi'); assert.equal(j.recorded.verdict, 'fail'); assert.equal(j.recorded.reason, '예전 사유');
  xl({ run_ids: [id] }); assert.equal(rows(), r0);
});
test('확정 = 모델별 판정 기록 확정: 사람 판정이 남아도 가능, 확정 뒤 검토·다시 채점 막힘, 해제 가능', () => {
  const id = ctx.d.run.id, x = ctx.R.splits.at(-1), fc = api.runs.detail(U, ctx.org, id).final_check; assert.ok(fc.multi && fc.can && fc.human_left > 0);
  const f = api.runs.finalize(U, ctx.org, id, {}).final; assert.equal(f.kind, 'model_verdicts'); assert.equal(f.votes, fc.votes); assert.ok(f.votes_hash && f.methods.majority && f.rule === undefined);
  assert.throws(() => api.runs.review(U, ctx.org, x.judgment_id, { action: 'hold', reason: 'x' })); assert.throws(() => api.runs.rejudgeErrors(U, ctx.org, id, {}), /확정/);
  assert.ok(api.svc.listDatasets(U, ctx.org).find((d) => d.id === ctx.ds).final_run.methods.any_fail);
  api.runs.unfinalize(U, ctx.org, id, { reason: '다시 봄' }); const d = api.runs.detail(U, ctx.org, id); assert.ok(!d.run.final && d.run.final_history.length === 2);
});
test('실행 비교: 집계 방식마다 · 재실행은 고른 모델 모두', async () => {
  const c = api.runs.compare(U, ctx.org, ctx.one.run.id, ctx.d.run.id, 'auto', 'majority'); assert.equal(c.method, 'majority'); assert.equal(c.methods.length, 3);
  assert.equal(api.runs.compare(U, ctx.org, ctx.one.run.id, ctx.one.run.id).methods, undefined);
  const r = api.runs.rerun(U, ctx.org, ctx.d.run.id); assert.equal(JSON.parse(api.store.get('SELECT snapshot FROM runs WHERE id=?', r.run.id).snapshot).judges.length, 4);
  for (let i = 0; i < 600 && !END.includes(api.runs.detail(U, ctx.org, r.run.id).run.status); i++) await sleep(100);
});
