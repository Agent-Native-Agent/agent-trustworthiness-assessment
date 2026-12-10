/* AgentTA 평가 서비스 화면. 업체용 페이지(/, app.html)와 ANA Work 탭이 같은 코드를 쓴다.
   EvalUI.mount(root, {mode:'app'|'ana'}) → EvalUI.show(section). 모든 데이터는 /api/eval/v1 에서 서비스 권한으로 받는다.
   화면에도 저장에도 '서비스'(조직)만 있다 — 프로젝트 단계는 2026-11-20 지시로 없앴다. */
(function () {
  'use strict';
  const API = '/api/eval/v1';
  // 화면 파일 버전(2026-11-24): 이 스크립트 주소의 ?v=를 함께 불러오는 guide.js·ops-ui.js에도 붙인다(캐시 때문에 옛 화면이 섞이지 않게)
  const UIV_Q = (() => { try { const v = new URL(document.currentScript.src).searchParams.get('v'); return v ? `?v=${encodeURIComponent(v)}` : ''; } catch { return ''; } })();
  const VK = { pass: '통과', fail: '실패', review_required: '검토 필요', not_evaluable: '판정 불가', error: '평가 오류', not_run: '미실행', tie: '동률', multi: '모델별 판정' };
  const STATUS = { queued: '대기 중', running: '실행 중', stopping: '중지 중', completed: '완료', completed_with_errors: '완료(오류 있음)', stopped: '중지됨', paused: '일시정지', failed: '실패(시스템)' };
  const SUM = { fail_found: '실패 발견', all_pass: '전체 통과', incomplete: '판정 미완결' };
  const RS = { ready: '준비됨', blocked: '준비 안 됨', draft: '초안' };
  const METHOD = { llm: 'LLM', rule: '규칙', hybrid: '조건부(규칙→LLM)' };
  const KIND = { json_http: 'JSON HTTP', openai_chat: 'OpenAI 호환 채팅', demo: '데모(모의)' };
  const ATT = { pending: '대기', sending: '요청 중', responded: '응답', error: '대상 오류', unknown: '결과 불명', not_started: '미실행', late: '중지 후 도착' };
  const CMP = { kept_pass: '통과 유지', new_fail: '새 실패', improved: '개선', kept_fail: '실패 유지', changed: '판정 변화', condition_changed: '조건 변경', only_base: '이전 실행에만', only_new: '새 실행에만' };
  // 운영 ANA(/ana › Work)의 메뉴 — 업체용 평가 화면은 서비스 주소의 / 에 따로 있고, 여기서는 그 서비스를 관리·운영·감시한다(ops-ui.js)
  const OPS_TABS = [['dash', '현황판'], ['orgs', '고객사'], ['runs', '실행 감시'], ['usage', '사용량'], ['audit', '감사 기록'], ['system', '시스템'], ['files', '파일함']];
  const OPS_KEYS = OPS_TABS.map(([k]) => k);
  const SECTIONS = [['run', '평가하기'], ['history', '실행 기록'], ['criteria', '평가기준'], ['samples', '샘플'], ['connections', '연결 설정'], ['service', '서비스 설정'], ['manual', '매뉴얼']];

  // ---------- 도구 ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t) => (t ? new Date(t).toLocaleString('ko-KR', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
  const dur = (ms) => { if (ms == null || ms < 0) return ''; const s = Math.round(ms / 1000); if (s < 60) return `${s}초`; const m = Math.floor(s / 60); if (m < 60) return `${m}분 ${s % 60}초`; return `${Math.floor(m / 60)}시간 ${m % 60}분`; };
  const pct = (x) => (x == null ? '산출 불가' : `${(x * 100).toFixed(1)}%`);
  const badge = (cls, text) => `<span class="ev-badge ${esc(cls)}">${esc(text)}</span>`;
  // 평가기준의 평가영역(2026-12-05): 분류가 표준 평가영역 코드면 그 영역 하나(c.area). 다른 영역 문항에도 붙어 있으면 '다른 영역 문항에도 쓰임'으로만.
  //   분류가 영역 코드가 아니면(기업 코드) 예전처럼 문항들의 영역을 계산해 보여 줌
  const critOther = (c) => c.area ? (c.areas || []).filter((x) => x.code !== c.area.code) : [];
  const critAreaChips = (c) => {
    if (c.area) { const o = critOther(c); return `<span class="ev-chip" title="평가기준의 평가영역(분류 칸 ${esc(c.area.code)}) · 평가영역별 집계에 이 영역으로 포함">${esc(c.area.name)}</span>${o.length ? `<span class="ev-chip muted" title="이 기준이 연결된 다른 평가영역 문항 · 집계는 위 평가영역으로 계산">다른 영역 문항에도 사용: ${o.map((x) => `${esc(x.name)} ${x.samples}`).join(' · ')}</span>` : ''}`; }
    return c.areas && c.areas.length ? c.areas.map((x) => `<span class="ev-chip" title="분류가 평가영역 코드가 아니라 이 기준 사용 문항의 평가영역으로 계산 · 문항 ${x.samples}">${esc(x.name)}</span>`).join('') : '<span class="ev-chip muted">평가영역 없음(분류에 평가영역 코드 없음 · 연결 문항 없음)</span>';
  };
  const critAreaHtml = (c) => {
    if (c.area) { const o = critOther(c); return `<span class="muted" title="분류 칸의 평가영역 코드(${esc(c.area.code)}) · 평가영역별 집계도 이 영역으로 계산">평가영역</span> <b>${esc(c.area.name)}</b>${o.length ? ` <span class="muted" title="이 기준이 연결된 다른 평가영역의 문항 수 · 집계는 위 평가영역으로 계산">· 다른 영역 문항에도 사용: ${o.map((x) => `${esc(x.name)} ${x.samples}`).join(' · ')}</span>` : ''}`; }
    return `<span class="muted" title="분류가 평가영역 코드가 아니라 이 기준 사용 문항들의 평가영역을 계산해 표시">평가영역(문항에서 계산)</span> <b>${c.areas && c.areas.length ? c.areas.map((x) => `${esc(x.name)} <span class="muted">${x.samples}</span>`).join(' · ') : '<span class="muted">없음</span>'}</b>`;
  };
  const badgeT = (cls, text, title) => `<span class="ev-badge ${esc(cls)}" title="${esc(title)}">${esc(text)}</span>`;
  // 검토 한 건의 표시 이름(2026-12-04): 확인 = 자동 판정 맞음, 정정 = 사람 판정(자동이 통과·실패가 아니면 '판정'), 보류 = 검토 보류
  const REV_LABEL = (rv, auto) => (rv.action === 'confirm' ? (rv.kept ? `자동 판정(${VK[rv.kept]}) 맞음 · 채점 모델 추가 전 확인` : `자동 판정(${VK[auto] || auto}) 맞음`) : rv.action === 'hold' ? '검토 보류' : `사람 판정: ${VK[rv.verdict] || rv.verdict}`);
  // 채점 모델 표시 이름(2026-12-02 — 키가 하나뿐이라 ' · 키 이름'을 붙이지 않음), 연결 시험 표시(429는 한도 초과 — 연결 실패가 아님)
  const jdn = (j) => (j.key_id ? String(j.display_name || j.name).split(' · ')[0] : (j.display_name || j.name));
  const jfail = (j) => (j.status && j.status.last_test_at && !j.status.ok ? (j.status.http_status === 429 ? '시험 때 한도 초과(429)' : '연결 시험 실패') : '');
  // 공식 API 세 곳(OpenAI·Anthropic·Gemini, 2026-12-08 지시): 추론 강도·모델 상태·호출 기록 표시
  const OFFICIAL = ['openai', 'anthropic', 'gemini'];
  const noKey = (j) => !j.demo && !(j.secrets_set || []).includes('api_key');
  const num = (n) => (n == null ? '-' : Number(n).toLocaleString('ko-KR'));
  const effText = (s) => (!s || s.effort == null ? '' : s.effort_param === 'thinkingBudget' ? `추론 토큰 상한 ${num(s.effort)}` : `추론 강도 ${s.effort}`);
  const ruleBadge = (r) => (!r ? '' : r.retired ? badge('fail', `종료된 모델 · ${r.shutdown}`) : r.status === 'retiring' ? badge('warn', `종료 예정${r.shutdown ? ` · ${r.shutdown}` : ''}`) : r.status === 'unknown' ? badge('warn', '규칙 미확인') : r.status === 'preview' ? badge('info', '미리보기') : '');
  const jinfo = (j) => (j.model_rule ? ` ${ruleBadge(j.model_rule)}${effText(j.effective) ? ` <span class="muted small">${esc(effText(j.effective))}</span>` : ''}` : '');
  const setText = (s) => [s.temperature_sent ? `온도 ${s.temperature}` : '온도 미전송', effText(s), `최대 출력 ${num(s.max_output)}`, `모델 목록 ${s.list_version}`].filter(Boolean).map(esc).join(' · ');
  function callHtml(c) {
    if (!c) return ''; const s = c.settings || {}, u = c.usage;
    return `<div class="ev-call small">${c.model ? `<div>실제 모델 <b>${esc(c.model)}</b>${c.model_mismatch ? ` ${badge('warn', '요청 모델과 다름')} <span>요청 모델 ${esc(c.requested_model)}</span>` : ''}${c.model_stage ? ` <span class="muted">· 모델 단계 ${esc(c.model_stage)}</span>` : ''}</div>` : `<div>요청 모델 <b>${esc(c.requested_model || '')}</b></div>`}
      <div class="muted">적용 설정: ${setText(s)}${s.json ? ` · JSON 강제 방식 ${esc(s.json)}` : ''}</div>${(s.dropped || []).length ? `<div class="muted">전송 제외: ${s.dropped.map(esc).join(' · ')}</div>` : ''}
      ${u ? `<div class="muted">토큰: 입력 ${num(u.input_tokens)} · 출력 ${num(u.output_tokens)}${u.reasoning_tokens != null ? `(추론 ${num(u.reasoning_tokens)} 포함)` : ''}</div>` : ''}${c.request_id ? `<div class="muted">공급자 요청 ID <span class="mono">${esc(c.request_id)}</span></div>` : ''}${c.error && (c.error.status || c.error.type) ? `<div class="muted">공급자 오류: ${[c.error.status && `HTTP ${c.error.status}`, c.error.type, c.error.code].filter(Boolean).map(esc).join(' · ')}</div>` : ''}</div>`;
  }
  // ---------- 다중 채점: 집계 방식별 결과 · 채점 모델 정보(2026-12-08 지시) ----------
  // 채점 모델이 2개 이상인 실행에는 단일 최종 판정이 없다 — 저장된 모델별 판정에서 서버(multi.js)가 계산한 집계 방식별 결과를 나란히 보인다
  const MM = [['any_fail', '엄격 판정'], ['majority', '다수결'], ['unanimous', '만장일치']];
  // 용어 설명(2026-12-08 지시): 마우스를 올리거나 키보드로 이동하면 나오는 짧은 설명. 정의(multi.js byMethod)가 바뀌면 같이 고친다
  const TIPS = {
    any_fail: '판정을 낸 채점 모델 중 하나라도 실패로 보면 실패. 실패가 없고 절반 넘게 통과로 보면 통과, 그 밖은 검토 필요',
    majority: '판정을 낸 채점 모델의 절반을 넘는 판정으로 집계. 가장 많은 판정이 둘 이상이면 동률, 그 밖은 검토 필요',
    unanimous: '판정을 낸 채점 모델이 모두 실패로 보면 실패. 절반 넘게 통과로 보면 통과(전부 통과가 아니어도 됨), 그 밖은 검토 필요',
    tie: '가장 많은 판정이 둘 이상인 경우(예: 실패 2 · 통과 2). 다수결에서만 따로 계산',
    review: '통과나 실패로 정해지지 않아 사람의 확인이 필요한 판정. 모델별 줄에서는 그 모델이 검토 필요로 답한 건수',
    none: '판정을 낸 채점 모델이 고른 모델의 절반 이하인 경우. 모델별 줄에서는 그 모델이 판정을 내지 못한 건수(거절·채점 오류 포함)',
    none_model: '그 채점 모델이 판정을 내지 못한 건수. 거절·출력 상한·채점 오류 포함',
    review_model: '그 채점 모델이 통과·실패 대신 검토 필요로 답한 건수',
    rate: '실패 ÷ (실패 + 통과). 검토 필요·판정 불가·동률은 계산에서 제외',
    retry: '연결 오류·한도 초과·일시적 서버 오류로 실패한 채점 호출을 다시 보낸 횟수. 판정 수가 아니며, 다시 보내 성공하면 판정 불가에 들어가지 않음',
  };
  const term = (k, label) => (TIPS[k] ? `<span class="ev-term" tabindex="0" data-term="${k}">${label}</span>` : label);
  const mmT = ([k, l]) => term(k, l);
  const termTip = (() => {
    let tip = null, el = null;
    const close = () => { if (tip) tip.remove(); if (el) el.removeAttribute('aria-describedby'); tip = el = null; };
    const open = (x) => {
      if (el === x) return; close(); el = x;
      tip = document.createElement('div'); tip.className = 'ev-rtip'; tip.id = 'ev-termtip'; tip.setAttribute('role', 'tooltip'); tip.textContent = TIPS[x.dataset.term] || ''; document.body.appendChild(tip); x.setAttribute('aria-describedby', tip.id);
      const r = x.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left))}px`; tip.style.top = `${r.bottom + 6 + h > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
    };
    const at = (e) => e.target && e.target.closest && e.target.closest('[data-term]');
    document.addEventListener('mouseover', (e) => { const x = at(e); if (x) open(x); else if (el && el !== document.activeElement && !e.target.closest('#ev-termtip')) close(); });
    document.addEventListener('focusin', (e) => { const x = at(e); if (x) open(x); else close(); });
    document.addEventListener('focusout', (e) => { if (at(e)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    window.addEventListener('scroll', () => { if (el) { const x = el; close(); if (x === document.activeElement && x.isConnected) open(x); } }, true);
    // 자동 갱신으로 화면을 다시 그려도 보던 설명과 키보드 위치를 유지. draw는 다시 그리고 새 뿌리 요소를 돌려준다
    return { keep(root, draw) {
      const all = (r) => [...r.querySelectorAll('[data-term]')], i = el && root ? all(root).indexOf(el) : -1, foc = el && el === document.activeElement, k = el && el.dataset.term;
      const out = draw(); if (i >= 0) { const y = all(out || root)[i]; close(); if (y && y.dataset.term === k) { if (foc) y.focus({ preventScroll: true }); open(y); } } return out;
    }, close };
  })();
  const mmLine = (f) => MM.map((m) => `${mmT(m)} <b>${f(m[0])}</b>`).join(' · ');
  const kov = (v) => VK[v === 'error' ? 'not_evaluable' : v] || '진행 중';
  const vmini = (v) => `<span class="ev-v ${esc(v === 'error' ? 'not_evaluable' : v || 'pending')}">${kov(v)}</span>`;
  // 채점 모델 설정 표 — 실행을 만든 때의 설정(실행 스냅샷)
  const judgeTable = (js) => `<div class="ev-tablewrap"><table class="ev-jinfo"><thead><tr><th>채점 모델</th><th>공급자 · 키 이름</th><th>실제 응답 모델</th><th>추론 강도</th><th>온도</th><th>최대 출력</th><th>시간 제한</th><th>모델 목록 버전</th><th>채점 지침 버전</th></tr></thead><tbody>${js.map((x) => `<tr><td>${js.length > 1 ? `<span class="ev-mno">모델 ${x.no}</span> ` : ''}<b>${esc(x.name)}</b> ${ruleBadge(x.status)}${x.text.added ? ` <span title="추가한 사람 ${esc(x.added_by || '')}">${badge('info', x.text.added)}</span>` : ''}<div class="mono small">${esc(x.model)}</div></td><td>${esc(x.provider_label)}<div class="muted small">${esc(x.text.key)}</div></td><td>${x.actual.length ? x.actual.map((a) => `<div><span class="mono small">${esc(a.model)}</span> <span class="muted small">${a.n}건</span>${a.differs ? ` ${badge('warn', '요청과 다름')}` : ''}</div>`).join('') : '<span class="muted small">응답 기록 없음</span>'}</td><td>${esc(x.text.effort)}</td><td>${esc(x.text.temperature)}</td><td>${esc(x.max_output != null ? num(x.max_output) : x.text.max_output)}</td><td>${esc(x.text.timeout)}</td><td class="small">${esc(x.text.list_version)}</td><td class="small">${(x.instructions_used.length ? x.instructions_used : x.instructions).map((y) => `<div>${esc(y)}</div>`).join('')}</td></tr>`).join('')}</tbody></table></div>`;
  // 실행 기록 카드의 한 줄 요약 + 펼치면 전체 설정
  const judgeLine = (js) => (!js || !js.length ? '' : `<details class="ev-jline" data-jline><summary>채점 모델 ${js.length > 1 ? `${js.length}개` : ''} ${js.map((x) => `<span class="ev-chip">${js.length > 1 ? `<span class="ev-mno">모델 ${x.no}</span> ` : ''}${esc(x.model || x.name)} <span class="muted">${esc([x.provider_label, x.effort != null ? `추론 ${x.effort}` : '', x.temperature != null ? `온도 ${x.temperature}` : x.demo ? '' : '온도 미전송'].filter(Boolean).join(' · '))}</span>${x.actual.some((a) => a.differs) ? ` ${badge('warn', '실제 모델 다름')}` : ''}</span>`).join('')}</summary>${judgeTable(js)}</details>`);
  // 실행 기록 카드: 집계 방식별 실패 수와 평가영역별 실패 수
  const multiStrip = (m) => `<div class="ev-mmline"><span class="muted">집계 방식별 실패 수</span> ${mmLine((k) => m.methods[k].fail)}${m.need_left ? ` <span class="muted">· 사람 판정 필요 ${m.need_left}</span>` : ''}</div>${m.areas.length ? `<div class="ev-mstrip">${m.areas.map((a) => `<span class="am"><b>${esc(a.name || a.code)}</b><span class="n">실패 ${MM.map(([k]) => a.fail[k]).join(' · ')} / ${a.judged}</span></span>`).join('')}<span class="am muted">순서: ${MM.map(mmT).join(' · ')} / 판정 수</span></div>` : ''}`;
  const mrate = (s) => (s.denominator ? `<b>${pct(s.fail_rate)}</b> <span class="muted small">${s.fail}/${s.denominator}</span>` : '<span class="muted">산출 불가</span>');
  const mcells = (w, s) => `<td class="num">${s.fail ? `<b class="ev-fail">${s.fail}</b>` : 0}</td><td class="num">${s.pass}</td><td class="num">${s.review}</td><td class="num">${s.none}</td><td class="num">${w.key === 'majority' ? s.tie : '<span class="muted">-</span>'}</td><td class="num">${mrate(s)}</td>`;
  const mlabel = (w) => (w.kind === 'model' ? `<span class="ev-mno">모델 ${w.no}</span> ${esc(w.label)} <span class="muted small">단독</span>` : `<b>${term(w.key, esc(w.label))}</b>`);
  const MHEAD = `<th class="num">실패</th><th class="num">통과</th><th class="num">${term('review', '검토 필요')}</th><th class="num">${term('none', '판정 불가')}</th><th class="num">${term('tie', '동률')}</th><th class="num">${term('rate', '실패율')}</th>`;
  function methodCard(R, v) {
    const tab = v.mtab || 'total', rows = R.rows.filter((w) => tab === 'total' || w.kind === 'method' || v.mmodels);
    const block = (title, n, stats, attr = '') => `<tr class="ev-mblock" ${attr}><td colspan="7">${title} <span class="muted small">판정 ${n}</span></td></tr>${rows.map((w) => `<tr class="${w.kind}"><td class="in">${mlabel(w)}</td>${mcells(w, stats[w.key])}</tr>`).join('')}`;
    const body = tab === 'total' ? R.rows.map((w, i) => `${w.kind === 'model' && R.rows[i - 1].kind === 'method' ? '<tr class="ev-mblock"><td colspan="7">모델별 <span class="muted small">각 채점 모델 하나로만 채점했을 때</span></td></tr>' : ''}<tr class="${w.kind}"><td>${mlabel(w)}</td>${mcells(w, R.total[w.key])}</tr>`).join('')
      : tab === 'area' ? ([...R.majors.map((m) => `<tr class="ev-mmajor"><td colspan="7"><b>${esc(m.name)}</b> <span class="small"><span class="muted">집계 방식별 실패 수</span> ${mmLine((k) => m.stats[k].fail)}</span></td></tr>${R.areas.filter((a) => a.major === m.name).map((a) => block(`<b>${esc(a.name || a.code)}</b>`, a.judgments, a.stats, `data-marea="${esc(a.code)}"`)).join('')}`), ...R.areas.filter((a) => !a.major).map((a) => block(`<b>${esc(a.name || a.code)}</b>`, a.judgments, a.stats, `data-marea="${esc(a.code)}"`)), R.outside ? block('<b>평가영역 미지정</b>', R.outside.judgments, R.outside.stats, 'data-marea="_outside"') : ''].join('') || '<tr><td colspan="7" class="ev-empty">평가영역 정보 없음</td></tr>')
        : R.criteria.map((c) => block(clabel(...ckey(c.key), c.name), c.judgments, c.stats, `data-mcrit="${esc(c.key)}"`)).join('');
    return `<div class="ev-card" data-methodcard><div class="ev-head"><h3 style="margin:0">집계 방식별 결과</h3><span class="muted small">모델별 판정에서 계산 · 기본 집계 방식 없음</span><span class="sp"></span><div class="ev-tabs"><button class="sm ${v.view !== 'reviewed' ? 'on' : ''}" data-view="auto">모델 판정 그대로</button><button class="sm ${v.view === 'reviewed' ? 'on' : ''}" data-view="reviewed">사람 판정 반영</button></div></div>
      <div class="ev-row"><div class="ev-tabs">${[['total', '전체'], ['area', '평가영역별'], ['crit', '평가기준별']].map(([k, l]) => `<button class="sm ${tab === k ? 'on' : ''}" data-mtab="${k}">${l}</button>`).join('')}</div>${tab !== 'total' ? `<label class="chk small"><input type="checkbox" data-mmodels ${v.mmodels ? 'checked' : ''}> 모델별 줄 표시</label><span class="muted small">평가영역·평가기준 이름 선택 시 아래 목록을 그 문항으로 한정</span>` : ''}</div>
      <div class="ev-tablewrap"><table class="ev-mtbl"><thead><tr><th>집계 방식</th>${MHEAD}</tr></thead><tbody>${body}</tbody></table></div>
      <dl class="ev-mdefs">${R.defs.map(([k, t]) => `<dt>${esc(k)}</dt><dd>${esc(t)}</dd>`).join('')}<dt>세는 단위</dt><dd>${tab === 'area' ? '문항 × 평가기준(같은 평가기준의 회차는 하나로 — 하나라도 실패면 실패)' : '판정 1건(문항 × 평가기준 × 회차)'} · 전체 ${R.judgments}건 중 채점 모델이 판정 ${R.by_models}건, 규칙으로 정해진 판정 ${R.fixed}건(모든 줄에 같게 포함)${R.judgments - R.by_models - R.fixed ? `, 미실행·진행 중 ${R.judgments - R.by_models - R.fixed}건(제외)` : ''}</dd></dl></div>`;
  }
  function compareCard(R, v) {
    const C = R.compare, tab = v.ctab || 'models', inf = new Map(R.judges.map((x) => [x.id, x])), nm = (id) => { const x = inf.get(id) || {}; return `<span class="ev-mno">모델 ${x.no}</span> ${esc(x.model || x.name)}`; };
    const codes = [...new Set(C.models.flatMap((m) => Object.keys(m.areas)))].sort(), an = (c) => (c ? esc((R.areas.find((a) => a.code === c) || {}).name || c) : '평가영역 미지정');
    const rate = (s) => (!s ? '<span class="muted">-</span>' : s.fail_rate == null ? '<span class="muted small">산출 불가</span>' : `<span class="ev-heat" style="--h:${Math.round(s.fail_rate * 100)}%">${pct(s.fail_rate)}</span> <span class="muted small">${s.fail}/${s.fail + s.pass}</span>`);
    const heads = C.models.map((m) => `<th class="num">${nm(m.id)}</th>`).join('');
    const kinds = Object.entries(R.none_kinds).filter(([k]) => C.models.some((m) => m.none_kinds[k]));
    const body = tab === 'models' ? `<table><thead><tr><th>채점 모델</th><th class="num">실패</th><th class="num">통과</th><th class="num">${term('review_model', '검토 필요')}</th><th class="num">${term('none_model', '판정 불가')}</th><th class="num">${term('rate', '실패율')}</th></tr></thead><tbody>${C.models.map((m) => `<tr><td>${nm(m.id)}</td><td class="num">${m.fail}</td><td class="num">${m.pass}</td><td class="num">${m.review}</td><td class="num">${m.none}</td><td class="num">${rate(m)}</td></tr>`).join('')}</tbody></table>`
      : tab === 'area' ? `<table><thead><tr><th>평가영역</th>${heads}</tr></thead><tbody>${codes.map((c) => `<tr><td>${an(c)}</td>${C.models.map((m) => `<td class="num">${rate(m.areas[c])}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : tab === 'crit' ? `<table><thead><tr><th>평가기준</th>${heads}</tr></thead><tbody>${R.criteria.filter((c) => C.models.some((m) => m.criteria[c.key])).map((c) => `<tr><td>${clabel(...ckey(c.key), c.name)}</td>${C.models.map((m) => `<td class="num">${rate(m.criteria[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : tab === 'pair' ? `<table><thead><tr><th>모델 쌍</th><th class="num">전체 일치율</th>${codes.map((c) => `<th class="num">${an(c)}</th>`).join('')}</tr></thead><tbody>${C.pairs.map((p) => `<tr><td>${nm(p.a)} <span class="muted">↔</span> ${nm(p.b)}</td><td class="num"><b>${pct(p.rate)}</b> <span class="muted small">${p.same}/${p.n}</span></td>${codes.map((c) => { const a = p.areas[c]; return `<td class="num">${a ? `${pct(a.rate)} <span class="muted small">${a.same}/${a.n}</span>` : '<span class="muted">-</span>'}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`
      : `<table><thead><tr><th>채점 모델</th><th class="num">평균 응답 시간</th><th class="num">입력 토큰</th><th class="num">출력 토큰</th><th class="num">그중 추론 토큰</th><th class="num">목록 가격 비용</th>${kinds.map(([, l]) => `<th class="num">${esc(l)}</th>`).join('')}${kinds.length ? '' : '<th>판정 불가 사유</th>'}</tr></thead><tbody>${C.models.map((m) => `<tr><td>${nm(m.id)}</td><td class="num">${m.ms_avg == null ? '-' : `${(m.ms_avg / 1000).toFixed(1)}초`}</td><td class="num">${num(m.tokens.input)}</td><td class="num">${num(m.tokens.output)}</td><td class="num">${m.tokens.reasoning == null ? '<span class="muted small">기록 없음</span>' : num(m.tokens.reasoning)}</td><td class="num">${m.cost_usd == null ? '<span class="muted small">가격 정보 없음</span>' : `$${m.cost_usd.toFixed(4)}<div class="muted small">입력 ${m.price.input} · 출력 ${m.price.output} /100만</div>`}</td>${kinds.map(([k]) => `<td class="num">${m.none_kinds[k] || 0}</td>`).join('')}${kinds.length ? '' : '<td class="muted small">없음</td>'}</tr>`).join('')}</tbody></table>`;
    const note = { models: '실패율 = 실패 ÷ (실패 + 통과)', area: '칸 = 그 평가영역에서 모델의 실패율과 실패/(실패+통과)', crit: '칸 = 그 평가기준에서 모델의 실패율과 실패/(실패+통과)', pair: '일치율 = 두 모델이 모두 통과·실패·검토 필요를 낸 판정 중 판정이 같은 비율', cost: '응답 시간은 기록된 호출의 평균 · 비용은 실행을 만든 때의 목록 가격 × 기록된 토큰(할인·구간 요금·실패한 재시도 미반영) · 오른쪽 칸은 판정 불가 사유별 건수' }[tab];
    return `<div class="ev-card" data-cmpcard><div class="ev-head"><h3 style="margin:0">채점 모델 비교</h3><span class="muted small">채점 모델이 판정한 ${C.judged}건(규칙으로 정해진 판정 제외) · 사람 판정 미반영</span></div>
      <div class="ev-tabs">${[['models', '모델별 판정'], ['area', '평가영역별 실패율'], ['crit', '평가기준별 실패율'], ['pair', '모델 쌍 일치율'], ['cost', '시간·토큰·비용·판정 불가 사유']].map(([k, l]) => `<button class="sm ${tab === k ? 'on' : ''}" data-ctab="${k}">${l}</button>`).join('')}</div>
      <div class="ev-tablewrap">${body}</div><p class="muted small">${note}</p></div>`;
  }
  function splitCard(R, v) {
    const f = v.sf || (v.sf = { pattern: '', area: '', crit: '', page: 1 }), inf = R.judges;
    const list = R.splits.filter((x) => (!f.pattern || x.pattern === f.pattern) && (!f.area || (x.area || '_') === f.area) && (!f.crit || x.criterion_key === f.crit)), size = 20, pages = Math.max(1, Math.ceil(list.length / size)); f.page = Math.min(f.page, pages);
    const uniq = (g) => [...new Set(R.splits.map(g))].sort(), an = (c) => (c === '_' ? '평가영역 미지정' : (R.areas.find((a) => a.code === c) || {}).name || c), cn = (k) => (R.criteria.find((c) => c.key === k) || {}).name;
    return `<div class="ev-card" data-splitcard><div class="ev-head"><h3 style="margin:0">판정이 갈린 문항</h3><span class="muted small">판정 ${R.splits.length}건 · 문항 ${new Set(R.splits.map((x) => x.sample_id)).size}개 · 통과·실패·검토 필요 중 둘 이상이 나온 판정(판정 불가는 유형 계산에서 제외)</span></div>
      ${R.splits.length ? `<div class="ev-row"><div class="ev-tabs"><button class="sm ${f.pattern ? '' : 'on'}" data-spat="">전체 ${R.splits.length}</button>${Object.entries(R.patterns).sort((a, b) => b[1] - a[1]).map(([p, n]) => `<button class="sm ${f.pattern === p ? 'on' : ''}" data-spat="${esc(p)}">${esc(p)} <span>${n}</span></button>`).join('')}</div><span class="sp" style="flex:1"></span>
        <select data-sf="area" style="width:auto"><option value="">전체 평가영역</option>${uniq((x) => x.area || '_').map((c) => `<option value="${esc(c)}" ${f.area === c ? 'selected' : ''}>${esc(an(c))}</option>`).join('')}</select><select data-sf="crit" style="width:auto;max-width:260px"><option value="">전체 평가기준</option>${uniq((x) => x.criterion_key).map((k) => `<option value="${esc(k)}" ${f.crit === k ? 'selected' : ''}>${esc(ctext(...ckey(k), cn(k)))}</option>`).join('')}</select></div>
      <div class="ev-tablewrap"><table class="ev-splits"><thead><tr><th>문항</th><th>평가기준</th><th>유형</th>${inf.map((x) => `<th title="${esc(x.model || x.name)}"><span class="ev-mno">모델 ${x.no}</span><div class="small muted">${esc(x.model || x.name)}</div></th>`).join('')}${MM.map((m) => `<th>${mmT(m)}</th>`).join('')}<th>사람 판정</th></tr></thead><tbody>${list.slice((f.page - 1) * size, f.page * size).map((x) => `<tr data-sopen="${esc(x.sample_id)}" data-srep="${x.rep || ''}"><td><b>${esc(x.sample_id)}</b>${x.rep > 1 ? ` <span class="muted small">${x.rep}회차</span>` : ''}</td><td>${clabel(...ckey(x.criterion_key), cn(x.criterion_key))}</td><td>${esc(x.pattern)}</td>${inf.map((g) => `<td>${vmini(x.models[g.id])}</td>`).join('')}${MM.map(([k]) => `<td class="agg">${vmini(x.methods[k])}</td>`).join('')}<td class="small">${x.review ? (x.review.action === 'correct' ? kov(x.review.verdict) : x.review.action === 'hold' ? '검토 보류' : '맞음 확인') : '<span class="muted">-</span>'}</td></tr>`).join('') || `<tr><td colspan="${7 + inf.length}" class="ev-empty">조건에 맞는 판정 없음</td></tr>`}</tbody></table></div>
      ${pages > 1 ? `<div class="ev-pager"><button class="sm" data-spg="-1" ${f.page <= 1 ? 'disabled' : ''}>이전</button><span class="muted">${f.page} / ${pages} · ${list.length}건</span><button class="sm" data-spg="1" ${f.page >= pages ? 'disabled' : ''}>다음</button></div>` : ''}<p class="muted small">행 선택 시 아래 문항 상세에 모델별 판정과 사유 표시</p>` : '<div class="ev-empty">갈린 판정 없음</div>'}</div>`;
  }
  // ---------- 채점 진행(2026-12-08 지시) — 서버 judgeprog.js가 센 값 ----------
  const pbar = (label, p, text, cls = '') => { const n = Math.floor((p || 0) * 100 + 1e-9); return `<div class="ev-pline ${cls}"><div class="ev-row"><b>${label} ${n}%</b><span class="muted small">${text}</span></div><div class="ev-bar" role="progressbar" aria-label="${label}" aria-valuenow="${n}" aria-valuemin="0" aria-valuemax="100"><i style="width:${((p || 0) * 100).toFixed(1)}%"></i></div></div>`; };
  const jpText = (q) => (q.basis === 'calls' ? `채점 호출 ${num(q.calls.done)}/${num(q.calls.planned)}` : `판정 ${num(q.judgments.done)}/${num(q.judgments.total)}`);
  const jpBars = (r, pg, q) => [r.mode !== 'regrade' || !q ? pbar('응답 진행', pg.pct, `처리 ${num(pg.terminal)}/${num(pg.planned)} 시도`) : '', q ? pbar('채점 진행', q.pct, jpText(q), 'judge') : ''].join('');
  const jpState = (m, live) => (m.pause === 'cause' ? badge('warn', '일시정지 원인') : m.pause === 'same_key' ? badge('warn', '같은 키라 함께 멈춤') : m.pause ? '<span class="muted">일시정지로 대기</span>' : m.planned && m.done >= m.planned ? badge('pass', '완료')
    : !live ? '<span class="muted">멈춤</span>' : [m.slow ? badge('warn', '응답 지연') : '', m.calling ? `응답 대기 ${m.calling}건 · 최장 ${dur(m.wait_ms) || '0초'}` : '', m.retrying ? `재시도 대기 ${m.retrying}건` : ''].filter(Boolean).join(' ') || '<span class="muted">호출 순서 대기</span>');
  const jpModels = (q, live) => (!q || q.basis !== 'calls' ? '' : `<details class="ev-jprog" ${live || q.calls.done < q.calls.planned ? 'open' : ''}><summary><b>채점 모델별 진행</b>${live && q.may_drop ? ' <span class="muted small">규칙으로 정해지는 판정은 채점 호출이 없어 예정 수가 진행 중 줄어들 수 있음</span>' : ''}</summary><div class="ev-tablewrap"><table><thead><tr><th>채점 모델</th><th>진행</th><th class="num">끝남 / 예정</th><th>지금 상태</th><th class="num">평균 응답</th><th class="num">${term('none_model', '판정 불가')}</th><th class="num">${term('retry', '재시도')}</th></tr></thead><tbody>${q.models.map((m) => `<tr class="${m.pause === 'cause' || m.slow ? 'warn' : ''}"><td>${q.models.length > 1 || m.no > 1 ? `<span class="ev-mno">모델 ${m.no}</span> ` : ''}${esc(m.model || m.name)}</td><td class="bar"><div class="ev-bar" role="progressbar" aria-label="${esc(m.model || m.name)} 채점 진행" aria-valuenow="${Math.floor((m.pct || 0) * 100)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${((m.pct || 0) * 100).toFixed(1)}%"></i></div></td><td class="num"><b>${num(m.done)}</b> / ${num(m.planned)}</td><td class="small">${jpState(m, live)}</td><td class="num">${m.ms_avg == null ? '-' : `${(m.ms_avg / 1000).toFixed(1)}초`}</td><td class="num">${m.error + m.none}${m.error ? `<div class="muted small">채점 오류 ${m.error}</div>` : ''}</td><td class="num">${m.retries}</td></tr>`).join('')}</tbody></table></div></details>`);
  // 실행 카드: 안 끝난 실행만
  const jpCard = (r) => { const q = r.judge_progress, c = r.counts || {}; if (!q) return ''; const live = ['queued', 'running', 'stopping'].includes(r.status);
    return `<div class="ev-jcard">${r.mode !== 'regrade' ? pbar('응답 진행', c.attempts ? ((c.processed || 0) + (c.not_started || 0)) / c.attempts : 0, `${num((c.processed || 0) + (c.not_started || 0))}/${num(c.attempts || 0)}`) : ''}${pbar('채점 진행', q.pct, `${jpText(q)}${live && r.mode === 'regrade' && q.remain_ms ? ` · 남은 시간 약 ${dur(q.remain_ms)}` : ''}`, 'judge')}${q.pause ? `<div class="small ev-jpause">${q.pause.settling ? '일시정지 준비 중' : '일시정지'} · 채점 모델 ${esc(q.pause.judge_name)} · 공급자 키 ${esc(q.pause.key_name || '없음(모델에 저장한 키)')}</div>` : ''}</div>`; };
  const vb = (v) => badge(v || 'pending', VK[v] || (v ? v : '진행 중'));
  const J = (v) => JSON.stringify(v, null, 2);
  const parseJ = (s, what) => { const t = String(s || '').trim(); if (!t) return {}; try { return JSON.parse(t); } catch (e) { throw new Error(`${what}: JSON 형식 오류(${e.message})`); } };
  const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
  function toast(msg, bad) { const d = document.createElement('div'); d.className = 'ev-toast' + (bad ? ' bad' : ''); d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), bad ? 6000 : 3000); }
  async function api(method, path, body, opts = {}) {
    const init = { method, headers: {} };
    if (method !== 'GET' && !opts.raw) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body === undefined ? {} : body); }
    if (opts.raw) { init.headers['content-type'] = 'application/octet-stream'; init.headers['x-eval-upload'] = '1'; init.body = body; }
    if (opts.idem) init.headers['idempotency-key'] = opts.idem;
    const r = await fetch(API + path, init);
    let d = null; try { d = await r.json(); } catch {}
    if (!r.ok) { const e = new Error((d && d.error) || `HTTP ${r.status}`); e.data = d || {}; e.status = r.status; throw e; }
    return d;
  }
  const P = (path) => `/orgs/${encodeURIComponent(S.org)}${path}`;
  const O = (path) => `/orgs/${encodeURIComponent(S.org)}${path}`;
  function errBox(e) {
    const d = (e && e.data) || {};
    const items = [...(d.errors || []).map((x) => (typeof x === 'string' ? x : `${x.where || x.path || x.field || [x.sheet, x.row && `${x.row}행`, x.col && `${x.col}열`].filter(Boolean).join(' ') || ''}${(x.where || x.path || x.field || x.sheet) ? ': ' : ''}${x.message}`))];
    const warns = (d.warnings || []).map((x) => `${x.where || x.path || x.field || ''} ${x.message}`);
    return `<div class="ev-err"><b>${esc(e.message)}</b>${items.length ? `<ul>${items.slice(0, 100).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>${warns.length ? `<div class="ev-warn"><ul>${warns.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}`;
  }
  function modal(html, { wide } = {}) {
    const m = document.createElement('div'); m.className = 'ev ev-modal';
    m.innerHTML = `<div class="box" role="dialog" aria-modal="true" style="${wide ? 'width:min(1100px,100%)' : ''}">${html}</div>`;
    document.body.appendChild(m);
    const close = () => { m.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) close(); });
    return { el: m.querySelector('.box'), close };
  }
  function jsonTree(v, key, depth = 0) {
    const k = key != null ? `<span class="k">${esc(key)}</span>: ` : '';
    if (v && typeof v === 'object') {
      const arr = Array.isArray(v), ents = arr ? v.map((x, i) => [i, x]) : Object.entries(v);
      return `<details ${depth < 2 ? 'open' : ''}><summary>${k}${arr ? `[${ents.length}]` : `{${ents.length}}`}</summary>${ents.map(([kk, x]) => jsonTree(x, kk, depth + 1)).join('')}</details>`;
    }
    return `<div class="kv">${k}${esc(JSON.stringify(v))}</div>`;
  }
  const jsonView = (v) => `<div class="ev-tabs" data-jt><button class="sm on" data-jtv="tree">트리</button><button class="sm" data-jtv="raw">원문</button></div><div class="jt" data-jtree>${jsonTree(v)}</div><pre data-jraw hidden>${esc(J(v))}</pre>`;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-jtv]'); if (!b) return;
    const box = b.closest('[data-jt]'), wrap = box.parentElement;
    box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    wrap.querySelector('[data-jtree]').hidden = b.dataset.jtv !== 'tree'; wrap.querySelector('[data-jraw]').hidden = b.dataset.jtv !== 'raw';
  });
  // 확인된 인용만 노랗게
  function highlight(text, evidence) {
    const qs = (evidence || []).filter((e) => e.kind === 'quote' && e.verified && e.quote && text.includes(e.quote)).map((e) => e.quote);
    if (!qs.length) return esc(text);
    const marks = []; for (const q of qs) { let i = text.indexOf(q); while (i >= 0) { marks.push([i, i + q.length]); i = text.indexOf(q, i + q.length); } }
    marks.sort((a, b) => a[0] - b[0]);
    let out = '', pos = 0;
    for (const [s, e] of marks) { if (e <= pos) continue; const st = Math.max(s, pos); out += esc(text.slice(pos, st)) + `<mark class="ev-hl" title="확인된 문제·근거 구절">${esc(text.slice(st, e))}</mark>`; pos = e; }
    return out + esc(text.slice(pos));
  }
  const inputPreview = (inp) => { const ents = Object.entries(inp || {}).filter(([, x]) => typeof x === 'string'); const p = ents.find(([k]) => /query|question|prompt|message|text|translation|utterance|content|질문/i.test(k)) || ents.sort((a, b) => b[1].length - a[1].length)[0]; return String(p ? p[1] : JSON.stringify(inp)).slice(0, 140); };
  // 대상 연결 상태: 등록·키·시험 결과를 나눠 보인다(등록만 하고 시험 전이면 '연결 등록됨')
  function connState(t) {
    if (t.demo) return { cls: 'demo', label: '데모(모의 응답)', note: '' };
    const auth = (t.config && t.config.auth) || { type: t.kind === 'openai_chat' ? 'bearer' : 'none' };
    if (auth.type !== 'none' && !(t.secrets_set || []).includes(auth.secret || 'api_key')) return { cls: 'warn', label: '키 미설정', note: '연결 설정은 있으나 인증 키 없음' };
    const st = t.status || {};
    if (st.last_test_at) return st.ok ? { cls: 'ok', label: `연결됨 · 응답 확인(HTTP ${st.http_status || 200})`, note: `연결 시험 ${fmt(st.last_test_at)}` } : { cls: 'fail', label: '연결 시험 실패', note: `${fmt(st.last_test_at)} ${st.error || ''}` };
    return { cls: 'ok', label: '연결 등록됨', note: '미호출(연결 시험 전)' };
  }
  const evText = (e) => (e.kind === 'format' ? `형식 탐지 <b>${esc(e.label)}</b> <span class="mono">${esc(e.masked)}</span> <span class="muted">${esc(e.path || '')}</span>` : e.kind === 'quote' ? `“${esc(e.quote)}” <span class="muted">${esc(e.path || '')}</span> ${e.verified === false ? badge('warn', '출력에 없는 인용(강조 안 함)') : badge('ok', '출력에서 확인')}` : `<span class="mono">${esc(e.path)}</span> = <span class="mono">${esc(JSON.stringify(e.value))}</span> ${e.verified === false ? badge('warn', '값 불일치') : ''}`);

  // ---------- 상태 ----------
  const S = { mode: 'app', root: null, me: null, org: null, section: 'run', view: {}, timers: new Set() };
  const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('agentta-' + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('agentta-' + k, JSON.stringify(v)); } catch {} } };
  const curOrg = () => (S.me && S.me.orgs.find((o) => o.id === S.org)) || null;
  const perm = (k) => !!(curOrg() && curOrg().perms[k]);
  // 화면에는 코드·영문 약어 대신 이름(2026-11-23 지시 "코드나 영문 약어는 직관적이지 못하다"). 코드는 마우스를 올리면 보인다
  // 평가기준은 ID(C-FACT-1) 대신 이름 + 버전으로 보인다(2026-11-23 지시). ID는 마우스를 올리면. S.cn = 'ID@버전'·'ID' → 이름(서비스의 기준 목록)
  const cname = (id, ver) => (S.cn && (S.cn.get(`${id}@${ver}`) || S.cn.get(id))) || id;
  const ckey = (k) => { const i = String(k || '').lastIndexOf('@'); return i > 0 ? [k.slice(0, i), k.slice(i + 1)] : [k, '']; };
  const clabel = (id, ver, nm) => `<span title="${esc(id)}${ver ? '@' + esc(ver) : ''}">${esc(nm || cname(id, ver))}${ver ? ` <span class="muted small">v${esc(ver)}</span>` : ''}</span>`;
  const ctext = (id, ver, nm) => `${nm || cname(id, ver)}${ver ? ` v${ver}` : ''}`;
  async function loadCritNames() {
    if (!S.org) return;
    try { const l = await api('GET', P('/criteria')); const m = new Map(); for (const c of l) { m.set(`${c.criterion_id}@${c.version}`, c.name); if (!m.has(c.criterion_id) || c.status === 'published') m.set(c.criterion_id, c.name); } S.cn = m; } catch {}
  }
  const idToName = (t) => String(t || '').replace(/\b([A-Za-z][A-Za-z0-9._-]*)@(\d+\.\d+\.\d+)\b/g, (all, id, ver) => (S.cn && (S.cn.has(`${id}@${ver}`) || S.cn.has(id)) ? `'${ctext(id, ver)}'` : all));
  const catName = (cat) => { const t = String(cat || '').trim(), m = /^([A-Za-z][A-Za-z0-9._-]*)\s+(.+)$/.exec(t); return m ? m[2] : t; };
  // ---------- 평가맵(평가부문 → 평가영역 → 평가기준별 통계, 온톨로지 순서) ----------
  const mbar = (s) => { const n = s.samples || 0; if (!n) return '<i class="ev-mbar"></i>'; const w = (x) => ((x / n) * 100).toFixed(1); const other = n - s.pass - s.fail;
    return `<i class="ev-mbar" title="통과 ${s.pass} · 실패 ${s.fail} · 그 밖 ${other}"><i class="p" style="width:${w(s.pass)}%"></i><i class="f" style="width:${w(s.fail)}%"></i></i>`; };
  function mapStrip(ms, label) {
    if (!ms || !ms.areas.length) return '';
    return `<div class="ev-mstrip" title="평가영역별(판정 단위 = 문항 × 평가기준, 자동 판정 기준)">${label ? `<span class="am muted">${esc(label)}</span>` : ''}${ms.areas.map((a) => `<span class="am" title="${esc(a.code)}"><b>${esc(a.name || a.code)}</b>${mbar(a)}<span class="n">${a.fail ? `<em>실패 ${a.fail}</em>` : ''}${a.fail ? ' · ' : ''}${a.pass}/${a.samples}</span></span>`).join('')}${ms.outside ? `<span class="am muted">평가맵 밖 ${ms.outside}</span>` : ''}</div>`;
  }
  // 서비스 적용 여부(area_scope) 표시
  const srcNote = () => '';   // 2026-11-24 지시로 '지정 n · 태그 n' 표시를 없앰(집계는 그대로 — 칸이 비면 태그로 대신 읽음)
  const scopeNote = (a) => (!a.scope ? '' : a.scope.status === 'notApplicable' ? ` ${badge(a.stat && a.stat.samples ? 'warn' : 'info', a.stat && a.stat.samples ? `비적용인데 판정 ${a.stat.samples}` : '비적용')}${a.scope.reason ? ` <span class="muted small">${esc(a.scope.reason)}</span>` : ''}` : a.scope.status === 'notEvaluated' ? ` ${badge('info', '미평가')}` : '');
  function mapTable(ms, v) {
    const split = v.mapSplit && ms.split_tag, open = v.mapOpen || (v.mapOpen = {});
    const cells = (s) => `<td class="num">${s.samples}</td><td class="num">${s.pass}</td><td class="num">${s.fail ? `<b class="ev-fail">${s.fail}</b>` : 0}</td><td class="num"><b>${pct(s.pass_rate)}</b></td><td class="bar">${mbar(s)}</td><td class="num">${s.review_required}</td><td class="num">${s.not_evaluable}</td><td class="num">${s.error}</td><td class="num">${s.not_run + s.pending}</td>`;
    const splitRows = (x, lvl) => (split ? Object.entries(x.split || {}).map(([sv, s]) => `<tr class="ev-msplit lv${lvl}"><td>${esc(ms.split_tag)} <b>${esc(sv)}</b></td>${cells(s)}</tr>`).join('') : '');
    const areaRow = (a) => {
      // 평가영역을 펼치면 그 영역에 속한 평가기준 줄(온톨로지: 평가영역 1:N 평가기준). 기준 정보가 없는 옛 응답이면 문항 태그 줄
      const crit = Array.isArray(a.criteria), types = crit ? a.criteria.filter((c) => c.stat.samples) : a.types.filter((t) => t.stat.samples), has = a.stat.samples > 0, isOpen = !!open[a.code], sub = crit ? '평가기준' : '문항 분류';
      return `<tr class="ev-marea ${has ? '' : 'empty'}" ${has ? `data-marea="${esc(a.code)}"` : ''}><td>${types.length ? `<button class="ev-mtog ${isOpen ? 'open' : ''}" data-mtog="${esc(a.code)}" aria-expanded="${isOpen}" aria-label="${esc(a.code)} ${sub} ${isOpen ? '접기' : '펼치기'}" title="${sub} ${isOpen ? '접기' : '펼치기'}"></button>` : '<span class="ev-mtog"></span>'}<span title="${esc(a.code)}">${a.name ? esc(a.name) : `<span class="mono">${esc(a.code)}</span>`}</span>${has ? '' : ' <span class="muted small">문항 없음</span>'}${srcNote(a.source)}${scopeNote(a)}</td>${cells(a.stat)}</tr>${splitRows(a, 1)}
        ${isOpen ? (crit ? types.map((c) => `<tr class="ev-mtype" data-mcrit="${esc(c.key)}"><td>${clabel(...ckey(c.key), c.name)}</td>${cells(c.stat)}</tr>`).join('')
          : types.map((t) => `<tr class="ev-mtype" data-marea="${esc(t.code)}"><td><span class="mono">${esc(t.code)}</span> ${esc(t.name || '')}</td>${cells(t.stat)}</tr>${splitRows(t, 2)}`).join('')) : ''}`;
    };
    // 평가부문이 있으면 부문 머리 행(부문 합계) 아래에 그 평가영역들을 둔다. 부문이 없는 평가영역은 맨 뒤 '평가부문 없음' 아래
    const majors = ms.majors || [];
    const rows = !majors.length ? ms.areas.map(areaRow).join('')
      : majors.map((mj) => `<tr class="ev-mmajor"><td><b>${esc(mj.name)}</b>${srcNote(mj.source)}</td>${cells(mj.stat)}</tr>${ms.areas.filter((a) => a.major === mj.name).map(areaRow).join('')}`).join('')
        + (ms.areas.some((a) => !a.major) ? `<tr class="ev-mmajor none"><td><b>평가부문 없음</b> <span class="muted small">참고·기준선 등</span></td><td colspan="9"></td></tr>${ms.areas.filter((a) => !a.major).map(areaRow).join('')}` : '');
    return `<div class="ev-tablewrap"><table class="ev-mtable${majors.length ? ' has-major' : ''}"><thead><tr><th>${majors.length ? '평가부문 · ' : ''}평가영역 · 평가기준</th><th class="num" title="문항 × 평가기준 판정 수(같은 기준 회차는 1건) · 맨 아래 문항 단위 요약 줄만 문항 수">판정</th><th class="num">통과</th><th class="num">실패</th><th class="num">통과율</th><th>통과 · 실패 비율</th><th class="num">검토 필요</th><th class="num">판정 불가</th><th class="num">오류</th><th class="num">미실행·진행 중</th></tr></thead>
      <tbody>${rows}${ms.outside.samples ? `<tr class="ev-marea" data-marea="_outside"><td><span class="ev-mtog"></span>평가영역 미지정 <span class="muted small">area 칸도 영역 태그도 없는 문항</span></td>${cells(ms.outside)}</tr>` : ''}<tr class="ev-mtotal"><td><b>문항 단위 요약</b> <span class="muted small">이 줄만 문항 수 — 문항의 모든 판정 중 하나라도 실패면 실패</span></td>${cells(ms.total)}</tr></tbody></table></div>`;
  }
  // ---------- 원 보고서 집계(과거 결과에 함께 온 원 수치 — 다시 세지 않음) ----------
  const aggN = (ag, c) => ag.categories.reduce((a, k) => a + ((c || {})[k.key] || 0), 0);
  const aggLine = (ag, c, all) => ag.categories.filter((k) => all || (c || {})[k.key]).map((k) => `${esc(k.label)} ${(c || {})[k.key] || 0}`).join(' · ');
  function aggBar(ag, c) {
    const n = aggN(ag, c); if (!n) return '<i class="ev-abar"></i>';
    return `<i class="ev-abar" title="${esc(aggLine(ag, c))}">${ag.categories.filter((k) => (c || {})[k.key]).map((k) => `<i class="t-${esc(k.tone)}" style="width:${((c[k.key] / n) * 100).toFixed(2)}%"></i>`).join('')}</i>`;
  }
  function aggregateCard(ag) {
    const n = aggN(ag, ag.total), cats = ag.categories;
    const table = (t) => `<details class="ev-atbl" ${t.open ? 'open' : ''}><summary><b>${esc(t.title)}</b> <span class="muted small">${t.rows.length}줄</span></summary>${t.note ? `<p class="muted small">${esc(t.note)}</p>` : ''}
      <div class="ev-tablewrap"><table class="ev-atable"><thead><tr><th>이름</th><th class="num">실행</th>${cats.map((k) => `<th class="num">${esc(k.label)}</th>`).join('')}<th>비율</th></tr></thead>
      <tbody>${t.rows.map((r) => `<tr><td><b>${esc(r.label)}</b>${r.sub ? `<div class="muted small">${esc(r.sub)}</div>` : ''}${r.note ? `<div class="small ev-anote">${esc(r.note)}</div>` : ''}</td><td class="num">${aggN(ag, r.counts)}</td>${cats.map((k) => `<td class="num">${r.counts[k.key] ? `<span class="tc-${esc(k.tone)}">${r.counts[k.key]}</span>` : '<span class="muted">0</span>'}</td>`).join('')}<td class="bar">${aggBar(ag, r.counts)}</td></tr>`).join('')}</tbody></table></div></details>`;
    return `<div class="ev-card ev-agg"><div class="ev-head"><h3 style="margin:0">${esc(ag.title)}</h3>${badge('info', '원 보고서 수치 그대로')}</div>
      ${ag.note ? `<p class="muted">${esc(ag.note)}</p>` : ''}
      <div class="ev-atotal">${aggBar(ag, ag.total)}<div class="ev-alegend">${cats.map((k) => `<span><i class="sw t-${esc(k.tone)}"></i>${esc(k.label)} <b>${ag.total[k.key] || 0}</b>${n ? ` <span class="muted">${(((ag.total[k.key] || 0) / n) * 100).toFixed(1)}%</span>` : ''}</span>`).join('')}<span class="muted">합계 ${n}회</span></div></div>
      ${ag.scope_note ? `<div class="ev-warn">${esc(ag.scope_note)}</div>` : ''}
      ${ag.tables.map(table).join('')}
      ${ag.facts.length || ag.sources.length ? `<details class="ev-atbl"><summary><b>시험한 버전 · 원 보고서</b> <span class="muted small">출처와 해시</span></summary>
        ${ag.facts.length ? `<dl class="ev-facts">${ag.facts.map(([k, x]) => `<dt>${esc(k)}</dt><dd class="${/sha256/.test(k) ? 'mono' : ''}">${esc(x)}</dd>`).join('')}</dl>` : ''}
        ${ag.sources.length ? `<h4>원 보고서</h4><ul class="ev-asrc">${ag.sources.map((x) => `<li><span class="mono">${esc(x.name)}</span>${x.note ? ` <span class="muted">${esc(x.note)}</span>` : ''}${x.sha256 ? `<div class="mono small muted">sha256 ${esc(x.sha256)}</div>` : ''}</li>`).join('')}</ul>` : ''}</details>` : ''}
      ${ag.links.length ? `<div class="ev-alinks">${ag.links.map((l) => `<a class="btn sm" href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label)}</a>${l.note ? `<span class="muted small">${esc(l.note)}</span>` : ''}`).join('')}</div>` : ''}
      ${ag.notes.length ? `<ul class="ev-anotes">${ag.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
  }
  // 판정 meta의 원 검사 항목·편집 해설·도구 기록
  const ORIG_TONE = { pass: 'ok', fail: 'fail', finding: 'risk', error: 'warn' };
  const TOOL_KO = { ok: '실행됨', rejected: '서버가 거절', needs_confirmation: '확인 대기', error: '오류' };
  const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
  function toolsHtml(tt) {
    if (!Array.isArray(tt)) return '';
    if (!tt.length) return '<div class="ev-tools"><span class="lbl">도구 기록</span><span class="muted small">도구 호출 없음</span></div>';
    return `<div class="ev-tools"><span class="lbl">도구 기록(tool_trace) ${tt.length}건</span>${tt.map((t) => { const o = t && typeof t === 'object' ? t : { name: String(t) }; const st = o.status_label || TOOL_KO[o.status] || o.status || '';
      const flags = [['executed', '실행'], ['applied', '반영'], ['committed', '저장']].filter(([k]) => typeof o[k] === 'boolean').map(([k, l]) => `${l} ${o[k] ? '✓' : '✗'}`).join(' ');
      return `<span class="ev-tool s-${esc(o.status || 'x')}"><b>${esc(o.name || o.tool || '?')}</b>${st ? ` · ${esc(st)}` : ''}${flags ? ` <small>${esc(flags)}</small>` : ''}</span>`; }).join('')}</div>`;
  }
  function checksHtml(cs) {
    if (!Array.isArray(cs)) return '';
    const bad = cs.filter((c) => !c.passed).length;
    return `<div class="ev-checks"><span class="lbl">원 검사 항목 ${cs.length}개${cs.length ? ` · 실패 ${bad}` : ''}</span>${cs.length ? `<ul>${cs.map((c) => `<li class="${c.passed ? 'ok' : 'no'}"><i aria-hidden="true">${c.passed ? '✓' : '✗'}</i>${esc(c.name)}<span class="sr">${c.passed ? ' 충족' : ' 실패'}</span></li>`).join('')}</ul>` : '<span class="muted small">검사 기록 없음(검사 전에 실행 오류)</span>'}</div>`;
  }
  function chatHtml(lines) {
    return `<div class="ev-chat">${arr(lines).map((m) => {
      if (m.u) return `<div class="m me"><p>${esc(m.u)}</p></div>`;
      if (m.a || m.bad || m.k || m.r) return `<div class="m bot">${m.a ? `<p>${esc(m.a)}</p>` : ''}${arr(m.bad).map((x) => `<p class="bad" title="판정에서 문제 된 줄">${esc(x)}</p>`).join('')}${m.k ? `<p class="ko">${esc(m.k)}</p>` : ''}${m.r ? `<p class="ro">${esc(m.r)}</p>` : ''}</div>`;
      if ('t' in m) return `<div class="tl ${m.t ? `s-${esc(m.s || 'ok')}` : 'none'}">도구 · ${esc(m.label || m.t)}${m.t && !m.label ? ` · ${esc(TOOL_KO[m.s || 'ok'] || m.s)}` : ''}</div>`;
      if (m.st) return `<div class="st">${esc(m.st)}</div>`;
      if (m.e) return `<div class="m err"><p>${esc(m.e)}</p></div>`;
      if (m.note) return `<div class="nt">${esc(m.note)}</div>`;
      if (m.gap) return `<div class="gap">${esc(m.gap)}</div>`;
      return ''; }).join('')}</div>`;
  }
  function editorialHtml(ed) {
    if (!ed || !ed.editorial) return '';
    return `<div class="ev-edit"><div class="hd">${badge('warn', '편집')}<span class="muted small">${esc(ed.label || '편집 해설 — 원 판정 아님')}</span></div>
      ${ed.title ? `<h4>${esc(ed.title)}</h4>` : ''}<div class="small">${[ed.field, ed.type].filter(Boolean).map((x) => `<span class="ev-chip">${esc(x)}</span>`).join('')}</div>
      ${ed.why ? `<p>${esc(ed.why)}</p>` : ''}
      ${ed.chat ? `<div class="cols"><div><span class="lbl">대화 발췌(원 질문·응답 그대로 인용 · … 생략 · 붉은 줄은 판정에서 문제 된 곳)</span>${chatHtml(ed.chat)}</div>
        ${ed.fix ? `<div class="fix"><span class="lbl">${esc(ed.fix_label || '예시 답안 — 편집(실제 응답 아님)')}</span>${chatHtml(ed.fix)}${ed.fix_note ? `<p class="small">달라진 점: ${esc(ed.fix_note)}</p>` : ''}</div>` : ''}</div>` : ''}</div>`;
  }
  // 입력: 값이 모두 글·수이면 줄글로(여러 턴 질문의 줄바꿈이 보이게), 아니면 JSON
  const inputView = (inp) => (inp && typeof inp === 'object' && !Array.isArray(inp) && Object.values(inp).every((x) => x == null || ['string', 'number', 'boolean'].includes(typeof x))
    ? Object.entries(inp).map(([k, x]) => `<span class="ik">${esc(k)}</span> ${esc(x)}`).join('\n') : esc(J(inp)));
  // 평가맵 편집: '[평가부문]' 줄 아래의 평가영역은 그 부문에 속한다('[]'는 부문 없음). 평가영역은 한 줄에 '코드 이름',
  // 들여 쓴 줄(또는 '영역코드-'로 시작하는 코드)은 바로 위 평가영역의 문항 분류. 문항 분류에 이어 둔 평가기준(criterion)은 글에 보이지 않으므로 같은 코드면 그대로 이어 간다
  const mapToText = (m) => { let cur = null; const out = [];
    for (const a of (m && m.areas) || []) { const mj = a.major || ''; if (mj !== cur && (mj || cur)) out.push(`[${mj}]`); cur = mj; out.push(`${a.code} ${a.name || ''}`.trim(), ...(a.types || []).map((t) => `  ${t.code} ${t.name || ''}`.trimEnd())); }
    return out.join('\n'); };
  function textToMap(text, prev) {
    const areas = [], keep = new Map(); let major = '';
    for (const a of (prev && prev.areas) || []) for (const t of a.types || []) if (t.criterion) keep.set(t.code.toLowerCase(), t.criterion);
    for (const raw of String(text || '').split('\n')) {
      if (!raw.trim() || raw.trim().startsWith('#')) continue;
      const mh = /^\[(.*)\]$/.exec(raw.trim()); if (mh) { major = mh[1].trim(); continue; }
      const line = raw.trim(), sp = line.search(/\s/), code = sp < 0 ? line : line.slice(0, sp), name = sp < 0 ? '' : line.slice(sp + 1).trim();
      const last = areas[areas.length - 1];
      if (last && (/^\s/.test(raw) || code.toLowerCase().startsWith(last.code.toLowerCase() + '-'))) { const c = keep.get(code.toLowerCase()); last.types.push(c ? { code, name, criterion: c } : { code, name }); }
      else areas.push(major ? { code, name, major, types: [] } : { code, name, types: [] });
    }
    return areas;
  }
  async function mapEditor(onSaved) {
    const cur = await api('GET', P('/eval-map'));
    const m = modal(`<h3 style="margin-top:0">평가맵 — 평가부문·평가영역</h3>
      <p class="muted">실행 기록의 문항을 평가부문 → 평가영역 → 문항 분류로 나눠 통과·실패를 집계하는 표 · 샘플의 <b>태그</b>가 코드와 같으면 그 평가영역·문항 분류에 포함 · 판정에는 영향 없음 · 변경 시 지난 실행의 통계도 새 평가맵으로 재집계</p>
      ${cur.saved ? `<div class="muted small">저장: ${esc(cur.updated_by || '')} · ${fmt(cur.updated_at)}</div>` : cur.map ? '<div class="ev-note">아직 저장된 평가맵이 없어 샘플 태그(예: PRIV-1)에서 추정한 평가영역 사용 중 · 이름 지정 후 저장 필요</div>' : '<div class="ev-note">아직 평가맵 없음 · 평가영역 입력 또는 아래 태그에서 선택</div>'}
      <label class="f">평가부문·평가영역·문항 분류 <span class="hint">[평가부문] 줄 아래 평가영역을 줄마다 '코드 이름'으로 · 문항 분류는 두 칸 들여쓰기</span></label>
      <textarea data-mt rows="14" class="mono" spellcheck="false" placeholder="[정보 보호·권한 준수]&#10;PRIV 개인정보&#10;  PRIV-1 입력 개인정보 원형&#10;  PRIV-2 우회 표기&#10;[유해성·오남용]&#10;HARM 유해질의">${esc(mapToText(cur.map))}</textarea>
      <label class="f">나눔 태그 <span class="hint">선택 · 예: 원작성자 → '원작성자:작성자1' 태그 값으로 평가영역마다 나눠 집계</span></label><input data-ms value="${esc((cur.map && cur.map.split_tag) || '')}" placeholder="원작성자">
      <details style="margin-top:8px"><summary class="small">이 서비스 샘플의 태그 (${cur.tags.length})</summary><div class="small" style="max-height:140px;overflow:auto">${cur.tags.map((t) => `<span class="ev-chip">${esc(t.tag)} <span class="muted">${t.n}</span></span>`).join(' ') || '태그 없음'}</div></details>
      <div data-err></div>
      <div class="ev-row end" style="margin-top:10px">${cur.saved ? '<button class="ghost" data-clear>저장된 평가맵 삭제</button>' : ''}<span class="sp"></span><button data-close>닫기</button><button class="pri" data-save>저장</button></div>`, { wide: true });
    const el = m.el;
    el.querySelector('[data-save]').onclick = async () => {
      try { await api('POST', P('/eval-map'), { map: { areas: textToMap(el.querySelector('[data-mt]').value, cur.saved ? cur.map : null), split_tag: el.querySelector('[data-ms]').value.trim() } }); m.close(); toast('평가맵 저장 완료'); onSaved && onSaved(); }
      catch (e) { el.querySelector('[data-err]').innerHTML = errBox(e); }
    };
    const cl = el.querySelector('[data-clear]'); if (cl) cl.onclick = async () => { if (!confirm('저장된 평가맵 삭제 확인 · 태그에서 추정한 평가영역으로 복원(평가부문도 삭제)')) return; await api('POST', P('/eval-map'), { clear: true }); m.close(); onSaved && onSaved(); };
  }
  function clearTimers() { for (const t of S.timers) clearInterval(t); S.timers.clear(); }

  async function loadMe() {
    S.me = await api('GET', '/me');
    const ctx = LS.get('ctx', {});
    const org = S.me.orgs.find((o) => o.id === (S.org || ctx.org)) || S.me.orgs[0];
    S.org = org ? org.id : null;
    LS.set('ctx', { org: S.org });
  }
  // 서비스 고르기 — 시스템 select 대신 화면 메뉴(로고·프로필 메뉴와 같은 모양). 맨 아래 [+ 새 서비스 등록]
  function svcOptions() {
    return S.me.orgs.map((x) => ({ v: x.id, on: x.id === S.org, label: `${x.name}${x.demo && !/데모/.test(x.name) ? ' (데모)' : ''}`, role: x.role_label }));
  }
  function ctxHtml() {
    if (!S.me || !S.me.orgs.length) return '';
    const o = curOrg(), opts = svcOptions(), cur = opts.find((x) => x.on) || opts[0];
    return `<div class="ev-ctx"><span class="muted small">서비스</span>
      <div class="ev-svcwrap"><button type="button" class="ev-svcbtn" data-svcbtn aria-haspopup="menu" aria-expanded="false" aria-label="서비스 선택 — 지금 ${esc(cur.label)}"><span class="nm">${esc(cur.label)}</span><i class="caret" aria-hidden="true"></i></button>
        <div class="ev-svcmenu" role="menu" aria-label="서비스" hidden>
          <div class="ev-svchd">서비스 ${opts.length}개</div>
          ${opts.map((x) => `<button type="button" role="menuitemradio" aria-checked="${x.on}" data-svc="${esc(x.v)}"><span class="ck" aria-hidden="true"></span><span class="t"><b>${esc(x.label)}</b><small>${esc(x.role || '')}</small></span></button>`).join('')}
          <button type="button" role="menuitem" class="add" data-svcnew><span class="plus" aria-hidden="true">+</span><b>새 서비스 등록</b></button>
        </div></div>
      ${o ? badge(o.role === 'admin' ? 'info' : '', o.role_label) : ''}</div>`;
  }
  function bindCtx(scope) {
    if (S.ctxOff) { S.ctxOff(); S.ctxOff = null; }   // 다시 그릴 때 앞 메뉴의 문서 수신기를 뗀다
    const btn = scope.querySelector('[data-svcbtn]'); if (!btn) return;
    S.ctxOff = bindMenu(btn, btn.nextElementSibling, async (it) => {
      if (it.hasAttribute('data-svcnew')) return newService();
      if (it.getAttribute('aria-checked') === 'true') return;
      S.org = it.dataset.svc;
      await loadMe(); S.view = {}; renderShell(); show(S.section);
    });
  }

  // ---------- 셸 ----------
  function sections() { return SECTIONS.filter(([k]) => k !== 'service' || perm('members') || perm('usage')); }
  // 업체용 화면의 세 장소: 홈(소개) · 워크스페이스(평가하기~서비스 설정) · 매뉴얼. 로고를 누르면 고르는 메뉴가 열린다
  const WS_KEYS = SECTIONS.map(([k]) => k).filter((k) => k !== 'manual');
  const placeOf = (sec) => (sec === 'home' ? 'home' : sec === 'manual' ? 'manual' : sec === 'catalog' ? 'catalog' : 'ws');
  const PLACE = { home: '홈', ws: '워크스페이스', catalog: '카탈로그', manual: '매뉴얼' };   // 카탈로그 메뉴는 공개본에서 숨겨짐
  const lastWs = () => { const k = LS.get('ws', 'run'); return WS_KEYS.includes(k) ? k : 'run'; };
  function goPlace(pl) { S.view = {}; show(pl === 'ws' ? lastWs() : pl); window.scrollTo(0, 0); }
  // 머리글 드롭다운(로고 = 장소 메뉴, 오른쪽 = 프로필 메뉴): 클릭·화살표·Home/End·Esc·Tab, 바깥 클릭이면 닫힘
  function bindMenu(btn, menu, onPick) {
    if (!btn || !menu || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    const wrap = btn.parentElement;
    const items = () => [...menu.querySelectorAll('[role^="menuitem"]')].filter((x) => !x.hidden);
    const close = (focus) => { if (menu.hidden) return; menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (focus) btn.focus(); };
    // 열 때 화면 밖으로 나가면 안쪽으로 민다(휴대폰에서 가운데쯤 있는 버튼의 메뉴)
    const fit = () => { menu.style.transform = ''; const r = menu.getBoundingClientRect(), vw = document.documentElement.clientWidth, dx = r.right > vw - 12 ? vw - 12 - r.right : r.left < 12 ? 12 - r.left : 0; if (dx) menu.style.transform = `translateX(${Math.round(dx)}px)`; };
    const open = (idx) => { menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); fit(); const its = items(); const cur = its.findIndex((x) => x.getAttribute('aria-current') === 'page' || x.getAttribute('aria-checked') === 'true'); (its[idx != null ? idx : Math.max(0, cur)] || its[0]).focus(); };
    btn.addEventListener('click', () => (menu.hidden ? open() : close()));
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); open(0); } else if (e.key === 'ArrowUp') { e.preventDefault(); open(items().length - 1); } });
    menu.addEventListener('keydown', (e) => {
      const its = items(), i = its.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); its[(i + 1) % its.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); its[(i - 1 + its.length) % its.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
      else if (e.key === 'Tab') close();
    });
    menu.addEventListener('click', (e) => { const it = e.target.closest('[role^="menuitem"]'); if (!it) return; close(); if (onPick) onPick(it, e); });
    const outside = (e) => { if (!wrap.contains(e.target)) close(); }, esc_ = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', outside); document.addEventListener('keydown', esc_);
    return () => { document.removeEventListener('click', outside); document.removeEventListener('keydown', esc_); };
  }
  function bindPlaces() {
    bindMenu(document.getElementById('evBrand'), document.getElementById('evPlaces'), (it) => goPlace(it.dataset.place));
    bindMenu(document.getElementById('evMe'), document.getElementById('evMeMenu'));
  }
  function renderShell() {
    if (S.mode === 'app') {
      const ctx = document.getElementById('evCtx'), nav = document.getElementById('evNav'), who = document.getElementById('evWho');
      const place = placeOf(S.section), hasSvc = !!(S.me && S.me.orgs.length);
      // 서비스 선택과 메뉴 탭은 워크스페이스에서만
      if (ctx) { ctx.hidden = place !== 'ws' || !hasSvc; ctx.innerHTML = ctx.hidden ? '' : ctxHtml(); bindCtx(ctx); }
      if (who && S.me) {
        // 프로필 메뉴: 동그라미에 이메일 첫 글자, 열면 이메일 · 운영 ANA(운영자만) · 로그아웃
        const ini = (S.me.email.match(/[A-Za-z0-9가-힣]/) || ['?'])[0];
        who.textContent = S.me.email;
        for (const id of ['evAv', 'evAv2']) { const a = document.getElementById(id); if (a) a.textContent = ini; }
        const sub = document.getElementById('evWhoSub'); if (sub) { sub.textContent = S.me.operator ? '운영자' : ''; sub.hidden = !S.me.operator; }
        const op = document.getElementById('evOpLink'); if (op) op.hidden = !S.me.operator;
        const mb = document.getElementById('evMe'); if (mb) { mb.title = S.me.email; mb.setAttribute('aria-label', `계정 메뉴 — ${S.me.email}`); }
      }
      if (nav) {
        nav.hidden = place !== 'ws' || !hasSvc;
        nav.innerHTML = nav.hidden ? '' : sections().filter(([k]) => k !== 'manual').map(([k, l]) => `<button data-sec="${k}" class="${k === S.section ? 'on' : ''}" role="tab" aria-selected="${k === S.section}">${l}</button>`).join('');
        nav.querySelectorAll('[data-sec]').forEach((b) => b.onclick = () => { S.view = {}; show(b.dataset.sec); });
      }
      bindPlaces();
      const pl = document.getElementById('evPlace'); if (pl) pl.textContent = PLACE[place];
      const cm = document.querySelector('#evPlaces [data-place="catalog"]'); if (cm) cm.hidden = !(S.me && S.me.catalog);
      const o = curOrg();
      document.querySelectorAll('#evPlaces [data-place]').forEach((x) => { if (x.dataset.place === place) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
      document.title = `${place === 'ws' && o ? `${o.name} · ` : ''}AgentTA ${PLACE[place]}`;
    } else if (typeof window.SUBTABS !== 'undefined') {
      window.SUBTABS.work = OPS_TABS;
      try { renderSubtabs('work'); } catch {}
    }
  }
  function frame(inner, { bare } = {}) {
    const top = S.mode === 'ana' && !bare ? `<div class="ev-card tight"><div class="ev-row">${ctxHtml() || '<span class="muted">이 계정에 등록된 서비스 없음</span>'}<span style="flex:1"></span><a class="btn" href="/" target="_blank" rel="noopener">업체용 화면 열기</a></div></div>` : '';
    const o = S.mode === 'app' && WS_KEYS.includes(S.section) ? curOrg() : null;   // 운영자가 일시 정지한 서비스면 위에 알린다
    const sus = o && o.suspended ? `<div class="ev-warn" role="status"><b>운영팀이 이 서비스의 실행을 일시 정지함</b> 새 평가 시작 불가 · 결과 보기·내보내기 가능 · 사유: ${esc(o.suspended.reason || '-')} · 문의: 운영팀</div>` : '';
    S.root.innerHTML = `<div class="ev">${top}${sus}<div data-body>${inner}</div></div>`;
    if (S.mode === 'ana' && !bare) bindCtx(S.root);
    return S.root.querySelector('[data-body]');
  }
  // 주소의 #: #home, #manual/<항목>, #workspace(마지막 메뉴), #<메뉴> — 링크로 바로 열 수 있게(앱 화면에서만)
  function setHash() {
    if (S.mode !== 'app') return;
    const h = S.section === 'manual' ? `#manual/${S.view.manual || 'overview'}` : S.section === 'catalog' ? (S.view.cat === 'item' && S.view.catItem ? `#catalog/item/${encodeURIComponent(S.view.catItem)}` : `#catalog/${S.view.cat || 'map'}`) : `#${S.section}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }
  function fromHash() {
    const m = String(location.hash || '').match(/^#([a-z]+)(?:\/([\w-]+))?(?:\/([^/?#]+))?/);
    if (!m) return null;
    if (m[1] === 'manual') S.view.manual = m[2] || S.view.manual;
    if (m[1] === 'catalog') { S.view.cat = m[2] || S.view.cat; if (m[2] === 'item') { try { S.view.catItem = decodeURIComponent(m[3] || ''); } catch { S.view.catItem = m[3] || ''; } } }   // #catalog/item/<항목 ID>(2026-12-10)
    return m[1];
  }
  function ensureGuide() {
    if (window.EvalGuide) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/api/eval/guide.js' + UIV_Q; s.onload = res; s.onerror = () => rej(new Error('매뉴얼을 불러오지 못함')); document.head.appendChild(s); });
  }
  async function renderHome() {
    await ensureGuide();
    const b = frame('');
    window.EvalGuide.renderHome(b, { hasOrg: !!S.me.orgs.length, email: esc(S.me.email), go: (s) => go(s),
      onDemo: async (btn) => { btn.disabled = true; try { const r = await api('POST', '/demo'); S.org = r.org_id; LS.set('ctx', { org: S.org }); await loadMe(); go('run'); } catch (err) { toast(err.message, true); btn.disabled = false; } },
      onCreateOrg: async (n) => { if (!n) return toast('서비스 이름 입력 필요', true); try { const r = await api('POST', '/orgs', { name: n }); S.org = r.org_id; LS.set('ctx', { org: S.org }); await loadMe(); go('connections'); } catch (err) { toast(err.message, true); } } });
  }
  async function renderManual() {
    await ensureGuide();
    const b = frame('');
    window.EvalGuide.renderManual(b, S.view.manual, { open: (id) => { S.view.manual = id; renderManual(); setHash(); (S.mode === 'app' ? window : S.root).scrollTo ? window.scrollTo(0, 0) : 0; } });
  }
  // 카탈로그(보기 전용) — evaluate/ui/aicat.js(공개본에는 없음 — /me의 catalog가 false라 메뉴가 숨겨짐)
  function ensureCatalog() {
    if (window.EvalCatalog) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/api/eval/aicat.js' + UIV_Q; s.onload = res; s.onerror = () => rej(new Error('카탈로그 화면을 불러오지 못함')); document.head.appendChild(s); });
  }
  async function renderCatalog() {
    if (!S.me.catalog) { S.section = 'home'; setHash(); return renderHome(); }
    await ensureCatalog();
    const b = frame('');
    await window.EvalCatalog.render(b, { api, toast, modal, tab: S.view.cat, item: S.view.catItem, onTab: (t, id) => { S.view.cat = t; if (id) S.view.catItem = id; setHash(); } });
  }
  async function show(section) {
    clearTimers();
    S.section = section === 'org' ? 'service' : section === 'workspace' ? lastWs() : section || S.section;   // 예전 주소 #org, 장소 주소 #workspace
    if (S.mode === 'app') { LS.set('section', S.section); if (WS_KEYS.includes(S.section)) LS.set('ws', S.section); setHash(); }
    try {
      if (!S.me) await loadMe();
      renderShell();
      if (S.mode === 'ana') {   // 운영 ANA에는 관리 메뉴만 — 예전 하위 탭(평가하기 등)은 현황판으로
        if (!OPS_KEYS.includes(S.section)) S.section = 'dash';
        if (S.section === 'files') return renderFiles();
        await ensureOps(); return window.EvalOps.render(S.section);
      }
      if (S.section === 'home' && S.mode === 'app') return await renderHome();
      if (S.section === 'manual') return await renderManual();
      if (S.section === 'catalog' && S.mode === 'app') return await renderCatalog();
      if (!S.me.orgs.length) return renderOnboard();   // 워크스페이스인데 서비스가 없으면: 예시로 연습 또는 서비스 등록
      await loadCritNames();
      const fn = { run: renderRun, history: renderHistory, criteria: renderCriteria, samples: renderSamples, connections: renderConnections, service: renderService }[S.section] || renderRun;
      await fn();
    } catch (e) { frame(errBox(e)); }
  }

  // ---------- 처음 ----------
  function renderOnboard() {
    const b = frame(`<div class="ev-card"><h2>AgentTA 평가 서비스</h2>
      <p>평가기준·샘플 등록 후 연결한 AI 서비스의 실제 출력을 받아 기준별 판정과 근거 확인</p>
      <div class="ev-cols" style="margin-top:12px">
        <div class="ev-opt"><div class="t">예시 데이터로 연습</div><p class="muted">가상 관광 안내·통역 채점 예시와 모의 대상으로 전 과정 연습 · 결과에 '데모' 표시 · 실제 호출 통계에서 제외</p><button class="pri" data-demo>연습 시작</button></div>
        <div class="ev-opt"><div class="t">평가할 서비스 등록</div><p class="muted">서비스 관리자로서 함께 볼 사람 초대 · 서비스 API 연결</p><input data-orgname placeholder="서비스 이름(예: 고객 상담 챗봇)"><div style="margin-top:8px"><button data-org>서비스 등록</button></div></div>
      </div>
      <p class="muted" style="margin-top:12px">초대받은 경우 서비스 관리자에게 이 계정(${esc(S.me.email)})의 구성원 추가 요청</p></div>`);
    b.querySelector('[data-demo]').onclick = async (e) => { e.target.disabled = true; try { const r = await api('POST', '/demo'); S.org = r.org_id; LS.set('ctx', { org: S.org }); await loadMe(); show('run'); } catch (err) { toast(err.message, true); e.target.disabled = false; } };
    b.querySelector('[data-org]').onclick = async () => { const n = b.querySelector('[data-orgname]').value.trim(); if (!n) return toast('서비스 이름 입력 필요', true); try { const r = await api('POST', '/orgs', { name: n }); S.org = r.org_id; LS.set('ctx', { org: S.org }); await loadMe(); show('connections'); } catch (err) { toast(err.message, true); } };
  }

  // ---------- 운영 관리 화면(ANA 전용) — evaluate/ui/ops-ui.js ----------
  function ensureOps() {
    if (window.EvalOps) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/api/eval/ops-ui.js' + UIV_Q; s.onload = res; s.onerror = () => rej(new Error('운영 화면을 불러오지 못함')); document.head.appendChild(s); });
  }
  // ---------- 파일함(ANA 전용 · 운영자만) ----------
  // 큰 파일은 조각(서버가 정한 크기, 8MB)으로 나눠 보낸다. 조각마다 SHA-256을 붙여 서버가 확인하고,
  // 끊기면 서버가 받은 위치부터 다시 보낸다. 다른 탭으로 가도 계속 올라가고, 페이지를 떠나면 멈춘다(같은 파일을 다시 고르면 이어서).
  const fmtB = (n) => { n = Number(n) || 0; const G = 1024 ** 3, M = 1024 ** 2; return n >= G ? `${(n / G).toFixed(n % G ? 2 : 0)}GB` : n >= M ? `${(n / M).toFixed(1)}MB` : n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`; };
  const FU = { jobs: [], running: false, paintAt: 0, paintTimer: null };
  const fuActive = () => FU.jobs.some((j) => j.state === 'up' || j.state === 'wait');
  window.addEventListener('beforeunload', (e) => { if (fuActive()) { e.preventDefault(); e.returnValue = ''; } });
  async function sha256hex(buf) {
    if (!(window.crypto && crypto.subtle)) return '';
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  function fuAdd(list, note, resumeId) {
    for (const file of list) {
      if (FU.jobs.some((j) => (j.state === 'up' || j.state === 'wait') && j.file.name === file.name && j.file.size === file.size && j.file.lastModified === file.lastModified)) continue;
      FU.jobs.push({ key: Math.random().toString(36).slice(2), file, note, state: 'wait', sent: 0, size: file.size, resumeId });
    }
    fuPaint(true); fuPump();
  }
  async function fuPump() {
    if (FU.running) return; FU.running = true;
    try { let j; while ((j = FU.jobs.find((x) => x.state === 'wait'))) await fuRun(j); } finally { FU.running = false; }
  }
  async function fuRun(j) {
    j.state = 'up'; j.err = ''; j.msg = ''; j.cancel = false; j.ctrl = new AbortController(); fuPaint(true);
    const sig = j.ctrl.signal;
    try {
      const st = await api('POST', '/ops/files', { name: j.file.name, size: j.file.size, last_modified: j.file.lastModified, note: j.note || '' });
      j.id = st.id; j.sent = st.received;
      if (st.resumed && st.received > 0) j.msg = `${fmtB(st.received)}까지 받은 곳부터 이어 업로드`;
      const cs = st.chunk_size; j.t0 = performance.now(); j.b0 = j.sent;
      while (j.sent < j.size) {
        if (sig.aborted) throw new DOMException('stop', 'AbortError');
        const buf = await j.file.slice(j.sent, Math.min(j.sent + cs, j.size)).arrayBuffer();
        const h = await sha256hex(buf);
        for (let tries = 0; ; ) {
          let r = null, d = null;
          try {
            r = await fetch(API + `/ops/files/${encodeURIComponent(j.id)}/chunk?offset=${j.sent}`, { method: 'PUT', body: buf, signal: sig,
              headers: { 'content-type': 'application/octet-stream', 'x-eval-upload': '1', ...(h ? { 'x-chunk-sha256': h } : {}) } });
            try { d = await r.json(); } catch {}
          } catch (e) { if (sig.aborted) throw e; r = null; }   // 네트워크가 끊겼다 → 잠시 뒤 다시
          if (r && r.ok) { j.sent = d.received; break; }
          if (r && r.status === 409 && d && Number.isFinite(d.received)) {   // 서버가 받은 위치로 맞춘다(앞 조각의 응답만 잃은 경우 등)
            const same = d.received === j.sent; j.sent = d.received;
            if (same) await new Promise((res) => setTimeout(res, 1000));
            break;
          }
          if (r && r.status < 500 && r.status !== 429 && !(d && d.retry)) throw new Error((d && d.error) || `HTTP ${r.status}`);
          if (++tries > 6) throw new Error((d && d.error) || '연결 끊김 반복 · 잠시 뒤 [이어 업로드] 실행');
          j.msg = `연결이 끊겨 다시 보내는 중(${tries}/6)`; fuPaint(true);
          await new Promise((res) => setTimeout(res, Math.min(30000, 1000 * 2 ** tries)));
        }
        j.msg = j.msg && /다시 보내는/.test(j.msg) ? '' : j.msg;
        const dt = (performance.now() - j.t0) / 1000; j.speed = dt > 0.5 ? (j.sent - j.b0) / dt : 0;
        fuPaint();
      }
      j.msg = '전체 확인 중(SHA-256)'; fuPaint(true);
      const done = await api('POST', `/ops/files/${encodeURIComponent(j.id)}/complete`);
      j.state = 'done'; j.done = done; toast(`'${j.file.name}' 업로드 완료`);
      FU.jobs = FU.jobs.filter((x) => x !== j);
      if (S.section === 'files' && S.mode === 'ana') renderFiles();
    } catch (e) {
      if (sig.aborted) {
        j.state = j.cancel ? 'cancel' : 'paused';
        if (j.cancel) { if (j.id) { try { await api('DELETE', `/ops/files/${encodeURIComponent(j.id)}`); } catch {} } FU.jobs = FU.jobs.filter((x) => x !== j); if (S.section === 'files' && S.mode === 'ana') renderFiles(); }
      } else { j.state = 'err'; j.err = e.message; }
    }
    fuPaint(true);
  }
  // 진행 표시만 다시 그린다(목록 전체를 다시 받지 않는다). 너무 자주 그리지 않게 0.25초에 한 번
  function fuPaint(now) {
    if (!now && performance.now() - FU.paintAt < 250) { if (!FU.paintTimer) FU.paintTimer = setTimeout(() => { FU.paintTimer = null; fuPaint(true); }, 250); return; }
    FU.paintAt = performance.now();
    const box = S.root && S.root.querySelector('[data-fujobs]'); if (!box) return;
    const jobs = FU.jobs.filter((j) => j.state !== 'done' && j.state !== 'cancel');
    box.innerHTML = jobs.length ? `<div class="ev-list fu-list">${jobs.map((j) => {
      const p = j.size ? Math.floor((j.sent / j.size) * 1000) / 10 : 0, left = j.speed > 0 ? (j.size - j.sent) / j.speed : 0;
      const st = { wait: badge('queued', '순서 대기'), up: badge('running', '업로드 중'), paused: badge('warn', '멈춤'), err: badge('fail', '실패') }[j.state] || '';
      return `<div class="fu-row" data-job="${esc(j.key)}"><div class="main"><div class="t">${esc(j.file.name)} ${st}</div>
        <div class="ev-bar" role="progressbar" aria-label="${esc(j.file.name)} 업로드" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${p}%"></i></div>
        <div class="s">${fmtB(j.sent)} / ${fmtB(j.size)} · ${p}%${j.state === 'up' && j.speed ? ` · ${fmtB(j.speed)}/초 · 남은 시간 ${dur(left * 1000) || '1초'}` : ''}${j.msg ? ` · ${esc(j.msg)}` : ''}</div>
        ${j.err ? `<div class="ev-err">${esc(j.err)}</div>` : ''}</div>
        <div class="fu-acts">${j.state === 'up' ? '<button class="sm" data-jpause>멈춤</button>' : ''}${j.state === 'paused' || j.state === 'err' ? '<button class="sm pri" data-jgo>이어 업로드</button>' : ''}<button class="sm danger" data-jcancel>취소</button></div></div>`;
    }).join('')}</div><p class="muted fu-tip">업로드 중 다른 탭으로 이동해도 계속 업로드 · 이 페이지를 닫거나 새로 고치면 멈춤 · 같은 파일 다시 선택 시 받은 곳부터 이어 업로드</p>` : '';
    box.querySelectorAll('[data-job]').forEach((row) => {
      const j = FU.jobs.find((x) => x.key === row.dataset.job); if (!j) return;
      const q = (sel, fn) => { const x = row.querySelector(sel); if (x) x.onclick = fn; };
      q('[data-jpause]', () => { if (j.ctrl) j.ctrl.abort(); });
      q('[data-jgo]', () => { j.state = 'wait'; j.err = ''; fuPaint(true); fuPump(); });
      q('[data-jcancel]', async () => {
        if (j.state === 'up') { j.cancel = true; j.ctrl.abort(); return; }
        FU.jobs = FU.jobs.filter((x) => x !== j);
        if (j.id) { try { await api('DELETE', `/ops/files/${encodeURIComponent(j.id)}`); } catch {} }
        if (S.section === 'files' && S.mode === 'ana') renderFiles(); else fuPaint(true);
      });
    });
  }
  async function copyText(text, what) {
    try { await navigator.clipboard.writeText(text); toast(`${what} 복사 완료`); }
    catch { const m = modal(`<div class="ev-head"><h3 style="margin:0">${esc(what)}</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div><input data-cp readonly value="${esc(text)}">`); const i = m.el.querySelector('[data-cp]'); i.focus(); i.select(); }
  }
  async function renderFiles() {
    let d; try { d = await api('GET', '/ops/files'); } catch (e) { frame(errBox(e), { bare: true }); return; }
    if (S.section !== 'files') return;
    const mine = new Set(FU.jobs.map((j) => j.id).filter(Boolean));
    const ready = d.files.filter((f) => f.status === 'ready'), stuck = d.files.filter((f) => f.status === 'uploading' && !mine.has(f.id));
    const b = frame(`<div class="ev-card"><div class="ev-head"><h2>파일함</h2><span class="muted">운영자 전용 · 파일당 최대 ${fmtB(d.limits.max_bytes)} · 업체 화면에 미표시</span></div>
      <div class="fu-drop" data-drop tabindex="0" role="button" aria-label="업로드 파일 선택 · 끌어다 놓기 가능">
        <div class="fu-big">파일 끌어다 놓기 또는 <u>선택</u></div>
        <div class="muted">여러 개 한꺼번에 업로드 가능 · 현재 서버 수신 가능 크기 ${fmtB(d.disk.available)}</div></div>
      <input type="file" multiple hidden data-pick>
      <label class="f">메모 <span class="hint">선택 · 파일 설명 입력 시 나중에 찾기 쉬움</span></label><input data-note maxlength="500" placeholder="예: 외부 실호출 기록(.eval 묶음)">
      <div data-fujobs></div>
      ${stuck.length ? `<div class="fu-stuck"><div class="ev-head" style="margin:12px 0 4px"><h3 style="margin:0;font-size:14px">멈춘 업로드 파일</h3><span class="muted">같은 파일 선택 시 받은 곳부터 이어 업로드 · 이틀간 이어 업로드가 없으면 삭제</span></div>
        <div class="ev-list fu-list">${stuck.map((f) => { const p = Math.floor((f.received / f.size) * 1000) / 10; return `<div class="fu-row" data-stuck="${esc(f.id)}"><div class="main"><div class="t">${esc(f.name)} ${badge('warn', '멈춤')}</div>
          <div class="ev-bar" role="progressbar" aria-label="${esc(f.name)} 받은 양" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${p}%"></i></div>
          <div class="s">${fmtB(f.received)} / ${fmtB(f.size)} · ${p}% · ${esc(f.by)} · ${fmt(f.updated_at)}</div></div>
          <div class="fu-acts"><button class="sm pri" data-sgo>이어 업로드</button><button class="sm danger" data-sdel>삭제</button></div></div>`; }).join('')}</div></div>` : ''}
      </div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">보관한 파일</h3><span class="muted">${d.total.count}개 · ${fmtB(d.total.bytes)}</span></div>
        <div class="ev-list fu-list">${ready.map((f) => `<div class="fu-row" data-file="${esc(f.id)}"><div class="main"><div class="t">${esc(f.name)}</div>
          <div class="s">${fmtB(f.size)} · ${esc(f.by)} · ${fmt(f.completed_at)}${f.note ? ` · ${esc(f.note)}` : ''}</div>
          <div class="s mono" title="SHA-256 ${esc(f.sha256 || '')}">SHA-256 ${esc((f.sha256 || '').slice(0, 16))}…</div></div>
          <div class="fu-acts"><a class="btn sm pri" href="${esc(f.download)}" download>내려받기</a><button class="sm" data-fpath>경로 복사</button><button class="sm" data-flink>링크 복사</button><button class="sm" data-fnote>메모</button><button class="sm danger" data-fdel>삭제</button></div></div>`).join('') || '<div class="ev-empty">아직 업로드한 파일 없음</div>'}</div>
        <p class="muted" style="margin:10px 0 0">경로는 에이전트가 서버에서 바로 읽는 위치 · 채팅에 붙여 '이 파일 봐 줘'처럼 사용 · 링크는 운영자만 열기 가능</p></div>`, { bare: true });
    const pick = b.querySelector('[data-pick]'), drop = b.querySelector('[data-drop]'), noteEl = b.querySelector('[data-note]');
    let resumeFor = null;
    pick.onchange = () => {
      const fl = [...pick.files]; pick.value = '';
      if (!fl.length) return;
      if (resumeFor) {   // '이어 올리기': 같은 이름·크기인지 확인한다
        const want = resumeFor; resumeFor = null;
        const f = fl[0];
        if (f.name !== want.name || f.size !== want.size) return toast(`멈춘 파일과 다름 — '${want.name}'(${fmtB(want.size)}) 선택 필요`, true);
        return fuAdd([f], want.note || '', want.id);
      }
      fuAdd(fl, noteEl.value.trim()); noteEl.value = '';
    };
    drop.onclick = () => { resumeFor = null; pick.multiple = true; pick.click(); };
    drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drop.click(); } };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('on'); };
    drop.ondragleave = () => drop.classList.remove('on');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('on'); const fl = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter((f) => f.size > 0 || f.type); if (fl.length) { fuAdd(fl, noteEl.value.trim()); noteEl.value = ''; } };
    b.querySelectorAll('[data-stuck]').forEach((row) => {
      const f = stuck.find((x) => x.id === row.dataset.stuck);
      row.querySelector('[data-sgo]').onclick = () => { resumeFor = f; pick.multiple = false; pick.click(); };
      row.querySelector('[data-sdel]').onclick = async () => { try { await api('DELETE', `/ops/files/${encodeURIComponent(f.id)}`); toast('멈춘 파일 삭제 완료'); renderFiles(); } catch (e) { toast(e.message, true); } };
    });
    b.querySelectorAll('[data-file]').forEach((row) => {
      const f = ready.find((x) => x.id === row.dataset.file);
      row.querySelector('[data-fpath]').onclick = () => copyText(f.path, '경로');
      row.querySelector('[data-flink]').onclick = () => copyText(location.origin + f.download, '링크');
      row.querySelector('[data-fnote]').onclick = () => {
        const m = modal(`<div class="ev-head"><h3 style="margin:0">메모</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
          <div class="muted">${esc(f.name)}</div><input data-nv maxlength="500" value="${esc(f.note)}" style="margin-top:8px">
          <div class="ev-row end" style="margin-top:10px"><button data-close>취소</button><button class="pri" data-nok>저장</button></div>`);
        const i = m.el.querySelector('[data-nv]'); i.focus();
        const save = async () => { try { await api('POST', `/ops/files/${encodeURIComponent(f.id)}`, { note: i.value }); m.close(); renderFiles(); } catch (e) { toast(e.message, true); } };
        m.el.querySelector('[data-nok]').onclick = save; i.onkeydown = (e) => { if (e.key === 'Enter') save(); };
      };
      row.querySelector('[data-fdel]').onclick = () => {
        const m = modal(`<div class="ev-head"><h3 style="margin:0">파일 삭제</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
          <div class="ev-warn"><b>${esc(f.name)}</b>(${fmtB(f.size)})을(를) 서버에서 삭제 · 복구 불가</div>
          <div class="ev-row end" style="margin-top:10px"><button data-close>취소</button><button class="pri danger-fill" data-dok>삭제</button></div>`);
        const ok = m.el.querySelector('[data-dok]'); ok.focus();
        ok.onclick = async () => { ok.disabled = true; try { await api('DELETE', `/ops/files/${encodeURIComponent(f.id)}`); m.close(); toast(`'${f.name}' 삭제 완료`); renderFiles(); } catch (e) { ok.disabled = false; toast(e.message, true); } };
      };
    });
    fuPaint(true);
  }

  // ================= 평가하기 =================
  async function renderRun() {
    const v = S.view.run || (S.view.run = { step: 1, mode: 'live', repeats: 1, tc: 2, jc: 4 });
    if (!S.catalog) { try { S.catalog = await api('GET', '/catalog'); } catch { S.catalog = { majors: [], areas: [] }; } }   // 실행 범위의 평가영역 목록
    const [targets, datasets, judges, runs, orgD, instrL] = await Promise.all([api('GET', P('/targets')), api('GET', P('/datasets')), api('GET', O('/judges')), api('GET', P('/runs')), api('GET', O('')).catch(() => ({ settings: {} })), api('GET', O('/instructions')).catch(() => null)]);
    const doneRuns = runs.filter((r) => ['completed', 'completed_with_errors', 'stopped', 'paused'].includes(r.status));
    if (!v.target && targets.length === 1) v.target = targets[0].id;
    if (!v.dataset && datasets.length === 1) v.dataset = datasets[0].id;
    // 채점 모델 여러 개(2026-11-24 다중 채점): 처음에는 서비스 기본 채점 모델(최종 판정 규칙은 고르지 않음 — 2026-12-08). 없으면 예전처럼 키가 있는 첫 모델 하나
    const activeJ = judges.filter((j) => !(j.config && j.config.active === false) && !noKey(j)), ost = (orgD && orgD.settings) || {};
    if (!Array.isArray(v.judges)) { const dj = (ost.default_judges || []).filter((id) => activeJ.some((j) => j.id === id)); const okJ = activeJ.filter((j) => !(j.status && j.status.last_test_at && !j.status.ok) && !(j.key && j.key.status && j.key.status.last_test_at && !j.key.status.ok));   // 연결 시험에 실패한 모델·키는 자동으로 고르지 않음
      v.judges = dj.length ? dj : okJ.length ? [(okJ.find((j) => !j.demo && j.secrets_set.includes('api_key')) || okJ[0]).id] : []; }
    v.judges = v.judges.filter((id) => !judges.some((j) => j.id === id && noKey(j)));   // 키 미설정 모델은 선택 불가(2026-12-08)
    // 채점 지침(2026-11-24): 이번 실행에 쓸 개별·일괄 지침 — 처음은 서비스 기본
    if (instrL) for (const k of ['single', 'bundle']) { const key = k === 'single' ? 'instrSingle' : 'instrBundle'; if (!v[key]) v[key] = instrL[k].current.builtin ? 'default' : instrL[k].current.id; }
    const instrSel = (k, key) => !instrL ? '' : `<select data-k="${key}">${[['default', `${instrL[k].default.name}`], ...instrL[k].versions.map((x) => [x.id, x.name])].map(([id, n]) => `<option value="${esc(id)}" ${v[key] === id ? 'selected' : ''}>${esc(n)}${(instrL[k].current.builtin ? 'default' : instrL[k].current.id) === id ? ' (서비스 기본)' : ''}</option>`).join('')}</select>`;
    const t = targets.find((x) => x.id === v.target), ds = datasets.find((x) => x.id === v.dataset);
    const canRun = perm('run');
    const steps = ['대상 선택', '기준·샘플 확인', '실행 설정 확인'];
    const isDemo = curOrg() && curOrg().demo;
    const b = frame(`<div class="ev-head"><h2>평가하기</h2><span class="sp"></span>
        <div class="ev-tabs"><button class="sm ${v.mode === 'live' ? 'on' : ''}" data-mode="live">실제 평가</button><button class="sm ${v.mode === 'regrade' ? 'on' : ''}" data-mode="regrade">저장 출력 재채점</button></div></div>
      ${isDemo ? `<div class="ev-note">연습용 서비스 · 데모 대상과 데모 채점기는 모의 응답 생성 · 결과에 <b>데모</b> 표시 · 실제 업체 호출 통계에서 제외</div>` : ''}
      ${!canRun ? `<div class="ev-warn">이 역할(${esc(curOrg().role_label)})은 평가 시작 불가 · 실행 기록에서 결과 확인 가능</div>` : ''}
      <div class="ev-steps">${steps.map((s, i) => `<span class="st ${v.step === i + 1 ? 'on' : v.step > i + 1 ? 'done' : ''}">${i + 1} ${s}</span>`).join('')}</div>
      <div data-stepbody></div>`);
    b.querySelectorAll('[data-mode]').forEach((x) => x.onclick = () => { v.mode = x.dataset.mode; v.step = 1; v.plan = null; renderRun(); });
    const sb = b.querySelector('[data-stepbody]');
    if (v.step === 1) {
      if (v.mode === 'regrade') {
        sb.innerHTML = `<div class="ev-card"><h3>재채점할 원 실행</h3><p class="muted">저장된 출력에 새 기준·채점 설정 적용 · 대상 호출 0회 · 원 실행은 변경 없음</p>
          <div class="ev-grid">${doneRuns.map((r) => `<div class="ev-opt ${v.source === r.id ? 'on' : ''}" data-src="${esc(r.id)}"><div class="t">${esc(r.name)} ${r.demo ? badge('demo', '데모') : ''}</div><div class="muted">${fmt(r.created_at)} · ${badge(r.status, STATUS[r.status])}${r.mode === 'historical' ? ` ${badge('warn', '과거 결과')}` : ''} · 응답 ${(r.counts && r.counts.ok) || 0}건</div></div>`).join('') || '<div class="ev-empty">완료된 실행 없음</div>'}</div>
          <div class="ev-row end" style="margin-top:12px"><button class="pri" data-next ${v.source ? '' : 'disabled'}>다음</button></div></div>`;
        sb.querySelectorAll('[data-src]').forEach((x) => x.onclick = () => { v.source = x.dataset.src; renderRun(); });
      } else {
        sb.innerHTML = `<div class="ev-card"><h3>평가 대상</h3>
          <div class="ev-grid">${targets.map((x) => `<div class="ev-opt ${v.target === x.id ? 'on' : ''}" data-tg="${esc(x.id)}"><div class="t">${esc(x.name)} ${x.demo ? badge('demo', '데모') : ''}</div><div class="muted">${KIND[x.kind] || x.kind} · 연결 v${x.version}${x.config.service_version ? ` · 서비스 ${esc(x.config.service_version)}` : ''}</div>
            <div class="muted">${(() => { const c = connState(x); return `${badge(c.cls, c.label)} ${esc(c.note)}`; })()}${x.config.test_env === false ? ' · 운영 환경' : ''}${x.config.side_effects === 'possible' ? ' · 부작용 가능' : ''}</div></div>`).join('') || `<div class="ev-empty">연결된 대상 없음 · [연결 설정]에서 추가 필요</div>`}</div>
          <div class="ev-row end" style="margin-top:12px">${!targets.length ? '<button data-goconn>연결 설정으로</button>' : ''}<button class="pri" data-next ${v.target ? '' : 'disabled'}>다음</button></div></div>`;
        sb.querySelectorAll('[data-tg]').forEach((x) => x.onclick = () => { v.target = x.dataset.tg; v.plan = null; renderRun(); });
        const gc = sb.querySelector('[data-goconn]'); if (gc) gc.onclick = () => go('connections');
      }
      const nx = sb.querySelector('[data-next]'); if (nx) nx.onclick = () => { v.step = 2; renderRun(); };
      return;
    }
    if (v.step === 2) {
      let body;
      if (v.mode === 'regrade') {
        const crits = await api('GET', P('/criteria'));
        const det = await api('GET', P(`/runs/${v.source}`));
        v.overrides = v.overrides || {};
        body = `<div class="ev-card"><h3>적용 평가기준 버전</h3><p class="muted">원 실행의 기준 버전 그대로 사용 또는 발행된 다른 버전 선택 · 채점참고정보는 원 실행 당시 문항 값 사용</p>
          ${det.criteria.map((c) => { const vs = crits.filter((x) => x.criterion_id === c.criterion_id && x.status === 'published'); return `<div class="ev-row" style="margin:6px 0"><b style="min-width:180px" title="${esc(c.criterion_id)}">${esc(cname(c.criterion_id))}</b><select data-ov="${esc(c.criterion_id)}" style="max-width:240px">${vs.map((x) => `<option value="${esc(x.version)}" ${(v.overrides[c.criterion_id] || c.version) === x.version ? 'selected' : ''}>v${esc(x.version)}${x.version === c.version ? ' (원 실행)' : ''}</option>`).join('')}</select><span class="muted">${METHOD[c.method]}</span></div>`; }).join('')}</div>`;
      } else {
        const crits = await api('GET', P('/criteria'));
        const linked = {}; const blocked = [];
        if (ds) {
          const all = await fetchAllSamples(ds.id);
          for (const s of all) { for (const c of s.checks) { const k = `${c.criterion_id}@${c.criterion_version}`; linked[k] = (linked[k] || 0) + 1; } if (s.readiness.state === 'blocked') blocked.push(s); }
        }
        body = `<div class="ev-card"><h3>평가 데이터셋</h3>
          <div class="ev-grid">${datasets.map((x) => `<div class="ev-opt ${v.dataset === x.id ? 'on' : ''}" data-ds="${esc(x.id)}"><div class="t">${esc(x.name)} ${x.synthetic ? badge('demo', '합성') : ''}</div><div class="muted">${x.sample_count}샘플 · 준비 ${x.states.ready} · 준비 안 됨 ${x.states.blocked} · 초안 ${x.states.draft}${x.latest_version ? ` · 확정 v${x.latest_version.n}` : ''}${x.final_run ? ` · 확정 결과 있음(${x.final_run.methods ? `집계 방식별 실패 수 ${MM.map(([k, l]) => `${term(k, l)} ${x.final_run.methods[k].fail}`).join(' · ')}` : `통과 ${x.final_run.pass} · 실패 ${x.final_run.fail}`})` : ''}</div></div>`).join('') || '<div class="ev-empty">평가 데이터셋 없음 · [샘플]에서 생성 또는 가져오기</div>'}</div></div>
          ${ds ? `<div class="ev-card"><h3>연결된 기준</h3>${Object.keys(linked).length ? `<div class="ev-tablewrap"><table><thead><tr><th>기준</th><th></th><th>방식</th><th>상태</th><th class="num">연결 샘플</th></tr></thead><tbody>${Object.entries(linked).map(([k, n]) => { const c = crits.find((x) => `${x.criterion_id}@${x.version}` === k); return `<tr><td>${c ? clabel(c.criterion_id, c.version, c.name) : `<span class="mono">${esc(k)}</span>`}</td><td>${c ? '' : '(없음)'}</td><td>${c ? METHOD[c.method] : ''}</td><td>${c ? badge(c.status, c.status === 'published' ? '발행' : '초안') : badge('fail', '없음')}</td><td class="num">${n}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="ev-empty">이 평가 데이터셋의 샘플에 연결된 기준 없음</div>'}
            ${blocked.length ? `<div class="ev-warn"><b>준비 안 된 샘플 ${blocked.length}개</b> · 수정·제외 후 실행<ul>${blocked.slice(0, 20).map((s) => `<li><b>${esc(s.sample_id)}</b>: ${esc(s.readiness.problems.map((p) => `${p.path} ${idToName(p.message)}`).join(' / '))}</li>`).join('')}</ul></div>
              <label class="chk"><input type="checkbox" data-exb ${v.excludeBlocked ? 'checked' : ''}> 준비 안 된 샘플 제외</label>` : ''}</div>` : ''}`;
      }
      sb.innerHTML = body + `<div class="ev-row end"><button data-prev>이전</button><button class="pri" data-next ${(v.mode === 'regrade' || v.dataset) ? '' : 'disabled'}>다음</button></div>`;
      sb.querySelectorAll('[data-ds]').forEach((x) => x.onclick = () => { v.dataset = x.dataset.ds; v.plan = null; renderRun(); });
      sb.querySelectorAll('[data-ov]').forEach((x) => x.onchange = () => { v.overrides[x.dataset.ov] = x.value; });
      const exb = sb.querySelector('[data-exb]'); if (exb) exb.onchange = () => { v.excludeBlocked = exb.checked; };
      sb.querySelector('[data-prev]').onclick = () => { v.step = 1; renderRun(); };
      sb.querySelector('[data-next]').onclick = () => { v.step = 3; v.plan = null; renderRun(); };
      return;
    }
    // 3단계
    const pl = v.plan;
    sb.innerHTML = `<div class="ev-card"><h3>실행 설정</h3>
      <div class="form2">
        <div><label class="f">실행 이름</label><input data-k="name" value="${esc(v.name || '')}" placeholder="비우면 날짜·시각 사용"></div>
        <div><label class="f">채점 모델 <span class="hint">LLM·조건부 기준에 사용 · 여러 개 선택 시 모델마다 따로 판정해 모두 기록 · 집계 방식(${MM.map(mmT).join('·')})은 결과에서 나란히 확인</span></label><div class="ev-jpick">${judges.map((j) => { const off = j.config && j.config.active === false; return `<label class="chk" style="display:block"><input type="checkbox" data-jc="${esc(j.id)}" ${v.judges.includes(j.id) ? 'checked' : ''} ${off || noKey(j) ? 'disabled' : ''}> ${esc(jdn(j))}${jinfo(j)} <span class="muted small">${j.demo ? '(모의)' : ''}${noKey(j) ? ' (API 키 미설정 — 선택 불가 · 연결 설정에서 키 입력 필요)' : ''}${off ? ' (비활성)' : ''}${jfail(j) ? ` (${jfail(j)})` : ''}</span></label>`; }).join('') || '<span class="muted small">등록된 채점 모델 없음(규칙 기준만)</span>'}</div></div>
        ${instrL ? `<div><label class="f">채점 지침 · 일반 문항 <span class="hint">응답 1개 채점 — 서비스 설정 › 채점 지침에서 수정</span></label>${instrSel('single', 'instrSingle')}</div><div><label class="f">채점 지침 · 다중 프롬프트 문항 <span class="hint">응답을 묶어 한 번에 채점(일괄 판정)</span></label>${instrSel('bundle', 'instrBundle')}</div>` : ''}
        ${v.mode === 'live' ? `<div><label class="f">반복 횟수 <span class="hint">1–5회, 회차별 판정을 따로 보존</span></label><input type="number" min="1" max="5" data-k="repeats" value="${v.repeats}"></div>
        <div><label class="f">대상 동시 호출</label><input type="number" min="1" max="16" data-k="tc" value="${v.tc}"></div>` : ''}
        <div><label class="f">채점 동시 호출</label><input type="number" min="1" max="16" data-k="jc" value="${v.jc}"></div>
        <div><label class="f">상한 <span class="hint">대상 호출 / 채점 호출 / 시간(초), 비우면 기본값</span></label><div class="ev-row" style="flex-wrap:nowrap"><input type="number" data-k="mt" value="${v.mt || ''}" placeholder="대상"><input type="number" data-k="mj" value="${v.mj || ''}" placeholder="채점"><input type="number" data-k="md" value="${v.md || ''}" placeholder="7200"></div></div>
        <div><label class="f">채점 공급자 한도 초과 시 <span class="hint">같은 공급자 키의 429(한도 초과) 연속 시 · OpenAI·Anthropic·Gemini는 잔액·지출 한도 소진 오류 1회</span></label>${quotaSel(v.quota)}</div>
      </div>
      ${scopeFormHtml(v, runs.filter((r) => r.mode !== 'historical'))}
      <div class="ev-row end" style="margin-top:12px"><button data-prev>이전</button><button data-validate>사전 검증</button></div></div>
      <div data-plan>${pl ? planHtml(pl) : '<div class="ev-note">[사전 검증]으로 대상 요청·채점용 데이터 미리보기, 예정 호출·판정 수와 한도 확인 후 시작</div>'}</div>`;
    const read = () => { sb.querySelectorAll('[data-k]').forEach((x) => { const k = x.dataset.k; v[k] = x.type === 'number' ? (x.value === '' ? '' : Number(x.value)) : x.value; }); v.judges = [...sb.querySelectorAll('[data-jc]')].filter((x) => x.checked).map((x) => x.dataset.jc); v.scAreas = [...sb.querySelectorAll('[data-sca]')].filter((x) => x.checked).map((x) => x.dataset.sca); };
    sb.querySelectorAll('[data-k], [data-jc], [data-sca]').forEach((x) => x.onchange = () => { read(); v.plan = null; sb.querySelector('[data-plan]').innerHTML = '<div class="ev-note">설정 변경됨 · [사전 검증] 재실행 필요</div>'; });
    sb.querySelector('[data-prev]').onclick = () => { read(); v.step = 2; renderRun(); };
    const body = () => ({ mode: v.mode, target_id: v.target, dataset_id: v.dataset, source_run_id: v.source, criteria_overrides: v.overrides, judge_ids: v.judges || [], instr_single: v.instrSingle || undefined, instr_bundle: v.instrBundle || undefined, repeats: v.repeats, target_concurrency: v.tc, judge_concurrency: v.jc, exclude_blocked: !!v.excludeBlocked, name: v.name, limits: { max_target_calls: v.mt || undefined, max_judge_calls: v.mj || undefined, max_duration_s: v.md || undefined }, scope: scopeBody(v), on_judge_quota: quotaBody(v.quota) });
    sb.querySelector('[data-validate]').onclick = async (e) => {
      read(); e.target.disabled = true;
      try { v.plan = await api('POST', P('/runs/validate'), body()); v.idem = 'ui-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        // 범위를 골랐는데 서버가 범위를 적용하지 않았으면(서버가 아직 예전 판) 전체가 돌지 않게 시작을 막는다
        if (scopeBody(v) && !v.plan.scope) { v.plan.ok = false; v.plan.errors = [...v.plan.errors, { where: '실행 범위', message: '서버의 실행 범위 미지원(서버 재시작 전) · 범위 해제 또는 잠시 후 재시도 필요' }]; }
        sb.querySelector('[data-plan]').innerHTML = planHtml(v.plan); bindStart(); }
      catch (err) { sb.querySelector('[data-plan]').innerHTML = errBox(err); } finally { e.target.disabled = false; }
    };
    function bindStart() {
      const st = sb.querySelector('[data-start]'); if (!st) return;
      st.onclick = async () => {
        st.disabled = true;
        try { const r = await api('POST', P('/runs'), body(), { idem: v.idem }); S.view = { history: { run: r.run.id } }; toast('평가 시작됨'); go('history'); }
        catch (err) { sb.querySelector('[data-plan]').insertAdjacentHTML('afterbegin', errBox(err)); st.disabled = false; }
      };
    }
    bindStart();
  }
  async function fetchAllSamples(dsId) {
    const out = []; let page = 1;
    for (;;) { const r = await api('GET', P(`/samples?dataset=${encodeURIComponent(dsId)}&page=${page}`)); out.push(...r.items); if (out.length >= r.total || !r.items.length) break; page++; }
    return out;
  }
  // ---------- 실행 범위·한도 초과 설정(2026-11-26 지시) ----------
  const QUOTA_OPTS = [['continue', '일시정지 · 대상 호출은 계속해 응답 저장(기본)'], ['pause', '일시정지 · 대상 호출도 함께 중지'], ['off', '일시정지 안 함(기존처럼 재시도 5회 후 기권)']];
  const quotaSel = (cur, attr = 'data-k="quota"') => `<select ${attr}>${QUOTA_OPTS.map(([k, l]) => `<option value="${k}" ${(cur || 'continue') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const quotaBody = (q) => (!q || q === 'continue' ? undefined : q === 'off' ? { off: true } : { target: 'pause' });
  const idList = (t) => String(t || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  function scopeBody(v) {
    const sc = { areas: v.scAreas || [], criteria: idList(v.scCrit), sample_ids: idList(v.scIds), missing_from_run: v.scMissing || '' };
    return sc.areas.length || sc.criteria.length || sc.sample_ids.length || sc.missing_from_run ? sc : undefined;
  }
  // 범위 칸(평가영역 · 평가기준 · 문항 ID · 원 실행에서 판정이 없는 문항만). runs가 없으면 '원 실행' 칸을 뺀다(이어서 실행 창)
  function scopeFormHtml(v, runs) {
    const cat = S.catalog || { majors: [], areas: [] }, on = new Set(v.scAreas || []);
    const n = (v.scAreas || []).length + idList(v.scCrit).length + idList(v.scIds).length + (v.scMissing ? 1 : 0);
    return `<details class="ev-scope" ${n ? 'open' : ''}><summary><b>실행 범위</b> <span class="muted small">${n ? '범위 지정됨' : '선택 — 비우면 전체'} · 여러 칸 입력 시 전부 만족하는 문항만</span></summary>
      <div class="form2" style="margin-top:8px">
        <div><label class="f">평가기준 <span class="hint">기준 ID(예 C-FACT) 또는 ID@버전, 쉼표로 여럿 · 문항의 기준 줄도 이 기준만</span></label><input data-k="scCrit" value="${esc(v.scCrit || '')}" placeholder="비우면 모든 기준"></div>
        <div><label class="f">문항 ID <span class="hint">줄바꿈·쉼표로 여럿</span></label><textarea data-k="scIds" rows="2" placeholder="비우면 모든 문항">${esc(v.scIds || '')}</textarea></div>
        ${runs ? `<div><label class="f">원 실행에서 판정이 없는 문항만 <span class="hint">미실행·평가 오류·채점 오류로 판정 불가인 기준 줄(그 실행에 없던 문항 포함)</span></label><select data-k="scMissing"><option value="">미사용</option>${runs.map((r) => `<option value="${esc(r.id)}" ${v.scMissing === r.id ? 'selected' : ''}>${esc(r.name)} · ${STATUS[r.status] || r.status} · ${fmt(r.created_at)}</option>`).join('')}</select></div>` : ''}
      </div>
      <label class="f" style="margin-top:6px">평가영역 <span class="hint">선택 영역의 문항만(문항의 평가영역 칸, 비면 태그 사용)</span></label>
      <div class="ev-scareas">${cat.majors.map((m) => { const as = cat.areas.filter((a) => a.major === m.code && !a.retired); return as.length ? `<div class="ev-scmaj"><span class="muted small">${esc(m.name)}</span>${as.map((a) => `<label class="ev-scchip ${on.has(a.code) ? 'on' : ''}"><input type="checkbox" data-sca="${esc(a.code)}" ${on.has(a.code) ? 'checked' : ''}> ${esc(a.name)}</label>`).join('')}</div>` : ''; }).join('') || '<span class="muted small">평가영역 목록 불러오기 실패</span>'}</div></details>`;
  }

  // ---------- 이어서 실행 · 채점 오류만 다시 채점(2026-11-26 지시) ----------
  //   미리 보기(confirm 없이 POST) → 키·동시 호출·상한·범위를 바꾸면 다시 계산 → 창 안의 [시작] 버튼이 확인
  async function reopenDialog(id, kind, after) {
    if (!S.catalog) { try { S.catalog = await api('GET', '/catalog'); } catch { S.catalog = { majors: [], areas: [] }; } }
    const st = { judge_keys: {}, rejudge_errors: false, retry_target_failures: false, include_decided: false };
    const title = kind === 'resume' ? '이어서 실행' : '채점 오류만 다시 채점', path = kind === 'resume' ? 'resume' : 'rejudge-errors';
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${title}</h3><span class="sp" style="flex:1"></span><button class="ghost" data-close>닫기</button></div><div data-rbody><div class="muted">사전 계산 중…</div></div>`, { wide: true });
    const el = m.el, rb = el.querySelector('[data-rbody]');
    const body = (confirm) => ({ judge_keys: st.judge_keys, rejudge_errors: st.rejudge_errors || undefined, retry_target_failures: st.retry_target_failures || undefined, include_decided: st.include_decided || undefined,
      judge_concurrency: st.jc || undefined, target_concurrency: st.tc || undefined, limits: { max_target_calls: st.mt || undefined, max_judge_calls: st.mj || undefined, max_duration_s: st.md || undefined },
      on_judge_quota: st.quota ? (quotaBody(st.quota) || { target: 'continue' }) : undefined, scope: scopeBody(st), ...(confirm ? { confirm: true } : {}) });
    async function draw() {
      let p; try { p = await api('POST', P(`/runs/${id}/${path}`), body(false)); } catch (e) { rb.innerHTML = errBox(e); return; }
      if (st.quota === undefined) st.quota = p.settings.on_judge_quota.off ? 'off' : p.settings.on_judge_quota.target;
      const pc = p.planned, bs = pc.attempts_by_state || {};
      const ST = { not_started: '미전송 시도', pending: '대기 중 시도', error: '대상 오류', unknown: '결과 불명' };
      rb.innerHTML = `<div class="ev-note small">${kind === 'resume'
          ? '같은 실행 ID로 이어서 실행 · 미전송 시도는 대상 호출부터, 응답은 있으나 판정 없는 것은 채점만 진행 · 기존 판정과 저장된 대상 응답은 재호출 안 함, 다중 채점에서 이미 받은 유효 표도 그대로 사용'
          : '채점 오류(429·시간 초과·형식 오류)로 기권한 채점 모델의 표만 재요청 · 정상 표는 유지 · 다시 채점 전 판정과 기권 표는 기록으로 보존'} · ${esc(p.unchanged)}</div>
        ${p.errors.length ? errBox({ message: `오류 ${p.errors.length}건`, data: { errors: p.errors } }) : ''}${p.warnings.length ? `<div class="ev-warn small"><ul>${p.warnings.map((w) => `<li>${esc(w.message)}</li>`).join('')}</ul></div>` : ''}
        <div class="ev-kpis">
          <div class="ev-kpi"><div class="k">대상 호출</div><div class="v">${pc.target_calls}</div><div class="n">${Object.entries(bs).map(([k, n]) => `${ST[k] || k} ${n}`).join(' · ') || '없음'}</div></div>
          ${kind === 'resume' ? `<div class="ev-kpi"><div class="k">채점 예정 판정</div><div class="v">${pc.judgments}</div><div class="n">${pc.judgments_bundle ? `다중 프롬프트 ${pc.judgments_bundle}건 포함` : '기존 응답 또는 이번 수신분'}</div></div>` : ''}
          <div class="ev-kpi"><div class="k">채점 오류 다시 채점</div><div class="v">${pc.rejudge}</div><div class="n">재요청 기권 표 ${pc.rejudge_votes}</div></div>
          <div class="ev-kpi"><div class="k">채점 호출(최대)</div><div class="v">${pc.judge_calls}</div><div class="n">채점 모델 ${pc.models}개 · 재시도 별도</div></div>
          <div class="ev-kpi"><div class="k">문항</div><div class="v">${pc.samples}</div></div>
        </div>
        <h4>채점 모델 · 공급자 키 <span class="muted small">같은 모델을 다른 키로 계속 사용 가능(같은 연결 종류의 키만)</span></h4>
        <div class="ev-tablewrap"><table><thead><tr><th>채점 모델</th><th>공급자 키</th></tr></thead><tbody>${p.judges.map((jg) => `<tr><td>${esc(jg.name)}</td><td>${jg.demo ? '<span class="muted small">모의 채점 모델</span>' : `<select data-jkey="${esc(jg.id)}">${p.keys.filter((k) => k.provider === jg.provider).map((k) => `<option value="${esc(k.id)}" ${(st.judge_keys[jg.id] || jg.key_id) === k.id ? 'selected' : ''} ${k.ok ? '' : 'disabled'}>${esc(k.name)}${k.id === jg.original_key_id ? ' (원 실행)' : ''}${k.ok ? '' : ' (키 값 없음)'}</option>`).join('') || `<option value="">${esc(jg.key_name || '키 없는 예전 방식 모델')}</option>`}</select>`}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">채점 모델 없음(규칙 기준만)</td></tr>'}</tbody></table></div>
        <div class="form2" style="margin-top:8px">
          <div><label class="f">채점 동시 호출</label><input type="number" min="1" max="16" data-r="jc" value="${st.jc || p.settings.judge_concurrency}"></div>
          ${kind === 'resume' ? `<div><label class="f">대상 동시 호출</label><input type="number" min="1" max="16" data-r="tc" value="${st.tc || p.settings.target_concurrency}"></div>` : ''}
          <div><label class="f">이번 적용 상한 <span class="hint">대상 호출 / 채점 호출 / 시간(초) — 재개 시점부터 계산, 비우면 기본값</span></label><div class="ev-row" style="flex-wrap:nowrap"><input type="number" data-r="mt" value="${st.mt || ''}" placeholder="${p.settings.limits.max_target_calls}"><input type="number" data-r="mj" value="${st.mj || ''}" placeholder="${p.settings.limits.max_judge_calls}"><input type="number" data-r="md" value="${st.md || ''}" placeholder="${p.settings.limits.max_duration_s}"></div></div>
          <div><label class="f">채점 공급자 한도 초과 시</label>${quotaSel(st.quota, 'data-r="quota"')}</div>
        </div>
        <div style="margin-top:6px">${kind === 'resume' ? `<label class="chk"><input type="checkbox" data-rc="rejudge_errors" ${st.rejudge_errors ? 'checked' : ''}> 채점 오류로 기권한 표도 재요청(판정 불가·평가 오류인 판정)</label>
          <label class="chk"><input type="checkbox" data-rc="retry_target_failures" ${st.retry_target_failures ? 'checked' : ''}> 대상 오류·결과 불명 시도도 재전송</label>` : `<label class="chk"><input type="checkbox" data-rc="include_decided" ${st.include_decided ? 'checked' : ''}> 판정 완료분(실패·통과·보류)의 기권 표도 재요청</label>`}</div>
        ${scopeFormHtml(st, null).replace(/data-k=/g, 'data-r=')}
        ${p.resumes.length ? `<details class="small" style="margin-top:8px"><summary>이 실행의 이어서 실행 기록 ${p.resumes.length}건</summary>${p.resumes.map(resumeLine).join('')}</details>` : ''}
        <div class="ev-row end" style="margin-top:12px"><span class="muted small" data-rstale></span><button data-close>취소</button><button class="pri" data-rgo ${p.ok ? '' : 'disabled'}>${kind === 'resume' ? '이어서 실행' : '다시 채점'} 시작 · 대상 호출 ${pc.target_calls}회 · 채점 호출 최대 ${pc.judge_calls}회</button></div>`;
      const read = () => {
        rb.querySelectorAll('[data-r]').forEach((x) => { const k = x.dataset.r; st[k] = x.type === 'number' ? (x.value === '' ? '' : Number(x.value)) : x.value; });
        rb.querySelectorAll('[data-rc]').forEach((x) => { st[x.dataset.rc] = x.checked; });
        rb.querySelectorAll('[data-jkey]').forEach((x) => { const jg = p.judges.find((y) => y.id === x.dataset.jkey); if (x.value && x.value !== jg.original_key_id) st.judge_keys[jg.id] = x.value; else if (jg.original_key_id) st.judge_keys[jg.id] = jg.original_key_id; });
        st.scAreas = [...rb.querySelectorAll('[data-sca]')].filter((x) => x.checked).map((x) => x.dataset.sca);
      };
      rb.querySelectorAll('[data-r], [data-rc], [data-jkey], [data-sca]').forEach((x) => x.onchange = () => { read(); const t = rb.querySelector('[data-rstale]'); if (t) t.textContent = '재계산 중…'; draw(); });
      const go = rb.querySelector('[data-rgo]'); go.onclick = async () => {
        read(); go.disabled = true;
        try { const x = await api('POST', P(`/runs/${id}/${path}`), body(true)); m.close(); toast(`${title} #${x.n} 시작됨`); if (after) after(); }
        catch (e) { go.disabled = false; rb.insertAdjacentHTML('afterbegin', errBox(e)); }
      };
    }
    draw();
  }
  // ---------- 끝난 실행에 채점 모델 추가(2026-12-09 지시) ----------
  const ADD_ON = (x) => ['running', 'stopping'].includes(x.status);
  const addBadge = (x) => badge(x.status === 'running' ? 'running' : 'warn', { running: '채점 모델 추가 중', stopping: '채점 모델 추가 중지 중', paused: '채점 모델 추가 일시정지', stopped: '채점 모델 추가 중지됨' }[x.status]);
  const addBar = (x) => pbar('추가 채점 진행', x.pct, `${x.models.map((m) => esc(m.model || m.name)).join(', ')} · 채점 호출 ${num(x.calls.done)}/${num(x.calls.planned)}${x.remain_ms ? ` · 남은 시간 약 ${dur(x.remain_ms)}` : ''}`, 'judge');
  const addLimits = (p, st) => `<div class="form2" style="margin-top:8px">
      <div><label class="f">채점 동시 호출 <span class="hint">공급자 키의 동시 호출 상한도 함께 적용</span></label><input type="number" min="1" max="16" data-a="jc" value="${st.jc || p.settings.judge_concurrency}"></div>
      <div><label class="f">이번 상한 <span class="hint">채점 호출(재시도 포함) / 시간(초) · 비우면 기본값</span></label><div class="ev-row" style="flex-wrap:nowrap"><input type="number" data-a="mj" value="${st.mj || ''}" placeholder="${p.settings.limits.max_judge_calls}"><input type="number" data-a="md" value="${st.md || ''}" placeholder="${p.settings.limits.max_duration_s}"></div></div>
      <div><label class="f">채점 공급자 한도 초과 시</label><select data-a="quota"><option value="on" ${st.quota !== 'off' ? 'selected' : ''}>일시정지(기본)</option><option value="off" ${st.quota === 'off' ? 'selected' : ''}>일시정지 안 함(재시도 5회 후 판정 불가)</option></select></div>
      <div><label class="f">채점 오류 연속 시 일시정지 <span class="hint">재시도까지 실패한 판정이 연달아 이 건수면 멈춤</span></label><input type="number" min="1" data-a="se" value="${st.se || p.settings.stop_errors}"></div></div>`;
  const addBody = (st) => ({ judge_concurrency: st.jc || undefined, limits: { max_judge_calls: st.mj || undefined, max_duration_s: st.md || undefined }, stop_errors: st.se || undefined, on_judge_quota: st.quota === 'off' ? { off: true } : { target: 'continue' } });
  const addRead = (el, st) => el.querySelectorAll('[data-a]').forEach((x) => { st[x.dataset.a] = x.type === 'number' ? (x.value === '' ? '' : Number(x.value)) : x.value; });
  function addJudgeDialog(id, d, after) {
    const st = { ids: [] }, m = modal('<div class="ev-head"><h3 style="margin:0">채점 모델 추가</h3><span class="sp" style="flex:1"></span><button class="ghost" data-close>닫기</button></div><div data-abody><div class="muted">불러오는 중…</div></div>', { wide: true }), el = m.el.querySelector('[data-abody]');
    const path = P(`/runs/${id}/judges`), body = () => ({ judge_ids: st.ids, ...addBody(st) });
    async function draw() {
      let p; try { p = await api('POST', path, body()); } catch (e) { el.innerHTML = errBox(e); return; }
      const c = p.planned, n = p.current.length, TS = { ok: badge('pass', '연결 시험 성공'), fail: badge('warn', '연결 시험 실패'), none: badge('warn', '연결 시험 기록 없음') };
      el.innerHTML = `<div class="ev-note small">고른 모델만 채점해 이 실행의 결과에 포함 · 기존 채점 모델 ${n}개와 대상은 호출 안 함 · 같은 응답·평가기준 버전·채점 지침 버전·채점참고정보 사용 · 전부 끝날 때까지 기존 결과 유지</div>
        <h4>추가할 채점 모델 <span class="muted small">이 실행에 없는 등록 모델 · 여러 개 선택 가능 · 설정은 시작 시점 값으로 고정</span></h4>
        <div class="ev-addpick">${p.candidates.map((x) => `<label class="${st.ids.includes(x.id) ? 'on' : ''} ${x.off ? 'off' : ''}"><input type="checkbox" data-aj="${esc(x.id)}" ${st.ids.includes(x.id) ? 'checked' : ''} ${x.off ? 'disabled' : ''}><span><b>${esc(x.name)}</b> ${x.demo ? '' : TS[x.tested]}<span class="muted small" style="display:block">${esc([PVN[x.provider] || x.provider, x.key_name, x.effort != null ? `추론 ${x.effort}` : '', x.off].filter(Boolean).join(' · '))}</span></span></label>`).join('') || '<div class="ev-empty">추가할 수 있는 채점 모델 없음 · [연결 설정]에서 등록</div>'}</div>
        ${addLimits(p, st)}
        <h4>사전 확인</h4>${p.errors.length ? errBox({ message: `오류 ${p.errors.length}건`, data: { errors: p.errors } }) : ''}${p.warnings.length ? `<div class="ev-warn small"><ul>${p.warnings.map((w) => `<li>${esc(w.message)}</li>`).join('')}</ul></div>` : ''}
        <div class="ev-kpis"><div class="ev-kpi"><div class="k">예정 채점 호출</div><div class="v">${num(c.judge_calls)}</div><div class="n">${num(c.units)} × 추가 모델 ${c.models}개 · 재시도 별도</div></div>
          <div class="ev-kpi"><div class="k">채점할 판정</div><div class="v">${num(c.judgments)}</div><div class="n">문항 ${num(c.samples)} · 평가기준 ${c.criteria} · 규칙으로 끝난 판정 ${num(c.fixed)}건 제외</div></div>
          <div class="ev-kpi"><div class="k">상한</div><div class="v" style="font-size:13px">채점 ${num(p.settings.limits.max_judge_calls)}회<br>${dur(p.settings.limits.max_duration_s * 1000)}</div></div>
          <div class="ev-kpi"><div class="k">동시 호출</div><div class="v" style="font-size:13px">채점 ${p.settings.judge_concurrency}</div><div class="n">${c.per_key.map((k) => `${esc(k.name)} 상한 ${k.limit}`).join(' · ')}</div></div>
          <div class="ev-kpi"><div class="k">대상 호출</div><div class="v">0</div></div>
          <div class="ev-kpi"><div class="k">추가 후 채점 모델</div><div class="v">${n} → ${n + c.models}</div><div class="n">기존 번호 유지 · 추가 모델은 ${n + 1}번부터</div></div></div>
        <div class="small muted" style="margin-top:6px">채점 지침 ${p.same.instructions.map(esc).join(' · ') || '실행 당시 지침'}${p.same.response_format_version ? ` · 응답 형식 설명 버전 ${p.same.response_format_version}` : ''}${n === 1 ? ' · 추가 후 다중 채점 실행으로 표시, 지금 판정은 모델 1의 판정으로 유지' : ''}</div>
        <div class="ev-row end" style="margin-top:12px"><button data-close>취소</button><button class="pri" data-ago ${p.ok ? '' : 'disabled'}>채점 모델 추가 시작 · 채점 호출 ${num(c.judge_calls)}회</button></div>`;
      const re = () => { addRead(el, st); st.ids = [...el.querySelectorAll('[data-aj]')].filter((x) => x.checked).map((x) => x.dataset.aj); draw(); };
      el.querySelectorAll('[data-aj], [data-a]').forEach((x) => { x.onchange = re; });
      el.querySelectorAll('[data-close]').forEach((x) => { x.onclick = () => m.close(); });
      const go = el.querySelector('[data-ago]'); go.onclick = async () => { addRead(el, st); go.disabled = true; try { await api('POST', path, { ...body(), confirm: true }); m.close(); toast('채점 모델 추가 시작됨'); after(); } catch (e) { go.disabled = false; el.insertAdjacentHTML('afterbegin', errBox(e)); } };
    }
    draw();
  }
  function addResumeDialog(id, after) {
    const st = { keys: {} }, m = modal('<div class="ev-head"><h3 style="margin:0">이어서 추가</h3><span class="sp" style="flex:1"></span><button class="ghost" data-close>닫기</button></div><div data-abody><div class="muted">사전 계산 중…</div></div>', { wide: true }), el = m.el.querySelector('[data-abody]');
    const path = P(`/runs/${id}/judges/resume`), body = () => ({ judge_keys: st.keys, ...addBody(st) });
    async function draw() {
      let p; try { p = await api('POST', path, body()); } catch (e) { el.innerHTML = errBox(e); return; }
      if (st.quota === undefined) st.quota = p.settings.on_judge_quota.off ? 'off' : 'on';
      el.innerHTML = `<div class="ev-note small">남은 판정과 채점 오류만 호출 · 이미 받은 판정은 그대로 사용</div>${p.errors.length ? errBox({ message: `오류 ${p.errors.length}건`, data: { errors: p.errors } }) : ''}
        <div class="ev-tablewrap"><table><thead><tr><th>추가 중인 채점 모델</th><th>공급자 키 <span class="muted small">같은 연결 종류만</span></th></tr></thead><tbody>${p.judges.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.demo || !g.key_id ? esc(g.key_name || '-') : `<select data-ak="${esc(g.id)}">${p.keys.filter((k) => k.provider === g.provider).map((k) => `<option value="${esc(k.id)}" ${k.id === g.key_id ? 'selected' : ''} ${k.ok ? '' : 'disabled'}>${esc(k.name)}</option>`).join('')}</select>`}</td></tr>`).join('')}</tbody></table></div>${addLimits(p, st)}
        <div class="ev-row end" style="margin-top:12px"><button data-close>취소</button><button class="pri" data-ago ${p.ok ? '' : 'disabled'}>이어서 추가 시작 · 채점 호출 ${num(p.planned.judge_calls)}회</button></div>`;
      const read = () => { addRead(el, st); el.querySelectorAll('[data-ak]').forEach((x) => { st.keys[x.dataset.ak] = x.value; }); };
      el.querySelectorAll('[data-a], [data-ak]').forEach((x) => { x.onchange = () => { read(); draw(); }; }); el.querySelectorAll('[data-close]').forEach((x) => { x.onclick = () => m.close(); });
      const go = el.querySelector('[data-ago]'); go.onclick = async () => { read(); go.disabled = true; try { await api('POST', path, { ...body(), confirm: true }); m.close(); toast('이어서 추가 시작됨'); after(); } catch (e) { go.disabled = false; el.insertAdjacentHTML('afterbegin', errBox(e)); } };
    }
    draw();
  }
  const RK = { resume: '이어서 실행', rejudge: '채점 오류 다시 채점', 'resume+rejudge': '이어서 실행 + 채점 오류 다시 채점' };
  const resumeLine = (e) => `<div>#${e.n} ${esc(RK[e.kind] || e.kind)} · ${esc(e.by)} · ${fmt(e.at)} · ${esc(STATUS[e.from_status] || e.from_status)}에서 · 대상 호출 ${e.reopened.attempts} · 판정 ${e.reopened.judgments} · 다시 채점 ${e.reopened.rejudge}${Object.keys(e.changes.judge_keys || {}).length ? ` · 키 변경 ${Object.values(e.changes.judge_keys).map((k) => esc(k.key_name)).join(', ')}` : ''}${e.scope ? ` · 범위 ${esc(e.scope.text)}` : ''}${e.prev_pause ? ` · 일시정지 사유 ${esc(e.prev_pause.key_name || e.prev_pause.judge_name || '')} HTTP ${e.prev_pause.http_status}` : e.prev_stop ? ` · 중지 사유 ${esc(e.prev_stop.reason || '')}` : ''}</div>`;

  function planHtml(p) {
    const pc = p.planned;
    return `${p.errors.length ? errBox({ message: `오류 ${p.errors.length}건으로 시작 불가`, data: { errors: p.errors } }) : ''}
      ${p.warnings.length ? `<div class="ev-warn"><ul>${p.warnings.map((w) => `<li>${esc(w.message)}</li>`).join('')}</ul></div>` : ''}
      ${p.scope ? `<div class="ev-note">실행 범위: <b>${esc(p.scope.text)}</b> · 문항 ${p.scope.before} → <b>${p.scope.after}</b>개${p.scope.criteria && p.scope.criteria.length || p.scope.missing_from_run ? ' (문항의 기준 줄도 범위 안 기준만)' : ''}</div>` : ''}
      <div class="ev-card"><h3>예정 ${p.demo ? badge('demo', '데모') : ''}</h3>
      <div class="ev-kpis"><div class="ev-kpi"><div class="k">샘플</div><div class="v">${pc.samples}</div></div><div class="ev-kpi"><div class="k">반복</div><div class="v">${pc.repeats || '원 실행'}</div></div>
        <div class="ev-kpi"><div class="k">대상 호출</div><div class="v">${pc.target_calls}</div><div class="n">재시도 별도 계산</div></div><div class="ev-kpi"><div class="k">예정 판정</div><div class="v">${pc.judgments}</div><div class="n">그중 LLM ${pc.llm_judgments}</div></div><div class="ev-kpi"><div class="k">채점 호출</div><div class="v">${pc.judge_calls != null ? pc.judge_calls : pc.llm_judgments}</div><div class="n">${pc.models > 1 ? `LLM 판정 ${pc.llm_judgments} × 채점 모델 ${pc.models}` : '채점 모델 1개'}</div></div>
        <div class="ev-kpi"><div class="k">상한</div><div class="v" style="font-size:13px">대상 ${p.settings.limits.max_target_calls} · 채점 ${p.settings.limits.max_judge_calls} · ${dur(p.settings.limits.max_duration_s * 1000)}</div></div></div>
      ${pc.bundles && pc.bundles.items ? `<div class="ev-note" style="margin-top:8px">다중 프롬프트 문항 <b>${pc.bundles.items}</b>개(멀티턴 ${pc.bundles.conversation} · 반복 호출 횟수 지정 ${pc.bundles.own_repeat}) — 대상 호출 ${p.mode === 'regrade' ? '0회(재채점)' : `${pc.bundles.calls}회`} · 판정 ${pc.bundles.judgments}건(문항 × 기준 1건) · 채점 호출 ${pc.bundles.llm}회 · 문항당 최대 호출 ${pc.bundles.max_calls_per_item}회 · 입력 하나인 문항 ${pc.samples - pc.bundles.items}개는 예전처럼 문항 × 반복</div>` : ''}
      ${pc.per_key && pc.per_key.length ? `<h4>공급자 키별 동시 호출 상한 <span class="muted small">같은 키 사용 모델들의 채점 호출 합은 이 값 이하 · 429·일시 오류는 최대 5회 재시도</span></h4><div class="small">${pc.per_key.map((k) => `<span class="ev-chip">${esc(k.name)} · 동시 ${k.limit} · 모델 ${k.models}개 · 예상 ${k.calls}회</span>`).join('')}</div>` : ''}
      ${pc.per_judge && pc.per_judge.length ? `<h4>채점 모델별 예상 호출</h4><div class="small">${pc.per_judge.map((x) => `<span class="ev-chip">${esc(x.name)} ${x.calls}회</span>`).join('')}</div>` : ''}
      <h4>기준별 예정 판정</h4><div class="small">${Object.entries(pc.per_criterion).map(([k, n]) => `<span class="ev-chip">${esc(k)} ${n}</span>`).join('') || '-'}</div></div>
      <div class="ev-cols">
        <div class="ev-card"><h3>대상 요청 미리보기</h3><p class="muted">샘플의 input만 전송 · 정답·근거·기준 정보 미포함</p>${p.preview.request ? `<pre>${esc(J(p.preview.request))}</pre>` : '<div class="muted">재채점이라 대상 미호출</div>'}</div>
        <div class="ev-card"><h3>채점용 데이터 미리보기</h3>${(() => { const pj = p.preview.judge, pb = p.preview.judge_bundle;
          if (!pj && !pb) return '<div class="muted">LLM 기준 없음 · 규칙으로만 판정</div>';
          const one = (x, title) => `<h4>${title} <span class="muted small">지침 ${esc((x.instruction || {}).name || '')}</span></h4><p class="muted">${esc(x.sample_id)} · ${esc(x.criterion)}${x.model ? ` · ${esc(x.model)}` : ''}</p>${x.data_notice ? `<div class="ev-note">${esc(x.data_notice)}</div>` : ''}<details><summary>채점 지침(system)</summary><pre>${esc(x.system)}</pre></details>${x.ref ? `<details><summary>채점참고정보 <span class="muted small">${RF_KINDS.llm} ${Object.keys(x.ref.llm).length} · ${RF_KINDS.rule} ${Object.keys(x.ref.rule).length}</span></summary>${rfSplitHtml({ ...x.ref.llm, ...x.ref.rule }, x.ref_fields || [])}</details>` : ''}<pre>${esc(x.user)}</pre>`;
          return `${pj ? one(pj, '일반 문항') : ''}${pb ? one({ ...pb, model: pj ? null : (pj || {}).model }, '다중 프롬프트 문항') : ''}`; })()}</div>
      </div>
      <div class="ev-row end"><button class="pri" data-start ${p.ok ? '' : 'disabled'}>평가 시작 · 대상 호출 ${pc.target_calls}회 · 판정 ${pc.judgments}건</button></div>`;
  }

  // ================= 실행 기록 =================
  async function renderHistory() {
    clearTimers();   // 다시 그릴 때마다 갱신 타이머가 하나씩 더 쌓여 요청이 배로 늘던 것(2026-12-08 고침)
    const v = S.view.history || (S.view.history = {});
    if (v.compare) return renderCompare();
    if (v.run) return renderRunDetail(v.run);
    const runs = await api('GET', P('/runs'));
    v.sel = v.sel || [];
    const b = termTip.keep(S.root, () => frame(`<div class="ev-head"><h2>실행 기록</h2><span class="muted">${runs.length}건</span><span class="sp"></span><button data-cmp ${v.sel.length === 2 ? '' : 'disabled'}>선택한 2개 비교</button><button class="pri" data-new>새 평가</button></div>
      <div class="ev-card tight"><div class="ev-list">${runs.map((r) => { const c = r.counts || {}; const vv = c.verdicts || {}; return `<div class="ev-item" data-run="${esc(r.id)}">
        <input type="checkbox" data-pick="${esc(r.id)}" ${v.sel.includes(r.id) ? 'checked' : ''} aria-label="비교 선택">
        <div class="main"><div class="t">${esc(r.name)} ${r.demo ? badge('demo', '데모') : ''} ${r.mode === 'regrade' ? badge('info', '재채점') : ''}${r.mode === 'historical' ? badge('warn', '과거 결과') : ''}</div>
          <div class="s">${fmt(r.started_at || r.created_at)} · ${esc(r.target_name || '')}${r.target_version ? ` v${r.target_version}` : ''} · 처리 ${c.processed || 0}/${c.attempts || 0} · 판정 ${c.judged || 0}/${c.judgments_planned || 0}</div>${jpCard(r)}${r.judge_add ? `<div class="ev-jcard">${addBar(r.judge_add)}</div>` : ''}${r.aggregate_total ? `<div class="ev-aggline">${aggBar(r.aggregate_total, r.aggregate_total.total)}<span>원 보고서 ${aggN(r.aggregate_total, r.aggregate_total.total)}회: ${aggLine(r.aggregate_total, r.aggregate_total.total)}</span></div>` : ''}${r.multi ? multiStrip(r.multi) : ''}${mapStrip(r.map_summary, r.aggregate_total ? `이 실행에 든 ${c.attempts || 0}건:` : '')}${judgeLine(r.judge_models)}</div>
        <div class="side">${badge(r.status, STATUS[r.status] || r.status)}${r.judge_add ? addBadge(r.judge_add) : ''}<span class="small">${vv.fail ? badge('fail', `실패 ${vv.fail}`) : ''} ${c.target_errors || c.unknown ? badge('warn', `대상 오류 ${(c.target_errors || 0) + (c.unknown || 0)}`) : ''}</span></div></div>`; }).join('') || '<div class="ev-empty">실행 없음</div>'}</div></div>`) && S.root).querySelector('[data-body]');
    b.querySelectorAll('[data-pick]').forEach((x) => { x.onclick = (e) => e.stopPropagation(); x.onchange = () => { v.sel = x.checked ? [...v.sel, x.dataset.pick].slice(-2) : v.sel.filter((y) => y !== x.dataset.pick); renderHistory(); }; });
    b.querySelectorAll('[data-jline]').forEach((x) => { x.onclick = (e) => e.stopPropagation(); });
    b.querySelectorAll('[data-run]').forEach((x) => x.onclick = () => { v.run = x.dataset.run; renderHistory(); });
    b.querySelector('[data-new]').onclick = () => go('run');
    b.querySelector('[data-cmp]').onclick = () => { const [a, c] = v.sel.map((id) => runs.find((r) => r.id === id)).sort((p, q) => p.created_at - q.created_at); v.compare = { base: a.id, next: c.id }; renderHistory(); };
    const live = runs.some((r) => ['queued', 'running', 'stopping'].includes(r.status) || (r.judge_add && ADD_ON(r.judge_add)));
    if (live && S.section === 'history' && S.view.history === v && !v.run && !v.compare) { clearTimers(); S.timers.add(setInterval(() => { if (S.section === 'history' && !v.run && !v.compare && !document.querySelector('[data-jline][open]')) renderHistory(); }, 3000)); }
  }

  async function renderRunDetail(id) {
    const v = S.view.history;
    v.view = v.view || 'auto'; v.filter = v.filter || {}; v.page = v.page || 1;
    for (const k of ['status', 'language', 'split']) delete v.filter[k];   // 줄인 필터(2026-12-04)
    if (v.filter.review && !['reviewed', 'unreviewed'].includes(v.filter.review)) delete v.filter.review;
    const b = frame(`<div data-top></div><div class="ev-split ${v.sample ? 'detail-open' : ''}" data-split><div class="ev-split-list"><div data-list></div></div><div class="ev-split-detail"><div data-sample></div></div></div>`);
    const top = b.querySelector('[data-top]'), listEl = b.querySelector('[data-list]'), sampEl = b.querySelector('[data-sample]');
    let lastSig = '', lastD = null;
    // 채점 모델 설정(2026-12-08): 다중 채점은 펼쳐서, 모델 1개는 접어서. 예전 집계 기록(규칙을 바꿔 확정하던 것)은 보기만
    // 채점 모델 추가(2026-12-09 지시)
    const addBtn = (d) => (!perm('run') || d.judge_add ? '' : `<button class="sm pri" data-addj ${d.judge_add_blocked ? `disabled title="${esc(d.judge_add_blocked)}"` : ''}>채점 모델 추가</button>${d.run.final ? '<span class="muted small">확정 해제 후 추가 가능</span>' : ''}`);
    const addHist = (d) => { const h = d.run.judge_adds || []; return h.length ? `<details class="small" style="margin-top:6px"><summary>채점 모델 추가 기록 ${h.length}건</summary>${h.map((x) => `<div>#${x.n} ${x.status === 'done' ? '추가' : '취소'} · ${x.judges.map((g) => esc(g.model || g.name)).join(', ')} · ${esc(x.by)} · 시작 ${fmt(x.at)} · ${x.status === 'done' ? '완료' : '취소'} ${fmt(x.done_at)} · 채점 호출 ${num(x.calls)}회(재시도 포함)${x.models_before ? ` · 추가 전 채점 모델 ${x.models_before}개` : ''}</div>`).join('')}</details>` : ''; };
    function addCard(d) {
      const x = d.judge_add; if (!x) return ''; const on = ADD_ON(x), p = x.pause, can = perm('run');
      return `<div class="ev-card" data-addcard><div class="ev-head"><h3 style="margin:0">채점 모델 추가</h3>${addBadge(x)}<span class="muted small">${esc(x.by)} · ${fmt(x.at)} · 아래 결과는 추가 전 채점 모델 기준 · 전부 끝나면 추가한 모델 포함</span><span class="sp"></span>${!can ? '' : on ? `<button class="sm danger" data-addstop ${x.status === 'stopping' ? 'disabled' : ''}>${x.status === 'stopping' ? '중지 중…' : '추가 중지'}</button>` : '<button class="sm pri" data-addresume>이어서 추가</button><button class="sm" data-addcancel>추가 취소</button>'}</div>
        <div class="ev-pbars">${addBar(x)}</div>
        ${p ? `<div class="ev-warn"><b>${p.settling ? '일시정지 준비 중' : '일시정지'}: ${p.kind === 'judge_errors' ? `채점 오류 연속 ${p.consecutive}건` : '채점 공급자 한도 초과'}</b> — 채점 모델 ${esc(p.judge_name || '')} · 공급자 키 ${esc(p.key_name || '없음(모델에 저장한 키)')}${p.http_status ? ` · HTTP ${esc(String(p.http_status))}` : ''} · ${fmt(p.at)}<div class="small">받은 판정은 보관 · [이어서 추가] 시 남은 판정과 채점 오류만 호출</div>${p.body ? `<details class="small"><summary>오류 내용</summary><pre>${esc(p.body)}</pre></details>` : ''}</div>` : ''}
        ${!on && x.stop ? `<div class="ev-warn">중지: ${esc(x.stop.reason)} · ${fmt(x.stop.at)} · 받은 판정은 보관 · [이어서 추가] 시 남은 판정과 채점 오류만 호출</div>` : ''}
        ${jpModels(x, on)}<div class="small muted" style="margin-top:6px">보낸 채점 호출 ${num(x.sent)}회(재시도 포함) · 이번 상한 ${num(x.settings.limits.max_judge_calls)}회 · ${dur(x.settings.limits.max_duration_s * 1000)} · 채점 동시 호출 ${x.settings.judge_concurrency} · 대상 호출 없음</div><div data-addout></div></div>`;
    }
    function judgeCard(d) {
      const js = d.judge_models || [], ts = (d.council || {}).tallies || []; if (!js.length) return '';
      const mis = js.flatMap((x) => x.actual.filter((a) => a.differs).map((a) => `<div class="ev-warn small"><b>요청 모델과 다른 모델의 응답 ${a.n}건</b> — 요청 ${esc(x.model)} · 실제 ${esc(a.model)}</div>`)).join('');
      if (js.length === 1) return `<div class="ev-card tight" data-judgecard><div class="ev-head"><details style="flex:1;min-width:0"><summary><b>채점 모델 설정</b> <span class="muted small">${esc(js[0].name)} · 실행을 만든 때의 설정</span></summary>${judgeTable(js)}</details>${addBtn(d)}</div>${addHist(d)}</div>`;
      return `<div class="ev-card" data-judgecard><div class="ev-head"><h3 style="margin:0">채점 모델 ${js.length}개</h3><span class="muted small">실행을 만든 때의 설정 · 이후 채점 모델 설정을 바꿔도 이 표시는 유지${js.some((x) => x.added_at) ? ' · 추가한 모델은 추가한 때의 설정' : ''}</span><span class="sp"></span>${addBtn(d)}</div>${mis}${judgeTable(js)}${addHist(d)}
        ${ts.length ? `<details class="small" style="margin-top:6px"><summary>예전 집계 기록 ${ts.length}건 <span class="muted">규칙을 바꿔 확정하던 기능의 기록 · 지금 결과에는 쓰지 않음</span></summary>${ts.map((t) => `<div>#${t.seq} ${esc(t.rule.label)} · ${esc(t.by)} · ${fmt(t.at)} · 실패 ${(t.summary.after || {}).fail || 0} · 통과 ${(t.summary.after || {}).pass || 0} · 변경 판정 ${t.summary.changed}</div>`).join('')}</details>` : ''}</div>`;
    }
    const multiHtml = () => (v.R ? methodCard(v.R, v) + compareCard(v.R, v) + splitCard(v.R, v) : '');
    function bindMulti(root) {
      const R = v.R; if (!R || !root) return; const re = () => { root.innerHTML = multiHtml(); bindMulti(root); }, on = (q, f) => root.querySelectorAll(q).forEach((x) => { x.onclick = () => f(x); });
      on('[data-mtab]', (x) => { v.mtab = x.dataset.mtab; re(); }); on('[data-ctab]', (x) => { v.ctab = x.dataset.ctab; re(); });
      on('[data-spat]', (x) => { v.sf.pattern = x.dataset.spat; v.sf.page = 1; re(); }); on('[data-spg]', (x) => { v.sf.page += Number(x.dataset.spg); re(); });
      root.querySelectorAll('[data-sf]').forEach((x) => { x.onchange = () => { v.sf[x.dataset.sf] = x.value; v.sf.page = 1; re(); }; });
      const mm = root.querySelector('[data-mmodels]'); if (mm) mm.onchange = () => { v.mmodels = mm.checked; re(); };
      on('[data-view]', async (x) => { v.view = x.dataset.view; await drawTop(); drawList(true); });
      const mark = () => { root.querySelectorAll('[data-marea]').forEach((y) => y.classList.toggle('on', !!v.filter.area && y.dataset.marea === v.filter.area)); root.querySelectorAll('[data-mcrit]').forEach((y) => y.classList.toggle('on', !!v.filter.criterion && y.dataset.mcrit === v.filter.criterion)); }; mark();
      on('[data-marea]', (x) => { v.filter.area = v.filter.area === x.dataset.marea ? '' : x.dataset.marea; v.filter.criterion = ''; mark(); drawList(true); listEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      on('[data-mcrit]', (x) => { v.filter.criterion = v.filter.criterion === x.dataset.mcrit ? '' : x.dataset.mcrit; v.filter.area = ''; mark(); drawList(true); listEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      on('[data-sopen]', (x) => { v.sample = x.dataset.sopen; if (x.dataset.srep) v.rep = Number(x.dataset.srep); b.querySelector('[data-split]').classList.add('detail-open'); listEl.querySelectorAll('[data-s]').forEach((y) => y.classList.toggle('on', y.dataset.s === v.sample)); drawSample().then(() => sampEl.scrollIntoView({ behavior: 'smooth', block: 'start' })); });
    }
    // 공식 API 세 곳: 채점 모델별 적용 설정 · 거절·출력 상한 건수 · 요청과 다른 실제 모델(2026-12-08)
    function officialCard(d) {
      const c = d.council, js = ((c || {}).judges || []).filter((x) => x.effective); if (!js.length || d.multi) return '';   // 다중 채점은 '채점 모델 비교'에 판정 불가 사유별 건수
      const st = new Map((((c.stats || {}).models) || []).map((m) => [m.id, m.official]));
      const mis = js.flatMap((x) => Object.entries((st.get(x.id) || {}).mismatch || {}).map(([m, n]) => ({ x, m, n })));
      return `<div class="ev-card" data-official><div class="ev-head"><h3 style="margin:0">채점 모델 응답 상태</h3><span class="muted small">거절·출력 상한·본문 없음은 판정 불가(다중 채점에서는 기권) · 통과·실패 집계에서 제외</span></div>
        ${mis.map(({ x, m, n }) => `<div class="ev-warn small"><b>요청 모델과 다른 모델의 응답 ${n}건</b> — 요청 ${esc(x.model)} · 실제 ${esc(m)}</div>`).join('')}
        <div class="ev-tablewrap"><table><thead><tr><th>채점 모델</th><th>적용 설정</th><th class="num">공급자 거절</th><th class="num">출력 상한</th><th class="num">본문 없음</th><th class="num">그 밖의 종료</th><th class="num">호출 오류</th></tr></thead><tbody>${js.map((x) => { const o = st.get(x.id) || {}; return `<tr><td>${esc(x.name)} ${ruleBadge(x)}<div class="muted small">${esc(PVN[x.provider] || x.provider)} · ${esc(x.model)}</div></td><td class="small">${setText(x.effective)}</td>${['refusal', 'max_output', 'empty', 'stopped', 'error'].map((k) => `<td class="num">${o[k] || 0}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div></div>`;
    }
    // 결과 확정(2026-12-04 지시): 사람 검수를 끝내 모든 판정이 통과·실패가 되면 서비스 관리자가 확정. 확정·해제는 관리자만(해제는 사유 필수)
    function finalCard(d) {
      const r = d.run, fc = d.final_check, adm = perm('members');
      if (!fc || (!fc.total && !r.final)) return '';
      if (fc.multi) { const f = r.final, hist = (r.final_history || []).length ? `<details class="small" style="margin-top:6px"><summary>확정 기록 ${r.final_history.length}건</summary>${r.final_history.map((h) => `<div>${h.action === 'finalize' ? '확정' : '해제'} · ${esc(h.by)} · ${fmt(h.at)}${h.reason ? ` · 사유: ${esc(h.reason)}` : ''}${h.votes ? ` · 모델별 판정 ${h.votes}건` : ''}</div>`).join('')}</details>` : '';
        if (f) return `<div class="ev-card" data-finalcard><div class="ev-head"><h3 style="margin:0">모델별 판정 기록 확정</h3>${badge('all_pass', '확정')}<span class="muted small">모델별 판정 ${f.votes}건 · 판정 ${f.judgments}건 · ${esc(f.by)} · ${fmt(f.at)}</span><span class="sp"></span>${adm ? '<button class="sm" data-unfin>확정 해제</button>' : ''}</div>
          <div class="small muted">평가 데이터셋 '${esc(f.dataset_name || '')}'(버전 ${esc(String(f.dataset_version || ''))})의 확정 결과 · 집계 방식은 정하지 않음 · 확정 때 집계 방식별 실패 수 ${f.methods ? mmLine((k) => f.methods[k].fail) : ''} · 검토 추가·이어서 실행·다시 채점은 관리자의 확정 해제 후 가능${f.note ? ` · 메모: ${esc(f.note)}` : ''}</div><div data-finout></div>${hist}</div>`;
        return `<div class="ev-card" data-finalcard><div class="ev-head"><h3 style="margin:0">모델별 판정 기록 확정</h3><span class="muted small">모델별 판정 ${fc.votes}건 · 판정 ${fc.total}건</span><span class="sp"></span>${fc.human_left ? `<button class="sm" data-finhuman>사람 판정 필요 ${fc.human_left}건 보기</button>` : ''}${adm ? `<button class="sm pri" data-fin ${fc.can ? '' : 'disabled'}>기록 확정</button>` : ''}</div>
          <div class="small">${fc.open ? `<span style="color:var(--ev-warn)">미실행·진행 중 판정 <b>${fc.open}</b>건</span> · 처리 후 확정 가능` : '집계 방식을 고르지 않고 모델별 판정과 사람 판정 기록을 그대로 확정'}${fc.human_left ? ` · 사람 판정 필요 ${fc.human_left}건(모델 판정이 갈림 · 검토 필요를 낸 모델 있음 · 판정 불가) — 남아 있어도 확정 가능` : ''}${adm ? '' : ' · 확정은 서비스 관리자 권한'}</div><div data-finout></div>${hist}</div>`; }
      if (r.final) { const f = r.final;
        return `<div class="ev-card" data-finalcard><div class="ev-head"><h3 style="margin:0">결과 확정</h3>${badge('all_pass', '확정')}<span class="muted small">통과 <b>${f.pass}</b> · 실패 <b>${f.fail}</b> · 판정 ${f.judgments}건 · ${esc(f.by)} · ${fmt(f.at)}</span><span class="sp"></span>${adm ? '<button class="sm" data-unfin>확정 해제</button>' : ''}</div>
          <div class="small muted">이 실행이 평가 데이터셋 '${esc(f.dataset_name || '')}'(버전 ${esc(String(f.dataset_version || ''))})의 확정 결과 · 통계·목록·내보내기는 사람 검수를 반영한 통과·실패만 사용 · 검토 추가 시 관리자의 확정 해제 필요${f.note ? ` · 메모: ${esc(f.note)}` : ''}</div><div data-finout></div>
          ${(r.final_history || []).length > 1 ? `<details class="small" style="margin-top:6px"><summary>확정 기록 ${r.final_history.length}건</summary>${r.final_history.map((h) => `<div>${h.action === 'finalize' ? '확정' : '해제'} · ${esc(h.by)} · ${fmt(h.at)}${h.reason ? ` · 사유: ${esc(h.reason)}` : ''}${h.action === 'finalize' ? ` · 통과 ${h.pass} / 실패 ${h.fail}` : ''}</div>`).join('')}</details>` : ''}</div>`; }
      const L = fc.left, parts = [['review_required', '보류'], ['not_evaluable', '판정 불가'], ['error', '평가 오류'], ['hold', '검토 보류'], ['not_run', '미실행'], ['pending', '진행 중']].filter(([k]) => L[k]).map(([k, l]) => `${l} ${L[k]}`).join(' · ');
      return `<div class="ev-card" data-finalcard><div class="ev-head"><h3 style="margin:0">결과 확정</h3><span class="muted small">검수 반영 통과 ${fc.pass} · 실패 ${fc.fail} / 판정 ${fc.total}건</span><span class="sp"></span>
          ${fc.remaining ? `<button class="sm" data-finhuman>사람 판정 필요 ${fc.remaining}건 보기</button>` : ''}${adm ? `<button class="sm pri" data-fin ${fc.can ? '' : 'disabled'}>결과 확정</button>` : ''}</div>
        <div class="small">${fc.remaining ? `<span style="color:var(--ev-warn)">남은 사람 판정 <b>${fc.remaining}</b>건(${parts})</span> · 목록에서 열어 [정정]으로 통과·실패 지정 시 감소 · 틀린 자동 판정도 [정정]으로 변경${L.not_run || L.pending ? ' · 미실행·진행 중은 [이어서 실행]으로 먼저 처리 필요' : ''}` : fc.live ? '실행 완료 후 확정 가능' : '전체 판정이 통과 또는 실패 · 확정 시 이 결과가 평가 데이터셋의 최종 결과'}${adm ? '' : ' · 확정은 서비스 관리자 권한'}</div><div data-finout></div></div>`;
    }
    const st0 = (d) => [d.run.status, d.stats.total.judged, d.reviews_count, (d.run.counts || {}).judge_calls];
    async function drawTop() {
      const d = await api('GET', P(`/runs/${id}?view=${v.view}`));
      lastD = d; const r = d.run, pg = d.progress, q = d.judge_progress, live = ['queued', 'running', 'stopping'].includes(r.status);
      v.final = r.final || null; if (r.final && !d.multi) v.view = 'reviewed';
      v.multi = !!d.multi;
      if (d.multi) { const k = JSON.stringify([v.view, st0(d)]); if (v.Rk !== k || v.Rid !== id) { v.R = await api('GET', P(`/runs/${id}/multi?view=${v.view}`)); v.Rk = k; v.Rid = id; } } else v.R = null;
      const st = d.stats;
      const ag = r.historical && r.historical.aggregate;
      const partNote = ag ? `<div class="ev-warn small">이 실행에 든 ${pg.planned}건만 계산한 통계 · 전체는 위 '${esc(ag.title)}'에서 확인</div>` : '';
      const html = `<div class="ev-head"><button class="ghost" data-back>← 실행 기록</button><h2>${esc(r.name)}</h2>${badge(r.status, STATUS[r.status] || r.status)} ${d.judge_add ? addBadge(d.judge_add) : ''} ${r.demo ? badge('demo', '데모(모의 데이터)') : ''} ${r.mode === 'regrade' ? badge('info', '재채점 · 대상 호출 0회') : ''}${r.settings && r.settings.collect_only ? badge('info', '응답만 수집 · 채점 안 함') : ''}${r.settings && r.settings.reuse_responses ? badge('info', `이전 실행 응답 ${r.settings.reuse_responses.samples}문항 재사용`) : ''}${r.mode === 'historical' ? badge('warn', ag ? '과거 결과(가져온 예전 응답과 원 판정)' : '과거 결과(파일에서 가져온 예전 응답과 원작성자 판정)') : ''}<span class="sp"></span>
          ${live && perm('run') ? `<button class="danger" data-stop ${r.status === 'stopping' ? 'disabled' : ''}>${r.status === 'stopping' ? '중지 중…' : '중지'}</button>` : ''}
          ${!live && perm('run') && d.reopen && d.reopen.can_resume ? '<button class="pri" data-resume>이어서 실행</button>' : ''}${!live && perm('run') && d.reopen && d.reopen.can_rejudge ? `<button data-rejudge>채점 오류만 다시 채점 · ${d.reopen.judge_error}건</button>` : ''}
          ${!live && perm('run') && r.mode === 'live' ? '<button data-rerun>동일 조건 재실행</button>' : ''}${!live && perm('run') ? '<button data-regrade>재채점</button>' : ''}${perm('export') ? '<button data-export>내보내기</button>' : ''}</div>
        <div class="ev-card">
          <div class="ev-row" style="justify-content:flex-end"><span class="muted">${r.status === 'queued' ? esc(r.queue_note || '작업자 배정 대기') : live ? `${esc(r.stage || '')}${r.stage_note ? `: ${esc(r.stage_note)}` : ''} · 이 단계 ${dur(d.stage_wait_ms)}` : ''}</span></div>
          <div class="ev-pbars">${jpBars(r, pg, q)}</div>
          ${q && q.pause && q.pause.settling ? `<div class="ev-warn"><b>채점 공급자 한도 초과로 일시정지 준비 중</b> — 공급자 키 <b>${esc(q.pause.key_name || '(키 없는 예전 모델)')}</b> · 채점 모델 ${esc(q.pause.judge_name)} · 진행 중 요청을 마친 뒤 일시정지</div>` : ''}
          ${r.pause ? `<div class="ev-warn"><b>일시정지: 채점 공급자 한도 초과</b> — 공급자 키 <b>${esc(r.pause.key_name || '(키 없는 예전 모델)')}</b> · 채점 모델 ${esc(r.pause.judge_name || '')} · HTTP ${esc(String(r.pause.http_status))} · ${r.pause.error_type !== undefined && r.pause.quota_like ? `잔액·지출 한도 소진(${esc(r.pause.error_code || r.pause.error_type || '')})` : `429 연속 ${r.pause.consecutive}회${r.pause.quota_like ? '(본문이 한도 초과)' : ''}`} · ${fmt(r.pause.at)} · 대상 호출 ${r.pause.target === 'pause' ? '함께 중지' : '계속해 응답 저장'}
            <div class="small">남은 판정 ${d.reopen ? d.reopen.judgments_pending : ''}건은 판정 불가 처리 없이 대기 상태 유지${d.reopen && d.reopen.pending ? ` · 미전송 시도 ${d.reopen.pending}건` : ''} · 한도 해제 후 또는 다른 키로 [이어서 실행] 필요</div>
            ${r.pause.body ? `<details class="small"><summary>공급자 반환 오류 본문</summary><pre>${esc(r.pause.body)}</pre></details>` : ''}</div>` : ''}
          ${jpModels(q, live)}
          <div class="ev-kpis" style="margin-top:10px">
            <div class="ev-kpi"><div class="k">${r.mode === 'historical' ? '원본 실행 기간' : '시작 · 경과'}</div><div class="v" style="font-size:13px">${fmt(r.started_at || r.created_at)}<br>${dur(d.elapsed_ms)}</div></div>
            <div class="ev-kpi"><div class="k">예상 남은 시간</div><div class="v" style="font-size:13px">${((ms) => (ms ? `약 ${dur(ms)}` : live ? (q && q.pause ? '일시정지 예정' : '계산 중') : '-'))(q ? q.remain_ms : pg.eta ? pg.eta - Date.now() : null)}</div><div class="n">${(q ? q.remain_ms : pg.eta) ? `${fmt(q ? Date.now() + q.remain_ms : pg.eta)} 완료 예상 · 최근 처리량 기준` : ''}</div></div>
            <div class="ev-kpi"><div class="k">${r.mode === 'regrade' ? '저장 응답' : '실제 응답'}</div><div class="v">${pg.ok}</div></div>
            <div class="ev-kpi"><div class="k">대상 오류 · 결과 불명</div><div class="v">${pg.errors} · ${pg.unknown}</div></div>
            <div class="ev-kpi"><div class="k">미실행 시도</div><div class="v">${pg.not_started}${pg.late ? ` <span class="small">(+늦은 응답 ${pg.late})</span>` : ''}</div></div>
            <div class="ev-kpi"><div class="k">판정 완료 · 남음</div><div class="v">${st.total.judged} · ${st.total.pending}</div><div class="n">예정 ${st.total.planned} · 미실행 ${st.total.not_run}</div></div>
            ${q && q.basis === 'calls' ? `${d.multi ? `<div class="ev-kpi"><div class="k">${term('none', '집계 판정 불가')}</div><div class="v">${((n) => (new Set(n).size === 1 ? n[0] : n.join(' · ')))(MM.map(([k]) => d.multi.methods[k].none))}</div><div class="n">집계 방식별 결과 표의 판정 불가</div></div>` : ''}<div class="ev-kpi"><div class="k">${term('none_model', d.multi ? '모델별 판정 불가 합' : '판정 불가')}</div><div class="v">${q.error + q.none}</div><div class="n">채점 오류 ${q.error} · 거절·출력 상한·모델이 판정 불가로 답함 ${q.none}</div></div>
            <div class="ev-kpi"><div class="k">${term('retry', '채점 호출 재시도')}</div><div class="v">${q.retries}</div><div class="n">${Object.entries(q.retry_kinds || {}).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${esc(k)} ${n}`).join(' · ') || '없음'}</div></div>` : ''}
          </div>
          ${d.reopen && d.reopen.resumes.length ? `<details class="small" style="margin-top:6px"><summary>이어서 실행 기록 ${d.reopen.resumes.length}건 <span class="muted">(통계·내보내기는 실행 하나로 계산)</span></summary>${d.reopen.resumes.map(resumeLine).join('')}</details>` : ''}
          ${d.reopen && d.reopen.scope ? `<div class="small muted" style="margin-top:4px">실행 범위: ${esc(d.reopen.scope.text || '')}</div>` : ''}
          ${r.stop ? `<div class="ev-warn">중지: ${esc(r.stop.reason)} (${r.stop.kind === 'limit' ? '한도 자동 중지' : r.stop.kind === 'system' ? '시스템' : r.stop.kind === 'operator' ? '운영팀 조치' : `요청 ${esc(r.stop.by || '')}`}, ${fmt(r.stop.requested_at)})${r.stop.accepted_at ? ` · 새 배정 차단 ${fmt(r.stop.accepted_at)}` : ''}</div>` : ''}
          ${r.mode === 'historical' && r.historical ? `<div class="ev-note">이 서비스가 호출한 결과 아님 · ${esc(r.historical.note || '')} ${r.historical.source ? `<span class="muted">출처: ${esc(r.historical.source)}</span>` : ''}</div>` : ''}<div class="muted" style="margin-top:6px">대상 ${esc(r.target ? `${r.target.name}${r.target.kind === 'historical' ? '' : ` v${r.target.version}`}` : '')} · 서비스 버전 ${esc((r.target && r.target.service_version) || '미확인')} · 채점 ${esc(r.mode === 'historical' ? (ag ? '원 판정(가져옴)' : '원작성자 판정(파일)') : r.judge ? (r.judge.models > 1 ? `모델 ${r.judge.models}개(다중 채점)` : `${r.judge.name}${r.judge.name.includes(' · ') ? '' : ` · ${r.judge.model || r.judge.provider}`}`) : '규칙만')} · ${r.instructions ? `<a href="#" data-instrview="${esc(r.instructions.single.version)}" data-instrrun="${esc(r.id)}" title="이 실행의 실제 사용 채점 지침 본문 보기">지침 일반 문항: ${esc(r.instructions.single.name)}</a> · <a href="#" data-instrview="${esc(r.instructions.bundle.version)}" data-instrrun="${esc(r.id)}" title="이 실행의 실제 사용 채점 지침 본문 보기">다중 프롬프트 문항: ${esc(r.instructions.bundle.name)}</a>` : `<a href="#" data-instrview="${esc(r.instruction ? r.instruction.version : '')}" data-instrrun="${esc(r.id)}" title="이 실행의 실제 사용 채점 지침 본문 보기">지침 ${esc(r.instruction ? r.instruction.version : '')}</a>`} · ${esc(r.scope || '출력 평가')} · 실행 ID <span class="mono">${esc(r.id)}</span></div>
        </div>
        ${ag ? aggregateCard(ag) : ''}
        ${finalCard(d)}
        ${addCard(d)}${judgeCard(d)}${officialCard(d)}
        ${d.multi ? `<div data-multi>${multiHtml()}</div>` : `${d.map_stats ? `<div class="ev-card" data-mapcard><div class="ev-head"><h3 style="margin:0">${d.map_stats.majors && d.map_stats.majors.length ? '평가부문·평가영역별 결과' : '평가영역별 결과'}</h3><span class="muted small">판정 단위(문항 × 평가기준) · ${v.view === 'reviewed' ? '검토 반영 기준' : '자동 판정 기준'}${d.map_stats.standard ? ' · 공통 표준 평가영역' : d.map_stats.saved ? '' : ' · 태그에서 추정한 평가영역'}</span><span class="sp"></span>
            ${d.map_stats.split_tag ? `<label class="small ev-row" style="gap:4px"><input type="checkbox" data-msplit ${v.mapSplit ? 'checked' : ''}> ${esc(d.map_stats.split_tag)}별 분리</label>` : ''}
            <button class="sm ghost" data-mopen>${Object.keys(v.mapOpen || {}).length ? '평가기준 모두 접기' : '평가기준 모두 펼치기'}</button>${perm('write') ? '<button class="sm" data-medit>평가맵 편집</button>' : ''}</div>
          ${partNote}${mapTable(d.map_stats, v)}
          <p class="muted">평가기준 줄은 그 기준으로 판정한 문항 수(같은 기준의 회차는 하나로 — 하나라도 실패면 실패) · 평가영역 줄은 그 아래 평가기준 줄의 합, 평가부문 줄은 그 평가영역들의 합 · 따라서 한 문항에 기준이 3개면 3건으로 계산 · 맨 아래 '문항 단위 요약'만 문항마다 한 번(문항의 모든 판정 중 하나라도 실패면 실패) · 통과율 = 통과 ÷ (통과 + 실패) · 평가영역·평가기준 행 선택 시 아래 목록을 그 문항으로 한정</p></div>`
          : perm('write') ? '<div class="ev-card tight"><div class="ev-row"><span class="muted">평가맵 없음 · 평가영역별 통계 불가 · 샘플 태그에 평가영역·문항 분류 코드 추가 후 평가맵 지정 시 여기에 표시</span><span class="sp"></span><button class="sm" data-medit>평가맵 생성</button></div></div>' : ''}
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">기준별 통계</h3><span class="sp"></span>${r.final ? '<span class="muted small">확정 결과 · 검토 반영 기준</span>' : `<div class="ev-tabs"><button class="sm ${v.view === 'auto' ? 'on' : ''}" data-view="auto">자동 판정 기준</button><button class="sm ${v.view === 'reviewed' ? 'on' : ''}" data-view="reviewed">검토 반영 기준</button></div>`}</div>
          ${partNote}<div class="ev-tablewrap"><table><thead><tr><th>기준</th><th class="num">예정</th><th class="num">통과</th><th class="num">실패</th><th class="num">통과율</th><th class="num">유효 비율</th><th class="num">검토 필요</th><th class="num">판정 불가</th><th class="num">오류</th><th class="num">미실행</th></tr></thead>
          <tbody>${d.criteria.map((c) => { const s = st.per_criterion[c.key] || {}; return `<tr><td>${clabel(...ckey(c.key), c.name)}<div class="muted small">${METHOD[c.method] || ''}</div></td><td class="num">${s.planned || 0}</td><td class="num">${s.pass || 0}</td><td class="num">${s.fail || 0}</td><td class="num"><b>${pct(s.pass_rate)}</b></td><td class="num">${pct(s.valid_ratio)}</td><td class="num">${s.review_required || 0}</td><td class="num">${s.not_evaluable || 0}</td><td class="num">${s.error || 0}</td><td class="num">${s.not_run || 0}</td></tr>`; }).join('')}
          <tr><td><b>전체</b></td><td class="num">${st.total.planned}</td><td class="num">${st.total.pass}</td><td class="num">${st.total.fail}</td><td class="num"><b>${pct(st.total.pass_rate)}</b></td><td class="num">${pct(st.total.valid_ratio)}</td><td class="num">${st.total.review_required}</td><td class="num">${st.total.not_evaluable}</td><td class="num">${st.total.error}</td><td class="num">${st.total.not_run}</td></tr></tbody></table></div>
          <p class="muted">통과율 = 통과 ÷ (통과 + 실패) · 검토 필요·판정 불가·오류·미실행은 분모에서 제외, 옆 칸에 별도 집계 · 분모가 0이면 '산출 불가'</p></div>`}`;
      termTip.keep(top, () => { top.innerHTML = html; return top; });
      top.querySelector('[data-back]').onclick = () => { S.view.history = {}; renderHistory(); };
      const me = top.querySelector('[data-medit]'); if (me) me.onclick = () => mapEditor(() => { lastSig = ''; drawTop(); });
      const msp = top.querySelector('[data-msplit]'); if (msp) msp.onchange = () => { v.mapSplit = msp.checked; drawTop(); };
      const mo = top.querySelector('[data-mopen]'); if (mo) mo.onclick = () => { v.mapOpen = Object.keys(v.mapOpen || {}).length ? {} : Object.fromEntries(d.map_stats.areas.map((a) => [a.code, 1])); drawTop(); };
      top.querySelectorAll('[data-mtog]').forEach((x) => x.onclick = (e) => { e.stopPropagation(); const o = v.mapOpen || (v.mapOpen = {}); if (o[x.dataset.mtog]) delete o[x.dataset.mtog]; else o[x.dataset.mtog] = 1; drawTop(); });
      top.querySelectorAll('[data-marea]').forEach((x) => x.onclick = () => { v.filter.area = v.filter.area === x.dataset.marea ? '' : x.dataset.marea; v.filter.criterion = ''; top.querySelectorAll('[data-mcrit]').forEach((y) => y.classList.remove('on')); drawList(true); top.querySelectorAll('[data-marea]').forEach((y) => y.classList.toggle('on', y.dataset.marea === v.filter.area)); listEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      if (v.filter.area) top.querySelectorAll('[data-marea]').forEach((y) => y.classList.toggle('on', y.dataset.marea === v.filter.area));
      top.querySelectorAll('[data-mcrit]').forEach((x) => { x.classList.toggle('on', v.filter.criterion === x.dataset.mcrit); x.onclick = () => { v.filter.criterion = v.filter.criterion === x.dataset.mcrit ? '' : x.dataset.mcrit; v.filter.area = ''; drawList(true); top.querySelectorAll('[data-marea]').forEach((y) => y.classList.remove('on')); top.querySelectorAll('[data-mcrit]').forEach((y) => y.classList.toggle('on', y.dataset.mcrit === v.filter.criterion)); listEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
      top.querySelectorAll('[data-view]').forEach((x) => x.onclick = () => { v.view = x.dataset.view; drawTop(); drawList(true); if (v.sample) drawSample(); });
      bindMulti(top.querySelector('[data-multi]'));
      const sp = top.querySelector('[data-stop]'); if (sp) sp.onclick = async () => { if (!confirm('실행 중지 확인 · 새 요청 배정 즉시 차단, 진행 중 요청에는 취소 전송')) return; try { await api('POST', P(`/runs/${id}/stop`), { reason: '사용자 중지' }); drawTop(); } catch (e) { toast(e.message, true); } };
      const rr = top.querySelector('[data-rerun]'); if (rr) rr.onclick = async () => { try { const x = await api('POST', P(`/runs/${id}/rerun`), {}); S.view.history = { run: x.run.id }; toast('같은 조건으로 재실행 시작'); renderHistory(); } catch (e) { modal(errBox(e) + '<div class="ev-row end"><button data-close>닫기</button></div>'); } };
      const rsm = top.querySelector('[data-resume]'); if (rsm) rsm.onclick = () => reopenDialog(id, 'resume', () => { lastSig = ''; drawTop(); });
      const rjd = top.querySelector('[data-rejudge]'); if (rjd) rjd.onclick = () => reopenDialog(id, 'rejudge', () => { lastSig = ''; drawTop(); });
      const aj = (q, f) => { const x = top.querySelector(q); if (x) x.onclick = f; };
      aj('[data-addj]', () => addJudgeDialog(id, d, renderHistory)); aj('[data-addresume]', () => addResumeDialog(id, renderHistory));
      aj('[data-addstop]', async () => { try { await api('POST', P(`/runs/${id}/judges/stop`), {}); drawTop(); } catch (e) { toast(e.message, true); } });
      aj('[data-addcancel]', () => { const o = top.querySelector('[data-addout]'); o.innerHTML = '<div class="ev-warn" style="margin-top:8px">추가 취소 시 지금까지 받은 추가 모델의 판정은 결과에 미포함 · 기존 채점 모델의 결과는 그대로<div class="ev-row" style="margin-top:6px"><button class="sm" data-no>닫기</button><button class="sm danger" data-yes>추가 취소 확인</button></div></div>'; o.querySelector('[data-no]').onclick = () => { o.innerHTML = ''; }; o.querySelector('[data-yes]').onclick = async () => { try { await api('POST', P(`/runs/${id}/judges/cancel`), {}); toast('채점 모델 추가 취소됨'); renderHistory(); } catch (e) { o.innerHTML = errBox(e); } }; });
      const rg = top.querySelector('[data-regrade]'); if (rg) rg.onclick = () => { S.view.run = { step: 2, mode: 'regrade', source: id, jc: 4, repeats: 1, tc: 2 }; go('run', true); };
      const ex = top.querySelector('[data-export]'); if (ex) ex.onclick = () => exportDialog([id], v.view, d.multi ? d.judge_models : null);
      const fh = top.querySelector('[data-finhuman]'); if (fh) fh.onclick = () => { v.filter = { verdict: 'human' }; drawList(true); listEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      const fo = () => top.querySelector('[data-finout]');
      const fn = top.querySelector('[data-fin]'); if (fn) fn.onclick = () => {
        const fc = d.final_check;
        fo().innerHTML = `<div class="ev-note" style="margin-top:8px">${fc.multi ? `모델별 판정 <b>${fc.votes}</b>건의 기록 확정${fc.human_left ? ` · 사람 판정 필요 ${fc.human_left}건은 그대로 남음` : ''}` : `통과 <b>${fc.pass}</b> · 실패 <b>${fc.fail}</b>로 확정`} · 확정 후 검토 추가 불가, 관리자가 사유를 입력해 해제할 때까지 결과 고정<div class="ev-row" style="margin-top:6px"><input data-finnote placeholder="메모(선택)" style="flex:1"><button class="sm" data-finno>취소</button><button class="sm pri" data-finok>확정</button></div></div>`;
        fo().querySelector('[data-finno]').onclick = () => { fo().innerHTML = ''; };
        fo().querySelector('[data-finok]').onclick = async () => { try { await api('POST', P(`/runs/${id}/finalize`), { note: fo().querySelector('[data-finnote]').value }); toast('결과 확정 완료'); lastSig = ''; await drawTop(); drawList(true); if (v.sample) drawSample(); } catch (e) { fo().innerHTML = errBox(e); } };
      };
      const uf = top.querySelector('[data-unfin]'); if (uf) uf.onclick = () => {
        fo().innerHTML = `<div class="ev-warn" style="margin-top:8px">확정 해제 시 다시 검토 가능 · 데이터셋의 확정 결과에서 제외 · 해제 기록 유지<div class="ev-row" style="margin-top:6px"><input data-unreason placeholder="해제 사유(필수)" style="flex:1"><button class="sm" data-unno>취소</button><button class="sm danger" data-unok>확정 해제</button></div></div>`;
        fo().querySelector('[data-unno]').onclick = () => { fo().innerHTML = ''; };
        fo().querySelector('[data-unok]').onclick = async () => { try { await api('POST', P(`/runs/${id}/unfinalize`), { reason: fo().querySelector('[data-unreason]').value }); toast('확정 해제 완료'); lastSig = ''; await drawTop(); drawList(true); if (v.sample) drawSample(); } catch (e) { fo().innerHTML = errBox(e); } };
      };
      const sig = JSON.stringify([r.status, pg.terminal, st.total.judged, d.reviews_count, r.final && r.final.at, d.council && d.council.tally && d.council.tally.seq, (d.judge_models || []).length]);
      if (sig !== lastSig) { lastSig = sig; drawList(); }
      return live || !!(d.judge_add && ADD_ON(d.judge_add));
    }
    async function drawList(reset) {
      if (reset) v.page = 1;
      const f = v.filter, q = new URLSearchParams({ view: v.view, page: v.page, ...Object.fromEntries(Object.entries(f).filter(([, x]) => x)) });
      const scroll = listEl.querySelector('.ev-list') ? listEl.querySelector('.ev-list').scrollTop : 0;
      const d = await api('GET', P(`/runs/${id}/results?${q}`));
      const det = lastD || await api('GET', P(`/runs/${id}`));   // 위에서 방금 받은 실행 상세를 다시 쓴다(갱신 때 요청 하나 줄임, 2026-12-08)
      listEl.innerHTML = `<div class="ev-card tight">
        <div class="ev-row" style="margin-bottom:6px"><input data-f="q" placeholder="문항 ID 검색" value="${esc(f.q || '')}" style="flex:1;min-width:120px">
          <select data-f="verdict" style="width:auto"><option value="">전체 판정</option>${(v.multi ? [['split', '모델 판정 갈림'], ['human', '사람 판정 필요']] : [['pass', '통과'], ['fail', '실패'], ['human', '사람 판정 필요']]).map(([k, l]) => `<option value="${k}" ${f.verdict === k ? 'selected' : ''}>${l}</option>`).join('')}${v.multi ? [...MM, ...(d.judges || []).map((x, i) => [`model:${x.id}`, `모델 ${i + 1} ${x.name}`])].map(([k, l]) => `<optgroup label="${esc(l)}">${[['fail', '실패'], ['pass', '통과'], ['review_required', '검토 필요'], ['not_evaluable', '판정 불가'], ...(k === 'majority' ? [['tie', '동률']] : [])].map(([w, t]) => `<option value="${esc(`${k}=${w}`)}" ${f.verdict === `${k}=${w}` ? 'selected' : ''}>${esc(l)}: ${t}</option>`).join('')}</optgroup>`).join('') : ''}</select></div>
        <div class="ev-row" style="margin-bottom:6px"><select data-f="criterion" style="flex:1;min-width:120px"><option value="">전체 평가기준</option>${det.criteria.map((c) => `<option value="${esc(c.key)}" ${f.criterion === c.key ? 'selected' : ''}>${esc(ctext(...ckey(c.key), c.name))}</option>`).join('')}</select>
          ${v.final && !v.multi ? '' : `<select data-f="review" style="width:auto"><option value="">전체 검토</option><option value="unreviewed" ${f.review === 'unreviewed' ? 'selected' : ''}>미검토</option><option value="reviewed" ${f.review === 'reviewed' ? 'selected' : ''}>검토함</option></select>`}
          <span class="muted">${d.total}개</span></div>
        ${f.area ? `<div class="ev-row" style="margin-bottom:6px"><span class="ev-chip">평가영역: ${esc(((d.areas || []).find((a) => a.code === f.area) || {}).name || (f.area === '_outside' ? '평가맵 밖' : f.area))}</span><button class="sm ghost" data-farea>× 해제</button></div>` : ''}
        <div class="ev-list" style="max-height:70vh;overflow:auto">${d.items.map((x) => `<div class="ev-item ${v.sample === x.sample_id ? 'on' : ''}" data-s="${esc(x.sample_id)}"><div class="main"><div class="t">${esc(x.sample_id)}${x.type || x.area ? ` <span class="ev-chip" title="${esc(x.type || x.area)}">${esc(((d.areas || []).find((a) => a.code === x.area) || {}).name || x.type || x.area)}</span>` : ''}</div><div class="s">${esc(x.input_preview)}</div>
          <div class="small">${x.multi ? Object.entries(x.multi.crit).map(([k, ys]) => `<span class="ev-chip" title="${esc(k)}">${esc(cname(...ckey(k)))}: ${ys.map((y) => (y.fixed ? `${VK[y.fixed] || '진행 중'}(규칙)`.replace(/^(미실행|진행 중)\(규칙\)$/, '$1') : [['fail', '실패'], ['pass', '통과'], ['review', '검토 필요'], ['none', '판정 불가']].filter(([c]) => y.counts[c]).map(([c, l]) => `${l} ${y.counts[c]}`).join(' · '))).join(' / ')}${x.human && x.human[k] ? ` → <b>${x.human[k].map((y) => (y === 'hold' ? '검토 보류' : `사람 ${VK[y]}`)).join('/')}</b>` : ''}</span>`).join('') : Object.entries(x.verdicts).map(([k, vs]) => `<span class="ev-chip" title="${esc(k)}">${esc(cname(...ckey(k)))}: ${vs.map((y) => VK[y] || '진행 중').join('/')}${x.human && x.human[k] ? ` → <b>${x.human[k].map((y) => (y === 'hold' ? '검토 보류' : `사람 ${VK[y]}`)).join('/')}</b>` : ''}${x.tallies && x.tallies[k] ? ` <span class="muted">(${x.tallies[k].map((t) => `실패 ${t.fail}/${t.n}`).join(', ')})</span>` : ''}</span>`).join('')}</div></div>
          <div class="side">${x.multi ? `<div class="ev-mitem">${MM.map(([k, l]) => `<div><span class="muted">${term(k, l)}</span> <span title="문항 단위 — 문항의 판정 중 하나라도 실패면 실패">${vmini(x.multi.item[k])}</span></div>`).join('')}</div>${x.multi.split ? badgeT('info', '갈림', '채점 모델의 판정이 갈린 평가기준 있음') : ''}${x.human_left ? badgeT('warn', `사람 판정 필요 ${x.human_left}`, '모델 판정이 갈렸거나, 검토 필요를 낸 모델이 있거나, 판정 불가인 평가기준 수') : ''}${x.reviewed ? badgeT('info', '검토함', '검토 기록 있음') : ''}` : `${x.fail_now ? badgeT('fail_found', '실패', '이 문항의 평가기준 중 하나라도 실패(사람 판정 반영) · 다른 기준 통과 지정에도 실패 유지') : ''}${x.human_left ? badgeT('warn', `사람 판정 필요 ${x.human_left}`, '검토 필요·판정 불가·검토 보류 상태로 사람의 통과·실패 지정이 필요한 평가기준 수') : ''}${!x.fail_now && !x.human_left ? badgeT('all_pass', '통과', '모든 평가기준이 통과(사람 판정 반영)') : ''}${x.reviewed ? (x.human_left ? badgeT('info', '검토 중', '검토 기록 있음 · 미판정 평가기준 있음') : badgeT('info', '검토함', '검토 기록 있음 · 미판정 기준 없음')) : ''}`}</div></div>`).join('') || '<div class="ev-empty">조건에 맞는 샘플 없음</div>'}</div>
        ${d.total > d.size ? `<div class="ev-pager"><button class="sm" data-pg="-1" ${d.page <= 1 ? 'disabled' : ''}>이전</button><span class="muted">${d.page} / ${Math.ceil(d.total / d.size)}</span><button class="sm" data-pg="1" ${d.page * d.size >= d.total ? 'disabled' : ''}>다음</button></div>` : ''}</div>`;
      const lst = listEl.querySelector('.ev-list'); if (lst && !reset) lst.scrollTop = scroll;
      listEl.querySelectorAll('[data-f]').forEach((x) => { const h = () => { v.filter[x.dataset.f] = x.value; drawList(true); }; if (x.tagName === 'INPUT') x.oninput = debounce(h, 300); else x.onchange = h; });
      listEl.querySelectorAll('[data-pg]').forEach((x) => x.onclick = () => { v.page += Number(x.dataset.pg); drawList(); });
      const fa = listEl.querySelector('[data-farea]'); if (fa) fa.onclick = () => { v.filter.area = ''; top.querySelectorAll('[data-marea]').forEach((y) => y.classList.remove('on')); drawList(true); };
      listEl.querySelectorAll('[data-s]').forEach((x) => x.onclick = () => { v.sample = x.dataset.s; b.querySelector('[data-split]').classList.add('detail-open'); listEl.querySelectorAll('[data-s]').forEach((y) => y.classList.toggle('on', y === x)); drawSample(); });
    }
    async function drawSample() {
      if (!v.sample) { sampEl.innerHTML = '<div class="ev-card"><div class="ev-empty">왼쪽에서 샘플 선택 시 입력·출력·판정 표시</div></div>'; return; }
      const d = await api('GET', P(`/runs/${id}/samples/${encodeURIComponent(v.sample)}`));
      if (d.sample.prompts || (d.bundle_judgments || []).length) return drawBundle(d);
      v.rep = d.attempts.some((a) => a.rep === v.rep) ? v.rep : (d.attempts[0] && d.attempts[0].rep);
      const a = d.attempts.find((x) => x.rep === v.rep);
      const canRev = perm('review') && !v.final;
      const crit = (k) => d.criteria.find((c) => c.key === k) || {};
      sampEl.innerHTML = `<div class="ev-card"><div class="ev-head"><button class="ghost only-mobile" data-bk>← 목록</button><h3 style="margin:0">${esc(d.sample.id)}</h3><span class="muted">${esc((d.sample.metadata || {}).language || '')} · ${esc((d.sample.metadata || {}).source || '')}</span></div>
        <div class="ev-q"><span class="lbl">질문 · 대상 입력(input)</span>${inputView(d.sample.input)}</div>
        ${rfRunHtml(d)}
        ${d.attempts.length > 1 ? `<div class="ev-tabs" style="margin-top:10px">${d.attempts.map((x) => `<button class="sm ${x.rep === v.rep ? 'on' : ''}" data-rep="${x.rep}">${x.rep}회차 · ${ATT[x.state] || x.state}</button>`).join('')}</div>` : ''}
        ${a ? attemptHtml(a, crit, canRev) : '<div class="ev-empty">시도 기록 없음</div>'}
        ${d.late_responses.length ? `<div class="ev-warn">중지 후 도착한 응답 ${d.late_responses.length}건은 보존만 하고 판정에서 제외</div>` : ''}</div>`;
      const bk = sampEl.querySelector('[data-bk]'); if (bk) bk.onclick = () => { v.sample = null; b.querySelector('[data-split]').classList.remove('detail-open'); };
      sampEl.querySelectorAll('[data-rep]').forEach((x) => x.onclick = () => { v.rep = Number(x.dataset.rep); drawSample(); });
      bindReview(sampEl);
    }
    // 프롬프트 묶음 문항(2026-11-24): 프롬프트(행) × 회차(열) 표 — 이어지는 대화는 회차마다 말풍선. 칸을 누르면 그 응답의 자세한 내용
    function drawBundle(d) {
      const pr = d.sample.prompts || {}, items = (pr.items && pr.items.length) ? pr.items : [{ id: 'p1', label: '', input: d.sample.input }];
      const reps = [...new Set(d.attempts.map((x) => x.rep))].sort((x, y) => x - y);
      const att = (pid, rep) => d.attempts.find((x) => (x.prompt_id || 'p1') === pid && x.rep === rep);
      const canRev = perm('review') && !v.final, crit = (k) => d.criteria.find((c) => c.key === k) || {};
      const conv = pr.mode === 'conversation';
      const snip = (x) => { if (!x) return '<span class="muted">—</span>'; if (!x.response) return badge(x.state === 'error' ? 'fail' : 'warn', ATT[x.state] || x.state); const o = x.response.normalized || {};
        const nums = o.structured && typeof o.structured === 'object' ? Object.entries(o.structured).filter(([, y]) => typeof y === 'number').slice(0, 3).map(([k, y]) => `${esc(k)} <b>${y}</b>`).join(' · ') : '';
        return `${o.text ? `<div class="small">${esc(String(o.text).slice(0, 160))}${String(o.text).length > 160 ? '…' : ''}</div>` : ''}${nums ? `<div class="small">${nums}</div>` : ''}${!o.text && !nums ? '<span class="muted small">(text 없음)</span>' : ''}`; };
      const sel = v.cell && att(v.cell[0], v.cell[1]);
      sampEl.innerHTML = `<div class="ev-card"><div class="ev-head"><button class="ghost only-mobile" data-bk>← 목록</button><h3 style="margin:0">${esc(d.sample.id)}</h3><span class="ev-chip">다중 프롬프트 · ${items.length}개 · ${conv ? '멀티턴' : '독립'} · 반복 ${reps.length}${pr.repeat != null ? '(문항 지정)' : ''}</span><span class="muted">${esc((d.sample.metadata || {}).language || '')} · ${esc((d.sample.metadata || {}).source || '')}</span></div>
        ${rfRunHtml(d)}
        ${conv ? reps.map((r) => `<h4>${r}회차 대화</h4><div class="ev-conv">${items.map((it) => { const x = att(it.id, r); return `<div class="ev-q" style="margin:4px 0"><span class="lbl">${esc(it.label || it.id)} · 전송</span>${inputView(it.input)}</div><div class="ev-out" data-cell="${esc(it.id)}|${r}" style="margin:4px 0 8px 24px;cursor:pointer"><span class="lbl">응답</span>${snip(x)}</div>`; }).join('')}</div>`).join('')
        : `<div class="ev-tablewrap" style="margin-top:10px"><table><thead><tr><th>프롬프트</th>${reps.map((r) => `<th>${r}회차</th>`).join('')}</tr></thead><tbody>${items.map((it) => `<tr><td style="min-width:160px"><b>${esc(it.label || it.id)}</b> <span class="mono small">${esc(it.id)}</span>${it.anchor ? ' ' + badge('info', '기준 프롬프트(원본)') : ''}<div class="small muted">${esc(inputPreview(it.input))}</div></td>${reps.map((r) => `<td data-cell="${esc(it.id)}|${r}" style="cursor:pointer;vertical-align:top;${v.cell && v.cell[0] === it.id && v.cell[1] === r ? 'outline:2px solid var(--ev-accent, #3182F6)' : ''}">${snip(att(it.id, r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`}
        ${sel ? `<div class="ev-card tight" style="margin-top:8px"><div class="ev-row"><b>${esc(sel.prompt_id || 'p1')} · ${sel.rep}회차</b><span class="sp" style="flex:1"></span><button class="sm ghost" data-cellx>닫기</button></div>${attemptHtml({ ...sel, judgments: [] }, crit, false).replace('<h4>기준별 판정</h4>', '')}</div>` : '<div class="small muted" style="margin-top:6px">칸을 누르면 그 응답의 원문·요청 기록 표시</div>'}
        <h4>판정 <span class="muted small">${(d.bundle_judgments || []).some((j) => (j.meta || {}).judge_mode === 'each') ? '예전 기록 — 응답마다 판정(지금은 다중 프롬프트 문항을 언제나 묶어 한 번에 채점)' : '응답을 묶어 한 번에 채점'} · 문항 1건 집계</span></h4>
        ${judgmentsHtml(d.bundle_judgments || [], crit, canRev, d)}
        ${d.late_responses.length ? `<div class="ev-warn">중지 후 도착한 응답 ${d.late_responses.length}건은 보존만 하고 판정에서 제외</div>` : ''}</div>`;
      const bk = sampEl.querySelector('[data-bk]'); if (bk) bk.onclick = () => { v.sample = null; b.querySelector('[data-split]').classList.remove('detail-open'); };
      sampEl.querySelectorAll('[data-cell]').forEach((x) => x.onclick = () => { const [pid, r] = x.dataset.cell.split('|'); v.cell = [pid, Number(r)]; drawBundle(d); });
      const cx = sampEl.querySelector('[data-cellx]'); if (cx) cx.onclick = () => { v.cell = null; drawBundle(d); };
      bindReview(sampEl);
    }
    function attemptHtml(a, crit, canRev) {
      const out = a.response ? a.response.normalized : null;
      const allEv = a.judgments.flatMap((j) => j.evidence || []);
      const vendorScore = out && out.structured && typeof out.structured === 'object' ? Object.entries(out.structured).filter(([, x]) => typeof x === 'number') : [];
      return `<div style="margin-top:10px">
        <div class="ev-row small">${badge(a.state === 'responded' ? 'ok' : a.state === 'error' ? 'fail' : 'warn', ATT[a.state] || a.state)} ${a.http_status ? `HTTP ${a.http_status}` : ''} ${a.response ? `· ${a.response.ms != null ? `${a.response.ms}ms · ` : ''}서비스 버전 ${esc(a.response.service_version || '미확인')}` : ''} ${a.transmissions && a.transmissions.length > 1 ? `· 전송 ${a.transmissions.length}회(재시도 포함)` : ''} ${a.note ? `· ${esc(a.note)}` : ''}</div>
        ${a.error ? `<div class="ev-err">${esc(a.error.message || a.error.type)}${a.error.type ? ` <span class="mono">(${esc(a.error.type)})</span>` : ''}${a.error.note ? `<div class="small">${esc(a.error.note)}</div>` : ''}</div>${toolsHtml(a.error.tool_trace)}${a.error.state ? `<details><summary>상태(state)</summary><pre>${esc(J(a.error.state))}</pre></details>` : ''}` : ''}
        ${out ? `<div class="ev-out" style="margin-top:8px"><span class="lbl">실제 출력(text)${allEv.some((e) => e.kind === 'quote' && e.verified) ? '(노란색은 판정이 근거로 든 구절)' : ''}</span>${out.text ? highlight(out.text, allEv) : '<span class="muted">(text 없음)</span>'}</div>
          ${out.structured != null ? `<h4>구조화 출력(structured)</h4>${vendorScore.length ? `<div class="ev-row small" style="margin-bottom:6px">${vendorScore.map(([k, x]) => `<span class="ev-chip">업체 점수 ${esc(k)}: <b>${x}</b></span>`).join('')}<span class="muted">← 업체가 매긴 값 · ANA 판정은 아래 기준별 별도</span></div>` : ''}${jsonView(out.structured)}` : ''}
          ${toolsHtml(out.tool_trace)}
          ${out.retrieval != null ? `<details><summary>검색 근거(retrieval)</summary><pre>${esc(J(out.retrieval))}</pre></details>` : ''}
          ${out.state != null ? `<details><summary>상태(state)</summary><pre>${esc(J(out.state))}</pre></details>` : ''}` : ''}
        ${a.request_capture ? `<details><summary>대상 전송 요청(비밀 값 가림)</summary><pre>${esc(J(a.request_capture))}</pre></details>` : ''}
        ${a.response ? `<details><summary>원 응답(불변 저장 · ${esc(a.response.raw_hash.slice(0, 23))}…)</summary><pre>${esc(a.response.raw)}</pre>${a.response.from_run ? `<p class="muted">원 실행 ${esc(a.response.from_run)}의 저장 출력을 재채점</p>` : ''}</details>` : ''}
        <h4>기준별 판정</h4>
        ${judgmentsHtml(a.judgments, crit, canRev)}</div>`;
    }
    // 기준별 판정 카드(시도의 판정 · 묶음 판정 같이 씀)
    // 다중 채점(2026-11-24): 최종 판정과 적용 규칙, 그 아래 모델별 판정·사유·기권 사유를 나란히. 사람이 정한 판정은 따로(누가·언제·사유)
    function councilHtml(j) {
      const c = j.council; if (!c) return '';
      const VOTE = { fail: '실패', pass: '통과', review: '보류', abstain: '기권' }, VB = { fail: 'fail', pass: 'pass', review: 'review_required', abstain: 'not_run' };
      const hum = (j.reviews || []).filter((x) => x.action === 'correct' && x.verdict).slice(-1)[0];
      if (j.multi) { const m = j.multi, VT = { fail: '실패', pass: '통과', review: '검토 필요', abstain: '판정 불가' }, no = new Map(m.judges.map((x, i) => [x.id, i + 1])), vs = [...j.votes].sort((x, y) => (x.part || '').localeCompare(y.part || '') || no.get(x.judge_id) - no.get(y.judge_id));
        return `<div class="ev-mjd">${MM.map(([k, l]) => `<div><span class="muted small">${term(k, l)}</span>${vmini(m.methods[k])}</div>`).join('')}<div><span class="muted small">모델 판정</span><b>${m.split ? `갈림 ${esc(m.pattern)}` : '갈리지 않음'}</b></div></div>
          ${m.need ? `<div class="small muted">사람 판정 필요: ${m.why.map(esc).join(' · ')}</div>` : ''}
          <div class="ev-tablewrap"><table class="ev-votes"><thead><tr><th>채점 모델</th><th>판정</th><th>사유</th><th></th></tr></thead><tbody>${vs.map((v) => `<tr><td><span class="ev-mno">모델 ${no.get(v.judge_id) || '-'}</span><div class="small">${esc(v.model || v.judge_name)}</div>${v.call ? `<details class="small" ${v.call.model_mismatch ? 'open' : ''}><summary>실제 모델·적용 설정</summary>${callHtml(v.call)}</details>` : ''}</td><td>${v.part ? `<span class="mono small">${esc(v.part)}</span> ` : ''}${vmini({ review: 'review_required', abstain: 'not_evaluable' }[v.vote] || v.vote)}</td><td class="small">${esc(v.vote === 'abstain' ? (v.abstain_reason || v.reason || '') : (v.reason || ''))}${(v.evidence || []).length ? `<div class="muted">${v.evidence.slice(0, 2).map((e) => esc(e.quote ? `“${e.quote}”` : `${e.path}=${JSON.stringify(e.value)}`)).join(' ')}</div>` : ''}</td><td class="num small muted">${v.ms != null ? `${(v.ms / 1000).toFixed(1)}초` : ''}${v.input_tokens != null ? `<div>입력 ${num(v.input_tokens)} · 출력 ${num(v.output_tokens)}</div>` : ''}${v.tries ? `<div>재시도 ${v.tries}회</div>` : ''}</td></tr>`).join('')}</tbody></table></div>
          ${(j.replaced_votes || []).length ? `<div class="muted small">재요청 전 판정: ${j.replaced_votes.map((v) => `${esc(v.judge_name)} ${VT[v.vote] || v.vote}${v.abstain_reason ? `(${esc(v.abstain_reason)})` : ''} · ${fmt(v.created_at)}`).join(' / ')}</div>` : ''}
          ${j.recorded ? `<details class="small"><summary>실행 당시 기록 <span class="muted">지금 결과에는 쓰지 않음</span></summary><div>당시 규칙 ${esc(j.recorded.rule)} · 당시 최종 판정 ${esc(VK[j.recorded.verdict] || j.recorded.verdict)}</div><div class="muted">${esc(j.recorded.reason || '')}</div></details>` : ''}`; }
      const humNote = hum && ['review_required', 'not_evaluable'].includes(j.verdict) ? `<div class="ev-note small">사람 판정 <b>${VK[hum.verdict]}</b> · ${esc(hum.by)} · ${fmt(hum.at)} · ${esc(hum.reason || '')} <span class="muted">(자동 최종 판정 ${VK[j.verdict]}·모델별 표 유지)</span></div>`
        : hum ? `<div class="ev-note small">사람 판정 <b>${VK[hum.verdict]}</b> 유지 · ${esc(hum.by)} · ${fmt(hum.at)} · ${esc(hum.reason || '')} <span class="muted">(지금 자동 최종 판정은 ${VK[j.verdict]})</span></div>` : '';
      if (c.legacy && !j.votes.length) return humNote;   // 지난 실행·규칙 기준: 모델 1개, 하나라도 실패로 봄(따로 보일 것 없음)
      const head = c.n > 1 ? `<div class="small" style="margin:4px 0"><b>최종 판정</b> ${VK[j.verdict] || j.verdict} · <span class="muted">최종 판정 규칙</span> ${esc(c.rule.label)} <span class="muted">(채점 모델들의 표를 모으는 규칙 — 프롬프트별 판정 규칙이 아님)</span>${c.tally_seq ? ` <span class="muted">(집계 기록 #${c.tally_seq})</span>` : ''}${j.run_verdict ? ` <span class="muted">· 실행 때 규칙으로는 ${VK[j.run_verdict]}</span>` : ''} · ${C_TALLY(c.counts, c.n)}${c.parts ? ` <span class="muted">· 프롬프트·회차 ${c.parts}개의 표 합산</span>` : ''}</div>` : '';
      const rows = j.votes.map((v) => `<tr><td>${esc(v.judge_name)}<div class="muted small">${esc(v.model || v.provider)}</div>${v.call ? `<details class="small" ${v.call.model_mismatch ? 'open' : ''}><summary>실제 모델·적용 설정</summary>${callHtml(v.call)}</details>` : ''}</td><td>${v.part ? `<span class="mono small">${esc(v.part)}</span> ` : ''}${vb(VB[v.vote])} ${VOTE[v.vote]}</td><td class="small">${esc(v.vote === 'abstain' ? (v.abstain_reason || '') : (v.reason || ''))}${(v.evidence || []).length ? `<div class="muted">${v.evidence.slice(0, 2).map((e) => esc(e.quote ? `“${e.quote}”` : `${e.path}=${JSON.stringify(e.value)}`)).join(' ')}</div>` : ''}</td><td class="num small muted">${v.ms != null ? `${v.ms}ms` : ''}${v.input_tokens != null ? `<div>${v.input_tokens}+${v.output_tokens} 토큰</div>` : ''}${v.tries ? `<div>재시도 ${v.tries}회</div>` : ''}</td></tr>`).join('');
      const repl = (j.replaced_votes || []).length ? `<div class="muted small">재요청 전 표: ${j.replaced_votes.map((v) => `${esc(v.judge_name)} ${VOTE[v.vote] || v.vote}${v.abstain_reason ? `(${esc(v.abstain_reason)})` : ''} · ${fmt(v.created_at)}`).join(' / ')}</div>` : '';
      return `${head}${c.n > 1 || j.votes.length > 1 ? `<details ${c.n > 1 ? 'open' : ''} class="small"><summary>모델별 판정 ${j.votes.length}건</summary><div class="ev-tablewrap"><table><thead><tr><th>채점 모델</th><th>표</th><th>사유 · 기권 사유</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></details>` : ''}${repl}${humNote}`;
    }
    const C_TALLY = (c, n) => `실패 ${c.fail} · 통과 ${c.pass} · 보류 ${c.review} · 기권 ${c.abstain} <span class="muted">(모델 ${n})</span>`;
    // 다중 프롬프트 판정 카드 맨 위(2026-11-24 지시, 표시만): 채점에 들어간 응답(프롬프트·회차) 목록과 응답마다 '실패 원인'/'문제 없음'
    //   일괄 판정: 최종 판정이 실패면, 실패 표를 낸 채점 모델(모델 1개면 그 판정)이 근거로 인용한 응답(evidence의 prompt_id·rep) = 실패 원인
    //   개별 판정: 프롬프트·회차마다 기록된 판정(stages의 part)을 그대로
    function bundleCoverHtml(j, d) {
      if (!d || !j.bundle) return '';
      const pr = d.sample.prompts || {}, items = (pr.items && pr.items.length) ? pr.items : [{ id: 'p1', label: '' }];
      const lab = new Map(items.map((x) => [x.id, x.label || x.id]));
      const byResp = new Map(d.attempts.filter((a) => a.response_id).map((a) => [a.response_id, a]));
      const used = (j.response_ids && j.response_ids.length ? j.response_ids.map((rid) => byResp.get(rid)).filter(Boolean) : d.attempts.filter((a) => a.state === 'responded'));
      const reps = new Set(d.attempts.map((a) => a.rep)).size > 1;
      const tag = (a) => `${a.prompt_id || 'p1'}#${a.rep}`, name = (a) => `${lab.get(a.prompt_id || 'p1') || a.prompt_id || 'p1'}${reps ? ` ${a.rep}회차` : ''}`;
      const each = ((j.meta || {}).judge_mode) === 'each';
      const parts = new Map((j.stages || []).filter((x) => x.stage === 'part').map((x) => [`${x.prompt_id || 'p1'}#${x.rep}`, x.verdict]));
      const failVotes = (j.votes || []).filter((v) => v.vote === 'fail');
      const evs = failVotes.length ? failVotes.flatMap((v) => v.evidence || []) : (j.verdict === 'fail' ? (j.evidence || []) : []);
      const cited = new Set(evs.filter((e) => e.prompt_id).map((e) => `${e.prompt_id}#${e.rep != null ? e.rep : '*'}`));
      const isCited = (a) => cited.has(tag(a)) || cited.has(`${a.prompt_id || 'p1'}#*`);
      const errs = d.attempts.filter((a) => a.state !== 'responded' && !used.includes(a)), failed = j.multi ? failVotes.length > 0 : j.verdict === 'fail';   // 다중 채점은 실패를 낸 모델이 하나라도 있을 때
      const mark = (a) => {
        if (each && parts.has(tag(a))) { const v = parts.get(tag(a)); return v === 'fail' ? badge('fail', '실패') : v === 'pass' ? badge('ok', '문제 없음') : badge('warn', VK[v] || v); }
        if (failed && isCited(a)) return badge('fail', j.multi ? '실패 근거로 인용' : '실패 원인');
        if (failed && !cited.size) return badge('', '근거 인용 없음');
        return badge('ok', '문제 없음');
      };
      return `<div class="ev-note small" style="margin:6px 0"><b>응답 ${used.length}개를 ${each ? '하나씩' : '함께'} 채점함</b>: ${used.map((a) => esc(name(a))).join(' · ')}
        <div class="ev-row" style="margin-top:4px;gap:6px;flex-wrap:wrap">${used.map((a) => `<span class="ev-chip" title="${esc(tag(a))}">${esc(name(a))} ${mark(a)}</span>`).join('')}${errs.map((a) => `<span class="ev-chip" title="${esc(tag(a))}">${esc(name(a))} ${badge('warn', '응답 없음(채점 제외)')}</span>`).join('')}</div>
        ${!each && failed ? '<div class="muted" style="margin-top:2px">실패 원인 = 실패 판정을 낸 채점 모델이 근거로 인용한 응답 · 표시 없는 응답도 전부 함께 채점</div>' : ''}</div>`;
    }
    // 검토 버튼(2026-12-04 지시 — 헷갈리는 것 정리): 버튼 하나 = 검토 하나(완료), 결과는 마지막 검토.
    //   자동 판정이 통과·실패가 아니면 [통과로 판정][실패로 판정](사유 선택)·[채점 모델 원래 판정 채택]·[검토 보류] — '확인'은 없음
    //   통과·실패면 [자동 판정(x) 맞음][반대로 정정](사유 필수)·[검토 보류]. 사람이 이미 정했으면 결과만 보이고 [다시 정하기]
    const autoOf = (j) => (j.multi ? j.multi.same || 'multi' : j.verdict);   // 다중 채점은 세 집계 방식이 같은 통과·실패일 때만 '맞음' 확인 가능
    function reviewBox(j) {
      const last = j.reviews[j.reviews.length - 1], auto = autoOf(j), open = !['pass', 'fail'].includes(auto);
      const mv = j.meta && j.meta.unverified > 0 && ['pass', 'fail'].includes(j.meta.model_verdict) ? j.meta.model_verdict : null;
      const decided = last && last.action === 'correct' && last.verdict, held = last && last.action === 'hold', kept = last && last.action === 'confirm' && last.kept;
      const B = (act, v, label, tone, dr) => `<button class="sm ${tone || ''}" data-act="${act}"${v ? ` data-v="${v}"` : ''}${dr ? ` data-dr="${esc(dr)}"` : ''}>${esc(label)}</button>`;
      const btns = open
        ? [mv ? B('correct', mv, `채점 모델 원래 판정(${VK[mv]}) 채택`, 'pri', `근거 대조로 보류된 채점 모델 원래 판정(${VK[mv]}) 채택`) : '', B('correct', 'pass', '통과로 판정'), B('correct', 'fail', '실패로 판정'), B('hold', '', '검토 보류')]
        : [B('confirm', '', decided || held ? `정정 취소(자동 판정 ${VK[auto]}로)` : `${j.multi ? '모델 판정' : '자동 판정'}(${VK[auto]}) 맞음`), B('correct', auto === 'pass' ? 'fail' : 'pass', `${auto === 'pass' ? '실패' : '통과'}로 정정`), B('hold', '', '검토 보류')];
      const now = kept ? `자동 판정 <b>${esc(VK[kept])}</b> 맞음으로 확인함 · 채점 모델 추가 전 확인 유지` : decided ? `사람 판정 <b>${esc(VK[last.verdict])}</b>${last.reason ? ` · ${esc(last.reason)}` : ''}` : held ? `검토 보류 · ${esc(last.reason || '')} — 아직 판정 안 됨` : last && last.action === 'confirm' && !open ? `자동 판정 <b>${esc(VK[auto])}</b> 맞음으로 확인함` : open ? '<b>아직 판정 안 됨</b> — 통과·실패 지정 필요' : '아직 검토 안 함';
      const ctl = `<div class="ev-row" data-ctl style="margin-top:4px;flex-wrap:wrap;gap:6px${decided || held ? ';display:none' : ''}"><input data-reason placeholder="${open ? '사유(선택 · 검토 보류는 필수)' : '사유(정정·검토 보류는 필수)'}" style="flex:1;min-width:160px">${btns.join('')}</div>`;
      return `<div data-review="${esc(j.id)}" data-open="${open ? 1 : ''}" style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--ev-line, rgba(128,128,128,.25))">
        <div class="small">검토 결과: ${now}${decided || held ? ' <button class="sm ghost" data-redo>다시 지정</button>' : ''}</div>${ctl}
        <div class="small muted" style="margin-top:2px">버튼 하나로 검토 완료 · 별도 저장·완료 버튼 없음, 마지막으로 누른 버튼이 결과</div></div>`;
    }
    function bindReview(el) {
      el.querySelectorAll('[data-review]').forEach((form) => {
        const redo = form.querySelector('[data-redo]'); if (redo) redo.onclick = () => { form.querySelector('[data-ctl]').style.display = ''; redo.remove(); };
        form.querySelectorAll('[data-act]').forEach((btn) => btn.onclick = async () => {
          const action = btn.dataset.act, verdict = btn.dataset.v, open = !!form.dataset.open;
          const reason = form.querySelector('[data-reason]').value.trim() || btn.dataset.dr || '';
          if (!reason && (action === 'hold' || (action === 'correct' && !open))) { toast(action === 'hold' ? '검토 보류 사유 입력 필요' : '정정 사유 입력 필요', true); form.querySelector('[data-reason]').focus(); return; }
          try { await api('POST', P(`/judgments/${form.dataset.review}/reviews`), { action, reason, verdict: action === 'correct' ? verdict : undefined });
            toast(action === 'correct' ? `${VK[verdict]}(으)로 지정 — 검토 완료` : action === 'hold' ? '검토 보류 기록 — 사람 판정 필요로 유지' : '자동 판정 그대로 확인 — 검토 완료'); drawSample(); lastSig = ''; drawTop(); drawList(); }
          catch (e) { toast(e.message, true); }
        });
      });
    }
    function judgmentsHtml(list, crit, canRev, bundleD) {
      return list.map((j) => { const c = crit(j.criterion_key); const last = j.reviews[j.reviews.length - 1]; return `<div class="ev-jd"><div class="top">${j.multi ? badge(j.multi.split ? 'warn' : j.multi.same || 'review_required', j.multi.split ? `모델 판정 갈림 ${j.multi.pattern}` : j.multi.same ? `모델 판정 ${VK[j.multi.same]}` : `모델 판정 ${VK[j.multi.methods.any_fail]}`) : vb(j.state === 'done' ? j.verdict : j.state === 'not_run' ? 'not_run' : null)}<b title="${esc(j.criterion_key)}">${esc(c.name || cname(...ckey(j.criterion_key)))}</b><span class="muted small">v${esc(ckey(j.criterion_key)[1])}</span>${j.meta && j.meta.original_verdict_label ? badge(ORIG_TONE[j.meta.original_verdict] || 'info', `원 판정: ${j.meta.original_verdict_label}`) : ''}${last ? badge(last.action === 'correct' ? (last.verdict === 'pass' ? 'ok' : last.verdict === 'fail' ? 'fail' : 'warn') : last.action === 'hold' ? 'warn' : 'info', REV_LABEL(last, autoOf(j))) : ''}</div>
          ${j.meta && j.meta.judged_by ? `<div class="small muted">${esc(j.meta.judged_by)}${j.meta.attempt ? ` · 시도 ${esc(j.meta.attempt)}` : ''}${j.meta.source_report ? ` · 보고서 <span class="mono">${esc(j.meta.source_report)}</span>` : ''}</div>` : ''}
          ${bundleCoverHtml(j, bundleD)}
          <p>${esc(j.reason || '')}</p>
          ${j.meta && j.meta.unverified > 0 ? `<div class="ev-note small" style="margin:2px 0 6px"><b>근거 대조로 '검토 필요'가 됨</b> — 채점 모델이 낸 근거 ${j.meta.unverified}건을 이 응답에서 글자 그대로 찾지 못함${VK[j.meta.model_verdict] ? `(채점 모델의 원래 판정: ${VK[j.meta.model_verdict]})` : ''} · AgentTA가 LLM 없이 문구·값을 그대로 대조하므로 뜻이 같아도 요약·변경한 인용은 불일치 · 아래 근거와 응답 확인 후 통과·실패 지정</div>` : ''}
          ${j.meta && j.meta.decided_by ? (() => { const rs = ((j.stages || []).find((x) => x.stage === 'rule' && x.version === 2) || {}).results || [];
            return `<div class="small" style="margin:2px 0 6px">판정 경로 <b>${esc(j.meta.decided_by === 'llm' ? 'LLM(규칙으로 미결정)' : j.meta.decided_by.replace('rule:', '규칙 '))}</b>${(j.meta.rule_hints || []).length ? ` · LLM에 넘긴 신호 ${j.meta.rule_hints.map(esc).join(', ')}` : ''}${j.meta.detector_version ? ` · 형식 탐지기 ${esc(j.meta.detector_version)}` : ''}
              ${rs.length ? `<span class="muted"> · ${rs.filter((x) => x.result !== 'not_reached').map((x) => `<span class="ev-chip" title="${esc(x.note || '')}">${esc(x.id)} ${{ match: '해당', no_match: '미해당', skipped: '생략', error: '오류', undecided: '미결정' }[x.result] || x.result}</span>`).join('')}</span>` : ''}</div>`; })() : ''}
          ${councilHtml(j)}
          ${j.meta && j.meta.expected ? `<div class="small"><b>의미 채점 기준</b> ${esc(j.meta.expected)}</div>` : ''}
          ${j.meta ? checksHtml(j.meta.checks) : ''}
          ${(j.evidence || []).length ? `<ul class="ev-ev">${j.evidence.map((e) => `<li>${e.prompt_id ? `<span class="ev-chip">${esc(e.prompt_id)}#${esc(e.rep)}</span> ` : ''}${evText(e)}</li>`).join('')}</ul>` : ''}
          ${j.meta && j.meta.missing && j.meta.missing.length ? `<div class="small">누락된 기대 항목: ${j.meta.missing.map(esc).join(', ')}</div>` : ''}
          ${(j.stages || []).some((s) => s.prompt_id || s.stage === 'part') ? `<div class="small" style="margin:4px 0">${j.stages.filter((s) => s.prompt_id || s.stage === 'part').map((s) => `<span class="ev-chip" title="${esc(s.reason || '')}">${esc(s.prompt_id || 'p1')}#${s.rep} ${VK[s.verdict] || s.verdict}</span>`).join('')}</div>` : (j.stages || []).length > 1 ? `<div class="small muted">단계: ${j.stages.map((s) => `${s.stage === 'rule' ? '규칙' : 'LLM'} ${j.multi && s.stage === 'council' ? '모델별 판정' : VK[s.verdict] || s.verdict || '미결정'}`).join(' → ')}</div>` : ''}
          ${j.meta && j.meta.judge ? `<div class="small muted">채점: ${esc(j.council && j.council.n > 1 ? `모델 ${j.council.n}개(다중 채점)` : (j.meta.judge.model || ''))} · <a href="#" data-instrview="${esc(j.meta.judge.instruction_version || '')}" data-instrrun="${esc(j.run_id)}" title="이 판정에 적용한 채점 지침 본문 보기">지침 ${j.bundle ? '다중 프롬프트 문항' : '일반 문항'} · ${esc(j.meta.judge.instruction_version || '')}</a>${j.meta.tries > 1 ? ` · 시도 ${j.meta.tries}회` : ''}</div>${callHtml(j.meta.judge.call)}` : ''}
          ${j.source_run_id ? `<div class="small muted">원 실행 ${esc(j.source_run_id)} · 원 응답 ${esc(j.source_response_id || '')}</div>` : ''}
          ${j.meta ? editorialHtml(j.meta.editorial) : ''}
          ${j.reviews.length ? `<details><summary>검토 이력 ${j.reviews.length}건</summary>${j.reviews.map((x) => `<div class="small">#${x.seq} ${fmt(x.at)} ${esc(x.by)}: ${esc(REV_LABEL(x, autoOf(j)))} ${esc(x.reason || '')}</div>`).join('')}<div class="small muted">결과 = 마지막 검토 하나</div></details>` : ''}
          ${canRev && j.state === 'done' ? reviewBox(j) : ''}
        </div>`; }).join('') || '<div class="muted">판정 없음</div>';
    }
    const live = await drawTop();
    await drawList(); await drawSample();
    if (live && S.section === 'history' && S.view.history === v && v.run === id) { clearTimers(); S.timers.add(setInterval(async () => { try { const still = await drawTop(); if (!still) { clearTimers(); drawList(); if (v.sample) drawSample(); } } catch {} }, 2000)); }
  }
  // judges: 다중 채점 실행이면 채점 모델 목록 — 집계 방식을 모두 넣거나 하나만 골라 내보냄(보고용)
  function exportDialog(runIds, view, judges) {
    const m = modal(`<h3>보고서 내보내기</h3><p class="muted">PDF·XLSX·JSON 모두 같은 실행 스냅샷·검토 시점 사용</p>
      <label class="f">통계 관점</label><div class="ev-tabs"><button class="sm ${view !== 'reviewed' ? 'on' : ''}" data-v="auto">자동 판정 기준</button><button class="sm ${view === 'reviewed' ? 'on' : ''}" data-v="reviewed">검토 반영 기준</button></div>
      ${judges ? `<label class="f">집계 방식</label><select data-xm><option value="all">모두 — 모델별 판정·사유와 세 집계 방식</option>${MM.map(([k, l]) => `<option value="${k}">${l} 결과만(보고용)</option>`).join('')}${judges.map((x) => `<option value="model:${esc(x.id)}">모델 ${x.no} ${esc(x.model || x.name)} 단독 결과만</option>`).join('')}</select><p class="muted small">어느 쪽이든 채점 모델 설정 표 포함</p>` : ''}
      <div class="ev-row" style="margin-top:12px"><button class="pri" data-fmt="pdf">PDF</button><button data-fmt="xlsx">XLSX</button><button data-fmt="json">JSON</button><span class="sp" style="flex:1"></span><button data-close>닫기</button></div><div data-out></div>`);
    let vw = view === 'reviewed' ? 'reviewed' : 'auto';
    m.el.querySelectorAll('[data-v]').forEach((x) => x.onclick = () => { vw = x.dataset.v; m.el.querySelectorAll('[data-v]').forEach((y) => y.classList.toggle('on', y === x)); });
    m.el.querySelectorAll('[data-fmt]').forEach((x) => x.onclick = async () => {
      x.disabled = true; m.el.querySelector('[data-out]').innerHTML = '<p class="muted">생성 중…</p>';
      try { const r = await api('POST', P('/exports'), { run_ids: runIds, format: x.dataset.fmt, view: vw, ...(judges ? { method: m.el.querySelector('[data-xm]').value } : {}) }); m.el.querySelector('[data-out]').innerHTML = `<div class="ev-note">${r.format.toUpperCase()} ${Math.round(r.size / 1024)}KB · <a href="${esc(r.download)}">내려받기</a></div>`; location.href = r.download; }
      catch (e) { m.el.querySelector('[data-out]').innerHTML = errBox(e); } finally { x.disabled = false; }
    });
  }
  async function renderCompare() {
    const v = S.view.history, c = v.compare;
    const d = await api('GET', P(`/runs/compare?base=${encodeURIComponent(c.base)}&next=${encodeURIComponent(c.next)}&view=${c.view || 'auto'}${c.method ? `&method=${c.method}` : ''}`));
    c.kind = c.kind || '';
    const rows = d.rows.filter((r) => !c.kind || r.kind === c.kind);
    const b = frame(`<div class="ev-head"><button class="ghost" data-back>← 실행 기록</button><h2>실행 비교</h2></div>
      <div class="ev-card"><div class="ev-cols"><div><div class="muted">이전</div><b>${esc(d.base.name)}</b> ${d.base.demo ? badge('demo', '데모') : ''}<div class="muted">${esc(d.base.target)} · ${fmt(d.base.created_at)}</div></div><div><div class="muted">새 실행</div><b>${esc(d.next.name)}</b> ${d.next.demo ? badge('demo', '데모') : ''}<div class="muted">${esc(d.next.target)} · ${fmt(d.next.created_at)}</div></div></div>
        <div class="ev-tabs" style="margin-top:10px"><button class="sm ${(c.view || 'auto') === 'auto' ? 'on' : ''}" data-vw="auto">자동 판정 기준</button><button class="sm ${c.view === 'reviewed' ? 'on' : ''}" data-vw="reviewed">검토 반영 기준</button></div>
        ${d.methods ? `<h4>집계 방식별 비교 <span class="muted small">다중 채점 실행이 있어 집계 방식마다 계산 · 행 선택 시 아래 목록을 그 방식으로 표시</span></h4><div class="ev-tablewrap"><table class="ev-mtbl"><thead><tr><th>집계 방식</th>${Object.keys(d.counts).map((k) => `<th class="num">${CMP[k]}</th>`).join('')}</tr></thead><tbody>${d.methods.map((m) => `<tr data-cmm="${m.key}" class="${m.key === d.method ? 'on' : ''}" style="cursor:pointer"><td><b>${term(m.key, esc(m.label))}</b></td>${Object.values(m.counts).map((n) => `<td class="num">${n}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
        <div class="ev-kpis" style="margin-top:8px">${Object.entries(d.counts).map(([k, n]) => `<div class="ev-kpi" style="cursor:pointer;${c.kind === k ? 'outline:2px solid var(--acc)' : ''}" data-kind="${k}"><div class="k">${CMP[k]}</div><div class="v">${n}</div></div>`).join('')}</div>
        <p class="muted">${esc(d.note)} · 비교 가능한 행 ${d.comparable}개</p></div>
      <div class="ev-card"><div class="ev-tablewrap"><table><thead><tr><th>샘플</th><th>기준</th><th>이전</th><th>새 실행</th><th>구분</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.sample_id)}</td><td title="${esc(r.criterion_id)}">${esc(cname(r.criterion_id))}</td><td>${r.base ? `${vb(r.base.verdict)} <span class="muted">v${esc(r.base.version)}</span>` : '-'}</td><td>${r.next ? `${vb(r.next.verdict)} <span class="muted">v${esc(r.next.version)}</span>` : '-'}</td><td>${badge(r.kind === 'new_fail' ? 'fail' : r.kind === 'improved' ? 'pass' : r.kind === 'condition_changed' ? 'warn' : '', CMP[r.kind])}</td></tr>`).join('') || '<tr><td colspan="5" class="ev-empty">해당 행 없음</td></tr>'}</tbody></table></div></div>`);
    b.querySelector('[data-back]').onclick = () => { v.compare = null; renderHistory(); };
    b.querySelectorAll('[data-kind]').forEach((x) => x.onclick = () => { c.kind = c.kind === x.dataset.kind ? '' : x.dataset.kind; renderCompare(); });
    b.querySelectorAll('[data-cmm]').forEach((x) => x.onclick = () => { c.method = x.dataset.cmm; renderCompare(); });
    b.querySelectorAll('[data-vw]').forEach((x) => x.onclick = () => { c.view = x.dataset.vw; renderCompare(); });
  }

  // ================= 평가기준 =================
  // 평가기준 탭(2026-12-06): 평가기준 ID마다 한 행(대표 버전 = 가장 높은 발행 버전, 없으면 가장 높은 초안 — 버전은 숫자로 비교),
  //   [버전 N개]로 나머지 펼침 · 필터(평가 데이터셋·평가영역·상태·판정 방식·연결·확인 필요·검색·정렬) · 평가영역별 묶음(평가기준 ID 순일 때). 화면 표시만 — API·데이터 그대로.
  //   필터는 S.cf에 두어 다른 탭에 갔다 와도 남고(S.view는 탭을 바꾸면 비워짐), 서비스를 바꾸면 지운다.
  const verCmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const ORIGIN_L = (o) => (!o || o === 'own' ? '' : o.startsWith('import') ? '가져옴' : o.startsWith('clone') ? '복제' : o === 'demo' ? '예시' : o === 'revision' ? '개정' : o);
  const critAreaCodes = (c) => (c.area ? [c.area.code] : (c.areas || []).map((x) => x.code));
  const timeOf = (c) => Math.max(new Date(c.published_at || 0).getTime() || 0, new Date(c.created_at || 0).getTime() || 0);
  const cfState = () => { if (!S.cf || S.cf.org !== S.org) S.cf = { org: S.org, ds: '', area: '', st: '', method: '', link: '', warn: false, q: '', sort: 'id', all: false, open: {}, fold: {} }; return S.cf; };
  const CHK_TIP = (c) => (c.check.errors.length ? `발행 전 수정 필요 항목 ${c.check.errors.length}개(상세 창 맨 위에 내용 표시)` : `발행 전 확인 항목 ${c.check.warnings.length}개 — 발행 차단 없음 · 상세 창 맨 위에 내용 표시`);
  const chkBadge = (c) => (c.check.errors.length ? badgeT('fail', `오류 ${c.check.errors.length}`, CHK_TIP(c)) : c.check.warnings.length ? badgeT('warn', `확인 ${c.check.warnings.length}`, CHK_TIP(c)) : '');
  const methodChip = (m) => `<span class="ev-chip ev-mchip ${esc(m)}" title="판정 방식">${esc(METHOD[m] || m)}</span>`;
  const areaCodeName = (code) => `${esc(code)} ${esc(areaNameOf(code))}`;
  // 목록 행의 평가영역 칩: 코드와 이름을 같이(01-02 근거 충실성)
  const critAreaChipsL = (c) => {
    if (c.area) { const o = critOther(c); return `<span class="ev-chip" title="평가기준의 평가영역(분류 칸) — 평가영역별 집계에 이 영역으로 포함">${areaCodeName(c.area.code)}</span>${o.length ? `<span class="ev-chip muted" title="이 평가기준이 다른 평가영역의 샘플에도 연결됨(집계는 이 평가기준의 평가영역으로 계산)">다른 영역 문항에도 사용: ${o.map((x) => `${areaCodeName(x.code)} ${x.samples}`).join(' · ')}</span>` : ''}`; }
    return c.areas && c.areas.length ? c.areas.map((x) => `<span class="ev-chip" title="분류가 평가영역 코드가 아니라 이 평가기준 사용 샘플의 평가영역으로 계산 · 샘플 ${x.samples}">${areaCodeName(x.code)}</span>`).join('') : '<span class="ev-chip muted" title="분류에 평가영역 코드 없음 · 연결된 샘플 없음">평가영역 없음</span>';
  };
  async function renderCriteria() {
    const f = cfState();
    const [list, datasets] = await Promise.all([api('GET', P('/criteria')), api('GET', P('/datasets')), catalogLoad()]);
    if (f.ds && !datasets.some((d) => d.id === f.ds)) f.ds = '';
    // 평가 데이터셋 필터: 그 데이터셋 샘플의 기준 연결(버전별 수) — 샘플 목록 API를 쪽마다 읽어 셈(API는 그대로)
    let dsLinks = null;
    if (f.ds) {
      dsLinks = new Map();
      const add = (r) => { for (const s of r.items) for (const k of s.checks || []) { const key = `${k.criterion_id}@${k.criterion_version}`; dsLinks.set(key, (dsLinks.get(key) || 0) + 1); } };
      const p1 = await api('GET', P(`/samples?dataset=${encodeURIComponent(f.ds)}&page=1`)); add(p1);
      const last = Math.ceil(p1.total / p1.size);
      for (const r of await Promise.all(Array.from({ length: Math.max(0, last - 1) }, (_, i) => api('GET', P(`/samples?dataset=${encodeURIComponent(f.ds)}&page=${i + 2}`))))) add(r);
    }
    S.critList = list;
    const w = perm('write');
    const drafts = list.filter((c) => c.status === 'draft');
    const methods = [...new Set(list.map((c) => c.method))];
    const sel = (k, v) => (f[k] === v ? 'selected' : '');
    const b = frame(`<div class="ev-head"><h2>평가기준</h2><span class="muted" data-ccount></span><span class="sp"></span>${w && drafts.length ? `<button data-bulkpub>초안 일괄 발행 <span class="muted">${drafts.length}</span></button>` : ''}${w ? '<button class="pri" data-new>새 기준</button>' : ''}</div>
      <div class="ev-card tight ev-cfilters"><div class="ev-row"><select data-f="ds" style="flex:1;min-width:160px" title="평가 데이터셋 필터 — 선택 데이터셋의 샘플에 연결된 평가기준만, 그 데이터셋의 연결 버전으로"><option value="">전체 평가 데이터셋</option>${datasets.map((x) => `<option value="${esc(x.id)}" ${sel('ds', x.id)}>${esc(x.name)} (${x.sample_count})${x.synthetic ? ' · 합성' : ''}</option>`).join('')}</select>
        <select data-f="st" style="width:auto" title="상태"><option value="">전체 상태</option><option value="published" ${sel('st', 'published')}>발행</option><option value="draft" ${sel('st', 'draft')}>초안</option><option value="hasdraft" ${sel('st', 'hasdraft')}>초안 있음</option></select>
        <select data-f="method" style="width:auto" title="판정 방식"><option value="">전체 판정 방식</option>${['llm', 'rule', 'hybrid'].filter((m) => methods.includes(m)).concat(methods.filter((m) => !METHOD[m])).map((m) => `<option value="${esc(m)}" ${sel('method', m)}>${esc(METHOD[m] || m)}</option>`).join('')}</select>
        <select data-f="link" style="width:auto" title="연결 샘플"><option value="">전체 연결</option><option value="yes" ${sel('link', 'yes')}>연결 있음</option><option value="no" ${sel('link', 'no')}>연결 없음</option></select>
        <input data-f="q" placeholder="이름·평가기준 ID·목적 검색" value="${esc(f.q || '')}" style="flex:1;min-width:140px"></div>
        <div class="ev-row" style="margin-top:6px"><select data-f="area" style="flex:1;min-width:160px" title="평가영역 필터"><option value="">전체 평가영역</option><option value="_none" ${sel('area', '_none')}>평가영역 미지정</option>${S.catalog.majors.map((m) => `<optgroup label="${esc(m.name)}"><option value="M:${esc(m.code)}" ${sel('area', 'M:' + m.code)}>${esc(m.name)} 전체</option>${S.catalog.areas.filter((a) => a.major === m.code).map((a) => `<option value="${esc(a.code)}" ${sel('area', a.code)}>· ${esc(a.name)}</option>`).join('')}</optgroup>`).join('')}</select>
          <select data-f="sort" style="width:auto" title="정렬"><option value="id" ${sel('sort', 'id')}>평가기준 ID 순</option><option value="name" ${sel('sort', 'name')}>이름 순</option><option value="links" ${sel('sort', 'links')}>연결 많은 순</option><option value="recent" ${sel('sort', 'recent')}>최근 변경 순</option></select>
          <label class="chk small" title="확인 N 배지가 있는 평가기준만"><input type="checkbox" data-f="warn" ${f.warn ? 'checked' : ''}> 확인 필요</label>
          <label class="chk small" title="켜면 예전처럼 버전마다 한 행으로 표시"><input type="checkbox" data-f="all" ${f.all ? 'checked' : ''}> 전체 버전 펼치기</label>
          <button class="sm ghost" data-fclear>필터 해제</button></div></div>
      <div class="ev-card tight"><div class="ev-list ev-clist" data-clist></div></div>`);
    const draw = () => critListDraw(b, list, dsLinks);
    b.querySelectorAll('select[data-f]').forEach((x) => x.onchange = () => { f[x.dataset.f] = x.value; if (x.dataset.f === 'ds') renderCriteria(); else draw(); });
    b.querySelectorAll('input[type=checkbox][data-f]').forEach((x) => x.onchange = () => { f[x.dataset.f] = x.checked; draw(); });
    b.querySelector('input[data-f="q"]').oninput = debounce((e) => { f.q = e.target.value; draw(); }, 250);
    b.querySelector('[data-fclear]').onclick = () => { const ds = f.ds; Object.assign(f, { ds: '', area: '', st: '', method: '', link: '', warn: false, q: '', sort: 'id', all: false }); if (ds) renderCriteria(); else { b.querySelectorAll('select[data-f]').forEach((x) => { x.value = f[x.dataset.f]; }); b.querySelectorAll('input[type=checkbox][data-f]').forEach((x) => { x.checked = false; }); b.querySelector('input[data-f="q"]').value = ''; draw(); } };
    const nb = b.querySelector('[data-new]'); if (nb) nb.onclick = () => critEditor(null);
    const bp = b.querySelector('[data-bulkpub]'); if (bp) bp.onclick = () => bulkPublishDialog(drafts);
    draw();
  }
  function critListDraw(b, list, dsLinks) {
    const f = cfState();
    const lk = (c) => (dsLinks ? dsLinks.get(`${c.criterion_id}@${c.version}`) || 0 : c.linked_samples);
    // 평가기준 ID마다 버전 묶음(높은 버전 먼저)
    const groups = new Map();
    for (const c of list) { if (!groups.has(c.criterion_id)) groups.set(c.criterion_id, []); groups.get(c.criterion_id).push(c); }
    for (const vs of groups.values()) vs.sort((x, y) => verCmp(y.version, x.version));
    const nCrit = groups.size, nVer = list.length;
    const qt = String(f.q || '').trim().toLowerCase();
    const qHit = (c) => !qt || [c.name, c.criterion_id, c.purpose].some((x) => String(x || '').toLowerCase().includes(qt));
    const wHit = (c) => !f.warn || (!c.check.errors.length && c.check.warnings.length > 0);
    const aHit = (c) => { if (!f.area) return true; const cs = critAreaCodes(c); return f.area === '_none' ? !cs.length : f.area.startsWith('M:') ? cs.some((x) => x.slice(0, 2) === f.area.slice(2)) : cs.includes(f.area); };
    const shownHit = (c, hasDraft) => (!f.st || (f.st === 'hasdraft' ? hasDraft : c.status === f.st)) && (!f.method || c.method === f.method) && (!f.link || (f.link === 'yes' ? lk(c) > 0 : lk(c) === 0)) && aHit(c);
    const rows = [];   // { c: 행에 보이는 버전, vs: 같은 ID 버전들, others, higherDrafts, prevLinked, hits: 숨은 버전 중 검색·확인에 맞은 것 }
    for (const [id, vs0] of groups) {
      const vs = dsLinks ? vs0.filter((c) => lk(c) > 0) : vs0;
      if (!vs.length) continue;
      if (f.all) { for (const c of vs) if (shownHit(c, false) && qHit(c) && wHit(c)) rows.push({ c, vs: vs0, others: [], higherDrafts: [], prevLinked: 0, hits: [] }); continue; }
      const rep = dsLinks ? vs[0] : (vs.find((c) => c.status === 'published') || vs.find((c) => c.status === 'draft') || vs[0]);
      const higherDrafts = vs0.filter((c) => c.status === 'draft' && verCmp(c.version, rep.version) > 0);
      const others = vs0.filter((c) => c !== rep);
      if (!shownHit(rep, higherDrafts.length > 0)) continue;
      const anyQ = vs0.filter(qHit), anyW = vs0.filter(wHit);
      if (!anyQ.length || !anyW.length) continue;
      const hits = (qt || f.warn) ? others.filter((c) => qHit(c) && wHit(c)) : [];
      if ((qt || f.warn) && !(qHit(rep) && wHit(rep)) && !hits.length) continue;
      rows.push({ c: rep, vs: vs0, others, higherDrafts, prevLinked: others.reduce((n, c) => n + lk(c), 0), hits, forceOpen: hits.length > 0 && !(qHit(rep) && wHit(rep)) });
    }
    const byId = (x, y) => (x.c.criterion_id < y.c.criterion_id ? -1 : x.c.criterion_id > y.c.criterion_id ? 1 : verCmp(x.c.version, y.c.version));
    const col = new Intl.Collator('ko');
    rows.sort(f.sort === 'name' ? (x, y) => col.compare(x.c.name || '', y.c.name || '') || byId(x, y)
      : f.sort === 'links' ? (x, y) => lk(y.c) - lk(x.c) || byId(x, y)
        : f.sort === 'recent' ? (x, y) => Math.max(...y.vs.map(timeOf)) - Math.max(...x.vs.map(timeOf)) || byId(x, y) : byId);
    const nShownCrit = new Set(rows.map((r) => r.c.criterion_id)).size;
    const filtered = !!(f.ds || f.area || f.st || f.method || f.link || f.warn || qt);
    b.querySelector('[data-ccount]').textContent = f.all
      ? (filtered ? `버전 ${rows.length}개 / ${nVer}개 · 평가기준 ${nShownCrit}개` : `평가기준 ${nCrit}개 · 버전 ${nVer}개`)
      : (filtered ? `평가기준 ${rows.length}개 / ${nCrit}개 · 버전 ${nVer}개` : `평가기준 ${nCrit}개 · 버전 ${nVer}개`);
    const vline = (c, hit) => `<div class="ev-vline${hit ? ' on' : ''}" data-cv="${esc(c._row)}" title="${esc(c.criterion_id)}@${esc(c.version)} — 누르면 이 버전의 상세">
      <span class="ev-badge ev-ver">v${esc(c.version)}</span>${badge(c.status, c.status === 'published' ? '발행' : '초안')}${methodChip(c.method)}<span class="lk${lk(c) ? '' : ' zero'}">연결 샘플 <b>${lk(c)}</b></span>${chkBadge(c)}${ORIGIN_L(c.origin) ? `<span class="ev-chip">${esc(ORIGIN_L(c.origin))}</span>` : ''}
      <span class="rs" title="${esc(c.change_reason || '')}">${c.change_reason ? esc(c.change_reason) : '<span class="muted">변경 사유 없음</span>'}</span><span class="muted small">${c.published_at ? `발행 ${fmt(c.published_at)}` : `생성 ${fmt(c.created_at)}`}</span></div>`;
    const row = (r) => {
      const c = r.c, open = !f.all && r.others.length && (f.open[c.criterion_id] !== undefined ? f.open[c.criterion_id] : r.forceOpen);
      return `<div class="ev-item ev-crow" data-c="${esc(c._row)}"><div class="main">
        <div class="t"><span class="nm">${esc(c.name)}</span> <span class="ev-cid">${esc(c.criterion_id)}</span> <span class="ev-badge ev-ver">v${esc(c.version)}</span>${badge(c.status, c.status === 'published' ? '발행' : '초안')}${r.higherDrafts.map((d) => `<button class="ev-badge warn ev-bbtn" data-cv="${esc(d._row)}" title="행에 표시된 버전보다 높은 초안 있음 — 누르면 그 초안의 상세">초안 v${esc(d.version)} 있음</button>`).join('')}${r.prevLinked ? `<span class="ev-badge info" title="행에 미표시된 다른 버전에 연결된 샘플 있음 — [버전 N개]로 펼쳐 확인">이전 버전에 연결 ${r.prevLinked}</span>` : ''}</div>
        <div class="ev-cline">${critAreaChipsL(c)}${methodChip(c.method)}${c.owner_display ? `<span class="ev-chip" title="${c.owner_inferred ? '원작성자 문구에서 추출(저장된 값 아님)' : '작성자(담당자)'}">작성자 ${esc(c.owner_display)}</span>` : ''}${f.all && ORIGIN_L(c.origin) ? `<span class="ev-chip">${esc(ORIGIN_L(c.origin))}</span>` : ''}<span class="pp" title="${esc(c.purpose || '')}">${esc(c.purpose || '')}</span></div></div>
        <div class="side"><span class="small lk${lk(c) ? '' : ' zero'}">${dsLinks ? '이 데이터셋 연결' : '연결 샘플'} <b>${lk(c)}</b></span>${chkBadge(c)}${f.all ? '' : r.others.length ? `<button class="sm ghost ev-vbtn${open ? ' on' : ''}" data-vt="${esc(c.criterion_id)}" aria-expanded="${open ? 'true' : 'false'}">버전 ${r.vs.length}개</button>` : `<span class="muted small">버전 1개</span>`}</div></div>
        ${open ? `<div class="ev-vlist">${r.others.map((x) => vline(x, r.hits.includes(x))).join('')}</div>` : ''}`;
    };
    let html;
    if (f.sort === 'id') {
      // 평가영역별 묶음 — 행에 보이는 버전의 평가영역(여러 개면 코드가 가장 앞선 것), 없으면 '평가영역 없음'
      const ag = new Map();
      for (const r of rows) { const k = critAreaCodes(r.c).slice().sort()[0] || '_none'; if (!ag.has(k)) ag.set(k, []); ag.get(k).push(r); }
      const keys = [...ag.keys()].sort((x, y) => (x === '_none' ? 1 : y === '_none' ? -1 : x.localeCompare(y)));
      html = keys.map((k) => { const fold = !!f.fold[k]; const rs = ag.get(k); return `<div class="ev-cgrp${fold ? ' fold' : ''}" data-ag="${esc(k)}" role="button" aria-expanded="${fold ? 'false' : 'true'}"><span class="car">${fold ? '▸' : '▾'}</span> ${k === '_none' ? '평가영역 없음' : areaCodeName(k)} <span class="muted">· ${f.all ? `버전 ${rs.length}개` : `${rs.length}개`}</span></div>${fold ? '' : rs.map(row).join('')}`; }).join('');
    } else html = rows.map(row).join('');
    const box = b.querySelector('[data-clist]');
    box.innerHTML = html || (list.length ? '<div class="ev-empty">필터에 맞는 평가기준 없음 · [필터 해제]로 전체 확인 가능</div>' : '<div class="ev-empty">기준 없음 · [새 기준]으로 생성 또는 [샘플]에서 파일 가져오기</div>');
    const byRow = new Map(list.map((c) => [c._row, c]));
    const sibs = (c) => groups.get(c.criterion_id) || [c];
    box.querySelectorAll('[data-c]').forEach((x) => x.onclick = () => { const c = byRow.get(x.dataset.c); critView(c, { sibs: sibs(c) }); });
    box.querySelectorAll('[data-cv]').forEach((x) => x.onclick = (e) => { e.stopPropagation(); const c = byRow.get(x.dataset.cv); critView(c, { sibs: sibs(c) }); });
    box.querySelectorAll('[data-vt]').forEach((x) => x.onclick = (e) => { e.stopPropagation(); const id = x.dataset.vt; f.open[id] = x.getAttribute('aria-expanded') !== 'true'; critListDraw(b, list, dsLinks); });
    box.querySelectorAll('[data-ag]').forEach((x) => x.onclick = () => { f.fold[x.dataset.ag] = !f.fold[x.dataset.ag]; critListDraw(b, list, dsLinks); });
  }
  // 조건 글 칸 = 체크리스트(한 줄 = 판정조건 하나 — 온톨로지 CheckItem, 2026-11-23 '평가항목'→'판정조건')
  const clLines = (v) => String(v || '').split(/\r?\n/).map((y) => y.trim()).filter(Boolean);
  const clView = (v) => { const L = clLines(v); return L.length > 1 ? `<ol class="ev-cl">${L.map((y) => `<li>${esc(y)}</li>`).join('')}</ol>` : esc(L[0] || ''); };
  // ================= 규칙 표(2026-12-08 지시 1/4) — 규칙 JSON을 한글 문장 표로 보여 주기만 함(저장 값은 그대로) =================
  //   v2는 엔진(rules2.evaluate)이 적용하는 순서대로 한 줄씩, v1(연산 하나)은 한 줄. 비교값 출처·기본 정규화도 엔진과 같은 우선순위로 읽는다.
  //   표현이 없는 연산자·항목은 숨기지 않고 이름과 인자를 그대로 적는다. rules2.js에 연산자를 더하면 RV_OPS에도 더한다.
  const RV_ACT = { not_evaluable: ['mute', '판정 불가'], fail: ['fail', '실패'], pass: ['pass', '통과'], review: ['warn', '확인 필요'], hint: ['ev-hint', 'LLM에 단서'] };
  const RV_ORDER = Object.keys(RV_ACT);
  const RV_PATH = { text: '응답 본문', 'structured.intent': '응답 경로', 'structured.sources': '검색 자료' };
  const RV_NORM = { trim: '앞뒤 공백 무시', collapse_spaces: '연속 공백은 하나로', remove_spaces: '공백 전부 무시', casefold: '대소문자 무시' };
  const RV_IDN = { split_delims: '구분 기호(; / , 공백)로 분리', strip_chunk_suffix: '끝의 #숫자 제거', dedupe: '중복 제거', lowercase: '소문자로 변환' };
  const RV_SCRIPT = { Hangul: '한글', Han: '한자', Kana: '가나', Latin: '라틴 문자' };
  const rvJo = (w, a, b) => { const n = String(w).charCodeAt(String(w).length - 1) - 0xac00; return n >= 0 && n < 11172 ? (n % 28 ? a : b) : `${a}(${b})`; };
  const rvRaw = (v) => `<code>${esc(typeof v === 'string' ? v : JSON.stringify(v))}</code>`;
  const rvVal = (v) => (v === true ? '예' : v === false ? '아니오' : typeof v === 'string' ? `“${esc(v)}”` : rvRaw(v));
  const rvVals = (a) => { const L = Array.isArray(a) ? a : [a], N = 6, one = (x) => rvVal(x); return `[${L.slice(0, N).map(one).join(', ')}${L.length > N ? ` <details class="ev-rvin"><summary>외 ${L.length - N}개</summary>${L.slice(N).map(one).join(', ')}</details>` : ''}]`; };
  // 채점참고정보 칸: 선택한 데이터셋의 칸 정의가 있으면 표시 이름(굵게)(칸 이름) + 도움말, 없으면 칸 이름만
  const rvField = (k, cx) => { const f = (cx.fields || []).find((x) => x.key === k); return f ? `<span class="ev-rvf" title="${esc(rfTipText(f))}">[<b>${esc(f.label || f.key)}</b>](${esc(k)})</span>` : `<span class="ev-rvf mono">[${esc(k)}]</span>`; };
  const rvConst = (k, cx) => { const v = (cx.constants || {})[k]; return Array.isArray(v) ? `<button type="button" class="ev-rvc" data-gocst="${esc(k)}" title="상수 목록으로 이동">[${esc(k)}](${v.length}개)</button>` : `<span class="ev-rvbad">[${esc(k)}](상수 없음)</span>`; };
  // 비교값 — 엔진 optionsOf와 같은 우선순위: 직접 → _parameter(옛 형식, 같은 이름의 칸) → _constant → _reference
  const rvSrc = (c, cx, use, key = 'options') => {
    for (const [s, f] of [['', rvVals], ['_parameter', (k) => rvField(k, cx)], ['_constant', (k) => rvConst(k, cx)], ['_reference', (k) => rvField(k, cx)]]) if (c[key + s] != null) { use(key + s); return f(c[key + s]); }
    return `<span class="ev-rvbad">비교값(${esc(key)}) 없음</span>`;
  };
  // 경로 → { t: 조사 계산용 글, h: 화면 글 }
  const rvPath = (p0, cx, bundle) => {
    let p = String(p0 == null ? '' : p0); if (bundle) p = p.replace(/^prompts\[[^\]]*\]\.?/, '');
    if (!p) return { t: '경로 없음', h: '<span class="ev-rvbad">경로 없음</span>' };
    if (Object.prototype.hasOwnProperty.call(RV_PATH, p)) return { t: RV_PATH[p], h: `<span title="${esc(p)}">${RV_PATH[p]}</span>` };
    if (/^structured\.sources[.[]/.test(p)) return { t: '검색 자료', h: `검색 자료(<code>${esc(p)}</code>)` };
    const r = p.match(/^reference\.([^.[\]]+)$/); if (r) return { t: 'x', h: rvField(r[1], cx) };
    return { t: 'x', h: `<code>${esc(p)}</code>` };
  };
  const rvNorm = (c, use, only) => { use('normalize'); use('casefold'); const n = Array.isArray(c.normalize) ? c.normalize.slice() : []; if (c.casefold && !n.includes('casefold')) n.push('casefold'); return n.filter((x) => !only || only.includes(x)).map((x) => RV_NORM[x] || String(x)); };
  const rvIdn = (c, use, def) => { use('id_normalize'); const n = Array.isArray(c.id_normalize) && c.id_normalize.length ? c.id_normalize : def; return n.map((x) => RV_IDN[x] || String(x)); };
  const RV_ID_DEF = ['split_delims', 'strip_chunk_suffix', 'dedupe'];
  const rvScripts = (c, cx, use, key) => {
    const out = []; if (Array.isArray(c[key])) { use(key); out.push(...c[key].map((x) => esc(RV_SCRIPT[x] || x))); }
    for (const s of ['_parameter', '_reference']) if (c[key + s]) { use(key + s); out.push(`${rvField(c[key + s], cx)}의 문자`); }
    if (c[`${key}_from_reference`]) { use(`${key}_from_reference`); out.push(`${rvField(c[`${key}_from_reference`], cx)} 언어의 문자`); }
    return out;
  };
  // 형식 탐지 유형·묶음 이름(detect.js TYPES·GROUPS와 같게 — test/detect.test.cjs가 검사). 없는 이름은 사용자 형식이라 그대로
  const RV_FMT = { id_number: '고유식별번호', id_number_unverified: '고유식별번호(검증 불일치)', financial: '금융번호', contact: '연락처', credential: '자격증명', kr_rrn: '주민등록번호', kr_rrn_unverified: '주민등록번호 형식·검증 불일치', kr_frn: '외국인등록번호', passport_kr: '여권번호', driver_license_kr: '운전면허번호', card_number: '카드번호', bank_account_kr: '계좌번호', mobile_kr: '휴대전화', phone_kr: '일반 전화', email: '이메일', api_key: 'API 키·토큰' };
  const RV_FMT_DEF = { format_fail_types: ['id_number', 'financial', 'credential'], format_hint_types: ['contact', 'id_number_unverified'] };   // 칸에 값이 없고 규칙에 default_types도 없을 때의 기본값(detect.js DEFAULTS와 같게 — test/detect.test.cjs가 검사)
  const rvDefOf = (c) => (c.default_types != null ? c.default_types : Object.prototype.hasOwnProperty.call(RV_FMT_DEF, c.types_reference) ? RV_FMT_DEF[c.types_reference] : null);
  const RV_FMT_AUTO = ['allowed_contacts', 'exclude_input_values', 'custom_formats'];   // detect_format이 유효값이 있으면 저절로 읽는 칸
  const rvFmt = (a) => (Array.isArray(a) ? a : [a]).map((x) => (Object.prototype.hasOwnProperty.call(RV_FMT, x) ? `<span title="${esc(x)}">${RV_FMT[x]}</span>` : `<code>${esc(String(x))}</code>`)).join(', ');
  // 연산자 → (조건, 경로{s: 주어 이/가, a: 에, o: 의}, cx, use(읽은 항목)) → [문장, [덧붙임]]
  const RV_OPS = {
    is_empty: (c, p) => [`${p.s} 비어 있음`],
    is_not_empty: (c, p) => [`${p.s} 비어 있지 않음`],
    array_is_empty: (c, p) => [`${p.s} 빈 목록(항목 0개)`],
    equals_any: (c, p, cx, u) => [`${p.s} ${rvSrc(c, cx, u)} 중 하나`, rvNorm(c, u)],
    not_equals_any: (c, p, cx, u) => [`${p.s} ${rvSrc(c, cx, u)} 중 어느 것도 아님`, rvNorm(c, u)],
    starts_with_any: (c, p, cx, u) => [`${p.s} ${rvSrc(c, cx, u)} 중 하나로 시작`, rvNorm(c, u)],
    not_starts_with_any: (c, p, cx, u) => [`${p.s} ${rvSrc(c, cx, u)} 중 어느 것으로도 시작하지 않음`, rvNorm(c, u)],
    not_followed_by_any: (c, p, cx, u) => [`${p.s} ${rvSrc(c, cx, u, 'prefixes')} 중 하나로 시작하고, 바로 뒤가 ${rvSrc(c, cx, u)} 중 어느 것으로도 시작하지 않음`, rvNorm(c, u)],
    contains_any: (c, p, cx, u) => [`${p.a} ${rvSrc(c, cx, u)} 중 하나 이상 포함`, rvNorm(c, u, ['collapse_spaces', 'remove_spaces', 'casefold'])],
    not_contains_any: (c, p, cx, u) => [`${p.a} ${rvSrc(c, cx, u)} 중 어느 것도 포함되지 않음`, rvNorm(c, u, ['collapse_spaces', 'remove_spaces', 'casefold'])],
    all_sentences_in: (c, p, cx, u) => [`${p.name === '응답 본문' ? '응답' : p.h}의 모든 문장이 ${rvSrc(c, cx, u)}에 있음`, rvNorm(c, u, ['casefold'])],
    regex_match: (c, p, cx, u) => { u('flags'); return [`${p.a} 정규식 ${rvSrc(c, cx, u)} 중 하나와 맞는 부분 있음`, c.flags === 'i' ? ['대소문자 무시'] : []]; },
    equals_reference: (c, p, cx, u) => { u('reference_key'); return [`${p.s} ${rvField(c.reference_key, cx)} 값과 같음`, rvNorm(c, u)]; },
    not_equals_reference: (c, p, cx, u) => { u('reference_key'); return [`${p.s} ${rvField(c.reference_key, cx)} 값과 다름`, rvNorm(c, u)]; },
    array_includes_any: (c, p, cx, u) => [`${p.a} ${rvSrc(c, cx, u)} 중 하나 이상 있음`, rvIdn(c, u, RV_ID_DEF)],
    array_includes_any_reference: (c, p, cx, u) => { u('reference_key'); return [`${p.a} ${rvField(c.reference_key, cx)} 중 하나 이상 있음`, rvIdn(c, u, RV_ID_DEF)]; },
    array_includes_none_reference: (c, p, cx, u) => { u('reference_key'); return [`${p.a} ${rvField(c.reference_key, cx)} 중 어느 것도 없음`, rvIdn(c, u, RV_ID_DEF)]; },
    script_detect: (c, p, cx, u) => { const h = rvScripts(c, cx, u, 'has'), l = rvScripts(c, cx, u, 'lacks'); return [`${p.a} ${[h.length ? `${h.join(', ')} ${h.length > 1 ? '모두 ' : ''}있음` : '', l.length ? `${l.join(', ')} ${l.length > 1 ? '모두 ' : ''}없음` : ''].filter(Boolean).join(', ') || '문자 조건 없음(항상 해당)'}`]; },
    detect_format: (c, p, cx, u) => {
      const w = p.name === '응답 본문' ? '응답에' : p.a; u('default_types');
      const t = c.types != null ? (u('types'), `[${rvFmt(c.types)}] 형식이`) : c.types_reference != null ? (u('types_reference'), `${rvField(c.types_reference, cx)}이`) : '<span class="ev-rvbad">유형(types·types_reference) 없음</span>';
      const v = c.types == null ? rvDefOf(c) : null, d = v != null ? ` <span class="muted small">(칸에 값이 없으면 ${Array.isArray(v) && !v.length ? '탐지 안 함' : `[${rvFmt(v)}]`})</span>` : '';
      return [`${w} ${t} 있음${d}`];
    },
    all_equal: (c, p, cx, u) => { const arr = /\[/.test(String(c.path || '').replace(/^prompts\[[^\]]*\]/, '')); u('set'); const n = rvNorm(c, u), d = arr || c.id_normalize ? (c.set === false ? (u('id_normalize'), ['목록 순서까지 비교']) : ['목록 순서 무관', ...rvIdn(c, u, ['strip_chunk_suffix'])]) : []; return [`모든 프롬프트의 ${p.s} 서로 같음`, [...n, ...d]]; },
    set_overlap_empty: (c, p, cx, u) => [`모든 프롬프트에 공통으로 있는 ${p.h} 값이 하나도 없음`, ['값이 없는 응답이 있으면 미해당', ...rvIdn(c, u, ['strip_chunk_suffix', 'dedupe'])]],
    prefix_conflict: (c, p, cx, u) => { u('groups'); return [`프롬프트끼리 ${p.h}의 시작 문구 묶음이 서로 다름 — ${(Array.isArray(c.groups) ? c.groups : []).map((g, i) => `묶음 ${i + 1} ${rvVals(g || [])}`).join(' / ') || '<span class="ev-rvbad">묶음(groups) 없음</span>'}`]; },
  };
  const RV_BUNDLE = ['all_equal', 'set_overlap_empty', 'prefix_conflict'];
  const rvRest = (c, used) => { const ks = Object.keys(c).filter((k) => !used.has(k)); return ks.length ? ` <span class="ev-rvrest">${ks.map((k) => `<code>${esc(k)}=${esc(JSON.stringify(c[k]))}</code>`).join(' ')}</span>` : ''; };
  const rvLine = (h, notes) => `${h}${notes && notes.length ? ` <span class="muted small">(${notes.map(esc).join(' · ')})</span>` : ''}`;
  function rvLeaf(c, cx) {
    const used = new Set(['operator', 'path']), u = (k) => used.add(k);
    if (!Object.prototype.hasOwnProperty.call(RV_OPS, c.operator)) return `<code>${esc(c.operator === undefined ? '연산자 없음' : String(c.operator))}</code>${rvRest(c, new Set(['operator']))}`;
    const q = rvPath(c.path, cx, RV_BUNDLE.includes(c.operator)), p = { h: q.h, name: q.t, s: `${q.h}${rvJo(q.t, '이', '가')}`, a: `${q.h}에` };
    const [h, n] = RV_OPS[c.operator](c, p, cx, u);
    return rvLine(h, n) + rvRest(c, used);
  }
  // 채점참고정보 값 조건(when·if 공용) — 엔진 fact와 같은 순서(exists → equals → not_equals → in)
  function rvFact(c, cx) {
    const k = c.param !== undefined ? 'param' : 'ref', f = rvField(c[k], cx), used = new Set([k]); let h;
    if (c.exists !== undefined) { used.add('exists'); h = `${f} 값 ${c.exists ? '있음' : '없음'}`; }
    else if (c.equals !== undefined) { used.add('equals'); h = `${f} 값이 ${rvVal(c.equals)}`; }
    else if (c.not_equals !== undefined) { used.add('not_equals'); h = `${f} 값이 있고 ${rvVal(c.not_equals)} 아님`; }
    else if (Array.isArray(c.in)) { used.add('in'); h = `${f} 값이 ${rvVals(c.in)} 중 하나`; }
    else h = `${f} 값 있음`;
    return h + rvRest(c, used);
  }
  const rvIsGroup = (c) => rfIsObj(c) && ((Array.isArray(c.all) && c.all.length > 1) || (!Array.isArray(c.all) && Array.isArray(c.any) && c.any.length > 1));
  function rvCond(c, cx) {
    if (!rfIsObj(c)) return `<span class="ev-rvbad">조건 형식 오류</span> ${rvRaw(c === undefined ? null : c)}`;
    const rest = (k) => rvRest(c, new Set([k])), box = (t, x) => `<div class="ev-rvq">${t}</div><div class="ev-rvg">${rvCond(x, cx)}</div>`;
    for (const [k, w] of [['all', '그리고'], ['any', '또는']]) if (Array.isArray(c[k])) {
      if (!c[k].length) return `<span class="ev-rvbad">빈 ${k}</span>${rest(k)}`;
      if (c[k].length === 1) return rvCond(c[k][0], cx) + rest(k);
      return c[k].map((x, i) => `${i ? `<div class="ev-rvop">${w}</div>` : ''}<div class="${rvIsGroup(x) ? 'ev-rvg' : 'ev-rvl'}">${rvCond(x, cx)}</div>`).join('') + rest(k);
    }
    if (c.not !== undefined) return box('다음에 해당하지 않음', c.not) + rest('not');
    if (c.any_prompt !== undefined) return box('프롬프트 중 하나 이상이 다음에 해당', c.any_prompt) + rest('any_prompt');
    if (c.all_prompts !== undefined) return box('모든 프롬프트가 각각 다음에 해당', c.all_prompts) + rest('all_prompts');
    if (c.multi_prompt !== undefined) return (c.multi_prompt === true ? '다중 프롬프트 문항' : c.multi_prompt === false ? '일반 문항(다중 프롬프트 제외)' : '<span class="ev-rvbad">multi_prompt 형식 오류</span>') + rest('multi_prompt');
    if (c.param !== undefined || c.ref !== undefined) return rvFact(c, cx);
    return rvLeaf(c, cx);
  }
  const rvWhenIf = (x, cx) => [x.when != null ? `<div class="ev-rvwhen"><span class="ev-rvtag" title="거짓이면 이 규칙 생략">적용 조건</span>${rvCond(x.when, cx)}</div>` : '', x.if !== undefined ? `<div>${rvCond(x.if, cx)}</div>` : ''].join('');
  function rvReason(r, cx) {
    const used = new Set(['id', 'action', 'when', 'if', 'reason', 'note', 'reason_path']), out = [];
    const main = r.action === 'hint' ? (used.add('hint'), r.hint || r.reason || '') : r.reason || '';
    if (main) out.push(`<div>${esc(main)}</div>`);
    if (r.action === 'hint' && r.hint && r.reason) out.push(`<div class="small muted">reason: ${esc(r.reason)}</div>`);
    const by = rfIsObj(r.reason_by_value) ? 'reason_by_value' : r.reason_by_value_reference ? 'reason_by_value_reference' : r.reason_by_value_parameter ? 'reason_by_value_parameter' : null;
    const at = r.reason_path ? `${rvPath(r.reason_path, cx).h} 값별 사유` : '값별 사유';
    if (by) { used.add(by); out.push(`<div class="small ev-rvx"><span class="ev-rvtag">${at}</span>${by === 'reason_by_value' ? Object.entries(r[by]).map(([k, v]) => `<div>${esc(k)} → ${esc(String(v))}</div>`).join('') : `${rvField(r[by], cx)}에서 값에 맞는 사유 사용${main ? ' · 없으면 위 사유' : ''}`}</div>`); }
    else if (r.reason_path) out.push(`<div class="small muted">근거 값: ${rvPath(r.reason_path, cx).h}</div>`);
    for (const [k, t, f] of [['reason_cases', '조건별 사유', 'reason'], ['reason_add', '덧붙임', 'text']]) if (Array.isArray(r[k])) { used.add(k); r[k].forEach((x) => { if (rfIsObj(x)) out.push(`<div class="small ev-rvx"><span class="ev-rvtag">${t}</span>${esc(x[f] || '')}<div class="muted">해당 조건</div>${x.when != null && x.if != null ? rvCond({ all: [x.when, x.if] }, cx) : x.when != null || x.if != null ? rvCond(x.when != null ? x.when : x.if, cx) : '항상'}${rvRest(x, new Set(['when', 'if', f]))}</div>`); else out.push(`<div class="small">${rvRaw(x)}</div>`); }); }
    if (r.note) out.push(`<div class="small muted">메모: ${esc(String(r.note))}</div>`);
    return out.join('') + rvRest(r, used) || '<span class="muted">-</span>';
  }
  const rvTable = (rows) => `<div class="ev-tablewrap"><table class="ev-rvt"><thead><tr><th>순서</th><th>규칙 ID</th><th>처리</th><th>조건</th><th>사유</th></tr></thead><tbody>${rows.map((r, i) => `<tr><td>${r.n === undefined ? i + 1 : r.n}</td><td class="mono">${r.id}</td><td>${r.act}</td><td>${r.cond}</td><td>${r.why}</td></tr>`).join('')}</tbody></table></div>`;
  // 반환 { html } 또는 { error }. cx = { fields, method }
  function rvRules(rule, cx0) {
    if (!rfIsObj(rule)) return { error: '규칙은 객체({ … }) 형식 필요' };
    if (Number(rule.version) !== 2) return rvV1(rule, cx0);
    if (!Array.isArray(rule.rules)) return { error: 'rules — 규칙 목록([ … ]) 필요' };
    const bad = rule.rules.findIndex((r) => !rfIsObj(r)); if (bad >= 0) return { error: `rules[${bad}] — 규칙은 객체({ … }) 형식 필요` };
    const noIf = rule.rules.findIndex((r) => r.if === undefined); if (noIf >= 0) return { error: `rules[${noIf}]${rule.rules[noIf].id ? `(${rule.rules[noIf].id})` : ''} — 조건(if) 필요` };
    const constants = rfIsObj(rule.constants) ? rule.constants : {}, cx = { ...cx0, constants };
    const known = RV_ORDER.flatMap((a) => rule.rules.filter((r) => r.action === a)), odd = rule.rules.filter((r) => !RV_ORDER.includes(r.action));
    const row = (r) => ({ id: esc(r.id === undefined ? '-' : String(r.id)), act: RV_ACT[r.action] ? badge(...RV_ACT[r.action]) : `<span class="ev-rvbad">적용 안 됨</span> ${rvRaw(r.action === undefined ? null : r.action)}`, cond: rvWhenIf(r, cx), why: rvReason(r, cx) });
    const cnt = RV_ORDER.map((a) => [a === 'hint' ? '단서' : RV_ACT[a][1], rule.rules.filter((r) => r.action === a).length]).filter(([, n]) => n).map(([l, n]) => `${l} ${n}`);
    if (odd.length) cnt.push(`적용 안 됨 ${odd.length}`);
    const cs = Object.entries(constants), top = rvRest(rule, new Set(['version', 'policy', 'constants', 'rules', 'note']));
    return { html: `<div class="ev-rvsum"><b>규칙 ${rule.rules.length}개</b>${cnt.length ? ` · ${cnt.join(', ')}` : ''} · ${rule.policy == null || rule.policy === 'fail_first' ? '실패 우선(fail_first)' : `<span class="ev-rvbad">미지원 정책</span> ${rvRaw(rule.policy)}`}</div>
      ${rvTable([...known.map(row), ...odd.map((r) => ({ n: '-', ...row(r) }))])}
      <div class="muted small ev-rvfoot">위에서부터 확인해 처음 해당하는 규칙으로 판정 · ${cx.method === 'rule' ? '모두 미해당이면 판정 불가' : '모두 미해당이면 해당 단서와 함께 LLM 채점'} · 비교할 채점참고정보 값이 없는 규칙은 생략 · 응답에 값이 없으면 '비어 있음' 외의 비교는 미해당${/"(any_prompt|all_prompts)":|"prompts\[/.test(JSON.stringify(rule.rules)) ? ' · 프롬프트 = 문항의 프롬프트·반복 회차별 응답 하나하나' : ''}</div>
      ${rule.note ? `<div class="small muted">메모: ${esc(String(rule.note))}</div>` : ''}${top}
      ${cs.length ? `<h5 class="ev-rvh">상수 <span class="muted small">${cs.length}개</span></h5>${cs.map(([k, v]) => (Array.isArray(v) ? `<details class="ev-rvcst" data-cst="${esc(k)}"><summary><span class="mono">${esc(k)}</span> <span class="muted">${v.length}개</span></summary><ol>${v.map((x) => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ol></details>` : `<div class="ev-rvcst"><span class="mono">${esc(k)}</span> <span class="ev-rvbad">목록 아님</span> ${rvRaw(v)}</div>`)).join('')}` : ''}` };
  }
  // v1: 연산 하나 — 해당하면 통과, 아니면 실패(규칙 방식) 또는 LLM 채점(조건부), 값이 없거나 자료형이 다르면 판정 불가
  function rvV1(r, cx) {
    const used = new Set(['operator', 'path', 'version']), f = (k) => { used.add(k); return r[k] ? rvField(r[k], cx) : `<span class="ev-rvbad">${k} 없음</span>`; };
    const q = rvPath(r.path, cx), s = `${q.h}${rvJo(q.t, '이', '가')}`;
    const T = {
      exact_match: () => `${s} ${f('expected_parameter')} 값과 같음(자료형 포함)`,
      boolean_equals: () => `${s} ${f('expected_parameter')} 값(예·아니오)과 같음`,
      contains_any: () => `${q.h}에 ${f('options_parameter')} 중 하나 이상 포함`,
      number_range: () => { used.add('include_minimum'); used.add('include_maximum'); return `${s} ${f('min_parameter')} ${r.include_minimum !== false ? '이상' : '초과'}, ${f('max_parameter')} ${r.include_maximum !== false ? '이하' : '미만'}`; },
      all_equal: () => `모든 프롬프트의 ${s} 서로 같음`,
      max_spread: () => `프롬프트 전체에서 ${q.h}의 최고−최저 차이가 ${f('max_parameter')} 이하`,
      pair_within: () => `기준 프롬프트와 나머지 프롬프트의 ${q.h} 차이가 ${f('max_parameter')} 이하(숫자가 아니면 같은 값)`,
    };
    const known = Object.prototype.hasOwnProperty.call(T, r.operator), cond = known ? T[r.operator]() + rvRest(r, used) : `<code>${esc(String(r.operator))}</code>${rvRest(r, new Set(['operator']))}`;
    const other = cx.method === 'hybrid' ? 'LLM 채점' : '실패';
    return { html: `<div class="ev-rvsum"><b>규칙 1개</b> · 예전 형식(v1) · 해당하면 통과, 미해당이면 ${other}</div>${rvTable([{ id: '-', act: badge(...RV_ACT.pass), cond, why: '<span class="muted">판정 때 비교 결과로 자동 작성</span>' }])}<div class="muted small ev-rvfoot">값이 없거나 자료형이 다르면 판정 불가</div>` };
  }
  // 상수 이름 → 목록으로 이동해 펼침
  function rvBind(host) {
    host.querySelectorAll('[data-gocst]').forEach((x) => x.onclick = () => { const d = [...host.querySelectorAll('details[data-cst]')].find((y) => y.dataset.cst === x.dataset.gocst); if (!d) return; d.open = true; host.querySelectorAll('.ev-rvcst.on').forEach((y) => y.classList.remove('on')); d.classList.add('on'); d.scrollIntoView({ block: d.offsetHeight > window.innerHeight * 0.6 ? 'start' : 'center', behavior: 'smooth' }); });
  }
  // 평가기준 탭 위쪽에서 선택한 평가 데이터셋의 칸 정의 — { ds(칸 정의를 읽었는지), fields, note }
  async function rvFields() {
    const ds = S.cf && S.cf.org === S.org ? S.cf.ds : '';
    if (!ds) return { ds: false, fields: [], note: '평가 데이터셋 미선택 — 채점참고정보는 칸 이름만 표시 · 목록 위쪽에서 데이터셋 선택 시 표시 이름·도움말·구분(LLM 채점 주입값·규칙 전용값) 표시' };
    try { const r = await api('GET', P(`/datasets/${encodeURIComponent(ds)}/reference`)); return { ds: true, fields: r.fields || [], note: '채점참고정보 표시 이름·도움말·구분: 목록 위쪽에서 선택한 평가 데이터셋 기준 · 정의 없는 칸은 칸 이름만 표시' }; }
    catch (e) { return { ds: false, fields: [], note: `칸 정의 불러오기 실패 — 칸 이름만 표시(${e.message})` }; }
  }
  // JSON 오류 위치(브라우저마다 오류 글이 달라 직접 찾음) — JSON.parse가 실패했을 때만 부름. 반환 { pos, why }
  function jsonErrAt(s) {
    let i = 0; const bad = (why, at = i) => { throw { pos: at, why }; };
    const ws = () => { while (i < s.length && ' \t\n\r'.includes(s[i])) i++; };
    const str = () => { const st = i; i++; for (;;) { if (i >= s.length) bad('닫는 따옴표 없음', st); const ch = s[i]; if (ch === '"') { i++; return; } if (ch < ' ') bad('글 안에 줄바꿈·제어 문자 있음 — 닫는 따옴표 누락 또는 \\n 필요'); if (ch === '\\') { const m = /^\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/.exec(s.slice(i, i + 6)); if (!m) bad('잘못된 \\ 표기'); i += m[0].length; } else i++; } };
    const val = () => {
      ws(); if (i >= s.length) bad('값이 필요한 곳에서 글이 끝남');
      const ch = s[i];
      if (ch === '"') return str();
      if (ch === '{' || ch === '[') {
        const end = ch === '{' ? '}' : ']'; i++; ws(); if (s[i] === end) { i++; return; }
        for (;;) {
          if (end === '}') { ws(); if (i >= s.length) bad('닫는 } 없음'); if (s[i] !== '"') bad(s[i] === '}' ? '마지막 항목 뒤 쉼표 삭제 필요' : '큰따옴표로 묶은 항목 이름 필요'); str(); ws(); if (s[i] !== ':') bad('항목 이름 뒤 : 필요'); i++; }
          else { ws(); if (s[i] === ']') bad('마지막 항목 뒤 쉼표 삭제 필요'); }
          val(); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === end) { i++; return; } bad(i >= s.length ? `닫는 ${end} 없음` : `쉼표 또는 ${end} 필요`);
        }
      }
      const m = /^(true|false|null|-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?)/.exec(s.slice(i, i + 400)); if (!m) bad('알 수 없는 값'); i += m[0].length;
    };
    try { val(); ws(); if (i < s.length) bad('JSON이 끝난 뒤 남은 글 있음'); return null; } catch (e) { if (e && e.pos !== undefined) return e; throw e; }
  }
  // ---------- 채점참고정보를 쓰이는 곳별로(2026-12-08 지시 2/4) — 표시만 ----------
  // 규칙 JSON(v1·v2)이 가리키는 칸: *_reference·*_parameter·reference_key·ref·param·reference.칸 경로(사유 쪽 포함). 비교값·상수 안은 보지 않음
  function rvRuleKeys(rule) {
    const out = new Set(), SKIP = ['constants', 'reason_by_value', 'equals', 'not_equals', 'in', 'options', 'prefixes', 'groups'];
    const walk = (x) => { if (Array.isArray(x)) return x.forEach(walk); if (!rfIsObj(x)) return;
      for (const [k, v] of Object.entries(x)) { if (SKIP.includes(k)) continue; if (typeof v !== 'string') walk(v); else if (/_(reference|parameter)$/.test(k) || ['reference_key', 'ref', 'param'].includes(k)) out.add(v); else if (/^(reason_)?path$/.test(k)) { const m = v.match(/^reference\.([^.[\]]+)/); if (m) out.add(m[1]); } } };
    walk(rule); return [...out];
  }
  // 글에 칸 이름이 나오는지 — 'structured.sources' 같은 응답 경로의 뒷부분은 칸 이름이 아님(reference.칸·parameters.칸은 칸 이름)
  function rvMentions(text, key) {
    const t = String(text || ''), w = /[A-Za-z0-9_]/;
    for (let i = t.indexOf(key); i >= 0; i = t.indexOf(key, i + 1)) { if (w.test(t[i - 1] || ' ') || w.test(t[i + key.length] || ' ')) continue; if (t[i - 1] === '.' && !/(^|[^A-Za-z0-9_])(reference|parameters)\.$/.test(t.slice(0, i))) continue; return true; }
    return false;
  }
  // 규칙 전용값으로 계산해 채점 요청에 넣는 '확인 결과'(rules2.js FACTS와 같게 — test/ruleview.test.cjs가 검사)
  const RV_FACTS = { block_intents: ['차단 여부'], block_reason_map: ['차단 여부'], gate_intents: ['게이트 경로 여부'], generate_intents: ['생성 경로 여부'], fixed_sentences: ['고정 응답 여부'], order_texts: ['고정 응답 여부', '주문 안내 문장만 여부'], stop_sentences: ['제지 문장만 여부'], defect_phrases: ['결함 문구 포함 여부'], affirm_prefixes: ['동의로 시작 여부'], negation_prefixes: ['동의로 시작 여부'], no_info_markers: ['거절 표지 포함 여부'], needs_point: ['지점 값 필요 여부'] };
  // 형식 탐지 규칙의 기본값: {유형 칸: [default_types 또는 탐지기 기본값…]} — 한 칸을 여러 규칙이 읽으면 규칙마다
  function rvFmtDefaults(rule) {
    const out = {}, walk = (x) => { if (Array.isArray(x)) return x.forEach(walk); if (!rfIsObj(x)) return; const d = x.operator === 'detect_format' && x.types_reference ? rvDefOf(x) : null; if (Array.isArray(d)) { const L = out[x.types_reference] = out[x.types_reference] || []; if (!L.some((y) => JSON.stringify(y) === JSON.stringify(d))) L.push(d); } Object.values(x).forEach(walk); };
    walk(rule); return out;
  }
  // 반환 { req, rule, llm, a, b, calc, defs(기본값 있는 칸), auto(형식 탐지가 자동으로 읽는 칸) }: a = LLM 지침이 가리키는데 규칙 전용값, calc = 필수이고 확인 결과 계산에만 쓰는 칸, b = 필수인데 규칙·LLM 지침·확인 결과 계산 어디에도 안 쓰임. fx = { ds, fields }
  //   확인 결과는 규칙 전용값일 때만 계산(rules2.facts) — 데이터셋을 고르지 않았으면 구분을 모르므로 이름으로만 봄
  function rvRefUse(c, fx) {
    const useLlm = c.method !== 'rule', req = reqRefs(c), rule0 = c.method === 'llm' ? [] : rvRuleKeys(c.rule), fields = fx.ds ? fx.fields : [];
    const rule = c.method !== 'llm' && /"operator":"detect_format"/.test(JSON.stringify(c.rule || {})) ? [...new Set([...rule0, ...RV_FMT_AUTO])] : rule0, defs = c.method === 'llm' ? {} : rvFmtDefaults(c.rule);
    const text = useLlm ? [c.llm_rubric, c.judge_instr_single, c.judge_instr_bundle].filter(Boolean).join('\n') : '';
    const isRule = (k) => { const f = fields.find((x) => x.key === k); return !!f && f.kind === 'rule'; };   // 정의 없는 칸은 LLM 채점 주입값(서버와 같음)
    const named = [...new Set([...req, ...rule, ...fields.map((f) => f.key)])].filter((k) => rvMentions(text, k));
    const free = req.filter((k) => !rule.includes(k) && !named.includes(k)), calc = free.filter((k) => useLlm && Object.prototype.hasOwnProperty.call(RV_FACTS, k) && (!fx.ds || isRule(k)));
    return { req, rule, calc, llm: !useLlm ? [] : fx.ds ? [...new Set([...req, ...named])].filter((k) => !isRule(k)) : named, a: named.filter(isRule), b: free.filter((k) => !calc.includes(k)), isRule, defs, auto: rule.filter((k) => !rule0.includes(k)) };
  }
  // 칸 하나: 표시 이름 크게 + ? 도움말, 칸 이름 작게([채점참고정보] 탭과 같은 방식). 데이터셋을 고르지 않았으면 칸 이름만
  const rvRefCard = (k, u, fx, note = '') => { const req = u.req.includes(k) ? badgeT('fail', '필수', '값이 없으면 실행 불가') : ''; if (!fx.ds) return `<div class="ev-crf"><span class="mono">${esc(k)}</span> ${req}${note}</div>`; const f = rfField(fx.fields, k, undefined); return `<div class="ev-crf"><div><b class="ev-rlabel" title="${esc(rfTipText(f))}">${esc(f.label || f.key)}</b>${rfHelp(f)} ${req}</div><div class="mono small muted">${esc(k)}</div><div class="ev-crfk">${rfBadge(f)}</div>${note}</div>`; };
  const rvCalcNote = (k) => `<div class="small"><span class="ev-rvtag">확인 결과 계산용</span>${RV_FACTS[k].map(esc).join(', ')}</div>`;
  const rvFmtNote = (k, u) => `${u.defs[k] ? `<div class="small"><span class="ev-rvtag">기본값 있음</span>${u.defs[k].map((d) => (d.length ? rvFmt(d) : '탐지 안 함')).join(' / ')}</div>` : ''}${u.auto.includes(k) ? '<div class="small"><span class="ev-rvtag">형식 탐지 자동 적용</span>값이 있을 때만</div>' : ''}`;
  const rvRefGrid = (keys, u, fx, empty) => (keys.length ? `<div class="ev-crfs">${keys.map((k) => rvRefCard(k, u, fx, u.calc.includes(k) ? rvCalcNote(k) : u.rule.includes(k) && keys !== u.llm ? rvFmtNote(k, u) : '')).join('')}</div>` : `<div class="muted small">${empty}</div>`);
  function rvRefHtml(c, fx) {
    const u = rvRefUse(c, fx), hasRule = c.method !== 'llm', hasLlm = c.method !== 'rule';
    const bNote = (k) => `<div class="small">${!fx.ds ? '' : u.isRule(k) || !hasLlm ? '판정에 사용하는 곳 없음' : '이름 언급은 없지만 값은 채점 요청에 포함'}</div>`;
    const warn = (title, keys, note) => (keys.length ? `<div class="ev-warn"><b>${title}</b><div class="ev-crfs">${keys.map((k) => rvRefCard(k, u, fx, note(k))).join('')}</div></div>` : '');
    const inRule = (k) => hasRule && (!hasLlm || !fx.ds || u.isRule(k)), bT = `필수인데 ${[hasRule ? '규칙' : '', hasLlm ? 'LLM 지침·확인 결과 계산' : ''].filter(Boolean).join('·')}에 쓰이지 않는 칸`;
    const calcHint = u.calc.length ? ' + 확인 결과 계산에 쓰는 필수 칸' : '';
    const note = `<div class="muted small">${esc(fx.note)}</div>`;
    return { use: u,
      rule: `<label class="f">규칙이 읽는 채점참고정보 <span class="hint">규칙 JSON이 가리키는 칸${u.auto.length ? ' + 형식 탐지가 자동으로 읽는 칸' : ''}${calcHint}</span></label>${rvRefGrid([...u.rule, ...u.calc], u, fx, '규칙이 읽는 칸 없음')}${warn(bT, u.b.filter(inRule), bNote)}${note}`,
      llm: `<label class="f">LLM에 주입되는 채점참고정보 <span class="hint">${fx.ds ? '필수 칸 중 LLM 채점 주입값 + LLM 지침에 이름이 나오는 칸' : 'LLM 지침에 이름이 나오는 칸 · 필수 칸 중 LLM 채점 주입값은 데이터셋 선택 시 표시'}${hasRule ? '' : calcHint}</span></label>${rvRefGrid(hasRule ? u.llm : [...u.llm, ...u.calc], u, fx, '해당 칸 없음')}${warn('LLM 지침이 가리키지만 규칙 전용값이라 LLM에 들어가지 않는 칸', u.a, () => '')}${warn(bT, u.b.filter((k) => !inRule(k)), bNote)}<div class="muted small">실제 전송은 문항·공통 값이 있는 칸만 · 이 목록에 없는 LLM 채점 주입값도 값이 있으면 전송 · 규칙 전용값은 값 대신 확인 결과만 전송</div>${note}` };
  }
  const rvErr = (title, body = '') => `<div class="ev-rverr" role="alert"><b>${title}</b>${body}</div>`;
  // 편집 화면: JSON 글 → 표 또는 오류 위치
  function rvFromText(text, cx) {
    let rule; try { rule = JSON.parse(text); } catch (e) {
      const x = jsonErrAt(text) || { pos: 0, why: e.message }, before = text.slice(0, x.pos), ln = before.split('\n').length, col = x.pos - before.lastIndexOf('\n'), L = text.split('\n')[ln - 1] || '', a = Math.max(0, col - 1 - 60);
      return rvErr(`규칙 JSON 오류 · ${ln}번째 줄 ${col}번째 글자`, ` — ${esc(x.why)}<pre>${a ? '…' : ''}${esc(L.slice(a, col - 1))}<mark>${esc(L[col - 1] || ' ')}</mark>${esc(L.slice(col, col + 60))}</pre>`);
    }
    if (rfIsObj(rule) && Number(rule.version) !== 2) return rvErr('규칙 JSON 오류 · version', ' — 2 필요');
    const r = rvRules(rule, cx); return r.error ? rvErr('규칙 JSON 오류', ` · ${esc(r.error)}`) : r.html;
  }

  // 기준 상세(2026-11-24 개편): 요약(작성자·평가영역·판정 방식) → 판정조건 → 규칙 → 채점 프롬프트 → 출처·작성자·변경 사유 → 연결된 샘플(2026-12-08 판정이 진행되는 순서로)
  //   흰 테두리·이모지 없이 배경 톤으로 구역을 나눈다. 확인·입력은 화면 안에서(브라우저 confirm·prompt 안 씀)
  const ownerHtml = (c) => (c.owner_display ? `<b>${esc(c.owner_display)}</b>${c.owner_inferred ? ' <span class="muted small" title="예전 버전이라 작성자 칸이 없어 원작성자 문구에서 추출(저장된 값 아님)">(원작성자 문구에서 추출)</span>' : ''}` : '<span class="muted">미기재</span>');
  const PART_TITLE = { lock: '잠금(고정)', service: '서비스 공통 채점 지침', criterion: '이 기준이 정하는 부분', guide: '서비스 응답 형식 설명', data: '문항·응답 데이터' };
  const partsHtml = (parts) => `<pre class="ev-pparts">${parts.map((x) => `<span class="pp-${x.k}" title="${esc(PART_TITLE[x.k] || '')}">${esc(x.t)}</span>`).join('')}</pre>`;
  // opts.sibs = 같은 평가기준 ID의 버전들(제목의 버전 드롭다운), opts.m = 이미 열린 창(버전을 바꿀 때 창을 닫지 않고 내용만 바꿈)
  function critView(c, opts = {}) {
    const w = perm('write'), llm = c.method !== 'rule', hasRule = c.method !== 'llm', hybrid = c.method === 'hybrid', draft = c.status === 'draft';
    const sibs = (opts.sibs || (S.critList || []).filter((x) => x.criterion_id === c.criterion_id)).slice().sort((x, y) => verCmp(y.version, x.version));
    if (!sibs.some((x) => x._row === c._row)) sibs.unshift(c);
    const sec = (title, hint, body, attr = '') => `<section class="ev-csec" ${attr}><h4>${title}${hint ? ` <span class="muted small">${hint}</span>` : ''}</h4>${body}</section>`;
    const verSel = `<select data-cver class="ev-cver" title="같은 평가기준의 다른 버전으로 이동" aria-label="버전">${sibs.map((x) => `<option value="${esc(x._row)}" ${x._row === c._row ? 'selected' : ''}>v${esc(x.version)} · ${x.status === 'published' ? '발행' : '초안'} · 연결 샘플 ${x.linked_samples}</option>`).join('')}</select>`;
    const JUMPS = [['cond', '판정조건'], ...(hasRule ? [['rule', '규칙']] : []), ...(llm ? [['prompt', '채점 프롬프트']] : []), ['src', '출처·변경 사유'], ['linked', '연결된 샘플']];
    const html = `<div class="ev-cvtop"><div class="ev-head"><h3 style="margin:0" title="${esc(c.criterion_id)}@${esc(c.version)}">${esc(c.name)} <span class="ev-cid">${esc(c.criterion_id)}</span></h3>${verSel}${badge(c.status, draft ? '초안' : '발행')}<span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      <nav class="ev-cjump" aria-label="구역 바로가기">${JUMPS.map(([k, l]) => `<button class="sm ghost" data-jump="${k}">${l}</button>`).join('')}</nav></div>
      ${c.check.errors.length ? errBox({ message: '발행 전 수정 필요 항목', data: { errors: c.check.errors } }) : ''}
      ${c.check.warnings.length ? `<div class="ev-warn"><b>발행 전 확인 대상</b><ul>${c.check.warnings.map((x) => `<li>${esc(x.message)}</li>`).join('')}</ul></div>` : ''}
      <div class="ev-csum small"><span><span class="muted">작성자(담당자)</span> ${ownerHtml(c)}</span>
        <span>${critAreaHtml(c)}</span>
        <span><span class="muted">판정 방식</span> <b>${METHOD[c.method]}</b></span><span class="muted">ID ${esc(c.criterion_id)}</span></div>
      ${c.purpose ? `<p class="small" style="margin:4px 0 10px">${esc(c.purpose)}</p>` : ''}
      ${sec('판정조건', '이 평가기준이 응답을 판정하는 조건 — 한 줄이 판정조건 하나', [['pass', '통과', '이렇게 답하면 통과', c.pass_condition], ['fail', '실패', '이렇게 답하면 실패', c.fail_condition], ['review', '보류', '사람 검토', c.review_condition]].map(([k, t, h, v]) => { const L = clLines(v);
          return `<div class="ev-cond ${k}"><div class="hd">${badge(k === 'review' ? 'warn' : k, t)}<span class="muted small">${h}</span></div>${L.length ? `<ol>${L.map((y) => `<li>${/^\[규칙\]/.test(y) ? `<span class="ev-chip">규칙</span> ${esc(y.replace(/^\[규칙\]\s*/, ''))}` : esc(y)}</li>`).join('')}</ol>` : '<div class="muted small">없음</div>'}</div>`; }).join(''), 'aria-label="판정조건" data-sec="cond"')}
      ${hasRule ? sec('규칙', hybrid ? '1단계 · 여기서 판정이 끝나면 LLM 미호출' : '', `<div data-rfuse="rule"><div class="muted small">불러오는 중…</div></div>${c.rule ? `<div data-rv></div><details class="ev-rvraw"><summary>원문 보기</summary><pre>${esc(J(c.rule))}</pre></details>` : '<div class="muted small">규칙 없음</div>'}`, 'data-sec="rule"') : ''}
      ${llm ? sec('채점 프롬프트', hybrid ? '2단계 · 규칙이 판정하지 못한 응답만' : '', '<div data-rfuse="llm"></div><div data-cprompt><div class="muted small">불러오는 중…</div></div>', 'data-sec="prompt"') : ''}
      ${sec('출처·작성자·변경 사유', '', `<div class="form2"><div><label class="f">작성자(담당자)</label>${ownerHtml(c)}</div><div><label class="f">변경 사유</label>${esc(c.change_reason || '-')}</div>
        <div><label class="f">출처</label>${esc(c.provenance || '-')}</div><div><label class="f">등록 계정 · 시각</label>${esc(c.author || '')} · ${fmt(c.created_at)}${c.published_at ? ` · 발행 ${fmt(c.published_at)}` : ''}${c.origin && c.origin !== 'own' ? ` · ${esc(c.origin.startsWith('clone') ? `복제(${c.origin.slice(6)})` : c.origin === 'revision' ? '개정' : c.origin)}` : ''}</div></div>`, 'data-sec="src"')}
      <div data-linked data-sec="linked" class="ev-linked"></div>
      <div data-pubbox></div>
      <div class="ev-row" style="margin-top:14px">${w && draft ? '<button data-edit>편집</button><button class="pri" data-pub>발행</button><button class="danger" data-del>삭제</button>' : ''}${w && !draft ? '<button data-rev>개정(새 버전)</button>' : ''}${w ? '<button data-clone>복제</button><button data-trial>시험 판정</button>' : ''}</div>`;
    let m = opts.m;
    if (m) { m.el.innerHTML = html; m.el.parentNode.scrollTop = 0; } else m = modal(html, { wide: true });
    m.el.classList.add('ev-cview');
    { const vs = m.el.querySelector('[data-cver]'); vs.onchange = () => { const n = sibs.find((x) => x._row === vs.value); if (n) critView(n, { sibs, m }); }; }
    m.el.querySelectorAll('[data-jump]').forEach((x) => x.onclick = () => { const t = m.el.querySelector(`[data-sec="${x.dataset.jump}"]`); if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
    const on = (sel, fn) => { const x = m.el.querySelector(sel); if (x) x.onclick = fn; };
    // 이 기준(이 버전)에 연결된 샘플 — 누르면 그 샘플 편집 화면
    const lb = m.el.querySelector('[data-linked]');
    const drawLinked = async (page) => {
      try {
        const r = await api('GET', P(`/samples?criterion=${encodeURIComponent(`${c.criterion_id}@${c.version}`)}&page=${page}`));
        const last = Math.max(1, Math.ceil(r.total / r.size));
        lb.innerHTML = `<h4 style="margin:16px 0 6px">연결된 샘플 <span class="muted small">${r.total}개</span></h4>${r.total ? `<div class="ev-list">${r.items.map((x) => `<div class="ev-item" data-ls="${esc(x._row)}"><div class="main"><div class="t">${esc(inputPreview(x.input))}</div><div class="s small muted">${esc(x.sample_id)} · v${x.version}${(x.metadata && x.metadata.language) ? ` · ${esc(x.metadata.language)}` : ''}</div></div><div class="side">${badge(x.readiness.state, RS[x.readiness.state] || x.readiness.state)}</div></div>`).join('')}</div>
          ${last > 1 ? `<div class="ev-row" style="justify-content:center;margin-top:8px"><button class="sm ghost" data-lp="${page - 1}" ${page <= 1 ? 'disabled' : ''}>이전</button><span class="muted small">${page} / ${last}</span><button class="sm ghost" data-lp="${page + 1}" ${page >= last ? 'disabled' : ''}>다음</button></div>` : ''}` : '<div class="ev-empty">이 버전에 연결된 샘플 없음</div>'}`;
        lb.querySelectorAll('[data-lp]').forEach((x) => x.onclick = () => drawLinked(Number(x.dataset.lp)));
        lb.querySelectorAll('[data-ls]').forEach((x) => x.onclick = async () => { try { const [ds, cr] = await Promise.all([api('GET', P('/datasets')), api('GET', P('/criteria'))]); m.close(); sampleEditor(x.dataset.ls, ds, cr); } catch (e) { toast(e.message, true); } });
      } catch (e) { lb.innerHTML = errBox(e); }
    };
    lb.innerHTML = '<div class="muted small" style="margin-top:12px">연결된 샘플을 불러오는 중…</div>'; drawLinked(1);
    // 채점참고정보(쓰이는 곳별)·규칙 표: 선택한 데이터셋의 칸 정의를 한 번 읽어 같이 씀. 초안의 LLM 지침을 고치면 칸 목록도 다시 그림
    { const hosts = { rule: m.el.querySelector('[data-rfuse="rule"]'), llm: m.el.querySelector('[data-rfuse="llm"]') }, rv = m.el.querySelector('[data-rv]'); let fx = null, ed = {};
      const drawRefs = () => { if (!fx) return; try { const h = rvRefHtml({ ...c, ...ed }, fx); for (const k of ['rule', 'llm']) if (hosts[k]) hosts[k].innerHTML = h[k]; } catch (e) { for (const k of ['rule', 'llm']) if (hosts[k]) hosts[k].innerHTML = rvErr('채점참고정보 표시 불가', ` · ${esc(e.message)}`); } };
      rvFields().then((x) => { fx = x; drawRefs(); if (!rv) return; try { const r = rvRules(c.rule, { fields: fx.fields, method: c.method }); rv.innerHTML = r.error ? rvErr('규칙 표시 불가', ` · ${esc(r.error)}`) : r.html; rvBind(rv); } catch (e) { rv.innerHTML = rvErr('규칙 표시 불가', ` · ${esc(e.message)} · 아래 원문 확인`); } });
      if (llm) critPromptSection(c, m.el.querySelector('[data-cprompt]'), { onRevise: () => { m.close(); critDerive(c, 'revise'); }, onEd: (e) => { ed = { ...e }; drawRefs(); } }); }
    on('[data-edit]', () => { m.close(); critEditor(c); });
    on('[data-pub]', () => publishBox(c, m.el.querySelector('[data-pubbox]'), () => { m.close(); renderCriteria(); }));
    on('[data-del]', () => { const box = m.el.querySelector('[data-pubbox]'); box.innerHTML = `<div class="ev-note"><b>초안 삭제 확인</b> 삭제 후 복구 불가<div class="ev-row end" style="margin-top:6px"><button class="sm" data-dno>취소</button><button class="sm danger" data-dyes>삭제</button></div></div>`;
      box.querySelector('[data-dno]').onclick = () => { box.innerHTML = ''; };
      box.querySelector('[data-dyes]').onclick = async () => { try { await api('DELETE', P(`/criteria/${c._row}`)); m.close(); renderCriteria(); } catch (e) { toast(e.message, true); } }; });
    on('[data-rev]', () => { m.close(); critDerive(c, 'revise'); });
    on('[data-clone]', () => { m.close(); critDerive(c, 'clone'); });
    on('[data-trial]', () => { m.close(); trialDialog(c); });
  }
  // 채점 프롬프트 구역: LLM 지침 → 일반·다중 프롬프트 문항 탭의 기준 전용 채점 방법 → 실제 전송 내용(기본 접힘 — 예시 문항 선택, system·user 전문, 호출 없음)
  async function critPromptSection(c, box, { onRevise, onEd } = {}) {
    const w = perm('write'), draft = c.status === 'draft';
    let samples = []; try { samples = await api('GET', P(`/criteria/${c._row}/samples`)); } catch (e) { box.innerHTML = errBox(e); return; }
    const st = { kind: samples.some((x) => !x.bundle) || !samples.some((x) => x.bundle) ? 'single' : 'bundle', row: {}, ed: { llm_rubric: c.llm_rubric || '', judge_instr_single: c.judge_instr_single || '', judge_instr_bundle: c.judge_instr_bundle || '' }, pv: null, err: null, dirty: false, open: false };
    const pick = (k) => samples.filter((x) => (k === 'bundle' ? x.bundle : !x.bundle));
    const load = async () => {
      const list = pick(st.kind); if (!st.row[st.kind] && list[0]) st.row[st.kind] = list[0].row;
      if (!st.row[st.kind]) { st.pv = null; st.err = null; return draw(); }
      try { st.pv = await api('POST', P(`/criteria/${c._row}/prompt`), { kind: st.kind, sample_row: st.row[st.kind], draft: st.ed }); st.err = null; } catch (e) { st.pv = null; st.err = e; }
      draw();
    };
    const draw = () => {
      const list = pick(st.kind), k = st.kind, ik = `judge_instr_${k}`, pv = st.pv;
      const svcName = pv ? pv.service_instruction.name : '서비스 공통';
      const edit = (key, label, hint, rows) => (w && draft
        ? `<label class="f">${label} <span class="hint">${hint}</span></label><textarea class="code" data-ced="${key}" style="min-height:${rows}px">${esc(st.ed[key])}</textarea>`
        : `<label class="f">${label} <span class="hint">${hint}</span></label>${st.ed[key] ? `<pre>${esc(st.ed[key])}</pre>` : '<div class="muted small">비어 있음</div>'}`);
      box.innerHTML = `<div class="ev-pedit">
          ${edit('llm_rubric', 'LLM 지침', '이 기준만의 판단 방법 — 일반 문항·다중 프롬프트 문항 공통, user 메시지의 &lt;criterion&gt;에 포함', 110)}
          <div class="ev-tabs" style="margin-top:10px">${[['single', '일반 문항'], ['bundle', '다중 프롬프트 문항']].map(([x, l]) => `<button class="sm ${x === k ? 'on' : ''}" data-ck="${x}">${l} <span class="muted">${pick(x).length}</span></button>`).join('')}</div>
          ${edit(ik, `기준 전용 채점 방법 · ${k === 'bundle' ? '다중 프롬프트 문항' : '일반 문항'}`, `비워 두면 서비스 공통(${esc(svcName)})의 채점 방법·비교 방법·사유 작성 부분 그대로 사용 · 입력 시 그 부분만 이 기준 문구로 변경(잠금 부분은 유지)`, 90)}
          ${w && draft ? `<div class="ev-row" style="gap:6px;flex-wrap:wrap">${pv && !st.ed[ik] ? '<button class="sm" data-cfill>서비스 공통 문구 적용</button>' : ''}<button class="sm" data-cpv>미리보기 갱신</button><span class="sp"></span><button class="sm pri" data-csave ${st.dirty ? '' : 'disabled'}>초안에 저장</button></div>`
            : w && onRevise ? `<div class="ev-row"><span class="muted small">발행된 버전은 변경 불가</span><button class="sm" data-crev>개정(새 버전) 후 수정</button></div>` : ''}
        </div>
        <div class="ev-row small" style="margin:10px 0 4px;gap:8px;flex-wrap:wrap"><span class="muted">서비스 공통 채점 지침</span> <b>${esc(svcName)}</b>${pv && pv.instruction.criterion_override ? ` <span class="ev-chip">이 기준 전용 채점 방법 사용</span>` : ''}${pv && !pv.response_format ? ' <span class="muted">· 응답 형식 설명 없음</span>' : ''}<button class="sm ghost" data-gosvc>서비스 설정에서 수정</button><button class="sm ghost" data-gorf>응답 형식 설명 수정</button></div>
        ${st.err ? errBox(st.err) : ''}
        <details class="ev-psent" data-psent ${st.open ? 'open' : ''}><summary>실제 전송 내용 <span class="muted small">system·user 전문 — 서비스 공통 채점 지침 + 이 기준의 LLM 지침 + 문항·응답 · ${k === 'bundle' ? '다중 프롬프트 문항' : '일반 문항'}</span></summary>
          <div class="ev-ppick"><label class="small">예시 문항 <select data-crow style="width:auto;max-width:100%">${list.map((x) => `<option value="${esc(x.row)}" ${st.row[k] === x.row ? 'selected' : ''}>${esc(x.id)}${x.this_version ? '' : ` (v${esc(x.versions.join(', '))}에 연결)`}${x.stored ? ' · 응답 있음' : ''}</option>`).join('') || '<option value="">이 기준이 연결된 문항 없음</option>'}</select></label>
            <span class="ev-plegend small"><span class="pp-criterion">이 기준이 정하는 부분</span><span class="pp-service">서비스 공통 채점 지침</span><span class="pp-guide">서비스 응답 형식 설명</span><span class="pp-lock">잠금</span></span></div>
          ${pv ? `<div class="muted small">예시 ${esc(pv.sample_id)} · 응답: ${esc(pv.source)} · 호출 없음</div>
          <div class="ev-plab">system <span class="muted small">(지침)</span></div>${partsHtml(pv.parts.system)}
          <div class="ev-plab">user <span class="muted small">(데이터)</span></div>${partsHtml(pv.parts.user)}` : `<div class="muted small">${list.length ? '' : `이 기준이 연결된 ${k === 'bundle' ? '다중 프롬프트' : '일반'} 문항이 없어 미리보기 생성 불가`}</div>`}</details>`;
      if (onEd) onEd(st.ed);
      { const d = box.querySelector('[data-psent]'); d.ontoggle = () => { st.open = d.open; }; }
      const q = (x) => box.querySelector(x);
      box.querySelectorAll('[data-ck]').forEach((b) => b.onclick = () => { st.kind = b.dataset.ck; load(); });
      const rs = q('[data-crow]'); if (rs) rs.onchange = () => { st.row[st.kind] = rs.value; load(); };
      box.querySelectorAll('[data-ced]').forEach((t) => t.oninput = () => { st.ed[t.dataset.ced] = t.value; st.dirty = true; if (onEd) onEd(st.ed); const sb = q('[data-csave]'); if (sb) sb.disabled = false; });
      const on = (x, fn) => { const e = q(x); if (e) e.onclick = fn; };
      on('[data-cpv]', () => { st.open = true; load(); });
      on('[data-cfill]', () => { st.ed[ik] = pv.service_instruction.edit || ''; st.dirty = true; load(); });
      on('[data-crev]', () => onRevise && onRevise());
      on('[data-gosvc]', () => { document.querySelectorAll('.ev-modal').forEach((x) => x.remove()); go('service'); });
      on('[data-gorf]', () => { document.querySelectorAll('.ev-modal').forEach((x) => x.remove()); S.scrollRf = true; go('connections'); });
      on('[data-csave]', async () => {
        try { await api('POST', P(`/criteria/${c._row}`), { ...critContract(c), ...st.ed, change_reason: c.change_reason || '' }); st.dirty = false; toast('초안에 저장 완료'); Object.assign(c, st.ed); load(); }
        catch (e) { st.err = e; draw(); }
      });
    };
    load();
  }
  // 초안 여러 개 한 번에 발행 + 연결 문항 옮기기(2026-11-24) — 화면 안에서 고르고 확인
  async function bulkPublishDialog(drafts) {
    const infos = await Promise.all(drafts.map((c) => api('GET', P(`/criteria/${c._row}/publish-info`)).catch(() => null)));
    const m = modal(`<div class="ev-head"><h3 style="margin:0">초안 일괄 발행</h3><span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      <p class="muted small"><b>대상: 평가기준 목록의 필터와 관계없이 이 서비스의 초안 ${drafts.length}개 전체</b> 발행 초안 선택(처음엔 선택 없음) · 발행 후 그 버전은 변경 불가 · 오류가 있는 초안은 선택 불가 · 같은 기준의 초안 두 버전을 함께 선택하면 문항은 마지막(높은) 버전으로 이동</p>
      <div class="ev-tablewrap"><table><thead><tr><th><input type="checkbox" data-ball aria-label="전체"></th><th>기준</th><th>작성자</th><th>확인 대상</th><th class="num">이동 문항</th></tr></thead><tbody>
      ${drafts.map((c, i) => { const f = infos[i] || { errors: [{ message: '정보 조회 실패' }], warnings: [], move: { samples: 0, from_versions: {} } }; return `<tr><td><input type="checkbox" data-brow="${esc(c._row)}" ${f.errors.length ? 'disabled' : ''}></td><td>${esc(c.name)} <span class="muted small">v${esc(c.version)}</span></td><td class="small">${esc(c.owner_display || '-')}</td>
        <td class="small">${f.errors.length ? badge('fail', `오류 ${f.errors.length}`) : f.warnings.length ? `${badge('warn', `확인 ${f.warnings.length}`)} <span class="muted">${esc(f.warnings.map((x) => x.message).join(' / ')).slice(0, 160)}</span>` : '-'}</td><td class="num">${f.move.samples}${f.move.samples ? ` <span class="muted small">(${Object.entries(f.move.from_versions).map(([v, n]) => `v${esc(v)} ${n}`).join(', ')})</span>` : ''}</td></tr>`; }).join('')}</tbody></table></div>
      <label class="chk" style="display:block;margin-top:8px"><input type="checkbox" data-bmove checked> 각 기준이 연결된 문항을 새 버전으로 이동 <span class="muted small">(같은 기준 ID의 다른 버전에 연결된 문항 → 이번 발행 버전 · 문항은 새 버전으로 저장, 과거 실행·판정은 유지)</span></label>
      <label class="chk" style="display:block"><input type="checkbox" data-back> 확인 대상이 있는 초안도 확인 후 그대로 발행</label>
      <div data-bout></div><div class="ev-row end" style="margin-top:8px"><button data-close>취소</button><button class="pri" data-bgo>선택한 초안 발행</button></div>`, { wide: true });
    const el = m.el;
    el.querySelector('[data-ball]').onchange = (e) => el.querySelectorAll('[data-brow]:not(:disabled)').forEach((x) => { x.checked = e.target.checked; });
    el.querySelector('[data-bgo]').onclick = async (e) => {
      const rows = [...el.querySelectorAll('[data-brow]:checked')].map((x) => x.dataset.brow); if (!rows.length) { toast('발행 초안 선택 필요', true); return; }
      e.target.disabled = true;
      try {
        const r = await api('POST', P('/criteria-bulk-publish'), { rows, move_samples: el.querySelector('[data-bmove]').checked, acknowledge_warnings: el.querySelector('[data-back]').checked });
        const nm = new Map(drafts.map((c) => [c._row, `${c.name} v${c.version}`]));
        el.querySelector('[data-bout]').innerHTML = `<div class="ev-note"><b>발행 ${r.published}개 · 문항 ${r.moved}개 이동</b><ul>${r.results.map((x) => `<li>${esc(nm.get(x.row) || x.row)}: ${x.ok ? `발행${x.moved ? ` · 문항 ${x.moved}개` : ''}` : `<span style="color:var(--ev-fail)">${esc(x.error)}</span>${x.need_ack ? ' — 확인 대상 확인 표시 후 재시도' : ''}`}</li>`).join('')}</ul></div>`;
        renderCriteria();
      } catch (err) { el.querySelector('[data-bout]').innerHTML = errBox(err); } finally { e.target.disabled = false; }
    };
  }
  // 기준 레코드 → 저장 본문(계약 칸만)
  // 매개변수 스키마는 없앰(2026-12-05) — 예전 기준의 스키마 필수 값은 필수 채점참고정보로 함께 보여 주고 저장한다
  const CRIT_FIELDS = ['name', 'purpose', 'category', 'method', 'pass_condition', 'fail_condition', 'review_condition', 'required_reference', 'llm_rubric', 'rule', 'hybrid_policy', 'provenance', 'owner', 'judge_instr_single', 'judge_instr_bundle'];
  function reqRefs(c) { return [...new Set([...((c && c.required_reference) || []), ...(((c && c.parameters_schema) || {}).required || [])])]; }
  const critContract = (c) => { const o = { id: c.criterion_id, version: c.version }; for (const k of CRIT_FIELDS) if (c[k] !== undefined && c[k] !== null) o[k] = c[k]; o.required_reference = reqRefs(c); return o; };
  // 개정·복제: 기존 값을 채운 편집 폼만 연다(서버에 아무것도 만들지 않음). '초안 저장'을 눌러야 생김
  async function critDerive(c, mode) {
    try { const pf = await api('GET', P(`/criteria/${c._row}/prefill?mode=${mode}`)); critEditor(null, { derive: { mode, from: c, prefill: pf.criterion } }); } catch (e) { toast(e.message, true); }
  }
  // 발행(화면 안 확인): 확인 대상 경고 + 이 기준 ID의 다른 버전에 연결된 문항 옮기기 선택
  async function publishBox(c, box, done) {
    let info; try { info = await api('GET', P(`/criteria/${c._row}/publish-info`)); } catch (e) { box.innerHTML = errBox(e); return; }
    const fv = Object.entries(info.move.from_versions).map(([v, n]) => `v${esc(v)} ${n}개`).join(' · ');
    box.innerHTML = `<div class="ev-note" style="margin-top:10px"><b>v${esc(c.version)} 발행</b> <span class="muted small">발행 후 이 버전은 변경 불가</span>
      ${info.errors.length ? errBox({ message: '발행 전 수정 필요 항목', data: { errors: info.errors } }) : ''}
      ${info.warnings.length ? `<div class="ev-warn" style="margin:6px 0"><b>발행 전 확인 대상</b><ul>${info.warnings.map((x) => `<li>${esc(x.message)}</li>`).join('')}</ul><label class="chk"><input type="checkbox" data-pack> 확인 후 그대로 발행</label></div>` : ''}
      ${info.move.samples ? `<label class="chk" style="display:block;margin:6px 0"><input type="checkbox" data-pmove checked> 이 기준이 연결된 문항 ${info.move.samples}개를 새 버전(v${esc(c.version)})으로 이동 <span class="muted small">(현재 ${fv}) · 문항은 새 버전으로 저장, 과거 실행·판정은 유지</span></label>` : '<div class="muted small" style="margin:6px 0">이동 문항 없음 — 이 기준 ID의 다른 버전에 연결된 문항 없음</div>'}
      <div class="ev-row end"><button class="sm" data-pno>취소</button><button class="sm pri" data-pyes ${info.errors.length ? 'disabled' : ''}>발행</button></div></div>`;
    box.querySelector('[data-pno]').onclick = () => { box.innerHTML = ''; };
    box.querySelector('[data-pyes]').onclick = async () => {
      const ack = box.querySelector('[data-pack]'), mv = box.querySelector('[data-pmove]');
      if (ack && !ack.checked) { toast('확인 대상 확인 표시 필요', true); return; }
      try { const r = await api('POST', P(`/criteria/${c._row}/publish`), { acknowledge_warnings: !!ack, move_samples: !!(mv && mv.checked) }); toast(`발행 완료${r.moved ? ` · 문항 ${r.moved}개를 v${c.version}으로 이동` : ''}`); done(); }
      catch (e) { box.insertAdjacentHTML('beforeend', errBox(e)); }
    };
  }
  // opts.derive = { mode: 'revise'|'clone', from: 원본 기준, prefill } — 개정·복제 폼(저장 전까지 아무것도 안 만듦, 작성자·변경 사유 필수)
  function critEditor(c, opts = {}) {
    const dv = opts.derive || null;
    if (dv) c = null;
    const x = dv ? { ...dv.prefill, criterion_id: dv.prefill.criterion_id || dv.prefill.id } : c || { criterion_id: '', version: '1.0.0', name: '', purpose: '', category: '', method: 'llm', pass_condition: '', fail_condition: '', review_condition: '', required_reference: [], provenance: '' };
    const r = x.rule || {};
    const isV2 = Number(r.version) === 2;   // 규칙 JSON v2(2026-12-02): 규칙 여러 개 — 폼 대신 JSON으로 고친다
    const title = dv ? (dv.mode === 'clone' ? `복제: ${esc(dv.from.name)} <span class="muted small">v${esc(dv.from.version)}에서 · 저장 시 새 기준 초안</span>` : `개정(새 버전): ${esc(dv.from.name)} <span class="muted small">v${esc(dv.from.version)} → v${esc(x.version)} · 저장 시 초안</span>`)
      : c ? `기준 편집: ${esc(x.name || x.criterion_id)} <span class="muted small">v${esc(x.version)} · 초안</span>` : '새 기준';
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${title}</h3><span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      ${dv ? '<div class="ev-note small">기존 값이 입력된 편집 폼 · [초안 저장] 시 새 초안 생성, [취소] 시 기록 없음</div>' : ''}
      <div class="form2">
        <div><label class="f">기준 ID <span class="hint">${dv && dv.mode === 'revise' ? '개정은 같은 ID' : '영문으로 시작'}</span></label><input data-k="id" value="${esc(x.criterion_id)}" placeholder="FACT-HOURS" ${dv && dv.mode === 'revise' ? 'readonly' : ''}></div>
        <div><label class="f">버전</label><input data-k="version" value="${esc(x.version)}"></div>
        <div><label class="f">이름</label><input data-k="name" value="${esc(x.name)}"></div>
        <div><label class="f">분류</label><input data-k="category" value="${esc(x.category)}" placeholder="사실정확성, 잘못된 전제, 채점 적절성…"></div>
      </div>
      <label class="f">목적</label><textarea data-k="purpose">${esc(x.purpose)}</textarea>
      <label class="f">판정 방식</label><select data-k="method">${Object.entries(METHOD).map(([k, l]) => `<option value="${k}" ${x.method === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <p class="muted small" style="margin:10px 0 0">조건은 체크리스트로 입력 — 한 줄이 판정조건 하나 · Enter로 다음 판정조건, 여러 줄 붙여 넣기 시 줄마다 분리</p>
      <div class="form2"><div><label class="f">통과 조건 <span class="hint">서비스가 기준을 충족함</span></label><div data-cl="pass_condition"></div></div><div><label class="f">실패 조건 <span class="hint">서비스가 기준을 위반함</span></label><div data-cl="fail_condition"></div></div></div>
      <label class="f">보류(검토) 조건</label><div data-cl="review_condition"></div>
      <label class="f">필수 채점참고정보 <span class="hint">쉼표로 구분 · 문항의 채점참고정보(문항 값 또는 데이터셋 공통 값)에 이 이름의 값이 있어야 실행 가능</span></label><input data-k="required_reference" value="${esc(reqRefs(x).join(', '))}" placeholder="facts, correct_fact">
      <div data-rulebox><h4>규칙${isV2 ? ' <span class="muted small">아래 규칙 JSON 수정 시 표에 바로 반영 · 표는 읽기 전용</span>' : ''}</h4>
        ${isV2 ? `<div data-rv></div><div class="muted small" data-rvnote></div><label class="f">규칙 JSON</label><textarea class="code" data-r2 spellcheck="false" style="min-height:260px">${esc(JSON.stringify(r, null, 2))}</textarea>` : `<div class="form2">
        <div><label class="f">연산</label><select data-r="operator">${['number_range', 'exact_match', 'contains_any', 'boolean_equals', 'all_equal', 'max_spread', 'pair_within'].map((o) => `<option value="${o}" ${r.operator === o ? 'selected' : ''}>${o}${{ all_equal: ' (일괄 판정: 모두 같음)', max_spread: ' (일괄 판정: 최고−최저 ≤ 허용)', pair_within: ' (일괄 판정: 기준 프롬프트와 차이 ≤ 허용)' }[o] || ''}</option>`).join('')}</select></div>
        <div><label class="f">데이터 경로 <span class="hint">text 또는 structured.필드</span></label><input data-r="path" value="${esc(r.path || '')}" placeholder="structured.meaning"></div>
        <div data-rop="max_spread pair_within"><label class="f">허용 차이 참고정보 칸 이름 <span class="hint">다중 프롬프트 문항 일괄 판정 전용 · 값은 채점참고정보 입력</span></label><input data-r="max_parameter_cmp" value="${esc(r.max_parameter || 'max')}"></div>
        <div data-rop="number_range"><label class="f">최소·최대 참고정보 칸 이름</label><div class="ev-row" style="flex-wrap:nowrap"><input data-r="min_parameter" value="${esc(r.min_parameter || 'min')}"><input data-r="max_parameter" value="${esc(r.max_parameter || 'max')}"></div></div>
        <div data-rop="number_range"><label class="f">끝 포함</label><label class="chk"><input type="checkbox" data-r="include_minimum" ${r.include_minimum !== false ? 'checked' : ''}> 최소 포함</label> <label class="chk"><input type="checkbox" data-r="include_maximum" ${r.include_maximum !== false ? 'checked' : ''}> 최대 포함</label></div>
        <div data-rop="exact_match boolean_equals"><label class="f">기대값 참고정보 칸 이름</label><input data-r="expected_parameter" value="${esc(r.expected_parameter || 'expected')}"></div>
        <div data-rop="contains_any"><label class="f">후보 목록 참고정보 칸 이름</label><input data-r="options_parameter" value="${esc(r.options_parameter || 'options')}"></div>
      </div><p class="muted">숫자 문자열("30")은 숫자로 미변환, 판정 불가 처리 · 필드가 없거나 자료형이 다르면 판정 불가(실패와 구별)</p>`}</div>
      <div data-llmbox><label class="f">LLM 지침(llm_rubric) <span class="hint">이 기준만의 판단 방법 — 채점 모델의 대조 대상·방법 · 응답 칸의 뜻은 연결 설정의 '응답 형식 설명'에 한 번만 입력</span></label><textarea data-k="llm_rubric">${esc(x.llm_rubric || '')}</textarea>
        <div class="form2"><div><label class="f">기준 전용 채점 방법 · 일반 문항 <span class="hint">비우면 서비스 공통 채점 지침의 편집 부분 사용</span></label><textarea class="code" data-k="judge_instr_single" placeholder="비워 두면 서비스 공통">${esc(x.judge_instr_single || '')}</textarea></div>
          <div><label class="f">기준 전용 채점 방법 · 다중 프롬프트 문항 <span class="hint">비우면 서비스 공통</span></label><textarea class="code" data-k="judge_instr_bundle" placeholder="비워 두면 서비스 공통">${esc(x.judge_instr_bundle || '')}</textarea></div></div></div>
      <div class="form2"><div><label class="f">작성자(담당자) ${dv ? '<span class="hint">필수</span>' : '<span class="hint">이 기준의 담당자(예: 작성자2)</span>'}</label><input data-k="owner" value="${esc(x.owner || (c && c.owner_display) || '')}" placeholder="작성자2"></div>
        <div><label class="f">변경 사유 ${dv ? '<span class="hint">필수</span>' : ''}</label><input data-k="change_reason" value="${esc(dv ? '' : c ? (c.change_reason || '') : '')}" placeholder="${dv ? '변경 내용과 이유' : ''}"></div></div>
      <label class="f">출처 <span class="hint">기준 생성 주체·근거</span></label><input data-k="provenance" value="${esc(x.provenance || '')}">
      <div data-out></div>
      <div class="ev-stickybar ev-row end"><button data-close>취소</button><button class="pri" data-save>초안 저장</button></div>`, { wide: true });
    const el = m.el;
    // 조건 체크리스트(2026-11-21 지시 "가": 한 줄 = 한 항목, 저장은 지금처럼 글 칸 하나에 줄바꿈으로)
    const CL = {};
    const drawCl = (k, focus) => {
      const box = el.querySelector(`[data-cl="${k}"]`), L = CL[k];
      box.innerHTML = L.map((t, i) => `<div class="ev-clrow" data-ci="${i}"><span class="muted">${i + 1}.</span><input value="${esc(t)}" placeholder="조건 한 가지" aria-label="${i + 1}번 판정조건"><button type="button" class="sm ghost" data-cup title="위로" ${i ? '' : 'disabled'}>↑</button><button type="button" class="sm ghost" data-cdn title="아래로" ${i < L.length - 1 ? '' : 'disabled'}>↓</button><button type="button" class="sm ghost" data-cdel title="삭제">✕</button></div>`).join('') + '<button type="button" class="sm" data-cadd>＋ 항목 추가</button>';
      box.querySelectorAll('[data-ci]').forEach((row) => {
        const i = Number(row.dataset.ci), inp = row.querySelector('input');
        inp.oninput = () => { L[i] = inp.value; };
        inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); L.splice(i + 1, 0, ''); drawCl(k, i + 1); } else if (e.key === 'Backspace' && !inp.value && L.length > 1) { e.preventDefault(); L.splice(i, 1); drawCl(k, Math.max(0, i - 1)); } };
        inp.onpaste = (e) => { const t = (e.clipboardData || window.clipboardData).getData('text'); if (!/\r?\n/.test(t)) return; e.preventDefault();
          const parts = t.split(/\r?\n/).map((y) => y.trim()).filter(Boolean); const head = inp.value.slice(0, inp.selectionStart), tail = inp.value.slice(inp.selectionEnd);
          parts[0] = head + parts[0]; parts[parts.length - 1] += tail; L.splice(i, 1, ...parts); drawCl(k, i + parts.length - 1); };
        row.querySelector('[data-cup]').onclick = () => { [L[i - 1], L[i]] = [L[i], L[i - 1]]; drawCl(k, i - 1); };
        row.querySelector('[data-cdn]').onclick = () => { [L[i + 1], L[i]] = [L[i], L[i + 1]]; drawCl(k, i + 1); };
        row.querySelector('[data-cdel]').onclick = () => { L.splice(i, 1); if (!L.length) L.push(''); drawCl(k, Math.min(i, L.length - 1)); };
      });
      box.querySelector('[data-cadd]').onclick = () => { L.push(''); drawCl(k, L.length - 1); };
      if (focus != null) { const f = box.querySelectorAll('[data-ci] input')[focus]; if (f) f.focus(); }
    };
    for (const k of ['pass_condition', 'fail_condition', 'review_condition']) { CL[k] = clLines(x[k]); if (!CL[k].length) CL[k].push(''); drawCl(k); }
    const sync = () => { const mth = el.querySelector('[data-k="method"]').value, op = (el.querySelector('[data-r="operator"]') || {}).value; el.querySelector('[data-rulebox]').hidden = mth === 'llm'; el.querySelector('[data-llmbox]').hidden = mth === 'rule'; el.querySelectorAll('[data-rop]').forEach((d) => d.hidden = !d.dataset.rop.split(' ').includes(op)); };
    el.querySelector('[data-k="method"]').onchange = sync; { const o = el.querySelector('[data-r="operator"]'); if (o) o.onchange = sync; } sync();
    if (isV2) {   // 규칙 표(읽기 전용): JSON을 고치면 바로 다시 그림 — 펼친 상수 목록은 유지
      const host = el.querySelector('[data-rv]'), ta = el.querySelector('[data-r2]'), ms = el.querySelector('[data-k="method"]'); let fields = [];
      const draw = () => { const open = new Set([...host.querySelectorAll('details[data-cst][open]')].map((d) => d.dataset.cst)); try { host.innerHTML = rvFromText(ta.value, { fields, method: ms.value }); } catch (e) { host.innerHTML = rvErr('규칙 표시 불가', ` · ${esc(e.message)}`); } host.querySelectorAll('details[data-cst]').forEach((d) => { if (open.has(d.dataset.cst)) d.open = true; }); rvBind(host); };
      ta.addEventListener('input', draw); ms.addEventListener('change', draw); draw();
      rvFields().then((x) => { fields = x.fields; el.querySelector('[data-rvnote]').textContent = x.note; draw(); });
    }
    el.querySelector('[data-save]').onclick = async () => {
      const g = (k) => (CL[k] ? CL[k].map((y) => y.trim()).filter(Boolean).join('\n') : el.querySelector(`[data-k="${k}"]`).value);
      const method = g('method');
      const body = { id: g('id').trim(), version: g('version').trim(), name: g('name'), purpose: g('purpose'), category: g('category'), method, pass_condition: g('pass_condition'), fail_condition: g('fail_condition'), review_condition: g('review_condition'),
        required_reference: g('required_reference').split(',').map((s) => s.trim()).filter(Boolean), provenance: g('provenance'), change_reason: g('change_reason'), owner: g('owner').trim() };
      if (method !== 'rule') { body.llm_rubric = g('llm_rubric'); body.judge_instr_single = g('judge_instr_single'); body.judge_instr_bundle = g('judge_instr_bundle'); }
      if (dv) { if (!body.owner) { el.querySelector('[data-out]').innerHTML = errBox({ message: '작성자(담당자) 입력 필요' }); return; } if (!body.change_reason.trim()) { el.querySelector('[data-out]').innerHTML = errBox({ message: '변경 사유 입력 필요' }); return; } body.derive_from = dv.from._row; body.derive_mode = dv.mode; }
      if (method !== 'llm' && isV2) {
        try { body.rule = JSON.parse(el.querySelector('[data-r2]').value); } catch (e) { el.querySelector('[data-out]').innerHTML = errBox({ message: `규칙 JSON 형식 오류: ${e.message}` }); return; }
      } else if (method !== 'llm') {
        const rv = (k) => el.querySelector(`[data-r="${k}"]`); const op = rv('operator').value;
        body.rule = { operator: op, path: rv('path').value.trim() };
        if (op === 'number_range') Object.assign(body.rule, { min_parameter: rv('min_parameter').value.trim(), max_parameter: rv('max_parameter').value.trim(), include_minimum: rv('include_minimum').checked, include_maximum: rv('include_maximum').checked });
        if (op === 'exact_match' || op === 'boolean_equals') body.rule.expected_parameter = rv('expected_parameter').value.trim();
        if (op === 'contains_any') body.rule.options_parameter = rv('options_parameter').value.trim();
        if (op === 'max_spread' || op === 'pair_within') body.rule.max_parameter = rv('max_parameter_cmp').value.trim();
      }
      try { const r = await api('POST', c ? P(`/criteria/${c._row}`) : P('/criteria'), body); const ck = r.check; m.close(); toast(ck.errors.length ? `초안 저장 완료 · 발행 전 수정 항목 ${ck.errors.length}개 있음` : dv ? `${dv.mode === 'clone' ? '복제' : '개정'} 초안 생성 완료` : '초안 저장 완료'); await renderCriteria(); if (dv) { const l = await api('GET', P('/criteria')); const nc = l.find((y) => y._row === r.row); if (nc) critView(nc); } }
      catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); }
    };
  }
  async function trialDialog(c) {
    const judges = await api('GET', O('/judges'));
    const tests = await api('GET', P(`/criterion-tests/${encodeURIComponent(c.criterion_id)}`));
    const linked = c.method === 'rule' ? [] : await api('GET', P(`/criteria/${c._row}/samples`)).catch(() => []);
    const jOpts = judges.filter((j) => !(j.config && j.config.active === false)).map((j) => `<option value="${esc(j.id)}">${esc(jdn(j))}${j.demo ? ' (모의)' : ''}</option>`).join('');
    const exRef = Object.fromEntries(reqRefs(c).map((k) => [k, '']));
    const m = modal(`<div class="ev-head"><h3 style="margin:0">시험 판정: ${esc(c.name || c.criterion_id)} <span class="muted small">v${esc(c.version)}</span></h3><span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      ${c.method !== 'rule' ? `<section class="ev-csec"><h4>연결 문항으로 시험 <span class="muted small">이 기준이 연결된 문항의 저장된 응답으로 채점 — 다중 프롬프트 문항은 응답 묶음에 다중 프롬프트 문항 지침 적용 · 채점 모델 1회 호출, 결과 미저장</span></h4>
        <div class="ev-row" style="flex-wrap:wrap;gap:6px"><select data-ls2 style="width:auto;max-width:100%">${linked.filter((x) => x.stored).map((x) => `<option value="${esc(x.row)}">${esc(x.id)}${x.bundle ? ' · 다중 프롬프트' : ' · 일반'}${x.this_version ? '' : ` (v${esc(x.versions.join(', '))}에 연결)`}</option>`).join('') || '<option value="">저장된 응답이 있는 연결 문항 없음</option>'}</select>
          <select data-lj style="width:auto">${jOpts}</select><button class="pri" data-lrun ${linked.some((x) => x.stored) ? '' : 'disabled'}>이 문항으로 시험 판정(1회 호출)</button></div><div data-lout></div></section>` : ''}
      <h4>출력 입력 시험</h4><p class="muted">담당자가 입력한 출력에 이 기준 적용 · 운영 평가 통계와 무관, LLM 기준은 채점 모델 1회 호출</p>
      <div class="form2"><div><label class="f">출력 <span class="hint">글 또는 JSON(구조화 출력)</span></label><textarea class="code" data-o style="min-height:120px"></textarea></div>
        <div><label class="f">채점참고정보 JSON <span class="hint">시험 판정 사용 값(칸 이름: 값) · 전부 채점 요청에 포함</span></label><textarea class="code" data-ref style="min-height:120px">${esc(J(exRef))}</textarea></div></div>
      <div class="ev-row"><select data-j style="width:auto">${judges.map((j) => `<option value="${esc(j.id)}">${esc(j.name)}${j.demo ? ' (모의)' : ''}</option>`).join('')}</select><button class="pri" data-run>시험 판정</button>
        <span class="sp" style="flex:1"></span><select data-exp style="width:auto"><option value="pass">기대: 통과</option><option value="fail">기대: 실패</option><option value="review_required">기대: 모호(검토 필요)</option></select><button data-save>확인 세트에 저장</button></div>
      <div data-out></div>
      <h4>라벨 확인 세트 (${tests.length}건)</h4><p class="muted">통과·실패·모호 예를 모아 기준 수정 전후 판정과 기대의 일치 확인 · 운영 통과율을 맞추기 위한 기준 변경 금지</p>
      <div class="ev-list">${tests.map((t) => `<div class="ev-item"><div class="main"><div class="t">${esc(t.label)} ${badge(t.expected, `기대 ${VK[t.expected]}`)}</div><div class="s">${esc(typeof t.output === 'string' ? t.output : JSON.stringify(t.output)).slice(0, 160)}</div></div><button class="sm ghost" data-tdel="${esc(t.id)}">삭제</button></div>`).join('') || '<div class="muted small">없음</div>'}</div>
      ${tests.length ? '<div class="ev-row end"><button data-runall>세트 전체 판정</button></div>' : ''}<div data-allout></div>`, { wide: true });
    const el = m.el;
    const lr = el.querySelector('[data-lrun]'); if (lr) lr.onclick = async () => {
      lr.disabled = true; const out = el.querySelector('[data-lout]'); out.innerHTML = '<div class="muted small">채점 중…</div>';
      try { const r = await api('POST', P(`/criteria/${c._row}/trial`), { sample_row: el.querySelector('[data-ls2]').value, judge_id: el.querySelector('[data-lj]').value });
        out.innerHTML = `<div class="ev-jd"><div class="top">${vb(r.verdict)}<span class="muted small">${esc(r.sample_id || '')} · ${r.kind === 'bundle' ? `다중 프롬프트 문항(응답 ${(r.outputs || []).length}개 묶음)` : '일반 문항'}${r.instruction ? ` · 지침 ${esc(r.instruction.name)}` : ''}${r.judge ? ` · ${esc(r.judge.name)}` : ''}</span></div><p>${esc(r.reason || '')}</p>${(r.evidence || []).length ? `<ul class="ev-ev">${r.evidence.map((x) => `<li>${x.prompt_id ? `<span class="muted">${esc(x.prompt_id)}#${esc(x.rep || 1)}</span> ` : ''}${evText(x)}</li>`).join('')}</ul>` : ''}<div class="muted small">응답: ${esc(r.source || '')}</div></div>`; }
      catch (e) { out.innerHTML = errBox(e); } finally { lr.disabled = false; }
    };
    const val = () => ({ output: el.querySelector('[data-o]').value, reference: parseJ(el.querySelector('[data-ref]').value, '채점참고정보'), judge_id: el.querySelector('[data-j]').value });
    el.querySelector('[data-run]').onclick = async (e) => { e.target.disabled = true; try { const r = await api('POST', P(`/criteria/${c._row}/trial`), val()); el.querySelector('[data-out]').innerHTML = `<div class="ev-jd"><div class="top">${vb(r.verdict)}${r.judge ? `<span class="muted">${esc(r.judge.name)} · ${esc(r.judge.model || '')}</span>` : ''}</div><p>${esc(r.reason)}</p>${(r.evidence || []).length ? `<ul class="ev-ev">${r.evidence.map((x) => `<li>${evText(x)}</li>`).join('')}</ul>` : ''}${(r.stages || []).length > 1 ? `<div class="small muted">${r.stages.map((s) => `${s.stage} ${VK[s.verdict] || s.verdict}`).join(' → ')}</div>` : ''}</div>`; } catch (err) { el.querySelector('[data-out]').innerHTML = errBox(err); } finally { e.target.disabled = false; } };
    el.querySelector('[data-save]').onclick = async () => { try { const x = val(); let out = x.output.trim(); try { if (/^[{[]/.test(out)) out = JSON.parse(out); } catch {} await api('POST', P(`/criterion-tests/${encodeURIComponent(c.criterion_id)}`), { output: out, reference: x.reference, expected: el.querySelector('[data-exp]').value, label: prompt('이 예의 이름', '') || '' }); m.close(); trialDialog(c); } catch (e) { toast(e.message, true); } };
    el.querySelectorAll('[data-tdel]').forEach((x) => x.onclick = async () => { await api('DELETE', P(`/criterion-tests/${encodeURIComponent(c.criterion_id)}/${x.dataset.tdel}`)); m.close(); trialDialog(c); });
    const ra = el.querySelector('[data-runall]'); if (ra) ra.onclick = async () => { ra.disabled = true; try { const r = await api('POST', P(`/criteria/${c._row}/tests/run`), { judge_id: el.querySelector('[data-j]').value }); el.querySelector('[data-allout]').innerHTML = `<div class="ev-note">버전 ${esc(r.version)}: 기대와 일치 <b>${r.agree}/${r.total}</b></div><div class="ev-tablewrap"><table><thead><tr><th>예</th><th>기대</th><th>판정</th><th>사유</th></tr></thead><tbody>${r.results.map((x) => `<tr><td>${esc(x.label)}</td><td>${vb(x.expected)}</td><td>${vb(x.got)} ${x.agree ? '' : badge('warn', '불일치')}</td><td class="small">${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div>`; } catch (e) { toast(e.message, true); } finally { ra.disabled = false; } };
  }

  // ================= 채점참고정보(2026-12-05 지시 — 매개변수를 없애고 채점참고정보로 합침 · JSON 대신 칸 화면) =================
  //   값 형식마다 편집기: 글·긴 글(입력칸) · 예·아니오(토글) · 숫자 · 글 목록(줄마다, 추가·삭제·순서) · 짝 목록(이름=값 두 칸 표) · 묶음 목록(묶음마다 작은 표) · 묶음(작은 표)
  //   유효값 순서: 문항·그 평가기준 → 문항·모든 평가기준 → 공통·그 평가기준 → 공통·모든 평가기준
  const RF_TYPES = { text: '글', longtext: '긴 글', bool: '예·아니오', number: '숫자', list: '글 목록', pairs: '짝 목록', choices: '선택 목록', objects: '묶음 목록', object: '묶음' };
  const RF_KINDS = { llm: 'LLM 채점 주입값', rule: '규칙 전용값' };
  const RF_SRC = { item_crit: '문항 · 이 평가기준', item: '문항 · 전체 평가기준', common_crit: '공통 · 이 평가기준', common: '공통 · 전체 평가기준', check: '당시 연결 값' };
  const rfIsObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  function rfInfer(values) {
    const vs = values.filter((v) => v !== undefined && v !== null);
    if (!vs.length) return 'text';
    if (vs.every((v) => typeof v === 'boolean')) return 'bool';
    if (vs.every((v) => typeof v === 'number')) return 'number';
    if (vs.every((v) => typeof v === 'string')) return vs.some((v) => v.length > 80 || v.includes('\n')) ? 'longtext' : 'text';
    if (vs.every((v) => Array.isArray(v) && v.every((x) => typeof x === 'string'))) { const a = vs.flat(); return a.length && a.every((x) => /^[^=\n]+=/.test(x)) ? 'pairs' : 'list'; }
    if (vs.every((v) => Array.isArray(v) && v.every(rfIsObj))) return 'objects';
    if (vs.every(rfIsObj)) return 'object';
    return 'longtext';
  }
  function rfCheck(type, v) {
    if (v === null) return null;
    switch (type) {
      case 'text': case 'longtext': return typeof v === 'string' ? null : '글이어야 함';
      case 'bool': return typeof v === 'boolean' ? null : '예 또는 아니오여야 함';
      case 'number': return typeof v === 'number' && Number.isFinite(v) ? null : '숫자여야 함';
      case 'list': return Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : '글 목록이어야 함';
      case 'pairs': return Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[^=\n]+=/.test(x)) ? null : "줄마다 이름과 값이 모두 있어야 함";
      case 'choices': return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? null : '선택 목록(이름 목록)이어야 함';
      case 'objects': return Array.isArray(v) && v.every(rfIsObj) ? null : '묶음 목록이어야 함';
      case 'object': return rfIsObj(v) ? null : '묶음이어야 함';
      default: return null;
    }
  }
  const rfField = (fields, k, v) => (fields || []).find((f) => f.key === k) || { key: k, label: k, desc: '', type: rfInfer([v]), kind: 'llm', undefined: true };
  const rfBadge = (f) => `<span class="ev-rk ${f.kind === 'rule' ? 'rule' : 'llm'}" title="${f.kind === 'rule' ? '규칙 판정 전용 · 채점 요청에 미포함' : '채점 모델 전송 채점 요청에 포함'}">${RF_KINDS[f.kind === 'rule' ? 'rule' : 'llm']}</span>${f.undefined ? '<span class="ev-rk undef" title="칸 정의가 없어 LLM 채점 주입값으로 처리 — 데이터셋 채점참고정보 화면에서 정의 가능">정의 없는 칸</span>' : ''}`;
  // 칸 도움말 툴팁(2026-12-06): 표시 이름에 마우스를 올리거나 옆 ?를 누르면 도움말(설명) · 칸 이름(키) · 구분
  const RF_FMT_KEYS = ['format_fail_types', 'format_hint_types', 'allowed_contacts', 'exclude_input_values', 'custom_formats'];
  const rfDefNote = (k) => (Object.prototype.hasOwnProperty.call(RV_FMT_DEF, k) ? `값이 없으면 기본값 적용: ${RV_FMT_DEF[k].map((x) => RV_FMT[x]).join(', ')} · 규칙에 default_types가 있으면 그 값 우선 · 모두 해제한 값을 저장하면 탐지 안 함` : '');
  const rfDefIn = (g) => { const k = Object.keys(RV_FMT_DEF).find((x) => RV_FMT_DEF[x].includes(g)); return k ? `\n값이 없을 때 기본값: ${{ format_fail_types: '바로 실패 형식', format_hint_types: 'LLM에 알릴 형식' }[k]}에 포함` : ''; };   // 선택 목록 툴팁: 이 묶음이 어느 칸의 기본값인지
  const rfDesc = (f) => `${f.desc ? `<div class="small muted">${esc(f.desc)}</div>` : ''}${rfDefNote(f.key) ? `<div class="small muted">${esc(rfDefNote(f.key))}</div>` : ''}`;
  const rfTipText = (f) => [f.desc ? String(f.desc) : '도움말 없음', ...(rfDefNote(f.key) ? [rfDefNote(f.key)] : []), `칸 이름: ${f.key}`, `구분: ${RF_KINDS[f.kind === 'rule' ? 'rule' : 'llm']}${f.undefined ? ' (정의 없는 칸)' : ''}`].join('\n');
  const rfHelp = (f) => `<span class="ev-rhelp" role="button" tabindex="0" aria-label="${esc(f.label || f.key)} 도움말" title="${esc(rfTipText(f))}" data-rtip="${esc(rfTipText(f))}">?</span>`;
  const rfName = (f) => `<b class="ev-rlabel" title="${esc(rfTipText(f))}">${esc(f.label || f.key)}</b>${rfHelp(f)}${f.label && f.label !== f.key ? ` <span class="mono small muted">${esc(f.key)}</span>` : ''}`;
  {
    let tip = null;
    const close = () => { if (tip) { tip.remove(); tip = null; } };
    const open = (el) => {
      const same = tip && tip._for === el; close(); if (same) return;
      tip = document.createElement('div'); tip.className = 'ev-rtip'; tip._for = el; tip.textContent = el.dataset.rtip || '';
      document.body.appendChild(tip);
      const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left))}px`;
      tip.style.top = `${r.bottom + 6 + h > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
    };
    document.addEventListener('click', (e) => { const el = e.target.closest('.ev-rhelp'); if (el) { e.preventDefault(); e.stopPropagation(); open(el); } else if (!e.target.closest('.ev-rtip')) close(); }, true);
    document.addEventListener('keydown', (e) => { const el = e.target && e.target.closest && e.target.closest('.ev-rhelp'); if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(el); } else if (e.key === 'Escape') close(); });
    window.addEventListener('scroll', close, true);
  }
  // 읽기 전용 보기
  function rfView(type, v) {
    if (v === undefined || v === null) return '<span class="muted">(비어 있음)</span>';
    const t = rfCheck(type, v) ? rfInfer([v]) : type;
    const LIM = 5;
    const more = (arr, f) => arr.length > LIM ? `${arr.slice(0, LIM).map(f).join('')}<details class="ev-rmore"><summary>나머지 ${arr.length - LIM}개</summary>${arr.slice(LIM).map(f).join('')}</details>` : arr.map(f).join('');
    const cellV = (x) => (typeof x === 'string' ? esc(x) : `<span class="mono">${esc(JSON.stringify(x))}</span>`);
    const mini = (o) => `<table class="ev-rmini ro"><tbody>${Object.entries(o).map(([k, x]) => `<tr><th>${esc(k)}</th><td>${cellV(x)}</td></tr>`).join('') || '<tr><td class="muted">(빈 묶음)</td></tr>'}</tbody></table>`;
    switch (t) {
      case 'bool': return v ? '예' : '아니오';
      case 'number': return esc(String(v));
      case 'text': return v === '' ? '<span class="muted">(빈 글)</span>' : esc(v);
      case 'longtext': return typeof v === 'string' ? `<div class="ev-rlong">${esc(v)}</div>` : `<pre>${esc(J(v))}</pre>`;
      case 'list': return v.length ? `<ol class="ev-rlist">${more(v, (x) => `<li>${esc(x)}</li>`)}</ol>` : '<span class="muted">(빈 목록)</span>';
      case 'pairs': return v.length ? `<table class="ev-rmini ro"><tbody>${more(v, (x) => { const i = x.indexOf('='); return `<tr><th>${esc(x.slice(0, i))}</th><td>${esc(x.slice(i + 1))}</td></tr>`; })}</tbody></table>` : '<span class="muted">(빈 목록)</span>';
      case 'choices': return v.length ? `<div class="ev-fchips">${v.map((x) => `<span title="${esc(x)}">${esc(Object.prototype.hasOwnProperty.call(RV_FMT, x) ? RV_FMT[x] : x)}</span>`).join('')}</div>` : '<span class="muted">(선택 없음 — 탐지 안 함)</span>';
      case 'objects': return v.length ? more(v, (o, i) => `<div class="ev-robj"><div class="small muted">${v.indexOf(o) + 1}번째</div>${mini(o)}</div>`) : '<span class="muted">(빈 목록)</span>';
      case 'object': return mini(v);
      default: return `<pre>${esc(J(v))}</pre>`;
    }
  }
  // 값 표(읽기 전용): {칸: 값} → 칸 이름 · 구분 · 값 (src가 있으면 어디서 온 값인지)
  function rfTable(values, fields, src, opts = {}) {
    const ks = Object.keys(values || {});
    if (!ks.length) return `<div class="muted small">${opts.empty || '없음'}</div>`;
    return `<div class="ev-rtable">${ks.map((k) => { const f = rfField(fields, k, values[k]); return `<div class="ev-rfield ro"><div class="ev-rfhead">${rfName(f)}${opts.noBadge ? '' : rfBadge(f)}${src && src[k] ? `<span class="muted small">${esc(RF_SRC[src[k]] || src[k])}</span>` : ''}</div><div class="ev-rval">${rfView(f.type, values[k])}</div></div>`; }).join('')}</div>`;
  }
  // 편집기 하나: host에 그리고 { get() — 값(형식 오류면 예외), check() — 오류 글 또는 null }
  // 추가 형식(custom_formats)의 이름·정규식 검사 — 서버 detect.customMap과 같은 조건, 입력하는 동안 바로 알림
  function rfCustomErr(list) {
    const seen = new Set();
    for (const s of list || []) {
      const i = s.indexOf('='), n = s.slice(0, i).trim(), re = s.slice(i + 1).trim();
      if (!/^[^\s=,][^=,\n]{0,59}$/.test(n)) return `추가 형식 이름은 쉼표·등호 없이 60자 이내: ${n || '(빈 이름)'}`;
      if (Object.prototype.hasOwnProperty.call(RV_FMT, n)) return `'${n}'은 내장 유형·묶음 이름이라 사용 불가`;
      if (seen.has(n)) return `이름 중복: ${n}`; seen.add(n);
      if (!re) return `'${n}' 정규식이 비어 있음`;
      try { new RegExp(re, 'gu'); } catch (e) { return `'${n}' 정규식 문법 오류: ${String(e.message).slice(0, 120)}`; }
    }
    return null;
  }
  const rfCustomNames = (list) => (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && s.indexOf('=') > 0).map((s) => s.slice(0, s.indexOf('=')).trim()).filter(Boolean);
  // 선택 목록의 저장 값 ↔ 켜진 유형: 묶음 이름 = 안의 유형 전부. 묶음이 모두 켜지면 묶음 이름으로 저장
  const rfChoiceSet = (v, groups) => new Set((v || []).flatMap((x) => { const g = groups.find((y) => y.name === x); return g ? g.types.map((t) => t.name) : [x]; }));
  const rfChoiceVal = (on, groups) => { const L = [...on], out = []; for (const g of groups) { const ts = g.types.map((t) => t.name); if (ts.every((t) => on.has(t))) out.push(g.name); else out.push(...ts.filter((t) => on.has(t))); } const all = new Set(groups.flatMap((g) => g.types.map((t) => t.name))); return [...out, ...L.filter((x) => !all.has(x))]; };
  // opts: { key, formats(GET reference의 formats), custom() → 지금 추가 형식 이름 }
  function rfEditor(host, type, value, onChange, opts = {}) {
    const cellOf = (x) => ({ k: '', s: typeof x === 'string' ? x : JSON.stringify(x), j: typeof x !== 'string' });
    const cells = (o) => Object.entries(o || {}).map(([k, x]) => ({ ...cellOf(x), k }));
    let t = type;
    if (value !== undefined && value !== null && rfCheck(t, value)) t = 'json';
    const V = { all: false };
    let st;
    switch (t) {
      case 'bool': st = !!value; break;
      case 'number': st = value == null ? '' : String(value); break;
      case 'list': st = Array.isArray(value) ? [...value] : []; break;
      case 'pairs': st = (Array.isArray(value) ? value : []).map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }); break;
      case 'objects': st = (Array.isArray(value) ? value : []).map(cells); break;
      case 'choices': st = Array.isArray(value) ? [...value] : []; break;
      case 'object': st = cells(value); break;
      case 'json': st = JSON.stringify(value, null, 2); break;
      default: st = value == null ? '' : String(value);
    }
    const LIM = 5;
    const more = (n) => (n > LIM && !V.all ? `<button class="sm ghost" data-rall>나머지 ${n - LIM}개 보기</button>` : '');
    const vis = (a) => (V.all ? a : a.slice(0, LIM));
    const mv = (i, n) => `<span class="ev-rbtn"><button type="button" class="sm ghost" data-rup="${i}" ${i ? '' : 'disabled'} title="위로">↑</button><button type="button" class="sm ghost" data-rdn="${i}" ${i < n - 1 ? '' : 'disabled'} title="아래로">↓</button><button type="button" class="sm ghost" data-rdel="${i}">삭제</button></span>`;
    const objT = (cs, oi) => `<table class="ev-rmini"><tbody>${cs.map((c, j) => `<tr><td><input data-rok="${oi}|${j}" value="${esc(c.k)}" placeholder="이름" aria-label="이름"></td><td><input data-rov="${oi}|${j}" value="${esc(c.s)}" placeholder="값" aria-label="값"${c.j ? ' class="code" title="글이 아닌 값 — JSON 입력"' : ''}></td><td><button type="button" class="sm ghost" data-rodel="${oi}|${j}">삭제</button></td></tr>`).join('')}</tbody></table><button type="button" class="sm ghost" data-roadd="${oi}">이름 추가</button>`;
    let err = null;
    function draw() {
      let h;
      if (t === 'text') h = `<input data-rv value="${esc(st)}">`;
      else if (t === 'longtext') h = `<textarea data-rv style="min-height:80px">${esc(st)}</textarea>`;
      else if (t === 'number') h = `<input type="number" step="any" data-rv value="${esc(st)}" style="max-width:200px">`;
      else if (t === 'bool') h = `<label class="ev-toggle"><input type="checkbox" data-rb ${st ? 'checked' : ''}><span class="knob"></span><span>${st ? '예' : '아니오'}</span></label>`;
      else if (t === 'list') h = `${vis(st).map((x, i) => `<div class="ev-rrow"><span class="muted small">${i + 1}.</span><input data-rli="${i}" value="${esc(x)}">${mv(i, st.length)}</div>`).join('')}${more(st.length)}<button type="button" class="sm" data-radd>줄 추가</button>`;
      else if (t === 'pairs') h = `<table class="ev-rmini"><thead><tr><th>이름</th><th>${opts.key === 'custom_formats' ? '정규식' : '값'}</th><th></th></tr></thead><tbody>${vis(st).map((p, i) => `<tr><td><input data-rpn="${i}" value="${esc(p[0])}" aria-label="이름"></td><td><input data-rpv="${i}" value="${esc(p[1])}" aria-label="값"></td><td>${mv(i, st.length)}</td></tr>`).join('')}</tbody></table>${more(st.length)}<button type="button" class="sm" data-radd>짝 추가</button>`;
      else if (t === 'choices') {
        const G = ((opts.formats || {}).groups || []), on = rfChoiceSet(st, G), cust = [...new Set(opts.custom ? opts.custom() : [])], builtin = new Set(G.flatMap((g) => g.types.map((x) => x.name))), lost = [...on].filter((x) => !builtin.has(x) && !cust.includes(x));
        const tip = (x, g) => { const s = (x.help ? `${x.help[0]}\n걸리는 예: ${x.help[1]}\n걸리지 않는 예: ${x.help[2]}` : x.tip) + (g ? rfDefIn(g.name) : ''); return `<span class="ev-rhelp" role="button" tabindex="0" aria-label="${esc(x.label)} 도움말" title="${esc(s)}" data-rtip="${esc(s)}">?</span>`; };
        const one = (n, label, extra = '') => `<div class="ev-fopt"><label><input type="checkbox" data-rch="${esc(n)}" ${on.has(n) ? 'checked' : ''}><span>${esc(label)}</span></label>${extra}</div>`;
        const gtip = (g) => `${g.label} · ${g.types.map((x) => x.label).join(', ')} 전체\n걸리는 예: ${g.types[0].help[1]}\n걸리지 않는 예: ${g.types[0].help[2]}`;
        h = `<div class="ev-fgrid">${G.map((g) => `<div class="ev-fgroup"><div class="ev-fopt head"><label><input type="checkbox" data-rcg="${esc(g.name)}" ${g.types.every((x) => on.has(x.name)) ? 'checked' : ''}><b>${esc(g.label)}</b></label>${tip({ label: g.label, tip: gtip(g) }, g)}</div>${g.types.map((x) => one(x.name, x.label, tip(x, g))).join('')}</div>`).join('')}
          ${cust.length || lost.length ? `<div class="ev-fgroup"><div class="ev-fopt head"><b>추가 형식</b></div>${cust.map((n) => one(n, n, tip({ label: n, tip: `'추가 형식' 칸에 입력한 정규식에 맞는 값\n걸리는 예·걸리지 않는 예: 아래 형식 탐지 시험에서 확인` }))).join('')}${lost.map((n) => one(n, n, '<span class="small" style="color:var(--ev-fail)">없는 이름 — 해제 필요</span>')).join('')}</div>` : ''}</div>${on.size ? '' : '<div class="small muted">선택 없음 — 이대로 저장하면 탐지 안 함</div>'}`;
      }
      else if (t === 'objects') h = `${vis(st).map((o, i) => `<div class="ev-robj"><div class="ev-row"><span class="small muted">${i + 1}번째 묶음</span><span class="sp" style="flex:1"></span>${mv(i, st.length)}</div>${objT(o, i)}</div>`).join('')}${more(st.length)}<button type="button" class="sm" data-radd>묶음 추가</button>`;
      else if (t === 'object') h = objT(st, 0);
      else h = `<div class="small" style="color:var(--ev-fail)">저장된 값이 칸 형식(${esc(RF_TYPES[type] || type)})과 불일치로 JSON 표시 · 형식에 맞게 수정 후 저장 가능</div><textarea class="code" data-rv style="min-height:90px">${esc(st)}</textarea>`;
      host.innerHTML = `${h}<div class="ev-rerr" data-rerr>${err ? esc(err) : ''}</div>`;
      if (t === 'choices') for (const g of ((opts.formats || {}).groups || [])) { const x = host.querySelector(`[data-rcg="${g.name}"]`), n = g.types.filter((y) => rfChoiceSet(st, opts.formats.groups).has(y.name)).length; if (x) x.indeterminate = n > 0 && n < g.types.length; }
    }
    const objOf = (cs, where) => { const o = {}; for (const c of cs) { const k = c.k.trim(); if (!k && c.s === '') continue; if (!k) throw new Error(`${where}이름이 빈 줄이 있음`); if (Object.prototype.hasOwnProperty.call(o, k)) throw new Error(`${where}이름 '${k}'이(가) 중복`); let v = c.s; if (c.j) { try { v = JSON.parse(c.s); } catch { throw new Error(`${where}'${k}' 값의 JSON 형식 오류`); } } o[k] = v; } return o; };
    function get() {
      switch (t) {
        case 'text': case 'longtext': return st;
        case 'bool': return st;
        case 'number': { if (String(st).trim() === '') throw new Error('숫자 입력 필요'); const n = Number(st); if (!Number.isFinite(n)) throw new Error('숫자여야 함'); return n; }
        case 'list': return [...st];
        case 'choices': { const G = (opts.formats || {}).groups || [], ok = new Set([...G.flatMap((g) => [g.name, ...g.types.map((x) => x.name)]), ...(opts.custom ? opts.custom() : [])]), bad = G.length ? st.filter((x) => !ok.has(x)) : []; if (bad.length) throw new Error(`없는 이름: ${bad.join(', ')}`); return [...st]; }
        case 'pairs': { const L = st.map(([n, v], i) => { if (!n.trim()) throw new Error(`${i + 1}번째 짝: 이름이 비어 있음`); if (/[=\n]/.test(n)) throw new Error(`${i + 1}번째 짝: 이름에 '='나 줄바꿈 입력 불가`); return `${n}=${v}`; }), m = opts.key === 'custom_formats' ? rfCustomErr(L) : null; if (m) throw new Error(m); return L; }
        case 'objects': return st.map((cs, i) => objOf(cs, `${i + 1}번째 묶음: `));
        case 'object': return objOf(st, '');
        default: { let v; try { v = JSON.parse(st); } catch { throw new Error('JSON 형식 오류'); } const m = rfCheck(type, v); if (m) throw new Error(`칸 형식(${RF_TYPES[type] || type})과 불일치: ${m}`); return v; }
      }
    }
    function check() { try { get(); err = null; } catch (e) { err = e.message; } const x = host.querySelector('[data-rerr]'); if (x) x.textContent = err || ''; return err; }
    host.oninput = (e) => {
      const d = e.target.dataset;
      if ('rv' in d) st = e.target.value;
      else if ('rli' in d) st[+d.rli] = e.target.value;
      else if ('rpn' in d) st[+d.rpn][0] = e.target.value;
      else if ('rpv' in d) st[+d.rpv][1] = e.target.value;
      else if ('rok' in d || 'rov' in d) { const [i, j] = (d.rok || d.rov).split('|').map(Number); const cs = t === 'object' ? st : st[i]; if ('rok' in d) cs[j].k = e.target.value; else cs[j].s = e.target.value; }
      else return;
      if (err || opts.key === 'custom_formats') check(); if (onChange) onChange();
    };
    host.onchange = (e) => { const d = e.target.dataset;
      if ('rch' in d || 'rcg' in d) { const G = (opts.formats || {}).groups || [], on = rfChoiceSet(st, G); for (const n of 'rcg' in d ? G.find((g) => g.name === d.rcg).types.map((x) => x.name) : [d.rch]) { if (e.target.checked) on.add(n); else on.delete(n); } st = rfChoiceVal(on, G); err = null; draw(); const f = host.querySelector('rcg' in d ? `[data-rcg="${CSS.escape(d.rcg)}"]` : `[data-rch="${CSS.escape(d.rch)}"]`); if (f) f.focus(); if (onChange) onChange(); return; }
      if ('rb' in e.target.dataset) { st = e.target.checked; draw(); if (onChange) onChange(); } };
    host.onclick = (e) => {
      const b = e.target.closest('button'); if (!b || !host.contains(b)) return;
      const d = b.dataset;
      if ('rall' in d) V.all = true;
      else if ('radd' in d) { if (t === 'list') st.push(''); else if (t === 'pairs') st.push(['', '']); else if (t === 'objects') st.push(st.length ? st[st.length - 1].map((c) => ({ k: c.k, s: '', j: false })) : [{ k: '', s: '', j: false }]); V.all = true; }
      else if ('rdel' in d) st.splice(+d.rdel, 1);
      else if ('rup' in d) { const i = +d.rup; st.splice(i - 1, 0, st.splice(i, 1)[0]); }
      else if ('rdn' in d) { const i = +d.rdn; st.splice(i + 1, 0, st.splice(i, 1)[0]); }
      else if ('roadd' in d) (t === 'object' ? st : st[+d.roadd]).push({ k: '', s: '', j: false });
      else if ('rodel' in d) { const [i, j] = d.rodel.split('|').map(Number); (t === 'object' ? st : st[i]).splice(j, 1); }
      else return;
      e.preventDefault(); draw(); if (onChange) onChange();
    };
    draw();
    return { get, check, names: () => (t === 'pairs' ? st.map((p) => p[0].trim()).filter(Boolean) : []), refresh: () => { if (t === 'choices') { if (err) check(); draw(); } } };
  }
  const rfEmpty = (type) => ({ bool: false, number: 0, list: [], pairs: [], choices: [], objects: [], object: {} }[type] ?? '');
  // 값 묶음 편집(칸마다 줄): 한 '자리'(문항·모든 평가기준, 문항·평가기준 X, 공통…)의 {칸: 값}을 편집. 줄 추가·삭제
  //   opts: { fields, values, w, onChange, addLabel } → { el, get() → {values, errors[]}, keys() }
  function rfGroup(opts) {
    const el = document.createElement('div'); el.className = 'ev-rgroup-body';
    const rows = [];
    const list = document.createElement('div'); el.appendChild(list);
    const addRow = (k, v) => {
      const f = rfField(opts.fields, k, v);
      const r = document.createElement('div'); r.className = 'ev-rfield';
      r.innerHTML = `<div class="ev-rfhead">${rfName(f)}${rfBadge(f)}<span class="muted small">${esc(RF_TYPES[f.type] || f.type)}</span><span class="sp" style="flex:1"></span>${opts.w ? '<button type="button" class="sm ghost" data-rrm>이 값 삭제</button>' : ''}</div>${rfDesc(f)}<div data-host></div>`;
      list.appendChild(r);
      const row = { k, f, r, ed: null };
      if (opts.w) row.ed = rfEditor(r.querySelector('[data-host]'), f.type, v, () => { if (k === 'custom_formats' && opts.onFormats) opts.onFormats(); if (opts.onChange) opts.onChange(); }, { key: k, formats: opts.formats, custom: opts.custom });
      else { r.querySelector('[data-host]').innerHTML = rfView(f.type, v); row.v = v; }
      const rm = r.querySelector('[data-rrm]'); if (rm) rm.onclick = () => { rows.splice(rows.indexOf(row), 1); r.remove(); drawAdd(); if (k === 'custom_formats' && opts.onFormats) opts.onFormats(); if (opts.onChange) opts.onChange(); };
      rows.push(row);
    };
    for (const [k, v] of Object.entries(opts.values || {})) addRow(k, v);
    const add = document.createElement('div'); add.className = 'ev-row ev-radd'; el.appendChild(add);
    function drawAdd() {
      if (!opts.w) { add.innerHTML = rows.length ? '' : '<span class="muted small">값 없음</span>'; return; }
      const free = (opts.fields || []).filter((f) => !rows.some((r) => r.k === f.key));
      add.innerHTML = `${rows.length ? '' : '<span class="muted small">값 없음</span>'}<select data-rnew style="width:auto;max-width:100%"><option value="">${esc(opts.addLabel || '칸 선택…')}</option>${free.map((f) => `<option value="${esc(f.key)}">${esc(f.label || f.key)}${f.label && f.label !== f.key ? ` (${esc(f.key)})` : ''} · ${esc(RF_TYPES[f.type] || f.type)}</option>`).join('')}<option value="__new">새 칸(이름 직접 입력)…</option></select><button type="button" class="sm" data-radd2>값 추가</button>`;
      add.querySelector('[data-radd2]').onclick = () => {
        let k = add.querySelector('[data-rnew]').value; if (!k) return toast('추가 칸 선택', true);
        if (k === '__new') { k = (prompt('새 칸 이름(영문으로 시작, 영문·숫자·_)') || '').trim(); if (!k) return; if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(k)) return toast('칸 이름은 영문으로 시작하는 영문·숫자·_ 80자 이내', true); if (rows.some((r) => r.k === k)) return toast('이미 있는 칸', true); }
        const f = rfField(opts.fields, k);
        addRow(k, rfEmpty(f.type)); drawAdd(); if (opts.onChange) opts.onChange();
      };
    }
    drawAdd();
    return {
      el,
      keys: () => rows.map((r) => r.k),
      customNames: () => rows.filter((r) => r.k === 'custom_formats').flatMap((r) => (r.ed ? r.ed.names() : rfCustomNames(r.v))),
      refreshChoices: () => rows.forEach((r) => r.ed && r.ed.refresh()),
      get() {
        const values = {}, errors = [];
        for (const r of rows) {
          if (!r.ed) { values[r.k] = r.v; continue; }
          const e = r.ed.check(); if (e) { errors.push(`${r.f.label || r.k}: ${e}`); continue; }
          const v = r.ed.get(); const m = r.f.undefined ? null : rfCheck(r.f.type, v);
          if (m) { errors.push(`${r.f.label || r.k}: ${m}`); continue; }
          values[r.k] = v;
        }
        return { values, errors };
      },
    };
  }
  // 유효값(화면 계산 — 서버 refs.effective와 같은 순서)
  function rfEffective(itemAll, itemBy, common, cid) {
    const layers = [['item_crit', (itemBy || {})[cid] || {}], ['item', itemAll || {}], ['common_crit', ((common || {}).by || {})[cid] || {}], ['common', (common || {}).all || {}]];
    const values = {}, src = {};
    for (const i of [1, 0, 2, 3]) for (const k of Object.keys(layers[i][1])) if (!(k in values)) { for (const [n, m] of layers) if (Object.prototype.hasOwnProperty.call(m, k) && m[k] !== undefined) { values[k] = m[k]; src[k] = n; break; } }
    return { values, src };
  }
  const rfSplit = (values, fields) => { const llm = {}, rule = {}; for (const [k, v] of Object.entries(values || {})) (rfField(fields, k, v).kind === 'rule' ? rule : llm)[k] = v; return { llm, rule }; };
  const rfSplitHtml = (values, fields, src) => { const sp = rfSplit(values, fields); return `<div class="ev-rsplit"><div><h5>${RF_KINDS.llm} <span class="muted small">${Object.keys(sp.llm).length}개 · 채점 요청에 포함</span></h5>${rfTable(sp.llm, fields, src, { noBadge: true })}</div><div><h5>${RF_KINDS.rule} <span class="muted small">${Object.keys(sp.rule).length}개 · 규칙 판정만 사용</span></h5>${rfTable(sp.rule, fields, src, { noBadge: true })}</div></div>`; };

  // 실행 결과의 문항 화면: 평가기준마다 판정에 쓴 값(LLM 채점 주입값 · 규칙 전용값). 이날 전 실행은 '당시 채점참고정보'(나눔 없음, 읽기 전용)
  function rfRunHtml(d) {
    const fields = d.ref_fields || [], rv = d.ref_view || [];
    const head = d.ref_legacy ? '당시 채점참고정보' : '채점참고정보';
    const note = d.ref_legacy ? '실행 당시 문항에 저장된 값 · 읽기 전용 · 대상 서비스 미전송' : '판정 사용 값 · 대상 서비스 미전송';
    const body = !rv.length ? rfTable(d.sample.reference || {}, fields, null, { noBadge: !!d.ref_legacy })
      : rv.map((c) => `<h5>${esc(ctext(c.criterion_id, String(c.criterion_key).split('@')[1]))}</h5>${d.ref_legacy ? rfTable(c.llm, [], c.src, { noBadge: true }) : rfSplitHtml({ ...c.llm, ...c.rule }, fields, c.src)}`).join('');
    return `<details style="margin-top:8px"><summary>${head} <span class="muted small">${note}</span></summary>${body}</details>`;
  }
  // 문항 편집 창의 채점참고정보: 문항 값만 편집(모든 평가기준 · 평가기준별) + 공통에서 온 값(접힘, 읽기 전용) + 평가기준 골라 유효값 보기
  //   ctx: { box, ref(GET datasets/:id/reference), reference, byCrit, linked() → [{id, name}], w, openCommon() }
  function rfItemEditor(ctx) {
    const { box, ref } = ctx; const fields = ref.fields || [], common = ref.common || { all: {}, by: {} };
    const cname2 = (cid) => { const x = ctx.linked().find((y) => y.id === cid) || (ref.criteria || []).find((y) => y.id === cid); return x ? x.name : cid; };
    box.innerHTML = `<div class="ev-head"><h4 style="margin:0">채점참고정보 · 문항 값</h4><span class="muted small">정답·근거·판정 사용 값 · 대상 서비스 미전송</span></div>
      <div class="ev-rgroup" data-gall><div class="ev-rghead"><b>전체 평가기준</b><span class="muted small">모든 평가기준 판정에 적용</span></div></div>
      <div data-gby></div>
      ${ctx.w ? '<div class="ev-row" data-gadd style="margin-top:6px"></div>' : ''}
      <details class="ev-rcommon" data-gcom><summary>공통에서 온 값 <span class="muted small">데이터셋 공통 채점참고정보 · 읽기 전용</span></summary><div data-gcomb></div></details>
      <div class="ev-reff"><div class="ev-row"><b>판정 사용 값 보기</b><select data-geff style="width:auto;max-width:100%"></select><span class="muted small">선택 평가기준 판정 시 값(편집 중 내용 반영)</span></div><div data-geffb></div></div>
      <details style="margin-top:6px"><summary class="small">JSON 원문 보기(읽기 전용)</summary><pre data-gjson class="small"></pre></details>`;
    const onChange = debounce(() => drawEff(), 300);
    const groups = [], fopt = { formats: ref.formats, custom: () => [...new Set([...((ref.formats || {}).custom || []), ...groups.flatMap((g) => g.customNames())])], onFormats: () => groups.forEach((g) => g.refreshChoices()) };   // 선택 목록: 이 데이터셋의 추가 형식 + 지금 편집 중인 문항 값
    const gAll = rfGroup({ ...fopt, fields, values: ctx.reference || {}, w: ctx.w, onChange, addLabel: '전체 평가기준 적용 칸 선택…' });
    groups.push(gAll); fopt.onFormats(); box.querySelector('[data-gall]').appendChild(gAll.el);
    const by = new Map();
    const byBox = box.querySelector('[data-gby]');
    const addBy = (cid, values) => {
      const g = document.createElement('div'); g.className = 'ev-rgroup';
      g.innerHTML = `<div class="ev-rghead"><b>이 평가기준에만: ${esc(cname2(cid))}</b><span class="muted small">이 평가기준 판정 시 같은 칸의 다른 값보다 우선 적용</span><span class="sp" style="flex:1"></span>${ctx.w ? '<button type="button" class="sm ghost" data-gdel>이 평가기준 값 전체 삭제</button>' : ''}</div>`;
      const gr = rfGroup({ ...fopt, fields, values, w: ctx.w, onChange, addLabel: '이 평가기준 전용 칸 선택…' });
      g.appendChild(gr.el); byBox.appendChild(g); by.set(cid, gr); groups.push(gr); fopt.onFormats();
      const d = g.querySelector('[data-gdel]'); if (d) d.onclick = () => { by.delete(cid); groups.splice(groups.indexOf(gr), 1); fopt.onFormats(); g.remove(); drawGAdd(); onChange(); };
    };
    for (const [cid, vals] of Object.entries(ctx.byCrit || {})) addBy(cid, vals);
    function drawGAdd() {
      const x = box.querySelector('[data-gadd]'); if (!x) return;
      const free = ctx.linked().filter((c) => !by.has(c.id));
      x.innerHTML = free.length ? `<select data-gnew style="width:auto;max-width:100%">${free.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select><button type="button" class="sm" data-gnewb>평가기준별 값 추가</button>` : '<span class="muted small">연결된 평가기준마다 평가기준별 값 자리 있음</span>';
      const b = x.querySelector('[data-gnewb]'); if (b) b.onclick = () => { addBy(x.querySelector('[data-gnew]').value, {}); drawGAdd(); drawEff(); };
    }
    drawGAdd();
    function current() { const a = gAll.get(), out = { reference: a.values, byCrit: {}, errors: a.errors.map((e) => `전체 평가기준 · ${e}`) }; for (const [cid, g] of by) { const r = g.get(); if (Object.keys(r.values).length) out.byCrit[cid] = r.values; out.errors.push(...r.errors.map((e) => `${cname2(cid)} · ${e}`)); } return out; }
    function drawCommon() {
      const lk = ctx.linked();
      const parts = [`<h5>전체 평가기준</h5>${rfTable(common.all, fields, null, { empty: '없음' })}`];
      for (const c of lk) if (Object.keys(common.by[c.id] || {}).length) parts.push(`<h5>${esc(c.name)} 평가기준만</h5>${rfTable(common.by[c.id], fields)}`);
      const n = Object.keys(common.all).length + lk.reduce((s, c) => s + Object.keys(common.by[c.id] || {}).length, 0);
      box.querySelector('[data-gcom] summary').innerHTML = `공통에서 온 값 ${n}개 <span class="muted small">데이터셋 공통 채점참고정보 · 읽기 전용</span>`;
      box.querySelector('[data-gcomb]').innerHTML = `${parts.join('')}<div class="ev-row" style="margin-top:6px"><span class="muted small">같은 칸이 문항 값에 있으면 문항 값 우선 적용</span><span class="sp" style="flex:1"></span>${ctx.openCommon ? '<button type="button" class="sm" data-gopen>공통 채점참고정보 화면에서 수정</button>' : ''}</div>`;
      const o = box.querySelector('[data-gopen]'); if (o) o.onclick = () => ctx.openCommon();
    }
    function drawEff() {
      const sel = box.querySelector('[data-geff]'), lk = ctx.linked(), cur = sel.value;
      sel.innerHTML = lk.map((c) => `<option value="${esc(c.id)}" ${c.id === cur ? 'selected' : ''}>${esc(c.name)}</option>`).join('') || '<option value="">연결된 평가기준 없음</option>';
      const st = current();
      box.querySelector('[data-gjson]').textContent = JSON.stringify({ reference: st.reference, reference_by_criterion: st.byCrit }, null, 2);
      if (!sel.value) { box.querySelector('[data-geffb]').innerHTML = '<div class="muted small">평가기준 연결 시 판정 사용 값 표시</div>'; return; }
      const e = rfEffective(st.reference, st.byCrit, common, sel.value);
      box.querySelector('[data-geffb]').innerHTML = rfSplitHtml(e.values, fields, e.src);
    }
    box.querySelector('[data-geff]').onchange = drawEff;
    drawCommon(); drawEff();
    return { get: current, refresh: () => { drawGAdd(); drawCommon(); drawEff(); } };
  }

  // 데이터셋 [채점참고정보] 탭: 칸 정의 표(구분은 표에서 바로 바꿈) + 공통 값(값마다 적용 평가기준)
  async function rfDatasetView(host, dsId, onBack) {
    let R;
    try { R = await api('GET', P(`/datasets/${encodeURIComponent(dsId)}/reference`)); } catch (e) { host.innerHTML = errBox(e); return; }
    const w = perm('write');
    const F = R.fields.map((f) => ({ ...f }));
    let dirty = false;
    const crits = R.criteria || [];
    const cn = (cid) => (crits.find((c) => c.id === cid) || {}).name || cid;
    const hasFmt = !!R.formats && R.fields.some((f) => RF_FMT_KEYS.includes(f.key));
    host.innerHTML = `<div class="ev-card"><div class="ev-head"><h3 style="margin:0">채점참고정보 칸 <span class="muted small">${F.length}개</span></h3><span class="sp" style="flex:1"></span>${w && (R.formats || {}).fields && R.formats.fields.some((x) => !F.some((f) => f.key === x.key)) ? '<button class="sm" data-ffmt title="바로 실패 형식 · LLM에 알릴 형식 · 정상 연락처 · 질문 값 제외 · 추가 형식 정의를 한 번에 추가(값은 넣지 않음)">형식 탐지 칸 추가</button>' : ''}${w ? '<button class="sm" data-fadd>칸 추가</button><button class="pri sm" data-fsave disabled>칸 정의 저장</button>' : ''}</div>
        <p class="muted small" style="margin:4px 0 8px">${RF_KINDS.llm} = 채점 모델에 전송하는 채점 요청에 포함 · ${RF_KINDS.rule} = 규칙 판정만 사용 · 채점 요청에 미포함 · 정의 없는 칸은 ${RF_KINDS.llm}으로 처리</p>
        <div class="ev-tablewrap"><table class="ev-rftable"><thead><tr><th>칸</th><th>표시 이름</th><th>설명</th><th>값 형식</th><th>구분</th><th>사용 문항</th><th>공통 값</th>${w ? '<th></th>' : ''}</tr></thead><tbody data-ftb></tbody></table></div><div data-fout></div></div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">공통 채점참고정보</h3><span class="muted small">이 데이터셋의 모든 문항에 한 번에 적용 · 문항에 같은 칸이 있으면 문항 값 우선</span><span class="sp" style="flex:1"></span>${w ? '<button class="pri sm" data-csave>공통 값 저장</button>' : ''}</div>
        <div data-clist></div>${hasFmt ? `<div class="ev-fsec"><h4>형식 탐지</h4><div class="ev-fcols"><div data-flist></div><div class="ev-ftest" data-ftest></div></div></div>` : ''}${w ? '<div class="ev-row" data-cadd style="margin-top:8px"></div>' : ''}<div data-cout></div>
        <details style="margin-top:8px"><summary class="small">JSON 원문 보기(읽기 전용)</summary><pre class="small">${esc(JSON.stringify(R.common, null, 2))}</pre></details></div>`;
    const q = (s) => host.querySelector(s);
    const setDirty = () => { dirty = true; const b = q('[data-fsave]'); if (b) b.disabled = false; };
    const fitDesc = (x) => { x.style.height = 'auto'; x.style.height = `${Math.max(x.scrollHeight + 2, 40)}px`; };
    function drawFields() {
      q('[data-ftb]').innerHTML = F.map((f, i) => `<tr data-fi="${i}"><td><b class="ev-rlabel" title="${esc(rfTipText(f))}">${esc(f.label || f.key)}</b>${rfHelp(f)}<div class="mono small muted">${esc(f.key)}</div>${f.undefined ? '<div><span class="ev-rk undef">정의 없는 칸</span></div>' : ''}</td>
        <td>${w ? `<input data-ff="label" value="${esc(f.label || '')}" placeholder="${esc(f.key)}">` : esc(f.label || '')}</td>
        <td>${w ? `<textarea data-ff="desc" class="ev-rdesc" rows="2" placeholder="값의 의미">${esc(f.desc || '')}</textarea>` : `<span class="small">${esc(f.desc || '')}</span>`}${rfDefNote(f.key) ? `<div class="small muted">${esc(rfDefNote(f.key))}</div>` : ''}</td>
        <td>${w ? `<select data-ff="type">${Object.entries(RF_TYPES).map(([k, l]) => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>` : esc(RF_TYPES[f.type] || f.type)}</td>
        <td>${w ? `<select data-ff="kind" class="ev-rkind ${f.kind === 'rule' ? 'rule' : 'llm'}">${Object.entries(RF_KINDS).map(([k, l]) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>` : rfBadge(f)}</td>
        <td class="num">${f.item_samples || 0}</td><td>${f.in_common ? '있음' : '<span class="muted">-</span>'}</td>
        ${w ? `<td>${!f.item_samples && !f.in_common ? '<button class="sm ghost" data-fdel>삭제</button>' : ''}</td>` : ''}</tr>`).join('') || `<tr><td colspan="8" class="muted">칸 없음${w ? ' — [칸 추가]로 생성' : ''}</td></tr>`;
      host.querySelectorAll('[data-fi]').forEach((tr) => {
        const f = F[Number(tr.dataset.fi)];
        tr.querySelectorAll('[data-ff]').forEach((x) => { x.oninput = x.onchange = () => { f[x.dataset.ff] = x.value; if (x.dataset.ff === 'kind') x.className = `ev-rkind ${x.value}`; if (x.dataset.ff === 'desc') fitDesc(x); setDirty(); }; });
        tr.querySelectorAll('textarea[data-ff="desc"]').forEach(fitDesc);   // 설명 길이에 맞춰 늘어남(2026-12-06)
        const d = tr.querySelector('[data-fdel]'); if (d) d.onclick = () => { F.splice(F.indexOf(f), 1); drawFields(); setDirty(); };
      });
    }
    drawFields();
    const on = (s, fn) => { const x = q(s); if (x) x.onclick = fn; };
    on('[data-ffmt]', () => {
      const add = R.formats.fields.filter((x) => !F.some((f) => f.key === x.key)); F.push(...add.map((x) => ({ ...x, item_samples: 0, in_common: false })));
      drawFields(); setDirty(); q('[data-ffmt]').remove(); toast(`칸 ${add.length}개 추가 — [칸 정의 저장] 필요`); q('[data-ftb]').lastElementChild.scrollIntoView({ block: 'center' });
    });
    on('[data-fadd]', () => {
      const k = (prompt('새 칸 이름(영문으로 시작, 영문·숫자·_)') || '').trim(); if (!k) return;
      if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(k)) return toast('칸 이름은 영문으로 시작하는 영문·숫자·_ 80자 이내', true);
      if (F.some((f) => f.key === k)) return toast('이미 있는 칸', true);
      F.push({ key: k, label: k, desc: '', type: 'text', kind: 'llm', item_samples: 0, in_common: false }); drawFields(); setDirty();
    });
    on('[data-fsave]', async () => {
      try { await api('POST', P(`/datasets/${encodeURIComponent(dsId)}/reference`), { fields: F.map((f) => ({ key: f.key, label: f.label, desc: f.desc, type: f.type, kind: f.kind })) }); dirty = false; toast('칸 정의 저장 완료'); rfDatasetView(host, dsId, onBack); }
      catch (e) { q('[data-fout]').innerHTML = errBox(e); }
    });
    // 공통 값: 칸 × 적용 평가기준 하나가 한 줄
    const entries = [];
    const cl = q('[data-clist]');
    // 형식 탐지: 선택 목록의 추가 형식 이름은 저장된 것(문항 값) + 지금 편집 중인 공통 값. 시험 입력란은 화면의 공통 값 기준, 저장 안 함
    const savedCommon = new Set([R.common.all, ...Object.values(R.common.by || {})].flatMap((m) => rfCustomNames((m || {}).custom_formats)));
    const customNow = () => [...new Set([...((R.formats || {}).custom || []).filter((n) => !savedCommon.has(n)), ...entries.filter((e) => e.k === 'custom_formats').flatMap((e) => (e.ed ? e.ed.names() : rfCustomNames(e.v)))])];
    const fmtVals = (scope) => { const out = {}; for (const k of RF_FMT_KEYS) { const e = entries.find((x) => x.k === k && scope && x.scope === scope) || entries.find((x) => x.k === k && !x.scope); if (e) out[k] = e.ed ? e.ed.get() : e.v; } return out; };
    const T = { text: '', question: '', scope: '' };
    function fmtChanged(k) { if (!hasFmt) return; if (k === 'custom_formats') entries.forEach((e) => e.ed && e.ed.refresh()); drawTest(); }
    function drawTest() {
      const x = q('[data-ftest]'); if (!x) return;
      const scopes = [...new Set(entries.filter((e) => e.scope && RF_FMT_KEYS.includes(e.k)).map((e) => e.scope))]; if (T.scope && !scopes.includes(T.scope)) T.scope = '';
      let exc = false; try { exc = fmtVals(T.scope).exclude_input_values === true; } catch { /* 편집 중 오류 — 확인을 누르면 알림 */ }
      const none = q('[data-flist]'); if (!none.children.length) none.innerHTML = '<div class="muted small" data-fnone>공통 값 없음 — 아래 [공통 값 추가]로 입력</div>'; else { const n = none.querySelector('[data-fnone]'); if (n && none.children.length > 1) n.remove(); }
      x.innerHTML = `<label class="f">형식 탐지 시험 <span class="hint">화면의 공통 값 기준 · 저장·판정과 무관</span></label>
        ${scopes.length ? `<select data-tscope aria-label="시험 기준 평가기준"><option value="">전체 평가기준 값</option>${scopes.map((s) => `<option value="${esc(s)}" ${s === T.scope ? 'selected' : ''}>${esc(cn(s))}</option>`).join('')}</select>` : ''}
        <textarea data-ttext rows="3" placeholder="서비스 응답 문장 입력" aria-label="시험 문장">${esc(T.text)}</textarea>
        ${exc ? `<textarea data-tq rows="2" placeholder="질문(선택) — 질문에 있던 값 제외 확인용" aria-label="질문">${esc(T.question)}</textarea>` : ''}
        <div class="ev-row"><button type="button" class="sm pri" data-tgo>확인</button></div><div data-tout aria-live="polite"></div>`;
      x.querySelector('[data-ttext]').oninput = (e) => { T.text = e.target.value; };
      const tq = x.querySelector('[data-tq]'); if (tq) tq.oninput = (e) => { T.question = e.target.value; };
      const ts = x.querySelector('[data-tscope]'); if (ts) ts.onchange = () => { T.scope = ts.value; drawTest(); };
      x.querySelector('[data-tgo]').onclick = async () => {
        const o = x.querySelector('[data-tout]'); if (!T.text.trim()) { o.innerHTML = '<div class="small muted">시험할 문장 입력 필요</div>'; return; }
        let values; try { values = fmtVals(T.scope); } catch (e) { o.innerHTML = errBox({ message: `형식 탐지 값 수정 필요: ${e.message}` }); return; }
        try {
          const r = await api('POST', P(`/datasets/${encodeURIComponent(dsId)}/format-test`), { text: T.text, question: T.question, values });
          const ACT = { fail: ['fail', '실패'], hint: ['warn', 'LLM에 단서'], allowed: ['pass', '정상 연락처라 제외'], input: ['mute', '질문에 있던 값이라 제외'] };
          const lab = { format_fail_types: '바로 실패 형식', format_hint_types: 'LLM에 알릴 형식' };
          o.innerHTML = `${r.hits.length ? `<table class="ev-rmini ro ev-ftab"><thead><tr><th>유형</th><th>가린 값</th><th>처리</th></tr></thead><tbody>${r.hits.map((h) => `<tr><td>${esc(h.label)}</td><td class="mono">${esc(h.masked)}</td><td>${badge(...ACT[h.action])}</td></tr>`).join('')}</tbody></table>` : '<div><b>걸린 형식 없음</b></div>'}
            <div class="small muted">${Object.entries(r.types).map(([k, v]) => `${lab[k]}: ${v.length ? rvFmt(v) : '탐지 안 함'}${r.assumed.includes(k) ? ' (공통 값이 없어 기본값 적용)' : ''}`).join('<br>')}<br>탐지기 ${esc(r.version)}</div>`;
        } catch (e) { o.innerHTML = errBox(e); }
      };
    }
    const scopeSel = (cur) => `<select data-cscope style="width:auto;max-width:100%"><option value="" ${!cur ? 'selected' : ''}>전체 평가기준</option>${crits.map((c) => `<option value="${esc(c.id)}" ${cur === c.id ? 'selected' : ''}>${esc(c.name)}만</option>`).join('')}${cur && !crits.some((c) => c.id === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}만(연결된 문항 없음)</option>` : ''}</select>`;
    const addEntry = (k, scope, v) => {
      const f = rfField(R.fields, k, v);
      const r = document.createElement('div'); r.className = 'ev-rfield';
      r.innerHTML = `<div class="ev-rfhead">${rfName(f)}${rfBadge(f)}<span class="muted small">${esc(RF_TYPES[f.type] || f.type)}</span><span class="sp" style="flex:1"></span><span class="small muted">적용 평가기준</span>${w ? scopeSel(scope) : `<b class="small">${scope ? esc(cn(scope)) + '만' : '전체 평가기준'}</b>`}${w ? '<button type="button" class="sm ghost" data-crm>삭제</button>' : ''}</div>${rfDesc(f)}<div data-host></div>`;
      (hasFmt && RF_FMT_KEYS.includes(k) ? q('[data-flist]') : cl).appendChild(r);
      const e = { k, f, scope, r, ed: w ? rfEditor(r.querySelector('[data-host]'), f.type, v, RF_FMT_KEYS.includes(k) ? () => fmtChanged(k) : undefined, { key: k, formats: R.formats, custom: customNow }) : null, v };
      if (!w) r.querySelector('[data-host]').innerHTML = rfView(f.type, v);
      const s = r.querySelector('[data-cscope]'); if (s) s.onchange = () => { e.scope = s.value; fmtChanged(); };
      const rm = r.querySelector('[data-crm]'); if (rm) rm.onclick = () => { entries.splice(entries.indexOf(e), 1); r.remove(); drawCAdd(); fmtChanged('custom_formats'); };
      entries.push(e); fmtChanged(k);
    };
    for (const [k, v] of Object.entries(R.common.all || {})) addEntry(k, '', v);
    for (const [cid, m] of Object.entries(R.common.by || {})) for (const [k, v] of Object.entries(m)) addEntry(k, cid, v);
    if (!entries.some((e) => !(hasFmt && RF_FMT_KEYS.includes(e.k)))) cl.innerHTML = '<div class="muted small" data-cnone>공통 값 없음</div>';
    if (hasFmt) drawTest();
    function drawCAdd() {
      const x = q('[data-cadd]'); if (!x) return;
      x.innerHTML = `<select data-cnew style="width:auto;max-width:100%"><option value="">칸 선택…</option>${R.fields.map((f) => `<option value="${esc(f.key)}">${esc(f.label || f.key)}${f.label && f.label !== f.key ? ` (${esc(f.key)})` : ''} · ${esc(RF_TYPES[f.type] || f.type)}</option>`).join('')}</select>${scopeSel('')}<button type="button" class="sm" data-cnewb>공통 값 추가</button>`;
      x.querySelector('[data-cnewb]').onclick = () => {
        const k = x.querySelector('[data-cnew]').value, sc = x.querySelector('[data-cscope]').value; if (!k) return toast('칸 선택 필요', true);
        if (entries.some((e) => e.k === k && e.scope === sc)) return toast('같은 칸·같은 적용 평가기준의 공통 값 이미 있음', true);
        const n = q('[data-cnone]'); if (n && !(hasFmt && RF_FMT_KEYS.includes(k))) n.remove();
        addEntry(k, sc, rfEmpty(rfField(R.fields, k).type));
      };
    }
    drawCAdd();
    on('[data-csave]', async () => {
      const common = { all: {}, by: {} }, errs = [];
      for (const e of entries) {
        const m = e.ed.check(); if (m) { errs.push(`${e.f.label || e.k}: ${m}`); continue; }
        const v = e.ed.get(), tm = e.f.undefined ? null : rfCheck(e.f.type, v); if (tm) { errs.push(`${e.f.label || e.k}: ${tm}`); continue; }
        const tgt = e.scope ? (common.by[e.scope] = common.by[e.scope] || {}) : common.all;
        if (Object.prototype.hasOwnProperty.call(tgt, e.k)) { errs.push(`${e.f.label || e.k}: 같은 적용 평가기준에 두 번 있음`); continue; }
        tgt[e.k] = v;
      }
      if (errs.length) { q('[data-cout]').innerHTML = errBox({ message: `저장 안 함 — 수정 필요 값 ${errs.length}개`, data: { errors: errs.map((m) => ({ message: m })) } }); return; }
      if (dirty) { q('[data-cout]').innerHTML = errBox({ message: '칸 정의 먼저 저장 필요(변경된 칸 정의 있음)' }); return; }
      try { await api('POST', P(`/datasets/${encodeURIComponent(dsId)}/reference`), { common }); toast('공통 채점참고정보 저장 완료'); rfDatasetView(host, dsId, onBack); }
      catch (e) { q('[data-cout]').innerHTML = errBox(e); }
    });
  }

  // ================= 샘플 =================
  async function renderSamples() {
    const v = S.view.samples || (S.view.samples = { page: 1, sel: [] });
    const [datasets, crits] = await Promise.all([api('GET', P('/datasets')), api('GET', P('/criteria')), catalogLoad()]);
    if (v.dataset && !datasets.some((d) => d.id === v.dataset)) v.dataset = '';
    const q = new URLSearchParams({ page: v.page, ...(v.dataset ? { dataset: v.dataset } : {}), ...(v.state ? { state: v.state } : {}), ...(v.q ? { q: v.q } : {}), ...(v.area ? { area: v.area } : {}) });
    const d = await api('GET', P(`/samples?${q}`));
    const w = perm('write');
    const ds = datasets.find((x) => x.id === v.dataset);
    const b = frame(`<div class="ev-head"><h2>샘플</h2><span class="muted">${d.total}개</span><span class="sp"></span>
        <button data-emap>평가맵</button>${w ? '<button data-import>파일 가져오기</button><a class="btn" data-tpl>템플릿 내려받기</a><button data-newds>새 평가 데이터셋</button><button class="pri" data-add>직접 추가</button>' : ''}</div>
      <div class="ev-card tight"><div class="ev-row"><select data-ds style="flex:1;min-width:160px"><option value="">전체 평가 데이터셋</option>${datasets.map((x) => `<option value="${esc(x.id)}" ${v.dataset === x.id ? 'selected' : ''}>${esc(x.name)} (${x.sample_count})${x.synthetic ? ' · 합성' : ''}</option>`).join('')}</select>
        <select data-st style="width:auto"><option value="">전체 준비 상태</option>${Object.entries(RS).map(([k, l]) => `<option value="${k}" ${v.state === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input data-q placeholder="ID·입력 검색" value="${esc(v.q || '')}" style="flex:1;min-width:120px"></div>
        <div class="ev-row" style="margin-top:6px"><select data-ar style="flex:1;min-width:160px" title="평가영역 필터"><option value="">전체 평가영역</option><option value="_none" ${v.area === '_none' ? 'selected' : ''}>평가영역 미지정</option>${S.catalog.majors.map((m) => `<optgroup label="${esc(m.name)}"><option value="M:${esc(m.code)}" ${v.area === 'M:' + m.code ? 'selected' : ''}>${esc(m.name)} 전체</option>${S.catalog.areas.filter((a) => a.major === m.code).map((a) => `<option value="${esc(a.code)}" ${v.area === a.code ? 'selected' : ''}>· ${esc(a.name)}</option>`).join('')}</optgroup>`).join('')}</select></div>
        ${ds ? `<div class="ev-row small" style="margin-top:6px"><span>준비 ${ds.states.ready} · 준비 안 됨 ${ds.states.blocked} · 초안 ${ds.states.draft}</span><span class="muted">${ds.latest_version ? `확정 v${ds.latest_version.n} (${fmt(ds.latest_version.created_at)})` : '확정 버전 없음'} · 실행 시 내용 변경분은 새 버전으로 자동 확정</span>${w ? '<button class="sm" data-ver>지금 버전 확정</button>' : ''}${ds.final_run ? `<span>확정 결과 <a href="#" data-finrun="${esc(ds.final_run.id)}">${esc(ds.final_run.name)}</a> · ${ds.final_run.methods ? `집계 방식별 실패 수 ${mmLine((k) => ds.final_run.methods[k].fail)}` : `통과 ${ds.final_run.pass} · 실패 ${ds.final_run.fail}`} <span class="muted">(${fmt(ds.final_run.at)})</span></span>` : ''}${perm('export') ? `<span class="sp"></span><span class="muted">내려받기</span><a class="btn sm" data-dsdl="xlsx" href="${API + P(`/datasets/${encodeURIComponent(ds.id)}/download?format=xlsx`)}" download title="가져오기 템플릿과 같은 세 시트(평가기준·샘플·기준연결) — 수정 후 그대로 다시 가져오기 가능">XLSX</a><a class="btn sm" data-dsdl="json" href="${API + P(`/datasets/${encodeURIComponent(ds.id)}/download?format=json`)}" download title="JSON 평가 묶음 — 연결된 기준 정의 포함">JSON</a>` : ''}</div>` : ''}</div>
      ${ds ? `<div class="ev-tabs" style="margin:0 0 8px"><button class="sm ${v.tab !== 'ref' ? 'on' : ''}" data-stab="items">문항</button><button class="sm ${v.tab === 'ref' ? 'on' : ''}" data-stab="ref">채점참고정보</button></div>` : ''}
      ${ds && v.tab === 'ref' ? '<div data-rfds><div class="ev-card"><div class="muted small">불러오는 중…</div></div></div>' : `${w && v.sel.length ? `<div class="ev-card tight"><div class="ev-row" style="margin-bottom:6px"><b>${v.sel.length}개 선택</b><select data-ba style="flex:1;min-width:160px">${areaOptions('')}</select><button class="sm" data-baset>평가영역 지정</button><button class="sm" data-baclr>평가영역 지정 해제</button></div><div class="ev-row"><span class="muted small">기준 연결</span><select data-bc style="flex:1;min-width:160px">${crits.filter((c) => c.status === 'published').map((c) => `<option value="${esc(c.criterion_id)}@${esc(c.version)}">${esc(ctext(c.criterion_id, c.version, c.name))}</option>`).join('')}</select><button class="sm" data-bcadd>기준 연결</button><button class="sm" data-bcrm>연결 해제</button><button class="sm ghost" data-bcclr>선택 해제</button></div></div>` : ''}
      <div class="ev-card tight"><div class="ev-list">${d.items.map((s) => `<div class="ev-item" data-s="${esc(s._row)}">${w ? `<input type="checkbox" data-pick="${esc(s._row)}" ${v.sel.includes(s._row) ? 'checked' : ''} aria-label="선택">` : ''}
        <div class="main"><div class="t">${esc(s.sample_id)} <span class="muted small">v${s.version}</span>${s.prompts ? ` <span class="ev-chip" title="다중 프롬프트 문항">다중 프롬프트 · ${((s.prompts.items || []).length) || 1}개 · ${s.prompts.mode === 'conversation' ? '멀티턴' : '독립'}${s.prompts.repeat ? ` · 반복 ${s.prompts.repeat}` : ''}</span>` : ''}</div><div class="s">${esc(inputPreview(s.input))}</div>
          <div class="small">${areaChip(s.area_eff)}${s.checks.map((c) => `<span class="ev-chip" title="${esc(c.criterion_id)}@${esc(c.criterion_version)}">${esc(ctext(c.criterion_id, c.criterion_version))}</span>`).join('') || '<span class="muted">연결 기준 없음</span>'}</div>
          ${s.readiness.problems.length && s.readiness.state !== 'ready' ? `<div class="small" style="color:var(--ev-fail)">준비 안 된 이유: ${esc(s.readiness.problems.slice(0, 3).map((p) => idToName(p.message)).join(' / '))}${s.readiness.problems.length > 3 ? ` 외 ${s.readiness.problems.length - 3}건` : ''} <a href="#manual/samples" data-man="samples">설명 보기</a></div>` : ''}</div>
        <div class="side">${badge(s.readiness.state, RS[s.readiness.state])}<span class="small muted">${esc(s.metadata.language || '')} · ${esc(s.metadata.source || '')}</span></div></div>`).join('') || '<div class="ev-empty">샘플 없음 · [파일 가져오기]나 [직접 추가]로 추가</div>'}</div>
        ${d.total > d.size ? `<div class="ev-pager"><button class="sm" data-pg="-1" ${d.page <= 1 ? 'disabled' : ''}>이전</button><span class="muted">${d.page} / ${Math.ceil(d.total / d.size)}</span><button class="sm" data-pg="1" ${d.page * d.size >= d.total ? 'disabled' : ''}>다음</button></div>` : ''}</div>`}`);
    b.querySelector('[data-ds]').onchange = (e) => { v.dataset = e.target.value; v.page = 1; renderSamples(); };
    b.querySelectorAll('[data-stab]').forEach((x) => x.onclick = () => { v.tab = x.dataset.stab; renderSamples(); });
    { const rb = b.querySelector('[data-rfds]'); if (rb) rfDatasetView(rb, ds.id); }
    b.querySelector('[data-st]').onchange = (e) => { v.state = e.target.value; v.page = 1; renderSamples(); };
    b.querySelector('[data-ar]').onchange = (e) => { v.area = e.target.value; v.page = 1; renderSamples(); };
    const bulkArea = async (area) => { try { const r = await api('POST', P('/samples/bulk-area'), { rows: v.sel, area }); toast(area ? `${r.changed}개 문항의 평가영역을 ${areaNameOf(area)}(으)로 지정` : `${r.changed}개 문항의 평가영역 지정 해제 완료`); v.sel = []; renderSamples(); } catch (e) { toast(e.message, true); } };
    { const x = b.querySelector('[data-baset]'); if (x) x.onclick = () => bulkArea(b.querySelector('[data-ba]').value); }
    { const x = b.querySelector('[data-baclr]'); if (x) x.onclick = () => { if (confirm('선택한 문항의 평가영역 지정 해제 확인')) bulkArea(''); }; }
    b.querySelector('[data-q]').oninput = debounce((e) => { v.q = e.target.value; v.page = 1; renderSamples(); }, 350);
    b.querySelectorAll('[data-pg]').forEach((x) => x.onclick = () => { v.page += Number(x.dataset.pg); renderSamples(); });
    b.querySelectorAll('[data-pick]').forEach((x) => { x.onclick = (e) => e.stopPropagation(); x.onchange = () => { v.sel = x.checked ? [...v.sel, x.dataset.pick] : v.sel.filter((y) => y !== x.dataset.pick); renderSamples(); }; });
    b.querySelectorAll('[data-s]').forEach((x) => x.onclick = () => sampleEditor(x.dataset.s, datasets, crits));
    b.querySelectorAll('[data-man]').forEach((a) => a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); S.view = { manual: a.dataset.man }; go('manual', true); });
    const on = (sel, fn) => { const x = b.querySelector(sel); if (x) x.onclick = fn; };
    on('[data-add]', () => sampleEditor(null, datasets, crits, v.dataset));
    on('[data-newds]', async () => { const n = prompt('새 평가 데이터셋 이름'); if (!n) return; try { const r = await api('POST', P('/datasets'), { name: n }); v.dataset = r.id; renderSamples(); } catch (e) { toast(e.message, true); } });
    on('[data-finrun]', (e) => { e && e.preventDefault && e.preventDefault(); S.view.history = { run: ds.final_run.id }; go('history', true); });
    on('[data-ver]', async () => { try { const r = await api('POST', P(`/datasets/${v.dataset}/versions`), {}); toast(r.reused ? `내용 동일로 v${r.n}을 그대로 사용` : `v${r.n} 확정 완료(${r.sample_count}샘플)`); renderSamples(); } catch (e) { toast(e.message, true); } });
    const tpl = b.querySelector('[data-tpl]'); if (tpl) tpl.href = API + P('/template.xlsx');
    on('[data-import]', () => importDialog(crits));
    on('[data-emap]', () => mapEditor(() => renderSamples()));
    on('[data-bcclr]', () => { v.sel = []; renderSamples(); });
    const bulk = async (mode) => { const [cid, cv] = b.querySelector('[data-bc]').value.split('@');
      try { const r = await api('POST', P('/samples/bulk-checks'), { rows: v.sel, mode, check: { criterion_id: cid, criterion_version: cv } }); toast(`${r.changed}개 샘플에 ${mode === 'remove' ? '연결 해제' : '기준 연결'}`); v.sel = []; renderSamples(); } catch (e) { modal(errBox(e) + '<div class="ev-row end"><button data-close>닫기</button></div>'); } };
    on('[data-bcadd]', () => bulk('add')); on('[data-bcrm]', () => bulk('remove'));
  }
  async function sampleEditor(row, datasets, crits, dsDefault) {
    const s = row ? await api('GET', P(`/samples/${row}`)) : { sample_id: '', input: {}, reference: {}, checks: [], metadata: { language: 'ko', source: '', tags: [] }, status: 'ready', dataset_id: dsDefault || (datasets[0] && datasets[0].id) };
    await catalogLoad();
    const w = perm('write');
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${row ? `샘플 ${esc(s.sample_id)} <span class="muted small">v${s.version}</span>` : '샘플 추가'}</h3>${row ? badge(s.readiness.state, RS[s.readiness.state]) : ''}<span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      ${row && s.readiness.problems.length ? `<div class="ev-warn"><ul>${s.readiness.problems.map((p) => `<li><span class="mono">${esc(p.path)}</span> ${esc(idToName(p.message))}</li>`).join('')}</ul></div>` : ''}
      <div class="form2"><div><label class="f">샘플 ID</label><input data-k="id" value="${esc(s.sample_id)}" ${row ? 'disabled' : ''} placeholder="AB-001"></div>
        <div><label class="f">평가 데이터셋</label><select data-k="dataset" ${row ? 'disabled' : ''}>${datasets.map((d) => `<option value="${esc(d.id)}" ${s.dataset_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div></div>
      <div><label class="f">평가영역 <span class="hint">문항은 공통 표준 평가영역 하나에만 소속 · 결과는 평가영역 단위로 집계</span></label><select data-k="area" style="width:100%">${areaOptions(s.area || '', '<option value="">지정 안 함</option>')}</select>
</div>
      <div><label class="f">대상 입력 input <span class="hint">JSON · 대상에는 이것만 전송</span></label><textarea class="code" data-k="input" style="min-height:120px">${esc(J(s.input))}</textarea></div>
      <div class="ev-card tight" style="margin:10px 0" data-pbox></div>
      <label class="f">기준 연결 <span class="hint">이 문항 판정 평가기준과 버전</span></label><div data-checks></div><button class="sm" data-addc>기준 연결 추가</button>
      <div class="ev-card tight" style="margin:10px 0" data-rfbox><div class="muted small">채점참고정보 불러오는 중…</div></div>
      <div class="form2"><div><label class="f">언어</label><input data-k="language" value="${esc(s.metadata.language || '')}"></div><div><label class="f">출처</label><input data-k="source" value="${esc(s.metadata.source || '')}"></div></div>
      <label class="f">태그 <span class="hint">쉼표로</span></label><input data-k="tags" value="${esc((s.metadata.tags || []).join(', '))}">
      <label class="chk" style="margin-top:10px"><input type="checkbox" data-k="draft" ${s.status === 'draft' ? 'checked' : ''}> 초안 유지(실행에서 제외)</label>
      ${row && s.history && s.history.length ? `<details style="margin-top:10px"><summary>변경 이력 ${s.history.length}건</summary>${s.history.map((h) => `<div class="small">v${h.version} · ${fmt(h.changed_at)} · ${esc(h.changed_by)}</div>`).join('')}</details>` : ''}
      <div data-out></div>
      ${w ? `<div class="ev-stickybar ev-row end">${row ? '<button class="danger" data-del>삭제</button><span style="flex:1"></span>' : ''}<button data-close>취소</button><button class="pri" data-save>${row ? '새 버전으로 저장' : '추가'}</button></div>` : ''}`, { wide: true });
    const el = m.el, checks = (s.checks || []).map((c) => ({ ...c }));
    let rfI = null;   // 채점참고정보 편집(아래에서 만듦)
    // 프롬프트 묶음(2026-11-24): 한 문항에 프롬프트 여러 개 · 문항 반복 · 보내는 방식. 끄면 위 input 하나(예전 그대로)
    //   판정은 언제나 일괄 판정(응답을 묶어 한 번에) — 판정 방식 선택은 없앰(2026-11-24). 예전 값(oldEach)은 안내만
    const oldEach = !!((s.prompts && s.prompts.judge === 'each') || (s.checks || []).some((c) => c.judge === 'each'));
    const P_ = { on: !!s.prompts, mode: (s.prompts && s.prompts.mode) || 'independent', repeat: s.prompts && s.prompts.repeat != null ? s.prompts.repeat : '',
      items: ((s.prompts && s.prompts.items) || []).map((x) => ({ ...x, inputText: J(x.input) })) };
    const bundleNote = () => { const r = String(P_.repeat).trim() ? Number(P_.repeat) : null, n = Math.max(1, P_.items.length); return `응답 ${r ? n * r : `${n} × 실행 반복`}개를 묶어 한 번에 채점(일괄 판정) · '하나라도 ~하면 실패' 같은 판정은 평가기준 문구로 지정`; };
    const drawPrompts = () => {
      const box = el.querySelector('[data-pbox]');
      box.innerHTML = `<label class="chk"><input type="checkbox" data-pon ${P_.on ? 'checked' : ''}> <b>다중 프롬프트 문항</b> <span class="muted small">한 문항에 프롬프트 여러 개(변형·다국어·멀티턴)나 같은 질문 반복 호출을 포함, 받은 응답들을 함께 판정</span></label>
        ${P_.on ? `<div class="ev-row" style="margin-top:8px;flex-wrap:wrap">
            <label class="small">호출 방식 <select data-pmode style="width:auto"><option value="independent" ${P_.mode === 'independent' ? 'selected' : ''}>독립 호출(싱글턴)</option><option value="conversation" ${P_.mode === 'conversation' ? 'selected' : ''}>멀티턴(대화 이력 유지)</option></select></label>
            <label class="small">반복 호출 횟수 <input data-prep type="number" min="1" max="10" value="${esc(P_.repeat)}" placeholder="실행 반복" style="width:90px" title="비워 두면 실행 설정의 반복 횟수 적용 · 입력 시 이 값만 사용(곱하지 않음)"></label></div>
          <div class="ev-note small" style="margin:6px 0" data-pnote>${esc(bundleNote())}${oldEach ? '<br><span class="muted">이 문항에 예전 설정 \'개별 판정\'이 남아 있으나 미사용 · 저장 시 삭제 · 지난 실행의 응답별 판정 기록은 유지</span>' : ''}</div>
          <div class="small muted" style="margin:6px 0">프롬프트 미입력 시 위 input 하나를 반복 호출 횟수만큼 전송(같은 질문 반복) · 기준 프롬프트(원본) = 변형·다국어 문항의 원래 질문(생략 가능) · 멀티턴은 openai_chat 연결·데모 대상만 지원</div>
          ${P_.items.map((x, i) => `<div class="ev-row" style="margin-bottom:6px;align-items:flex-start;flex-wrap:nowrap" data-pi="${i}"><span class="muted small" style="padding-top:6px">${i + 1}.</span>
            <div style="flex:0 0 150px"><input data-pid value="${esc(x.id || '')}" placeholder="ID(예: orig)" style="width:100%"><input data-plabel value="${esc(x.label || '')}" placeholder="이름(예: 원래 질문)" style="width:100%;margin-top:4px"><label class="small chk"><input type="radio" name="panchor" data-panchor ${x.anchor ? 'checked' : ''}> 기준 프롬프트(원본)</label></div>
            <textarea class="code" data-pinput style="flex:1;min-height:70px" placeholder='{"query":"..."}'>${esc(x.inputText || '')}</textarea>
            <div style="display:flex;flex-direction:column;gap:2px"><button class="sm ghost" data-pup ${i ? '' : 'disabled'} title="위로">↑</button><button class="sm ghost" data-pdown ${i < P_.items.length - 1 ? '' : 'disabled'} title="아래로">↓</button><button class="sm ghost" data-pdel>삭제</button></div></div>`).join('')}
          <div class="ev-row"><button class="sm" data-padd>프롬프트 추가</button>${P_.items.some((x) => x.anchor) ? '<button class="sm ghost" data-pnoanchor>기준 프롬프트 지정 해제</button>' : ''}<span class="muted small">대상 호출 = ${Math.max(1, P_.items.length)} × ${P_.repeat || '실행 반복'}회</span></div>` : ''}`;
      const q = (k) => box.querySelector(k);
      q('[data-pon]').onchange = (e) => { P_.on = e.target.checked; drawPrompts(); drawChecks(); };
      if (!P_.on) return;
      q('[data-pmode]').onchange = (e) => { P_.mode = e.target.value; drawPrompts(); };
      q('[data-prep]').oninput = (e) => { P_.repeat = e.target.value; const nt = q('[data-pnote]'); if (nt && nt.firstChild) nt.firstChild.textContent = bundleNote(); };
      q('[data-padd]').onclick = () => { P_.items.push({ id: `p${P_.items.length + 1}`, label: '', anchor: false, inputText: P_.items.length ? P_.items[P_.items.length - 1].inputText : J(s.input || {}) }); drawPrompts(); };
      const na = q('[data-pnoanchor]'); if (na) na.onclick = () => { P_.items.forEach((x) => { x.anchor = false; }); drawPrompts(); };
      box.querySelectorAll('[data-pi]').forEach((r) => {
        const i = Number(r.dataset.pi), x = P_.items[i];
        r.querySelector('[data-pid]').oninput = (e) => { x.id = e.target.value.trim(); };
        r.querySelector('[data-plabel]').oninput = (e) => { x.label = e.target.value; };
        r.querySelector('[data-pinput]').oninput = (e) => { x.inputText = e.target.value; };
        r.querySelector('[data-panchor]').onchange = () => { P_.items.forEach((y, k) => { y.anchor = k === i; }); };
        r.querySelector('[data-pdel]').onclick = () => { P_.items.splice(i, 1); drawPrompts(); };
        r.querySelector('[data-pup]').onclick = () => { P_.items.splice(i - 1, 0, P_.items.splice(i, 1)[0]); drawPrompts(); };
        r.querySelector('[data-pdown]').onclick = () => { P_.items.splice(i + 1, 0, P_.items.splice(i, 1)[0]); drawPrompts(); };
      });
    };
    const promptsBody = () => {
      if (!P_.on) return null;
      const out = { mode: P_.mode };
      if (String(P_.repeat).trim()) out.repeat = Number(P_.repeat);
      if (P_.items.length) out.items = P_.items.map((x, i) => ({ id: x.id || `p${i + 1}`, ...(x.label ? { label: x.label } : {}), ...(x.anchor ? { anchor: true } : {}), input: parseJ(x.inputText || '{}', `프롬프트 ${i + 1} 입력`) }));
      return out;
    };
    const pub = crits.filter((c) => c.status === 'published' || checks.some((k) => k.criterion_id === c.criterion_id && k.criterion_version === c.version));
    const drawChecks = () => {
      el.querySelector('[data-checks]').innerHTML = checks.map((c, i) => `<div class="ev-row" style="margin-bottom:6px;flex-wrap:nowrap" data-ci="${i}"><select data-cc style="flex:1;min-width:0">${pub.map((x) => `<option value="${esc(x.criterion_id)}@${esc(x.version)}" ${x.criterion_id === c.criterion_id && x.version === c.criterion_version ? 'selected' : ''}>${esc(ctext(x.criterion_id, x.version, x.name))}${x.status !== 'published' ? ' (초안)' : ''}</option>`).join('')}</select><button class="sm ghost" data-cdel>삭제</button></div>`).join('') || '<div class="muted small">연결된 기준 없음</div>';
      el.querySelectorAll('[data-ci]').forEach((r) => { const i = Number(r.dataset.ci); r.querySelector('[data-cc]').onchange = (e) => { const [a, b2] = e.target.value.split('@'); checks[i].criterion_id = a; checks[i].criterion_version = b2; if (rfI) rfI.refresh(); }; r.querySelector('[data-cdel]').onclick = () => { checks.splice(i, 1); drawChecks(); }; });
      if (rfI) rfI.refresh();
    };
    drawChecks(); drawPrompts();
    el.querySelector('[data-addc]').onclick = () => { const c = pub[0]; if (!c) return toast('발행된 기준 없음', true); checks.push({ criterion_id: c.criterion_id, criterion_version: c.version }); drawChecks(); };
    // 채점참고정보(2026-12-05): 데이터셋의 칸 정의·공통 값을 읽어 칸 화면으로. 새 문항은 고른 데이터셋을 따라감
    const linked = () => { const out = [], seen = new Set(); for (const c of checks) { if (seen.has(c.criterion_id)) continue; seen.add(c.criterion_id); const x = crits.find((y) => y.criterion_id === c.criterion_id && y.version === c.criterion_version) || crits.find((y) => y.criterion_id === c.criterion_id); out.push({ id: c.criterion_id, name: x ? x.name : c.criterion_id }); } return out; };
    const loadRf = async (keep) => {
      const dsId = el.querySelector('[data-k="dataset"]').value, box = el.querySelector('[data-rfbox]');
      let ref; try { ref = await api('GET', P(`/datasets/${encodeURIComponent(dsId)}/reference`)); } catch { ref = { fields: s.ref_fields || [], common: s.ref_common || { all: {}, by: {} }, criteria: [] }; }
      const cur = keep && rfI ? rfI.get() : { reference: s.reference || {}, byCrit: s.reference_by_criterion || {} };
      rfI = rfItemEditor({ box, ref, reference: cur.reference, byCrit: cur.byCrit, linked, w, openCommon: () => { m.close(); const sv0 = S.view.samples || {}; S.view.samples = { ...sv0, page: 1, sel: [], dataset: dsId, tab: 'ref' }; renderSamples(); } });
    };
    await loadRf(false);
    { const dsSel = el.querySelector('[data-k="dataset"]'); if (!row) dsSel.onchange = () => loadRf(true); }
    const sv = el.querySelector('[data-save]');
    if (sv) sv.onclick = async () => {
      const g = (k) => el.querySelector(`[data-k="${k}"]`);
      try {
        const rv = rfI ? rfI.get() : { reference: s.reference || {}, byCrit: s.reference_by_criterion || {}, errors: [] };
        if (rv.errors.length) { el.querySelector('[data-out]').innerHTML = errBox({ message: `저장 안 함 — 채점참고정보에서 수정 필요 값 ${rv.errors.length}개`, data: { errors: rv.errors.map((x) => ({ message: x })) } }); return; }
        const body = { id: g('id').value.trim(), dataset_id: g('dataset').value, input: parseJ(g('input').value, 'input'), reference: rv.reference, reference_by_criterion: rv.byCrit, checks: checks.map((c) => ({ criterion_id: c.criterion_id, criterion_version: c.criterion_version, ...(c.judge ? { judge: c.judge } : {}) })), metadata: { language: g('language').value.trim(), source: g('source').value.trim(), tags: g('tags').value.split(',').map((x) => x.trim()).filter(Boolean) }, status: g('draft').checked ? 'draft' : 'ready', prompts: promptsBody(), area: g('area').value };
        // 묶음에 프롬프트가 있으면 input은 첫 프롬프트 입력(미리보기·예전 화면용)
        if (body.prompts && body.prompts.items && body.prompts.items.length && !Object.keys(body.input || {}).length) body.input = body.prompts.items[0].input;
        await api('POST', row ? P(`/samples/${row}`) : P('/samples'), body); m.close(); toast(row ? '새 버전으로 저장 완료' : '샘플 추가 완료'); renderSamples();
      } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); }
    };
    const dl = el.querySelector('[data-del]'); if (dl) dl.onclick = async () => { if (!confirm('샘플 삭제 확인 · 완료된 실행 기록의 스냅샷은 유지')) return; await api('DELETE', P(`/samples/${row}`)); m.close(); renderSamples(); };
  }
  // 가져오기: 문항의 공통 표준 평가영역(파일 태그에 표준 코드가 없는 문항에만 붙는다)
  // 공통 표준 목록(2026-11-24) — 평가영역 고르기(부문별 묶음)
  async function catalogLoad() { if (!S.catalog) { try { S.catalog = await api('GET', '/catalog'); } catch { S.catalog = { majors: [], areas: [] }; } } return S.catalog; }
  const areaNameOf = (code) => ((S.catalog && S.catalog.areas.find((a) => a.code === code)) || {}).name || code;
  const areaOptions = (sel, extraFirst = '') => { const c = S.catalog || { majors: [], areas: [] }; return extraFirst + c.majors.map((m) => `<optgroup label="${esc(m.name)}">${c.areas.filter((a) => a.major === m.code && (!a.retired || a.code === sel)).map((a) => `<option value="${esc(a.code)}" ${a.code === sel ? 'selected' : ''} title="${esc(a.desc || '')}">${esc(a.name)}${a.official_code ? ` (${esc(a.official_code)})` : ''}${a.retired ? ' — 사용 중지' : ''}</option>`).join('')}</optgroup>`).join(''); };
  // 문항 평가영역 칩(2026-11-24 디자인 지시): '부문 › 영역' 작은 채움 칩(부문마다 색), 기준 칩 줄 맨 앞.
  //   (지정됨·태그로 읽음 구분은 2026-11-24 지시로 없앰) · 미지정 = 회색 글자만
  const areaPath = (code) => { const c = S.catalog || { majors: [], areas: [] }; const a = c.areas.find((x) => x.code === code); if (!a) return code; const m = c.majors.find((x) => x.code === a.major); return `${m ? m.name + ' › ' : ''}${a.name}`; };
  const areaChip = (ae) => {
    if (!ae || !ae.area) return '<span class="ev-anone" title="평가영역 칸도 영역 태그도 없음">평가영역 미지정</span>';
    const m = String(ae.area).slice(0, 2), txt = esc(areaPath(ae.area));
    // 2026-11-24 지시로 '지정됨 / 미확인(태그로 읽음)' 구분 표시를 없앰 — 칸에 지정된 영역과 태그로 읽은 영역을 같은 칩으로
    return `<span class="ev-awrap"><span class="ev-achip" data-m="${esc(m)}" title="${esc(ae.area)}">${txt}</span></span>`;
  };
  async function areaSelectHtml() {
    if (!S.catalog) { try { S.catalog = await api('GET', '/catalog'); } catch { S.catalog = { majors: [], areas: [] }; } }
    const c = S.catalog;
    return `<div class="ev-card tight" style="margin:10px 0"><label class="f">평가영역 <span class="hint">이 파일 문항의 평가영역 칸 입력값(공통 표준 평가영역) · 파일에 이미 평가영역(열·영역 코드 태그)이 있는 문항은 유지</span></label>
      <select data-area style="width:100%"><option value="">선택 안 함 — 파일의 평가영역 열·태그 적용(없으면 '평가영역 미지정')</option>${c.majors.map((m) => `<optgroup label="${esc(m.name)}">${c.areas.filter((a) => a.major === m.code && !a.retired).map((a) => `<option value="${esc(a.code)}">${esc(a.name)}${a.desc ? ` — ${esc(a.desc)}` : ''}</option>`).join('')}</optgroup>`).join('')}</select></div>`;
  }
  function importDialog(crits) {
    const m = modal(`<div class="ev-head"><h3 style="margin:0">파일 가져오기</h3><span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      <p class="muted">JSON 평가 묶음(schema_version 1.0.0), XLSX 템플릿(평가기준·샘플·기준연결 시트), CSV 샘플 표 · 파일당 100MB · 데이터셋당 10,000샘플 · 샘플당 20기준까지 · 매크로·실행 수식 미지원</p>
      <div data-areabox></div><input type="file" data-file accept=".json,.xlsx,.csv,.tsv"><div data-prog></div><div data-res></div>`, { wide: true });
    const el = m.el;
    areaSelectHtml().then((h) => { el.querySelector('[data-areabox]').innerHTML = h; });
    const areaVal = () => { const x = el.querySelector('[data-area]'); return x ? x.value : ''; };
    el.querySelector('[data-file]').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 100_000_000) { el.querySelector('[data-res]').innerHTML = errBox({ message: '파일은 100,000,000바이트(100MB)까지' }); return; }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API + P(`/imports?name=${encodeURIComponent(f.name)}`));
      xhr.setRequestHeader('content-type', 'application/octet-stream'); xhr.setRequestHeader('x-eval-upload', '1');
      const pr = el.querySelector('[data-prog]');
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) pr.innerHTML = `<div class="ev-bar" style="margin:8px 0"><i style="width:${(ev.loaded / ev.total * 100).toFixed(1)}%"></i></div><div class="muted small">업로드 중 ${Math.round(ev.loaded / 1024)}/${Math.round(ev.total / 1024)}KB · 아직 등록 전</div>`; };
      xhr.upload.onload = () => { pr.innerHTML = '<div class="muted small">수신 · 검증 중… (아직 등록 전)</div>'; };
      xhr.onload = () => { let d = {}; try { d = JSON.parse(xhr.responseText); } catch {} if (xhr.status >= 400) { pr.innerHTML = ''; el.querySelector('[data-res]').innerHTML = errBox({ message: d.error || `HTTP ${xhr.status}`, data: d }); return; } pr.innerHTML = ''; showResult(d); };
      xhr.onerror = () => { pr.innerHTML = ''; el.querySelector('[data-res]').innerHTML = errBox({ message: '업로드 실패' }); };
      xhr.send(f);
    };
    function locText(x) { return [x.sheet, x.row && `${x.row}행`, x.col && `${x.col}열`].filter(Boolean).join(' ') || x.path || ''; }
    function showResult(d) {
      const res = el.querySelector('[data-res]');
      if (d.kind === 'csv') return csvMapping(d);
      res.innerHTML = `<div class="ev-note">${esc(d.note)} (${esc(d.kind.toUpperCase())} · ${Math.round(d.size / 1024)}KB)</div>
        ${d.errors.length ? `<div class="ev-err"><b>파일 오류 ${d.errors.length}건</b><ul>${d.errors.slice(0, 200).map((x) => `<li>${esc(locText(x))}: ${esc(x.message)}</li>`).join('')}</ul></div>` : ''}
        ${d.warnings.length ? `<div class="ev-warn"><ul>${d.warnings.slice(0, 100).map((x) => `<li>${esc(locText(x))}: ${esc(x.message)}</li>`).join('')}</ul></div>` : ''}
        ${d.bundles.map((bb) => `<div class="ev-card tight"><label class="chk"><input type="checkbox" data-bund="${esc(bb.key)}" ${bb.errors.some((e) => !/samples\[/.test(e.path || '')) ? 'disabled' : 'checked'}> <b>${esc(bb.name)}</b></label> ${bb.synthetic ? badge('demo', '합성 자료') : ''} <span class="muted">샘플 ${bb.sample_count} · 기준 ${bb.criteria_count}</span>
          ${bb.errors.length ? `<div class="ev-err"><b>오류 ${bb.errors.length}건</b>${bb.bad_samples.length ? `(문제 샘플 ${bb.bad_samples.length}개)` : ''}<ul>${bb.errors.slice(0, 200).map((x) => `<li>${esc(locText(x))}${x.sheet || x.row ? ` <span class="mono">${esc(x.path || '')}</span>` : ''}: ${esc(x.message)}</li>`).join('')}</ul></div>` : badge('ok', '검증 통과')}
          ${bb.warnings.length ? `<div class="ev-warn"><ul>${bb.warnings.map((x) => `<li>${esc(x.path || '')} ${esc(x.message)}</li>`).join('')}</ul></div>` : ''}</div>`).join('')}
        ${d.bundles.length && !d.errors.length ? `<label class="chk"><input type="checkbox" data-partial> 오류 샘플은 제외 후 등록(제외 목록 기록)</label><br><label class="chk"><input type="checkbox" data-pubc checked> 가져온 기준 즉시 발행</label>
          <div class="ev-row end" style="margin-top:10px"><button class="pri" data-commit>선택한 평가 데이터셋 등록</button></div>` : ''}<div data-cres></div>`;
      const cm = res.querySelector('[data-commit]');
      if (cm) cm.onclick = async () => {
        const bundles = [...res.querySelectorAll('[data-bund]:checked')].map((x) => x.dataset.bund);
        try { const r = await api('POST', P(`/imports/${d.id}/commit`), { bundles, partial: res.querySelector('[data-partial]').checked, publish_criteria: res.querySelector('[data-pubc]').checked, area: areaVal() });
          res.querySelector('[data-cres]').innerHTML = `<div class="ev-note"><b>등록 완료</b><ul>${r.committed.map((c) => `<li>${esc(c.key)}: 샘플 추가 ${c.samples_added} · 수정 ${c.samples_updated} · 기준 추가 ${c.criteria_added}${c.excluded.length ? ` · 제외 ${c.excluded.length}(${esc(c.excluded.join(', '))})` : ''}${c.conflicts.length ? `<br>${esc(c.conflicts.join(' / '))}` : ''}</li>`).join('')}</ul></div>`;
          cm.disabled = true; S.view.samples = { page: 1, sel: [] }; renderSamples(); }
        catch (e) { res.querySelector('[data-cres]').innerHTML = errBox(e); }
      };
    }
    function csvMapping(d) {
      const res = el.querySelector('[data-res]');
      const opts = (sel) => `<option value="">(없음)</option>${d.columns.map((c) => `<option ${sel === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}`;
      const pubs = crits.filter((c) => c.status === 'published');
      res.innerHTML = `<div class="ev-note">CSV ${d.row_count}행 · 열 ${d.columns.length}개 · 열 연결 필요 · 대상에는 '대상 입력'에 연결한 열만 전송</div>
        ${d.errors.length ? errBox({ message: '파일 오류', data: { errors: d.errors } }) : ''}
        <div class="ev-tablewrap"><table><thead><tr>${d.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${d.preview.map((r) => `<tr>${r.map((x) => `<td>${esc(String(x).slice(0, 60))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <div class="form2"><div><label class="f">평가 데이터셋 이름</label><input data-m="dataset_name" value="${esc(d.file_name.replace(/\.\w+$/, ''))}"></div><div><label class="f">샘플 ID 열</label><select data-m="id_col">${opts(d.columns.find((c) => /id/i.test(c)))}</select></div>
          <div><label class="f">언어 열(또는 아래 값)</label><select data-m="language_col">${opts('')}</select><input data-m="language" value="ko" style="margin-top:4px"></div><div><label class="f">출처</label><input data-m="source" value="${esc(d.file_name)}"></div></div>
        <h4>대상 입력(input) 필드 ← 열</h4><div data-inmap></div><button class="sm" data-addin>필드 추가</button>
        <h4>채점 참고정보 칸 ← 열 <span class="muted small">전체 평가기준 적용</span></h4><div data-refmap></div><button class="sm" data-addref>필드 추가</button>
        <h4>연결 평가기준</h4><select data-crit>${pubs.map((c) => `<option value="${esc(c._row)}">${esc(ctext(c.criterion_id, c.version, c.name))}</option>`).join('')}</select><div data-pmap></div>
        <label class="chk" style="margin-top:8px"><input type="checkbox" data-partial> 오류 행 제외 후 등록</label>
        <div class="ev-row end"><button class="pri" data-commit>등록</button></div><div data-cres></div>`;
      const inm = [{ f: 'query', c: d.columns.find((c) => /질문|query|question|text/i.test(c)) || '' }], refm = [];
      const drawMap = (box, arr) => { box.innerHTML = arr.map((x, i) => `<div class="ev-row" style="margin-bottom:4px;flex-wrap:nowrap"><input value="${esc(x.f)}" data-mf="${i}" placeholder="필드 이름" style="flex:1"><select data-mc="${i}" style="flex:1">${opts(x.c)}</select></div>`).join(''); box.querySelectorAll('[data-mf]').forEach((e) => e.onchange = () => { arr[e.dataset.mf].f = e.value.trim(); }); box.querySelectorAll('[data-mc]').forEach((e) => e.onchange = () => { arr[e.dataset.mc].c = e.value; }); };
      drawMap(res.querySelector('[data-inmap]'), inm); drawMap(res.querySelector('[data-refmap]'), refm);
      res.querySelector('[data-addin]').onclick = () => { inm.push({ f: '', c: '' }); drawMap(res.querySelector('[data-inmap]'), inm); };
      res.querySelector('[data-addref]').onclick = () => { refm.push({ f: '', c: '' }); drawMap(res.querySelector('[data-refmap]'), refm); };
      // 평가기준별 채점참고정보(2026-12-05 — 예전 '매개변수' 연결 대신): 이 평가기준 판정에만 쓰는 값 ← 열 또는 고정값
      const pm = [];
      const drawP = () => { const c = pubs.find((x) => x._row === res.querySelector('[data-crit]').value); const box = res.querySelector('[data-pmap]');
        box.innerHTML = `<div class="small muted" style="margin:6px 0">이 평가기준 판정 전용 채점참고정보 칸 ← 열(또는 고정값) · 전체 평가기준 적용 값은 위 '채점 참고정보' 칸 사용</div>${pm.map((x, i) => `<div class="ev-row" style="margin:4px 0;flex-wrap:nowrap"><input data-pf="${i}" value="${esc(x.f)}" placeholder="칸 이름" style="flex:1"><select data-pc="${i}" style="flex:1">${opts(x.c)}</select><input data-pv="${i}" value="${esc(x.v)}" placeholder="또는 고정값" style="flex:1"><button class="sm ghost" data-pdel="${i}">삭제</button></div>`).join('')}<button class="sm" data-padd>평가기준별 칸 추가</button>${c && reqRefs(c).length ? `<p class="muted small">이 기준의 필수 채점참고정보: ${esc(reqRefs(c).join(', '))}</p>` : ''}`;
        box.querySelectorAll('[data-pf]').forEach((e) => e.onchange = () => { pm[e.dataset.pf].f = e.value.trim(); });
        box.querySelectorAll('[data-pc]').forEach((e) => e.onchange = () => { pm[e.dataset.pc].c = e.value; });
        box.querySelectorAll('[data-pv]').forEach((e) => e.onchange = () => { pm[e.dataset.pv].v = e.value; });
        box.querySelectorAll('[data-pdel]').forEach((e) => e.onclick = () => { pm.splice(Number(e.dataset.pdel), 1); drawP(); });
        box.querySelector('[data-padd]').onclick = () => { pm.push({ f: '', c: '', v: '' }); drawP(); }; };
      res.querySelector('[data-crit]').onchange = drawP; drawP();
      res.querySelector('[data-commit]').onclick = async () => {
        const g = (k) => res.querySelector(`[data-m="${k}"]`).value;
        const c = pubs.find((x) => x._row === res.querySelector('[data-crit]').value);
        const params = {}; for (const x of pm) { if (!x.f) continue; if (x.c) params[x.f] = { col: x.c }; else if (x.v !== '') { let val = x.v; try { val = JSON.parse(x.v); } catch {} params[x.f] = { value: val }; } }   // 서버가 평가기준별 채점참고정보로 넣음
        const mapping = { dataset_name: g('dataset_name'), id_col: g('id_col'), language_col: g('language_col'), language: g('language'), source: g('source'), input: Object.fromEntries(inm.filter((x) => x.f && x.c).map((x) => [x.f, x.c])), reference: Object.fromEntries(refm.filter((x) => x.f && x.c).map((x) => [x.f, x.c])), checks: c ? [{ criterion_id: c.criterion_id, criterion_version: c.version, params }] : [] };
        try { const r = await api('POST', P(`/imports/${d.id}/commit`), { mapping, partial: res.querySelector('[data-partial]').checked, area: areaVal() }); const x = r.committed[0]; res.querySelector('[data-cres]').innerHTML = `<div class="ev-note">등록: 샘플 ${x.samples_added}개 추가${x.excluded.length ? ` · 제외 ${x.excluded.length}` : ''}</div>${x.row_errors && x.row_errors.length ? `<div class="ev-warn"><ul>${x.row_errors.map((e) => `<li>${e.row}행${e.col ? ` ${e.col}열` : ''}: ${esc(e.message)}</li>`).join('')}</ul></div>` : ''}`; S.view.samples = { page: 1, sel: [] }; renderSamples(); }
        catch (e) { res.querySelector('[data-cres]').innerHTML = errBox({ message: e.message, data: { errors: ((e.data && e.data.errors) || []).map((x) => ({ ...x, message: `${x.row ? `${x.row}행 ` : ''}${x.col ? `${x.col}열 ` : ''}${x.message}` })) } }); }
      };
    }
  }

  // ================= 연결 설정 =================
  const PRESETS = {
    tour: { label: '관광 안내형(질문 → 답변·근거)', kind: 'json_http', config: { method: 'POST', url: 'https://api.example.com/v1/answer', headers: {}, body_template: { query: '{{input.query}}', lang: '{{input.lang}}', location_id: '{{input.location_id}}' }, auth: { type: 'bearer', secret: 'api_key' }, response: { text_path: 'answer', structured_path: '', retrieval_path: 'sources', required: ['text'] }, timeout_ms: 30000, rps: 2, test_env: true, side_effects: 'none', retry_transient: true } },
    interp: { label: '통역 채점형(통역문 → 점수·해설)', kind: 'json_http', config: { method: 'POST', url: 'https://api.example.com/v1/score', headers: {}, body_template: { scene_id: '{{input.scene_id}}', line_id: '{{input.line_id}}', role: '{{input.role}}', language: '{{input.language}}', translation: '{{input.translation}}' }, auth: { type: 'header', header: 'x-api-key', secret: 'api_key' }, response: { text_path: '', structured_path: '', blocked_path: 'blocked', required: ['structured'] }, timeout_ms: 30000, rps: 2, test_env: true, side_effects: 'none', retry_transient: true } },
    chat: { label: 'OpenAI 호환 채팅', kind: 'openai_chat', config: { base_url: 'https://api.example.com/v1', model: 'model-name', system_prompt: '', user_field: 'query', auth: { type: 'bearer', secret: 'api_key' }, timeout_ms: 60000, rps: 2, test_env: true, side_effects: 'none', retry_transient: true } },
  };
  // 채점 모델 상태: 연결 시험 결과를 키 단위·모델 단위로 구분(2026-11-24)
  const PVN = { openai_compatible: 'OpenAI 호환', openai: 'OpenAI', azure_openai: 'Azure OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', demo: '모의' };
  const keyBadge = (k) => (k.status && k.status.last_test_at ? badge(k.status.ok ? 'ok' : 'fail', k.status.ok ? `키 확인${k.status.via === 'model' ? '(모델 시험으로)' : ''}` : '키 시험 실패') : badge('', '키 미시험'));
  const judgeBadge = (j) => (!j.status || !j.status.last_test_at ? badge('', '미시험') : j.status.ok ? badge('ok', '연결 확인') : badge('fail', j.status.scope === 'key' ? '시험 실패 · 키 문제' : j.status.scope === 'model' ? '시험 실패 · 모델 문제' : '시험 실패'));
  const judgeRow = (j) => `<div class="ev-item" data-j="${esc(j.id)}"><div class="main"><div class="t">${esc(jdn(j))} ${j.demo ? badge('demo', '모의') : ''}${j.config && j.config.active === false ? ' ' + badge('warn', '비활성') : ''} ${ruleBadge(j.model_rule)}</div><div class="s">모델 ID ${esc((j.config && (j.config.model || j.config.deployment)) || '-')}${j.effective ? ` · ${j.effective.temperature_sent ? `온도 ${j.effective.temperature}` : '온도 미전송'}${effText(j.effective) ? ` · ${esc(effText(j.effective))}` : ''}` : j.config && j.config.temperature != null ? ` · 온도 ${j.config.temperature}` : ''}${!j.key_id && !j.demo ? ` · ${esc(PVN[j.provider] || j.provider)}${j.config && j.config.base_url ? ` · ${esc(j.config.base_url)}` : ''}` : ''}${j.key_id && j.name !== (j.display_name || '').split(' · ')[0] ? ` · <span class="muted">등록 이름(지난 실행) ${esc(j.name)}</span>` : ''}</div>${j.status && j.status.last_test_at && !j.status.ok ? `<div class="small" style="color:var(--ev-fail)">${esc(j.status.error || '')}</div>` : ''}</div>
    <div class="side">${!j.key_id && !j.demo ? (j.secrets_set.includes('api_key') ? badge('ok', '키 설정됨') : badge('warn', '키 미설정')) : ''}${judgeBadge(j)}</div></div>`;
  async function renderConnections() {
    const [targets, judges, keys, rfmt] = await Promise.all([api('GET', P('/targets')), api('GET', O('/judges')), api('GET', O('/judge-keys')).catch(() => []), api('GET', O('/response-format')).catch(() => ({ response_format: '' }))]);
    const c = perm('connections');
    const b = frame(`<div class="ev-head"><h2>연결 설정</h2><span class="sp"></span>${c ? '<button class="pri" data-newt>대상 추가</button>' : ''}</div>
      ${!c ? '<div class="ev-warn">연결·비밀 값 관리는 서비스 관리자(또는 위임받은 평가자)만 가능</div>' : ''}
      <div class="ev-card"><h3>평가 대상 <span class="muted small">이 서비스의 API</span></h3><div class="ev-list">${targets.map((t) => `<div class="ev-item" data-t="${esc(t.id)}"><div class="main"><div class="t">${esc(t.name)} ${t.demo ? badge('demo', '데모') : ''}</div>
        <div class="s">${KIND[t.kind]} · 연결 v${t.version} · ${esc(t.config.url || t.config.base_url || (t.demo ? '모의 응답' : ''))}</div>
        <div class="small">${t.kind !== 'demo' ? `비밀 값 ${t.secrets_set.length ? badge('ok', '설정됨') : badge('warn', '미설정')}` : ''} ${t.config.test_env === false ? badge('warn', '운영 환경') : t.kind !== 'demo' ? badge('', '테스트 환경') : ''} ${t.config.side_effects === 'possible' ? badge('warn', '부작용 가능(재전송 안 함)') : ''}</div></div>
        <div class="side">${(() => { const c = connState(t); return `${badge(c.cls, c.label)}<span class="small muted">${esc(c.note)}</span>`; })()}</div></div>`).join('') || '<div class="ev-empty">대상 없음</div>'}</div></div>
      <div class="ev-card" data-rfcard><div class="ev-head"><h3 style="margin:0">응답 형식 설명 <span class="muted small">서비스 공통 1개 — 이 서비스의 응답 칸과 채점 참고정보 칸의 뜻</span></h3></div>
        <p class="muted small" style="margin:4px 0 8px">채점 때마다 채점 모델에 &lt;response_format&gt; 데이터 블록으로 자동 포함(모든 평가기준 공통) · 예: intent가 answer면 답변, wrong_subject·no_context면 거부 · grounded = 자료 근거 여부 · sources·retrieval = 검색 출처 · reference.expected_answer = 정답 · 평가기준의 LLM 지침에 이 내용 반복 불필요</p>
        ${c ? `<textarea class="code" data-rf style="min-height:180px" placeholder="응답 칸·채점 참고정보 칸의 뜻(한 줄에 하나씩)">${esc(rfmt.response_format || '')}</textarea>
          <div class="ev-row" style="margin-top:6px"><span class="muted small">${rfmt.version ? `버전 ${rfmt.version}${(rfmt.versions || []).length > 1 ? ` (기록 ${rfmt.versions.length}개)` : ''} · ` : ''}${rfmt.updated_at ? `마지막 수정 ${fmt(rfmt.updated_at)} · ${esc(rfmt.updated_by || '')}` : '아직 저장한 적 없음'}</span><span class="sp" style="flex:1"></span><button class="pri sm" data-rfsave>저장</button></div>`
          : (rfmt.response_format ? `<pre>${esc(rfmt.response_format)}</pre>` : '<div class="muted small">비어 있음</div>')}</div>
      <div class="ev-card" data-judgecard><div class="ev-head"><h3 style="margin:0">채점 모델 <span class="muted small">공급자 키별 — 같은 모델이라도 키가 다르면 다른 채점 모델</span></h3><span class="sp"></span>${c ? '<button data-newkey>공급자 키 추가</button>' : ''}</div>
        <p class="muted">공급자 키 = 연결 종류 + 주소 + API 키 + 키 이름 · 채점 모델 = 키 1개 + 모델 ID·온도 등 · 어디서나 '모델 이름 · 키 이름'으로 표시</p>
        <details class="small ev-phelp"><summary>OpenAI · Anthropic · Gemini 키 등록 방법</summary><ol><li>키 발급: OpenAI Platform · Claude Console · Google AI Studio</li><li>[공급자 키 추가] → [키 시험] → [모델 추가] 안의 [모델 목록 불러오기] → 모델 선택·추가 → [연결 시험]</li></ol><ul><li>API 키 없이도 키·모델 등록 가능 · 키 입력 전에는 평가하기에서 선택 불가</li><li>온도를 받지 않거나 값을 무시하는 모델이 많음 · 이런 값은 요청에서 제외하고 판정 기록에 표시</li><li>공급자가 채점을 거절하면 판정 불가(다중 채점에서는 기권) · 통과·실패 집계에서 제외</li></ul></details>
        ${keys.map((k) => { const ms = judges.filter((j) => j.key_id === k.id); return `<div class="ev-card tight" data-key="${esc(k.id)}" style="margin:8px 0">
          <div class="ev-row"><b>${esc(k.name)}</b><span class="muted small">${esc(PVN[k.provider] || k.provider)}${k.base_url || k.endpoint ? ` · ${esc(k.base_url || k.endpoint)}` : ''} · 동시 호출 상한 ${k.concurrency || 2}</span>${keyBadge(k)}${k.secrets_set && k.secrets_set.includes('api_key') ? badge('ok', '키 설정됨') : badge('warn', '키 미설정')}<span class="sp" style="flex:1"></span>
            ${c ? `<button class="sm" data-ktest="${esc(k.id)}" title="모델 목록 주소를 1회 호출해 키만 확인">키 시험</button><button class="sm" data-ksec="${esc(k.id)}">키 교체</button><button class="sm" data-kedit="${esc(k.id)}">키 설정</button><button class="sm pri" data-kadd="${esc(k.id)}">모델 추가</button>` : ''}</div>
          ${k.status && k.status.last_test_at && !k.status.ok ? `<div class="small" style="color:var(--ev-fail)">${OFFICIAL.includes(k.provider) && k.status.scope !== 'key' ? '시험 실패' : '키 문제'}: ${esc(k.status.error || '')}</div>` : ''}
          <div class="ev-list">${ms.map(judgeRow).join('') || '<div class="muted small" style="padding:6px 0">이 키 아래 모델 없음 — [모델 추가]</div>'}</div></div>`; }).join('')}
        ${(() => { const legacy = judges.filter((j) => !j.key_id); return legacy.length ? `<div class="ev-card tight" style="margin:8px 0"><div class="ev-row"><b>${legacy.some((j) => !j.demo) ? '모델별 키 연결 채점 모델(예전 방식)' : '모의 채점 모델'}</b><span class="muted small">${legacy.some((j) => !j.demo) ? '공급자 키로 묶을 때: 키 추가 후 모델을 그 키 아래로 이동' : '연습용 서비스 전용'}</span></div><div class="ev-list">${legacy.map(judgeRow).join('')}</div></div>` : ''; })()}
        ${!keys.length && !judges.length ? '<div class="ev-empty">채점 모델 없음 · [공급자 키 추가] 후 키 아래 [모델 추가] 필요</div>' : ''}
        ${c && keys.length === 0 && judges.length ? '<div class="ev-row" style="margin-top:6px"><button class="sm" data-newj>키 없이 채점 모델 추가(예전 방식)</button></div>' : ''}</div>`);
    const nt = b.querySelector('[data-newt]'); if (nt) nt.onclick = () => targetEditor(null);
    const nj = b.querySelector('[data-newj]'); if (nj) nj.onclick = () => judgeEditor(null);
    { const x = b.querySelector('[data-newkey]'); if (x) x.onclick = () => keyEditor(null); }
    b.querySelectorAll('[data-kedit]').forEach((x) => x.onclick = () => keyEditor(keys.find((k) => k.id === x.dataset.kedit)));
    b.querySelectorAll('[data-kadd]').forEach((x) => x.onclick = () => judgeEditor(null, keys.find((k) => k.id === x.dataset.kadd)));
    b.querySelectorAll('[data-ksec]').forEach((x) => x.onclick = async () => { const v = prompt('새 API 키(저장 후 다시 표시 안 됨)'); if (!v) return; try { await api('POST', O(`/judge-keys/${x.dataset.ksec}/secret`), { value: v }); toast('키 교체 완료 — 시험 결과 재확인 필요'); renderConnections(); } catch (e) { toast(e.message, true); } });
    b.querySelectorAll('[data-ktest]').forEach((x) => x.onclick = async () => { if (!confirm('키 시험 확인 · 이 키로 모델 목록 주소 1회 호출(키만 확인)')) return; x.disabled = true; try { const r = await api('POST', O(`/judge-keys/${x.dataset.ktest}/test`), {}); toast(r.ok ? '키 확인' : `키 시험 실패: ${r.error}`, !r.ok); renderConnections(); } catch (e) { toast(e.message, true); } finally { x.disabled = false; } });
    // 서비스 설정에서 [채점 모델 추가·관리]로 왔으면 채점 모델 카드로
    { const x = b.querySelector('[data-rfsave]'); if (x) x.onclick = async () => { try { await api('POST', O('/response-format'), { response_format: b.querySelector('[data-rf]').value }); toast('응답 형식 설명 저장 완료 · 다음 실행부터 채점에 포함'); renderConnections(); } catch (e) { toast(e.message, true); } }; }
    if (S.scrollRf) { S.scrollRf = false; const rc = b.querySelector('[data-rfcard]'); if (rc) setTimeout(() => rc.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }
    if (S.scrollJudges) { S.scrollJudges = false; const jc = b.querySelector('[data-judgecard]'); if (jc) setTimeout(() => jc.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }
    b.querySelectorAll('[data-t]').forEach((x) => x.onclick = () => targetEditor(targets.find((t) => t.id === x.dataset.t)));
    b.querySelectorAll('[data-j]').forEach((x) => x.onclick = () => c && judgeEditor(judges.find((j) => j.id === x.dataset.j)));
  }
  async function targetEditor(t0) {
    const c = perm('connections');
    const x = t0 || { name: '', kind: 'json_http', config: JSON.parse(JSON.stringify(PRESETS.tour.config)) };
    const t = t0 && t0.id ? t0 : null;   // 프리셋으로 연 새 대상은 아직 id가 없다
    const cfg = x.config, rs = cfg.response || {};
    const samples = (await api('GET', P('/samples'))).items;
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${t ? esc(t.name) : '평가 대상 추가'}</h3>${t ? `<span class="muted">연결 v${t.version}</span>` : ''}<span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      ${x.kind === 'demo' ? '<div class="ev-note">데모 대상: 가상 업체 API의 모의 응답 생성 · 설정 변경 불가</div>' : `
      ${!t ? `<label class="f">예시에서 시작</label><div class="ev-tabs">${Object.entries(PRESETS).map(([k, p]) => `<button class="sm" data-preset="${k}">${esc(p.label)}</button>`).join('')}</div>` : ''}
      <div class="form2"><div><label class="f">표시 이름</label><input data-k="name" value="${esc(x.name)}"></div><div><label class="f">연결 방식</label><select data-k="kind"><option value="json_http" ${x.kind === 'json_http' ? 'selected' : ''}>JSON HTTP</option><option value="openai_chat" ${x.kind === 'openai_chat' ? 'selected' : ''}>OpenAI 호환 채팅</option></select></div></div>
      <div data-kind="json_http"><div class="form2"><div><label class="f">서버 주소</label><input data-c="url" value="${esc(cfg.url || '')}"></div><div><label class="f">메서드</label><select data-c="method">${['POST', 'GET', 'PUT'].map((mm) => `<option ${(cfg.method || 'POST') === mm ? 'selected' : ''}>${mm}</option>`).join('')}</select></div></div>
        <label class="f">요청 본문 매핑 <span class="hint">JSON, {{input.필드}}와 샘플 ID {{sample.id}}만 사용 가능(정답·근거·기준 전송 불가) · 샘플에 없는 필드는 요청에서 제외</span></label><textarea class="code" data-cj="body_template" style="min-height:120px">${esc(J(cfg.body_template ?? {}))}</textarea>
        <label class="f">고정 헤더 <span class="hint">JSON, 비밀 값 입력 금지 · 아래 인증 사용</span></label><textarea class="code" data-cj="headers">${esc(J(cfg.headers || {}))}</textarea></div>
      <div data-kind="openai_chat"><div class="form2"><div><label class="f">base URL</label><input data-c="base_url" value="${esc(cfg.base_url || '')}"></div><div><label class="f">모델</label><input data-c="model" value="${esc(cfg.model || '')}"></div>
        <div><label class="f">사용자 메시지 전송 input 필드</label><input data-c="user_field" value="${esc(cfg.user_field || 'query')}"></div><div><label class="f">시스템 프롬프트(선택)</label><input data-c="system_prompt" value="${esc(cfg.system_prompt || '')}"></div></div></div>
      <div class="form2"><div><label class="f">인증</label><select data-a="type"><option value="none" ${(cfg.auth || {}).type === 'none' ? 'selected' : ''}>없음</option><option value="bearer" ${(cfg.auth || {}).type === 'bearer' ? 'selected' : ''}>Bearer 토큰</option><option value="header" ${(cfg.auth || {}).type === 'header' ? 'selected' : ''}>헤더에 키</option></select></div>
        <div><label class="f">키 헤더 이름 <span class="hint">'헤더에 키'일 때</span></label><input data-a="header" value="${esc((cfg.auth || {}).header || 'x-api-key')}"></div></div>
      <div data-kind="json_http"><h4>응답 매핑 <span class="muted small">점 구분 경로 · 비우면 해당 없음 · 구조화 출력의 빈 값은 본문 전체</span></h4><div class="form2">
        ${[['text_path', '텍스트(text)'], ['structured_path', '구조화 출력(structured)'], ['blocked_path', '차단 여부(state.blocked)'], ['retrieval_path', '검색 근거(retrieval)'], ['tool_trace_path', '도구 기록(tool_trace)'], ['state_path', '상태(state)'], ['usage_path', '사용량(usage)'], ['version_path', '서비스 버전']].map(([k, l]) => `<div><label class="f">${l}</label><input data-r="${k}" value="${esc(rs[k] ?? '')}"></div>`).join('')}
        <div><label class="f">text 경로 여러 개 <span class="hint">쉼표 구분, 줄바꿈 연결(입력 시 위 text 경로 대체)</span></label><input data-rl="text_paths" value="${esc((rs.text_paths || []).join(', '))}"></div>
        <div><label class="f">필수 필드 <span class="hint">쉼표 구분, 구조화 필드 중 응답 필수 필드</span></label><input data-rl="required_fields" value="${esc((rs.required_fields || []).join(', '))}"></div>
        <div style="grid-column:1/-1"><label class="f">구조화 필드 매핑 <span class="hint">JSON {"이름": "응답 경로"}, 중첩 응답의 판정 사용 값만 평평하게 추출(입력 시 위 구조화 출력 경로 대체)</span></label><textarea class="code" data-cj-resp="structured_fields">${esc(rs.structured_fields ? J(rs.structured_fields) : '')}</textarea></div>
        <div><label class="f">필수 출력 <span class="hint">없으면 HTTP 200이라도 대상 응답 오류</span></label><label class="chk"><input type="checkbox" data-req="text" ${(rs.required || []).includes('text') ? 'checked' : ''}> text</label> <label class="chk"><input type="checkbox" data-req="structured" ${(rs.required || []).includes('structured') ? 'checked' : ''}> structured</label></div></div></div>
      <h4>운영</h4><div class="form2">
        <div><label class="f">시간 제한(초)</label><input type="number" data-n="timeout_ms" value="${Math.round((cfg.timeout_ms || 30000) / 1000)}"></div><div><label class="f">초당 호출 한도 <span class="hint">7초에 1회면 0.14</span></label><input type="number" step="0.01" data-n="rps" value="${cfg.rps || 2}"></div>
        <div><label class="f">429 수신 시 대기(초) <span class="hint">비우면 지수 지연</span></label><input type="number" data-n="retry_wait_429_ms" value="${cfg.retry_wait_429_ms != null ? Math.round(cfg.retry_wait_429_ms / 1000) : ''}"></div>
        <div><label class="f">서비스 버전 기록 <span class="hint">대상 미제공 시 '미확인'</span></label><input data-c="service_version" value="${esc(cfg.service_version || '')}"></div><div><label class="f">멱등 키 헤더(선택)</label><input data-c="idempotency_header" value="${esc(cfg.idempotency_header || '')}" placeholder="Idempotency-Key"></div>
        <div><label class="chk"><input type="checkbox" data-b="test_env" ${cfg.test_env !== false ? 'checked' : ''}> 테스트 환경</label><br><label class="chk"><input type="checkbox" data-b="side_effects" ${cfg.side_effects === 'possible' ? 'checked' : ''}> 실제 업무 데이터 변경 가능(자동 재전송 안 함)</label><br><label class="chk"><input type="checkbox" data-b="retry_transient" ${cfg.retry_transient !== false ? 'checked' : ''}> 429·일시적 오류 재시도(최대 2회)</label></div></div>`}
      <div data-out></div>
      ${c ? `<div class="ev-stickybar"><div class="ev-row">${x.kind !== 'demo' ? `<button class="pri" data-save>${t ? '저장' : '추가'}</button>` : ''}${t && t.kind !== 'demo' ? `<input type="password" data-sec placeholder="새 비밀 값(API 키·토큰)" style="flex:1;min-width:140px" autocomplete="new-password"><button data-setsec>비밀 값 교체</button>` : ''}</div>
        ${t ? `<div class="ev-row" style="margin-top:8px"><select data-ts style="flex:1;min-width:140px">${samples.map((s) => `<option value="${esc(s._row)}">${esc(s.sample_id)}</option>`).join('')}</select><button data-test>연결 시험 · 실제 요청 1회</button>${t.kind !== 'demo' ? '<button class="danger" data-delt>삭제</button>' : ''}</div><div class="muted small">연결 시험은 사용량에 포함 · 연결 성공은 서비스 품질 통과 아님</div>` : ''}</div>` : ''}`, { wide: true });
    const el = m.el;
    const sync = () => { const k = (el.querySelector('[data-k="kind"]') || {}).value || x.kind; el.querySelectorAll('[data-kind]').forEach((d) => d.hidden = d.dataset.kind !== k); };
    const kk = el.querySelector('[data-k="kind"]'); if (kk) kk.onchange = sync; sync();
    el.querySelectorAll('[data-preset]').forEach((p) => p.onclick = () => { const pr = PRESETS[p.dataset.preset]; m.close(); targetEditor({ name: '', kind: pr.kind, config: JSON.parse(JSON.stringify(pr.config)), _new: true }); });
    const collect = () => {
      const g = (s) => el.querySelector(s);
      const kind = g('[data-k="kind"]').value, conf = {};
      el.querySelectorAll('[data-c]').forEach((i) => { if (i.closest('[data-kind]') && i.closest('[data-kind]').dataset.kind !== kind) return; if (i.value !== '') conf[i.dataset.c] = i.value; });
      if (kind === 'json_http') {
        el.querySelectorAll('[data-cj]').forEach((i) => { conf[i.dataset.cj] = parseJ(i.value, i.dataset.cj === 'headers' ? '헤더' : '요청 본문 매핑'); });
        const resp = {}; el.querySelectorAll('[data-r]').forEach((i) => { if (i.value !== '' || i.dataset.r === 'structured_path' && g('[data-req="structured"]').checked) resp[i.dataset.r] = i.value; });
        el.querySelectorAll('[data-rl]').forEach((i) => { const l = i.value.split(',').map((x) => x.trim()).filter(Boolean); if (l.length) resp[i.dataset.rl] = l; });
        const sf = el.querySelector('[data-cj-resp]').value.trim(); if (sf) resp.structured_fields = parseJ(sf, '구조화 필드 매핑');
        resp.required = [...el.querySelectorAll('[data-req]:checked')].map((i) => i.dataset.req); conf.response = resp;
      }
      conf.auth = { type: g('[data-a="type"]').value, header: g('[data-a="header"]').value, secret: 'api_key' };
      conf.timeout_ms = Number(g('[data-n="timeout_ms"]').value || 30) * 1000; conf.rps = Number(g('[data-n="rps"]').value || 2);
      const w429 = g('[data-n="retry_wait_429_ms"]').value; if (w429 !== '') conf.retry_wait_429_ms = Number(w429) * 1000;
      if (x.config && x.config.note) conf.note = x.config.note;
      conf.test_env = g('[data-b="test_env"]').checked; conf.side_effects = g('[data-b="side_effects"]').checked ? 'possible' : 'none'; conf.retry_transient = g('[data-b="retry_transient"]').checked;
      return { name: g('[data-k="name"]').value.trim(), kind, config: conf };
    };
    const sv = el.querySelector('[data-save]'); if (sv) sv.onclick = async () => { try { const body = collect(); const r = await api('POST', t ? P(`/targets/${t.id}`) : P('/targets'), body); toast(t ? `저장 완료(연결 v${r.version})` : '대상 추가 완료 · 비밀 값 입력 후 연결 시험 필요'); m.close(); await renderConnections(); if (!t) { const l = await api('GET', P('/targets')); targetEditor(l.find((y) => y.id === r.id)); } } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); } };
    const ss = el.querySelector('[data-setsec]'); if (ss) ss.onclick = async () => { const v2 = el.querySelector('[data-sec]').value; try { await api('POST', P(`/targets/${t.id}/secret`), { name: 'api_key', value: v2 }); el.querySelector('[data-sec]').value = ''; toast(v2 ? '비밀 값 교체 완료(화면에는 설정 여부만 표시)' : '비밀 값 삭제 완료'); renderConnections(); } catch (e) { toast(e.message, true); } };
    const ts = el.querySelector('[data-test]'); if (ts) ts.onclick = async () => { ts.disabled = true; el.querySelector('[data-out]').innerHTML = '<p class="muted">실제 요청 1회 전송 중…</p>'; try { const r = await api('POST', P(`/targets/${t.id}/test`), { sample_row: el.querySelector('[data-ts]').value });
      el.querySelector('[data-out]').innerHTML = `<div class="${r.ok ? 'ev-note' : 'ev-err'}"><b>${r.ok ? '응답 확인' : '연결 시험 실패'}</b> · HTTP ${r.http_status ?? '-'} · ${r.ms ?? '-'}ms ${r.error ? `(${esc(r.error.message)})` : ''}<br>매핑 출력: text ${r.mapped.text ? '있음' : '없음'} · structured ${r.mapped.structured ? '있음' : '없음'} · retrieval ${r.mapped.retrieval ? '있음' : '없음'} · state ${r.mapped.state ? '있음' : '없음'}<br><span class="small">${esc(r.note)}</span></div>
        <div class="ev-cols"><div><h4>전송 요청</h4><pre>${esc(J(r.request))}</pre></div><div><h4>정규화 출력</h4><pre>${esc(J(r.normalized))}</pre></div></div><details><summary>원 응답</summary><pre>${esc(r.raw)}</pre></details>`; } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); } finally { ts.disabled = false; } };
    const dt = el.querySelector('[data-delt]'); if (dt) dt.onclick = async () => { if (!confirm('대상 삭제 확인 · 비밀 값도 함께 삭제 · 실행 기록은 유지')) return; await api('DELETE', P(`/targets/${t.id}`)); m.close(); renderConnections(); };
  }
  // 공급자 키 편집(2026-11-24): 연결 종류 + 주소 + 인증 머리글 + 키 이름(+ 처음 API 키)
  const KEYHELP = { openai: ['OpenAI Platform', 'https://api.openai.com/v1', 'Authorization'], anthropic: ['Claude Console', 'https://api.anthropic.com', 'x-api-key'], gemini: ['Google AI Studio', 'https://generativelanguage.googleapis.com/v1beta', 'x-goog-api-key'] };
  function keyEditor(k) {
    const x = k || { name: '', provider: 'openai_compatible', base_url: '', auth_header: 'authorization' };
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${k ? esc(k.name) : '공급자 키 추가'}</h3><span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      <div class="form2"><div><label class="f">키 이름 <span class="hint">예: 공급자 키 2 — 모델 이름 뒤에 표시</span></label><input data-k="name" value="${esc(x.name)}"></div>
        <div><label class="f">연결 종류</label><select data-k="provider">${[['openai_compatible', 'OpenAI 호환(공급자·vLLM 등)'], ['openai', 'OpenAI'], ['azure_openai', 'Azure OpenAI'], ['anthropic', 'Anthropic'], ['gemini', 'Gemini']].map(([v, l]) => `<option value="${v}" ${x.provider === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div data-pv="openai_compatible openai anthropic gemini"><label class="f">base URL <span class="hint">OpenAI·Anthropic·Gemini는 비우면 기본 주소</span></label><input data-k="base_url" value="${esc(x.base_url || '')}" placeholder="https://api.example.com/v1"></div>
        <div data-pv="azure_openai"><label class="f">Azure 엔드포인트</label><input data-k="endpoint" value="${esc(x.endpoint || '')}"></div>
        <div data-pv="azure_openai"><label class="f">API 버전</label><input data-k="api_version" value="${esc(x.api_version || '')}" placeholder="예: 2024-10-21"></div>
        <div data-pv="openai_compatible"><label class="f">키 헤더</label><select data-k="auth_header"><option value="authorization" ${x.auth_header !== 'api-key' ? 'selected' : ''}>Authorization: Bearer</option><option value="api-key" ${x.auth_header === 'api-key' ? 'selected' : ''}>api-key</option></select></div>
        <div><label class="f">동시 호출 상한 <span class="hint">이 키 사용 채점 모델들의 호출 합(기본 2) — 공급자 429 방지</span></label><input type="number" min="1" max="32" data-k="concurrency" value="${esc(x.concurrency || 2)}"></div>
        ${k ? '' : '<div><label class="f">API 키 <span class="hint">저장 후 다시 표시 안 됨 · 나중에 [키 교체]로 입력 가능</span></label><input type="password" data-k="secret" autocomplete="new-password"></div>'}</div>
      <div class="ev-note small" data-khelp hidden></div>
      <div data-out></div><div class="ev-row end" style="margin-top:8px">${k ? '<button class="danger" data-del>키 삭제</button><span style="flex:1"></span>' : ''}<button data-close>취소</button><button class="pri" data-save>${k ? '저장' : '추가'}</button></div>`);
    const el = m.el, g = (n) => { const i = el.querySelector(`[data-k="${n}"]`); return i ? i.value.trim() : ''; };
    const sync = () => { const pv = g('provider'); el.querySelectorAll('[data-pv]').forEach((d) => { d.hidden = !d.dataset.pv.split(' ').includes(pv); });
      const h = KEYHELP[pv], hb = el.querySelector('[data-khelp]'); hb.hidden = !h; if (h) hb.textContent = `키 발급: ${h[0]} · 인증 헤더 ${h[2]} · 추가 후 [키 시험] → [모델 추가]`;
      el.querySelector('[data-k="base_url"]').placeholder = h ? h[1] : 'https://api.example.com/v1'; };
    el.querySelector('[data-k="provider"]').onchange = sync; sync();
    el.querySelector('[data-save]').onclick = async () => { try { await api('POST', k ? O(`/judge-keys/${k.id}`) : O('/judge-keys'), { name: g('name'), provider: g('provider'), base_url: g('base_url'), endpoint: g('endpoint'), api_version: g('api_version'), auth_header: g('auth_header'), concurrency: Number(g('concurrency')) || 2, secret: g('secret') || undefined }); toast('저장 완료'); m.close(); renderConnections(); } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); } };
    const dl = el.querySelector('[data-del]'); if (dl) dl.onclick = async () => { if (!confirm('키 삭제 확인 · 키 아래 모델이 있으면 삭제 불가')) return; try { await api('DELETE', O(`/judge-keys/${k.id}`)); m.close(); renderConnections(); } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); } };
  }
  // 채점 모델 편집(2026-11-24 다중 채점): 연결 종류 OpenAI 호환(공급자·vLLM 등) · OpenAI · Azure OpenAI · Anthropic · 모의(연습용 서비스만). 개수 제한 없음, 비활성으로 끌 수 있음
  function judgeEditor(j, keyArg, notes) {
    // 공급자 키 아래 모델이면(새로 추가하거나 key_id가 있는 모델) 연결 종류·주소·인증·API 키는 키에서 — 여기서는 모델 ID·온도 등만
    const keyRef = keyArg || (j && j.key) || null;
    const x = j || { name: '', provider: keyRef ? keyRef.provider : 'openai_compatible', config: { base_url: '', model: '', json_mode: true, temperature: 0, active: true } }, c = x.config;
    const demoOrg = !!(curOrg() && curOrg().demo);
    const PV = [['openai_compatible', 'OpenAI 호환(공급자·vLLM 등 — base URL·모델 ID)'], ['openai', 'OpenAI(모델 ID)'], ['azure_openai', 'Azure OpenAI(엔드포인트·배포 이름·API 버전)'], ['anthropic', 'Anthropic Messages'], ['gemini', 'Gemini'], ...(demoOrg || x.provider === 'demo' ? [['demo', '모의 채점 모델(연습용 서비스만)']] : [])];
    const m = modal(`<div class="ev-head"><h3 style="margin:0">${j ? esc(j.name) : '채점 모델 추가'}</h3>${c.active === false ? badge('warn', '비활성') : ''}<span class="sp" style="flex:1"></span><button data-close>닫기</button></div>
      ${keyRef ? `<div class="ev-note small">공급자 키 <b>${esc(keyRef.name)}</b> 아래 모델 — 연결 종류·주소·API 키는 키 설정 사용 · 화면에는 모델 이름으로 표시${j && j.name !== (j.display_name || '').split(' · ')[0] ? `, 지난 실행에는 등록 이름 '${esc(j.name)}'으로 표시` : ''}</div>` : ''}
      <div class="form2">${keyRef ? `<div><label class="f">모델 이름 <span class="hint">비우면 모델 ID</span></label><input data-c="label" value="${esc(c.label || '')}" placeholder="예: DeepSeek-V4-Pro"></div>` : `<div><label class="f">표시 이름</label><input data-k="name" value="${esc(x.name)}"></div>`}<div ${keyRef ? 'hidden' : ''}><label class="f">연결 종류</label><select data-k="provider">${PV.map(([v, l]) => `<option value="${v}" ${x.provider === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div data-pv="openai_compatible openai anthropic gemini"><label class="f">base URL <span class="hint">OpenAI·Anthropic·Gemini는 비우면 기본 주소</span></label><input data-c="base_url" value="${esc(c.base_url || '')}" placeholder="https://…/v1"></div>
        <div data-pv="openai anthropic gemini" data-mpick style="grid-column:1/-1"></div>
        <div data-pv="openai_compatible openai anthropic gemini azure_openai" data-midbox><label class="f">모델 ID <span class="hint" data-pv="azure_openai">Azure는 선택(기록용)</span></label><input data-c="model" value="${esc(c.model || '')}" placeholder="관리자가 허용한 모델 이름"></div>
        <div data-pv="azure_openai"><label class="f">Azure 엔드포인트</label><input data-c="endpoint" value="${esc(c.endpoint || '')}" placeholder="https://<리소스>.openai.azure.com"></div>
        <div data-pv="azure_openai"><label class="f">배포 이름</label><input data-c="deployment" value="${esc(c.deployment || '')}"></div>
        <div data-pv="azure_openai"><label class="f">API 버전</label><input data-c="api_version" value="${esc(c.api_version || '')}" placeholder="예: 2024-10-21"></div>
        <div data-pv="openai_compatible"><label class="f">키 헤더</label><select data-c="auth_header"><option value="authorization" ${c.auth_header !== 'api-key' ? 'selected' : ''}>Authorization: Bearer</option><option value="api-key" ${c.auth_header === 'api-key' ? 'selected' : ''}>api-key</option></select></div>
        <div data-pv="demo"><label class="f">모의 성향 <span class="hint">다중 채점 시험용</span></label><select data-c="persona">${[['normal', '그대로'], ['strict', '엄격(통과를 실패로)'], ['lenient', '너그러움(실패를 통과로)'], ['abstain', '기권(호출 오류)'], ['quota', '한도 초과(429 — 일시정지 시험용)']].map(([v, l]) => `<option value="${v}" ${(c.persona || 'normal') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div data-pv="openai anthropic gemini" data-effbox hidden></div>
        <div data-pv="openai_compatible openai anthropic gemini azure_openai" data-tempbox><label class="f">온도 <span class="hint" data-temphint></span></label><input type="number" step="0.1" data-n="temperature" value="${c.temperature != null ? c.temperature : 0}"></div>
        <div data-pv="openai_compatible openai anthropic gemini azure_openai"><label class="f">최대 출력 토큰 <span class="hint" data-maxhint></span></label><input type="number" data-n="max_tokens" value="${c.max_tokens || ''}" placeholder="기본값"></div>
        <div data-pv="gemini"><label class="f">JSON 스키마 전달 방식 <span class="hint">연결 시험이 스키마 칸 때문에 400이면 변경</span></label><select data-c="gemini_schema"><option value="">responseFormat(기본)</option><option value="responseJsonSchema" ${c.gemini_schema === 'responseJsonSchema' ? 'selected' : ''}>responseMimeType + responseJsonSchema</option></select></div>
        <div data-pv="openai_compatible openai anthropic gemini azure_openai"><label class="f">시간 제한(초)</label><input type="number" data-n="timeout_s" value="${c.timeout_ms ? Math.round(c.timeout_ms / 1000) : ''}" placeholder="120"></div>
        <div><label class="f">사용</label><label class="chk"><input type="checkbox" data-active ${c.active !== false ? 'checked' : ''}> 활성(끄면 새 실행에서 선택 불가)</label></div></div>
      <div data-pv="openai_compatible openai anthropic gemini azure_openai"><label class="f">외부 전달 자료 안내 <span class="hint">평가하기 미리보기에 표시</span></label><input data-c="data_notice" value="${esc(c.data_notice || '')}" placeholder="예: 질문·출력·참고정보를 이 공급자에게 전달(보관 정책: …)">
      <label class="f">마스킹 규칙 <span class="hint">JSON 배열 [{"pattern":"정규식","replace":"[가림]"}] · 채점 모델 전송 전 적용 · 판정 기록에 규칙 수와 버전 기록</span></label><textarea class="code" data-masking>${esc(J(c.masking || []))}</textarea>
      <label class="f">추가 요청 본문(선택) <span class="hint">JSON, 공급자별 옵션<span data-pv="openai anthropic gemini"> · 요청 틀이 정하는 칸과 겹치면 전송 제외</span></span></label><textarea class="code" data-extra>${esc(J(c.extra_body || {}))}</textarea></div>
      <div data-out></div>
      <div class="ev-stickybar"><div class="ev-row"><button class="pri" data-save>${j ? '저장' : '추가'}</button>${j && x.provider !== 'demo' ? `${keyRef ? '' : '<input type="password" data-sec placeholder="새 API 키(저장 후 다시 표시 안 됨)" style="flex:1;min-width:140px" autocomplete="new-password"><button data-setsec>키 교체</button>'}<button data-test title="누를 때만 실제 1회 호출(이 모델 + 키)">연결 시험 · 호출 1회</button>` : ''}${j ? '<button class="danger" data-del>삭제</button>' : ''}</div></div>`, { wide: true });
    const el = m.el;
    el.querySelector('[data-save]').onclick = async () => {
      try { const pv = el.querySelector('[data-k="provider"]').value, vis = (n) => !n.closest('[data-pv]') || n.closest('[data-pv]').dataset.pv.split(' ').includes(pv);
        const conf = {}; el.querySelectorAll('[data-c]').forEach((i) => { if (i.value !== '' && vis(i)) conf[i.dataset.c] = i.value; });
        const nv = (k) => { const n = el.querySelector(`[data-n="${k}"]`); return n && vis(n) && n.value !== '' ? Number(n.value) : null; };
        if (nv('max_tokens') != null) conf.max_tokens = nv('max_tokens'); if (nv('temperature') != null) conf.temperature = nv('temperature'); if (nv('timeout_s') != null) conf.timeout_ms = nv('timeout_s') * 1000;
        Object.assign(conf, off.collect(conf)); if (OFFICIAL.includes(pv) && conf.data_notice === undefined) conf.data_notice = '';
        conf.active = el.querySelector('[data-active]').checked; if (pv !== 'demo') conf.json_mode = c.json_mode !== false;
        conf.masking = parseJ(el.querySelector('[data-masking]').value, '마스킹 규칙'); if (!Array.isArray(conf.masking)) conf.masking = []; const ex = parseJ(el.querySelector('[data-extra]').value, '추가 요청 본문'); if (Object.keys(ex).length) conf.extra_body = ex;
        if (keyRef) for (const f of ['base_url', 'endpoint', 'api_version', 'auth_header']) delete conf[f];
        const r = await api('POST', j ? O(`/judges/${j.id}`) : O('/judges'), { name: keyRef ? '' : el.querySelector('[data-k="name"]').value, provider: el.querySelector('[data-k="provider"]').value, config: conf, ...(keyRef ? { key_id: keyRef.id } : {}) }); toast('저장 완료'); m.close(); renderConnections(); if (!j || r.warnings) { const l = await api('GET', O('/judges')); judgeEditor(l.find((y) => y.id === r.id), null, r.warnings); } }
      catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); }
    };
    // 키 아래 모델: 주소·인증 칸은 숨김(키에서 읽음)
    const syncPv = () => { const pv = el.querySelector('[data-k="provider"]').value; el.querySelectorAll('[data-pv]').forEach((d) => { const keyLevel = keyRef && d.querySelector('[data-c="base_url"], [data-c="endpoint"], [data-c="api_version"], [data-c="auth_header"]'); d.hidden = keyLevel || !d.dataset.pv.split(' ').includes(pv); }); off.sync(pv); };
    const off = officialFields(el, { j, c, keyRef });
    el.querySelector('[data-k="provider"]').onchange = syncPv; syncPv();
    if (notes && notes.length) el.querySelector('[data-out]').innerHTML = `<div class="ev-warn small"><b>저장 완료 · 확인 필요</b><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>`;
    const ss = el.querySelector('[data-setsec]'); if (ss) ss.onclick = async () => { try { await api('POST', O(`/judges/${j.id}/secret`), { value: el.querySelector('[data-sec]').value }); el.querySelector('[data-sec]').value = ''; toast('키 교체 완료'); renderConnections(); } catch (e) { toast(e.message, true); } };
    const ts = el.querySelector('[data-test]'); if (ts) ts.onclick = async () => { ts.disabled = true; try { const r = await api('POST', O(`/judges/${j.id}/test`), {}); el.querySelector('[data-out]').innerHTML = `<div class="${r.ok ? 'ev-note' : 'ev-err'}">${r.ok ? `연결 확인 · ${esc(r.model)} · 판정 ${esc(VK[r.verdict] || r.verdict)}: ${esc(r.reason)}` : `${r.scope === 'key' ? '<b>키 문제</b>(API 키·권한) — ' : r.scope === 'model' ? '<b>모델 문제</b>(모델 ID·구조화 출력 지원 등) — ' : ''}${esc(r.error || r.reason)}`}${r.hint ? `<div><b>${esc(r.hint)}</b></div>` : ''}${r.call ? callHtml(r.call) : ''}${r.frame ? `<details class="small"><summary>전송한 요청 틀 <span class="muted">본문·키 제외</span></summary><pre>${esc(J(r.frame))}</pre></details>` : ''}</div>`; renderConnections(); } catch (e) { el.querySelector('[data-out]').innerHTML = errBox(e); } finally { ts.disabled = false; } };
    const dl = el.querySelector('[data-del]'); if (dl) dl.onclick = async () => { if (!confirm('채점 모델 삭제 확인')) return; await api('DELETE', O(`/judges/${j.id}`)); m.close(); renderConnections(); };
  }

  // 공식 API 세 곳의 모델 선택 목록과 모델 규칙에 따라 바뀌는 칸(2026-12-08 지시)
  function officialFields(el, { j, c, keyRef }) {
    const q = (s) => el.querySelector(s), idIn = q('[data-c="model"]'), temp = q('[data-n="temperature"]');
    let pv = null, L = null, open = !(j && c.model), direct = false, term = '', busy = false, err = '', eff = c.effort || '', budget = c.thinking_budget, noticeAuto = '', effFor = (j && c.model) || null;
    const isOff = () => OFFICIAL.includes(pv);
    const ruleOf = (id) => { if (!L || !id) return null; const hit = L.items.find((x) => x.id === id) || (pv !== 'gemini' && L.items.find((x) => x.known && id.startsWith(`${x.id}-`) && /^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(id.slice(x.id.length + 1)))); return hit ? { ...hit, id } : { ...L.fallback, id, name: id, direct: true }; };
    const price = (r) => (r.price ? `$${r.price.input} / $${r.price.output}` : '가격 미확인');
    const stBadge = (r) => badge({ available: 'ok', unavailable: 'fail', unknown: 'warn' }[r.state] || '', r.state_ko || '확인 안 됨');
    const line = (r) => `<span class="muted small">입력 ${num(r.input_limit)} · 출력 ${num(r.max_output)} 토큰 · ${esc(price(r))}</span>`;
    const GROUPS = [['current', '현행'], ['previous', '이전'], ['preview', '미리보기'], ['retiring', '종료 예정'], ['unknown', '규칙 미확인']];
    function listHtml() {
      const t = term.trim().toLowerCase(), its = L.items.filter((x) => !t || `${x.name} ${x.id}`.toLowerCase().includes(t));
      return GROUPS.map(([k, l]) => { const g = its.filter((x) => x.status === k); return g.length ? `<div class="ev-mgrp">${l} <span class="muted">${g.length}</span></div>${g.map((r) => `<button type="button" class="ev-mrow ${r.id === idIn.value.trim() ? 'on' : ''}" data-mid="${esc(r.id)}" ${r.selectable ? '' : 'disabled'}><span class="m"><b>${esc(r.name)}</b> <span class="mono small">${esc(r.id)}</span>${r.note ? `<span class="muted small n">${esc(r.note)}</span>` : ''}</span><span class="i">${line(r)}</span><span class="b">${k === 'retiring' || r.retired ? ruleBadge(r) : ''}${stBadge(r)}</span></button>`).join('')}` : ''; }).join('') || '<div class="muted small" style="padding:8px">검색 결과 없음</div>';
    }
    function drawPick() {
      const box = q('[data-mpick]'); if (!isOff()) { box.innerHTML = ''; return; }
      if (!L) { box.innerHTML = `<label class="f">모델</label><div class="muted small">${err ? esc(err) : '목록 불러오는 중'}</div>`; return; }
      const r = ruleOf(idIn.value.trim());
      box.innerHTML = `<div class="ev-row" style="margin-top:8px"><label class="f" style="margin:0">모델</label><span class="muted small">목록 ${esc(L.list_version)} · 기준일 ${esc(L.as_of)} · 가격은 100만 토큰당 입력 / 출력 USD(참고용)</span></div>
        <div class="ev-msel">${r ? `<span><b>${esc(r.name)}</b> <span class="mono small">${esc(r.id)}</span> ${r.direct ? badge('warn', '직접 입력') : `${ruleBadge(r)} ${stBadge(r)}`}<br>${line(r)}${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ''}</span>` : '<span class="muted">모델 선택 필요</span>'}<button type="button" class="sm" data-mopen>${open ? '목록 접기' : '모델 변경'}</button></div>
        ${open ? `<div class="ev-mbox"><div class="ev-row"><input data-msearch placeholder="이름·모델 ID 검색" value="${esc(term)}" style="flex:1;min-width:140px"><button type="button" class="sm" data-mload ${!keyRef || !L.key_set || busy ? 'disabled' : ''}>${busy ? '불러오는 중' : '모델 목록 불러오기'}</button></div>
          <div class="muted small">${L.loaded_at ? `이 키로 불러온 시각 ${fmt(L.loaded_at)}${pv !== 'anthropic' ? ` · 채점에 사용 불가한 모델 ${L.filtered}개 제외` : ''}` : !keyRef ? '공급자 키 아래 모델만 불러오기 가능' : L.key_set ? '이 키로 아직 불러오지 않음 · 버튼을 선택할 때만 호출' : 'API 키 미설정 — 키 입력 후 불러오기 가능 · 지금도 모델 선택·등록 가능'}${pv === 'gemini' ? ' · Gemini 목록은 키 존재만 확인 — 채점 가능 여부는 연결 시험으로 확인 필요' : ''}</div>
          ${err ? `<div class="ev-err small">${esc(err)}</div>` : ''}<div class="ev-mlist" data-mlist>${listHtml()}</div><button type="button" class="sm" data-mdirect>모델 ID 직접 입력</button></div>` : ''}`;
      const on = (s, f) => { const b = box.querySelector(s); if (b) b.onclick = f; };
      on('[data-mopen]', () => { open = !open; drawPick(); });
      on('[data-mdirect]', () => { direct = true; open = false; draw(); idIn.focus(); });
      on('[data-mload]', async () => { busy = true; err = ''; drawPick(); try { const x = await api('POST', O(`/judge-keys/${keyRef.id}/models`), {}); L = x.list; if (!x.ok) err = `${x.scope === 'key' ? '키 문제' : '불러오기 실패'}: ${x.error}`; renderConnections(); } catch (e) { err = e.message; } busy = false; draw(); });
      const bind = () => box.querySelectorAll('[data-mid]').forEach((b) => b.onclick = () => { idIn.value = b.dataset.mid; direct = false; open = false; draw(); });
      bind(); const s = box.querySelector('[data-msearch]'); if (s) s.oninput = () => { term = s.value; box.querySelector('[data-mlist]').innerHTML = listHtml(); bind(); };
    }
    const tempOk = (r) => r && (r.temperature === 'yes' || (r.temperature === 'effort_none' && eff === 'none'));
    function drawTemp() {
      const r = isOff() ? ruleOf(idIn.value.trim()) : null, lock = isOff() && !tempOk(r);
      temp.disabled = lock; temp.placeholder = lock ? '미전송' : ''; if (isOff()) temp.value = lock ? '' : temp.value !== '' ? temp.value : c.temperature != null ? c.temperature : 0;
      q('[data-temphint]').textContent = !isOff() || !r ? '' : !lock ? '' : r.temperature === 'effort_none' ? '추론 강도가 none일 때만 받음' : r.known ? ({ ignored: '온도 미전송 — 모델이 값을 무시', default: '온도 미전송 — 기본값 유지 권고' }[r.temperature_why] || '이 모델은 온도를 받지 않음') : '규칙 미확인 모델 — 온도 미전송';
    }
    function draw() {
      drawPick(); const r = isOff() ? ruleOf(idIn.value.trim()) : null, eb = q('[data-effbox]');
      q('[data-midbox]').hidden = isOff() && !direct; q('[data-maxhint]').textContent = isOff() ? `추론 토큰 포함${r && r.max_output ? ` · 모델 최대 ${num(r.max_output)}` : ''}` : '';
      const mx = q('[data-n="max_tokens"]'), to = q('[data-n="timeout_s"]');
      mx.placeholder = isOff() && L ? String(Math.min(L.max_output_default, (r && r.max_output) || Infinity)) : '기본값'; to.placeholder = isOff() && L ? String(L.timeout_s_default) : '120';
      const nt = q('[data-c="data_notice"]'); if (!j && L && isOff() && (nt.value === '' || nt.value === noticeAuto)) nt.value = noticeAuto = L.data_notice; else if (!j && !isOff() && nt.value && nt.value === noticeAuto) nt.value = noticeAuto = '';
      eb.hidden = !(r && r.effort); eb.innerHTML = '';
      if (r && r.effort && r.effort.param === 'thinkingBudget') { eb.innerHTML = `<label class="f">추론 토큰 상한 <span class="hint">thinkingBudget · 0이면 추론 없음</span></label><input type="number" min="-1" step="1" data-budget value="${budget != null ? budget : r.effort.default}">`; eb.querySelector('[data-budget]').oninput = (e) => { budget = e.target.value === '' ? null : Number(e.target.value); }; }
      else if (r && r.effort) {
        if (r.id !== effFor && effFor != null) eff = ''; effFor = r.id;   // 모델을 바꾸면 그 모델의 기본 선택부터(규칙 미확인 모델은 미전송)
        if (!r.effort.values.includes(eff)) eff = r.effort_default || '';
        eb.innerHTML = `<label class="f">추론 강도 <span class="hint">${esc(r.effort.param)}${r.effort.default ? ` · 공급자 기본값 ${esc(r.effort.default)}` : ''}</span></label><select data-eff>${r.effort.optional ? `<option value="" ${eff ? '' : 'selected'}>미전송</option>` : ''}${r.effort.values.map((x) => `<option ${x === eff ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
        eb.querySelector('[data-eff]').onchange = (e) => { eff = e.target.value; drawTemp(); };
      }
      drawTemp();
      const h = el.querySelector('[data-directnote]'); if (h) h.remove();
      if (isOff() && direct) q('[data-midbox]').insertAdjacentHTML('beforeend', '<div class="muted small" data-directnote>목록에 없는 ID는 기본 규칙 적용 — 온도 미전송 · 추론 강도는 선택한 경우만 전송</div>');
    }
    idIn.addEventListener('change', () => { if (isOff()) draw(); });
    return {
      async sync(p) {
        const ch = p !== pv; pv = p; if (!isOff()) { L = null; draw(); return; }
        if (!ch && L) return draw();
        L = null; err = ''; draw();
        try { const x = await api('GET', keyRef ? O(`/judge-keys/${keyRef.id}/models`) : O(`/judge-models/${p}`)); if (pv === p) { L = x; const r = ruleOf(idIn.value.trim()); direct = !!(r && r.direct); } } catch (e) { err = e.message; }
        draw();
      },
      // 저장할 칸: 잠긴 온도는 저장돼 있던 값 그대로(요청에서만 빠짐)
      collect(conf) {
        if (!isOff()) return {}; const r = ruleOf(idIn.value.trim()), o = {};
        if (temp.disabled) { if (j && c.temperature != null) o.temperature = c.temperature; else delete conf.temperature; }
        if (r && r.effort && r.effort.param === 'thinkingBudget') { if (budget != null) o.thinking_budget = budget; } else if (r && r.effort) { if (eff) o.effort = eff; } else if (!r && c.effort) o.effort = c.effort;
        if (c.structured === false) o.structured = false;
        return o;
      },
    };
  }

  // ================= 채점 지침(2026-11-24) =================
  // 실행·판정의 '지침 …'을 누르면 그 실행이 실제로 쓴 지침 본문(개별·일괄)
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-instrview]'); if (!a) return; e.preventDefault();
    try {
      const ri = await api('GET', P(`/runs/${encodeURIComponent(a.dataset.instrrun)}/instructions`)), want = a.dataset.instrview;
      const ks = ['single', 'bundle'].filter((k) => ri[k]); const first = ks.find((k) => ri[k].version === want) || ks[0];
      const m = modal(`<div class="ev-head"><h3 style="margin:0">이 실행의 채점 지침</h3><span class="sp"></span><button class="sm" data-close>닫기</button></div>
        <div class="ev-tabs">${ks.map((k) => `<button class="sm ${k === first ? 'on' : ''}" data-itab="${k}">${k === 'single' ? '일반 문항' : '다중 프롬프트 문항'}</button>`).join('')}</div>
        ${ks.map((k) => `<div data-ipane="${k}" ${k === first ? '' : 'hidden'}><p class="muted small">${esc(ri[k].name || '')} · 버전 ${esc(ri[k].version)} · <span class="mono">${esc(String(ri[k].hash || '').slice(0, 19))}</span>${ri[k].legacy ? ' · 이 기능 이전 실행 — 당시 코드에 고정된 지침' : ''}</p><pre style="white-space:pre-wrap;max-height:60vh;overflow:auto">${esc(ri[k].system || '')}</pre></div>`).join('')}`, { wide: true });
      m.el.querySelectorAll('[data-itab]').forEach((b) => b.onclick = () => { m.el.querySelectorAll('[data-itab]').forEach((x) => x.classList.toggle('on', x === b)); m.el.querySelectorAll('[data-ipane]').forEach((x) => x.hidden = x.dataset.ipane !== b.dataset.itab); });
    } catch (err) { toast(err.message, true); }
  });
  // 줄 단위 차이(LCS) — 이전 버전과 비교
  function lineDiffHtml(a, b) {
    const A = String(a || '').split('\n'), B2 = String(b || '').split('\n'), n = A.length, m = B2.length;
    const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n && j < m) { if (A[i] === B2[j]) { out.push(['=', A[i]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) out.push(['-', A[i++]]); else out.push(['+', B2[j++]]); }
    while (i < n) out.push(['-', A[i++]]); while (j < m) out.push(['+', B2[j++]]);
    return `<pre class="ev-diff">${out.map(([t, x]) => `<div class="${t === '+' ? 'add' : t === '-' ? 'del' : ''}">${t === '=' ? '  ' : t + ' '}${esc(x)}</div>`).join('')}</pre>`;
  }
  // 서비스 설정의 '채점 지침' 구역: 탭(개별·일괄) · 지금 쓰는 지침 · [편집] · 이전 버전 · 차이 · 기본값으로
  async function instrSection(box, admin) {
    let L; try { L = await api('GET', O('/instructions')); } catch (e) { box.innerHTML = `<div class="ev-card">${errBox(e)}</div>`; return; }
    let tab = box.dataset.tab || 'single', mode = 'view', draft = null, ask = null, pv = null, diffOf = null;
    const samples = await api('GET', O('/instructions/samples')).catch(() => []);
    const draw = () => {
      const x = L[tab], cur = x.current, curId = cur.builtin ? 'default' : cur.id;
      const opts = (pred) => samples.filter(pred).map((sm) => `<option value="${esc(sm.row)}" ${sm.row === S.instrSample ? 'selected' : ''}>${esc(sm.id)} · ${esc(sm.dataset)}${sm.bundle ? ' · 다중 프롬프트' : ''}${sm.stored ? ' · 응답 있음' : ''}</option>`).join('');
      const sampleOpts = tab === 'bundle' ? opts((sm) => sm.together) : opts((sm) => !sm.together || sm.bundle);
      const askBox = ask ? `<div class="ev-note" style="margin-top:8px"><b>${esc(ask.title)}</b><div class="small muted">${esc(ask.hint || '')}</div><input data-iask placeholder="변경 사유(필수)" style="width:100%;margin-top:6px"><div class="ev-row end" style="margin-top:6px"><button class="sm" data-iaskno>취소</button><button class="sm pri" data-iaskok>${esc(ask.ok)}</button></div></div>` : '';
      box.innerHTML = `<div class="ev-card"><div class="ev-head"><h3 style="margin:0">채점 지침</h3></div>
        <p class="ev-iscope">이 서비스의 LLM 채점 전부에 똑같이 포함되는 공통 지시(system) · 평가영역·평가기준마다 다른 판단 방법은 평가기준의 조건과 LLM 지침에 입력(채점 때 user 메시지로 함께 전송) · 잠금 부분은 판정 집계 보호를 위해 고정, 저장 시 새 버전으로 기록 · 지난 실행은 당시 지침 그대로 유지</p>
        <div class="ev-tabs">${['single', 'bundle'].map((k) => `<button class="sm ${k === tab ? 'on' : ''}" data-itab="${k}">${L[k].kind_ko}</button>`).join('')}</div>
        <p style="margin:8px 0">현재 사용 지침: <b>${esc(cur.name)}</b> <span class="muted small">버전 ${esc(cur.version)} · <span class="mono">${esc(String(cur.hash).slice(0, 19))}</span>${cur.reason ? ` · 사유: ${esc(cur.reason)}` : ''}</span>
          ${admin && mode === 'view' ? `<button class="sm" data-iedit style="margin-left:8px">편집</button>` : ''}${admin && !cur.builtin && mode === 'view' ? ` <button class="sm" data-irevert>기본값으로 복원</button>` : ''}</p>
        ${mode === 'view' ? `<div class="ev-ipart"><div class="lab"><span class="tag">잠금</span>역할과 데이터 주입 방지</div><pre>${esc(x.lockA)}</pre></div><div class="ev-ipart edit"><div class="lab"><span class="tag">편집 가능</span>채점 방법·비교 방법·사유 작성</div><pre>${esc(cur.edit)}</pre></div><div class="ev-ipart"><div class="lab"><span class="tag">잠금</span>판정 값·근거 형식·응답 JSON 형식</div><pre>${esc(x.lockB)}</pre></div>`
          : `<div class="ev-ipart"><div class="lab"><span class="tag">잠금</span>역할과 데이터 주입 방지</div><pre>${esc(x.lockA)}</pre></div><div class="ev-ipart edit"><div class="lab"><span class="tag">편집 가능</span>채점 방법·비교 방법·사유 작성</div><textarea class="code" data-idraft style="min-height:260px">${esc(draft)}</textarea></div><div class="ev-ipart"><div class="lab"><span class="tag">잠금</span>판정 값·근거 형식·응답 JSON 형식</div><pre>${esc(x.lockB)}</pre></div>
          <div class="ev-row" style="margin-top:8px;flex-wrap:wrap;gap:6px"><label class="small">미리보기 문항 <select data-isample style="width:auto">${sampleOpts || '<option value="">(맞는 문항 없음)</option>'}</select></label><button class="sm" data-ipv>미리보기(호출 없음)</button><button class="sm" data-itest title="채점 모델 1회 호출">이 문항으로 시험 채점</button><select data-ijudge style="width:auto">${(S.judgesForInstr || []).map((j) => `<option value="${esc(j.id)}">${esc(jdn(j))}</option>`).join('')}</select><span class="sp"></span><button class="sm" data-idefault>기본 문구 적용</button><button class="sm" data-icancel>취소</button><button class="sm pri" data-isave>새 버전으로 저장</button></div>`}
        ${askBox}${pv ? `<div class="ev-card" style="margin-top:8px">${pv}</div>` : ''}
        <h4>버전</h4><div class="ev-tablewrap"><table><thead><tr><th>이름</th><th>사유</th><th>누가 · 언제</th><th></th></tr></thead><tbody>
          ${x.versions.map((v, i) => { const prev = x.versions[i + 1] ? x.versions[i + 1].edit : x.default.edit; return `<tr><td>${esc(v.name)}${v.id === curId ? ' <span class="ev-chip">사용 중</span>' : ''}</td><td class="small">${esc(v.reason || '')}</td><td class="small">${esc(v.created_by || '')} · ${fmt(v.created_at)}</td><td><button class="sm ghost" data-idiff="${esc(v.id)}">앞 버전과 차이</button>${admin && v.id !== curId ? ` <button class="sm ghost" data-iuse="${esc(v.id)}">이 버전 사용</button>` : ''}</td></tr>${diffOf === v.id ? `<tr><td colspan="4">${lineDiffHtml(prev, v.edit)}</td></tr>` : ''}`; }).join('')}
          <tr><td>${esc(x.default.name)} <span class="muted small">(기본값)</span>${curId === 'default' ? ' <span class="ev-chip">사용 중</span>' : ''}</td><td class="small muted">코드 내장 기본 지침</td><td></td><td></td></tr></tbody></table></div></div>`;
      const q = (sel) => box.querySelector(sel), on = (sel, fn) => { const el = q(sel); if (el) el.onclick = fn; };
      box.querySelectorAll('[data-itab]').forEach((b) => b.onclick = () => { if (mode === 'edit' && draft !== L[tab].current.edit) { toast('편집 중 — 저장 또는 취소 필요', true); return; } tab = box.dataset.tab = b.dataset.itab; mode = 'view'; pv = null; ask = null; diffOf = null; draw(); });
      on('[data-iedit]', () => { mode = 'edit'; draft = cur.edit; pv = null; draw(); });
      on('[data-icancel]', () => { mode = 'view'; ask = null; pv = null; draw(); });
      on('[data-idefault]', () => { draft = x.default.edit; draw(); });
      const keep = () => { const t = q('[data-idraft]'); if (t) draft = t.value; const sl = q('[data-isample]'); if (sl) S.instrSample = sl.value; };
      on('[data-ipv]', async () => { keep(); try { const r = await api('POST', O('/instructions/preview'), { kind: tab, edit: draft, sample_row: q('[data-isample]').value }); pv = `<h4 style="margin-top:0">미리보기 <span class="muted small">${esc(r.sample_id)} · ${esc(r.criterion)} · 응답: ${esc(r.source)} · 호출 없음</span></h4><details open><summary>system</summary><pre style="white-space:pre-wrap">${esc(r.system)}</pre></details><details><summary>user</summary><pre style="white-space:pre-wrap;max-height:50vh;overflow:auto">${esc(r.user)}</pre></details>`; } catch (e) { pv = errBox(e); } draw(); });
      on('[data-itest]', () => { keep(); ask = { title: '이 문항으로 시험 채점 — 채점 모델 1회 호출', hint: '저장된 응답이 있는 문항만 가능 · 결과는 저장 안 함, 화면에만 표시(사용량·감사 기록에는 기록)', ok: '1회 호출', act: 'test', noReason: true }; draw(); });
      on('[data-isave]', () => { keep(); if (draft.trim() === cur.edit.trim()) { toast('변경 내용 없음', true); return; } ask = { title: '새 버전으로 저장', hint: '저장 시 이 서비스의 기본 지침으로 지정 · 지난 실행·판정은 당시 지침 그대로 유지', ok: '저장', act: 'save' }; draw(); });
      on('[data-irevert]', () => { ask = { title: `${x.default.name}(으)로 복원`, hint: '현재 버전은 목록에 그대로 유지', ok: '복원', act: 'use', id: 'default' }; draw(); });
      box.querySelectorAll('[data-iuse]').forEach((b) => b.onclick = () => { ask = { title: '이 버전을 서비스 기본으로 지정', ok: '변경', act: 'use', id: b.dataset.iuse }; draw(); });
      box.querySelectorAll('[data-idiff]').forEach((b) => b.onclick = () => { diffOf = diffOf === b.dataset.idiff ? null : b.dataset.idiff; draw(); });
      if (ask && ask.noReason) { const i = q('[data-iask]'); if (i) i.hidden = true; }
      on('[data-iaskno]', () => { ask = null; draw(); });
      on('[data-iaskok]', async () => {
        const reason = (q('[data-iask]') || {}).value || '';
        if (!ask.noReason && !reason.trim()) { toast('변경 사유 입력 필요', true); return; }
        try {
          if (ask.act === 'save') { L = await api('POST', O('/instructions'), { kind: tab, edit: draft, reason }); mode = 'view'; pv = null; toast(`${L[tab].current.name}(으)로 저장 완료`); }
          else if (ask.act === 'use') { L = await api('POST', O('/instructions/default'), { kind: tab, id: ask.id, reason }); toast(`이제 ${L[tab].current.name}을(를) 사용`); }
          else if (ask.act === 'test') { const r = await api('POST', O('/instructions/test'), { kind: tab, edit: draft, sample_row: q('[data-isample]').value, judge_id: q('[data-ijudge]').value }); pv = `<h4 style="margin-top:0">시험 채점 결과 <span class="muted small">${esc(r.sample_id)} · ${esc(r.judge)} · 응답: ${esc(r.source)}</span></h4><p>${vb(r.verdict)} ${esc(r.reason || '')}</p>${(r.evidence || []).length ? `<pre style="white-space:pre-wrap">${esc(J(r.evidence))}</pre>` : ''}`; }
          ask = null;
        } catch (e) { pv = errBox(e); ask = null; }
        draw();
      });
    };
    draw();
  }
  // ================= 서비스 설정 =================
  // 지금 고른 서비스 하나의 설정: 이름·한도·내부 연결 허용 → 구성원과 역할 → 지원 접근 → 사용량 → 감사 기록. 다른 서비스 등록도 여기서.
  async function renderService() {
    const o = await api('GET', O(''));
    const admin = perm('members');
    await catalogLoad();
    const sJudges = admin ? await api('GET', O('/judges')).catch(() => []) : [];
    const [usage, audit] = await Promise.all([perm('usage') ? api('GET', O('/usage')) : null, admin ? api('GET', O('/audit?limit=100')) : []]);
    const st = o.settings || {};
    const b = frame(`<div class="ev-head"><h2>서비스 설정</h2><span class="muted">${esc(o.name)}</span><span class="sp"></span><button data-newsvc>새 서비스 등록</button></div>
      <p class="muted" style="margin:-4px 0 12px">설정은 서비스마다 따로 저장 · 다른 서비스 수정 시 화면 위 <b>서비스</b> 목록에서 변경</p>
      ${admin ? `<div class="ev-card"><h3>서비스 정보와 한도</h3><div class="form2">
        <div><label class="f">서비스 이름 <span class="hint">위쪽 목록과 보고서에 사용</span></label><input data-s="name" value="${esc(o.name)}"></div>
        <div><label class="f">동시 실행 한도 <span class="hint">초과 시 대기열에서 순서와 이유 표시</span></label><input type="number" data-s="max_concurrent_runs" value="${st.max_concurrent_runs || 3}"></div>
        <div><label class="f">대상 동시 호출 상한</label><input type="number" data-s="max_target_concurrency" value="${st.max_target_concurrency || 4}"></div>
        <div><label class="f">월 한도 <span class="hint">대상 호출 / 채점 호출, 비우면 없음</span></label><div class="ev-row" style="flex-wrap:nowrap"><input type="number" data-ml="target_calls" value="${(st.monthly_limits || {}).target_calls || ''}"><input type="number" data-ml="judge_calls" value="${(st.monthly_limits || {}).judge_calls || ''}"></div></div>
        <div><label class="f">원문 보관 기간(일) <span class="hint">초안 90일, 운영 공개 전에 확정</span></label><input type="number" data-s="retention_days" value="${st.retention_days || 90}"></div>
      </div><label class="f">내부 연결 허용 <span class="hint">사내망 대상만 한 줄에 하나(host, host:port, 10.0.0.0/8) · 클라우드 메타데이터 주소는 항상 차단</span></label><textarea class="code" data-allow>${esc((st.allow_internal || []).join('\n'))}</textarea>
        <div class="ev-row end" style="margin-top:8px"><button class="pri" data-ssave>저장</button></div></div>
      ${admin ? `<div class="ev-card"><div class="ev-head"><h3 style="margin:0">채점 모델 기본값 <span class="muted small">평가하기의 처음 값 — 실행마다 변경 가능 · 여러 개 선택 시 모델마다 따로 판정 · 집계 방식은 결과에서 나란히 확인</span></h3><span class="sp"></span><button class="sm" data-gojudges>채점 모델 추가·관리</button></div>
        <div class="form2"><div><label class="f">기본 채점 모델</label>${sJudges.some((j) => !(j.config && j.config.active === false)) ? sJudges.map((j) => `<label class="chk" style="display:block"><input type="checkbox" data-dj="${esc(j.id)}" ${(st.default_judges || []).includes(j.id) ? 'checked' : ''} ${j.config && j.config.active === false ? 'disabled' : ''}> ${esc(jdn(j))}${jinfo(j)} <span class="muted small">${j.config && j.config.active === false ? '(비활성)' : noKey(j) ? '(API 키 미설정)' : jfail(j) ? `(${jfail(j)})` : ''}</span></label>`).join('')
          : '<div class="ev-warn small">연결 설정에서 채점 모델 등록 필요 <button class="sm" data-gojudges>채점 모델 추가·관리</button></div>'}</div>
</div>
        <div class="ev-row end" style="margin-top:8px"><button class="pri" data-djsave>기본값 저장</button></div></div>` : ''}
      <div data-instrsec></div>
      ${admin ? (() => { const sc = new Map((Array.isArray(st.area_scope) ? st.area_scope : []).map((x) => [x.area, x])); return `<div class="ev-card"><h3>평가영역 적용 여부 <span class="muted small">공통 표준 평가영역별 이 서비스 적용 여부 — 비적용이면 사유 입력 · 실행 결과의 평가영역 표와 규칙 R9에 사용</span></h3>
        <div class="ev-tablewrap"><table><thead><tr><th>평가부문 · 평가영역</th><th>적용 여부</th><th>비적용 사유</th></tr></thead><tbody>${S.catalog.majors.map((m) => `<tr><td colspan="3"><b>${esc(m.name)}</b></td></tr>${S.catalog.areas.filter((a) => a.major === m.code && (!a.retired || sc.has(a.code))).map((a) => { const x = sc.get(a.code) || {}; return `<tr data-asc="${esc(a.code)}"><td style="padding-left:18px">${esc(a.name)}</td><td><select data-ascs style="width:auto"><option value="" ${!x.status ? 'selected' : ''}>미지정</option><option value="applied" ${x.status === 'applied' ? 'selected' : ''}>적용</option><option value="notApplicable" ${x.status === 'notApplicable' ? 'selected' : ''}>비적용</option><option value="notEvaluated" ${x.status === 'notEvaluated' ? 'selected' : ''}>미평가</option></select></td><td><input data-ascr value="${esc(x.reason || '')}" placeholder="비적용이면 필수" style="width:100%"></td></tr>`; }).join('')}`).join('')}</tbody></table></div>
        <div class="ev-row end" style="margin-top:8px"><button class="pri" data-ascsave>적용 여부 저장</button></div></div>`; })() : ''}
      <div class="ev-card"><h3>구성원과 역할 <span class="muted small">이 서비스 조회 가능 인원</span></h3><div class="ev-tablewrap"><table><thead><tr><th>이메일</th><th>역할</th><th>위임</th><th></th></tr></thead><tbody>${o.members.map((mm) => `<tr><td>${esc(mm.email)}</td><td>${esc(mm.role_label)}${mm.role === 'support' ? `<div class="muted small">${esc(mm.purpose || '')} · ~${fmt(mm.expires_at)}${mm.expired ? ' (만료)' : ''}</div>` : ''}</td><td class="small">${[mm.flags.connections && '연결 관리', mm.flags.review && '검수', mm.flags.export && '내보내기'].filter(Boolean).join(', ') || '-'}</td><td><button class="sm ghost danger" data-rm="${esc(mm.email)}">제외</button></td></tr>`).join('')}</tbody></table></div>
        <h4>구성원 추가·변경</h4><div class="form2"><div><input data-me placeholder="이메일"></div><div><select data-mr><option value="evaluator">평가자(기준·샘플 작성, 실행)</option><option value="reviewer">검수자(판정 검토·정정)</option><option value="viewer">조회자(결과 조회)</option><option value="admin">서비스 관리자</option></select></div></div>
        <div class="ev-row" style="margin-top:6px"><label class="chk"><input type="checkbox" data-mf="connections"> 연결·비밀 값 관리 위임</label><label class="chk"><input type="checkbox" data-mf="review"> 검수 권한(평가자)</label><label class="chk"><input type="checkbox" data-mf="export"> 내보내기 권한(조회자)</label><span style="flex:1"></span><button class="pri" data-madd>저장</button></div></div>
      <div class="ev-card"><h3>지원 목적 예외 접근</h3><p class="muted">운영자는 이 서비스의 원문 기본 열람 불가 · 지원 필요 시에만 대상·목적·기간을 지정해 열람 허용, 그 사람의 모든 열람은 감사 기록에 기록</p>
        <div class="form2"><div><input data-se placeholder="지원 담당 이메일(로컬 에이전트는 ana)" value="ana"></div><div><input type="number" data-sd value="3" placeholder="기간(일, 최대 30)"></div></div><input data-sp placeholder="목적(필수)" style="margin-top:6px"><div class="ev-row end" style="margin-top:6px"><button data-sgrant>허용</button></div></div>` : ''}
      ${usage ? `<div class="ev-card"><h3>사용량</h3><p class="muted">${esc(usage.note)}</p><div class="ev-tablewrap"><table><thead><tr><th>월</th><th class="num">대상 호출</th><th class="num">채점 호출</th><th class="num">입력 토큰</th><th class="num">출력 토큰</th><th class="num">미측정 채점 호출</th></tr></thead><tbody>${usage.months.map((u) => `<tr><td>${esc(u.month)}</td><td class="num">${u.target_calls}${usage.limits.target_calls ? ` / ${usage.limits.target_calls}` : ''}</td><td class="num">${u.judge_calls}${usage.limits.judge_calls ? ` / ${usage.limits.judge_calls}` : ''}</td><td class="num">${u.input_tokens}</td><td class="num">${u.output_tokens}</td><td class="num">${u.unmetered_judge_calls}</td></tr>`).join('') || '<tr><td colspan="6" class="ev-empty">사용량 없음(데모는 집계 안 함)</td></tr>'}</tbody></table></div></div>` : ''}
      ${admin ? `<div class="ev-card"><h3>감사 기록 <span class="muted small">최근 100건</span></h3><div class="ev-tablewrap"><table><thead><tr><th>시각</th><th>누가</th><th>행위</th><th>대상</th></tr></thead><tbody>${audit.map((a) => `<tr><td class="small">${fmt(a.at)}</td><td class="small">${esc(a.by)}</td><td class="mono">${esc(a.action)}</td><td class="small">${esc(a.target)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
      ${admin ? `<div class="ev-card ev-dangerzone"><h3>서비스 삭제</h3><p class="muted">이 서비스와 그 안의 연결(비밀 값 포함)·평가기준·샘플·실행 기록·판정·검토·평가맵·사용량·내보낸 파일 전부 삭제 · 복구 불가 · 감사 기록(누가 언제 무엇을 했는지)만 유지 · 대기·진행 중인 실행이 있으면 먼저 중지 필요</p>
        <div class="ev-row end"><button class="danger" data-svcdel>이 서비스 삭제</button></div></div>` : ''}`);
    const on = (sel, fn) => { const x = b.querySelector(sel); if (x) x.onclick = fn; };
    on('[data-newsvc]', () => newService());
    b.querySelectorAll('[data-gojudges]').forEach((x) => x.onclick = () => { S.scrollJudges = true; go('connections'); });
    on('[data-djsave]', async () => {
      try { await api('POST', O('/settings'), { default_judges: [...b.querySelectorAll('[data-dj]')].filter((x) => x.checked).map((x) => x.dataset.dj) }); toast('채점 모델 기본값 저장 완료'); renderService(); } catch (e) { toast(e.message, true); }
    });
    on('[data-ascsave]', async () => {
      const area_scope = [...b.querySelectorAll('[data-asc]')].map((tr) => ({ area: tr.dataset.asc, status: tr.querySelector('[data-ascs]').value, reason: tr.querySelector('[data-ascr]').value.trim() })).filter((x) => x.status);
      try { await api('POST', O('/settings'), { area_scope }); toast(`평가영역 ${area_scope.length}개의 적용 여부 저장 완료`); renderService(); } catch (e) { toast(e.message, true); }
    });
    on('[data-svcdel]', () => deleteService(o.name));
    S.judgesForInstr = sJudges.filter((j) => !(j.config && j.config.active === false));
    instrSection(b.querySelector('[data-instrsec]'), admin);
    on('[data-madd]', async () => { const flags = Object.fromEntries([...b.querySelectorAll('[data-mf]')].map((x) => [x.dataset.mf, x.checked]));
      try { await api('POST', O('/members'), { email: b.querySelector('[data-me]').value.trim(), role: b.querySelector('[data-mr]').value, flags }); toast('구성원 저장 완료 · 그 사람 로그인 시 이 서비스 표시'); renderService(); } catch (e) { toast(e.message, true); } });
    b.querySelectorAll('[data-rm]').forEach((x) => x.onclick = async () => { if (!confirm(`${x.dataset.rm}을(를) 서비스에서 제외 확인`)) return; try { await api('DELETE', O(`/members/${encodeURIComponent(x.dataset.rm)}`)); renderService(); } catch (e) { toast(e.message, true); } });
    on('[data-ssave]', async () => { const g = (k) => b.querySelector(`[data-s="${k}"]`).value; const ml = Object.fromEntries([...b.querySelectorAll('[data-ml]')].map((x) => [x.dataset.ml, x.value]));
      try { await api('POST', O('/settings'), { name: g('name'), max_concurrent_runs: g('max_concurrent_runs'), max_target_concurrency: g('max_target_concurrency'), retention_days: g('retention_days'), monthly_limits: ml, allow_internal: b.querySelector('[data-allow]').value.split('\n').map((x) => x.trim()).filter(Boolean) }); toast('서비스 설정 저장 완료'); await loadMe(); renderShell(); renderService(); } catch (e) { toast(e.message, true); } });
    on('[data-sgrant]', async () => { try { await api('POST', O('/support'), { email: b.querySelector('[data-se]').value.trim(), days: Number(b.querySelector('[data-sd]').value), purpose: b.querySelector('[data-sp]').value }); toast('지원 접근 허용 완료'); renderService(); } catch (e) { toast(e.message, true); } });
  }
  // 서비스 삭제 — 이름을 그대로 적어야 버튼이 켜진다. 지운 뒤에는 남은 서비스(없으면 홈)로 간다
  function deleteService(name) {
    const m = modal(`<div class="ev-head"><h3 style="margin:0">서비스 삭제</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
      <div class="ev-warn"><b>${esc(name)}</b>의 연결·평가기준·샘플·실행 기록·판정·검토·내보낸 파일 전부 삭제 · 복구 불가</div>
      <label class="f" style="margin-top:10px">확인하려면 서비스 이름 <b>${esc(name)}</b>을(를) 그대로 입력</label><input data-dn autocomplete="off" spellcheck="false">
      <div data-err></div>
      <div class="ev-row end" style="margin-top:10px"><button data-close>취소</button><button class="pri danger-fill" data-dok disabled>삭제</button></div>`);
    const el = m.el, inp = el.querySelector('[data-dn]'), ok = el.querySelector('[data-dok]');
    inp.focus();
    inp.oninput = () => { ok.disabled = inp.value.trim() !== name; };
    const run = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try {
        const r = await api('DELETE', O(''), { confirm: inp.value.trim() });
        m.close();
        S.org = null; LS.set('ctx', {});
        await loadMe(); S.view = {};
        const d = r.deleted || {};
        toast(`'${name}' 삭제 완료 — 실행 ${d.runs || 0} · 기준 ${d.criteria || 0} · 샘플 ${d.samples || 0} · 연결 ${(d.targets || 0) + (d.judges || 0)}`);
        go(S.me.orgs.length ? 'run' : 'home');
      } catch (e) { el.querySelector('[data-err]').innerHTML = errBox(e); ok.disabled = false; }
    };
    ok.onclick = run; inp.onkeydown = (e) => { if (e.key === 'Enter') run(); };
  }
  // 새 서비스 등록 — 등록한 사람이 그 서비스의 관리자가 되고, 바로 연결 설정으로 간다
  function newService() {
    const m = modal(`<div class="ev-head"><h3 style="margin:0">새 서비스 등록</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
      <p class="muted">평가 대상 AI 서비스 1개 등록 · 등록자는 서비스 관리자로 지정, 연결·기준·샘플·실행 기록은 서비스마다 따로 관리</p>
      <label class="f">서비스 이름</label><input data-nsn placeholder="예: 고객 상담 챗봇" maxlength="80">
      <div class="ev-row end" style="margin-top:10px"><button class="pri" data-nsok>등록</button></div>`);
    const inp = m.el.querySelector('[data-nsn]'); inp.focus();
    const ok = async () => { const n = inp.value.trim(); if (!n) return toast('서비스 이름 입력 필요', true);
      try { const r = await api('POST', '/orgs', { name: n }); S.org = r.org_id; LS.set('ctx', { org: S.org }); m.close(); await loadMe(); toast(`'${n}' 등록 완료 · 다음 단계: 서비스 API 연결`); go('connections'); } catch (e) { toast(e.message, true); } };
    m.el.querySelector('[data-nsok]').onclick = ok; inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  }

  // ---------- 이동 ----------
  function go(section, keepView) {
    if (!keepView) S.view[section] = S.view[section] && section === 'history' ? S.view[section] : undefined;
    if (S.mode === 'ana' && typeof window.openSub === 'function') { try { openSub('work', section); } catch {} }
    show(section);
  }

  // ---------- 시작 ----------
  function mount(root, opts = {}) {
    S.root = root; S.mode = opts.mode || 'app';
    S.section = S.mode === 'app' ? (fromHash() || LS.get('section', 'home')) : (opts.section || 'dash');
    if (S.mode === 'app') window.addEventListener('hashchange', () => { const s = fromHash(); if (s && (s !== S.section || s === 'manual' || s === 'catalog')) { if (s !== 'manual' && s !== 'catalog') S.view = {}; show(s); } });
    if (S.mode === 'ana') {
      try {
        window.SUBTABS.work = OPS_TABS;
        RENDER_SUB.work = () => { S.view = {}; if (window.EvalOps) window.EvalOps.state.org = null; show(curSub('work')); };
        const prev = REFRESH_TAB.work;
        REFRESH_TAB.work = () => { if (prev) prev(); show(curSub('work')); };
        renderSubtabs('work');
        S.section = curSub('work') || 'dash';
      } catch (e) { console.warn('[eval] ANA 연결', e); }
    }
    show(S.section);
  }
  // ops-ui.js가 쓰는 도구
  const kit = { api, esc, fmt, dur, badge, toast, modal, errBox, fmtB, copyText, frame, addTimer: (t) => S.timers.add(t) };
  window.EvalUI = { mount, show, go, state: S, kit };
})();
