'use strict';
// evaluate/judgeprog.js — 채점 진행(2026-12-08 지시): 끝난 채점 호출 ÷ 예정 채점 호출, 채점 모델마다.
//
// 세는 법(판정 하나에 모델마다 1건 — 재시도는 따로 센다)
//   끝남 = 저장된 모델별 판정(judge_votes_cur) + 답은 왔지만 같은 판정의 다른 모델을 기다리느라 아직 저장 전인 것(runner 메모리)
//   예정 = 끝난 판정이 실제로 받은 모델별 판정 + 아직 안 끝난 LLM·조건부 판정. 조건부 기준이 규칙으로 정해지면 그만큼 준다(그래서 막대는 뒤로 가지 않는다)
//   아직 안 끝난 판정의 채점 오류 표는 다시 받을 것이라 끝난 것으로 세지 않는다
//   미실행: 중지로 못 한 것은 예정에 남기고(중지된 실행이 100%로 보이지 않게), 대상 오류·범위 밖은 뺀다
// 저장하는 것은 없다. 화면이 이미 부르는 실행 상세·목록 응답에 함께 실어 보낸다(새 요청 없음).
const MV = require('./multi.js');
const LIVE = ['queued', 'running', 'stopping'];
const llmKeys = new WeakMap();   // store → Map(실행 id → LLM·조건부 기준 키) — 실행의 기준 사본은 바뀌지 않음
function llmOf(store, runId) {
  if (!llmKeys.has(store)) llmKeys.set(store, new Map()); const m = llmKeys.get(store);
  if (!m.has(runId)) { if (m.size > 500) m.clear(); const c = store.all("SELECT criterion_key k, json_extract(body,'$.method') m FROM run_criteria WHERE run_id=?", runId), of = (f) => new Set(c.filter(f).map((x) => x.k)); m.set(runId, { llm: of((x) => x.m !== 'rule'), hybrid: of((x) => x.m === 'hybrid') }); }
  return m.get(runId);
}
// run = store.rowRun(행), live = runner.judgeLive(실행 id)(돌고 있을 때만), targetEta = 대상 응답이 끝날 예상 시각
function judgeProgress(store, run, snap, live = null, targetEta = null, now = Date.now()) {
  if (run.mode === 'historical') return null;
  const { llm, hybrid } = llmOf(store, run.id), st = run.settings || {}, STOP = "(j.state='not_run' AND COALESCE(j.reason,'') LIKE '중지%')";
  const J = { total: 0, done: 0, pending: 0, not_run: 0 }; let open = 0, skipped = 0, cond = 0;
  for (const x of store.all(`SELECT criterion_key k, state s, ${STOP} stop, COUNT(*) n FROM judgments j WHERE run_id=? GROUP BY 1, 2, 3`, run.id)) {
    J.total += x.n; J[x.s === 'done' ? 'done' : x.s === 'not_run' ? 'not_run' : 'pending'] += x.n;
    if (x.s === 'not_run' && !x.stop) skipped += x.n; else if (x.s !== 'done' && llm.has(x.k)) { open += x.n; if (hybrid.has(x.k)) cond += x.n; }
  }
  if (!J.total) return null;
  const blank = () => ({ saved: 0, early: 0, error: 0, none: 0, ms: 0, msn: 0, last: 0 }), by = new Map(), of = (id) => { if (!by.has(id)) by.set(id, blank()); return by.get(id); };
  for (const v of store.all(`SELECT v.judge_id id, j.state='done' done, (j.state='not_run' AND NOT ${STOP}) skip, v.model_verdict mv, COUNT(*) n, SUM(v.ms) ms, COUNT(v.ms) msn, MAX(v.created_at) last FROM judge_votes_cur v JOIN judgments j ON j.id=v.judgment_id WHERE v.run_id=? GROUP BY 1, 2, 3, 4`, run.id)) {
    const o = of(v.id), err = !v.mv || v.mv === 'error'; o.ms += v.ms || 0; o.msn += v.msn; o.last = Math.max(o.last, v.last || 0);
    if (v.skip || (!v.done && err)) continue;
    o[v.done ? 'saved' : 'early'] += v.n; if (err) o.error += v.n; else if (v.mv === 'not_evaluable') o.none += v.n;
  }
  // 모델별 판정을 남기기 전(2026-11-24 전) 실행은 끝난 채점 호출 수를 알 수 없어 판정 수로 본다
  const noVotes = !by.size && J.done > 0 && !!store.get("SELECT 1 FROM judgments WHERE run_id=? AND state='done' AND json_extract(meta,'$.judge') IS NOT NULL LIMIT 1", run.id);
  const pause = run.pause || (live && live.pause) || null, snapJ = MV.snapJudges(snap), keyOf = (g) => ((st.judge_keys || {})[g.id] || g).key_id || null;
  const retry = store.all("SELECT json_extract(data,'$.judge_id') id, json_extract(data,'$.judge') name, COUNT(*) n FROM run_events WHERE run_id=? AND type='judge_retry' GROUP BY 1, 2", run.id), short = (s) => String(s || '').split(' · ')[0];
  // 아직 실행에 붙지 않은(추가 중·취소한) 모델의 재시도는 빼고, 재시도 이유별로도 센다
  const ids = new Set(snapJ.map((g) => g.id)), mineR = (x) => !x.id || ids.has(x.id), kinds = {};
  for (const x of store.all("SELECT json_extract(data,'$.judge_id') id, json_extract(data,'$.reason') why, COUNT(*) n FROM run_events WHERE run_id=? AND type='judge_retry' GROUP BY 1, 2", run.id)) if (mineR(x)) { const h = /HTTP (\d+)/.exec(x.why || ''), k = h ? `HTTP ${h[1]}` : /연결 오류/.test(x.why || '') ? '연결 오류' : '그 밖'; kinds[k] = (kinds[k] || 0) + x.n; }
  const models = snapJ.map((g, i) => {
    const o = by.get(g.id) || blank(), L = (live && live.models[g.id]) || { calling: 0, oldest: 0, retrying: 0, unsaved: [], last: 0 };
    const planned = o.saved + open, done = Math.min(planned, o.saved + o.early + L.unsaved.length), avg = o.msn ? Math.round(o.ms / o.msn) : null, wait = L.calling ? now - L.oldest : 0;
    return { id: g.id, no: i + 1, name: (g.model_rule && g.model_rule.known && g.model_rule.name) || short(g.name), model: (g.config || {}).model || (g.config || {}).deployment || '', planned, done, pct: planned ? done / planned : null,
      error: o.error + L.unsaved.filter((x) => x === 'error').length, none: o.none + L.unsaved.filter((x) => x === 'not_evaluable').length,
      retries: retry.filter((x) => (x.id ? x.id === g.id : short(x.name) === short(g.name))).reduce((n, x) => n + x.n, 0),
      calling: L.calling, retrying: L.retrying, wait_ms: wait, slow: L.calling > 0 && wait > Math.max(60000, 3 * (avg || 0)), ms_avg: avg, last_at: Math.max(o.last, L.last) || null,
      pause: pause && done < planned ? (pause.judge_id === g.id ? 'cause' : pause.key_id && keyOf(g) === pause.key_id ? 'same_key' : 'wait') : null };
  });
  const sum = (k) => models.reduce((n, x) => n + x[k], 0), planned = sum('planned'), done = sum('done'), jAll = J.total - skipped;
  const out = { basis: planned && !noVotes ? 'calls' : 'judgments', calls: { planned, done }, may_drop: cond > 0, judgments: J, pct: planned && !noVotes ? done / planned : jAll ? J.done / jAll : 0, error: sum('error'), none: sum('none'), retries: retry.filter(mineR).reduce((n, x) => n + x.n, 0), retry_kinds: kinds, models, remain_ms: null, pause: pause ? { key_name: pause.key_name || null, judge_name: short(pause.judge_name), judge_id: pause.judge_id, at: pause.at, settling: !run.pause } : null };
  // 예상 남은 시간: 이번 실행(이어서 실행이면 그때부터)의 최근 채점 속도 — 멈춰 있으면 시간이 늘어난다. 대상 응답이 더 늦게 끝날 것 같으면 그쪽
  if (run.status === 'running' && !pause && J.pending) {
    const t = store.all('SELECT created_at t FROM judge_votes WHERE run_id=? AND created_at>=? ORDER BY rowid DESC LIMIT 60', run.id, st.resumed_at || run.started_at || 0).map((x) => x.t);
    const eta = planned > done && t.length >= 5 ? (planned - done) / (t.length / Math.max(1, now - t[t.length - 1])) : null;
    if (eta != null) out.remain_ms = Math.round(Math.max(eta, targetEta ? targetEta - now : 0));
  }
  return out;
}
module.exports = { judgeProgress, LIVE };
