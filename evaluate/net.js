'use strict';
// evaluate/net.js — 고객이 적은 주소로 나가는 HTTP. 범용 프록시가 되지 않도록 서버에서 주소를 검사한다.
//  · http/https만, 클라우드 메타데이터 주소는 언제나 차단
//  · 사설망·루프백·링크로컬은 서비스 설정 '내부 연결 허용'에 적은 호스트·대역만
//  · 실제 연결에 쓰는 DNS 결과를 검사(lookup 훅) → DNS 재바인딩 방지, 리다이렉트도 매번 다시 검사
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');

const META_HOSTS = new Set(['metadata.google.internal', 'metadata', 'metadata.azure.com', 'instance-data', 'instance-data.ec2.internal']);
const META_IPS = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', 'fd00:ec2::254', '168.63.129.16']);

function v4int(ip) { return ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0; }
function inCidr4(ip, cidr) {
  const [base, bits] = cidr.split('/'); const n = Number(bits);
  const mask = n === 0 ? 0 : (~0 << (32 - n)) >>> 0;
  return (v4int(ip) & mask) === (v4int(base) & mask);
}
const PRIVATE4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4'];
function expand6(ip) {
  let s = ip.toLowerCase().split('%')[0];
  if (s.includes('.')) { const i = s.lastIndexOf(':'); const v4 = s.slice(i + 1).split('.').map(Number); s = s.slice(0, i + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16); }
  const [h, t] = s.split('::'); const head = h ? h.split(':') : [], tail = t != null && t !== '' ? t.split(':') : [];
  const fill = s.includes('::') ? Array(8 - head.length - tail.length).fill('0') : [];
  return [...head, ...fill, ...tail].map((x) => parseInt(x || '0', 16));
}
// 반환: 'public' | 'private' | 'meta'
function classify(ip) {
  if (META_IPS.has(ip)) return 'meta';
  if (net.isIPv4(ip)) return PRIVATE4.some((c) => inCidr4(ip, c)) ? 'private' : 'public';
  if (net.isIPv6(ip)) {
    const w = expand6(ip);
    const v4tail = `${w[6] >> 8}.${w[6] & 255}.${w[7] >> 8}.${w[7] & 255}`;
    if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return classify(v4tail);          // ::ffff:a.b.c.d
    if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return classify(v4tail);   // NAT64
    if (w.every((x) => x === 0) || (w.slice(0, 7).every((x) => x === 0) && w[7] === 1)) return 'private';
    if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xff00) === 0xff00) return 'private';
    if (w[0] === 0x2001 && w[1] === 0x0db8) return 'private';
    return 'public';
  }
  return 'private';
}
// 허용 목록 항목: 'host', 'host:port', '10.0.0.0/8', '127.0.0.1:9000'
function allowedBy(list, host, port, ip) {
  for (const raw of list || []) {
    const e = String(raw).trim().toLowerCase(); if (!e) continue;
    if (e.includes('/') && net.isIPv4(e.split('/')[0]) && ip && net.isIPv4(ip)) { if (inCidr4(ip, e)) return true; continue; }
    const m = e.match(/^\[?([^\]]+?)\]?(?::(\d+))?$/); if (!m) continue;
    const h = m[1], p = m[2];
    if ((h === host || (ip && h === ip)) && (!p || Number(p) === Number(port))) return true;
  }
  return false;
}
class BlockedUrl extends Error { constructor(msg) { super(msg); this.code = 'BLOCKED_URL'; } }

function checkUrl(u, policy) {
  let url; try { url = new URL(u); } catch { throw new BlockedUrl('주소 형식 오류'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new BlockedUrl(`허용되지 않은 프로토콜: ${url.protocol}`);
  if (url.username || url.password) throw new BlockedUrl('주소에 계정 정보 입력 불가(인증은 비밀 값으로)');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (META_HOSTS.has(host)) throw new BlockedUrl('클라우드 메타데이터 주소는 차단됨');
  const port = url.port || (url.protocol === 'https:' ? 443 : 80);
  if (net.isIP(host)) {
    const c = classify(host);
    if (c === 'meta') throw new BlockedUrl('클라우드 메타데이터 주소는 차단됨');
    if (c === 'private' && !allowedBy(policy && policy.allow_internal, host, port, host)) throw new BlockedUrl(`내부망 주소 ${host}는 서비스 설정의 '내부 연결 허용'에 없음`);
  }
  return { url, host, port };
}
function guardedLookup(host, port, policy) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return cb(err);
      for (const a of addrs) {
        const c = classify(a.address);
        if (c === 'meta') return cb(new BlockedUrl('클라우드 메타데이터 주소로 해석됨 — 차단'));
        if (c === 'private' && !allowedBy(policy && policy.allow_internal, host, port, a.address)) return cb(new BlockedUrl(`${hostname}이(가) 내부망 주소 ${a.address}로 해석됨 — 서비스 설정의 '내부 연결 허용'에 없음`));
      }
      if (options && options.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

// 결과: { status, headers, body(Buffer), url, ms }. 오류: e.code = BLOCKED_URL | TIMEOUT | ABORTED | TOO_LARGE | 소켓 코드, e.sent(요청이 나갔을 수 있는지)
function request(u, { method = 'POST', headers = {}, body = null, timeoutMs = 30000, signal = null, policy = {}, maxRedirects = 3, maxBytes = 20 * 1024 * 1024 } = {}) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let redirects = 0, settled = false;
    const done = (f, v) => { if (!settled) { settled = true; clearTimeout(timer); f(v); } };
    const timer = setTimeout(() => { cur && cur.destroy(Object.assign(new Error('시간 제한 초과'), { code: 'TIMEOUT', sent: true })); }, timeoutMs);
    let cur = null;
    const onAbort = () => { cur && cur.destroy(Object.assign(new Error('중지 요청으로 취소'), { code: 'ABORTED', sent: true })); done(reject, Object.assign(new Error('중지 요청으로 취소'), { code: 'ABORTED', sent: !!cur })); };
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
    const go = (target, m, b) => {
      let parsed; try { parsed = checkUrl(target, policy); } catch (e) { return done(reject, Object.assign(e, { sent: false })); }
      const lib = parsed.url.protocol === 'https:' ? https : http;
      const h = { ...headers }; if (b != null) h['content-length'] = Buffer.byteLength(b);
      let wrote = false;
      // 연결 시도 제한: 주소가 IPv4·IPv6 둘이면 Node는 250ms만 기다리고 다음 주소로 넘어간다 — 서버가 잠깐 바쁘면 정상 연결도 ETIMEDOUT이 되어(이 서버는 IPv6 경로 없음) 10초로(2026-12-09)
      cur = lib.request(parsed.url, { autoSelectFamilyAttemptTimeout: 10000, method: m, headers: h, lookup: guardedLookup(parsed.host, parsed.port, policy), agent: false }, (res) => {
        const loc = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc) {
          res.resume();
          if (++redirects > maxRedirects) return done(reject, Object.assign(new Error('리다이렉트가 너무 많음'), { code: 'REDIRECTS', sent: true }));
          const next = new URL(loc, parsed.url).toString();
          const keep = [307, 308].includes(res.statusCode);
          return go(next, keep ? m : 'GET', keep ? b : null);
        }
        const chunks = []; let n = 0;
        res.on('data', (c) => { n += c.length; if (n > maxBytes) { res.destroy(Object.assign(new Error('응답이 너무 큼'), { code: 'TOO_LARGE', sent: true })); return; } chunks.push(c); });
        res.on('end', () => done(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), url: parsed.url.toString(), ms: Date.now() - t0 }));
        res.on('error', (e) => done(reject, Object.assign(e, { sent: true })));
      });
      cur.on('error', (e) => { if (e.code === undefined && e instanceof BlockedUrl) e.code = 'BLOCKED_URL'; e.sent = e.sent ?? (wrote && !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'BLOCKED_URL'].includes(e.code)); done(reject, e); });
      cur.on('socket', (s) => s.on('connect', () => { wrote = true; }));
      if (b != null) cur.write(b);
      cur.end();
    };
    go(u, method, body);
  });
}

module.exports = { request, checkUrl, classify, allowedBy, BlockedUrl };
