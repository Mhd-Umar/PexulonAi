// Activity history: section "pdf" (all PDF tools) and section "tools" (every other tool).
import { json, fail, guard, HttpError, ensureSchema, requireUser, readJson, uid } from '../../_lib/auth.js';

const SECTIONS = ['pdf', 'tools'], KINDS = ['use', 'download', 'save', 'open', 'ai', 'copy'], KEEP = 300, s = (v, n) => String(v || '').slice(0, n);

export const onRequest = guard(async ({ request, env, params }) => {
  const u = await requireUser(env, request), d = await ensureSchema(env), m = request.method, url = new URL(request.url);
  if (m === 'GET') {
    const sec = SECTIONS.includes(url.searchParams.get('section')) ? url.searchParams.get('section') : 'tools';
    const rows = (await d.prepare('SELECT id, tool_id, tool_name, kind, detail, created_at FROM history WHERE user_id = ? AND section = ? ORDER BY created_at DESC LIMIT 150').bind(u.id, sec).all()).results || [];
    return json(200, { items: rows.map(r => ({ id: r.id, tool: r.tool_id, name: r.tool_name, kind: r.kind, detail: r.detail, at: r.created_at })) });
  }
  if (m === 'POST') {
    const b = await readJson(request, 4000); const section = SECTIONS.includes(b.section) ? b.section : 'tools', kind = KINDS.includes(b.kind) ? b.kind : 'use';
    if (!b.tool) throw new HttpError(400, 'Missing tool.');
    await d.prepare('INSERT INTO history (id, user_id, tool_id, tool_name, section, kind, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(uid(), u.id, s(b.tool, 60), s(b.name, 80) || s(b.tool, 60), section, kind, s(b.detail, 240), Date.now()).run();
    d.prepare('DELETE FROM history WHERE user_id = ? AND section = ? AND id NOT IN (SELECT id FROM history WHERE user_id = ? AND section = ? ORDER BY created_at DESC LIMIT ?)').bind(u.id, section, u.id, section, KEEP).run().catch(() => {});
    return json(200, { ok: true });
  }
  if (m === 'DELETE') { // clear one section (?section=pdf|tools)
    const sec = url.searchParams.get('section'); if (!SECTIONS.includes(sec)) throw new HttpError(400, 'Choose a history section.');
    await d.prepare('DELETE FROM history WHERE user_id = ? AND section = ?').bind(u.id, sec).run(); return json(200, { ok: true });
  }
  return fail(405, 'Method not allowed.');
});
