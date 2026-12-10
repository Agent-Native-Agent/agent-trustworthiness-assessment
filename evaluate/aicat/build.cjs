'use strict';
// evaluate/aicat/build.cjs — 분류 기준안 md(taxonomy-v<버전>.md)를 화면용 taxonomy.json으로 바꾼다.
// 카탈로그(운영자·TTA 전용 '카탈로그' 메뉴, 2026-12-09 지시). 기존 평가 서비스의 공통 표준(catalog.js)과는 연결하지 않는다.
// 쓰는 법: node evaluate/aicat/build.cjs [md 파일]  → 같은 폴더 taxonomy.json
const fs = require('node:fs');
const path = require('node:path');
const SRC = process.argv[2] || path.join(__dirname, 'taxonomy-v0.3.md');
const md = fs.readFileSync(SRC, 'utf8').replace(/\r/g, '');
const L = md.split('\n');
const clean = (s) => String(s || '').replace(/\\([~_*\[\]()#|.+!>-])/g, '$1').replace(/\*\*/g, '').trim();
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(clean);
// 표 하나: 머리 줄 index부터
function tableAt(i) {
  const head = cells(L[i]); const rows = [];
  for (let j = i + 2; j < L.length && L[j].trim().startsWith('|'); j++) rows.push(cells(L[j]));
  return { head, rows, end: i + 2 + rows.length };
}
// 캡션(〈표 N〉 …)으로 표 찾기: 캡션 바로 위 표
function tableByCaption(re) {
  const k = L.findIndex((x) => x.startsWith("**") && re.test(x));
  if (k < 0) return null;
  let e = k - 1; while (e >= 0 && !L[e].trim().startsWith('|')) e--;
  let s = e; while (s > 0 && L[s - 1].trim().startsWith('|')) s--;
  const t = tableAt(s); t.caption = clean(L[k]).replace(/^〈표 \d+〉\s*/, ''); return t;
}
const meta = {};
{ const t = tableAt(L.findIndex((x) => /^\| 항목 \| 내용 \|/.test(x))); for (const [k, v] of t.rows) meta[k] = v; }
const version = (meta['문서 버전'] || '').match(/v[\d.]+/)?.[0] || 'v0';
// 평가부문 정의·적용(표 4)
const t4 = tableByCaption(/〈표 4〉/);
const AP = { '●': 'core', '○': 'partial', '–': 'rare', '-': 'rare' };
const majors = t4.rows.map((r) => { const m = r[0].match(/^(\d+)\.\s*(.+)$/); return { no: m[1], name: m[2], apply: { LLM: AP[r[1]], VLA: AP[r[2]], Agent: AP[r[3]] }, def: r[4] }; });
// 4장 카드
for (const mj of majors) {
  const h = L.findIndex((x) => x.startsWith(`### 4.${mj.no} `));
  let end = h + 1; while (end < L.length && !/^#{2,3} /.test(L[end])) end++;
  const card = { fields: [], areaBasis: '', areaNotes: {}, notes: [] };
  let cur = null;
  for (let i = h + 1; i < end; i++) {
    const s = L[i];
    const top = s.match(/^- ([^:]+?):\s*(.*)$/);
    if (top) { cur = { key: clean(top[1]), text: clean(top[2]), sub: [] }; card.fields.push(cur); continue; }
    const sub = s.match(/^\s{2,}- (.*)$/);
    if (sub && cur) { cur.sub.push(clean(sub[1])); continue; }
    if (s.trim().startsWith('|')) { const t = tableAt(i); card.table = t; i = t.end - 1; continue; }
    if (/〈표 \d+〉/.test(s)) { card.tableCaption = clean(s).replace(/^〈표 \d+〉\s*/, ''); continue; }
  }
  const f = (k) => card.fields.find((x) => x.key === k);
  const ar = f('평가영역');
  mj.areaBasis = ar ? ar.text : '';
  const areaLines = ar ? ar.sub.filter((x) => !x.startsWith('※')) : [];
  mj.areaNotes = ar ? ar.sub.filter((x) => x.startsWith('※')).map((x) => x.replace(/^※\s*/, '')) : [];
  const areaDesc = {}; for (const a of areaLines) { const m = a.match(/^([^:]+?)(?::\s*(.*))?$/); let k = m[1].trim(), d = (m[2] || '').trim(); areaDesc[k] = d; }
  mj.sections = card.fields.filter((x) => !['정의', '평가영역', '평가기준'].includes(x.key)).map((x) => ({ key: x.key, text: x.text, sub: x.sub }));
  const fc = f('평가기준'); mj.critNote = fc ? fc.text : '';
  const hd = card.table.head;
  const ix = (n) => hd.findIndex((x) => x.startsWith(n));
  const crits = card.table.rows.map((r) => ({ no: r[ix('번호')], area: r[ix('평가영역')], text: r[ix('평가기준')], observe: r[ix('관측 대상')], rule: r[ix('기본 판정조건')], boundary: r[ix('경계')] }));
  const names = new Set(crits.map((c) => c.area));
  for (const k of Object.keys(areaDesc)) if (!names.has(k)) { const pm = k.match(/^(.+?)\((.+)\)$/); if (pm && names.has(pm[1].trim())) { areaDesc[pm[1].trim()] = areaDesc[k] || pm[2]; delete areaDesc[k]; } }
  const areas = [];
  for (const c of crits) { let a = areas.find((x) => x.name === c.area); if (!a) { a = { no: c.no.split('.').slice(0, 2).join('.'), name: c.area, desc: areaDesc[c.area] || '' }; areas.push(a); } }
  for (const k of Object.keys(areaDesc)) if (!areas.find((a) => a.name === k)) throw new Error(`평가영역 '${k}'(4.${mj.no})의 평가기준이 표에 없음`);
  mj.areas = areas; mj.criteria = crits; mj.tableCaption = card.tableCaption || '';
}
// 부록: 표시(측정형·조건부) + 대조
const ap = L.findIndex((x) => /^## 부록\. 평가기준 전체 목록/.test(x));
const at = tableAt(L.findIndex((x, i) => i > ap && /^\| 번호 \| 평가부문/.test(x)));
const appx = new Map(at.rows.map((r) => [r[0], r]));
let n = 0;
for (const mj of majors) for (const c of mj.criteria) {
  n++;
  const r = appx.get(c.no); if (!r) throw new Error(`부록에 ${c.no} 없음`);
  if (r[3] !== c.text) throw new Error(`${c.no} 문장 다름: ${r[3]} ≠ ${c.text}`);
  if (r[2] !== c.area) throw new Error(`${c.no} 평가영역 다름`);
  c.marks = r[4] ? r[4].split(/[,·]\s*/).map((x) => x.trim()).filter(Boolean) : [];
}
if (n !== appx.size) throw new Error(`카드 평가기준 ${n}개 ≠ 부록 ${appx.size}개`);
// 읽기 안내·용어
const pick = (re) => { const t = tableByCaption(re); return t ? { caption: t.caption, head: t.head, rows: t.rows } : null; };
const guide = {
  intro: clean(L[L.findIndex((x) => /^## 읽기 안내/.test(x)) + 2]),
  numbering: (() => { const k = L.findIndex((x) => x.startsWith('번호는 다음 규칙으로')); const out = []; for (let i = k + 2; i < L.length && L[i].startsWith('- '); i++) out.push(clean(L[i].slice(2))); return out; })(),
  colRules: (() => { const k = L.findIndex((x) => x.startsWith('평가맵의 열은 다음 규칙으로')); const out = []; for (let i = k + 2; i < L.length && L[i].startsWith('- '); i++) out.push(clean(L[i].slice(2))); return out; })(),
  tables: [pick(/〈표 1〉/), pick(/〈표 2〉/), pick(/〈표 3〉/), pick(/〈표 6〉/), pick(/〈표 11〉/)].filter(Boolean),
};
// 보조 축 값(필터용)
const t6 = pick(/〈표 6〉/);
const axes = {};
for (const [k, v] of t6.rows) axes[k] = v;
const counts = { majors: majors.length, areas: majors.reduce((s, m) => s + m.areas.length, 0), criteria: n };
const out = { taxonomy_version: version, title: clean(L[0].replace(/^# /, '')), meta, date: meta['작성일'] || '', counts, majors, guide, axes, source: path.basename(SRC), built_at: new Date().toISOString() };
fs.writeFileSync(path.join(__dirname, 'taxonomy.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ version, counts, marks: majors.flatMap((m) => m.criteria.filter((c) => c.marks.length).map((c) => c.no + ':' + c.marks.join('/'))) }));
