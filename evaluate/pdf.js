'use strict';
/*
 * pdf.js — a dependency-free PDF writer for AgentTA evaluation reports.
 *
 *   const { renderPdf } = require('./pdf.js');
 *   const buf = renderPdf({ title, footer, blocks: [...] });   // -> Buffer
 *
 * Block types: h1, h2, p, kv, table, box, code, stats, pagebreak, spacer
 * (see renderPdf below for the fields each one takes).
 *
 * Text is set in NanumGothic (fonts/, SIL OFL — see fonts/OFL.txt), embedded
 * as a subset Type0/CIDFontType2 font (Identity-H, CIDToGIDMap Identity) with
 * a ToUnicode CMap, so Korean text can be selected, searched and copied.
 * Only Node built-ins are used (fs, path, zlib, crypto).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// Page geometry and look
// ---------------------------------------------------------------------------

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 42;
const MARGIN_BOTTOM = 54;          // leaves room for the footer
const CONTENT_W = PAGE_W - 2 * MARGIN;
const FOOTER_BASELINE = 24;        // pt from the bottom edge
const FOOTER_RULE = 36;

const TEXT_COLOR = '#222222';
const HEADER_TEXT_COLOR = '#111111';
const DEFAULT_HIGHLIGHT = '#fff2a8';
const DEFAULT_BOX_FILL = '#e8f5e9';
const TABLE_BORDER = '#b4b9c0';
const TABLE_HEADER_FILL = '#eceef1';
const KV_BORDER = '#dfe2e6';
const KV_KEY_FILL = '#f5f6f8';

const DEFAULT_FONTS = {
  regular: path.join(__dirname, 'fonts', 'NanumGothic-Regular.ttf'),
  bold: path.join(__dirname, 'fonts', 'NanumGothic-Bold.ttf'),
};

// ---------------------------------------------------------------------------
// TrueType parsing and subsetting
// ---------------------------------------------------------------------------

class TTFont {
  constructor(buf, label) {
    this.label = label || 'font';
    if (!Buffer.isBuffer(buf) || buf.length < 12) throw new Error(`${this.label}: not a font file`);
    const ver = buf.readUInt32BE(0);
    if (ver !== 0x00010000 && ver !== 0x74727565) {
      throw new Error(`${this.label}: only TrueType (glyf) fonts are supported`);
    }
    this.buf = buf;
    const num = buf.readUInt16BE(4);
    this.tables = Object.create(null);
    for (let i = 0; i < num; i++) {
      const o = 12 + i * 16;
      const tag = buf.toString('latin1', o, o + 4);
      const offset = buf.readUInt32BE(o + 8);
      const length = buf.readUInt32BE(o + 12);
      if (offset + length > buf.length) throw new Error(`${this.label}: table ${tag} out of range`);
      this.tables[tag] = { offset, length };
    }
    for (const t of ['head', 'hhea', 'maxp', 'hmtx', 'loca', 'glyf', 'cmap']) {
      if (!this.tables[t]) throw new Error(`${this.label}: missing ${t} table`);
    }

    const head = this.tables.head.offset;
    this.unitsPerEm = buf.readUInt16BE(head + 18) || 1000;
    this.bbox = [buf.readInt16BE(head + 36), buf.readInt16BE(head + 38), buf.readInt16BE(head + 40), buf.readInt16BE(head + 42)];
    this.indexToLocFormat = buf.readInt16BE(head + 50);

    const hhea = this.tables.hhea.offset;
    this.ascender = buf.readInt16BE(hhea + 4);
    this.descender = buf.readInt16BE(hhea + 6);
    const numHMetrics = buf.readUInt16BE(hhea + 34);
    this.numHMetrics = numHMetrics;

    this.numGlyphs = buf.readUInt16BE(this.tables.maxp.offset + 4);

    const hmtx = this.tables.hmtx.offset;
    const n = this.numGlyphs;
    const scale = 1000 / this.unitsPerEm;
    this.w1000 = new Uint16Array(n);  // advance widths in 1/1000 em, as written to /W
    let last = 0;
    for (let g = 0; g < n; g++) {
      if (g < numHMetrics) last = buf.readUInt16BE(hmtx + 4 * g);
      this.w1000[g] = Math.round(last * scale);
    }

    const os2 = this.tables['OS/2'];
    this.weight = 400;
    this.capHeight = Math.round(this.ascender * 0.7);
    if (os2) {
      const ver2 = buf.readUInt16BE(os2.offset);
      this.weight = buf.readUInt16BE(os2.offset + 4) || 400;
      if (ver2 >= 2 && os2.length >= 90) this.capHeight = buf.readInt16BE(os2.offset + 88) || this.capHeight;
    }
    this.italicAngle = 0;
    this.isFixedPitch = false;
    const post = this.tables.post;
    if (post && post.length >= 16) {
      this.italicAngle = buf.readInt32BE(post.offset + 4) / 65536;
      this.isFixedPitch = buf.readUInt32BE(post.offset + 12) !== 0;
    }
    this.psName = sanitizePdfName(this._readName(6) || this._readName(4) || path.parse(this.label).name) || 'Font';

    const locaOff = this.tables.loca.offset;
    this.loca = new Uint32Array(n + 1);
    if (this.indexToLocFormat === 1) {
      for (let g = 0; g <= n; g++) this.loca[g] = buf.readUInt32BE(locaOff + 4 * g);
    } else {
      for (let g = 0; g <= n; g++) this.loca[g] = buf.readUInt16BE(locaOff + 2 * g) * 2;
    }

    this._parseCmap();
  }

  _readName(id) {
    const t = this.tables.name;
    if (!t) return '';
    const b = this.buf;
    const base = t.offset;
    const count = b.readUInt16BE(base + 2);
    const strOff = base + b.readUInt16BE(base + 4);
    let mac = '';
    for (let i = 0; i < count; i++) {
      const r = base + 6 + i * 12;
      const platform = b.readUInt16BE(r);
      const nameId = b.readUInt16BE(r + 6);
      if (nameId !== id) continue;
      const len = b.readUInt16BE(r + 8);
      const off = strOff + b.readUInt16BE(r + 10);
      if (off + len > b.length) continue;
      if (platform === 3 || platform === 0) {
        let s = '';
        for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(b.readUInt16BE(off + k));
        if (s) return s;
      } else if (platform === 1 && !mac) {
        mac = b.toString('latin1', off, off + len);
      }
    }
    return mac;
  }

  _parseCmap() {
    const b = this.buf;
    const base = this.tables.cmap.offset;
    const count = b.readUInt16BE(base + 2);
    const subs = [];
    for (let i = 0; i < count; i++) {
      const r = base + 4 + i * 8;
      const platform = b.readUInt16BE(r);
      const encoding = b.readUInt16BE(r + 2);
      const off = base + b.readUInt32BE(r + 4);
      if (off + 2 > b.length) continue;
      subs.push({ platform, encoding, off, format: b.readUInt16BE(off) });
    }
    const rank = (s) => {
      if (s.format === 12 && s.platform === 3 && s.encoding === 10) return 1;
      if (s.format === 12 && s.platform === 0) return 2;
      if (s.format === 4 && s.platform === 3 && s.encoding === 1) return 3;
      if (s.format === 4 && s.platform === 0) return 4;
      return 99;
    };
    const best = subs.filter((s) => rank(s) < 99).sort((a, c) => rank(a) - rank(c))[0];
    if (!best) throw new Error(`${this.label}: no usable Unicode cmap (format 4 or 12)`);
    this.bmp = new Uint16Array(0x10000);
    this.supp = [];  // [start, end, startGid] for code points above U+FFFF
    if (best.format === 4) this._cmap4(best.off);
    else this._cmap12(best.off);
  }

  _cmap4(off) {
    const b = this.buf;
    const segX2 = b.readUInt16BE(off + 6);
    const seg = segX2 / 2;
    const endA = off + 14;
    const startA = endA + segX2 + 2;
    const deltaA = startA + segX2;
    const rangeA = deltaA + segX2;
    for (let s = 0; s < seg; s++) {
      const end = b.readUInt16BE(endA + 2 * s);
      const start = b.readUInt16BE(startA + 2 * s);
      const delta = b.readUInt16BE(deltaA + 2 * s);
      const ro = b.readUInt16BE(rangeA + 2 * s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g;
        if (ro === 0) {
          g = (c + delta) & 0xffff;
        } else {
          const addr = rangeA + 2 * s + ro + 2 * (c - start);
          if (addr + 2 > b.length) continue;
          g = b.readUInt16BE(addr);
          if (g !== 0) g = (g + delta) & 0xffff;
        }
        if (g < this.numGlyphs) this.bmp[c] = g;
      }
    }
  }

  _cmap12(off) {
    const b = this.buf;
    const n = b.readUInt32BE(off + 12);
    for (let i = 0; i < n; i++) {
      const r = off + 16 + i * 12;
      const start = b.readUInt32BE(r);
      const end = b.readUInt32BE(r + 4);
      const g0 = b.readUInt32BE(r + 8);
      for (let c = start; c <= end && c < 0x10000; c++) {
        const g = g0 + (c - start);
        if (g < this.numGlyphs) this.bmp[c] = g;
      }
      if (end >= 0x10000) this.supp.push([Math.max(start, 0x10000), end, g0 + (Math.max(start, 0x10000) - start)]);
    }
  }

  /** Glyph id for a Unicode code point (0 = missing). */
  gid(cp) {
    if (cp < 0x10000) return this.bmp[cp];
    let lo = 0;
    let hi = this.supp.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = this.supp[mid];
      if (cp < s[0]) hi = mid - 1;
      else if (cp > s[1]) lo = mid + 1;
      else {
        const g = s[2] + (cp - s[0]);
        return g < this.numGlyphs ? g : 0;
      }
    }
    return 0;
  }

  _components(g) {
    const start = this.loca[g];
    const end = this.loca[g + 1];
    if (end - start < 12) return null;
    const b = this.buf;
    let p = this.tables.glyf.offset + start;
    if (b.readInt16BE(p) >= 0) return null;
    p += 10;
    const out = [];
    for (;;) {
      const flags = b.readUInt16BE(p);
      out.push(b.readUInt16BE(p + 2));
      p += 4;
      p += (flags & 0x0001) ? 4 : 2;
      if (flags & 0x0008) p += 2;
      else if (flags & 0x0040) p += 4;
      else if (flags & 0x0080) p += 8;
      if (!(flags & 0x0020)) break;
    }
    return out;
  }

  /**
   * Subset font: same glyph ids (so CIDToGIDMap /Identity still holds) but the
   * outlines of every glyph not in `gids` (or a component of one) are emptied.
   */
  subset(gids) {
    const n = this.numGlyphs;
    const keep = new Uint8Array(n);
    const stack = [0, ...gids];
    while (stack.length) {
      const g = stack.pop();
      if (g >= n || keep[g]) continue;
      keep[g] = 1;
      const comps = this._components(g);
      if (comps) for (const c of comps) if (!keep[c]) stack.push(c);
    }

    const b = this.buf;
    const glyfOff = this.tables.glyf.offset;
    let total = 0;
    for (let g = 0; g < n; g++) if (keep[g]) total += (this.loca[g + 1] - this.loca[g] + 3) & ~3;
    const glyf = Buffer.alloc(total);
    const loca = Buffer.alloc(4 * (n + 1));
    let pos = 0;
    for (let g = 0; g < n; g++) {
      loca.writeUInt32BE(pos, 4 * g);
      if (!keep[g]) continue;
      const len = this.loca[g + 1] - this.loca[g];
      if (len > 0) {
        b.copy(glyf, pos, glyfOff + this.loca[g], glyfOff + this.loca[g] + len);
        pos += (len + 3) & ~3;
      }
    }
    loca.writeUInt32BE(pos, 4 * n);

    const copy = (tag) => {
      const t = this.tables[tag];
      return t ? Buffer.from(b.subarray(t.offset, t.offset + t.length)) : null;
    };
    const tables = {};
    const head = copy('head');
    head.writeUInt32BE(0, 8);       // checkSumAdjustment, set below
    head.writeInt16BE(1, 50);       // indexToLocFormat: long
    tables.head = head;
    tables.hhea = copy('hhea');
    tables.maxp = copy('maxp');
    // Metrics of dropped glyphs are zeroed: /W carries the widths and the
    // zero runs compress to almost nothing.
    const hmtx = copy('hmtx');
    for (let g = 0; g < n; g++) {
      if (keep[g]) continue;
      if (g < this.numHMetrics) hmtx.writeUInt32BE(0, 4 * g);
      else {
        const o = 4 * this.numHMetrics + 2 * (g - this.numHMetrics);
        if (o + 2 <= hmtx.length) hmtx.writeUInt16BE(0, o);
      }
    }
    tables.hmtx = hmtx;
    tables.loca = loca;
    tables.glyf = glyf;
    for (const tag of ['cvt ', 'fpgm', 'prep', 'OS/2', 'name']) {
      const t = copy(tag);
      if (t) tables[tag] = t;
    }
    const post = copy('post');
    if (post && post.length >= 32) {
      const p3 = Buffer.from(post.subarray(0, 32));
      p3.writeUInt32BE(0x00030000, 0);  // no glyph names
      tables.post = p3;
    }
    return buildSfnt(tables);
  }
}

function tableChecksum(buf, start, len) {
  let sum = 0;
  const end = start + len;
  let i = start;
  for (; i + 4 <= end; i += 4) sum = (sum + buf.readUInt32BE(i)) >>> 0;
  if (i < end) {
    let v = 0;
    for (let k = 0; k < 4; k++) v = v * 256 + (i + k < end ? buf[i + k] : 0);
    sum = (sum + v) >>> 0;
  }
  return sum;
}

function buildSfnt(tables) {
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  const es = Math.floor(Math.log2(n));
  const searchRange = (1 << es) * 16;
  const dir = Buffer.alloc(12 + 16 * n);
  dir.writeUInt32BE(0x00010000, 0);
  dir.writeUInt16BE(n, 4);
  dir.writeUInt16BE(searchRange, 6);
  dir.writeUInt16BE(es, 8);
  dir.writeUInt16BE(n * 16 - searchRange, 10);
  const parts = [dir];
  let offset = dir.length;
  let headOffset = -1;
  tags.forEach((tag, i) => {
    const data = tables[tag];
    const padded = (data.length + 3) & ~3;
    const r = 12 + 16 * i;
    dir.write(tag, r, 4, 'latin1');
    dir.writeUInt32BE(tableChecksum(data, 0, data.length), r + 4);
    dir.writeUInt32BE(offset, r + 8);
    dir.writeUInt32BE(data.length, r + 12);
    if (tag === 'head') headOffset = offset;
    parts.push(data);
    if (padded > data.length) parts.push(Buffer.alloc(padded - data.length));
    offset += padded;
  });
  const font = Buffer.concat(parts, offset);
  const adj = (0xB1B0AFBA - tableChecksum(font, 0, font.length)) >>> 0;
  font.writeUInt32BE(adj, headOffset + 8);
  return font;
}

function sanitizePdfName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60);
}

const fontCache = new Map();
function loadFont(file) {
  const key = path.resolve(file);
  let f = fontCache.get(key);
  if (!f) {
    f = new TTFont(fs.readFileSync(key), path.basename(key));
    fontCache.set(key, f);
  }
  return f;
}

// ---------------------------------------------------------------------------
// Characters: classes, substitutions, line breaking
// ---------------------------------------------------------------------------

const isSpaceCp = (cp) => cp === 32 || cp === 0x3000;

function isCJK(cp) {
  return (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x3ffff);
}

const toSet = (s) => new Set(Array.from(s, (c) => c.codePointAt(0)));
// Never start a line with these ...
const NO_START = toSet(')]}.,;:!?%\'"」』）】〕〉》、。，．：；！？’”…‥·ㆍ');
// ... and never end one with these.
const NO_END = toSet('([{\'"「『（【〔〈《‘“');

/**
 * May a line break between code points a and b? After spaces, and between
 * two CJK/Hangul characters (not before closing / after opening punctuation).
 * Words glued to Hangul ("12번째", "AgentTA가") stay together unless they are
 * wider than the line, in which case wrapPara splits them by character.
 */
function canBreak(a, b) {
  if (isSpaceCp(b)) return false;
  if (isSpaceCp(a)) return true;
  if (!isCJK(a) || !isCJK(b)) return false;
  return !NO_START.has(b) && !NO_END.has(a);
}

/** Strings used only when the font lacks the character itself. */
const SUBST = {
  0x00a0: ' ', 0x2002: ' ', 0x2003: ' ', 0x2004: ' ', 0x2005: ' ', 0x2006: ' ', 0x2007: ' ',
  0x2008: ' ', 0x2009: ' ', 0x200a: ' ', 0x202f: ' ', 0x205f: ' ', 0x3000: ' ',
  0x2011: '-', 0x2012: '-', 0x2043: '-', 0x2212: '-',
  0x2713: '√', 0x2714: '√', 0x2705: '√', 0x2611: '√',
  0x2717: '×', 0x2718: '×', 0x274c: '×', 0x2715: '×', 0x2716: '×',
  0x26a0: '!', 0x2757: '!', 0x2022: '·', 0x2219: '·',
};
for (let i = 0; i < 20; i++) SUBST[0x2460 + i] = `(${i + 1})`;   // ① .. ⑳

function isIgnorable(cp) {
  return cp === 0x00ad || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x2064) || cp === 0xfeff || (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef);
}

// ---------------------------------------------------------------------------
// Number / colour helpers
// ---------------------------------------------------------------------------

function fmt(n) {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? '0' : String(r);
}

const colorCache = new Map();
function parseColor(c, fallback) {
  const key = String(c);
  let v = colorCache.get(key);
  if (v) return v;
  let m = /^#?([0-9a-f]{6})$/i.exec(key);
  let rgb;
  if (m) rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  else if ((m = /^#?([0-9a-f]{3})$/i.exec(key))) rgb = [0, 1, 2].map((i) => parseInt(m[1][i] + m[1][i], 16) / 255);
  else return fallback ? parseColor(fallback) : [0, 0, 0];
  v = rgb.map((x) => Math.round(x * 1000) / 1000);
  colorCache.set(key, v);
  return v;
}
const fillOp = (c) => parseColor(c, TEXT_COLOR).map(fmt3).join(' ') + ' rg';
const strokeOp = (c) => parseColor(c, TEXT_COLOR).map(fmt3).join(' ') + ' RG';
function fmt3(x) { return String(Math.round(x * 1000) / 1000); }
function shade(c, k) {
  const [r, g, b] = parseColor(c, '#cccccc');
  const h = (x) => Math.max(0, Math.min(255, Math.round(x * k * 255))).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

const HEX = new Array(0x10000);
function hex4(g) {
  let h = HEX[g];
  if (h === undefined) h = HEX[g] = g.toString(16).padStart(4, '0');
  return h;
}

// ---------------------------------------------------------------------------
// Shaper: text -> glyph items -> wrapped lines, and lines -> content ops
// ---------------------------------------------------------------------------

class Shaper {
  constructor(regular, bold) {
    this.hasBold = !!bold && bold !== regular;
    this.fonts = [regular, this.hasBold ? bold : regular];
    this.uses = [{ font: regular, used: new Map() }];
    if (this.hasBold) this.uses.push({ font: bold, used: new Map() });
    this.cache = [new Map(), new Map()];
    // Vertical metrics shared by both faces (normalised hhea ascent).
    this.asc = regular.ascender / (regular.ascender - regular.descender);
  }

  /** Glyph info for a code point: {f, g, u, w1000, miss}. */
  glyph(cp, bold) {
    const s = bold && this.hasBold ? 1 : 0;
    const c = this.cache[s];
    let gi = c.get(cp);
    if (gi === undefined) {
      gi = this._resolve(cp, s);
      c.set(cp, gi);
    }
    return gi;
  }

  _resolve(cp, s) {
    const order = s === 1 ? [1, 0] : [0];
    for (const f of order) {
      const g = this.fonts[f].gid(cp);
      if (g) return { f, g, u: cp, w1000: this.fonts[f].w1000[g], used: false, miss: false };
    }
    for (const f of order) {
      const g = this.fonts[f].gid(0x3f);
      if (g) return { f, g, u: 0x3f, w1000: this.fonts[f].w1000[g], used: false, miss: true };
    }
    return { f: order[0], g: 0, u: 0xfffd, w1000: this.fonts[order[0]].w1000[0], used: false, miss: true };
  }

  /** runs -> array of paragraphs (arrays of items), split at hard breaks. */
  shape(runs, size, o) {
    const paras = [[]];
    let cur = paras[0];
    const codeSpace = o.codeSpace || 0;
    const k = size / 1000;
    let lead = 0;   // leading spaces seen in the current paragraph
    for (const run0 of runs) {
      if (run0 == null) continue;
      const run = typeof run0 === 'object' ? run0 : { text: run0 };
      const text = run.text == null ? '' : String(run.text);
      if (!text) continue;
      const bold = run.bold != null ? !!run.bold : !!o.bold;
      const hl = run.highlight ? (typeof run.highlight === 'string' ? run.highlight : DEFAULT_HIGHLIGHT) : null;
      const color = run.color || o.color || null;
      const push = (cp, srcCp) => {
        const gi = this.glyph(cp, bold);
        if (gi.miss && SUBST[cp] && srcCp === undefined) {
          for (const ch of SUBST[cp]) push(ch.codePointAt(0), cp);
          return;
        }
        // code blocks: indentation spaces are as wide as a digit
        const w = (codeSpace && cp === 32 && cur.length === lead) ? codeSpace : gi.w1000 * k;
        if (cp === 32 && cur.length === lead) lead++;
        // `k` keeps the source code point for break decisions (e.g. NBSP).
        cur.push({ gi, w, hl, c: color, k: srcCp === 0xa0 ? 0xa0 : cp });
      };
      for (let i = 0; i < text.length; i++) {
        let cp = text.charCodeAt(i);
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
          const lo = text.charCodeAt(i + 1);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            cp = ((cp - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
            i++;
          }
        }
        if (cp < 32 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) {
          if (cp === 10 || cp === 0x2028 || cp === 0x2029 || (cp === 13 && text.charCodeAt(i + 1) !== 10)) {
            cur = [];
            paras.push(cur);
            lead = 0;
          } else if (cp === 9) {
            for (let t = 0; t < 4; t++) push(32);
          }
          continue;
        }
        if (isIgnorable(cp)) continue;
        push(cp);
      }
    }
    return paras;
  }

  /** Wrap runs into lines no wider than maxW. Every input character survives. */
  layout(runs, maxW, size, o = {}) {
    const lines = [];
    for (const para of this.shape(runs, size, o)) wrapPara(para, maxW, lines);
    return lines;
  }

  /** One line, cut with an ellipsis if wider than maxW (footers only). */
  singleLine(text, maxW, size, o = {}) {
    const items = this.shape([{ text: String(text).replace(/[\r\n]+/g, ' ') }], size, o).flat();
    let w = 0;
    for (const it of items) w += it.w;
    if (w <= maxW) return { items, width: w };
    const ell = this.shape([{ text: '…' }], size, o)[0];
    const ew = ell.reduce((s, it) => s + it.w, 0);
    const out = [];
    w = 0;
    for (const it of items) {
      if (w + it.w + ew > maxW) break;
      out.push(it);
      w += it.w;
    }
    return { items: out.concat(ell), width: w + ew };
  }

  width(text, size, bold) {
    let max = 0;
    for (const para of this.shape([{ text, bold }], size, {})) {
      let w = 0;
      for (const it of para) w += it.w;
      if (w > max) max = w;
    }
    return max;
  }

  /**
   * Draw one line whose box top is `top` (distance from the page top).
   * Highlights go to the page's highlight layer, text to the foreground.
   */
  emit(page, line, x, top, lh, size, color) {
    const its = line.items;
    if (!its.length) return;
    const base = top + (lh - size) / 2 + this.asc * size;
    const by = PAGE_H - base;
    // highlight rectangles: one per contiguous same-colour span
    let cx = x;
    for (let i = 0; i < its.length;) {
      const hl = its[i].hl;
      if (!hl) { cx += its[i].w; i++; continue; }
      const sx = cx;
      while (i < its.length && its[i].hl === hl) { cx += its[i].w; i++; }
      const rb = base + (1 - this.asc) * size + 0.06 * size;   // rect bottom (from top)
      page.hl.push(`${fillOp(hl)} ${fmt(sx - 0.6)} ${fmt(PAGE_H - rb)} ${fmt(cx - sx + 1.2)} ${fmt(size * 1.12)} re f`);
    }
    // text: one TJ per same-font/colour span
    const ops = [`BT 1 0 0 1 ${fmt(x)} ${fmt(by)} Tm`];
    let curF = -1;
    let curC = null;
    let hex = '';
    let arr = [];
    const k = size / 1000;
    const flush = () => {
      if (hex) { arr.push('<' + hex + '>'); hex = ''; }
      if (arr.length) { ops.push('[' + arr.join(' ') + '] TJ'); arr = []; }
    };
    const uses = this.uses;
    for (let i = 0; i < its.length; i++) {
      const it = its[i];
      const gi = it.gi;
      if (gi.f !== curF) {
        flush();
        ops.push(`/F${gi.f + 1} ${fmt(size)} Tf`);
        curF = gi.f;
      }
      const c = it.c || color || TEXT_COLOR;
      if (c !== curC) {
        flush();
        ops.push(fillOp(c));
        curC = c;
      }
      if (!gi.used) {
        gi.used = true;
        const m = uses[gi.f].used;
        if (!m.has(gi.g)) m.set(gi.g, gi.u);
      }
      hex += hex4(gi.g);
      const nat = gi.w1000 * k;
      if (it.w - nat > 0.005 || nat - it.w > 0.005) {
        arr.push('<' + hex + '>');
        hex = '';
        arr.push(fmt(-(it.w - nat) / k));
      }
    }
    flush();
    ops.push('ET');
    page.fg.push(ops.join(' '));
  }
}

function pushLine(items, a, b, out) {
  let e = b;
  while (e > a && isSpaceCp(items[e - 1].k)) e--;
  const seg = items.slice(a, e);
  let w = 0;
  for (const it of seg) w += it.w;
  out.push({ items: seg, width: w });
}

/** Greedy line filling. Long words with no break point are split by character. */
function wrapPara(items, maxW, out) {
  const n = items.length;
  if (n === 0) { out.push({ items: [], width: 0 }); return; }
  const lim = maxW + 0.01;
  let ls = 0;
  let w = 0;
  let bp = -1;
  for (let i = 0; i < n; i++) {
    const it = items[i];
    if (i > ls && canBreak(items[i - 1].k, it.k)) bp = i;
    if (isSpaceCp(it.k)) { w += it.w; continue; }   // spaces may hang into the margin
    if (w + it.w > lim && i > ls) {
      if (bp > ls) {
        pushLine(items, ls, bp, out);
        ls = bp;
        bp = -1;
        w = 0;
        for (let j = ls; j < i; j++) w += items[j].w;
        if (w + it.w > lim && i > ls) {   // the word itself is too long
          pushLine(items, ls, i, out);
          ls = i;
          w = 0;
        }
      } else {
        pushLine(items, ls, i, out);
        ls = i;
        w = 0;
        bp = -1;
      }
    }
    w += it.w;
  }
  pushLine(items, ls, n, out);
}

// ---------------------------------------------------------------------------
// Layout: blocks -> pages of content ops
// ---------------------------------------------------------------------------

function toRuns(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((r) => (r != null && typeof r === 'object' ? r : { text: r == null ? '' : String(r) }));
  if (typeof v === 'object') {
    if (Array.isArray(v.runs)) return toRuns(v.runs);
    return [{ text: v.text == null ? '' : String(v.text), bold: v.bold, highlight: v.highlight, color: v.color }];
  }
  return [{ text: String(v) }];
}

const blockRuns = (b) => (Array.isArray(b.runs) ? toRuns(b.runs) : [{ text: b.text == null ? '' : String(b.text) }]);

const TEXT_STYLES = {
  h1: { size: 17, lh: 1.35, bold: true, before: 8, after: 8, color: '#111111', rule: '#3d5a80', keep: 60 },
  h2: { size: 12.5, lh: 1.4, bold: true, before: 10, after: 5, color: '#1a1a1a', keep: 50 },
  p: { size: 10, lh: 1.45, bold: false, before: 0, after: 6, color: null, keep: 0 },
};

class Layout {
  constructor(shaper) {
    this.sh = shaper;
    this.pages = [];
    this.x = MARGIN;
    this.w = CONTENT_W;
    this.top = MARGIN;
    this.bottom = PAGE_H - MARGIN_BOTTOM;
    this.newPage();
  }

  newPage() {
    this.page = { under: [], hl: [], fg: [] };
    this.pages.push(this.page);
    this.y = this.top;
  }

  get fresh() { return this.y <= this.top + 0.001; }

  ensure(h) { if (this.y + h > this.bottom + 0.001 && !this.fresh) this.newPage(); }

  block(b) {
    if (b == null || typeof b !== 'object') return;
    switch (b.type) {
      case 'h1': case 'h2': case 'p': return this.text(b, TEXT_STYLES[b.type]);
      case 'kv': return this.kv(b);
      case 'table': return this.table(b);
      case 'box': return this.box(b, { pad: 8, size: b.size || 10, lhf: 1.45, fill: b.fill || DEFAULT_BOX_FILL });
      case 'code': return this.box(b, { pad: 7, size: b.size || 8.5, lhf: 1.4, fill: b.fill || '#f4f5f7', border: '#dfe2e6', code: true, color: '#333333' });
      case 'stats': return this.stats(b);
      case 'pagebreak': if (!this.fresh) this.newPage(); return undefined;
      case 'spacer': this.y += Number(b.height) >= 0 ? Number(b.height) : 8; return undefined;
      default: throw new TypeError(`renderPdf: unknown block type ${JSON.stringify(b.type)}`);
    }
  }

  text(b, st) {
    const size = Number(b.size) || st.size;
    const lh = size * st.lh;
    const lines = this.sh.layout(blockRuns(b), this.w, size, { bold: st.bold, color: b.color || st.color });
    if (!this.fresh) this.y += st.before;
    // keep headings with what follows
    if (st.keep) this.ensure(Math.min(lines.length, 3) * lh + st.keep);
    for (const ln of lines) {
      this.ensure(lh);
      this.sh.emit(this.page, ln, this.x, this.y, lh, size);
      this.y += lh;
    }
    if (st.rule) {
      const ry = PAGE_H - (this.y + 3);
      this.page.fg.push(`q 1.2 w ${strokeOp(st.rule)} ${fmt(this.x)} ${fmt(ry)} m ${fmt(this.x + this.w)} ${fmt(ry)} l S Q`);
      this.y += 4;
    }
    this.y += st.after;
  }

  /** Shaded box (box, code). The box may continue across pages. */
  box(b, o) {
    const pad = o.pad;
    const size = o.size;
    const lh = size * o.lhf;
    const innerW = this.w - 2 * pad;
    const fill = o.fill;
    const border = o.border || shade(fill, 0.86);
    const entries = [];
    if (b.label != null && b.label !== '') {
      const ls = 8;
      for (const ln of this.sh.layout([{ text: String(b.label), bold: true }], innerW, ls, { color: b.labelColor || shade(fill, 0.42) })) {
        entries.push({ ln, lh: ls * 1.35, size: ls });
      }
      entries.push({ ln: null, lh: 3, size: 0 });
    }
    const opt = { color: b.color || o.color || null };
    if (o.code) opt.codeSpace = this.sh.glyph(0x30, false).w1000 * size / 1000;   // indentation as wide as '0'
    for (const ln of this.sh.layout(blockRuns(b), innerW, size, opt)) entries.push({ ln, lh, size });

    this.ensure(2 * pad + entries.slice(0, 3).reduce((s, e) => s + e.lh, 0));
    let segTop = this.y;
    this.y += pad;
    let placed = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const last = i === entries.length - 1;
      if (placed > 0 && this.y + e.lh + (last ? pad : 0) > this.bottom + 0.001) {
        this.boxSeg(segTop, this.y + 4, fill, border);
        this.newPage();
        segTop = this.y;
        this.y += 5;
        placed = 0;
      }
      if (e.ln) this.sh.emit(this.page, e.ln, this.x + pad, this.y, e.lh, e.size);
      this.y += e.lh;
      placed++;
    }
    this.y += pad;
    this.boxSeg(segTop, this.y, fill, border);
    this.y += 8;
  }

  boxSeg(top, bottom, fill, border) {
    this.page.under.push(`${fillOp(fill)} ${strokeOp(border)} 0.6 w ${fmt(this.x)} ${fmt(PAGE_H - bottom)} ${fmt(this.w)} ${fmt(bottom - top)} re B`);
  }

  kv(b) {
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return;
    const size = Number(b.fontSize) || 9.5;
    const pad = 4;
    let kw = 0;
    for (const r of rows) {
      const key = Array.isArray(r) ? r[0] : r && r.key;
      kw = Math.max(kw, this.sh.width(key == null ? '' : String(key), size, true));
    }
    const keyW = Math.min(this.w * 0.35, Math.max(this.w * 0.15, kw + 2 * pad + 2));
    this.grid({
      widths: [keyW, this.w - keyW],
      cols: [{ bold: true, fill: KV_KEY_FILL, color: '#444444' }, {}],
      header: null,
      rows: rows.map((r) => (Array.isArray(r) ? [r[0], r[1]] : [r && r.key, r && r.value])),
      size, lh: size * 1.4, pad, border: KV_BORDER,
    });
    this.y += 8;
  }

  table(b) {
    const cols = (Array.isArray(b.columns) ? b.columns : []).map((c) => (c != null && typeof c === 'object' ? c : { title: c }));
    if (!cols.length) return;
    const weights = cols.map((c) => (Number(c.width) > 0 ? Number(c.width) : 1));
    const total = weights.reduce((s, v) => s + v, 0);
    const widths = weights.map((v) => (this.w * v) / total);
    const size = Number(b.fontSize) || 9;
    const showHeader = b.header !== false;
    this.grid({
      widths,
      cols: cols.map((c) => ({ align: c.align, bold: !!c.bold, color: c.color, fill: c.fill })),
      header: showHeader ? cols.map((c) => (c.title == null ? '' : c.title)) : null,
      headerFill: b.headerFill || TABLE_HEADER_FILL,
      rows: Array.isArray(b.rows) ? b.rows : [],
      size, lh: size * 1.38, pad: Number(b.padding) >= 0 ? Number(b.padding) : 3, border: b.border || TABLE_BORDER,
    });
    this.y += 8;
  }

  /**
   * Bordered grid with an optional header row that repeats on every page.
   * Rows that do not fit are split line-by-line across pages; nothing is clipped.
   */
  grid(spec) {
    const { widths, size, lh, pad, cols } = spec;
    const n = widths.length;
    const xs = [this.x];
    for (const w of widths) xs.push(xs[xs.length - 1] + w);
    const sh = this.sh;
    const layCell = (v, j, isHeader) => {
      const col = cols[j] || {};
      const cell = v != null && typeof v === 'object' && !Array.isArray(v) ? v : null;
      return {
        lines: sh.layout(toRuns(v), widths[j] - 2 * pad, size, {
          bold: isHeader || !!col.bold,
          color: isHeader ? HEADER_TEXT_COLOR : col.color,
        }),
        fill: (cell && cell.fill) || null,
        align: (cell && cell.align) || col.align,
      };
    };
    const layRow = (row) => {
      const r = row != null && typeof row === 'object' && !Array.isArray(row) && Array.isArray(row.cells) ? row : { cells: Array.isArray(row) ? row : [row] };
      const cells = [];
      for (let j = 0; j < n; j++) {
        const c = layCell(r.cells[j], j, false);
        c.fill = c.fill || r.fill || (cols[j] && cols[j].fill) || null;
        cells.push(c);
      }
      let L = 1;
      for (const c of cells) if (c.lines.length > L) L = c.lines.length;
      return { cells, L };
    };

    let head = null;
    let headH = 0;
    if (spec.header) {
      head = spec.header.map((v, j) => {
        const c = layCell(v, j, true);
        c.fill = spec.headerFill;
        return c;
      });
      headH = Math.max(1, ...head.map((c) => c.lines.length)) * lh + 2 * pad;
    }
    let needTop = true;
    let rowsOnPage = 0;
    const drawHead = () => {
      rowsOnPage = 0;
      needTop = true;
      if (!head) return;
      this.rowPart(spec, xs, head, 0, Infinity, headH, true);
      this.y += headH;
      needTop = false;
    };
    const place = (r, off, k) => {
      const h = k * lh + 2 * pad;
      this.rowPart(spec, xs, r.cells, off, k, h, needTop);
      needTop = false;
      this.y += h;
      rowsOnPage++;
    };

    const rows = spec.rows;
    let r = rows.length ? layRow(rows[0]) : null;
    // room for the header plus a few lines of the first row, or start on a new page
    this.ensure(headH + 2 * pad + lh * (r ? Math.min(r.L, 3) : 1));
    drawHead();
    for (let i = 0; i < rows.length; i++) {
      if (i > 0) r = layRow(rows[i]);
      const L = r.L;
      let off = 0;
      while (off < L) {
        const remain = L - off;
        let C = Math.floor((this.bottom - this.y - 2 * pad + 0.001) / lh);
        if (remain <= C) { place(r, off, remain); break; }
        // Rows shorter than four lines move to the next page whole; taller
        // ones are split line-by-line (the header repeats on the next page).
        if (rowsOnPage > 0 && (C < 2 || L < 4)) {
          this.newPage();
          drawHead();
          continue;
        }
        if (C < 1) C = 1;   // page too small for even one line: never loop forever
        let k = C;
        if (remain - k < 2 && remain >= 4) k = remain - 2;   // leave at least two lines for the next page
        place(r, off, k);
        off += k;
        this.newPage();
        drawHead();
      }
    }
  }

  rowPart(spec, xs, cells, off, k, h, top) {
    const { size, lh, pad } = spec;
    const page = this.page;
    const y = this.y;
    const n = xs.length - 1;
    for (let j = 0; j < n; j++) {
      const fill = cells[j].fill;
      if (fill) page.under.push(`${fillOp(fill)} ${fmt(xs[j])} ${fmt(PAGE_H - y - h)} ${fmt(xs[j + 1] - xs[j])} ${fmt(h)} re f`);
    }
    for (let j = 0; j < n; j++) {
      const { lines, align } = cells[j];
      const end = Math.min(off + k, lines.length);
      const avail = xs[j + 1] - xs[j] - 2 * pad;
      for (let i = off; i < end; i++) {
        const ln = lines[i];
        let x = xs[j] + pad;
        if (align === 'right') x += Math.max(0, avail - ln.width);
        else if (align === 'center') x += Math.max(0, (avail - ln.width) / 2);
        this.sh.emit(page, ln, x, y + pad + (i - off) * lh, lh, size);
      }
    }
    const yt = fmt(PAGE_H - y);
    const yb = fmt(PAGE_H - y - h);
    const x0 = fmt(xs[0]);
    const x1 = fmt(xs[n]);
    let p = `q 0.5 w ${strokeOp(spec.border)} `;
    if (top) p += `${x0} ${yt} m ${x1} ${yt} l `;
    p += `${x0} ${yb} m ${x1} ${yb} l `;
    for (let j = 0; j <= n; j++) {
      const x = fmt(xs[j]);
      p += `${x} ${yt} m ${x} ${yb} l `;
    }
    page.fg.push(p + 'S Q');
  }

  /** Row(s) of stat tiles: [{label, value, color?, note?}]. */
  stats(b) {
    const items = Array.isArray(b.items) ? b.items.filter((x) => x != null) : [];
    if (!items.length) return;
    const per = Math.max(1, Math.min(items.length, Number(b.perRow) || 4));
    const gap = 8;
    const pad = 8;
    const tw = (this.w - gap * (per - 1)) / per;
    const sh = this.sh;
    for (let s = 0; s < items.length; s += per) {
      const row = items.slice(s, s + per).map((it) => {
        const t = typeof it === 'object' ? it : { label: '', value: it };
        const parts = [];
        for (const ln of sh.layout([{ text: t.label == null ? '' : String(t.label) }], tw - 2 * pad, 8, { color: '#5f6670' })) parts.push({ ln, lh: 8 * 1.35, size: 8 });
        parts.push({ ln: null, lh: 3, size: 0 });
        for (const ln of sh.layout([{ text: t.value == null ? '' : String(t.value), bold: true }], tw - 2 * pad, 17, { color: t.color || '#111111' })) parts.push({ ln, lh: 17 * 1.2, size: 17 });
        if (t.note != null && t.note !== '') {
          for (const ln of sh.layout([{ text: String(t.note) }], tw - 2 * pad, 7.5, { color: '#6b7280' })) parts.push({ ln, lh: 7.5 * 1.35, size: 7.5 });
        }
        return { parts, fill: t.fill || '#f7f8fa' };
      });
      const h = 2 * pad + Math.max(...row.map((t) => t.parts.reduce((a, p) => a + p.lh, 0)));
      this.ensure(h);
      row.forEach((t, j) => {
        const x = this.x + j * (tw + gap);
        this.page.under.push(`${fillOp(t.fill)} ${strokeOp('#e1e4e8')} 0.6 w ${fmt(x)} ${fmt(PAGE_H - this.y - h)} ${fmt(tw)} ${fmt(h)} re B`);
        let y = this.y + pad;
        for (const p of t.parts) {
          if (p.ln) sh.emit(this.page, p.ln, x + pad, y, p.lh, p.size);
          y += p.lh;
        }
      });
      this.y += h + (s + per < items.length ? gap : 0);
    }
    this.y += 10;
  }

  footers(footer, pageLabel) {
    const M = this.pages.length;
    const size = 7.5;
    const color = '#80868f';
    const sh = this.sh;
    const top = PAGE_H - FOOTER_BASELINE - sh.asc * size;
    this.pages.forEach((page, i) => {
      const ry = fmt(FOOTER_RULE);
      page.fg.push(`q 0.4 w ${strokeOp('#d5d8dc')} ${fmt(MARGIN)} ${ry} m ${fmt(PAGE_W - MARGIN)} ${ry} l S Q`);
      const right = sh.singleLine(pageLabel(i + 1, M), this.w / 2, size, { color });
      sh.emit(page, right, PAGE_W - MARGIN - right.width, top, size, size);
      if (footer != null && footer !== '') {
        const left = sh.singleLine(footer, this.w - right.width - 24, size, { color });
        sh.emit(page, left, MARGIN, top, size, size);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// PDF serialisation
// ---------------------------------------------------------------------------

function utf16Hex(s) {
  let h = 'FEFF';
  for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return '<' + h + '>';
}

function unicodeHex(cp) {
  if (cp < 0x10000) return cp.toString(16).padStart(4, '0').toUpperCase();
  const v = cp - 0x10000;
  return ((0xd800 + (v >> 10)).toString(16) + (0xdc00 + (v & 0x3ff)).toString(16)).toUpperCase();
}

function toUnicodeCMap(used) {
  const entries = [...used.entries()].sort((a, b) => a[0] - b[0]);
  let s = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
    '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    s += `${chunk.length} beginbfchar\n`;
    for (const [g, u] of chunk) s += `<${hex4(g).toUpperCase()}> <${unicodeHex(u)}>\n`;
    s += 'endbfchar\n';
  }
  return s + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
}

function widthsArray(font, gids) {
  const out = [];
  let i = 0;
  while (i < gids.length) {
    const start = gids[i];
    const ws = [font.w1000[start]];
    while (i + 1 < gids.length && gids[i + 1] === gids[i] + 1) {
      i++;
      ws.push(font.w1000[gids[i]]);
    }
    out.push(`${start} [${ws.join(' ')}]`);
    i++;
  }
  return out.join(' ');
}

function subsetTag(name, gids) {
  const h = crypto.createHash('md5').update(name).update(Uint32Array.from(gids)).digest();
  let t = '';
  for (let i = 0; i < 6; i++) t += String.fromCharCode(65 + (h[i] % 26));
  return t;
}

function pdfDate(d) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function writePdf(layout, shaper, opts) {
  const objects = [];   // index = object number; value = string | Buffer
  let n = 0;
  const alloc = () => ++n;
  const stream = (dict, raw, compress = true) => {
    const data = compress ? zlib.deflateSync(raw, { level: 6 }) : raw;
    const d = `<< ${dict ? dict + ' ' : ''}/Length ${data.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`;
    return Buffer.concat([Buffer.from(d, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
  };

  const catalogId = alloc();
  const pagesId = alloc();
  const infoId = alloc();
  const resId = alloc();

  const fontRefs = [];
  shaper.uses.forEach((use, idx) => {
    if (!use.used.size) return;
    const font = use.font;
    const gids = [...use.used.keys()].sort((a, b) => a - b);
    const name = `${subsetTag(font.psName, gids)}+${font.psName}`;
    const sub = font.subset(gids);
    const s = 1000 / font.unitsPerEm;
    const fileId = alloc();
    const descId = alloc();
    const cidId = alloc();
    const tuId = alloc();
    const t0Id = alloc();
    objects[fileId] = stream(`/Length1 ${sub.length}`, sub);
    const flags = 4 | (font.isFixedPitch ? 1 : 0) | (font.italicAngle ? 64 : 0);
    const stemV = Math.round(10 + (220 * Math.max(0, font.weight - 50)) / 900);
    objects[descId] = `<< /Type /FontDescriptor /FontName /${name} /Flags ${flags} ` +
      `/FontBBox [${font.bbox.map((v) => Math.round(v * s)).join(' ')}] /ItalicAngle ${fmt(font.italicAngle)} ` +
      `/Ascent ${Math.round(font.ascender * s)} /Descent ${Math.round(font.descender * s)} ` +
      `/CapHeight ${Math.round(font.capHeight * s)} /StemV ${stemV} /FontWeight ${font.weight} /FontFile2 ${fileId} 0 R >>`;
    objects[cidId] = `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} ` +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ' +
      `/FontDescriptor ${descId} 0 R /DW 1000 /W [${widthsArray(font, gids)}] /CIDToGIDMap /Identity >>`;
    objects[tuId] = stream('', Buffer.from(toUnicodeCMap(use.used), 'latin1'));
    objects[t0Id] = `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H ` +
      `/DescendantFonts [${cidId} 0 R] /ToUnicode ${tuId} 0 R >>`;
    fontRefs.push(`/F${idx + 1} ${t0Id} 0 R`);
  });
  objects[resId] = `<< /Font << ${fontRefs.join(' ')} >> /ProcSet [/PDF /Text] >>`;

  const kids = [];
  for (const page of layout.pages) {
    const pid = alloc();
    const cid = alloc();
    let content = '';
    if (page.under.length) content += 'q\n' + page.under.join('\n') + '\nQ\n';
    if (page.hl.length) content += 'q\n' + page.hl.join('\n') + '\nQ\n';
    content += page.fg.join('\n') + '\n';
    objects[cid] = stream('', Buffer.from(content, 'latin1'));
    objects[pid] = `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources ${resId} 0 R /Contents ${cid} 0 R >>`;
    kids.push(`${pid} 0 R`);
  }
  objects[pagesId] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  objects[catalogId] = `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (${String(opts.lang || 'ko-KR').replace(/[^A-Za-z0-9-]/g, '') || 'ko-KR'}) /ViewerPreferences << /DisplayDocTitle true >> >>`;

  const date = opts.date instanceof Date && !isNaN(opts.date) ? opts.date : new Date();
  let info = `<< /Producer (AgentTA pdf.js) /CreationDate (${pdfDate(date)})`;
  if (opts.title != null && opts.title !== '') info += ` /Title ${utf16Hex(String(opts.title))}`;
  if (opts.author != null && opts.author !== '') info += ` /Author ${utf16Hex(String(opts.author))}`;
  if (opts.subject != null && opts.subject !== '') info += ` /Subject ${utf16Hex(String(opts.subject))}`;
  objects[infoId] = info + ' >>';

  const chunks = [];
  let offset = 0;
  const push = (x) => {
    const b = typeof x === 'string' ? Buffer.from(x, 'latin1') : x;
    chunks.push(b);
    offset += b.length;
  };
  push(Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1'));
  const offsets = [0];
  for (let i = 1; i <= n; i++) {
    offsets[i] = offset;
    push(`${i} 0 obj\n`);
    push(objects[i]);
    push('\nendobj\n');
  }
  const xref = offset;
  const lines = [`xref\n0 ${n + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= n; i++) lines.push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  push(lines.join(''));
  const id = crypto.createHash('md5');
  for (const c of chunks) id.update(c);
  const idHex = id.digest('hex');
  push(`trailer\n<< /Size ${n + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R /ID [<${idHex}> <${idHex}>] >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks, offset);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Render a report to a PDF Buffer (A4 portrait).
 *
 * opts:
 *   title     document Info /Title
 *   footer    left footer text (right footer: page label, default 'N / M')
 *   pageLabel optional (n, total) => string for the right footer
 *   author, subject, lang ('ko-KR'), date (Date, for CreationDate)
 *   fonts     optional { regular, bold } TrueType paths (defaults: bundled NanumGothic)
 *   blocks    array of:
 *     { type: 'h1' | 'h2' | 'p', text | runs, size?, color? }
 *         runs: [{ text, bold?, highlight?: true | '#rrggbb', color? }]
 *     { type: 'kv', rows: [[key, value], ...], fontSize? }
 *     { type: 'table', columns: [{ title, width (relative), align?, bold?, fill? }],
 *       rows: [[cell, ...] | { cells, fill }], fontSize? (9), header? (true) }
 *         cell: string | number | boolean | null | { text | runs, fill?, align? }
 *     { type: 'box', text | runs, label?, fill? ('#e8f5e9'), labelColor?, size? }
 *     { type: 'code', text, size? }
 *     { type: 'stats', items: [{ label, value, color?, note? }], perRow? (4) }
 *     { type: 'pagebreak' }   { type: 'spacer', height }
 */
function renderPdf(opts = {}) {
  const fonts = opts.fonts || {};
  const regular = loadFont(fonts.regular || DEFAULT_FONTS.regular);
  const bold = fonts.bold === null ? null : loadFont(fonts.bold || DEFAULT_FONTS.bold);
  const shaper = new Shaper(regular, bold);
  const layout = new Layout(shaper);
  for (const b of Array.isArray(opts.blocks) ? opts.blocks : []) layout.block(b);
  const pageLabel = typeof opts.pageLabel === 'function' ? opts.pageLabel : (i, m) => `${i} / ${m}`;
  layout.footers(opts.footer, pageLabel);
  return writePdf(layout, shaper, opts);
}

/** Hex glyph-id string the renderer emits for `text` (used by tests). */
function textToGlyphHex(text, { bold = false, fonts = {} } = {}) {
  const regular = loadFont(fonts.regular || DEFAULT_FONTS.regular);
  const b = fonts.bold === null ? null : loadFont(fonts.bold || DEFAULT_FONTS.bold);
  const sh = new Shaper(regular, b);
  return sh.shape([{ text, bold }], 10, {}).flat().map((it) => hex4(it.gi.g)).join('');
}

module.exports = { renderPdf, textToGlyphHex, PAGE_W, PAGE_H, TTFont, loadFont };
