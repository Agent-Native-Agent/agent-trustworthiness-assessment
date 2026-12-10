'use strict';
// 온톨로지 규칙 검사(2026-11-21 지시 "나" — 적어 두고 실제 데이터도 검사).
// 규칙 선언은 work-ontology.js의 rules(같은 id). 여기서는 지금 그래프(projection 목록)와 요청 기록(attempts.request_capture)을 본다.
// 반환: 규칙마다 { id, label, desc, on, shacl, checked(검사한 수), bad(어긴 수), unknown(확인 못 한 수), unknownWhy, examples:[{id,name,why}] (최대 30) }
const path = require('path');
const ONTO_FILE = process.env.ANA_WORK_ONTOLOGY || path.join(__dirname, '..', 'work-ontology.js');
const MAX_EX = 30;

function declared() {
  try { delete require.cache[require.resolve(ONTO_FILE)]; return require(ONTO_FILE).rules || []; } catch { return []; }
}

function leaves(v, out = []) {
  if (typeof v === 'string') { if (v.trim().length >= 4) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => leaves(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => leaves(x, out));
  return out;
}

function checkRules(L, store) {
  const { all, J } = store;
  const byId = (l) => new Map((l || []).map((x) => [x.id, x]));
  const items = byId(L.eval_items), prompts = byId(L.eval_prompts), resps = byId(L.eval_responses), runs = byId(L.eval_runs), crits = byId(L.eval_criteria);
  const results = L.eval_results || [];
  const C = {};
  const mk = (id) => (C[id] = { checked: 0, bad: 0, unknown: 0, unknownWhy: {}, examples: [] });
  const bad = (r, x, why) => { r.bad++; if (r.examples.length < MAX_EX) r.examples.push({ id: x.id, name: x.name || x.id, why }); };
  const unk = (r, why) => { r.unknown++; r.unknownWhy[why] = (r.unknownWhy[why] || 0) + 1; };

  // R1 — 요청 기록에 채점 참고 값·가려지지 않은 인증 헤더가 있으면 어김
  { const r = mk('R1');
    const rows = all(`SELECT a.id, a.sample_id, a.request_capture, r.dataset_id, r.mode, s.id AS row_id, s.input, s.reference FROM attempts a JOIN runs r ON r.id=a.run_id
      LEFT JOIN samples s ON s.dataset_id=r.dataset_id AND s.sample_id=a.sample_id`);
    for (const a of rows) {
      const cap = a.request_capture ? J(a.request_capture, null) : null;
      if (!cap) { unk(r, a.mode === 'historical' ? '보낸 요청 없음(가져온 실행)' : '요청 기록 없음'); continue; }
      r.checked++;
      const text = JSON.stringify(cap);
      // 입력에도 있는 값(예: 통역 문장, 틀린 전제 문항의 심어 둔 값 — 질문 안에 들어 있음)은 원래 보내는 값이라 빼고 본다
      const inp = leaves(J(a.input, {})).join('\n') + '\n' + (a.sample_id || '');   // 샘플 ID(case_id 등으로 보냄)에 든 값(예: original_id)도 정답이 아니라 뺀다
      const leak = leaves(J(a.reference, {})).filter((v) => !inp.includes(v)).find((v) => text.includes(JSON.stringify(v).slice(1, -1)));
      const hdr = Object.entries(cap.headers || {}).find(([k, v]) => /^(authorization|x-api-key|api-key|cookie)$/i.test(k) && v !== '[비밀 값]');
      if (leak || hdr) bad(r, { id: a.row_id || a.id, name: `${a.sample_id} 요청` }, leak ? `채점 참고 값이 요청에 있음: "${leak.slice(0, 40)}"` : `인증 헤더 ${hdr[0]}가 가려지지 않음`);
    }
  }
  // R2 — 문항마다 프롬프트 1개 이상
  { const r = mk('R2'); const n = new Map();
    for (const p of prompts.values()) n.set(p.item, (n.get(p.item) || 0) + 1);
    for (const it of items.values()) { r.checked++; if (!n.get(it.id)) bad(r, it, '프롬프트 없음'); }
  }
  // R3·R4·R5·R6·R7 — 평가결과
  const r3 = mk('R3'), r4 = mk('R4'), r5 = mk('R5'), r6 = mk('R6'), r7 = mk('R7');
  const ancestors = (runId) => { const s = new Set(); let cur = runs.get(runId); while (cur && cur.regradeOf && !s.has(cur.regradeOf)) { s.add(cur.regradeOf); cur = runs.get(cur.regradeOf); } return s; };
  for (const x of results) {
    const rs = x.responses || [];
    // R7
    r7.checked++; if (!rs.length && x.state !== 'not_run') bad(r7, x, `응답 없음(상태 ${x.state})`);
    // R6
    r6.checked++; if (x.state === 'done' && !x.verdict) bad(r6, x, '완료인데 판정 없음');
    // R3·R4 — 근거 응답마다
    if (rs.length) {
      let k3 = 'ok', k4 = 'ok', w3 = '', w4 = '';
      for (const rid of rs) {
        const resp = resps.get(rid);
        if (!resp) { k3 = k3 === 'bad' ? k3 : 'unk'; w3 = w3 || '응답이 그래프에 없음'; k4 = k4 === 'bad' ? k4 : 'unk'; w4 = w4 || '응답이 그래프에 없음'; continue; }
        const pr = resp.prompt && prompts.get(resp.prompt);
        if (!pr) { if (k3 === 'ok') { k3 = 'unk'; w3 = '응답이 프롬프트에 이어지지 않음(프롬프트 여러 개 문항)'; } }
        else if (pr.item !== x.item) { k3 = 'bad'; w3 = `응답 ${rid}의 문항이 다름`; }
        if (resp.run !== x.run && !ancestors(x.run).has(resp.run)) { k4 = 'bad'; w4 = `응답이 다른 실행(${resp.run})에서 나옴`; }
      }
      for (const [r, k, w] of [[r3, k3, w3], [r4, k4, w4]]) { if (k === 'unk') unk(r, w); else { r.checked++; if (k === 'bad') bad(r, x, w); } }
    } else { unk(r3, '근거 응답 없음'); unk(r4, '근거 응답 없음'); }
    // R5
    const it = x.item && items.get(x.item);
    if (!it) unk(r5, '문항이 그래프에 없음(지운 문항)');
    else if (!x.criterion || !crits.has(x.criterion)) unk(r5, '평가기준을 찾지 못함');
    else { r5.checked++; const code = crits.get(x.criterion).criterion; // 같은 기준 ID면 버전이 달라도 지킴(2026-11-22 지시 "가")
      if (!(it.criteria || []).some((cid) => cid === x.criterion || (crits.get(cid) || {}).criterion === code)) bad(r5, x, `문항 ${it.name}에 붙지 않은 기준`); }
  }
  // R8 — 평가기준마다 종류가 실패(fail)인 판정조건 1개 이상(2026-11-23 지시)
  { const r = mk('R8'); const nFail = new Map();
    for (const k of L.eval_checks || []) if (k.kind === 'fail') nFail.set(k.criterion, (nFail.get(k.criterion) || 0) + 1);
    for (const c of crits.values()) { r.checked++; if (!nFail.get(c.id)) bad(r, { id: c.id, name: c.title || c.id }, '실패 조건(판정조건)이 없음'); }
  }
  // R9 — 평가결과가 평가한 문항의 평가영역은 그 서비스가 '적용'으로 표시한 영역(2026-11-24 지시: 기준이 아니라 문항의 영역으로 검사)
  //   문항 영역 = area 칸, 비면 태그(출처를 예시 사유에 적음). 적용 여부는 서비스의 area_scope [{ area, status }]. 아직 없으면 확인 못 함
  { const r = mk('R9'); const orgs = byId(L.eval_orgs);
    for (const x of results) {
      const it = x.item && items.get(x.item);
      if (!it) { unk(r, '문항이 그래프에 없음(지운 문항)'); continue; }
      if (!it.area) { unk(r, '문항에 평가영역이 없음'); continue; }
      const a = String(it.area).replace(/^earea_/, '');
      const scope = (orgs.get(x.org || it.org) || {}).area_scope;
      if (!Array.isArray(scope) || !scope.length) { unk(r, '서비스에 평가영역 적용 여부가 아직 없음'); continue; }
      r.checked++;
      const s2 = scope.find((y) => y && y.area === a);
      if (!s2 || s2.status !== 'applied') bad(r, x, `${s2 ? `평가영역 ${a}이 '${s2.status === 'notApplicable' ? '비적용' : '미평가'}'` : `평가영역 ${a}의 적용 여부 없음`}${it.areaSource === 'tag' ? ' (영역은 태그로 대신 읽음)' : ''}`);
    }
  }
  // R10 — 모델별 판정이 있는 평가결과의 최종 판정 = 표 + 규칙(실행 규칙, 확정 집계가 있으면 그 규칙)으로 다시 계산한 값(2026-11-24 다중 채점)
  { const r = mk('R10'); const C = require('./council.js');
    const votes = all('SELECT judgment_id, part, vote, model_verdict FROM judge_votes_cur');
    const byJ = new Map(); for (const v of votes) { if (!byJ.has(v.judgment_id)) byJ.set(v.judgment_id, []); byJ.get(v.judgment_id).push(v); }
    const runInfo = new Map();
    for (const [jid, vs] of byJ) {
      const j = store.get('SELECT id, run_id, sample_id, state, verdict, stages FROM judgments WHERE id=?', jid);
      if (!j || j.state !== 'done') { unk(r, '판정이 끝나지 않음'); continue; }
      if (vs.some((v) => v.part)) { unk(r, '다중 프롬프트 개별 판정(부분별 — 검사 생략)'); continue; }
      if (!runInfo.has(j.run_id)) { const rr = store.get('SELECT snapshot FROM runs WHERE id=?', j.run_id); const snap = J(rr && rr.snapshot, {}); const t = store.get('SELECT rule, verdicts FROM final_tallies WHERE run_id=? ORDER BY seq DESC LIMIT 1', j.run_id);
        runInfo.set(j.run_id, { n: Array.isArray(snap.judges) && snap.judges.length ? snap.judges.length : 1, rule: snap.final_rule, tally: t ? { rule: J(t.rule, {}).kind, verdicts: J(t.verdicts, {}) } : null }); }
      const ri = runInfo.get(j.run_id);
      r.checked++;
      if (j.verdict === 'multi') { if (ri.n < 2) bad(r, { id: jid, name: j.sample_id }, '채점 모델 1개인데 단일 판정 없음'); continue; }   // 다중 채점(2026-12-08): 단일 최종 판정을 두지 않음
      const want = C.decide(vs, ri.n, ri.rule).verdict;
      const have = ri.tally && ri.tally.verdicts[jid] ? ri.tally.verdicts[jid] : j.verdict, wantNow = ri.tally && ri.tally.verdicts[jid] ? C.decide(vs, ri.n, ri.tally.rule).verdict : want;
      if (have !== wantNow) bad(r, { id: jid, name: j.sample_id }, `저장된 최종 판정 ${have} ≠ 다시 계산 ${wantNow}`);
    }
  }
  return declared().map((d) => ({ ...d, ...(C[d.id] || { checked: 0, bad: 0, unknown: 0, unknownWhy: {}, examples: [], noCheck: true }) }));
}

module.exports = { checkRules, declared };
