'use strict';
// evaluate/multi.js — 다중 채점 결과를 집계 방식별로 나란히(2026-12-08 지시).
//
// 채점 모델이 2개 이상인 실행에는 실행 단위의 단일 최종 판정이 없다. 저장된 모델별 판정(judge_votes_cur)에서 읽을 때마다 계산한다(채점 모델을 다시 부르지 않음).
//   집계 방식 = 엄격 판정(any_fail — 하나라도 실패면 실패, 이름은 2026-12-08 지시) · 다수결 · 만장일치(council.decide의 정의 그대로) + 채점 모델마다 단독('model:<채점 모델 id>')
//   다수결에서 가장 많은 판정이 둘 이상이면 '동률'(tie) — council.decide로는 검토 필요이던 것 중 일부를 따로 센 것이라 실패·통과·판정 불가 수는 예전 다수결과 같다
//   모델별 판정이 없는 판정(규칙으로 정해진 것 등)은 저장된 판정이 모든 집계 방식에서 같다
// 새 실행은 judgments.verdict = 'multi'(모델별 판정). 2026-12-08 전 실행은 그때 규칙의 최종 판정이 남아 있지만 읽을 때 쓰지 않는다(값은 그대로 둠).
const C = require('./council.js');
const E = require('./engine.js');
const P = require('./providers.js');

const METHODS = ['any_fail', 'majority', 'unanimous'];
const LABEL = { any_fail: '엄격 판정', majority: '다수결', unanimous: '만장일치' };
const DEFS = [
  ['판정 불가(세 방식 공통)', '통과·실패·검토 필요를 낸 모델이 고른 모델 수의 절반 이하면 판정 불가 · 모델의 판정 불가·거절·출력 상한·채점 오류는 아래 계산에서 제외'],
  ['엄격 판정', '실패가 1개 이상이면 실패 · 실패가 없고 통과가 절반을 넘으면 통과 · 그 밖은 검토 필요'],
  ['다수결', '실패가 절반을 넘으면 실패 · 통과가 절반을 넘으면 통과 · 가장 많은 판정이 둘 이상이면 동률(예: 2 대 2, 1 대 1 대 1) · 그 밖은 검토 필요'],
  ['만장일치', '전부 실패면 실패 · 통과가 절반을 넘으면 통과(전부 통과가 아니어도 통과) · 그 밖은 검토 필요'],
  ['모델별', '그 채점 모델 하나로만 채점했을 때의 판정 · 채점 오류는 판정 불가에 포함 · 사람 판정은 반영하지 않음'],
  ['실패율', '실패 ÷ (실패 + 통과) · 검토 필요·판정 불가·동률은 분모에서 제외'],
];
const snapJudges = (snap) => (Array.isArray(snap.judges) && snap.judges.length ? snap.judges : snap.judge ? [snap.judge] : []);
const isMulti = (snap) => snapJudges(snap).length > 1;
const labelOf = (key, judges = []) => LABEL[key] || (String(key).startsWith('model:') ? ((judges.find((x) => `model:${x.id}` === key) || {}).name || key.slice(6)) : key);

const modelVerdict = (v) => v.model_verdict || ({ fail: 'fail', pass: 'pass', review: 'review_required' }[v.vote]) || 'not_evaluable';
const isTie = (c) => { const m = Math.max(c.fail, c.pass, c.review); return m > 0 && [c.fail, c.pass, c.review].filter((x) => x === m).length > 1; };
function byMethod(votes, n, kind) {
  const d = C.decide(votes, n, kind);
  return kind === 'majority' && d.verdict === 'review_required' && isTie(d.counts) ? 'tie' : d.verdict;
}
// 판정 하나: votes = 지금 유효한 모델별 판정, stages = 개별 판정(예전 다중 프롬프트)의 부분 기록
function view(votes, n, judgeIds, stages) {
  const parts = new Map(); for (const v of votes) { const k = v.part || ''; if (!parts.has(k)) parts.set(k, []); parts.get(k).push(v); }
  const methods = {}, models = {};
  if (parts.has('') && parts.size === 1) {
    for (const k of METHODS) methods[k] = byMethod(votes, n, k);
    for (const id of judgeIds) { const v = votes.find((x) => x.judge_id === id); models[id] = v ? modelVerdict(v) : 'not_evaluable'; }
  } else {   // 프롬프트·회차마다 정하고 하나라도 실패면 실패. 모델별 판정이 없는 부분(규칙으로 끝난 부분)은 기록된 판정 그대로
    const st = (stages || []).filter((x) => x.stage === 'part');
    const fold = (f) => E.sampleVerdict(st.length ? st.map((x) => { const k = `${x.prompt_id || 'p1'}#${x.rep}`; return parts.has(k) ? f(parts.get(k)) : x.verdict; }) : [...parts.values()].map(f)) || 'not_evaluable';
    for (const k of METHODS) methods[k] = fold((vs) => byMethod(vs, n, k));
    for (const id of judgeIds) models[id] = fold((vs) => { const v = vs.find((x) => x.judge_id === id); return v ? modelVerdict(v) : 'not_evaluable'; });
  }
  const counts = { fail: 0, pass: 0, review: 0, none: 0 };
  for (const v of Object.values(models)) counts[v === 'fail' ? 'fail' : v === 'pass' ? 'pass' : v === 'review_required' ? 'review' : 'none']++;
  const groups = [counts.fail, counts.pass, counts.review].filter(Boolean).sort((a, b) => b - a), split = groups.length > 1;
  const same = METHODS.every((k) => methods[k] === methods.any_fail) && ['pass', 'fail'].includes(methods.any_fail) ? methods.any_fail : null;
  // 사람 판정 대상: 모델 판정이 갈렸거나, 어느 모델이든 검토 필요를 냈거나, 판정을 낸 모델이 절반 이하(판정 불가)
  const why = [split && '모델 판정 갈림', counts.review && '검토 필요를 낸 모델 있음', METHODS.every((k) => methods[k] === 'not_evaluable') && '판정 불가'].filter(Boolean);
  return { methods, models, counts, split, pattern: split ? groups.join(' 대 ') : '', same, need: why.length > 0, why };
}
// 실행 하나의 모델별 판정 → { n, judges, by: Map(판정 id → view) }. 채점 모델 1개면 null
const cache = new WeakMap();
function load(store, runId, snap0) {
  const snap = snap0 || store.J((store.get('SELECT snapshot FROM runs WHERE id=?', runId) || {}).snapshot, {});
  if (!isMulti(snap)) return null;
  if (!cache.has(store)) cache.set(store, new Map()); const m = cache.get(store);
  const s1 = store.get('SELECT COUNT(*) n, MAX(rowid) m FROM judge_votes WHERE run_id=?', runId), s2 = store.get("SELECT SUM(state='done') n, MAX(created_at) m FROM judgments WHERE run_id=?", runId);
  const sig = [s1.n, s1.m, s2.n, s2.m].join('|'), hit = m.get(runId); if (hit && hit.sig === sig) return hit.v;
  const judges = snapJudges(snap).map((x) => ({ id: x.id, name: String(x.name || '').split(' · ')[0] })), ids = judges.map((x) => x.id);
  const votes = new Map(); for (const v of store.all('SELECT judgment_id, part, judge_id, vote, model_verdict FROM judge_votes_cur WHERE run_id=? ORDER BY vrow', runId)) { if (!votes.has(v.judgment_id)) votes.set(v.judgment_id, []); votes.get(v.judgment_id).push(v); }
  const by = new Map();
  for (const j of store.all("SELECT id, stages FROM judgments WHERE run_id=? AND state='done'", runId)) if (votes.has(j.id)) { const vs = votes.get(j.id); by.set(j.id, view(vs, ids.length, ids, vs.some((v) => v.part) ? store.J(j.stages, []) : null)); }
  const v = { n: ids.length, judges, by };
  if (m.size > 300) m.clear(); m.set(runId, { sig, v }); return v;
}
const keysOf = (ctx) => [...METHODS, ...ctx.judges.map((x) => `model:${x.id}`)];
const validKey = (ctx, k) => keysOf(ctx).includes(k);
const verdictOf = (x, key) => (key === 'multi' ? 'multi' : METHODS.includes(key) ? x.methods[key] : x.models[key.slice(6)]);
// 판정 목록을 한 집계 방식의 판정으로 바꿔 보기(key 'multi' = 단일 판정 없음)
const project = (ctx, js, key) => js.map((j) => { const x = j.state === 'done' && ctx.by.get(j.id); return x ? { ...j, verdict: verdictOf(x, key) } : j; });

// ---------- 채점 모델 정보(실행을 만든 때의 설정 — 실행 스냅샷에서만 읽는다) ----------
const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
const PROVIDER = { openai_compatible: 'OpenAI 호환', azure_openai: 'Azure OpenAI', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', demo: '모의' };
function tempWhy(eff, rule) {
  const d = (eff.dropped || []).find((x) => x.startsWith('temperature')); if (d) return d.split(' — ')[1] || d;
  if (rule.temperature === 'yes') return '설정값 없음(모델 기본값)';
  if (rule.temperature === 'effort_none') return '추론 강도가 none일 때만 받음';
  return rule.known === false ? '규칙 미확인 모델' : P.TEMP_WHY[rule.temperature_why] || '모델이 받지 않음';
}
function settingsOf(j) {
  const c = j.config || {}, e = j.effective;
  if (j.provider === 'demo') return { effort: null, temperature: null, temperature_note: '모의 채점', max_output: null, timeout_ms: null, json: null, list_version: null };
  if (e) return { effort: e.effort ?? null, effort_param: e.effort_param || null, temperature: e.temperature_sent ? e.temperature : null, temperature_note: e.temperature_sent ? '' : tempWhy(e, j.model_rule || {}), max_output: e.max_output, timeout_ms: e.timeout_ms, json: e.json || null, list_version: e.list_version || null };
  const x = E.isObj(c.extra_body) ? c.extra_body : {}, t = x.temperature ?? c.temperature ?? null;
  return { effort: x.reasoning_effort ?? (E.isObj(x.reasoning) ? x.reasoning.effort : null) ?? null, effort_param: x.reasoning_effort != null ? 'reasoning_effort' : null, temperature: t, temperature_note: t == null ? '설정값 없음(모델 기본값)' : '',
    max_output: x.max_tokens ?? x.max_completion_tokens ?? c.max_tokens ?? null, timeout_ms: c.timeout_ms || 120000, json: E.isObj(x.response_format) ? `response_format.${x.response_format.type}` : c.json_mode !== false ? 'response_format.json_object' : null, list_version: null };
}
// used = [{ judge_id, model, instruction_version, n }] — 실제로 답한 모델과 실제로 쓴 지침(모델별 판정 기록)
function judgeInfo(snap, settings, used) {
  const ov = (settings || {}).judge_keys || {}, ins = snap.instructions ? ['single', 'bundle'].map((k) => (snap.instructions[k] || {}).version).filter(Boolean) : [(snap.instruction || {}).version].filter(Boolean);
  return snapJudges(snap).map((j, i) => {
    const c = j.config || {}, req = c.model || c.deployment || '', mine = used.filter((u) => u.judge_id === j.id);
    const act = new Map(); for (const u of mine) if (u.model && u.answered) act.set(u.model, (act.get(u.model) || 0) + u.answered);
    const iv = [...new Set(mine.map((u) => u.instruction_version).filter(Boolean))].sort();
    return { no: i + 1, id: j.id, name: (j.model_rule && j.model_rule.known && j.model_rule.name) || String(j.name || '').split(' · ')[0], model: req, provider: j.provider, provider_label: `${PROVIDER[j.provider] || j.provider}${j.provider === 'openai_compatible' && host(c.base_url) ? ` (${host(c.base_url)})` : ''}`,
      key_name: j.key_name || null, ...(j.added_at ? { added_at: j.added_at, added_by: j.added_by } : {}), ...(ov[j.id] ? { key_changed: ov[j.id].key_name } : {}), demo: !!j.demo,
      actual: [...act].map(([model, n]) => ({ model, n, differs: !!req && j.provider !== 'demo' && model !== req })), ...settingsOf(j),
      instructions: ins, instructions_used: iv, price: (j.model_rule && j.model_rule.price) || null, status: j.model_rule ? { status: j.model_rule.status, status_ko: j.model_rule.status_ko, shutdown: j.model_rule.shutdown, retired: j.model_rule.retired } : null };
  });
}
const USED_SQL = "SELECT run_id, judge_id, model, instruction_version, COUNT(*) n, SUM(CASE WHEN model_verdict IS NOT NULL AND model_verdict<>'error' THEN 1 ELSE 0 END) answered FROM judge_votes";
const usedOf = (store, runId) => store.all(`${USED_SQL} WHERE run_id=? GROUP BY judge_id, model, instruction_version`, runId);
const usedOfOrg = (store, orgId) => { const m = new Map(); for (const u of store.all(`${USED_SQL} WHERE run_id IN (SELECT id FROM runs WHERE org_id=?) GROUP BY run_id, judge_id, model, instruction_version`, orgId)) { if (!m.has(u.run_id)) m.set(u.run_id, []); m.get(u.run_id).push(u); } return m; };
// 글로 적을 때(화면·XLSX가 같은 말을 쓰게)
const when = (t) => new Date(t).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16);
const infoText = (x) => ({
  added: x.added_at ? `추가(${when(x.added_at)})` : '',
  effort: x.effort == null ? (x.provider === 'demo' ? '해당 없음' : '미전송(모델 기본값)') : x.effort_param === 'thinkingBudget' ? `추론 토큰 상한 ${x.effort}` : String(x.effort),
  temperature: x.temperature != null ? String(x.temperature) : x.provider === 'demo' ? '해당 없음' : `미전송 — ${x.temperature_note}`,
  max_output: x.max_output == null ? (x.provider === 'demo' ? '해당 없음' : '미전송(모델 기본값)') : String(x.max_output),
  timeout: x.timeout_ms == null ? '해당 없음' : `${x.timeout_ms / 1000}초`, json: x.json || (x.provider === 'demo' ? '해당 없음' : '강제 안 함'),
  list_version: x.list_version || '해당 없음', key: x.key_changed ? `${x.key_name || '없음'} → ${x.key_changed}(이어서 실행 때 변경)` : x.key_name || (x.provider === 'demo' ? '해당 없음' : '공급자 키 없음(모델에 저장한 키)'),
  actual: x.actual.length ? x.actual.map((a) => `${a.model} ${a.n}건${a.differs ? '(요청과 다름)' : ''}`).join(' · ') : '응답 기록 없음',
  instructions: (x.instructions_used.length ? x.instructions_used : x.instructions).join(' · ') || '기록 없음',
});

// ---------- 채점 모델 비교 ----------
const NONE_KIND = { refusal: '공급자 거절', max_output: '출력 상한', empty: '본문 없음', stopped: '그 밖의 종료', model: '모델이 판정 불가로 답함', format: '채점 응답 형식 오류', error: '채점 호출 오류' };
function noneKind(v) {
  const c = v.call; if (c && c.abstain && NONE_KIND[c.abstain.kind]) return c.abstain.kind;
  if (v.model_verdict === 'error') return /^채점 응답 형식 오류/.test(v.abstain_reason || v.reason || '') ? 'format' : 'error';
  return 'model';
}
const rateOf = (s) => { const d = s.fail + s.pass; return d ? s.fail / d : null; };
function compareModels(store, runId, ctx, js, areaOf, info) {
  const blank = () => ({ fail: 0, pass: 0, review: 0, none: 0 }), add = (o, v) => { o[v === 'fail' ? 'fail' : v === 'pass' ? 'pass' : v === 'review_required' ? 'review' : 'none']++; };
  const judged = js.filter((j) => j.state === 'done' && ctx.by.has(j.id));
  const raw = store.all('SELECT judge_id, vote, model_verdict, reason, abstain_reason, call_info FROM judge_votes_cur WHERE run_id=?', runId).map((v) => ({ ...v, call: v.call_info ? store.J(v.call_info, null) : null }));
  const spend = store.all('SELECT judge_id, ms, input_tokens, output_tokens, call_info FROM judge_votes WHERE run_id=?', runId);   // 다시 받기 전 것도 호출·비용에는 포함
  const models = ctx.judges.map((g) => {
    const t = blank(), area = {}, crit = {}, inf = info.find((x) => x.id === g.id) || {};
    for (const j of judged) { const v = ctx.by.get(j.id).models[g.id]; add(t, v); add(area[areaOf(j) || ''] ||= blank(), v); add(crit[j.criterion_key] ||= blank(), v); }
    const none = {}; for (const v of raw) if (v.judge_id === g.id && v.vote === 'abstain') { const k = noneKind(v); none[k] = (none[k] || 0) + 1; }
    const sp = spend.filter((v) => v.judge_id === g.id), ms = sp.filter((v) => v.ms != null), tk = sp.filter((v) => v.input_tokens != null || v.output_tokens != null);
    const rs = sp.map((v) => (v.call_info ? ((store.J(v.call_info, {}).usage || {}).reasoning_tokens) : null)).filter((x) => x != null), sum = (a, f) => a.reduce((n, x) => n + (f(x) || 0), 0);
    const inT = sum(tk, (v) => v.input_tokens), outT = sum(tk, (v) => v.output_tokens);
    const fin = (o) => Object.fromEntries(Object.entries(o).map(([k, s]) => [k, { ...s, fail_rate: rateOf(s) }]));
    return { id: g.id, name: g.name, total: judged.length, ...t, fail_rate: rateOf(t), areas: fin(area), criteria: fin(crit), none_kinds: none, records: sp.length, ms_avg: ms.length ? Math.round(sum(ms, (v) => v.ms) / ms.length) : null,
      tokens: { counted: tk.length, input: tk.length ? inT : null, output: tk.length ? outT : null, reasoning: rs.length ? sum(rs, (x) => x) : null }, price: inf.price || null, cost_usd: inf.price && tk.length ? (inT * inf.price.input + outT * inf.price.output) / 1e6 : null };
  });
  const ok = (v) => ['pass', 'fail', 'review_required'].includes(v), pairs = [];
  for (let a = 0; a < ctx.judges.length; a++) for (let b = a + 1; b < ctx.judges.length; b++) {
    const A = ctx.judges[a].id, B = ctx.judges[b].id, t = { n: 0, same: 0 }, areas = {};
    for (const j of judged) { const m = ctx.by.get(j.id).models; if (!ok(m[A]) || !ok(m[B])) continue; for (const o of [t, areas[areaOf(j) || ''] ||= { n: 0, same: 0 }]) { o.n++; if (m[A] === m[B]) o.same++; } }
    pairs.push({ a: A, b: B, ...t, rate: t.n ? t.same / t.n : null, areas: Object.fromEntries(Object.entries(areas).map(([k, o]) => [k, { ...o, rate: o.same / o.n }])) });
  }
  return { judged: judged.length, models, pairs };
}

module.exports = { METHODS, LABEL, DEFS, NONE_KIND, snapJudges, isMulti, labelOf, isTie, byMethod, view, load, keysOf, validKey, verdictOf, project, judgeInfo, usedOf, usedOfOrg, infoText, compareModels };
