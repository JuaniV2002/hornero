// Web Push with no library (docs/design-features.md 3.3): VAPID (RFC 8292) signs who sends, aes128gcm (RFC 8291, RFC 8188)
// encrypts for the phone. WebCrypto only, so it runs the same on Workers and in node tests.
// The key pair is one secret, VAPID_PRIVATE_KEY, a P-256 JWK with x, y and d (scripts/vapid.mjs): the public key is read from it,
// so the two can never disagree. Without it the timer still works and no push is sent.

const enc = new TextEncoder();

export const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// The VAPID JWK from the secret, or null when it is missing or not a P-256 private key.
export function vapidJwk(env) {
  try {
    const k = JSON.parse(env.VAPID_PRIVATE_KEY || "");
    return k && k.kty === "EC" && k.crv === "P-256" && k.d && k.x && k.y ? k : null;
  } catch {
    return null;
  }
}

// Public key as the phone's PushManager wants it (applicationServerKey): base64url of 0x04 || x || y.
export const publicKey = (jwk) => b64u(concat([4], unb64u(jwk.x), unb64u(jwk.y)));

// `Authorization` for one endpoint: an ES256 JWT for the push service's origin, valid 12 h (the limit is 24 h).
export async function vapidAuth(endpoint, jwk, subject, now = Date.now()) {
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`)); // raw r || s, as JWS wants
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey(jwk)}`;
}

const hkdf = async (salt, ikm, info, bytes) => {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
};

// RFC 8291: one aes128gcm record for the phone's p256dh and auth (base64url). `salt` and `local` (an ECDH key pair) are only
// passed by the test vector; a real send makes fresh ones every time.
export async function encrypt(payload, p256dh, auth, { salt = crypto.getRandomValues(new Uint8Array(16)), local } = {}) {
  const uaPublic = unb64u(p256dh);
  local ??= await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const ua = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: ua }, local.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), secret, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const text = typeof payload === "string" ? enc.encode(payload) : payload;
  if (text.length > 4079) throw new Error("payload too large"); // one 4096-byte record: 16 tag bytes, 1 delimiter
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(text, [2]))); // 2: last record
  return concat(salt, [0, 0, 16, 0], [asPublic.length], asPublic, sealed); // record size 4096
}

// One push to one phone. Answers the push service's status (0 when the request itself failed).
export async function sendPush(env, jwk, sub, message, now = Date.now()) {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      redirect: "manual", // only the push service itself gets the message
      headers: {
        Authorization: await vapidAuth(sub.endpoint, jwk, env.VAPID_SUBJECT || "https://hornero.hornero-jyb.workers.dev", now),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(message.ttl ?? 3600),
        Urgency: "high",
      },
      body: await encrypt(JSON.stringify({ title: message.title, body: message.body, url: message.url }), sub.p256dh, sub.auth),
    });
    return res.status;
  } catch (e) {
    console.log("push failed", e?.name); // the message can quote the endpoint
    return 0;
  }
}

const RETRY = (s) => s === 0 || s === 429 || s >= 500; // the request failed or the service is busy: worth one more try

// One push to every phone of a house (or one, by endpoint; or the ones with the daily idea on). A phone the push service no longer
// knows (404, 410) is forgotten; a failed request or a busy service (429, 5xx) gets one retry. Never throws: the timer must go
// on whatever the push services do.
export async function pushAll(env, house, message, { endpoint, daily, retryMs = 2000 } = {}) {
  const jwk = vapidJwk(env);
  if (!jwk) return 0;
  try {
    const and = endpoint ? " AND endpoint = ?" : daily ? " AND daily = 1" : "";
    const { results = [] } = await env.DB.prepare(`SELECT endpoint, p256dh, auth FROM push_subs WHERE house_id = ?${and}`).bind(house, ...(endpoint ? [endpoint] : [])).all();
    const sent = await Promise.all(results.map(async (sub) => {
      let status = await sendPush(env, jwk, sub, message);
      if (RETRY(status)) {
        await new Promise((res) => setTimeout(res, retryMs));
        status = await sendPush(env, jwk, sub, message);
      }
      if (status === 404 || status === 410) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND house_id = ?").bind(sub.endpoint, house).run();
      else if (status < 200 || status > 299) console.log("push status", status);
      return status >= 200 && status <= 299;
    }));
    return sent.filter(Boolean).length;
  } catch (e) {
    console.log("push failed", e?.name); // the message can quote the endpoint
    return 0;
  }
}
