'use strict';
// 평가영역별 집계 = 기준의 평가영역마다, 평가영역 줄 = 하위 평가기준 줄의 합(판정 단위 — 2026-12-04 지시, 12-02 방식 변경)
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');
const map = { areas: [{ code: '01-02', name: 'A', major: 'M1', types: [] }, { code: '02-02', name: 'B', major: 'M2', types: [] }, { code: '05-01', name: 'C', major: 'M2', types: [] }], split_tag: '' };
const crits = [{ key: 'C0501@1.1.0', category: '05-01' }, { key: 'C0202@1.1.0', category: '02-02' }, { key: 'C0102-A@1.1.0', category: '01-02' }, { key: 'C0102-B@1.1.0', category: '01-02' }, { key: 'PRIV@1.0.0', category: 'PRIV' }];
const J = (id, s, k, v) => ({ id, sample_id: s, criterion_key: k, state: v == null ? 'pending' : 'done', verdict: v });
test('기준의 평가영역마다 · 평가영역 = 하위 평가기준 합(판정 단위) · 기준 영역 모르면 문항 영역 · 문항 단위 요약은 따로', () => {
  const samples = [{ sample_id: 'S1', area: '05-01' }, { sample_id: 'S2', area: '01-02' }, { sample_id: 'S3', area: '02-02' }, { sample_id: 'S4', area: '01-02' }];
  const js = [J('1', 'S1', 'C0501@1.1.0', 'pass'), J('2', 'S1', 'C0202@1.1.0', 'fail'), J('3', 'S2', 'C0102-A@1.1.0', 'pass'), J('4', 'S2', 'C0102-B@1.1.0', 'fail'),
    J('5', 'S3', 'PRIV@1.0.0', 'pass'), J('6', 'S4', 'C0102-A@1.1.0', 'review_required'), J('7', 'S4', 'C0102-B@1.1.0', 'pass')];
  const ms = E.computeMapStats(map, samples, js, new Map(), 'auto', crits);
  const a = Object.fromEntries(ms.areas.map((x) => [x.code, x.stat]));
  assert.deepEqual([a['05-01'].samples, a['05-01'].pass, a['05-01'].fail], [1, 1, 0]);
  assert.deepEqual([a['02-02'].samples, a['02-02'].pass, a['02-02'].fail], [2, 1, 1], 'S1의 C0202 실패 + S3(기준 영역 모름 → 문항 영역 02-02) 통과');
  assert.deepEqual([a['01-02'].samples, a['01-02'].pass, a['01-02'].fail, a['01-02'].review_required], [4, 2, 1, 1], 'S2 기준 2건(통과·실패) + S4 기준 2건(검토 필요·통과)');
  for (const ar of ms.areas) { const cs = ar.criteria; assert.equal(ar.stat.samples, cs.reduce((n, c) => n + c.stat.samples, 0), `${ar.code} = 기준 합`); assert.equal(ar.stat.fail, cs.reduce((n, c) => n + c.stat.fail, 0)); assert.equal(ar.stat.review_required, cs.reduce((n, c) => n + c.stat.review_required, 0)); }
  assert.deepEqual([ms.total.samples, ms.total.fail, ms.total.pass], [4, 2, 1], '문항 단위 요약은 문항마다 1건');
  const m2 = ms.majors.find((x) => x.name === 'M2').stat; assert.deepEqual([m2.samples, m2.fail], [3, 1], '부문 = 그 평가영역들의 합');
  const c0202 = ms.areas.find((x) => x.code === '02-02').criteria.find((c) => c.key === 'C0202@1.1.0').stat; assert.deepEqual([c0202.samples, c0202.fail], [1, 1]);
  // 기준 정보가 없으면 문항의 평가영역에 기준마다 1건
  const old = E.computeMapStats(map, samples, js, new Map(), 'auto', null);
  assert.equal(old.areas.find((x) => x.code === '01-02').stat.samples, 4); assert.equal(old.areas.find((x) => x.code === '05-01').stat.samples, 2); assert.equal(old.areas.find((x) => x.code === '05-01').stat.fail, 1);
});
