// AI chat history per user: start new chats, reopen old ones and keep talking.
import { json, fail, guard, HttpError, ensureSchema, requireUser, readJson } from '../../_lib/auth.js';

const MAX_BYTES = 1500000, MAX_CHATS = 200;
const cap = msgs => { // keep the most recent messages that fit in one database row
  let out = msgs.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 40000) })).filter(m => m.content);
  while (out.length > 1 && JSON.stringify(out).length > MAX_BYTES) out = out.slice(2);
  return out;
};

export const onRequest = guard(async ({ request, env, params }) => {
  const u = await requireUser(env, request), d = await ensureSchema(env), seg = params.path || [], m = request.method, now = Date.now();
  if (!seg.length) {
    if (m !== 'GET') return fail(405, 'Method not allowed.');
    const rows = (await d.prepare('SELECT id, title, updated_at FROM chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?').bind(u.id, MAX_CHATS).all()).results || [];
    return json(200, { chats: rows.map(r => ({ id: r.id, title: r.title, updated: r.updated_at })) });
  }
  const id = String(seg[0]); if (!/^[\w-]{3,40}$/.test(id)) throw new HttpError(400, 'Bad chat id.');
  if (m === 'GET') {
    const r = await d.prepare('SELECT id, title, messages, updated_at FROM chats WHERE user_id = ? AND id = ?').bind(u.id, id).first(); if (!r) throw new HttpError(404, 'Chat not found.');
    return json(200, { chat: { id: r.id, title: r.title, updated: r.updated_at, messages: JSON.parse(r.messages) } });
  }
  if (m === 'PUT') {
    const b = await readJson(request, 2500000), msgs = cap(Array.isArray(b.messages) ? b.messages : []); if (!msgs.length) throw new HttpError(400, 'Nothing to save.');
    const title = String(b.title || msgs[0].content).replace(/\s+/g, ' ').trim().slice(0, 60);
    await d.prepare('INSERT INTO chats (id, user_id, title, messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, messages = excluded.messages, updated_at = excluded.updated_at').bind(id, u.id, title, JSON.stringify(msgs), now, now).run();
    d.prepare('DELETE FROM chats WHERE user_id = ? AND id NOT IN (SELECT id FROM chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)').bind(u.id, u.id, MAX_CHATS).run().catch(() => {});
    return json(200, { ok: true });
  }
  if (m === 'PATCH') { const b = await readJson(request, 2000); const t = String(b.title || '').trim().slice(0, 60); if (!t) throw new HttpError(400, 'Enter a title.'); await d.prepare('UPDATE chats SET title = ? WHERE user_id = ? AND id = ?').bind(t, u.id, id).run(); return json(200, { ok: true }); }
  if (m === 'DELETE') { await d.prepare('DELETE FROM chats WHERE user_id = ? AND id = ?').bind(u.id, id).run(); return json(200, { ok: true }); }
  return fail(405, 'Method not allowed.');
});
