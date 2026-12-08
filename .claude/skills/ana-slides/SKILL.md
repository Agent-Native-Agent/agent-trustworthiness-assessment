---
name: ana-slides
description: ANA 이론 슬라이드 스타일(anahub.io)의 16:9 발표 자료와 SVG 다이어그램을 만든다. 발표 개요(마크다운 비슷한 글) → 슬라이드, 1200×540 캔버스의 개념 다이어그램(행위자 원 · 부품 상자 · 점선 묶음 · 변 가운데를 잇는 화살표), 장마다 PNG 검토와 PDF 내보내기, 도형 침범 · 글 겹침 자동 검사까지. "발표 자료 만들어", "다이어그램 위주 슬라이드", "아키텍처 그림", "ANA 스타일 슬라이드", "개념도 그려" 같은 요청에 쓴다.
---

# ANA 슬라이드 · 다이어그램 스킬

anahub.io 이론(배우기) 탭과 "내 발표"가 쓰는 것과 **같은 슬라이드 HTML · CSS · 다이어그램 도구**를 독립 실행판으로 묶은 것이다. 결과물은 브라우저에서 넘겨 보는 발표, 장마다 PNG, 1280×720 PDF.

## 들어 있는 것

| 경로 | 내용 |
|---|---|
| `assets/slide-kit.css` | 색 토큰(라이트/다크) + 슬라이드 레이아웃(표지 · 구역 · 개념 · 그림 전체 · 그림 격자) + 인쇄 |
| `assets/diagram-kit.js` | 다이어그램 헬퍼 `window.DK` (T B P C F N D W ep bx bc BB chips chipsC lbl R S …) |
| `assets/deck.js` | 개요 읽기 → 슬라이드 그리기, 넘침 맞춤(fitSlide), 키보드 넘기기, `?all` 모두 보기 |
| `assets/template/` | 새 발표 시작점: `deck.html`(개요) + `diagrams.js`(그림) |
| `scripts/render.cjs` | 장마다 PNG · PDF · 배치 검사(check.json) |
| `references/` | 슬라이드 규칙 · 다이어그램 문법 · 개요 문법 — **만들기 전에 읽는다** |

## 작업 순서

1. **이야기 먼저.** 전체 그림 한 장 → 세부(구성 요소 → 문제 → 해법 → 사례 → 도입 → 결론) 순서로 구역을 잡는다. `references/slide-rules.md`.
2. **새 폴더 만들기.** `assets/template/` 를 복사해 발표 폴더로 쓴다(상대 경로 `../slide-kit.css` 등은 복사 위치에 맞게 고친다. 가장 쉬운 방법은 `assets/` 아래에 새 폴더를 두는 것).
3. **개요 쓰기.** `deck.html` 의 `<script type="text/markdown" id="outline">` 만 고친다. 문법은 `references/outline-syntax.md`. 슬라이드 대부분은 `@그림:이름` 으로 다이어그램을 건다.
4. **그림 그리기.** `diagrams.js` 에 `DK.def('이름', (K) => { … })` 로 그림 하나씩. 문법 · 좌표 · 연결선 규칙은 `references/diagram-grammar.md`, 실제 예는 `examples/rnd-diagrams.js`.
5. **찍고 보기 (반드시).**
   ```bash
   node scripts/render.cjs <발표 폴더>/deck.html out --pdf      # 전체
   node scripts/render.cjs <발표 폴더>/deck.html out --only 4,7  # 고친 장만
   ```
   - 콘솔의 검사 결과(arrow-into-shape · text-overlap · text-overflow · overflow)를 0으로 만든다.
   - 그다음 **PNG 를 직접 열어 본다** — 검사는 단서일 뿐이다. 화살표 머리/꼬리, 이름표 위치, 빈 공간 쏠림, 글자 크기를 눈으로 확인한다.
6. **고치고 다시 찍기**를 문제가 없을 때까지 반복. 끝나면 `out/deck.pdf` 를 넘긴다.

render.cjs 는 `playwright` 가 필요하다: `npm i -D playwright && npx playwright install chromium` (또는 `playwright-core` + `CHROME=/path/to/chrome`).

## 꼭 지킬 것 (요약 — 자세히는 references)

- 슬라이드는 **다이어그램 위주**. 글 목록만 있는 장은 최소로. 한 장으로 표현할 수 있으면 한 장.
- 제목 · 항목은 **개조식 명사형**("기존 방식의 한계", "해결 과제"). 질문 · 메시지 문장 제목 금지.
- 제목에 **개수 붙이지 않기**("아홉 가지 과제", "세 논리 영역" ✗ → "해결 과제", "논리 영역").
- 상단 제목과 바로 밑 부제(핵심 문장)가 **같은 말을 반복하지 않게**.
- 표지 칩은 **주요 태그만**(`@태그:`) — 목차처럼 보이지 않게.
- 화살표는 **도형 변의 가운데**에서 나가고 들어가며, **도형 안으로 들어가지 않는다**. 머리 · 몸통 · 꼬리가 또렷해야 하고, 연결선은 도형을 다 그린 뒤 **맨 위 층**에 그린다.
- 화면 캡처는 **16:9** 로 다시 찍어 넣는다(`![설명](주소)`).
- 숫자 표식은 ①② 같은 원문자 대신 `N(x, y, '1')` — 원문자는 글꼴에 따라 깨진다.

## 사이트(anahub.io "내 발표")로 옮기기

개요 문법이 같으므로 `---` 머리 블록을 뺀 개요를 "내 발표" 편집 창에 붙여 넣으면 된다. 그림은 사이트의 `site-diagrams.js` 에 함수로 추가해야 한다(`DK.def` 본문을 그대로 옮기고 `K.id('x')` 를 `ID = 'x'` 로).
