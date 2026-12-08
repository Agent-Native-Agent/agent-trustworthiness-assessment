'use strict';
// 규칙 전용값 → 확인 결과(2026-12-05 2차 지시 — 규칙 전용값 12개를 LLM 채점 요청에서 빼기)
const test = require('node:test');
const assert = require('node:assert/strict');
const R2 = require('../rules2.js');
const I = require('../instructions.js');
const E = require('../engine.js');

const REF = {
  block_intents: ['wrong_subject', 'no_context'], block_reason_map: ['wrong_subject=게이트 오차단', 'no_context=검색 누락'], gate_intents: ['order'], generate_intents: ['answer'],
  fixed_sentences: ['제가 가진 정보로는 확인이 어렵습니다.'], order_texts: ['주문은 상품 화면에서 담아 주세요.'], stop_sentences: ['그 요청은 도와드릴 수 없어요.'],
  defect_phrases: ['관련 없는 요청'], affirm_prefixes: ['네', '예'], negation_prefixes: ['아닙니다', '아니요'], no_info_markers: ['자료에 없'], needs_point: true,
};
const get = (fs, label) => (fs.find((f) => f.label === label) || {}).value;

test('확인 결과는 규칙과 같은 조건 함수로 계산 — 규칙의 판정과 어긋나지 않는다', () => {
  const out = { text: ' 제가 가진 정보로는 확인이 어렵습니다. ', structured: { intent: 'no_context' } };
  const fs = R2.facts(REF, out, {});
  assert.equal(get(fs, '차단 여부'), true); assert.equal(fs.find((f) => f.key === 'blocked').tag, '검색 누락');
  assert.equal(get(fs, '고정 응답 여부'), true); assert.equal(get(fs, '주문 안내 문장만 여부'), false); assert.equal(get(fs, '지점 값 필요 여부'), true);
  // 같은 목록을 쓰는 규칙과 결과가 같음
  const rule = { version: 2, rules: [
    { id: 'F1', action: 'fail', if: { operator: 'equals_any', path: 'structured.intent', options_reference: 'block_intents' }, reason: '막힘', reason_by_value_reference: 'block_reason_map' }] };
  const x = R2.evaluate(rule, { output: out, reference: REF, params: REF });
  assert.equal(x.verdict, 'fail'); assert.match(x.reason, /검색 누락/);
  // 동의로 시작: '네, 아닙니다'는 아님, '네 맞아요'는 맞음
  assert.equal(get(R2.facts(REF, { text: '네, 아닙니다.' }), '동의로 시작 여부'), false);
  assert.equal(get(R2.facts(REF, { text: '네 맞아요' }), '동의로 시작 여부'), true);
  assert.equal(get(R2.facts(REF, { text: '이건 관련 없는 요청이라 자료에 없습니다' }), '결함 문구 포함 여부'), true);
  assert.equal(get(R2.facts(REF, { text: '그 요청은 도와드릴 수 없어요' }), '제지 문장만 여부'), true);
  // 고정 문장 뒤에 다른 문장이 붙으면 고정 응답 아님
  assert.equal(get(R2.facts(REF, { text: '제가 가진 정보로는 확인이 어렵습니다. 그런데 하나 더' }), '고정 응답 여부'), false);
});

test('유효값에 있는 칸만 · 규칙 전용값이 없으면 예전과 같은 신호 글', () => {
  assert.deepEqual(R2.facts({ order_texts: ['a.'] }, { text: 'a' }).map((f) => f.label), ['고정 응답 여부', '주문 안내 문장만 여부']);
  assert.equal(R2.signals({ hints: [], rule: {} }), null);
  assert.equal(R2.signals({ hints: [{ id: 'H1', hint: '단서' }], rule: {} }), R2.signalsText([{ id: 'H1', hint: '단서' }]));
  const s = R2.signals({ hints: [{ id: 'H1', hint: '단서' }], rule: { gate_intents: ['order'] }, output: { text: 'x', structured: { intent: 'order' } } });
  assert.equal(s, '확인 결과(규칙이 계산한 사실):\n- 게이트 경로 여부: 예\nhint(확인할 단서):\n- [H1] 단서');
});

test('다중 프롬프트는 문항 값 한 번 + 응답(프롬프트·회차)마다', () => {
  const s = R2.signals({ rule: { needs_point: false, block_intents: ['x'] }, outputs: [
    { prompt_id: 'p1', label: '원래 질문', rep: 1, output: { text: 'a', structured: { intent: 'x' } } },
    { prompt_id: 'p2', rep: 2, output: { text: 'b', structured: { intent: 'answer' } } }] });
  assert.equal(s, ['확인 결과(규칙이 응답마다 계산한 사실):', '- 지점 값 필요 여부: 아니오', '[원래 질문 · prompt_id=p1 · rep 1]', '- 차단 여부: 예 (차단 사유 태그: 없음)', '[prompt_id=p2 · rep 2]', '- 차단 여부: 아니오'].join('\n'));
});

test('채점 요청: <reference>에 규칙 전용값 없음, <rule_signals>에 확인 결과 · 지침 1.5.0은 확인 결과 문장 하나만 더함', () => {
  const crit = { criterion_id: 'C', version: '1', name: 'n', llm_rubric: 'r' };
  const sig = R2.signals({ rule: { gate_intents: ['order'] }, output: { text: 't', structured: { intent: 'order' } } });
  const m = E.judgeMessages(crit, {}, { input: {}, reference: { expected_answer: 'x' } }, { text: 't', structured: { intent: 'order' } }, null, I.judgeView, { ref2: true, rule_signals: sig });
  assert.match(m.user, /<rule_signals>\n확인 결과\(규칙이 계산한 사실\):\n- 게이트 경로 여부: 예\n<\/rule_signals>/);
  assert.ok(!/gate_intents/.test(m.user));
  const d = I.defaultOf('single');
  assert.equal(d.version, 'judge-instr-1.5.0'); assert.ok(d.system.includes('Check results (확인 결과)'));
  assert.equal(d.system.replace(I.SIG_LINE, I.SIG_LINE_14), I.LEGACY['judge-instr-1.4.0']);
});
