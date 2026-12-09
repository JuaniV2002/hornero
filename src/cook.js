// The cooking timer (docs/design-features.md 3): one cooking per house, shared by both phones, owned by the Durable Object "Cook".
// The object keeps the cooking under the storage key "cook" and its one alarm on the next moment something happens; the alarm
// moves the state on and sends the push (3.3). Phones only draw what it answers, from its timestamps.
// Pure state functions first (tested on their own), then the object, as a mixin so node tests can run it without the runtime.
import { stepReminders } from "./oven.js";
import { pushAll } from "./push.js";

const MIN = 60_000;
export const NUDGE_MS = 3 * MIN; // a confirmation still pending this long gets one push

const low = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const stepMs = (c) => c.plan.steps[c.step].minutes * MIN;
const reminderAt = (c, r) => c.ends_at - stepMs(c) + r.at_min * MIN; // the step's start moves with every pause

// A new cooking. Only step 1 preheats (3.2); without a preheat it waits for the food at once.
export function begin(snap, now) {
  const base = { dish: snap.dish, plan: snap.plan, plan_id: snap.plan_id ?? null, day: snap.day ?? null, step: 0, rem: 0, started_at: now };
  const pre = snap.plan.steps[0].preheat_min;
  return pre > 0
    ? { ...base, state: "preheat", ends_at: now + pre * MIN }
    : { ...base, state: "wait_food", ends_at: null, since: now, nudged: false };
}

// Everything due up to `now`: the new cooking and the pushes it owes, in order.
export function advance(cook, now) {
  const c = { ...cook };
  const pushes = [];
  const push = (title, body) => pushes.push({ title, body, url: "/?v=cook" });
  for (;;) {
    if (c.state === "preheat" && now >= c.ends_at) {
      Object.assign(c, { state: "wait_food", since: c.ends_at, ends_at: null, nudged: false });
      push("Horno caliente", 'Meté la comida y tocá "Ya está en el horno".');
      continue;
    }
    if ((c.state === "wait_food" || c.state === "wait_change") && !c.nudged && now >= c.since + NUDGE_MS) {
      c.nudged = true;
      push(c.state === "wait_food" ? "¿Ya está en el horno?" : `¿Ya cambiaste a ${c.plan.steps[c.step].program}?`, "El reloj está esperando.");
      continue;
    }
    if (c.state === "run") {
      const rems = stepReminders(c.plan.steps[c.step]);
      if (now >= c.ends_at) {
        // a reminder still unsent when the step is over is late news: skip it
        const next = c.plan.steps[c.step + 1];
        if (next) {
          Object.assign(c, { state: "wait_change", step: c.step + 1, rem: 0, since: c.ends_at, ends_at: null, nudged: false });
          push(`Cambiá el horno a ${next.program}`, `${next.temp_c} °C, nivel ${next.position}, ${next.minutes} min. Tocá cuando lo cambies.`);
        } else {
          Object.assign(c, { state: "done", ends_at: null });
          push(`Listo: ${low(c.dish)}`, "Se cumplió el tiempo. Ya se puede sacar del horno.");
        }
        continue;
      }
      const r = rems[c.rem];
      if (!r || now < reminderAt(c, r)) break;
      c.rem += 1;
      push(r.text, `${c.dish}: quedan ${c.plan.steps[c.step].minutes - r.at_min} min de este paso.`);
      continue;
    }
    break;
  }
  return { cook: c, pushes };
}

// When the alarm should ring next, or null when nothing is due without a tap.
export function nextAlarm(c) {
  if (c.state === "preheat") return c.ends_at;
  if (c.state === "wait_food" || c.state === "wait_change") return c.nudged ? null : c.since + NUDGE_MS;
  if (c.state === "run") {
    const r = stepReminders(c.plan.steps[c.step])[c.rem];
    return r ? Math.min(reminderAt(c, r), c.ends_at) : c.ends_at;
  }
  return null;
}

export const ACTIONS = ["go", "pause", "resume", "cancel"];

// A tap from either phone, on a cooking already advanced to `now`. `step` is the step the phone was showing: a tap meant for a
// state that is gone (the other phone was faster, a double tap) changes nothing. Answers the new cooking, or null when it ends.
export function apply(c, action, step, now) {
  if (action === "cancel") return null; // also "Cerrar" and "Anotar cómo salió" on a finished one
  if (step !== c.step) return c;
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
      for (const p of pushes) await pushAll(this.env, { ...p, ttl: 1800 });
    }

    // What the phones draw. Read only: what is due is shown as done, the alarm sends its push.
    async view() {
      const c = await this.ctx.storage.get("cook");
      return c ? advance(c, this.now()).cook : null;
    }

    // { cook, busy }: busy when another cooking already runs (it is answered instead).
    async start(snap) {
      const now = this.now();
      const old = await this.ctx.storage.get("cook");
      if (old) return { cook: advance(old, now).cook, busy: true };
      const c = begin(snap, now);
      await this.save(c);
      return { cook: c, busy: false };
    }

    // `started` (the cooking's started_at, when the phone sends it) ties the tap to the cooking it saw: a stale "Cerrar" or
    // "Cancelar" can't end a newer one. A mismatch changes nothing; the alarm still sends what is due.
    async act(action, step, started = null) {
      const old = await this.ctx.storage.get("cook");
      if (!old) return null;
      const now = this.now();
      const { cook, pushes } = advance(old, now);
      if (started !== null && started !== old.started_at) return cook;
      const c = apply(cook, action, step, now);
      await this.save(c);
      if (action !== "cancel") await this.send(pushes); // a cancelled cooking owes nothing
      return c;
    }

    async alarm() {
      const old = await this.ctx.storage.get("cook");
      if (!old) return;
      const { cook, pushes } = advance(old, this.now());
      await this.save(cook);
      await this.send(pushes);
    }
  };
