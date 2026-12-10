'use strict';
// evaluate/providers.js — 채점 모델 공식 API 세 곳(OpenAI · Anthropic · Gemini, 2026-12-08 지시): 주소·인증, 모델 규칙, 요청 틀, 응답 읽기, 오류 구분, 모델 목록.
//   모델 목록은 judge-models.json(기준일·버전). OpenAI 호환(공급자)·Azure·모의 연결은 여기를 거치지 않는다 — adapters.js의 예전 경로 그대로.
//   여기서는 통신하지 않는다(adapters.js·service.js가 net.request로).
const CATALOG = require('./judge-models.json');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const OFFICIAL = ['openai', 'anthropic', 'gemini'];
const isOfficial = (p) => OFFICIAL.includes(p);
const NAME = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' };
const COMPANY = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google' };
const BASE = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com', gemini: 'https://generativelanguage.googleapis.com/v1beta' };
const ANTHROPIC_VERSION = '2026-10-21';
const TIMEOUT_MS = 300000, MAX_OUTPUT = 16000;
const LIST_VERSION = `${CATALOG.version} (${CATALOG.as_of})`;
const baseOf = (provider, base_url) => String(base_url || BASE[provider]).replace(/\/+$/, '');
const dataNotice = (provider) => `질문·응답·채점참고정보를 ${COMPANY[provider]}에 전달`;

function authHeaders(provider, key) {
  if (provider === 'anthropic') return { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION };
  if (provider === 'gemini') return { 'x-goog-api-key': key };
  return { authorization: `Bearer ${key}` };
}
// 공급자 오류 본문에 키(일부)가 섞여 와도 기록에 남지 않게
function scrubKey(s, key) {
  let t = String(s == null ? '' : s);
  if (key) t = t.split(key).join('[키]');
  return t.replace(/\b(sk|rk)-[A-Za-z0-9_*.\-]{6,}/g, '[키]').replace(/\bAIza[A-Za-z0-9_*\-]{6,}/g, '[키]').replace(/([?&]key=)[^&\s"']+/g, '$1[키]');
}

// ---------- 모델 규칙 ----------
// 온도를 안 보내는 까닭(문구만 다름, 전송 여부는 temperature가 정함): ignored = 보내도 오류는 없지만 무시 · default = 문서가 기본값 유지를 권고 · 없으면 모델이 거부
const TEMP_WHY = { ignored: '모델이 값을 무시', default: '기본값 유지 권고' };
const STATUS_KO = { current: '현행', previous: '이전', preview: '미리보기', retiring: '종료 예정', unknown: '규칙 미확인' };
const DATED = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;   // 날짜가 붙은 고정 판(gpt-5.4-2026-03-05 · claude-haiku-4-5-20251001)은 같은 규칙
const today = () => new Date().toISOString().slice(0, 10);
const day = (v) => { const m = /^\d{4}-\d{2}-\d{2}/.exec(String(v || '')); return m ? m[0] : null; };
function builtin(provider, id) {
  const L = CATALOG.providers[provider] || [];
  return L.find((m) => m.id === id) || (provider !== 'gemini' && DATED.test(id) ? L.find((m) => m.id === id.replace(DATED, '')) : null) || null;
}
// 채점에 맞지 않는 모델(judge-models.json excluded, 2026-12-08): 목록에 안 보이고 새로 고를 수 없음. 내장 목록에 있는 모델은 해당 없음
const ruleHit = (kind, p, id) => ((CATALOG[kind] || {})[p] || []).find((x) => new RegExp(x.match, 'i').test(id)) || null;
function excluded(provider, id) { const s = String(id || '').trim().replace(/^models\//, ''); return !s || builtin(provider, s) ? null : (ruleHit('excluded', provider, s) || {}).reason || null; }
// 키로 불러온 목록에서 그 모델 — Anthropic은 별칭(claude-haiku-4-5)이 날짜 판으로만 실려 올 수 있다
function loadedOf(provider, id, loaded) {
  const L = (loaded && loaded.models) || [];
  return L.find((m) => m.id === id) || (provider === 'anthropic' ? L.find((m) => DATED.test(m.id) && m.id.replace(DATED, '') === id) : null) || null;
}
const LEVELS = { openai: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'], gemini: ['minimal', 'low', 'medium', 'high', 'xhigh'] };
const isLevel = (p, v) => (LEVELS[p] || []).includes(v);
const PARAM = { openai: 'reasoning_effort', anthropic: 'output_config.effort', gemini: 'thinkingLevel' };
// 모델 하나의 규칙 = 내장 목록 + 키로 불러온 값(다르면 불러온 값). 내장 목록에 없으면 기본 규칙(온도 안 보냄, 추론 강도는 고른 경우만)
function ruleFor(provider, id, loaded) {
  if (!isOfficial(provider) || !id) return null;
  const b = builtin(provider, id), l = loadedOf(provider, id, loaded);
  const r = b ? { ...b, id, known: true, ...(b.id !== id ? { name: `${b.name} (${id.slice(b.id.length + 1)})`, base: b.id } : {}) }
    : { id, known: false, name: (l && l.name) || id, status: 'unknown', input_limit: null, max_output: null, price: null, temperature: 'no', effort: { param: PARAM[provider], values: LEVELS[provider], default: null, optional: true }, json_schema: true, ...(provider === 'openai' ? { system_role: 'developer' } : {}) };
  if (!b) { const n = ruleHit('notes', provider, id); if (n) r.note = n.note; }
  if (l) {
    if (l.input_limit) r.input_limit = l.input_limit;
    if (l.max_output) r.max_output = l.max_output;
    if (l.shutdown) { r.shutdown = l.shutdown; if (r.known) r.status = 'retiring'; }
    if (l.deprecated && r.known) r.status = 'retiring';
    if (l.json_schema === false) r.json_schema = false;
    if (provider === 'anthropic' && Array.isArray(l.efforts)) r.effort = l.efforts.length ? { ...(r.effort || { param: PARAM.anthropic, default: null }), values: l.efforts } : null;
  }
  r.list_version = LIST_VERSION;
  return r;
}
const isRetired = (r) => !!(r && r.shutdown && r.shutdown < today());
// 추론 강도 기본 선택: low, 없으면 받는 값 중 가장 낮은 것. 규칙을 모르는 모델은 고른 경우에만
const effortDefault = (r) => (!r.effort || r.effort.optional || !r.effort.values ? null : r.effort.values.includes('low') ? 'low' : r.effort.values[0] || null);

// ---------- 채점 응답 스키마 ----------
// 지금 채점 응답 스키마(engine.JUDGE_SCHEMA)는 세 공급자의 제약을 모두 지킨다. 다중 프롬프트만 근거에 프롬프트 ID·회차(null 허용)를 더한다 — 지침이 요구하는 칸이라서
function schemaFor(bundle) {
  const s = JSON.parse(JSON.stringify(require('./engine.js').JUDGE_SCHEMA));
  if (bundle) { const it = s.properties.evidence.items; it.properties.prompt_id = { type: ['string', 'null'] }; it.properties.rep = { type: ['integer', 'null'] }; it.required = [...it.required, 'prompt_id', 'rep']; }
  return s;
}

// ---------- 요청 ----------
const camel = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
// 추가 요청 본문에서 쓰지 않는 칸(모델이 거부하거나, 전용 칸이 있거나, 판정 모델이 달라질 수 있는 것)
const BLOCK = {
  anthropic: ['temperature', 'top_p', 'top_k', 'thinking', 'fallbacks', 'stream', 'output_format', 'output_config.effort', 'output_config.format'],
  openai: ['temperature', 'reasoning_effort', 'max_tokens', 'stream', 'n'],
  gemini: ['generationConfig.temperature', 'generationConfig.candidateCount', 'generationConfig.thinkingConfig', 'generationConfig.responseFormat', 'generationConfig.responseMimeType', 'generationConfig.responseJsonSchema', 'generationConfig.responseSchema'],
};
const FRAME = { anthropic: ['model', 'max_tokens', 'system', 'messages'], openai: ['model', 'messages', 'max_completion_tokens', 'response_format', 'store'], gemini: ['model', 'contents', 'systemInstruction', 'safetySettings', 'generationConfig.maxOutputTokens'] };
const SAMPLING = { openai: ['top_p', 'logprobs', 'top_logprobs'], gemini: ['generationConfig.topP', 'generationConfig.topK'], anthropic: [] };
// 추가 요청 본문 → { body: 더할 것, dropped: 뺀 칸 } — 틀이 넣는 칸은 틀이 이긴다(기록한 유효 설정과 실제 요청이 어긋나지 않게)
function splitExtra(provider, extra, tempOk) {
  const dropped = [], bad = new Set([...FRAME[provider], ...BLOCK[provider], ...(tempOk ? [] : SAMPLING[provider])]);
  const walk = (o, path) => { const out = {}; for (const [k0, v] of Object.entries(o)) {
    const k = provider === 'gemini' ? camel(k0) : k0, p = path ? `${path}.${k}` : k;
    if (bad.has(p)) { dropped.push(p); continue; }
    if (isObj(v) && [...bad].some((b) => b.startsWith(`${p}.`))) { const x = walk(v, p); if (Object.keys(x).length) out[k] = x; }
    else if (!isObj(v) && [...bad].some((b) => b.startsWith(`${p}.`))) dropped.push(p);   // 객체여야 할 칸에 다른 값
    else out[k] = v;
  } return out; };
  return { body: isObj(extra) ? walk(extra, '') : {}, dropped };
}
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) { if (isObj(v) && isObj(a[k])) merge(a[k], v); else a[k] = v; } return a; };
const GEMINI_SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map((category) => ({ category, threshold: 'OFF' }));

// 유효 설정: 모델 규칙에 맞지 않는 값은 오류 없이 빼고, 뺀 것을 dropped에 남긴다
function effective(judge) {
  const c = judge.config || {}, p = judge.provider, r = judge.model_rule && judge.model_rule.id === c.model ? judge.model_rule : ruleFor(p, c.model, null) || {};
  const dropped = [], s = { model: c.model, rule: r.known ? 'list' : 'default', list_version: r.list_version || LIST_VERSION };
  // 추론 강도
  if (r.effort && r.effort.param === 'thinkingBudget') {
    s.effort_param = 'thinkingBudget'; s.effort = Number.isInteger(c.thinking_budget) ? c.thinking_budget : r.effort.default;
    if (c.effort) dropped.push('thinkingLevel 생략 — 모델이 받지 않음');
  } else if (r.effort) {
    const want = c.effort || effortDefault(r);
    if (want && (r.effort.values || []).includes(want)) { s.effort_param = r.effort.param; s.effort = want; }
    else if (want) {
      dropped.push(`${r.effort.param} ${want} 생략 — 모델이 받지 않음`);
      if (p === 'gemini' && effortDefault(r)) { s.effort_param = r.effort.param; s.effort = effortDefault(r); }   // Gemini 4는 thinkingLevel이 필수
    }
  } else if (c.effort) dropped.push(`${PARAM[p]} 생략 — 모델이 받지 않음`);
  // 온도
  const tempOk = r.temperature === 'yes' || (r.temperature === 'effort_none' && s.effort === 'none');
  if (c.temperature != null && c.temperature !== '') {
    if (tempOk) s.temperature = Number(c.temperature);
    else dropped.push(r.temperature === 'effort_none' ? 'temperature 생략 — 추론 강도가 none일 때만 받음' : r.known || p === 'anthropic' ? `temperature 생략 — ${TEMP_WHY[r.temperature_why] || '모델이 받지 않음'}` : 'temperature 생략 — 규칙 미확인 모델');
  }
  s.temperature_sent = s.temperature != null;
  // 최대 출력
  const want = Number(c.max_tokens) > 0 ? Math.floor(Number(c.max_tokens)) : MAX_OUTPUT;
  s.max_output = r.max_output ? Math.min(want, r.max_output) : want;
  if (Number(c.max_tokens) > 0 && s.max_output < want) dropped.push(`최대 출력 ${want} → ${s.max_output} — 모델의 최대 출력`);
  s.timeout_ms = Number(c.timeout_ms) > 0 ? Number(c.timeout_ms) : TIMEOUT_MS;
  s.json = r.json_schema === false || c.structured === false ? null : p === 'anthropic' ? 'output_config.format' : p === 'openai' ? 'response_format.json_schema' : c.gemini_schema === 'responseJsonSchema' ? 'responseJsonSchema' : 'responseFormat.text';
  if (r.json_schema === false) dropped.push('JSON 스키마 생략 — 모델이 받지 않음');
  const ex = splitExtra(p, c.extra_body, tempOk);
  for (const k of ex.dropped) dropped.push(`추가 요청 본문 ${k} 생략 — 요청 틀이 정하거나 모델이 받지 않거나 무시하는 칸`);
  if (dropped.length) s.dropped = dropped;
  return { settings: s, rule: r, extra: ex.body };
}
// 채점 요청 { url, headers(키 없음), body, settings, frame(본문·키를 뺀 요청 틀) }
function buildRequest(judge, msgs, { bundle = false } = {}) {
  const c = judge.config || {}, p = judge.provider, { settings: s, rule: r, extra } = effective(judge), base = baseOf(p, c.base_url), schema = schemaFor(bundle);
  let url, body;
  if (p === 'anthropic') {
    url = `${base}/v1/messages`;
    body = { model: c.model, max_tokens: s.max_output, system: msgs.system, messages: [{ role: 'user', content: msgs.user }] };
    const oc = { ...(s.effort != null ? { effort: s.effort } : {}), ...(s.json ? { format: { type: 'json_schema', schema } } : {}) };
    if (Object.keys(oc).length) body.output_config = oc;
  } else if (p === 'openai') {
    url = `${base}/chat/completions`;
    body = { model: c.model, messages: [{ role: r.system_role || 'developer', content: msgs.system }, { role: 'user', content: msgs.user }], max_completion_tokens: s.max_output, store: false };
    if (s.effort != null) body.reasoning_effort = s.effort;
    if (s.temperature_sent) body.temperature = s.temperature;
    if (s.json) body.response_format = { type: 'json_schema', json_schema: { name: 'judgment', strict: true, schema } };
  } else {
    url = `${base}/models/${encodeURIComponent(c.model)}:generateContent`;
    const g = { maxOutputTokens: s.max_output };
    if (s.temperature_sent) g.temperature = s.temperature;
    if (s.effort != null) g.thinkingConfig = { [s.effort_param]: s.effort };
    if (s.json === 'responseFormat.text') g.responseFormat = { text: { mimeType: 'APPLICATION_JSON', schema } };
    else if (s.json) { g.responseMimeType = 'application/json'; g.responseJsonSchema = schema; }
    body = { systemInstruction: { parts: [{ text: msgs.system }] }, contents: [{ role: 'user', parts: [{ text: msgs.user }] }], generationConfig: g, safetySettings: GEMINI_SAFETY };
  }
  merge(body, extra);
  return { url, body, settings: s, frame: frameOf(p, url, body) };
}
// 연결 시험에서 펼쳐 보는 요청 틀 — 지침·문항 본문과 키는 뺀다
function frameOf(p, url, body) {
  const b = JSON.parse(JSON.stringify(body)), len = (t) => `(본문 ${String(t).length}자 생략)`;
  if (p === 'gemini') { b.systemInstruction.parts[0].text = len(b.systemInstruction.parts[0].text); b.contents[0].parts[0].text = len(b.contents[0].parts[0].text); }
  else { if (b.system != null) b.system = len(b.system); for (const m of b.messages) m.content = len(m.content); }
  return { method: 'POST', url, headers: { 'content-type': 'application/json', ...authHeaders(p, '[가림]') , ...(p === 'openai' ? { authorization: 'Bearer [가림]' } : {}) }, body: b };
}

// ---------- 응답 ----------
const ABSTAIN_KO = { refusal: '공급자 거절', max_output: '출력 상한', empty: '본문 없음', stopped: '비정상 종료' };
// 요청한 모델과 실제 모델이 같은가 — 날짜 판·고정 판 번호(-001)가 붙은 것은 같은 모델
function sameModel(req, act) { if (!act) return true; const a = String(act).replace(/^models\//, ''), q = String(req); return a === q || (a.startsWith(`${q}-`) && /^(\d{8}|\d{4}-\d{2}-\d{2}|\d{3})$/.test(a.slice(q.length + 1))); }
const num = (v) => (Number.isFinite(v) ? v : null);
// 반환 { text, usage, model, request_id, stop:{kind, detail}|null, finish }
function readResponse(p, j, headers = {}) {
  const J = isObj(j) ? j : {};
  let text = '', usage = null, model = null, request_id = null, stop = null, finish = null, stage = null;
  const cap = '최대 출력 토큰을 올려야 함';
  if (p === 'anthropic') {
    finish = J.stop_reason || null; model = J.model || null; request_id = headers['request-id'] || null;
    text = (Array.isArray(J.content) ? J.content : []).filter((b) => b && b.type === 'text').map((b) => b.text || '').join('');
    const u = J.usage; if (u) usage = { input_tokens: num(u.input_tokens) == null ? null : u.input_tokens + (num(u.cache_creation_input_tokens) || 0) + (num(u.cache_read_input_tokens) || 0), output_tokens: num(u.output_tokens), reasoning_tokens: u.output_tokens_details ? num(u.output_tokens_details.thinking_tokens) : null };
    if (finish === 'refusal') stop = { kind: 'refusal', detail: `분류 ${(J.stop_details && J.stop_details.category) || '미상'}` };
    else if (finish === 'max_tokens') stop = { kind: 'max_output', detail: cap };
    else if (finish && finish !== 'end_turn') stop = { kind: 'stopped', detail: `stop_reason ${finish}` };
  } else if (p === 'openai') {
    const ch = (Array.isArray(J.choices) && J.choices[0]) || {}, m = ch.message || {};
    finish = ch.finish_reason || null; model = J.model || null; request_id = headers['x-request-id'] || null;
    text = typeof m.content === 'string' ? m.content : '';
    const u = J.usage; if (u) usage = { input_tokens: num(u.prompt_tokens), output_tokens: num(u.completion_tokens), reasoning_tokens: u.completion_tokens_details ? num(u.completion_tokens_details.reasoning_tokens) : null };
    if (m.refusal != null && m.refusal !== '') stop = { kind: 'refusal', detail: '모델 거절(message.refusal)' };
    else if (finish === 'content_filter') stop = { kind: 'refusal', detail: 'finish_reason content_filter' };
    else if (finish === 'length') stop = { kind: 'max_output', detail: cap };
    else if (finish && finish !== 'stop') stop = { kind: 'stopped', detail: `finish_reason ${finish}` };
  } else {
    const cand = Array.isArray(J.candidates) && J.candidates[0];
    model = J.modelVersion ? String(J.modelVersion).replace(/^models\//, '') : null; request_id = J.responseId || null; stage = (J.modelStatus && J.modelStatus.modelStage) || null;
    const u = J.usageMetadata; if (u) usage = { input_tokens: num(u.promptTokenCount), output_tokens: (num(u.candidatesTokenCount) || 0) + (num(u.thoughtsTokenCount) || 0), reasoning_tokens: num(u.thoughtsTokenCount) };
    if (!cand) { finish = (J.promptFeedback && J.promptFeedback.blockReason) || null; stop = { kind: 'refusal', detail: `입력 차단 ${finish || '사유 미상'}` }; }
    else {
      finish = cand.finishReason || null;
      text = (((cand.content || {}).parts) || []).filter((x) => x && x.thought !== true && typeof x.text === 'string').map((x) => x.text).join('');
      if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION'].includes(finish)) stop = { kind: 'refusal', detail: `finishReason ${finish}` };
      else if (finish === 'MAX_TOKENS' || finish === 'CONTINUATION') stop = { kind: 'max_output', detail: cap };   // CONTINUATION = 요청당 출력 한도에 닿음(공식 명세)
      else if (finish && finish !== 'STOP') stop = { kind: 'stopped', detail: `finishReason ${finish}${cand.finishMessage ? ` · ${String(cand.finishMessage).slice(0, 200)}` : ''}` };
    }
  }
  if (!stop && !text.trim()) stop = { kind: 'empty', detail: '응답에 본문이 없음' };
  return { text: stop ? '' : lowerVerdict(text), usage, model, request_id, stop, finish, stage };
}
// 구조화 출력은 enum 값의 대소문자를 보장하지 않는다(Anthropic 공식 문서) — 판정 값과 근거 종류만 소문자로
function lowerVerdict(text) {
  let j; try { j = JSON.parse(text); } catch { return text; }
  if (!isObj(j)) return text;
  let ch = false; const low = (o, k) => { if (typeof o[k] === 'string' && o[k] !== o[k].toLowerCase()) { o[k] = o[k].toLowerCase(); ch = true; } };
  low(j, 'verdict'); if (Array.isArray(j.evidence)) for (const e of j.evidence) if (isObj(e)) low(e, 'kind');
  return ch ? JSON.stringify(j) : text;
}

// ---------- 오류 ----------
const OPENAI_QUOTA = ['credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded', 'insufficient_quota'];
// 상태 코드와 오류 본문의 종류·코드 칸으로만 가른다(문구 글자로 가르지 않음). branch: transient 일시 · quota 한도 소진 · key 키 문제 · model 모델 문제
function classify(p, status, raw) {
  let b; try { b = JSON.parse(raw); } catch { b = null; }
  const e = isObj(b) && isObj(b.error) ? b.error : {}, details = Array.isArray(e.details) ? e.details.filter(isObj) : [];
  const type = p === 'gemini' ? e.status || null : e.type || null;
  const code = p === 'anthropic' ? (isObj(e.details) && e.details.error_code) || null : p === 'openai' ? e.code || null : (details.find((d) => d.reason) || {}).reason || null;
  let branch;
  if (status === 402 || (p === 'anthropic' && status === 429 && code === 'enforced_spend_limit_reached') || (p === 'openai' && status === 429 && (OPENAI_QUOTA.includes(code) || type === 'insufficient_quota'))) branch = 'quota';
  else if (status === 429 || status === 408 || status >= 500) branch = 'transient';
  else if (status === 401 || status === 403 || (p === 'gemini' && status === 400 && (code === 'API_KEY_INVALID' || type === 'FAILED_PRECONDITION'))) branch = 'key';
  else branch = 'model';
  const fields = details.flatMap((d) => (Array.isArray(d.fieldViolations) ? d.fieldViolations : [])).map((f) => String((f && f.field) || '')).filter(Boolean);
  // Gemini의 스키마 칸 안내: 어느 칸이 문제인지 알려 주지 않았거나, 응답 형식 칸을 가리킬 때
  const schema_hint = p === 'gemini' && status === 400 && branch === 'model' && type === 'INVALID_ARGUMENT' && (!fields.length || fields.some((f) => /response|schema/i.test(f)));
  return { branch, type: type ? String(type).slice(0, 80) : null, code: code ? String(code).slice(0, 80) : null, param: e.param ? String(e.param).slice(0, 80) : null, message: String(e.message || '').slice(0, 300), schema_hint };
}
const SCOPE = { quota: 'key', key: 'key', model: 'model', transient: 'other' };
function retryAfterMs(v) { if (v == null || v === '') return null; const n = Number(v); if (Number.isFinite(n)) return Math.max(0, n * 1000); const d = Date.parse(v); return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null; }
function httpError(p, res, key, what = '채점 모델') {
  const raw = scrubKey(res.body.toString('utf8'), key), k = classify(p, res.status, raw);
  const label = [k.type, k.code && k.code !== k.type ? k.code : null, k.param ? `칸 ${k.param}` : null].filter(Boolean).join(' · ');
  return Object.assign(new Error(`${what} HTTP ${res.status}${label ? ` (${label})` : ''}${k.message ? `: ${k.message}` : ''}`), { type: 'judge_http', status: res.status, branch: k.branch, scope: SCOPE[k.branch], retryable: k.branch === 'transient', jitter: true,
    retry_after: k.branch === 'transient' ? retryAfterMs(res.headers['retry-after']) : null, error_type: k.type, error_code: k.code, schema_hint: k.schema_hint, body: raw.slice(0, 800), request_id: res.headers['request-id'] || res.headers['x-request-id'] || null });
}

// ---------- 모델 목록(키로 불러오기) ----------
function listUrl(p, base_url, page) {
  const b = baseOf(p, base_url);
  if (p === 'anthropic') return `${b}/v1/models?limit=1000${page ? `&after_id=${encodeURIComponent(page)}` : ''}`;
  if (p === 'gemini') return `${b}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
  return `${b}/models`;
}
const nextPage = (p, j) => (p === 'anthropic' ? (j.has_more && j.last_id) || null : p === 'gemini' ? j.nextPageToken || null : null);
// 이름으로 거르는 규칙은 공식 규칙이 아니라 정한 것 — 거른 수를 화면에 적는다
function parseModels(p, pages) {
  const models = []; let total = 0, filtered = 0;
  for (const j of pages) for (const m of (p === 'gemini' ? j.models : j.data) || []) {
    if (!isObj(m)) continue; total++;
    const id = String(p === 'gemini' ? String(m.name || '').replace(/^models\//, '') : m.id || ''); if (!id) continue;
    if (!builtin(p, id) && ((p === 'openai' && (!id.startsWith('gpt-') || excluded(p, id))) || (p === 'gemini' && (excluded(p, id) || !(m.supportedGenerationMethods || []).includes('generateContent'))))) { filtered++; continue; }
    if (p === 'gemini' && !(m.supportedGenerationMethods || []).includes('generateContent')) { filtered++; continue; }
    const x = { id };
    if (p === 'anthropic') {
      const c = isObj(m.capabilities) ? m.capabilities : {};
      Object.assign(x, { name: m.display_name || id, input_limit: num(m.max_input_tokens), max_output: num(m.max_tokens), shutdown: day(m.retires_at), deprecated: m.lifecycle === 'deprecated' });
      if (m.lifecycle === 'retired') { filtered++; continue; }
      if (isObj(c.effort)) x.efforts = c.effort.supported === false ? [] : LEVELS.anthropic.filter((v) => isObj(c.effort[v]) && c.effort[v].supported);
      if (isObj(c.structured_outputs)) x.json_schema = c.structured_outputs.supported !== false;
    } else if (p === 'openai') x.shutdown = day(m.shutdown_date);
    else Object.assign(x, { name: m.displayName || id, input_limit: num(m.inputTokenLimit), max_output: num(m.outputTokenLimit), thinking: m.thinking === true });
    models.push(x);
  }
  return { models, total, filtered };
}
// 화면 목록 = 내장 + 키로 불러온 것. state: available 사용 가능 · unavailable 이 키로는 사용 불가 · unchecked 확인 안 됨 · unknown 규칙 미확인
const STATE_KO = { available: '사용 가능', unavailable: '이 키로는 사용 불가', unchecked: '확인 안 됨', unknown: '규칙 미확인' };
function stateOf(p, id, loaded) { const l = loaded && loadedOf(p, id, loaded); return !builtin(p, id) ? 'unknown' : !loaded ? 'unchecked' : l ? 'available' : 'unavailable'; }
function mergedList(p, loaded) {
  const out = (CATALOG.providers[p] || []).map((m) => m.id); let hidden = 0;   // hidden: 규칙이 생기기 전에 불러와 저장된 목록에 남은 것
  for (const m of (loaded && loaded.models) || []) if (excluded(p, m.id)) hidden++; else if (!out.includes(m.id) && !(p === 'anthropic' && DATED.test(m.id) && out.includes(m.id.replace(DATED, '')))) out.push(m.id);
  const items = out.map((id) => { const r = ruleFor(p, id, loaded), state = stateOf(p, id, loaded), retired = isRetired(r); return { ...r, state, state_ko: STATE_KO[state], status_ko: STATUS_KO[r.status], retired, effort_default: effortDefault(r), selectable: state !== 'unavailable' && !retired }; });
  const fb = ruleFor(p, '-', null);
  return { provider: p, fallback: { ...fb, id: null, name: null, status_ko: STATUS_KO.unknown, effort_default: null }, max_output_default: MAX_OUTPUT, timeout_s_default: TIMEOUT_MS / 1000, data_notice: dataNotice(p), as_of: CATALOG.as_of, list_version: CATALOG.version, loaded_at: (loaded && loaded.at) || null, filtered: ((loaded && loaded.filtered) || 0) + hidden, items };
}
// 저장할 때 알릴 것(막지 않음)
function saveWarnings(judge) {
  const c = judge.config || {}, { settings, rule } = effective(judge), w = [];
  if (!rule.known) w.push(`모델 ID '${c.model}'은(는) 내장 목록에 없음 — 기본 규칙 적용(온도 미전송 · 추론 강도는 선택한 경우만 전송)`);
  if (rule.max_output && Number(c.max_tokens) > rule.max_output) w.push(`최대 출력 토큰 ${c.max_tokens}이(가) 모델의 최대 출력 ${rule.max_output} 초과 — ${rule.max_output}(으)로 전송`);
  const hit = (settings.dropped || []).filter((x) => x.startsWith('추가 요청 본문 ')).map((x) => x.split(' ')[3]);
  if (hit.length) w.push(`추가 요청 본문의 ${hit.join(', ')} — 요청 틀이 정하거나 모델이 받지 않거나 무시하는 칸이라 전송 제외`);
  return w;
}

// 판정·표에 남기는 호출 기록(본문·키 없음)
function callInfo(judge, settings, r) {
  const req = (judge.config || {}).model, o = { requested_model: req, settings };
  if (!r) return o;
  if (r.model) o.model = r.model;
  if (r.model && !sameModel(req, r.model)) o.model_mismatch = true;
  if (r.request_id) o.request_id = r.request_id;
  if (r.finish) o.finish = String(r.finish);
  if (r.stage) o.model_stage = r.stage;
  if (r.usage) o.usage = r.usage;
  if (r.stop) o.abstain = { kind: r.stop.kind, label: ABSTAIN_KO[r.stop.kind], detail: r.stop.detail };
  return o;
}
const abstainReason = (a) => `채점 모델 ${a.label} — ${a.detail}`;

module.exports = { TEMP_WHY, callInfo, abstainReason, isLevel, LEVELS, MAX_OUTPUT, CATALOG, LIST_VERSION, OFFICIAL, isOfficial, NAME, BASE, ANTHROPIC_VERSION, TIMEOUT_MS, dataNotice, authHeaders, scrubKey, STATUS_KO, STATE_KO, builtin, excluded, ruleFor, isRetired, effortDefault, schemaFor, effective, buildRequest, ABSTAIN_KO, sameModel, readResponse, classify, httpError, SCOPE, listUrl, nextPage, parseModels, stateOf, mergedList, saveWarnings };
