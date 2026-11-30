import { json, fail, guard, HttpError, ensureSchema, readJson, clientIp, limit, normEmail, validEmail, validPassword, hashPassword, checkPassword, uid, randToken, sha256, startSession, setCookie, cookieOf, getUser, requireUser, userOut, sendMail, otpEmail, verifyGoogle, verifyApple } from '../../_lib/auth.js';

const norm = s => String(s || '').trim().slice(0, 60);
const DUMMY = 'pbkdf2$10000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function login(env, request, user, extra = {}) {
  const d = await ensureSchema(env), cookie = await startSession(env, request, user.id);
  await d.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(Date.now(), user.id).run();
  return json(200, { user: userOut(user), ...extra }, { 'set-cookie': cookie });
}
/* sign in (or create) an account from a verified Google / Apple identity */
async function social(env, request, field, ident) {
  const d = await ensureSchema(env);
  let u = await d.prepare(`SELECT * FROM users WHERE ${field} = ?`).bind(ident.sub).first();
  if (!u) {
    u = await d.prepare('SELECT * FROM users WHERE email = ?').bind(ident.email).first();
    if (u) await d.prepare(`UPDATE users SET ${field} = ?, name = CASE WHEN name = '' THEN ? ELSE name END WHERE id = ?`).bind(ident.sub, ident.name, u.id).run();
    else { const id = uid(); await d.prepare(`INSERT INTO users (id, email, name, ${field}, created_at) VALUES (?, ?, ?, ?, ?)`).bind(id, ident.email, ident.name || ident.email.split('@')[0], ident.sub, Date.now()).run(); }
    u = await d.prepare('SELECT * FROM users WHERE email = ?').bind(ident.email).first();
  }
  return login(env, request, u);
}

const actions = {
  async config({ env }) {
    return json(200, { google: String(env.GOOGLE_CLIENT_ID || '').trim() || null, apple: String(env.APPLE_CLIENT_ID || '').trim() || null, mail: !!((env.MAIL_RELAY_URL && env.MAIL_RELAY_KEY) || ((env.BREVO_API_KEY || env.RESEND_API_KEY) && env.MAIL_FROM)), quotaMb: Number(env.USER_QUOTA_MB) || 10 });
  },
  async me({ env, request }) { const u = await getUser(env, request); return json(200, { user: u ? userOut(u) : null }); },

  async register({ env, request }) {
    const b = await readJson(request), email = normEmail(b.email), name = norm(b.name), bad = validPassword(b.password);
    if (!validEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    if (bad) throw new HttpError(400, bad);
    const d = await ensureSchema(env); await limit(env, 'reg:' + clientIp(request), 10, 3600);
    if (await d.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw new HttpError(409, 'An account with this email already exists. Please log in, or use “Forgot password”.');
    const id = uid(); await d.prepare('INSERT INTO users (id, email, name, pass, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, email, name || email.split('@')[0], await hashPassword(b.password, env), Date.now()).run();
    return login(env, request, await d.prepare('SELECT * FROM users WHERE id = ?').bind(id).first());
  },

  async login({ env, request }) {
    const b = await readJson(request), email = normEmail(b.email), d = await ensureSchema(env);
    if (!email || !b.password) throw new HttpError(400, 'Enter your email and password.');
    await limit(env, 'login:' + email, 8, 900); await limit(env, 'loginip:' + clientIp(request), 40, 900);
    const u = await d.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    const ok = await checkPassword(String(b.password), u?.pass || DUMMY);
    if (!u || !u.pass || !ok) {
      if (u && !u.pass) throw new HttpError(401, 'This account was created with Google or Apple. Use that button, or choose “Forgot password” to set a password.');
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    return login(env, request, u);
  },

  async logout({ env, request }) {
    const t = cookieOf(request); if (t) { const d = await ensureSchema(env); await d.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(t)).run(); }
    return json(200, { ok: true }, { 'set-cookie': setCookie(request, '', 0) });
  },

  async google({ env, request }) { const b = await readJson(request); return social(env, request, 'google_id', await verifyGoogle(env, String(b.credential || ''))); },
  async apple({ env, request }) { const b = await readJson(request), id = await verifyApple(env, String(b.credential || '')); if (b.name && !id.name) id.name = norm(b.name); return social(env, request, 'apple_id', id); },

  /* step 1: email a 6-digit code (same answer whether or not the account exists) */
  async forgot({ env, request }) {
    const b = await readJson(request), email = normEmail(b.email); if (!validEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const d = await ensureSchema(env); await limit(env, 'forgot:' + email, 3, 900); await limit(env, 'forgotip:' + clientIp(request), 12, 3600);
    const u = await d.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (u) {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
      await d.prepare('INSERT OR REPLACE INTO otps (email, kind, code_hash, token_hash, expires_at, attempts) VALUES (?, ?, ?, NULL, ?, 0)').bind(email, 'reset', await sha256(email + ':' + code), Date.now() + 600000).run();
      const m = otpEmail(code, u.name); await sendMail(env, email, 'Your Pexulon AI password reset code', m.html, m.text);
    }
    return json(200, { ok: true, message: 'If an account exists for this email, a 6-digit code has been sent. It works for 10 minutes.' });
  },
  /* step 2: check the code; on success hand back a one-time reset token */
  async verify({ env, request }) {
    const b = await readJson(request), email = normEmail(b.email), code = String(b.code || '').replace(/\D/g, ''), d = await ensureSchema(env);
    await limit(env, 'verifyip:' + clientIp(request), 30, 900);
    const row = await d.prepare("SELECT * FROM otps WHERE email = ? AND kind = 'reset'").bind(email).first();
    if (!row || row.expires_at < Date.now() || row.attempts >= 5) throw new HttpError(400, 'This code has expired. Please request a new one.');
    if (code.length !== 6 || row.code_hash !== await sha256(email + ':' + code)) {
      await d.prepare("UPDATE otps SET attempts = attempts + 1 WHERE email = ? AND kind = 'reset'").bind(email).run();
      throw new HttpError(400, 'That code is not correct.');
    }
    const token = randToken(24);
    await d.prepare("UPDATE otps SET code_hash = NULL, token_hash = ?, expires_at = ?, attempts = 0 WHERE email = ? AND kind = 'reset'").bind(await sha256(token), Date.now() + 600000, email).run();
    return json(200, { ok: true, token });
  },
  /* step 3: set the new password with the token from step 2 */
  async reset({ env, request }) {
    const b = await readJson(request), email = normEmail(b.email), bad = validPassword(b.password), d = await ensureSchema(env);
    if (bad) throw new HttpError(400, bad);
    const row = await d.prepare("SELECT * FROM otps WHERE email = ? AND kind = 'reset'").bind(email).first();
    if (!row || !row.token_hash || row.expires_at < Date.now() || row.token_hash !== await sha256(String(b.token || ''))) throw new HttpError(400, 'This reset link has expired. Please start again.');
    const u = await d.prepare('SELECT * FROM users WHERE email = ?').bind(email).first(); if (!u) throw new HttpError(400, 'Please start again.');
    await d.batch([d.prepare('UPDATE users SET pass = ? WHERE id = ?').bind(await hashPassword(b.password, env), u.id), d.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id), d.prepare("DELETE FROM otps WHERE email = ? AND kind = 'reset'").bind(email)]);
    return login(env, request, u);
  },

  async 'change-password'({ env, request }) {
    const u = await requireUser(env, request), b = await readJson(request), bad = validPassword(b.password), d = await ensureSchema(env);
    await limit(env, 'chpw:' + u.id, 10, 900);
    if (u.pass && !(await checkPassword(String(b.current || ''), u.pass))) throw new HttpError(400, 'Your current password is not correct.');
    if (bad) throw new HttpError(400, bad);
    const keep = await sha256(cookieOf(request));
    await d.batch([d.prepare('UPDATE users SET pass = ? WHERE id = ?').bind(await hashPassword(b.password, env), u.id), d.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(u.id, keep)]);
    return json(200, { ok: true });
  },
  async profile({ env, request }) {
    const u = await requireUser(env, request), b = await readJson(request), d = await ensureSchema(env), name = norm(b.name); if (!name) throw new HttpError(400, 'Please enter a name.');
    await d.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, u.id).run(); return json(200, { user: userOut({ ...u, name }) });
  },
  async 'delete-account'({ env, request }) {
    const u = await requireUser(env, request), b = await readJson(request), d = await ensureSchema(env);
    if (u.pass && !(await checkPassword(String(b.password || ''), u.pass))) throw new HttpError(400, 'Your password is not correct.');
    const files = (await d.prepare('SELECT id FROM files WHERE user_id = ?').bind(u.id).all()).results || [];
    await d.batch([...files.map(f => d.prepare('DELETE FROM file_chunks WHERE file_id = ?').bind(f.id)), d.prepare('DELETE FROM files WHERE user_id = ?').bind(u.id), d.prepare('DELETE FROM history WHERE user_id = ?').bind(u.id), d.prepare('DELETE FROM chats WHERE user_id = ?').bind(u.id), d.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id), d.prepare('DELETE FROM otps WHERE email = ?').bind(u.email), d.prepare('DELETE FROM users WHERE id = ?').bind(u.id)]);
    return json(200, { ok: true }, { 'set-cookie': setCookie(request, '', 0) });
  }
};
const GET_OK = new Set(['config', 'me']);

export const onRequest = guard(async ctx => {
  const name = ctx.params.action, fn = Object.prototype.hasOwnProperty.call(actions, name) ? actions[name] : null;
  if (!fn) return fail(404, 'Not found.');
  if (ctx.request.method !== (GET_OK.has(name) ? 'GET' : 'POST')) return fail(405, 'Method not allowed.');
  return fn(ctx);
});
