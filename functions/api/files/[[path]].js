// Saved PDFs. The browser sends the file in small base64 chunks, so the server does almost no work (stays inside the free CPU limit).
import { json, fail, guard, HttpError, ensureSchema, requireUser, readJson, uid } from '../../_lib/auth.js';

const MAX_CHUNK = 1100000, MAX_CHUNKS = 40, name = s => String(s || 'document.pdf').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'document.pdf';
const quota = env => (Number(env.USER_QUOTA_MB) || 10) * 1048576;
const pub = f => ({ id: f.id, name: f.name, size: f.size, pages: f.pages, chunks: f.chunks, created: f.created_at, updated: f.updated_at });

export const onRequest = guard(async ({ request, env, params }) => {
  const u = await requireUser(env, request), d = await ensureSchema(env), seg = params.path || [], m = request.method, now = Date.now();
  d.prepare('DELETE FROM files WHERE user_id = ? AND status = 0 AND created_at < ?').bind(u.id, now - 3600000).run().catch(() => {});

  if (!seg.length) {
    if (m === 'GET') {
      const rows = (await d.prepare('SELECT * FROM files WHERE user_id = ? AND status = 1 ORDER BY updated_at DESC').bind(u.id).all()).results || [];
      const used = rows.reduce((a, f) => a + f.size, 0);
      return json(200, { files: rows.map(pub), used, quota: quota(env) });
    }
    if (m === 'POST') { // start an upload
      const b = await readJson(request), size = Math.floor(Number(b.size) || 0), chunks = Math.floor(Number(b.chunks) || 0);
      if (size <= 0 || chunks < 1 || chunks > MAX_CHUNKS) throw new HttpError(400, 'This PDF is too large to keep in your account. Download it instead.');
      const rows = (await d.prepare('SELECT id, size FROM files WHERE user_id = ? AND status = 1').bind(u.id).all()).results || [];
      const old = b.replaces ? rows.find(f => f.id === b.replaces) : null, used = rows.reduce((a, f) => a + f.size, 0) - (old ? old.size : 0);
      if (used + size > quota(env)) throw new HttpError(413, 'This would go over your account storage limit (10 MB). Remove a PDF from your account, or just download this one.');
      const id = uid(); await d.prepare('INSERT INTO files (id, user_id, name, size, pages, chunks, status, replaces, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)').bind(id, u.id, name(b.name), size, Math.floor(Number(b.pages) || 0), chunks, old ? old.id : null, now, now).run();
      return json(200, { id });
    }
    return fail(405, 'Method not allowed.');
  }

  const id = seg[0], f = await d.prepare('SELECT * FROM files WHERE id = ? AND user_id = ?').bind(id, u.id).first();
  if (!f) throw new HttpError(404, 'File not found.');

  if (seg[1] === 'chunk') {
    const i = Number(seg[2]); if (!Number.isInteger(i) || i < 0 || i >= f.chunks) throw new HttpError(400, 'Bad chunk.');
    if (m === 'PUT') {
      if (f.status !== 0) throw new HttpError(409, 'This upload is already finished.');
      const data = await request.text(); if (!data || data.length > MAX_CHUNK || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, 'Bad chunk data.');
      await d.prepare('INSERT OR REPLACE INTO file_chunks (file_id, idx, data) VALUES (?, ?, ?)').bind(id, i, data).run(); return json(200, { ok: true });
    }
    if (m === 'GET') {
      if (f.status !== 1) throw new HttpError(404, 'File not found.');
      const row = await d.prepare('SELECT data FROM file_chunks WHERE file_id = ? AND idx = ?').bind(id, i).first(); if (!row) throw new HttpError(404, 'File data is missing.');
      return new Response(row.data, { headers: { 'content-type': 'text/plain', 'cache-control': 'private, no-store' } });
    }
    return fail(405, 'Method not allowed.');
  }
  if (seg[1] === 'commit' && m === 'POST') {
    const n = (await d.prepare('SELECT COUNT(*) AS n FROM file_chunks WHERE file_id = ?').bind(id).first()).n;
    if (n !== f.chunks) throw new HttpError(400, 'Upload incomplete. Please try saving again.');
    const stmts = [d.prepare('UPDATE files SET status = 1, replaces = NULL, updated_at = ?, created_at = COALESCE((SELECT created_at FROM files WHERE id = ?), created_at) WHERE id = ?').bind(now, f.replaces || id, id)];
    if (f.replaces) stmts.push(d.prepare('DELETE FROM file_chunks WHERE file_id = ?').bind(f.replaces), d.prepare('DELETE FROM files WHERE id = ? AND user_id = ?').bind(f.replaces, u.id));
    await d.batch(stmts); return json(200, { file: pub({ ...f, status: 1, updated_at: now }) });
  }
  if (!seg[1]) {
    if (m === 'PATCH') { const b = await readJson(request); const nm = name(b.name); await d.prepare('UPDATE files SET name = ? WHERE id = ?').bind(nm, id).run(); return json(200, { file: pub({ ...f, name: nm }) }); }
    if (m === 'GET') return json(200, { file: pub(f) });
    if (m === 'DELETE') { await d.batch([d.prepare('DELETE FROM file_chunks WHERE file_id = ?').bind(id), d.prepare('DELETE FROM files WHERE id = ?').bind(id)]); return json(200, { ok: true }); }
  }
  return fail(404, 'Not found.');
});
