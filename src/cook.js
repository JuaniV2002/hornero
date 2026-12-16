// The cooking timer (docs/design-features.md 3): one cooking per house, shared by both phones, owned by the Durable Object "Cook".
// The object keeps the cooking under the storage key "cook" and its one alarm on the next moment something happens; the alarm
// moves the state on and sends the push (3.3). Phones only draw what it answers, from its timestamps.
// Pure state functions first (tested on their own), then the object, as a mixin so node tests can run it without the runtime.
import { afterStove, coldOven, isStove, lightOven, stepReminders } from "./oven.js";
import { pushAll } from "./push.js";

const MIN = 60_000;
export const NUDGE_MS = 3 * MIN; // a confirmation still pending this long gets one push
export const ASK_MS = 45 * MIN; // "¿Cómo salió?" after it's done: by then they've eaten

const low = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const stepMs = (c) => (c.plan.steps[c.step].minutes || 0) * MIN;
// A finished cooking of a saved plan still owes one "¿Cómo salió?" (done_at: missing on one finished before it existed).
const owesAsk = (c) => c.state === "done" && c.plan_id != null && c.done_at != null && !c.asked;
const reminderAt = (c, r) => c.ends_at - stepMs(c) + r.at_min * MIN; // the step's start moves with every pause

// "HH:MM" in Argentina (fixed UTC-3), for the pushes. Nearest minute: a phone's 21:00 can land a few ms before it.
export const hhmm = (ms) =>
  new Date(Math.round(ms / 60_000) * 60_000).toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// The oven's first moment at `at`. Only step 1 preheats (3.2); without a preheat it waits for the food at once.
const firstState = (plan, at) => {
  const pre = plan.steps[0].preheat_min;
  return pre > 0 ? { state: "preheat", ends_at: at + pre * MIN } : { state: "wait_food", ends_at: null, since: at, nudged: false };
};

// A new cooking. With `ready_by` (to eat at that time) it waits "scheduled" until the start that gets there: step 1's
// preheat (and that of an oven lit after the stove) plus every step's minutes before it, confirmations not counted. A start
// already due starts now, as without it.
export function begin(snap, now) {
  const base = { dish: snap.dish, plan: snap.plan, plan_id: snap.plan_id ?? null, day: snap.day ?? null, step: 0, rem: 0, started_at: now };
  if (snap.ready_by != null) {
    const at = snap.ready_by - snap.plan.steps.reduce((t, s, i, all) => t + (s.minutes || 0) + ((i === 0 || coldOven(all, i)) && s.preheat_min || 0), 0) * MIN;
    if (at > now) return { ...base, state: "scheduled", ends_at: at, ready_by: snap.ready_by };
  }
  return { ...base, ...firstState(snap.plan, now) };
}

// Plans for any oven say "Horno" or "Grill", and "arriba", "medio" or "abajo": said as people do. The household's say its own codes.
const levelOf = (s) => `nivel ${/^(arriba|abajo)$/.test(s.position) ? "de " : ""}${s.position}`;
const changeTo = (s) => (s.program === "Grill" ? "Pasá al grill" : `Cambiá el horno a ${s.program === "Horno" ? `${s.temp_c} °C` : s.program}`);
const changedYet = (s) => (/^(Horno|Grill)$/.test(s.program) ? "¿Ya cambiaste el horno?" : `¿Ya cambiaste a ${s.program}?`);

// The push that asks to move on to step `i`: [title, body].
function changePush(steps, i) {
  const s = steps[i], prev = steps[i - 1];
  if (coldOven(steps, i)) return [lightOven(s), `Meté la comida cuando esté caliente: ${levelOf(s)}, ${s.minutes || 0} min. Tocá cuando esté adentro.`];
  if (afterStove(steps, i)) return [`Pasá al horno, ${s.temp_c} °C`, `${levelOf(s).replace("n", "N")}, ${s.minutes || 0} min. Tocá cuando esté adentro.`];
  if (!isStove(s)) return [changeTo(s), `${s.temp_c} °C, ${levelOf(s)}, ${s.minutes || 0} min. Tocá cuando lo cambies.`];
  const title = !isStove(prev) ? `Pasá a la hornalla, ${s.position}` : prev.accessory !== s.accessory ? `Pasá a la ${s.accessory}, ${s.position}` : `${prev.position === s.position ? "Seguí" : "Cambiá"} a ${s.position}`;
  return [title, `En la ${s.accessory}, ${s.minutes || 0} min. Tocá cuando esté al fuego.`];
}

// When a confirmation still pending gets its push: an oven lit at that change heats up first.
const nudgeAt = (c) => c.since + NUDGE_MS + (c.state === "wait_change" && coldOven(c.plan.steps, c.step) ? (c.plan.steps[c.step].preheat_min || 0) * MIN : 0);

// Everything due up to `now`: the new cooking and the pushes it owes, in order.
export function advance(cook, now) {
  const c = { ...cook };
  const pushes = [];
  const push = (title, body) => pushes.push({ title, body, url: "/?v=cook" });
  for (;;) {
    if (c.state === "scheduled" && now >= c.ends_at) {
      // started_at stays: it is the cooking the phones tap on
      Object.assign(c, firstState(c.plan, c.ends_at));
      const s = c.plan.steps[0];
      push(isStove(s) ? `Poné la ${s.accessory} al fuego` : c.state === "preheat" ? "Prendé el horno" : "Prendé el horno y meté la comida",
        `${c.dish}: ${isStove(s) ? s.position : `${s.program}, ${s.temp_c} °C, ${levelOf(s)}`}. Para comer a las ${hhmm(c.ready_by)}.`);
      continue;
    }
    if (c.state === "preheat" && now >= c.ends_at) {
      Object.assign(c, { state: "wait_food", since: c.ends_at, ends_at: null, nudged: false });
      push("Horno caliente", 'Meté la comida y tocá "Ya está en el horno".');
      continue;
    }
    if ((c.state === "wait_food" || c.state === "wait_change") && !c.nudged && now >= nudgeAt(c)) {
      c.nudged = true;
      const s = c.plan.steps[c.step];
      push(isStove(s) ? "¿Ya está al fuego?" : c.state === "wait_food" || afterStove(c.plan.steps, c.step) ? "¿Ya está en el horno?" : changedYet(s), "El reloj está esperando.");
      continue;
    }
    if (c.state === "run") {
      const rems = stepReminders(c.plan.steps[c.step]);
      if (now >= c.ends_at) {
        // a reminder still unsent when the step is over is late news: skip it
        const next = c.plan.steps[c.step + 1];
        if (next) {
          Object.assign(c, { state: "wait_change", step: c.step + 1, rem: 0, since: c.ends_at, ends_at: null, nudged: false });
          push(...changePush(c.plan.steps, c.step));
        } else {
          Object.assign(c, { state: "done", done_at: c.ends_at, ends_at: null }); // when it finished, even if the alarm is late
          push(`Listo: ${low(c.dish)}`, `Se cumplió el tiempo. Ya se puede ${isStove(c.plan.steps[c.step]) ? "apagar el fuego" : "sacar del horno"}.`);
        }
        continue;
      }
      const r = rems[c.rem];
      if (!r || now < reminderAt(c, r)) break;
      c.rem += 1;
      const min = c.plan.steps[c.step].minutes - r.at_min;
      push(r.text, `${c.dish}: ${min === 1 ? "queda" : "quedan"} ${min} min de este paso.`);
      continue;
    }
    if (owesAsk(c) && now >= c.done_at + ASK_MS) {
      c.asked = true;
      push(`¿Cómo salió ${low(c.dish)}?`, "Anotalo y la próxima sale mejor.");
      continue;
    }
    break;
  }
  return { cook: c, pushes };
}

// When the alarm should ring next, or null when nothing is due without a tap.
export function nextAlarm(c) {
  if (c.state === "preheat" || c.state === "scheduled") return c.ends_at;
  if (c.state === "wait_food" || c.state === "wait_change") return c.nudged ? null : nudgeAt(c);
  if (c.state === "run") {
    const r = stepReminders(c.plan.steps[c.step])[c.rem];
    return r ? Math.min(reminderAt(c, r), c.ends_at) : c.ends_at;
  }
  return owesAsk(c) ? c.done_at + ASK_MS : null;
}

export const ACTIONS = ["go", "pause", "resume", "cancel"];

// A tap from either phone, on a cooking already advanced to `now`. `step` is the step the phone was showing: a tap meant for a
// state that is gone (the other phone was faster, a double tap) changes nothing. Answers the new cooking, or null when it ends.
export function apply(c, action, step, now) {
  if (action === "cancel") return null; // also "Cerrar" and "Anotar cómo salió" on a finished one
  if (step !== c.step) return c;
  if (action === "go" && c.state === "scheduled") return { ...c, ...firstState(c.plan, now) }; // start now: the oven first, not the clock
  if (action === "go" && ["preheat", "wait_food", "wait_change"].includes(c.state)) {
    return { ...c, state: "run", ends_at: now + stepMs(c), rem: 0, since: null, nudged: false };
  }
  if (action === "pause" && (c.state === "preheat" || c.state === "run")) {
    return { ...c, state: "paused", paused_from: c.state, left_ms: Math.max(0, c.ends_at - now), ends_at: null };
  }
  if (action === "resume" && c.state === "paused") {
    return { ...c, state: c.paused_from, ends_at: now + c.left_ms, left_ms: null, paused_from: null };
  }
  return c;
}

// The Durable Object's methods (RPC from the Worker). `Base` is DurableObject in src/worker.js, a plain class in the tests.
export const withCooking = (Base) =>
  class extends Base {
    now() {
      return Date.now();
    }

    async save(c) {
      const s = this.ctx.storage;
      if (!c) {
        await s.delete("cook");
        await s.deleteAlarm();
        return;
      }
      await s.put("cook", c);
      const at = nextAlarm(c);
      if (at === null) await s.deleteAlarm();
      else await s.setAlarm(at);
    }

    // State is saved before any push goes out, so a retried alarm never repeats one; pushes never throw (pushAll).
    async send(pushes) {
      if (!pushes.length) return;
      const house = (await this.ctx.storage.get("house")) ?? 1; // none: a cooking from before houses existed
      for (const p of pushes) await pushAll(this.env, house, { ...p, ttl: 1800 });
    }

    // What the phones draw. Read only: what is due is shown as done, the alarm sends its push.
    async view() {
      const c = await this.ctx.storage.get("cook");
      return c ? advance(c, this.now()).cook : null;
    }

    // { cook, busy }: busy when another cooking already runs (it is answered instead).
    // The house is kept for the alarm, which has no caller to tell it.
    async start(snap, house) {
      const now = this.now();
      const old = await this.ctx.storage.get("cook");
      if (old) return { cook: advance(old, now).cook, busy: true };
      const c = begin(snap, now);
      await this.ctx.storage.put("house", house);
      await this.save(c);
      return { cook: c, busy: false };
    }

    // `started` (the cooking's started_at, when the phone sends it) ties the tap to the cooking it saw: a stale "Cerrar" or
    // "Cancelar" can't end a newer one. A mismatch changes nothing; the alarm still sends what is due. `seen` "scheduled" marks a
    // "go" sent from the scheduled screen: once the oven has started (its time came, the other phone was faster) it would skip it.
    async act(action, step, started = null, seen = null) {
      const old = await this.ctx.storage.get("cook");
      if (!old) return null;
      const now = this.now();
      const { cook, pushes } = advance(old, now);
      if (started !== null && started !== old.started_at) return cook;
      if (action === "go" && seen === "scheduled" && cook.state !== "scheduled") return cook;
      const c = apply(cook, action, step, now);
      await this.save(c);
      if (action !== "cancel") await this.send(pushes); // a cancelled cooking owes nothing
      return c;
    }

    // The row of a cooking still running was deleted: the clock goes on, but no "¿Cómo salió?" is owed for it.
    async unplan(id, started) {
      const c = await this.ctx.storage.get("cook");
      if (!c || c.plan_id !== id || c.started_at !== started) return;
      await this.save({ ...c, plan_id: null });
    }

    // The account was deleted. The alarm goes too (compatibility date past 2026-02-24).
    async wipe() {
      await this.ctx.storage.deleteAll();
    }

    async alarm() {
      const old = await this.ctx.storage.get("cook");
      if (!old) return;
      const { cook, pushes } = advance(old, this.now());
      await this.save(cook);
      await this.send(pushes);
    }
  };
