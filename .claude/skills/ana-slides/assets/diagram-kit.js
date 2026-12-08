// diagram-kit.js — ANA 이론 슬라이드 다이어그램 도구 (anahub.io site-diagrams.js 에서 뽑아 낸 독립 실행판)
// 사용: <script src="diagram-kit.js"></script> 뒤에 그림 파일에서
//   DK.def('myId', (K) => { K.id('my'); let s = '', w = ''; ... return K.R('my', s + w, '대체 글'); });
//   → window.SITE_DIAGRAMS.myId() 가 완전한 <svg> 문자열을 돌려준다(slide-kit.css 의 색 토큰을 쓴다).
// 헬퍼(아래 정의): T 글 · B 상자 · P 알약 · C 원(행위자) · F 점선 묶음 틀 · N 번호 표식 · D 파일 · CB 체크 상자
//   A/Q 옛 화살표(marker) · W 새 연결선(변 가운데 → 변 가운데, 직선/곡선/via, 삼각 머리) · ep 변의 점
//   bx/bc 도형 객체 · BB 도형 객체로 상자 · chips/chipsC 칩 줄 · lbl 작은 이름표 · R 1200×540 캔버스 · S 임의 크기 캔버스
(function () {
  'use strict';

  // ---------- 공통 도구 ----------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rd = (n) => Math.round(n * 10) / 10;
  // 글자 폭 추정(최소 13px 이상에서 상자 안에 들도록 글꼴을 줄일 때만 쓴다)
  function tw(s, fs, bold) {
    let w = 0;
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      if (c >= 0x2e80) w += 1.0;
      else if (/[A-Z@#%&]/.test(ch)) w += 0.66;
      else if (/[mwMW]/.test(ch)) w += 0.82;
      else if (/[ilj.,:;'|!\s()\[\]]/.test(ch)) w += 0.3;
      else w += 0.56;
    }
    return w * fs * (bold ? 1.06 : 1);
  }
  const pick = (D, lang) => Object.assign({}, D.ko, D[lang] || {});

  let ID = 'd';
  // 글: (x, y)는 글 덩어리의 세로 가운데. o: fs, b(굵게), c(색 클래스), a(start|middle|end), max(최대 폭), lh
  function T(x, y, s, o = {}) {
    const fs0 = o.fs || 14, lines = String(s).split('\n');
    let fs = fs0;
    if (o.max) {
      const mw = Math.max(...lines.map((l) => tw(l, fs0, o.b)));
      if (mw > o.max) fs = Math.max(13, Math.floor((fs0 * o.max) / mw * 10) / 10);
    }
    const lh = fs * (o.lh || 1.3);
    const y0 = y - ((lines.length - 1) * lh) / 2 + fs * 0.36;
    const anchor = o.a === 'start' ? 'start' : o.a === 'end' ? 'end' : 'middle';
    return `<text x="${rd(x)}" y="${rd(y0)}" class="${o.c || 't'}${o.halo === false ? '' : ' hl'}" font-size="${fs}" text-anchor="${anchor}"${o.b ? ' font-weight="700"' : ''}>` +
      lines.map((l, i) => `<tspan x="${rd(x)}"${i ? ` dy="${rd(lh)}"` : ''}>${esc(l)}</tspan>`).join('') + '</text>';
  }
  const TC = { s: 't', m: 't', a: 'ta', n: 'tn', g: 't', c: 't', r: 't', o: 'to', k: 'tn' };
  const SC = { s: 'ts', m: 'ts', a: 'ts', n: 'tn2', g: 'ts', c: 'ts', r: 'ts', o: 'ts', k: 'tn2' };
  // 상자: tone s(기본) m(옅음) a(강조 파랑) n(네이비) g(초록) c(청록) r(빨강) o(금색) k(터미널)
  function B(x, y, w, h, o = {}) {
    const tone = o.tone || 's';
    let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.r ?? 10}" class="b${tone}${o.dash ? ' dsh' : ''}"/>`;
    if (o.title != null) {
      const tf = o.fs || 15, sf = o.sfs || 13;
      const tl = String(o.title).split('\n').length, sl = o.sub ? String(o.sub).split('\n').length : 0;
      const th = tl * tf * 1.28, sh = sl * sf * 1.3, gap = sl ? 5 : 0;
      const top = y + h / 2 - (th + gap + sh) / 2 + (o.dy || 0);
      s += T(x + w / 2, top + th / 2, o.title, { fs: tf, b: o.bold !== false, c: o.tc || TC[tone], max: w - 14, halo: false });
      if (sl) s += T(x + w / 2, top + th + gap + sh / 2, o.sub, { fs: sf, c: o.sc || SC[tone], max: w - 12, halo: false });
    }
    return s;
  }
  // 알약(칩) 모양
  const P = (x, y, w, h, t, tone, o = {}) => B(x, y, w, h, Object.assign({ tone, title: t, r: h / 2, fs: 13, bold: o.bold ?? false }, o));
  // 원(행위자)
  function C(cx, cy, r, title, sub, tone = 'n') {
    let s = `<circle cx="${cx}" cy="${cy}" r="${r}" class="b${tone}"/>`;
    const tc = TC[tone], sc = SC[tone];
    if (sub) { s += T(cx, cy - 9, title, { fs: 15, b: true, c: tc, max: r * 1.8, halo: false }) + T(cx, cy + 12, sub, { fs: 13, c: sc, max: r * 1.8, halo: false }); }
    else s += T(cx, cy, title, { fs: 15, b: true, c: tc, max: r * 1.8, halo: false });
    return s;
  }
  // 화살표: pts = [[x,y],…], k = n(회색) a(파랑) c(청록) g(초록) r(빨강) o(금색)
  function A(pts, o = {}) {
    const k = o.k || 'n';
    const d = 'M' + pts.map((p) => p.join(' ')).join(' L');
    return `<path d="${d}" class="l${k}${o.dash ? ' dsh' : ''}"${o.end === false ? '' : ` marker-end="url(#${ID}-m${k})"`}${o.both ? ` marker-start="url(#${ID}-m${k})"` : ''}/>`;
  }
  // 곡선 화살표
  function Q(d, o = {}) {
    const k = o.k || 'n';
    return `<path d="${d}" class="l${k}${o.dash ? ' dsh' : ''}" marker-end="url(#${ID}-m${k})"${o.both ? ` marker-start="url(#${ID}-m${k})"` : ''}/>`;
  }
  // 점선 묶음 틀 + 왼쪽 위 이름
  function F(x, y, w, h, label, k = 'o', o = {}) {
    let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.r ?? 14}" class="f${k}"/>`;
    if (label) s += T(x + 14, y + 20, label, { a: 'start', b: true, fs: o.fs || 14, c: o.c || ({ o: 'to', a: 'ta', c: 'ta', g: 'tg', n: 'ts' }[k]), max: o.max });
    return s;
  }
  // 번호 표식 ①②③
  const N = (x, y, n, k = 'a') => `<circle cx="${x}" cy="${y}" r="11" class="nb${k}"/>` + T(x, y, n, { fs: 13, b: true, c: k === 'o' ? 'tno' : 'tn', halo: false });
  // 파일(모서리 접힌 문서)
  function D(x, y, w, h, title, sub, tone = 's') {
    const f = 12;
    return `<path d="M${x} ${y + 6} Q${x} ${y} ${x + 6} ${y} L${x + w - f} ${y} L${x + w} ${y + f} L${x + w} ${y + h - 6} Q${x + w} ${y + h} ${x + w - 6} ${y + h} L${x + 6} ${y + h} Q${x} ${y + h} ${x} ${y + h - 6} Z" class="b${tone}"/>` +
      `<path d="M${x + w - f} ${y} L${x + w - f} ${y + f} L${x + w} ${y + f}" class="ln0"/>` +
      B(x, y, w, h, { tone: 'x', title, sub, fs: 14 }).replace(/^<rect[^>]*\/>/, '');
  }
  // 체크 상자
  const CB = (x, y, on) => `<rect x="${x}" y="${y}" width="14" height="14" rx="3" class="${on ? 'cbon' : 'cb'}"/>` + (on ? `<path d="M${x + 3} ${y + 7.5} L${x + 6} ${y + 10.5} L${x + 11} ${y + 4}" class="ck"/>` : '');

  const STYLE = `
.sdg text{font-family:inherit}
.sdg{--sd-gold:#94650F;--sd-gold-bg:color-mix(in srgb,#E3A21A 13%,var(--surface))}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .sdg{--sd-gold:#F2C24A;--sd-gold-bg:color-mix(in srgb,#F2C24A 12%,var(--surface))}}
:root[data-theme="dark"] .sdg{--sd-gold:#F2C24A;--sd-gold-bg:color-mix(in srgb,#F2C24A 12%,var(--surface))}
.sdg .t{fill:var(--text)}.sdg .ts{fill:var(--text-sub)}.sdg .tw{fill:var(--text-weak)}
.sdg .ta{fill:var(--acc-text)}.sdg .tg{fill:var(--ok)}.sdg .tr{fill:var(--heart)}.sdg .to{fill:var(--sd-gold)}
.sdg .tn{fill:#fff}.sdg .tn2{fill:#fff;fill-opacity:.8}.sdg .tno{fill:#1b1403}
.sdg .hl{paint-order:stroke;stroke:var(--surface);stroke-width:4px;stroke-linejoin:round}
.sdg .bs{fill:var(--surface);stroke:var(--text-weak);stroke-opacity:.6;stroke-width:1.5}
.sdg .bm{fill:var(--surface-2);stroke:var(--line);stroke-width:1.5}
.sdg .ba{fill:var(--acc-weak);stroke:var(--acc);stroke-width:2}
.sdg .bn{fill:var(--navy-1);stroke:var(--cyan);stroke-width:2}
.sdg .bg{fill:var(--surface);stroke:var(--ok);stroke-width:2}
.sdg .bc{fill:var(--surface);stroke:var(--cyan);stroke-width:2}
.sdg .br{fill:var(--surface);stroke:var(--heart);stroke-width:2}
.sdg .bo{fill:var(--sd-gold-bg);stroke:var(--sd-gold);stroke-width:2}
.sdg .bk{fill:var(--navy-1);stroke:var(--navy-2);stroke-width:1.5}
.sdg .bx{fill:none;stroke:none}
.sdg .bacc{fill:var(--acc);stroke:none}
.sdg .dsh{stroke-dasharray:6 5}
.sdg .ln,.sdg .ln0{fill:none;stroke:var(--text-weak);stroke-width:1.6}
.sdg .la{fill:none;stroke:var(--acc);stroke-width:2.2}
.sdg .lc{fill:none;stroke:var(--cyan);stroke-width:2.4}
.sdg .lg{fill:none;stroke:var(--ok);stroke-width:2.4}
.sdg .lr{fill:none;stroke:var(--heart);stroke-width:2.2}
.sdg .lo{fill:none;stroke:var(--sd-gold);stroke-width:2.4}
.sdg .fo{fill:none;stroke:var(--sd-gold);stroke-width:1.8;stroke-dasharray:8 6}
.sdg .fa{fill:none;stroke:var(--acc);stroke-width:1.6;stroke-dasharray:7 6}
.sdg .fc{fill:none;stroke:var(--cyan);stroke-width:1.6;stroke-dasharray:6 5}
.sdg .fg{fill:none;stroke:var(--ok);stroke-width:1.6;stroke-dasharray:7 6}
.sdg .fn{fill:none;stroke:var(--text-weak);stroke-width:1.4;stroke-dasharray:6 5}
.sdg .nba{fill:var(--acc)}.sdg .nbo{fill:var(--sd-gold)}.sdg .nbg{fill:var(--ok)}
.sdg .mn{fill:var(--text-weak)}.sdg .ma{fill:var(--acc)}.sdg .mc{fill:var(--cyan)}.sdg .mg{fill:var(--ok)}.sdg .mr{fill:var(--heart)}.sdg .mo{fill:var(--sd-gold)}
.sdg .cb{fill:var(--surface);stroke:var(--text-weak);stroke-width:1.5}.sdg .cbon{fill:var(--ok);stroke:var(--ok);stroke-width:1.5}
.sdg .ck{fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.sdg .pen{fill:none;stroke-width:5;stroke-linecap:round}.sdg .penw{fill:none;stroke:#fff;stroke-width:9;stroke-linecap:round}
.sdg .dot{stroke:#fff;stroke-width:2}
.sdg .sel{fill:var(--acc-weak);stroke:var(--acc);stroke-width:2;stroke-dasharray:5 4}
.sdg .cur{fill:var(--text);stroke:var(--surface);stroke-width:1.5}
`;
  function S(id, w, h, aria, body) {
    const mk = ['n', 'a', 'c', 'g', 'r', 'o'].map((k) =>
      `<marker id="${id}-m${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0.5 L10 5 L0 9.5 z" class="m${k}"/></marker>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" class="sdg sdg-${id}" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(aria)}" style="font-family:inherit"><defs>${mk}</defs><style>${STYLE}</style>${body}</svg>`;
  }

  const RW = 1200, RH = 540;
  const cwid = (arr, fs, bold) => arr.reduce((a, t) => a + Math.ceil(tw(t, fs, bold)) + 26, 0);
  function chips(x, y, arr, tone, o = {}) {
    const h = o.h || 30, fs = o.fs || 14, g = o.g ?? 8; let s = '', cx = x;
    for (const t of arr) { const w = Math.ceil(tw(t, fs, o.bold)) + 26; s += P(cx, y, w, h, t, tone, { fs, bold: !!o.bold }); if (o.cross) s += `<path d="M${cx + 6} ${y + h / 2} L${cx + w - 6} ${y + h / 2}" class="lr"/>`; cx += w + g; }
    return s;
  }
  const chipsC = (cx, y, arr, tone, o = {}) => chips(cx - (cwid(arr, o.fs || 14, o.bold) + (arr.length - 1) * (o.g ?? 8)) / 2, y, arr, tone, o);
  const lbl = (x, y, s, o = {}) => T(x, y, s, Object.assign({ fs: 13, c: 'ts' }, o));
  const R = (id, body, aria, h) => S(id, RW, h || RH, aria, body);
  // 도형 객체와 그리기
  const bx = (x, y, w, h) => ({ x, y, w, h });
  const bc = (cx, cy, r) => ({ x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, cx, cy, r });
  const BB = (b, o) => B(b.x, b.y, b.w, b.h, o);
  // 변의 한 점: side l|r|t|b, k = 변을 따라 0~1(기본 0.5) → [x, y, nx, ny](밖을 향한 법선)
  function ep(b, side, k = 0.5) {
    if (b.r && k !== 0.5) { // 원: 변 대신 각도(side 방향 ± k)
      const base = { r: 0, b: 90, l: 180, t: 270 }[side], ang = (base + (k - 0.5) * 120) * Math.PI / 180;
      const nx = Math.cos(ang), ny = Math.sin(ang); return [b.cx + nx * b.r, b.cy + ny * b.r, nx, ny];
    }
    if (side === 'l') return [b.x, b.y + b.h * k, -1, 0];
    if (side === 'r') return [b.x + b.w, b.y + b.h * k, 1, 0];
    if (side === 't') return [b.x + b.w * k, b.y, 0, -1];
    return [b.x + b.w * k, b.y + b.h, 0, 1];
  }
  const MK = { n: 'ts', a: 'ta', c: 'ta', g: 'tg', r: 'tr', o: 'to' };
  // 연결선: a, b = 도형(+ sa/sb 변) 또는 [x, y, nx, ny]. o: k(색) dash both ka kb c(곡률) via([[x,y]…] 꺾은선) t(이름표) tx ty(이름표 위치 보정) ta(정렬)
  function W(a, sa, b, sb, o = {}) {
    const P1 = Array.isArray(a) ? a : ep(a, sa, o.ka ?? 0.5), P2 = Array.isArray(b) ? b : ep(b, sb, o.kb ?? 0.5);
    const g1 = o.both ? 2 : 2, g2 = 2;
    const p1 = [P1[0] + P1[2] * g1, P1[1] + P1[3] * g1], p2 = [P2[0] + P2[2] * g2, P2[1] + P2[3] * g2];
    let d, mid;
    if (o.via) {
      const pts = [p1, ...o.via, p2]; d = 'M' + pts.map((p) => `${rd(p[0])} ${rd(p[1])}`).join(' L');
      const m = o.via[Math.floor((o.via.length - 1) / 2)], n2 = o.via[Math.floor((o.via.length - 1) / 2) + 1] || p2; mid = [(m[0] + n2[0]) / 2, (m[1] + n2[1]) / 2];
    } else {
      const straight = Math.abs(P1[2] + P2[2]) < 1e-6 && Math.abs(P1[3] + P2[3]) < 1e-6 && (P1[2] ? Math.abs(p1[1] - p2[1]) < 0.5 : Math.abs(p1[0] - p2[0]) < 0.5);
      if (straight) { d = `M${rd(p1[0])} ${rd(p1[1])} L${rd(p2[0])} ${rd(p2[1])}`; mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]; }
      else {
        const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), c = o.c ?? Math.max(28, dist * 0.42);
        const c1 = [p1[0] + P1[2] * c, p1[1] + P1[3] * c], c2 = [p2[0] + P2[2] * c, p2[1] + P2[3] * c];
        d = `M${rd(p1[0])} ${rd(p1[1])} C${rd(c1[0])} ${rd(c1[1])} ${rd(c2[0])} ${rd(c2[1])} ${rd(p2[0])} ${rd(p2[1])}`;
        mid = [(p1[0] + 3 * c1[0] + 3 * c2[0] + p2[0]) / 8, (p1[1] + 3 * c1[1] + 3 * c2[1] + p2[1]) / 8];
      }
    }
    const k = o.k || 'n';
    // 화살 머리는 marker 대신 작은 삼각형(길이 11 · 폭 9)으로 그리고, 선은 머리 밑동에서 끝낸다 — 머리·몸통·꼬리가 또렷하게
    const HL = 11, HW = 4.6;
    const pts2 = d.replace(/[MLC]/g, ' ').trim().split(/\s+/).map(Number), xy = []; for (let i = 0; i < pts2.length; i += 2) xy.push([pts2[i], pts2[i + 1]]);
    const head = (tip, from) => { let dx = tip[0] - from[0], dy = tip[1] - from[1]; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L; const bx0 = tip[0] - dx * HL, by0 = tip[1] - dy * HL;
      return { base: [bx0, by0], poly: `<path d="M${rd(tip[0])} ${rd(tip[1])} L${rd(bx0 - dy * HW)} ${rd(by0 + dx * HW)} L${rd(bx0 + dy * HW)} ${rd(by0 - dx * HW)} Z" class="m${k}"/>` }; };
    const hE = head(xy[xy.length - 1], xy[xy.length - 2]); xy[xy.length - 1] = hE.base; let heads = hE.poly;
    if (o.both) { const hS = head(xy[0], xy[1]); xy[0] = hS.base; heads += hS.poly; }
    const isC = /C/.test(d); d = 'M' + rd(xy[0][0]) + ' ' + rd(xy[0][1]) + (isC ? ' C' + xy.slice(1).map((p) => rd(p[0]) + ' ' + rd(p[1])).join(' ') : xy.slice(1).map((p) => ' L' + rd(p[0]) + ' ' + rd(p[1])).join(''));
    let s = `<path d="${d}" class="l${k}${o.dash ? ' dsh' : ''}" stroke-linejoin="round"/>` + heads;
    if (o.t) s += T(mid[0] + (o.tx || 0), mid[1] + (o.ty ?? -12), o.t, { fs: o.fs || 13, b: true, c: MK[k], a: o.ta });
    return s;
  }

  const setId = (v) => { ID = v; };
  const K = { T, B, P, C, A, Q, F, N, D, CB, S, R, W, ep, MK, TC, SC, cwid, bx, bc, BB, chips, chipsC, lbl, tw, rd, esc, RW, RH, id: setId, get ID() { return ID; } };
  window.DK = K;
  window.SITE_DIAGRAMS = window.SITE_DIAGRAMS || {};
  // 그림 등록: fn(K) 가 <svg> 문자열을 돌려준다
  K.def = (name, fn) => { window.SITE_DIAGRAMS[name] = (lang) => fn(K, lang); };
  // 페이지 CSS 없이 SVG 파일 하나로 내보낼 때: 색 토큰(라이트)을 SVG 안에 넣는다
  K.standalone = (svg) => svg.replace('<style>', '<style>.sdg{--bg:#F5F7FA;--surface:#FFFFFF;--surface-2:#F0F3F7;--text:#131A24;--text-sub:#46505E;--text-weak:#6B7684;--line:#E3E7EC;--acc:#2F6BD8;--acc-weak:#E8F0FD;--acc-text:#1F55B8;--cyan:#35B6E8;--navy-1:#122B52;--navy-2:#2A5FB8;--heart:#E5484D;--ok:#1A9E5B;font-family:Pretendard,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}');
})();
