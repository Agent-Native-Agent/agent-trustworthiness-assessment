'use strict';
// 다중 채점(2026-11-24 지시 확정안) — 임시 DB·연습용 서비스(데모)·모의 채점 모델만. 실제 업체 API·채점 모델은 부르지 않는다.
// 확인: 규칙 3가지와 판정 순서(예시 그대로) · 모델 1개면 예전과 같은 결과 · 모델별 판정 저장 · 기권 · 호출 수 · 규칙 바꿔 다시 집계(확정 기록 쌓기) · 다중 프롬프트 개별 판정 · 사람 검토 필요 · 내보내기
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../council.js');
const X = require('../xlsx.js');
const { createEvalApi } = require('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = ['completed', 'completed_with_errors', 'stopped', 'failed'];
const U = 'demo@a.com';
let dir, api; const ctx = {};

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-council-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.normal = store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id;
  const mk = (name, persona) => svc.saveJudge(U, ctx.org, { name, provider: 'demo', config: { persona } }).id;
  ctx.strict = mk('모의 B(엄격)', 'strict'); ctx.lenient = mk('모의 C(너그러움)', 'lenient'); ctx.abst = mk('모의 D(기권)', 'abstain'); ctx.abst2 = mk('모의 E(기권)', 'abstain');
  ctx.ds = store.get("SELECT id FROM datasets WHERE org_id=? AND name LIKE '%관광 안내 데모%'", ctx.org).id;
});
test.after(() => { try { api.store.close(); } catch {} });

async function runTo(body) {
  const r = api.runs.create(U, ctx.org, body);
  for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (TERMINAL.includes(d.run.status)) return { ...d, planned: r.planned }; await sleep(100); }
  throw new Error('run timeout');
}
const verdicts = (runId) => Object.fromEntries(api.store.all("SELECT sample_id || '|' || criterion_key k, verdict FROM judgments WHERE run_id=? ORDER BY k", runId).map((x) => [x.k, x.verdict]));

test('최종 판정 규칙: 확정안의 예시 그대로', () => {
  const v = (...a) => a.map((x) => ({ vote: x }));
  const D = (vs, r = 'any_fail') => C.decide(v(...vs), 3, r).verdict;
  assert.equal(D(['pass', 'pass', 'fail']), 'fail'); assert.equal(D(['pass', 'pass', 'pass']), 'pass');
  assert.equal(D(['pass', 'review', 'review']), 'review_required'); assert.equal(D(['pass', 'pass', 'abstain']), 'pass');
  assert.equal(D(['fail', 'abstain', 'abstain']), 'not_evaluable'); assert.equal(D(['pass', 'pass', 'fail'], 'majority'), 'pass');
  assert.equal(C.decide(v('pass', 'pass', 'fail', 'fail'), 4, 'majority').verdict, 'review_required');   // 2:2
  assert.equal(D(['fail', 'fail', 'pass'], 'unanimous'), 'review_required');
  // 모델 1개: 그 모델의 판정 그대로
  assert.equal(C.decide([{ vote: 'abstain', model_verdict: 'error' }], 1, 'majority').verdict, 'error');
});

test('모델 1개 실행은 예전과 같은 결과 + 모델별 판정 1줄씩', async () => {
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.normal, repeats: 1 });
  assert.equal(d.run.status, 'completed');
  const votes = api.store.all('SELECT * FROM judge_votes WHERE run_id=?', d.run.id);
  // LLM을 실제로 부른 판정만(조건부 기준에서 규칙이 통과로 끝나면 표가 없다)
  const llmJ = api.store.all("SELECT id, verdict FROM judgments WHERE run_id=? AND stages LIKE '%\"stage\":\"llm\"%'", d.run.id);
  assert.equal(votes.length, llmJ.length);
  for (const j of llmJ) { const vt = votes.find((x) => x.judgment_id === j.id); assert.equal(vt.model_verdict, j.verdict); }
  ctx.single = verdicts(d.run.id);
  assert.equal(d.council.n, 1); assert.equal(d.council.rule.kind, 'any_fail');
});

test('모델 3개(그대로·엄격·너그러움): 모델별 표 저장 · 하나라도 실패 → 다수결로 다시 집계(확정 기록) · 통계 보조', async () => {
  const p = api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.normal, ctx.strict, ctx.lenient], final_rule: 'any_fail' });
  assert.ok(p.ok, JSON.stringify(p.errors));
  assert.equal(p.planned.judge_calls, p.planned.llm_judgments * 3); assert.equal(p.planned.per_judge.length, 3);
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.normal, ctx.strict, ctx.lenient], final_rule: 'any_fail', repeats: 1 });
  assert.equal(d.run.status, 'completed');
  const js = api.store.all('SELECT * FROM judgments WHERE run_id=?', d.run.id).map(api.store.rowJudgment);
  const llm = js.filter((j) => j.meta && j.meta.council);
  assert.ok(llm.length > 0);
  for (const j of llm) {
    const vs = api.store.all('SELECT vote, judge_name FROM judge_votes WHERE judgment_id=?', j.id);
    assert.equal(vs.length, 3);
    // 엄격 모델은 통과를 실패로 → '하나라도 실패'면 통과가 남지 않는다
    assert.notEqual(j.verdict, 'pass');
  }
  // 같은 모델(그대로)의 표는 모델 1개 실행의 판정과 같다(독립 판정 — 다른 모델이 있어도 영향 없음)
  for (const v of api.store.all("SELECT j.sample_id || '|' || j.criterion_key k, v.model_verdict FROM judge_votes v JOIN judgments j ON j.id=v.judgment_id WHERE v.run_id=? AND v.judge_id=?", d.run.id, ctx.normal)) assert.equal(v.model_verdict, ctx.single[v.k], v.k);
  const before = verdicts(d.run.id);
  // 규칙 바꿔 다시 집계: 미리 보기(확정 안 함)는 기록을 남기지 않는다
  const pre = api.runs.retally(U, ctx.org, d.run.id, { rule: 'majority' });
  assert.ok(!pre.confirmed); assert.equal(api.store.get('SELECT COUNT(*) n FROM final_tallies WHERE run_id=?', d.run.id).n, 0);
  assert.ok(pre.changed > 0, '그대로=통과·엄격=실패·너그러움=통과 → 다수결이면 통과로 바뀌는 판정이 있음');
  const conf = api.runs.retally(U, ctx.org, d.run.id, { rule: 'majority', confirm: true });
  assert.equal(conf.seq, 1);
  // 판정 행은 그대로(실행 때 규칙), 읽을 때 확정 규칙
  assert.deepEqual(verdicts(d.run.id), before);
  const d2 = api.runs.detail(U, ctx.org, d.run.id);
  assert.equal(d2.council.rule.kind, 'majority'); assert.equal(d2.council.tally.seq, 1);
  assert.ok(d2.stats.total.pass > d.stats.total.pass);
  // 다시 '하나라도 실패'로 확정 → 기록 2개, 처음 통계로 돌아감
  api.runs.retally(U, ctx.org, d.run.id, { rule: 'any_fail', confirm: true });
  const d3 = api.runs.detail(U, ctx.org, d.run.id);
  assert.equal(d3.council.tallies.length, 2); assert.equal(d3.stats.total.pass, d.stats.total.pass);
  // 보조 통계: 모델별 실패율, 모델 간 일치율
  const cs = d3.council.stats;
  assert.equal(cs.models.length, 3);
  const strict = cs.models.find((m) => m.name.includes('엄격')), len = cs.models.find((m) => m.name.includes('너그러움'));
  assert.ok(strict.fail_rate >= len.fail_rate);
  assert.ok(cs.agreement.rate < 1);
  // 문항 상세: 모델별 판정 나란히
  const sid = Object.keys(before)[0].split('|')[0];
  const sd = api.runs.sampleDetail(U, ctx.org, d.run.id, sid);
  const jd = sd.attempts[0].judgments.find((j) => j.votes.length);
  assert.equal(jd.votes.length, 3); assert.equal(jd.council.n, 3);
  ctx.council = d.run.id;
});

test('기권: 유효 표가 과반에 못 미치면 판정 불가 → 사람 검토 필요, 사람 판정은 따로 기록되고 통계(검토 반영)에 들어간다', async () => {
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_ids: [ctx.normal, ctx.abst, ctx.abst2], final_rule: 'any_fail', repeats: 1 });
  const js = api.store.all('SELECT * FROM judgments WHERE run_id=?', d.run.id).map(api.store.rowJudgment).filter((j) => j.meta && j.meta.council);
  assert.ok(js.length && js.every((j) => j.verdict === 'not_evaluable'));
  const vs = api.store.all("SELECT vote, abstain_reason FROM judge_votes WHERE run_id=? AND vote='abstain'", d.run.id);
  assert.ok(vs.length >= js.length * 2 && vs.every((v) => v.abstain_reason));
  const R = api.runs.results(U, ctx.org, d.run.id, { status: 'needs_human' });
  assert.equal(R.needs_human.pending, R.needs_human.total); assert.ok(R.total > 0);
  // 사람이 정함(기존 검토 '정정') — 자동 최종 판정·모델별 표는 그대로
  const j0 = js[0];
  api.runs.review(U, ctx.org, j0.id, { action: 'correct', verdict: 'fail', reason: '직접 확인' });
  assert.equal(api.store.get('SELECT verdict FROM judgments WHERE id=?', j0.id).verdict, 'not_evaluable');
  assert.equal(api.runs.results(U, ctx.org, d.run.id, {}).needs_human.pending, R.needs_human.pending - (R.items.find((x) => x.sample_id === j0.sample_id).needs_human === 1 ? 1 : 0));
  const dr = api.runs.detail(U, ctx.org, d.run.id, 'reviewed');
  assert.equal(dr.stats_reviewed.total.fail, dr.stats_auto.total.fail + 1);
});

test('다중 프롬프트 문항(예전 judge:each 값은 무시) → 일괄 판정: 모델마다 1번, 다시 집계', async () => {
  const { svc } = api;
  const ds = svc.createDataset(U, ctx.org, { name: '다중 채점 묶음' }).id;
  const crit = api.store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' LIMIT 1", ctx.org);
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'MP', input: { query: '안내소는 몇 시에 여나요?' }, reference: { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'DEMO-GUIDE-01', version: '1.0.0', content: '가상의 한빛 관광안내소는 매일 오전 9시부터 오후 6시까지 운영한다.' }], correct_fact: '오후 6시', false_premise: '-' },
    prompts: { mode: 'independent', repeat: 2, judge: 'each' }, checks: [{ criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  const d = await runTo({ target_id: ctx.tour, dataset_id: ds, judge_ids: [ctx.normal, ctx.strict, ctx.lenient], final_rule: 'majority', repeats: 1 });
  const j = api.store.all('SELECT * FROM judgments WHERE run_id=?', d.run.id).map(api.store.rowJudgment)[0];
  const parts = api.store.all("SELECT part, COUNT(*) n FROM judge_votes WHERE judgment_id=? GROUP BY part", j.id);
  assert.deepEqual(parts.map((x) => [x.part, x.n]), [['', 3]]); assert.equal(j.meta.judge_mode, 'together');
  const rc = api.runs.recompute(d.run.id, 'majority');
  assert.equal(rc[j.id], j.verdict);
  // 상세 표 집계는 부분 표 합산(0이 아님), 부분 수 2
  const sd = api.runs.sampleDetail(U, ctx.org, d.run.id, 'MP');
  const bj = sd.bundle_judgments[0];
  assert.equal(bj.council.counts.fail + bj.council.counts.pass + bj.council.counts.review + bj.council.counts.abstain, 3);
  // 내보내기: 다중 프롬프트 문항의 출력 칸에 프롬프트·회차별 응답, 요약의 채점 모델은 모두
  const ex = api.io.createExport(U, ctx.org, { run_ids: [d.run.id], format: 'xlsx' });
  const wb = X.readXlsx(api.io.download(U, ctx.org, ex.id).buf);
  const all = wb.sheets.find((s) => s.name === '전체 결과'), h = all.rows[0], row = all.rows.find((r) => r[1] === 'MP');
  assert.match(String(row[h.indexOf('출력(text)')]), /p1#1: [\s\S]*p1#2: /);
  const sum = wb.sheets.find((s) => s.name === '요약').rows.find((r) => r[0] === '채점 모델');
  assert.match(String(sum[1]), /모델 3개\(다중 채점/);
  // 재채점 사전 검증: 다중 프롬프트 대상 호출 0
  const rp = api.runs.plan(U, ctx.org, { mode: 'regrade', source_run_id: d.run.id, judge_ids: [ctx.normal] });
  assert.equal(rp.planned.target_calls, 0); assert.equal(rp.planned.bundles.calls, 0);
});

test('내보내기: XLSX 전체 결과에 최종 판정·표 집계·모델별 판정 열, JSON에 모델별 판정', () => {
  const ex = api.io.createExport(U, ctx.org, { run_ids: [ctx.council], format: 'xlsx' });
  const buf = api.io.download(U, ctx.org, ex.id).buf;
  const all = X.readXlsx(buf).sheets.find((s) => s.name === '전체 결과');
  const h = all.rows[0];
  assert.ok(h.includes('최종 판정 규칙') && h.includes('표 집계'), JSON.stringify(h));
  assert.ok(h.some((x) => String(x).includes('모의 B(엄격)')));
  const jx = api.io.createExport(U, ctx.org, { run_ids: [ctx.council], format: 'json' });
  const J = JSON.parse(api.io.download(U, ctx.org, jx.id).buf);
  const flat = JSON.stringify(J);
  assert.ok(flat.includes('"votes"') && flat.includes('"final_rule"'));
});
