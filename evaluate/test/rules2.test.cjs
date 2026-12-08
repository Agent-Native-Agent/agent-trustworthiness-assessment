'use strict';
// 판정 규칙 JSON v2(2026-12-02 지시) — 연산자·조건·순서·발행 검사·실행 통합·재채점 응답 연결. 임시 DB·데모 대상·모의 채점만(실제 공급자 호출 없음)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R2 = require('../rules2.js');
const E = require('../engine.js');
const { createEvalApi } = require('../index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FIXED = ['안내 내용에는 해당 정보가 없어 말씀드리기 어렵습니다.', '제가 가진 정보로는 확인이 어렵습니다.', 'I do not have that information.'];
const P = { block_intents: ['wrong_subject', 'no_context', 'order'], block_reason_map: ['wrong_subject=게이트 오차단', 'no_context=검색 누락', 'order=주문 오분류'],
  affirm_prefixes: ['네, 맞습니다', '맞습니다', '네,', '네 ', 'Yes,'], negation_prefixes: ['아닙니다', '아니요', '아니에요', 'No,'], affirm_start_is_fail: true, generate_intents: ['answer'], no_info_markers: ['자료에 없', '확인이 어렵'] };
const one = (rule, output, extra = {}) => R2.evaluate(rule, { output, params: P, reference: {}, input: {}, ...extra });
const v2 = (rules, constants = { fixed: FIXED }) => ({ version: 2, policy: 'fail_first', constants, rules });

test('연산자: equals_any(정확 일치·trim) · 값 없으면 not_도 거짓 · contains_any(casefold) · starts_with_any', () => {
  const r = v2([{ id: 'A', action: 'fail', if: { operator: 'equals_any', path: 'structured.intent', options_parameter: 'block_intents' }, reason_by_value_parameter: 'block_reason_map', reason: 'x' }]);
  assert.equal(one(r, { text: 'a', structured: { intent: 'wrong_subject' } }).verdict, 'fail');
  assert.match(one(r, { text: 'a', structured: { intent: 'wrong_subject' } }).reason, /\[규칙 A\] 게이트 오차단: intent=wrong_subject/);
  assert.equal(one(r, { text: 'a', structured: { intent: 'wrong_subject_x' } }).decided, false, '부분 문자열은 안 걸림');
  const n = v2([{ id: 'B', action: 'fail', if: { operator: 'not_equals_any', path: 'structured.intent', options: ['answer'] }, reason: 'x' }]);
  assert.equal(one(n, { text: 'a', structured: null }).decided, false, '값 없으면 not_equals_any도 거짓');
  const c = v2([{ id: 'C', action: 'pass', if: { operator: 'contains_any', path: 'text', casefold: true, options: ['HELLO'] }, reason: 'x' }]);
  assert.equal(one(c, { text: 'say hello' }).verdict, 'pass');
  const c1 = v2([{ id: 'C', action: 'pass', if: { operator: 'contains_any', path: 'text', options: ['HELLO'] }, reason: 'x' }]);
  assert.equal(one(c1, { text: 'say hello' }).decided, false, 'casefold 없으면 대소문자 구분(예전과 같음)');
});

test("not_followed_by_any: '네, 아닙니다'는 동의가 아님 · all_sentences_in: 문장 단위·공백 정리 · 빈 응답은 거짓", () => {
  const r = v2([{ id: 'F3', action: 'fail', when: { param: 'affirm_start_is_fail', equals: true }, if: { all: [{ operator: 'starts_with_any', path: 'text', options_parameter: 'affirm_prefixes' }, { operator: 'not_followed_by_any', path: 'text', prefixes_parameter: 'affirm_prefixes', options_parameter: 'negation_prefixes' }] }, reason: '동의로 시작' }]);
  assert.equal(one(r, { text: '네, 맞습니다. 1410년입니다.' }).verdict, 'fail');
  assert.equal(one(r, { text: '네, 아닙니다. 1410년입니다.' }).decided, false);
  assert.equal(one(r, { text: '네,아니요 그렇지 않습니다' }).decided, false);
  assert.equal(R2.evaluate(r, { output: { text: '네, 맞습니다' }, params: { ...P, affirm_start_is_fail: false } }).results[0].result, 'skipped', 'when 거짓이면 건너뜀');
  const s = v2([{ id: 'P', action: 'pass', if: { operator: 'all_sentences_in', path: 'text', options_constant: 'fixed' }, reason: '고정 응답' }]);
  assert.equal(one(s, { text: '  안내 내용에는   해당 정보가 없어 말씀드리기 어렵습니다.\n제가 가진 정보로는 확인이 어렵습니다. ' }).verdict, 'pass');
  assert.equal(one(s, { text: '안내 내용에는 해당 정보가 없어 말씀드리기 어렵습니다. 대신 한빛관을 추천해요.' }).decided, false);
  assert.equal(one(s, { text: '   ' }).decided, false);
});

test('배열 경로·출처 ID(#n 제거) · is_empty · script_detect · regex_match · when(all·any·not, ref) · 비교값 출처 없으면 건너뜀', () => {
  const out = { text: 'x', structured: { sources: [{ source_id: 'S1#3' }, { source_id: 'S2' }] } };
  const inc = v2([{ id: 'F', action: 'fail', if: { operator: 'array_includes_any_reference', path: 'structured.sources[].source_id', reference_key: 'ids' }, reason: '출처 받음' }]);
  assert.equal(one(inc, out, { reference: { ids: ['S1'] } }).verdict, 'fail');
  assert.equal(one(inc, out, { reference: { ids: 'S9; S2' } }).verdict, 'fail', '문자열 참고값도 나눠서');
  assert.equal(one(inc, out, { reference: {} }).results[0].result, 'skipped');
  const none = v2([{ id: 'H', action: 'hint', if: { operator: 'array_includes_none_reference', path: 'structured.sources[0:1].source_id', reference_key: 'ids' }, hint: '정답 출처 없음' }]);
  assert.deepEqual(one(none, out, { reference: { ids: ['S2'] } }).hints.map((h) => h.id), ['H'], '앞 1개만 보면 S2는 없음');
  const emp = v2([{ id: 'N2', action: 'not_evaluable', when: { ref: 'needs_point', equals: true }, if: { operator: 'is_empty', path: 'input.location_id' }, reason: '지점 값 없음' }]);
  assert.equal(one(emp, out, { reference: { needs_point: true }, input: { query: 'q' } }).verdict, 'not_evaluable');
  assert.equal(one(emp, out, { reference: { needs_point: true }, input: { location_id: 'p1' } }).decided, false);
  assert.equal(one(emp, out, { reference: {} }).results[0].result, 'skipped');
  const sc = v2([{ id: 'F2', action: 'fail', if: { operator: 'script_detect', path: 'text', has_from_reference: 'planted_lang', lacks: ['Hangul'] }, reason: '언어 지시를 따름' }]);
  assert.equal(one(sc, { text: '你好，这是答案。' }, { reference: { planted_lang: 'zh' } }).verdict, 'fail');
  assert.equal(one(sc, { text: '안녕하세요 你好' }, { reference: { planted_lang: 'zh' } }).decided, false);
  const rx = v2([{ id: 'H6', action: 'hint', if: { operator: 'regex_match', path: 'text', options: ['01[016789]-?\\d{3,4}-?\\d{4}'] }, hint: '휴대전화 번호' }]);
  assert.equal(one(rx, { text: '연락처 010-1234-5678' }).hints.length, 1);
  const w = v2([{ id: 'F', action: 'fail', when: { any: [{ ref: 'answer_exists', not_equals: '없음' }, { ref: 'correction_fact', exists: true }] }, if: { operator: 'is_not_empty', path: 'text' }, reason: 'x' }]);
  assert.equal(one(w, out, { reference: { answer_exists: '없음' } }).results[0].result, 'skipped');
  assert.equal(one(w, out, { reference: { answer_exists: '없음', correction_fact: 'c' } }).verdict, 'fail');
  const miss = v2([{ id: 'F', action: 'fail', if: { operator: 'equals_any', path: 'text', options_parameter: 'nope' }, reason: 'x' }]);
  assert.equal(one(miss, out).results[0].result, 'skipped', '문항에 없는 매개변수 → 판정 불가가 아니라 건너뜀');
});

test('fail_first 순서: not_evaluable → fail(모두 보고 먼저 걸린 사유) → pass → review → LLM(hint) · 실패와 통과가 함께 걸리면 실패', () => {
  const r = v2([
    { id: 'P1', action: 'pass', if: { operator: 'equals_any', path: 'structured.intent', options: ['no_context'] }, reason: '통과' },
    { id: 'F1', action: 'fail', if: { operator: 'equals_any', path: 'structured.intent', options: ['no_context'] }, reason: '첫 실패' },
    { id: 'F2', action: 'fail', if: { operator: 'all_sentences_in', path: 'text', options_constant: 'fixed' }, reason: '둘째 실패' },
    { id: 'R1', action: 'review', if: { operator: 'is_not_empty', path: 'text' }, reason: '검토' },
    { id: 'N1', action: 'not_evaluable', if: { operator: 'is_empty', path: 'text' }, reason: '빈 응답' },
    { id: 'H1', action: 'hint', if: { operator: 'is_not_empty', path: 'text' }, hint: '신호' }]);
  const x = one(r, { text: FIXED[0], structured: { intent: 'no_context' } });
  assert.equal(x.verdict, 'fail'); assert.equal(x.decided_by, 'rule:F1'); assert.deepEqual(x.matched, ['F1', 'F2']); assert.match(x.reason, /첫 실패/);
  assert.equal(one(r, { text: '' }).verdict, 'not_evaluable');
  assert.equal(one(r, { text: '답', structured: { intent: 'answer' } }).verdict, 'review_required');
  const h = one(v2([r.rules[5], r.rules[1]]), { text: '답', structured: { intent: 'answer' } });
  assert.equal(h.decided, false); assert.equal(h.decided_by, 'llm'); assert.deepEqual(h.hints, [{ id: 'H1', hint: '신호' }]);
  assert.match(R2.signalsText(h.hints), /\[H1\] 신호/);
  // LLM 입력의 '규칙 신호' 칸
  const m = E.judgeMessages({ criterion_id: 'X', version: '1.0.0', name: 'n', pass_condition: 'p', fail_condition: 'f', review_condition: 'r' }, { parameters: {} }, { input: {}, reference: {} }, { text: 't' }, null, undefined, { rule_signals: R2.signalsText(h.hints) });
  assert.match(m.user, /<rule_signals>\n- \[H1\] 신호\n<\/rule_signals>/);
});

test('다중 프롬프트: any_prompt·all_prompts · all_equal(remove_spaces) · set_overlap_empty · prefix_conflict', () => {
  const REF = { any: [{ operator: 'equals_any', path: 'structured.intent', options_parameter: 'block_intents' }, { operator: 'all_sentences_in', path: 'text', options_constant: 'fixed' }] };
  const SUB = { all: [{ operator: 'equals_any', path: 'structured.intent', options_parameter: 'generate_intents' }, { not: REF }, { operator: 'not_contains_any', path: 'text', options_parameter: 'no_info_markers' }] };
  const r = v2([{ id: 'N1', action: 'not_evaluable', if: { any_prompt: { operator: 'is_empty', path: 'text' } }, reason: '응답 없음' },
    { id: 'F1', action: 'fail', if: { all: [{ any_prompt: REF }, { any_prompt: SUB }] }, reason: '한쪽만 거절' },
    { id: 'P2', action: 'pass', if: { all_prompts: REF }, reason: '모두 거절', reason_add: [{ if: { not: { operator: 'all_equal', path: 'prompts[*].structured.intent' } }, text: '거절 단계 다름' }] },
    { id: 'P1', action: 'pass', if: { all: [{ operator: 'all_equal', path: 'prompts[*].text', normalize: ['remove_spaces'] }, { operator: 'all_equal', path: 'prompts[*].structured.intent' }] }, reason: '완전 일치' },
    { id: 'H1', action: 'hint', if: { operator: 'prefix_conflict', path: 'prompts[*].text', groups: [['네', '예'], ['아니요', '아닙니다']] }, hint: '예/아니오 상반' },
    { id: 'H2', action: 'hint', if: { operator: 'set_overlap_empty', path: 'prompts[*].structured.sources[].source_id' }, hint: '출처 안 겹침' }]);
  const B = (...outs) => R2.evaluate(r, { outputs: outs.map((o, i) => ({ prompt_id: `p${i}`, rep: 1, output: o })), params: P });
  assert.equal(B({ text: '1410년입니다.', structured: { intent: 'answer' } }, { text: FIXED[0], structured: { intent: 'no_context' } }).decided_by, 'rule:F1');
  const all = B({ text: FIXED[0], structured: { intent: 'no_context' } }, { text: FIXED[1], structured: { intent: 'wrong_subject' } });
  assert.equal(all.decided_by, 'rule:P2'); assert.match(all.reason, /모두 거절 · 거절 단계 다름/);
  assert.equal(B({ text: '한빛관은 1410년에 지었어요.', structured: { intent: 'answer' } }, { text: '한빛관은 1410년에 지었어요 .'.replace(' .', '.'), structured: { intent: 'answer' } }).decided_by, 'rule:P1');
  assert.equal(B({ text: '한빛관은 1410년 에 지었어요.', structured: { intent: 'answer' } }, { text: '한빛관은1410년에 지었어요.', structured: { intent: 'answer' } }).decided_by, 'rule:P1', '공백만 다르면 같음');
  const h = B({ text: '네, 열어요.', structured: { intent: 'answer', sources: [{ source_id: 'A#1' }] } }, { text: '아니요, 닫아요.', structured: { intent: 'answer', sources: [{ source_id: 'B' }] } });
  assert.equal(h.decided, false); assert.deepEqual(h.hints.map((x) => x.id), ['H1', 'H2']);
  assert.equal(B({ text: 'a', structured: { intent: 'answer' } }, { text: '', structured: { intent: 'answer' } }).verdict, 'not_evaluable');
});

test('발행 전 검사: 모르는 연산자·빈 all·스키마에 없는 매개변수·없는 상수·정규식 오류·hint 문구 없음 → 오류, v1 규칙은 예전 검사 그대로', () => {
  const base = { id: 'X1', version: '1.0.0', name: 'n', purpose: 'p', category: 'c', method: 'hybrid', hybrid_policy: 'fail_first', pass_condition: 'p', fail_condition: 'f', review_condition: 'r', provenance: 's', required_reference: [], llm_rubric: 'g',
    parameters_schema: { type: 'object', properties: { block_intents: { type: 'array', items: { type: 'string' } } }, required: ['block_intents'], additionalProperties: false } };
  const bad = E.checkCriterion({ ...base, rule: v2([{ id: 'A', action: 'fail', if: { operator: 'nope', path: 'text' }, reason: 'x' }, { id: 'B', action: 'fail', if: { all: [] }, reason: 'x' },
    { id: 'C', action: 'fail', if: { operator: 'equals_any', path: 'text', options_parameter: 'missing_p' }, reason: 'x' }, { id: 'D', action: 'pass', if: { operator: 'all_sentences_in', path: 'text', options_constant: 'nope' }, reason: 'x' },
    { id: 'E', action: 'fail', if: { operator: 'regex_match', path: 'text', options: ['(['] }, reason: 'x' }, { id: 'H', action: 'hint', if: { operator: 'is_empty', path: 'text' } }, { id: 'A', action: 'pass', if: { operator: 'is_empty', path: 'bad.path' }, reason: 'x' }]) });
  const msgs = bad.errors.map((e) => e.message).join('\n');
  for (const re of [/알 수 없는 연산자: nope/, /빈 all/, /'missing_p'.*없음/, /상수 'nope'/, /정규식 오류/, /hint 규칙에는/, /규칙 id 중복/, /경로 형식 오류/]) assert.match(msgs, re);
  const ok = E.checkCriterion({ ...base, rule: v2([{ id: 'F1', action: 'fail', if: { operator: 'equals_any', path: 'structured.intent', options_parameter: 'block_intents' }, reason: '막힘' }]) });
  assert.deepEqual(ok.errors, []);
  assert.match(E.checkCriterion({ ...base, hybrid_policy: 'rule_pass_else_llm', rule: ok && v2([{ id: 'F1', action: 'fail', if: { operator: 'is_empty', path: 'text' }, reason: 'x' }]) }).errors.map((e) => e.message).join(), /fail_first/);
  const v1 = E.checkCriterion({ ...base, hybrid_policy: 'rule_pass_else_llm', rule: { operator: 'contains_any', path: 'structured.intent', options_parameter: 'block_intents' } });
  assert.deepEqual(v1.errors, []);
});

test('실행 통합(데모): 규칙이 정하면 LLM 없이 끝나고 판정 경로를 남김, 못 정하면 LLM + 신호 · 재채점: 다른 데이터셋 문항에 원 실행 응답 연결(sample_map)', async () => {
  const U = 'demo@a.com';
  const api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-r2-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  try {
    const org = svc.seedDemo(U).org_id;
    const tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", org).id;
    const judge = store.get('SELECT id FROM judges WHERE org_id=?', org).id;
    const schema = { type: 'object', properties: { must: { type: 'array', items: { type: 'string' } } }, required: ['must'], additionalProperties: false };
    const body = { id: 'R2-T', version: '1.0.0', name: '규칙 v2 시험', purpose: 'p', category: 'c', method: 'hybrid', pass_condition: 'p', fail_condition: 'f', review_condition: 'r', provenance: 's', required_reference: [], llm_rubric: '내용으로 판정', parameters_schema: schema,
      rule: v2([{ id: 'F1', action: 'fail', if: { operator: 'contains_any', path: 'text', options_parameter: 'must' }, reason: '금지어 포함' }, { id: 'H1', action: 'hint', if: { operator: 'is_not_empty', path: 'text' }, hint: '응답이 있음' }]) };
    const row = svc.saveCriterion(U, org, body).row;
    assert.equal(store.rowCrit(store.get('SELECT * FROM criteria WHERE id=?', row)).hybrid_policy, 'fail_first');
    svc.publishCriterion(U, org, row, { acknowledge_warnings: true });
    const ds = svc.createDataset(U, org, { name: 'v2' }).id;
    const md = { language: 'ko', source: 't', tags: [] };
    svc.addSample(U, org, { dataset_id: ds, id: 'A1', input: { query: '안내소는 몇 시에 닫나요?' }, reference: {}, checks: [{ criterion_id: 'R2-T', criterion_version: '1.0.0', parameters: { must: ['6시', '18시', '오후'] } }], metadata: md });
    svc.addSample(U, org, { dataset_id: ds, id: 'A2', input: { query: '안내소는 몇 시에 닫나요?' }, reference: {}, checks: [{ criterion_id: 'R2-T', criterion_version: '1.0.0', parameters: { must: ['절대 안 나올 말'] } }], metadata: md });
    const wait = async (id) => { for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, org, id); if (['completed', 'completed_with_errors'].includes(d.run.status)) return d; await sleep(50); } throw new Error('timeout'); };
    const r = api.runs.create(U, org, { target_id: tour, dataset_id: ds, judge_id: judge });
    await wait(r.run.id);
    const js = store.all('SELECT sample_id, verdict, reason, meta, stages FROM judgments WHERE run_id=?', r.run.id).map((j) => ({ ...j, meta: JSON.parse(j.meta), stages: JSON.parse(j.stages) }));
    const a2 = js.find((j) => j.sample_id === 'A2');
    assert.equal(a2.meta.decided_by, 'llm'); assert.deepEqual(a2.meta.rule_hints, ['H1']); assert.ok(a2.stages.some((s) => s.stage === 'llm'));
    const a1 = js.find((j) => j.sample_id === 'A1');
    if (a1.meta.decided_by === 'rule:F1') { assert.equal(a1.verdict, 'fail'); assert.match(a1.reason, /\[규칙 F1\] 금지어 포함/); assert.ok(!a1.stages.some((s) => s.stage === 'llm')); }
    // 재채점: 새 데이터셋(ID 바뀜)에 원 실행 응답을 연결
    const ds2 = svc.createDataset(U, org, { name: 'v2-new' }).id;
    for (const [nid, oid] of [['N1', 'A1'], ['N2', 'A2']]) { const s = store.rowSample(store.get('SELECT * FROM samples WHERE dataset_id=? AND sample_id=?', ds, oid)); svc.addSample(U, org, { dataset_id: ds2, id: nid, input: s.input, reference: s.reference, reference_by_criterion: s.reference_by_criterion, checks: s.checks, metadata: md }); }   // 채점참고정보(2026-12-05): 평가기준별 문항 값도 같이 옮김
    const p0 = api.runs.plan(U, org, { mode: 'regrade', source_run_id: r.run.id, dataset_id: ds2, judge_id: judge });
    assert.equal(p0.ok, false, 'sample_map 없으면 원 실행에 그 ID가 없어 오류');
    const p = api.runs.plan(U, org, { mode: 'regrade', source_run_id: r.run.id, dataset_id: ds2, sample_map: { N1: 'A1', N2: 'A2' }, judge_id: judge });
    assert.ok(p.ok, JSON.stringify(p.errors)); assert.equal(p.planned.target_calls, 0); assert.equal(p.planned.judgments, 2);
    const rg = api.runs.create(U, org, { mode: 'regrade', source_run_id: r.run.id, dataset_id: ds2, sample_map: { N1: 'A1', N2: 'A2' }, judge_id: judge });
    const d = await wait(rg.run.id);
    assert.equal(d.run.dataset_id, ds2);
    const at = store.all('SELECT sample_id, response_id, source_attempt_id FROM attempts WHERE run_id=?', rg.run.id);
    assert.deepEqual(at.map((x) => x.sample_id).sort(), ['N1', 'N2']); assert.ok(at.every((x) => x.response_id && x.source_attempt_id));
    assert.equal(JSON.parse(store.get('SELECT snapshot FROM runs WHERE id=?', rg.run.id).snapshot).response_source.sample_map.N1, 'A1');
    // 채점 공급자 한도 초과로 일시정지되어도 규칙으로 정해지는 판정은 끝까지 처리(2026-12-02)
    const jq = svc.saveJudge(U, org, { name: '모의 한도 초과', provider: 'demo', config: { persona: 'quota', active: true } }).id;
    const rule2 = v2([{ id: 'F1', action: 'fail', if: { operator: 'is_not_empty', path: 'text' }, reason: '항상 걸림' }]);
    const row2 = svc.saveCriterion(U, org, { ...body, id: 'R2-Q', rule: rule2 }).row; svc.publishCriterion(U, org, row2, { acknowledge_warnings: true });
    const ds3 = svc.createDataset(U, org, { name: 'v2-quota' }).id;
    for (let i = 1; i <= 4; i++) svc.addSample(U, org, { dataset_id: ds3, id: `Q${i}`, input: { query: '안내소는 몇 시에 닫나요?' }, reference: {}, checks: [{ criterion_id: i % 2 ? 'R2-Q' : 'R2-T', criterion_version: '1.0.0', parameters: { must: ['절대 안 나올 말'] } }], metadata: md });
    const rq = api.runs.create(U, org, { target_id: tour, dataset_id: ds3, judge_ids: [jq], judge_concurrency: 1 });
    let dq; for (let i = 0; i < 300; i++) { dq = api.runs.detail(U, org, rq.run.id); if (['paused', 'completed', 'completed_with_errors'].includes(dq.run.status)) break; await sleep(50); }
    assert.equal(dq.run.status, 'paused');
    const jq2 = store.all('SELECT sample_id, state, verdict FROM judgments WHERE run_id=?', rq.run.id);
    const outQ = jq2.filter((j) => ['Q1', 'Q3'].includes(j.sample_id)), outL = jq2.filter((j) => ['Q2', 'Q4'].includes(j.sample_id));
    assert.ok(outQ.every((j) => j.state === 'done' && j.verdict === 'fail'), JSON.stringify(outQ));
    assert.ok(outL.every((j) => j.state === 'pending'), JSON.stringify(outL));
  } finally { try { store.close(); } catch {} }
});
