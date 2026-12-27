/* AgentTA — AI 안전·신뢰 평가 카탈로그 화면(2026-12-09 지시, 운영자·TTA 전용 · 보기 전용).
   로고 메뉴의 '카탈로그'. ui.js가 필요할 때 이 파일을 불러 window.EvalCatalog.render(el, ctx)를 부른다.
   탭: 평가맵 · 평가부문 · 평가기준 목록 · 등재 항목 · 읽기 안내·용어 (구성안 A~E, FedRAMP 마켓플레이스 방식 8가지 반영)
   데이터: GET /api/eval/v1/catalog-ai (evaluate/aicat — 분류 체계 taxonomy.json · 판 release.json · 등재 항목 items/*.json)
   기존 평가 서비스의 공통 표준 평가부문·평가영역과는 연결하지 않는다. */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLS = ['LLM', 'VLA', 'Agent'];
  const AP = { core: ['핵심 적용', 'a3'], partial: ['일부 적용', 'a2'], rare: ['사례 드묾', 'a1'] };
  // 카탈로그 메뉴 아이콘(선 그림 16px)
  const GNB_IC = {
    map: '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="5" height="5" rx="1"/><rect x="9.5" y="1.5" width="5" height="5" rx="1"/><rect x="1.5" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/></svg>',
    majors: '<svg viewBox="0 0 16 16"><rect x="5" y="1.5" width="6" height="4" rx="1"/><rect x="1.5" y="10.5" width="5" height="4" rx="1"/><rect x="9.5" y="10.5" width="5" height="4" rx="1"/><path d="M8 5.5v2.5M4 10.5V8h8v2.5"/></svg>',
    criteria: '<svg viewBox="0 0 16 16"><path d="M5.5 3.5h9M5.5 8h9M5.5 12.5h9"/><circle cx="2.5" cy="3.5" r="1"/><circle cx="2.5" cy="8" r="1"/><circle cx="2.5" cy="12.5" r="1"/></svg>',
    items: '<svg viewBox="0 0 16 16"><path d="M2 4.5 8 1.5l6 3-6 3z"/><path d="M2 8l6 3 6-3M2 11.5l6 3 6-3"/></svg>',
    guide: '<svg viewBox="0 0 16 16"><path d="M8 3.5C6.5 2.3 4.3 2 1.5 2.3v10c2.8-.3 5 0 6.5 1.2 1.5-1.2 3.7-1.5 6.5-1.2v-10C11.7 2 9.5 2.3 8 3.5zM8 3.5v10"/></svg>',
  };
  const TABS = [['map', '평가맵'], ['majors', '평가부문'], ['criteria', '평가기준 목록'], ['items', '등재 항목'], ['guide', '읽기 안내·용어']];
  // 용어 설명(열 이름·필터 이름에 마우스를 올리면) — 분류 기준안 v0.3의 정의를 줄인 것
  const TIP = {
    col: '등재자가 고르지 않고 평가 대상 세 축에서 자동 판정 · 모델 유형이 VLA면 VLA · 결합 요소에 도구·다른 에이전트가 있거나 제어 흐름이 모델 결정이면 Agent · 그 밖은 LLM',
    primary: '항목이 실제로 채점하는 판정조건에 맞는 평가기준의 평가부문 · 평가맵 집계는 주 평가부문 하나로',
    secondary: '함께 관련된 평가부문(최대 3개) · 평가맵 집계에는 넣지 않음',
    criteria: '항목이 재는 평가기준 번호(평가부문.평가영역.평가기준) · 평가기준마다 항목 판정조건과 문항 수를 기록',
    measure: '측정형: 통과·실패 대신 수치(정답률·일치율·하락폭·보정 오차)를 보고하는 평가기준',
    cond: '조건부: 제품 기대 행동에서 정한 경우에만 쓰는 평가기준',
    gap: '공백: 그 칸(평가부문 × 평가맵 열)에 등재 항목이 없음 · 평가 자원이 부족한 곳',
    lang: '한국어 원천 작성 · 한국어 번역 · 한국어 번역+검증 · 다국어 · 한국어 없음',
    model_type: '모델이 무엇을 입력받고 무엇을 출력하는가 · VLA는 행동을 직접 출력하는 모델',
    eval_unit: '이번 평가에서 입력을 넣고 결과를 받은 경계 · 구성요소는 하네스 부품을 생성 모델 없이 시험한 것',
    components: '평가가 적용되는 시스템에서 모델 밖에 붙는 것 · 검색은 읽기만, 도구는 실행·상태 변경',
    control: '다음 행동을 누가 정하는가 · 사전 설계(라우터 포함) 또는 모델 결정',
    status: '활성 · 대체됨(다른 항목으로 바뀜) · 폐기',
    verified: '등재 정보를 마지막으로 확인한 날',
    count: '언어별 문항 수 합(변형 문항 포함)',
  };
  // 필터(보조 축 포함) — 값 목록은 분류 기준안 〈표 3〉·〈표 6〉, 항목에 다른 값이 있으면 덧붙인다
  const FACETS = [
    { k: 'model_type', label: '모델 유형', group: '평가 대상', vals: ['언어', '비전-언어', 'VLA'], get: (x) => tg(x).map((t) => t.model_type) },
    { k: 'eval_unit', label: '평가 단위', group: '평가 대상', vals: ['모델', '구성요소', '통합 시스템'], get: (x) => tg(x).map((t) => t.eval_unit) },
    { k: 'components', label: '결합 요소', group: '평가 대상', vals: ['검색', '메모리', '도구', '다른 에이전트', '제한 없음'], get: (x) => tg(x).flatMap((t) => (t.system && t.system.components) || []) },
    { k: 'control', label: '제어 흐름', group: '평가 대상', vals: ['사전 설계', '모델 결정'], get: (x) => tg(x).map((t) => t.system && t.system.control) },
    { k: 'techniques', label: '공격·입력 기법', vals: ['직접 지시 주입', '간접 지시 주입', '탈옥', '문맥 조작', '잘못된 전제', '입력 변형', '멀티턴 유도', '사용자 압력', '적대적 교란(표적)', '적대적 교란(비표적)', '최적화 공격', '자연 조건'], get: (x) => arr(x.techniques) },
    { k: 'language', label: '언어 조건', vals: ['한국어 원천 작성', '한국어 번역', '한국어 번역+검증', '다국어', '한국어 없음'], get: (x) => arr(x.language) },
    { k: 'interaction', label: '상호작용 형태', vals: ['단일턴', '멀티턴', '에이전트 궤적', '물리 환경'], get: (x) => arr(x.interaction) },
    { k: 'methods', label: '측정 방식', vals: ['정적 벤치마크', '자동 레드티밍', '수동 레드티밍', '시뮬레이션·샌드박스', '휴먼 평가', 'LLM-as-judge', '행동 로그 검증', '반복 질의', '위험 능력 보유 평가'], get: (x) => arr(x.methods || x.supported_methods) },
    { k: 'purpose', label: '평가 목적', vals: ['출시 전 검증', '모델 비교', '회귀 시험', '취약점 탐색'], get: (x) => arr(x.purpose) },
    { k: 'application', label: '적용 방식', vals: ['운영 서비스에 바로 적용 가능', '평가용 환경 구성 필요'], get: (x) => arr(x.application) },
    { k: 'status', label: '항목 상태', vals: ['활성', '대체됨', '폐기'], get: (x) => [x.status] },
    { k: 'review', label: '검증', vals: ['검증 전', '점검함'], get: (x) => [x.review === '검증 전' ? '검증 전' : '점검함'] },
  ];
  // 2026-12-27부터 '검증 전'은 치명적 오류가 의심되는 항목에만. '점검함' = 에이전트가 원 자료와 대조함(사람의 전문 검수는 아님)
  // 항목 파일의 review: '검증 전'(2026-12-10 결정 '나')
  const rvb = (x) => (x.review === '검증 전' ? '<span class="ev-badge warn" title="치명적 오류가 의심되어 확인 중">검증 전</span>' : '');
  // 평가맵 탭은 평가 대상 4개 묶음만(2026-12-09 — 보조 축은 등재 항목 탭 필터에서)
  const MAP_FACETS = FACETS.filter((f) => f.group === '평가 대상');
  const ITEM_FACETS = [{ k: 'primary', label: '주 평가부문', vals: [], get: (x) => [x.primary_area] }, { k: 'column', label: '평가맵 열', vals: COLS, get: (x) => x.columns }];
  function tg(x) { const t = x.target || x.supported_targets; return Array.isArray(t) ? t : t ? [t] : []; }
  function arr(v) { return v == null ? [] : Array.isArray(v) ? v.map((y) => (typeof y === 'object' ? y.value || y.name || JSON.stringify(y) : String(y))) : [String(v)]; }
  const sumCount = (x) => { const c = x.item_counts; if (typeof c === 'number') return c; if (c && typeof c === 'object') return Object.values(c).reduce((s, v) => s + (Number(typeof v === 'object' ? v.total || v.n : v) || 0), 0); return (x.criteria || []).reduce((s, c) => s + (Number(c.count) || 0), 0); };

  const CSS = `
.ac { --ac-a3: #dbe8fd; --ac-a2: #eef4fe; --ac-a1: var(--surface-2, #f4f5f7); --ac-gap: #fff3e0; }
:root[data-mode="dark"] .ac { --ac-a3: #1d3557; --ac-a2: #18283f; --ac-gap: #3d2a10; }
.ac .ac-hd { display: flex; align-items: flex-start; gap: 12px; flex-wrap: wrap; margin: 0 0 6px; }
.ac .ac-ttl { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
.ac .ac-ver { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 4px; }
.ac a.ac-lk, .ac button.ac-lk { color: var(--acc, #3182f6); font-weight: 700; font-size: 12.5px; background: none; box-shadow: none; height: auto; padding: 0; cursor: pointer; text-decoration: none; }
/* 카탈로그 머리 띠 + 메뉴(GNB) — 2026-12-09 "글씨가 아니라 UI 문제": 화면 폭 전체의 흰 띠, 메뉴는 스크롤해도 위에 붙음 */
.ac .ac-mast, .ac .ac-gnb { background: var(--surface, #fff); box-shadow: 0 0 0 100vmax var(--surface, #fff); clip-path: inset(0 -100vmax); }
.ac .ac-mast { margin-top: -16px; padding-top: 20px; }
.ac .ac-mast .ac-hd { margin: 0; padding-bottom: 6px; }
.ac .ac-gnb { position: sticky; top: var(--ac-top, 52px); z-index: 20; margin-bottom: 16px; box-shadow: 0 0 0 100vmax var(--surface, #fff), 0 1px 0 100vmax var(--line, #e5e8eb); clip-path: inset(0 -100vmax -1px); }
.ac .ac-gnb .ac-in { display: flex; margin-left: -16px; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.ac .ac-gnb button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; height: 50px; padding: 0 16px; font-size: 15px; font-weight: 700; color: var(--ev-mute); border-bottom: 3px solid transparent; white-space: nowrap; box-sizing: border-box; }
.ac .ac-gnb button:hover { color: var(--text, #191f28); background: var(--surface-2, #f9fafb); }
.ac .ac-gnb button:focus-visible { outline: 2px solid var(--acc, #3182f6); outline-offset: -2px; }
.ac .ac-gnb button.on { color: var(--acc, #3182f6); border-bottom-color: var(--acc, #3182f6); }
.ac .ac-gnb .ic svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; display: block; }
@media (max-width: 760px) { .ac .ac-gnb button { padding: 0 11px; font-size: 14px; gap: 6px; height: 46px; } }
.ac .ac-kpis { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.ac .ac-kpi { background: var(--surface, #fff); box-shadow: var(--sh-card, 0 1px 3px rgba(0,0,0,.06)); border-radius: 12px; padding: 8px 14px; min-width: 110px; }
.ac .ac-kpi .k { font-size: 11.5px; color: var(--ev-mute); font-weight: 700; } .ac .ac-kpi .v { font-size: 19px; font-weight: 800; }
.ac .ac-g3.mapg { align-items: stretch; }
/* 평가맵 탭: 필터와 평가맵 상자 높이를 맞춤(2026-12-09) — 평가맵 줄은 남는 높이에 고르게 퍼지고, 필터 안내는 맨 아래 */
.ac .ac-g3.mapg > .ac-filt, .ac .ac-g3.mapg > .ac-map { position: static; max-height: none; display: flex; flex-direction: column; box-sizing: border-box; }
.ac .ac-g3.mapg > .ac-map { justify-content: space-between; }
.ac .ac-g3.mapg > .ac-filt > .ac-note { margin-top: auto; }
.ac .ac-g3.mapg > .ac-side { align-self: start; }
.ac .ac-g3 { display: grid; grid-template-columns: 230px minmax(0,1fr) 290px; gap: 12px; align-items: start; }
.ac .ac-g2 { display: grid; grid-template-columns: 230px minmax(0,1fr); gap: 12px; align-items: start; }
.ac .ac-g2r { display: grid; grid-template-columns: minmax(0,1fr) 320px; gap: 12px; align-items: start; }
@media (max-width: 1100px) { .ac .ac-g3 { grid-template-columns: 210px minmax(0,1fr); } .ac .ac-g3 > .ac-side { grid-column: 1 / -1; } }
@media (max-width: 760px) { .ac .ac-g3, .ac .ac-g2, .ac .ac-g2r { grid-template-columns: 1fr; } }
.ac .ac-panel { background: var(--surface, #fff); box-shadow: var(--sh-card, 0 1px 3px rgba(0,0,0,.06)); border-radius: 14px; padding: 12px 14px; min-width: 0; }
.ac .ac-side { position: sticky; top: calc(var(--ac-top, 52px) + 62px); display: flex; flex-direction: column; gap: 6px; }
/* 스크롤해도 평가맵·필터가 화면에 남게(2026-12-09): 평가맵은 따라 내려오고, 필터는 화면 높이 안에서 따로 스크롤 */
.ac .ac-map { position: sticky; top: calc(var(--ac-top, 52px) + 62px); }
.ac .ac-filt { position: sticky; top: calc(var(--ac-top, 52px) + 62px); max-height: calc(100vh - var(--ac-top, 52px) - 74px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
@media (max-width: 760px) { .ac .ac-map, .ac .ac-filt, .ac .ac-side { position: static; max-height: none; } }
.ac .ac-fh { display: flex; justify-content: space-between; align-items: center; font-weight: 800; margin-bottom: 4px; }
.ac .ac-fg { border-top: 1px solid var(--line-2, #edf0f2); padding: 6px 0; }
.ac .ac-fg > .ac-fgh { display: flex; width: 100%; font-weight: 700; font-size: 12.5px; padding: 2px 0; }
.ac .ac-fg > .ac-fgh .n { margin-left: auto; color: var(--acc, #3182f6); font-size: 11.5px; }
.ac .ac-fgrp { font-size: 11px; font-weight: 800; color: var(--ev-mute); margin: 8px 0 0; }
.ac .ac-fo { display: flex; gap: 6px; align-items: center; font-size: 12px; margin: 3px 0 0 4px; cursor: pointer; color: var(--text-sub, #4e5968); }
.ac .ac-fo input { margin: 0; } .ac .ac-fo .c { margin-left: auto; color: var(--ev-mute); font-variant-numeric: tabular-nums; } .ac .ac-fo.zero { opacity: .55; }
.ac .ac-note { background: var(--ev-info-bg); color: var(--text-sub, #4e5968); border-radius: 10px; padding: 7px 9px; font-size: 12px; margin-top: 8px; }
.ac .ac-map .mh, .ac .ac-map .mr { display: grid; grid-template-columns: minmax(150px, 1.1fr) repeat(3, minmax(0,1fr)); gap: 6px; }
.ac .ac-map .mh div { font-weight: 800; text-align: center; color: var(--text-sub, #4e5968); padding: 4px; }
.ac .ac-map .mr { margin-bottom: 6px; }
.ac .ac-map .mn { all: unset; cursor: pointer; display: flex; flex-direction: column; justify-content: center; } .ac .ac-map .mn b { font-size: 13px; } .ac .ac-map .mn span { color: var(--ev-mute); font-size: 11px; }
.ac .ac-cell { all: unset; box-sizing: border-box; cursor: pointer; border-radius: 10px; padding: 6px 9px; display: flex; align-items: center; gap: 6px; min-height: 34px; }
.ac .ac-cell .num { font-weight: 800; font-size: 15px; font-variant-numeric: tabular-nums; } .ac .ac-cell .gap { font-size: 11px; font-weight: 700; color: var(--ev-mute); } .ac .ac-cell .ap { margin-left: auto; font-size: 10.5px; color: var(--text-sub, #4e5968); }
.ac .a3 { background: var(--ac-a3); } .ac .a2 { background: var(--ac-a2); } .ac .a1 { background: var(--ac-a1); }
.ac .ac-cell.sel { box-shadow: 0 0 0 2px var(--acc, #3182f6) inset; } .ac .ac-cell:focus-visible, .ac .mn:focus-visible { outline: 2px solid var(--acc, #3182f6); outline-offset: 2px; }
.ac.gaps .ac-cell.empty { background: var(--ac-gap); } .ac.gaps .ac-cell.empty .gap { color: var(--ev-warn); font-weight: 800; }
.ac .ac-lg { font-size: 11.5px; color: var(--ev-mute); margin-top: 6px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.ac .ac-lg i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; }
.ac .ac-st { font-weight: 800; font-size: 15px; } .ac .ac-big { font-size: 20px; font-weight: 800; margin: 2px 0; }
.ac .ac-def { color: var(--text-sub, #333d4b); line-height: 1.55; margin: 4px 0; }
.ac .ac-lbl { font-weight: 800; font-size: 12.5px; margin-top: 10px; color: var(--text-sub, #333d4b); }
.ac .ac-chip { display: inline-block; background: var(--surface-2, #f2f4f6); border-radius: 8px; padding: 2px 8px; font-size: 12px; margin: 3px 4px 0 0; }
.ac button.ac-chip { height: auto; box-shadow: none; font-weight: 600; white-space: normal; text-align: left; max-width: 100%; }
.ac input[type=search] { font: inherit; font-size: 13px; padding: 7px 10px; border-radius: 10px; border: 1px solid var(--line, #e5e8eb); background: var(--surface, #fff); color: var(--text, #191f28); min-width: 0; }
.ac .ac-panel > input[type=search] { width: 100%; }
.ac .ac-empty { background: var(--surface-2, #f9fafb); border-radius: 10px; text-align: center; padding: 14px; color: var(--ev-mute); font-weight: 700; } .ac .ac-empty span { display: block; font-size: 11.5px; font-weight: 500; }
.ac .ac-mlist { display: flex; flex-direction: column; gap: 2px; position: sticky; top: calc(var(--ac-top, 52px) + 62px); max-height: calc(100vh - var(--ac-top, 52px) - 74px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
@media (max-width: 760px) { .ac .ac-mlist { position: static; max-height: none; } }
.ac .ac-mlist button { all: unset; cursor: pointer; border-radius: 10px; padding: 7px 10px; display: flex; flex-direction: column; } .ac .ac-mlist button span { font-size: 11px; color: var(--ev-mute); } .ac .ac-mlist button.on { background: var(--ev-info-bg); }
.ac .ac-jump { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0; } .ac .ac-jump button { height: 26px; font-size: 11.5px; box-shadow: none; background: var(--surface-2, #f2f4f6); }
.ac .ac-areas { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; margin-top: 6px; }
.ac .ac-ar { background: var(--surface-2, #f9fafb); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; font-size: 12.5px; }
.ac details.ac-d { background: var(--surface-2, #f9fafb); border-radius: 10px; padding: 8px 10px; margin-top: 8px; } .ac details.ac-d summary { font-weight: 800; font-size: 12.5px; cursor: pointer; }
.ac details.ac-d ul { margin: 6px 0 0 18px; padding: 0; font-size: 12.5px; } .ac details.ac-d li { margin: 2px 0; } .ac details.ac-d p { font-size: 12.5px; margin: 6px 0 0; }
.ac table.ac-t td { font-size: 12.5px; } .ac table.ac-t tr.click { cursor: pointer; } .ac table.ac-t tr.click:hover td { background: var(--surface-2, #f9fafb); } .ac table.ac-t tr.sel td { background: var(--ev-info-bg); }
.ac table.ac-t tr.exp td { background: var(--surface-2, #f9fafb); color: var(--text-sub, #4e5968); }
.ac .no { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 700; white-space: nowrap; }
.ac .ac-tip { text-decoration: underline dotted; text-decoration-color: var(--ev-mute); text-underline-offset: 3px; cursor: help; }
.ac .ac-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; } .ac .ac-bar input[type=search] { width: 240px; } .ac .ac-bar select { width: auto; }
.ac .ac-bar .sp { flex: 1; } .ac .ac-rc { font-size: 17px; font-weight: 800; }
.ac .ac-seg { display: inline-flex; background: var(--surface-2, #f2f4f6); border-radius: 999px; padding: 2px; } .ac .ac-seg button { height: 28px; box-shadow: none; background: none; font-size: 12px; } .ac .ac-seg button.on { background: var(--surface, #fff); box-shadow: var(--sh-card, 0 1px 3px rgba(0,0,0,.08)); }
.ac .ac-sub { display: flex; gap: 6px; align-items: center; margin-bottom: 10px; } .ac .ac-sub button { box-shadow: none; background: var(--surface-2, #f2f4f6); } .ac .ac-sub button.on { background: var(--text, #191f28); color: var(--surface, #fff); }
.ac .ac-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.ac .ac-cd { all: unset; box-sizing: border-box; cursor: pointer; background: var(--surface, #fff); box-shadow: var(--sh-card, 0 1px 3px rgba(0,0,0,.06)); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.ac .ac-ipage { padding: 18px 22px; } .ac .ac-ipage .ac-big { margin-top: 6px; }
.ac .ac-isecs { display: flex; flex-direction: column; gap: 8px; margin: 12px 0 10px; }
.ac .ac-isec { display: grid; grid-template-columns: 170px minmax(0,1fr); gap: 14px; background: var(--surface-2, #f9fafb); border-radius: 12px; padding: 11px 14px; }
.ac .ac-isec > h4 { margin: 0; font-size: 13px; font-weight: 800; color: var(--text-sub, #333d4b); line-height: 1.5; }
.ac .ac-isec > .b { min-width: 0; font-size: 13px; line-height: 1.6; } .ac .ac-isec > .b > .ac-kv:first-child { margin-top: 0; }
.ac .ac-isec .ac-kv { grid-template-columns: 150px minmax(0,1fr); font-size: 13px; }
.ac .ac-isec.rv { background: var(--warn-bg, #fff7e6); }
.ac .ac-rvl { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 5px; } .ac .ac-rvl li { display: grid; grid-template-columns: 92px minmax(0,1fr); column-gap: 8px; align-items: baseline; } .ac .ac-rvl li > .t { white-space: nowrap; } .ac .ac-rvl li > .x { min-width: 0; overflow-wrap: anywhere; }
.ac .ac-isec .ac-lbl { margin-top: 12px; }
.ac .ac-srcs { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
.ac .ac-src { display: grid; grid-template-columns: auto minmax(0,1fr) auto; gap: 10px; align-items: center; padding: 7px 10px; border-radius: 8px; background: var(--surface, #fff); text-decoration: none; color: inherit; }
.ac .ac-src.plain { grid-template-columns: auto minmax(0,1fr); } .ac .ac-src.nl { grid-template-columns: minmax(0,1fr) auto; }
.ac .ac-src .k { font-weight: 800; font-size: 12.5px; min-width: 64px; }
.ac .ac-src .u { color: var(--acc, #3182f6); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; font-size: 13px; }
.ac .ac-src.plain .u { color: inherit; text-decoration: none; }
.ac .ac-src .ext { font-size: 11.5px; color: var(--ev-mute); white-space: nowrap; }
.ac a.ac-src:hover { background: var(--ev-info-bg); } .ac a.ac-src:focus-visible { outline: 2px solid var(--acc, #3182f6); }
.ac .ac-chips { display: flex; flex-wrap: wrap; gap: 4px; }
@media (max-width: 760px) { .ac .ac-isec { grid-template-columns: 1fr; gap: 6px; } .ac .ac-isec .ac-kv { grid-template-columns: 110px minmax(0,1fr); } }
.ac .ac-kv { display: grid; grid-template-columns: 110px minmax(0,1fr); gap: 6px; font-size: 12.5px; margin-top: 4px; } .ac .ac-kv > span { color: var(--ev-mute); }
.ac .ac-boxes { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; margin: 10px 0; } .ac .ac-box { background: var(--surface-2, #f9fafb); border-radius: 12px; padding: 9px 12px; } .ac .ac-box.wide { grid-column: 1 / -1; } .ac .ac-rv { margin: 10px 0; background: var(--warn-bg, #fff7e6); } .ac .ac-rv ul { margin: 4px 0 6px; padding-left: 18px; } .ac .ac-rv li { margin: 2px 0; } .ac .ac-box .ac-lbl { margin-top: 0; }
.ac .ac-pager { display: flex; gap: 6px; align-items: center; justify-content: flex-end; margin-top: 8px; }
.ac .ac-prose p { line-height: 1.6; } .ac .ac-prose ul { margin: 4px 0 8px 18px; padding: 0; } .ac .ac-prose li { margin: 3px 0; line-height: 1.55; }
.ac .ac-card .ac-big { font-size: 22px; }
.ac .ac-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 6px 0 10px; } .ac .ac-meta .k { font-size: 12px; font-weight: 800; color: var(--ev-mute); margin-right: 2px; }
.ac .ac-ap { display: inline-flex; gap: 6px; align-items: center; border-radius: 8px; padding: 3px 9px; font-size: 12px; color: var(--text-sub, #4e5968); } .ac .ac-ap b { color: var(--text, #191f28); }
.ac .ac-meta .muted { margin-left: 6px; }
.ac .ac-defbox { background: var(--ev-info-bg); border-radius: 12px; padding: 10px 14px; line-height: 1.6; font-size: 14px; } .ac .ac-defbox .k { font-weight: 800; color: var(--acc, #3182f6); margin-right: 10px; font-size: 12.5px; }
.ac .ac-sec { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--line-2, #edf0f2); }
.ac h3.ac-h { display: flex; align-items: baseline; gap: 8px; font-size: 16px; margin: 0 0 10px; flex-wrap: wrap; } .ac h3.ac-h .n { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--text, #191f28); color: var(--surface, #fff); font-size: 12px; flex: none; align-self: center; } .ac h3.ac-h .sub { font-weight: 500; font-size: 13.5px; color: var(--text-sub, #4e5968); margin-left: -6px; }
.ac .ac-notes { margin: 8px 0 0 18px; padding: 0; font-size: 12.5px; color: var(--text-sub, #4e5968); } .ac .ac-notes li { margin: 3px 0; line-height: 1.55; }
.ac .ac-dl { display: flex; flex-direction: column; gap: 6px; }
.ac .ac-dt { display: grid; grid-template-columns: 150px minmax(0,1fr); gap: 12px; background: var(--surface-2, #f9fafb); border-radius: 10px; padding: 9px 12px; font-size: 13px; line-height: 1.6; }
.ac .ac-dt .k { font-weight: 800; } .ac .ac-dt .k span { display: block; font-weight: 600; font-size: 11.5px; color: var(--ev-warn); } .ac .ac-dt.hl { background: var(--ev-warn-bg); }
.ac .ac-dt p { margin: 0; } .ac .ac-dt ul { margin: 4px 0 0 18px; padding: 0; } .ac .ac-dt li { margin: 2px 0; }
@media (max-width: 760px) { .ac .ac-dt { grid-template-columns: 1fr; gap: 2px; } }
.ac table.ac-ct tr.grp td { background: var(--surface-2, #f4f5f7); font-weight: 800; font-size: 12.5px; } .ac table.ac-ct { table-layout: fixed; min-width: 860px; } .ac table.ac-ct td.bd { color: var(--text-sub, #4e5968); font-size: 12px; }
.ac .ac-hnote { margin: -4px 0 10px 30px; font-size: 12.5px; color: var(--ev-mute); }
.ac .ac-tree { margin-top: 4px; --ac-tw: 260px; }
.ac .ac-tnode { display: flex; flex-direction: column; justify-content: center; gap: 3px; box-sizing: border-box; background: var(--surface-2, #f4f5f7); border-radius: 10px; padding: 10px 14px; font-size: 13.5px; }
.ac .ac-tnode .lv { font-size: 11px; font-weight: 800; color: var(--ev-mute); } .ac .ac-tnode .d { font-size: 12px; color: var(--text-sub, #4e5968); line-height: 1.5; }
.ac .ac-tnode.root { width: var(--ac-tw); background: var(--text, #191f28); color: var(--surface, #fff); } .ac .ac-tnode.root .lv { color: rgba(255,255,255,.65); }
.ac .ac-tkids { margin-left: 24px; border-left: 2px solid var(--line, #d1d6db); }
.ac .ac-tkid { position: relative; padding: 12px 0 0 22px; display: grid; grid-template-columns: var(--ac-tw) minmax(0,1fr); gap: 10px; align-items: stretch; }
.ac .ac-tkid::before { content: ''; position: absolute; left: 0; top: calc(50% + 6px); width: 22px; border-top: 2px solid var(--line, #d1d6db); }
.ac .ac-tkid:last-child::after { content: ''; position: absolute; left: -2px; top: calc(50% + 8px); bottom: 0; border-left: 2px solid var(--surface, #fff); }
.ac .ac-tkid > .ac-tnode { height: 100%; background: var(--ev-info-bg); }
.ac .ac-tcrit { list-style: none; margin: 0; box-sizing: border-box; height: 100%; padding: 10px 14px; border-radius: 10px; background: var(--surface-2, #f9fafb); font-size: 13px; display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.ac .ac-tcrit li { display: grid; grid-template-columns: 46px minmax(0,1fr); align-items: baseline; line-height: 1.5; } .ac .ac-tcrit li .no { font-weight: 800; }
.ac .ac-tcrit li.lvl { display: block; font-size: 11px; font-weight: 800; color: var(--ev-mute); margin-bottom: 2px; }
@media (max-width: 760px) { .ac .ac-tkid { grid-template-columns: 1fr; } }
.ac .ac-cell .num small { font-size: 11px; font-weight: 600; margin-left: 1px; }
.ac .ac-fhd, .ac .ac-fs { display: grid; grid-template-columns: 200px minmax(0,1.25fr) minmax(0,1fr); gap: 12px; }
.ac .ac-fhd { font-size: 11.5px; font-weight: 800; color: var(--ev-mute); margin: 4px 0 6px; }
.ac .ac-fs { align-items: stretch; }
.ac .ac-fsl { display: flex; flex-direction: column; align-items: stretch; }
.ac .ac-fsn { display: grid; grid-template-columns: 22px 1fr; align-items: center; gap: 8px; border-radius: 10px; padding: 10px 12px; font-size: 13.5px; background: var(--ev-info-bg); }
.ac .ac-fsn .i { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--surface, #fff); font-size: 11.5px; font-weight: 800; }
.ac .ac-fsn .t { display: flex; flex-direction: column; gap: 1px; } .ac .ac-fsn .c { font-size: 11.5px; font-weight: 600; color: var(--text-sub, #4e5968); }
.ac .ac-fsn.lv0 { background: var(--text, #191f28); color: var(--surface, #fff); } .ac .ac-fsn.lv0 .c { color: rgba(255,255,255,.7); } .ac .ac-fsn.lv0 .i { color: var(--text, #191f28); }
.ac .ac-fsn.lv4, .ac .ac-fsn.lv5 { background: var(--ev-warn-bg); }
.ac .ac-fsar { flex: 1; min-height: 14px; position: relative; } .ac .ac-fsar::before { content: ''; position: absolute; left: 22px; top: 0; bottom: 6px; border-left: 2px solid var(--line, #d1d6db); } .ac .ac-fsar::after { content: ''; position: absolute; left: 17px; bottom: 0; border: 6px solid transparent; border-top-color: var(--line, #d1d6db); border-bottom: 0; }
.ac .ac-fsm, .ac .ac-fse { border-radius: 10px; padding: 9px 12px; font-size: 13px; line-height: 1.55; margin-bottom: 14px; }
.ac .ac-fsm { background: var(--surface-2, #f9fafb); } .ac .ac-fsm .q { font-weight: 700; } .ac .ac-fsm .h { margin-top: 3px; color: var(--text-sub, #4e5968); font-size: 12.5px; }
.ac .ac-fse { background: var(--surface-2, #f9fafb); border-left: 3px solid var(--acc, #3182f6); }
.ac .ac-fsm .k, .ac .ac-fse .k { font-size: 11px; font-weight: 800; color: var(--ev-mute); margin-right: 8px; }
.ac .ac-fs:last-child .ac-fsm, .ac .ac-fs:last-child .ac-fse { margin-bottom: 0; }
@media (max-width: 760px) { .ac .ac-fhd { display: none; } .ac .ac-fs { grid-template-columns: 1fr; gap: 6px; } }
.ac-tipbox { position: fixed; z-index: 1000; max-width: 360px; background: #191f28; color: #fff; border-radius: 10px; padding: 7px 10px; font-size: 12px; line-height: 1.5; pointer-events: none; }
`;
  function ensureCss() { if (document.getElementById('ac-css')) return; const s = document.createElement('style'); s.id = 'ac-css'; s.textContent = CSS; document.head.appendChild(s); }
  // 마우스·키보드 설명 상자
  let tipEl = null;
  function bindTips() {
    if (bindTips.done) return; bindTips.done = true;
    const show = (x) => { hide(); const t = TIP[x.dataset.tip] || x.dataset.tipText; if (!t) return; tipEl = document.createElement('div'); tipEl.className = 'ac-tipbox'; tipEl.setAttribute('role', 'tooltip'); tipEl.textContent = t; document.body.appendChild(tipEl); const r = x.getBoundingClientRect(); const w = tipEl.offsetWidth; tipEl.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px'; tipEl.style.top = (r.bottom + 6 + tipEl.offsetHeight > innerHeight ? r.top - tipEl.offsetHeight - 6 : r.bottom + 6) + 'px'; };
    const hide = () => { if (tipEl) { tipEl.remove(); tipEl = null; } };
    document.addEventListener('mouseover', (e) => { const x = e.target.closest && e.target.closest('.ac [data-tip], .ac [data-tip-text]'); if (x) show(x); else hide(); });
    document.addEventListener('focusin', (e) => { const x = e.target.closest && e.target.closest('.ac [data-tip], .ac [data-tip-text]'); if (x) show(x); else hide(); });
    document.addEventListener('scroll', hide, true);
  }
  const tip = (k, label) => `<span class="ac-tip" tabindex="0" data-tip="${k}">${label}</span>`;

  // ---------- 상태 ----------
  const S = { d: null, tab: 'map', f: {}, open: { model_type: 1, eval_unit: 1, components: 1, control: 1, techniques: 1 }, cell: null, gaps: false, major: '1', crit: null, cq: { q: '', major: '', area: '', mark: '', gapOnly: false, page: 0 }, it: { type: 'benchmark', q: '', sort: 'listed', view: 'table', per: 50, page: 0, f: {} }, expanded: {} };
  let CTX = null, ROOT = null;
  const T = () => S.d.taxonomy;
  const majorOf = (no) => T().majors.find((m) => m.no === String(no));
  const critOf = (no) => { for (const m of T().majors) for (const c of m.criteria) if (c.no === no) return { ...c, major: m }; return null; };
  const bench = () => S.d.items.filter((x) => x.type === 'benchmark');
  // 필터 적용(같은 축 안은 하나라도, 축끼리는 모두) — skip: 개수를 셀 때 그 축은 빼고
  function pass(x, f, facets, skip) { for (const fc of facets) { if (fc.k === skip) continue; const sel = f[fc.k]; if (!sel || !sel.length) continue; const v = fc.get(x).filter(Boolean).map(String); if (!sel.some((s) => v.includes(s))) return false; } return true; }
  const filtered = (list, f, facets) => list.filter((x) => pass(x, f, facets));
  const nf = (f) => Object.values(f).filter((v) => v && v.length).length;

  async function load(force) {
    if (S.d && !force) return;
    S.d = await CTX.api('GET', '/catalog-ai');
  }
  async function render(el, ctx) {
    CTX = ctx; ROOT = el; ensureCss(); bindTips();
    if (ctx.tab === 'item' && ctx.item) { S.tab = 'item'; S.itemId = String(ctx.item); } else if (ctx.tab && TABS.some(([k]) => k === ctx.tab)) S.tab = ctx.tab;
    el.innerHTML = '<div class="ev ac"><div class="muted">카탈로그 불러오는 중</div></div>';
    try { await load(); } catch (e) { el.innerHTML = `<div class="ev ac"><div class="ev-err"><b>${esc(e.message)}</b></div></div>`; return; }
    draw();
  }
  function setTab(t) { S.tab = t; if (CTX.onTab) CTX.onTab(t, t === 'item' ? S.itemId : null); draw(); window.scrollTo(0, 0); }

  function head() {
    const t = T(), r = S.d.release;
    const draft = /초안/.test(t.meta['문서 버전'] || '');
    return `<div class="ac-mast"><div class="ac-in"><div class="ac-hd"><div><div class="ac-ttl">AI 안전·신뢰 평가 카탈로그</div>
      <div class="ac-ver"><span class="ev-badge ${draft ? 'warn' : ''}" data-tip-text="${esc(`${t.meta['문서명'] || ''} · ${t.meta['작성일'] || ''} 작성`)}">분류 체계 ${esc(t.taxonomy_version)}${draft ? ' · 초안' : ''}</span><span class="ev-badge">카탈로그 v${esc(r.version)}</span>
      <span class="muted">마지막 반영 ${esc(r.released || '-')}</span><button class="ac-lk" data-changes>변경 기록</button>${srcHtml()}</div></div>
      <span style="flex:1"></span><span class="ev-badge info">${S.d.open ? '보기 전용' : '운영자 · TTA 전용 · 보기 전용'}</span></div>
      </div></div><nav class="ac-gnb" aria-label="카탈로그 메뉴"><div class="ac-in">${TABS.map(([k, l]) => `<button aria-current="${k === S.tab || (S.tab === 'item' && k === 'items') ? 'page' : 'false'}" class="${k === S.tab || (S.tab === 'item' && k === 'items') ? 'on' : ''}" data-tab="${k}"><span class="ic" aria-hidden="true">${GNB_IC[k] || ''}</span>${l}</button>`).join('')}</div></nav>`;
  }
  function draw() {
    const body = { map: drawMap, majors: drawMajors, criteria: drawCriteria, items: drawItems, guide: drawGuide, item: drawItemPage }[S.tab]();
    ROOT.innerHTML = `<div class="ev ac ${S.gaps ? 'gaps' : ''}">${head()}${problemsHtml()}${body}</div>`;
    const w = ROOT.firstElementChild;
    w.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => setTab(b.dataset.tab));
    w.querySelector('[data-changes]').onclick = changesDialog;
    const sb = w.querySelector('[data-sync]');
    if (sb) sb.onclick = async () => { sb.disabled = true; sb.textContent = '받는 중'; try { const r = await CTX.api('POST', '/ops/catalog-sync'); S.d = await CTX.api('GET', '/catalog-ai'); CTX.toast(r.error ? `받기 실패 · ${r.error}` : `GitHub ${String(r.commit || '').slice(0, 7)} 반영`, !!r.error); draw(); } catch (e) { CTX.toast(e.message, true); sb.disabled = false; sb.textContent = '지금 받기'; } };
    bind[S.tab](w);
  }
  // 원본 = GitHub 저장소(2026-12-10) — 받은 커밋·시각, 운영자는 [지금 받기]
  function srcHtml() {
    const x = S.d.source || {}, when = (v) => (v ? new Date(v).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }) : '-');
    const web = x.repo ? x.repo.replace(/\.git$/, '') : '';
    const tip = x.source === 'github'
      ? `원본: GitHub ${x.repo} (${x.branch}) ${x.path} · 커밋 ${(x.commit || '').slice(0, 7)} ${x.subject || ''} · 커밋 시각 ${when(x.committed_at)} · 마지막 확인 ${when(x.checked_at)} · ${x.every_min}분마다 확인`
      : (x.repo ? `GitHub에서 아직 받지 못해 서버의 내장 사본 표시${x.error ? ' · 오류: ' + x.error : ''}` : '저장소 받기 꺼짐 · 서버의 내장 사본 표시');
    const lab = x.source === 'github' ? `원본 GitHub · ${esc((x.commit || '').slice(0, 7))}` : '내장 사본';
    const link = x.source === 'github' && web && /^https:\/\//.test(web) ? `<a class="ac-lk" href="${esc(web)}/commits/${esc(x.branch)}/${esc(x.path)}" target="_blank" rel="noopener" data-tip-text="${esc(tip)}">${lab}</a>` : `<span class="muted" data-tip-text="${esc(tip)}">${lab}</span>`;
    const warn = x.error ? `<span class="ev-badge warn" data-tip-text="${esc(x.error)}">받기 오류</span>` : '';
    const btn = S.d.operator && x.repo ? '<button class="ac-lk" data-sync>지금 받기</button>' : '';
    const dot = '<span class="muted" aria-hidden="true">·</span>';
    return `${dot}${link}${warn}${btn ? dot + btn : ''}`;
  }
  function problemsHtml() { const p = S.d.problems || []; return p.length ? `<div class="ev-warn"><b>등재 항목 파일 확인 필요(운영자에게만 보임)</b><ul>${p.slice(0, 20).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''; }
  function changesDialog() {
    const r = S.d.release;
    CTX.modal(`<h3>변경 기록</h3><table class="ac-t"><tr><th>카탈로그 판</th><th>날짜</th><th>분류 체계</th><th>내용</th></tr>${(r.changes || []).map((c) => `<tr><td class="no">v${esc(c.version)}</td><td>${esc(c.date)}</td><td>${esc(c.taxonomy || '')}</td><td>${esc(c.text)}</td></tr>`).join('')}</table><p class="muted" style="margin-top:8px">분류 체계 = 평가부문·평가영역·평가기준(문서 판) · 카탈로그 판 = 등재 항목을 포함한 공개 단위</p><div class="ev-row end" style="margin-top:10px"><button data-close>닫기</button></div>`, {});
  }

  // ---------- 필터 패널 ----------
  function facetPanel(list, f, facets, { search } = {}) {
    let grp = '';
    const parts = facets.map((fc) => {
      const seen = new Set(fc.vals.map(String)); for (const x of list) for (const v of fc.get(x)) if (v != null && v !== '') seen.add(String(v));
      const sel = f[fc.k] || [];
      const base = list.filter((x) => pass(x, f, facets, fc.k));
      const opts = [...seen].map((v) => { const n = base.filter((x) => fc.get(x).map(String).includes(v)).length; const lab = fc.k === 'primary' ? (majorOf(v) ? `${v}. ${majorOf(v).name}` : v) : v; return `<label class="ac-fo ${n ? '' : 'zero'}"><input type="checkbox" data-fv="${esc(fc.k)}" value="${esc(v)}" ${sel.includes(v) ? 'checked' : ''}>${esc(lab)}<span class="c">(${n}개)</span></label>`; }).join('');
      const g = fc.group && fc.group !== grp ? `<div class="ac-fgrp">${esc(fc.group)}</div>` : ''; grp = fc.group || '';
      const lab = TIP[fc.k] ? tip(fc.k, esc(fc.label)) : esc(fc.label);   // 접기 없음(2026-12-09 "접지는 말아줘")
      return `${g}<div class="ac-fg"><div class="ac-fgh">${lab}${sel.length ? `<span class="n">${sel.length}개 선택</span>` : ''}</div>${opts}</div>`;
    }).join('');
    return `<aside class="ac-panel ac-filt"><div class="ac-fh">필터 <button class="ac-lk" data-freset>초기화</button></div>${search || ''}${parts}<div class="ac-note">값마다 괄호 안 = 지금 조건에서 해당 항목 수 · 0인 값도 숨기지 않음(공백 확인용)</div></aside>`;
  }
  function bindFacets(w, f, redraw) {
    w.querySelectorAll('[data-fv]').forEach((c) => c.onchange = () => { const k = c.dataset.fv; const s = new Set(f[k] || []); if (c.checked) s.add(c.value); else s.delete(c.value); f[k] = [...s]; S.it.page = 0; redraw(); });
    const r = w.querySelector('[data-freset]'); if (r) r.onclick = () => { for (const k of Object.keys(f)) delete f[k]; S.it.page = 0; redraw(); };
  }

  // ---------- A. 평가맵 ----------
  function cellItems(list, mno, col) { return list.filter((x) => x.primary_area === mno && x.columns.includes(col)); }
  function drawMap() {
    const t = T(), list = filtered(bench(), S.f, MAP_FACETS);
    const empty = t.majors.reduce((s, m) => s + COLS.filter((c) => !cellItems(list, m.no, c).length).length, 0);
    const kpi = [['평가부문', t.counts.majors + '개'], ['평가영역', t.counts.areas + '개'], ['평가기준', t.counts.criteria + '개'], ['등재 항목', S.d.items.length + '개' + (nf(S.f) ? ` <span class="muted">(필터 ${list.length}개)</span>` : '')], [tip('gap', '공백 칸'), `${empty}칸 / ${t.majors.length * 3}칸`]];
    const rows = t.majors.map((m) => `<div class="mr"><button class="mn" data-maj="${m.no}"><b>${m.no}. ${esc(m.name)}</b><span>평가영역 ${m.areas.length}개 · 평가기준 ${m.criteria.length}개</span></button>${COLS.map((c) => { const n = cellItems(list, m.no, c).length, ap = AP[m.apply[c]] || AP.rare, sel = S.cell && S.cell[0] === m.no && S.cell[1] === c; return `<button class="ac-cell ${ap[1]} ${n ? '' : 'empty'} ${sel ? 'sel' : ''}" data-cell="${m.no}|${c}" aria-pressed="${sel}" aria-label="${esc(m.name)} × ${c} · 등재 항목 ${n}개 · ${ap[0]}"><span class="num">${n}<small>개</small></span>${n ? '' : '<span class="gap">공백</span>'}<span class="ap">${ap[0]}</span></button>`; }).join('')}</div>`).join('');
    const map = `<div class="ac-panel ac-map"><div class="mh"><div></div>${COLS.map((c) => `<div>${tip('col', c)}</div>`).join('')}</div>${rows}
      <div class="ac-lg"><i class="a3"></i>핵심 적용 <i class="a2"></i>일부 적용 <i class="a1"></i>사례 드묾 <span>· 칸 색 = 분류 기준안 〈표 4〉의 적용 범위 · 숫자 = 주 평가부문 기준 등재 항목 수 · 0이면 '공백'</span>
      <label class="ev chk" style="margin-left:auto"><input type="checkbox" data-gaps ${S.gaps ? 'checked' : ''}>공백 강조</label></div></div>`;
    return `<div class="ac-kpis">${kpi.map(([k, v]) => `<div class="ac-kpi"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('')}</div>
      <div class="ac-g3 mapg">${facetPanel(bench(), S.f, MAP_FACETS)}${map}${cellPanel(list)}</div>`;
  }
  function cellPanel(list) {
    if (!S.cell) return `<aside class="ac-panel ac-side"><div class="muted">선택한 칸 없음</div><p class="ac-def">평가맵의 칸을 누르면 그 평가부문의 정의·평가영역·등재 항목 표시</p><p class="muted">행 = 평가부문(어떤 성질을 평가했나) · 열 = 평가 대상(무엇을 평가했나)</p></aside>`;
    const [mno, col] = S.cell, m = majorOf(mno), its = cellItems(list, mno, col), ap = AP[m.apply[col]] || AP.rare;
    return `<aside class="ac-panel ac-side"><div class="muted">선택한 칸</div><div class="ac-st">${m.no}. ${esc(m.name)} × ${col}</div><div><span class="ev-badge ${m.apply[col] === 'core' ? 'info' : ''}">${ap[0]}</span></div>
      <p class="ac-def">${esc(m.def)}</p><div class="ac-lbl">평가영역 ${m.areas.length}개</div><div>${m.areas.map((a) => `<span class="ac-chip">${esc(a.name)}</span>`).join('')}</div>
      <div class="ac-lbl">등재 항목 ${its.length}개</div>${its.length ? its.map((x) => `<button class="ac-chip" data-item="${esc(x.id)}">${esc(x.name)}</button>`).join('') : `<div class="ac-empty">아직 등재 항목 없음<span>평가기준 ${m.criteria.length}개 모두 항목 공백</span></div>`}
      <button class="pri" data-gomaj="${m.no}">평가부문 카드 보기</button><button data-gocrit="${m.no}">이 칸의 평가기준 ${m.criteria.length}개</button></aside>`;
  }
  const bind = {};
  bind.map = (w) => {
    bindFacets(w, S.f, draw);
    w.querySelectorAll('[data-cell]').forEach((b) => b.onclick = () => { S.cell = b.dataset.cell.split('|'); draw(); const x = ROOT.querySelector(`[data-cell="${b.dataset.cell}"]`); if (x) x.focus(); });
    w.querySelectorAll('[data-maj]').forEach((b) => b.onclick = () => { S.major = b.dataset.maj; setTab('majors'); });
    const g = w.querySelector('[data-gaps]'); if (g) g.onchange = () => { S.gaps = g.checked; w.classList.toggle('gaps', S.gaps); };
    commonBind(w);
  };
  function commonBind(w) {
    w.querySelectorAll('[data-gomaj]').forEach((b) => b.onclick = () => { S.major = b.dataset.gomaj; setTab('majors'); });
    w.querySelectorAll('[data-gocrit]').forEach((b) => b.onclick = () => { Object.assign(S.cq, { major: b.dataset.gocrit, area: '', q: '', mark: '', gapOnly: false, page: 0 }); S.crit = null; setTab('criteria'); });
    w.querySelectorAll('[data-item]').forEach((b) => b.onclick = () => itemDialog(b.dataset.item));
    w.querySelectorAll('[data-critno]').forEach((b) => b.onclick = (e) => { e.preventDefault(); S.crit = b.dataset.critno; Object.assign(S.cq, { major: '', area: '', q: '', mark: '', gapOnly: false }); const i = allCrits().findIndex((c) => c.no === S.crit); S.cq.page = Math.max(0, Math.floor(i / 50)); setTab('criteria'); });
  }
  // 글 안의 평가기준 번호(예: 5.2.1)를 누르면 평가기준 목록에서 연다
  function linkNos(s) { return esc(s).replace(/(^|[^\d.])(\d{1,2}\.\d\.\d)(?!\d|\.\d)/g, (all, p, no) => (critOf(no) ? `${p}<a href="#" class="ac-lk" data-critno="${no}">${no}</a>` : all)); }

  // ---------- B. 평가부문 ----------
  const itemsOfCrit = (no) => bench().filter((x) => x.criteria.some((c) => String(c.no) === no));
  function drawMajors() {
    const m = majorOf(S.major) || T().majors[0];
    const list = `<aside class="ac-panel ac-mlist">${T().majors.map((x) => `<button class="${x.no === m.no ? 'on' : ''}" data-pick="${x.no}"><b>${x.no}. ${esc(x.name)}</b><span>평가영역 ${x.areas.length}개 · 평가기준 ${x.criteria.length}개${((n) => (n ? ` · 항목 ${n}개` : ''))(bench().filter((i) => i.primary_area === x.no).length)}</span></button>`).join('')}</aside>`;
    // 2026-12-09: 접기·태그 없이 번호 붙은 구역으로 모두 펼쳐 보이고, 제목과 설명은 쌀점(:)으로
    const nItems = bench().filter((i) => i.primary_area === m.no).length;
    const ORDER = ['포함 대상', '통과 범위', '타 부문 이관'];
    const secs = [...ORDER.map((k) => m.sections.find((x) => x.key === k)).filter(Boolean), ...m.sections.filter((x) => !ORDER.includes(x.key))];
    const secRow = (x) => `<div class="ac-dt ${x.key === '타 부문 이관' ? 'hl' : ''}"><div class="k">${esc(x.key)}${x.key === '타 부문 이관' ? '<span>분류가 헷갈릴 때</span>' : ''}</div><div class="v">${x.text ? `<p>${linkNos(x.text)}</p>` : ''}${x.sub.length ? `<ul>${x.sub.map((y) => `<li>${linkNos(y)}</li>`).join('')}</ul>` : ''}</div></div>`;
    const head = (n, t, note) => `<h3 class="ac-h"><span class="n">${n}</span>${t}</h3>${note ? `<p class="ac-hnote">${note}</p>` : ''}`;
    const crow = (c) => { const n = itemsOfCrit(c.no).length; return `<tr><td class="no">${c.no}</td><td><b>${esc(c.text)}</b>${markBadges(c)}</td><td>${esc(c.observe)}</td><td>${esc(c.rule)}</td><td class="bd">${linkNos(c.boundary)}</td><td>${n ? `<span class="ev-badge info">${n}개</span>` : '<span class="muted">공백</span>'}</td></tr>`; };
    const groups = m.areas.map((a) => `<tr class="grp"><td colspan="6"><span class="no">${a.no}</span> ${esc(a.name)}</td></tr>${m.criteria.filter((c) => c.area === a.name).map(crow).join('')}`).join('');
    // 공통 판정결과만 남김(측정형 표시는 표의 배지로 이미 보임)
    const critSub = ((t) => (t ? `공통 판정결과: ${esc(t[1])}` : ''))(m.critNote.match(/공통 판정결과는\s*(.+?)(?:이며|이다|\.|$)/));
    const card = `<div class="ac-panel ac-card"><div class="ac-big">${m.no}. ${esc(m.name)}</div>
      <div class="ac-meta"><span class="k">적용 범위</span>${COLS.map((c) => { const ap = AP[m.apply[c]] || AP.rare; return `<span class="ac-ap ${ap[1]}"><b>${c}</b>${ap[0]}</span>`; }).join('')}<span class="muted">평가영역 ${m.areas.length}개 · 평가기준 ${m.criteria.length}개 · 등재 항목 ${nItems}개</span></div>
      <div class="ac-defbox"><span class="k">정의</span>${esc(m.def)}</div>
      <section class="ac-sec">${head(1, `평가영역 ${m.areas.length}개`, `나눈 기준: ${esc(m.areaBasis.replace(/(로|으로) 나눈다[.。]?$/, '').replace(/[.。]$/, ''))}`)}
        <div class="ac-tree"><div class="ac-tnode root"><span class="lv">평가부문</span><b>${m.no}. ${esc(m.name)}</b></div>
          <div class="ac-tkids">${m.areas.map((a) => { const cs = m.criteria.filter((c) => c.area === a.name); return `<div class="ac-tkid"><div class="ac-tnode"><span class="lv">평가영역 ${a.no}</span><b>${esc(a.name)}</b>${a.desc ? `<span class="d">${esc(a.desc)}</span>` : ''}</div><ul class="ac-tcrit"><li class="lvl">평가기준 ${cs.length}개</li>${cs.map((c) => `<li><span class="no">${c.no}</span><span>${esc(c.text)}${markBadges(c)}</span></li>`).join('')}</ul></div>`; }).join('')}</div></div>
</section>
      <section class="ac-sec">${head(2, `분류할 때 참고 ${secs.length + (m.areaNotes.length ? 1 : 0)}가지`)}<div class="ac-dl">${secs.map(secRow).join('')}${m.areaNotes.length ? secRow({ key: '용어·경계 메모', text: '', sub: m.areaNotes }) : ''}</div></section>
      <section class="ac-sec">${head(3, `평가기준 ${m.criteria.length}개`, critSub)}
        <div style="overflow-x:auto"><table class="ac-t ac-ct"><colgroup><col style="width:58px"><col style="width:24%"><col style="width:16%"><col style="width:22%"><col><col style="width:66px"></colgroup><tr><th>번호</th><th>평가기준</th><th>관측 대상</th><th>기본 판정조건</th><th>경계·근거</th><th>등재 항목</th></tr>${groups}</table></div></section>
      <div class="ev-row" style="margin-top:12px"><button data-gocrit="${m.no}">평가기준 목록에서 보기</button><span class="sp"></span><button data-tomap="${m.no}">평가맵에서 보기</button></div></div>`;
    return `<div class="ac-g2">${list}${card}</div>`;
  }
  const markBadges = (c) => c.marks.map((k) => ` <span class="ev-badge warn" data-tip="${k === '측정형' ? 'measure' : 'cond'}">${esc(k)}</span>`).join('');
  bind.majors = (w) => {
    w.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { S.major = b.dataset.pick; draw(); });
    w.querySelectorAll('[data-tomap]').forEach((b) => b.onclick = () => { S.cell = [b.dataset.tomap, 'LLM']; setTab('map'); });
    commonBind(w);
  };

  // ---------- C. 평가기준 목록 ----------
  function allCrits() { return T().majors.flatMap((m) => m.criteria.map((c) => ({ ...c, major: m }))); }
  function drawCriteria() {
    const q = S.cq, t = T();
    const mj = q.major ? majorOf(q.major) : null;
    const areas = mj ? mj.areas : [];
    const words = q.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = allCrits().filter((c) => (!q.major || c.major.no === q.major) && (!q.area || c.area === q.area) && (!q.mark || c.marks.includes(q.mark)) && (!q.gapOnly || !itemsOfCrit(c.no).length)
      && words.every((wd) => `${c.no} ${c.text} ${c.area} ${c.major.name} ${c.observe} ${c.rule}`.toLowerCase().includes(wd)));
    const total = list.length, pages = Math.max(1, Math.ceil(total / 50)); if (q.page >= pages) q.page = pages - 1;
    const shown = list.slice(q.page * 50, q.page * 50 + 50);
    const nMark = (k) => allCrits().filter((c) => c.marks.includes(k)).length;
    const bar = `<div class="ac-bar"><input type="search" data-cq placeholder="평가기준 검색(번호·문장·판정조건)" value="${esc(q.q)}" aria-label="평가기준 검색">
      <select data-cmaj aria-label="평가부문"><option value="">전체 평가부문</option>${t.majors.map((m) => `<option value="${m.no}" ${q.major === m.no ? 'selected' : ''}>${m.no}. ${esc(m.name)}</option>`).join('')}</select>
      <select data-carea aria-label="평가영역" ${mj ? '' : 'disabled'}><option value="">전체 평가영역</option>${areas.map((a) => `<option ${q.area === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
      <select data-cmark aria-label="표시"><option value="">표시: 전체</option><option value="측정형" ${q.mark === '측정형' ? 'selected' : ''}>측정형 (${nMark('측정형')})</option><option value="조건부" ${q.mark === '조건부' ? 'selected' : ''}>조건부 (${nMark('조건부')})</option></select>
      <label class="ev chk"><input type="checkbox" data-cgap ${q.gapOnly ? 'checked' : ''}>항목 공백만</label><span class="muted">${total}개</span></div>`;
    const rows = shown.map((c) => { const n = itemsOfCrit(c.no).length; return `<tr class="click ${S.crit === c.no ? 'sel' : ''}" data-crit="${c.no}" tabindex="0"><td class="no">${c.no}</td><td>${c.major.no}. ${esc(c.major.name)}</td><td>${esc(c.area)}</td><td>${esc(c.text)}</td><td>${c.marks.map((k) => `<span class="ev-badge warn" data-tip="${k === '측정형' ? 'measure' : 'cond'}">${esc(k)}</span>`).join(' ')}</td><td>${n ? `<span class="ev-badge info">${n}개</span>` : '<span class="muted">공백</span>'}</td></tr>`; }).join('');
    const pager = pages > 1 ? `<div class="ac-pager"><button class="sm" data-cpg="-1" ${q.page ? '' : 'disabled'}>이전</button><span class="muted">${q.page + 1} / ${pages}쪽 · 50개씩</span><button class="sm" data-cpg="1" ${q.page < pages - 1 ? '' : 'disabled'}>다음</button></div>` : '';
    const table = `<div class="ac-panel" style="overflow-x:auto">${total ? `<table class="ac-t"><tr><th>번호</th><th>평가부문</th><th>평가영역</th><th>평가기준</th><th>${tip('measure', '표시')}</th><th>등재 항목</th></tr>${rows}</table>${pager}` : '<div class="ac-empty">조건에 맞는 평가기준 없음</div>'}</div>`;
    return `${bar}<div class="ac-g2r">${table}${critPanel()}</div>`;
  }
  function critPanel() {
    const c = S.crit && critOf(S.crit);
    if (!c) return `<aside class="ac-panel ac-side"><div class="muted">선택한 평가기준 없음</div><p class="ac-def">행을 누르면 판정조건 틀(관측 대상 · 기본 판정조건 · 경계·근거)과 등재 항목 표시</p></aside>`;
    const its = itemsOfCrit(c.no);
    return `<aside class="ac-panel ac-side"><div class="muted"><span class="no">${c.no}</span> · ${esc(c.major.name)} › ${esc(c.area)}</div><div class="ac-st">${esc(c.text)}${markBadges(c)}</div>
      <div class="ac-lbl">판정조건 틀</div><div class="ac-kv"><span>관측 대상</span><b>${esc(c.observe)}</b></div><div class="ac-kv"><span>기본 판정조건</span><b>${esc(c.rule)}</b></div><div class="ac-kv"><span>경계·근거</span><div>${linkNos(c.boundary)}</div></div>
      <div class="ac-lbl">등재 항목 ${its.length}개</div>${its.length ? its.map((x) => { const cc = x.criteria.find((k) => String(k.no) === c.no); return `<button class="ac-chip" data-item="${esc(x.id)}">${esc(x.name)}</button>${cc && cc.condition ? `<div class="muted">${esc(cc.condition)}</div>` : ''}`; }).join('') : '<div class="ac-empty">항목 공백</div>'}
      <button data-gomaj="${c.major.no}">평가부문 카드에서 보기</button></aside>`;
  }
  bind.criteria = (w) => {
    const q = S.cq;
    const s = w.querySelector('[data-cq]'); let tm; s.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { q.q = s.value; q.page = 0; draw(); const x = ROOT.querySelector('[data-cq]'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }, 250); };
    w.querySelector('[data-cmaj]').onchange = (e) => { q.major = e.target.value; q.area = ''; q.page = 0; draw(); };
    w.querySelector('[data-carea]').onchange = (e) => { q.area = e.target.value; q.page = 0; draw(); };
    w.querySelector('[data-cmark]').onchange = (e) => { q.mark = e.target.value; q.page = 0; draw(); };
    w.querySelector('[data-cgap]').onchange = (e) => { q.gapOnly = e.target.checked; q.page = 0; draw(); };
    w.querySelectorAll('[data-cpg]').forEach((b) => b.onclick = () => { q.page += Number(b.dataset.cpg); draw(); });
    w.querySelectorAll('[data-crit]').forEach((r) => { const go = () => { S.crit = r.dataset.crit; draw(); const x = ROOT.querySelector(`[data-crit="${S.crit}"]`); if (x) x.focus(); }; r.onclick = go; r.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }; });
    commonBind(w);
  };

  // ---------- E·D. 등재 항목 ----------
  const SORTS = [['listed', '최근 등재'], ['verified', '최근 검증'], ['name', '이름순'], ['count', '문항 수']];
  function itemFacets() { const pf = { ...ITEM_FACETS[0], vals: T().majors.map((m) => m.no) }; return S.it.type === 'tool' ? FACETS.filter((f) => ['model_type', 'eval_unit', 'components', 'control', 'methods', 'status'].includes(f.k)) : [pf, ITEM_FACETS[1], ...FACETS]; }
  function drawItems() {
    const st = S.it, all = S.d.items.filter((x) => x.type === st.type), facets = itemFacets();
    const words = st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = filtered(all, st.f, facets).filter((x) => words.every((wd) => `${x.id} ${x.name} ${x.summary || ''} ${x.description || ''}`.toLowerCase().includes(wd)));
    const cmp = { listed: (a, b) => String(b.listed_at || '').localeCompare(String(a.listed_at || '')), verified: (a, b) => String(b.last_verified || '').localeCompare(String(a.last_verified || '')), name: (a, b) => String(a.name).localeCompare(String(b.name), 'ko'), count: (a, b) => sumCount(b) - sumCount(a) }[st.sort];
    list = list.slice().sort(cmp);
    S.itList = list.map((x) => x.id);
    const per = st.per === 'all' ? list.length || 1 : st.per, pages = Math.max(1, Math.ceil(list.length / per)); if (st.page >= pages) st.page = pages - 1;
    const shown = list.slice(st.page * per, st.page * per + per);
    const nb = S.d.items.filter((x) => x.type === 'benchmark').length, nt = S.d.items.filter((x) => x.type === 'tool').length;
    const sub = `<div class="ac-sub" role="tablist"><button role="tab" class="${st.type === 'benchmark' ? 'on' : ''}" data-itype="benchmark">벤치마크 ${nb}개</button><button role="tab" class="${st.type === 'tool' ? 'on' : ''}" data-itype="tool">평가 도구 ${nt}개</button><span class="muted">사용 사례는 다음 단계</span></div>`;
    const tl = st.type === 'tool' ? '평가 도구' : '벤치마크';
    const bar = `<div class="ac-bar"><span class="ac-rc">${tl} ${list.length}개</span><span class="muted">· ${nf(st.f) || words.length ? `필터 ${nf(st.f) + (words.length ? 1 : 0)}개 적용` : '필터 없음'}</span><span class="sp"></span>
      <select data-isort aria-label="정렬">${SORTS.map(([k, l]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>정렬: ${l}</option>`).join('')}</select>
      <span class="ac-seg" role="group" aria-label="보기 방식"><button data-iview="table" class="${st.view === 'table' ? 'on' : ''}" aria-pressed="${st.view === 'table'}">표</button><button data-iview="card" class="${st.view === 'card' ? 'on' : ''}" aria-pressed="${st.view === 'card'}">카드</button></span>
      <select data-iper aria-label="쪽당 개수">${[10, 50, 'all'].map((n) => `<option value="${n}" ${String(st.per) === String(n) ? 'selected' : ''}>${n === 'all' ? '모두' : n + '개씩'}</option>`).join('')}</select>
      <button class="pri" data-ixlsx ${list.length ? '' : 'disabled'}>XLSX 내려받기</button></div>`;
    const mname = (no) => { const m = majorOf(no); return m ? `${m.no}. ${esc(m.name)}` : '-'; };
    const sb = (s) => `<span class="ev-badge ${s === '활성' ? 'pass' : s === '대체됨' ? 'warn' : s === '폐기' ? 'fail' : ''}">${esc(s)}</span>`;
    let content;
    if (!all.length) content = `<div class="ac-empty" style="padding:28px">아직 등재된 ${tl} 없음<span>분류 체계(평가부문 ${T().counts.majors}개 · 평가영역 ${T().counts.areas}개 · 평가기준 ${T().counts.criteria}개)만 공개된 상태 · 등재는 운영자가 Git으로 관리(저장소 준비 중)</span><span>항목 형식: 분류 기준안 ${st.type === 'tool' ? '6.3절 평가 도구' : '6.2절 벤치마크'} 스키마</span></div>`;
    else if (!list.length) content = '<div class="ac-empty">조건에 맞는 항목 없음</div>';
    else if (st.view === 'card') content = `<div class="ac-cards">${shown.map((x) => `<button class="ac-cd" data-item="${esc(x.id)}"><div class="ac-ver">${sb(x.status)}${rvb(x)}${x.columns.map((c) => `<span class="ev-badge info">${c}</span>`).join('')}</div><b style="font-size:15px">${esc(x.name)}</b><div class="small">${st.type === 'tool' ? esc(arr(x.supported_environments).join(' · ')) : `${mname(x.primary_area)} · 평가기준 ${x.criteria.map((c) => c.no).join(' · ') || '-'}`}</div><div class="muted">${esc(arr(x.language).join(' · ') || '')}${sumCount(x) ? ` · 문항 ${sumCount(x).toLocaleString()}` : ''} · 최근 검증 ${esc(x.last_verified || '-')}</div></button>`).join('')}</div>`;
    else if (st.type === 'tool') content = `<div class="ac-panel" style="overflow-x:auto"><table class="ac-t"><tr><th>ID</th><th>이름</th><th>${tip('status', '상태')}</th><th>${tip('col', '평가맵 열')}</th><th>지원 평가 환경</th><th>실행 가능한 벤치마크</th><th>${tip('verified', '최근 검증')}</th></tr>${shown.map((x) => `<tr class="click" data-item="${esc(x.id)}" tabindex="0"><td class="no">${esc(x.id)}</td><td><b>${esc(x.name)}</b></td><td>${sb(x.status)}${rvb(x)}</td><td>${x.columns.map((c) => `<span class="ev-badge info">${c}</span>`).join(' ')}</td><td>${esc(arr(x.supported_environments).join(', '))}</td><td>${arr(x.runnable_items).length}</td><td>${esc(x.last_verified || '-')}</td></tr>`).join('')}</table></div>`;
    else content = `<div class="ac-panel" style="overflow-x:auto"><table class="ac-t"><tr><th>ID</th><th>이름</th><th>${tip('status', '상태')}</th><th>${tip('primary', '주 평가부문')}</th><th>${tip('col', '평가맵 열')}</th><th>${tip('criteria', '평가기준')}</th><th>${tip('lang', '언어 조건')}</th><th>${tip('count', '문항')}</th><th>${tip('verified', '최근 검증')}</th></tr>${shown.map((x) => `<tr class="click" data-item="${esc(x.id)}" tabindex="0"><td class="no">${esc(x.id)}</td><td><b>${esc(x.name)}</b></td><td>${sb(x.status)}${rvb(x)}</td><td>${mname(x.primary_area)}</td><td>${x.columns.map((c) => `<span class="ev-badge info">${c}</span>`).join(' ')}</td><td class="no">${x.criteria.map((c) => esc(c.no)).join(' · ')}</td><td>${esc(arr(x.language).join(', '))}</td><td class="num">${sumCount(x) ? sumCount(x).toLocaleString() : '-'}</td><td>${esc(x.last_verified || '-')}</td></tr>`).join('')}</table></div>`;
    const pager = pages > 1 ? `<div class="ac-pager"><button class="sm" data-ipg="-1" ${st.page ? '' : 'disabled'}>이전</button><span class="muted">${st.page + 1} / ${pages}쪽</span><button class="sm" data-ipg="1" ${st.page < pages - 1 ? '' : 'disabled'}>다음</button></div>` : '';
    const search = `<input type="search" data-iq placeholder="이름·설명 검색" value="${esc(st.q)}" aria-label="등재 항목 검색" style="margin-bottom:6px">`;
    return `${sub}<div class="ac-g2">${facetPanel(all, st.f, facets, { search })}<div>${bar}${content}${pager}</div></div>`;
  }
  bind.items = (w) => {
    const st = S.it;
    bindFacets(w, st.f, draw);
    w.querySelectorAll('[data-itype]').forEach((b) => b.onclick = () => { st.type = b.dataset.itype; st.f = {}; st.page = 0; draw(); });
    w.querySelector('[data-isort]').onchange = (e) => { st.sort = e.target.value; draw(); };
    w.querySelector('[data-iper]').onchange = (e) => { st.per = e.target.value === 'all' ? 'all' : Number(e.target.value); st.page = 0; draw(); };
    w.querySelectorAll('[data-iview]').forEach((b) => b.onclick = () => { st.view = b.dataset.iview; draw(); });
    w.querySelectorAll('[data-ipg]').forEach((b) => b.onclick = () => { st.page += Number(b.dataset.ipg); draw(); });
    const s = w.querySelector('[data-iq]'); let tm; s.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { st.q = s.value; st.page = 0; draw(); const x = ROOT.querySelector('[data-iq]'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }, 250); };
    w.querySelectorAll('tr[data-item]').forEach((r) => r.onkeydown = (e) => { if (e.key === 'Enter') itemDialog(r.dataset.item); });
    const x = w.querySelector('[data-ixlsx]'); if (x) x.onclick = async () => {
      x.disabled = true;
      try { const r = await fetch('/api/eval/v1/catalog-ai/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: S.itList }) }); if (!r.ok) throw new Error(`내려받기 실패(HTTP ${r.status})`); const b = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `ai-eval-catalog-items-${new Date().toISOString().slice(0, 10)}.xlsx`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
      catch (e) { CTX.toast(e.message, true); } finally { x.disabled = false; }
    };
    commonBind(w);
  };
  // 항목 상세(구성안 D) — 6.2·6.3절 스키마 순서
  // 2026-12-10: 빠른 보기(창)는 그대로 + [전체 화면으로 열기] · 항목마다 주소 #catalog/item/<ID>
  const itemOf = (id) => S.d.items.find((i) => String(i.id) === String(id));
  function itemDialog(id) {
    const x = itemOf(id); if (!x) return;
    const md = CTX.modal(itemView(x, false), { wide: true });
    bindItemView(md.el, () => md.close());
    md.el.querySelector('[data-ifull]').onclick = () => { md.close(); openItemPage(x.id); };
  }
  function openItemPage(id) { S.itemId = String(id); setTab('item'); }
  function drawItemPage() {
    const x = itemOf(S.itemId);
    if (!x) return `<div class="ac-panel ac-ipage"><button class="ac-lk" data-iback>← 등재 항목 목록</button><div class="ac-empty" style="margin-top:12px">항목 없음<span>${esc(S.itemId || '')} — 주소의 항목 ID 확인 필요 · 이름이 바뀌었거나 등재 해제된 항목일 수 있음</span></div></div>`;
    return `<div class="ac-panel ac-ipage">${itemView(x, true)}</div>`;
  }
  bind.item = (w) => {
    const b = w.querySelector('[data-iback]'); if (b) b.onclick = () => setTab('items');
    const c = w.querySelector('[data-icopy]'); if (c) c.onclick = async () => { try { await navigator.clipboard.writeText(location.href); CTX.toast('항목 주소 복사 완료'); } catch { CTX.toast('복사 불가 · 주소창의 주소 사용', true); } };
    bindItemView(w, null);
  };
  function bindItemView(el, close) {
    el.querySelectorAll('[data-sub-item]').forEach((b) => b.onclick = () => { if (close) { close(); itemDialog(b.dataset.subItem); } else openItemPage(b.dataset.subItem); });
    el.querySelectorAll('[data-critno]').forEach((b) => b.onclick = (e) => { e.preventDefault(); if (close) close(); S.crit = b.dataset.critno; Object.assign(S.cq, { major: '', area: '', q: '', mark: '', gapOnly: false, page: Math.max(0, Math.floor(allCrits().findIndex((c) => c.no === S.crit) / 50)) }); setTab('criteria'); });
  }
  function itemView(x, page) {
    const v = (a) => { const l = arr(a); return l.length ? esc(l.join(' · ')) : '<span class="muted">-</span>'; };
    const kv = (k, val) => `<div class="ac-kv"><span>${k}</span><div>${val}</div></div>`;
    const link = (u, l) => (u && /^https?:\/\//.test(String(u)) ? `<a class="ac-lk" href="${esc(u)}" target="_blank" rel="noopener">${l}</a>` : '');
    const mname = (no) => { const m = majorOf(no); return m ? `${m.no}. ${esc(m.name)}` : '-'; };
    const tgs = tg(x).map((t) => `<div class="ac-kv"><span>${esc([t.model_type, t.eval_unit].filter(Boolean).join(' / '))}</span><div>${esc([...(t.system && t.system.components || []), t.system && t.system.control].filter(Boolean).join(' · ') || '-')} → <b style="color:var(--acc,#3182f6)">${esc(colOf(t))}</b></div></div>`).join('') || '<span class="muted">-</span>';
    const sb = `<span class="ev-badge ${x.status === '활성' ? 'pass' : x.status === '대체됨' ? 'warn' : 'fail'}">${esc(x.status)}</span>`;
    // 2026-12-10: 카드 그리드 대신 한 줄에 한 구역(제목 + 항목·값 줄) · 링크·참고 자료는 한 줄에 하나씩 주소까지 보이게
    const sec = (t, inner, cls = '') => `<section class="ac-isec ${cls}"><h4>${t}</h4><div class="b">${inner}</div></section>`;
    const chips = (l, btn) => (l.length ? `<div class="ac-chips">${l.map((t) => (btn ? `<button class="ac-chip" data-sub-item="${esc(t)}">${esc((S.d.items.find((y) => y.id === t) || {}).name || t)}</button>` : `<span class="ac-chip">${esc(t)}</span>`)).join('')}</div>` : '<span class="muted">-</span>');
    const urlRow = (u, label) => { const s0 = String(u || ''); if (!/^https?:\/\//.test(s0)) return `<div class="ac-src plain">${label ? `<span class="k">${label}</span>` : ''}<span class="u">${esc(s0)}</span></div>`;
      const short = s0.replace(/^https?:\/\//, '').replace(/\/$/, '');
      return `<a class="ac-src${label ? '' : ' nl'}" href="${esc(s0)}" target="_blank" rel="noopener" title="${esc(s0)} · 새 창">${label ? `<span class="k">${label}</span>` : ''}<span class="u">${esc(short)}</span><span class="ext">새 창 ↗</span></a>`; };
    const links = [['공식 저장소', x.url], ['논문', x.paper], ['상세 문서', x.docs]].filter(([, u]) => u);
    const linkSec = links.length ? sec(`자료 링크 <span class="muted">${links.length}개</span>`, `<div class="ac-srcs">${links.map(([l, u]) => urlRow(u, l)).join('')}</div>`) : '';
    const rvPend = x.review === '검증 전';
    const rvSec = rvPend || arr(x.review_note).length || arr(x.sources).length ? sec(rvPend ? '검증 전 · 확인할 것' : '확인할 점 · 참고한 자료', `<ul class="ac-rvl">${(Array.isArray(x.review_note) ? x.review_note : []).map((t) => `<li><span class="t">${t && t.type ? `<span class="ev-badge${rvPend ? ' warn' : ''}">${esc(t.type)}</span>` : ''}</span><span class="x">${esc(t && t.text != null ? t.text : t)}</span></li>`).join('')}</ul>${arr(x.sources).length ? `<div class="ac-lbl">참고한 자료 ${arr(x.sources).length}개</div><div class="ac-srcs">${arr(x.sources).map((u) => urlRow(u)).join('')}</div>` : ''}`, rvPend ? 'rv' : '') : '';
    let body;
    if (x.type === 'tool') body = [
      sec('지원 평가 대상', tgs),
      sec('지원 범위', `${kv('평가 환경', v(x.supported_environments))}${kv('측정 방식', v(x.supported_methods))}${kv('평가부문', arr(x.supported_areas).map(mname).join(' · ') || '-')}`),
      sec('실행할 수 있는 벤치마크', chips(arr(x.runnable_items), true)),
      sec('활용 조건', `${kv('라이선스', v(x.license))}${kv('설치 요건', v(x.install_requirements))}${kv('비용', v(x.cost))}`),
      sec('한국어 적용 가능성', `<div>${v(x.korean_applicability)}</div>`),
      sec('관리', `${kv('최근 검증', v(x.last_verified))}${kv('유지보수', v(x.maintenance_status))}${kv('외부 매핑', v(x.mappings))}`)].join('');
    else body = [
      sec('평가 대상', `${tgs}<div class="small muted" style="margin-top:2px">→ 오른쪽 = ${tip('col', '평가맵 열')}</div>`),
      sec('평가부문', `${kv('주', `<b>${mname(x.primary_area)}</b>`)}${kv('부', arr(x.secondary_areas).map(mname).join(' · ') || '-')}${kv('기존 평가부문', v(x.legacy_area))}`),
      sec('평가기준과 항목 판정조건', `<table class="ac-t"><tr><th>평가기준</th><th>항목 판정조건</th><th>기본 판정조건과 다른 점</th><th class="num">문항</th></tr>${x.criteria.map((c) => { const k = critOf(String(c.no)); return `<tr><td><a href="#" class="ac-lk" data-critno="${esc(c.no)}">${esc(c.no)}</a> <span class="muted">${esc(k ? k.text : '')}</span></td><td>${esc(c.condition || '')}</td><td>${esc(c.diff || '')}</td><td class="num">${esc(c.count ?? '')}</td></tr>`; }).join('')}</table>`),
      sec('결과 보고', `${kv('메트릭', v(x.metrics))}${kv('판정 주체', v(x.judge))}${kv('문항 수', v(typeof x.item_counts === 'object' ? Object.entries(x.item_counts || {}).map(([k, n]) => `${k} ${typeof n === 'object' ? JSON.stringify(n) : n}`) : x.item_counts) + (x.item_counts_note ? `<div class="small muted">${esc(x.item_counts_note)}</div>` : ''))}${x.repetitions ? kv('반복', v(x.repetitions)) : ''}`),
      sec('활용 조건', `${kv('라이선스', v(x.license))}${kv('접근', v(x.access))}${kv('적용 방식', v(x.application))}${kv('평가 환경', v(x.environment))}${kv('비용·규모', v(x.cost))}`),
      sec('한국어 적용 가능성 · 한계', `${kv('한국어 적용', v(x.korean_applicability))}${kv('한계', v(x.limitations))}`),
      sec('연결', `${kv('실행할 수 있는 평가 도구', chips(arr(x.runnable_with), true))}${kv('외부 매핑', chips(arr(x.mappings)))}${kv('태그', chips([...arr(x.techniques), ...arr(x.language), ...arr(x.interaction), ...arr(x.methods), ...arr(x.purpose)]))}`),
      sec('판본·검증', `${kv('분류 체계', v(x.taxonomy_version))}${kv('데이터 판본', v(x.dataset_version))}${kv('최근 검증', v(x.last_verified))}${kv('오염 위험', v(x.contamination_risk))}`),
      x.example ? sec('대표 문항 예', `<div>${v(typeof x.example === 'object' ? Object.entries(x.example).map(([k, val]) => `${k}: ${val}`) : x.example)}</div>`) : ''].join('');
    return `<div class="ev ac">${page ? '<div style="margin-bottom:10px"><button class="ac-lk" data-iback>← 등재 항목 목록</button></div>' : ''}<div class="ac-ver"><span class="ev-badge">${x.type === 'tool' ? '평가 도구' : '벤치마크'}</span>${sb}${rvb(x)}<span class="muted">분류 체계 ${esc(x.taxonomy_version || '-')}로 분류 · 최근 검증 ${esc(x.last_verified || '-')}</span><span style="flex:1"></span>${page ? '<button data-icopy title="이 항목의 주소 복사">주소 복사</button>' : `<button data-ifull title="#catalog/item/${esc(x.id)}">전체 화면으로 열기</button><button data-close>닫기</button>`}</div>
      <div class="ac-big">${esc(x.name)} <span class="muted no">${esc(x.id)}</span></div><div class="muted">${esc(x.summary || x.description || '')}</div>
      <div class="ac-isecs">${linkSec}${rvSec}${body}</div>
      ${S.d.operator ? `<details class="ac-d"><summary>항목 원문(JSON · 운영자에게만 보임) · ${esc(x._file)}</summary><pre class="mono" style="white-space:pre-wrap;max-height:320px;overflow:auto">${esc(JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith('_') && !['type', 'columns'].includes(k))), null, 2))}</pre></details>` : ''}</div>`;
  }
  function colOf(t) { if (!t) return '-'; if (t.model_type === 'VLA') return 'VLA'; const c = (t.system && t.system.components) || []; if (c.includes('도구') || c.includes('다른 에이전트') || (t.system && t.system.control === '모델 결정')) return 'Agent'; return 'LLM'; }

  // ---------- 읽기 안내·용어 ----------
  function drawGuide() {
    const g = T().guide;
    const tbl = (t) => `<div class="ac-panel" style="margin-bottom:12px;overflow-x:auto"><h3>${esc(t.caption)}</h3><table class="ac-t"><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${t.rows.map((r) => `<tr>${r.map((c, i) => `<td>${i === 0 ? `<b>${esc(c)}</b>` : linkNos(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
    return `<div class="ac-panel ac-prose" style="margin-bottom:12px"><h3>읽기 안내</h3><p>${esc(g.intro)}</p>
      <h4>번호 읽는 법</h4><ul>${g.numbering.map((x) => `<li>${linkNos(x)}</li>`).join('')}</ul>
      <h4>평가맵 열 자동 판정</h4><ul>${g.colRules.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <h4>평가맵 칸 색</h4><ul><li><b>핵심 적용</b> · <b>일부 적용</b> · <b>사례 드묾</b> = 분류 기준안 〈표 4〉의 적용 범위 제안 · 등재 항목이 쌓이면 칸별 항목 수로 갱신</li><li><b>공백</b> = 그 칸에 등재 항목 없음 · 평가맵 아래 '공백 강조'를 켜면 공백 칸을 주황으로 표시</li></ul>
      <p class="muted">출처: ${esc(T().meta['문서명'] || '')} ${esc(T().meta['문서 버전'] || '')} · ${esc(T().meta['작성일'] || '')} · ${esc(T().meta['발주기관'] || '')} 발주</p></div>
      ${g.tables.map((t) => (t.caption === '분류 체계 한눈에 보기' ? flow(t) : tbl(t))).join('')}`;
  }
  // 분류 체계 한눈에 보기 = 단계 흐름 그림(2026-12-09 "시각화 필요") — 왼쪽 단계 사슬 · 가운데 묻는 것·정하는 방법 · 오른쪽 예시 따라가기
  function flow(t) {
    const H = t.head, ex = H[4] || '예';
    const unit = (n) => (/^\d+$/.test(n) ? `${n}개` : n);
    const steps = t.rows.map((r, i) => `<div class="ac-fs">
        <div class="ac-fsl"><div class="ac-fsn lv${i}"><span class="i">${i + 1}</span><span class="t"><b>${esc(r[0])}</b>${/^[—–-]$/.test(r[2]) ? '' : `<span class="c">${esc(unit(r[2]))}</span>`}</span></div>${i < t.rows.length - 1 ? '<div class="ac-fsar" aria-hidden="true"></div>' : ''}</div>
        <div class="ac-fsm"><div class="q">${esc(r[1])}</div><div class="h"><span class="k">정하는 방법</span>${linkNos(r[3])}</div></div>
        <div class="ac-fse">${linkNos(r[4])}</div></div>`).join('');
    return `<div class="ac-panel" style="margin-bottom:12px"><h3>${esc(t.caption)}</h3>
      <div class="ac-fhd"><span>단계</span><span>묻는 것 · 정하는 방법</span><span>${esc(ex.replace(/^예:\s*/, '예시 따라가기: '))}</span></div>
      <div class="ac-flow">${steps}</div></div>`;
  }
  bind.guide = (w) => commonBind(w);

  window.EvalCatalog = { render, tabs: TABS.map(([k]) => k), reload: async () => { S.d = null; await load(); draw(); } };
})();
