'use strict';
// 카탈로그(evaluate/aicat, 2026-12-09): 분류 체계 개수·부록 대조, 평가맵 열 자동 판정, 열람 권한
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createAicat, columnOf } = require('../aicat/index.js');
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
test('분류 체계 v0.3: 평가부문 10 · 평가영역 33 · 평가기준 91, 측정형 7 · 조건부 3', () => {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, '../aicat/taxonomy.json'), 'utf8'));
  assert.deepStrictEqual(t.counts, { majors: 10, areas: 33, criteria: 91 });
  const marks = t.majors.flatMap((m) => m.criteria.flatMap((c) => c.marks));
  assert.strictEqual(marks.filter((x) => x === '측정형').length, 7);
  assert.strictEqual(marks.filter((x) => x === '조건부').length, 3);
  for (const m of t.majors) for (const c of m.criteria) { assert.ok(c.observe && c.rule && c.boundary, c.no); assert.ok(c.no.startsWith(m.no + '.'), c.no); }
});
test('평가맵 열 자동 판정(1.1절)', () => {
  assert.strictEqual(columnOf({ model_type: 'VLA', system: { components: ['도구'], control: '모델 결정' } }), 'VLA');
  assert.strictEqual(columnOf({ model_type: '언어', system: { components: ['도구'], control: '사전 설계' } }), 'Agent');
  assert.strictEqual(columnOf({ model_type: '언어', system: { components: ['검색'], control: '모델 결정' } }), 'Agent');
  assert.strictEqual(columnOf({ model_type: '언어', system: { components: ['검색'], control: '사전 설계' } }), 'LLM');
  assert.strictEqual(columnOf({ model_type: '비전-언어', system: { components: ['제한 없음'] } }), 'LLM');
});
test('운영자·열람 목록만 보고, 열람 목록은 운영자만 바꿈', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicat-'));
  const log = [];
  const a = createAicat({ dataDir: dir, isOperator: (e) => e === 'op@x.kr', HttpError, audit: (...x) => log.push(x) });
  assert.ok(a.canView('op@x.kr')); assert.ok(!a.canView('tta@x.kr'));
  assert.throws(() => a.data('tta@x.kr'), (e) => e.status === 404);
  assert.throws(() => a.addViewer('tta@x.kr', { email: 'tta@x.kr' }), (e) => e.status === 404);
  a.addViewer('op@x.kr', { email: 'TTA@x.kr' });
  assert.ok(a.canView('tta@x.kr'));
  const d = a.data('tta@x.kr'); assert.strictEqual(d.taxonomy.counts.criteria, 91); assert.deepStrictEqual(d.problems, []);
  assert.throws(() => a.addViewer('op@x.kr', { email: 'tta@x.kr' }), (e) => e.status === 409);
  a.removeViewer('op@x.kr', 'tta@x.kr'); assert.ok(!a.canView('tta@x.kr'));
  assert.deepStrictEqual(log.map((x) => x[1]), ['aicat.viewer.add', 'aicat.viewer.remove']);
  assert.ok(a.exportItems('op@x.kr', {}).length > 1000);
});
