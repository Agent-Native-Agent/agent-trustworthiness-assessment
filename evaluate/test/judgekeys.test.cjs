'use strict';
// 공급자 키 + 채점 모델(2026-11-24 지시) — 임시 DB · 루프백 가짜 OpenAI 호환 서버만(실제 공급자 호출 없음).
// 확인: 키 아래 모델은 키의 주소·API 키로 부른다 · 표시 이름 = 모델 이름(2026-12-02부터 키 이름 안 붙임) · 예전 방식 모델은 그대로 · 연결 시험 오류를 키/모델로 가른다 · 새 실행 스냅샷 이름
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEvalApi } = require('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const U = 'admin@a.com';
let api, srv, port; const ctx = {}; const seen = [];
test.before(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const body = b ? JSON.parse(b) : {}; seen.push({ auth: req.headers.authorization, model: body.model, url: req.url });
      const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/target') return send(200, { choices: [{ message: { content: '안녕하세요' } }] });   // 평가 대상(인증 없음)
      if (req.headers.authorization !== 'Bearer GOOD-KEY') return send(401, { error: { message: 'invalid api key' } });
      if (body.model === 'NO-SUCH-MODEL') return send(404, { error: { message: 'model not found' } });
      send(200, { model: body.model, choices: [{ message: { content: JSON.stringify({ verdict: 'pass', reason: '좋음', evidence: [{ kind: 'quote', path: 'text', quote: '안녕하세요', value_json: '' }], missing: [] }) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); port = srv.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-keys-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc } = api;
  ctx.org = svc.createOrg(U, { name: '키 시험' }).org_id;
  svc.updateOrgSettings(U, ctx.org, { allow_internal: [`127.0.0.1:${port}`] });
  // 예전 방식 모델(키가 모델에 붙음)
  ctx.legacy = svc.saveJudge(U, ctx.org, { name: '예전 모델', provider: 'openai_compatible', config: { base_url: `http://127.0.0.1:${port}/v1`, model: 'M-OLD', json_mode: true } }).id;
  svc.setJudgeSecret(U, ctx.org, ctx.legacy, { value: 'GOOD-KEY' });
});
test.after(() => { srv.close(); try { api.store.close(); } catch {} });

test('공급자 키 아래 모델: 키의 주소·API 키로 부르고, 이름은 모델 이름(키 이름 안 붙임, 2026-12-02)', async () => {
  const { svc } = api;
  ctx.k1 = svc.saveKey(U, ctx.org, { name: '가짜 키 1', provider: 'openai_compatible', base_url: `http://127.0.0.1:${port}/v1`, secret: 'BAD-KEY' }).id;
  ctx.k2 = svc.saveKey(U, ctx.org, { name: '가짜 키 2', provider: 'openai_compatible', base_url: `http://127.0.0.1:${port}/v1`, secret: 'GOOD-KEY' }).id;
  ctx.m1 = svc.saveJudge(U, ctx.org, { key_id: ctx.k1, config: { model: 'M-A', temperature: 0, active: true } }).id;
  ctx.m2 = svc.saveJudge(U, ctx.org, { key_id: ctx.k2, config: { model: 'M-A', temperature: 0, active: true } }).id;
  ctx.m3 = svc.saveJudge(U, ctx.org, { key_id: ctx.k2, config: { model: 'NO-SUCH-MODEL', label: '없는 모델', active: true } }).id;
  const L = svc.listJudges(U, ctx.org);
  const by = Object.fromEntries(L.map((j) => [j.id, j]));
  assert.equal(by[ctx.m1].display_name, 'M-A'); assert.equal(by[ctx.m2].display_name, 'M-A'); assert.equal(by[ctx.m3].display_name, '없는 모델');
  assert.equal(by[ctx.legacy].display_name, '예전 모델'); assert.equal(by[ctx.legacy].key_id, null);
  assert.deepEqual(by[ctx.m2].secrets_set, ['api_key']); assert.equal(by[ctx.m2].config.base_url, `http://127.0.0.1:${port}/v1`);
  // 모델 행에는 주소·키가 저장되지 않는다(키에서 읽음)
  assert.equal(JSON.parse(api.store.get('SELECT config FROM judges WHERE id=?', ctx.m2).config).base_url, undefined);
  assert.equal(api.store.secrets.get(ctx.m2).api_key, undefined);
});

test('연결 시험: 키 문제(401)와 모델 문제(404)를 가르고, 모델 시험 성공은 키 확인으로도 남는다', async () => {
  const { svc } = api;
  const r1 = await svc.testJudge(U, ctx.org, ctx.m1);
  assert.equal(r1.ok, false); assert.equal(r1.scope, 'key');
  const r3 = await svc.testJudge(U, ctx.org, ctx.m3);
  assert.equal(r3.ok, false); assert.equal(r3.scope, 'model');
  const r2 = await svc.testJudge(U, ctx.org, ctx.m2);
  assert.equal(r2.ok, true);
  const K = Object.fromEntries(svc.listKeys(U, ctx.org).map((k) => [k.id, k]));
  assert.equal(K[ctx.k1].status.ok, false); assert.equal(K[ctx.k1].status.scope, 'key');
  assert.equal(K[ctx.k2].status.ok, true); assert.equal(K[ctx.k2].status.via, 'model');   // 모델 문제(m3)로 키를 실패 처리하지 않음
  assert.ok(seen.some((x) => x.model === 'M-A' && x.auth === 'Bearer GOOD-KEY'));
  // 키 교체하면 키 시험 결과는 다시
  svc.setKeySecret(U, ctx.org, ctx.k1, { value: 'GOOD-KEY' });
  assert.deepEqual(svc.listKeys(U, ctx.org).find((k) => k.id === ctx.k1).status, {});
  assert.throws(() => svc.deleteKey(U, ctx.org, ctx.k1), /채점 모델 1개/);
});

test('실행: 키 아래 모델 2개(같은 모델 ID·다른 키)는 다른 채점 모델 — 스냅샷 이름은 모델 이름, 키 값은 키에서', async () => {
  const { svc } = api;
  const ds = svc.createDataset(U, ctx.org, { name: 'd' }).id;
  const r = svc.saveCriterion(U, ctx.org, { id: 'K-LLM', version: '1.0.0', name: '인사', method: 'llm', llm_rubric: '안녕하세요가 있으면 통과', pass_condition: 'a', fail_condition: 'b', review_condition: 'c', purpose: 'p', category: 'c', provenance: 't', required_reference: [], parameters_schema: { type: 'object', properties: {}, required: [], additionalProperties: false } });
  svc.publishCriterion(U, ctx.org, r.row, { acknowledge_warnings: true });
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'S1', input: { q: 'hi' }, checks: [{ criterion_id: 'K-LLM', criterion_version: '1.0.0', parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  const t = svc.saveTarget(U, ctx.org, { name: 'fake target', kind: 'json_http', config: { url: `http://127.0.0.1:${port}/target`, method: 'POST', body_template: { q: '{{input.q}}' }, auth: { type: 'none' }, response: { text_path: 'choices.0.message.content', required: [] } } });
  void t;
  const p = api.runs.plan(U, ctx.org, { target_id: t.id, dataset_id: ds, judge_ids: [ctx.m1, ctx.m2], final_rule: 'any_fail' });
  assert.ok(p.ok, JSON.stringify(p.errors));
  assert.deepEqual(p.planned.per_judge.map((x) => x.name), ['M-A', 'M-A']);
  const run = api.runs.create(U, ctx.org, { target_id: t.id, dataset_id: ds, judge_ids: [ctx.m1, ctx.m2], final_rule: 'any_fail' });
  for (let i = 0; i < 100; i++) { const d = api.runs.detail(U, ctx.org, run.run.id); if (['completed', 'completed_with_errors'].includes(d.run.status)) break; await sleep(100); }
  const votes = api.store.all('SELECT judge_name, vote FROM judge_votes WHERE run_id=? ORDER BY judge_name', run.run.id);
  assert.deepEqual(votes.map((v) => v.judge_name), ['M-A', 'M-A']);
  assert.ok(votes.every((v) => v.vote === 'pass'), JSON.stringify(votes));   // 키 1도 이제 GOOD-KEY(교체함)
});

test('429: 공급자 키 동시 호출 상한을 지키고, 재시도(Retry-After)한 뒤 판정 — 끝내 실패하면 재시도 n회 후 기권', async () => {
  const { svc } = api;
  // 같은 루프백 서버를 /rl 경로로: 동시 처리 수를 재고, 처음 3번은 429(Retry-After: 0), 'ALWAYS-429' 모델은 늘 429
  let inflight = 0, maxIn = 0, n429 = 0;
  const rl = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', async () => {
    const body = JSON.parse(b || '{}'); inflight++; maxIn = Math.max(maxIn, inflight); await sleep(150); inflight--;
    const send = (code, o, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    if (req.url === '/target') return send(200, { choices: [{ message: { content: '안녕하세요' } }] });
    if (body.model === 'ALWAYS-429' || n429 < 3) { if (body.model !== 'ALWAYS-429') n429++; return send(429, { error: 'rate limited' }, { 'retry-after': '0' }); }
    send(200, { model: body.model, choices: [{ message: { content: JSON.stringify({ verdict: 'pass', reason: '좋음', evidence: [], missing: [] }) } }] });
  }); });
  await new Promise((r) => rl.listen(0, '127.0.0.1', r)); const rp = rl.address().port;
  svc.updateOrgSettings(U, ctx.org, { allow_internal: [`127.0.0.1:${port}`, `127.0.0.1:${rp}`] });
  const k = svc.saveKey(U, ctx.org, { name: '혼잡 키', provider: 'openai_compatible', base_url: `http://127.0.0.1:${rp}/v1`, secret: 'K', concurrency: 2 }).id;
  const ms = ['R-A', 'R-B', 'R-C', 'R-D'].map((m) => svc.saveJudge(U, ctx.org, { key_id: k, config: { model: m, temperature: 0, active: true } }).id);
  const bad = svc.saveJudge(U, ctx.org, { key_id: k, config: { model: 'ALWAYS-429', active: true } }).id;
  const ds = svc.createDataset(U, ctx.org, { name: 'rl' }).id;
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'R1', input: { q: 'hi' }, checks: [{ criterion_id: 'K-LLM', criterion_version: '1.0.0', parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'R2', input: { q: 'hi' }, checks: [{ criterion_id: 'K-LLM', criterion_version: '1.0.0', parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  const t = svc.saveTarget(U, ctx.org, { name: 'rl target', kind: 'json_http', config: { url: `http://127.0.0.1:${rp}/target`, method: 'POST', body_template: { q: '{{input.q}}' }, auth: { type: 'none' }, response: { text_path: 'choices.0.message.content', required: [] } } });
  const p = api.runs.plan(U, ctx.org, { target_id: t.id, dataset_id: ds, judge_ids: [...ms, bad], judge_concurrency: 8 });
  assert.equal(p.planned.per_key[0].limit, 2); assert.equal(p.planned.per_key[0].models, 5);
  maxIn = 0;
  const run = api.runs.create(U, ctx.org, { target_id: t.id, dataset_id: ds, judge_ids: [...ms, bad], final_rule: 'any_fail', judge_concurrency: 8 });
  for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, ctx.org, run.run.id); if (['completed', 'completed_with_errors'].includes(d.run.status)) break; await sleep(100); }
  const votes = api.store.all('SELECT judge_name, vote, tries, abstain_reason FROM judge_votes WHERE run_id=?', run.run.id);
  assert.ok(maxIn <= 2, `키 동시 호출 ${maxIn} > 2`);
  const good = votes.filter((v) => !v.judge_name.startsWith('ALWAYS'));
  assert.equal(good.length, 8); assert.ok(good.every((v) => v.vote === 'pass'), JSON.stringify(good));
  assert.ok(good.reduce((n, v) => n + (v.tries || 0), 0) >= 3, '429 뒤 재시도 횟수가 남아야 함');
  const ab = votes.filter((v) => v.judge_name.startsWith('ALWAYS'));
  assert.ok(ab.length === 2 && ab.every((v) => v.vote === 'abstain' && v.tries === 5 && /429.*재시도 5회 후 실패/.test(v.abstain_reason)), JSON.stringify(ab));
  rl.close();
});

