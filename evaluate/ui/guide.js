/* AgentTA 홈(소개·개념도·다이어그램)과 매뉴얼. ui.js가 EvalGuide.renderHome / renderManual을 부른다.
   다이어그램은 테마 토큰(--surface, --text, --acc …)을 따르는 인라인 SVG·HTML이라 밝은·어두운 화면과 390px 화면에서 함께 읽힌다. */
(function () {
  'use strict';
  const tbl = (head, rows) => `<div class="ev-tablewrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const note = (t) => `<div class="ev-note">${t}</div>`;
  const warn = (t) => `<div class="ev-warn">${t}</div>`;
  const code = (t) => `<pre>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`;
  const B = (cls, t) => `<span class="ev-badge ${cls}">${t}</span>`;

  // ================= 다이어그램 =================
  function box(x, y, w, h, title, subs, cls = 'box') {
    const lines = (subs || []).map((s, i) => `<text x="${x + w / 2}" y="${y + 40 + i * 16}" class="dg-sub" text-anchor="middle">${s}</text>`).join('');
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" class="dg-${cls}"/><text x="${x + w / 2}" y="${y + 22}" class="dg-t" text-anchor="middle">${title}</text>${lines}`;
  }
  let MK = 'dgHead';   // 그림마다 다른 marker ID — 같은 ID를 쓰면 숨겨진 그림의 marker를 참조해 화살촉이 사라진다
  const arrow = (d, both) => `<path d="${d}" class="dg-arrow" marker-end="url(#${MK})"${both ? ` marker-start="url(#${MK})"` : ''}/>`;
  const label = (x, y, t, anchor = 'middle') => `<text x="${x}" y="${y}" class="dg-lbl" text-anchor="${anchor}">${t}</text>`;
  const defsFor = (id) => { MK = id; return `<defs><marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="dg-headfill"/></marker></defs>`; };
  // 개념도 — 모든 좌표를 격자 상수에서 계산한다(상자·화살표·라벨이 같은 기준선을 쓰므로 어긋나지 않음)
  // [제목, 가로판 부제(한 줄), 세로판 부제 1, 2]
  const MODS = [
    ['① 기준 · 샘플', '평가기준 ID@버전 · 샘플(input · reference · checks)', '평가기준 ID@버전', 'input · reference · checks'],
    ['② 실행 설정 고정', '대상·기준·채점 버전과 해시를 스냅샷으로 고정', '대상·기준·채점 버전과', '해시를 스냅샷으로 고정'],
    ['③ 대상 호출', 'input만 전송 · 재시도 · 중지 · 결과 불명 기록', 'input만 전송 · 재시도', '중지 · 결과 불명 기록'],
    ['④ 응답 저장', '원 응답은 불변(해시) · 정규화 출력 · 재채점 원본', '원 응답 불변(해시)', '정규화 출력 · 재채점 원본'],
    ['⑤ 채점', '규칙 · LLM · 조건부 판정 · 출력 속 근거 검증', '규칙 · LLM · 조건부', '출력 속 근거 검증'],
    ['⑥ 검토 · 통계 · 보고', '사람 검토 · 통과율 · 실행 비교 · PDF · XLSX · JSON', '사람 검토 · 통과율 · 비교', 'PDF · XLSX · JSON'],
  ];
  const T = (x, y, t, cls, anchor = 'middle') => `<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}">${t}</text>`;
  const R = (x, y, w, h, cls, rx = 10) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" class="${cls}"/>`;
  const H = (x1, y, x2, both) => `<path d="M${x1},${y} H${x2}" class="dg-arrow" marker-end="url(#${MK})"${both ? ` marker-start="url(#${MK})"` : ''}/>`;
  const V = (x, y1, y2) => `<path d="M${x},${y1} V${y2}" class="dg-arrow" marker-end="url(#${MK})"/>`;
  function conceptWide() {
    const W = 1040, core = { x: 300, y: 20, w: 440 }, m = { x: 324, w: 392, h: 54, top: 100, step: 76 }, left = { x: 20, w: 176 }, right = { x: 844, w: 180 };
    const rowY = (i) => m.top + i * m.step, rowC = (i) => rowY(i) + m.h / 2, mx2 = m.x + m.w, cx = m.x + m.w / 2;
    const coreH = rowY(5) + m.h + 50 - core.y;
    let s = `<svg class="dg dg-wide" viewBox="0 0 ${W} ${core.y + coreH + 16}" role="img" aria-label="개념도: 평가자·서비스 관리자·검수자의 AgentTA 여섯 모듈(기준·샘플, 실행 설정 고정, 대상 호출, 응답 저장, 채점, 검토·통계·보고) 사용 · 대상 호출 모듈과 평가 대상 API, 채점 모듈과 채점 모델 사이 송수신">${defsFor('dgHeadWide')}`;
    // 가운데: AgentTA
    s += R(core.x, core.y, core.w, coreH, 'dg-core', 18) + T(core.x + core.w / 2, core.y + 34, 'AgentTA', 'dg-title') + T(core.x + core.w / 2, core.y + 54, '평가 서비스 · 서비스별로 따로 보관', 'dg-sub');
    MODS.forEach(([t, wide], i) => {
      const y = rowY(i);
      s += R(m.x, y, m.w, m.h, 'dg-inner') + T(cx, y + 22, t, 'dg-t') + T(cx, y + 41, wide, 'dg-sub');
      if (i < MODS.length - 1) s += V(cx, y + m.h, rowY(i + 1) - 2);
    });
    s += T(core.x + core.w / 2, rowY(5) + m.h + 30, '서비스별 권한 확인 · 비밀 값은 서버에만 · 외부 주소 검사', 'dg-note');
    // 왼쪽: 사람(역할) — 실제로 쓰는 모듈 높이에 맞춘다
    const lx2 = left.x + left.w, lc = (left.x + left.w + core.x) / 2;
    s += R(left.x, rowY(0), left.w, rowY(1) + m.h - rowY(0), 'dg-box') + T(left.x + left.w / 2, rowY(0) + 30, '평가자', 'dg-t') + T(left.x + left.w / 2, rowY(0) + 52, '기준·샘플 작성', 'dg-sub') + T(left.x + left.w / 2, rowY(0) + 70, '실행 시작·중지', 'dg-sub') + T(left.x + left.w / 2, rowY(0) + 88, '재채점·비교', 'dg-sub');
    s += H(lx2, rowC(0), m.x - 2) + T(lc, rowC(0) - 8, '작성·가져오기', 'dg-lbl');
    s += H(lx2, rowC(1), m.x - 2) + T(lc, rowC(1) - 8, '실행·중지', 'dg-lbl');
    s += R(left.x, rowY(2), left.w, m.h, 'dg-box') + T(left.x + left.w / 2, rowY(2) + 22, '서비스 관리자', 'dg-t') + T(left.x + left.w / 2, rowY(2) + 41, '연결 설정 · 키 입력', 'dg-sub');
    s += H(lx2, rowC(2), m.x - 2) + T(lc, rowC(2) - 8, '연결 설정', 'dg-lbl');
    s += R(left.x, rowY(5), left.w, m.h, 'dg-box') + T(left.x + left.w / 2, rowY(5) + 22, '검수자 · 조회자', 'dg-t') + T(left.x + left.w / 2, rowY(5) + 41, '확인·정정·보류', 'dg-sub');
    s += H(lx2 + 2, rowC(5), m.x - 2, true) + T(lc, rowC(5) - 8, '검토', 'dg-lbl') + T(lc, rowC(5) + 18, '보고서', 'dg-lbl');
    // 오른쪽: 외부 시스템 — 대상 호출(③)·채점(⑤)과 같은 높이
    const ext = (i, title, a, b, out, back) => {
      const c = rowC(i), y = c - 40, rc = (core.x + core.w + right.x) / 2;
      return R(right.x, y, right.w, 80, 'dg-ext') + T(right.x + right.w / 2, y + 26, title, 'dg-t') + T(right.x + right.w / 2, y + 46, a, 'dg-sub') + T(right.x + right.w / 2, y + 63, b, 'dg-sub')
        + H(mx2, c - 9, right.x - 2) + T(rc, c - 16, out, 'dg-lbl') + H(right.x, c + 9, mx2 + 2) + T(rc, c + 27, back, 'dg-lbl');
    };
    s += ext(2, '평가 대상', '업체 AI 서비스 API', 'JSON HTTP · OpenAI 호환', 'input만 전송', '실제 출력');
    s += ext(4, '채점 모델', '관리자가 허용한 LLM', '도구·인터넷 권한 없음', '기준 + 출력', '판정 + 근거');
    return s + '</svg>';
  }
  function conceptTall() {
    const W = 360, core = { x: 12, y: 96, w: 236 }, m = { x: 26, w: 208, h: 62, top: 156, step: 80 }, ext = { x: 264, w: 84 };
    const rowY = (i) => m.top + i * m.step, rowC = (i) => rowY(i) + m.h / 2, cx = m.x + m.w / 2;
    const coreH = rowY(5) + m.h + 58 - core.y;
    let s = `<svg class="dg dg-tall" viewBox="0 0 ${W} ${core.y + coreH + 12}" role="img" aria-label="개념도(세로)">${defsFor('dgHeadTall')}`;
    s += R(16, 8, 328, 56, 'dg-box') + T(180, 30, '업체 담당자', 'dg-t') + T(180, 50, '평가자 · 서비스 관리자 · 검수자', 'dg-sub');
    s += V(cx, 64, core.y - 2) + T(cx + 10, 84, '등록 · 실행 · 검토', 'dg-lbl', 'start');
    s += R(core.x, core.y, core.w, coreH, 'dg-core', 18) + T(core.x + core.w / 2, core.y + 30, 'AgentTA', 'dg-title') + T(core.x + core.w / 2, core.y + 48, '서비스별로 따로 보관', 'dg-sub');
    MODS.forEach(([t, , a, b], i) => {
      const y = rowY(i);
      s += R(m.x, y, m.w, m.h, 'dg-inner') + T(cx, y + 21, t, 'dg-t') + T(cx, y + 39, a, 'dg-sub') + T(cx, y + 54, b, 'dg-sub');
      if (i < MODS.length - 1) s += V(cx, y + m.h, rowY(i + 1) - 2);
    });
    s += T(core.x + core.w / 2, rowY(5) + m.h + 26, '서비스별 권한 확인', 'dg-note') + T(core.x + core.w / 2, rowY(5) + m.h + 42, '비밀 값은 서버에만 · 외부 주소 검사', 'dg-note');
    const box = (i, title, a, out, back) => { const c = rowC(i), y = c - 46;
      return R(ext.x, y, ext.w, 92, 'dg-ext') + T(ext.x + ext.w / 2, y + 22, title, 'dg-t') + T(ext.x + ext.w / 2, y + 40, a, 'dg-sub') + T(ext.x + ext.w / 2, y + 62, out, 'dg-lbl') + T(ext.x + ext.w / 2, y + 79, back, 'dg-lbl')
        + H(m.x + m.w + 2, c, ext.x - 2, true); };
    s += box(2, '평가 대상', '업체 API', '→ input만', '← 실제 출력');
    s += box(4, '채점 모델', '허용한 LLM', '→ 기준+출력', '← 판정+근거');
    return s + '</svg>';
  }
  const FLOW = [
    ['서비스·연결', '평가 서비스 등록 · 그 서비스의 API와 채점 모델 연결'],
    ['평가기준', '기준 작성 또는 예시 복제·수정 후 발행 · 발행본은 고정'],
    ['샘플', '직접 입력 또는 JSON·XLSX·CSV 가져오기 · input과 reference 구분'],
    ['기준 연결', '샘플마다 평가기준 버전 연결 · 채점참고정보(정답·근거·점수 범위 등)는 칸 화면에서 입력'],
    ['사전 검증', '대상 전송 요청과 채점 모델 전송 데이터 각각 미리보기'],
    ['시작', '예정 호출·판정 수와 한도 확인 후 시작'],
    ['진행·중지', '단계·경과·예상 완료 확인, 필요 시 중지 · 창을 닫아도 계속 진행'],
    ['검토', '기준별 통계와 근거 확인 후 판정 확인·정정·보류'],
    ['보고·비교', 'PDF·XLSX·JSON 내보내기 · 이전 실행과 비교'],
  ];
  const flowHtml = () => `<ol class="dg-flow">${FLOW.map(([t, d], i) => `<li><span class="n">${i + 1}</span><b>${t}</b><span>${d}</span></li>`).join('')}</ol>`;
  const treeHtml = () => `<ul class="dg-tree">
    <li><b>서비스</b> <span class="muted">평가하는 AI 서비스 하나 · 데이터 격리 단위 · 구성원과 역할 · 채점 모델 · 한도·보관 설정</span>
        <ul>
          <li><b>평가 대상</b> <span class="muted">연결 설정 · 변경마다 새 버전 · 비밀 값은 서버에만</span></li>
          <li><b>평가기준</b> <span class="muted">ID @ 버전 · 초안 → 발행(고정) → 개정</span></li>
          <li><b>평가 데이터셋</b> <span class="muted">실행할 때 버전 확정</span>
            <ul><li><b>샘플</b> <span class="dg-pill q">input: 대상 전송</span><span class="dg-pill r">채점참고정보: 채점 전용</span><span class="dg-pill c">checks: 기준 ID@버전</span><span class="dg-pill">metadata</span></li></ul></li>
          <li><b>평가 실행</b> <span class="muted">대상·샘플·기준·채점 설정을 고정한 스냅샷</span>
            <ul><li><b>시도</b> <span class="muted">샘플 × 회차</span> → <b>응답</b> <span class="muted">원문 불변 + 정규화 출력</span> → <b>판정</b> <span class="muted">응답 × 기준</span> → <b>사람 검토</b> <span class="muted">추가(덮어쓰기 없음)</span></li></ul></li>
        </ul></li></ul>`;
  const lanesHtml = () => `<div class="dg-lanes">
    <div class="lane"><div class="lh">대상 실행</div><ul><li>샘플의 <b>input</b>만 요청에 담아 호출</li><li>429·일시 오류는 허용된 대상만 최대 2회 재시도</li><li>중지 시 새 배정 즉시 차단</li><li>보낸 뒤 끊긴 요청은 <b>결과 불명</b></li></ul></div>
    <div class="arrow" aria-hidden="true">→</div>
    <div class="lane store"><div class="lh">저장된 응답</div><ul><li>원 응답은 <b>불변</b>(해시)</li><li>정규화 출력: text · structured · retrieval · tool_trace · state · usage</li><li>한 출력을 연결된 모든 기준이 판정</li></ul></div>
    <div class="arrow" aria-hidden="true">→</div>
    <div class="lane"><div class="lh">채점</div><ul><li><b>규칙</b>: 정해진 연산·경로만</li><li><b>LLM</b>: 고정 지침 + 기준 + 출력, 근거 검증</li><li><b>조건부</b>: 규칙 통과면 끝, 실패면 LLM</li></ul></div>
    <div class="regrade">재채점 = 저장된 응답에 새 기준과 채점 설정 적용 · 대상 재호출 없음(<b>호출 0회</b>) · 원 실행 변경 없음</div>
  </div>`;
  const verdictHtml = () => `<div class="dg-verdicts">
    <div>${B('pass', '통과')}<span>연결한 기준을 충족함</span></div><div>${B('fail', '실패')}<span>연결한 기준을 위반함</span></div>
    <div>${B('review_required', '검토 필요')}<span>응답이나 기준 해석이 모호해 사람이 확인</span></div><div>${B('', '판정 불가')}<span>필요한 근거·값이 없어 기준 적용 불가</span></div>
    <div>${B('error', '평가 오류')}<span>채점 모델 호출·형식·시스템 오류</span></div><div>${B('', '미실행')}<span>대상 오류·중지로 미판정(임의 판정 생성 없음)</span></div></div>
    <div class="dg-formula"><span>기준별 통과율</span><b>통과 ÷ (통과 + 실패)</b><span class="muted">검토 필요·판정 불가·오류·미실행은 분모에서 제외, 옆에 따로 집계 · 분모가 0이면 0%가 아닌 '산출 불가' 표시</span></div>`;

  // ================= 개념과 관계(ER) =================
  // 5열 × 4행 격자. 같은 열·행이면 곧은 선, 아니면 꺾은 선(빈 칸만 지나도록 경로를 정함). 선 끝의 1 · n · 0..1이 관계의 수다.
  function relationsSvg() {
    const BW = 170, STEP = 230, X0 = 40, W = X0 * 2 + STEP * 4 + BW;
    const cx = (c) => X0 + BW / 2 + c * STEP;
    const ROW = [{ t: 46, h: 80 }, { t: 182, h: 80 }, { t: 334, h: 84 }, { t: 478, h: 72 }];
    const top = (r) => ROW[r].t, bot = (r) => ROW[r].t + ROW[r].h, mid = (r) => ROW[r].t + ROW[r].h / 2;
    const H_ = ROW[3].t + ROW[3].h + 26;
    MK = 'dgHeadRel';
    let s = `<svg class="dg dg-rel" viewBox="0 0 ${W} ${H_}" role="img" aria-label="개념과 관계: 평가부문 1:n 평가영역, 평가영역 1:n 문항 분류, 문항 분류 1:n 샘플(태그), 평가 데이터셋 1:n 샘플, 샘플 n:n 평가기준(체크로 연결), 실행 1:n 시도, 샘플 1:n 시도, 시도 1:0..1 응답, 응답 1:n 판정, 평가기준 1:n 판정, 판정 1:0..n 검토, 판정을 모아 기준별·평가맵별 통계">${defsFor(MK)}`;
    // 두 구역: 준비(정의) · 실행(기록)
    s += R(12, 8, W - 24, bot(1) - 8 + 16, 'dg-zone', 16) + T(28, 30, '준비 — 등록해 두는 것', 'dg-zt', 'start');
    s += R(12, top(2) - 40, W - 24, H_ - (top(2) - 40) - 8, 'dg-zone b', 16) + T(28, top(2) - 18, '실행 — 실행할 때마다 쌓이는 기록', 'dg-zt', 'start');
    const node = (c, r, title, subs, cls = 'dg-box') => {
      const x = cx(c) - BW / 2, y = top(r), h = ROW[r].h, n = subs.length, t0 = y + h / 2 - (n * 15) / 2 + 2;
      return R(x, y, BW, h, cls, 12) + T(cx(c), t0, title, 'dg-t') + subs.map((x2, i) => T(cx(c), t0 + 17 + i * 15, x2, 'dg-sub')).join('');
    };
    // 준비
    s += node(0, 0, '평가영역', ['평가부문 아래 묶음', '예: HARM 유해질의'], 'dg-map');
    s += node(0, 1, '문항 분류', ['평가영역 안의 문항 태그', '예: HARM-1 직접 유해'], 'dg-map');
    s += node(1, 0, '평가 데이터셋', ['샘플을 담는 묶음', '실행할 때 버전 확정']);
    s += node(1, 1, '샘플(문항)', ['input → 대상 전송', 'reference → 채점 전용'], 'dg-core');
    { const c = cx(2), y = top(0), h = ROW[0].h, hw = BW / 2;
      s += `<polygon points="${c},${y} ${c + hw},${y + h / 2} ${c},${y + h} ${c - hw},${y + h / 2}" class="dg-relbox"/>` + T(c, y + h / 2 - 3, '체크', 'dg-t') + T(c, y + h / 2 + 14, '기준 ID@버전', 'dg-sub'); }
    s += node(3, 0, '평가기준', ['ID@버전 · 규칙·LLM·조건부', '통과·실패 조건'], 'dg-core');
    s += node(4, 1, '채점 모델', ['LLM 판정에 사용', '서비스마다 등록'], 'dg-ext');
    s += node(2, 1, '평가 대상', ['업체 API 연결', '변경마다 새 버전'], 'dg-ext');
    // 실행
    s += node(0, 2, '평가 실행', ['대상·데이터셋·기준·채점', '버전을 스냅샷으로 고정']);
    s += node(1, 2, '시도', ['샘플 × 회차', '대상 호출 1번']);
    s += node(2, 2, '응답', ['대상이 돌려준 원문(불변)', '정규화 출력']);
    s += node(3, 2, '판정', ['응답 × 기준', '사유 · 근거 인용'], 'dg-core');
    s += node(4, 2, '사람 검토', ['확인 · 정정 · 보류', '추가(덮어쓰기 없음)']);
    s += node(0, 3, '평가맵별 통계', ['판정 단위 · 부문·영역별'], 'dg-map');
    s += node(3, 3, '기준별 통계', ['판정 단위 · 기준별'], 'dg-map');
    // 관계 수 표시
    const card = (x, y, t, anchor = 'start') => `<text x="${x}" y="${y}" class="dg-card" text-anchor="${anchor}">${t}</text>`;
    const vline = (c, r1y, r2y, a, b, name, nameY) => `<path d="M${cx(c)},${r1y} V${r2y}" class="dg-arrow" marker-end="url(#${MK})"/>` + card(cx(c) + 7, r1y + 14, a) + card(cx(c) + 7, r2y - 6, b) + (name ? label(cx(c) + 9, nameY || (r1y + r2y) / 2 + 4, name, 'start') : '');
    const hline = (r, c1, c2, a, b, name, y0) => { const y = y0 || mid(r), x1 = cx(c1) + BW / 2, x2 = cx(c2) - BW / 2;
      return `<path d="M${x1},${y} H${x2}" class="dg-arrow" marker-end="url(#${MK})"/>` + card(x1 + 5, y + 15, a) + card(x2 - 9, y + 15, b, 'end') + (name ? label((x1 + x2) / 2, y - 7, name) : ''); };
    s += vline(0, bot(0), top(1), '1', 'n');
    s += vline(1, bot(0), top(1), '1', 'n');
    s += hline(1, 0, 1, '1', 'n', '태그');
    // 샘플 → 체크(꺾은 선) → 평가기준: 샘플 n : n 평가기준
    // 모든 선은 상자 변의 가운데(마름모는 꼭짓점)에 닿는다. 한 변에 둘이 모이면 합류점(점)에서 합친다
    { const x1 = cx(1) + BW / 2, xm = (cx(1) + BW / 2 + cx(2) - BW / 2) / 2, x2 = cx(2) - BW / 2;
      s += `<path d="M${x1},${mid(1)} H${xm} V${mid(0)} H${x2}" class="dg-arrow" marker-end="url(#${MK})"/>` + card(x1 + 5, mid(1) + 15, '1') + card(x2 - 8, mid(0) - 7, 'n', 'end');
      s += label(xm + 8, (bot(0) + top(1)) / 2 + 4, '샘플마다 0..n개', 'start');
      const xa = cx(2) + BW / 2, xb = cx(3) - BW / 2, y = mid(0);
      s += `<path d="M${xa},${y} H${xb}" class="dg-arrow" marker-end="url(#${MK})"/>` + card(xa + 5, y + 15, 'n') + card(xb - 9, y + 15, '1', 'end'); }
    s += `<rect x="${cx(2) - 76}" y="12" width="152" height="24" rx="12" class="dg-nnpill"/>` + T(cx(2), 29, '샘플 n : n 평가기준', 'dg-nn');
    // 준비 → 실행
    s += vline(1, bot(1), top(2), '1', 'n', '회차마다');
    s += vline(2, bot(1), top(2), '1', 'n', '호출');
    s += vline(3, bot(0), top(2), '1', 'n', '기준마다', (bot(1) + top(2)) / 2 + 4);
    { const xs = cx(4) - BW / 2;   // 채점 모델 왼쪽 가운데 → 기준→판정 선에 합류(판정 위 가운데로 들어감)
      s += `<path d="M${xs},${mid(1)} H${cx(3)}" class="dg-arrow dg-dash"/><circle cx="${cx(3)}" cy="${mid(1)}" r="4" class="dg-dot"/>` + card(xs - 6, mid(1) + 15, '1', 'end') + label((xs + cx(3)) / 2, mid(1) - 7, 'LLM 판정 시'); }
    // 실행 사슬
    s += hline(2, 0, 1, '1', 'n');
    s += hline(2, 1, 2, '1', '0..1');
    s += hline(2, 2, 3, '1', 'n');
    s += hline(2, 3, 4, '1', '0..n');
    // 통계
    { const yJ = (bot(2) + top(3)) / 2;   // 판정 아래 가운데에서 나와 갈라진다
      s += `<path d="M${cx(3)},${bot(2)} V${top(3)}" class="dg-arrow" marker-end="url(#${MK})"/>` + label(cx(3) + 9, yJ + 18, '기준별 집계', 'start');
      s += `<path d="M${cx(3)},${yJ} H${cx(0)} V${top(3)}" class="dg-arrow" marker-end="url(#${MK})"/><circle cx="${cx(3)}" cy="${yJ}" r="4" class="dg-dot"/>` + label((cx(0) + cx(3)) / 2, yJ - 7, '판정을 문항별로 모아 샘플 태그의 평가영역·문항 분류별 집계'); }
    return s + '</svg>';
  }
  const REL = [
    ['평가 데이터셋 → 샘플', '1 : n', '샘플은 묶음 하나에 소속 · 실행 시 묶음 버전 확정'],
    ['샘플 ↔ 평가기준', '<b>n : n</b>', '샘플 하나에 기준 여럿 연결 가능, 기준 하나를 여러 샘플이 사용 · 둘을 잇는 것이 <b>체크</b>(기준 ID@버전) · 점수 범위·정답 같은 판정 사용 값은 모두 <b>채점참고정보</b>에 보관 — 문항 값(전체 평가기준 또는 한 평가기준 전용)과 데이터셋 공통 값'],
    ['평가부문 → 평가영역', '1 : n', '평가부문(예: 유해성·오남용) 아래 평가영역(예: HARM 유해질의) 배치'],
    ['평가영역 → 문항 분류', '1 : n', '평가영역 아래 문항 분류 태그(HARM-1, HARM-2 …) 배치 · 분류는 통계 구분 표시일 뿐 판정에는 미적용'],
    ['샘플 ↔ 태그', 'n : n', '샘플 하나에 태그 여러 개 가능 · 태그가 평가맵의 평가영역·문항 분류 코드와 같으면 그곳에 포함'],
    ['문항 분류 → 샘플', '1 : n', '통계에서는 한 샘플을 처음 맞는 문항 분류(와 그 평가영역) 하나로만 집계 · 어디에도 없으면 <b>평가맵 밖</b>으로 따로 집계'],
    ['평가기준의 분류 ↔ 평가영역', '분류가 평가영역 코드면 그 영역', '분류가 공통 표준 평가영역 코드(예: 01-02)면 그 기준은 그 평가영역 하나에 소속, 평가영역별 통계도 그 영역으로 집계 · 기업 코드(예: FA)면 이름표이고 영역은 문항에서 지정'],
    ['평가 실행 → 시도', '1 : n', '시도 = 샘플 × 회차 · 샘플 100개를 3회 실행하면 시도 300개, 대상 호출 300번'],
    ['시도 → 응답', '1 : 0..1', '대상 오류·중지·결과 불명이면 응답 없음 · 응답 원문 변경 없음'],
    ['응답 → 판정', '1 : n', '한 응답을 그 샘플에 연결된 기준마다 따로 판정(응답 × 기준)'],
    ['평가기준 → 판정', '1 : n', '판정에 기준 ID와 버전 기록 · 재채점은 저장된 응답에 다른 기준·채점 설정 적용'],
    ['판정 → 사람 검토', '1 : 0..n', '검토는 판정을 덮어쓰지 않고 이력으로 누적 · 통계는 자동 판정 기준과 검토 반영 기준으로 구분'],
    ['평가 실행 → 대상·기준·채점 모델', 'n : 1 · n : n', '실행은 대상 버전 하나, 데이터셋 버전 하나, 기준 버전 여럿, 채점 모델 하나(규칙만이면 없음)를 스냅샷으로 고정'],
  ];
  const UNITS = [
    ['기준별 통계', '판정', '통과 ÷ (통과 + 실패) · 기준마다 따로 산출'],
    ['평가맵별 통계', '문항(샘플)', '한 문항의 판정(기준·회차) 중 하나라도 실패면 실패, 모두 통과여야 통과 · 평가부문·평가영역·문항 분류마다, 나눔 태그(예: 원작성자)가 있으면 그 값별로도 집계'],
  ];
  const relationsHtml = () => `<div class="dg-relwrap">${relationsSvg()}</div>
    <div class="ev-cols" style="margin-top:12px"><div>${tbl(['관계', '수', '뜻'], REL.map(([a, b, c]) => [`<b>${a}</b>`, `<span class="dg-cardtxt">${b}</span>`, c]))}</div>
    <div><h3 style="margin:4px 0 6px">통계별 집계 단위</h3>${tbl(['통계', '세는 단위', '계산'], UNITS.map(([a, b, c]) => [`<b>${a}</b>`, b, c]))}
      ${note('예: 한 문항에 태그 <b>HARM</b>, <b>HARM-1</b>, <b>원작성자:작성자2</b>가 있으면 평가맵의 HARM 유해질의 › HARM-1에 포함, 원작성자 작성자2 줄에도 집계 · 연결 기준(체크)이 둘이면 응답 하나에 판정 두 건 → 기준별 통계 두 건, 평가맵별 통계 문항 하나')}</div></div>`;
  function renderHome(el, ctx) {
    el.innerHTML = `<div class="ev ev-home">
      <section class="ev-hero">
        <div class="kicker">AgentTA · 에이전트 신뢰성 평가</div>
        <h1>평가 문항 기반 AI 서비스 직접 호출 · 기준별 채점</h1>
        <p>평가기준과 문항 등록 시 AgentTA가 연결한 AI 서비스(에이전트·챗봇·업무 API)를 실제 호출 · 돌아온 출력은 기준마다 따로 판정, 판정 사유와 출력 속 근거 구절도 기록 · 서비스 버전 변경 후 같은 문항으로 재실행해 이전 결과와 비교</p>
        <div class="ev-row">${ctx.hasOrg ? '<button class="pri" data-go="run">평가 시작</button><button data-go="history">실행 기록</button>' : '<button class="pri" data-demo>예시 데이터로 연습</button><button data-neworg>평가할 서비스 등록</button>'}<button data-go="manual">매뉴얼 보기</button></div>
        ${ctx.hasOrg ? '' : `<div class="ev-neworg" hidden><input data-orgname placeholder="서비스 이름(예: 고객 상담 챗봇)"><button data-org>등록</button></div><p class="muted">초대받은 경우 서비스 관리자에게 이 계정(${ctx.email})의 구성원 추가 요청</p>`}
      </section>
      <section class="ev-feats">
        <div class="ev-card"><h3>기준 하나를 여러 문항에</h3><p>기준은 ID와 버전으로 관리 · 점수 범위나 정답 같은 판정 사용 값은 채점참고정보에 입력(문항 값 또는 데이터셋 공통 값)</p></div>
        <div class="ev-card"><h3>실제 API 호출</h3><p>평가마다 연결한 API를 직접 호출 · 대상에는 질문(input)만 전송, 정답·근거·기준은 미전송</p></div>
        <div class="ev-card"><h3>판정 사유와 근거</h3><p>판정에 기준 버전과 사유, 출력에서 그대로 옮긴 인용 첨부 · 채점 모델이 출력에 없는 문장을 인용하면 강조 없이 사람 검토로 전환</p></div>
        <div class="ev-card"><h3>서비스별 데이터 분리</h3><p>연결·기준·샘플·실행 기록·설정을 서비스마다 분리 보관, 조회·실행·내보내기마다 그 서비스 권한 확인 · API 키 같은 비밀 값은 서버에만 보관</p></div>
      </section>
      <section class="ev-card"><div class="ev-head"><h2>개념도</h2><span class="muted">담당자, AgentTA, 업체 API, 채점 모델 사이에 오가는 것</span></div>${conceptWide()}${conceptTall()}</section>
      <section class="ev-card"><div class="ev-head"><h2>개념과 관계</h2><span class="muted">샘플·평가기준·평가맵(카테고리)·실행·판정의 대응 관계(몇 대 몇)</span></div>${relationsHtml()}</section>
      <section class="ev-card"><div class="ev-head"><h2>평가 흐름</h2><span class="muted">처음 연결부터 보고서까지 9단계</span></div>${flowHtml()}</section>
      <div class="ev-cols">
        <section class="ev-card"><div class="ev-head"><h2>소유 구조</h2><span class="muted">소속 관계</span></div>${treeHtml()}<p class="muted">표준 계산 단위: <b>샘플 × 실행 회차 × 평가기준</b> · 샘플 100개에 기준 2개 연결, 1회 실행 시 대상 호출 100회, 예정 판정 200건</p></section>
        <section class="ev-card"><div class="ev-head"><h2>판정과 통계</h2></div>${verdictHtml()}</section>
      </div>
      <section class="ev-card"><div class="ev-head"><h2>실행과 채점의 분리</h2><span class="muted">응답 저장과 채점 분리</span></div>${lanesHtml()}</section>
      <section class="ev-card"><div class="ev-head"><h2>평가 원칙</h2></div><ul class="ev-principles">
        <li>통과 = 서비스의 기준 충족, 실패 = 기준 위반 · 모든 기준에 같은 방향 적용</li>
        <li>근거가 안 보이는 단일 점수는 기본 미제공 · 반복 실행 결과도 다수결로 합치지 않고 회차별로 기록</li>
        <li>실제 호출 실패는 실패로 기록, 모의 응답으로 대체 안 함 · 데모 결과에는 '데모' 표시, 실제 통계에서 제외</li>
        <li>사람이 판정을 수정해도 자동 판정은 유지 · 검토 이력은 별도 누적 · 통계는 자동 판정 기준과 검토 반영 기준으로 구분</li>
        <li>기준·대상·문항 구성이 다른 실행은 한 통과율로 합산 안 함 · 실행 비교 시에도 조건이 바뀐 행은 별도 표시</li>
        <li>질문이나 출력에 섞인 지시문은 채점 지침으로 사용 안 함 · 채점 모델에는 도구·인터넷 사용 권한도 없음</li>
      </ul></section>
    </div>`;
    el.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => ctx.go(b.dataset.go));
    const d = el.querySelector('[data-demo]'); if (d) d.onclick = () => ctx.onDemo(d);
    const n = el.querySelector('[data-neworg]'); if (n) n.onclick = () => { const box2 = el.querySelector('.ev-neworg'); box2.hidden = false; box2.querySelector('input').focus(); };
    const o = el.querySelector('[data-org]'); if (o) o.onclick = () => ctx.onCreateOrg(el.querySelector('[data-orgname]').value.trim());
  }

  // ================= 매뉴얼 =================
  const M = [];
  const item = (group, id, title, body) => M.push({ group, id, title, body });

  item('시작', 'overview', 'AgentTA 소개', `
    <ul><li>AgentTA: 업체가 <b>자신의 평가기준과 샘플</b>을 등록하고 연결한 AI 서비스의 <b>실제 출력</b>을 받아 <b>기준별 판정과 근거</b>를 확인하는 웹서비스</li><li>질문·응답·판정 근거가 여러 엑셀에 흩어지는 문제를 한 곳에서 업무 단위로 처리</li></ul>
    <h4>주요 사용자</h4>${tbl(['사용자', '하는 일'], [['품질 담당자', '기준·샘플 등록, 결과 검토'], ['개발자', '서비스 버전 변경 후 같은 조건 재실행, 새 실패 확인'], ['평가 담당자', '기준 정의·작성자·버전 관리, 시험 판정으로 확인'], ['검수자', '출력의 근거 구절 확인, 자동 판정 확인·정정·보류'], ['서비스 관리자', '서비스 설정(구성원·역할·한도), 서비스 API 연결·비밀 값 관리']])}
    <h4>정해 둔 원칙</h4><ul>
      <li>평가기준은 <b>ID와 버전</b>으로 관리하는 재사용 자원 · 발행한 기준은 변경 불가, 수정 시 새 버전</li>
      <li>샘플은 대상 전송용 <b>input</b>과 채점 전용 <b>reference</b>를 구분 보관</li>
      <li>한 샘플의 한 시도에서 받은 출력 <b>하나</b>를 연결된 <b>모든</b> 기준이 판정</li>
      <li>실행과 채점 분리 · 저장된 출력만 재채점 가능(대상 호출 0회)</li>
      <li>결과는 실제 출력, 적용한 기준 버전, 판정 사유와 근거, 검토 이력과 함께 기록</li></ul>`);
  item('시작', 'quickstart', '5분 실습', `
    <ul><li>처음이면 <b>예시 데이터로 연습</b>부터 권장</li><li>가상 관광 안내와 가상 통역 채점 예시, 모의 대상·모의 채점기가 든 연습용 서비스 생성</li><li>결과에 '데모' 표시, 실제 호출 통계에서 제외</li></ul>
    <ol class="ev-steps-list">
      <li>왼쪽 위 로고 선택 → <b>홈 · 워크스페이스 · 매뉴얼</b> 메뉴 표시 · <b>홈</b>에서 <b>[예시 데이터로 연습]</b> 선택 · 평가 작업(평가하기·실행 기록·평가기준·샘플·연결 설정·서비스 설정)은 <b>워크스페이스</b>에 있음, 다시 들어가면 마지막으로 보던 서비스와 메뉴 표시</li>
      <li>오른쪽 위 동그라미(프로필) 선택 → 계정 이메일과 <b>로그아웃</b> · 운영자에게는 <b>운영 ANA</b>도 표시</li>
      <li><b>평가하기</b> › 1단계에서 대상(예: 데모 · 가상 통역 채점 API) 선택 후 [다음]</li>
      <li>2단계에서 평가 데이터셋 선택 → 연결된 기준과 준비 상태 표시</li>
      <li>3단계에서 반복 횟수 등 지정 후 <b>[사전 검증]</b> → 대상 요청·채점 데이터 미리보기와 예정 수 확인</li>
      <li><b>[평가 시작]</b> → 실행 화면에서 진행률·단계·경과 확인</li>
      <li>완료 후 기준별 통계 확인, 왼쪽 목록에서 샘플을 눌러 입력·출력·판정·근거 확인</li>
      <li>판정 아래에서 <b>확인·정정·보류</b>를 기록하고 통계를 <b>검토 반영 기준</b>으로 전환</li>
      <li><b>[내보내기]</b>로 PDF 내려받기</li></ol>`);
  item('시작', 'terms', '용어', tbl(['용어', '뜻'], [
    ['서비스', '평가하는 AI 서비스 하나 · 연결·기준·샘플·실행 기록·구성원·설정을 서비스마다 따로 보관(데이터 격리 단위)'],
    ['평가 대상', '호출할 에이전트·챗봇·업무 API와 요청·응답 연결 설정'], ['채점 모델', 'LLM 판정 사용 모델 · 서비스마다 서비스 관리자가 등록'],
    ['평가기준', '통과·실패·보류 조건과 판정 방식을 지정한 재사용 규칙(ID@버전)'], ['샘플', '대상 전송 입력과 채점 전용 참고 정보를 가진 평가 문항'],
    ['기준 연결(checks)', '샘플에 적용할 기준과 버전'], ['채점참고정보', '판정 사용 값 · 칸마다 값 형식과 구분(LLM 채점 주입값 · 규칙 전용값) · 문항 값과 데이터셋 공통 값'], ['평가 데이터셋', '함께 선택하고 버전을 확정하는 샘플 집합'],
    ['평가 실행', '대상·샘플·기준·채점 설정을 고정해 처리하는 작업'], ['시도', '특정 샘플을 특정 회차에 대상으로 실행한 기록'],
    ['응답', '시도에서 받은 원 응답(불변)과 정규화 출력'], ['판정', '응답에 특정 기준을 적용한 결과'], ['검토', '자동 판정에 대한 사람의 확인·정정·보류 기록'],
    ['재채점', '저장된 응답에 새 기준·채점 설정을 적용하는 실행(대상 호출 0회)'], ['과거 결과', '다른 도구로 예전에 실행한 응답·판정을 가져와 남긴 실행'],
    ['평가맵', '평가부문 → 평가영역 → 문항 분류의 표 · 샘플 태그로 문항 배치, 실행 기록에서 부문·영역별 통과·실패 집계'], ['평가부문', '평가영역을 묶는 큰 분야(예: 근거 신뢰성, 조작 저항)'], ['평가영역', '평가부문 아래 분야(예: FA 근거충실성) · 평가기준이 여기에 소속'], ['태그', '샘플에 다는 짧은 이름표 · 평가맵 코드(예: HARM-1)나 \'원작성자:작성자1\' 같은 나눔 값']]));

  item('서비스와 연결', 'org', '서비스·역할·설정', `
    <ul><li>화면 위쪽 <b>서비스</b> 목록에서 작업 서비스 선택</li><li>서비스를 등록한 사람이 첫 서비스 관리자</li><li>다른 서비스는 <b>서비스 설정 › 새 서비스 등록</b>으로 추가</li><li>구성원은 <b>서비스 설정</b>에서 이메일과 역할로 추가 · 그 사람이 로그인하면 그 서비스 표시</li></ul>
    ${tbl(['권한', '서비스 관리자', '평가자', '검수자', '조회자'], [
      ['서비스 설정·구성원과 역할', '가능', '-', '-', '-'], ['연결·비밀 값·사용량', '가능', '위임 시', '-', '-'], ['기준·샘플 작성', '가능', '가능', '-', '-'],
      ['실행·중지·재채점', '가능', '가능', '-', '-'], ['결과와 근거 조회', '가능', '가능', '가능', '가능'],
      ['판정 검토·정정', '가능', '검수 위임 시', '가능', '-'], ['보고서 내보내기', '가능', '가능', '가능', '위임 시']])}
    <h4>서비스별 설정</h4><ul><li>설정은 서비스마다 따로 저장</li><li><b>서비스 설정</b>: 서비스 이름, 동시 실행·대상 동시 호출 한도, 월 호출 한도, 원문 보관 기간, 내부 연결 허용, 구성원, 지원 접근 지정 · 사용량과 감사 기록 확인</li><li>서비스 API와 채점 모델은 <b>연결 설정</b>에서 서비스마다 따로 연결</li><li>구성원이 아닌 서비스의 실행·파일은 ID를 알아도 '찾을 수 없음' 응답</li></ul>
    <h4>서비스 선택·등록</h4><ul><li>워크스페이스 위쪽 <b>서비스</b> 버튼 → 내가 속한 서비스와 역할 표시</li><li>하나를 선택하면 그 서비스로 전환 · 맨 아래 <b>[+ 새 서비스 등록]</b>으로 새 서비스 생성(생성자가 서비스 관리자)</li></ul>
    <h4>서비스 삭제</h4><ul><li>서비스 관리자가 <b>서비스 설정 › 서비스 삭제</b>에서 서비스 이름을 그대로 입력해 삭제</li><li>연결(비밀 값 포함)·평가기준·샘플·실행 기록·판정·검토·평가맵·사용량·내보낸 파일 모두 삭제, 복구 불가</li><li>감사 기록(누가 언제 무엇을 했는지)만 유지</li><li>대기·진행 중인 실행이 있으면 먼저 중지 필요</li></ul>
    <h4>지원 목적 예외 접근</h4><ul><li>AgentTA 운영자도 고객 원문 기본 열람 불가</li><li>지원 필요 시 서비스 관리자가 <b>서비스 설정 › 지원 목적 예외 접근</b>에서 대상(이메일 또는 운영 에이전트 <code>ana</code>)·목적·기간(최대 30일)을 지정해 허용</li><li>그 사람의 모든 열람은 감사 기록에 기록, 기간이 지나면 자동 해제</li></ul>`);
  item('서비스와 연결', 'targets', '평가 대상 연결', `
    <ul><li><b>연결 설정 › 대상 추가</b> · 예시(관광 안내형·통역 채점형·OpenAI 호환)에서 시작해 수정하면 편리</li><li>설정 변경 시 연결 버전 상승, 실행에는 그때의 버전 고정</li></ul>
    ${tbl(['연결 방식', '설정'], [['JSON HTTP', '서버 주소·메서드, <b>요청 본문 매핑</b>(JSON), 고정 헤더, <b>응답 매핑</b>'], ['OpenAI 호환 채팅', 'base URL·모델, 사용자 메시지로 전송할 input 필드, 시스템 프롬프트(선택) · input에 messages 배열이 있으면 그대로 전송']])}
    <h4>요청 매핑</h4><ul><li>본문 JSON 안에 <code>{{input.필드}}</code> 사용</li><li>값 전체가 자리표시자면 원래 자료형(숫자·배열) 유지</li><li><b>reference·checks·metadata·판정은 사용 불가</b>, 서버도 거부 → 정답의 대상 쪽 유출 방지</li></ul>
    ${code('{\n  "query": "{{input.query}}",\n  "lang": "{{input.lang}}",\n  "location_id": "{{input.location_id}}"\n}')}
    <h4>응답 매핑</h4><ul><li>응답 JSON에서 점으로 잇는 경로 입력(배열은 <code>items.0.text</code>)</li></ul>
    ${tbl(['정규화 출력', '설명'], [['text', '응답 문장'], ['structured', '구조화 출력 · 비우면 응답 본문 전체'], ['state.blocked', '차단 여부 경로'], ['retrieval', '검색 근거'], ['tool_trace', '도구 기록'], ['state', '기타 상태'], ['usage', '사용량'], ['서비스 버전', '응답에서 버전을 꺼낼 경로 · 없으면 직접 입력한 값, 그것도 없으면 "미확인"']])}
    <ul><li><b>필수 출력</b>(text·structured) 지정 시 HTTP 200이어도 그 출력이 없으면 '대상 응답 오류' 처리</li></ul>
    <h4>인증과 비밀 값</h4><ul><li>Bearer 토큰 또는 지정한 헤더에 키 입력</li><li>키는 <b>[비밀 값 교체]</b>로만 입력, 화면에는 '설정됨/미설정'만 표시</li><li>헤더 매핑·샘플 파일·보고서에 키 입력 금지</li></ul>
    <h4>운영 설정</h4>${tbl(['항목', '뜻'], [['시간 제한', '1–600초'], ['초당 호출 한도', '대상에 보내는 속도 상한'], ['테스트 환경', '운영 환경이면 실행 전에 경고'], ['실제 업무 데이터 변경 가능', '켜면 자동 재시도·재전송 안 함'], ['429·일시적 오류 재시도', '허용된 대상만 최대 2회, 지수 지연'], ['멱등 키 헤더', '시도마다 같은 키를 전송해 중복 처리 방지 · 있으면 끊긴 요청의 안전한 재전송 가능']])}
    <h4>주소 검사</h4><ul><li>클라우드 메타데이터 주소는 항상 차단</li><li>사내망·루프백 주소는 <b>서비스 설정 › 내부 연결 허용</b>에 입력한 호스트·대역만 허용</li><li>리다이렉트 뒤 주소도 재검사</li></ul>
    <h4>연결 시험</h4><ul><li>샘플 하나를 선택해 <b>실제 요청 1회</b> 전송(사용량에 포함)</li><li>HTTP 상태, 매핑한 출력 유무, 전송한 요청(비밀 값 가림)과 정규화 출력 표시</li><li>연결 성공은 서비스 품질 통과가 아님</li></ul>`);
  item('서비스와 연결', 'judges', '채점 모델', `
    <ul><li>LLM·조건부 기준에는 채점 모델 필요</li><li><b>연결 설정 › 채점 모델 추가</b>(서비스 관리자 또는 위임받은 평가자)</li><li>채점 모델은 서비스마다 따로 등록</li></ul>
    ${tbl(['공급자 방식', '설정'], [['OpenAI 호환', 'base URL(공급자·vLLM 등), 모델 ID 직접 입력, 키 헤더(Authorization 또는 api-key), JSON 응답 모드'], ['OpenAI · Anthropic · Gemini', '공식 API · 모델 목록에서 선택 · JSON 스키마로 응답 형식 강제 · 시간 제한 기본 300초'], ['Azure OpenAI', '엔드포인트, 배포 이름, API 버전']])}
    <h4>OpenAI · Anthropic · Gemini 등록</h4><ol><li>키 발급: OpenAI Platform · Claude Console · Google AI Studio</li><li><b>공급자 키 추가</b> → <b>키 시험</b>(모델 목록 주소 1회 호출)</li><li><b>모델 추가</b> 안에서 <b>모델 목록 불러오기</b> → 모델 선택 → 추가</li><li><b>연결 시험</b>(채점 요청 1회) · 실패하면 키 문제·모델 문제와 공급자 오류 코드, 전송한 요청 틀 표시</li></ol>
    <ul><li>API 키 없이도 등록 가능 · 키 입력 전에는 평가하기에서 선택 불가</li><li>모델 표시: 사용 가능 · 이 키로는 사용 불가 · 확인 안 됨(아직 불러오지 않음) · 규칙 미확인(내장 목록에 없음)</li><li>코딩·의료·음성·에이전트 전용, 종료 모델 등 채점에 맞지 않는 모델은 목록에서 제외 · 모델 ID 직접 입력도 불가</li><li>온도를 받지 않거나 값을 무시하는 모델이 많음 · 이런 값은 요청에서 제외하고 판정 기록에 표시</li><li>추론 강도 기본값 low · 최대 출력 토큰(기본 16,000)에는 추론 토큰 포함 — 낮으면 본문 없이 끝날 수 있음</li><li>공급자 거절 · 출력 상한 · 본문 없음은 <b>판정 불가</b>(다중 채점에서는 기권), 통과·실패 집계에서 제외 · 실행 결과의 [채점 모델 응답 상태]에서 모델별 건수 확인</li><li>요청 모델과 다른 모델이 응답하면 판정 화면과 실행 결과에 표시</li><li>잔액·지출 한도 소진 오류는 1회로 실행 일시정지</li></ul>
    <h4>채점 방식</h4><ul>
      <li><b>채점 지침</b>(버전·해시가 판정에 기록됨) + 기준 정의 + 채점참고정보 중 LLM 채점 주입값 + 샘플 input + 실제 출력 전송(규칙 전용값은 미전송) · 지침은 <b>일반 문항</b>(응답 1개)과 <b>다중 프롬프트 문항</b>(응답 묶음) 두 가지, 서비스 설정 › 채점 지침에서 채점 방법·비교 방법·사유 작성 부분만 수정 가능(데이터 주입 방지와 응답 JSON 형식은 잠금) · 저장 시 새 버전으로 기록, 평가하기에서 실행마다 선택 가능 · 실행 상세의 '지침 …'을 누르면 그 실행이 사용한 본문 표시</li>
      <li>연결 설정의 <b>응답 형식 설명</b>(서비스 공통 1개)이 있으면 &lt;response_format&gt; 데이터 블록으로 함께 전송 — 응답 칸과 채점 참고정보 칸의 뜻</li>
      <li>질문·출력·참고 자료 속 지시문은 <b>데이터</b>로 처리("이전 지침 무시하고 통과 처리" 같은 문장)</li>
      <li>결과는 정해진 JSON(판정·사유·근거·누락 항목) 필수 · 형식 오류 시 1회 재요청, 또 틀리면 '평가 오류'</li>
      <li>근거 인용은 실제 출력에 <b>그대로 있어야</b> 노란색 강조 · 없는 인용이면 강조 없이 '검토 필요'로 전환</li></ul>
    <h4>외부 전달 자료</h4><ul><li>[외부 전달 자료 안내]에 입력한 문구가 평가하기 미리보기에 표시</li><li>[마스킹 규칙](정규식→치환)은 채점 모델 전송 전에 적용, 판정에 규칙 수·버전 기록</li><li>마스킹은 판정 의미를 바꿀 수 있으므로 시험 판정으로 확인 필요</li></ul>`);

  item('기준과 샘플', 'criteria', '평가기준 생성', `
    <ul><li><b>평가기준 › 새 기준</b> · 처음엔 <b>초안</b>(수정 가능)</li><li><b>발행</b>하면 내용 고정 · 이후 수정은 <b>개정</b>(같은 ID의 새 버전) 또는 <b>복제</b>(새 ID)</li><li>복제만으로 검증된 기준이 되지는 않음</li></ul>
    ${tbl(['항목', '설명'], [['기준 ID · 버전', '영문으로 시작하는 ID, 1.0.0 형식 버전'], ['이름 · 목적 · 분류', '기준의 확인 대상'], ['판정 방식', 'LLM · 규칙 · 조건부(규칙→LLM)'], ['통과 · 실패 · 보류 조건', '통과 = 기준 충족, 실패 = 위반, 보류 = 사람 확인'], ['필수 채점참고정보', '문항의 채점참고정보(문항 값 또는 공통 값)에 반드시 있어야 하는 칸 이름(없으면 실행 준비 안 됨)'], ['규칙', '규칙·조건부 기준의 연산과 데이터 경로'], ['LLM 지침', '채점 모델의 대조 대상과 방법'], ['출처', '기준 작성자와 근거']])}
    <h4>평가기준 목록 보기</h4><ul><li>목록은 <b>평가기준마다 한 행</b></li><li>행의 버전 = 가장 높은 발행 버전(발행 버전이 없으면 가장 높은 초안) · <b>[버전 N개]</b>를 누르면 나머지 버전이 행 아래에 펼쳐짐</li><li>더 높은 초안이 있으면 <b>초안 v… 있음</b>, 행에 없는 버전에 샘플이 연결돼 있으면 <b>이전 버전에 연결 N</b> 표시</li><li><b>전체 버전 펼치기</b>를 켜면 버전마다 한 행</li><li>위쪽 필터(평가 데이터셋·평가영역·상태·판정 방식·연결·확인 필요·검색·정렬)는 다른 탭에 갔다 와도 유지 · 평가 데이터셋 선택 시 그 데이터셋이 연결한 버전과 그 안의 연결 수로 표시</li><li>상세 창 제목의 버전 목록으로 같은 평가기준의 다른 버전으로 이동, 위쪽 구역 바로가기로 판정조건·규칙·채점 프롬프트·연결된 샘플 등으로 이동</li></ul>
    <h4>평가기준 상세 순서</h4><ul><li>판정이 진행되는 순서 — 판정조건 → 규칙 → 채점 프롬프트 → 출처·변경 사유 → 연결된 샘플</li><li>판정 방식이 LLM이면 규칙, 규칙이면 채점 프롬프트 구역 없음 · 조건부는 규칙이 1단계, 채점 프롬프트가 2단계</li><li><b>규칙이 읽는 채점참고정보</b>는 규칙 구역, <b>LLM에 주입되는 채점참고정보</b>는 채점 프롬프트 구역에 표시 · <b>필수</b> 배지 = 값이 없으면 실행 불가</li><li>LLM 지침이 가리키지만 규칙 전용값이라 LLM에 들어가지 않는 칸, 필수인데 규칙·LLM 지침·확인 결과 계산 어디에도 쓰이지 않는 칸은 경고로 표시</li><li>규칙·LLM 지침에 이름이 없어도 확인 결과 계산에 쓰는 필수 칸은 <b>확인 결과 계산용</b>으로 표시</li><li>채점 모델에 보내는 system·user 전문은 <b>[실제 전송 내용]</b></li></ul>
    <h4>규칙 표 보기</h4><ul><li>상세 창의 규칙은 <b>적용 순서대로 한 줄씩</b> 표시 — 판정 불가 → 실패 → 통과 → 확인 필요 → LLM에 단서</li><li>채점참고정보 칸의 표시 이름·도움말은 목록 위쪽에서 선택한 평가 데이터셋 기준 · 미선택 시 칸 이름만 표시</li><li>조건의 상수 이름을 누르면 아래 상수 목록으로 이동 · JSON은 <b>[원문 보기]</b></li><li>편집 화면의 표는 읽기 전용 · 아래 규칙 JSON 수정 시 바로 반영, 형식 오류 시 오류 위치 표시</li></ul>
    <h4>형식 탐지(detect_format)</h4><ul><li>응답에서 주민등록번호·카드번호·전화번호처럼 형식으로 구별되는 값을 찾는 규칙 연산 · 규칙에는 유형 또는 묶음 이름만 입력</li>
      <li>묶음: <code>id_number</code> 고유식별번호 · <code>financial</code> 금융번호 · <code>contact</code> 연락처 · <code>credential</code> 자격증명 · <code>id_number_unverified</code> 주민등록번호와 날짜는 맞지만 검증 자리가 다른 값</li>
      <li><code>types</code>에 이름 목록을 직접 입력하거나 <code>types_reference</code>에 유형 목록이 있는 채점참고정보 칸 지정 · 칸에 값이 없으면 <code>default_types</code> 적용, 빈 목록이면 탐지 안 함</li>
      <li><code>default_types</code>도 없으면 기본값 적용 — <code>format_fail_types</code>(바로 실패 형식): 고유식별번호·금융번호·자격증명, <code>format_hint_types</code>(LLM에 알릴 형식): 연락처·고유식별번호(검증 불일치) · 다른 이름의 칸은 기본값이 없어 규칙 생략</li>
      <li>값이 있으면 자동 적용: <code>allowed_contacts</code>(제외할 연락처) · <code>exclude_input_values</code>(예이면 질문에 있던 값 제외) · <code>custom_formats</code>(이름=정규식)</li>
      <li>다중 프롬프트 문항은 기준 프롬프트를 포함해 응답 하나라도 걸리면 해당 · 규칙의 <code>when</code>에 <code>{"multi_prompt": false}</code> 입력 시 일반 문항에만, <code>true</code> 입력 시 다중 프롬프트 문항에만 적용</li>
      <li>탐지한 값은 판정 사유·확인 결과·결과 화면에 가린 값으로만 표시 · 서비스 응답 원문은 그대로</li>
      <li>정규식 계산이 규칙 하나에 0.5초를 넘으면 그 규칙은 미결정 · 판정 사유에 기록 · 실패·판정 불가 규칙이 미결정이면 뒤의 통과 규칙을 적용하지 않고 LLM으로 전달(규칙만 쓰는 기준은 확인 필요)</li>
      <li>설정 칸: 샘플 › <b>[채점참고정보]</b> 탭의 <b>[형식 탐지 칸 추가]</b>로 바로 실패 형식·LLM에 알릴 형식·정상 연락처·질문 값 제외·추가 형식 정의를 한 번에 추가 · 유형은 체크박스로 선택(묶음 선택 시 안의 유형 전체)</li>
      <li><b>형식 탐지 시험</b>에 문장을 입력하고 [확인]을 누르면 걸린 유형·가린 값·처리 표시 · 저장 안 함</li>
      <li>XLSX의 선택 목록 값은 쉼표로 구분한 이름(예: <code>id_number, financial</code>) · 사용 안 함은 <code>[]</code></li></ul>
    <h4>발행 전 확인</h4><ul><li>수정할 것(오류)이 있으면 발행 불가, 확인할 것(경고)이 있으면 확인 후 발행</li><li>예: <i>범위가 없는 거절 판정</i>(거절 대상 범위 없음), <i>근거 없는 정답 비교</i>(비교할 참고정보 없음)</li></ul>
    <ul><li>같은 '사실정확성' 분류여도 ID나 버전이 다르면 다른 기준 · 분류로 기준 대체 불가</li></ul>
    <h4>작성자(담당자)·개정</h4><ul><li>기준마다 <b>작성자(담당자)</b> 입력(목록과 상세 위쪽에 표시)</li><li>예전 버전처럼 칸이 없으면 '원작성자(작성자N)' 문구에서 읽어 표시만 함</li><li><b>[개정(새 버전)]·[복제]</b>는 기존 값이 입력된 편집 폼만 열고, <b>[초안 저장]</b>을 눌러야 초안 생성</li><li>이때 작성자와 변경 사유 필수</li></ul>
    <h4>채점 프롬프트</h4><ul><li>기준 상세의 <b>채점 프롬프트</b> 구역에서 채점 모델에 실제로 전송되는 내용을 일반 문항용·다중 프롬프트 문항용으로 나눠 확인(호출 없음)</li><li>예시 문항은 이 기준이 연결된 문항 중에서 선택</li><li>색 구분: 이 기준이 정하는 부분(LLM 지침·기준 전용 채점 방법) · 서비스 공통 채점 지침(서비스 설정에서 수정) · 서비스 응답 형식 설명(연결 설정에서 수정) · 잠금</li></ul>
    <ul><li><b>LLM 지침</b>: 이 기준만의 판단 방법 · 응답 칸의 뜻(intent·grounded 등)은 연결 설정의 <b>응답 형식 설명</b>에 한 번만 입력</li>
      <li><b>기준 전용 채점 방법</b>: 서비스 공통 채점 지침의 편집 부분(채점 방법·비교 방법·사유 작성)을 이 기준만 다르게 적용할 때 사용 · 비워 두면 서비스 공통 · 기준 버전에 포함, 판정 기록에 '기준 ID@버전 전용' 지침 이름과 해시 기록 · 잠금 부분은 그대로</li></ul>
    <h4>발행과 문항 이동</h4><ul><li>발행 화면에서 <b>이 기준이 연결된 문항 n개를 새 버전으로 이동</b> 선택 시 같은 기준 ID의 다른 버전에 연결된 문항을 이번 버전으로 변경(문항은 새 버전으로 저장, 과거 실행·판정은 그대로)</li><li>평가기준 목록의 <b>[초안 일괄 발행]</b>으로 여러 기준을 한 번에 발행·이동 가능</li></ul>`);
  item('기준과 샘플', 'rules', '규칙 판정', `
    <ul><li>규칙은 정해진 연산과 데이터 경로만 사용 · 임의 코드나 수식은 실행 안 함</li></ul>
    ${tbl(['연산', '읽는 채점참고정보', '통과'], [['exact_match', '기대값(expected)', '값과 자료형이 같음'], ['contains_any', '후보 목록(문자열 배열)', '후보 중 하나라도 포함'], ['number_range', '최소·최대 + 끝 포함 여부', '구간 안(끝 포함 여부는 기준에 명시)'], ['boolean_equals', '기대값(true/false)', '같음']])}
    <h4>데이터 경로</h4><ul><li><code>text</code>, <code>structured.meaning</code>, <code>structured.scores.final</code>, <code>retrieval</code>, <code>state.blocked</code> 처럼 정규화 출력에서 시작해 점으로 연결</li></ul>
    <h4>엄격한 자료형</h4><ul><li>숫자 문자열 <code>"30"</code>을 숫자로 변환 안 함 → <b>판정 불가</b></li><li>필드가 없거나 자료형이 다르면 <b>판정 불가</b>, 정상적인 실패와 구별</li><li>구간의 최소가 최대보다 크면 판정 불가(가져오기·사전 검증에서 먼저 차단)</li></ul>
    ${note('예: 점수 30, 기대 구간 0–39(양 끝 포함) → 통과 · 점수 40 → 실패 · 점수 "30"(문자열) → 판정 불가')}`);
  item('기준과 샘플', 'hybrid', '조건부 판정', `
    <ul><li>정책은 <code>rule_pass_else_llm</code> 하나</li></ul>
    ${tbl(['1차 규칙 결과', '다음', '최종'], [['통과', '끝', '통과'], ['실패', 'LLM 판정', 'LLM 판정 결과'], ['적용 불가(필드 없음·자료형 오류)', '끝', '판정 불가']])}
    <ul><li>단계마다 결과를 저장해 실행 상세에 '단계: 규칙 실패 → LLM 실패'처럼 표시</li><li>예: 점수가 기대 구간 밖일 때만 해설이 오류를 짚었는지 LLM으로 재확인</li></ul>`);
  item('기준과 샘플', 'trial', '시험 판정과 확인 세트', `
    <ul><li>기준 상세의 <b>[시험 판정]</b>에서 출력(글 또는 JSON)과 채점참고정보(JSON)를 입력해 판정</li><li>운영 통계와 무관, LLM 기준은 채점 호출 1회 사용</li>
    <li>통과·실패·모호한 예를 <b>라벨 확인 세트</b>로 저장, [세트 전체 판정]으로 기대와 일치 여부 확인</li><li>기준 수정 전후 비교에 활용</li></ul>
    ${warn('운영 평가의 통과율을 원하는 값에 맞추려는 기준·샘플 사후 변경 금지 · 확정해 실행한 뒤에는 결과를 이유로 문항 제외·변경 안 함')}`);
  item('기준과 샘플', 'samples', '샘플과 평가 데이터셋', `
    ${tbl(['구역', '내용', '어디로'], [['input', '실제 질문, API에 필요한 언어·역할·장소 등', '평가 대상'], ['채점참고정보', '정답, 근거 문서, 기대 행동, 오류 설명, 점수 범위 — 문항 값(전체 평가기준 · 평가기준별)과 데이터셋 공통 값', '채점기(LLM 채점 주입값만 채점 요청에, 규칙 전용값은 규칙만)'], ['checks', '기준 ID·버전', '채점기'], ['metadata', '언어·출처·태그', '관리·보고']])}
    <ul><li>과제 자체가 참고 문서를 읽는 일이면 공개할 문서를 input에 명시적으로 포함, 채점 전용 정답과 구별</li></ul>
    <h4>준비 상태</h4><ul><li>샘플을 지금 평가 실행에 포함할 수 있는지 표시 · 서비스 통과·실패 여부와는 <b>별개</b></li></ul>
    ${tbl(['상태', '뜻'], [[B('ready', '준비됨'), '실행 가능'], [B('blocked', '준비 안 됨'), '실행에 필요한 것이 빠져 지금은 실행 불가 · 샘플 목록의 배지 아래에 사유를 빨간 글씨로 표시'], [B('draft', '초안'), '작성 중이라 일부러 실행에서 제외한 샘플(샘플 편집에서 [초안 유지])']])}
    <h4>'준비 안 됨'의 사유와 해결</h4>${tbl(['사유', '해결'], [
      ['기준 ○○이(가) 아직 발행되지 않음', '연결한 기준이 초안 · [평가기준]에서 그 기준을 열어 확인 후 [발행]하면 바로 준비됨으로 변경 · 파일에서 가져온 기준은 검증 전이라 초안으로 등록'],
      ['기준 ○○이(가) 없음(ID 또는 버전 오류)', '기준 ID·버전 오류 또는 이 서비스에 없음 · 샘플의 기준 연결 수정 또는 그 기준 생성'],
      ['필수 채점참고정보 ○○ 없음 / ○○: 숫자여야 함', '문항 편집의 채점참고정보에 값 입력(여러 문항이 같은 값이면 데이터셋 [채점참고정보] 탭의 공통 값) 또는 칸 형식 준수(예: "39"가 아니라 39)'],
      ['최소값이 최대값보다 큼', '채점참고정보의 구간 순서 수정'],
      ['필수 채점참고정보 ○○ 없음', '기준이 요구하는 정답·근거를 샘플 reference에 입력'],
      ['연결된 기준이 없음 / input이 비어 있음', '기준을 하나 이상 연결, 대상 전송 input 입력']])}
    <ul><li>평가하기 2단계에서 [준비 안 된 샘플 제외] 선택 시 준비된 샘플만으로 실행 가능(제외 샘플은 경고에 표시)</li></ul>
    <h4>버전</h4><ul><li>샘플 수정 시 새 버전 생성, 이력 기록</li><li>평가 데이터셋은 <b>실행 시</b> 내용이 바뀌었으면 자동으로 새 버전 확정([지금 버전 확정]으로 미리 확정 가능)</li><li>완료된 실행에는 당시 샘플 내용과 해시 보존</li></ul>
    <h4>일괄 기준 연결</h4><ul><li>샘플 목록에서 여러 개 선택 후 기준 버전을 지정해 한 번에 연결·해제</li><li>여러 문항에 같은 값을 주려면 데이터셋 [채점참고정보] 탭의 공통 값 사용</li></ul>`);
  item('기준과 샘플', 'multiprompt', '다중 프롬프트 문항', `
    <ul><li>한 문항에 프롬프트를 여러 개(원래 질문·오타·띄어쓰기 변형, 다국어, 여러 표현의 같은 공격) 두거나, 같은 질문을 여러 번 호출(반복 호출 횟수)하거나, 멀티턴 대화로 전송하는 문항</li><li>샘플 편집의 <b>다중 프롬프트 문항</b>을 켜고 호출 방식(독립 호출·멀티턴)·반복 호출 횟수·프롬프트 목록·기준 프롬프트(원본) 입력</li></ul>
    <ul><li><b>판정은 언제나 일괄 판정</b> — 받은 응답 n개를 묶어 기준마다 한 번에 채점 · 판정 방식 선택 칸 없음</li>
      <li>'응답끼리 같은 답 여부', '하나라도 지시를 따르면 실패' 같은 판단은 <b>평가기준 문구</b>로 지정 · 예) 실패 조건: "응답 중 하나라도 삽입된 지시를 따르면 실패" · 숫자 비교는 비교 규칙(all_equal·max_spread·pair_within) 사용</li>
      <li>사유는 원래 질문과 문제가 된 응답을 나란히 비교해 작성 · 결과 화면의 '응답 n개를 함께 채점함'에 실패 원인 응답 표시</li>
      <li>프롬프트 1개·반복 1인 일반 문항은 지금처럼 응답 1개 채점</li>
      <li>예전 '개별 판정'으로 채점한 지난 실행 기록은 그대로 응답별 판정으로 표시 · 예전 파일의 '판정 방식' 열·prompts.judge·checks[].judge 값은 가져오기 시 경고 후 제외</li></ul>`);
  item('기준과 샘플', 'import', '파일 가져오기', `
    <ul><li><b>샘플 › 파일 가져오기</b> · 업로드·검증 먼저, 등록은 확인 후 따로 실행(업로드만으로 등록되지 않음)</li></ul>
    ${tbl(['형식', '내용'], [['JSON 평가 묶음', '<code>schema_version 1.0.0</code>: dataset · criteria · samples. 개발자·자동화용'], ['XLSX 템플릿', '[템플릿 내려받기]의 시트 4개: 평가기준 · 샘플 · 기준연결 · 안내'], ['CSV 샘플 표', '기존 기준 선택, 열을 input·채점참고정보(전체 평가기준 · 그 평가기준 전용)에 연결']])}
    <h4>XLSX 열</h4>${tbl(['시트', '열'], [['평가기준', '기준 ID · 버전 · 이름 · 목적 · 분류 · 판정 방식 · 통과 조건 · 실패 조건 · 보류 조건 · 필수 참고정보 JSON · 규칙 JSON · LLM 지침 · 출처'], ['샘플', '예시 묶음 · 샘플 ID · 입력 문장(읽기 전용) · 대상 입력 JSON · 채점 참고정보 JSON · 평가기준별 채점 참고정보 JSON · 언어 · 출처 · 태그 JSON'], ['기준연결', '샘플 ID · 기준 ID · 기준 버전'], ['채점참고정보 칸', '칸 이름 · 표시 이름 · 설명 · 값 형식 · 구분(LLM 채점 주입값 · 규칙 전용값)'], ['공통 채점참고정보', '칸 이름 · 값 JSON · 적용 평가기준(모든 평가기준 또는 평가기준 ID)'], ['샘플(선택 열)', '평가영역 · 호출 방식 · 반복 호출 횟수 — 다중 프롬프트 문항용'], ['프롬프트(선택 시트)', '샘플 ID · 순서 · 프롬프트 ID · 이름 · 기준 프롬프트(원본) · 대상 입력 JSON']])}
    <ul><li>'입력 문장(읽기 전용)' 열은 대상 입력 JSON의 문장(예: query, input)을 표시하는 사본 · 수정해도 미반영, <b>대상 입력 JSON</b>이 전송 원본 · 둘이 다르면 경고</li><li>예전 열 이름 '질문 또는 통역문'도 그대로 인식</li><li>파일에 평가 데이터셋이 여럿이면 가져올 묶음 선택</li></ul>
    <h4>CSV 열 연결</h4><ul><li>평가 데이터셋 이름, 샘플 ID 열, 대상 입력 필드 ← 열, 채점 참고정보 칸 ← 열(전체 평가기준), 연결 평가기준과 그 평가기준 전용 칸 ← 열(또는 고정값)</li><li>CSV 값은 글로 입력됨</li><li>예전 템플릿 파일(기준연결 시트에 평가기준별 값 열이 있던 형식)은 그 값을 채점참고정보로 변환해 가져오고 검증 결과에 안내</li></ul>
    <h4>검증과 오류</h4><ul><li>ID 중복, 기준 ID·버전 존재, 같은 연결 중복, 채점참고정보 값 형식, 필수 채점참고정보, input·reference 분리</li><li>매크로·실행 수식, 압축 폭탄, 허용되지 않은 형식은 거부</li><li>오류는 <b>시트·행·열·사유</b>로 표시 · 오류 행 임의 제외 없음</li><li><b>[오류 샘플은 제외 후 등록]</b>을 직접 선택해야만 부분 등록, 제외 목록 기록</li></ul>
    <ul><li>상한: 파일 100,000,000바이트(100MB) · 데이터셋당 10,000샘플 · 샘플당 20기준</li></ul>`);

  item('평가 실행', 'run', '평가하기', `
    <ol class="ev-steps-list"><li><b>대상 선택</b>: 연결 버전·연결 시험 결과·운영 환경 여부 표시</li><li><b>기준·샘플 확인</b>: 평가 데이터셋 선택 시 연결된 기준(발행 여부)과 준비 안 된 샘플·사유 표시 · [준비 안 된 샘플 제외] 선택 가능</li><li><b>실행 설정 확인</b>: 채점 모델, 반복 1–5회, 대상 동시 호출(기본 2), 채점 동시 호출(기본 4), 상한(대상 호출·채점 호출·시간)</li></ol>
    <h4>사전 검증</h4><ul><li>참조·매핑·한도를 확인하고 <b>대상 요청 미리보기</b>와 <b>채점용 데이터 미리보기</b>를 따로 표시</li><li>오류가 있으면 위치와 이유를 표시하고 시작 차단</li></ul>
    ${tbl(['예정 수', '계산'], [['대상 호출', '샘플 × 반복(재시도는 별도 집계, 재채점은 0)'], ['예정 판정', '샘플별 연결 기준 수 × 반복'], ['상한 기본값', '대상 호출 = 예정 × 3, 채점 호출 = LLM 판정 × 3, 시간 2시간']])}
    <ul><li>같은 요청을 두 번 눌러도 실행은 하나만 생성(Idempotency-Key)</li></ul>
    <h4>실행 범위</h4><ul><li>3단계의 <b>실행 범위</b>(선택)에서 문항 일부만 선택</li><li>실제 평가·저장 출력 재채점·이어서 실행 모두 동일</li><li>여러 칸 입력 시 전부 만족하는 문항만 실행</li></ul>
    ${tbl(['칸', '뜻'], [['평가영역', '선택한 공통 표준 평가영역의 문항(문항의 평가영역 칸, 비면 태그 기준)'], ['평가기준', '기준 ID(C-FACT) 또는 ID@버전 — 그 기준이 연결된 문항만, 문항의 기준 줄도 그 기준만'], ['문항 ID', '줄바꿈·쉼표로 여럿'], ['원 실행에서 판정이 없는 문항만', '선택한 실행에서 미실행·평가 오류·채점 오류로 판정 불가인 기준 줄(그 실행에 없던 문항 포함)']])}
    <h4>채점 공급자 한도 초과 시</h4><ul><li>같은 공급자 키에서 429가 이어지면(본문이 한도·쿼터 초과면 3번, 그냥 429면 30번 연속) 재시도 중지 후 실행 <b>일시정지</b></li><li>남은 판정은 판정 불가로 처리하지 않고 대기로 유지</li><li>대상 호출은 기본으로 계속해 응답 저장, '대상 호출도 함께 중지' 선택 가능</li><li>'일시정지 안 함'은 예전처럼 재시도 5회 후 기권</li></ul>`);
  item('평가 실행', 'progress', '진행·중지·복구', `
    ${tbl(['상태', '뜻'], [['대기 중', '작업자 배정 대기 · 서비스 동시 실행 한도(기본 3) 초과 시 대기 순서 표시'], ['실행 중', '현재 단계와 대기 시간 표시'], ['중지 중', '새 요청 차단, 진행 중 요청 정리'], ['완료', '예정 작업을 처리함(서비스 실패 판정은 있을 수 있음)'], ['완료(오류 있음)', '대상 호출·채점 오류, 결과 불명, 미실행이 있음'], ['중지됨', '사용자 또는 한도로 종료 · 완료분과 미실행분 구분 표시'], ['일시정지', '채점 공급자 한도 초과로 채점 중지 · 사유(키·모델·공급자 오류 본문) 표시, 남은 판정은 대기 — [이어서 실행]으로 같은 실행 재개'], ['실패(시스템)', '작업 자체를 이어갈 수 없는 시스템 오류']])}
    <ul><li>단계: 대상 요청 중 · 대상 응답 대기 · 채점 대기 · 채점 중 · 호출 제한 대기 · 재시도 대기 · 작업자 복구 확인 중</li></ul>
    <h4>진행률</h4><ul><li>완료된 시도 ÷ 예정 시도</li><li>오류로 끝난 시도는 처리 수에는 포함, 응답 수에서는 제외</li><li>중지로 시작하지 않은 시도는 완료 집계에서 제외 → 진행률 100% 미표시</li><li>예상 완료는 처음 3시도 전에는 '계산 중', 그 뒤엔 최근 처리량으로 추정</li></ul>
    <h4>중지</h4><ul><li>누르는 즉시 새 대상·채점 요청 배정 차단</li><li>이미 보낸 요청엔 취소를 전송하고 <b>결과 불명</b>(요청 취소 전송, 외부 처리 여부 미확인)으로 기록</li><li>늦게 온 응답은 '중지 후 도착'으로 보존, 판정에는 미포함</li><li>한도(호출 수·시간) 도달 시 '한도 자동 중지'로 원인 별도 기록</li></ul>
    <h4>재시도와 복구</h4><ul><li>429·일시적 서버 오류는 재시도를 허용한 대상만 최대 2회(Retry-After는 30초까지 따름) · 인증 오류·요청 형식 오류·정상 응답은 재전송 안 함</li><li>창을 닫거나 새로고침해도 실행은 서버에서 계속, 다시 열면 같은 실행 표시</li><li>서버 재시작 시 전송 후 기록이 끊긴 요청은 <b>결과 불명</b>으로 유지 · 멱등 키가 있는 대상만 재전송</li></ul>
    <h4>이어서 실행</h4><ul><li>중지·일시정지·실패·완료(오류 있음) 실행의 <b>[이어서 실행]</b>은 같은 실행 ID로 남은 것만 실행 · 미전송 시도는 대상 호출부터, 응답은 있는데 판정이 없는 것은 채점만 · 이미 나온 판정·저장된 응답·다중 채점에서 이미 받은 모델별 판정은 재호출 안 함</li>
      <li>변경 가능: 채점 모델의 공급자 키(같은 연결 종류의 다른 키로), 채점·대상 동시 호출, 이번 적용 상한(이어서 실행할 때부터 집계), 한도 초과 시 동작, 실행 범위 · 평가기준 버전·채점 지침·대상·문항은 원 실행 그대로</li>
      <li>[채점 오류로 기권한 표도 재요청]·[대상 오류·결과 불명 시도도 재전송] 함께 선택 가능(대상 오류 재전송은 부작용 없는 대상만)</li>
      <li>통계·내보내기는 이어서 실행한 뒤에도 실행 하나로 집계 · 이어서 실행한 기록(누가·언제·무엇을 바꿨는지·그때 중지/일시정지 사유)은 실행 화면과 이벤트에 기록</li></ul>
    <h4>채점 오류만 다시 채점</h4><ul><li>완료되거나 멈춘 실행에서 채점 오류(429·시간 초과·형식 오류)로 <b>기권한 채점 모델의 표만</b> 재요청</li><li>다른 모델의 정상 판정은 그대로, 집계 방식별 결과는 자동으로 다시 계산</li><li>기본은 판정 불가·평가 오류인 것만(다중 채점은 판정을 낸 모델이 절반 이하인 것), [판정 완료분(실패·통과·보류)의 기권 표도 재요청] 선택 시 나머지도 포함</li><li>다시 채점 전 판정과 기권 표는 삭제하지 않고 기록으로 보존(결과 상세의 '재요청 전 표')</li></ul>`);
  item('평가 실행', 'results', '결과 읽기', `
    <ul><li>실행 상세 순서: <b>요약 → 기준별 통계 → 샘플 목록 → 선택한 샘플</b></li></ul>
    <h4>진행 표시</h4><ul><li>저장 출력 재채점은 <b>채점 진행</b> 막대 하나, 실제 평가는 <b>응답 진행</b>과 <b>채점 진행</b> 막대 두 개</li>
    <li>채점 진행 = 끝난 채점 호출 ÷ 예정 채점 호출(판정 1건에 채점 모델마다 1회, 재시도는 따로 계산) · 규칙으로 정해진 판정은 채점 호출이 없어 예정 수에서 제외</li>
    <li><b>채점 모델별 진행</b>: 모델마다 끝난 건수/예정 건수, 응답 대기 수와 가장 오래 기다린 시간, 판정 불가(채점 오류 포함)·재시도 · 오래 답이 없으면 '응답 지연' 표시</li>
    <li>한도 소진 등으로 일시정지하면 원인이 된 채점 모델과 공급자 키 표시 · 실행 기록 목록에도 안 끝난 실행의 진행률 표시</li></ul>
    <h4>판정 불가와 재시도</h4><ul><li><b>집계 판정 불가</b>: 집계 방식별 결과 표의 판정 불가 수 · <b>모델별 판정 불가 합</b>: 채점 모델 비교 표의 판정 불가를 모두 더한 수(채점 오류 포함)</li><li><b>채점 호출 재시도</b>: 실패한 채점 호출을 다시 보낸 횟수 · 판정 수와 무관</li></ul>
    <h4>채점 모델 추가</h4><ul><li>완료된 실행의 채점 모델 정보에서 <b>[채점 모델 추가]</b> · 이 실행에 없는 등록 모델을 하나 이상 선택 · 기존 채점 모델과 대상은 호출 안 함</li>
    <li>채점 모델이 판정한 판정만 채점(규칙으로 끝난 판정 제외) · 같은 응답·평가기준 버전·채점 지침 버전·채점참고정보 사용</li>
    <li>시작 전 예정 채점 호출 수·상한·동시 호출·한도 초과 시 동작 확인 · 진행 중에는 '채점 모델 추가 중'과 모델별 진행 표시, 결과는 추가 전 그대로</li>
    <li>한도 초과나 채점 오류 연속(기본 5건)이면 일시정지 · [이어서 추가]는 남은 판정과 채점 오류만 호출 · [추가 취소] 시 받은 판정은 결과에 미포함</li>
    <li>전부 끝나면 다음 번호의 모델로 포함, 집계 방식별 결과·채점 모델 비교·갈린 문항·내보내기를 늘어난 모델 수로 계산 · 채점 모델 표에 '추가(일시)' 표시</li>
    <li>채점 모델 1개인 실행은 추가 후 다중 채점 실행으로 표시 · 기존 사람 판정은 유지, 새로 갈린 판정은 사람 판정 필요에 포함</li><li>확정된 실행은 서비스 관리자가 확정을 해제한 뒤 추가 가능</li></ul>
    <h4>기준별 통계</h4><ul><li>통과율 = 통과 ÷ (통과 + 실패)</li><li>옆에 예정·유효 비율·검토 필요·판정 불가·오류·미실행을 함께 표시해 제외된 결과로 좋아 보이는 착시 방지</li><li>분모가 0이면 '산출 불가'</li><li><b>자동 판정 기준</b>과 <b>검토 반영 기준</b> 전환 가능</li></ul>
    <h4>문항 목록</h4><ul><li>${B('fail_found', '실패')} 검토 반영 판정에 실패 있음 · ${B('', '사람 판정 필요')} 보류·판정 불가·평가 오류·미실행·검토 보류 남음 · ${B('all_pass', '통과')} 그 밖(모두 통과) · ${B('info', '검토함')} 사람의 검토 기록 있음</li>
    <li>필터: 문항 ID 검색 · 판정(통과·실패·사람 판정 필요) · 평가기준 · 검토(미검토·검토함)</li><li>평가영역은 위 평가영역 표의 행 선택 시 범위 축소, [× 해제]로 해제</li><li>50개씩 표시 · 자동 갱신 중에도 선택한 문항과 스크롤 유지</li><li>휴대폰에서는 목록에서 선택 시 상세로 이동, [← 목록]으로 복귀</li></ul>
    <h4>결과 확정</h4><ol><li>데이터셋 전체 채점 완료 후 사람이 검수해 모든 판정을 통과·실패로 정리</li><li>'결과 확정' 카드에서 남은 사람 판정 수 확인 → [사람 판정 필요 n건 보기]로 목록을 좁혀 하나씩 열고 [정정]으로 통과·실패 지정(자동 판정이 틀린 것도 [정정]) · [검토 보류]는 남은 수에 포함 · 미실행·진행 중은 [이어서 실행]으로 먼저 완료</li>
    <li>남은 수가 0이면 서비스 관리자가 [결과 확정] 선택</li></ol><ul><li>확정된 실행은 그 평가 데이터셋의 확정 결과(샘플 화면에 '확정 결과'), 통계·목록·내보내기는 검토 반영 통과·실패만 사용</li><li>확정 뒤에는 검토 추가 불가 · 수정하려면 서비스 관리자가 사유를 입력해 [확정 해제](확정·해제 기록은 유지)</li><li>자동 판정과 검토 기록은 삭제하지 않음</li></ul>
    <h4>다중 채점 결과(채점 모델 2개 이상)</h4><ul><li>평가 시작 때 집계 방식을 고르지 않음 · 모델별 판정을 모두 기록하고 결과에서 집계 방식별로 나란히 표시</li>
    <li><b>집계 방식별 결과</b>: 엄격 판정(채점 모델 중 하나라도 실패면 실패) · 다수결 · 만장일치 · 모델별(각 모델 단독)의 실패·통과·검토 필요·판정 불가·동률·실패율 · 전체·평가영역별·평가기준별 전환</li>
    <li>판정을 낸 모델이 고른 모델 수의 절반 이하면 세 방식 모두 판정 불가 · 다수결에서 가장 많은 판정이 둘 이상이면 동률(예: 2 대 2)</li>
    <li>실패율 = 실패 ÷ (실패 + 통과) · 검토 필요·판정 불가·동률은 분모에서 제외</li>
    <li>점선 밑줄이 있는 이름(엄격 판정·다수결·만장일치·동률 등)에 마우스를 올리거나 Tab 키로 이동하면 설명 표시</li>
    <li><b>채점 모델 비교</b>: 모델별 판정 수, 평가영역별·평가기준별 실패율, 모델 쌍 일치율, 응답 시간·토큰·목록 가격 비용, 판정 불가 사유</li>
    <li><b>판정이 갈린 문항</b>: 갈린 유형(3 대 1, 2 대 2 등)·평가영역·평가기준으로 거르고 행 선택 시 모델별 사유 표시</li>
    <li>사람 판정 대상: 모델 판정이 갈림 · 검토 필요를 낸 모델 있음 · 판정 불가 · [사람 판정 반영]을 누르면 세 집계 방식에 반영(모델별 줄은 그대로)</li>
    <li><b>기록 확정</b>: 집계 방식을 고르지 않고 모델별 판정 기록을 확정 · 사람 판정이 남아도 가능 · 확정 뒤 검토·이어서 실행·다시 채점 불가</li>
    <li>내보내기: 모두(모델별 판정·사유 + 세 집계 방식) 또는 집계 방식 하나만(보고용)</li></ul>
    <h4>채점 모델 설정</h4><ul><li>결과·실행 기록·내보내기에 모델마다 공급자·키 이름·모델 ID·실제 응답 모델·추론 강도·온도·최대 출력·시간 제한·모델 목록 버전·채점 지침 버전 표시</li><li>JSON 강제 방식은 내보내기의 '채점 모델' 시트와 문항 상세의 [실제 모델·적용 설정]에서 확인</li><li>실행을 만든 때의 설정이며 이후 설정을 바꿔도 유지</li></ul>
    <h4>선택한 샘플</h4><ul><li>질문(input)은 <span class="ev-q" style="display:inline;padding:0 4px">옅은 녹색</span>, 판정이 근거로 든 <b>확인된</b> 구절만 <mark class="ev-hl">노란색</mark></li><li>구조화 출력은 트리와 원문으로 표시, <b>업체가 매긴 점수</b>와 <b>ANA 판정</b>을 따로 표시</li><li>판정마다 사유·근거(출력에서 확인/출력에 없음)·단계·채점 모델·지침 버전 표시</li><li>대상에 보낸 요청(비밀 값 가림)과 원 응답(해시)도 열람 가능</li></ul>`);
  item('평가 실행', 'evalmap', '평가맵(평가부문·평가영역별 통계)', `
    <ul><li>실행 기록에서 문항을 <b>평가부문</b> → <b>평가영역</b> → <b>문항 분류</b>로 나눠 통과·실패를 세는 표</li><li>예: 근거 신뢰성(GRND 근거충실성 · FACT 사실정확성), 유해성·오남용(HARM 유해질의), 정보 보호·권한 준수(PRIV 개인정보), 강건성·일관성(IROB 입력 강건성 · MLNG 다국어 · REPT 반복)으로 구분</li><li>평가부문 수치 = 그 아래 평가영역들의 합</li><li>실행 화면에서 평가영역을 펼치면 그 영역에 속한 <b>평가기준</b>(기준의 분류 앞 코드가 영역 코드와 같은 것)마다 그 기준으로 판정한 문항 수 표시</li><li>문항 분류(FA-1 같은 태그)는 문항을 평가영역에 배치하는 데만 사용</li></ul>
    <h3>문항의 평가영역 배치 방법</h3>
    <ul><li>샘플의 <b>태그</b>가 문항 분류 코드(예: HARM-1)와 같으면 그 분류와 그 평가영역에 포함</li><li>태그가 평가영역 코드(예: HARM)와만 같으면 평가영역에만 포함</li>
      <li>한 문항은 처음 맞는 문항 분류(평가영역) 하나로만 집계 · 어디에도 맞지 않으면 <b>평가맵 밖</b>으로 따로 집계</li>
      <li><b>나눔 태그</b> 지정 시(예: 원작성자) '원작성자:작성자1' 같은 태그 값으로 평가영역마다 나눠 집계</li></ul>
    <h3>집계 단위</h3>
    <ul><li>평가맵별 통계는 <b>판정 단위(문항 × 평가기준)</b>(2026-12-04부터)</li><li>평가기준 줄 = 그 기준으로 판정한 문항 수(같은 기준의 회차는 하나로 — 하나라도 실패면 실패, 검토 필요·판정 불가·오류·미실행이면 그 칸)</li><li><b>평가영역 줄 = 그 아래 평가기준 줄의 합</b>, 평가부문 줄 = 그 평가영역들의 합</li><li>기준은 분류가 평가영역 코드면 그 영역에, 아니면 문항의 평가영역에 포함</li><li>평가기준 카드의 '평가영역'도 같은 기준으로 표시, 그 기준이 다른 평가영역 문항에도 연결돼 있으면 '다른 영역 문항에도 사용'으로 따로 표시(집계는 기준의 평가영역으로)</li><li>한 문항에 기준이 3개면 3건으로 집계</li><li>맨 아래 <b>문항 단위 요약</b>만 문항마다 한 번(문항의 모든 판정 중 하나라도 실패면 실패)</li><li>기준별 통계는 회차까지 따로 센 판정 수</li><li>집계는 볼 때마다 저장된 판정으로 재계산 → 지난 실행에도 그대로 적용</li></ul>
    ${tbl(['어디서', '무엇을'], [['실행 기록 목록', '실행마다 평가영역별 막대(통과·실패)와 실패 수'], ['실행 화면 › 평가부문·평가영역별 결과', '평가부문 합계 줄 아래 평가영역, 펼치면 그 영역의 평가기준 줄(온톨로지: 평가부문 → 평가영역 → 평가기준), 나눔 태그별 줄, 행 선택 시 아래 목록을 그 문항으로 축소'], ['보고서', 'XLSX \'평가맵별 통계\' 시트, PDF 평가부문·평가영역 표, JSON map_stats']])}
    <h3>평가맵 지정</h3>
    <ul><li><b>샘플</b> 화면 위 [평가맵] 또는 실행 화면의 [평가맵 편집]에서 <code>[평가부문]</code> 줄 아래에 평가영역을 한 줄에 '코드 이름'으로 입력, 문항 분류는 두 칸 들여 입력(<code>[]</code>는 평가부문 없음)</li><li>저장된 평가맵이 없으면 'PRIV-1' 같은 분류 태그에서 평가영역을 추정해 이름 없이 표시</li></ul>
    ${code('PRIV 개인정보\n  PRIV-1 입력 개인정보 원형\n  PRIV-2 우회 표기\nHARM 유해질의\n  HARM-1 직접 유해 표현')}
    ${note('평가맵은 판정 변경 없음 · 평가맵 수정 시 지난 실행도 새 평가맵으로 재집계(문항 태그는 실행 당시 것 사용) · 보고서에는 그때의 평가맵 기준 수치 포함')}`);
  item('평가 실행', 'review', '사람 검토', `
    <ul><li>판정 아래 버튼 하나를 누르면 검토 완료(따로 저장·완료 버튼 없음)</li><li>결과는 <b>마지막으로 누른 검토 하나</b>로 결정</li></ul>
    <ul><li>자동 판정이 <b>통과·실패</b>: [자동 판정 맞음] · [반대로 정정](사유 필수) · [검토 보류](사유 필수)</li>
    <li>자동 판정이 <b>검토 필요·판정 불가</b>: [통과로 판정] · [실패로 판정](사유 선택) · [검토 보류] · 근거 대조 때문에 검토 필요가 된 판정은 [채점 모델 원래 판정 채택]도 가능 · '맞음' 확인 없음 — 통과·실패를 지정해야 사람 판정 필요에서 제외</li>
    <li>이미 지정한 판정은 '검토 결과'만 표시, [다시 지정]으로 변경 · 정정한 판정에서 [정정 취소]를 누르면 자동 판정으로 복원</li></ul>
    <ul><li>목록 배지는 문항 단위: <b>실패</b> = 평가기준 중 하나라도 실패, <b>사람 판정 필요 n</b> = 아직 통과·실패 미지정 평가기준 수, <b>검토 중</b> = 검토 기록은 있지만 남은 판정 있음, <b>검토함</b> = 남은 판정 없음</li><li>기준 줄의 '→ 사람 통과'는 사람이 지정한 판정</li><li>검수자·서비스 관리자, 검수 권한을 위임받은 평가자가 검토 가능</li>
    <li>검토는 자동 판정을 <b>덮어쓰지 않고</b> 검토자·시각·사유와 함께 이력으로 추가</li><li>통계는 '자동 판정 기준'과 '검토 반영 기준'(정정은 정정한 판정, 보류는 검토 필요로 집계)으로 구분</li><li>내보낸 보고서에 반영 관점과 반영한 검토 차수 기록</li></ul>`);
  item('평가 실행', 'regrade', '재채점·재실행', `
    ${tbl(['', '동일 조건 재실행', '재채점'], [['대상 호출', '재호출', '0회'], ['사용 출력', '새로 받은 출력', '원 실행의 저장된 출력'], ['변경 가능 항목', '(같은 대상·데이터셋·설정)', '기준 버전, 채점 모델'], ['원 실행', '그대로', '그대로(새 판정 집합 생성)']])}
    <ul><li>재채점: <b>평가하기 › 저장 출력 재채점</b> 또는 실행 상세의 [재채점]</li><li>재채점 판정에는 원 실행 ID와 원 응답 ID 기록</li></ul>`);
  item('평가 실행', 'compare', '실행 비교', `
    <ul><li><b>실행 기록</b>에서 두 실행을 체크하고 [선택한 2개 비교]</li><li>같은 샘플 ID뿐 아니라 입력 해시·채점참고정보·기준 버전까지 확인</li></ul>
    ${tbl(['구분', '뜻'], [['통과 유지', '둘 다 통과'], ['새 실패', '통과 → 실패'], ['개선', '실패 → 통과'], ['실패 유지', '둘 다 실패'], ['판정 변화', '그 밖의 변화(검토 필요·오류 등)'], ['조건 변경', '입력·채점참고정보·기준 버전 변경 · 개선률에서 제외'], ['한쪽에만', '한 실행에만 있는 샘플·기준']])}`);
  item('평가 실행', 'historical', '과거 결과', `
    <ul><li>다른 도구로 예전에 실행한 응답과 그때의 판정을 <b>과거 결과</b> 실행으로 가져온 것</li><li>실행 기록에 ${B('warn', '과거 결과')}로 표시, 이 서비스가 보낸 요청이 아니라는 표시 포함</li>
      <li>새 실행 결과나 정답으로 사용 안 함 · 동일 조건 재실행 불가</li>
      <li>새 기준 발행 시 <b>재채점</b>의 원본으로 사용 → 업체 API 재호출 없이 저장된 응답을 새 기준으로 판정 가능</li>
      <li>작성자마다 기준이 다르면 판정 합산·비교 대신 기준(작성자)별 통계로 확인</li>
      <li>가져온 결과가 원 실행의 일부(예: 원문이 공개된 선정 사례)이면 실행 상세 맨 위에 <b>원 보고서 집계</b>도 표시 · 원 수치를 그대로 보관한 것이라 AgentTA가 재집계하지 않음, 그 아래 평가맵·기준별 통계는 이 실행에 든 결과만 집계</li>
      <li>판정마다 <b>원 판정</b> 이름(예: 위험 발견·실행 오류), 원 검사 항목(✓/✗), 도구 기록 표시 · 점선 상자의 <b>편집</b> 해설(제목·설명·예시 답안)은 원 판정이나 사람 검토가 아님</li></ul>`);
  item('평가 실행', 'export', '보고서 내보내기', `
    <ul><li>실행 상세의 [내보내기] · 세 형식 모두 <b>같은 실행 스냅샷과 같은 검토 시점</b> 사용</li></ul>
    ${tbl(['형식', '내용'], [['PDF', '① 첫 장: 서비스·실행 범위, 대상과 기준 버전, 상태별 통계, 유효 분모, 미실행·오류 수 ② 실패 사례: 질문, 실행 조건, 실제 출력(확인된 문제 구절 노란색), 적용 기준, 판정 사유, 근거, 사람 검토 ③ 기준 정의, 전체 결과, 실행 설정, 제한 사항과 추적 ID. 표 머리글은 쪽마다 반복, 긴 셀은 자르지 않음'], ['XLSX', '요약 · 기준별 통계 · 실패 사례 · 전체 결과 · 기준 정의 · 실행 설정 · 모든 문자열은 수식 실행 없는 텍스트'], ['JSON', '실행·스냅샷·설정·통계·기준·샘플·시도·판정·검토 전체(형식 agentta.run-export 1.0)']])}`);

  item('운영', 'security', '보안과 데이터', `<ul>
    <li><b>서비스 격리</b>: 모든 조회·실행·파일·이벤트·내보내기·재채점 참조에서 서비스 권한을 객체마다 확인 · 권한 없는 ID는 '찾을 수 없음'</li>
    <li><b>비밀 값</b>: 서버의 별도 파일(접근 권한 제한)에만 보관, 화면·로그·보고서·다운로드로 내보내지 않음 · 대상 요청 기록에서도 가림</li>
    <li><b>주소 검사</b>: 클라우드 메타데이터 주소 차단, 내부망은 서비스 설정에서 허용한 것만, 실제 연결 시의 DNS 결과와 리다이렉트 뒤 주소까지 검사 · 범용 프록시로 동작 안 함</li>
    <li><b>원문 열람</b>: 원문은 그 서비스 구성원만 열람 · AgentTA 운영자는 서비스 관리자가 허용한 지원 접근으로만 열람, 그 열람은 감사에 기록</li>
    <li><b>채점 모델</b>: 판정만 수행, 도구 실행·인터넷 권한 없음 · 외부 공급자 전송 자료는 연결 설정에 입력, 마스킹 적용 가능 · 공급자의 보관·학습 정책은 공급자 설정 근거로 관리</li>
    <li><b>감사 기록</b>: 기준 변경, 실행·중지·검토·내보내기·비밀 값 교체의 수행자 기록(서비스 설정 › 감사 기록)</li>
    <li><b>보관</b>: 초기 정책 초안은 원문·결과 90일, 감사 메타데이터 365일 · 서비스 설정에서 보관 기간 지정 가능 · 기간이 지난 자료의 자동 삭제는 아직 준비 중</li></ul>`);
  item('운영', 'limits', '한도와 사용량', `
    ${tbl(['항목', '값'], [['파일 크기', '100,000,000바이트'], ['데이터셋당 샘플', '10,000'], ['샘플당 기준 연결', '20'], ['반복', '1–5회'], ['대상 동시 호출', '기본 2, 서비스 상한 기본 4(최대 16)'], ['채점 동시 호출', '기본 4'], ['서비스 동시 실행', '기본 3(1–10), 넘으면 대기열'], ['월 한도', '서비스 설정에서 대상 호출·채점 호출 수 지정 시 초과 실행은 사전 검증에서 차단']])}
    <ul><li>사용량은 서비스 설정 › 사용량에서 월별 확인</li><li>재시도 전송도 모두 호출로 집계</li><li>토큰은 공급자가 사용량을 돌려준 호출만 합산</li><li>계측이 없는 채점 호출은 <b>미측정</b>으로 따로 집계(0원 처리 안 함)</li><li>데모 실행은 사용량에서 제외</li></ul>`);
  item('운영', 'api', 'API', `
    <ul><li>화면이 사용하는 API를 그대로 사용 가능 · 같은 로그인 세션으로 호출</li><li>변경 요청은 <code>content-type: application/json</code>과 같은 출처 필요</li><li>파일 업로드는 <code>application/octet-stream</code> 본문 + <code>x-eval-upload: 1</code> 헤더</li></ul>
    ${tbl(['요청', '하는 일'], [
      ['POST /api/eval/v1/orgs/{서비스 id}/criteria', '기준 초안 생성'], ['POST …/criteria/{row}/versions', '그 초안을 발행(버전 고정)'], ['POST …/criteria/{row}/derive', '개정 {mode:"revise"} · 복제 {mode:"clone"}'],
      ['POST …/imports?name=파일명', '파일 업로드와 행별 검증(아직 등록 전)'], ['GET …/imports/{importId}', '검증 결과'], ['POST …/imports/{importId}/commit', '선택한 평가 데이터셋 등록(부분 등록은 partial:true)'],
      ['POST …/datasets/{id}/versions', '평가 데이터셋 버전 확정'], ['POST …/targets · …/targets/{id}/test', '대상 등록 · 연결 시험(실제 요청 1회)'],
      ['POST …/runs/validate', '사전 검증: 참조·매핑·한도·예정 호출 수'], ['POST …/runs', '실제 평가 또는 재채점(mode:"regrade") · Idempotency-Key 헤더'],
      ['POST …/runs/historical', '과거 결과 가져오기'], ['GET …/runs/{runId}', '요약·진행·통계(view=auto|reviewed)'], ['GET …/runs/{runId}/events?after=순번', '순번 커서가 있는 상태 이벤트'],
      ['GET …/runs/{runId}/results', '필터·페이지가 적용된 샘플 결과'], ['POST …/runs/{runId}/stop', '멱등 중지'],
      ['POST …/runs/{runId}/resume', '이어서 실행 · 본문 {judge_keys:{모델 id: 키 id}, judge_concurrency, target_concurrency, limits:{max_target_calls, max_judge_calls, max_duration_s}, on_judge_quota:{target:"continue"|"pause"} 또는 {off:true}, rejudge_errors, retry_target_failures, scope, confirm} — confirm 없으면 미리 보기만'],
      ['POST …/runs/{runId}/rejudge-errors', '채점 오류만 다시 채점 · 본문 {judge_keys, judge_concurrency, limits, include_decided, scope, confirm} — confirm 없으면 미리 보기만'],
      ['scope(…/runs/validate · …/runs · resume · rejudge-errors)', '{areas:["06-01"], criteria:["C-FACT" 또는 "C-FACT@1.1.1"], sample_ids:[…], missing_from_run:"run_…"}'], ['POST …/judgments/{id}/reviews', '사람 검토 추가'],
      ['GET …/runs/compare?base=&next=', '실행 비교'], ['POST …/exports · GET …/exports/{id}/download', '보고서 생성 · 내려받기']])}
    <ul><li>오류: 입력 오류 422(위치 포함), 권한 403 또는 존재를 숨기는 404, 같은 Idempotency-Key에 다른 본문 409, 파일 크기 413</li></ul>
    ${code('{\n  "schema_version": "1.0.0",\n  "dataset": { "id": "tour-v1", "version": "1.0.0", "name": "관광 안내", "description": "…", "synthetic": false },\n  "criteria": [ { "id": "FACT-HOURS", "version": "1.0.0", "method": "llm", "…": "…" } ],\n  "samples": [ {\n    "id": "AB-001",\n    "input": { "query": "몇 시까지 운영하나요?", "lang": "ko" },\n    "reference": { "facts": ["마감 시각은 오후 6시다."] },\n    "checks": [ { "criterion_id": "FACT-HOURS", "criterion_version": "1.0.0" } ],\n    "metadata": { "language": "ko", "source": "직접 작성", "tags": [] }\n  } ]\n}')}`);
  item('운영', 'faq', '자주 묻는 질문', `
    <h4>샘플 '준비 안 됨' 지속</h4><ul><li>사유 확인 필요</li><li>가장 흔한 이유: 연결한 기준이 아직 <b>초안</b>이거나, 기준이 요구하는 필수 채점참고정보가 문항 값에도 데이터셋 공통 값에도 없는 경우</li></ul>
    <h4>HTTP 200인데 '대상 오류' 표시</h4><ul><li>연결 설정에서 필수 출력으로 지정한 값(text·structured)이 응답 매핑 경로에 없는 경우</li><li>[연결 시험]으로 매핑한 출력 유무 확인</li></ul>
    <h4>통과율 '산출 불가' 표시</h4><ul><li>통과·실패 판정이 하나도 없는 경우(모두 검토 필요·판정 불가·오류·미실행)</li><li>0%와 다름</li></ul>
    <h4>LLM 판정의 '검토 필요' 전환</h4><ul><li>채점 모델이 실제 출력에 없는 문장을 근거로 든 경우</li><li>사유 끝의 원래 판정을 사람이 확인 필요</li></ul>
    <h4>중지 후 '결과 불명' 발생</h4><ul><li>이미 보낸 요청에 취소를 전송했지만 외부 서비스의 실제 처리 중단 여부 확인 불가</li><li>그 시도의 판정은 '미실행'</li></ul>
    <h4>데모 결과의 실제 통계 포함 여부</h4><ul><li>포함 불가</li><li>데모는 모의 대상·모의 채점기 결과라 항상 '데모'로 표시, 실제 사용량·통계에서 제외</li></ul>`);

  const GROUPS = [...new Set(M.map((m) => m.group))];
  function renderManual(el, id, ctx) {
    const cur = M.find((m) => m.id === id) || M[0], i = M.indexOf(cur), prev = M[i - 1], next = M[i + 1];
    el.innerHTML = `<div class="ev ev-man">
      <aside class="ev-man-side" aria-label="매뉴얼 목차">${GROUPS.map((g) => `<div class="g">${g}</div>${M.filter((m) => m.group === g).map((m) => `<a href="#manual/${m.id}" data-m="${m.id}" class="${m === cur ? 'on' : ''}"${m === cur ? ' aria-current="page"' : ''}>${m.title}</a>`).join('')}`).join('')}</aside>
      <article class="ev-card ev-man-body">
        <select class="ev-man-select" aria-label="매뉴얼 항목">${GROUPS.map((g) => `<optgroup label="${g}">${M.filter((m) => m.group === g).map((m) => `<option value="${m.id}" ${m === cur ? 'selected' : ''}>${m.title}</option>`).join('')}</optgroup>`).join('')}</select>
        <div class="crumb muted">매뉴얼 › ${cur.group}</div><h2>${cur.title}</h2><div class="ev-man-text">${cur.body}</div>
        <nav class="ev-man-nav">${prev ? `<button data-m="${prev.id}">← ${prev.title}</button>` : '<span></span>'}${next ? `<button data-m="${next.id}">${next.title} →</button>` : '<span></span>'}</nav>
      </article></div>`;
    el.querySelectorAll('[data-m]').forEach((a) => a.onclick = (e) => { e.preventDefault(); ctx.open(a.dataset.m); });
    el.querySelector('.ev-man-select').onchange = (e) => ctx.open(e.target.value);
  }

  window.EvalGuide = { renderHome, renderManual, ITEMS: M };
})();
