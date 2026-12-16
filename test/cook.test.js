// Unit 3: cooking timer (src/cook.js), Web Push (src/push.js), their routes and the idea-of-the-day push (src/index.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handle, dailyPush, scheduled } from "../src/index.js";
import { begin, advance, apply, nextAlarm, withCooking, NUDGE_MS, ASK_MS, hhmm } from "../src/cook.js";
import { encrypt, vapidAuth, publicKey, b64u, unb64u, pushAll } from "../src/push.js";
import { AURORA, cleanPlan, RESPONSE_SCHEMA } from "../src/oven.js";

const CODE = "test-code";
const MIN = 60_000;
const MIGRATIONS = new URL("../migrations/", import.meta.url);

// Same D1 stand-in as index.test.js, plus a Durable Object stand-in for COOK with a fake storage and alarm.
function fakeEnv({ vapid } = {}) {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  const stmt = (st, args = []) => ({
    bind: (...a) => stmt(st, a),
    first: async () => st.get(...args) ?? null,
    all: async () => ({ results: st.all(...args) }),
    run: async () => ({ success: true, meta: { changes: st.run(...args).changes } }),
  });
  const env = { db, HORNERO_CODE: CODE, DB: { prepare: (sql) => stmt(db.prepare(sql)) } };
  if (vapid) env.VAPID_PRIVATE_KEY = JSON.stringify(vapid);
  const cook = fakeCook(env);
  env.cook = cook;
  env.COOK = { getByName: (name) => (assert.equal(name, "house"), cook) };
  return env;
}

// The object as the runtime would hold it: storage is a Map, the alarm one number. Pushes are recorded, not sent.
function fakeCook(env, clock = { now: Date.parse("2026-12-10T21:00:00Z") }) {
  const data = new Map();
  const storage = {
    alarm: null,
    alarms: [],
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => void data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    setAlarm: async (t) => { storage.alarm = t; storage.alarms.push(t); },
    deleteAlarm: async () => { storage.alarm = null; },
  };
  const Cook = withCooking(class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } });
  const obj = new (class extends Cook {
    now() { return clock.now; }
    async send(pushes) { this.sent.push(...pushes); }
  })({ storage }, env);
  obj.sent = [];
  obj.clock = clock;
  obj.storage = storage;
  // Runs the alarm the way the runtime does: when it is due.
  obj.ring = async () => { clock.now = storage.alarm; await obj.alarm(); };
  return obj;
}

const req = (path, { method = "GET", body, code = CODE } = {}) =>
  new Request(`http://x${path}`, {
    method,
    headers: code ? { "X-Hornero-Code": code } : {},
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });

// Pollo al horno con papas: preheat 10, then P01 50 min with a flip at 25, then P07 8 min. Same as the ?demo plan.
const twoSteps = () => ({
  dish: "Pollo al horno con papas",
  assumption: "",
  steps: [
    { program: "P01", purpose: "Cocción", temp_c: 200, minutes: 50, position: "B", preheat_min: 10, accessory: "bandeja lisa", note: "", reminders: [{ at_min: 25, text: "Dalo vuelta" }] },
    { program: "P07", purpose: "Dorar", temp_c: 230, minutes: 8, position: "B", preheat_min: 5, accessory: "bandeja lisa", note: "" },
  ],
  tip: "Dejalo reposar 5 minutos.",
});
const snap = (plan = twoSteps()) => ({ dish: plan.dish, plan, plan_id: 7, day: null });

// ---- state machine ----

test("cook: a whole cooking, every push in order with the spec's words", () => {
  const t0 = 1_000_000;
  let c = begin(snap(), t0);
  assert.equal(c.state, "preheat");
  assert.equal(c.ends_at, t0 + 10 * MIN);
  assert.equal(nextAlarm(c), t0 + 10 * MIN);
  const all = [];
  const at = (t) => { const r = advance(c, t); c = r.cook; all.push(...r.pushes.map((p) => [p.title, p.body, p.url])); };

  at(t0 + 10 * MIN);
  assert.equal(c.state, "wait_food");
  assert.equal(nextAlarm(c), t0 + 10 * MIN + NUDGE_MS);
  at(t0 + 13 * MIN); // nudge, once
  at(t0 + 20 * MIN);
  assert.equal(nextAlarm(c), null);
  const go = t0 + 20 * MIN;
  c = apply(c, "go", 0, go);
  assert.equal(c.state, "run");
  assert.equal(nextAlarm(c), go + 25 * MIN); // the flip first
  at(go + 25 * MIN);
  assert.equal(nextAlarm(c), go + 50 * MIN);
  at(go + 50 * MIN);
  assert.equal(c.state, "wait_change");
  assert.equal(c.step, 1);
  assert.equal(nextAlarm(c), go + 53 * MIN);
  at(go + 53 * MIN);
  c = apply(c, "go", 1, go + 55 * MIN);
  assert.equal(nextAlarm(c), go + 63 * MIN); // no preheat on step 2, no reminder
  at(go + 63 * MIN);
  assert.equal(c.state, "done");
  assert.equal(nextAlarm(c), go + 108 * MIN); // the "¿Cómo salió?" 45 min after it finished
  assert.deepEqual(all, [
    ["Horno caliente", 'Meté la comida y tocá "Ya está en el horno".', "/?v=cook"],
    ["¿Ya está en el horno?", "El reloj está esperando.", "/?v=cook"],
    ["Dalo vuelta", "Pollo al horno con papas: quedan 25 min de este paso.", "/?v=cook"],
    ["Cambiá el horno a P07", "230 °C, nivel B, 8 min. Tocá cuando lo cambies.", "/?v=cook"],
    ["¿Ya cambiaste a P07?", "El reloj está esperando.", "/?v=cook"],
    ["Listo: pollo al horno con papas", "Se cumplió el tiempo. Ya se puede sacar del horno.", "/?v=cook"],
  ]);
});

test("cook: the pushes of a plan for any oven say what to do, with no codes", () => {
  const plan = twoSteps();
  Object.assign(plan.steps[0], { program: "Horno", position: "medio", preheat_min: 0, reminders: [] });
  plan.steps.splice(1, 1, { ...plan.steps[0], temp_c: 220, position: "abajo", minutes: 10 }, { ...plan.steps[0], program: "Grill", temp_c: 230, position: "arriba", minutes: 5 });
  const said = (c, t) => advance(c, t).pushes.map((p) => [p.title, p.body]);
  const total = 65 * MIN, later = begin({ ...snap(plan), ready_by: total + MIN }, 0);
  assert.match(said(later, MIN)[0][1], /: Horno, 200 °C, nivel medio\. Para comer/);
  const run = (step) => ({ ...begin(snap(plan), 0), state: "run", step, ends_at: 0 });
  assert.deepEqual(said(run(0), 0), [["Cambiá el horno a 220 °C", "220 °C, nivel de abajo, 10 min. Tocá cuando lo cambies."]]);
  assert.deepEqual(said(run(1), NUDGE_MS), [["Pasá al grill", "230 °C, nivel de arriba, 5 min. Tocá cuando lo cambies."], ["¿Ya cambiaste el horno?", "El reloj está esperando."]]);
});

const pan = (position, minutes, accessory = "sartén") => ({ program: "Hornalla", purpose: "Cocinar", temp_c: 0, minutes, position, preheat_min: 0, accessory, note: "" });
const horno = (over) => ({ program: "Horno", purpose: "Cocinar", temp_c: 200, minutes: 25, position: "medio", preheat_min: 10, accessory: "asadera", note: "", ...over });
// Every push of a cooking where nobody taps until the nudge has gone out.
function pushesOf(steps, ready_by) {
  let c = begin({ ...snap({ dish: "Lomo", assumption: "", tip: "", steps }), ready_by }, 0), all = [];
  while (c.state !== "done") {
    const at = nextAlarm(c), r = at == null ? { cook: apply(c, "go", c.step, c.since + NUDGE_MS), pushes: [] } : advance(c, at);
    c = r.cook; all.push(...r.pushes);
  }
  return all;
}

test("cook: the pushes of a stove plan speak of the fire and the pan, never of the oven", () => {
  const all = pushesOf([pan("fuego fuerte", 5), pan("fuego bajo", 10), pan("fuego bajo", 4), pan("fuego medio", 6, "olla")], 60 * MIN);
  assert.deepEqual(all.map((p) => p.title), ["Poné la sartén al fuego", "¿Ya está al fuego?", "Cambiá a fuego bajo", "¿Ya está al fuego?", "Seguí a fuego bajo", "¿Ya está al fuego?", "Pasá a la olla, fuego medio", "¿Ya está al fuego?", "Listo: lomo"]);
  assert.match(all[0].body, /^Lomo: fuego fuerte\. Para comer a las /);
  assert.equal(all[2].body, "En la sartén, 10 min. Tocá cuando esté al fuego.");
  assert.equal(all.at(-1).body, "Se cumplió el tiempo. Ya se puede apagar el fuego.");
  assert.doesNotMatch(JSON.stringify(all), /horno|°C|nivel|undefined/i);
});

test("cook: stove then oven says to light it; oven then stove says to move", () => {
  const sear = pushesOf([pan("fuego fuerte", 8), horno()]);
  assert.deepEqual(sear.slice(1).map((p) => [p.title, p.body]), [
    ["Prendé el horno a 200 °C", "Meté la comida cuando esté caliente: nivel medio, 25 min. Tocá cuando esté adentro."],
    ["¿Ya está en el horno?", "El reloj está esperando."],
    ["Listo: lomo", "Se cumplió el tiempo. Ya se puede sacar del horno."],
  ]);
  assert.equal(pushesOf([pan("fuego fuerte", 8), horno({ program: "P01", position: "C" })])[1].title, "Prendé el horno en P01, a 200 °C");
  // lit ahead by the stove step's reminder: the food goes straight in
  const lit = { ...pan("fuego fuerte", 12), reminders: [{ at_min: 2, text: "Prendé el horno a 200 °C" }] };
  assert.deepEqual(pushesOf([lit, horno()]).slice(1, 4).map((p) => [p.title, p.body]), [
    ["Prendé el horno a 200 °C", "Lomo: quedan 10 min de este paso."],
    ["Pasá al horno, 200 °C", "Nivel medio, 25 min. Tocá cuando esté adentro."],
    ["¿Ya está en el horno?", "El reloj está esperando."],
  ]);
  const last = { ...pan("fuego medio", 4), reminders: [{ at_min: 3, text: "Mirá la clara" }] };
  assert.equal(pushesOf([last]).find((p) => p.title === "Mirá la clara").body, "Lomo: queda 1 min de este paso.");
  // "¿Ya está en el horno?" waits for an oven just lit to heat, and only for that one
  const asks = (...steps) => nextAlarm(advance({ ...begin(snap({ dish: "Lomo", steps }), 0), state: "run", step: 0, ends_at: 0 }, 0).cook);
  assert.equal(asks(pan("fuego fuerte", 8), horno()), 10 * MIN + NUDGE_MS);
  assert.equal(asks({ ...lit, reminders: [] }, horno()), 10 * MIN + NUDGE_MS);
  assert.equal(asks(horno(), horno()), NUDGE_MS);
  const back = pushesOf([horno(), pan("fuego medio", 5)]);
  assert.deepEqual(back.slice(-3).map((p) => p.title), ["Pasá a la hornalla, fuego medio", "¿Ya está al fuego?", "Listo: lomo"]);
  assert.match(back.at(-1).body, /apagar el fuego/);
});

test("cook: outside the household the page and the pushes name a change of step the same way, and step 1 changes nothing", () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), line = (n) => page.match(new RegExp(`^const ${n} = .*$`, "m"))[0];
  const changeTo = new Function(`${["isAny", "isStove", "rems", "afterStove", "coldOven"].map(line).join("\n")}\n${page.match(/^function changeTo\(.*?^}$/ms)[0]} return changeTo;`)();
  const steps = [pan("fuego fuerte", 8), horno(), pan("fuego medio", 5), pan("fuego medio", 5), pan("fuego bajo", 5), pan("fuego bajo", 5, "olla"), horno({ program: "Grill" }), { ...pan("fuego bajo", 15), reminders: [{ at_min: 5, text: "Prendé el horno a 200 °C" }] }, horno(), pan("fuego bajo", 5), horno({ program: "P01", position: "C" })];
  assert.equal(changeTo(steps, 0), "");
  for (let i = 1; i < steps.length; i++) assert.equal(changeTo(steps, i), advance({ ...begin(snap({ dish: "Lomo", steps }), 0), state: "run", step: i - 1, ends_at: 0 }, 0).pushes.at(-1).title);
});

test("cook: to eat at a time, the oven lit after the stove counts its preheat; the page does the same sum", () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), line = (n) => page.match(new RegExp(`^const ${n} = .*$`, "m"))[0];
  const planMin = new Function(`${["isStove", "rems", "afterStove", "coldOven", "planMin"].map(line).join("\n")} return planMin;`)();
  for (const [steps, min] of [
    [[pan("fuego fuerte", 8), horno()], 43],
    [[pan("fuego fuerte", 8), horno(), horno({ preheat_min: 5 })], 68], // the second one finds it hot
    [[{ ...pan("fuego fuerte", 12), reminders: [{ at_min: 2, text: "Prendé el horno a 200 °C" }] }, horno()], 37], // lit ahead
    [[horno(), pan("fuego medio", 5)], 40],
    [[horno(), horno({ preheat_min: 5 })], 60], // only ovens: as always
    [[horno({ minutes: undefined, preheat_min: undefined }), pan("fuego medio", 5)], 5], // what an old plan lacks counts as 0
  ]) {
    assert.equal(begin({ ...snap({ dish: "Lomo", steps }), ready_by: 300 * MIN }, 0).ends_at, (300 - min) * MIN);
    assert.equal(planMin(steps), min);
  }
  const bare = { ...begin(snap({ dish: "Lomo", steps: [pan("fuego medio", 5), horno({ minutes: undefined, preheat_min: undefined })] }), 0), state: "wait_change", step: 1, since: 0 };
  assert.equal(nextAlarm(bare), NUDGE_MS);
  assert.equal(apply(bare, "go", 1, 7).ends_at, 7);
});

test("cook: no preheat waits for the food at once; go during preheat starts the clock early", () => {
  const plan = twoSteps();
  plan.steps[0].preheat_min = 0;
  const c = begin(snap(plan), 0);
  assert.equal(c.state, "wait_food");
  assert.equal(nextAlarm(c), NUDGE_MS);
  const early = apply(begin(snap(), 0), "go", 0, 4 * MIN);
  assert.equal(early.state, "run");
  assert.equal(early.ends_at, 54 * MIN);
});

test("cook: pause freezes the clock and the reminders; resume shifts them", () => {
  let c = apply(begin(snap(), 0), "go", 0, 0); // running, ends at 50, flip at 25
  c = apply(c, "pause", 0, 10 * MIN);
  assert.equal(c.state, "paused");
  assert.equal(c.left_ms, 40 * MIN);
  assert.equal(nextAlarm(c), null);
  assert.deepEqual(advance(c, 100 * MIN).pushes, []); // nothing while paused
  c = apply(c, "resume", 0, 30 * MIN);
  assert.equal(c.state, "run");
  assert.equal(c.ends_at, 70 * MIN);
  assert.equal(nextAlarm(c), 45 * MIN); // the flip moved by the 20 paused minutes
  // pause in preheat comes back to preheat
  let p = apply(begin(snap(), 0), "pause", 0, 4 * MIN);
  p = apply(p, "resume", 0, 9 * MIN);
  assert.equal(p.state, "preheat");
  assert.equal(p.ends_at, 15 * MIN);
});

test("cook: a stale or double tap changes nothing; cancel ends it from any state", () => {
  let c = apply(begin(snap(), 0), "go", 0, 0);
  c = advance(c, 50 * MIN).cook; // waiting for the change to P07, step 1
  const again = apply(c, "go", 0, 51 * MIN); // the other phone's late "Ya está en el horno" for step 0
  assert.deepEqual(again, c);
  const changed = apply(c, "go", 1, 51 * MIN);
  assert.deepEqual(apply(changed, "go", 1, 52 * MIN), changed); // second "Ya cambié el programa"
  assert.deepEqual(apply(changed, "resume", 1, 52 * MIN), changed); // not paused
  assert.deepEqual(apply(c, "pause", 1, 51 * MIN), c); // no pause while waiting
  assert.equal(apply(changed, "cancel", 0, 52 * MIN), null);
});

test("cook: a late alarm sends what is due in order, and skips a reminder whose step is over", () => {
  const c = apply(begin(snap(), 0), "go", 0, 0);
  const { cook, pushes } = advance(c, 54 * MIN); // the object slept through the flip and the step end
  assert.deepEqual(pushes.map((p) => p.title), ["Cambiá el horno a P07", "¿Ya cambiaste a P07?"]);
  assert.equal(cook.state, "wait_change");
  const one = advance(c, 26 * MIN);
  assert.deepEqual(one.pushes.map((p) => p.title), ["Dalo vuelta"]);
  assert.deepEqual(advance(one.cook, 27 * MIN).pushes, []); // sent once
});

test("cook object: alarms ring in order and each push goes out once, saved before it is sent", async () => {
  const env = fakeEnv();
  const o = env.cook;
  const t0 = o.clock.now;
  const { cook, busy } = await o.start(snap());
  assert.equal(busy, false);
  assert.equal(cook.state, "preheat");
  await o.ring(); // preheat ends
  await o.ring(); // nudge
  assert.equal(o.storage.alarm, null);
  o.clock.now += MIN;
  await o.act("go", 0);
  await o.ring(); // flip
  await o.ring(); // step 1 ends
  await o.act("go", 1); // at once, no nudge
  await o.ring(); // done
  assert.equal(o.storage.alarm, t0 + 117 * MIN); // the "¿Cómo salió?" still owed
  assert.deepEqual(o.storage.alarms.map((t) => (t - t0) / MIN), [10, 13, 39, 64, 67, 72, 117]); // 67: the nudge set at the step end, replaced by the tap
  assert.deepEqual(o.sent.map((p) => p.title), ["Horno caliente", "¿Ya está en el horno?", "Dalo vuelta", "Cambiá el horno a P07", "Listo: pollo al horno con papas"]);
  await o.alarm(); // a retried alarm: nothing new
  assert.equal(o.sent.length, 5);
  assert.equal((await o.view()).state, "done");
  assert.equal(await o.act("cancel", 1), null);
  assert.equal(await o.view(), null);
  assert.equal(o.storage.alarm, null);
});

test("cook object: view shows what is due without sending; a second start answers the running one", async () => {
  const o = fakeEnv().cook;
  await o.start(snap());
  o.clock.now += 11 * MIN;
  assert.equal((await o.view()).state, "wait_food");
  assert.equal(o.sent.length, 0); // the alarm sends it
  const other = await o.start({ ...snap(), plan_id: 9, dish: "Pizza" });
  assert.equal(other.busy, true);
  assert.equal(other.cook.dish, "Pollo al horno con papas");
});

// ---- reminders in the plan ----

test("plan reminders: in the schema, kept when inside the step, dropped when not, absent on old rows", () => {
  const step = RESPONSE_SCHEMA.properties.steps.items.anyOf[0];
  assert.ok(step.required.includes("reminders"));
  assert.equal(step.properties.reminders.items.additionalProperties, false);
  const p = twoSteps();
  p.steps[0].reminders = [{ at_min: 50, text: "Fuera" }, { at_min: 30, text: " Rotá la bandeja " }, { at_min: 10, text: "x".repeat(60) }, { at_min: 0, text: "Antes" }];
  p.steps[1].reminders = [];
  const out = cleanPlan(p, AURORA);
  assert.deepEqual(out.steps[0].reminders, [{ at_min: 10, text: "x".repeat(40) }, { at_min: 30, text: "Rotá la bandeja" }]);
  assert.equal("reminders" in out.steps[1], false);
  delete p.steps[0].reminders;
  assert.equal("reminders" in cleanPlan(p, AURORA).steps[0], false);
  assert.equal(cleanPlan({ ...p, steps: [{ ...p.steps[0], reminders: "no" }] }, AURORA), null);
});

// ---- Web Push ----

// RFC 8291 section 5 and appendix A.
const RFC = {
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

test("push: aes128gcm matches the RFC 8291 example byte for byte", async () => {
  const pub = unb64u(RFC.asPublic);
  const jwk = { kty: "EC", crv: "P-256", d: RFC.asPrivate, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)) };
  const local = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", pub, { name: "ECDH", namedCurve: "P-256" }, true, []),
  };
  const out = await encrypt("When I grow up, I want to be a watermelon", RFC.uaPublic, RFC.auth, { salt: unb64u(RFC.salt), local });
  assert.equal(b64u(out), RFC.body);
});

// A phone: its key pair and auth secret, and the decryption it does (RFC 8291 from the receiving side).
async function phone(endpoint = "https://web.push.apple.com/abc") {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const p256dh = b64u(await crypto.subtle.exportKey("raw", keys.publicKey));
  const auth = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const open = async (body) => {
    const b = new Uint8Array(body);
    const salt = b.slice(0, 16), asPublic = b.slice(21, 86), enc = new TextEncoder();
    const as = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: as }, keys.privateKey, 256);
    const hk = async (s, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8));
    const ikm = await hk(unb64u(auth), secret, new Uint8Array([...enc.encode("WebPush: info\0"), ...unb64u(p256dh), ...asPublic]), 32);
    const key = await crypto.subtle.importKey("raw", await hk(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hk(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, key, b.slice(86)));
    assert.equal(plain.at(-1), 2);
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
  };
  return { endpoint, keys: { p256dh, auth }, open };
}

const vapidKey = async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  return crypto.subtle.exportKey("jwk", privateKey);
};

test("push: the VAPID header is an ES256 JWT for the push service's origin, signed by the key it names", async () => {
  const jwk = await vapidKey();
  const now = Date.parse("2026-12-10T12:00:00Z");
  const h = await vapidAuth("https://web.push.apple.com/QGuQyavXutnMH", jwk, "https://mihornero.com", now);
  const [, t, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, publicKey(jwk));
  const [head, body, sig] = t.split(".");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(unb64u(head))), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(new TextDecoder().decode(unb64u(body)));
  assert.equal(claims.aud, "https://web.push.apple.com");
  assert.equal(claims.sub, "https://mihornero.com");
  assert.ok(claims.exp > now / 1000 && claims.exp <= now / 1000 + 24 * 3600);
  const pub = await crypto.subtle.importKey("raw", unb64u(k), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, unb64u(sig), new TextEncoder().encode(`${head}.${body}`)));
});

// fetch stand-in for the push services: records each request, answers the status set per endpoint (201 by default).
function pushServices(t, statuses = {}) {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push({ url, init });
    return new Response(null, { status: statuses[url] ?? 201 });
  });
  return sent;
}

test("push: every phone gets the message encrypted for it; a phone the service forgot (404, 410) is removed", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const a = await phone("https://web.push.apple.com/a"), b = await phone("https://web.push.apple.com/b"), c = await phone("https://fcm.googleapis.com/fcm/send/c");
  for (const p of [a, b, c]) env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, 0)").run(p.endpoint, p.keys.p256dh, p.keys.auth);
  const sent = pushServices(t, { [b.endpoint]: 410, [c.endpoint]: 404 });
  assert.equal(await pushAll(env, 1, { title: "Horno caliente", body: "Meté la comida.", url: "/?v=cook", ttl: 1800 }), 1);
  assert.equal(sent.length, 3);
  const toA = sent.find((s) => s.url === a.endpoint);
  assert.equal(toA.init.method, "POST");
  assert.equal(toA.init.headers["Content-Encoding"], "aes128gcm");
  assert.equal(toA.init.headers.TTL, "1800");
  assert.match(toA.init.headers.Authorization, /^vapid t=.+, k=.+$/);
  assert.deepEqual(await a.open(toA.init.body), { title: "Horno caliente", body: "Meté la comida.", url: "/?v=cook" });
  assert.deepEqual(env.db.prepare("SELECT endpoint FROM push_subs").all().map((r) => r.endpoint), [a.endpoint]);
});

test("push: without the secret nothing is sent and nothing throws", async (t) => {
  const env = fakeEnv();
  env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created_at) VALUES ('https://web.push.apple.com/a', 'x', 'y', 0)").run();
  const sent = pushServices(t);
  assert.equal(await pushAll(env, 1, { title: "x", body: "y", url: "/" }), 0);
  assert.equal(sent.length, 0);
  env.VAPID_PRIVATE_KEY = "not json";
  assert.equal(await pushAll(env, 1, { title: "x", body: "y", url: "/" }), 0);
});

// ---- routes ----

const NEW_ROUTES = [
  ["/api/cook", "GET"], ["/api/cook", "POST"], ["/api/cook/act", "POST"],
  ["/api/push", "GET"], ["/api/push/sub", "POST"], ["/api/push/sub", "DELETE"], ["/api/push/settings", "POST"], ["/api/push/test", "POST"],
];

test("routes: every new route asks for the code first", async () => {
  const env = fakeEnv({ vapid: await vapidKey() });
  for (const [path, method] of NEW_ROUTES) {
    for (const code of [null, "wrong"]) {
      const res = await handle(req(path, { method, code, body: method === "GET" ? undefined : {} }), env);
      assert.equal(res.status, 401, `${method} ${path} ${code}`);
    }
  }
  assert.equal(env.cook.storage.alarms.length, 0);
});

const addRow = (env, plan = twoSteps()) =>
  env.db.prepare("INSERT INTO history (dish, plan, dish_key) VALUES (?, ?, ?) RETURNING id").get(plan.dish, JSON.stringify(plan), plan.dish.toLowerCase()).id;

test("start: the snapshot carries the plan screen's name and clean reminders", async () => {
  const env = fakeEnv();
  const plan = twoSteps();
  plan.steps[0].reminders.push({ at_min: 99, text: "Fuera del paso" }, { at_min: 10, text: "  Rociar  " });
  const id = env.db.prepare("INSERT INTO history (dish, plan, dish_key) VALUES (?, ?, ?) RETURNING id").get("pollo", JSON.stringify(plan), "pollo").id;
  const r = await (await handle(req("/api/cook", { method: "POST", body: { id } }), env)).json();
  assert.equal(r.cook.dish, "Pollo al horno con papas"); // the assistant's name, as the plan screen shows it
  assert.deepEqual(r.cook.plan.steps[0].reminders, [{ at_min: 10, text: "Rociar" }, { at_min: 25, text: "Dalo vuelta" }]);
  assert.deepEqual(r.cook.plan.steps[1].reminders, []);
  await handle(req("/api/cook/act", { method: "POST", body: { action: "cancel", step: 0 } }), env);
  const own = env.db.prepare("INSERT INTO history (dish, plan, dish_key, recipe_src) VALUES (?, ?, ?, 'mine') RETURNING id").get("Pollo de la abuela", JSON.stringify(twoSteps()), "pollo de la abuela").id;
  const o = await (await handle(req("/api/cook", { method: "POST", body: { id: own } }), env)).json();
  assert.equal(o.cook.dish, "Pollo de la abuela"); // their own recipe keeps their title
});

test("routes: start, both phones' taps, a second dish, cancel", async () => {
  const env = fakeEnv();
  const call = async (path, method = "GET", body) => {
    const res = await handle(req(path, { method, body }), env);
    return { status: res.status, ...(await res.json()) };
  };
  let r = await call("/api/cook");
  assert.equal(r.cook, null);
  assert.equal(typeof r.now, "number");
  const id = addRow(env);
  r = await call("/api/cook", "POST", { id });
  assert.equal(r.status, 200);
  assert.equal(r.cook.state, "preheat");
  assert.equal(r.cook.plan_id, id);
  assert.equal(r.cook.dish, "Pollo al horno con papas");
  assert.equal((await call("/api/cook", "POST", { id })).status, 200); // same plan: the phone opens the clock
  const other = addRow(env, { ...twoSteps(), dish: "Pizza" });
  r = await call("/api/cook", "POST", { id: other });
  assert.equal(r.status, 409);
  assert.equal(r.error, "Ya hay una cocción en marcha.");
  assert.equal(r.cook.dish, "Pollo al horno con papas");
  r = await call("/api/cook/act", "POST", { action: "go", step: 0 });
  assert.equal(r.cook.state, "run");
  r = await call("/api/cook/act", "POST", { action: "go", step: 0 }); // the other phone, too late
  assert.equal(r.cook.state, "run");
  r = await call("/api/cook/act", "POST", { action: "pause", step: 0 });
  assert.equal(r.cook.state, "paused");
  r = await call("/api/cook/act", "POST", { action: "resume", step: 0 });
  assert.equal(r.cook.state, "run");
  r = await call("/api/cook/act", "POST", { action: "cancel", step: 0 });
  assert.equal(r.cook, null);
  assert.equal((await call("/api/cook")).cook, null);
});

test("routes: cook input is checked", async () => {
  const env = fakeEnv();
  const status = async (path, body) => (await handle(req(path, { method: "POST", body }), env)).status;
  assert.equal(await status("/api/cook", {}), 400);
  assert.equal(await status("/api/cook", { id: "1" }), 400);
  assert.equal(await status("/api/cook", { id: 99 }), 404);
  assert.equal(await status("/api/cook", { day: "2026-12-10" }), 404);
  assert.equal(await status("/api/cook", { day: "x" }), 400);
  assert.equal(await status("/api/cook", { id: addRow(env, { ...twoSteps(), steps: [] }) }), 400); // no oven
  assert.equal(await status("/api/cook", "x".repeat(5000)), 413);
  for (const body of [{ action: "boom", step: 0 }, { action: "go" }, { action: "go", step: 9 }, { action: "go", step: "0" }]) {
    assert.equal(await status("/api/cook/act", body), 400, JSON.stringify(body));
  }
  assert.equal((await (await handle(req("/api/cook/act", { method: "POST", body: { action: "go", step: 0 } }), env)).json()).cook, null); // nothing running
});

test("routes: the idea of the day cooks from its snapshot, with its row once saved", async () => {
  const env = fakeEnv();
  const idea = { dish: "Empanadas de atún", plan: { ...twoSteps(), dish: "Empanadas de atún" }, recipe: null, recipe_src: null };
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', ?, 0)").run(JSON.stringify({ idea, slots: [] }));
  const res = await handle(req("/api/cook", { method: "POST", body: { day: "2026-12-10" } }), env);
  const { cook } = await res.json();
  assert.equal(cook.dish, "Empanadas de atún");
  assert.equal(cook.plan_id, null);
  assert.equal(cook.day, "2026-12-10");
  assert.equal((await handle(req("/api/cook", { method: "POST", body: { day: "2026-12-10" } }), env)).status, 200); // same idea
});

test("routes: push key and settings without the secret: no key, no subscribing", async () => {
  const env = fakeEnv();
  const r = await (await handle(req("/api/push"), env)).json();
  assert.deepEqual(r, { key: null, hour: 9 });
  const p = await phone();
  assert.equal((await handle(req("/api/push/sub", { method: "POST", body: p }), env)).status, 503);
});

test("routes: subscription CRUD, input checks, test push to this phone only", async (t) => {
  const jwk = await vapidKey();
  const env = fakeEnv({ vapid: jwk });
  const call = async (path, method, body) => {
    const res = await handle(req(path, { method, body }), env);
    return { status: res.status, ...(await res.json()) };
  };
  assert.equal((await call("/api/push", "GET")).key, publicKey(jwk));
  const a = await phone("https://web.push.apple.com/a"), b = await phone("https://web.push.apple.com/b");
  const sub = (p) => ({ endpoint: p.endpoint, keys: p.keys });
  assert.deepEqual(await call("/api/push/sub", "POST", sub(a)), { status: 200, daily: true, hour: 9 });
  await call("/api/push/sub", "POST", sub(b));
  assert.deepEqual(await call("/api/push/settings", "POST", { endpoint: a.endpoint, daily: false, hour: 20 }), { status: 200, daily: false, hour: 20 });
  assert.deepEqual(await call("/api/push/sub", "POST", sub(a)), { status: 200, daily: false, hour: 20 }); // subscribing again keeps the switch
  assert.equal((await call("/api/push", "GET")).hour, 20);

  const bad = [
    { ...sub(a), endpoint: "http://web.push.apple.com/a" },
    { ...sub(a), endpoint: "https://evil.example.com/a" },
    { ...sub(a), endpoint: "https://web.push.apple.com.evil.com/a" },
    { ...sub(a), endpoint: "https://user@web.push.apple.com/a" },
    { ...sub(a), endpoint: "https://web.push.apple.com/" + "a".repeat(1100) },
    { ...sub(a), endpoint: 5 },
    { endpoint: a.endpoint, keys: { p256dh: a.keys.p256dh.slice(4), auth: a.keys.auth } },
    { endpoint: a.endpoint, keys: { p256dh: a.keys.p256dh, auth: "AAAA" } },
    { endpoint: a.endpoint, keys: { p256dh: "!!", auth: a.keys.auth } },
    { endpoint: a.endpoint },
  ];
  for (const body of bad) assert.equal((await call("/api/push/sub", "POST", body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await handle(req("/api/push/sub", { method: "POST", body: { ...sub(a), pad: "x".repeat(5000) } }), env)).status, 413);
  for (const body of [{ endpoint: a.endpoint, hour: 5 }, { endpoint: a.endpoint, hour: 22 }, { endpoint: a.endpoint, hour: 9.5 }, { endpoint: a.endpoint, daily: "yes" }]) {
    assert.equal((await call("/api/push/settings", "POST", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call("/api/push/settings", "POST", { endpoint: "https://web.push.apple.com/zzz", daily: true })).status, 404);

  const sent = pushServices(t);
  assert.deepEqual(await call("/api/push/test", "POST", { endpoint: b.endpoint }), { status: 200, ok: true });
  assert.deepEqual(sent.map((s) => s.url), [b.endpoint]);
  assert.deepEqual(await b.open(sent[0].init.body), { title: "Hornero", body: "Así suenan los avisos.", url: "/" });

  assert.deepEqual(await call("/api/push/sub", "DELETE", { endpoint: b.endpoint }), { status: 200, ok: true });
  assert.equal((await call("/api/push/test", "POST", { endpoint: b.endpoint })).status, 404);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM push_subs").get().n, 1);
});

test("routes: a test push the service refuses says so, and a gone phone is forgotten", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const a = await phone();
  await handle(req("/api/push/sub", { method: "POST", body: { endpoint: a.endpoint, keys: a.keys } }), env);
  pushServices(t, { [a.endpoint]: 410 });
  const res = await handle(req("/api/push/test", { method: "POST", body: { endpoint: a.endpoint } }), env);
  assert.equal(res.status, 502);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM push_subs").get().n, 0);
});

// ---- idea of the day push ----

test("daily push: at the house's hour, once, to the phones with it on", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const on = await phone("https://web.push.apple.com/on"), off = await phone("https://web.push.apple.com/off");
  env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, daily, created_at) VALUES (?, ?, ?, 1, 0), (?, ?, ?, 0, 0)").run(on.endpoint, on.keys.p256dh, on.keys.auth, off.endpoint, off.keys.p256dh, off.keys.auth);
  const idea = { dish: "Empanadas de atún", plan: twoSteps(), recipe: null, recipe_src: null };
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', ?, 0)").run(JSON.stringify({ idea, slots: [] }));
  const sent = pushServices(t);
  await dailyPush(Date.UTC(2026, 11, 10, 11, 0), env); // 8:00 ART: not the hour
  assert.equal(sent.length, 0);
  await dailyPush(Date.UTC(2026, 11, 10, 12, 0), env); // 9:00 ART, the default
  await dailyPush(Date.UTC(2026, 11, 10, 12, 0) + 30_000, env); // a second run in the same hour
  assert.deepEqual(sent.map((s) => s.url), [on.endpoint]);
  assert.deepEqual(await on.open(sent[0].init.body), { title: "Hoy: empanadas de atún", body: "Tocá para ver la receta y cómo hacerla.", url: "/?v=today" });

  // another hour for the house; a day with no idea sends nothing
  env.db.prepare("INSERT INTO house_settings (house_id, name, value) VALUES (1, 'daily_hour', '21')").run();
  await dailyPush(Date.UTC(2026, 11, 12, 0, 0), env); // 21:00 ART on the 11th: no idea that day
  assert.equal(sent.length, 1);
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-11', ?, 0)").run(JSON.stringify({ idea: { ...idea, dish: "Pizza" }, slots: [] }));
  await dailyPush(Date.UTC(2026, 11, 12, 0, 0), env);
  assert.equal(sent.length, 2);
  assert.equal((await on.open(sent[1].init.body)).title, "Hoy: pizza");
});

test("daily push: without the secret it does nothing, not even mark the day", async (t) => {
  const env = fakeEnv();
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', '{\"idea\":{\"dish\":\"x\"}}', 0)").run();
  const sent = pushServices(t);
  await dailyPush(Date.UTC(2026, 11, 10, 12, 0), env);
  assert.equal(sent.length, 0);
  assert.equal(env.db.prepare("SELECT pushed_at FROM house_daily").get().pushed_at, null);
});

// ---- QA: edges ----

test("cook edge: pause and resume are no-ops where the spec says so (waiting, done, not paused)", () => {
  const w = begin({ ...snap(), plan: { ...twoSteps(), steps: [{ ...twoSteps().steps[0], preheat_min: 0 }] } }, 0);
  assert.deepEqual(apply(w, "pause", 0, MIN), w); // wait_food: no Pausar
  assert.deepEqual(apply(w, "resume", 0, MIN), w);
  let c = apply(begin(snap(), 0), "go", 0, 0);
  c = advance(apply(advance(c, 50 * MIN).cook, "go", 1, 50 * MIN), 58 * MIN).cook; // last step ended
  assert.equal(c.state, "done");
  assert.deepEqual(apply(c, "pause", 1, 59 * MIN), c);
  assert.deepEqual(apply(c, "go", 1, 59 * MIN), c);
  assert.equal(nextAlarm(c), 103 * MIN); // only the "¿Cómo salió?" left
});

test("cook edge: a pending confirmation nudges once; a tap after the nudge starts the clock and no second nudge comes", () => {
  let c = advance(begin(snap(), 0), 10 * MIN).cook; // wait_food since 10
  assert.deepEqual(advance(c, 13 * MIN - 1).pushes, []); // not yet
  const r = advance(c, 13 * MIN);
  assert.deepEqual(r.pushes.map((p) => p.title), ["¿Ya está en el horno?"]);
  assert.equal(nextAlarm(r.cook), null);
  assert.deepEqual(advance(r.cook, 60 * MIN).pushes, []); // once
  c = apply(r.cook, "go", 0, 20 * MIN);
  assert.equal(c.state, "run");
  assert.equal(c.nudged, false); // the next confirmation (step 2) gets its own single nudge
  assert.deepEqual(advance(c, 20 * MIN + 1).pushes, []);
});

test("cook edge: going early during preheat cancels the preheat push; pausing in preheat sends nothing while paused", () => {
  const run = apply(begin(snap(), 0), "go", 0, 4 * MIN);
  assert.deepEqual(advance(run, 14 * MIN).pushes, []); // original preheat end: no "Horno caliente"
  const p = apply(begin(snap(), 0), "pause", 0, 4 * MIN);
  assert.equal(p.left_ms, 6 * MIN);
  assert.deepEqual(advance(p, 500 * MIN).pushes, []);
  const back = apply(p, "resume", 0, 100 * MIN);
  assert.equal(back.ends_at, 106 * MIN);
  assert.deepEqual(advance(back, 105 * MIN).pushes, []);
  assert.deepEqual(advance(back, 106 * MIN).pushes.map((x) => x.title), ["Horno caliente"]);
});

test("cook edge: pause then resume shifts every remaining reminder by the pause length, each fires once", () => {
  const plan = twoSteps();
  plan.steps[0].reminders = [{ at_min: 10, text: "Uno" }, { at_min: 25, text: "Dos" }, { at_min: 40, text: "Tres" }];
  let c = apply(begin(snap(plan), 0), "go", 0, 0);
  c = advance(c, 12 * MIN).cook; // "Uno" sent
  c = apply(c, "pause", 0, 12 * MIN);
  c = apply(c, "resume", 0, 62 * MIN); // 50 min paused
  assert.equal(nextAlarm(c), 75 * MIN); // Dos: 25 + 50
  const titles = [];
  for (const t of [74 * MIN, 75 * MIN, 75 * MIN, 89 * MIN, 90 * MIN, 90 * MIN, 99 * MIN, 100 * MIN]) {
    const r = advance(c, t);
    c = r.cook;
    titles.push(...r.pushes.map((p) => p.title));
  }
  assert.deepEqual(titles, ["Dos", "Tres", "Cambiá el horno a P07"]); // 100 = 50 + the 50 paused
});

test("cook edge: a very late alarm sends each due push once, in order, and never a stale reminder of a finished step", () => {
  const plan = twoSteps();
  plan.steps[0].reminders = [{ at_min: 10, text: "Uno" }, { at_min: 25, text: "Dos" }];
  const c = apply(begin(snap(plan), 0), "go", 0, 0);
  const r = advance(c, 45 * MIN); // both reminders overdue, step not over
  assert.deepEqual(r.pushes.map((p) => p.title), ["Uno", "Dos"]);
  assert.deepEqual(advance(r.cook, 45 * MIN).pushes, []);
  const day = advance(c, 24 * 60 * MIN); // a day late: one change push and one nudge, no reminders, no second nudge
  assert.deepEqual(day.pushes.map((p) => p.title), ["Cambiá el horno a P07", "¿Ya cambiaste a P07?"]);
  assert.equal(day.cook.state, "wait_change");
});

test("cook edge: one step with no preheat and no reminders: wait, run, done", () => {
  const plan = { ...twoSteps(), steps: [{ ...twoSteps().steps[0], preheat_min: 0, reminders: [] }] };
  let c = begin(snap(plan), 0);
  assert.equal(c.state, "wait_food");
  c = apply(c, "go", 0, MIN);
  assert.equal(nextAlarm(c), 51 * MIN);
  const r = advance(c, 51 * MIN);
  assert.equal(r.cook.state, "done");
  assert.deepEqual(r.pushes.map((p) => p.title), ["Listo: pollo al horno con papas"]);
  assert.equal(nextAlarm(r.cook), 96 * MIN); // the "¿Cómo salió?"
});

test("cook object edge: pause clears the alarm, a stale alarm while paused sends nothing, resume sets the shifted one", async () => {
  const o = fakeEnv().cook;
  const t0 = o.clock.now;
  await o.start(snap());
  await o.act("go", 0); // early go during preheat: run, flip at 25
  assert.equal(o.storage.alarm, t0 + 25 * MIN);
  o.clock.now = t0 + 5 * MIN;
  await o.act("pause", 0);
  assert.equal(o.storage.alarm, null);
  o.clock.now = t0 + 60 * MIN;
  await o.alarm(); // a stale alarm that was already in flight
  assert.equal(o.sent.length, 0);
  await o.act("resume", 0);
  assert.equal(o.storage.alarm, t0 + 60 * MIN + 20 * MIN); // flip had 20 min to go
  await o.ring();
  assert.deepEqual(o.sent.map((p) => p.title), ["Dalo vuelta"]);
});

test("cook object edge: cancel mid-run clears the alarm; a stale alarm after it does nothing; a new cooking can start", async () => {
  const o = fakeEnv().cook;
  await o.start(snap());
  await o.act("go", 0);
  assert.ok(o.storage.alarm);
  assert.equal(await o.act("cancel", 0), null);
  assert.equal(o.storage.alarm, null);
  o.clock.now += 999 * MIN;
  await o.alarm();
  assert.equal(o.sent.length, 0);
  assert.equal((await o.start({ ...snap(), dish: "Pizza", plan_id: 9 })).busy, false);
});

test("cook object edge: a tap arriving after the step ended acts on the new state, not the old one", async () => {
  const o = fakeEnv().cook;
  await o.start(snap());
  await o.act("go", 0);
  o.clock.now += 51 * MIN; // alarm slept through the end of step 1
  const c = await o.act("pause", 0); // pause meant for step 0: stale, must not freeze the change state
  assert.equal(c.state, "wait_change");
  assert.deepEqual(o.sent.map((p) => p.title), ["Cambiá el horno a P07"]); // the flip is stale news, skipped
  assert.equal((await o.act("go", 1)).state, "run");
});

test("daily push: across 48 hourly crons it goes out once per day, never at 05:30 ART, and at the new hour when changed", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const p = await phone();
  env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, daily, created_at) VALUES (?, ?, ?, 1, 0)").run(p.endpoint, p.keys.p256dh, p.keys.auth);
  const idea = (dish) => JSON.stringify({ idea: { dish, plan: twoSteps(), recipe: null, recipe_src: null }, slots: [] });
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', ?, 0), (1, '2026-12-11', ?, 0)").run(idea("Uno"), idea("Dos"));
  const sent = pushServices(t);
  const start = Date.UTC(2026, 11, 10, 3, 0); // 00:00 ART on the 10th
  for (let h = 0; h < 48; h++) {
    await dailyPush(start + h * 3600e3, env);
    await dailyPush(start + h * 3600e3 + 59_000, env); // a retry in the same hour
  }
  assert.equal(sent.length, 2); // 9:00 ART each day
  assert.deepEqual([(await p.open(sent[0].init.body)).title, (await p.open(sent[1].init.body)).title], ["Hoy: uno", "Hoy: dos"]);
  // 05:30 ART is the previous night's job window, not an hour of the house: even set to 6:00 it must wait for 06:00
  env.db.prepare("INSERT OR REPLACE INTO house_settings (house_id, name, value) VALUES (1, 'daily_hour', '6')").run();
  env.db.prepare("UPDATE house_daily SET pushed_at = NULL").run();
  await dailyPush(Date.UTC(2026, 11, 10, 8, 30), env); // 05:30 ART
  assert.equal(sent.length, 2);
  await dailyPush(Date.UTC(2026, 11, 10, 9, 0), env); // 06:00 ART
  assert.equal(sent.length, 3);
});

test("routes edge: subscription bodies that are not objects, are bad JSON or oversize get 400/413, nothing stored", async () => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const post = async (body) => (await handle(req("/api/push/sub", { method: "POST", body }), env)).status;
  for (const body of ["not json", "null", "[]", "5", "{}"]) assert.equal(await post(body), 400, body);
  assert.equal(await post("x".repeat(100_000)), 413);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM push_subs").get().n, 0);
});

// ---- review fixes ----

test("push: a failed request or a busy service (0, 429, 5xx) gets one retry; a refusal (4xx) does not", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const ps = await Promise.all(["a", "b", "c", "d"].map((k) => phone(`https://web.push.apple.com/${k}`)));
  for (const p of ps) env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, 0)").run(p.endpoint, p.keys.p256dh, p.keys.auth);
  const answers = { [ps[0].endpoint]: [503, 201], [ps[1].endpoint]: [429, 503], [ps[2].endpoint]: ["throw", 201], [ps[3].endpoint]: [403] };
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push(url);
    assert.equal(init.redirect, "manual");
    const a = answers[url].shift();
    if (a === "throw") throw new TypeError("network");
    return new Response(null, { status: a });
  });
  assert.equal(await pushAll(env, 1, { title: "x", body: "y", url: "/" }, { retryMs: 0 }), 2); // a and c on the retry
  assert.equal(sent.length, 7); // each twice, d once
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM push_subs").get().n, 4); // none forgotten
});

test("push: a message too large for one record is refused, not truncated", async () => {
  const p = await phone();
  await assert.rejects(encrypt("x".repeat(4080), p.keys.p256dh, p.keys.auth), /too large/);
  assert.ok(await encrypt("x".repeat(4079), p.keys.p256dh, p.keys.auth));
});

test("routes: at most 10 phones; a new one replaces the one not seen the longest, a known one just refreshes", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  for (let i = 0; i < 10; i++) env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created_at) VALUES (?, 'x', 'y', ?)").run(`https://web.push.apple.com/${i}`, 100 + i);
  const fresh = await phone("https://web.push.apple.com/new"), known = await phone("https://web.push.apple.com/0");
  const post = (p) => handle(req("/api/push/sub", { method: "POST", body: { endpoint: p.endpoint, keys: p.keys } }), env);
  const ends = () => env.db.prepare("SELECT endpoint FROM push_subs ORDER BY endpoint").all().map((r) => r.endpoint.split("/").pop());
  assert.equal((await post(known)).status, 200); // 0 is seen again: now the newest, nothing removed
  assert.equal(env.db.prepare("SELECT p256dh FROM push_subs WHERE endpoint = ?").get(known.endpoint).p256dh, known.keys.p256dh);
  assert.deepEqual(ends(), ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  assert.equal((await post(fresh)).status, 200); // takes 1's place, the one not seen the longest
  assert.deepEqual(ends(), ["0", "2", "3", "4", "5", "6", "7", "8", "9", "new"]);
  assert.equal((await post(fresh)).status, 200); // again: nothing else goes
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM push_subs").get().n, 10);
});

test("routes: the test push has its own rate limit key", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const keys = [];
  env.MODEL_LIMIT = { limit: async ({ key }) => (keys.push(key), { success: false }) };
  const sent = pushServices(t);
  const res = await handle(req("/api/push/test", { method: "POST", body: { endpoint: "https://web.push.apple.com/a" } }), env);
  assert.equal(res.status, 429);
  assert.deepEqual(keys, ["push:1"]);
  assert.equal(sent.length, 0);
});

test("daily push: a day made late, or an hour missed, still gets its push that day, never after 21:00", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  const p = await phone();
  env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, daily, created_at) VALUES (?, ?, ?, 1, 0)").run(p.endpoint, p.keys.p256dh, p.keys.auth);
  const idea = (dish) => JSON.stringify({ idea: { dish, plan: twoSteps(), recipe: null, recipe_src: null }, slots: [] });
  const sent = pushServices(t);
  await dailyPush(Date.UTC(2026, 11, 10, 12, 0), env); // 9:00 ART: no idea yet
  assert.equal(sent.length, 0);
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', ?, 0)").run(idea("Tarta"));
  await dailyPush(Date.UTC(2026, 11, 10, 14, 0), env); // 11:00 ART: made late by a phone
  await dailyPush(Date.UTC(2026, 11, 10, 15, 0), env);
  assert.equal(sent.length, 1);
  assert.equal((await p.open(sent[0].init.body)).title, "Hoy: tarta");
  // the 11th's idea, every hour from 9:00 missed: 21:00 still sends, 22:00 and 23:00 never do
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-11', ?, 0)").run(idea("Pizza"));
  await dailyPush(Date.UTC(2026, 11, 12, 1, 0), env); // 22:00 ART
  await dailyPush(Date.UTC(2026, 11, 12, 2, 0), env); // 23:00 ART
  assert.equal(sent.length, 1);
  await dailyPush(Date.UTC(2026, 11, 12, 0, 0), env); // 21:00 ART
  assert.equal(sent.length, 2);
});

test("daily push: a day that can't be read is not marked pushed", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  env.db.prepare("INSERT INTO house_daily (house_id, day, data, claimed_at) VALUES (1, '2026-12-10', 'not json', 0)").run();
  env.db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created_at) VALUES ('https://web.push.apple.com/a', 'x', 'y', 0)").run(); // a house with no phone is skipped
  pushServices(t);
  await assert.rejects(dailyPush(Date.UTC(2026, 11, 10, 12, 0), env));
  assert.equal(env.db.prepare("SELECT pushed_at FROM house_daily").get().pushed_at, null);
});

test("scheduled: the 08:00 UTC event makes the day whichever cron it carries; other hours only push", async (t) => {
  const env = fakeEnv({ vapid: await vapidKey() });
  let calls = 0;
  const makeClient = () => (calls++, { beta: { messages: { create: async () => { throw new Error("down"); } } } });
  pushServices(t);
  t.mock.method(console, "error", () => {});
  await scheduled(Date.UTC(2026, 11, 10, 12, 0), env, makeClient); // 9:00 ART: push hour, no day to make
  assert.equal(calls, 0);
  await scheduled(Date.UTC(2026, 11, 10, 8, 0), env, makeClient).catch(() => {}); // the model is down: a failed run
  assert.equal(calls, 1);
  await scheduled(Date.UTC(2026, 11, 10, 8, 0), env, makeClient).catch(() => {}); // the second 08:00 event: cooldown, no second call
  assert.equal(calls, 1);
});

test("cook object: a tap for an older cooking changes nothing; cancel sends no owed push", async () => {
  const o = fakeEnv().cook;
  const { cook: c } = await o.start(snap());
  assert.equal((await o.act("cancel", 0, c.started_at - 1)).state, "preheat"); // a stale "Cerrar" from the last cooking
  assert.ok(await o.ctx.storage.get("cook"));
  o.clock.now += 11 * MIN; // the preheat ended; its push is owed
  assert.equal(await o.act("cancel", 0, c.started_at), null);
  assert.equal(o.sent.length, 0);
});

test("routes: started_at, when sent, must be a positive integer", async () => {
  const env = fakeEnv();
  for (const started_at of ["1", 1.5, 0, -3, null]) {
    assert.equal((await handle(req("/api/cook/act", { method: "POST", body: { action: "go", step: 0, started_at } }), env)).status, 400, String(started_at));
  }
});

test("start: a note that adjusts the row's plan mid-cook leaves the running cook as it started", async () => {
  const env = fakeEnv();
  const id = env.db.prepare("INSERT INTO history (dish, plan, dish_key) VALUES (?, ?, ?) RETURNING id").get("pollo", JSON.stringify(twoSteps()), "pollo").id;
  const started = (await (await handle(req("/api/cook", { method: "POST", body: { id } }), env)).json()).cook;
  const adjusted = twoSteps();
  adjusted.steps[0].minutes = 40;
  adjusted.steps[0].note = "Por tu nota: 10 min menos.";
  const make = () => ({ beta: { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(adjusted) }] }) } } });
  const kept = [];
  assert.equal((await handle(req(`/api/history/${id}`, { method: "POST", body: { note: "Se pasó, 10 min menos" } }), env, make, { waitUntil: (p) => kept.push(p) })).status, 200);
  await Promise.all(kept);
  assert.equal(JSON.parse(env.db.prepare("SELECT plan FROM history WHERE id = ?").get(id).plan).steps[0].minutes, 40); // the row's plan did change
  const now = (await (await handle(req("/api/cook"), env)).json()).cook;
  assert.deepEqual(now.plan, started.plan); // the cook keeps its own copy (src/cook.js never reads history)
  assert.equal(now.plan.steps[0].minutes, 50);
});

// ---- ready by (to eat at a set time) ----

const T0 = Date.parse("2026-12-10T21:00:00Z"); // 18:00 in Argentina
const without = (c, ...keys) => Object.fromEntries(Object.entries(c).filter(([k]) => !keys.includes(k)));

test("ready by: hhmm is Argentina's 24 h clock", () => {
  assert.equal(hhmm(T0), "18:00");
  assert.equal(hhmm(Date.parse("2026-12-11T03:05:00Z")), "00:05");
});

test("ready by: scheduled until the start, one push, then the cooking as begin would have made it then", () => {
  const ready = T0 + 3 * 60 * MIN; // 21:00 ART
  const start = ready - (10 + 50 + 8) * MIN; // step 1's preheat plus both steps
  let c = begin({ ...snap(), ready_by: ready }, T0);
  assert.equal(c.state, "scheduled");
  assert.equal(c.ends_at, start);
  assert.equal(c.ready_by, ready);
  assert.equal(nextAlarm(c), start);
  assert.deepEqual(advance(c, start - 1).pushes, []);
  const r = advance(c, start);
  c = r.cook;
  assert.deepEqual(r.pushes, [{ title: "Prendé el horno", body: "Pollo al horno con papas: P01, 200 °C, nivel B. Para comer a las 21:00.", url: "/?v=cook" }]);
  assert.equal(c.started_at, T0); // the cooking the phones tap on stays the same one
  assert.deepEqual(without(c, "ready_by", "started_at"), without(begin(snap(), start), "started_at"));
  assert.equal(nextAlarm(c), start + 10 * MIN);
  assert.deepEqual(advance(c, start).pushes, []); // once
  assert.equal(advance(c, start + 10 * MIN).pushes[0].title, "Horno caliente"); // then as today
});

test("ready by: a start already due starts now, exactly as without it", () => {
  assert.deepEqual(begin({ ...snap(), ready_by: T0 + 68 * MIN }, T0), begin(snap(), T0));
  assert.deepEqual(begin({ ...snap(), ready_by: T0 + 30 * MIN }, T0), begin(snap(), T0));
  assert.equal(begin({ ...snap(), ready_by: T0 + 68 * MIN + 1 }, T0).state, "scheduled");
});

test("ready by: a plan with no preheat says to put the food in and waits for it", () => {
  const plan = twoSteps();
  plan.steps[0].preheat_min = 0;
  const ready = T0 + 2 * 60 * MIN;
  const c = begin({ ...snap(plan), ready_by: ready }, T0);
  const start = ready - 58 * MIN;
  assert.equal(c.ends_at, start);
  const r = advance(c, start + MIN);
  assert.deepEqual(r.pushes.map((p) => p.title), ["Prendé el horno y meté la comida"]);
  assert.equal(r.cook.state, "wait_food");
  assert.equal(r.cook.since, start); // anchored at the start, not at the late alarm
  assert.equal(nextAlarm(r.cook), start + NUDGE_MS);
});

test("ready by: go while scheduled starts the oven now (not the clock); pause does nothing; cancel ends it", () => {
  const c = begin({ ...snap(), ready_by: T0 + 5 * 60 * MIN }, T0);
  const go = apply(c, "go", 0, T0 + MIN);
  assert.equal(go.state, "preheat");
  assert.equal(go.ends_at, T0 + 11 * MIN);
  assert.equal(go.started_at, T0);
  const plan = twoSteps();
  plan.steps[0].preheat_min = 0;
  const w = apply(begin({ ...snap(plan), ready_by: T0 + 5 * 60 * MIN }, T0), "go", 0, T0 + MIN);
  assert.equal(w.state, "wait_food");
  assert.equal(w.since, T0 + MIN);
  assert.equal(apply(c, "pause", 0, T0 + MIN), c);
  assert.equal(apply(c, "go", 1, T0 + MIN), c); // a tap for another step
  assert.equal(apply(c, "cancel", 0, T0 + MIN), null);
});

test("ready by object: the alarm at the start pushes once; a tap before that alarm still reaches the cooking", async () => {
  const env = fakeEnv();
  const cook = env.cook;
  const ready = T0 + 3 * 60 * MIN, start = ready - 68 * MIN;
  const { cook: c } = await cook.start({ ...snap(), ready_by: ready });
  assert.equal(c.state, "scheduled");
  assert.equal(cook.storage.alarm, start);
  await cook.ring();
  assert.deepEqual(cook.sent.map((p) => p.title), ["Prendé el horno"]);
  assert.equal((await cook.storage.get("cook")).state, "preheat");
  await cook.alarm(); // a retried alarm sends nothing again
  assert.equal(cook.sent.length, 1);
  await cook.act("cancel", 0, c.started_at);

  const { cook: d } = await cook.start({ ...snap(), ready_by: cook.clock.now + 3 * 60 * MIN });
  cook.clock.now = d.ends_at + MIN; // due, alarm not rung yet
  const late = await cook.act("go", 0, d.started_at, "scheduled"); // "Empezar ya" sent from the scheduled screen
  assert.equal(late.state, "preheat"); // the oven first, never straight to the clock
  assert.equal((await cook.act("go", 0, d.started_at)).state, "run"); // "Ya está en el horno" from the preheat screen
  assert.deepEqual(cook.sent.slice(1).map((p) => p.title), ["Prendé el horno"]); // owed push still goes out
});

test("ready by routes: checked at the door, scheduled is the house's one cooking, go and cancel from either phone", async () => {
  const env = fakeEnv();
  env.cook.clock.now = Date.now();
  const call = async (body, path = "/api/cook") => {
    const res = await handle(req(path, { method: "POST", body }), env);
    return { status: res.status, ...(await res.json()) };
  };
  const id = addRow(env);
  for (const ready_by of ["x", 1.5, null, Date.now() - MIN, Date.now() + 25 * 60 * MIN]) {
    assert.equal((await call({ id, ready_by })).status, 400, String(ready_by));
  }
  assert.equal((await call({ id, ready_by: Date.now() - MIN })).error, "Esa hora ya pasó.");
  assert.equal((await call({ id })).cook.state, "preheat"); // absent: as today
  await call({ action: "cancel", step: 0 }, "/api/cook/act");
  let r = await call({ id, ready_by: Date.now() + 5 * 60 * MIN });
  assert.equal(r.status, 200);
  assert.equal(r.cook.state, "scheduled");
  assert.equal((await call({ id })).status, 200); // same plan: opens the clock
  assert.equal((await call({ id: addRow(env, { ...twoSteps(), dish: "Pizza" }) })).status, 409);
  assert.equal((await call({ action: "go", step: 0, state: "run" }, "/api/cook/act")).status, 400);
  const tap = { action: "go", step: 0, started_at: r.cook.started_at, state: "scheduled" };
  r = await call(tap, "/api/cook/act");
  assert.equal(r.cook.state, "preheat");
  r = await call(tap, "/api/cook/act"); // the other phone's "Empezar ya", too late
  assert.equal(r.cook.state, "preheat");
  r = await call({ action: "cancel", step: 0 }, "/api/cook/act");
  assert.equal(r.cook, null);
});

test("ready by: an alarm hours late still leaves one 'Prendé el horno', times anchored at the start; pause/resume after it works", () => {
  const c = begin({ ...snap(), ready_by: T0 + 5 * 60 * MIN }, T0);
  const start = c.ends_at;
  const r = advance(c, start + 3 * 60 * MIN);
  assert.equal(r.pushes.filter((p) => p.title === "Prendé el horno").length, 1);
  assert.equal(r.cook.state, "wait_food");
  assert.equal(r.cook.since, start + 10 * MIN);
  const p = apply(advance(c, start + 2 * MIN).cook, "pause", 0, start + 2 * MIN); // paused from preheat, left 8 min
  assert.equal(p.state, "paused");
  assert.equal(p.left_ms, 8 * MIN);
  assert.equal(apply(p, "resume", 0, start + 20 * MIN).ends_at, start + 28 * MIN);
});

test("ready by: exactly now+24h is accepted by the route, one ms past is not", async () => {
  const env = fakeEnv();
  const id = addRow(env);
  const real = Date.now;
  Date.now = () => T0;
  try {
    const post = async (ready_by) => (await handle(req("/api/cook", { method: "POST", body: { id, ready_by } }), env)).status;
    assert.equal(await post(T0 + 24 * 3_600_000 + 1), 400);
    env.cook.clock.now = T0;
    assert.equal(await post(T0 + 24 * 3_600_000), 200);
  } finally {
    Date.now = real;
  }
});

test("ready by: a phone's 21:00 that lands 200 ms early still says 21:00 (push, route, 409 word)", async () => {
  const ready = T0 + 3 * 60 * MIN - 200; // 21:00 ART minus the phone's latency skew
  const c = begin({ ...snap(), ready_by: ready }, T0);
  assert.match(advance(c, c.ends_at).pushes[0].body, /Para comer a las 21:00\.$/);
  const env = fakeEnv();
  env.cook.clock.now = Date.now();
  const call = async (body) => {
    const res = await handle(req("/api/cook", { method: "POST", body }), env);
    return { status: res.status, ...(await res.json()) };
  };
  const at = Math.ceil(Date.now() / MIN) * MIN + 120 * MIN; // a whole minute two hours ahead
  const r = await call({ id: addRow(env), ready_by: at - 200 });
  assert.equal(r.cook.ready_by, at);
  const other = await call({ id: addRow(env, { ...twoSteps(), dish: "Pizza" }) });
  assert.equal(other.status, 409);
  assert.equal(other.error, "Ya hay una cocción programada.");
});

// ---- "¿Cómo salió?" ----

// One step, no preheat, no reminders, running from 0: done at 50 min.
const oneRun = (plan_id = 7) => {
  const plan = { ...twoSteps(), steps: [{ ...twoSteps().steps[0], preheat_min: 0, reminders: [] }] };
  return apply(begin({ ...snap(plan), plan_id }, 0), "go", 0, 0);
};
const ASK = ["¿Cómo salió pollo al horno con papas?", "Anotalo y la próxima sale mejor.", "/?v=cook"];

test("ask: a saved plan gets one '¿Cómo salió?' 45 min after it finished, then no alarm", () => {
  assert.equal(ASK_MS, 45 * MIN);
  const d = advance(oneRun(), 50 * MIN).cook;
  assert.equal(d.state, "done");
  assert.equal(d.done_at, 50 * MIN);
  assert.equal(nextAlarm(d), 95 * MIN);
  assert.deepEqual(advance(d, 95 * MIN - 1).pushes, []);
  const r = advance(d, 95 * MIN);
  assert.deepEqual(r.pushes.map((p) => [p.title, p.body, p.url]), [ASK]);
  assert.equal(r.cook.state, "done");
  assert.equal(nextAlarm(r.cook), null);
  assert.deepEqual(advance(r.cook, 500 * MIN).pushes, []); // once
});

test("ask: no plan_id (unsaved idea of the day) never asks", () => {
  const d = advance(oneRun(null), 50 * MIN).cook;
  assert.equal(d.state, "done");
  assert.equal(nextAlarm(d), null);
  assert.deepEqual(advance(d, 24 * 60 * MIN).pushes, []);
});

test("ask: a very late alarm sends 'Listo' then the ask, once; done_at is the step's end, not the late now", () => {
  const r = advance(oneRun(), 3 * 60 * MIN);
  assert.deepEqual(r.pushes.map((p) => p.title), ["Listo: pollo al horno con papas", ASK[0]]);
  assert.equal(r.cook.done_at, 50 * MIN);
  assert.deepEqual(advance(r.cook, 4 * 60 * MIN).pushes, []);
  // late only for "Listo": the ask waits its 45 min from the step's end
  const l = advance(oneRun(), 60 * MIN);
  assert.deepEqual(l.pushes.map((p) => p.title), ["Listo: pollo al horno con papas"]);
  assert.equal(nextAlarm(l.cook), 95 * MIN);
});

test("ask: a done cooking from before done_at existed sets no alarm and asks nothing", () => {
  const old = { ...advance(oneRun(), 50 * MIN).cook, done_at: undefined };
  assert.equal(nextAlarm(old), null);
  assert.deepEqual(advance(old, 500 * MIN).pushes, []);
});

test("ask: scheduled, preheat, both steps, done, then the ask", () => {
  const ready = T0 + 3 * 60 * MIN;
  const start = ready - 68 * MIN;
  let c = begin({ ...snap(), ready_by: ready }, T0);
  c = advance(c, start + 10 * MIN).cook; // started, preheated
  c = apply(c, "go", 0, start + 10 * MIN);
  c = apply(advance(c, start + 60 * MIN).cook, "go", 1, start + 60 * MIN);
  const d = advance(c, start + 68 * MIN); // = ready
  assert.deepEqual(d.pushes.map((p) => p.title), ["Listo: pollo al horno con papas"]);
  assert.equal(d.cook.done_at, ready);
  assert.equal(nextAlarm(d.cook), ready + ASK_MS);
  assert.deepEqual(advance(d.cook, ready + ASK_MS).pushes.map((p) => p.title), [ASK[0]]);
});

test("ask object: rings once, a retried alarm repeats nothing; closed before it, nothing is sent", async () => {
  const o = fakeEnv().cook;
  const t0 = o.clock.now;
  await o.start(snap());
  await o.act("go", 0); // run at once, done at t0 + 50 + 8
  await o.ring(); // flip
  await o.ring(); // step 1 ends
  await o.act("go", 1);
  await o.ring(); // done
  assert.equal(o.storage.alarm, t0 + 58 * MIN + ASK_MS);
  await o.ring(); // the ask
  assert.deepEqual(o.sent.slice(-2).map((p) => p.title), ["Listo: pollo al horno con papas", ASK[0]]);
  assert.equal(o.storage.alarm, null);
  const n = o.sent.length;
  await o.alarm(); // retried
  o.clock.now += 60 * MIN;
  await o.alarm();
  assert.equal(o.sent.length, n);
  assert.equal((await o.view()).asked, true);

  const p = fakeEnv().cook;
  await p.start(snap());
  await p.act("go", 0);
  await p.ring();
  await p.ring();
  await p.act("go", 1);
  await p.ring(); // done
  const m = p.sent.length;
  p.clock.now += 10 * MIN;
  assert.equal(await p.act("cancel", 1), null); // "Anotar cómo salió" or "Cerrar"
  assert.equal(p.storage.alarm, null);
  p.clock.now += 60 * MIN;
  await p.alarm(); // a stray alarm finds no cooking
  assert.equal(p.sent.length, m);
});

test("ask object: a tap after done+45 min sends the owed ask once, the alarm then nothing; view() never marks it", async () => {
  const o = fakeEnv().cook;
  await o.start(snap());
  await o.act("go", 0);
  await o.ring();
  await o.ring();
  await o.act("go", 1);
  await o.ring(); // done
  const n = o.sent.length;
  o.clock.now += ASK_MS + MIN;
  await o.view();
  assert.equal(o.sent.length, n); // read-only: nothing sent, nothing stored
  assert.equal((await o.ctx.storage.get("cook")).asked, undefined);
  await o.act("pause", 1); // a stray tap on the done step
  assert.deepEqual(o.sent.slice(n).map((p) => p.title), [ASK[0]]);
  assert.equal(o.storage.alarm, null);
  await o.alarm();
  await o.act("go", 1);
  assert.equal(o.sent.length, n + 1);
});

test("ask: pause during the last step, done_at is the real end", () => {
  let c = apply(advance(apply(begin(snap(), 0), "go", 0, 0), 0).cook, "go", 0, 0); // step 1 running from 0
  c = advance(c, 50 * MIN).cook;
  c = apply(c, "go", 1, 60 * MIN); // step 2 runs 8 min from 60
  c = apply(advance(c, 62 * MIN).cook, "pause", 1, 62 * MIN);
  c = apply(c, "resume", 1, 100 * MIN); // 6 min left, ends at 106
  const d = advance(c, 106 * MIN);
  assert.equal(d.cook.state, "done");
  assert.equal(d.cook.done_at, 106 * MIN);
  assert.equal(nextAlarm(d.cook), 106 * MIN + ASK_MS);
  assert.deepEqual(advance(d.cook, 106 * MIN + ASK_MS - 1).pushes, []);
});

// A row's cooking, started from the route and run to done with both steps confirmed.
async function doneCook(env, id) {
  await handle(req("/api/cook", { method: "POST", body: { id } }), env);
  const o = env.cook;
  await o.act("go", 0);
  await o.ring();
  await o.ring();
  await o.act("go", 1);
  await o.ring();
  assert.equal((await o.view()).state, "done");
  return o;
}

test("ask: a note saved for the finished row closes the cooking: no ask, on either phone; a cleared note or another row's leaves it", async () => {
  const env = fakeEnv();
  const id = addRow(env), other = addRow(env, { ...twoSteps(), dish: "Pizza" });
  const o = await doneCook(env, id);
  const note = (rid, text) => handle(req(`/api/history/${rid}`, { method: "POST", body: { note: text } }), env);
  assert.equal((await note(other, "Rica")).status, 200);
  assert.equal((await note(id, "")).status, 200);
  assert.equal((await o.view()).state, "done");
  const n = o.sent.length;
  assert.equal((await note(id, "Perfecto.")).status, 200);
  assert.equal(await o.view(), null);
  assert.equal(o.storage.alarm, null);
  o.clock.now += ASK_MS + MIN;
  await o.alarm();
  assert.equal(o.sent.length, n);
});

test("ask: deleting the finished row closes its cooking; deleting a row still cooking leaves the clock running, with no ask", async () => {
  const env = fakeEnv();
  const del = (rid) => handle(req(`/api/history/${rid}`, { method: "DELETE" }), env);
  const id = addRow(env);
  await handle(req("/api/cook", { method: "POST", body: { id } }), env);
  assert.equal((await del(id)).status, 200);
  const p = env.cook;
  assert.equal((await p.view()).state, "preheat");
  assert.equal((await p.view()).plan_id, null); // "Cerrar" once done, not "Anotar cómo salió"
  await p.act("go", 0);
  await p.ring();
  await p.ring();
  await p.act("go", 1);
  await p.ring();
  assert.equal((await p.view()).state, "done");
  const n = p.sent.length;
  p.clock.now += ASK_MS + MIN;
  await p.alarm();
  assert.equal(p.sent.length, n);
  await p.act("cancel", 1);
  const done = addRow(env);
  const o = await doneCook(env, done);
  assert.equal((await del(done)).status, 200);
  assert.equal(await o.view(), null);
  assert.equal(o.storage.alarm, null);
});
