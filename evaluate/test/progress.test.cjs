'use strict';
// 채점 진행 표시(2026-12-08 지시) — 임시 DB · 루프백 모의 채점 서버만(실제 공급자·대상 호출 없음).
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createEvalApi } = require('../index.js'), MV = require('../multi.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), U = 'demo@a.com', END = ['completed', 'completed_with_errors', 'stopped', 'failed', 'paused'];
let api, srv, gate = [], hold = false, mode = {}; const ctx = {};
test.before(async () => {
  srv = http.createServer((q, s) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', async () => {
    const m = JSON.parse(b).model, k = mode[m] || 'ok', send = (c, o) => { s.writeHead(c, { 'content-type': 'application/json', 'retry-after': '0' }); s.end(JSON.stringify(o)); };
    if (m === 'SLOW' && hold) await new Promise((r) => gate.push(r));
    if (k === 'once') { mode[m] = 'ok'; return send(429, { error: { message: 'busy' } }); }
    if (k === 'quota') return send(429, { error: { message: 'quota exceeded' } });
    if (k === 'bad') return send(400, { error: { message: 'bad' } });
    send(200, { model: m, choices: [{ message: { content: JSON.stringify({ verdict: k === 'none' ? 'not_evaluable' : 'pass', reason: '좋음', evidence: [], missing: [] }) } }] });
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base_url = `http://127.0.0.1:${srv.address().port}/v1`;
  api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-prog-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error() {}, info() {}, warn() {} } });
  const { svc, store } = api; ctx.org = svc.seedDemo(U).org_id; svc.updateOrgSettings(U, ctx.org, { allow_internal: [new URL(base_url).host] });
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  const c = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", ctx.org);
  const key = (name) => svc.saveKey(U, ctx.org, { name, provider: 'openai_compatible', base_url, secret: 'MOCK', concurrency: 8 }).id, jg = (key_id, model) => svc.saveJudge(U, ctx.org, { key_id, config: { model, active: true } }).id;
  const k1 = key('키 1'), k2 = key('키 2'); ctx.fast = jg(k1, 'FAST'); ctx.slow = jg(k2, 'SLOW'); ctx.mate = jg(k2, 'MATE');
  ctx.ds = svc.createDataset(U, ctx.org, { name: '진행' }).id;
  for (let i = 1; i <= 6; i++) svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: `P${i}`, area: '01-02', input: { query: `몇 시에 닫나요? ${i}` }, reference: { facts: ['6시'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' }, checks: [{ criterion_id: c.criterion_id, criterion_version: c.version, parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
});
test.after(() => { srv.close(); srv.closeAllConnections(); try { api.store.close(); } catch {} });
const D = (id) => api.runs.detail(U, ctx.org, id), until = async (id, f, what) => { for (let i = 0; i < 400; i++) { const d = D(id); if (f(d)) return d; await sleep(25); } throw new Error(`시간 초과: ${what} ${JSON.stringify(D(id).judge_progress)}`); };
const ended = (id) => until(id, (d) => END.includes(d.run.status), '끝');
const live = (b) => api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, repeats: 1, judge_concurrency: 8, ...b }).run.id;
const regrade = (b) => { const x = { mode: 'regrade', source_run_id: ctx.src, judge_concurrency: 8, ...b }, pv = api.runs.plan(U, ctx.org, x); assert.ok(pv.ok, JSON.stringify(pv.errors)); return api.runs.create(U, ctx.org, { mode: 'regrade', source_run_id: ctx.src, judge_concurrency: 8, ...b }).run.id; };
const M = (d, id) => d.judge_progress.models.find((x) => x.id === id);

test('실제 평가: 응답 진행과 채점 진행을 따로 · 끝나면 둘 다 100%', async () => {
  ctx.src = live({ judge_ids: [ctx.fast] }); const d = await ended(ctx.src), q = d.judge_progress;
  assert.equal(d.run.status, 'completed'); assert.equal(d.progress.pct, 1); assert.deepEqual([q.basis, q.calls.done, q.calls.planned, q.pct], ['calls', 6, 6, 1]); assert.equal(q.judgments.done, 6);
  assert.ok(!('judge_progress' in api.runs.list(U, ctx.org).find((x) => x.id === ctx.src)), '끝난 실행은 카드에 막대 없음');
});
test('재채점: 응답은 처음부터 100%라도 채점 진행은 채점 호출로 · 느린 모델만 뒤처져 보임(저장 전 답도 셈)', async () => {
  hold = true; const id = regrade({ judge_ids: [ctx.fast, ctx.slow] });
  const d = await until(id, (x) => M(x, ctx.fast).done === 6 && M(x, ctx.slow).calling === 6, '빠른 모델만 끝남');
  assert.equal(d.progress.pct, 1); assert.deepEqual([d.judge_progress.calls.done, d.judge_progress.calls.planned, d.judge_progress.pct], [6, 12, 0.5]);
  assert.equal(api.store.get('SELECT COUNT(*) n FROM judge_votes WHERE run_id=?', id).n, 0, '모든 모델의 답이 와야 저장'); assert.equal(M(d, ctx.slow).done, 0); assert.equal(d.judge_progress.judgments.pending, 6);
  const c = api.runs.list(U, ctx.org).find((x) => x.id === id).judge_progress; assert.equal(c.pct, 0.5, '실행 카드도 같은 값');
  const JP = require('../judgeprog.js'), snap = JSON.parse(api.store.get('SELECT snapshot s FROM runs WHERE id=?', id).s), row = api.store.rowRun(api.store.get('SELECT * FROM runs WHERE id=?', id));
  const later = JP.judgeProgress(api.store, row, snap, { pause: null, models: { [ctx.slow]: { calling: 6, oldest: Date.now(), retrying: 0, unsaved: [], last: 0 } } }, null, Date.now() + 61000); assert.equal(later.models[1].slow, true); assert.equal(later.models[0].slow, false);
  gate.shift()(); let prev = 0; const e = await until(id, (x) => { assert.ok(x.judge_progress.pct >= prev, '뒤로 가지 않음'); prev = x.judge_progress.pct; return x.judge_progress.judgments.done === 1; }, '하나 저장'); assert.deepEqual([M(e, ctx.fast).done, M(e, ctx.slow).done], [6, 1]);
  hold = false; gate.splice(0).forEach((f) => f()); const z = await ended(id); assert.deepEqual([z.judge_progress.calls.done, z.judge_progress.calls.planned], [12, 12]);
});
test('오류·판정 불가·재시도 건수는 모델마다', async () => {
  mode = { FAST: 'once', SLOW: 'bad', MATE: 'none' }; const d = await ended(regrade({ judge_ids: [ctx.fast, ctx.slow, ctx.mate] })), q = d.judge_progress; mode = {};
  assert.deepEqual(q.models.map((m) => [m.done, m.error, m.none, m.retries]), [[6, 0, 0, 1], [6, 6, 0, 0], [6, 0, 6, 0]]); assert.deepEqual([q.error, q.none, q.retries, q.pct], [6, 6, 1, 1]);
});
test('일시정지: 원인 모델·키와 같은 키를 쓰는 모델 표시 · 이어서 실행하면 100%', async () => {
  mode = { SLOW: 'quota' }; const id = regrade({ judge_ids: [ctx.fast, ctx.slow, ctx.mate] }), d = await ended(id), q = d.judge_progress;
  assert.equal(d.run.status, 'paused'); assert.deepEqual(q.models.map((m) => m.pause).slice(0, 2).includes('cause'), true); assert.equal(M(d, ctx.slow).pause, 'cause'); assert.ok([null, 'same_key'].includes(M(d, ctx.mate).pause));
  assert.deepEqual([q.pause.key_name, q.pause.judge_name, q.pause.settling], ['키 2', 'SLOW', false]); assert.ok(q.pct < 1 && q.remain_ms === null); assert.equal(api.runs.list(U, ctx.org).find((x) => x.id === id).judge_progress.pause.key_name, '키 2');
  mode = {}; api.runs.resume(U, ctx.org, id, { confirm: true }); const z = await ended(id); assert.equal(z.run.status, 'completed'); assert.deepEqual([z.judge_progress.calls.done, z.judge_progress.calls.planned, z.judge_progress.pause], [18, 18, null]);
});
test('중지: 못 한 채점은 예정에 남아 100%로 보이지 않음', async () => {
  hold = true; const id = regrade({ judge_ids: [ctx.slow] }); await until(id, (x) => M(x, ctx.slow).calling === 6, '호출 중'); api.runs.stop ? api.runs.stop(U, ctx.org, id, {}) : api.runner.requestStop(id, U, 't');
  const d = await ended(id); hold = false; gate.splice(0).forEach((f) => f()); assert.equal(d.run.status, 'stopped'); assert.deepEqual([d.judge_progress.calls.done, d.judge_progress.calls.planned], [0, 6]);
});
test('화면: 실행 기록을 다시 그려도 갱신 타이머는 하나', () => {
  const ui = fs.readFileSync(path.join(__dirname, '../ui/ui.js'), 'utf8'), h = ui.slice(ui.indexOf('async function renderHistory()'), ui.indexOf('function exportDialog('));
  assert.match(h, /^async function renderHistory\(\) \{\n\s+clearTimers\(\);/); assert.equal((h.match(/S\.timers\.add/g) || []).length, 2); assert.equal((h.match(/clearTimers\(\); S\.timers\.add/g) || []).length, 2);
});
test('화면: 집계 방식 이름·설명, 결과 화면에서 JSON 강제 방식 뺌(문항 상세·내보내기에는 남김)', () => {
  const ui = fs.readFileSync(path.join(__dirname, '../ui/ui.js'), 'utf8'), mm = [...ui.match(/const MM = (\[.*\]);/)[1].matchAll(/\['(\w+)', '([^']+)'\]/g)].map((x) => [x[1], x[2]]);
  assert.deepEqual(mm, MV.METHODS.map((k) => [k, MV.LABEL[k]])); assert.equal(MV.LABEL.any_fail, '엄격 판정');
  const tips = ui.slice(ui.indexOf('const TIPS = {'), ui.indexOf('const term = ')); for (const k of [...MV.METHODS, 'tie', 'review', 'none', 'rate']) assert.match(tips, new RegExp(`\\n    ${k}: '`));
  assert.ok(!/const judgeTable = .*JSON 강제 방식/.test(ui)); assert.match(ui, /적용 설정: .*JSON 강제 방식/); assert.match(fs.readFileSync(path.join(__dirname, '../io.js'), 'utf8'), /MODEL_SHEET = .*'JSON 강제 방식'/);
});
