'use strict';
/**
 * evaluate/xlsx.js — 외부 의존성 없는 ZIP · XLSX · CSV 입출력 (Node 내장 zlib/buffer만 사용)
 *
 *   readZip(buf, limits?)     → Map<name, Buffer>
 *   writeZip(entries, opts?)  → Buffer
 *   readXlsx(buf, limits?)    → { sheets: [{ name, rows, hidden }], formulas, macros, date1904 }
 *   writeXlsx(sheets, opts?)  → Buffer   (buf.truncatedCells: 32767자 초과로 잘린 셀 수, 열거되지 않는 속성)
 *   csvSafe(value) / toCsv(rows) / parseCsv(text)
 *
 * 업로드 파일은 신뢰하지 않는다. readZip 은 항목 수, 총 해제 크기, 압축률을 선언값과 실제 해제 바이트
 * 양쪽으로 검사하고, inflate 는 maxOutputLength 로 상한을 걸어 헤더가 거짓이어도 메모리가 폭주하지 않는다.
 *
 * 던지는 Error 에는 `code` 가 있다:
 *   ZIP_INVALID           깨졌거나 잘린 zip, CRC/크기 불일치, 위험한 경로(.. / 절대경로), 중복 이름
 *   ZIP_TOO_MANY_ENTRIES  항목 수 > maxEntries
 *   ZIP_TOO_LARGE         총 해제 크기 > maxTotalUncompressed
 *   ZIP_RATIO             1MB 초과 항목의 압축률 > maxRatio (zip bomb)
 *   ZIP_UNSUPPORTED       암호화, ZIP64, 분할 zip, deflate/stored 외 압축 방식
 *   XLSX_INVALID          workbook 없음, 구형 .xls / 암호 걸린 통합문서(OLE), .xlsb, 시트 파트 누락, 범위 밖 셀 주소
 *   XLSX_TOO_LARGE        시트 데이터가 maxCells 초과 (읽기) / Excel 행·열 한도 초과 (쓰기)
 */

const zlib = require('zlib');
const { constants: bufferConstants } = require('buffer');

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// ───────────────────────────── CRC32 (직접 구현한 표 방식) ─────────────────────────────

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c;
}

/** CRC-32 (IEEE 802.3). `prev` 로 이어서 계산할 수 있다. */
function crc32(data, prev = 0) {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  let c = ~prev;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return ~c >>> 0;
}

// ───────────────────────────── ZIP ─────────────────────────────

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const RATIO_MIN_BYTES = 1024 * 1024; // 해제 크기가 이보다 큰 항목만 압축률 검사
const ZIP_DEFAULT_LIMITS = Object.freeze({ maxEntries: 2000, maxTotalUncompressed: 300_000_000, maxRatio: 200 });

/** `..` 세그먼트, 절대경로(/x, C:\x), NUL 이 들어간 이름은 위험하다. */
function isUnsafeEntryName(name) {
  if (typeof name !== 'string' || name === '' || name.includes('\0')) return true;
  const n = name.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n)) return true;
  return n.split('/').some((seg) => seg === '..');
}

function toBuffer(buf) {
  if (Buffer.isBuffer(buf)) return buf;
  if (buf instanceof Uint8Array) return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf instanceof ArrayBuffer) return Buffer.from(buf);
  return null;
}

/** End Of Central Directory 위치. 뒤에서부터 찾고, 주석 길이가 파일 안에 들어맞는 첫 후보를 쓴다. */
function findEocd(buf) {
  if (buf.length < 22) throw codedError('ZIP_INVALID', 'not a zip file (too short)');
  const min = Math.max(0, buf.length - 22 - 0xFFFF);
  for (let p = buf.length - 22; p >= min; p--) {
    if (buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x05 && buf[p + 3] === 0x06) {
      if (p + 22 + buf.readUInt16LE(p + 20) <= buf.length) return p;
    }
  }
  throw codedError('ZIP_INVALID', 'not a zip file or truncated (end of central directory not found)');
}

/**
 * zip 을 읽어 Map<이름, Buffer> 로 돌려준다 (즉시 해제). 디렉터리 항목은 Map 에 넣지 않는다.
 * @param {Buffer|Uint8Array} buf
 * @param {{maxEntries?: number, maxTotalUncompressed?: number, maxRatio?: number}} [limits]
 * @returns {Map<string, Buffer>}
 */
function readZip(buf, limits = {}) {
  const lim = limits || {};
  const maxEntries = lim.maxEntries ?? ZIP_DEFAULT_LIMITS.maxEntries;
  const maxTotal = lim.maxTotalUncompressed ?? ZIP_DEFAULT_LIMITS.maxTotalUncompressed;
  const maxRatio = lim.maxRatio ?? ZIP_DEFAULT_LIMITS.maxRatio;
  buf = toBuffer(buf);
  if (!buf) throw codedError('ZIP_INVALID', 'input is not a Buffer');

  // 1) EOCD
  const e = findEocd(buf);
  const disk = buf.readUInt16LE(e + 4);
  const cdDisk = buf.readUInt16LE(e + 6);
  const diskEntries = buf.readUInt16LE(e + 8);
  const total = buf.readUInt16LE(e + 10);
  const cdSize = buf.readUInt32LE(e + 12);
  const cdOffset = buf.readUInt32LE(e + 16);
  if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF ||
      (e >= 20 && buf.readUInt32LE(e - 20) === SIG_ZIP64_LOCATOR)) {
    throw codedError('ZIP_UNSUPPORTED', 'ZIP64 archives are not supported');
  }
  if (disk !== 0 || cdDisk !== 0 || diskEntries !== total) {
    throw codedError('ZIP_UNSUPPORTED', 'multi-volume (split) zip archives are not supported');
  }
  if (total > maxEntries) {
    throw codedError('ZIP_TOO_MANY_ENTRIES', `zip has ${total} entries (limit ${maxEntries})`);
  }
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > e) throw codedError('ZIP_INVALID', 'central directory out of range (truncated file?)');

  // 2) central directory — 선언값으로 먼저 전부 검사 (해제 전에 싸게 거절)
  const entries = [];
  const seen = new Set();
  let declaredTotal = 0;
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cdEnd || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw codedError('ZIP_INVALID', 'corrupt central directory');
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const nameEnd = p + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) throw codedError('ZIP_INVALID', 'corrupt central directory entry');
    const name = buf.toString('utf8', p + 46, nameEnd);
    p = nameEnd + extraLen + commentLen;

    if (isUnsafeEntryName(name)) throw codedError('ZIP_INVALID', `unsafe entry name: ${JSON.stringify(name)}`);
    if (seen.has(name)) throw codedError('ZIP_INVALID', `duplicate entry name: ${JSON.stringify(name)}`);
    seen.add(name);
    if (flags & 0x0041 || method === 99) throw codedError('ZIP_UNSUPPORTED', `encrypted zip entries are not supported (${name})`);
    if (compSize === 0xFFFFFFFF || size === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
      throw codedError('ZIP_UNSUPPORTED', 'ZIP64 archives are not supported');
    }
    if (method !== 0 && method !== 8) {
      throw codedError('ZIP_UNSUPPORTED', `unsupported compression method ${method} (${name})`);
    }
    if (method === 0 && compSize !== size) throw codedError('ZIP_INVALID', `stored entry size mismatch (${name})`);
    if (size > RATIO_MIN_BYTES && size > compSize * maxRatio) {
      throw codedError('ZIP_RATIO', `suspicious compression ratio for ${name} (${size} bytes from ${compSize})`);
    }
    declaredTotal += size;
    if (declaredTotal > maxTotal) {
      throw codedError('ZIP_TOO_LARGE', `zip expands to more than ${maxTotal} bytes`);
    }
    entries.push({ name, method, crc, compSize, size, localOffset });
  }

  // 3) 실제 해제 — 실제 바이트 수로 다시 검사
  const out = new Map();
  let actualTotal = 0;
  for (const en of entries) {
    if (en.name.endsWith('/')) continue; // 디렉터리
    const lo = en.localOffset;
    if (lo + 30 > cdOffset || buf.readUInt32LE(lo) !== SIG_LOCAL) {
      throw codedError('ZIP_INVALID', `corrupt local header (${en.name})`);
    }
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    const end = start + en.compSize;
    if (end > cdOffset) throw codedError('ZIP_INVALID', `entry data out of range (${en.name}; truncated file?)`);
    const raw = buf.subarray(start, end);

    let data;
    if (en.method === 0) {
      data = Buffer.from(raw); // 입력 버퍼와 메모리를 공유하지 않게 복사
    } else {
      // 정책상 허용되는 최대 해제 크기. 헤더가 거짓말해도 이 이상은 만들지 않는다.
      const ratioCap = Math.max(RATIO_MIN_BYTES, en.compSize * maxRatio);
      const budgetCap = maxTotal - actualTotal;
      const cap = Math.min(ratioCap, budgetCap, bufferConstants.MAX_LENGTH - 1);
      const overflow = () => (ratioCap <= budgetCap
        ? codedError('ZIP_RATIO', `suspicious compression ratio for ${en.name}`)
        : codedError('ZIP_TOO_LARGE', `zip expands to more than ${maxTotal} bytes`));
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, cap + 1) });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) throw overflow();
        throw codedError('ZIP_INVALID', `corrupt compressed data (${en.name}): ${err && err.message}`);
      }
      if (data.length > cap) throw overflow();
    }
    if (data.length !== en.size) throw codedError('ZIP_INVALID', `size mismatch (${en.name})`);
    if (crc32(data) !== en.crc) throw codedError('ZIP_INVALID', `CRC mismatch (${en.name})`);
    actualTotal += data.length;
    if (actualTotal > maxTotal) throw codedError('ZIP_TOO_LARGE', `zip expands to more than ${maxTotal} bytes`);
    out.set(en.name, data);
  }
  return out;
}

/** JS Date → DOS 날짜/시간 (로컬 시각, 2초 단위). */
function dosDateTime(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime()) || d.getFullYear() < 1980) d = new Date(1980, 0, 1);
  if (d.getFullYear() > 2107) d = new Date(2107, 11, 31, 23, 59, 58);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * zip 을 만든다 (모든 항목 deflate).
 * @param {Array<{name: string, data: Buffer|Uint8Array|string}>} entries
 * @param {{date?: Date}} [opts]  항목 시각 (기본: 지금)
 * @returns {Buffer}
 */
function writeZip(entries, opts = {}) {
  if (!Array.isArray(entries)) throw new TypeError('writeZip: entries must be an array');
  if (entries.length > 0xFFFE) throw new RangeError('writeZip: too many entries (ZIP64 not supported)');
  const { time, date } = dosDateTime((opts && opts.date) || new Date());
  const chunks = [];
  const central = [];
  const seen = new Set();
  let offset = 0;
  for (const entry of entries) {
    const name = entry && entry.name;
    if (isUnsafeEntryName(name)) throw new TypeError(`writeZip: unsafe entry name ${JSON.stringify(name)}`);
    if (seen.has(name)) throw new TypeError(`writeZip: duplicate entry name ${JSON.stringify(name)}`);
    seen.add(name);
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : toBuffer(entry.data);
    if (!data) throw new TypeError(`writeZip: data for ${name} must be a Buffer or string`);
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const flags = /[^\x00-\x7f]/.test(name) ? 0x0800 : 0; // bit 11: UTF-8 이름

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed 2.0
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(SIG_CENTRAL, 0);
    cen.writeUInt16LE(20, 4); // version made by (MS-DOS, 2.0)
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    // extra(30) comment(32) disk(34) internal(36) external(38) = 0
    cen.writeUInt32LE(offset, 42);

    chunks.push(local, nameBuf, comp);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
    if (offset > 0xFFFFFFFE || data.length > 0xFFFFFFFE) throw new RangeError('writeZip: archive too large (ZIP64 not supported)');
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  chunks.push(cd, eocd);
  return Buffer.concat(chunks);
}

// ───────────────────────────── 작은 XML 스캐너 ─────────────────────────────
// 정식 XML 파서가 아니라 OOXML 에 필요한 만큼만: 접두사(x:c → c) 무시, 속성 값은 따옴표 안의 '>' 허용.
// 열린 태그 뒤 닫는 태그를 못 찾으면 스캔을 끝낸다 (악성 입력에서 O(n²) 되는 것을 막음).

const PREFIX = '(?:[A-Za-z_][\\w.-]*:)?';
const ATTRS = `((?:[^<>"'/]|/(?!>)|"[^"<]*"|'[^'<]*')*)`;
const TAG_RE_CACHE = new Map();

function tagRe(name) {
  let re = TAG_RE_CACHE.get(name);
  if (!re) {
    re = {
      open: new RegExp(`<${PREFIX}${name}(?=[\\s/>])${ATTRS}(/?)>`, 'g'),
      close: new RegExp(`</${PREFIX}${name}\\s*>`, 'g'),
    };
    TAG_RE_CACHE.set(name, re);
  }
  return re;
}

/** xml 안의 <name …>…</name> / <name …/> 마다 cb(attrText, innerOrNull). cb 가 false 를 돌려주면 중단. */
function eachElement(xml, name, cb) {
  const { open, close } = tagRe(name);
  let pos = 0;
  while (pos < xml.length) {
    open.lastIndex = pos;
    const m = open.exec(xml);
    if (!m) return;
    const afterOpen = m.index + m[0].length;
    if (m[2] === '/') {
      pos = afterOpen;
      if (cb(m[1], null) === false) return;
      continue;
    }
    close.lastIndex = afterOpen;
    const c = close.exec(xml);
    if (!c) { cb(m[1], xml.slice(afterOpen)); return; } // 닫히지 않음: 나머지를 내용으로 보고 끝
    pos = c.index + c[0].length;
    if (cb(m[1], xml.slice(afterOpen, c.index)) === false) return;
  }
}

/** 첫 번째 <name> 요소: { attrs, inner } (inner 는 self-closing 이면 null) 또는 null */
function firstElement(xml, name) {
  let found = null;
  eachElement(xml, name, (attrs, inner) => { found = { attrs, inner }; return false; });
  return found;
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ENTITY_RE = /&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|(amp|lt|gt|quot|apos));/g;
const XESC_RE = /_x([0-9A-Fa-f]{4})_/g;

function decodeEntities(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(ENTITY_RE, (m, hex, dec, named) => {
    if (named) return NAMED_ENTITIES[named];
    const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    if (cp > 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF)) return String.fromCodePoint(cp);
    return m;
  });
}

// XML 파서는 문자 그대로의 CR/CRLF 를 LF 로 정규화한다 (&#13; 나 _x000D_ 로 적힌 CR 은 남는다).
const normalizeNewlines = (s) => (s.indexOf('\r') === -1 ? s : s.replace(/\r\n?/g, '\n'));

/** 요소의 텍스트 내용 → 문자열: CDATA, XML 엔티티, OOXML _xHHHH_ 이스케이프(_x000D_, _x005F_ …) 처리. */
function decodeText(raw) {
  let s;
  if (raw.indexOf('<![CDATA[') === -1) {
    s = decodeEntities(normalizeNewlines(raw));
  } else {
    s = '';
    let pos = 0;
    for (;;) {
      const i = raw.indexOf('<![CDATA[', pos);
      if (i < 0) { s += decodeEntities(normalizeNewlines(raw.slice(pos))); break; }
      s += decodeEntities(normalizeNewlines(raw.slice(pos, i)));
      const j = raw.indexOf(']]>', i + 9);
      if (j < 0) { s += normalizeNewlines(raw.slice(i + 9)); break; }
      s += normalizeNewlines(raw.slice(i + 9, j));
      pos = j + 3;
    }
  }
  // _x005F_ 는 밑줄 자체: 한 번의 replace 로 처리하면 _x005F_x000D_ → 글자 그대로 "_x000D_"
  return s.indexOf('_x') === -1 ? s : s.replace(XESC_RE, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

// sticky(y): 앞에서부터 차례로만 읽고, 형식이 깨지면 멈춘다 (긴 쓰레기 속성에서 역추적 폭발 방지)
const ATTR_RE = /\s*([^\s=<>/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

/** 속성 문자열 → { localName: value } (접두사 제거: r:id → id) */
function parseAttrs(text) {
  const out = Object.create(null);
  if (!text) return out;
  ATTR_RE.lastIndex = 0;
  let m;
  while ((m = ATTR_RE.exec(text))) {
    const key = m[1].slice(m[1].indexOf(':') + 1);
    out[key] = decodeEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

/** XML 파트 바이트 → 문자열 (UTF-8/UTF-16 BOM 처리) */
function xmlText(buf) {
  if (!buf) return '';
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.toString('utf16le', 2);
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const b = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1)));
    return b.swap16().toString('utf16le');
  }
  const s = buf.toString('utf8');
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

// ───────────────────────────── XLSX 읽기 ─────────────────────────────

const MAX_ROWS = 1048576;
const MAX_COLS = 16384;
const MAX_CELL_CHARS = 32767;
const DEFAULT_MAX_CELLS = 5_000_000;
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/; // 모호하지 않게(역추적 O(n))

/** 0 → 'A', 25 → 'Z', 26 → 'AA' */
function colName(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 'B2' / '$B$2' → { row: 1, col: 1 } (0-based), 형식이 아니면 null */
function parseRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: parseInt(m[2], 10) - 1, col: col - 1 };
}

const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const basename = (p) => p.slice(p.lastIndexOf('/') + 1);

/** 관계 Target 해석: 상대경로는 baseDir 기준, '/xl/...' 같은 절대경로는 패키지 루트 기준. */
function resolveTarget(baseDir, target) {
  let t = String(target || '').replace(/\\/g, '/');
  try { t = decodeURIComponent(t); } catch { /* 그대로 */ }
  const parts = t.startsWith('/') ? [] : (baseDir ? baseDir.split('/') : []);
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function parseRels(xml, baseDir) {
  const rels = [];
  eachElement(xml, 'Relationship', (attrText) => {
    const a = parseAttrs(attrText);
    if (!a.Id && !a.Type) return;
    const external = (a.TargetMode || '').toLowerCase() === 'external';
    rels.push({ id: a.Id || '', type: a.Type || '', target: external ? null : resolveTarget(baseDir, a.Target) });
  });
  return rels;
}

/** <name> 요소를 통째로 지운 문자열. 닫히지 않은 요소를 만나면 그 뒤는 버린다 (선형 시간). */
function stripElements(xml, name) {
  const { open, close } = tagRe(name);
  let out = '';
  let pos = 0;
  for (;;) {
    open.lastIndex = pos;
    const m = open.exec(xml);
    if (!m) return out + xml.slice(pos);
    out += xml.slice(pos, m.index);
    const afterOpen = m.index + m[0].length;
    if (m[2] === '/') { pos = afterOpen; continue; }
    close.lastIndex = afterOpen;
    const c = close.exec(xml);
    if (!c) return out;
    pos = c.index + c[0].length;
  }
}

/** <si>/<is> 안의 글자: 모든 <t> 를 이어 붙임 (리치 텍스트 <r><t> 포함, 윗주 <rPh> 제외) */
function richText(inner) {
  if (!inner) return '';
  if (inner.indexOf('rPh') !== -1) inner = stripElements(inner, 'rPh');
  let out = '';
  eachElement(inner, 't', (attrs, text) => { if (text) out += decodeText(text); });
  return out;
}

function parseSharedStrings(xml) {
  const list = [];
  eachElement(xml, 'si', (attrs, inner) => { list.push(richText(inner)); });
  return list;
}

/** 값 하나를 rows[r][c] 에 넣는다. 빈 칸은 null 로 채우고, 만든 칸 수를 budget 에서 뺀다. */
function placeValue(rows, r, c, value, budget) {
  if (r >= rows.length) {
    budget.left -= r + 1 - rows.length;
    if (budget.left < 0) throw codedError('XLSX_TOO_LARGE', `sheet data too large (more than ${budget.max} cells)`);
    while (rows.length <= r) rows.push([]);
  }
  const row = rows[r];
  if (c < row.length) { row[c] = value; return; }
  budget.left -= c + 1 - row.length;
  if (budget.left < 0) throw codedError('XLSX_TOO_LARGE', `sheet data too large (more than ${budget.max} cells)`);
  while (row.length < c) row.push(null);
  row.push(value);
}

function cellValue(t, inner, sst) {
  // 인라인 문자열 (t="inlineStr", 또는 <is> 가 있으면 형식과 무관하게)
  if (t === 'inlineStr' || inner.indexOf('is') !== -1) {
    const is = firstElement(inner, 'is');
    if (is) return richText(is.inner);
  }
  const v = firstElement(inner, 'v');
  if (!v || v.inner === null) return null;
  const raw = v.inner;
  switch (t) {
    case 's': {
      const idx = parseInt(raw.trim(), 10);
      return Number.isInteger(idx) && idx >= 0 && idx < sst.length ? sst[idx] : null;
    }
    case 'b': {
      const s = raw.trim().toLowerCase();
      return s === '1' || s === 'true';
    }
    case 'str': case 'e': case 'd': case 'inlineStr':
      return decodeText(raw);
    default: { // 'n' 또는 없음
      const s = raw.trim();
      if (s === '') return null;
      return NUMBER_RE.test(s) ? Number(s) : decodeText(raw);
    }
  }
}

function parseSheet(xml, sheetName, sst, formulas, budget) {
  const rows = [];
  const start = firstElement(xml, 'sheetData');
  if (!start || !start.inner) return rows;
  let rowIdx = -1;
  eachElement(start.inner, 'row', (rowAttrText, rowInner) => {
    const ra = parseAttrs(rowAttrText);
    const rn = ra.r !== undefined ? parseInt(ra.r, 10) : NaN;
    const hasRowRef = Number.isInteger(rn) && rn >= 1;
    rowIdx = hasRowRef ? rn - 1 : rowIdx + 1;
    if (rowIdx >= MAX_ROWS) throw codedError('XLSX_INVALID', `row ${rowIdx + 1} out of range in sheet ${sheetName}`);
    if (!rowInner) return;
    let colIdx = -1;
    let first = true;
    eachElement(rowInner, 'c', (cellAttrText, cellInner) => {
      const ca = parseAttrs(cellAttrText);
      const ref = ca.r ? parseRef(ca.r) : null;
      if (ref) {
        if (first && !hasRowRef) rowIdx = ref.row; // <row> 에 r 이 없으면 셀 주소의 행을 따른다
        colIdx = ref.col;
      } else {
        colIdx += 1; // r 없는 셀은 순서대로
      }
      first = false;
      if (colIdx >= MAX_COLS || rowIdx >= MAX_ROWS || rowIdx < 0) {
        throw codedError('XLSX_INVALID', `cell ${ca.r || colName(colIdx) + (rowIdx + 1)} out of range in sheet ${sheetName}`);
      }
      if (!cellInner) return; // <c r="C2"/> — 값 없음
      const f = cellInner.indexOf('f') !== -1 ? firstElement(cellInner, 'f') : null;
      if (f) {
        formulas.push({
          sheet: sheetName,
          ref: colName(colIdx) + (rowIdx + 1),
          row: rowIdx,
          col: colIdx,
          formula: f.inner ? decodeText(f.inner) : '', // 공유 수식의 자식(<f t="shared" si="0"/>)은 ''
        });
      }
      const value = cellValue(ca.t || 'n', cellInner, sst);
      if (value !== null) placeValue(rows, rowIdx, colIdx, value, budget);
    });
  });
  return rows;
}

/**
 * .xlsx / .xlsm 을 읽는다. 셀 값은 형식 그대로: 문자열은 trim 도, 숫자 변환도 하지 않는다 ('30' 은 '30').
 * 날짜는 Excel 일련번호 숫자 그대로 (date1904 가 true 면 1904 기준).
 * rows 는 0-based 2차원 배열. 빈 칸은 null, 값이 없는 행은 [] (각 행 길이는 그 행의 마지막 값까지).
 * @param {Buffer} buf
 * @param {{maxEntries?, maxTotalUncompressed?, maxRatio?, maxCells?: number}} [limits]
 *        maxCells: 모든 시트의 행+칸 수 합 상한 (기본 5,000,000) — 넘으면 XLSX_TOO_LARGE
 */
function readXlsx(buf, limits = {}) {
  const lim = limits || {};
  const b = toBuffer(buf);
  if (b && b.length >= 8 && b.readUInt32BE(0) === 0xD0CF11E0 && b.readUInt32BE(4) === 0xA1B11AE1) {
    throw codedError('XLSX_INVALID', 'legacy .xls or password-protected workbook (OLE compound file) is not supported; save as .xlsx without a password');
  }
  const files = readZip(b, lim);

  // 대소문자가 다른 파트 이름도 찾는다
  let lowerIndex = null;
  const get = (name) => {
    if (!name) return null;
    if (files.has(name)) return files.get(name);
    if (!lowerIndex) {
      lowerIndex = new Map();
      for (const k of files.keys()) lowerIndex.set(k.toLowerCase(), k);
    }
    const k = lowerIndex.get(name.toLowerCase());
    return k ? files.get(k) : null;
  };

  // 1) workbook 파트: _rels/.rels 의 officeDocument, 없으면 xl/workbook.xml
  let wbPath = 'xl/workbook.xml';
  const rootRels = get('_rels/.rels');
  if (rootRels) {
    const doc = parseRels(xmlText(rootRels), '').find((r) => /\/officeDocument$/.test(r.type) && r.target);
    if (doc && get(doc.target)) wbPath = doc.target;
  }
  if (/\.bin$/i.test(wbPath)) throw codedError('XLSX_INVALID', 'binary workbooks (.xlsb) are not supported');
  const wbBuf = get(wbPath);
  if (!wbBuf) throw codedError('XLSX_INVALID', 'no workbook found (not an .xlsx file?)');
  const wbXml = xmlText(wbBuf);
  const wbDir = dirname(wbPath);
  const relsBuf = get(`${wbDir ? wbDir + '/' : ''}_rels/${basename(wbPath)}.rels`);
  const rels = new Map();
  if (relsBuf) for (const r of parseRels(xmlText(relsBuf), wbDir)) rels.set(r.id, r);

  // 2) 매크로: vbaProject.bin, macroEnabled 콘텐츠 형식, Excel 4.0 매크로 시트
  let macros = false;
  for (const name of files.keys()) if (/(^|\/)vbaProject\.bin$/i.test(name)) macros = true;
  const ct = get('[Content_Types].xml');
  if (ct && /macroEnabled|macrosheet|vbaProject/i.test(xmlText(ct))) macros = true;
  for (const r of rels.values()) if (/(Macrosheet|vbaProject)$/i.test(r.type)) macros = true;

  // 3) 공유 문자열
  let sstPath = null;
  for (const r of rels.values()) if (/\/sharedStrings$/.test(r.type) && r.target) sstPath = r.target;
  const sstBuf = get(sstPath) || get(`${wbDir ? wbDir + '/' : ''}sharedStrings.xml`);
  const sst = sstBuf ? parseSharedStrings(xmlText(sstBuf)) : [];

  // 4) 시트 (workbook.xml 순서)
  const wbPr = firstElement(wbXml, 'workbookPr');
  const date1904 = !!wbPr && /^(1|true)$/i.test(parseAttrs(wbPr.attrs).date1904 || '');
  const maxCells = lim.maxCells ?? DEFAULT_MAX_CELLS;
  const budget = { left: maxCells, max: maxCells };
  const sheets = [];
  const formulas = [];
  const sheetsEl = firstElement(wbXml, 'sheets');
  const sheetEntries = [];
  if (sheetsEl && sheetsEl.inner) eachElement(sheetsEl.inner, 'sheet', (attrText) => { sheetEntries.push(parseAttrs(attrText)); });
  for (const a of sheetEntries) {
    const name = a.name || '';
    const rel = rels.get(a.id);
    if (!rel || !rel.target) throw codedError('XLSX_INVALID', `sheet "${name}" has no relationship`);
    if (!/\/worksheet$/.test(rel.type)) continue; // 차트시트·대화상자시트·매크로시트는 건너뜀
    const part = get(rel.target);
    if (!part) throw codedError('XLSX_INVALID', `sheet "${name}" part missing (${rel.target})`);
    const rows = parseSheet(xmlText(part), name, sst, formulas, budget);
    sheets.push({ name, rows, hidden: a.state === 'hidden' || a.state === 'veryHidden' });
  }
  return { sheets, formulas, macros, date1904 };
}

// ───────────────────────────── XLSX 쓰기 ─────────────────────────────

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_R = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_SML = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escXml(s) {
  return /[&<>"]/.test(s)
    ? s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    : s;
}

/** XML 에 쓸 수 없는 제어문자 제거, 짝 없는 서로게이트는 U+FFFD 로 */
function cleanText(s) {
  return s.toWellFormed().replace(ILLEGAL_XML_CHARS, '');
}

/** 셀 텍스트 → <t> 내용: 원래 있던 _xHHHH_ 는 _x005F_ 로 보호, CR 은 Excel 처럼 _x000D_, 그다음 XML 이스케이프 */
function encodeCellText(s) {
  if (s.indexOf('_x') !== -1) s = s.replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1');
  if (s.indexOf('\r') !== -1) s = s.replace(/\r/g, '_x000D_');
  return escXml(s);
}

/** 셀/CSV 값 → 글자 (null → '', Date → ISO, 객체 → JSON) */
function valueToText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  if (typeof v === 'object') {
    try { const j = JSON.stringify(v); return j === undefined ? '' : j; } catch { return String(v); }
  }
  return String(v);
}

/** 최대 len 개 UTF-16 단위로 자르되 서로게이트 쌍은 쪼개지 않음 */
function cutText(s, len) {
  if (s.length <= len) return s;
  let end = len;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xD800 && code <= 0xDBFF) end--;
  return s.slice(0, end);
}

/**
 * Excel 규칙에 맞는 시트 이름들: []:*?/\ 와 제어문자 제거, 앞뒤 ' 제거, 31자, 'History' 회피,
 * 대소문자 무시 중복은 " (2)" 등을 붙여 구분. 빈 이름은 SheetN.
 */
function safeSheetNames(names) {
  const used = new Set();
  return names.map((raw, i) => {
    const fallback = `Sheet${i + 1}`;
    let n = cleanText(valueToText(raw)).replace(/[\u0000-\u001F[\]:*?/\\]/g, '').replace(/^'+|'+$/g, '');
    if (n.toLowerCase() === 'history') n += '_';
    n = cutText(n, 31).replace(/'+$/, '');
    if (!n) n = fallback;
    let candidate = n;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      candidate = cutText(n, 31 - suffix.length).replace(/'+$/, '') + suffix;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** 한글·CJK·전각·이모지는 폭 2 */
function isWide(cp) {
  return cp >= 0x1100 && (
    cp <= 0x115F || (cp >= 0x2E80 && cp <= 0xA4CF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
    (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE30 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFF60) ||
    (cp >= 0xFFE0 && cp <= 0xFFE6) || (cp >= 0x1F300 && cp <= 0x1FAFF) || (cp >= 0x20000 && cp <= 0x3FFFD));
}

/** 가장 긴 줄의 표시 폭 (cap 에서 멈춤) */
function displayWidth(s, cap) {
  let best = 0;
  let w = 0;
  for (const ch of s) {
    if (ch === '\n') { if (w > best) best = w; w = 0; continue; }
    w += isWide(ch.codePointAt(0)) ? 2 : 1;
    if (w >= cap) return cap;
  }
  return Math.max(best, w);
}

const WIDTH_MIN = 8;
const WIDTH_MAX = 60;
const WIDTH_SAMPLE_ROWS = 5000; // 열 너비 추정은 앞쪽 5000행만 본다

function columnWidths(rows, ncols, given) {
  const widths = [];
  const limit = Math.min(rows.length, WIDTH_SAMPLE_ROWS);
  for (let c = 0; c < ncols; c++) {
    const g = given && given[c];
    if (typeof g === 'number' && Number.isFinite(g) && g > 0) { widths.push(Math.min(g, 255)); continue; }
    let max = 0;
    for (let r = 0; r < limit; r++) {
      const row = rows[r];
      if (!row || row[c] === null || row[c] === undefined) continue;
      const v = row[c];
      const w = typeof v === 'boolean' ? 5 : displayWidth(valueToText(v), WIDTH_MAX);
      if (w > max) max = w;
      if (max >= WIDTH_MAX) break;
    }
    widths.push(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, max + 2))); // +2: 여백·필터 단추
  }
  return widths;
}

/** 셀 하나의 XML. 문자열은 항상 공유 문자열(t="s") — '=1+1' 도 글자로 남는다. */
function cellXml(ref, v, style, sst) {
  const s = style ? ` s="${style}"` : '';
  if (v === null || v === undefined) return style ? `<c r="${ref}"${s}/>` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${Object.is(v, -0) ? 0 : v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`;
  let text = cleanText(valueToText(v)); // NaN/Infinity/BigInt/Date/객체도 글자로
  if (text.length > MAX_CELL_CHARS) { text = cutText(text, MAX_CELL_CHARS); sst.truncated++; }
  let id = sst.index.get(text);
  if (id === undefined) {
    id = sst.list.length;
    sst.list.push(text);
    sst.index.set(text, id);
  }
  sst.count++;
  return `<c r="${ref}"${s} t="s"><v>${id}</v></c>`;
}

function buildSheet(sheet, index, sst) {
  const rows = sheet.rows == null ? [] : sheet.rows;
  if (!Array.isArray(rows)) throw new TypeError(`writeXlsx: sheets[${index}].rows must be an array`);
  if (rows.length > MAX_ROWS) throw codedError('XLSX_TOO_LARGE', `sheet ${index + 1} has ${rows.length} rows (Excel limit ${MAX_ROWS})`);
  let ncols = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row == null) continue;
    if (!Array.isArray(row)) throw new TypeError(`writeXlsx: sheets[${index}].rows[${r}] must be an array`);
    if (row.length > ncols) ncols = row.length;
  }
  if (ncols > MAX_COLS) throw codedError('XLSX_TOO_LARGE', `sheet ${index + 1} has ${ncols} columns (Excel limit ${MAX_COLS})`);
  const header = sheet.header !== false && rows.length > 0 && ncols > 0;
  const freeze = sheet.freeze !== false;
  const cols = Array.from({ length: ncols }, (_, c) => colName(c));
  const lastCol = ncols ? cols[ncols - 1] : 'A';
  const lastRow = Math.max(rows.length, 1);

  const parts = [XML_HEAD, `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">`];
  parts.push(`<dimension ref="${ncols ? `A1:${lastCol}${lastRow}` : 'A1'}"/>`);
  const tab = index === 0 ? ' tabSelected="1"' : '';
  parts.push(freeze
    ? `<sheetViews><sheetView${tab} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView${tab} workbookViewId="0"/></sheetViews>`);
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');
  if (ncols) {
    parts.push('<cols>');
    columnWidths(rows, ncols, sheet.widths).forEach((w, c) => {
      parts.push(`<col min="${c + 1}" max="${c + 1}" width="${Math.round(w * 100) / 100}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }
  parts.push('<sheetData>');
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const isHeader = header && r === 0;
    const n = isHeader ? ncols : row.length; // 머리글 행은 끝까지 스타일 1 로 채운다
    let cells = '';
    for (let c = 0; c < n; c++) cells += cellXml(cols[c] + (r + 1), row[c], isHeader ? 1 : 0, sst);
    if (cells) parts.push(`<row r="${r + 1}">`, cells, '</row>');
  }
  parts.push('</sheetData>');
  if (header) parts.push(`<autoFilter ref="A1:${lastCol}${lastRow}"/>`);
  parts.push('<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>');
  parts.push('</worksheet>');
  return { xml: parts.join(''), header, filterRange: `$A$1:$${lastCol}$${lastRow}` };
}

const STYLES_XML = XML_HEAD +
  `<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2">' +
  '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '</fonts>' +
  '<fills count="3">' +
  '<fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/><bgColor indexed="64"/></patternFill></fill>' +
  '</fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2">' +
  // 0: 기본 — 줄바꿈, 위쪽 정렬
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  // 1: 머리글 — 굵게, 연회색 채우기, 줄바꿈
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '<dxfs count="0"/>' +
  '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>' +
  '</styleSheet>';

/**
 * .xlsx 를 만든다. 문자열은 언제나 글자(공유 문자열)로 저장되어 '=', '+', '-', '@' 로 시작해도 수식이 되지 않는다.
 * 32767자(Excel 셀 한도)를 넘는 글자는 32767자로 잘린다 — 잘린 셀 수는 반환 Buffer 의
 * (열거되지 않는) `truncatedCells` 속성. 전체 글자가 필요하면 JSON 내보내기를 쓴다.
 * @param {Array<{name: string, rows: any[][], widths?: number[], header?: boolean, freeze?: boolean}>} sheets
 * @param {{date?: Date, creator?: string}} [opts]
 * @returns {Buffer}
 */
function writeXlsx(sheets, opts = {}) {
  if (!Array.isArray(sheets)) throw new TypeError('writeXlsx: sheets must be an array');
  const list = sheets.length ? sheets.map((s) => s || {}) : [{ name: 'Sheet1', rows: [] }];
  const date = (opts && opts.date) || new Date();
  const creator = escXml(cleanText(String((opts && opts.creator) || 'AgentTA')));
  const names = safeSheetNames(list.map((s) => s.name));
  const sst = { index: new Map(), list: [], count: 0, truncated: 0 };
  const built = list.map((s, i) => buildSheet(s, i, sst));

  // 정의된 이름: 필터 범위, 인쇄 제목(머리글 행을 모든 페이지에 반복)
  const definedNames = [];
  built.forEach((b, i) => {
    if (!b.header) return;
    const q = escXml(`'${names[i].replace(/'/g, "''")}'`);
    definedNames.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${q}!${b.filterRange}</definedName>`);
    definedNames.push(`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${q}!$1:$1</definedName>`);
  });

  const n = list.length;
  const workbook = XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
    '<workbookPr/>' +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" activeTab="0"/></bookViews>' +
    '<sheets>' + names.map((nm, i) => `<sheet name="${escXml(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>' +
    (definedNames.length ? `<definedNames>${definedNames.join('')}</definedNames>` : '') +
    '</workbook>';

  const workbookRels = XML_HEAD +
    `<Relationships xmlns="${NS_PKG_R}">` +
    names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${n + 1}" Type="${NS_R}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId${n + 2}" Type="${NS_R}/sharedStrings" Target="sharedStrings.xml"/>` +
    '</Relationships>';

  const contentTypes = XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/xl/workbook.xml" ContentType="${CT_SML}.sheet.main+xml"/>` +
    names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT_SML}.worksheet+xml"/>`).join('') +
    `<Override PartName="/xl/styles.xml" ContentType="${CT_SML}.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="${CT_SML}.sharedStrings+xml"/>` +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>';

  const rootRels = XML_HEAD +
    `<Relationships xmlns="${NS_PKG_R}">` +
    `<Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="xl/workbook.xml"/>` +
    `<Relationship Id="rId2" Type="${NS_PKG_R}/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="${NS_R}/extended-properties" Target="docProps/app.xml"/>` +
    '</Relationships>';

  const iso = (Number.isNaN(date.getTime()) ? new Date() : date).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const core = XML_HEAD +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:creator>${creator}</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>` +
    '</cp:coreProperties>';
  const app = XML_HEAD +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    `<Application>${creator}</Application></Properties>`;

  const sstParts = [XML_HEAD, `<sst xmlns="${NS_MAIN}" count="${sst.count}" uniqueCount="${sst.list.length}">`];
  for (const t of sst.list) {
    const space = /^\s|\s$|[\n\r\t]/.test(t) ? ' xml:space="preserve"' : '';
    sstParts.push(`<si><t${space}>${encodeCellText(t)}</t></si>`);
  }
  sstParts.push('</sst>');

  const entries = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/app.xml', data: app },
    { name: 'docProps/core.xml', data: core },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: STYLES_XML },
    { name: 'xl/sharedStrings.xml', data: sstParts.join('') },
    ...built.map((b, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: b.xml })),
  ];
  const out = writeZip(entries, { date });
  Object.defineProperty(out, 'truncatedCells', { value: sst.truncated, enumerable: false });
  return out;
}

// ───────────────────────────── CSV ─────────────────────────────

/**
 * 스프레드시트 수식 주입 방지: 문자열이 = + - @ 탭 CR 로 시작하면 앞에 ' 를 붙인다.
 * 문자열이 아닌 값(숫자 -5 등)은 글자로만 바꾸고 접두사를 붙이지 않는다.
 */
function csvSafe(value) {
  const s = valueToText(value);
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** RFC 4180 CSV: BOM + CRLF 줄끝, 모든 칸에 csvSafe, 쉼표·따옴표·줄바꿈이 있으면 따옴표로 감쌈. */
function toCsv(rows) {
  let out = '\uFEFF';
  for (const row of rows || []) {
    const cells = (Array.isArray(row) ? row : []).map((v) => {
      const s = csvSafe(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    });
    // 빈 칸 하나뿐인 행이 빈 줄로 사라지지 않도록 ""
    out += (cells.length === 1 && cells[0] === '' ? '""' : cells.join(',')) + '\r\n';
  }
  return out;
}

/**
 * RFC 4180 CSV → string[][] (값은 모두 문자열). 따옴표 칸, "" 이스케이프, 칸 안 줄바꿈, CRLF/LF/CR,
 * 맨 앞 BOM 제거. 마지막 줄바꿈 뒤의 빈 줄은 행으로 치지 않는다. 중간의 빈 줄은 [''].
 * @param {string|Buffer} text
 * @param {{delimiter?: string}} [opts]
 */
function parseCsv(text, opts = {}) {
  let s = Buffer.isBuffer(text) ? text.toString('utf8') : String(text ?? '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const delim = (opts && opts.delimiter) || ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false; // 지금 칸이 따옴표로 시작했는가
  let inQuotes = false;
  const n = s.length;
  let i = 0;
  while (i < n) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; } else { inQuotes = false; i++; }
      } else {
        const j = s.indexOf('"', i);
        const end = j < 0 ? n : j;
        field += s.slice(i, end);
        i = end;
      }
      continue;
    }
    if (ch === '"' && field === '' && !quoted) { inQuotes = true; quoted = true; i++; continue; }
    if (ch === delim) { row.push(field); field = ''; quoted = false; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      quoted = false;
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch;
    i++;
  }
  if (field !== '' || quoted || row.length) { row.push(field); rows.push(row); }
  return rows;
}

module.exports = {
  readZip,
  writeZip,
  readXlsx,
  writeXlsx,
  csvSafe,
  toCsv,
  parseCsv,
  crc32,
  colName,
  safeSheetNames,
  MAX_CELL_CHARS,
  ZIP_DEFAULT_LIMITS,
};
