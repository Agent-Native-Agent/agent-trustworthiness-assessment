'use strict';
// 결과 확정(2026-12-04 지시): 사람 판정이 남으면 확정 못 함 · 정정으로 통과·실패만 남기면 관리자가 확정 · 확정 뒤 검토 막힘 · 관리자만 확정·해제(해제는 사유 필수) · 결과 필터 '사람 판정 필요'
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createEvalApi } = require('../index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('결과 확정: 남은 사람 판정 → 정정 → 관리자 확정 → 잠금 → 해제', async () => {
  const U = 'demo@a.com', R = 'rev@a.com';
  const api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-final-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store, runs } = api;
  try {
    const org = svc.seedDemo(U).org_id;
    svc.upsertMember(U, org, { email: R, role: 'reviewer' });
    const tgt = store.get('SELECT id FROM targets WHERE org_id=?', org).id, judge = store.get('SELECT id FROM judges WHERE org_id=?', org).id;
    const ds = store.get("SELECT dataset_id FROM samples WHERE org_id=? AND deleted=0 GROUP BY dataset_id ORDER BY COUNT(*) DESC LIMIT 1", org).dataset_id;
    const r = runs.create(U, org, { target_id: tgt, dataset_id: ds, judge_id: judge });
    for (let i = 0; i < 400; i++) { const d = runs.detail(U, org, r.run.id); if (['completed', 'completed_with_errors', 'stopped', 'failed'].includes(d.run.status)) break; await sleep(50); }
    let fc = runs.detail(U, org, r.run.id).final_check;
    assert.ok(fc.total > 0);
    // 사람 판정이 남게 하나를 보류로 만든다(검토 보류)
    const j0 = store.get("SELECT id FROM judgments WHERE run_id=? AND state='done' AND verdict IN ('pass','fail') LIMIT 1", r.run.id).id;
    runs.review(R, org, j0, { action: 'hold', reason: '다시 볼 것' });
    fc = runs.detail(U, org, r.run.id).final_check;
    assert.ok(fc.remaining >= 1 && !fc.can);
    const hl = runs.results(U, org, r.run.id, { verdict: 'human' });
    assert.ok(hl.total >= 1 && hl.items.every((x) => x.human_left > 0));
    assert.throws(() => runs.finalize(U, org, r.run.id), /사람 판정이 남음/);
    // 남은 것 모두 사람이 통과·실패로 정정(평가 오류·판정 불가 포함)
    const rv = runs.reviewsMap(r.run.id);
    for (const j of store.all("SELECT id, state, verdict FROM judgments WHERE run_id=?", r.run.id)) {
      const x = rv.get(j.id), ok = j.state === 'done' && ['pass', 'fail'].includes(j.verdict) && !(x && x.action === 'hold');
      if (!ok && j.state === 'done') runs.review(R, org, j.id, { action: 'correct', verdict: 'fail', reason: '사람 판정' });
    }
    fc = runs.detail(U, org, r.run.id).final_check;
    assert.equal(fc.left.not_run + fc.left.pending, 0, JSON.stringify(fc));
    assert.equal(fc.remaining, 0); assert.ok(fc.can);
    assert.throws(() => runs.finalize(R, org, r.run.id));   // 검수자는 확정 못 함
    const f = runs.finalize(U, org, r.run.id, { note: '시험' });
    assert.equal(f.final.pass + f.final.fail, fc.total);
    const d = runs.detail(U, org, r.run.id, 'auto');
    assert.ok(d.run.final); assert.equal(d.stats.total.pass + d.stats.total.fail, fc.total);   // 확정 결과는 검토 반영 기준만
    assert.throws(() => runs.review(R, org, j0, { action: 'confirm' }), /확정된 결과/);
    assert.ok(svc.listDatasets(U, org).find((x) => x.id === ds).final_run);
    assert.throws(() => runs.unfinalize(R, org, r.run.id, { reason: 'x' }));
    assert.throws(() => runs.unfinalize(U, org, r.run.id, {}), /사유/);
    runs.unfinalize(U, org, r.run.id, { reason: '다시 검토' });
    const d2 = runs.detail(U, org, r.run.id);
    assert.equal(d2.run.final, null); assert.equal(d2.run.final_history.length, 2);
    runs.review(R, org, j0, { action: 'confirm' });   // 해제 뒤 검토 가능
  } finally { try { store.close(); } catch {} }
});
