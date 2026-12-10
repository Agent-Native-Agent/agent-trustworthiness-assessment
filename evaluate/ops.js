'use strict';
// evaluate/ops.js — 운영 ANA(/ana › Work)의 관리 화면 자료. 운영자만 부른다(index.js의 opOnly).
//  · 현황판: 고객사·실행·사용량·서버를 한 장으로 + 지금 켜진 경고
//  · 고객사: 목록·상세(구성원·구성·최근 실행·월 사용량·최근 기록) + 비상 조치(일시 정지·해제)
//  · 실행 감시: 모든 고객사의 실행을 한 줄씩 + 비상 조치(실행 멈추기)
//  · 사용량 · 감사 기록 · 시스템(서버 상태·최근 오류) · 운영자 목록(operators.json)
// 고객 원문(샘플·응답·판정 근거)은 내지 않는다 — 이름·상태·수치 같은 메타데이터만.
// 비상 조치는 모두 사유를 받아 감사 기록(action 'ops.*')에 남긴다.
// 경고: 5분마다 확인해 새로 켜진 경고를 ANA 요청함(raiseRequest)에 올린다. 같은 경고는 꺼졌다 다시 켜질 때만 다시 올린다.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GB = 1024 ** 3;
// 경고 기준 — 화면(시스템 › 경고 기준)에 그대로 보인다
const RULES = {
  disk_warn_bytes: 2 * GB,          // 서버 디스크 여유가 이보다 적으면 경고
  disk_crit_bytes: 512 * 1024 ** 2, // 이보다 적으면 위험
  stuck_min: 30,                    // 실행 중인데 이 시간(분) 동안 진행 기록이 없으면 '멈춘 실행'
  queued_min: 60,                   // 대기열에서 이 시간(분) 넘게 기다리면 경고
  fail_window_h: 24,                // 최근 이 시간 안에 끝난 실행으로 실패율을 본다
  fail_runs: 2,                     // 그 안에 시스템 실패(failed)가 이만큼이면 경고
  err_rate: 0.2,                    // 대상 호출 오류 비율이 이 이상이면 경고(아래 최소 건수 이상일 때)
  err_min_attempts: 20,
};
const ACTIVE = ['queued', 'running', 'stopping'];
const DONE = ['completed', 'completed_with_errors', 'stopped', 'failed'];
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

function createOps(store, { runner, files, HttpError, dataDir, operatorsFile = '', envOperators = '', raiseRequest = null, log = console, diskStat, now = () => Date.now(), errors = [] } = {}) {
  const { all, get, run: exec, J, S } = store;
  const bad = (m, s = 422) => new HttpError(s, m);
  const NF = () => new HttpError(404, '찾을 수 없음');
  exec(`CREATE TABLE IF NOT EXISTS ops_alerts (key TEXT PRIMARY KEY, level TEXT, title TEXT, detail TEXT, ref TEXT, first_at INTEGER, last_at INTEGER, raised_at INTEGER, request_id INTEGER, cleared_at INTEGER)`);
  const month = () => new Date(now()).toISOString().slice(0, 7);
  const orgName = (id) => (get('SELECT name FROM orgs WHERE id=?', id) || {}).name || id;
  const stat = diskStat || (() => { const s = fs.statfsSync(dataDir); return { total: Number(s.blocks) * Number(s.bsize), free: Number(s.bavail) * Number(s.bsize) }; });

  // ---------- 실행 한 줄 ----------
  function runRow(r) {
    const c = J(r.counts, {}), st = J(r.stop, null);
    const total = c.attempts || 0, done = c.processed || 0;
    const t = now();
    const stuck = r.status === 'running' && t - (r.updated_at || r.started_at || r.created_at) > RULES.stuck_min * 60e3;
    const waitLong = r.status === 'queued' && t - r.created_at > RULES.queued_min * 60e3;
    return { id: r.id, name: r.name, mode: r.mode, demo: !!r.demo, status: r.status, stage: r.stage || '', stage_note: r.stage_note || '', queue_note: r.queue_note || '',
      org_id: r.org_id, org: r.org_name, created_by: r.created_by,
      created_at: r.created_at, started_at: r.started_at, ended_at: r.ended_at, updated_at: r.updated_at,
      progress: { done, total, target_errors: c.target_errors || 0, unknown: c.unknown || 0, judged: c.judged || 0, judgments: c.judgments_planned || 0, target_calls: c.target_calls || 0, judge_calls: c.judge_calls || 0 },
      stop: st ? { kind: st.kind, reason: st.reason, by: st.by } : null, stuck, wait_long: waitLong };
  }
  const RUN_SQL = 'SELECT r.*, o.name org_name FROM runs r LEFT JOIN orgs o ON o.id=r.org_id';

  function listRuns({ status = 'active', org = '', q = '', limit = 200 } = {}) {
    const where = [], args = [];
    if (status === 'active') where.push(`r.status IN (${ACTIVE.map(() => '?').join(',')})`), args.push(...ACTIVE);
    else if (status === 'problem') where.push("(r.status IN ('failed','completed_with_errors') OR (r.status='stopped' AND json_extract(r.stop,'$.kind') IN ('system','limit','operator')))");
    else if (status && status !== 'all') where.push('r.status=?'), args.push(status);
    if (org) where.push('r.org_id=?'), args.push(org);
    if (q) where.push('(r.name LIKE ? OR r.id LIKE ? OR o.name LIKE ?)'), args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    const lim = Math.max(1, Math.min(500, Number(limit) || 200));
    const rows = all(`${RUN_SQL}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC LIMIT ${lim}`, ...args).map(runRow);
    const tally = Object.fromEntries(all('SELECT status, COUNT(*) n FROM runs GROUP BY status').map((x) => [x.status, x.n]));
    return { runs: rows, tally, orgs: all('SELECT id, name, demo FROM orgs ORDER BY name').map((o) => ({ id: o.id, name: o.name, demo: !!o.demo })) };
  }

  // 멈춤을 요청한 실행이 이 서버에서 돌고 있지 않으면(작업자가 없는 실행) 실행기를 붙여 정리까지 마치게 한다
  function settle(id) {
    const r = get('SELECT status FROM runs WHERE id=?', id);
    if (r && r.status === 'stopping' && runner.isLive && !runner.isLive(id) && runner.start) runner.start(id);
  }
  // 비상 조치: 실행 멈추기
  function stopRun(email, id, { reason } = {}) {
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw bad('중지 사유 입력 필요');
    const r = get('SELECT * FROM runs WHERE id=?', String(id || ''));
    if (!r) throw NF();
    if (!ACTIVE.includes(r.status)) throw bad('이미 종료된 실행', 409);
    const out = runner.requestStop(r.id, email, `운영자 중지: ${why}`, 'operator'); settle(r.id);
    store.audit(r.org_id, email, 'ops.run.stop', r.id, { reason: why, run: r.name });
    return { run: runRow({ ...get(`${RUN_SQL} WHERE r.id=?`, r.id), ...(out || {}) }) };
  }

  // ---------- 고객사 ----------
  function orgRow(o) {
    const m = month(), s = J(o.settings, {});
    return { id: o.id, name: o.name, demo: !!o.demo, created_at: o.created_at, created_by: o.created_by,
      members: get("SELECT COUNT(*) n FROM members WHERE org_id=? AND role<>'support'", o.id).n,
      admins: all("SELECT email FROM members WHERE org_id=? AND role='admin'", o.id).map((x) => x.email),
      runs: get('SELECT COUNT(*) n FROM runs WHERE org_id=?', o.id).n,
      active_runs: get(`SELECT COUNT(*) n FROM runs WHERE org_id=? AND status IN (${ACTIVE.map(() => '?').join(',')})`, o.id, ...ACTIVE).n,
      failed_24h: get("SELECT COUNT(*) n FROM runs WHERE org_id=? AND status='failed' AND ended_at>?", o.id, now() - RULES.fail_window_h * 3600e3).n,
      last_run_at: (get('SELECT MAX(created_at) m FROM runs WHERE org_id=?', o.id) || {}).m || null,
      usage: get('SELECT target_calls, judge_calls, input_tokens, output_tokens, unmetered_judge_calls FROM usage WHERE org_id=? AND month=?', o.id, m) || null,
      limits: s.monthly_limits || {}, suspended: s.suspended || null,
      support_grants: all("SELECT email, purpose, expires_at FROM members WHERE org_id=? AND role='support' AND expires_at > ?", o.id, now()) };
  }
  function listOrgs() { return { orgs: all('SELECT * FROM orgs ORDER BY created_at').map(orgRow) }; }
  function orgDetail(id) {
    const o = get('SELECT * FROM orgs WHERE id=?', String(id || ''));
    if (!o) throw NF();
    const s = J(o.settings, {});
    return { org: orgRow(o),
      settings: { max_concurrent_runs: s.max_concurrent_runs || 3, max_target_concurrency: s.max_target_concurrency || 4, retention_days: s.retention_days || 90, monthly_limits: s.monthly_limits || {}, allow_internal: s.allow_internal || [] },
      members: all('SELECT email, role, expires_at, purpose, added_by, added_at FROM members WHERE org_id=? ORDER BY role, email', o.id).map((x) => ({ ...x, expired: !!(x.expires_at && x.expires_at < now()) })),
      contents: { samples: get('SELECT COUNT(*) n FROM samples WHERE org_id=? AND deleted=0', o.id).n,
        datasets: get('SELECT COUNT(*) n FROM datasets WHERE org_id=?', o.id).n,
        criteria: get("SELECT COUNT(DISTINCT criterion_id) n FROM criteria WHERE org_id=? AND status='published'", o.id).n,
        targets: get('SELECT COUNT(*) n FROM targets WHERE org_id=? AND deleted=0', o.id).n },
      judges: all('SELECT id, name, provider, demo FROM judges WHERE org_id=? AND deleted=0', o.id).map((j) => ({ ...j, demo: !!j.demo })),
      runs: all(`${RUN_SQL} WHERE r.org_id=? ORDER BY r.created_at DESC LIMIT 20`, o.id).map(runRow),
      usage: all('SELECT * FROM usage WHERE org_id=? ORDER BY month DESC LIMIT 12', o.id),
      audit: all('SELECT * FROM audit WHERE org_id=? ORDER BY at DESC LIMIT 30', o.id).map(auditRow) };
  }
  // 비상 조치: 고객사 일시 정지 — 새 실행을 막고, 진행 중·대기 실행을 멈춘다. 보기·내보내기는 그대로
  function suspendOrg(email, id, { reason } = {}) {
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw bad('일시 정지 사유 입력 필요');
    const o = get('SELECT * FROM orgs WHERE id=?', String(id || ''));
    if (!o) throw NF();
    const s = J(o.settings, {});
    if (s.suspended) throw bad('이미 일시 정지된 고객사', 409);
    s.suspended = { by: email, at: now(), reason: why };
    exec('UPDATE orgs SET settings=? WHERE id=?', S(s), o.id);
    const stopped = [];
    for (const r of all(`SELECT id FROM runs WHERE org_id=? AND status IN (${ACTIVE.map(() => '?').join(',')})`, o.id, ...ACTIVE)) {
      try { runner.requestStop(r.id, email, `운영자 일시 정지: ${why}`, 'operator'); settle(r.id); stopped.push(r.id); } catch (e) { log.error('[ops] 일시 정지 중 실행 멈추기', r.id, e.message); }
    }
    store.audit(o.id, email, 'ops.org.suspend', o.name, { reason: why, stopped_runs: stopped });
    return { ok: true, stopped_runs: stopped.length, org: orgRow(get('SELECT * FROM orgs WHERE id=?', o.id)) };
  }
  function resumeOrg(email, id, { reason } = {}) {
    const o = get('SELECT * FROM orgs WHERE id=?', String(id || ''));
    if (!o) throw NF();
    const s = J(o.settings, {});
    if (!s.suspended) throw bad('일시 정지 상태 아님', 409);
    const prev = s.suspended; delete s.suspended;
    exec('UPDATE orgs SET settings=? WHERE id=?', S(s), o.id);
    store.audit(o.id, email, 'ops.org.resume', o.name, { reason: String(reason || '').trim().slice(0, 300), suspended: prev });
    return { ok: true, org: orgRow(get('SELECT * FROM orgs WHERE id=?', o.id)) };
  }

  // 서비스별 접근 계정: 운영자가 고객사(서비스)에 계정을 등록하면, 그 계정으로 로그인한 사람이 업체 화면에서 그 서비스를 본다
  const MEMBER_ROLES = ['admin', 'evaluator', 'reviewer', 'viewer'];
  function setMember(email, id, { email: who, role = 'viewer', reason } = {}) {
    const o = get('SELECT * FROM orgs WHERE id=?', String(id || ''));
    if (!o) throw NF();
    const e = String(who || '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || e.length > 200) throw bad('이메일 주소 형식 오류');
    if (!MEMBER_ROLES.includes(role)) throw bad('역할은 관리자·평가자·검수자·조회자 중 하나');
    const prev = get('SELECT role FROM members WHERE org_id=? AND email=?', o.id, e);
    if (prev && prev.role === 'admin' && role !== 'admin' && get("SELECT COUNT(*) n FROM members WHERE org_id=? AND role='admin'", o.id).n <= 1) throw bad('마지막 서비스 관리자의 역할은 변경 불가');
    exec(`INSERT INTO members (org_id, email, role, flags, added_by, added_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(org_id, email) DO UPDATE SET role=excluded.role, expires_at=NULL, purpose=NULL`, o.id, e, role, S({}), email, now());
    store.audit(o.id, email, 'ops.member.set', e, { role, prev: prev ? prev.role : null, reason: String(reason || '').trim().slice(0, 300) });
    return orgDetail(o.id);
  }
  function removeMember(email, id, who, { reason } = {}) {
    const o = get('SELECT * FROM orgs WHERE id=?', String(id || ''));
    if (!o) throw NF();
    const e = String(who || '').trim().toLowerCase();
    const m = get('SELECT role FROM members WHERE org_id=? AND email=?', o.id, e);
    if (!m) throw NF();
    if (m.role === 'admin' && get("SELECT COUNT(*) n FROM members WHERE org_id=? AND role='admin'", o.id).n <= 1) throw bad('마지막 서비스 관리자는 제외 불가');
    exec('DELETE FROM members WHERE org_id=? AND email=?', o.id, e);
    store.audit(o.id, email, 'ops.member.remove', e, { role: m.role, reason: String(reason || '').trim().slice(0, 300) });
    return orgDetail(o.id);
  }

  // ---------- 사용량 ----------
  function usage({ month: mo } = {}) {
    const months = all('SELECT month, SUM(target_calls) target_calls, SUM(judge_calls) judge_calls, SUM(input_tokens) input_tokens, SUM(output_tokens) output_tokens, SUM(unmetered_judge_calls) unmetered_judge_calls FROM usage u JOIN orgs o ON o.id=u.org_id WHERE o.demo=0 GROUP BY month ORDER BY month DESC LIMIT 12');
    const m = /^\d{4}-\d{2}$/.test(String(mo || '')) ? mo : month();
    const rows = all('SELECT o.id, o.name, o.demo, o.settings, u.* FROM orgs o LEFT JOIN usage u ON u.org_id=o.id AND u.month=? ORDER BY COALESCE(u.target_calls,0) DESC, o.name', m).map((x) => {
      const lim = J(x.settings, {}).monthly_limits || {};
      return { org_id: x.id, org: x.name, demo: !!x.demo, target_calls: x.target_calls || 0, judge_calls: x.judge_calls || 0, input_tokens: x.input_tokens || 0, output_tokens: x.output_tokens || 0, unmetered_judge_calls: x.unmetered_judge_calls || 0,
        limits: { target_calls: lim.target_calls || null, judge_calls: lim.judge_calls || null } };
    });
    return { month: m, months, orgs: rows };
  }

  // ---------- 감사 기록 ----------
  function auditRow(a) { return { at: a.at, org_id: a.org_id, org: a.org_id ? orgName(a.org_id) : '', by: a.by, action: a.action, target: a.target, detail: a.detail }; }
  function auditSearch({ org = '', action = '', by = '', q = '', before = '', limit = 100 } = {}) {
    const where = [], args = [];
    if (org === '-') where.push("org_id=''"); else if (org) where.push('org_id=?'), args.push(org);
    if (action) where.push('action LIKE ?'), args.push(`${action}%`);
    if (by) where.push('by LIKE ?'), args.push(`%${by}%`);
    if (q) where.push('(target LIKE ? OR detail LIKE ?)'), args.push(`%${q}%`, `%${q}%`);
    if (Number(before)) where.push('at<?'), args.push(Number(before));
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = all(`SELECT * FROM audit${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC LIMIT ${lim + 1}`, ...args);
    const more = rows.length > lim; if (more) rows.pop();
    return { items: rows.map(auditRow), more, next: more ? rows[rows.length - 1].at : null,
      actions: all('SELECT action, COUNT(*) n FROM audit GROUP BY action ORDER BY action').map((x) => ({ action: x.action, n: x.n })),
      orgs: all('SELECT id, name FROM orgs ORDER BY name') };
  }

  // ---------- 시스템 ----------
  function dirBytes(p) { let n = 0; try { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) n += dirBytes(f); else { try { n += fs.statSync(f).size; } catch {} } } } catch {} return n; }
  function system() {
    let disk = null; try { const d = stat(); disk = { total: d.total, free: d.free, used_ratio: d.total ? 1 - d.free / d.total : null }; } catch {}
    const db = ['eval.sqlite', 'eval.sqlite-wal'].reduce((a, f) => { try { return a + fs.statSync(path.join(dataDir, f)).size; } catch { return a; } }, 0);
    const fl = files.list();
    const mem = process.memoryUsage();
    return { at: now(), disk, files_disk: fl.disk,
      storage: { db_bytes: db, files_bytes: fl.total.bytes, files_count: fl.total.count, exports_bytes: dirBytes(path.join(dataDir, 'exports')) },
      host: { hostname: os.hostname(), uptime_s: Math.round(os.uptime()), load: os.loadavg().map((x) => Math.round(x * 100) / 100), cpus: os.cpus().length, mem_total: os.totalmem(), mem_free: os.freemem() },
      process: { uptime_s: Math.round(process.uptime()), rss: mem.rss, heap_used: mem.heapUsed, node: process.version, pid: process.pid },
      runner: { active: get(`SELECT COUNT(*) n FROM runs WHERE status IN ('running','stopping') OR json_extract(judge_add,'$.status') IN ('running','stopping')`).n, queued: get("SELECT COUNT(*) n FROM runs WHERE status='queued'").n },
      errors: errors.slice(-50).reverse(),
      failed_runs: all(`${RUN_SQL} WHERE r.status='failed' ORDER BY r.ended_at DESC LIMIT 10`).map(runRow),
      rules: RULES };
  }

  // ---------- 운영자 목록(operators.json) ----------
  const readOps = () => { try { const x = JSON.parse(fs.readFileSync(operatorsFile, 'utf8')); return { ...x, emails: Array.isArray(x.emails) ? x.emails : [], domains: Array.isArray(x.domains) ? x.domains : [] }; } catch { return { emails: [], domains: [] }; } };
  const writeOps = (x) => { const tmp = operatorsFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(x, null, 2), { mode: 0o600 }); fs.renameSync(tmp, operatorsFile); };
  const envList = () => String(envOperators || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  function operators() {
    if (!operatorsFile) throw bad('운영자 목록 파일 미설정', 501);
    const x = readOps(), added = {};
    for (const a of all("SELECT at, by, target FROM audit WHERE action='ops.operator.add' ORDER BY at")) added[String(a.target).toLowerCase()] = { at: a.at, by: a.by };
    return { emails: x.emails.map((e) => ({ email: String(e).toLowerCase(), added: added[String(e).toLowerCase()] || null })), domains: x.domains, env: envList() };
  }
  function addOperator(email, { email: who } = {}) {
    if (!operatorsFile) throw bad('운영자 목록 파일 미설정', 501);
    const e = String(who || '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || e.length > 200) throw bad('이메일 주소 형식 오류');
    const x = readOps();
    if (x.emails.map((y) => String(y).toLowerCase()).includes(e)) throw bad('이미 운영자임', 409);
    x.emails.push(e); writeOps(x);
    store.audit('', email, 'ops.operator.add', e, '');
    return operators();
  }
  function removeOperator(email, who) {
    if (!operatorsFile) throw bad('운영자 목록 파일 미설정', 501);
    const e = String(who || '').trim().toLowerCase();
    if (e === String(email || '').toLowerCase()) throw bad('자기 자신은 제외 불가(다른 운영자에게 요청 필요)', 409);
    const x = readOps(), before = x.emails.length;
    x.emails = x.emails.filter((y) => String(y).toLowerCase() !== e);
    if (x.emails.length === before) throw NF();
    if (!x.emails.length && !x.domains.length && !envList().length) throw bad('마지막 운영자는 제외 불가', 409);
    writeOps(x);
    store.audit('', email, 'ops.operator.remove', e, '');
    return operators();
  }

  // ---------- 경고 ----------
  const fmtGB = (b) => `${(b / GB).toFixed(2)}GB`;
  function detect() {
    const out = [], t = now();
    try {
      const d = files.disk();
      if (d.free < RULES.disk_warn_bytes) out.push({ key: 'disk', level: d.free < RULES.disk_crit_bytes ? 'crit' : 'warn', title: '서버 디스크 여유 부족', ref: 'system',
        detail: `서버 디스크 여유 ${fmtGB(d.free)}(기준 ${fmtGB(RULES.disk_warn_bytes)}) · 디스크가 차면 실행 기록·파일함 저장 실패 · 시스템 로그 정리나 디스크 확장 필요` });
    } catch {}
    for (const r of all(`${RUN_SQL} WHERE r.status='running' AND COALESCE(r.updated_at, r.started_at, r.created_at) < ?`, t - RULES.stuck_min * 60e3)) {
      const mins = Math.round((t - (r.updated_at || r.started_at || r.created_at)) / 60e3);
      out.push({ key: `stuck:${r.id}`, level: 'warn', title: `실행 멈춤 의심 — ${r.org_name} · ${r.name}`, ref: `run:${r.id}`,
        detail: `${r.org_name}의 실행 '${r.name}'(${r.id})이 ${mins}분 동안 진행 기록 없음(단계: ${r.stage || '-'}) · Work › 실행 감시에서 확인 후 필요 시 중지` });
    }
    for (const r of all(`${RUN_SQL} WHERE r.status='queued' AND r.created_at < ?`, t - RULES.queued_min * 60e3)) {
      out.push({ key: `queued:${r.id}`, level: 'warn', title: `실행이 오래 대기 중 — ${r.org_name} · ${r.name}`, ref: `run:${r.id}`,
        detail: `${r.org_name}의 실행 '${r.name}'(${r.id})이 ${Math.round((t - r.created_at) / 60e3)}분째 대기열에 있음 ${r.queue_note || ''}`.trim() });
    }
    const since = t - RULES.fail_window_h * 3600e3;
    for (const o of all('SELECT id, name FROM orgs WHERE demo=0')) {
      const ended = all(`SELECT status, counts FROM runs WHERE org_id=? AND ended_at>? AND status IN (${DONE.map(() => '?').join(',')})`, o.id, since, ...DONE);
      const failed = ended.filter((x) => x.status === 'failed').length;
      let att = 0, err = 0; for (const x of ended) { const c = J(x.counts, {}); att += c.processed || 0; err += (c.target_errors || 0) + (c.unknown || 0); }
      const rate = att ? err / att : 0;
      if (failed >= RULES.fail_runs || (att >= RULES.err_min_attempts && rate >= RULES.err_rate)) {
        out.push({ key: `fail:${o.id}`, level: 'warn', title: `실패 급증 — ${o.name}`, ref: `org:${o.id}`,
          detail: `최근 ${RULES.fail_window_h}시간: 끝난 실행 ${ended.length}개 중 시스템 실패 ${failed}개${att ? `, 대상 호출 오류 ${err}/${att}건(${(rate * 100).toFixed(1)}%)` : ''} · 연결 상태나 대상 서비스 장애 확인 필요` });
      }
    }
    return out;
  }
  // 지금 켜진 경고를 기록하고, 새로 켜진 것은 요청함에 올린다
  function checkAlerts({ raise = true } = {}) {
    const t = now(), cur = detect(), keys = new Set(cur.map((x) => x.key));
    for (const a of cur) {
      const prev = get('SELECT * FROM ops_alerts WHERE key=?', a.key);
      const fresh = !prev || prev.cleared_at;
      if (!prev) exec('INSERT INTO ops_alerts (key, level, title, detail, ref, first_at, last_at) VALUES (?,?,?,?,?,?,?)', a.key, a.level, a.title, a.detail, a.ref, t, t);
      else exec('UPDATE ops_alerts SET level=?, title=?, detail=?, ref=?, last_at=?, first_at=CASE WHEN cleared_at IS NULL THEN first_at ELSE ? END, cleared_at=NULL, raised_at=CASE WHEN cleared_at IS NULL THEN raised_at ELSE NULL END WHERE key=?', a.level, a.title, a.detail, a.ref, t, t, a.key);
      if (fresh && raise && raiseRequest) {
        try {
          const id = raiseRequest({ kind: 'action', title: `AgentTA 경고: ${a.title}`.slice(0, 200), desc: `${a.detail}\n\n(감지 ${new Date(t).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} · Work › 현황판)`, ref: a.ref });
          exec('UPDATE ops_alerts SET raised_at=?, request_id=? WHERE key=?', t, id == null ? null : Number(id), a.key);
        } catch (e) { log.error('[ops] 요청함에 경고 올리기', e.message); }
      }
    }
    for (const p of all('SELECT key FROM ops_alerts WHERE cleared_at IS NULL')) if (!keys.has(p.key)) exec('UPDATE ops_alerts SET cleared_at=? WHERE key=?', t, p.key);
    exec('DELETE FROM ops_alerts WHERE cleared_at IS NOT NULL AND cleared_at < ?', t - 30 * 86400e3);
    return alerts();
  }
  function alerts() {
    return { active: all('SELECT * FROM ops_alerts WHERE cleared_at IS NULL ORDER BY CASE level WHEN \'crit\' THEN 0 ELSE 1 END, first_at'),
      recent: all('SELECT * FROM ops_alerts WHERE cleared_at IS NOT NULL ORDER BY cleared_at DESC LIMIT 10') };
  }

  // ---------- 현황판 ----------
  function dashboard() {
    const t = now(), m = month(), day = t - 86400e3;
    const al = checkAlerts();
    const real = 'o.demo=0';
    const u = get(`SELECT COALESCE(SUM(target_calls),0) target_calls, COALESCE(SUM(judge_calls),0) judge_calls, COALESCE(SUM(input_tokens),0) input_tokens, COALESCE(SUM(output_tokens),0) output_tokens FROM usage u JOIN orgs o ON o.id=u.org_id WHERE u.month=? AND ${real}`, m);
    const st = Object.fromEntries(all('SELECT status, COUNT(*) n FROM runs GROUP BY status').map((x) => [x.status, x.n]));
    const ended24 = all(`SELECT r.status, r.counts FROM runs r JOIN orgs o ON o.id=r.org_id WHERE r.ended_at>? AND ${real}`, day);
    let att = 0, err = 0; for (const x of ended24) { const c = J(x.counts, {}); att += c.processed || 0; err += (c.target_errors || 0) + (c.unknown || 0); }
    let disk = null; try { const d = stat(); disk = { total: d.total, free: d.free }; } catch {}
    return { at: t, month: m, alerts: al,
      orgs: { total: get('SELECT COUNT(*) n FROM orgs').n, real: get('SELECT COUNT(*) n FROM orgs WHERE demo=0').n, suspended: all('SELECT settings FROM orgs').filter((o) => J(o.settings, {}).suspended).length,
        members: get("SELECT COUNT(DISTINCT email) n FROM members WHERE role<>'support'").n, new_30d: get('SELECT COUNT(*) n FROM orgs WHERE created_at>?', t - 30 * 86400e3).n },
      runs: { running: (st.running || 0) + (st.stopping || 0), queued: st.queued || 0, total: Object.values(st).reduce((a, b) => a + b, 0),
        started_24h: get('SELECT COUNT(*) n FROM runs WHERE created_at>?', day).n, ended_24h: ended24.length, failed_24h: ended24.filter((x) => x.status === 'failed').length,
        with_errors_24h: ended24.filter((x) => x.status === 'completed_with_errors').length, attempts_24h: att, errors_24h: err },
      usage: u, disk, active: all(`${RUN_SQL} WHERE r.status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY r.created_at`, ...ACTIVE).map(runRow),
      recent_ops: all("SELECT * FROM audit WHERE action LIKE 'ops.%' OR action LIKE 'support.%' OR action LIKE 'org.%' ORDER BY at DESC LIMIT 8").map(auditRow) };
  }

  let timer = null;
  function startWatch(ms = 5 * 60e3) {
    if (timer) return;
    const tick = () => { try { checkAlerts(); } catch (e) { log.error('[ops] 경고 확인', e.message); } };
    setTimeout(tick, 15e3).unref?.();
    timer = setInterval(tick, ms); timer.unref?.();
  }
  const stopWatch = () => { if (timer) clearInterval(timer); timer = null; };

  return { RULES, dashboard, listOrgs, orgDetail, suspendOrg, resumeOrg, setMember, removeMember, listRuns, stopRun, usage, auditSearch, system, operators, addOperator, removeOperator, checkAlerts, alerts, detect, startWatch, stopWatch };
}

module.exports = { createOps, RULES };
