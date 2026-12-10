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
  const a = createAicat({ dataDir: dir, isOperator: (e) => e === 'op@x.kr', HttpError, audit: (...x) => log.push(x), sync: false, env: { ANA_CATALOG_REPO: 'off' } });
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

// 원본 = Git 저장소(2026-12-10): 받은 사본을 읽고, 새 커밋을 받으면 바뀌고, 깨진 분류 체계면 내장 사본으로
test('카탈로그 원본 저장소 받기: 받은 사본 · 새 커밋 반영 · 깨지면 내장 사본', async () => {
  const { execFileSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicat-git-'));
  const src = path.join(root, 'src'), sub = path.join(src, 'evaluate', 'aicat'), items = path.join(sub, 'items');
  fs.mkdirSync(items, { recursive: true });
  const AI = path.join(__dirname, '../aicat');
  fs.copyFileSync(path.join(AI, 'taxonomy.json'), path.join(sub, 'taxonomy.json'));
  const rel = (v) => JSON.stringify({ version: v, released: '2026-12-10', changes: [{ version: v, date: '2026-12-10', text: 'test' }] });
  fs.writeFileSync(path.join(sub, 'release.json'), rel('9.0.0'));
  fs.writeFileSync(path.join(items, 'T-ONE.json'), JSON.stringify({ id: 'T-ONE', name: '시험 항목', item_type: '벤치마크', criteria: [] }));
  const g = (...a) => execFileSync('git', a, { cwd: src, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); g('-c', 'user.name=t', '-c', 'user.email=t@x.kr', 'add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@x.kr', 'commit', '-q', '-m', 'first');
  const dir = path.join(root, 'data'); fs.mkdirSync(dir);
  const log = [];
  const a = createAicat({ dataDir: dir, isOperator: (e) => e === 'op@x.kr', HttpError, audit: (...x) => log.push(x), sync: false, env: { ANA_CATALOG_REPO: 'file://' + src }, log: { error() {} } });
  assert.strictEqual(a.data('op@x.kr').source.source, 'builtin');
  const s1 = await a.syncNow('op@x.kr');
  assert.strictEqual(s1.source, 'github'); assert.strictEqual(s1.error, null); assert.ok(s1.commit);
  let d = a.data('op@x.kr');
  assert.strictEqual(d.release.version, '9.0.0'); assert.deepStrictEqual(d.items.map((x) => x.id), ['T-ONE']);
  fs.writeFileSync(path.join(sub, 'release.json'), rel('9.1.0'));
  g('-c', 'user.name=t', '-c', 'user.email=t@x.kr', 'commit', '-q', '-am', 'second');
  const s2 = await a.syncNow('timer');
  assert.notStrictEqual(s2.commit, s1.commit); assert.strictEqual(s2.subject, 'second');
  assert.strictEqual(a.data('op@x.kr').release.version, '9.1.0');
  assert.deepStrictEqual(log.filter((x) => x[1] === 'aicat.sync').length, 2);
  fs.writeFileSync(path.join(sub, 'taxonomy.json'), '{broken');
  g('-c', 'user.name=t', '-c', 'user.email=t@x.kr', 'commit', '-q', '-am', 'broken');
  await a.syncNow('timer');
  d = a.data('op@x.kr');
  assert.strictEqual(d.source.source, 'builtin'); assert.strictEqual(d.taxonomy.counts.criteria, 91);
  const bad = createAicat({ dataDir: path.join(root, 'data2'), isOperator: () => true, HttpError, sync: false, env: { ANA_CATALOG_REPO: 'file://' + path.join(root, 'none') }, log: { error() {} } });
  fs.mkdirSync(path.join(root, 'data2'));
  const s3 = await bad.syncNow('timer');
  assert.ok(s3.error); assert.strictEqual(s3.source, 'builtin');
  await assert.rejects(createAicat({ dataDir: dir, isOperator: () => true, HttpError, sync: false, env: { ANA_CATALOG_REPO: 'off' } }).syncRequest('op@x.kr'), (e) => e.status === 400);
});
