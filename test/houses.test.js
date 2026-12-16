// Houses (migration 0011): the migration itself, and that no route, push or timer of one house reaches another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handle, cron, dailyPush, remember } from "../src/index.js";
import { withCooking } from "../src/cook.js";
import { AURORA, FIRES, GENERAL, PANS, cleanPlan } from "../src/oven.js";
import { b64u, pushAll } from "../src/push.js";

const CODE = "test-code";
const DAY = "2026-12-10";
const NOON = Date.parse("2026-12-10T15:00:00Z"); // 12:00 in Argentina
const MIGRATIONS = new URL("../migrations/", import.meta.url);
const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const migrate = (db, list) => list.forEach((f) => db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")));
const json = (v) => JSON.stringify(v);

// ---- migration ----

test("migration 0011: every row is there for house 1, and the code before it keeps working", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, files.filter((f) => f < "0011"));
  db.exec(`INSERT INTO history (id, dish, plan, dish_key, quantity_key, favorite, note, recipe, recipe_src, recipe_claimed_at, plan_base, note_applied, created_at)
    VALUES (7, 'Tarta', '{}', 'tarta', '4', 1, 'rica', '{"a":1}', 'mine', 5, '{"b":2}', 'rica', '2026-12-01 10:00:00'), (9, 'Pan', '{}', 'pan', '', 0, '', NULL, NULL, NULL, NULL, NULL, '2026-12-02 10:00:00')`);
  db.exec("INSERT INTO daily (day, data, row_id, claimed_at, failed_at, pushed_at) VALUES ('2026-12-01', '{}', 7, 1, NULL, 3), ('2026-12-02', NULL, NULL, 4, 5, NULL)");
  db.exec("INSERT INTO settings (name, value) VALUES ('daily_hour', '7')");
  db.exec(`UPDATE memory SET lines = '[{"text":"x","mine":true}]', dropped = '["y"]', source = 's', updated_at = 'u', rev = 4`);
  db.exec("INSERT INTO push_subs (endpoint, p256dh, auth, daily, created_at) VALUES ('https://p/a', 'k', 's', 0, 8)");
  const tables = ["history", "daily", "settings", "memory", "push_subs"];
  const all = (t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all().map((r) => ({ ...r }));
  const before = Object.fromEntries(tables.map((t) => [t, all(t)]));

  migrate(db, files.filter((f) => f >= "0011"));
  assert.deepEqual(db.prepare("SELECT id, personal FROM houses").all().map((r) => ({ ...r })), [{ id: 1, personal: 1 }]);
  const of1 = (rows) => rows.map((r) => ({ ...r, house_id: 1 }));
  for (const t of ["history", "push_subs"]) assert.deepEqual(all(t), of1(before[t]), t);
  for (const t of ["daily", "settings"]) assert.deepEqual(all("house_" + t), of1(before[t]), t);
  assert.deepEqual(all("house_memory"), before.memory.map(({ id, ...r }) => ({ ...r, house_id: 1 })));
  for (const t of ["daily", "settings", "memory"]) assert.deepEqual(all(t), before[t], t + " is left as it was");

  // The writes of the code before 0011 that name a constraint or leave the new column out.
  db.exec("INSERT INTO history (dish, quantity, plan, dish_key, quantity_key) VALUES ('Flan', '', '{}', 'flan', '')");
  assert.deepEqual({ ...db.prepare("SELECT id, house_id FROM history WHERE dish = 'Flan'").get() }, { id: 10, house_id: 1 });
  db.exec("INSERT INTO push_subs (endpoint, p256dh, auth, daily, created_at) VALUES ('https://p/a', 'k2', 's', 1, 9) ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh");
  db.exec("INSERT INTO daily (day, claimed_at) VALUES ('2026-12-02', 9) ON CONFLICT (day) DO UPDATE SET claimed_at = excluded.claimed_at WHERE data IS NULL");
  db.exec("INSERT INTO settings (name, value) VALUES ('daily_hour', '8') ON CONFLICT (name) DO UPDATE SET value = excluded.value");
  db.exec("UPDATE memory SET lines = '[]', rev = rev + 1 WHERE id = 1 AND rev = 4");
  assert.equal(all("memory")[0].rev, 5);

  // A write that forgets the house fails instead of landing in one.
  assert.throws(() => db.exec("INSERT INTO house_daily (day, claimed_at) VALUES ('2026-12-03', 1)"), /NOT NULL/);
  assert.throws(() => db.exec("INSERT INTO house_settings (name, value) VALUES ('x', '1')"), /NOT NULL/);
});

test("every query on a table with houses names the house", () => {
  for (const f of readdirSync(new URL("../src/", import.meta.url))) {
    const src = readFileSync(new URL("../src/" + f, import.meta.url), "utf8");
    // From each string that starts a statement to the end of its call, so a query split over lines counts whole.
    for (const [sql] of src.matchAll(/["`](SELECT|INSERT|UPDATE|DELETE)\b[^]*?["`]\s*[,)]/g)) {
      assert.doesNotMatch(sql, /\b(FROM|INTO|UPDATE|JOIN) (daily|memory|settings)\b/, f);
      const uses = sql.match(/\b(FROM|INTO|UPDATE|JOIN) (history|push_subs|house_\w+)\b/g)?.length ?? 0;
      assert.ok((sql.match(/house_id/g)?.length ?? 0) >= uses, `${f}: ${sql}`);
    }
  }
});

// ---- two houses ----

// D1 and the timer objects by name, as the runtime gives them: the real Cook, sending through the real pushAll.
async function fakeEnv() {
  const db = new DatabaseSync(":memory:");
  migrate(db, files);
  const stmt = (st, args = []) => ({
    bind: (...a) => stmt(st, a),
    first: async () => st.get(...args) ?? null,
    all: async () => ({ results: st.all(...args) }),
    rows: () => st.all(...args),
    run: async () => ({ success: true, meta: { changes: st.run(...args).changes } }),
  });
  const batch = async (list) => {
    db.exec("BEGIN");
    try {
      const out = list.map((s) => ({ results: s.rows() }));
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const env = { db, HORNERO_CODE: CODE, VAPID_PRIVATE_KEY: json(await crypto.subtle.exportKey("jwk", privateKey)), DB: { prepare: (sql) => stmt(db.prepare(sql)), batch } };
  const Cook = withCooking(class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } });
  env.cooks = {};
  env.COOK = { getByName: (name) => (env.cooks[name] ??= cookObject(Cook, env)) };
  return env;
}
function cookObject(Cook, env) {
  const data = new Map();
  const storage = {
    data,
    alarm: null,
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => void data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    setAlarm: async (t) => { storage.alarm = t; },
    deleteAlarm: async () => { storage.alarm = null; },
    deleteAll: async () => { data.clear(); storage.alarm = null; },
  };
  return new Cook({ storage }, env);
}

// Acts as a phone of a house: house 1 with the household's code, any other with the cookie of a user of its own.
const as = (env, house) => async (method, path, body, make = () => assert.fail("no model call expected"), ctx) => {
  const headers = house === 1 ? { "X-Hornero-Code": CODE } : { Cookie: `__Host-hornero=${signedIn(env, house)}`, Origin: "http://x" };
  const res = await handle(new Request(`http://x${path}`, { method, headers, body: body === undefined ? undefined : json(body) }), env, make, ctx);
  return { status: res.status, body: await res.json() };
};
function signedIn(env, house) {
  const token = String(house).padStart(43, "0");
  env.db.prepare("INSERT OR IGNORE INTO users (id, email, house_id) VALUES (?, ?, ?)").run(house, `casa${house}@x.com`, house);
  env.db.prepare("INSERT OR IGNORE INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(createHash("sha256").update(token).digest("base64url"), house, Number.MAX_SAFE_INTEGER);
  return token;
}
const phone = async (endpoint) => {
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { endpoint, keys: { p256dh: b64u(await crypto.subtle.exportKey("raw", publicKey)), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } };
};
const pushServices = (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url) => (sent.push(url), new Response(null, { status: 201 })));
  return sent;
};
const clock = (t, now = NOON) => t.mock.timers.enable({ apis: ["Date"], now });

const plan = (dish) => ({
  dish,
  assumption: "",
  steps: [{ program: "P01", purpose: "Cocción", temp_c: 200, minutes: 40, position: "B", preheat_min: 10, accessory: "bandeja lisa", note: "" }],
  tip: "Dejalo reposar.",
});
// The same for an account: a plan for any oven.
const anyPlan = (dish) => ({ ...plan(dish), steps: [
  { program: "Horno", purpose: "Cocción", temp_c: 180, minutes: 40, position: "medio", preheat_min: 10, accessory: "asadera", note: "" },
  { program: "Grill", purpose: "Dorar", temp_c: 220, minutes: 5, position: "arriba", preheat_min: 0, accessory: "asadera", note: "Si no tenés grill, dejalo unos minutos más arriba." },
] });
const recipe = (item) => ({ servings: "4", ingredients: [{ qty: "", unit: "", item }], steps: [{ text: "Al horno.", oven: 0 }] });
const dayData = (dish, id = null, made = plan) => ({
  idea: { id, dish, plan: made(dish), recipe: recipe("harina") },
  slots: Object.fromEntries(["manana", "mediodia", "tarde", "noche"].map((s) => [s, [1, 2, 3].map((n) => ({ dish: `${dish} ${s} ${n}`, id }))])),
});
// Answers every call with one reply and keeps what it was asked.
const model = (reply) => {
  const asked = [];
  return { asked, make: () => ({ beta: { messages: { create: async (p) => (asked.push(json(p.messages)), { stop_reason: "end_turn", content: [{ type: "text", text: json(reply) }] }) } } }) };
};

const A_PHONES = ["https://web.push.apple.com/a1", "https://web.push.apple.com/a2"];
const B_PHONE = "https://web.push.apple.com/b1";

// House A is the household (1) with something in every table, "SECRETO" in each text; house B (2) is new.
async function twoHouses() {
  const env = await fakeEnv();
  env.db.exec("INSERT INTO houses (id, personal) VALUES (2, 0)");
  const row = env.db.prepare("INSERT INTO history (house_id, dish, quantity, plan, dish_key, quantity_key, favorite, note, recipe, recipe_src) VALUES (1, ?, '', ?, ?, '', 1, 'nota SECRETO', ?, ?)");
  row.run("Tarta SECRETO", json(plan("Tarta SECRETO")), "tarta secreto", json(recipe("SECRETO")), "mine");
  row.run("Pan SECRETO", json(plan("Pan SECRETO")), "pan secreto", null, null);
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, row_id, claimed_at) VALUES (1, ?, ?, NULL, 0), (1, '2026-12-09', ?, 1, 0)").run(DAY, json(dayData("Idea SECRETO")), json(dayData("Ayer SECRETO")));
  env.db.prepare("UPDATE house_memory SET lines = ?, rev = 1").run(json([{ text: "Gusto SECRETO", mine: true }]));
  env.db.exec("INSERT INTO house_settings (house_id, name, value) VALUES (1, 'daily_hour', '7')");
  const a = as(env, 1), b = as(env, 2);
  for (const e of A_PHONES) assert.equal((await a("POST", "/api/push/sub", await phone(e))).status, 200);
  assert.equal((await b("POST", "/api/push/sub", await phone(B_PHONE))).status, 200);
  // Everything stored for a house, its timer included.
  const dump = (house) => json([
    ...["history", "house_daily", "house_memory", "house_settings", "push_subs"].map((t) => env.db.prepare(`SELECT * FROM ${t} WHERE house_id = ? ORDER BY 1, 2`).all(house)),
    [...(env.cooks[house === 1 ? "house" : `house:${house}`]?.ctx.storage.data ?? [])],
  ]);
  return { env, a, b, dump };
}

test("houses: the code is house 1, and nothing a request says picks another", async () => {
  const { env } = await twoHouses();
  const get = (headers) => handle(new Request("http://x/api/history", { headers }), env);
  assert.equal((await (await get({ "X-Hornero-Code": CODE })).json()).length, 2);
  for (const h of [{}, { "X-Hornero-House": "2" }, { "X-Hornero-Code": "2" }]) assert.equal((await get(h)).status, 401);
});

test("houses: no route of B sees, changes or deletes what A has", async (t) => {
  clock(t);
  const sent = pushServices(t);
  const { env, a, b, dump } = await twoHouses();
  assert.equal((await a("POST", "/api/cook", { id: 1 })).status, 200);
  const before = dump(1), seen = [];
  const call = async (status, ...args) => {
    const r = await b(...args);
    assert.equal(r.status, status, `${args[0]} ${args[1]}: ${json(r.body)}`);
    seen.push(json(r.body));
    return r.body;
  };

  // history, with A's ids
  assert.deepEqual(await call(200, "GET", "/api/history"), []);
  for (const id of [1, 2]) {
    for (const body of [{ favorite: false }, { note: "de B" }, { dish: "De B", servings: "", ingredients: ["x"], steps: ["y"] }]) await call(404, "POST", `/api/history/${id}`, body);
    await call(404, "POST", `/api/history/${id}/recipe`);
    await call(404, "DELETE", `/api/history/${id}`);
    await call(404, "POST", "/api/cook", { id });
  }
  // the same dish A asked for is asked again for B, with nothing of A in the question
  const ai = model(anyPlan("Tarta"));
  for (const body of [{ dish: "Tarta SECRETO" }, { dish: "Tarta SECRETO", fresh: true, id: 1 }]) {
    const n = ai.asked.length;
    const r = await b("POST", "/api/suggest", body, ai.make);
    assert.equal(r.status, 200);
    assert.notEqual(r.body.id, 1);
    assert.equal(ai.asked.length, n + 1);
  }
  const ideas = model({ ideas: [{ dish: "Budín", why: "Va.", missing: "" }], note: "" });
  await call(200, "POST", "/api/ideas", { items: "harina" }, ideas.make);
  await call(200, "POST", "/api/history", { dish: "Pan de B", servings: "", ingredients: ["harina"], steps: [] }, ai.make);
  for (const q of [...ai.asked, ...ideas.asked]) assert.doesNotMatch(q, /nota SECRETO|Gusto SECRETO|Pan SECRETO/);

  // today: A's idea is not B's, and the shared one is asked with nothing of A
  await call(404, "POST", "/api/today/save", { day: DAY });
  await call(404, "POST", "/api/cook", { day: DAY });
  const shared = model(dayData("Fainá", 1, anyPlan)); // a model that names a recipe id nobody gave it
  const got = await call(200, "GET", "/api/today", undefined, shared.make);
  assert.equal(got.idea.dish, "Fainá");
  assert.equal(got.idea.row_id, null);
  const stored = env.db.prepare("SELECT data, row_id FROM house_daily WHERE house_id = 0").get();
  for (const v of [json(got), stored.data]) assert.doesNotMatch(v, /"(id|row_id)":\d/);
  assert.equal(stored.row_id, null);
  assert.doesNotMatch(shared.asked[0], /SECRETO/);
  const saved = await call(200, "POST", "/api/today/save", { day: DAY });
  assert.equal(saved.dish, "Fainá");
  assert.equal((await call(200, "GET", "/api/today")).idea.row_id, saved.id);
  assert.equal((await call(200, "POST", "/api/today/save", { day: DAY })).id, saved.id);

  // memory
  assert.deepEqual((await call(200, "GET", "/api/memory")).lines, []);
  await call(200, "PUT", "/api/memory", { lines: ["De B"], base: ["Gusto SECRETO"] });
  await call(200, "PUT", "/api/memory", { lines: ["De B", "Otra"], base: ["De B"] }); // B's row is now at the rev A's is at
  assert.deepEqual((await call(200, "GET", "/api/memory")).lines.map((l) => l.text), ["De B", "Otra"]);

  // timer
  assert.equal((await call(200, "GET", "/api/cook")).cook, null);
  await call(200, "POST", "/api/cook/act", { action: "cancel", step: 0 });

  // avisos, with A's endpoints
  assert.equal((await call(200, "GET", "/api/push")).hour, 9);
  await call(404, "POST", "/api/push/settings", { endpoint: A_PHONES[0], daily: false });
  await call(200, "POST", "/api/push/settings", { endpoint: B_PHONE, hour: 8 });
  await call(404, "POST", "/api/push/test", { endpoint: A_PHONES[0] });
  await call(200, "DELETE", "/api/push/sub", { endpoint: A_PHONES[0] }); // the same answer as for a phone nobody has
  assert.deepEqual(sent, []);

  assert.doesNotMatch(seen.join(), /SECRETO/);
  assert.equal(dump(1), before);

  // And the reverse: A's reads have nothing of B.
  const b0 = dump(2);
  assert.deepEqual((await a("GET", "/api/history")).body.map((r) => r.id).sort(), [1, 2]);
  assert.equal((await a("GET", "/api/today")).body.idea.dish, "Idea SECRETO");
  assert.equal((await a("GET", "/api/push")).body.hour, 7);
  assert.equal((await a("DELETE", `/api/history/${saved.id}`)).status, 404);
  assert.equal(dump(2), b0);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM history WHERE house_id NOT IN (1, 2)").get().n, 0);
});

test("houses: two cook at once, and each alarm reaches only its own phones", async (t) => {
  clock(t);
  const sent = pushServices(t);
  const { env, a, b } = await twoHouses();
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (0, ?, ?, 0)").run(DAY, json(dayData("Fainá")));
  assert.equal((await a("POST", "/api/cook", { id: 1 })).body.cook.dish, "Tarta SECRETO");
  assert.equal((await b("POST", "/api/cook", { day: DAY })).body.cook.dish, "Fainá");
  assert.deepEqual(Object.keys(env.cooks).sort(), ["house", "house:2"]);
  t.mock.timers.setTime(NOON + 10 * 60_000);
  await env.cooks["house:2"].alarm();
  assert.deepEqual(sent.splice(0), [B_PHONE]);
  await env.cooks.house.alarm();
  assert.deepEqual(sent.splice(0).sort(), A_PHONES);
  // A cooking stored before houses existed has no house: it is the household's.
  env.cooks.house.ctx.storage.data.delete("house");
  await env.cooks.house.send([{ title: "x", body: "y", url: "/" }]);
  assert.deepEqual(sent.splice(0).sort(), A_PHONES);
  assert.equal((await b("POST", "/api/cook/act", { action: "cancel", step: 0 })).status, 200);
  assert.equal((await a("GET", "/api/cook")).body.cook.dish, "Tarta SECRETO");
});

test("houses: a house with a lot of history does not push another's out of its list", async () => {
  const { env, a } = await twoHouses();
  env.db.exec("UPDATE history SET favorite = 0, created_at = '2026-01-01 00:00:00'");
  for (let i = 0; i < 100; i++) env.db.exec("INSERT INTO history (house_id, dish, plan) VALUES (2, 'x', '{}')");
  assert.equal((await a("GET", "/api/history")).body.length, 2);
});

test("houses: pushAll without a house reaches nobody; a phone that subscribes from another house moves alone", async (t) => {
  clock(t);
  const sent = pushServices(t);
  const { env, a, b } = await twoHouses();
  await pushAll(env, null, { title: "x", body: "y", url: "/" });
  assert.deepEqual(sent, []);
  await a("POST", "/api/push/settings", { endpoint: A_PHONES[0], daily: false });
  const stored = (endpoint) => {
    const { p256dh, auth } = env.db.prepare("SELECT p256dh, auth FROM push_subs WHERE endpoint = ?").get(endpoint);
    return { endpoint, keys: { p256dh, auth } };
  };
  assert.equal((await b("POST", "/api/push/sub", stored(A_PHONES[0]))).body.daily, true); // its switch starts on
  const of = (h) => env.db.prepare("SELECT endpoint FROM push_subs WHERE house_id = ? ORDER BY endpoint").all(h).map((r) => r.endpoint);
  assert.deepEqual(of(1), [A_PHONES[1]]);
  assert.deepEqual(of(2), [A_PHONES[0], B_PHONE]);
  // B filling its ten places takes none of A's, and A's newer phones take none of B's.
  const add = async (h, name) => (t.mock.timers.tick(1), h("POST", "/api/push/sub", await phone(`https://web.push.apple.com/${name}`)));
  for (let i = 0; i < 12; i++) await add(b, "more" + i);
  assert.deepEqual(of(1), [A_PHONES[1]]);
  assert.equal(of(2).length, 10);
  for (const n of ["new1", "new2", "new3"]) await add(a, n);
  await add(b, "more12");
  assert.equal(of(2).length, 10);
  t.mock.timers.tick(1);
  assert.equal((await b("POST", "/api/push/sub", stored("https://web.push.apple.com/new1"))).status, 200); // moves in: it needs a place like any new phone
  assert.equal(of(2).length, 10);
  assert.equal(of(1).length, 3);
});

test("push: knowing a phone's endpoint is not enough to take it to another house; its own house can change its keys", async (t) => {
  clock(t);
  const { env, a, b } = await twoHouses();
  for (let i = 0; i < 9; i++) await b("POST", "/api/push/sub", await phone(`https://web.push.apple.com/b-${i}`)); // B is full
  const rows = () => env.db.prepare("SELECT * FROM push_subs ORDER BY endpoint").all();
  const before = rows();
  const { p256dh, auth } = before.find((r) => r.endpoint === A_PHONES[0]);
  const other = await phone(A_PHONES[0]);
  t.mock.timers.tick(1);
  for (const keys of [other.keys, { p256dh, auth: other.keys.auth }, { p256dh: other.keys.p256dh, auth }]) {
    const res = await b("POST", "/api/push/sub", { endpoint: A_PHONES[0], keys });
    assert.deepEqual([res.status, typeof res.body.error], [409, "string"]);
  }
  assert.deepEqual(rows(), before); // not moved, not changed, and none of B's phones lost its place
  assert.equal((await a("POST", "/api/push/sub", other)).status, 200);
  const now = rows().find((r) => r.endpoint === A_PHONES[0]);
  assert.deepEqual([now.house_id, now.p256dh, now.auth], [1, other.keys.p256dh, other.keys.auth]);
  // The phone just saved is never the one that leaves, even when all were seen at the same moment.
  env.db.prepare("UPDATE push_subs SET created_at = ?").run(Date.now());
  await b("POST", "/api/push/sub", await phone("https://web.push.apple.com/zz"));
  assert.ok(rows().some((r) => r.endpoint.endsWith("/zz")));
  assert.equal(rows().filter((r) => r.house_id === 2).length, 10);
});

// ---- daily jobs ----

test("daily: personal houses get their own idea, the rest share one a day, made only when there is such a house", async (t) => {
  clock(t, Date.parse("2026-12-10T08:00:00Z"));
  const env = await fakeEnv();
  const owners = () => env.db.prepare("SELECT house_id FROM house_daily WHERE data IS NOT NULL ORDER BY house_id").all().map((r) => r.house_id);
  // each idea with a plan for its oven
  const ai = { make: (...k) => ({ beta: { messages: { create: (p) => model(dayData("Fainá", null, p.system[0].text === AURORA.daily ? plan : anyPlan)).make(...k).beta.messages.create(p) } } }) };
  await cron(Date.now(), env, ai.make);
  assert.deepEqual(owners(), [1]);
  env.db.exec("INSERT INTO houses (id, personal) VALUES (2, 0), (3, 0)");
  await cron(Date.now(), env, ai.make);
  assert.deepEqual(owners(), [1]); // rows with no user, as deleted accounts leave: nobody to make it for
  for (const h of [2, 3]) signedIn(env, h);
  await cron(Date.now(), env, ai.make);
  await cron(Date.now(), env, ai.make);
  assert.deepEqual(owners(), [0, 1]);
  t.mock.timers.setTime(NOON);
  for (const h of [2, 3]) assert.equal((await as(env, h)("GET", "/api/today")).body.idea.dish, "Fainá");
  // each saves its own copy
  const ids = [];
  for (const h of [2, 3]) ids.push((await as(env, h)("POST", "/api/today/save", { day: DAY })).body.id);
  assert.equal(new Set(ids).size, 2);
  for (const [i, h] of [2, 3].entries()) assert.equal((await as(env, h)("GET", "/api/today")).body.idea.row_id, ids[i]);
});

test("daily: the household's idea failing does not stop the shared one, and the run still shows as failed", async (t) => {
  clock(t, Date.parse("2026-12-10T08:00:00Z"));
  const env = await fakeEnv();
  env.db.exec("INSERT INTO houses (id, personal) VALUES (2, 0)");
  signedIn(env, 2);
  let n = 0; // the first house's call, and the one without web search
  const make = () => ({ beta: { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: n++ < 2 ? "{}" : json(dayData("Fainá", null, anyPlan)) }] }) } } });
  await assert.rejects(cron(Date.now(), env, make), /daily failed/);
  assert.deepEqual(env.db.prepare("SELECT house_id FROM house_daily WHERE data IS NOT NULL").all().map((r) => r.house_id), [0]);
});

test("daily push: each house at its hour, once, to its phones; one that fails does not stop the others", async (t) => {
  clock(t);
  const sent = pushServices(t);
  const { env, b } = await twoHouses(); // A at 7:00
  env.db.exec("INSERT INTO houses (id, personal) VALUES (3, 0), (4, 1)"); // 3 has no phone; 4 can't read its day
  env.db.exec(`INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (4, '${DAY}', 'not json', 0)`);
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (0, ?, ?, 0)").run(DAY, json(dayData("Fainá")));
  await b("POST", "/api/push/settings", { endpoint: B_PHONE, hour: 10 });
  const at = (h) => dailyPush(Date.parse(`${DAY}T00:00:00Z`) + (h + 3) * 3_600_000, env);
  await at(6);
  assert.deepEqual(sent, []);
  await at(7);
  assert.deepEqual(sent.splice(0).sort(), A_PHONES);
  await at(8);
  assert.deepEqual(sent, []);
  env.db.exec("DELETE FROM sessions; DELETE FROM users"); // they point at the house
  env.db.prepare("UPDATE houses SET id = 5 WHERE id = 2").run(); // B after the one that fails
  for (const tb of ["push_subs", "house_settings"]) env.db.exec(`UPDATE ${tb} SET house_id = 5 WHERE house_id = 2`);
  const p4 = await phone("https://web.push.apple.com/four");
  env.db.prepare("INSERT INTO push_subs (house_id, endpoint, p256dh, auth, created_at) VALUES (4, ?, ?, ?, 0)").run(p4.endpoint, p4.keys.p256dh, p4.keys.auth);
  await assert.rejects(at(10));
  assert.deepEqual(sent.splice(0), [B_PHONE]);
  await assert.rejects(at(11)); // only the unread one is still owed
  assert.deepEqual(sent, []);
  assert.deepEqual(env.db.prepare("SELECT house_id FROM house_daily WHERE pushed_at IS NOT NULL ORDER BY house_id").all().map((r) => r.house_id), [1, 5]);
});

test("memory: the daily summary reads and writes personal houses only", async () => {
  const env = await fakeEnv();
  env.db.exec("INSERT INTO houses (id, personal) VALUES (2, 0)");
  for (const h of [1, 2]) for (let i = 0; i < 6; i++)
    env.db.prepare("INSERT INTO history (house_id, dish, plan, dish_key, note, favorite) VALUES (?, ?, ?, ?, ?, 1)").run(h, `Plato ${h}-${i}`, json(plan("x")), `plato ${h}-${i}`, `nota ${h}-${i}`);
  env.db.prepare("INSERT INTO history (house_id, dish, plan, dish_key, recipe, recipe_src) VALUES (2, 'Mía 2-7', '{}', 'm', ?, 'mine'), (2, 'Mía 2-7', '{}', 'm', ?, 'mine'), (2, 'Mía 2-7', '{}', 'm', ?, 'mine')").run(...Array(3).fill(json(recipe("cosa 2-8"))));
  const ai = model({ lines: ["Les gusta bien dorado."] });
  assert.equal(await remember(env, ai.make), true);
  assert.equal(ai.asked.length, 1);
  assert.doesNotMatch(ai.asked[0], /2-\d/);
  assert.equal((await as(env, 1)("GET", "/api/memory")).body.lines.length, 1);
  assert.deepEqual((await as(env, 2)("GET", "/api/memory")).body.lines, []);
});

test("limits: each house has its own", async (t) => {
  pushServices(t);
  const { env, a, b } = await twoHouses();
  const keys = [];
  env.MODEL_LIMIT = { limit: async ({ key }) => (keys.push(key), { success: false }) };
  for (const h of [a, b]) for (const p of ["/api/suggest", "/api/push/test"]) assert.equal((await h("POST", p, {})).status, 429);
  assert.deepEqual(keys, ["model:1", "push:1", "model:2", "push:2"]);
});

test("houses: only an integer from 1 on is a house", async () => {
  const { env, b } = await twoHouses();
  assert.equal((await b("GET", "/api/cook")).status, 200);
  env.cooks = {};
  env.db.exec("PRAGMA foreign_keys = OFF");
  for (const id of [0, -1, 1.5, "x"]) {
    env.db.prepare("UPDATE users SET house_id = ? WHERE id = 2").run(id);
    assert.equal((await b("GET", "/api/cook")).status, 401, String(id));
  }
  assert.deepEqual(Object.keys(env.cooks), []);
});

test("daily push: a run stays under 50 requests and 50 queries at its worst, and marks only the houses it sends to", async (t) => {
  t.mock.method(globalThis, "setTimeout", (f) => void queueMicrotask(f)); // the retry's wait
  // The worst phone: busy once, then gone, so it takes two requests and a query to forget it.
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => (asked.push(url), new Response(null, { status: asked.filter((u) => u === url).length > 1 ? 410 : 503 })));
  const env = await fakeEnv();
  const keys = (await phone("x")).keys;
  const add = (house, n, daily = 1) => {
    env.db.prepare("INSERT OR IGNORE INTO houses (id, personal) VALUES (?, 0)").run(house);
    for (let i = 0; i < n; i++) env.db.prepare("INSERT OR IGNORE INTO push_subs (house_id, endpoint, p256dh, auth, daily, created_at) VALUES (?, ?, ?, ?, ?, 0)").run(house, `https://web.push.apple.com/${house}-${i}-${daily}`, keys.p256dh, keys.auth, daily);
  };
  let queries = 0;
  const { prepare } = env.DB;
  env.DB.prepare = (sql) => (queries++, prepare(sql));
  const run = async (day, hour) => {
    asked.length = queries = 0;
    await dailyPush(Date.parse(`${day}T00:00:00Z`) + (hour + 3) * 3_600_000, env);
    assert.ok(asked.length <= 50 && queries <= 50, `${asked.length} requests, ${queries} queries`);
    const marked = env.db.prepare("SELECT house_id FROM house_daily WHERE day = ? AND pushed_at IS NOT NULL").all(day).map((r) => r.house_id);
    return { marked, sent: new Set(asked.map((u) => Number(u.match(/(\d+)-\d+-\d$/)[1]))) };
  };
  const days = Array.from({ length: 25 }, (_, i) => new Date(Date.parse("2026-12-03") + i * 864e5).toISOString().slice(0, 10));
  for (const day of days) env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (0, ?, ?, 0)").run(day, json(dayData("Fainá")));

  for (let h = 2; h <= 6; h++) add(h, 10); // five full houses: two fit in a run
  add(7, 3, 0); // the daily push is off on its phones: it costs nothing and is not marked
  const reached = new Set();
  for (const hour of [9, 10, 11]) {
    const { marked, sent } = await run(days[0], hour);
    for (const h of sent) reached.add(h);
    assert.deepEqual(new Set(marked), reached); // a house left out is not marked
  }
  assert.deepEqual([...reached].sort(), [2, 3, 4, 5, 6]);

  const last = [];
  for (const day of days.slice(1)) {
    for (let h = 10; h < 30; h++) add(h, 1);
    const { marked, sent } = await run(day, 9);
    assert.deepEqual(new Set(marked), sent);
    assert.equal(sent.size, 12);
    last.push(Array.from({ length: 20 }, (_, i) => i + 10).filter((h) => !sent.has(h)));
  }
  assert.deepEqual(last[0].filter((h) => last.every((l) => l.includes(h))), []); // nobody waits every day (by chance: 1 in 10^8)
});

test("daily push: the personal house goes first, however many others are due", async (t) => {
  const sent = pushServices(t);
  const env = await fakeEnv();
  const { keys } = await phone("x");
  const add = (house, n) => {
    for (let i = 0; i < n; i++) env.db.prepare("INSERT INTO push_subs (house_id, endpoint, p256dh, auth, daily, created_at) VALUES (?, ?, ?, ?, 1, 0)").run(house, `https://web.push.apple.com/${house}-${i}`, keys.p256dh, keys.auth);
  };
  add(1, 10);
  for (let h = 2; h < 42; h++) {
    env.db.prepare("INSERT INTO houses (id, personal) VALUES (?, 0)").run(h);
    add(h, 1);
  }
  for (const day of ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]) {
    for (const house of [0, 1]) env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (?, ?, ?, 0)").run(house, day, json(dayData("Fainá")));
    sent.length = 0;
    await dailyPush(Date.parse(`${day}T12:00:00Z`), env);
    assert.equal(sent.filter((u) => /\/1-\d$/.test(u)).length, 10, day);
    assert.ok(sent.length > 10); // the others take the rest of the run
  }
});

// ---- how much AI an account gets (migration 0013) ----

const CALLS_A_DAY = 30;
const usage = (env, house) => ({ ...env.db.prepare("SELECT recipes_left, calls_day, calls FROM houses WHERE id = ?").get(house) });
const set = (env, house, left, calls = 0, day = DAY) => env.db.prepare("UPDATE houses SET recipes_left = ?, calls = ?, calls_day = ? WHERE id = ?").run(left, calls, day, house);
const ask = (dish, more) => ["POST", "/api/suggest", { dish, quantity: "", ...more }];
const OWN = ["POST", "/api/history", { dish: "Mía", servings: "", ingredients: ["harina"], steps: [] }];

test("cap: an account gets 2 recipes, the third is refused before the model, and what it has stays free", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  for (const d of ["Pan", "Flan"]) assert.equal((await b(...ask(d), model(anyPlan(d)).make)).status, 200);
  assert.deepEqual(usage(env, 2), { recipes_left: 0, calls_day: DAY, calls: 2 });
  for (const body of [ask("Tarta"), ask("Pan", { fresh: true })]) {
    const res = await b(...body);
    assert.equal(res.status, 402);
    assert.match(res.body.error, /Ya usaste todas tus recetas/);
  }
  const again = await b(...ask("Pan"));
  assert.deepEqual([again.status, again.body.cached], [200, true]);
  // Writing the recipe of a plan it has, and saving its own, take none.
  assert.equal((await b("POST", `/api/history/${again.body.id}/recipe`, undefined, model(recipe("harina")).make)).status, 200);
  assert.equal((await b(...OWN, model(anyPlan("Mía")).make)).status, 200);
  assert.deepEqual(usage(env, 2), { recipes_left: 0, calls_day: DAY, calls: 7 }); // the recipe searches: it counts as 4
});

test("cap: the household is never refused", async (t) => {
  clock(t);
  const { env, a } = await twoHouses();
  set(env, 1, 0, CALLS_A_DAY * 5);
  assert.equal((await a(...ask("Pan"), model(plan("Pan")).make)).status, 200);
  assert.equal((await a(...ask("Pan", { fresh: true }), model(plan("Pan")).make)).status, 200);
  assert.equal((await a(...OWN, model(plan("Mía")).make)).status, 200);
  assert.equal(usage(env, 1).recipes_left, 0);
});

test("cap: an answer that never came costs no recipe, but counts for the day", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  const broken = () => ({ beta: { messages: { create: async () => { throw new Error("down"); } } } });
  assert.equal((await b(...ask("Pan"), broken)).status, 502);
  assert.equal((await b(...ask("Pan"), model({ steps: [] }).make)).status, 502);
  assert.deepEqual(usage(env, 2), { recipes_left: 2, calls_day: DAY, calls: 2 });
});

test("cap: two requests at once on the last recipe save one", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  set(env, 2, 1);
  // Both are past the first check before either is answered.
  let asked = 0, open;
  const both = new Promise((res) => (open = res));
  const make = () => ({ beta: { messages: { create: async () => {
    if (++asked === 2) open();
    await both;
    return { stop_reason: "end_turn", content: [{ type: "text", text: json(anyPlan("Pan")) }] };
  } } } });
  const res = await Promise.all([b(...ask("Pan"), make), b(...ask("Flan"), make)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 402]);
  assert.equal(usage(env, 2).recipes_left, 0);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM history WHERE house_id = 2").get().n, 1);
});

test("cap: the same dish asked twice at once is charged and stored once", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  let asked = 0, open;
  const both = new Promise((res) => (open = res));
  const make = () => ({ beta: { messages: { create: async () => {
    if (++asked === 2) open();
    await both;
    return { stop_reason: "end_turn", content: [{ type: "text", text: json(anyPlan("Pan")) }] };
  } } } });
  const res = await Promise.all([b(...ask("Pan"), make), b(...ask("Pan"), make)]);
  assert.deepEqual(res.map((r) => r.status), [200, 200]);
  assert.equal(res[0].body.id, res[1].body.id);
  assert.deepEqual(usage(env, 2), { recipes_left: 1, calls_day: DAY, calls: 2 });
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM history WHERE house_id = 2").get().n, 1);
});

test("cap: a plan that can't be stored costs no recipe, asked new or again", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  assert.equal((await b(...ask("Pan"), model(anyPlan("Pan")).make)).status, 200);
  env.db.exec("CREATE TRIGGER no_insert BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'full'); END; CREATE TRIGGER no_update BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT, 'full'); END");
  for (const args of [ask("Flan"), ask("Pan", { fresh: true })]) {
    const status = await b(...args, model(anyPlan("Pan")).make).then((r) => r.status, () => 500);
    assert.equal(status, 500);
    assert.equal(usage(env, 2).recipes_left, 1);
  }
});

test("cap: the shared idea counts for the account that asks for it, and past the day's calls it is left for another", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  const broken = () => ({ beta: { messages: { create: async () => { throw new Error("down"); } } } });
  set(env, 2, 2, CALLS_A_DAY);
  assert.equal((await b("GET", "/api/today")).status, 429);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM house_daily WHERE house_id = 0").get().n, 0);
  set(env, 2, 2, 0);
  assert.equal((await b("GET", "/api/today", undefined, broken)).status, 502);
  assert.equal(usage(env, 2).calls, 1);
});

test("cap: past the day's calls every route that asks the model refuses, until the next day", async (t) => {
  clock(t);
  const { env, b } = await twoHouses();
  const { body: { id } } = await b(...ask("Pan"), model(anyPlan("Pan")).make);
  set(env, 2, 2, CALLS_A_DAY - 1);
  assert.equal((await b(...OWN, model(anyPlan("Mía")).make)).status, 200); // the last one
  const routes = [ask("Flan"), OWN, ["POST", "/api/ideas", { items: "papas" }], ["POST", "/api/recipe/read", { text: "Pan: harina" }], ["POST", `/api/history/${id}/recipe`]];
  for (const [method, path, body] of routes) {
    const res = await b(method, path, body);
    assert.equal(res.status, 429, path);
    assert.match(res.body.error, /máximo de pedidos por hoy/, path);
  }
  assert.deepEqual(usage(env, 2), { recipes_left: 2, calls_day: DAY, calls: CALLS_A_DAY });
  assert.equal(env.db.prepare("SELECT recipe_claimed_at AS c FROM history WHERE id = ?").get(id).c, null); // let go, so it can be asked tomorrow

  // The note is saved all the same; its plan just isn't adjusted.
  const note = (text, make) => {
    const runs = [];
    const req = new Request(`http://x/api/history/${id}`, { method: "POST", headers: { Cookie: `__Host-hornero=${signedIn(env, 2)}`, Origin: "http://x" }, body: json({ note: text }) });
    return handle(req, env, make, { waitUntil: (p) => runs.push(p) }).then(async (res) => (await Promise.all(runs), [res.status, (await res.json()).adjusting]));
  };
  assert.deepEqual(await note("salió seco", () => assert.fail("no model call expected")), [200, false]);
  assert.equal(env.db.prepare("SELECT note FROM history WHERE id = ?").get(id).note, "salió seco");

  t.mock.timers.setTime(NOON + 864e5);
  assert.deepEqual(await note("salió muy seco", model(anyPlan("Pan")).make), [200, true]);
  assert.equal((await b("POST", `/api/history/${id}/recipe`, undefined, model(recipe("harina")).make)).status, 200);
  assert.deepEqual(usage(env, 2), { recipes_left: 2, calls_day: "2026-12-11", calls: 5 });
});

test("cap: all the accounts together have a daily limit too; the household neither counts in it nor is refused", async (t) => {
  clock(t);
  const { env, a, b } = await twoHouses();
  const add = env.db.prepare("INSERT INTO houses (id, personal, calls_day, calls) VALUES (?, 0, ?, 25)");
  for (let id = 10; id < 18; id++) add.run(id, id === 17 ? "2026-01-01" : DAY); // 7 x 25 today; the old day's 25 don't count
  set(env, 1, 2, 5000);
  set(env, 2, 2, 24); // 199 in all
  assert.equal((await b(...ask("Pan"), model(anyPlan("Pan")).make)).status, 200); // the 200th
  const busy = /^Hoy Hornero recibió demasiados pedidos/;
  for (const args of [ask("Flan"), ["GET", "/api/today"]]) {
    const no = await b(...args);
    assert.equal(no.status, 429);
    assert.match(no.body.error, busy);
  }
  assert.deepEqual(usage(env, 2), { recipes_left: 1, calls_day: DAY, calls: 25 });
  set(env, 2, 2, CALLS_A_DAY); // past both: told about its own
  assert.match((await b(...ask("Flan"))).body.error, /^Llegaste al máximo/);
  assert.equal((await a(...ask("Flan"), model(plan("Flan")).make)).status, 200);
});

// ---- packs of recipes with Mercado Pago (migration 0014, src/pay.js) ----

const PAID = { id: "ORD901", status: "processed", status_detail: "accredited", external_reference: "house-2", total_paid_amount: "5000.00", currency: "ARS", user_id: "777", created_date: "2026-12-10T14:00:00.123456789Z" };
// As the sandbox answers for one nobody paid: without status_detail or total_paid_amount.
const UNPAID = { id: "ORD900", status: "created", external_reference: "house-2", total_amount: "5000.00", currency: "ARS", user_id: "777", created_date: "2026-12-10T14:00:00.123456789Z" };
// Mercado Pago with these orders (the test changes them as it goes). `reply` answers instead when given.
async function shop(t, ...orders) {
  t.mock.method(console, "error", () => {});
  const { env, a, b } = await twoHouses();
  Object.assign(env, { MP_ACCESS_TOKEN: "secret-token", MP_USER_ID: "777" });
  const mp = { orders, asked: [], reply: null };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    mp.asked.push({ url, init });
    if (mp.reply) return mp.reply(url, init);
    if (init.method === "POST") return Response.json({ ...UNPAID, checkout_url: CHECKOUT }, { status: 201 });
    if (url.includes("/v1/orders?")) {
      const q = new URL(url).searchParams;
      return Response.json({ data: mp.orders.filter((o) => !q.has("status") || o.status === q.get("status")).slice(0, q.get("page_size") ?? 20), paging: {} });
    }
    const o = mp.orders.find((o) => o.id === url.split("/v1/orders/")[1]);
    return o ? Response.json(o) : Response.json({ errors: [{ code: "order_not_found" }] }, { status: 404 });
  });
  const notify = async (path = "", body = undefined) => {
    const res = await handle(new Request(`http://x/api/pack/paid${path}`, { method: "POST", body: body && json(body) }), env, () => assert.fail("no model call expected"));
    return [res.status, await res.json()];
  };
  const paid = (id = "ORD901") => notify("", { action: "order.processed", type: "order", data: { id } });
  const has = (house = 2) => Object.values(env.db.prepare("SELECT recipes_left, packs FROM houses WHERE id = ?").get(house));
  const rows = () => env.db.prepare("SELECT COUNT(*) AS n FROM payments").get().n;
  return { env, a, b, mp, notify, paid, has, rows };
}
const CHECKOUT = "https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=ORD900&pref_id=777-1";
const OK = [200, {}], RETRY = [502, {}];

const BUYER = { nombre: " Ana  María ", apellido: "Núñez-O'Neil", dni: "12.345.678" };

test("pack: buying makes an order for the house, with who buys it and its own key each time", async (t) => {
  const { env, b, mp } = await shop(t);
  env.DB.prepare("UPDATE users SET created_at = '2026-12-01 09:08:07' WHERE email = ?").bind("casa2@x.com").run();
  assert.deepEqual(await b("POST", "/api/pack", { ...BUYER, house: 1, price: 1, email: "otro@x.com" }), { status: 200, body: { url: CHECKOUT } });
  const [{ url, init }] = mp.asked;
  assert.deepEqual([init.method, url], ["POST", "https://api.mercadopago.com/v1/orders"]);
  assert.deepEqual([init.headers.Authorization, init.headers["Content-Type"]], ["Bearer secret-token", "application/json"]);
  assert.ok(init.signal instanceof AbortSignal);
  const back = "https://mihornero.com/?pago=1";
  assert.deepEqual(JSON.parse(init.body), {
    type: "online", processing_mode: "manual", capture_mode: "automatic_async", total_amount: "5000.00", external_reference: "house-2", expiration_time: "P1D", 
    payer: { first_name: "Ana María", last_name: "Núñez-O'Neil", identification: { type: "DNI", number: "12345678" }, email: "casa2@x.com" },
    additional_info: { "payer.registration_date": "2026-12-01T09:08:07.000Z" },
    items: [{ title: "50 recetas de Hornero", description: "Recetas con IA para tu cuenta, sin vencimiento", quantity: 1, unit_price: "5000.00", category_id: "virtual_goods", external_code: "pack-50" }],
    config: { statement_descriptor: "HORNERO", online: { success_url: back, failure_url: back, pending_url: back, auto_return: "approved" } },
  });
  await b("POST", "/api/pack", BUYER);
  const keys = mp.asked.map(({ init }) => init.headers["X-Idempotency-Key"]);
  assert.match(keys[0], /^[0-9a-f-]{36}$/);
  assert.notEqual(keys[0], keys[1]);
  for (const reply of [() => Response.json({}), () => Response.json({ checkout_url: "javascript:alert(1)" }), () => new Response("", { status: 500 })]) {
    mp.reply = reply;
    assert.equal((await b("POST", "/api/pack", BUYER)).status, 502);
  }
});

test("pack: without a name, a surname and a DNI that can be right nothing is asked of Mercado Pago", async (t) => {
  const { b, mp } = await shop(t);
  const bad = [{ nombre: "" }, { nombre: " " }, { nombre: 5 }, { nombre: "a".repeat(61) }, { nombre: "<b>Ana" }, { apellido: undefined }, { apellido: "1234" }, { dni: "" }, { dni: 12345678 }, { dni: "123456" }, { dni: "123456789" }, { dni: "12a45678" }];
  for (const part of bad) assert.equal((await b("POST", "/api/pack", { ...BUYER, ...part })).status, 400, JSON.stringify(part));
  assert.equal((await b("POST", "/api/pack")).status, 400);
  assert.equal(mp.asked.length, 0);
});

test("pack: an answer from Mercado Pago that starts and never ends is given up on", async (t) => {
  const { b, mp } = await shop(t);
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", () => real.call(AbortSignal, 20));
  mp.reply = () => new Response(new ReadableStream({ start() {} }), { headers: { "Content-Type": "application/json" } });
  const open = setTimeout(() => {}, 5000); // the signal's timer alone does not keep node running
  assert.equal((await b("POST", "/api/pack", BUYER)).status, 502);
  clearTimeout(open);
});

test("pack: what the buyer typed is never logged nor stored", async (t) => {
  const { env, b, mp } = await shop(t);
  mp.reply = () => Response.json({ message: "invalid 12345678 Núñez", errors: [{ message: "Núñez 12345678" }] }, { status: 400 });
  assert.equal((await b("POST", "/api/pack", BUYER)).status, 502);
  mp.reply = null;
  assert.equal((await b("POST", "/api/pack", BUYER)).status, 200);
  const logged = console.error.mock.calls.map((c) => c.arguments);
  assert.deepEqual(logged, [["mercado pago error", 400]]);
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const { name } of results) {
    const rows = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
    assert.doesNotMatch(JSON.stringify(rows.results), /12345678|Núñez/, name);
  }
});

test("pack: only an account signed in on our own page can buy or check", async (t) => {
  const { env, a, mp } = await shop(t, PAID);
  for (const path of ["/api/pack", "/api/pack/check"]) {
    assert.equal((await a("POST", path)).status, 403);
    const send = (headers) => handle(new Request(`http://x${path}`, { method: "POST", headers }), env).then((r) => r.status);
    assert.equal(await send({}), 401);
    assert.equal(await send({ Cookie: `__Host-hornero=${signedIn(env, 2)}`, Origin: "http://evil" }), 403);
  }
  assert.equal(mp.asked.length, 0);
});

test("pack: without the token or the seller's id buying says so, and the rest works", async (t) => {
  const { env, b, mp, paid } = await shop(t, PAID);
  for (const name of ["MP_USER_ID", "MP_ACCESS_TOKEN"]) {
    const value = env[name];
    delete env[name];
    for (const path of ["/api/pack", "/api/pack/check"]) {
      const no = await b("POST", path, BUYER);
      assert.equal(no.status, 502);
      assert.match(no.body.error, /Mercado Pago/);
    }
    assert.deepEqual(await paid(), RETRY);
    env[name] = value;
  }
  assert.equal(mp.asked.length, 0);
  assert.equal((await b(...ask("Pan"), model(anyPlan("Pan")).make)).status, 200);
  assert.equal((await b("GET", "/api/me")).body.recipes_left, 1);
});

test("pack: an order credits once, in each shape of notification and however many times", async (t) => {
  const shapes = [["?data.id=ORD901&type=order"], ["", { type: "order", data: { id: "ORD901" } }], ["?data.id=ORD901&type=order", { action: "order.processed", type: "order", data: { id: "ORD901", status: "refunded" }, live_mode: false }]];
  for (const first of shapes) {
    const { b, mp, notify, paid, has, rows } = await shop(t, PAID);
    for (const s of [first, ...shapes]) {
      assert.deepEqual(await notify(...s), OK);
      assert.deepEqual([has(), rows()], [[52, 1], 1], json(s));
    }
    assert.ok(mp.asked.every(({ url, init }) => url === "https://api.mercadopago.com/v1/orders/ORD901" && init.method === "GET" && !init.headers["X-Idempotency-Key"]));
    assert.deepEqual((await b("POST", "/api/pack/check")).body, { recipes_left: 52 });
    mp.orders.push({ ...PAID, id: "ORD902" }); // bought again
    await paid();
    await paid("ORD902");
    assert.deepEqual(has(), [102, 2]);
    t.mock.restoreAll();
  }
});

test("pack: simultaneous notifications credit once", async (t) => {
  const { b, paid, has } = await shop(t, PAID);
  await Promise.all([paid(), paid(), paid(), b("POST", "/api/pack/check")]);
  assert.deepEqual(has(), [52, 1]);
});

test("pack: what is not an order is answered without asking Mercado Pago", async (t) => {
  const { notify, mp, has } = await shop(t, PAID);
  const order = (id) => ["", { type: "order", data: { id } }];
  for (const s of [[], ["?id=ORD901&topic=order"], ["?data.id=ORD901"], ["?data.id=901&type=payment"], ["", { type: "topic_chargebacks_wh", data: { id: 901 } }], ["", { type: "order" }], order(901), order(["ORD901"]), order("ORD901/../ORD902"), order("ORD901?x"), order(""), order("O".repeat(65)), ["", { type: "order", data: { id: "ORD901" }, x: "x".repeat(10_000) }]]) assert.deepEqual(await notify(...s), OK, json(s).slice(0, 80));
  assert.equal(mp.asked.length, 0);
  assert.deepEqual(has(), [2, 0]);
});

test("pack: a notification with no body, a body that is not JSON or not an object, a huge one or a wrong method is never an error, and the query alone is enough", async (t) => {
  const { env, mp, has, paid } = await shop(t, PAID);
  const raw = async (query, body, extra = {}) => {
    const res = await handle(new Request(`http://x/api/pack/paid${query}`, { method: "POST", body, ...extra }), env, () => assert.fail("no model call expected"));
    return [res.status, await res.json()];
  };
  const hint = "?data.id=ORD901&type=order";
  // Nothing readable and no query: nothing to ask.
  for (const body of [undefined, "", "{", "not json", "[]", "null", "7", '"order"', JSON.stringify({ type: "order", data: "ORD901" }), JSON.stringify({ type: ["order"], data: { id: "ORD901" } })]) assert.deepEqual(await raw("", body), OK, String(body));
  assert.deepEqual(await raw(`?data.id=${"A".repeat(65)}&type=order`), OK); // a huge id
  assert.deepEqual(await raw(`?data.id=${"A".repeat(100_000)}&type=order`), OK);
  assert.deepEqual(await raw("?data.id=&type=order"), OK);
  assert.equal(mp.asked.length, 0);
  assert.deepEqual(has(), [2, 0]);
  // The query is enough when the body is empty, broken, too big or declared too big.
  for (const body of [undefined, "{", "[]", JSON.stringify({ x: "x".repeat(20_000) })]) {
    assert.deepEqual(await raw(hint, body), OK, String(body).slice(0, 20));
    assert.deepEqual(has(), [52, 1]);
  }
  assert.deepEqual(await raw(hint, "{}", { headers: { "Content-Length": "999999" } }), OK);
  assert.equal(mp.asked.length, 4 + 1);
  // GET is not a notification: it needs a session like any other route.
  const get = await handle(new Request(`http://x/api/pack/paid${hint}`), env);
  assert.deepEqual([get.status, mp.asked.length], [401, 5]);
});

test("pack: only a real, whole order of an account, paid to us, is credited", async (t) => {
  const { env, mp, b, paid, has, rows } = await shop(t);
  const bad = [
    { user_id: "778" }, { user_id: undefined }, { currency: "USD" }, { currency: undefined },
    { total_paid_amount: "4999.99" }, { total_paid_amount: null }, { total_paid_amount: "x" }, { total_paid_amount: undefined, total_amount: "5000.00" },
    ...["house-1", "house-0", "house-99", "house-", "house-2 ", "xhouse-2", "house-2\n", "house--2", "house-2.5", "2", "", null, undefined, `house-${"9".repeat(16)}`].map((external_reference) => ({ external_reference })),
    ...["created", "processing", "action_required", "failed", "canceled", "expired", "approved", undefined].map((status) => ({ status })),
    ...["partially_refunded", "in_process", undefined].map((status_detail) => ({ status_detail })),
  ];
  bad.push({ ...UNPAID, status_detail: undefined, total_paid_amount: undefined, id: PAID.id });
  const before = [has(1), has(2)];
  for (const wrong of bad) {
    mp.orders = [{ ...PAID, ...wrong }];
    assert.deepEqual(await paid(), OK);
    assert.deepEqual((await b("POST", "/api/pack/check", PAID)).body, { recipes_left: 2 }); // nor do the caller's own words
    assert.deepEqual([has(1), has(2), rows()], [...before, 0], json(wrong));
  }
  // Test orders count only where MP_TEST says so.
  mp.orders = [{ ...PAID, id: "ORDTST901" }];
  for (const [value, then] of [[undefined, [2, 0]], ["0", [2, 0]], ["1", [52, 1]]]) {
    env.MP_TEST = value;
    assert.deepEqual(await paid("ORDTST901"), OK);
    assert.deepEqual(has(), then, value);
  }
  // One that can't be read is answered all the same where they don't count, and asked for again where they do.
  mp.orders = [];
  const credit = has();
  for (const [value, status] of [[undefined, 200], ["0", 200], ["1", 502]]) {
    env.MP_TEST = value;
    assert.equal((await paid("ORDTST902"))[0], status, value);
  }
  env.MP_TEST = undefined;
  assert.equal((await paid("ORD902"))[0], 502); // a real one always
  assert.deepEqual(has(), credit);
});

test("pack: a paid order that is not credited logs why, by name only, and an unpaid one logs nothing", async (t) => {
  const { env, mp, paid, has } = await shop(t);
  const logged = async (order) => {
    console.error.mock.resetCalls();
    mp.orders = [order];
    assert.deepEqual(await paid(order.id), OK);
    return console.error.mock.calls.map((c) => c.arguments);
  };
  for (const [wrong, name] of [[{ user_id: "778" }, "seller"], [{ id: "ORDTST901" }, "test order"], [{ status_detail: "partially_refunded" }, "status_detail"], [{ currency: "USD" }, "currency"], [{ total_paid_amount: "1.00" }, "amount"], [{ external_reference: "x" }, "reference"]])
    assert.deepEqual(await logged({ ...PAID, ...wrong }), [["order not credited:", name]]);
  assert.deepEqual(await logged(UNPAID), []);
  assert.deepEqual(has(), [2, 0]);
  env.MP_USER_ID = 777; // a number in the settings is the same seller
  assert.deepEqual(await logged(PAID), []);
  assert.deepEqual(has(), [52, 1]);
});

test("pack: a refund or chargeback takes back once, and nothing credits that order again", async (t) => {
  for (const status of ["refunded", "charged_back"]) {
    const { env, mp, paid, has } = await shop(t, PAID);
    const tell = async (order, then) => {
      mp.orders = [order];
      for (const res of [...(await Promise.all([paid(order.id), paid(order.id)])), await paid(order.id)]) assert.deepEqual(res, OK, json(order)); // repeated: never an error, or it would be sent for days
      assert.deepEqual(has(), then, json(order));
    };
    await tell(PAID, [52, 1]);
    await tell({ ...PAID, status_detail: "partially_refunded" }, [52, 1]);
    await tell({ ...PAID, status, user_id: "778" }, [52, 1]); // another seller's
    await tell({ ...PAID, status, status_detail: "settled" }, [2, 0]);
    await tell(PAID, [2, 0]);

    // Spent ones are not owed.
    await tell({ ...PAID, id: "ORD902" }, [52, 1]);
    set(env, 2, 10);
    await tell({ ...PAID, id: "ORD902", status }, [0, 0]);
    t.mock.restoreAll();
  }
});

test("pack: an order given back before it was credited takes nothing, and is never credited", async (t) => {
  const { mp, paid, has } = await shop(t, { ...PAID, status: "refunded" });
  // One request reads it paid and is held there; meanwhile the refund comes in and is done.
  let open;
  const held = new Promise((res) => (open = res));
  mp.reply = async () => (mp.reply = null, await held, Response.json(PAID));
  const late = paid();
  while (!mp.asked.length) await new Promise(setImmediate);
  assert.deepEqual(await paid(), OK);
  assert.deepEqual(has(), [2, 0]);
  open();
  assert.deepEqual(await late, OK);
  assert.deepEqual(has(), [2, 0]);
});

test("pack: Mercado Pago down, slow, unreadable or without that order is tried again", async (t) => {
  const { b, mp, paid, has } = await shop(t, PAID);
  const slow = () => { throw new DOMException("late", "TimeoutError"); };
  const replies = [500, 503, 429, 401].map((status) => () => Response.json({}, { status }));
  for (const reply of [...replies, slow, () => new Response("<html>"), () => Response.json(null), () => Response.json({}), () => Response.json({ ...PAID, id: "ORD902" }), () => Response.json({ ...PAID, id: "ord901" })]) {
    mp.reply = reply;
    assert.deepEqual(await paid(), RETRY, String(reply));
    assert.equal((await b("POST", "/api/pack/check")).status, 502, String(reply));
  }
  mp.reply = null;
  assert.deepEqual(await paid("ORD12345"), RETRY); // 404
  assert.deepEqual(has(), [2, 0]);
  assert.deepEqual(await paid(), OK); // the retry
  assert.deepEqual(has(), [52, 1]);
  assert.ok(mp.asked.every(({ url, init }) => init.signal instanceof AbortSignal && !url.includes("token")));
  assert.doesNotMatch(json(console.error.mock.calls.map((c) => c.arguments)), /secret-token|901|777|house-/);
});

test("pack: checking finds an order whose notification never came", async (t) => {
  clock(t);
  const { b, mp, has } = await shop(t, PAID, { ...PAID, id: 7 }, { ...UNPAID, id: "ORD902" }, { ...PAID, id: "ORD903" });
  assert.deepEqual(await b("POST", "/api/pack/check"), { status: 200, body: { recipes_left: 102 } });
  assert.deepEqual(has(), [102, 2]);
  const window = { external_reference: "house-2", begin_date: "2026-11-11T15:00:00.000Z", end_date: "2026-12-10T15:00:00.000Z", page_size: "50" };
  assert.deepEqual(mp.asked.map(({ url }) => new URL(url)).map((u) => [u.pathname, Object.fromEntries(u.searchParams)]), ["processed", "refunded", "charged_back"].map((status) => ["/v1/orders", { ...window, status }]));
  mp.orders = [{ ...PAID, status: "refunded" }, { ...PAID, id: "ORD903", status: "charged_back" }];
  assert.deepEqual((await b("POST", "/api/pack/check")).body, { recipes_left: 2 });
});

test("pack: checking acts on the 15 newest orders that were paid or given back, however many were left unpaid", async (t) => {
  const at = (i) => ({ id: `ORD${i}`, created_date: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString() });
  const done = Array.from({ length: 17 }, (_, i) => ({ ...PAID, ...at(i), status: ["processed", "refunded", "charged_back"][i % 3] })); // oldest first, as they must not be taken
  const taps = Array.from({ length: 60 }, (_, i) => ({ ...UNPAID, ...at(100 + i) }));
  const { env, b } = await shop(t, ...taps, ...done);
  await b("POST", "/api/pack/check");
  const ids = env.db.prepare("SELECT id FROM payments").all().map((p) => p.id);
  assert.deepEqual(ids.sort(), done.slice(2).map((o) => o.id).sort());
});

test("pack: checking says so when any of its searches fails, and credits nothing", async (t) => {
  const { b, mp, has } = await shop(t, PAID);
  for (const status of ["processed", "refunded", "charged_back"]) {
    mp.reply = (url) => (url.endsWith(`&status=${status}`) ? Response.json({}, { status: 500 }) : Response.json({ data: url.endsWith("&status=processed") ? [PAID] : [], paging: {} }));
    assert.equal((await b("POST", "/api/pack/check")).status, 502, status);
    assert.deepEqual(has(), [2, 0]);
  }
});

test("pack: checking counts each order once, and only under the status it was searched by", async (t) => {
  const { env, b, mp } = await shop(t);
  const paid = Array.from({ length: 15 }, (_, i) => ({ ...PAID, id: `ORD${i}`, created_date: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString() }));
  const newer = { ...PAID, id: "ORD99" };
  const found = { processed: [...paid, ...paid, { ...newer, status: "created" }, { ...newer, status: "refunded" }], refunded: [{ ...paid[14], status: "refunded" }], charged_back: [newer] };
  mp.reply = (url) => Response.json({ data: found[new URL(url).searchParams.get("status")], paging: {} });
  assert.deepEqual((await b("POST", "/api/pack/check")).body, { recipes_left: 2 + 14 * 50 }); // the one refunded between two searches is not credited
  assert.deepEqual(env.db.prepare("SELECT id FROM payments").all().map((p) => p.id).sort(), paid.map((o) => o.id).sort());
});

test("pack: notifications from many networks together have a limit, which no other route shares", async (t) => {
  const { env, b, mp } = await shop(t, PAID);
  const seen = {};
  env.GATE_LIMIT = { limit: async ({ key }) => ({ success: (seen[key] = (seen[key] ?? 0) + 1) <= 3 }) };
  const from = async (i, type = "order") => (await handle(new Request(`http://x/api/pack/paid?type=${type}&data.id=ORD901`, { method: "POST", headers: { "CF-Connecting-IP": `10.0.0.${i}` } }), env)).status;
  const got = [];
  for (let i = 0; i < 6; i++) got.push(await from(i));
  assert.deepEqual(got, [200, 200, 200, 429, 429, 429]);
  assert.equal(mp.asked.length, 3);
  assert.equal(await from(7, "payment"), 200); // asks nothing, so it is not counted
  assert.equal((await b("GET", "/api/history")).status, 200);
});

test("pack: notifications and purchases have their limits", async (t) => {
  const { env, b, mp, paid } = await shop(t, PAID);
  const keys = [];
  env.MODEL_LIMIT = { limit: async ({ key }) => (keys.push(key), { success: false }) };
  for (const path of ["/api/pack", "/api/pack/check"]) assert.equal((await b("POST", path)).status, 429);
  assert.deepEqual(keys, ["pack:2", "pack:2"]);
  env.GATE_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await paid())[0], 429);
  assert.equal(mp.asked.length, 0);
});

test("pack: who paid is neither refused by the accounts' daily limit nor counts in it, and keeps the 30 a day", async (t) => {
  clock(t);
  const { env, mp, b, paid } = await shop(t, PAID);
  const c = as(env, 3);
  env.db.prepare("INSERT INTO houses (id, personal, calls_day, calls) VALUES (3, 0, ?, 0), (4, 0, ?, 200)").run(DAY, DAY);
  const status = async (who, dish) => (await who(...ask(dish), model(anyPlan(dish)).make)).status;
  assert.deepEqual([await status(b, "Pan"), await status(c, "Pan")], [429, 429]);
  await paid();
  assert.deepEqual([await status(b, "Pan"), await status(c, "Pan")], [200, 429]);
  set(env, 2, 0); // the last recipe is spent: its text can still be asked
  const { id } = env.db.prepare("SELECT id FROM history WHERE house_id = 2").get();
  assert.equal((await b("POST", `/api/history/${id}/recipe`, undefined, model(recipe("harina")).make)).status, 200);

  set(env, 2, 9, CALLS_A_DAY);
  const no = await b(...ask("Flan"));
  assert.deepEqual([no.status, /^Llegaste al máximo/.test(no.body.error)], [429, true]);
  set(env, 4, 2, 170);
  assert.equal(await status(c, "Pan"), 200); // 170 in all: the payer's 30 are not there
  assert.equal(usage(env, 3).calls, 1);

  mp.orders = [{ ...PAID, status: "refunded" }]; // given back: a free account again
  await paid();
  set(env, 4, 2, 200);
  set(env, 2, 2);
  assert.equal(await status(b, "Flan"), 429);
});

// ---- which oven a house's plans are for ----

// What each route that asks the model sends for a house: system prompt, schema and question. `made` is the plan it answers.
async function asksOf(t, house, made) {
  clock(t);
  const env = await fakeEnv(), out = {};
  if (house !== 1) env.db.prepare("INSERT INTO houses (id, personal, recipes_left) VALUES (?, 0, 9)").run(house);
  env.db.prepare("INSERT OR REPLACE INTO house_memory (house_id, lines, rev) VALUES (?, ?, 1)").run(house, json([{ text: "El horno es a gas.", mine: true }]));
  const runs = [], headers = house === 1 ? { "X-Hornero-Code": CODE } : { Cookie: `__Host-hornero=${signedIn(env, house)}`, Origin: "http://x" };
  const call = async (name, reply, method, path, body) => {
    const asked = (out[name] = []);
    const make = () => ({ beta: { messages: { create: async (p) => {
      asked.push({ system: p.system[0].text, schema: json(p.output_config.format?.schema), content: p.messages[0].content });
      if (p.tools) throw new Error("no search"); // asked again without it: both questions are seen
      return { stop_reason: "end_turn", content: [{ type: "text", text: json(reply) }] };
    } } } });
    const res = await handle(new Request(`http://x${path}`, { method, headers, body: body && json(body) }), env, make, { waitUntil: (p) => runs.push(p) });
    const data = await res.json();
    await Promise.all(runs.splice(0));
    assert.equal(res.status, 200, `${name}: ${json(data)}`);
    return data;
  };
  const { id } = await call("plan", made, ...ask("Pan"));
  await call("recipe", recipe("harina"), "POST", `/api/history/${id}/recipe`);
  await call("note", made, "POST", `/api/history/${id}`, { note: "salió seco" });
  await call("again", made, ...ask("Pan", { fresh: true, id }));
  const own = await call("own", made, ...OWN);
  await call("own note", made, "POST", `/api/history/${own.id}`, { note: "salió crudo" });
  await call("ideas", { ideas: [{ dish: "Tortilla", why: "Con papas.", missing: "" }], note: "" }, "POST", "/api/ideas", { items: "papas" });
  await call("today", { ...dayData("Fainá"), idea: { ...dayData("Fainá").idea, plan: made } }, "GET", "/api/today");
  return out;
}

// Hashes of what the household's routes sent before accounts had an oven of their own: not one byte may change by accident.
// A wanted change to its prompts changes them here too.
const HOUSEHOLD = {
  plan: "0375b5aee6e09fe3", recipe: "385adee04a343d94", note: "53c1291aae040cfd", again: "0aac3ca5f9c7df3c",
  own: "c4d2de6c4679e272", "own note": "c6cbe4d98581abf0", ideas: "1cef82c53be86194", today: "611c1843cfae6075",
};
test("oven: the household's questions to the model are the ones it always had", async (t) => {
  const asks = await asksOf(t, 1, plan("Pan"));
  assert.deepEqual(Object.fromEntries(Object.entries(asks).map(([k, v]) => [k, createHash("sha256").update(json(v)).digest("hex").slice(0, 16)])), HOUSEHOLD);
});

test("oven: every question for an account is for any oven, with nothing of the household's", async (t) => {
  const asks = await asksOf(t, 2, anyPlan("Pan"));
  const plans = { system: GENERAL.system, schema: json(GENERAL.schema) };
  const sent = { plan: plans, again: plans, note: plans, own: plans, "own note": plans, recipe: { system: GENERAL.recipe }, ideas: { system: GENERAL.ideas }, today: { system: GENERAL.daily, schema: json(GENERAL.dailySchema) } };
  assert.deepEqual(Object.keys(asks).sort(), Object.keys(sent).sort());
  for (const [route, want] of Object.entries(sent)) {
    assert.ok(asks[route].length, route);
    for (const a of asks[route]) {
      assert.equal(a.system, want.system, route);
      if (want.schema) assert.equal(a.schema, want.schema, route);
      assert.doesNotMatch(json(a), /Aurora|QUNUQ|\bP(0\d|1[0-4])\b|A-D|nivel [A-D]\b|spiedo|pizzera|matrimonio|manual|panel|30 ?%|horno rápido|acanalada/i, route);
    }
  }
  assert.match(json(asks.own), /100-250 °C/);
  assert.match(json(asks.plan), /El horno es a gas\./); // what the kitchen's memory says of its oven goes along
});

test("oven: a plan for the other oven is refused", async (t) => {
  clock(t);
  const { env, a, b } = await twoHouses();
  assert.equal((await b(...ask("Pan"), model(plan("Pan")).make)).status, 502);
  assert.equal((await b(...OWN, model(plan("Mía")).make)).status, 502);
  assert.equal((await b("GET", "/api/today", undefined, model(dayData("Fainá")).make)).status, 502);
  assert.equal((await a(...ask("Flan"), model(anyPlan("Flan")).make)).status, 502);
  assert.deepEqual(usage(env, 2).recipes_left, 2);
  assert.ok(cleanPlan(plan("Pan"), AURORA) && cleanPlan(anyPlan("Pan"), GENERAL));
});

test("oven: an account's plan from before, in the household's words, still opens, cooks and takes a note", async (t) => {
  clock(t);
  const { env, b } = await twoHouses(), old = plan("Budín"), runs = [];
  env.db.prepare("INSERT INTO history (id, house_id, dish, quantity, plan, dish_key, quantity_key, favorite) VALUES (90, 2, 'Budín', '', ?, 'budín', '', 1)").run(json(old));
  const stored = () => JSON.parse(env.db.prepare("SELECT plan FROM history WHERE id = 90").get().plan);
  const list = await b("GET", "/api/history");
  assert.equal(list.status, 200);
  assert.match(json(list.body), /Budín/);
  assert.equal((await b("POST", "/api/cook", { id: 90 })).status, 200);
  assert.deepEqual(stored(), old); // nothing above touched it
  assert.equal((await b("POST", "/api/history/90", { note: "salió seco" }, model(anyPlan("Budín")).make, { waitUntil: (p) => runs.push(p) })).status, 200);
  await Promise.all(runs);
  assert.deepEqual(stored().steps.map((s) => s.program), ["Horno", "Grill"]);
});

test("oven: the limits of a plan for any oven; the grill only browns at the end", () => {
  const [horno, grill] = anyPlan("Pan").steps;
  const ok = (...steps) => !!cleanPlan({ ...anyPlan("Pan"), steps }, GENERAL);
  assert.ok(ok(horno) && ok(horno, grill) && ok({ ...horno, temp_c: 100 }) && ok({ ...horno, temp_c: 250, minutes: 300 }));
  for (const bad of [{ temp_c: 99 }, { temp_c: 251 }, { minutes: 301 }, { preheat_min: 31 }, { position: "B" }, { accessory: "bandeja lisa" }, { program: "P01" }]) assert.equal(ok({ ...horno, ...bad }), false, json(bad));
  for (const steps of [[grill], [grill, horno], [horno, grill, horno], [horno, horno, horno, horno, horno]]) assert.equal(ok(...steps), false);
  const long = cleanPlan({ ...anyPlan("Pan"), steps: [{ ...horno, minutes: 40 }, { ...grill, minutes: 300, preheat_min: 30 }] }, GENERAL).steps;
  assert.deepEqual(long.map((s) => [s.minutes, s.preheat_min]), [[40, horno.preheat_min], [10, 0]]);
});

test("oven: a stove step goes in both profiles, its zeros written here; a pair that mixes stove and oven does not", () => {
  const pan = { program: "Hornalla", purpose: "Sellar", minutes: 8, position: "fuego fuerte", accessory: "sartén", note: "", reminders: [] };
  for (const [oven, base] of [[GENERAL, anyPlan("Pan")], [AURORA, plan("Pan")]]) {
    const [horno] = base.steps, clean = (...steps) => cleanPlan({ ...base, steps }, oven);
    const s = clean(pan).steps[0];
    assert.deepEqual([s.temp_c, s.preheat_min, s.position, s.accessory, s.minutes], [0, 0, "fuego fuerte", "sartén", 8]);
    assert.deepEqual(clean(pan, horno).steps.map((x) => x.program), ["Hornalla", horno.program]); // sear, then oven
    assert.deepEqual(clean(horno, pan).steps.map((x) => x.program), [horno.program, "Hornalla"]);
    for (const bad of [{ position: horno.position }, { accessory: horno.accessory }, { accessory: "molde" }, { position: "arriba" }, { minutes: 0 }, { minutes: 301 }, { minutes: 1.5 }, { note: 1 }]) assert.ok(!clean({ ...pan, ...bad }), json(bad));
    for (const bad of [{ position: "fuego medio" }, { accessory: "olla" }]) assert.ok(!clean({ ...horno, ...bad }), json(bad));
    assert.ok(!clean(pan, pan, pan, pan, pan));
  }
  const [horno, grill] = anyPlan("Pan").steps, ok = (...steps) => !!cleanPlan({ ...anyPlan("Pan"), steps }, GENERAL);
  assert.equal(ok(pan, grill), false); // some ovens have no grill
  assert.ok(ok(pan, horno, grill));
});

test("oven: the app says when to light the oven after the stove, whatever the model wrote", () => {
  const pan = (minutes, ...reminders) => ({ program: "Hornalla", purpose: "Sellar", minutes, position: "fuego fuerte", accessory: "sartén", note: "", reminders: reminders.map(([at_min, text]) => ({ at_min, text })) });
  for (const [oven, base, light] of [[GENERAL, anyPlan("Pan"), /^Prendé el horno a \d+ °C$/], [AURORA, plan("Pan"), /^Prendé el horno en P\d\d, a \d+ °C$/]]) {
    const horno = { ...base.steps[0], preheat_min: 10 };
    const clean = (...steps) => {
      const p = cleanPlan({ ...base, steps }, oven);
      assert.deepEqual(cleanPlan(p, oven), p); // a plan adjusted later comes through again
      return p.steps;
    };
    const at = (s) => (s.reminders ?? []).map((r) => (light.test(r.text) ? "luz " : "") + r.at_min);
    assert.deepEqual(at(clean(pan(20), horno)[0]), ["luz 10"]);
    assert.deepEqual(at(clean(pan(20, [1, "Prendé el horno"], [5, "Revolvé"]), horno)[0]), ["5", "luz 10"]); // the model's own goes
    assert.deepEqual(at(clean(pan(20, [4, "a"], [10, "b"], [18, "c"]), horno)[0]), ["luz 9", "10", "18"]); // the last two stay
    assert.deepEqual(at(clean(pan(11, [1, "a"]), horno)[0]), ["1", "luz 2"]);
    assert.deepEqual(at(clean(pan(10, [1, "Prendé el horno"], [5, "b"]), horno)[0]), ["5"]); // too short: asked for at the change
    assert.equal(clean(pan(20), { ...horno, preheat_min: 0 })[1].preheat_min, 10);
    assert.equal(clean(horno, { ...horno, preheat_min: 0 })[1].preheat_min, 0); // already hot
    assert.deepEqual(at(clean(pan(20, [5, "Revolvé"]))[0]), ["5"]);
  }
});

test("oven: a stove step with stray oven numbers is stored with zeros, and its reminders stay inside the step", () => {
  const pan = { program: "Hornalla", purpose: "Sellar", minutes: 5, position: "fuego bajo", accessory: "plancha", note: "", temp_c: 200, preheat_min: 9, reminders: [{ at_min: 5, text: "fuera" }, { at_min: 0, text: "fuera" }, { at_min: 4, text: "dentro" }] };
  for (const [oven, base] of [[GENERAL, anyPlan("Pan")], [AURORA, plan("Pan")]]) {
    const s = cleanPlan({ ...base, steps: [pan] }, oven).steps[0];
    assert.deepEqual([s.temp_c, s.preheat_min, s.reminders], [0, 0, [{ at_min: 4, text: "dentro" }]]);
  }
});

test("oven: the page knows every word of a stove step", () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const of = (name) => new Function(`return ${page.match(new RegExp(`^const ${name} = (\\{.*?\\});`, "ms"))[1]}`)();
  assert.deepEqual(Object.keys(of("FIRES")), FIRES);
  assert.deepEqual(Object.keys(of("PANS")), PANS);
});

test("oven: the page knows every word of a plan for any oven", () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const of = (name) => new Function(`return ${page.match(new RegExp(`^const ${name} = (\\{.*?\\});`, "ms"))[1]}`)();
  for (const [name, words] of [["PROGRAMS", GENERAL.programs], ["LEVELS", GENERAL.positions], ["ACC", GENERAL.accessories]]) for (const w of words) assert.ok(Object.hasOwn(of(name), w), `${name} ${w}`);
});

// ---- deleting the account ----

const TABLES = ["houses", "payments", "users", "sessions", "login_codes", "history", "push_subs", "house_daily", "house_settings", "house_memory", "login_counts"];
// Deletes as a phone that already has its cookie: `as` would sign the user up again.
const leave = async (env, headers, method = "POST") => {
  const res = await handle(new Request("http://x/api/account/delete", { method, headers: { Origin: "http://x", ...headers } }), env);
  return { status: res.status, body: await res.json(), cookies: res.headers.getSetCookie() };
};
const cookieOf = (house) => ({ Cookie: `__Host-hornero=${String(house).padStart(43, "0")}` });

// Accounts 2 (two users, a payment) and 3, each with rows in every table and a cooking under way; and the household, cooking too.
async function accounts(t) {
  clock(t);
  const s = await shop(t, PAID);
  const { env } = s;
  Object.assign(env, { LOGIN_SECRET: "test-secret", mails: [], EMAIL: { send: async (m) => void env.mails.push(m) } });
  env.db.exec("INSERT INTO houses (id, personal) VALUES (3, 0)");
  for (const h of [2, 3]) {
    const call = as(env, h);
    assert.equal((await call("POST", "/api/push/sub", await phone(`https://web.push.apple.com/d${h}`))).status, 200);
    const { body } = await call(...OWN, model(anyPlan("Mía")).make);
    assert.equal((await call("POST", "/api/cook", { id: body.id })).status, 200);
    env.db.prepare("INSERT INTO house_daily (house_id, day, data, row_id, claimed_at) VALUES (?, ?, NULL, ?, 0)").run(h, DAY, body.id);
    env.db.prepare("INSERT INTO house_settings (house_id, name, value) VALUES (?, 'daily_hour', '7')").run(h);
    assert.equal((await call("PUT", "/api/memory", { lines: ["Sin sal"], base: [] })).status, 200);
    env.db.prepare("INSERT INTO login_codes (email, code_hash, expires_at) VALUES (?, 'h', ?)").run(`casa${h}@x.com`, NOON + 1e6);
    assert.equal((await call("POST", "/api/feedback", { text: "Anda bien" })).status, 200);
  }
  env.db.exec("INSERT INTO users (id, email, house_id) VALUES (20, 'otra@x.com', 2)");
  env.db.exec("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('otra', 20, 9e15)");
  env.db.exec("INSERT INTO login_codes (email, code_hash, expires_at) VALUES ('otra@x.com', 'h', 9e15)");
  assert.equal((await s.a("POST", "/api/cook", { id: 1 })).status, 200);
  assert.deepEqual(await s.paid(), OK);
  env.db.exec("INSERT INTO payments (id, house_id, recipes) VALUES ('ORD3', 3, 50)");
  const users = "SELECT id FROM users WHERE house_id = ?", emails = "SELECT email FROM users WHERE house_id = ?";
  const where = { houses: "id = ?", sessions: `user_id IN (${users})`, login_codes: `email IN (${emails})`, login_counts: "key = 'feedback:' || CAST(? AS INTEGER)" };
  const rowsOf = (h) => Object.fromEntries(TABLES.map((n) => [n, env.db.prepare(`SELECT * FROM ${n} WHERE ${where[n] ?? "house_id = ?"}`).all(h).map((r) => ({ ...r }))]));
  const all = () => json([TABLES.map((n) => env.db.prepare(`SELECT * FROM ${n}`).all()), Object.entries(env.cooks).map(([k, c]) => [k, [...c.ctx.storage.data], c.ctx.storage.alarm])]);
  const timer = (h) => env.cooks[`house:${h}`].ctx.storage;
  return { ...s, rowsOf, all, timer };
}

test("account: deleting it empties the house, keeps its payment and touches no other", async (t) => {
  const { env, mp, paid, has, rowsOf, timer } = await accounts(t);
  // A table added later must be looked at here: emptied by deleteAccount, or known to hold nothing of an account.
  const known = [...TABLES, "daily", "settings", "memory"].sort();
  assert.deepEqual(env.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name), known);
  for (const h of [2, 3]) for (const [name, list] of Object.entries(rowsOf(h))) assert.ok(list.length, `${name} ${h}`);
  assert.ok(timer(2).alarm && timer(2).data.size);
  const other = json([rowsOf(3), rowsOf(1), [...timer(3).data], timer(3).alarm]), before = rowsOf(2);

  const res = await leave(env, cookieOf(2));
  assert.deepEqual([res.status, res.body], [200, {}]);
  assert.equal(res.cookies.length, 1);
  assert.match(res.cookies[0], /^__Host-hornero=;.*Max-Age=0/);
  const { houses, payments, ...rest } = rowsOf(2);
  assert.deepEqual(rest, Object.fromEntries(Object.keys(rest).map((n) => [n, []])));
  assert.deepEqual(payments, before.payments);
  assert.deepEqual(houses, [{ ...before.houses[0], recipes_left: 0 }]);
  // By what they hold too: without their user, rowsOf would no longer find them.
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 1);
  assert.deepEqual(env.db.prepare("SELECT email FROM login_codes").all().map((r) => r.email), ["casa3@x.com"]);
  assert.deepEqual([timer(2).data.size, timer(2).alarm], [0, null]);
  assert.equal(json([rowsOf(3), rowsOf(1), [...timer(3).data], timer(3).alarm]), other);
  assert.equal((await leave(env, cookieOf(2))).status, 401);

  mp.orders = [{ ...PAID, status: "refunded" }];
  assert.deepEqual(await paid(), OK);
  assert.deepEqual(has(), [0, 0]);
  assert.ok(rowsOf(2).payments[0].reversed_at);

  const post = (path, body) => handle(new Request(`http://x${path}`, { method: "POST", headers: { Origin: "http://x" }, body: json(body) }), env);
  assert.equal((await post("/api/login", { email: "casa2@x.com" })).status, 200);
  assert.equal((await post("/api/login/verify", { email: "casa2@x.com", code: env.mails.at(-1).subject.match(/\d{6}/)[0] })).status, 200);
  assert.equal(env.db.prepare("SELECT house_id FROM users WHERE email = 'casa2@x.com'").get().house_id, 4);
});

test("account: the household, an account in a personal house, a foreign page and no session delete nothing", async (t) => {
  const { env, all } = await accounts(t);
  env.db.exec("INSERT INTO houses (id, personal) VALUES (5, 1)");
  signedIn(env, 5);
  signedIn(env, 1); // the household's own house, reached with an email
  const before = all();
  for (const [status, headers, method] of [
    [403, { "X-Hornero-Code": CODE }], [403, { "X-Hornero-Code": CODE, ...cookieOf(2) }], [403, cookieOf(1)], [403, cookieOf(5)],
    [403, { ...cookieOf(2), Origin: "https://otra.com" }], [401, {}], [404, cookieOf(2), "GET"], [404, cookieOf(2), "DELETE"],
  ]) {
    const res = await leave(env, headers, method);
    assert.equal(res.status, status, json([headers, method]));
    assert.deepEqual(res.cookies, []);
    assert.equal(all(), before, json([headers, method]));
  }
});

test("account: if the timer can't be emptied nothing is deleted, and it can be tried again", async (t) => {
  const { env, all, timer } = await accounts(t);
  const before = all(), { deleteAll } = timer(2);
  timer(2).deleteAll = async () => { throw new Error("down"); };
  assert.equal((await leave(env, cookieOf(2))).status, 500);
  assert.equal(all(), before);
  timer(2).deleteAll = deleteAll;
  assert.equal((await leave(env, cookieOf(2))).status, 200);
});

test("account: a session due to be renewed is signed out, and one that never cooked can leave", async (t) => {
  clock(t);
  const { env } = await twoHouses();
  env.db.prepare("UPDATE sessions SET expires_at = ?").run(NOON + 864e5);
  const me = await handle(new Request("http://x/api/me", { headers: { Origin: "http://x", ...cookieOf(2) } }), env);
  assert.equal(me.headers.getSetCookie().length, 1); // renewed
  env.db.prepare("UPDATE sessions SET expires_at = ?").run(NOON + 864e5);
  const { status, cookies } = await leave(env, cookieOf(2));
  assert.equal(status, 200);
  assert.equal(cookies.length, 1);
  assert.match(cookies[0], /^__Host-hornero=;.*Max-Age=0/);
});

test("account: a recipe the model was writing when it was deleted is not stored", async (t) => {
  clock(t);
  for (const [ask1, status] of [[ask("Pan"), 402], [ask("Pan", { fresh: true }), 402], [OWN, 401]]) {
    const { env, b } = await twoHouses();
    let asked, answer;
    const started = new Promise((res) => (asked = res)), held = new Promise((res) => (answer = res));
    const late = b(...ask1, () => ({ beta: { messages: { create: async () => (asked(), await held, { stop_reason: "end_turn", content: [{ type: "text", text: json(anyPlan("Pan")) }] }) } } }));
    await started;
    assert.equal((await leave(env, cookieOf(2))).status, 200);
    answer();
    assert.equal((await late).status, status, json(ask1));
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM history WHERE house_id = 2").get().n, 0);
  }
});
