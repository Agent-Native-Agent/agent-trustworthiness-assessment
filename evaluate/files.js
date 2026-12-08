'use strict';
// evaluate/files.js — 운영자 파일함(/ana › Work › 파일함). 업체 계정은 닿지 못한다(라우트에서 운영자만 통과).
// 큰 파일(파일당 1GB까지)은 조각으로 나눠 올린다. 앞단 Cloudflare가 요청 하나를 100MB로 막기 때문이다.
//  · 시작  POST   /ops/files {name, size, last_modified, note}
//          같은 사람이 같은 이름·크기·수정 시각으로 올리다 끊긴 파일이 있으면, 새로 만들지 않고 받은 데까지 이어 받는다.
//  · 조각  PUT    /ops/files/:id/chunk?offset=N  (본문 = 바이트, x-chunk-sha256 = 그 조각의 SHA-256)
//          offset이 지금까지 받은 양과 다르면 409와 received를 돌려준다. 브라우저는 그 위치부터 다시 보낸다.
//  · 마침  POST   /ops/files/:id/complete → 전체 SHA-256을 계산하고 '올리는 중'을 '보관'으로 바꾼다
//  · 목록 · 받기(이어 받기 Range) · 메모 · 삭제
// 저장 위치: <dataDir>/files/<id>/<원래 이름>(에이전트가 이 경로로 바로 읽는다). 올리는 중: <dataDir>/files/.part/<id>
// 디스크: 남은 공간 − 다른 올리는 중 파일의 남은 양 − 여유(512MB)가 이 파일 크기 이상일 때만 시작한다.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const GB = 1024 ** 3, MB = 1024 ** 2;
const DEFAULTS = { max: 1 * GB, chunk: 8 * MB, chunkMax: 16 * MB, reserve: 512 * MB, stale: 48 * 3600 * 1000 };

const fmtB = (n) => (n >= GB ? `${(n / GB).toFixed(n % GB ? 2 : 0)}GB` : n >= MB ? `${(n / MB).toFixed(1)}MB` : n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`);

// 파일 이름: 경로 성분·제어 문자·방향 바꿈 문자를 빼고, 앞의 점을 떼고, 200바이트(UTF-8) 안으로 줄인다(확장자는 남긴다)
function cleanName(n) {
  let s = String(n == null ? '' : n).normalize('NFC').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  s = s.split(/[\\/]/).pop().trim().replace(/^\.+/, '').trim();
  if (Buffer.byteLength(s) > 200) {
    const ext = path.extname(s).slice(0, 20); let base = s.slice(0, s.length - ext.length);
    while (base && Buffer.byteLength(base + ext) > 200) base = base.slice(0, -1);
    s = base + ext;
  }
  return s;
}

function createFiles(store, { dataDir, HttpError, limits = {}, freeBytes } = {}) {
  const L = { ...DEFAULTS, ...limits };
  const ROOT = path.join(dataDir, 'files'), PART = path.join(ROOT, '.part');
  fs.mkdirSync(PART, { recursive: true, mode: 0o700 });
  store.db.exec(`CREATE TABLE IF NOT EXISTS op_files (id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, sha256 TEXT, note TEXT, by TEXT, last_modified INTEGER, created_at INTEGER, updated_at INTEGER, completed_at INTEGER);
    CREATE INDEX IF NOT EXISTS op_files_status ON op_files(status, updated_at);`);
  const free = freeBytes || (() => { const s = fs.statfsSync(ROOT); return Number(s.bavail) * Number(s.bsize); });
  const busy = new Set();   // 같은 파일에 조각이 동시에 들어오면 하나만 받는다
  const NF = () => new HttpError(404, '파일을 찾을 수 없음');
  const partOf = (id) => path.join(PART, id);
  const pathOf = (f) => path.join(ROOT, f.id, f.name);
  const row = (id) => store.get('SELECT * FROM op_files WHERE id=?', String(id || ''));
  const pending = () => store.get("SELECT COALESCE(SUM(size - received), 0) n FROM op_files WHERE status='uploading'").n;
  const view = (f) => f && ({ id: f.id, name: f.name, size: f.size, received: f.received, status: f.status, sha256: f.sha256 || null, note: f.note || '',
    by: f.by, last_modified: f.last_modified || null, created_at: f.created_at, updated_at: f.updated_at, completed_at: f.completed_at || null,
    path: f.status === 'ready' ? pathOf(f) : null, download: f.status === 'ready' ? `/api/eval/v1/ops/files/${f.id}/download` : null });

  // DB의 받은 양과 디스크의 조각 파일 길이를 맞춘다(서버가 쓰다 멈췄을 때). 더 긴 쪽을 잘라 짧은 쪽에 맞춘다
  function syncReceived(f) {
    const p = partOf(f.id); let len = 0;
    try { len = fs.statSync(p).size; } catch { fs.writeFileSync(p, '', { mode: 0o600 }); }
    let rec = f.received;
    if (len > rec) fs.truncateSync(p, rec);
    else if (len < rec) rec = len;
    if (rec !== f.received) { store.run('UPDATE op_files SET received=? WHERE id=?', rec, f.id); f.received = rec; }
    return rec;
  }
  // 이틀 넘게 이어지지 않은 올리기와 주인 없는 조각 파일을 지운다
  function sweep() {
    const old = store.all("SELECT id FROM op_files WHERE status='uploading' AND updated_at < ?", Date.now() - L.stale);
    for (const { id } of old) { try { fs.rmSync(partOf(id), { force: true }); } catch {} store.run('DELETE FROM op_files WHERE id=?', id); }
    try { for (const n of fs.readdirSync(PART)) if (!row(n)) fs.rmSync(path.join(PART, n), { force: true }); } catch {}
  }
  sweep();

  function disk() { const f = free(), p = pending(); return { free: f, pending: p, reserve: L.reserve, available: Math.max(0, f - p - L.reserve) }; }

  function list() {
    sweep();
    const files = store.all('SELECT * FROM op_files ORDER BY COALESCE(completed_at, created_at) DESC').map(view);
    const kept = files.filter((f) => f.status === 'ready');
    return { files, total: { count: kept.length, bytes: kept.reduce((a, f) => a + f.size, 0) }, limits: { max_bytes: L.max, chunk_bytes: L.chunk }, disk: disk() };
  }

  function start(email, body) {
    sweep();
    const name = cleanName(body.name);
    if (!name) throw new HttpError(422, '파일 이름 필요');
    const size = Number(body.size);
    if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(422, '파일 크기 오류');
    if (size === 0) throw new HttpError(422, '빈 파일은 업로드 불가');
    if (size > L.max) throw new HttpError(413, `파일 하나는 ${fmtB(L.max)}까지 업로드 가능(이 파일 ${fmtB(size)})`, { max_bytes: L.max });
    const lm = Number.isSafeInteger(Number(body.last_modified)) ? Number(body.last_modified) : 0;
    const note = String(body.note || '').trim().slice(0, 500);
    const prev = store.get("SELECT * FROM op_files WHERE status='uploading' AND by=? AND name=? AND size=? AND last_modified=? ORDER BY updated_at DESC LIMIT 1", email, name, size, lm);
    if (prev) {
      syncReceived(prev);
      if (note && note !== prev.note) store.run('UPDATE op_files SET note=? WHERE id=?', note, prev.id);
      return { ...view(row(prev.id)), chunk_size: L.chunk, resumed: true };
    }
    const d = disk();
    if (size > d.available) throw new HttpError(507, `서버 디스크 공간 부족 — 이 파일 ${fmtB(size)}, 현재 업로드 가능 크기 ${fmtB(d.available)}`, { disk: d });
    const id = store.newId('fil'), now = Date.now();
    fs.writeFileSync(partOf(id), '', { mode: 0o600 });
    store.run('INSERT INTO op_files (id, name, size, received, status, note, by, last_modified, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, name, size, 0, 'uploading', note, email, lm, now, now);
    return { ...view(row(id)), chunk_size: L.chunk, resumed: false };
  }

  async function putChunk(email, id, offset, buf, sha) {
    const f = row(id); if (!f) throw NF();
    if (f.status !== 'uploading') throw new HttpError(409, '이미 업로드 완료된 파일', { received: f.size });
    if (busy.has(f.id)) throw new HttpError(409, '이 파일의 다른 조각 수신 중', { received: f.received });
    busy.add(f.id);
    try {
      const received = syncReceived(f);
      const off = offset == null || String(offset).trim() === '' ? NaN : Number(offset);
      if (!Number.isSafeInteger(off) || off !== received) throw new HttpError(409, `수신 위치 불일치 — 서버는 ${received}바이트까지 수신`, { received });
      if (!buf.length) throw new HttpError(422, '빈 조각', { received });
      if (off + buf.length > f.size) throw new HttpError(422, '처음 알린 파일 크기보다 많이 전송됨', { received });
      if (sha) {
        const h = crypto.createHash('sha256').update(buf).digest('hex');
        if (h !== String(sha).trim().toLowerCase()) throw new HttpError(422, '전송 중 조각 변경됨(해시 불일치) · 같은 조각 재전송 필요', { received, retry: true });
      }
      const fh = await fsp.open(partOf(f.id), 'r+');
      try { await fh.write(buf, 0, buf.length, off); } finally { await fh.close(); }
      const rec = off + buf.length;
      store.run('UPDATE op_files SET received=?, updated_at=? WHERE id=?', rec, Date.now(), f.id);
      return { id: f.id, received: rec, size: f.size };
    } finally { busy.delete(f.id); }
  }

  async function complete(email, id) {
    const f = row(id); if (!f) throw NF();
    if (f.status === 'ready') return view(f);
    if (busy.has(f.id)) throw new HttpError(409, '이 파일의 조각 수신 중', { received: f.received });
    const received = syncReceived(f);
    if (received !== f.size) throw new HttpError(409, `아직 수신 미완료(${fmtB(received)} / ${fmtB(f.size)})`, { received });
    busy.add(f.id);
    try {
      const hash = crypto.createHash('sha256');
      await new Promise((res, rej) => fs.createReadStream(partOf(f.id)).on('data', (c) => hash.update(c)).on('end', res).on('error', rej));
      const sha = hash.digest('hex');
      await fsp.mkdir(path.join(ROOT, f.id), { recursive: true, mode: 0o700 });
      await fsp.rename(partOf(f.id), pathOf(f));
      const now = Date.now();
      store.run("UPDATE op_files SET status='ready', sha256=?, received=size, completed_at=?, updated_at=? WHERE id=?", sha, now, now, f.id);
      store.audit('', email, 'file.upload', f.name, { id: f.id, size: f.size, sha256: sha });
    } finally { busy.delete(f.id); }
    return view(row(f.id));
  }

  function setNote(email, id, body) {
    const f = row(id); if (!f) throw NF();
    store.run('UPDATE op_files SET note=?, updated_at=? WHERE id=?', String(body.note || '').trim().slice(0, 500), Date.now(), f.id);
    return view(row(f.id));
  }

  function remove(email, id) {
    const f = row(id); if (!f) throw NF();
    if (busy.has(f.id)) throw new HttpError(409, '이 파일의 조각 수신 중 · 잠시 뒤 재시도 필요');
    if (f.status === 'ready') fs.rmSync(path.join(ROOT, f.id), { recursive: true, force: true });
    else fs.rmSync(partOf(f.id), { force: true });
    store.run('DELETE FROM op_files WHERE id=?', f.id);
    if (f.status === 'ready') store.audit('', email, 'file.delete', f.name, { id: f.id, size: f.size });
    return { ok: true, id: f.id, name: f.name, status: f.status };
  }

  function download(id) {
    const f = row(id); if (!f || f.status !== 'ready') throw NF();
    const p = pathOf(f); let st; try { st = fs.statSync(p); } catch { throw NF(); }
    return { $path: p, name: f.name, size: st.size };
  }

  return { list, start, putChunk, complete, setNote, remove, download, disk, limits: L };
}

// 보관 파일 내려받기: attachment, 이어 받기(Range 한 구간), 캐시 안 함
function sendPath(req, res, { $path, name, size }) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const headers = { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  let startAt = 0, end = size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] || m[2])) {
    if (m[1]) { startAt = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
    else startAt = Math.max(0, size - Number(m[2]));
    if (startAt > end || startAt >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return; }
    code = 206; headers['content-range'] = `bytes ${startAt}-${end}/${size}`;
  }
  headers['content-length'] = size ? end - startAt + 1 : 0;
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || !size) { res.end(); return; }
  const rs = fs.createReadStream($path, { start: startAt, end });
  rs.on('error', () => res.destroy());
  res.on('close', () => rs.destroy());
  rs.pipe(res);
}

module.exports = { createFiles, sendPath, cleanName, fmtB, DEFAULTS };
