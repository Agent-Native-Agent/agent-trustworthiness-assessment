// diagrams.js — 이 발표의 다이어그램. 그림 하나 = 함수 하나, 캔버스 1200×540(R) 기준.
// 규칙(자세히는 references/diagram-grammar.md):
//   · 도형을 먼저 s 에, 연결선은 w 에 모아 마지막에 s + w — 화살표가 도형에 가리지 않는다.
//   · 연결선은 W(도형, 변, 도형, 변) — 변의 가운데에서 나가고 들어간다. 마주 보는 변이 한 줄이면 직선, 아니면 곡선.
//   · 이름표(t)는 선 가운데 위(ty 기본 -12). 겹치면 tx/ty 로 옮기고, 다시 찍어 본다.
DK.def('overview', (K) => {
  const { T, B, C, F, N, W, bx, bc, BB, chipsC, lbl, R } = K;
  K.id('ov'); let s = '', w = '';
  // 위: 공통 서비스 띠
  const top = bx(20, 10, 1160, 84); s += BB(top, { tone: 's', r: 14 });
  s += N(42, 32, '2') + T(60, 32, '공통 서비스 — 호출 · 사용 강제', { a: 'start', fs: 16, b: true, c: 'ta' });
  s += chipsC(600, 52, ['인증 · SSO', '권한', '감사 로그', '이벤트', 'AI 게이트웨이'], 'a', { fs: 15, h: 34, bold: true, g: 10 });
  // 가운데: 사용자 → 업무 묶음
  const u = bc(110, 300, 60); s += C(u.cx, u.cy, u.r, '사용자', '담당자', 'n');
  const fr = bx(260, 160, 600, 270); s += F(fr.x, fr.y, fr.w, fr.h, '업무 ANA', 'o', { fs: 15 });
  const dash = bx(290, 200, 250, 90), ag = bx(580, 200, 250, 90), data = bx(290, 320, 540, 80);
  s += BB(dash, { tone: 's', title: '대시보드', sub: '보기 · 승인' });
  s += BB(ag, { tone: 'n', title: '코딩 에이전트', sub: '런타임' });
  s += BB(data, { tone: 'm', title: '업무 데이터 · 스킬 · API', sub: '이 ANA가 소유' });
  const other = bx(940, 220, 220, 80); s += BB(other, { tone: 's', title: '다른 ANA', sub: '재무 · 인프라' });
  // 아래: 공통 의미 기준
  const bot = bx(20, 460, 1160, 64); s += BB(bot, { tone: 'm', r: 14, title: '공통 의미 기준 — 개념 · ID · 계약', fs: 16 });
  // 연결선(맨 나중)
  w += W(u, 'r', dash, 'l', { k: 'c', both: true, t: '보기 · 대화', tx: -34, ty: -18 });
  w += W(dash, 'r', ag, 'l', { k: 'c', t: '지시' });
  w += W(ag, 'b', data, 't', { k: 'c', kb: (705 - 290) / 540, both: true }); // 위아래 변의 x 를 맞추면 곧은 선
  w += W(fr, 'r', other, 'l', { k: 'c', both: true, t: '직접 연계', ka: 0.35 });
  w += W(fr, 't', top, 'b', { k: 'a', kb: (560 - 20) / 1160, t: '사용 강제', tx: 44 });
  w += W(fr, 'b', bot, 't', { k: 'o', dash: true, kb: (560 - 20) / 1160, t: '참조 · 매핑', tx: 50, ty: 2 });
  s += lbl(1170, 446, '점선 = 참조', { a: 'end', c: 'tw' });
  return R('ov', s + w, '전체 구조: 사용자가 업무 ANA의 대시보드와 대화하고, 코딩 에이전트가 실행한다. ANA는 다른 ANA와 직접 연계하며, 위의 공통 서비스를 반드시 쓰고 아래 공통 의미 기준을 참조한다.');
});
