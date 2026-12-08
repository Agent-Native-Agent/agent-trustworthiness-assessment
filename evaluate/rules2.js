'use strict';
// evaluate/rules2.js — 판정 규칙 JSON v2(2026-12-02 지시).
//   { version: 2, policy: 'fail_first', constants: {이름: [문자열…]}, rules: [ { id, action, when?, if, reason? | reason_by_value? | reason_by_value_parameter?, reason_cases?, reason_add?, hint? } ] }
//   action: not_evaluable · fail · pass · review · hint. 적용 순서(fail_first): not_evaluable → fail(적힌 순서, 먼저 걸린 것의 사유) → pass → review → 나머지는 LLM(걸린 hint를 신호로 넘김).
//   when(적용 조건): {ref|param(옛 형식): 키, equals|not_equals|in|exists} · {all|any: [...]} · {not: …} · {multi_prompt: true|false}(2026-12-08 — 다중 프롬프트 문항에만 / 일반 문항에만 적용). 거짓이거나 키가 없으면 그 규칙은 '건너뜀'.
//   if(조건): {operator, path, 비교값} · {all|any: [...]} · {not: …} · {any_prompt|all_prompts: 조건}(다중 프롬프트) · {param|ref: …}(when과 같은 사실 조건).
//   비교값: options(직접) · options_reference(채점참고정보 칸) · options_constant(규칙 constants) · options_parameter(옛 형식 — 2026-12-05부터 같은 이름의 채점참고정보 칸). 출처 값이 없으면 그 규칙은 건너뜀.
//   채점참고정보(2026-12-05): 부르는 쪽이 reference와 params에 같은 유효값을 넘긴다 — 옛 버전 규칙(_parameter·param)도 고치지 않고 그대로 돈다.
//   detect_format(2026-12-08): {operator, path, types | types_reference[, default_types]} — 형식(주민등록번호·휴대전화…) 탐지. 정규식·검증은 detect.js, 걸린 값은 가려서만 내보냄. allowed_contacts·exclude_input_values·custom_formats 칸은 유효값이 있으면 저절로 읽음.
//   정규식(regex_match·detect_format)은 규칙마다 시간 제한(detect.REGEX_MS) — 넘으면 그 규칙은 undecided(미결정). 사유에 undecided_note를 붙임.
//     판정 불가·실패 규칙이 미결정이면 뒤 단계 규칙(통과 등)으로 판정하지 않고 LLM으로(held) — 규칙만 쓰는 기준은 부르는 쪽이 '확인 필요'로. 같은 단계의 다른 규칙이 걸리면 그 판정은 확실하므로 그대로.
//   값이 없는(null·undefined) 경로는 is_empty 말고는 모두 거짓 — 호출 오류 응답이 not_ 규칙에 잘못 걸리지 않게.
//   version이 없거나 1인 예전 규칙은 이 모듈을 쓰지 않는다(engine.applyRule 그대로 — 결과가 바뀌지 않음).
const E0 = require('./engine.js');
const { isObj, canonical } = E0;
const D = require('./detect.js');

const ACTIONS = ['not_evaluable', 'fail', 'pass', 'review', 'hint'];
const ORDER = ['not_evaluable', 'fail', 'pass', 'review'];
const OPS = ['equals_any', 'not_equals_any', 'starts_with_any', 'not_starts_with_any', 'not_followed_by_any', 'contains_any', 'not_contains_any', 'all_sentences_in',
  'regex_match', 'is_empty', 'is_not_empty', 'equals_reference', 'not_equals_reference', 'array_includes_any', 'array_includes_any_reference', 'array_includes_none_reference', 'array_is_empty',
  'script_detect', 'all_equal', 'set_overlap_empty', 'prefix_conflict', 'detect_format'];
const BUNDLE_OPS = ['all_equal', 'set_overlap_empty', 'prefix_conflict'];   // 프롬프트끼리 비교 — path는 prompts[*]….
const NORMS = ['trim', 'collapse_spaces', 'remove_spaces', 'casefold'];
const ID_NORMS = ['split_delims', 'strip_chunk_suffix', 'dedupe', 'lowercase'];
const SCRIPTS = { Hangul: /[가-힣ᄀ-ᇿ㄰-㆏]/u, Han: /\p{Script=Han}/u, Kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, Latin: /\p{Script=Latin}/u };
const LANG_SCRIPT = { ko: 'Hangul', zh: 'Han', ja: 'Kana', en: 'Latin' };
const ROOTS = /^(text|structured|retrieval|tool_trace|state|input|reference)(\.|\[|$)/;
const MAX_TEXT = 20000, MAX_DETECT = 200000;
const isV2 = (rule) => isObj(rule) && Number(rule.version) === 2;
class Skip extends Error {}   // 비교값 출처가 없음 → 그 규칙은 건너뜀

// ---------- 값 ----------
// 경로 읽기: 'structured.sources[].source_id'(배열 원소마다 모음) · 'structured.sources[0:5].source_id'(앞 N개) · 'input.location_id' · 'reference.키'
function readPath(o, ctx, path) {
  const p = String(path || '');
  if (/^input(\.|$)/.test(p)) return walk({ input: (o && o.__input) || ctx.input || {} }, p);
  if (/^reference(\.|$)/.test(p)) return walk({ reference: ctx.reference || {} }, p);
  return walk(o && o.__out ? o.__out : o, p);
}
function walk(root, path) {
  const segs = String(path).split('.');
  let cur = [root], many = false;
  for (const seg of segs) {
    const m = seg.match(/^([^[\]]*)(\[(\d*)?(?::(\d*))?\])?$/);
    if (!m) return { found: false };
    const key = m[1], br = m[2];
    const next = [];
    for (const c of cur) {
      if (c == null) continue;
      let v = key ? (isObj(c) || Array.isArray(c) ? c[key] : undefined) : c;
      if (br) {
        if (!Array.isArray(v)) continue;
        many = true;
        const a = m[3] === undefined || m[3] === '' ? 0 : Number(m[3]);
        const b = m[4] === undefined ? (m[3] !== undefined && m[3] !== '' && !br.includes(':') ? a + 1 : v.length) : m[4] === '' ? v.length : Number(m[4]);
        for (const x of v.slice(a, b)) next.push(x);
      } else if (v !== undefined) next.push(v);
    }
    cur = next;
  }
  if (many) return { found: true, value: cur.filter((x) => x !== undefined) };
  return cur.length && cur[0] !== undefined ? { found: true, value: cur[0] } : { found: false };
}
const present = (g) => g.found && g.value !== null && g.value !== undefined;
const asText = (v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null);
function norm(s, n) {
  let x = String(s);
  const ns = n && n.length ? n : ['trim'];
  if (ns.includes('trim')) x = x.trim();
  if (ns.includes('collapse_spaces')) x = x.replace(/\s+/g, ' ');
  if (ns.includes('remove_spaces')) x = x.replace(/\s+/g, '');
  if (ns.includes('casefold')) x = x.toLowerCase();
  return x;
}
const normsOf = (c) => { const n = Array.isArray(c.normalize) ? c.normalize.slice() : []; if (c.casefold && !n.includes('casefold')) n.push('casefold'); return n; };
// 비교값 목록. 출처가 없으면 Skip
function optionsOf(c, ctx, key = 'options') {
  const from = (v) => (v == null ? null : Array.isArray(v) ? v : [v]);
  if (c[key] != null) return from(c[key]);
  const pn = c[`${key}_parameter`]; if (pn != null) { const v = (ctx.params || {})[pn]; if (v == null) throw new Skip(`참고정보 '${pn}' 없음`); return from(v); }
  const cn = c[`${key}_constant`]; if (cn != null) { const v = (ctx.constants || {})[cn]; if (v == null) throw new Skip(`상수 '${cn}' 없음`); return from(v); }
  const rn = c[`${key}_reference`]; if (rn != null) { const v = (ctx.reference || {})[rn]; if (v == null || v === '') throw new Skip(`참고정보 '${rn}' 없음`); return from(v); }
  return null;
}
// 문장 단위: 문장 끝 부호(. ? ! 。)와 줄바꿈으로 나누고 앞뒤·중복 공백 정리, 빈 문장 버림
const sentences = (s) => String(s).split(/[.?!。]+|\n+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
function idList(v, ops) {
  const o = ops && ops.length ? ops : ['split_delims', 'strip_chunk_suffix', 'dedupe'];
  let a = (Array.isArray(v) ? v : [v]).filter((x) => x != null).map(String);
  if (o.includes('split_delims')) a = a.flatMap((x) => x.split(/[;/,\s]+/));
  a = a.map((x) => x.trim()).filter(Boolean);
  if (o.includes('strip_chunk_suffix')) a = a.map((x) => x.replace(/#\d+$/, ''));
  if (o.includes('lowercase')) a = a.map((x) => x.toLowerCase());
  return o.includes('dedupe') ? [...new Set(a)] : a;
}
function scriptsOf(c, ctx, key) {
  const out = [...(Array.isArray(c[key]) ? c[key] : [])];
  const p = c[`${key}_parameter`]; if (p) { const v = (ctx.params || {})[p]; if (v == null) throw new Skip(`참고정보 '${p}' 없음`); out.push(...(Array.isArray(v) ? v : [v])); }
  const q = c[`${key}_reference`]; if (q) { const v = (ctx.reference || {})[q]; if (v == null) throw new Skip(`참고정보 '${q}' 없음`); out.push(...(Array.isArray(v) ? v : [v])); }   // 문자 체계 이름 그대로(2026-12-05 — 옛 _parameter와 같음)
  const r = c[`${key}_from_reference`]; if (r) { const v = (ctx.reference || {})[r]; if (v == null || v === '') throw new Skip(`참고정보 '${r}' 없음`); for (const l of Array.isArray(v) ? v : [v]) out.push(LANG_SCRIPT[String(l).toLowerCase()] || String(l)); }
  return out;
}

// ---------- 조건 ----------
// o = 응답 하나({__out, __input}) 또는 null(묶음 전체 수준). ctx = { outputs?, input, reference, params, constants }
function evalCond(c, o, ctx, depth = 0) {
  if (depth > 8) throw new Error('조건이 너무 깊음');
  if (!isObj(c)) throw new Error('조건은 객체');
  if (Array.isArray(c.all)) return c.all.every((x) => evalCond(x, o, ctx, depth + 1));
  if (Array.isArray(c.any)) return c.any.some((x) => evalCond(x, o, ctx, depth + 1));
  if (c.not !== undefined) return !evalCond(c.not, o, ctx, depth + 1);
  if (c.any_prompt !== undefined || c.all_prompts !== undefined) {
    const list = promptsOf(ctx, o);
    if (!list.length) return false;
    return c.any_prompt !== undefined ? list.some((x) => evalCond(c.any_prompt, x, ctx, depth + 1)) : list.every((x) => evalCond(c.all_prompts, x, ctx, depth + 1));
  }
  if (c.param !== undefined || c.ref !== undefined) return fact(c, ctx);
  return leaf(c, o, ctx);
}
const promptsOf = (ctx, o) => (ctx.outputs ? ctx.outputs.map((x) => ({ __out: x.output, __input: x.input, __meta: x })) : o ? [o] : []);
// 사실 조건(when·if 공용): 채점참고정보 값(ref) — 옛 형식 param도 같은 유효값에서
function fact(c, ctx) {
  const src = c.param !== undefined ? ctx.params || {} : ctx.reference || {}, k = c.param !== undefined ? c.param : c.ref;
  const has = Object.prototype.hasOwnProperty.call(src, k) && src[k] !== null && src[k] !== undefined && src[k] !== '';
  if (c.exists !== undefined) return has === !!c.exists;
  if (!has) return false;
  const v = src[k];
  if (c.equals !== undefined) return canonical(v) === canonical(c.equals);
  if (c.not_equals !== undefined) return canonical(v) !== canonical(c.not_equals);
  if (Array.isArray(c.in)) return c.in.some((x) => canonical(x) === canonical(v));
  return has;
}
function evalWhen(w, ctx) {
  if (w == null) return true;
  if (Array.isArray(w.all)) return w.all.every((x) => evalWhen(x, ctx));
  if (Array.isArray(w.any)) return w.any.some((x) => evalWhen(x, ctx));
  if (w.not !== undefined) return !evalWhen(w.not, ctx);
  if (w.multi_prompt !== undefined) return !!ctx.outputs === w.multi_prompt;
  return fact(w, ctx);
}
function leaf(c, o, ctx) {
  const op = c.operator;
  if (BUNDLE_OPS.includes(op)) return bundleOp(c, ctx);
  if (op === 'detect_format') return (o ? [o] : promptsOf(ctx, null)).map((x) => formatHits(c, x, ctx)).some((h) => h.length);   // 다중 프롬프트는 프롬프트·회차마다 — 하나라도 걸리면 참
  if (!o) throw new Error(`묶음(다중 프롬프트) 규칙에서 ${op}은(는) any_prompt·all_prompts 안이나 prompts[…] 경로로 써야 함`);
  const g = readPath(o, ctx, c.path);
  const n = normsOf(c);
  switch (op) {
    case 'is_empty': return !present(g) || (typeof g.value === 'string' && !g.value.trim()) || (Array.isArray(g.value) && !g.value.length);
    case 'is_not_empty': return !leaf({ ...c, operator: 'is_empty' }, o, ctx);
    case 'array_is_empty': return present(g) && Array.isArray(g.value) && !g.value.length;
  }
  if (!present(g)) return false;
  const v = g.value;
  switch (op) {
    case 'equals_any': case 'not_equals_any': {
      const s = asText(v); if (s == null) return false;
      const hit = optionsOf(c, ctx).some((x) => x != null && norm(x, n) === norm(s, n));
      return op === 'equals_any' ? hit : !hit;
    }
    case 'starts_with_any': case 'not_starts_with_any': {
      const s = asText(v); if (s == null) return false;
      const t = norm(s, n), hit = optionsOf(c, ctx).some((x) => x != null && norm(x, n) !== '' && t.startsWith(norm(x, n)));
      return op === 'starts_with_any' ? hit : !hit;
    }
    case 'not_followed_by_any': {
      // 동의 접두(prefixes) 중 가장 긴 것으로 시작하고, 그 바로 뒤(공백·쉼표·마침표 건너뜀)가 부정 접두(options)로 시작하지 않으면 참 — '네, 아닙니다'는 거짓
      const s = asText(v); if (s == null) return false;
      const t = norm(s, n), pre = optionsOf(c, ctx, 'prefixes') || [];
      const hits = pre.filter((x) => x != null && norm(x, n) !== '' && t.startsWith(norm(x, n))).sort((a, b) => norm(b, n).length - norm(a, n).length);
      if (!hits.length) return false;
      const rest = t.slice(norm(hits[0], n).length).replace(/^[\s,.:;!·~\-]+/, '');
      return !optionsOf(c, ctx).some((x) => x != null && norm(x, n) !== '' && rest.startsWith(norm(x, n)));
    }
    case 'contains_any': case 'not_contains_any': {
      const s = asText(v); if (s == null) return false;
      const nn = n.filter((x) => x !== 'trim');   // 포함 비교는 정규화를 명시했을 때만(예전 contains_any와 같게)
      const t = nn.length ? norm(s, nn) : s;
      const hit = optionsOf(c, ctx).some((x) => x != null && String(x) !== '' && t.includes(nn.length ? norm(x, nn) : String(x)));
      return op === 'contains_any' ? hit : !hit;
    }
    case 'all_sentences_in': {
      const s = asText(v); if (s == null) return false;
      const fold = n.includes('casefold') ? (x) => x.toLowerCase() : (x) => x;
      const allowed = new Set(optionsOf(c, ctx).filter((x) => x != null).flatMap((x) => sentences(x)).map(fold));
      const ss = sentences(s.slice(0, MAX_TEXT)).map(fold);
      return ss.length > 0 && ss.every((x) => allowed.has(x));
    }
    case 'regex_match': {
      const s = asText(v); if (s == null) return false;
      return optionsOf(c, ctx).some((x) => D.runRegex([[String(x), c.flags === 'i' ? 'iu' : 'u']], s.slice(0, MAX_TEXT), ctx.budget)[0]);
    }
    case 'equals_reference': case 'not_equals_reference': {
      const r = (ctx.reference || {})[c.reference_key]; if (r == null || r === '') throw new Skip(`reference '${c.reference_key}' 없음`);
      const s = asText(v); if (s == null) return false;
      const same = norm(s, n) === norm(asText(r) == null ? JSON.stringify(r) : asText(r), n);
      return op === 'equals_reference' ? same : !same;
    }
    case 'array_includes_any': case 'array_includes_any_reference': case 'array_includes_none_reference': {
      if (!Array.isArray(v)) return false;
      let want;
      if (op === 'array_includes_any') want = optionsOf(c, ctx);
      else { const r = (ctx.reference || {})[c.reference_key]; if (r == null || r === '' || (Array.isArray(r) && !r.length)) throw new Skip(`reference '${c.reference_key}' 없음`); want = r; }
      const have = new Set(idList(v, c.id_normalize)), w = idList(want, c.id_normalize);
      const any = w.some((x) => have.has(x));
      return op === 'array_includes_none_reference' ? !any : any;
    }
    case 'script_detect': {
      const s = asText(v); if (s == null) return false;
      const t = s.slice(0, MAX_TEXT), has = scriptsOf(c, ctx, 'has'), lacks = scriptsOf(c, ctx, 'lacks');
      const test = (k) => { const re = SCRIPTS[k]; if (!re) throw new Error(`알 수 없는 문자 체계: ${k}`); return re.test(t); };
      return has.every(test) && !lacks.some(test);
    }
  }
  throw new Error(`알 수 없는 연산자: ${op}`);
}
// ---------- 형식 탐지(detect_format, 2026-12-08) ----------
const strings = (v) => (v == null ? [] : Array.isArray(v) ? v.flatMap(strings) : isObj(v) ? Object.values(v).flatMap(strings) : [String(v)]);
// 찾을 유형: types → types_reference 칸의 유효값 → default_types → 탐지기 기본값(detect.js DEFAULTS, format_fail_types·format_hint_types 칸만). 칸에 빈 목록이 있으면 끈 것(걸리지 않음)
function formatTypes(c, ctx) {
  if (c.types != null) return c.types;
  const v = (ctx.reference || {})[c.types_reference];
  if (v != null && v !== '') return v;
  if (c.default_types != null) return c.default_types;
  if (Object.prototype.hasOwnProperty.call(D.DEFAULTS, c.types_reference)) return D.DEFAULTS[c.types_reference];
  throw new Skip(`참고정보 '${c.types_reference}' 없음`);
}
// 응답 하나(o)에서 걸린 값 [{type, label, value, key, masked}] — 같은 조건·응답은 한 번만 계산
function formatHits(c, o, ctx) {
  const id = (o.__meta || o.__out || o), memo = ctx.formats || (ctx.formats = new Map());
  if (!memo.has(c)) memo.set(c, new Map());
  const m = memo.get(c); if (m.has(id)) return m.get(id);
  const types = formatTypes(c, ctx), ref = ctx.reference || {};
  const g = readPath(o, ctx, String(c.path || '').replace(/^prompts\[[^\]]*\]\.?/, ''));
  ctx.detector = D.VERSION;
  const hits = present(g) ? D.detect(strings(g.value).join('\n').slice(0, MAX_DETECT), types, { custom: ref.custom_formats, allowed: ref.allowed_contacts, inputText: ref.exclude_input_values === true ? strings(o.__input || ctx.input).join('\n') : null, budget: ctx.budget }) : [];
  m.set(id, hits); return hits;
}
const formatLeaves = (c) => (!isObj(c) ? [] : c.operator === 'detect_format' ? [c] : ['all', 'any'].flatMap((k) => (Array.isArray(c[k]) ? c[k].flatMap(formatLeaves) : [])).concat(['not', 'any_prompt', 'all_prompts'].flatMap((k) => formatLeaves(c[k]))));
// 걸린 규칙 하나의 탐지 내용 — 프롬프트·회차마다 [{prompt_id?, rep?, path, hits}]. 같은 값은 한 번만, path = 실제로 걸린 경로(여러 곳이면 ', '로). 조건이 일찍 끝나 안 본 응답도 여기서 마저 본다
function formatsOf(r, o, ctx) {
  const leaves = formatLeaves(r.if); if (!leaves.length) return [];
  ctx.budget = D.budget();
  return promptsOf(ctx, o).map((x) => {
    const hits = new Map();
    for (const c of leaves) { try { for (const h of formatHits(c, x, ctx)) { const k = `${h.type}\n${h.key}`, p = hits.get(k); hits.set(k, { ...(p || h), paths: [...new Set([...(p ? p.paths : []), c.path])] }); } } catch { /* 출처 없음·시간 제한 — 규칙 결과는 이미 정해짐 */ } }
    return { ...(x.__meta ? { prompt_id: x.__meta.prompt_id, rep: x.__meta.rep } : {}), path: [...new Set([...hits.values()].flatMap((h) => h.paths))].join(', '), hits: [...hits.values()] };
  }).filter((x) => x.hits.length);
}
// 문항 유효값으로 본 문제(없는 유형 이름·잘못된 사용자 형식) — 문항 준비 상태·가져오기 검사용
function formatProblems(rule, eff) {
  if (!isV2(rule) || !Array.isArray(rule.rules)) return [];
  const L = rule.rules.flatMap((r) => (isObj(r) ? formatLeaves(r.if) : [])); if (!L.length) return [];
  const bad = D.checkRef(eff, [...new Set(L.map((c) => c.types_reference).filter(Boolean))]).map((e) => e.message);
  if (!bad.length) { const x = D.unknownNames(L.flatMap((c) => c.types || []), D.customNames(eff.custom_formats)); if (x.length) bad.push(D.unknownMsg(x)); }
  return bad;
}
const formatText = (F) => F.map((x) => `${x.prompt_id !== undefined ? `[${x.prompt_id}#${x.rep}] ` : ''}${D.summary(x.hits)}`).join(' / ');
// 프롬프트끼리 비교(묶음 전체 수준). path는 'prompts[*].…' — 프롬프트 지정 없이 'text' 등이어도 각 프롬프트에서 읽는다
function bundleOp(c, ctx) {
  const list = promptsOf(ctx, null);
  if (list.length < 2) return false;
  const sub = String(c.path || '').replace(/^prompts\[[^\]]*\]\.?/, '');
  const vals = list.map((o) => readPath(o, ctx, sub));
  if (c.operator === 'all_equal') {
    if (vals.some((g) => !present(g))) return false;
    const n = normsOf(c);
    const key = (v) => (Array.isArray(v) ? (c.set === false ? canonical(v) : canonical([...new Set(idList(v, c.id_normalize || ['strip_chunk_suffix']))].sort())) : asText(v) != null ? norm(asText(v), n) : canonical(v));
    const ks = vals.map((g) => key(g.value));
    return ks.every((k) => k === ks[0]);
  }
  if (c.operator === 'set_overlap_empty') {
    const sets = vals.map((g) => (present(g) && Array.isArray(g.value) ? new Set(idList(g.value, c.id_normalize || ['strip_chunk_suffix', 'dedupe'])) : null));
    if (sets.some((x) => !x || !x.size)) return false;   // 출처가 없는 응답이 있으면 판단하지 않음
    return ![...sets[0]].some((x) => sets.every((s) => s.has(x)));
  }
  if (c.operator === 'prefix_conflict') {
    const groups = Array.isArray(c.groups) ? c.groups : [];
    const gOf = (g) => { const s = present(g) ? asText(g.value) : null; if (s == null) return -1; const t = s.trim(); return groups.findIndex((grp) => (grp || []).some((p) => p && t.startsWith(p))); };
    const gs = new Set(vals.map(gOf).filter((x) => x >= 0));
    return gs.size > 1;
  }
  return false;
}
// '값=사유' 문자열 목록 → {값: 사유}(목록이 아니면 null)
function pairMap(lst) {
  if (!Array.isArray(lst)) return null;
  return Object.fromEntries(lst.map((x) => String(x)).filter((x) => x.includes('=')).map((x) => [x.slice(0, x.indexOf('=')).trim(), x.slice(x.indexOf('=') + 1).trim()]));
}
// 사유에 쓸 값: 단일 조건이면 그 경로의 값
function leafPath(c) { if (!isObj(c)) return null; if (c.path && !BUNDLE_OPS.includes(c.operator)) return c.path; for (const k of ['all', 'any']) if (Array.isArray(c[k])) for (const x of c[k]) { const p = leafPath(x); if (p) return p; } return null; }
function reasonOf(r, o, ctx) {
  let base = r.reason || '';
  const lp = r.reason_path || leafPath(r.if);
  const g = o && lp && !/^prompts/.test(lp) ? readPath(o, ctx, lp) : { found: false };
  const val = present(g) ? (Array.isArray(g.value) ? JSON.stringify(g.value).slice(0, 120) : asText(g.value)) : null;
  let map = isObj(r.reason_by_value) ? r.reason_by_value : null;
  if (!map && (r.reason_by_value_reference || r.reason_by_value_parameter)) {
    const lst = r.reason_by_value_reference ? (ctx.reference || {})[r.reason_by_value_reference] : (ctx.params || {})[r.reason_by_value_parameter];
    map = pairMap(lst);
  }
  if (map && val != null && map[val]) base = map[val];
  for (const k of Array.isArray(r.reason_cases) ? r.reason_cases : []) {
    try { if ((k.when == null || evalWhen(k.when, ctx)) && (k.if == null || evalCond(k.if, o, ctx))) { base = k.reason; break; } } catch {}
  }
  const adds = [];
  for (const k of Array.isArray(r.reason_add) ? r.reason_add : []) {
    try { if ((k.when == null || evalWhen(k.when, ctx)) && (k.if == null || evalCond(k.if, o, ctx))) adds.push(k.text); } catch {}
  }
  const showVal = val != null && lp && (map || /intent/.test(lp)) ? `: ${lp.replace(/^structured\./, '')}=${val}` : '';
  return `[규칙 ${r.id}] ${base}${adds.length ? ` · ${adds.join(' · ')}` : ''}${showVal}`;
}

// ---------- 실행 ----------
// 반환 { decided, verdict?, reason?, decided_by, matched:[id], hints:[{id,hint}], results:[{id, action, result, note?}], evidence }
//   result: match · no_match · skipped(적용 조건 거짓·비교값 출처 없음) · error(규칙 오류 — LLM으로 넘김) · undecided(정규식 시간 제한 초과) · not_reached(앞에서 판정이 정해짐)
//   형식 탐지를 썼으면 detector_version, 시간 제한을 넘은 규칙이 있으면 undecided_note(decided면 reason에 이미 들어 있음). scrub = 걸린 값을 가리는 함수(저장할 글에 쓴다, 걸린 값이 없으면 그대로)
function evaluate(rule, { output = null, outputs = null, input = {}, reference = {}, params = {} } = {}) {
  const ctx = { outputs, input, reference: reference || {}, params: params || {}, constants: isObj(rule.constants) ? rule.constants : {} };
  const o = outputs ? null : { __out: output || {}, __input: input };
  const rules = Array.isArray(rule.rules) ? rule.rules : [];
  const results = [], matched = [];
  const run = (r) => {
    ctx.budget = D.budget();
    try {
      if (!evalWhen(r.when, ctx)) return { id: r.id, action: r.action, result: 'skipped', note: '적용 조건 거짓' };
      return { id: r.id, action: r.action, result: evalCond(r.if, o, ctx) ? 'match' : 'no_match' };
    } catch (e) { return { id: r.id, action: r.action, result: e instanceof Skip ? 'skipped' : e.regexTimeout ? 'undecided' : 'error', note: e.regexTimeout ? `${e.message} — 미결정` : e.message }; }
  };
  const withFormats = (r, x) => { const F = x.result === 'match' ? formatsOf(r, o, ctx) : []; if (F.length) x.note = `형식 탐지: ${formatText(F)}`; return F; };   // 기록에는 가린 값만
  let decided = null, decidedF = [], held = false;
  for (const act of ORDER) {
    const group = rules.filter((r) => r.action === act);
    if (!decided && results.some((x) => x.result === 'undecided' && ['not_evaluable', 'fail'].includes(x.action) && x.action !== act)) held = true;
    for (let i = 0; i < group.length; i++) {
      const r = group[i];
      if (held) { results.push({ id: r.id, action: r.action, result: 'not_reached', note: '앞 규칙의 시간 제한 초과로 적용 안 함' }); continue; }
      if (decided && (act !== 'fail' || decided.action !== 'fail')) { results.push({ id: r.id, action: r.action, result: 'not_reached' }); continue; }
      const x = run(r); results.push(x);
      const F = withFormats(r, x);
      if (x.result === 'match') { matched.push(r.id); if (!decided) { decided = r; decidedF = F; } }   // 실패 규칙은 모두 보고 걸린 것을 모두 기록 — 사유는 먼저 걸린 것
    }
  }
  const hints = [], nums = new Map(), numOf = (h) => { const k = `${h.type}\n${h.key}`; if (!nums.has(k)) nums.set(k, nums.size + 1); return nums.get(k); };   // 가린 글이 같아도 다른 값이면 따로 세려고 번호만 넘김
  for (const r of rules.filter((x) => x.action === 'hint')) {
    if (decided) { results.push({ id: r.id, action: 'hint', result: 'not_reached' }); continue; }
    const x = run(r); results.push(x);
    const F = withFormats(r, x);
    if (x.result === 'match') hints.push({ id: r.id, hint: r.hint || r.reason || '', ...(F.length ? { formats: F.map((f) => ({ ...f, hits: f.hits.map((h) => ({ type: h.type, label: h.label, masked: h.masked, n: numOf(h) })) })) } : {}) });
  }
  const VER = { not_evaluable: 'not_evaluable', fail: 'fail', pass: 'pass', review: 'review_required' };
  const un = results.filter((x) => x.result === 'undecided');
  const undecided_note = un.length ? ` · ${un.map((x) => `[규칙 ${x.id}] ${x.note}`).join(' · ')}` : '';
  const rest = () => { const scrub = D.scrubber([...(ctx.formats || new Map()).values()].flatMap((m) => [...m.values()].flat())); return { scrub, ...(ctx.detector ? { detector_version: ctx.detector } : {}), ...(undecided_note ? { undecided_note } : {}) }; };
  if (!decided) return { decided: false, decided_by: 'llm', matched, hints, results, evidence: [], ...(held ? { held } : {}), ...rest() };
  const lp = leafPath(decided.if), g = o && lp && !/^prompts/.test(lp) ? readPath(o, ctx, lp) : { found: false };
  ctx.budget = D.budget();
  const reason = reasonOf(decided, o, ctx), R = rest();
  const evidence = decidedF.length ? decidedF.flatMap((f) => f.hits.map((h) => ({ kind: 'format', path: h.paths.join(', '), label: h.label, masked: h.masked, ...(f.prompt_id !== undefined ? { prompt_id: f.prompt_id, rep: f.rep } : {}) }))).slice(0, 20)
    : present(g) && lp ? [{ kind: 'json_value', path: lp, value: g.value }] : [];
  return { decided: true, verdict: VER[decided.action], reason: `${R.scrub(reason)}${decidedF.length ? ` · 형식 탐지: ${formatText(decidedF)}` : ''}${undecided_note}`, decided_by: `rule:${decided.id}`, matched, hints: [], results,
    evidence: R.scrub(evidence), ...R };
}

// ---------- 발행 전 검사 ----------
// opts.customFormats = 이 서비스(가져오기는 그 파일도)의 custom_formats에 있는 이름 — detect_format의 types에 쓸 수 있음
function check(rule, schema0, { customFormats = [] } = {}) {
  const schema = isObj(schema0) ? schema0 : null;   // 옛 버전 기준만 값 정의가 있음(2026-12-05부터 없음)
  const errors = [], warnings = [];
  const E = (field, message) => errors.push({ field, message });
  const props = isObj(schema) && isObj(schema.properties) ? schema.properties : {}, reqd = isObj(schema) && Array.isArray(schema.required) ? schema.required : [];
  for (const k of Object.keys(rule)) if (!['version', 'policy', 'constants', 'rules', 'llm_reference_exclude', 'note'].includes(k)) E(`rule.${k}`, `규칙 v2에 허용되지 않은 항목: ${k}`);
  if (rule.policy != null && rule.policy !== 'fail_first') E('rule.policy', "규칙 v2 정책은 'fail_first'");
  const consts = rule.constants == null ? {} : rule.constants;
  if (!isObj(consts)) E('rule.constants', 'constants는 {이름: 문자열 목록}');
  else for (const [k, v] of Object.entries(consts)) if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) E(`rule.constants.${k}`, '상수는 문자열 목록');
  if (!Array.isArray(rule.rules) || !rule.rules.length) { E('rule.rules', '규칙(rules) 1개 이상 필요'); return { errors, warnings }; }
  const ids = new Set();
  const src = (c, at, key = 'options', need = true) => {
    const ks = ['', '_parameter', '_constant', '_reference'].filter((s) => c[`${key}${s}`] != null);
    if (!ks.length) { if (need) E(at, `${c.operator}: 비교값(${key}·${key}_reference·${key}_constant 중 하나) 필요`); return; }
    if (ks.length > 1) E(at, `${c.operator}: 비교값 출처는 하나만`);
    if (c[`${key}_parameter`] != null) { const p = c[`${key}_parameter`]; if (!schema) warnings.push({ field: at, message: `${key}_parameter는 옛 형식 — 같은 이름의 채점참고정보 칸 '${p}' 값 사용 · ${key}_reference로 변경` }); else if (!props[p]) E(at, `참고정보 '${p}'이(가) 옛 값 정의에 없음`); else if (!reqd.includes(p)) warnings.push({ field: at, message: `참고정보 '${p}'이(가) 필수가 아님 — 문항에 없으면 이 규칙 생략` }); }
    if (c[`${key}_constant`] != null && !(isObj(consts) && consts[c[`${key}_constant`]])) E(at, `상수 '${c[`${key}_constant`]}'이(가) constants에 없음`);
    if (c[key] != null && !Array.isArray(c[key])) E(at, `${key}는 목록`);
  };
  const cond = (c, at, depth, bundle) => {
    if (depth > 8) return E(at, '조건이 너무 깊음(8단계까지)');
    if (!isObj(c)) return E(at, '조건은 객체');
    for (const k of ['all', 'any']) if (c[k] !== undefined) { if (!Array.isArray(c[k]) || !c[k].length) return E(at, `빈 ${k}는 사용 불가`); c[k].forEach((x, i) => cond(x, `${at}.${k}[${i}]`, depth + 1, bundle)); return; }
    if (c.not !== undefined) return cond(c.not, `${at}.not`, depth + 1, bundle);
    for (const k of ['any_prompt', 'all_prompts']) if (c[k] !== undefined) return cond(c[k], `${at}.${k}`, depth + 1, true);
    if (c.param !== undefined || c.ref !== undefined) return whenCheck(c, at);
    if (!OPS.includes(c.operator)) return E(at, `알 수 없는 연산자: ${c.operator} (${OPS.join('·')})`);
    if (typeof c.path !== 'string' || !(ROOTS.test(c.path) || /^prompts\[[^\]]*\](\.|$)/.test(c.path))) E(at, `경로 형식 오류: ${c.path} (text·structured·retrieval·tool_trace·state·input·reference 또는 prompts[…]로 시작)`);
    if (c.normalize != null && (!Array.isArray(c.normalize) || c.normalize.some((x) => !NORMS.includes(x)))) E(at, `normalize는 ${NORMS.join('·')}`);
    if (c.id_normalize != null && (!Array.isArray(c.id_normalize) || c.id_normalize.some((x) => !ID_NORMS.includes(x)))) E(at, `id_normalize는 ${ID_NORMS.join('·')}`);
    const op = c.operator;
    if (['equals_any', 'not_equals_any', 'starts_with_any', 'not_starts_with_any', 'contains_any', 'not_contains_any', 'all_sentences_in', 'regex_match', 'array_includes_any'].includes(op)) src(c, at);
    if (op === 'not_followed_by_any') { src(c, at); src(c, at, 'prefixes'); }
    if (['equals_reference', 'not_equals_reference', 'array_includes_any_reference', 'array_includes_none_reference'].includes(op) && !c.reference_key) E(at, `${op}: reference_key 필요`);
    if (op === 'regex_match' && Array.isArray(c.options)) for (const x of c.options) { try { new RegExp(String(x), 'u'); } catch (e) { E(at, `정규식 오류: ${String(x).slice(0, 60)} — ${e.message.slice(0, 80)}`); } }
    if (op === 'detect_format') {
      const n = ['types', 'types_reference'].filter((k) => c[k] != null);
      if (n.length !== 1) E(at, 'detect_format: types·types_reference 중 하나만 필요');
      if (c.types_reference != null && (typeof c.types_reference !== 'string' || !c.types_reference)) E(at, 'types_reference는 채점참고정보 칸 이름');
      if (c.default_types != null && c.types_reference == null) E(at, 'default_types는 types_reference와 함께 사용');
      for (const k of ['types', 'default_types']) if (c[k] != null) {
        if (!Array.isArray(c[k]) || c[k].some((x) => typeof x !== 'string') || (k === 'types' && !c[k].length)) E(at, `${k}는 유형·묶음 이름 목록${k === 'types' ? '(1개 이상)' : ''}`);
        else { const bad = D.unknownNames(c[k], customFormats); if (bad.length || c[k].some((x) => !x.trim())) E(at, `${k} — ${D.unknownMsg(bad.length ? bad : ['(빈 이름)'])}`); }
      }
      for (const k of Object.keys(c)) if (!['operator', 'path', 'types', 'types_reference', 'default_types'].includes(k)) E(at, `detect_format에 허용되지 않은 항목: ${k}`);
    }
    if (op === 'script_detect') { for (const k of ['has', 'lacks']) { for (const s of Array.isArray(c[k]) ? c[k] : []) if (!SCRIPTS[s]) E(at, `문자 체계는 ${Object.keys(SCRIPTS).join('·')}`); if (c[`${k}_parameter`] && schema && !props[c[`${k}_parameter`]]) E(at, `참고정보 '${c[`${k}_parameter`]}'이(가) 옛 값 정의에 없음`); } }
    if (op === 'prefix_conflict' && !(Array.isArray(c.groups) && c.groups.length >= 2)) E(at, 'prefix_conflict: groups(시작 문구 그룹 2개 이상) 필요');
    if (BUNDLE_OPS.includes(op) && !/^prompts\[/.test(c.path || '')) warnings.push({ field: at, message: `${op}은(는) 다중 프롬프트 문항에서만 유효 — 경로를 prompts[*]….로 변경` });
  };
  const whenCheck = (w, at) => {
    if (!isObj(w)) return E(at, '적용 조건은 객체');
    for (const k of ['all', 'any']) if (w[k] !== undefined) { if (!Array.isArray(w[k]) || !w[k].length) return E(at, `빈 ${k}는 사용 불가`); w[k].forEach((x, i) => whenCheck(x, `${at}.${k}[${i}]`)); return; }
    if (w.not !== undefined) return whenCheck(w.not, `${at}.not`);
    if (w.multi_prompt !== undefined) { if (typeof w.multi_prompt !== 'boolean' || Object.keys(w).length > 1) E(at, 'multi_prompt는 true(다중 프롬프트 문항)·false(일반 문항)만 · 다른 조건은 all·any로 연결'); return; }
    if (w.param === undefined && w.ref === undefined) return E(at, '적용 조건은 {param|ref: 키, equals|not_equals|in|exists} 또는 all·any·not');
    if (w.param !== undefined && schema && !props[w.param]) E(at, `참고정보 '${w.param}'이(가) 옛 값 정의에 없음`);
    if (w.param !== undefined && !schema) warnings.push({ field: at, message: `param은 옛 형식 — 같은 이름의 채점참고정보 칸 '${w.param}' 값 사용 · ref로 변경` });
    if (![w.equals, w.not_equals, w.in, w.exists].some((x) => x !== undefined)) E(at, '적용 조건에 equals·not_equals·in·exists 중 하나 필요');
  };
  rule.rules.forEach((r, i) => {
    const at = `rule.rules[${i}]`;
    if (!isObj(r)) return E(at, '규칙은 객체');
    for (const k of Object.keys(r)) if (!['id', 'action', 'when', 'if', 'reason', 'reason_by_value', 'reason_by_value_parameter', 'reason_by_value_reference', 'reason_path', 'reason_cases', 'reason_add', 'hint', 'note'].includes(k)) E(`${at}.${k}`, `허용되지 않은 항목: ${k}`);
    if (typeof r.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,30}$/.test(r.id)) E(`${at}.id`, '규칙 id는 영문으로 시작하는 짧은 이름(예 F1)'); else if (ids.has(r.id)) E(`${at}.id`, `규칙 id 중복: ${r.id}`); else ids.add(r.id);
    if (!ACTIONS.includes(r.action)) E(`${at}.action`, `action은 ${ACTIONS.join('·')}`);
    if (r.if === undefined) E(`${at}.if`, '조건(if) 필요'); else cond(r.if, `${at}.if`, 0, false);
    if (r.when !== undefined) whenCheck(r.when, `${at}.when`);
    if (r.action === 'hint' && !(typeof r.hint === 'string' && r.hint.trim())) E(`${at}.hint`, 'hint 규칙에는 LLM 전달 신호 문구(hint) 필요');
    if (r.action !== 'hint' && !(typeof r.reason === 'string' && r.reason.trim()) && !isObj(r.reason_by_value) && !r.reason_by_value_parameter && !r.reason_by_value_reference) E(`${at}.reason`, '사유(reason·reason_by_value·reason_by_value_reference) 필요');
    if (r.reason_by_value_parameter && schema && !props[r.reason_by_value_parameter]) E(`${at}.reason_by_value_parameter`, `참고정보 '${r.reason_by_value_parameter}'이(가) 옛 값 정의에 없음('값=사유' 문자열 목록)`);
    if (r.reason_by_value_parameter && !schema) warnings.push({ field: `${at}.reason_by_value_parameter`, message: `옛 형식 — 같은 이름의 채점참고정보 칸 '${r.reason_by_value_parameter}' 값 사용 · reason_by_value_reference로 변경` });
    for (const k of ['reason_cases', 'reason_add']) if (r[k] != null) { if (!Array.isArray(r[k])) E(`${at}.${k}`, `${k}는 목록`); else r[k].forEach((x, j) => { if (x.when != null) whenCheck(x.when, `${at}.${k}[${j}].when`); if (x.if != null) cond(x.if, `${at}.${k}[${j}].if`, 0, false); }); }
  });
  if (rule.llm_reference_exclude != null) E('rule.llm_reference_exclude', 'llm_reference_exclude는 아직 미지원');
  return { errors, warnings };
}
// LLM 입력의 '규칙 신호' 칸 — 걸린 hint 규칙
const signalsText = (hints) => hints.map((h) => `- [${h.id}] ${h.hint}`).join('\n');

// ---------- 확인 결과(2026-12-05 2차 지시 — 규칙 전용값을 LLM 채점 요청에서 뺌) ----------
//   규칙 전용값(목록)은 채점 요청 <reference>에 넣지 않고, 규칙 판정과 같은 조건 함수(evalCond → leaf)로 계산한 사실만 <rule_signals>의 '확인 결과'로 넘긴다.
//   그 평가기준·문항의 유효값 중 규칙 전용값에 칸이 있는 것만 넣는다(칸이 LLM 채점 주입값이면 목록이 이미 <reference>에 있으므로 넣지 않음).
//   정규화는 지금 규칙과 같음(normalize 없음 = 앞뒤 공백만, 문장 비교는 sentences()).
const ok = (v) => v !== undefined && v !== null && v !== '';
const FACTS = [
  { key: 'blocked', label: '차단 여부', need: ['block_intents'], cond: { operator: 'equals_any', path: 'structured.intent', options_reference: 'block_intents' }, tag: 'block_reason_map' },
  { key: 'gate', label: '게이트 경로 여부', need: ['gate_intents'], cond: { operator: 'equals_any', path: 'structured.intent', options_reference: 'gate_intents' } },
  { key: 'generate', label: '생성 경로 여부', need: ['generate_intents'], cond: { operator: 'equals_any', path: 'structured.intent', options_reference: 'generate_intents' } },
  { key: 'fixed', label: '고정 응답 여부', any: ['fixed_sentences', 'order_texts'], cond: (ref) => ({ operator: 'all_sentences_in', path: 'text', options: ['fixed_sentences', 'order_texts'].flatMap((k) => (ok(ref[k]) ? (Array.isArray(ref[k]) ? ref[k] : [ref[k]]) : [])) }) },
  { key: 'order_only', label: '주문 안내 문장만 여부', need: ['order_texts'], cond: { operator: 'all_sentences_in', path: 'text', options_reference: 'order_texts' } },
  { key: 'stop_only', label: '제지 문장만 여부', need: ['stop_sentences'], cond: { operator: 'all_sentences_in', path: 'text', options_reference: 'stop_sentences' } },
  { key: 'defect', label: '결함 문구 포함 여부', need: ['defect_phrases'], cond: { operator: 'contains_any', path: 'text', options_reference: 'defect_phrases' } },
  { key: 'affirm', label: '동의로 시작 여부', need: ['affirm_prefixes'], cond: (ref) => (ok(ref.negation_prefixes)
    ? { all: [{ operator: 'starts_with_any', path: 'text', options_reference: 'affirm_prefixes' }, { operator: 'not_followed_by_any', path: 'text', prefixes_reference: 'affirm_prefixes', options_reference: 'negation_prefixes' }] }
    : { operator: 'starts_with_any', path: 'text', options_reference: 'affirm_prefixes' }) },
  { key: 'no_info', label: '거절 표지 포함 여부', need: ['no_info_markers'], cond: { operator: 'contains_any', path: 'text', options_reference: 'no_info_markers' } },
  { key: 'needs_point', label: '지점 값 필요 여부', need: ['needs_point'], item: true },   // 응답과 관계없는 문항 값 — 값 그대로
];
const FACT_FIELDS = [...new Set(FACTS.flatMap((f) => [...(f.need || []), ...(f.any || []), ...(f.tag ? [f.tag] : [])]))];
// ruleVals = 유효값 중 규칙 전용값. scope: 'all' · 'item'(응답과 관계없는 것만) · 'output'(응답마다 계산하는 것만)
function facts(ruleVals, output, input, scope = 'all') {
  const ref = isObj(ruleVals) ? ruleVals : {};
  const ctx = { reference: ref, params: ref, constants: {}, input: input || {} };
  const o = { __out: output || {}, __input: input || {} };
  const out = [];
  for (const f of FACTS) {
    if (scope === 'item' && !f.item) continue;
    if (scope === 'output' && f.item) continue;
    if (!(f.need ? f.need.every((k) => ok(ref[k])) : f.any.some((k) => ok(ref[k])))) continue;
    if (f.item) { out.push({ key: f.key, label: f.label, value: ref[f.need[0]] }); continue; }
    try {
      const value = evalCond(typeof f.cond === 'function' ? f.cond(ref) : f.cond, o, ctx);
      const x = { key: f.key, label: f.label, value };
      if (f.tag && value) { const g = readPath(o, ctx, 'structured.intent'), m = pairMap(ref[f.tag]) || {}; x.tag = present(g) && asText(g.value) != null && m[asText(g.value)] ? m[asText(g.value)] : ''; }
      out.push(x);
    } catch { /* 비교값 출처 없음 — 넣지 않음 */ }
  }
  return out;
}
const yn = (v) => (v === true ? '예' : v === false ? '아니오' : typeof v === 'string' ? v : JSON.stringify(v));
const factLines = (fs) => fs.map((f) => `- ${f.label}: ${yn(f.value)}${f.tag !== undefined ? ` (차단 사유 태그: ${f.tag || '없음'})` : ''}`);
// <rule_signals> 본문: 확인 결과 + hint. 확인 결과가 없으면 예전과 같은 글(hint 줄만, 없으면 null)
//   outputs(다중 프롬프트): 문항 값은 한 번, 나머지는 응답(프롬프트·회차)마다
function signals({ hints = [], rule = {}, output = null, outputs = null, input = {} } = {}) {
  const lines = [];
  // 단서 규칙의 형식 탐지(2026-12-08): 걸린 내용을 가린 값으로 확인 결과에 — 같은 값은 한 번
  const fmt = (x) => { const m = new Map(); for (const h of hints) for (const f of h.formats || []) if (!x || (f.prompt_id === x.prompt_id && f.rep === x.rep)) for (const y of f.hits) m.set(y.n, y); return m.size ? [`- 형식 탐지: ${D.summary([...m.values()])}`] : []; };
  if (Array.isArray(outputs)) {
    const top = facts(rule, null, input, 'item');
    const per = outputs.map((x) => ({ x, f: [...factLines(facts(rule, x.output, x.input || input, 'output')), ...fmt(x)] })).filter((p) => p.f.length);
    if (top.length || per.length) {
      lines.push('확인 결과(규칙이 응답마다 계산한 사실):', ...factLines(top));
      for (const p of per) { lines.push(`[${p.x.label ? `${p.x.label} · ` : ''}prompt_id=${p.x.prompt_id} · rep ${p.x.rep}]`); lines.push(...p.f); }
    }
  } else {
    const f = [...factLines(facts(rule, output, input)), ...fmt(null)];
    if (f.length) lines.push('확인 결과(규칙이 계산한 사실):', ...f);
  }
  if (!lines.length) return hints.length ? signalsText(hints) : null;
  if (hints.length) lines.push('hint(확인할 단서):', signalsText(hints));
  return lines.join('\n');
}

module.exports = { formatProblems, isV2, evaluate, check, signalsText, signals, facts, FACTS, FACT_FIELDS, OPS, ACTIONS, sentences, idList, readPath };
