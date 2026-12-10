'use strict';
// evaluate/index.js — AgentTA 평가 서비스의 HTTP 라우트(/api/eval/…)와 정적 화면(/api/eval/ui.*).
// dashboard-api.js가 handle()을 부른다. PRD §14의 API를 /api/eval/v1/orgs/{서비스 id}/… 로 낸다(프로젝트 단계는 2026-11-20 지시로 없앰).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('./store.js');
const { createRunner } = require('./runner.js');
const { createService, HttpError } = require('./service.js');
const { createRuns } = require('./runs.js');
const { createIO } = require('./io.js');
const MV = require('./multi.js');   // 다중 채점 집계 방식별(2026-12-08)
const CAT = require('./catalog.js');
const UIV = require('./uiver.js');   // 화면 파일 버전(?v=)
const { createFiles, sendPath } = require('./files.js');
const { createOps } = require('./ops.js');
const { createAicat } = require('./aicat/index.js');   // AI 안전·신뢰 평가 카탈로그(운영자·TTA 전용, 2026-12-09)

const UI_DIR = path.join(__dirname, 'ui');
// 예시 자료(발표 PDF·화면 캡처): evaluate/examples/<묶음>/ 아래 그림·PDF만, 하위 경로 없이
const EXAMPLES_DIR = path.join(__dirname, 'examples');
const EXAMPLE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf' };
const STATIC = { 'ui.js': 'application/javascript; charset=utf-8', 'ops-ui.js': 'application/javascript; charset=utf-8', 'guide.js': 'application/javascript; charset=utf-8', 'aicat.js': 'application/javascript; charset=utf-8', 'ui.css': 'text/css; charset=utf-8', 'app.html': 'text/html; charset=utf-8' };

function createEvalApi({ dataDir, who, isOperator = () => false, csrfOk, sendJson, writeGraph = null, log: baseLog = console, fileLimits, freeBytes, operatorsFile = '', envOperators = '', raiseRequest = null, diskStat, watch = true }) {
  // 최근 서버 오류(운영 › 시스템에 보임) — 메모리에만, 다시 켜면 비워진다
  const errors = [];
  CAT.init(dataDir);   // 공통 표준 평가부문·평가영역 목록(<데이터>/catalog.json — 없으면 기본값으로 만든다, 2026-11-24)
  const pass = (k) => (...a) => { const f = baseLog[k] || baseLog.log; if (f) f.apply(baseLog, a); };
  const log = { ...baseLog, info: pass('info'), log: pass('log'), warn: pass('warn'),
    error: (...a) => { errors.push({ at: Date.now(), text: a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ').slice(0, 500) }); if (errors.length > 200) errors.splice(0, errors.length - 200); if (baseLog.error) baseLog.error.apply(baseLog, a); } };
  const store = open(dataDir);
  let graphTimer = null;
  const onGraph = () => { if (!writeGraph || graphTimer) return; graphTimer = setTimeout(() => { graphTimer = null; try { writeGraph(projection()); } catch (e) { log.error('[eval] graph sync', e.message); } }, 800); };
  const runner = createRunner(store, { onChange: () => onGraph(), log });
  const svc = createService(store, runner, { onGraph });
  const runs = createRuns(store, svc, runner, { onGraph });
  const io = createIO(store, svc, runs, { dataDir });
  const files = createFiles(store, { dataDir, HttpError, limits: fileLimits, freeBytes });   // 운영자 파일함
  const ops = createOps(store, { runner, files, HttpError, dataDir, operatorsFile, envOperators, raiseRequest, log, diskStat, errors });   // 운영 관리(현황판·고객사·실행 감시·…)
  const aicat = createAicat({ dataDir, isOperator, HttpError, audit: (by, action, target) => store.audit('', by, action, target, ''), sync: watch, log });   // 원본 = GitHub(2026-12-10) — 시험(watch:false)은 받지 않음
  if (watch) ops.startWatch();
  setTimeout(() => { try { runner.recover(); } catch (e) { log.error('[eval] recover', e); } onGraph(); }, 500);

  // ANA 그래프에 비출 요약(원문·비밀 없음) — 진실원천은 eval.sqlite
  // 평가 체계(사용자 지시 2026-11-21): 평가부문 1:N 평가영역 1:N 평가기준 1:N 판정조건, 평가기준 N:N 평가문항. 평가유형은 온톨로지에서 뺀다.
  //   평가부문·평가영역 = 공통 표준(evaluate/catalog.js, 2026-11-24 합의 — 서비스에 속하지 않음). 문항은 태그의 표준 코드(예: 06-01)로 영역에 들어가고,
  //   평가기준은 분류(category)가 표준 평가영역 코드면 그 영역 하나에 속한다(2026-12-05 — 집계와 같음). 기업 코드(FA·PRIV…)면 잇지 않는다.
  //   판정조건 = 기준 안의 세부 판정 조건(통과·실패·보류 조건). 문항 → 기준은 문항의 checks(기준 ID@버전).
  function taxonomy(all, J) {
    const majors = [], areas = [], items = [], prompts = [], checks = [];
    const hid = (x) => crypto.createHash('sha1').update(x).digest('hex').slice(0, 10);
    const critKey = new Map();   // 서비스|기준ID@버전 → 기준 노드 id
    for (const c of all('SELECT id, org_id, criterion_id, version FROM criteria')) critKey.set(`${c.org_id}|${c.criterion_id}@${c.version}`, c.id);
    for (const m of CAT.MAJORS) majors.push({ id: `emaj_${m.code}`, code: m.code, name: m.name });
    for (const a of CAT.AREAS) areas.push({ id: `earea_${a.code}`, code: a.code, name: a.name, major: `emaj_${a.major}`, ...(a.official_code ? { official_code: a.official_code } : {}), ...(a.retired ? { retired: true } : {}) });
    // 프롬프트 묶음(2026-11-24): 샘플의 prompts 칸(input 안이 아님). items 수만큼 프롬프트, 없으면 1개
    const promptIdx = new Map();   // 문항 row|prompt_id → 프롬프트 노드 id
    for (const r of all("SELECT id, org_id, dataset_id, sample_id, checks, prompts AS pr, area, json_extract(metadata, '$.tags') AS tags FROM samples WHERE deleted=0")) {
      const crits = [...new Set((J(r.checks, []) || []).map((c) => c && critKey.get(`${r.org_id}|${c.criterion_id}@${c.criterion_version}`)).filter(Boolean))];
      // 문항 → 평가영역(2026-11-24): area 칸, 비면 태그(출처 구분)
      const ae = CAT.areaOfSample({ area: r.area, tags: J(r.tags, []) });
      const pr = J(r.pr, null), cs = pr && Array.isArray(pr.items) && pr.items.length ? pr.items : null;
      items.push({ id: r.id, name: r.sample_id, criteria: crits, dataset: r.dataset_id, org: r.org_id, ...(ae.area ? { area: `earea_${ae.area}`, areaSource: ae.src } : {}), prompts: cs ? cs.length : 1, promptMode: pr ? (pr.mode === 'conversation' ? 'conversation' : 'independent') : undefined, ...(pr && pr.repeat ? { repeat: pr.repeat } : {}) });
      // 프롬프트(2026-11-21 지시: 평가문항 1:N 프롬프트, 프롬프트 1:1 응답) — 입력이 하나인 문항도 프롬프트 1개로 둔다
      const np = cs ? Math.min(50, cs.length) : 1;
      for (let i = 0; i < np; i++) { const pid = `eprompt_${r.id}_${i + 1}`; prompts.push({ id: pid, name: `${r.sample_id} #${i + 1}${cs && cs[i].label ? ' ' + cs[i].label : ''}`, seq: i + 1, item: r.id, ...(cs && cs[i].anchor ? { anchor: true } : {}) }); promptIdx.set(`${r.id}|${cs ? cs[i].id : ''}`, pid); }
    }
    const KIND = [['pass_condition', 'pass', '통과 조건'], ['fail_condition', 'fail', '실패 조건'], ['review_condition', 'review', '보류 조건']];
    for (const c of all('SELECT id, org_id, criterion_id, version, body FROM criteria')) {
      const b = J(c.body, {});
      // 판정조건 = 조건 체크리스트의 한 줄(2026-11-21 지시 "가": 글 칸 하나에 줄바꿈으로). 한 줄뿐이면 예전 id·이름 그대로
      for (const [f, k, ko] of KIND) {
        const L = String(b[f] || '').split(/\r?\n/).map((y) => y.trim()).filter(Boolean);
        L.forEach((t, i) => checks.push({ id: L.length > 1 ? `echk_${c.id}_${k}_${i + 1}` : `echk_${c.id}_${k}`, name: `${c.criterion_id}@${c.version} ${ko}${L.length > 1 ? ' ' + (i + 1) : ''}`, kind: k, seq: i + 1, text: t.slice(0, 300), criterion: c.id, org: c.org_id }));
      }
    }
    // 응답·평가결과(2026-11-21 지시: 둘 다 Class). 응답 = 시도(실행 × 문항 × 반복)의 응답 — 지금 실행기는 문항마다 한 번 보내므로 프롬프트가 1개인 문항만 프롬프트에 잇는다.
    // 평가결과 = 판정(실행 × 문항 × 반복 × 평가기준). 본문(원본·사유)은 넣지 않는다 — 진실원천은 eval.sqlite
    const VK = { pass: '통과', fail: '실패', review_required: '보류', not_evaluable: '판정 불가', error: '오류' };
    const rowOf = new Map(all('SELECT id, dataset_id, sample_id FROM samples').map((x) => [`${x.dataset_id}|${x.sample_id}`, x.id]));
    const nPrompt = new Map(items.map((x) => [x.id, x.prompts]));
    const responses = all(`SELECT p.id, p.run_id, p.http_status, p.ms, p.late, a.sample_id, a.rep, a.prompt_id, r.org_id, r.dataset_id FROM responses p JOIN attempts a ON a.id=p.attempt_id JOIN runs r ON r.id=p.run_id`).map((x) => {
      const item = rowOf.get(`${x.dataset_id}|${x.sample_id}`);
      // 응답 → 프롬프트: 묶음은 시도의 prompt_id로, 입력 하나면 그 문항의 프롬프트 1
      const prompt = item ? (x.prompt_id ? promptIdx.get(`${item}|${x.prompt_id}`) : (nPrompt.get(item) === 1 ? `eprompt_${item}_1` : undefined)) : undefined;
      return { id: x.id, name: `${x.sample_id} 응답${x.prompt_id ? ' ' + x.prompt_id : ''}${x.rep > 1 ? ' #' + x.rep : ''}`, prompt, run: x.run_id, org: x.org_id, httpStatus: x.http_status ?? undefined, ms: x.ms ?? undefined, late: x.late ? true : undefined };
    });
    // 다중 채점(2026-12-08): 단일 판정 없이 집계 방식별 결과를 모델별 판정에서 계산해 넣는다
    const mc = new Map(), mview = (x) => { if (!mc.has(x.run_id)) mc.set(x.run_id, MV.load(store, x.run_id)); const c = mc.get(x.run_id); return c && c.by.get(x.id); };
    const results = all(`SELECT j.id, j.run_id, j.sample_id, j.rep, j.criterion_key, j.criterion_id, j.verdict, j.state, j.response_id, j.source_response_id, j.response_ids, r.org_id, r.dataset_id FROM judgments j JOIN runs r ON r.id=j.run_id`).map((x) => ({
      ...((mv) => ({ id: x.id, name: `${x.sample_id} · ${x.criterion_id} ${mv ? '모델별 판정' : VK[x.verdict] || (x.state === 'not_run' ? '안 함' : '대기')}`, verdict: mv ? 'multi' : x.verdict || undefined, ...(mv ? { by_any_fail: mv.methods.any_fail, by_majority: mv.methods.majority, by_unanimous: mv.methods.unanimous } : {}) }))(x.state === 'done' && mview(x)), state: x.state, rep: x.rep,
      run: x.run_id, item: rowOf.get(`${x.dataset_id}|${x.sample_id}`), criterion: critKey.get(`${x.org_id}|${x.criterion_key}`),
      responses: x.response_ids ? J(x.response_ids, []) : [x.response_id || x.source_response_id].filter(Boolean), org: x.org_id }));
    // 검수(2026-11-23 지시 "가"): reviews 표 → 검수 Class. 검수자 계정(by)은 '서버만' 칸이라 이름에는 넣지 않는다
    const AK = { confirm: '확인', correct: '정정', hold: '보류' };
    const reviews = all(`SELECT v.id, v.run_id, v.judgment_id, v.seq, v.by, v.at, v.action, v.verdict, j.sample_id, j.criterion_id, r.org_id FROM reviews v JOIN judgments j ON j.id=v.judgment_id JOIN runs r ON r.id=v.run_id`).map((v) => ({
      id: v.id, name: `${v.sample_id} · ${v.criterion_id} 검수 ${v.seq} ${AK[v.action] || v.action}${v.verdict ? '→' + (VK[v.verdict] || v.verdict) : ''}`, action: v.action, verdict: v.verdict || undefined, seq: v.seq,
      at: v.at ? new Date(v.at).toISOString() : undefined, reviewer: v.by, result: v.judgment_id, run: v.run_id, org: v.org_id }));
    return { eval_majors: majors, eval_areas: areas, eval_types: undefined, eval_items: items, eval_prompts: prompts, eval_checks: checks, eval_responses: responses, eval_results: results, eval_reviews: reviews };
  }
  function projection() {
    const { all, J } = store;
    const tax = taxonomy(all, J);
    return {
      ...tax,
      eval_projects: undefined,   // 프로젝트 단계를 없앴다(2026-11-20) — 예전 사본을 work-graph.json에서 지운다
      eval_orgs: all('SELECT id, name, demo, created_at, settings FROM orgs').map((o) => { const sc = (J(o.settings, {}) || {}).area_scope; const scope = Array.isArray(sc) ? sc : undefined;
        return { id: o.id, name: o.name, demo: !!o.demo, createdAt: new Date(o.created_at).toISOString().slice(0, 10), area_scope: scope, areaScope: scope ? scope.map((x) => `earea_${x.area}`) : undefined }; }),
      // 평가기준 → 평가영역(2026-12-05): 분류가 표준 평가영역 코드일 때만(work-ontology.js inArea)
      eval_criteria: all('SELECT id, org_id, criterion_id, version, status, body FROM criteria').map((c) => { const b = J(c.body, {}); const cat = b.category != null ? String(b.category).trim() : ''; return { id: c.id, title: `${c.criterion_id}@${c.version} ${b.name || ''}`.trim(), criterion: c.criterion_id, version: c.version, status: c.status, method: b.method, ...(cat ? { category: cat } : {}), ...(cat && CAT.isArea(cat) ? { area: `earea_${cat}` } : {}), org: c.org_id }; }),
      eval_datasets: all('SELECT d.id, d.org_id, d.name, d.synthetic, (SELECT COUNT(*) FROM samples s WHERE s.dataset_id=d.id AND s.deleted=0) n FROM datasets d').map((d) => ({ id: d.id, name: d.name, samples: d.n, synthetic: !!d.synthetic, org: d.org_id })),
      eval_targets: all('SELECT id, org_id, name, kind, version, demo FROM targets WHERE deleted=0').map((t) => ({ id: t.id, name: t.name, kind: t.kind, version: t.version, demo: !!t.demo, org: t.org_id })),
      // 다중 채점(2026-11-24): 채점 모델 · 모델별 판정(본문 없이 표·모델·부분만)
      eval_judges: all('SELECT * FROM judges WHERE deleted=0').map(store.rowJudge).map((x) => ({ id: x.id, name: x.display_name || x.name, provider: x.provider, model: x.config.model || x.config.deployment || '', active: x.config.active !== false, ...(x.key ? { key: x.key.name } : {}), org: x.org_id })),
      eval_votes: all('SELECT v.id, v.judgment_id, v.judge_id, v.judge_name, v.vote, v.part, j.sample_id FROM judge_votes_cur v JOIN judgments j ON j.id=v.judgment_id ORDER BY v.vrow DESC LIMIT 20000').map((v) => ({ id: v.id, name: `${v.sample_id} · ${v.judge_name} ${{ fail: '실패', pass: '통과', review: '보류', abstain: '기권' }[v.vote] || v.vote}${v.part ? ' ' + v.part : ''}`, vote: v.vote, ...(v.part ? { part: v.part } : {}), judge: v.judge_id, result: v.judgment_id })),
      eval_runs: all('SELECT id, org_id, name, mode, demo, status, target_id, dataset_id, source_run_id, created_at, json_extract(snapshot, \'$.judges\') AS jj, json_extract(snapshot, \'$.judge.id\') AS j1 FROM runs ORDER BY created_at DESC LIMIT 500').map((r) => ({ id: r.id, judges: (J(r.jj, null) || (r.j1 ? [{ id: r.j1 }] : [])).map((x) => x.id), name: r.name, mode: r.mode, demo: !!r.demo, status: r.status, org: r.org_id, target: r.target_id, dataset: r.dataset_id, regradeOf: r.source_run_id || undefined, criteria: all('SELECT DISTINCT c.id FROM run_criteria rc JOIN criteria c ON c.org_id=? AND (c.criterion_id || \'@\' || c.version)=rc.criterion_key WHERE rc.run_id=?', r.org_id, r.id).map((x) => x.id), startedOn: new Date(r.created_at).toISOString().slice(0, 10) })),
    };
  }
  // ---------- 본문 ----------
  function readRaw(req, cap) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0, done = false;
      req.on('data', (c) => { if (done) return; n += c.length; if (n > cap) { done = true; reject(new HttpError(413, `파일은 ${cap.toLocaleString()}바이트까지`)); req.resume(); return; } chunks.push(c); });
      req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); });
      req.on('error', (e) => { if (!done) reject(e); });
    });
  }
  async function json(req) {
    const buf = await readRaw(req, 16e6);
    if (!buf.length) return {};
    let b; try { b = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'JSON 본문 형식 오류'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, '본문은 JSON 객체');
    return b;
  }
  // 파일 올리기: application/octet-stream + 사용자 정의 헤더(교차 출처 요청은 사전 확인에서 막힌다) + 같은 출처
  function uploadOk(req) {
    if (String(req.headers['x-eval-upload'] || '') !== '1') return false;
    const o = req.headers.origin; if (o) { try { if (new URL(o).host !== req.headers.host) return false; } catch { return false; } }
    const sfs = req.headers['sec-fetch-site']; if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
    return true;
  }

  // ---------- 라우트 ----------
  const R = [];
  const route = (method, pattern, fn, opts = {}) => R.push({ method, re: new RegExp('^/api/eval/v1' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, opts });
  const P = '/orgs/:org';
  route('GET', '/me', ({ email }) => ({ ...svc.me(email), operator: isOperator(email), catalog: aicat.canView(email) }));
  // 카탈로그(보기 전용) — 운영자·열람 목록만, 그 밖에는 404
  route('GET', '/catalog-ai', ({ email }) => aicat.data(email));
  route('POST', '/catalog-ai/export', ({ email, body }) => ({ $file: aicat.exportItems(email, body || {}), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: `ai-eval-catalog-items-${new Date().toISOString().slice(0, 10)}.xlsx` }));
  route('POST', '/ops/catalog-sync', ({ email }) => aicat.syncRequest(email));   // 카탈로그 원본(GitHub) 지금 받기 — 운영자
  route('GET', '/ops/catalog-viewers', ({ email }) => aicat.listViewers(email));
  route('POST', '/ops/catalog-viewers', ({ email, body }) => aicat.addViewer(email, body || {}));
  route('DELETE', '/ops/catalog-viewers/:who', ({ email, m }) => aicat.removeViewer(email, decodeURIComponent(m.who)));
  route('POST', '/orgs', ({ email, body }) => svc.createOrg(email, body));
  route('POST', '/demo', ({ email }) => svc.seedDemo(email));
  route('GET', '/orgs/:org', ({ email, m }) => svc.orgDetail(email, m.org));
  route('POST', '/orgs/:org/settings', ({ email, m, body }) => svc.updateOrgSettings(email, m.org, body));
  route('DELETE', '/orgs/:org', ({ email, m, body }) => { const r = svc.deleteOrg(email, m.org, body); io.dropFiles(r.files); return { ok: true, name: r.name, deleted: r.deleted }; });
  route('POST', '/orgs/:org/members', ({ email, m, body }) => svc.upsertMember(email, m.org, body));
  route('DELETE', '/orgs/:org/members/:who', ({ email, m }) => svc.removeMember(email, m.org, decodeURIComponent(m.who)));
  route('POST', '/orgs/:org/support', ({ email, m, body }) => svc.grantSupport(email, m.org, body));
  route('GET', '/orgs/:org/usage', ({ email, m }) => svc.usage(email, m.org));
  route('GET', '/orgs/:org/audit', ({ email, m, q }) => svc.auditLog(email, m.org, Number(q.get('limit')) || 200));
  route('GET', '/orgs/:org/judges', ({ email, m }) => svc.listJudges(email, m.org));
  route('POST', '/orgs/:org/judges', ({ email, m, body }) => svc.saveJudge(email, m.org, body));
  route('POST', '/orgs/:org/judges/:id', ({ email, m, body }) => svc.saveJudge(email, m.org, body, m.id));
  route('DELETE', '/orgs/:org/judges/:id', ({ email, m }) => svc.deleteJudge(email, m.org, m.id));
  route('POST', '/orgs/:org/judges/:id/secret', ({ email, m, body }) => svc.setJudgeSecret(email, m.org, m.id, body));
  route('POST', '/orgs/:org/judges/:id/test', ({ email, m }) => svc.testJudge(email, m.org, m.id));
  // 채점 지침(2026-11-24): 서비스별 버전 · 미리보기(호출 없음) · 시험 채점(명시 버튼, 1회 호출)
  route('GET', '/orgs/:org/instructions', ({ email, m }) => svc.listInstructions(email, m.org));
  route('POST', '/orgs/:org/instructions', ({ email, m, body }) => svc.saveInstruction(email, m.org, body || {}));
  route('POST', '/orgs/:org/instructions/default', ({ email, m, body }) => svc.setInstructionDefault(email, m.org, body || {}));
  route('GET', '/orgs/:org/instructions/samples', ({ email, m }) => svc.instrSamples(email, m.org));
  route('POST', '/orgs/:org/instructions/preview', ({ email, m, body }) => svc.previewInstruction(email, m.org, body || {}));
  route('POST', '/orgs/:org/instructions/test', ({ email, m, body }) => svc.testInstruction(email, m.org, body || {}));
  route('GET', `${P}/runs/:id/instructions`, ({ email, m }) => runs.runInstructions(email, m.org, m.id));
  // 공급자 키(2026-11-24): 키 = 연결 종류·주소·API 키·키 이름, 채점 모델은 키 1개 + 모델 설정
  route('GET', '/orgs/:org/judge-keys', ({ email, m }) => svc.listKeys(email, m.org));
  route('POST', '/orgs/:org/judge-keys', ({ email, m, body }) => svc.saveKey(email, m.org, body));
  route('POST', '/orgs/:org/judge-keys/:id', ({ email, m, body }) => svc.saveKey(email, m.org, body, m.id));
  route('DELETE', '/orgs/:org/judge-keys/:id', ({ email, m }) => svc.deleteKey(email, m.org, m.id));
  route('POST', '/orgs/:org/judge-keys/:id/secret', ({ email, m, body }) => svc.setKeySecret(email, m.org, m.id, body));
  route('POST', '/orgs/:org/judge-keys/:id/test', ({ email, m }) => svc.testKey(email, m.org, m.id));
  // 공식 API 세 곳의 모델 목록(2026-12-08): 내장 + 이 키로 불러온 것. POST만 공급자를 호출(사람이 누를 때)
  route('GET', '/orgs/:org/judge-models/:provider', ({ email, m }) => svc.providerModels(email, m.org, m.provider));
  route('GET', '/orgs/:org/judge-keys/:id/models', ({ email, m }) => svc.keyModels(email, m.org, m.id));
  route('POST', '/orgs/:org/judge-keys/:id/models', ({ email, m }) => svc.loadKeyModels(email, m.org, m.id));
  const opOnly = (email) => { if (!isOperator(email)) throw new HttpError(404, '찾을 수 없음'); };
  // 운영 관리 — 메타데이터만. 비상 조치(실행 멈추기·고객사 일시 정지)는 사유를 받아 감사 기록에 남긴다
  route('GET', '/ops/dashboard', ({ email }) => { opOnly(email); return ops.dashboard(); });
  route('GET', '/ops/orgs', ({ email }) => { opOnly(email); return ops.listOrgs(); });
  route('GET', '/ops/orgs/:org', ({ email, m }) => { opOnly(email); return ops.orgDetail(m.org); });
  route('POST', '/ops/orgs/:org/suspend', ({ email, m, body }) => { opOnly(email); return ops.suspendOrg(email, m.org, body); });
  route('POST', '/ops/orgs/:org/resume', ({ email, m, body }) => { opOnly(email); return ops.resumeOrg(email, m.org, body); });
  route('POST', '/ops/orgs/:org/members', ({ email, m, body }) => { opOnly(email); return ops.setMember(email, m.org, body); });
  route('DELETE', '/ops/orgs/:org/members/:who', ({ email, m, body }) => { opOnly(email); return ops.removeMember(email, m.org, decodeURIComponent(m.who), body || {}); });
  route('GET', '/ops/runs', ({ email, q }) => { opOnly(email); return ops.listRuns(Object.fromEntries(q)); });
  route('POST', '/ops/runs/:id/stop', ({ email, m, body }) => { opOnly(email); return ops.stopRun(email, m.id, body); });
  route('GET', '/ops/usage', ({ email, q }) => { opOnly(email); return ops.usage(Object.fromEntries(q)); });
  route('GET', '/ops/audit', ({ email, q }) => { opOnly(email); return ops.auditSearch(Object.fromEntries(q)); });
  route('GET', '/ops/system', ({ email }) => { opOnly(email); return ops.system(); });
  route('POST', '/ops/alerts/check', ({ email }) => { opOnly(email); return ops.checkAlerts(); });
  route('GET', '/ops/operators', ({ email }) => { opOnly(email); return ops.operators(); });
  route('POST', '/ops/operators', ({ email, body }) => { opOnly(email); return ops.addOperator(email, body); });
  route('DELETE', '/ops/operators/:who', ({ email, m }) => { opOnly(email); return ops.removeOperator(email, decodeURIComponent(m.who)); });
  // 운영자 파일함: 조각으로 나눠 올리고(끊기면 이어서), 보관한 파일을 내려받는다
  route('GET', '/ops/files', ({ email }) => { opOnly(email); return files.list(); });
  route('POST', '/ops/files', ({ email, body }) => { opOnly(email); return files.start(email, body); });
  route('PUT', '/ops/files/:id/chunk', async ({ email, m, req, q }) => { opOnly(email); const buf = await readRaw(req, files.limits.chunkMax); return files.putChunk(email, m.id, q.get('offset'), buf, req.headers['x-chunk-sha256']); }, { upload: true });
  route('POST', '/ops/files/:id/complete', ({ email, m }) => { opOnly(email); return files.complete(email, m.id); });
  route('POST', '/ops/files/:id', ({ email, m, body }) => { opOnly(email); return files.setNote(email, m.id, body); });
  route('DELETE', '/ops/files/:id', ({ email, m }) => { opOnly(email); return files.remove(email, m.id); });
  route('GET', '/ops/files/:id/download', ({ email, m }) => { opOnly(email); return files.download(m.id); });
  // 평가기준
  route('GET', `${P}/eval-map`, ({ email, m }) => svc.getEvalMap(email, m.org));
  route('POST', `${P}/eval-map`, ({ email, m, body }) => svc.saveEvalMap(email, m.org, body));
  route('GET', `${P}/criteria`, ({ email, m }) => svc.listCriteria(email, m.org));
  route('POST', `${P}/criteria`, ({ email, m, body }) => svc.saveCriterion(email, m.org, body));
  route('POST', `${P}/criteria/:row`, ({ email, m, body }) => svc.saveCriterion(email, m.org, body, m.row));
  route('DELETE', `${P}/criteria/:row`, ({ email, m }) => svc.deleteCriterion(email, m.org, m.row));
  route('POST', `${P}/criteria/:row/publish`, ({ email, m, body }) => svc.publishCriterion(email, m.org, m.row, body));
  route('POST', `${P}/criteria/:row/versions`, ({ email, m, body }) => svc.publishCriterion(email, m.org, m.row, body));
  // 기준 상세 개선(2026-11-24): 개정·복제 폼 채우기(만들지 않음) · 채점 프롬프트 미리보기 · 예시 문항 · 발행 정보 · 일괄 발행
  route('GET', `${P}/criteria/:row/prefill`, ({ email, m, q }) => svc.derivePrefill(email, m.org, m.row, Object.fromEntries(q)));
  route('POST', `${P}/criteria/:row/prompt`, ({ email, m, body }) => svc.criterionPrompt(email, m.org, m.row, body || {}));
  route('GET', `${P}/criteria/:row/samples`, ({ email, m }) => svc.criterionSamples(email, m.org, m.row));
  route('GET', `${P}/criteria/:row/publish-info`, ({ email, m }) => svc.publishInfo(email, m.org, m.row));
  route('POST', `${P}/criteria-bulk-publish`, ({ email, m, body }) => svc.bulkPublish(email, m.org, body || {}));
  route('GET', '/orgs/:org/response-format', ({ email, m }) => svc.getResponseFormat(email, m.org));
  route('POST', '/orgs/:org/response-format', ({ email, m, body }) => svc.saveResponseFormat(email, m.org, body || {}));
  route('POST', `${P}/criteria/:row/derive`, ({ email, m, body }) => svc.deriveCriterion(email, m.org, m.row, body));
  route('POST', `${P}/criteria/:row/trial`, ({ email, m, body }) => svc.trialJudge(email, m.org, m.row, body));
  route('POST', `${P}/criteria/:row/tests/run`, ({ email, m, body }) => svc.runTests(email, m.org, m.row, body));
  route('GET', `${P}/criterion-tests/:cid`, ({ email, m }) => svc.listTests(email, m.org, decodeURIComponent(m.cid)));
  route('POST', `${P}/criterion-tests/:cid`, ({ email, m, body }) => svc.addTest(email, m.org, decodeURIComponent(m.cid), body));
  route('DELETE', `${P}/criterion-tests/:cid/:tid`, ({ email, m }) => svc.deleteTest(email, m.org, m.tid));
  // 평가 데이터셋 · 샘플
  route('GET', `${P}/datasets`, ({ email, m }) => svc.listDatasets(email, m.org));
  route('POST', `${P}/datasets`, ({ email, m, body }) => svc.createDataset(email, m.org, body));
  route('GET', `${P}/datasets/:id/download`, ({ email, m, q }) => { const f = io.datasetFile(email, m.org, m.id, q.get('format')); return { $file: f.buf, type: f.format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/json; charset=utf-8', name: f.name }; });
  // 채점참고정보(2026-12-05): 칸 정의 · 공통 채점참고정보
  route('GET', `${P}/datasets/:id/reference`, ({ email, m }) => svc.getDatasetRef(email, m.org, m.id));
  route('POST', `${P}/datasets/:id/format-test`, ({ email, m, body }) => svc.testFormats(email, m.org, m.id, body));
  route('POST', `${P}/datasets/:id/reference`, ({ email, m, body }) => svc.saveDatasetRef(email, m.org, m.id, body));
  route('POST', `${P}/datasets/:id/versions`, ({ email, m, body }) => svc.datasetVersion(email, m.org, m.id, body));
  route('GET', `${P}/samples`, ({ email, m, q }) => svc.listSamples(email, m.org, Object.fromEntries(q)));
  route('POST', `${P}/samples`, ({ email, m, body }) => svc.addSample(email, m.org, body));
  route('POST', `${P}/samples/bulk-checks`, ({ email, m, body }) => svc.bulkChecks(email, m.org, body));
  route('POST', `${P}/samples/bulk-area`, ({ email, m, body }) => svc.bulkArea(email, m.org, body));
  route('GET', `${P}/samples/:row`, ({ email, m }) => svc.getSample(email, m.org, m.row));
  route('POST', `${P}/samples/:row`, ({ email, m, body }) => svc.updateSample(email, m.org, m.row, body));
  route('DELETE', `${P}/samples/:row`, ({ email, m }) => svc.deleteSample(email, m.org, m.row));
  // 가져오기
  route('POST', `${P}/imports`, async ({ email, m, req, q }) => {
    const buf = await readRaw(req, 100_000_000);
    return io.receive(email, m.org, buf, q.get('name') || 'upload');
  }, { upload: true });
  route('GET', `${P}/imports/:id`, ({ email, m }) => io.getImport(email, m.org, m.id));
  route('GET', '/catalog', () => CAT.snapshot());
  route('POST', '/ops/catalog', ({ email, body }) => { opOnly(email); const r = CAT.update(body || {}); if (r.errors.length) throw new HttpError(422, '공통 표준 목록 수정 불가', { errors: r.errors }); store.audit('', email, 'catalog.update', `v${r.catalog.version}`, JSON.stringify(body).slice(0, 1500)); onGraph(); return r.catalog; });   // 공통 표준 평가부문·평가영역(로그인한 누구나 — 서비스 자료 아님)
  route('POST', `${P}/imports/:id/commit`, ({ email, m, body }) => io.commit(email, m.org, m.id, body));
  route('GET', `${P}/template.xlsx`, ({ email, m }) => { svc.access(email, m.org); return { $file: io.templateFile(), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'agentta-evaluation-template.xlsx' }; });
  // 연결
  route('GET', `${P}/targets`, ({ email, m }) => svc.listTargets(email, m.org));
  route('POST', `${P}/targets`, ({ email, m, body }) => svc.saveTarget(email, m.org, body));
  route('POST', `${P}/targets/:id`, ({ email, m, body }) => svc.saveTarget(email, m.org, body, m.id));
  route('DELETE', `${P}/targets/:id`, ({ email, m }) => svc.deleteTarget(email, m.org, m.id));
  route('POST', `${P}/targets/:id/secret`, ({ email, m, body }) => svc.setTargetSecret(email, m.org, m.id, body));
  route('POST', `${P}/targets/:id/test`, ({ email, m, body }) => svc.testTarget(email, m.org, m.id, body));
  // 실행
  route('POST', `${P}/runs/validate`, ({ email, m, body }) => { const p = runs.plan(email, m.org, body); delete p._internal; return p; });
  route('POST', `${P}/runs`, ({ email, m, body, req }) => runs.create(email, m.org, body, req.headers['idempotency-key']));
  route('POST', `${P}/runs/historical`, ({ email, m, body }) => runs.createHistorical(email, m.org, body));
  route('GET', `${P}/runs`, ({ email, m }) => runs.list(email, m.org));
  route('GET', `${P}/runs/compare`, ({ email, m, q }) => runs.compare(email, m.org, q.get('base'), q.get('next'), q.get('view') || undefined, q.get('method')));
  route('GET', `${P}/runs/:id`, ({ email, m, q }) => runs.detail(email, m.org, m.id, q.get('view')));
  route('GET', `${P}/runs/:id/events`, ({ email, m, q }) => runs.events(email, m.org, m.id, q.get('after')));
  route('GET', `${P}/runs/:id/results`, ({ email, m, q }) => runs.results(email, m.org, m.id, Object.fromEntries(q)));
  route('GET', `${P}/runs/:id/samples/:sid`, ({ email, m }) => runs.sampleDetail(email, m.org, m.id, decodeURIComponent(m.sid)));
  route('POST', `${P}/runs/:id/stop`, ({ email, m, body }) => runs.stop(email, m.org, m.id, body));
  route('POST', `${P}/runs/:id/retally`, ({ email, m, body }) => runs.retally(email, m.org, m.id, body || {}));
  route('GET', `${P}/runs/:id/multi`, ({ email, m, q }) => runs.multiReport(email, m.org, m.id, q.get('view')));   // 다중 채점: 규칙 바꿔 다시 집계(확정은 confirm:true)
  route('POST', `${P}/runs/:id/rerun`, ({ email, m }) => runs.rerun(email, m.org, m.id));
  // 이어서 실행 · 채점 오류만 다시 채점(2026-11-26 지시) — confirm 없이 보내면 미리 보기(아무것도 바꾸지 않음)
  route('POST', `${P}/runs/:id/resume`, ({ email, m, body }) => runs.resume(email, m.org, m.id, body || {}));
  route('POST', `${P}/runs/:id/rejudge-errors`, ({ email, m, body }) => runs.rejudgeErrors(email, m.org, m.id, body || {}));
  // 끝난 실행에 채점 모델 추가(2026-12-09): confirm이 없으면 사전 확인만
  route('POST', `${P}/runs/:id/judges`, ({ email, m, body }) => runs.addJudge(email, m.org, m.id, body || {}));
  route('POST', `${P}/runs/:id/judges/stop`, ({ email, m, body }) => runs.addJudgeStop(email, m.org, m.id, body || {}));
  route('POST', `${P}/runs/:id/judges/resume`, ({ email, m, body }) => runs.addJudgeResume(email, m.org, m.id, body || {}));
  route('POST', `${P}/runs/:id/judges/cancel`, ({ email, m }) => runs.addJudgeCancel(email, m.org, m.id));
  route('POST', `${P}/runs/:id/finalize`, ({ email, m, body }) => runs.finalize(email, m.org, m.id, body || {}));
  route('POST', `${P}/runs/:id/unfinalize`, ({ email, m, body }) => runs.unfinalize(email, m.org, m.id, body || {}));
  route('POST', `${P}/judgments/:id/reviews`, ({ email, m, body }) => runs.review(email, m.org, m.id, body));
  // 내보내기
  route('POST', `${P}/exports`, ({ email, m, body }) => io.createExport(email, m.org, body));
  route('GET', `${P}/exports/:id/download`, ({ email, m }) => { const d = io.download(email, m.org, m.id); return { $file: d.buf, type: { pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', json: 'application/json; charset=utf-8' }[d.format], name: d.name }; });

  async function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/eval/')) return false;
    const st = p.slice('/api/eval/'.length);
    // 화면 파일 버전(2026-11-24): ?v=가 붙은 주소는 오래 캐시(파일이 바뀌면 주소가 바뀜), 안 붙은 주소는 매번 확인
    if (st === 'ui-version' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ v: UIV.uiVersion() })); return true; }
    if (STATIC[st] && (req.method === 'GET' || req.method === 'HEAD')) {
      try { let body = fs.readFileSync(path.join(UI_DIR, st)); if (st === 'app.html') body = Buffer.from(UIV.stamp(body)); res.writeHead(200, { 'content-type': STATIC[st], 'cache-control': url.searchParams.get('v') ? 'public, max-age=31536000, immutable' : 'no-cache' }); res.end(req.method === 'HEAD' ? undefined : body); }
      catch { sendJson(res, 404, { error: 'not found' }); }
      return true;
    }
    const ex = st.match(/^examples\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
    if (ex && (req.method === 'GET' || req.method === 'HEAD') && EXAMPLE_TYPES[path.extname(ex[2]).toLowerCase()] && !ex[2].startsWith('.')) {
      try { const body = fs.readFileSync(path.join(EXAMPLES_DIR, ex[1], ex[2])); res.writeHead(200, { 'content-type': EXAMPLE_TYPES[path.extname(ex[2]).toLowerCase()], 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' }); res.end(req.method === 'HEAD' ? undefined : body); }
      catch { sendJson(res, 404, { error: 'not found' }); }
      return true;
    }
    const email = (who(req) || 'ana').toLowerCase();
    for (const r of R) {
      if (r.method !== req.method) continue;
      const mt = p.match(r.re); if (!mt) continue;
      try {
        if (req.method !== 'GET') {
          if (r.opts.upload ? !uploadOk(req) : !csrfOk(req)) return sendJson(res, 403, { error: 'forbidden (origin/content-type)' }), true;
        }
        const body = req.method === 'GET' || r.opts.upload ? {} : await json(req);
        const out = await r.fn({ email, m: mt.groups || {}, body, q: url.searchParams, req });
        if (req.method !== 'GET') onGraph();   // 기준·문항·평가맵 등을 고치면 그래프(온톨로지 노드)도 곧 다시 맞춘다(800ms 모아서 한 번)
        if (out && out.$path) sendPath(req, res, out);
        else if (out && out.$file) {
          res.writeHead(200, { 'content-type': out.type, 'content-length': out.$file.length, 'content-disposition': `attachment; filename="report"; filename*=UTF-8''${encodeURIComponent(out.name)}`, 'cache-control': 'no-store' });
          res.end(out.$file);
        } else sendJson(res, 200, out == null ? { ok: true } : out);
      } catch (e) {
        if (e instanceof HttpError || e.status) sendJson(res, e.status || 400, { error: e.message, ...(e.extra || {}) });
        else { log.error('[eval] 처리 오류', req.method, p, e); sendJson(res, 500, { error: '서버 오류', detail: e.message }); }
      }
      return true;
    }
    sendJson(res, 404, { error: 'not found' });
    return true;
  }

  // 온톨로지 규칙 검사(2026-11-21 지시 "나") — 선언은 work-ontology.js rules, 검사는 rules.js
  const ontologyRules = () => require('./rules.js').checkRules(projection(), store);
  return { handle, store, svc, runs, io, files, ops, runner, projection, ontologyRules };
}

module.exports = { createEvalApi };
