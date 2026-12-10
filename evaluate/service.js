'use strict';
// evaluate/service.js — 서비스(저장 단위: 조직)·역할 권한, 기준·샘플·연결·실행의 업무 규칙. HTTP를 모른다(http.js가 부른다).
// 모든 조회·변경은 서비스(조직) 범위 안에서만 한다. 권한이 없으면 존재 여부도 알리지 않는다(404).
const E = require('./engine.js');
const A = require('./adapters.js');
const demo = require('./demo.js');
const DF = require('./detect.js');   // 형식 탐지기(2026-12-08)
const R2 = require('./rules2.js');   // 판정 규칙 JSON v2(2026-12-02)
const CAT = require('./catalog.js');
const RF = require('./refs.js');   // 채점참고정보(2026-12-05 — 매개변수를 합침)

const ROLES = ['admin', 'evaluator', 'reviewer', 'viewer', 'support'];
const ROLE_KO = { admin: '서비스 관리자', evaluator: '평가자', reviewer: '검수자', viewer: '조회자', support: '지원 접근(임시)' };
class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const NF = () => new HttpError(404, '찾을 수 없음');
const FORBID = (what) => new HttpError(403, `권한 없음: ${what}`);
const bad = (message, extra) => new HttpError(422, message, extra);
const str = (v, n = 500) => String(v == null ? '' : v).trim().slice(0, n);

function createService(store, runner, { onGraph = () => {} } = {}) {
  const { all, get, run: exec, J, S, newId, tx } = store;
  const refOfDataset = (id) => store.datasetRef(get('SELECT ref_fields, ref_common FROM datasets WHERE id=?', String(id || '')) || {});
  const now = () => Date.now();

  // ---------- 권한 ----------
  function memberships(email) {
    return all('SELECT * FROM members WHERE email=? AND (expires_at IS NULL OR expires_at > ?)', email, now()).map(store.rowMember);
  }
  function memberOf(org_id, email) {
    const m = store.rowMember(get('SELECT * FROM members WHERE org_id=? AND email=? AND (expires_at IS NULL OR expires_at > ?)', org_id, email, now()));
    return m || null;
  }
  // 권한 표(PRD §5). 위임 플래그: flags.connections(평가자), flags.review(평가자), flags.export(조회자)
  function can(m, perm) {
    if (!m) return false;
    const r = m.role, f = m.flags || {};
    switch (perm) {
      case 'members': return r === 'admin';
      case 'connections': return r === 'admin' || (r === 'evaluator' && !!f.connections);
      case 'write': return r === 'admin' || r === 'evaluator';
      case 'run': return r === 'admin' || r === 'evaluator';
      case 'view': return ROLES.includes(r);
      case 'review': return r === 'admin' || r === 'reviewer' || (r === 'evaluator' && !!f.review);
      case 'export': return r === 'admin' || r === 'evaluator' || r === 'reviewer' || (r === 'viewer' && !!f.export);
      case 'usage': return r === 'admin' || (r === 'evaluator' && !!f.connections);
    }
    return false;
  }
  // 서비스 접근 — 없거나 구성원이 아니면 404. 프로젝트 단계는 없다(2026-11-20): 서비스의 구성원은 그 서비스 전체를 본다
  function access(email, org_id, perm = 'view') {
    const o = get('SELECT * FROM orgs WHERE id=?', String(org_id || ''));
    if (!o) throw NF();
    const m = memberOf(o.id, email);
    if (!m) throw NF();
    if (!can(m, perm)) throw FORBID(perm);
    if (m.role === 'support') store.audit(o.id, email, 'support.access', perm, `목적: ${m.purpose || ''}`);
    return { org_id: o.id, org: store.rowOrg(o), member: m, email };
  }
  function orgAccess(email, org_id, perm = 'view') {
    const o = get('SELECT * FROM orgs WHERE id=?', String(org_id || ''));
    if (!o) throw NF();
    const m = memberOf(o.id, email);
    if (!m) throw NF();
    if (!can(m, perm)) throw FORBID(perm);
    return { org: store.rowOrg(o), member: m, email };
  }

  // ---------- 나 · 조직 ----------
  function me(email) {
    const ms = memberships(email);
    const orgs = ms.map((m) => {
      const o = store.rowOrg(get('SELECT * FROM orgs WHERE id=?', m.org_id)); if (!o) return null;
      const perms = Object.fromEntries(['members', 'connections', 'write', 'run', 'review', 'export', 'usage'].map((k) => [k, can(m, k)]));
      return { id: o.id, name: o.name, demo: o.demo, suspended: o.settings.suspended ? { reason: o.settings.suspended.reason, at: o.settings.suspended.at } : null, role: m.role, role_label: ROLE_KO[m.role], perms, expires_at: m.expires_at };
    }).filter(Boolean);
    return { email, orgs };
  }
  function createOrg(email, { name, demo: isDemo = false }) {
    const nm = str(name, 80); if (!nm) throw bad('서비스 이름 필요');
    const oid = newId('org');
    tx(() => {
      exec('INSERT INTO orgs (id, name, created_by, created_at, settings, demo) VALUES (?,?,?,?,?,?)', oid, nm, email, now(), S({ max_concurrent_runs: 3, allow_internal: [], monthly_limits: {}, retention_days: 90 }), isDemo ? 1 : 0);
      exec('INSERT INTO members (org_id, email, role, flags, added_by, added_at) VALUES (?,?,?,?,?,?)', oid, email, 'admin', S({}), email, now());
    });
    store.audit(oid, email, 'org.create', nm);
    onGraph();
    return { org_id: oid };
  }
  function orgDetail(email, org_id) {
    const { org, member } = orgAccess(email, org_id, 'view');
    const out = { id: org.id, name: org.name, demo: org.demo, role: member.role };
    if (can(member, 'members')) {
      out.settings = org.settings;
      out.members = all('SELECT * FROM members WHERE org_id=? ORDER BY added_at', org.id).map(store.rowMember).map((m) => ({ ...m, expired: m.expires_at != null && m.expires_at <= now(), role_label: ROLE_KO[m.role] }));
    }
    return out;
  }
  function updateOrgSettings(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    const s = { ...org.settings };
    if (body.name != null) { const n = str(body.name, 80); if (n) exec('UPDATE orgs SET name=? WHERE id=?', n, org.id); }
    if (Array.isArray(body.allow_internal)) s.allow_internal = body.allow_internal.map((x) => str(x, 120)).filter(Boolean).slice(0, 50);
    if (body.max_concurrent_runs != null) s.max_concurrent_runs = Math.max(1, Math.min(10, Number(body.max_concurrent_runs) || 3));
    if (body.monthly_limits && typeof body.monthly_limits === 'object') s.monthly_limits = { target_calls: posInt(body.monthly_limits.target_calls), judge_calls: posInt(body.monthly_limits.judge_calls) };
    if (body.max_target_concurrency != null) s.max_target_concurrency = Math.max(1, Math.min(16, Number(body.max_target_concurrency) || 4));
    if (body.retention_days != null) s.retention_days = Math.max(1, Math.min(3650, Number(body.retention_days) || 90));
    // 다중 채점(2026-11-24): 기본 채점 모델 목록(여러 개)과 기본 최종 판정 규칙 — 실행 설정의 처음 값
    if (Array.isArray(body.default_judges)) {
      const ids = [...new Set(body.default_judges.map((x) => str(x, 80)).filter(Boolean))];
      for (const jid of ids) if (!get('SELECT 1 FROM judges WHERE id=? AND org_id=? AND deleted=0', jid, org.id)) throw bad(`채점 모델 ${jid}이(가) 이 서비스에 없음`);
      s.default_judges = ids;
    }
    if (body.response_format != null) Object.assign(s, rfVersioned(s, String(body.response_format).slice(0, 20000).trim(), email));   // 응답 형식 설명(2026-11-24) — 버전 기록(2026-12-02)
    if (body.default_final_rule != null) { const k = String(body.default_final_rule); if (!require('./council.js').RULES[k]) throw bad('최종 판정 규칙은 any_fail · majority · unanimous'); s.default_final_rule = k; }
    // 평가영역 적용 여부(2026-11-24): [{ area: 내부 코드, status: applied·notApplicable·notEvaluated, reason }] — 비적용이면 사유 필수
    if (Array.isArray(body.area_scope)) {
      const out = [], seen = new Set();
      for (const x of body.area_scope.slice(0, 200)) {
        const ar = str(x && x.area, 20), st = x && x.status;
        if (!CAT.isArea(ar)) throw bad(`평가영역 '${ar}'이(가) 공통 표준 목록에 없음`);
        if (!['applied', 'notApplicable', 'notEvaluated'].includes(st)) throw bad(`평가영역 ${ar}의 적용 여부는 applied·notApplicable·notEvaluated`);
        if (seen.has(ar)) continue; seen.add(ar);
        const reason = str(x.reason, 300);
        if (st === 'notApplicable' && !reason) throw bad(`평가영역 ${CAT.areaName(ar)}: 비적용 시 사유 입력 필요`);
        out.push({ area: ar, status: st, ...(reason ? { reason } : {}) });
      }
      s.area_scope = out;
    }
    exec('UPDATE orgs SET settings=? WHERE id=?', S(s), org.id);
    store.audit(org.id, email, 'org.settings', org.name, s);
    onGraph();
    return s;
  }
  const posInt = (v) => (v === '' || v == null ? null : Math.max(0, Math.floor(Number(v) || 0)) || null);
  function upsertMember(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    const who = str(body.email, 200).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(who) && who !== 'ana') throw bad('이메일 형식 오류');
    const role = body.role; if (!ROLES.includes(role) || role === 'support') throw bad('역할은 admin·evaluator·reviewer·viewer');
    if (who === email && role !== 'admin' && get("SELECT COUNT(*) n FROM members WHERE org_id=? AND role='admin'", org.id).n <= 1) throw bad('마지막 서비스 관리자의 역할은 변경 불가');
    const flags = { connections: !!(body.flags && body.flags.connections), review: !!(body.flags && body.flags.review), export: !!(body.flags && body.flags.export) };
    exec(`INSERT INTO members (org_id, email, role, flags, added_by, added_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(org_id, email) DO UPDATE SET role=excluded.role, flags=excluded.flags, expires_at=NULL, purpose=NULL`, org.id, who, role, S(flags), email, now());
    store.audit(org.id, email, 'member.set', who, { role, flags });
    return orgDetail(email, org_id);
  }
  function removeMember(email, org_id, who) {
    const { org } = orgAccess(email, org_id, 'members');
    const m = memberOf(org.id, who);
    if (m && m.role === 'admin' && get("SELECT COUNT(*) n FROM members WHERE org_id=? AND role='admin'", org.id).n <= 1) throw bad('마지막 서비스 관리자는 제외 불가');
    exec('DELETE FROM members WHERE org_id=? AND email=?', org.id, who);
    store.audit(org.id, email, 'member.remove', who);
    return who === email ? { ok: true, left: true } : orgDetail(email, org_id);   // 스스로 빠지면 더는 볼 수 없다
  }
  // 지원 목적 예외 접근 — 대상·목적·기간이 기록되고, 그 사람의 모든 열람이 감사에 남는다
  function grantSupport(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    const who = str(body.email || 'ana', 200).toLowerCase();
    const purpose = str(body.purpose, 300); if (!purpose) throw bad('지원 목적 입력 필요');
    const days = Math.max(1, Math.min(30, Number(body.days) || 3));
    if (memberOf(org.id, who) && memberOf(org.id, who).role !== 'support') throw bad('이미 구성원인 사람에게는 지원 접근 부여 불가');
    exec(`INSERT INTO members (org_id, email, role, flags, purpose, expires_at, added_by, added_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(org_id, email) DO UPDATE SET role='support', purpose=excluded.purpose, expires_at=excluded.expires_at`, org.id, who, 'support', S({}), purpose, now() + days * 86400000, email, now());
    store.audit(org.id, email, 'support.grant', who, { purpose, days });
    return orgDetail(email, org_id);
  }
  // 서비스 삭제 — 서비스 관리자만, 서비스 이름을 그대로 적어야 지운다. 대기·진행·중지 중인 실행이 있으면 거부(먼저 중지).
  // 지우는 것: 서비스·구성원·기준·샘플·연결(비밀 값 포함)·채점 모델·실행·응답·판정·검토·평가맵·사용량·내보내기/가져오기 기록.
  // 남기는 것: 감사 기록(누가 언제 무엇을 했는지, 원문 없음)과 삭제 기록 한 줄. 파일(내보내기·가져오기)은 index.js가 io.dropFiles로 지운다.
  function deleteOrg(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    if (str(body && body.confirm, 200) !== org.name) throw bad('확인용 서비스 이름 불일치');
    const active = get("SELECT COUNT(*) n FROM runs WHERE org_id=? AND (status IN ('queued','running','stopping') OR json_extract(judge_add,'$.status') IN ('running','stopping'))", org.id).n;
    if (active) throw new HttpError(409, `대기·진행 중인 실행 ${active}건이 있어 삭제 불가 — 실행 기록에서 먼저 중지 필요`);
    const n = (sql) => get(sql, org.id).n;
    const deleted = { runs: n('SELECT COUNT(*) n FROM runs WHERE org_id=?'), criteria: n('SELECT COUNT(*) n FROM criteria WHERE org_id=?'),
      samples: n('SELECT COUNT(*) n FROM samples WHERE org_id=?'), targets: n('SELECT COUNT(*) n FROM targets WHERE org_id=?'),
      judges: n('SELECT COUNT(*) n FROM judges WHERE org_id=?'), members: n('SELECT COUNT(*) n FROM members WHERE org_id=?') };
    const owners = [...all('SELECT id FROM targets WHERE org_id=?', org.id), ...all('SELECT id FROM judges WHERE org_id=?', org.id)].map((r) => r.id);
    const files = { exports: all('SELECT file FROM exports WHERE org_id=?', org.id).map((r) => r.file).filter(Boolean), imports: all('SELECT id FROM imports WHERE org_id=?', org.id).map((r) => r.id) };
    tx(() => {
      for (const t of ['run_samples', 'run_criteria', 'attempts', 'judgments', 'reviews', 'run_events', 'judge_votes', 'judge_add_votes', 'final_tallies']) exec(`DELETE FROM ${t} WHERE run_id IN (SELECT id FROM runs WHERE org_id=?)`, org.id);
      exec('DELETE FROM sample_history WHERE sample_row IN (SELECT id FROM samples WHERE org_id=?)', org.id);
      exec('DELETE FROM target_versions WHERE target_id IN (SELECT id FROM targets WHERE org_id=?)', org.id);
      for (const t of ['responses', 'runs', 'samples', 'dataset_versions', 'datasets', 'criterion_tests', 'criteria', 'targets', 'judges', 'exports', 'imports', 'eval_maps', 'usage', 'members']) exec(`DELETE FROM ${t} WHERE org_id=?`, org.id);
      exec('DELETE FROM orgs WHERE id=?', org.id);
    });
    for (const o of owners) store.secrets.drop(o);
    store.audit(org.id, email, 'org.delete', org.name, deleted);
    onGraph();
    return { ok: true, name: org.name, deleted, files };
  }
  function usage(email, org_id) {
    const { org } = orgAccess(email, org_id, 'usage');
    return { limits: org.settings.monthly_limits || {}, months: all('SELECT * FROM usage WHERE org_id=? ORDER BY month DESC LIMIT 12', org.id),
      note: '토큰 수는 공급자가 사용량을 돌려준 호출만 집계 · 계측 없는 호출은 미측정으로 별도 집계(0원으로 간주하지 않음)' };
  }
  function auditLog(email, org_id, limit = 200) {
    const { org } = orgAccess(email, org_id, 'members');
    return all('SELECT * FROM audit WHERE org_id=? ORDER BY at DESC LIMIT ?', org.id, Math.min(1000, limit));
  }

  // ---------- 평가기준 ----------
  const critBody = (c) => { const o = {}; for (const k of E.CRIT_KEYS) if (c[k] !== undefined && k !== 'id' && k !== 'version') o[k] = c[k]; return o; };
  const contractOf = (c) => { const o = { id: c.criterion_id, version: c.version }; for (const k of E.CRIT_KEYS) if (k !== 'id' && k !== 'version' && c[k] !== undefined) o[k] = c[k]; return o; };
  function findCrit(org_id) {
    const m = new Map(all('SELECT * FROM criteria WHERE org_id=?', org_id).map((r) => [`${r.criterion_id}@${r.version}`, store.rowCrit(r)]));
    return (id, v) => m.get(`${id}@${v}`) || null;
  }
  function listCriteria(email, sid) {
    const a = access(email, sid);
    const rows = all('SELECT * FROM criteria WHERE org_id=? ORDER BY criterion_id, created_at', a.org_id).map(store.rowCrit);
    const links = new Map(), areasOf = new Map();   // 기준 버전 → 연결 문항 수, 그 문항들의 표준 평가영역(평가영역:평가기준 = N:N)
    // 기준의 평가영역 = 그 기준을 쓰는 문항들의 평가영역(계산 — 온톨로지 관계 아님, 2026-11-24 지시 4). area 칸·태그로 읽은 수를 따로 센다
    for (const s of all("SELECT checks, area, json_extract(metadata, '$.tags') AS tags FROM samples WHERE org_id=? AND deleted=0", a.org_id)) {
      const { area: ac, src } = CAT.areaOfSample({ area: s.area, tags: J(s.tags, []) });
      for (const c of J(s.checks, [])) { const k = `${c.criterion_id}@${c.criterion_version}`; links.set(k, (links.get(k) || 0) + 1); if (ac) { if (!areasOf.has(k)) areasOf.set(k, new Map()); const m = areasOf.get(k); const v = m.get(ac) || { n: 0, field: 0, tag: 0 }; v.n++; v[src]++; m.set(ac, v); } }
    }
    const areaList = (k) => [...(areasOf.get(k) || new Map())].sort((x, y) => x[0].localeCompare(y[0])).map(([code, v]) => ({ code, name: CAT.areaName(code), samples: v.n, from_field: v.field, from_tag: v.tag }));
    // 작성자(담당자, 2026-11-24): owner 칸이 있으면 그것, 없으면(예전 버전) 원작성자 문구에서 읽어 표시만
    // 기준의 평가영역(2026-12-05): 분류(category)가 표준 평가영역 코드면 그 영역 하나(평가기준 1 → 평가영역 1).
    //   아니면(기업 코드) 예전처럼 문항의 영역으로 계산. areas = 이 기준을 쓰는 문항들의 영역(다른 영역 문항에도 쓰이는지 보여 주기용)
    const areaOfCrit = (c) => { const k = c.category != null ? String(c.category).trim() : ''; return k && CAT.isArea(k) ? { code: k, name: CAT.areaName(k), from: 'category' } : null; };
    return rows.map((c) => { const ow = require('./instructions.js').ownerOf(c); return { ...c, owner_display: ow.owner, owner_inferred: ow.inferred, linked_samples: links.get(`${c.criterion_id}@${c.version}`) || 0, area: areaOfCrit(c), areas: areaList(`${c.criterion_id}@${c.version}`), check: E.checkCriterion(contractOf(c), { customFormats: customFormats(a.org_id) }) }; });
  }
  function saveCriterion(email, sid, body, rowId) {
    const a = access(email, sid, 'write');
    const c = { ...body, id: str(body.id || body.criterion_id, 80), version: str(body.version || '1.0.0', 20) };
    if (!Array.isArray(c.required_reference)) c.required_reference = [];
    // 매개변수 스키마 없앰(2026-12-05) — 값은 데이터셋 채점참고정보, 형식은 칸 정의로. 스키마의 필수 값은 필수 참고정보로 옮긴다
    if (E.isObj(c.parameters_schema) && Array.isArray(c.parameters_schema.required)) c.required_reference = [...new Set([...c.required_reference, ...c.parameters_schema.required.map(String)])];
    delete c.parameters_schema;
    for (const k of ['llm_rubric', 'rule', 'hybrid_policy', 'owner', 'judge_instr_single', 'judge_instr_bundle']) if (c[k] === '' || c[k] === null || (typeof c[k] === 'string' && !c[k].trim() && k !== 'llm_rubric')) delete c[k];
    if (typeof c.owner === 'string') c.owner = c.owner.trim();
    if (c.method === 'rule') { delete c.judge_instr_single; delete c.judge_instr_bundle; }
    // 개정·복제(2026-11-24): 폼에서 '초안 저장'을 눌렀을 때만 만든다. 작성자(담당자)·변경 사유 필수
    let deriveOrigin = null;
    if (!rowId && body.derive_from) {
      const src = get('SELECT * FROM criteria WHERE id=? AND org_id=?', String(body.derive_from), a.org_id); if (!src) throw bad('개정·복제할 원본 기준이 없음');
      if (!c.owner) throw bad('작성자(담당자) 입력 필요');
      if (!str(body.change_reason, 300)) throw bad('변경 사유 입력 필요');
      deriveOrigin = body.derive_mode === 'clone' ? `clone:${src.criterion_id}@${src.version}` : 'revision';
      if (body.derive_mode !== 'clone' && c.id !== src.criterion_id) throw bad('개정은 같은 기준 ID로만 — 다른 ID는 [복제] 사용');
    }
    if (c.method !== 'hybrid') delete c.hybrid_policy; else c.hybrid_policy = R2.isV2(c.rule) ? 'fail_first' : 'rule_pass_else_llm';   // 규칙 v2는 fail_first(2026-12-02)
    if (c.method === 'llm') delete c.rule;
    if (c.method === 'rule') delete c.llm_rubric;
    const contract = {}; for (const k of E.CRIT_KEYS) if (c[k] !== undefined) contract[k] = c[k];
    if (!E.ID_RE.test(contract.id)) throw bad('기준 ID 형식 오류(영문으로 시작, 영문·숫자·._- 80자 이내)');
    if (!E.SEMVER.test(contract.version)) throw bad('버전은 1.0.0 형식');
    const chk = E.checkCriterion(contract, { customFormats: customFormats(a.org_id) });
    const fe = chk.errors.filter((e) => /^(detect_format|types|default_types)/.test(e.message));   // 형식 탐지의 유형 이름은 초안도 저장하지 않고 알림(2026-12-08 지시 — 다른 오류는 예전처럼 초안 저장 뒤 발행에서 막음)
    if (fe.length) throw bad(`형식 탐지 규칙 오류: ${fe[0].message}`, { errors: fe });
    if (rowId) {
      const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
      if (cur.status !== 'draft') throw bad('발행된 기준은 수정 불가 — [개정]으로 새 버전 생성');
      if ((cur.criterion_id !== contract.id || cur.version !== contract.version) && get('SELECT 1 FROM criteria WHERE org_id=? AND criterion_id=? AND version=? AND id<>?', a.org_id, contract.id, contract.version, rowId)) throw bad(`이미 있는 기준 ID·버전: ${contract.id}@${contract.version}`);
      exec('UPDATE criteria SET criterion_id=?, version=?, body=?, hash=?, change_reason=? WHERE id=?', contract.id, contract.version, S(critBody(contract)), E.hashOf(contract), str(body.change_reason, 300), rowId);
      store.audit(a.org_id, email, 'criterion.edit', `${contract.id}@${contract.version}`);
      onGraph();
      return { row: rowId, check: chk };
    }
    if (get('SELECT 1 FROM criteria WHERE org_id=? AND criterion_id=? AND version=?', a.org_id, contract.id, contract.version)) throw bad(`이미 있는 기준 ID·버전: ${contract.id}@${contract.version}`);
    const row = newId('crit');
    exec('INSERT INTO criteria VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', row, a.org_id, contract.id, contract.version, 'draft', S(critBody(contract)), E.hashOf(contract), email, str(body.change_reason, 300) || '새 기준', deriveOrigin || str(body.origin, 60) || 'own', now(), null);
    store.audit(a.org_id, email, 'criterion.create', `${contract.id}@${contract.version}`);
    onGraph();
    return { row, check: chk };
  }
  function publishCriterion(email, sid, rowId, { acknowledge_warnings = false, move_samples = false } = {}) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    if (cur.status !== 'draft') throw bad('이미 발행된 버전');
    const c = store.rowCrit(cur), chk = E.checkCriterion(contractOf(c), { customFormats: customFormats(a.org_id) });
    if (chk.errors.length) throw bad('발행 불가 — 수정 필요 항목 있음', { errors: chk.errors });
    if (chk.warnings.length && !acknowledge_warnings) throw bad('발행 전 확인 필요 항목 있음', { warnings: chk.warnings, need_ack: true });
    exec("UPDATE criteria SET status='published', published_at=?, hash=? WHERE id=?", now(), E.hashOf(contractOf(c)), rowId);
    store.audit(a.org_id, email, 'criterion.publish', `${c.criterion_id}@${c.version}`, chk.warnings.length ? { acknowledged: chk.warnings } : '');
    const moved = move_samples ? moveSamples(email, a.org_id, c.criterion_id, c.version) : 0;
    onGraph();
    return { ok: true, moved };
  }
  // 발행본 → 새 초안 버전(개정) 또는 다른 ID로 복제
  function deriveCriterion(email, sid, rowId, { mode, new_id, change_reason }) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const c = store.rowCrit(cur);
    let id = c.criterion_id, version;
    if (mode === 'clone') {
      id = str(new_id, 80) || `${c.criterion_id}-COPY`;
      version = '1.0.0';
    } else {
      const vs = all('SELECT version FROM criteria WHERE org_id=? AND criterion_id=?', a.org_id, id).map((r) => r.version.split('.').map(Number));
      const [ma, mi] = vs.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]).pop();
      version = `${ma}.${mi + 1}.0`;
    }
    const body = { ...contractOf(c), id, version };
    if (mode === 'clone') body.provenance = `${c.criterion_id}@${c.version}을(를) 복제해 수정 중 — 복제만으로 검증된 기준이 아님`;
    return saveCriterion(email, sid, { ...body, change_reason: str(change_reason, 300) || (mode === 'clone' ? `${c.criterion_id}@${c.version} 복제` : `${c.version} 개정`), origin: mode === 'clone' ? `clone:${c.criterion_id}@${c.version}` : 'revision' });
  }
  // 응답 형식 설명(서비스 공통 1개, 2026-11-24): 연결 설정 › 평가 대상에서. 연결 관리 권한
  // 응답 형식 설명 버전 기록(2026-12-02): settings.response_format_versions [{n, text, at, by}] — 문안이 바뀔 때마다 새 번호. 처음 바꿀 때 지금 문안이 있으면 1번으로 먼저 남긴다.
  //   실행 스냅샷은 그때 문안 전문과 번호(response_format_version)를 갖는다
  function rfVersioned(st, text, by) {
    const vs = Array.isArray(st.response_format_versions) ? st.response_format_versions.slice() : [];
    const cur = String(st.response_format || '').trim();
    if (!vs.length && cur) vs.push({ n: 1, text: cur, at: st.response_format_at || null, by: st.response_format_by || null, note: '버전 기록 전 문안' });
    if (vs.length && vs[vs.length - 1].text === text) return { response_format: text, response_format_versions: vs, response_format_version: vs[vs.length - 1].n };
    const n = (vs.length ? vs[vs.length - 1].n : 0) + 1, at = now();
    vs.push({ n, text, at, by });
    return { response_format: text, response_format_versions: vs, response_format_version: n, response_format_at: at, response_format_by: by };
  }
  function getResponseFormat(email, org_id) { const { org } = orgAccess(email, org_id); const vs = org.settings.response_format_versions || [];
    return { response_format: String(org.settings.response_format || ''), updated_at: org.settings.response_format_at || null, updated_by: org.settings.response_format_by || null, version: org.settings.response_format_version || (vs.length ? vs[vs.length - 1].n : null), versions: vs.map((x) => ({ n: x.n, at: x.at, by: x.by, chars: (x.text || '').length, note: x.note })) }; }
  function saveResponseFormat(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'connections');
    const v = String(body.response_format == null ? '' : body.response_format); if (v.length > 20000) throw bad('응답 형식 설명은 20,000자까지');
    const st = { ...org.settings, ...rfVersioned(org.settings, v.trim(), email) }; exec('UPDATE orgs SET settings=? WHERE id=?', S(st), org.id);
    store.audit(org.id, email, 'service.response_format', v.trim() ? `${v.trim().length}자` : '(비움)');
    return getResponseFormat(email, org_id);
  }
  // 개정·복제 폼 채우기(2026-11-24) — 서버에는 아무것도 만들지 않는다. 저장은 saveCriterion(derive_from)
  function derivePrefill(email, sid, rowId, q) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const c = store.rowCrit(cur), mode = q.mode === 'clone' ? 'clone' : 'revise';
    let id = c.criterion_id, version = '1.0.0';
    if (mode === 'revise') {
      const vs = all('SELECT version FROM criteria WHERE org_id=? AND criterion_id=?', a.org_id, id).map((r) => r.version.split('.').map(Number));
      const [ma, mi] = vs.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]).pop(); version = `${ma}.${mi + 1}.0`;
    } else id = str(q.new_id, 80) || `${c.criterion_id}-COPY`;
    const body = { ...contractOf(c), id, version };
    if (mode === 'clone') body.provenance = `${c.criterion_id}@${c.version}을(를) 복제해 수정 중 — 복제만으로 검증된 기준이 아님`;
    if (!body.owner) body.owner = require('./instructions.js').ownerOf(c).owner || '';
    return { mode, from: { row: c._row || rowId, criterion_id: c.criterion_id, version: c.version }, criterion: { ...body, criterion_id: id } };
  }
  // 기준 상세 '채점 프롬프트'(2026-11-24): 서비스 공통 지침 + 이 기준(편집 중 값 포함) + 예시 문항 → 실제로 나갈 system·user(호출 없음)
  const CRIT_PROMPT_KEYS = ['llm_rubric', 'judge_instr_single', 'judge_instr_bundle', 'pass_condition', 'fail_condition', 'review_condition', 'name', 'purpose', 'category'];
  function critWithDraft(c, draft) { const x = { ...c }; if (E.isObj(draft)) for (const k of CRIT_PROMPT_KEYS) if (typeof draft[k] === 'string') x[k] = draft[k]; return x; }
  function criterionPrompt(email, sid, rowId, body) {
    const a = access(email, sid);
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const kind = body.kind === 'bundle' ? 'bundle' : 'single';
    const crit = critWithDraft(store.rowCrit(cur), body.draft);
    if (crit.method === 'rule') throw bad('규칙 판정 기준은 채점 모델 미사용');
    const base = resolveInstr(a.org_id, kind, currentInstrIds(a.org_id)[kind]);
    const m = instrMessages(a.org_id, kind, base, body.sample_row, null, { crit, applyCrit: true });
    return { kind, service_instruction: { name: base.name, version: base.version, edit: base.edit }, instruction: m.instruction, parts: m.parts, system: m.system, user: m.user, sample_id: m.sample_id, criterion: m.criterion, source: m.source, response_format: m.response_format };
  }
  // 기준 상세의 예시 문항 목록: 이 기준 ID에 연결된 문항(이 버전 먼저), 다중 프롬프트 여부·저장된 응답 여부
  function criterionSamples(email, sid, rowId) {
    const a = access(email, sid);
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const B = require('./bundle.js');
    const answered = new Set(all("SELECT DISTINCT a.sample_id FROM attempts a JOIN runs r ON r.id=a.run_id WHERE r.org_id=? AND a.state='responded'", a.org_id).map((x) => x.sample_id));
    const out = [];
    for (const r of all('SELECT * FROM samples WHERE org_id=? AND deleted=0 ORDER BY sample_id', a.org_id)) {
      const lines = J(r.checks, []).filter((c) => c.criterion_id === cur.criterion_id); if (!lines.length) continue;
      const sm = store.rowSample(r);
      out.push({ row: r.id, id: r.sample_id, bundle: B.isBundle(sm), stored: answered.has(r.sample_id), this_version: lines.some((c) => c.criterion_version === cur.version), versions: [...new Set(lines.map((c) => c.criterion_version))] });
    }
    return out.sort((x, y) => (y.this_version - x.this_version) || (y.stored - x.stored) || x.id.localeCompare(y.id)).slice(0, 500);
  }
  // 발행 때 연결 문항 옮기기(2026-11-24): 같은 기준 ID의 다른 버전에 연결된 문항 → 이 버전. 문항은 새 버전(이력), 과거 실행은 그대로
  function moveCandidates(org_id, criterion_id, version) {
    return all('SELECT * FROM samples WHERE org_id=? AND deleted=0', org_id).filter((r) => { const L = J(r.checks, []).filter((c) => c.criterion_id === criterion_id); return L.length && L.some((c) => c.criterion_version !== version); });
  }
  function moveSamples(email, org_id, criterion_id, version) {
    let moved = 0;
    tx(() => { for (const cur of moveCandidates(org_id, criterion_id, version)) {
      const old = J(cur.checks, []); const keep = old.find((c) => c.criterion_id === criterion_id && c.criterion_version === version);
      const first = old.find((c) => c.criterion_id === criterion_id);
      const checks = []; let placed = false;
      for (const c of old) {
        if (c.criterion_id !== criterion_id) { checks.push(c); continue; }
        if (placed) continue;
        checks.push(keep || { ...first, criterion_version: version }); placed = true;
      }
      const v = cur.version + 1, sm = { ...store.rowSample(cur), checks };
      exec('UPDATE samples SET checks=?, version=?, updated_at=? WHERE id=?', S(checks), v, now(), cur.id);
      exec('INSERT INTO sample_history VALUES (?,?,?,?,?)', cur.id, v, S({ id: sm.sample_id, input: sm.input, reference: sm.reference, checks, metadata: sm.metadata, status: sm.status, ...(sm.prompts ? { prompts: sm.prompts } : {}), ...(sm.area ? { area: sm.area } : {}) }), email, now());
      moved++;
    } });
    if (moved) store.audit(org_id, email, 'sample.move_criterion', `${criterion_id}@${version}`, `${moved}개`);
    return moved;
  }
  function publishInfo(email, sid, rowId) {
    const a = access(email, sid);
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const c = store.rowCrit(cur), chk = E.checkCriterion(contractOf(c), { customFormats: customFormats(a.org_id) });
    const cand = moveCandidates(a.org_id, cur.criterion_id, cur.version);
    const byVer = {}; for (const r of cand) for (const x of J(r.checks, [])) if (x.criterion_id === cur.criterion_id && x.criterion_version !== cur.version) byVer[x.criterion_version] = (byVer[x.criterion_version] || 0) + 1;
    return { row: rowId, criterion_id: cur.criterion_id, version: cur.version, name: c.name, status: cur.status, errors: chk.errors, warnings: chk.warnings, move: { samples: cand.length, from_versions: byVer } };
  }
  // 여러 초안 한 번에 발행(+ 문항 옮기기). 하나라도 오류면 그 기준만 건너뛰고 결과에 적는다
  function bulkPublish(email, sid, body) {
    const a = access(email, sid, 'write');
    const sv = (v) => String(v || '0.0.0').split('.').map(Number);
    const meta = new Map(all('SELECT id, criterion_id, version FROM criteria WHERE org_id=?', a.org_id).map((x) => [x.id, x]));
    // 같은 기준의 여러 버전을 함께 발행하면 낮은 버전부터 — 문항은 마지막(높은) 버전으로 옮겨진다
    const rows = (Array.isArray(body.rows) ? body.rows.slice(0, 500) : []).map(String).sort((x, y) => { const p = meta.get(x) || {}, q = meta.get(y) || {}; if (p.criterion_id !== q.criterion_id) return String(p.criterion_id || '').localeCompare(String(q.criterion_id || '')); const u = sv(p.version), w = sv(q.version); return u[0] - w[0] || u[1] - w[1] || u[2] - w[2]; });
    const results = [];
    for (const r of rows) {
      try { const x = publishCriterion(email, sid, String(r), { acknowledge_warnings: !!body.acknowledge_warnings, move_samples: !!body.move_samples }); results.push({ row: r, ok: true, moved: x.moved || 0 }); }
      catch (e) { results.push({ row: r, ok: false, error: e.message, need_ack: !!(e.data && e.data.need_ack), warnings: (e.data && e.data.warnings) || [], errors: (e.data && e.data.errors) || [] }); }
    }
    store.audit(a.org_id, email, 'criterion.bulk_publish', `${results.filter((x) => x.ok).length}/${rows.length}`, body.move_samples ? '문항 옮기기' : '');
    return { results, published: results.filter((x) => x.ok).length, moved: results.reduce((n, x) => n + (x.moved || 0), 0) };
  }
  function deleteCriterion(email, sid, rowId) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    if (cur.status !== 'draft') throw bad('발행된 기준은 삭제 불가(실행 기록이 참조)');
    exec('DELETE FROM criteria WHERE id=?', rowId);
    store.audit(a.org_id, email, 'criterion.delete', `${cur.criterion_id}@${cur.version}`);
    onGraph();
    return { ok: true };
  }
  // 시험 판정 — 담당자가 넣은 출력에 기준 하나를 적용한다(운영 통계와 무관)
  async function trialJudge(email, sid, rowId, body) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    if (body.sample_row) return trialOnSample(a, critWithDraft(store.rowCrit(cur), body.draft), body);
    const c = critWithDraft(store.rowCrit(cur), body.draft);
    const output = normalizeTrialOutput(body.output);
    // 채점참고정보(2026-12-05): 넣은 채점참고정보가 곧 유효값(옛 시험 사례의 매개변수는 같은 칸으로 합침) — 칸 구분은 없으니 모두 LLM 채점 주입값
    const eff = { ...(E.isObj(body.reference) ? body.reference : {}), ...(E.isObj(body.parameters) ? body.parameters : {}) };
    const sample = { input: E.isObj(body.input) ? body.input : {}, reference: eff };
    const check = { criterion_id: c.criterion_id, criterion_version: c.version, parameters: eff };
    const stages = [];
    let sig = null, rx = null;   // rx = 규칙 v2 결과(형식 탐지로 걸린 값 가림 · 미결정 사유)
    if (c.method !== 'llm' && R2.isV2(c.rule)) {   // 규칙 v2(2026-12-02): 실행과 같은 순서
      const x = R2.evaluate(c.rule, { output, input: sample.input, reference: eff, params: eff });
      stages.push({ stage: 'rule', version: 2, decided_by: x.decided_by, verdict: x.verdict || null, matched: x.matched, hints: x.hints.map((h) => h.id), results: x.results, ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      if (x.decided) return { verdict: x.verdict, reason: x.reason, evidence: x.evidence, stages, decided_by: x.decided_by };
      if (c.method === 'rule') return { verdict: x.held ? 'review_required' : 'not_evaluable', reason: `${x.held ? '정규식 시간 제한 초과로 규칙 판정을 내리지 않음 — 사람 확인 필요' : '규칙으로 미결정'}${x.undecided_note || ''}`, stages, decided_by: 'none' };
      if (x.hints.length) sig = R2.signals({ hints: x.hints, output, input: sample.input });
      rx = x;
    } else if (c.method !== 'llm') {
      const r = E.applyRule(c, check, output); stages.push({ stage: 'rule', ...r });
      if (c.method === 'rule' || r.verdict !== 'fail') return { ...r, verdict: r.verdict, stages };
    }
    const judge = judgeFor(a.org_id, body.judge_id);
    if (!judge) return { verdict: 'error', reason: '채점 모델 선택 필요', stages };
    try {
      // 기준 시험 채점도 이 서비스의 지금 개별 판정 지침으로(2026-11-24)
      const insT = I.forCriterion('single', resolveInstr(a.org_id, 'single', currentInstrIds(a.org_id).single), c);   // 기준 전용 지침이 있으면 그것
      const rf = responseFormatOf(a.org_id);
      const msgs = { system: sig ? insT.system : I.withoutSignals(insT.system), user: E.judgeMessages(c, check, sample, output, A.masker(judge), I.judgeView, { ref2: true, ...(rf ? { response_format: rf } : {}), ...(sig ? { rule_signals: sig } : {}) }).user };
      const res = await A.callJudge(judge, msgs, { secrets: store.secrets.get(judge.secret_owner || judge.key_id || judge.id), policy: orgPolicy(a.org_id), criterion: c, check, sample, output });
      if (!judge.demo) store.addUsage(a.org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
      if (res.abstain) return { verdict: 'not_evaluable', reason: PV.abstainReason(res.abstain), evidence: [], stages, judge: { name: judge.name, model: res.model, demo: judge.demo } };
      const v = E.verifyJudge(res.text, output);
      if (v.formatError) return { verdict: 'error', reason: v.formatError, stages, raw: (rx ? rx.scrub : String)(String(res.text).slice(0, 2000)) };
      const mk = rx ? rx.scrub : (y) => y;
      stages.push({ stage: 'llm', verdict: v.verdict, reason: mk(v.reason) });
      return { ...mk(v), reason: `${mk(v.reason)}${(rx && rx.undecided_note) || ''}`, stages, judge: { name: judge.name, model: res.model, demo: judge.demo } };
    } catch (e) { return { verdict: 'error', reason: e.message, stages }; }
  }
  // 연결 문항으로 시험 판정(2026-11-24): 그 문항의 저장된 응답(다중 프롬프트면 응답 묶음)으로 채점 모델 1회. 결과는 저장하지 않음
  async function trialOnSample(a, c, body) {
    const B = require('./bundle.js');
    if (c.method === 'rule') throw bad('규칙 판정 기준은 채점 모델 미사용 — 출력 입력 후 시험 필요');
    const judge = judgeFor(a.org_id, body.judge_id); if (!judge) throw bad('채점 모델 선택 필요');
    const sm = store.rowSample(get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', String(body.sample_row), a.org_id)); if (!sm) throw bad('문항 선택 필요');
    const kind = B.isBundle(sm) ? 'bundle' : 'single';
    const base = resolveInstr(a.org_id, kind, currentInstrIds(a.org_id)[kind]);
    const m = instrMessages(a.org_id, kind, base, body.sample_row, judge, { crit: c, applyCrit: true });
    if (!m.has_stored) throw bad('이 문항은 저장된 응답이 없어 시험 판정 불가 — 한 번 실행한 문항 선택 필요');
    const stages = [];
    let rx = null;
    if (c.method === 'hybrid' && R2.isV2(c.rule)) {   // 규칙 v2(2026-12-02): 규칙이 정하면 LLM을 부르지 않음(실행과 같음)
      const x = R2.evaluate(c.rule, { ...(kind === 'bundle' ? { outputs: m._outputs.map((o) => ({ prompt_id: o.prompt_id, rep: o.rep, anchor: o.anchor, input: o.input, output: o.output })) } : { output: m._output }), input: (m._s || {}).input || {}, reference: m._eff || {}, params: m._eff || {} });
      stages.push({ stage: 'rule', version: 2, decided_by: x.decided_by, verdict: x.verdict || null, matched: x.matched, hints: x.hints.map((h) => h.id), results: x.results, ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      if (x.decided) return { verdict: x.verdict, reason: x.reason, evidence: x.evidence, stages, kind, sample_id: m.sample_id, source: m.source, decided_by: x.decided_by };
      rx = x;
      // 규칙 신호 = 확인 결과(규칙 전용값으로 계산, 2026-12-05 2차) + 걸린 hint — 실행과 같음
      const sig = R2.signals({ hints: x.hints, rule: (m.ref && m.ref.rule) || {}, ...(kind === 'bundle' ? { outputs: m._outputs } : { output: m._output }), input: (m._s || {}).input || {} });
      if (sig) m.system = m._ins.system;   // 규칙 신호가 있으면 지침의 신호 설명 포함(1.3.0)
      if (sig) m.user = `${m.user}\n\n<rule_signals>\n${sig}\n</rule_signals>`;   // 영어 안내 줄은 뺌(2026-12-02 — 지침 1.3.0 잠금 부분에 같은 뜻)
    } else if (kind === 'single' && c.method === 'hybrid') {   // 조건부: 규칙이 통과면 LLM을 부르지 않음(실행과 같음)
      const r = E.applyRule(c, m._ck.c, m._output); stages.push({ stage: 'rule', ...r });
      if (r.verdict !== 'fail') return { ...r, stages, kind, sample_id: m.sample_id, source: m.source };
    }
    const res = await A.callJudge(judge, { system: m.system, user: m.user }, { secrets: store.secrets.get(judge.secret_owner || judge.key_id || judge.id), policy: orgPolicy(a.org_id), criterion: c, check: m._ck.c, sample: m._s, output: m._output, outputs: m._outputs });
    if (!judge.demo) store.addUsage(a.org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
    const v = kind === 'bundle' ? B.verifyJudgeBundle(res.text, m._outputs) : E.verifyJudge(res.text, m._output);
    store.audit(a.org_id, a.email || '', 'criterion.trial_sample', `${c.criterion_id}@${c.version}`, { sample: m.sample_id, kind, judge: judge.display_name || judge.name });
    if (res.abstain) return { verdict: 'not_evaluable', reason: PV.abstainReason(res.abstain), evidence: [], stages, kind, sample_id: m.sample_id, source: m.source, instruction: m.instruction, judge: { name: judge.display_name || judge.name, model: res.model, demo: judge.demo } };
    if (v.formatError) return { verdict: 'error', reason: v.formatError, stages, kind, sample_id: m.sample_id, raw: (rx ? rx.scrub : String)(String(res.text).slice(0, 2000)) };
    const mk = rx ? rx.scrub : (y) => y;
    stages.push({ stage: 'llm', verdict: v.verdict, reason: mk(v.reason) });
    return { ...mk(v), reason: `${mk(v.reason)}${(rx && rx.undecided_note) || ''}`, stages, kind, sample_id: m.sample_id, source: m.source, instruction: m.instruction, judge: { name: judge.display_name || judge.name, model: res.model, demo: judge.demo }, outputs: kind === 'bundle' ? m._outputs.map((o) => ({ prompt_id: o.prompt_id, label: o.label, rep: o.rep })) : undefined };
  }
  function normalizeTrialOutput(o) {
    if (E.isObj(o) && ('text' in o || 'structured' in o)) return { text: typeof o.text === 'string' ? o.text : '', structured: o.structured ?? null };
    if (typeof o === 'string') { const t = o.trim(); if (/^[{[]/.test(t)) { try { return { text: '', structured: JSON.parse(t) }; } catch {} } return { text: o, structured: null }; }
    return { text: '', structured: o ?? null };
  }
  // 라벨 확인 세트 — 통과·실패·모호 예시를 저장해 두고 기준 수정 전후를 비교한다
  function listTests(email, sid, criterion_id) {
    const a = access(email, sid);
    return all('SELECT * FROM criterion_tests WHERE org_id=? AND criterion_id=? ORDER BY created_at', a.org_id, criterion_id).map((t) => ({ ...t, output: J(t.output), reference: { ...J(t.reference, {}), ...J(t.parameters, {}) }, parameters: undefined }));   // 옛 시험 사례의 매개변수는 채점참고정보로 합쳐 보임(2026-12-05)
  }
  function addTest(email, sid, criterion_id, body) {
    const a = access(email, sid, 'write');
    if (!['pass', 'fail', 'review_required'].includes(body.expected)) throw bad('기대 판정은 pass·fail·review_required');
    const id = newId('ctest');
    exec('INSERT INTO criterion_tests VALUES (?,?,?,?,?,?,?,?,?,?)', id, a.org_id, str(criterion_id, 80), str(body.label, 120) || body.expected, body.expected, S(body.output ?? ''), S({ ...(E.isObj(body.reference) ? body.reference : {}), ...(E.isObj(body.parameters) ? body.parameters : {}) }), S({}), email, now());
    return { id };
  }
  function deleteTest(email, sid, testId) { const a = access(email, sid, 'write'); exec('DELETE FROM criterion_tests WHERE id=? AND org_id=?', testId, a.org_id); return { ok: true }; }
  async function runTests(email, sid, rowId, body) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM criteria WHERE id=? AND org_id=?', rowId, a.org_id); if (!cur) throw NF();
    const tests = listTests(email, sid, cur.criterion_id);
    const results = [];
    for (const t of tests) {
      const r = await trialJudge(email, sid, rowId, { output: t.output, reference: t.reference, parameters: t.parameters, judge_id: body.judge_id });
      results.push({ id: t.id, label: t.label, expected: t.expected, got: r.verdict, reason: r.reason, agree: r.verdict === t.expected });
    }
    return { version: cur.version, total: results.length, agree: results.filter((r) => r.agree).length, results };
  }

  // ---------- 평가 데이터셋 · 샘플 ----------
  function listDatasets(email, sid) {
    const a = access(email, sid);
    const find = findCrit(a.org_id);
    return all('SELECT * FROM datasets WHERE org_id=? ORDER BY created_at', a.org_id).map((d0) => {
      const ref = store.datasetRef(d0), d = { ...d0 }; delete d.ref_fields; delete d.ref_common;
      const ss = all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0', d.id).map(store.rowSample);
      const st = { ready: 0, blocked: 0, draft: 0 };
      for (const s of ss) st[E.readiness(s, find, ref).state]++;
      const v = get('SELECT n, hash, created_at FROM dataset_versions WHERE dataset_id=? ORDER BY n DESC LIMIT 1', d.id);
      // 확정 결과(2026-12-04): 이 데이터셋을 채점해 확정한 실행 중 가장 최근
      const fr = get("SELECT id, name, final FROM runs WHERE org_id=? AND dataset_id=? AND final IS NOT NULL ORDER BY json_extract(final,'$.at') DESC LIMIT 1", a.org_id, d.id);
      return { ...d, synthetic: !!d.synthetic, sample_count: ss.length, states: st, ref_counts: { fields: ref.fields.length, common: Object.keys(ref.common.all || {}).length + new Set(Object.values(ref.common.by || {}).flatMap((m) => Object.keys(m))).size }, latest_version: v || null, final_run: fr ? { id: fr.id, name: fr.name, ...(({ at, by, pass, fail, dataset_version, methods }) => ({ at, by, pass, fail, dataset_version, ...(methods ? { methods } : {}) }))(JSON.parse(fr.final)) } : null };
    });
  }
  function createDataset(email, sid, body) {
    const a = access(email, sid, 'write');
    const name = str(body.name, 100); if (!name) throw bad('묶음 이름 필요');
    const key = str(body.key || '', 80) || name;
    if (get('SELECT 1 FROM datasets WHERE org_id=? AND key=?', a.org_id, key)) throw bad(`같은 이름의 평가 데이터셋이 있음: ${key}`);
    const id = newId('ds');
    exec('INSERT INTO datasets (id, org_id, key, name, description, synthetic, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)', id, a.org_id, key, name, str(body.description, 500), body.synthetic ? 1 : 0, email, now());
    store.audit(a.org_id, email, 'dataset.create', name);
    onGraph();
    return { id };
  }
  function snapshotDataset(dataset_id) {
    const ss = all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0 ORDER BY sample_id', dataset_id).map(store.rowSample);
    // 채점참고정보(2026-12-05): 평가기준별 문항 값·칸 정의·공통값이 있을 때만 해시에 넣는다(없는 데이터셋은 예전 해시 그대로)
    const ref = refOfDataset(dataset_id), hasRef = ref.fields.length || Object.keys(ref.common.all || {}).length || Object.keys(ref.common.by || {}).length;
    const list = ss.map((s) => ({ id: s.sample_id, input: s.input, reference: s.reference, ...(s.reference_by_criterion ? { reference_by_criterion: s.reference_by_criterion } : {}), checks: s.checks, metadata: s.metadata, status: s.status }));
    return { samples: ss, hash: E.hashOf(hasRef ? { samples: list, ref } : list) };
  }
  // 버전 확정 — 내용이 같으면 마지막 버전을 그대로 쓴다
  function confirmDatasetVersion(email, a, dataset_id, label) {
    const d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', dataset_id, a.org_id); if (!d) throw NF();
    const snap = snapshotDataset(d.id);
    const last = get('SELECT * FROM dataset_versions WHERE dataset_id=? ORDER BY n DESC LIMIT 1', d.id);
    if (last && last.hash === snap.hash) return { ...last, reused: true };
    const n = (last ? last.n : 0) + 1, vid = newId('dsv');
    exec('INSERT INTO dataset_versions VALUES (?,?,?,?,?,?,?,?,?)', vid, d.id, a.org_id, n, str(label, 100) || `v${n}`, snap.hash, snap.samples.length, email, now());
    store.audit(a.org_id, email, 'dataset.version', d.name, `v${n} ${snap.samples.length}샘플`);
    return { id: vid, n, hash: snap.hash, sample_count: snap.samples.length };
  }
  function datasetVersion(email, sid, dataset_id, body) { return confirmDatasetVersion(email, access(email, sid, 'write'), dataset_id, body && body.label); }
  function listSamples(email, sid, q) {
    const a = access(email, sid);
    const find = findCrit(a.org_id);
    let rows = all(`SELECT * FROM samples WHERE org_id=? AND deleted=0 ${q.dataset ? 'AND dataset_id=?' : ''} ORDER BY dataset_id, sample_id`, ...[a.org_id, ...(q.dataset ? [q.dataset] : [])]).map(store.rowSample);
    // 평가영역: area 칸이 먼저, 비면 태그(출처 field·tag 구분). 필터 q.area = 코드 · '_none'(미지정) · 부문 'M:06', q.area_src = field·tag
    const refs = new Map();
    const refFor = (id) => { if (!refs.has(id)) refs.set(id, refOfDataset(id)); return refs.get(id); };
    rows = rows.map((s) => ({ ...s, readiness: E.readiness(s, find, refFor(s.dataset_id)), area_eff: CAT.areaOfSample(s) }));
    if (q.area) rows = rows.filter((s) => (q.area === '_none' ? !s.area_eff.area : q.area.startsWith('M:') ? s.area_eff.area.slice(0, 2) === q.area.slice(2) : s.area_eff.area === q.area));
    if (q.area_src) rows = rows.filter((s) => s.area_eff.src === q.area_src);
    if (q.state) rows = rows.filter((s) => s.readiness.state === q.state);
    if (q.q) { const t = String(q.q).toLowerCase(); rows = rows.filter((s) => s.sample_id.toLowerCase().includes(t) || JSON.stringify(s.input).toLowerCase().includes(t)); }
    if (q.criterion) rows = rows.filter((s) => s.checks.some((c) => `${c.criterion_id}@${c.criterion_version}` === q.criterion || c.criterion_id === q.criterion));
    const page = Math.max(1, Number(q.page) || 1), size = 50;
    return { total: rows.length, page, size, items: rows.slice((page - 1) * size, page * size) };
  }
  function getSample(email, sid, rowId) {
    const a = access(email, sid);
    const s = store.rowSample(get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', rowId, a.org_id)); if (!s) throw NF();
    const ref = refOfDataset(s.dataset_id);
    // 채점참고정보 보기(2026-12-05): 평가기준마다 유효값을 LLM 채점 주입값·규칙 전용값으로(값이 어디서 왔는지 src)
    const ref_view = (s.checks || []).map((c) => { const e = RF.effective(s, c, ref, c.criterion_id), sp = RF.split(e.values, ref.fields); return { criterion_key: `${c.criterion_id}@${c.criterion_version}`, criterion_id: c.criterion_id, llm: sp.llm, rule: sp.rule, src: e.src }; });
    return { ...s, readiness: E.readiness(s, findCrit(a.org_id), ref), ref_fields: ref.fields, ref_common: ref.common, ref_view, history: all('SELECT version, changed_by, changed_at FROM sample_history WHERE sample_row=? ORDER BY version DESC', rowId) };
  }
  // 형식 탐지(detect_format, 2026-12-08): 이 서비스의 사용자 형식 이름 · 유형 이름을 적는 칸(평가기준 규칙의 types_reference)
  function customFormats(org_id) {
    const vals = [], add = (m) => { if (E.isObj(m) && m.custom_formats != null) vals.push(...DF.customNames(m.custom_formats)); };
    for (const d of all("SELECT * FROM datasets WHERE org_id=? AND ref_common LIKE '%custom_formats%'", org_id)) { const c = RF.normCommon(store.datasetRef(d).common); add(c.all); Object.values(c.by).forEach(add); }
    for (const x of all("SELECT * FROM samples WHERE org_id=? AND deleted=0 AND (reference LIKE '%custom_formats%' OR ref_by LIKE '%custom_formats%')", org_id).map(store.rowSample)) { add(x.reference); Object.values(x.reference_by_criterion || {}).forEach(add); }
    return [...new Set(vals)];
  }
  function formatTypeKeys(org_id) {
    const out = new Set(), walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (E.isObj(x)) { if (x.operator === 'detect_format' && typeof x.types_reference === 'string') out.add(x.types_reference); Object.values(x).forEach(walk); } };
    for (const r of all("SELECT body FROM criteria WHERE org_id=? AND body LIKE '%types_reference%'", org_id)) walk((J(r.body, {}) || {}).rule);
    return [...out];
  }
  // 한 데이터셋의 추가 형식 이름(공통 + 문항). common을 주면 저장하려는 공통 값으로
  function datasetFormats(dataset_id, common) {
    const c = RF.normCommon(common || refOfDataset(dataset_id).common), ms = [c.all, ...Object.values(c.by)];
    for (const x of all("SELECT * FROM samples WHERE dataset_id=? AND deleted=0 AND (reference LIKE '%custom_formats%' OR ref_by LIKE '%custom_formats%')", dataset_id).map(store.rowSample)) ms.push(x.reference, ...Object.values(x.reference_by_criterion || {}));
    return [...new Set(ms.flatMap((m) => DF.customNames((m || {}).custom_formats)))];
  }
  // 가져오기: 같은 묶음 키의 데이터셋이 이미 있으면 그 칸 정의·추가 형식도 함께 본다
  function formatsOfKey(org_id, key) {
    const d = get('SELECT * FROM datasets WHERE org_id=? AND key=?', org_id, String(key || ''));
    return d ? { names: datasetFormats(d.id), fields: refOfDataset(d.id).fields } : { names: [], fields: [] };
  }
  // 시험 입력란(2026-12-08): 문장을 형식 탐지에 돌려 본다 — 저장·기록 안 함. values = 화면의 공통 값(없으면 저장된 공통 값)
  function testFormats(email, sid, dataset_id, body) {
    const a = access(email, sid), d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(dataset_id || ''), a.org_id); if (!d) throw NF();
    const text = String((body || {}).text || ''); if (!text.trim()) throw bad('시험할 문장 입력 필요'); if (text.length > 20000) throw bad('시험할 문장은 20,000자까지');
    const src = E.isObj(body.values) ? body.values : RF.normCommon(refOfDataset(d.id).common).all, v = {};
    for (const f of DF.FIELDS) if (src[f.key] != null) v[f.key] = src[f.key];
    const errors = [...RF.checkValues(v, DF.FIELDS), ...DF.checkRef(v, DF.TYPE_KEYS, [])]; if (errors.length) throw bad(`형식 탐지 값 오류: ${errors[0].message}`, { errors });
    try { return DF.trial(text, v, String(body.question || '').slice(0, 20000)); } catch (e) { throw bad(e.regexTimeout ? `${e.message} — 추가 형식의 정규식 확인 필요` : e.message); }
  }
  // 문항 값이 칸 정의의 값 형식에 맞는지 — 맞지 않으면 저장하지 않음(칸마다 오류)
  function checkSampleValues(dataset_id, s) {
    const fields = refOfDataset(dataset_id).fields, errors = [], org = (get('SELECT org_id FROM datasets WHERE id=?', dataset_id) || {}).org_id;
    const keys = [...new Set([...formatTypeKeys(org), ...DF.choiceKeys(fields)])], names = [...datasetFormats(dataset_id), ...[s.reference, ...Object.values(s.reference_by_criterion || {})].flatMap((m) => DF.customNames((m || {}).custom_formats))];
    for (const e of DF.checkRef(s.reference, keys, names)) errors.push({ path: `reference.${e.key}`, key: e.key, message: e.message });
    for (const [cid, m] of Object.entries(s.reference_by_criterion || {})) for (const e of DF.checkRef(m, keys, names)) errors.push({ path: `reference_by_criterion.${cid}.${e.key}`, key: e.key, criterion_id: cid, message: e.message });
    for (const e of RF.checkValues(s.reference, fields)) errors.push({ path: `reference.${e.key}`, key: e.key, message: e.message });
    for (const [cid, m] of Object.entries(s.reference_by_criterion || {})) for (const e of RF.checkValues(m, fields)) errors.push({ path: `reference_by_criterion.${cid}.${e.key}`, key: e.key, criterion_id: cid, message: e.message });
    if (errors.length) throw bad(`채점참고정보 값 형식 오류 ${errors.length}건: ${errors.slice(0, 3).map((e) => e.message).join(' / ')}`, { errors });
  }

  // ---------- 채점참고정보(데이터셋) — 칸 정의 · 공통 채점참고정보(2026-12-05 지시) ----------
  function getDatasetRef(email, sid, dataset_id) {
    const a = access(email, sid);
    const d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(dataset_id || ''), a.org_id); if (!d) throw NF();
    const ref = store.datasetRef(d), common = RF.normCommon(ref.common);
    const ss = all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0', d.id).map(store.rowSample);
    // 칸마다 쓰는 문항 수(문항 값이 있는 문항) · 정의 없는 칸
    const use = new Map(), defined = new Set(ref.fields.map((f) => f.key));
    const bump = (k, sid2) => { if (!use.has(k)) use.set(k, new Set()); use.get(k).add(sid2); };
    for (const x of ss) { for (const k of Object.keys(x.reference || {})) bump(k, x.sample_id); for (const m of Object.values(x.reference_by_criterion || {})) for (const k of Object.keys(m)) bump(k, x.sample_id); }
    const commonKeys = new Set([...Object.keys(common.all), ...Object.values(common.by).flatMap((m) => Object.keys(m))]);
    const undefinedKeys = [...new Set([...use.keys(), ...commonKeys])].filter((k) => !defined.has(k));
    const find = findCrit(a.org_id), crit = new Map();
    for (const x of ss) for (const c of x.checks || []) if (!crit.has(c.criterion_id)) { const cv = find(c.criterion_id, c.criterion_version); crit.set(c.criterion_id, { id: c.criterion_id, name: (cv && cv.name) || c.criterion_id, samples: 0 }); }
    for (const x of ss) for (const cid of new Set((x.checks || []).map((c) => c.criterion_id))) crit.get(cid).samples++;
    const fields = [...ref.fields, ...undefinedKeys.map((k) => ({ key: k, label: k, desc: '', type: RF.inferType([...(common.all[k] !== undefined ? [common.all[k]] : []), ...ss.map((x) => (x.reference || {})[k])]), kind: 'llm', undefined: true }))]
      .map((f) => ({ ...f, item_samples: use.has(f.key) ? use.get(f.key).size : 0, in_common: commonKeys.has(f.key) }));
    return { dataset: { id: d.id, name: d.name, key: d.key }, fields, common, criteria: [...crit.values()], sample_count: ss.length, types: RF.TYPES, kinds: RF.KINDS, formats: DF.info(datasetFormats(d.id)) };
  }
  // 저장: fields(칸 정의 전체) · common({all, by}) 중 보낸 것만 바꾼다. 값은 칸 정의의 값 형식으로 검사(맞지 않으면 저장하지 않음)
  function saveDatasetRef(email, sid, dataset_id, body) {
    const a = access(email, sid, 'write');
    const d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(dataset_id || ''), a.org_id); if (!d) throw NF();
    const cur = store.datasetRef(d);
    let fields = cur.fields, common = RF.normCommon(cur.common);
    if (body.fields != null) {
      const fe = RF.checkFields(body.fields); if (fe.length) throw bad(`칸 정의 오류: ${fe.slice(0, 3).join(' / ')}`, { errors: fe.map((m) => ({ message: m })) });
      fields = body.fields.map(RF.cleanField);
    }
    if (body.common != null) {
      if (!E.isObj(body.common)) throw bad('공통 채점참고정보는 {all, by}');
      common = RF.normCommon(body.common);
    }
    const errors = [];
    const fkeys = [...new Set([...formatTypeKeys(a.org_id), ...DF.choiceKeys(fields)])], names = datasetFormats(d.id, common);
    {
      const keys = fkeys;
      for (const [cid, m] of [[null, common.all], ...Object.entries(common.by)]) for (const e of DF.checkRef(m, keys, names)) errors.push({ path: cid ? `common.by.${cid}.${e.key}` : `common.all.${e.key}`, key: e.key, ...(cid ? { criterion_id: cid } : {}), message: e.message });
    }
    for (const e of RF.checkValues(common.all, fields)) errors.push({ path: `common.all.${e.key}`, key: e.key, message: e.message });
    for (const [cid, m] of Object.entries(common.by)) for (const e of RF.checkValues(m, fields)) errors.push({ path: `common.by.${cid}.${e.key}`, key: e.key, criterion_id: cid, message: e.message });
    // 추가 형식을 지우거나 칸을 선택 목록으로 바꾸면 문항의 유형 이름도 다시 본다
    for (const x of all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0', d.id).map(store.rowSample)) for (const [cid, m] of [['', x.reference], ...Object.entries(x.reference_by_criterion || {})]) for (const e of DF.checkRef(m, fkeys, names)) errors.push({ path: `${x.sample_id}.${cid ? `${cid}.` : ''}${e.key}`, key: e.key, message: `문항 ${x.sample_id}${cid ? `(${cid})` : ''} · ${e.message}` });
    // 칸 정의를 바꿀 때는 문항 값도 새 형식에 맞는지 본다(맞지 않는 문항이 있으면 저장하지 않음 — 문항을 먼저 고치거나 형식을 그대로 둔다)
    if (body.fields != null) for (const x of all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0', d.id).map(store.rowSample)) {
      for (const e of RF.checkValues(x.reference || {}, fields)) errors.push({ path: `${x.sample_id}.${e.key}`, key: e.key, message: `문항 ${x.sample_id} · ${e.message}` });
      for (const [cid, m] of Object.entries(x.reference_by_criterion || {})) for (const e of RF.checkValues(m, fields)) errors.push({ path: `${x.sample_id}.${cid}.${e.key}`, key: e.key, message: `문항 ${x.sample_id}(${cid}) · ${e.message}` });
    }
    if (errors.length) throw bad(`채점참고정보 값 형식 오류 ${errors.length}건: ${errors.slice(0, 3).map((e) => e.message).join(' / ')}`, { errors: errors.slice(0, 100) });
    exec('UPDATE datasets SET ref_fields=?, ref_common=? WHERE id=?', S(fields), S(common), d.id);
    store.audit(a.org_id, email, 'dataset.reference', d.name, { fields: body.fields != null, common: body.common != null, note: str(body.note, 300) || undefined });
    return { ok: true, ...getDatasetRef(email, sid, d.id) };
  }
  function cleanSample(body) {
    const s = { id: str(body.id || body.sample_id, 80), input: body.input, reference: body.reference == null ? {} : body.reference, checks: Array.isArray(body.checks) ? body.checks : [], metadata: E.isObj(body.metadata) ? body.metadata : {}, status: body.status === 'draft' ? 'draft' : 'ready' };
    if (!E.ID_RE.test(s.id)) throw bad('샘플 ID 형식 오류(영문으로 시작, 영문·숫자·._- 80자 이내)');
    if (!E.isObj(s.input) || !Object.keys(s.input).length) throw bad('input은 항목이 1개 이상인 객체');
    if (!E.isObj(s.reference)) throw bad('reference는 객체');
    // 채점참고정보(2026-12-05): 평가기준별 문항 값 {평가기준 ID: {칸: 값}}. 연결에는 기준·버전만 — 옛 형식의 연결 값(parameters)은 그 평가기준의 문항 값으로 옮긴다
    const rb = body.reference_by_criterion == null ? {} : body.reference_by_criterion;
    if (!E.isObj(rb) || !Object.values(rb).every(E.isObj)) throw bad('평가기준별 채점참고정보는 {평가기준 ID: {칸: 값}}');
    s.reference_by_criterion = Object.fromEntries(Object.entries(rb).map(([k, v]) => [str(k, 80), { ...v }]));
    for (const c of s.checks) if (E.isObj(c.parameters)) for (const [k, v] of Object.entries(c.parameters)) {
      if (Object.prototype.hasOwnProperty.call(s.reference, k) && E.canonical(s.reference[k]) === E.canonical(v)) continue;
      const cid = str(c.criterion_id, 80); (s.reference_by_criterion[cid] = s.reference_by_criterion[cid] || {})[k] = v;
    }
    for (const k of Object.keys(s.reference_by_criterion)) if (!Object.keys(s.reference_by_criterion[k]).length) delete s.reference_by_criterion[k];
    if (!Object.keys(s.reference_by_criterion).length) delete s.reference_by_criterion;
    s.checks = s.checks.map((c) => ({ criterion_id: str(c.criterion_id, 80), criterion_version: str(c.criterion_version, 20) }));   // 판정 방식(judge)은 받지 않음(2026-11-24)
    // 평가영역(2026-11-24): 공통 표준 내부 코드 하나 또는 빈 값. 없는 코드는 거부
    if (body.area != null && String(body.area).trim()) { const ar = str(body.area, 20); if (!CAT.isArea(ar)) throw bad(`평가영역 '${ar}'이(가) 공통 표준 목록에 없음`); s.area = ar; }
    // 프롬프트 묶음(2026-11-24): 없거나 null이면 입력 하나(지금처럼). 형식은 bundle.checkPrompts가 본다
    if (body.prompts != null) {
      if (!E.isObj(body.prompts)) throw bad('prompts는 객체');
      s.prompts = require('./bundle.js').stripJudge({ prompts: body.prompts }).sample.prompts;   // 예전 판정 방식 칸은 버림
      const probs = require('./bundle.js').checkPrompts(s);
      if (probs.length) throw bad(`다중 프롬프트 문항 오류: ${probs.slice(0, 3).map((p) => `${p.path} ${p.message}`).join(' / ')}`, { problems: probs });
    }
    if (s.checks.length > E.LIMITS.checksPerSample) throw bad(`기준 연결은 샘플당 ${E.LIMITS.checksPerSample}개까지`);
    s.metadata = { language: str(s.metadata.language, 20), source: str(s.metadata.source, 200), tags: Array.isArray(s.metadata.tags) ? s.metadata.tags.map((t) => str(t, 60)).slice(0, 30) : [] };
    return s;
  }
  // 입력 해시: 입력 하나인 샘플은 예전과 같은 값(input만), 묶음은 input + prompts
  const inputHash = (s) => (s.prompts ? E.hashOf({ input: s.input, prompts: s.prompts }) : E.hashOf(s.input));
  function insertSample(a, dataset_id, s, email, origin) {
    const row = newId('smp');
    exec('INSERT INTO samples (id, org_id, dataset_id, sample_id, version, status, input, reference, checks, metadata, author, origin, input_hash, reference_hash, updated_at, deleted, prompts, area, ref_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', row, a.org_id, dataset_id, s.id, 1, s.status, S(s.input), S(s.reference), S(s.checks), S(s.metadata), email, origin, inputHash(s), E.hashOf(s.reference), now(), 0, s.prompts ? S(s.prompts) : null, s.area || null, s.reference_by_criterion ? S(s.reference_by_criterion) : null);
    exec('INSERT INTO sample_history VALUES (?,?,?,?,?)', row, 1, S(s), email, now());
    return row;
  }
  function addSample(email, sid, body) {
    const a = access(email, sid, 'write');
    const d = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(body.dataset_id || ''), a.org_id); if (!d) throw bad('평가 데이터셋 선택 필요');
    const s = cleanSample(body);
    checkSampleValues(d.id, s);
    if (get('SELECT 1 FROM samples WHERE dataset_id=? AND sample_id=? AND deleted=0', d.id, s.id)) throw bad(`이 평가 데이터셋에 같은 샘플 ID가 있음: ${s.id}`);
    exec('DELETE FROM samples WHERE dataset_id=? AND sample_id=? AND deleted=1', d.id, s.id);
    if (get('SELECT COUNT(*) n FROM samples WHERE dataset_id=? AND deleted=0', d.id).n >= E.LIMITS.samplesPerDataset) throw bad(`데이터셋당 ${E.LIMITS.samplesPerDataset}샘플까지`);
    const row = insertSample(a, d.id, s, email, 'manual');
    store.audit(a.org_id, email, 'sample.create', `${d.name}/${s.id}`);
    return { row };
  }
  function updateSample(email, sid, rowId, body) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', rowId, a.org_id); if (!cur) throw NF();
    const s = cleanSample({ ...store.rowSample(cur), ...body, id: cur.sample_id });
    checkSampleValues(cur.dataset_id, s);
    const v = cur.version + 1;
    exec('UPDATE samples SET version=?, status=?, input=?, reference=?, checks=?, metadata=?, input_hash=?, reference_hash=?, updated_at=?, prompts=?, area=?, ref_by=? WHERE id=?', v, s.status, S(s.input), S(s.reference), S(s.checks), S(s.metadata), inputHash(s), E.hashOf(s.reference), now(), s.prompts ? S(s.prompts) : null, s.area || null, s.reference_by_criterion ? S(s.reference_by_criterion) : null, rowId);
    exec('INSERT INTO sample_history VALUES (?,?,?,?,?)', rowId, v, S(s), email, now());
    store.audit(a.org_id, email, 'sample.edit', `${cur.sample_id} v${v}`);
    return { row: rowId, version: v };
  }
  function deleteSample(email, sid, rowId) {
    const a = access(email, sid, 'write');
    const cur = get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', rowId, a.org_id); if (!cur) throw NF();
    exec('UPDATE samples SET deleted=1, updated_at=? WHERE id=?', now(), rowId);
    store.audit(a.org_id, email, 'sample.delete', cur.sample_id);
    return { ok: true };
  }
  // 일괄 기준 연결 — 선택한 샘플에 같은 기준을 붙이거나 뗀다
  // 일괄 평가영역 지정·해제(2026-11-24) — 문항 새 버전(이력 남김). area '' = 해제(태그로 대신 읽기로 돌아감)
  function bulkArea(email, sid, body) {
    const a = access(email, sid, 'write');
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, E.LIMITS.samplesPerDataset) : [];
    const ar = str(body.area, 20);
    if (ar && !CAT.isArea(ar)) throw bad(`평가영역 '${ar}'이(가) 공통 표준 목록에 없음`);
    let changed = 0;
    tx(() => { for (const id of rows) {
      const cur = get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', id, a.org_id); if (!cur || (cur.area || '') === ar) continue;
      const v = cur.version + 1, sm = { ...store.rowSample(cur) }; if (ar) sm.area = ar; else delete sm.area;
      exec('UPDATE samples SET version=?, area=?, updated_at=? WHERE id=?', v, ar || null, now(), id);
      exec('INSERT INTO sample_history VALUES (?,?,?,?,?)', id, v, S({ id: sm.sample_id, input: sm.input, reference: sm.reference, ...(sm.reference_by_criterion ? { reference_by_criterion: sm.reference_by_criterion } : {}), checks: sm.checks, metadata: sm.metadata, status: sm.status, ...(sm.prompts ? { prompts: sm.prompts } : {}), ...(sm.area ? { area: sm.area } : {}) }), email, now());
      changed++;
    } });
    store.audit(a.org_id, email, 'sample.bulk_area', ar || '(해제)', `${changed}개`);
    onGraph();
    return { changed };
  }
  function bulkChecks(email, sid, body) {
    const a = access(email, sid, 'write');
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, E.LIMITS.samplesPerDataset) : [];
    const ck = body.check || {}; const key = `${ck.criterion_id}@${ck.criterion_version}`;
    const c = findCrit(a.org_id)(ck.criterion_id, ck.criterion_version); if (!c) throw bad(`기준 ${key}이(가) 없음`);
    const params = E.isObj(ck.parameters) ? ck.parameters : {};   // 옛 형식(2026-12-05 전) — 그 평가기준의 문항 채점참고정보로 넣는다
    let changed = 0;
    tx(() => {
      for (const r of rows) {
        const cur = get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', r, a.org_id); if (!cur) continue;
        let checks = J(cur.checks, []).filter((x) => `${x.criterion_id}@${x.criterion_version}` !== key);
        if (body.mode !== 'remove') checks.push({ criterion_id: ck.criterion_id, criterion_version: ck.criterion_version });
        if (checks.length > E.LIMITS.checksPerSample) continue;
        let rb = J(cur.ref_by, null) || {};
        if (body.mode !== 'remove' && Object.keys(params).length) rb = { ...rb, [ck.criterion_id]: { ...(rb[ck.criterion_id] || {}), ...params } };
        exec('UPDATE samples SET checks=?, ref_by=?, version=version+1, updated_at=? WHERE id=?', S(checks), Object.keys(rb).length ? S(rb) : null, now(), r); changed++;
      }
    });
    store.audit(a.org_id, email, body.mode === 'remove' ? 'sample.uncheck' : 'sample.check', key, `${changed}개`);
    return { changed };
  }

  // ---------- 연결: 평가 대상 ----------
  const orgPolicy = (org_id) => { const o = store.rowOrg(get('SELECT * FROM orgs WHERE id=?', org_id)); return { allow_internal: (o && o.settings.allow_internal) || [] }; };
  const publicTarget = (t) => t && ({ ...t, config: { ...t.config, vars: t.config.vars || {} } });
  function listTargets(email, sid) {
    const a = access(email, sid);
    return all('SELECT * FROM targets WHERE org_id=? AND deleted=0 ORDER BY created_at', a.org_id).map(store.rowTarget).map(publicTarget);
  }
  function cleanTargetConfig(kind, c) {
    const cfg = E.isObj(c) ? JSON.parse(JSON.stringify(c)) : {};
    const keep = { json_http: ['url', 'method', 'headers', 'body_template', 'auth', 'response', 'timeout_ms', 'rps', 'service_version', 'test_env', 'side_effects', 'retry_transient', 'retry_wait_429_ms', 'idempotency_header', 'vars', 'note'],
      openai_chat: ['base_url', 'model', 'system_prompt', 'user_field', 'messages_field', 'extra_body', 'auth', 'response', 'timeout_ms', 'rps', 'service_version', 'test_env', 'side_effects', 'retry_transient'],
      demo: ['profile', 'response', 'timeout_ms', 'service_version'] }[kind] || [];
    const out = {}; for (const k of keep) if (cfg[k] !== undefined) out[k] = cfg[k];
    if (out.side_effects && !['none', 'possible'].includes(out.side_effects)) out.side_effects = 'possible';
    return out;
  }
  function saveTarget(email, sid, body, id) {
    const a = access(email, sid, 'connections');
    const kind = body.kind;
    if (kind === 'demo' && !id) throw bad('데모 대상은 [예시 데이터로 연습]에서만 생성');
    const t = { name: str(body.name, 100), kind, config: cleanTargetConfig(kind, body.config) };
    if (!t.name) throw bad('표시 이름 필요');
    const errs = A.checkTarget(t); if (errs.length) throw bad('연결 설정 오류', { errors: errs });
    if (t.config.url || t.config.base_url) { try { require('./net.js').checkUrl(String(t.config.url || t.config.base_url).replace(/\{\{[^}]+\}\}/g, 'x'), orgPolicy(a.org_id)); } catch (e) { throw bad(`주소 검사: ${e.message}`); } }
    const hash = E.hashOf({ kind: t.kind, config: t.config });
    if (id) {
      const cur = store.rowTarget(get('SELECT * FROM targets WHERE id=? AND org_id=? AND deleted=0', id, a.org_id)); if (!cur) throw NF();
      const curHash = E.hashOf({ kind: cur.kind, config: cur.config });
      const v = curHash === hash ? cur.version : cur.version + 1;
      exec('UPDATE targets SET name=?, kind=?, config=?, version=?, updated_at=? WHERE id=?', t.name, t.kind, S(t.config), v, now(), id);
      if (v !== cur.version) exec('INSERT INTO target_versions VALUES (?,?,?,?,?,?)', id, v, S({ kind: t.kind, config: t.config }), hash, email, now());
      store.audit(a.org_id, email, 'target.edit', t.name, `v${v}`);
      onGraph();
      return { id, version: v };
    }
    const tid = newId('tgt');
    exec('INSERT INTO targets VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', tid, a.org_id, t.name, t.kind, 1, S(t.config), 0, S({}), email, now(), now(), 0);
    exec('INSERT INTO target_versions VALUES (?,?,?,?,?,?)', tid, 1, S({ kind: t.kind, config: t.config }), hash, email, now());
    store.audit(a.org_id, email, 'target.create', t.name);
    onGraph();
    return { id: tid, version: 1 };
  }
  function setTargetSecret(email, sid, id, { name = 'api_key', value }) {
    const a = access(email, sid, 'connections');
    if (!get('SELECT 1 FROM targets WHERE id=? AND org_id=? AND deleted=0', id, a.org_id)) throw NF();
    if (!/^[a-z_]{1,30}$/.test(name)) throw bad('비밀 값 이름 형식 오류');
    store.secrets.set(id, name, value == null ? '' : String(value).slice(0, 4000));
    store.audit(a.org_id, email, value ? 'secret.replace' : 'secret.clear', `${id}:${name}`);
    return { secrets_set: store.secrets.names(id) };
  }
  function deleteTarget(email, sid, id) {
    const a = access(email, sid, 'connections');
    exec('UPDATE targets SET deleted=1 WHERE id=? AND org_id=?', id, a.org_id); store.secrets.drop(id);
    store.audit(a.org_id, email, 'target.delete', id); onGraph();
    return { ok: true };
  }
  // 연결 시험 — 지정한 샘플 1개를 실제로 1회 호출한다(사용량 포함). 연결 성공 ≠ 품질 통과
  async function testTarget(email, sid, id, body) {
    const a = access(email, sid, 'connections');
    const t = store.rowTarget(get('SELECT * FROM targets WHERE id=? AND org_id=? AND deleted=0', id, a.org_id)); if (!t) throw NF();
    const s = body.sample_row ? store.rowSample(get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', body.sample_row, a.org_id)) : null;
    const sample = s || (E.isObj(body.input) ? { input: body.input } : null);
    if (!sample) throw bad('시험 샘플 선택 필요');
    if (!t.demo) store.addUsage(a.org_id, { target_calls: 1 });
    const res = await A.callTarget(t, sample, { secrets: store.secrets.get(t.id), policy: orgPolicy(a.org_id), attemptKey: newId('test') });
    const status = { last_test_at: now(), ok: !!res.ok, http_status: res.status || null, error: res.error ? res.error.message : null, by: email };
    exec('UPDATE targets SET status=? WHERE id=?', S(status), t.id);
    store.audit(a.org_id, email, 'target.test', t.name, status);
    const n = res.normalized || {};
    return { ok: !!res.ok, http_status: res.status || null, ms: res.ms, error: res.error || null, request: res.request_capture,
      mapped: { text: typeof n.text === 'string' && n.text.length > 0, structured: n.structured != null, retrieval: n.retrieval != null, state: n.state != null }, normalized: n, raw: (res.raw || '').slice(0, 20000), service_version: res.service_version,
      note: '연결 시험은 실제 요청 1회 · 연결 성공은 서비스 품질 통과 아님' };
  }

  // ---------- 연결: 채점 모델(서비스마다 따로) ----------
  function listJudges(email, org_id) {
    const { member } = orgAccess(email, org_id);
    return all('SELECT * FROM judges WHERE org_id=? AND deleted=0 ORDER BY created_at', org_id).map(store.rowJudge).map((j) => (can(member, 'connections') ? j
      : { id: j.id, name: j.name, display_name: j.display_name, provider: j.provider, demo: j.demo, key_id: j.key_id, key: j.key && { id: j.key.id, name: j.key.name }, status: { ok: j.status.ok, last_test_at: j.status.last_test_at }, config: { model: j.config.model, active: j.config.active }, secrets_set: j.secrets_set, ...(j.model_rule ? { model_rule: j.model_rule, effective: j.effective } : {}) }));
  }
  // ---------- 채점 지침(2026-11-24 지시): 기본 1.1.0(코드) + 서비스 수정본(편집 부분만, 버전으로 쌓음) ----------
  const I = require('./instructions.js');
  const insRow = (r) => r && { id: r.id, kind: r.kind, n: r.n, name: r.name, version: r.name, edit: r.edit, system: I.compose(r.kind, r.edit), hash: I.hashOf(I.compose(r.kind, r.edit)), reason: r.reason, created_by: r.created_by, created_at: r.created_at };
  // id: 없음·'default' = 기본 1.1.0, 그 밖 = 이 서비스의 저장 버전
  function resolveInstr(org_id, kind, id) {
    if (!I.KINDS.includes(kind)) throw bad('지침 종류는 single · bundle');
    if (!id || id === 'default' || id === I.DEF[kind].id) return I.defaultOf(kind);
    const r = insRow(get('SELECT * FROM judge_instructions WHERE id=? AND org_id=? AND kind=?', String(id), org_id, kind));
    if (!r) throw bad(`채점 지침 ${id}이(가) 이 서비스에 없음`);
    return r;
  }
  function currentInstrIds(org_id) { const st = (store.rowOrg(get('SELECT * FROM orgs WHERE id=?', org_id)) || {}).settings || {}; return { single: st.instr_single || 'default', bundle: st.instr_bundle || 'default' }; }
  function listInstructions(email, org_id) {
    const { org } = orgAccess(email, org_id);
    const cur = currentInstrIds(org.id);
    const out = {};
    for (const k of I.KINDS) {
      const d = I.defaultOf(k);
      out[k] = { kind: k, kind_ko: I.KIND_KO[k], current: resolveInstr(org.id, k, cur[k]), default: d, lockA: I.DEF[k].lockA, lockB: I.DEF[k].lockB,
        versions: all('SELECT * FROM judge_instructions WHERE org_id=? AND kind=? ORDER BY n DESC', org.id, k).map(insRow) };
    }
    return out;
  }
  // 저장 = 새 버전(편집 부분만, 변경 사유 필수) → 이 서비스의 기본으로. 서비스 관리자만
  function saveInstruction(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    const kind = body.kind; if (!I.KINDS.includes(kind)) throw bad('지침 종류는 single · bundle');
    const edit = String(body.edit == null ? '' : body.edit).trim(); if (!edit) throw bad('편집 부분이 비어 있음');
    if (edit.length > 20000) throw bad('편집 부분은 20,000자까지');
    const reason = str(body.reason, 500); if (!reason) throw bad('변경 사유 입력 필요');
    const n = (get('SELECT MAX(n) m FROM judge_instructions WHERE org_id=? AND kind=?', org.id, kind).m || 1) + 1;   // 기본이 v1, 첫 수정본이 v2
    const id = newId('instr'), name = `${org.name} ${kind === 'bundle' ? '다중 프롬프트' : '일반'} v${n}`, sys = I.compose(kind, edit);
    exec('INSERT INTO judge_instructions VALUES (?,?,?,?,?,?,?,?,?,?)', id, org.id, kind, n, name, edit, I.hashOf(sys), reason, email, now());
    const st = { ...org.settings, [`instr_${kind}`]: id }; exec('UPDATE orgs SET settings=? WHERE id=?', S(st), org.id);
    store.audit(org.id, email, 'instruction.save', name, { kind, reason, hash: I.hashOf(sys) });
    return listInstructions(email, org_id);
  }
  // 기본으로 쓸 버전 고르기(지난 버전으로 바꾸기·기본값으로 되돌리기) — 사유 필수
  function setInstructionDefault(email, org_id, body) {
    const { org } = orgAccess(email, org_id, 'members');
    const kind = body.kind; const target = resolveInstr(org.id, kind, body.id);
    const reason = str(body.reason, 500); if (!reason) throw bad('변경 사유 입력 필요');
    const st = { ...org.settings, [`instr_${kind}`]: target.builtin ? null : target.id }; exec('UPDATE orgs SET settings=? WHERE id=?', S(st), org.id);
    store.audit(org.id, email, target.builtin ? 'instruction.revert_default' : 'instruction.set_default', target.name, { kind, reason });
    return listInstructions(email, org_id);
  }
  // 미리보기(호출 없음): 문항 하나로 실제로 나갈 system + user. 저장된 응답이 있으면 가장 최근 실행의 응답을, 없으면 자리표시
  //   opts.crit: 이 기준(편집 중 값 포함)으로 — 문항에 연결된 같은 기준 ID의 연결 줄을 쓴다. opts.applyCrit: 기준 전용 지침 적용
  //   응답 형식 설명(서비스 공통)은 늘 <response_format>으로. 반환 parts = 화면 강조용 조각(lock·service·criterion·guide·data)
  const responseFormatOf = (org_id) => String(((store.rowOrg(get('SELECT * FROM orgs WHERE id=?', org_id)) || {}).settings || {}).response_format || '').trim();
  function splitUser(user) {
    const parts = []; let rest = user;
    const take = (tag, kind) => { const i = rest.indexOf(`<${tag}>\n`); if (i < 0) return; const end = rest.indexOf(`\n</${tag}>`, i); if (end < 0) return; const j = end + tag.length + 4;
      if (i > 0) parts.push({ t: rest.slice(0, i), k: 'data' }); parts.push({ t: rest.slice(i, j), k: kind }); rest = rest.slice(j); };
    take('response_format', 'guide'); take('criterion', 'criterion');
    if (rest) parts.push({ t: rest, k: 'data' });
    return parts;
  }
  function splitSystem(kind, ins) {
    if (typeof ins.edit !== 'string') return [{ t: ins.system, k: 'lock' }];
    return [{ t: `${I.DEF[kind].lockA}\n`, k: 'lock' }, { t: `${ins.edit.trim()}\n`, k: ins.criterion_override ? 'criterion' : 'service' }, { t: I.DEF[kind].lockB, k: 'lock' }];
  }
  function instrMessages(org_id, kind, ins0, row, judge, opts = {}) {
    let s = store.rowSample(get('SELECT * FROM samples WHERE id=? AND org_id=? AND deleted=0', String(row || ''), org_id)); if (!s) throw bad('문항 선택 필요');
    const find = findCrit(org_id);
    let ck;
    if (opts.crit) {
      const lines = (s.checks || []).filter((c) => c.criterion_id === opts.crit.criterion_id);
      const c = lines.find((x) => x.criterion_version === opts.crit.version) || lines[0] || { criterion_id: opts.crit.criterion_id, criterion_version: opts.crit.version, parameters: {} };
      ck = { c: { ...c, criterion_version: opts.crit.version }, cv: opts.crit };
    } else ck = (s.checks || []).map((c) => ({ c, cv: find(c.criterion_id, c.criterion_version) })).find((x) => x.cv && x.cv.method !== 'rule');
    if (!ck) throw bad('이 문항에는 LLM 사용 평가기준 없음');
    const ins = opts.applyCrit ? I.forCriterion(kind, ins0, ck.cv) : ins0;
    const B = require('./bundle.js'), mask = judge ? A.masker(judge) : null;
    const rf = responseFormatOf(org_id), RX = { ...(rf ? { response_format: rf } : {}), ref2: true };
    // 채점참고정보(2026-12-05): 유효값(문항 + 데이터셋 공통) — 규칙은 전부, 채점 요청 <reference>는 LLM 채점 주입값만
    const dref = refOfDataset(s.dataset_id), eff = RF.effective(s, ck.c, dref, ck.c.criterion_id).values;
    const s0 = s;
    s = { ...s, reference: RF.split(eff, dref.fields).llm };
    ck = { ...ck, c: { criterion_id: ck.c.criterion_id, criterion_version: ck.c.criterion_version, parameters: eff } };
    const lastRun = get("SELECT r.id FROM runs r JOIN attempts a ON a.run_id=r.id WHERE r.org_id=? AND a.sample_id=? AND a.state='responded' ORDER BY r.created_at DESC LIMIT 1", org_id, s.sample_id);
    const stored = lastRun ? all("SELECT a.prompt_id, a.seq, a.rep, r.normalized FROM attempts a JOIN responses r ON r.id=a.response_id WHERE a.run_id=? AND a.sample_id=? AND a.state='responded' ORDER BY a.rep, a.seq", lastRun.id, s.sample_id) : [];
    const ph = { text: '〈대상의 실제 출력이 여기에 들어갑니다〉', structured: null };
    let user, source = stored.length ? `실행 ${lastRun.id}의 저장된 응답` : '자리표시(저장된 응답 없음)', outputs = null, output = null;
    if (kind === 'bundle') {
      if (!B.isBundle(s)) throw bad('다중 프롬프트 문항 지침의 미리보기는 다중 프롬프트 문항 선택 필요');
      const pl = B.plan(s), items = new Map(pl.items.map((x) => [x.id, x]));
      outputs = stored.length ? stored.map((a) => { const it = items.get(a.prompt_id) || {}; return { prompt_id: a.prompt_id, label: it.label || '', anchor: !!it.anchor, seq: a.seq, rep: a.rep, input: it.input || {}, status: 'ok', output: J(a.normalized, {}) }; })
        : pl.items.map((it, i) => ({ prompt_id: it.id, label: it.label || '', anchor: !!it.anchor, seq: i + 1, rep: 1, input: it.input, status: 'ok', output: ph }));
      user = B.judgeMessagesBundle(ck.cv, ck.c, s, pl, outputs, mask, I.judgeView, RX).user;
    } else {
      if (B.isBundle(s) && opts.crit) throw bad('일반 문항 지침의 미리보기는 일반 문항(다중 프롬프트가 아닌 문항) 선택 필요');
      output = stored.length ? J(stored[0].normalized, {}) : ph;
      const ps = B.isBundle(s) && stored.length ? { ...s, input: (B.plan(s).items.find((x) => x.id === stored[0].prompt_id) || {}).input || s.input } : s;
      user = E.judgeMessages(ck.cv, ck.c, ps, output, mask, I.judgeView, RX).user;
    }
    // 미리 보기에는 규칙 신호가 없으므로 지침의 신호 설명 두 군데를 뺀 글(실행에서 신호 없는 요청과 같음)
    return { system: I.withoutSignals(ins.system), user, parts: { system: splitSystem(kind, ins).map((x) => (x.k === 'lock' ? { ...x, t: I.withoutSignals(x.t) } : x)), user: splitUser(user) }, instruction: { name: ins.name, version: ins.version, hash: ins.hash, criterion_override: !!ins.criterion_override },
      sample_id: s.sample_id, criterion: `${ck.c.criterion_id}@${ck.c.criterion_version}`, source, has_stored: !!stored.length, response_format: !!rf, ref: RF.split(eff, dref.fields), ref_fields: dref.fields, _ck: ck, _s: s, _s0: s0, _eff: eff, _outputs: outputs, _output: output, _ins: ins };
  }
  // 미리보기·시험 채점용 문항 목록: LLM 기준이 붙은 문항, 다중 프롬프트 여부, 저장된 응답 있음
  function instrSamples(email, org_id) {
    orgAccess(email, org_id);
    const find = findCrit(org_id), B = require('./bundle.js');
    const answered = new Set(all("SELECT DISTINCT a.sample_id FROM attempts a JOIN runs r ON r.id=a.run_id WHERE r.org_id=? AND a.state='responded'", org_id).map((x) => x.sample_id));
    const ds = new Map(all('SELECT id, name FROM datasets WHERE org_id=?', org_id).map((x) => [x.id, x.name]));
    return all('SELECT * FROM samples WHERE org_id=? AND deleted=0 ORDER BY dataset_id, sample_id', org_id).map(store.rowSample)
      .filter((x) => (x.checks || []).some((c) => { const cv = find(c.criterion_id, c.criterion_version); return cv && cv.method !== 'rule'; }))
      .map((x) => ({ row: x._row, id: x.sample_id, dataset: ds.get(x.dataset_id) || '', bundle: B.isBundle(x), together: B.isBundle(x) && (x.checks || []).some((c) => B.judgeModeFor(x, c) === 'together'), stored: answered.has(x.sample_id) }));
  }
  function previewInstruction(email, org_id, body) {
    orgAccess(email, org_id);
    const kind = body.kind, ins = body.edit != null ? { system: I.compose(kind, body.edit), edit: String(body.edit), name: '저장 전 편집본', version: '(저장 전)', hash: I.hashOf(I.compose(kind, body.edit)) } : resolveInstr(org_id, kind, body.id);
    const m = instrMessages(org_id, kind, ins, body.sample_row, null);
    return { name: ins.name, version: ins.version, hash: ins.hash, system: m.system, user: m.user, parts: m.parts, sample_id: m.sample_id, criterion: m.criterion, source: m.source };
  }
  // 시험 채점(명시 버튼): 채점 모델 1회 호출. 저장된 응답이 있는 문항만
  async function testInstruction(email, org_id, body) {
    orgAccess(email, org_id, 'members');
    const kind = body.kind, ins = body.edit != null ? { system: I.compose(kind, body.edit), edit: String(body.edit), name: '저장 전 편집본', version: '(저장 전)' } : resolveInstr(org_id, kind, body.id);
    const judge = judgeFor(org_id, body.judge_id); if (!judge) throw bad('채점 모델 선택 필요');
    const m = instrMessages(org_id, kind, ins, body.sample_row, judge);
    if (!m.has_stored) throw bad('이 문항은 저장된 응답이 없어 시험 채점 불가 — 한 번 실행한 문항 선택 필요');
    const B = require('./bundle.js');
    const res = await A.callJudge(judge, { system: m.system, user: m.user }, { secrets: store.secrets.get(judge.secret_owner || judge.key_id || judge.id), policy: orgPolicy(org_id), criterion: m._ck.cv, check: m._ck.c, sample: m._s, output: m._output, outputs: m._outputs });
    if (!judge.demo) store.addUsage(org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
    const v = kind === 'bundle' ? B.verifyJudgeBundle(res.text, m._outputs) : E.verifyJudge(res.text, m._output);
    store.audit(org_id, email, 'instruction.test', ins.name, { judge: judge.display_name || judge.name, sample: m.sample_id });
    if (res.abstain) return { ok: true, verdict: 'not_evaluable', reason: PV.abstainReason(res.abstain), evidence: [], model: res.model, judge: judge.display_name || judge.name, sample_id: m.sample_id, source: m.source };
    return { ok: !v.formatError, verdict: v.verdict, reason: v.reason || v.formatError, evidence: v.evidence, model: res.model, judge: judge.display_name || judge.name, sample_id: m.sample_id, source: m.source };
  }
  // ---------- 공급자 키(2026-11-24 지시): 연결 종류 + 주소 + API 키 + 키 이름. 채점 모델은 키 1개 + 모델 ID·설정 ----------
  const KEY_PROVIDERS = ['openai_compatible', 'openai', 'azure_openai', 'anthropic', 'gemini'];
  function listKeys(email, org_id) {
    const { member } = orgAccess(email, org_id);
    return all('SELECT * FROM judge_keys WHERE org_id=? AND deleted=0 ORDER BY created_at', org_id).map(store.rowKey).map((k) => (can(member, 'connections') ? k : { id: k.id, name: k.name, provider: k.provider, status: k.status, secrets_set: k.secrets_set }));
  }
  function keyFor(org_id, id) { return store.rowKey(get('SELECT * FROM judge_keys WHERE id=? AND org_id=? AND deleted=0', String(id || ''), org_id)) || null; }
  function saveKey(email, org_id, body, id) {
    orgAccess(email, org_id, 'connections');
    const k = { name: str(body.name, 80), provider: body.provider, base_url: str(body.base_url, 500), endpoint: str(body.endpoint, 500), api_version: str(body.api_version, 40), auth_header: body.auth_header === 'api-key' ? 'api-key' : 'authorization',
      concurrency: Math.max(1, Math.min(32, Math.floor(Number(body.concurrency)) || 2)) };   // 동시 호출 상한(같은 키 모델들의 합, 기본 2)
    if (!k.name) throw bad('키 이름 필요(예: 공급자 키 2)');
    if (!KEY_PROVIDERS.includes(k.provider)) throw bad(`연결 종류는 ${KEY_PROVIDERS.join(' · ')}`);
    if (k.provider === 'openai_compatible' && !k.base_url) throw bad('OpenAI 호환은 base URL 필요');
    if (k.provider === 'azure_openai' && (!k.endpoint || !k.api_version)) throw bad('Azure OpenAI는 엔드포인트와 API 버전 필요');
    for (const u of [k.base_url, k.endpoint]) if (u) { try { new URL(u); } catch { throw bad(`주소 형식 오류: ${u}`); } }
    if (id) {
      const cur = keyFor(org_id, id); if (!cur) throw NF();
      if (cur.provider !== k.provider || (cur.base_url || '') !== (k.base_url || '')) exec('UPDATE judge_keys SET models=NULL WHERE id=?', id);   // 다른 곳의 키가 되면 불러온 모델 목록도 다시
      exec('UPDATE judge_keys SET name=?, provider=?, base_url=?, endpoint=?, api_version=?, auth_header=?, concurrency=?, updated_at=? WHERE id=?', k.name, k.provider, k.base_url || null, k.endpoint || null, k.api_version || null, k.auth_header, k.concurrency, now(), id);
      store.audit(org_id, email, 'judge_key.edit', k.name); return { id };
    }
    const kid = newId('jkey');
    exec('INSERT INTO judge_keys (id, org_id, provider, name, base_url, endpoint, api_version, auth_header, status, created_by, created_at, updated_at, deleted, concurrency) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?)', kid, org_id, k.provider, k.name, k.base_url || null, k.endpoint || null, k.api_version || null, k.auth_header, S({}), email, now(), now(), k.concurrency);
    if (body.secret) store.secrets.set(kid, 'api_key', String(body.secret).slice(0, 4000));
    store.audit(org_id, email, 'judge_key.create', k.name);
    return { id: kid };
  }
  function setKeySecret(email, org_id, id, { value }) {
    orgAccess(email, org_id, 'connections');
    if (!keyFor(org_id, id)) throw NF();
    store.secrets.set(id, 'api_key', value == null ? '' : String(value).slice(0, 4000));
    exec('UPDATE judge_keys SET status=?, models=NULL WHERE id=?', S({}), id);   // 키를 바꾸면 시험 결과·불러온 모델 목록은 다시
    store.audit(org_id, email, value ? 'secret.replace' : 'secret.clear', `${id}:api_key`);
    return { secrets_set: store.secrets.names(id) };
  }
  function deleteKey(email, org_id, id) {
    orgAccess(email, org_id, 'connections');
    const k = keyFor(org_id, id); if (!k) throw NF();
    const n = get('SELECT COUNT(*) n FROM judges WHERE key_id=? AND deleted=0', id).n;
    if (n) throw bad(`이 키 사용 채점 모델 ${n}개 있음 — 먼저 모델 삭제 또는 다른 키로 이동 필요`);
    exec('UPDATE judge_keys SET deleted=1, updated_at=? WHERE id=?', now(), id); store.secrets.drop(id);
    store.audit(org_id, email, 'judge_key.delete', k.name);
    return { ok: true };
  }
  // 연결 시험 오류를 키 문제·모델 문제로 가른다: 401·403(인증) = 키, 404·모델 이름 언급 = 모델, 형식 오류(구조화 출력 등) = 모델
  function testScope(e) {
    const m = String((e && e.message) || e || ''), st = Number((m.match(/HTTP (\d{3})/) || [])[1]) || null;
    if (st === 401 || st === 403 || /api key|apikey|unauthori[sz]ed|invalid.*key|키가 설정되지 않음/i.test(m)) return { scope: 'key', http_status: st };
    if (st === 404 || /model|모델/i.test(m) && st && st < 500) return { scope: 'model', http_status: st };
    return { scope: 'other', http_status: st };
  }
  // ---------- 공식 API 세 곳의 모델 목록(2026-12-08 지시) — 사람이 누를 때만 호출 ----------
  const PV = require('./providers.js');
  async function listCall(org_id, k, key, page) {
    try {
      const res = await require('./net.js').request(PV.listUrl(k.provider, k.base_url, page), { method: 'GET', headers: PV.authHeaders(k.provider, key), timeoutMs: 30000, policy: orgPolicy(org_id), maxRedirects: 0 });
      if (res.status < 200 || res.status >= 300) return { error: PV.httpError(k.provider, res, key, '모델 목록') };
      const json = JSON.parse(res.body.toString('utf8'));
      if (!E.isObj(json) || !Array.isArray(k.provider === 'gemini' ? json.models || [] : json.data)) return { error: new Error('모델 목록 응답의 형식 오류') };
      return { json };
    } catch (e) { return { error: new Error(e instanceof SyntaxError ? '모델 목록 응답이 JSON이 아님' : `모델 목록 연결 오류(${PV.scrubKey(e.code === 'TIMEOUT' ? '시간 제한 초과' : e.code === 'BLOCKED_URL' ? e.message : e.code || e.message, key)})`) }; }
  }
  // 목록 주소의 400·404는 모델이 아니라 주소·요청 문제이므로 '모델 문제'로 적지 않는다
  const keyFail = (e) => ({ last_test_at: now(), ok: false, error: e.message, scope: e.scope === 'key' ? 'key' : 'other', http_status: e.status || null, error_type: e.error_type || null, error_code: e.error_code || null, via: 'key' });
  const loadedModels = (id) => store.J((get('SELECT models FROM judge_keys WHERE id=?', id) || {}).models, null);
  function keyModels(email, org_id, id) {
    orgAccess(email, org_id, 'connections');
    const k = keyFor(org_id, id); if (!k) throw NF();
    if (!PV.isOfficial(k.provider)) throw bad('이 연결 종류는 모델 목록 없음 — 모델 ID 직접 입력');
    return { ...PV.mergedList(k.provider, loadedModels(id)), key_set: k.secrets_set.includes('api_key') };
  }
  function providerModels(email, org_id, provider) { orgAccess(email, org_id, 'connections'); if (!PV.isOfficial(provider)) throw NF(); return { ...PV.mergedList(provider, null), key_set: false }; }
  async function loadKeyModels(email, org_id, id) {
    orgAccess(email, org_id, 'connections');
    const k = keyFor(org_id, id); if (!k) throw NF();
    if (!PV.isOfficial(k.provider)) throw bad('이 연결 종류는 모델 목록 없음 — 모델 ID 직접 입력');
    const key = store.secrets.get(k.id).api_key; if (!key) throw bad('API 키 미설정 — [키 교체]로 입력 후 가능');
    const pages = []; let page = null;
    do {
      const r = await listCall(org_id, k, key, page);
      if (r.error) {   // 앞서 불러온 목록은 그대로 둔다
        const st = keyFail(r.error); exec('UPDATE judge_keys SET status=? WHERE id=?', S(st), id);
        store.audit(org_id, email, 'judge_key.models', k.name, { ok: false, scope: st.scope });
        return { ok: false, ...st, list: keyModels(email, org_id, id) };
      }
      pages.push(r.json); page = PV.nextPage(k.provider, r.json);
    } while (page && pages.length < 20);
    const got = { at: now(), ...PV.parseModels(k.provider, pages) };
    exec('UPDATE judge_keys SET models=?, status=? WHERE id=?', S(got), S({ last_test_at: now(), ok: true, error: null, via: 'key', http_status: 200 }), id);
    store.audit(org_id, email, 'judge_key.models', k.name, { ok: true, total: got.total, kept: got.models.length, filtered: got.filtered });
    return { ok: true, list: keyModels(email, org_id, id) };
  }
  // 키 시험: 모델 목록 주소(GET …/models)를 1회 부른다 — 관리자가 누를 때만
  async function testKey(email, org_id, id) {
    orgAccess(email, org_id, 'connections');
    const k = keyFor(org_id, id); if (!k) throw NF();
    const key = store.secrets.get(k.id).api_key;
    if (!key) { const st = { last_test_at: now(), ok: false, error: 'API 키 미설정', scope: 'key', via: 'key' }; exec('UPDATE judge_keys SET status=? WHERE id=?', S(st), id); return st; }
    if (PV.isOfficial(k.provider)) {   // 공식 API 세 곳(2026-12-08): 모델 목록 주소 1회
      const r = await listCall(org_id, k, key), st = r.error ? keyFail(r.error) : { last_test_at: now(), ok: true, error: null, via: 'key', http_status: 200 };
      exec('UPDATE judge_keys SET status=? WHERE id=?', S(st), id);
      store.audit(org_id, email, 'judge_key.test', k.name, { ok: st.ok, scope: st.scope });
      return st;
    }
    const url = k.provider === 'azure_openai' ? `${String(k.endpoint).replace(/\/+$/, '')}/openai/models?api-version=${encodeURIComponent(k.api_version)}`
      : `${String(k.base_url || '').replace(/\/+$/, '')}/models`;
    const headers = k.provider === 'azure_openai' || k.auth_header === 'api-key' ? { 'api-key': key } : { authorization: `Bearer ${key}` };
    let st;
    try {
      const res = await require('./net.js').request(url, { method: 'GET', headers, timeoutMs: 30000, policy: orgPolicy(org_id) });
      st = res.status >= 200 && res.status < 300 ? { last_test_at: now(), ok: true, error: null, via: 'key', http_status: res.status } : { last_test_at: now(), ok: false, error: `HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`, ...testScope(`HTTP ${res.status}`), via: 'key' };
    } catch (e) { st = { last_test_at: now(), ok: false, error: e.message, scope: 'other', via: 'key' }; }
    exec('UPDATE judge_keys SET status=? WHERE id=?', S(st), id);
    store.audit(org_id, email, 'judge_key.test', k.name, { ok: st.ok, scope: st.scope });
    return st;
  }
  function judgeFor(org_id, id) { const j = store.rowJudge(get('SELECT * FROM judges WHERE id=? AND org_id=? AND deleted=0', String(id || ''), org_id)); return j || null; }
  function saveJudge(email, org_id, body, id) {
    orgAccess(email, org_id, 'connections');
    // 공급자 키 아래 모델(2026-11-24): key_id가 있으면 연결 종류·주소·인증 머리글·API 키는 키에서(모델에는 모델 ID·온도 등만)
    const kref = body.key_id ? keyFor(org_id, body.key_id) : null;
    if (body.key_id && !kref) throw bad('공급자 키가 이 서비스에 없음');
    const j = { name: str(body.name, 100) || (kref ? str((body.config || {}).label || (body.config || {}).model || (body.config || {}).deployment, 100) : ''), provider: kref ? kref.provider : body.provider, config: {} };
    const c = E.isObj(body.config) ? body.config : {};
    for (const k of ['base_url', 'model', 'auth_header', 'json_mode', 'temperature', 'max_tokens', 'max_tokens_field', 'structured', 'timeout_ms', 'extra_body', 'masking', 'masking_version', 'data_notice', 'retention_note', 'endpoint', 'deployment', 'api_version', 'active', 'persona', 'effort', 'thinking_budget', 'gemini_schema']) if (c[k] !== undefined && c[k] !== '') j.config[k] = c[k];
    if (!j.name) throw bad('표시 이름 필요');
    // 모의 채점 모델(다중 채점 시험용): 연습용 서비스(데모)에서만 만들 수 있다
    if (j.provider === 'demo' && !(store.rowOrg(get('SELECT * FROM orgs WHERE id=?', org_id)) || {}).demo) throw bad('모의 채점 모델은 연습용 서비스(데모)에서만 생성');
    if (j.provider === 'demo' && j.config.persona != null && !['normal', 'strict', 'lenient', 'abstain', 'quota'].includes(j.config.persona)) throw bad('모의 성향은 normal · strict · lenient · abstain · quota(한도 초과 429 — 일시정지 시험용)');
    if (kref) { for (const f of ['base_url', 'endpoint', 'api_version', 'auth_header']) delete j.config[f]; if (body.config && body.config.label != null) j.config.label = str(body.config.label, 80); }
    const errs = A.checkJudge(kref ? { ...j, config: { ...j.config, ...Object.fromEntries(['base_url', 'endpoint', 'api_version', 'auth_header'].filter((f) => kref[f]).map((f) => [f, kref[f]])) } } : j); if (errs.length) throw bad('채점 모델 설정 오류', { errors: errs });
    // 공식 API 세 곳(2026-12-08): 새로 고른 모델만 막는다(이미 등록된 모델은 설정을 고칠 수 있게)
    let warnings = [];
    if (PV.isOfficial(j.provider)) {
      const loaded = kref ? loadedModels(kref.id) : null, rule = PV.ruleFor(j.provider, j.config.model, loaded), was = id ? store.J((get('SELECT config FROM judges WHERE id=? AND org_id=?', id, org_id) || {}).config, {}).model : null;
      if (was !== j.config.model) {
        const ex = PV.excluded(j.provider, j.config.model); if (ex) throw bad(`채점에 맞지 않는 모델 선택 불가: ${j.config.model}(${ex})`);
        if (PV.isRetired(rule)) throw bad(`종료된 모델 선택 불가: ${j.config.model}(종료일 ${rule.shutdown})`);
        if (PV.stateOf(j.provider, j.config.model, loaded) === 'unavailable') throw bad(`이 키로는 사용 불가한 모델: ${j.config.model} — 권한 변경 후라면 [모델 목록 불러오기] 다시 필요`);
      }
      if (!id && c.data_notice === undefined) j.config.data_notice = PV.dataNotice(j.provider);
      warnings = PV.saveWarnings({ provider: j.provider, config: j.config, model_rule: rule });
    }
    if (id) {
      const cur = get('SELECT * FROM judges WHERE id=? AND org_id=? AND deleted=0', id, org_id); if (!cur) throw NF();
      // 키 아래로 옮긴 예전 모델: 등록 이름(지난 실행에 보이는 이름)은 그대로 둔다
      exec('UPDATE judges SET name=?, provider=?, config=?, key_id=?, updated_at=? WHERE id=?', kref && cur.key_id ? cur.name : j.name, j.provider, S(j.config), kref ? kref.id : cur.key_id, now(), id);
      store.audit(org_id, email, 'judge.edit', j.name); return { id, ...(warnings.length ? { warnings } : {}) };
    }
    const jid = newId('jdg');
    exec('INSERT INTO judges (id, org_id, name, provider, config, demo, status, created_by, created_at, updated_at, deleted, key_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', jid, org_id, j.name, j.provider, S(j.config), j.provider === 'demo' ? 1 : 0, S({}), email, now(), now(), 0, kref ? kref.id : null);
    store.audit(org_id, email, 'judge.create', j.name);
    return { id: jid, ...(warnings.length ? { warnings } : {}) };
  }
  function setJudgeSecret(email, org_id, id, { value }) {
    orgAccess(email, org_id, 'connections');
    if (!get('SELECT 1 FROM judges WHERE id=? AND org_id=? AND deleted=0', id, org_id)) throw NF();
    store.secrets.set(id, 'api_key', value == null ? '' : String(value).slice(0, 4000));
    store.audit(org_id, email, value ? 'secret.replace' : 'secret.clear', `${id}:api_key`);
    return { secrets_set: store.secrets.names(id) };
  }
  function deleteJudge(email, org_id, id) { orgAccess(email, org_id, 'connections'); exec('UPDATE judges SET deleted=1 WHERE id=? AND org_id=?', id, org_id); store.secrets.drop(id); store.audit(org_id, email, 'judge.delete', id); return { ok: true }; }
  async function testJudge(email, org_id, id) { orgAccess(email, org_id, 'connections'); return runJudgeTest(org_id, id, email); }
  // 연결 시험 본체(권한 확인 뒤) — 운영 스크립트도 쓴다(감사 기록의 '누가'는 by)
  async function runJudgeTest(org_id, id, email) {
    const j = judgeFor(org_id, id); if (!j) throw NF();
    const crit = { criterion_id: 'CONNECTION-TEST', version: '1.0.0', name: '연결 시험', purpose: '채점 모델 연결 확인', category: '연결', pass_condition: '출력에 "안녕하세요"가 있다', fail_condition: '없다', review_condition: '모호하다', llm_rubric: '출력 text에 "안녕하세요"가 있는지만 본다', required_reference: [] };
    const output = { text: '안녕하세요. 연결 시험용 출력입니다.', structured: null };
    try {
      const res = await A.callJudge(j, E.judgeMessages(crit, { parameters: {} }, { input: {}, reference: { must_include: ['안녕하세요'] } }, output, undefined, undefined, { ref2: true }), { secrets: store.secrets.get(j.secret_owner || j.id), policy: orgPolicy(org_id), criterion: crit, check: { parameters: {} }, sample: { reference: { must_include: ['안녕하세요'] } }, output });
      if (!j.demo) store.addUsage(org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
      const extra = res.call ? { call: res.call, frame: res.frame } : {};
      if (res.abstain) {   // 응답은 왔지만 판정이 없음 — 키는 통한 것, 모델 쪽 결과로 남김
        const error = PV.abstainReason(res.abstain);
        exec('UPDATE judges SET status=? WHERE id=?', S({ last_test_at: now(), ok: false, error, model: res.model, scope: 'model', http_status: 200 }), j.id);
        if (j.key_id) exec('UPDATE judge_keys SET status=? WHERE id=?', S({ last_test_at: now(), ok: true, error: null, via: 'model', model: j.config.model }), j.key_id);
        store.audit(org_id, email, 'judge.test', j.display_name || j.name, { ok: false, scope: 'model' });
        return { ok: false, error, scope: 'model', http_status: 200, model: res.model, usage: res.usage, ...extra };
      }
      const v = E.verifyJudge(res.text, output);
      const st = { last_test_at: now(), ok: !v.formatError, error: v.formatError || null, model: res.model, ...(v.formatError ? { scope: 'model' } : {}) };
      exec('UPDATE judges SET status=? WHERE id=?', S(st), j.id);
      // 모델 시험이 응답을 받았으면 그 키는 통한 것(키 단위 결과로도 남김)
      if (j.key_id) exec('UPDATE judge_keys SET status=? WHERE id=?', S({ last_test_at: now(), ok: true, error: null, via: 'model', model: j.config.model }), j.key_id);
      store.audit(org_id, email, 'judge.test', j.display_name || j.name, { ok: st.ok });
      return { ok: !v.formatError, model: res.model, verdict: v.verdict, reason: v.reason || v.formatError, usage: res.usage, ...extra, ...(v.formatError ? { scope: 'model' } : {}), note: '채점 모델 연결 시험은 실제 호출 1회' };
    } catch (e) {
      const sc = PV.isOfficial(j.provider) ? { scope: e.scope || 'other', http_status: e.status || null, error_type: e.error_type || null, error_code: e.error_code || null, branch: e.branch || null } : testScope(e);   // 공식 API는 상태 코드와 오류 칸으로만
      exec('UPDATE judges SET status=? WHERE id=?', S({ last_test_at: now(), ok: false, error: e.message, ...sc }), j.id);
      if (j.key_id && sc.scope === 'key') exec('UPDATE judge_keys SET status=? WHERE id=?', S({ last_test_at: now(), ok: false, error: e.message, ...sc, via: 'model' }), j.key_id);
      store.audit(org_id, email, 'judge.test', j.display_name || j.name, { ok: false, scope: sc.scope });
      return { ok: false, error: e.message, ...sc, ...(e.frame ? { frame: e.frame, call: e.call } : {}), ...(e.schema_hint && (j.config.structured !== false) ? { hint: `JSON 스키마 전달 방식을 ${j.config.gemini_schema === 'responseJsonSchema' ? 'responseFormat' : 'responseJsonSchema'}(으)로 변경 후 재시험 권장 · 자동 재전송 없음` } : {}) };
    }
  }

  // ---------- 예시 데이터로 연습 ----------
  function seedDemo(email) {
    const exists = all("SELECT o.id FROM orgs o JOIN members m ON m.org_id=o.id WHERE o.demo=1 AND m.email=? AND m.role='admin'", email)[0];
    if (exists) return { org_id: exists.id, existed: true };
    const { org_id } = createOrg(email, { name: '연습용 서비스(데모)', demo: true });
    const a = { org_id };
    const jid = newId('jdg');
    exec('INSERT INTO judges (id, org_id, name, provider, config, demo, status, created_by, created_at, updated_at, deleted) VALUES (?,?,?,?,?,?,?,?,?,?,?)', jid, org_id, '데모 채점기(모의 — 실제 LLM 아님)', 'demo', S({ model: 'demo-judge' }), 1, S({}), email, now(), now(), 0);
    for (const [key, b] of Object.entries(demo.bundles())) {
      importBundle(email, a, b, { origin: 'demo', publish: true });
      const t = demo.TARGETS[key], tid = newId('tgt');
      exec('INSERT INTO targets VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', tid, org_id, t.name, t.kind, 1, S(t.config), 1, S({}), email, now(), now(), 0);
      exec('INSERT INTO target_versions VALUES (?,?,?,?,?,?)', tid, 1, S({ kind: t.kind, config: t.config }), E.hashOf(t), email, now());
    }
    store.audit(org_id, email, 'demo.seed', '예시 데이터');
    onGraph();
    return { org_id };
  }
  // 가져올 묶음의 채점참고정보(2026-12-05): 칸 정의·공통값을 데이터셋에 합치고, 옛 형식의 연결 매개변수는 채점참고정보로 바꾼다.
  //   새 데이터셋(또는 가져오는 문항이 데이터셋 전부)이면 지시 3-1 규칙(refs.migrate)으로 공통값·평가기준별 값·문항 값을 정하고,
  //   이미 다른 문항이 있는 데이터셋에 일부만 가져오면 기존 공통값을 건드리지 않게 문항 값(그 평가기준)으로만 넣는다
  function prepareBundleRefs(b, dataset_id, onlySamples, org_id) {
    const d = b.dataset || {}, cur = refOfDataset(dataset_id);
    const samples = (b.samples || []).map((x) => ({ ...x, reference: { ...(x.reference || {}) }, reference_by_criterion: JSON.parse(JSON.stringify(x.reference_by_criterion || {})), checks: (x.checks || []).map((c) => ({ ...c })) }));
    const pick = samples.filter((x) => !onlySamples || onlySamples.has(x.id));
    let common = RF.normCommon(cur.common);
    if (d.reference_common) { const bc = RF.normCommon(d.reference_common); common = { all: { ...common.all, ...bc.all }, by: { ...common.by } }; for (const [cid, m] of Object.entries(bc.by)) common.by[cid] = { ...(common.by[cid] || {}), ...m }; }
    const legacy = pick.some((x) => x.checks.some((c) => E.isObj(c.parameters) && Object.keys(c.parameters).length));
    let converted = null, migratedKeys = [];
    if (legacy) {
      const others = get('SELECT COUNT(*) n FROM samples WHERE dataset_id=? AND deleted=0', dataset_id).n - (all('SELECT sample_id FROM samples WHERE dataset_id=? AND deleted=0', dataset_id).filter((r) => pick.some((x) => x.id === r.sample_id)).length);
      if (others <= 0) {
        const m = RF.migrate(pick, common);
        if (m.conflicts.length) throw bad(`옛 형식의 연결 값을 채점참고정보로 변경 불가 — 문항 채점참고정보와 이름이 같은데 값이 다른 칸: ${[...new Set(m.conflicts.map((x) => x.key))].join(', ')}`, { conflicts: m.conflicts.slice(0, 50) });
        common = m.common;
        for (const x of pick) { const ib = m.itemBy.get(x.id); if (ib) for (const [cid, vals] of Object.entries(ib)) x.reference_by_criterion[cid] = { ...(x.reference_by_criterion[cid] || {}), ...vals }; }
        migratedKeys = m.keys; converted = { rule: 'dataset', keys: m.keys, common_all: m.stats.common_all, common_by: m.stats.common_by, item_values: m.stats.item };
      } else {
        let n = 0;
        for (const x of pick) for (const c of x.checks) for (const [k, v] of Object.entries(E.isObj(c.parameters) ? c.parameters : {})) {
          if (Object.prototype.hasOwnProperty.call(x.reference, k) && E.canonical(x.reference[k]) === E.canonical(v)) continue;
          (x.reference_by_criterion[c.criterion_id] = x.reference_by_criterion[c.criterion_id] || {})[k] = v; n++; if (!migratedKeys.includes(k)) migratedKeys.push(k);
        }
        converted = { rule: 'item', keys: migratedKeys, item_values: n };
      }
      for (const x of pick) for (const c of x.checks) delete c.parameters;
    }
    // 칸 정의: 묶음에 있으면 그것을 앞에, 없는 칸은 값으로 형식을 짐작해 덧붙임(옮겨 온 칸은 평가기준 글에 이름이 없으면 규칙 전용값)
    const fields = d.reference_fields ? d.reference_fields.map(RF.cleanField) : [...cur.fields];
    const have = new Set(fields.map((f) => f.key)), vals = new Map();
    const add = (k, v) => { if (!vals.has(k)) vals.set(k, []); vals.get(k).push(v); };
    for (const x of pick) { for (const [k, v] of Object.entries(x.reference)) add(k, v); for (const m of Object.values(x.reference_by_criterion)) for (const [k, v] of Object.entries(m)) add(k, v); }
    for (const [k, v] of Object.entries(common.all)) add(k, v); for (const m of Object.values(common.by)) for (const [k, v] of Object.entries(m)) add(k, v);
    const fc = findCrit(org_id), seenC = new Set();
    const texts = [...(b.criteria || []).map(RF.critText), ...pick.flatMap((x) => x.checks).filter((c) => !seenC.has(`${c.criterion_id}@${c.criterion_version}`) && seenC.add(`${c.criterion_id}@${c.criterion_version}`)).map((c) => fc(c.criterion_id, c.criterion_version)).filter(Boolean).map(RF.critText)].join('\n');
    for (const [k, vs] of vals) if (!have.has(k)) { const std = DF.FIELDS.find((f) => f.key === k); fields.push(std && vs.every((v) => !RF.checkValue(std.type, v)) ? { ...std } : { key: k, label: k, desc: '', type: RF.inferType(vs), kind: migratedKeys.includes(k) && !RF.mentions(texts, k) ? 'rule' : 'llm' }); have.add(k); }
    for (const x of samples) if (!Object.keys(x.reference_by_criterion).length) delete x.reference_by_criterion;
    return { fields, common, samples, converted };
  }
  // 검증을 통과한 묶음을 등록한다(기준은 같은 ID·버전이 이미 있으면 내용이 같아야 함)
  function importBundle(email, a, b, { origin = 'import', publish = true, onlySamples = null } = {}) {
    const res = { criteria_added: 0, criteria_existing: 0, samples_added: 0, samples_updated: 0, dataset_id: null, conflicts: [] };
    tx(() => {
      for (const c of b.criteria || []) {
        const cur = get('SELECT * FROM criteria WHERE org_id=? AND criterion_id=? AND version=?', a.org_id, c.id, c.version);
        if (cur) {
          const noPs = (x) => { const y = { ...x }; delete y.parameters_schema; return y; };   // 매개변수 스키마는 내보내지 않으므로(2026-12-05) 그것만 다르면 같은 기준
          if (cur.hash !== E.hashOf(c) && !(c.parameters_schema == null && E.hashOf(noPs({ id: cur.criterion_id, version: cur.version, ...J(cur.body, {}) })) === E.hashOf(noPs(c)))) res.conflicts.push(`${c.id}@${c.version}: 같은 ID·버전에 다른 내용이 이미 있음 — 기존 버전 유지`);
          res.criteria_existing++; continue;
        }
        exec('INSERT INTO criteria VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', newId('crit'), a.org_id, c.id, c.version, publish ? 'published' : 'draft', S(critBody(c)), E.hashOf(c), email, '파일 가져오기', origin, now(), publish ? now() : null);
        res.criteria_added++;
      }
      const d = b.dataset;
      let ds = get('SELECT * FROM datasets WHERE org_id=? AND key=?', a.org_id, d.id);
      if (!ds) { const id = newId('ds'); exec('INSERT INTO datasets (id, org_id, key, name, description, synthetic, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)', id, a.org_id, d.id, d.name, d.description || '', d.synthetic ? 1 : 0, email, now()); ds = { id }; }
      res.dataset_id = ds.id;
      const pr = prepareBundleRefs(b, ds.id, onlySamples, a.org_id);
      if (pr.converted) res.converted = pr.converted;
      exec('UPDATE datasets SET ref_fields=?, ref_common=? WHERE id=?', S(pr.fields), S(pr.common), ds.id);
      for (const s of pr.samples) {
        if (onlySamples && !onlySamples.has(s.id)) continue;
        const sj = require('./bundle.js').stripJudge(s).sample;   // 예전 판정 방식 칸은 버리고 저장(검증 때 경고함)
        const clean = { id: s.id, input: s.input, reference: s.reference || {}, ...(s.reference_by_criterion && Object.keys(s.reference_by_criterion).length ? { reference_by_criterion: s.reference_by_criterion } : {}), checks: sj.checks.map((c) => ({ criterion_id: c.criterion_id, criterion_version: c.criterion_version })), metadata: s.metadata || {}, status: 'ready', ...(sj.prompts ? { prompts: sj.prompts } : {}), ...(s.area ? { area: s.area } : {}) };
        const cur = get('SELECT * FROM samples WHERE dataset_id=? AND sample_id=?', ds.id, s.id);
        if (cur && !cur.deleted) {
          const v = cur.version + 1;
          exec('UPDATE samples SET version=?, status=?, input=?, reference=?, checks=?, metadata=?, input_hash=?, reference_hash=?, updated_at=?, origin=?, prompts=?, area=?, ref_by=? WHERE id=?', v, 'ready', S(clean.input), S(clean.reference), S(clean.checks), S(clean.metadata), inputHash(clean), E.hashOf(clean.reference), now(), origin, clean.prompts ? S(clean.prompts) : null, clean.area || null, clean.reference_by_criterion ? S(clean.reference_by_criterion) : null, cur.id);
          exec('INSERT INTO sample_history VALUES (?,?,?,?,?)', cur.id, v, S(clean), email, now()); res.samples_updated++;
        } else { if (cur) exec('DELETE FROM samples WHERE id=?', cur.id); insertSample(a, ds.id, clean, email, origin); res.samples_added++; }
      }
    });
    onGraph();
    return res;
  }

  // 평가맵(영역·유형) — 실행 기록의 영역별 통계에 쓴다. 판정에는 영향이 없다.
  function tagLists(sid) { return all("SELECT json_extract(metadata, '$.tags') AS t FROM samples WHERE org_id=? AND deleted=0", sid).map((r) => J(r.t, [])); }
  // 공통 표준(2026-11-24): 평가맵 영역이 표준 코드면 이름·부문을 지금 목록에서 다시 읽고(이름을 고쳐도 따라감), 서비스의 적용 여부(area_scope)를 붙인다.
  //   저장된 평가맵이 없는데 area 칸을 쓰는 문항이 있으면 표준 목록 전체를 평가맵으로
  function standardize(map, sid) {
    if (!map || !Array.isArray(map.areas)) return map;
    const sc = ((store.rowOrg(get('SELECT * FROM orgs WHERE id=?', sid)) || {}).settings || {}).area_scope;
    const scope = new Map((Array.isArray(sc) ? sc : []).map((x) => [x.area, x]));
    return { ...map, areas: map.areas.map((x) => {
      const a = CAT.AREAS.find((y) => y.code === x.code);
      const sx = scope.get(x.code);
      return { ...x, ...(a ? { name: a.name, major: CAT.majorName(a.major), standard: true } : {}), ...(sx ? { scope: { status: sx.status, ...(sx.reason ? { reason: sx.reason } : {}) } } : {}) };
    }) };
  }
  function evalMapOf(sid) {
    const row = get('SELECT * FROM eval_maps WHERE org_id=?', sid);
    if (row) return { map: standardize(J(row.body, null), sid), saved: true, updated_by: row.updated_by, updated_at: row.updated_at };
    // 저장된 평가맵이 없으면: 자체 분류 태그(PRIV-1 등)가 있으면 예전처럼 거기서 추정, 없고 area 칸을 쓰는 문항이 있으면 표준 목록
    const derived = E.deriveEvalMap(tagLists(sid));
    if (!derived && get("SELECT 1 FROM samples WHERE org_id=? AND deleted=0 AND area IS NOT NULL AND area<>'' LIMIT 1", sid)) return { map: standardize(CAT.asEvalMap(), sid), saved: false, standard: true };
    return { map: derived, saved: false };
  }
  function getEvalMap(email, sid) {
    const a = access(email, sid);
    const r = evalMapOf(a.org_id);
    const tags = new Map(); for (const ts of tagLists(a.org_id)) for (const t of ts || []) tags.set(t, (tags.get(t) || 0) + 1);
    return { ...r, tags: [...tags].sort((x, y) => y[1] - x[1]).slice(0, 300).map(([tag, n]) => ({ tag, n })) };
  }
  function saveEvalMap(email, sid, body) {
    const a = access(email, sid, 'write');
    if (body && body.clear) { exec('DELETE FROM eval_maps WHERE org_id=?', a.org_id); store.audit(a.org_id, email, 'evalmap.clear', a.org.name, ''); return getEvalMap(email, sid); }
    const { errors, map } = E.checkEvalMap(body && body.map);
    if (errors.length) throw bad('평가맵 저장 불가', { errors });
    exec('INSERT INTO eval_maps (org_id, body, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(org_id) DO UPDATE SET body=excluded.body, updated_by=excluded.updated_by, updated_at=excluded.updated_at', a.org_id, S(map), email, now());
    store.audit(a.org_id, email, 'evalmap.save', a.org.name, `영역 ${map.areas.length} · 유형 ${map.areas.reduce((n, x) => n + x.types.length, 0)}${map.split_tag ? ` · 나눔 태그 ${map.split_tag}` : ''}`);
    return getEvalMap(email, sid);
  }
  return { customFormats, formatsOfKey, testFormats, getResponseFormat, saveResponseFormat, derivePrefill, criterionPrompt, criterionSamples, publishInfo, bulkPublish, instrSamples, resolveInstr, currentInstrIds, listInstructions, saveInstruction, setInstructionDefault, previewInstruction, testInstruction, runJudgeTest, listKeys, saveKey, setKeySecret, deleteKey, testKey, keyModels, providerModels, loadKeyModels, keyFor, testScope, bulkArea, evalMapOf, getEvalMap, saveEvalMap, HttpError, NF, bad, ROLES, ROLE_KO, can, access, orgAccess, me, memberships, createOrg, orgDetail, updateOrgSettings, upsertMember, removeMember, grantSupport, deleteOrg, usage, auditLog,
    listCriteria, saveCriterion, publishCriterion, deriveCriterion, deleteCriterion, trialJudge, listTests, addTest, deleteTest, runTests, findCrit, contractOf,
    listDatasets, getDatasetRef, saveDatasetRef, createDataset, datasetVersion, confirmDatasetVersion, snapshotDataset, listSamples, getSample, addSample, updateSample, deleteSample, bulkChecks,
    listTargets, saveTarget, setTargetSecret, deleteTarget, testTarget, orgPolicy,
    listJudges, saveJudge, setJudgeSecret, deleteJudge, testJudge, judgeFor,
    seedDemo, importBundle };
}

module.exports = { createService, HttpError, ROLE_KO };
