# 개요 문법

deck.html 의 `<script type="text/markdown" id="outline">` 안에 쓴다. anahub.io "내 발표"와 같은 문법(머리 블록만 이 키트 전용).

```
---
title: 발표 제목
subtitle: 한 줄 부제
speaker: 이름 · 소속 직함
event: 행사명
date: 2026-12-10
logos: ../ana-logo.png, ../aifactory-logo.png     # 머리줄 오른쪽 로고(쉼표). 비우면 없음
brandlogo: ../ana-logo.png                         # 표지 큰 로고
brandname: ANA                                     # 표지 큰 글자
brandsub: Agent‑Native Agent
brand: on                                          # off 면 표지 브랜드 줄 숨김
---
@태그: 핵심어 1, 핵심어 2, 핵심어 3                 # 표지 칩(없으면 구역 제목이 칩)

# 1. 구역 제목
구역 설명 한 줄                                    # 있으면 구역 표지 한 장(목차)

## 슬라이드 제목
핵심 문장 — 제목 밑 부제                            # 첫 일반 줄
@그림:overview                                      # diagrams.js 의 DK.def('overview', …)
- **키워드** 설명                                   # 항목(있으면 그림 + 오른쪽 요약)
> 예시 문장                                          # 예시 상자
![캡션](img/screen.jpg)                             # 캡처(1장 = 전체, 2~4장 = 격자)

::: 설명
문서용 상세 설명(여러 줄). 슬라이드에는 나오지 않는다 — window.DECK.outline 의 .doc 로 읽을 수 있다.
:::
```

주의
- `**굵게**` 안에 `*` 를 쓰지 않는다(`model/*.yaml` 같은 글은 항목 키에 넣지 말 것).
- 줄 맨 앞의 `#` 개수가 구역(1개)과 슬라이드(2~4개)를 가른다.
- 그림 이름은 영문 · 숫자 · `-` · `_` 만.
- `</script>` 를 개요 안에 쓰면 안 된다.
- 주소 끝에 `#5` 를 붙이면 5번째 장부터, `?all` 이면 모든 장을 세로로(검토 · 인쇄).
