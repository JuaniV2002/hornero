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

async function mailCode(env, email, code) {
  await env.EMAIL.send({
    from: MAIL_FROM,
    to: email,
    subject: `${code} es tu código de Hornero`,
    text: `Tu código para entrar a Hornero es ${code}.\n\nVence en 10 minutos. Si no lo pediste, ignorá este mail.`,
    html: `<p>Tu código para entrar a Hornero es</p><p style="font-size:32px;font-weight:bold;letter-spacing:4px">${code}</p><p>Vence en 10 minutos. Si no lo pediste, ignorá este mail.</p>`,
  });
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
const tokenOf = (request) => request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-hornero=([\w-]{43})(?:;|$)/)?.[1];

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
