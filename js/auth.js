/* Pexulon AI accounts: sign up / log in (email, Google, Apple), forgot password with email code,
   saved PDFs, two histories (PDF tools / other tools) and AI chat history. Talks to /api/* (Cloudflare Pages Functions + D1). */
(function () {
  'use strict';
  const TN = window.TN, h = TN.h, ui = TN.ui, $ = TN.$;
  TN.user = null; TN.cfg = { google: null, apple: null, mail: false, quotaMb: 50 }; TN.routes = TN.routes || {};
  const listeners = new Set();
  TN.onUser = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  const svg = (d, s = 18) => '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';

  /* ── API client ── */
  TN.api = async function (method, path, body, raw) {
    let res;
    try { res = await fetch('/api/' + path, { method, credentials: 'same-origin', headers: raw ? {} : body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) }); }
    catch (e) { throw Object.assign(new Error('Could not reach the server. Check your internet connection.'), { status: 0 }); }
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch (_) { data = null; }
    if (!res.ok || data == null) {
      const err = new Error((data && data.error) || (res.status === 404 ? 'Accounts are not available here. They work on the Cloudflare-hosted site.' : 'Server error (' + res.status + ').')); err.status = res.status; throw err;
    }
    return data;
  };

  /* ── modal ── */
  TN.modal = function (title, body, o = {}) {
    const prev = document.activeElement;
    const close = v => { document.removeEventListener('keydown', key); back.remove(); document.body.classList.remove('has-modal'); if (prev && prev.focus) try { prev.focus(); } catch (_) { } if (o.onClose) o.onClose(v); };
    const key = e => { if (e.key === 'Escape' && !o.locked) close(); };
    const box = h('div', { class: 'modal' + (o.cls ? ' ' + o.cls : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' },
      o.noClose ? null : h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '×'), title ? h('h3', { class: 'modal-t' }, title) : null, body);
    const back = h('div', { class: 'modal-back', onmousedown: e => { if (e.target === back && !o.locked) close(); } }, box);
    document.body.append(back); document.body.classList.add('has-modal'); document.addEventListener('keydown', key);
    setTimeout(() => { const f = box.querySelector('input,textarea,button.primary'); if (f && !/iPhone|Android/i.test(navigator.userAgent)) f.focus(); }, 30);
    return { close, el: box };
  };
  ui.askText = (title, value, okLabel = 'Save', hint) => new Promise(res => {
    let done = false; const inp = h('input', { type: 'text', value: value || '', maxlength: 100, 'aria-label': title }), fin = v => { if (!done) { done = true; res(v); } };
    const go = () => { const v = inp.value.trim(); if (v) { fin(v); m.close(); } else inp.focus(); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    const m = TN.modal(title, h('div', {}, hint ? h('p', { class: 'muted', style: { margin: '0 0 10px' } }, hint) : null, inp, h('div', { class: 'btns', style: { marginTop: '14px' } }, ui.btn(okLabel, go, 'primary'), ui.btn('Cancel', () => m.close(), 'secondary'))), { onClose: () => fin(null) });
    setTimeout(() => { inp.focus(); inp.select(); }, 40);
  });
  ui.confirm = (title, text, okLabel = 'Delete') => new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const m = TN.modal(title, h('div', {}, h('p', { style: { margin: '0 0 14px' } }, text), h('div', { class: 'btns' }, h('button', { class: 'btn dangerfill', type: 'button', onclick: () => { fin(true); m.close(); } }, okLabel), ui.btn('Cancel', () => m.close(), 'secondary'))), { onClose: () => fin(false) });
  });

  /* ── user state ── */
  function setUser(u) {
    TN.user = u || null; TN.store.set('wasUser', u ? 1 : 0);
    drawTopAuth(); drawBnav(); document.querySelectorAll('.authstrip').forEach(fillStrip); listeners.forEach(f => { try { f(TN.user); } catch (e) { console.error(e); } });
  }
  TN.auth = {
    async init() {
      try { TN.cfg = Object.assign(TN.cfg, await TN.api('GET', 'auth/config')); } catch (_) { }
      try { setUser((await TN.api('GET', 'auth/me')).user); } catch (_) { setUser(null); }
    },
    async logout() { try { await TN.api('POST', 'auth/logout', {}); } catch (_) { } TN.hist.end(); setUser(null); ui.toast('Logged out'); if (/^#\/account/.test(location.hash)) location.hash = '#/'; else window.dispatchEvent(new HashChangeEvent('hashchange')); },
    require(reason, then) { if (TN.user) { then && then(); return true; } TN.auth.open('login', { reason, then }); return false; }
  };
  const initials = u => ((u.name || u.email || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();

  /* ── sign-in providers ── */
  const loadExt = src => new Promise((res, rej) => { if (document.querySelector('script[src="' + src + '"]')) return res(); const s = h('script', { src, async: true, onload: res, onerror: () => rej(new Error('Could not load ' + new URL(src).hostname)) }); document.head.append(s); });
  async function afterLogin(r, then, msg) {
    setUser(r.user); ui.toast(msg || 'Welcome, ' + (r.user.name || 'friend') + '!'); migrateChats();
    if (TN.authModal) { TN.authModal.close(); TN.authModal = null; } if (then) setTimeout(then, 60); else if (/^#\/account/.test(location.hash)) window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  async function migrateChats() {
    const local = TN.store.get('chats', []); if (!local.length) return;
    try { for (const c of local) await TN.api('PUT', 'chats/' + encodeURIComponent(c.id), { title: c.t, messages: c.m }); TN.store.del('chats'); listeners.forEach(f => f(TN.user)); } catch (_) { }
  }

  /* ── login / register / forgot dialog ── */
  TN.auth.open = function (mode = 'login', o = {}) {
    if (TN.authModal) TN.authModal.close();
    const wrap = h('div', { class: 'auth' }), err = h('div', { class: 'auth-err', role: 'alert' }), okmsg = h('div', { class: 'auth-ok' });
    let em = '', then = o.then;
    const eye = inp => h('button', { type: 'button', class: 'eye', 'aria-label': 'Show or hide password', onclick: e => { inp.type = inp.type === 'password' ? 'text' : 'password'; e.currentTarget.classList.toggle('on', inp.type === 'text'); }, html: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', 18) });
    const fld = (label, inp, extra) => h('label', { class: 'af' }, h('span', {}, label), h('div', { class: 'afi' }, inp, extra || null));
    const mk = (type, ac, ph, v) => h('input', { type, autocomplete: ac, placeholder: ph || '', value: v || '', autocapitalize: 'off', spellcheck: 'false', maxlength: 254 });
    const submit = (label, fn) => { const b = h('button', { type: 'submit', class: 'btn primary auth-go' }, label); return [b, async e => { e.preventDefault(); err.textContent = ''; b.disabled = true; const old = b.textContent; b.textContent = 'Please wait…'; try { await fn(); } catch (x) { err.textContent = x.message || String(x); } finally { b.disabled = false; b.textContent = old; } }]; };
    const social = () => {
      const box = h('div', { class: 'soc' });
      if (TN.cfg.google) { const g = h('div', { class: 'gbtn' }); box.append(g); loadExt('https://accounts.google.com/gsi/client').then(() => { window.google.accounts.id.initialize({ client_id: TN.cfg.google, callback: async r => { try { err.textContent = ''; afterLogin(await TN.api('POST', 'auth/google', { credential: r.credential }), then); } catch (x) { err.textContent = x.message; } } }); window.google.accounts.id.renderButton(g, { theme: document.documentElement.dataset.theme === 'dark' ? 'filled_black' : 'outline', size: 'large', shape: 'pill', text: 'continue_with', width: Math.min(340, Math.max(220, (wrap.clientWidth || 320) - 4)) }); }).catch(() => { g.replaceWith(h('div', { class: 'auth-err' }, 'Google sign-in could not load. Check your connection.')); }); }
      if (TN.cfg.apple) box.append(h('button', { type: 'button', class: 'applebtn', html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8-1.5 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.5 1.3-2.6 0 0-2.5-1-2.5-3.8zM14.2 5.9c.6-.8 1.1-1.8.9-2.9-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2-.5 2.8-1.3z"/></svg> Continue with Apple', onclick: async () => { try { err.textContent = ''; await loadExt('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js'); window.AppleID.auth.init({ clientId: TN.cfg.apple, scope: 'name email', redirectURI: location.origin + '/', usePopup: true }); const r = await window.AppleID.auth.signIn(); const nm = r.user && r.user.name ? [r.user.name.firstName, r.user.name.lastName].filter(Boolean).join(' ') : ''; afterLogin(await TN.api('POST', 'auth/apple', { credential: r.authorization.id_token, name: nm }), then); } catch (x) { if (x && x.error === 'popup_closed_by_user') return; err.textContent = x.message || 'Apple sign-in was cancelled.'; } } }));
      return box.children.length ? [box, h('div', { class: 'or' }, h('span', {}, 'or with email'))] : [];
    };
    const head = (t, s) => [h('div', { class: 'auth-brand' }, h('img', { src: 'icons/icon.svg?v=3', alt: '', width: 36, height: 36 })), h('h2', { class: 'auth-h' }, t), s ? h('p', { class: 'auth-s' }, s) : null];
    const seg = cur => h('div', { class: 'seg', role: 'tablist' }, [['login', 'Log in'], ['register', 'Sign up']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(cur === k), class: cur === k ? 'on' : '', onclick: () => draw(k) }, l)));
    function draw(m) {
      mode = m; err.textContent = ''; okmsg.textContent = ''; const kids = [];
      if (m === 'login' || m === 'register') {
        const reg = m === 'register', name = mk('text', 'name', 'Your name'), email = mk('email', 'email', 'you@example.com', em), pw = mk('password', reg ? 'new-password' : 'current-password', reg ? 'At least 8 characters, letters + a number' : 'Your password');
        email.setAttribute('inputmode', 'email'); const [btn, on] = submit(reg ? 'Create my account' : 'Log in', async () => { em = email.value.trim(); afterLogin(await TN.api('POST', reg ? 'auth/register' : 'auth/login', { name: name.value, email: em, password: pw.value }), then, reg ? 'Account created. Welcome!' : null); });
        kids.push(...head(o.reason ? 'Log in to continue' : reg ? 'Create your free account' : 'Welcome back', o.reason || (reg ? 'Save PDFs, keep your AI chats and tool history on every device.' : 'Log in to open your saved PDFs and history.')), seg(m), ...social(),
          h('form', { class: 'aform', onsubmit: on, novalidate: true }, reg ? fld('Name', name) : null, fld('Email', email), fld('Password', pw, eye(pw)), reg ? null : h('div', { class: 'forgot' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => { em = email.value.trim(); draw('forgot1'); } }, 'Forgot password?')), err, btn),
          h('p', { class: 'auth-foot' }, reg ? 'Already registered? ' : 'New here? ', h('button', { type: 'button', class: 'linkbtn', onclick: () => draw(reg ? 'login' : 'register') }, reg ? 'Log in' : 'Create a free account')));
      } else if (m === 'forgot1') {
        const email = mk('email', 'email', 'you@example.com', em); const [btn, on] = submit('Send code', async () => { em = email.value.trim(); await TN.api('POST', 'auth/forgot', { email: em }); draw('forgot2'); okmsg.textContent = 'If this email has an account, a 6-digit code is on its way.'; });
        kids.push(...head('Forgot your password?', 'Enter your email. We will send a 6-digit code to verify it is you.'), h('form', { class: 'aform', onsubmit: on, novalidate: true }, fld('Email', email), err, btn), h('p', { class: 'auth-foot' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => draw('login') }, '← Back to log in')));
      } else if (m === 'forgot2') {
        const code = mk('text', 'one-time-code', '123456'); code.setAttribute('inputmode', 'numeric'); code.maxLength = 6; code.classList.add('code'); code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, ''); });
        const [btn, on] = submit('Verify code', async () => { const r = await TN.api('POST', 'auth/verify', { email: em, code: code.value }); tok = r.token; draw('forgot3'); });
        kids.push(...head('Check your email', 'We sent a 6-digit code to ' + em + '. It works for 10 minutes. Check the spam folder too.'), h('form', { class: 'aform', onsubmit: on, novalidate: true }, fld('Verification code', code), okmsg, err, btn),
          h('p', { class: 'auth-foot' }, 'Did not get it? ', h('button', { type: 'button', class: 'linkbtn', onclick: async () => { try { await TN.api('POST', 'auth/forgot', { email: em }); err.textContent = ''; okmsg.textContent = 'A new code was sent.'; } catch (x) { err.textContent = x.message; } } }, 'Send again'), ' · ', h('button', { type: 'button', class: 'linkbtn', onclick: () => draw('forgot1') }, 'Change email')));
        setTimeout(() => code.focus(), 40);
      } else if (m === 'forgot3') {
        const p1 = mk('password', 'new-password', 'New password'), p2 = mk('password', 'new-password', 'Repeat new password');
        const [btn, on] = submit('Change password & log in', async () => { if (p1.value !== p2.value) throw new Error('The two passwords do not match.'); afterLogin(await TN.api('POST', 'auth/reset', { email: em, token: tok, password: p1.value }), then, 'Password changed. You are logged in.'); });
        kids.push(...head('Set a new password', 'Email verified ✓  Choose a new password for ' + em + '.'), h('form', { class: 'aform', onsubmit: on, novalidate: true }, fld('New password', p1, eye(p1)), fld('Repeat password', p2), err, btn));
      }
      wrap.replaceChildren(...kids.filter(Boolean));
    }
    let tok = ''; draw(mode);
    TN.authModal = TN.modal(null, wrap, { cls: 'authmodal', onClose: () => { TN.authModal = null; } });
  };

  /* ── top bar, bottom nav, home strip ── */
  let topSlot = null;
  function drawTopAuth() {
    if (!topSlot) return; const u = TN.user;
    if (!u) { topSlot.replaceChildren(h('button', { class: 'tb-login', type: 'button', onclick: () => TN.auth.open('login') }, 'Log in'), h('button', { class: 'tb-signup', type: 'button', onclick: () => TN.auth.open('register') }, 'Sign up')); return; }
    const menu = h('div', { class: 'umenu', hidden: true, role: 'menu' }, h('div', { class: 'um-h' }, h('b', {}, u.name || 'Account'), h('span', {}, u.email)),
      [['📄', 'My PDFs', '#/account/pdfs'], ['🕘', 'PDF history', '#/account/pdfhist'], ['🧰', 'Tool history', '#/account/toolhist'], ['💬', 'AI chats', '#/account/chats'], ['⚙️', 'Account & password', '#/account/profile']].map(([i, t, hr]) => h('a', { href: hr, role: 'menuitem' }, i + '  ' + t)),
      h('button', { type: 'button', role: 'menuitem', class: 'um-out', onclick: () => TN.auth.logout() }, '↩  Log out'));
    const btn = h('button', { class: 'avatar', type: 'button', 'aria-label': 'Account menu', 'aria-haspopup': 'menu', onclick: e => { e.stopPropagation(); menu.hidden = !menu.hidden; } }, initials(u));
    menu.addEventListener('click', () => { menu.hidden = true; });
    document.addEventListener('click', () => { menu.hidden = true; }); topSlot.replaceChildren(h('div', { class: 'umenu-wrap' }, btn, menu));
  }
  function drawBnav() { const a = document.querySelector('#bnav a[data-acc]'); if (a) a.lastChild.textContent = TN.user ? 'Account' : 'Log in'; }
  function fillStrip(el) {
    const u = TN.user;
    el.replaceChildren(...(u ? [h('div', { class: 'as-t' }, h('b', {}, 'Welcome back, ' + (u.name || 'friend') + ' 👋'), h('span', {}, 'Your saved PDFs and history are ready.')), h('div', { class: 'as-b' }, h('a', { class: 'btn primary sm', href: '#/account/pdfs' }, 'My PDFs'), h('a', { class: 'btn secondary sm', href: '#/account/pdfhist' }, 'History'))]
      : [h('div', { class: 'as-t' }, h('b', {}, 'Free account · save your work'), h('span', {}, 'Save edited PDFs, reopen them anytime, keep AI chat and tool history.')), h('div', { class: 'as-b' }, h('button', { class: 'btn primary sm', type: 'button', onclick: () => TN.auth.open('register') }, 'Create account'), h('button', { class: 'btn secondary sm', type: 'button', onclick: () => TN.auth.open('login') }, 'Log in'))]));
  }
  TN.auth.strip = () => { const el = h('div', { class: 'authstrip' }); fillStrip(el); return el; };
  TN.auth.mountChrome = function () {
    const bar = $('#topbar .wrap'); if (bar && !topSlot) { topSlot = h('div', { class: 'tb-auth' }); const settings = bar.querySelector('a[href="#/settings"]'); bar.insertBefore(topSlot, settings || null); }
    const bn = document.getElementById('bnav'); if (bn && !bn.querySelector('[data-acc]')) bn.append(h('a', { href: '#/account', 'data-acc': '1', html: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>', 20) + '<span>Log in</span>' }));
    drawTopAuth(); drawBnav();
  };

  /* ── saved PDFs (chunked, so the server stays inside the free CPU limit) ── */
  const CH = 600000, b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
  const unb64 = s => { const bin = atob(s), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; };
  TN.cloud = {
    list: () => TN.api('GET', 'files'),
    async upload(bytes, { name, pages = 0, replaces, onProgress } = {}) {
      const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/pdf' }), n = Math.max(1, Math.ceil(blob.size / CH));
      if (blob.size > (TN.cfg.quotaMb || 10) * 1048576) throw new Error('This PDF is larger than ' + (TN.cfg.quotaMb || 10) + ' MB, so it cannot be kept in your account. It stays on this device; use Download to keep a copy elsewhere.');
      const { id } = await TN.api('POST', 'files', { name, size: blob.size, pages, chunks: n, replaces });
      for (let i = 0; i < n; i++) { await TN.api('PUT', 'files/' + id + '/chunk/' + i, await b64(blob.slice(i * CH, (i + 1) * CH)), true); if (onProgress) onProgress((i + 1) / (n + 1)); }
      const r = await TN.api('POST', 'files/' + id + '/commit', {}); if (onProgress) onProgress(1); return r.file;
    },
    async fetch(id, onProgress) {
      const meta = (await TN.api('GET', 'files/' + id)).file, parts = []; let total = 0;
      for (let i = 0; i < meta.chunks; i++) { const r = await fetch('/api/files/' + id + '/chunk/' + i, { credentials: 'same-origin' }); if (!r.ok) throw new Error('Could not download this file.'); const u = unb64(await r.text()); parts.push(u); total += u.length; if (onProgress) onProgress((i + 1) / meta.chunks); }
      const out = new Uint8Array(total); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; }); return out;
    },
    rename: (id, name) => TN.api('PATCH', 'files/' + id, { name }),
    remove: id => TN.api('DELETE', 'files/' + id),
    async download(f) { const t = ui.toast; t('Preparing ' + f.name + '…'); const bytes = await TN.cloud.fetch(f.id); ui.download(new Blob([bytes], { type: 'application/pdf' }), /\.pdf$/i.test(f.name) ? f.name : f.name + '.pdf'); },
    edit(f) { TN.pendingCloud = { id: f.id, name: f.name }; if (TN.editorOpenCloud) { const fn = TN.editorOpenCloud, p = TN.pendingCloud; TN.pendingCloud = null; fn(p); } else location.hash = '#/t/pdf-editor'; }
  };
  const ago = t => { const s = Math.max(1, (Date.now() - t) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; if (s < 604800) return Math.floor(s / 86400) + ' d ago'; return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  TN.ago = ago;

  /* ── device storage (IndexedDB): every edited PDF is kept on this device; the account holds only what the user chooses to keep ── */
  const idb = () => new Promise((res, rej) => { if (!window.indexedDB) return rej(new Error('This browser cannot store files on the device.')); const r = indexedDB.open('pexulon-docs', 1); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error || new Error('Device storage is unavailable.')); });
  const tx = async (mode, fn) => { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('docs', mode); let rq; try { rq = fn(t.objectStore('docs')); } catch (e) { return rej(e); } t.oncomplete = () => { db.close(); res(rq && rq.result); }; t.onerror = t.onabort = () => { db.close(); const er = t.error; rej(er && er.name === 'QuotaExceededError' ? new Error('This device is out of storage space. Free some space or delete old PDFs.') : er || new Error('Device storage failed.')); }; }); };
  TN.local = {
    put: d => tx('readwrite', st => st.put(d)), get: id => tx('readonly', st => st.get(id)), del: id => tx('readwrite', st => st.delete(id)),
    async list() { const u = TN.user, all = (await tx('readonly', st => st.getAll())) || []; return u ? all.filter(d => d.user === u.id).sort((x, y) => y.updated - x.updated) : []; },
    newId: () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    bytes: d => d.data instanceof Uint8Array ? d.data : new Uint8Array(d.data)
  };
  const quotaB = () => (TN.cfg.quotaMb || 10) * 1048576;

  /* one list of "my PDFs": copies on this device + copies kept in the account */
  TN.docs = {
    async list() {
      const [loc, srv] = await Promise.all([TN.local.list().catch(() => []), TN.cloud.list().catch(() => ({ files: [], used: 0, quota: quotaB() }))]);
      const byId = new Map(srv.files.map(f => [f.id, f])), used = new Set(), rows = [];
      loc.forEach(d => { const f = d.cloudId && byId.get(d.cloudId) || null; if (f) used.add(f.id); rows.push({ key: d.id, name: d.name, pages: d.pages, size: d.size, updated: Math.max(d.updated, f ? f.updated : 0), local: d, cloud: f }); });
      srv.files.filter(f => !used.has(f.id)).forEach(f => rows.push({ key: f.id, name: f.name, pages: f.pages, size: f.size, updated: f.updated, local: null, cloud: f }));
      rows.sort((x, y) => y.updated - x.updated); return { rows, used: srv.used, quota: srv.quota || quotaB(), deviceBytes: loc.reduce((a, d) => a + d.size, 0) };
    },
    async bytes(d) { return d.local ? TN.local.bytes(d.local) : TN.cloud.fetch(d.cloud.id); },
    edit(d) { if (d.local) { if (TN.editorOpenLocal) { const fn = TN.editorOpenLocal; fn(d.local.id); } else { TN.pendingLocal = d.local.id; location.hash = '#/t/pdf-editor'; } } else TN.cloud.edit(d.cloud); },
    async download(d) { ui.toast('Preparing ' + d.name + '…'); const b = await TN.docs.bytes(d); ui.download(new Blob([b], { type: 'application/pdf' }), /\.pdf$/i.test(d.name) ? d.name : d.name + '.pdf'); TN.hist.ref = d.local ? d.local.id : null; TN.hist.log('download', d.name, 'pdf-editor', d.local && d.local.id); },
    async rename(d, name) { if (d.local) await TN.local.put(Object.assign({}, d.local, { name })); if (d.cloud) await TN.cloud.rename(d.cloud.id, name); },
    async keep(d) { // copy a device PDF into the account
      if (!d.local) return; if (d.local.size > quotaB()) throw new Error('This PDF is larger than ' + Math.round(quotaB() / 1048576) + ' MB, so it cannot be kept in your account. It stays on this device. Use Download to keep a copy elsewhere.');
      const f = await TN.cloud.upload(TN.local.bytes(d.local), { name: d.name, pages: d.pages, replaces: d.cloud && d.cloud.id }); await TN.local.put(Object.assign({}, d.local, { cloudId: f.id })); return f;
    },
    async unkeep(d) { if (d.cloud) await TN.cloud.remove(d.cloud.id); if (d.local) await TN.local.put(Object.assign({}, d.local, { cloudId: null })); },
    async remove(d) { if (d.cloud) await TN.cloud.remove(d.cloud.id); if (d.local) await TN.local.del(d.local.id); }
  };

  /* file card with the ⋮ menu (Edit · Download · Rename · Keep in account · Delete) */
  function fileRow(d, ctx) {
    const menu = h('div', { class: 'kebab-menu', hidden: true, role: 'menu' });
    const act = (icon, label, fn, cls) => h('button', { type: 'button', role: 'menuitem', class: cls || '', onclick: async e => { e.stopPropagation(); menu.hidden = true; try { await fn(); } catch (x) { ui.toast(x.message || String(x)); } } }, icon + '  ' + label);
    menu.append(act('✏️', 'Edit', () => TN.docs.edit(d)), act('⬇️', 'Download', () => TN.docs.download(d)), act('✎', 'Rename', async () => { const n = await ui.askText('Rename PDF', d.name.replace(/\.pdf$/i, ''), 'Rename'); if (n) { await TN.docs.rename(d, /\.pdf$/i.test(n) ? n : n + '.pdf'); ctx.reload(); } }),
      d.local && !d.cloud ? act('☁️', 'Keep in my account', async () => { await TN.docs.keep(d); ui.toast('Kept in your account'); ctx.reload(); }) : null,
      d.local && d.cloud ? act('📤', 'Remove from account (keep on device)', async () => { await TN.docs.unkeep(d); ui.toast('Removed from your account'); ctx.reload(); }) : null,
      act('🗑️', 'Delete', async () => { const where = d.local && d.cloud ? 'this device and your account' : d.local ? 'this device' : 'your account'; if (await ui.confirm('Delete this PDF?', '“' + d.name + '” will be removed from ' + where + '. This cannot be undone.')) { await TN.docs.remove(d); ui.toast('Deleted'); ctx.reload(); } }, 'del'));
    const kb = h('button', { type: 'button', class: 'kebab', 'aria-label': 'More actions for ' + d.name, 'aria-haspopup': 'menu', onclick: e => { e.stopPropagation(); const open = menu.hidden; document.querySelectorAll('.kebab-menu').forEach(m => m.hidden = true); menu.hidden = !open; } }, '⋮');
    const badges = h('span', { class: 'bdgs' }, d.local ? h('i', { class: 'bd dev' }, '📱 This device') : null, d.cloud ? h('i', { class: 'bd cld' }, '☁ In account') : null);
    return h('div', { class: 'frow' }, h('button', { type: 'button', class: 'frow-main', onclick: () => (ctx.pick ? ctx.pick(d) : TN.docs.edit(d)) }, h('span', { class: 'fi' }, 'PDF'), h('span', { class: 'fm' }, h('b', {}, d.name), h('span', {}, [d.pages ? d.pages + ' page' + (d.pages > 1 ? 's' : '') : null, ui.fmtBytes(d.size), 'edited ' + ago(d.updated)].filter(Boolean).join(' · ')), badges)), ctx.pick ? null : h('div', { class: 'kebab-wrap' }, kb, menu));
  }
  document.addEventListener('click', () => document.querySelectorAll('.kebab-menu').forEach(m => m.hidden = true));
  function filesList(host, ctx) {
    host.replaceChildren(h('div', { class: 'empty small' }, 'Loading your PDFs…'));
    TN.docs.list().then(r => {
      const pct = Math.min(100, Math.round(r.used / r.quota * 100));
      host.replaceChildren(ctx.meter === false ? null : h('div', { class: 'quota' }, h('div', { class: 'mt' }, h('b', {}, ui.fmtBytes(r.used)), ' of ' + ui.fmtBytes(r.quota) + ' kept in your account · ' + r.rows.filter(x => x.local).length + ' PDF' + (r.rows.filter(x => x.local).length === 1 ? '' : 's') + ' on this device (' + ui.fmtBytes(r.deviceBytes) + ')'), h('div', { class: 'mb' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'mn' }, 'Every PDF you save is kept on this device. Use “Keep in my account” (⋮ menu) for the ones you need on other devices.')),
        r.rows.length ? h('div', { class: 'flist' }, r.rows.map(f => fileRow(f, ctx))) : h('div', { class: 'empty' }, h('div', { style: { fontSize: '38px' } }, '📄'), h('b', {}, 'No saved PDFs yet'), h('p', {}, 'Edit a PDF and press 💾 Save. It will appear here, ready to edit or download any time.'), h('a', { class: 'btn primary', href: '#/t/pdf-editor' }, 'Open PDF Editor')));
    }).catch(e => host.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  }
  TN.docs.picker = function (onPick) {
    if (!TN.auth.require('Log in to open your saved PDFs.', () => TN.docs.picker(onPick))) return;
    const host = h('div', { class: 'pickhost' }); const m = TN.modal('Your saved PDFs', host, { cls: 'wide' }); const ctx = { reload: () => { }, pick: d => { m.close(); onPick(d); }, meter: false }; filesList(host, ctx);
  };
  TN.cloud.picker = TN.docs.picker;

  /* ── history ── */
  const KIND = { download: ['⬇️', 'Downloaded'], save: ['💾', 'Saved'], open: ['📂', 'Opened'], ai: ['✨', 'AI'], copy: ['📋', 'Copied result'], use: ['•', 'Used'] };
  let cur = null, lastLog = {};
  TN.hist = {
    begin(t, root) {
      this.end(); if (t.id === 'ai-chat') { cur = null; return; }
      cur = { id: t.id, name: t.name.replace(/\s+[—–-]\s+.*$/, ''), section: t.cat === 'pdf' ? 'pdf' : 'tools', used: false, logged: false };
      const c = cur, mark = () => { c.used = true; }; ['click', 'input', 'change'].forEach(ev => root.addEventListener(ev, mark, true));
      c.timer = setTimeout(() => { if (cur === c) this.flush(); }, 25000);
    },
    flush() { if (cur && cur.used && !cur.logged) { cur.logged = true; this.log('use', ''); } },
    end() { if (cur) { this.flush(); clearTimeout(cur.timer); } cur = null; },
    ref: null,
    log(kind, detail, forceTool, ref) {
      if (!TN.user) return; const c = cur; const tool = forceTool ? TN.byId[forceTool] : null; const id = tool ? tool.id : c && c.id; if (!id) return;
      const key = id + kind + detail, now = Date.now(); if (lastLog[key] && now - lastLog[key] < 4000) return; lastLog[key] = now; if (c) c.logged = true;
      const t = TN.byId[id], name = (tool ? tool.name : c.name).replace(/\s+[—–-]\s+.*$/, ''), section = (t ? t.cat : 'x') === 'pdf' ? 'pdf' : 'tools';
      ref = ref || this.ref; this.ref = null; TN.api('POST', 'history', { tool: id, name, section, kind, detail: String(detail || '').slice(0, 150) + (ref ? '\u241F' + ref : '') }).catch(() => { });
    }
  };
  // record real results automatically: downloads, AI answers, copied results
  { const dl = ui.download; ui.download = function (data, filename, mime) { const r = dl.apply(this, arguments); try { TN.hist.log('download', filename + (data && data.size ? ' · ' + ui.fmtBytes(data.size) : '')); } catch (_) { } return r; };
    const cp = ui.copyText; ui.copyText = function (t) { const r = cp.apply(this, arguments); try { TN.hist.log('copy', String(t).replace(/\s+/g, ' ').slice(0, 80)); } catch (_) { } return r; };
    const ask = TN.ai.ask; TN.ai.ask = async function (o) { const r = await ask.apply(this, arguments); try { if (cur && !(lastLog.ai && Date.now() - lastLog.ai < 20000)) { lastLog.ai = Date.now(); const ms = (o && o.messages) || [{ content: o && o.prompt }]; TN.hist.log('ai', String(ms[ms.length - 1].content || '').replace(/\s+/g, ' ').slice(0, 110)); } } catch (_) { } return r; }; }
  window.addEventListener('pagehide', () => { if (cur) TN.hist.flush(); });

  function histTab(host, section) {
    host.replaceChildren(h('div', { class: 'empty small' }, 'Loading…'));
    Promise.all([TN.api('GET', 'history?section=' + section), section === 'pdf' ? TN.local.list().catch(() => []) : []]).then(([r, ls]) => {
      const locals = new Map(ls.map(d => [d.id, d]));
      if (!r.items.length) { host.replaceChildren(h('div', { class: 'empty' }, h('div', { style: { fontSize: '38px' } }, section === 'pdf' ? '🕘' : '🧰'), h('b', {}, 'Nothing here yet'), h('p', {}, section === 'pdf' ? 'Your PDF activity (editing, saving, merging, splitting…) will be listed here.' : 'Downloads, AI answers and results from the other tools will be listed here.'), h('a', { class: 'btn primary', href: section === 'pdf' ? '#/t/pdf-editor' : '#/' }, section === 'pdf' ? 'Open PDF Editor' : 'Browse tools'))); return; }
      const days = {}; r.items.forEach(i => { const d = new Date(i.at).toDateString(); (days[d] = days[d] || []).push(i); });
      host.replaceChildren(h('div', { class: 'hist-bar' }, h('span', { class: 'muted' }, 'Latest ' + r.items.length + ' actions'), h('button', { class: 'btn danger sm', type: 'button', onclick: async () => { if (await ui.confirm('Clear this history?', 'All ' + (section === 'pdf' ? 'PDF' : 'tool') + ' history entries will be removed. Your saved PDFs are not touched.', 'Clear')) { await TN.api('DELETE', 'history?section=' + section); histTab(host, section); } } }, 'Clear history')),
        ...Object.entries(days).map(([d, items]) => h('div', { class: 'hday' }, h('div', { class: 'hd' }, new Date(d).toDateString() === new Date().toDateString() ? 'Today' : new Date(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })),
          items.map(i => {
            const k = KIND[i.kind] || KIND.use, t = TN.byId[i.tool], [dt, ref] = String(i.detail || '').split('␟'), doc = ref && locals.get(ref), when = h('span', { class: 'ht' }, new Date(i.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
            const info = [h('span', { class: 'hi' }, k[0]), h('span', { class: 'hm' }, h('b', {}, i.name), h('span', {}, k[1] + (dt ? ' · ' + dt : '') + (ref && !doc ? ' · file no longer on this device' : '')))];
            if (doc) { const d = { local: doc, cloud: null, name: doc.name }; return h('div', { class: 'hrow' }, ...info, h('span', { class: 'hact' }, h('button', { class: 'btn sm primary', type: 'button', onclick: () => TN.docs.edit(d) }, 'Edit'), h('button', { class: 'btn sm secondary', type: 'button', onclick: async () => { try { await TN.docs.download(d); } catch (e) { ui.toast(e.message); } } }, '⬇')), when); }
            return h(t ? 'a' : 'div', { class: 'hrow', href: t ? '#/t/' + i.tool : null }, ...info, when); }))));
    }).catch(e => host.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  }

  /* ── AI chats tab ── */
  function chatsTab(host) {
    host.replaceChildren(h('div', { class: 'empty small' }, 'Loading…'));
    TN.api('GET', 'chats').then(r => {
      host.replaceChildren(h('div', { class: 'hist-bar' }, h('span', { class: 'muted' }, r.chats.length + ' saved chat' + (r.chats.length === 1 ? '' : 's')), h('a', { class: 'btn primary sm', href: '#/t/ai-chat', onclick: () => { TN.newChat = true; } }, '+ New chat')),
        r.chats.length ? h('div', { class: 'flist' }, r.chats.map(c => h('div', { class: 'frow' }, h('button', { type: 'button', class: 'frow-main', onclick: () => { TN.openChat = c.id; location.hash = '#/t/ai-chat'; } }, h('span', { class: 'fi chat' }, '💬'), h('span', { class: 'fm' }, h('b', {}, c.title || 'Chat'), h('span', {}, ago(c.updated)))),
          h('div', { class: 'kebab-wrap' }, h('button', { class: 'btn danger sm', type: 'button', 'aria-label': 'Delete chat', onclick: async () => { if (await ui.confirm('Delete this chat?', 'This conversation will be removed from your account.')) { await TN.api('DELETE', 'chats/' + encodeURIComponent(c.id)); chatsTab(host); } } }, '🗑'))))) : h('div', { class: 'empty' }, h('div', { style: { fontSize: '38px' } }, '💬'), h('b', {}, 'No saved chats yet'), h('p', {}, 'Your AI conversations are saved here automatically while you are logged in. Open one to continue where you stopped.'), h('a', { class: 'btn primary', href: '#/t/ai-chat' }, 'Start a chat')));
    }).catch(e => host.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  }

  /* ── profile tab ── */
  function profileTab(host) {
    const u = TN.user, nm = ui.text({ value: u.name }), cur = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Current password' }), n1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'New password (8+ characters, letters and a number)' }), n2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repeat new password' }), msg = h('div', { class: 'hint' });
    const prov = [u.hasPassword ? 'Email & password' : null, u.google ? 'Google' : null, u.apple ? 'Apple' : null].filter(Boolean);
    host.replaceChildren(
      ui.panel('Profile', ui.field('Name', nm), ui.field('Email', h('input', { value: u.email, readonly: true, disabled: true })), h('div', { class: 'hint' }, 'Sign-in methods: ' + prov.join(' · ') + ' · member since ' + new Date(u.created).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })), ui.btns(ui.btn('Save name', async () => { try { setUser((await TN.api('POST', 'auth/profile', { name: nm.value })).user); ui.toast('Saved'); } catch (e) { ui.toast(e.message); } }, 'primary'))),
      ui.panel(u.hasPassword ? 'Change password' : 'Set a password', u.hasPassword ? ui.field('Current password', cur) : ui.note('You signed in with ' + (u.google ? 'Google' : 'Apple') + '. You can also set a password to log in with your email.'), ui.field('New password', n1), ui.field('Repeat new password', n2), msg,
        h('div', { class: 'btns' }, ui.btn('Update password', async e => { msg.textContent = ''; if (n1.value !== n2.value) { msg.textContent = 'The two new passwords do not match.'; return; } await ui.busy(e.currentTarget, async () => { try { await TN.api('POST', 'auth/change-password', { current: cur.value, password: n1.value }); cur.value = n1.value = n2.value = ''; msg.textContent = '✅ Password updated. Other devices were logged out.'; setUser(Object.assign({}, TN.user, { hasPassword: true })); } catch (er) { msg.textContent = '❌ ' + er.message; } }); }, 'primary'), h('button', { class: 'linkbtn', type: 'button', onclick: () => { const em = u.email; TN.auth.logout().then(() => TN.auth.open('forgot1')); } }, 'Forgot current password?'))),
      ui.panel('Session', h('p', { style: { margin: '0 0 10px' } }, 'Logged in as ' + u.email + '.'), ui.btns(ui.btn('Log out', () => TN.auth.logout(), 'secondary'))),
      ui.panel('Delete account', h('p', { class: 'muted', style: { margin: '0 0 10px' } }, 'Permanently deletes your account, saved PDFs, chats and history.'), ui.btns(h('button', { class: 'btn danger', type: 'button', onclick: async () => { let pw = ''; if (u.hasPassword) { pw = await ui.askText('Confirm your password', '', 'Continue', 'Type your password to confirm.'); if (!pw) return; } if (!await ui.confirm('Delete your account?', 'Everything in your account will be removed for good.', 'Delete account')) return; try { try { for (const d of await TN.local.list()) await TN.local.del(d.id); } catch (_) { } await TN.api('POST', 'auth/delete-account', { password: pw }); setUser(null); ui.toast('Account deleted'); location.hash = '#/'; } catch (e) { ui.toast(e.message); } } }, 'Delete my account'))));
  }

  /* ── account page ── */
  TN.routes.account = function (tab) {
    document.body.classList.remove('editor-mode'); document.title = 'My account — Pexulon AI'; const app = $('#app');
    if (!TN.user) {
      app.replaceChildren(h('div', { class: 'wrap' }, h('div', { class: 'gate' }, h('div', { class: 'gate-i' }, '🔐'), h('h2', {}, 'Log in to see your account'), h('p', {}, 'Your saved PDFs, PDF history, tool history and AI chats live here.'), h('div', { class: 'btns', style: { justifyContent: 'center' } }, ui.btn('Log in', () => TN.auth.open('login'), 'primary'), ui.btn('Create account', () => TN.auth.open('register'), 'secondary')))));
      return;
    }
    const tabs = [['pdfs', '📄', 'My PDFs'], ['pdfhist', '🕘', 'PDF history'], ['toolhist', '🧰', 'Tool history'], ['chats', '💬', 'AI chats'], ['profile', '⚙️', 'Account']]; if (!tabs.some(t => t[0] === tab)) tab = 'pdfs';
    const body = h('div', { class: 'acc-body' }), u = TN.user;
    const nav = h('nav', { class: 'acc-tabs', role: 'tablist' }, tabs.map(([k, i, l]) => h('a', { href: '#/account/' + k, role: 'tab', 'aria-selected': String(k === tab), class: k === tab ? 'on' : '' }, h('span', {}, i), l)));
    app.replaceChildren(h('div', { class: 'wrap accwrap' }, h('div', { class: 'acc-head' }, h('div', { class: 'avatar big' }, initials(u)), h('div', { class: 'ah-t' }, h('h1', {}, u.name || 'My account'), h('span', {}, u.email)), h('div', { class: 'ah-b' }, h('a', { class: 'btn primary sm', href: '#/t/pdf-editor' }, '✏️ PDF Editor'), h('button', { class: 'btn secondary sm', type: 'button', onclick: () => TN.auth.logout() }, 'Log out'))), nav, body));
    const nm = { pdfs: () => { body.append(h('div', { class: 'tab-t' }, h('h2', {}, 'My PDFs'), h('span', {}, 'Saved on this device, and in your account if you chose “Keep in my account”. Tap a file to edit it; use ⋮ for more.'))); const host = h('div'); body.append(host); const ctx = { reload: () => filesList(host, ctx) }; filesList(host, ctx); },
      pdfhist: () => { body.append(h('div', { class: 'tab-t' }, h('h2', {}, 'PDF history'), h('span', {}, 'Everything you did in the PDF editor and the other PDF tools.'))); const host = h('div'); body.append(host); histTab(host, 'pdf'); },
      toolhist: () => { body.append(h('div', { class: 'tab-t' }, h('h2', {}, 'Tool history'), h('span', {}, 'Calculators, image, text, developer, AI and all other tools.'))); const host = h('div'); body.append(host); histTab(host, 'tools'); },
      chats: () => { body.append(h('div', { class: 'tab-t' }, h('h2', {}, 'AI chats'), h('span', {}, 'Open an old chat to continue it, or start a new one.'))); const host = h('div'); body.append(host); chatsTab(host); },
      profile: () => profileTab(body) };
    nm[tab]();
  };

  TN.auth.start = async function () { TN.auth.mountChrome(); await TN.auth.init(); };
})();
