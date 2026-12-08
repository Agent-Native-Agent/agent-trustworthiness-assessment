'use strict';
// evaluate/adapters.js — 평가 대상 호출(JSON HTTP · OpenAI 호환 채팅 · 데모)과 채점 모델 호출(OpenAI 호환 · Anthropic · 데모).
// 대상 어댑터는 요청·응답 구조만 맞춘다. 판정 기준은 따로 있는 자원이다.
const E = require('./engine.js');
const net = require('./net.js');
const P = require('./providers.js');
const demo = require('./demo.js');

const isObj = E.isObj;
const REDACT = /^(authorization|x-api-key|api-key|cookie|proxy-authorization)$|token|secret|key/i;
const redactHeaders = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k, REDACT.test(k) ? '[비밀 값]' : v]));

// 연결 설정 검사 — 저장 전에. 반환: 오류 문자열 배열
function checkTarget(t) {
  const errs = [], c = t.config || {};
  if (!['json_http', 'openai_chat', 'demo'].includes(t.kind)) errs.push('연결 방식은 json_http · openai_chat · demo');
  if (t.kind === 'json_http') {
    if (!c.url) errs.push('서버 주소(url) 필요');
    else try { const u = new URL(c.url); if (!['http:', 'https:'].includes(u.protocol)) errs.push('http(s) 주소만'); if (u.username || u.password) errs.push('주소에 계정 정보 입력 금지(비밀 값 사용)'); } catch { errs.push('서버 주소 형식 오류'); }
    if (!['POST', 'GET', 'PUT'].includes(c.method || 'POST')) errs.push('메서드는 POST·GET·PUT');
    errs.push(...E.checkTemplate(c.body_template), ...E.checkTemplate(c.headers || {}), ...E.checkTemplate(c.url || ''));
    for (const k of Object.keys(c.headers || {})) if (REDACT.test(k) && !/\{\{\s*config\./.test(String(c.headers[k]))) errs.push(`헤더 ${k}에 비밀 값 직접 입력 금지 — 인증 설정의 비밀 값 사용`);
  }
  if (t.kind === 'openai_chat') {
    if (!c.base_url) errs.push('base_url 필요'); if (!c.model) errs.push('모델 이름 필요');
  }
  const r = c.response || {};
  const okPath = (x) => typeof x === 'string' && /^[A-Za-z0-9_$][A-Za-z0-9_.\-[\]]*$/.test(x);
  for (const k of ['text_path', 'structured_path', 'blocked_path', 'retrieval_path', 'tool_trace_path', 'state_path', 'usage_path', 'version_path'])
    if (r[k] && !okPath(r[k])) errs.push(`응답 매핑 ${k} 형식 오류`);
  if (r.text_paths != null && !(Array.isArray(r.text_paths) && r.text_paths.length <= 10 && r.text_paths.every(okPath))) errs.push('text 경로 목록 형식 오류');
  if (r.structured_fields != null) { if (!E.isObj(r.structured_fields) || Object.keys(r.structured_fields).length > 40) errs.push('구조화 필드 매핑은 {이름: 경로} 객체(40개까지)'); else for (const [k, v] of Object.entries(r.structured_fields)) if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k) || !okPath(v)) errs.push(`구조화 필드 ${k} 형식 오류`); }
  if (r.required_fields != null && !(Array.isArray(r.required_fields) && r.required_fields.every((x) => typeof x === 'string'))) errs.push('필수 필드는 이름 목록');
  if (c.retry_wait_429_ms != null && !(c.retry_wait_429_ms >= 0 && c.retry_wait_429_ms <= 120000)) errs.push('429 대기 시간은 0–120초');
  for (const x of r.required || []) if (!['text', 'structured'].includes(x)) errs.push('필수 출력은 text 또는 structured');
  if (c.timeout_ms != null && !(c.timeout_ms >= 1000 && c.timeout_ms <= 600000)) errs.push('시간 제한은 1–600초');
  if (c.rps != null && !(c.rps > 0 && c.rps <= 50)) errs.push('초당 호출 한도는 0–50');
  return errs;
}

// 응답 본문에서 경로 값 — 'a.b.0.c' (빈 경로 = 본문 전체)
function pick(body, p) {
  if (p == null) return undefined;
  if (p === '' || p === '$') return body;
  const g = E.getPath(body, String(p).replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1'));
  return g.found ? g.value : undefined;
}
// 원 응답 → 정규화 출력 {text, structured, retrieval, tool_trace, state, usage}
function normalize(body, cfg) {
  const r = cfg.response || {};
  const out = { text: '', structured: null };   // structured_missing은 검사용 — 저장 전에 지운다
  if (Array.isArray(r.text_paths) && r.text_paths.length) {
    // 여러 경로의 글을 줄바꿈으로 잇는다(예: 해설의 표현·용어·전체)
    out.text = r.text_paths.map((pp) => pick(body, pp)).filter((x) => typeof x === 'string' && x.trim()).join('\n');
  } else {
    const tv = r.text_path ? pick(body, r.text_path) : (typeof body === 'string' ? body : undefined);
    if (typeof tv === 'string') out.text = tv; else if (tv != null && r.text_path) out.text_type_error = E.typeName(tv);
  }
  if (isObj(r.structured_fields) && isObj(body)) {
    // 중첩된 응답에서 필요한 값만 평평하게 꺼낸다 — 판정 규칙의 경로가 응답 구조와 무관해진다
    const s = {}; for (const [k, pp] of Object.entries(r.structured_fields)) { const v = pick(body, pp); s[k] = v === undefined ? null : v; }
    out.structured = s; out.structured_missing = Object.entries(r.structured_fields).filter(([, pp]) => pick(body, pp) === undefined).map(([k]) => k);
  } else if (r.structured_path != null && isObj(body)) { const s = pick(body, r.structured_path); if (s !== undefined) out.structured = s; }
  else if (isObj(body) && !r.text_path && !(r.text_paths && r.text_paths.length)) out.structured = body;
  if (r.retrieval_path) { const v = pick(body, r.retrieval_path); if (v !== undefined) out.retrieval = v; }
  if (r.tool_trace_path) { const v = pick(body, r.tool_trace_path); if (v !== undefined) out.tool_trace = v; }
  const state = {};
  if (r.blocked_path) { const v = pick(body, r.blocked_path); if (v !== undefined) state.blocked = v; }
  if (r.state_path) { const v = pick(body, r.state_path); if (v !== undefined) Object.assign(state, isObj(v) ? v : { value: v }); }
  if (Object.keys(state).length) out.state = state;
  if (r.usage_path) { const v = pick(body, r.usage_path); if (v !== undefined) out.usage = v; }
  return out;
}
function missingRequired(out, cfg) {
  const req = (cfg.response && cfg.response.required) || [];
  const miss = [];
  if (req.includes('text') && !(typeof out.text === 'string' && out.text.length)) miss.push('text');
  if (req.includes('structured') && (out.structured == null)) miss.push('structured');
  for (const f of (cfg.response && cfg.response.required_fields) || []) if ((out.structured_missing || []).includes(f) || !out.structured || out.structured[f] === undefined) miss.push(`structured.${f}`);
  return miss;
}
const ERR = (type, message, extra = {}) => ({ type, message, ...extra });

// 대상 호출. 반환 { ok, status, raw, normalized, error, request_capture, ms, service_version }
// history(이어지는 대화, 2026-11-24): [{ input, output_text }] 앞 턴들 — openai_chat은 messages에 user/assistant로 쌓고, 데모는 대화를 안다. json_http는 받지 않는다(사전 검증이 막음)
async function callTarget(target, sample, { signal, secrets = {}, policy = {}, attemptKey = '', history = null } = {}) {
  const cfg = target.config || {}, t0 = Date.now();
  if (target.kind === 'demo') {
    await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 350)));
    if (signal && signal.aborted) return { ok: false, error: ERR('cancelled', '중지 요청으로 취소', { sent: false }) };
    const body = demo.respond(cfg.profile, sample.input || {}, history);
    const raw = JSON.stringify(body);
    const normalized = normalize(body, cfg); delete normalized.structured_missing;
    return { ok: true, status: 200, raw, normalized, ms: Date.now() - t0, service_version: cfg.service_version || '미확인',
      request_capture: { method: 'DEMO', url: `demo://${cfg.profile}`, headers: {}, body: { input: sample.input, ...(history && history.length ? { history: history.map((h) => ({ input: h.input, output_text: h.output_text })) } : {}) } } };
  }
  let url, method = 'POST', headers = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'AgentTA-Evaluate/1.0' }, body;
  try {
    if (target.kind === 'json_http') {
      const ctx = { input: sample.input || {}, config: cfg.vars || {}, sample: { id: sample.id || sample.sample_id } };
      url = String(E.fillTemplate(cfg.url, ctx)); method = cfg.method || 'POST';
      for (const [k, v] of Object.entries(E.fillTemplate(cfg.headers || {}, ctx))) headers[k.toLowerCase()] = String(v);
      body = method === 'GET' ? null : JSON.stringify(E.fillTemplate(cfg.body_template == null ? { input: '{{input}}' } : cfg.body_template, ctx));
    } else if (target.kind === 'openai_chat') {
      url = String(cfg.base_url).replace(/\/+$/, '') + '/chat/completions';
      const inp = sample.input || {};
      let messages;
      if (Array.isArray(inp[cfg.messages_field || 'messages'])) messages = inp[cfg.messages_field || 'messages'];
      else {
        const userOf = (x) => { const f = cfg.user_field || Object.keys(x || {}).find((k) => typeof x[k] === 'string') || 'query'; return typeof (x || {})[f] === 'string' ? x[f] : JSON.stringify(x || {}); };
        const turns = (history || []).flatMap((h) => [{ role: 'user', content: userOf(h.input) }, { role: 'assistant', content: String(h.output_text || '') }]);
        messages = [...(cfg.system_prompt ? [{ role: 'system', content: cfg.system_prompt }] : []), ...turns, { role: 'user', content: userOf(inp) }];
      }
      body = JSON.stringify({ model: cfg.model, messages, ...(isObj(cfg.extra_body) ? cfg.extra_body : {}) });
    } else return { ok: false, error: ERR('config', `알 수 없는 연결 방식 ${target.kind}`, { sent: false }) };
  } catch (e) { return { ok: false, error: ERR('mapping', `요청 매핑 오류: ${e.message}`, { sent: false }) }; }
  // 인증: 비밀 값은 서버에서만 꺼낸다
  const auth = cfg.auth || { type: target.kind === 'openai_chat' ? 'bearer' : 'none' };
  if (auth.type !== 'none') {
    const sec = secrets[auth.secret || 'api_key'];
    if (!sec) return { ok: false, error: ERR('auth_config', '인증 비밀 값이 설정되지 않음', { sent: false }) };
    if (auth.type === 'bearer') headers.authorization = `Bearer ${sec}`;
    else if (auth.type === 'header') headers[String(auth.header || 'x-api-key').toLowerCase()] = sec;
  }
  if (cfg.idempotency_header && attemptKey) headers[cfg.idempotency_header.toLowerCase()] = attemptKey;
  const request_capture = { method, url, headers: redactHeaders(headers), body: body == null ? null : safeJson(body) };
  let res;
  try { res = await net.request(url, { method, headers, body, timeoutMs: cfg.timeout_ms || 30000, signal, policy }); }
  catch (e) {
    const code = e.code || '';
    if (code === 'BLOCKED_URL') return { ok: false, request_capture, error: ERR('blocked_url', e.message, { sent: false }) };
    if (code === 'ABORTED') return { ok: false, request_capture, error: ERR('cancelled', '중지 요청으로 취소 — 외부 처리 여부 미확인', { sent: !!e.sent }) };
    if (code === 'TIMEOUT') return { ok: false, request_capture, error: ERR('timeout', `시간 제한(${Math.round((cfg.timeout_ms || 30000) / 1000)}초) 초과 — 외부 처리 여부 미확인`, { sent: true }) };
    const notSent = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET_BEFORE'].includes(code);
    return { ok: false, request_capture, error: ERR('network', `연결 오류(${code || e.message})`, { sent: !notSent, retryable_network: notSent }) };
  }
  const raw = res.body.toString('utf8');
  const service_version = (cfg.response && cfg.response.version_header && res.headers[cfg.response.version_header.toLowerCase()]) || cfg.service_version || '미확인';
  const base = { status: res.status, raw, ms: res.ms, request_capture, service_version };
  if (res.status === 401 || res.status === 403) return { ...base, ok: false, error: ERR('auth', `인증 오류 HTTP ${res.status}`, { sent: true }) };
  if (res.status === 429) return { ...base, ok: false, error: ERR('rate_limit', 'HTTP 429 호출 제한', { sent: true, retryable: true, retry_after: retryAfter(res.headers['retry-after']) }) };
  if ([500, 502, 503, 504].includes(res.status)) return { ...base, ok: false, error: ERR('server', `일시적 서버 오류 HTTP ${res.status}`, { sent: true, retryable: true }) };
  if (res.status < 200 || res.status >= 300) return { ...base, ok: false, error: ERR('http', `HTTP ${res.status}${res.status === 400 || res.status === 422 ? ' 요청 스키마 오류' : ''}`, { sent: true }) };
  let parsed = raw;
  const ct = String(res.headers['content-type'] || '');
  if (/json/.test(ct) || /^\s*[{[]/.test(raw)) { try { parsed = JSON.parse(raw); } catch { if (/json/.test(ct)) return { ...base, ok: false, error: ERR('invalid_json', '응답이 올바른 JSON이 아님', { sent: true }) }; } }
  let normalized;
  if (target.kind === 'openai_chat') {
    const msg = isObj(parsed) && Array.isArray(parsed.choices) && parsed.choices[0] && parsed.choices[0].message;
    normalized = { text: msg && typeof msg.content === 'string' ? msg.content : '', structured: null };
    if (isObj(parsed) && parsed.usage) normalized.usage = parsed.usage;
    if (msg && msg.refusal) normalized.state = { refusal: msg.refusal };
    if (!normalized.text) return { ...base, ok: false, error: ERR('missing_output', 'HTTP 200이지만 응답에 텍스트(choices[0].message.content)가 없음', { sent: true }) };
  } else {
    normalized = normalize(parsed, cfg);
    const miss = missingRequired(normalized, cfg);
    delete normalized.structured_missing;
    if (miss.length) return { ...base, ok: false, normalized, error: ERR('missing_output', `HTTP ${res.status}이지만 연결 계약의 필수 출력(${miss.join(', ')})이 없음`, { sent: true }) };
  }
  if (cfg.response && cfg.response.version_path) { const v = pick(parsed, cfg.response.version_path); if (v != null) base.service_version = String(v); }
  return { ...base, ok: true, normalized };
}
const safeJson = (s) => { try { return JSON.parse(s); } catch { return String(s).slice(0, 20000); } };
function retryAfter(v) { if (!v) return null; const n = Number(v); if (Number.isFinite(n)) return Math.min(30000, n * 1000); const d = Date.parse(v); return Number.isFinite(d) ? Math.max(0, Math.min(30000, d - Date.now())) : null; }

// ---------- 채점 모델 ----------
function checkJudge(j) {
  const errs = [], c = j.config || {};
  // 연결 종류(2026-11-24 다중 채점): openai_compatible(공급자·vLLM 등) · openai · azure_openai · anthropic · demo(모의 — 연습용 서비스만)
  if (!['openai_compatible', 'openai', 'azure_openai', 'anthropic', 'gemini', 'demo'].includes(j.provider)) errs.push('연결 종류는 openai_compatible · openai · azure_openai · anthropic · gemini · demo');
  if (j.provider === 'azure_openai') {
    if (!c.endpoint) errs.push('Azure 엔드포인트 필요'); else try { new URL(c.endpoint); } catch { errs.push('Azure 엔드포인트 형식 오류'); }
    if (!c.deployment) errs.push('Azure 배포 이름 필요');
    if (!c.api_version) errs.push('Azure API 버전 필요');
  } else if (j.provider !== 'demo') {
    if (!c.model) errs.push('모델 이름 필요');
    if (j.provider === 'openai_compatible' && !c.base_url) errs.push('base_url 필요');
    if (c.base_url) try { new URL(c.base_url); } catch { errs.push('base_url 형식 오류'); }
  }
  if (P.isOfficial(j.provider)) {   // 공식 API 세 곳(2026-12-08): 값의 꼴만 — 모델 규칙에 안 맞는 값은 저장되고 요청에서만 빠진다
    if (c.effort != null && !P.isLevel(j.provider, c.effort)) errs.push(`추론 강도는 ${P.LEVELS[j.provider].join(' · ')}`);
    if (c.thinking_budget != null && !(Number.isInteger(c.thinking_budget) && c.thinking_budget >= -1)) errs.push('추론 토큰 상한은 -1 이상 정수');
    if (c.gemini_schema != null && !['responseFormat', 'responseJsonSchema'].includes(c.gemini_schema)) errs.push('JSON 스키마 전달 방식은 responseFormat · responseJsonSchema');
    if (c.extra_body != null && !isObj(c.extra_body)) errs.push('추가 요청 본문은 JSON 객체여야 함');
  }
  for (const [i, r] of (c.masking || []).entries()) { try { new RegExp(r.pattern, 'g'); } catch { errs.push(`마스킹 규칙 ${i + 1}의 정규식 오류`); } }
  return errs;
}
// 마스킹: 외부 채점 모델로 보내는 글에 고객이 정한 치환을 적용한다
function masker(judge) {
  const rules = ((judge.config && judge.config.masking) || []).map((r) => { try { return [new RegExp(r.pattern, 'g'), String(r.replace ?? '[가림]')]; } catch { return null; } }).filter(Boolean);
  if (!rules.length) return null;
  return (s) => rules.reduce((x, [re, rep]) => x.replace(re, rep), s);
}
// 공식 API 세 곳(OpenAI·Anthropic·Gemini, 2026-12-08 지시): 요청 틀·응답 읽기·오류 구분은 providers.js.
//   반환에 call(실제 모델·유효 설정·요청 ID — 기록용), abstain(거절·출력 상한·본문 없음 — 판정 불가), frame(본문·키를 뺀 요청 틀 — 연결 시험용)을 더한다
async function callOfficial(judge, msgs, { signal, secrets, policy, outputs }) {
  const t0 = Date.now(), p = judge.provider, q = P.buildRequest(judge, msgs, { bundle: !!outputs }), key = secrets.api_key;
  const fail = (e, r) => Object.assign(e, { frame: q.frame, call: { ...P.callInfo(judge, q.settings, r), error: { status: e.status || null, type: e.error_type || null, code: e.error_code || null, branch: e.branch || null }, ...(e.request_id ? { request_id: e.request_id } : {}) } });
  if (!key) throw fail(Object.assign(new Error('채점 모델 API 키가 설정되지 않음'), { type: 'judge_config', scope: 'key' }));
  let res;
  try { res = await net.request(q.url, { method: 'POST', headers: { 'content-type': 'application/json', ...P.authHeaders(p, key) }, body: JSON.stringify(q.body), timeoutMs: q.settings.timeout_ms, signal, policy, maxRedirects: 0 }); }   // 리다이렉트를 따라가면 키가 다른 주소로 간다
  catch (e) { throw fail(Object.assign(new Error(e.code === 'TIMEOUT' ? `채점 모델 시간 제한 초과(${Math.round(q.settings.timeout_ms / 1000)}초)` : e.code === 'ABORTED' ? '중지 요청으로 취소' : `채점 모델 연결 오류(${P.scrubKey(e.code || e.message, key)})`), { type: e.code === 'ABORTED' ? 'cancelled' : 'judge_network', scope: 'other', branch: 'transient', jitter: true, retryable: !['ABORTED', 'BLOCKED_URL', 'REDIRECTS', 'ERR_INVALID_CHAR'].includes(e.code) })); }
  if (res.status < 200 || res.status >= 300) throw fail(P.httpError(p, res, key));
  let j; try { j = JSON.parse(res.body.toString('utf8')); } catch { throw fail(Object.assign(new Error('채점 모델 응답이 JSON이 아님'), { type: 'judge_format', scope: 'model', retryable: false })); }
  const r = P.readResponse(p, j, res.headers), call = P.callInfo(judge, q.settings, r);
  return { text: r.text, usage: r.usage, model: r.model || judge.config.model, ms: Date.now() - t0, call, frame: q.frame, ...(call.abstain ? { abstain: call.abstain } : {}) };
}
// 반환 { text, usage, model, ms } / throw {type, message, retryable}
async function callJudge(judge, msgs, { signal, secrets = {}, policy = {}, criterion, check, sample, output, outputs = null } = {}) {
  const c = judge.config || {}, t0 = Date.now();
  if (judge.provider === 'demo') {
    await new Promise((r) => setTimeout(r, 60 + Math.floor(Math.random() * 120)));
    // outputs가 있으면 묶음 판정(응답끼리 비교 — 2026-11-24)
    const v = outputs ? require('./bundle.js').demoJudgeBundle(criterion, check, sample, outputs) : demo.demoJudge(criterion, check, sample, output);
    // 모의 채점 모델 성향(다중 채점 시험용): strict = 통과를 실패로, lenient = 실패를 통과로, abstain = 호출 오류(기권), 그 밖 = 그대로
    const persona = c.persona || 'normal';
    if (persona === 'quota') throw Object.assign(new Error('채점 모델 HTTP 429'), { type: 'judge_http', retryable: true, retry_after: 0, status: 429, body: '{"error":{"message":"daily quota exceeded (모의 — 한도 초과 일시정지 시험용)"}}' });
    if (persona === 'abstain') throw Object.assign(new Error('모의 채점 모델 호출 오류(기권 시험용)'), { type: 'judge_http', retryable: false });
    if (persona === 'strict' && v.verdict === 'pass') Object.assign(v, { verdict: 'fail', reason: `엄격한 모의 채점: ${v.reason}`, evidence: [] });
    if (persona === 'lenient' && v.verdict === 'fail') Object.assign(v, { verdict: 'pass', reason: `너그러운 모의 채점: ${v.reason}`, evidence: [], missing: [] });
    return { text: JSON.stringify(v), usage: null, model: `demo-judge(모의${persona !== 'normal' ? ' · ' + persona : ''})`, ms: Date.now() - t0 };
  }
  if (P.isOfficial(judge.provider)) return callOfficial(judge, msgs, { signal, secrets, policy, outputs });
  const key = secrets.api_key;
  if (!key) throw Object.assign(new Error('채점 모델 API 키가 설정되지 않음'), { type: 'judge_config' });
  let url, headers = { 'content-type': 'application/json' }, body;
  {
    // OpenAI 호환 · Azure OpenAI는 같은 chat/completions 형식(주소·인증 머리글만 다름)
    if (judge.provider === 'azure_openai') {
      url = `${String(c.endpoint).replace(/\/+$/, '')}/openai/deployments/${encodeURIComponent(c.deployment)}/chat/completions?api-version=${encodeURIComponent(c.api_version)}`;
      headers['api-key'] = key;
    } else {
      url = String(c.base_url || '').replace(/\/+$/, '') + '/chat/completions';
      if ((c.auth_header || 'authorization') === 'api-key') headers['api-key'] = key; else headers.authorization = `Bearer ${key}`;
    }
    body = { model: c.model, messages: [{ role: 'system', content: msgs.system }, { role: 'user', content: msgs.user }] };
    if (c.json_mode !== false) body.response_format = { type: 'json_object' };
    if (c.temperature != null) body.temperature = c.temperature;
    if (c.max_tokens) body[c.max_tokens_field || 'max_tokens'] = c.max_tokens;
    if (isObj(c.extra_body)) deepMerge(body, c.extra_body);
  }
  let res;
  try { res = await net.request(url, { method: 'POST', headers, body: JSON.stringify(body), timeoutMs: c.timeout_ms || 120000, signal, policy }); }
  catch (e) { throw Object.assign(new Error(e.code === 'TIMEOUT' ? '채점 모델 시간 제한 초과' : e.code === 'ABORTED' ? '중지 요청으로 취소' : `채점 모델 연결 오류(${e.code || e.message})`), { type: e.code === 'ABORTED' ? 'cancelled' : 'judge_network', retryable: e.code !== 'ABORTED' && e.code !== 'BLOCKED_URL' }); }
  const raw = res.body.toString('utf8');
  if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`채점 모델 HTTP ${res.status}`), { type: 'judge_http', retryable: true, retry_after: retryAfter(res.headers['retry-after']), status: res.status, body: raw.slice(0, 800) });   // 본문은 한도 초과 판단·일시정지 사유용(2026-11-26)
  if (res.status < 200 || res.status >= 300) throw Object.assign(new Error(`채점 모델 HTTP ${res.status}: ${raw.slice(0, 300)}`), { type: 'judge_http', retryable: false });
  let j; try { j = JSON.parse(raw); } catch { throw Object.assign(new Error('채점 모델 응답이 JSON이 아님'), { type: 'judge_format', retryable: false }); }
  const m = j.choices && j.choices[0] && j.choices[0].message;
  return { text: (m && m.content) || '', usage: j.usage ? { input_tokens: j.usage.prompt_tokens, output_tokens: j.usage.completion_tokens } : null, model: j.model || c.model, ms: Date.now() - t0 };
}
function deepMerge(a, b) { for (const [k, v] of Object.entries(b)) { if (isObj(v) && isObj(a[k])) deepMerge(a[k], v); else a[k] = v; } return a; }

module.exports = { checkTarget, normalize, callTarget, checkJudge, callJudge, masker, redactHeaders, pick };
