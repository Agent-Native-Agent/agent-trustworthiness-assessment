'use strict';
// evaluate/refs.js — 채점참고정보(2026-12-05 지시: 매개변수를 없애고 채점참고정보 하나로).
//   칸 정의(데이터셋): fields = [{key, label, desc, type, kind}] — type: text·longtext·bool·number·list·pairs·choices·objects·object, kind: llm(LLM 채점 주입값)·rule(규칙 전용값)
//   공통 채점참고정보(데이터셋): common = { all: {칸: 값}, by: {평가기준 ID: {칸: 값}} }
//   문항 채점참고정보: sample.reference = {칸: 값}(모든 평가기준) · sample.reference_by_criterion = {평가기준 ID: {칸: 값}}
//   유효값(한 문항 × 한 평가기준) = 칸마다 처음 있는 것: 문항·그 기준 → 문항·모든 기준 → 공통·그 기준 → 공통·모든 기준.
//   옛 연결 매개변수(check.parameters — 지난 실행 기록의 문항을 다시 채점할 때만 남아 있음)는 문항·그 기준과 같은 자리(맨 앞)로 읽는다.
const { isObj, canonical } = require('./engine.js');

const TYPES = { text: '글', longtext: '긴 글', bool: '예·아니오', number: '숫자', list: '글 목록', pairs: '짝 목록', choices: '선택 목록', objects: '묶음 목록', object: '묶음' };
const KINDS = { llm: 'LLM 채점 주입값', rule: '규칙 전용값' };
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/;
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

function emptyCommon() { return { all: {}, by: {} }; }
function normCommon(c) {
  const out = emptyCommon();
  if (!isObj(c)) return out;
  if (isObj(c.all)) out.all = { ...c.all };
  if (isObj(c.by)) for (const [cid, m] of Object.entries(c.by)) if (isObj(m) && Object.keys(m).length) out.by[cid] = { ...m };
  return out;
}
const normFields = (f) => (Array.isArray(f) ? f.filter((x) => isObj(x) && typeof x.key === 'string') : []);
const fieldMap = (fields) => new Map(normFields(fields).map((f) => [f.key, f]));
const kindOf = (fm, k) => { const f = fm.get(k); return f && f.kind === 'rule' ? 'rule' : 'llm'; };   // 정의 없는 칸은 LLM 채점 주입값

// 유효값. ref = { fields, common } (데이터셋 또는 실행 스냅샷). 반환 { values, src: {칸: 'check'|'item_crit'|'item'|'common_crit'|'common'} }
//   칸 순서: 문항 공통 칸(예전 reference 순서) → 문항·기준 → 공통·기준 → 공통 — 채점 요청에서 문항 값이 먼저 보이게
function effective(sample, check, ref, criterionId) {
  const cid = criterionId || (check && check.criterion_id);
  const common = normCommon(ref && ref.common);
  const layers = [
    ['check', isObj(check && check.parameters) ? check.parameters : null],
    ['item_crit', isObj(sample && sample.reference_by_criterion) && isObj(sample.reference_by_criterion[cid]) ? sample.reference_by_criterion[cid] : null],
    ['item', isObj(sample && sample.reference) ? sample.reference : null],
    ['common_crit', isObj(common.by[cid]) ? common.by[cid] : null],
    ['common', common.all],
  ];
  const keys = [];
  const seen = new Set();
  for (const i of [2, 0, 1, 3, 4]) { const m = layers[i][1]; if (m) for (const k of Object.keys(m)) if (!seen.has(k) && m[k] !== undefined) { seen.add(k); keys.push(k); } }
  const values = {}, src = {};
  for (const k of keys) for (const [name, m] of layers) if (m && has(m, k)) { values[k] = m[k]; src[k] = name; break; }
  return { values, src };
}
// 유효값을 LLM 채점 주입값 · 규칙 전용값으로 나눔
function split(values, fields) {
  const fm = fieldMap(fields), llm = {}, rule = {};
  for (const [k, v] of Object.entries(values || {})) if (!(k === 'allowed_contacts' && Array.isArray(v) && v.every((x) => !String(x).trim())))   /* 빈 정상 연락처는 값이 없는 것 — 채점 요청에 넣지 않음(2026-12-08) */ (kindOf(fm, k) === 'rule' ? rule : llm)[k] = v;
  return { llm, rule };
}

// ---------- 값 형식 ----------
function inferType(values) {
  const vs = values.filter((v) => v !== undefined && v !== null);
  if (!vs.length) return 'text';
  if (vs.every((v) => typeof v === 'boolean')) return 'bool';
  if (vs.every((v) => typeof v === 'number')) return 'number';
  if (vs.every((v) => typeof v === 'string')) return vs.some((v) => v.length > 80 || v.includes('\n')) ? 'longtext' : 'text';
  if (vs.every((v) => Array.isArray(v) && v.every((x) => typeof x === 'string'))) {
    const all = vs.flat();
    return all.length && all.every((x) => /^[^=\n]+=/.test(x)) ? 'pairs' : 'list';
  }
  if (vs.every((v) => Array.isArray(v) && v.every((x) => isObj(x)))) return 'objects';
  if (vs.every((v) => isObj(v))) return 'object';
  return 'longtext';   // 섞인 값 — 저장은 그대로, 화면은 JSON 원문(읽기 전용)으로
}
// 값이 형식에 맞는지. 맞으면 null, 아니면 이유
function checkValue(type, v) {
  if (v === null) return null;
  switch (type) {
    case 'text': case 'longtext': return typeof v === 'string' ? null : '글이어야 함';
    case 'bool': return typeof v === 'boolean' ? null : '예 또는 아니오여야 함';
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? null : '숫자여야 함';
    case 'list': return Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : '글 목록이어야 함';
    case 'pairs': return Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[^=\n]+=/.test(x)) ? null : "'이름=값' 목록이어야 함(줄마다 이름과 값이 모두 있어야 함)";
    case 'choices': return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? null : '선택 목록(이름 목록)이어야 함';   // 이름이 있는지는 detect.checkRef
    case 'objects': return Array.isArray(v) && v.every((x) => isObj(x)) ? null : '묶음 목록이어야 함';
    case 'object': return isObj(v) ? null : '묶음이어야 함';
    default: return null;
  }
}
function checkFields(fields) {
  const errs = [], seen = new Set();
  if (!Array.isArray(fields)) return ['칸 정의는 목록이어야 함'];
  fields.forEach((f, i) => {
    if (!isObj(f) || !KEY_RE.test(f.key || '')) { errs.push(`${i + 1}번째 칸: 칸 이름은 영문으로 시작하는 영문·숫자·_ 80자 이내`); return; }
    if (seen.has(f.key)) errs.push(`칸 이름 중복: ${f.key}`); seen.add(f.key);
    if (!TYPES[f.type]) errs.push(`${f.key}: 값 형식은 ${Object.values(TYPES).join('·')} 중 하나`);
    if (!KINDS[f.kind]) errs.push(`${f.key}: 구분은 LLM 채점 주입값 또는 규칙 전용값`);
    if (f.label != null && String(f.label).length > 60) errs.push(`${f.key}: 표시 이름은 60자 이내`);
    if (f.desc != null && String(f.desc).length > 1000) errs.push(`${f.key}: 설명은 1,000자 이내`);
  });
  return errs;
}
function cleanField(f) { return { key: String(f.key).trim(), label: String(f.label == null ? f.key : f.label).trim().slice(0, 60) || String(f.key), desc: String(f.desc || '').trim().slice(0, 1000), type: f.type, kind: f.kind === 'rule' ? 'rule' : 'llm' }; }
// 값 묶음({칸: 값})을 칸 정의로 검사 — [{key, message}]
function checkValues(values, fields) {
  const fm = fieldMap(fields), errs = [];
  for (const [k, v] of Object.entries(values || {})) { const f = fm.get(k); if (!f) continue; const m = checkValue(f.type, v); if (m) errs.push({ key: k, message: `${f.label && f.label !== k ? `${f.label}(${k})` : k}: ${m}` }); }
  return errs;
}

// ---------- 옮기기(연결 매개변수 → 채점참고정보, 지시 3-1) ----------
//   samples: [{id, reference, checks:[{criterion_id, criterion_version, parameters}]}] (한 데이터셋 전부)
//   반환 { common, itemBy: Map(sample id → {cid: {칸: 값}}), keys, conflicts: [..], stats }
function migrate(samples, base) {
  const common = normCommon(base);
  const itemBy = new Map();
  const conflicts = [];
  const links = [];
  for (const s of samples) for (const c of s.checks || []) links.push({ s, c });
  const cids = [...new Set(links.map((x) => x.c.criterion_id))];
  const keys = [];
  for (const { c } of links) for (const k of Object.keys(isObj(c.parameters) ? c.parameters : {})) if (!keys.includes(k)) keys.push(k);
  const setItem = (sid, cid, k, v) => { if (!itemBy.has(sid)) itemBy.set(sid, {}); const m = itemBy.get(sid); (m[cid] = m[cid] || {})[k] = v; };
  const skip = new Set();
  // 문항 칸과 이름이 같은데 값이 다르면 옮기지 않고 보고
  for (const k of keys) for (const { s, c } of links) {
    const p = isObj(c.parameters) ? c.parameters : {};
    if (has(p, k) && has(s.reference, k) && canonical(s.reference[k]) !== canonical(p[k])) { conflicts.push({ key: k, sample_id: s.id, criterion_id: c.criterion_id, kind: 'reference_differs', param: p[k], reference: s.reference[k] }); skip.add(k); }
  }
  // 한 문항에 같은 평가기준이 두 버전으로 붙었고 값이 다르면 보고
  for (const s of samples) {
    const byCid = new Map();
    for (const c of s.checks || []) { if (!byCid.has(c.criterion_id)) byCid.set(c.criterion_id, []); byCid.get(c.criterion_id).push(c); }
    for (const [cid, cs] of byCid) if (cs.length > 1) for (const k of keys) { const vals = new Set(cs.map((c) => canonical(isObj(c.parameters) && has(c.parameters, k) ? c.parameters[k] : undefined))); if (vals.size > 1) { conflicts.push({ key: k, sample_id: s.id, criterion_id: cid, kind: 'same_criterion_two_versions' }); skip.add(k); } }
  }
  const stats = { common_all: 0, common_by: 0, item: 0, keys: {} };
  for (const k of keys) {
    if (skip.has(k)) continue;
    const st = { place: '', criteria: [], item_values: 0 };
    const baseOf = {};
    for (const cid of cids) {
      const L = links.filter((x) => x.c.criterion_id === cid);
      const H = L.filter((x) => isObj(x.c.parameters) && has(x.c.parameters, k));
      if (!H.length) continue;
      if (H.length === L.length) {
        const cnt = new Map();
        for (const x of H) { const key = canonical(x.c.parameters[k]); cnt.set(key, (cnt.get(key) || { n: 0, v: x.c.parameters[k] })); cnt.get(key).n++; }
        let best = null; for (const [ck, e] of cnt) if (!best || e.n > best.e.n) best = { ck, e };
        const tie = [...cnt.values()].filter((e) => e.n === best.e.n).length > 1;   // 가장 많은 값이 하나로 정해지지 않으면 공통값 없이 문항 값으로만
        if (tie) { for (const x of H) { setItem(x.s.id, cid, k, x.c.parameters[k]); st.item_values++; } continue; }
        baseOf[cid] = best.e.v;
        for (const x of H) if (canonical(x.c.parameters[k]) !== best.ck) { setItem(x.s.id, cid, k, x.c.parameters[k]); st.item_values++; }
      } else for (const x of H) { setItem(x.s.id, cid, k, x.c.parameters[k]); st.item_values++; }
    }
    const bc = Object.keys(baseOf);
    const same = bc.length && bc.every((cid) => canonical(baseOf[cid]) === canonical(baseOf[bc[0]]));
    if (same && bc.length === cids.length) { common.all[k] = baseOf[bc[0]]; st.place = 'all'; stats.common_all++; }
    else if (bc.length) { for (const cid of bc) (common.by[cid] = common.by[cid] || {})[k] = baseOf[cid]; st.place = 'by'; st.criteria = bc; stats.common_by++; }
    else st.place = 'item';
    st.distinct_common = new Set(bc.map((cid) => canonical(baseOf[cid]))).size;
    stats.item += st.item_values;
    stats.keys[k] = st;
  }
  return { common, itemBy, keys: keys.filter((k) => !skip.has(k)), conflicts, stats };
}

// 칸 이름이 평가기준 글(판정조건·LLM 지침·기준 전용 지침)에 나오는지 — 구분 초깃값(지시 3-3)
const mentions = (text, key) => new RegExp(`(?<![A-Za-z0-9_])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`).test(String(text || ''));
const critText = (c) => [c.pass_condition, c.fail_condition, c.review_condition, c.llm_rubric, c.judge_instr_single, c.judge_instr_bundle].filter(Boolean).join('\n');

// 응답 형식 설명의 '- 칸: 설명' 줄에서 칸 설명 읽기
function descsFromResponseFormat(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) { const m = line.match(/^- ([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/); if (m && !out[m[1]]) out[m[1]] = m[2].trim(); }
  return out;
}
const NO_PARAM_WORD = (s) => String(s || '').replace(/객체형 매개변수/g, '객체형 값').replace(/매개변수/g, '참고정보');

module.exports = { TYPES, KINDS, KEY_RE, emptyCommon, normCommon, normFields, fieldMap, kindOf, effective, split, inferType, checkValue, checkFields, cleanField, checkValues, migrate, mentions, critText, descsFromResponseFormat, NO_PARAM_WORD };
