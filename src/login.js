// Accounts: a 6-digit code by email, then a session in a cookie (migration 0012). No email, code or token is ever logged.
import { b64u } from "./push.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const CODE_LIFE = 10 * MINUTE;
const TRIES = 5; // per code
const SESSION_LIFE = 180 * DAY;
const RENEW_EVERY = 7 * DAY; // a session in use is extended at most this often, so most requests only read
const MAIL_FROM = { email: "hola@mihornero.com", name: "Hornero" };

// Sent and tried, in D1: the rate limit bindings count per location. The email ones bound guessing (10 tries a day at one in a
// million) and the mail one inbox gets; the IP ones are wide, since a mobile carrier puts many phones behind one address.
// send-all is everyone's mail together: 100 a day is about the 3,000 a month that Workers Paid includes. Cloudflare also has a daily
// quota per account, but publishes no number for it.
// shortcut: reaching send-all closes new sign-ins for the day, and a few networks are enough to do it on purpose. Upgrade: Turnstile
// on the sign-in form, then a higher cap.
const LIMITS = { "send-email": [10, DAY], "send-ip": [30, HOUR], "send-all": [100, DAY], "try-email": [10, DAY], "try-ip": [100, HOUR] };

const enc = new TextEncoder();
const sha256 = async (s) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(s)));
async function hmac(env, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.LOGIN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
const codeHash = (env, email, code) => hmac(env, `code:${email}:${code}`);

// The address as it is stored, or null. ASCII only: what looks alike in another alphabet is not another account.
export function emailOf(given) {
  const s = typeof given === "string" ? given.trim() : "";
  return s.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) ? s.toLowerCase() : null;
}

// Uniform: values past the last whole million are drawn again instead of folded onto the low codes.
export function newCode(random = (a) => crypto.getRandomValues(a)) {
  const top = Math.floor(2 ** 32 / 1e6) * 1e6;
  let n;
  do [n] = random(new Uint32Array(1)); while (n >= top);
  return String(n % 1e6).padStart(6, "0");
}

const countKey = (env, kind, who) => hmac(env, `${kind}:${who}`);
// Counts one and tells whether it was within the limit. One statement, so simultaneous requests can't share a number. What is
// refused is not counted, so giving one back always frees a place.
async function within(env, kind, who) {
  const [max, span] = LIMITS[kind];
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO login_counts (key, n, resets_at) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET
       n = CASE WHEN resets_at <= ? THEN 1 ELSE n + 1 END, resets_at = CASE WHEN resets_at <= ? THEN excluded.resets_at ELSE resets_at END
     WHERE resets_at <= ? OR n < ? RETURNING n`
  ).bind(await countKey(env, kind, who), now + span, now, now, now, max).first();
  return row !== null;
}
const giveBack = async (env, kind, who) =>
  env.DB.prepare("UPDATE login_counts SET n = n - 1 WHERE key = ? AND n > 0").bind(await countKey(env, kind, who)).run();
// name+tag@ reaches the same inbox as name@, so both share one send limit. They are still two accounts.
const inbox = (email) => email.replace(/^([^+]+)\+[^@]*/, "$1");
// An IPv6 customer holds a whole /64, so that is what counts as one address.
export const network = (ip) => (ip.includes(":") ? ip.split("::")[0].split(":").slice(0, 4).join(":") : ip);

// The app's leather bar and paper card, in what mail apps understand: tables, inline styles, pictures from our own site. With pictures
// blocked the bar is plain brown. The code stays one run of digits, so the phone can offer it and it copies whole.
const SITE = "https://mihornero.com";
const mailHtml = (code) => `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="only light"><meta name="supported-color-schemes" content="light"><title>Tu código de Hornero</title></head>
<body style="margin:0;padding:0;background:#ECE3CF">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ECE3CF"><tr><td align="center" style="padding:24px 12px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:440px;border-collapse:separate">
<tr><td align="center" bgcolor="#7E4A27" background="${SITE}/leather.jpg" style="padding:5px 6px;background-position:center;background-size:600px 72px;border:1px solid #45230D;border-radius:10px 10px 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:13px 0;border-top:1px dashed #D9BC8C;border-bottom:1px dashed #D9BC8C;font:700 23px/32px 'American Typewriter',Rockwell,'Roboto Slab',Georgia,serif;color:#FFF1D6;text-shadow:0 -1px 0 #280F00"><img src="${SITE}/oven-96.png" alt="" width="32" height="32" style="vertical-align:middle;border:0"> <span style="vertical-align:middle">Hornero</span></td></tr></table>
</td></tr>
<tr><td align="center" bgcolor="#FFFDF6" style="padding:26px 20px 24px;border:1px solid #D8CBA9;border-top:0;border-radius:0 0 10px 10px;box-shadow:0 2px 5px rgba(70,40,10,.2);font:16px/1.45 'Helvetica Neue',Helvetica,Arial,sans-serif;color:#65503A">
<p style="margin:0 0 16px;font:700 20px/1.25 'American Typewriter',Rockwell,'Roboto Slab',Georgia,serif;color:#2B1B10">Tu código para entrar</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr><td align="center" bgcolor="#FAF1C4" style="padding:14px 18px 14px 26px;border:1px solid #B5A074;border-radius:8px;box-shadow:inset 0 1px 3px rgba(70,40,10,.25);font:700 36px/1.2 'American Typewriter',Rockwell,'Roboto Slab',Georgia,serif;letter-spacing:8px;color:#2B1B10;white-space:nowrap">${code}</td></tr></table>
<p style="margin:16px 0 0">Vence en 10 minutos.</p>
<p style="margin:4px 0 0;font-size:14px">Si no lo pediste, ignorá este mail.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;

async function mailCode(env, email, code) {
  await env.EMAIL.send({
    from: MAIL_FROM,
    to: email,
    subject: `${code} es tu código de Hornero`,
    text: `Tu código para entrar a Hornero es ${code}.\n\nVence en 10 minutos. Si no lo pediste, ignorá este mail.`,
    html: mailHtml(code),
  });
}

// What people think of Hornero, mailed to its own inbox and kept nowhere. The counts are per UTC day: accounts are free, and
// a flood would use up the mail that the sign-in codes need.
const FEEDBACK_MAX = 5, FEEDBACK_ALL_MAX = 20, DAY_MS = 864e5;
export const feedbackKey = (house) => `feedback:${house}`;
const FEEDBACK_ALL = feedbackKey("all");
// null, or why it was not sent: "busy" or "failed".
export async function sendFeedback(env, house, email, text) {
  if (!env.EMAIL) return "failed";
  const now = Date.now(), ends = (Math.floor(now / DAY_MS) + 1) * DAY_MS, mine = feedbackKey(house);
  // Both counts in one statement: either both go up or, with one of them full, neither does.
  const counted = await env.DB.prepare(
    `INSERT INTO login_counts (key, n, resets_at) SELECT column1, 1, ? FROM (VALUES (?), (?))
     WHERE NOT EXISTS (SELECT 1 FROM login_counts WHERE resets_at > ? AND ((key = ? AND n >= ?) OR (key = ? AND n >= ?)))
     ON CONFLICT (key) DO UPDATE SET n = CASE WHEN resets_at <= ? THEN 1 ELSE n + 1 END, resets_at = excluded.resets_at RETURNING n`
  ).bind(ends, mine, FEEDBACK_ALL, now, mine, FEEDBACK_MAX, FEEDBACK_ALL, FEEDBACK_ALL_MAX, now).first();
  if (!counted) return "busy";
  try {
    await env.EMAIL.send({ from: MAIL_FROM, to: MAIL_FROM.email, subject: "Opinión sobre Hornero", text: `${text}\n\n(Cuenta ${house})`, ...(email && { replyTo: email }) });
    return null;
  } catch (err) {
    console.error("feedback mail error", err?.code); // the message can quote what they wrote
    await env.DB.prepare("UPDATE login_counts SET n = n - 1 WHERE key IN (?, ?) AND n > 0 AND resets_at = ?").bind(mine, FEEDBACK_ALL, ends).run();
    return "failed";
  }
}

// "sent", "busy" or "failed". It never looks whether the address has an account, so neither the answer nor its time tells.
// Without the binding or the secret nobody can sign in or up; the household's code does not pass through here.
export async function sendCode(env, email, ip) {
  if (!env.EMAIL || !env.LOGIN_SECRET) return "failed";
  if (!(await within(env, "send-ip", network(ip))) || !(await within(env, "send-email", inbox(email)))) return "busy";
  if (!(await within(env, "send-all", ""))) {
    await giveBack(env, "send-email", inbox(email));
    return "busy";
  }
  const code = newCode();
  try {
    await mailCode(env, email, code);
  } catch (err) {
    console.error("mail error", err?.code); // E_...; the message can quote the address
    // No mail went out, so an outage must not use up the address's day or everyone's. The IP's count stays: it is what bounds
    // a loop of failing sends, and it opens again within the hour.
    await giveBack(env, "send-email", inbox(email));
    await giveBack(env, "send-all", "");
    return "failed";
  }
  // Stored after the mail is out: one that could not be sent leaves the previous code working.
  await env.DB.prepare(
    "INSERT INTO login_codes (email, code_hash, expires_at) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, tries = 0"
  ).bind(email, await codeHash(env, email, code), Date.now() + CODE_LIFE).run();
  return "sent";
}

// The Set-Cookie of a new session, "busy", or null when the code is wrong, used, replaced or expired.
export async function useCode(env, email, code, ip) {
  if (!env.LOGIN_SECRET) return null; // no code was ever sent
  if (!(await within(env, "try-ip", network(ip)))) return "busy";
  const now = Date.now();
  // The try is counted before the code is looked at, in one statement: guesses sent at once can't share a try.
  const live = await env.DB.prepare("UPDATE login_codes SET tries = tries + 1 WHERE email = ? AND tries < ? AND expires_at > ? RETURNING tries").bind(email, TRIES, now).first();
  if (!live) return null;
  if (!(await within(env, "try-email", email))) return "busy"; // only for a live code, so it can't be used up without sending mail
  const hash = await codeHash(env, email, code);
  const token = b64u(crypto.getRandomValues(new Uint8Array(32)));
  // One transaction, each step only while the code is there: of two simultaneous requests the second finds it used and writes
  // nothing. A first sign-in adds the house and its user together; ids are AUTOINCREMENT, so the newest house is the one just added.
  const right = "EXISTS (SELECT 1 FROM login_codes WHERE email = ? AND code_hash = ?)";
  const first = `${right} AND NOT EXISTS (SELECT 1 FROM users WHERE email = ?)`;
  const done = await env.DB.batch([
    env.DB.prepare(`INSERT INTO houses (personal) SELECT 0 WHERE ${first}`).bind(email, hash, email),
    env.DB.prepare(`INSERT INTO users (email, house_id) SELECT ?, (SELECT MAX(id) FROM houses) WHERE ${first}`).bind(email, email, hash, email),
    env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) SELECT ?, id, ? FROM users WHERE email = ? AND ${right}`).bind(await sha256(token), now + SESSION_LIFE, email, email, hash),
    env.DB.prepare("DELETE FROM login_codes WHERE email = ? AND code_hash = ? RETURNING email").bind(email, hash),
  ]);
  return done[3].results.length ? cookie(token) : null;
}

// Secure and __Host- in local dev too: browsers treat http://localhost as secure (checked in Chromium, not in Safari).
const cookie = (token, life = SESSION_LIFE) => `__Host-hornero=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${life / 1000}`;
export const NO_COOKIE = cookie("", 0);
export const tokenOf = (request) => request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hornero=([\w-]{43})(?:;|$)/)?.[1];

// Whether a request that changes something comes from our own page. Sec-Fetch-Site first: the app's pages are served with
// Referrer-Policy: no-referrer, under which a browser may send "Origin: null" from the page itself.
export function ownPage(request) {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const site = request.headers.get("Sec-Fetch-Site");
  return site ? site === "same-origin" : request.headers.get("Origin") === new URL(request.url).origin;
}

// { house, email } of the cookie's session, plus `cookie` to send again when it was extended; null when signed out.
export async function sessionOf(request, env) {
  const token = tokenOf(request);
  if (!token) return null;
  const hash = await sha256(token), now = Date.now();
  const s = await env.DB.prepare("SELECT house_id, email, expires_at FROM sessions JOIN users ON users.id = user_id WHERE token_hash = ? AND expires_at > ?").bind(hash, now).first();
  if (!s) return null;
  const who = { house: s.house_id, email: s.email };
  if (s.expires_at > now + SESSION_LIFE - RENEW_EVERY) return who;
  try {
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(now + SESSION_LIFE, hash).run();
  } catch (err) {
    console.error("renew error", err?.name); // the session is still good: the next request tries again
    return who;
  }
  return { ...who, cookie: cookie(token) };
}

export async function endSession(request, env) {
  const token = tokenOf(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

// Daily. What expired is already refused when read, so a failed run only leaves rows behind: logged, never thrown.
export async function sweep(env, now = Date.now()) {
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM login_codes WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM login_counts WHERE resets_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    ]);
  } catch (err) {
    console.error("sweep error", err?.name);
  }
}
