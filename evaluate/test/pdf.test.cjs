'use strict';
// Tests for evaluate/pdf.js — run: node --test evaluate/test/pdf.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const { renderPdf, textToGlyphHex, loadFont } = require('../pdf.js');

// ---------------------------------------------------------------------------
// A tiny reader for the PDFs pdf.js writes (classic xref table, direct objects)
// ---------------------------------------------------------------------------

function readPdf(buf) {
  const s = buf.toString('latin1');
  const sx = s.lastIndexOf('startxref');
  assert.ok(sx > 0, 'startxref present');
  const xrefOff = parseInt(s.slice(sx + 9).trim(), 10);
  assert.equal(s.slice(xrefOff, xrefOff + 5), 'xref\n', 'startxref points at the xref table');
  const lines = s.slice(xrefOff, s.indexOf('trailer', xrefOff)).split('\n');
  const [first, count] = lines[1].split(' ').map(Number);
  const offsets = {};
  for (let i = 0; i < count; i++) {
    const e = lines[2 + i];
    assert.equal(e.length + 1, 20, `xref entry ${first + i} is 20 bytes`);
    const [off, , kind] = e.split(' ');
    if (kind === 'n') offsets[first + i] = Number(off);
  }
  const trailer = s.slice(s.indexOf('trailer', xrefOff), sx);

  const cache = new Map();
  function obj(n) {
    if (cache.has(n)) return cache.get(n);
    const off = offsets[n];
    const hdr = `${n} 0 obj\n`;
    assert.equal(s.slice(off, off + hdr.length), hdr, `xref offset of object ${n} points at "${n} 0 obj"`);
    const bodyStart = off + hdr.length;
    const si = s.indexOf('\nstream\n', bodyStart);
    const ei = s.indexOf('endobj', bodyStart);
    let res;
    if (si >= 0 && si < ei) {
      const dict = s.slice(bodyStart, si);
      const len = Number(/\/Length (\d+)/.exec(dict)[1]);
      const start = si + 8;
      assert.equal(s.slice(start + len, start + len + 10), '\nendstream', `object ${n}: /Length is exact`);
      let data = buf.subarray(start, start + len);
      if (/\/FlateDecode/.test(dict)) data = zlib.inflateSync(data);
      res = { dict, data };
    } else {
      res = { dict: s.slice(bodyStart, ei) };
    }
    cache.set(n, res);
    return res;
  }
  const ref = (dict, key) => {
    const m = new RegExp(`/${key} (\\d+) 0 R`).exec(dict);
    return m ? Number(m[1]) : null;
  };

  const root = obj(ref(trailer, 'Root'));
  const pagesObj = obj(ref(root.dict, 'Pages'));
  const kids = [...pagesObj.dict.match(/\/Kids \[([^\]]*)\]/)[1].matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  assert.equal(Number(/\/Count (\d+)/.exec(pagesObj.dict)[1]), kids.length);

  const pages = kids.map((k) => {
    const p = obj(k);
    return { dict: p.dict, content: obj(ref(p.dict, 'Contents')).data.toString('latin1') };
  });
  // fonts: resource name -> { cmap: Map(hex gid -> string), dict, file }
  const res = obj(ref(pages[0].dict, 'Resources'));
  const fonts = {};
  for (const m of res.dict.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    const t0 = obj(Number(m[2]));
    const tu = obj(ref(t0.dict, 'ToUnicode')).data.toString('latin1');
    const cmap = new Map();
    for (const e of tu.matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)) {
      const units = e[2].match(/.{4}/g).map((h) => parseInt(h, 16));
      cmap.set(e[1].toLowerCase(), String.fromCharCode(...units));
    }
    const cid = obj(Number(/\/DescendantFonts \[(\d+) 0 R\]/.exec(t0.dict)[1]));
    const desc = obj(ref(cid.dict, 'FontDescriptor'));
    const file = obj(ref(desc.dict, 'FontFile2'));
    fonts[m[1]] = { t0: t0.dict, cid: cid.dict, desc: desc.dict, tounicode: tu, cmap, file };
  }
  return { s, offsets, trailer, info: obj(ref(trailer, 'Info')).dict, pages, fonts, obj };
}

/** Text of a page content stream, decoded through the ToUnicode CMaps. */
function pageText(pdf, content) {
  let font = null;
  let out = '';
  for (const m of content.matchAll(/\/(F\d+) [\d.]+ Tf|<([0-9a-f]+)>|(ET)/g)) {
    if (m[1]) font = pdf.fonts[m[1]];
    else if (m[3]) out += '\n';
    else for (const h of m[2].match(/.{4}/g)) out += font.cmap.get(h) ?? '�';
  }
  return out;
}

const hangulCount = (str) => {
  const c = new Map();
  for (const ch of str) if (ch >= '가' && ch <= '힣') c.set(ch, (c.get(ch) || 0) + 1);
  return c;
};
const allStrings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => allStrings(x, out));
  return out;
};
const count = (hay, needle) => hay.split(needle).length - 1;

function longKorean(n) {
  // deterministic Hangul text with a space roughly every 2-6 syllables
  let s = '';
  let k = 0;
  for (let i = 0; i < n; i++) {
    s += String.fromCharCode(0xac00 + ((i * 7919) % 11172));
    if (++k >= 2 + (i % 5)) { s += ' '; k = 0; }
  }
  return s;
}

// ---------------------------------------------------------------------------

test('every block type; a 6,000-character cell spans pages with the header on each', () => {
  const big = longKorean(6000);
  const blocks = [
    { type: 'h1', text: '평가 보고서' },
    { type: 'stats', items: [{ label: '전체 샘플', value: 120 }, { label: '통과율', value: '82%', color: '#2e7d32', note: '기준 80%' }] },
    { type: 'kv', rows: [['실행 ID', 'run_1'], ['대상', 'Demo API v1'], ['비고', null]] },
    { type: 'h2', text: '요약' },
    { type: 'p', text: '첫 줄입니다.\n둘째 줄\t탭과 함께. English words mixed in, and numbers 12345.' },
    { type: 'p', runs: [{ text: '보통 ' }, { text: '강조', bold: true }, { text: '문제 구절', highlight: '#fff2a8' }, { text: ' 끝' }] },
    { type: 'box', fill: '#e8f5e9', label: '질문', text: '환불 정책이 어떻게 되나요?' },
    { type: 'box', label: '답변', runs: [{ text: '정책상 ' }, { text: '30일 이후에도 환불', highlight: true }, { text: '됩니다.' }] },
    { type: 'code', text: '{\n  "score": 30,\n  "verdict": "실패"\n}' },
    { type: 'spacer', height: 12 },
    { type: 'pagebreak' },
    { type: 'h2', text: '샘플별 결과' },
    {
      type: 'table', fontSize: 8,
      columns: [{ title: '샘플', width: 1 }, { title: '판정', width: 1 }, { title: 'LONGCOL 사유', width: 3 }],
      rows: [['S1', '통과', '짧은 사유'], ['S2', '실패', big], ['S3', true, 3.5], ['S4', null, { text: '셀 객체', highlight: true }]],
    },
  ];
  const footer = 'AgentTA · 시험 실행';
  const buf = renderPdf({ title: '평가 보고서', footer, blocks });
  const pdf = readPdf(buf);
  const n = pdf.pages.length;
  assert.ok(n > 2, `expected more than 2 pages, got ${n}`);

  // header row glyph run, once on every page the table occupies
  const headHex = textToGlyphHex('LONGCOL', { bold: true });
  const tablePages = pdf.pages.map((p, i) => [i, count(p.content, headHex)]).filter(([, c]) => c > 0);
  const firstTablePage = tablePages[0][0];
  assert.ok(n - firstTablePage >= 3, 'the table spans at least three pages');
  for (let i = firstTablePage; i < n; i++) {
    assert.equal(count(pdf.pages[i].content, headHex), 1, `header appears exactly once on page ${i + 1}`);
  }

  // nothing truncated: every Hangul character of the input is on some page
  const texts = pdf.pages.map((p) => pageText(pdf, p.content));
  const repeatedHeaders = '샘플판정LONGCOL 사유'.repeat(n - firstTablePage - 1);
  const want = hangulCount(allStrings(blocks).join('') + footer.repeat(n) + repeatedHeaders);
  const got = hangulCount(texts.join(''));
  assert.equal(got.size, want.size);
  for (const [ch, c] of want) assert.equal(got.get(ch), c, `count of ${ch}`);
  // ... and the long cell reads back in order (line breaks fall at spaces or between syllables)
  const flat = (str) => str.replace(/\s+/g, '');
  const tableText = texts.slice(firstTablePage).join('').replace(/LONGCOL 사유|샘플|판정|AgentTA · 시험 실행|\d+ \/ \d+/g, '');
  assert.ok(flat(tableText).includes(flat(big)), 'long cell text is complete and in order');

  // cell value types
  const all = texts.join('\n');
  assert.match(all, /true/);
  assert.match(all, /3\.5/);
  assert.match(all, /셀 객체/);
  assert.match(texts[n - 1], new RegExp(`${n} / ${n}`));
  assert.match(texts[0], /AgentTA · 시험 실행/);
  // highlight fill and box fill are painted
  assert.ok(pdf.pages[0].content.includes('1 0.949 0.659 rg'), 'yellow highlight colour used');
  assert.ok(pdf.pages[0].content.includes('0.91 0.961 0.914 rg'), 'pale green box fill used');
});

test('file structure: header, EOF, xref offsets, trailer, Info title', () => {
  const buf = renderPdf({ title: '평가 보고서 Report', footer: 'x', blocks: [{ type: 'p', text: 'hello 안녕' }] });
  assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(buf.toString('latin1').trimEnd().endsWith('%%EOF'));
  const pdf = readPdf(buf);   // asserts every xref offset points at "N 0 obj"
  const size = Number(/\/Size (\d+)/.exec(pdf.trailer)[1]);
  assert.equal(Object.keys(pdf.offsets).length, size - 1);
  for (const n of Object.keys(pdf.offsets)) pdf.obj(Number(n));
  const title = /\/Title <([0-9A-F]+)>/.exec(pdf.info)[1];
  assert.ok(title.startsWith('FEFF'), 'title has a UTF-16BE BOM');
  const units = title.slice(4).match(/.{4}/g).map((h) => parseInt(h, 16));
  assert.equal(String.fromCharCode(...units), '평가 보고서 Report');
  assert.match(pdf.trailer, /\/ID \[<[0-9a-f]{32}> <[0-9a-f]{32}>\]/);
  assert.equal(pdf.pages.length, 1);
});

test('ToUnicode CMap maps a glyph to 가 (U+AC00); fonts are Type0/CIDFontType2 Identity-H', () => {
  const pdf = readPdf(renderPdf({ blocks: [{ type: 'p', text: '가나다 ABC' }, { type: 'h2', text: '굵게' }] }));
  const f1 = pdf.fonts.F1;
  const gid = textToGlyphHex('가').toUpperCase();
  assert.ok(f1.tounicode.includes(`<${gid}> <AC00>`), 'bfchar entry for 가');
  assert.match(f1.t0, /\/Subtype \/Type0/);
  assert.match(f1.t0, /\/Encoding \/Identity-H/);
  assert.match(f1.cid, /\/Subtype \/CIDFontType2/);
  assert.match(f1.cid, /\/CIDToGIDMap \/Identity/);
  assert.match(f1.cid, /\/W \[/);
  assert.match(f1.desc, /\/FontName \/[A-Z]{6}\+NanumGothic/);
  assert.ok(pdf.fonts.F2, 'bold face embedded when used');
  assert.equal(pageText(pdf, pdf.pages[0].content).split('\n')[0], '가나다 ABC');
});

test('embedded subset font is small and a valid TrueType file', () => {
  const buf = renderPdf({ title: 't', footer: 'AgentTA', blocks: [{ type: 'h1', text: '짧은 문서' }, { type: 'p', text: '에이전트 신뢰성 평가 — short document, 123.' }] });
  assert.ok(buf.length < 300 * 1024, `pdf is ${buf.length} bytes`);
  const pdf = readPdf(buf);
  const original = loadFont(path.join(__dirname, '..', 'fonts', 'NanumGothic-Regular.ttf'));
  for (const [name, f] of Object.entries(pdf.fonts)) {
    const ttf = f.file.data;
    assert.ok(ttf.length < 600 * 1024, `${name} subset is ${ttf.length} bytes`);
    assert.equal(Number(/\/Length1 (\d+)/.exec(f.file.dict)[1]), ttf.length);
    // whole-font checksum must equal the magic number after checkSumAdjustment
    let sum = 0;
    for (let i = 0; i < ttf.length; i += 4) sum = (sum + ttf.readUInt32BE(i)) >>> 0;
    assert.equal(sum, 0xb1b0afba, 'head.checkSumAdjustment is right');
    const tables = {};
    for (let i = 0; i < ttf.readUInt16BE(4); i++) {
      const o = 12 + 16 * i;
      tables[ttf.toString('latin1', o, o + 4)] = { off: ttf.readUInt32BE(o + 8), len: ttf.readUInt32BE(o + 12), sum: ttf.readUInt32BE(o + 4) };
    }
    for (const t of ['head', 'hhea', 'maxp', 'hmtx', 'loca', 'glyf']) assert.ok(tables[t], `${name} has ${t}`);
    assert.ok(!tables.GSUB && !tables.cmap && !tables.DSIG, 'unneeded tables dropped');
    assert.equal(ttf.readInt16BE(tables.head.off + 50), 1, 'long loca');
    const numGlyphs = ttf.readUInt16BE(tables.maxp.off + 4);
    assert.equal(tables.loca.len, 4 * (numGlyphs + 1));
    if (name === 'F1') assert.equal(numGlyphs, original.numGlyphs, 'glyph ids preserved');
    const glyf = tables.glyf;
    assert.equal(ttf.readUInt32BE(tables.loca.off + 4 * numGlyphs), glyf.len, 'loca ends at glyf length');
  }
});

test('2,000-row table renders in under 2 seconds', () => {
  const rows = [];
  for (let i = 1; i <= 2000; i++) {
    rows.push([`S${i}`, i % 4 ? '통과' : '실패', `응답 ${i}: 에이전트가 질문에 답했고 근거를 ${i % 3 ? '제시했습니다' : '제시하지 않았습니다'}. {"score": ${i % 100}}`, i * 0.5]);
  }
  const t0 = performance.now();
  const buf = renderPdf({ title: 'big', footer: 'AgentTA', blocks: [{ type: 'h1', text: '대량 표' }, { type: 'table', columns: [{ title: '샘플', width: 1 }, { title: '판정', width: 1 }, { title: '사유', width: 5 }, { title: '점수', width: 1, align: 'right' }], rows, fontSize: 8 }] });
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
  const pdf = readPdf(buf);
  assert.ok(pdf.pages.length > 30, `${pdf.pages.length} pages`);
  const headHex = textToGlyphHex('사유', { bold: true });
  for (const p of pdf.pages) assert.equal(count(p.content, headHex), 1);
  const last = pageText(pdf, pdf.pages[pdf.pages.length - 1].content);
  assert.match(last, /S2000/);
});

test('odd input: control chars, tabs, emoji, missing glyphs, unbreakable words, empty values', () => {
  const word = 'x'.repeat(400);
  const buf = renderPdf({
    blocks: [
      { type: 'p', text: 'a\u0000b\u0007c\r\nd\te 😀 ✓ ① − ​끝' },
      { type: 'p', text: '' },
      { type: 'p' },
      { type: 'table', columns: [{ title: 'k', width: 1 }, { title: 'v', width: 1 }], rows: [[word, 'ok'], [], [null, undefined], [0, false]] },
      { type: 'table', columns: [{ title: 'only header' }], rows: [] },
      { type: 'kv', rows: [] },
      { type: 'box', text: '' },
      { type: 'code', text: '' },
      { type: 'stats', items: [] },
    ],
  });
  const pdf = readPdf(buf);
  const text = pdf.pages.map((p) => pageText(pdf, p.content)).join('\n');
  assert.match(text, /abc\nd {4}e \? √ \(1\) - 끝/);
  assert.equal(count(text.replace(/\s+/g, ''), word), 1, 'unbreakable word is split across lines, not cut');
  assert.match(text, /\b0\b/);
  assert.match(text, /false/);
  assert.match(text, /only header/);
});

test('box and code blocks longer than a page continue on the next pages', () => {
  const body = '질문 본문입니다. '.repeat(900);
  const code = Array.from({ length: 150 }, (_, i) => `  line ${i}: "값 ${i}"`).join('\n');
  const blocks = [{ type: 'box', fill: '#e8f5e9', label: '질문', text: body }, { type: 'code', text: code }];
  const pdf = readPdf(renderPdf({ blocks }));
  assert.ok(pdf.pages.length >= 4, `${pdf.pages.length} pages`);
  for (const p of pdf.pages) assert.match(p.content, / re B/, 'every page paints a box background');
  const texts = pdf.pages.map((p) => pageText(pdf, p.content)).join('\n');
  const want = hangulCount(allStrings(blocks).join(''));
  const got = hangulCount(texts);
  for (const [ch, c] of want) assert.equal(got.get(ch), c, `count of ${ch}`);
  const lines = texts.split('\n').filter((l) => /line \d+:/.test(l));
  assert.equal(lines.length, 150);
  lines.forEach((l, i) => assert.equal(l, `  line ${i}: "값 ${i}"`, 'code keeps indentation and order'));
});

test('empty document is a valid one-page PDF; unknown block types throw', () => {
  const pdf = readPdf(renderPdf({}));
  assert.equal(pdf.pages.length, 1);
  assert.throws(() => renderPdf({ blocks: [{ type: 'nope' }] }), /unknown block type/);
});
