'use strict';
// evaluate/runs.js — 사전 검증(계획), 실행 생성(설정 고정), 결과 조회, 검토, 실행 비교.
// 표준 계산 단위: 샘플 × 실행 회차 × 평가기준. 대상 호출은 샘플 × 회차(재채점은 0).
const E = require('./engine.js');
const A = require('./adapters.js');
const B = require('./bundle.js');   // 프롬프트 묶음(2026-11-24)
const MV = require('./multi.js');   // 다중 채점 결과를 집계 방식별로(2026-12-08)
const C = require('./council.js');  // 다중 채점·최종 판정 규칙(2026-11-24)
const JP = require('./judgeprog.js');   // 채점 진행(2026-12-08)
const AJ = require('./addjudge.js');   // 끝난 실행에 채점 모델 추가(2026-12-09)
const CAT = require('./catalog.js');
const RF = require('./refs.js');   // 채점참고정보(2026-12-05)   // 문항 평가영역(범위 지정, 2026-11-26)

function createRuns(store, svc, runner, { onGraph = () => {} } = {}) {
  const { all, get, run: exec, J, S, newId, tx } = store;
  const { bad, NF } = svc;
  const now = () => Date.now();

  // ---------- 실행 범위(2026-11-26 지시 4) ----------
  //   scope = { areas: ['06-01'], criteria: ['C-FACT' 또는 'C-FACT@1.1.1'], sample_ids: [...] 또는 '줄·쉼표로 나눈 글', missing_from_run: '<실행 id>' }
  //   여러 개면 모두 만족(AND). 평가기준을 고르면 문항의 기준 줄도 그 기준만 남긴다.
  //   missing_from_run: 그 실행에서 판정이 없는 문항만 — 판정이 미실행·대기이거나, 평가 오류이거나, 채점 오류 기권 때문에 판정 불가인 기준 줄(그 실행에 없던 문항도 포함). 기준 줄도 그 줄만 남긴다
  const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).map((x) => String(x).trim()).filter(Boolean);
  function scopeOf(org_id, raw) {
    if (!E.isObj(raw)) return null;
    const sc = { areas: listOf(raw.areas), criteria: listOf(raw.criteria), sample_ids: listOf(raw.sample_ids), missing_from_run: String(raw.missing_from_run || '').trim() };
    if (!sc.areas.length && !sc.criteria.length && !sc.sample_ids.length && !sc.missing_from_run) return null;
    if (sc.missing_from_run) {
      const mr = get('SELECT id FROM runs WHERE id=? AND org_id=?', sc.missing_from_run, org_id); if (!mr) throw bad(`범위: 실행 ${sc.missing_from_run}이(가) 이 서비스에 없음`);
      sc.missing = missingOf(mr.id);
    }
    return sc;
  }
  // 실행에서 '판정이 없는' 기준 줄: { sample_id: Set(criterion_key) }, 그 실행에 있던 문항 Set
  // 다중 채점의 '판정 불가'(판정을 낸 모델이 절반 이하)는 집계 방식과 무관하게 같다 — 채점 오류 다시 채점·판정 없는 문항이 쓴다
  const undecided = (mc, j) => { const x = mc && j.state === 'done' && mc.by.get(j.id); return x ? x.methods.any_fail : j.verdict; };
  function missingOf(runId) {
    const errV = new Set(all("SELECT DISTINCT judgment_id FROM judge_votes_cur WHERE run_id=? AND model_verdict='error'", runId).map((x) => x.judgment_id));
    const keys = new Map(), mc = MV.load(store, runId);
    for (const j of all('SELECT id, sample_id, criterion_key, state, verdict, reason FROM judgments WHERE run_id=?', runId)) {
      const v = undecided(mc, j), miss = j.state !== 'done' || v === 'error' || (v === 'not_evaluable' && errV.has(j.id));
      if (!keys.has(j.sample_id)) keys.set(j.sample_id, new Set());
      if (miss) keys.get(j.sample_id).add(j.criterion_key);
    }
    return keys;
  }
  const critMatch = (list, c) => !list.length || list.some((x) => (x.includes('@') ? x === `${c.criterion_id}@${c.criterion_version}` : x === c.criterion_id));
  // 문항 목록 → 범위 안 문항(기준 줄도 좁힘)
  function applyScope(samples, sc) {
    if (!sc) return samples;
    const areas = new Set(sc.areas), ids = new Set(sc.sample_ids);
    const out = [];
    for (const s of samples) {
      if (ids.size && !ids.has(s.id)) continue;
      if (areas.size) { const ar = CAT.areaOfSample({ area: s.area, tags: (s.metadata && s.metadata.tags) || [] }).area; if (!areas.has(ar)) continue; }
      let checks = (s.checks || []).filter((c) => critMatch(sc.criteria, c));
      if (sc.missing) { const m = sc.missing.get(s.id); if (m) checks = checks.filter((c) => m.has(`${c.criterion_id}@${c.criterion_version}`)); }
      if (!checks.length) continue;
      out.push(checks.length === (s.checks || []).length ? s : { ...s, checks });
    }
    return out;
  }
  const scopeText = (sc) => !sc ? '' : [sc.areas.length ? `평가영역 ${sc.areas.map((a) => `${CAT.areaName(a) || a}(${a})`).join('·')}` : '', sc.criteria.length ? `평가기준 ${sc.criteria.join('·')}` : '', sc.sample_ids.length ? `문항 ID ${sc.sample_ids.length}개` : '', sc.missing_from_run ? `실행 ${sc.missing_from_run}에서 판정이 없는 문항` : ''].filter(Boolean).join(' · ');
  const scopeSave = (sc) => (sc ? { areas: sc.areas, criteria: sc.criteria, sample_ids: sc.sample_ids, missing_from_run: sc.missing_from_run || undefined, text: scopeText(sc) } : null);

  // 미리 보기용 채점참고정보 보기: 유효값 → 채점 요청 <reference>는 LLM 채점 주입값만(<parameters> 없음)
  function refPreview(s, c, ref) {
    const eff = RF.effective(s, c, ref, c.criterion_id).values;
    const sp = RF.split(eff, ref && ref.fields);
    return { c: { criterion_id: c.criterion_id, criterion_version: c.criterion_version, parameters: eff }, s: { ...s, reference: sp.llm }, ref: sp, ref_fields: (ref && ref.fields) || [] };
  }
  // ---------- 계획(사전 검증) ----------
  function plan(email, sid, body) {
    const a = svc.access(email, sid, 'run');
    const errors = [], warnings = [];
    const E_ = (where, message) => errors.push({ where, message });
    const mode = body.mode === 'regrade' ? 'regrade' : 'live';
    const repeats = mode === 'regrade' ? null : Math.max(1, Math.min(E.LIMITS.repeatsMax, Number(body.repeats) || 1));
    const org = store.rowOrg(get('SELECT * FROM orgs WHERE id=?', a.org_id));
    if (org.settings.suspended) E_('service', `운영자의 이 서비스 실행 일시 정지(사유: ${org.settings.suspended.reason || '-'}) · 운영팀 문의 필요`);
    const maxTc = Math.max(1, Math.min(16, org.settings.max_target_concurrency || 4));
    const tc = Math.max(1, Math.min(maxTc, Number(body.target_concurrency) || 2));
    const jc = Math.max(1, Math.min(16, Number(body.judge_concurrency) || 4));
    let target = null, source = null, samples = [], dataset = null;
    let scope = null; try { scope = scopeOf(a.org_id, body.scope); } catch (e) { E_('scope', e.message); }
    let mapped = false;   // 재채점: 다른 데이터셋 문항에 원 실행 응답을 이어 붙임(sample_map)
    // 채점참고정보(2026-12-05): 실행에 고정할 칸 정의·공통값. 지난 실행 문항으로 재채점하면 원 실행의 것(없으면 공통값 없이 — 옛 연결 값은 문항에 남아 있음)
    let refCtx = { fields: [], common: RF.emptyCommon() };
    let scopeN = null;
    if (mode === 'regrade') {
      source = get('SELECT * FROM runs WHERE id=? AND org_id=?', String(body.source_run_id || ''), a.org_id);
      if (!source) { E_('source_run_id', '재채점할 원 실행 선택 필요'); }
      else {
        if (!['completed', 'completed_with_errors', 'stopped', 'paused'].includes(source.status)) E_('source_run_id', '종료된 실행(일시정지 포함)만 재채점 가능');
        const snap = J(source.snapshot, {});
        target = snap.target; dataset = { id: source.dataset_id, version: source.dataset_version };
        if (body.dataset_id) {
          // 다른 데이터셋 문항에 원 실행의 저장 응답을 이어 붙여 재채점(2026-12-02): 문항·기준 연결은 그 데이터셋 지금 값, 응답은 원 실행에서 sample_map(새 ID → 원 실행 문항 ID, 없으면 같은 ID)으로 찾음
          const ds = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(body.dataset_id), a.org_id);
          if (!ds) E_('dataset_id', '평가 데이터셋 선택 필요');
          else {
            dataset = ds; mapped = true; refCtx = store.datasetRef(ds);
            const smap = E.isObj(body.sample_map) ? body.sample_map : {};
            const srcIds = new Set(all('SELECT sample_id FROM run_samples WHERE run_id=?', source.id).map((x) => x.sample_id));
            const find = svc.findCrit(a.org_id), miss = [];
            for (const s of all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0 ORDER BY sample_id', ds.id).map(store.rowSample)) {
              const r = E.readiness(s, find, refCtx);
              if (r.state === 'draft') continue;
              if (r.state === 'blocked') { r.problems.forEach((p) => E_(`샘플 ${s.sample_id} · ${p.path}`, p.message)); continue; }
              const src = String(smap[s.sample_id] || s.sample_id);
              if (!srcIds.has(src)) { miss.push(s.sample_id); continue; }
              samples.push({ id: s.sample_id, row: s._row, version: s.version, input: s.input, reference: s.reference, ...(s.reference_by_criterion ? { reference_by_criterion: s.reference_by_criterion } : {}), checks: s.checks, metadata: s.metadata, ...(s.prompts ? { prompts: s.prompts } : {}), ...(s.area ? { area: s.area } : {}), source_sample_id: src });
            }
            if (miss.length) (body.skip_unmapped ? warnings : errors).push({ where: 'sample_map', message: `원 실행에 응답이 없는 문항 ${miss.length}개${body.skip_unmapped ? '는 제외' : ''}: ${miss.slice(0, 10).join(', ')}${miss.length > 10 ? ' …' : ''}` });
          }
        } else {
          samples = all('SELECT body FROM run_samples WHERE run_id=?', source.id).map((r) => J(r.body, {}));
          const sd = get('SELECT * FROM datasets WHERE id=?', source.dataset_id);
          refCtx = snap.ref ? snap.ref : { fields: sd ? store.datasetRef(sd).fields : [], common: RF.emptyCommon() };
        }
        if (scope) { const n0 = samples.length; samples = applyScope(samples, scope); scopeN = { before: n0, after: samples.length }; if (!samples.length) E_('scope', '범위에 맞는 문항이 없음'); }
      }
    } else {
      const t = store.rowTarget(get('SELECT * FROM targets WHERE id=? AND org_id=? AND deleted=0', String(body.target_id || ''), a.org_id));
      if (!t) E_('target_id', '평가 대상 선택 필요');
      else {
        target = { id: t.id, name: t.name, kind: t.kind, version: t.version, config: t.config, demo: t.demo };
        if (t.kind !== 'demo') {
          const errs = A.checkTarget(t); errs.forEach((m) => E_('target', m));
          const auth = t.config.auth || { type: t.kind === 'openai_chat' ? 'bearer' : 'none' };
          if (auth.type !== 'none' && !t.secrets_set.includes(auth.secret || 'api_key')) E_('target', '대상 인증 비밀 값이 설정되지 않음(연결 설정에서 비밀 값 교체)');
        }
      }
      dataset = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(body.dataset_id || ''), a.org_id);
      if (!dataset) E_('dataset_id', '평가 데이터셋 선택 필요');
      else {
        let ss = all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0 ORDER BY sample_id', dataset.id).map(store.rowSample);
        if (Array.isArray(body.sample_rows) && body.sample_rows.length) { const want = new Set(body.sample_rows); ss = ss.filter((s) => want.has(s._row)); }
        const find = svc.findCrit(a.org_id);
        refCtx = store.datasetRef(dataset);
        const drafts = [];
        for (const s of ss) {
          const r = E.readiness(s, find, refCtx);
          if (r.state === 'draft') { drafts.push(s.sample_id); continue; }
          if (r.state === 'blocked') {
            if (body.exclude_blocked) { warnings.push({ where: `samples.${s.sample_id}`, message: `준비 안 됨 — 제외: ${r.problems.map((p) => p.message).join(' / ')}` }); continue; }
            r.problems.forEach((p) => E_(`샘플 ${s.sample_id} · ${p.path}`, p.message));
            continue;
          }
          samples.push({ id: s.sample_id, row: s._row, version: s.version, input: s.input, reference: s.reference, ...(s.reference_by_criterion ? { reference_by_criterion: s.reference_by_criterion } : {}), checks: s.checks, metadata: s.metadata, ...(s.prompts ? { prompts: s.prompts } : {}), ...(s.area ? { area: s.area } : {}) });
        }
        if (drafts.length) warnings.push({ where: 'samples', message: `초안 상태 샘플 ${drafts.length}개는 제외: ${drafts.slice(0, 10).join(', ')}${drafts.length > 10 ? ' …' : ''}` });
        if (scope) { const n0 = samples.length; samples = applyScope(samples, scope); scopeN = { before: n0, after: samples.length }; if (!samples.length && !errors.length) E_('scope', '범위에 맞는 문항이 없음'); }
        if (!samples.length && !errors.length) E_('samples', '실행할 준비된 샘플이 없음');
        if (samples.length > E.LIMITS.samplesPerDataset) E_('samples', `한 실행은 ${E.LIMITS.samplesPerDataset}샘플까지`);
      }
    }
    // 기준: 샘플이 연결한 기준 버전들. 재채점은 바꿀 버전을 고를 수 있다(criteria_overrides: {id: version})
    const find = svc.findCrit(a.org_id);
    const overrides = (mode === 'regrade' && E.isObj(body.criteria_overrides)) ? body.criteria_overrides : {};
    if (mode === 'regrade') samples = samples.map((s) => ({ ...s, checks: s.checks.map((c) => (overrides[c.criterion_id] ? { ...c, criterion_version: String(overrides[c.criterion_id]) } : c)) }));
    const crits = new Map(); let llmJudgments = 0;
    const perCrit = {}, perCritB = {};
    for (const s of samples) for (const c of s.checks) {
      const key = `${c.criterion_id}@${c.criterion_version}`;
      if (!crits.has(key)) {
        const cv = find(c.criterion_id, c.criterion_version);
        if (!cv) { E_(`기준 ${key}`, '이 서비스에 없는 기준 버전'); crits.set(key, null); continue; }
        if (cv.status !== 'published') E_(`기준 ${key}`, '발행되지 않은 기준');
        crits.set(key, cv);
      }
      const cv = crits.get(key); if (!cv) continue;
      if (mode === 'regrade') { const eff = RF.effective(s, c, refCtx, c.criterion_id).values; const need = [...(cv.required_reference || []), ...((E.isObj(cv.parameters_schema) && Array.isArray(cv.parameters_schema.required)) ? cv.parameters_schema.required : [])]; for (const f of [...new Set(need)]) if (eff[f] == null || eff[f] === '') E_(`샘플 ${s.id} · ${key}`, `필수 채점참고정보 '${f}' 없음`); }
      perCrit[key] = (perCrit[key] || 0) + 1;
      if (B.isBundle(s)) perCritB[key] = (perCritB[key] || 0) + 1;   // 묶음 문항은 반복과 무관하게 문항 × 기준 1건
      if (cv.method !== 'rule') llmJudgments++;
    }
    // 재채점: 원 실행의 응답 있는 시도만
    let sourceAttempts = [];
    if (mode === 'regrade' && source) {
      // 새 문항 ID ← 원 실행 문항 ID(같은 원 문항을 여러 새 문항이 쓸 수 있음)
      const rev = new Map(); for (const s of samples) { const k = s.source_sample_id || s.id; if (!rev.has(k)) rev.set(k, []); rev.get(k).push(s.id); }
      sourceAttempts = all("SELECT * FROM attempts WHERE run_id=? AND state='responded'", source.id).flatMap((x) => (rev.get(x.sample_id) || []).map((nid) => ({ ...x, sample_id: nid })));
      if (!sourceAttempts.length) E_('source_run_id', '원 실행에 저장된 출력이 없음');
    }
    const reps = mode === 'regrade' ? null : repeats;
    // 호출·판정 수(2026-11-24 프롬프트 묶음): 입력 하나인 문항은 예전 그대로(문항 × 실행 반복),
    //   묶음 문항은 프롬프트 × 유효 반복(문항 반복이 있으면 그 값만 — 실행 반복과 곱하지 않음), 판정은 문항 × 기준 1건(each면 채점 호출은 응답마다)
    const critOf = (c) => crits.get(`${c.criterion_id}@${c.criterion_version}`);
    const singles = samples.filter((s) => !B.isBundle(s)), bundles = samples.filter((s) => B.isBundle(s));
    const isLlm = (c) => critOf(c) && critOf(c).method !== 'rule';
    const bundleN = { items: bundles.length, conversation: 0, own_repeat: 0, calls: 0, judgments: 0, llm: 0, max_calls_per_item: 0 };
    for (const s of bundles) {
      const k = B.countFor(s, reps || 1, critOf);
      if (k.plan.mode === 'conversation') bundleN.conversation++;
      if (k.plan.ownRepeat) bundleN.own_repeat++;
      bundleN.calls += k.calls; bundleN.judgments += k.judgments; bundleN.llm += k.llm; bundleN.max_calls_per_item = Math.max(bundleN.max_calls_per_item, k.calls);
    }
    let attemptsN, judgmentsN, llmN;
    if (mode === 'regrade') {
      const bIds = new Set(bundles.map((s) => s.id));
      const srcS = sourceAttempts.filter((x) => !bIds.has(x.sample_id));
      const checksBySample = new Map(singles.map((s) => [s.id, s.checks]));
      const srcOf = new Map(bundles.map((s) => [s.source_sample_id || s.id, s.id])), srcB = new Map();
      for (const x of (source ? all('SELECT sample_id FROM attempts WHERE run_id=?', source.id) : [])) { const nid = srcOf.get(x.sample_id); if (nid) srcB.set(nid, (srcB.get(nid) || 0) + 1); }
      attemptsN = sourceAttempts.length;
      judgmentsN = srcS.reduce((n, x) => n + ((checksBySample.get(x.sample_id) || []).length), 0) + bundles.reduce((n, s) => n + (srcB.get(s.id) ? s.checks.length : 0), 0);
      llmN = srcS.reduce((n, x) => n + ((checksBySample.get(x.sample_id) || []).filter(isLlm).length), 0)
        + bundles.reduce((n, s) => n + (srcB.get(s.id) ? s.checks.filter(isLlm).reduce((m, c) => m + (B.judgeModeFor(s, c) === 'each' ? srcB.get(s.id) : 1), 0) : 0), 0);
    } else {
      attemptsN = singles.length * reps + bundleN.calls;
      judgmentsN = singles.reduce((n, s) => n + s.checks.length, 0) * reps + bundleN.judgments;
      llmN = singles.reduce((n, s) => n + s.checks.filter(isLlm).length, 0) * reps + bundleN.llm;
    }
    if (mode === 'regrade') { bundleN.calls = 0; bundleN.max_calls_per_item = 0; }   // 재채점은 대상 호출 0(저장된 응답만)
    // 응답만 수집(채점 안 함, 2026-12-02): 판정을 만들지 않고 대상 응답만 저장 — 뒤에 '저장 출력 재채점'의 원본으로 쓴다. 채점 모델이 필요 없다
    const collectOnly = mode === 'live' && !!body.collect_only;
    if (collectOnly) { judgmentsN = 0; llmN = 0; }
    // 이전 실행 응답 재사용(2026-12-02): reuse_responses = { source_run_id, sample_map:{새 ID: 원 ID} } — 문항이 보낼 입력(프롬프트마다)·호출 방식·회차가 원 실행과 글자까지 같고
    //   원 실행에 그 응답이 모두 있으면 대상을 부르지 않고 그 응답을 옮긴다. 다르면 새로 부른다(어느 문항이 왜 다른지 보고)
    let reuse = null;
    if (mode === 'live' && E.isObj(body.reuse_responses) && body.reuse_responses.source_run_id) {
      const src = get('SELECT * FROM runs WHERE id=? AND org_id=?', String(body.reuse_responses.source_run_id), a.org_id);
      if (!src) E_('reuse_responses', '응답을 가져올 원 실행이 이 서비스에 없음');
      else {
        const smap = E.isObj(body.reuse_responses.sample_map) ? body.reuse_responses.sample_map : {};
        const srcRS = new Map(all('SELECT sample_id, body FROM run_samples WHERE run_id=?', src.id).map((r) => [r.sample_id, J(r.body, {})]));
        const sent = (pl) => E.canonical({ mode: pl.mode, repeat: pl.repeat, items: pl.items.map((i) => [i.id, i.input]) });
        reuse = { source: { id: src.id, name: src.name }, items: new Map(), mismatch: [], attempts: 0 };
        for (const s of samples) {
          const old = String(smap[s.id] || s.id), os = srcRS.get(old);
          if (!os) { reuse.mismatch.push({ sample_id: s.id, source_sample_id: old, why: '원 실행에 그 문항이 없음' }); continue; }
          const pn = B.plan(s, reps || 1), po = B.plan(os, reps || 1);
          if (sent(pn) !== sent(po)) { reuse.mismatch.push({ sample_id: s.id, source_sample_id: old, why: '전송 입력·호출 방식·회차가 원 실행과 다름' }); continue; }
          const atts = all("SELECT * FROM attempts WHERE run_id=? AND sample_id=? AND state='responded' AND rep<=? ORDER BY rep, seq", src.id, old, pn.repeat);
          if (atts.length !== pn.items.length * pn.repeat) { reuse.mismatch.push({ sample_id: s.id, source_sample_id: old, why: `원 실행 응답 ${atts.length}건(필요 ${pn.items.length * pn.repeat}건)` }); continue; }
          reuse.items.set(s.id, { old, atts }); reuse.attempts += atts.length;
        }
      }
    }
    const targetCalls = mode === 'regrade' ? 0 : attemptsN - (reuse ? reuse.attempts : 0);
    if (bundleN.own_repeat && reps > 1) warnings.push({ where: 'repeats', message: `반복 호출 횟수가 지정된 ${bundleN.own_repeat}개 문항은 실행 반복(${reps}회) 대신 문항 지정 횟수만 전송` });
    // 이어지는 대화: openai_chat 연결과 데모 대상만(지시 5 — json_http 업체 API는 멀티턴을 받지 않음)
    if (mode === 'live' && bundleN.conversation && target && !['openai_chat', 'demo'].includes(target.kind)) E_('target', `멀티턴(대화 이력 유지) 문항 ${bundleN.conversation}개 · 이 대상(${target.kind})은 대화 이력 전달 불가 — openai_chat 연결·데모 대상만 지원`);
    // 채점 모델(2026-11-24 다중 채점): judge_ids 여러 개(예전 judge_id 하나도 받음), 없으면 서비스 기본 채점 모델. 최종 판정 규칙은 두지 않는다(2026-12-08) — final_rule은 받되 쓰지 않음
    let judge = null; const judges = [];
    if (llmN) {
      const ids = [...new Set((Array.isArray(body.judge_ids) && body.judge_ids.length ? body.judge_ids : body.judge_id ? [body.judge_id] : ((org.settings || {}).default_judges || [])).map(String))];
      if (!ids.length) E_('judge_ids', 'LLM·조건부 기준이 있어 채점 모델 필요');
      for (const jid of ids) {
        const jg = svc.judgeFor(a.org_id, jid);
        if (!jg) { E_('judge_ids', `채점 모델 ${jid}이(가) 없음`); continue; }
        if (jg.config && jg.config.active === false) { E_('judge_ids', `채점 모델 '${jg.name}'은(는) 비활성 상태`); continue; }
        if (jg.demo && target && !target.demo) E_('judge_ids', `모의 채점 모델 '${jg.name}'은(는) 데모 대상에만 사용 가능(실제 업체 결과에 모의 판정 적용 안 함)`);
        if (!jg.demo && !jg.secrets_set.includes('api_key')) E_('judge_ids', `채점 모델 '${jg.display_name || jg.name}'의 API 키가 설정되지 않음`);
        if (jg.model_rule && jg.model_rule.retired) warnings.push({ where: 'judge_ids', message: `채점 모델 '${jg.display_name || jg.name}'은(는) 종료된 모델(종료일 ${jg.model_rule.shutdown}) — 호출 실패 또는 다른 모델 응답 가능` });
        judges.push(jg);
      }
      judge = judges[0] || null;
    }
    // 채점 호출 = LLM 판정 수 × 모델 수(모델마다 같은 판정을 따로 함)
    const M = Math.max(1, judges.length), judgeCalls = llmN * (judges.length || 1);
    // 한도
    const lim = E.isObj(body.limits) ? body.limits : {};
    const limits = {
      max_target_calls: posOr(lim.max_target_calls, Math.max(10, attemptsN * 3)),
      max_judge_calls: posOr(lim.max_judge_calls, Math.max(10, judgeCalls * 3)),
      max_duration_s: posOr(lim.max_duration_s, 7200),
    };
    const isDemo = !!(target && target.demo);
    const month = new Date().toISOString().slice(0, 7);
    const used = get('SELECT * FROM usage WHERE org_id=? AND month=?', a.org_id, month) || {};
    const ml = org.settings.monthly_limits || {};
    if (!isDemo && ml.target_calls && mode === 'live' && (used.target_calls || 0) + targetCalls > ml.target_calls) E_('limits', `서비스 월 대상 호출 한도 ${ml.target_calls}회 초과(이번 달 ${used.target_calls || 0}회 사용, 이번 실행 예정 ${targetCalls}회)`);
    const realJudgeCalls = llmN * judges.filter((x) => !x.demo).length;
    if (!isDemo && ml.judge_calls && realJudgeCalls && (used.judge_calls || 0) + realJudgeCalls > ml.judge_calls) E_('limits', `서비스 월 채점 호출 한도 ${ml.judge_calls}회 초과(이번 달 ${used.judge_calls || 0}회 사용, 예정 ${realJudgeCalls}회 = 판정 ${llmN} × 모델 ${judges.filter((x) => !x.demo).length})`);
    if (target && target.config && target.config.side_effects === 'possible') warnings.push({ where: 'target', message: '실제 업무 데이터 변경 가능 대상으로 표시됨 — 자동 재시도·재전송 안 함' });
    if (target && target.config && target.config.test_env === false) warnings.push({ where: 'target', message: '운영 환경 대상으로 표시됨' });
    // 채점 지침(2026-11-24): 실행마다 개별·일괄 지침을 고른다(없으면 서비스 기본, 그것도 없으면 기본 1.1.0). 실행 스냅샷에 전문 고정
    const curI = svc.currentInstrIds(a.org_id), instr = {};
    for (const k of ['single', 'bundle']) { try { instr[k] = svc.resolveInstr(a.org_id, k, body[`instr_${k}`] || curI[k]); } catch (e) { E_(`instr_${k}`, e.message); instr[k] = svc.resolveInstr(a.org_id, k, 'default'); } }
    // 미리보기: 대상 요청과 채점 데이터를 각각 — 개별 판정과 일괄 판정 문항이 섞여 있으면 둘 다(고른 지침으로)
    const preview = {};
    if (samples[0] && target && mode === 'live') preview.request = requestPreview(target, samples[0]);
    const llmPairs = samples.flatMap((s) => s.checks.map((c) => ({ s, c, cv: crits.get(`${c.criterion_id}@${c.criterion_version}`) }))).filter((x) => x.cv && x.cv.method !== 'rule');
    const isTogether = (x) => B.isBundle(x.s) && B.judgeModeFor(x.s, x.c) === 'together';
    const firstLlm = llmPairs.find((x) => !isTogether(x)), firstBundle = llmPairs.find(isTogether);
    const I = require('./instructions.js'), PH = { text: '〈대상의 실제 출력이 여기에 들어갑니다〉', structured: null };
    // 응답 형식 설명(서비스 공통, 연결 설정)과 기준 전용 지침(2026-11-24)
    const responseFormat = String((org.settings || {}).response_format || '').trim(), RX = responseFormat ? { response_format: responseFormat } : {};
    const insView = (x) => ({ name: x.name, version: x.version, hash: x.hash, ...(x.criterion_override ? { criterion_override: true } : {}) });
    const overrideCrits = [...new Set(llmPairs.filter((x) => x.cv.judge_instr_single || x.cv.judge_instr_bundle).map((x) => `${x.cv.name || x.c.criterion_id} v${x.c.criterion_version}`))];
    if (overrideCrits.length) warnings.push({ where: 'instruction', message: `기준 전용 채점 지침 사용 평가기준 ${overrideCrits.length}개: ${overrideCrits.slice(0, 5).join(', ')}${overrideCrits.length > 5 ? ' …' : ''} — 서비스 공통 지침의 편집 부분 대신 기준 전용 문구로 채점` });
    if (firstBundle) {
      const pl = B.plan(firstBundle.s), outs = [];
      for (let r = 1; r <= Math.min(pl.repeat, 2); r++) pl.items.forEach((it, i) => outs.push({ prompt_id: it.id, label: it.label || '', anchor: !!it.anchor, seq: i + 1, rep: r, input: it.input, status: 'ok', output: { text: `〈${it.label || it.id} ${r}회차 응답이 여기에 들어갑니다〉`, structured: null } }));
      const rv = refPreview(firstBundle.s, firstBundle.c, refCtx);
      const m = B.judgeMessagesBundle(firstBundle.cv, rv.c, rv.s, pl, outs, judge ? A.masker(judge) : null, I.judgeView, { ...RX, ref2: true });
      const ib = I.forCriterion('bundle', instr.bundle, firstBundle.cv);
      preview.judge_bundle = { kind: 'bundle', instruction: insView(ib), sample_id: firstBundle.s.id, criterion: `${firstBundle.c.criterion_id}@${firstBundle.c.criterion_version}`, system: ib.system, user: m.user, ref: rv.ref, ref_fields: rv.ref_fields };
    }
    if (firstLlm) {
      const ps0 = B.isBundle(firstLlm.s) ? { ...firstLlm.s, input: B.plan(firstLlm.s).items[0].input } : firstLlm.s;
      const rv = refPreview(ps0, firstLlm.c, refCtx);
      const m = E.judgeMessages(firstLlm.cv, rv.c, rv.s, PH, judge ? A.masker(judge) : null, I.judgeView, { ...RX, ref2: true });
      const is1 = I.forCriterion('single', instr.single, firstLlm.cv);
      preview.judge = { kind: 'single', instruction: insView(is1), sample_id: firstLlm.s.id, criterion: `${firstLlm.c.criterion_id}@${firstLlm.c.criterion_version}`, system: is1.system, user: m.user, ref: rv.ref, ref_fields: rv.ref_fields, model: judge ? (judges.length > 1 ? `모델 ${judges.length}개(다중 채점) — 첫 모델 ${judge.display_name || judge.name} 기준 미리보기` : (judge.display_name || `${judge.name} · ${judge.config.model || judge.provider}`)) : null, data_notice: judge && ([...new Set(judges.map((x) => x.config.data_notice).filter(Boolean))].join(' · ') || undefined) };
    }
    return {
      ok: !errors.length, errors, warnings, mode, demo: isDemo, org_id: a.org_id,
      planned: { samples: samples.length, repeats: reps, target_calls: targetCalls, attempts: attemptsN, ...(collectOnly ? { collect_only: true } : {}),
        ...(reuse ? { reused: { source_run_id: reuse.source.id, samples: reuse.items.size, attempts: reuse.attempts, mismatch: reuse.mismatch.length, mismatch_list: reuse.mismatch.slice(0, 50) } } : {}), judgments: judgmentsN, llm_judgments: llmN, judge_calls: judgeCalls, models: M,
        per_judge: judges.map((x) => ({ id: x.id, name: x.display_name || x.name, calls: llmN })),
        // 공급자 키별 동시 호출 상한(같은 키 모델들의 호출 합) — 사전 검증에 보임
        per_key: Object.values(judges.filter((x) => x.key).reduce((m, x) => { const k = m[x.key.id] || (m[x.key.id] = { id: x.key.id, name: x.key.name, limit: x.key.concurrency || 2, models: 0, calls: 0 }); k.models++; k.calls += llmN; return m; }, {})), bundles: bundleN, per_criterion: Object.fromEntries(Object.entries(perCrit).map(([k, n]) => [k, (n - (perCritB[k] || 0)) * (reps || 1) + (perCritB[k] || 0)])) },
      settings: { repeats: reps, target_concurrency: tc, judge_concurrency: jc, limits, judge_ids: judges.map((x) => x.id), ...(judges.length > 1 ? {} : { final_rule: C.DEFAULT_RULE }), instr_single: instr.single.id, instr_bundle: instr.bundle.id, ...(scope ? { scope: scopeSave(scope) } : {}), on_judge_quota: quotaCfg(body.on_judge_quota || {}),   // 기본값(continue)도 저장 — 내보내기 '실행 설정'에 늘 보이게(2026-12-09)
        ...(collectOnly ? { collect_only: true } : {}), ...(reuse ? { reuse_responses: { source_run_id: reuse.source.id, samples: reuse.items.size, attempts: reuse.attempts } } : {}),
        ...(posOr(body.target_retry_429_ms, 0) ? { target_retry_429_ms: posOr(body.target_retry_429_ms, 0) } : {}) },
      scope: scope ? { ...scopeSave(scope), ...scopeN } : null,
      instructions: { single: { id: instr.single.id, name: instr.single.name, version: instr.single.version, hash: instr.single.hash }, bundle: { id: instr.bundle.id, name: instr.bundle.name, version: instr.bundle.version, hash: instr.bundle.hash } },
      _internal: { target, dataset, samples, crits, judge, judges, instr, responseFormat, source, sourceAttempts, org, mode, mapped, collectOnly, reuse, refCtx },
      preview,
    };
  }
  const posOr = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : d; };
  // 채점 공급자 한도 초과 때(2026-11-26): target = 'continue'(기본 — 대상 호출은 계속해 응답 저장) | 'pause'(같이 멈춤), off = true면 일시정지하지 않음(예전처럼 재시도 후 기권)
  const quotaCfg = (q) => { const o = E.isObj(q) ? q : { target: q }; return { target: o.target === 'pause' ? 'pause' : 'continue', ...(o.off ? { off: true } : {}) }; };
  function requestPreview(target, sample) {
    try {
      const cfg = target.config || {};
      if (target.kind === 'demo') return { method: 'DEMO', url: `demo://${cfg.profile}`, body: { input: sample.input }, note: '데모 대상 — 모의 응답' };
      if (target.kind === 'openai_chat') {
        const inp = sample.input; const field = cfg.user_field || Object.keys(inp).find((k) => typeof inp[k] === 'string');
        return { method: 'POST', url: String(cfg.base_url).replace(/\/+$/, '') + '/chat/completions', headers: { authorization: '[비밀 값]' }, body: { model: cfg.model, messages: Array.isArray(inp.messages) ? inp.messages : [...(cfg.system_prompt ? [{ role: 'system', content: cfg.system_prompt }] : []), { role: 'user', content: inp[field] }] } };
      }
      const ctx = { input: sample.input, config: cfg.vars || {}, sample: { id: sample.id } };
      const headers = A.redactHeaders({ 'content-type': 'application/json', ...E.fillTemplate(cfg.headers || {}, ctx), ...(cfg.auth && cfg.auth.type !== 'none' ? { [cfg.auth.type === 'bearer' ? 'authorization' : (cfg.auth.header || 'x-api-key')]: 'x' } : {}) });
      return { method: cfg.method || 'POST', url: E.fillTemplate(cfg.url, ctx), headers, body: (cfg.method || 'POST') === 'GET' ? null : E.fillTemplate(cfg.body_template == null ? { input: '{{input}}' } : cfg.body_template, ctx) };
    } catch (e) { return { error: e.message }; }
  }

  // 채점 모델을 실행에 고정하는 모양(설정은 그때 값)
  const snapJ = (jg) => ({ id: jg.id, name: jg.display_name || jg.name, provider: jg.provider, config: jg.config, demo: jg.demo, ...(jg.model_rule ? { model_rule: jg.model_rule, effective: jg.effective } : {}), ...(jg.key_id ? { key_id: jg.key_id, secret_owner: jg.secret_owner, key_name: jg.key && jg.key.name, key_concurrency: (jg.key && jg.key.concurrency) || 2 } : {}) });
  // ---------- 생성 ----------
  function create(email, sid, body, idemKey) {
    const p = plan(email, sid, body);
    const a = svc.access(email, sid, 'run');
    const reqHash = E.hashOf({ ...body, name: undefined });
    if (idemKey) {
      const prev = get('SELECT * FROM runs WHERE org_id=? AND idem_key=?', a.org_id, String(idemKey).slice(0, 200));
      if (prev) { if (prev.idem_hash !== reqHash) throw new svc.HttpError(409, '같은 Idempotency-Key에 다른 요청 본문'); return { run: store.rowRun(prev), reused: true }; }
    }
    if (!p.ok) throw bad('사전 검증 미통과', { errors: p.errors, warnings: p.warnings });
    const x = p._internal;
    const id = newId('run');
    const name = String(body.name || '').trim().slice(0, 120) || `${x.mode === 'regrade' ? '재채점' : '평가'} ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })}`;
    const policy = svc.orgPolicy(a.org_id);
    // 새 실행의 채점 모델 이름은 '모델 이름 · 키 이름'(지난 실행은 스냅샷의 이름 그대로). 키 값은 secret_owner(공급자 키 또는 예전 모델)에서 꺼낸다
    const judgeSnap = x.judge ? snapJ(x.judge) : null;
    // 다중 채점: 고른 채점 모델 모두를 실행에 고정(최종 판정 규칙은 없음. 모델 1개 실행의 final_rule은 예전 기록·내보내기와 같게 남기는 고정값). judge(첫 모델)는 예전 화면·미리보기용으로 그대로 둔다
    const judgesSnap = (x.judges || []).map(snapJ);
    tx(() => {
      let dsVersion = null;
      if (x.mode === 'live') { const v = svc.confirmDatasetVersion(email, a, x.dataset.id, '실행 시 확정'); dsVersion = v.n; }
      else if (x.mapped) { const v = svc.confirmDatasetVersion(email, a, x.dataset.id, '재채점(원 실행 응답 연결) 시 확정'); dsVersion = v.n; }
      else dsVersion = x.source.dataset_version;
      const rfv = (x.org.settings || {}).response_format_version;   // 응답 형식 설명 버전 번호(2026-12-02)
      // 이번 실행만 대상 429 대기(target_retry_429_ms, 2026-12-02) — 연결 설정은 바꾸지 않음
      const tgt = p.settings.target_retry_429_ms && x.target ? { ...x.target, config: { ...(x.target.config || {}), retry_wait_429_ms: p.settings.target_retry_429_ms } } : x.target;
      const snapshot = { org_id: a.org_id, ...(x.responseFormat ? { response_format: x.responseFormat, ...(rfv ? { response_format_version: rfv } : {}) } : {}), target: tgt, ...(x.reuse ? { response_reuse: { source_run_id: x.reuse.source.id, samples: x.reuse.items.size } } : {}), judge: judgeSnap, ...(judgesSnap.length > 1 ? { judges: judgesSnap } : {}), ...(judgesSnap.length > 1 ? {} : { final_rule: C.DEFAULT_RULE }), policy, instruction: { version: x.instr.single.version, hash: x.instr.single.hash },
        ref: { fields: RF.normFields(x.refCtx && x.refCtx.fields), common: RF.normCommon(x.refCtx && x.refCtx.common) },   // 채점참고정보(2026-12-05) — 있으면 유효값으로 채점
        instructions: Object.fromEntries(['single', 'bundle'].map((k) => [k, { id: x.instr[k].id, name: x.instr[k].name, version: x.instr[k].version, hash: x.instr[k].hash, system: x.instr[k].system }])),
        dataset: { id: x.mode === 'live' || x.mapped ? x.dataset.id : x.source.dataset_id, version: dsVersion }, ...(x.mapped ? { response_source: { run_id: x.source.id, sample_map: Object.fromEntries(x.samples.filter((s) => s.source_sample_id && s.source_sample_id !== s.id).map((s) => [s.id, s.source_sample_id])) } } : {}), scope: (x.target && x.target.config && (x.target.config.response || {}).tool_trace_path) ? '출력·도구 기록 평가' : '출력 평가' };
      const snapHash = E.hashOf({ ...snapshot, samples: x.samples.map((s) => [s.id, E.hashOf(s)]), criteria: [...x.crits.values()].filter(Boolean).map((c) => c.hash) });
      exec(`INSERT INTO runs (id, org_id, name, mode, demo, status, stage, stage_since, created_by, created_at, updated_at, target_id, target_version, dataset_id, dataset_version, judge_id, repeats, settings, snapshot, snapshot_hash, source_run_id, counts, idem_key, idem_hash, rerun_of)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, a.org_id, name, x.mode, p.demo ? 1 : 0, 'queued', '작업자 배정 대기', now(), email, now(), now(),
        x.target && x.target.id, x.target && x.target.version, snapshot.dataset.id, dsVersion, judgeSnap && judgeSnap.id, p.settings.repeats || null, S(p.settings), S(snapshot), snapHash, x.source ? x.source.id : null, S({}), idemKey ? String(idemKey).slice(0, 200) : null, reqHash, body.rerun_of || null);
      for (const s of x.samples) exec('INSERT INTO run_samples VALUES (?,?,?,?,?)', id, s.id, S(s), E.hashOf(s.input), E.hashOf(s.reference));
      for (const [k, c] of x.crits) if (c) exec('INSERT INTO run_criteria VALUES (?,?,?,?)', id, k, S(c), c.hash);
      // 묶음 문항: 문항 × 기준마다 판정 1건(bundle=1, 시도에 묶지 않음 — 그 문항의 시도가 모두 끝나면 채점)
      const jInsBundle = (s) => { for (const c of s.checks) exec('INSERT INTO judgments (id, run_id, attempt_id, sample_id, rep, criterion_key, criterion_id, criterion_version, response_id, source_run_id, source_response_id, state, bundle) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        newId('jdg'), id, null, s.id, 0, `${c.criterion_id}@${c.criterion_version}`, c.criterion_id, c.criterion_version, null, x.source ? x.source.id : null, null, 'pending', 1); };
      const jIns = (aid, s, rep, resp, srcResp) => { for (const c of s.checks) exec('INSERT INTO judgments (id, run_id, attempt_id, sample_id, rep, criterion_key, criterion_id, criterion_version, response_id, source_run_id, source_response_id, state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        newId('jdg'), id, aid, s.id, rep, `${c.criterion_id}@${c.criterion_version}`, c.criterion_id, c.criterion_version, resp, x.source ? x.source.id : null, srcResp, 'pending'); };
      if (x.mode === 'live') {
        // 재사용 문항(2026-12-02): 원 실행의 응답한 시도를 그대로 옮긴다(응답 행은 같은 것을 가리킴, 출처는 source_attempt_id·note). 응답만 수집이면 판정을 만들지 않는다
        const reused = (s) => x.reuse && x.reuse.items.get(s.id);
        const copyAtt = (s, sa) => { const aid = newId('att'); exec('INSERT INTO attempts (id, run_id, sample_id, rep, state, response_id, source_attempt_id, started_at, ended_at, note, prompt_id, seq, conv) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', aid, id, s.id, sa.rep, 'responded', sa.response_id, sa.id, now(), now(), `실행 ${x.reuse.source.id}에서 이동(원 문항 ${reused(s).old}) — 대상 호출 없음`, sa.prompt_id, sa.seq, sa.conv); return aid; };
        for (const s of x.samples) {
          if (B.isBundle(s)) continue;
          if (reused(s)) { for (const sa of reused(s).atts) { const aid = copyAtt(s, sa); if (!x.collectOnly) jIns(aid, s, sa.rep, sa.response_id, null); } continue; }
          for (let rep = 1; rep <= p.settings.repeats; rep++) { const aid = newId('att'); exec('INSERT INTO attempts (id, run_id, sample_id, rep, state) VALUES (?,?,?,?,?)', aid, id, s.id, rep, 'pending'); if (!x.collectOnly) jIns(aid, s, rep, null, null); }
        }
        for (const s of x.samples) {
          if (!B.isBundle(s)) continue;
          if (reused(s)) { for (const sa of reused(s).atts) copyAtt(s, sa); }
          else {
            const pl = B.plan(s, p.settings.repeats), conv = pl.mode === 'conversation' ? 1 : 0;
            for (let rep = 1; rep <= pl.repeat; rep++) pl.items.forEach((it, i) => exec('INSERT INTO attempts (id, run_id, sample_id, rep, state, prompt_id, seq, conv) VALUES (?,?,?,?,?,?,?,?)', newId('att'), id, s.id, rep, 'pending', it.id, i + 1, conv));
          }
          if (!x.collectOnly) jInsBundle(s);
        }
      } else {
        const byId = new Map(x.samples.map((s) => [s.id, s]));
        // 묶음 문항: 원 실행의 시도를 상태 그대로 모두 옮긴다(오류 난 것도 — 그래야 묶음 판정이 '판정 불가'로 안다)
        for (const s of x.samples) {
          if (!B.isBundle(s)) continue;
          const src = all('SELECT * FROM attempts WHERE run_id=? AND sample_id=? ORDER BY rep, seq', x.source.id, s.source_sample_id || s.id);
          if (!src.length) continue;
          for (const sa of src) exec('INSERT INTO attempts (id, run_id, sample_id, rep, state, response_id, source_attempt_id, started_at, ended_at, note, prompt_id, seq, conv, error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', newId('att'), id, s.id, sa.rep, sa.state === 'responded' ? 'responded' : (sa.state === 'late' ? 'late' : 'error'), sa.response_id, sa.id, now(), now(), '저장된 출력 재채점(대상 호출 0회)', sa.prompt_id, sa.seq, sa.conv, sa.state === 'responded' ? null : (sa.error || S({ type: 'source', message: `원 실행 시도 상태 ${sa.state}` })));
          jInsBundle(s);
        }
        for (const sa of x.sourceAttempts) {
          const s = byId.get(sa.sample_id); if (!s || B.isBundle(s)) continue;
          const aid = newId('att');
          exec('INSERT INTO attempts (id, run_id, sample_id, rep, state, response_id, source_attempt_id, started_at, ended_at, note) VALUES (?,?,?,?,?,?,?,?,?,?)', aid, id, s.id, sa.rep, 'responded', sa.response_id, sa.id, now(), now(), '저장된 출력 재채점(대상 호출 0회)');
          jIns(aid, s, sa.rep, sa.response_id, sa.response_id);
        }
      }
      store.event(id, 'created', { by: email, mode: x.mode, planned: p.planned, ...(p.scope ? { scope: p.scope } : {}) });
    });
    store.audit(a.org_id, email, x.mode === 'regrade' ? 'run.regrade' : 'run.start', name, p.planned);
    runner.refreshCounts(id);
    runner.pumpQueue();
    onGraph();
    return { run: store.rowRun(get('SELECT * FROM runs WHERE id=?', id)), planned: p.planned, warnings: p.warnings };
  }
  // ---------- 과거 결과 가져오기 ----------
  // 원 보고서 집계(선택) — 가져온 결과가 원 실행의 일부(예: 원문이 공개된 선정 사례)일 때, 원 보고서의 전체 수치를 그대로 함께 보관한다.
  // AgentTA는 이 수치를 다시 세거나 고치지 않고 '원 보고서 집계'로만 보인다. 링크는 이 서비스가 내주는 예시 자료(/api/eval/examples/…)만.
  const AGG_TONES = ['pass', 'fail', 'risk', 'error', 'muted'];
  function cleanAggregate(x) {
    if (x == null) return null;
    if (!E.isObj(x)) throw bad('aggregate(원 보고서 집계)는 객체 필요');
    if (JSON.stringify(x).length > 300000) throw bad('원 보고서 집계 크기 초과(300KB까지)');
    const errs = [], s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
    const cats = Array.isArray(x.categories) ? x.categories : [];
    if (!cats.length || cats.length > 10) errs.push('categories: 분류 1–10개');
    cats.forEach((c, i) => { if (!E.isObj(c) || !/^[a-z][a-z_]{0,19}$/.test(c.key || '') || typeof c.label !== 'string' || !c.label) errs.push(`categories[${i}]: {key(영문 소문자), label} 필요`); else if (c.tone != null && !AGG_TONES.includes(c.tone)) errs.push(`categories[${i}].tone: ${AGG_TONES.join('·')}`); });
    const keys = new Set(cats.map((c) => c && c.key));
    const counts = (o, where) => {
      if (!E.isObj(o)) { errs.push(`${where}: 분류별 수치 객체 필요`); return {}; }
      for (const [k, v] of Object.entries(o)) if (!keys.has(k) || !Number.isInteger(v) || v < 0) errs.push(`${where}.${k}: 분류에 있는 키의 0 이상 정수`);
      return Object.fromEntries(Object.entries(o).filter(([k]) => keys.has(k)));
    };
    const out = { title: s(x.title, 160) || '원 보고서 집계', note: s(x.note, 2000), scope_note: s(x.scope_note, 1000),
      categories: cats.filter(E.isObj).map((c) => ({ key: c.key, label: s(c.label, 40), tone: c.tone || 'muted' })), total: counts(x.total, 'total') };
    const tables = Array.isArray(x.tables) ? x.tables : []; if (tables.length > 12) errs.push('tables: 12개까지');
    out.tables = tables.slice(0, 12).map((t, i) => {
      if (!E.isObj(t) || !Array.isArray(t.rows)) { errs.push(`tables[${i}]: {title, rows[]}`); return null; }
      if (t.rows.length > 300) errs.push(`tables[${i}].rows: 300행까지`);
      return { title: s(t.title, 120), note: s(t.note, 600), open: !!t.open, rows: t.rows.slice(0, 300).map((r, k) => ({ label: s(r && r.label, 300), sub: s(r && r.sub, 400), note: s(r && r.note, 400), counts: counts(r && r.counts, `tables[${i}].rows[${k}].counts`) })) };
    }).filter(Boolean);
    const pairs = Array.isArray(x.facts) ? x.facts : []; if (pairs.length > 40) errs.push('facts: 40개까지');
    out.facts = pairs.slice(0, 40).map((f, i) => (Array.isArray(f) && f.length === 2 ? [s(f[0], 60), s(f[1], 600)] : (errs.push(`facts[${i}]: [이름, 값]`), null))).filter(Boolean);
    const srcs = Array.isArray(x.sources) ? x.sources : []; if (srcs.length > 50) errs.push('sources: 50개까지');
    out.sources = srcs.slice(0, 50).map((v, i) => { if (!E.isObj(v) || !v.name) { errs.push(`sources[${i}]: {name, sha256?, note?}`); return null; } if (v.sha256 != null && !/^[0-9a-f]{64}$/.test(v.sha256)) errs.push(`sources[${i}].sha256: 64자리 16진수`); return { name: s(v.name, 200), sha256: v.sha256 || '', note: s(v.note, 300) }; }).filter(Boolean);
    const links = Array.isArray(x.links) ? x.links : []; if (links.length > 10) errs.push('links: 10개까지');
    out.links = links.slice(0, 10).map((l, i) => { if (!E.isObj(l) || !/^\/api\/eval\/examples\/[a-z0-9-]+\/[A-Za-z0-9._-]+$/.test(l.href || '')) { errs.push(`links[${i}].href: /api/eval/examples/<묶음>/<파일>만`); return null; } return { label: s(l.label, 120), href: l.href, note: s(l.note, 300) }; }).filter(Boolean);
    out.notes = (Array.isArray(x.notes) ? x.notes : []).slice(0, 20).map((n) => s(n, 600)).filter(Boolean);
    if (errs.length) throw bad('원 보고서 집계 형식 오류', { errors: errs.slice(0, 50).map((m) => ({ where: 'aggregate', message: m })) });
    return out;
  }
  // 예전에 다른 도구로 실행한 응답과 그때의 판정을 '과거 결과' 실행으로 남긴다(PRD §9: 새 실행 결과나 정답으로 승격하지 않는다).
  // 대상 호출 0회. 응답은 불변으로 저장해 나중에 새 기준으로 '저장 출력 재채점'의 원본으로 쓴다.
  // items: [{sample_id, rep?, output:{text, structured, retrieval?, tool_trace?, state?, usage?}, raw?, http_status?, service_version?, at?, error?,
  //          judgments:[{criterion_id, criterion_version, verdict: pass|fail|review_required|not_evaluable|error|null, reason, meta}]}]
  // aggregate(선택): 원 보고서 전체 수치 — cleanAggregate 참고. 판정 meta에는 original_verdict_label(원 판정 이름)·checks(원 검사 항목)·editorial(편집 해설)을 둘 수 있다.
  function createHistorical(email, sid, body) {
    const a = svc.access(email, sid, 'write');
    const ds = get('SELECT * FROM datasets WHERE id=? AND org_id=?', String(body.dataset_id || ''), a.org_id);
    if (!ds) throw bad('평가 데이터셋 선택 필요');
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw bad('가져올 결과가 없음');
    if (items.length > E.LIMITS.samplesPerDataset * E.LIMITS.repeatsMax) throw bad('한 번에 50,000건까지');
    const samples = new Map(all('SELECT * FROM samples WHERE dataset_id=? AND deleted=0', ds.id).map((r) => [r.sample_id, store.rowSample(r)]));
    const crits = new Map(all('SELECT * FROM criteria WHERE org_id=?', a.org_id).map((r) => [`${r.criterion_id}@${r.version}`, store.rowCrit(r)]));
    const errors = [];
    items.forEach((it, i) => {
      if (!samples.has(String(it.sample_id))) errors.push({ where: `items[${i}]`, message: `묶음에 없는 샘플 ID: ${it.sample_id}` });
      if (!E.isObj(it.output) && !it.error) errors.push({ where: `items[${i}].output`, message: '출력(output) 또는 오류(error) 필요' });
      for (const [k, j] of (it.judgments || []).entries()) {
        if (!crits.has(`${j.criterion_id}@${j.criterion_version}`)) errors.push({ where: `items[${i}].judgments[${k}]`, message: `이 서비스에 없는 기준: ${j.criterion_id}@${j.criterion_version}` });
        if (j.verdict != null && !E.VERDICTS.includes(j.verdict)) errors.push({ where: `items[${i}].judgments[${k}].verdict`, message: `판정 값 오류: ${j.verdict}` });
      }
    });
    const seen = new Set(); items.forEach((it, i) => { const k = `${it.sample_id}#${it.rep || 1}`; if (seen.has(k)) errors.push({ where: `items[${i}]`, message: `같은 샘플·회차 중복: ${k}` }); seen.add(k); });
    if (errors.length) throw bad('과거 결과 등록 불가', { errors: errors.slice(0, 200) });
    const aggregate = cleanAggregate(body.aggregate);
    const id = newId('run');
    const name = String(body.name || '').trim().slice(0, 160) || `과거 결과 ${new Date().toISOString().slice(0, 10)}`;
    const used = new Set(items.flatMap((it) => (it.judgments || []).map((j) => `${j.criterion_id}@${j.criterion_version}`)));
    const versions = [...new Set(items.map((it) => it.service_version).filter(Boolean))];
    const times = items.map((it) => Date.parse(it.at)).filter(Number.isFinite);
    tx(() => {
      const v = svc.confirmDatasetVersion(email, a, ds.id, '과거 결과 가져오기 시점');
      const snapshot = { org_id: a.org_id, ref: (({ fields, common }) => ({ fields: RF.normFields(fields), common: RF.normCommon(common) }))(store.datasetRef(ds)), historical: { source: String(body.source || '').slice(0, 500), note: String(body.note || '').slice(0, 2000), imported_by: email, imported_at: now(), ...(aggregate ? { aggregate } : {}) },
        target: { id: null, name: String(body.target_name || '과거 실행(파일 가져오기)').slice(0, 120), kind: 'historical', version: 0, demo: false, config: { service_version: versions.length === 1 ? versions[0] : versions.length ? `여러 버전: ${versions.slice(0, 5).join(', ')}` : '미확인' } },
        judge: null, policy: {}, instruction: { version: '원작성자 판정(과거 결과)', hash: '' }, dataset: { id: ds.id, version: v.n }, scope: '출력 평가(과거 결과)' };
      const settings = { repeats: Math.max(...items.map((it) => it.rep || 1)), historical: true };
      exec(`INSERT INTO runs (id, org_id, name, mode, demo, status, stage, stage_since, created_by, created_at, started_at, ended_at, updated_at, target_id, target_version, dataset_id, dataset_version, judge_id, repeats, settings, snapshot, snapshot_hash, counts)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, a.org_id, name, 'historical', 0, 'completed', '', now(), email, now(),
        times.length ? Math.min(...times) : now(), times.length ? Math.max(...times) : now(), now(), null, 0, ds.id, v.n, null, settings.repeats, S(settings), S(snapshot), E.hashOf(snapshot), S({}));
      const sids = new Set(items.map((it) => String(it.sample_id)));
      for (const sid of sids) { const s = samples.get(sid); const body2 = { id: s.sample_id, row: s._row, version: s.version, input: s.input, reference: s.reference, ...(s.reference_by_criterion ? { reference_by_criterion: s.reference_by_criterion } : {}), checks: s.checks, metadata: s.metadata }; exec('INSERT INTO run_samples VALUES (?,?,?,?,?)', id, sid, S(body2), E.hashOf(s.input), E.hashOf(s.reference)); }
      for (const k of used) { const c = crits.get(k); exec('INSERT INTO run_criteria VALUES (?,?,?,?)', id, k, S(c), c.hash); }
      for (const it of items) {
        const aid = newId('att'), at = Date.parse(it.at) || now(), rep = it.rep || 1;
        let rid = null;
        if (it.output) {
          rid = newId('resp');
          const raw = typeof it.raw === 'string' ? it.raw : JSON.stringify(it.raw ?? it.output);
          exec('INSERT INTO responses VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rid, a.org_id, id, aid, raw, E.hashOf(raw), S(it.output), it.http_status || null, it.service_version || '미확인', it.ms || null, 0, at);
        }
        exec('INSERT INTO attempts (id, run_id, sample_id, rep, state, tries, transmissions, error, http_status, response_id, started_at, ended_at, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          aid, id, String(it.sample_id), rep, rid ? 'responded' : 'error', 0, '[]', it.error ? S(it.error) : null, it.http_status || null, rid, at, at, '과거 결과(파일 가져오기) — 이 서비스가 보낸 요청이 아님');
        for (const j of it.judgments || []) {
          const key = `${j.criterion_id}@${j.criterion_version}`;
          const st = j.verdict ? 'done' : 'not_run';
          exec('INSERT INTO judgments (id, run_id, attempt_id, sample_id, rep, criterion_key, criterion_id, criterion_version, response_id, state, verdict, reason, evidence, stages, meta, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            newId('jdg'), id, aid, String(it.sample_id), rep, key, j.criterion_id, j.criterion_version, rid, st, j.verdict || null, String(j.reason || (j.verdict ? '' : '원본에 판정 없음')).slice(0, 4000),
            S(Array.isArray(j.evidence) ? j.evidence : []), S([{ stage: 'historical', verdict: j.verdict || 'not_run', reason: '원작성자 판정을 옮김' }]), S({ origin: 'historical', ...(E.isObj(j.meta) ? j.meta : {}) }), at);
        }
      }
      store.event(id, 'created', { by: email, mode: 'historical', items: items.length });
    });
    runner.refreshCounts(id);
    store.audit(a.org_id, email, 'run.historical', name, `${items.length}건 · ${String(body.source || '').slice(0, 100)}`);
    onGraph();
    return { run: store.rowRun(get('SELECT * FROM runs WHERE id=?', id)) };
  }

  // 동일 조건 재실행 — 같은 대상·묶음(현재 내용)·회차·설정. 기준 버전은 샘플이 연결한 그대로
  function rerun(email, sid, runId) {
    const a = svc.access(email, sid, 'run');
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    if (r.mode === 'historical') throw bad('과거 결과는 재실행 불가 — 연결 대상으로 [평가하기] 또는 [재채점] 사용');
    if (r.mode === 'regrade') throw bad('재채점 실행은 [재채점]으로 재생성 필요');
    const st = J(r.settings, {});
    const sampleRows = all('SELECT body FROM run_samples WHERE run_id=?', r.id).map((x) => J(x.body, {}).row).filter(Boolean);
    return create(email, sid, { target_id: r.target_id, dataset_id: r.dataset_id, sample_rows: sampleRows, ...(MV.isMulti(J(r.snapshot, {})) ? { judge_ids: J(r.snapshot, {}).judges.map((x) => x.id) } : { judge_id: r.judge_id }), repeats: st.repeats, target_concurrency: st.target_concurrency, judge_concurrency: st.judge_concurrency, limits: st.limits, name: `${r.name} (재실행)`, rerun_of: r.id });
  }

  // ---------- 조회 ----------
  // 평가맵 통계 — 실행 사본의 태그(실행 때 고정)와 지금 평가맵으로 센다
  // 실행 당시 문항의 평가영역(area 칸) · 태그 — 스냅샷이라 나중에 문항을 고쳐도 지난 실행 집계는 그대로
  const runTags = (runId) => all("SELECT sample_id, json_extract(body, '$.metadata.tags') AS t, json_extract(body, '$.area') AS area FROM run_samples WHERE run_id=?", runId).map((x) => ({ sample_id: x.sample_id, tags: J(x.t, []), ...(x.area ? { area: x.area } : {}) }));
  function mapStatsFor(runId, map, view, reviews) {
    if (!map) return null;
    const js = withTally(runId, all('SELECT id, criterion_key, sample_id, state, verdict FROM judgments WHERE run_id=?', runId));
    const orgId = (get('SELECT org_id FROM runs WHERE id=?', runId) || {}).org_id;
    const crits = withCurName(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', runId).map((x) => ({ key: x.criterion_key, ...pickCrit(J(x.body, {})) })), orgId);
    return E.computeMapStats(map, runTags(runId), js, reviews || reviewsMap(runId), view, crits);
  }
  const mapCache = new Map();   // 실행 기록 목록용 요약(끝난 실행은 그대로 남는다)
  function mapSummary(r, map) {
    if (!map || MV.isMulti(J(get('SELECT snapshot FROM runs WHERE id=?', r.id).snapshot, {}))) return null;
    const sig = JSON.stringify([r.status, r.counts, get('SELECT COUNT(*) n FROM reviews WHERE run_id=?', r.id).n, E.hashOf(map)]);
    const c = mapCache.get(r.id); if (c && c.sig === sig) return c.v;
    const ms = mapStatsFor(r.id, map, 'auto');
    const v = ms && { split_tag: ms.split_tag, outside: ms.outside.samples, areas: ms.areas.filter((x) => x.stat.samples).map((x) => ({ code: x.code, name: x.name, samples: x.stat.samples, pass: x.stat.pass, fail: x.stat.fail, other: x.stat.samples - x.stat.pass - x.stat.fail, pass_rate: x.stat.pass_rate })) };
    if (mapCache.size > 2000) mapCache.clear();
    mapCache.set(r.id, { sig, v }); return v;
  }
  // 멈춘 실행은 바뀌지 않으므로 목록(3초마다 갱신)에서 다시 세지 않는다
  const jpCache = new Map();
  function listProgress(r, snap) {
    if (JP.LIVE.includes(r.status)) return JP.judgeProgress(store, r, snap, runner.judgeLive(r.id));
    const sig = `${r.status}|${r.updated_at}`, hit = jpCache.get(r.id); if (hit && hit.sig === sig) return hit.v;
    const v = JP.judgeProgress(store, r, snap); if (jpCache.size > 1000) jpCache.clear(); jpCache.set(r.id, { sig, v }); return v;
  }
  const LISTP = [...JP.LIVE, 'paused', 'stopped'];   // 실행 카드의 진행 막대는 안 끝난 실행만(끝난 실행은 판정 수만)
  function list(email, sid) {
    const a = svc.access(email, sid);
    const em = svc.evalMapOf(a.org_id), used = MV.usedOfOrg(store, a.org_id);
    return all('SELECT * FROM runs WHERE org_id=? ORDER BY created_at DESC LIMIT 300', a.org_id).map(store.rowRun).map((r) => { const snap = J(get('SELECT snapshot FROM runs WHERE id=?', r.id).snapshot, {}), ag = snap.historical && snap.historical.aggregate;
      const ms = MV.isMulti(snap) ? multiSummary(r, snap, em.map) : null;
      return { ...(ms ? noVerdict(r) : r), ...(ms ? { multi: ms } : {}), ...(LISTP.includes(r.status) ? { judge_progress: listProgress(r, snap) } : {}), ...((x) => (x.judge_add ? { judge_add: AJ.progress(store, x, snap, runner.addLive(r.id)) } : {}))(get('SELECT id, judge_add FROM runs WHERE id=?', r.id)), judge_models: r.mode === 'historical' ? [] : MV.judgeInfo(snap, r.settings, used.get(r.id) || []).map((x) => ({ ...x, text: MV.infoText(x) })), target_name: (snap.target || {}).name, map_summary: mapSummary(r, em.map), aggregate_total: ag ? { title: ag.title, categories: ag.categories, total: ag.total } : null }; });
  }
  // ---------- 다중 채점: 최종 판정 확정 집계(2026-11-24) ----------
  // (2026-12-08부터 새로 쌓지 않음 — 다중 채점은 아래 multiReport) 판정 행(judgments.verdict)은 실행 때 정한 규칙의 최종 판정 그대로 둔다. 규칙을 바꿔 [이 규칙으로 확정]하면 final_tallies에 새 기록을 쌓고,
  // 읽을 때 마지막 확정 기록의 최종 판정을 쓴다(이전 기록은 지우지 않음). 모델별 표가 없는 판정(지난 실행·규칙 기준)은 그대로.
  function tallyOf(runId) { const t = get('SELECT * FROM final_tallies WHERE run_id=? ORDER BY seq DESC LIMIT 1', runId); return t ? { ...t, rule: J(t.rule, {}), verdicts: J(t.verdicts, {}), summary: J(t.summary, {}) } : null; }
  // key: 다중 채점 실행에서 볼 집계 방식('any_fail'·'majority'·'unanimous'·'model:<id>'). 없으면 모델별 판정이 있는 판정은 'multi'(단일 판정 없음)
  function withTally(runId, js, key, mc = MV.load(store, runId)) {
    if (mc) return MV.project(mc, js, key && MV.validKey(mc, key) ? key : 'multi');
    const t = tallyOf(runId); if (!t) return js;
    // 확정 집계 뒤에 다시 채점한 판정(이어서 실행·채점 오류 다시 채점, 2026-11-26)은 새 판정을 쓴다
    const newer = new Set(all('SELECT id FROM judgments WHERE run_id=? AND created_at>?', runId, t.at).map((x) => x.id));
    return js.map((j) => (j.state === 'done' && t.verdicts[j.id] && !newer.has(j.id) && t.verdicts[j.id] !== j.verdict ? { ...j, verdict: t.verdicts[j.id], run_verdict: j.verdict } : j));
  }
  const nJudges = (snap) => (Array.isArray(snap.judges) && snap.judges.length ? snap.judges.length : 1);
  // 규칙을 바꿔 확정하던 기능은 집계 방식별 표로 대체(2026-12-08 지시). 남은 집계 기록(final_tallies)은 지우지 않고 보여 주기만 한다
  function retally(email, sid, runId) {
    const a = svc.access(email, sid, 'run');
    if (!get('SELECT 1 FROM runs WHERE id=? AND org_id=?', runId, a.org_id)) throw NF();
    throw bad("규칙을 바꿔 확정하는 기능은 없음 — 실행 결과의 '집계 방식별 결과'에서 모든 집계 방식을 나란히 확인");
  }
  // ---------- 다중 채점: 집계 방식별 결과(2026-12-08) ----------
  const noVerdict = (r) => { const { verdicts, ...counts } = r.counts || {}; return { ...r, counts }; };   // 다중 채점 실행에는 단일 판정 수가 없다(저장된 counts는 그대로)
  const slim = (s) => ({ judged: s.judged, fail: s.fail, pass: s.pass, review: s.review_required, none: s.not_evaluable + s.error, error: s.error, tie: s.tie || 0, not_run: s.not_run, pending: s.pending, denominator: s.fail + s.pass, fail_rate: s.fail + s.pass ? s.fail / (s.fail + s.pass) : null });
  const needLeft = (mc, j, rv) => { const x = j.state === 'done' && mc.by.get(j.id);
    if (!x) { const v = E.effectiveVerdict(j, rv, 'reviewed'); return v !== 'pass' && v !== 'fail'; }
    if (rv && rv.action === 'hold') return true;
    return x.need && !(rv && ((rv.action === 'correct' && rv.verdict) || rv.action === 'confirm')); };
  const jsOf = (runId) => all('SELECT id, sample_id, rep, criterion_key, state, verdict FROM judgments WHERE run_id=?', runId);
  const critsOf = (runId, orgId) => withCurName(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', runId).map((x) => ({ key: x.criterion_key, ...pickCrit(J(x.body, {})) })), orgId);
  const multiCache = new Map();
  function multiSummary(r, snap, map) {
    const mc = MV.load(store, r.id, snap), sig = JSON.stringify([r.status, r.counts, get('SELECT COUNT(*) n FROM reviews WHERE run_id=?', r.id).n, get('SELECT COUNT(*) n FROM judge_votes WHERE run_id=?', r.id).n, map && E.hashOf(map)]);
    const hit = multiCache.get(r.id); if (hit && hit.sig === sig) return hit.v;
    const js = jsOf(r.id), rv = reviewsMap(r.id), crits = critsOf(r.id, r.org_id), tags = runTags(r.id), methods = {}, areas = new Map();
    for (const k of MV.METHODS) {
      const p = MV.project(mc, js, k); methods[k] = slim(E.computeStats(p, rv, 'auto').total);
      const ms = map && E.computeMapStats(map, tags, p, rv, 'auto', crits);
      if (ms) for (const x of ms.areas) if (x.stat.samples) { if (!areas.has(x.code)) areas.set(x.code, { code: x.code, name: x.name, judged: x.stat.samples, fail: {} }); areas.get(x.code).fail[k] = x.stat.fail; }
    }
    const v = { n: mc.n, methods, areas: [...areas.values()], need_left: js.filter((j) => j.state === 'done' && needLeft(mc, j, rv.get(j.id))).length };
    if (multiCache.size > 2000) multiCache.clear(); multiCache.set(r.id, { sig, v }); return v;
  }
  // 집계 방식별 표(전체·평가영역별·평가기준별) · 채점 모델 비교 · 갈린 판정. view 'reviewed'면 세 집계 방식에 사람 판정을 반영(모델별 줄은 언제나 모델 판정 그대로)
  function multiReport(email, sid, runId, view = 'auto') {
    const a = svc.access(email, sid);
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const snap = J(r.snapshot, {}), mc = MV.load(store, r.id, snap); if (!mc) throw bad('채점 모델 1개인 실행 — 집계 방식별 결과 없음');
    const vw = view === 'reviewed' ? 'reviewed' : 'auto', js = jsOf(r.id), rv = reviewsMap(r.id), crits = critsOf(r.id, a.org_id), tags = runTags(r.id), map = svc.evalMapOf(a.org_id).map;
    const info = MV.judgeInfo(snap, J(r.settings, {}), MV.usedOf(store, r.id)), keys = MV.keysOf(mc);
    const per = keys.map((k) => { const p = MV.project(mc, js, k), w = k.startsWith('model:') ? 'auto' : vw; return { key: k, stats: E.computeStats(p, rv, w), map: map && E.computeMapStats(map, tags, p, rv, w, crits) }; });
    const pick = (f) => Object.fromEntries(per.map((x) => [x.key, slim(f(x))])), m0 = per[0].map;
    const idx = map && E.mapIndex(map), cA = map ? E.critAreaIndex(idx, crits) : new Map(), sA = new Map(map ? tags.map((s) => [s.sample_id, E.placeSampleS(idx, s).area]) : []), areaOf = (j) => cA.get(j.criterion_key) || sA.get(j.sample_id) || '';
    const at = (x, code) => x.map.areas.find((y) => y.code === code);
    const splits = js.filter((j) => j.state === 'done' && (mc.by.get(j.id) || {}).split).map((j) => { const x = mc.by.get(j.id), w = rv.get(j.id); return { judgment_id: j.id, sample_id: j.sample_id, rep: j.rep, criterion_key: j.criterion_key, area: areaOf(j), pattern: x.pattern, models: x.models, methods: x.methods, ...(w ? { review: { action: w.action, verdict: w.verdict } } : {}) }; }).sort((x, y) => x.sample_id.localeCompare(y.sample_id, 'en', { numeric: true }) || x.criterion_key.localeCompare(y.criterion_key));
    const patterns = {}; for (const s of splits) patterns[s.pattern] = (patterns[s.pattern] || 0) + 1;
    return { view: vw, n: mc.n, judges: info.map((x) => ({ ...x, text: MV.infoText(x) })), defs: MV.DEFS,
      rows: keys.map((k) => ({ key: k, kind: k.startsWith('model:') ? 'model' : 'method', label: MV.labelOf(k, mc.judges), ...(k.startsWith('model:') ? { no: mc.judges.findIndex((x) => `model:${x.id}` === k) + 1 } : {}) })),
      total: pick((x) => x.stats.total), judgments: js.length, by_models: js.filter((j) => j.state === 'done' && mc.by.has(j.id)).length, fixed: js.filter((j) => j.state === 'done' && !mc.by.has(j.id)).length,
      items: m0 ? pick((x) => x.map.total) : null,
      majors: m0 ? m0.majors.filter((x) => x.stat.samples).map((x) => ({ name: x.name, areas: x.areas, stats: pick((y) => y.map.majors.find((z) => z.name === x.name).stat) })) : [],
      areas: m0 ? m0.areas.filter((x) => x.stat.samples).map((x) => ({ code: x.code, name: x.name, major: x.major || '', judgments: x.stat.samples, stats: pick((y) => at(y, x.code).stat) })) : [],
      outside: m0 && m0.outside.samples ? { judgments: m0.outside.samples, stats: pick((x) => x.map.outside) } : null,
      criteria: crits.map((c) => ({ key: c.key, name: c.name, method: c.method, judgments: (per[0].stats.per_criterion[c.key] || {}).planned || 0, stats: pick((x) => x.stats.per_criterion[c.key] || { judged: 0, fail: 0, pass: 0, review_required: 0, not_evaluable: 0, error: 0, not_run: 0, pending: 0 }) })),
      compare: MV.compareModels(store, r.id, mc, js, areaOf, info), none_kinds: MV.NONE_KIND, splits, patterns,
      need: { total: js.filter((j) => j.state === 'done' && (mc.by.has(j.id) ? mc.by.get(j.id).need : !['pass', 'fail'].includes(j.verdict))).length, left: js.filter((j) => j.state === 'done' && needLeft(mc, j, rv.get(j.id))).length } };
  }
  // ---------- 이어서 실행 · 채점 오류만 다시 채점(2026-11-26 지시 2·3) ----------
  //   kind 'resume': 중지·일시정지·실패·완료(오류 있음) 실행을 같은 실행 ID로 — 보내지 않은 시도는 호출부터, 응답은 있는데 판정이 없는 것은 채점만.
  //                  이미 나온 판정·저장된 응답은 다시 부르지 않는다. rejudge_errors = true면 채점 오류로 기권한 표도 다시 받는다(아래 rejudge와 같이).
  //   kind 'rejudge': 끝났거나 멈춘 실행에서 채점 오류(429·시간 초과·형식 오류)로 기권한 모델의 표만 다시 받고(정상 표는 그대로) 최종 판정을 다시 합산.
  //                  기본은 최종 판정이 판정 불가·평가 오류인 것만, include_decided = true면 판정이 난 것의 기권 표도.
  //   바꿀 수 있는 것: judge_keys {모델 id: 공급자 키 id}(같은 모델을 다른 키로), judge_concurrency, target_concurrency, limits(이번에 이어서 쓸 상한), on_judge_quota, scope(범위).
  //   평가기준 버전·최종 판정 규칙·채점 지침·대상·문항은 원 실행 그대로(스냅샷). 이어서 돌린 이력은 settings.resumes와 이벤트 'resumed'에.
  //   confirm이 없으면 미리 보기만(아무것도 바꾸지 않음).
  const REOPEN_OK = { resume: ['stopped', 'paused', 'failed', 'completed_with_errors'], rejudge: ['completed', 'completed_with_errors', 'stopped', 'paused', 'failed'] };
  const JUDGE_ERR_SQL = "(reason LIKE '채점 오류%' OR reason LIKE '채점 응답 형식 오류%')";
  function reopen(email, sid, runId, body = {}, kind = 'resume') {
    const a = svc.access(email, sid, 'run');
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const errors = [], warnings = [];
    const E_ = (where, message) => errors.push({ where, message });
    const org = store.rowOrg(get('SELECT * FROM orgs WHERE id=?', a.org_id));
    if (org.settings.suspended) E_('service', `운영자의 이 서비스 실행 일시 정지(사유: ${org.settings.suspended.reason || '-'})`);
    if (r.mode === 'historical') throw bad('과거 결과(가져온 실행)는 이어서 실행 불가');
    if (runner.isLive(r.id) || ['queued', 'running', 'stopping'].includes(r.status)) throw bad('실행 중인 실행 — 종료·정지 후 가능');
    if (r.final && MV.isMulti(J(r.snapshot, {}))) throw bad('모델별 판정 기록이 확정된 실행 — 서비스 관리자의 확정 해제 후 가능');
    if (r.judge_add) throw bad('채점 모델 추가가 진행 중이거나 멈춰 있는 실행 — 끝내거나 취소한 뒤 가능');
    if (!REOPEN_OK[kind].includes(r.status)) E_('status', kind === 'resume' ? `${r.status === 'completed' ? '완료된' : '이'} 실행은 남은 작업 없음(중지·일시정지·실패·완료(오류 있음)만)` : '종료·정지된 실행만');
    const snap = J(r.snapshot, {}), st = J(r.settings, {}), counts = J(r.counts, {});
    const target = snap.target || {}, tcfg = target.config || {};
    const rejudge = kind === 'rejudge' || !!body.rejudge_errors;
    // 범위(지시 4): 이 실행의 문항 중에서
    let sc = null; try { sc = scopeOf(a.org_id, body.scope); } catch (e) { E_('scope', e.message); }
    const rs = all('SELECT sample_id, body FROM run_samples WHERE run_id=?', r.id).map((x) => J(x.body, {}));
    const inScope = sc ? new Map(applyScope(rs, sc).map((s) => [s.id, new Set(s.checks.map((c) => `${c.criterion_id}@${c.criterion_version}`))])) : null;
    const okS = (sid_, key) => !inScope || (inScope.has(sid_) && (!key || inScope.get(sid_).has(key)));
    // 다시 보낼 시도: 보내지 않은 것(not_started). retry_target_failures면 대상 오류·결과 불명도(부작용 없는 대상이거나 멱등 키가 있을 때만)
    const resendOk = target.kind === 'demo' || (tcfg.side_effects || 'none') === 'none' || !!tcfg.idempotency_header;
    if (body.retry_target_failures && !resendOk) E_('retry_target_failures', '실제 업무 데이터 변경 가능 대상으로 표시됨 — 대상 오류·결과 불명 시도 재전송 안 함');
    const reStates = kind === 'resume' ? ['not_started', ...(body.retry_target_failures && resendOk ? ['error', 'unknown'] : [])] : [];
    const attsAll = all('SELECT id, sample_id, rep, seq, conv, state FROM attempts WHERE run_id=?', r.id);
    let reAtt = attsAll.filter((x) => reStates.includes(x.state) && okS(x.sample_id));
    // 이어지는 대화: 앞 턴이 실패한 채로 남으면 뒤 턴은 보낼 수 없으니 다시 열지 않는다
    { const reIds = new Set(reAtt.map((x) => x.id));
      const blocked = (x) => x.conv && attsAll.some((p) => p.sample_id === x.sample_id && p.rep === x.rep && (p.seq || 1) < (x.seq || 1) && p.state !== 'responded' && !reIds.has(p.id));
      const nb = reAtt.filter(blocked).length; if (nb) { reAtt = reAtt.filter((x) => !blocked(x)); warnings.push({ where: 'attempts', message: `대화(멀티턴) 문항의 뒤 턴 ${nb}건은 앞 턴 실패로 재전송 안 함` }); } }
    const reAttIds = new Set(reAtt.map((x) => x.id));
    // 일시정지 때 대기로 남은 시도(대상 호출도 멈춘 경우): 범위 안은 그대로 보내고, 범위 밖은 이번에 보내지 않음(미실행으로 — 다음에 이어서 할 수 있음)
    const pendAtt = attsAll.filter((x) => x.state === 'pending');
    const pendIn = pendAtt.filter((x) => okS(x.sample_id)), pendOut = pendAtt.filter((x) => !okS(x.sample_id));
    const toSend = reAtt.length + pendIn.length;
    const attState = new Map(attsAll.map((x) => [x.id, reAttIds.has(x.id) ? 'pending' : x.state]));
    const js = all('SELECT id, attempt_id, sample_id, criterion_key, criterion_id, state, verdict, reason, bundle FROM judgments WHERE run_id=?', r.id);
    // 이어서 채점할 판정: 미실행·대기 중 응답이 있거나(다시 보낼 시도 포함) 묶음 판정
    const reJ = kind === 'resume' ? js.filter((j) => ['not_run', 'pending', 'judging'].includes(j.state) && okS(j.sample_id, j.criterion_key) && (j.bundle || ['responded', 'pending'].includes(attState.get(j.attempt_id)))) : [];
    // 채점 오류로 기권한 표가 있는 판정(지금 유효한 표 기준)
    const errVotes = new Map(all("SELECT judgment_id, COUNT(*) n FROM judge_votes_cur WHERE run_id=? AND model_verdict='error' GROUP BY judgment_id", r.id).map((x) => [x.judgment_id, x.n]));
    const mcR = MV.load(store, r.id, snap);
    const errJ = rejudge ? js.filter((j) => j.state === 'done' && okS(j.sample_id, j.criterion_key) && (
      (errVotes.has(j.id) && (body.include_decided || ['not_evaluable', 'error'].includes(undecided(mcR, j)))) ||
      (!errVotes.has(j.id) && j.verdict === 'error' && /^(채점 오류|채점 응답 형식 오류)/.test(j.reason || '')))) : [];
    const attLeft = attsAll.filter((x) => ['error', 'unknown'].includes(x.state) && !reAttIds.has(x.id)).length;
    if (kind === 'resume' && attLeft && !body.retry_target_failures) warnings.push({ where: 'attempts', message: `대상 오류·결과 불명 시도 ${attLeft}건은 재전송 안 함(그 판정 유지) — 재전송은 [대상 오류·결과 불명 시도도 재전송] 선택` });
    // 채점 모델·공급자 키(바꾼 키는 같은 연결 종류만)
    const ov = { ...(st.judge_keys || {}) };
    const judges0 = (Array.isArray(snap.judges) && snap.judges.length ? snap.judges : snap.judge ? [snap.judge] : []);
    const kfOf = (k) => Object.fromEntries(store.KEY_FIELDS.filter((f) => k[f]).map((f) => [f, k[f]]));
    const reqKeys = E.isObj(body.judge_keys) ? body.judge_keys : {};
    for (const [jid, kid] of Object.entries(reqKeys)) {
      const jg = judges0.find((x) => x.id === jid); if (!jg) { E_('judge_keys', `채점 모델 ${jid}은(는) 이 실행에 없음`); continue; }
      if (!kid || kid === (jg.key_id || '')) { if (!kid || (ov[jid] && kid === jg.key_id)) delete ov[jid]; continue; }   // 원래 키로 되돌림
      if (jg.demo) { E_('judge_keys', `모의 채점 모델 '${jg.name}'은(는) 키 변경 불가`); continue; }
      const k = svc.keyFor(a.org_id, kid); if (!k) { E_('judge_keys', `공급자 키 ${kid}이(가) 없음`); continue; }
      if (k.provider !== jg.provider) { E_('judge_keys', `'${jg.name}'의 연결 종류(${jg.provider})와 키 '${k.name}'의 연결 종류(${k.provider})가 다름 — 같은 종류의 키만`); continue; }
      if (!k.secrets_set.includes('api_key')) { E_('judge_keys', `공급자 키 '${k.name}'에 API 키 값이 없음`); continue; }
      const label = String(jg.name || '').split(' · ')[0];
      ov[jid] = { key_id: k.id, key_name: k.name, key_concurrency: k.concurrency || 2, config: kfOf(k), name: `${label} · ${k.name}`, from_key: jg.key_id || null };
    }
    const judges = judges0.map((jg) => (ov[jg.id] ? { ...jg, name: ov[jg.id].name, key_id: ov[jg.id].key_id, key_name: ov[jg.id].key_name, secret_owner: ov[jg.id].key_id } : jg));
    for (const jg of judges) if (!jg.demo && !store.secrets.names(jg.secret_owner || jg.key_id || jg.id).includes('api_key')) E_('judge_keys', `채점 모델 '${jg.name}'의 API 키가 없음`);
    // 채점 호출 예상(최대): LLM 판정 × 모델 수 − 이미 받은 유효 표 / 다시 받을 기권 표 수
    const crits = new Map(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', r.id).map((x) => [x.criterion_key, J(x.body, {})]));
    const M = Math.max(1, judges.length), isLlm = (j) => { const c = crits.get(j.criterion_key); return c && c.method !== 'rule'; };
    const validV = new Map(all("SELECT judgment_id, COUNT(*) n FROM judge_votes_cur WHERE run_id=? AND model_verdict IS NOT NULL AND model_verdict<>'error' AND COALESCE(part,'')='' GROUP BY judgment_id", r.id).map((x) => [x.judgment_id, x.n]));
    const callsResume = reJ.filter(isLlm).reduce((n, j) => n + Math.max(0, M - (validV.get(j.id) || 0)), 0);
    const callsRejudge = errJ.reduce((n, j) => n + (errVotes.get(j.id) || 1), 0);
    const judgeCalls = callsResume + callsRejudge;
    if ((judgeCalls || reJ.some(isLlm)) && !judges.length) E_('judge_ids', '채점 모델이 없는 실행');
    // 동시 호출·상한(이번에 이어서 쓸 양)
    const tc0 = st.target_concurrency || 2, jc0 = st.judge_concurrency || 4;
    const maxTc = Math.max(1, Math.min(16, org.settings.max_target_concurrency || 4));
    const tc = body.target_concurrency ? Math.max(1, Math.min(maxTc, Number(body.target_concurrency) || tc0)) : tc0;
    const jc = body.judge_concurrency ? Math.max(1, Math.min(16, Number(body.judge_concurrency) || jc0)) : jc0;
    const lim = E.isObj(body.limits) ? body.limits : {};
    const limits = { max_target_calls: posOr(lim.max_target_calls, Math.max(10, toSend * 3)), max_judge_calls: posOr(lim.max_judge_calls, Math.max(10, judgeCalls * 3)), max_duration_s: posOr(lim.max_duration_s, (st.limits && st.limits.max_duration_s) || 7200) };
    const isDemo = !!target.demo, month = new Date().toISOString().slice(0, 7);
    const used = get('SELECT * FROM usage WHERE org_id=? AND month=?', a.org_id, month) || {}, ml = org.settings.monthly_limits || {};
    const realJ = judges.filter((x) => !x.demo).length ? judgeCalls : 0;
    if (!isDemo && ml.target_calls && toSend && (used.target_calls || 0) + toSend > ml.target_calls) E_('limits', `서비스 월 대상 호출 한도 ${ml.target_calls}회 초과(이번 달 ${used.target_calls || 0}회 사용, 이어서 ${toSend}회)`);
    if (!isDemo && ml.judge_calls && realJ && (used.judge_calls || 0) + realJ > ml.judge_calls) E_('limits', `서비스 월 채점 호출 한도 ${ml.judge_calls}회 초과(이번 달 ${used.judge_calls || 0}회 사용, 예정 최대 ${realJ}회)`);
    if (!toSend && !reJ.length && !errJ.length) E_('nothing', kind === 'resume' ? '이어서 실행 대상 없음(미전송 시도·판정 없는 응답 없음)' : '채점 오류로 기권한 표가 있는 판정이 없음');
    const byState = [...reAtt, ...pendIn].reduce((m, x) => ((m[x.state] = (m[x.state] || 0) + 1), m), {});
    const quota = quotaCfg(body.on_judge_quota || st.on_judge_quota || {});
    const keys = svc.listKeys(email, a.org_id).map((k) => ({ id: k.id, name: k.name, provider: k.provider, ok: (k.secrets_set || []).includes('api_key'), status: k.status }));
    const out = { ok: !errors.length, errors, warnings, kind, run: { id: r.id, name: r.name, status: r.status, mode: r.mode },
      planned: { target_calls: toSend, attempts_by_state: byState, judgments: reJ.length, judgments_bundle: reJ.filter((j) => j.bundle).length, rejudge: errJ.length, rejudge_votes: callsRejudge, judge_calls: judgeCalls, models: M, samples: new Set([...reAtt, ...reJ, ...errJ].map((x) => x.sample_id)).size },
      judges: judges.map((jg) => ({ id: jg.id, name: jg.name, provider: jg.provider, key_id: jg.key_id || null, key_name: jg.key_name || null, original_key_id: (judges0.find((x) => x.id === jg.id) || {}).key_id || null, demo: !!jg.demo })),
      keys, settings: { target_concurrency: tc, judge_concurrency: jc, limits, on_judge_quota: quota }, scope: sc ? { ...scopeSave(sc), samples: inScope.size } : null,
      unchanged: '평가기준 버전·채점 지침·대상·문항은 원 실행 그대로', resumes: st.resumes || [] };
    if (!body.confirm) return out;
    if (!out.ok) throw bad('이어서 실행 불가', { errors, warnings });
    const at = now(), n = (st.resumes || []).length + 1;
    const entry = { n, kind: rejudge && kind === 'resume' ? 'resume+rejudge' : kind, at, by: email, from_status: r.status, prev_stop: J(r.stop, null), prev_pause: J(r.pause, null),
      reopened: { attempts: toSend, attempts_by_state: byState, judgments: reJ.length, rejudge: errJ.length }, counts_before: { judged: counts.judged, not_run: counts.not_run, verdicts: counts.verdicts, judge_calls: counts.judge_calls, target_calls: counts.target_calls },
      changes: { judge_keys: Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, { key_id: v.key_id, key_name: v.key_name, from_key: v.from_key }])), target_concurrency: tc !== tc0 ? { from: tc0, to: tc } : undefined, judge_concurrency: jc !== jc0 ? { from: jc0, to: jc } : undefined, limits },
      ...(sc ? { scope: scopeSave(sc) } : {}) };
    tx(() => {
      for (const j of errJ) {
        const full = get('SELECT * FROM judgments WHERE id=?', j.id);
        exec('INSERT INTO judgment_history VALUES (?,?,?,?,?,?)', j.id, r.id, at, email, `${kind === 'rejudge' ? '채점 오류 다시 채점' : '이어서 실행 — 채점 오류 다시 채점'} #${n}`, S(full));
        exec("UPDATE judgments SET state='pending', verdict=NULL, reason=NULL WHERE id=?", j.id);
      }
      for (const j of reJ) exec("UPDATE judgments SET state='pending', reason=NULL WHERE id=?", j.id);
      // 시스템 오류로 멈춘 실행의 '보내는 중' 시도는 결과 불명(다시 보내지 않음 — 서버 재시작 복구와 같은 규칙)
      exec("UPDATE attempts SET state='unknown', ended_at=?, note='요청 전송 후 기록 끊김 — 결과 불명(자동 재전송 안 함)' WHERE run_id=? AND state='sending'", at, r.id);
      for (const x of pendOut) { exec("UPDATE attempts SET state='not_started', note='범위 밖 — 이번 실행 미전송' WHERE id=?", x.id); exec("UPDATE judgments SET state='not_run', reason='범위 밖 — 이번에 채점하지 않음' WHERE attempt_id=? AND state IN ('pending','judging')", x.id); }
      if (inScope) for (const j of js) if (['pending', 'judging'].includes(j.state) && !okS(j.sample_id, j.criterion_key)) exec("UPDATE judgments SET state='not_run', reason='범위 밖 — 이번에 채점하지 않음' WHERE id=?", j.id);
      for (const x of reAtt) exec("UPDATE attempts SET state='pending', note=?, lease=NULL WHERE id=?", `이어서 실행 #${n} — ${x.state === 'not_started' ? '미전송 시도' : x.state === 'error' ? '대상 오류 후 재전송' : '결과 불명 후 재전송'}`, x.id);
      const ns = { ...st, target_concurrency: tc, judge_concurrency: jc, limits, judge_keys: ov, on_judge_quota: quota, resume_base: { judge_calls: counts.judge_calls || 0, target_calls: counts.target_calls || 0 }, resumed_at: at,
        session: { kind, prev_status: r.status, n, at }, resumes: [...(st.resumes || []), entry] };
      exec("UPDATE runs SET status='queued', stage=?, stage_since=?, stage_note=NULL, stop=NULL, pause=NULL, ended_at=NULL, settings=?, updated_at=? WHERE id=?", '작업자 배정 대기', at, S(ns), at, r.id);
      store.event(r.id, 'resumed', entry);
    });
    store.audit(a.org_id, email, kind === 'rejudge' ? 'run.rejudge_errors' : 'run.resume', r.name, entry.reopened);
    runner.refreshCounts(r.id);
    runner.pumpQueue();
    onGraph();
    return { ...out, confirmed: true, n, run: store.rowRun(get('SELECT * FROM runs WHERE id=?', r.id)) };
  }
  const resume = (email, sid, runId, body) => reopen(email, sid, runId, body, 'resume');
  const rejudgeErrors = (email, sid, runId, body) => reopen(email, sid, runId, body, 'rejudge');
  // 모델별 실패율 · 모델 간 일치율(모든 유효 표가 같은 판정의 비율) — 보조 통계
  function councilStats(runId) {
    const votes = all('SELECT judgment_id, part, judge_id, judge_name, vote, model, call_info FROM judge_votes_cur WHERE run_id=?', runId);
    if (!votes.length) return null;
    const per = new Map(), groups = new Map();
    for (const v of votes) {
      const p = per.get(v.judge_id) || { id: v.judge_id, name: v.judge_name, votes: 0, fail: 0, pass: 0, review: 0, abstain: 0 };
      p.votes++; p[v.vote] = (p[v.vote] || 0) + 1; per.set(v.judge_id, p);
      if (v.call_info) {   // 공식 API 세 곳(2026-12-08): 거절·출력 상한·본문 없음 건수와 요청과 다른 실제 모델
        const ci = J(v.call_info, {}), o = p.official || (p.official = { refusal: 0, max_output: 0, empty: 0, stopped: 0, error: 0, mismatch: {}, requested: ci.requested_model });
        if (ci.abstain) o[ci.abstain.kind]++; if (ci.error) o.error++;
        if (ci.model_mismatch) o.mismatch[ci.model] = (o.mismatch[ci.model] || 0) + 1;
      }
      const g = `${v.judgment_id}\u0000${v.part || ''}`; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(v.vote);
    }
    let multi = 0, agree = 0;
    for (const vs of groups.values()) { const valid = vs.filter((x) => x !== 'abstain'); if (valid.length < 2) continue; multi++; if (valid.every((x) => x === valid[0])) agree++; }
    return { models: [...per.values()].map((p) => ({ ...p, valid: p.fail + p.pass + p.review, fail_rate: p.fail + p.pass + p.review ? p.fail / (p.fail + p.pass + p.review) : null })),
      agreement: { judged: multi, agree, rate: multi ? agree / multi : null } };
  }
  // 판정별 표 집계(목록·상세용) — { judgment_id: { fail, pass, review, abstain, n } } (부분 판정은 합산)
  function voteCounts(runId) {
    const m = new Map();
    for (const v of all('SELECT judgment_id, vote FROM judge_votes_cur WHERE run_id=?', runId)) { const c = m.get(v.judgment_id) || { fail: 0, pass: 0, review: 0, abstain: 0, n: 0 }; c[v.vote]++; c.n++; m.set(v.judgment_id, c); }
    return m;
  }
  // 실행이 실제로 쓴 채점 지침 본문(2026-11-24): 스냅샷에 있으면 그것, 없으면(지난 실행) 예전 고정 지침 1.0.0
  function runInstructions(email, sid, runId) {
    const a = svc.access(email, sid);
    const r = get('SELECT snapshot FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const snap = J(r.snapshot, {}), I = require('./instructions.js');
    if (snap.instructions) return snap.instructions;
    return { single: { name: '예전 고정 지침(일반 문항)', version: E.JUDGE_INSTRUCTION_VERSION, hash: E.JUDGE_INSTRUCTION_HASH, system: I.LEGACY[E.JUDGE_INSTRUCTION_VERSION], legacy: true },
      bundle: { name: '예전 고정 지침(다중 프롬프트 문항)', version: B.JUDGE_BUNDLE_VERSION, hash: B.JUDGE_BUNDLE_HASH, system: I.LEGACY[B.JUDGE_BUNDLE_VERSION], legacy: true } };
  }
  // 채점 모델을 추가하기 전에 '맞음'으로 확인한 판정은 그때의 통과·실패를 유지(2026-12-09)
  const keptOf = (runId) => Object.assign({}, ...J((get('SELECT judge_adds FROM runs WHERE id=?', runId) || {}).judge_adds, []).filter((x) => x.confirmed).map((x) => Object.fromEntries(Object.entries(x.confirmed).map(([k, v]) => [k, { v, at: x.done_at }]))));
  const keep = (w, kept) => (w.action === 'confirm' && kept[w.judgment_id] && w.at <= kept[w.judgment_id].at ? { ...w, kept: kept[w.judgment_id].v } : w);
  function reviewsMap(runId) {
    const m = new Map();
    const kept = keptOf(runId); for (const r of all('SELECT * FROM reviews WHERE run_id=? ORDER BY seq', runId)) m.set(r.judgment_id, keep(r, kept));
    return m;
  }
  // method(내보내기): 다중 채점 실행을 집계 방식 하나로 볼 때
  function detail(email, sid, runId, view = 'auto', method = null) {
    const a = svc.access(email, sid);
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const snap = J(r.snapshot, {}), mc = MV.load(store, r.id, snap);
    if (r.final && !mc) view = 'reviewed';   // 확정된 결과(2026-12-04)는 검토 반영 기준만(다중 채점의 확정은 모델별 판정 기록이라 둘 다 볼 수 있음)
    const attempts = all('SELECT id, state, ended_at, started_at FROM attempts WHERE run_id=?', r.id);
    const js = withTally(r.id, all('SELECT id, criterion_key, state, verdict, sample_id FROM judgments WHERE run_id=?', r.id), method);
    const reviews = reviewsMap(r.id), oneView = !mc || (method && MV.validKey(mc, method));
    const crits = withCurName(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', r.id).map((x) => ({ key: x.criterion_key, ...pickCrit(J(x.body, {})) })), a.org_id);
    const statsAuto = E.computeStats(js, reviews, 'auto'), statsRev = E.computeStats(js, reviews, 'reviewed');
    if (!oneView) for (const st of [statsAuto, statsRev]) for (const x of [st.total, ...Object.values(st.per_criterion)]) { x.pass_rate = null; x.denominator = 0; x.valid_ratio = null; }   // 다중 채점: 규칙으로 정해진 판정만으로 비율을 내지 않는다
    const em = svc.evalMapOf(a.org_id);
    const mapStats = em.map && oneView ? E.computeMapStats(em.map, runTags(r.id), js, reviews, view === 'reviewed' ? 'reviewed' : 'auto', crits) : null;
    if (mapStats) { mapStats.saved = em.saved; mapStats.standard = !!em.standard || (em.map.areas || []).some((x) => x.standard); mapStats.updated_at = em.updated_at; }
    const run = mc ? noVerdict(store.rowRun(r)) : store.rowRun(r);
    const prog = E.progress(run, attempts), jprog = JP.judgeProgress(store, store.rowRun(r), snap, runner.judgeLive(r.id), prog.eta);
    const stop = J(r.stop, null);
    return { run: { ...run, target: snap.target && { id: snap.target.id, name: snap.target.name, kind: snap.target.kind, version: snap.target.version, demo: snap.target.demo, service_version: snap.target.config && snap.target.config.service_version }, judge: snap.judge && { name: snap.judge.name, provider: snap.judge.provider, model: snap.judge.config && snap.judge.config.model, demo: snap.judge.demo, models: Array.isArray(snap.judges) && snap.judges.length ? snap.judges.length : 1 }, instruction: snap.instruction, instructions: snap.instructions ? Object.fromEntries(Object.entries(snap.instructions).map(([k, x]) => [k, { name: x.name, version: x.version }])) : null, scope: snap.scope, dataset: snap.dataset, stop, historical: snap.historical || null },
      progress: prog, judge_progress: jprog, elapsed_ms: (r.ended_at || now()) - (r.started_at || r.created_at), stage_wait_ms: r.stage_since ? now() - r.stage_since : 0,
      criteria: crits, map_stats: mapStats, stats: view === 'reviewed' ? statsRev : statsAuto, stats_auto: statsAuto, stats_reviewed: statsRev, reviews_count: reviews.size,
      // 다중 채점(2026-11-24): 고른 채점 모델·최종 판정 규칙(지난 실행은 모델 1개 · 하나라도 실패로 봄)·마지막 확정 집계·보조 통계
      ...(mc ? { multi: multiSummary(store.rowRun(r), snap, em.map) } : {}),
      judge_models: r.mode === 'historical' ? [] : MV.judgeInfo(snap, J(r.settings, {}), MV.usedOf(store, r.id)).map((x) => ({ ...x, text: MV.infoText(x) })),
      council: (() => { const t = tallyOf(r.id), js0 = snap.judges && snap.judges.length ? snap.judges : snap.judge ? [snap.judge] : []; const kind = t ? C.ruleOf(t.rule.kind) : C.ruleOf(snap.final_rule);
        return { judges: js0.map((x) => ({ id: x.id, name: x.name, provider: x.provider, model: (x.config || {}).model || (x.config || {}).deployment || '', ...(x.effective ? { effective: x.effective, status: x.model_rule.status, status_ko: x.model_rule.status_ko, shutdown: x.model_rule.shutdown } : {}) })), n: js0.length || 1, ...(mc ? { rule: method && oneView ? { kind: method, label: MV.labelOf(method, mc.judges) } : null, run_rule: snap.final_rule || null } : { run_rule: C.ruleOf(snap.final_rule), rule: { kind, label: C.RULES[kind].label } }),
          tally: t ? { seq: t.seq, by: t.by, at: t.at, summary: t.summary } : null, tallies: all('SELECT seq, rule, by, at, summary FROM final_tallies WHERE run_id=? ORDER BY seq', r.id).map((x) => ({ ...x, rule: J(x.rule, {}), summary: J(x.summary, {}) })),
          stats: councilStats(r.id), needs_human: mc ? js.filter((j) => j.state === 'done' && (mc.by.has(j.id) ? mc.by.get(j.id).need : !['pass', 'fail'].includes(j.verdict))).length : js.filter((j) => j.state === 'done' && ['review_required', 'not_evaluable'].includes(j.verdict)).length, human_decided: mc ? js.filter((j) => j.state === 'done' && (mc.by.has(j.id) ? mc.by.get(j.id).need : !['pass', 'fail'].includes(j.verdict)) && !needLeft(mc, j, reviews.get(j.id))).length : js.filter((j) => j.state === 'done' && ['review_required', 'not_evaluable'].includes(j.verdict) && reviews.get(j.id) && reviews.get(j.id).action === 'correct').length }; })(),
      // 이어서 실행·채점 오류 다시 채점(2026-11-26): 할 수 있는 것과 이력
      reopen: (() => { const st = J(r.settings, {}), c = J(r.counts, {}); const errJ = mc ? all("SELECT DISTINCT judgment_id id FROM judge_votes_cur WHERE run_id=? AND model_verdict='error'", r.id).filter((x) => mc.by.has(x.id) && ['not_evaluable', 'error'].includes(mc.by.get(x.id).methods.any_fail)).length : get("SELECT COUNT(DISTINCT judgment_id) n FROM judge_votes_cur v WHERE run_id=? AND model_verdict='error' AND EXISTS (SELECT 1 FROM judgments j WHERE j.id=v.judgment_id AND j.state='done' AND j.verdict IN ('not_evaluable','error'))", r.id).n
        + get("SELECT COUNT(*) n FROM judgments j WHERE run_id=? AND state='done' AND verdict='error' AND (reason LIKE '채점 오류%' OR reason LIKE '채점 응답 형식 오류%') AND NOT EXISTS (SELECT 1 FROM judge_votes v WHERE v.judgment_id=j.id)", r.id).n;
        return { not_started: c.not_started || 0, pending: get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state='pending'", r.id).n, not_run: c.not_run || 0, judgments_pending: get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='pending'", r.id).n, judge_error: errJ,
          can_resume: !r.judge_add && !(mc && r.final) && r.mode !== 'historical' && REOPEN_OK.resume.includes(r.status), can_rejudge: !r.judge_add && !(mc && r.final) && r.mode !== 'historical' && REOPEN_OK.rejudge.includes(r.status) && errJ > 0, resumes: st.resumes || [], scope: st.scope || null, on_judge_quota: st.on_judge_quota || { target: 'continue' } }; })(),
      judge_add: AJ.progress(store, r, snap, runner.addLive(r.id)), judge_add_blocked: addJ.blocked(r, snap),   // 채점 모델 추가(2026-12-09)
      final_check: finalCheck(r.id, js, reviews),
      events: all('SELECT seq, at, type, data FROM run_events WHERE run_id=? ORDER BY seq DESC LIMIT 30', r.id).map((e) => ({ ...e, data: J(e.data, {}) })) };
  }
  const pickCrit = (c) => ({ criterion_id: c.criterion_id || c.id, version: c.version, name: c.name, method: c.method, category: c.category, hash: c.hash });
  // 화면 이름: 실행 사본의 이름 대신 지금 그 기준(같은 ID·버전)의 이름을 보인다 — 이름은 표시용이라 나중에 바꿔도 지난 실행에 반영(2026-11-23 이름 정리 지시). 사본의 이름은 snapshot_name
  const curNames = (orgId) => new Map(all('SELECT criterion_id, version, body FROM criteria WHERE org_id=?', orgId).map((x) => [`${x.criterion_id}@${x.version}`, J(x.body, {}).name]));
  const withCurName = (cs, orgId) => { const m = curNames(orgId); return cs.map((c) => { const n = m.get(`${c.criterion_id}@${c.version}`); return n && n !== c.name ? { ...c, name: n, snapshot_name: c.name } : c; }); };
  function events(email, sid, runId, after = 0) {
    const a = svc.access(email, sid);
    if (!get('SELECT 1 FROM runs WHERE id=? AND org_id=?', runId, a.org_id)) throw NF();
    const items = all('SELECT seq, at, type, data FROM run_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 500', runId, Number(after) || 0).map((e) => ({ ...e, data: J(e.data, {}) }));
    return { items, cursor: items.length ? items[items.length - 1].seq : Number(after) || 0 };
  }
  // 결과(샘플 목록) — 필터·검색·페이지
  function results(email, sid, runId, q = {}) {
    const a = svc.access(email, sid);
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const mc = MV.load(store, r.id);
    const view = q.view === 'reviewed' || (r.final && !mc) ? 'reviewed' : 'auto';   // 확정된 결과는 언제나 검토 반영(통과·실패만)
    const reviews = reviewsMap(r.id);
    const js = withTally(r.id, all('SELECT id, sample_id, rep, criterion_key, state, verdict FROM judgments WHERE run_id=?', r.id));
    const vc = voteCounts(r.id), nJ = nJudges(J(r.snapshot, {}));
    const byS = new Map(); for (const j of js) { if (!byS.has(j.sample_id)) byS.set(j.sample_id, []); byS.get(j.sample_id).push(j); }
    const att = new Map(); for (const x of all('SELECT sample_id, state, error FROM attempts WHERE run_id=?', r.id)) { if (!att.has(x.sample_id)) att.set(x.sample_id, []); att.get(x.sample_id).push(x); }
    // 다중 채점: 평가기준마다 모델별 판정 요약, 문항마다 집계 방식별 결과(문항의 판정 중 하나라도 실패면 실패)
    const multiRow = (list) => { const eff = (k) => MV.project(mc, list, k).map((j) => E.effectiveVerdict(j, reviews.get(j.id), view)), crit = {};
      for (const j of list) { const y = j.state === 'done' && mc.by.get(j.id); (crit[j.criterion_key] ||= []).push(y ? { counts: y.counts, split: y.split, pattern: y.pattern, methods: y.methods } : { fixed: j.state === 'done' ? j.verdict : j.state }); }
      return { item: Object.fromEntries(MV.METHODS.map((k) => [k, E.sampleVerdict(eff(k))])), crit, split: list.some((j) => j.state === 'done' && (mc.by.get(j.id) || {}).split) }; };
    const raw = new Map(); if (mc) for (const j of js) { if (!raw.has(j.sample_id)) raw.set(j.sample_id, []); raw.get(j.sample_id).push(j); }
    let rows = all('SELECT sample_id, body FROM run_samples WHERE run_id=? ORDER BY sample_id', r.id).map((x) => {
      const s = J(x.body, {}), list = byS.get(x.sample_id) || [], sum = E.sampleSummary(list, reviews, view);
      const verdicts = {}, human = {};
      for (const j of list) { const v = E.effectiveVerdict(j, reviews.get(j.id), view); (verdicts[j.criterion_key] ||= []).push(v);
        const rv = reviews.get(j.id); if (rv && rv.action === 'correct' && rv.verdict) (human[j.criterion_key] ||= []).push(rv.verdict); else if (rv && rv.action === 'hold') (human[j.criterion_key] ||= []).push('hold'); }
      // 표 집계(모델 2개 이상일 때만 — 예: 실패 1/3) · 사람 검토 필요(자동 최종 판정이 보류·판정 불가, 2026-11-24)
      const tallies = {}; if (nJ > 1) for (const j of list) { const c = vc.get(j.id); if (c) (tallies[j.criterion_key] ||= []).push({ fail: c.fail, n: c.n }); }
      const hum = mc ? list.filter((j) => j.state === 'done' && (mc.by.has(j.id) ? mc.by.get(j.id).need : !['pass', 'fail'].includes(j.verdict))) : list.filter((j) => j.state === 'done' && ['review_required', 'not_evaluable'].includes(j.verdict));   // 최종 판정이 보류·판정 불가(모델 수와 무관)
      const humDone = mc ? hum.filter((j) => !needLeft(mc, j, reviews.get(j.id))) : hum.filter((j) => { const rv = reviews.get(j.id); return rv && rv.action === 'correct' && rv.verdict; });
      const ats = att.get(x.sample_id) || [];
      return { sample_id: x.sample_id, input_preview: previewOf(s.input), language: (s.metadata || {}).language || '', author: s.author || '', tags: (s.metadata || {}).tags || [], ...(s.area ? { area_field: s.area } : {}), ...sum, verdicts, human,
        target_error: ats.some((t) => t.state === 'error' || t.state === 'unknown'), reviewed: list.some((j) => reviews.has(j.id)), needs_review: list.some((j) => E.effectiveVerdict(j, reviews.get(j.id), view) === 'review_required'),
        ...(nJ > 1 ? { tallies } : {}), needs_human: hum.length, human_decided: humDone.length,
        // 결과 확정용(2026-12-04): 검토 반영 판정이 통과·실패가 아닌 판정 수(보류·판정 불가·평가 오류·미실행·검토 보류·진행 중) · 검토 반영 기준 실패 여부
        human_left: mc ? list.filter((j) => needLeft(mc, j, reviews.get(j.id))).length : list.filter((j) => { const v = E.effectiveVerdict(j, reviews.get(j.id), 'reviewed'); return v !== 'pass' && v !== 'fail'; }).length,
        fail_now: list.some((j) => E.effectiveVerdict(j, reviews.get(j.id), 'reviewed') === 'fail'), ...(mc ? { multi: multiRow(list) } : {}) };
    });
    const humanTotal = rows.filter((x) => x.needs_human).length, humanPending = rows.filter((x) => x.needs_human > x.human_decided).length;
    if (q.status) rows = rows.filter((x) => (q.status === 'needs_human' ? x.needs_human > 0 : q.status === 'needs_human_pending' ? x.needs_human > x.human_decided : q.status === 'target_error' ? x.target_error : q.status === 'error' ? x.has_error : q.status === 'variation' ? x.variation : x.summary === q.status));
    // 다중 채점 거르기: 'split'(갈린 판정) · '<집계 방식>=<판정>'(예: majority=tie, model:<id>=fail)
    if (mc && q.verdict === 'split') rows = rows.filter((x) => Object.entries(x.multi.crit).some(([k, vs]) => (!q.criterion || k === q.criterion) && vs.some((y) => y.split)));
    else if (mc && String(q.verdict || '').includes('=')) { const [k, want] = String(q.verdict).split('='); const ok = MV.validKey(mc, k);
      rows = rows.filter((x) => ok && MV.project(mc, raw.get(x.sample_id) || [], k).some((j) => { if (q.criterion && j.criterion_key !== q.criterion) return false; const v = E.effectiveVerdict(j, reviews.get(j.id), k.startsWith('model:') ? 'auto' : view); return v === want || (want === 'not_evaluable' && v === 'error'); })); }
    else if (q.verdict === 'human') rows = rows.filter((x) => x.human_left > 0 && (!q.criterion || x.verdicts[q.criterion]));   // 사람 판정 필요(2026-12-04): 보류·판정 불가·평가 오류·미실행·검토 보류를 하나로
    else if (q.verdict) rows = rows.filter((x) => Object.entries(x.verdicts).some(([k, vs]) => (!q.criterion || k === q.criterion) && vs.includes(q.verdict)));
    else if (q.criterion) rows = rows.filter((x) => x.verdicts[q.criterion]);
    if (q.language) rows = rows.filter((x) => x.language === q.language);
    let areaOptions = null;
    const em = svc.evalMapOf(a.org_id);
    if (em.map) {
      const idx = E.mapIndex(em.map);
      for (const x of rows) Object.assign(x, (({ area, type, split, area_src }) => ({ area, type, split, area_src }))(E.placeSampleS(idx, { area: x.area_field, tags: x.tags })));
      // 평가영역별 집계와 같게(2026-12-02): 문항은 연결된 평가기준이 속한 평가영역마다 들어간다(기준의 영역을 모르면 문항의 영역)
      const cA = E.critAreaIndex(idx, all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', r.id).map((c) => ({ key: c.criterion_key, category: J(c.body, {}).category })));
      for (const x of rows) { const ks = Object.keys(x.verdicts); x.areas = [...new Set(ks.length ? ks.map((k) => cA.get(k) || x.area || '') : [x.area || ''])].filter(Boolean); }
      if (q.area) rows = rows.filter((x) => (q.area === '_outside' ? !x.areas.length : x.areas.includes(q.area) || x.type === q.area));
      if (q.split) rows = rows.filter((x) => (x.split || '(표시 없음)') === q.split);
      areaOptions = em.map.areas.map((x) => ({ code: x.code, name: x.name, types: x.types.map((t) => ({ code: t.code, name: t.name })) }));
    }
    if (q.review === 'reviewed') rows = rows.filter((x) => x.reviewed); else if (q.review === 'unreviewed') rows = rows.filter((x) => !x.reviewed); else if (q.review === 'needs') rows = rows.filter((x) => x.needs_human > 0); else if (q.review === 'needs_pending') rows = rows.filter((x) => x.needs_human > x.human_decided);   // '사람 검토 필요'(2026-11-24 이름 통일 — 예전 '검토 필요'는 보류만이었음)
    if (q.q) { const t = String(q.q).toLowerCase(); rows = rows.filter((x) => x.sample_id.toLowerCase().includes(t)); }
    const page = Math.max(1, Number(q.page) || 1), size = Math.max(10, Math.min(200, Number(q.size) || 50));
    const languages = [...new Set(all('SELECT body FROM run_samples WHERE run_id=?', r.id).map((x) => (J(x.body, {}).metadata || {}).language).filter(Boolean))];
    return { view, total: rows.length, human_left: rows.filter((x) => x.human_left > 0).length, page, size, languages, areas: areaOptions, split_tag: em.map ? em.map.split_tag || '' : '', models: nJ, ...(mc ? { judges: mc.judges } : {}), needs_human: { total: humanTotal, pending: humanPending }, items: rows.slice((page - 1) * size, page * size) };
  }
  // 목록 미리보기: 질문·본문다운 필드를 먼저, 없으면 가장 긴 문자열
  const previewOf = (inp) => {
    if (!inp || typeof inp !== 'object') return '';
    const ents = Object.entries(inp).filter(([, x]) => typeof x === 'string');
    const pick = ents.find(([k]) => /query|question|prompt|message|text|translation|utterance|content|질문/i.test(k)) || ents.sort((a, b) => b[1].length - a[1].length)[0];
    return String(pick ? pick[1] : JSON.stringify(inp)).slice(0, 140);
  };
  function sampleDetail(email, sid, runId, sampleId, method = null) {
    const a = svc.access(email, sid);
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const s = get('SELECT * FROM run_samples WHERE run_id=? AND sample_id=?', r.id, sampleId); if (!s) throw NF();
    const kept = keptOf(r.id), reviews = all('SELECT * FROM reviews WHERE run_id=? ORDER BY seq', r.id).map((w) => keep(w, kept));
    // 모델별 판정(2026-11-24 다중 채점) — 판정 카드 아래에 나란히. 지난 실행(표 기록 없음)은 '모델 1개, 하나라도 실패'로 보고 판정 meta에서 채점 모델을 읽는다
    const snapD = J(r.snapshot, {}), nD = nJudges(snapD), mc = MV.load(store, r.id, snapD), tl = mc ? null : tallyOf(r.id);
    const recorded = mc ? new Map(all('SELECT id, verdict, reason FROM judgments WHERE run_id=? AND sample_id=?', r.id, sampleId).map((x) => [x.id, x])) : null;
    const withVotes = (j) => {
      const votes = all('SELECT judge_id, judge_name, provider, model, instruction_version, part, vote, model_verdict, reason, evidence, abstain_reason, input_tokens, output_tokens, ms, tries, call_info FROM judge_votes_cur WHERE run_id=? AND judgment_id=? ORDER BY part, vrow', r.id, j.id).map(({ call_info, ...v }) => ({ ...v, evidence: J(v.evidence, []), ...(call_info ? { call: J(call_info, null) } : {}) }));
      // 다시 받기 전 표(채점 오류 기권 등 — 이어서 실행·채점 오류 다시 채점으로 바뀐 것, 2026-11-26)
      const replaced = all('SELECT judge_id, judge_name, part, vote, abstain_reason, created_at FROM judge_votes v WHERE run_id=? AND judgment_id=? AND id NOT IN (SELECT id FROM judge_votes_cur WHERE run_id=? AND judgment_id=?) ORDER BY rowid', r.id, j.id, r.id, j.id);
      const x = mc && j.state === 'done' && mc.by.get(j.id);
      if (mc) { const old = x && recorded.get(j.id);   // 다중 채점: 집계 방식별 결과. 2026-12-08 전 실행이면 그때 저장한 최종 판정도 recorded로
        return { ...j, ...(x ? { reason: `모델별 판정: 실패 ${x.counts.fail} · 통과 ${x.counts.pass} · 검토 필요 ${x.counts.review} · 판정 불가 ${x.counts.none} (채점 모델 ${nD}개)`, multi: { ...x, judges: mc.judges } } : {}), votes, ...(replaced.length ? { replaced_votes: replaced } : {}),
          ...(old && old.verdict !== 'multi' ? { recorded: { verdict: old.verdict, reason: old.reason, rule: C.RULES[C.ruleOf(snapD.final_rule)].label } } : {}),
          council: { n: nD, rule: method && MV.validKey(mc, method) ? { kind: method, label: MV.labelOf(method, mc.judges) } : null, counts: C.counts(votes), parts: new Set(votes.map((v) => v.part).filter(Boolean)).size, legacy: !votes.length, tally_seq: null } }; }
      const rule = (tl && tl.verdicts[j.id] ? tl.rule.kind : null) || C.ruleOf(snapD.final_rule);
      // 표 집계: 개별 판정(프롬프트·회차마다)이면 부분 표를 모두 합산(2026-11-24 고침 — 부분 표를 빼고 세어 0으로 보이던 것)
      return { ...j, votes, ...(replaced.length ? { replaced_votes: replaced } : {}), council: { n: nD, rule: { kind: rule, label: C.RULES[rule].label }, counts: C.counts(votes), parts: new Set(votes.map((v) => v.part).filter(Boolean)).size, legacy: !votes.length, tally_seq: tl && tl.verdicts[j.id] ? tl.seq : null } };
    };
    const atts = all('SELECT * FROM attempts WHERE run_id=? AND sample_id=? ORDER BY rep, seq', r.id, sampleId).map(store.rowAttempt).map((t) => {
      const resp = t.response_id ? get('SELECT id, raw, raw_hash, normalized, http_status, service_version, ms, late, run_id FROM responses WHERE id=?', t.response_id) : null;
      const js = withTally(r.id, all('SELECT * FROM judgments WHERE run_id=? AND sample_id=? AND attempt_id=? ORDER BY criterion_key', r.id, sampleId, t.id), method, mc).map(store.rowJudgment).map(withVotes).map((j) => ({ ...j, reviews: reviews.filter((v) => v.judgment_id === j.id) }));
      return { ...t, lease: undefined, response: resp && { id: resp.id, from_run: resp.run_id !== r.id ? resp.run_id : null, raw: String(resp.raw || '').slice(0, 50000), raw_truncated: String(resp.raw || '').length > 50000, raw_hash: resp.raw_hash, normalized: J(resp.normalized, {}), http_status: resp.http_status, service_version: resp.service_version, ms: resp.ms, late: !!resp.late }, judgments: js };
    });
    const late = all("SELECT id, raw_hash, created_at FROM responses WHERE run_id=? AND late=1 AND attempt_id IN (SELECT id FROM attempts WHERE run_id=? AND sample_id=?)", r.id, r.id, sampleId);
    // 묶음 판정(문항 × 기준 1건 — 시도에 묶이지 않음, 2026-11-24)
    const bundle_judgments = withTally(r.id, all('SELECT * FROM judgments WHERE run_id=? AND sample_id=? AND bundle=1 ORDER BY criterion_key', r.id, sampleId), method, mc).map(store.rowJudgment).map(withVotes).map((j) => ({ ...j, reviews: reviews.filter((v) => v.judgment_id === j.id) }));
    // 판정에 쓰인 채점참고정보(2026-12-05): 평가기준마다 유효값을 LLM 채점 주입값·규칙 전용값으로. 스냅샷에 ref가 없는 지난 실행은 '당시 채점참고정보'(연결 값 + 문항 값, 읽기 전용 · 나눔 없음)
    const sb = J(s.body, {});
    const ref_view = (sb.checks || []).map((c) => {
      const eff = RF.effective(sb, c, snapD.ref || null, c.criterion_id);
      const sp = snapD.ref ? RF.split(eff.values, snapD.ref.fields) : { llm: eff.values, rule: {} };
      return { criterion_key: `${c.criterion_id}@${c.criterion_version}`, criterion_id: c.criterion_id, llm: sp.llm, rule: sp.rule, src: eff.src };
    });
    return { sample: sb, ref_view, ref_legacy: !snapD.ref, ref_fields: snapD.ref ? snapD.ref.fields : [], input_hash: s.input_hash, reference_hash: s.reference_hash, attempts: atts, bundle_judgments, late_responses: late, criteria: all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', r.id).map((x) => ({ key: x.criterion_key, ...J(x.body, {}) })) };
  }
  function stop(email, sid, runId, body) {
    const a = svc.access(email, sid, 'run');
    if (!get('SELECT 1 FROM runs WHERE id=? AND org_id=?', runId, a.org_id)) throw NF();
    const r = runner.requestStop(runId, email, String((body && body.reason) || '').slice(0, 300) || '사용자 중지', 'user');
    store.audit(a.org_id, email, 'run.stop', runId);
    return { run: store.rowRun(r) };
  }
  // ---------- 검토(사람) — 자동 판정을 덮어쓰지 않고 이력을 더한다 ----------
  function review(email, sid, judgmentId, body) {
    const a = svc.access(email, sid, 'review');
    const j = get('SELECT j.*, r.org_id FROM judgments j JOIN runs r ON r.id=j.run_id WHERE j.id=?', judgmentId);
    if (!j || j.org_id !== a.org_id) throw NF();
    if (j.state !== 'done') throw bad('판정 완료 항목만 검토 가능');
    if (get('SELECT final FROM runs WHERE id=?', j.run_id).final) throw bad('확정된 결과라 검토 추가 불가 — 서비스 관리자의 확정 해제 후 검토 가능');
    const action = body.action;
    if (!['confirm', 'correct', 'hold'].includes(action)) throw bad('검토는 확인·정정·보류 중 하나');
    const reason = String(body.reason || '').trim().slice(0, 1000);
    // 자동 판정이 통과·실패가 아닌 판정(검토 필요·판정 불가·오류)에 통과·실패를 정하는 것은 '정정'이 아니라 첫 판정이므로 사유는 선택(2026-12-04 지시)
    const mx = (MV.load(store, j.run_id) || { by: new Map() }).by.get(j.id), autoV = mx ? mx.same : j.verdict;   // 다중 채점: 세 집계 방식이 같은 통과·실패일 때만 그것을 '맞음'으로 확인할 수 있다
    const undecided = !['pass', 'fail'].includes(autoV);
    if (action === 'hold' && !reason) throw bad('검토 보류에는 사유 필요');
    if (action === 'correct' && !reason && !undecided) throw bad('자동 판정 변경 정정에는 사유 필요');
    if (action === 'confirm' && undecided) throw bad(mx ? "집계 방식마다 결과가 달라 '맞음' 확인 불가 — 통과·실패 지정 또는 검토 보류" : "자동 판정이 통과·실패가 아니라 '맞음' 확인 불가 — 통과·실패 지정 또는 검토 보류");
    let verdict = null;
    if (action === 'correct') { verdict = body.verdict; if (!['pass', 'fail', 'not_evaluable'].includes(verdict)) throw bad('정정 판정은 통과·실패·판정 불가 중 하나'); }
    const seq = (get('SELECT MAX(seq) m FROM reviews WHERE run_id=?', j.run_id).m || 0) + 1;
    const id = newId('rev');
    exec('INSERT INTO reviews VALUES (?,?,?,?,?,?,?,?,?)', id, j.run_id, j.id, seq, email, now(), action, verdict, reason);
    store.event(j.run_id, 'review', { judgment: j.id, sample_id: j.sample_id, criterion: j.criterion_key, action, verdict, by: email });
    store.audit(a.org_id, email, `review.${action}`, `${j.sample_id} ${j.criterion_key}`, { verdict, reason });
    return { id, seq };
  }

  // ---------- 결과 확정(2026-12-04 지시) ----------
  // 사람이 검수를 끝낸 실행을 그 데이터셋의 확정 결과로 정한다. 확정 조건 = 모든 판정의 검토 반영 판정이 통과·실패(보류·판정 불가·평가 오류·검토 보류·미실행·진행 중이 0).
  // 확정·해제는 서비스 관리자만, 해제는 사유 필수. 확정 뒤에는 검토를 더할 수 없고, 통계·내보내기는 검토 반영 기준(통과·실패만). 자동 판정·검토 기록은 그대로 둔다
  const HUMAN_LEFT = ['review_required', 'not_evaluable', 'error', 'not_run'];
  function finalCheck(runId, js0, reviews0) {
    const r = get('SELECT status, final, judge_add FROM runs WHERE id=?', runId), adding = !!r.judge_add;
    const js = js0 || all('SELECT id, state, verdict FROM judgments WHERE run_id=?', runId), reviews = reviews0 || reviewsMap(runId), mc = MV.load(store, runId);
    if (mc) {   // 다중 채점(2026-12-08): 확정 = 모델별 판정 기록의 확정. 집계 방식을 고르지 않고, 남은 사람 판정이 있어도 확정할 수 있다
      const live = ['queued', 'running', 'stopping'].includes(r.status), open = js.filter((j) => j.state !== 'done').length, left = js.filter((j) => j.state === 'done' && needLeft(mc, j, reviews.get(j.id))).length;
      const votes = get('SELECT COUNT(*) n FROM judge_votes_cur WHERE run_id=?', runId).n;
      return { multi: true, total: js.length, votes, open, human_left: left, remaining: open, live, can: !r.final && !live && !adding && js.length > 0 && open === 0, why: r.final ? '이미 확정됨' : adding ? '채점 모델 추가를 끝내거나 취소한 뒤 확정 가능' : live ? '실행 완료 후 확정 가능' : !js.length ? '판정이 없는 실행(응답만 수집)은 확정 불가' : open ? `미실행·진행 중 판정 ${open}건` : '' };
    }
    const left = { review_required: 0, not_evaluable: 0, error: 0, not_run: 0, pending: 0, hold: 0 }; let pass = 0, fail = 0;
    for (const j of withTally(runId, js)) {
      const rv = reviews.get(j.id), v = E.effectiveVerdict(j, rv, 'reviewed');
      if (v === 'pass') pass++; else if (v === 'fail') fail++;
      else if (rv && rv.action === 'hold' && j.state === 'done') left.hold++;
      else if (v == null) left.pending++; else left[v] = (left[v] || 0) + 1;
    }
    const remaining = Object.values(left).reduce((x, y) => x + y, 0), live = ['queued', 'running', 'stopping'].includes(r.status);
    return { pass, fail, total: js.length, remaining, left, live, can: !r.final && !live && !adding && js.length > 0 && remaining === 0,
      why: r.final ? '이미 확정됨' : adding ? '채점 모델 추가를 끝내거나 취소한 뒤 확정 가능' : live ? '실행 완료 후 확정 가능' : !js.length ? '판정이 없는 실행(응답만 수집)은 확정 불가' : remaining ? `사람 판정이 남음 ${remaining}건` : '' };
  }
  function finalize(email, sid, runId, body = {}) {
    const a = svc.access(email, sid, 'members');   // 서비스 관리자만
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    const c = finalCheck(r.id);
    if (!c.can) throw bad(`확정 불가: ${c.why}`);
    const snap = J(r.snapshot, {}), seq = get('SELECT MAX(seq) m FROM reviews WHERE run_id=?', r.id).m || 0;
    if (c.multi) {
      const vs = all('SELECT judgment_id, part, judge_id, vote, model_verdict FROM judge_votes_cur WHERE run_id=? ORDER BY judgment_id, part, judge_id', r.id), mc = MV.load(store, r.id, snap), js = jsOf(r.id), rv = reviewsMap(r.id);
      const methods = Object.fromEntries(MV.METHODS.map((k) => { const s = slim(E.computeStats(MV.project(mc, js, k), rv, 'reviewed').total); return [k, { fail: s.fail, pass: s.pass, review: s.review, none: s.none, tie: s.tie }]; }));
      const fin = { kind: 'model_verdicts', at: now(), by: email, judgments: c.total, votes: vs.length, votes_hash: E.hashOf(vs), models: mc.judges.map((x) => x.name), methods, human_left: c.human_left, review_seq: seq, dataset_id: r.dataset_id, dataset_version: r.dataset_version, dataset_name: (snap.dataset && snap.dataset.name) || '', note: String(body.note || '').trim().slice(0, 500) };
      const hist = [...J(r.final_history, []), { action: 'finalize', kind: fin.kind, at: fin.at, by: email, votes: fin.votes, methods, note: fin.note }];
      exec('UPDATE runs SET final=?, final_history=? WHERE id=?', S(fin), S(hist), r.id);
      store.event(r.id, 'finalize', { by: email, kind: fin.kind, votes: fin.votes });
      store.audit(a.org_id, email, 'run.finalize', r.id, { kind: fin.kind, votes: fin.votes, votes_hash: fin.votes_hash, dataset: r.dataset_id });
      return { ok: true, final: fin };
    }
    const fin = { at: now(), by: email, pass: c.pass, fail: c.fail, judgments: c.total, review_seq: seq, dataset_id: r.dataset_id, dataset_version: r.dataset_version, dataset_name: (snap.dataset && snap.dataset.name) || '', note: String(body.note || '').trim().slice(0, 500) };
    const hist = [...J(r.final_history, []), { action: 'finalize', at: fin.at, by: email, pass: c.pass, fail: c.fail, note: fin.note }];
    exec('UPDATE runs SET final=?, final_history=? WHERE id=?', S(fin), S(hist), r.id);
    store.event(r.id, 'finalize', { by: email, pass: c.pass, fail: c.fail });
    store.audit(a.org_id, email, 'run.finalize', r.id, { pass: c.pass, fail: c.fail, dataset: r.dataset_id });
    return { ok: true, final: fin };
  }
  function unfinalize(email, sid, runId, body = {}) {
    const a = svc.access(email, sid, 'members');
    const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', runId, a.org_id); if (!r) throw NF();
    if (!r.final) throw bad('확정되지 않은 결과');
    const reason = String(body.reason || '').trim().slice(0, 1000); if (!reason) throw bad('확정 해제 사유 필요');
    const hist = [...J(r.final_history, []), { action: 'unfinalize', at: now(), by: email, reason, was: J(r.final, {}) }];
    exec('UPDATE runs SET final=NULL, final_history=? WHERE id=?', S(hist), r.id);
    store.event(r.id, 'unfinalize', { by: email, reason });
    store.audit(a.org_id, email, 'run.unfinalize', r.id, { reason });
    return { ok: true };
  }

  // ---------- 실행 비교 ----------
  function compareRows(runId, view, method) {
    const reviews = reviewsMap(runId);
    const samples = new Map(all('SELECT * FROM run_samples WHERE run_id=?', runId).map((x) => [x.sample_id, { ...x, body: J(x.body, {}) }]));
    const crits = new Map(all('SELECT criterion_key, hash FROM run_criteria WHERE run_id=?', runId).map((x) => [x.criterion_key, x.hash]));
    const snapRef = J((get('SELECT snapshot FROM runs WHERE id=?', runId) || {}).snapshot, {}).ref || null;
    const by = new Map();
    for (const j of withTally(runId, all('SELECT id, sample_id, criterion_id, criterion_version, criterion_key, state, verdict FROM judgments WHERE run_id=?', runId), method)) {
      const k = `${j.sample_id}\u0000${j.criterion_id}`;
      if (!by.has(k)) { const s = samples.get(j.sample_id); const ck = (s.body.checks || []).find((c) => `${c.criterion_id}@${c.criterion_version}` === j.criterion_key); by.set(k, { sample_id: j.sample_id, criterion_id: j.criterion_id, criterion_version: j.criterion_version, criterion_hash: crits.get(j.criterion_key), input_hash: s.input_hash, reference_hash: s.reference_hash, ref_values: RF.effective(s.body, ck || {}, snapRef, j.criterion_id).values, verdicts: [] }); }
      by.get(k).verdicts.push(E.effectiveVerdict(j, reviews.get(j.id), view));
    }
    return [...by.values()];
  }
  // 다중 채점 실행이 들어 있으면 집계 방식마다 비교한다(method = 행 목록에 쓸 집계 방식, 개수는 세 방식 모두)
  function compare(email, sid, baseId, nextId, view = 'auto', method = null) {
    const a = svc.access(email, sid);
    const b = get('SELECT * FROM runs WHERE id=? AND org_id=?', baseId, a.org_id), n = get('SELECT * FROM runs WHERE id=? AND org_id=?', nextId, a.org_id);
    if (!b || !n) throw NF();
    const multi = [b, n].some((r) => MV.isMulti(J(r.snapshot, {}))), key = multi ? (MV.METHODS.includes(method) ? method : MV.METHODS[0]) : null;
    const cmp = (k) => E.compareRuns(compareRows(b.id, view, k), compareRows(n.id, view, k)), out = cmp(key);
    const methods = multi ? MV.METHODS.map((k) => ({ key: k, label: MV.LABEL[k], counts: k === key ? out.counts : cmp(k).counts })) : null;
    const tv = (r) => { const s = J(r.snapshot, {}); return s.target ? `${s.target.name} v${s.target.version}` : ''; };
    return { base: { id: b.id, name: b.name, target: tv(b), created_at: b.created_at, demo: !!b.demo }, next: { id: n.id, name: n.name, target: tv(n), created_at: n.created_at, demo: !!n.demo }, view, ...(multi ? { method: key, methods } : {}), ...out,
      note: '입력·채점참고정보·기준 버전이 다른 행은 조건 변경으로 분리 · 개선·악화 수에서 제외' };
  }

  const addJ = AJ.createAddJudge(store, { svc, runner, snapJudge: snapJ, quotaCfg, now });
  return { addJudge: addJ.add, addJudgeStop: addJ.stop, addJudgeResume: addJ.resume, addJudgeCancel: addJ.cancel, finalize, unfinalize, finalCheck, plan, create, createHistorical, rerun, resume, rejudgeErrors, reopen, list, detail, events, results, sampleDetail, stop, review, compare, reviewsMap, requestPreview, retally, multiReport, voteCounts, councilStats, tallyOf, withTally, runInstructions };
}

module.exports = { createRuns };
