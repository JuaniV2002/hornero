// Sign-in by emailed code (src/login.js, migration 0012), through handle() as the browser calls it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handle, scheduled } from "../src/index.js";
import { newCode, emailOf, sweep } from "../src/login.js";

const CODE = "test-code";
const NOW = Date.parse("2026-12-10T15:00:00Z");
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const MIGRATIONS = new URL("../migrations/", import.meta.url);
const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const migrate = (db, list) => list.forEach((f) => db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")));
const ANA = "ana@x.com", BETO = "beto@x.com";

// D1 over node:sqlite, keeping the SQL that ran; the mail binding keeps what it was given.
function fakeEnv(list = files) {
  const db = new DatabaseSync(":memory:");
  migrate(db, list);
  const env = { db, sql: [], mails: [], timers: [], HORNERO_CODE: CODE, LOGIN_SECRET: "test-secret" };
  const stmt = (sql, args = []) => {
    const ran = (how) => (env.sql.push(sql), db.prepare(sql)[how](...args));
    return {
      bind: (...a) => stmt(sql, a),
      first: async () => ran("get") ?? null,
      all: async () => ({ results: ran("all") }),
      rows: () => ran("all"),
      run: async () => ({ success: true, meta: { changes: ran("run").changes } }),
    };
  };
  const batch = async (stmts) => {
    db.exec("BEGIN");
    try {
      const out = stmts.map((s) => ({ results: s.rows() }));
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };
  env.DB = { prepare: stmt, batch };
  env.EMAIL = { send: async (m) => (env.mails.push(m), { messageId: "1" }) };
  env.COOK = { getByName: (name) => ({ view: async () => (env.timers.push(name), null) }) };
  return env;
}
const clock = (t, now = NOW) => t.mock.timers.enable({ apis: ["Date"], now });
const OWN = { "Sec-Fetch-Site": "same-origin" };
const call = async (env, method, path, body, headers = {}) => {
  const res = await handle(new Request(`http://x${path}`, { method, headers: { ...OWN, "CF-Connecting-IP": "1.1.1.1", ...headers }, body: body && JSON.stringify(body) }), env, () => assert.fail("no model call expected"));
  const set = res.headers.get("Set-Cookie");
  return { status: res.status, body: await res.json(), set, cookie: set && { Cookie: set.split(";")[0] } };
};
const ask = (env, email, headers) => call(env, "POST", "/api/login", { email }, headers);
const verify = (env, email, code, headers) => call(env, "POST", "/api/login/verify", { email, code }, headers);
const lastCode = (env) => env.mails.at(-1).subject.match(/\d{6}/)[0];
const wrong = (code) => String((Number(code) + 1) % 1e6).padStart(6, "0");
const signIn = async (env, email) => {
  assert.equal((await ask(env, email)).status, 200);
  const res = await verify(env, email, lastCode(env));
  assert.equal(res.status, 200);
  return res.cookie;
};
const count = (env, table) => env.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const me = (env, headers) => call(env, "GET", "/api/me", undefined, headers);

test("login: mail, code, cookie, /api/me; the second sign-in of an address is the same house", async (t) => {
  clock(t);
  const env = fakeEnv();
  const sent = await ask(env, "  Ana@X.com ");
  assert.deepEqual([sent.status, sent.body, sent.set], [200, {}, null]);
  const [mail] = env.mails;
  const code = lastCode(env);
  assert.deepEqual([mail.to, mail.from], [ANA, { email: "hola@mihornero.com", name: "Hornero" }]);
  for (const part of [mail.subject, mail.text, mail.html]) assert.ok(part.includes(code));
  assert.equal(count(env, "users"), 0); // asking creates nothing

  const ok = await verify(env, "ANA@x.com", code);
  assert.deepEqual([ok.status, ok.body], [200, {}]);
  assert.match(ok.set, /^__Host-hornero=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=15552000$/);
  assert.deepEqual((await me(env, ok.cookie)).body, { email: ANA, house: 2, recipes_left: 2 });
  assert.deepEqual({ ...env.db.prepare("SELECT id, personal FROM houses WHERE id = 2").get() }, { id: 2, personal: 0 });
  const nobody = await me(env);
  assert.deepEqual([nobody.status, nobody.body], [200, { email: null, house: null }]); // the landing asks on every visit
  assert.equal((await call(env, "GET", "/api/history")).status, 401);

  const again = await signIn(env, ANA);
  assert.notEqual(again.Cookie, ok.cookie.Cookie);
  assert.deepEqual((await me(env, again)).body, { email: ANA, house: 2, recipes_left: 2 });
  assert.deepEqual([count(env, "houses"), count(env, "users"), count(env, "sessions")], [2, 1, 2]);
});

test("login: only hashes are stored, and nothing is logged", async (t) => {
  clock(t);
  const logged = [];
  for (const k of ["log", "error", "warn", "info"]) t.mock.method(console, k, (...a) => logged.push(a.join(" ")));
  const env = fakeEnv();
  await ask(env, ANA);
  const code = lastCode(env);
  const dump = () => JSON.stringify(["login_codes", "login_counts", "sessions", "users"].map((tb) => env.db.prepare(`SELECT * FROM ${tb}`).all()));
  assert.ok(!dump().includes(code));
  for (const plain of [code, `code:${ANA}:${code}`, ANA + code]) assert.ok(!dump().includes(createHash("sha256").update(plain).digest("base64url")));
  const { cookie } = await verify(env, ANA, code);
  const token = cookie.Cookie.split("=")[1];
  assert.ok(!dump().includes(token) && !dump().includes("1.1.1.1"));
  assert.equal(env.db.prepare("SELECT token_hash FROM sessions").get().token_hash, createHash("sha256").update(token).digest("base64url"));
  env.EMAIL.send = async () => { throw Object.assign(new Error(`bad address ${BETO}`), { code: "E_DELIVERY_FAILED" }); };
  assert.equal((await ask(env, BETO)).status, 502);
  env.DB.prepare = () => { throw new Error(`failed for ${ANA} ${code} ${token}`); };
  assert.equal((await me(env, cookie)).status, 500);
  assert.ok(logged.length >= 2);
  for (const secret of [ANA, BETO, code, token]) assert.ok(!logged.join("\n").includes(secret), logged.join("\n"));
});

test("login: a code works once, for ten minutes, for its address, and only the last one sent", async (t) => {
  clock(t);
  const env = fakeEnv();
  await ask(env, ANA);
  const first = lastCode(env);
  const bad = await verify(env, BETO, first);
  assert.equal(bad.status, 400);
  await ask(env, ANA);
  const second = lastCode(env);
  if (second !== first) assert.equal((await verify(env, ANA, first)).status, 400); // replaced
  assert.equal((await verify(env, ANA, second)).status, 200);
  const replay = await verify(env, ANA, second);
  assert.deepEqual([replay.status, replay.set, replay.body], [400, null, bad.body]);

  await ask(env, ANA);
  t.mock.timers.setTime(NOW + 10 * MINUTE);
  const late = await verify(env, ANA, lastCode(env));
  assert.deepEqual([late.status, late.body], [400, bad.body]); // same words as a wrong one
  await ask(env, ANA);
  t.mock.timers.setTime(NOW + 20 * MINUTE - 1);
  assert.equal((await verify(env, ANA, lastCode(env))).status, 200);
  for (const code of [undefined, "", "12345", "1234567", "12345a", " 12345", {}]) assert.equal((await verify(env, ANA, code)).status, 400);
});

test("login: five tries per code, also when they arrive together; the sixth fails with the right code", async (t) => {
  clock(t);
  const env = fakeEnv();
  await ask(env, ANA);
  let code = lastCode(env);
  for (let i = 0; i < 4; i++) assert.equal((await verify(env, ANA, wrong(code))).status, 400);
  assert.equal((await verify(env, ANA, code)).status, 200); // the fifth
  await ask(env, ANA);
  code = lastCode(env);
  await Promise.all(Array.from({ length: 5 }, () => verify(env, ANA, wrong(code))));
  assert.equal((await verify(env, ANA, code)).status, 400);
  t.mock.timers.setTime(NOW + DAY); // those were the address's ten of the day
  await ask(env, ANA);
  assert.equal((await verify(env, ANA, lastCode(env))).status, 200); // a new code starts again
});

test("login: simultaneous verifies leave one house, one user and one session", async (t) => {
  clock(t);
  const env = fakeEnv();
  await ask(env, ANA);
  const code = lastCode(env);
  const all = await Promise.all(Array.from({ length: 4 }, () => verify(env, ANA, code)));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 400, 400, 400]);
  assert.deepEqual([count(env, "houses"), count(env, "users"), count(env, "sessions")], [2, 1, 1]);
  // Two new addresses at once: a house each.
  await ask(env, BETO);
  const beto = lastCode(env);
  await ask(env, "caro@x.com");
  const two = await Promise.all([verify(env, BETO, beto), verify(env, "caro@x.com", lastCode(env))]);
  const houses = await Promise.all(two.map(async (r) => (await me(env, r.cookie)).body.house));
  assert.deepEqual(houses.sort(), [3, 4]);
  // A step that fails takes the house back with it, and leaves the code to try again.
  await ask(env, "dani@x.com");
  env.db.exec("CREATE TRIGGER broken BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'x'); END");
  assert.equal((await verify(env, "dani@x.com", lastCode(env))).status, 500);
  assert.deepEqual([count(env, "houses"), count(env, "users")], [4, 3]);
  env.db.exec("DROP TRIGGER broken");
  assert.equal((await verify(env, "dani@x.com", lastCode(env))).status, 200);
});

test("login: asking answers the same, with the same queries, for an address with an account and one without", async (t) => {
  clock(t);
  const env = fakeEnv();
  await signIn(env, ANA);
  const seen = [];
  for (const email of [ANA, BETO]) {
    env.sql.length = 0;
    const { status, body, set } = await ask(env, email);
    seen.push({ status, body, set, sql: [...env.sql] });
  }
  assert.deepEqual(seen[0], seen[1]);
  assert.doesNotMatch(seen[0].sql.join(" "), /users/);
  // Nor does a wrong code tell.
  const [a, b] = [await verify(env, ANA, "x"), await verify(env, "nadie@x.com", "000000")];
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
});

test("login: what is not an address is a 400, before any mail or query", async () => {
  const env = fakeEnv();
  for (const email of [undefined, null, 7, "", "ana", "ana@x", "a b@x.com", "ana@x.com,beto@x.com", "ana@x.com\nBcc: b@x.com", "<ana@x.com>", "аna@x.com", "a".repeat(250) + "@x.com"]) {
    const res = await ask(env, email);
    assert.equal(res.status, 400, String(email));
    assert.equal(typeof res.body.error, "string");
  }
  assert.deepEqual([env.sql, env.mails], [[], []]);
  assert.equal(emailOf(" Ana+1@Sub.X.com "), "ana+1@sub.x.com");
});

test("login: sending is limited per address and per IP, and opens again when the time passes", async (t) => {
  clock(t);
  const env = fakeEnv();
  const ip = (n) => ({ "CF-Connecting-IP": `2.2.2.${n}` });
  for (let i = 0; i < 10; i++) assert.equal((await ask(env, ANA, ip(i))).status, 200);
  const over = await ask(env, ANA, ip(99));
  assert.equal(over.status, 429);
  assert.equal(typeof over.body.error, "string");
  assert.equal(env.mails.length, 10);
  t.mock.timers.setTime(NOW + DAY);
  assert.equal((await ask(env, ANA)).status, 200);

  env.mails.length = 0;
  const v6 = (n) => ({ "CF-Connecting-IP": `2001:db8:1:2:${n}::1` }); // one customer's /64
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => ask(env, `p${i}@x.com`, v6(i + 1))));
  assert.equal(all.filter((r) => r.status === 200).length, 30);
  assert.equal(env.mails.length, 30);
  assert.equal((await ask(env, "q@x.com", { "CF-Connecting-IP": "2001:db8:1:3::1" })).status, 200);
  t.mock.timers.setTime(NOW + DAY + HOUR);
  assert.equal((await ask(env, "q@x.com", v6(1))).status, 200);
});

test("login: new codes do not buy more guesses: tries are limited per address and per IP too", async (t) => {
  clock(t);
  const env = fakeEnv();
  const ip = (n) => ({ "CF-Connecting-IP": `3.3.3.${n}` });
  let code;
  for (let c = 0; c < 2; c++) {
    await ask(env, ANA, ip(c));
    code = lastCode(env);
    for (let i = 0; i < 5; i++) assert.equal((await verify(env, ANA, wrong(code), ip(c))).status, 400);
  }
  await ask(env, ANA, ip(7));
  assert.equal((await verify(env, ANA, lastCode(env), ip(7))).status, 429); // the 11th of the day, though right
  assert.equal(count(env, "sessions"), 0);
  // Guessing at an address with no live code does not use up its tries.
  for (let i = 0; i < 40; i++) assert.equal((await verify(env, BETO, "000000", ip(50))).status, 400);
  await ask(env, BETO);
  assert.equal((await verify(env, BETO, lastCode(env))).status, 200);
  for (let i = 0; i < 100; i++) await verify(env, `p${i}@x.com`, "000000", ip(60));
  assert.equal((await verify(env, "z@x.com", "000000", ip(60))).status, 429);
});

test("login: with no mail binding, no secret or a mail that fails it is a 502 and no code is stored", async (t) => {
  clock(t);
  t.mock.method(console, "error", () => {});
  for (const missing of ["EMAIL", "LOGIN_SECRET"]) {
    const env = fakeEnv();
    delete env[missing];
    const res = await ask(env, ANA);
    assert.equal(res.status, 502);
    assert.equal(typeof res.body.error, "string");
    assert.deepEqual([env.sql, env.mails], [[], []]);
    assert.equal((await verify(env, ANA, "123456")).status, 400);
  }
  const env = fakeEnv();
  await ask(env, ANA);
  const { send } = env.EMAIL;
  env.EMAIL.send = async () => { throw Object.assign(new Error("x"), { code: "E_DAILY_LIMIT_EXCEEDED" }); };
  assert.equal((await ask(env, BETO)).status, 502);
  assert.equal(count(env, "login_codes"), 1);
  assert.equal((await ask(env, ANA)).status, 502);
  env.EMAIL.send = send;
  assert.equal((await verify(env, ANA, lastCode(env))).status, 200); // the one that did arrive still works
});

test("login: name+tag@ shares the send limit of name@, and is still another account", async (t) => {
  clock(t);
  const env = fakeEnv();
  const ip = (n) => ({ "CF-Connecting-IP": `4.4.4.${n}` });
  const ana = await signIn(env, ANA), tag = await signIn(env, "ana+1@x.com");
  assert.notEqual((await me(env, ana)).body.house, (await me(env, tag)).body.house);
  for (let i = 2; i < 10; i++) assert.equal((await ask(env, `ana+${i}@x.com`, ip(i))).status, 200);
  for (const email of [ANA, "ana+1@x.com", "ana+otra+vez@x.com"]) assert.equal((await ask(env, email, ip(50))).status, 429, email);
  assert.equal(env.mails.length, 10);
  for (const email of ["ana@y.com", "+ana@x.com", "+beto@x.com"]) assert.equal((await ask(env, email, ip(51))).status, 200, email);
});

test("login: at most 100 mails a day in all, also when asked together; the address keeps its own limit", async (t) => {
  clock(t);
  const env = fakeEnv();
  const ip = (n) => ({ "CF-Connecting-IP": `5.5.${n}.1` });
  const all = await Promise.all(Array.from({ length: 110 }, (_, i) => ask(env, `p${i}@x.com`, ip(i))));
  assert.deepEqual([200, 429].map((s) => all.filter((r) => r.status === s).length), [100, 10]);
  assert.equal(env.mails.length, 100);
  t.mock.timers.setTime(NOW + DAY - 1);
  for (let i = 0; i < 12; i++) assert.equal((await ask(env, ANA, ip(200 + i))).status, 429);
  t.mock.timers.setTime(NOW + DAY);
  assert.equal((await ask(env, ANA)).status, 200); // the twelve refused did not use up hers
});

test("login: a send that fails gives its count back to the address and to the total, not to the IP", async (t) => {
  clock(t);
  t.mock.method(console, "error", () => {});
  const env = fakeEnv();
  const ip = (n) => ({ "CF-Connecting-IP": `6.6.${n}.1` });
  const { send } = env.EMAIL;
  let tried = 0;
  env.EMAIL.send = async () => { tried++; throw Object.assign(new Error("x"), { code: "E_INTERNAL_SERVER_ERROR" }); };
  for (let i = 0; i < 12; i++) assert.equal((await ask(env, ANA, ip(i))).status, 502);
  for (let i = 0; i < 100; i++) assert.equal((await ask(env, `p${i}@x.com`, ip(20 + i))).status, 502);
  tried = 0;
  for (let i = 0; i < 40; i++) await ask(env, BETO, ip(150));
  assert.equal(tried, 30);
  // Counted before the send: twenty at once reach the mail service ten times, though all of them fail.
  tried = 0;
  await Promise.all(Array.from({ length: 20 }, (_, i) => ask(env, "caro@x.com", ip(160 + i))));
  assert.equal(tried, 10);
  env.EMAIL.send = send;
  assert.equal((await ask(env, "caro@x.com", ip(180))).status, 200); // the ten refused were not counted
  for (let i = 0; i < 10; i++) assert.equal((await ask(env, ANA, ip(190 + i))).status, 200);
  assert.equal((await ask(env, ANA, ip(201))).status, 429); // what was refused or failed gave no extra
});

test("logout: the session is gone, so the old cookie is too; other sessions stay", async (t) => {
  clock(t);
  const env = fakeEnv();
  const phone = await signIn(env, ANA), tablet = await signIn(env, ANA);
  const out = await call(env, "POST", "/api/logout", undefined, phone);
  assert.deepEqual([out.status, out.body], [200, {}]);
  assert.match(out.set, /^__Host-hornero=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0$/);
  assert.deepEqual((await me(env, phone)).body, { email: null, house: null });
  assert.equal((await me(env, tablet)).status, 200);
  assert.equal(count(env, "sessions"), 1);
  assert.equal((await call(env, "POST", "/api/logout")).status, 200); // signed out already
});

test("session: extended at most once a week, with no write in between, and it expires", async (t) => {
  clock(t);
  const env = fakeEnv();
  const cookie = await signIn(env, ANA);
  const writes = () => env.sql.splice(0).filter((q) => !/^SELECT/.test(q)).length;
  writes();
  for (const at of [0, DAY, 7 * DAY - 1]) {
    t.mock.timers.setTime(NOW + at);
    const res = await me(env, cookie);
    assert.deepEqual([res.status, res.set, writes()], [200, null, 0]);
  }
  t.mock.timers.setTime(NOW + 7 * DAY);
  const renewed = await me(env, cookie);
  assert.deepEqual(renewed.cookie, cookie); // same token, new life
  assert.match(renewed.set, /Max-Age=15552000$/);
  assert.equal(writes(), 1);
  assert.deepEqual([(await me(env, cookie)).set, writes()], [null, 0]);
  t.mock.timers.setTime(NOW + 187 * DAY - 1);
  assert.equal((await me(env, cookie)).status, 200); // renewed here again
  t.mock.timers.setTime(NOW + 187 * DAY - 1 + 180 * DAY);
  assert.deepEqual((await me(env, cookie)).body, { email: null, house: null });
});

test("session: a renewal that can't be written answers as usual, without a new cookie, and the next request renews", async (t) => {
  clock(t);
  const log = t.mock.method(console, "error", () => {});
  const env = fakeEnv();
  const cookie = await signIn(env, ANA);
  t.mock.timers.setTime(NOW + 8 * DAY);
  env.db.exec("CREATE TRIGGER broken BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'x'); END");
  const res = await me(env, cookie);
  assert.deepEqual([res.status, res.body.email, res.set], [200, ANA, null]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["renew error", "Error"]]);
  env.db.exec("DROP TRIGGER broken");
  assert.match((await me(env, cookie)).set, /Max-Age=15552000$/);
});

test("cross-site: a request that changes something is refused, with the cookie and on the sign-in routes", async (t) => {
  clock(t);
  const env = fakeEnv();
  const cookie = await signIn(env, ANA);
  await ask(env, ANA);
  const code = lastCode(env);
  const before = [count(env, "sessions"), env.mails.length];
  const foreign = [
    { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.com" },
    { "Sec-Fetch-Site": "same-site", Origin: "http://evil.x" },
    { "Sec-Fetch-Site": "none" },
    { "Sec-Fetch-Site": "", Origin: "https://evil.com" },
    { "Sec-Fetch-Site": "", Origin: "null" },
    { "Sec-Fetch-Site": "" }, // says nothing
  ];
  for (const from of foreign) {
    for (const [method, path, body] of [
      ["POST", "/api/login", { email: BETO }],
      ["POST", "/api/login/verify", { email: ANA, code }],
      ["POST", "/api/logout"],
      ["POST", "/api/memory", { lines: [] }],
      ["DELETE", "/api/history/1"],
    ]) {
      const res = await call(env, method, path, body, { ...cookie, ...from });
      assert.deepEqual([res.status, res.set], [403, null], `${path} ${JSON.stringify(from)}`);
    }
  }
  assert.deepEqual([count(env, "sessions"), env.mails.length], before);
  assert.equal((await me(env, { ...cookie, ...foreign[0] })).status, 200); // reading changes nothing, and the page can't see it
  // A browser without Sec-Fetch-Site is known by its Origin.
  assert.equal((await call(env, "DELETE", "/api/history/1", undefined, { ...cookie, "Sec-Fetch-Site": "", Origin: "http://x" })).status, 404);
  // The household's phones send the code, which no other page has: as before.
  assert.equal((await call(env, "DELETE", "/api/history/1", undefined, { "X-Hornero-Code": CODE, ...foreign[0] })).status, 404);
});

test("two accounts, through their cookies: neither sees, changes or deletes what the other has", async (t) => {
  clock(t);
  const env = fakeEnv();
  const ana = await signIn(env, ANA), beto = await signIn(env, BETO);
  const plan = { dish: "Pan", assumption: "", steps: [{ program: "P01", purpose: "Cocción", temp_c: 200, minutes: 40, position: "B", preheat_min: 10, accessory: "", note: "" }], tip: "" };
  const day = { idea: { id: null, dish: "Pan", plan, recipe: { servings: "4", ingredients: [], steps: [] }, recipe_src: "sonnet" }, slots: {} };
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (0, '2026-12-10', ?, 0)").run(JSON.stringify(day));
  const saved = await call(env, "POST", "/api/today/save", { day: "2026-12-10" }, ana);
  assert.equal(saved.status, 200);
  const list = async (who) => (await call(env, "GET", "/api/history", undefined, who)).body.map((r) => r.id);
  assert.deepEqual([await list(ana), await list(beto), await list({ "X-Hornero-Code": CODE })], [[saved.body.id], [], []]);
  for (const who of [beto, { "X-Hornero-Code": CODE }]) {
    assert.equal((await call(env, "POST", `/api/history/${saved.body.id}`, { favorite: false }, who)).status, 404);
    assert.equal((await call(env, "DELETE", `/api/history/${saved.body.id}`, undefined, who)).status, 404);
  }
  assert.deepEqual(await list(ana), [saved.body.id]);
  for (const who of [ana, beto, { "X-Hornero-Code": CODE }]) await call(env, "GET", "/api/cook", undefined, who);
  assert.equal(new Set(env.timers).size, 3);
});

test("the household's code: it alone decides, as before, and works with migration 0012 not applied", async (t) => {
  clock(t);
  const env = fakeEnv(files.filter((f) => f < "0012"));
  const house = { "X-Hornero-Code": CODE };
  const bare = { "Sec-Fetch-Site": "" }; // what a request says about its page is not looked at
  assert.deepEqual((await me(env, { ...house, ...bare })).body, { email: null, house: 1, recipes_left: null });
  assert.equal((await call(env, "GET", "/api/history", undefined, house)).status, 200);
  assert.equal((await call(env, "POST", "/api/memory", { lines: [], base: [] }, { ...house, ...bare })).status, 200);
  assert.doesNotMatch(env.sql.join(" "), /users|sessions|login_/);
  const bad = await me(env, { "X-Hornero-Code": "nope" });
  assert.deepEqual([bad.status, bad.body], [401, { error: "Código incorrecto." }]);

  const full = fakeEnv();
  const ana = await signIn(full, ANA);
  assert.equal((await me(full, { ...ana, ...house })).body.house, 1);
  assert.equal((await me(full, { ...ana, "X-Hornero-Code": "nope" })).status, 401);
  // The page sends the header empty on a phone with an account: no code, so the cookie decides, with its rules.
  const empty = { "X-Hornero-Code": "" };
  assert.deepEqual((await me(full, { ...ana, ...empty })).body, { email: ANA, house: 2, recipes_left: 2 });
  assert.deepEqual((await me(full, empty)).body, { email: null, house: null });
  assert.equal((await call(full, "DELETE", "/api/history/1", undefined, { ...ana, ...empty, "Sec-Fetch-Site": "cross-site" })).status, 403);
  // The gate counts sign-in too, before anything else.
  full.GATE_LIMIT = { limit: async () => ({ success: false }) };
  full.sql.length = 0;
  for (const path of ["/api/login", "/api/login/verify", "/api/logout"]) assert.equal((await call(full, "POST", path, { email: ANA, code: "000000" })).status, 429);
  assert.deepEqual(full.sql, []);
});

test("newCode: six digits, and a draw past the last whole million is drawn again", () => {
  const draws = (...list) => (a) => ((a[0] = list.shift()), a);
  assert.equal(newCode(draws(7)), "000007");
  assert.equal(newCode(draws(4_293_999_999)), "999999");
  assert.equal(newCode(draws(4_294_000_000, 2 ** 32 - 1, 42)), "000042");
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^\d{6}$/);
});

test("sweep: the 08:00 run removes what expired and nothing else, last, and its failure is only logged", async (t) => {
  clock(t);
  const errors = [];
  t.mock.method(console, "error", (...a) => errors.push(a.join(" ")));
  const env = fakeEnv();
  const old = await signIn(env, ANA);
  await ask(env, BETO);
  t.mock.timers.setTime(NOW + 180 * DAY);
  const live = await signIn(env, BETO);
  await ask(env, ANA);
  await sweep(env);
  assert.deepEqual([count(env, "sessions"), count(env, "login_codes"), count(env, "users"), count(env, "houses")], [1, 1, 2, 3]);
  assert.equal(env.db.prepare("SELECT MIN(resets_at) > ? AS later FROM login_counts").get(Date.now()).later, 1);
  assert.deepEqual([(await me(env, old)).body.house, (await me(env, live)).body.house !== null], [null, true]);

  // Through the trigger: nothing to summarize and the days already made, so only the clean-up writes.
  t.mock.timers.setTime(NOW + 400 * DAY);
  const at = Date.parse(new Date().toISOString().slice(0, 10) + "T08:00:00Z");
  const day = new Date(at).toISOString().slice(0, 10);
  for (const house of [0, 1]) env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (?, ?, '{}', 0)").run(house, day);
  const noModel = () => assert.fail("no model call expected");
  const { batch } = env.DB;
  env.DB.batch = async () => { throw new Error("no such table"); };
  await scheduled(at, env, noModel);
  assert.equal(count(env, "sessions"), 1);
  assert.deepEqual(errors, ["sweep error Error"]);
  env.DB.batch = batch;
  env.sql.length = 0;
  await scheduled(at, env, noModel);
  assert.deepEqual([count(env, "sessions"), count(env, "login_codes"), count(env, "login_counts")], [0, 0, 0]);
  assert.match(env.sql.at(-1), /DELETE FROM sessions/);
  // A day that can't be made fails the run as before, and the clean-up still happens.
  env.db.exec("DELETE FROM house_daily");
  env.db.prepare("INSERT INTO login_counts (key, n, resets_at) VALUES ('k', 1, 1)").run();
  await assert.rejects(scheduled(at, env, () => ({ beta: { messages: { create: async () => { throw new Error("down"); } } } })));
  assert.equal(count(env, "login_counts"), 0);
});

test("migration 0012: over a database in use every row stays, and the code before it finds its tables as they were", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, files.filter((f) => f < "0012"));
  db.exec("INSERT INTO houses (personal) VALUES (0)");
  db.exec("INSERT INTO history (house_id, dish, plan, dish_key, quantity_key) VALUES (1, 'Pan', '{}', 'pan', ''), (2, 'Tarta', '{}', 'tarta', '')");
  db.exec("INSERT INTO house_settings (house_id, name, value) VALUES (1, 'daily_hour', '7')");
  db.exec("INSERT INTO push_subs (house_id, endpoint, p256dh, auth, created_at) VALUES (2, 'https://p/a', 'k', 's', 8)");
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const rows = () => tables.filter((x) => /^CREATE TABLE/.test(x.sql)).map((x) => db.prepare(`SELECT * FROM ${x.name}`).all());
  const before = rows();
  migrate(db, files.filter((f) => f.startsWith("0012")));
  assert.deepEqual(rows(), before);
  const after = new Map(db.prepare("SELECT name, sql FROM sqlite_master").all().map((x) => [x.name, x.sql]));
  for (const { name, sql } of tables) assert.equal(after.get(name), sql);
});

test("login: /api/me drops the cookie of a dead session; no other answer does, nor without a cookie", async (t) => {
  clock(t);
  const env = fakeEnv(), dead = { Cookie: `__Host-hornero=${"x".repeat(43)}` };
  const res = await me(env, dead);
  assert.deepEqual([res.status, res.body], [200, { email: null, house: null }]);
  assert.match(res.set, /^__Host-hornero=;.*Max-Age=0/);
  assert.equal((await me(env)).set, null);
  const other = await call(env, "GET", "/api/history", undefined, dead);
  assert.deepEqual([other.status, other.set], [401, null]);
  assert.equal((await me(env, await signIn(env, ANA))).set, null);
});

// ---- feedback ----

const tell = (env, text, headers) => call(env, "POST", "/api/feedback", { text }, headers);
const counts = (env) => Object.fromEntries(env.db.prepare("SELECT key, n FROM login_counts WHERE key LIKE 'feedback:%'").all().map((r) => [r.key, r.n]));

test("feedback: it is mailed as plain text to Hornero, with the account to answer to; the household has none", async (t) => {
  clock(t);
  const env = fakeEnv(), ana = await signIn(env, ANA);
  env.mails.length = 0;
  const base = { from: { email: "hola@mihornero.com", name: "Hornero" }, to: "hola@mihornero.com", subject: "Opinión sobre Hornero" };
  const res = await tell(env, "  Me gusta.\n<b>Falta</b> algo \n", ana);
  assert.deepEqual([res.status, res.body], [200, {}]);
  assert.equal((await tell(env, "x".repeat(2000), { "X-Hornero-Code": CODE })).status, 200);
  assert.deepEqual(env.mails, [{ ...base, text: "Me gusta.\n<b>Falta</b> algo\n\n(Cuenta 2)", replyTo: ANA }, { ...base, text: "x".repeat(2000) + "\n\n(Cuenta 1)" }]);
  assert.deepEqual(counts(env), { "feedback:2": 1, "feedback:all": 2, "feedback:1": 1 });
});

test("feedback: empty, too long, not a string, signed out or from another page sends and counts nothing", async (t) => {
  clock(t);
  const env = fakeEnv(), ana = await signIn(env, ANA);
  env.mails.length = 0;
  for (const text of ["", "  \n ", "x".repeat(2001), 5, null, ["x"], undefined]) assert.equal((await tell(env, text, ana)).status, 400, String(text).slice(0, 9));
  assert.equal((await tell(env, "x".repeat(20_001), ana)).status, 413);
  assert.equal((await tell(env, "Hola")).status, 401);
  assert.equal((await tell(env, "Hola", { ...ana, "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await call(env, "GET", "/api/feedback", undefined, ana)).status, 404);
  env.MODEL_LIMIT = { limit: async ({ key }) => ({ success: key !== "feedback:2" }) };
  assert.equal((await tell(env, "Hola", ana)).status, 429);
  assert.deepEqual([env.mails, counts(env)], [[], {}]);
});

test("feedback: 5 a day per house and 20 in all, until the UTC day turns", async (t) => {
  clock(t);
  const env = fakeEnv(), ana = await signIn(env, ANA), beto = await signIn(env, BETO);
  env.mails.length = 0;
  const all = await Promise.all(Array.from({ length: 8 }, () => tell(env, "Hola", ana)));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 429, 429, 429]);
  assert.match(all.find((r) => r.status === 429).body.error, /mañana/);
  assert.equal(env.mails.length, 5);
  assert.equal((await tell(env, "Hola", beto)).status, 200); // another house still can
  env.db.prepare("UPDATE login_counts SET n = 19 WHERE key = 'feedback:all'").run();
  assert.deepEqual([(await tell(env, "Hola", beto)).status, (await tell(env, "Hola", beto)).status], [200, 429]);
  assert.deepEqual(counts(env), { "feedback:2": 5, "feedback:3": 2, "feedback:all": 20 }); // what is refused takes no place
  const midnight = (Math.floor(NOW / 864e5) + 1) * 864e5;
  t.mock.timers.setTime(midnight - 1);
  assert.equal((await tell(env, "Hola", ana)).status, 429);
  t.mock.timers.setTime(midnight);
  assert.equal((await tell(env, "Hola", ana)).status, 200);
  assert.deepEqual([counts(env)["feedback:2"], counts(env)["feedback:all"]], [1, 1]);
});

test("feedback: one that could not be sent says so, uses no place, and what it said is neither stored nor logged", async (t) => {
  clock(t);
  const logged = [];
  for (const k of ["log", "error", "warn", "info"]) t.mock.method(console, k, (...a) => logged.push(a.join(" ")));
  const env = fakeEnv(), ana = await signIn(env, ANA), { EMAIL } = env;
  assert.equal((await tell(env, "secreto uno", ana)).status, 200);
  env.EMAIL = { send: async (m) => { throw Object.assign(new Error(m.text + m.replyTo), { code: "E_DAILY_LIMIT_EXCEEDED" }); } };
  for (let i = 0; i < 6; i++) assert.equal((await tell(env, "secreto dos", ana)).status, 502);
  delete env.EMAIL;
  const res = await tell(env, "secreto tres", ana);
  assert.equal(res.status, 502);
  assert.match(res.body.error, /No pudimos enviar/);
  assert.deepEqual(counts(env), { "feedback:2": 1, "feedback:all": 1 });
  const tables = env.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => env.db.prepare(`SELECT * FROM ${r.name}`).all());
  assert.ok(logged.join().includes("E_DAILY_LIMIT_EXCEEDED"));
  assert.doesNotMatch(logged.join("\n") + JSON.stringify(tables), /secreto/);
  assert.ok(!logged.join("\n").includes(ANA));
  env.EMAIL = EMAIL;
  assert.equal((await tell(env, "ahora sí", ana)).status, 200);
});
