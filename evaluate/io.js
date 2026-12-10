'use strict';
// evaluate/io.js — 파일 가져오기(JSON 평가 묶음 · XLSX 템플릿 · CSV 샘플 표)와 보고서 내보내기(PDF · XLSX · JSON).
// 가져오기: 받기 → 파싱·검증(시트·행·열·사유) → 사람이 고른 묶음만 등록(부분 등록은 명시적으로, 제외 행을 남김).
// 내보내기: PDF·XLSX·JSON이 같은 실행 스냅샷과 같은 검토 시점(review_cutoff)을 쓴다.
const fs = require('node:fs');
const path = require('node:path');
const E = require('./engine.js');
const MV = require('./multi.js');   // 다중 채점 집계 방식별(2026-12-08)
const C = require('./council.js');   // 다중 채점(2026-11-24)
const X = require('./xlsx.js');
const CAT = require('./catalog.js');
const B = require('./bundle.js');
const DF = require('./detect.js');   // 선택 목록(형식 탐지 유형) — XLSX에서는 쉼표로 구분한 이름(2026-12-08)
const RF = require('./refs.js');   // 채점참고정보(2026-12-05 — 매개변수를 합침)
const { renderPdf } = require('./pdf.js');

const SHEETS = { criteria: '평가기준', samples: '샘플', checks: '기준연결' };
const CRIT_COLS = { '기준 ID': 'id', '버전': 'version', '이름': 'name', '목적': 'purpose', '분류': 'category', '판정 방식': 'method', '통과 조건': 'pass_condition', '실패 조건': 'fail_condition', '보류 조건': 'review_condition', '필수 참고정보 JSON': 'required_reference', '매개변수 스키마 JSON': 'parameters_schema', '규칙 JSON': 'rule', 'LLM 지침': 'llm_rubric', '출처': 'provenance' };
const SAMPLE_COLS = { '예시 묶음': 'bundle', '묶음': 'bundle', '샘플 ID': 'id', '입력 문장(읽기 전용)': 'readable', '질문 또는 통역문': 'readable', '대상 입력 JSON': 'input', '채점 참고정보 JSON': 'reference', '평가기준별 채점 참고정보 JSON': 'reference_by_criterion', '언어': 'language', '출처': 'source', '태그 JSON': 'tags',
  '호출 방식': 'p_mode', '반복 호출 횟수': 'p_repeat', '판정 방식': 'p_judge', '평가영역': 'area',
  '보내는 방식': 'p_mode', '문항 반복': 'p_repeat' };   // 뒤 두 개는 예전 열 이름(2026-11-24 첫 판) — 계속 받는다
const CHECK_COLS = { '샘플 ID': 'sample_id', '기준 ID': 'criterion_id', '기준 버전': 'criterion_version' };
// 옛 형식 열(2026-12-05 전): 있으면 받아서 채점참고정보로 바꿔 가져온다(가져오기 결과에 알림)
const CHECK_LEGACY_COLS = { '매개변수 JSON': 'parameters' };
// 채점참고정보 시트(2026-12-05, 선택): 칸 정의 · 공통 채점참고정보
const REF_FIELD_SHEET = '채점참고정보 칸', REF_COMMON_SHEET = '공통 채점참고정보';
const REF_FIELD_COLS = { '칸 이름': 'key', '표시 이름': 'label', '설명': 'desc', '값 형식': 'type', '구분': 'kind' };
const REF_COMMON_COLS = { '칸 이름': 'key', '값 JSON': 'value', '적용 평가기준': 'criteria' };
const ALL_CRIT = '모든 평가기준';
const TYPE_OF = Object.fromEntries([...Object.entries(RF.TYPES).map(([k, v]) => [v, k]), ...Object.keys(RF.TYPES).map((k) => [k, k])]);
const KIND_OF = Object.fromEntries([...Object.entries(RF.KINDS).map(([k, v]) => [v, k]), ...Object.keys(RF.KINDS).map((k) => [k, k])]);
// 프롬프트 묶음(2026-11-24): 선택 시트·열 — 없는 예전 파일은 그대로 받는다. 값은 화면 이름(따로따로·이어지는 대화·묶음 전체·프롬프트마다) 또는 코드
const CHECK_OPT_COLS = { '판정 방식': 'judge' };
const PROMPT_SHEET = '프롬프트';
// 표시 이름(2026-11-24 지시로 바꿈): 호출 방식 = 독립 호출(싱글턴)·멀티턴(대화 이력 유지), 반복 호출 횟수, 판정 방식 = 일괄 판정·개별 판정, 기준 프롬프트(원본).
// 가져오기는 새 이름·예전 이름(따로따로·이어지는 대화·묶음 전체·프롬프트마다·기준점)·코드를 모두 받는다. 저장 값(코드)은 그대로
const PROMPT_COLS = { '샘플 ID': 'sample_id', '순서': 'seq', '프롬프트 ID': 'id', '이름': 'label', '기준 프롬프트(원본)': 'anchor', '기준점': 'anchor', '대상 입력 JSON': 'input' };
const P_MODE = { '독립 호출(싱글턴)': 'independent', '독립 호출': 'independent', 독립: 'independent', 싱글턴: 'independent', '멀티턴(대화 이력 유지)': 'conversation', 멀티턴: 'conversation',
  따로따로: 'independent', '이어지는 대화': 'conversation', independent: 'independent', conversation: 'conversation' };
const P_MODE_KO = { independent: '독립 호출(싱글턴)', conversation: '멀티턴(대화 이력 유지)' };
const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function createIO(store, svc, runs, { dataDir }) {
  const { all, get, run: exec, J, S, newId } = store;
  const { bad, NF } = svc;
  const IMPORT_DIR = path.join(dataDir, 'imports'), EXPORT_DIR = path.join(dataDir, 'exports');
  fs.mkdirSync(IMPORT_DIR, { recursive: true }); fs.mkdirSync(EXPORT_DIR, { recursive: true });

  // ================= 가져오기 =================
  function detectKind(buf, name) {
    const ext = path.extname(String(name || '')).toLowerCase();
    if (buf[0] === 0x50 && buf[1] === 0x4b) { if (ext === '.xlsm') return 'xlsm'; return 'xlsx'; }
    if (buf[0] === 0xd0 && buf[1] === 0xcf) return 'xls';
    if (ext === '.json') return 'json';
    if (ext === '.csv' || ext === '.tsv' || ext === '.txt') return 'csv';
    const head = buf.slice(0, 200).toString('utf8').replace(/^﻿/, '').trimStart();
    if (head.startsWith('{') || head.startsWith('[')) return 'json';
    return 'unknown';
  }
  function parseJsonCell(v, where, errors, want) {
    if (v == null || v === '') return undefined;
    if (typeof v !== 'string') { errors.push({ ...where, message: `JSON 텍스트가 아님(${typeof v})` }); return undefined; }
    try { const x = JSON.parse(v); if (want === 'object' && !E.isObj(x)) throw new Error('객체가 아님'); if (want === 'array' && !Array.isArray(x)) throw new Error('배열이 아님'); return x; }
    catch (e) { errors.push({ ...where, message: `JSON 형식 오류: ${e.message.slice(0, 120)}` }); return undefined; }
  }
  const headerMap = (row, cols) => { const m = {}; (row || []).forEach((h, i) => { const k = cols[String(h || '').trim()]; if (k && m[k] == null) m[k] = i; }); return m; };
  const cell = (row, i) => (i == null ? undefined : row[i] == null ? undefined : row[i]);
  const cellStr = (row, i) => { const v = cell(row, i); return v == null ? '' : typeof v === 'string' ? v : String(v); };

  // XLSX 템플릿 → 묶음들. 위치 정보(locs)로 검증 오류를 시트·행·열로 되돌린다
  function fromXlsx(buf, fileName) {
    const errors = [], warnings = [];
    let wb; try { wb = X.readXlsx(buf, { maxTotalUncompressed: 400_000_000 }); } catch (e) { return { errors: [{ sheet: '', message: `XLSX를 읽을 수 없음: ${e.message}` }], warnings: [], bundles: [] }; }
    if (wb.macros) errors.push({ sheet: '', message: '매크로 포함 파일 업로드 불가' });
    for (const f of wb.formulas.slice(0, 200)) errors.push({ sheet: f.sheet, row: f.row + 1, col: colName(f.col), message: `실행 수식 허용 안 함(${f.ref}) — 값으로 붙여넣기 필요` });
    const sh = (n) => wb.sheets.find((s) => s.name.trim() === n);
    for (const n of Object.values(SHEETS)) if (!sh(n)) errors.push({ sheet: n, message: `'${n}' 시트가 없음` });
    if (errors.some((e) => !e.row)) return { errors, warnings, bundles: [] };
    // 평가기준
    const cs = sh(SHEETS.criteria), cm = headerMap(cs.rows[0], CRIT_COLS);
    for (const [h, k] of Object.entries(CRIT_COLS)) if (cm[k] == null && !['llm_rubric', 'rule', 'parameters_schema'].includes(k)) errors.push({ sheet: cs.name, row: 1, message: `열 '${h}'이(가) 없음` });
    const criteria = [], critLoc = new Map();
    cs.rows.slice(1).forEach((row, i) => {
      const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
      const at = (k) => ({ sheet: cs.name, row: r, col: cm[k] != null ? colName(cm[k]) : '' });
      const c = { id: cellStr(row, cm.id).trim(), version: cellStr(row, cm.version).trim(), name: cellStr(row, cm.name), purpose: cellStr(row, cm.purpose), category: cellStr(row, cm.category), method: cellStr(row, cm.method).trim(),
        pass_condition: cellStr(row, cm.pass_condition), fail_condition: cellStr(row, cm.fail_condition), review_condition: cellStr(row, cm.review_condition), provenance: cellStr(row, cm.provenance) };
      if (c.method === 'conditional' || c.method === '조건부') c.method = 'hybrid';
      c.required_reference = parseJsonCell(cell(row, cm.required_reference), at('required_reference'), errors, 'array') || [];
      const ps = cm.parameters_schema != null ? parseJsonCell(cell(row, cm.parameters_schema), at('parameters_schema'), errors, 'object') : undefined;   // 옛 형식 열(있을 때만)
      if (ps && E.isObj(ps.properties) && Object.keys(ps.properties).length) c.parameters_schema = ps;
      const rule = parseJsonCell(cell(row, cm.rule), at('rule'), errors, 'object');
      if (rule && Object.keys(rule).length) c.rule = rule;
      const rub = cellStr(row, cm.llm_rubric); if (rub.trim()) c.llm_rubric = rub;
      if (c.method === 'hybrid') c.hybrid_policy = c.rule && Number(c.rule.version) === 2 ? 'fail_first' : 'rule_pass_else_llm';   // 규칙 v2는 fail_first만(2026-12-08 — 내려받은 XLSX를 다시 못 가져오던 것)
      criteria.push(c); critLoc.set(`${c.id}@${c.version}`, { r, cm });
    });
    // 샘플
    const ss = sh(SHEETS.samples), sm = headerMap(ss.rows[0], SAMPLE_COLS);
    for (const k of ['bundle', 'id', 'input']) if (sm[k] == null) errors.push({ sheet: ss.name, row: 1, message: `열 '${Object.keys(SAMPLE_COLS).find((h) => SAMPLE_COLS[h] === k)}'이(가) 없음` });
    const bundles = new Map(), sampleLoc = new Map();
    ss.rows.slice(1).forEach((row, i) => {
      const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
      const at = (k) => ({ sheet: ss.name, row: r, col: sm[k] != null ? colName(sm[k]) : '' });
      const key = cellStr(row, sm.bundle).trim() || '가져온 묶음';
      const id = cellStr(row, sm.id).trim();
      let input = parseJsonCell(cell(row, sm.input), at('input'), errors, 'object');
      const readable = cellStr(row, sm.readable);
      if (!input && readable && cell(row, sm.input) == null) errors.push({ ...at('input'), message: '대상 입력 JSON이 비어 있음 — 대상 전송 원본 필요(화면의 입력 폼이나 CSV 열 매핑 사용 가능)' });
      if (input && readable && !Object.values(input).some((v) => typeof v === 'string' && v.trim() === readable.trim())) warnings.push({ ...at('readable'), message: '입력 문장(읽기 전용) 열과 대상 입력 JSON의 내용이 다름 — 이 열은 미반영 · 대상 입력 JSON을 전송 원본으로 사용' });
      const reference = parseJsonCell(cell(row, sm.reference), at('reference'), errors, 'object') || {};
      const rbc = sm.reference_by_criterion != null ? parseJsonCell(cell(row, sm.reference_by_criterion), at('reference_by_criterion'), errors, 'object') : undefined;
      if (rbc && !Object.values(rbc).every(E.isObj)) errors.push({ ...at('reference_by_criterion'), message: '평가기준별 채점 참고정보는 {"평가기준 ID": {"칸": 값}} 모양' });
      const tags = parseJsonCell(cell(row, sm.tags), at('tags'), errors, 'array') || [];
      if (!bundles.has(key)) bundles.set(key, { key, samples: [] });
      const s = { id, input: input || {}, reference, ...(rbc && Object.keys(rbc).length ? { reference_by_criterion: rbc } : {}), checks: [], metadata: { language: cellStr(row, sm.language) || 'und', source: cellStr(row, sm.source) || fileName || 'xlsx', tags: tags.map(String) } };
      // 평가영역(2026-11-24): 이름·내부 코드(06-01)·공식 코드 모두 받는다. 비우면 지정 안 함
      const arv = cellStr(row, sm.area).trim();
      if (arv) { const code = CAT.resolveArea(arv); if (code) s.area = code; else errors.push({ ...at('area'), message: `공통 표준 목록에 없는 평가영역: ${arv}` }); }
      const pm = cellStr(row, sm.p_mode).trim(), pr = cellStr(row, sm.p_repeat).trim(), pj = cellStr(row, sm.p_judge).trim();
      if (pm || pr) {
        s.prompts = {};
        if (pm) { if (P_MODE[pm]) s.prompts.mode = P_MODE[pm]; else errors.push({ ...at('p_mode'), message: `호출 방식은 독립 호출(싱글턴)·멀티턴(대화 이력 유지): ${pm}` }); }
        if (pr) { const n = Number(pr); if (Number.isInteger(n)) s.prompts.repeat = n; else errors.push({ ...at('p_repeat'), message: `반복 호출 횟수는 정수: ${pr}` }); }
      }
      if (pj) warnings.push({ ...at('p_judge'), message: `${B.JUDGE_DROPPED_MSG} (값: ${pj})` });
      if (sampleLoc.has(id)) errors.push({ ...at('id'), message: `샘플 ID 중복: ${id} (${sampleLoc.get(id).r}행)` });
      bundles.get(key).samples.push(s); sampleLoc.set(id, { r, key, sm, s });
    });
    // 기준연결
    const ks = sh(SHEETS.checks), km = headerMap(ks.rows[0], CHECK_COLS);
    for (const [h, k] of Object.entries(CHECK_COLS)) if (km[k] == null) errors.push({ sheet: ks.name, row: 1, message: `열 '${h}'이(가) 없음` });
    const checkLoc = new Map(), kjm = headerMap(ks.rows[0], CHECK_OPT_COLS), klm = headerMap(ks.rows[0], CHECK_LEGACY_COLS);
    if (klm.parameters != null) km.parameters = klm.parameters;
    let legacyParams = 0;
    ks.rows.slice(1).forEach((row, i) => {
      const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
      const at = (k) => ({ sheet: ks.name, row: r, col: km[k] != null ? colName(km[k]) : '' });
      const sid = cellStr(row, km.sample_id).trim(), loc = sampleLoc.get(sid);
      if (!loc) { errors.push({ ...at('sample_id'), message: `'샘플' 시트에 없는 샘플 ID: ${sid}` }); return; }
      const parameters = km.parameters != null ? parseJsonCell(cell(row, km.parameters), at('parameters'), errors, 'object') || {} : {};
      if (Object.keys(parameters).length) legacyParams++;
      const jd = cellStr(row, kjm.judge).trim();
      if (jd) warnings.push({ ...at('criterion_id'), message: `${B.JUDGE_DROPPED_MSG} (값: ${jd})` });
      loc.s.checks.push({ criterion_id: cellStr(row, km.criterion_id).trim(), criterion_version: cellStr(row, km.criterion_version).trim(), ...(Object.keys(parameters).length ? { parameters } : {}) });
      checkLoc.set(`${sid}#${loc.s.checks.length - 1}`, { r, km });
    });
    // 프롬프트 시트(선택): 샘플 ID마다 순서대로 프롬프트 목록
    const ps = sh(PROMPT_SHEET);
    if (ps && ps.rows.length) {
      const pmap = headerMap(ps.rows[0], PROMPT_COLS);
      for (const k of ['sample_id', 'id', 'input']) if (pmap[k] == null) errors.push({ sheet: ps.name, row: 1, message: `열 '${Object.keys(PROMPT_COLS).find((h) => PROMPT_COLS[h] === k)}'이(가) 없음` });
      const bySample = new Map();
      if (pmap.sample_id != null && pmap.id != null && pmap.input != null) ps.rows.slice(1).forEach((row, i) => {
        const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
        const at = (k) => ({ sheet: ps.name, row: r, col: pmap[k] != null ? colName(pmap[k]) : '' });
        const sid = cellStr(row, pmap.sample_id).trim(), loc = sampleLoc.get(sid);
        if (!loc) { errors.push({ ...at('sample_id'), message: `'샘플' 시트에 없는 샘플 ID: ${sid}` }); return; }
        const input = parseJsonCell(cell(row, pmap.input), at('input'), errors, 'object');
        const anc = cellStr(row, pmap.anchor).trim();
        const it = { id: cellStr(row, pmap.id).trim(), ...(cellStr(row, pmap.label).trim() ? { label: cellStr(row, pmap.label).trim() } : {}), ...(/^(o|y|yes|true|1|예|기준점|기준 프롬프트|기준 프롬프트\(원본\)|원본|●|v)$/i.test(anc) ? { anchor: true } : {}), input: input || {} };
        const seq = Number(cellStr(row, pmap.seq)) || (bySample.get(sid) || []).length + 1;
        if (!bySample.has(sid)) bySample.set(sid, []);
        bySample.get(sid).push({ seq, it });
      });
      for (const [sid, list] of bySample) { const s = sampleLoc.get(sid).s; s.prompts = { ...(s.prompts || {}), items: list.sort((x, y) => x.seq - y.seq).map((x) => x.it) }; }
    }
    if (legacyParams) warnings.push({ sheet: SHEETS.checks, message: `옛 형식: 기준연결 시트의 평가기준별 값 열(예전 템플릿 형식) ${legacyParams}행을 채점참고정보로 변환(데이터셋 안 모든 연결의 값이 같으면 공통, 평가기준마다 같으면 평가기준별 공통, 나머지는 문항 값) · 등록 시 결과에 변경 칸 표시` });
    // 채점참고정보 시트(선택, 2026-12-05) — 파일 안 모든 묶음에 같이 적용
    let refFields = null, refCommon = null;
    const fs1 = sh(REF_FIELD_SHEET);
    if (fs1 && fs1.rows.length > 1) {
      const fm = headerMap(fs1.rows[0], REF_FIELD_COLS); refFields = [];
      for (const k of ['key', 'type', 'kind']) if (fm[k] == null) errors.push({ sheet: fs1.name, row: 1, message: `열 '${Object.keys(REF_FIELD_COLS).find((h) => REF_FIELD_COLS[h] === k)}'이(가) 없음` });
      if (fm.key != null) fs1.rows.slice(1).forEach((row, i) => {
        const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
        const at = (k) => ({ sheet: fs1.name, row: r, col: fm[k] != null ? colName(fm[k]) : '' });
        const ty = TYPE_OF[cellStr(row, fm.type).trim()], kd = KIND_OF[cellStr(row, fm.kind).trim() || 'llm'];
        if (!ty) errors.push({ ...at('type'), message: `값 형식은 ${Object.values(RF.TYPES).join('·')} 중 하나` });
        if (!kd) errors.push({ ...at('kind'), message: '구분은 LLM 채점 주입값 또는 규칙 전용값' });
        refFields.push({ key: cellStr(row, fm.key).trim(), label: cellStr(row, fm.label).trim(), desc: cellStr(row, fm.desc), type: ty || 'text', kind: kd || 'llm' });
      });
      for (const m of RF.checkFields(refFields)) errors.push({ sheet: fs1.name, message: m });
    }
    const ckeys = DF.choiceKeys(refFields || []), commonLoc = new Map();
    for (const b of bundles.values()) for (const s of b.samples) Object.assign(s, DF.mapSample(s, ckeys, DF.namesList));
    const cs2 = sh(REF_COMMON_SHEET);
    if (cs2 && cs2.rows.length > 1) {
      const cm2 = headerMap(cs2.rows[0], REF_COMMON_COLS); refCommon = { all: {}, by: {} };
      for (const k of ['key', 'value']) if (cm2[k] == null) errors.push({ sheet: cs2.name, row: 1, message: `열 '${Object.keys(REF_COMMON_COLS).find((h) => REF_COMMON_COLS[h] === k)}'이(가) 없음` });
      if (cm2.key != null && cm2.value != null) cs2.rows.slice(1).forEach((row, i) => {
        const r = i + 2; if (!row.some((v) => v != null && v !== '')) return;
        const at = (k) => ({ sheet: cs2.name, row: r, col: cm2[k] != null ? colName(cm2[k]) : '' });
        const key = cellStr(row, cm2.key).trim(); if (!RF.KEY_RE.test(key)) return errors.push({ ...at('key'), message: `칸 이름 형식 오류: ${key}` });
        let v; const raw = cell(row, cm2.value);
        if (ckeys.includes(key)) { v = DF.namesList(raw); if (v == null || v === '' || (typeof v === 'string' && !v.trim())) return errors.push({ ...at('value'), message: `${key}: 값이 비어 있음 — 이름을 쉼표로 구분해 입력(사용 안 함은 [])` }); }
        else if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch (e) { return errors.push({ ...at('value'), message: `값 JSON 형식 오류: ${e.message.slice(0, 100)}` }); } } else v = raw;
        const crits = cellStr(row, cm2.criteria).split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        if (!crits.length || crits.includes(ALL_CRIT)) { refCommon.all[key] = v; commonLoc.set(`all.${key}`, at('value')); }
        else for (const cid of crits) { (refCommon.by[cid] = refCommon.by[cid] || {})[key] = v; commonLoc.set(`by.${cid}.${key}`, at('value')); }
        if (refFields && !ckeys.includes(key)) { const f = refFields.find((x) => x.key === key); const m = f && RF.checkValue(f.type, v); if (m) errors.push({ ...at('value'), message: `${key}: ${m}` }); }
      });
    }
    // 묶음별 계약 모양 + 검증
    const out = [];
    for (const b of bundles.values()) {
      const used = new Set(b.samples.flatMap((s) => s.checks.map((c) => `${c.criterion_id}@${c.criterion_version}`)));
      const hasRef = refFields || refCommon || b.samples.some((x) => x.reference_by_criterion);
      const bundle = { schema_version: hasRef ? '1.4.0' : b.samples.some((x) => x.area) ? '1.2.0' : b.samples.some((x) => x.prompts) ? '1.1.0' : '1.0.0', dataset: { ...(refFields ? { reference_fields: refFields } : {}), ...(refCommon ? { reference_common: refCommon } : {}), id: E.ID_RE.test(b.key) ? b.key : `bundle-${out.length + 1}`, version: '1.0.0', name: b.key, description: `${fileName || '엑셀'}에서 가져옴`, synthetic: b.samples.every((s) => /synthetic|데모|합성/.test(s.metadata.source)) },
        criteria: criteria.filter((c) => used.has(`${c.id}@${c.version}`)), samples: b.samples };
      out.push({ key: b.key, bundle });
    }
    const locate = (bundle, p) => {
      let m = p.match(/^samples\[(\d+)\](?:\.checks\[(\d+)\](?:\.parameters.*)?)?(?:\.(\w+))?/);
      if (m) {
        const s = bundle.samples[Number(m[1])]; if (!s) return { sheet: SHEETS.samples };
        if (m[2] != null) { const c = checkLoc.get(`${s.id}#${m[2]}`); if (c) return { sheet: SHEETS.checks, row: c.r, col: colName(c.km.parameters ?? c.km.criterion_id) }; }
        const l = sampleLoc.get(s.id); const f = m[3] === 'reference_by_criterion' || /^reference_by_criterion/.test(p.split('.').slice(1).join('.')) ? 'reference_by_criterion' : m[3] === 'reference' || /^reference/.test(p.split('.').slice(1).join('.')) ? 'reference' : m[3] === 'metadata' ? 'language' : m[3] === 'checks' ? 'id' : m[3] || 'id';
        return { sheet: SHEETS.samples, row: l && l.r, col: l && l.sm[f] != null ? colName(l.sm[f]) : '' };
      }
      if (p.startsWith('dataset.reference_common.')) return commonLoc.get(p.slice(25)) || { sheet: REF_COMMON_SHEET };
      m = p.match(/^criteria\[(\d+)\]\.?(\w+)?/);
      if (m) { const c = bundle.criteria[Number(m[1])]; const l = c && critLoc.get(`${c.id}@${c.version}`); return { sheet: SHEETS.criteria, row: l && l.r, col: l && m[2] && l.cm[m[2]] != null ? colName(l.cm[m[2]]) : '' }; }
      return { sheet: '' };
    };
    return { errors, warnings, bundles: out, locate, criteriaTotal: criteria.length };
  }

  function receive(email, sid, buf, fileName) {
    const a = svc.access(email, sid, 'write');
    if (!buf || !buf.length) throw bad('빈 파일');
    if (buf.length > E.LIMITS.fileBytes) throw new svc.HttpError(413, `파일은 ${E.LIMITS.fileBytes.toLocaleString()}바이트(100MB)까지`);
    const kind = detectKind(buf, fileName);
    const id = newId('imp');
    const result = { kind, file_name: String(fileName || '').slice(0, 200), size: buf.length, bundles: [], errors: [], warnings: [] };
    const existing = svc.findCrit(a.org_id);
    const findExisting = (cid, v) => { const c = existing(cid, v); return c; };
    let saved = null;
    if (kind === 'xls') result.errors.push({ message: '예전 .xls 형식 업로드 불가 — .xlsx로 저장 필요' });
    else if (kind === 'xlsm') result.errors.push({ message: '매크로 사용 통합문서(.xlsm) 업로드 불가' });
    else if (kind === 'unknown') result.errors.push({ message: '허용되지 않은 파일 형식 — JSON 평가 묶음, XLSX 템플릿, CSV 샘플 표만' });
    else if (kind === 'json') {
      let data; try { data = JSON.parse(buf.toString('utf8').replace(/^﻿/, '')); } catch (e) { result.errors.push({ message: `JSON 형식 오류: ${e.message.slice(0, 200)}` }); }
      if (data !== undefined) {
        const list = Array.isArray(data) ? data : [data];
        saved = [];
        list.slice(0, 20).forEach((b, i) => {
          const v = E.validateBundle(b, { findExisting, customFormats: svc.customFormats(a.org_id), formatsOfKey: (k) => svc.formatsOfKey(a.org_id, k) });
          const key = (E.isObj(b) && E.isObj(b.dataset) && b.dataset.id) || `bundle-${i + 1}`;
          result.bundles.push({ key, name: (b && b.dataset && b.dataset.name) || key, synthetic: !!(b && b.dataset && b.dataset.synthetic), sample_count: v.sample_count || 0, criteria_count: v.criteria_count || 0,
            errors: v.errors.map((e) => ({ path: Array.isArray(data) ? `[${i}].${e.path}` : e.path, message: e.message })), warnings: v.warnings, bad_samples: badSamples(v.errors, b) });
          saved.push({ key, bundle: b });
        });
      }
    } else if (kind === 'xlsx') {
      const r = fromXlsx(buf, fileName);
      result.errors.push(...r.errors); result.warnings.push(...r.warnings);
      saved = [];
      for (const { key, bundle } of r.bundles) {
        const v = E.validateBundle(bundle, { findExisting, customFormats: svc.customFormats(a.org_id), formatsOfKey: (k) => svc.formatsOfKey(a.org_id, k) });
        result.bundles.push({ key, name: bundle.dataset.name, synthetic: bundle.dataset.synthetic, sample_count: bundle.samples.length, criteria_count: bundle.criteria.length,
          errors: v.errors.map((e) => ({ ...r.locate(bundle, e.path), path: e.path, message: e.message })), warnings: v.warnings, bad_samples: badSamples(v.errors, bundle) });
        saved.push({ key, bundle });
      }
    } else if (kind === 'csv') {
      const text = buf.toString('utf8');
      const rows = X.parseCsv(text, { delimiter: /\t/.test(text.split(/\r?\n/)[0] || '') && !/,/.test(text.split(/\r?\n/)[0] || '') ? '\t' : ',' });
      const header = (rows[0] || []).map((h) => String(h || '').trim());
      const body = rows.slice(1).filter((r) => r.some((v) => v !== ''));
      if (!header.length || header.every((h) => !h)) result.errors.push({ row: 1, message: '첫 행에 열 이름 필요' });
      if (body.length > E.LIMITS.samplesPerDataset) result.errors.push({ message: `한 번에 ${E.LIMITS.samplesPerDataset}행까지` });
      result.columns = header; result.row_count = body.length; result.preview = body.slice(0, 5);
      saved = { header, rows: body };
    }
    fs.writeFileSync(path.join(IMPORT_DIR, `${id}.json`), JSON.stringify(saved), { mode: 0o600 });
    const status = result.errors.length || result.bundles.some((b) => b.errors.length) ? 'invalid' : 'validated';
    exec('INSERT INTO imports VALUES (?,?,?,?,?,?,?,?)', id, a.org_id, email, Date.now(), result.file_name, kind, status, S(result));
    store.audit(a.org_id, email, 'import.receive', result.file_name, `${kind} ${buf.length}B ${status}`);
    return { id, status, ...result, note: '업로드·검증만 완료 · 아직 미등록 — 등록 묶음 선택 필요' };
  }
  function badSamples(errors, b) {
    const set = new Set();
    for (const e of errors) { const m = String(e.path).match(/^samples\[(\d+)\]/); if (m && b && Array.isArray(b.samples) && b.samples[Number(m[1])]) set.add(b.samples[Number(m[1])].id); }
    return [...set];
  }
  function getImport(email, sid, id) {
    const a = svc.access(email, sid);
    const r = get('SELECT * FROM imports WHERE id=? AND org_id=?', id, a.org_id); if (!r) throw NF();
    return { ...r, result: J(r.result, {}) };
  }
  // 등록. body: {bundles:[key], partial: bool, publish_criteria: bool} 또는 CSV {mapping}
  // 가져오기 화면에서 고른 평가영역(2026-11-24 지시 — 태그 대신 문항의 area 칸에): area 칸도 표준 코드 태그도 없는 문항에만 넣는다
  function withArea(bundle, area) {
    if (!area) return bundle;
    if (!CAT.isArea(area)) throw bad(`평가영역 코드 '${area}'가 공통 표준 목록에 없음`);
    return { ...bundle, samples: (bundle.samples || []).map((x) => (CAT.areaOfSample(x).area ? x : { ...x, area })) };
  }
  function commit(email, sid, id, body) {
    const a = svc.access(email, sid, 'write');
    const r = get('SELECT * FROM imports WHERE id=? AND org_id=?', id, a.org_id); if (!r) throw NF();
    if (r.status === 'committed') throw bad('이미 등록한 가져오기');
    const res = J(r.result, {}); const saved = J(fs.readFileSync(path.join(IMPORT_DIR, `${id}.json`), 'utf8'), null);
    if (r.kind === 'csv') return commitCsv(email, a, r, saved, body);
    if (res.errors && res.errors.length) throw bad('파일 수준 오류로 등록 불가', { errors: res.errors });
    const want = new Set(Array.isArray(body.bundles) && body.bundles.length ? body.bundles : (saved || []).map((x) => x.key));
    const out = [];
    for (const { key, bundle } of saved || []) {
      if (!want.has(key)) continue;
      const info = res.bundles.find((b) => b.key === key) || { errors: [] };
      const nonSample = info.errors.filter((e) => !/^(\[\d+\]\.)?samples\[/.test(e.path || ''));
      if (nonSample.length) throw bad(`묶음 ${key}: 기준·묶음 정보 오류로 등록 불가`, { errors: nonSample });
      let only = null, excluded = [];
      if (info.bad_samples && info.bad_samples.length) {
        if (!body.partial) throw bad(`묶음 ${key}: 오류 샘플 ${info.bad_samples.length}개 — 수정 후 다시 업로드 또는 오류 행 제외 등록 선택`, { bad_samples: info.bad_samples });
        excluded = info.bad_samples; only = new Set(bundle.samples.map((s) => s.id).filter((x) => !excluded.includes(x)));
      }
      const rr = svc.importBundle(email, a, withArea(bundle, body.area), { origin: `import:${id}`, publish: body.publish_criteria !== false, onlySamples: only });
      out.push({ key, ...rr, excluded });
    }
    if (!out.length) throw bad('등록 묶음 선택 필요');
    exec("UPDATE imports SET status='committed', result=? WHERE id=?", S({ ...res, committed: out, committed_by: email, committed_at: Date.now() }), id);
    store.audit(a.org_id, email, 'import.commit', r.file_name, out.map((o) => `${o.key}: +${o.samples_added}/${o.samples_updated}수정${o.excluded.length ? `, 제외 ${o.excluded.length}` : ''}`).join('; '));
    return { committed: out };
  }
  // CSV: 기존 기준을 고르고 열을 연결한다. mapping = {dataset_name, id_col, input:{field: col}, reference:{field: col}, language_col, source, tags_col, checks:[{criterion_id, criterion_version, params:{name:{col}|{value}}}]}
  function commitCsv(email, a, r, saved, body) {
    const m = body.mapping || {};
    const header = saved.header, rows = saved.rows;
    const col = (name) => { const i = header.indexOf(name); return i; };
    const errors = [];
    const name = String(m.dataset_name || '').trim(); if (!name) throw bad('묶음 이름 필요');
    if (col(m.id_col) < 0) throw bad('샘플 ID 열 선택 필요');
    const inputMap = Object.entries(m.input || {}).filter(([f, c]) => f && col(c) >= 0);
    if (!inputMap.length) throw bad('대상 입력 전송 열 1개 이상 연결 필요');
    const refMap = Object.entries(m.reference || {}).filter(([f, c]) => f && col(c) >= 0);
    const find = svc.findCrit(a.org_id);
    const checksDef = (m.checks || []).map((c) => ({ ...c, cv: find(c.criterion_id, c.criterion_version) }));
    for (const c of checksDef) if (!c.cv) errors.push({ message: `기준 ${c.criterion_id}@${c.criterion_version}이(가) 없음` });
    if (!checksDef.length) errors.push({ message: '연결 평가기준 최소 1개 선택' });
    if (errors.length) throw bad('매핑 오류', { errors });
    const samples = [], rowErr = [], old = svc.formatsOfKey(a.org_id, name), ckeys = DF.choiceKeys(old.fields);
    rows.forEach((row, i) => {
      const rn = i + 2, at = (c) => ({ row: rn, col: colName(Math.max(0, col(c))) });
      const sid = String(row[col(m.id_col)] || '').trim();
      if (!E.ID_RE.test(sid)) { rowErr.push({ ...at(m.id_col), message: `샘플 ID 형식 오류: '${sid}'` }); return; }
      const input = {}; for (const [f, c] of inputMap) input[f] = row[col(c)] ?? '';
      const reference = {}; for (const [f, c] of refMap) { const v = row[col(c)]; if (v !== '' && v != null) reference[f] = v; }
      const checks = [], byCrit = {};
      for (const c of checksDef) {
        const params = {};
        for (const [pn, src] of Object.entries(c.params || {})) {
          // 평가기준별 칸 ← 열(2026-12-05) — 값은 그 평가기준의 문항 채점참고정보로. 옛 기준의 값 정의(스키마)가 있으면 그 형식으로 바꾼다
          const d = ((c.cv.parameters_schema || {}).properties || {})[pn] || { type: 'string' };
          let raw = src && src.col ? row[col(src.col)] : src && src.value; if (raw === '' || raw == null) continue;
          // CSV 값은 문자열 — 기준이 선언한 형식으로만, 엄격하게 바꾼다
          if (d.type === 'number' || d.type === 'integer') { if (typeof raw === 'string' && !/^-?\d+(\.\d+)?$/.test(raw.trim())) { rowErr.push({ ...at(src.col), message: `'${pn}'은(는) 숫자여야 함: '${raw}'` }); continue; } raw = Number(raw); }
          else if (d.type === 'boolean') { const t = String(raw).trim().toLowerCase(); if (!['true', 'false'].includes(t)) { rowErr.push({ ...at(src.col), message: `'${pn}'은(는) true/false: '${raw}'` }); continue; } raw = t === 'true'; }
          else if (d.type === 'array') { try { raw = JSON.parse(raw); } catch { rowErr.push({ ...at(src.col), message: `'${pn}'은(는) JSON 배열: '${String(raw).slice(0, 30)}'` }); continue; } }
          params[pn] = raw;
        }
        checks.push({ criterion_id: c.criterion_id, criterion_version: c.criterion_version });
        if (Object.keys(params).length) byCrit[c.criterion_id] = { ...(byCrit[c.criterion_id] || {}), ...params };   // 평가기준별 채점참고정보(2026-12-05)
      }
      const s0 = { id: sid, input, reference, ...(Object.keys(byCrit).length ? { reference_by_criterion: byCrit } : {}), checks, metadata: { language: (m.language_col && row[col(m.language_col)]) || m.language || 'und', source: m.source || r.file_name, tags: [] } };
      const s = DF.mapSample(s0, ckeys, DF.namesList);
      for (const x of [s.reference, ...Object.values(s.reference_by_criterion || {})]) for (const e of DF.checkRef(x, ckeys, old.names)) rowErr.push({ row: rn, message: `${sid}: ${e.message}` });
      for (const p of E.checkSample(s, find)) rowErr.push({ row: rn, message: `${sid}: ${p.message}` });
      samples.push(s);
    });
    const ids = new Map(); samples.forEach((s, i) => { if (ids.has(s.id)) rowErr.push({ row: i + 2, message: `샘플 ID 중복: ${s.id}` }); ids.set(s.id, i); });
    if (rowErr.length && !body.partial) throw bad(`오류 ${rowErr.length}건 — 수정 후 다시 업로드 또는 오류 행 제외 등록 선택`, { errors: rowErr.slice(0, 500) });
    const badIds = new Set(rowErr.map((e) => samples[e.row - 2] && samples[e.row - 2].id).filter(Boolean));
    const keep = samples.filter((s) => !badIds.has(s.id));
    const bundle = { schema_version: '1.0.0', dataset: { id: name, version: '1.0.0', name, description: `${r.file_name}에서 가져옴`, synthetic: false }, criteria: [], samples: keep };
    const rr = svc.importBundle(email, a, withArea(bundle, body.area), { origin: `import:${r.id}` });
    const out = [{ key: name, ...rr, excluded: [...badIds], row_errors: rowErr.slice(0, 500) }];
    exec("UPDATE imports SET status='committed', result=? WHERE id=?", S({ ...J(r.result, {}), committed: out, committed_by: email, committed_at: Date.now() }), r.id);
    store.audit(a.org_id, email, 'import.commit', r.file_name, `CSV +${rr.samples_added}${badIds.size ? `, 제외 ${badIds.size}` : ''}`);
    return { committed: out };
  }
  const templateFile = () => fs.readFileSync(path.join(__dirname, 'templates', 'evaluation-template.xlsx'));

  // ================= 내보내기 =================
  const VK = E.VERDICT_KO;
  // method: 다중 채점 실행을 집계 방식 하나로만 내보낼 때(보고용). 없으면 모델별 판정과 세 집계 방식을 모두
  function exportModel(email, sid, runIds, view, method = null) {
    const a = svc.access(email, sid, 'export');
    const org = get('SELECT name FROM orgs WHERE id=?', a.org_id);
    const list = [];
    for (const rid of runIds) {
      const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', rid, a.org_id); if (!r) throw NF();
      const multi = MV.isMulti(J(r.snapshot, {})), mk = multi ? method : null;
      const d = runs.detail(email, sid, rid, view, mk);
      const cutoff = get('SELECT MAX(seq) m FROM reviews WHERE run_id=?', rid).m || 0;
      const snap = J(r.snapshot, {});
      const criteria = all('SELECT criterion_key, body, hash FROM run_criteria WHERE run_id=?', rid).map((x) => ({ key: x.criterion_key, hash: x.hash, ...J(x.body, {}) }));
      const samples = all('SELECT sample_id FROM run_samples WHERE run_id=? ORDER BY sample_id', rid).map((x) => runs.sampleDetail(email, sid, rid, x.sample_id, mk));
      const reviews = runs.reviewsMap(rid);
      list.push({ r, d, snap, criteria, samples, reviews, cutoff, multi, report: multi ? runs.multiReport(email, sid, rid, view) : null });
    }
    // wide = 다중 채점 실행이 있고 집계 방식을 고르지 않음 → 모델별 판정·집계 방식별 열을 모두 넣는 모양
    return { a, org: org && org.name, view, list, method, wide: !method && list.some((x) => x.multi) };
  }
  // 채점 모델 전부(다중 채점이면 고른 모델 모두 + 최종 판정 규칙). 이름에 ' · 키 이름'이 있으면 그대로, 예전 이름이면 모델 ID를 붙임
  const judgesText = (snap, method) => { const js = Array.isArray(snap.judges) && snap.judges.length ? snap.judges : snap.judge ? [snap.judge] : []; if (!js.length) return '없음(규칙만)';
    const one = (x) => `${x.name}${String(x.name).includes(' · ') ? '' : ` · ${(x.config || {}).model || (x.config || {}).deployment || x.provider}`}${x.demo ? ' (모의)' : ''}`;
    return js.length > 1 ? `모델 ${js.length}개(다중 채점${method ? `, 집계 방식 ${MV.labelOf(method, js)}` : ', 집계 방식별 결과 모두 포함'}): ${js.map(one).join(' / ')}` : one(js[0]); };
  const cleanSnap = (snap) => ({ ...snap, target: snap.target && { ...snap.target, config: { ...snap.target.config, vars: undefined } }, judge: snap.judge && { ...snap.judge, config: { ...snap.judge.config, extra_body: undefined } } });
  function toJson(m) {
    return { format: 'agentta.run-export', version: '1.0', exported_at: new Date().toISOString(), view: m.view, service: m.org, organization: m.org,
      ...(m.method ? { method: m.method } : {}),
      runs: m.list.map(({ r, d, snap, criteria, samples, cutoff, multi, report }) => ({
        run: { id: r.id, name: r.name, mode: r.mode, demo: !!r.demo, status: r.status, created_at: r.created_at, started_at: r.started_at, ended_at: r.ended_at, created_by: r.created_by, snapshot_hash: r.snapshot_hash, source_run_id: r.source_run_id, stop: J(r.stop, null), review_cutoff_seq: cutoff },
        snapshot: cleanSnap(snap), settings: J(r.settings, {}), progress: d.progress, stats: d.stats, stats_auto: d.stats_auto, stats_reviewed: d.stats_reviewed, map_stats: d.map_stats,
        criteria: criteria.map((c) => { const x = { ...c }; delete x.parameters_schema; return x; }),   // 매개변수 스키마는 내보내지 않음(2026-12-05)
        samples: samples.map((s) => ({ sample_id: s.sample.id, input: s.sample.input, reference: s.sample.reference, ...(s.sample.reference_by_criterion ? { reference_by_criterion: s.sample.reference_by_criterion } : {}),
          // 판정에 쓰인 채점참고정보(평가기준마다 LLM 채점 주입값 · 규칙 전용값). 지난 실행은 당시 값(나눔 없음)
          reference_used: (s.ref_view || []).map((v) => ({ criterion: v.criterion_key, llm: v.llm, rule: v.rule })), metadata: s.sample.metadata, input_hash: s.input_hash,
          attempts: s.attempts.map((t) => ({ id: t.id, attempt_index: t.rep, ...(t.prompt_id ? { prompt_id: t.prompt_id, prompt_seq: t.seq } : {}), state: t.state, error: t.error, note: t.note, transmissions: t.transmissions, response_id: t.response_id,
            output: t.response ? t.response.normalized : null, raw_hash: t.response && t.response.raw_hash, service_version: t.response && t.response.service_version,
            judgments: t.judgments.map((j) => jsonJudgment(j, cutoff)) })),
          // 다중 프롬프트 문항의 판정(문항 × 기준 1건, 2026-11-24)
          ...(s.bundle_judgments && s.bundle_judgments.length ? { bundle_judgments: s.bundle_judgments.map((j) => ({ ...jsonJudgment(j, cutoff), response_ids: j.response_ids })) } : {}) })),
        // 다중 채점(2026-11-24): 고른 채점 모델 · 최종 판정 규칙(마지막 확정) · 확정 기록 · 보조 통계
        council: multi && m.method ? { ...d.council, stats: undefined, tallies: undefined, tally: undefined } : d.council,
        // 채점 모델 설정(2026-12-08) — 실행을 만든 때의 설정. votes[].judge_id·by_model[].judge_id가 이 목록의 id
        judge_models: (d.judge_models || []).map(({ text, ...x }) => x),
        ...(multi ? (m.method ? { method: { key: m.method, label: MV.labelOf(m.method, d.judge_models) } } : { by_method: (({ judges, defs, ...x }) => ({ definitions: defs.map(([k, t]) => ({ name: k, text: t })), ...x }))(report) }) : {}),
      })) };
  }
  const jsonVotes = (j) => (j.votes || []).map((v) => ({ judge_id: v.judge_id, judge_name: v.judge_name, provider: v.provider, model: v.model, instruction_version: v.instruction_version, part: v.part || undefined, vote: v.vote, model_verdict: v.model_verdict, reason: v.reason, evidence: v.evidence, abstain_reason: v.abstain_reason || undefined, input_tokens: v.input_tokens, output_tokens: v.output_tokens, ms: v.ms, ...(v.tries ? { retries: v.tries } : {}), ...(v.call ? { call: v.call } : {}) }));
  // 집계 방식 하나로 내보낼 때의 사유·근거: 그 판정과 같은 판정을 낸 모델의 것만
  const oneReason = (j) => { if (!j.multi) return { reason: j.reason, evidence: j.evidence }; const want = j.verdict === 'error' ? 'not_evaluable' : j.verdict, hit = (j.votes || []).filter((v) => (v.model_verdict || '') === want);
    return { reason: hit.length ? hit.map((v) => v.reason || v.abstain_reason || '').filter(Boolean).join('\n') : j.reason, evidence: hit.flatMap((v) => v.evidence || []).slice(0, 20) }; };
  // 판정 한 건: 최종 판정(status) + 최종 판정 규칙·표 집계 + 모델별 판정(votes)
  function jsonJudgment(j, cutoff) {
    const one = j.council && j.council.n > 1 && j.council.rule;   // 집계 방식 하나만 골라 내보냄 → 그 판정만
    if (j.council && j.council.n > 1) return { id: j.id, response_id: j.response_id, source_run_id: j.source_run_id, source_response_id: j.source_response_id, criterion_id: j.criterion_id, criterion_version: j.criterion_version,
      status: j.state === 'done' ? j.verdict : j.state, ...(one ? { method: j.council.rule.kind, ...oneReason(j, one) } : { reason: j.reason, evidence: j.evidence, stages: j.stages, meta: j.meta }),
      ...(!one && j.multi ? { by_method: j.multi.methods, by_model: j.multi.judges.map((x) => ({ judge_id: x.id, verdict: j.multi.models[x.id] })), split: j.multi.pattern || null, human_review_needed: j.multi.need } : {}),
      ...(!one && j.recorded ? { recorded_before_20261208: j.recorded } : {}), ...(one ? {} : { votes: jsonVotes(j) }), reviews: j.reviews.filter((v) => v.seq <= cutoff) };
    return { id: j.id, response_id: j.response_id, source_run_id: j.source_run_id, source_response_id: j.source_response_id, criterion_id: j.criterion_id, criterion_version: j.criterion_version,
      status: j.state === 'done' ? j.verdict : j.state, ...(j.run_verdict ? { run_rule_status: j.run_verdict } : {}), reason: j.reason, evidence: j.evidence, stages: j.stages, meta: j.meta,
      final_rule: j.council ? j.council.rule : undefined, tally: j.council && j.votes && j.votes.length ? { ...C.counts(j.votes), models: j.council.n } : undefined,
      votes: jsonVotes(j),
      reviews: j.reviews.filter((v) => v.seq <= cutoff) };
  }
  // 다중 프롬프트 문항(판정이 시도에 묶이지 않음): 프롬프트·회차별 응답을 'orig#1: …' 줄로 모아 출력 칸에(2026-11-24 고침)
  const bundleOut = (s) => {
    const at = s.attempts || [], tag = (t) => `${t.prompt_id || 'p1'}#${t.rep}`;
    return { state: [...new Set(at.map((t) => t.state))].join(', '), error: at.filter((t) => t.error).map((t) => `${tag(t)}: ${t.error.message || t.error.type}`).join('\n'),
      text: at.map((t) => `${tag(t)}: ${t.response ? (t.response.normalized.text || '') : `(${t.state})`}`).join('\n'),
      structured: at.filter((t) => t.response && t.response.normalized.structured != null).map((t) => `${tag(t)}: ${JSON.stringify(t.response.normalized.structured)}`).join('\n') };
  };
  const reviewText = (j) => j.reviews.map((v) => `${v.by} ${new Date(v.at).toISOString().slice(0, 16)} ${{ confirm: '확인', correct: '정정', hold: '보류' }[v.action]}${v.verdict ? `→${VK[v.verdict]}` : ''} ${v.reason || ''}`).join('\n');
  // ---------- 다중 채점 내보내기(2026-12-08): 집계 방식별 결과 칸 + 모델마다 판정·사유 칸 ----------
  // 모델 열 머리의 '모델 1'은 '채점 모델' 시트의 번호. 실행이 여러 개면 같은 채점 모델이라도 실행마다 설정이 다를 수 있어 번호는 실행 안에서의 순서
  const MODEL_SHEET = ['실행', '번호', '모델 이름', '모델 ID', '공급자', '키 이름', '실제 응답 모델', '추론 강도', '온도', '최대 출력', '시간 제한', 'JSON 강제 방식', '모델 목록 버전', '채점 지침 버전', '채점 모델 내부 ID', '추가'];
  const modelRows = (m) => [MODEL_SHEET, ...m.list.flatMap(({ r, d }) => (d.judge_models || []).map((x) => [r.name, `모델 ${x.no}`, x.name, x.model, x.provider_label, x.text.key, x.text.actual, x.text.effort, x.text.temperature, x.text.max_output, x.text.timeout, x.text.json, x.text.list_version, x.text.instructions, x.id, x.text.added || '실행 시작 때']))];
  function wideRows(m) {
    const N = Math.max(...m.list.map(({ d }) => (d.judge_models || []).length)), one = m.list.length === 1 ? m.list[0].d.judge_models : null, head = (i) => `모델 ${i + 1}${one ? ` ${one[i].model || one[i].name}` : ''}`;
    const rows = [['실행', '문항 ID', '회차', '평가기준', '평가기준 버전', ...MV.METHODS.map((k) => MV.LABEL[k]), '갈린 유형', '사람 판정 필요', '사람 판정', '검토', '판정 경로', ...Array.from({ length: N }, (_, i) => [`${head(i)} · 판정`, `${head(i)} · 사유`]).flat(), '근거', '시도 상태', '대상 오류', '출력(text)', '출력(structured)']];
    const jrow = (e, s, rep, j, t, bo) => {
      const x = j.multi, rv = e.reviews.get(j.id), ko = (v) => (v == null ? '진행 중' : VK[v] || v), eff = (v) => ko(E.effectiveVerdict({ ...j, verdict: v }, rv, m.view));
      const cells = Array.from({ length: N }, (_, i) => { const g = (e.d.judge_models || [])[i]; if (!g) return ['', '']; if (!x) return e.multi ? ['규칙으로 정해짐', ''] : [ko(j.state === 'done' ? j.verdict : j.state), j.reason || ''];
        const vs = (j.votes || []).filter((v) => v.judge_id === g.id); return [ko(x.models[g.id] === 'error' ? 'not_evaluable' : x.models[g.id]), vs.map((v) => `${v.part ? `${v.part} ` : ''}${v.vote === 'abstain' ? v.abstain_reason || v.reason || '' : v.reason || ''}`).join('\n')]; }).flat();
      return [e.r.name, s.sample.id, rep, j.criterion_id, j.criterion_version, ...MV.METHODS.map((k) => eff(x ? x.methods[k] : j.verdict)), x ? x.pattern : '', x ? x.why.join(' · ') : j.state === 'done' && !['pass', 'fail'].includes(j.verdict) ? ko(j.verdict) : '', rv ? (rv.action === 'correct' && rv.verdict ? ko(rv.verdict) : rv.action === 'hold' ? '검토 보류' : '맞음 확인') : '', reviewText(j),
        j.state !== 'done' ? ko(j.state === 'not_run' ? 'not_run' : null) : x ? `채점 모델 ${x.judges.length}개` : e.multi ? `규칙 — ${j.reason || ''}` : '단일 채점', ...cells, evidenceText(j.evidence),
        t ? t.state : bo.state, t ? (t.error ? t.error.message : '') : bo.error, t ? (t.response ? t.response.normalized.text || '' : '') : bo.text, t ? (t.response && t.response.normalized.structured != null ? JSON.stringify(t.response.normalized.structured) : '') : bo.structured];
    };
    for (const e of m.list) for (const s of e.samples) {
      for (const t of s.attempts) for (const j of t.judgments) rows.push(jrow(e, s, t.rep, j, t));
      for (const j of s.bundle_judgments || []) rows.push(jrow(e, s, '다중 프롬프트', j, null, bundleOut(s)));
    }
    return rows;
  }
  const rateCell = (s) => (s.denominator ? `${(s.fail_rate * 100).toFixed(1)}%` : '산출 불가');
  function methodRows(m) {
    const rows = [['실행', '범위', '평가부문', '평가영역 · 평가기준', '집계 방식', '실패', '통과', '검토 필요', '판정 불가', '동률', '실패율', '실패율 분모(실패+통과)', '미실행·진행 중']];
    for (const { r, report: R } of m.list.filter((x) => x.multi)) {
      const put = (scope, major, name, stats) => { for (const w of R.rows) { const s = stats[w.key]; rows.push([r.name, scope, major, name, w.kind === 'model' ? `모델 ${w.no} 단독: ${w.label}` : w.label, s.fail, s.pass, s.review, s.none, w.key === 'majority' ? s.tie : '-', rateCell(s), s.denominator, s.not_run + s.pending]); } };
      put('전체', '', '', R.total);
      for (const x of R.majors) put('평가부문', x.name, '', x.stats);
      for (const x of R.areas) put('평가영역', x.major, `${x.code} ${x.name || ''}`.trim(), x.stats);
      if (R.outside) put('평가영역', '', '평가영역 미지정', R.outside.stats);
      for (const x of R.criteria) put('평가기준', '', `${x.key} ${x.name || ''}`.trim(), x.stats);
      if (R.items) put('문항 단위(문항의 판정 중 하나라도 실패면 실패)', '', '', R.items);
    }
    rows.push([], ['정의'], ...MV.DEFS.map(([k, t]) => [k, t]), ['세는 단위', '전체·평가기준은 판정 1건(문항 × 평가기준 × 회차) · 평가부문·평가영역은 문항 × 평가기준(회차는 하나로 — 하나라도 실패면 실패)'], ['규칙으로 정해진 판정', '채점 모델을 부르지 않고 규칙으로 정해진 판정은 모든 줄에 같게 포함'], ['사람 판정', m.view === 'reviewed' ? '세 집계 방식에 반영 · 모델별 줄에는 반영하지 않음' : '반영하지 않음(모델 판정 그대로)']);
    return rows;
  }
  function compareSheet(m) {
    const rows = [];
    for (const { r, report: R } of m.list.filter((x) => x.multi)) {
      const no = new Map(R.judges.map((x) => [x.id, `모델 ${x.no}`])), nm = (id) => `${no.get(id)} ${(R.judges.find((x) => x.id === id) || {}).model || ''}`, kinds = Object.entries(R.none_kinds);
      rows.push([`${r.name} — 채점 모델이 판정한 ${R.compare.judged}건(규칙으로 정해진 판정 제외)`], ['채점 모델', '실패', '통과', '검토 필요', '판정 불가', '실패율', '평균 응답 시간(ms)', '입력 토큰', '출력 토큰(추론 포함)', '추론 토큰', '목록 가격 비용(USD)', ...kinds.map(([, l]) => `판정 불가 사유: ${l}`)]);
      for (const x of R.compare.models) rows.push([nm(x.id), x.fail, x.pass, x.review, x.none, pct(x.fail_rate), x.ms_avg ?? '기록 없음', x.tokens.input ?? '기록 없음', x.tokens.output ?? '기록 없음', x.tokens.reasoning ?? '기록 없음', x.cost_usd == null ? '가격 정보 없음' : Number(x.cost_usd.toFixed(4)), ...kinds.map(([k]) => x.none_kinds[k] || 0)]);
      const aN = (c) => { const a = R.areas.find((x) => x.code === c); return a ? `${a.code} ${a.name || ''}` : '평가영역 미지정'; }, codes = [...new Set(R.compare.models.flatMap((x) => Object.keys(x.areas)))].sort();
      rows.push([], ['모델별 실패율', ...R.compare.models.map((x) => nm(x.id))], ...codes.map((c) => [aN(c), ...R.compare.models.map((x) => (x.areas[c] ? pct(x.areas[c].fail_rate) : ''))]), ...R.criteria.filter((c) => R.compare.models.some((x) => x.criteria[c.key])).map((c) => [`${c.key} ${c.name || ''}`, ...R.compare.models.map((x) => (x.criteria[c.key] ? pct(x.criteria[c.key].fail_rate) : ''))]));
      rows.push([], ['모델 쌍 일치율(두 모델 모두 통과·실패·검토 필요를 낸 판정)', '비교한 판정', '같은 판정', '전체 일치율', ...codes.map(aN)], ...R.compare.pairs.map((p) => [`${nm(p.a)} ↔ ${nm(p.b)}`, p.n, p.same, pct(p.rate), ...codes.map((c) => (p.areas[c] ? pct(p.areas[c].rate) : ''))]), []);
    }
    return rows;
  }
  function splitRows(m) {
    const N = Math.max(...m.list.map(({ d }) => (d.judge_models || []).length)), rows = [['실행', '문항 ID', '회차', '평가영역', '평가기준', '갈린 유형', ...Array.from({ length: N }, (_, i) => `모델 ${i + 1}`), ...MV.METHODS.map((k) => MV.LABEL[k])]], ko = (v) => VK[v === 'error' ? 'not_evaluable' : v] || '';
    for (const { r, report: R } of m.list.filter((x) => x.multi)) for (const x of R.splits) rows.push([r.name, x.sample_id, x.rep || '다중 프롬프트', x.area, x.criterion_key, x.pattern, ...Array.from({ length: N }, (_, i) => (R.judges[i] ? ko(x.models[R.judges[i].id]) : '')), ...MV.METHODS.map((k) => ko(x.methods[k]))]);
    return rows;
  }
  function resultRows(m) {
    if (m.wide) return wideRows(m);
    // 다중 채점(2026-11-24): '자동 판정' = 최종 판정(마지막 확정 규칙), 뒤에 최종 판정 규칙 · 표 집계 · 채점 모델마다 '모델별 판정' 열
    const models = []; for (const { d } of m.list) for (const x of (((d || {}).council || {}).judges || [])) if (!models.some((y) => y.id === x.id)) models.push(x);
    const multi = false;   // 모델별 판정 열은 wideRows에만(2026-12-08)
    const rows = [['실행', '샘플 ID', '회차', '기준', '기준 버전', '자동 판정', '검토 반영 판정', '판정 사유', '근거', '검토', '시도 상태', '대상 오류', '출력(text)', '출력(structured)', m.method ? '집계 방식' : '최종 판정 규칙', ...(m.method ? [] : ['표 집계']), ...(multi ? models.map((x) => `모델별 판정: ${x.name}`) : [])]];
    const VOTE = { fail: '실패', pass: '통과', review: '보류', abstain: '기권' };
    const voteCells = (j) => (multi ? models.map((x) => (j.votes || []).filter((v) => v.judge_id === x.id).map((v) => `${v.part ? v.part + ' ' : ''}${VOTE[v.vote] || v.vote}${v.vote === 'abstain' && v.abstain_reason ? ` (${v.abstain_reason})` : ''}`).join('\n')) : []);
    const councilCells = (j) => m.method ? [j.council && j.council.n > 1 ? j.council.rule.label : '단일 채점'] : [j.council ? `${j.council.rule.label}${j.council.legacy ? '(지난 실행: 모델 1개)' : ''}` : '', j.votes && j.votes.length ? C.tallyText(C.counts(j.votes), j.council.n) : ''];
    const jrow = (r, s, rep, j, reviews, t, bo = null) => {
      const auto = j.state === 'done' ? VK[j.verdict] : VK[j.state] || j.state;
      const rv = reviews.get(j.id), eff = E.effectiveVerdict(j, rv, 'reviewed');
      return [r.name, s.sample.id, rep, j.criterion_id, j.criterion_version, auto, eff ? VK[eff] || eff : '진행 중', ...((y) => [y.reason || '', evidenceText(y.evidence)])(m.method ? oneReason(j) : j), j.reviews.map((v) => `${v.by} ${new Date(v.at).toISOString().slice(0, 16)} ${{ confirm: '확인', correct: '정정', hold: '보류' }[v.action]}${v.verdict ? `→${VK[v.verdict]}` : ''} ${v.reason || ''}`).join('\n'),
        t ? t.state : (bo ? bo.state : ''), t && t.error ? t.error.message : (bo ? bo.error : ''), t && t.response ? t.response.normalized.text || '' : (bo ? bo.text : ''), t && t.response && t.response.normalized.structured != null ? JSON.stringify(t.response.normalized.structured) : (bo ? bo.structured : ''), ...councilCells(j), ...voteCells(j)];
    };
    for (const { r, samples, reviews } of m.list) for (const s of samples) {
      for (const t of s.attempts) {
        if (!t.judgments.length && !(s.bundle_judgments || []).length) rows.push([r.name, s.sample.id, t.rep, '', '', '', '', '', '', '', t.state, t.error ? t.error.message : '', '', '']);
        for (const j of t.judgments) rows.push(jrow(r, s, t.rep, j, reviews, t));
      }
      for (const j of s.bundle_judgments || []) rows.push(jrow(r, s, '다중 프롬프트', j, reviews, null, bundleOut(s)));
    }
    return rows;
  }
  const evidenceText = (ev) => (ev || []).map((e) => (e.kind === 'format' ? `${e.path}: ${e.label} ${e.masked}` : e.kind === 'quote' ? `“${e.quote}”${e.verified === false ? ' (출력에 없음)' : ''}` : `${e.path} = ${JSON.stringify(e.value)}${e.verified === false ? ' (불일치)' : ''}`)).join('\n');
  const pct = (x) => (x == null ? '산출 불가' : `${(x * 100).toFixed(1)}%`);
  function statRows(m) {
    const rows = [['실행', '기준', '이름', '예정', '판정', '통과', '실패', '통과율(통과/(통과+실패))', '유효 판정 비율', '검토 필요', '판정 불가', '평가 오류', '미실행', '진행 중']];
    for (const { r, d, multi } of m.list) if (!(multi && m.wide)) for (const c of d.criteria) { const s = d.stats.per_criterion[c.key] || {}; rows.push([r.name, c.key, c.name, s.planned, s.judged, s.pass, s.fail, pct(s.pass_rate), pct(s.valid_ratio), s.review_required, s.not_evaluable, s.error, s.not_run, s.pending]); }
    return rows;
  }
  // 평가맵(평가부문 → 평가영역 → 평가기준)별 — 판정 단위(문항 × 평가기준, 2026-12-04: 영역 = 기준 합). 나눔 태그가 있으면 평가영역마다 그 값으로 나눈 행을 붙인다
  function mapRows(m) {
    const rows = [['실행', '평가부문', '평가영역', '평가기준', '나눔', '이름', '판정(문항×기준, 요약 줄만 문항)', '통과', '실패', '통과율(통과/(통과+실패))', '실패율', '검토 필요', '판정 불가', '평가 오류', '미실행', '진행 중']];
    const line = (r, major, area, type, split, name, s) => rows.push([r.name, major, area, type, split, name, s.samples, s.pass, s.fail, pct(s.pass_rate), pct(s.fail_rate), s.review_required, s.not_evaluable, s.error, s.not_run, s.pending]);
    for (const { r, d } of m.list) {
      const ms = d.map_stats; if (!ms) continue;
      for (const a of ms.areas) {
        if (!a.stat.samples) continue;
        const mj = a.major || '';
        line(r, mj, a.code, '', '', a.name, a.stat);
        for (const [sv, s] of Object.entries(a.split || {})) line(r, mj, a.code, '', `${ms.split_tag}: ${sv}`, a.name, s);
        for (const c of a.criteria || []) if (c.stat.samples) line(r, mj, a.code, c.key, '', c.name || '', c.stat);
      }
      for (const mj of ms.majors || []) if (mj.stat.samples) line(r, mj.name, '(평가부문 합계)', '', '', '', mj.stat);
      if (ms.outside.samples) line(r, '', '(평가맵 밖)', '', '', '', ms.outside);
      line(r, '', '문항 단위 요약(이 줄만 문항 수 — 문항마다 1건, 하나라도 실패면 실패)', '', '', '', ms.total);
    }
    return rows;
  }
  function toXlsx(m) {
    const sum = [['항목', '값']];
    for (const { r, d, snap, cutoff, multi, report } of m.list) {
      const wide = multi && m.wide, tie = multi && m.method === 'majority' ? ` · 동률 ${d.stats.total.tie || 0}` : '';
      sum.push(['실행', `${r.name} (${r.id})`], ['서비스', m.org], ['구분', `${r.mode === 'regrade' ? '재채점' : r.mode === 'historical' ? '과거 결과(파일 가져오기 — 이 서비스의 실행 아님)' : '실제 평가'}${r.demo ? ' · 데모(모의 데이터)' : ''}`], ['상태', r.status], ['대상', snap.target ? `${snap.target.name} v${snap.target.version} (서비스 버전 ${(snap.target.config || {}).service_version || '미확인'})` : ''],
        ['채점 모델', judgesText(snap, multi ? m.method : null)], ['채점 지침', `${snap.instruction.version} ${snap.instruction.hash}`], ['평가 범위', snap.scope || '출력 평가'],
        ['통계 관점', m.view === 'reviewed' ? '검토 반영 기준' : '자동 판정 기준'], ['검토 반영 시점', `검토 #${cutoff}까지`], ['샘플 · 시도 · 판정', `${d.progress.planned}시도 · ${d.stats.total.planned}판정`],
        ...(wide ? [...MV.METHODS.map((k) => { const t = report.total[k]; return [`집계 방식 · ${MV.LABEL[k]}`, `실패 ${t.fail} · 통과 ${t.pass} · 검토 필요 ${t.review} · 판정 불가 ${t.none}${k === 'majority' ? ` · 동률 ${t.tie}` : ''} · 실패율 ${rateCell(t)}(분모 ${t.denominator})`]; }), ['갈린 판정', `${report.splits.length}건`], ['사람 판정', `필요 ${report.need.total}건 · 남음 ${report.need.left}건`]]
          : [['전체 통과율', pct(d.stats.total.pass_rate)], ['유효 분모(통과+실패)', d.stats.total.denominator], ['검토 필요 · 판정 불가 · 오류 · 미실행', `${d.stats.total.review_required} · ${d.stats.total.not_evaluable} · ${d.stats.total.error} · ${d.stats.total.not_run}${tie}`]]), ['스냅샷 해시', r.snapshot_hash], ['', '']);
    }
    const crit = [['실행', '기준 ID', '버전', '이름', '목적', '분류', '판정 방식', '통과 조건', '실패 조건', '보류 조건', '필수 참고정보', '규칙', 'LLM 지침', '출처', '해시']];   // 매개변수 스키마 열 없앰(2026-12-05)
    for (const { r, criteria } of m.list) for (const c of criteria) crit.push([r.name, c.criterion_id || c.id, c.version, c.name, c.purpose, c.category, E.METHOD_KO[c.method] || c.method, c.pass_condition, c.fail_condition, c.review_condition, JSON.stringify(c.required_reference || []), c.rule ? JSON.stringify(c.rule) : '', c.llm_rubric || '', c.provenance || '', c.hash]);
    // '뜻' 열(2026-12-04 — 설정 코드만으로는 알기 어렵다는 질문)
    // 실행 설정 시트(2026-12-04 지시): B열 설정 코드의 뜻을 '항목'·'설명' 열로. 값이 묶음(JSON 객체)이면 하위 칸마다 한 줄(limits.max_target_calls 등)
    const SET_DOC = {
      repeats: ['반복 횟수', '같은 문항을 대상에 몇 번 보냈는지(1–5회). 회차마다 판정을 따로 남김. 재채점은 원 실행 응답을 그대로 씀'],
      target_concurrency: ['대상 동시 호출 수', '평가 대상(업체 서비스)에 한꺼번에 보내는 요청 수. 대상 연결의 초당 호출 한도는 따로 지킴'],
      judge_concurrency: ['채점 동시 호출 수', '채점 모델에 한꺼번에 보내는 채점 요청 수. 공급자 키의 동시 호출 상한(기본 2)도 함께 지킴'],
      limits: ['상한', '넘으면 실행이 자동으로 멈추는 안전 상한(대상 호출 수 · 채점 호출 수 · 시간)'],
      'limits.max_target_calls': ['상한 · 대상 호출', '이 실행에서 대상 서비스를 부를 수 있는 최대 횟수(재시도 포함). 비우면 계획 건수의 3배'],
      'limits.max_judge_calls': ['상한 · 채점 호출', '이 실행에서 채점 모델을 부를 수 있는 최대 횟수(재시도 포함). 비우면 계획 건수의 3배'],
      'limits.max_duration_s': ['상한 · 시간(초)', '실행이 돌 수 있는 최대 시간(초). 비우면 7200초(2시간)'],
      judge_ids: ['채점 모델', 'LLM·조건부 기준을 채점한 모델의 ID. 여러 개면 모델마다 따로 판정하고 최종 판정 규칙으로 정함'],
      judge_id: ['채점 모델', 'LLM·조건부 기준을 채점한 모델의 ID'],
      final_rule: ['최종 판정 규칙', '채점 모델이 2개 이상일 때 모델별 판정을 하나로 합치는 규칙 — any_fail 엄격 판정(하나라도 실패면 실패) · majority 다수결 · unanimous 만장일치. 모델이 1개면 그 판정 그대로'],
      instr_single: ['채점 지침 · 일반 문항', '응답 1개를 채점할 때 쓴 공통 채점 지침 버전(서비스 설정 › 채점 지침)'],
      instr_bundle: ['채점 지침 · 다중 프롬프트 문항', '여러 응답을 묶어 한 번에 채점할 때 쓴 공통 채점 지침 버전'],
      scope: ['실행 범위', '전체가 아니라 일부만 돌렸을 때의 범위. 이 설정이 없으면 데이터셋 전체를 돌림'],
      'scope.areas': ['실행 범위 · 평가영역', '이 평가영역 코드의 문항만 돌림'],
      'scope.criteria': ['실행 범위 · 평가기준', '이 평가기준(ID@버전)이 붙은 판정만 만듦'],
      'scope.sample_ids': ['실행 범위 · 문항 ID', '이 문항들만 돌림'],
      'scope.missing_from_run': ['실행 범위 · 판정 없는 문항만', '이 원 실행에서 판정이 없던(미실행·평가 오류·채점 오류) 문항·기준만 돌림'],
      'scope.text': ['실행 범위 · 요약', '실행 범위를 사람이 읽는 글로 적은 것'],
      on_judge_quota: ['채점 공급자 한도 초과 시', '평가 시작 화면 \'채점 공급자 한도 초과 시\'에서 고른 것. 언제: 같은 공급자 키에서 한도·쿼터 초과 429가 3번 이어지거나, 그냥 429가 30번 이어지거나, OpenAI·Anthropic·Gemini의 잔액·지출 한도 소진 오류가 1번 오면. 선택지 세 가지 — ① 일시정지 · 대상 호출은 계속해 응답 저장(기본) = target continue: 채점만 멈추고 업체 서비스 호출은 계속해 응답을 모아 둠, 그 채점은 판정 불가로 채우지 않고 대기로 남겨 [이어서 실행]으로 채점 ② 일시정지 · 대상 호출도 함께 중지 = target pause: 채점과 업체 서비스 호출을 모두 멈춤, 남은 문항은 [이어서 실행]으로 ③ 일시정지 안 함 = off true: 예전처럼 호출마다 최대 5번 다시 보낸 뒤 그 채점 모델은 기권(판정 불가)'],
      'on_judge_quota.target': ['한도 초과 시 · 업체 서비스 호출', 'continue = 선택지 ①(채점만 일시정지, 업체 서비스 호출은 계속해 응답 저장 — 기본) · pause = 선택지 ②(업체 서비스 호출도 함께 중지)'],
      'on_judge_quota.off': ['한도 초과 시 · 일시정지 안 함', 'true = 선택지 ③(일시정지하지 않고 재시도 5번 뒤 기권). 이 줄이 없으면 일시정지함'],
      judge_keys: ['이어서 실행 · 채점 모델별 공급자 키', '이어서 실행할 때 채점 모델마다 다른 공급자 키로 바꿔 부른 기록(채점 모델 ID → 바꾼 공급자 키)'],
      resume_base: ['이어서 실행 · 시작 때 누계', '마지막으로 이어서 실행하기 전까지 쓴 호출 수. 상한은 그 다음부터 다시 셈'],
      'resume_base.target_calls': ['이어서 실행 · 그때까지 대상 호출', '이어서 실행 전까지 대상 서비스를 부른 횟수'],
      'resume_base.judge_calls': ['이어서 실행 · 그때까지 채점 호출', '이어서 실행 전까지 채점 모델을 부른 횟수'],
      resumed_at: ['이어서 실행 · 시각', '마지막으로 이어서 실행한 시각(값은 1970-01-01부터의 밀리초)'],
      session: ['이어서 실행 · 마지막 회차', '마지막 이어서 실행의 종류 · 직전 상태 · 회차 번호 · 시각'],
      'session.kind': ['마지막 회차 · 종류', 'resume = 이어서 실행 · rejudge = 채점 오류만 다시 채점'],
      'session.prev_status': ['마지막 회차 · 직전 상태', '이어서 실행하기 직전 실행 상태(paused 일시정지 · stopped 중지 · completed_with_errors 완료(오류 있음) 등)'],
      'session.n': ['마지막 회차 · 번호', '몇 번째 이어서 실행인지'],
      'session.at': ['마지막 회차 · 시각', '그 이어서 실행을 시작한 시각(값은 1970-01-01부터의 밀리초)'],
      resumes: ['이어서 실행 기록', '이어서 실행·채점 오류 다시 채점을 한 회차마다의 기록(누가·언제·무엇을·호출 수)'],
      collect_only: ['응답만 수집', 'true면 대상 응답만 저장하고 채점(판정)은 하지 않은 실행 — 뒤에 저장 출력 재채점의 원본으로 씀'],
      reuse_responses: ['이전 실행 응답 재사용', '보낼 입력이 같은 문항은 대상을 다시 부르지 않고 이전 실행의 응답을 옮겨 씀(원 실행 · 문항 수 · 응답 수)'],
      'reuse_responses.source_run_id': ['응답 재사용 · 원 실행', '응답을 가져온 이전 실행 ID'],
      'reuse_responses.samples': ['응답 재사용 · 문항 수', '응답을 옮겨 쓴 문항 수'],
      'reuse_responses.attempts': ['응답 재사용 · 응답 수', '옮겨 쓴 응답(시도) 수'],
      target_retry_429_ms: ['대상 429 대기(밀리초)', '이 실행에서만 대상이 429(호출 한도 초과)를 주면 다시 보내기 전에 기다린 시간'],
      criteria_overrides: ['재채점 기준 버전 바꿈', '재채점에서 원 실행과 다른 버전으로 바꿔 쓴 평가기준'],
      historical: ['과거 결과', 'true면 이 서비스가 호출한 실행이 아니라 예전 응답과 판정을 파일에서 가져온 기록'],
    };
    const settings = [['실행', '설정', '값', '항목', '설명']];
    const val = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v);
    for (const { r } of m.list) {
      const snap = J(r.snapshot, {}), jn = new Map([...(snap.judges || []), ...(snap.judge ? [snap.judge] : [])].map((x) => [x.id, x.name]));
      const names = (ids) => ids.map((i) => `${i} = ${jn.get(i) || '(이름 모름)'}`).join(' · ');
      const put = (k, v, extra) => { const d = SET_DOC[k] || (k.startsWith('judge_keys.') ? ['이어서 실행 · 이 채점 모델의 공급자 키', `채점 모델 ${k.slice(11)}${jn.get(k.slice(11)) ? `(${jn.get(k.slice(11))})` : ''}을 '값' 열에 적힌 공급자 키(key_id 키 ID · key_name 키 이름)로 바꿔 부름`] : [k, '']); settings.push([r.name, k, val(v), d[0], d[1] + (extra ? (extra.startsWith('세부 값') ? `. ${extra}` : ` — 이 실행: ${extra}`) : '')]); };
      // 엑셀만 보고도 알 수 있게(2026-12-04): 묶음 값 줄에는 세부 값이 적힌 설정 이름을 직접 적고, 시각(밀리초)은 한국 시각으로 풀어 적음
      const kst = (t) => new Date(Number(t)).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false });
      const putT = (k, v) => put(k, v, /(^|\.)(at|resumed_at)$/.test(k) && Number(v) > 1e12 ? `${kst(v)} (한국 시각)` : '');
      // 2026-12-09 전 실행은 기본값(선택지 ①)이면 on_judge_quota를 저장하지 않았다 — 실제로 쓰인 기본값을 같은 자리에 보인다
      const setv = J(r.settings, {});
      const quotaMissing = !setv.on_judge_quota && !setv.collect_only;
      const setEntries = Object.entries(setv);
      if (quotaMissing) { const at = setEntries.findIndex(([k]) => k === 'instr_bundle'); setEntries.splice(at < 0 ? setEntries.length : at + 1, 0, ['on_judge_quota', { target: 'continue' }]); }
      for (const [k, v] of setEntries) {
        if (k === 'on_judge_quota' && quotaMissing) {
          put(k, v, '실행 때 기본값이라 따로 저장되지 않았던 값 — 이 실행에 실제 적용된 것은 선택지 ①(일시정지 · 대상 호출은 계속해 응답 저장). 세부 값은 이 시트 \'설정\' 열의 \'on_judge_quota.target\' 줄');
          putT('on_judge_quota.target', 'continue');
          continue;
        }
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const subs = Object.keys(v).map((k2) => `${k}.${k2}`);
          put(k, v, `세부 값은 이 시트 '설정' 열의 ${subs.map((x) => `'${x}'${SET_DOC[x] ? `(${SET_DOC[x][0]})` : ''}`).join(', ')} 줄에 하나씩 따로 적음`);
          for (const [k2, v2] of Object.entries(v)) putT(`${k}.${k2}`, v2);
        } else if (k === 'final_rule' && MV.isMulti(snap)) settings.push([r.name, k, val(v), '예전 최종 판정 규칙', '2026-12-08 전 실행에 저장된 값 — 지금은 쓰지 않음(집계 방식별 결과는 모델별 판정에서 계산)']);
        else if (k === 'resumed_at') putT(k, v);
        else put(k, v, k === 'judge_ids' && Array.isArray(v) ? names(v) : k === 'judge_id' && v ? names([v]) : '');
      }
    }
    const models = { name: '채점 모델', rows: modelRows(m), widths: [34, 10, 34, 40, 30, 28, 44, 22, 34, 18, 12, 30, 22, 44, 26, 24] };
    if (m.wide) {
      const all = resultRows(m), single = m.list.some((x) => !x.multi);
      return X.writeXlsx([{ name: '요약', rows: sum, widths: [34, 100] }, models, { name: '집계 방식별 결과', rows: methodRows(m), widths: [34, 22, 24, 44, 40] }, { name: '채점 모델 비교', rows: compareSheet(m), widths: [60] }, { name: '갈린 판정', rows: splitRows(m) },
        ...(single ? [{ name: '평가맵별 통계', rows: mapRows(m) }, { name: '기준별 통계', rows: statRows(m) }] : []),
        { name: '실패 사례', rows: [all[0], ...all.slice(1).filter((x) => x.slice(5, 8).includes('실패'))] }, { name: '전체 결과', rows: all }, { name: '기준 정의', rows: crit }, { name: '실행 설정', rows: settings, widths: [28, 34, 40, 30, 90] }]);
    }
    const all = resultRows(m), fails = [all[0], ...all.slice(1).filter((x) => x[5] === '실패' || x[6] === '실패')];
    return X.writeXlsx([{ name: '요약', rows: sum, widths: [26, 90] }, { name: '평가맵별 통계', rows: mapRows(m) }, { name: '기준별 통계', rows: statRows(m) }, { name: '실패 사례', rows: fails }, { name: '전체 결과', rows: all }, { name: '기준 정의', rows: crit }, { name: '실행 설정', rows: settings, widths: [28, 34, 40, 30, 90] }, models]);
  }
  // 확인된 인용만 노랗게 — 출력 원문에 그대로 있는 구절만
  function highlightRuns(text, ev) {
    const quotes = (ev || []).filter((e) => e.kind === 'quote' && e.verified && e.quote && text.includes(e.quote)).map((e) => e.quote);
    if (!quotes.length) return [{ text }];
    const marks = []; for (const q of quotes) { let i = text.indexOf(q); while (i >= 0) { marks.push([i, i + q.length]); i = text.indexOf(q, i + q.length); } }
    marks.sort((x, y) => x[0] - y[0]);
    const runs = []; let pos = 0;
    for (const [s, e] of marks) { if (e <= pos) continue; const st = Math.max(s, pos); if (st > pos) runs.push({ text: text.slice(pos, st) }); runs.push({ text: text.slice(st, e), highlight: '#fff2a8' }); pos = e; }
    if (pos < text.length) runs.push({ text: text.slice(pos) });
    return runs;
  }
  function toPdf(m) {
    const blocks = [];
    m.list.forEach(({ r, d, snap, criteria, samples, reviews, cutoff, multi, report }, idx) => {
      const wide = multi && m.wide;   // 다중 채점이고 집계 방식을 고르지 않음
      if (idx) blocks.push({ type: 'pagebreak' });
      const t = d.stats.total;
      blocks.push({ type: 'h1', text: `${r.name}` });
      blocks.push({ type: 'p', runs: [{ text: `${m.org}`, bold: true }, { text: `  ·  ${r.mode === 'regrade' ? '재채점(대상 호출 0회)' : r.mode === 'historical' ? '과거 결과(파일에서 가져온 예전 응답·원작성자 판정 — 이 서비스의 실행 아님)' : '실제 평가'}${r.demo ? ' · 데모(모의 데이터 — 실제 업체 결과 아님)' : ''}` }] });
      if (wide) blocks.push({ type: 'stats', items: MV.METHODS.map((k) => { const s = report.total[k]; return { label: `실패 · ${MV.LABEL[k]}`, value: String(s.fail), color: '#c62828', note: `실패율 ${rateCell(s)} (분모 ${s.denominator})` }; }) });
      else blocks.push({ type: 'stats', items: [
        { label: '전체 통과율', value: pct(t.pass_rate), note: `통과 ${t.pass} / (통과+실패) ${t.denominator}` },
        { label: '실패', value: String(t.fail), color: '#c62828' }, { label: '검토 필요', value: String(t.review_required) }, { label: '판정 불가', value: String(t.not_evaluable) },
        { label: '평가 오류', value: String(t.error) }, { label: '미실행', value: String(t.not_run) } ] });
      blocks.push({ type: 'kv', rows: [
        ['상태', `${r.status}${J(r.stop, null) ? ` — 중지 사유: ${J(r.stop, {}).reason}` : ''}`],
        ['실행 범위', `샘플 ${samples.length}개 × 회차 ${J(r.settings, {}).repeats || '원 실행'} · 시도 ${d.progress.planned} · 예정 판정 ${t.planned} · 유효 판정 비율 ${pct(t.valid_ratio)}`],
        ['시도 결과', `응답 ${d.progress.ok} · 대상 오류 ${d.progress.errors} · 결과 불명 ${d.progress.unknown} · 미실행 ${d.progress.not_started}${d.progress.late ? ` · 중지 후 도착 ${d.progress.late}` : ''}`],
        ['대상', snap.target ? `${snap.target.name} (연결 v${snap.target.version}, 서비스 버전 ${(snap.target.config || {}).service_version || '미확인'})` : ''],
        ['기준 버전', criteria.map((c) => `${c.criterion_id || c.id}@${c.version}`).join(', ')],
        ['채점 모델', snap.judge ? `${judgesText(snap, multi ? m.method : null)} · 지침 ${snap.instruction.version}` : '없음(규칙 판정만)'],
        ['통계 관점', `${m.view === 'reviewed' ? '검토 반영 기준' : '자동 판정 기준'} (검토 #${cutoff}까지 반영)`],
        ['평가 범위', snap.scope || '출력 평가'],
        ['기간', `${fmt(r.started_at || r.created_at)} → ${r.ended_at ? fmt(r.ended_at) : '진행 중'}`] ] });
      if (multi) {
        blocks.push({ type: 'h2', text: '채점 모델' });
        for (const x of d.judge_models) blocks.push({ type: 'kv', rows: [[`모델 ${x.no}`, `${x.name} (${x.model})${x.text.added ? ` · ${x.text.added}` : ''}`], ['공급자 · 키', `${x.provider_label} · ${x.text.key}`], ['실제 응답 모델', x.text.actual], ['설정', `추론 강도 ${x.text.effort} · 온도 ${x.text.temperature} · 최대 출력 ${x.text.max_output} · 시간 제한 ${x.text.timeout} · JSON 강제 ${x.text.json} · 모델 목록 ${x.text.list_version}`], ['채점 지침', x.text.instructions]] });
      }
      if (wide) {
        const cols = (t) => [{ title: t, width: 2.8 }, { title: '실패', width: 0.7 }, { title: '통과', width: 0.7 }, { title: '검토 필요', width: 0.8 }, { title: '판정 불가', width: 0.8 }, { title: '동률', width: 0.7 }, { title: '실패율', width: 1 }], line = (w, s, pre = '') => [`${pre}${w.kind === 'model' ? `모델 ${w.no} 단독: ${w.label}` : w.label}`, s.fail, s.pass, s.review, s.none, w.key === 'majority' ? s.tie : '-', rateCell(s)];
        blocks.push({ type: 'h2', text: '집계 방식별 결과' }, { type: 'table', columns: cols('집계 방식'), rows: report.rows.map((w) => line(w, report.total[w.key])), fontSize: 8.5 });
        for (const [k, t] of MV.DEFS) blocks.push({ type: 'p', text: `${k}: ${t}` });
        const ms = report.rows.filter((w) => w.kind === 'method');
        if (report.areas.length) blocks.push({ type: 'h2', text: '평가영역별 결과' }, { type: 'table', columns: cols('평가영역 · 집계 방식'), rows: report.areas.flatMap((x) => ms.map((w) => line(w, x.stats[w.key], `${x.code} ${x.name || ''}\n`))), fontSize: 8 });
        blocks.push({ type: 'h2', text: '평가기준별 결과' }, { type: 'table', columns: cols('평가기준 · 집계 방식'), rows: report.criteria.flatMap((x) => ms.map((w) => line(w, x.stats[w.key], `${x.key} ${x.name || ''}\n`))), fontSize: 8 });
      }
      if (d.map_stats && d.map_stats.areas.some((x) => x.stat.samples)) {
        const ms = d.map_stats, rowsA = [];
        const majOf = new Map((ms.majors || []).map((m) => [m.name, m])), shown = new Set();
        const mOrder = (x) => { const i = (ms.majors || []).findIndex((m) => m.name === x.major); return i < 0 ? 1e9 : i; };
        for (const a of [...ms.areas].sort((p, q) => mOrder(p) - mOrder(q))) if (a.stat.samples) {
          if (a.major && !shown.has(a.major)) { shown.add(a.major); const m = majOf.get(a.major); if (m) rowsA.push([`[${m.name}]`, m.stat.samples, m.stat.pass, m.stat.fail, pct(m.stat.pass_rate), m.stat.samples - m.stat.pass - m.stat.fail]); }
          rowsA.push([`${a.major ? '  ' : ''}${a.code}${a.name ? `\n${a.name}` : ''}`, a.stat.samples, a.stat.pass, a.stat.fail, pct(a.stat.pass_rate), a.stat.samples - a.stat.pass - a.stat.fail]);
          for (const [sv, s] of Object.entries(a.split || {})) rowsA.push([`   ${ms.split_tag} ${sv}`, s.samples, s.pass, s.fail, pct(s.pass_rate), s.samples - s.pass - s.fail]);
        }
        if (ms.outside.samples) rowsA.push(['평가맵 밖', ms.outside.samples, ms.outside.pass, ms.outside.fail, pct(ms.outside.pass_rate), ms.outside.samples - ms.outside.pass - ms.outside.fail]);
        blocks.push({ type: 'h2', text: (ms.majors || []).length ? '평가부문·평가영역별 통계' : '평가영역별 통계' });
        blocks.push({ type: 'table', columns: [{ title: (ms.majors || []).length ? '평가부문 · 평가영역' : '평가영역', width: 2.6 }, { title: '판정', width: 0.7 }, { title: '통과', width: 0.7 }, { title: '실패', width: 0.7 }, { title: '통과율', width: 1 }, { title: '그 밖(검토·불가·오류·미실행)', width: 1.6 }], rows: rowsA, fontSize: 8.5 });
        blocks.push({ type: 'p', text: '판정 단위(문항 × 평가기준)입니다. 평가기준마다 그 기준으로 판정한 문항을 1건으로 세고(같은 기준의 회차는 하나로 — 하나라도 실패면 실패), 평가영역은 그 아래 평가기준의 합, 평가부문은 그 평가영역들의 합입니다. 평가기준별 수치는 XLSX의 평가맵별 통계 시트에 있습니다.' });
      }
      if (!wide) { blocks.push({ type: 'h2', text: '기준별 통계' });
      blocks.push({ type: 'table', columns: [{ title: '기준', width: 2.4 }, { title: '예정', width: 0.7 }, { title: '통과', width: 0.7 }, { title: '실패', width: 0.7 }, { title: '통과율', width: 1 }, { title: '검토 필요', width: 0.8 }, { title: '판정 불가', width: 0.8 }, { title: '오류', width: 0.7 }, { title: '미실행', width: 0.8 }],
        rows: d.criteria.map((c) => { const s = d.stats.per_criterion[c.key] || {}; return [`${c.key}\n${c.name}`, s.planned, s.pass, s.fail, pct(s.pass_rate), s.review_required, s.not_evaluable, s.error, s.not_run]; }), fontSize: 8.5 });
      blocks.push({ type: 'p', text: '통과율 = 통과 ÷ (통과 + 실패). 검토 필요·판정 불가·오류·미실행은 분모에서 빠지며 위 표에 따로 적었습니다. 분모가 0이면 산출 불가입니다.' }); }
      // 실패 사례
      const failures = [];
      for (const s of samples) for (const tt of s.attempts) for (const j of tt.judgments) { const v = E.effectiveVerdict(wide && j.multi ? { ...j, verdict: j.multi.methods.any_fail } : j, reviews.get(j.id), m.view); if (v === 'fail') failures.push({ s, tt, j }); }
      blocks.push({ type: 'pagebreak' });
      blocks.push({ type: 'h2', text: `실패 사례 (${failures.length}건${wide ? ' — 엄격 판정 기준' : ''})` });
      if (!failures.length) blocks.push({ type: 'p', text: '이 통계 관점에서 실패로 판정된 사례가 없습니다.' });
      for (const { s, tt, j } of failures) {
        const c = criteria.find((x) => `${x.criterion_id || x.id}@${x.version}` === j.criterion_key) || {};
        const out = tt.response ? tt.response.normalized : {};
        blocks.push({ type: 'h2', text: `${s.sample.id} · ${j.criterion_key} · ${tt.rep}회차` });
        blocks.push({ type: 'box', fill: '#e8f5e9', label: '질문(대상 입력)', text: JSON.stringify(s.sample.input, null, 2) });
        blocks.push({ type: 'kv', rows: [['실행 조건', `${r.name} · ${snap.target ? snap.target.name : ''} · 응답 ${tt.response ? tt.response.id : '-'} (${tt.response ? tt.response.raw_hash.slice(0, 19) : ''})`], ['적용 기준', `${c.name || ''} — 통과: ${c.pass_condition || ''} / 실패: ${c.fail_condition || ''}`], ['판정 사유', wide && j.multi ? `${MV.METHODS.map((k) => `${MV.LABEL[k]}: ${VK[j.multi.methods[k]]}`).join(' · ')}\n${j.votes.map((v) => `${v.judge_name}: ${VK[v.model_verdict === 'error' ? 'not_evaluable' : v.model_verdict] || ''} — ${v.abstain_reason || v.reason || ''}`).join('\n')}` : (m.method ? oneReason(j).reason : j.reason) || ''], ['근거', evidenceText(m.method ? oneReason(j).evidence : j.evidence) || (j.meta && j.meta.missing && j.meta.missing.length ? `누락된 기대 항목: ${j.meta.missing.join(', ')}` : '없음')], ['사람 검토', j.reviews.filter((v) => v.seq <= cutoff).map((v) => `${v.by} ${fmt(v.at)} ${{ confirm: '확인', correct: '정정', hold: '보류' }[v.action]}${v.verdict ? `→${VK[v.verdict]}` : ''} ${v.reason || ''}`).join('\n') || '없음']] });
        blocks.push({ type: 'box', fill: '#f5f5f5', label: '실제 출력(text) — 노란색은 확인된 문제 구절', runs: highlightRuns(String(out.text || '(text 없음)'), j.evidence) });
        if (out.structured != null) blocks.push({ type: 'code', text: JSON.stringify(out.structured, null, 2).slice(0, 20000) });
      }
      // 뒤: 기준 정의 · 전체 결과 · 실행 설정 · 제한 사항과 추적 ID
      blocks.push({ type: 'pagebreak' });
      blocks.push({ type: 'h2', text: '기준 정의' });
      for (const c of criteria) blocks.push({ type: 'kv', rows: [['기준', `${c.criterion_id || c.id}@${c.version} ${c.name}`], ['목적', c.purpose], ['판정 방식', E.METHOD_KO[c.method] || c.method], ['통과 · 실패 · 보류', `${c.pass_condition}\n${c.fail_condition}\n${c.review_condition}`], ['규칙', c.rule ? JSON.stringify(c.rule) : '-'], ['LLM 지침', c.llm_rubric || '-'], ['필수 참고정보', (c.required_reference || []).join(', ') || '-'], ['출처', c.provenance || ''], ['해시', c.hash || '']] });
      blocks.push({ type: 'h2', text: '전체 결과' });
      const rows = wide ? wideRows({ view: m.view, list: [{ r, d, samples, reviews, multi }] }).slice(1).map((x) => [x[1], x[2], `${x[3]}@${x[4]}`, x[5], x[6], x[7], x[8]])
        : resultRows({ method: m.method, list: [{ r, d, samples, reviews }] }).slice(1).map((x) => [x[1], x[2], `${x[3]}@${x[4]}`, x[5], x[6], x[7], x[10] + (x[11] ? `\n${x[11]}` : '')]);
      if (wide) blocks.push({ type: 'table', columns: [{ title: '문항', width: 1.4 }, { title: '회차', width: 0.9 }, { title: '평가기준', width: 2 }, ...MV.METHODS.map((k) => ({ title: MV.LABEL[k], width: 1.1 })), { title: '갈린 유형', width: 1 }], rows, fontSize: 7.5 });
      else blocks.push({ type: 'table', columns: [{ title: '샘플', width: 1.1 }, { title: '회차', width: 0.5 }, { title: '기준', width: 1.6 }, { title: '자동', width: 0.8 }, { title: '검토 반영', width: 0.8 }, { title: '사유', width: 3 }, { title: '시도', width: 1 }], rows, fontSize: 7.5 });
      blocks.push({ type: 'h2', text: '실행 설정' });
      blocks.push({ type: 'code', text: JSON.stringify(J(r.settings, {}), null, 2) });
      blocks.push({ type: 'h2', text: '제한 사항과 추적 ID' });
      blocks.push({ type: 'kv', rows: [['실행 ID', r.id], ['스냅샷 해시', r.snapshot_hash || ''], ['원 실행(재채점)', r.source_run_id || '-'], ['채점 지침 해시', snap.instruction.hash], ['평가 범위', `${snap.scope || '출력 평가'} — 대상이 도구 실행·검색 기록을 주지 않으면 그 과정을 수행했다고 추정하지 않음`],
        ['재현성', '설정·버전 고정은 평가 절차 추적을 위한 것이며 대상 모델이나 LLM 채점 결과가 매번 같다는 보장은 아님'], ['반복 회차', '회차별 판정을 그대로 보존하며 다수결로 합치지 않음'], ...(r.demo ? [['데모', '이 실행은 모의 대상·모의 데이터로 만든 결과이며 실제 업체 호출 통계에 포함되지 않음']] : [])] });
    });
    return renderPdf({ title: m.list.length === 1 ? m.list[0].r.name : `${m.org} 평가 보고서`, footer: `AgentTA · ${m.org} · ${m.list.map((x) => x.r.id).join(', ')}`, author: 'AgentTA', blocks });
  }
  const fmt = (t) => (t ? new Date(t).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : '');
  function createExport(email, sid, body) {
    const ids = (Array.isArray(body.run_ids) ? body.run_ids : [body.run_id]).filter(Boolean).slice(0, 10);
    if (!ids.length) throw bad('내보내기 실행 선택');
    const fmtK = body.format; if (!['pdf', 'xlsx', 'json'].includes(fmtK)) throw bad('형식은 pdf·xlsx·json');
    // 확정된 결과(2026-12-04)는 언제나 검토 반영 기준 — 통과·실패만
    const view = body.view === 'reviewed' || ids.every((rid) => { const x = get('SELECT final, snapshot FROM runs WHERE id=?', rid) || {}; return x.final && !MV.isMulti(J(x.snapshot, {})); }) ? 'reviewed' : 'auto';
    // 다중 채점 실행(2026-12-08): method가 없거나 'all'이면 모델별 판정·세 집계 방식 모두, 하나를 고르면 그 결과만
    const method = body.method && body.method !== 'all' ? String(body.method) : null;
    if (method) for (const rid of ids) { const sn = J((get('SELECT snapshot FROM runs WHERE id=? AND org_id=?', rid, svc.access(email, sid, 'export').org_id) || {}).snapshot, {}); if (MV.isMulti(sn) && ![...MV.METHODS, ...sn.judges.map((x) => `model:${x.id}`)].includes(method)) throw bad('집계 방식은 any_fail·majority·unanimous 또는 이 실행의 채점 모델(model:ID)'); }
    const m = exportModel(email, sid, ids, view, method);
    const buf = fmtK === 'json' ? Buffer.from(JSON.stringify(toJson(m), null, 2)) : fmtK === 'xlsx' ? toXlsx(m) : toPdf(m);
    const id = newId('exp'), file = `${id}.${fmtK}`;
    fs.writeFileSync(path.join(EXPORT_DIR, file), buf, { mode: 0o600 });
    exec('INSERT INTO exports VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, m.a.org_id, S(ids), fmtK, view, email, Date.now(), file, buf.length, Math.max(0, ...m.list.map((x) => x.cutoff)), m.list.map((x) => x.r.snapshot_hash).join(','));
    store.audit(m.a.org_id, email, 'export.create', ids.join(','), `${fmtK} ${view}${method ? ` ${method}` : ''} ${buf.length}B`);
    return { id, format: fmtK, size: buf.length, view, download: `/api/eval/v1/orgs/${sid}/exports/${id}/download` };
  }
  function download(email, sid, id) {
    const a = svc.access(email, sid, 'export');
    const r = get('SELECT * FROM exports WHERE id=? AND org_id=?', id, a.org_id); if (!r) throw NF();
    store.audit(a.org_id, email, 'export.download', id);
    const runName = (get('SELECT name FROM runs WHERE id=?', J(r.run_ids, [])[0]) || {}).name || 'report';
    return { buf: fs.readFileSync(path.join(EXPORT_DIR, r.file)), format: r.format, name: `${runName.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}.${r.format}` };
  }

  // 공통 채점참고정보 → 줄 목록(칸마다, 값이 같은 평가기준끼리 묶음)
  function commonRows(common) {
    const c = RF.normCommon(common), out = [];
    for (const [k, v] of Object.entries(c.all)) out.push({ key: k, value: v, all: true, criteria: [] });
    const groups = new Map();
    for (const [cid, m] of Object.entries(c.by)) for (const [k, v] of Object.entries(m)) { const g = `${k}\u0000${E.canonical(v)}`; if (!groups.has(g)) groups.set(g, { key: k, value: v, all: false, criteria: [] }); groups.get(g).criteria.push(cid); }
    return [...out, ...[...groups.values()].sort((x, y) => x.key.localeCompare(y.key))];
  }
  // ================= 평가 데이터셋 내려받기 =================
  // 가져오기와 같은 모양(JSON 평가 묶음 · XLSX 템플릿 세 시트)이라 받은 파일을 그대로 다시 가져올 수 있다.
  // 기준은 샘플이 연결한 기준 ID@버전만 넣는다. 지운 샘플은 뺀다. 권한은 보고서 내보내기와 같은 'export'.
  function datasetBundle(email, sid, dsId) {
    const a = svc.access(email, sid, 'export');
    const d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(dsId || ''), a.org_id); if (!d) throw NF();
    const samples = all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0 ORDER BY sample_id', d.id).map(store.rowSample)
      .map((x) => B.stripJudge(x).sample)   // 내려받기에는 예전 판정 방식 칸을 넣지 않는다(2026-11-24)
      .map((x) => ({ id: x.sample_id, input: x.input, ...(x.prompts ? { prompts: x.prompts } : {}), ...(x.area ? { area: x.area } : {}), reference: x.reference, ...(x.reference_by_criterion ? { reference_by_criterion: x.reference_by_criterion } : {}), checks: x.checks.map((c) => ({ criterion_id: c.criterion_id, criterion_version: c.criterion_version })), metadata: x.metadata }));
    const ref = store.datasetRef(d), common = RF.normCommon(ref.common), hasRef = ref.fields.length || Object.keys(common.all).length || Object.keys(common.by).length || samples.some((x) => x.reference_by_criterion);
    const keys = new Set(samples.flatMap((x) => x.checks.map((c) => `${c.criterion_id}@${c.criterion_version}`)));
    const criteria = all('SELECT criterion_id, version, body FROM criteria WHERE org_id=? ORDER BY criterion_id, version', a.org_id)
      .filter((c) => keys.has(`${c.criterion_id}@${c.version}`)).map((c) => { const b = { id: c.criterion_id, version: c.version, ...J(c.body, {}) }; delete b.parameters_schema; return b; });   // 매개변수 스키마는 내보내지 않음(2026-12-05)
    const key = E.ID_RE.test(d.key || '') ? d.key : E.ID_RE.test(d.name || '') ? d.name : d.id;
    return { a, d, bundle: { schema_version: hasRef ? '1.4.0' : samples.some((x) => x.prompts) ? '1.3.0' : samples.some((x) => x.area) ? '1.2.0' : '1.0.0', dataset: { id: key, version: '1.0.0', name: d.name, description: d.description || `AgentTA 평가 데이터셋 '${d.name}' 내려받기 (${new Date().toISOString().slice(0, 10)})`, synthetic: !!d.synthetic,
      ...(hasRef ? { reference_fields: ref.fields.map(RF.cleanField), reference_common: common } : {}) }, criteria, samples } };
  }
  const READABLE_KEYS = ['query', 'question', 'input', 'utterance', 'text', 'prompt', 'source_text'];
  const readableOf = (input) => { for (const k of READABLE_KEYS) if (typeof (input || {})[k] === 'string') return input[k]; const v = Object.values(input || {}).find((x) => typeof x === 'string'); return v || ''; };
  function datasetFile(email, sid, dsId, format) {
    const fmtK = format === 'xlsx' ? 'xlsx' : 'json';
    const { a, d, bundle } = datasetBundle(email, sid, dsId);
    let buf;
    if (fmtK === 'json') buf = Buffer.from(JSON.stringify(bundle, null, 2));
    else {
      const crit = [Object.keys(CRIT_COLS).filter((h) => CRIT_COLS[h] !== 'parameters_schema')];
      for (const c of bundle.criteria) crit.push([c.id, c.version, c.name || '', c.purpose || '', c.category || '', c.method || '', c.pass_condition || '', c.fail_condition || '', c.review_condition || '', JSON.stringify(c.required_reference || []), c.rule ? JSON.stringify(c.rule) : '', c.llm_rubric || '', c.provenance || '']);
      const anyP = bundle.samples.some((x) => x.prompts), anyRB = bundle.samples.some((x) => x.reference_by_criterion);
      const smp = [['예시 묶음', '샘플 ID', '평가영역', '입력 문장(읽기 전용)', '대상 입력 JSON', '채점 참고정보 JSON', ...(anyRB ? ['평가기준별 채점 참고정보 JSON'] : []), '언어', '출처', '태그 JSON', ...(anyP ? ['호출 방식', '반복 호출 횟수'] : [])]];
      const chk = [[...Object.keys(CHECK_COLS)]];
      const prm = [['샘플 ID', '순서', '프롬프트 ID', '이름', '기준 프롬프트(원본)', '대상 입력 JSON']];
      const ckeys = DF.choiceKeys(bundle.dataset.reference_fields || []);
      for (const x0 of bundle.samples) {
        const x = DF.mapSample(x0, ckeys, DF.namesText), p = x.prompts || null;
        // 평가영역 열은 area 칸만(태그로 대신 읽는 영역은 넣지 않음 — 다시 가져오면 칸이 채워지므로)
        smp.push([d.name, x.id, x.area ? CAT.areaName(x.area) : '', readableOf(x.input), JSON.stringify(x.input), JSON.stringify(x.reference || {}), ...(anyRB ? [x.reference_by_criterion ? JSON.stringify(x.reference_by_criterion) : ''] : []), (x.metadata || {}).language || '', (x.metadata || {}).source || '', JSON.stringify((x.metadata || {}).tags || []),
          ...(anyP ? [p && p.mode ? (P_MODE_KO[p.mode] || p.mode) : '', p && p.repeat != null ? p.repeat : ''] : [])]);
        for (const c of x.checks || []) chk.push([x.id, c.criterion_id, c.criterion_version]);
        if (p && Array.isArray(p.items)) p.items.forEach((it, i) => prm.push([x.id, i + 1, it.id, it.label || '', it.anchor ? '기준 프롬프트(원본)' : '', JSON.stringify(it.input || {})]));
      }
      // 채점참고정보 시트(2026-12-05): 칸 정의 · 공통 채점참고정보(값이 같은 평가기준끼리 한 줄)
      const ds = bundle.dataset, rf = [['칸 이름', '표시 이름', '설명', '값 형식', '구분']], rc = [['칸 이름', '값 JSON', '적용 평가기준']];
      for (const f of ds.reference_fields || []) rf.push([f.key, f.label || '', f.desc || '', RF.TYPES[f.type] || f.type, RF.KINDS[f.kind] || f.kind]);
      for (const row of commonRows(ds.reference_common)) rc.push([row.key, ckeys.includes(row.key) && typeof DF.namesText(row.value) === 'string' ? DF.namesText(row.value) : JSON.stringify(row.value), row.all ? ALL_CRIT : row.criteria.join(', ')]);
      buf = X.writeXlsx([{ name: SHEETS.criteria, rows: crit }, { name: SHEETS.samples, rows: smp }, { name: SHEETS.checks, rows: chk }, ...(anyP ? [{ name: PROMPT_SHEET, rows: prm }] : []),
        ...(ds.reference_fields ? [{ name: REF_FIELD_SHEET, rows: rf, widths: [26, 20, 60, 12, 18] }, { name: REF_COMMON_SHEET, rows: rc, widths: [26, 80, 50] }] : [])]);
    }
    store.audit(a.org_id, email, 'dataset.download', d.id, `${d.name} ${fmtK} 샘플 ${bundle.samples.length} · 기준 ${bundle.criteria.length} · ${buf.length}B`);
    return { buf, format: fmtK, name: `${String(d.name).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}.${fmtK}` };
  }

  // 서비스를 지울 때 그 서비스의 내보내기·가져오기 파일도 지운다(파일 이름 성분만 받아 폴더 밖으로 못 나감)
  function dropFiles({ exports = [], imports = [] } = {}) {
    let n = 0;
    const rm = (dir, name) => { const f = path.join(dir, path.basename(String(name))); if (path.dirname(f) !== dir) return; try { fs.unlinkSync(f); n++; } catch {} };
    for (const f of exports) rm(EXPORT_DIR, f);
    for (const id of imports) rm(IMPORT_DIR, `${id}.json`);
    return n;
  }
  return { receive, getImport, commit, templateFile, createExport, download, fromXlsx, toJson, dropFiles, datasetBundle, datasetFile };
}

module.exports = { createIO };
