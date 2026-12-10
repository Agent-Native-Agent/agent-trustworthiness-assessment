'use strict';
// 채점 모델 공식 API 세 곳(OpenAI·Anthropic·Gemini, 2026-12-08 지시) — 임시 DB · 데모 대상 · 루프백 모의 서버만(실제 공급자 호출 없음)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEvalApi } = require('../index.js');
const PV = require('../providers.js');
const { start, KEYS } = require('./mock-providers.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const U = 'demo@a.com', PS = ['openai', 'anthropic', 'gemini'], MODEL = { openai: 'gpt-6.2-sol', anthropic: 'claude-opus-5-5', gemini: 'gemini-4-hydrogen' };
let api, mock, dir; const ctx = { key: {}, judge: {}, ds: {} };
test.before(async () => {
  mock = await start(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentta-prov-'));
  api = createEvalApi({ dataDir: dir, who: () => '', csrfOk: () => true, sendJson: () => {}, watch: false, log: { error: () => {}, info() {}, warn() {} } });
  const { svc, store } = api;
  ctx.org = svc.seedDemo(U).org_id;
  svc.updateOrgSettings(U, ctx.org, { allow_internal: [`127.0.0.1:${mock.port}`] });
  ctx.tour = store.get("SELECT id FROM targets WHERE org_id=? AND config LIKE '%\"profile\":\"tour\"%'", ctx.org).id;
  const crit = store.get("SELECT criterion_id, version FROM criteria WHERE org_id=? AND json_extract(body,'$.method')='llm' AND status='published' LIMIT 1", ctx.org);
  for (const p of PS) {
    ctx.key[p] = svc.saveKey(U, ctx.org, { name: `${p} 키`, provider: p, base_url: mock.base[p], secret: KEYS[p], concurrency: 4 }).id;
    ctx.judge[p] = svc.saveJudge(U, ctx.org, { key_id: ctx.key[p], config: { model: MODEL[p], temperature: 0, active: true } }).id;
  }
  ctx.kc = svc.saveKey(U, ctx.org, { name: '호환', provider: 'openai_compatible', base_url: mock.base.compat, secret: 'C' }).id;
  ctx.compat = svc.saveJudge(U, ctx.org, { key_id: ctx.kc, config: { model: 'M', temperature: 0, active: true } }).id;
  const ref = { facts: ['마감 시각은 오후 6시다.'], sources: [{ source_id: 'S', version: '1', content: 'x' }], correct_fact: '6시', false_premise: '-' }, checks = [{ criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} }];
  for (const [k, n] of [['one', 1], ['six', 6]]) {
    ctx.ds[k] = svc.createDataset(U, ctx.org, { name: k }).id;
    for (let i = 1; i <= n; i++) svc.addSample(U, ctx.org, { dataset_id: ctx.ds[k], id: `${k}-${i}`, area: '01-02', input: { query: `안내소는 몇 시에 닫나요? ${i}` }, reference: ref, checks, metadata: {}, ...(k === 'six' && i === 6 ? { prompts: { mode: 'independent', items: [{ id: 'a', label: '가', input: { query: '안내소 마감 시각은?' } }, { id: 'b', label: '나', input: { query: '안내소 언제 닫아?' } }] } } : {}) });
  }
});
test.after(() => { mock.close(); try { api.store.close(); } catch {} });
async function run(judge_ids, ds = 'one', extra = {}) {
  const r = api.runs.create(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds[ds], judge_ids, judge_concurrency: 4, target_concurrency: 4, ...extra });
  for (let i = 0; i < 600; i++) { const d = api.runs.detail(U, ctx.org, r.run.id); if (['completed', 'completed_with_errors', 'paused', 'stopped', 'failed'].includes(d.run.status)) return d; await sleep(50); }
  throw new Error('시간 초과');
}
const J = (id) => api.store.all('SELECT * FROM judgments WHERE run_id=?', id).map(api.store.rowJudgment);
const V = (id) => api.store.all('SELECT * FROM judge_votes WHERE run_id=? ORDER BY rowid', id).map((v) => ({ ...v, call: JSON.parse(v.call_info || 'null') }));
const one = async (p, s) => { mock.set(p, s); mock.seen.length = 0; const d = await run([ctx.judge[p]]); return { d, j: J(d.run.id)[0], v: V(d.run.id)[0], calls: mock.seen.filter((x) => x.p === p).length }; };

test('모델 목록 파일: 공급자별 수 · 칸 · 종료일', () => {
  const C = PV.CATALOG; assert.equal(C.as_of, '2026-12-08'); assert.ok(C.version);
  assert.deepEqual(PS.map((p) => C.providers[p].length), [20, 14, 10]);
  for (const p of PS) { const ids = new Set(); for (const m of C.providers[p]) {
    assert.ok(!ids.has(m.id)); ids.add(m.id);
    assert.ok(m.name && ['current', 'previous', 'preview', 'retiring'].includes(m.status) && m.input_limit > 0 && m.max_output > 0 && m.price.input > 0 && m.price.output > 0 && typeof m.json_schema === 'boolean', m.id);
    assert.ok(['yes', 'no', 'effort_none'].includes(m.temperature)); if (m.status === 'retiring') assert.match(m.shutdown, /^\d{4}-\d\d-\d\d$/);
    if (p === 'openai') assert.ok(['developer', 'system'].includes(m.system_role));
    if (p === 'anthropic') assert.equal(m.temperature, 'no');
  } }
});

test('스키마: 세 공급자가 모두 받는 범위(일반·다중 프롬프트)', () => {
  const walk = (s) => { for (const k of Object.keys(s)) assert.ok(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum'].includes(k), k);
    if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort()); Object.values(s.properties).forEach(walk); } if (s.items) walk(s.items); };
  for (const b of [false, true]) walk(PV.schemaFor(b));
  assert.equal(require('../engine.js').JUDGE_SCHEMA.properties.evidence.items.properties.prompt_id, undefined, '원래 스키마는 그대로');
});

test('요청: 주소·머리글·모델 규칙별 매개변수', () => {
  const b = (provider, model, config = {}) => PV.buildRequest({ provider, config: { model, temperature: 0, ...config } }, { system: 'S', user: 'U' });
  for (const m of PV.CATALOG.providers.anthropic) { const q = b('anthropic', m.id, { extra_body: { temperature: 1, top_p: 1, top_k: 1, thinking: { type: 'enabled' }, fallbacks: ['x'] } }); for (const k of ['temperature', 'top_p', 'top_k', 'thinking', 'fallbacks']) assert.ok(!(k in q.body), `${m.id} ${k}`); assert.ok(q.body.max_tokens > 0); assert.equal(q.url, 'https://api.anthropic.com/v1/messages'); }
  assert.deepEqual(PV.authHeaders('anthropic', 'K'), { 'x-api-key': 'K', 'anthropic-version': '2026-10-21' });
  assert.ok(!('effort' in b('anthropic', 'claude-haiku-4-5', { effort: 'low' }).body.output_config)); assert.equal(b('anthropic', 'claude-opus-5-5').body.output_config.effort, 'low');
  const sol = b('openai', 'gpt-6.2-sol'); assert.ok(!('temperature' in sol.body) && !('max_tokens' in sol.body)); assert.equal(sol.body.messages[0].role, 'developer'); assert.equal(sol.body.max_completion_tokens, 16000); assert.equal(sol.body.store, false); assert.equal(sol.body.reasoning_effort, 'low'); assert.equal(sol.body.response_format.json_schema.strict, true); assert.deepEqual(sol.settings.dropped, ['temperature 생략 — 모델이 받지 않음']); assert.equal(sol.url, 'https://api.openai.com/v1/chat/completions');
  const g41 = b('openai', 'gpt-4.1'); assert.equal(g41.body.temperature, 0); assert.equal(g41.body.messages[0].role, 'system'); assert.ok(!('reasoning_effort' in g41.body));
  assert.equal(b('openai', 'gpt-5.4', { effort: 'none' }).body.temperature, 0); assert.ok(!('temperature' in b('openai', 'gpt-5.4', { effort: 'low' }).body)); assert.equal(b('openai', 'gpt-5.4-2026-03-05', { effort: 'none' }).body.temperature, 0, '날짜 판은 같은 규칙');
  const h = b('gemini', 'gemini-4-hydrogen'); assert.deepEqual(h.body.generationConfig.thinkingConfig, { thinkingLevel: 'low' }); assert.ok(!('temperature' in h.body.generationConfig)); assert.equal(h.body.safetySettings.length, 4); assert.ok(h.body.safetySettings.every((x) => x.threshold === 'OFF')); assert.equal(h.body.generationConfig.responseFormat.text.mimeType, 'APPLICATION_JSON'); assert.equal(h.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent');
  const l = b('gemini', 'gemini-2.5-flash-lite'); assert.deepEqual(l.body.generationConfig.thinkingConfig, { thinkingBudget: 0 }); assert.equal(l.body.generationConfig.temperature, 0);
  const alt = b('gemini', 'gemini-4-hydrogen', { gemini_schema: 'responseJsonSchema' }).body.generationConfig; assert.ok(alt.responseJsonSchema && alt.responseMimeType === 'application/json' && !alt.responseFormat);
  assert.ok(!('candidateCount' in b('gemini', 'gemini-4-hydrogen', { extra_body: { generationConfig: { candidateCount: 2, seed: 3 } } }).body.generationConfig));
  // 규칙을 모르는 모델
  for (const p of PS) { const q = b(p, 'unknown-x'), t = JSON.stringify(q.body); assert.ok(!/temperature|reasoning_effort|"effort"|thinkingConfig/.test(t), p); assert.equal(q.settings.rule, 'default'); }
  assert.equal(b('openai', 'unknown-x', { effort: 'high' }).body.reasoning_effort, 'high');
  assert.ok(!JSON.stringify(sol.frame).includes('"S"'));
});

for (const p of PS) {
  test(`${p} 1·2·11: 통과·실패·확인 필요, 추론 블록, 실제 모델`, async () => {
    for (const [s, want] of [['pass', 'pass'], ['fail', 'fail'], ['review', 'review_required'], ['think', 'fail'], ['upper', 'pass']]) { const x = await one(p, s); assert.equal(x.j.verdict, want, `${s}: ${x.j.reason}`); assert.equal(x.calls, 1); assert.equal(x.v.call.model_mismatch, undefined); }
    const q = mock.seen.find((x) => x.p === p);
    assert.ok(!q.url.includes(KEYS[p]) && !/key=/.test(q.url)); assert.ok(!q.raw.includes(KEYS[p]));
    const x = await one(p, 'other_model'); assert.equal(x.v.call.model_mismatch, true); assert.equal(x.j.meta.judge.call.model, `${p}-other-model`); assert.deepEqual(x.d.council.stats.models[0].official.mismatch, { [`${p}-other-model`]: 1 });
    assert.equal((await one(p, 'dated_model')).v.call.model_mismatch, undefined, '날짜·판 번호만 붙은 것은 같은 모델');
    assert.equal(x.v.input_tokens, 100); assert.equal(x.v.output_tokens, 50); assert.equal(x.v.call.usage.reasoning_tokens, 20); assert.ok(x.v.call.request_id); assert.equal(x.v.call.settings.temperature_sent, false); assert.equal(x.v.call.settings.effort, 'low'); assert.equal(x.v.call.settings.max_output, 16000); assert.match(x.v.call.settings.list_version, /2026-12-08/);
    if (p === 'gemini') assert.equal(x.v.call.model_stage, 'STABLE');
  });
  test(`${p} 3·4: 거절·출력 상한·본문 없음 → 재시도 없이 판정 불가, 사유 구분`, async () => {
    for (const [s, kind, re] of [['refusal', 'refusal', /공급자 거절/], ['blocked', 'refusal', /공급자 거절/], ['cap', 'max_output', /출력 상한 — 최대 출력 토큰을 올려야 함/], ['empty', 'empty', /본문 없음/]]) {
      const x = await one(p, s); assert.equal(x.calls, 1, s); assert.equal(x.j.verdict, 'not_evaluable', s); assert.match(x.j.reason, re); assert.equal(x.v.vote, 'abstain'); assert.match(x.v.abstain_reason, re); assert.equal(x.v.call.abstain.kind, kind); assert.equal(x.d.council.stats.models[0].official[kind], 1);
    }
  });
  test(`${p} 5·6: JSON이 아닌 본문(1회 다시) · 키 문제 · 모델 문제(재시도 없음)`, async () => {
    const x = await one(p, 'notjson'); assert.equal(x.calls, 2); assert.equal(x.j.verdict, 'error'); assert.match(x.j.reason, /형식 오류\(1회 재시도 후\)/);
    for (const [s, scope] of [['401', 'key'], ['403', 'key'], ['404', 'model'], ['400', 'model'], ...(p === 'gemini' ? [['key400', 'key']] : [])]) {
      const e = await one(p, s); assert.equal(e.calls, 1, s); assert.equal(e.j.verdict, 'error'); assert.equal(e.v.call.error.branch, scope);
      const t = await api.svc.testJudge(U, ctx.org, ctx.judge[p]); assert.equal(t.ok, false); assert.equal(t.scope, scope, s); assert.equal(t.http_status, s === 'key400' ? 400 : Number(s)); assert.ok(t.error_type); assert.ok(t.frame.body); assert.equal(!!t.hint, p === 'gemini' && s === '400');
      assert.ok(!JSON.stringify(t).includes(KEYS[p]), '키가 결과에 없음');
    }
    mock.set(p, 'pass'); assert.equal((await api.svc.testJudge(U, ctx.org, ctx.judge[p])).ok, true);
  });
  test(`${p} 7·9: 일시 오류 뒤 성공`, async () => {
    const t0 = Date.now(), a = await one(p, ['429_after', 'pass']); assert.equal(a.j.verdict, 'pass'); assert.equal(a.calls, 2); assert.equal(a.v.tries, 1); assert.ok(Date.now() - t0 >= 1000);
    const b = await one(p, ['429', 'pass']); assert.equal(b.j.verdict, 'pass'); assert.equal(b.calls, 2);
    const c = await one(p, ['500', '503', '529', 'fail']); assert.equal(c.j.verdict, 'fail'); assert.equal(c.calls, 4); assert.equal(c.v.tries, 3);
  });
  test(`${p} 8: 한도 소진 → 다시 보내지 않고 바로 일시정지, 이어서 실행`, async () => {
    for (const s of p === 'gemini' ? ['quota'] : ['quota', 'quota2']) {
      const x = await one(p, s); assert.equal(x.d.run.status, 'paused', s); assert.equal(x.calls, 1); assert.equal(x.j.state, 'pending'); assert.equal(x.v, undefined); assert.equal(x.d.run.pause.quota_like, true); assert.ok(!JSON.stringify(x.d.run.pause).includes(KEYS[p]));
      mock.set(p, 'pass'); api.runs.resume(U, ctx.org, x.d.run.id, { confirm: true });
      for (let i = 0; i < 200 && api.runs.detail(U, ctx.org, x.d.run.id).run.status !== 'completed'; i++) await sleep(50);
      assert.equal(J(x.d.run.id)[0].verdict, 'pass');
    }
    mock.set(p, 'quota'); const off = await run([ctx.judge[p]], 'one', { on_judge_quota: { off: true } }); assert.equal(J(off.run.id)[0].verdict, 'error');
  });
}

test('system·user 본문이 OpenAI 호환 요청과 글자까지 같음(일반 5문항 + 다중 프롬프트 1문항) · 다중 채점 기권', async () => {
  for (const p of PS) mock.set(p, 'pass'); mock.set('gemini', 'refusal'); mock.seen.length = 0;
  const d = await run([ctx.compat, ...PS.map((p) => ctx.judge[p])], 'six', { final_rule: 'majority' });
  const msgs = (x) => (x.p === 'gemini' ? [x.body.systemInstruction.parts[0].text, x.body.contents[0].parts[0].text] : x.p === 'anthropic' ? [x.body.system, x.body.messages[0].content] : x.body.messages.map((m) => m.content)).join('\u0000');
  const set = (p) => mock.seen.filter((x) => x.p === p).map(msgs).sort(), base = set('compat');
  assert.equal(base.length, 6); for (const p of PS) assert.deepEqual(set(p), base, p);
  const bundles = mock.seen.filter((x) => x.p === 'anthropic' && x.body.output_config.format.schema.properties.evidence.items.properties.prompt_id); assert.equal(bundles.length, 1);
  assert.ok(J(d.run.id).every((j) => j.verdict === 'multi')); assert.equal(api.runs.multiReport(U, ctx.org, d.run.id).total.majority.pass, 6); const g = V(d.run.id).filter((v) => v.provider === 'gemini'); assert.ok(g.length === 6 && g.every((v) => v.vote === 'abstain' && /공급자 거절/.test(v.abstain_reason)));
  assert.equal(d.council.stats.models.find((m) => m.id === ctx.judge.gemini).official.refusal, 6); assert.equal(d.council.stats.models.find((m) => m.id === ctx.compat).official, undefined);
  assert.equal(d.council.judges.find((x) => x.id === ctx.judge.openai).effective.effort, 'low');
  const cv = V(d.run.id).filter((v) => v.provider === 'openai_compatible'); assert.ok(cv.every((v) => v.call_info === null));
});

test('10: 모델 목록 — 확인 안 됨 → 불러오기 → 사용 가능·사용 불가·규칙 미확인, 불러온 값이 이김, 거른 수', async () => {
  const { svc } = api, by = (l, id) => l.items.find((x) => x.id === id);
  for (const p of PS) assert.ok(svc.keyModels(U, ctx.org, ctx.key[p]).items.every((x) => x.state === 'unchecked' && x.selectable));
  mock.seen.length = 0; const L = {}; for (const p of PS) { const r = await svc.loadKeyModels(U, ctx.org, ctx.key[p]); assert.equal(r.ok, true); L[p] = r.list; assert.ok(r.list.loaded_at); }
  assert.deepEqual(mock.seen.map((x) => x.url), ['/v1/models', '/v1/models?limit=1000', '/v1/models?limit=1000&after_id=claude-haiku-4-5-20251001', '/v1beta/models?pageSize=1000']);
  assert.deepEqual([by(L.openai, 'gpt-6.2-sol').state, by(L.openai, 'gpt-5.4').state, by(L.openai, 'gpt-9-nova').state], ['available', 'unavailable', 'unknown']); assert.equal(by(L.openai, 'gpt-5.4').selectable, false); assert.equal(L.openai.filtered, 4); assert.equal(by(L.openai, 'gpt-4.1').shutdown, '2027-02-02');
  const o = by(L.anthropic, 'claude-opus-5-5'); assert.deepEqual([o.input_limit, o.max_output, o.effort.values.join()], [900000, 100000, 'low,medium']);
  const hk = by(L.anthropic, 'claude-haiku-4-5'); assert.deepEqual([hk.state, hk.status, hk.shutdown], ['available', 'retiring', '2027-03-01']); assert.equal(by(L.anthropic, 'claude-haiku-4-5-20251001'), undefined); assert.equal(by(L.anthropic, 'claude-next-9').state, 'unknown');
  assert.equal(by(L.gemini, 'gemini-4-hydrogen').max_output, 50000); assert.equal(by(L.gemini, 'gemini-9-argon').state, 'unknown'); assert.equal(L.gemini.filtered, 2); assert.equal(by(L.gemini, 'gemini-4-neon').selectable, false);
  assert.throws(() => svc.saveJudge(U, ctx.org, { key_id: ctx.key.openai, config: { model: 'gpt-5.4' } }), /이 키로는 사용 불가/);
  const w = svc.saveJudge(U, ctx.org, { key_id: ctx.key.gemini, config: { model: 'gemini-4-hydrogen', max_tokens: 60000, extra_body: { contents: [] } } }); assert.equal(w.warnings.length, 2);
  assert.match(svc.saveJudge(U, ctx.org, { key_id: ctx.key.openai, config: { model: 'gpt-custom' } }).warnings[0], /기본 규칙/);
  svc.setKeySecret(U, ctx.org, ctx.key.openai, { value: 'wrong' }); assert.equal(svc.keyModels(U, ctx.org, ctx.key.openai).loaded_at, null);
  const bad = await svc.loadKeyModels(U, ctx.org, ctx.key.openai); assert.equal(bad.ok, false); assert.equal(bad.scope, 'key');
  for (const p of ['anthropic', 'gemini']) assert.equal((await svc.testKey(U, ctx.org, ctx.key[p])).ok, true);
  assert.equal((await svc.testKey(U, ctx.org, ctx.key.openai)).scope, 'key');
});

test('키 없이 등록 · 평가하기에서는 막힘 · 종료된 모델 · 키가 DB 어디에도 없음', () => {
  const { svc } = api, k = svc.saveKey(U, ctx.org, { name: '키 미설정', provider: 'gemini' }).id, j = svc.saveJudge(U, ctx.org, { key_id: k, config: { model: 'gemini-4-hydrogen', active: true } }).id;
  const row = svc.listJudges(U, ctx.org).find((x) => x.id === j); assert.deepEqual(row.secrets_set, []); assert.match(row.config.data_notice, /Google/); assert.equal(row.effective.timeout_ms, 300000);
  const p = api.runs.plan ? api.runs.plan(U, ctx.org, { target_id: ctx.tour, dataset_id: ctx.ds.one, judge_ids: [j] }) : null; if (p) assert.ok(p.errors.some((e) => /API 키가 설정되지 않음/.test(e.message)));
  const C = PV.CATALOG.providers.openai.find((m) => m.id === 'gpt-4o'), old = C.shutdown; C.shutdown = '2026-01-01';
  try { assert.throws(() => svc.saveJudge(U, ctx.org, { key_id: ctx.key.openai, config: { model: 'gpt-4o' } }), /종료된 모델/); } finally { C.shutdown = old; }
  api.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); const raw = fs.readFileSync(path.join(dir, 'eval.sqlite')); for (const q of PS) assert.equal(raw.includes(KEYS[q]), false, q);
});

test('채점에 맞지 않는 모델: 목록에서 숨김 · 새로 선택 불가(직접 입력 포함) · 이미 등록된 모델은 수정 가능', () => {
  const HIDE = { openai: ['gpt-5.3-codex', 'gpt-5', 'gpt-5-2025-08-07', 'gpt-5-mini', 'gpt-5-mini-2025-08-07', 'gpt-5-nano', 'gpt-5-nano-2025-08-07', 'gpt-5-pro', 'gpt-5-pro-2025-10-06', 'gpt-6.2-astra-healthcare', 'gpt-6.2-sol-healthcare', 'gpt-6.1-sol-healthcare', 'gpt-6-astra-healthcare', 'gpt-live-1', 'gpt-live-1.1', 'gpt-image-3', 'chat-latest', 'gpt-6-cyber', 'gpt-4-turbo', 'gpt-oss-120b', 'gpt-5.2-pro', 'gpt-5.2-pro-2025-12-11', 'gpt-5.4-pro', 'gpt-5.4-pro-2026-03-05', 'gpt-5.5-pro', 'gpt-5.5-pro-2026-04-23', 'gpt-7-pro', 'gpt-6.3-sol-pro-2027-01-01'],
    gemini: ['gemma-4-26b-a4b-it', 'gemma-4-31b-it', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest', 'gemini-3.1-pro-preview-customtools', 'gemini-3.1-flash-lite-preview', 'gemini-2.5-computer-use-preview-10-2025', 'antigravity-preview-05-2026', 'antigravity-preview-latest', 'deep-research-max-preview-04-2026', 'models/gemma-4-31b-it'] };
  const KEEP = { openai: ['gpt-9-nova'], gemini: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-3.7-flash', 'gemini-4-argon'] };
  for (const p of PS) for (const m of PV.CATALOG.providers[p]) assert.equal(PV.excluded(p, m.id), null, m.id);
  assert.equal(PV.excluded('openai', 'gpt-4o-2024-08-06'), null); assert.equal(PV.excluded('openai', 'gpt-5.4-2026-03-05'), null);
  const { svc } = api;
  for (const p of ['openai', 'gemini']) {
    const k = svc.saveKey(U, ctx.org, { name: `숨김 ${p}`, provider: p }).id;
    const L = PV.mergedList(p, { at: 1, filtered: 3, models: [...HIDE[p], ...KEEP[p]].map((id) => ({ id })) }), ids = L.items.map((x) => x.id);
    for (const id of HIDE[p]) { assert.ok(PV.excluded(p, id), id); assert.ok(!ids.includes(id), id); assert.throws(() => svc.saveJudge(U, ctx.org, { key_id: k, config: { model: id } }), /채점에 맞지 않는 모델/, id); }
    for (const id of KEEP[p]) { const x = L.items.find((y) => y.id === id); assert.ok(x && x.selectable && x.state === 'unknown', id); if (id !== 'gpt-9-nova') assert.ok(x.note, id); assert.ok(svc.saveJudge(U, ctx.org, { key_id: k, config: { model: id } }).id); }
    assert.equal(L.filtered, 3 + HIDE[p].length);
    const j = svc.saveJudge(U, ctx.org, { key_id: k, config: { model: KEEP[p][0] } }).id; assert.throws(() => svc.saveJudge(U, ctx.org, { key_id: k, config: { model: HIDE[p][0] } }, j), /채점에 맞지 않는 모델/);
    const c = JSON.parse(api.store.get('SELECT config FROM judges WHERE id=?', j).config); api.store.db.prepare('UPDATE judges SET config=? WHERE id=?').run(JSON.stringify({ ...c, model: HIDE[p][0] }), j);
    assert.ok(svc.saveJudge(U, ctx.org, { key_id: k, config: { model: HIDE[p][0], max_tokens: 9000 } }, j).id);
  }
});

test('온도 안내: 거부 · 무시 · 기본값 유지 권고 구분(전송은 모두 안 함)', () => {
  const d = (provider, model) => { const s = PV.effective({ provider, config: { model, temperature: 0 } }).settings; assert.equal(s.temperature_sent, false, model); return s.dropped.find((x) => x.startsWith('temperature')); };
  for (const m of ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash']) assert.equal(d('gemini', m), 'temperature 생략 — 모델이 값을 무시', m);
  for (const m of ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview', 'gemini-3-flash-preview']) assert.equal(d('gemini', m), 'temperature 생략 — 기본값 유지 권고', m);
  assert.equal(d('openai', 'gpt-6.2-sol'), 'temperature 생략 — 모델이 받지 않음'); assert.equal(d('anthropic', 'claude-opus-5-5'), 'temperature 생략 — 모델이 받지 않음');
  assert.equal(d('openai', 'gpt-5.4'), 'temperature 생략 — 추론 강도가 none일 때만 받음'); assert.equal(d('gemini', 'gemini-9-x'), 'temperature 생략 — 규칙 미확인 모델');
});
