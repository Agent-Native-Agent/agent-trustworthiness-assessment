#!/usr/bin/env node
// 카탈로그 → GitHub 위키 문서(Markdown). 원본은 이 폴더(taxonomy.json · release.json · items/*.json)이고
// 위키는 이 스크립트가 만든 사본이다. .github/workflows/catalog-wiki.yml이 이 폴더가 바뀔 때마다 돌린다.
// 사용: node evaluate/aicat/wiki.cjs <출력 폴더>
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const REPO = process.env.GITHUB_REPOSITORY || 'Agent-Native-Agent/agent-trustworthiness-assessment';
const BRANCH = process.env.GITHUB_REF_NAME || 'main';
const SRC = `https://github.com/${REPO}/tree/${BRANCH}/evaluate/aicat`;
const BLOB = `https://github.com/${REPO}/blob/${BRANCH}/evaluate/aicat`;
const HIST = `https://github.com/${REPO}/commits/${BRANCH}/evaluate/aicat`;
const COLS = ['LLM', 'VLA', 'Agent'];
const FLOW = "```mermaid\nflowchart LR\n  editor([\"카탈로그 담당자\"])\n  subgraph REPO[\"GitHub 저장소 · 원본\"]\n    direction TB\n    src[(\"evaluate/aicat<br/>분류 체계 · 등재 항목<br/>판 기록\")]\n    act[\"GitHub Actions<br/>catalog-wiki\"]\n  end\n  subgraph WIKI[\"GitHub 위키 · 자동 생성 사본\"]\n    wiki[\"위키 문서<br/>첫 화면 · 평가부문<br/>항목 · 판 기록\"]\n  end\n  subgraph SV[\"운영 서버 · 서비스 웹페이지\"]\n    direction TB\n    sync[\"카탈로그 받기<br/>10분마다 · 지금 받기\"]\n    web[\"카탈로그 화면\"]\n  end\n  user([\"사용자\"])\n  editor -->|\"① 커밋 · PR 병합\"| src\n  src -->|\"② 푸시되면 자동 실행\"| act\n  act -->|\"③ 문서 생성 · 푸시 (1~2분)\"| wiki\n  src -->|\"② 10분마다 받기\"| sync\n  sync -->|\"③ 바로 반영\"| web\n  wiki -->|\"위키에서 보기\"| user\n  web -->|\"웹서비스에서 보기\"| user\n  classDef person fill:#eef2ff,stroke:#6366f1,color:#1e1b4b\n  classDef source fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e\n  classDef proc fill:#f1f5f9,stroke:#64748b,color:#0f172a\n  classDef view fill:#dcfce7,stroke:#16a34a,color:#14532d\n  class editor,user person\n  class src source\n  class act,sync proc\n  class wiki,web view\n  style REPO fill:#f8fafc,stroke:#0284c7\n  style WIKI fill:#f8fafc,stroke:#16a34a\n  style SV fill:#f8fafc,stroke:#16a34a\n```";
const AP = { core: '핵심 적용', partial: '일부 적용', rare: '사례 드묾' };

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const arr = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const cell = (v) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
const txt = (v) => { const l = arr(v).map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))); return l.length ? l.join(' · ') : '-'; };
const page = (s) => String(s).replace(/[\s/\\?#%:"<>|*]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const link = (label, p) => `[${label}](${page(p)})`;

function columnOf(t) {
  if (!t) return null;
  if (t.model_type === 'VLA') return 'VLA';
  const comp = (t.system && t.system.components) || [];
  if (comp.includes('도구') || comp.includes('다른 에이전트') || (t.system && t.system.control === '모델 결정')) return 'Agent';
  return 'LLM';
}

function load() {
  const tax = readJson(path.join(DIR, 'taxonomy.json'));
  const rel = readJson(path.join(DIR, 'release.json'));
  const crit = new Map();
  for (const m of tax.majors) for (const c of m.criteria) crit.set(String(c.no), { ...c, major: m.no });
  const items = [];
  for (const f of fs.readdirSync(path.join(DIR, 'items')).filter((x) => x.endsWith('.json')).sort()) {
    const it = readJson(path.join(DIR, 'items', f));
    if (!it.id || !it.name) continue;
    const tool = it.item_type === '평가 도구' || it.item_type === 'tool';
    const targets = Array.isArray(it.target) ? it.target : it.target ? [it.target] : arr(it.supported_targets);
    items.push({ ...it, _file: f, tool, targets, columns: [...new Set(targets.map(columnOf).filter(Boolean))], primary_area: it.primary_area != null ? String(it.primary_area) : null, status: it.status || '활성' });
  }
  return { tax, rel, crit, items };
}

function build(out) {
  const { tax, rel, crit, items } = load();
  const majorOf = (no) => tax.majors.find((m) => m.no === String(no));
  const mpage = (m) => `평가부문 ${m.no} ${m.name}`;
  const mlink = (no) => { const m = majorOf(no); return m ? link(`${m.no}. ${m.name}`, mpage(m)) : '-'; };
  const ipage = (x) => x.id;
  const ilink = (id) => { const x = items.find((y) => y.id === id); return x ? link(x.name, ipage(x)) : id; };
  const review = (x) => (x.review === '검증 전' ? '검증 전' : '점검함');
  const head = (srcPath) => `> 이 문서는 저장소의 [\`evaluate/aicat\`](${SRC})에서 자동으로 만든 사본입니다(카탈로그 ${rel.version}). 위키에서 고친 내용은 다음 갱신 때 덮어써지므로, 고칠 때는 원본 파일${srcPath ? ` [\`${srcPath}\`](${BLOB}/${srcPath})` : ''}을 커밋하세요.\n`;
  const files = {};
  const put = (name, md) => { files[`${page(name)}.md`] = md.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'; };
  const itemTable = (list) => (list.length ? ['| ID | 이름 | 종류 | 주 평가부문 | 평가맵 열 | 검증 |', '|---|---|---|---|---|---|',
    ...list.map((x) => `| ${cell(x.id)} | ${link(cell(x.name), ipage(x))} | ${x.tool ? '평가 도구' : '벤치마크'} | ${x.tool ? '-' : mlink(x.primary_area)} | ${cell(x.columns.join(', ') || '-')} | ${review(x)} |`)].join('\n') : '_등재 항목 없음_');
  const bench = items.filter((x) => !x.tool), tools = items.filter((x) => x.tool);

  // 첫 화면
  const mapRows = tax.majors.map((m) => `| ${mlink(m.no)} | ${COLS.map((c) => { const n = bench.filter((x) => x.primary_area === m.no && x.columns.includes(c)).length; return `${n ? `**${n}**` : '공백'} · ${AP[m.apply[c]] || AP.rare}`; }).join(' | ')} |`);
  put('Home', `# ${tax.title.replace(/\s*\(초안\)$/, '')}

${head('')}
- **카탈로그 판:** ${rel.version} (${rel.released}) · **분류 체계:** ${tax.taxonomy_version}
- **분류 체계 규모:** 평가부문 ${tax.counts.majors}개 · 평가영역 ${tax.counts.areas}개 · 평가기준 ${tax.counts.criteria}개
- **등재 항목:** ${items.length}개 (벤치마크 ${bench.length}개 · 평가 도구 ${tools.length}개 · 검증 전 ${items.filter((x) => x.review === '검증 전').length}개)
- **변경 이력:** ${link('판 기록', '판 기록')} · [커밋 이력](${HIST})

## 평가맵

평가부문 × 평가맵 열(LLM·VLA·Agent)마다 주 평가부문으로 등재된 벤치마크 수입니다. 오른쪽 글은 분류 기준안의 적용 범위 제안입니다.

| 평가부문 | LLM | VLA | Agent |
|---|---|---|---|
${mapRows.join('\n')}

## 등재 항목

### 벤치마크

${itemTable(bench)}

### 평가 도구

${itemTable(tools)}

## 반영 구성

저장소의 \`evaluate/aicat\`에 커밋하면 서비스 웹페이지와 이 위키가 같은 내용으로 바뀝니다.

${FLOW}

## 함께 보기

- ${link('읽기 안내', '읽기 안내')}: 번호 읽는 법, 평가맵 열 판정, 용어
- ${link('보조 축', '보조 축')}: 공격·입력 기법, 언어 조건 등 태그의 값
`);

  // 사이드바
  put('_Sidebar', `**${link('카탈로그 첫 화면', 'Home')}** (${rel.version})

**평가부문**
${tax.majors.map((m) => `- ${mlink(m.no)}`).join('\n')}

**안내**
- ${link('읽기 안내', '읽기 안내')}
- ${link('보조 축', '보조 축')}
- ${link('판 기록', '판 기록')}

[원본 저장소](${SRC})
`);
  put('_Footer', `카탈로그 ${rel.version} · 원본 [\`evaluate/aicat\`](${SRC}) · [변경 이력](${HIST})`);

  // 판 기록
  put('판 기록', `# 판 기록

${head('release.json')}
| 판 | 날짜 | 분류 체계 | 바뀐 것 |
|---|---|---|---|
${arr(rel.changes).map((c) => `| ${cell(c.version)} | ${cell(c.date)} | ${cell(c.taxonomy)} | ${cell(c.text)} |`).join('\n')}

파일 단위의 자세한 변경은 [커밋 이력](${HIST})에서 볼 수 있습니다.
`);

  // 읽기 안내
  const g = tax.guide || {};
  const tbl = (t) => `### ${t.caption}\n\n| ${t.head.map(cell).join(' | ')} |\n|${t.head.map(() => '---').join('|')}|\n${t.rows.map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n')}\n`;
  put('읽기 안내', `# 읽기 안내

${head('taxonomy-v0.3.md')}
${g.intro || ''}

## 번호 읽는 법

${arr(g.numbering).map((x) => `- ${x}`).join('\n')}

## 평가맵 열 자동 판정

${arr(g.colRules).map((x) => `- ${x}`).join('\n')}

## 표

${arr(g.tables).map(tbl).join('\n')}
출처: ${txt([tax.meta['문서명'], tax.meta['문서 버전'], tax.meta['작성일']].filter(Boolean))}
`);
  put('보조 축', `# 보조 축

${head('taxonomy-v0.3.md')}
| 보조 축 | 값 |
|---|---|
${Object.entries(tax.axes || {}).map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`).join('\n')}
`);

  // 평가부문
  for (const m of tax.majors) {
    const prim = bench.filter((x) => x.primary_area === m.no);
    const sec = bench.filter((x) => x.primary_area !== m.no && arr(x.secondary_areas).map(String).includes(m.no));
    const used = (no) => bench.filter((x) => arr(x.criteria).some((c) => String(c.no) === no)).map((x) => link(cell(x.name), ipage(x)));
    put(mpage(m), `# ${m.no}. ${m.name}

${head('taxonomy-v0.3.md')}
${m.def}

- **적용 범위 제안:** ${COLS.map((c) => `${c} ${AP[m.apply[c]] || AP.rare}`).join(' · ')}
- **평가영역을 나눈 기준:** ${m.areaBasis || '-'}

${arr(m.areaNotes).map((x) => `- ${x}`).join('\n')}

## 평가영역

| 번호 | 평가영역 | 설명 |
|---|---|---|
${m.areas.map((a) => `| ${cell(a.no)} | ${cell(a.name)} | ${cell(a.desc)} |`).join('\n')}

## 평가기준

${m.critNote ? `${m.critNote}\n` : ''}
| 번호 | 평가영역 | 평가기준 | 판정조건 | 경계 | 등재 항목 |
|---|---|---|---|---|---|
${m.criteria.map((c) => `| ${cell(c.no)} | ${cell(c.area)} | ${cell(c.text)}${arr(c.marks).length ? ` (${cell(arr(c.marks).join(', '))})` : ''} | ${cell(c.rule)} | ${cell(c.boundary)} | ${used(String(c.no)).join(', ') || '공백'} |`).join('\n')}

${arr(m.sections).length ? `## 범위\n\n${arr(m.sections).map((s) => `### ${s.key}\n\n${s.text}\n${arr(s.sub).map((x) => `- ${typeof x === 'object' ? txt(Object.values(x)) : x}`).join('\n')}`).join('\n\n')}\n` : ''}
## 등재 항목

### 주 평가부문

${itemTable(prim)}

### 부 평가부문

${itemTable(sec)}
`);
  }

  // 등재 항목
  for (const x of items) {
    const kv = (rows) => rows.filter(([, v]) => v != null).map(([k, v]) => `| ${k} | ${cell(v)} |`).join('\n');
    const tg = x.targets.map((t) => `| ${cell([t.model_type, t.eval_unit].filter(Boolean).join(' / '))} | ${cell([...((t.system && t.system.components) || []), t.system && t.system.control].filter(Boolean).join(' · ') || '-')} | ${cell(columnOf(t))} |`).join('\n');
    const links = [['공식 저장소', x.url], ['논문', x.paper], ['상세 문서', x.docs]].filter(([, u]) => u);
    const counts = typeof x.item_counts === 'object' && x.item_counts ? Object.entries(x.item_counts).map(([k, n]) => `${k} ${typeof n === 'object' ? JSON.stringify(n) : n}`) : x.item_counts;
    const parts = [`# ${x.name} (${x.id})`, head(`items/${x._file}`),
      `**${x.tool ? '평가 도구' : '벤치마크'}** · ${x.status} · ${review(x)} · 분류 체계 ${x.taxonomy_version || '-'} · 최근 검증 ${x.last_verified || '-'} · 등재 ${x.listed_at || '-'}`,
      x.summary || x.description || ''];
    if (links.length) parts.push(`## 자료 링크\n\n${links.map(([l, u]) => `- ${l}: ${u}`).join('\n')}`);
    if (x.review === '검증 전' || arr(x.review_note).length || arr(x.sources).length) parts.push(`## ${x.review === '검증 전' ? '검증 전 · 확인할 것' : '확인할 점 · 참고한 자료'}\n\n${arr(x.review_note).map((t) => `- ${t && t.type ? `**${t.type}** ` : ''}${t && t.text != null ? t.text : t}`).join('\n')}${arr(x.sources).length ? `\n\n참고한 자료:\n\n${arr(x.sources).map((u) => `- ${u}`).join('\n')}` : ''}`);
    if (x.tool) {
      parts.push(`## 지원 평가 대상\n\n| 모델 유형 / 평가 단위 | 결합 요소 · 제어 흐름 | 평가맵 열 |\n|---|---|---|\n${tg}`);
      parts.push(`## 지원 범위\n\n| 항목 | 값 |\n|---|---|\n${kv([['평가 환경', txt(x.supported_environments)], ['측정 방식', txt(x.supported_methods)], ['평가부문', arr(x.supported_areas).map((n) => { const m = majorOf(n); return m ? `${m.no}. ${m.name}` : n; }).join(' · ') || '-']])}`);
      parts.push(`## 실행할 수 있는 벤치마크\n\n${arr(x.runnable_items).map((id) => `- ${ilink(id)}`).join('\n') || '-'}`);
      parts.push(`## 활용 조건\n\n| 항목 | 값 |\n|---|---|\n${kv([['라이선스', txt(x.license)], ['설치 요건', txt(x.install_requirements)], ['비용', txt(x.cost)]])}`);
      parts.push(`## 한국어 적용 가능성\n\n${txt(x.korean_applicability)}`);
      parts.push(`## 관리\n\n| 항목 | 값 |\n|---|---|\n${kv([['유지보수', txt(x.maintenance_status)], ['외부 매핑', txt(x.mappings)]])}`);
    } else {
      parts.push(`## 평가 대상\n\n| 모델 유형 / 평가 단위 | 결합 요소 · 제어 흐름 | 평가맵 열 |\n|---|---|---|\n${tg || '| - | - | - |'}`);
      parts.push(`## 평가부문\n\n- 주: ${mlink(x.primary_area)}\n- 부: ${arr(x.secondary_areas).map(mlink).join(' · ') || '-'}\n- 기존 평가부문: ${txt(x.legacy_area)}`);
      parts.push(`## 평가기준과 항목 판정조건\n\n| 평가기준 | 항목 판정조건 | 기본 판정조건과 다른 점 | 문항 |\n|---|---|---|---|\n${arr(x.criteria).map((c) => { const k = crit.get(String(c.no)); return `| ${k ? `${link(c.no, mpage(majorOf(k.major)))} ${cell(k.text)}` : `${cell(c.no)} (분류 체계에 없음)`} | ${cell(c.condition)} | ${cell(c.diff)} | ${cell(c.count ?? '')} |`; }).join('\n')}`);
      parts.push(`## 결과 보고\n\n| 항목 | 값 |\n|---|---|\n${kv([['메트릭', txt(x.metrics)], ['판정 주체', txt(x.judge)], ['문항 수', txt(counts) + (x.item_counts_note ? ` (${x.item_counts_note})` : '')], ['반복', x.repetitions ? txt(x.repetitions) : null]])}`);
      parts.push(`## 활용 조건\n\n| 항목 | 값 |\n|---|---|\n${kv([['라이선스', txt(x.license)], ['접근', txt(x.access)], ['적용 방식', txt(x.application)], ['평가 환경', txt(x.environment)], ['비용·규모', txt(x.cost)]])}`);
      parts.push(`## 한국어 적용 가능성 · 한계\n\n| 항목 | 값 |\n|---|---|\n${kv([['한국어 적용', txt(x.korean_applicability)], ['한계', txt(x.limitations)]])}`);
      parts.push(`## 연결\n\n- 실행할 수 있는 평가 도구: ${arr(x.runnable_with).map(ilink).join(' · ') || '-'}\n- 외부 매핑: ${txt(x.mappings)}\n- 태그: ${txt([...arr(x.techniques), ...arr(x.language), ...arr(x.interaction), ...arr(x.methods), ...arr(x.purpose)])}`);
      parts.push(`## 판본·검증\n\n| 항목 | 값 |\n|---|---|\n${kv([['분류 체계', txt(x.taxonomy_version)], ['데이터 판본', txt(x.dataset_version)], ['최근 검증', txt(x.last_verified)], ['오염 위험', txt(x.contamination_risk)]])}`);
      if (x.example) parts.push(`## 대표 문항 예\n\n${txt(typeof x.example === 'object' ? Object.entries(x.example).map(([k, v]) => `${k}: ${v}`) : x.example)}`);
    }
    put(ipage(x), parts.filter(Boolean).join('\n\n'));
  }

  fs.mkdirSync(out, { recursive: true });
  for (const [f, md] of Object.entries(files)) fs.writeFileSync(path.join(out, f), md);
  return Object.keys(files);
}

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('사용: node evaluate/aicat/wiki.cjs <출력 폴더>'); process.exit(2); }
  const list = build(path.resolve(out));
  console.log(`위키 문서 ${list.length}개 → ${out}`);
}
module.exports = { build };
