# Pexulon AI — accounts setup (all free, about 15 minutes)

The site now has sign up / log in (email + password, Google, optional Apple), forgot-password with an emailed code,
saved PDFs per user, two histories (PDF tools and all other tools) and AI chat history per user.
It runs on Cloudflare Pages Functions + a Cloudflare D1 database. No paid plan is needed.

## 1. Create the database (D1)
1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create database**. Name: `pexulon-db`.
2. Your Pages project (`pexulonai`) → **Settings → Bindings → Add → D1 database**. Variable name: **`DB`** (capital letters). Choose `pexulon-db`. Add it for **Production** (and Preview if you use it).
3. Nothing else: the tables are created automatically on the first request. (`schema.sql` is only there for reference.)

## 2. Email for the password-reset code (free, no domain needed)
Workers cannot use Gmail directly, so use a tiny Google Apps Script as a mail relay. It sends from your own Gmail (about 100 emails/day on a normal Gmail account).
1. Go to https://script.google.com → **New project**. Paste this and change the key to a long random text:
```js
const KEY = 'PUT-A-LONG-RANDOM-SECRET-HERE';
function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.key !== KEY) return out({ ok: false });
    MailApp.sendEmail({ to: d.to, subject: d.subject, htmlBody: d.html, body: d.text, name: d.name });
    return out({ ok: true });
  } catch (err) { return out({ ok: false }); }
}
const out = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
```
2. **Deploy → New deployment → type: Web app → Execute as: Me → Who has access: Anyone → Deploy**. Allow the permission (Send email). Copy the **Web app URL** (ends with `/exec`).
3. Pages → Settings → **Variables and Secrets**: add
   - `MAIL_RELAY_URL` = the Web app URL
   - `MAIL_RELAY_KEY` = the same secret as KEY (type **Secret**)
   - `MAIL_FROM_NAME` = `Pexulon AI` (optional)

(Other options if you have your own domain: `BREVO_API_KEY` or `RESEND_API_KEY` + `MAIL_FROM` are also supported. Brevo/Resend need a verified sender domain to reach Gmail inboxes reliably.)

## 3. Google sign-in (free)
1. https://console.cloud.google.com → create a project → **APIs & Services → OAuth consent screen** (External; app name Pexulon AI; your email) → **Publish app**.
2. **Credentials → Create credentials → OAuth client ID → Web application**. Under **Authorized JavaScript origins** add `https://pexulonai.pages.dev` (and your custom domain if any). No redirect URI is needed.
3. Copy the **Client ID** → Pages variable `GOOGLE_CLIENT_ID` (plain text is fine).

## 4. Apple sign-in (optional — NOT free)
Apple needs the paid Apple Developer Program ($99/year) to make a Services ID. If you have one, set `APPLE_CLIENT_ID` to the Services ID and add your domain + return URL in the Apple developer console. Without this variable the Apple button is simply hidden.

## 5. Optional settings
- `USER_QUOTA_MB` — PDFs a user can *keep in the account* (default **10**). Every saved PDF is also kept on the user's own device (browser storage), which costs the server nothing. D1 free storage is 5 GB in total (about 400 users at the full 10 MB).
- `PBKDF2_ITER` — default 100000. If the Cloudflare log ever shows "exceeded CPU time" on login, set 50000.

## 6. Deploy
Upload the files to GitHub as usual, wait for the Pages build, then **redeploy once after adding the binding/variables** (Deployments → Retry deployment), and hard-reload the site.

## What is stored
Passwords are stored only as PBKDF2 hashes. Login sessions use an HttpOnly cookie. Saved PDFs, history and chats are stored in your D1 database, per user. Download works without an account. Saving needs login: saved PDFs stay on the user's own device, and only PDFs the user chooses ("Keep in account", max 10 MB each account) are stored on the server.
