// evaluate/ui/ops-ui.js — 운영 ANA(/ana › Work)의 관리 화면: 현황판 · 고객사 · 실행 감시 · 사용량 · 감사 기록 · 시스템.
// 업체용 평가 화면은 서비스 주소의 / 에 따로 있다. 여기서는 그 서비스를 관리·운영·감시한다.
// 고객 원문(샘플·응답·판정 근거)은 보이지 않는다 — 이름·상태·수치만. 비상 조치(실행 멈추기·일시 정지)는 사유를 받아 감사 기록에 남긴다.
// 도구(api·esc·modal…)는 ui.js가 EvalUI.kit으로 내준다.
(function () {
  'use strict';
  const K = () => window.EvalUI.kit;
  const STATUS = { queued: '대기 중', running: '실행 중', stopping: '멈추는 중', completed: '완료', completed_with_errors: '완료(오류 있음)', stopped: '중지됨', failed: '실패(시스템)' };
  const ROLE = { admin: '관리자', evaluator: '평가자', reviewer: '검토자', viewer: '조회자', support: '지원 접근' };
  const ACTION = { 'ops.run.stop': '실행 중지(운영)', 'ops.org.suspend': '일시 정지(운영)', 'ops.org.resume': '정지 해제(운영)', 'ops.operator.add': '운영자 추가', 'ops.member.set': '접근 계정 등록(운영)', 'ops.member.remove': '접근 계정 제외(운영)', 'ops.operator.remove': '운영자 제외',
    'file.upload': '파일함 업로드', 'file.delete': '파일함 삭제', 'support.access': '지원 접근 사용', 'support.grant': '지원 접근 허용', 'org.settings': '서비스 설정 변경', 'run.stop': '실행 중지', 'org.create': '서비스 등록', 'org.delete': '서비스 삭제', 'org.redact': '이름 비식별',
    'member.set': '구성원 추가·변경', 'member.remove': '구성원 제외', 'demo.seed': '연습 서비스 생성', 'run.historical': '과거 결과 업로드',
    'criterion.create': '기준 생성', 'criterion.edit': '기준 수정', 'criterion.publish': '기준 발행', 'criterion.delete': '기준 삭제', 'dataset.create': '평가 데이터셋 생성', 'dataset.version': '평가 데이터셋 확정',
    'sample.create': '샘플 추가', 'sample.edit': '샘플 수정', 'sample.delete': '샘플 삭제', 'import.receive': '파일 업로드(가져오기)', 'import.commit': '가져오기 반영', 'evalmap.save': '평가맵 저장', 'evalmap.clear': '평가맵 삭제',
    'target.create': '연결 등록', 'target.edit': '연결 수정', 'target.delete': '연결 삭제', 'target.test': '연결 시험', 'judge.create': '채점 모델 등록', 'judge.edit': '채점 모델 수정', 'judge.delete': '채점 모델 삭제',
    'secret.replace': '비밀 값 교체', 'export.create': '보고서 생성', 'export.download': '보고서 내려받기' };
  const st = { org: null, runs: { status: 'active', org: '', q: '' }, usage: '', audit: { org: '', action: '', by: '', q: '' } };
  const n = (x) => Number(x || 0).toLocaleString('ko-KR');
  const ago = (t) => { if (!t) return '-'; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}초 전` : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`; };
  const kpi = (k, v, sub, cls) => `<div class="ev-kpi${cls ? ' ' + cls : ''}"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="n">${sub}</div>` : ''}</div>`;
  const runBadge = (r) => { const { badge } = K(); return `${badge(r.status, STATUS[r.status] || r.status)}${r.stuck ? ' ' + badge('bad', '멈춘 듯함') : ''}${r.wait_long ? ' ' + badge('warn', '오래 대기') : ''}${r.demo ? ' ' + badge('demo', '데모') : ''}`; };
  const prog = (r) => { const p = r.progress, pct = p.total ? Math.round((p.done / p.total) * 100) : 0; return `<div class="op-prog" title="대상 응답 ${p.done}/${p.total} · 채점 ${p.judged}/${p.judgments}"><div class="ev-bar" role="progressbar" aria-label="진행" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><span class="small">${n(p.done)}/${n(p.total)}${p.target_errors + p.unknown ? ` · 오류 ${n(p.target_errors + p.unknown)}` : ''}</span></div>`; };
  const ACTIVE = ['queued', 'running', 'stopping'];

  function page(html) { return K().frame(`<div class="op">${html}</div>`, { bare: true }); }
  function fail(e) { K().frame(K().errBox(e), { bare: true }); }
  function every(ms, fn, section) { K().addTimer(setInterval(() => { if (window.EvalUI.state.section === section && !document.querySelector('.ev-modal')) fn(); }, ms)); }

  // 사유를 받는 확인 창(비상 조치)
  function askReason({ title, body, ok, danger = true, optional = false }) {
    return new Promise((resolve) => {
      const { modal, esc, toast } = K();
      const m = modal(`<div class="ev-head"><h3 style="margin:0">${esc(title)}</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
        <div class="${danger ? 'ev-warn' : 'muted'}">${body}</div>
        <label class="f">사유 ${optional ? '<span class="hint">선택</span>' : '<span class="hint">감사 기록에 저장</span>'}</label><input data-why maxlength="300" placeholder="예: 대상 서비스 장애로 오류 계속 발생">
        <div class="ev-row end" style="margin-top:10px"><button data-close>취소</button><button class="pri ${danger ? 'danger-fill' : ''}" data-ok>${esc(ok)}</button></div>`);
      const i = m.el.querySelector('[data-why]'), b = m.el.querySelector('[data-ok]'); i.focus();
      let done = false;
      const go = () => { const v = i.value.trim(); if (!v && !optional) { toast('사유 입력 필요', true); i.focus(); return; } done = true; m.close(); resolve(v); };
      b.onclick = go; i.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!done) resolve(null); } });
      obs.observe(document.body, { childList: true });
    });
  }
  async function stopRun(r, after) {
    const { api, esc, toast } = K();
    const why = await askReason({ title: '실행 중지 확인', ok: '중지', body: `<b>${esc(r.org)}</b>의 실행 <b>${esc(r.name)}</b> 중지 · 전송 중인 호출은 끝까지 수신, 새 호출은 미전송 · 업체 화면에는 '운영팀 조치'로 표시` });
    if (why == null) return;
    try { await api('POST', `/ops/runs/${encodeURIComponent(r.id)}/stop`, { reason: why }); toast('중지 요청 완료'); after(); } catch (e) { toast(e.message, true); }
  }
  function runTable(rows, { org = true, empty = '실행 없음' } = {}) {
    const { esc, fmt, dur } = K();
    return `<div class="ev-tablewrap"><table class="op-runs"><thead><tr>${org ? '<th>고객사</th>' : ''}<th>실행</th><th>상태</th><th>진행</th><th>시작</th><th>걸린 시간</th><th>마지막 기록</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr data-run="${esc(r.id)}">
      ${org ? `<td><a href="#" data-org="${esc(r.org_id)}">${esc(r.org)}</a></td>` : ''}
      <td>${esc(r.name)}<div class="small muted mono">${esc(r.id)}${r.mode !== 'live' ? ` · ${esc(r.mode)}` : ''}</div></td>
      <td>${runBadge(r)}${r.stage ? `<div class="small muted">${esc(r.stage)}${r.stage_note ? ` · ${esc(r.stage_note)}` : ''}</div>` : ''}${r.status === 'queued' && r.queue_note ? `<div class="small muted">${esc(r.queue_note)}</div>` : ''}${r.stop ? `<div class="small muted">${esc(r.stop.reason || '')}</div>` : ''}</td>
      <td>${prog(r)}</td><td class="small">${fmt(r.started_at || r.created_at)}</td><td class="small">${dur((r.ended_at || Date.now()) - (r.started_at || r.created_at))}</td><td class="small">${ago(r.updated_at)}</td>
      <td>${ACTIVE.includes(r.status) && r.status !== 'stopping' ? '<button class="sm danger" data-stop>중지</button>' : ''}</td></tr>`).join('') || `<tr><td colspan="8" class="ev-empty">${empty}</td></tr>`}</tbody></table></div>`;
  }
  function bindRuns(root, rows, after) {
    root.querySelectorAll('[data-run]').forEach((tr) => {
      const r = rows.find((x) => x.id === tr.dataset.run);
      const b = tr.querySelector('[data-stop]'); if (b) b.onclick = () => stopRun(r, after);
    });
    root.querySelectorAll('a[data-org]').forEach((a) => a.onclick = (e) => { e.preventDefault(); st.org = a.dataset.org; window.EvalUI.go('orgs'); });
  }
  function alertBox(a) {
    const { esc, fmt } = K();
    return `<div class="op-alert ${a.level === 'crit' ? 'crit' : 'warn'}" role="alert"><div class="t">${a.level === 'crit' ? '위험' : '경고'} · ${esc(a.title)}</div><div>${esc(a.detail)}</div>
      <div class="small muted">처음 ${fmt(a.first_at)} · 마지막 확인 ${ago(a.last_at)}${a.request_id ? ` · ANA 요청함 #${a.request_id}에 등록` : ''}</div></div>`;
  }

  // ================= 현황판 =================
  async function dash() {
    const { api, esc, fmt, fmtB, toast } = K();
    let d; try { d = await api('GET', '/ops/dashboard'); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'dash') return;
    const errRate = d.runs.attempts_24h ? (d.runs.errors_24h / d.runs.attempts_24h) : 0;
    const diskUse = d.disk && d.disk.total ? 1 - d.disk.free / d.disk.total : null;
    const b = page(`
      <div class="ev-card"><div class="ev-head"><h2>현황판</h2><span class="muted">${fmt(d.at)} 기준 · 15초마다 새로 고침</span><span class="sp"></span><button class="sm" data-check>경고 지금 확인</button><a class="btn sm" href="/" target="_blank" rel="noopener">업체용 화면 열기</a></div>
        ${d.alerts.active.length ? d.alerts.active.map(alertBox).join('') : '<div class="op-ok">켜진 경고 없음</div>'}
        <div class="ev-kpis" style="margin-top:10px">
          ${kpi('고객사', n(d.orgs.real), `데모 ${n(d.orgs.total - d.orgs.real)} · 30일 신규 ${n(d.orgs.new_30d)}${d.orgs.suspended ? ` · <b>정지 ${n(d.orgs.suspended)}</b>` : ''}`)}
          ${kpi('구성원', n(d.orgs.members), '지원 접근 제외')}
          ${kpi('실행 중', n(d.runs.running), `대기 ${n(d.runs.queued)}`, d.runs.running ? 'live' : '')}
          ${kpi('24시간 실행', n(d.runs.started_24h), `종료 ${n(d.runs.ended_24h)} · 시스템 실패 ${n(d.runs.failed_24h)}`, d.runs.failed_24h ? 'bad' : '')}
          ${kpi('24시간 대상 오류율', d.runs.attempts_24h ? `${(errRate * 100).toFixed(1)}%` : '-', `${n(d.runs.errors_24h)} / ${n(d.runs.attempts_24h)}건`, errRate >= 0.2 ? 'bad' : '')}
          ${kpi(`${esc(d.month)} 대상 호출`, n(d.usage.target_calls), '데모 제외')}
          ${kpi('채점 호출', n(d.usage.judge_calls), `토큰 ${n(d.usage.input_tokens + d.usage.output_tokens)}`)}
          ${kpi('서버 디스크 여유', d.disk ? fmtB(d.disk.free) : '-', diskUse == null ? '' : `${(diskUse * 100).toFixed(0)}% 사용`, d.disk && d.disk.free < 2 * 1024 ** 3 ? 'bad' : '')}
        </div></div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">진행 중인 실행</h3><span class="muted">${n(d.active.length)}개</span><span class="sp"></span><button class="sm ghost" data-goruns>실행 감시로 →</button></div>
        ${runTable(d.active, { empty: '진행 중인 실행 없음' })}</div>
      <div class="ev-cols">
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 운영·설정 기록</h3><span class="sp"></span><button class="sm ghost" data-goaudit>감사 기록으로 →</button></div>
          <div class="ev-list">${d.recent_ops.map((a) => `<div class="op-line"><span class="small muted">${fmt(a.at)}</span> <b>${esc(ACTION[a.action] || a.action)}</b> ${esc(a.org || '')} <span class="muted">${esc(a.target || '')}</span> <span class="small muted">· ${esc(a.by)}</span></div>`).join('') || '<div class="ev-empty">기록 없음</div>'}</div></div>
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 꺼진 경고</h3></div>
          <div class="ev-list">${d.alerts.recent.map((a) => `<div class="op-line"><span class="small muted">${fmt(a.first_at)} ~ ${fmt(a.cleared_at)}</span> ${esc(a.title)}</div>`).join('') || '<div class="ev-empty">없음</div>'}</div></div>
      </div>`);
    bindRuns(b, d.active, dash);
    b.querySelector('[data-check]').onclick = async (e) => { e.target.disabled = true; try { await api('POST', '/ops/alerts/check'); toast('경고 재확인 완료'); dash(); } catch (err) { toast(err.message, true); e.target.disabled = false; } };
    b.querySelector('[data-goruns]').onclick = () => { st.runs.status = 'active'; window.EvalUI.go('runs'); };
    b.querySelector('[data-goaudit]').onclick = () => window.EvalUI.go('audit');
  }

  // ================= 고객사 =================
  async function orgs() {
    if (st.org) return orgDetail(st.org);
    const { api, esc, fmt, badge } = K();
    let d; try { d = await api('GET', '/ops/orgs'); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'orgs' || st.org) return;
    const b = page(`<div class="ev-card"><div class="ev-head"><h2>고객사</h2><span class="muted">등록된 서비스 ${n(d.orgs.length)}개 · 이름 선택 시 상세 확인</span></div>
      <div class="ev-tablewrap"><table><thead><tr><th>서비스</th><th>관리자</th><th class="num">구성원</th><th class="num">실행</th><th class="num">진행 중</th><th class="num">24시간 실패</th><th>마지막 실행</th><th class="num">이번 달 대상 호출</th><th>지원 접근</th></tr></thead>
      <tbody>${d.orgs.map((o) => `<tr><td><a href="#" data-org="${esc(o.id)}"><b>${esc(o.name)}</b></a> ${o.demo ? badge('demo', '데모') : ''}${o.suspended ? ' ' + badge('bad', '일시 정지') : ''}</td>
        <td class="small">${esc(o.admins.join(', ')) || '-'}</td><td class="num">${n(o.members)}</td><td class="num">${n(o.runs)}</td><td class="num">${o.active_runs ? `<b>${n(o.active_runs)}</b>` : 0}</td>
        <td class="num">${o.failed_24h ? `<span class="t-fail">${n(o.failed_24h)}</span>` : 0}</td><td class="small">${fmt(o.last_run_at) || '-'}</td>
        <td class="num">${n(o.usage && o.usage.target_calls)}${o.limits.target_calls ? `<div class="small muted">한도 ${n(o.limits.target_calls)}</div>` : ''}</td>
        <td class="small">${o.support_grants.map((g) => `${esc(g.email)} ~${fmt(g.expires_at)}`).join('<br>') || '-'}</td></tr>`).join('') || '<tr><td colspan="9" class="ev-empty">아직 서비스 없음</td></tr>'}</tbody></table></div></div>`);
    b.querySelectorAll('a[data-org]').forEach((a) => a.onclick = (e) => { e.preventDefault(); st.org = a.dataset.org; orgDetail(st.org); });
  }
  async function orgDetail(id) {
    const { api, esc, fmt, badge, toast } = K();
    let d; try { d = await api('GET', `/ops/orgs/${encodeURIComponent(id)}`); } catch (e) { if (e.status === 404) { st.org = null; return orgs(); } return fail(e); }
    if (window.EvalUI.state.section !== 'orgs' || st.org !== id) return;
    const o = d.org, s = d.settings;
    const b = page(`
      <div class="ev-card"><div class="ev-head"><button class="sm ghost" data-back>← 고객사 목록</button><h2 style="margin:0">${esc(o.name)}</h2>${o.demo ? badge('demo', '데모') : ''}${o.suspended ? badge('bad', '일시 정지') : badge('ok', '정상')}<span class="sp"></span>
        ${o.suspended ? '<button class="sm pri" data-resume>정지 해제</button>' : '<button class="sm danger" data-suspend>일시 정지</button>'}</div>
        ${o.suspended ? `<div class="ev-warn">일시 정지 중 — ${esc(o.suspended.reason)} (${esc(o.suspended.by)}, ${fmt(o.suspended.at)}) · 새 실행 시작 불가 · 보기·내보내기 가능</div>` : ''}
        <div class="ev-kpis">${kpi('구성원', n(o.members))}${kpi('실행', n(o.runs), `진행 중 ${n(o.active_runs)}`)}${kpi('24시간 실패', n(o.failed_24h), '', o.failed_24h ? 'bad' : '')}
          ${kpi('이번 달 대상 호출', n(o.usage && o.usage.target_calls), s.monthly_limits.target_calls ? `한도 ${n(s.monthly_limits.target_calls)}` : '한도 없음')}${kpi('채점 호출', n(o.usage && o.usage.judge_calls), s.monthly_limits.judge_calls ? `한도 ${n(s.monthly_limits.judge_calls)}` : '한도 없음')}</div>
        <div class="small muted" style="margin-top:8px">등록 ${fmt(o.created_at)} · ${esc(o.created_by || '')} · 동시 실행 ${n(s.max_concurrent_runs)} · 대상 동시 호출 ${n(s.max_target_concurrency)} · 보관 ${n(s.retention_days)}일${s.allow_internal.length ? ` · 내부 주소 허용 ${esc(s.allow_internal.join(', '))}` : ''} · ID <span class="mono">${esc(o.id)}</span></div></div>
      <div class="ev-cols">
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">접근 계정</h3><span class="muted">${n(d.members.length)}명 · 이 계정 로그인 시 업체 화면에서 이 서비스 조회 가능</span></div>
          <div class="ev-row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px"><input data-mem-email type="email" maxlength="200" placeholder="이메일 (예: someone@company.com)" style="flex:1;min-width:200px">
            <select data-mem-role>${['viewer', 'evaluator', 'reviewer', 'admin'].map((r) => `<option value="${r}">${ROLE[r]}</option>`).join('')}</select><button class="sm pri" data-mem-add>계정 추가</button></div>
          <div class="ev-tablewrap"><table><thead><tr><th>이메일</th><th>역할</th><th>기한</th><th></th></tr></thead><tbody>${d.members.map((m) => `<tr><td>${esc(m.email)}</td><td>${m.role === 'support' ? esc(ROLE.support) : `<select class="sm" data-mem-chg="${esc(m.email)}">${['viewer', 'evaluator', 'reviewer', 'admin'].map((r) => `<option value="${r}"${r === m.role ? ' selected' : ''}>${ROLE[r]}</option>`).join('')}</select>`}${m.purpose ? `<div class="small muted">${esc(m.purpose)}</div>` : ''}</td><td class="small">${m.expires_at ? `${fmt(m.expires_at)}${m.expired ? ' ' + badge('warn', '만료') : ''}` : '-'}</td><td><button class="sm ghost" data-mem-del="${esc(m.email)}">제외</button></td></tr>`).join('') || '<tr><td colspan="4" class="ev-empty">없음</td></tr>'}</tbody></table></div>
          <div class="small muted" style="margin-top:6px">역할 — 조회자: 결과 확인 · 검수자: 판정 검수 · 평가자: 샘플·기준·실행 · 관리자: 연결·구성원까지</div></div>
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">구성</h3></div>
          <div class="ev-kpis">${kpi('평가 데이터셋', n(d.contents.datasets))}${kpi('샘플', n(d.contents.samples))}${kpi('게시 기준', n(d.contents.criteria))}${kpi('평가 대상', n(d.contents.targets))}</div>
          <div class="small muted" style="margin-top:6px">채점 모델: ${d.judges.map((j) => `${esc(j.name)}(${esc(j.provider)})${j.demo ? ' · 데모' : ''}`).join(', ') || '없음'}</div></div>
      </div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 실행</h3><span class="muted">최근 20개</span></div>${runTable(d.runs, { org: false })}</div>
      <div class="ev-cols">
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">월 사용량</h3></div>
          <div class="ev-tablewrap"><table><thead><tr><th>월</th><th class="num">대상 호출</th><th class="num">채점 호출</th><th class="num">입력 토큰</th><th class="num">출력 토큰</th></tr></thead><tbody>${d.usage.map((u) => `<tr><td>${esc(u.month)}</td><td class="num">${n(u.target_calls)}</td><td class="num">${n(u.judge_calls)}</td><td class="num">${n(u.input_tokens)}</td><td class="num">${n(u.output_tokens)}</td></tr>`).join('') || '<tr><td colspan="5" class="ev-empty">없음</td></tr>'}</tbody></table></div></div>
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 기록</h3><span class="sp"></span><button class="sm ghost" data-allaudit>전체 보기 →</button></div>
          <div class="ev-list">${d.audit.map((a) => `<div class="op-line"><span class="small muted">${fmt(a.at)}</span> <b>${esc(ACTION[a.action] || a.action)}</b> <span class="muted">${esc(a.target || '')}</span> <span class="small muted">· ${esc(a.by)}</span></div>`).join('') || '<div class="ev-empty">없음</div>'}</div></div>
      </div>`);
    bindRuns(b, d.runs, () => orgDetail(id));
    b.querySelector('[data-back]').onclick = () => { st.org = null; orgs(); };
    b.querySelector('[data-allaudit]').onclick = () => { st.audit = { org: id, action: '', by: '', q: '' }; window.EvalUI.go('audit'); };
    const memPath = (who) => `/ops/orgs/${encodeURIComponent(id)}/members${who ? '/' + encodeURIComponent(who) : ''}`;
    const addBtn = b.querySelector('[data-mem-add]'), addIn = b.querySelector('[data-mem-email]');
    const add = async () => {
      const who = addIn.value.trim(); if (!who) { toast('이메일 입력 필요', true); addIn.focus(); return; }
      const role = b.querySelector('[data-mem-role]').value;
      if (d.members.some((m) => m.email.toLowerCase() === who.toLowerCase()) && !confirm(`${who}은(는) 이미 등록됨 · 역할을 ${ROLE[role]}(으)로 변경 확인`)) return;
      try { await api('POST', memPath(), { email: who, role }); toast(`${who} 계정 ${ROLE[role]}(으)로 등록 완료`); orgDetail(id); } catch (e) { toast(e.message, true); }
    };
    addBtn.onclick = add; addIn.onkeydown = (e) => { if (e.key === 'Enter') add(); };
    b.querySelectorAll('[data-mem-chg]').forEach((sel) => sel.onchange = async () => {
      try { await api('POST', memPath(), { email: sel.dataset.memChg, role: sel.value }); toast(`${sel.dataset.memChg} → ${ROLE[sel.value]}`); orgDetail(id); } catch (e) { toast(e.message, true); orgDetail(id); }
    });
    b.querySelectorAll('[data-mem-del]').forEach((btn) => btn.onclick = async () => {
      const who = btn.dataset.memDel;
      const why = await askReason({ title: '접근 계정 제외 확인', ok: '제외', optional: true, body: `<b>${esc(who)}</b>은(는) 이후 <b>${esc(o.name)}</b> 조회 불가` });
      if (why == null) return;
      try { await api('DELETE', memPath(who), { reason: why }); toast(`${who} 제외 완료`); orgDetail(id); } catch (e) { toast(e.message, true); }
    });
    const sus = b.querySelector('[data-suspend]');
    if (sus) sus.onclick = async () => {
      const why = await askReason({ title: '고객사 일시 정지 확인', ok: '일시 정지', body: `<b>${esc(o.name)}</b>의 새 실행 차단 · 진행 중·대기 실행 ${n(o.active_runs)}개 중지 · 업체의 결과 확인·내보내기는 계속 가능 · 실행 시도 시 '운영자 일시 정지' 안내와 사유 표시` });
      if (why == null) return;
      try { const r = await api('POST', `/ops/orgs/${encodeURIComponent(id)}/suspend`, { reason: why }); toast(`일시 정지 완료 · 중지된 실행 ${r.stopped_runs}개`); orgDetail(id); } catch (e) { toast(e.message, true); }
    };
    const res = b.querySelector('[data-resume]');
    if (res) res.onclick = async () => {
      const why = await askReason({ title: '정지 해제 확인', ok: '해제', danger: false, optional: true, body: `<b>${esc(o.name)}</b>의 실행 시작 다시 가능 · 중지됐던 실행은 자동 재시작 안 함` });
      if (why == null) return;
      try { await api('POST', `/ops/orgs/${encodeURIComponent(id)}/resume`, { reason: why }); toast('정지 해제 완료'); orgDetail(id); } catch (e) { toast(e.message, true); }
    };
  }

  // ================= 실행 감시 =================
  async function runs() {
    const { api, esc } = K();
    const f = st.runs, qs = new URLSearchParams({ status: f.status, org: f.org, q: f.q, limit: '200' });
    let d; try { d = await api('GET', `/ops/runs?${qs}`); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'runs') return;
    const t = d.tally, active = (t.queued || 0) + (t.running || 0) + (t.stopping || 0), problem = (t.failed || 0) + (t.completed_with_errors || 0);
    const chips = [['active', `진행 중·대기 ${n(active)}`], ['problem', `문제 있음 ${n(problem)}`], ['all', '전체']];
    const focused = document.activeElement && document.activeElement.matches && document.activeElement.matches('[data-rq]');
    const b = page(`<div class="ev-card"><div class="ev-head"><h2>실행 감시</h2><span class="muted">모든 고객사의 실행 · 진행 중이 있으면 5초마다 새로 고침</span></div>
      <div class="ev-row op-filters">${chips.map(([k, l]) => `<button class="sm ${f.status === k ? 'pri' : ''}" data-rs="${k}" aria-pressed="${f.status === k}">${l}</button>`).join('')}
        <select data-ro aria-label="고객사"><option value="">전체 고객사</option>${d.orgs.map((o) => `<option value="${esc(o.id)}" ${o.id === f.org ? 'selected' : ''}>${esc(o.name)}${o.demo ? ' (데모)' : ''}</option>`).join('')}</select>
        <input data-rq placeholder="실행 이름·ID·서비스" value="${esc(f.q)}" style="flex:1;min-width:140px"></div>
      <div class="small muted" style="margin:6px 0">'문제 있음' = 시스템 실패 · 오류 있는 완료 · 한도/시스템/운영 중지 · '멈춘 듯함' = 실행 중인데 30분 넘게 진행 기록 없음</div>
      ${runTable(d.runs, { empty: f.status === 'active' ? '진행 중·대기 중인 실행 없음' : '조건에 맞는 실행 없음' })}
      ${d.runs.length >= 200 ? '<div class="small muted">최근 200개까지만 표시 · 고객사·검색으로 범위 축소</div>' : ''}</div>`);
    bindRuns(b, d.runs, runs);
    b.querySelectorAll('[data-rs]').forEach((x) => x.onclick = () => { f.status = x.dataset.rs; runs(); });
    b.querySelector('[data-ro]').onchange = (e) => { f.org = e.target.value; runs(); };
    const q = b.querySelector('[data-rq]'); let tm;
    q.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { f.q = q.value.trim(); runs(); }, 350); };
    if (focused) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  // ================= 사용량 =================
  async function usage() {
    const { api, esc } = K();
    let d; try { d = await api('GET', `/ops/usage${st.usage ? `?month=${encodeURIComponent(st.usage)}` : ''}`); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'usage') return;
    const max = Math.max(1, ...d.months.map((m) => m.target_calls || 0));
    const pctOf = (v, l) => (l ? Math.min(100, Math.round((v / l) * 100)) : null);
    const b = page(`
      <div class="ev-card"><div class="ev-head"><h2>사용량</h2><span class="muted">월별 합계(데모 제외) · 월 선택 시 고객사별 확인</span></div>
        <div class="ev-tablewrap"><table><thead><tr><th>월</th><th>대상 호출</th><th class="num">채점 호출</th><th class="num">입력 토큰</th><th class="num">출력 토큰</th><th class="num">미측정 채점</th></tr></thead><tbody>${d.months.map((m) => `<tr class="${m.month === d.month ? 'op-sel' : ''}"><td><a href="#" data-m="${esc(m.month)}">${esc(m.month)}</a></td>
          <td><div class="op-hbar"><i style="width:${Math.round(((m.target_calls || 0) / max) * 100)}%"></i><span>${n(m.target_calls)}</span></div></td><td class="num">${n(m.judge_calls)}</td><td class="num">${n(m.input_tokens)}</td><td class="num">${n(m.output_tokens)}</td><td class="num">${n(m.unmetered_judge_calls)}</td></tr>`).join('') || '<tr><td colspan="6" class="ev-empty">아직 사용량 없음</td></tr>'}</tbody></table></div></div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">${esc(d.month)} 고객사별</h3><span class="muted">한도는 각 서비스 관리자가 서비스 설정에서 지정</span></div>
        <div class="ev-tablewrap"><table><thead><tr><th>서비스</th><th>대상 호출 / 한도</th><th>채점 호출 / 한도</th><th class="num">입력 토큰</th><th class="num">출력 토큰</th></tr></thead><tbody>${d.orgs.map((o) => { const p1 = pctOf(o.target_calls, o.limits.target_calls), p2 = pctOf(o.judge_calls, o.limits.judge_calls); return `<tr><td>${esc(o.org)}${o.demo ? ' ' + K().badge('demo', '데모') : ''}</td>
          <td>${n(o.target_calls)}${o.limits.target_calls ? ` / ${n(o.limits.target_calls)} <span class="${p1 >= 90 ? 't-fail' : 'muted'}">(${p1}%)</span>` : ' <span class="muted">/ 한도 없음</span>'}</td>
          <td>${n(o.judge_calls)}${o.limits.judge_calls ? ` / ${n(o.limits.judge_calls)} <span class="${p2 >= 90 ? 't-fail' : 'muted'}">(${p2}%)</span>` : ' <span class="muted">/ 한도 없음</span>'}${o.unmetered_judge_calls ? `<div class="small muted">미측정 ${n(o.unmetered_judge_calls)}</div>` : ''}</td>
          <td class="num">${n(o.input_tokens)}</td><td class="num">${n(o.output_tokens)}</td></tr>`; }).join('') || '<tr><td colspan="5" class="ev-empty">없음</td></tr>'}</tbody></table></div></div>`);
    b.querySelectorAll('a[data-m]').forEach((a) => a.onclick = (e) => { e.preventDefault(); st.usage = a.dataset.m; usage(); });
  }

  // ================= 감사 기록 =================
  async function audit(append) {
    const { api, esc, fmt } = K();
    const f = st.audit, qs = new URLSearchParams({ org: f.org, action: f.action, by: f.by, q: f.q, limit: '100' });
    if (append) qs.set('before', String(append.next));
    let d; try { d = await api('GET', `/ops/audit?${qs}`); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'audit') return;
    const items = append ? [...append.items, ...d.items] : d.items;
    const det = (x) => { if (!x) return ''; let v = x; try { v = JSON.parse(x); } catch {} return typeof v === 'string' ? v : Object.entries(v || {}).map(([k, y]) => `${k}: ${typeof y === 'object' ? JSON.stringify(y) : y}`).join(' · '); };
    const focus = document.activeElement && document.activeElement.dataset ? Object.keys(document.activeElement.dataset).find((k) => ['ab', 'aq'].includes(k)) : null;
    const b = page(`<div class="ev-card"><div class="ev-head"><h2>감사 기록</h2><span class="muted">변경 주체·시각·내용 · 전체 고객사와 운영 조치</span></div>
      <div class="ev-row op-filters">
        <select data-ao aria-label="고객사"><option value="">전체 기록</option><option value="-" ${f.org === '-' ? 'selected' : ''}>운영(고객사 밖)</option>${d.orgs.map((o) => `<option value="${esc(o.id)}" ${o.id === f.org ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>
        <select data-aa aria-label="종류"><option value="">전체 종류</option><option value="ops." ${f.action === 'ops.' ? 'selected' : ''}>운영 조치 전체</option>${d.actions.map((a) => `<option value="${esc(a.action)}" ${a.action === f.action ? 'selected' : ''}>${esc(ACTION[a.action] ? `${ACTION[a.action]} (${a.action})` : a.action)} · ${n(a.n)}</option>`).join('')}</select>
        <input data-ab placeholder="한 사람(이메일)" value="${esc(f.by)}" style="min-width:140px"><input data-aq placeholder="대상·내용 검색" value="${esc(f.q)}" style="flex:1;min-width:140px"></div>
      <div class="ev-tablewrap" style="margin-top:8px"><table><thead><tr><th>때</th><th>고객사</th><th>한 사람</th><th>한 일</th><th>대상</th><th>내용</th></tr></thead><tbody>${items.map((a) => `<tr><td class="small">${fmt(a.at)}</td><td class="small">${esc(a.org || '운영')}</td><td class="small">${esc(a.by)}</td><td><b>${esc(ACTION[a.action] || a.action)}</b>${ACTION[a.action] ? `<div class="small muted mono">${esc(a.action)}</div>` : ''}</td><td class="small">${esc(a.target || '')}</td><td class="small op-detail">${esc(det(a.detail))}</td></tr>`).join('') || '<tr><td colspan="6" class="ev-empty">조건에 맞는 기록 없음</td></tr>'}</tbody></table></div>
      ${d.more ? '<div class="ev-row" style="margin-top:8px"><button class="sm" data-more>더 보기</button></div>' : ''}</div>`);
    b.querySelector('[data-ao]').onchange = (e) => { f.org = e.target.value; audit(); };
    b.querySelector('[data-aa]').onchange = (e) => { f.action = e.target.value; audit(); };
    for (const k of ['ab', 'aq']) { const i = b.querySelector(`[data-${k}]`); let tm; i.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { f[k === 'ab' ? 'by' : 'q'] = i.value.trim(); audit(); }, 400); }; if (focus === k) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
    const more = b.querySelector('[data-more]'); if (more) more.onclick = () => audit({ items, next: d.next });
  }

  // ================= 시스템 =================
  async function system() {
    const { api, esc, fmt, fmtB, dur, toast, badge } = K();
    let d, ops, cat; try { [d, ops, cat] = await Promise.all([api('GET', '/ops/system'), api('GET', '/ops/operators').catch((e) => ({ error: e.message })), api('GET', '/catalog').catch((e) => ({ error: e.message }))]); } catch (e) { return fail(e); }
    if (window.EvalUI.state.section !== 'system') return;
    const R = d.rules, me = (window.EvalUI.state.me && window.EvalUI.state.me.email) || '';
    const memUse = 1 - d.host.mem_free / d.host.mem_total;
    const b = page(`
      <div class="ev-card"><div class="ev-head"><h2>시스템</h2><span class="muted">${esc(d.host.hostname)} · ${fmt(d.at)} 기준</span><span class="sp"></span><button class="sm" data-reload>새로 고침</button></div>
        <div class="ev-kpis">
          ${kpi('디스크 여유', d.disk ? fmtB(d.disk.free) : '-', d.disk ? `전체 ${fmtB(d.disk.total)} · ${(d.disk.used_ratio * 100).toFixed(0)}% 사용` : '', d.disk && d.disk.free < R.disk_warn_bytes ? 'bad' : '')}
          ${kpi('파일함 업로드 가능 크기', fmtB(d.files_disk.available), `예비 ${fmtB(d.files_disk.reserve)} 확보`)}
          ${kpi('메모리', `${(memUse * 100).toFixed(0)}%`, `${fmtB(d.host.mem_total - d.host.mem_free)} / ${fmtB(d.host.mem_total)}`, memUse > 0.9 ? 'bad' : '')}
          ${kpi('CPU 부하(1·5·15분)', d.host.load.join(' · '), `코어 ${d.host.cpus}개`, d.host.load[1] > d.host.cpus ? 'bad' : '')}
          ${kpi('서비스 가동', dur(d.process.uptime_s * 1000), `Node ${esc(d.process.node)} · 메모리 ${fmtB(d.process.rss)}`)}
          ${kpi('서버 가동', dur(d.host.uptime_s * 1000))}
          ${kpi('실행기', `${n(d.runner.active)} 실행 중`, `대기 ${n(d.runner.queued)}`)}
        </div>
        <div class="small muted" style="margin-top:8px">저장 공간: 평가 DB ${fmtB(d.storage.db_bytes)} · 파일함 ${fmtB(d.storage.files_bytes)}(${n(d.storage.files_count)}개) · 내보낸 보고서 ${fmtB(d.storage.exports_bytes)}</div></div>
      <div class="ev-cols">
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">경고 기준</h3><span class="muted">5분마다 확인 · 새 경고는 ANA 요청함에 등록</span></div>
          <ul class="op-rules">
            <li>서버 디스크 여유 ${fmtB(R.disk_warn_bytes)} 미만이면 경고, ${fmtB(R.disk_crit_bytes)} 미만이면 위험</li>
            <li>실행 중인데 ${R.stuck_min}분 넘게 진행 기록이 없으면 '멈춘 듯함'</li>
            <li>대기열에서 ${R.queued_min}분 넘게 대기 시 경고</li>
            <li>고객사별 최근 ${R.fail_window_h}시간: 시스템 실패 ${R.fail_runs}개 이상, 또는 대상 호출 오류 ${Math.round(R.err_rate * 100)}% 이상(${R.err_min_attempts}건 이상일 때)이면 '실패 급증'(데모 제외)</li>
            <li>같은 경고는 꺼졌다가 다시 켜질 때만 재등록</li></ul></div>
        <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 시스템 실패 실행</h3></div>
          <div class="ev-list">${d.failed_runs.map((r) => `<div class="op-line"><span class="small muted">${fmt(r.ended_at)}</span> <b>${esc(r.org)}</b> · ${esc(r.name)} <span class="small muted">${esc((r.stop && r.stop.reason) || '')}</span></div>`).join('') || '<div class="ev-empty">없음</div>'}</div></div>
      </div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">최근 서버 오류</h3><span class="muted">평가 서비스 기록 오류 최대 50개 · 서비스 재시작 시 초기화</span></div>
        <div class="op-log">${d.errors.map((e) => `<div><span class="muted">${fmt(e.at)}</span> ${esc(e.text)}</div>`).join('') || '<div class="ev-empty">오류 없음</div>'}</div></div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">공통 표준 평가부문·평가영역</h3><span class="muted">전체 서비스 공통 사용 · v${cat && cat.version || '-'} · 내부 코드 고정(문항 평가영역 칸·적용 여부·평가맵에서 사용) · 공식 코드는 추후 추가</span></div>
        ${cat.error ? `<div class="ev-err">${esc(cat.error)}</div>` : `<div class="ev-tablewrap"><table class="op-cat"><thead><tr><th>내부 코드</th><th>이름</th><th>공식 코드</th><th>설명</th><th>사용 중지</th></tr></thead><tbody>
          ${cat.majors.map((m) => `<tr data-cm="${esc(m.code)}" style="background:var(--surface-2,#F9FAFB)"><td class="mono"><b>${esc(m.code)}</b></td><td><input data-f="name" value="${esc(m.name)}" style="width:100%"></td><td><input data-f="official_code" value="${esc(m.official_code || '')}" style="width:90px" placeholder="없음"></td><td class="small muted">${esc(m.def || '')}</td><td></td></tr>
            ${cat.areas.filter((a) => a.major === m.code).map((a) => `<tr data-ca="${esc(a.code)}"><td class="mono">${esc(a.code)}</td><td><input data-f="name" value="${esc(a.name)}" style="width:100%"></td><td><input data-f="official_code" value="${esc(a.official_code || '')}" style="width:90px" placeholder="없음"></td><td><input data-f="desc" value="${esc(a.desc || '')}" style="width:100%"></td><td><input type="checkbox" data-f="retired" ${a.retired ? 'checked' : ''} title="목록에서 제외(기존 데이터는 계속 인식)"></td></tr>`).join('')}`).join('')}
          </tbody></table></div><div class="ev-row end" style="margin-top:8px"><button class="pri" data-catsave>목록 저장</button></div>`}</div>
      <div class="ev-card"><div class="ev-head"><h3 style="margin:0">운영자</h3><span class="muted">/ana(이 운영 ANA)와 에이전트 채팅 접근 가능 사용자 · 변경 시 즉시 적용</span></div>
        ${ops.error ? `<div class="ev-err">${esc(ops.error)}</div>` : `
        <div class="ev-list">${ops.emails.map((o) => `<div class="fu-row" data-op="${esc(o.email)}"><div class="main"><div class="t">${esc(o.email)} ${o.email === me ? badge('info', '나') : ''}</div><div class="s">${o.added ? `${fmt(o.added.at)} · ${esc(o.added.by)}가 추가` : '처음부터 있던 운영자'}</div></div>
          <div class="fu-acts">${o.email === me ? '' : '<button class="sm danger" data-opdel>제외</button>'}</div></div>`).join('')}
          ${ops.domains.map((x) => `<div class="fu-row"><div class="main"><div class="t">${esc(x)} ${badge('info', '도메인 전체')}</div><div class="s">operators.json의 domains — 서버에서 변경</div></div></div>`).join('')}
          ${ops.env.map((x) => `<div class="fu-row"><div class="main"><div class="t">${esc(x)} ${badge('info', '환경 변수')}</div><div class="s">ANA_OPERATORS — 서버 설정에서 변경</div></div></div>`).join('')}</div>
        <div class="ev-row" style="margin-top:10px"><input data-opnew type="email" placeholder="추가 운영자 이메일" style="flex:1;min-width:200px" autocomplete="off"><button class="pri" data-opadd>운영자 추가</button></div>
        <p class="muted small" style="margin:8px 0 0">운영자: 전체 고객사의 메타데이터·감사 기록·파일함 확인, 실행 중지·일시 정지 같은 비상 조치 가능 · 고객 원문은 서비스 관리자가 허용한 지원 접근으로만 확인</p>`}</div>`);
    b.querySelector('[data-reload]').onclick = () => system();
    const cs = b.querySelector('[data-catsave]');
    if (cs) cs.onclick = async () => {
      const val = (tr, f) => { const x = tr.querySelector(`[data-f="${f}"]`); return x ? (x.type === 'checkbox' ? x.checked : x.value) : undefined; };
      const majors = [...b.querySelectorAll('[data-cm]')].map((tr) => ({ code: tr.dataset.cm, name: val(tr, 'name'), official_code: val(tr, 'official_code') }))
        .filter((x) => { const o = cat.majors.find((m) => m.code === x.code); return o.name !== x.name || (o.official_code || '') !== x.official_code; });
      const areas = [...b.querySelectorAll('[data-ca]')].map((tr) => ({ code: tr.dataset.ca, name: val(tr, 'name'), official_code: val(tr, 'official_code'), desc: val(tr, 'desc'), retired: val(tr, 'retired') }))
        .filter((x) => { const o = cat.areas.find((a) => a.code === x.code); return o.name !== x.name || (o.official_code || '') !== x.official_code || (o.desc || '') !== x.desc || !!o.retired !== x.retired; });
      if (!majors.length && !areas.length) return toast('변경 사항 없음');
      cs.disabled = true;
      try { const r = await api('POST', '/ops/catalog', { majors, areas }); toast(`공통 표준 목록 v${r.version}로 저장(${majors.length + areas.length}줄)`); if (window.EvalUI.state) window.EvalUI.state.catalog = null; system(); }
      catch (e) { cs.disabled = false; toast(e.message, true); }
    };
    const add = b.querySelector('[data-opadd]');
    if (add) {
      const inp = b.querySelector('[data-opnew]');
      const go = async () => { const e = inp.value.trim(); if (!e) return toast('이메일 입력 필요', true); add.disabled = true; try { await api('POST', '/ops/operators', { email: e }); toast(`${e} 운영자 추가 완료`); system(); } catch (err) { toast(err.message, true); add.disabled = false; } };
      add.onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    }
    b.querySelectorAll('[data-op]').forEach((row) => {
      const del = row.querySelector('[data-opdel]'); if (!del) return;
      del.onclick = () => {
        const who = row.dataset.op;
        const m = K().modal(`<div class="ev-head"><h3 style="margin:0">운영자 제외 확인</h3><span class="sp"></span><button class="ghost" data-close>닫기</button></div>
          <div class="ev-warn"><b>${esc(who)}</b>의 /ana와 에이전트 채팅 접근 즉시 차단 · 업체용 화면(서비스 구성원 권한)은 유지</div>
          <div class="ev-row end" style="margin-top:10px"><button data-close>취소</button><button class="pri danger-fill" data-dok>제외</button></div>`);
        const ok = m.el.querySelector('[data-dok]'); ok.focus();
        ok.onclick = async () => { ok.disabled = true; try { await api('DELETE', `/ops/operators/${encodeURIComponent(who)}`); m.close(); toast(`${who} 운영자 제외 완료`); system(); } catch (e) { ok.disabled = false; toast(e.message, true); } };
      };
    });
  }

  const SCREENS = { dash, orgs, runs, usage, audit, system };
  function render(section) {
    const fn = SCREENS[section] || dash;
    fn();
    if (section === 'dash') every(15000, dash, 'dash');
    if (section === 'runs') every(5000, () => { if (document.querySelector('.op-runs .ev-badge.running, .op-runs .ev-badge.queued, .op-runs .ev-badge.stopping')) runs(); }, 'runs');
  }
  window.EvalOps = { render, keys: Object.keys(SCREENS), state: st };
})();
