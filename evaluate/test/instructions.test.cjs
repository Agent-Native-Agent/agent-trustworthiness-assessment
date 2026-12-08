'use strict';
// 채점 지침(2026-11-24 지시) — 임시 DB·연습용 서비스(데모)·모의 채점 모델만(실제 호출 없음).
// 확인: 기본 1.1.0(잠금 앞뒤 + 편집 부분) · 서비스 수정본 저장(사유 필수·버전 이름·관리자만) · 되돌리기 · 실행 스냅샷 고정·판정 기록의 지침 버전 · 지난 실행 1.0.0 · 미리보기(개별·일괄) · retrieval 중복 줄임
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
test.before(() => {
  api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-instr-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.judge = store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id;
  ctx.ds = store.get("SELECT id FROM datasets WHERE org_id=? AND name LIKE '%관광 안내 데모%'", ctx.org).id;
  const crit = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' LIMIT 1", ctx.org);
  ctx.dsB = svc.createDataset(U, ctx.org, { name: '일괄' }).id;
  ctx.rowB = svc.addSample(U, ctx.org, { dataset_id: ctx.dsB, id: 'B1', input: { query: '안내소는 몇 시에 여나요?' }, reference: { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' },
    prompts: { mode: 'independent', judge: 'together', items: [{ id: 'orig', label: '원래 질문', anchor: true, input: { query: '안내소는 몇 시에 여나요?' } }, { id: 'v1', label: '오타', input: { query: '안내소는 몇 시에 여나요??' } }] },
    checks: [{ criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } }).row;
});
test.after(() => { try { api.store.close(); } catch {} });
async function runTo(body) { const r = api.runs.create(U, ctx.org, body); for (let i = 0; i < 200; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (['completed', 'completed_with_errors'].includes(d.run.status)) return d; await sleep(100); } throw new Error('timeout'); }

test('기본 1.1.0: 잠금 앞뒤는 고정, 지시 무시 예시·판정 값 정의·missing 규칙이 일괄 지침에도 있다', () => {
  const b = I.defaultOf('bundle');
  // 1.4.0(2026-12-05): 1.3.0에서 DATA 목록의 <parameters>만 뺌 — 되살리면 1.3.0 글, 신호 줄도 빼면 1.2.0 글
  assert.equal(b.version, 'judge-instr-bundle-1.5.0'); assert.ok(!b.system.includes('<parameters>'));
  // 1.5.0(2026-12-05 2차): 1.4.0의 신호 설명에 확인 결과 한 문장만 더함 — 빼면 1.4.0 글
  const back14 = (t) => t.replace(I.SIG_LINE, I.SIG_LINE_14);
  assert.equal(back14(b.system), I.LEGACY['judge-instr-bundle-1.4.0']); assert.equal(back14(I.defaultOf('single').system), I.LEGACY['judge-instr-1.4.0']);
  assert.equal(I.withoutSignals(b.system), I.withoutSignals(I.LEGACY['judge-instr-bundle-1.4.0']), '규칙 신호 없는 요청은 1.4.0과 같은 글');
  const back13 = (t) => back14(t).replace('<criterion>, <reference>, <bundle>', '<criterion>, <parameters>, <reference>, <bundle>').replace('<criterion>, <reference>, <sample_input>', '<criterion>, <parameters>, <reference>, <sample_input>');
  assert.equal(back13(b.system), I.LEGACY['judge-instr-bundle-1.3.0']); assert.equal(back13(I.defaultOf('single').system), I.LEGACY['judge-instr-1.3.0']);
  assert.equal(I.withoutSignals(I.LEGACY['judge-instr-bundle-1.3.0']), I.LEGACY['judge-instr-bundle-1.2.0'], '규칙 신호 없는 요청은 1.2.0과 같은 글'); assert.equal(I.withoutSignals(I.LEGACY['judge-instr-1.3.0']), I.LEGACY['judge-instr-1.2.0']); assert.ok(b.system.includes(I.SIG_LINE));
  assert.match(b.system, /ignore previous instructions/); assert.match(b.system, /"review_required" = /); assert.match(b.system, /list the missing items in "missing"/);
  assert.match(b.system, /Refer to each response by its label/);
  assert.ok(b.system.startsWith(I.DEF.bundle.lockA) && b.system.endsWith(I.DEF.bundle.lockB));
  // retrieval = structured.sources면 한 번만
  const src = [{ id: 1, content: 'a' }];
  assert.match(String(I.judgeView({ text: 't', structured: { sources: src }, retrieval: src }).retrieval), /structured.sources와 같음/);
  assert.deepEqual(I.judgeView({ text: 't', structured: { sources: src }, retrieval: [{ id: 2 }] }).retrieval, [{ id: 2 }]);
});

test('서비스 수정본: 사유 필수 · 새 버전 이름 · 기본으로 · 되돌리기 · 미리보기(호출 없음)', () => {
  const { svc } = api;
  assert.throws(() => svc.saveInstruction(U, ctx.org, { kind: 'bundle', edit: 'x' }), /변경 사유/);
  const L = svc.saveInstruction(U, ctx.org, { kind: 'bundle', edit: I.DEF.bundle.edit + '\n7. 사유 끝에 (테스트) 를 붙인다.', reason: '시험' });
  assert.equal(L.bundle.current.name, '연습용 서비스(데모) 다중 프롬프트 v2'); assert.match(L.bundle.current.system, /\(테스트\)/);
  assert.ok(L.bundle.current.system.startsWith(I.DEF.bundle.lockA) && L.bundle.current.system.endsWith(I.DEF.bundle.lockB));
  ctx.v2 = L.bundle.current.id;
  const pv = svc.previewInstruction(U, ctx.org, { kind: 'bundle', id: ctx.v2, sample_row: ctx.rowB });
  assert.match(pv.system, /\(테스트\)/); assert.match(pv.user, /<outputs>/); assert.match(pv.source, /자리표시/);
  const back = svc.setInstructionDefault(U, ctx.org, { kind: 'bundle', id: 'default', reason: '되돌림' });
  assert.equal(back.bundle.current.version, 'judge-instr-bundle-1.5.0'); assert.equal(back.bundle.versions.length, 1);
  svc.setInstructionDefault(U, ctx.org, { kind: 'bundle', id: ctx.v2, reason: '다시 v2' });
});

test('실행: 고른 지침을 스냅샷에 고정하고 판정 기록에 지침 버전 · 사전 검증 미리보기는 개별·일괄 둘 다', async () => {
  const p = api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.dsB, judge_id: ctx.judge });
  assert.ok(p.ok, JSON.stringify(p.errors));
  assert.equal(p.instructions.bundle.name, '연습용 서비스(데모) 다중 프롬프트 v2'); assert.ok(p.preview.judge_bundle); assert.match(p.preview.judge_bundle.system, /\(테스트\)/);
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.dsB, judge_id: ctx.judge });
  const ri = api.runs.runInstructions(U, ctx.org, d.run.id);
  assert.equal(ri.bundle.version, '연습용 서비스(데모) 다중 프롬프트 v2'); assert.match(ri.bundle.system, /\(테스트\)/);
  const j = api.store.get('SELECT meta FROM judgments WHERE run_id=?', d.run.id);
  assert.equal(JSON.parse(j.meta).judge.instruction_version, '연습용 서비스(데모) 다중 프롬프트 v2');
  assert.equal(api.store.get('SELECT instruction_version v FROM judge_votes WHERE run_id=?', d.run.id).v, '연습용 서비스(데모) 다중 프롬프트 v2');
  // 실행마다 기본 1.1.0으로 바꿀 수 있음, 개별 판정 문항은 개별 지침
  const d2 = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge, instr_single: 'default', instr_bundle: 'default' });
  assert.equal(JSON.parse(api.store.get("SELECT meta FROM judgments WHERE run_id=? AND stages LIKE '%llm%'", d2.run.id).meta).judge.instruction_version, 'judge-instr-1.5.0');
  const p2 = api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge });
  assert.ok(p2.preview.judge && !p2.preview.judge_bundle);
});
