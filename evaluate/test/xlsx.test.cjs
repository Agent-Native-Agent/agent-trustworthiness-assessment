'use strict';
// node --test evaluate/test/xlsx.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const path = require('node:path');

const {
  readZip, writeZip, readXlsx, writeXlsx, csvSafe, toCsv, parseCsv, crc32, colName, safeSheetNames, MAX_CELL_CHARS,
} = require(path.join(__dirname, '..', 'xlsx.js'));

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_R = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ───── helpers ─────

/** 아주 작은 well-formedness 검사: 태그 균형, 속성 따옴표, 엔티티, 금지 제어문자, 루트 1개 */
function assertWellFormed(xml, label) {
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xml), `${label}: illegal XML char`);
  const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*="[^"<]*")*)\s*(\/?)>/y;
  const badAmp = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;
  const stack = [];
  let roots = 0;
  let pos = 0;
  while (pos < body.length) {
    const lt = body.indexOf('<', pos);
    const text = body.slice(pos, lt < 0 ? body.length : lt);
    assert.ok(!text.includes('>') && !badAmp.test(text), `${label}: bad text near ${JSON.stringify(text.slice(0, 40))}`);
    if (lt < 0) break;
    tagRe.lastIndex = lt;
    const m = tagRe.exec(body);
    assert.ok(m, `${label}: bad tag at ${lt}: ${body.slice(lt, lt + 80)}`);
    assert.ok(!badAmp.test(m[3]), `${label}: bad entity in attributes of <${m[2]}>`);
    if (m[1]) {
      assert.equal(stack.pop(), m[2], `${label}: mismatched </${m[2]}>`);
    } else {
      if (!stack.length) roots++;
      if (!m[4]) stack.push(m[2]);
    }
    pos = tagRe.lastIndex;
  }
  assert.equal(stack.length, 0, `${label}: unclosed ${stack.join(',')}`);
  assert.equal(roots, 1, `${label}: expected exactly one root element`);
}

/** writeZip 으로 만든 항목 1개짜리 zip 의 헤더를 고친다 (local 은 0, central 은 EOCD 가 가리키는 곳) */
function patchSingle(zip, fn) {
  const b = Buffer.from(zip);
  const eocd = b.length - 22;
  fn(b, 0, b.readUInt32LE(eocd + 16), eocd);
  return b;
}
const setSize = (size) => (b, lo, cen) => { b.writeUInt32LE(size, lo + 22); b.writeUInt32LE(size, cen + 24); };

function replaceAll(buf, from, to) {
  const a = Buffer.from(from);
  const z = Buffer.from(to);
  assert.equal(a.length, z.length);
  let i = 0;
  let count = 0;
  while ((i = buf.indexOf(a, i)) !== -1) { z.copy(buf, i); i += a.length; count++; }
  return count;
}

function xlsxFromParts(parts) {
  return writeZip(Object.entries(parts).map(([name, data]) => ({ name, data })));
}

const CONTENT_TYPES = HEAD +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '</Types>';
const ROOT_RELS = HEAD + `<Relationships xmlns="${NS_PKG_R}"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

// ───── CRC / ZIP ─────

test('crc32 known vectors', () => {
  assert.equal(crc32(''), 0);
  assert.equal(crc32('123456789'), 0xCBF43926);
  assert.equal(crc32(Buffer.from('The quick brown fox jumps over the lazy dog')), 0x414FA339);
  // 이어서 계산
  assert.equal(crc32('6789', crc32('12345')), 0xCBF43926);
});

test('writeZip → readZip round trip (Korean names, empty file, binary, directory)', () => {
  const bin = Buffer.alloc(100_000);
  for (let i = 0; i < bin.length; i++) bin[i] = (i * 2654435761) >>> 24;
  const zip = writeZip([
    { name: 'a.txt', data: 'hello' },
    { name: 'docs/한글 이름.txt', data: '안녕하세요' },
    { name: 'empty.bin', data: Buffer.alloc(0) },
    { name: 'bin/data.bin', data: bin },
    { name: 'dir/', data: '' },
  ]);
  const files = readZip(zip);
  assert.deepEqual([...files.keys()], ['a.txt', 'docs/한글 이름.txt', 'empty.bin', 'bin/data.bin']);
  assert.equal(files.get('a.txt').toString(), 'hello');
  assert.equal(files.get('docs/한글 이름.txt').toString(), '안녕하세요');
  assert.equal(files.get('empty.bin').length, 0);
  assert.ok(files.get('bin/data.bin').equals(bin));
});

test('writeZip refuses unsafe or duplicate names', () => {
  for (const name of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', '..\\x', '']) {
    assert.throws(() => writeZip([{ name, data: 'x' }]), TypeError, name);
  }
  assert.throws(() => writeZip([{ name: 'a', data: '1' }, { name: 'a', data: '2' }]), TypeError);
});

test('zip bomb (50MB of zeros) is rejected by declared ratio', () => {
  const bomb = writeZip([{ name: 'zeros.bin', data: Buffer.alloc(50_000_000) }]);
  assert.ok(bomb.length < 200_000);
  assert.throws(() => readZip(bomb), (e) => e.code === 'ZIP_RATIO' || e.code === 'ZIP_TOO_LARGE');
  assert.throws(() => readZip(bomb), { code: 'ZIP_RATIO' });
  // 압축률 제한을 풀어도 총 크기 제한에 걸린다
  assert.throws(() => readZip(bomb, { maxRatio: Infinity, maxTotalUncompressed: 10_000_000 }), { code: 'ZIP_TOO_LARGE' });

  // 헤더가 거짓(1000바이트라고 선언)이어도 실제 해제량으로 막힌다
  const liar = patchSingle(bomb, setSize(1000));
  assert.throws(() => readZip(liar), { code: 'ZIP_RATIO' });
  assert.throws(() => readZip(liar, { maxRatio: Infinity, maxTotalUncompressed: 5_000_000 }), { code: 'ZIP_TOO_LARGE' });
});

test('small size lie / CRC corruption → ZIP_INVALID', () => {
  const zip = writeZip([{ name: 'a.txt', data: 'hello world '.repeat(10) }]);
  assert.throws(() => readZip(patchSingle(zip, setSize(50))), { code: 'ZIP_INVALID' });
  const badCrc = patchSingle(zip, (b, lo, cen) => { b.writeUInt32LE(0xDEADBEEF, lo + 14); b.writeUInt32LE(0xDEADBEEF, cen + 16); });
  assert.throws(() => readZip(badCrc), { code: 'ZIP_INVALID', message: /CRC/ });
});

test('too many entries / total size limits', () => {
  const zip = writeZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
  assert.equal(readZip(zip).size, 5);
  assert.throws(() => readZip(zip, { maxEntries: 3 }), { code: 'ZIP_TOO_MANY_ENTRIES' });
  assert.throws(() => readZip(zip, { maxTotalUncompressed: 3 }), { code: 'ZIP_TOO_LARGE' });
});

test('truncated or garbage input → ZIP_INVALID', () => {
  const zip = writeXlsx([{ name: 'S', rows: [['a', 1]] }]);
  assert.throws(() => readZip(zip.subarray(0, Math.floor(zip.length / 2))), { code: 'ZIP_INVALID' });
  assert.throws(() => readZip(zip.subarray(0, zip.length - 5)), { code: 'ZIP_INVALID' });
  assert.throws(() => readZip(Buffer.alloc(0)), { code: 'ZIP_INVALID' });
  assert.throws(() => readZip(Buffer.from('not a zip file at all, just some text that is long enough')), { code: 'ZIP_INVALID' });
  assert.throws(() => readZip('string'), { code: 'ZIP_INVALID' });
  assert.throws(() => readXlsx(zip.subarray(0, Math.floor(zip.length / 2))), { code: 'ZIP_INVALID' });
  // central directory 만 남기고 데이터 일부를 0 으로 덮으면 → 해제 실패/CRC 불일치
  const broken = Buffer.from(zip);
  broken.fill(0, 40, 200);
  assert.throws(() => readZip(broken), { code: 'ZIP_INVALID' });
});

test('path traversal and absolute entry names are rejected', () => {
  const cases = [['xx/evil.txt', '../evil.txt'], ['xetc/passwd', '/etc/passwd'], ['Cx\\evil.txt', 'C:\\evil.txt'], ['a\\xx\\b.txt', 'a\\..\\b.txt']];
  for (const [safe, evil] of cases) {
    const zip = Buffer.from(writeZip([{ name: safe, data: 'hi' }]));
    assert.equal(replaceAll(zip, safe, evil), 2); // local + central
    assert.throws(() => readZip(zip), { code: 'ZIP_INVALID', message: /unsafe entry name/ }, evil);
  }
});

test('encrypted, unsupported method and zip64 → ZIP_UNSUPPORTED', () => {
  const zip = writeZip([{ name: 'a.txt', data: 'secret' }]);
  const enc = patchSingle(zip, (b, lo, cen) => { b.writeUInt16LE(1, lo + 6); b.writeUInt16LE(1, cen + 8); });
  assert.throws(() => readZip(enc), { code: 'ZIP_UNSUPPORTED', message: /encrypted/ });
  const aes = patchSingle(zip, (b, lo, cen) => { b.writeUInt16LE(99, lo + 8); b.writeUInt16LE(99, cen + 10); });
  assert.throws(() => readZip(aes), { code: 'ZIP_UNSUPPORTED' });
  const bzip2 = patchSingle(zip, (b, lo, cen) => { b.writeUInt16LE(12, lo + 8); b.writeUInt16LE(12, cen + 10); });
  assert.throws(() => readZip(bzip2), { code: 'ZIP_UNSUPPORTED', message: /method 12/ });
  const z64 = patchSingle(zip, (b, lo, cen, eocd) => { b.writeUInt32LE(0xFFFFFFFF, eocd + 16); });
  assert.throws(() => readZip(z64), { code: 'ZIP_UNSUPPORTED', message: /ZIP64/ });
  const z64entry = patchSingle(zip, (b, lo, cen) => { b.writeUInt32LE(0xFFFFFFFF, cen + 24); });
  assert.throws(() => readZip(z64entry), { code: 'ZIP_UNSUPPORTED', message: /ZIP64/ });
});

// ───── XLSX 쓰기 → 읽기 ─────

test('writeXlsx → readXlsx round trip keeps types exactly', () => {
  const evalRows = [
    ['항목', '설명', '점수', '통과', '메모'],
    ['정확성', '에이전트가 사실을 지어내지 않는가', 30, true, '30'],
    ['=1+1', '+82-10-1234-5678', -5.25, false, '@SUM(A1)'],
    ['-x', '  앞뒤 공백  ', 0, null, '줄1\n줄2\r\n줄3'],
    ['_x000D_ 리터럴', 'tab\there', 1e21, 'a&b<c>"d"\'e ]]>', '😀 이모지'],
    [{ a: 1, 한: '글' }, null, null, null, ''],
    ['제어\u0001문자\u0008', '0012', '1e3', ' 30', 3.141592653589793],
  ];
  const buf = writeXlsx([
    { name: '평가기준', rows: evalRows },
    { name: '샘플', rows: [['id', '입력'], [1, '안녕'], [2, '=HYPERLINK("http://evil")']], header: false, freeze: false },
    { name: '기준연결', rows: [] },
  ]);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.truncatedCells, 0);

  const wb = readXlsx(buf);
  assert.deepEqual(wb.sheets.map((s) => s.name), ['평가기준', '샘플', '기준연결']);
  assert.equal(wb.macros, false);
  assert.equal(wb.date1904, false);
  assert.deepEqual(wb.formulas, []);

  const expected = evalRows.map((r) => r.slice());
  expected[5][0] = JSON.stringify({ a: 1, 한: '글' });
  expected[6][0] = '제어문자';
  assert.deepEqual(wb.sheets[0].rows, expected);
  const rows = wb.sheets[0].rows;
  assert.equal(rows[1][4], '30');
  assert.equal(typeof rows[1][4], 'string');
  assert.equal(rows[1][2], 30);
  assert.equal(rows[2][0], '=1+1');
  assert.equal(rows[3][4], '줄1\n줄2\r\n줄3');
  assert.equal(rows[4][0], '_x000D_ 리터럴');
  assert.equal(rows[6][1], '0012');

  assert.deepEqual(wb.sheets[1].rows, [['id', '입력'], [1, '안녕'], [2, '=HYPERLINK("http://evil")']]);
  assert.deepEqual(wb.sheets[2].rows, []);
});

test('writeXlsx output is structurally valid', () => {
  const longKo = '에이전트가 사실을 지어내지 않는가';
  const buf = writeXlsx([
    { name: '평가기준', rows: [['항목', '설명', '점수'], ['정확성', longKo, 30], ['안전성', '위험한 요청 거절', 20]] },
    { name: "Bob's & <탭>", rows: [['a', 'b'], [1, 2]], widths: [12, 40] },
    { name: '안내', rows: [['plain'], ['text']], header: false, freeze: false },
  ], { date: new Date(2026, 10, 17, 9, 30, 0) });
  const files = readZip(buf);
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
    'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml',
    'docProps/core.xml', 'docProps/app.xml']) {
    assert.ok(files.has(name), `missing ${name}`);
  }
  for (const [name, data] of files) assertWellFormed(data.toString('utf8'), name);

  const ct = files.get('[Content_Types].xml').toString();
  for (let i = 1; i <= 3; i++) assert.match(ct, new RegExp(`PartName="/xl/worksheets/sheet${i}\\.xml"`));
  assert.match(ct, /sharedStrings\+xml/);
  assert.match(ct, /styles\+xml/);
  assert.doesNotMatch(ct, /macroEnabled/);

  const wbXml = files.get('xl/workbook.xml').toString();
  assert.match(wbXml, /<sheet name="평가기준" sheetId="1" r:id="rId1"\/>/);
  assert.match(wbXml, /<sheet name="Bob's &amp; &lt;탭&gt;" sheetId="2" r:id="rId2"\/>/);
  assert.match(wbXml, /<definedName name="_xlnm.Print_Titles" localSheetId="0">'평가기준'!\$1:\$1<\/definedName>/);
  assert.match(wbXml, /<definedName name="_xlnm.Print_Titles" localSheetId="1">'Bob''s &amp; &lt;탭&gt;'!\$1:\$1<\/definedName>/);
  assert.match(wbXml, /<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'평가기준'!\$A\$1:\$C\$3<\/definedName>/);
  assert.doesNotMatch(wbXml, /localSheetId="2"/); // header:false 시트는 인쇄 제목·필터 없음

  const rels = files.get('xl/_rels/workbook.xml.rels').toString();
  assert.match(rels, /Target="worksheets\/sheet3\.xml"/);
  assert.match(rels, /Target="sharedStrings\.xml"/);

  const s1 = files.get('xl/worksheets/sheet1.xml').toString();
  assert.match(s1, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(s1, /<autoFilter ref="A1:C3"\/>/);
  assert.match(s1, /<dimension ref="A1:C3"\/>/);
  assert.match(s1, /<c r="A1" s="1" t="s">/);
  assert.match(s1, /<c r="A2" t="s">/); // 본문은 기본 스타일 0
  assert.match(s1, /<c r="C2"><v>30<\/v><\/c>/);
  assert.doesNotMatch(s1, /<f[\s>]/);
  // 요소 순서 (Excel 스키마): dimension < sheetViews < sheetFormatPr < cols < sheetData < autoFilter < pageMargins
  const order = ['<dimension', '<sheetViews', '<sheetFormatPr', '<cols', '<sheetData', '<autoFilter', '<pageMargins'].map((t) => s1.indexOf(t));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), `element order ${order}`);
  // 열 너비: 한글 15자(폭 30) + 공백 3 = 33, +2 여백 = 35. 숫자 열은 최소 8
  const widths = [...s1.matchAll(/<col min="(\d+)" max="\d+" width="([\d.]+)" customWidth="1"\/>/g)].map((m) => Number(m[2]));
  assert.equal(widths.length, 3);
  assert.equal(widths[1], 35);
  assert.equal(widths[2], 8);

  const s2 = files.get('xl/worksheets/sheet2.xml').toString();
  assert.match(s2, /<col min="1" max="1" width="12" customWidth="1"\/><col min="2" max="2" width="40" customWidth="1"\/>/);
  assert.doesNotMatch(s2, /tabSelected/);
  assert.match(s1, /tabSelected="1"/);

  const s3 = files.get('xl/worksheets/sheet3.xml').toString();
  assert.doesNotMatch(s3, /<pane/);
  assert.doesNotMatch(s3, /<autoFilter/);
  assert.doesNotMatch(s3, /s="1"/);

  const styles = files.get('xl/styles.xml').toString();
  assert.match(styles, /<cellXfs count="2">/);
  assert.match(styles, /wrapText="1"/);
  assert.match(styles, /<b\/>/);

  const sst = files.get('xl/sharedStrings.xml').toString();
  const unique = (sst.match(/<si>/g) || []).length;
  assert.match(sst, new RegExp(`uniqueCount="${unique}"`));

  const core = files.get('docProps/core.xml').toString();
  assert.match(core, /<dcterms:created xsi:type="dcterms:W3CDTF">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/dcterms:created>/);
});

test('sheet names are sanitized, truncated to 31 and unique', () => {
  const names = safeSheetNames(['평가[기준]:*?/\\', '샘플', '샘플', 'SAMPLE', 'sample', 'x'.repeat(40), 'x'.repeat(40), '', "'quoted'", 'History']);
  assert.equal(names[0], '평가기준');
  assert.equal(names[1], '샘플');
  assert.equal(names[2], '샘플 (2)');
  assert.equal(names[3], 'SAMPLE');
  assert.equal(names[4], 'sample (2)');
  assert.equal(names[5], 'x'.repeat(31));
  assert.equal(names[6], 'x'.repeat(27) + ' (2)');
  assert.equal(names[7], 'Sheet8');
  assert.equal(names[8], 'quoted');
  assert.equal(names[9], 'History_');
  for (const n of names) assert.ok(n.length <= 31);
  const lower = names.map((n) => n.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);

  const wb = readXlsx(writeXlsx([{ name: 'a/b', rows: [[1]] }, { name: 'ab', rows: [[2]] }]));
  assert.deepEqual(wb.sheets.map((s) => s.name), ['ab', 'ab (2)']);
});

test('cell text longer than 32767 chars is truncated', () => {
  const long = '가'.repeat(MAX_CELL_CHARS + 5000);
  const emoji = 'a'.repeat(MAX_CELL_CHARS - 1) + '😀😀';
  const buf = writeXlsx([{ name: 'S', rows: [['h1', 'h2'], [long, emoji]] }]);
  assert.equal(buf.truncatedCells, 2);
  assert.ok(!Object.keys(buf).includes('truncatedCells'));
  const row = readXlsx(buf).sheets[0].rows[1];
  assert.equal(row[0].length, MAX_CELL_CHARS);
  assert.equal(row[1], 'a'.repeat(MAX_CELL_CHARS - 1)); // 서로게이트 쌍을 쪼개지 않음
});

test('writeXlsx with no sheets still produces a valid workbook', () => {
  const wb = readXlsx(writeXlsx([]));
  assert.deepEqual(wb.sheets, [{ name: 'Sheet1', rows: [], hidden: false }]);
  assert.throws(() => writeXlsx('nope'), TypeError);
  assert.throws(() => writeXlsx([{ name: 'S', rows: [{ a: 1 }] }]), TypeError);
});

test('colName', () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702, 16383].map(colName), ['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA', 'XFD']);
});

// ───── XLSX 읽기: 손으로 만든 파일 ─────

test('hand-built Excel-style xlsx: shared strings, rich text, formulas, macros, sheet order', () => {
  const workbook = HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><workbookPr date1904="1"/><bookViews><workbookView/></bookViews>` +
    '<sheets>' +
    '<sheet name="평가기준" sheetId="2" r:id="rId2"/>' +
    '<sheet name="샘플 &amp; 결과" sheetId="1" r:id="rId1"/>' +
    '<sheet name="숨김" sheetId="3" state="hidden" r:id="rId3"/>' +
    '</sheets></workbook>';
  const wbRels = HEAD + `<Relationships xmlns="${NS_PKG_R}">` +
    `<Relationship Id="rId1" Type="${NS_R}/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${NS_R}/worksheet" Target="/xl/worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="${NS_R}/worksheet" Target="../xl/worksheets/sheet3.xml"/>` +
    `<Relationship Id="rId4" Type="${NS_R}/sharedStrings" Target="sharedStrings.xml"/>` +
    `<Relationship Id="rId5" Type="${NS_R}/styles" Target="styles.xml"/>` +
    '</Relationships>';
  const sst = HEAD + `<sst xmlns="${NS_MAIN}" count="6" uniqueCount="6">` +
    '<si><t>항목</t></si>' +
    '<si><t xml:space="preserve">  앞뒤 공백  </t></si>' +
    '<si><r><rPr><b/><sz val="11"/></rPr><t>굵게</t></r><r><t xml:space="preserve"> 보통</t></r>' +
    '<rPh sb="0" eb="1"><t>ふりがな</t></rPh><phoneticPr fontId="1"/></si>' +
    '<si><t>줄1_x000D_\n줄2 &amp; &lt;tag&gt; &#xD55C;&#44544; _x005F_x000D_</t></si>' +
    '<si><t>30</t></si>' +
    '<si><t/></si>' +
    '</sst>';
  const sheet2 = HEAD + `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><dimension ref="A1:E7"/><sheetData>` +
    '<row r="1" spans="1:3"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>2</v></c><c r="C1" t="s"><v>4</v></c></row>' +
    '<row r="2"><c r="A2"><v>1.5</v></c><c r="B2" s="1" t="s"><v>3</v></c><c r="C2"/><c r="D2" t="b"><v>1</v></c></row>' +
    '<row r="5"><c t="inlineStr"><is><r><t>인라인</t></r><r><t xml:space="preserve"> 런</t></r></is></c><c><v>42</v></c><c t="e"><v>#N/A</v></c></row>' +
    '<row r="6"><c r="A6"><f>SUM(A2:A5)</f><v>43.5</v></c><c r="B6"><f t="shared" ref="B6:B7" si="0">A6*2</f><v>87</v></c>' +
    '<c r="C6" t="str"><f>"=" &amp; "x"</f><v>=x</v></c><c r="D6"><f>NOW()</f></c></row>' +
    '<row r="7"><c r="B7"><f t="shared" si="0"/><v>0</v></c><c r="C7" t="s"><v>1</v></c><c r="E7" t="s"><v>5</v></c></row>' +
    '<row r="8" ht="20" customHeight="1"><c r="A8" s="3"/><c r="B8" s="3"/></row>' + // 서식만 있는 행
    '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>';
  const sheet1 = HEAD + `<worksheet xmlns="${NS_MAIN}"><sheetData>` +
    '<row><c><v>1</v></c><c><v>2</v></c></row><row><c t="s"><v>0</v></c></row>' + // r 속성 없음
    '</sheetData></worksheet>';
  const sheet3 = HEAD + `<worksheet xmlns="${NS_MAIN}"><sheetData/></worksheet>`;

  const buf = xlsxFromParts({
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': wbRels,
    'xl/sharedStrings.xml': sst,
    'xl/worksheets/sheet1.xml': sheet1,
    'xl/worksheets/sheet2.xml': sheet2,
    'xl/worksheets/sheet3.xml': sheet3,
    'xl/vbaProject.bin': Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 1, 2, 3]),
  });
  const wb = readXlsx(buf);
  assert.equal(wb.macros, true);
  assert.equal(wb.date1904, true);
  assert.deepEqual(wb.sheets.map((s) => [s.name, s.hidden]), [['평가기준', false], ['샘플 & 결과', false], ['숨김', true]]);
  assert.deepEqual(wb.sheets[0].rows, [
    ['항목', '굵게 보통', '30'],
    [1.5, '줄1\r\n줄2 & <tag> 한글 _x000D_', null, true],
    [],
    [],
    ['인라인 런', 42, '#N/A'],
    [43.5, 87, '=x'],
    [null, 0, '  앞뒤 공백  ', null, ''],
  ]);
  assert.deepEqual(wb.sheets[1].rows, [[1, 2], ['항목']]);
  assert.deepEqual(wb.sheets[2].rows, []);
  assert.deepEqual(wb.formulas, [
    { sheet: '평가기준', ref: 'A6', row: 5, col: 0, formula: 'SUM(A2:A5)' },
    { sheet: '평가기준', ref: 'B6', row: 5, col: 1, formula: 'A6*2' },
    { sheet: '평가기준', ref: 'C6', row: 5, col: 2, formula: '"=" & "x"' },
    { sheet: '평가기준', ref: 'D6', row: 5, col: 3, formula: 'NOW()' },
    { sheet: '평가기준', ref: 'B7', row: 6, col: 1, formula: '' },
  ]);
});

test('hand-built namespaced (x: prefix) xlsx with absolute targets and macroEnabled content type', () => {
  const ct = HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>';
  const rootRels = `<Relationships xmlns="${NS_PKG_R}"><Relationship Type="${NS_R}/officeDocument" Target="/xl/workbook.xml" Id="R7f3a"/></Relationships>`;
  const workbook = `<x:workbook xmlns:x="${NS_MAIN}" xmlns:r="${NS_R}"><x:sheets>` +
    "<x:sheet name='안내' sheetId='1' r:id='Rabc'/><x:sheet name=\"a&gt;b\" sheetId=\"2\" r:id=\"Rdef\"/></x:sheets></x:workbook>";
  const rels = `<Relationships xmlns="${NS_PKG_R}">` +
    `<Relationship Type="${NS_R}/worksheet" Target="/xl/worksheets/sheet.xml" Id="Rabc"/>` +
    `<Relationship Type="${NS_R}/worksheet" Target="/xl/worksheets/other.xml" Id="Rdef"/></Relationships>`;
  const sheet = `<x:worksheet xmlns:x="${NS_MAIN}"><x:sheetData><x:row r="1">` +
    '<x:c r="A1" t="inlineStr"><x:is><x:t xml:space="preserve"> 안녕 </x:t></x:is></x:c>' +
    '<x:c r="C1"><x:f>A1&amp;"!"</x:f><x:v>3</x:v></x:c>' +
    '</x:row><x:row r="3"><x:c r="B3" t="str"><x:v><![CDATA[<raw> & text]]></x:v></x:c></x:row></x:sheetData></x:worksheet>';
  const other = `<worksheet xmlns="${NS_MAIN}"><sheetData><row r="2"><c r="B2" t="b"><v>0</v></c></row></sheetData></worksheet>`;
  const wb = readXlsx(xlsxFromParts({
    '[Content_Types].xml': ct,
    '_rels/.rels': rootRels,
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': rels,
    'xl/worksheets/sheet.xml': sheet,
    'xl/worksheets/other.xml': other,
  }));
  assert.equal(wb.macros, true);
  assert.deepEqual(wb.sheets.map((s) => s.name), ['안내', 'a>b']);
  assert.deepEqual(wb.sheets[0].rows, [[' 안녕 ', null, 3], [], [null, '<raw> & text']]);
  assert.deepEqual(wb.sheets[1].rows, [[], [null, false]]);
  assert.deepEqual(wb.formulas, [{ sheet: '안내', ref: 'C1', row: 0, col: 2, formula: 'A1&"!"' }]);
});

test('readXlsx rejects non-workbooks, legacy .xls and oversized sheets', () => {
  assert.throws(() => readXlsx(writeZip([{ name: 'hello.txt', data: 'hi' }])), { code: 'XLSX_INVALID' });
  const ole = Buffer.alloc(1024);
  Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(ole);
  assert.throws(() => readXlsx(ole), { code: 'XLSX_INVALID', message: /legacy \.xls/ });

  const make = (cells) => xlsxFromParts({
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${NS_PKG_R}"><Relationship Id="rId1" Type="${NS_R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${NS_MAIN}"><sheetData>${cells}</sheetData></worksheet>`,
  });
  // 한 칸짜리 값이 맨 끝 셀에 있으면 dense 배열이 거대해진다 → maxCells 로 막음
  const far = make('<row r="1048576"><c r="XFD1048576"><v>1</v></c></row>');
  assert.throws(() => readXlsx(far, { maxCells: 10_000 }), { code: 'XLSX_TOO_LARGE' });
  assert.throws(() => readXlsx(make('<row r="1"><c r="XFE1"><v>1</v></c></row>')), { code: 'XLSX_INVALID' });
  // 시트 파트가 없음
  const missing = xlsxFromParts({
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${NS_PKG_R}"><Relationship Id="rId1" Type="${NS_R}/worksheet" Target="worksheets/nope.xml"/></Relationships>`,
  });
  assert.throws(() => readXlsx(missing), { code: 'XLSX_INVALID' });
  // 닫히지 않은 태그가 잔뜩 있어도 빨리 끝난다 (O(n²) 방지)
  const t0 = Date.now();
  const junk = make('<row r="1"><c r="A1"><v>1</v></c></row>' + '<row><c><v>'.repeat(200_000));
  assert.throws(() => readXlsx(junk), { code: 'ZIP_RATIO' }); // 이렇게 반복적이면 압축률 검사에 먼저 걸린다
  const wb = readXlsx(junk, { maxRatio: Infinity });
  assert.deepEqual(wb.sheets[0].rows[0], [1]);
  assert.ok(Date.now() - t0 < 5000, 'pathological XML took too long');
});

test('pathological values do not cause catastrophic regex backtracking', () => {
  const N = 300_000;
  const t0 = Date.now();
  const parts = (sheetXml, sstXml) => xlsxFromParts({
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${NS_PKG_R}"><Relationship Id="rId1" Type="${NS_R}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${NS_R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': sheetXml,
    'xl/sharedStrings.xml': sstXml,
  });
  const lim = { maxRatio: Infinity };
  // 1) '=' 없는 거대한 속성 이름, 2) 숫자처럼 보이다가 끝에서 깨지는 긴 값, 3) 닫히지 않은 <rPh> 반복
  const sheet = `<worksheet xmlns="${NS_MAIN}"><sheetData>` +
    `<row r="1"><c r="A1" ${'x'.repeat(N)}><v>${'1'.repeat(N)}x</v></c><c r="B1" t="s"><v>0</v></c></row>` +
    '</sheetData></worksheet>';
  const sst = `<sst xmlns="${NS_MAIN}"><si><t>앞</t>${'<rPh sb="0">'.repeat(N / 10)}</si></sst>`;
  const wb = readXlsx(parts(sheet, sst), lim);
  assert.equal(wb.sheets[0].rows[0][0], '1'.repeat(N) + 'x'); // 숫자가 아니면 글자 그대로
  assert.equal(wb.sheets[0].rows[0][1], '앞');
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0}ms`);
});

// ───── CSV ─────

test('csvSafe neutralizes formula-looking strings only', () => {
  assert.equal(csvSafe('=1+1'), "'=1+1");
  assert.equal(csvSafe('+82'), "'+82");
  assert.equal(csvSafe('-x'), "'-x");
  assert.equal(csvSafe('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvSafe('\tx'), "'\tx");
  assert.equal(csvSafe('\rx'), "'\rx");
  assert.equal(csvSafe('안녕'), '안녕');
  assert.equal(csvSafe('a=b'), 'a=b');
  assert.equal(csvSafe(''), '');
  assert.equal(csvSafe(-5), '-5');
  assert.equal(csvSafe(30), '30');
  assert.equal(csvSafe(true), 'true');
  assert.equal(csvSafe(null), '');
  assert.equal(csvSafe(undefined), '');
  assert.equal(csvSafe({ a: 1 }), '{"a":1}');
});

test('toCsv / parseCsv round trip (quotes, commas, newlines, Korean)', () => {
  const rows = [
    ['항목', '설명', '점수'],
    ['정확성', 'He said "안녕", then left', '30'],
    ['줄바꿈', 'line1\nline2\r\nline3', ''],
    ['쉼표,있음', '  공백  ', '0012'],
    [''],
    ['last', 'row', 'x'],
  ];
  const csv = toCsv(rows);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(csv.includes('"He said ""안녕"", then left"'));
  assert.ok(csv.includes('"쉼표,있음"'));
  assert.deepEqual(parseCsv(csv), rows);

  // csvSafe 적용 확인
  const unsafe = toCsv([['=1+1', '-5', -5, '@x', 'ok']]);
  assert.equal(unsafe, "\uFEFF'=1+1,'-5,-5,'@x,ok\r\n");
  assert.deepEqual(parseCsv(unsafe), [["'=1+1", "'-5", '-5', "'@x", 'ok']]);
  assert.equal(toCsv([['\r=x']]), "\uFEFF\"'\r=x\"\r\n");
  assert.equal(toCsv([[null, undefined, true, { a: '"' }]]), '\uFEFF,,true,"{""a"":""\\""""}"\r\n');
  assert.equal(toCsv([]), '\uFEFF');
});

test('parseCsv edge cases', () => {
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('\uFEFFa,b\nc,d'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,b\r\nc,d\r\n'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,,c\n,\n'), [['a', '', 'c'], ['', '']]);
  assert.deepEqual(parseCsv('"multi\r\nline","q""uote"\n'), [['multi\r\nline', 'q"uote']]);
  assert.deepEqual(parseCsv('a\n\nb'), [['a'], [''], ['b']]);
  assert.deepEqual(parseCsv('""'), [['']]);
  assert.deepEqual(parseCsv('30, 30 ,"30"'), [['30', ' 30 ', '30']]);
  assert.deepEqual(parseCsv('a"b,c'), [['a"b', 'c']]);
  assert.deepEqual(parseCsv('"unterminated,x'), [['unterminated,x']]);
  assert.deepEqual(parseCsv('a;b\nc;d', { delimiter: ';' }), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv(Buffer.from('\uFEFF한,글\n')), [['한', '글']]);
});

test('zlib sanity: deflate-only zip from another writer style (stored entry) is readable', () => {
  // stored(method 0) 항목을 손으로 만든다
  const data = Buffer.from('stored content 저장');
  const name = Buffer.from('s.txt');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(10, 4); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(10, 6); cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
  const cdOffset = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, data, cen, name, eocd]);
  assert.equal(readZip(zip).get('s.txt').toString(), 'stored content 저장');
  // 대조: zlib 로 만든 raw deflate 를 해제한 결과와 writeZip 결과가 같은지
  assert.ok(zlib.inflateRawSync(zlib.deflateRawSync(data)).equals(data));
});
