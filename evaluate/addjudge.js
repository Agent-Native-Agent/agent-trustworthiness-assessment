'use strict';
// evaluate/addjudge.js — 끝난 실행에 채점 모델 추가(2026-12-09 지시).
//
// 추가 채점의 답은 judge_add_votes(임시 표)에만 쌓고, 전부 끝났을 때 한 번에 judge_votes와 실행의 채점 모델 목록 맨 뒤에 붙인다.
//   → 도는 중·일시정지·중지 상태에서는 실행의 판정·모델별 판정·집계가 추가 전 그대로다(읽는 쪽은 임시 표를 보지 않음).
// runs.judge_add  = 지금 붙이는 중인 추가 1건 { id, status: running|paused|stopping|stopped, judges(추가한 때의 설정), settings, by, at, … }
// runs.judge_adds = 끝난(done)·취소한(cancelled) 추가 기록. 사람이 '맞음'으로 확인한 판정은 그때의 통과·실패를 confirmed에 남겨 모델이 늘어도 유지한다
const MV = require('./multi.js');

const BUSY = ['running', 'stopping'];
const COLS = 'id, run_id, judgment_id, part, judge_id, judge_name, provider, model, instruction_version, vote, model_verdict, reason, evidence, abstain_reason, input_tokens, output_tokens, ms, created_at, tries, call_info';
const isErr = (v) => !v.model_verdict || v.model_verdict === 'error';

// 채점 단위: 이 실행에서 채점 모델이 판정한 (판정, 부분). 규칙으로 끝난 판정은 모델별 판정이 없어 빠진다.
// 모델별 판정을 남기기 전(2026-11-24 전) 단일 실행은 판정에 남은 채점 모델 기록으로 본다
function units(store, runId) {
  return [...store.all("SELECT DISTINCT v.judgment_id, COALESCE(v.part,'') part, j.criterion_key, j.sample_id, 0 AS legacy, j.rowid o FROM judge_votes v JOIN judgments j ON j.id=v.judgment_id WHERE v.run_id=? AND j.state='done' ORDER BY j.rowid", runId),
    ...store.all("SELECT j.id judgment_id, '' part, j.criterion_key, j.sample_id, 1 AS legacy, j.rowid o FROM judgments j WHERE j.run_id=? AND j.state='done' AND COALESCE(j.bundle,0)=0 AND json_extract(j.meta,'$.judge') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM judge_votes v WHERE v.judgment_id=j.id) ORDER BY j.rowid", runId)];
}
// 임시 표에서 (판정, 부분, 모델)마다 마지막 답
const ukey = (j, p, g) => `${j}\u0000${p || ''}\u0000${g}`;
function staged(store, addId) { const m = new Map(); for (const v of store.all('SELECT judgment_id, part, judge_id, vote, model_verdict, ms, created_at FROM judge_add_votes WHERE add_id=? ORDER BY rowid', addId)) m.set(ukey(v.judgment_id, v.part, v.judge_id), v); return m; }
// 아직 채점할 판정(답이 없거나 채점 오류인 것)
function pendingOf(store, runId, add) {
  const have = staged(store, add.id), out = new Set();
  for (const u of units(store, runId)) if (add.judges.some((g) => { const v = have.get(ukey(u.judgment_id, u.part, g.id)); return !v || isErr(v); })) out.add(u.judgment_id);
  return [...out];
}

// 다 끝난 추가를 실행에 붙인다(한 트랜잭션)
function merge(store, runId, calls) {
  const { get, all, run: exec, J, S, newId, tx } = store;
  return tx(() => {
    const r = get('SELECT * FROM runs WHERE id=?', runId), add = J(r.judge_add, null), snap = J(r.snapshot, {}), st = J(r.settings, {}), old = MV.snapJudges(snap), at = Date.now();
    if (r.final) throw new Error('확정된 실행');
    // 사람이 '맞음'으로 확인한 판정: 확인한 때의 통과·실패를 고정
    const adds = J(r.judge_adds, []), kept = new Map(adds.flatMap((x) => Object.entries(x.confirmed || {}).map(([k, v]) => [k, { v, at: x.done_at }]))), last = new Map(), mc = MV.load(store, runId, snap), confirmed = {};
    for (const w of all('SELECT judgment_id, action, at FROM reviews WHERE run_id=? ORDER BY seq', runId)) last.set(w.judgment_id, w);
    for (const [jid, w] of last) if (w.action === 'confirm') { const x = mc && mc.by.get(jid), k = kept.get(jid), v = k && w.at <= k.at ? k.v : (x ? x.same : (get('SELECT verdict FROM judgments WHERE id=?', jid) || {}).verdict); if (v === 'pass' || v === 'fail') confirmed[jid] = v; }
    // 모델별 판정 기록이 없던 예전 단일 실행: 저장된 판정을 그 모델의 판정으로 옮겨 적는다(판정 행은 그대로)
    const leg = old.length === 1 ? units(store, runId).filter((u) => u.legacy) : [];
    for (const u of leg) {
      const j = get('SELECT * FROM judgments WHERE id=?', u.judgment_id), m = J(j.meta, {}), g = m.judge || {}, us = m.usage || {}, none = !['pass', 'fail', 'review_required'].includes(j.verdict);
      exec(`INSERT INTO judge_votes (${COLS}) VALUES (${COLS.split(',').map(() => '?').join(',')})`, newId('vote'), runId, j.id, '', old[0].id, old[0].name, old[0].provider, g.model || (old[0].config || {}).model || old[0].provider, g.instruction_version || null,
        none ? 'abstain' : j.verdict === 'review_required' ? 'review' : j.verdict, j.verdict, j.reason, j.evidence || '[]', none ? j.reason : null, us.input_tokens ?? null, us.output_tokens ?? null, m.ms ?? null, j.created_at, m.retries ?? null, null);
    }
    exec(`INSERT INTO judge_votes (${COLS}) SELECT ${COLS} FROM judge_add_votes WHERE add_id=? ORDER BY rowid`, add.id);
    exec('DELETE FROM judge_add_votes WHERE add_id=?', add.id);
    const mark = add.judges.map((g) => ({ ...g, added_at: add.at, added_by: add.by }));
    const judges = [...old, ...mark], counts = J(r.counts, {});
    const entry = { n: adds.length + 1, id: add.id, status: 'done', at: add.at, by: add.by, done_at: at, judges: add.judges.map((g) => ({ id: g.id, name: g.name, model: (g.config || {}).model || '' })), models_before: old.length, units: add.planned, calls, sessions: add.sessions || [], ...(Object.keys(confirmed).length ? { confirmed } : {}) };
    exec('UPDATE runs SET snapshot=?, settings=?, counts=?, judge_add=NULL, judge_adds=?, updated_at=? WHERE id=?', S({ ...snap, judges }), S({ ...st, judge_ids: judges.map((g) => g.id) }), S({ ...counts, judge_calls: (counts.judge_calls || 0) + calls }), S([...adds, entry]), at, runId);
    store.event(runId, 'judge_add_done', { judges: entry.judges, by: add.by, calls });
    return entry;
  });
}

// 진행(읽을 때 계산). 모양은 judgeprog.judgeProgress와 같다 — 화면이 같은 막대·표를 쓴다
function progress(store, r, snap, live) {
  const add = store.J(r.judge_add, null); if (!add) return null;
  const have = staged(store, add.id), us = units(store, r.id), n0 = MV.snapJudges(snap).length, on = add.status === 'running', now = Date.now(), pause = add.pause || (live && live.pause) || null;
  const retry = new Map(store.all("SELECT json_extract(data,'$.judge_id') id, COUNT(*) n FROM run_events WHERE run_id=? AND type='judge_retry' AND at>=? GROUP BY 1", r.id, add.at).map((x) => [x.id, x.n]));
  const models = add.judges.map((g, i) => {
    const L = (live && live.models[g.id]) || { calling: 0, oldest: 0, retrying: 0, unsaved: [], last: 0 }; let done = L.unsaved.length, error = 0, none = 0, ms = 0, msn = 0, last = 0;
    for (const u of us) { const v = have.get(ukey(u.judgment_id, u.part, g.id)); if (!v) continue; if (v.ms != null) { ms += v.ms; msn++; } last = Math.max(last, v.created_at);
      if (isErr(v)) { error++; if (on && v.created_at >= (add.session_at || 0)) done++; } else { done++; if (v.vote === 'abstain') none++; } }
    const avg = msn ? Math.round(ms / msn) : null, wait = L.calling ? now - L.oldest : 0; done = Math.min(done, us.length);
    return { id: g.id, no: n0 + i + 1, name: (g.model_rule && g.model_rule.known && g.model_rule.name) || String(g.name || '').split(' · ')[0], model: (g.config || {}).model || (g.config || {}).deployment || '', planned: us.length, done, pct: us.length ? done / us.length : 0, error, none, retries: retry.get(g.id) || 0,
      calling: L.calling, retrying: L.retrying, wait_ms: wait, slow: L.calling > 0 && wait > Math.max(60000, 3 * (avg || 0)), ms_avg: avg, last_at: Math.max(last, L.last) || null, pause: pause && done < us.length ? (pause.judge_id === g.id ? 'cause' : pause.key_id && pause.key_id === g.key_id ? 'same_key' : 'wait') : null };
  });
  const sum = (k) => models.reduce((n, x) => n + x[k], 0), planned = sum('planned'), done = sum('done');
  let remain_ms = null; if (on && !pause && planned > done) { const t = [...have.values()].filter((v) => v.created_at >= (add.session_at || 0)).map((v) => v.created_at).sort((a, b) => b - a).slice(0, 60); if (t.length >= 5) remain_ms = Math.round((planned - done) / (t.length / Math.max(1, now - t[t.length - 1]))); }
  return { id: add.id, status: add.status, by: add.by, at: add.at, basis: 'calls', calls: { planned, done }, pct: planned ? done / planned : 0, error: sum('error'), none: sum('none'), retries: sum('retries'), models, remain_ms, sent: live ? live.calls : add.calls || 0,
    settings: add.settings, pause: pause ? { ...pause, settling: !add.pause } : null, stop: add.stop || null, sessions: add.sessions || [] };
}

function createAddJudge(store, { svc, runner, snapJudge, quotaCfg, now = () => Date.now(), onGraph = () => {} }) {
  const { all, get, run: exec, J, S, newId } = store;
  const bad = (m, x) => new svc.HttpError(422, m, x), NF = () => new svc.HttpError(404, '찾을 수 없음');
  const pos = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : d; };
  const runOf = (a, id) => { const r = get('SELECT * FROM runs WHERE id=? AND org_id=?', id, a.org_id); if (!r) throw NF(); return r; };
  // 추가할 수 없는 이유(없으면 '')
  function blocked(r, snap) {
    if (r.mode === 'historical') return '가져온 과거 결과에는 채점 모델 추가 불가';
    if (!MV.snapJudges(snap).length) return '채점 모델이 판정한 판정이 없는 실행';
    if (!['completed', 'completed_with_errors'].includes(r.status) || runner.isLive(r.id)) return '완료된 실행에만 채점 모델 추가 가능';
    if (r.final) return '확정된 실행 — 서비스 관리자의 확정 해제 후 채점 모델 추가 가능';
    if (r.judge_add) return '진행 중이거나 멈춘 채점 모델 추가가 있음 — 끝내거나 취소한 뒤 가능';
    return '';
  }
  const limitsOf = (body, calls, d) => { const l = body.limits || {}; return { max_judge_calls: pos(l.max_judge_calls, Math.max(10, calls * 3)), max_duration_s: pos(l.max_duration_s, d || 7200) }; };
  function common(a, calls, judges, E_) {
    const org = store.rowOrg(get('SELECT * FROM orgs WHERE id=?', a.org_id)), ml = org.settings.monthly_limits || {}, used = get('SELECT * FROM usage WHERE org_id=? AND month=?', a.org_id, new Date().toISOString().slice(0, 7)) || {};
    if (org.settings.suspended) E_('service', `운영자의 이 서비스 실행 일시 정지(사유: ${org.settings.suspended.reason || '-'})`);
    const real = judges.length ? Math.round(calls * judges.filter((x) => !x.demo).length / judges.length) : 0;
    if (ml.judge_calls && real && (used.judge_calls || 0) + real > ml.judge_calls) E_('limits', `서비스 월 채점 호출 한도 ${ml.judge_calls}회 초과(이번 달 ${used.judge_calls || 0}회 사용, 예정 ${real}회)`);
    const max = Math.max(1, Math.min(10, Number(org.settings.max_concurrent_runs) || 3)); if (runner.orgActive(a.org_id) >= max) E_('service', `서비스 동시 실행 한도 ${max}개 모두 사용 중 — 다른 실행이 끝난 뒤 가능`);
  }
  // confirm이 없으면 사전 확인만(아무것도 바꾸지 않음)
  function add(email, sid, runId, body = {}) {
    const a = svc.access(email, sid, 'run'), r = runOf(a, runId), snap = J(r.snapshot, {}), st = J(r.settings, {}), why = blocked(r, snap); if (why) throw bad(why);
    const errors = [], warnings = [], E_ = (where, message) => errors.push({ where, message }), mine = MV.snapJudges(snap), inRun = new Set(mine.map((x) => x.id)), tdemo = !!(snap.target || {}).demo, us = units(store, r.id);
    const candidates = svc.listJudges(email, a.org_id).filter((x) => !inRun.has(x.id)).map((x) => { const t = x.status || {}, off = (x.config || {}).active === false ? '비활성 상태' : x.demo && !tdemo ? '모의 채점 모델은 데모 대상에만' : !x.demo && !(x.secrets_set || []).includes('api_key') ? 'API 키 없음' : '';
      return { id: x.id, name: x.display_name || x.name, model: (x.config || {}).model || (x.config || {}).deployment || '', provider: x.provider, key_name: x.key ? x.key.name : null, demo: !!x.demo, tested: t.last_test_at ? (t.ok ? 'ok' : 'fail') : 'none', tested_at: t.last_test_at || null, effort: x.effective ? x.effective.effort ?? null : null, off }; }).filter((x) => !(x.demo && !tdemo));
    const ids = [...new Set((Array.isArray(body.judge_ids) ? body.judge_ids : []).map(String))], picked = [];
    for (const id of ids) {
      if (inRun.has(id)) { E_('judge_ids', `'${mine.find((x) => x.id === id).name}'은(는) 이미 이 실행의 채점 모델`); continue; }
      const c = candidates.find((x) => x.id === id), jg = svc.judgeFor(a.org_id, id); if (!jg || !c) { E_('judge_ids', `채점 모델 ${id}은(는) 사용 불가`); continue; }
      if (c.off) { E_('judge_ids', `채점 모델 '${c.name}' 사용 불가: ${c.off}`); continue; }
      if (c.tested !== 'ok' && !c.demo) warnings.push({ where: 'judge_ids', message: `채점 모델 '${c.name}'은(는) 연결 시험 ${c.tested === 'fail' ? '실패' : '기록 없음'} — [연결 설정]에서 연결 시험 후 추가 권장` });
      if (mine.some((x) => x.provider === jg.provider && (x.config || {}).model && (x.config || {}).model === c.model)) warnings.push({ where: 'judge_ids', message: `이 실행에 같은 모델 ID(${c.model})의 채점 모델이 이미 있음 — 설정이 다른 별개의 모델로 집계` });
      if (jg.model_rule && jg.model_rule.retired) warnings.push({ where: 'judge_ids', message: `채점 모델 '${c.name}'은(는) 종료된 모델(종료일 ${jg.model_rule.shutdown}) — 호출 실패 또는 다른 모델 응답 가능` });
      picked.push(jg);
    }
    if (!us.length) E_('run', '채점 모델이 판정한 판정이 없음');
    const calls = us.length * picked.length; common(a, calls, picked, E_);
    const jc = Math.max(1, Math.min(16, pos(body.judge_concurrency, st.judge_concurrency || 4))), limits = limitsOf(body, calls), quota = quotaCfg(body.on_judge_quota || {}), stopErrors = pos(body.stop_errors, 5);
    if (picked.length && limits.max_judge_calls < calls) warnings.push({ where: 'limits', message: `채점 호출 상한 ${limits.max_judge_calls}회가 예정 ${calls}회보다 작음 — 상한에서 멈추고 [이어서 추가] 필요` });
    const ins = snap.instructions ? ['single', 'bundle'].map((k) => (snap.instructions[k] || {}).version).filter(Boolean) : [(snap.instruction || {}).version].filter(Boolean);
    const keys = new Map(); for (const g of picked) if (g.key) { const k = keys.get(g.key.id) || { id: g.key.id, name: g.key.name, limit: g.key.concurrency || 2, models: 0, calls: 0 }; k.models++; k.calls += us.length; keys.set(g.key.id, k); }
    const out = { ok: !errors.length && picked.length > 0, errors, warnings, run: { id: r.id, name: r.name }, candidates, current: mine.map((x, i) => ({ no: i + 1, name: String(x.name).split(' · ')[0] })),
      planned: { judgments: new Set(us.map((u) => u.judgment_id)).size, units: us.length, fixed: get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='done'", r.id).n - new Set(us.map((u) => u.judgment_id)).size, samples: new Set(us.map((u) => u.sample_id)).size, criteria: new Set(us.map((u) => u.criterion_key)).size, models: picked.length, judge_calls: calls, target_calls: 0, per_key: [...keys.values()] },
      settings: { judge_concurrency: jc, limits, on_judge_quota: quota, stop_errors: stopErrors }, same: { instructions: ins, response_format_version: snap.response_format_version || null, dataset_version: (snap.dataset || {}).version || null } };
    if (!body.confirm) return out;
    if (!out.ok) throw bad(picked.length || errors.length ? '채점 모델 추가 불가' : '추가할 채점 모델 선택 필요', { errors, warnings });
    const at = now(), rec = { id: newId('jadd'), status: 'running', by: email, at, session_at: at, planned: us.length, calls: 0, judges: picked.map(snapJudge), settings: out.settings, sessions: [{ at, by: email, kind: 'start' }] };
    exec('UPDATE runs SET judge_add=? WHERE id=? AND judge_add IS NULL', S(rec), r.id);
    store.event(r.id, 'judge_add', { judges: rec.judges.map((g) => g.name), by: email, planned: calls });
    store.audit(a.org_id, email, 'run.judge_add', r.name, { run: r.id, judges: rec.judges.map((g) => g.id), planned: calls });
    runner.startAdd(r.id);
    return { ...out, confirmed: true, id: rec.id };
  }
  const cur = (a, runId, ok, msg) => { const r = runOf(a, runId), x = J(r.judge_add, null); if (!x) throw bad('진행 중인 채점 모델 추가가 없음'); if (!ok.includes(x.status)) throw bad(msg); return [r, x]; };
  function stop(email, sid, runId, body = {}) {
    const a = svc.access(email, sid, 'run'); cur(a, runId, BUSY, '이미 멈춘 추가');
    runner.stopAdd(runId, { kind: 'user', by: email, reason: String(body.reason || '').slice(0, 300) || '사용자 중지', at: now() }); store.audit(a.org_id, email, 'run.judge_add_stop', runId);
    return { ok: true };
  }
  // 이어서 추가: 남은 것과 채점 오류만 부른다. 같은 연결 종류의 다른 공급자 키로 바꿀 수 있다
  function resume(email, sid, runId, body = {}) {
    const a = svc.access(email, sid, 'run'), [r, x] = cur(a, runId, ['paused', 'stopped'], '진행 중인 추가'), errors = [], E_ = (where, message) => errors.push({ where, message });
    if (r.final) throw bad('확정된 실행');
    const have = staged(store, x.id), calls = units(store, r.id).reduce((n, u) => n + x.judges.filter((g) => { const v = have.get(ukey(u.judgment_id, u.part, g.id)); return !v || isErr(v); }).length, 0), changed = {};
    const judges = x.judges.map((g) => { const kid = (body.judge_keys || {})[g.id]; if (!kid || kid === g.key_id) return g; const k = svc.keyFor(a.org_id, kid);
      if (!k || k.provider !== g.provider || !k.secrets_set.includes('api_key')) { E_('judge_keys', `'${g.name}'에 쓸 수 없는 공급자 키(같은 연결 종류이고 키 값이 있어야 함)`); return g; }
      changed[g.id] = { from: g.key_name || null, to: k.name }; return { ...g, config: { ...g.config, ...Object.fromEntries(store.KEY_FIELDS.filter((f) => k[f]).map((f) => [f, k[f]])) }, key_id: k.id, secret_owner: k.id, key_name: k.name, key_concurrency: k.concurrency || 2 }; });
    for (const g of judges) if (!g.demo && !store.secrets.names(g.secret_owner || g.key_id || g.id).includes('api_key')) E_('judge_keys', `채점 모델 '${g.name}'의 API 키가 없음`);
    common(a, calls, judges, E_);
    const settings = { judge_concurrency: Math.max(1, Math.min(16, pos(body.judge_concurrency, x.settings.judge_concurrency))), limits: limitsOf(body, calls, x.settings.limits.max_duration_s), on_judge_quota: body.on_judge_quota ? quotaCfg(body.on_judge_quota) : x.settings.on_judge_quota, stop_errors: pos(body.stop_errors, x.settings.stop_errors) };
    const out = { ok: !errors.length, errors, warnings: [], planned: { judge_calls: calls }, settings, judges: judges.map((g) => ({ id: g.id, name: g.name, provider: g.provider, key_id: g.key_id || null, key_name: g.key_name || null, demo: !!g.demo })), keys: svc.listKeys(email, a.org_id).map((k) => ({ id: k.id, name: k.name, provider: k.provider, ok: (k.secrets_set || []).includes('api_key') })) };
    if (!body.confirm) return out;
    if (errors.length) throw bad('이어서 추가 불가', { errors });
    const at = now(); exec('UPDATE runs SET judge_add=? WHERE id=?', S({ ...x, status: 'running', judges, settings, session_at: at, session_calls: x.calls || 0, pause: undefined, stop: undefined, sessions: [...(x.sessions || []), { at, by: email, kind: 'resume', planned: calls, prev_pause: x.pause || undefined, prev_stop: x.stop || undefined, ...(Object.keys(changed).length ? { judge_keys: changed } : {}) }] }), r.id);
    store.event(r.id, 'judge_add_resume', { by: email, planned: calls }); store.audit(a.org_id, email, 'run.judge_add_resume', r.name, { planned: calls });
    runner.startAdd(r.id);
    return { ...out, confirmed: true };
  }
  // 취소: 받은 답은 임시 표에 기록으로만 남고 실행에는 붙지 않는다
  function cancel(email, sid, runId) {
    const a = svc.access(email, sid, 'run'), [r, x] = cur(a, runId, ['paused', 'stopped'], '먼저 중지 필요'), adds = J(r.judge_adds, []);
    exec('UPDATE runs SET judge_add=NULL, judge_adds=? WHERE id=?', S([...adds, { n: adds.length + 1, id: x.id, status: 'cancelled', at: x.at, by: x.by, done_at: now(), cancelled_by: email, judges: x.judges.map((g) => ({ id: g.id, name: g.name, model: (g.config || {}).model || '' })), units: x.planned, calls: x.calls || 0, sessions: x.sessions }]), r.id);
    store.event(r.id, 'judge_add_cancel', { by: email }); store.audit(a.org_id, email, 'run.judge_add_cancel', r.name, { calls: x.calls || 0 });
    return { ok: true };
  }
  return { add, stop, resume, cancel, blocked };
}

module.exports = { BUSY, units, staged, pendingOf, ukey, isErr, merge, progress, createAddJudge };
