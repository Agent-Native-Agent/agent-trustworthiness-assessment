'use strict';
// OpenAI · Anthropic · Gemini 공식 API를 흉내 내는 루프백 모의 서버(2026-12-08) — 실제 공급자는 부르지 않는다.
//   scen(공급자, 모델) → 경우 이름(또는 이름 배열: 호출마다 하나씩, 마지막 것 반복). seen = 받은 요청
const http = require('node:http');
const KEYS = { openai: 'sk-test-OPENAI-000111222', anthropic: 'sk-ant-test-ANTHROPIC-333444', gemini: 'AIzaTEST-GEMINI-555666777' };
const verdict = (v) => JSON.stringify({ verdict: v, reason: `모의 ${v}`, evidence: [], missing: [] });
const LISTS = {
  anthropic: [{ data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', lifecycle: 'active', retires_at: null, max_input_tokens: 900000, max_tokens: 100000, capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: false }, xhigh: { supported: false }, max: { supported: false } }, structured_outputs: { supported: true } } },
    { type: 'model', id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5', lifecycle: 'deprecated', retires_at: '2027-03-01T00:00:00Z', max_input_tokens: 200000, max_tokens: 64000, capabilities: { effort: { supported: false }, structured_outputs: { supported: true } } }], has_more: true, last_id: 'claude-haiku-4-5-20251001' },
  { data: [{ type: 'model', id: 'claude-next-9', display_name: 'Claude Next 9', lifecycle: 'active', retires_at: null, max_input_tokens: 2000000, max_tokens: 200000, capabilities: { effort: { supported: true, low: { supported: true }, high: { supported: true } }, structured_outputs: { supported: true } } }], has_more: false, last_id: 'claude-next-9' }],
  openai: [{ object: 'list', data: [{ id: 'gpt-6.2-sol', object: 'model', shutdown_date: null }, { id: 'gpt-4.1', object: 'model', shutdown_date: '2027-02-02' }, { id: 'gpt-9-nova', object: 'model' }, { id: 'gpt-image-3', object: 'model' }, { id: 'gpt-realtime-2', object: 'model' }, { id: 'text-embedding-3-large', object: 'model' }, { id: 'whisper-1', object: 'model' }] }],
  gemini: [{ models: [{ name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', inputTokenLimit: 1048576, outputTokenLimit: 50000, thinking: true, supportedGenerationMethods: ['generateContent', 'countTokens'] }, { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true, supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-9-argon', displayName: 'Gemini 9 Argon', inputTokenLimit: 2097152, outputTokenLimit: 131072, thinking: true, supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] }, { name: 'models/gemini-4-flash-image', supportedGenerationMethods: ['generateContent'] }] }],
};
function ok(p, model, { text, think = false, stop, actual, empty = false, usage = true }) {
  if (p === 'anthropic') return { id: 'msg_1', type: 'message', role: 'assistant', model: actual || model, content: [...(think ? [{ type: 'thinking', thinking: '', signature: 'x' }] : []), ...(empty ? [] : [{ type: 'text', text }])], stop_reason: stop || 'end_turn', stop_details: stop === 'refusal' ? { type: 'refusal', category: 'cyber', explanation: null } : null, usage: usage ? { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50, output_tokens_details: { thinking_tokens: 20 } } : undefined };
  if (p === 'openai') return { id: 'chatcmpl-1', object: 'chat.completion', model: actual || model, choices: [{ index: 0, message: { role: 'assistant', content: empty ? null : text, refusal: stop === 'refusal' ? 'I cannot help.' : null }, finish_reason: stop && stop !== 'refusal' ? stop : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 20 } } };
  return { candidates: [{ index: 0, content: empty ? { role: 'model' } : { role: 'model', parts: [...(think ? [{ text: '생각 중', thought: true }] : []), { text, thoughtSignature: 's' }] }, finishReason: stop || 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30, thoughtsTokenCount: 20, totalTokenCount: 150 }, modelVersion: actual || model, responseId: 'resp-1', modelStatus: { modelStage: 'STABLE' } };
}
// 오류 본문에 키를 일부러 섞어 보낸다 — 기록에 남지 않아야 한다
const err = (p, status, type, code, extra = {}) => ({ status, headers: extra.headers, body: p === 'anthropic' ? { type: 'error', error: { type, message: `모의 오류 ${KEYS[p]}`, ...(code ? { details: { error_code: code } } : {}) }, request_id: 'req_e' }
  : p === 'openai' ? { error: { message: `모의 오류 ${KEYS[p]}`, type, code: code || null, param: extra.param || null } }
    : { error: { code: status, message: `모의 오류 ${KEYS[p]}`, status: type, details: code ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: code }] : extra.details || [] } } });
const CAP = { anthropic: 'max_tokens', openai: 'length', gemini: 'MAX_TOKENS' };
function reply(p, model, s) {
  const T = { pass: 'pass', fail: 'fail', review: 'review_required' };
  if (T[s]) return { status: 200, body: ok(p, model, { text: verdict(T[s]) }) };
  switch (s) {
    case 'think': return { status: 200, body: ok(p, model, { text: verdict('fail'), think: true }) };
    case 'upper': return { status: 200, body: ok(p, model, { text: verdict('PASS') }) };
    case 'refusal': return { status: 200, body: p === 'gemini' ? ok(p, model, { empty: true, stop: 'SAFETY' }) : ok(p, model, { text: p === 'anthropic' ? verdict('pass') : '', empty: p === 'openai', stop: 'refusal' }) };
    case 'blocked': return { status: 200, body: p === 'gemini' ? { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: { promptTokenCount: 100 }, modelVersion: model, responseId: 'resp-b' } : ok(p, model, { text: verdict('pass'), stop: p === 'openai' ? 'content_filter' : 'refusal' }) };
    case 'cap': return { status: 200, body: ok(p, model, { empty: true, think: true, stop: CAP[p] }) };
    case 'empty': return { status: 200, body: ok(p, model, { empty: true }) };
    case 'notjson': return { status: 200, body: ok(p, model, { text: '판정은 통과입니다' }) };
    case 'other_model': return { status: 200, body: ok(p, model, { text: verdict('pass'), actual: `${p}-other-model` }) };
    case 'dated_model': return { status: 200, body: ok(p, model, { text: verdict('pass'), actual: p === 'gemini' ? `${model}-001` : `${model}-${p === 'openai' ? '2026-10-01' : '20261001'}` }) };
    case '401': return err(p, 401, { anthropic: 'authentication_error', openai: 'invalid_request_error', gemini: 'UNAUTHENTICATED' }[p], p === 'openai' ? 'invalid_api_key' : null);
    case '403': return err(p, 403, { anthropic: 'permission_error', openai: 'invalid_request_error', gemini: 'PERMISSION_DENIED' }[p]);
    case '404': return err(p, 404, { anthropic: 'not_found_error', openai: 'invalid_request_error', gemini: 'NOT_FOUND' }[p], p === 'openai' ? 'model_not_found' : null);
    case '400': return err(p, 400, p === 'gemini' ? 'INVALID_ARGUMENT' : 'invalid_request_error', p === 'openai' ? 'unsupported_parameter' : null, { param: 'temperature' });
    case 'key400': return err(p, 400, 'INVALID_ARGUMENT', 'API_KEY_INVALID');
    case '429': return err(p, 429, { anthropic: 'rate_limit_error', openai: 'requests', gemini: 'RESOURCE_EXHAUSTED' }[p], p === 'openai' ? 'rate_limit_exceeded' : null);
    case '429_after': return err(p, 429, { anthropic: 'rate_limit_error', openai: 'tokens', gemini: 'RESOURCE_EXHAUSTED' }[p], p === 'openai' ? 'rate_limit_exceeded' : null, { headers: { 'retry-after': '1' } });
    case 'quota': return p === 'anthropic' ? err(p, 402, 'billing_error') : p === 'openai' ? err(p, 429, 'insufficient_quota', 'insufficient_quota') : err(p, 402, 'RESOURCE_EXHAUSTED');
    case 'quota2': return p === 'anthropic' ? err(p, 429, 'rate_limit_error', 'enforced_spend_limit_reached') : err(p, 429, 'billing', 'credit_balance_exhausted');
    default: { const st = Number(s); return err(p, st, p === 'gemini' ? 'INTERNAL' : 'api_error', null, { headers: { 'retry-after': '0' } }); }
  }
}
async function start({ openaiCompat } = {}) {
  const seen = [], plan = new Map();
  const set = (p, s) => plan.set(p, Array.isArray(s) ? [...s] : [s]);
  const take = (p) => { const l = plan.get(p) || ['pass']; return l.length > 1 ? l.shift() : l[0]; };
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const send = (status, o, h = {}) => { const s = JSON.stringify(o); res.writeHead(status, { 'content-type': 'application/json', ...h }); res.end(s); };
    const m = /^\/(openai|anthropic|gemini|compat)(\/.*)$/.exec(req.url); if (!m) return send(404, {});
    const [, p, url] = m, body = b ? JSON.parse(b) : null; seen.push({ p, method: req.method, url, headers: req.headers, body, raw: b });
    if (p === 'compat') return send(200, { model: body.model, choices: [{ message: { content: verdict('pass') } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const key = p === 'anthropic' ? req.headers['x-api-key'] : p === 'gemini' ? req.headers['x-goog-api-key'] : String(req.headers.authorization || '').replace('Bearer ', '');
    const rid = p === 'anthropic' ? { 'request-id': 'req_mock' } : p === 'openai' ? { 'x-request-id': 'req_mock' } : {};
    if (key !== KEYS[p]) { const e = reply(p, '', p === 'gemini' ? 'key400' : '401'); return send(e.status, e.body, rid); }
    if (req.method === 'GET') { const page = /after_id=/.test(url) ? 1 : 0; return send(200, LISTS[p][page], rid); }
    const model = p === 'gemini' ? decodeURIComponent(/models\/([^:]+):generateContent/.exec(url)[1]) : body.model;
    const r = reply(p, model, take(p)); send(r.status, r.body, { ...rid, ...(r.headers || {}) });
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, base = { openai: `http://127.0.0.1:${port}/openai/v1`, anthropic: `http://127.0.0.1:${port}/anthropic`, gemini: `http://127.0.0.1:${port}/gemini/v1beta`, compat: `http://127.0.0.1:${port}/compat/v1` };
  return { srv, port, base, seen, set, KEYS, close: () => srv.close() };
}
module.exports = { start, KEYS };
