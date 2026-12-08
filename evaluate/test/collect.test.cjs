'use strict';
// 응답만 수집(채점 안 함) + 이전 실행 응답 재사용 + 그 실행을 원본으로 저장 출력 재채점(2026-12-02 지시) — 임시 DB·데모 대상만
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createEvalApi } = require('../index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('응답만 수집: 판정 없음 · 같은 입력은 원 실행 응답을 옮기고 다른 입력만 호출 · 재채점 원본으로 쓸 수 있음', async () => {
  const U = 'demo@a.com';
  const api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-collect-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  try {
    const org = svc.seedDemo(U).org_id;
    const tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", org).id;
    const judge = store.get('SELECT id FROM judges WHERE org_id=?', org).id;
    const crit = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", org);
    const md = { language: 'ko', source: 't', tags: [] }, ck = [{ criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} }];
    const ref = { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' };
    const ds1 = svc.createDataset(U, org, { name: 'old' }).id, ds2 = svc.createDataset(U, org, { name: 'new' }).id;
    svc.addSample(U, org, { dataset_id: ds1, id: 'O1', input: { query: '안내소는 몇 시에 닫나요?' }, reference: ref, checks: ck, metadata: md });
    svc.addSample(U, org, { dataset_id: ds1, id: 'O2', input: { query: '한빛관은 언제 지었나요?' }, reference: ref, checks: ck, metadata: md });
    svc.addSample(U, org, { dataset_id: ds1, id: 'O3', input: { query: '같은 질문' }, reference: ref, prompts: { repeat: 2 }, checks: ck, metadata: md });
    const wait = async (id) => { for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, org, id); if (['completed', 'completed_with_errors'].includes(d.run.status)) return d; await sleep(50); } throw new Error('timeout'); };
    const r0 = api.runs.create(U, org, { target_id: tour, dataset_id: ds1, judge_id: judge }); await wait(r0.run.id);
    svc.addSample(U, org, { dataset_id: ds2, id: 'N1', input: { query: '안내소는 몇 시에 닫나요?' }, reference: ref, checks: ck, metadata: md });   // 같음 → 옮김
    svc.addSample(U, org, { dataset_id: ds2, id: 'N2', input: { query: '한빛관은 언제 지었나요?', location_id: 'P1' }, reference: ref, checks: ck, metadata: md });   // 입력 다름 → 호출
    svc.addSample(U, org, { dataset_id: ds2, id: 'N3', input: { query: '같은 질문' }, reference: ref, prompts: { repeat: 2 }, checks: ck, metadata: md });   // 묶음 같음 → 옮김
    const body = { target_id: tour, dataset_id: ds2, collect_only: true, reuse_responses: { source_run_id: r0.run.id, sample_map: { N1: 'O1', N2: 'O2', N3: 'O3' } } };
    const p = api.runs.plan(U, org, body);
    assert.ok(p.ok, JSON.stringify(p.errors)); assert.equal(p.planned.judgments, 0); assert.equal(p.planned.reused.samples, 2); assert.equal(p.planned.reused.attempts, 3); assert.equal(p.planned.target_calls, 1);
    assert.equal(p.planned.reused.mismatch_list[0].sample_id, 'N2');
    const r = api.runs.create(U, org, body); const d = await wait(r.run.id);
    assert.equal(d.run.status, 'completed'); assert.equal(store.get('SELECT COUNT(*) n FROM judgments WHERE run_id=?', r.run.id).n, 0);
    const at = store.all('SELECT sample_id, state, source_attempt_id, note FROM attempts WHERE run_id=? ORDER BY sample_id', r.run.id);
    assert.equal(at.length, 4); assert.ok(at.every((x) => x.state === 'responded'));
    assert.ok(at.filter((x) => x.sample_id !== 'N2').every((x) => x.source_attempt_id && /에서 이동/.test(x.note))); assert.ok(!at.find((x) => x.sample_id === 'N2').source_attempt_id);
    const rg = api.runs.plan(U, org, { mode: 'regrade', source_run_id: r.run.id, judge_id: judge });
    assert.ok(rg.ok, JSON.stringify(rg.errors)); assert.equal(rg.planned.target_calls, 0); assert.equal(rg.planned.judgments, 3);
  } finally { try { store.close(); } catch {} }
});
