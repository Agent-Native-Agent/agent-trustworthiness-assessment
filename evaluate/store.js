'use strict';
// evaluate/store.js — 평가 자료 저장(SQLite, node:sqlite). 서비스(조직) 식별자를 모든 업무 자원에 둔다 — 프로젝트 단계는 없다(2026-11-20 지시로 DB에서 없앰, 옛 DB는 열 때 옮긴다).
// 원 응답은 불변으로 저장하고 정규화 출력·판정·검토가 각각 그것을 참조한다. 비밀 값은 따로(secrets.json, 0600).
const fs = require('node:fs');
const path = require('node:path');
const P = require('./providers.js');
const crypto = require('node:crypto');

let DatabaseSync;
{ const orig = process.emitWarning; process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : orig.call(process, w, ...a)); try { ({ DatabaseSync } = require('node:sqlite')); } finally { process.emitWarning = orig; } }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by TEXT, created_at INTEGER, settings TEXT NOT NULL DEFAULT '{}', demo INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS members (org_id TEXT, email TEXT, role TEXT, flags TEXT NOT NULL DEFAULT '{}', purpose TEXT, expires_at INTEGER, added_by TEXT, added_at INTEGER, PRIMARY KEY (org_id, email));
CREATE INDEX IF NOT EXISTS members_email ON members(email);
CREATE TABLE IF NOT EXISTS criteria (id TEXT PRIMARY KEY, org_id TEXT, criterion_id TEXT, version TEXT, status TEXT, body TEXT NOT NULL, hash TEXT, author TEXT, change_reason TEXT, origin TEXT, created_at INTEGER, published_at INTEGER, UNIQUE (org_id, criterion_id, version));
CREATE TABLE IF NOT EXISTS criterion_tests (id TEXT PRIMARY KEY, org_id TEXT, criterion_id TEXT, label TEXT, expected TEXT, output TEXT, reference TEXT, parameters TEXT, created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, org_id TEXT, key TEXT, name TEXT, description TEXT, synthetic INTEGER DEFAULT 0, created_by TEXT, created_at INTEGER, UNIQUE(org_id, key));
CREATE TABLE IF NOT EXISTS dataset_versions (id TEXT PRIMARY KEY, dataset_id TEXT, org_id TEXT, n INTEGER, label TEXT, hash TEXT, sample_count INTEGER, created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, org_id TEXT, dataset_id TEXT, sample_id TEXT, version INTEGER, status TEXT, input TEXT, reference TEXT, checks TEXT, metadata TEXT, author TEXT, origin TEXT, input_hash TEXT, reference_hash TEXT, updated_at INTEGER, deleted INTEGER DEFAULT 0, UNIQUE(dataset_id, sample_id));
CREATE INDEX IF NOT EXISTS samples_ds ON samples(dataset_id, deleted);
CREATE TABLE IF NOT EXISTS sample_history (sample_row TEXT, version INTEGER, body TEXT, changed_by TEXT, changed_at INTEGER);
CREATE TABLE IF NOT EXISTS targets (id TEXT PRIMARY KEY, org_id TEXT, name TEXT, kind TEXT, version INTEGER, config TEXT, demo INTEGER DEFAULT 0, status TEXT DEFAULT '{}', created_by TEXT, created_at INTEGER, updated_at INTEGER, deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS target_versions (target_id TEXT, version INTEGER, config TEXT, hash TEXT, created_by TEXT, created_at INTEGER, PRIMARY KEY(target_id, version));
CREATE TABLE IF NOT EXISTS judges (id TEXT PRIMARY KEY, org_id TEXT, name TEXT, provider TEXT, config TEXT, demo INTEGER DEFAULT 0, status TEXT DEFAULT '{}', created_by TEXT, created_at INTEGER, updated_at INTEGER, deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, org_id TEXT, name TEXT, mode TEXT, demo INTEGER, status TEXT, stage TEXT, stage_since INTEGER, stage_note TEXT, created_by TEXT, created_at INTEGER, started_at INTEGER, ended_at INTEGER, updated_at INTEGER,
  target_id TEXT, target_version INTEGER, dataset_id TEXT, dataset_version INTEGER, judge_id TEXT, repeats INTEGER, settings TEXT, snapshot TEXT, snapshot_hash TEXT, source_run_id TEXT, stop TEXT, counts TEXT, idem_key TEXT, idem_hash TEXT, queue_note TEXT, rerun_of TEXT);
CREATE INDEX IF NOT EXISTS runs_org ON runs(org_id, created_at);
CREATE TABLE IF NOT EXISTS run_samples (run_id TEXT, sample_id TEXT, body TEXT, input_hash TEXT, reference_hash TEXT, PRIMARY KEY(run_id, sample_id));
CREATE TABLE IF NOT EXISTS run_criteria (run_id TEXT, criterion_key TEXT, body TEXT, hash TEXT, PRIMARY KEY(run_id, criterion_key));
CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, run_id TEXT, sample_id TEXT, rep INTEGER, state TEXT, tries INTEGER DEFAULT 0, transmissions TEXT DEFAULT '[]', error TEXT, http_status INTEGER, response_id TEXT, source_attempt_id TEXT, lease TEXT, started_at INTEGER, ended_at INTEGER, request_capture TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS attempts_run ON attempts(run_id, state);
CREATE TABLE IF NOT EXISTS responses (id TEXT PRIMARY KEY, org_id TEXT, run_id TEXT, attempt_id TEXT, raw TEXT, raw_hash TEXT, normalized TEXT, http_status INTEGER, service_version TEXT, ms INTEGER, late INTEGER DEFAULT 0, created_at INTEGER);
CREATE INDEX IF NOT EXISTS responses_run ON responses(run_id);
CREATE TABLE IF NOT EXISTS judgments (id TEXT PRIMARY KEY, run_id TEXT, attempt_id TEXT, sample_id TEXT, rep INTEGER, criterion_key TEXT, criterion_id TEXT, criterion_version TEXT, response_id TEXT, source_run_id TEXT, source_response_id TEXT, state TEXT, verdict TEXT, reason TEXT, evidence TEXT, stages TEXT, meta TEXT, created_at INTEGER, tries INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS judgments_run ON judgments(run_id, state);
CREATE INDEX IF NOT EXISTS judgments_sample ON judgments(run_id, sample_id);
CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, run_id TEXT, judgment_id TEXT, seq INTEGER, by TEXT, at INTEGER, action TEXT, verdict TEXT, reason TEXT);
CREATE INDEX IF NOT EXISTS reviews_run ON reviews(run_id, judgment_id);
CREATE TABLE IF NOT EXISTS run_events (run_id TEXT, seq INTEGER, at INTEGER, type TEXT, data TEXT, PRIMARY KEY(run_id, seq));
CREATE TABLE IF NOT EXISTS exports (id TEXT PRIMARY KEY, org_id TEXT, run_ids TEXT, format TEXT, view TEXT, by TEXT, at INTEGER, file TEXT, size INTEGER, review_cutoff INTEGER, snapshot_hash TEXT);
CREATE TABLE IF NOT EXISTS imports (id TEXT PRIMARY KEY, org_id TEXT, by TEXT, at INTEGER, file_name TEXT, kind TEXT, status TEXT, result TEXT);
CREATE TABLE IF NOT EXISTS eval_maps (org_id TEXT PRIMARY KEY, body TEXT NOT NULL, updated_by TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS audit (at INTEGER, org_id TEXT, by TEXT, action TEXT, target TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS audit_org ON audit(org_id, at);
CREATE TABLE IF NOT EXISTS judge_keys (id TEXT PRIMARY KEY, org_id TEXT, provider TEXT, name TEXT, base_url TEXT, endpoint TEXT, api_version TEXT, auth_header TEXT, status TEXT DEFAULT '{}', created_by TEXT, created_at INTEGER, updated_at INTEGER, deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS judge_instructions (id TEXT PRIMARY KEY, org_id TEXT, kind TEXT, n INTEGER, name TEXT, edit TEXT, hash TEXT, reason TEXT, created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS judge_votes (id TEXT PRIMARY KEY, run_id TEXT, judgment_id TEXT, part TEXT, judge_id TEXT, judge_name TEXT, provider TEXT, model TEXT, instruction_version TEXT, vote TEXT, model_verdict TEXT, reason TEXT, evidence TEXT, abstain_reason TEXT, input_tokens INTEGER, output_tokens INTEGER, ms INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS judge_votes_j ON judge_votes(run_id, judgment_id);
-- 채점 모델 추가(2026-12-09): 추가 채점이 다 끝나기 전의 답. 끝나면 judge_votes로 옮기고 지운다(취소한 추가의 답은 기록으로 남음)
CREATE TABLE IF NOT EXISTS judge_add_votes (id TEXT PRIMARY KEY, run_id TEXT, judgment_id TEXT, part TEXT, judge_id TEXT, judge_name TEXT, provider TEXT, model TEXT, instruction_version TEXT, vote TEXT, model_verdict TEXT, reason TEXT, evidence TEXT, abstain_reason TEXT, input_tokens INTEGER, output_tokens INTEGER, ms INTEGER, created_at INTEGER, tries INTEGER, call_info TEXT, add_id TEXT);
CREATE INDEX IF NOT EXISTS judge_add_votes_a ON judge_add_votes(add_id, judgment_id);
CREATE TABLE IF NOT EXISTS final_tallies (id TEXT PRIMARY KEY, run_id TEXT, seq INTEGER, rule TEXT, by TEXT, at INTEGER, verdicts TEXT, summary TEXT);
CREATE INDEX IF NOT EXISTS final_tallies_run ON final_tallies(run_id, seq);
-- 이어서 실행·채점 오류 다시 채점(2026-11-26 지시): 판정을 다시 열기 전 내용을 남긴다(원 판정 행은 다시 채점할 때만 새 결과로 바뀜)
CREATE TABLE IF NOT EXISTS judgment_history (judgment_id TEXT, run_id TEXT, at INTEGER, by TEXT, cause TEXT, body TEXT);
CREATE INDEX IF NOT EXISTS judgment_history_j ON judgment_history(run_id, judgment_id);
-- 지금 유효한 모델별 판정: 같은 판정·부분·모델의 표가 여럿이면(다시 받은 표) 마지막 것. 예전 표 행은 지우지 않는다
CREATE VIEW IF NOT EXISTS judge_votes_cur AS SELECT v.rowid AS vrow, v.* FROM judge_votes v WHERE NOT EXISTS (SELECT 1 FROM judge_votes w WHERE w.run_id=v.run_id AND w.judgment_id=v.judgment_id AND COALESCE(w.part,'')=COALESCE(v.part,'') AND w.judge_id=v.judge_id AND w.rowid>v.rowid);
CREATE TABLE IF NOT EXISTS usage (org_id TEXT, month TEXT, target_calls INTEGER DEFAULT 0, judge_calls INTEGER DEFAULT 0, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, unmetered_judge_calls INTEGER DEFAULT 0, PRIMARY KEY(org_id, month));
`;

const J = (s, d) => { if (s == null) return d; try { return JSON.parse(s); } catch { return d; } };
const S = (v) => JSON.stringify(v ?? null);
const newId = (p) => `${p}_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;

// 옛 DB(프로젝트 단계가 있던 것)를 열면 한 번 옮긴다: 먼저 같은 폴더에 백업을 만들고, project_id 열·projects 표·구성원의 프로젝트 권한을 없앤 표로 다시 만든다.
// 서비스마다 프로젝트가 하나였으므로 자료는 org_id로 그대로 이어진다. 한 서비스에 프로젝트가 여럿이라 겹치면(같은 기준 ID·버전 등) 옮기지 않고 멈춘다.
function migrateNoProjects(db, dir) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if (!has('projects')) return false;
  const multi = db.prepare('SELECT org_id, COUNT(*) n FROM projects GROUP BY org_id HAVING n > 1').all();
  if (multi.length) throw new Error(`프로젝트가 여럿인 서비스가 있어 옮길 수 없습니다: ${multi.map((x) => x.org_id).join(', ')}`);
  const bak = path.join(dir, `eval-before-noproject-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  const creates = new Map(); for (const m of SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\);\n/g)) creates.set(m[1], m[0]);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [t, sql] of creates) {
      if (!has(t)) continue;
      const old = cols(t); if (!old.includes('project_id') && !(t === 'members' && old.includes('projects'))) continue;
      db.exec(`ALTER TABLE ${t} RENAME TO ${t}__old`);
      db.exec(sql);
      const keep = cols(t).filter((c) => old.includes(c)).join(', ');
      db.exec(`INSERT INTO ${t} (${keep}) SELECT ${keep} FROM ${t}__old`);
      db.exec(`DROP TABLE ${t}__old`);
    }
    db.exec('DROP TABLE projects; DROP INDEX IF EXISTS runs_project;');
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw new Error(`프로젝트 없애기 옮기기 실패(백업: ${bak}): ${e.message}`); }
  return bak;
}

// 프롬프트 묶음(2026-11-24 지시): 빈 칸만 덧붙인다 — 기존 행은 그대로(NULL = 지금처럼 입력 하나)
//   samples.prompts(JSON) · attempts.prompt_id·seq·conv · judgments.bundle(1 = 문항 묶음을 한 번에)·response_ids(JSON, 근거 응답들)
// samples.area(2026-11-24 지시): 문항의 공통 표준 평가영역 내부 코드 하나(06-01). 비어 있으면 태그로 대신 읽는다 — 기존 행은 비운 채로
const ADD_COLUMNS = { samples: [['prompts', 'TEXT'], ['area', 'TEXT'], ['ref_by', 'TEXT']],   // 채점참고정보(2026-12-05): 문항 값 중 평가기준별 값 {평가기준 ID: {칸: 값}}
  datasets: [['ref_fields', 'TEXT'], ['ref_common', 'TEXT']],   // 채점참고정보 칸 정의 · 공통 채점참고정보 {all, by}
  attempts: [['prompt_id', 'TEXT'], ['seq', 'INTEGER'], ['conv', 'INTEGER DEFAULT 0']], judgments: [['bundle', 'INTEGER DEFAULT 0'], ['response_ids', 'TEXT']],
  // 공급자 키(2026-11-24 지시): 채점 모델 = 공급자 키 1개 + 모델 설정. 비어 있으면 예전 방식(모델에 키가 직접 붙음)
  judges: [['key_id', 'TEXT']],
  // 429 대응(2026-11-24): 공급자 키 동시 호출 상한(비면 2) · 모델별 판정의 재시도 횟수
  // 공식 API 세 곳(2026-12-08): 키로 불러온 모델 목록 {at, models, total, filtered} · 모델별 판정의 호출 기록(유효 설정·실제 모델·요청 ID·거절 사유)
  judge_keys: [['concurrency', 'INTEGER'], ['models', 'TEXT']], judge_votes: [['tries', 'INTEGER'], ['call_info', 'TEXT']],
  // 채점 공급자 한도 초과 일시정지(2026-11-26): 일시정지 사유(키·모델·공급자 오류 본문)
  runs: [['pause', 'TEXT'], ['final', 'TEXT'], ['final_history', 'TEXT'], ['judge_add', 'TEXT'], ['judge_adds', 'TEXT']] };   // 결과 확정(2026-12-04): 확정 내용 · 확정·해제 기록
function addColumns(db) {
  for (const [t, cs] of Object.entries(ADD_COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    for (const [c, type] of cs) if (!have.has(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
  }
}

function open(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'eval.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=3000;');
  migrateNoProjects(db, dir);
  db.exec(SCHEMA);
  addColumns(db);
  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const all = (sql, ...a) => st(sql).all(...a);
  const get = (sql, ...a) => st(sql).get(...a);
  const run = (sql, ...a) => st(sql).run(...a);
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } };

  // ---- 비밀 값: 화면에는 설정 여부만 ----
  const SECRETS = path.join(dir, 'secrets.json');
  const loadSecrets = () => { try { return JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch { return {}; } };
  const saveSecrets = (s) => { const tmp = SECRETS + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 }); fs.renameSync(tmp, SECRETS); };
  const secrets = {
    get: (owner) => loadSecrets()[owner] || {},
    set: (owner, name, value) => { const s = loadSecrets(); s[owner] = s[owner] || {}; if (value == null || value === '') delete s[owner][name]; else s[owner][name] = String(value); saveSecrets(s); },
    names: (owner) => Object.keys(loadSecrets()[owner] || {}),
    drop: (owner) => { const s = loadSecrets(); delete s[owner]; saveSecrets(s); },
  };

  // ---- 행 → 객체 ----
  // 데이터셋의 채점참고정보(2026-12-05): 칸 정의 · 공통값
  const datasetRef = (d) => ({ fields: J(d && d.ref_fields, []), common: J(d && d.ref_common, null) || { all: {}, by: {} } });
  const rowOrg = (r) => r && { ...r, settings: J(r.settings, {}), demo: !!r.demo };
  const rowMember = (r) => r && { ...r, flags: J(r.flags, {}) };
  const rowCrit = (r) => r && { ...J(r.body, {}), _row: r.id, criterion_id: r.criterion_id, id: r.criterion_id, version: r.version, status: r.status, hash: r.hash, author: r.author, change_reason: r.change_reason, origin: r.origin, created_at: r.created_at, published_at: r.published_at, org_id: r.org_id };
  const rowSample = (r) => r && { _row: r.id, id: r.sample_id, sample_id: r.sample_id, dataset_id: r.dataset_id, version: r.version, status: r.status, input: J(r.input, {}), reference: J(r.reference, {}), checks: J(r.checks, []), metadata: J(r.metadata, {}), ...(r.prompts ? { prompts: J(r.prompts, null) } : {}), ...(r.area ? { area: r.area } : {}), ...(r.ref_by && r.ref_by !== '{}' ? { reference_by_criterion: J(r.ref_by, {}) } : {}), author: r.author, origin: r.origin, input_hash: r.input_hash, reference_hash: r.reference_hash, updated_at: r.updated_at, org_id: r.org_id };
  const rowTarget = (r) => r && { ...r, config: J(r.config, {}), status: J(r.status, {}), demo: !!r.demo, secrets_set: secrets.names(r.id) };
  // 채점 모델 = 공급자 키 + 모델 설정(2026-11-24): key_id가 있으면 연결 종류·주소·인증 머리글·API 키를 키에서 읽어 합친다(키 쪽이 이김).
  //   표시 이름 = 모델 이름(config.label 또는 모델 ID — 2026-12-02부터 키 이름은 붙이지 않음). key_id가 없으면 예전 그대로(이름 = 등록 이름, 키 = 모델에 붙은 키)
  const KEY_FIELDS = ['base_url', 'endpoint', 'api_version', 'auth_header'];
  const rowKey = (k) => { if (!k) return k; const { models, ...x } = k, m = models ? J(models, null) : null; return { ...x, status: J(k.status, {}), secrets_set: secrets.names(k.id), ...(m ? { models_at: m.at, models_n: m.models.length } : {}) }; };
  // 공식 API 모델의 규칙(내장 목록 + 그 키로 불러온 값)을 붙인다 — 실행 스냅샷에도 이대로 들어가 나중에 목록이 바뀌어도 같은 요청
  const withRule = (j, models) => { if (!P.isOfficial(j.provider)) return j; const r = P.ruleFor(j.provider, j.config.model, models); return r ? { ...j, model_rule: { ...r, status_ko: P.STATUS_KO[r.status], retired: P.isRetired(r) }, effective: P.effective({ ...j, model_rule: r }).settings } : j; };
  const rowJudge = (r) => {
    if (!r) return r;
    const base = { ...r, config: J(r.config, {}), status: J(r.status, {}), demo: !!r.demo, secrets_set: secrets.names(r.id), secret_owner: r.id, display_name: r.name };
    if (!r.key_id) return withRule(base, null);
    const k0 = get('SELECT * FROM judge_keys WHERE id=?', r.key_id), k = rowKey(k0);
    if (!k) return withRule(base, null);
    const kf = Object.fromEntries(KEY_FIELDS.filter((f) => k[f]).map((f) => [f, k[f]]));
    const label = base.config.label || base.config.model || base.config.deployment || r.name;
    return withRule({ ...base, provider: k.provider, config: { ...base.config, ...kf }, secrets_set: k.secrets_set, secret_owner: k.id, key: { id: k.id, name: k.name, status: k.status, deleted: !!k.deleted, concurrency: k.concurrency || 2 }, display_name: label }, J(k0.models, null));   // 키 이름은 붙이지 않음(2026-12-02 — 키 하나만 씀)
  };
  const rowRun = (r) => r && { ...r, demo: !!r.demo, settings: J(r.settings, {}), stop: J(r.stop, null), pause: J(r.pause, null), final: J(r.final, null), final_history: J(r.final_history, []), judge_add: undefined, judge_adds: J(r.judge_adds, []), counts: J(r.counts, {}), snapshot: undefined };
  const rowAttempt = (r) => r && { ...r, transmissions: J(r.transmissions, []), error: J(r.error, null), lease: J(r.lease, null), request_capture: J(r.request_capture, null) };
  const rowJudgment = (r) => r && { ...r, evidence: J(r.evidence, []), stages: J(r.stages, []), meta: J(r.meta, {}), bundle: !!r.bundle, response_ids: J(r.response_ids, null) };

  function audit(org_id, by, action, target, detail) {
    run('INSERT INTO audit VALUES (?,?,?,?,?,?)', Date.now(), org_id || '', by || 'ana', action, String(target || '').slice(0, 300), typeof detail === 'string' ? detail.slice(0, 2000) : S(detail));
  }
  function addUsage(org_id, { target_calls = 0, judge_calls = 0, input_tokens = 0, output_tokens = 0, unmetered_judge_calls = 0 }) {
    const month = new Date().toISOString().slice(0, 7);
    run(`INSERT INTO usage VALUES (?,?,?,?,?,?,?) ON CONFLICT(org_id, month) DO UPDATE SET target_calls=target_calls+excluded.target_calls, judge_calls=judge_calls+excluded.judge_calls,
      input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens, unmetered_judge_calls=unmetered_judge_calls+excluded.unmetered_judge_calls`, org_id, month, target_calls, judge_calls, input_tokens, output_tokens, unmetered_judge_calls);
  }
  function nextEventSeq(run_id) { const r = get('SELECT MAX(seq) m FROM run_events WHERE run_id=?', run_id); return (r && r.m || 0) + 1; }
  function event(run_id, type, data) { const seq = nextEventSeq(run_id); run('INSERT INTO run_events VALUES (?,?,?,?,?)', run_id, seq, Date.now(), type, S(data || {})); return seq; }

  return { db, all, get, run, tx, J, S, newId, secrets, audit, addUsage, event, rowOrg, datasetRef, rowMember, rowCrit, rowSample, rowTarget, rowJudge, rowKey, rowRun, rowAttempt, rowJudgment, KEY_FIELDS, close: () => db.close() };
}

module.exports = { open, newId };
