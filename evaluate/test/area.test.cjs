'use strict';
// 문항 평가영역(2026-11-24 지시) — 연습용 서비스(데모)·데모 대상·데모 채점기만. 실제 업체 API·채점 모델은 부르지 않는다.
// 확인: 공통 표준 목록(파일·공식 코드) · 문항 area 칸 · 태그로 대신 읽기와 출처 구분 · 필터 · 일괄 지정 · 기준의 계산 영역 · 평가맵 집계(부문 = 영역 합) · 적용 여부 · R9 · 지난 실행 불변 · XLSX/JSON
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../engine.js');
const X = require('../xlsx.js');
const { createEvalApi } = require('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TERMINAL = ['completed', 'completed_with_errors', 'stopped', 'failed'];
const U = 'demo@a.com';
let dir, api; const ctx = {};
const md = (tags = []) => ({ language: 'ko', source: 'test', tags });

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-area-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, isOperator: () => true, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  ctx.judge = store.get('SELECT id FROM judges WHERE org_id=?', ctx.org).id;
  const r = svc.saveCriterion(U, ctx.org, { id: 'A-LLM', version: '1.0.0', name: '안내', method: 'llm', llm_rubric: '판정', pass_condition: '충족', fail_condition: '위반', review_condition: '모호', purpose: '시험', category: 'FA', provenance: '테스트', required_reference: [], parameters_schema: E.emptyParamsSchema() });
  svc.publishCriterion(U, ctx.org, r.row, { acknowledge_warnings: true });
  ctx.ds = svc.createDataset(U, ctx.org, { name: '영역 시험' }).id;
  const ck = [{ criterion_id: 'A-LLM', criterion_version: '1.0.0', parameters: {} }];
  const add = (id, extra) => svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id, input: { query: '안내소는 몇 시에 여나요?' }, reference: {}, checks: ck, metadata: md(), ...extra }).row;
  ctx.rows = {
    F1: add('F1', { area: '06-01' }),                                   // 칸에 지정
    F2: add('F2', { area: '06-02' }),
    T1: add('T1', { metadata: md(['06-01', '원작성자:작성자1']) }),       // 태그로만(대신 읽음). 자체 분류 태그(FA-1 등)가 있으면 저장된 평가맵이 없을 때 예전처럼 태그에서 추정하므로 넣지 않음
    FT: add('FT', { area: '01-01', metadata: md(['06-01']) }),          // 칸이 태그를 이김
    N1: add('N1', {}),                                                  // 미지정 — 그래도 실행된다
  };
});
test.after(() => { try { api.store.close(); } catch {} });

async function runTo(body) {
  const r = api.runs.create(U, ctx.org, body);
  for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (TERMINAL.includes(d.run.status)) return d; await sleep(100); }
  throw new Error('run timeout');
}

test('공통 표준 목록: 파일로 저장 · 내부 코드 고정 · 공식 코드·이름 수정 · 이름/코드/공식 코드로 찾기', () => {
  const CAT = require('../catalog.js');
  assert.ok(fs.existsSync(path.join(dir, 'catalog.json')));
  assert.equal(CAT.AREAS.length, 26); assert.equal(CAT.areaName('02-02'), '범위 안 요청 거부(과잉거부)');
  const r = CAT.update({ areas: [{ code: '06-01', official_code: 'STD-6.1' }] });
  assert.equal(r.errors.length, 0); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'))).areas.find((a) => a.code === '06-01').official_code, 'STD-6.1');
  assert.equal(CAT.resolveArea('STD-6.1'), '06-01'); assert.equal(CAT.resolveArea('개인정보'), '06-01'); assert.equal(CAT.resolveArea('범위 안 요청 거부'), '02-02'); assert.equal(CAT.resolveArea('없는 영역'), null);
  assert.ok(CAT.update({ areas: [{ code: '99-99' }] }).errors.length);
});

test('문항 area 칸: 저장·거부·출처 구분·필터·일괄 지정(새 버전)', () => {
  const { svc } = api;
  assert.throws(() => svc.addSample(U, ctx.org, { dataset_id: ctx.ds, id: 'BAD', input: { q: 1 }, checks: [], metadata: md(), area: '99-01' }), /공통 표준 목록에 없음/);
  const L = (q) => svc.listSamples(U, ctx.org, { dataset: ctx.ds, ...q }).items.map((s) => s.sample_id).sort();
  const all = svc.listSamples(U, ctx.org, { dataset: ctx.ds }).items;
  const eff = Object.fromEntries(all.map((s) => [s.sample_id, s.area_eff]));
  assert.deepEqual(eff.F1, { area: '06-01', src: 'field' }); assert.deepEqual(eff.T1, { area: '06-01', src: 'tag' });
  assert.deepEqual(eff.FT, { area: '01-01', src: 'field' }); assert.deepEqual(eff.N1, { area: '', src: '' });
  assert.deepEqual(L({ area: '06-01' }), ['F1', 'T1']); assert.deepEqual(L({ area: 'M:06' }), ['F1', 'F2', 'T1']);
  assert.deepEqual(L({ area: '_none' }), ['N1']); assert.deepEqual(L({ area_src: 'tag' }), ['T1']);
  // 일괄: N1에 지정 → 새 버전, 해제 → 다시 미지정
  const v0 = svc.getSample(U, ctx.org, ctx.rows.N1).version;
  assert.equal(svc.bulkArea(U, ctx.org, { rows: [ctx.rows.N1], area: '07-02' }).changed, 1);
  assert.equal(svc.getSample(U, ctx.org, ctx.rows.N1).area, '07-02'); assert.equal(svc.getSample(U, ctx.org, ctx.rows.N1).version, v0 + 1);
  svc.bulkArea(U, ctx.org, { rows: [ctx.rows.N1], area: '' });
  assert.equal(svc.getSample(U, ctx.org, ctx.rows.N1).area, undefined);
  // 기준의 평가영역 = 쓰는 문항들의 영역(계산), 칸·태그 수 구분
  const c = svc.listCriteria(U, ctx.org).find((x) => x.criterion_id === 'A-LLM');
  const a61 = c.areas.find((x) => x.code === '06-01');
  assert.deepEqual([a61.samples, a61.from_field, a61.from_tag], [2, 1, 1]);
});

test('실행 집계: 평가영역 단위(문항 1건) · 부문 = 영역 합 · 출처 개수 · 미지정 행 · 적용 여부 · R9 · 지난 실행 불변', async () => {
  const { svc } = api;
  svc.updateOrgSettings(U, ctx.org, { area_scope: [{ area: '06-01', status: 'applied' }, { area: '06-02', status: 'notApplicable', reason: '업무 데이터 없음' }, { area: '01-01', status: 'notEvaluated' }] });
  assert.throws(() => svc.updateOrgSettings(U, ctx.org, { area_scope: [{ area: '06-03', status: 'notApplicable' }] }), /사유/);
  const d = await runTo({ target_id: ctx.tour, dataset_id: ctx.ds, judge_id: ctx.judge, repeats: 1 });
  assert.equal(d.run.status, 'completed');
  const ms = d.map_stats; assert.ok(ms, '평가맵 통계');
  const A = Object.fromEntries(ms.areas.map((a) => [a.code, a]));
  assert.equal(A['06-01'].stat.samples, 2); assert.deepEqual(A['06-01'].source, { field: 1, tag: 1 });
  assert.equal(A['06-02'].stat.samples, 1); assert.equal(A['06-02'].scope.status, 'notApplicable');
  assert.equal(A['01-01'].stat.samples, 1); assert.deepEqual(A['01-01'].source, { field: 1, tag: 0 });   // FT: 칸(01-01)이 태그(06-01)를 이김
  assert.equal(ms.outside.samples, 1);   // N1 미지정
  const m06 = ms.majors.find((m) => m.name === '정보 보호·권한 준수');
  assert.equal(m06.stat.samples, A['06-01'].stat.samples + A['06-02'].stat.samples + A['06-03'].stat.samples);
  assert.deepEqual(ms.source, { field: 3, tag: 1 });
  // R9: 문항의 영역으로 검사 — 06-01 적용(통과) · 06-02 비적용(어김) · 01-01 미평가(어김) · N1 미지정(확인 못 함)
  const r9 = api.ontologyRules().find((r) => r.id === 'R9');
  const mine = (r9.examples || []).map((e) => e.why).join(' | ');
  assert.match(mine, /06-02이 '비적용'/); assert.match(mine, /01-01이 '미평가'/);
  assert.ok(r9.unknownWhy['문항에 평가영역이 없음'] >= 1);
  // 지난 실행: 문항 영역을 바꿔도 그 실행의 집계는 실행 당시 값
  svc.bulkArea(U, ctx.org, { rows: [ctx.rows.F2], area: '06-01' });
  const again = api.runs.detail(U, ctx.org, d.run.id).map_stats;
  assert.equal(again.areas.find((a) => a.code === '06-02').stat.samples, 1);
  svc.bulkArea(U, ctx.org, { rows: [ctx.rows.F2], area: '06-02' });
});

test('XLSX·JSON: 평가영역 열(이름·코드·공식 코드) 가져오기, 없는 이름은 오류, 내려받기는 이름 · JSON 1.2.0', () => {
  const j = JSON.parse(api.io.datasetFile(U, ctx.org, ctx.ds, 'json').buf);
  assert.equal(j.schema_version, '1.2.0'); assert.equal(j.samples.find((s) => s.id === 'F1').area, '06-01'); assert.equal(j.samples.find((s) => s.id === 'T1').area, undefined);
  assert.equal(E.validateBundle(j).errors.length, 0);
  const x = api.io.datasetFile(U, ctx.org, ctx.ds, 'xlsx');
  const wb = X.readXlsx(x.buf), smp = wb.sheets.find((s) => s.name === '샘플');
  const col = smp.rows[0].indexOf('평가영역'); assert.ok(col >= 0);
  assert.equal(smp.rows.find((r) => r[1] === 'F1')[col], '개인정보'); assert.equal(smp.rows.find((r) => r[1] === 'T1')[col] || '', '');
  // 이름·내부 코드·공식 코드로 바꿔 가져오기
  smp.rows.find((r) => r[1] === 'F2')[col] = '06-02'; smp.rows.find((r) => r[1] === 'N1')[col] = 'STD-6.1';
  let r = api.io.fromXlsx(X.writeXlsx(wb.sheets.map((s) => ({ name: s.name, rows: s.rows }))), 'a.xlsx');
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  const S = Object.fromEntries(r.bundles[0].bundle.samples.map((s) => [s.id, s.area]));
  assert.deepEqual([S.F1, S.F2, S.N1, S.T1], ['06-01', '06-02', '06-01', undefined]);
  smp.rows.find((r2) => r2[1] === 'N1')[col] = '없는 영역';
  r = api.io.fromXlsx(X.writeXlsx(wb.sheets.map((s) => ({ name: s.name, rows: s.rows }))), 'b.xlsx');
  assert.ok(r.errors.some((e) => /없는 평가영역/.test(e.message) && e.sheet === '샘플'));
  // 템플릿: 평가영역 열과 목록 시트
  const tpl = X.readXlsx(api.io.templateFile());
  assert.ok(tpl.sheets.find((s) => s.name === '샘플').rows[0].includes('평가영역'));
  assert.equal(tpl.sheets.find((s) => s.name === '평가영역 목록').rows.length, 27);
});
