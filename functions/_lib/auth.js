// Pexulon accounts: shared helpers (Cloudflare Pages Functions + D1). No paid service is needed.
export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
});
export const fail = (status, error, extra = {}) => json(status, { error, ...extra });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', pass TEXT, google_id TEXT, apple_id TEXT, created_at INTEGER NOT NULL, last_login INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ua TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS otps (email TEXT NOT NULL, kind TEXT NOT NULL, code_hash TEXT, token_hash TEXT, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, kind))`,
  `CREATE TABLE IF NOT EXISTS rl (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0, chunks INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0, replaces TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_files_user ON files(user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS file_chunks (file_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file_id, idx))`,
  `CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tool_id TEXT NOT NULL, tool_name TEXT NOT NULL, section TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_hist_user ON history(user_id, section, created_at)`,
  `CREATE TABLE IF NOT EXISTS chats (id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', messages TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, id))`
];
let ready = null;
export function db(env) {
  if (!env.DB) throw new HttpError(503, 'The account database is not connected yet. In Cloudflare: Pages project → Settings → Bindings → add a D1 database named DB, then redeploy.');
  return env.DB;
}
export async function ensureSchema(env) {
  const d = db(env);
  if (!ready) ready = d.batch(SCHEMA.map(s => d.prepare(s))).catch(e => { ready = null; throw e; });
  await ready;
  return d;
}
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

/* ── encoding helpers ── */
const enc = new TextEncoder();
export const b64u = bytes => { let s = ''; const a = new Uint8Array(bytes); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const unb64u = str => { str = str.replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '='; const s = atob(str); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
export const randToken = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
export const uid = () => randToken(12);
export async function sha256(text) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(text))); }
function safeEq(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

/* ── passwords: PBKDF2-SHA256, the iteration count is stored with the hash so it can be changed later ── */
async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
export async function hashPassword(password, env) {
  const iter = Math.min(100000, Math.max(10000, Number(env.PBKDF2_ITER) || 100000)), salt = crypto.getRandomValues(new Uint8Array(16));
  return 'pbkdf2$' + iter + '$' + b64u(salt) + '$' + b64u(await pbkdf2(password, salt, iter));
}
export async function checkPassword(password, stored) {
  const [kind, iter, salt, hash] = String(stored || '').split('$'); if (kind !== 'pbkdf2') return false;
  return safeEq(b64u(await pbkdf2(password, unb64u(salt), Number(iter))), hash);
}
export function validPassword(p) {
  p = String(p || '');
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (p.length > 128) return 'Password is too long (max 128 characters).';
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) return 'Use at least one letter and one number in your password.';
  return '';
}
export const normEmail = e => String(e || '').trim().toLowerCase();
export const validEmail = e => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

/* ── request helpers ── */
export async function readJson(request, max = 20000) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, 'This site origin is not allowed.');
  const text = await request.text(); if (text.length > max) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'Invalid request.'); }
}
export const clientIp = request => request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';

/* ── rate limiting in D1 ── */
export async function limit(env, key, max, windowSec) {
  const d = db(env), now = Math.floor(Date.now() / 1000), k = await sha256(key);
  const row = await d.prepare('SELECT n, reset_at FROM rl WHERE k = ?').bind(k).first();
  if (!row || row.reset_at <= now) { await d.prepare('INSERT OR REPLACE INTO rl (k, n, reset_at) VALUES (?, 1, ?)').bind(k, now + windowSec).run(); return; }
  if (row.n >= max) throw new HttpError(429, 'Too many attempts. Please wait ' + Math.max(1, Math.ceil((row.reset_at - now) / 60)) + ' minute(s) and try again.');
  await d.prepare('UPDATE rl SET n = n + 1 WHERE k = ?').bind(k).run();
}

/* ── sessions (cookie holds a random token, the database holds only its hash) ── */
const COOKIE = 'pxs', DAYS = 30;
export function cookieOf(request, name = COOKIE) {
  const m = (request.headers.get('cookie') || '').split(/;\s*/).find(x => x.startsWith(name + '='));
  return m ? m.slice(name.length + 1) : '';
}
export async function startSession(env, request, userId) {
  const d = db(env), token = randToken(32), now = Date.now();
  await d.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, ua) VALUES (?, ?, ?, ?, ?)').bind(await sha256(token), userId, now, now + DAYS * 864e5, (request.headers.get('user-agent') || '').slice(0, 160)).run();
  d.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run().catch(() => {});
  return setCookie(request, token, DAYS * 86400);
}
export const setCookie = (request, value, maxAge) => COOKIE + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (new URL(request.url).protocol === 'https:' ? '; Secure' : '');
export const userOut = u => ({ id: u.id, email: u.email, name: u.name || '', hasPassword: !!u.pass, google: !!u.google_id, apple: !!u.apple_id, created: u.created_at });
export async function getUser(env, request) {
  const token = cookieOf(request); if (!token) return null;
  const d = await ensureSchema(env), s = await d.prepare('SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').bind(await sha256(token)).first();
  if (!s || s.expires_at < Date.now()) return null; return s;
}
export async function requireUser(env, request) {
  const u = await getUser(env, request); if (!u) throw new HttpError(401, 'Please log in to continue.'); return u;
}
/* wrap a handler so thrown HttpErrors become clean JSON answers */
export const guard = fn => async ctx => {
  try { return await fn(ctx); }
  catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error('api error', e); return fail(500, 'Something went wrong on the server. Please try again.');
  }
};

/* ── email: Google Apps Script relay (no domain needed), Brevo or Resend ── */
export async function sendMail(env, to, subject, html, text) {
  const from = String(env.MAIL_FROM || '').trim(), fromName = String(env.MAIL_FROM_NAME || 'Pexulon AI').trim();
  if (env.MAIL_RELAY_URL && env.MAIL_RELAY_KEY) {
    const r = await fetch(env.MAIL_RELAY_URL, { method: 'POST', redirect: 'follow', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: env.MAIL_RELAY_KEY, to, subject, html, text, name: fromName }) });
    const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (_) { }
    if (!r.ok || j.ok !== true) throw new HttpError(502, 'Could not send the email right now. Please try again in a minute.');
    return;
  }
  if (env.BREVO_API_KEY && from) {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'content-type': 'application/json', 'api-key': env.BREVO_API_KEY }, body: JSON.stringify({ sender: { name: fromName, email: from }, to: [{ email: to }], subject, htmlContent: html, textContent: text }) });
    if (!r.ok) throw new HttpError(502, 'Could not send the email right now. Please try again in a minute.'); return;
  }
  if (env.RESEND_API_KEY && from) {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY }, body: JSON.stringify({ from: fromName + ' <' + from + '>', to: [to], subject, html, text }) });
    if (!r.ok) throw new HttpError(502, 'Could not send the email right now. Please try again in a minute.'); return;
  }
  throw new HttpError(503, 'Email sending is not set up on this site yet. The site owner needs to add the email settings (see SETUP-ACCOUNTS.md).');
}
export function otpEmail(code, name) {
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:440px;margin:auto;padding:28px;border:1px solid #e6e1ff;border-radius:16px;color:#1b1740">
<h2 style="margin:0 0 6px;color:#5b3df5">Pexulon AI</h2><p style="margin:0 0 18px">Hi${name ? ' ' + name.replace(/[<>&]/g, '') : ''}, use this code to reset your password:</p>
<div style="font-size:34px;font-weight:800;letter-spacing:8px;background:#f6f5ff;border-radius:12px;padding:14px;text-align:center">${code}</div>
<p style="color:#6a65a0;font-size:13px;margin:18px 0 0">This code works for 10 minutes. If you did not ask for it, ignore this email — your password stays the same.</p></div>`;
  return { html, text: `Your Pexulon AI password reset code is ${code}. It works for 10 minutes. If you did not ask for it, ignore this email.` };
}

/* ── Google / Apple sign-in token checks ── */
export async function verifyGoogle(env, idToken) {
  const cid = String(env.GOOGLE_CLIENT_ID || '').trim(); if (!cid) throw new HttpError(503, 'Google sign-in is not set up on this site.');
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken)); const p = await r.json().catch(() => ({}));
  if (!r.ok || p.aud !== cid || !['accounts.google.com', 'https://accounts.google.com'].includes(p.iss) || Number(p.exp) * 1000 < Date.now()) throw new HttpError(401, 'Google sign-in could not be verified.');
  if (String(p.email_verified) !== 'true') throw new HttpError(401, 'Your Google email is not verified.');
  return { sub: p.sub, email: normEmail(p.email), name: p.name || '' };
}
export async function verifyApple(env, idToken) {
  const cid = String(env.APPLE_CLIENT_ID || '').trim(); if (!cid) throw new HttpError(503, 'Apple sign-in is not set up on this site.');
  const [h, p, s] = String(idToken).split('.'); if (!s) throw new HttpError(401, 'Apple sign-in could not be verified.');
  const head = JSON.parse(new TextDecoder().decode(unb64u(h))), pay = JSON.parse(new TextDecoder().decode(unb64u(p)));
  const keys = (await (await fetch('https://appleid.apple.com/auth/keys')).json()).keys || [], jwk = keys.find(k => k.kid === head.kid);
  if (!jwk) throw new HttpError(401, 'Apple sign-in could not be verified.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(s), enc.encode(h + '.' + p));
  if (!ok || pay.iss !== 'https://appleid.apple.com' || pay.aud !== cid || pay.exp * 1000 < Date.now()) throw new HttpError(401, 'Apple sign-in could not be verified.');
  if (!pay.email) throw new HttpError(401, 'Apple did not share an email address.');
  return { sub: pay.sub, email: normEmail(pay.email), name: '' };
}
