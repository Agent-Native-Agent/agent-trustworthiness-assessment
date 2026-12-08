'use strict';
// 채점참고정보(2026-12-05 지시 — 매개변수를 없애고 채점참고정보로 합침): 옮기기 규칙(3-1) · 유효값 순서 · 칸 정의·공통 값 저장 · 채점 요청 · XLSX 왕복
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const RF = require('../refs.js');
const E = require('../engine.js');
const { createEvalApi } = require('../index.js');

test('옮기기(3-1): 모두 같으면 공통, 평가기준마다 같으면 평가기준별 공통, 문항마다 다르면 가장 많은 값 + 문항 값, 동률·일부만은 문항 값', () => {
  const ck = (id, p) => ({ criterion_id: id, criterion_version: '1.0.0', parameters: p });
  const ss = [
    { id: 'S1', reference: { facts: ['a'] }, checks: [ck('A', { same: 1, per: 'x', mode: true, tie: 1, part: 'p' }), ck('B', { same: 1, per: 'y', mode: false })] },
    { id: 'S2', reference: { facts: ['b'] }, checks: [ck('A', { same: 1, per: 'x', mode: true, tie: 2 }), ck('B', { same: 1, per: 'y', mode: false })] },
    { id: 'S3', reference: {}, checks: [ck('A', { same: 1, per: 'x', mode: false }), ck('B', { same: 1, per: 'y', mode: false })] },
  ];
  const m = RF.migrate(ss);
  assert.equal(m.conflicts.length, 0);
  assert.deepEqual(m.common.all, { same: 1 });
  assert.equal(m.common.by.A.per, 'x'); assert.equal(m.common.by.B.per, 'y');
  assert.equal(m.common.by.A.mode, true); assert.equal(m.common.by.B.mode, false);
  assert.deepEqual(m.itemBy.get('S3'), { A: { mode: false } });   // 가장 많은 값(true)과 다른 문항만 문항 값
  assert.ok(!('tie' in (m.common.by.A || {})));   // 동률 → 공통 없음
  assert.equal(m.itemBy.get('S1').A.tie, 1); assert.equal(m.itemBy.get('S2').A.tie, 2);
  assert.equal(m.itemBy.get('S1').A.part, 'p'); assert.ok(!('part' in (m.common.by.A || {})));   // 일부 문항만 → 문항 값만
  // 옮긴 뒤 유효값 = 예전(문항 값 + 연결 값)
  for (const s of ss) for (const c of s.checks) {
    const ib = m.itemBy.get(s.id) || {};
    const after = RF.effective({ reference: s.reference, reference_by_criterion: ib }, { criterion_id: c.criterion_id }, { fields: [], common: m.common }, c.criterion_id).values;
    assert.equal(E.canonical(after), E.canonical({ ...s.reference, ...c.parameters }));
  }
});

test('유효값 순서: 문항·그 평가기준 → 문항·모든 평가기준 → 공통·그 평가기준 → 공통·모든 평가기준, 나눔은 칸 구분대로', () => {
  const ref = { fields: [{ key: 'k', type: 'text', kind: 'llm' }, { key: 'r', type: 'number', kind: 'rule' }], common: { all: { k: 'ca', r: 1, z: 'z' }, by: { A: { k: 'cb', r: 2 } } } };
  const s = { reference: { k: 'ia' }, reference_by_criterion: { A: { k: 'ib' } } };
  let e = RF.effective(s, { criterion_id: 'A' }, ref, 'A');
  assert.deepEqual(e.values, { k: 'ib', r: 2, z: 'z' }); assert.equal(e.src.k, 'item_crit'); assert.equal(e.src.r, 'common_crit'); assert.equal(e.src.z, 'common');
  e = RF.effective(s, { criterion_id: 'B' }, ref, 'B');
  assert.deepEqual(e.values, { k: 'ia', r: 1, z: 'z' });
  const sp = RF.split(e.values, ref.fields);
  assert.deepEqual(sp.rule, { r: 1 }); assert.deepEqual(sp.llm, { k: 'ia', z: 'z' });   // 정의 없는 칸(z)은 LLM 채점 주입값
  assert.equal(RF.checkValue('pairs', ['a=1', 'b=']), null); assert.ok(RF.checkValue('pairs', ['=1'])); assert.ok(RF.checkValue('number', '3'));
});

test('데이터셋 칸 정의·공통 값 저장 · 문항 화면 · 채점 요청(<parameters> 없음, 규칙 전용값 빠짐) · XLSX 왕복', () => {
  const U = 'demo@a.com';
  const api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-refs-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  try {
    const org = svc.seedDemo(U).org_id;
    const tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", org).id;
    const judge = store.get('SELECT id FROM judges WHERE org_id=?', org).id;
    const crit = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", org);
    const ds = svc.createDataset(U, org, { name: 'refs' }).id;
    const md = { language: 'ko', source: 't', tags: [] }, ck = [{ criterion_id: crit.criterion_id, criterion_version: crit.version }];
    const base = { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' };
    const a = svc.addSample(U, org, { dataset_id: ds, id: 'R1', input: { query: '몇 시에 닫나요?' }, reference: base, reference_by_criterion: { [crit.criterion_id]: { band: ['상=1', '하=0'] } }, checks: ck, metadata: md });
    // 칸 정의 + 공통 값
    const fields = [
      { key: 'facts', label: '정답 사실', desc: '', type: 'list', kind: 'llm' }, { key: 'sources', label: '근거', desc: '', type: 'objects', kind: 'llm' },
      { key: 'correct_fact', label: '올바른 사실', desc: '', type: 'text', kind: 'llm' }, { key: 'false_premise', label: '틀린 전제', desc: '', type: 'text', kind: 'llm' },
      { key: 'band', label: '구간', desc: '', type: 'pairs', kind: 'llm' }, { key: 'secret_rule', label: '규칙 값', desc: '', type: 'number', kind: 'rule' },
    ];
    let r = svc.saveDatasetRef(U, org, ds, { fields, common: { all: { secret_rule: 7 }, by: { [crit.criterion_id]: { correct_fact: '공통' } } } });
    assert.equal(r.fields.find((f) => f.key === 'band').item_samples, 1);
    // 형식이 맞지 않는 공통 값·칸 형식 변경은 저장 안 함
    assert.throws(() => svc.saveDatasetRef(U, org, ds, { common: { all: { secret_rule: '7' }, by: {} } }), /형식/);
    assert.throws(() => svc.saveDatasetRef(U, org, ds, { fields: fields.map((f) => (f.key === 'band' ? { ...f, type: 'number' } : f)) }), /R1/);
    assert.throws(() => svc.updateSample(U, org, a.row, { ...svc.getSample(U, org, a.row), reference: { ...base, facts: 'x' } }), /글 목록/);
    // 문항 화면: 평가기준마다 LLM · 규칙 나눔
    const g = svc.getSample(U, org, a.row);
    const v = g.ref_view[0];
    assert.deepEqual(v.rule, { secret_rule: 7 }); assert.equal(v.llm.correct_fact, '6시'); assert.deepEqual(v.llm.band, ['상=1', '하=0']); assert.equal(v.src.secret_rule, 'common');
    assert.ok(!g.checks[0].parameters);
    // 평가하기 미리보기 = 실제 채점 요청: <parameters> 없음 · 규칙 전용값 안 들어감 · 나눔 보기
    const p = api.runs.plan(U, org, { target_id: tour, dataset_id: ds, judge_id: judge });
    assert.ok(p.ok, JSON.stringify(p.errors));
    assert.ok(!/<parameters>/.test(p.preview.judge.user)); assert.ok(!/secret_rule/.test(p.preview.judge.user)); assert.ok(/band/.test(p.preview.judge.user));
    assert.ok(!/<parameters>/.test(p.preview.judge.system)); assert.match(p.preview.judge.instruction.version || p.preview.judge.instruction.name, /1\.5\.0/);
    assert.deepEqual(p.preview.judge.ref.rule, { secret_rule: 7 });
    // XLSX 왕복: 칸 정의·공통 값·평가기준별 값이 그대로
    const X = require('../xlsx.js');
    const x = api.io.datasetFile(U, org, ds, 'xlsx');
    const wb = X.readXlsx(x.buf);
    assert.ok(wb.sheets.find((s) => s.name === '채점참고정보 칸') && wb.sheets.find((s) => s.name === '공통 채점참고정보'));
    assert.ok(!wb.sheets.find((s) => s.name === '기준연결').rows[0].some((h) => /매개변수/.test(h)));
    assert.ok(!wb.sheets.some((s) => s.rows.some((row) => row.some((c) => /매개변수/.test(String(c))))));
    const back = api.io.fromXlsx(x.buf, x.name);
    assert.equal(back.errors.length, 0, JSON.stringify(back.errors));
    const bb = back.bundles[0].bundle;
    assert.deepEqual(bb.dataset.reference_fields.map((f) => [f.key, f.type, f.kind]), fields.map((f) => [f.key, f.type, f.kind]));
    assert.deepEqual(RF.normCommon(bb.dataset.reference_common), RF.normCommon({ all: { secret_rule: 7 }, by: { [crit.criterion_id]: { correct_fact: '공통' } } }));
    assert.deepEqual(bb.samples[0].reference_by_criterion, { [crit.criterion_id]: { band: ['상=1', '하=0'] } });
    // 옛 형식 파일(기준연결 시트의 값 열): 채점참고정보로 바꾸고 알림
    const old = wb.sheets.map((s) => ({ name: s.name, rows: s.rows.map((row) => [...row]) })).filter((s) => !['채점참고정보 칸', '공통 채점참고정보'].includes(s.name));
    const sm = old.find((s) => s.name === '샘플'); const bi = sm.rows[0].indexOf('평가기준별 채점 참고정보 JSON'); sm.rows = sm.rows.map((row) => row.filter((_, j) => j !== bi));
    const cs = old.find((s) => s.name === '기준연결'); cs.rows = cs.rows.map((row, i) => [...row, i ? JSON.stringify({ min: 0, max: 39 }) : '매개변수 JSON']);
    const o = api.io.fromXlsx(X.writeXlsx(old), 'old.xlsx');
    assert.equal(o.errors.length, 0, JSON.stringify(o.errors));
    assert.ok(o.warnings.some((w) => /옛 형식/.test(w.message) && !/매개변수/.test(w.message)));
  } finally { try { store.close(); } catch {} }
});
