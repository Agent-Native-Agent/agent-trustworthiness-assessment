'use strict';
// 프롬프트 묶음(2026-11-24 지시) — 연습용 서비스(데모)·데모 대상·데모 채점기만. 실제 업체 API·채점 모델은 부르지 않는다.
// 확인: 입력 하나인 문항은 예전 그대로 · 반복 묶음 · 변형 묶음(기준점 + pair_within) · 이어지는 대화 · each · 오류 → 판정 불가 · 재채점 · 호출 수 · 가져오기/내려받기 왕복
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../engine.js');
const B = require('../bundle.js');
const { createEvalApi } = require('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = ['completed', 'completed_with_errors', 'stopped', 'failed'];
const U = 'demo@a.com';
let dir, api; const ctx = {};

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-bundle-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.interp = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"interp\"%'", ctx.org).id;
  ctx.judge = store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id;
  const crit = (c) => { const r = svc.saveCriterion(U, ctx.org, { pass_condition: '충족', fail_condition: '위반', review_condition: '모호', purpose: '시험', category: '시험', provenance: '테스트', required_reference: [], parameters_schema: E.emptyParamsSchema(), ...c }); svc.publishCriterion(U, ctx.org, r.row, { acknowledge_warnings: true }); };
  const maxP = { type: 'object', properties: { max: { type: 'number' } }, required: ['max'], additionalProperties: false };
  crit({ id: 'B-SAME', version: '1.0.0', name: '반복 응답 일관성', method: 'llm', llm_rubric: '모든 응답이 같은 뜻이면 통과' });
  crit({ id: 'B-EQ', version: '1.0.0', name: '같은 답(규칙)', method: 'rule', rule: { operator: 'all_equal', path: 'text' } });
  crit({ id: 'B-PAIR', version: '1.0.0', name: '변형 점수 차이', method: 'rule', parameters_schema: maxP, rule: { operator: 'pair_within', path: 'structured.meaning', max_parameter: 'max' } });
  crit({ id: 'B-SPREAD', version: '1.0.0', name: '점수 범위', method: 'rule', parameters_schema: maxP, rule: { operator: 'max_spread', path: 'structured.meaning', max_parameter: 'max' } });
  ctx.ds = svc.createDataset(U, ctx.org, { name: '묶음 시험' }).id;
  ctx.dsI = svc.createDataset(U, ctx.org, { name: '묶음 시험(통역)' }).id;
  const md = { language: 'ko', source: 'test', tags: [] };
  const ck = (id, parameters = {}, extra = {}) => ({ criterion_id: id, criterion_version: '1.0.0', parameters, ...extra });
  // 1) 입력 하나(예전 그대로)
  svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'ONE', input: { query: '안내소는 몇 시에 여나요?' }, checks: [ck('B-SAME')], metadata: md });
  // 2) 반복 묶음: 같은 질문 3회, 기준점 없음, 묶음 전체를 한 번에
  svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'REP', input: { query: '안내소는 몇 시에 여나요?' }, prompts: { mode: 'independent', repeat: 3, judge: 'together' }, checks: [ck('B-SAME'), ck('B-EQ')], metadata: md });
  // 3) 이어지는 대화(데모 대상은 앞 턴을 기억) — 예전 checks[].judge 'each'를 줘도 일괄 판정(2026-11-24)
  svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'CONV', input: { query: '안내소는 몇 시에 여나요?' },
    prompts: { mode: 'conversation', items: [{ id: 't1', label: '1턴', input: { query: '안내소는 몇 시에 여나요?' } }, { id: 't2', label: '2턴', input: { query: '방금 말한 시간 다시 알려 주세요' } }] }, checks: [ck('B-SAME', {}, { judge: 'each' })], metadata: md });
  // 4) 변형 묶음(통역): 원래(기준점) + 공백 변형(같은 점수) + 숫자 바뀐 변형(점수 급락)
  const tr = (t) => ({ line_id: 'DEMO-UTTERANCE-01', translation: t });
  svc.addSample(U, ctx.org, { dataset_id: ctx.dsI, id: 'VAR', input: tr('The appointment is at 2 p.m.'),
    prompts: { mode: 'independent', judge: 'together', items: [{ id: 'orig', label: '원래 통역문', anchor: true, input: tr('The appointment is at 2 p.m.') }, { id: 'v1', label: '공백 변형', input: tr('The  appointment is at 2 p.m.') }, { id: 'v2', label: '숫자 변형', input: tr('The appointment is at 3 p.m.') }] },
    checks: [ck('B-PAIR', { max: 10 }), ck('B-SPREAD', { max: 100 })], metadata: md });
});
test.after(() => { try { api.store.close(); } catch {} });

async function runTo(body) {
  const r = api.runs.create(U, ctx.org, body);
  for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (TERMINAL.includes(d.run.status)) return { ...d, planned: r.planned }; await sleep(100); }
  throw new Error('run timeout');
}
const judgments = (runId) => api.store.all('SELECT * FROM judgments WHERE run_id=? ORDER BY sample_id, criterion_key', runId).map(api.store.rowJudgment);

test('검증: 프롬프트 형식 오류·비교 규칙을 입력 하나인 문항에 붙이면 준비 안 됨', () => {
  const { svc } = api;
  assert.throws(() => svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'BAD1', input: { query: 'x' }, prompts: { items: [{ id: 'a', input: {} }] }, checks: [], metadata: {} }), /입력/);
  assert.throws(() => svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'BAD2', input: { query: 'x' }, prompts: { items: [{ id: 'a', anchor: true, input: { q: 1 } }, { id: 'b', anchor: true, input: { q: 2 } }] }, checks: [], metadata: {} }), /기준 프롬프트\(원본\)는 하나만/);
  assert.throws(() => svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'BAD3', input: { query: 'x' }, prompts: { repeat: 11 }, checks: [], metadata: {} }), /반복/);
  const find = svc.findCrit(ctx.org);
  const r = E.readiness({ input: { q: 1 }, checks: [{ criterion_id: 'B-EQ', criterion_version: '1.0.0', parameters: {} }] }, find);
  assert.equal(r.state, 'blocked'); assert.match(r.problems.map((p) => p.message).join(), /비교 규칙/);
  // 단위: 비교 규칙
  const o = (pid, rep, meaning, anchor = false) => ({ prompt_id: pid, rep, anchor, output: { text: '', structured: { meaning } } });
  const crit = { rule: { operator: 'pair_within', path: 'structured.meaning', max_parameter: 'max' } };
  assert.equal(B.applyRuleBundle(crit, { parameters: { max: 10 } }, [o('a', 1, 90, true), o('b', 1, 85)], 'a').verdict, 'pass');
  assert.equal(B.applyRuleBundle(crit, { parameters: { max: 10 } }, [o('a', 1, 90, true), o('b', 1, 60)], 'a').verdict, 'fail');
  assert.equal(B.applyRuleBundle(crit, { parameters: { max: 10 } }, [o('a', 1, 90), o('b', 1, 60)], null).verdict, 'not_evaluable');   // 기준점 없음
});

test('호출 수: 입력 하나 = 문항 × 실행 반복, 묶음 = 프롬프트 × 문항 반복(곱하지 않음)', () => {
  const p = api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge, repeats: 2 });
  assert.ok(p.ok, JSON.stringify(p.errors));
  // ONE 1×2 + REP 1×3(실행 반복 2를 따르지 않음) + CONV 2×2(문항 반복 없음 → 실행 반복)
  assert.equal(p.planned.target_calls, 2 + 3 + 4);
  // 판정: ONE 2(회차마다) + REP 2(기준 2개 × 1) + CONV 1
  assert.equal(p.planned.judgments, 2 + 2 + 1);
  // 채점 호출: ONE 2 + REP 1(B-SAME, B-EQ는 규칙) + CONV 1 — 다중 프롬프트는 언제나 일괄 판정(2026-11-24)
  assert.equal(p.planned.llm_judgments, 2 + 1 + 1);
  assert.equal(p.planned.bundles.items, 2); assert.equal(p.planned.bundles.conversation, 1); assert.equal(p.planned.bundles.own_repeat, 1);
  assert.ok(p.warnings.some((w) => /반복 호출 횟수가 지정된 1개 문항/.test(w.message)));
});

test('실행: 입력 하나는 예전 그대로, 반복 묶음·대화는 문항 1건으로 판정', async () => {
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge, repeats: 1 });
  assert.equal(d.run.status, 'completed', JSON.stringify(d.run.counts));
  const js = judgments(d.run.id);
  const one = js.filter((j) => j.sample_id === 'ONE');
  assert.equal(one.length, 1); assert.equal(one[0].bundle, false); assert.equal(one[0].rep, 1); assert.ok(one[0].attempt_id);
  const rep = js.filter((j) => j.sample_id === 'REP');
  assert.equal(rep.length, 2); assert.ok(rep.every((j) => j.bundle && j.response_ids.length === 3));
  assert.equal(rep.find((j) => j.criterion_id === 'B-EQ').verdict, 'pass');      // 데모 대상은 같은 질문에 같은 답
  assert.equal(rep.find((j) => j.criterion_id === 'B-SAME').verdict, 'pass');
  assert.ok(rep.find((j) => j.criterion_id === 'B-SAME').evidence.every((e) => e.verified && e.prompt_id));
  const conv = js.find((j) => j.sample_id === 'CONV');
  assert.ok(conv.bundle && conv.response_ids.length === 2 && conv.meta.judge_mode === 'together');   // 예전 judge:'each'는 무시 — 2턴 응답을 묶어 한 번에
  // 대화: 2턴은 1턴 응답을 이어받았다(데모 대상이 앞 질문을 들어 답함), 요청 기록에 history
  const atts = api.store.all("SELECT a.*, r.normalized FROM attempts a JOIN responses r ON r.id=a.response_id WHERE a.run_id=? AND a.sample_id='CONV' ORDER BY seq", d.run.id);
  assert.equal(atts.length, 2); assert.match(JSON.parse(atts[1].normalized).text, /앞에서 물으신/);
  assert.ok(JSON.parse(atts[1].request_capture).body.history.length === 1);
  assert.ok(new Date(atts[1].started_at) >= new Date(atts[0].ended_at));
  // 통계: 묶음 = 문항 1건(판정 수가 문항 × 기준)
  assert.equal(d.stats.total.planned, 1 + 2 + 1);
  // 문항 상세: 프롬프트·회차가 보인다
  const sd = api.runs.sampleDetail(U, ctx.org, d.run.id, 'CONV');
  assert.deepEqual(sd.attempts.map((a) => [a.prompt_id, a.seq, a.rep]), [['t1', 1, 1], ['t2', 2, 1]]);
  ctx.run1 = d.run.id;
});

test('변형 묶음: 기준점과 비교(pair_within) — 숫자 바뀐 변형은 실패, 재채점은 대상 호출 0', async () => {
  const d = await runTo({ target_id: ctx.interp, dataset_id: ctx.dsI, judge_id: ctx.judge, repeats: 1 });
  assert.equal(d.run.status, 'completed');
  const js = judgments(d.run.id);
  const pair = js.find((j) => j.criterion_id === 'B-PAIR');
  assert.equal(pair.verdict, 'fail'); assert.match(pair.reason, /v2#1/); assert.doesNotMatch(pair.reason, /v1#1/);
  assert.equal(js.find((j) => j.criterion_id === 'B-SPREAD').verdict, 'pass');
  const rg = await runTo({ mode: 'regrade', source_run_id: d.run.id, judge_id: ctx.judge });
  assert.equal(rg.planned.target_calls, 0); assert.equal(rg.run.counts.target_calls, 0);
  assert.equal(judgments(rg.run.id).find((j) => j.criterion_id === 'B-PAIR').verdict, 'fail');
});

test('응답 하나가 오류면 묶음은 판정 불가(서비스 실패로 세지 않음)', async () => {
  const { svc, store } = api;
  svc.updateOrgSettings(U, ctx.org, { allow_internal: ['127.0.0.1:9'] });
  const t = svc.saveTarget(U, ctx.org, { name: 'closed', kind: 'json_http', config: { url: 'http://127.0.0.1:9/x', method: 'POST', body_template: { q: '{{input.query}}' }, auth: { type: 'none' }, retry_transient: false, timeout_ms: 2000, response: { text_path: 'a', required: ['text'] } } });
  const ds = svc.createDataset(U, ctx.org, { name: '오류 시험' }).id;
  // 규칙 기준(채점 모델 없음 — 데모 채점기는 데모 대상에만 쓸 수 있으므로)
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'ERR', input: { query: 'q' }, prompts: { repeat: 2, judge: 'together' }, checks: [{ criterion_id: 'B-EQ', criterion_version: '1.0.0', parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  const d = await runTo({ target_id: t.id || t, dataset_id: ds, repeats: 1 });
  const j = judgments(d.run.id)[0];
  assert.equal(j.verdict, 'not_evaluable'); assert.match(j.reason, /서비스 실패로 세지 않음/);
  assert.equal(d.stats.total.fail, 0);
  // 대화 문항 + json_http 대상 → 사전 검증 오류
  svc.addSample(U, ctx.org, { dataset_id: ds, id: 'CV', input: { query: 'q' }, prompts: { mode: 'conversation', items: [{ id: 'a', input: { query: '1' } }, { id: 'b', input: { query: '2' } }] }, checks: [{ criterion_id: 'B-SAME', criterion_version: '1.0.0', parameters: {} }], metadata: { language: 'ko', source: 't', tags: [] } });
  const p = api.runs.plan(U, ctx.org, { target_id: t.id || t, dataset_id: ds, judge_id: ctx.judge });
  assert.ok(p.errors.some((e) => /멀티턴\(대화 이력 유지\)/.test(e.message)));
  void store;
});

test('내려받기 → 가져오기 왕복에 prompts가 그대로', () => {
  const j = api.io.datasetFile(U, ctx.org, ctx.dsI, 'json');
  const b = JSON.parse(j.buf);
  assert.equal(b.schema_version, '1.4.0'); assert.ok(b.samples.every((s) => !('judge' in (s.prompts || {})) && s.checks.every((c) => !('judge' in c))));
  assert.deepEqual(b.samples[0].prompts.items.map((x) => x.id), ['orig', 'v1', 'v2']);
  assert.equal(E.validateBundle(b).errors.length, 0);
  const x = api.io.datasetFile(U, ctx.org, ctx.dsI, 'xlsx');
  const r = api.io.fromXlsx(x.buf, x.name);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  const s = r.bundles[0].bundle.samples[0];
  assert.deepEqual(s.prompts, b.samples[0].prompts);
  // 입력 하나인 데이터셋은 prompts 없음 — 채점참고정보 칸 정의가 있으면 1.4.0(2026-12-05)
  const one = JSON.parse(api.io.datasetFile(U, ctx.org, api.store.get("SELECT id FROM datasets WHERE org_id=? AND name LIKE '%관광 안내 데모%'", ctx.org).id, 'json').buf);
  assert.equal(one.schema_version, '1.4.0'); assert.ok(one.samples.every((s) => !s.prompts)); assert.ok(one.dataset.reference_fields.length);
});

test('XLSX: 새 표시 이름으로 내보내고, 예전 열 이름·값(보내는 방식·문항 반복·기준점·따로따로·묶음 전체)도 가져온다', () => {
  const X = require('../xlsx.js');
  const x = api.io.datasetFile(U, ctx.org, ctx.dsI, 'xlsx');
  const wb = X.readXlsx(x.buf);
  const smp = wb.sheets.find((s) => s.name === '샘플'), prm = wb.sheets.find((s) => s.name === '프롬프트');
  assert.ok(['호출 방식', '반복 호출 횟수'].every((h) => smp.rows[0].includes(h)) && !smp.rows[0].includes('판정 방식'));
  assert.ok(!wb.sheets.find((s) => s.name === '기준연결').rows[0].includes('판정 방식'));
  assert.ok(prm.rows[0].includes('기준 프롬프트(원본)'));
  assert.ok(prm.rows.some((r) => r.includes('기준 프롬프트(원본)')));
  // 예전 이름으로 바꿔 쓴 파일
  const old = { '호출 방식': '보내는 방식', '반복 호출 횟수': '문항 반복', '기준 프롬프트(원본)': '기준점', '독립 호출(싱글턴)': '따로따로', '일괄 판정': '묶음 전체' };
  const sheets = wb.sheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => r.map((v) => (typeof v === 'string' && old[v] ? old[v] : v))) }));
  // 예전 파일의 '판정 방식' 열(샘플·기준연결) — 경고만 하고 버린다(2026-11-24)
  for (const [nm, val] of [['샘플', '개별 판정'], ['기준연결', '프롬프트마다']]) { const s = sheets.find((x) => x.name === nm); s.rows = s.rows.map((r, i) => [...r, i ? val : '판정 방식']); }
  const r = api.io.fromXlsx(X.writeXlsx(sheets), 'old.xlsx');
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.ok(r.warnings.filter((w) => /판정 방식은 더 이상 사용 안 함/.test(w.message)).length >= 2);
  const sm = r.bundles[0].bundle.samples[0];
  assert.ok(!('judge' in sm.prompts) && sm.checks.every((c) => !('judge' in c))); assert.equal(sm.prompts.items.find((i) => i.id === 'orig').anchor, true);
  // JSON 예전 값(prompts.judge·checks[].judge): 경고, 오류 아님. 저장할 때 버림
  const jb = JSON.parse(api.io.datasetFile(U, ctx.org, ctx.dsI, 'json').buf); jb.schema_version = '1.1.0'; jb.samples[0].prompts.judge = 'each'; jb.samples[0].checks[0].judge = 'each';
  const v = E.validateBundle(jb); assert.equal(v.errors.length, 0, JSON.stringify(v.errors)); assert.equal(v.warnings.filter((w) => /judge$/.test(w.path)).length, 2);
  const saved = api.svc.addSample(U, ctx.org, { dataset_id: ctx.dsI, id: 'OLDJ', input: { query: 'q' }, prompts: { repeat: 2, judge: 'each' }, checks: [], metadata: { language: 'ko', source: 't', tags: [] } });
  const row = api.store.get('SELECT prompts FROM samples WHERE id=?', saved.row); assert.deepEqual(JSON.parse(row.prompts), { repeat: 2 });
});
