import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handle } from "../src/index.js";
import { SYSTEM_PROMPT, RESPONSE_SCHEMA } from "../src/oven.js";

const CODE = "test-code";

// Minimal D1 stand-in over node:sqlite, running the real migration.
function fakeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const stmt = (st, args = []) => ({
    bind: (...a) => stmt(st, a),
    first: async () => st.get(...args) ?? null,
    all: async () => ({ results: st.all(...args) }),
  });
  return { db, HORNERO_CODE: CODE, DB: { prepare: (sql) => stmt(db.prepare(sql)) } };
}

const plan = (step = {}) => ({
  dish: "Pollo al horno",
  assumption: "1,5 kg",
  steps: [{ program: "P01", purpose: "Cocción", temp_c: 200, minutes: 60, position: "B", preheat_min: 5, accessory: "bandeja lisa", note: "", ...step }],
  tip: "Dalo vuelta a la mitad.",
});

// Fake client: records the request, returns a thinking block before the text block like the real API.
function fakeClient(reply) {
  const calls = [];
  const make = () => ({ beta: { messages: { create: async (params) => (calls.push(params), reply) } } });
  return { calls, make };
}
const ok = (p) => ({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(p) }] });

const req = (path, { method = "GET", body, code = CODE } = {}) =>
  new Request(`http://x${path}`, {
    method,
    headers: code ? { "X-Hornero-Code": code } : {},
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });

test("auth: missing, wrong, or unset secret -> 401", async () => {
  const env = fakeEnv();
  assert.equal((await handle(req("/api/history", { code: null }), env)).status, 401);
  assert.equal((await handle(req("/api/history", { code: "nope" }), env)).status, 401);
  assert.equal((await handle(req("/api/unknown", { code: "nope" }), env)).status, 401);
  assert.equal((await handle(req("/api/history", { code: null }), { ...env, HORNERO_CODE: "" })).status, 401);
  assert.equal((await handle(req("/api/history"), env)).status, 200);
});

test("suggest: valid plan is saved and returned with id; request shape is right", async () => {
  const env = fakeEnv();
  const ai = fakeClient(ok(plan()));
  const res = await handle(req("/api/suggest", { method: "POST", body: { dish: "  pollo  " } }), env, ai.make);
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.id, 1);
  assert.deepEqual({ ...out, id: undefined }, { id: undefined, ...plan() });

  const row = env.db.prepare("SELECT * FROM history").get();
  assert.equal(row.dish, "pollo");
  assert.equal(row.quantity, "");
  assert.deepEqual(JSON.parse(row.plan), plan());

  const p = ai.calls[0];
  assert.equal(p.model, "claude-sonnet-5-5");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.system, [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }]);
  assert.equal(p.output_config.effort, "low");
  assert.equal(p.output_config.format.type, "json_schema");
  assert.equal(p.output_config.format.schema, RESPONSE_SCHEMA);
  assert.match(p.messages[0].content, /pollo[\s\S]*no especificada/);
});

for (const [name, reply] of [
  ["invalid program", ok(plan({ program: "P99" }))],
  ["temp out of range", ok(plan({ temp_c: 500 }))],
  ["temp below oven min (50)", ok(plan({ temp_c: 40 }))],
  ["spiedo on a program without spiedo", ok(plan({ accessory: "spiedo" }))],
  ["refusal", { stop_reason: "refusal", content: [] }],
  ["max_tokens", { stop_reason: "max_tokens", content: [{ type: "text", text: '{"dish":' }] }],
  ["no text block", { stop_reason: "end_turn", content: [] }],
]) {
  test(`suggest: ${name} -> 502, nothing saved`, async () => {
    const env = fakeEnv();
    const res = await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo" } }), env, fakeClient(reply).make);
    assert.equal(res.status, 502);
    assert.ok((await res.json()).error);
    assert.equal(env.db.prepare("SELECT COUNT(*) n FROM history").get().n, 0);
  });
}

test("suggest: SDK error -> 502", async () => {
  const make = () => ({ beta: { messages: { create: async () => { throw Object.assign(new Error("x"), { status: 500 }); } } } });
  const res = await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo" } }), fakeEnv(), make);
  assert.equal(res.status, 502);
});

test("suggest: bad input -> 400 without calling the model", async () => {
  const ai = fakeClient(ok(plan()));
  for (const body of ["{not json", { dish: "" }, { dish: "   " }, { dish: "x".repeat(121) }, { dish: "pollo", quantity: "x".repeat(61) }, { dish: "pollo", quantity: 3 }, [1]]) {
    assert.equal((await handle(req("/api/suggest", { method: "POST", body }), fakeEnv(), ai.make)).status, 400, JSON.stringify(body));
  }
  assert.equal(ai.calls.length, 0);
});

test("history: list, update only given fields, delete, 404s", async () => {
  const env = fakeEnv();
  await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo", quantity: "1 kg" } }), env, fakeClient(ok(plan())).make);
  await handle(req("/api/suggest", { method: "POST", body: { dish: "pizza" } }), env, fakeClient(ok(plan())).make);

  const list = await (await handle(req("/api/history"), env)).json();
  assert.deepEqual(list.map((r) => r.dish), ["pizza", "pollo"]);
  assert.equal(list[1].favorite, false);
  assert.deepEqual(list[1].plan, plan());

  let r = await (await handle(req("/api/history/1", { method: "POST", body: { favorite: true } }), env)).json();
  assert.equal(r.favorite, true);
  assert.equal(r.note, "");
  r = await (await handle(req("/api/history/1", { method: "POST", body: { note: "salió rico" } }), env)).json();
  assert.equal(r.favorite, true);
  assert.equal(r.note, "salió rico");

  assert.equal((await handle(req("/api/history/1", { method: "POST", body: { favorite: "yes" } }), env)).status, 400);
  assert.equal((await handle(req("/api/history/1", { method: "POST", body: { note: "x".repeat(501) } }), env)).status, 400);
  assert.equal((await handle(req("/api/history/99", { method: "POST", body: { favorite: true } }), env)).status, 404);

  assert.equal((await handle(req("/api/history/2", { method: "DELETE" }), env)).status, 200);
  assert.equal((await handle(req("/api/history/2", { method: "DELETE" }), env)).status, 404);
  assert.equal((await (await handle(req("/api/history"), env)).json()).length, 1);
});

test("suggest: repeated dish answers from history without calling Claude; fresh:true asks again", async () => {
  const env = fakeEnv();
  const ai = fakeClient(ok(plan()));
  await handle(req("/api/suggest", { method: "POST", body: { dish: "Pollo  al horno", quantity: "1 kg" } }), env, ai.make);
  await handle(req("/api/history/1", { method: "POST", body: { note: "salió seco" } }), env, ai.make);

  const hit = await (await handle(req("/api/suggest", { method: "POST", body: { dish: " pollo al HORNO ", quantity: "1 KG" } }), env, ai.make)).json();
  assert.equal(ai.calls.length, 1);
  assert.equal(hit.cached, true);
  assert.equal(hit.id, 1);
  assert.equal(hit.note, "salió seco");
  assert.deepEqual(hit.steps, plan().steps);

  const otherQty = await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo al horno", quantity: "2 kg" } }), env, ai.make);
  assert.equal(otherQty.status, 200);
  assert.equal(ai.calls.length, 2);

  const fresh = await (await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo al horno", quantity: "1 kg", fresh: true } }), env, ai.make)).json();
  assert.equal(ai.calls.length, 3);
  assert.equal(fresh.cached, undefined);
  assert.equal(fresh.id, 3);
});

test("suggest: refusal, unparseable text, and out-of-range plans -> 502, nothing saved; empty note clears; cached hit prefers favorite", async () => {
  const bad = [
    { stop_reason: "refusal", content: [] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] },
    ok(plan({ temp_c: 300 })),
    ok(plan({ program: "P99" })),
    ok(plan({ accessory: "spiedo" })), // P01 has no spiedo
  ];
  for (const reply of bad) {
    const env = fakeEnv();
    const res = await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo" } }), env, fakeClient(reply).make);
    assert.equal(res.status, 502, JSON.stringify(reply).slice(0, 80));
    assert.equal(env.db.prepare("SELECT count(*) AS n FROM history").get().n, 0);
  }

  const env = fakeEnv();
  const ai = fakeClient(ok(plan()));
  for (let i = 0; i < 2; i++) await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo", fresh: true } }), env, ai.make);
  await handle(req("/api/history/1", { method: "POST", body: { favorite: true, note: "x" } }), env);
  assert.equal((await (await handle(req("/api/history/1", { method: "POST", body: { note: "" } }), env)).json()).note, "");
  const hit = await (await handle(req("/api/suggest", { method: "POST", body: { dish: "pollo" } }), env, ai.make)).json();
  assert.equal(hit.id, 1); // older but favorite beats newer id 2
});
