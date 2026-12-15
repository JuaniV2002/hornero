// A pack of recipes paid with Mercado Pago, Checkout Pro on its Orders API (migration 0014), through its official SDK.
// MP_ACCESS_TOKEN is the seller's and MP_USER_ID says which seller that is: without both nothing is sold or credited.
// No token, payment or data of the buyer is ever logged. Their name and DNI are not stored either: they only pass through.
import { MercadoPagoConfig, Order } from "mercadopago";

export const PACK = { recipes: 50, price: 5000 }; // ARS, one payment, no expiry
const SITE = "https://mihornero.com"; // where Mercado Pago sends the buyer back, whatever address the app was opened at
const WAIT = 10_000; // Mercado Pago gives a notification 22 s to be answered
const DAY = 86_400_000;
const GIVEN_BACK = ["refunded", "charged_back"];

// What Mercado Pago answers to `call`, or undefined: not set up, refused, or no answer in time.
// One try each: whoever asked tries again, and a notification can't wait for more. The SDK's timeout stops counting
// once the answer starts, so `late` covers the rest of it.
async function ask(env, call) {
  if (!env.MP_ACCESS_TOKEN || !env.MP_USER_ID) return;
  const signal = AbortSignal.timeout(WAIT);
  const late = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  try {
    return await Promise.race([late, call(new Order(new MercadoPagoConfig({ accessToken: env.MP_ACCESS_TOKEN, options: { timeout: WAIT, retries: 0 } })))]);
  } catch (err) {
    console.error("mercado pago error", err?.status || err?.name); // never the message: it can repeat what was sent
  }
}

// The buyer as Mercado Pago wants them, from what they typed, or null when something is missing or can't be a name or a DNI.
export function payerOf({ nombre, apellido, dni }) {
  const [first_name, last_name] = [nombre, apellido].map((v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : ""));
  const number = typeof dni === "string" ? dni.replace(/[.\s]/g, "") : "";
  const name = /^\p{L}[\p{L}\p{M}'’. -]{0,59}$/u;
  return name.test(first_name) && name.test(last_name) && /^\d{7,8}$/.test(number) ? { first_name, last_name, identification: { type: "DNI", number } } : null;
}

// Where to pay a pack for this house, or null. `payer` is payerOf's plus the account's email, and `since` when the account was made,
// as D1 writes it: Mercado Pago uses them to judge the payment.
export async function buyPack(env, house, payer, since) {
  const price = PACK.price.toFixed(2), back = `${SITE}/?pago=1`; // public/index.html tells the buyer how it went
  const body = {
    type: "online",
    processing_mode: "manual",
    capture_mode: "automatic_async",
    total_amount: price,
    external_reference: `house-${house}`,
    expiration_time: "P1D",
    payer,
    additional_info: { "payer.registration_date": `${since.replace(" ", "T")}.000Z` }, // one flat key: nested, the API refuses it
    items: [{ title: `${PACK.recipes} recetas de Hornero`, description: "Recetas con IA para tu cuenta, sin vencimiento", quantity: 1, unit_price: price, category_id: "virtual_goods", external_code: "pack-50" }],
    config: { statement_descriptor: "HORNERO", online: { success_url: back, failure_url: back, pending_url: back, auto_return: "approved" } },
  };
  const data = await ask(env, (order) => order.create({ body, requestOptions: { idempotencyKey: crypto.randomUUID() } }));
  return typeof data?.checkout_url === "string" && data.checkout_url.startsWith("https://") ? data.checkout_url : null;
}

// Acts on an order as Mercado Pago tells it, never as a caller does. Safe to repeat, at once and in any order.
// A partial refund leaves the order processed, with another status_detail, so it changes nothing.
async function settle(env, o) {
  const { id } = o;
  const ours = String(o.user_id) === String(env.MP_USER_ID);
  const house = Number(String(o.external_reference ?? "").match(/^house-(\d{1,15})$/)?.[1] ?? 0);
  const real = !id.startsWith("ORDTST") || env.MP_TEST === "1"; // MP_TEST only ever in .dev.vars
  const account = "id = ? AND id > 0 AND personal = 0";
  if (o.status === "processed") {
    const wrong = !ours ? "seller" : !real ? "test order" : o.status_detail !== "accredited" ? "status_detail" : o.currency !== "ARS" ? "currency"
      : !(Number(o.total_paid_amount) >= PACK.price) ? "amount" : !house ? "reference" : null;
    if (wrong) return console.error("order not credited:", wrong); // the name only, never what it said
    await env.DB.batch([
      env.DB.prepare(`UPDATE houses SET recipes_left = recipes_left + ?, packs = packs + 1 WHERE ${account} AND NOT EXISTS (SELECT 1 FROM payments WHERE id = ?)`).bind(PACK.recipes, house, id),
      env.DB.prepare(`INSERT OR IGNORE INTO payments (id, house_id, recipes) SELECT ?, id, ? FROM houses WHERE ${account}`).bind(id, PACK.recipes, house),
    ]);
  } else if (ours && GIVEN_BACK.includes(o.status)) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE houses SET recipes_left = MAX(0, recipes_left - (SELECT recipes FROM payments WHERE id = ?1)), packs = packs - 1 WHERE id = (SELECT house_id FROM payments WHERE id = ?1 AND reversed_at IS NULL)"
      ).bind(id),
      env.DB.prepare("UPDATE payments SET reversed_at = CURRENT_TIMESTAMP WHERE id = ? AND reversed_at IS NULL").bind(id),
      // Never credited: kept all the same, so a request that read it while it was still paid can't credit it after this.
      env.DB.prepare(`INSERT OR IGNORE INTO payments (id, house_id, recipes, reversed_at) SELECT ?, id, 0, CURRENT_TIMESTAMP FROM houses WHERE ${account}`).bind(id, house),
    ]);
  }
}

// The order id a notification points to, ?data.id=&type=order or {type, data: {id}}, or null when it is about something else.
// A chargeback comes as an order too. Nothing else it says is read.
export function paidId(url, body) {
  const q = new URL(url).searchParams;
  if (q.get("type") !== "order" && body?.type !== "order") return null;
  const id = q.get("data.id") ?? body?.data?.id;
  return typeof id === "string" && /^[A-Za-z0-9]{1,64}$/.test(id) ? id : null;
}

// False when Mercado Pago could not tell, an order it doesn't know included: whoever notified has to try again.
// Not for a test order where they don't count: the real seller's key can never read one, and Mercado Pago grades the answer.
export async function settlePayment(env, id) {
  const data = await ask(env, (order) => order.get({ id }));
  if (data?.id !== id) return id.startsWith("ORDTST") && env.MP_TEST !== "1";
  await settle(env, data);
  return true;
}

// The orders of this house paid or given back in the last 29 days (it searches 30 at most), for when a notification was lost. False
// when Mercado Pago could not tell. One search per status, the only way it filters them: each tap on "buy" leaves an unpaid order,
// and those would push a paid one off the page. Its docs say page_size, and it ignores `limit`.
// 15: each one is up to 3 queries, and an invocation has 50 on the free plan. The newest go first.
export async function settleHouse(env, house, now = Date.now()) {
  const day = (ms) => new Date(ms).toISOString();
  const options = { external_reference: `house-${house}`, begin_date: day(now - 29 * DAY), end_date: day(now), page_size: 50 };
  const statuses = ["processed", ...GIVEN_BACK];
  const found = await Promise.all(statuses.map((status) => ask(env, (order) => order.search({ options: { ...options, status } }))));
  if (!found.every((data) => Array.isArray(data?.data))) return false;
  const asked = found.flatMap((data, i) => data.data.filter((o) => typeof o?.id === "string" && o.status === statuses[i]));
  const orders = [...new Map(asked.map((o) => [o.id, o])).values()]; // each once; the last wins, so one refunded between two searches is not credited
  orders.sort((a, b) => Date.parse(b.created_date) - Date.parse(a.created_date));
  for (const o of orders.slice(0, 15)) await settle(env, o);
  return true;
}
