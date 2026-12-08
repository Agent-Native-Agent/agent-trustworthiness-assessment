'use strict';
// 규칙 표(2026-12-08 지시): ui.js의 규칙 표시 함수가 엔진의 연산자를 모두 한글로 풀고, 모르는 연산자는 숨기지 않으며, JSON 오류 위치를 맞게 찾는지
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const path = require('node:path');
const R2 = require('../rules2.js'); const E = require('../engine.js');
const src = fs.readFileSync(path.join(__dirname, '../ui/ui.js'), 'utf8');
const a = src.indexOf('  const RV_ACT ='), b = src.indexOf('  // 기준 상세(2026-11-24 개편)');
const api = new Function(`
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const badge = (c, t) => '<span class="' + c + '">' + esc(t) + '</span>'; const rfIsObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x); const rfTipText = (f) => f.desc || ''; const reqRefs = (c) => c.required_reference || [];
  ${src.slice(a, b)}
  return { RV_FMT, RV_FMT_DEF, RV_FACTS, rvRuleKeys, rvMentions, rvRefUse, RV_OPS, rvRules, rvCond, rvFromText, jsonErrAt };`)();
const text = (h) => h.replace(/<button[^>]*>|<\/button>|<\/?(span|b|code|details|summary|mark)\b[^>]*>/g, '').replace(/<[^>]+>/g, '\n').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\n+/g, '\n').trim();
const F = { fields: [{ key: 'gate_intents', label: '바로 통과 경로', desc: '도움말' }], constants: { c17: ['가', '나'] } };

test('엔진의 모든 연산자에 한글 표현이 있음', () => {
  assert.deepStrictEqual(Object.keys(api.RV_OPS).sort(), [...R2.OPS].sort());
  for (const op of R2.OPS) { const t = text(api.rvCond({ operator: op, path: 'text', options: ['x'], prefixes: ['y'], reference_key: 'k', groups: [['a'], ['b']], has: ['Han'] }, F)); assert.match(t, /[가-힣]/); assert.ok(!t.startsWith(op), op); }
  for (const op of E.RULE_OPS) { const t = text(api.rvRules({ operator: op, path: 'structured.x', expected_parameter: 'e', options_parameter: 'o', min_parameter: 'a', max_parameter: 'b' }, { fields: [], method: 'rule' }).html); assert.ok(!new RegExp(`\\n${op}`).test(t), op); }
});
test('지시 예시 문장', () => {
  const c = (x) => text(api.rvCond(x, F));
  assert.strictEqual(c({ operator: 'is_empty', path: 'text' }), '응답 본문이 비어 있음');
  assert.strictEqual(c({ operator: 'equals_any', path: 'structured.intent', options_reference: 'gate_intents' }), '응답 경로가 [바로 통과 경로](gate_intents) 중 하나');
  assert.strictEqual(c({ operator: 'equals_any', path: 'structured.intent', options_reference: 'etc' }), '응답 경로가 [etc] 중 하나');
  assert.strictEqual(c({ operator: 'all_sentences_in', path: 'text', options_constant: 'c17' }), '응답의 모든 문장이 [c17](2개)에 있음');
  assert.strictEqual(c({ any: [{ operator: 'is_empty', path: 'text' }, { ref: 'z', equals: true }] }), '응답 본문이 비어 있음\n또는\n[z] 값이 예');
});
test('모르는 연산자·항목은 그대로 표시 · 글은 이스케이프', () => {
  const t = text(api.rvCond({ operator: 'brand_new', path: 'text', foo: 3 }, F)); assert.ok(t.includes('brand_new') && t.includes('path="text"') && t.includes('foo=3'));
  assert.ok(text(api.rvCond({ operator: 'is_empty', path: 'text', foo: 3 }, F)).includes('foo=3'));
  assert.ok(!api.rvCond({ operator: 'equals_any', path: 'text', options: ['<img>'] }, F).includes('<img>'));
});
test('표 순서 = 엔진 적용 순서', () => {
  const mk = (id, action) => ({ id, action, if: { operator: 'is_empty', path: 'structured.none.x', foo: 1 }, reason: 'r', hint: 'h' });
  const rule = { version: 2, rules: [mk('H1', 'hint'), mk('R1', 'review'), mk('P1', 'pass'), mk('F2', 'fail'), mk('N1', 'not_evaluable'), mk('F1', 'fail')] };
  rule.rules.forEach((r) => { r.if = { operator: 'is_not_empty', path: 'text' }; });
  const ids = [...api.rvRules(rule, { fields: [], method: 'hybrid' }).html.matchAll(/<td class="mono">([^<]+)<\/td>/g)].map((m) => m[1]);
  assert.deepStrictEqual(ids, R2.evaluate(rule, { output: { text: '' } }).results.map((x) => x.id));
});
test('JSON 오류 위치', () => {
  const good = JSON.stringify({ version: 2, rules: [{ id: 'A', x: [1, -2.5e3, true, null, 'a\\"\n'] }] }, null, 2); assert.strictEqual(api.jsonErrAt(good), null);
  for (const [s, pos] of [['{"a":1,}', 7], ['{"a": x}', 6], ['[1 2]', 3], ['{"a":1', 6], ['[1,]', 3], ['{a:1}', 1], ['{"a":"b\n"}', 7], ['{} x', 3], ['', 0], ['{"a":01}', 6]]) { assert.throws(() => JSON.parse(s)); assert.strictEqual(api.jsonErrAt(s).pos, pos, s); }
  for (let i = 0; i < good.length; i++) { const s = good.slice(0, i) + good.slice(i + 1); let ok = true; try { JSON.parse(s); } catch { ok = false; } assert.strictEqual(api.jsonErrAt(s) === null, ok, `${i}`); }   // 한 글자씩 지워도 JSON.parse와 판단이 같음
  assert.match(api.rvFromText('{\n "version": 2,\n "rules": [,]\n}', F), /3번째 줄 12번째 글자/);
  assert.match(api.rvFromText('{"version":2,"rules":[{"id":"F1"}]}', F), /rules\[0\]\(F1\)/);
});
test('채점참고정보를 쓰이는 곳별로: 규칙이 읽는 칸 · LLM 지침이 가리키는 칸 · 경고', () => {
  const rule = { version: 2, constants: { ref: ['no'] }, rules: [{ id: 'F1', action: 'fail', when: { all: [{ ref: 'w1', equals: 'x' }, { not: { param: 'w2', exists: true } }] }, if: { any_prompt: { any: [{ operator: 'equals_any', path: 'text', options_reference: 'o1' }, { operator: 'not_followed_by_any', path: 'text', prefixes_parameter: 'p1', options: ['ref'] }, { operator: 'array_includes_any_reference', path: 'reference.q1', reference_key: 'k1' }, { operator: 'script_detect', path: 'text', has_from_reference: 'h1', lacks_constant: 'c' }] } }, reason_by_value_reference: 'm1', reason_by_value: { ref: 'no' }, reason_cases: [{ if: { operator: 'equals_reference', path: 'text', reference_key: 'rc' }, reason: 'r' }] }] };
  assert.deepStrictEqual(api.rvRuleKeys(rule).sort(), ['h1', 'k1', 'm1', 'o1', 'p1', 'q1', 'rc', 'w1', 'w2']);
  assert.deepStrictEqual(api.rvRuleKeys({ operator: 'number_range', path: 'structured.x', min_parameter: 'lo', max_parameter: 'hi' }), ['lo', 'hi']);
  const M = api.rvMentions; assert.ok(M('reference.sources를 본다', 'sources') && M('parameters.sources.', 'sources') && M('sources와 facts', 'facts')); assert.ok(!M('structured.sources는', 'sources') && !M('my_sources', 'sources') && !M('answer_source_ids', 'answer_source_id'));
  const fields = [{ key: 'A', kind: 'llm' }, { key: 'R', kind: 'rule' }, { key: 'Z', kind: 'rule' }, { key: 'N', kind: 'llm' }], c = { method: 'hybrid', rule: { operator: 'contains_any', path: 'text', options_parameter: 'O' }, llm_rubric: 'reference.N과 R을 비교', required_reference: ['A', 'O', 'Z'] };
  const u = api.rvRefUse(c, { ds: true, fields }); assert.deepStrictEqual([u.rule, u.llm, u.a, u.b], [['O'], ['A', 'O', 'N'], ['R'], ['A', 'Z']]);
  const n = api.rvRefUse(c, { ds: false, fields: [] }); assert.deepStrictEqual([n.llm, n.a, n.b], [[], [], ['A', 'Z']]);
});
test('확인 결과 계산에만 쓰는 필수 칸은 경고가 아니라 계산용(2026-12-08 보완)', () => {
  const rf = (kind) => ({ ds: true, fields: [{ key: 'order_texts', kind }, { key: 'zz', kind: 'rule' }] }), c = { method: 'hybrid', rule: { operator: 'contains_any', path: 'text', options_parameter: 'O' }, llm_rubric: 'g', required_reference: ['O', 'order_texts', 'zz'] };
  const r = (c1, fx) => { const u = api.rvRefUse(c1, fx); return [u.calc, u.b]; };
  assert.deepStrictEqual(r(c, rf('rule')), [['order_texts'], ['zz']]); assert.deepStrictEqual(r(c, { ds: false, fields: [] }), [['order_texts'], ['zz']]);
  assert.deepStrictEqual(r(c, rf('llm')), [[], ['order_texts', 'zz']]); assert.deepStrictEqual(r({ ...c, method: 'rule' }, rf('rule')), [[], ['order_texts', 'zz']]);   // LLM 채점 주입값·규칙만 쓰는 기준은 확인 결과를 계산하지 않음
  const d = { ...c, rule: { version: 2, rules: [{ id: 'F', action: 'fail', if: { operator: 'detect_format', path: 'text', types_reference: 'T' }, reason: 'r' }] }, required_reference: ['T', 'allowed_contacts'] };
  const u = api.rvRefUse({ ...d, rule: { version: 2, rules: [{ ...d.rule.rules[0], if: { ...d.rule.rules[0].if, default_types: ['contact'] } }] } }, { ds: true, fields: [] }); assert.deepStrictEqual(u.defs, { T: [['contact']] }); assert.deepStrictEqual(u.auto, ['allowed_contacts', 'exclude_input_values', 'custom_formats']);
  assert.deepStrictEqual(api.rvRefUse(d, { ds: true, fields: [] }).rule, ['T', 'allowed_contacts', 'exclude_input_values', 'custom_formats']); assert.deepStrictEqual(r(d, { ds: true, fields: [] }), [[], []]);
});
test('확인 결과에 쓰는 칸 표 = rules2 FACTS', () => {
  const want = {}; for (const f of R2.FACTS) for (const k of [...(f.need || []), ...(f.any || []), ...(f.tag ? [f.tag] : []), ...(f.key === 'affirm' ? ['negation_prefixes'] : [])]) (want[k] = want[k] || []).push(f.label);
  assert.deepStrictEqual(api.RV_FACTS, want);
});
module.exports = { api, text };
