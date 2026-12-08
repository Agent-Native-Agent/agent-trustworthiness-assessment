'use strict';
// 기준별 채점 프롬프트·응답 형식 설명·개정 폼·발행 때 문항 옮기기(2026-11-24 지시) — 임시 DB·연습용 서비스(데모)·모의 채점 모델만
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const I = require('../instructions.js');
const { createEvalApi } = require('../index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const U = 'demo@a.com';
let api; const ctx = {};
const md = { language: 'ko', source: 't', tags: [] };
test.before(() => {
  api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-cp-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.judge = store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id;
  const base = store.rowCrit(store.get("SELECT * FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' LIMIT 1", ctx.org));
  ctx.base = base;
  // 기준 전용 지침 + 작성자를 가진 새 기준(초안 → 발행)
  const body = { ...Object.fromEntries(Object.entries(base).filter(([k]) => ['name', 'purpose', 'category', 'method', 'pass_condition', 'fail_condition', 'review_condition', 'required_reference', 'parameters_schema', 'llm_rubric', 'provenance'].includes(k))),
    id: 'CP-1', version: '1.0.0', owner: '작성자2', judge_instr_single: 'How to judge:\n1. 기준 전용 줄(시험).', judge_instr_bundle: '' };
  ctx.row = svc.saveCriterion(U, ctx.org, body).row;
  svc.publishCriterion(U, ctx.org, ctx.row, { acknowledge_warnings: true });
  ctx.ds = svc.createDataset(U, ctx.org, { name: '기준 프롬프트' }).id;
  const ref = { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' };
  ctx.one = svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'ONE', input: { query: '안내소는 몇 시에 닫나요?' }, reference: ref, checks: [{ criterion_id: 'CP-1', criterion_version: '1.0.0', parameters: {} }], metadata: md }).row;
  ctx.multi = svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'MULTI', input: { query: '안내소는 몇 시에 닫나요?' }, reference: ref, prompts: { repeat: 2 }, checks: [{ criterion_id: 'CP-1', criterion_version: '1.0.0', parameters: {} }], metadata: md }).row;
  svc.saveResponseFormat(U, ctx.org, { response_format: 'text = 서비스 답변. structured.intent: answer = 답함.' });
});
test.after(() => { try { api.store.close(); } catch {} });
async function runTo(body) { const r = api.runs.create(U, ctx.org, body); for (let i = 0; i < 200; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (['completed', 'completed_with_errors'].includes(d.run.status)) return d; await sleep(100); } throw new Error('timeout'); }

test('실행: 기준 전용 지침(일반 문항)과 응답 형식 설명 블록, 판정 기록에 기준 전용 지침 이름', async () => {
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge });
  ctx.run = d.run.id;
  const js = api.store.all('SELECT * FROM judgments WHERE run_id=?', d.run.id).map(api.store.rowJudgment);
  const one = js.find((j) => j.sample_id === 'ONE'), multi = js.find((j) => j.sample_id === 'MULTI');
  assert.equal(one.meta.judge.instruction_version, '기준 CP-1@1.0.0 전용(일반 문항)');
  assert.equal(one.meta.judge.instruction_hash, I.hashOf(I.compose('single', 'How to judge:\n1. 기준 전용 줄(시험).')));
  assert.equal(multi.meta.judge.instruction_version, I.defaultOf('bundle').version);   // 다중 프롬프트 전용은 비워 둠 → 서비스 공통
  const snap = JSON.parse(api.store.get('SELECT snapshot FROM runs WHERE id=?', d.run.id).snapshot);
  assert.match(snap.response_format, /structured.intent/);
});

test('기준 상세 채점 프롬프트: 조각(잠금·기준·응답 형식·기준 블록), 편집 중 값 반영, 호출 없음', () => {
  const p = api.svc.criterionPrompt(U, ctx.org, ctx.row, { kind: 'single', sample_row: ctx.one });
  assert.ok(p.parts.system.some((x) => x.k === 'criterion' && /기준 전용 줄/.test(x.t)));
  assert.ok(p.parts.user.some((x) => x.k === 'guide' && /<response_format>/.test(x.t)));
  assert.ok(p.parts.user.some((x) => x.k === 'criterion' && /<criterion>/.test(x.t)));
  assert.equal(p.parts.system.map((x) => x.t).join(''), p.system); assert.equal(p.parts.user.map((x) => x.t).join(''), p.user);
  assert.match(p.source, /저장된 응답/);
  const d = api.svc.criterionPrompt(U, ctx.org, ctx.row, { kind: 'bundle', sample_row: ctx.multi, draft: { judge_instr_bundle: 'How to judge:\n1. 편집 중 다중.', llm_rubric: '편집 중 지침' } });
  assert.ok(d.parts.system.some((x) => x.k === 'criterion' && /편집 중 다중/.test(x.t))); assert.match(d.user, /편집 중 지침/); assert.match(d.user, /<outputs>/);
  assert.throws(() => api.svc.criterionPrompt(U, ctx.org, ctx.row, { kind: 'single', sample_row: ctx.multi }), /일반 문항/);
  const ss = api.svc.criterionSamples(U, ctx.org, ctx.row);
  assert.deepEqual(ss.map((x) => [x.id, x.bundle, x.stored]).sort(), [['MULTI', true, true], ['ONE', false, true]]);
});

test('연결 문항으로 시험 판정: 다중 프롬프트 문항은 응답 묶음 + 다중 프롬프트 지침(모의 채점 1회)', async () => {
  const r = await api.svc.trialJudge(U, ctx.org, ctx.row, { sample_row: ctx.multi, judge_id: ctx.judge });
  assert.equal(r.kind, 'bundle'); assert.ok(['pass', 'fail', 'review_required', 'not_evaluable'].includes(r.verdict), JSON.stringify(r));
  assert.equal(r.outputs.length, 2);
  const s = await api.svc.trialJudge(U, ctx.org, ctx.row, { sample_row: ctx.one, judge_id: ctx.judge });
  assert.equal(s.kind, 'single'); assert.equal(s.instruction.criterion_override, true);
});

test('개정 폼: 채우기만(만들지 않음), 저장 때 작성자·변경 사유 필수 · 예전 버전 작성자는 원작성자 문구에서', () => {
  const n0 = api.store.get('SELECT COUNT(*) n FROM criteria').n;
  const pf = api.svc.derivePrefill(U, ctx.org, ctx.row, { mode: 'revise' });
  assert.equal(pf.criterion.version, '1.1.0'); assert.equal(pf.criterion.owner, '작성자2');
  assert.equal(api.store.get('SELECT COUNT(*) n FROM criteria').n, n0);
  const body = { ...pf.criterion, llm_rubric: '새 지침', derive_from: ctx.row, derive_mode: 'revise' };
  assert.throws(() => api.svc.saveCriterion(U, ctx.org, { ...body, owner: '' }), /작성자/);
  assert.throws(() => api.svc.saveCriterion(U, ctx.org, { ...body, change_reason: '' }), /변경 사유/);
  ctx.v11 = api.svc.saveCriterion(U, ctx.org, { ...body, change_reason: '지침 쉬운 말로' }).row;
  assert.equal(api.store.get('SELECT origin FROM criteria WHERE id=?', ctx.v11).origin, 'revision');
  assert.deepEqual(I.ownerOf({ llm_rubric: '원작성자(작성자3) 기준을 옮긴 초안이다.' }), { owner: '작성자3', inferred: true });
  const l = api.svc.listCriteria(U, ctx.org).find((x) => x._row === ctx.row); assert.equal(l.owner_display, '작성자2');
});

test('발행 때 연결 문항 옮기기: 문항은 새 버전, 과거 실행 그대로 · 일괄 발행', () => {
  const info = api.svc.publishInfo(U, ctx.org, ctx.v11);
  assert.equal(info.move.samples, 2); assert.deepEqual(info.move.from_versions, { '1.0.0': 2 });
  const r = api.svc.bulkPublish(U, ctx.org, { rows: [ctx.v11], move_samples: true, acknowledge_warnings: true });
  assert.equal(r.published, 1); assert.equal(r.moved, 2);
  const s = api.store.rowSample(api.store.get('SELECT * FROM samples WHERE id=?', ctx.one));
  assert.deepEqual(s.checks.map((c) => c.criterion_version), ['1.1.0']); assert.equal(s.version, 2);
  assert.equal(api.store.get('SELECT COUNT(*) n FROM sample_history WHERE sample_row=?', ctx.one).n, 2);
  const old = api.store.all('SELECT criterion_key FROM judgments WHERE run_id=?', ctx.run).map((x) => x.criterion_key);
  assert.ok(old.every((k) => k === 'CP-1@1.0.0'));
});
