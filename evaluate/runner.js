'use strict';
// evaluate/runner.js — 실행 큐와 작업자. 대상 호출과 채점을 분리하고, 동시성·한도·재시도·중지·복구를 맡는다.
//  · 대상 요청은 보내기 전에 'sending'으로 기록한다 → 작업자가 끊기면 '결과 불명'(멱등 키·부작용 없는 계약이 없으면 다시 보내지 않음)
//  · 중지: 새 배정을 즉시 막고 진행 중 요청에 취소를 보낸다. 늦게 온 응답은 보존하되 판정 집합에 넣지 않는다
//  · 429·일시적 서버 오류는 허용된 대상에만 지수 지연으로 최대 2회 재시도. 채점 형식 오류는 1회 재시도
const E = require('./engine.js');
const A = require('./adapters.js');
const PV = require('./providers.js');
const B = require('./bundle.js');   // 프롬프트 묶음(2026-11-24)
const C = require('./council.js');  // 다중 채점(2026-11-24)
const I = require('./instructions.js');
const RF = require('./refs.js');   // 채점참고정보(2026-12-05)
const AJ = require('./addjudge.js');   // 끝난 실행에 채점 모델 추가(2026-12-09)
const R2 = require('./rules2.js');   // 판정 규칙 JSON v2(2026-12-02) — version 2 규칙만. 예전 규칙은 engine.applyRule 그대로   // 채점 지침(1.1.0·서비스 수정본 — 실행 스냅샷에 고정, 2026-11-24)

const WORKER = `w-${process.pid}-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAGES = { sending: '대상 요청 중', waiting: '대상 응답 대기', judge_wait: '채점 대기', judging: '채점 중', rate: '호출 제한 대기', retry: '재시도 대기', recover: '작업자 복구 확인 중', queued: '작업자 배정 대기', quota: '채점 공급자 한도 초과 — 일시정지 준비' };

function createRunner(store, { onChange = () => {}, log = console } = {}) {
  const { all, get, run: exec, J, S, newId } = store;
  const live = new Map();   // runId → ctx
  const adds = new Map();   // 채점 모델 추가: runId → ctx

  const getRun = (id) => get('SELECT * FROM runs WHERE id=?', id);
  const snapshotOf = (r) => J(r.snapshot, {});
  function setRun(id, fields) {
    const keys = Object.keys(fields); if (!keys.length) return;
    exec(`UPDATE runs SET ${keys.map((k) => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`, ...keys.map((k) => (typeof fields[k] === 'object' && fields[k] !== null ? S(fields[k]) : fields[k])), Date.now(), id);
  }
  function setStage(ctx, key, note = '') {
    const label = STAGES[key] || key;
    if (ctx.stage === label && ctx.stageNote === note) return;
    const changed = ctx.stage !== label;
    ctx.stage = label; ctx.stageNote = note;
    setRun(ctx.id, changed ? { stage: label, stage_since: Date.now(), stage_note: note } : { stage_note: note });
    if (changed) store.event(ctx.id, 'stage', { stage: label, note });
  }
  function refreshCounts(id) {
    const a = Object.fromEntries(all('SELECT state, COUNT(*) n FROM attempts WHERE run_id=? GROUP BY state', id).map((r) => [r.state, r.n]));
    const j = all('SELECT state, verdict, COUNT(*) n FROM judgments WHERE run_id=? GROUP BY state, verdict', id);
    const v = { pass: 0, fail: 0, review_required: 0, not_evaluable: 0, error: 0 }; let planned = 0, judged = 0, notRun = 0, pending = 0;
    for (const r of j) { planned += r.n; if (r.state === 'done') { judged += r.n; v[r.verdict] = (v[r.verdict] || 0) + r.n; } else if (r.state === 'not_run') notRun += r.n; else pending += r.n; }
    const tc = get('SELECT COALESCE(SUM(json_array_length(transmissions)),0) n FROM attempts WHERE run_id=?', id).n;
    const ctx = live.get(id);
    const counts = { attempts: Object.values(a).reduce((x, y) => x + y, 0), attempt_states: a, ok: a.responded || 0, target_errors: (a.error || 0), unknown: a.unknown || 0, late: a.late || 0, not_started: a.not_started || 0,
      processed: (a.responded || 0) + (a.error || 0) + (a.unknown || 0) + (a.late || 0), judgments_planned: planned, judged, not_run: notRun, judgments_pending: pending, verdicts: v,
      target_calls: tc, judge_calls: ctx ? ctx.judgeCalls : (J(getRun(id).counts, {}).judge_calls || 0) };
    setRun(id, { counts });
    return counts;
  }
  let notifyTimer = null;
  const changed = (id) => { if (notifyTimer) return; notifyTimer = setTimeout(() => { notifyTimer = null; try { onChange(id); } catch {} }, 400); };

  // ---------- 시작 · 큐 ----------
  function orgActive(org_id) { return get("SELECT COUNT(*) n FROM runs WHERE org_id=? AND (status IN ('running','stopping') OR json_extract(judge_add,'$.status') IN ('running','stopping'))", org_id).n; }
  function pumpQueue() {
    const queued = all("SELECT id, org_id FROM runs WHERE status='queued' ORDER BY created_at");
    const seen = new Map();
    queued.forEach((r) => {
      const org = get('SELECT settings FROM orgs WHERE id=?', r.org_id);
      const limit = Math.max(1, Math.min(10, Number((J(org && org.settings, {}).max_concurrent_runs) || 3)));
      const activeN = orgActive(r.org_id) + (seen.get(r.org_id) || 0);
      if (activeN < limit) { seen.set(r.org_id, (seen.get(r.org_id) || 0) + 1); start(r.id); }
      else {
        const pos = all("SELECT id FROM runs WHERE status='queued' AND org_id=? ORDER BY created_at", r.org_id).findIndex((x) => x.id === r.id) + 1;
        setRun(r.id, { queue_note: `서비스 동시 실행 한도 ${limit}개 모두 사용 중 — 대기 순서 ${pos}번` });
      }
    });
  }
  function start(id, recovered = false) {
    if (live.has(id)) return;
    const r = getRun(id); if (!r) return;
    if (r.status === 'queued') { setRun(id, { status: 'running', started_at: r.started_at || Date.now(), queue_note: null }); store.event(id, 'status', { status: 'running' }); }   // 이어서 실행은 처음 시작 시각 그대로
    const ctx = { id, stop: false, aborts: new Set(), inflightT: 0, inflightJ: 0, wakeFn: null, stage: '', stageNote: '', judgeCalls: J(r.counts, {}).judge_calls || 0, lastSend: 0, waitUntil: 0, waitKind: '' };
    live.set(id, ctx);
    if (recovered) setStage(ctx, 'recover', '서버 재시작 후 기록 확인 · 이어서 실행');
    drive(ctx).catch((e) => {
      log.error('[eval] 실행 오류', id, e);
      setRun(id, { status: 'failed', ended_at: Date.now(), stage: '', stop: { kind: 'system', reason: `시스템 오류: ${e.message}`, at: Date.now() } });
      store.event(id, 'status', { status: 'failed', error: e.message });
    }).finally(() => { live.delete(id); refreshCounts(id); changed(id); pumpQueue(); });
  }
  // 채점 모델별 지금 상태(2026-12-08 진행 표시, 메모리만): 보낸 호출과 보낸 시각 · 재시도 대기 · 답은 왔지만 아직 저장 전(다중 채점은 모든 모델의 답이 와야 저장)
  const trk = (ctx, jg) => { const m = ctx.track || (ctx.track = new Map()); if (!m.has(jg.id)) m.set(jg.id, { calling: new Map(), retrying: 0, unsaved: new Map(), last: 0 }); return m.get(jg.id); };
  const callStart = (ctx, jg) => { const t = trk(ctx, jg), k = {}; t.calling.set(k, Date.now()); return () => { t.calling.delete(k); t.last = Date.now(); }; };
  const retryPause = async (ctx, jg, e, n) => { const t = trk(ctx, jg); t.retrying++; try { return await retryWait(ctx, e, n); } finally { t.retrying--; } };
  const judgeLive = (id) => liveOf(live.get(id)), addLive = (id) => liveOf(adds.get(id));
  function liveOf(ctx) {
    if (!ctx) return null;
    return { calls: ctx.judgeCalls, pause: ctx.judgePause || null, models: Object.fromEntries([...(ctx.track || [])].map(([k, t]) => [k, { calling: t.calling.size, oldest: t.calling.size ? Math.min(...t.calling.values()) : 0, retrying: t.retrying, unsaved: [...t.unsaved.values()], last: t.last }])) };
  }
  const kick = (ctx) => { const f = ctx.wakeFn; ctx.wakeFn = null; if (f) f(); };
  const wait = (ctx, ms) => new Promise((r) => { ctx.wakeFn = r; setTimeout(() => { if (ctx.wakeFn === r) ctx.wakeFn = null; r(); }, ms); });

  // ---------- 중지 ----------
  // 멱등: 이미 중지 중이거나 끝났으면 그대로 돌려준다
  function requestStop(id, by, reason, kind = 'user') {
    const r = getRun(id); if (!r) return null;
    if (['completed', 'completed_with_errors', 'stopped', 'failed'].includes(r.status)) return r;
    if (r.status === 'stopping') return r;
    const stop = { kind, by, reason: reason || (kind === 'limit' ? '실행 한도 도달' : '사용자 중지'), requested_at: Date.now() };
    if (r.status === 'queued' || r.status === 'paused') {   // 일시정지(2026-11-26)도 작업자가 없으니 바로 중지
      exec("UPDATE attempts SET state='not_started', note='중지로 시작하지 않음' WHERE run_id=? AND state='pending'", id);
      exec("UPDATE judgments SET state='not_run', reason='중지로 실행하지 않음' WHERE run_id=? AND state IN ('pending','judging')", id);
      setRun(id, { status: 'stopped', stop: { ...stop, accepted_at: Date.now() }, ended_at: Date.now(), stage: '' });
      store.event(id, 'status', { status: 'stopped', stop }); refreshCounts(id); changed(id); pumpQueue();
      return getRun(id);
    }
    setRun(id, { status: 'stopping', stop });
    store.event(id, 'stop_requested', stop);
    const ctx = live.get(id);
    if (ctx) { ctx.stop = true; for (const ac of ctx.aborts) ac.abort(); kick(ctx); }
    changed(id);
    return getRun(id);
  }

  // ---------- 본 루프 ----------
  async function drive(ctx) {
    const id = ctx.id;
    let r = getRun(id); const snap = withKeyOverrides(snapshotOf(r), J(r.settings, {})), settings = J(r.settings, {});
    const tc = Math.max(1, Math.min(16, settings.target_concurrency || 2)), jc = Math.max(1, Math.min(32, settings.judge_concurrency || 4));
    ctx.callMax = jc;   // 다중 채점: 모델 호출 동시 수도 같은 설정으로
    const lim = settings.limits || {};
    // 이어서 실행(2026-11-26): 상한은 이번에 이어서 쓸 양 — 이어서 시작할 때의 누적 호출 수를 빼고 센다. 시간도 이어서 시작한 때부터
    const base = settings.resume_base || {}, t0 = settings.resumed_at || r.started_at || Date.now();
    const usedJ = () => ctx.judgeCalls - (base.judge_calls || 0);
    ctx.quotaCfg = settings.on_judge_quota || {};
    const crits = new Map(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', id).map((x) => [x.criterion_key, J(x.body, {})]));
    const sampleCache = new Map();
    const sampleOf = (sid) => { if (!sampleCache.has(sid)) { const x = get('SELECT body FROM run_samples WHERE run_id=? AND sample_id=?', id, sid); sampleCache.set(sid, x ? J(x.body, {}) : null); } return sampleCache.get(sid); };
    const minGap = snap.target && snap.target.config && snap.target.config.rps ? 1000 / snap.target.config.rps : 0;
    if (ctx.stage === STAGES.recover) await sleep(300);
    for (;;) {
      r = getRun(id);
      if (!r) return;
      if (r.status === 'stopping') ctx.stop = true;
      // 한도: 시간·대상 호출·채점 호출
      if (!ctx.stop) {
        const elapsed = (Date.now() - t0) / 1000;
        const counts = J(r.counts, {});
        let why = '';
        if (lim.max_duration_s && elapsed > lim.max_duration_s) why = `실행 시간 상한 ${lim.max_duration_s}초 도달`;
        else if (lim.max_target_calls && (counts.target_calls || 0) - (base.target_calls || 0) >= lim.max_target_calls && get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state='pending'", id).n) why = `대상 호출 상한 ${lim.max_target_calls}회 도달`;
        else if (lim.max_judge_calls && usedJ() >= lim.max_judge_calls && !ctx.judgePause && get("SELECT COUNT(*) n FROM judgments WHERE run_id=? AND state='pending'", id).n) why = `채점 호출 상한 ${lim.max_judge_calls}회 도달`;
        if (why) { requestStop(id, 'system', why, 'limit'); continue; }
      }
      if (ctx.stop) {
        for (const ac of ctx.aborts) ac.abort();
        exec("UPDATE attempts SET state='not_started', note='중지로 시작하지 않음' WHERE run_id=? AND state='pending'", id);
        exec("UPDATE judgments SET state='not_run', reason='중지로 채점하지 않음' WHERE run_id=? AND state='pending'", id);
        if (!J(r.stop, {}).accepted_at) setRun(id, { stop: { ...J(r.stop, {}), accepted_at: Date.now() } });
        if (ctx.inflightT || ctx.inflightJ) { setStage(ctx, 'waiting', `중지 중 — 진행 중 요청 ${ctx.inflightT + ctx.inflightJ}건 정리`); await wait(ctx, 500); continue; }
        exec("UPDATE judgments SET state='not_run', reason='중지로 채점하지 않음' WHERE run_id=? AND state IN ('pending','judging')", id);
        refreshCounts(id);
        setRun(id, { status: 'stopped', ended_at: Date.now(), stage: '', stage_note: '' });
        store.event(id, 'status', { status: 'stopped' });
        return;
      }
      // 대상 배정
      const now = Date.now();
      if (ctx.waitUntil > now) setStage(ctx, ctx.waitKind || 'retry', `${Math.ceil((ctx.waitUntil - now) / 1000)}초 후 재전송`);
      while (ctx.inflightT < tc && !ctx.stop && !ctx.targetHold && ctx.waitUntil <= Date.now()) {
        if (minGap && Date.now() - ctx.lastSend < minGap) { setStage(ctx, 'rate', `초당 ${snap.target.config.rps}회 한도`); break; }
        // 이어지는 대화(conv=1)는 같은 문항·회차의 앞 턴이 응답한 뒤에만 보낸다(문항끼리는 병렬)
        const a = get(`SELECT * FROM attempts a WHERE a.run_id=? AND a.state='pending' AND (COALESCE(a.conv,0)=0 OR COALESCE(a.seq,1)<=1
          OR EXISTS (SELECT 1 FROM attempts p WHERE p.run_id=a.run_id AND p.sample_id=a.sample_id AND p.rep=a.rep AND p.seq=a.seq-1 AND p.state='responded')) ORDER BY rowid LIMIT 1`, id);
        if (!a) break;
        exec("UPDATE attempts SET state='sending', lease=?, started_at=COALESCE(started_at, ?) WHERE id=? AND state='pending'", S({ worker: WORKER, at: Date.now() }), Date.now(), a.id);
        ctx.inflightT++; ctx.lastSend = Date.now();
        setStage(ctx, 'sending', `샘플 ${a.sample_id}${a.prompt_id ? ` · ${a.prompt_id}` : ''} (${a.rep}회차)`);
        sendAttempt(ctx, store.rowAttempt(a), snap, sampleOf(a.sample_id)).catch((e) => log.error('[eval] 시도 오류', e)).finally(() => { ctx.inflightT--; changed(id); kick(ctx); });
      }
      // 채점 배정
      // 채점 공급자 한도 초과로 일시정지 중이어도 규칙만으로 정해지는 판정은 계속 처리한다(규칙 v2·예전 규칙 통과) — LLM이 필요한 판정은 대기로 돌아가고 다시 배정하지 않음
      const triedJ = () => S([...(ctx.pauseTried || [])]);
      while (ctx.inflightJ < jc && !ctx.stop) {
        if (lim.max_judge_calls && usedJ() >= lim.max_judge_calls) break;
        const j = get("SELECT j.* FROM judgments j JOIN attempts a ON a.id=j.attempt_id WHERE j.run_id=? AND j.state='pending' AND a.state='responded' AND j.id NOT IN (SELECT value FROM json_each(?)) ORDER BY j.rowid LIMIT 1", id, triedJ());
        if (!j) break;
        exec("UPDATE judgments SET state='judging' WHERE id=? AND state='pending'", j.id);
        ctx.inflightJ++;
        judgeOne(ctx, store.rowJudgment(j), snap, crits.get(j.criterion_key), sampleOf(j.sample_id)).catch((e) => log.error('[eval] 채점 오류', e)).finally(() => { ctx.inflightJ--; changed(id); kick(ctx); });
      }
      // 묶음 판정: 그 문항의 시도가 모두 끝나면(보낼 것·보내는 중 없음) 채점
      const BREADY = "j.run_id=? AND j.bundle=1 AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.run_id=j.run_id AND a.sample_id=j.sample_id AND a.state IN ('pending','sending'))";
      while (ctx.inflightJ < jc && !ctx.stop) {
        if (lim.max_judge_calls && usedJ() >= lim.max_judge_calls) break;
        const j = get(`SELECT j.* FROM judgments j WHERE ${BREADY} AND j.state='pending' AND j.id NOT IN (SELECT value FROM json_each(?)) ORDER BY j.rowid LIMIT 1`, id, triedJ());
        if (!j) break;
        exec("UPDATE judgments SET state='judging' WHERE id=? AND state='pending'", j.id);
        ctx.inflightJ++;
        judgeBundle(ctx, store.rowJudgment(j), snap, crits.get(j.criterion_key), sampleOf(j.sample_id)).catch((e) => { log.error('[eval] 묶음 채점 오류', e); exec("UPDATE judgments SET state='done', verdict='error', reason=? WHERE id=? AND state='judging'", `채점 오류: ${e.message}`, j.id); }).finally(() => { ctx.inflightJ--; changed(id); kick(ctx); });
      }
      const pendingA = get("SELECT COUNT(*) n FROM attempts WHERE run_id=? AND state IN ('pending','sending')", id).n;
      const readyJ = get("SELECT COUNT(*) n FROM judgments j JOIN attempts a ON a.id=j.attempt_id WHERE j.run_id=? AND j.state IN ('pending','judging') AND a.state='responded'", id).n
        + get(`SELECT COUNT(*) n FROM judgments j WHERE ${BREADY} AND j.state IN ('pending','judging')`, id).n;
      // 채점 공급자 한도 초과(2026-11-26): 채점을 멈추고, 진행 중 호출이 끝나면(대상 호출 계속이면 보낼 것도 다 보낸 뒤) '일시정지'. 남은 판정은 대기 그대로(판정 불가로 채우지 않음)
      const untried = ctx.judgePause ? get("SELECT COUNT(*) n FROM judgments j JOIN attempts a ON a.id=j.attempt_id WHERE j.run_id=? AND j.state='pending' AND a.state='responded' AND j.id NOT IN (SELECT value FROM json_each(?))", id, triedJ()).n
        + get(`SELECT COUNT(*) n FROM judgments j WHERE ${BREADY} AND j.state='pending' AND j.id NOT IN (SELECT value FROM json_each(?))`, id, triedJ()).n : 0;
      if (ctx.judgePause && !ctx.inflightJ && !ctx.inflightT && (ctx.targetHold || !pendingA) && !untried) {
        exec("UPDATE judgments SET state='pending' WHERE run_id=? AND state='judging'", id);
        refreshCounts(id);
        setRun(id, { status: 'paused', ended_at: Date.now(), stage: '', stage_note: '', pause: ctx.judgePause });
        store.event(id, 'status', { status: 'paused', pause: ctx.judgePause });
        return;
      }
      if (ctx.judgePause) setStage(ctx, 'quota', ctx.targetHold ? `진행 중 요청 ${ctx.inflightT + ctx.inflightJ}건 정리 후 일시정지` : `대상 호출은 계속 — 남은 대상 호출 ${pendingA}건 뒤 일시정지`);
      if (!ctx.inflightT && !ctx.inflightJ && !pendingA && !readyJ) break;
      if (ctx.judgePause) { /* 위 단계 표시 그대로 */ }
      else if (ctx.inflightT && ctx.waitUntil <= Date.now()) setStage(ctx, 'waiting', `진행 중 요청 ${ctx.inflightT}건`);
      else if (!ctx.inflightT && ctx.inflightJ) setStage(ctx, 'judging', `진행 중 채점 ${ctx.inflightJ}건`);
      else if (!ctx.inflightT && !ctx.inflightJ && readyJ) setStage(ctx, 'judge_wait', `채점 대기 ${readyJ}건`);
      refreshCounts(id);
      await wait(ctx, 250);
    }
    // 마무리: 아직 남은 판정(대상이 응답하지 않은 시도)은 미실행
    exec("UPDATE judgments SET state='not_run', reason=COALESCE(reason,'대상 오류로 미실행') WHERE run_id=? AND state IN ('pending','judging')", id);
    const c = refreshCounts(id);
    const hasErr = c.target_errors || c.unknown || c.verdicts.error || c.not_run;
    // 채점 오류만 다시 채점한 세션(2026-11-26): 원래 중지·일시정지였고 아직 보내지 않은 시도·미실행 판정이 남았으면 원래 상태로 되돌린다(이어서 실행할 수 있게)
    const sess = J(getRun(id).settings, {}).session || {};
    const back = sess.kind === 'rejudge' && ['stopped', 'paused'].includes(sess.prev_status) && (c.not_started || c.not_run) ? sess.prev_status : null;
    const fin = back || (hasErr ? 'completed_with_errors' : 'completed');
    setRun(id, { status: fin, ended_at: Date.now(), stage: '', stage_note: '' });
    store.event(id, 'status', { status: fin, ...(sess.kind ? { session: sess.kind } : {}) });
  }

  // 묶음 문항의 시도 → 그 프롬프트의 입력(입력 하나인 문항은 샘플 그대로)
  function promptSample(sample, a) {
    if (!a.prompt_id || !B.isBundle(sample)) return sample;
    const it = B.plan(sample).items.find((x) => x.id === a.prompt_id);
    return { ...sample, input: it ? it.input : sample.input };
  }
  // 이어지는 대화: 같은 문항·회차의 앞 턴들 [{ input, output_text, output }]
  function historyFor(runId, a) {
    return all("SELECT a.prompt_id, a.seq, r.normalized FROM attempts a JOIN responses r ON r.id=a.response_id WHERE a.run_id=? AND a.sample_id=? AND a.rep=? AND a.seq<? AND a.state='responded' ORDER BY a.seq", runId, a.sample_id, a.rep, a.seq || 1)
      .map((x) => { const o = J(x.normalized, {}); return { prompt_id: x.prompt_id, seq: x.seq, output_text: typeof o.text === 'string' ? o.text : JSON.stringify(o.structured ?? ''), output: o }; });
  }

  // ---------- 대상 호출 한 건(재시도 포함) ----------
  async function sendAttempt(ctx, a, snap, sample) {
    const id = ctx.id, target = snap.target, cfg = target.config || {};
    const policy = snap.policy || {};
    const secrets = store.secrets.get(target.id);
    const retryAllowed = target.kind !== 'demo' && cfg.retry_transient !== false && ((cfg.side_effects || 'none') === 'none' || !!cfg.idempotency_header);
    let tries = a.tries || 0, trans = a.transmissions || [];
    for (;;) {
      if (ctx.stop) { exec("UPDATE attempts SET state='not_started', note='중지로 미전송' WHERE id=? AND state='sending'", a.id); return; }
      const ac = new AbortController(); ctx.aborts.add(ac);
      const tid = newId('tx'); tries++;
      trans = [...trans, { id: tid, n: tries, at: Date.now() }];
      exec('UPDATE attempts SET tries=?, transmissions=? WHERE id=?', tries, S(trans), a.id);
      if (!target.demo) store.addUsage(snap.org_id, { target_calls: 1 });
      let res;
      try { res = await A.callTarget(target, promptSample(sample, a), { signal: ac.signal, secrets, policy, attemptKey: a.id, history: a.conv ? historyFor(id, a).map((h) => ({ ...h, input: promptSample(sample, { prompt_id: h.prompt_id }).input })) : null }); }
      finally { ctx.aborts.delete(ac); }
      trans[trans.length - 1] = { ...trans[trans.length - 1], status: res.status || null, ms: res.ms || null, error: res.error ? res.error.type : null };
      exec('UPDATE attempts SET transmissions=?, http_status=?, request_capture=? WHERE id=?', S(trans), res.status || null, S(res.request_capture || null), a.id);
      if (res.ok) {
        const rid = newId('resp');
        const late = ctx.stop ? 1 : 0;
        exec('INSERT INTO responses VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rid, snap.org_id, id, a.id, res.raw, E.hashOf(res.raw || ''), S(res.normalized), res.status, res.service_version || '미확인', res.ms || 0, late, Date.now());
        if (late) {
          exec("UPDATE attempts SET state='late', response_id=?, ended_at=?, note='중지 후 도착 — 보존 · 판정 집합에서 제외' WHERE id=?", rid, Date.now(), a.id);
          exec("UPDATE judgments SET state='not_run', reason='중지 후 도착한 응답이라 채점하지 않음' WHERE attempt_id=? AND state='pending'", a.id);
        } else {
          exec("UPDATE attempts SET state='responded', response_id=?, ended_at=?, error=NULL WHERE id=?", rid, Date.now(), a.id);
          exec('UPDATE judgments SET response_id=? WHERE attempt_id=?', rid, a.id);
        }
        return;
      }
      const err = res.error;
      if (err.type === 'cancelled') {
        const st = err.sent ? 'unknown' : 'not_started';
        exec('UPDATE attempts SET state=?, error=?, ended_at=?, note=? WHERE id=?', st, S(err), Date.now(), err.sent ? '요청 취소 전송, 외부 처리 여부 미확인' : '중지로 미전송', a.id);
        exec("UPDATE judgments SET state='not_run', reason=? WHERE attempt_id=? AND state='pending'", err.sent ? '중지 — 대상 결과 불명으로 미실행' : '중지로 미실행', a.id);
        return;
      }
      const canRetry = tries < 3 && retryAllowed && (err.retryable || err.retryable_network || (err.type === 'timeout' && ((cfg.side_effects || 'none') === 'none' || cfg.idempotency_header)));
      if (canRetry && !ctx.stop) {
        const delay = Math.min(120000, err.type === 'rate_limit' && cfg.retry_wait_429_ms != null ? Math.max(cfg.retry_wait_429_ms, err.retry_after || 0) : err.retry_after != null ? err.retry_after : 1000 * 2 ** (tries - 1) + Math.floor(Math.random() * 400));
        ctx.waitUntil = Math.max(ctx.waitUntil, Date.now() + delay); ctx.waitKind = err.type === 'rate_limit' ? 'rate' : 'retry';
        store.event(id, 'retry', { attempt: a.id, sample_id: a.sample_id, reason: err.message, try: tries, delay_ms: delay });
        await new Promise((r) => { const t = setTimeout(r, delay); const iv = setInterval(() => { if (ctx.stop) { clearTimeout(t); clearInterval(iv); r(); } }, 200); setTimeout(() => clearInterval(iv), delay + 50); });
        continue;
      }
      exec("UPDATE attempts SET state='error', error=?, ended_at=? WHERE id=?", S({ ...err, tries }), Date.now(), a.id);
      if (a.conv) exec("UPDATE attempts SET state='not_started', note='앞 턴 실패로 미전송' WHERE run_id=? AND sample_id=? AND rep=? AND seq>? AND state='pending'", id, a.sample_id, a.rep, a.seq || 1);
      exec("UPDATE judgments SET state='not_run', reason='대상 오류로 미실행' WHERE attempt_id=? AND state='pending'", a.id);
      store.event(id, 'attempt_error', { attempt: a.id, sample_id: a.sample_id, type: err.type, message: err.message, tries });
      return;
    }
  }

  // 저장 전: 형식 탐지로 걸린 값 가림(사유·근거·단계) + 미결정 규칙 사유. 걸린 값·미결정이 없으면 그대로
  const clean = (j, v, note) => { const mk = j.scrub || ((x) => x); return { ...v, reason: v.reason == null && !note ? v.reason : `${mk(v.reason || '')}${note}`, evidence: mk(v.evidence), stages: mk(v.stages), meta: v.meta && v.meta.missing ? { ...v.meta, missing: mk(v.meta.missing) } : v.meta }; };
  // ---------- 판정 한 건 ----------
  const callOf = (x) => (x && x.call ? { call: x.call } : {});   // 공식 API 세 곳의 호출 기록(다른 연결은 없음 — 예전 기록 그대로)
  const abstained = (res) => { const reason = PV.abstainReason(res.abstain); return { verdict: 'not_evaluable', reason, abstain_reason: reason, evidence: [] }; };
  async function judgeOne(ctx, j, snap, crit, sample) {
    const exec = ctx.add ? () => {} : store.run;   // 채점 모델 추가: 판정 행은 건드리지 않고 council이 임시 표에만 적는다
    const resp = get('SELECT normalized, raw_hash FROM responses WHERE id=?', j.response_id);
    const output = resp ? J(resp.normalized, {}) : null;
    const rv = refView(snap, sample, (sample.checks || []).find((c) => `${c.criterion_id}@${c.criterion_version}` === j.criterion_key) || { criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} });
    const check = rv.check; sample = rv.sample;
    const meta = { method: crit.method, criterion_hash: crit.hash, response_hash: resp && resp.raw_hash };
    let note = '';   // 정규식 시간 제한으로 미결정인 규칙 — 판정 사유 뒤에 붙임
    const finish = (v0) => {
      const v = clean(j, v0, note);
      exec("UPDATE judgments SET state='done', verdict=?, reason=?, evidence=?, stages=?, meta=?, created_at=? WHERE id=?", v.verdict, v.reason, S(v.evidence || []), S(v.stages || []), S({ ...meta, ...(v.meta || {}) }), Date.now(), j.id);
    };
    if (!output) return finish({ verdict: 'error', reason: '참조할 응답이 없음' });
    const stages = [];
    let sig = null, hints = [];
    if ((crit.method === 'rule' || crit.method === 'hybrid') && R2.isV2(crit.rule)) {
      // 규칙 v2: not_evaluable → fail → pass → review 규칙이 먼저 판정하고, 정해지지 않으면 LLM(걸린 hint를 '규칙 신호'로)
      const x = R2.evaluate(crit.rule, { output, input: sample.input || {}, ...rv.rc });
      stages.push({ stage: 'rule', version: 2, decided_by: x.decided_by, verdict: x.verdict || null, matched: x.matched, hints: x.hints.map((h) => h.id), results: x.results, ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      Object.assign(meta, { decided_by: x.decided_by, rule_matched: x.matched, rule_hints: x.hints.map((h) => h.id), ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      j.scrub = x.scrub;   // 형식 탐지로 걸린 값은 판정·모델별 판정 기록에 가려서만(2026-12-08)
      if (x.decided) return finish({ verdict: x.verdict, reason: x.reason, evidence: x.evidence, stages });
      note = x.undecided_note || '';
      if (crit.method === 'rule') return finish({ verdict: x.held ? 'review_required' : 'not_evaluable', reason: x.held ? '정규식 시간 제한 초과로 규칙 판정을 내리지 않음 — 사람 확인 필요' : '규칙으로 정해지지 않음(규칙 판정 기준 — LLM 없음)', evidence: [], stages });
      hints = x.hints;
    } else if (crit.method === 'rule' || crit.method === 'hybrid') {
      const r = E.applyRule(crit, check, output);
      stages.push({ stage: 'rule', ...r });
      if (crit.method === 'rule') return finish({ ...r, stages });
      if (r.verdict === 'pass') return finish({ verdict: 'pass', reason: `규칙 통과: ${r.reason}`, evidence: r.evidence, stages });
      if (r.verdict === 'not_evaluable') return finish({ verdict: 'not_evaluable', reason: `규칙 적용 불가: ${r.reason}`, evidence: [], stages });
    }
    // 규칙 신호 = 확인 결과(규칙 전용값으로 계산한 사실, 2026-12-05 2차) + 걸린 hint. 확인 결과가 없으면 예전과 같은 글
    sig = R2.signals({ hints, rule: rv.rule, output, input: sample.input || {} });
    // LLM — 채점 모델이 둘 이상이면 다중 채점(모델마다 독립 판정 → 규칙으로 최종 판정). 하나면 아래 예전 경로 그대로(모델별 판정 기록만 더함)
    if (judgesOf(snap).length > 1 || ctx.add) {
      const v = await council(ctx, j, snap, '', (jg) => msgsSingle(snap, crit, check, sample, output, A.masker(jg), sig), (raw) => E.verifyJudge(raw, output), { criterion: crit, check, sample, output }, instrVer(snap, 'single', crit));
      if (v.paused) return backToPending(j, ctx);
      if (v.cancelled) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
      stages.push(v.stage);
      return finish({ verdict: v.verdict, reason: v.reason, evidence: v.evidence, stages, meta: v.meta });
    }
    const judge = snap.judge;
    if (!judge) return finish({ verdict: 'error', reason: '채점 모델이 설정되지 않음', stages });
    const mask = A.masker(judge);
    const msgs = msgsSingle(snap, crit, check, sample, output, mask, sig);
    const jmeta = { judge_id: judge.id, judge_name: judge.name, provider: judge.provider, model: (judge.config && judge.config.model) || judge.provider, instruction_version: instrVer(snap, 'single', crit), instruction_hash: instrHash(snap, 'single', crit), payload_hash: E.hashOf(msgs.user), masking: mask ? { rules: (judge.config.masking || []).length, version: judge.config.masking_version || '1' } : null };
    let formatRetries = 0, httpRetries = 0, lastErr = '';
    for (;;) {
      if (ctx.stop) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
      if (ctx.judgePause) return backToPending(j, ctx);
      const ac = new AbortController(); ctx.aborts.add(ac);
      let res;
      try {
        ctx.judgeCalls++;
        await keyAcquire(judge); const ended = callStart(ctx, judge);
        try { res = await A.callJudge(judge, msgs, { signal: ac.signal, secrets: store.secrets.get(judge.secret_owner || judge.key_id || judge.id), policy: snap.policy || {}, criterion: crit, check, sample, output }); }
        finally { ended(); keyRelease(judge); }
        if (!judge.demo) store.addUsage(snap.org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
        quotaOk(judge);
      } catch (e) {
        if (!judge.demo && e.type !== 'judge_config' && e.type !== 'cancelled') store.addUsage(snap.org_id, { judge_calls: 1, unmetered_judge_calls: 1 });
        if (e.type === 'cancelled') { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
        lastErr = e.message;
        if (quotaHit(ctx, judge, e)) return backToPending(j, ctx);
        if (e.retryable && httpRetries < JUDGE_RETRY_MAX) { httpRetries++; store.event(j.run_id, 'judge_retry', { judgment: j.id, judge_id: judge.id, judge: judge.display_name || judge.name, reason: e.message, try: httpRetries }); if (await retryPause(ctx, judge, e, httpRetries)) continue; if (ctx.judgePause) return backToPending(j, ctx); }
        const msg = retryMsg(e, httpRetries);
        stages.push({ stage: 'llm', verdict: 'error', reason: msg });
        saveVote(j, '', judge, { verdict: 'error', reason: msg, error: msg }, instrVer(snap, 'single', crit), { tries: httpRetries, call: e.call });
        return finish({ verdict: 'error', reason: `채점 오류: ${msg}`, stages, meta: { judge: { ...jmeta, ...callOf(e) }, tries: formatRetries + httpRetries + 1, retries: httpRetries } });
      } finally { ctx.aborts.delete(ac); }
      if (res.abstain) {   // 공급자 거절·출력 상한·본문 없음(2026-12-08): 재시도 없이 판정 불가
        const v = abstained(res);
        saveVote(j, '', judge, v, instrVer(snap, 'single', crit), { model: res.model, usage: res.usage, ms: res.ms, tries: httpRetries, call: res.call });
        stages.push({ stage: 'llm', verdict: v.verdict, reason: v.reason });
        return finish({ ...v, stages, meta: { judge: { ...jmeta, model: res.model, ...callOf(res) }, usage: res.usage, ms: res.ms, tries: formatRetries + httpRetries + 1 } });
      }
      const v = E.verifyJudge(res.text, output);
      if (v.formatError) {
        lastErr = v.formatError;
        if (formatRetries < 1) { formatRetries++; continue; }
        stages.push({ stage: 'llm', verdict: 'error', reason: `채점 응답 형식 오류: ${lastErr}` });
        saveVote(j, '', judge, { verdict: 'error', error: `채점 응답 형식 오류: ${lastErr}` }, instrVer(snap, 'single', crit), { model: res.model, call: res.call });
        return finish({ verdict: 'error', reason: `채점 응답 형식 오류(1회 재시도 후): ${lastErr}`, stages, meta: { judge: { ...jmeta, model: res.model, ...callOf(res) }, tries: formatRetries + 1 } });
      }
      saveVote(j, '', judge, { verdict: v.verdict, reason: v.reason, evidence: v.evidence }, instrVer(snap, 'single', crit), { model: res.model, usage: res.usage, ms: res.ms, tries: httpRetries, call: res.call });
      stages.push({ stage: 'llm', verdict: v.verdict, model_verdict: v.model_verdict, reason: v.reason, missing: v.missing });
      return finish({ verdict: v.verdict, reason: v.reason, evidence: v.evidence, stages, meta: { judge: { ...jmeta, model: res.model, ...callOf(res) }, usage: res.usage, ms: res.ms, missing: v.missing, model_verdict: v.model_verdict, unverified: v.unverified, tries: formatRetries + httpRetries + 1 } });
    }
  }

  // ---------- 채점 지침(2026-11-24): 실행 스냅샷의 지침(개별·일괄)이 있으면 그 본문과 새 출력 보기, 없으면(지난 실행) 예전 고정 지침 1.0.0 ----------
  // 기준 전용 지침(2026-11-24): 스냅샷 지침이 있는 실행(1.1.0 이후)에서만 기준의 judge_instr_<kind>가 덮어쓴다. 응답 형식 설명은 snap.response_format
  const insOf = (snap, kind, crit) => (snap.instructions && snap.instructions[kind] ? I.forCriterion(kind, snap.instructions[kind], crit) : null);
  const instrVer = (snap, kind, crit) => (insOf(snap, kind, crit) ? insOf(snap, kind, crit).version : kind === 'bundle' ? B.JUDGE_BUNDLE_VERSION : E.JUDGE_INSTRUCTION_VERSION);
  const instrHash = (snap, kind, crit) => (insOf(snap, kind, crit) ? insOf(snap, kind, crit).hash : kind === 'bundle' ? B.JUDGE_BUNDLE_HASH : E.JUDGE_INSTRUCTION_HASH);
  const extraOf = (snap) => (snap.response_format ? { response_format: snap.response_format } : {});
  // 채점참고정보(2026-12-05): 스냅샷에 ref가 있는 실행(이날 이후)은 유효값으로 — 규칙은 유효값 전부, 채점 요청 <reference>는 LLM 채점 주입값만(<parameters> 없음).
  //   ref가 없는 지난 실행은 예전 그대로(연결 매개변수 + 문항 reference)
  function refView(snap, sample, check) {
    if (!snap.ref) return { check, sample, rc: { reference: sample.reference || {}, params: check.parameters || {} }, ref2: false, rule: {} };
    const eff = RF.effective(sample, check, snap.ref, check.criterion_id).values, sp = RF.split(eff, snap.ref.fields);
    return { check: { criterion_id: check.criterion_id, criterion_version: check.criterion_version, parameters: eff }, sample: { ...sample, reference: sp.llm }, rc: { reference: eff, params: eff }, ref2: true, rule: sp.rule };   // rule = 규칙 전용값(확인 결과 계산용, 2026-12-05 2차)
  }
  const ref2Of = (snap) => (snap.ref ? { ref2: true } : {});
  // sig = 규칙 v2의 걸린 hint(2026-12-02) — '규칙 신호' 칸으로
  function msgsSingle(snap, crit, check, sample, output, mask, sig = null) { const ins = insOf(snap, 'single', crit); const m = E.judgeMessages(crit, check, sample, output, mask, ins ? I.judgeView : undefined, { ...ref2Of(snap), ...(ins ? extraOf(snap) : {}), ...(sig ? { rule_signals: sig } : {}) }); return ins ? { system: sig ? ins.system : I.withoutSignals(ins.system), user: m.user } : m; }   // 규칙 신호가 없으면 지침의 신호 설명 두 군데를 뺌(1.3.0, 2026-12-02)
  function msgsBundle(snap, crit, check, sample, pl, outputs, mask, sig = null) { const ins = insOf(snap, 'bundle', crit); const m = B.judgeMessagesBundle(crit, check, sample, pl, outputs, mask, ins ? I.judgeView : undefined, { ...ref2Of(snap), ...(ins ? extraOf(snap) : {}), ...(sig ? { rule_signals: sig } : {}) }); return ins ? { system: sig ? ins.system : I.withoutSignals(ins.system), user: m.user } : m; }

  // ---------- 채점 호출 재시도·공급자 키 동시 호출 상한(2026-11-24 지시) ----------
  //   429·일시적 5xx·연결 끊김(callJudge가 retryable로 표시)이면 Retry-After(최대 60초)를 따르고, 없으면 2·4·8·16·30초 뒤 다시 — 최대 5회.
  //   기다리는 동안은 호출 자리를 내놓는다. 끝내 실패하면 그때 기권(사유 'HTTP 429 — 재시도 n회 후 실패'), 재시도 횟수는 모델별 판정에 남긴다.
  const JUDGE_RETRY_MAX = 5, BACKOFF_S = [2, 4, 8, 16, 30];
  async function retryWait(ctx, e, n) {
    // 공식 API 세 곳(e.jitter)은 공급자가 알린 시간을 10분까지 그대로 기다리고, 없으면 지수 대기에 조금씩 어긋난 시간을 더한다
    const ms = e.retry_after != null ? Math.min(e.jitter ? 600000 : 60000, Math.max(0, e.retry_after)) : BACKOFF_S[Math.min(n, BACKOFF_S.length) - 1] * 1000 + (e.jitter ? Math.floor(Math.random() * 1000) : 0);
    const until = Date.now() + ms;
    while (Date.now() < until) { if (ctx.stop || ctx.judgePause) return false; await sleep(Math.min(250, until - Date.now())); }
    return !ctx.stop && !ctx.judgePause;
  }
  const retryMsg = (e, n) => (n ? `${e.message} — 재시도 ${n}회 후 실패` : e.message);
  // 공급자 키 동시 호출 상한: 같은 키를 쓰는 채점 모델들의 호출 합(이 서버 안의 모든 실행)이 키의 '동시 호출 상한'(기본 2)을 넘지 않게. 키 없는 예전 모델은 제한 없음(예전 그대로)
  const keySlots = new Map();
  function keyAcquire(jg) {
    const kid = jg && jg.key_id; if (!kid) return Promise.resolve();
    const s = keySlots.get(kid) || { n: 0, q: [] }; keySlots.set(kid, s);
    const max = Math.max(1, Number(jg.key_concurrency) || 2);
    if (s.n < max) { s.n++; return Promise.resolve(); }
    return new Promise((r) => s.q.push(r));
  }
  function keyRelease(jg) {
    const kid = jg && jg.key_id; if (!kid) return;
    const s = keySlots.get(kid); if (!s) return;
    if (s.q.length) s.q.shift()(); else s.n = Math.max(0, s.n - 1);
  }

  // ---------- 채점 공급자 한도 초과 → 실행 일시정지(2026-11-26 지시) ----------
  //   같은 공급자 키(키 없는 예전 모델은 그 모델)에서 429가 끊김 없이 이어지면(성공 한 번이면 0으로) 재시도를 멈추고 실행을 일시정지한다.
  //   본문이 한도·쿼터 초과로 보이면 QUOTA_N번, 그냥 429면 ANY_N번 연속일 때. 실행 설정 on_judge_quota.off = true면 예전처럼 재시도 후 기권.
  //   그 호출의 판정은 표를 남기지 않고 대기로 되돌린다(판정 불가로 채우지 않음). 대상 호출은 on_judge_quota.target = 'pause'면 같이 멈춘다(기본: 계속).
  const QUOTA_N = 3, ANY_N = 30;
  const QUOTA_RE = /quota|insufficient|billing|credit|usage[ _-]?limit|daily|per[ _-]?day|tokens? per day|한도|사용량|할당/i;
  const keyStreak = new Map();   // 공급자 키 → 연속 429 수(이 서버의 모든 실행)
  const keyOf = (jg) => (jg && (jg.key_id || jg.id)) || '';
  function quotaOk(jg) { keyStreak.delete(keyOf(jg)); }
  function quotaHit(ctx, jg, e) {
    const out = !!e && e.branch === 'quota';   // 공식 API 세 곳: 오류 칸이 잔액·지출 한도 소진을 알림 → 한 번에 일시정지
    if (ctx.judgePause) return !!e && (e.status === 429 || out);
    if (!e || (e.status !== 429 && !out) || (ctx.quotaCfg && ctx.quotaCfg.off)) return false;
    const k = keyOf(jg), n = (keyStreak.get(k) || 0) + 1; keyStreak.set(k, n);
    const quota = e.branch ? out : QUOTA_RE.test(String(e.body || ''));   // 공식 API는 문구 글자로 가르지 않는다
    if (!out && !(quota ? n >= QUOTA_N : n >= ANY_N)) return false;
    ctx.judgePause = { kind: 'judge_quota', key_id: jg.key_id || null, key_name: jg.key_name || null, judge_id: jg.id, judge_name: jg.name, http_status: e.status, body: String(e.body || '').slice(0, 800), ...(e.branch ? { error_type: e.error_type, error_code: e.error_code } : {}), quota_like: quota, consecutive: n, at: Date.now(),
      target: (ctx.quotaCfg && ctx.quotaCfg.target) === 'pause' ? 'pause' : 'continue' };
    if (ctx.judgePause.target === 'pause') ctx.targetHold = true;
    store.event(ctx.id, 'judge_quota', ctx.judgePause);
    kick(ctx);
    return true;
  }
  // 일시정지 중에 대기로 돌린 판정은 기억해 다시 배정하지 않는다(그사이 규칙만으로 정해지는 판정은 계속 처리 — 2026-12-02)
  function backToPending(j, ctx) { exec("UPDATE judgments SET state='pending' WHERE id=? AND state='judging'", j.id); if (ctx && ctx.judgePause) (ctx.pauseTried || (ctx.pauseTried = new Set())).add(j.id); }
  // 이어서 실행 때 바꾼 공급자 키(같은 모델을 다른 키로): 실행 설정 judge_keys = { 모델 id: {key_id, key_name, key_concurrency, provider, config(주소 칸)} } — 스냅샷은 그대로 두고 메모리에서만 덮는다
  function withKeyOverrides(snap, settings) {
    const ov = settings.judge_keys; if (!ov || !Object.keys(ov).length) return snap;
    const apply = (jg) => { const o = jg && ov[jg.id]; if (!o) return jg; return { ...jg, name: o.name || jg.name, config: { ...(jg.config || {}), ...(o.config || {}) }, key_id: o.key_id, secret_owner: o.key_id, key_name: o.key_name, key_concurrency: o.key_concurrency || 2 }; };
    return { ...snap, judge: apply(snap.judge), ...(Array.isArray(snap.judges) ? { judges: snap.judges.map(apply) } : {}) };
  }

  // ---------- 다중 채점(2026-11-24) ----------
  const judgesOf = (snap) => (Array.isArray(snap.judges) && snap.judges.length ? snap.judges : snap.judge ? [snap.judge] : []);
  // 채점 모델 호출 동시 수 = 실행의 '채점 동시 호출'(judge_concurrency) — 판정 수가 아니라 모델 호출 수로 센다
  function slotAcquire(ctx) { const max = ctx.callMax || 4; ctx.callN = ctx.callN || 0; if (ctx.callN < max) { ctx.callN++; return Promise.resolve(); } return new Promise((r) => (ctx.callQ = ctx.callQ || []).push(r)); }
  function slotRelease(ctx) { const q = ctx.callQ || []; if (q.length) q.shift()(); else ctx.callN = Math.max(0, (ctx.callN || 1) - 1); }
  // 모델별 판정 한 줄(표·사유·근거·기권 사유·토큰·시간)
  function saveVote(j, part, jg, res0, instr, extra = {}) {
    const T = j.add_id ? 'judge_add_votes' : 'judge_votes';
    const res = j.scrub ? { ...res0, reason: j.scrub(res0.reason), evidence: j.scrub(res0.evidence), ...(res0.error ? { error: j.scrub(res0.error) } : {}) } : res0;
    const vt = C.voteOf(res.error ? { error: res.error } : res);
    exec(`INSERT INTO ${T} (id, run_id, judgment_id, part, judge_id, judge_name, provider, model, instruction_version, vote, model_verdict, reason, evidence, abstain_reason, input_tokens, output_tokens, ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      newId('vote'), j.run_id, j.id, part || '', jg.id, jg.name, jg.provider, extra.model || (jg.config && (jg.config.model || jg.config.deployment)) || jg.provider, instr, vt.vote, res.verdict || (res.error ? 'error' : null),
      res.reason || res.error || null, S((res.evidence || []).slice(0, 10)), vt.abstain_reason || null, (extra.usage || {}).input_tokens ?? null, (extra.usage || {}).output_tokens ?? null, extra.ms ?? null, Date.now());
    if (extra.call) exec(`UPDATE ${T} SET call_info=? WHERE id=(SELECT id FROM ${T} WHERE judgment_id=? AND judge_id=? AND part=? ORDER BY rowid DESC LIMIT 1)`, S(extra.call), j.id, jg.id, part || '');
    if (extra.tries) exec(`UPDATE ${T} SET tries=? WHERE id=(SELECT id FROM ${T} WHERE judgment_id=? AND judge_id=? AND part=? ORDER BY rowid DESC LIMIT 1)`, extra.tries, j.id, jg.id, part || '');
    if (j.add_id) exec('UPDATE judge_add_votes SET add_id=? WHERE id=(SELECT id FROM judge_add_votes WHERE judgment_id=? AND judge_id=? AND part=? ORDER BY rowid DESC LIMIT 1)', j.add_id, j.id, jg.id, part || '');
    return vt;
  }
  // 고른 모델마다 같은 입력으로 독립 판정(병렬) → 모델별 판정 저장. 최종 판정은 정하지 않는다(verdict 'multi' — 집계 방식별 결과는 multi.js가 읽을 때 계산, 2026-12-08). 반환 { cancelled } 또는 { verdict, reason, evidence, stage, meta }
  async function council(ctx, j, snap, part, msgsFor, verify, callArgs, instr = E.JUDGE_INSTRUCTION_VERSION) {
    const js = judgesOf(snap);
    // 이어서 실행·채점 오류 다시 채점(2026-11-26): 이 판정·부분에 이미 있는 유효한 표(채점 오류 기권이 아닌 것)는 다시 부르지 않고 그대로 쓴다
    const have = new Map((ctx.add ? all("SELECT * FROM judge_add_votes WHERE add_id=? AND judgment_id=? AND COALESCE(part,'')=? ORDER BY rowid", j.add_id, j.id, part || '') : all("SELECT * FROM judge_votes_cur WHERE run_id=? AND judgment_id=? AND COALESCE(part,'')=?", j.run_id, j.id, part || ''))
      .filter((v) => v.model_verdict && v.model_verdict !== 'error').map((v) => [v.judge_id, v]));
    const results = await Promise.all(js.map(async (jg) => {
      const old = have.get(jg.id);
      if (old) return { jg, reused: old, r: { verdict: old.model_verdict, reason: old.reason, ...(old.abstain_reason ? { abstain_reason: old.abstain_reason } : {}), evidence: J(old.evidence, []), meta: { model: old.model, reused: true } } };
      const msgs = msgsFor(jg);
      const r = await llmOnce(ctx, snap, msgs, callArgs, verify, jg);
      if (r.verdict) trk(ctx, jg).unsaved.set(`${j.id}#${part || ''}`, r.verdict);
      return { jg, r };
    }));
    for (const jg of js) trk(ctx, jg).unsaved.delete(`${j.id}#${part || ''}`);   // 여기서부터 저장까지 끊김 없이 이어짐
    if (ctx.add) for (const { jg, r } of results) addStreak(ctx, jg, r);
    if (results.some((x) => x.r.cancelled) && !ctx.add) return { cancelled: true };
    // 한도 초과로 멈춤: 받은 유효 표만 남기고(이어서 실행 때 그대로 씀) 판정은 대기로 되돌린다
    if (results.some((x) => x.r.paused || x.r.cancelled)) {
      for (const { jg, r, reused } of results) if (!reused && !r.paused && r.verdict && r.verdict !== 'error') saveVote(j, part, jg, { verdict: r.verdict, reason: r.reason, evidence: r.evidence, abstain_reason: r.abstain_reason }, instr, { model: r.meta && r.meta.model, usage: r.meta && r.meta.usage, ms: r.meta && r.meta.ms, tries: r.meta && r.meta.retries, call: r.meta && r.meta.call });
      if (ctx.add) ctx.left.add(j.id);
      return { paused: true };
    }
    const votes = results.map(({ jg, r, reused }) => {
      const res = r.verdict === 'error' ? { verdict: 'error', error: r.reason } : { verdict: r.verdict, reason: r.reason, evidence: r.evidence, abstain_reason: r.abstain_reason };
      const vt = reused ? C.voteOf(res) : saveVote(j, part, jg, res, instr, { model: r.meta && r.meta.model, usage: r.meta && r.meta.usage, ms: r.meta && r.meta.ms, tries: r.meta && r.meta.retries, call: r.meta && r.meta.call });
      return { jg, r, ...vt, model_verdict: res.verdict };
    });
    const counts = C.counts(votes);
    const evidence = [...votes].sort((x, y) => (y.vote === 'fail') - (x.vote === 'fail')).flatMap((v) => (v.r.evidence || []).map((e) => ({ ...e, judge: v.jg.name }))).slice(0, 20);
    const reason = `모델별 판정: 실패 ${counts.fail} · 통과 ${counts.pass} · 검토 필요 ${counts.review} · 판정 불가 ${counts.abstain} (채점 모델 ${js.length}개)`;
    return { verdict: 'multi', reason, evidence,
      stage: { stage: 'council', verdict: 'multi', counts, ...(part ? { part } : {}), votes: votes.map((v) => ({ judge: v.jg.name, vote: v.vote })) },
      meta: { council: { n: js.length, counts, judges: js.map((x) => ({ id: x.id, name: x.name, provider: x.provider })) }, judge: { judge_id: js[0].id, judge_name: js[0].name, provider: js[0].provider, model: `모델 ${js.length}개(다중 채점)`, instruction_version: instr } } };
  }

  // ---------- LLM 판정 한 번(재시도 포함) — 묶음 판정이 쓴다 ----------
  // 반환 { cancelled } 또는 { verdict, reason, evidence, stage, meta }
  async function llmOnce(ctx, snap, msgs, callArgs, verify, judgeArg) {
    const judge = judgeArg || snap.judge;
    let formatRetries = 0, httpRetries = 0;
    for (;;) {
      if (ctx.stop) return { cancelled: true };
      if (ctx.judgePause) return { paused: true };
      const ac = new AbortController(); ctx.aborts.add(ac);
      let res;
      try {
        ctx.judgeCalls++;
        await slotAcquire(ctx); await keyAcquire(judge); const ended = callStart(ctx, judge);
        try { res = await A.callJudge(judge, msgs, { signal: ac.signal, secrets: store.secrets.get(judge.secret_owner || judge.key_id || judge.id), policy: snap.policy || {}, ...callArgs }); }
        finally { ended(); keyRelease(judge); slotRelease(ctx); }
        if (!judge.demo) store.addUsage(snap.org_id, res.usage ? { judge_calls: 1, input_tokens: res.usage.input_tokens || 0, output_tokens: res.usage.output_tokens || 0 } : { judge_calls: 1, unmetered_judge_calls: 1 });
        quotaOk(judge);
      } catch (e) {
        if (!judge.demo && e.type !== 'judge_config' && e.type !== 'cancelled') store.addUsage(snap.org_id, { judge_calls: 1, unmetered_judge_calls: 1 });
        if (e.type === 'cancelled') return { cancelled: true };
        if (quotaHit(ctx, judge, e)) return { paused: true };
        if (e.retryable && httpRetries < JUDGE_RETRY_MAX) { httpRetries++; store.event(ctx.id, 'judge_retry', { judge_id: judge.id, judge: judge.display_name || judge.name, reason: e.message, try: httpRetries }); if (await retryPause(ctx, judge, e, httpRetries)) continue; if (ctx.judgePause) return { paused: true }; }
        const msg = retryMsg(e, httpRetries);
        return { verdict: 'error', reason: `채점 오류: ${msg}`, evidence: [], stage: { stage: 'llm', verdict: 'error', reason: msg }, meta: { tries: formatRetries + httpRetries + 1, retries: httpRetries, ...callOf(e) } };
      } finally { ctx.aborts.delete(ac); }
      if (res.abstain) {
        const v = abstained(res);
        return { ...v, stage: { stage: 'llm', verdict: v.verdict, reason: v.reason }, meta: { model: res.model, usage: res.usage, ms: res.ms, tries: formatRetries + httpRetries + 1, retries: httpRetries, ...callOf(res) } };
      }
      const v = verify(res.text);
      if (v.formatError) {
        if (formatRetries < 1) { formatRetries++; continue; }
        return { verdict: 'error', reason: `채점 응답 형식 오류(1회 재시도 후): ${v.formatError}`, evidence: [], stage: { stage: 'llm', verdict: 'error', reason: `채점 응답 형식 오류: ${v.formatError}` }, meta: { model: res.model, tries: formatRetries + 1, ...callOf(res) } };
      }
      return { verdict: v.verdict, reason: v.reason, evidence: v.evidence, stage: { stage: 'llm', verdict: v.verdict, model_verdict: v.model_verdict, reason: v.reason, missing: v.missing },
        meta: { model: res.model, usage: res.usage, ms: res.ms, missing: v.missing, model_verdict: v.model_verdict, unverified: v.unverified, tries: formatRetries + httpRetries + 1, retries: httpRetries, ...callOf(res) } };
    }
  }

  // ---------- 묶음 판정(문항 × 기준 1건) ----------
  //   together: 응답 묶음 전체를 한 번에(비교 규칙 → 규칙만, hybrid는 규칙 통과면 끝, 아니면 LLM 묶음)
  //   each: 응답마다 판정 → 실패 하나라도 있으면 실패. 부분 판정은 stages에 남긴다(문항 1건으로 셈)
  //   응답 하나라도 오류·미전송이면 '판정 불가'(호출 오류를 서비스 실패로 세지 않음, 2026-11-24 지시 3)
  async function judgeBundle(ctx, j, snap, crit, sample) {
    const exec = ctx.add ? () => {} : store.run;
    let note = '';
    const finish = (v0) => { const v = clean(j, v0, note); exec("UPDATE judgments SET state='done', verdict=?, reason=?, evidence=?, stages=?, meta=?, response_ids=?, created_at=? WHERE id=?",
      v.verdict, v.reason, S(v.evidence || []), S(v.stages || []), S(v.meta || {}), S(v.response_ids || []), Date.now(), j.id); };
    const pl = B.plan(sample), anchor = B.anchorOf(pl);
    const check0 = (sample.checks || []).find((c) => `${c.criterion_id}@${c.criterion_version}` === j.criterion_key) || { criterion_id: crit.criterion_id, criterion_version: crit.version, parameters: {} };
    const mode = B.judgeModeFor(sample, check0) || 'together';
    const rv = refView(snap, sample, check0), check = rv.check; sample = rv.sample;
    const atts = all('SELECT * FROM attempts WHERE run_id=? AND sample_id=? ORDER BY rep, seq', j.run_id, j.sample_id);
    const byItem = new Map(pl.items.map((x) => [x.id, x]));
    const outputs = atts.map((a) => {
      const it = byItem.get(a.prompt_id) || {};
      const resp = a.state === 'responded' && a.response_id ? get('SELECT id, normalized, raw_hash FROM responses WHERE id=?', a.response_id) : null;
      return { prompt_id: a.prompt_id, label: it.label || '', anchor: !!it.anchor, seq: a.seq, rep: a.rep, input: it.input || {}, status: resp ? 'ok' : (a.state === 'not_started' ? 'not_sent' : 'error'),
        output: resp ? J(resp.normalized, {}) : null, error: resp ? undefined : ((J(a.error, null) || {}).message || a.note || a.state), response_id: resp ? resp.id : null };
    });
    const response_ids = outputs.map((o) => o.response_id).filter(Boolean);
    const meta = { method: crit.method, criterion_hash: crit.hash, judge_mode: mode, prompt_mode: pl.mode, repeat: pl.repeat, prompts: pl.items.length, anchor, outputs: outputs.length };
    const bad = outputs.filter((o) => o.status !== 'ok');
    if (!outputs.length) return finish({ verdict: 'not_evaluable', reason: '보낸 시도가 없음', meta, response_ids });
    if (bad.length) return finish({ verdict: 'not_evaluable', reason: `응답 ${outputs.length}건 중 ${bad.length}건이 오류·미전송이라 일괄 판정할 수 없음(대상 호출 오류 — 서비스 실패로 세지 않음): ${bad.slice(0, 5).map((o) => `${B.tag(o)} ${o.error || o.status}`).join(' / ')}`, meta, response_ids, stages: bad.map((o) => ({ stage: 'target', prompt_id: o.prompt_id, rep: o.rep, verdict: 'not_evaluable', reason: o.error || o.status })) });
    const stages = [];
    const judge = snap.judge, mask = judge ? A.masker(judge) : null;
    const jmetaBase = judge ? { judge_id: judge.id, judge_name: judge.name, provider: judge.provider, model: (judge.config && judge.config.model) || judge.provider } : null;
    let sig = null, hints = [];
    if (mode === 'together' && (crit.method === 'rule' || crit.method === 'hybrid') && R2.isV2(crit.rule)) {
      // 규칙 v2(2026-12-02): 프롬프트별 경로·any_prompt·all_prompts·all_equal·set_overlap_empty·prefix_conflict
      const x = R2.evaluate(crit.rule, { outputs: outputs.map((o) => ({ prompt_id: o.prompt_id, rep: o.rep, anchor: o.anchor, input: o.input, output: o.output })), input: sample.input || {}, ...rv.rc });
      stages.push({ stage: 'rule', version: 2, decided_by: x.decided_by, verdict: x.verdict || null, matched: x.matched, hints: x.hints.map((h) => h.id), results: x.results, ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      Object.assign(meta, { decided_by: x.decided_by, rule_matched: x.matched, rule_hints: x.hints.map((h) => h.id), ...(x.detector_version ? { detector_version: x.detector_version } : {}) });
      j.scrub = x.scrub;   // 형식 탐지로 걸린 값은 판정·모델별 판정 기록에 가려서만(2026-12-08)
      if (x.decided) return finish({ verdict: x.verdict, reason: x.reason, evidence: [], stages, meta, response_ids });
      note = x.undecided_note || '';
      if (crit.method === 'rule') return finish({ verdict: x.held ? 'review_required' : 'not_evaluable', reason: x.held ? '정규식 시간 제한 초과로 규칙 판정을 내리지 않음 — 사람 확인 필요' : '규칙으로 정해지지 않음(규칙 판정 기준 — LLM 없음)', stages, meta, response_ids });
      hints = x.hints;
    }
    if (mode === 'together') sig = R2.signals({ hints, rule: rv.rule, outputs, input: sample.input || {} });   // 확인 결과는 프롬프트·회차마다(2026-12-05 2차)
    if (mode === 'together') {
      if ((crit.method === 'rule' || crit.method === 'hybrid') && !R2.isV2(crit.rule)) {
        const r = B.applyRuleBundle(crit, check, outputs, anchor);
        if (r) {
          stages.push({ stage: 'rule', ...r });
          if (crit.method === 'rule' || r.verdict === 'pass' || r.verdict === 'not_evaluable') return finish({ ...r, reason: crit.method === 'hybrid' ? `규칙 ${r.verdict === 'pass' ? '통과' : '적용 불가'}: ${r.reason}` : r.reason, stages, meta, response_ids });
        } else {
          // 비교 규칙이 아닌 규칙은 묶음에서 응답마다 적용해 하나라도 실패면 실패(규칙은 응답 하나를 보도록 만든 것이므로)
          const parts = outputs.map((o) => ({ o, r: E.applyRule(crit, check, o.output) }));
          const vs = parts.map((x) => x.r.verdict), agg = E.sampleVerdict(vs);
          parts.forEach((x) => stages.push({ stage: 'rule', prompt_id: x.o.prompt_id, rep: x.o.rep, verdict: x.r.verdict, reason: x.r.reason }));
          if (crit.method === 'rule' || agg === 'pass') return finish({ verdict: agg || 'not_evaluable', reason: `응답 ${outputs.length}건에 규칙 적용: ${summarize(vs)}`, evidence: parts.flatMap((x) => (x.r.evidence || []).map((e) => ({ ...e, prompt_id: x.o.prompt_id, rep: x.o.rep }))).slice(0, 20), stages, meta, response_ids });
        }
      }
      if (!judge) return finish({ verdict: 'error', reason: '채점 모델이 설정되지 않음', stages, meta, response_ids });
      // 다중 채점: 일괄 판정이면 모델마다 1번
      if (judgesOf(snap).length > 1 || ctx.add) {
        const cv = await council(ctx, j, snap, '', (jg) => msgsBundle(snap, crit, check, sample, pl, outputs, A.masker(jg), sig), (raw) => B.verifyJudgeBundle(raw, outputs), { criterion: crit, check, sample, output: null, outputs }, instrVer(snap, 'bundle', crit));
        if (cv.paused) return backToPending(j, ctx);
        if (cv.cancelled) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
        stages.push(cv.stage);
        return finish({ verdict: cv.verdict, reason: cv.reason, evidence: cv.evidence, stages, meta: { ...meta, ...cv.meta }, response_ids });
      }
      const msgs = msgsBundle(snap, crit, check, sample, pl, outputs, mask, sig);
      const jmeta = { ...jmetaBase, instruction_version: instrVer(snap, 'bundle', crit), instruction_hash: instrHash(snap, 'bundle', crit), payload_hash: E.hashOf(msgs.user) };
      const v = await llmOnce(ctx, snap, msgs, { criterion: crit, check, sample, output: null, outputs }, (raw) => B.verifyJudgeBundle(raw, outputs));
      if (v.paused) return backToPending(j, ctx);
      if (v.cancelled) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
      saveVote(j, '', judge, v.verdict === 'error' ? { verdict: 'error', error: v.reason } : v, instrVer(snap, 'bundle', crit), v.meta || {});
      const { call, ...vmeta } = v.meta;
      stages.push(v.stage);
      return finish({ verdict: v.verdict, reason: v.reason, evidence: v.evidence, stages, meta: { ...meta, judge: { ...jmeta, model: v.meta.model || jmeta.model, ...(call ? { call } : {}) }, ...vmeta }, response_ids });
    }
    // each — 응답마다(지금 방식의 판정) → 문항 판정
    const parts = [];
    for (const o of outputs) {
      if (ctx.stop) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
      let r = null;
      if (crit.method === 'rule' || crit.method === 'hybrid') {
        r = E.applyRule(crit, check, o.output);
        if (crit.method === 'hybrid' && r.verdict === 'fail') r = null;   // 조건부: 규칙 실패면 LLM
      }
      if (!r) {
        if (!judge) r = { verdict: 'error', reason: '채점 모델이 설정되지 않음' };
        else {
          const ps = { ...sample, input: o.input }, partKey = `${o.prompt_id || 'p1'}#${o.rep}`;
          // 다중 채점: 개별 판정이면 프롬프트·회차마다 모델 수만큼
          const v = judgesOf(snap).length > 1 || ctx.add
            ? await council(ctx, j, snap, partKey, (jg) => msgsSingle(snap, crit, check, ps, o.output, A.masker(jg)), (raw) => E.verifyJudge(raw, o.output), { criterion: crit, check, sample: ps, output: o.output }, instrVer(snap, 'single', crit))
            : await llmOnce(ctx, snap, msgsSingle(snap, crit, check, ps, o.output, mask), { criterion: crit, check, sample: ps, output: o.output }, (raw) => E.verifyJudge(raw, o.output));
          if (v.paused) return backToPending(j, ctx);
          if (v.cancelled) { exec("UPDATE judgments SET state='not_run', reason='중지로 채점 취소', stages=? WHERE id=?", S(stages), j.id); return; }
          if (judgesOf(snap).length <= 1 && !ctx.add) saveVote(j, partKey, judge, v.verdict === 'error' ? { verdict: 'error', error: v.reason } : v, instrVer(snap, 'single', crit), v.meta || {});
          r = { verdict: v.verdict, reason: v.reason, evidence: v.evidence, ...(v.stage && v.stage.stage === 'council' ? { council: v.stage } : {}) };
        }
      }
      parts.push({ o, r });
      stages.push({ stage: 'part', prompt_id: o.prompt_id, rep: o.rep, verdict: r.verdict, reason: r.reason, evidence: (r.evidence || []).slice(0, 5), ...(r.council ? { council: { counts: r.council.counts } } : {}) });
    }
    const vs = parts.map((x) => x.r.verdict), agg = vs.includes('multi') ? 'multi' : E.sampleVerdict(vs) || 'not_evaluable';
    const failed = parts.filter((x) => x.r.verdict === 'fail');
    return finish({ verdict: agg, reason: `응답 ${parts.length}건을 하나씩 판정: ${summarize(vs)}${failed.length ? ` — 실패 ${failed.slice(0, 5).map((x) => B.tag(x.o)).join(', ')}` : ''}`,
      evidence: (failed.length ? failed : parts).flatMap((x) => (x.r.evidence || []).map((e) => ({ ...e, prompt_id: x.o.prompt_id, rep: x.o.rep }))).slice(0, 20), stages,
      meta: { ...meta, ...(judge ? { judge: { ...jmetaBase, instruction_version: instrVer(snap, 'single', crit), instruction_hash: instrHash(snap, 'single', crit) } } : {}) }, response_ids });
  }
  const summarize = (vs) => Object.entries(vs.reduce((m, v) => ((m[v] = (m[v] || 0) + 1), m), {})).map(([k, n]) => `${E.VERDICT_KO[k] || k} ${n}`).join(' · ');

  // ---------- 채점 모델 추가(2026-12-09 지시, addjudge.js) ----------
  //   끝난 실행의 판정을 같은 응답·평가기준·지침·채점참고정보로 judgeOne·judgeBundle에 다시 태우되 고른 모델만 부르고, 답은 임시 표에만 적는다. 다 끝나면 AJ.merge가 실행에 붙인다
  const saveAdd = (ctx, patch) => { Object.assign(ctx.add, patch, { calls: ctx.judgeCalls }); exec('UPDATE runs SET judge_add=? WHERE id=?', S(ctx.add), ctx.id); };
  // 같은 모델이 재시도까지 끝낸 채점 오류를 연달아 내면 더 부르지 않고 일시정지(기본 5건)
  function addStreak(ctx, jg, r) {
    if (r.paused || r.cancelled || (r.meta && r.meta.reused)) return; const n = r.verdict === 'error' ? (ctx.streak.get(jg.id) || 0) + 1 : 0; ctx.streak.set(jg.id, n);
    if (n && n >= ctx.add.settings.stop_errors && !ctx.judgePause) { ctx.judgePause = { kind: 'judge_errors', key_id: jg.key_id || null, key_name: jg.key_name || null, judge_id: jg.id, judge_name: jg.name, http_status: null, body: String(r.reason || '').slice(0, 800), consecutive: n, at: Date.now() }; store.event(ctx.id, 'judge_errors', ctx.judgePause); kick(ctx); }
  }
  function startAdd(id) {
    if (adds.has(id)) return; const r = getRun(id), add = r && J(r.judge_add, null); if (!add || !AJ.BUSY.includes(add.status)) return;
    const ctx = { id, add, stop: add.status === 'stopping', aborts: new Set(), inflightJ: 0, wakeFn: null, judgeCalls: add.calls || 0, callMax: add.settings.judge_concurrency, quotaCfg: add.settings.on_judge_quota || {}, streak: new Map(), left: new Set() };
    adds.set(id, ctx);
    driveAdd(ctx, r).catch((e) => { log.error('[eval] 채점 모델 추가 오류', id, e); saveAdd(ctx, { status: 'stopped', stop: { kind: 'system', reason: `시스템 오류: ${e.message}`, at: Date.now() } }); }).finally(() => { adds.delete(id); changed(id); pumpQueue(); });
  }
  function stopAdd(id, stop) {
    const ctx = adds.get(id);
    if (ctx) { ctx.stop = true; saveAdd(ctx, { status: 'stopping', stop }); for (const ac of ctx.aborts) ac.abort(); kick(ctx); }
    else { const add = J(getRun(id).judge_add, null); if (add) exec('UPDATE runs SET judge_add=? WHERE id=?', S({ ...add, status: 'stopped', stop }), id); }
    changed(id);
  }
  async function driveAdd(ctx, r) {
    const id = ctx.id, add = ctx.add, snap = { ...snapshotOf(r), judge: add.judges[0], judges: add.judges }, lim = add.settings.limits, t0 = add.session_at, base = add.session_calls || 0;
    const crits = new Map(all('SELECT criterion_key, body FROM run_criteria WHERE run_id=?', id).map((x) => [x.criterion_key, J(x.body, {})])), parts = new Map(); for (const u of AJ.units(store, id)) { if (!parts.has(u.judgment_id)) parts.set(u.judgment_id, []); parts.get(u.judgment_id).push(u.part); }
    const sampleOf = (sid) => J((get('SELECT body FROM run_samples WHERE run_id=? AND sample_id=?', id, sid) || {}).body, {}), queue = AJ.pendingOf(store, id, add);
    // 답이 적히지 않은 (부분, 모델)은 채점 오류로 — 실행 당시와 규칙 결과가 달라 채점 요청을 만들지 못한 경우 등. 조용히 빠뜨리지 않는다
    const fill = (j, why) => { const have = AJ.staged(store, add.id); for (const p of parts.get(j.id)) for (const g of add.judges) if (!have.has(AJ.ukey(j.id, p, g.id))) saveVote(j, p, g, { verdict: 'error', error: `채점 오류: ${why}` }, null); };
    for (;;) {
      const over = ctx.stop ? '' : lim.max_duration_s && Date.now() - t0 > lim.max_duration_s * 1000 ? `시간 상한 ${lim.max_duration_s}초 도달` : lim.max_judge_calls && ctx.judgeCalls - base >= lim.max_judge_calls && queue.length ? `채점 호출 상한 ${lim.max_judge_calls}회 도달` : '';
      if (over) stopAdd(id, { kind: 'limit', by: 'system', reason: over, at: Date.now() });
      if ((ctx.stop || ctx.judgePause) && !ctx.inflightJ) {
        saveAdd(ctx, ctx.stop ? { status: 'stopped' } : { status: 'paused', pause: ctx.judgePause }); store.event(id, 'judge_add_status', { status: add.status, pause: ctx.judgePause, stop: add.stop }); return;
      }
      while (!ctx.stop && !ctx.judgePause && queue.length && ctx.inflightJ < ctx.callMax && !(lim.max_judge_calls && ctx.judgeCalls - base >= lim.max_judge_calls)) {
        const j = { ...store.rowJudgment(get('SELECT * FROM judgments WHERE id=?', queue.shift())), add_id: add.id }; ctx.inflightJ++;
        (j.bundle ? judgeBundle : judgeOne)(ctx, j, snap, crits.get(j.criterion_key), sampleOf(j.sample_id)).then(() => { if (!ctx.left.has(j.id) && !ctx.stop) fill(j, '규칙 결과가 실행 당시와 달라 채점 요청 없음'); }, (e) => { log.error('[eval] 추가 채점 오류', e); fill(j, e.message); }).finally(() => { ctx.inflightJ--; changed(id); kick(ctx); });
      }
      if (!queue.length && !ctx.inflightJ && !ctx.stop && !ctx.judgePause) break;
      saveAdd(ctx, {}); await wait(ctx, 500);
    }
    AJ.merge(store, id, ctx.judgeCalls);
  }

  // ---------- 복구(서버 시작 시) ----------
  function recover() {
    for (const x of all("SELECT id, judge_add FROM runs WHERE json_extract(judge_add,'$.status') IN ('running','stopping')")) if (!adds.has(x.id)) { store.event(x.id, 'judge_add_recovered', { worker: WORKER }); startAdd(x.id); }
    const rs = all("SELECT * FROM runs WHERE status IN ('running','stopping','queued')");
    for (const r of rs) {
      // 이 프로세스에서 이미 돌고 있는 실행은 건드리지 않는다(2026-11-24 고침: 켠 직후 만든 실행의 '채점 중' 판정을 대기로 돌려 같은 판정을 두 번 채점하던 문제)
      if (live.has(r.id)) continue;
      const snap = snapshotOf(r), cfg = (snap.target && snap.target.config) || {};
      const resendOk = snap.target && (snap.target.kind === 'demo' || cfg.idempotency_header);
      const stuck = all("SELECT id FROM attempts WHERE run_id=? AND state='sending'", r.id);
      for (const a of stuck) {
        if (resendOk && r.status !== 'stopping') exec("UPDATE attempts SET state='pending', note='작업자 재시작 — 멱등 키로 재전송' WHERE id=?", a.id);
        else {
          exec("UPDATE attempts SET state='unknown', ended_at=?, note='요청 전송 후 기록 끊김 — 결과 불명(자동 재전송 안 함)', error=? WHERE id=?", Date.now(), S({ type: 'unknown', message: '작업자 중단으로 결과 불명' }), a.id);
          exec("UPDATE judgments SET state='not_run', reason='대상 결과 불명으로 미실행' WHERE attempt_id=? AND state IN ('pending','judging')", a.id);
        }
      }
      exec("UPDATE judgments SET state='pending' WHERE run_id=? AND state='judging'", r.id);
      store.event(r.id, 'recovered', { stuck: stuck.length, worker: WORKER });
      if (r.status === 'running' || r.status === 'stopping') start(r.id, true);
    }
    pumpQueue();
  }

  return { startAdd, stopAdd, addLive, orgActive, start, judgeLive, pumpQueue, requestStop, recover, refreshCounts, isLive: (id) => live.has(id), STAGES };
}

module.exports = { createRunner, STAGES };
