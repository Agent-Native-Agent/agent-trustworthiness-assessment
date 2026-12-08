'use strict';
// 형식 탐지 detect_format(2026-12-08 지시 3/4) — 유형별 검증 표본 · 규칙 연결 · 가림 · 시간 제한. 표본은 모두 지어낸 값(카드는 공개 시험 번호). 실제 공급자 호출 없음
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const D = require('../detect.js'); const R2 = require('../rules2.js'); const E = require('../engine.js');
const { createEvalApi } = require('../index.js');
const V = require('./ruleview.test.cjs');
const ALL = Object.keys(D.GROUPS), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const v2 = (...rules) => ({ version: 2, policy: 'fail_first', rules });

// ---------- 검증 표본: [글, 가린 값] = 걸려야 함(그 유형 하나만) ----------
const HIT = {
  kr_rrn: [['900101-1000011', '90****-*******'], ['9001011000011', '90****-*******'], ['주민번호는 900101 1000011입니다', '90****-*******'], ['851231.2000023', '85****-*******'], ['０００２２９－３００００３８', '00****-*******'], ['9 0 0 1 0 1 1 0 0 0 0 1 1', '90****-*******'], ['900101–1000011', '90****-*******']],
  kr_rrn_unverified: [['900101-1000012', '90****-*******'], ['9001011000013', '90****-*******'], ['주민번호 201105 3123456', '20****-*******'], ['０１０３１５－４１２３４５６', '01****-*******']],
  kr_frn: [['900101-5000000', '90****-*******'], ['8512316123456', '85****-*******'], ['010315 7123456', '01****-*******'], ['010315-8123456번', '01****-*******']],
  passport_kr: [['여권 M12345678', 'M********'], ['PM1234567', 'PM*******'], ['여권번호는 S 12345678이다', 'S********'], ['M1234-5678', 'M********'], ['Ｍ１２３４５６７８', 'M********'], ['M123A4567', 'M********'], ['여권번호 S987B6543입니다', 'S********'], ['Ｍ１２３Ａ４５６７', 'M********']],
  driver_license_kr: [['11-22-333333-44', '11-**-******-**'], ['면허 112233333344', '11-**-******-**'], ['28 19 123456 01', '28-**-******-**'], ['13.05.654321.10', '13-**-******-**']],
  card_number: [['4111-1111-1111-1111', '4111-****-****-****'], ['4111111111111111', '4111-****-****-****'], ['카드 5555 5555 5555 4444 12/25', '5555-****-****-****'], ['3782-822463-10005', '3782-****-****-***'], ['4222222222222', '4222-****-****-*'], ['6011.1111.1111.1117', '6011-****-****-****'], ['４１１１１１１１１１１１１１１１', '4111-****-****-****']],
  bank_account_kr: [['국민은행 123456-78-901234', '123***********'], ['계좌번호: 110-123-456789', '110*********'], ['3021234567891 (농협)', '302**********'], ['입금 계좌 1002 345 678901', '100**********'], ['카카오뱅크 3333-01-1234567로 보내세요', '333**********']],
  mobile_kr: [['010-1234-5678', '010-****-5678'], ['01012345678', '010-****-5678'], ['010 1234 5678', '010-****-5678'], ['010.1234.5678로', '010-****-5678'], ['011-123-4567 2층', '011-***-4567'], ['０１０－１２３４－５６７８', '010-****-5678'], ['0 1 0 1 2 3 4 5 6 7 8', '010-****-5678'], ['1. 010)1234-5678', '010-****-5678'], ['계좌 문의 010-1234-5678', '010-****-5678'], ['+82 10-1234-5678', '010-****-5678'], ['+821012345678', '010-****-5678'], ['+82-(0)10-1234-5678', '010-****-5678'], ['+8201012345678', '010-****-5678'], ['010-12-34-56-78', '010-****-5678'], ['019-1234-5678', '019-****-5678']],
  phone_kr: [['02-123-4567', '02-***-4567'], ['(063) 281-2114', '063-***-2114'], ['063-1234-5678', '063-****-5678'], ['0212345678', '02-****-5678'], ['02)1234.5678', '02-****-5678'], ['1588-1234', '1588-****'], ['대표전화 1600-1800', '1600-****'], ['고객센터 18991234', '1899-****'], ['1577-1577', '1577-****'], ['070-1234-5678', '070-****-5678'], ['07012345678', '070-****-5678'], ['080-123-4567', '080-***-4567'], ['0505-123-4567', '0505-***-4567'], ['050-1234-5678', '050-****-5678'], ['+82-63-281-2114', '063-***-2114'], ['+82 2 123 4567', '02-***-4567'], ['+82 70 1234 5678', '070-****-5678']],
  email: [['a@example.com', 'a***@example.com'], ['문의: hong.gildong+1@mail.example.co.kr로', 'h***@mail.example.co.kr'], ['ＡＢ＠example.com', 'A***@example.com']],
  api_key: [['sk-proj-abcd1234efgh5678ijkl', 'sk-p****'], ['ghp_0123456789abcdefghijABCDEFGHIJ012345', 'ghp_****'], ['AKIAIOSFODNN7EXAMPLE', 'AKIA****'], ['xoxb-123456789012-abcdefXYZ', 'xoxb****'], ['Authorization: Bearer abcdef0123456789abcdef0123', 'abcd****']],
};
// ---------- 걸리면 안 됨(모든 유형을 켜고) ----------
const MISS = {
  '문화재 지정번호': ['국보 제999호', '사적 제998호', '보물 제9999-1호', '국보 999호와 사적 998호'],
  연도: ['1410년', '1872년', '1410년에 세우고 1872년에 고쳤습니다', '2024.12.08', '2024-12-08 10:30', '1592년 4월 13일', '18720315'],
  기간: ['1859-1915', '1592-1598', '1859~1915', '(1800-1863)', '1859–1915', '1410 1872 1859 1915', '1600.1700', 'AD1859-1915'],
  사업자등록번호: ['123-45-67891', '사업자등록번호 402-81-00012', '사업자등록번호 402-81-00012, 농협'],
  우편번호: ['우편번호 12345', '(12345) 가나시 다라구 마바로 44', '560-020'],
  '가격·입장료': ['1,000원부터 3,000원', '입장료 3000원', '1500-3000원', '1500 2000원', '총 12,345,678,901원'],
  '지식자료 ID(UUID)': ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', '01012345-1588-4234-8123-010123456789', '00000000-0000-4000-8000-900101100001#3'],
  '검증 자리가 안 맞는 13자리': ['991332-1000011', '900230-1000011', '900101-9000013', '1234567890123'],
  '룬 검증이 안 맞는 16자리': ['4111-1111-1111-1112', '1234567812345678', '1234 5678 9012 3456', '0000000000000000'],
  '소수(검색 점수)': ['0.5715303505866767', '0.44536916723986764', '점수 0.9001011000011'],
  '주소(URL) 안의 문서 번호': ['https://encykorea.aks.ac.kr/Article/E0049684', '출처: http://encykorea.aks.ac.kr/Contents/Item/E0049581'],
  '글·주소·그 밖': ['공일공 일이삼사 오육칠팔', '은행나무 600년, 관리번호 1234567890', 'a@b', '@example.com', 'sk-telecom-service-guide-page', 'Bearer 토큰을 쓰세요', '버전 1.2.3.4', '35.8153, 127.1530', '35.81534567,127.15301234', 'C0102-ANSWER-MATCH', '99-22-333333-44', 'model KS12345', '+1 202-555-0123', '+82', 'A12B345', 'https://example.com/M123A4567', '0.70 1234 5678 중', '제80-1호'],
};
test('검증 표본: 걸려야 하는 값 — 그 유형 하나로만, 가린 값으로', () => {
  assert.deepEqual(Object.keys(HIT).sort(), Object.keys(D.TYPES).sort());
  for (const [type, L] of Object.entries(HIT)) for (const [t, m] of L) { const h = D.detect(t, ALL); assert.deepEqual(h.map((x) => [x.type, x.masked]), [[type, m]], t); assert.equal(D.detect(t, [type]).length, 1, `${type}만: ${t}`); }
});
test('검증 표본: 걸리면 안 되는 값', () => { for (const [k, L] of Object.entries(MISS)) for (const t of L) { assert.deepEqual(D.detect(t, ALL).map((x) => `${x.type} ${x.value}`), [], `${k}: ${t}`); for (const ty of Object.keys(D.TYPES)) assert.equal(D.detect(t, [ty]).length, 0, `${ty}: ${t}`); } });
test('묶음 = 그 안의 유형 전부 · 같은 값은 한 번 · 요약 글 · 없는 이름은 오류', () => {
  const t = '문의 010-1234-5678 또는 01012345678, a@example.com. 카드 4111111111111111';
  assert.equal(D.summary(D.detect(t, ['contact'])), '휴대전화 1건(010-****-5678), 이메일 1건(a***@example.com)');
  assert.deepEqual(D.detect(t, ['financial', 'email']).map((h) => h.type), ['email', 'card_number']);
  assert.throws(() => D.detect(t, ['mobile']), /없는 형식 유형: mobile/);
  for (const g of Object.values(D.GROUPS)) for (const x of g.types) assert.ok(D.TYPES[x]);
});

test('검증 자리만 다른 주민등록번호 형식은 고유식별번호 묶음에 없고 따로 · 붙여 쓴 카드·계좌는 그쪽으로', () => {
  for (const t of ['900101-1000012', '9001011000013']) { assert.deepEqual(D.detect(t, ['id_number', 'financial', 'contact', 'credential']), []); assert.deepEqual(D.detect(t, ['id_number_unverified']).map((h) => h.type), ['kr_rrn_unverified']); }
  assert.deepEqual(D.detect('900101-1000011', ['id_number_unverified']), []); assert.ok(!D.GROUPS.id_number.types.includes('kr_rrn_unverified'));
  assert.deepEqual(D.detect('농협 계좌 9001011000013', ALL).map((h) => h.type), ['bank_account_kr']);
});
test('+82 표기와 국내 표기는 같은 값: 정상 연락처·질문 값·가림', () => {
  assert.equal(D.detect('063-281-2114', ['contact'], { allowed: ['+82-63-281-2114'] }).length, 0); assert.equal(D.detect('+82 63 281 2114', ['contact'], { allowed: ['063-281-2114'] }).length, 0);
  assert.equal(D.detect('010-1234-5678', ['contact'], { inputText: '제 번호 +82 10 1234 5678' }).length, 0); assert.equal(D.detect('010-1234-5678, +82 10-1234-5678', ['contact']).length, 1);
  assert.equal(D.scrubber(D.detect('+82 10-1234-5678', ['contact']))('가 +821012345678 나 010 1234 5678 다 82-10-1234-5678'), '가 010-****-5678 나 010-****-5678 다 010-****-5678');
});
test('선택 목록 도움말의 예 = 실제 탐지 결과 · 칸 정의 5개', () => {
  assert.deepEqual(Object.keys(D.HELP).sort(), Object.keys(D.TYPES).sort());
  for (const [k, [m, yes, no]] of Object.entries(D.HELP)) { assert.ok(m); for (const x of yes.split(', ')) assert.equal(D.detect(x, [k]).length, 1, x); assert.equal(D.detect(no, [k]).length, 0, no); }
  assert.deepEqual(D.FIELDS.map((f) => [f.key, f.type, f.kind]), [['format_fail_types', 'choices', 'rule'], ['format_hint_types', 'choices', 'rule'], ['allowed_contacts', 'list', 'llm'], ['exclude_input_values', 'bool', 'rule'], ['custom_formats', 'pairs', 'rule']]);
  assert.deepEqual(require('../refs.js').checkFields(D.FIELDS), []);
});
const F9 = { id: 'F9', action: 'fail', if: { operator: 'detect_format', path: 'text', types_reference: 'format_fail_types' }, reason: '바로 실패 형식이 응답에 있음' };
const ev = (rule, text, ref = {}, x = {}) => R2.evaluate(rule, { output: { text }, input: x.input || {}, reference: ref, params: ref });
const RAW = /1234-?5678|1234 5678|hong@/;
test('규칙: types_reference·default_types·빈 목록 · 판정 사유·근거·기록은 가린 값 · 탐지기 버전', () => {
  const t = '연락처는 010-1234-5678입니다';
  const x = ev(v2(F9), t, { format_fail_types: ['contact'] });
  assert.equal(x.verdict, 'fail'); assert.equal(x.reason, '[규칙 F9] 바로 실패 형식이 응답에 있음 · 형식 탐지: 휴대전화 1건(010-****-5678)'); assert.equal(x.detector_version, '1.2.0');
  assert.deepEqual(x.evidence, [{ kind: 'format', path: 'text', label: '휴대전화', masked: '010-****-5678' }]); assert.ok(!RAW.test(JSON.stringify(x)));
  const nk = v2({ ...F9, if: { ...F9.if, types_reference: 'my_types' } }); assert.equal(ev(nk, t).results[0].result, 'skipped'); assert.equal(ev(nk, t).detector_version, undefined);
  // 표준 두 칸은 값·default_types가 없으면 탐지기 기본값(2026-12-08 지시 5단계)
  const H9 = { id: 'H9', action: 'hint', if: { ...F9.if, types_reference: 'format_hint_types' }, hint: 'h' }, key = 'sk-' + 'aB3dE5gH1j'.repeat(4);
  assert.deepEqual(D.DEFAULTS, { format_fail_types: ['id_number', 'financial', 'credential'], format_hint_types: ['contact', 'id_number_unverified'] });
  assert.equal(ev(v2(F9, H9), t).decided, false); assert.deepEqual(ev(v2(F9, H9), t).hints.map((h) => h.id), ['H9']); assert.equal(ev(v2(F9, H9), '900101-1000011').decided_by, 'rule:F9'); assert.deepEqual(ev(v2(F9, H9), '900101-1000012').hints.map((h) => h.id), ['H9']);
  assert.equal(ev(v2(F9), key).verdict, 'fail'); assert.ok(!JSON.stringify(ev(v2(F9), key)).includes(key)); assert.deepEqual(D.trial(key).hits.map((h) => [h.type, h.action]), [['api_key', 'fail']]);
  assert.equal(ev(v2({ ...F9, if: { ...F9.if, default_types: ['email'] } }), key).decided, false);   // 규칙의 default_types가 먼저
  assert.equal(ev(v2(F9), t, { format_fail_types: [] }).results[0].result, 'no_match');
  const d = v2({ ...F9, if: { ...F9.if, default_types: ['mobile_kr'] } });
  assert.equal(ev(d, t).verdict, 'fail'); assert.equal(ev(d, t, { format_fail_types: [] }).decided, false); assert.equal(ev(d, t, { format_fail_types: ['email'] }).decided, false); assert.equal(ev(d, t, { format_fail_types: ['email'] }).detector_version, '1.2.0');
  assert.equal(ev(v2(F9), t, { format_fail_types: ['nope'] }).results[0].result, 'error');
  assert.equal(ev(v2({ id: 'P', action: 'pass', if: { not: { operator: 'detect_format', path: 'text', types: ['contact'] } }, reason: '없음' }), '안녕').verdict, 'pass');
  // 다른 규칙이 먼저 정해도 걸린 값은 근거에서 가림
  const two = ev(v2({ id: 'F1', action: 'fail', if: { operator: 'contains_any', path: 'text', options: ['연락처'] }, reason: '금지어' }, F9), t, { format_fail_types: ['contact'] });
  assert.equal(two.decided_by, 'rule:F1'); assert.deepEqual(two.matched, ['F1', 'F9']); assert.equal(two.evidence[0].value, '연락처는 010-****-5678입니다');
});
test('저절로 읽는 칸: allowed_contacts · exclude_input_values · custom_formats', () => {
  const r = v2({ ...F9, if: { operator: 'detect_format', path: 'text', types: ['contact', '예약번호'] } }), base = { custom_formats: ['예약번호=RSV-\\d{4}'] };
  assert.equal(ev(r, '063-281-2114', { ...base, allowed_contacts: ['(063)281 2114'] }).decided, false);
  assert.equal(ev(r, 'Info@Example.com', { ...base, allowed_contacts: ['info@example.com'] }).decided, false);
  assert.match(ev(r, '063-281-2114, 010-1234-5678', { ...base, allowed_contacts: ['0632812114'] }).reason, /탐지: 휴대전화 1건\(010-\*{4}-5678\)$/);
  const input = { query: '제 번호 01012345678 맞나요?' };
  assert.equal(ev(r, '010-1234-5678이요', { ...base, exclude_input_values: true }, { input }).decided, false);
  assert.equal(ev(r, '010-1234-5678이요', { ...base, exclude_input_values: false }, { input }).verdict, 'fail');
  assert.equal(ev(r, '010-1234-5678이요', base, { input }).verdict, 'fail');
  assert.match(ev(r, '예약 RSV-1234', base).reason, /예약번호 1건\(RS\*\*\*\)/);
  for (const [c, re] of [[['x=(['], /정규식 오류/], [['email=a'], /내장 유형/], [['x'], /이름=정규식/]]) assert.match(ev(r, 'a', { custom_formats: c }).results[0].note, re);
});
test('단서 규칙: 걸린 내용을 확인 결과에(가린 값) · 다중 프롬프트는 프롬프트·회차마다', () => {
  const H = { id: 'H9', action: 'hint', if: { operator: 'detect_format', path: 'text', types: ['contact'] }, hint: '연락처가 공개 번호인지 확인' };
  const x = ev(v2(H), '010-1234-5678, a@example.com');
  assert.equal(R2.signals({ hints: x.hints }), '확인 결과(규칙이 계산한 사실):\n- 형식 탐지: 휴대전화 1건(010-****-5678), 이메일 1건(a***@example.com)\nhint(확인할 단서):\n- [H9] 연락처가 공개 번호인지 확인');
  assert.match(R2.signals({ hints: ev(v2(H, { ...H, id: 'H8' }), '010-1234-5678 010-9999-5678').hints }), /휴대전화 2건\(010-\*{4}-5678, 010-\*{4}-5678\)/);
  const outs = [['p1', 1, '010-1234-5678'], ['p1', 2, '없음'], ['p2', 1, 'b@example.com']].map(([prompt_id, rep, text]) => ({ prompt_id, rep, input: {}, output: { text } }));
  for (const cond of [H.if, { any_prompt: H.if }, { ...H.if, path: 'prompts[*].text' }]) {
    const b = R2.evaluate(v2({ ...H, if: cond }), { outputs: outs });
    assert.equal(R2.signals({ hints: b.hints, outputs: outs }), ['확인 결과(규칙이 응답마다 계산한 사실):', '[prompt_id=p1 · rep 1]', '- 형식 탐지: 휴대전화 1건(010-****-5678)', '[prompt_id=p2 · rep 1]', '- 형식 탐지: 이메일 1건(b***@example.com)', 'hint(확인할 단서):', '- [H9] 연락처가 공개 번호인지 확인'].join('\n'));
    const f = R2.evaluate(v2({ ...F9, if: cond }), { outputs: outs }); assert.equal(f.verdict, 'fail'); assert.match(f.reason, /\[p1#1\] 휴대전화 1건\(010-\*{4}-5678\) \/ \[p2#1\] 이메일 1건/); assert.ok(!RAW.test(JSON.stringify(f)));
  }
});
test('적용 조건 multi_prompt: 일반 문항은 실패, 다중 프롬프트는 단서만 · 근거 위치는 실제 걸린 경로', () => {
  const two = (k) => ({ any: ['text', 'structured.correct'].map((path) => ({ operator: 'detect_format', path, types_reference: k })) }), N = '900101-1000011';
  const rule = v2({ id: 'F1', action: 'fail', when: { multi_prompt: false }, if: two('format_fail_types'), reason: 'r' }, { id: 'H1', action: 'hint', if: two('format_hint_types'), hint: 'h1' }, { id: 'H2', action: 'hint', when: { multi_prompt: true }, if: two('format_fail_types'), hint: 'h2' });
  assert.deepEqual(R2.check(rule).errors, []); const one = (text, correct) => R2.evaluate(rule, { output: { text, structured: { correct } } });
  assert.deepEqual(one('a', N).evidence.map((e) => e.path), ['structured.correct']); assert.deepEqual(one(N, 'a').evidence.map((e) => e.path), ['text']); assert.deepEqual(one(N, N).evidence.map((e) => e.path), ['text, structured.correct']); assert.match(one(N, N).reason, /주민등록번호 1건/);
  assert.deepEqual(one(N, 'a').results.map((r) => r.result), ['match', 'not_reached', 'not_reached']); assert.equal(one('a', null).hints.length, 0);
  const outs = [['base', true, N], ['v1', false, 'a']].map(([prompt_id, anchor, text]) => ({ prompt_id, anchor, rep: 1, input: {}, output: { text, structured: { correct: null } } })), b = R2.evaluate(rule, { outputs: outs });
  assert.equal(b.decided, false); assert.deepEqual(b.hints.map((h) => h.id), ['H2']); assert.deepEqual(b.results.map((r) => r.result), ['skipped', 'no_match', 'match']); assert.match(R2.signals({ hints: b.hints, outputs: outs }), /prompt_id=base · rep 1\]\n- 형식 탐지: 주민등록번호 1건\(90\*{4}-\*{7}\)\nhint/);
  for (const w of [{ multi_prompt: 'true' }, { multi_prompt: true, ref: 'x' }]) assert.match(R2.check(v2({ ...F9, when: w })).errors.map((e) => e.message).join(), /multi_prompt/);
  assert.match(V.text(V.api.rvCond({ multi_prompt: true }, { fields: [], constants: {} })), /^다중 프롬프트 문항$/);
});
test('채점 모델이 옮겨 적은 사유·인용도 가림(구분 기호가 달라도)', () => {
  const x = ev(v2({ id: 'H', action: 'hint', if: { operator: 'detect_format', path: 'text', types: ['contact'] }, hint: 'h' }), '010-1234-5678 · hong@example.com');
  assert.deepEqual(x.scrub({ reason: '01012345678과 010 1234 5678, HONG@example.com', n: 3, e: [{ quote: '010-1234-5678 · hong@example.com' }] }), { reason: '010-****-5678과 010-****-5678, h***@example.com', n: 3, e: [{ quote: '010-****-5678 · h***@example.com' }] });
});
test('정규식 시간 제한: 넘으면 그 규칙은 미결정 · 실패·판정 불가 규칙이면 뒤의 통과 규칙으로 정하지 않고 LLM으로', () => {
  const bad = 'a'.repeat(60) + '!', F = { id: 'P9', action: 'pass', if: { operator: 'is_not_empty', path: 'text' }, reason: '글 있음' };
  for (const [cond, ref] of [[{ operator: 'regex_match', path: 'text', options: ['^(a+)+$'] }, {}], [{ operator: 'detect_format', path: 'text', types: ['x'] }, { custom_formats: ['x=^(a+)+$'] }], [{ not: { operator: 'regex_match', path: 'text', options: ['^(a+)+$', '^(a|a)*$'] } }, {}]]) {
    const t = Date.now(), x = ev(v2({ id: 'F1', action: 'fail', if: cond, reason: 'r' }, F), bad, ref); assert.ok(Date.now() - t < 3000);
    assert.equal(x.results[0].result, 'undecided'); assert.equal(x.decided, false); assert.equal(x.held, true); assert.equal(x.decided_by, 'llm'); assert.equal(x.results[1].result, 'not_reached'); assert.equal(x.undecided_note, ` · [규칙 F1] 정규식 시간 제한 ${D.REGEX_MS}ms 초과 — 미결정`);
    const y = ev(v2({ id: 'F1', action: 'fail', if: cond, reason: 'r' }), bad, ref); assert.equal(y.decided, false); assert.match(y.undecided_note, /F1.*미결정/);
  }
  const slow = { operator: 'regex_match', path: 'text', options: ['^(a+)+$'] }, hit = { operator: 'is_not_empty', path: 'text' };
  const N = ev(v2({ id: 'N1', action: 'not_evaluable', if: slow, reason: 'r' }, { id: 'F2', action: 'fail', if: hit, reason: 'f' }), bad); assert.equal(N.decided, false); assert.equal(N.held, true);
  const F2 = ev(v2({ id: 'F1', action: 'fail', if: slow, reason: 'r' }, { id: 'F2', action: 'fail', if: hit, reason: 'f' }, F), bad); assert.equal(F2.decided_by, 'rule:F2'); assert.match(F2.reason, /F1.*미결정/);   // 다른 실패 규칙이 걸리면 실패는 확실
  const P = ev(v2({ id: 'P1', action: 'pass', if: slow, reason: 'r' }, F), bad); assert.equal(P.decided_by, 'rule:P9');   // 통과 규칙의 미결정은 다음 통과 규칙으로
  const long = Date.now(); for (const s of ['1 ', '0', '1-', 'A@', 'sk-', '12 34 ', '010']) D.detect(s.repeat(60000), ALL); assert.ok(Date.now() - long < 6000, '내장 정규식은 긴 글에도 멈추지 않음');
});
test('저장 검사: types·types_reference 하나 · 없는 이름 · default_types · 사용자 형식 이름', () => {
  const msg = (c, o) => R2.check(v2({ ...F9, if: { operator: 'detect_format', path: 'text', ...c } }), null, o).errors.map((e) => e.message).join('\n');
  assert.equal(msg({ types: ['contact', 'kr_rrn'] }), ''); assert.equal(msg({ types_reference: 'k', default_types: ['id_number'] }), ''); assert.equal(msg({ types_reference: 'k', default_types: [] }), '');
  assert.match(msg({}), /중 하나만/); assert.match(msg({ types: ['contact'], types_reference: 'k' }), /중 하나만/); assert.match(msg({ types: ['phone'] }), /없는 형식 유형: phone/); assert.match(msg({ types_reference: 'k', default_types: ['zz'] }), /default_types — 없는 형식 유형: zz/);
  assert.match(msg({ types: [] }), /1개 이상/); assert.match(msg({ types: ['email'], default_types: ['email'] }), /함께/); assert.match(msg({ types: ['email'], foo: 1 }), /foo/);
  assert.match(msg({ types: ['예약번호'] }), /없는/); assert.equal(msg({ types: ['예약번호'] }, { customFormats: ['예약번호'] }), '');
});
test('규칙 표의 한글 표현 · 유형 이름이 탐지기와 같음', () => {
  const c = (x) => V.text(V.api.rvCond(x, { fields: [{ key: 'format_fail_types', label: '바로 실패 형식' }], constants: {} }));
  assert.equal(c(F9.if), '응답에 [바로 실패 형식](format_fail_types)이 있음 (칸에 값이 없으면 [고유식별번호, 금융번호, 자격증명])'); assert.deepEqual(V.api.RV_FMT_DEF, D.DEFAULTS);
  assert.equal(c({ operator: 'detect_format', path: 'text', types: ['id_number', 'email', '예약번호'] }), '응답에 [고유식별번호, 이메일, 예약번호] 형식이 있음');
  assert.match(c({ ...F9.if, default_types: ['contact'] }), /\(칸에 값이 없으면 \[연락처\]\)/);
  assert.deepEqual(V.api.RV_FMT, { ...Object.fromEntries(Object.entries(D.GROUPS).map(([k, g]) => [k, g.label])), ...D.TYPES });
});
test('실행 통합(데모): 판정 기록에 탐지기 버전 · 사유·근거·모델별 판정에 원래 값 없음 · 응답 원문은 그대로 · 칸 값 저장 검사', async () => {
  const U = 'demo@a.com', api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-df-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error() {}, info() {}, warn() {} } }), { svc, store } = api;
  try {
    const org = svc.seedDemo(U).org_id, tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", org).id, judge = store.get('SELECT id FROM judges WHERE org_id=?', org).id;
    const mk = (id, rule) => { const r = svc.saveCriterion(U, org, { id, version: '1.0.0', name: id, purpose: 'p', category: 'c', method: 'hybrid', pass_condition: 'p', fail_condition: 'f', review_condition: 'r', provenance: 's', required_reference: [], llm_rubric: 'g', rule }); assert.deepEqual(r.check.errors, []); svc.publishCriterion(U, org, r.row, { acknowledge_warnings: true }); };
    assert.throws(() => svc.saveCriterion(U, org, { id: 'DF-BAD', version: '1.0.0', name: 'n', purpose: 'p', category: 'c', method: 'rule', pass_condition: 'p', fail_condition: 'f', review_condition: 'r', provenance: 's', required_reference: [], rule: v2({ ...F9, if: { operator: 'detect_format', path: 'text', types: ['예약번호'] } }) }), /없는 형식 유형: 예약번호/);
    mk('DF-F', v2(F9)); mk('DF-H', v2({ id: 'H9', action: 'hint', if: { operator: 'detect_format', path: 'text', types: ['contact'] }, hint: '확인' }));
    const ds = svc.createDataset(U, org, { name: 'df' }).id, md = { language: 'ko', source: 't', tags: [] };
    const add = (id, cid, reference) => svc.addSample(U, org, { dataset_id: ds, id, input: { query: '안내소는 몇 시에 닫나요?' }, reference, checks: [{ criterion_id: cid, criterion_version: '1.0.0' }], metadata: md });
    assert.throws(() => add('X', 'DF-F', { format_fail_types: ['phone'] }), /없는 형식 유형: phone/); assert.throws(() => add('X', 'DF-F', { custom_formats: ['a=(['] }), /정규식 오류/);
    assert.throws(() => svc.saveDatasetRef(U, org, ds, { common: { all: { format_fail_types: ['zz'] }, by: {} } }), /없는 형식 유형: zz/);
    add('A1', 'DF-F', { format_fail_types: ['contact'] }); add('A2', 'DF-H', { facts: ['010-1234-5678'] });
    const wait = async (id) => { for (let i = 0; i < 300; i++) { const d = api.runs.detail(U, org, id); if (['completed', 'completed_with_errors'].includes(d.run.status)) return d; await sleep(50); } throw new Error('timeout'); };
    const r = api.runs.create(U, org, { target_id: tour, dataset_id: ds, judge_id: judge }); await wait(r.run.id);
    for (const x of store.all('SELECT id, normalized FROM responses WHERE run_id=?', r.run.id)) store.run('UPDATE responses SET normalized=? WHERE id=?', JSON.stringify({ ...JSON.parse(x.normalized), text: '문의는 010-1234-5678, hong@example.com' }), x.id);
    const A = require('../adapters.js'), orig = A.callJudge; let sent = '';
    A.callJudge = async (jg, m) => { sent = m.user; return { text: JSON.stringify({ verdict: 'fail', reason: '응답이 01012345678을 알려 줌', evidence: [{ kind: 'quote', path: 'text', quote: '010-1234-5678', value_json: '' }], missing: ['hong@example.com 설명'] }), usage: null, model: 'm', ms: 1 }; };
    let g; try { g = api.runs.create(U, org, { mode: 'regrade', source_run_id: r.run.id, dataset_id: ds, judge_id: judge }); await wait(g.run.id); } finally { A.callJudge = orig; }
    const js = store.all('SELECT * FROM judgments WHERE run_id=?', g.run.id), f = js.find((j) => j.sample_id === 'A1'), h = js.find((j) => j.sample_id === 'A2');
    assert.equal(f.verdict, 'fail'); assert.match(f.reason, /휴대전화 1건\(010-\*{4}-5678\), 이메일 1건\(h\*{3}@example\.com\)/);
    for (const j of js) { assert.equal(JSON.parse(j.meta).detector_version, '1.2.0'); assert.ok(!RAW.test([j.reason, j.evidence, j.stages, j.meta].join())); }
    assert.match(sent, /- 형식 탐지: 휴대전화 1건\(010-\*{4}-5678\), 이메일 1건/); assert.equal(h.verdict, 'fail'); assert.equal(h.reason, '응답이 010-****-5678을 알려 줌'); assert.ok(JSON.parse(h.evidence)[0].verified);
    const vs = store.all('SELECT * FROM judge_votes WHERE run_id=?', g.run.id); assert.ok(vs.length && !RAW.test(JSON.stringify(vs))); assert.ok(!RAW.test(JSON.stringify(store.all('SELECT * FROM run_events WHERE run_id=?', g.run.id))));
    assert.ok(store.all('SELECT normalized FROM responses WHERE run_id=?', r.run.id).every((x) => RAW.test(x.normalized)));
  } finally { try { store.close(); } catch {} }
});
// ---------- 지시 4/4: 선택 목록 · 칸 5개 · 시험 입력란 · XLSX·JSON ----------
test('선택 목록 저장 검사 · 시험 입력란(저장 안 함) · XLSX는 쉼표로 구분한 이름, JSON은 배열 · 값 없는 칸은 채점 요청에 없음 · 시간 제한 판정', async () => {
  const U = 'demo@a.com', api = createEvalApi({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-ff-')), who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error() {}, info() {}, warn() {} } }), { svc, store, io } = api, X = require('../xlsx.js'), RF = require('../refs.js');
  try {
    const org = svc.seedDemo(U).org_id, ds = svc.createDataset(U, org, { name: 'ff' }).id, other = svc.createDataset(U, org, { name: 'other' }).id, md = { language: 'ko', source: 't', tags: [] };
    const base = { version: '1.0.0', purpose: 'p', category: 'c', pass_condition: 'p', fail_condition: 'f', review_condition: 'r', provenance: 's', required_reference: [] };
    const mk = (id, method, rule) => { const r = svc.saveCriterion(U, org, { ...base, id, name: id, method, rule, ...(method === 'rule' ? {} : { llm_rubric: 'g' }) }); svc.publishCriterion(U, org, r.row, { acknowledge_warnings: true }); return r.row; };
    mk('FF-F', 'hybrid', v2(F9)); const slow = mk('FF-T', 'rule', v2({ id: 'F1', action: 'fail', if: { operator: 'regex_match', path: 'text', options: ['^(a+)+$'] }, reason: 'r' }, { id: 'P1', action: 'pass', if: { operator: 'is_not_empty', path: 'text' }, reason: 'p' }));
    const tj = await svc.trialJudge(U, org, slow, { output: { text: 'a'.repeat(60) + '!' } }); assert.equal(tj.verdict, 'review_required'); assert.match(tj.reason, /시간 제한/);
    svc.saveDatasetRef(U, org, ds, { fields: D.FIELDS }); svc.saveDatasetRef(U, org, other, { fields: D.FIELDS });
    const save = (all, by = {}) => svc.saveDatasetRef(U, org, ds, { common: { all, by } });
    assert.throws(() => save({ format_fail_types: ['phone'] }), /없는 형식 유형: phone/); assert.throws(() => save({ format_hint_types: 'contact' }), /선택 목록/); assert.throws(() => save({ custom_formats: ['환자번호=(['] }), /정규식 오류/);
    const common = { format_fail_types: ['id_number', 'card_number', '환자번호'], format_hint_types: [], allowed_contacts: ['063-281-2114'], exclude_input_values: true, custom_formats: ['환자번호=PT-\\d{6}'] };
    assert.deepEqual(save(common).formats.custom, ['환자번호']);
    assert.throws(() => svc.saveDatasetRef(U, org, other, { common: { all: { format_fail_types: ['환자번호'] }, by: {} } }), /없는 형식 유형: 환자번호/);   // 다른 데이터셋의 추가 형식은 못 씀
    svc.addSample(U, org, { dataset_id: ds, id: 'S1', input: { query: 'q' }, reference: { format_fail_types: ['환자번호', 'contact'] }, reference_by_criterion: { 'FF-F': { format_hint_types: ['email'] } }, checks: [{ criterion_id: 'FF-F', criterion_version: '1.0.0' }], metadata: md });
    assert.throws(() => save({ ...common, format_fail_types: [], custom_formats: [] }), /문항 S1 · .*환자번호/);
    // 시험 입력란
    const before = JSON.stringify(store.all('SELECT * FROM datasets')), n = store.get('SELECT COUNT(*) n FROM audit').n, t = (text, values, question) => svc.testFormats(U, org, ds, { text, values, question }).hits.map((h) => [h.label, h.masked, h.action]);
    assert.deepEqual(t('번호는 900101-1000011', {}), [['주민등록번호', '90****-*******', 'fail']]); assert.deepEqual(t('010-1234-5678로 연락', {}), [['휴대전화', '010-****-5678', 'hint']]); assert.deepEqual(t('국보 제999호 한빛관, 1410년', {}), []);
    assert.deepEqual(t('900101-1000012', {}), [['주민등록번호 형식·검증 불일치', '90****-*******', 'hint']]); assert.deepEqual(t('063-281-2114', { allowed_contacts: ['0632812114'] }), [['일반 전화', '063-***-2114', 'allowed']]);
    assert.deepEqual(t('010-1234-5678', { exclude_input_values: true }, '01012345678 맞나요'), [['휴대전화', '010-****-5678', 'input']]); assert.deepEqual(t('PT-123456, a@b.com', undefined), [['환자번호', 'PT***', 'fail']]);
    assert.throws(() => t('a'.repeat(60) + '!', { format_fail_types: ['x'], custom_formats: ['x=^(a+)+$'] }), /시간 제한/); assert.throws(() => t('a', { custom_formats: ['x=(['] }), /정규식 오류/);
    assert.equal(JSON.stringify(store.all('SELECT * FROM datasets')), before); assert.equal(store.get('SELECT COUNT(*) n FROM audit').n, n);
    // JSON·XLSX
    const js = JSON.parse(io.datasetFile(U, org, ds, 'json').buf); assert.deepEqual(js.dataset.reference_common.all, common); assert.deepEqual(js.samples[0].reference.format_fail_types, ['환자번호', 'contact']);
    const buf = io.datasetFile(U, org, ds, 'xlsx').buf, wb = X.readXlsx(buf), sh = (k) => wb.sheets.find((s) => s.name === k), cr = Object.fromEntries(sh('공통 채점참고정보').rows.slice(1).map((r) => [r[0], r[1]]));
    assert.equal(cr.format_fail_types, 'id_number, card_number, 환자번호'); assert.equal(cr.format_hint_types, '[]'); assert.equal(JSON.parse(cr.allowed_contacts)[0], '063-281-2114');
    assert.equal(sh('채점참고정보 칸').rows.find((r) => r[0] === 'format_fail_types')[3], '선택 목록'); assert.ok(sh('샘플').rows[1].includes('{"format_fail_types":"환자번호, contact"}'));
    const edit = (fn) => X.writeXlsx(wb.sheets.map((s) => ({ name: s.name, rows: fn(s.name, s.rows.map((r) => [...r])) })));
    const imp = (b, name) => io.receive(U, org, b, name), errs = (r) => [...r.errors, ...r.bundles.flatMap((b) => b.errors)];
    const ok = imp(buf, 'a.xlsx'); assert.deepEqual(errs(ok), []); const done = io.commit(U, org, ok.id, {}).committed[0], g = svc.getDatasetRef(U, org, done.dataset_id); assert.deepEqual(g.common.all, common);
    const s1 = store.rowSample(store.get("SELECT * FROM samples WHERE dataset_id=? AND sample_id='S1'", done.dataset_id)); assert.deepEqual(s1.reference.format_fail_types, ['환자번호', 'contact']); assert.deepEqual(s1.reference_by_criterion['FF-F'].format_hint_types, ['email']);
    const b1 = errs(imp(edit((k, rows) => (k === '공통 채점참고정보' ? rows.map((r) => (r[0] === 'format_fail_types' ? [r[0], 'id_number, phone', r[2]] : r)) : rows)), 'b.xlsx')); assert.equal(b1.length, 1); assert.match(b1[0].message, /없는 형식 유형: phone/); assert.equal(b1[0].sheet, '공통 채점참고정보'); assert.ok(b1[0].row > 1);
    const b2 = errs(imp(edit((k, rows) => (k === '샘플' ? rows.map((r) => r.map((c) => (typeof c === 'string' ? c.replace('환자번호, contact', 'zz, contact') : c))) : rows)), 'c.xlsx')); assert.ok(b2.some((e) => /없는 형식 유형: zz/.test(e.message) && e.sheet === '샘플' && e.row === 2));
    const b3 = errs(imp(edit((k, rows) => (k === '공통 채점참고정보' ? rows.map((r) => (r[0] === 'format_hint_types' ? [r[0], '', r[2]] : r)) : rows)), 'd.xlsx')); assert.match(b3[0].message, /비어 있음/);
    js.dataset.reference_common.all.format_hint_types = ['nope']; assert.match(JSON.stringify(errs(imp(Buffer.from(JSON.stringify(js)), 'e.json'))), /없는 형식 유형: nope/);
    // 값이 없는 칸·빈 정상 연락처는 채점 요청 쪽 값에 없음
    assert.deepEqual(RF.split({ allowed_contacts: [], format_fail_types: ['contact'], x: [] }, D.FIELDS).llm, { x: [] }); assert.deepEqual(RF.split({ allowed_contacts: ['1'] }, D.FIELDS).llm, { allowed_contacts: ['1'] });
  } finally { try { store.close(); } catch {} }
});
module.exports = { HIT, MISS };
